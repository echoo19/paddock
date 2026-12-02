//! The standard driver's four manners, also the instinct driver's radio commands.
//!
//! - `balanced`: the standard driver unchanged.
//! - `push`: plans at full model grip; drive and brake use 99% of remaining grip (not 97%).
//! - `save_tires`: plans at 90%, uses 80%, and lifts 0.6 s before each braking zone.
//! - `defend`: `balanced`, but with a rival close behind (not one lapping it) and a corner
//!   coming, holds a lane up to [`DEFEND_SHIFT_M`] toward that corner's inside.

use serde::{Deserialize, Serialize};

/// A radio command to the instinct driver, and the manner the standard driver races in.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Command {
    Push,
    #[default]
    Balanced,
    SaveTires,
    Defend,
}

impl Command {
    /// Every command, in the order of the instinct's one-hot input.
    pub const ALL: [Command; 4] = [
        Command::Push,
        Command::Balanced,
        Command::SaveTires,
        Command::Defend,
    ];

    /// Position in [`Command::ALL`].
    pub fn index(self) -> usize {
        match self {
            Command::Push => 0,
            Command::Balanced => 1,
            Command::SaveTires => 2,
            Command::Defend => 3,
        }
    }

    /// As the radio and the replay spell it.
    pub fn as_str(self) -> &'static str {
        match self {
            Command::Push => "push",
            Command::Balanced => "balanced",
            Command::SaveTires => "save_tires",
            Command::Defend => "defend",
        }
    }

    pub fn parse(name: &str) -> Option<Command> {
        Command::ALL.into_iter().find(|c| c.as_str() == name)
    }
}

pub(crate) const PUSH_GRIP: f64 = 1.0;
pub(crate) const PUSH_LONG_USE: f64 = 0.99;
pub(crate) const SAVE_GRIP: f64 = 0.90;
pub(crate) const SAVE_LONG_USE: f64 = 0.80;
/// s.
pub(crate) const SAVE_COAST_S: f64 = 0.6;

/// `defend` acts while a rival's nose is within this of the car's tail, m,
pub const DEFEND_BEHIND_M: f64 = 25.0;
/// and the next corner starts within this, m.
pub const DEFEND_CORNER_M: f64 = 200.0;
/// Most the defending lane moves off the line toward the inside, m.
pub const DEFEND_SHIFT_M: f64 = 2.5;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Manner {
    /// Planning grip, share of the model's limit.
    pub grip: f64,
    /// Share of each wheel's remaining grip drive and brake may use.
    pub long_use: f64,
    pub defend: bool,
    /// Lift this long before each braking zone, s (0 never).
    pub coast_s: f64,
}

impl Manner {
    pub fn of(command: Command, plan_grip: f64, long_use: f64) -> Manner {
        match command {
            Command::Balanced => Manner {
                grip: plan_grip,
                long_use,
                defend: false,
                coast_s: 0.0,
            },
            Command::Push => Manner {
                grip: PUSH_GRIP,
                long_use: PUSH_LONG_USE,
                defend: false,
                coast_s: 0.0,
            },
            Command::SaveTires => Manner {
                grip: SAVE_GRIP,
                long_use: SAVE_LONG_USE,
                defend: false,
                coast_s: SAVE_COAST_S,
            },
            Command::Defend => Manner {
                grip: plan_grip,
                long_use,
                defend: true,
                coast_s: 0.0,
            },
        }
    }
}
