import { MAX_ENERGY, MAX_HEALTH, PULSE_COST } from './abi';
import { formatScore } from './util';

export type Screen = 'menu' | 'pause' | 'over';

export interface HudView {
  score: number;
  multiplier: number;
  comboTimer: number;
  wave: number;
  waveProgress: number;
  health: number;
  energy: number;
  pulseReady: boolean;
}

export interface RunSummary {
  score: number;
  best: number;
  newBest: boolean;
  wave: number;
  sparks: number;
  shards: number;
}

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} in index.html`);
  return node as T;
}

/** DOM overlay: HUD, menus and banners. Writes to the DOM only when a value changes. */
export class Hud {
  private readonly hud = el('hud');
  private readonly screens: Record<Screen, HTMLElement> = {
    menu: el('screen-menu'),
    pause: el('screen-pause'),
    over: el('screen-over'),
  };
  private readonly score = el('hud-score');
  private readonly mult = el('hud-mult');
  private readonly combo = el('hud-combo');
  private readonly comboBar = el('hud-combo-bar');
  private readonly wave = el('hud-wave');
  private readonly waveBar = el('hud-wave-bar');
  private readonly energy = el('hud-energy');
  private readonly energyWrap = el('hud-energy-wrap');
  private readonly pips: HTMLElement[];
  private readonly bannerEl = el('banner');
  private readonly debugEl = el('debug');
  private readonly muteBtn = el<HTMLButtonElement>('btn-mute');
  private readonly cache = new Map<string, string>();
  private bannerTimer = 0;

  readonly buttons = {
    play: el<HTMLButtonElement>('btn-play'),
    resume: el<HTMLButtonElement>('btn-resume'),
    restart: el<HTMLButtonElement>('btn-restart'),
    again: el<HTMLButtonElement>('btn-again'),
    mute: this.muteBtn,
  };

  constructor() {
    const health = el('hud-health');
    health.replaceChildren(...Array.from({ length: MAX_HEALTH }, () => document.createElement('i')));
    this.pips = Array.from(health.children) as HTMLElement[];
    el('energy-cost').style.left = `${(PULSE_COST / MAX_ENERGY) * 100}%`;
  }

  /** Shows one screen (or none). The HUD is visible whenever a run is on. */
  show(screen: Screen | null, hudVisible: boolean, focus = true): void {
    for (const [name, node] of Object.entries(this.screens)) {
      node.hidden = name !== screen;
    }
    this.hud.hidden = !hudVisible;
    document.body.dataset.screen = screen ?? 'play';
    if (screen && focus) {
      const primary = this.screens[screen].querySelector<HTMLButtonElement>('.btn.primary');
      primary?.focus({ preventScroll: true });
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  private set(key: string, value: string, apply: (v: string) => void): void {
    if (this.cache.get(key) === value) return;
    this.cache.set(key, value);
    apply(value);
  }

  update(v: HudView): void {
    this.set('score', formatScore(v.score), (s) => (this.score.textContent = s));
    this.set('mult', `×${v.multiplier}`, (s) => {
      this.mult.textContent = s;
      this.mult.classList.remove('bump');
      void this.mult.offsetWidth; // restart the CSS animation
      this.mult.classList.add('bump');
    });
    this.set('combo-on', String(v.comboTimer > 0), (s) => (this.combo.dataset.active = s));
    this.set('combo-bar', v.comboTimer.toFixed(3), (s) => (this.comboBar.style.transform = `scaleX(${s})`));
    this.set('wave', String(v.wave), (s) => (this.wave.textContent = s));
    this.set('wave-bar', v.waveProgress.toFixed(3), (s) => (this.waveBar.style.transform = `scaleX(${s})`));
    this.set('energy', (v.energy / MAX_ENERGY).toFixed(3), (s) => (this.energy.style.transform = `scaleX(${s})`));
    this.set('ready', String(v.pulseReady), (s) => (this.energyWrap.dataset.ready = s));
    this.set('health', String(v.health), () => {
      this.pips.forEach((pip, i) => (pip.dataset.on = String(i < v.health)));
    });
  }

  banner(text: string): void {
    this.bannerEl.textContent = text;
    this.bannerEl.classList.remove('show');
    void this.bannerEl.offsetWidth;
    this.bannerEl.classList.add('show');
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.bannerEl.classList.remove('show'), 2200);
  }

  setMuted(muted: boolean): void {
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  }

  setBest(best: number): void {
    const node = el('menu-best');
    node.hidden = best <= 0;
    el('menu-best-value').textContent = formatScore(best);
  }

  setParticleCount(n: number): void {
    el('menu-count').textContent = n.toLocaleString('en-US');
  }

  showGameOver(r: RunSummary): void {
    el('over-score').textContent = formatScore(r.score);
    el('over-best-flag').hidden = !r.newBest;
    el('over-wave').textContent = String(r.wave);
    el('over-sparks').textContent = formatScore(r.sparks);
    el('over-shards').textContent = formatScore(r.shards);
    el('over-best').textContent = formatScore(r.best);
    this.show('over', false);
  }

  debug(text: string | null): void {
    this.debugEl.hidden = text === null;
    if (text !== null) this.debugEl.textContent = text;
  }

  fatal(message: string): void {
    for (const node of Object.values(this.screens)) node.hidden = true;
    this.hud.hidden = true;
    el('fatal-message').textContent = message;
    el('screen-fatal').hidden = false;
  }
}
