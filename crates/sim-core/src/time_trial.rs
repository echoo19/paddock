//! `run_time_trial`: one car, the standard driver, the timing rule, the DNF rules, the replay,
//! and the telemetry. PHYSICS.md section 14 describes every number.

use serde::Serialize;

use crate::driver::{self, Driver, DriverInput, TrackPosition};
use crate::math::{round_to, wrap_angle};
use crate::replay::{CarRecorder, FRAME_HZ, replay_hash};
use crate::track::TrackModel;
use crate::validate::check_ruleset;
use crate::vehicle::{CarState, Controls, STEP_HZ, StepOutput};
use crate::{
    CarSpec, CornerTelemetry, Design, Incident, IncidentType, LapTelemetry, PeakG, PerWheel,
    RaceCar, Replay, ReplayChannels, ReplayEvent, ReplayEventType, ReplayFormat, ReplayKind,
    Ruleset, RunStatus, SIM_VERSION, SimError, Telemetry, TimeTrialRequest, TimeTrialResponse,
    Trace, Track, replay_flags,
};

/// A run stops after this many simulated seconds per lap requested.
pub const SECONDS_PER_LAP_LIMIT: f64 = 300.0;
/// A car whose timing progress has not grown by [`NO_PROGRESS_MIN_M`] in this long retires.
pub const NO_PROGRESS_WINDOW_S: f64 = 20.0;
pub const NO_PROGRESS_MIN_M: f64 = 1.0;
/// Time constant of the filter on accelerations for peak g and the trace, s.
pub const ACCEL_FILTER_S: f64 = 0.1;
/// Lockup, wheelspin, off-track, and cut episodes separated by less than this are one
/// incident, s.
pub const INCIDENT_MERGE_S: f64 = 0.5;
/// A car slower than this for [`STALL_TIME_S`] has stalled.
pub const STALL_SPEED_MS: f64 = 1.0;
pub const STALL_TIME_S: f64 = 3.0;
/// Uncredited distance must grow this far above its lowest recent value to count as cutting
/// the track, m. Smaller wobbles come from projecting onto the 2 m centerline polyline on the
/// inside of bends and even out within a sample.
pub const CUT_MIN_M: f64 = 2.0;

const STEPS_PER_FRAME: u64 = (STEP_HZ as u64) / (FRAME_HZ as u64);

/// The request as it enters the hash: defaults filled in (`car_id`, `name` resolved),
/// `record_replay` removed, struct field order.
#[derive(Serialize)]
struct NormalizedTimeTrial<'a> {
    design: &'a Design,
    ruleset: &'a Ruleset,
    track: &'a Track,
    laps: u32,
    seed: u32,
    car_id: &'a str,
    name: &'a str,
}

/// One distance sample of the run, taken each time timing progress passes a multiple of the
/// track's sample spacing.
#[derive(Debug, Clone, Copy)]
struct Sample {
    t: f64,
    speed: f64,
    throttle: f64,
    brake: f64,
    gear: u8,
    lateral_g: f64,
    longitudinal_g: f64,
}

/// A run of steps where a condition held, with gaps shorter than [`INCIDENT_MERGE_S`] merged.
#[derive(Debug, Clone, Default)]
struct Episode {
    open: Option<usize>,
    last_true_t: f64,
}

impl Episode {
    /// Feeds the condition at time `t`. Returns true when a new episode starts.
    fn update(&mut self, condition: bool, t: f64) -> bool {
        if condition {
            let starts = self.open.is_none() || t - self.last_true_t > INCIDENT_MERGE_S;
            self.last_true_t = t;
            if starts {
                self.open = None;
            }
            starts
        } else {
            if self.open.is_some() && t - self.last_true_t > INCIDENT_MERGE_S {
                self.open = None;
            }
            false
        }
    }
}

const WHEEL_LABELS: [&str; 4] = ["front left", "front right", "rear left", "rear right"];

fn wheel_list(mask: [bool; 4]) -> String {
    let names: Vec<&str> = mask
        .iter()
        .zip(WHEEL_LABELS)
        .filter(|(on, _)| **on)
        .map(|(_, name)| name)
        .collect();
    names.join(", ")
}

/// Per-lap numbers gathered while the lap is driven.
#[derive(Debug, Clone)]
struct LapState {
    sectors: Vec<f64>,
    top: f64,
    min: f64,
    cut_m: f64,
}

impl LapState {
    fn new(speed: f64) -> Self {
        LapState {
            sectors: Vec::new(),
            top: speed,
            min: speed,
            cut_m: 0.0,
        }
    }
}

/// Everything the telemetry needs, gathered step by step.
struct Gather {
    length: f64,
    ds: f64,
    samples: Vec<Sample>,
    laps: Vec<(LapTelemetry, bool)>,
    current: LapState,
    incidents: Vec<Incident>,
    lockup: Episode,
    lockup_wheels: [bool; 4],
    spin_wheels: [bool; 4],
    wheelspin: Episode,
    off_track: Episode,
    off_wheels: usize,
    cut: Episode,
    stall_since: Option<f64>,
    stall_reported: bool,
    filtered_ax: f64,
    filtered_ay: f64,
    peak: PeakG,
    top_speed: f64,
    uncredited_floor: f64,
}

impl Gather {
    fn new(track: &TrackModel) -> Self {
        Gather {
            length: track.length_m(),
            ds: track.ds_m(),
            samples: vec![Sample {
                t: 0.0,
                speed: 0.0,
                throttle: 0.0,
                brake: 0.0,
                gear: 1,
                lateral_g: 0.0,
                longitudinal_g: 0.0,
            }],
            laps: Vec::new(),
            current: LapState::new(0.0),
            incidents: Vec::new(),
            lockup: Episode::default(),
            lockup_wheels: [false; 4],
            spin_wheels: [false; 4],
            wheelspin: Episode::default(),
            off_track: Episode::default(),
            off_wheels: 0,
            cut: Episode::default(),
            stall_since: None,
            stall_reported: false,
            filtered_ax: 0.0,
            filtered_ay: 0.0,
            peak: PeakG {
                lateral_g: 0.0,
                braking_g: 0.0,
                accel_g: 0.0,
            },
            top_speed: 0.0,
            uncredited_floor: 0.0,
        }
    }

    fn lap_in_progress(&self, progress: f64) -> u32 {
        u32::try_from((progress / self.length).floor().max(0.0) as u64 + 1).unwrap_or(u32::MAX)
    }

    fn incident(
        &mut self,
        t: f64,
        progress: f64,
        kind: IncidentType,
        detail: Option<String>,
    ) -> usize {
        let s = progress - (progress / self.length).floor() * self.length;
        self.incidents.push(Incident {
            t_s: round_to(t, 3),
            lap: self.lap_in_progress(progress),
            s_m: round_to(s.max(0.0), 2),
            kind,
            car_id: None,
            other_car_id: None,
            detail,
        });
        self.incidents.len() - 1
    }

    fn set_detail(&mut self, index: Option<usize>, detail: String) {
        if let Some(incident) = index.and_then(|i| self.incidents.get_mut(i)) {
            incident.detail = Some(detail);
        }
    }

    /// Accounts for one step from `t0` to `t1` in which timing progress went from `p0` to
    /// `p1`. `new_events` are the replay events the step produced.
    #[allow(clippy::too_many_arguments)]
    fn after_step(
        &mut self,
        spec: &CarSpec,
        car: &CarState,
        out: &StepOutput,
        controls: Controls,
        (t0, t1): (f64, f64),
        (p0, p1): (f64, f64),
        uncredited: f64,
        cg_off_track: bool,
        new_events: &[ReplayEvent],
    ) {
        let g = spec.gravity_ms2;
        let dt = t1 - t0;
        let lag = dt / (ACCEL_FILTER_S + dt);
        self.filtered_ax += lag * (out.ax_body_ms2 - self.filtered_ax);
        self.filtered_ay += lag * (out.ay_body_ms2 - self.filtered_ay);
        let long_g = self.filtered_ax / g;
        let lat_g = self.filtered_ay / g;
        self.peak.lateral_g = self.peak.lateral_g.max(lat_g.abs());
        self.peak.braking_g = self.peak.braking_g.max(-long_g);
        self.peak.accel_g = self.peak.accel_g.max(long_g);
        let speed = out.speed_ms;
        self.top_speed = self.top_speed.max(speed);

        // Distance samples, one per sample spacing of timing progress passed.
        let mut next = self.samples.len();
        while next as f64 * self.ds <= p1 && p1 > p0 {
            let at = next as f64 * self.ds;
            let frac = ((at - p0) / (p1 - p0)).clamp(0.0, 1.0);
            self.samples.push(Sample {
                t: t0 + dt * frac,
                speed,
                throttle: controls.throttle,
                brake: controls.brake,
                gear: out.gear,
                lateral_g: lat_g,
                longitudinal_g: long_g,
            });
            next += 1;
        }

        // Laps and sectors from the replay events.
        for event in new_events {
            match event.kind {
                ReplayEventType::Sector => {
                    self.current.sectors.push(event.time_s.unwrap_or(0.0));
                }
                ReplayEventType::Lap => {
                    let lap = event.lap.unwrap_or(0);
                    let mut sectors = [0.0; 3];
                    for (slot, value) in sectors.iter_mut().zip(&self.current.sectors) {
                        *slot = round_to(*value, 3);
                    }
                    let cut = self.current.cut_m > 0.0;
                    self.laps.push((
                        LapTelemetry {
                            lap,
                            time_s: round_to(event.time_s.unwrap_or(0.0), 3),
                            sectors_s: sectors,
                            top_speed_kph: round_to(self.current.top.max(speed) * 3.6, 2),
                            min_speed_kph: round_to(self.current.min.min(speed) * 3.6, 2),
                            tire_wear_end: per_wheel(car.wear),
                        },
                        cut,
                    ));
                    self.current = LapState::new(speed);
                }
                _ => {}
            }
        }
        self.current.top = self.current.top.max(speed);
        self.current.min = self.current.min.min(speed);

        // Incidents.
        if self.lockup.update(out.lockup, t1) {
            self.lockup_wheels = [false; 4];
            let index = self.incident(t1, p1, IncidentType::Lockup, None);
            self.lockup.open = Some(index);
        }
        if out.lockup {
            for (seen, wheel) in self.lockup_wheels.iter_mut().zip(&out.wheels) {
                *seen |= wheel.locked;
            }
            let detail = wheel_list(self.lockup_wheels);
            self.set_detail(self.lockup.open, detail);
        }
        if self.wheelspin.update(out.wheelspin, t1) {
            self.spin_wheels = [false; 4];
            let index = self.incident(t1, p1, IncidentType::Wheelspin, None);
            self.wheelspin.open = Some(index);
        }
        if out.wheelspin {
            for (seen, wheel) in self.spin_wheels.iter_mut().zip(&out.wheels) {
                *seen |= wheel.spinning;
            }
            let detail = wheel_list(self.spin_wheels);
            self.set_detail(self.wheelspin.open, detail);
        }
        if self.off_track.update(cg_off_track, t1) {
            self.off_wheels = 0;
            let index = self.incident(t1, p1, IncidentType::OffTrack, None);
            self.off_track.open = Some(index);
        }
        if cg_off_track {
            let off = out.wheels.iter().filter(|w| !w.on_track).count();
            self.off_wheels = self.off_wheels.max(off);
            let detail = format!("{} wheels off the track", self.off_wheels);
            self.set_detail(self.off_track.open, detail);
        }
        // Cutting the track: the car's position got ahead of its timing progress by more than
        // CUT_MIN_M beyond the lowest value since the last cut.
        self.uncredited_floor = self.uncredited_floor.min(uncredited);
        let growth = uncredited - self.uncredited_floor;
        let cutting = growth > CUT_MIN_M;
        if self.cut.update(cutting, t1) {
            let index = self.incident(t1, p1, IncidentType::OffTrack, None);
            self.cut.open = Some(index);
        }
        if cutting {
            self.uncredited_floor = uncredited;
            self.current.cut_m += growth;
            let cut = self.current.cut_m;
            self.set_detail(
                self.cut.open,
                format!(
                    "cut the track: {cut:.1} m of centerline not driven, lap not eligible for best"
                ),
            );
        }
        for event in new_events {
            if event.kind == ReplayEventType::Spin {
                self.incident(event.t_s, p1, IncidentType::Spin, None);
            }
        }
        // Stall: slower than STALL_SPEED_MS for STALL_TIME_S.
        if speed < STALL_SPEED_MS {
            let since = *self.stall_since.get_or_insert(t1);
            if !self.stall_reported && t1 - since >= STALL_TIME_S {
                self.stall_reported = true;
                self.incident(
                    since,
                    p1,
                    IncidentType::Stall,
                    Some(format!("below {STALL_SPEED_MS} m/s for {STALL_TIME_S} s")),
                );
            }
        } else {
            self.stall_since = None;
            self.stall_reported = false;
        }
    }
}

fn per_wheel(wear: [f64; 4]) -> PerWheel {
    let [fl, fr, rl, rr] = wear.map(|w| round_to(w.clamp(0.0, 1.0), 4));
    PerWheel { fl, fr, rl, rr }
}

/// Runs a single-car time trial with the standard driver. See SIM_API.md and PHYSICS.md
/// section 14.
pub fn run_time_trial(request: &TimeTrialRequest) -> Result<TimeTrialResponse, SimError> {
    run_with_controller(request, &mut |spec, track, seed| {
        let mut driver = Driver::new(spec, track, seed);
        Box::new(move |input: &DriverInput<'_>| driver.control(input))
    })
}

/// A per-step controller: the [`Driver::control`] signature as a closure.
pub type Controller<'c> = Box<dyn FnMut(&DriverInput<'_>) -> Controls + 'c>;

/// Runs a time trial with any controller instead of the standard driver: for tests and for
/// driver development. `make` builds the controller from the car, the track, and the seed,
/// exactly as [`Driver::new`] is called. Everything else (timing, DNF, replay, telemetry,
/// `theoretical_lap_s` from [`driver::theoretical_lap_s`]) is the same as `run_time_trial`.
pub fn run_with_controller<'c>(
    request: &TimeTrialRequest,
    make: &mut dyn FnMut(&CarSpec, &TrackModel, u32) -> Controller<'c>,
) -> Result<TimeTrialResponse, SimError> {
    request.check().map_err(SimError::invalid_request)?;
    check_ruleset(&request.ruleset)?;
    let spec = CarSpec::new(&request.design, &request.ruleset)?;
    let track = TrackModel::new(&request.track)?;
    let theoretical = driver::theoretical_lap_s(&spec, &track).ok();
    let mut driver = make(&spec, &track, request.seed);

    let laps = request.laps;
    let start = track.start();
    let mut car = CarState::new(&spec, start.x, start.y, start.heading, 0.0);
    let mut recorder = CarRecorder::on_start_line(0);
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
    let mut telemetry = Gather::new(&track);
    let mut last = StepOutput::default();
    let mut controls = Controls::default();
    recorder.record_frame(&track, &car, controls, 0.0, 1);

    let time_limit = SECONDS_PER_LAP_LIMIT * f64::from(laps);
    let mut best_progress = 0.0;
    let mut best_progress_t = 0.0;
    let mut status: Option<RunStatus> = None;
    let mut finish_t = 0.0;
    let mut k: u64 = 0;
    loop {
        let t0 = k as f64 / STEP_HZ;
        let t1 = (k + 1) as f64 / STEP_HZ;
        if status.is_none() {
            let (proj, on_track) = recorder.track_view(&track, &spec, &car);
            let center = track.point_at(proj.s_m);
            let input = DriverInput {
                t_s: t0,
                spec: &spec,
                car: &car,
                last: &last,
                track: &track,
                position: TrackPosition {
                    s_m: proj.s_m,
                    offset_m: proj.offset_m,
                    heading_error_rad: wrap_angle(car.heading - center.heading),
                    curvature: center.curvature,
                    wheels_on_track: on_track,
                    timing_progress_m: recorder.progress_m(),
                },
                nearby: &[],
            };
            controls = driver(&input);
            let out = car.step_on(&spec, controls, on_track);
            if !car.is_finite() {
                return Err(SimError::internal(format!(
                    "the car state became non-finite at t = {t1:.4} s"
                )));
            }
            let p0 = recorder.progress_m();
            let first_new = events.len();
            recorder.after_step(&track, &car, &out, t0, t1, &mut events);
            let p1 = recorder.progress_m();
            let cg_off =
                recorder.track_view(&track, &spec, &car).0.distance_m > track.width_m() / 2.0;
            telemetry.after_step(
                &spec,
                &car,
                &out,
                controls,
                (t0, t1),
                (p0, p1),
                recorder.uncredited_m(),
                cg_off,
                events.get(first_new..).unwrap_or(&[]),
            );
            last = out;

            if recorder.laps_completed() >= laps {
                finish_t = events
                    .iter()
                    .rev()
                    .find(|e| e.kind == ReplayEventType::Lap)
                    .map_or(t1, |e| e.t_s);
                events.push(ReplayEvent {
                    t_s: finish_t,
                    kind: ReplayEventType::Finish,
                    car: 0,
                    other_car: None,
                    lap: Some(laps),
                    sector: None,
                    time_s: Some(finish_t),
                    x: None,
                    y: None,
                    intensity: None,
                });
                status = Some(RunStatus::Finished);
                recorder.add_flags(replay_flags::FINISHED);
            } else {
                if p1 >= best_progress + NO_PROGRESS_MIN_M {
                    best_progress = p1;
                    best_progress_t = t1;
                }
                let stuck = t1 - best_progress_t > NO_PROGRESS_WINDOW_S;
                if stuck || t1 >= time_limit {
                    events.push(ReplayEvent {
                        t_s: t1,
                        kind: ReplayEventType::Retire,
                        car: 0,
                        other_car: None,
                        lap: Some(recorder.laps_completed() + 1),
                        sector: None,
                        time_s: None,
                        x: None,
                        y: None,
                        intensity: None,
                    });
                    status = Some(RunStatus::Dnf);
                    recorder.add_flags(replay_flags::RETIRED);
                }
            }
        } else if status == Some(RunStatus::Finished) {
            // Roll on to the next frame after the line, so the replay shows the finish.
            let (_, on_track) = recorder.track_view(&track, &spec, &car);
            controls = Controls::default();
            last = car.step_on(&spec, controls, on_track);
            recorder.add_flags(replay_flags::FINISHED);
        } else {
            // A retired car stops where it is.
            car.vx = 0.0;
            car.vy = 0.0;
            car.yaw_rate = 0.0;
            controls = Controls::default();
            recorder.add_flags(replay_flags::RETIRED);
        }
        k += 1;
        if k.is_multiple_of(STEPS_PER_FRAME) {
            let steer = controls.steer.clamp(-1.0, 1.0) * spec.max_steer_rad;
            recorder.record_frame(&track, &car, controls, steer, last.gear.max(1));
            if status.is_some() {
                break;
            }
        }
    }

    let status = status.unwrap_or(RunStatus::Dnf);
    let laps_completed = recorder.laps_completed().min(laps);
    let total_time = if laps_completed == 0 {
        0.0
    } else if status == RunStatus::Finished {
        finish_t
    } else {
        events
            .iter()
            .rev()
            .find(|e| e.kind == ReplayEventType::Lap)
            .map_or(0.0, |e| e.t_s)
    };

    let car_id = request.car_id.as_str();
    let name = request.car_name();
    let normalized = NormalizedTimeTrial {
        design: &request.design,
        ruleset: &request.ruleset,
        track: &request.track,
        laps,
        seed: request.seed,
        car_id,
        name,
    };
    let frames = vec![std::mem::take(&mut recorder.frames)];
    let hash = replay_hash(SIM_VERSION, &normalized, &frames, &events)?;

    let telemetry = assemble(
        &telemetry,
        &track,
        request,
        status,
        laps_completed,
        total_time,
        theoretical,
        car.wear,
        &hash,
    );
    let replay = request.record_replay.then(|| {
        let frame_count = frames.first().map_or(0, Vec::len) / crate::REPLAY_CHANNEL_COUNT;
        Replay {
            format: ReplayFormat::PaddockReplay1,
            kind: ReplayKind::TimeTrial,
            sim_version: SIM_VERSION.to_owned(),
            ruleset: request.ruleset.id.clone(),
            seed: request.seed,
            laps,
            track: track.geometry().clone(),
            dt_s: crate::replay::FRAME_DT_S,
            frame_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
            channels: ReplayChannels,
            cars: vec![RaceCar {
                car_id: car_id.to_owned(),
                name: name.to_owned(),
                design: request.design.clone(),
                model: None,
                harness: None,
            }],
            frames,
            events,
            hash: hash.clone(),
        }
    });
    Ok(TimeTrialResponse { telemetry, replay })
}

#[allow(clippy::too_many_arguments)]
fn assemble(
    t: &Gather,
    track: &TrackModel,
    request: &TimeTrialRequest,
    status: RunStatus,
    laps_completed: u32,
    total_time: f64,
    theoretical: Option<f64>,
    wear: [f64; 4],
    hash: &str,
) -> Telemetry {
    // Best lap: fastest completed lap that did not cut the track.
    let best = t
        .laps
        .iter()
        .filter(|(lap, cut)| !cut && lap.time_s > 0.0)
        .min_by(|a, b| a.0.time_s.total_cmp(&b.0.time_s))
        .map(|(lap, _)| (lap.lap, lap.time_s));

    let n = track.sample_count();
    let (corners, trace) = match best {
        Some((lap, _)) => (corners_of(t, track, lap), trace_of(t, track, lap, n)),
        None => (Vec::new(), None),
    };

    let mut incidents = t.incidents.clone();
    incidents.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));

    Telemetry {
        sim_version: SIM_VERSION.to_owned(),
        ruleset: request.ruleset.id.clone(),
        track_id: request.track.id.clone(),
        seed: request.seed,
        laps_requested: request.laps,
        laps_completed,
        status,
        total_time_s: round_to(total_time, 3),
        best_lap_s: best.map(|(_, time)| time),
        theoretical_lap_s: theoretical
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| round_to(v, 3)),
        laps: t.laps.iter().map(|(lap, _)| lap.clone()).collect(),
        top_speed_kph: round_to(t.top_speed * 3.6, 2),
        peak: PeakG {
            lateral_g: round_to(t.peak.lateral_g, 3),
            braking_g: round_to(t.peak.braking_g.max(0.0), 3),
            accel_g: round_to(t.peak.accel_g.max(0.0), 3),
        },
        tire_wear: per_wheel(wear),
        corners,
        reference: None,
        incidents,
        trace,
        replay_hash: hash.to_owned(),
    }
}

/// Corner traversals that belong to `lap` (by apex) and were driven completely.
fn corners_of(t: &Gather, track: &TrackModel, lap: u32) -> Vec<CornerTelemetry> {
    let length = track.length_m();
    let ds = track.ds_m();
    let lap_start = f64::from(lap.saturating_sub(1)) * length;
    let mut out = Vec::new();
    for corner in track.corners() {
        let apex = lap_start + corner.apex_m;
        let start = apex - (corner.apex_m - corner.start_m).rem_euclid(length);
        let end = apex + (corner.end_m - corner.apex_m).rem_euclid(length);
        let (ks, ke) = ((start / ds).round(), (end / ds).round());
        // The launch and the end of the run are incomplete traversals.
        if ks < 1.0 || ke < ks {
            continue;
        }
        let (ks, ke) = (ks as usize, ke as usize);
        let Some(window) = t.samples.get(ks..=ke) else {
            continue;
        };
        let (Some(first), Some(last)) = (window.first(), window.last()) else {
            continue;
        };
        let min = window.iter().map(|s| s.speed).fold(f64::INFINITY, f64::min);
        out.push(CornerTelemetry {
            corner_id: corner.id,
            entry_speed_kph: round_to(first.speed * 3.6, 2),
            min_speed_kph: round_to(min * 3.6, 2),
            exit_speed_kph: round_to(last.speed * 3.6, 2),
            time_s: round_to((last.t - first.t).max(0.0), 3),
            time_lost_s: None,
        });
    }
    out
}

/// The trace channels of `lap`, one value per centerline sample.
fn trace_of(t: &Gather, track: &TrackModel, lap: u32, n: usize) -> Option<Trace> {
    let first = (lap.saturating_sub(1) as usize).checked_mul(n)?;
    let samples = t.samples.get(first..first.checked_add(n)?)?;
    Some(Trace {
        lap,
        ds_m: track.ds_m(),
        speed_kph: samples.iter().map(|s| round_to(s.speed * 3.6, 1)).collect(),
        throttle_pct: samples
            .iter()
            .map(|s| round_to(s.throttle * 100.0, 1))
            .collect(),
        brake_pct: samples
            .iter()
            .map(|s| round_to(s.brake * 100.0, 1))
            .collect(),
        gear: samples.iter().map(|s| i32::from(s.gear)).collect(),
        lateral_g: samples.iter().map(|s| round_to(s.lateral_g, 3)).collect(),
        longitudinal_g: samples
            .iter()
            .map(|s| round_to(s.longitudinal_g, 3))
            .collect(),
    })
}
