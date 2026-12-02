//! Evaluation runs for the instinct: a five-lap race from the back of the grid against the
//! three baseline entries, and a solo practice run of one command per lap.

use std::sync::Arc;

use serde_json::{Value, json};

use super::{InstinctDriver, Net, fixtures};
use crate::driver::{Command, Driver};
use crate::race::{RaceDriver, run_race_with};
use crate::time_trial::run_with_controller;
use crate::{
    Design, IncidentType, RaceRequest, RaceResponse, RunStatus, SimError, TimeTrialRequest, Track,
};

pub const CAR_ID: &str = "driven";
/// Grid order, ahead of the driven car.
pub const FIELD: [&str; 3] = ["optimizer-20", "reference", "random"];

#[derive(Debug, Clone, PartialEq)]
pub struct RaceFigures {
    pub total_time_s: f64,
    pub laps_completed: u32,
    pub position: u32,
    pub retired: bool,
    pub off_track: usize,
    pub track_limits: usize,
    pub spins: usize,
    pub contacts: usize,
}

fn race_request(
    track: &Track,
    design: &Design,
    laps: u32,
    seed: u32,
) -> Result<RaceRequest, SimError> {
    let field = fixtures::baseline_designs()?;
    let mut cars: Vec<Value> = Vec::new();
    for id in FIELD {
        let d = field
            .iter()
            .find(|(i, _)| i == id)
            .map(|(_, d)| d.clone())
            .ok_or_else(|| SimError::internal(format!("no baseline entry {id}")))?;
        cars.push(json!({ "car_id": id, "name": id, "design": d }));
    }
    cars.push(json!({ "car_id": CAR_ID, "name": "Driven", "design": design }));
    let req = json!({
        "cars": cars,
        "ruleset": fixtures::ruleset()?,
        "track": track,
        "laps": laps,
        "seed": seed,
        "contact": true,
        "record_replay": false,
    });
    serde_json::from_value(req).map_err(|e| SimError::internal(format!("race request: {e}")))
}

pub fn driven_index() -> usize {
    FIELD.len()
}

/// With `net` the instinct drives the last grid slot holding `command`; with `None`, the
/// standard driver.
pub fn gate_race(
    track: &Track,
    design: &Design,
    laps: u32,
    seed: u32,
    net: Option<Arc<Net>>,
    command: Command,
) -> Result<(RaceResponse, RaceFigures), SimError> {
    let req = race_request(track, design, laps, seed)?;
    let k = driven_index();
    let response = run_race_with(&req, &mut |i, spec, tm, s, line| -> Box<dyn RaceDriver> {
        match (&net, i == k) {
            (Some(net), true) => {
                let mut d = InstinctDriver::with_net(spec, tm, line, s, Arc::clone(net));
                d.set_command(command);
                Box::new(d)
            }
            (None, true) => Box::new(Driver::with_line(spec, tm, line, s).with_command(command)),
            _ => Box::new(Driver::with_line(spec, tm, line, s)),
        }
    })?;
    let figures = figures(&response, CAR_ID);
    Ok((response, figures))
}

pub fn figures(r: &RaceResponse, car_id: &str) -> RaceFigures {
    let c = r.result.classification.iter().find(|c| c.car_id == car_id);
    let count = |kind: IncidentType| {
        r.result
            .incidents
            .iter()
            .filter(|i| i.kind == kind && i.car_id.as_deref() == Some(car_id))
            .count()
    };
    RaceFigures {
        total_time_s: c.map_or(f64::INFINITY, |c| c.total_time_s),
        laps_completed: c.map_or(0, |c| c.laps_completed),
        position: c.map_or(0, |c| c.position),
        retired: c.is_none_or(|c| c.status != RunStatus::Finished),
        off_track: count(IncidentType::OffTrack),
        track_limits: count(IncidentType::TrackLimits),
        spins: count(IncidentType::Spin),
        contacts: count(IncidentType::Contact),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PracticeLap {
    pub command: Command,
    pub time_s: f64,
    /// Percentage points.
    pub wear_pct: f64,
    pub clean: bool,
}

/// One lap per command from a standing start. With `None`, the standard driver drives.
pub fn practice(
    track: &Track,
    design: &Design,
    commands: &[Command],
    net: Option<Arc<Net>>,
) -> Result<Vec<PracticeLap>, SimError> {
    let req: TimeTrialRequest = serde_json::from_value(json!({
        "design": design,
        "ruleset": fixtures::ruleset()?,
        "track": track,
        "laps": commands.len(),
        "seed": 1,
        "record_replay": false,
    }))
    .map_err(|e| SimError::internal(format!("practice request: {e}")))?;
    let schedule: Vec<Command> = commands.to_vec();
    // Exact wear at each lap start; telemetry rounds it.
    let wear_at = std::cell::RefCell::new(vec![0.0]);
    let r = run_with_controller(&req, &mut |spec, tm, seed| {
        let line = crate::driver::RacingLine::for_car(spec, tm);
        let schedule = schedule.clone();
        let wear_at = &wear_at;
        let set = move |input: &crate::driver::DriverInput<'_>| -> Command {
            let length = input.track.length_m().max(1.0);
            let lap = (input.position.timing_progress_m / length).floor().max(0.0) as usize;
            let mut w = wear_at.borrow_mut();
            while w.len() <= lap {
                w.push(input.car.mean_wear());
            }
            schedule.get(lap).copied().unwrap_or(Command::Balanced)
        };
        match &net {
            Some(net) => {
                let mut d = InstinctDriver::with_net(spec, tm, &line, seed, Arc::clone(net));
                Box::new(move |input| {
                    let c = set(input);
                    if c != d.command() {
                        d.set_command(c);
                    }
                    d.control(input)
                })
            }
            None => {
                let mut d = Driver::with_line(spec, tm, &line, seed);
                Box::new(move |input| {
                    let c = set(input);
                    if c != d.command() {
                        d.set_command(c);
                    }
                    d.control(input)
                })
            }
        }
    })?;
    let t = &r.telemetry;
    let wear_at = wear_at.into_inner();
    let mut out = Vec::new();
    for (k, lap) in t.laps.iter().enumerate() {
        let start = wear_at.get(k).copied().unwrap_or(0.0);
        let end = match wear_at.get(k + 1) {
            Some(w) => *w,
            None => {
                let w = &lap.tire_wear_end;
                (w.fl + w.fr + w.rl + w.rr) / 4.0
            }
        };
        out.push(PracticeLap {
            command: commands.get(k).copied().unwrap_or(Command::Balanced),
            time_s: lap.time_s,
            wear_pct: 100.0 * (end - start),
            clean: lap.penalty_s.is_none_or(|p| p == 0.0),
        });
    }
    Ok(out)
}
