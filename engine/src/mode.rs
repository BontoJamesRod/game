//! Game variants. Each one is a small set of rules on top of the same
//! simulation: same current, same particles, different goal.
//!
//! A [`Mode`] decides what ends a run and what shards do. A
//! [`Mutator`](crate::mutator::Mutator) only scales numbers, so the two
//! combine freely.

use crate::world::tuning;

/// Mirrored by id in `src/modes.ts`, which holds the display names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Mode {
    /// Survive endless waves on three points of health.
    Classic = 0,
    /// Score as much as possible in 90 seconds. Hits cost time, not health.
    Rush = 1,
    /// Roles reversed: shards flee, and the light burns down unless fed.
    Hunter = 2,
    /// Nothing hurts and nothing ends.
    Zen = 3,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rules {
    /// Hits cost health, and the last one ends the run.
    pub lives: bool,
    /// Seconds on the clock at the start; 0 when the run is not timed.
    pub clock: f32,
    /// Seconds a hit takes off the clock.
    pub hit_cost: f32,
    /// Seconds per wave. Infinite when nothing should escalate.
    pub wave_length: f32,
    /// Points for clearing a wave, multiplied by its number.
    pub wave_bonus: u32,
    /// A constant number of shards, or `None` to grow with the wave.
    pub shards: Option<usize>,
    /// Shards flee and are caught by touch. Pulses pull them in.
    pub prey: bool,
    pub start_energy: f32,
    /// Energy gained per second. Negative drains, and an empty bar ends the run.
    pub regen: f32,
    /// Added to `regen` with every wave after the first.
    pub regen_per_wave: f32,
    pub spark_energy: f32,
    /// Scales the mutator's pulse cost; 0 makes pulses free.
    pub pulse_cost: f32,
    /// Seconds between pickups before the combo resets.
    pub combo_window: f32,
    /// Scales the wait for each prism.
    pub prism_wait: f32,
}

impl Mode {
    pub const COUNT: u32 = 4;

    /// Unknown ids fall back to [`Mode::Classic`].
    pub fn from_id(id: u32) -> Self {
        match id {
            1 => Self::Rush,
            2 => Self::Hunter,
            3 => Self::Zen,
            _ => Self::Classic,
        }
    }

    pub fn rules(self) -> Rules {
        let classic = Rules {
            lives: true,
            clock: 0.0,
            hit_cost: 0.0,
            wave_length: tuning::WAVE_LENGTH,
            wave_bonus: tuning::WAVE_BONUS,
            shards: None,
            prey: false,
            start_energy: tuning::START_ENERGY,
            regen: tuning::ENERGY_REGEN,
            regen_per_wave: 0.0,
            spark_energy: tuning::SPARK_ENERGY,
            pulse_cost: 1.0,
            combo_window: tuning::COMBO_WINDOW,
            prism_wait: 1.0,
        };
        match self {
            Self::Classic => classic,
            Self::Rush => Rules {
                lives: false,
                clock: 90.0,
                hit_cost: 5.0,
                wave_length: 15.0,
                // Every run lasts about as long, so a bonus for time survived
                // would be the same for everyone.
                wave_bonus: 0,
                prism_wait: 0.6,
                ..classic
            },
            Self::Hunter => Rules {
                lives: false,
                wave_length: 20.0,
                shards: Some(24),
                prey: true,
                start_energy: tuning::MAX_ENERGY,
                regen: -8.0,
                regen_per_wave: -1.5,
                spark_energy: 3.0,
                ..classic
            },
            Self::Zen => Rules {
                lives: false,
                wave_length: f32::INFINITY,
                shards: Some(0),
                start_energy: tuning::MAX_ENERGY,
                pulse_cost: 0.0,
                combo_window: 6.0,
                prism_wait: 0.7,
                ..classic
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_round_trip() {
        for id in 0..Mode::COUNT {
            assert_eq!(Mode::from_id(id) as u32, id);
        }
        assert_eq!(Mode::from_id(99), Mode::Classic);
    }

    #[test]
    fn every_mode_but_zen_can_end() {
        for id in 0..Mode::COUNT {
            let mode = Mode::from_id(id);
            let r = mode.rules();
            let ends = r.lives || r.clock > 0.0 || r.regen < 0.0;
            assert_eq!(ends, mode != Mode::Zen, "{mode:?}");
        }
    }
}
