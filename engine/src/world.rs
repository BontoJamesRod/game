//! The game world: particles, player, shockwaves, scoring and waves.
//!
//! Particles are stored as a struct of arrays (`x`, `y`, `vx`, ...) so the hot
//! loop walks contiguous memory. Slots are laid out as
//! `[dust .. | sparks .. | prism | shards ..]` and never move, so no allocation
//! happens after the world is created.
//!
//! The gameplay pools (sparks, the prism, shards) are sized from the arena
//! alone. The particle budget only decides how much dust there is, so a
//! graphics setting can never change how a seeded run plays.

use crate::abi::{self, MAX_RINGS, state};
use crate::field::FlowField;
use crate::grid::SpatialGrid;
use crate::mode::{Mode, Rules};
use crate::mutator::{Modifiers, Mutator};
use crate::noise::Noise;
use crate::rng::Rng;

/// Gameplay tuning. Units are pixels and seconds.
pub mod tuning {
    pub const MAX_DT: f32 = 1.0 / 30.0;
    pub const PLAYER_RADIUS: f32 = 12.0;
    pub const PLAYER_MAX_SPEED: f32 = 540.0;
    pub const PLAYER_RESPONSE: f32 = 9.0;
    pub const MAX_HEALTH: u32 = 3;
    pub const MAX_ENERGY: f32 = 100.0;
    pub const START_ENERGY: f32 = 60.0;
    pub const ENERGY_REGEN: f32 = 3.5;
    pub const SPARK_ENERGY: f32 = 6.0;
    pub const PULSE_COST: f32 = 30.0;
    pub const PULSE_COOLDOWN: f32 = 0.35;
    pub const INVULNERABLE_TIME: f32 = 1.4;
    pub const COMBO_WINDOW: f32 = 2.4;
    pub const RING_SPEED: f32 = 950.0;
    pub const RING_MAX_RADIUS: f32 = 340.0;
    pub const RING_BAND: f32 = 38.0;
    pub const RING_PUSH: f32 = 9_000.0;
    pub const RING_SHATTER_BAND: f32 = 18.0;
    pub const WAKE_RADIUS: f32 = 150.0;
    pub const MAGNET_RADIUS: f32 = 105.0;
    pub const SPARK_POINTS: u32 = 10;
    pub const SHATTER_POINTS: u32 = 25;
    pub const WAVE_BONUS: u32 = 250;
    pub const WAVE_LENGTH: f32 = 22.0;
    pub const SHARD_ARM_TIME: f32 = 0.7;
    pub const SHARD_SEPARATION: f32 = 22.0;
    pub const FIELD_CELL: f32 = 28.0;
    pub const FIELD_BAKE_INTERVAL: f32 = 1.0 / 30.0;
    pub const DUST_FLOW_SPEED: f32 = 70.0;
    pub const SPARK_FLOW_SPEED: f32 = 32.0;
    pub const SHARD_FLOW_SPEED: f32 = 45.0;
    pub const SAFE_SPAWN_DISTANCE: f32 = 240.0;
    /// A shard closer than this (beyond the player's radius) hits it.
    pub const HIT_MARGIN: f32 = 7.0;
    /// Arena area per spark, in square pixels.
    pub const SPARK_AREA: f32 = 14_400.0;
    pub const MIN_SPARKS: usize = 12;
    pub const MAX_SPARKS: usize = 72;
    /// Enough shards for wave 12 at the base rate, on any screen.
    pub const SHARD_POOL: usize = 420;
    pub const MIN_CAPACITY: usize = 1_024;
    /// A graze counts when an armed shard enters this margin and then leaves
    /// past `GRAZE_EXIT` without touching. The gap is hysteresis, so a shard
    /// hovering at the boundary cannot farm points.
    pub const GRAZE_ENTER: f32 = 24.0;
    pub const GRAZE_EXIT: f32 = 34.0;
    pub const GRAZE_COOLDOWN: f32 = 0.8;
    pub const GRAZE_POINTS: u32 = 5;
    pub const GRAZE_ENERGY: f32 = 3.0;
    /// Seconds before the first prism of a run, then between prisms.
    pub const PRISM_FIRST: (f32, f32) = (12.0, 18.0);
    pub const PRISM_INTERVAL: (f32, f32) = (18.0, 28.0);
    pub const PRISM_LIFETIME: f32 = 9.0;
    pub const PRISM_PICKUP: f32 = 16.0;
    pub const PRISM_FLOW_SPEED: f32 = 26.0;
    pub const PRISM_POINTS: u32 = 100;
    /// The nova a prism sets off: a free shockwave that reaches the farthest
    /// corner of the arena, whatever its size, in this many seconds.
    pub const NOVA_TIME: f32 = 0.75;
    pub const NOVA_INVULNERABLE: f32 = 1.2;
    /// Hunter mode: how close counts as a catch (beyond the player's radius).
    pub const CATCH_MARGIN: f32 = 11.0;
    pub const CATCH_POINTS: u32 = 25;
    pub const CATCH_ENERGY: f32 = 9.0;
    /// Prey notices the player from this far away.
    pub const FLEE_RADIUS: f32 = 240.0;
}

use tuning::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    /// Ambient particles that trace the flow field. Harmless.
    Dust = 0,
    /// Collectibles: raise score, combo and energy.
    Spark = 1,
    /// Hostiles that home in on the player.
    Shard = 2,
    /// An unused shard slot, waiting for a later wave.
    Dormant = 3,
    /// The single power-up slot. Only on the field while `prism_life > 0`.
    Prism = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Phase {
    /// Title screen: the field flows and the pointer stirs it, nothing can hurt.
    Attract = 0,
    Playing = 1,
    GameOver = 2,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Ring {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
    /// Radius before the latest step. Shards anywhere between the two are
    /// caught, so a fast ring cannot step over one.
    pub prev_radius: f32,
    pub max_radius: f32,
    pub speed: f32,
    /// Drags things toward its centre and breaks nothing (Hunter's pulse).
    pub pull: bool,
    pub alive: bool,
}

impl Ring {
    fn new(x: f32, y: f32, radius: f32, max_radius: f32, speed: f32) -> Self {
        Self {
            x,
            y,
            radius,
            prev_radius: radius,
            max_radius,
            speed,
            pull: false,
            alive: true,
        }
    }

    /// 1 when the ring is born, fading linearly to 0 at full size.
    #[inline]
    pub fn strength(&self) -> f32 {
        if self.alive {
            (1.0 - self.radius / self.max_radius).max(0.0)
        } else {
            0.0
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Events {
    pub collected: u32,
    pub hits: u32,
    pub shattered: u32,
    pub pulses: u32,
    pub waves: u32,
    pub grazes: u32,
    pub prisms: u32,
    pub prism_spawns: u32,
    pub catches: u32,
}

#[derive(Clone, Debug)]
pub struct Player {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub radius: f32,
    pub health: u32,
    pub energy: f32,
    pub invulnerable: f32,
    pub pulse_cooldown: f32,
}

/// Number of shards on the field during `wave` (1-based).
pub fn shard_target_for(wave: u32) -> usize {
    (14 + 10 * wave + 2 * wave * wave) as usize
}

/// Number of sparks in play for an arena.
pub fn spark_count_for(width: f32, height: f32) -> usize {
    ((width * height / SPARK_AREA) as usize).clamp(MIN_SPARKS, MAX_SPARKS)
}

/// How hard shards steer toward the player during `wave`.
pub fn seek_speed_for(wave: u32) -> f32 {
    (60.0 + 18.0 * wave as f32).min(280.0)
}

/// How fast prey runs in Hunter mode. Always slower than the player.
pub fn flee_speed_for(wave: u32) -> f32 {
    (170.0 + 14.0 * wave as f32).min(330.0)
}

/// Global current speed multiplier during `wave`.
pub fn flow_multiplier_for(wave: u32) -> f32 {
    (1.0 + 0.07 * wave.saturating_sub(1) as f32).min(2.2)
}

/// Score multiplier for a combo count: x1, then +1 every 8 sparks, up to x8.
pub fn multiplier_for(combo: u32) -> u32 {
    (1 + combo / 8).min(8)
}

pub struct World {
    width: f32,
    height: f32,
    rng: Rng,
    noise: Noise,
    field: FlowField,
    field_clock: f32,
    grid: SpatialGrid,
    shard_ids: Vec<u32>,

    pub(crate) x: Vec<f32>,
    pub(crate) y: Vec<f32>,
    pub(crate) vx: Vec<f32>,
    pub(crate) vy: Vec<f32>,
    pub(crate) kind: Vec<Kind>,
    /// Fixed per-particle random value used for size and twinkle variety.
    seed_glow: Vec<f32>,
    /// Seconds since (re)spawn. Negative means "waiting to spawn".
    pub(crate) age: Vec<f32>,
    spark_start: usize,
    /// Sparks in play. The pool always has `MAX_SPARKS` slots; how many are
    /// used depends on the arena at the moment a run starts.
    spark_count: usize,
    prism_slot: usize,
    shard_start: usize,
    /// Per shard: inside the graze margin since it last entered.
    graze_inside: Vec<bool>,
    graze_cooldown: Vec<f32>,

    render: Vec<f32>,
    state: Vec<f32>,

    pub player: Player,
    rings: [Ring; MAX_RINGS],
    phase: Phase,
    clock: f32,
    score: u32,
    combo: u32,
    combo_timer: f32,
    wave: u32,
    wave_timer: f32,
    shard_target: usize,
    target: Option<(f32, f32)>,
    pulse_requested: bool,
    events: Events,
    /// Seconds the prism has left on the field; 0 when there is none.
    prism_life: f32,
    /// Seconds until the next prism appears.
    prism_timer: f32,
    /// Seconds left in a timed run; 0 otherwise.
    time_left: f32,
    mode: Mode,
    rules: Rules,
    mutator: Mutator,
    mods: Modifiers,
}

impl World {
    /// Creates a world of `capacity` particles inside a `width` x `height` arena.
    pub fn new(seed: u64, width: f32, height: f32, capacity: usize) -> Self {
        let width = width.max(64.0);
        let height = height.max(64.0);
        let capacity = capacity.max(MIN_CAPACITY);
        let mut rng = Rng::new(seed);
        let noise = Noise::new(&mut rng);
        let mut field = FlowField::new(width, height, FIELD_CELL);
        field.bake(&noise, 0.0);

        let shards = SHARD_POOL;
        let dust = capacity - MAX_SPARKS - 1 - shards;
        let spark_start = dust;
        let prism_slot = dust + MAX_SPARKS;
        let spark_count = spark_count_for(width, height);
        let shard_start = prism_slot + 1;

        let mut x = Vec::with_capacity(capacity);
        let mut y = Vec::with_capacity(capacity);
        let mut kind = Vec::with_capacity(capacity);
        let mut seed_glow = Vec::with_capacity(capacity);
        for i in 0..capacity {
            x.push(rng.range(0.0, width));
            y.push(rng.range(0.0, height));
            seed_glow.push(rng.next_f32());
            kind.push(if i < spark_start {
                Kind::Dust
            } else if i < spark_start + spark_count {
                Kind::Spark
            } else if i == prism_slot {
                Kind::Prism
            } else {
                Kind::Dormant
            });
        }

        let mut world = Self {
            width,
            height,
            rng,
            noise,
            field,
            field_clock: 0.0,
            grid: SpatialGrid::new(width, height, SHARD_SEPARATION),
            shard_ids: Vec::with_capacity(shards),
            x,
            y,
            vx: vec![0.0; capacity],
            vy: vec![0.0; capacity],
            kind,
            seed_glow,
            age: vec![0.0; capacity],
            spark_start,
            spark_count,
            prism_slot,
            shard_start,
            graze_inside: vec![false; shards],
            graze_cooldown: vec![0.0; shards],
            render: vec![0.0; capacity * abi::FLOATS_PER_PARTICLE],
            state: vec![0.0; state::LEN],
            player: Player {
                x: width * 0.5,
                y: height * 0.5,
                vx: 0.0,
                vy: 0.0,
                radius: PLAYER_RADIUS,
                health: MAX_HEALTH,
                energy: START_ENERGY,
                invulnerable: 0.0,
                pulse_cooldown: 0.0,
            },
            rings: [Ring::default(); MAX_RINGS],
            phase: Phase::Attract,
            clock: 0.0,
            score: 0,
            combo: 0,
            combo_timer: 0.0,
            wave: 1,
            wave_timer: 0.0,
            shard_target: 0,
            target: None,
            pulse_requested: false,
            events: Events::default(),
            prism_life: 0.0,
            prism_timer: 0.0,
            time_left: 0.0,
            mode: Mode::Classic,
            rules: Mode::Classic.rules(),
            mutator: Mutator::None,
            mods: Mutator::None.modifiers(),
        };
        world.write_buffers();
        world
    }

    // ----------------------------------------------------------------- inputs

    /// Starts (or restarts) a classic run.
    pub fn start(&mut self) {
        self.start_mode(Mode::Classic);
    }

    /// Starts a run of the given variant. The flowing field is kept so the
    /// transition from the title screen is seamless.
    pub fn start_mode(&mut self, mode: Mode) {
        self.start_with(mode, Mutator::None);
    }

    /// Starts a run that plays out the same for everyone with this `seed`,
    /// `mutator` and arena size: the gameplay random stream, the flow field
    /// and the clock all restart from the seed. Dust is cosmetic and keeps
    /// moving, so the title screen still flows into the run.
    pub fn start_seeded(&mut self, seed: u64, mutator: Mutator) {
        self.rng = Rng::new(seed);
        self.noise = Noise::new(&mut self.rng);
        self.clock = 0.0;
        self.field_clock = 0.0;
        self.field.bake(&self.noise, 0.0);
        self.start_with(Mode::Classic, mutator);
    }

    /// Ends any run and returns to the harmless title-screen state.
    pub fn attract(&mut self) {
        self.start_with(Mode::Classic, Mutator::None);
        self.phase = Phase::Attract;
        self.shard_target = 0;
        self.target = None;
        self.write_buffers();
    }

    fn start_with(&mut self, mode: Mode, mutator: Mutator) {
        self.mode = mode;
        self.rules = mode.rules();
        self.mutator = mutator;
        self.mods = mutator.modifiers();
        self.mods.pulse_cost *= self.rules.pulse_cost;
        if !self.rules.lives {
            self.mods.max_health = 0;
        }
        self.time_left = self.rules.clock;
        self.phase = Phase::Playing;
        self.score = 0;
        self.combo = 0;
        self.combo_timer = 0.0;
        self.wave = 1;
        self.wave_timer = 0.0;
        self.shard_target = self.shard_target_now();
        self.rings = [Ring::default(); MAX_RINGS];
        self.events = Events::default();
        self.pulse_requested = false;
        self.player = Player {
            x: self.width * 0.5,
            y: self.height * 0.5,
            vx: 0.0,
            vy: 0.0,
            radius: PLAYER_RADIUS,
            health: self.mods.max_health,
            energy: self.rules.start_energy,
            invulnerable: 1.0,
            pulse_cooldown: 0.0,
        };
        // Inactive slots are reset too, so a seeded run starts from exactly
        // the same state whatever happened in this world before.
        for i in self.prism_slot..self.len() {
            if i != self.prism_slot {
                self.kind[i] = Kind::Dormant;
            }
            self.x[i] = 0.0;
            self.y[i] = 0.0;
            self.vx[i] = 0.0;
            self.vy[i] = 0.0;
            self.age[i] = 0.0;
        }
        // Counted now, not when the world was made: the window may have been
        // resized since, and a seeded run must depend only on its size today.
        self.spark_count = spark_count_for(self.width, self.height);
        for i in self.spark_start..self.prism_slot {
            if i < self.spark_start + self.spark_count {
                self.kind[i] = Kind::Spark;
                self.respawn_spark(i);
            } else {
                self.kind[i] = Kind::Dormant;
                self.x[i] = 0.0;
                self.y[i] = 0.0;
            }
        }
        self.graze_inside.fill(false);
        self.graze_cooldown.fill(0.0);
        self.prism_life = 0.0;
        self.prism_timer = self.prism_wait(PRISM_FIRST);
        self.write_buffers();
    }

    /// Where the player should steer. `None` lets the player coast to a stop.
    pub fn set_target(&mut self, target: Option<(f32, f32)>) {
        self.target = target.filter(|(x, y)| x.is_finite() && y.is_finite());
    }

    /// Queues a shockwave for the next step. Ignored if not affordable.
    pub fn request_pulse(&mut self) {
        self.pulse_requested = true;
    }

    /// Changes the arena size. Everything in it moves in proportion, so a
    /// larger arena fills evenly and nothing is left outside a smaller one.
    pub fn resize(&mut self, width: f32, height: f32) {
        if !(width.is_finite() && height.is_finite()) {
            return;
        }
        let (width, height) = (width.max(64.0), height.max(64.0));
        let (sx, sy) = (width / self.width, height / self.height);
        self.width = width;
        self.height = height;
        self.field.resize(self.width, self.height);
        self.field.bake(&self.noise, self.clock);
        self.grid.resize(self.width, self.height);
        for i in 0..self.len() {
            self.x[i] = (self.x[i] * sx).clamp(0.0, width - 0.01);
            self.y[i] = (self.y[i] * sy).clamp(0.0, height - 0.01);
        }
        for r in &mut self.rings {
            r.x *= sx;
            r.y *= sy;
        }
        let p = &mut self.player;
        p.x = (p.x * sx).clamp(p.radius, width - p.radius);
        p.y = (p.y * sy).clamp(p.radius, height - p.radius);
        self.write_buffers();
    }

    pub fn clear_events(&mut self) {
        self.events = Events::default();
        self.write_state();
    }

    // ---------------------------------------------------------------- getters

    pub fn len(&self) -> usize {
        self.x.len()
    }

    pub fn is_empty(&self) -> bool {
        self.x.is_empty()
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn score(&self) -> u32 {
        self.score
    }

    pub fn combo(&self) -> u32 {
        self.combo
    }

    pub fn wave(&self) -> u32 {
        self.wave
    }

    pub fn events(&self) -> Events {
        self.events
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Seconds left in a timed run, or `None` when the run has no clock.
    pub fn time_left(&self) -> Option<f32> {
        (self.rules.clock > 0.0).then_some(self.time_left)
    }

    pub fn mutator(&self) -> Mutator {
        self.mutator
    }

    /// Seconds the prism has left on the field; 0 when there is none.
    pub fn prism_life(&self) -> f32 {
        self.prism_life
    }

    pub fn prism_slot(&self) -> usize {
        self.prism_slot
    }

    pub fn rings(&self) -> &[Ring; MAX_RINGS] {
        &self.rings
    }

    pub fn render_buffer(&self) -> &[f32] {
        &self.render
    }

    pub fn state_buffer(&self) -> &[f32] {
        &self.state
    }

    pub fn shard_capacity(&self) -> usize {
        self.len() - self.shard_start
    }

    pub fn spark_range(&self) -> core::ops::Range<usize> {
        self.spark_start..self.spark_start + self.spark_count
    }

    pub fn shard_range(&self) -> core::ops::Range<usize> {
        self.shard_start..self.len()
    }

    pub fn active_shards(&self) -> usize {
        self.shard_range()
            .filter(|&i| self.kind[i] == Kind::Shard)
            .count()
    }

    // ------------------------------------------------------------- simulation

    /// Advances the simulation by `dt` seconds (clamped to `MAX_DT`).
    pub fn step(&mut self, dt: f32) {
        let dt = if dt.is_finite() {
            dt.clamp(0.0, MAX_DT)
        } else {
            0.0
        };
        if dt > 0.0 {
            self.clock += dt;
            self.field_clock += dt;
            if self.field_clock >= FIELD_BAKE_INTERVAL {
                self.field_clock = 0.0;
                self.field.bake(&self.noise, self.clock);
            }
            self.update_player(dt);
            self.update_clock(dt);
            if self.phase == Phase::Playing {
                self.update_waves(dt);
                self.update_prism(dt);
                self.maintain_shards();
            }
            self.update_rings(dt);
            self.rebuild_grid();
            self.update_particles(dt);
        }
        self.write_buffers();
    }

    fn update_player(&mut self, dt: f32) {
        let playing = self.phase == Phase::Playing;
        let p = &mut self.player;
        let (dvx, dvy) = match self.target {
            Some((tx, ty)) => {
                let dx = tx - p.x;
                let dy = ty - p.y;
                let d = (dx * dx + dy * dy).sqrt();
                if d > 0.5 {
                    let speed = (d * 7.0).min(PLAYER_MAX_SPEED);
                    (dx / d * speed, dy / d * speed)
                } else {
                    (0.0, 0.0)
                }
            }
            None => (0.0, 0.0),
        };
        let k = 1.0 - (-PLAYER_RESPONSE * dt).exp();
        p.vx += (dvx - p.vx) * k;
        p.vy += (dvy - p.vy) * k;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if p.x < p.radius || p.x > self.width - p.radius {
            p.x = p.x.clamp(p.radius, self.width - p.radius);
            p.vx = 0.0;
        }
        if p.y < p.radius || p.y > self.height - p.radius {
            p.y = p.y.clamp(p.radius, self.height - p.radius);
            p.vy = 0.0;
        }

        if !playing {
            self.pulse_requested = false;
            return;
        }
        let regen = self.rules.regen + self.rules.regen_per_wave * (self.wave - 1) as f32;
        p.energy = (p.energy + regen * dt).clamp(0.0, MAX_ENERGY);
        p.invulnerable = (p.invulnerable - dt).max(0.0);
        p.pulse_cooldown = (p.pulse_cooldown - dt).max(0.0);
        if self.combo > 0 {
            self.combo_timer -= dt;
            if self.combo_timer <= 0.0 {
                self.combo = 0;
                self.combo_timer = 0.0;
            }
        }
        if self.pulse_requested {
            self.pulse_requested = false;
            self.try_pulse();
        }
    }

    /// Fires a shockwave if the player can afford it. Returns whether it fired.
    fn try_pulse(&mut self) -> bool {
        let cost = self.mods.pulse_cost;
        let p = &mut self.player;
        if p.pulse_cooldown > 0.0 || p.energy < cost {
            return false;
        }
        p.energy -= cost;
        p.pulse_cooldown = PULSE_COOLDOWN;
        let (x, y, r) = (p.x, p.y, p.radius);
        let mut ring = Ring::new(x, y, r, RING_MAX_RADIUS, RING_SPEED);
        ring.pull = self.rules.prey;
        self.spawn_ring(ring);
        self.events.pulses += 1;
        true
    }

    /// Reuses a dead ring slot, or replaces the weakest live ring.
    fn spawn_ring(&mut self, ring: Ring) {
        let slot = self.rings.iter().position(|r| !r.alive).unwrap_or_else(|| {
            let mut weakest = 0;
            for (i, r) in self.rings.iter().enumerate() {
                if r.strength() < self.rings[weakest].strength() {
                    weakest = i;
                }
            }
            weakest
        });
        self.rings[slot] = ring;
    }

    /// Shard count for the current wave, scaled by the mutator.
    fn shard_target_now(&self) -> usize {
        let count = self.rules.shards.unwrap_or(shard_target_for(self.wave));
        let base = count as f32 * self.mods.swarm;
        (base.round() as usize).min(self.shard_capacity())
    }

    /// Adds points, scaled by the mutator. Integer maths keeps scores exact.
    fn award(&mut self, points: u32) {
        let scaled = u64::from(points) * u64::from(self.mods.score_percent) / 100;
        self.score = self
            .score
            .saturating_add(scaled.min(u64::from(u32::MAX)) as u32);
    }

    /// Ends a timed run at zero, and a draining one when the light is spent.
    fn update_clock(&mut self, dt: f32) {
        if self.phase != Phase::Playing {
            return;
        }
        if self.rules.clock > 0.0 {
            self.time_left = (self.time_left - dt).max(0.0);
            if self.time_left <= 0.0 {
                self.end_run();
            }
        }
        if self.rules.regen < 0.0 && self.player.energy <= 0.0 {
            self.end_run();
        }
    }

    fn end_run(&mut self) {
        self.phase = Phase::GameOver;
        self.rings = [Ring::default(); MAX_RINGS];
        self.target = None;
        self.prism_life = 0.0;
    }

    fn prism_wait(&mut self, (lo, hi): (f32, f32)) -> f32 {
        self.rng.range(lo, hi) * self.rules.prism_wait
    }

    fn update_waves(&mut self, dt: f32) {
        self.wave_timer += dt;
        if self.wave_timer >= self.rules.wave_length {
            self.wave_timer -= self.rules.wave_length;
            self.award(self.rules.wave_bonus * self.wave);
            self.wave += 1;
            self.events.waves += 1;
            self.shard_target = self.shard_target_now();
        }
    }

    /// Counts the prism down while it is on the field, and toward the next
    /// one while it is not.
    fn update_prism(&mut self, dt: f32) {
        if self.prism_life > 0.0 {
            self.prism_life -= dt;
            if self.prism_life <= 0.0 {
                self.prism_life = 0.0;
                self.prism_timer = self.prism_wait(PRISM_INTERVAL);
            }
            return;
        }
        self.prism_timer -= dt;
        if self.prism_timer <= 0.0 {
            self.spawn_prism();
        }
    }

    /// Places the prism a short dash away: reachable, but a detour.
    fn spawn_prism(&mut self) {
        let mx = 60.0f32.min(self.width * 0.25);
        let my = 60.0f32.min(self.height * 0.25);
        let (mut x, mut y) = (self.width * 0.5, self.height * 0.5);
        for _ in 0..12 {
            x = self.rng.range(mx, self.width - mx);
            y = self.rng.range(my, self.height - my);
            let d = ((x - self.player.x).powi(2) + (y - self.player.y).powi(2)).sqrt();
            if (180.0..=460.0).contains(&d) {
                break;
            }
        }
        let i = self.prism_slot;
        self.x[i] = x;
        self.y[i] = y;
        self.vx[i] = 0.0;
        self.vy[i] = 0.0;
        self.age[i] = 0.0;
        self.prism_life = PRISM_LIFETIME;
        self.events.prism_spawns += 1;
    }

    /// Wakes dormant shard slots until the wave's target count is reached.
    /// New shards wait a staggered moment before appearing at an edge.
    fn maintain_shards(&mut self) {
        let mut active = self.active_shards();
        if active >= self.shard_target {
            return;
        }
        for i in self.shard_start..self.len() {
            if active >= self.shard_target {
                break;
            }
            if self.kind[i] == Kind::Dormant {
                self.kind[i] = Kind::Shard;
                self.age[i] = -self.rng.range(0.05, 1.4);
                active += 1;
            }
        }
    }

    fn update_rings(&mut self, dt: f32) {
        for r in &mut self.rings {
            if r.alive {
                r.prev_radius = r.radius;
                r.radius += r.speed * dt;
                if r.radius >= r.max_radius {
                    r.alive = false;
                }
            }
        }
    }

    fn rebuild_grid(&mut self) {
        self.shard_ids.clear();
        for i in self.shard_start..self.len() {
            if self.kind[i] == Kind::Shard && self.age[i] >= 0.0 {
                self.shard_ids.push(i as u32);
            }
        }
        self.grid.build(&self.shard_ids, &self.x, &self.y);
    }

    fn update_particles(&mut self, dt: f32) {
        let playing = self.phase == Phase::Playing;
        let (px, py) = (self.player.x, self.player.y);
        let (pvx, pvy) = (self.player.vx, self.player.vy);
        let pspeed = (pvx * pvx + pvy * pvy).sqrt();
        let pr = self.player.radius;
        let flow_mult = if playing {
            flow_multiplier_for(self.wave) * self.mods.flow
        } else {
            1.0
        };
        let seek = if playing {
            seek_speed_for(self.wave) * self.mods.seek
        } else {
            0.0
        };
        let prey = playing && self.rules.prey;
        let flee = flee_speed_for(self.wave) * self.mods.seek;
        let shard_speed = if prey { flee } else { seek };
        let shard_max_speed = (shard_speed + SHARD_FLOW_SPEED * flow_mult) * 1.35 + 40.0;
        let rings = self.rings;
        let ease_dust = 1.0 - (-1.8 * dt).exp();
        let ease_spark = 1.0 - (-2.5 * dt).exp();
        let ease_shard = 1.0 - (-2.2 * dt).exp();
        let magnet =
            (MAGNET_RADIUS + self.combo.min(40) as f32 * 2.0).min(190.0) * self.mods.magnet;

        for i in 0..self.len() {
            let kind = self.kind[i];
            if kind == Kind::Dormant {
                continue;
            }
            if self.age[i] < 0.0 {
                // A pending shard: count down, then appear at an edge.
                self.age[i] += dt;
                if self.age[i] >= 0.0 {
                    let (sx, sy) = self.edge_spawn();
                    self.x[i] = sx;
                    self.y[i] = sy;
                    self.vx[i] = 0.0;
                    self.vy[i] = 0.0;
                    self.age[i] = 0.0;
                    self.graze_inside[i - self.shard_start] = false;
                }
                continue;
            }
            if kind == Kind::Prism && self.prism_life <= 0.0 {
                continue;
            }
            self.age[i] += dt;

            let (x, y) = (self.x[i], self.y[i]);
            let (mut vx, mut vy) = (self.vx[i], self.vy[i]);
            let (fx, fy) = self.field.sample(x, y);
            let dx = x - px;
            let dy = y - py;
            let d = (dx * dx + dy * dy).sqrt().max(1e-3);
            let (nx, ny) = (dx / d, dy / d);

            match kind {
                Kind::Dust => {
                    vx += (fx * DUST_FLOW_SPEED * flow_mult - vx) * ease_dust;
                    vy += (fy * DUST_FLOW_SPEED * flow_mult - vy) * ease_dust;
                    if d < WAKE_RADIUS {
                        // Push outward and swirl around the player's motion,
                        // leaving a pair of vortices in its wake.
                        let f = 1.0 - d / WAKE_RADIUS;
                        let f2 = f * f;
                        let side = if nx * pvy - ny * pvx >= 0.0 {
                            1.0
                        } else {
                            -1.0
                        };
                        let (tx, ty) = (-ny * side, nx * side);
                        vx += (nx * 600.0 + tx * pspeed * 2.2) * f2 * dt;
                        vy += (ny * 600.0 + ty * pspeed * 2.2) * f2 * dt;
                    }
                }
                Kind::Spark => {
                    vx += (fx * SPARK_FLOW_SPEED * flow_mult - vx) * ease_spark;
                    vy += (fy * SPARK_FLOW_SPEED * flow_mult - vy) * ease_spark;
                    if playing && d < magnet {
                        let pull = (1.0 - d / magnet) * 1_600.0 * dt;
                        vx -= nx * pull;
                        vy -= ny * pull;
                    }
                    if playing && d < pr + 9.0 {
                        self.collect_spark(i);
                        continue;
                    }
                }
                Kind::Shard => {
                    // Positive hunts the player, negative runs away: calm at the
                    // edge of its sight, flat out by the time it is half way in.
                    let chase = if prey {
                        -flee * (2.0 * (1.0 - d / FLEE_RADIUS)).clamp(0.0, 1.0)
                    } else {
                        seek
                    };
                    let tvx = fx * SHARD_FLOW_SPEED * flow_mult - nx * chase;
                    let tvy = fy * SHARD_FLOW_SPEED * flow_mult - ny * chase;
                    vx += (tvx - vx) * ease_shard;
                    vy += (tvy - vy) * ease_shard;
                    // Separation keeps the swarm from collapsing into one point.
                    let (mut sx, mut sy) = (0.0, 0.0);
                    let (xs, ys) = (&self.x, &self.y);
                    self.grid.for_each_near(x, y, |j| {
                        let j = j as usize;
                        if j == i {
                            return;
                        }
                        let ox = x - xs[j];
                        let oy = y - ys[j];
                        let od2 = ox * ox + oy * oy;
                        if od2 < SHARD_SEPARATION * SHARD_SEPARATION && od2 > 1e-6 {
                            let od = od2.sqrt();
                            let w = 1.0 - od / SHARD_SEPARATION;
                            sx += ox / od * w;
                            sy += oy / od * w;
                        }
                    });
                    vx += sx * 900.0 * dt;
                    vy += sy * 900.0 * dt;
                    let sp = (vx * vx + vy * vy).sqrt();
                    if sp > shard_max_speed {
                        vx *= shard_max_speed / sp;
                        vy *= shard_max_speed / sp;
                    }
                    if prey && d < pr + CATCH_MARGIN {
                        self.catch_shard(i);
                        continue;
                    }
                    let armed = !prey && self.age[i] >= SHARD_ARM_TIME;
                    let vulnerable = self.player.invulnerable <= 0.0;
                    if playing && armed && d < pr + HIT_MARGIN && vulnerable {
                        self.hit_player(i);
                        continue;
                    }
                    let g = i - self.shard_start;
                    self.graze_cooldown[g] = (self.graze_cooldown[g] - dt).max(0.0);
                    if !vulnerable {
                        self.graze_inside[g] = false;
                    } else if playing && armed {
                        if d < pr + GRAZE_ENTER {
                            self.graze_inside[g] = true;
                        } else if self.graze_inside[g] && d > pr + GRAZE_EXIT {
                            self.graze_inside[g] = false;
                            if self.graze_cooldown[g] <= 0.0 {
                                self.graze_cooldown[g] = GRAZE_COOLDOWN;
                                self.graze();
                            }
                        }
                    }
                }
                Kind::Prism => {
                    vx += (fx * PRISM_FLOW_SPEED * flow_mult - vx) * ease_spark;
                    vy += (fy * PRISM_FLOW_SPEED * flow_mult - vy) * ease_spark;
                    if playing && d < pr + PRISM_PICKUP {
                        self.collect_prism();
                        continue;
                    }
                }
                Kind::Dormant => unreachable!(),
            }

            // Shockwaves push everything but the prism, which would otherwise
            // be blown away by the player's own pulses.
            let pushable = kind != Kind::Prism;
            for r in rings.iter().filter(|r| r.alive && pushable) {
                let rdx = x - r.x;
                let rdy = y - r.y;
                let rd = (rdx * rdx + rdy * rdy).sqrt().max(1e-3);
                let band = (rd - r.radius).abs();
                if band < RING_BAND {
                    let sign = if r.pull { -1.0 } else { 1.0 };
                    let s = (1.0 - band / RING_BAND) * r.strength() * sign;
                    vx += rdx / rd * RING_PUSH * s * dt;
                    vy += rdy / rd * RING_PUSH * s * dt;
                }
                let swept = !r.pull
                    && rd > r.prev_radius - RING_SHATTER_BAND
                    && rd < r.radius + RING_SHATTER_BAND;
                if kind == Kind::Shard && playing && swept {
                    self.shatter(i);
                    break;
                }
            }
            if self.kind[i] == Kind::Shard && self.age[i] < 0.0 {
                continue; // shattered by a ring this step
            }

            let mut nx_pos = x + vx * dt;
            let mut ny_pos = y + vy * dt;
            if nx_pos < 0.0 {
                nx_pos += self.width;
            } else if nx_pos >= self.width {
                nx_pos -= self.width;
            }
            if ny_pos < 0.0 {
                ny_pos += self.height;
            } else if ny_pos >= self.height {
                ny_pos -= self.height;
            }
            // Floating-point rounding at an edge must not leave it outside.
            self.x[i] = nx_pos.clamp(0.0, self.width - 0.01);
            self.y[i] = ny_pos.clamp(0.0, self.height - 0.01);
            self.vx[i] = vx;
            self.vy[i] = vy;
        }
    }

    fn collect_spark(&mut self, i: usize) {
        self.events.collected += 1;
        self.combo += 1;
        self.combo_timer = self.rules.combo_window;
        self.award(SPARK_POINTS * multiplier_for(self.combo));
        self.player.energy = (self.player.energy + self.rules.spark_energy).min(MAX_ENERGY);
        self.respawn_spark(i);
    }

    /// Hunter mode: running down a shard feeds the light and the combo.
    fn catch_shard(&mut self, shard: usize) {
        self.events.catches += 1;
        self.combo += 1;
        self.combo_timer = self.rules.combo_window;
        self.award(CATCH_POINTS * multiplier_for(self.combo));
        self.player.energy = (self.player.energy + CATCH_ENERGY).min(MAX_ENERGY);
        self.age[shard] = -self.rng.range(0.6, 1.6);
    }

    /// A near miss: points and energy, and it keeps a running combo alive.
    fn graze(&mut self) {
        self.events.grazes += 1;
        self.award(GRAZE_POINTS * multiplier_for(self.combo));
        self.player.energy = (self.player.energy + GRAZE_ENERGY).min(MAX_ENERGY);
        if self.combo > 0 {
            self.combo_timer = self.rules.combo_window;
        }
    }

    /// Distance from a point to the farthest corner, plus the shatter band so
    /// the corner itself is still inside the ring's last step.
    fn nova_reach(&self, x: f32, y: f32) -> f32 {
        let dx = x.max(self.width - x);
        let dy = y.max(self.height - y);
        (dx * dx + dy * dy).sqrt() + RING_SHATTER_BAND * 2.0
    }

    /// Picking up the prism sets off a nova: a free shockwave large enough to
    /// clear the screen, a full energy bar and a moment of invulnerability.
    fn collect_prism(&mut self) {
        self.events.prisms += 1;
        self.prism_life = 0.0;
        self.prism_timer = self.prism_wait(PRISM_INTERVAL);
        self.award(PRISM_POINTS * multiplier_for(self.combo));
        if self.combo > 0 {
            self.combo_timer = self.rules.combo_window;
        }
        let p = &mut self.player;
        p.energy = MAX_ENERGY;
        p.invulnerable = p.invulnerable.max(NOVA_INVULNERABLE);
        let (x, y, r) = (p.x, p.y, p.radius);
        let reach = self.nova_reach(x, y);
        self.spawn_ring(Ring::new(x, y, r, reach, reach / NOVA_TIME));
    }

    fn hit_player(&mut self, shard: usize) {
        self.events.hits += 1;
        if self.rules.lives {
            self.player.health = self.player.health.saturating_sub(1);
        }
        self.time_left = (self.time_left - self.rules.hit_cost).max(0.0);
        self.player.invulnerable = INVULNERABLE_TIME;
        self.combo = 0;
        self.combo_timer = 0.0;
        self.age[shard] = -self.rng.range(0.8, 1.6);
        self.graze_inside.fill(false);
        // A timed run that just ran dry ends on the next clock update.
        if self.rules.lives && self.player.health == 0 {
            self.end_run();
        }
    }

    fn shatter(&mut self, shard: usize) {
        self.events.shattered += 1;
        self.award(SHATTER_POINTS * multiplier_for(self.combo));
        self.age[shard] = -self.rng.range(1.0, 2.2);
        self.graze_inside[shard - self.shard_start] = false;
    }

    fn respawn_spark(&mut self, i: usize) {
        let (mut x, mut y) = (0.0, 0.0);
        for _ in 0..8 {
            x = self.rng.range(20.0, self.width - 20.0);
            y = self.rng.range(20.0, self.height - 20.0);
            let dx = x - self.player.x;
            let dy = y - self.player.y;
            if dx * dx + dy * dy > SAFE_SPAWN_DISTANCE * SAFE_SPAWN_DISTANCE {
                break;
            }
        }
        self.x[i] = x;
        self.y[i] = y;
        self.vx[i] = 0.0;
        self.vy[i] = 0.0;
        self.age[i] = 0.0;
    }

    /// A point on the arena edge, on the far side if the near one is too close.
    fn edge_spawn(&mut self) -> (f32, f32) {
        let (w, h) = (self.width, self.height);
        let t = self.rng.next_f32();
        let (mut x, mut y) = match self.rng.below(4) {
            0 => (t * w, 2.0),
            1 => (t * w, h - 2.0),
            2 => (2.0, t * h),
            _ => (w - 2.0, t * h),
        };
        let dx = x - self.player.x;
        let dy = y - self.player.y;
        if dx * dx + dy * dy < SAFE_SPAWN_DISTANCE * SAFE_SPAWN_DISTANCE {
            x = w - x;
            y = h - y;
        }
        (x.clamp(0.0, w - 0.01), y.clamp(0.0, h - 0.01))
    }

    // ---------------------------------------------------------------- output

    fn write_buffers(&mut self) {
        self.write_render();
        self.write_state();
    }

    fn write_render(&mut self) {
        let t = self.clock;
        for i in 0..self.len() {
            let b = i * abi::FLOATS_PER_PARTICLE;
            let g = self.seed_glow[i];
            let (size, tint) = match self.kind[i] {
                Kind::Dust => {
                    let speed = (self.vx[i] * self.vx[i] + self.vy[i] * self.vy[i]).sqrt();
                    let bright = (speed / 150.0).min(1.0) * 0.55 + g * 0.44;
                    (1.3 + g * 1.9, bright.min(0.999))
                }
                Kind::Spark => {
                    let twinkle = (t * 6.0 + g * core::f32::consts::TAU).sin();
                    (6.5 + 1.6 * twinkle, 1.0 + 0.85 + 0.14 * twinkle)
                }
                Kind::Shard if self.age[i] >= 0.0 => {
                    let grow = (self.age[i] / SHARD_ARM_TIME).min(1.0);
                    let bright = if grow >= 1.0 { 0.95 } else { 0.25 + 0.6 * grow };
                    (8.5 * (grow * (2.0 - grow)), 2.0 + bright)
                }
                Kind::Shard | Kind::Dormant => (0.0, 2.0),
                Kind::Prism if self.prism_life > 0.0 => {
                    let spin = (t * 3.0).sin();
                    // Blink through the last two seconds so its exit is no surprise.
                    let leaving = self.prism_life < 2.0 && (t * 12.0).sin() < 0.0;
                    let bright = if leaving { 0.35 } else { 0.9 + 0.09 * spin };
                    let appear = (self.age[i] / 0.4).min(1.0);
                    ((11.0 + 1.5 * spin) * appear, 3.0 + bright)
                }
                Kind::Prism => (0.0, 3.0),
            };
            self.render[b] = self.x[i];
            self.render[b + 1] = self.y[i];
            self.render[b + 2] = size;
            self.render[b + 3] = tint;
        }
    }

    fn write_state(&mut self) {
        let visible_shards = self.shard_ids.len() as f32;
        let particles = self.x.len() as f32;
        let p = &self.player;
        let s = &mut self.state;
        s[state::PHASE] = self.phase as u8 as f32;
        s[state::TIME] = self.clock;
        s[state::SCORE] = self.score as f32;
        s[state::COMBO] = self.combo as f32;
        s[state::MULTIPLIER] = multiplier_for(self.combo) as f32;
        s[state::HEALTH] = p.health as f32;
        s[state::ENERGY] = p.energy;
        s[state::WAVE] = self.wave as f32;
        s[state::WAVE_PROGRESS] = self.wave_timer / self.rules.wave_length;
        s[state::PLAYER_X] = p.x;
        s[state::PLAYER_Y] = p.y;
        s[state::PLAYER_VX] = p.vx;
        s[state::PLAYER_VY] = p.vy;
        s[state::PLAYER_R] = p.radius;
        s[state::INVULNERABLE] = p.invulnerable;
        s[state::EV_COLLECTED] = self.events.collected as f32;
        s[state::EV_HITS] = self.events.hits as f32;
        s[state::EV_SHATTERED] = self.events.shattered as f32;
        s[state::EV_PULSES] = self.events.pulses as f32;
        s[state::EV_WAVES] = self.events.waves as f32;
        for (k, r) in self.rings.iter().enumerate() {
            let b = state::RING_BASE + k * 4;
            s[b] = r.x;
            s[b + 1] = r.y;
            s[b + 2] = r.radius;
            s[b + 3] = r.strength();
        }
        s[state::SHARDS_ACTIVE] = visible_shards;
        s[state::PARTICLES] = particles;
        let ready = self.phase == Phase::Playing
            && p.energy >= self.mods.pulse_cost
            && p.pulse_cooldown <= 0.0;
        s[state::PULSE_READY] = if ready { 1.0 } else { 0.0 };
        s[state::COMBO_TIMER] = if self.combo > 0 {
            self.combo_timer / self.rules.combo_window
        } else {
            0.0
        };
        s[state::EV_GRAZES] = self.events.grazes as f32;
        s[state::EV_PRISMS] = self.events.prisms as f32;
        s[state::EV_PRISM_SPAWNS] = self.events.prism_spawns as f32;
        s[state::PRISM_X] = self.x[self.prism_slot];
        s[state::PRISM_Y] = self.y[self.prism_slot];
        s[state::PRISM_LIFE] = self.prism_life / PRISM_LIFETIME;
        s[state::MAX_HEALTH] = self.mods.max_health as f32;
        s[state::PULSE_COST] = self.mods.pulse_cost;
        s[state::MUTATOR] = self.mutator as u8 as f32;
        s[state::MODE] = self.mode as u8 as f32;
        s[state::TIME_LEFT] = if self.rules.clock > 0.0 {
            self.time_left
        } else {
            -1.0
        };
        s[state::EV_CATCHES] = self.events.catches as f32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DT: f32 = 1.0 / 120.0;

    fn world() -> World {
        World::new(1234, 800.0, 600.0, 3_000)
    }

    fn run(w: &mut World, seconds: f32) {
        let steps = (seconds / DT).round() as usize;
        for _ in 0..steps {
            w.step(DT);
        }
    }

    /// Moves every shard out of the way so a test controls exactly what
    /// touches the player.
    fn park_shards(w: &mut World) {
        for i in w.shard_range() {
            w.kind[i] = Kind::Dormant;
        }
        w.shard_target = 0;
    }

    #[test]
    fn layout_partitions_capacity() {
        let w = world();
        assert_eq!(w.len(), 3_000);
        assert!(!w.spark_range().is_empty());
        assert!(w.spark_range().end <= w.prism_slot());
        assert_eq!(w.prism_slot() + 1, w.shard_range().start);
        assert_eq!(w.shard_range().end, w.len());
        assert_eq!(w.shard_capacity(), SHARD_POOL);
        assert_eq!(w.render_buffer().len(), w.len() * abi::FLOATS_PER_PARTICLE);
        assert_eq!(w.state_buffer().len(), state::LEN);
    }

    #[test]
    fn identical_seeds_and_inputs_give_identical_worlds() {
        let mut a = world();
        let mut b = world();
        for w in [&mut a, &mut b] {
            w.start();
            w.set_target(Some((100.0, 100.0)));
        }
        for k in 0..600 {
            if k == 200 {
                a.request_pulse();
                b.request_pulse();
            }
            a.step(DT);
            b.step(DT);
        }
        assert_eq!(a.render_buffer(), b.render_buffer());
        assert_eq!(a.state_buffer(), b.state_buffer());
    }

    #[test]
    fn different_seeds_give_different_worlds() {
        let a = World::new(1, 800.0, 600.0, 1_000);
        let b = World::new(2, 800.0, 600.0, 1_000);
        assert_ne!(a.render_buffer(), b.render_buffer());
    }

    #[test]
    fn particles_stay_inside_the_arena() {
        let mut w = world();
        w.start();
        w.set_target(Some((700.0, 500.0)));
        for _ in 0..1_200 {
            w.step(DT);
            for i in 0..w.len() {
                assert!((0.0..800.0).contains(&w.x[i]), "x[{i}] = {}", w.x[i]);
                assert!((0.0..600.0).contains(&w.y[i]), "y[{i}] = {}", w.y[i]);
            }
        }
    }

    #[test]
    fn title_screen_is_harmless() {
        let mut w = world();
        w.set_target(Some((400.0, 300.0)));
        run(&mut w, 5.0);
        assert_eq!(w.phase(), Phase::Attract);
        assert_eq!(w.active_shards(), 0);
        assert_eq!(w.score(), 0);
        assert_eq!(w.player.health, MAX_HEALTH);
    }

    #[test]
    fn player_steers_toward_target_and_respects_walls() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.set_target(Some((650.0, 300.0)));
        run(&mut w, 2.0);
        assert!((w.player.x - 650.0).abs() < 5.0, "x = {}", w.player.x);
        w.set_target(Some((5_000.0, -5_000.0)));
        run(&mut w, 3.0);
        assert!(w.player.x <= 800.0 - w.player.radius + 1e-3);
        assert!(w.player.y >= w.player.radius - 1e-3);
    }

    #[test]
    fn touching_a_spark_scores_and_builds_combo() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        let s = w.spark_range().start;
        w.x[s] = w.player.x + 3.0;
        w.y[s] = w.player.y;
        let energy_before = w.player.energy;
        w.step(DT);
        let ev = w.events();
        assert_eq!(ev.collected, 1);
        assert_eq!(w.combo(), 1);
        assert_eq!(w.score(), SPARK_POINTS);
        assert!(w.player.energy > energy_before);
        // The spark respawned away from the player.
        let d = ((w.x[s] - w.player.x).powi(2) + (w.y[s] - w.player.y).powi(2)).sqrt();
        assert!(d > 50.0);
    }

    #[test]
    fn combo_expires_after_the_window() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.combo = 5;
        w.combo_timer = 0.1;
        // Keep sparks far away so nothing refreshes the combo.
        for i in w.spark_range() {
            w.x[i] = 5.0;
            w.y[i] = 5.0;
            w.kind[i] = Kind::Dormant;
        }
        run(&mut w, 0.2);
        assert_eq!(w.combo(), 0);
    }

    #[test]
    fn multiplier_steps_every_eight_sparks_and_caps() {
        assert_eq!(multiplier_for(0), 1);
        assert_eq!(multiplier_for(7), 1);
        assert_eq!(multiplier_for(8), 2);
        assert_eq!(multiplier_for(23), 3);
        assert_eq!(multiplier_for(1_000), 8);
    }

    fn place_armed_shard_on_player(w: &mut World) -> usize {
        let i = w.shard_range().start;
        w.kind[i] = Kind::Shard;
        w.age[i] = SHARD_ARM_TIME + 1.0;
        w.x[i] = w.player.x + 2.0;
        w.y[i] = w.player.y;
        w.vx[i] = 0.0;
        w.vy[i] = 0.0;
        i
    }

    #[test]
    fn armed_shard_hurts_and_grants_invulnerability() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        w.combo = 9;
        place_armed_shard_on_player(&mut w);
        w.step(DT);
        assert_eq!(w.events().hits, 1);
        assert_eq!(w.player.health, MAX_HEALTH - 1);
        assert_eq!(w.combo(), 0);
        assert!(w.player.invulnerable > 1.0);

        // A second shard during invulnerability does nothing.
        place_armed_shard_on_player(&mut w);
        w.step(DT);
        assert_eq!(w.events().hits, 1);
    }

    #[test]
    fn unarmed_shard_is_harmless() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        let i = place_armed_shard_on_player(&mut w);
        w.age[i] = 0.0;
        w.step(DT);
        assert_eq!(w.events().hits, 0);
    }

    #[test]
    fn losing_all_health_ends_the_run() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        for _ in 0..MAX_HEALTH {
            w.player.invulnerable = 0.0;
            place_armed_shard_on_player(&mut w);
            w.step(DT);
        }
        assert_eq!(w.player.health, 0);
        assert_eq!(w.phase(), Phase::GameOver);
        // Score is frozen after game over.
        let score = w.score();
        run(&mut w, 1.0);
        assert_eq!(w.score(), score);
    }

    #[test]
    fn pulse_spends_energy_and_respects_cooldown() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.energy = 100.0;
        w.request_pulse();
        w.step(DT);
        assert_eq!(w.events().pulses, 1);
        assert!(w.rings().iter().any(|r| r.alive));
        let after_first = w.player.energy;
        assert!(after_first < 100.0 - PULSE_COST + 1.0);

        // Immediately again: blocked by cooldown.
        w.request_pulse();
        w.step(DT);
        assert_eq!(w.events().pulses, 1);
    }

    #[test]
    fn pulse_needs_enough_energy() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.energy = PULSE_COST - 5.0;
        w.request_pulse();
        w.step(DT);
        assert_eq!(w.events().pulses, 0);
        assert!(w.rings().iter().all(|r| !r.alive));
    }

    #[test]
    fn shockwave_shatters_shards_it_passes() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.energy = 100.0;
        let i = w.shard_range().start;
        w.kind[i] = Kind::Shard;
        w.age[i] = 0.1; // visible but unarmed: still breakable
        w.x[i] = w.player.x + 150.0;
        w.y[i] = w.player.y;
        w.request_pulse();
        run(&mut w, 0.3);
        assert_eq!(w.events().shattered, 1);
        assert!(w.score() >= SHATTER_POINTS);
        assert!(w.age[i] < 0.0, "shard should be waiting to respawn");
    }

    #[test]
    fn rings_expire_at_max_radius() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.energy = 100.0;
        w.request_pulse();
        run(&mut w, RING_MAX_RADIUS / RING_SPEED + 0.1);
        assert!(w.rings().iter().all(|r| !r.alive));
    }

    #[test]
    fn waves_advance_and_grow_the_swarm() {
        let mut w = world();
        w.start();
        w.player.health = 1_000; // survive regardless of shards
        run(&mut w, 2.0);
        let first = w.active_shards();
        assert_eq!(first, shard_target_for(1));
        run(&mut w, WAVE_LENGTH);
        assert_eq!(w.wave(), 2);
        assert!(w.events().waves >= 1);
        assert!(w.score() >= WAVE_BONUS);
        assert_eq!(w.active_shards(), shard_target_for(2));
    }

    #[test]
    fn swarm_never_exceeds_capacity() {
        let mut w = World::new(9, 800.0, 600.0, 400);
        w.start();
        w.player.health = 1_000;
        w.wave = 30;
        w.shard_target = shard_target_for(30).min(w.shard_capacity());
        run(&mut w, 1.0);
        assert!(w.active_shards() <= w.shard_capacity());
    }

    #[test]
    fn shards_close_in_on_the_player() {
        let mut w = world();
        w.start();
        w.player.health = 1_000;
        w.set_target(Some((400.0, 300.0)));
        run(&mut w, 2.0);
        let mean_dist = |w: &World| {
            let ids: Vec<usize> = w
                .shard_range()
                .filter(|&i| w.kind[i] == Kind::Shard && w.age[i] >= 0.0)
                .collect();
            let total: f32 = ids
                .iter()
                .map(|&i| ((w.x[i] - w.player.x).powi(2) + (w.y[i] - w.player.y).powi(2)).sqrt())
                .sum();
            total / ids.len().max(1) as f32
        };
        let before = mean_dist(&w);
        run(&mut w, 1.5);
        assert!(mean_dist(&w) < before, "shards did not approach");
    }

    #[test]
    fn restart_resets_the_run() {
        let mut w = world();
        w.start();
        w.score = 999;
        w.wave = 4;
        w.player.health = 1;
        w.start();
        assert_eq!(w.score(), 0);
        assert_eq!(w.wave(), 1);
        assert_eq!(w.player.health, MAX_HEALTH);
        assert_eq!(w.active_shards(), 0);
    }

    #[test]
    fn resize_keeps_everything_valid() {
        let mut w = world();
        w.start();
        w.resize(400.0, 300.0);
        run(&mut w, 0.5);
        for i in 0..w.len() {
            assert!(w.x[i] < 400.0 && w.y[i] < 300.0);
        }
        assert!(w.player.x <= 400.0 && w.player.y <= 300.0);
    }

    #[test]
    fn enlarging_the_arena_leaves_no_empty_area() {
        let mut w = world(); // 800 x 600
        run(&mut w, 0.5);
        w.resize(1_600.0, 1_200.0);
        let right = w.x.iter().filter(|&&x| x > 800.0).count() as f32;
        let bottom = w.y.iter().filter(|&&y| y > 600.0).count() as f32;
        let half = w.len() as f32 * 0.5;
        assert!((right / half - 1.0).abs() < 0.2, "{right} of {half}");
        assert!((bottom / half - 1.0).abs() < 0.2, "{bottom} of {half}");
    }

    #[test]
    fn a_resize_keeps_the_player_clear_of_shards() {
        // Moving everything together must not drop a shard on the player.
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        let i = shard_at_gap(&mut w, 200.0);
        w.resize(1_100.0, 500.0);
        assert!((w.x[i] - w.player.x).hypot(w.y[i] - w.player.y) > 150.0);
    }

    #[test]
    fn bad_inputs_are_ignored() {
        let mut w = world();
        w.start();
        w.step(f32::NAN);
        w.step(-1.0);
        w.step(f32::INFINITY);
        w.set_target(Some((f32::NAN, 2.0)));
        w.resize(f32::NAN, 10.0);
        w.step(DT);
        assert!(w.state_buffer().iter().all(|v| v.is_finite()));
    }

    #[test]
    fn render_buffer_encodes_kinds() {
        let mut w = world();
        w.start();
        run(&mut w, 2.0);
        let r = w.render_buffer();
        for i in 0..w.len() {
            let tint = r[i * 4 + 3];
            let kind = tint.floor() as u8;
            let expected = match w.kind[i] {
                Kind::Dust => 0,
                Kind::Spark => 1,
                Kind::Shard | Kind::Dormant => 2,
                Kind::Prism => 3,
            };
            assert_eq!(kind, expected, "particle {i}");
            assert!(r[i * 4 + 2] >= 0.0);
        }
    }

    #[test]
    fn events_accumulate_until_cleared() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.energy = 100.0;
        w.request_pulse();
        w.step(DT);
        run(&mut w, 0.5);
        w.request_pulse();
        w.step(DT);
        assert_eq!(w.events().pulses, 2);
        assert_eq!(w.state_buffer()[state::EV_PULSES], 2.0);
        w.clear_events();
        assert_eq!(w.events(), Events::default());
        assert_eq!(w.state_buffer()[state::EV_PULSES], 0.0);
    }

    // ------------------------------------------------------- v2: daily runs

    /// Everything gameplay-relevant in the state block (not the dust count).
    fn gameplay_state(w: &World) -> Vec<f32> {
        let mut s = w.state_buffer().to_vec();
        s[state::PARTICLES] = 0.0;
        s
    }

    /// Positions of sparks, the prism and shards, by pool-relative index.
    fn gameplay_positions(w: &World) -> Vec<(f32, f32)> {
        (w.spark_range().start..w.len())
            .map(|i| (w.x[i], w.y[i]))
            .collect()
    }

    fn drive(w: &mut World, steps: usize) {
        for k in 0..steps {
            let t = k as f32 * DT;
            w.set_target(Some((
                400.0 + 250.0 * (t * 0.9).cos(),
                300.0 + 180.0 * (t * 1.3).sin(),
            )));
            if k % 150 == 75 {
                w.request_pulse();
            }
            w.step(DT);
        }
    }

    #[test]
    fn gameplay_pools_do_not_depend_on_the_particle_budget() {
        let small = World::new(1, 800.0, 600.0, 2_000);
        let large = World::new(1, 800.0, 600.0, 9_000);
        assert_eq!(small.spark_range().len(), large.spark_range().len());
        assert_eq!(small.shard_capacity(), large.shard_capacity());
        // ... but the arena does decide how many sparks there are.
        let wide = World::new(1, 1920.0, 1080.0, 9_000);
        assert!(wide.spark_range().len() > small.spark_range().len());
    }

    #[test]
    fn seeded_runs_match_across_budgets_and_world_seeds() {
        // Different creation seeds and particle budgets: only dust differs.
        let mut a = World::new(1, 800.0, 600.0, 2_000);
        let mut b = World::new(99, 800.0, 600.0, 6_000);
        run(&mut a, 0.7); // a has been sitting on the title screen a while
        a.start_seeded(20_261_222, Mutator::Swarm);
        b.start_seeded(20_261_222, Mutator::Swarm);
        assert_eq!(gameplay_positions(&a), gameplay_positions(&b));
        for _ in 0..12 {
            drive(&mut a, 120);
            drive(&mut b, 120);
            assert_eq!(gameplay_state(&a), gameplay_state(&b));
            assert_eq!(gameplay_positions(&a), gameplay_positions(&b));
        }
        assert!(
            a.events().pulses > 0 || a.score() > 0,
            "the run did something"
        );
    }

    #[test]
    fn seeded_runs_match_after_a_resize() {
        // Same arena now, but one window started out smaller. The number of
        // sparks must follow the arena at the start of the run.
        let mut a = World::new(1, 1_280.0, 720.0, 3_000);
        let mut b = World::new(1, 640.0, 480.0, 3_000);
        b.resize(1_280.0, 720.0);
        a.start_seeded(7, Mutator::None);
        b.start_seeded(7, Mutator::None);
        assert_eq!(a.spark_range(), b.spark_range());
        for _ in 0..4 {
            drive(&mut a, 120);
            drive(&mut b, 120);
            assert_eq!(gameplay_state(&a), gameplay_state(&b));
            assert_eq!(gameplay_positions(&a), gameplay_positions(&b));
        }
    }

    #[test]
    fn different_daily_seeds_give_different_runs() {
        let mut a = world();
        let mut b = world();
        a.start_seeded(1, Mutator::None);
        b.start_seeded(2, Mutator::None);
        assert_ne!(gameplay_positions(&a), gameplay_positions(&b));
    }

    #[test]
    fn quitting_to_the_title_screen_ends_the_run() {
        let mut w = world();
        w.start_seeded(8, Mutator::Swarm);
        run(&mut w, 3.0);
        assert!(w.active_shards() > 0);
        w.attract();
        assert_eq!(w.phase(), Phase::Attract);
        assert_eq!(w.mutator(), Mutator::None);
        run(&mut w, 2.0);
        assert_eq!(w.active_shards(), 0);
        assert_eq!(w.score(), 0);
        assert_eq!(w.events(), Events::default());
    }

    #[test]
    fn a_normal_start_clears_the_mutator() {
        let mut w = world();
        w.start_seeded(5, Mutator::GlassCannon);
        assert_eq!(w.mutator(), Mutator::GlassCannon);
        w.start();
        assert_eq!(w.mutator(), Mutator::None);
        assert_eq!(w.player.health, MAX_HEALTH);
    }

    #[test]
    fn glass_cannon_dies_in_one_hit_and_scores_double() {
        let mut w = world();
        w.start_seeded(3, Mutator::GlassCannon);
        park_shards(&mut w);
        assert_eq!(w.state_buffer()[state::MAX_HEALTH], 1.0);
        let s = w.spark_range().start;
        w.x[s] = w.player.x + 3.0;
        w.y[s] = w.player.y;
        w.step(DT);
        assert_eq!(w.score(), SPARK_POINTS * 2);
        w.player.invulnerable = 0.0;
        place_armed_shard_on_player(&mut w);
        w.step(DT);
        assert_eq!(w.phase(), Phase::GameOver);
    }

    #[test]
    fn overcharged_pulses_cost_half() {
        let mut w = world();
        w.start_seeded(3, Mutator::Overcharged);
        park_shards(&mut w);
        assert_eq!(w.state_buffer()[state::PULSE_COST], PULSE_COST * 0.5);
        w.player.energy = PULSE_COST * 0.5 + 1.0;
        w.request_pulse();
        w.step(DT);
        assert_eq!(w.events().pulses, 1);
    }

    #[test]
    fn swarm_brings_more_shards() {
        let mut w = world();
        w.start_seeded(3, Mutator::Swarm);
        w.player.health = 1_000;
        run(&mut w, 2.0);
        let expected = (shard_target_for(1) as f32 * 1.5).round() as usize;
        assert_eq!(w.active_shards(), expected);
    }

    // ----------------------------------------------------- v2: prism, nova

    fn spawn_prism_now(w: &mut World) {
        w.prism_timer = 0.0;
        w.step(DT);
        assert!(w.prism_life() > 0.0, "prism should be on the field");
    }

    #[test]
    fn prism_appears_on_schedule_and_leaves_if_ignored() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        assert!(w.prism_timer >= PRISM_FIRST.0 && w.prism_timer <= PRISM_FIRST.1);
        assert_eq!(w.prism_life(), 0.0);
        spawn_prism_now(&mut w);
        assert_eq!(w.events().prism_spawns, 1);
        let p = w.prism_slot();
        let d = ((w.x[p] - w.player.x).powi(2) + (w.y[p] - w.player.y).powi(2)).sqrt();
        assert!(d > 150.0, "prism spawned on top of the player ({d})");
        // Keep it well away from the player and let it time out.
        w.x[p] = 10.0;
        w.y[p] = 10.0;
        run(&mut w, PRISM_LIFETIME + 0.1);
        assert_eq!(w.prism_life(), 0.0);
        assert_eq!(
            w.render_buffer()[p * 4 + 2],
            0.0,
            "an absent prism is invisible"
        );
        assert!(w.prism_timer >= PRISM_INTERVAL.0 - PRISM_LIFETIME);
    }

    #[test]
    fn collecting_a_prism_sets_off_a_nova() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        spawn_prism_now(&mut w);
        let p = w.prism_slot();
        w.x[p] = w.player.x + 4.0;
        w.y[p] = w.player.y;
        w.player.energy = 10.0;
        w.step(DT);
        assert_eq!(w.events().prisms, 1);
        assert_eq!(w.prism_life(), 0.0);
        assert_eq!(w.player.energy, MAX_ENERGY);
        assert!(w.player.invulnerable > 1.0);
        assert!(w.score() >= PRISM_POINTS);
        assert!(
            w.rings()
                .iter()
                .any(|r| r.alive && r.max_radius > RING_MAX_RADIUS)
        );
        assert_eq!(w.state_buffer()[state::EV_PRISMS], 1.0);
    }

    #[test]
    fn nova_sweeps_the_screen_without_skipping_shards() {
        // A large step moves the nova over 70 px at once, wider than the
        // shatter band; the swept test still has to catch every shard it passes.
        let mut w = World::new(4, 2_400.0, 2_400.0, 3_000);
        w.start();
        park_shards(&mut w);
        let (px, py) = (w.player.x, w.player.y);
        let ids: Vec<usize> = w.shard_range().take(24).collect();
        for (k, &i) in ids.iter().enumerate() {
            let r = 120.0 + k as f32 * 37.0;
            let a = k as f32 * 2.4;
            w.kind[i] = Kind::Shard;
            w.age[i] = 0.1;
            w.x[i] = px + r * a.cos();
            w.y[i] = py + r * a.sin();
        }
        let reach = w.nova_reach(px, py);
        w.spawn_ring(Ring::new(px, py, PLAYER_RADIUS, reach, reach / NOVA_TIME));
        for _ in 0..30 {
            w.step(MAX_DT);
        }
        assert_eq!(w.events().shattered as usize, ids.len());
    }

    #[test]
    fn nova_reaches_the_far_corner_of_a_large_screen() {
        let mut w = World::new(4, 2_560.0, 1_440.0, 3_000);
        w.start();
        park_shards(&mut w);
        w.player.x = 40.0;
        w.player.y = 40.0;
        let i = w.shard_range().start;
        w.kind[i] = Kind::Shard;
        w.age[i] = 0.1;
        w.x[i] = 2_550.0;
        w.y[i] = 1_430.0;
        w.collect_prism();
        run(&mut w, NOVA_TIME + 0.1);
        assert_eq!(w.events().shattered, 1);
    }

    // ------------------------------------------------------- v2: grazing

    /// An armed shard parked `gap` pixels beyond the player's edge.
    fn shard_at_gap(w: &mut World, gap: f32) -> usize {
        let i = w.shard_range().start;
        w.kind[i] = Kind::Shard;
        w.age[i] = SHARD_ARM_TIME + 1.0;
        w.x[i] = w.player.x + w.player.radius + gap;
        w.y[i] = w.player.y;
        w.vx[i] = 0.0;
        w.vy[i] = 0.0;
        i
    }

    #[test]
    fn brushing_past_a_shard_is_a_graze() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        w.player.energy = 50.0;
        shard_at_gap(&mut w, 15.0);
        w.step(DT);
        assert_eq!(w.events().grazes, 0, "no reward until it has passed");
        shard_at_gap(&mut w, 70.0);
        w.step(DT);
        assert_eq!(w.events().grazes, 1);
        assert_eq!(w.score(), GRAZE_POINTS);
        assert!(w.player.energy > 50.0 + GRAZE_ENERGY - 0.1);
        assert_eq!(w.state_buffer()[state::EV_GRAZES], 1.0);

        // The same shard cannot graze again straight away.
        shard_at_gap(&mut w, 15.0);
        w.step(DT);
        shard_at_gap(&mut w, 70.0);
        w.step(DT);
        assert_eq!(w.events().grazes, 1);
    }

    #[test]
    fn hovering_at_the_edge_is_not_a_graze() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        shard_at_gap(&mut w, 15.0);
        w.step(DT);
        // Between the enter and exit margins: still "inside".
        shard_at_gap(&mut w, (GRAZE_ENTER + GRAZE_EXIT) * 0.5);
        w.step(DT);
        assert_eq!(w.events().grazes, 0);
    }

    #[test]
    fn a_hit_is_not_a_graze() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        shard_at_gap(&mut w, 15.0);
        w.step(DT);
        place_armed_shard_on_player(&mut w);
        w.step(DT);
        assert_eq!(w.events().hits, 1);
        shard_at_gap(&mut w, 70.0);
        w.step(DT);
        assert_eq!(w.events().grazes, 0);
    }

    #[test]
    fn no_grazes_while_invulnerable() {
        let mut w = world();
        w.start();
        park_shards(&mut w);
        w.player.invulnerable = 5.0;
        shard_at_gap(&mut w, 15.0);
        w.step(DT);
        shard_at_gap(&mut w, 70.0);
        w.step(DT);
        assert_eq!(w.events().grazes, 0);
    }

    // ---------------------------------------------------------- v3: modes

    fn start_in(mode: Mode) -> World {
        let mut w = world();
        w.start_mode(mode);
        w
    }

    #[test]
    fn classic_mode_has_no_clock() {
        let w = start_in(Mode::Classic);
        assert_eq!(w.time_left(), None);
        assert_eq!(w.state_buffer()[state::TIME_LEFT], -1.0);
        assert_eq!(w.player.health, MAX_HEALTH);
    }

    #[test]
    fn rush_ends_when_the_clock_runs_out() {
        let mut w = start_in(Mode::Rush);
        assert_eq!(w.time_left(), Some(90.0));
        park_shards(&mut w);
        run(&mut w, 1.0);
        assert!((w.time_left().unwrap() - 89.0).abs() < 0.01);
        w.time_left = 1.0;
        run(&mut w, 0.9);
        assert_eq!(w.phase(), Phase::Playing);
        run(&mut w, 0.2);
        assert_eq!(w.phase(), Phase::GameOver);
        assert_eq!(w.time_left(), Some(0.0));
    }

    #[test]
    fn rush_hits_cost_time_and_combo_but_not_the_run() {
        let mut w = start_in(Mode::Rush);
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        w.combo = 9;
        let before = w.time_left().unwrap();
        shard_at_gap(&mut w, 2.0);
        w.step(DT);
        assert_eq!(w.events().hits, 1);
        assert_eq!(w.combo(), 0);
        assert_eq!(w.phase(), Phase::Playing);
        assert!((before - w.time_left().unwrap() - 5.0).abs() < 0.05);
    }

    #[test]
    fn a_hit_can_use_up_the_last_seconds() {
        let mut w = start_in(Mode::Rush);
        park_shards(&mut w);
        w.player.invulnerable = 0.0;
        w.time_left = 3.0;
        shard_at_gap(&mut w, 2.0);
        run(&mut w, 0.05);
        assert_eq!(w.phase(), Phase::GameOver);
    }

    #[test]
    fn hunter_burns_out_unless_it_is_fed() {
        let mut w = start_in(Mode::Hunter);
        for i in w.shard_range() {
            w.kind[i] = Kind::Dormant;
        }
        w.rules.shards = Some(0);
        w.shard_target = 0;
        for i in w.spark_range() {
            w.kind[i] = Kind::Dormant;
        }
        assert_eq!(w.player.energy, MAX_ENERGY);
        run(&mut w, 11.0);
        assert_eq!(w.phase(), Phase::Playing);
        w.prism_life = 0.0;
        run(&mut w, 3.0);
        assert_eq!(w.phase(), Phase::GameOver);
    }

    #[test]
    fn hunter_catches_shards_by_touch() {
        let mut w = start_in(Mode::Hunter);
        park_shards(&mut w);
        w.player.energy = 50.0;
        shard_at_gap(&mut w, 2.0);
        w.step(DT);
        assert_eq!(w.events().catches, 1);
        assert_eq!(w.events().hits, 0);
        assert_eq!(w.combo(), 1);
        assert_eq!(w.score(), CATCH_POINTS);
        assert!(w.player.energy > 50.0 + CATCH_ENERGY - 0.5);
        assert_eq!(w.state_buffer()[state::EV_CATCHES], 1.0);
    }

    #[test]
    fn prey_flees_but_can_be_outrun() {
        let mut w = start_in(Mode::Hunter);
        park_shards(&mut w);
        let i = shard_at_gap(&mut w, 60.0);
        let gap = |w: &World| (w.x[i] - w.player.x).hypot(w.y[i] - w.player.y);
        let before = gap(&w);
        run(&mut w, 0.4);
        assert!(gap(&w) > before + 10.0, "it should run away");
        for wave in 1..60 {
            assert!(flee_speed_for(wave) * 1.35 < PLAYER_MAX_SPEED);
        }
    }

    #[test]
    fn a_hunter_pulse_pulls_prey_in_without_breaking_it() {
        let mut w = start_in(Mode::Hunter);
        park_shards(&mut w);
        let i = shard_at_gap(&mut w, 150.0);
        let before = w.x[i];
        w.request_pulse();
        run(&mut w, 0.3);
        assert_eq!(w.events().pulses, 1);
        assert_eq!(w.events().shattered, 0);
        assert!(w.x[i] < before - 5.0, "{} -> {}", before, w.x[i]);
    }

    #[test]
    fn zen_never_ends_and_pulses_are_free() {
        let mut w = start_in(Mode::Zen);
        for _ in 0..60 {
            w.request_pulse();
            run(&mut w, 0.5); // longer than a classic wave in total
        }
        assert_eq!(w.phase(), Phase::Playing);
        assert_eq!(w.active_shards(), 0);
        assert_eq!(w.wave(), 1);
        assert_eq!(w.events().pulses, 60);
        assert_eq!(w.player.energy, MAX_ENERGY);
    }

    #[test]
    fn a_mode_does_not_leak_into_the_next_run() {
        let mut w = start_in(Mode::Hunter);
        run(&mut w, 2.0);
        w.start_seeded(5, Mutator::None);
        assert_eq!(w.mode(), Mode::Classic);
        assert_eq!(w.player.health, MAX_HEALTH);
        assert_eq!(w.player.energy, START_ENERGY);
        w.start_mode(Mode::Zen);
        w.attract();
        assert_eq!(w.mode(), Mode::Classic);
    }
}
