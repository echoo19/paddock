//! Typed simulator API, one function per WASM export in `schemas/SIM_API.md`.
//!
//! `sim-wasm` parses JSON into these argument types, calls these functions, and wraps the
//! result in an [`Envelope`](crate::Envelope).

use serde_json::Value;

use crate::{
    RaceRequest, RaceResponse, Ruleset, ScriptedRequest, ScriptedResponse, SimError,
    TheoreticalLapRequest, TheoreticalLapResponse, TimeTrialArgs, TimeTrialRequest,
    TimeTrialResponse, Track, TrackGeometry, ValidationResult,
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

/// Generates a track with `kind: "generated"` from a seed (the driver engineer's generator).
/// The generated track must pass the same checks as any other track.
pub fn generate_track(seed: u32) -> Result<Track, SimError> {
    let track = crate::driver::generate_track(seed)?;
    crate::track::TrackModel::new(&track).map_err(|err| {
        SimError::internal(format!(
            "generate_track({seed}) produced an unusable track: {}",
            err.message
        ))
    })?;
    Ok(track)
}

/// Lap time of the driver's grip-limited speed profile for a design on a track.
pub fn theoretical_lap(
    request: &TheoreticalLapRequest,
) -> Result<TheoreticalLapResponse, SimError> {
    crate::validate::check_ruleset(&request.ruleset)?;
    let spec = crate::CarSpec::new(&request.design, &request.ruleset)?;
    let track = crate::track::TrackModel::new(&request.track)?;
    let lap_time_s = crate::driver::theoretical_lap_s(&spec, &track)?;
    if !(lap_time_s.is_finite() && lap_time_s > 0.0) {
        return Err(SimError::internal(format!(
            "the driver returned a theoretical lap of {lap_time_s} s"
        )));
    }
    Ok(TheoreticalLapResponse { lap_time_s })
}

/// Runs a single-car time trial with the standard driver.
pub fn run_time_trial(request: &TimeTrialRequest) -> Result<TimeTrialResponse, SimError> {
    crate::time_trial::run_time_trial(request)
}

/// Runs a single-car time trial with the standard driver from the whole SIM_API.md argument,
/// `start_offset` included. This is what the WASM export calls.
pub fn run_time_trial_args(args: &TimeTrialArgs) -> Result<TimeTrialResponse, SimError> {
    crate::time_trial::run_time_trial_args(args)
}

/// Runs a multi-car race.
pub fn run_race(request: &RaceRequest) -> Result<RaceResponse, SimError> {
    crate::race::run_race(request)
}

/// Runs one car with no driver, playing inputs from a script. Test and debugging only.
pub fn run_scripted(request: &ScriptedRequest) -> Result<ScriptedResponse, SimError> {
    crate::scripted::run_scripted(request)
}

/// Runs a multi-car race from the whole SIM_API.md argument: the `driver` blocks (the
/// instinct car and its radio) and `stop_at_s` included. This is what the WASM export calls.
pub fn run_race_args(args: &crate::RaceArgs) -> Result<crate::RaceOutput, SimError> {
    crate::race::run_race_args(args)
}
