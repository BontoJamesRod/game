import { describe, expect, it } from 'vitest';
import {
  MUTATORS,
  dateKey,
  formatCountdown,
  msUntilNextDaily,
  mutatorFor,
  seedFromKey,
  shareText,
} from '../src/daily';

describe('dateKey', () => {
  it('uses the UTC date across the midnight boundary', () => {
    expect(dateKey(new Date('2026-12-21T23:59:59.999Z'))).toBe('2026-12-21');
    expect(dateKey(new Date('2026-12-22T00:00:00.000Z'))).toBe('2026-12-22');
    expect(dateKey(new Date('2026-01-05T12:00:00Z'))).toBe('2026-01-05');
  });
});

describe('seedFromKey', () => {
  it('is stable, unsigned and non-zero', () => {
    const a = seedFromKey('2026-12-21');
    expect(seedFromKey('2026-12-21')).toBe(a);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThanOrEqual(0xffffffff);
    expect(Number.isInteger(a)).toBe(true);
    expect(seedFromKey('')).toBe(0x811c9dc5);
  });
  it('differs per day', () => {
    expect(seedFromKey('2026-12-21')).not.toBe(seedFromKey('2026-12-22'));
  });
});

describe('mutatorFor', () => {
  it('is deterministic and in 1..6', () => {
    const start = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 365; i++) {
      const key = dateKey(new Date(start + i * 86_400_000));
      const id = mutatorFor(key);
      expect(id).toBeGreaterThanOrEqual(1);
      expect(id).toBeLessThanOrEqual(6);
      expect(mutatorFor(key)).toBe(id);
      expect(MUTATORS[id]!.id).toBe(id);
    }
  });
});

describe('formatCountdown', () => {
  it('formats HH:MM:SS', () => {
    expect(formatCountdown(0)).toBe('00:00:00');
    expect(formatCountdown(3_723_000)).toBe('01:02:03');
    expect(formatCountdown(86_399_999)).toBe('23:59:59');
    expect(formatCountdown(-5)).toBe('00:00:00');
  });
});

describe('msUntilNextDaily', () => {
  it('counts down to the next UTC midnight', () => {
    expect(msUntilNextDaily(new Date('2026-12-21T23:59:59.000Z'))).toBe(1000);
    expect(msUntilNextDaily(new Date('2026-12-21T00:00:00.000Z'))).toBe(86_400_000);
    expect(msUntilNextDaily(new Date('2026-12-21T12:00:00.000Z'))).toBe(43_200_000);
  });
});

describe('shareText', () => {
  it('builds the share string', () => {
    expect(shareText('2026-12-21', 12340, 6, 1)).toBe(
      'Driftlight daily 2026-12-21 · Riptide\nScore 12,340 · wave 6\nhttps://bontojamesrod.github.io/game/',
    );
  });
});
