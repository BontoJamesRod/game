import { MAX_RINGS, Phase, S } from './abi';
import type { Sound } from './audio';
import type { Engine } from './engine';
import type { Hud } from './hud';
import { Input } from './input';
import type { Renderer } from './renderer/renderer';
import { approach, clamp } from './util';

/** The simulation always advances in fixed 120 Hz steps, independent of frame rate. */
const FIXED_DT = 1 / 120;
const MAX_STEPS_PER_FRAME = 8;
const BEST_KEY = 'driftlight:best';
const GAME_OVER_DELAY = 1.1;

export interface GameOptions {
  width: number;
  height: number;
  dpr: number;
  debug: boolean;
}

/** Owns the frame loop: input -> fixed-step simulation -> events -> render -> HUD. */
export class Game {
  private readonly input: Input;
  private readonly rings = new Float32Array(MAX_RINGS * 4);
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private width: number;
  private height: number;
  private paused = false;
  private accumulator = 0;
  private lastFrame = -1;
  private time = 0;
  private best = 0;
  private gameOverAt = -1;
  private overShown = false;
  private stats = { sparks: 0, shards: 0 };

  // Visual state, eased every frame.
  private flash = 0;
  private shake = 0;
  private pulseGlow = 0;
  private heat = 0;
  private danger = 0;
  private visibility = 0;

  // Debug overlay.
  private debugOn: boolean;
  private fps = 60;
  private simMs = 0;
  private stepsLastFrame = 0;
  private debugClock = 0;

  constructor(
    private readonly engine: Engine,
    private readonly renderer: Renderer,
    private readonly hud: Hud,
    private readonly sound: Sound,
    canvas: HTMLCanvasElement,
    options: GameOptions,
  ) {
    this.width = options.width;
    this.height = options.height;
    this.debugOn = options.debug;
    this.renderer.resize(this.width, this.height, options.dpr);

    this.input = new Input(canvas, {
      onGesture: () => this.sound.unlock(),
      onPause: () => this.togglePause(),
      onMute: () => this.toggleMute(),
      onDebug: () => {
        this.debugOn = !this.debugOn;
        if (!this.debugOn) this.hud.debug(null);
      },
      onConfirm: () => this.confirm(),
    });

    const { play, resume, restart, again, mute } = hud.buttons;
    play.addEventListener('click', () => this.startRun());
    again.addEventListener('click', () => this.startRun());
    restart.addEventListener('click', () => this.startRun());
    resume.addEventListener('click', () => this.togglePause());
    mute.addEventListener('click', () => this.toggleMute());

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === Phase.Playing && !this.paused) this.togglePause();
    });

    this.best = readBest();
    this.hud.setBest(this.best);
    this.hud.setMuted(this.sound.muted);
    // No focus ring on first load; Enter and the Play button both start a run.
    this.hud.show('menu', false, false);
  }

  run(): void {
    requestAnimationFrame(this.frame);
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.engine.resize(width, height);
    this.renderer.resize(width, height, dpr);
  }

  private get phase(): Phase {
    return this.engine.state[S.PHASE] as Phase;
  }

  private startRun(): void {
    this.sound.unlock();
    this.engine.start();
    this.engine.clearEvents();
    this.input.consumePulses(); // the click that pressed Play is not a pulse
    this.sound.start();
    this.stats = { sparks: 0, shards: 0 };
    this.paused = false;
    this.gameOverAt = -1;
    this.overShown = false;
    this.hud.show(null, true);
    this.hud.banner('Wave 1');
  }

  private togglePause(): void {
    if (this.phase !== Phase.Playing) return;
    this.paused = !this.paused;
    this.sound.click();
    this.hud.show(this.paused ? 'pause' : null, true);
  }

  private confirm(): void {
    if (this.paused) this.togglePause();
    else if (this.phase === Phase.Attract || this.overShown) this.startRun();
  }

  private toggleMute(): void {
    this.hud.setMuted(this.sound.toggleMute());
  }

  private readonly frame = (now: number): void => {
    const dt = this.lastFrame < 0 ? 1 / 60 : Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.fps = approach(this.fps, 1 / Math.max(dt, 1e-3), 3, dt);

    if (!this.paused) {
      this.time += dt;
      this.simulate(dt);
    } else {
      this.input.consumePulses();
    }

    const st = this.engine.state;
    this.handleEvents(st);
    this.engine.clearEvents();
    this.updateEffects(st, dt);
    this.draw(st, dt);
    this.updateHud(st, dt);
    requestAnimationFrame(this.frame);
  };

  private simulate(dt: number): void {
    const st = this.engine.state;
    const steer = this.input.steering({ x: st[S.PLAYER_X]!, y: st[S.PLAYER_Y]! });
    this.engine.setTarget(steer.x, steer.y, steer.active);
    if (this.input.consumePulses() > 0 && this.phase === Phase.Playing) this.engine.pulse();

    this.accumulator += dt;
    let steps = 0;
    const t0 = performance.now();
    while (this.accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
      this.engine.step(FIXED_DT);
      this.accumulator -= FIXED_DT;
      steps++;
    }
    // If we fell far behind (e.g. a long GC pause), drop the backlog instead of spiralling.
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0;
    this.simMs = approach(this.simMs, performance.now() - t0, 4, dt);
    this.stepsLastFrame = steps;
  }

  private handleEvents(st: Float32Array): void {
    const collected = st[S.EV_COLLECTED]!;
    const shattered = st[S.EV_SHATTERED]!;
    if (collected > 0) {
      this.stats.sparks += collected;
      this.sound.collect(st[S.COMBO]!);
    }
    if (shattered > 0) {
      this.stats.shards += shattered;
      this.sound.shatter();
      this.shake = Math.max(this.shake, 3);
    }
    if (st[S.EV_PULSES]! > 0) {
      this.sound.pulse();
      this.pulseGlow = 1;
      this.shake = Math.max(this.shake, 5);
    }
    if (st[S.EV_HITS]! > 0) {
      this.sound.hit();
      this.flash = 1;
      this.shake = 14;
      navigator.vibrate?.(60);
    }
    if (st[S.EV_WAVES]! > 0) {
      this.sound.wave();
      this.hud.banner(`Wave ${st[S.WAVE]}`);
    }

    if (this.phase === Phase.GameOver && this.gameOverAt < 0) {
      this.gameOverAt = this.time;
      this.sound.gameOver();
    }
    if (this.gameOverAt >= 0 && !this.overShown && this.time - this.gameOverAt > GAME_OVER_DELAY) {
      this.overShown = true;
      const score = st[S.SCORE]!;
      const newBest = score > this.best;
      if (newBest) {
        this.best = score;
        writeBest(score);
        this.hud.setBest(score);
      }
      this.hud.showGameOver({
        score,
        best: this.best,
        newBest,
        wave: st[S.WAVE]!,
        sparks: this.stats.sparks,
        shards: this.stats.shards,
      });
    }
  }

  private updateEffects(st: Float32Array, dt: number): void {
    const playing = this.phase === Phase.Playing;
    this.flash = approach(this.flash, 0, 4, dt);
    this.shake = this.reducedMotion ? 0 : approach(this.shake, 0, 7, dt);
    this.pulseGlow = approach(this.pulseGlow, 0, 2.5, dt);
    const heatTarget = playing ? ((st[S.MULTIPLIER]! - 1) / 7) * 0.8 + st[S.COMBO_TIMER]! * 0.2 : 0.12;
    this.heat = approach(this.heat, heatTarget, 2, dt);
    const dangerTarget = playing ? clamp(st[S.SHARDS_ACTIVE]! / 200, 0, 1) : 0;
    this.danger = approach(this.danger, dangerTarget, 1, dt);
    this.visibility = approach(this.visibility, playing ? 1 : 0, playing ? 6 : 2.5, dt);
    this.sound.setIntensity(this.heat, playing);
  }

  private draw(st: Float32Array, dt: number): void {
    this.rings.set(st.subarray(S.RING_BASE, S.RING_BASE + MAX_RINGS * 4));
    const invulnerable = st[S.INVULNERABLE]! > 0 && this.phase === Phase.Playing;
    const blink = invulnerable ? (Math.sin(this.time * 32) > 0 ? 1 : 0.3) : 1;
    // Trails linger a little longer on the title screen for a dreamier look.
    const keep = this.phase === Phase.Playing ? 0.8 : 0.86;
    this.renderer.render({
      particles: this.engine.particles,
      particleCount: this.engine.particleCount,
      worldWidth: this.width,
      worldHeight: this.height,
      time: this.time,
      player: {
        x: st[S.PLAYER_X]!,
        y: st[S.PLAYER_Y]!,
        radius: st[S.PLAYER_R]!,
        visibility: this.visibility,
        blink,
        ready: st[S.PULSE_READY]! > 0,
      },
      rings: this.rings,
      energy: this.heat,
      danger: this.danger,
      pulse: this.pulseGlow,
      flash: this.flash,
      aberration: this.reducedMotion ? 0 : this.flash * 1.5 + this.pulseGlow * 0.6,
      shakeX: (Math.random() * 2 - 1) * this.shake,
      shakeY: (Math.random() * 2 - 1) * this.shake,
      // Frame-rate independent: the same fade per second at 60 Hz or 144 Hz.
      persistence: Math.pow(keep, dt * 60),
    });
  }

  private updateHud(st: Float32Array, dt: number): void {
    if (this.phase === Phase.Playing) {
      this.hud.update({
        score: st[S.SCORE]!,
        multiplier: st[S.MULTIPLIER]!,
        comboTimer: st[S.COMBO_TIMER]!,
        wave: st[S.WAVE]!,
        waveProgress: st[S.WAVE_PROGRESS]!,
        health: st[S.HEALTH]!,
        energy: st[S.ENERGY]!,
        pulseReady: st[S.PULSE_READY]! > 0,
      });
    }
    if (!this.debugOn) return;
    this.debugClock += dt;
    if (this.debugClock < 0.25) return;
    this.debugClock = 0;
    this.hud.debug(
      [
        `fps        ${this.fps.toFixed(0)}`,
        `sim        ${this.simMs.toFixed(2)} ms/frame (${this.stepsLastFrame} steps)`,
        `particles  ${this.engine.particleCount.toLocaleString('en-US')}`,
        `shards     ${st[S.SHARDS_ACTIVE]}`,
        `wasm mem   ${(this.engine.memoryBytes / 1048576).toFixed(1)} MiB`,
        `trails     ${this.renderer.hdr ? 'RGBA16F' : 'RGBA8'}`,
      ].join('\n'),
    );
  }
}

function readBest(): number {
  try {
    const n = Number(localStorage.getItem(BEST_KEY));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeBest(score: number): void {
  try {
    localStorage.setItem(BEST_KEY, String(Math.floor(score)));
  } catch {
    /* storage blocked: best score lasts for this session only */
  }
}
