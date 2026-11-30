// Mirror of engine/src/abi.rs. The engine integration test fails if the two
// sides disagree on ABI_VERSION or the state block length.

export const ABI_VERSION = 1;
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
  LEN: 40,
} as const;

export const Phase = {
  Attract: 0,
  Playing: 1,
  GameOver: 2,
} as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

export const Kind = {
  Dust: 0,
  Spark: 1,
  Shard: 2,
} as const;

/** Gameplay constants the UI needs (mirrors `tuning` in world.rs). */
export const MAX_HEALTH = 3;
export const MAX_ENERGY = 100;
export const PULSE_COST = 30;
