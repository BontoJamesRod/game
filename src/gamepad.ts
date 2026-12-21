export function stickVector(x: number, y: number, deadZone = 0.18): [number, number] {
  const len = Math.hypot(x, y);
  if (!Number.isFinite(len) || len <= deadZone || deadZone >= 1) return [0, 0];
  const scaled = Math.min(1, (len - deadZone) / (1 - deadZone));
  const k = scaled / len;
  return [x * k, y * k];
}

export function dpadVector(up: boolean, down: boolean, left: boolean, right: boolean): [number, number] {
  const x = (right ? 1 : 0) - (left ? 1 : 0);
  const y = (down ? 1 : 0) - (up ? 1 : 0);
  if (x === 0 && y === 0) return [0, 0];
  const len = Math.hypot(x, y);
  return [x / len, y / len];
}

export interface GamepadState {
  connected: boolean;
  move: [number, number];
  pulse: boolean;
  pause: boolean;
  back: boolean;
  mute: boolean;
  navigate: -1 | 0 | 1;
}

const NAV_THRESHOLD = 0.6;

export class GamepadInput {
  private prev: boolean[] = [];
  private prevNavY: -1 | 0 | 1 = 0;
  private pad: Gamepad | null = null;

  get name(): string {
    return this.pad?.id ?? '';
  }

  private findPad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    let pads: (Gamepad | null)[];
    try {
      pads = Array.from(navigator.getGamepads());
    } catch {
      return null;
    }
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  poll(): GamepadState {
    const pad = this.findPad();
    this.pad = pad;
    if (!pad) {
      this.prev = [];
      this.prevNavY = 0;
      return { connected: false, move: [0, 0], pulse: false, pause: false, back: false, mute: false, navigate: 0 };
    }
    const pressed = pad.buttons.map((b) => b.pressed || b.value > 0.5);
    const down = (i: number): boolean => pressed[i] ?? false;
    const edge = (i: number): boolean => down(i) && !(this.prev[i] ?? false);

    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    let move = stickVector(ax, ay);
    if (move[0] === 0 && move[1] === 0) move = dpadVector(down(12), down(13), down(14), down(15));

    const navY: -1 | 0 | 1 = ay <= -NAV_THRESHOLD ? -1 : ay >= NAV_THRESHOLD ? 1 : 0;
    let navigate: -1 | 0 | 1 = 0;
    if (edge(12)) navigate = -1;
    else if (edge(13)) navigate = 1;
    else if (navY !== 0 && navY !== this.prevNavY) navigate = navY;

    const state: GamepadState = {
      connected: true,
      move,
      pulse: edge(0) || edge(5) || edge(7),
      pause: edge(9),
      back: edge(1),
      mute: edge(8),
      navigate,
    };
    this.prev = pressed;
    this.prevNavY = navY;
    return state;
  }

  rumble(ms: number, strong: number, weak: number): void {
    const actuator = (this.pad as (Gamepad & { vibrationActuator?: { playEffect?: (t: string, p: object) => Promise<unknown> } }) | null)
      ?.vibrationActuator;
    try {
      void actuator
        ?.playEffect?.('dual-rumble', {
          duration: ms,
          strongMagnitude: Math.max(0, Math.min(1, strong)),
          weakMagnitude: Math.max(0, Math.min(1, weak)),
        })
        ?.catch(() => undefined);
    } catch {
      /* unsupported */
    }
  }
}
