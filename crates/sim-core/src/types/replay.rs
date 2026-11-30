//! `schemas/replay.schema.json`

use serde::de::{self, Deserializer};
use serde::ser::{SerializeSeq, Serializer};
use serde::{Deserialize, Serialize};

use super::{Design, TrackGeometry};

/// A compact recording of a time trial or race. Car state is sampled every `dt_s` seconds and
/// stored as integers: `frames[car][frame * channels.len() + channel]`.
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
    /// Seconds between frames.
    pub dt_s: f64,
    pub frame_count: u32,
    pub channels: ReplayChannels,
    /// Cars in grid order. The index is the car index used by `frames` and `events`.
    pub cars: Vec<ReplayCar>,
    /// One flat integer array per car, length `frame_count * 12`. Signed: the `lap` channel is
    /// -1 for a grid car that has not reached the start line yet.
    pub frames: Vec<Vec<i32>>,
    /// In time order.
    pub events: Vec<ReplayEvent>,
    /// The instinct car's network trace, in a race replay with an instinct-driven car. Part of
    /// the hash input.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub instinct: Option<super::ReplayInstinct>,
    /// SHA-256, lowercase hex, over the simulation inputs and all frame data.
    pub hash: String,
}

/// The replay format constant, `gt3-replay-1`.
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

/// Channel order of every frame in format `gt3-replay-1`.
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

/// Number of integer channels per frame.
pub const REPLAY_CHANNEL_COUNT: usize = REPLAY_CHANNELS.len();

/// Bits of the `flags` channel. Bits 0-5 and 8-11 are set if the condition held at any
/// simulation step since the previous frame.
pub mod replay_flags {
    pub const LOCKUP: i32 = 1 << 0;
    pub const WHEELSPIN: i32 = 1 << 1;
    pub const OFF_TRACK: i32 = 1 << 2;
    pub const CONTACT: i32 = 1 << 3;
    pub const IN_SLIPSTREAM: i32 = 1 << 4;
    pub const SLIDING: i32 = 1 << 5;
    pub const FINISHED: i32 = 1 << 6;
    pub const RETIRED: i32 = 1 << 7;
    /// The front-left tire is leaving a mark.
    pub const TIRE_MARK_FL: i32 = 1 << 8;
    /// The front-right tire is leaving a mark.
    pub const TIRE_MARK_FR: i32 = 1 << 9;
    /// The rear-left tire is leaving a mark.
    pub const TIRE_MARK_RL: i32 = 1 << 10;
    /// The rear-right tire is leaving a mark.
    pub const TIRE_MARK_RR: i32 = 1 << 11;
}

/// The fixed `channels` array. Serializes as [`REPLAY_CHANNELS`] and only deserializes from
/// exactly that array, in that order.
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

/// A car in a race request or a replay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceCar {
    /// Entry id, or any label for test runs. Unique within a race.
    pub car_id: String,
    pub name: String,
    pub design: Design,
    /// Copied into the replay for badges.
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
    /// A steward penalty the car starts the race with, s: 0..=600, absent means 0. Counted in
    /// the car's penalties exactly like track-limits time; it never changes how the car drives.
    /// Race requests only: a replay does not carry it on the car, only as a `penalty` event.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub penalty_s: Option<f64>,
}

impl RaceCar {
    /// The steward penalty when it adds time: `None` when absent or 0 (either sign).
    pub fn steward_penalty_s(&self) -> Option<f64> {
        self.penalty_s.filter(|p| *p != 0.0)
    }
}

/// A car in a replay: the request car, plus its contact body in race replays.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayCar {
    pub car_id: String,
    pub name: String,
    pub design: Design,
    /// The rectangle the simulator uses for contact, measured from the center of gravity.
    /// Present in race replays, absent in time-trial and scripted replays.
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
    /// The replay entry of a request car, with no body.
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

/// A car's contact rectangle, from its center of gravity, m.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayBody {
    /// Center of gravity to the nose.
    pub front_m: f64,
    /// Center of gravity to the tail.
    pub rear_m: f64,
    pub width_m: f64,
}

/// A discrete moment for the broadcast overlay and effects.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReplayEvent {
    pub t_s: f64,
    #[serde(rename = "type")]
    pub kind: ReplayEventType,
    /// Car index. The single race-wide start event uses car 0.
    pub car: u32,
    /// Second car index. For overtake, the car that was passed.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub other_car: Option<u32>,
    /// 1-based lap number. The lap just completed for lap, fastest_lap, and finish. The lap in
    /// progress for sector.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub lap: Option<u32>,
    /// 1-3, for sector events.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub sector: Option<u8>,
    /// Lap or sector time for lap, sector, fastest_lap. Total time for finish.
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
    /// 0-1 strength for contact effects.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub intensity: Option<f64>,
    /// For penalty events: who gave it. Absent means track limits; the simulator sets it only
    /// on the steward penalty event at time 0.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub source: Option<PenaltySource>,
}

/// Who gave a penalty, `ReplayEvent.source`.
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
    /// Optional fields this event type must carry, mirroring the `allOf`/`if`/`then` rules in
    /// `replay.schema.json`.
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
    /// Names of the payload fields this event's type requires but that are absent.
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
