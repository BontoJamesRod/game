import { MOVEMENT_KEYS, isTap, keyboardVector } from './util';

export interface InputHandlers {
  /** Any first user gesture (needed to unlock audio). */
  onGesture(): void;
  onPause(): void;
  onMute(): void;
  onDebug(): void;
  onConfirm(): void;
}

/** Keys steer toward a point this many pixels ahead: past the distance where the
 *  light reaches top speed, even when a fixed arena is scaled up on a 4K screen. */
const KEY_REACH = 400;

export interface Steering {
  x: number;
  y: number;
  active: boolean;
}

/**
 * Unifies mouse, touch and keyboard into a steering target plus pulse presses.
 *
 * Mouse: the light follows the cursor, click to pulse.
 * Touch: drag to steer, tap to pulse.
 * Keyboard: WASD / arrows steer, Space pulses.
 */
export class Input {
  private readonly held = new Set<string>();
  private pointer = { x: 0, y: 0, active: false };
  private mode: 'pointer' | 'keys' = 'pointer';
  private pulses = 0;
  private touch: { id: number; t: number; x: number; y: number } | null = null;
  private readonly cleanup: Array<() => void> = [];

  constructor(
    surface: HTMLElement,
    private readonly handlers: InputHandlers,
  ) {
    this.listen(window, 'pointermove', (e) => this.onPointerMove(e as PointerEvent));
    this.listen(surface, 'pointerdown', (e) => this.onPointerDown(e as PointerEvent));
    this.listen(window, 'pointerup', (e) => this.onPointerUp(e as PointerEvent));
    this.listen(window, 'pointercancel', () => (this.touch = null));
    this.listen(document.documentElement, 'pointerleave', () => {
      if (this.mode === 'pointer') this.pointer.active = false;
    });
    this.listen(surface, 'contextmenu', (e) => e.preventDefault());
    this.listen(window, 'keydown', (e) => this.onKeyDown(e as KeyboardEvent));
    this.listen(window, 'keyup', (e) => this.held.delete((e as KeyboardEvent).code));
    this.listen(window, 'blur', () => this.held.clear());
  }

  private listen(target: EventTarget, type: string, fn: (e: Event) => void): void {
    target.addEventListener(type, fn, { passive: false });
    this.cleanup.push(() => target.removeEventListener(type, fn));
  }

  private onPointerMove(e: PointerEvent): void {
    if (e.pointerType !== 'mouse' && !this.touch) return;
    this.pointer = { x: e.clientX, y: e.clientY, active: true };
    this.mode = 'pointer';
  }

  private onPointerDown(e: PointerEvent): void {
    this.handlers.onGesture();
    this.mode = 'pointer';
    this.pointer = { x: e.clientX, y: e.clientY, active: true };
    if (e.pointerType === 'mouse') {
      if (e.button === 0) this.pulses++;
    } else {
      this.touch = { id: e.pointerId, t: performance.now(), x: e.clientX, y: e.clientY };
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const t = this.touch;
    if (!t || t.id !== e.pointerId) return;
    if (isTap(performance.now() - t.t, Math.hypot(e.clientX - t.x, e.clientY - t.y))) {
      this.pulses++;
    }
    this.touch = null;
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    const onButton = target?.tagName === 'BUTTON';
    this.handlers.onGesture();
    if (MOVEMENT_KEYS.has(e.code)) {
      this.held.add(e.code);
      this.mode = 'keys';
      e.preventDefault();
      return;
    }
    switch (e.code) {
      case 'Space':
        if (onButton) return; // let Space activate the focused button
        e.preventDefault();
        if (!e.repeat) this.pulses++;
        break;
      // Toggles ignore auto-repeat, or holding the key would flicker them.
      case 'Escape':
      case 'KeyP':
        if (!e.repeat) this.handlers.onPause();
        break;
      case 'KeyM':
        if (!e.repeat) this.handlers.onMute();
        break;
      case 'Backquote':
        if (!e.repeat) this.handlers.onDebug();
        break;
      case 'Enter':
        if (!onButton) this.handlers.onConfirm();
        break;
    }
  }

  /** Where the light should head this frame, given where it is now. */
  steering(player: { x: number; y: number }): Steering {
    if (this.mode === 'keys') {
      const [dx, dy] = keyboardVector(this.held);
      // With no key held, target the current spot so the light glides to a stop.
      return { x: player.x + dx * KEY_REACH, y: player.y + dy * KEY_REACH, active: true };
    }
    return { ...this.pointer };
  }

  /** Number of pulse presses since the last call. */
  consumePulses(): number {
    const n = this.pulses;
    this.pulses = 0;
    return n;
  }

  dispose(): void {
    this.cleanup.forEach((fn) => fn());
  }
}
