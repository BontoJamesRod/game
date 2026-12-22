// How the arena (engine coordinates) maps onto the window (CSS pixels).
//
// Most runs use the window itself as the arena. The daily challenge always
// uses the same arena, so the run is the same for everyone, and is scaled to
// fit. On a portrait window it is also turned: x and y swap on screen, which
// the simulation never sees.

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface View {
  /** The arena's size in engine units. */
  readonly arena: Size;
  /** CSS pixels per engine unit. */
  readonly scale: number;
  /** Where the arena's top-left corner lands, in CSS pixels. */
  readonly x: number;
  readonly y: number;
  /** Engine x runs down the screen and engine y runs across it. */
  readonly turned: boolean;
}

export const DAILY_ARENA: Size = { width: 1280, height: 720 };

/** The arena is the window. */
export function windowView(width: number, height: number): View {
  return { arena: { width, height }, scale: 1, x: 0, y: 0, turned: false };
}

/** Fits a fixed arena inside the window, centred, turned if that makes it larger. */
export function fitView(width: number, height: number, arena: Size): View {
  const upright = Math.min(width / arena.width, height / arena.height);
  const sideways = Math.min(width / arena.height, height / arena.width);
  const turned = sideways > upright;
  const scale = turned ? sideways : upright;
  const shownWidth = (turned ? arena.height : arena.width) * scale;
  const shownHeight = (turned ? arena.width : arena.height) * scale;
  return { arena, scale, x: (width - shownWidth) / 2, y: (height - shownHeight) / 2, turned };
}

export function toScreen(v: View, x: number, y: number): { x: number; y: number } {
  return v.turned
    ? { x: v.x + y * v.scale, y: v.y + x * v.scale }
    : { x: v.x + x * v.scale, y: v.y + y * v.scale };
}

export function toArena(v: View, x: number, y: number): { x: number; y: number } {
  const ax = (x - v.x) / v.scale;
  const ay = (y - v.y) / v.scale;
  return v.turned ? { x: ay, y: ax } : { x: ax, y: ay };
}
