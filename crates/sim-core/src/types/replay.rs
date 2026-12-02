//! `schemas/replay.schema.json`

use serde::de::{self, Deserializer};
use serde::ser::{SerializeSeq, Serializer};
use serde::{Deserialize, Serialize};

use super::{Design, TrackGeometry};

/// Car state sampled every `dt_s` seconds as integers:
/// `frames[car][frame * channels.len() + channel]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Replay {
    pub format: ReplayFormat,
    pub kind: ReplayKind,
    pub sim_version: String,
    pub ruleset: String,
    pub seed: u32,
    pub laps: u32,
    pub track: TrackGeometry,
    pub dt_s: f64,
    pub frame_count: u32,
    pub channels: ReplayChannels,
    /// Grid order; the index is the car index in `frames` and `events`.
    pub cars: Vec<ReplayCar>,
    /// Length `frame_count * 12` per car. Signed: `lap` is -1 before a grid car reaches the line.
    pub frames: Vec<Vec<i32>>,
    pub events: Vec<ReplayEvent>,
    /// The instinct car's network trace, if any. Part of the hash input.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub instinct: Option<super::ReplayInstinct>,
    /// SHA-256 hex over the simulation inputs and all frame data.
    pub hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub enum ReplayFormat {
    #[default]
    #[serde(rename = "gt3-replay-1")]
    Gt3Replay1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum ReplayKind {
    TimeTrial,
    Race,
}

pub const REPLAY_CHANNELS: [&str; 12] = [
    "x_cm",
    "y_cm",
    "heading_mrad",
    "speed_cms",
    "steer_mrad",
    "throttle_pct",
    "brake_pct",
    "gear",
    "lap",
    "s_cm",
    "wear_permille",
    "flags",
];

pub const REPLAY_CHANNEL_COUNT: usize = REPLAY_CHANNELS.len();

/// `flags` channel bits. Bits 0-5 and 8-11 are set if the condition held at any step since
/// the previous frame.
pub mod replay_flags {
    pub const LOCKUP: i32 = 1 << 0;
    pub const WHEELSPIN: i32 = 1 << 1;
    pub const OFF_TRACK: i32 = 1 << 2;
    pub const CONTACT: i32 = 1 << 3;
    pub const IN_SLIPSTREAM: i32 = 1 << 4;
    pub const SLIDING: i32 = 1 << 5;
    pub const FINISHED: i32 = 1 << 6;
    pub const RETIRED: i32 = 1 << 7;
    pub const TIRE_MARK_FL: i32 = 1 << 8;
    pub const TIRE_MARK_FR: i32 = 1 << 9;
    pub const TIRE_MARK_RL: i32 = 1 << 10;
    pub const TIRE_MARK_RR: i32 = 1 << 11;
}

/// Deserializes only from exactly [`REPLAY_CHANNELS`], in order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct ReplayChannels;

impl ReplayChannels {
    pub fn names(&self) -> &'static [&'static str; REPLAY_CHANNEL_COUNT] {
        &REPLAY_CHANNELS
    }
}

impl Serialize for ReplayChannels {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut seq = serializer.serialize_seq(Some(REPLAY_CHANNEL_COUNT))?;
        for name in REPLAY_CHANNELS {
            seq.serialize_element(name)?;
        }
        seq.end()
    }
}

impl<'de> Deserialize<'de> for ReplayChannels {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let names = Vec::<String>::deserialize(deserializer)?;
        if names.iter().map(String::as_str).eq(REPLAY_CHANNELS) {
            Ok(ReplayChannels)
        } else {
            Err(de::Error::custom(format_args!(
                "replay channels must be exactly {REPLAY_CHANNELS:?}, got {names:?}"
            )))
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceCar {
    /// Unique within a race.
    pub car_id: String,
    pub name: String,
    pub design: Design,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub model: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub harness: Option<String>,
    /// Steward penalty, s, 0..=600. Counted like track-limits time; never changes the driving.
    /// A replay carries it only as a `penalty` event.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub penalty_s: Option<f64>,
}

impl RaceCar {
    /// `None` when absent or 0 (either sign).
    pub fn steward_penalty_s(&self) -> Option<f64> {
        self.penalty_s.filter(|p| *p != 0.0)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayCar {
    pub car_id: String,
    pub name: String,
    pub design: Design,
    /// Race replays only.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub body: Option<ReplayBody>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub model: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub harness: Option<String>,
}

impl ReplayCar {
    pub fn from_request(car: &RaceCar) -> Self {
        ReplayCar {
            car_id: car.car_id.clone(),
            name: car.name.clone(),
            design: car.design.clone(),
            body: None,
            model: car.model.clone(),
            harness: car.harness.clone(),
        }
    }
}

/// Contact rectangle from the center of gravity, m.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayBody {
    pub front_m: f64,
    pub rear_m: f64,
    pub width_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayEvent {
    pub t_s: f64,
    #[serde(rename = "type")]
    pub kind: ReplayEventType,
    /// The race-wide start event uses car 0.
    pub car: u32,
    /// For overtake, the car that was passed.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub other_car: Option<u32>,
    /// 1-based. The lap just completed, or for sector the lap in progress.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub lap: Option<u32>,
    /// 1-3.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub sector: Option<u8>,
    /// Lap or sector time; total time for finish.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub time_s: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub x: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub y: Option<f64>,
    /// 0-1.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub intensity: Option<f64>,
    /// Absent means track limits. Set only on the steward penalty event at time 0.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub source: Option<PenaltySource>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum PenaltySource {
    TrackLimits,
    Stewards,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum ReplayEventType {
    Start,
    Lap,
    Sector,
    FastestLap,
    Overtake,
    Contact,
    OffTrack,
    Spin,
    Penalty,
    Finish,
    Retire,
}

impl ReplayEventType {
    /// Mirrors the `allOf`/`if`/`then` rules in `replay.schema.json`.
    pub fn required_payload(self) -> &'static [&'static str] {
        match self {
            ReplayEventType::Lap
            | ReplayEventType::FastestLap
            | ReplayEventType::Penalty
            | ReplayEventType::Finish => &["lap", "time_s"],
            ReplayEventType::Sector => &["lap", "sector", "time_s"],
            ReplayEventType::Overtake => &["other_car"],
            ReplayEventType::Contact => &["other_car", "x", "y", "intensity"],
            ReplayEventType::OffTrack | ReplayEventType::Spin => &["x", "y"],
            ReplayEventType::Start | ReplayEventType::Retire => &[],
        }
    }
}

impl ReplayEvent {
    pub fn missing_payload(&self) -> Vec<&'static str> {
        self.kind
            .required_payload()
            .iter()
            .copied()
            .filter(|field| match *field {
                "other_car" => self.other_car.is_none(),
                "lap" => self.lap.is_none(),
                "sector" => self.sector.is_none(),
                "time_s" => self.time_s.is_none(),
                "x" => self.x.is_none(),
                "y" => self.y.is_none(),
                "intensity" => self.intensity.is_none(),
                _ => false,
            })
            .collect()
    }
}

json_object!(Replay, RaceCar, ReplayCar, ReplayBody, ReplayEvent);
json_string_enum!(ReplayFormat, ReplayKind, ReplayEventType, PenaltySource);
