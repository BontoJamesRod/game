//! Run modifiers. The daily challenge picks one per day; a normal run uses
//! [`Mutator::None`].
//!
//! A mutator only scales existing tuning values, so every rule in the world
//! stays the same and the tests for the default run still describe it.

/// Mirrored by id in `src/daily.ts`, which holds the display names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Mutator {
    None = 0,
    /// Currents run much faster.
    Riptide = 1,
    /// Half again as many shards.
    Swarm = 2,
    /// One point of health, double score.
    GlassCannon = 3,
    /// Sparks pull from twice as far, shards hunt harder.
    Magnetic = 4,
    /// Pulses cost half, but the swarm is larger.
    Overcharged = 5,
    /// The current almost stops; shards no longer drift, they chase.
    Stillwater = 6,
}

/// Multipliers applied on top of the base tuning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Modifiers {
    pub flow: f32,
    pub swarm: f32,
    pub seek: f32,
    pub magnet: f32,
    pub max_health: u32,
    pub pulse_cost: f32,
    /// Score scale in percent, applied to every award. Integer so the score
    /// stays exact.
    pub score_percent: u32,
}

impl Mutator {
    pub const COUNT: u32 = 7;

    /// Unknown ids fall back to [`Mutator::None`].
    pub fn from_id(id: u32) -> Self {
        match id {
            1 => Self::Riptide,
            2 => Self::Swarm,
            3 => Self::GlassCannon,
            4 => Self::Magnetic,
            5 => Self::Overcharged,
            6 => Self::Stillwater,
            _ => Self::None,
        }
    }

    pub fn modifiers(self) -> Modifiers {
        let base = Modifiers {
            flow: 1.0,
            swarm: 1.0,
            seek: 1.0,
            magnet: 1.0,
            max_health: crate::world::tuning::MAX_HEALTH,
            pulse_cost: crate::world::tuning::PULSE_COST,
            score_percent: 100,
        };
        match self {
            Self::None => base,
            Self::Riptide => Modifiers {
                flow: 1.6,
                score_percent: 115,
                ..base
            },
            Self::Swarm => Modifiers {
                swarm: 1.5,
                score_percent: 125,
                ..base
            },
            Self::GlassCannon => Modifiers {
                max_health: 1,
                score_percent: 200,
                ..base
            },
            Self::Magnetic => Modifiers {
                magnet: 2.0,
                seek: 1.2,
                score_percent: 110,
                ..base
            },
            Self::Overcharged => Modifiers {
                pulse_cost: base.pulse_cost * 0.5,
                swarm: 1.3,
                ..base
            },
            Self::Stillwater => Modifiers {
                flow: 0.4,
                seek: 1.25,
                score_percent: 110,
                ..base
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_round_trip() {
        for id in 0..Mutator::COUNT {
            assert_eq!(Mutator::from_id(id) as u32, id);
        }
        assert_eq!(Mutator::from_id(99), Mutator::None);
    }

    #[test]
    fn none_changes_nothing() {
        let m = Mutator::None.modifiers();
        assert_eq!(m.flow, 1.0);
        assert_eq!(m.swarm, 1.0);
        assert_eq!(m.score_percent, 100);
        assert_eq!(m.max_health, crate::world::tuning::MAX_HEALTH);
    }

    #[test]
    fn every_mutator_is_playable() {
        for id in 0..Mutator::COUNT {
            let m = Mutator::from_id(id).modifiers();
            assert!(m.max_health >= 1);
            assert!(m.pulse_cost > 0.0 && m.pulse_cost <= crate::world::tuning::MAX_ENERGY);
            assert!(m.flow > 0.0 && m.swarm > 0.0 && m.seek > 0.0 && m.magnet > 0.0);
            assert!(m.score_percent >= 100, "harder runs never score less");
        }
    }
}
