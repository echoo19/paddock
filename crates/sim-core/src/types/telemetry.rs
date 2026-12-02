//! `schemas/telemetry.schema.json`

use serde::{Deserialize, Serialize};

use super::RunStatus;

/// Tire wear is a 0-1 fraction.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Telemetry {
    pub sim_version: String,
    pub ruleset: String,
    pub track_id: String,
    pub seed: u32,
    pub laps_requested: u32,
    pub laps_completed: u32,
    pub status: RunStatus,
    /// Standing start to the end of the last completed lap, plus `penalty_s`. Scores use this.
    pub total_time_s: f64,
    /// Track-limits penalty, already in `total_time_s`.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub penalty_s: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub best_lap_s: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub theoretical_lap_s: Option<f64>,
    pub laps: Vec<LapTelemetry>,
    pub top_speed_kph: f64,
    pub peak: PeakG,
    pub tire_wear: PerWheel,
    /// From the best lap.
    pub corners: Vec<CornerTelemetry>,
    /// Filled in by the server.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub reference: Option<ReferenceLap>,
    pub incidents: Vec<Incident>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub trace: Option<Trace>,
    pub replay_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct LapTelemetry {
    /// 1-based. Lap 1 starts standing.
    pub lap: u32,
    /// Without penalties.
    pub time_s: f64,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub penalty_s: Option<f64>,
    pub sectors_s: [f64; 3],
    pub top_speed_kph: f64,
    pub min_speed_kph: f64,
    pub tire_wear_end: PerWheel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct PeakG {
    pub lateral_g: f64,
    pub braking_g: f64,
    pub accel_g: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct PerWheel {
    pub fl: f64,
    pub fr: f64,
    pub rl: f64,
    pub rr: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct CornerTelemetry {
    pub corner_id: u32,
    pub entry_speed_kph: f64,
    pub min_speed_kph: f64,
    pub exit_speed_kph: f64,
    pub time_s: f64,
    /// Filled in by the server. Negative is faster than the reference.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub time_lost_s: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ReferenceLap {
    pub label: String,
    pub best_lap_s: f64,
}

/// `telemetry.schema.json#/$defs/incident`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Incident {
    pub t_s: f64,
    pub lap: u32,
    pub s_m: f64,
    #[serde(rename = "type")]
    pub kind: IncidentType,
    /// Present in race results.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub car_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub other_car_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum IncidentType {
    OffTrack,
    TrackLimits,
    Spin,
    Lockup,
    Wheelspin,
    Contact,
    Stall,
}

/// Channels from the best lap, sampled every `ds_m` along the centerline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Trace {
    pub lap: u32,
    pub ds_m: f64,
    pub speed_kph: Vec<f64>,
    pub throttle_pct: Vec<f64>,
    pub brake_pct: Vec<f64>,
    pub gear: Vec<i32>,
    pub lateral_g: Vec<f64>,
    pub longitudinal_g: Vec<f64>,
}

json_object!(
    Telemetry,
    LapTelemetry,
    PeakG,
    PerWheel,
    CornerTelemetry,
    ReferenceLap,
    Incident,
    Trace,
);
json_string_enum!(IncidentType);
