# Changelog

All notable changes to Driftlight. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.4.3] - 2026-12-23

### Added

- The browser tests now also run in Firefox and in WebKit, Safari's engine. All three must pass before the site is published.

### Fixed

- Leaving or reloading the page while sound was starting logged an error in Firefox.

## [0.4.2] - 2026-12-22

### Changed

- The title and game-over screens use two columns on phones held sideways and in other short windows, so nothing has to be scrolled to. Everything stays clear of the notch and the speaker button.
- Larger buttons for thumbs on those screens.

### Fixed

- Play moved a few pixels when Zen was picked.
- The title screen scrolled slightly at some window heights once there were best scores to show.
- Long scores ran past the edge of the game-over screen on the narrowest phones.

## [0.4.1] - 2026-12-22

### Added

- Browser tests: Playwright plays the production build in Chromium on every push, and the site is published only if they pass.

### Fixed

- The game stayed black after the browser lost and restored its WebGL context, which can happen when a graphics driver resets or a laptop wakes up.

## [0.4.0] - 2026-12-22

### Changed

- **The daily challenge is the same run on every screen.** It is played in a fixed 1280 × 720 arena, scaled to fit the window and turned on its side on a phone held upright. Rotating the phone mid-run is fine. The other modes still fill the window.
- Resizing the window moves everything in proportion. Enlarging it used to leave the new area empty, and shrinking it could wrap a shard onto the player.

## [0.3.0] - 2026-12-22

### Added

- **Three new modes** beside Classic, picked on the title screen. Each has its own rules, HUD and best score, and the last one picked is remembered.
  - **Rush:** 90 seconds, no lives. A hit costs 5 seconds and your combo.
  - **Hunter:** shards turn green and flee. Your light burns down, faster each wave, and only catching them keeps it going. Pulses pull prey in instead of breaking it.
  - **Zen:** no shards, no waves, no end, free pulses.
- The clock ticks through the last 10 seconds of a Rush run, and the screen edges warn when a run in any mode is nearly over.
- A "Known issues" section in the README.

### Fixed

- The title overflowed sideways on screens 320 pixels wide.

### Changed

- Engine ABI v3: `dl_start` takes a mode, and the state block gained the mode, the time left and a catch counter.
- CI and deploy workflows use action releases that run on Node 24, because GitHub is retiring Node 20.

## [0.2.0] - 2026-12-22

### Added

- **Gamepad support.** Steer with the left stick (analog speed, radial dead zone) or the D-pad. Pulse with A, RB or RT, pause with Start, mute with View/Back. Menus are fully navigable with the controller, it rumbles on hits, pulses and novas, and the on-screen hints switch to controller labels.
- **Daily challenge.** One seeded run per UTC day (the same seed and mutator for everyone; the same run on the same window size), with a rule-changing *mutator*: Riptide, Swarm, Glass Cannon, Magnetic, Overcharged or Stillwater. It keeps a separate best score for each day, shows a countdown to the next challenge, and lets you copy your result to share.
- **Prism power-up.** A rainbow crystal appears 12–18 seconds into a run, then 18–28 seconds after the last one, and stays for 9. Grab it to set off a **nova**: a free shockwave that crosses the whole screen, a full energy bar and a moment of invulnerability.
- **Grazes.** Brush past an armed shard without touching it for bonus points and energy, and to keep a running combo alive.
- **Settings screen.** Quality (Low, Medium, High, Ultra), screen shake on or off, and volume, all saved between visits and usable with a controller.
- **More feedback.** Floating score popups, hit-stop on hits, slow motion on novas and at death, a comet trail behind the player, a death burst, a red edge pulse on your last point of health, and new sounds for grazes, prisms and novas.
- Quit to menu from the pause screen, and back to the menu from game over.

### Fixed

- Clicking the speaker button during a run made <kbd>Space</kbd> toggle the sound instead of firing a pulse.
- Quitting or restarting from the pause screen lost a new best score.
- Holding <kbd>Esc</kbd>, <kbd>M</kbd> or <kbd>`</kbd> toggled over and over.
- The player's glow used `pow()` on a negative number, which is undefined in GLSL and could draw garbage on some GPUs.
- GitHub Pages deployed without running the tests first.

### Changed

- Engine ABI v2: `dl_start_seeded` and `dl_attract`, plus nine new fields in the state block.
- Sparks and shards now come from fixed pools sized by the arena alone. The particle budget (and so the quality setting) only changes the amount of dust, so graphics settings never change how a seeded run plays.
- Shockwaves use a swept collision test, so a fast ring cannot step over a shard between two steps.
- Max health and pulse cost now come from the engine's state block instead of being hard-coded in the UI, because mutators change them.

## [0.1.0] - 2026-11-30

- First release: Rust/WebAssembly particle engine with a hand-written C ABI, WebGL2 four-pass renderer, procedural audio, tests, CI and GitHub Pages deployment.
