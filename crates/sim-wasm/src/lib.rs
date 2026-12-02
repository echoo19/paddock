//! WASM exports (`schemas/SIM_API.md`). Each takes JSON strings and returns a JSON envelope.
//! The logic is in the native-testable `*_json` functions. Nothing here may panic: in WASM a
//! panic is a trap that throws in JS.

#![cfg_attr(
    not(test),
    deny(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )
)]

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_json::error::Category;
use sim_core::driver::instinct::{Net, seat};
use sim_core::{
    Envelope, RaceArgs, Ruleset, SIM_VERSION, ScriptedRequest, SimError, TheoreticalLapRequest,
    TimeTrialArgs, Track, api, internal_error_json,
};
use wasm_bindgen::prelude::wasm_bindgen;

pub fn sim_version_string() -> String {
    SIM_VERSION.to_owned()
}

/// The design may be any JSON value.
pub fn validate_design_json(design_json: &str, ruleset_json: &str) -> String {
    respond(|| {
        let design: Value = parse("design_json", design_json)?;
        let ruleset: Ruleset = parse("ruleset_json", ruleset_json)?;
        api::validate_design(&design, &ruleset)
    })
}

pub fn track_geometry_json(track_json: &str) -> String {
    respond(|| {
        let track: Track = parse("track_json", track_json)?;
        api::track_geometry(&track)
    })
}

/// JS numbers arrive as `f64`; anything not an integer in `0..=4294967295` is rejected rather
/// than wrapped into a `u32`.
pub fn generate_track_json(seed: f64) -> String {
    respond(|| api::generate_track(seed_from_f64(seed)?))
}

pub fn theoretical_lap_json(request_json: &str) -> String {
    respond(|| {
        let request: TheoreticalLapRequest = parse("request_json", request_json)?;
        api::theoretical_lap(&request)
    })
}

/// A `driver.network` is the network the instinct drives with.
pub fn run_time_trial_json(request_json: &str) -> String {
    respond(|| match given_network(request_json, Request::TimeTrial)? {
        None => {
            let args: TimeTrialArgs = parse("request_json", request_json)?;
            api::run_time_trial_args(&args)
        }
        Some((request, net)) => {
            let args: TimeTrialArgs = parse_value("request_json", request)?;
            seat::run_time_trial(&args, Some(net))
        }
    })
}

/// The value is `{ result, replay? }`, or `{ status }` with `stop_at_s`. A `driver.network` is
/// the network the instinct car drives with.
pub fn run_race_json(request_json: &str) -> String {
    respond(|| match given_network(request_json, Request::Race)? {
        None => {
            let args: RaceArgs = parse("request_json", request_json)?;
            api::run_race_args(&args)
        }
        Some((request, net)) => {
            let args: RaceArgs = parse_value("request_json", request)?;
            seat::run_race(&args, Some(net))
        }
    })
}

#[derive(Clone, Copy)]
enum Request {
    /// `driver.network`.
    TimeTrial,
    /// `cars[i].driver.network`.
    Race,
}

/// The request with the network removed, and the network. `None` when there is none or the
/// request is not JSON (the usual parse reports that). The network is not part of the hashed
/// request.
fn given_network(json: &str, kind: Request) -> Result<Option<(Value, Arc<Net>)>, SimError> {
    let Ok(mut value) = serde_json::from_str::<Value>(json) else {
        return Ok(None);
    };
    let mut found: Vec<(String, Value)> = Vec::new();
    let mut take = |driver: Option<&mut Value>, at: String| {
        if let Some(network) = driver
            .and_then(Value::as_object_mut)
            .and_then(|d| d.remove("network"))
        {
            found.push((at, network));
        }
    };
    match kind {
        Request::TimeTrial => take(value.get_mut("driver"), "driver.network".to_string()),
        Request::Race => {
            if let Some(cars) = value.get_mut("cars").and_then(Value::as_array_mut) {
                for (i, car) in cars.iter_mut().enumerate() {
                    take(car.get_mut("driver"), format!("cars[{i}].driver.network"));
                }
            }
        }
    }
    let mut found = found.into_iter();
    let Some((at, network)) = found.next() else {
        return Ok(None);
    };
    if let Some((second, _)) = found.next() {
        return Err(SimError::invalid_request(format!(
            "request_json at {second}: only the instinct car has a driver block, so at most one network is given"
        )));
    }
    let text = network.as_str().ok_or_else(|| {
        SimError::invalid_request(format!(
            "request_json at {at}: a network is a weights file given as a string"
        ))
    })?;
    let net = Net::parse_given(text)
        .map_err(|e| SimError::invalid_request(format!("request_json at {at}: {e}")))?;
    Ok(Some((value, Arc::new(net))))
}

pub fn run_scripted_json(request_json: &str) -> String {
    respond(|| {
        let request: ScriptedRequest = parse("request_json", request_json)?;
        api::run_scripted(&request)
    })
}

#[wasm_bindgen]
pub fn sim_version() -> String {
    sim_version_string()
}

#[wasm_bindgen]
pub fn validate_design(design_json: &str, ruleset_json: &str) -> String {
    validate_design_json(design_json, ruleset_json)
}

#[wasm_bindgen]
pub fn track_geometry(track_json: &str) -> String {
    track_geometry_json(track_json)
}

#[wasm_bindgen]
pub fn generate_track(seed: f64) -> String {
    generate_track_json(seed)
}

#[wasm_bindgen]
pub fn theoretical_lap(request_json: &str) -> String {
    theoretical_lap_json(request_json)
}

#[wasm_bindgen]
pub fn run_time_trial(request_json: &str) -> String {
    run_time_trial_json(request_json)
}

#[wasm_bindgen]
pub fn run_race(request_json: &str) -> String {
    run_race_json(request_json)
}

#[wasm_bindgen]
pub fn run_scripted(request_json: &str) -> String {
    run_scripted_json(request_json)
}

/// A panic becomes an `internal` error where unwinding exists (native). In WASM it aborts.
fn respond<T: Serialize>(call: impl FnOnce() -> Result<T, SimError>) -> String {
    match catch_unwind(AssertUnwindSafe(call)) {
        Ok(result) => Envelope::from(result).to_json(),
        Err(_) => internal_error_json("the simulator panicked"),
    }
}

/// Errors name the argument, the path of the bad field, and serde's reason.
fn parse<T: DeserializeOwned>(name: &str, json: &str) -> Result<T, SimError> {
    let mut deserializer = serde_json::Deserializer::from_str(json);
    let value = serde_path_to_error::deserialize(&mut deserializer)
        .map_err(|err| describe_parse_error(name, err))?;
    deserializer
        .end()
        .map_err(|err| SimError::invalid_request(format!("{name} is not valid JSON: {err}")))?;
    Ok(value)
}

fn parse_value<T: DeserializeOwned>(name: &str, value: Value) -> Result<T, SimError> {
    serde_path_to_error::deserialize(value).map_err(|err| describe_parse_error(name, err))
}

fn describe_parse_error(
    name: &str,
    err: serde_path_to_error::Error<serde_json::Error>,
) -> SimError {
    let path = err.path().to_string();
    let inner = err.into_inner();
    let message = match inner.classify() {
        Category::Syntax | Category::Eof | Category::Io => {
            format!("{name} is not valid JSON: {inner}")
        }
        Category::Data if path == "." => format!("{name}: {inner}"),
        Category::Data => format!("{name} at {path}: {inner}"),
    };
    SimError::invalid_request(message)
}

fn seed_from_f64(seed: f64) -> Result<u32, SimError> {
    let max = f64::from(u32::MAX);
    if seed.is_finite() && seed.fract() == 0.0 && (0.0..=max).contains(&seed) {
        Ok(seed as u32)
    } else {
        Err(SimError::invalid_request(format!(
            "seed must be an integer from 0 to 4294967295, got {seed}"
        )))
    }
}
