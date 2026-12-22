//! Layout of the buffers shared with JavaScript.
//!
//! JavaScript reads simulation output directly from WebAssembly memory through
//! `Float32Array` views, with no copying or serialisation. These constants are
//! the contract between the two sides and are mirrored in `src/abi.ts`. The
//! TypeScript integration test checks both sides agree on `ABI_VERSION` and
//! `state::LEN`.

/// Bump whenever any layout below changes.
pub const ABI_VERSION: u32 = 3;

/// Each particle is written as `[x, y, size, tint]`, where `tint` packs the
/// particle kind in its integer part (0 dust, 1 spark, 2 shard, 3 prism) and a
/// brightness in its fractional part.
pub const FLOATS_PER_PARTICLE: usize = 4;

/// Maximum number of concurrent shockwave rings.
pub const MAX_RINGS: usize = 4;

/// Indices into the `f32` state block.
pub mod state {
    pub const PHASE: usize = 0;
    pub const TIME: usize = 1;
    pub const SCORE: usize = 2;
    pub const COMBO: usize = 3;
    pub const MULTIPLIER: usize = 4;
    pub const HEALTH: usize = 5;
    pub const ENERGY: usize = 6;
    pub const WAVE: usize = 7;
    pub const WAVE_PROGRESS: usize = 8;
    pub const PLAYER_X: usize = 9;
    pub const PLAYER_Y: usize = 10;
    pub const PLAYER_VX: usize = 11;
    pub const PLAYER_VY: usize = 12;
    pub const PLAYER_R: usize = 13;
    pub const INVULNERABLE: usize = 14;
    /// Event counters accumulate across steps until `clear_events` is called.
    pub const EV_COLLECTED: usize = 15;
    pub const EV_HITS: usize = 16;
    pub const EV_SHATTERED: usize = 17;
    pub const EV_PULSES: usize = 18;
    pub const EV_WAVES: usize = 19;
    /// `MAX_RINGS` entries of `[x, y, radius, strength]`.
    pub const RING_BASE: usize = 20;
    pub const SHARDS_ACTIVE: usize = 36;
    pub const PARTICLES: usize = 37;
    pub const PULSE_READY: usize = 38;
    /// Fraction of the combo window remaining, `0..=1`.
    pub const COMBO_TIMER: usize = 39;
    /// Near misses: an armed shard passed close without touching the player.
    pub const EV_GRAZES: usize = 40;
    /// Prisms collected (each one sets off a nova).
    pub const EV_PRISMS: usize = 41;
    pub const EV_PRISM_SPAWNS: usize = 42;
    pub const PRISM_X: usize = 43;
    pub const PRISM_Y: usize = 44;
    /// Fraction of the prism's lifetime remaining, `0` when there is none.
    pub const PRISM_LIFE: usize = 45;
    /// These two depend on the run's mode and mutator.
    pub const MAX_HEALTH: usize = 46;
    pub const PULSE_COST: usize = 47;
    pub const MUTATOR: usize = 48;
    pub const MODE: usize = 49;
    /// Seconds left in a timed run, `-1` when the run has no clock.
    pub const TIME_LEFT: usize = 50;
    /// Shards caught by touch (Hunter mode).
    pub const EV_CATCHES: usize = 51;
    pub const LEN: usize = 52;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rings_fit_before_the_next_field() {
        assert_eq!(state::RING_BASE + MAX_RINGS * 4, state::SHARDS_ACTIVE);
    }

    #[test]
    fn len_covers_every_index() {
        assert_eq!(state::EV_CATCHES + 1, state::LEN);
    }
}
