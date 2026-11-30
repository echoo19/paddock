//! The four manners of the standard driver, which are also the four radio commands of the
//! instinct driver (SPEC "The driver"): `push`, `balanced`, `save_tires`, `defend`.
//!
//! `balanced` is the standard driver exactly as it races without a command. The others are
//! small changes to how it plans and races, each one explainable in a sentence:
//!
//! - **push** plans its speed profile at the full grip of the car model (the standard driver
//!   keeps 2% back for tracking corrections) and lets drive and brake use 99% of each wheel's
//!   remaining grip instead of 97%. Faster, and the tires work harder.
//! - **save_tires** plans at 90% of the model's grip, lets drive and brake use 80% of each
//!   wheel's remaining grip, and lifts off the throttle for the last 0.6 s before each braking
//!   zone. Every corner, braking zone and exit is taken more gently, and the tires slide less.
//! - **defend** drives the balanced plan, and while a rival is close behind (its nose within
//!   [`DEFEND_BEHIND_M`] of this car's tail, not a car about to lap it) and a corner is coming
//!   (within [`DEFEND_CORNER_M`]), holds a lane toward the inside of that corner, up to
//!   [`DEFEND_SHIFT_M`] off the racing line, so the car behind has no room to dive there. With no
//!   rival close behind it is exactly `balanced`.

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

    /// The command's name as the radio and the replay spell it.
    pub fn as_str(self) -> &'static str {
        match self {
            Command::Push => "push",
            Command::Balanced => "balanced",
            Command::SaveTires => "save_tires",
            Command::Defend => "defend",
        }
    }

    /// The command named `name` (`"push"`, `"balanced"`, `"save_tires"`, `"defend"`).
    pub fn parse(name: &str) -> Option<Command> {
        Command::ALL.into_iter().find(|c| c.as_str() == name)
    }
}

/// Planning grip of `push`, as a share of the car model's limit.
pub(crate) const PUSH_GRIP: f64 = 1.0;
/// Share of each wheel's remaining grip drive and brake may use under `push`.
pub(crate) const PUSH_LONG_USE: f64 = 0.99;
/// Planning grip of `save_tires`.
pub(crate) const SAVE_GRIP: f64 = 0.90;
/// Share of each wheel's remaining grip drive and brake may use under `save_tires`.
pub(crate) const SAVE_LONG_USE: f64 = 0.80;
/// `save_tires` lifts off the throttle this long before each braking zone, s.
pub(crate) const SAVE_COAST_S: f64 = 0.6;

/// `defend` covers the inside while a rival's nose is within this distance of the car's tail,
/// m.
pub const DEFEND_BEHIND_M: f64 = 25.0;
/// ... and the next corner starts within this distance, m.
pub const DEFEND_CORNER_M: f64 = 200.0;
/// The most the defending lane moves off the racing line toward the inside, m.
pub const DEFEND_SHIFT_M: f64 = 2.5;

/// How a manner plans and races.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Manner {
    /// Planning grip, share of the car model's limit.
    pub grip: f64,
    /// Share of each wheel's remaining grip drive and brake may use.
    pub long_use: f64,
    /// Covers the inside against a car close behind.
    pub defend: bool,
    /// Lifts off the throttle this long before each braking zone, s (0 for never).
    pub coast_s: f64,
}

impl Manner {
    /// The manner of `command`. `balanced` returns the standard driver's own numbers.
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
