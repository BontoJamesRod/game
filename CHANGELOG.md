# Changelog

All notable changes to Driftlight. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
