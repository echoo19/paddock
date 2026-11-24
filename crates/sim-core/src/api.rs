//! Typed simulator API, one function per WASM export in `schemas/SIM_API.md`.
//!
//! `sim-wasm` parses JSON into these argument types, calls these functions, and wraps the
//! result in an [`Envelope`](crate::Envelope). Exports that a later phase owns (the driver,
//! the track generator, races) check their request and report `not_implemented`.

use serde_json::Value;

use crate::{
    RaceRequest, RaceResponse, Ruleset, ScriptedRequest, ScriptedResponse, SimError,
    TheoreticalLapRequest, TheoreticalLapResponse, TimeTrialRequest, TimeTrialResponse, Track,
    TrackGeometry, ValidationResult,
};

/// Checks a design against a ruleset. Any JSON value is accepted as the design: structural
/// problems are reported inside the [`ValidationResult`], not as an error.
pub fn validate_design(design: &Value, ruleset: &Ruleset) -> Result<ValidationResult, SimError> {
    crate::validate::validate_design(design, ruleset)
}

/// Derives the geometry of a track.
pub fn track_geometry(track: &Track) -> Result<TrackGeometry, SimError> {
    crate::track::TrackModel::new(track).map(|model| model.geometry().clone())
}

/// Generates a track with `kind: "generated"` from a seed.
pub fn generate_track(_seed: u32) -> Result<Track, SimError> {
    Err(SimError::not_implemented("generate_track"))
}

/// Lap time of the driver's grip-limited speed profile for a design on a track.
pub fn theoretical_lap(
    _request: &TheoreticalLapRequest,
) -> Result<TheoreticalLapResponse, SimError> {
    Err(SimError::not_implemented("theoretical_lap"))
}

/// Runs a single-car time trial.
pub fn run_time_trial(request: &TimeTrialRequest) -> Result<TimeTrialResponse, SimError> {
    request.check().map_err(SimError::invalid_request)?;
    Err(SimError::not_implemented("run_time_trial"))
}

/// Runs a multi-car race.
pub fn run_race(request: &RaceRequest) -> Result<RaceResponse, SimError> {
    request.check().map_err(SimError::invalid_request)?;
    Err(SimError::not_implemented("run_race"))
}

/// Runs one car with no driver, playing inputs from a script. Test and debugging only.
pub fn run_scripted(request: &ScriptedRequest) -> Result<ScriptedResponse, SimError> {
    crate::scripted::run_scripted(request)
}
