// The game variants: names, menu copy and best scores. The rules themselves
// live in engine/src/mode.rs and are matched by id.

export interface GameMode {
  readonly id: number;
  /** Stable name for storage and CSS. */
  readonly key: 'classic' | 'rush' | 'hunter' | 'zen';
  readonly name: string;
  readonly description: string;
  /** What a shard means here, for the legend on the menu. Empty when there are none. */
  readonly shard: string;
  /** Shown in large type as the run starts. */
  readonly banner: string;
  /** Heading on the results screen. */
  readonly over: string;
  readonly shardStat: string;
  /** Seconds on the clock; 0 when the run is not timed. */
  readonly clock: number;
  /** Whether the score is worth keeping. */
  readonly ranked: boolean;
}

export const MODES: readonly GameMode[] = [
  {
    id: 0,
    key: 'classic',
    name: 'Classic',
    description:
      'Steer a point of light through a living current. Gather sparks to build your multiplier, and break the dark shards with shockwaves. Three hits and the light goes out.',
    shard: 'Shard: dodge it or pulse it',
    banner: 'Wave 1',
    over: 'The light went out',
    shardStat: 'Shards broken',
    clock: 0,
    ranked: true,
  },
  {
    id: 1,
    key: 'rush',
    name: 'Rush',
    description:
      'Ninety seconds to score all you can. You cannot die, but every hit costs five seconds and your combo. Waves come faster, and so do prisms.',
    shard: 'Shard: a hit costs 5 seconds',
    banner: '90 seconds',
    over: 'Time is up',
    shardStat: 'Shards broken',
    clock: 90,
    ranked: true,
  },
  {
    id: 2,
    key: 'hunter',
    name: 'Hunter',
    description:
      'The roles are reversed: shards run from you. Your light burns down every second, faster each wave, and only a catch keeps it going. Pulses drag prey closer, but they burn light too.',
    shard: 'Shard: chase it and catch it',
    banner: 'Catch them',
    over: 'The light burned out',
    shardStat: 'Shards caught',
    clock: 0,
    ranked: true,
  },
  {
    id: 3,
    key: 'zen',
    name: 'Zen',
    description:
      'No shards, no waves, no end. Pulses are free. Stir the current, follow the sparks, and leave from the pause screen whenever you like.',
    shard: '',
    banner: 'Drift',
    over: 'The light went out',
    shardStat: 'Shards broken',
    clock: 0,
    ranked: false,
  },
];

export const CLASSIC = MODES[0]!;

const SELECTED_KEY = 'driftlight:mode';

/** Classic keeps the key it had before there were variants, so old scores survive. */
function bestKey(mode: GameMode): string {
  return mode.key === 'classic' ? 'driftlight:best' : `driftlight:best:${mode.key}`;
}

export function readBest(mode: GameMode): number {
  try {
    const n = Number(localStorage.getItem(bestKey(mode)));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function writeBest(mode: GameMode, score: number): void {
  try {
    localStorage.setItem(bestKey(mode), String(Math.floor(score)));
  } catch {
    // Storage blocked: the best score is not kept.
  }
}

export function readSelectedMode(): GameMode {
  try {
    const key = localStorage.getItem(SELECTED_KEY);
    return MODES.find((m) => m.key === key) ?? CLASSIC;
  } catch {
    return CLASSIC;
  }
}

export function writeSelectedMode(mode: GameMode): void {
  try {
    localStorage.setItem(SELECTED_KEY, mode.key);
  } catch {
    // Storage blocked: the menu opens on Classic next time.
  }
}

/** Seconds as M:SS, rounded up so the clock reads 0:00 only when time is up. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
