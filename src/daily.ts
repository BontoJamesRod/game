// Daily challenge helpers: deterministic per-UTC-day seed and mutator.

export interface Mutator {
  readonly id: number;
  readonly name: string;
  readonly description: string;
}

export const MUTATORS: readonly Mutator[] = [
  { id: 0, name: 'None', description: 'Pure drift' },
  { id: 1, name: 'Riptide', description: 'Currents run 60% faster. +15% score.' },
  { id: 2, name: 'Swarm', description: 'Half again as many shards. +25% score.' },
  { id: 3, name: 'Glass Cannon', description: 'One hit ends the run. Double score.' },
  {
    id: 4,
    name: 'Magnetic',
    description: 'Sparks pull from twice as far; shards hunt harder. +10% score.',
  },
  { id: 5, name: 'Overcharged', description: 'Pulses cost half; the swarm is larger.' },
  {
    id: 6,
    name: 'Stillwater',
    description: 'The current nearly stops and shards give chase. +10% score.',
  },
];

const DAY_MS = 86_400_000;
const SHARE_URL = 'https://bontojamesrod.github.io/game/';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** UTC calendar date as YYYY-MM-DD. */
export function dateKey(d: Date = new Date()): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 32-bit FNV-1a hash of the key, unsigned and never 0. */
export function seedFromKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const out = h >>> 0;
  return out === 0 ? 1 : out;
}

/** Deterministic mutator id in 1..6 for the given day key. */
export function mutatorFor(key: string): number {
  return (seedFromKey(`${key}:mutator`) % 6) + 1;
}

/** Milliseconds until the next UTC midnight. */
export function msUntilNextDaily(now: Date = new Date()): number {
  const t = now.getTime();
  const next = Math.floor(t / DAY_MS) * DAY_MS + DAY_MS;
  return next - t;
}

/** Formats a duration as HH:MM:SS (negative values clamp to 0). */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

export function shareText(key: string, score: number, wave: number, mutatorId: number): string {
  const name = MUTATORS[mutatorId]?.name ?? MUTATORS[0]!.name;
  const scoreStr = Math.round(score).toLocaleString('en-US');
  return `Driftlight daily ${key} · ${name}\nScore ${scoreStr} · wave ${wave}\n${SHARE_URL}`;
}

function storageKey(key: string): string {
  return `driftlight:daily:${key}`;
}

export function readDailyBest(key: string): number {
  try {
    const raw = localStorage.getItem(storageKey(key));
    const n = raw === null ? 0 : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function writeDailyBest(key: string, score: number): void {
  try {
    localStorage.setItem(storageKey(key), String(Math.round(score)));
  } catch {
    // storage unavailable; ignore
  }
}
