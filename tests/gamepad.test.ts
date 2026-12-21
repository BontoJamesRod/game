import { describe, expect, it } from 'vitest';
import { dpadVector, stickVector } from '../src/gamepad';

describe('stickVector', () => {
  it('returns zero inside the dead zone', () => {
    expect(stickVector(0.1, 0.1)).toEqual([0, 0]);
    expect(stickVector(0, 0)).toEqual([0, 0]);
  });

  it('rescales magnitude from dead zone to 1', () => {
    const [x, y] = stickVector(0.59, 0);
    expect(x).toBeCloseTo(0.5, 5);
    expect(y).toBe(0);
    expect(stickVector(1, 0)[0]).toBeCloseTo(1, 5);
  });

  it('clamps length to 1 on diagonals', () => {
    const [x, y] = stickVector(1, 1);
    expect(Math.hypot(x, y)).toBeCloseTo(1, 5);
    expect(x).toBeCloseTo(y, 5);
  });
});

describe('dpadVector', () => {
  it('returns zero when idle or opposed', () => {
    expect(dpadVector(false, false, false, false)).toEqual([0, 0]);
    expect(dpadVector(true, true, true, true)).toEqual([0, 0]);
  });

  it('returns unit cardinal directions', () => {
    expect(dpadVector(true, false, false, false)).toEqual([0, -1]);
    expect(dpadVector(false, false, false, true)).toEqual([1, 0]);
  });

  it('normalises diagonals', () => {
    const [x, y] = dpadVector(false, true, true, false);
    expect(Math.hypot(x, y)).toBeCloseTo(1, 5);
    expect(x).toBeCloseTo(-Math.SQRT1_2, 5);
    expect(y).toBeCloseTo(Math.SQRT1_2, 5);
  });
});
