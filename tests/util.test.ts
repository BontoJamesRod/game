import { describe, expect, it } from 'vitest';
import { approach, clamp, formatScore, isTap, keyboardVector, particleBudget, readNumberParam } from '../src/util';

describe('keyboardVector', () => {
  it('returns zero with no keys', () => {
    expect(keyboardVector(new Set())).toEqual([0, 0]);
  });

  it('maps WASD and arrows', () => {
    expect(keyboardVector(new Set(['KeyD']))).toEqual([1, 0]);
    expect(keyboardVector(new Set(['ArrowUp']))).toEqual([0, -1]);
  });

  it('normalises diagonals to unit length', () => {
    const [x, y] = keyboardVector(new Set(['KeyW', 'KeyD']));
    expect(Math.hypot(x, y)).toBeCloseTo(1);
    expect(x).toBeGreaterThan(0);
    expect(y).toBeLessThan(0);
  });

  it('cancels opposite keys and does not stack duplicates', () => {
    expect(keyboardVector(new Set(['KeyA', 'KeyD']))).toEqual([0, 0]);
    expect(keyboardVector(new Set(['KeyD', 'ArrowRight']))).toEqual([1, 0]);
  });

  it('ignores unrelated keys', () => {
    expect(keyboardVector(new Set(['Space', 'KeyQ']))).toEqual([0, 0]);
  });
});

describe('particleBudget', () => {
  it('scales with area within limits', () => {
    const small = particleBudget(320, 240);
    const large = particleBudget(2560, 1440);
    expect(small).toBe(3_000);
    expect(large).toBe(18_000);
    expect(particleBudget(1280, 720)).toBeGreaterThan(small);
  });

  it('trims the budget on touch devices', () => {
    expect(particleBudget(1920, 1080, { coarsePointer: true })).toBeLessThan(particleBudget(1920, 1080));
  });

  it('honours and clamps an override', () => {
    expect(particleBudget(800, 600, { override: 25_000 })).toBe(25_000);
    expect(particleBudget(800, 600, { override: 5 })).toBe(1_000);
    expect(particleBudget(800, 600, { override: 1e9 })).toBe(100_000);
    expect(particleBudget(800, 600, { override: null })).toBe(particleBudget(800, 600));
  });
});

describe('helpers', () => {
  it('formats scores with separators and no decimals', () => {
    expect(formatScore(0)).toBe('0');
    expect(formatScore(1234567.8)).toBe('1,234,567');
    expect(formatScore(-5)).toBe('0');
  });

  it('clamps', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });

  it('approach is frame-rate independent', () => {
    let a = 1;
    for (let i = 0; i < 60; i++) a = approach(a, 0, 3, 1 / 60);
    let b = 1;
    for (let i = 0; i < 144; i++) b = approach(b, 0, 3, 1 / 144);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeCloseTo(Math.exp(-3), 6);
  });

  it('classifies taps', () => {
    expect(isTap(120, 4)).toBe(true);
    expect(isTap(600, 4)).toBe(false);
    expect(isTap(120, 40)).toBe(false);
  });

  it('reads numeric query parameters', () => {
    expect(readNumberParam('?particles=2500', 'particles')).toBe(2500);
    expect(readNumberParam('?particles=abc', 'particles')).toBeNull();
    expect(readNumberParam('?particles=', 'particles')).toBeNull();
    expect(readNumberParam('', 'particles')).toBeNull();
  });
});
