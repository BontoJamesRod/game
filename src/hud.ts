import { type GameMode, formatClock } from './modes';
import { formatScore } from './util';

export type Screen = 'menu' | 'pause' | 'over' | 'settings';

export interface HudView {
  score: number;
  multiplier: number;
  comboTimer: number;
  wave: number;
  waveProgress: number;
  health: number;
  maxHealth: number;
  energy: number;
  pulseCost: number;
  pulseReady: boolean;
  /** Seconds left in a timed run; negative when there is no clock. */
  timeLeft: number;
  /** About to lose: few seconds or little light left. */
  warn: boolean;
}

export interface RunSummary {
  score: number;
  best: number;
  newBest: boolean;
  wave: number;
  sparks: number;
  shards: number;
  grazes: number;
  novas: number;
  variant: GameMode;
  /** Label for a non-classic run, e.g. "Rush" or "Daily · 2026-12-22 · Riptide". */
  mode: string | null;
  /** Offer the "Copy result" button (daily runs). */
  share: boolean;
}

export interface DailyInfo {
  date: string;
  mutatorName: string;
  mutatorDesc: string;
  best: number;
}

export type PopupTone = 'spark' | 'graze' | 'nova' | 'shatter' | 'hit' | 'wave';

/** Pulse energy runs 0..100. */
const ENERGY_SCALE = 100;
const POPUP_POOL = 24;
const SHARE_LABEL = 'Copy result';
const COUNTDOWN_ONLY = /^\d{1,3}:\d{2}:\d{2}$/;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id} in index.html`);
  return node as T;
}

function isShown(node: HTMLElement): boolean {
  return node.getClientRects().length > 0;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** DOM overlay: HUD, menus and banners. Writes to the DOM only when a value changes. */
export class Hud {
  private readonly hud = el('hud');
  private readonly screens: Record<Screen, HTMLElement> = {
    menu: el('screen-menu'),
    pause: el('screen-pause'),
    over: el('screen-over'),
    settings: el('screen-settings'),
  };
  private readonly score = el('hud-score');
  private readonly mult = el('hud-mult');
  private readonly combo = el('hud-combo');
  private readonly comboBar = el('hud-combo-bar');
  private readonly wave = el('hud-wave');
  private readonly waveBar = el('hud-wave-bar');
  private readonly waveLabel = el('hud-wave-label');
  private readonly energyLabel = el('hud-energy-label');
  private clock = 0;
  private readonly modeChip = el('hud-mode');
  private readonly energy = el('hud-energy');
  private readonly energyWrap = el('hud-energy-wrap');
  private readonly energyCost = el('energy-cost');
  private readonly healthEl = el('hud-health');
  private pips: HTMLElement[] = [];
  private pipCount = -1;
  private readonly bannerEl = el('banner');
  private readonly debugEl = el('debug');
  private readonly countdownEl = el('daily-countdown');
  private readonly popupLayer = el('popups');
  private readonly popups: HTMLElement[] = [];
  private popupNext = 0;
  private readonly muteBtn = el<HTMLButtonElement>('btn-mute');
  private readonly cache = new Map<string, string>();
  private bannerTimer = 0;
  private shareTimer = 0;
  private inputMode: 'pointer' | 'gamepad' = 'pointer';

  readonly buttons = {
    play: el<HTMLButtonElement>('btn-play'),
    resume: el<HTMLButtonElement>('btn-resume'),
    restart: el<HTMLButtonElement>('btn-restart'),
    again: el<HTMLButtonElement>('btn-again'),
    mute: this.muteBtn,
    daily: el<HTMLButtonElement>('btn-daily'),
    settings: el<HTMLButtonElement>('btn-settings'),
    quality: el<HTMLButtonElement>('btn-quality'),
    shake: el<HTMLButtonElement>('btn-shake'),
    volume: el<HTMLButtonElement>('btn-volume'),
    settingsBack: el<HTMLButtonElement>('btn-settings-back'),
    share: el<HTMLButtonElement>('btn-share'),
    menu: el<HTMLButtonElement>('btn-menu'),
    quit: el<HTMLButtonElement>('btn-quit'),
  };

  /** The menu's mode picker; each button carries its mode's key in `data-mode`. */
  readonly modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.btn.mode'));

  /** Shows one screen (or none). The HUD is visible whenever a run is on. */
  show(screen: Screen | null, hudVisible: boolean, focus = true): void {
    for (const [name, node] of Object.entries(this.screens)) {
      node.hidden = name !== screen;
    }
    this.hud.hidden = !hudVisible;
    document.body.dataset.screen = screen ?? 'play';
    if (screen && focus) {
      const primary = this.screens[screen].querySelector<HTMLButtonElement>('.btn.primary');
      primary?.focus(this.focusOptions());
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  private focusOptions(): FocusOptions {
    // Programmatic focus after a mouse click would otherwise hide the ring from pad users.
    return this.inputMode === 'gamepad' ? { preventScroll: true, focusVisible: true } : { preventScroll: true };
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
    // A timed run shows its clock where the wave number goes.
    const timed = v.timeLeft >= 0 && this.clock > 0;
    const corner = timed ? v.timeLeft / this.clock : v.waveProgress;
    this.set('wave', timed ? formatClock(v.timeLeft) : String(v.wave), (s) => (this.wave.textContent = s));
    this.set('wave-bar', corner.toFixed(3), (s) => (this.waveBar.style.transform = `scaleX(${s})`));
    this.set('warn', String(v.warn), (s) => (this.hud.dataset.warn = s));
    this.set('energy', (v.energy / ENERGY_SCALE).toFixed(3), (s) => (this.energy.style.transform = `scaleX(${s})`));
    this.set('cost', ((v.pulseCost / ENERGY_SCALE) * 100).toFixed(2), (s) => (this.energyCost.style.left = `${s}%`));
    this.set('ready', String(v.pulseReady), (s) => (this.energyWrap.dataset.ready = s));

    const pipCount = Math.max(0, Math.round(v.maxHealth));
    if (pipCount !== this.pipCount) {
      this.pipCount = pipCount;
      this.healthEl.replaceChildren(...Array.from({ length: pipCount }, () => document.createElement('i')));
      this.pips = Array.from(this.healthEl.children) as HTMLElement[];
      this.cache.delete('health');
    }
    this.set('health', String(v.health), () => {
      this.pips.forEach((pip, i) => (pip.dataset.on = String(i < v.health)));
      this.healthEl.setAttribute('aria-label', `Health ${Math.max(0, v.health)} of ${pipCount}`);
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

  /** Shows the picked mode on the menu: its button, description and legend. */
  setPickedMode(mode: GameMode): void {
    for (const b of this.modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode.key));
    el('menu-lede').textContent = mode.description;
    el('menu-shard').textContent = mode.shard;
    const item = el('menu-shard-item');
    item.hidden = mode.shard === '';
    item.dataset.prey = String(mode.key === 'hunter');
  }

  /** Lays the HUD out for the mode being played. */
  setVariant(mode: GameMode): void {
    document.body.dataset.mode = mode.key;
    this.clock = mode.clock;
    this.waveLabel.textContent = mode.clock > 0 ? 'Time' : 'Wave';
    this.energyLabel.textContent = mode.key === 'hunter' ? 'Light' : 'Pulse';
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
    const mode = el('over-mode');
    mode.hidden = r.mode === null;
    mode.textContent = r.mode ?? '';
    el('over-title').textContent = r.variant.over;
    el('over-shards-label').textContent = r.variant.shardStat;
    el('over-score').textContent = formatScore(r.score);
    el('over-best-flag').hidden = !r.newBest;
    el('over-wave').textContent = String(r.wave);
    el('over-sparks').textContent = formatScore(r.sparks);
    el('over-shards').textContent = formatScore(r.shards);
    el('over-grazes').textContent = formatScore(r.grazes);
    el('over-novas').textContent = formatScore(r.novas);
    el('over-best').textContent = formatScore(r.best);
    this.resetShareLabel();
    this.buttons.share.hidden = !r.share;
    this.show('over', false);
  }

  setDaily(d: DailyInfo): void {
    el('daily-date').textContent = d.date;
    el('daily-mutator').textContent = d.mutatorName;
    el('daily-desc').textContent = d.mutatorDesc;
    el('daily-best').textContent = formatScore(d.best);
    el('daily-best-wrap').hidden = d.best <= 0;
  }

  /** Accepts either a bare "HH:MM:SS" or a full sentence. Called every frame; writes only on change. */
  setCountdown(text: string): void {
    this.set('countdown', text, (s) => {
      this.countdownEl.textContent = COUNTDOWN_ONLY.test(s) ? `New challenge in ${s}` : s;
    });
  }

  setMode(label: string | null): void {
    this.set('mode', label ?? '\u0000', () => {
      this.modeChip.hidden = label === null;
      this.modeChip.textContent = label ?? '';
    });
  }

  setSettings(s: { quality: string; shake: boolean; volume: number }): void {
    const value = (btn: HTMLButtonElement, text: string): void => {
      const span = btn.querySelector('.value');
      if (span) span.textContent = text;
    };
    value(this.buttons.quality, capitalize(s.quality));
    value(this.buttons.shake, s.shake ? 'On' : 'Off');
    value(this.buttons.volume, `${Math.round(Math.min(1, Math.max(0, s.volume)) * 100)}%`);
  }

  setInputMode(mode: 'pointer' | 'gamepad'): void {
    this.inputMode = mode;
    this.set('input', mode, (m) => (document.body.dataset.input = m));
  }

  /** A short floating label at (x, y) in CSS pixels. Nodes are pooled and restarted, never created per hit. */
  popup(x: number, y: number, text: string, tone: PopupTone): void {
    let node = this.popups[this.popupNext];
    if (!node) {
      node = document.createElement('span');
      node.className = 'popup';
      this.popupLayer.append(node);
      this.popups.push(node);
    }
    this.popupNext = (this.popupNext + 1) % POPUP_POOL;
    node.textContent = text;
    node.dataset.tone = tone;
    node.style.translate = `${Math.round(x)}px ${Math.round(y)}px`; // compositor-only, no layout
    // Alternating between two identical keyframe sets restarts the animation without a forced reflow.
    node.dataset.run = node.dataset.run === 'a' ? 'b' : 'a';
  }

  private visibleScreen(): HTMLElement | null {
    for (const node of Object.values(this.screens)) if (!node.hidden) return node;
    return null;
  }

  private focusables(screen: HTMLElement): HTMLButtonElement[] {
    return Array.from(screen.querySelectorAll<HTMLButtonElement>('button.btn')).filter(
      (b) => !b.disabled && isShown(b),
    );
  }

  /** Gamepad / arrow navigation: moves focus among the visible screen's buttons, wrapping. */
  focusMove(dir: -1 | 1): void {
    const screen = this.visibleScreen();
    if (!screen) return;
    const list = this.focusables(screen);
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      i < 0 ? (list.find((b) => b.classList.contains('primary')) ?? list[0]) : list[(i + dir + list.length) % list.length];
    next?.focus({ preventScroll: true, focusVisible: true });
  }

  /** Clicks the focused button of the visible screen, or else its primary button. */
  activateFocused(): void {
    const screen = this.visibleScreen();
    if (!screen) return;
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && screen.contains(active) && !active.disabled && isShown(active)) {
      active.click();
      return;
    }
    const primary = screen.querySelector<HTMLButtonElement>('.btn.primary');
    if (primary && !primary.disabled && isShown(primary)) primary.click();
  }

  setShareResult(ok: boolean): void {
    const btn = this.buttons.share;
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    btn.dataset.result = ok ? 'ok' : 'fail';
    window.clearTimeout(this.shareTimer);
    this.shareTimer = window.setTimeout(() => this.resetShareLabel(), 1800);
  }

  private resetShareLabel(): void {
    window.clearTimeout(this.shareTimer);
    this.buttons.share.textContent = SHARE_LABEL;
    delete this.buttons.share.dataset.result;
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
