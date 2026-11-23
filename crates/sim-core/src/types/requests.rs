//! Request and response types from `schemas/SIM_API.md`.
//!
//! These have no JSON Schema of their own. They reject unknown fields like the schema types do,
//! so a misspelled option (`record_reply`) fails loudly instead of silently taking the default.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{Design, RaceCar, RaceResult, Replay, Ruleset, Telemetry, Track};

/// Allowed lap counts for time trials and races.
pub const LAPS_RANGE: std::ops::RangeInclusive<u32> = 1..=50;
/// Allowed grid sizes for races.
pub const RACE_CARS_RANGE: std::ops::RangeInclusive<usize> = 2..=12;
/// `car_id` used by a time trial when the request does not set one.
pub const DEFAULT_CAR_ID: &str = "car";
/// Car name used by a time trial when neither the request nor the design names the car.
pub const DEFAULT_CAR_NAME: &str = "Car";

fn default_true() -> bool {
    true
}

fn default_car_id() -> String {
    DEFAULT_CAR_ID.to_owned()
}

fn check_laps(laps: u32) -> Result<(), String> {
    if LAPS_RANGE.contains(&laps) {
        Ok(())
    } else {
        Err(format!(
            "laps must be between {} and {}, got {laps}",
            LAPS_RANGE.start(),
            LAPS_RANGE.end()
        ))
    }
}

/// Argument of `theoretical_lap`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TheoreticalLapRequest {
    pub design: Design,
    pub ruleset: Ruleset,
    pub track: Track,
}

/// Value returned by `theoretical_lap`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TheoreticalLapResponse {
    pub lap_time_s: f64,
}

/// Argument of `run_time_trial`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TimeTrialRequest {
    pub design: Design,
    pub ruleset: Ruleset,
    pub track: Track,
    /// 1..=50
    pub laps: u32,
    pub seed: u32,
    #[serde(default = "default_true")]
    pub record_replay: bool,
    #[serde(default = "default_car_id")]
    pub car_id: String,
    /// Defaults to `design.cosmetic.name`, then `"Car"`. See [`TimeTrialRequest::car_name`].
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub name: Option<String>,
}

impl TimeTrialRequest {
    /// Request-level checks that serde cannot express. Designs are validated separately.
    pub fn check(&self) -> Result<(), String> {
        check_laps(self.laps)
    }

    /// The car name after applying the defaults from SIM_API.md.
    pub fn car_name(&self) -> &str {
        self.name
            .as_deref()
            .or_else(|| self.design.cosmetic.as_ref()?.name.as_deref())
            .unwrap_or(DEFAULT_CAR_NAME)
    }
}

/// Value returned by `run_time_trial`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TimeTrialResponse {
    pub telemetry: Telemetry,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub replay: Option<Replay>,
}

/// Argument of `run_race`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceRequest {
    /// 2..=12, in grid order, pole first.
    pub cars: Vec<RaceCar>,
    pub ruleset: Ruleset,
    pub track: Track,
    /// 1..=50
    pub laps: u32,
    pub seed: u32,
    /// False means ghost cars.
    #[serde(default = "default_true")]
    pub contact: bool,
    #[serde(default = "default_true")]
    pub record_replay: bool,
}

impl RaceRequest {
    /// Request-level checks that serde cannot express: lap count, grid size, unique car ids.
    /// Designs are validated separately.
    pub fn check(&self) -> Result<(), String> {
        check_laps(self.laps)?;
        if !RACE_CARS_RANGE.contains(&self.cars.len()) {
            return Err(format!(
                "cars must have between {} and {} entries, got {}",
                RACE_CARS_RANGE.start(),
                RACE_CARS_RANGE.end(),
                self.cars.len()
            ));
        }
        let mut seen = BTreeSet::new();
        for (index, car) in self.cars.iter().enumerate() {
            if !seen.insert(car.car_id.as_str()) {
                return Err(format!(
                    "cars[{index}].car_id {:?} is not unique within the race",
                    car.car_id
                ));
            }
        }
        Ok(())
    }
}

/// Value returned by `run_race`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceResponse {
    pub result: RaceResult,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub replay: Option<Replay>,
}

json_object!(
    TheoreticalLapRequest,
    TheoreticalLapResponse,
    TimeTrialRequest,
    TimeTrialResponse,
    RaceRequest,
    RaceResponse,
);
