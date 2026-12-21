import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, nextQuality, nextVolume, parseSettings } from '../src/settings';

describe('parseSettings', () => {
  it('returns defaults for null', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('returns defaults for garbage', () => {
    expect(parseSettings('not json {')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('42')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('[1,2]')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"quality":"potato","shake":"yes","volume":"loud"}')).toEqual(
      DEFAULT_SETTINGS,
    );
  });

  it('fills missing fields from defaults', () => {
    expect(parseSettings('{"quality":"low"}')).toEqual({ ...DEFAULT_SETTINGS, quality: 'low' });
    expect(parseSettings('{"shake":false}')).toEqual({ ...DEFAULT_SETTINGS, shake: false });
  });

  it('clamps and rounds volume', () => {
    expect(parseSettings('{"volume":5}').volume).toBe(1);
    expect(parseSettings('{"volume":-2}').volume).toBe(0);
    expect(parseSettings('{"volume":0.34}').volume).toBe(0.3);
    expect(parseSettings('{"volume":0.66}').volume).toBe(0.7);
  });
});

describe('nextQuality', () => {
  it('cycles low → medium → high → ultra → low', () => {
    expect(nextQuality('low')).toBe('medium');
    expect(nextQuality('medium')).toBe('high');
    expect(nextQuality('high')).toBe('ultra');
    expect(nextQuality('ultra')).toBe('low');
  });
});

describe('nextVolume', () => {
  it('cycles through 0, 0.2, ..., 1 and wraps to 0', () => {
    const seen: number[] = [];
    let v = 0;
    for (let i = 0; i < 6; i++) {
      v = nextVolume(v);
      seen.push(v);
    }
    expect(seen).toEqual([0.2, 0.4, 0.6, 0.8, 1, 0]);
  });

  it('moves off-step values to the next step', () => {
    expect(nextVolume(0.3)).toBe(0.4);
    expect(nextVolume(0.9)).toBe(1);
  });
});
