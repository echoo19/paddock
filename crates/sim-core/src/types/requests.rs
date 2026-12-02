//! Request and response types from `schemas/SIM_API.md`. They reject unknown fields, so a
//! misspelled option fails instead of silently taking its default.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{CarDriver, Design, RaceCar, RaceResult, Replay, Ruleset, Telemetry, Track};

pub const LAPS_RANGE: std::ops::RangeInclusive<u32> = 1..=50;
pub const RACE_CARS_RANGE: std::ops::RangeInclusive<usize> = 2..=12;
pub const DEFAULT_CAR_ID: &str = "car";
pub const DEFAULT_CAR_NAME: &str = "Car";
/// Simulated seconds.
pub const SCRIPTED_MAX_DURATION_S: f64 = 600.0;
/// m/s.
pub const SCRIPTED_MAX_INITIAL_SPEED_MS: f64 = 150.0;
pub const START_OFFSET_BACK_M: std::ops::RangeInclusive<f64> = 0.0..=5.0;
pub const START_OFFSET_LATERAL_M: std::ops::RangeInclusive<f64> = -1.0..=1.0;
pub const RACE_PENALTY_S: std::ops::RangeInclusive<f64> = 0.0..=600.0;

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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TheoreticalLapRequest {
    pub design: Design,
    pub ruleset: Ruleset,
    pub track: Track,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TheoreticalLapResponse {
    pub lap_time_s: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TimeTrialRequest {
    pub design: Design,
    pub ruleset: Ruleset,
    pub track: Track,
    #[serde(deserialize_with = "super::integral")]
    pub laps: u32,
    #[serde(deserialize_with = "super::integral")]
    pub seed: u32,
    #[serde(default = "default_true")]
    pub record_replay: bool,
    #[serde(default = "default_car_id")]
    pub car_id: String,
    /// See [`TimeTrialRequest::car_name`].
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub name: Option<String>,
}

impl TimeTrialRequest {
    /// Checks serde cannot express. Designs are validated separately.
    pub fn check(&self) -> Result<(), String> {
        check_laps(self.laps)
    }

    /// `name`, else `design.cosmetic.name`, else `"Car"`.
    pub fn car_name(&self) -> &str {
        self.name
            .as_deref()
            .or_else(|| self.design.cosmetic.as_ref()?.name.as_deref())
            .unwrap_or(DEFAULT_CAR_NAME)
    }
}

/// The full `run_time_trial` argument: a [`TimeTrialRequest`] plus the optional
/// `start_offset` and instinct `driver`, as one flat JSON object. The WASM export parses this.
#[derive(Debug, Clone, PartialEq)]
pub struct TimeTrialArgs {
    pub request: TimeTrialRequest,
    pub start_offset: Option<StartOffset>,
    /// The instinct drives instead of the standard driver.
    pub driver: Option<CarDriver>,
}

impl TimeTrialArgs {
    pub fn check(&self) -> Result<(), String> {
        self.request.check()?;
        if let Some(offset) = &self.start_offset {
            offset
                .check()
                .map_err(|err| format!("start_offset.{err}"))?;
        }
        if let Some(driver) = &self.driver {
            driver.check().map_err(|err| format!("driver.{err}"))?;
        }
        Ok(())
    }

    /// `None` when absent or both values are 0.
    pub fn effective_start_offset(&self) -> Option<&StartOffset> {
        self.start_offset.as_ref().filter(|o| !o.is_zero())
    }
}

impl From<TimeTrialRequest> for TimeTrialArgs {
    fn from(request: TimeTrialRequest) -> Self {
        TimeTrialArgs {
            request,
            start_offset: None,
            driver: None,
        }
    }
}

/// JSON form of [`TimeTrialArgs`]. Error messages name `TimeTrialRequest`, the contract's name.
#[derive(Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
struct TimeTrialRequestWire {
    design: Design,
    ruleset: Ruleset,
    track: Track,
    #[serde(deserialize_with = "super::integral")]
    laps: u32,
    #[serde(deserialize_with = "super::integral")]
    seed: u32,
    #[serde(default = "default_true")]
    record_replay: bool,
    #[serde(default = "default_car_id")]
    car_id: String,
    #[serde(default, deserialize_with = "super::non_null")]
    name: Option<String>,
    #[serde(default, deserialize_with = "super::non_null")]
    start_offset: Option<StartOffset>,
    #[serde(default, deserialize_with = "super::non_null")]
    driver: Option<CarDriver>,
}

#[derive(Serialize)]
struct TimeTrialArgsOut<'a> {
    design: &'a Design,
    ruleset: &'a Ruleset,
    track: &'a Track,
    laps: u32,
    seed: u32,
    record_replay: bool,
    car_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_offset: Option<&'a StartOffset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    driver: Option<&'a CarDriver>,
}

impl Serialize for TimeTrialArgs {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let r = &self.request;
        TimeTrialArgsOut {
            design: &r.design,
            ruleset: &r.ruleset,
            track: &r.track,
            laps: r.laps,
            seed: r.seed,
            record_replay: r.record_replay,
            car_id: &r.car_id,
            name: r.name.as_deref(),
            start_offset: self.start_offset.as_ref(),
            driver: self.driver.as_ref(),
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for TimeTrialArgs {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor;

        impl<'de> serde::de::Visitor<'de> for ObjectVisitor {
            type Value = TimeTrialRequestWire;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object (TimeTrialRequest)")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                map: A,
            ) -> Result<Self::Value, A::Error> {
                TimeTrialRequestWire::deserialize(serde::de::value::MapAccessDeserializer::new(map))
            }
        }

        let wire = deserializer.deserialize_map(ObjectVisitor)?;
        Ok(TimeTrialArgs {
            request: TimeTrialRequest {
                design: wire.design,
                ruleset: wire.ruleset,
                track: wire.track,
                laps: wire.laps,
                seed: wire.seed,
                record_replay: wire.record_replay,
                car_id: wire.car_id,
                name: wire.name,
            },
            start_offset: wire.start_offset,
            driver: wire.driver,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct StartOffset {
    /// Behind the start line along the centerline, m.
    #[serde(default)]
    pub back_m: f64,
    /// Along the track normal, positive to the right, m.
    #[serde(default)]
    pub lateral_m: f64,
}

impl StartOffset {
    /// The error starts with the offending field name.
    pub fn check(&self) -> Result<(), String> {
        for (name, value, range) in [
            ("back_m", self.back_m, START_OFFSET_BACK_M),
            ("lateral_m", self.lateral_m, START_OFFSET_LATERAL_M),
        ] {
            if !(value.is_finite() && range.contains(&value)) {
                return Err(format!(
                    "{name} must be between {} and {} m, got {value}",
                    range.start(),
                    range.end()
                ));
            }
        }
        Ok(())
    }

    /// Either sign of zero counts.
    pub fn is_zero(&self) -> bool {
        self.back_m == 0.0 && self.lateral_m == 0.0
    }
}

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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RaceRequest {
    /// Grid order, pole first.
    pub cars: Vec<RaceCar>,
    pub ruleset: Ruleset,
    pub track: Track,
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
    /// Checks serde cannot express. Designs are validated separately.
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
            if let Some(p) = car.penalty_s
                && !(p.is_finite() && RACE_PENALTY_S.contains(&p))
            {
                return Err(format!(
                    "cars[{index}].penalty_s must be between {} and {} s, got {p}",
                    RACE_PENALTY_S.start(),
                    RACE_PENALTY_S.end()
                ));
            }
        }
        Ok(())
    }
}

/// The full `run_race` argument: a [`RaceRequest`] plus each car's optional `driver` and the
/// optional `stop_at_s`. The WASM export parses this.
#[derive(Debug, Clone, PartialEq)]
pub struct RaceArgs {
    pub request: RaceRequest,
    /// `cars[i].driver`. Cars past the end have none.
    pub drivers: Vec<Option<CarDriver>>,
    /// Stop at the first step at or after this time and return a race status.
    pub stop_at_s: Option<f64>,
}

impl RaceArgs {
    pub fn driver(&self, i: usize) -> Option<&CarDriver> {
        self.drivers.get(i).and_then(Option::as_ref)
    }

    pub fn check(&self) -> Result<(), String> {
        self.request.check()?;
        if self.drivers.len() > self.request.cars.len() {
            return Err(format!(
                "{} driver blocks for {} cars",
                self.drivers.len(),
                self.request.cars.len()
            ));
        }
        let mut instinct: Option<usize> = None;
        for (i, driver) in self.drivers.iter().enumerate() {
            let Some(driver) = driver else { continue };
            if let Some(first) = instinct {
                return Err(format!(
                    "cars[{i}].driver: at most one car per race may have an instinct driver, and cars[{first}] already does"
                ));
            }
            instinct = Some(i);
            driver
                .check()
                .map_err(|err| format!("cars[{i}].driver.{err}"))?;
        }
        if let Some(t) = self.stop_at_s
            && !(t.is_finite() && t > 0.0)
        {
            return Err(format!(
                "stop_at_s must be a finite number above 0, got {t}"
            ));
        }
        Ok(())
    }

    pub fn instinct_car(&self) -> Option<usize> {
        self.drivers.iter().position(Option::is_some)
    }
}

impl From<RaceRequest> for RaceArgs {
    fn from(request: RaceRequest) -> Self {
        RaceArgs {
            request,
            drivers: Vec::new(),
            stop_at_s: None,
        }
    }
}

/// JSON form of [`RaceArgs`], named after the contract's types for the error messages.
mod race_wire {
    use serde::{Deserialize, Serialize};

    use super::super::{CarDriver, Design, Ruleset, Track};
    use super::default_true;

    #[derive(Serialize, Deserialize)]
    #[serde(remote = "Self")]
    #[serde(deny_unknown_fields)]
    pub(super) struct RaceRequest {
        pub(super) cars: Vec<RaceCar>,
        pub(super) ruleset: Ruleset,
        pub(super) track: Track,
        #[serde(deserialize_with = "super::super::integral")]
        pub(super) laps: u32,
        #[serde(deserialize_with = "super::super::integral")]
        pub(super) seed: u32,
        #[serde(default = "default_true")]
        pub(super) contact: bool,
        #[serde(default = "default_true")]
        pub(super) record_replay: bool,
        #[serde(
            default,
            deserialize_with = "super::super::non_null",
            skip_serializing_if = "Option::is_none"
        )]
        pub(super) stop_at_s: Option<f64>,
    }

    #[derive(Serialize, Deserialize)]
    #[serde(remote = "Self")]
    #[serde(deny_unknown_fields)]
    pub(super) struct RaceCar {
        pub(super) car_id: String,
        pub(super) name: String,
        pub(super) design: Design,
        #[serde(
            default,
            deserialize_with = "super::super::non_null",
            skip_serializing_if = "Option::is_none"
        )]
        pub(super) model: Option<String>,
        #[serde(
            default,
            deserialize_with = "super::super::non_null",
            skip_serializing_if = "Option::is_none"
        )]
        pub(super) harness: Option<String>,
        #[serde(
            default,
            deserialize_with = "super::super::non_null",
            skip_serializing_if = "Option::is_none"
        )]
        pub(super) penalty_s: Option<f64>,
        #[serde(
            default,
            deserialize_with = "super::super::non_null",
            skip_serializing_if = "Option::is_none"
        )]
        pub(super) driver: Option<CarDriver>,
    }

    json_object!(RaceRequest, RaceCar);
}

impl Serialize for RaceArgs {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let r = &self.request;
        race_wire::RaceRequest {
            cars: r
                .cars
                .iter()
                .enumerate()
                .map(|(i, c)| race_wire::RaceCar {
                    car_id: c.car_id.clone(),
                    name: c.name.clone(),
                    design: c.design.clone(),
                    model: c.model.clone(),
                    harness: c.harness.clone(),
                    penalty_s: c.penalty_s,
                    driver: self.driver(i).cloned(),
                })
                .collect(),
            ruleset: r.ruleset.clone(),
            track: r.track.clone(),
            laps: r.laps,
            seed: r.seed,
            contact: r.contact,
            record_replay: r.record_replay,
            stop_at_s: self.stop_at_s,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for RaceArgs {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = race_wire::RaceRequest::deserialize(deserializer)?;
        let mut drivers = Vec::with_capacity(wire.cars.len());
        let mut cars = Vec::with_capacity(wire.cars.len());
        for c in wire.cars {
            drivers.push(c.driver);
            cars.push(RaceCar {
                car_id: c.car_id,
                name: c.name,
                design: c.design,
                model: c.model,
                harness: c.harness,
                penalty_s: c.penalty_s,
            });
        }
        if drivers.iter().all(Option::is_none) {
            drivers.clear();
        }
        Ok(RaceArgs {
            request: RaceRequest {
                cars,
                ruleset: wire.ruleset,
                track: wire.track,
                laps: wire.laps,
                seed: wire.seed,
                contact: wire.contact,
                record_replay: wire.record_replay,
            },
            drivers,
            stop_at_s: wire.stop_at_s,
        })
    }
}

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

/// One car, no driver, inputs played from a script. For tests, never exposed to agents.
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
    pub duration_s: f64,
    #[serde(default)]
    pub initial_speed_ms: f64,
    /// Sorted by `t_s`. Each holds until the next; before the first, all inputs are 0.
    pub inputs: Vec<ScriptedInput>,
    #[serde(default = "default_true")]
    pub record_replay: bool,
}

impl ScriptedRequest {
    /// Checks serde cannot express. Designs are validated separately.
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedInput {
    pub t_s: f64,
    pub throttle: f64,
    pub brake: f64,
    /// Fraction of full lock, positive steers right (clockwise).
    pub steer: f64,
}

impl ScriptedInput {
    /// The error starts with the offending field name.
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ScriptedResponse {
    pub replay_hash: String,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub replay: Option<Replay>,
    pub final_state: ScriptedFinalState,
    pub max_speed_ms: f64,
    pub distance_m: f64,
}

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
    StartOffset,
    TimeTrialResponse,
    RaceRequest,
    RaceResponse,
    ScriptedRequest,
    ScriptedInput,
    ScriptedResponse,
    ScriptedFinalState,
);
