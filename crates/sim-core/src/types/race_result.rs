//! `schemas/race-result.schema.json`

use serde::{Deserialize, Serialize};

use super::{Incident, RunStatus};

/// Carries everything needed to re-run the race.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceResult {
    pub sim_version: String,
    pub ruleset: String,
    pub track_id: String,
    pub seed: u32,
    pub laps: u32,
    /// False means ghost cars.
    pub contact: bool,
    /// Pole first.
    pub grid: Vec<String>,
    pub classification: Vec<Classification>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub fastest_lap: Option<FastestLap>,
    pub incidents: Vec<Incident>,
    pub replay_hash: String,
    /// SHA-256 hex over the inputs and the classification.
    pub result_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Classification {
    pub position: u32,
    pub car_id: String,
    pub status: RunStatus,
    pub grid_position: u32,
    pub laps_completed: u32,
    /// Race time, or the time of the last completed lap for a non-finisher, plus `penalty_s`.
    pub total_time_s: f64,
    /// Track-limits penalty, already in `total_time_s`.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub penalty_s: Option<f64>,
    /// Absent for the winner and for cars not on the lead lap.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub gap_s: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub best_lap_s: Option<f64>,
    pub top_speed_kph: f64,
    pub incident_count: u32,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub overtakes: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct FastestLap {
    pub car_id: String,
    pub lap: u32,
    pub time_s: f64,
}

json_object!(RaceResult, Classification, FastestLap);
