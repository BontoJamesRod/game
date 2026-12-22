// Mirror of engine/src/abi.rs. The engine integration test fails if the two
// sides disagree on ABI_VERSION or the state block length.

export const ABI_VERSION = 3;
export const FLOATS_PER_PARTICLE = 4;
export const MAX_RINGS = 4;

/** Indices into the engine's f32 state block. */
export const S = {
  PHASE: 0,
  TIME: 1,
  SCORE: 2,
  COMBO: 3,
  MULTIPLIER: 4,
  HEALTH: 5,
  ENERGY: 6,
  WAVE: 7,
  WAVE_PROGRESS: 8,
  PLAYER_X: 9,
  PLAYER_Y: 10,
  PLAYER_VX: 11,
  PLAYER_VY: 12,
  PLAYER_R: 13,
  INVULNERABLE: 14,
  EV_COLLECTED: 15,
  EV_HITS: 16,
  EV_SHATTERED: 17,
  EV_PULSES: 18,
  EV_WAVES: 19,
  RING_BASE: 20,
  SHARDS_ACTIVE: 36,
  PARTICLES: 37,
  PULSE_READY: 38,
  COMBO_TIMER: 39,
  EV_GRAZES: 40,
  EV_PRISMS: 41,
  EV_PRISM_SPAWNS: 42,
  PRISM_X: 43,
  PRISM_Y: 44,
  /** Fraction of the prism's lifetime left; 0 when there is none. */
  PRISM_LIFE: 45,
  /** These two depend on the run's mode and mutator. */
  MAX_HEALTH: 46,
  PULSE_COST: 47,
  MUTATOR: 48,
  MODE: 49,
  /** Seconds left in a timed run; -1 when the run has no clock. */
  TIME_LEFT: 50,
  /** Shards caught by touch (Hunter mode). */
  EV_CATCHES: 51,
  LEN: 52,
} as const;

export const Phase = {
  Attract: 0,
  Playing: 1,
  GameOver: 2,
} as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

/** Sprite kinds, the integer part of each particle's tint. */
export const Kind = {
  Dust: 0,
  Spark: 1,
  Shard: 2,
  Prism: 3,
  /** Drawn by the UI only (src/effects.ts), never by the engine. */
  Light: 4,
  Ember: 5,
} as const;

/**
 * Base tuning from world.rs. A run's actual max health and pulse cost can
 * differ under a mutator: read S.MAX_HEALTH and S.PULSE_COST for those.
 */
export const MAX_HEALTH = 3;
export const MAX_ENERGY = 100;
export const PULSE_COST = 30;
