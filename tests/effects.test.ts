import { describe, expect, it } from 'vitest';
import { Kind } from '../src/abi';
import { Effects } from '../src/effects';

interface Sprite {
  x: number;
  y: number;
  size: number;
  kind: number;
  bright: number;
}

/** The `[x, y, size, tint]` records of the live sprites, with the tint decoded. */
function sprites(fx: Effects): Sprite[] {
  const out: Sprite[] = [];
  for (let i = 0; i < fx.count; i++) {
    const tint = fx.data[i * 4 + 3];
    out.push({
      x: fx.data[i * 4],
      y: fx.data[i * 4 + 1],
      size: fx.data[i * 4 + 2],
      kind: Math.floor(tint),
      bright: tint - Math.floor(tint),
    });
  }
  return out;
}

function maxBright(fx: Effects): number {
  return Math.max(...sprites(fx).map((s) => s.bright));
}

describe('Effects.burst', () => {
  it('adds embers by default, encoded as kind + brightness', () => {
    const fx = new Effects();
    fx.burst(100, 200, 40, 500);
    expect(fx.count).toBe(40);
    for (const s of sprites(fx)) {
      expect(s.kind).toBe(Kind.Ember);
      expect(s.bright).toBeGreaterThan(0.5);
      expect(s.bright).toBeLessThan(1);
      expect(s.x).toBe(100);
      expect(s.y).toBe(200);
      expect(s.size).toBeGreaterThanOrEqual(2);
      expect(s.size).toBeLessThanOrEqual(6);
    }
  });

  it('uses the requested kind', () => {
    const fx = new Effects();
    fx.burst(0, 0, 10, 300, Kind.Light);
    expect(sprites(fx).every((s) => s.kind === Kind.Light)).toBe(true);
  });

  it('flies outwards in every direction', () => {
    const fx = new Effects();
    fx.burst(0, 0, 64, 600);
    fx.update(0.1);
    const all = sprites(fx);
    expect(all.some((s) => s.x > 5)).toBe(true);
    expect(all.some((s) => s.x < -5)).toBe(true);
    expect(all.some((s) => s.y > 5)).toBe(true);
    expect(all.some((s) => s.y < -5)).toBe(true);
  });

  it('ignores empty and invalid bursts', () => {
    const fx = new Effects();
    fx.burst(0, 0, 0, 500);
    fx.burst(0, 0, -3, 500);
    fx.burst(Number.NaN, 0, 10, 500);
    fx.burst(0, 0, Number.NaN, 500);
    expect(fx.count).toBe(0);
  });
});

describe('Effects.update', () => {
  it('fades and shrinks sprites, then removes them all', () => {
    const fx = new Effects();
    fx.burst(0, 0, 100, 400);
    const before = sprites(fx);
    fx.update(0.3);
    const after = sprites(fx);
    expect(after.length).toBe(before.length);
    expect(maxBright(fx)).toBeLessThan(Math.max(...before.map((s) => s.bright)));
    for (let i = 0; i < after.length; i++) expect(after[i].size).toBeLessThan(before[i].size);

    // Embers live at most 1.6 s.
    for (let t = 0; t < 2; t += 1 / 60) fx.update(1 / 60);
    expect(fx.count).toBe(0);
  });

  it('keeps live sprites packed at the front as others die', () => {
    const fx = new Effects();
    fx.burst(0, 0, 50, 400, Kind.Light); // motes: at most 0.6 s
    fx.burst(0, 0, 50, 400, Kind.Ember); // embers: at least 0.8 s
    fx.update(0.7);
    expect(fx.count).toBe(50);
    expect(sprites(fx).every((s) => s.kind === Kind.Ember)).toBe(true);
  });

  it('treats a zero or invalid dt as no time passing', () => {
    const fx = new Effects();
    fx.burst(0, 0, 20, 400);
    const before = Array.from(fx.data.subarray(0, fx.count * 4));
    fx.update(0);
    fx.update(Number.NaN);
    fx.update(-1);
    expect(Array.from(fx.data.subarray(0, fx.count * 4))).toEqual(before);
  });

  it('empties on clear', () => {
    const fx = new Effects();
    fx.burst(0, 0, 20, 400);
    fx.clear();
    expect(fx.count).toBe(0);
  });
});

describe('Effects capacity', () => {
  it('is never exceeded, and the newest sprites replace the oldest', () => {
    const fx = new Effects(64);
    expect(fx.data.length).toBe(64 * 4);
    fx.burst(0, 0, 50, 300, Kind.Ember);
    fx.burst(0, 0, 50, 300, Kind.Ember);
    expect(fx.count).toBe(64);
    fx.burst(0, 0, 10, 300, Kind.Light);
    expect(fx.count).toBe(64);
    expect(sprites(fx).filter((s) => s.kind === Kind.Light).length).toBe(10);
    fx.burst(0, 0, 1_000, 300);
    expect(fx.count).toBe(64);
    for (let i = 0; i < 600; i++) {
      fx.trail(i * 9, 0, 540, 0, 12, 1 / 60, 1);
      fx.update(1 / 60);
      expect(fx.count).toBeLessThanOrEqual(64);
    }
  });

  it('defaults to 2048 sprites', () => {
    expect(new Effects().capacity).toBe(2048);
  });
});

describe('Effects.trail', () => {
  function emitted(speed: number, strength: number, seconds = 1): number {
    const fx = new Effects();
    let total = 0;
    for (let t = 0; t < seconds; t += 1 / 60) {
      const before = fx.count;
      fx.trail(speed * t, 0, speed, 0, 12, 1 / 60, strength);
      total += fx.count - before;
    }
    return total;
  }

  it('emits nothing at strength 0', () => {
    expect(emitted(540, 0)).toBe(0);
    expect(emitted(0, 0)).toBe(0);
  });

  it('emits more the faster the light moves', () => {
    const slow = emitted(50, 1);
    const fast = emitted(540, 1);
    expect(slow).toBeGreaterThan(0);
    expect(fast).toBeGreaterThan(slow * 2);
  });

  it('scales emission with strength', () => {
    expect(emitted(540, 0.25)).toBeLessThan(emitted(540, 1));
  });

  it('sheds small cyan light motes behind the direction of travel', () => {
    const fx = new Effects();
    for (let i = 0; i < 30; i++) fx.trail(1000, 500, 500, 0, 12, 1 / 60, 1);
    expect(fx.count).toBeGreaterThan(0);
    const all = sprites(fx);
    for (const s of all) {
      expect(s.kind).toBe(Kind.Light);
      expect(s.size).toBeGreaterThanOrEqual(2);
      expect(s.size).toBeLessThanOrEqual(5.1);
    }
    const meanX = all.reduce((sum, s) => sum + s.x, 0) / all.length;
    expect(meanX).toBeLessThan(1000);
  });
});

describe('Effects data', () => {
  it('keeps every value finite and every brightness below 1', () => {
    const fx = new Effects(512);
    const steps = [1 / 60, 1 / 144, 0, 0.25, 1 / 30, 2];
    // Collected rather than asserted per value, which would be slow at this volume.
    const bad: string[] = [];
    let seen = 0;
    for (let i = 0; i < 900; i++) {
      const dt = steps[i % steps.length];
      const a = i * 0.05;
      fx.trail(400 + Math.cos(a) * 300, 300 + Math.sin(a) * 200, -Math.sin(a) * 540, Math.cos(a) * 540, 12, dt, (i % 7) / 6);
      if (i % 90 === 0) fx.burst(400, 300, 300, 900);
      if (i % 200 === 0) fx.burst(100, 100, 40, 300, Kind.Light);
      fx.update(dt);
      for (let k = 0; k < fx.count * 4; k++) {
        if (!Number.isFinite(fx.data[k])) bad.push(`step ${i}: data[${k}] = ${fx.data[k]}`);
      }
      for (const s of sprites(fx)) {
        seen++;
        if (!(s.bright >= 0 && s.bright < 1)) bad.push(`step ${i}: brightness ${s.bright}`);
        if (s.kind !== Kind.Light && s.kind !== Kind.Ember) bad.push(`step ${i}: kind ${s.kind}`);
        if (!(s.size > 0)) bad.push(`step ${i}: size ${s.size}`);
      }
    }
    expect(seen).toBeGreaterThan(10_000);
    expect(bad.slice(0, 5)).toEqual([]);
  });
});
