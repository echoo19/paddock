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
/// Longest scripted run, in simulated seconds. `duration_s` must be in `(0, MAX]`.
pub const SCRIPTED_MAX_DURATION_S: f64 = 600.0;
/// Fastest allowed scripted starting speed, m/s. `initial_speed_ms` must be in `[0, MAX]`.
pub const SCRIPTED_MAX_INITIAL_SPEED_MS: f64 = 150.0;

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
    #[serde(deserialize_with = "super::integral")]
    pub laps: u32,
    #[serde(deserialize_with = "super::integral")]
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
    #[serde(deserialize_with = "super::integral")]
    pub laps: u32,
    #[serde(deserialize_with = "super::integral")]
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

/// Argument of `run_scripted`: one car, no driver, inputs played from a script. A test and
/// debugging export, never exposed to agents.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedRequest {
    pub design: Design,
    pub ruleset: Ruleset,
    /// The car starts on the start line, on the centerline, facing along it.
    pub track: Track,
    #[serde(deserialize_with = "super::integral")]
    pub seed: u32,
    /// `0 < duration_s <= 600`
    pub duration_s: f64,
    #[serde(default)]
    pub initial_speed_ms: f64,
    /// Sorted by `t_s`; each input holds until the next one. Before the first, all inputs are 0.
    pub inputs: Vec<ScriptedInput>,
    #[serde(default = "default_true")]
    pub record_replay: bool,
}

impl ScriptedRequest {
    /// Request-level checks from SIM_API.md: `0 < duration_s <= 600`, inputs sorted by `t_s`,
    /// throttle and brake in `0..=1`, steer in `-1..=1`, every number finite, and
    /// `0 <= initial_speed_ms <= 150`. Designs are validated separately.
    pub fn check(&self) -> Result<(), String> {
        let d = self.duration_s;
        if !(d.is_finite() && d > 0.0 && d <= SCRIPTED_MAX_DURATION_S) {
            return Err(format!(
                "duration_s must be greater than 0 and at most {SCRIPTED_MAX_DURATION_S}, got {d}"
            ));
        }
        let v = self.initial_speed_ms;
        if !(v.is_finite() && (0.0..=SCRIPTED_MAX_INITIAL_SPEED_MS).contains(&v)) {
            return Err(format!(
                "initial_speed_ms must be between 0 and {SCRIPTED_MAX_INITIAL_SPEED_MS} m/s, got {v}"
            ));
        }
        let mut previous_t: Option<f64> = None;
        for (index, input) in self.inputs.iter().enumerate() {
            input
                .check()
                .map_err(|err| format!("inputs[{index}].{err}"))?;
            if let Some(previous) = previous_t
                && input.t_s < previous
            {
                return Err(format!(
                    "inputs must be sorted by t_s: inputs[{index}].t_s {} is before {previous}",
                    input.t_s
                ));
            }
            previous_t = Some(input.t_s);
        }
        Ok(())
    }
}

/// One step of a scripted run's input. Holds until the next input.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedInput {
    pub t_s: f64,
    /// 0..=1
    pub throttle: f64,
    /// 0..=1
    pub brake: f64,
    /// -1..=1, fraction of full lock, positive steers right (clockwise).
    pub steer: f64,
}

impl ScriptedInput {
    /// Checks finiteness and ranges. The error starts with the offending field name.
    pub fn check(&self) -> Result<(), String> {
        if !self.t_s.is_finite() {
            return Err(format!("t_s must be finite, got {}", self.t_s));
        }
        for (name, value, min) in [
            ("throttle", self.throttle, 0.0),
            ("brake", self.brake, 0.0),
            ("steer", self.steer, -1.0),
        ] {
            if !(value.is_finite() && (min..=1.0).contains(&value)) {
                return Err(format!("{name} must be between {min} and 1, got {value}"));
            }
        }
        Ok(())
    }
}

/// Value returned by `run_scripted`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedResponse {
    pub replay_hash: String,
    /// Kind `time_trial`, with `laps: 1`.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub replay: Option<Replay>,
    pub final_state: ScriptedFinalState,
    pub max_speed_ms: f64,
    /// Path length driven.
    pub distance_m: f64,
}

/// Car state at the end of a scripted run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedFinalState {
    pub t_s: f64,
    pub x: f64,
    pub y: f64,
    pub heading_rad: f64,
    pub speed_ms: f64,
    pub yaw_rate_rads: f64,
}

json_object!(
    TheoreticalLapRequest,
    TheoreticalLapResponse,
    TimeTrialRequest,
    TimeTrialResponse,
    RaceRequest,
    RaceResponse,
    ScriptedRequest,
    ScriptedInput,
    ScriptedResponse,
    ScriptedFinalState,
);
