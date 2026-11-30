//! The game world: particles, player, shockwaves, scoring and waves.
//!
//! Particles are stored as a struct of arrays (`x`, `y`, `vx`, ...) so the hot
//! loop walks contiguous memory. Slots are laid out as
//! `[dust .. | sparks .. | shards ..]` and never move, so no allocation happens
//! after the world is created.

use crate::abi::{self, MAX_RINGS, state};
use crate::field::FlowField;
use crate::grid::SpatialGrid;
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
    pub alive: bool,
}

impl Ring {
    /// 1 when the ring is born, fading linearly to 0 at full size.
    #[inline]
    pub fn strength(&self) -> f32 {
        if self.alive {
            (1.0 - self.radius / RING_MAX_RADIUS).max(0.0)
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

/// How hard shards steer toward the player during `wave`.
pub fn seek_speed_for(wave: u32) -> f32 {
    (60.0 + 18.0 * wave as f32).min(280.0)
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
    shard_start: usize,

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
}

impl World {
    /// Creates a world of `capacity` particles inside a `width` x `height` arena.
    pub fn new(seed: u64, width: f32, height: f32, capacity: usize) -> Self {
        let width = width.max(64.0);
        let height = height.max(64.0);
        let capacity = capacity.max(64);
        let mut rng = Rng::new(seed);
        let noise = Noise::new(&mut rng);
        let mut field = FlowField::new(width, height, FIELD_CELL);
        field.bake(&noise, 0.0);

        let sparks = (capacity / 150).clamp(12, 72);
        let shards = (capacity / 14).clamp(16, 420);
        let dust = capacity - sparks - shards;
        let spark_start = dust;
        let shard_start = dust + sparks;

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
            } else if i < shard_start {
                Kind::Spark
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
            shard_start,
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
        };
        world.write_buffers();
        world
    }

    // ----------------------------------------------------------------- inputs

    /// Starts (or restarts) a run. The flowing field is kept so the transition
    /// from the title screen is seamless.
    pub fn start(&mut self) {
        self.phase = Phase::Playing;
        self.score = 0;
        self.combo = 0;
        self.combo_timer = 0.0;
        self.wave = 1;
        self.wave_timer = 0.0;
        self.shard_target = shard_target_for(1).min(self.shard_capacity());
        self.rings = [Ring::default(); MAX_RINGS];
        self.events = Events::default();
        self.pulse_requested = false;
        self.player = Player {
            x: self.width * 0.5,
            y: self.height * 0.5,
            vx: 0.0,
            vy: 0.0,
            radius: PLAYER_RADIUS,
            health: MAX_HEALTH,
            energy: START_ENERGY,
            invulnerable: 1.0,
            pulse_cooldown: 0.0,
        };
        for i in self.shard_start..self.len() {
            self.kind[i] = Kind::Dormant;
        }
        for i in self.spark_start..self.shard_start {
            self.respawn_spark(i);
        }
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

    /// Changes the arena size. Particles outside the new bounds wrap in.
    pub fn resize(&mut self, width: f32, height: f32) {
        if !(width.is_finite() && height.is_finite()) {
            return;
        }
        self.width = width.max(64.0);
        self.height = height.max(64.0);
        self.field.resize(self.width, self.height);
        self.field.bake(&self.noise, self.clock);
        self.grid.resize(self.width, self.height);
        // Fold every particle (including dormant and pending ones) into the new
        // bounds so nothing is left stranded outside the arena.
        for i in 0..self.len() {
            self.x[i] = self.x[i].rem_euclid(self.width).min(self.width - 0.01);
            self.y[i] = self.y[i].rem_euclid(self.height).min(self.height - 0.01);
        }
        self.player.x = self
            .player
            .x
            .clamp(self.player.radius, self.width - self.player.radius);
        self.player.y = self
            .player
            .y
            .clamp(self.player.radius, self.height - self.player.radius);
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
        self.spark_start..self.shard_start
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
            if self.phase == Phase::Playing {
                self.update_waves(dt);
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
        p.energy = (p.energy + ENERGY_REGEN * dt).min(MAX_ENERGY);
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
        let p = &mut self.player;
        if p.pulse_cooldown > 0.0 || p.energy < PULSE_COST {
            return false;
        }
        p.energy -= PULSE_COST;
        p.pulse_cooldown = PULSE_COOLDOWN;
        // Reuse a dead slot, or replace the oldest (largest) ring.
        let slot = self.rings.iter().position(|r| !r.alive).unwrap_or_else(|| {
            let mut best = 0;
            for (i, r) in self.rings.iter().enumerate() {
                if r.radius > self.rings[best].radius {
                    best = i;
                }
            }
            best
        });
        self.rings[slot] = Ring {
            x: p.x,
            y: p.y,
            radius: p.radius,
            alive: true,
        };
        self.events.pulses += 1;
        true
    }

    fn update_waves(&mut self, dt: f32) {
        self.wave_timer += dt;
        if self.wave_timer >= WAVE_LENGTH {
            self.wave_timer -= WAVE_LENGTH;
            self.score += WAVE_BONUS * self.wave;
            self.wave += 1;
            self.events.waves += 1;
            self.shard_target = shard_target_for(self.wave).min(self.shard_capacity());
        }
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
                r.radius += RING_SPEED * dt;
                if r.radius >= RING_MAX_RADIUS {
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
            flow_multiplier_for(self.wave)
        } else {
            1.0
        };
        let seek = if playing {
            seek_speed_for(self.wave)
        } else {
            0.0
        };
        let shard_max_speed = (seek + SHARD_FLOW_SPEED * flow_mult) * 1.35 + 40.0;
        let rings = self.rings;
        let ease_dust = 1.0 - (-1.8 * dt).exp();
        let ease_spark = 1.0 - (-2.5 * dt).exp();
        let ease_shard = 1.0 - (-2.2 * dt).exp();
        let magnet = (MAGNET_RADIUS + self.combo.min(40) as f32 * 2.0).min(190.0);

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
                }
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
                    let tvx = fx * SHARD_FLOW_SPEED * flow_mult - nx * seek;
                    let tvy = fy * SHARD_FLOW_SPEED * flow_mult - ny * seek;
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
                    let armed = self.age[i] >= SHARD_ARM_TIME;
                    if playing && armed && d < pr + 7.0 && self.player.invulnerable <= 0.0 {
                        self.hit_player(i);
                        continue;
                    }
                }
                Kind::Dormant => unreachable!(),
            }

            for r in rings.iter().filter(|r| r.alive) {
                let rdx = x - r.x;
                let rdy = y - r.y;
                let rd = (rdx * rdx + rdy * rdy).sqrt().max(1e-3);
                let band = (rd - r.radius).abs();
                if band < RING_BAND {
                    let s = (1.0 - band / RING_BAND) * r.strength();
                    vx += rdx / rd * RING_PUSH * s * dt;
                    vy += rdy / rd * RING_PUSH * s * dt;
                }
                if kind == Kind::Shard && playing && band < RING_SHATTER_BAND {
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
            // A resize can leave a particle far outside; pull it back in.
            self.x[i] = nx_pos.clamp(0.0, self.width - 0.01);
            self.y[i] = ny_pos.clamp(0.0, self.height - 0.01);
            self.vx[i] = vx;
            self.vy[i] = vy;
        }
    }

    fn collect_spark(&mut self, i: usize) {
        self.events.collected += 1;
        self.combo += 1;
        self.combo_timer = COMBO_WINDOW;
        self.score += SPARK_POINTS * multiplier_for(self.combo);
        self.player.energy = (self.player.energy + SPARK_ENERGY).min(MAX_ENERGY);
        self.respawn_spark(i);
    }

    fn hit_player(&mut self, shard: usize) {
        self.events.hits += 1;
        self.player.health = self.player.health.saturating_sub(1);
        self.player.invulnerable = INVULNERABLE_TIME;
        self.combo = 0;
        self.combo_timer = 0.0;
        self.age[shard] = -self.rng.range(0.8, 1.6);
        if self.player.health == 0 {
            self.phase = Phase::GameOver;
            self.rings = [Ring::default(); MAX_RINGS];
            self.target = None;
        }
    }

    fn shatter(&mut self, shard: usize) {
        self.events.shattered += 1;
        self.score += SHATTER_POINTS * multiplier_for(self.combo);
        self.age[shard] = -self.rng.range(1.0, 2.2);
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
        s[state::WAVE_PROGRESS] = self.wave_timer / WAVE_LENGTH;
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
        s[state::PULSE_READY] =
            if self.phase == Phase::Playing && p.energy >= PULSE_COST && p.pulse_cooldown <= 0.0 {
                1.0
            } else {
                0.0
            };
        s[state::COMBO_TIMER] = if self.combo > 0 {
            self.combo_timer / COMBO_WINDOW
        } else {
            0.0
        };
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
        assert_eq!(w.spark_range().end, w.shard_range().start);
        assert_eq!(w.shard_range().end, w.len());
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
}
