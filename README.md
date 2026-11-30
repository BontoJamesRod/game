# Driftlight

[![CI](https://github.com/BontoJamesRod/game/actions/workflows/ci.yml/badge.svg)](https://github.com/BontoJamesRod/game/actions/workflows/ci.yml)
[![Deploy](https://github.com/BontoJamesRod/game/actions/workflows/pages.yml/badge.svg)](https://bontojamesrod.github.io/game/)

**Steer a point of light through a living current.** Driftlight is an abstract survival game for the browser. Its particle simulation is written in Rust and compiled to WebAssembly; everything you see is drawn by a multi-pass WebGL2 pipeline.

![Gameplay: the player's shockwave has just cleared a hole in the particle field](docs/gameplay.jpg)

**[▶ Play it in your browser](https://bontojamesrod.github.io/game/)**. It works with mouse, keyboard or touch and needs no install.

## How to play

| | |
|---|---|
| **Move** | The light follows your mouse, a dragged finger, or <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> / arrow keys |
| **Pulse** | Click, tap or <kbd>Space</kbd> to fire a shockwave (costs 30 energy) |
| **Pause / Sound** | <kbd>Esc</kbd> / <kbd>M</kbd> |

- **Sparks** (gold) are what you're after. Each one adds points and pulse energy, and every 8 in a row raises your multiplier, up to ×8. Let 2.4 seconds pass without one and the combo resets.
- **Shards** (red diamonds) are the threat. They drift in from the edges and hunt you. Three hits and the light goes out.
- A **pulse** shatters every shard its wavefront crosses and blasts the current outward.
- Each **wave** lasts 22 seconds. The swarm then grows, hunts harder, and the current speeds up.

## What's interesting under the hood

The game is split down the middle. **Rust owns the simulation** and **TypeScript owns everything the player sees and hears**. They meet at a deliberately tiny boundary.

- **A dependency-free Rust engine with a hand-written C ABI.** There is no `wasm-bindgen` or other glue code, and the module has zero imports. The 72 KB `.wasm` exports 13 `dl_*` functions plus its memory.
- **Zero-copy rendering.** The engine writes `[x, y, size, tint]` for every particle into a buffer that stays at one address. JavaScript wraps that memory in a `Float32Array` and hands it straight to `gl.bufferData`. Nothing is serialised or copied in between. The views are rebuilt automatically if WebAssembly memory grows.
- **Deterministic simulation.** A seeded xorshift RNG, a fixed 120 Hz timestep and no hidden global state mean the same seed and inputs always produce bit-identical output. The tests rely on this, and it would also make replays possible.
- **Divergence-free flow field.** Particles follow the *curl* of layered gradient noise, so they swirl and braid instead of collapsing into sinks. The field is baked onto a coarse grid 30 times a second and sampled bilinearly. That makes each particle's lookup a few multiply-adds instead of four noise evaluations.
- **Spatial hashing by counting sort.** The swarm's separation forces use a uniform grid that is rebuilt every step in O(n) with no allocations.
- **Struct-of-arrays layout.** Positions, velocities and kinds live in parallel `Vec`s in fixed slots, so the hot loop walks contiguous memory and nothing allocates after start-up.
- **A WebGL2 pipeline with four passes per frame:**
  1. A domain-warped fractal-noise "aurora", rendered at half resolution because it is soft anyway.
  2. A trail buffer faded toward black each frame, using half-float (`RGBA16F`) storage when available. On 8-bit targets it falls back to multiply plus a tiny subtract, which keeps trails from ghosting forever.
  3. Every particle splatted additively as a shaped point sprite: soft motes, flared sparks, hard-edged diamonds.
  4. A composite pass that turns each shockwave into an expanding refractive lens, then adds the player, chromatic aberration on hits, a vignette, filmic tone mapping and grain.
- **Procedural audio.** Every sound is synthesised live with the Web Audio API: notes that climb a pentatonic scale as your combo grows, a drone that brightens with your multiplier, and a short echo for space. The repo has no audio files.
- **Accessibility and polish.** It honours `prefers-reduced-motion` (no screen shake or aberration) and is fully keyboard playable. It pauses when you switch tabs, survives a lost WebGL context, and lays itself out for phones.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser main thread (TypeScript)"]
    Input["Input<br/>mouse · touch · keys"] --> Game["Game loop<br/>fixed-step accumulator"]
    Game --> HUD["HUD + menus<br/>(DOM)"]
    Game --> Audio["Sound<br/>(Web Audio)"]
    Game --> Renderer["Renderer<br/>(WebGL2, 4 passes)"]
  end
  subgraph Wasm["WebAssembly linear memory (Rust)"]
    World["World::step()<br/>flow field · swarm · shockwaves · scoring"]
    RB[("render buffer<br/>x, y, size, tint")]
    SB[("state block<br/>score · health · rings · events")]
    World --> RB
    World --> SB
  end
  Game -- "dl_set_target / dl_request_pulse / dl_step" --> World
  RB -- "Float32Array view, zero-copy" --> Renderer
  SB -- "Float32Array view" --> Game
```

**One frame:**

1. Input becomes a steering target, plus any pulse presses.
2. The accumulator runs as many fixed 1/120 s engine steps as real time demands. It is capped, so a stalled tab cannot cause a death spiral.
3. The game reads event counters from the state block (sparks collected, hits taken, shards broken, waves cleared) and turns them into sound, screen shake and banners. It then clears them.
4. The renderer draws straight from the particle buffer, and the HUD updates only the DOM nodes whose values changed.

The shared layout lives in [`engine/src/abi.rs`](engine/src/abi.rs) and is mirrored in [`src/abi.ts`](src/abi.ts). An integration test fails if the two disagree.

## Performance

The engine's own benchmark (`npm run bench`) uses a 1920×1080 arena with a live run, the player circling and pulsing:

| Particles | Time per step | Per particle | Share of a 120 Hz frame |
|---:|---:|---:|---:|
| 5,000 | 0.33 ms | 65 ns | 3.9% |
| 10,000 | 0.46 ms | 46 ns | 5.5% |
| 20,000 | 0.71 ms | 35 ns | 8.5% |
| 40,000 | 1.38 ms | 35 ns | 16.6% |
| 80,000 | 2.56 ms | 32 ns | 30.8% |

<sub>Native release build on a 4-core cloud VM. The cost per particle falls as the count rises because baking the flow field is a fixed cost shared by every particle. In the browser, the WebAssembly build stepped about 9,700 particles in about 0.45 ms per step.</sub>

By default the game sizes the swarm to your screen: about 3,000 to 18,000 particles, a little fewer on touch devices. Add `?particles=40000` to the URL to push it, and `?debug` (or press <kbd>`</kbd>) for a live overlay of FPS, simulation time, particle count and memory.

## Running it locally

You need **Rust** (stable; [`rust-toolchain.toml`](rust-toolchain.toml) adds the `wasm32-unknown-unknown` target automatically), **Node 20.19+** and **npm 11+**. npm 10 crashes resolving this dependency tree; if `npm ci` fails, run `npm install -g npm@11` first.

```bash
npm ci
```

```bash
npm run dev
```

`npm run dev` compiles the engine to WebAssembly, then starts Vite at http://localhost:5173.

| Command | What it does |
|---|---|
| `npm run dev` | Build the engine, start the dev server |
| `npm run build` | Build the engine, typecheck, and bundle to `dist/` |
| `npm test` | Build the engine, run the TypeScript and integration tests |
| `npm run test:engine` | Run the Rust unit tests (`cargo test`) |
| `npm run bench` | Run the native engine benchmark |
| `npm run typecheck` | Run `tsc --noEmit` |

## Tests

- **45 Rust tests** cover the core: RNG distribution, noise bounds and continuity, flow-field divergence, spatial-grid correctness against brute force, and gameplay rules. The rules include scoring and combos, shard arming and invulnerability, pulses and cooldowns, shockwave shattering, wave escalation, resizing, junk input, determinism and the raw C ABI.
- **23 TypeScript tests** cover the input and layout helpers. They also load **the real compiled `.wasm`** in Node and drive it through the same wrapper the game uses. That checks the ABI contract, zero-import module, determinism across instances, event clearing, bounds and finite state, and growing memory.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `rustfmt`, `clippy -D warnings`, both test suites and a production build on every push and pull request.

## Deploying

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) builds and publishes the game to GitHub Pages on every push to `main`. Turn it on once under **Settings → Pages → Build and deployment → Source: GitHub Actions**. The build uses relative asset paths, so it works from any sub-path.

## Project layout

```
engine/                 Rust simulation (compiled to WebAssembly)
  src/lib.rs            C ABI exported to JavaScript
  src/abi.rs            shared buffer layout (mirrored in src/abi.ts)
  src/world.rs          particles, player, shockwaves, scoring, waves + tests
  src/field.rs          curl-noise flow field baked to a grid
  src/grid.rs           counting-sort spatial hash
  src/noise.rs          seeded gradient noise and fBm
  src/rng.rs            seeded xorshift64* RNG
  examples/bench.rs     native throughput benchmark
src/                    TypeScript front end
  main.ts               boot: load engine, size the swarm, start the loop
  game.ts               frame loop, fixed timestep, events, effects
  engine.ts             typed zero-copy wrapper around the wasm exports
  renderer/             WebGL2 pipeline and GLSL shaders
  audio.ts              procedural Web Audio sound
  input.ts              mouse, touch and keyboard steering
  hud.ts                DOM overlay: HUD, menus, banners
tests/                  Vitest: unit tests + wasm integration tests
scripts/build-wasm.mjs  cargo build + copy the module for Vite
```

## Design decisions

- **Why no `wasm-bindgen`?** The boundary is a dozen numeric calls and two buffers. A hand-written ABI keeps the module tiny with zero imports, removes a build tool, and makes the contract between the two languages explicit and testable.
- **Why a fixed timestep?** Physics that depends on frame rate behaves differently at 60 Hz and 144 Hz. A fixed 120 Hz step makes the game feel identical on every display and makes the simulation deterministic.
- **Why let the GPU draw the player and shockwaves analytically?** They are drawn as signed-distance shapes in the composite shader, not as sprites. That keeps them razor sharp at any size or pixel density, and lets a shockwave bend the light behind it.

## Ideas for later

- Run the simulation in a Web Worker with `SharedArrayBuffer`, so physics and rendering overlap.
- Use WebAssembly SIMD (`core::arch::wasm32`) in the particle loop.
- Seeded daily challenges and shareable replays, which the deterministic engine already allows.
- Gamepad support.

## License

[MIT](LICENSE)
