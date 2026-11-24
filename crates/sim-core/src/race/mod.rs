//! `run_race`: 2 to 12 cars from a standing grid start, the standard driver in every car,
//! contact, slipstream, the finish rule, classification, the replay, and both hashes.
//! PHYSICS.md section 15 describes every rule and number.
//!
//! **Car order.** Everything that loops over cars does so in grid order (the request's `cars`
//! order, pole first), and every pair loop visits `(i, j)` with `i < j` in that order. Each step
//! runs in fixed phases: every driver sees the same start-of-step snapshot of the field; then
//! every car is stepped; then contact is resolved; then timing. Events within a step are put in
//! time order at the end with a stable sort, so equal times keep car order.

pub mod contact;
pub mod grid;
mod incidents;
pub mod slipstream;
pub mod standin;
#[cfg(test)]
mod tests;

use serde::Serialize;

use crate::driver::{Driver, DriverInput, NearbyCar, RacingLine, TrackPosition};
use crate::hash::sha256_hex;
use crate::math::{cos, round_to, sin, wrap_angle};
use crate::replay::{CarRecorder, FRAME_HZ, GateSide, replay_hash, wheels_on_track_at};
use crate::rng::Rng;
use crate::time_trial::{
    INCIDENT_MERGE_S, NO_PROGRESS_MIN_M, NO_PROGRESS_WINDOW_S, SECONDS_PER_LAP_LIMIT,
    next_gate_view,
};
use crate::track::{Projection, TrackModel};
use crate::validate::check_ruleset;
use crate::vehicle::{AirScale, CarState, Controls, STEP_HZ, StepOutput};
use crate::{
    CarSpec, Classification, FastestLap, Incident, IncidentType, RaceCar, RaceRequest,
    RaceResponse, RaceResult, RacingComponent, Replay, ReplayChannels, ReplayEvent,
    ReplayEventType, ReplayFormat, ReplayKind, Ruleset, RunStatus, SIM_VERSION, SimError, Track,
    replay_flags,
};

use contact::Body;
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
}

impl RaceDriver for Driver {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        Driver::control(self, input)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        let i = (track.wrap_s(s_m) / track.ds_m()).round();
        self.plan_at(if i > 0.0 { i as usize } else { 0 }).0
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

/// The request as it enters both hashes: defaults filled in, `record_replay` removed, struct
/// field order.
#[derive(Serialize)]
struct NormalizedRace<'a> {
    cars: &'a [RaceCar],
    ruleset: &'a Ruleset,
    track: &'a Track,
    laps: u32,
    seed: u32,
    contact: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Status {
    Running,
    Finished,
    Retired,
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
    /// Laps completed and timing progress when the car finished or retired.
    laps_done: u32,
    final_progress: f64,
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
}

/// What every driver may see of a car at the start of a step.
#[derive(Debug, Clone, Copy)]
struct View {
    running: bool,
    s: f64,
    nearby: NearbyCar,
    wake: WakeCar,
}

/// A crossing of the start line inside a step.
#[derive(Debug, Clone, Copy)]
struct Crossing {
    t: f64,
    car: usize,
    /// Laps completed after it (0 for a grid car's first crossing).
    laps: u32,
    /// Lap time and whether the lap was beyond track limits, for a lap-completing crossing.
    lap_time: Option<(f64, bool)>,
}

/// A contact episode between two cars.
#[derive(Debug, Clone, Copy, Default)]
struct Episode {
    last_t: f64,
    event: Option<usize>,
    touching: bool,
}

/// The running order of a pair of cars, for overtakes.
#[derive(Debug, Clone, Copy, Default)]
struct Order {
    /// The lower-indexed car is ahead.
    first_ahead: bool,
    pending_since: Option<f64>,
}

/// Runs a race with any drivers: `make` builds each car's driver. Everything else (grid,
/// contact, slipstream, timing, finish, classification, replay, hashes) is `run_race`'s. For
/// tests and driver development.
pub fn run_race_with(
    request: &RaceRequest,
    make: &mut MakeDriver<'_>,
) -> Result<RaceResponse, SimError> {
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

    // The grid: the pole side is the racing line's side at the start line.
    let pole_line = drivers
        .first()
        .map_or(0.0, |d| d.line_offset_m(&track, 0.0));
    let pole_side = if pole_line < -0.05 { -1.0 } else { 1.0 };
    let spec_refs: Vec<&CarSpec> = specs.iter().collect();
    let slots = grid::slots(&track, &request.ruleset, &spec_refs, pole_side)?;

    let window = (NO_PROGRESS_WINDOW_S * STEP_HZ).round() as usize;
    let mut racers: Vec<Racer<'_>> = Vec::with_capacity(n);
    for (i, ((spec, driver), slot)) in specs.into_iter().zip(drivers).zip(&slots).enumerate() {
        let car = CarState::new(&spec, slot.x, slot.y, slot.heading, 0.0);
        let rec = CarRecorder::on_grid(i as u32, &track, slot.x, slot.y, slot.distance_m)
            .with_track_limits(spec.track_width_m / 2.0, spec.track_limits_penalty_s);
        let proj = track.project_near(slot.x, slot.y, length - slot.distance_m);
        let on_track = wheels_on_track_at(&track, &spec, &car, &proj);
        let car_id = request.cars.get(i).map_or("", |c| c.car_id.as_str());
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
    }];
    for r in &mut racers {
        r.rec
            .record_frame(&track, &r.car, Controls::default(), 0.0, 1);
    }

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
    let mut views: Vec<View> = Vec::with_capacity(n);
    let mut nearby: Vec<(f64, usize, NearbyCar)> = Vec::with_capacity(n);
    let mut nearby_cars: Vec<NearbyCar> = Vec::with_capacity(n);
    let mut step_events: Vec<ReplayEvent> = Vec::new();
    let mut crossings: Vec<Crossing> = Vec::new();
    let mut over = false;
    let mut k: u64 = 0;
    loop {
        let t0 = k as f64 / STEP_HZ;
        let t1 = (k + 1) as f64 / STEP_HZ;

        // 1. The start-of-step snapshot.
        views.clear();
        for r in &racers {
            let (ux, uy) = (cos(r.car.heading), sin(r.car.heading));
            views.push(View {
                running: r.status == Status::Running,
                s: r.proj.s_m,
                nearby: nearby_view(r),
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
                            nearby.push((ds.abs(), j, v.nearby));
                        }
                    }
                    nearby.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                    nearby_cars.clear();
                    nearby_cars.extend(nearby.iter().map(|e| e.2));
                    let offset = r.proj.offset_m;
                    let mut c = drive(r, &track, t0, offset, &nearby_cars);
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

        // 3. Slipstream, from the same snapshot: the strongest wake of any running car.
        for (i, r) in racers.iter_mut().enumerate() {
            r.wake = 0.0;
            r.air = AirScale::CLEAN;
            if r.status != Status::Running {
                continue;
            }
            let Some(me) = views.get(i) else { continue };
            for (j, v) in views.iter().enumerate() {
                if j != i && v.running {
                    r.wake = r.wake.max(slipstream::wake(&v.wake, &me.wake, &racing));
                }
            }
            r.air = slipstream::air_for(r.wake, &racing);
            if r.wake > slipstream::FLAG_THRESHOLD {
                r.rec.add_flags(replay_flags::IN_SLIPSTREAM);
            }
        }

        // 4. Physics.
        for r in &mut racers {
            if r.status == Status::Retired || r.parked {
                continue;
            }
            r.last = r.car.step_in_air(&r.spec, r.controls, r.on_track, r.air);
            if !r.car.is_finite() {
                return Err(SimError::internal(format!(
                    "a car state became non-finite at t = {t1:.4} s"
                )));
            }
        }

        // 5. Contact between running cars.
        if request.contact {
            resolve_contacts(
                &mut racers,
                &racing,
                t1,
                &ids,
                &mut episodes,
                &mut events,
                &mut contact_incidents,
            );
        }

        // 6. Timing.
        crossings.clear();
        for (i, r) in racers.iter_mut().enumerate() {
            if r.status == Status::Retired || r.parked {
                continue;
            }
            step_events.clear();
            r.rec
                .after_step(&track, &r.car, &r.last, t0, t1, &mut step_events);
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
            let speed = r.last.speed_ms;
            r.top_speed = r.top_speed.max(speed);
            let p1 = r.rec.progress_m();
            let mut spun = false;
            for e in &step_events {
                match e.kind {
                    ReplayEventType::Lap => {
                        let lap = e.lap.unwrap_or(0);
                        let time = e.time_s.unwrap_or(0.0);
                        let flagged = r.rec.flagged_laps().contains(&lap);
                        r.laps.push((lap, time, flagged));
                        r.last_crossing_t = e.t_s;
                        crossings.push(Crossing {
                            t: e.t_s,
                            car: i,
                            laps: lap,
                            lap_time: Some((time, flagged)),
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
            if let Some(tc) = r.rec.take_first_crossing() {
                crossings.push(Crossing {
                    t: tc,
                    car: i,
                    laps: 0,
                    lap_time: None,
                });
            }
            for (t, _, gate_s, lap) in r.rec.take_breaches() {
                r.incidents
                    .track_limits(t, lap, gate_s, r.spec.track_limits_penalty_s);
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

        // 7. Crossings in time order: the race's fastest lap, the winner, and the flag.
        crossings.sort_by(|a, b| a.t.total_cmp(&b.t).then(a.car.cmp(&b.car)));
        for c in &crossings {
            let Some(r) = racers.get_mut(c.car) else {
                continue;
            };
            if let Some((time, flagged)) = c.lap_time
                && !flagged
                && race_best.is_none_or(|best| time < best)
            {
                race_best = Some(time);
                events.push(event(c.t, ReplayEventType::FastestLap, c.car, |e| {
                    e.lap = Some(c.laps);
                    e.time_s = Some(time);
                }));
            }
            if r.status != Status::Running {
                continue;
            }
            let flag = match winner_t {
                None => c.laps >= laps,
                Some(w) => c.t >= w,
            };
            if flag {
                winner_t.get_or_insert(c.t);
                finish(r, c.car, c.t, &track, &mut events);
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

        // 9. Overtakes, and frames.
        k += 1;
        if k.is_multiple_of(STEPS_PER_FRAME) {
            update_order(&mut racers, &mut order, t1, &mut events);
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

    // Events in time order (stable: equal times keep the order they were produced in).
    events.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));

    let normalized = NormalizedRace {
        cars: &request.cars,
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
    let hash = replay_hash(SIM_VERSION, &normalized, &frames, &events)?;

    let mut incidents: Vec<Incident> = racers
        .iter()
        .flat_map(|r| r.incidents.list.iter().cloned())
        .chain(contact_incidents)
        .collect();
    incidents.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));

    let (classification, fastest_lap) = classify(&racers, &ids, &incidents);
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
            format: ReplayFormat::PaddockReplay1,
            kind: ReplayKind::Race,
            sim_version: SIM_VERSION.to_owned(),
            ruleset: request.ruleset.id.clone(),
            seed: request.seed,
            laps,
            track: track.geometry().clone(),
            dt_s: crate::replay::FRAME_DT_S,
            frame_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
            channels: ReplayChannels,
            cars: request.cars.clone(),
            frames,
            events,
            hash,
        }
    });
    Ok(RaceResponse { result, replay })
}

/// Radius of the circle around the CG that contains the body, m.
fn body_reach(spec: &CarSpec) -> f64 {
    crate::math::hypot(
        spec.body_front_m.max(spec.body_rear_m),
        spec.body_width_m / 2.0,
    )
}

/// What other drivers see of car `r`.
// Fields the driver interface may gain later start at their defaults.
#[allow(clippy::needless_update)]
fn nearby_view(r: &Racer<'_>) -> NearbyCar {
    NearbyCar {
        x: r.car.x,
        y: r.car.y,
        vx: r.car.vx,
        vy: r.car.vy,
        heading: r.car.heading,
        wheelbase_m: r.spec.wheelbase_m,
        track_width_m: r.spec.track_width_m,
        progress_m: r.rec.progress_m(),
        ..NearbyCar::default()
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

/// The flag: car `i` finishes at its crossing at `t`.
fn finish(r: &mut Racer<'_>, i: usize, t: f64, track: &TrackModel, events: &mut Vec<ReplayEvent>) {
    r.status = Status::Finished;
    r.stop_t = t;
    r.rec.close_excursion(t, events);
    r.laps_done = r.rec.laps_completed();
    r.final_progress = r.rec.progress_m();
    if r.laps_done > 0 {
        let total = t + r.rec.penalty_s();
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
    let lap = r.laps_done + 1;
    events.push(event(t, ReplayEventType::Retire, i, |e| e.lap = Some(lap)));
    r.car.vx = 0.0;
    r.car.vy = 0.0;
    r.car.yaw_rate = 0.0;
    r.controls = Controls::default();
    r.rec.add_flags(replay_flags::RETIRED);
}

/// Detects and resolves contact between running cars, and records contact episodes.
#[allow(clippy::too_many_arguments)]
fn resolve_contacts(
    racers: &mut [Racer<'_>],
    racing: &RacingComponent,
    t: f64,
    ids: &[&str],
    episodes: &mut [Episode],
    events: &mut Vec<ReplayEvent>,
    incidents: &mut Vec<Incident>,
) {
    let n = racers.len();
    // Broad phase: sweep and prune on x over each car's bounding circle, in grid order.
    let mut spans: Vec<(f64, f64, usize)> = racers
        .iter()
        .enumerate()
        .filter(|(_, r)| r.status == Status::Running)
        .map(|(i, r)| {
            let reach = body_reach(&r.spec) + 0.5;
            (r.car.x - reach, r.car.x + reach, i)
        })
        .collect();
    spans.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.2.cmp(&b.2)));
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for (a, sa) in spans.iter().enumerate() {
        for sb in spans.iter().skip(a + 1) {
            if sb.0 > sa.1 {
                break;
            }
            let (i, j) = if sa.2 < sb.2 {
                (sa.2, sb.2)
            } else {
                (sb.2, sa.2)
            };
            let (Some(ri), Some(rj)) = (racers.get(i), racers.get(j)) else {
                continue;
            };
            let (dx, dy) = (ri.car.x - rj.car.x, ri.car.y - rj.car.y);
            let limit = body_reach(&ri.spec) + body_reach(&rj.spec) + 0.5;
            if dx * dx + dy * dy <= limit * limit {
                pairs.push((i, j));
            }
        }
    }
    for e in episodes.iter_mut() {
        e.touching = false;
    }
    if pairs.is_empty() {
        return;
    }
    pairs.sort_unstable();

    // Narrow phase on bodies.
    let mut bodies: Vec<Option<Body>> = vec![None; n];
    for &(i, j) in &pairs {
        for idx in [i, j] {
            if let (Some(slot), Some(r)) = (bodies.get_mut(idx), racers.get(idx))
                && slot.is_none()
            {
                *slot = Some(Body::of(&r.spec, &r.car));
            }
        }
    }
    let touched = contact::solve(
        &mut bodies,
        &pairs,
        racing.contact_restitution,
        racing.contact_friction,
    );
    for (r, body) in racers.iter_mut().zip(&bodies) {
        if let Some(b) = body {
            b.write_to(&mut r.car);
        }
    }

    // Episodes, events, and incidents.
    for contact::Touch {
        i,
        j,
        dv,
        approach,
        point,
        closing,
    } in touched
    {
        let intensity = (dv / CONTACT_FULL_INTENSITY_MS).clamp(0.0, 1.0);
        for idx in [i, j] {
            if let Some(r) = racers.get_mut(idx) {
                r.rec.add_flags(replay_flags::CONTACT);
            }
        }
        let Some(ep) = episodes.get_mut(i * n + j) else {
            continue;
        };
        ep.touching = true;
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
        let id = |k: usize| ids.get(k).copied().unwrap_or("");
        let (Some(rs), Some(rt)) = (racers.get(striker), racers.get(struck)) else {
            continue;
        };
        let part_s = Body::of(&rs.spec, &rs.car).part_at(point);
        let part_t = Body::of(&rt.spec, &rt.car).part_at(point);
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
        for (me, other) in [(striker, struck), (struck, striker)] {
            if let Some(r) = racers.get_mut(me) {
                r.incidents.last_contact = Some((t, id(other).to_owned()));
            }
        }
    }
}

/// Updates the running order of every pair of running cars and records overtakes: a change of
/// order by timing progress that holds for [`OVERTAKE_HOLD_S`].
fn update_order(
    racers: &mut [Racer<'_>],
    order: &mut [Order],
    t: f64,
    events: &mut Vec<ReplayEvent>,
) {
    let n = racers.len();
    let mut passes: Vec<(f64, usize, usize)> = Vec::new();
    for i in 0..n {
        for j in (i + 1)..n {
            let (Some(a), Some(b)) = (racers.get(i), racers.get(j)) else {
                continue;
            };
            let Some(o) = order.get_mut(i * n + j) else {
                continue;
            };
            if a.status != Status::Running || b.status != Status::Running {
                o.pending_since = None;
                continue;
            }
            let (pa, pb) = (a.rec.progress_m(), b.rec.progress_m());
            if pa == pb {
                continue;
            }
            let first_ahead = pa > pb;
            if first_ahead == o.first_ahead {
                o.pending_since = None;
                continue;
            }
            let since = *o.pending_since.get_or_insert(t);
            if t - since >= OVERTAKE_HOLD_S {
                o.first_ahead = first_ahead;
                o.pending_since = None;
                let (passer, passed) = if first_ahead { (i, j) } else { (j, i) };
                passes.push((since, passer, passed));
            }
        }
    }
    for (since, passer, passed) in passes {
        if let Some(r) = racers.get_mut(passer) {
            r.overtakes += 1;
        }
        events.push(event(since, ReplayEventType::Overtake, passer, |e| {
            e.other_car = Some(passed as u32);
        }));
    }
}

/// The classification (SIM_API.md "Classification order") and the race's fastest lap.
fn classify(
    racers: &[Racer<'_>],
    ids: &[&str],
    incidents: &[Incident],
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
                total: on_track + r.rec.penalty_s(),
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
    let leader = rows.first().map(|r| (r.laps, r.total));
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
        let penalty = r.rec.penalty_s();
        let gap = match leader {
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
    bytes.extend_from_slice(b"paddock-result-1\n");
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
