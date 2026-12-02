//! The standard driver: one controller that drives every car.
//!
//! [`Driver::new`] plans once per car; [`Driver::control`] runs once per physics step. A driver
//! sees only its arguments (no clock, no global state, trig through [`crate::math`]), so a run
//! is a pure function of its request. A [`RacingLine`] can be built once and shared.
//!
//! - [`model`]: limits at the grip edge (PHYSICS.md 8.3), with a cornering state satisfying
//!   `m V^2 (a C_f - b C_r) <= K C_f C_r L^2`, `K = 2`.
//! - [`line`], [`profile`]: minimum-curvature line and speed profile, fresh and worn.
//! - [`control`], [`rejoin`]: tracking, pedals, and recovery through the next gate (PHYSICS.md
//!   section 10).
//! - [`traffic`]: racecraft; [`Courtesy::STANDARD`] lets a clearly quicker car by.
//! - [`manner`]: radio commands. [`instinct`]: the network driver (`instinct/weights.txt`).

mod control;
pub mod generator;
pub mod instinct;
mod line;
mod manner;
#[cfg(test)]
mod manner_tests;
mod model;
mod profile;
#[cfg(test)]
mod race_tests;
mod rejoin;
#[cfg(test)]
mod tests;
mod traffic;

pub use instinct::{InstinctDriver, LAYER_SIZE, TRACE_WIDTH};
pub use line::LineGeometry;
pub use manner::{Command, DEFEND_BEHIND_M, DEFEND_CORNER_M, DEFEND_SHIFT_M};
pub use traffic::Courtesy;

use std::sync::Arc;

use crate::replay::GateSide;
use crate::track::TrackModel;
use crate::vehicle::{CarState, Controls, StepOutput};
use crate::{CarSpec, SimError, Track};

/// Where the car is relative to the track, computed by the simulator before each step.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct TrackPosition {
    /// CG's distance along the centerline, `[0, length)`, m.
    pub s_m: f64,
    /// CG's lateral offset from the centerline, positive right, m.
    pub offset_m: f64,
    /// Car heading minus centerline heading, `(-pi, pi]`, rad, positive pointing right.
    pub heading_error_rad: f64,
    /// Centerline curvature, 1/m, positive turning right.
    pub curvature: f64,
    /// FL, FR, RL, RR.
    pub wheels_on_track: [bool; 4],
    /// Never decreases; stops at the next gate until the car crosses it, m.
    pub timing_progress_m: f64,
    pub next_gate: NextGate,
}

/// The next timing gate (PHYSICS.md section 10).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NextGate {
    pub index: usize,
    pub s_m: f64,
    /// Gate ends, world m.
    pub left: [f64; 2],
    pub right: [f64; 2],
    pub side: GateSide,
}

impl Default for NextGate {
    fn default() -> Self {
        NextGate {
            index: 0,
            s_m: 0.0,
            left: [0.0, 0.0],
            right: [0.0, 0.0],
            side: GateSide::Behind,
        }
    }
}

/// Another car near this one, as the driver sees it. Empty in time trials.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct NearbyCar {
    /// CG position and velocity, world m and m/s.
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub heading: f64,
    pub wheelbase_m: f64,
    pub track_width_m: f64,
    pub progress_m: f64,
    pub car_index: usize,
    /// Contact body from the CG, m. `body_width_m > 0` marks this and the fields below filled.
    pub body_front_m: f64,
    pub body_rear_m: f64,
    pub body_width_m: f64,
    pub s_m: f64,
    pub offset_m: f64,
    /// Along-track distance from the viewing car, wrapped to half a lap, positive ahead, m.
    pub ds_m: f64,
    pub speed_ms: f64,
    /// [`Driver::planned_lap_s`] of its driver, or 0 when unknown.
    pub pace_s: f64,
}

/// Everything the driver may look at in one step.
#[derive(Debug, Clone, Copy)]
pub struct DriverInput<'a> {
    pub t_s: f64,
    pub spec: &'a CarSpec,
    pub car: &'a CarState,
    /// Previous step's output, zeroed before the first step.
    pub last: &'a StepOutput,
    pub track: &'a TrackModel,
    pub position: TrackPosition,
    /// Nearest first.
    pub nearby: &'a [NearbyCar],
}

#[derive(Debug, Clone)]
pub struct Driver {
    plan: Plan,
    state: control::State,
    command: Command,
    /// Plans of the other manners, built on first use.
    manners: Vec<(Command, Plan)>,
}

/// Grip share planned with; the headroom covers tracking and unmodelled yaw dynamics.
const PLAN_GRIP: f64 = 0.98;

#[derive(Debug, Clone)]
pub(crate) struct Plan {
    pub model: model::CarModel,
    pub line: Arc<line::Line>,
    /// Per line sample, fresh and fully worn tires, m/s. The controller interpolates by the grip
    /// actually lost.
    pub speed: Vec<f64>,
    pub speed_worn: Vec<f64>,
    /// Highest speed that can still brake for every corner, m/s.
    pub envelope: Vec<f64>,
    pub envelope_worn: Vec<f64>,
    /// 0-1.
    pub worn_loss: f64,
    pub limits: profile::Limits,
    /// Next corner's direction (+1 right, -1 left) and distance, distance to the next braking
    /// zone, m.
    pub corner_dir: Vec<f64>,
    pub corner_dist: Vec<f64>,
    pub brake_dist: Vec<f64>,
    pub brake_table: Vec<f64>,
    pub lap_s: f64,
    pub lap_worn_s: f64,
    /// Share of each wheel's remaining friction drive and brake may use.
    pub long_use: f64,
    pub defend: bool,
    /// Lift before each braking zone, s (0 never).
    pub coast_s: f64,
}

impl Plan {
    fn build(
        spec: &CarSpec,
        model: model::CarModel,
        line: Arc<line::Line>,
        m: manner::Manner,
    ) -> Plan {
        let limits = profile::Limits::new(&model, m.grip);
        let fresh = profile::Profile::build(&model, &limits, &line);
        let worn_loss = spec.tire_grip_loss_at_full_wear.clamp(0.0, 0.9);
        let worn = profile::Limits::new(&model, m.grip * (1.0 - worn_loss));
        let worn = profile::Profile::build(&model, &worn, &line);
        let (lap_s, lap_worn_s) = (fresh.lap_time_s, worn.lap_time_s);
        let (speed, envelope) = (fresh.v, fresh.envelope);
        let (speed_worn, envelope_worn) = (worn.v, worn.envelope);
        let (corner_dir, corner_dist) = next_where(&line.seg, |i| {
            let k = line.curvature.get(i).copied().unwrap_or(0.0);
            (k.abs() > 1.0 / CORNER_RADIUS_M).then(|| k.signum())
        });
        let n = speed.len().max(1);
        let (_, brake_dist) = next_where(&line.seg, |i| {
            let a = speed.get(i).copied().unwrap_or(0.0);
            let low = (1..=BRAKE_ZONE_SAMPLES)
                .map(|k| speed.get((i + k) % n).copied().unwrap_or(a))
                .fold(a, f64::min);
            (a - low > BRAKE_ZONE_DROP_MS).then_some(1.0)
        });
        let brake_table = traffic::brake_table(&model, &limits);
        Plan {
            model,
            line,
            speed,
            speed_worn,
            envelope,
            envelope_worn,
            worn_loss,
            limits,
            corner_dir,
            corner_dist,
            brake_dist,
            brake_table,
            lap_s,
            lap_worn_s,
            long_use: m.long_use,
            defend: m.defend,
            coast_s: m.coast_s,
        }
    }
}

const CORNER_RADIUS_M: f64 = 150.0;
/// A braking zone: planned speed drops more than this (m/s) within that many samples.
const BRAKE_ZONE_DROP_MS: f64 = 2.0;
const BRAKE_ZONE_SAMPLES: usize = 10;

/// Per sample, the value at and distance to the next sample where `hit` holds, `(0, inf)` if none.
fn next_where(seg: &[f64], hit: impl Fn(usize) -> Option<f64>) -> (Vec<f64>, Vec<f64>) {
    let n = seg.len();
    let mut value = vec![0.0; n];
    let mut dist = vec![f64::INFINITY; n];
    let mut carry: Option<(f64, f64)> = None;
    for k in (0..2 * n).rev() {
        let i = k % n;
        if let Some(v) = hit(i) {
            carry = Some((v, 0.0));
        } else if let Some((v, d)) = carry {
            carry = Some((v, d + seg.get(i).copied().unwrap_or(0.0)));
        }
        if k < n
            && let Some((v, d)) = carry
        {
            if let Some(slot) = value.get_mut(i) {
                *slot = v;
            }
            if let Some(slot) = dist.get_mut(i) {
                *slot = d;
            }
        }
    }
    (value, dist)
}

/// A racing line bound to a car geometry and a centerline fingerprint (not the track id). A line
/// that does not fit is rebuilt by its users.
#[derive(Debug, Clone)]
pub struct RacingLine {
    geometry: LineGeometry,
    track: u64,
    line: Arc<line::Line>,
}

/// FNV-1a over the width, the sample spacing, and every centerline sample.
fn track_fingerprint(track: &TrackModel) -> u64 {
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |v: u64| {
        for byte in v.to_le_bytes() {
            h ^= u64::from(byte);
            h = h.wrapping_mul(PRIME);
        }
    };
    eat(track.sample_count() as u64);
    eat(track.width_m().to_bits());
    eat(track.ds_m().to_bits());
    for i in 0..track.sample_count() {
        let p = track.sample(i);
        eat(p.x.to_bits());
        eat(p.y.to_bits());
        eat(p.heading.to_bits());
    }
    h
}

impl RacingLine {
    pub fn new(track: &TrackModel, geometry: LineGeometry) -> RacingLine {
        RacingLine {
            geometry,
            track: track_fingerprint(track),
            line: Arc::new(line::Line::build(track, &geometry)),
        }
    }

    pub fn for_car(spec: &CarSpec, track: &TrackModel) -> RacingLine {
        RacingLine::new(track, LineGeometry::of(spec))
    }

    pub fn geometry(&self) -> LineGeometry {
        self.geometry
    }

    pub fn fits(&self, spec: &CarSpec, track: &TrackModel) -> bool {
        self.geometry == LineGeometry::of(spec)
            && self.track == track_fingerprint(track)
            && self.line.len() == track.sample_count()
    }

    fn for_use(&self, spec: &CarSpec, track: &TrackModel) -> Arc<line::Line> {
        if self.fits(spec, track) {
            Arc::clone(&self.line)
        } else {
            Arc::new(line::Line::build(track, &LineGeometry::of(spec)))
        }
    }
}

impl Driver {
    /// The standard driver drives the same way for every `seed`.
    pub fn new(spec: &CarSpec, track: &TrackModel, seed: u32) -> Driver {
        Driver::with_line(spec, track, &RacingLine::for_car(spec, track), seed)
    }

    pub fn with_line(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> Driver {
        let _ = seed;
        let model = model::CarModel::new(spec);
        let line = line.for_use(spec, track);
        let balanced = manner::Manner::of(Command::Balanced, PLAN_GRIP, control::LONG_USE);
        Driver {
            plan: Plan::build(spec, model, line, balanced),
            state: control::State::default(),
            command: Command::Balanced,
            manners: Vec::new(),
        }
        .with_courtesy(Some(Courtesy::STANDARD))
    }

    /// Takes effect from the next step. Another manner's plan is built on first use and kept.
    pub fn set_command(&mut self, command: Command) {
        self.command = command;
        if command == Command::Balanced || self.manners.iter().any(|(c, _)| *c == command) {
            return;
        }
        let m = manner::Manner::of(command, PLAN_GRIP, control::LONG_USE);
        let spec = self.plan.model.spec().clone();
        let plan = Plan::build(
            &spec,
            self.plan.model.clone(),
            Arc::clone(&self.plan.line),
            m,
        );
        self.manners.push((command, plan));
    }

    #[must_use]
    pub fn with_command(mut self, command: Command) -> Driver {
        self.set_command(command);
        self
    }

    pub fn command(&self) -> Command {
        self.command
    }

    fn active(&self) -> &Plan {
        if self.command == Command::Balanced {
            return &self.plan;
        }
        self.manners
            .iter()
            .find(|(c, _)| *c == self.command)
            .map_or(&self.plan, |(_, p)| p)
    }

    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        if self.command == Command::Balanced {
            return control::control(&self.plan, &mut self.state, input);
        }
        let plan = self
            .manners
            .iter()
            .find(|(c, _)| *c == self.command)
            .map_or(&self.plan, |(_, p)| p);
        control::control(plan, &mut self.state, input)
    }

    /// Line offset (m, positive right), curvature (1/m), target speed (m/s) at sample `i`.
    pub fn plan_at(&self, i: usize) -> (f64, f64, f64) {
        let n = self.plan.line.len().max(1);
        let i = i % n;
        let at = |v: &[f64]| v.get(i).copied().unwrap_or(0.0);
        (
            at(&self.plan.line.offset),
            at(&self.plan.line.curvature),
            at(&self.plan.speed),
        )
    }

    /// Bound on `|offset|` at sample `i`, m.
    pub fn line_bound_at(&self, i: usize) -> f64 {
        let b = &self.plan.line.bounds;
        b.get(i % b.len().max(1)).copied().unwrap_or(0.0)
    }

    /// Last step's controller internals: wanted acceleration and the lateral acceleration the
    /// pedals budgeted for (m/s^2), largest brake input and drive force (N) the grip allowed,
    /// wanted and commanded curvature (1/m), feedforward and yaw-feedback steer (rad).
    pub fn debug(&self) -> [f64; 8] {
        let [a, b, c, d] = self.state.debug;
        let [e, f, g, h] = self.state.debug_steer;
        [a, b, c, d, e, f, g, h]
    }

    /// Lane offset (m), pass side (0 none), held back this step, time held (s).
    pub fn racecraft_debug(&self) -> (f64, f64, bool, f64) {
        self.state.racecraft_debug()
    }

    /// Passing, giving way.
    pub fn manoeuvre(&self) -> (bool, bool) {
        self.state.manoeuvre()
    }

    /// m, infinite for none.
    pub fn racecraft_gap(&self) -> f64 {
        self.state.racecraft_gap()
    }

    /// Planned flying lap at current wear, s. Shown to others as [`NearbyCar::pace_s`].
    pub fn planned_lap_s(&self) -> f64 {
        let p = self.active();
        p.lap_s + (p.lap_worn_s - p.lap_s) * self.state.worn_share
    }

    /// `None` turns the courtesy rule off.
    #[must_use]
    pub fn with_courtesy(mut self, rule: Option<Courtesy>) -> Driver {
        self.state.set_courtesy(rule);
        self
    }

    /// Yields started, yields completed, and the grid index the last completed yield let by.
    pub fn courtesy_debug(&self) -> (u32, u32, Option<usize>) {
        self.state.courtesy_debug()
    }

    /// Time close behind car `key` (s) and whether a corner exit fell in it; the same reversed.
    pub fn courtesy_close(&self, key: usize) -> (f64, bool, f64, bool) {
        self.state.courtesy_close(key)
    }

    /// Last yield: lateral separation (m), road before braking (s), time to pass (s), grid index.
    pub fn courtesy_probe(&self) -> [f64; 4] {
        self.state.courtesy_probe()
    }

    /// Passes started for an owed yield, lifts started for a given yield, steps owed a yield.
    pub fn courtesy_diag(&self) -> [u32; 3] {
        self.state.courtesy_diag()
    }

    pub fn is_racing(&self) -> bool {
        self.state.mode == control::Mode::Race
    }

    /// A lane `shift[i]` m off the line, clamped to its bounds, profiled at `grip`.
    #[doc(hidden)]
    pub fn lab_lane(&self, track: &TrackModel, shift: &[f64], grip: f64, attack: bool) -> LabLane {
        let line = &self.plan.line;
        let n = line.len();
        let e: Vec<f64> = (0..n)
            .map(|i| {
                let o = line.offset.get(i).copied().unwrap_or(0.0);
                let b = line.bounds.get(i).copied().unwrap_or(0.0).max(0.0);
                (o + shift.get(i).copied().unwrap_or(0.0)).clamp(-b, b)
            })
            .collect();
        let shift: Vec<f64> = e.iter().zip(&line.offset).map(|(e, o)| e - o).collect();
        let lane = line::Line::with_offsets(track, e, line.bounds.clone());
        let model = &self.plan.model;
        let fresh = profile::Profile::build(model, &profile::Limits::new(model, grip), &lane);
        let worn_grip = grip * (1.0 - self.plan.worn_loss);
        let worn = profile::Profile::build(model, &profile::Limits::new(model, worn_grip), &lane);
        LabLane {
            shift: Arc::new(shift),
            speed: Arc::new(fresh.v),
            speed_worn: Arc::new(worn.v),
            envelope: Arc::new(fresh.envelope),
            envelope_worn: Arc::new(worn.envelope),
            attack,
        }
    }

    /// Minimum-curvature path within centerline offsets `lo..=hi`, as offsets from the line.
    #[doc(hidden)]
    pub fn lab_band(&self, track: &TrackModel, lo: &[f64], hi: &[f64]) -> Vec<f64> {
        let line = &self.plan.line;
        line.band_offsets(track, lo, hi)
            .iter()
            .zip(&line.offset)
            .map(|(e, o)| e - o)
            .collect()
    }

    /// Drive `lane`, keeping following and side-by-side rules, no passes.
    #[doc(hidden)]
    pub fn set_lab_lane(&mut self, lane: Option<LabLane>) {
        self.state.lab = lane;
    }
}

#[doc(hidden)]
#[derive(Debug, Clone)]
pub struct LabLane {
    pub(crate) shift: Arc<Vec<f64>>,
    pub(crate) speed: Arc<Vec<f64>>,
    pub(crate) speed_worn: Arc<Vec<f64>>,
    pub(crate) envelope: Arc<Vec<f64>>,
    pub(crate) envelope_worn: Arc<Vec<f64>>,
    pub(crate) attack: bool,
}

impl LabLane {
    pub fn speed_at(&self, i: usize) -> f64 {
        let n = self.speed.len().max(1);
        self.speed.get(i % n).copied().unwrap_or(0.0)
    }
    pub fn shift_at(&self, i: usize) -> f64 {
        let n = self.shift.len().max(1);
        self.shift.get(i % n).copied().unwrap_or(0.0)
    }
}

/// Flying lap of the speed profile at full grip on fresh tires, s.
pub fn theoretical_lap_s(spec: &CarSpec, track: &TrackModel) -> Result<f64, SimError> {
    theoretical_lap_with_line(spec, track, &RacingLine::for_car(spec, track))
}

pub fn theoretical_lap_with_line(
    spec: &CarSpec,
    track: &TrackModel,
    line: &RacingLine,
) -> Result<f64, SimError> {
    let model = model::CarModel::new(spec);
    let line = line.for_use(spec, track);
    let limits = profile::Limits::new(&model, 1.0);
    let lap = profile::Profile::build(&model, &limits, &line).lap_time_s;
    if lap.is_finite() && lap > 0.0 {
        Ok(lap)
    } else {
        Err(SimError::internal(format!(
            "the speed profile gave a lap time of {lap} s"
        )))
    }
}

/// A held-out track from `seed` that passes every track check.
pub fn generate_track(seed: u32) -> Result<Track, SimError> {
    generator::generate(seed)
}
