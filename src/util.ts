// Small pure helpers, kept free of DOM access so they are unit-testable.

const KEY_VECTORS: Record<string, readonly [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

export const MOVEMENT_KEYS: ReadonlySet<string> = new Set(Object.keys(KEY_VECTORS));

/** Unit-length direction for the held movement keys, or `[0, 0]`. */
export function keyboardVector(held: ReadonlySet<string>): [number, number] {
  let x = 0;
  let y = 0;
  for (const code of held) {
    const v = KEY_VECTORS[code];
    if (v) {
      x += v[0];
      y += v[1];
    }
  }
  // Opposite keys cancel; WASD + arrows in the same direction do not stack.
  x = Math.sign(x);
  y = Math.sign(y);
  const len = Math.hypot(x, y);
  return len > 0 ? [x / len, y / len] : [0, 0];
}

/**
 * How many particles to simulate for a viewport. Scales with screen area,
 * is trimmed on touch devices, and can be forced with `?particles=N`.
 */
export function particleBudget(
  width: number,
  height: number,
  options: { override?: number | null; coarsePointer?: boolean } = {},
): number {
  const { override, coarsePointer = false } = options;
  if (override != null && Number.isFinite(override)) {
    return clamp(Math.round(override), 1_000, 100_000);
  }
  const base = clamp(Math.round((width * height) / 95), 3_000, 18_000);
  return coarsePointer ? Math.round(base * 0.75) : base;
}

export function formatScore(n: number): string {
  return Math.max(0, Math.floor(n)).toLocaleString('en-US');
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Frame-rate independent exponential approach of `current` toward `target`. */
export function approach(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * Math.exp(-rate * dt);
}

/** A touch counts as a tap (fires a pulse) if it was short and barely moved. */
export function isTap(durationMs: number, distancePx: number): boolean {
  return durationMs < 260 && distancePx < 14;
}

export function readNumberParam(search: string, name: string): number | null {
  const raw = new URLSearchParams(search).get(name);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function randomSeed(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] ?? 1;
}
