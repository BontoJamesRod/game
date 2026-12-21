export type Quality = 'low' | 'medium' | 'high' | 'ultra';

export const QUALITY_SCALE: Record<Quality, number> = {
  low: 0.45,
  medium: 0.7,
  high: 1,
  ultra: 1.8,
};

export interface Settings {
  quality: Quality;
  shake: boolean;
  /** 0..1 */
  volume: number;
}

export const DEFAULT_SETTINGS: Settings = { quality: 'high', shake: true, volume: 0.8 };

const STORAGE_KEY = 'driftlight:settings';
const QUALITIES: readonly Quality[] = ['low', 'medium', 'high', 'ultra'];
const VOLUME_STEPS: readonly number[] = [0, 0.2, 0.4, 0.6, 0.8, 1];

function isQuality(v: unknown): v is Quality {
  return typeof v === 'string' && (QUALITIES as readonly string[]).includes(v);
}

function clampVolume(v: number): number {
  const tenths = Math.round(Math.min(1, Math.max(0, v)) * 10);
  return tenths / 10;
}

export function parseSettings(raw: string | null): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (raw == null) return out;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return out;
  const obj = data as Record<string, unknown>;
  if (isQuality(obj.quality)) out.quality = obj.quality;
  if (typeof obj.shake === 'boolean') out.shake = obj.shake;
  if (typeof obj.volume === 'number' && Number.isFinite(obj.volume)) {
    out.volume = clampVolume(obj.volume);
  }
  return out;
}

export function loadSettings(): Settings {
  try {
    return parseSettings(localStorage.getItem(STORAGE_KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable; ignore
  }
}

export function nextQuality(q: Quality): Quality {
  const i = QUALITIES.indexOf(q);
  return QUALITIES[(i + 1) % QUALITIES.length] ?? 'low';
}

export function nextVolume(v: number): number {
  const next = VOLUME_STEPS.find((step) => step > v + 1e-6);
  return next ?? 0;
}
