// Integration tests: load the real compiled engine (src/generated/*.wasm) in
// Node and drive it through the same TypeScript wrapper the game uses.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { FLOATS_PER_PARTICLE, Kind, MAX_ENERGY, MAX_HEALTH, PULSE_COST, Phase, S } from '../src/abi';
import { Engine, type WorldOptions } from '../src/engine';
import { MODES } from '../src/modes';
import { DAILY_ARENA } from '../src/view';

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

  it('plays a seeded run the same whatever the world seed or particle budget', async () => {
    const a = await make({ seed: 1, capacity: 2_000 });
    const b = await make({ seed: 777, capacity: 9_000 });
    run(a, 0.5); // one of them idled on the title screen first
    const gameplay = (e: Engine) => Array.from(e.state).map((v, i) => (i === S.PARTICLES ? 0 : v));
    for (const e of [a, b]) e.startSeeded(20261222, 2);
    for (let i = 0; i < 600; i++) {
      for (const e of [a, b]) {
        e.setTarget(480 + 300 * Math.cos(i / 90), 270 + 200 * Math.sin(i / 70), true);
        if (i % 150 === 60) e.pulse();
        e.step(DT);
      }
    }
    expect(gameplay(a)).toEqual(gameplay(b));
    expect(a.state[S.MUTATOR]).toBe(2);
    a.dispose();
    b.dispose();
  });

  it('applies a mutator: glass cannon has one point of health', async () => {
    const engine = await make();
    engine.startSeeded(5, 3);
    expect(engine.state[S.MAX_HEALTH]).toBe(1);
    expect(engine.state[S.HEALTH]).toBe(1);
    engine.start();
    expect(engine.state[S.MAX_HEALTH]).toBe(MAX_HEALTH);
    expect(engine.state[S.MUTATOR]).toBe(0);
    expect(engine.state[S.PULSE_COST]).toBe(PULSE_COST);
    engine.dispose();
  });

  it('rebuilds with a new particle budget', async () => {
    const engine = await make();
    engine.rebuild({ ...OPTIONS, capacity: 12_000 });
    expect(engine.particleCount).toBe(12_000);
    expect(engine.particles.length).toBe(12_000 * FLOATS_PER_PARTICLE);
    expect(engine.state[S.PARTICLES]).toBe(12_000);
    engine.start();
    run(engine, 0.25);
    expect(engine.state[S.PHASE]).toBe(Phase.Playing);
    engine.dispose();
  });

  it('reserves one prism slot, invisible until it spawns', async () => {
    const engine = await make();
    engine.start();
    const p = engine.particles;
    let prisms = 0;
    for (let i = 0; i < engine.particleCount; i++) {
      if (Math.floor(p[i * FLOATS_PER_PARTICLE + 3]!) === Kind.Prism) {
        prisms++;
        expect(p[i * FLOATS_PER_PARTICLE + 2]).toBe(0);
      }
    }
    expect(prisms).toBe(1);
    expect(engine.state[S.PRISM_LIFE]).toBe(0);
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

describe('modes', () => {
  it('every mode in src/modes.ts starts the matching engine mode', async () => {
    const engine = await make();
    for (const mode of MODES) {
      engine.start(mode.id);
      engine.step(DT);
      expect(engine.state[S.PHASE]).toBe(Phase.Playing);
      expect(engine.state[S.MODE]).toBe(mode.id);
      if (mode.clock > 0) expect(engine.state[S.TIME_LEFT]).toBeCloseTo(mode.clock, 1);
      else expect(engine.state[S.TIME_LEFT]).toBe(-1);
    }
    engine.dispose();
  });

  it('only Classic has lives', async () => {
    const engine = await make();
    for (const mode of MODES) {
      engine.start(mode.id);
      expect(engine.state[S.MAX_HEALTH]).toBe(mode.key === 'classic' ? MAX_HEALTH : 0);
    }
    engine.dispose();
  });

  it('Hunter burns light; Zen pulses are free', async () => {
    const engine = await make();
    engine.start(2);
    engine.setTarget(0, 0, false);
    run(engine, 1);
    expect(engine.state[S.ENERGY]).toBeLessThan(MAX_ENERGY);
    engine.start(3);
    engine.pulse();
    run(engine, 0.1);
    expect(engine.state[S.EV_PULSES]).toBe(1);
    expect(engine.state[S.ENERGY]).toBe(MAX_ENERGY);
    engine.dispose();
  });
});

describe('the daily arena', () => {
  it('plays the same run whatever window the player came from', async () => {
    const windows = [
      { width: 390, height: 844, capacity: 2_000, seed: 1 },
      { width: 1920, height: 1080, capacity: 9_000, seed: 2 },
      { width: 844, height: 390, capacity: 3_000, seed: 3 },
    ];
    const runs: number[][][] = [];
    for (const w of windows) {
      const engine = await make(w);
      run(engine, 0.5 + w.seed * 0.3); // some time on the title screen first
      engine.resize(DAILY_ARENA.width, DAILY_ARENA.height);
      engine.startSeeded(20_261_222, 5);
      const frames: number[][] = [];
      for (let i = 0; i < 8; i++) {
        engine.setTarget(200 + ((i * 370) % 900), 100 + ((i * 230) % 500), true);
        if (i % 3 === 1) engine.pulse();
        run(engine, 1);
        const state = Array.from(engine.state);
        state[S.PARTICLES] = 0; // only the amount of dust may differ
        frames.push(state);
        const p = engine.particles;
        const live: number[] = [];
        for (let k = 0; k < p.length; k += FLOATS_PER_PARTICLE) {
          const kind = Math.floor(p[k + 3]!);
          if (kind !== Kind.Dust && p[k + 2]! > 0) live.push(kind, p[k]!, p[k + 1]!);
        }
        frames.push(live);
      }
      runs.push(frames);
      engine.dispose();
    }
    expect(runs[0]![15]!.length).toBeGreaterThan(100); // there is something to compare
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });
});
