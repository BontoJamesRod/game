import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLASSIC, MODES, formatClock, readBest, readSelectedMode, writeBest, writeSelectedMode } from '../src/modes';

const byKey = (key: string) => MODES.find((m) => m.key === key)!;

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  } as unknown as Storage;
}

describe('mode table', () => {
  it('has unique keys and ids that match their position', () => {
    expect(MODES.map((m) => m.id)).toEqual(MODES.map((_, i) => i));
    expect(new Set(MODES.map((m) => m.key)).size).toBe(MODES.length);
    expect(CLASSIC.key).toBe('classic');
  });
});

describe('formatClock', () => {
  it('rounds up, so 0:00 means the time is really gone', () => {
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(59.01)).toBe('1:00');
    expect(formatClock(9.2)).toBe('0:10');
    expect(formatClock(0.01)).toBe('0:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-3)).toBe('0:00');
  });
});

describe('storage', () => {
  beforeEach(() => void vi.stubGlobal('localStorage', fakeStorage()));
  afterEach(() => void vi.unstubAllGlobals());

  it('keeps a separate best score per mode', () => {
    writeBest(byKey('rush'), 500.7);
    writeBest(byKey('hunter'), 900);
    expect(readBest(byKey('rush'))).toBe(500);
    expect(readBest(byKey('hunter'))).toBe(900);
    expect(readBest(CLASSIC)).toBe(0);
  });

  it('still finds a best score saved before there were modes', () => {
    localStorage.setItem('driftlight:best', '1234');
    expect(readBest(CLASSIC)).toBe(1234);
  });

  it('ignores a corrupt score', () => {
    localStorage.setItem('driftlight:best', 'lots');
    expect(readBest(CLASSIC)).toBe(0);
  });

  it('remembers the picked mode and falls back to Classic', () => {
    expect(readSelectedMode()).toBe(CLASSIC);
    writeSelectedMode(byKey('zen'));
    expect(readSelectedMode().key).toBe('zen');
    localStorage.setItem('driftlight:mode', 'removed-mode');
    expect(readSelectedMode()).toBe(CLASSIC);
  });

  it('survives blocked storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    });
    expect(() => writeBest(CLASSIC, 5)).not.toThrow();
    expect(() => writeSelectedMode(CLASSIC)).not.toThrow();
    expect(readBest(CLASSIC)).toBe(0);
    expect(readSelectedMode()).toBe(CLASSIC);
  });
});
