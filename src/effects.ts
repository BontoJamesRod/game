// Sprites the engine does not simulate: the comet wake behind the player and
// the death burst. They use the engine's [x, y, size, tint] encoding so the
// renderer draws them with the same points program, straight from `data`.

import { FLOATS_PER_PARTICLE, Kind } from './abi';

const DEFAULT_CAPACITY = 2048;
const TAU = Math.PI * 2;

// Brightness lives in the tint's fractional part. Capping it below 1 keeps
// kind + brightness from rounding up into the next kind in float32, and
// capping the kind keeps float32 precise enough for that cap to hold.
const MAX_BRIGHT = 0.999;
const MAX_KIND = 255;

// Comet motes: a few per second at rest so a still light still shimmers,
// rising with speed to a cap that keeps a long dash from flooding the pool.
const TRAIL_BASE_RATE = 10;
const TRAIL_RATE_PER_SPEED = 0.3;
const TRAIL_MAX_RATE = 260;
// Past this speed the wake is fully stretched out behind the light.
const TRAIL_FULL_SPEED = 400;

export class Effects {
  readonly capacity: number;
  /** `capacity * 4` floats; the first `count` sprites are live. */
  readonly data: Float32Array;

  // Structure of arrays kept packed in [0, live) and in spawn order, so the
  // oldest sprites are always at the front and eviction is one shift.
  private readonly x: Float32Array;
  private readonly y: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly size0: Float32Array;
  private readonly bright0: Float32Array;
  private readonly drag: Float32Array;
  private readonly kind: Float32Array;
  private readonly fields: readonly Float32Array[];
  private live = 0;
  // Fractional motes owed from earlier frames, so emission is smooth at any frame rate.
  private trailCarry = 0;
  // A seeded generator rather than Math.random, so tests are reproducible.
  private seed = 0x2f6b1a3d;

  constructor(capacity = DEFAULT_CAPACITY) {
    this.capacity = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : DEFAULT_CAPACITY;
    const n = this.capacity;
    this.data = new Float32Array(n * FLOATS_PER_PARTICLE);
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.size0 = new Float32Array(n);
    this.bright0 = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.kind = new Float32Array(n);
    this.fields = [this.x, this.y, this.vx, this.vy, this.age, this.life, this.size0, this.bright0, this.drag, this.kind];
  }

  get count(): number {
    return this.live;
  }

  /** Comet motes behind a moving light; emits more the faster it moves. strength 0..1 scales emission (0 = none). */
  trail(x: number, y: number, vx: number, vy: number, radius: number, dt: number, strength: number): void {
    if (!(strength > 0) || !(dt > 0) || !Number.isFinite(x + y + vx + vy + radius + dt)) return;
    const s = Math.min(strength, 1);
    const speed = Math.hypot(vx, vy);
    this.trailCarry += s * Math.min(TRAIL_BASE_RATE + speed * TRAIL_RATE_PER_SPEED, TRAIL_MAX_RATE) * dt;
    const n = Math.min(Math.floor(this.trailCarry), this.capacity);
    this.trailCarry -= Math.floor(this.trailCarry);
    if (n === 0) return;

    const r = Math.max(radius, 1);
    const stretch = Math.min(speed / TRAIL_FULL_SPEED, 1);
    const dx = speed > 1e-3 ? vx / speed : 0;
    const dy = speed > 1e-3 ? vy / speed : 0;
    const start = this.reserve(n);
    for (let i = 0; i < n; i++) {
      // Spread along this frame's path so a fast light leaves no gaps.
      const along = this.rand() * dt;
      const a = this.rand() * TAU;
      const jitter = r * 0.5 * Math.sqrt(this.rand());
      const back = r * (0.5 + 0.4 * this.rand()) * stretch;
      const px = x - vx * along - dx * back + Math.cos(a) * jitter;
      const py = y - vy * along - dy * back + Math.sin(a) * jitter;
      // Drift backwards a little, plus a sideways scatter that fans the tail out.
      const drift = speed * 0.1 + 15 * this.rand();
      const b = this.rand() * TAU;
      const scatter = 20 * this.rand();
      this.spawn(
        start + i,
        px,
        py,
        -dx * drift + Math.cos(b) * scatter,
        -dy * drift + Math.sin(b) * scatter,
        r * (0.17 + 0.25 * this.rand()),
        0.35 + 0.25 * this.rand(),
        (0.45 + 0.5 * this.rand()) * (0.6 + 0.4 * s),
        3,
        Kind.Light,
      );
    }
  }

  /** Radial explosion of `count` sprites of `kind` (default 5, ember) at up to `speed` px/s. */
  burst(x: number, y: number, count: number, speed: number, kind: number = Kind.Ember): void {
    if (!(count >= 1) || !Number.isFinite(x + y + speed)) return;
    const n = Math.min(Math.floor(count), this.capacity);
    const k = Number.isFinite(kind) ? Math.min(Math.max(Math.floor(kind), 0), MAX_KIND) : Kind.Ember;
    const mote = k === Kind.Light;
    const top = Math.abs(speed);
    const start = this.reserve(n);
    for (let i = 0; i < n; i++) {
      // Stratified angles so no side of the burst is left bare; the square root
      // biases speeds high, so most debris rides the outer shell.
      const a = ((i + this.rand()) / n) * TAU;
      const v = top * (0.15 + 0.85 * Math.sqrt(this.rand()));
      this.spawn(
        start + i,
        x,
        y,
        Math.cos(a) * v,
        Math.sin(a) * v,
        mote ? 2 + 3 * this.rand() : 2 + 4 * this.rand(),
        mote ? 0.35 + 0.25 * this.rand() : 0.8 + 0.8 * this.rand(),
        0.8 + 0.199 * this.rand(),
        mote ? 3 : 1.8,
        k,
      );
    }
  }

  /** Integrates (velocity, drag, shrinking size, fading brightness), drops dead sprites and repacks `data`. */
  update(dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const { x, y, vx, vy, age, life, size0, bright0, drag, kind, data } = this;
    let j = 0;
    for (let i = 0; i < this.live; i++) {
      const t = age[i] + dt;
      const span = life[i];
      if (t >= span) continue;
      // Exponential drag is stable for any dt, so a long frame cannot fling debris.
      const keep = Math.exp(-drag[i] * dt);
      const nvx = vx[i] * keep;
      const nvy = vy[i] * keep;
      const nx = x[i] + nvx * dt;
      const ny = y[i] + nvy * dt;
      const rest = 1 - t / span;
      const s0 = size0[i];
      const b0 = bright0[i];
      const k = kind[i];
      const d = drag[i];
      x[j] = nx;
      y[j] = ny;
      vx[j] = nvx;
      vy[j] = nvy;
      age[j] = t;
      life[j] = span;
      size0[j] = s0;
      bright0[j] = b0;
      drag[j] = d;
      kind[j] = k;
      const o = j * FLOATS_PER_PARTICLE;
      data[o] = nx;
      data[o + 1] = ny;
      data[o + 2] = s0 * (0.25 + 0.75 * rest);
      data[o + 3] = k + Math.min(b0 * rest, MAX_BRIGHT);
      j++;
    }
    this.live = j;
  }

  clear(): void {
    this.live = 0;
    this.trailCarry = 0;
  }

  /**
   * Makes room for `n` (<= capacity) new sprites at the end and returns the
   * first index. When the pool is full the oldest sprites are overwritten, so
   * a fresh burst always shows even while a long wake fills the pool.
   */
  private reserve(n: number): number {
    const over = this.live + n - this.capacity;
    if (over > 0) {
      for (let f = 0; f < this.fields.length; f++) this.fields[f].copyWithin(0, over, this.live);
      this.data.copyWithin(0, over * FLOATS_PER_PARTICLE, this.live * FLOATS_PER_PARTICLE);
      this.live -= over;
    }
    const start = this.live;
    this.live += n;
    return start;
  }

  private spawn(
    i: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    size: number,
    life: number,
    bright: number,
    drag: number,
    kind: number,
  ): void {
    const b = Math.min(Math.max(bright, 0), MAX_BRIGHT);
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.life[i] = life;
    this.size0[i] = size;
    this.bright0[i] = b;
    this.drag[i] = drag;
    this.kind[i] = kind;
    // Written now as well as in update(), so a sprite spawned after this
    // frame's update() is still drawn this frame.
    const o = i * FLOATS_PER_PARTICLE;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = size;
    this.data[o + 3] = kind + b;
  }

  /** mulberry32: uniform in [0, 1). */
  private rand(): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}
