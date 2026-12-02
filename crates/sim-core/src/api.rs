//! One function per WASM export in `schemas/SIM_API.md`. `sim-wasm` parses the JSON and wraps
//! the result in an [`Envelope`](crate::Envelope).

use serde_json::Value;

use crate::{
    RaceRequest, RaceResponse, Ruleset, ScriptedRequest, ScriptedResponse, SimError,
    TheoreticalLapRequest, TheoreticalLapResponse, TimeTrialArgs, TimeTrialRequest,
    TimeTrialResponse, Track, TrackGeometry, ValidationResult,
};

/// Any JSON value is accepted: structural problems are reported in the result, not as an error.
pub fn validate_design(design: &Value, ruleset: &Ruleset) -> Result<ValidationResult, SimError> {
    crate::validate::validate_design(design, ruleset)
}

pub fn track_geometry(track: &Track) -> Result<TrackGeometry, SimError> {
    crate::track::TrackModel::new(track).map(|model| model.geometry().clone())
}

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

/// Lap time of the driver's grip-limited speed profile.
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

pub fn run_time_trial(request: &TimeTrialRequest) -> Result<TimeTrialResponse, SimError> {
    crate::time_trial::run_time_trial(request)
}

/// The full argument, `start_offset` and `driver` included. The WASM export calls this.
pub fn run_time_trial_args(args: &TimeTrialArgs) -> Result<TimeTrialResponse, SimError> {
    crate::time_trial::run_time_trial_args(args)
}

pub fn run_race(request: &RaceRequest) -> Result<RaceResponse, SimError> {
    crate::race::run_race(request)
}

/// One car, no driver, inputs from a script. For tests.
pub fn run_scripted(request: &ScriptedRequest) -> Result<ScriptedResponse, SimError> {
    crate::scripted::run_scripted(request)
}

/// The full argument, `driver` blocks and `stop_at_s` included. The WASM export calls this.
pub fn run_race_args(args: &crate::RaceArgs) -> Result<crate::RaceOutput, SimError> {
    crate::race::run_race_args(args)
}
