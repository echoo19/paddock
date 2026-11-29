//! `run_time_trial`: one car, the standard driver, the timing rule, the DNF rules, the replay,
//! and the telemetry. PHYSICS.md section 14 describes every number.

use serde::Serialize;

use crate::driver::{self, Driver, DriverInput, NextGate, RacingLine, TrackPosition};
use crate::math::{cos, round_to, sin, wrap_angle};
use crate::race::RaceDriver;
use crate::race::instinct::{Seat, radio_schedule};
use crate::replay::{CarRecorder, FRAME_HZ, GateSide, replay_hash_with};
use crate::track::TrackModel;
use crate::validate::check_ruleset;
use crate::vehicle::{CarState, Controls, STEP_HZ, StepOutput};
use crate::{
    CarDriver, CarSpec, Command, CornerTelemetry, Design, Incident, IncidentType, LapTelemetry,
    PeakG, PerWheel, RadioCall, Replay, ReplayCar, ReplayChannels, ReplayEvent, ReplayEventType,
    ReplayFormat, ReplayInstinct, ReplayKind, Ruleset, RunStatus, SIM_VERSION, SimError,
    StartOffset, Telemetry, TimeTrialArgs, TimeTrialRequest, TimeTrialResponse, Trace, Track,
    replay_flags,
};

/// A run stops after this many simulated seconds per lap requested.
pub const SECONDS_PER_LAP_LIMIT: f64 = 300.0;
/// A car whose timing progress has not grown by [`NO_PROGRESS_MIN_M`] in this long retires.
pub const NO_PROGRESS_WINDOW_S: f64 = 20.0;
pub const NO_PROGRESS_MIN_M: f64 = 1.0;
/// Time constant of the filter on accelerations for peak g and the trace, s.
pub const ACCEL_FILTER_S: f64 = 0.1;
/// Lockup, wheelspin, and off-track episodes separated by less than this are one incident, s.
pub const INCIDENT_MERGE_S: f64 = 0.5;
/// A car slower than this for [`STALL_TIME_S`] has stalled.
pub const STALL_SPEED_MS: f64 = 1.0;
pub const STALL_TIME_S: f64 = 3.0;

const STEPS_PER_FRAME: u64 = (STEP_HZ as u64) / (FRAME_HZ as u64);

/// The request as it enters the hash: defaults filled in (`car_id`, `name` resolved),
/// `record_replay` removed, struct field order. `start_offset` is present only when it moves
/// the car, so a request without one, or with both values 0, hashes as before the field
/// existed.
#[derive(Serialize)]
struct NormalizedTimeTrial<'a> {
    design: &'a Design,
    ruleset: &'a Ruleset,
    track: &'a Track,
    laps: u32,
    seed: u32,
    car_id: &'a str,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_offset: Option<&'a StartOffset>,
    /// The instinct's `driver` block, its radio resolved as in a race; absent for the standard
    /// driver, so such a request hashes as before the field existed.
    #[serde(skip_serializing_if = "Option::is_none")]
    driver: Option<crate::race::HashedDriver>,
}

/// One distance sample of the run, taken each time timing progress passes a multiple of the
/// track's sample spacing.
#[derive(Debug, Clone, Copy)]
struct Sample {
    speed: f64,
    throttle: f64,
    brake: f64,
    gear: u8,
    lateral_g: f64,
    longitudinal_g: f64,
}

/// A run of steps where a condition held, with gaps shorter than [`INCIDENT_MERGE_S`] merged.
#[derive(Debug, Clone, Default)]
pub(crate) struct Episode {
    pub(crate) open: Option<usize>,
    last_true_t: f64,
}

impl Episode {
    /// Feeds the condition at time `t`. Returns true when a new episode starts.
    pub(crate) fn update(&mut self, condition: bool, t: f64) -> bool {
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

pub(crate) fn wheel_list(mask: [bool; 4]) -> String {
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
}

impl LapState {
    fn new(speed: f64) -> Self {
        LapState {
            sectors: Vec::new(),
            top: speed,
            min: speed,
        }
    }
}

/// Everything the telemetry needs, gathered step by step.
struct Gather {
    length: f64,
    ds: f64,
    samples: Vec<Sample>,
    laps: Vec<LapTelemetry>,
    /// Unrounded lap times, parallel to `laps`, for ranking.
    lap_times: Vec<f64>,
    current: LapState,
    corners: CornerTracker,
    incidents: Vec<Incident>,
    lockup: Episode,
    lockup_wheels: [bool; 4],
    spin_wheels: [bool; 4],
    wheelspin: Episode,
    off_track: Episode,
    off_wheels: usize,
    missed_gate: Option<(u32, usize)>,
    stall_since: Option<f64>,
    stall_reported: bool,
    filtered_ax: f64,
    filtered_ay: f64,
    peak: PeakG,
    top_speed: f64,
}

impl Gather {
    fn new(track: &TrackModel) -> Self {
        Gather {
            length: track.length_m(),
            ds: track.ds_m(),
            samples: vec![Sample {
                speed: 0.0,
                throttle: 0.0,
                brake: 0.0,
                gear: 1,
                lateral_g: 0.0,
                longitudinal_g: 0.0,
            }],
            laps: Vec::new(),
            lap_times: Vec::new(),
            current: LapState::new(0.0),
            corners: CornerTracker::new(track),
            incidents: Vec::new(),
            lockup: Episode::default(),
            lockup_wheels: [false; 4],
            spin_wheels: [false; 4],
            wheelspin: Episode::default(),
            off_track: Episode::default(),
            off_wheels: 0,
            missed_gate: None,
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

    /// An incident at an explicit lap and distance into it.
    fn incident_at(&mut self, t: f64, lap: u32, s: f64, kind: IncidentType, detail: String) {
        self.incidents.push(Incident {
            t_s: round_to(t, 3),
            lap,
            s_m: round_to(s.max(0.0), 2),
            kind,
            car_id: None,
            other_car_id: None,
            detail: Some(detail),
        });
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
        missed: Option<(usize, f64)>,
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

        // Distance samples, one per sample spacing of timing progress passed. A car that
        // starts behind the line (a start offset) fills sample 0 when it first reaches the
        // line; from the line itself, sample 0 is the car at rest.
        if p0 < 0.0
            && p1 >= 0.0
            && let Some(first) = self.samples.first_mut()
        {
            *first = Sample {
                speed,
                throttle: controls.throttle,
                brake: controls.brake,
                gear: out.gear,
                lateral_g: lat_g,
                longitudinal_g: long_g,
            };
        }
        let mut next = self.samples.len();
        while next as f64 * self.ds <= p1 && p1 > p0 {
            self.samples.push(Sample {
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
                    self.lap_times.push(event.time_s.unwrap_or(0.0));
                    self.laps.push(LapTelemetry {
                        lap,
                        time_s: round_to(event.time_s.unwrap_or(0.0), 3),
                        penalty_s: None,
                        sectors_s: sectors,
                        top_speed_kph: round_to(self.current.top.max(speed) * 3.6, 2),
                        min_speed_kph: round_to(self.current.min.min(speed) * 3.6, 2),
                        tire_wear_end: per_wheel(car.wear),
                    });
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
        // A missed timing gate: the car is beyond its next gate's line without having
        // crossed it. One incident per gate per lap.
        let lap_now = self.lap_in_progress(p1);
        if let Some((gate, gate_s)) = missed
            && self.missed_gate != Some((lap_now, gate))
        {
            self.missed_gate = Some((lap_now, gate));
            self.incident(
                t1,
                p1,
                IncidentType::OffTrack,
                Some(format!(
                    "missed timing gate {gate} at {gate_s:.1} m: no timing progress until the car \
                     comes back and crosses it"
                )),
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

/// One corner's place on the lap, relative to its start.
#[derive(Debug, Clone, Copy)]
struct CornerSpan {
    id: u32,
    start: f64,
    apex: f64,
    length: f64,
}

/// A traversal in progress.
#[derive(Debug, Clone, Copy)]
struct Attempt {
    entry_t: f64,
    entry_v: f64,
    min_v: f64,
    apex_lap: Option<u32>,
}

/// A completed traversal: entry to exit in one go.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Traversal {
    pub corner_id: u32,
    pub apex_lap: u32,
    pub entry_v: f64,
    pub min_v: f64,
    pub exit_v: f64,
    pub time_s: f64,
}

/// Tracks corner traversals from the car's centerline projection, step by step. An attempt
/// starts when the projection passes a corner's start forwards, takes the lap in progress
/// when it passes the apex, and completes when it passes the end. Leaving through the start
/// backwards abandons it, so an entry is never joined to a later exit.
#[derive(Debug, Clone)]
pub(crate) struct CornerTracker {
    length: f64,
    spans: Vec<CornerSpan>,
    active: Vec<Option<Attempt>>,
    pub(crate) done: Vec<Traversal>,
}

impl CornerTracker {
    pub(crate) fn new(track: &TrackModel) -> Self {
        let length = track.length_m();
        let spans: Vec<CornerSpan> = track
            .corners()
            .iter()
            .map(|c| CornerSpan {
                id: c.id,
                start: c.start_m,
                apex: (c.apex_m - c.start_m).rem_euclid(length),
                length: (c.end_m - c.start_m).rem_euclid(length),
            })
            .collect();
        CornerTracker {
            length,
            active: vec![None; spans.len()],
            spans,
            done: Vec::new(),
        }
    }

    /// The projection moved from `s0` to `s1` (m into the lap) between `t0` and `t1`; `speed`
    /// is the car's speed at `t1` and `lap` the lap in progress.
    pub(crate) fn step(&mut self, s0: f64, s1: f64, (t0, t1): (f64, f64), speed: f64, lap: u32) {
        let half = self.length / 2.0;
        let rel = |s: f64, origin: f64| {
            let d = (s - origin).rem_euclid(self.length);
            if d > half { d - self.length } else { d }
        };
        for (span, active) in self.spans.iter().zip(self.active.iter_mut()) {
            let (d0, d1) = (rel(s0, span.start), rel(s1, span.start));
            if (d1 - d0).abs() > half {
                *active = None; // the projection jumped
                continue;
            }
            if let Some(attempt) = active.as_mut() {
                attempt.min_v = attempt.min_v.min(speed);
                if attempt.apex_lap.is_none() && d0 < span.apex && d1 >= span.apex {
                    attempt.apex_lap = Some(lap);
                }
                if d1 < 0.0 {
                    // Backwards out through the start: abandoned.
                    *active = None;
                } else if d0 < span.length && d1 >= span.length {
                    let f = (span.length - d0) / (d1 - d0);
                    self.done.push(Traversal {
                        corner_id: span.id,
                        apex_lap: attempt.apex_lap.unwrap_or(lap),
                        entry_v: attempt.entry_v,
                        min_v: attempt.min_v,
                        exit_v: speed,
                        time_s: t0 + (t1 - t0) * f - attempt.entry_t,
                    });
                    *active = None;
                }
            }
            if active.is_none() && d0 < 0.0 && d1 >= 0.0 {
                let f = -d0 / (d1 - d0);
                *active = Some(Attempt {
                    entry_t: t0 + (t1 - t0) * f,
                    entry_v: speed,
                    min_v: speed,
                    apex_lap: (span.apex <= d1).then_some(lap),
                });
            }
        }
    }
}

/// The next gate as the driver sees it.
pub fn next_gate_view(recorder: &CarRecorder, track: &TrackModel, car: &CarState) -> NextGate {
    match recorder.next_gate(track) {
        Some(gate) => NextGate {
            index: recorder.next_gate_index(),
            s_m: gate.s_m,
            left: gate.left,
            right: gate.right,
            side: recorder.gate_side(track, car),
        },
        None => NextGate::default(),
    }
}

fn per_wheel(wear: [f64; 4]) -> PerWheel {
    let [fl, fr, rl, rr] = wear.map(|w| round_to(w.clamp(0.0, 1.0), 4));
    PerWheel { fl, fr, rl, rr }
}

/// Runs a single-car time trial with the standard driver. See SIM_API.md and PHYSICS.md
/// section 14.
pub fn run_time_trial(request: &TimeTrialRequest) -> Result<TimeTrialResponse, SimError> {
    run_time_trial_offset(request, None)
}

/// [`run_time_trial`] for the whole SIM_API.md argument, `start_offset` and `driver` included:
/// with a `driver` block the instinct drives, with its radio (the driver's practice).
pub fn run_time_trial_args(args: &TimeTrialArgs) -> Result<TimeTrialResponse, SimError> {
    let instinct = args.driver.is_some();
    run_time_trial_with(args, &mut |spec, track, seed, line| {
        if instinct {
            Box::new(Seat::new(spec, track, line, seed))
        } else {
            Box::new(Driver::with_line(spec, track, line, seed))
        }
    })
}

fn run_time_trial_offset(
    request: &TimeTrialRequest,
    offset: Option<&StartOffset>,
) -> Result<TimeTrialResponse, SimError> {
    // One racing line serves both the driver and the theoretical lap.
    run_with_line(request, offset, None, &mut |spec, track, seed, line| {
        Box::new(Driver::with_line(spec, track, line, seed))
    })
}

/// [`run_time_trial_args`] with any race driver: `make` builds it from the car, the track, the
/// seed and the car's racing line. With a `driver` block the radio reaches it through
/// [`RaceDriver::set_command`] and its trace is recorded from [`RaceDriver::trace_sample`].
/// For tests and driver development.
pub fn run_time_trial_with<'c>(
    args: &TimeTrialArgs,
    make: &mut MakeSoloDriver<'c>,
) -> Result<TimeTrialResponse, SimError> {
    if let Some(driver) = &args.driver {
        driver
            .check()
            .map_err(|err| SimError::invalid_request(format!("driver.{err}")))?;
    }
    run_with_line(
        &args.request,
        args.start_offset.as_ref(),
        args.driver.as_ref(),
        make,
    )
}

/// Builds the driver of a time trial from the car, the track, the seed, and the car's racing
/// line.
pub type MakeSoloDriver<'c> =
    dyn FnMut(&CarSpec, &TrackModel, u32, &RacingLine) -> Box<dyn RaceDriver + 'c> + 'c;

/// A [`Controller`] closure as a race driver (it has no racing line to report).
struct ControllerDriver<'c>(Controller<'c>);

impl RaceDriver for ControllerDriver<'_> {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        (self.0)(input)
    }

    fn line_offset_m(&self, _track: &TrackModel, _s_m: f64) -> f64 {
        0.0
    }
}

/// The instinct in a time trial: its radio schedule and what the replay records of it.
struct Net {
    layer: usize,
    schedule: Vec<(u64, Command)>,
    next: usize,
    commands: Vec<RadioCall>,
    trace: Vec<i8>,
    /// The network was evaluated since the last frame.
    ran: bool,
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
    run_with_line(request, None, None, &mut |spec, track, seed, _| {
        Box::new(ControllerDriver(make(spec, track, seed)))
    })
}

/// [`run_with_controller`] for the whole SIM_API.md argument, `start_offset` included.
pub fn run_args_with_controller<'c>(
    args: &TimeTrialArgs,
    make: &mut dyn FnMut(&CarSpec, &TrackModel, u32) -> Controller<'c>,
) -> Result<TimeTrialResponse, SimError> {
    run_with_line(
        &args.request,
        args.start_offset.as_ref(),
        args.driver.as_ref(),
        &mut |spec, track, seed, _| Box::new(ControllerDriver(make(spec, track, seed))),
    )
}

/// Where a start offset puts the car: the centerline point `back_m` behind the start line,
/// moved `lateral_m` along the track normal there (positive right), facing along the
/// centerline. Also the CG's distance behind the line, 0 when the car is on it.
fn offset_start(track: &TrackModel, offset: &StartOffset) -> (f64, f64, f64, f64) {
    let length = track.length_m();
    // A distance too small to move the point off the line in floating point is the line.
    let back = if offset.back_m > 0.0 && length - offset.back_m < length {
        offset.back_m
    } else {
        0.0
    };
    let c = if back > 0.0 {
        track.point_at(length - back)
    } else {
        track.start()
    };
    let (nx, ny) = (-sin(c.heading), cos(c.heading));
    (
        c.x + offset.lateral_m * nx,
        c.y + offset.lateral_m * ny,
        c.heading,
        back,
    )
}

/// The run itself: builds the car's racing line once, for the theoretical lap and for `make`.
fn run_with_line<'c>(
    request: &TimeTrialRequest,
    offset: Option<&StartOffset>,
    instinct: Option<&CarDriver>,
    make: &mut MakeSoloDriver<'c>,
) -> Result<TimeTrialResponse, SimError> {
    request.check().map_err(SimError::invalid_request)?;
    if let Some(offset) = offset {
        offset
            .check()
            .map_err(|err| SimError::invalid_request(format!("start_offset.{err}")))?;
    }
    // Absent and all-zero offsets are the same normal start, byte for byte.
    let offset = offset.filter(|o| !o.is_zero());
    check_ruleset(&request.ruleset)?;
    let spec = CarSpec::new(&request.design, &request.ruleset)?;
    let track = TrackModel::new(&request.track)?;
    let line = RacingLine::for_car(&spec, &track);
    let theoretical = driver::theoretical_lap_with_line(&spec, &track, &line).ok();
    let mut driver = make(&spec, &track, request.seed, &line);
    // The instinct: balanced from the start, its radio resolved to steps as in a race, a zero
    // trace sample for the first frame.
    let mut net = match instinct {
        None => None,
        Some(block) => {
            let layer = driver.trace_layer_size();
            if !(1..=256).contains(&layer) {
                return Err(SimError::internal(format!(
                    "the instinct's driver has a last hidden layer of {layer} units (1 to 256)"
                )));
            }
            driver.set_command(Command::Balanced);
            Some(Net {
                layer,
                schedule: radio_schedule(&block.radio),
                next: 0,
                commands: vec![RadioCall {
                    t_s: 0.0,
                    command: Command::Balanced,
                }],
                trace: vec![0; layer + 3],
                ran: false,
            })
        }
    };

    let laps = request.laps;
    let (mut car, recorder) = match offset {
        None => {
            let start = track.start();
            (
                CarState::new(&spec, start.x, start.y, start.heading, 0.0),
                CarRecorder::on_start_line(0),
            )
        }
        Some(offset) => {
            let (x, y, heading, back) = offset_start(&track, offset);
            let recorder = if back > 0.0 {
                // Behind the line like a grid car: the first crossing completes no lap, and
                // lap 1 is timed from the start signal.
                CarRecorder::on_grid(0, &track, x, y, back)
            } else {
                CarRecorder::on_start_line_at(0, x, y)
            };
            (CarState::new(&spec, x, y, heading, 0.0), recorder)
        }
    };
    let mut recorder =
        recorder.with_track_limits(spec.track_width_m / 2.0, spec.track_limits_penalty_s);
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
    let mut telemetry = Gather::new(&track);
    let mut last = StepOutput::default();
    let mut controls = Controls::default();
    recorder.record_frame(&track, &car, controls, 0.0, 1);

    let time_limit = SECONDS_PER_LAP_LIMIT * f64::from(laps);
    // Timing progress at each of the last NO_PROGRESS_WINDOW_S of steps, as a ring.
    let window = (NO_PROGRESS_WINDOW_S * STEP_HZ).round() as usize;
    let mut history = vec![0.0_f64; window.max(1)];
    let mut status: Option<RunStatus> = None;
    let mut finish_t = 0.0;
    let mut k: u64 = 0;
    loop {
        let t0 = k as f64 / STEP_HZ;
        let t1 = (k + 1) as f64 / STEP_HZ;
        if status.is_none() {
            // The radio: each change takes effect at the first step at or after its time.
            if let Some(net) = net.as_mut() {
                while let Some(&(step, command)) = net.schedule.get(net.next)
                    && step <= k
                {
                    net.next += 1;
                    driver.set_command(command);
                    net.commands.push(RadioCall { t_s: t0, command });
                }
            }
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
                    next_gate: next_gate_view(&recorder, &track, &car),
                },
                nearby: &[],
            };
            controls = driver.control(&input);
            if let Some(net) = net.as_mut() {
                net.ran = true;
            }
            let out = car.step_on(&spec, controls, on_track);
            if !car.is_finite() {
                return Err(SimError::internal(format!(
                    "the car state became non-finite at t = {t1:.4} s"
                )));
            }
            let p0 = recorder.progress_m();
            let s0 = recorder.projection_s_m();
            let first_new = events.len();
            recorder.after_step(&track, &car, &out, t0, t1, &mut events);
            let p1 = recorder.progress_m();
            telemetry.corners.step(
                s0,
                recorder.projection_s_m(),
                (t0, t1),
                out.speed_ms,
                recorder.laps_completed() + 1,
            );
            for (t, _, gate_s, lap) in recorder.take_breaches() {
                telemetry.incident_at(
                    t,
                    lap,
                    gate_s,
                    IncidentType::TrackLimits,
                    format!(
                        "all four wheels beyond the track edge at {gate_s:.1} m: a {:.1} s \
                         penalty when the excursion ends, and lap {lap} cannot be the best lap",
                        spec.track_limits_penalty_s
                    ),
                );
            }
            let (proj_after, _) = recorder.track_view(&track, &spec, &car);
            let cg_off = proj_after.distance_m > track.width_m() / 2.0;
            let missed = (recorder.gate_side(&track, &car) == GateSide::Past)
                .then(|| {
                    recorder
                        .next_gate(&track)
                        .map(|g| (recorder.next_gate_index(), g.s_m))
                })
                .flatten();
            telemetry.after_step(
                &spec,
                &car,
                &out,
                controls,
                (t0, t1),
                (p0, p1),
                missed,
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
                // An excursion still open at the line is charged at the line.
                recorder.close_excursion(finish_t, &mut events);
                events.push(ReplayEvent {
                    t_s: finish_t,
                    kind: ReplayEventType::Finish,
                    car: 0,
                    other_car: None,
                    lap: Some(laps),
                    sector: None,
                    time_s: Some(finish_t + recorder.penalty_s()),
                    x: None,
                    y: None,
                    intensity: None,
                    source: None,
                });
                status = Some(RunStatus::Finished);
                recorder.add_flags(replay_flags::FINISHED);
            } else {
                // Progress now against progress exactly NO_PROGRESS_WINDOW_S earlier.
                let slot = (k as usize) % history.len();
                let before = history.get(slot).copied().unwrap_or(0.0);
                if let Some(entry) = history.get_mut(slot) {
                    *entry = p1;
                }
                let stuck = k as usize + 1 >= window && p1 - before < NO_PROGRESS_MIN_M;
                if stuck || t1 >= time_limit {
                    recorder.close_excursion(t1, &mut events);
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
                        source: None,
                    });
                    status = Some(RunStatus::Dnf);
                    recorder.add_flags(replay_flags::RETIRED);
                }
            }
        } else if status == Some(RunStatus::Finished) {
            // Roll on to the next frame after the line, so the replay shows the finish. The
            // replay's progress and flags keep up with the car; the result stays fixed.
            let (_, on_track) = recorder.track_view(&track, &spec, &car);
            controls = Controls::default();
            last = car.step_on(&spec, controls, on_track);
            let mut ignored = Vec::new();
            recorder.after_step(&track, &car, &last, t0, t1, &mut ignored);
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
            if let Some(net) = net.as_mut() {
                let width = net.layer + 3;
                if net.ran {
                    let sample = driver.trace_sample();
                    if sample.len() != width {
                        return Err(SimError::internal(format!(
                            "the instinct's trace sample has {} values, expected {width}",
                            sample.len()
                        )));
                    }
                    net.trace.extend(sample.iter().map(|v| (*v).max(-127)));
                } else {
                    net.trace.resize(net.trace.len() + width, 0);
                }
                net.ran = false;
            }
            if status.is_some() {
                break;
            }
        }
    }

    let status = status.unwrap_or(RunStatus::Dnf);
    let laps_completed = recorder.laps_completed().min(laps);
    // Time on track, plus every penalty charged (on the official events, so nothing from the
    // coast past the line).
    let on_track = if laps_completed == 0 {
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
    let penalties: Vec<(u32, f64)> = events
        .iter()
        .filter(|e| e.kind == ReplayEventType::Penalty)
        .map(|e| (e.lap.unwrap_or(0), e.time_s.unwrap_or(0.0)))
        .collect();
    let total_time = on_track + penalties.iter().map(|p| p.1).sum::<f64>();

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
        start_offset: offset,
        driver: instinct.map(crate::race::HashedDriver::of),
    };
    let frames = vec![std::mem::take(&mut recorder.frames)];
    let instinct_block = net.map(|net| ReplayInstinct {
        car: 0,
        layer_size: u32::try_from(net.layer).unwrap_or(u32::MAX),
        commands: net.commands,
        trace: net.trace,
    });
    let hash = replay_hash_with(
        SIM_VERSION,
        &normalized,
        &frames,
        &events,
        instinct_block.as_ref(),
    )?;

    let telemetry = assemble(
        &telemetry,
        &track,
        (recorder.flagged_laps(), &penalties),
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
            format: ReplayFormat::Gt3Replay1,
            kind: ReplayKind::TimeTrial,
            sim_version: SIM_VERSION.to_owned(),
            ruleset: request.ruleset.id.clone(),
            seed: request.seed,
            laps,
            track: track.geometry().clone(),
            dt_s: crate::replay::FRAME_DT_S,
            frame_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
            channels: ReplayChannels,
            cars: vec![ReplayCar {
                car_id: car_id.to_owned(),
                name: name.to_owned(),
                design: request.design.clone(),
                body: None,
                model: None,
                harness: None,
            }],
            frames,
            events,
            instinct: instinct_block,
            hash: hash.clone(),
        }
    });
    Ok(TimeTrialResponse { telemetry, replay })
}

#[allow(clippy::too_many_arguments)]
fn assemble(
    t: &Gather,
    track: &TrackModel,
    (flagged, penalties): (&[u32], &[(u32, f64)]),
    request: &TimeTrialRequest,
    status: RunStatus,
    laps_completed: u32,
    total_time: f64,
    theoretical: Option<f64>,
    wear: [f64; 4],
    hash: &str,
) -> Telemetry {
    // Best lap: the fastest completed lap within track limits, ranked by its unrounded time.
    let best = t
        .laps
        .iter()
        .zip(&t.lap_times)
        .filter(|(lap, time)| **time > 0.0 && !flagged.contains(&lap.lap))
        .min_by(|a, b| a.1.total_cmp(b.1))
        .map(|(lap, _)| (lap.lap, lap.time_s));

    let n = track.sample_count();
    let (corners, trace) = match best {
        Some((lap, _)) => (corners_of(t, track, lap), trace_of(t, track, lap, n)),
        None => (Vec::new(), None),
    };

    // Penalties, each charged to the lap its excursion started in; absent when none.
    let positive = |v: f64| (v > 0.0).then(|| round_to(v, 3));
    let laps: Vec<LapTelemetry> = t
        .laps
        .iter()
        .map(|lap| LapTelemetry {
            penalty_s: positive(
                penalties
                    .iter()
                    .filter(|p| p.0 == lap.lap)
                    .map(|p| p.1)
                    .sum(),
            ),
            ..lap.clone()
        })
        .collect();
    let penalty_s = positive(penalties.iter().map(|p| p.1).sum());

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
        penalty_s,
        best_lap_s: best.map(|(_, time)| time),
        theoretical_lap_s: theoretical
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| round_to(v, 3)),
        laps,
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

/// The complete traversals that belong to `lap` by apex, first per corner, in corner order.
fn corners_of(t: &Gather, track: &TrackModel, lap: u32) -> Vec<CornerTelemetry> {
    let mut out: Vec<CornerTelemetry> = Vec::new();
    for corner in track.corners() {
        let Some(found) = t
            .corners
            .done
            .iter()
            .find(|d| d.corner_id == corner.id && d.apex_lap == lap)
        else {
            continue;
        };
        out.push(CornerTelemetry {
            corner_id: corner.id,
            entry_speed_kph: round_to(found.entry_v * 3.6, 2),
            min_speed_kph: round_to(found.min_v * 3.6, 2),
            exit_speed_kph: round_to(found.exit_v * 3.6, 2),
            time_s: round_to(found.time_s.max(0.0), 3),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn ring_track() -> TrackModel {
        let points: Vec<[f64; 2]> = (0..32)
            .map(|i| {
                let a = 2.0 * std::f64::consts::PI * f64::from(i) / 32.0;
                [160.0 * crate::math::cos(a), 160.0 * crate::math::sin(a)]
            })
            .collect();
        let track: Track = serde_json::from_value(serde_json::json!({
            "id": "ring", "name": "Ring", "kind": "mixed", "width_m": 12, "control_points": points
        }))
        .unwrap();
        TrackModel::new(&track).unwrap()
    }

    fn drive(tracker: &mut CornerTracker, path: &[(f64, f64)]) {
        for pair in path.windows(2) {
            let ((t0, s0), (t1, s1)) = (pair[0], pair[1]);
            tracker.step(s0, s1, (t0, t1), 10.0, 1);
        }
    }

    /// Finding 11: an abandoned entry is never joined to a later exit.
    #[test]
    fn a_reversed_entry_is_not_joined_to_a_later_exit() {
        let track = ring_track();
        let mut tracker = CornerTracker::new(&track);
        tracker.spans = vec![CornerSpan {
            id: 1,
            start: 100.0,
            apex: 20.0,
            length: 40.0,
        }];
        tracker.active = vec![None];
        // In at 1 m per step to 120 m, back to 90 m, wait 30 steps, then through to 150 m.
        let mut path = Vec::new();
        let mut t = 0.0;
        let mut s = 90.0;
        let push = |s: f64, t: &mut f64, path: &mut Vec<(f64, f64)>| {
            path.push((*t, s));
            *t += 0.1;
        };
        while s < 120.0 {
            push(s, &mut t, &mut path);
            s += 1.0;
        }
        while s > 90.0 {
            push(s, &mut t, &mut path);
            s -= 1.0;
        }
        for _ in 0..30 {
            push(s, &mut t, &mut path);
        }
        while s <= 150.0 {
            push(s, &mut t, &mut path);
            s += 1.0;
        }
        drive(&mut tracker, &path);
        assert_eq!(tracker.done.len(), 1, "{:?}", tracker.done);
        let traversal = tracker.done[0];
        // 40 m at 1 m per 0.1 s: 4 s, entered on the second pass.
        assert!(
            (traversal.time_s - 4.0).abs() < 1e-9,
            "{}",
            traversal.time_s
        );
        assert_eq!(traversal.apex_lap, 1);
    }

    /// A clean traversal is timed from start to end.
    #[test]
    fn a_clean_traversal_is_timed_start_to_end() {
        let track = ring_track();
        let mut tracker = CornerTracker::new(&track);
        tracker.spans = vec![CornerSpan {
            id: 1,
            start: 100.0,
            apex: 20.0,
            length: 40.0,
        }];
        tracker.active = vec![None];
        let path: Vec<(f64, f64)> = (0..80)
            .map(|k| (f64::from(k) * 0.1, 80.5 + f64::from(k)))
            .collect();
        drive(&mut tracker, &path);
        assert_eq!(tracker.done.len(), 1);
        assert!((tracker.done[0].time_s - 4.0).abs() < 1e-9);
    }
}
