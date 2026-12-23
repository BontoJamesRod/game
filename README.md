# Driftlight

[![CI](https://github.com/BontoJamesRod/game/actions/workflows/ci.yml/badge.svg)](https://github.com/BontoJamesRod/game/actions/workflows/ci.yml)
[![Deploy](https://github.com/BontoJamesRod/game/actions/workflows/pages.yml/badge.svg)](https://bontojamesrod.github.io/game/)

**Steer a point of light through a living current.** Driftlight is an abstract survival game for the browser, with four ways to play and a daily challenge. Its particle simulation is written in Rust and compiled to WebAssembly; everything you see is drawn by a multi-pass WebGL2 pipeline.

![Gameplay: the player's shockwave has just cleared a hole in the particle field](docs/gameplay.jpg)

**[▶ Play it in your browser](https://bontojamesrod.github.io/game/)**. It works with mouse, keyboard, touch or a gamepad and needs no install.

## How to play

| | Mouse / touch / keyboard | Gamepad |
|---|---|---|
| **Move** | The light follows your mouse or a dragged finger, or <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> / arrow keys | Left stick (analog speed) or D-pad |
| **Pulse** | Click, tap or <kbd>Space</kbd> to fire a shockwave (costs 30 energy) | A, RB or RT |
| **Pause** | <kbd>Esc</kbd> | Start (B to resume) |
| **Sound** | <kbd>M</kbd> | View / Back |
| **Menus** | Click, <kbd>Tab</kbd>, <kbd>Enter</kbd> | D-pad or stick to move, A to choose, B to go back |

- **Sparks** (gold) are what you're after. Each one adds points and pulse energy, and every 8 in a row raises your multiplier, up to ×8. Let 2.4 seconds pass without one and the combo resets.
- **Shards** (red diamonds) are the threat. They drift in from the edges and hunt you. In Classic, three hits and the light goes out.
- A **pulse** shatters every shard its wavefront crosses and blasts the current outward.
- **Graze** an armed shard (pass close without touching it) for bonus points and energy. A graze also keeps your combo alive.
- A **prism** (rainbow crystal) first appears 12 to 18 seconds into a run, then 18 to 28 seconds after the last one is taken or fades. It stays for 9 seconds. Grab it to set off a **nova**: a free shockwave that crosses the whole screen, a full energy bar and a moment of invulnerability.
- Each **wave** lasts 22 seconds in Classic. The swarm then grows, hunts harder, and the current speeds up.

### Modes

Pick one on the title screen. They share the same engine and controls but have different rules, and each keeps its own best score.

| Mode | How it plays | How it ends |
|---|---|---|
| **Classic** | Endless waves, three points of health | Three hits |
| **Rush** | 90 seconds to score all you can. Waves come every 15 seconds and prisms more often. | Time runs out. A hit costs 5 seconds and your combo. |
| **Hunter** | The roles are reversed: shards turn green and run from *you*. Catch them to feed your light. A pulse drags them closer but burns light. | Your light drains, faster each wave, until it is gone |
| **Zen** | No shards and no waves, and pulses are free | When you leave |

![Hunter mode: green shards scatter from the player, whose light is burning down](docs/hunter.jpg)

### Daily challenge

Once a day (midnight UTC) there is a new seeded run with a **mutator** that bends the rules:

| Mutator | Rule | Score |
|---|---|---|
| Riptide | Currents run 60% faster | +15% |
| Swarm | Half again as many shards | +25% |
| Glass Cannon | One hit ends the run | ×2 |
| Magnetic | Sparks pull from twice as far; shards hunt harder | +10% |
| Overcharged | Pulses cost half; the swarm is larger | ±0 |
| Stillwater | The current nearly stops and shards give chase | +10% |

The seed comes from the date (FNV-1a hash of `YYYY-MM-DD`), so everyone gets the same spark layout, prism timing, current and swarm. That holds on any device:

- **Any screen.** The daily is always played in a 1280 × 720 arena, scaled to fit your window. On a phone held upright the arena is turned on its side so it still fills the screen.
- **Any graphics quality.** The gameplay pools never depend on the particle budget (see below).

Each day keeps its own best score, and **Copy result** puts a shareable summary on the clipboard.

### Settings

**Quality** (Low, Medium, High, Ultra) scales the number of particles from 0.45× to 1.8× of the screen-sized default. **Screen shake** can be turned off, and **volume** steps from 0 to 100%. They are saved in your browser and the whole screen works with a gamepad.

## What's interesting under the hood

The game is split down the middle. **Rust owns the simulation** and **TypeScript owns everything the player sees and hears**. They meet at a deliberately tiny boundary.

- **A dependency-free Rust engine with a hand-written C ABI.** There is no `wasm-bindgen` or other glue code, and the module has zero imports. The 80 KB `.wasm` exports 15 `dl_*` functions plus its memory.
- **Zero-copy rendering.** The engine writes `[x, y, size, tint]` for every particle into a buffer that stays at one address. JavaScript wraps that memory in a `Float32Array` and hands it straight to `gl.bufferData`. Nothing is serialised or copied in between. The views are rebuilt automatically if WebAssembly memory grows.
- **Deterministic simulation.** A seeded xorshift RNG, a fixed 120 Hz timestep and no hidden global state mean the same seed and inputs always produce bit-identical output. The daily challenge is built on this: `dl_start_seeded` restarts the gameplay RNG, flow field and clock from the date's seed.
- **Graphics settings can't change the game.** Sparks, the prism and shards come from fixed pools sized by the arena alone. The particle budget only decides how much cosmetic dust there is. A test runs one seeded game in two worlds with different creation seeds and budgets (2,000 vs 9,000 particles), and checks that every gameplay value matches bit for bit.
- **Swept collisions.** A shockwave remembers its radius from the previous step, and any shard between the two radii is caught. That way the nova, which crosses any screen in 0.75 seconds, can't skip over a shard, even with a large timestep. A graze uses entry and exit margins (hysteresis), so a shard hovering at the edge can't farm points.
- **Game modes are data.** A mode is one `Rules` value in [`engine/src/mode.rs`](engine/src/mode.rs): what drains, what ends the run, whether shards hunt or flee. The daily's mutators scale the numbers on top. The simulation has no per-mode code paths beyond reading those rules.
- **Divergence-free flow field.** Particles follow the *curl* of layered gradient noise, so they swirl and braid instead of collapsing into sinks. The field is baked onto a coarse grid 30 times a second and sampled bilinearly. That makes each particle's lookup a few multiply-adds instead of four noise evaluations.
- **Spatial hashing by counting sort.** The swarm's separation forces use a uniform grid that is rebuilt every step in O(n) with no allocations.
- **Struct-of-arrays layout.** Positions, velocities and kinds live in parallel `Vec`s in fixed slots, so the hot loop walks contiguous memory and nothing allocates after start-up.
- **A WebGL2 pipeline with four passes per frame:**
  1. A domain-warped fractal-noise "aurora", rendered at half resolution because it is soft anyway.
  2. A trail buffer faded toward black each frame, using half-float (`RGBA16F`) storage when available. On 8-bit targets it falls back to multiply plus a tiny subtract, which keeps trails from ghosting forever.
  3. Every particle splatted additively as a shaped point sprite: soft motes, flared sparks, hard-edged diamonds, a spinning rainbow prism. A second, much smaller sprite layer from TypeScript adds the player's comet trail and the death burst.
  4. A composite pass that turns each shockwave into an expanding refractive lens. It then adds the player, chromatic aberration on hits, a rainbow edge bloom on a nova, a red pulse when a run is nearly over, the death shockwave, a vignette, filmic tone mapping and grain.
- **Game feel.** Hit-stop on a hit, slow motion on a nova and at death, floating score popups, and controller rumble.
- **Procedural audio.** Every sound is synthesised live with the Web Audio API: notes that climb a pentatonic scale as your combo grows, a drone that brightens with your multiplier, and a short echo for space. The repo has no audio files.
- **Accessibility and polish.** It honours `prefers-reduced-motion` (no screen shake or aberration) and has a screen-shake switch. It is fully playable with a keyboard or a gamepad, and the on-screen hints follow whichever you're using. It pauses when you switch tabs, survives a lost WebGL context, and lays itself out for phones.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser main thread (TypeScript)"]
    Input["Input<br/>mouse · touch · keys"] --> Game["Game loop<br/>fixed-step accumulator"]
    Pad["Gamepad<br/>polled each frame"] --> Game
    Daily["Daily<br/>date → seed + mutator"] --> Game
    Game --> HUD["HUD + menus<br/>(DOM)"]
    Game --> Audio["Sound<br/>(Web Audio)"]
    Game --> FX["Effects<br/>trail · bursts"]
    FX --> Renderer
    Game --> Renderer["Renderer<br/>(WebGL2, 4 passes)"]
  end
  subgraph Wasm["WebAssembly linear memory (Rust)"]
    World["World::step()<br/>flow field · swarm · shockwaves · prism · scoring"]
    RB[("render buffer<br/>x, y, size, tint")]
    SB[("state block<br/>score · health · rings · events")]
    World --> RB
    World --> SB
  end
  Game -- "dl_start / dl_start_seeded / dl_set_target / dl_request_pulse / dl_step" --> World
  RB -- "Float32Array view, zero-copy" --> Renderer
  SB -- "Float32Array view" --> Game
```

**One frame:**

1. Mouse, touch, keys or the gamepad become a steering target, plus any pulse presses.
2. The accumulator runs as many fixed 1/120 s engine steps as real time demands. It is capped, so a stalled tab cannot cause a death spiral.
3. The game reads event counters from the state block (sparks collected, hits taken, shards broken, grazes, prisms, waves cleared). It turns them into sound, screen shake, rumble, popups and banners, then clears them.
4. The renderer draws straight from the particle buffer, and the HUD updates only the DOM nodes whose values changed.

The shared layout lives in [`engine/src/abi.rs`](engine/src/abi.rs) and is mirrored in [`src/abi.ts`](src/abi.ts). An integration test fails if the two disagree.

## Performance

The engine's own benchmark (`npm run bench`) uses a 1920×1080 arena with a live run, the player circling and pulsing:

| Particles | Time per step | Per particle | Share of a 120 Hz frame |
|---:|---:|---:|---:|
| 5,000 | 0.28 ms | 56 ns | 3.4% |
| 10,000 | 0.38 ms | 38 ns | 4.6% |
| 20,000 | 0.62 ms | 31 ns | 7.4% |
| 40,000 | 1.14 ms | 28 ns | 13.6% |
| 80,000 | 2.37 ms | 30 ns | 28.5% |

<sub>Native release build on a 4-core cloud VM. The cost per particle falls as the count rises because baking the flow field is a fixed cost shared by every particle. In the browser, the WebAssembly build stepped about 9,700 particles in about 0.45 ms per step.</sub>

By default the game sizes the particle count to your screen: about 3,000 to 18,000 at High quality, a little fewer on touch devices. The Quality setting scales that from 0.45× to 1.8×. Add `?particles=40000` to the URL to pin it, and `?debug` (or press <kbd>`</kbd>) for a live overlay of FPS, simulation time, particle count, mode, input device and memory.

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
| `npm run test:e2e` | Build, then play the game in Chromium, Firefox and WebKit (run `npx playwright install` once first). Add `-- --project=firefox` for just one |
| `npm run bench` | Run the native engine benchmark |
| `npm run typecheck` | Run `tsc --noEmit` |

## Tests

- **80 Rust tests** cover the core: RNG distribution, noise bounds and continuity, flow-field divergence, spatial-grid correctness against brute force, and gameplay rules. The rules include scoring and combos, shard arming and invulnerability, pulses and cooldowns, shockwave shattering, wave escalation, resizing, junk input, determinism and the raw C ABI. Newer tests cover:
  - seeded runs that match across particle budgets and world seeds;
  - each mode: how it ends, what a hit costs, prey fleeing and being caught, and rules not leaking into the next run;
  - each mutator;
  - the prism's schedule and nova;
  - a nova that can't tunnel past shards at a large timestep;
  - grazes, including hysteresis, no graze on a hit, and none while invulnerable;
  - quitting to the title screen.
- **77 TypeScript tests** cover:
  - input and layout helpers, gamepad dead zones and D-pad vectors;
  - daily seeds, mutator choice and the countdown;
  - fitting and turning the daily arena on eight window shapes;
  - the mode table, the countdown clock and per-mode best scores;
  - settings parsing that tolerates broken storage;
  - the sprite-effects system.
  
  They also load **the real compiled `.wasm`** in Node and drive it through the same wrapper the game uses. That checks the ABI contract, the zero-import module, determinism across instances, particle budgets and window sizes, modes, mutators, rebuilding the world, event clearing, bounds and finite state, and growing memory.

- **29 browser tests** ([`e2e/`](e2e)) play the production build with Playwright, each in Chromium, Firefox and WebKit (Safari's engine). They read the engine's state through the `?debug` probe and wait on that, not on the clock. They cover:
  - every mode, from the title screen into a run, and to game over for Classic, Hunter and the daily;
  - mouse, keyboard and gamepad control;
  - the daily playing the same run in three window shapes, and turning on an upright one;
  - settings and best scores surviving a reload or a quit;
  - what is on the canvas: particles, sparks, red hunters, green prey, and recovery from a lost WebGL context;
  - the title screen fitting eight window sizes and the game-over screen five, upright and sideways, with nothing cut off or covered.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `rustfmt`, `clippy -D warnings`, all three test suites and a production build on every push and pull request. If a browser test fails, its report and screenshots are attached to the run.

## Deploying

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) runs that same CI on every push to `main`. Only if it passes does it publish the build the browser tests played to GitHub Pages. Turn it on once under **Settings → Pages → Build and deployment → Source: GitHub Actions**. The build uses relative asset paths, so it works from any sub-path.

## Project layout

```
engine/                 Rust simulation (compiled to WebAssembly)
  src/lib.rs            C ABI exported to JavaScript
  src/abi.rs            shared buffer layout (mirrored in src/abi.ts)
  src/world.rs          particles, player, shockwaves, prism, grazes, scoring, waves + tests
  src/mode.rs           rules for Classic, Rush, Hunter and Zen
  src/mutator.rs        daily-challenge rule changes
  src/field.rs          curl-noise flow field baked to a grid
  src/grid.rs           counting-sort spatial hash
  src/noise.rs          seeded gradient noise and fBm
  src/rng.rs            seeded xorshift64* RNG
  examples/bench.rs     native throughput benchmark
src/                    TypeScript front end
  main.ts               boot: load engine, size the swarm, start the loop
  game.ts               frame loop, fixed timestep, events, modes, game feel
  engine.ts             typed zero-copy wrapper around the wasm exports
  renderer/             WebGL2 pipeline and GLSL shaders
  effects.ts            small sprite system: comet trail, bursts
  audio.ts              procedural Web Audio sound
  input.ts              mouse, touch and keyboard steering
  gamepad.ts            Gamepad API polling, dead zones, edge-detected buttons
  view.ts               maps the arena onto the window, scaled or turned
  modes.ts              mode names and copy, per-mode best scores
  daily.ts              date → seed and mutator, countdown, share text
  settings.ts           quality, shake and volume, persisted
  hud.ts                DOM overlay: HUD, menus, popups, focus navigation
tests/                  Vitest: unit tests + wasm integration tests
e2e/                    Playwright: the built game, played in a real browser
scripts/build-wasm.mjs  cargo build + copy the module for Vite
```

## Design decisions

- **Why no `wasm-bindgen`?** The boundary is a dozen numeric calls and two buffers. A hand-written ABI keeps the module tiny with zero imports, removes a build tool, and makes the contract between the two languages explicit and testable.
- **Why a fixed timestep?** Physics that depends on frame rate behaves differently at 60 Hz and 144 Hz. A fixed 120 Hz step makes the game feel identical on every display and makes the simulation deterministic.
- **Why let the GPU draw the player and shockwaves analytically?** They are drawn as signed-distance shapes in the composite shader, not as sprites. That keeps them razor sharp at any size or pixel density, and lets a shockwave bend the light behind it.

## Known issues

- **Slow devices run in slow motion.** The game takes at most 8 simulation steps per frame. Below 15 frames per second it slows down rather than skipping ahead, which makes a run easier.
- **Scores are honour-system.** Best scores live in the browser's storage and can be edited there. A public leaderboard would need server-side replay checks.
- **Menus scroll in very small windows.** They fit phones held sideways, but not windows under about 280 pixels tall, or 320 on the narrowest phones.
- **No tests on real devices.** The browser tests run Chromium, Firefox and WebKit on Linux with software graphics. WebKit is Safari's engine, but not Safari itself, and real phones and graphics cards are not covered.

Found something else? [Open an issue](https://github.com/BontoJamesRod/game/issues/new).

## Ideas for later

- Run the simulation in a Web Worker with `SharedArrayBuffer`, so physics and rendering overlap.
- Use WebAssembly SIMD (`core::arch::wasm32`) in the particle loop.
- Shareable replays: record the inputs of a daily run and play them back through the deterministic engine.
- An online daily leaderboard.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each version.

## License

[MIT](LICENSE)
