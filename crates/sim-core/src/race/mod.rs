//! `run_race`: 2 to 12 cars from a standing grid start, the standard driver in every car (or the
//! instinct in one, with its radio: `run_race_args`), contact, slipstream, the finish rule,
//! classification, the replay, both hashes, and the race status with `stop_at_s`.
//! PHYSICS.md section 15 describes every rule and number.
//!
//! **Car order.** Everything that loops over cars does so in grid order (the request's `cars`
//! order, pole first), and every pair loop visits `(i, j)` with `i < j` in that order. Each step
//! runs in fixed phases: every driver sees the same start-of-step snapshot of the field; then
//! every car is stepped; then the step's motion is resolved in time order (contact, and each
//! car's line crossing that takes the flag); then timing along each car's actual path. Contact
//! does not depend on the order of the cars (contact.rs). Events within a step are put in time
//! order at the end with a stable sort, so equal times keep car order.

pub mod contact;
pub mod grid;
mod incidents;
pub mod instinct;
pub mod slipstream;
pub mod standin;
#[cfg(test)]
mod tests;

use serde::Serialize;

use crate::driver::{Driver, DriverInput, NearbyCar, RacingLine, TrackPosition};
use crate::hash::sha256_hex;
use crate::math::{round_to, wrap_angle};
use crate::replay::{CarRecorder, FRAME_HZ, GateSide, replay_hash_with, wheels_on_track_at};
use crate::rng::Rng;
use crate::time_trial::{
    INCIDENT_MERGE_S, NO_PROGRESS_MIN_M, NO_PROGRESS_WINDOW_S, SECONDS_PER_LAP_LIMIT,
    next_gate_view,
};
use crate::track::{Projection, TrackModel};
use crate::validate::check_ruleset;
use crate::vehicle::DT;
use crate::vehicle::{AirScale, CarState, Controls, STEP_HZ, StepOutput};
use crate::{
    AxleWear, CarDriver, CarSpec, Classification, Command, Design, DriverKind, FastestLap,
    Incident, IncidentType, PenaltySource, RaceArgs, RaceCar, RaceOutput, RaceRequest,
    RaceResponse, RaceResult, RaceStatus, RaceStatusCar, RaceStatusResponse, RadioCall, Replay,
    ReplayBody, ReplayCar, ReplayChannels, ReplayEvent, ReplayEventType, ReplayFormat,
    ReplayInstinct, ReplayKind, Ruleset, RunStatus, SIM_VERSION, SimError, StatusIncidents, Track,
    replay_flags,
};

use contact::{Body, Exits, Path, Solver};
use incidents::CarIncidents;
use slipstream::WakeCar;

const STEPS_PER_FRAME: u64 = (STEP_HZ as u64) / (FRAME_HZ as u64);

/// Other cars within this far ahead along the track are given to a driver, m.
pub const NEARBY_AHEAD_M: f64 = 150.0;
/// Other cars within this far behind along the track are given to a driver, m.
pub const NEARBY_BEHIND_M: f64 = 60.0;
/// A change of running order counts as an overtake once it has held this long, s.
pub const OVERTAKE_HOLD_S: f64 = 2.0;
/// Contact intensity reaches 1 at this change of relative velocity, m/s.
pub const CONTACT_FULL_INTENSITY_MS: f64 = 10.0;
/// Deceleration a finished car brakes at while it slows down, m/s^2.
pub const COOL_DOWN_DECEL_MS2: f64 = 4.0;
/// A finished car moves to its parking offset over this long, s.
const PARK_RAMP_S: f64 = 3.0;
/// A finished car slower than this is parked: held where it is for the rest of the run, m/s.
const PARKED_MS: f64 = 0.3;
/// Room a parked car keeps from the track edge, m.
const PARK_EDGE_ROOM_M: f64 = 0.5;

/// A driver as a race uses it: the per-step controller, plus where its racing line runs (so a
/// finished car can park off it).
pub trait RaceDriver {
    /// The controls for the next step ([`Driver::control`]).
    fn control(&mut self, input: &DriverInput<'_>) -> Controls;
    /// The racing line's lateral offset at `s_m` along the centerline, m, positive right.
    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64;
    /// The flying lap the driver plans in this car, s (0 when it has none), shown to the
    /// other drivers as [`NearbyCar::pace_s`].
    fn planned_lap_s(&self) -> f64 {
        0.0
    }
    /// The radio: `command` is in force from this step on. Only the instinct car's driver is
    /// called, at the step a change takes effect (and once with `balanced` before the race).
    fn set_command(&mut self, _command: Command) {}
    /// Units in the last hidden layer of the driver's network, 0 for a driver without one.
    /// The instinct car's driver must have one (1..=256).
    fn trace_layer_size(&self) -> usize {
        0
    }
    /// The network's last sample: [`RaceDriver::trace_layer_size`] hidden units, then steer,
    /// throttle, brake, each scaled to -127..=127 (SIM_API.md "Trace").
    fn trace_sample(&self) -> &[i8] {
        &[]
    }
}

impl RaceDriver for Driver {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        Driver::control(self, input)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        let i = (track.wrap_s(s_m) / track.ds_m()).round();
        self.plan_at(if i > 0.0 { i as usize } else { 0 }).0
    }

    fn planned_lap_s(&self) -> f64 {
        Driver::planned_lap_s(self)
    }
}

/// Builds the driver of car `index`: its spec, the track, its driver seed, and a racing line
/// built for its geometry (shared between cars of equal geometry).
pub type MakeDriver<'c> =
    dyn FnMut(usize, &CarSpec, &TrackModel, u32, &RacingLine) -> Box<dyn RaceDriver + 'c> + 'c;

/// Runs a race with the standard driver in every car. Cars with identical specs share one plan
/// (it is a pure function of the spec, the track, and the line), and cars with equal
/// geometry share one racing line.
pub fn run_race(request: &RaceRequest) -> Result<RaceResponse, SimError> {
    let mut built: Vec<(CarSpec, Driver)> = Vec::new();
    run_race_with(request, &mut |_, spec, track, seed, line| {
        let driver = match built.iter().find(|(s, _)| s == spec) {
            Some((_, d)) => d.clone(),
            None => {
                let d = Driver::with_line(spec, track, line, seed);
                built.push((spec.clone(), d.clone()));
                d
            }
        };
        Box::new(driver)
    })
}

/// Runs a race from the whole SIM_API.md argument: the standard driver in every car except the
/// one with an instinct `driver` block (if any), which the instinct drives with its radio log.
/// With `stop_at_s` the result is a [`RaceStatus`]. This is what the WASM export calls.
pub fn run_race_args(args: &RaceArgs) -> Result<RaceOutput, SimError> {
    let instinct_car = args.instinct_car();
    let mut built: Vec<(CarSpec, Driver)> = Vec::new();
    run_race_args_with(args, &mut |i, spec, track, seed, line| {
        if Some(i) == instinct_car {
            return Box::new(instinct::Seat::new(spec, track, line, seed));
        }
        let driver = match built.iter().find(|(s, _)| s == spec) {
            Some((_, d)) => d.clone(),
            None => {
                let d = Driver::with_line(spec, track, line, seed);
                built.push((spec.clone(), d.clone()));
                d
            }
        };
        Box::new(driver)
    })
}

/// [`run_race_args`] with any drivers: `make` builds each car's driver, and the car with a
/// `driver` block gets the radio through [`RaceDriver::set_command`] and has its trace
/// recorded from [`RaceDriver::trace_sample`]. For tests and driver development.
pub fn run_race_args_with(
    args: &RaceArgs,
    make: &mut MakeDriver<'_>,
) -> Result<RaceOutput, SimError> {
    args.check().map_err(SimError::invalid_request)?;
    run_core(&args.request, &args.drivers, args.stop_at_s, make, &[]).map(|(out, _)| out)
}

/// The request as it enters both hashes: defaults filled in, `record_replay` removed, struct
/// field order.
#[derive(Serialize)]
struct NormalizedRace<'a> {
    cars: Vec<HashedCar<'a>>,
    ruleset: &'a Ruleset,
    track: &'a Track,
    laps: u32,
    seed: u32,
    contact: bool,
}

/// A car as it enters both hashes: [`RaceCar`]'s fields in its order, a steward penalty of 0
/// left out (the same race as none), then the `driver` block with its radio resolved to the
/// changes of command it makes ([`instinct::radio_schedule`]), each at the start time of the
/// step it takes effect. Without a driver block the bytes are exactly the [`RaceCar`]'s.
#[derive(Serialize)]
struct HashedCar<'a> {
    car_id: &'a str,
    name: &'a str,
    design: &'a Design,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    harness: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    penalty_s: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    driver: Option<HashedDriver>,
}

#[derive(Serialize)]
pub(crate) struct HashedDriver {
    kind: DriverKind,
    radio: Vec<RadioCall>,
}

impl HashedDriver {
    pub(crate) fn of(driver: &CarDriver) -> Self {
        HashedDriver {
            kind: driver.kind,
            radio: instinct::radio_schedule(&driver.radio)
                .into_iter()
                .map(|(k, command)| RadioCall {
                    t_s: instinct::step_time(k),
                    command,
                })
                .collect(),
        }
    }
}

/// The instinct car during a race: its radio schedule and what the replay records of it.
struct InstinctRun {
    car: usize,
    layer: usize,
    schedule: Vec<(u64, Command)>,
    next: usize,
    current: Command,
    commands: Vec<RadioCall>,
    trace: Vec<i8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Status {
    Running,
    Finished,
    Retired,
}

/// A car's pose and velocity at the start of a step.
#[derive(Debug, Clone, Copy, Default)]
struct StartPose {
    x: f64,
    y: f64,
    heading: f64,
    ux: f64,
    uy: f64,
    vx: f64,
    vy: f64,
}

/// One car in the race.
struct Racer<'c> {
    spec: CarSpec,
    driver: Box<dyn RaceDriver + 'c>,
    car: CarState,
    rec: CarRecorder,
    last: StepOutput,
    controls: Controls,
    proj: Projection,
    on_track: [bool; 4],
    reaction_s: f64,
    status: Status,
    /// Finish or retirement time.
    stop_t: f64,
    /// Laps completed, timing progress, and penalties when the car finished or retired.
    laps_done: u32,
    final_progress: f64,
    penalty_s: f64,
    /// The steward penalty from the request, s; 0 without one. Part of `penalty_s` from the
    /// start.
    steward_s: f64,
    /// Time of the last lap-completing crossing, s.
    last_crossing_t: f64,
    history: Vec<f64>,
    incidents: CarIncidents,
    top_speed: f64,
    /// (lap, unrounded time, beyond track limits).
    laps: Vec<(u32, f64, bool)>,
    park_offset: f64,
    parked: bool,
    air: AirScale,
    wake: f64,
    overtakes: u32,
    /// Where the current step started.
    start: StartPose,
    /// (time, timing progress) at the start, every frame while running, and when the car
    /// finished or retired: for the gaps in a race status.
    trail: Vec<(f64, f64)>,
}

/// What every driver may see of a car at the start of a step.
#[derive(Debug, Clone, Copy)]
struct View {
    running: bool,
    s: f64,
    nearby: NearbyCar,
    wake: WakeCar,
}

/// A lap-completing crossing of the start line inside a step.
#[derive(Debug, Clone, Copy)]
struct Crossing {
    t: f64,
    car: usize,
    /// Laps completed after it.
    laps: u32,
    /// Lap time and whether the lap was beyond track limits.
    lap_time: (f64, bool),
}

/// A contact episode between two cars.
#[derive(Debug, Clone, Copy, Default)]
struct Episode {
    last_t: f64,
    event: Option<usize>,
}

/// The running order of a pair of cars, for overtakes.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Order {
    /// The lower-indexed car is ahead.
    pub(crate) first_ahead: bool,
    /// When the other order started, while it has not yet held for [`OVERTAKE_HOLD_S`].
    pending_since: Option<f64>,
    /// One of the pair finished or retired: settled for good.
    frozen: bool,
}

impl Order {
    /// Both cars running at `t` with timing progress `pa` (the lower-indexed car) and `pb`.
    /// Returns a pass that has now held for [`OVERTAKE_HOLD_S`]: when the order first changed,
    /// and whether the lower-indexed car is the one that passed. Equal progress interrupts a
    /// pending change (neither car is ahead).
    pub(crate) fn observe(&mut self, pa: f64, pb: f64, t: f64) -> Option<(f64, bool)> {
        if self.frozen {
            return None;
        }
        if pa == pb {
            self.pending_since = None;
            return None;
        }
        let first_ahead = pa > pb;
        if first_ahead == self.first_ahead {
            self.pending_since = None;
            return None;
        }
        let since = *self.pending_since.get_or_insert(t);
        if t - since >= OVERTAKE_HOLD_S {
            self.first_ahead = first_ahead;
            self.pending_since = None;
            return Some((since, first_ahead));
        }
        None
    }

    /// One of the pair stopped (finished or retired) at `stop`: a pending change that had held
    /// until then counts, and the pair is settled for good.
    pub(crate) fn settle(&mut self, stop: f64) -> Option<(f64, bool)> {
        if self.frozen {
            return None;
        }
        self.frozen = true;
        let since = self.pending_since.take()?;
        (stop - since >= OVERTAKE_HOLD_S).then_some((since, !self.first_ahead))
    }
}

/// The flag, in time order with contact: each running car's next start-line crossing along
/// its path through the step, and whether it takes the flag there.
struct Flag<'r, 'c> {
    racers: &'r [Racer<'c>],
    track: &'r TrackModel,
    laps: u32,
    t0: f64,
    winner_t: Option<f64>,
    /// Per car: its next crossing in this step (time, laps completed after it).
    pass: &'r mut Vec<Option<(f64, u32)>>,
    /// Per car: the time it takes the flag in this step.
    flagged: &'r mut Vec<Option<f64>>,
    points: Vec<(f64, [f64; 2])>,
}

impl Exits for Flag<'_, '_> {
    fn exit_time(&mut self, i: usize, path: &Path<'_>) -> Option<f64> {
        let r = self.racers.get(i)?;
        if let Some(p) = self.pass.get_mut(i) {
            *p = None;
        }
        // Gates are meters apart, so only a car whose next gate is the start line can cross it.
        if r.status != Status::Running || r.rec.next_gate_index() != 0 {
            return None;
        }
        self.points.clear();
        self.points.extend(
            path.waypoints
                .iter()
                .map(|&(tau, p)| (self.t0 + tau * DT, p)),
        );
        self.points.push((self.t0 + DT, path.end));
        let (t, laps) = r.rec.start_pass(self.track, self.t0, &self.points)?;
        if let Some(p) = self.pass.get_mut(i) {
            *p = Some((t, laps));
        }
        Some(((t - self.t0) / DT).clamp(0.0, 1.0))
    }

    fn exit(&mut self, i: usize, _: f64) -> bool {
        let Some((t, laps)) = self.pass.get(i).copied().flatten() else {
            return false;
        };
        // The first crossing that completes the distance shows the flag; from then on every
        // running car takes it at its next crossing.
        let flag = match self.winner_t {
            None => laps >= self.laps,
            Some(w) => t >= w,
        };
        if flag {
            self.winner_t.get_or_insert(t);
            if let Some(f) = self.flagged.get_mut(i) {
                *f = Some(t);
            }
        }
        flag
    }
}

/// Runs a race with any drivers: `make` builds each car's driver. Everything else (grid,
/// contact, slipstream, timing, finish, classification, replay, hashes) is `run_race`'s. For
/// tests and driver development.
pub fn run_race_with(
    request: &RaceRequest,
    make: &mut MakeDriver<'_>,
) -> Result<RaceResponse, SimError> {
    run_core(request, &[], None, make, &[])?
        .0
        .into_response()
        .ok_or_else(|| SimError::internal("a race without stop_at_s returned a status"))
}

/// The race. `blocks` are the cars' driver blocks (at most one, checked by the caller),
/// `stop_at_s` stops the run and returns a status, and `probes` are steps at which a status is
/// also taken without stopping (for tests: the status at a step must not depend on whether
/// the race runs on).
fn run_core(
    request: &RaceRequest,
    blocks: &[Option<CarDriver>],
    stop_at_s: Option<f64>,
    make: &mut MakeDriver<'_>,
    probes: &[u64],
) -> Result<(RaceOutput, Vec<RaceStatus>), SimError> {
    request.check().map_err(SimError::invalid_request)?;
    check_ruleset(&request.ruleset)?;
    let mut specs = Vec::with_capacity(request.cars.len());
    for (i, entry) in request.cars.iter().enumerate() {
        let spec = CarSpec::new(&entry.design, &request.ruleset).map_err(|err| {
            if err.code == crate::ErrorCode::InvalidDesign {
                SimError::invalid_design(format!("cars[{i}] ({}): {}", entry.car_id, err.message))
            } else {
                err
            }
        })?;
        specs.push(spec);
    }
    let track = TrackModel::new(&request.track)?;
    let racing = request.ruleset.components.racing();
    let length = track.length_m();
    let laps = request.laps;
    let n = specs.len();

    // The seed: each car's start reaction, then each car's driver seed, in grid order.
    let mut rng = Rng::new(request.seed);
    let reactions: Vec<f64> = (0..n)
        .map(|_| racing.start_reaction_min_s + racing.start_reaction_spread_s * rng.next_f64())
        .collect();
    let driver_seeds: Vec<u32> = (0..n).map(|_| (rng.next_u64() >> 32) as u32).collect();

    // Racing lines shared by geometry, then drivers.
    let mut lines: Vec<RacingLine> = Vec::new();
    let mut drivers: Vec<Box<dyn RaceDriver + '_>> = Vec::with_capacity(n);
    for (i, spec) in specs.iter().enumerate() {
        let line = match lines.iter().find(|l| l.fits(spec, &track)) {
            Some(line) => line.clone(),
            None => {
                let line = RacingLine::for_car(spec, &track);
                lines.push(line.clone());
                line
            }
        };
        let seed = driver_seeds.get(i).copied().unwrap_or(0);
        drivers.push(make(i, spec, &track, seed, &line));
    }

    // The grid, around the pole car's racing line.
    let spec_refs: Vec<&CarSpec> = specs.iter().collect();
    let slots = {
        let pole = drivers.first();
        let line = |s: f64| pole.map_or(0.0, |d| d.line_offset_m(&track, s));
        grid::slots(&track, &request.ruleset, &spec_refs, &line)?
    };

    // Replay cars carry their contact bodies.
    let replay_cars: Vec<ReplayCar> = request
        .cars
        .iter()
        .zip(&specs)
        .map(|(car, spec)| ReplayCar {
            body: Some(ReplayBody {
                front_m: spec.body_front_m,
                rear_m: spec.body_rear_m,
                width_m: spec.body_width_m,
            }),
            ..ReplayCar::from_request(car)
        })
        .collect();

    let window = (NO_PROGRESS_WINDOW_S * STEP_HZ).round() as usize;
    let mut racers: Vec<Racer<'_>> = Vec::with_capacity(n);
    for (i, ((spec, driver), slot)) in specs.into_iter().zip(drivers).zip(&slots).enumerate() {
        let car = CarState::new(&spec, slot.x, slot.y, slot.heading, 0.0);
        let rec = CarRecorder::on_grid(i as u32, &track, slot.x, slot.y, slot.distance_m)
            .with_track_limits(spec.track_width_m / 2.0, spec.track_limits_penalty_s);
        let proj = track.project_near(slot.x, slot.y, length - slot.distance_m);
        let on_track = wheels_on_track_at(&track, &spec, &car, &proj);
        let car_id = request.cars.get(i).map_or("", |c| c.car_id.as_str());
        let steward_s = request
            .cars
            .get(i)
            .and_then(RaceCar::steward_penalty_s)
            .unwrap_or(0.0);
        let park = (track.width_m() / 2.0 - spec.body_width_m / 2.0 - PARK_EDGE_ROOM_M).max(0.0);
        racers.push(Racer {
            car,
            proj,
            on_track,
            reaction_s: reactions.get(i).copied().unwrap_or(0.0),
            status: Status::Running,
            stop_t: 0.0,
            laps_done: 0,
            final_progress: rec.progress_m(),
            penalty_s: steward_s,
            steward_s,
            last_crossing_t: 0.0,
            history: vec![rec.progress_m(); window.max(1)],
            incidents: CarIncidents::new(car_id, length),
            top_speed: 0.0,
            laps: Vec::new(),
            park_offset: park,
            parked: false,
            air: AirScale::CLEAN,
            wake: 0.0,
            overtakes: 0,
            start: StartPose::default(),
            trail: vec![(0.0, rec.progress_m())],
            rec,
            spec,
            driver,
            last: StepOutput::default(),
            controls: Controls::default(),
        });
    }
    let ids: Vec<&str> = request.cars.iter().map(|c| c.car_id.as_str()).collect();

    let mut events = vec![ReplayEvent {
        t_s: 0.0,
        kind: ReplayEventType::Start,
        car: 0,
        other_car: None,
        lap: None,
        sector: None,
        time_s: None,
        x: None,
        y: None,
        intensity: None,
        source: None,
    }];
    // Steward penalties: one event each at the start, charged to lap 1, marked as the stewards',
    // in grid order. Track-limits penalty events carry no source.
    for (i, r) in racers.iter().enumerate() {
        if r.steward_s > 0.0 {
            let penalty = r.steward_s;
            events.push(event(0.0, ReplayEventType::Penalty, i, |e| {
                e.lap = Some(1);
                e.time_s = Some(penalty);
                e.source = Some(PenaltySource::Stewards);
            }));
        }
    }
    for r in &mut racers {
        r.rec
            .record_frame(&track, &r.car, Controls::default(), 0.0, 1);
    }

    // The instinct car: balanced from the start, its radio resolved to steps, and a zero
    // trace sample for the first frame (the network has not run yet).
    let mut instinct: Option<InstinctRun> = None;
    if let Some((car, driver)) = blocks
        .iter()
        .enumerate()
        .find_map(|(i, d)| d.as_ref().map(|d| (i, d)))
    {
        let Some(r) = racers.get_mut(car) else {
            return Err(SimError::invalid_request(format!(
                "cars[{car}].driver: there is no such car"
            )));
        };
        let layer = r.driver.trace_layer_size();
        if !(1..=256).contains(&layer) {
            return Err(SimError::internal(format!(
                "the instinct car's driver has a last hidden layer of {layer} units (1 to 256)"
            )));
        }
        r.driver.set_command(Command::Balanced);
        instinct = Some(InstinctRun {
            car,
            layer,
            schedule: instinct::radio_schedule(&driver.radio),
            next: 0,
            current: Command::Balanced,
            commands: vec![RadioCall {
                t_s: 0.0,
                command: Command::Balanced,
            }],
            trace: vec![0; layer + 3],
        });
    }
    let stop_step = stop_at_s.map(instinct::first_step_at_or_after);
    let mut statuses: Vec<RaceStatus> = Vec::new();
    let instinct_car = instinct.as_ref().map(|i| i.car);
    let mut net_ran = false;

    let time_limit = SECONDS_PER_LAP_LIMIT * f64::from(laps);
    let mut contact_incidents: Vec<Incident> = Vec::new();
    let mut episodes = vec![Episode::default(); n * n];
    let mut order: Vec<Order> = vec![Order::default(); n * n];
    for i in 0..n {
        for j in (i + 1)..n {
            let (pi, pj) = (progress_of(&racers, i), progress_of(&racers, j));
            if let Some(o) = order.get_mut(i * n + j) {
                o.first_ahead = pi >= pj;
            }
        }
    }
    let mut winner_t: Option<f64> = None;
    let mut race_best: Option<f64> = None;
    // Buffers reused every step.
    let mut views: Vec<View> = Vec::with_capacity(n);
    let mut nearby: Vec<(f64, usize, NearbyCar)> = Vec::with_capacity(n);
    let mut nearby_cars: Vec<NearbyCar> = Vec::with_capacity(n);
    let mut step_events: Vec<ReplayEvent> = Vec::new();
    let mut crossings: Vec<Crossing> = Vec::new();
    let mut solver = Solver::new();
    let mut bodies: Vec<Option<Body>> = vec![None; n];
    let mut passes: Vec<Option<(f64, u32)>> = vec![None; n];
    let mut flagged: Vec<Option<f64>> = vec![None; n];
    let mut waypoints: Vec<(f64, [f64; 2])> = Vec::new();
    let mut over = false;
    let mut k: u64 = 0;
    loop {
        let t0 = k as f64 / STEP_HZ;
        let t1 = (k + 1) as f64 / STEP_HZ;

        // 0. The radio: a change of command takes effect at the first step at or after its
        // time. Then a status, if one is asked for at this step.
        if let Some(inst) = instinct.as_mut() {
            while let Some(&(step, command)) = inst.schedule.get(inst.next)
                && step <= k
            {
                inst.next += 1;
                if let Some(r) = racers.get_mut(inst.car) {
                    r.driver.set_command(command);
                }
                inst.current = command;
                inst.commands.push(RadioCall { t_s: t0, command });
            }
        }
        if probes.contains(&k) {
            statuses.push(race_status(
                &racers,
                &ids,
                &contact_incidents,
                instinct.as_ref().map(|i| (i.car, i.current)),
                t0,
            ));
        }
        if stop_step.is_some_and(|s| k >= s) {
            break;
        }

        // 1. The start-of-step snapshot.
        views.clear();
        for (i, r) in racers.iter().enumerate() {
            let (uy, ux) = r.car.heading_sin_cos();
            views.push(View {
                running: r.status == Status::Running,
                s: r.proj.s_m,
                nearby: nearby_view(r, i),
                wake: WakeCar {
                    x: r.car.x,
                    y: r.car.y,
                    ux,
                    uy,
                    speed_ms: r.car.speed_ms(),
                    front: r.spec.body_front_m,
                    rear: r.spec.body_rear_m,
                    body_width_m: r.spec.body_width_m,
                },
            });
        }

        // 2. Drivers.
        for (i, r) in racers.iter_mut().enumerate() {
            match r.status {
                Status::Retired => {}
                Status::Running => {
                    nearby.clear();
                    for (j, v) in views.iter().enumerate() {
                        if j == i || !v.running {
                            continue;
                        }
                        let ds = wrapped(v.s - r.proj.s_m, length);
                        if (-NEARBY_BEHIND_M..=NEARBY_AHEAD_M).contains(&ds) {
                            let mut seen = v.nearby;
                            seen.ds_m = ds;
                            nearby.push((ds.abs(), j, seen));
                        }
                    }
                    nearby.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                    nearby_cars.clear();
                    nearby_cars.extend(nearby.iter().map(|e| e.2));
                    let offset = r.proj.offset_m;
                    let mut c = drive(r, &track, t0, offset, &nearby_cars);
                    net_ran |= instinct_car == Some(i);
                    if t0 < r.reaction_s {
                        c = Controls {
                            throttle: 0.0,
                            brake: 1.0,
                            steer: 0.0,
                        };
                    }
                    r.controls = c;
                }
                Status::Finished => {
                    if r.parked {
                        r.controls = Controls {
                            throttle: 0.0,
                            brake: 1.0,
                            steer: 0.0,
                        };
                        continue;
                    }
                    // Slow down and drift to the parking offset: the driver steers for an offset
                    // shifted so that its racing line lands on the parking line.
                    let ramp = ((t0 - r.stop_t) / PARK_RAMP_S).clamp(0.0, 1.0);
                    let line = r.driver.line_offset_m(&track, r.proj.s_m);
                    let shift = (r.park_offset - line) * ramp;
                    let c = drive(r, &track, t0, r.proj.offset_m - shift, &[]);
                    net_ran |= instinct_car == Some(i);
                    let cool = (COOL_DOWN_DECEL_MS2 * r.spec.mass_kg
                        / r.spec.brake_max_force_n.max(1.0))
                    .clamp(0.0, 1.0);
                    let near_line = r.proj.s_m > length - 200.0;
                    r.controls = Controls {
                        throttle: 0.0,
                        brake: if near_line { 1.0 } else { c.brake.max(cool) },
                        steer: c.steer,
                    };
                }
            }
        }

        // 3. Slipstream, from the same snapshot: the strongest wake of any running car ahead
        // along the track.
        for (i, r) in racers.iter_mut().enumerate() {
            r.wake = 0.0;
            r.air = AirScale::CLEAN;
            if r.status != Status::Running {
                continue;
            }
            let Some(me) = views.get(i) else { continue };
            for (j, v) in views.iter().enumerate() {
                if j != i && v.running {
                    let ahead = wrapped(v.s - me.s, length);
                    r.wake = r
                        .wake
                        .max(slipstream::wake(&v.wake, &me.wake, ahead, &racing));
                }
            }
            r.air = slipstream::air_for(r.wake, &racing);
            if r.wake > slipstream::FLAG_THRESHOLD {
                r.rec.add_flags(replay_flags::IN_SLIPSTREAM);
            }
        }

        // 4. Physics.
        for (r, v) in racers.iter_mut().zip(&views) {
            if r.status == Status::Retired || r.parked {
                continue;
            }
            r.start = StartPose {
                x: r.car.x,
                y: r.car.y,
                heading: r.car.heading,
                ux: v.wake.ux,
                uy: v.wake.uy,
                vx: r.car.vx,
                vy: r.car.vy,
            };
            r.last = r.car.step_in_air(&r.spec, r.controls, r.on_track, r.air);
            if !r.car.is_finite() {
                return Err(SimError::internal(format!(
                    "a car state became non-finite at t = {t1:.4} s"
                )));
            }
        }

        // 5. The motion inside the step, in time order: contact between running cars, and the
        // crossings that take the flag (a car that takes it leaves contact there).
        for (b, r) in bodies.iter_mut().zip(&racers) {
            *b = (r.status == Status::Running).then(|| path_body(r));
        }
        passes.fill(None);
        flagged.fill(None);
        {
            let mut flag = Flag {
                racers: &racers,
                track: &track,
                laps,
                t0,
                winner_t,
                pass: &mut passes,
                flagged: &mut flagged,
                points: std::mem::take(&mut waypoints),
            };
            solver.run(
                &bodies,
                DT,
                racing.contact_restitution,
                racing.contact_friction,
                request.contact,
                &mut flag,
            );
            winner_t = flag.winner_t;
            waypoints = std::mem::take(&mut flag.points);
        }
        for (i, r) in racers.iter_mut().enumerate() {
            if let Some(m) = solver.motion(i)
                && m.changed()
            {
                r.car.x = m.body.x;
                r.car.y = m.body.y;
                r.car.heading = m.body.heading;
                r.car.vx += m.dv[0];
                r.car.vy += m.dv[1];
                r.car.yaw_rate += m.dw;
            }
        }
        if request.contact {
            record_contacts(
                &mut racers,
                &solver,
                t0,
                &ids,
                &mut episodes,
                &mut events,
                &mut contact_incidents,
            );
        }

        // 6. Timing, along each car's path through the step.
        crossings.clear();
        for (i, r) in racers.iter_mut().enumerate() {
            if r.status == Status::Retired || r.parked {
                continue;
            }
            waypoints.clear();
            if let Some(m) = solver.motion(i) {
                waypoints.extend(m.waypoints.iter().map(|&(tau, p)| (t0 + tau * DT, p)));
            }
            let stop = flagged.get(i).copied().flatten();
            step_events.clear();
            let stopped = r.rec.after_step_path(
                &track,
                &r.car,
                &r.last,
                t0,
                t1,
                &waypoints,
                stop.is_some(),
                &mut step_events,
            );
            if let Some(p) = r.rec.last_projection() {
                r.proj = p;
            }
            r.on_track = wheels_on_track_at(&track, &r.spec, &r.car, &r.proj);
            if r.status == Status::Finished {
                // Rolling on after the flag: the replay keeps up, the result is fixed.
                r.rec.add_flags(replay_flags::FINISHED);
                if r.car.speed_ms() < PARKED_MS {
                    r.parked = true;
                    r.car.vx = 0.0;
                    r.car.vy = 0.0;
                    r.car.yaw_rate = 0.0;
                }
                continue;
            }
            // A car taking the flag is scored up to its crossing and no further.
            let flag_t = stop.map(|t| stopped.unwrap_or(t));
            let cutoff = flag_t.unwrap_or(f64::INFINITY);
            let speed = match flag_t {
                Some(t) => {
                    let u = ((t - t0) / DT).clamp(0.0, 1.0);
                    crate::math::hypot(
                        r.start.vx + (r.car.vx - r.start.vx) * u,
                        r.start.vy + (r.car.vy - r.start.vy) * u,
                    )
                }
                None => r.car.speed_ms(),
            };
            r.top_speed = r.top_speed.max(speed);
            let p1 = r.rec.progress_m();
            let mut spun = false;
            for e in &step_events {
                if e.t_s > cutoff {
                    continue;
                }
                match e.kind {
                    ReplayEventType::Lap => {
                        let lap = e.lap.unwrap_or(0);
                        let time = e.time_s.unwrap_or(0.0);
                        let flagged_lap = r.rec.flagged_laps().contains(&lap);
                        r.laps.push((lap, time, flagged_lap));
                        r.last_crossing_t = e.t_s;
                        crossings.push(Crossing {
                            t: e.t_s,
                            car: i,
                            laps: lap,
                            lap_time: (time, flagged_lap),
                        });
                        events.push(e.clone());
                    }
                    // The race's fastest lap is decided across cars below.
                    ReplayEventType::FastestLap => {}
                    ReplayEventType::Spin => {
                        spun = true;
                        events.push(e.clone());
                    }
                    _ => events.push(e.clone()),
                }
            }
            let _ = r.rec.take_first_crossing();
            for (t, _, gate_s, lap) in r.rec.take_breaches() {
                r.incidents
                    .track_limits(t, lap, gate_s, r.spec.track_limits_penalty_s);
            }
            if let Some(t) = flag_t {
                finish(r, i, t, &track, &mut events);
                continue;
            }
            let cg_off = r.proj.distance_m > track.width_m() / 2.0;
            let missed = (r.rec.gate_side(&track, &r.car) == GateSide::Past)
                .then(|| {
                    r.rec
                        .next_gate(&track)
                        .map(|g| (r.rec.next_gate_index(), g.s_m))
                })
                .flatten();
            r.incidents
                .after_step(&r.last, t1, p1, speed, cg_off, missed, spun);
        }

        // 7. Lap-completing crossings in time order (ties by grid order): the race's fastest
        // lap.
        crossings.sort_by(|a, b| a.t.total_cmp(&b.t).then(a.car.cmp(&b.car)));
        for c in &crossings {
            let (time, beyond_limits) = c.lap_time;
            if !beyond_limits && race_best.is_none_or(|best| time < best) {
                race_best = Some(time);
                events.push(event(c.t, ReplayEventType::FastestLap, c.car, |e| {
                    e.lap = Some(c.laps);
                    e.time_s = Some(time);
                }));
            }
        }

        // 8. Retirements: no progress, and the time limit.
        for (i, r) in racers.iter_mut().enumerate() {
            if r.status != Status::Running {
                continue;
            }
            let p1 = r.rec.progress_m();
            let slot = (k as usize) % r.history.len().max(1);
            let before = r.history.get(slot).copied().unwrap_or(p1);
            if let Some(entry) = r.history.get_mut(slot) {
                *entry = p1;
            }
            let stuck = k as usize + 1 >= window && p1 - before < NO_PROGRESS_MIN_M;
            if stuck || t1 >= time_limit {
                retire(r, i, t1, &mut events);
            }
        }

        // 9. Overtakes, every step; frames.
        update_order(&mut racers, &mut order, t1, &mut events);
        k += 1;
        if k.is_multiple_of(STEPS_PER_FRAME) {
            for r in &mut racers {
                let flag = match r.status {
                    Status::Running => 0,
                    Status::Finished => replay_flags::FINISHED,
                    Status::Retired => replay_flags::RETIRED,
                };
                r.rec.add_flags(flag);
                let (controls, gear) = if r.status == Status::Retired || r.parked {
                    (Controls::default(), r.last.gear.max(1))
                } else {
                    (r.controls, r.last.gear.max(1))
                };
                let steer = controls.steer.clamp(-1.0, 1.0) * r.spec.max_steer_rad;
                r.rec.record_frame(&track, &r.car, controls, steer, gear);
                if r.status == Status::Running {
                    r.trail.push((t1, r.rec.progress_m()));
                }
            }
            // The network's last sample since the previous frame; zeros if it did not run (a
            // parked or retired car).
            if let Some(inst) = instinct.as_mut() {
                let width = inst.layer + 3;
                if net_ran {
                    let sample = racers
                        .get(inst.car)
                        .map_or(&[][..], |r| r.driver.trace_sample());
                    if sample.len() != width {
                        return Err(SimError::internal(format!(
                            "the instinct car's trace sample has {} values, expected {width}",
                            sample.len()
                        )));
                    }
                    inst.trace.extend(sample.iter().map(|v| (*v).max(-127)));
                } else {
                    inst.trace.resize(inst.trace.len() + width, 0);
                }
                net_ran = false;
            }
            if over {
                break;
            }
        }
        if !over && racers.iter().all(|r| r.status != Status::Running) {
            // Roll on to the next frame so the replay shows the last crossing.
            over = true;
            if k.is_multiple_of(STEPS_PER_FRAME) {
                break;
            }
        }
    }

    // Stopped early: the status where the run stopped (or ended, if the race was over first).
    if stop_at_s.is_some() {
        let status = race_status(
            &racers,
            &ids,
            &contact_incidents,
            instinct.as_ref().map(|i| (i.car, i.current)),
            k as f64 / STEP_HZ,
        );
        return Ok((RaceOutput::Status(RaceStatusResponse { status }), statuses));
    }

    // Events in time order (stable: equal times keep the order they were produced in).
    events.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));

    // A steward penalty of 0 is the same race as none, so it is left out of both hashes.
    let hashed_cars: Vec<HashedCar<'_>> = request
        .cars
        .iter()
        .enumerate()
        .map(|(i, c)| HashedCar {
            car_id: &c.car_id,
            name: &c.name,
            design: &c.design,
            model: c.model.as_deref(),
            harness: c.harness.as_deref(),
            penalty_s: c.steward_penalty_s(),
            driver: blocks.get(i).and_then(Option::as_ref).map(HashedDriver::of),
        })
        .collect();
    let normalized = NormalizedRace {
        cars: hashed_cars,
        ruleset: &request.ruleset,
        track: &request.track,
        laps,
        seed: request.seed,
        contact: request.contact,
    };
    let frames: Vec<Vec<i32>> = racers
        .iter_mut()
        .map(|r| std::mem::take(&mut r.rec.frames))
        .collect();
    let instinct_block = instinct.map(|inst| ReplayInstinct {
        car: u32::try_from(inst.car).unwrap_or(u32::MAX),
        layer_size: u32::try_from(inst.layer).unwrap_or(u32::MAX),
        commands: inst.commands,
        trace: inst.trace,
    });
    let hash = replay_hash_with(
        SIM_VERSION,
        &normalized,
        &frames,
        &events,
        instinct_block.as_ref(),
    )?;

    let mut incidents: Vec<Incident> = racers
        .iter()
        .flat_map(|r| r.incidents.list.iter().cloned())
        .chain(contact_incidents)
        .collect();
    incidents.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));

    let (classification, fastest_lap) = classify(&racers, &ids, &incidents, winner_t.is_some());
    let result_hash = result_hash(SIM_VERSION, &normalized, &classification, &fastest_lap)?;
    let result = RaceResult {
        sim_version: SIM_VERSION.to_owned(),
        ruleset: request.ruleset.id.clone(),
        track_id: request.track.id.clone(),
        seed: request.seed,
        laps,
        contact: request.contact,
        grid: ids.iter().map(|s| (*s).to_owned()).collect(),
        classification,
        fastest_lap,
        incidents,
        replay_hash: hash.clone(),
        result_hash,
    };
    let replay = request.record_replay.then(|| {
        let frame_count = frames.first().map_or(0, Vec::len) / crate::REPLAY_CHANNEL_COUNT;
        Replay {
            format: ReplayFormat::Gt3Replay1,
            kind: ReplayKind::Race,
            sim_version: SIM_VERSION.to_owned(),
            ruleset: request.ruleset.id.clone(),
            seed: request.seed,
            laps,
            track: track.geometry().clone(),
            dt_s: crate::replay::FRAME_DT_S,
            frame_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
            channels: ReplayChannels,
            cars: replay_cars,
            frames,
            events,
            instinct: instinct_block,
            hash,
        }
    });
    Ok((
        RaceOutput::Result(Box::new(RaceResponse { result, replay })),
        statuses,
    ))
}

/// The body of a running car for the step just taken: at its pose at the start of the step,
/// moving at the step's average velocity and yaw rate (so it reaches the integrator's end pose
/// at the end of the step).
fn path_body(r: &Racer<'_>) -> Body {
    let s = r.start;
    Body {
        x: s.x,
        y: s.y,
        heading: s.heading,
        ux: s.ux,
        uy: s.uy,
        front: r.spec.body_front_m,
        rear: r.spec.body_rear_m,
        half_width: r.spec.body_width_m / 2.0,
        vx: (r.car.x - s.x) / DT,
        vy: (r.car.y - s.y) / DT,
        yaw_rate: wrap_angle(r.car.heading - s.heading) / DT,
        mass: r.spec.mass_kg,
        inertia: r.spec.yaw_inertia_kgm2,
    }
}

/// What other drivers see of car `r` (grid index `i`); `ds_m` is filled per viewer.
fn nearby_view(r: &Racer<'_>, i: usize) -> NearbyCar {
    NearbyCar {
        x: r.car.x,
        y: r.car.y,
        vx: r.car.vx,
        vy: r.car.vy,
        heading: r.car.heading,
        wheelbase_m: r.spec.wheelbase_m,
        track_width_m: r.spec.track_width_m,
        progress_m: r.rec.progress_m(),
        car_index: i,
        body_front_m: r.spec.body_front_m,
        body_rear_m: r.spec.body_rear_m,
        body_width_m: r.spec.body_width_m,
        s_m: r.proj.s_m,
        offset_m: r.proj.offset_m,
        ds_m: 0.0,
        speed_ms: r.car.speed_ms(),
        pace_s: r.driver.planned_lap_s(),
    }
}

fn progress_of(racers: &[Racer<'_>], i: usize) -> f64 {
    racers.get(i).map_or(0.0, |r| r.rec.progress_m())
}

/// `d`, a difference of two distances in `[0, length)`, wrapped into
/// `(-length / 2, length / 2]`.
fn wrapped(d: f64, length: f64) -> f64 {
    if d > length / 2.0 {
        d - length
    } else if d <= -length / 2.0 {
        d + length
    } else {
        d
    }
}

fn event(
    t: f64,
    kind: ReplayEventType,
    car: usize,
    fill: impl FnOnce(&mut ReplayEvent),
) -> ReplayEvent {
    let mut e = ReplayEvent {
        t_s: t,
        kind,
        car: car as u32,
        other_car: None,
        lap: None,
        sector: None,
        time_s: None,
        x: None,
        y: None,
        intensity: None,
        source: None,
    };
    fill(&mut e);
    e
}

/// Calls the car's driver with the car seen at lateral offset `offset_m`.
fn drive(
    r: &mut Racer<'_>,
    track: &TrackModel,
    t0: f64,
    offset_m: f64,
    nearby: &[NearbyCar],
) -> Controls {
    let center = track.point_at(r.proj.s_m);
    let input = DriverInput {
        t_s: t0,
        spec: &r.spec,
        car: &r.car,
        last: &r.last,
        track,
        position: TrackPosition {
            s_m: r.proj.s_m,
            offset_m,
            heading_error_rad: wrap_angle(r.car.heading - center.heading),
            curvature: center.curvature,
            wheels_on_track: r.on_track,
            timing_progress_m: r.rec.progress_m(),
            next_gate: next_gate_view(&r.rec, track, &r.car),
        },
        nearby,
    };
    r.driver.control(&input)
}

/// A stopped car's penalties: track-limits time plus any steward penalty. Without a steward
/// penalty it is the track-limits time exactly.
fn penalties(r: &Racer<'_>) -> f64 {
    let limits = r.rec.penalty_s();
    if r.steward_s > 0.0 {
        r.steward_s + limits
    } else {
        limits
    }
}

/// The flag: car `i` finishes at its crossing at `t`. Its result is fixed here.
fn finish(r: &mut Racer<'_>, i: usize, t: f64, track: &TrackModel, events: &mut Vec<ReplayEvent>) {
    r.status = Status::Finished;
    r.stop_t = t;
    r.rec.close_excursion(t, events);
    r.laps_done = r.rec.laps_completed();
    r.final_progress = f64::from(r.laps_done) * track.length_m();
    r.trail.push((t, r.final_progress));
    r.penalty_s = penalties(r);
    if r.laps_done > 0 {
        let total = t + r.penalty_s;
        let lap = r.laps_done;
        events.push(event(t, ReplayEventType::Finish, i, |e| {
            e.lap = Some(lap);
            e.time_s = Some(total);
        }));
    }
    // Park on the side away from the racing line here.
    let line = r.driver.line_offset_m(track, r.proj.s_m);
    let side = if line > 0.0 { -1.0 } else { 1.0 };
    r.park_offset = side * r.park_offset.abs();
    r.rec.add_flags(replay_flags::FINISHED);
}

/// Car `i` retires at `t` and stops where it is.
fn retire(r: &mut Racer<'_>, i: usize, t: f64, events: &mut Vec<ReplayEvent>) {
    r.status = Status::Retired;
    r.stop_t = t;
    r.rec.close_excursion(t, events);
    r.laps_done = r.rec.laps_completed();
    r.final_progress = r.rec.progress_m();
    r.trail.push((t, r.final_progress));
    r.penalty_s = penalties(r);
    let lap = r.laps_done + 1;
    events.push(event(t, ReplayEventType::Retire, i, |e| e.lap = Some(lap)));
    r.car.vx = 0.0;
    r.car.vy = 0.0;
    r.car.yaw_rate = 0.0;
    r.controls = Controls::default();
    r.rec.add_flags(replay_flags::RETIRED);
}

/// Records the step's contacts: flags, episodes, events, incidents, and each car's last contact.
fn record_contacts(
    racers: &mut [Racer<'_>],
    solver: &Solver,
    t0: f64,
    ids: &[&str],
    episodes: &mut [Episode],
    events: &mut Vec<ReplayEvent>,
    incidents: &mut Vec<Incident>,
) {
    let n = racers.len();
    let id = |k: usize| ids.get(k).copied().unwrap_or("");
    for touch in solver.touches() {
        let contact::Touch {
            i,
            j,
            tau,
            dv,
            approach,
            point,
            closing,
            ..
        } = *touch;
        let t = t0 + tau * DT;
        let intensity = (dv / CONTACT_FULL_INTENSITY_MS).clamp(0.0, 1.0);
        for (me, other) in [(i, j), (j, i)] {
            if let Some(r) = racers.get_mut(me) {
                r.rec.add_flags(replay_flags::CONTACT);
                r.incidents.last_contact = Some((t, id(other).to_owned()));
            }
        }
        let Some(ep) = episodes.get_mut(i * n + j) else {
            continue;
        };
        let new_episode = ep.event.is_none() || t - ep.last_t > INCIDENT_MERGE_S;
        ep.last_t = t;
        if !new_episode {
            if let Some(e) = ep.event.and_then(|idx| events.get_mut(idx)) {
                e.intensity = Some(e.intensity.unwrap_or(0.0).max(intensity));
            }
            continue;
        }
        // Who drove into whom: the car whose contact point moved faster toward the other.
        let (striker, struck) = if approach[0] >= approach[1] {
            (i, j)
        } else {
            (j, i)
        };
        ep.event = Some(events.len());
        events.push(event(t, ReplayEventType::Contact, striker, |e| {
            e.other_car = Some(struck as u32);
            e.x = Some(point[0]);
            e.y = Some(point[1]);
            e.intensity = Some(intensity);
        }));
        let (Some(rs), Some(rt)) = (racers.get(striker), racers.get(struck)) else {
            continue;
        };
        // Each body where it was at the contact.
        let at = |k: usize, r: &Racer<'_>| {
            solver
                .motion(k)
                .map_or_else(|| Body::of(&r.spec, &r.car), |m| m.at(tau, DT))
        };
        let part_s = at(striker, rs).part_at(point);
        let part_t = at(struck, rt).part_at(point);
        let p = rs.rec.progress_m();
        let lap = rs.incidents.lap_at(p);
        let s = rs.incidents.s_at(p);
        incidents.push(Incident {
            t_s: round_to(t, 3),
            lap,
            s_m: round_to(s, 2),
            kind: IncidentType::Contact,
            car_id: Some(id(striker).to_owned()),
            other_car_id: Some(id(struck).to_owned()),
            detail: Some(format!(
                "{} of {} into the {} of {}, closing at {:.1} m/s",
                part_s,
                id(striker),
                part_t,
                id(struck),
                closing
            )),
        });
    }
}

/// Updates the running order of every pair of running cars and records overtakes: a change of
/// order by timing progress that holds for [`OVERTAKE_HOLD_S`]. Checked every step; equal
/// progress interrupts a pending change. When one of the pair finishes or retires, a pending
/// change that had held until then counts, and the pair is settled.
fn update_order(
    racers: &mut [Racer<'_>],
    order: &mut [Order],
    t: f64,
    events: &mut Vec<ReplayEvent>,
) {
    let n = racers.len();
    let mut found: Vec<(f64, usize, usize)> = Vec::new();
    for i in 0..n {
        for j in (i + 1)..n {
            let (Some(a), Some(b)) = (racers.get(i), racers.get(j)) else {
                continue;
            };
            let Some(o) = order.get_mut(i * n + j) else {
                continue;
            };
            let pass = if a.status != Status::Running || b.status != Status::Running {
                let stop = [a, b]
                    .iter()
                    .filter(|r| r.status != Status::Running)
                    .map(|r| r.stop_t)
                    .fold(f64::INFINITY, f64::min);
                o.settle(stop)
            } else {
                o.observe(a.rec.progress_m(), b.rec.progress_m(), t)
            };
            if let Some((since, first_passed)) = pass {
                found.push(if first_passed {
                    (since, i, j)
                } else {
                    (since, j, i)
                });
            }
        }
    }
    for (since, passer, passed) in found {
        if let Some(r) = racers.get_mut(passer) {
            r.overtakes += 1;
        }
        events.push(event(since, ReplayEventType::Overtake, passer, |e| {
            e.other_car = Some(passed as u32);
        }));
    }
}

/// The classification (SIM_API.md "Classification order") and the race's fastest lap.
/// `flag` is whether any car completed the race distance; without it there is no winner and
/// no gap.
fn classify(
    racers: &[Racer<'_>],
    ids: &[&str],
    incidents: &[Incident],
    flag: bool,
) -> (Vec<Classification>, Option<FastestLap>) {
    struct Row {
        grid: usize,
        laps: u32,
        total: f64,
        progress: f64,
    }
    let mut rows: Vec<Row> = racers
        .iter()
        .enumerate()
        .map(|(grid, r)| {
            let on_track = if r.laps_done == 0 {
                0.0
            } else if r.status == Status::Finished {
                r.stop_t
            } else {
                r.last_crossing_t
            };
            Row {
                grid,
                laps: r.laps_done,
                total: on_track + r.penalty_s,
                progress: r.final_progress,
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        b.laps
            .cmp(&a.laps)
            .then(a.total.total_cmp(&b.total))
            .then(b.progress.total_cmp(&a.progress))
            .then(a.grid.cmp(&b.grid))
    });
    let winner = rows.first().filter(|_| flag).map(|r| (r.laps, r.total));
    let mut out = Vec::with_capacity(rows.len());
    for (pos, row) in rows.iter().enumerate() {
        let Some(r) = racers.get(row.grid) else {
            continue;
        };
        let id = ids.get(row.grid).copied().unwrap_or("");
        let best = r
            .laps
            .iter()
            .filter(|l| !l.2 && l.1 > 0.0)
            .map(|l| l.1)
            .min_by(f64::total_cmp);
        let penalty = r.penalty_s;
        let gap = match winner {
            Some((laps, total)) if pos > 0 && row.laps == laps => {
                Some(round_to((row.total - total).max(0.0), 3))
            }
            _ => None,
        };
        let count = incidents
            .iter()
            .filter(|inc| {
                inc.car_id.as_deref() == Some(id) || inc.other_car_id.as_deref() == Some(id)
            })
            .count();
        out.push(Classification {
            position: (pos + 1) as u32,
            car_id: id.to_owned(),
            status: if r.status == Status::Finished {
                RunStatus::Finished
            } else {
                RunStatus::Dnf
            },
            grid_position: (row.grid + 1) as u32,
            laps_completed: row.laps,
            total_time_s: round_to(row.total, 3),
            penalty_s: (penalty > 0.0).then(|| round_to(penalty, 3)),
            gap_s: gap,
            best_lap_s: best.map(|b| round_to(b, 3)),
            top_speed_kph: round_to(r.top_speed * 3.6, 2),
            incident_count: u32::try_from(count).unwrap_or(u32::MAX),
            overtakes: Some(r.overtakes),
        });
    }
    // Fastest lap: the quickest lap within track limits of the whole race; ties to the earlier
    // car in grid order.
    let mut fastest: Option<(f64, usize, u32)> = None;
    for (grid, r) in racers.iter().enumerate() {
        for &(lap, time, flagged) in &r.laps {
            if !flagged && time > 0.0 && fastest.is_none_or(|f| time < f.0) {
                fastest = Some((time, grid, lap));
            }
        }
    }
    let fastest_lap = fastest.map(|(time, grid, lap)| FastestLap {
        car_id: ids.get(grid).copied().unwrap_or("").to_owned(),
        lap,
        time_s: round_to(time, 3),
    });
    (out, fastest_lap)
}

/// The time at which a car's timing progress first reached `p`, interpolated linearly between
/// its trail points (`points` in time order, progress never decreasing). `None` if it never
/// did, including a car that started further up the road than `p`.
fn time_at_progress(points: impl Iterator<Item = (f64, f64)>, p: f64) -> Option<f64> {
    let mut prev: Option<(f64, f64)> = None;
    for (t, q) in points {
        if q >= p {
            return match prev {
                None => (q == p).then_some(t),
                Some((t0, q0)) if q > q0 => Some(t0 + (t - t0) * (p - q0) / (q - q0)),
                Some(_) => Some(t),
            };
        }
        prev = Some((t, q));
    }
    None
}

/// The race at the start of the step at time `t` (SIM_API.md `RaceStatus`): every car in grid
/// order. A pure function of the state so far, so it is the same whether or not the race runs
/// on. `instinct` is the instinct car and the command in force for the step at `t`.
fn race_status(
    racers: &[Racer<'_>],
    ids: &[&str],
    contacts: &[Incident],
    instinct: Option<(usize, Command)>,
    t: f64,
) -> RaceStatus {
    // Progress: timing progress while running, frozen at the flag or at retirement.
    let progress = |r: &Racer<'_>| {
        if r.status == Status::Running {
            r.rec.progress_m()
        } else {
            r.final_progress
        }
    };
    // When the car was at that progress: now, or for a finished car its crossing.
    let here_t = |r: &Racer<'_>| {
        if r.status == Status::Finished {
            r.stop_t
        } else {
            t
        }
    };
    let finished_t = |r: &Racer<'_>| {
        if r.status == Status::Finished {
            r.stop_t
        } else {
            f64::INFINITY
        }
    };
    // Running order by progress; equal progress by who got there first among finished cars,
    // then grid order.
    let mut order: Vec<usize> = (0..racers.len()).collect();
    order.sort_by(|&a, &b| match (racers.get(a), racers.get(b)) {
        (Some(ra), Some(rb)) => progress(rb)
            .total_cmp(&progress(ra))
            .then(finished_t(ra).total_cmp(&finished_t(rb)))
            .then(a.cmp(&b)),
        _ => a.cmp(&b),
    });
    let mut position = vec![0usize; racers.len()];
    for (pos, &i) in order.iter().enumerate() {
        if let Some(p) = position.get_mut(i) {
            *p = pos;
        }
    }
    // The gap from the car behind to the car ahead: the time since the car ahead was where the
    // car behind is now.
    let gap = |ahead: usize, behind: usize| -> Option<f64> {
        let (ra, rb) = (racers.get(ahead)?, racers.get(behind)?);
        let now = (ra.status == Status::Running).then(|| (t, ra.rec.progress_m()));
        let t_ahead = time_at_progress(ra.trail.iter().copied().chain(now), progress(rb))?;
        Some(round_to((here_t(rb) - t_ahead).max(0.0), 3))
    };
    let cars = racers
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let id = ids.get(i).copied().unwrap_or("");
            let pos = position.get(i).copied().unwrap_or(0);
            let ahead = pos.checked_sub(1).and_then(|p| order.get(p)).copied();
            let behind = order.get(pos + 1).copied();
            let best = r
                .laps
                .iter()
                .filter(|l| !l.2 && l.1 > 0.0)
                .map(|l| l.1)
                .min_by(f64::total_cmp);
            let count = |kind: IncidentType| {
                let n = r
                    .incidents
                    .list
                    .iter()
                    .filter(|inc| inc.kind == kind)
                    .count();
                u32::try_from(n).unwrap_or(u32::MAX)
            };
            let contact = contacts
                .iter()
                .filter(|inc| {
                    inc.car_id.as_deref() == Some(id) || inc.other_car_id.as_deref() == Some(id)
                })
                .count();
            let wear = |a: usize, b: usize| {
                let w = r.car.wear.get(a).copied().unwrap_or(0.0)
                    + r.car.wear.get(b).copied().unwrap_or(0.0);
                round_to(w / 2.0 * 100.0, 2)
            };
            RaceStatusCar {
                car_id: id.to_owned(),
                position: u32::try_from(pos + 1).unwrap_or(u32::MAX),
                lap: if r.status == Status::Running {
                    r.rec.laps_completed()
                } else {
                    r.laps_done
                },
                progress_m: round_to(progress(r), 3),
                gap_ahead_s: ahead.and_then(|a| gap(a, i)),
                gap_behind_s: behind.and_then(|b| gap(i, b)),
                last_lap_s: r.laps.last().map(|l| round_to(l.1, 3)),
                best_lap_s: best.map(|b| round_to(b, 3)),
                tire_wear_pct: AxleWear {
                    front: wear(0, 1),
                    rear: wear(2, 3),
                },
                finished: r.status == Status::Finished,
                retired: r.status == Status::Retired,
                incidents: StatusIncidents {
                    contact: u32::try_from(contact).unwrap_or(u32::MAX),
                    spin: count(IncidentType::Spin),
                    off_track: count(IncidentType::OffTrack),
                    penalty: count(IncidentType::TrackLimits),
                },
                command: instinct.and_then(|(car, command)| (car == i).then_some(command)),
            }
        })
        .collect();
    RaceStatus { t_s: t, cars }
}

/// `result_hash` from SIM_API.md.
fn result_hash<R: Serialize>(
    sim_version: &str,
    normalized: &R,
    classification: &[Classification],
    fastest: &Option<FastestLap>,
) -> Result<String, SimError> {
    let request = to_json(normalized)?;
    let classification = to_json(classification)?;
    let fastest = to_json(fastest)?;
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"gt3-result-1\n");
    bytes.extend_from_slice(sim_version.as_bytes());
    bytes.push(b'\n');
    bytes.extend_from_slice(request.as_bytes());
    bytes.push(b'\n');
    bytes.extend_from_slice(classification.as_bytes());
    bytes.extend_from_slice(fastest.as_bytes());
    Ok(sha256_hex(&bytes))
}

fn to_json<T: Serialize + ?Sized>(value: &T) -> Result<String, SimError> {
    serde_json::to_string(value)
        .map_err(|err| SimError::internal(format!("cannot serialize: {err}")))
}
