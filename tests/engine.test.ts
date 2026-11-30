// Integration tests: load the real compiled engine (src/generated/*.wasm) in
// Node and drive it through the same TypeScript wrapper the game uses.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { FLOATS_PER_PARTICLE, Kind, MAX_ENERGY, MAX_HEALTH, PULSE_COST, Phase, S } from '../src/abi';
import { Engine, type WorldOptions } from '../src/engine';

const WASM_PATH = fileURLToPath(new URL('../src/generated/driftlight_engine.wasm', import.meta.url));
const DT = 1 / 120;
const OPTIONS: WorldOptions = { seed: 42, width: 960, height: 540, capacity: 4_000 };

let wasm: Uint8Array<ArrayBuffer>;

beforeAll(() => {
  wasm = new Uint8Array(readFileSync(WASM_PATH));
});

function make(options: Partial<WorldOptions> = {}): Promise<Engine> {
  return Engine.load(wasm, { ...OPTIONS, ...options });
}

function run(engine: Engine, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) engine.step(DT);
}

describe('engine ABI', () => {
  it('exposes a module with no imports', () => {
    const mod = new WebAssembly.Module(wasm);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const names = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(names).toContain('dl_step');
    expect(names).toContain('memory');
  });

  it('agrees with src/abi.ts on the layout', async () => {
    const engine = await make();
    expect(engine.state.length).toBe(S.LEN);
    expect(engine.particles.length).toBe(OPTIONS.capacity * FLOATS_PER_PARTICLE);
    expect(engine.state[S.PARTICLES]).toBe(OPTIONS.capacity);
    engine.dispose();
  });

  it('starts on the title screen with the run not begun', async () => {
    const engine = await make();
    expect(engine.state[S.PHASE]).toBe(Phase.Attract);
    expect(engine.state[S.HEALTH]).toBe(MAX_HEALTH);
    engine.dispose();
  });
});

describe('simulation through the wrapper', () => {
  it('starts a run', async () => {
    const engine = await make();
    engine.start();
    run(engine, 0.5);
    expect(engine.state[S.PHASE]).toBe(Phase.Playing);
    expect(engine.state[S.WAVE]).toBe(1);
    expect(engine.state[S.ENERGY]).toBeGreaterThan(0);
    expect(engine.state[S.ENERGY]).toBeLessThanOrEqual(MAX_ENERGY);
    engine.dispose();
  });

  it('steers the player toward the target', async () => {
    const engine = await make();
    engine.start();
    engine.setTarget(100, 100, true);
    run(engine, 1.5);
    expect(engine.state[S.PLAYER_X]).toBeLessThan(200);
    expect(engine.state[S.PLAYER_Y]).toBeLessThan(200);
    engine.dispose();
  });

  it('is deterministic for a seed and input sequence', async () => {
    const a = await make();
    const b = await make();
    for (const e of [a, b]) {
      e.start();
      e.setTarget(800, 400, true);
    }
    for (let i = 0; i < 360; i++) {
      if (i === 120) {
        a.pulse();
        b.pulse();
      }
      a.step(DT);
      b.step(DT);
    }
    expect(Array.from(a.particles)).toEqual(Array.from(b.particles));
    expect(Array.from(a.state)).toEqual(Array.from(b.state));
    a.dispose();
    b.dispose();
  });

  it('fires a pulse, reports it once, then clears the event', async () => {
    const engine = await make();
    engine.start();
    const before = engine.state[S.ENERGY]!;
    engine.pulse();
    engine.step(DT);
    expect(engine.state[S.EV_PULSES]).toBe(1);
    expect(engine.state[S.ENERGY]).toBeLessThan(before - PULSE_COST + 1);
    const ringStrength = engine.state[S.RING_BASE + 3]!;
    expect(ringStrength).toBeGreaterThan(0);
    engine.clearEvents();
    expect(engine.state[S.EV_PULSES]).toBe(0);
    engine.dispose();
  });

  it('spawns a swarm of shards once the run is on', async () => {
    const engine = await make();
    engine.start();
    run(engine, 2);
    const p = engine.particles;
    let shards = 0;
    for (let i = 0; i < engine.particleCount; i++) {
      const tint = p[i * FLOATS_PER_PARTICLE + 3]!;
      const size = p[i * FLOATS_PER_PARTICLE + 2]!;
      if (Math.floor(tint) === Kind.Shard && size > 0) shards++;
    }
    expect(shards).toBeGreaterThan(10);
    expect(engine.state[S.SHARDS_ACTIVE]).toBe(shards);
    engine.dispose();
  });

  it('keeps every particle inside the arena and every value finite', async () => {
    const engine = await make();
    engine.start();
    engine.setTarget(10, 10, true);
    run(engine, 3);
    engine.resize(500, 400);
    run(engine, 1);
    const p = engine.particles;
    for (let i = 0; i < engine.particleCount; i++) {
      const x = p[i * 4]!;
      const y = p[i * 4 + 1]!;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(500);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(400);
    }
    expect(Array.from(engine.state).every(Number.isFinite)).toBe(true);
    engine.dispose();
  });

  it('keeps its views valid after wasm memory grows', async () => {
    const first = await make();
    // Allocating more worlds in the same module is not what the game does, but
    // a fresh module per engine means growth must be handled per instance.
    const big = await make({ capacity: 60_000 });
    big.start();
    run(big, 0.1);
    expect(big.particles.length).toBe(60_000 * FLOATS_PER_PARTICLE);
    expect(big.state[S.PHASE]).toBe(Phase.Playing);
    first.dispose();
    big.dispose();
  });
});
