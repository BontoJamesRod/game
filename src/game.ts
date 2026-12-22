import { Kind, MAX_RINGS, Phase, S } from './abi';
import type { Sound } from './audio';
import {
  MUTATORS,
  dateKey,
  formatCountdown,
  msUntilNextDaily,
  mutatorFor,
  readDailyBest,
  seedFromKey,
  shareText,
  writeDailyBest,
} from './daily';
import { Effects } from './effects';
import type { Engine } from './engine';
import { GamepadInput } from './gamepad';
import type { Hud, PopupTone, Screen } from './hud';
import { Input } from './input';
import { CLASSIC, type GameMode, MODES, readBest, readSelectedMode, writeBest, writeSelectedMode } from './modes';
import type { Renderer } from './renderer/renderer';
import { type Quality, type Settings, nextQuality, nextVolume, saveSettings } from './settings';
import { approach, clamp, formatScore } from './util';
import { DAILY_ARENA, type View, fitView, toArena, toScreen, windowView } from './view';

/** The simulation always advances in fixed 120 Hz steps, independent of frame rate. */
const FIXED_DT = 1 / 120;
const MAX_STEPS_PER_FRAME = 8;
const GAME_OVER_DELAY = 1.1;
/** With a controller, full tilt puts the target this far ahead: enough for top speed. */
const STICK_REACH = 80;
/** Score popups gather points for this long, so a burst reads as one number. */
const POPUP_WINDOW = 0.35;
/** When the HUD and the screen edges start to warn that a run is nearly over. */
const LOW_TIME = 10;
const LOW_LIGHT = 25;

const QUALITY_LABELS: Record<Quality, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

/** Higher wins when several kinds of points land in one popup window. */
const TONE_PRIORITY: Record<PopupTone, number> = { spark: 0, graze: 1, shatter: 2, wave: 3, nova: 4, hit: 5 };

type Run = { kind: 'normal'; variant: GameMode } | { kind: 'daily'; variant: GameMode; key: string; mutator: number };

declare global {
  interface Window {
    /** Read-only probe for automated play-tests; only present with `?debug`. */
    __driftlight?: { state(): number[]; screen(): string; device(): string; view(): View };
  }
}

export interface GameOptions {
  width: number;
  height: number;
  dpr: number;
  debug: boolean;
  settings: Settings;
  /** Particle budget for a quality level, or a fixed number from `?particles=`. */
  capacityFor(quality: Quality): number;
  newSeed(): number;
}

/** Owns the frame loop: input -> fixed-step simulation -> events -> render -> HUD. */
export class Game {
  private readonly input: Input;
  private readonly pad = new GamepadInput();
  private readonly effects = new Effects();
  private readonly rings = new Float32Array(MAX_RINGS * 4);
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly settings: Settings;
  private readonly capacityFor: (quality: Quality) => number;
  private readonly newSeed: () => number;
  private width: number;
  private height: number;
  private view: View;
  private screen: Screen | null = 'menu';
  /** The mode picked on the menu, and the run in progress (or just finished). */
  private picked: GameMode = readSelectedMode();
  private current: Run = { kind: 'normal', variant: CLASSIC };
  private device: 'pointer' | 'gamepad' = 'pointer';
  private padConnected = false;
  private paused = false;
  private accumulator = 0;
  private lastFrame = -1;
  private time = 0;
  private gameOverAt = -1;
  private overShown = false;
  private stats = { sparks: 0, shards: 0, grazes: 0, novas: 0 };
  private lastRun: { key: string; mutator: number; score: number; wave: number } | null = null;
  private dailyKey = '';
  private clockTimer = 0;
  /** Last whole second the countdown ticked on, so each one sounds once. */
  private lastTick = -1;

  // Time: hit-stop freezes the action for a beat, slow motion eases back to 1.
  private hitStop = 0;
  private slowMo = 1;

  // Visual state, eased every frame.
  private flash = 0;
  private shake = 0;
  private pulseGlow = 0;
  private heat = 0;
  private danger = 0;
  private visibility = 0;
  private lowHealth = 0;
  private nova = 0;
  private burst = { x: 0, y: 0, t: -1 };

  // Score popups.
  private lastScore = 0;
  private pendingPoints = 0;
  private pendingTone: PopupTone = 'spark';
  private pendingTimer = 0;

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
    this.view = windowView(this.width, this.height);
    this.debugOn = options.debug;
    this.settings = options.settings;
    this.capacityFor = options.capacityFor;
    this.newSeed = options.newSeed;
    this.renderer.resize(this.width, this.height, options.dpr);

    this.input = new Input(canvas, {
      onGesture: () => this.sound.unlock(),
      onPause: () => this.onPauseKey(),
      onMute: () => this.toggleMute(),
      onDebug: () => {
        this.debugOn = !this.debugOn;
        if (!this.debugOn) this.hud.debug(null);
      },
      onConfirm: () => this.confirm(),
    });
    // Any mouse, touch or key use hands steering back from the controller.
    const usePointer = (e: Event) => {
      if (e instanceof PointerEvent && e.pointerType === 'mouse' && e.type === 'pointermove' && e.movementX === 0 && e.movementY === 0) return;
      this.setDevice('pointer');
    };
    for (const type of ['pointerdown', 'pointermove', 'keydown']) window.addEventListener(type, usePointer, { passive: true });

    const b = hud.buttons;
    b.play.addEventListener('click', () => this.startRun(this.pickedRun()));
    b.daily.addEventListener('click', () => this.startRun(this.dailyRun()));
    b.again.addEventListener('click', () => this.startRun(this.replay()));
    b.restart.addEventListener('click', () => this.startRun(this.replay()));
    for (const button of hud.modeButtons) {
      button.addEventListener('click', () => this.pickMode(MODES.find((m) => m.key === button.dataset.mode) ?? CLASSIC));
    }
    b.resume.addEventListener('click', () => this.togglePause());
    b.mute.addEventListener('click', () => {
      this.toggleMute();
      // Mid-run, a focused button would swallow the next Space (pulse).
      if (this.screen === null) b.mute.blur();
    });
    b.settings.addEventListener('click', () => this.openSettings());
    b.settingsBack.addEventListener('click', () => this.closeSettings());
    b.quality.addEventListener('click', () => this.cycleQuality());
    b.shake.addEventListener('click', () => this.toggleShake());
    b.volume.addEventListener('click', () => this.cycleVolume());
    b.share.addEventListener('click', () => void this.share());
    b.menu.addEventListener('click', () => this.toMenu());
    b.quit.addEventListener('click', () => this.toMenu());

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === Phase.Playing && !this.paused) this.togglePause();
    });
    window.addEventListener('gamepadconnected', () => {
      this.hud.banner('Controller connected');
      this.setDevice('gamepad');
    });

    this.showPickedMode();
    this.hud.setMuted(this.sound.muted);
    this.sound.setVolume(this.settings.volume);
    this.refreshSettings();
    this.refreshDaily();
    // No focus ring on first load; Enter and the Play button both start a run.
    this.showScreen('menu', false, false);

    if (options.debug) {
      window.__driftlight = {
        state: () => Array.from(this.engine.state),
        screen: () => this.screen ?? 'play',
        device: () => this.device,
        view: () => this.view,
      };
    }
  }

  run(): void {
    requestAnimationFrame(this.frame);
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.renderer.resize(width, height, dpr);
    this.layOut(this.view.arena === DAILY_ARENA);
  }

  /** Fits the arena to the window: a fixed one for the daily, else the window itself. */
  private layOut(daily: boolean): void {
    const before = this.view.arena;
    this.view = daily ? fitView(this.width, this.height, DAILY_ARENA) : windowView(this.width, this.height);
    const { width, height } = this.view.arena;
    if (width === before.width && height === before.height) return;
    this.engine.resize(width, height);
    this.effects.clear(); // its sprites are still laid out for the old arena
  }

  private get phase(): Phase {
    return this.engine.state[S.PHASE] as Phase;
  }

  private showScreen(screen: Screen | null, hudVisible: boolean, focus = true): void {
    this.screen = screen;
    this.hud.show(screen, hudVisible, focus);
  }

  // ------------------------------------------------------------------ runs

  private pickMode(mode: GameMode): void {
    this.sound.unlock();
    this.sound.click();
    this.picked = mode;
    writeSelectedMode(mode);
    this.showPickedMode();
  }

  private showPickedMode(): void {
    this.hud.setPickedMode(this.picked);
    this.hud.setBest(this.picked.ranked ? readBest(this.picked) : 0);
  }

  private pickedRun(): Run {
    return { kind: 'normal', variant: this.picked };
  }

  private dailyRun(): Run {
    const key = dateKey();
    return { kind: 'daily', variant: CLASSIC, key, mutator: mutatorFor(key) };
  }

  /** "Play again" repeats the run just played; a daily rolls over at midnight UTC. */
  private replay(): Run {
    return this.current.kind === 'daily' ? this.dailyRun() : this.current;
  }

  private startRun(run: Run): void {
    this.sound.unlock();
    this.recordScore(); // restarting from pause still counts
    this.current = run;
    this.layOut(run.kind === 'daily');
    this.hud.setVariant(run.variant);
    if (run.kind === 'daily') {
      this.engine.startSeeded(seedFromKey(run.key), run.mutator);
      const name = MUTATORS[run.mutator]?.name ?? '';
      this.hud.setMode(`Daily · ${name}`);
      this.hud.banner(`Daily · ${name}`);
    } else {
      this.engine.start(run.variant.id);
      this.hud.setMode(run.variant === CLASSIC ? null : run.variant.name);
      this.hud.banner(run.variant.banner);
    }
    this.engine.clearEvents();
    this.input.consumePulses(); // the click that pressed Play is not a pulse
    this.sound.start();
    this.stats = { sparks: 0, shards: 0, grazes: 0, novas: 0 };
    this.paused = false;
    this.gameOverAt = -1;
    this.overShown = false;
    this.hitStop = 0;
    this.slowMo = 1;
    this.burst.t = -1;
    this.lastScore = 0;
    this.pendingPoints = 0;
    this.pendingTimer = 0;
    this.lastTick = -1;
    this.showScreen(null, true);
  }

  private toMenu(): void {
    this.recordScore(); // so does quitting
    this.engine.attract();
    this.layOut(false);
    this.engine.clearEvents();
    this.paused = false;
    this.gameOverAt = -1;
    this.overShown = false;
    this.burst.t = -1;
    this.hud.setMode(null);
    this.refreshDaily();
    this.showPickedMode(); // the run may have set a new best
    this.showScreen('menu', false);
  }

  private togglePause(): void {
    if (this.phase !== Phase.Playing) return;
    this.paused = !this.paused;
    this.sound.click();
    this.showScreen(this.paused ? 'pause' : null, true);
  }

  private onPauseKey(): void {
    if (this.screen === 'settings') this.closeSettings();
    else this.togglePause();
  }

  /** Enter / Start: the obvious next thing on whatever screen is up. */
  private confirm(): void {
    if (this.paused) this.togglePause();
    else if (this.screen === 'menu') this.startRun(this.pickedRun());
    else if (this.overShown) this.startRun(this.replay());
  }

  /** Controller B / Back. */
  private back(): void {
    if (this.paused) this.togglePause();
    else if (this.screen === 'settings') this.closeSettings();
    else if (this.screen === 'over') this.toMenu();
  }

  private toggleMute(): void {
    this.hud.setMuted(this.sound.toggleMute());
  }

  // -------------------------------------------------------------- settings

  private openSettings(): void {
    this.sound.click();
    this.refreshSettings();
    this.showScreen('settings', false);
  }

  private closeSettings(): void {
    this.sound.click();
    this.showScreen('menu', false);
  }

  private refreshSettings(): void {
    this.hud.setSettings({
      quality: QUALITY_LABELS[this.settings.quality],
      shake: this.settings.shake,
      volume: this.settings.volume,
    });
  }

  private cycleQuality(): void {
    this.settings.quality = nextQuality(this.settings.quality);
    saveSettings(this.settings);
    // Quality only changes how much dust there is, so swapping the world on
    // the menu is safe: no run is in progress.
    this.engine.rebuild({
      seed: this.newSeed(),
      width: this.width,
      height: this.height,
      capacity: this.capacityFor(this.settings.quality),
    });
    this.hud.setParticleCount(this.engine.particleCount);
    this.sound.click();
    this.refreshSettings();
  }

  private toggleShake(): void {
    this.settings.shake = !this.settings.shake;
    saveSettings(this.settings);
    this.sound.click();
    this.refreshSettings();
  }

  private cycleVolume(): void {
    this.settings.volume = nextVolume(this.settings.volume);
    saveSettings(this.settings);
    this.sound.setVolume(this.settings.volume);
    this.sound.click(); // a preview at the new level
    this.refreshSettings();
  }

  // ----------------------------------------------------------------- daily

  private refreshDaily(): void {
    const key = dateKey();
    this.dailyKey = key;
    const m = MUTATORS[mutatorFor(key)]!;
    this.hud.setDaily({ date: key, mutatorName: m.name, mutatorDesc: m.description, best: readDailyBest(key) });
    this.hud.setCountdown(formatCountdown(msUntilNextDaily()));
  }

  private tickDailyClock(dt: number): void {
    if (this.screen !== 'menu') return;
    this.clockTimer -= dt;
    if (this.clockTimer > 0) return;
    this.clockTimer = 0.25;
    if (dateKey() !== this.dailyKey) this.refreshDaily();
    else this.hud.setCountdown(formatCountdown(msUntilNextDaily()));
  }

  private async share(): Promise<void> {
    const r = this.lastRun;
    if (!r) return;
    const text = shareText(r.key, r.score, r.wave, r.mutator);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = copyFallback(text);
    }
    this.hud.setShareResult(ok);
  }

  // ----------------------------------------------------------------- input

  private setDevice(device: 'pointer' | 'gamepad'): void {
    if (this.device === device) return;
    this.device = device;
    this.hud.setInputMode(device);
  }

  /** Controller: steering while playing, focus and buttons on menus. */
  private pollGamepad(): { x: number; y: number } | null {
    const g = this.pad.poll();
    if (g.connected !== this.padConnected) {
      this.padConnected = g.connected;
      if (!g.connected && this.device === 'gamepad') this.setDevice('pointer');
    }
    if (!g.connected) return null;
    const moving = g.move[0] !== 0 || g.move[1] !== 0;
    const pressed = g.pulse || g.pause || g.back || g.mute || g.navigate !== 0;
    if (moving || pressed) {
      this.setDevice('gamepad');
      if (pressed) this.sound.unlock();
    }
    if (g.mute) this.toggleMute();

    if (this.screen !== null) {
      if (g.navigate !== 0) this.hud.focusMove(g.navigate);
      if (g.pulse || g.pause) this.hud.activateFocused();
      if (g.back) this.back();
    } else {
      if (g.pause) this.togglePause();
      if (g.pulse && this.phase === Phase.Playing) this.engine.pulse();
    }
    return this.device === 'gamepad' ? { x: g.move[0], y: g.move[1] } : null;
  }

  // ------------------------------------------------------------------ loop

  private readonly frame = (now: number): void => {
    const dt = this.lastFrame < 0 ? 1 / 60 : Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.fps = approach(this.fps, 1 / Math.max(dt, 1e-3), 3, dt);

    const stick = this.pollGamepad();
    let scale = 1;
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      scale = 0.06;
    }
    this.slowMo = approach(this.slowMo, 1, 2.4, dt);
    scale *= this.slowMo;

    if (!this.paused) {
      this.time += dt;
      this.simulate(dt * scale, stick);
    } else {
      this.input.consumePulses();
    }

    const st = this.engine.state;
    this.handleEvents(st, dt);
    this.engine.clearEvents();
    this.updateEffects(st, dt, this.paused ? 0 : dt * scale);
    this.draw(st, dt);
    this.updateHud(st, dt);
    this.tickDailyClock(dt);
    requestAnimationFrame(this.frame);
  };

  private simulate(dt: number, stick: { x: number; y: number } | null): void {
    const st = this.engine.state;
    const player = { x: st[S.PLAYER_X]!, y: st[S.PLAYER_Y]! };
    if (stick) {
      const [dx, dy] = this.view.turned ? [stick.y, stick.x] : [stick.x, stick.y];
      this.engine.setTarget(player.x + dx * STICK_REACH, player.y + dy * STICK_REACH, true);
    } else {
      const steer = this.input.steering(toScreen(this.view, player.x, player.y));
      const target = toArena(this.view, steer.x, steer.y);
      this.engine.setTarget(target.x, target.y, steer.active);
    }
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

  private handleEvents(st: Float32Array, dt: number): void {
    const px = st[S.PLAYER_X]!;
    const py = st[S.PLAYER_Y]!;
    const collected = st[S.EV_COLLECTED]!;
    const shattered = st[S.EV_SHATTERED]!;
    const grazes = st[S.EV_GRAZES]!;
    const prisms = st[S.EV_PRISMS]!;
    const catches = st[S.EV_CATCHES]!;
    let tone: PopupTone | null = null;
    const raise = (t: PopupTone) => {
      if (tone === null || TONE_PRIORITY[t] > TONE_PRIORITY[tone]) tone = t;
    };

    if (collected > 0) {
      this.stats.sparks += collected;
      this.sound.collect(st[S.COMBO]!);
      raise('spark');
    }
    if (catches > 0) {
      this.stats.shards += catches;
      this.sound.collect(st[S.COMBO]!);
      this.sound.shatter();
      this.effects.burst(px, py, 7 * catches, 260);
      this.pad.rumble(40, 0, 0.3);
      raise('shatter');
    }
    if (shattered > 0) {
      this.stats.shards += shattered;
      this.sound.shatter();
      this.shake = Math.max(this.shake, 3);
      raise('shatter');
    }
    if (grazes > 0) {
      this.stats.grazes += grazes;
      this.sound.graze();
      this.popup(px, py, 30, 'Graze', 'graze');
      this.pad.rumble(40, 0, 0.25);
      raise('graze');
    }
    if (st[S.EV_PRISM_SPAWNS]! > 0) {
      this.sound.prismSpawn();
      this.popup(st[S.PRISM_X]!, st[S.PRISM_Y]!, 28, 'Prism', 'nova');
    }
    if (prisms > 0) {
      this.stats.novas += prisms;
      this.sound.nova();
      this.hud.banner('Nova');
      this.nova = 1;
      this.slowMo = 0.3;
      this.shake = Math.max(this.shake, 9);
      this.effects.burst(px, py, 110, 760, Kind.Light);
      this.pad.rumble(420, 0.55, 0.9);
      raise('nova');
    }
    if (st[S.EV_PULSES]! > 0) {
      this.sound.pulse();
      this.pulseGlow = 1;
      this.shake = Math.max(this.shake, 5);
      this.pad.rumble(70, 0, 0.35);
    }
    if (st[S.EV_HITS]! > 0) {
      this.sound.hit();
      this.flash = 1;
      this.shake = 14;
      this.hitStop = 0.08;
      this.popup(px, py, 30, st[S.TIME_LEFT]! >= 0 ? '−5 s' : '−1', 'hit');
      this.effects.burst(px, py, 26, 300);
      this.pad.rumble(240, 0.9, 0.5);
      navigator.vibrate?.(60);
    }
    if (st[S.EV_WAVES]! > 0) {
      this.sound.wave();
      this.hud.banner(`Wave ${st[S.WAVE]}`);
      raise('wave');
    }

    this.collectPoints(st, tone, dt);
    this.tickClock(st);

    if (this.phase === Phase.GameOver && this.gameOverAt < 0) {
      this.gameOverAt = this.time;
      this.sound.gameOver();
      this.slowMo = 0.15;
      this.burst = { x: px, y: py, t: 0 };
      this.effects.burst(px, py, 180, 560);
      this.pad.rumble(600, 1, 0.7);
    }
    if (this.gameOverAt >= 0 && !this.overShown && this.time - this.gameOverAt > GAME_OVER_DELAY) {
      this.overShown = true;
      this.showGameOver(st);
    }
  }

  /** A floating label `above` pixels over a point in the arena. */
  private popup(x: number, y: number, above: number, text: string, tone: PopupTone): void {
    const at = toScreen(this.view, x, y);
    this.hud.popup(at.x, at.y - above, text, tone);
  }

  /** One tick per second as a timed run closes. */
  private tickClock(st: Float32Array): void {
    const left = Math.ceil(st[S.TIME_LEFT]!);
    if (this.phase !== Phase.Playing || left < 1 || left > LOW_TIME || left === this.lastTick) return;
    this.lastTick = left;
    this.sound.tick(left);
  }

  /** Whether the run is about to end, in whatever way this mode ends one. */
  private nearlyOver(st: Float32Array): boolean {
    if (this.phase !== Phase.Playing) return false;
    const { key, clock } = this.current.variant;
    if (clock > 0) return st[S.TIME_LEFT]! <= LOW_TIME;
    if (key === 'hunter') return st[S.ENERGY]! < LOW_LIGHT;
    // The last hit, except under rules that start on one point of health.
    return st[S.HEALTH] === 1 && st[S.MAX_HEALTH]! > 1;
  }

  /** Gathers score gains into one "+N" popup per short window. */
  private collectPoints(st: Float32Array, tone: PopupTone | null, dt: number): void {
    const score = st[S.SCORE]!;
    const gained = score - this.lastScore;
    this.lastScore = score;
    if (gained > 0 && this.phase === Phase.Playing) {
      if (this.pendingPoints === 0) {
        this.pendingTimer = POPUP_WINDOW;
        this.pendingTone = tone ?? 'spark';
      } else if (tone && TONE_PRIORITY[tone] > TONE_PRIORITY[this.pendingTone]) {
        this.pendingTone = tone;
      }
      this.pendingPoints += gained;
    }
    if (this.pendingPoints > 0) {
      this.pendingTimer -= dt;
      if (this.pendingTimer <= 0) {
        this.popup(st[S.PLAYER_X]!, st[S.PLAYER_Y]!, 22, `+${formatScore(this.pendingPoints)}`, this.pendingTone);
        this.pendingPoints = 0;
      }
    }
  }

  /** Saves the current run's score if it is a new best. Safe to call at any time. */
  private recordScore(): { best: number; newBest: boolean } {
    const score = this.phase === Phase.Attract ? 0 : this.engine.state[S.SCORE]!;
    if (this.current.kind === 'daily') {
      const { key } = this.current;
      const previous = readDailyBest(key);
      if (score > previous) writeDailyBest(key, score);
      return { best: Math.max(previous, score), newBest: score > previous };
    }
    const { variant } = this.current;
    if (!variant.ranked) return { best: 0, newBest: false };
    const previous = readBest(variant);
    if (score > previous) writeBest(variant, score);
    return { best: Math.max(previous, score), newBest: score > previous };
  }

  private showGameOver(st: Float32Array): void {
    const score = st[S.SCORE]!;
    const wave = st[S.WAVE]!;
    const { best, newBest } = this.recordScore();
    let label = this.current.variant === CLASSIC ? null : this.current.variant.name;
    this.lastRun = null;
    if (this.current.kind === 'daily') {
      const { key, mutator } = this.current;
      label = `Daily · ${key} · ${MUTATORS[mutator]?.name ?? ''}`;
      this.lastRun = { key, mutator, score, wave };
    }
    this.hud.showGameOver({
      score,
      best,
      newBest,
      wave,
      sparks: this.stats.sparks,
      shards: this.stats.shards,
      grazes: this.stats.grazes,
      novas: this.stats.novas,
      variant: this.current.variant,
      mode: label,
      share: this.current.kind === 'daily',
    });
    this.screen = 'over';
  }

  private updateEffects(st: Float32Array, dt: number, simDt: number): void {
    const playing = this.phase === Phase.Playing;
    const calm = this.reducedMotion || !this.settings.shake;
    this.flash = approach(this.flash, 0, 4, dt);
    this.shake = calm ? 0 : approach(this.shake, 0, 7, dt);
    this.pulseGlow = approach(this.pulseGlow, 0, 2.5, dt);
    this.nova = approach(this.nova, 0, 1.6, dt);
    const heatTarget = playing ? ((st[S.MULTIPLIER]! - 1) / 7) * 0.8 + st[S.COMBO_TIMER]! * 0.2 : 0.12;
    this.heat = approach(this.heat, heatTarget, 2, dt);
    const dangerTarget = playing ? clamp(st[S.SHARDS_ACTIVE]! / 200, 0, 1) : 0;
    this.danger = approach(this.danger, dangerTarget, 1, dt);
    this.visibility = approach(this.visibility, playing ? 1 : 0, playing ? 6 : 2.5, dt);
    this.lowHealth = approach(this.lowHealth, this.nearlyOver(st) ? 1 : 0, 3, dt);
    if (this.burst.t >= 0) {
      this.burst.t += dt;
      if (this.burst.t > 2) this.burst.t = -1;
    }
    this.sound.setIntensity(this.heat, playing);

    const speed = Math.hypot(st[S.PLAYER_VX]!, st[S.PLAYER_VY]!);
    const trail = this.visibility * (this.reducedMotion ? 0.4 : 1) * clamp(speed / 120, 0, 1);
    this.effects.trail(st[S.PLAYER_X]!, st[S.PLAYER_Y]!, st[S.PLAYER_VX]!, st[S.PLAYER_VY]!, st[S.PLAYER_R]!, simDt, trail);
    this.effects.update(simDt);
  }

  private draw(st: Float32Array, dt: number): void {
    this.rings.set(st.subarray(S.RING_BASE, S.RING_BASE + MAX_RINGS * 4));
    const invulnerable = st[S.INVULNERABLE]! > 0 && this.phase === Phase.Playing;
    const blink = invulnerable ? (Math.sin(this.time * 32) > 0 ? 1 : 0.3) : 1;
    // Trails linger a little longer on the title screen for a dreamier look.
    const keep = this.phase === Phase.Playing ? 0.8 : 0.86;
    const calm = this.reducedMotion || !this.settings.shake;
    this.renderer.render({
      particles: this.engine.particles,
      particleCount: this.engine.particleCount,
      extra: this.effects.data,
      extraCount: this.effects.count,
      view: this.view,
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
      aberration: calm ? 0 : this.flash * 1.5 + this.pulseGlow * 0.6 + this.nova * 0.8,
      shakeX: (Math.random() * 2 - 1) * this.shake,
      shakeY: (Math.random() * 2 - 1) * this.shake,
      prey: this.phase !== Phase.Attract && this.current.variant.key === 'hunter',
      lowHealth: this.lowHealth,
      nova: this.nova,
      burst: this.burst,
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
        maxHealth: st[S.MAX_HEALTH]!,
        energy: st[S.ENERGY]!,
        pulseCost: st[S.PULSE_COST]!,
        pulseReady: st[S.PULSE_READY]! > 0,
        timeLeft: st[S.TIME_LEFT]!,
        warn: this.current.variant !== CLASSIC && this.nearlyOver(st),
      });
    }
    if (!this.debugOn) return;
    this.debugClock += dt;
    if (this.debugClock < 0.25) return;
    this.debugClock = 0;
    const run = this.current;
    const mode = run.kind === 'daily' ? `daily ${run.key} (${MUTATORS[run.mutator]?.name})` : run.variant.key;
    this.hud.debug(
      [
        `fps        ${this.fps.toFixed(0)}`,
        `sim        ${this.simMs.toFixed(2)} ms/frame (${this.stepsLastFrame} steps)`,
        `particles  ${this.engine.particleCount.toLocaleString('en-US')} + ${this.effects.count} fx`,
        `shards     ${st[S.SHARDS_ACTIVE]}`,
        `mode       ${mode}`,
        `input      ${this.device}${this.padConnected ? ` (${this.pad.name.slice(0, 28)})` : ''}`,
        `quality    ${this.settings.quality}`,
        `wasm mem   ${(this.engine.memoryBytes / 1048576).toFixed(1)} MiB`,
        `trails     ${this.renderer.hdr ? 'RGBA16F' : 'RGBA8'}`,
      ].join('\n'),
    );
  }
}

/** For browsers that refuse the async clipboard (insecure context, old Safari). */
function copyFallback(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
