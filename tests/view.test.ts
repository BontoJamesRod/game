import { describe, expect, it } from 'vitest';
import { DAILY_ARENA, fitView, toArena, toScreen, windowView } from '../src/view';

const WINDOWS: Array<[number, number]> = [
  [1280, 720], [1920, 1080], [2560, 1080], [1024, 768], [390, 844], [844, 390], [320, 568], [700, 700],
];

describe('fitView', () => {
  it('always shows the whole arena, centred and touching two sides', () => {
    for (const [w, h] of WINDOWS) {
      const v = fitView(w, h, DAILY_ARENA);
      const a = toScreen(v, 0, 0);
      const b = toScreen(v, DAILY_ARENA.width, DAILY_ARENA.height);
      expect(a.x).toBeGreaterThanOrEqual(-1e-6);
      expect(a.y).toBeGreaterThanOrEqual(-1e-6);
      expect(b.x).toBeLessThanOrEqual(w + 1e-6);
      expect(b.y).toBeLessThanOrEqual(h + 1e-6);
      expect(a.x + b.x).toBeCloseTo(w);
      expect(a.y + b.y).toBeCloseTo(h);
      expect(Math.min(a.x, a.y)).toBeCloseTo(0);
    }
  });

  it('turns the arena on a portrait window only', () => {
    expect(fitView(390, 844, DAILY_ARENA).turned).toBe(true);
    expect(fitView(844, 390, DAILY_ARENA).turned).toBe(false);
    expect(fitView(1920, 1080, DAILY_ARENA)).toMatchObject({ scale: 1.5, x: 0, y: 0, turned: false });
  });
});

describe('toScreen and toArena', () => {
  it('undo each other', () => {
    for (const [w, h] of WINDOWS) {
      const v = fitView(w, h, DAILY_ARENA);
      const s = toScreen(v, 200, 650);
      const back = toArena(v, s.x, s.y);
      expect(back.x).toBeCloseTo(200);
      expect(back.y).toBeCloseTo(650);
    }
  });

  it('change nothing when the arena is the window', () => {
    const v = windowView(900, 500);
    expect(toScreen(v, 12, 34)).toEqual({ x: 12, y: 34 });
    expect(toArena(v, 12, 34)).toEqual({ x: 12, y: 34 });
  });
});
