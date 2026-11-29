//! The standard driver: one controller that drives every car (owned by the driver engineer).
//!
//! The simulator calls the driver through this interface only. See `README.md` in this
//! directory for the contract.
//!
//! - [`Driver::new`] builds the driver for one car on one track, and may precompute a plan
//!   (racing line, speed profile) from the track and the car's own [`CarSpec`].
//! - [`Driver::control`] is called once per physics step ([`crate::DT`]) with a
//!   [`DriverInput`] and returns the [`Controls`] for that step.
//! - [`theoretical_lap_s`] is the lap time of the driver's own speed profile for a car.
//! - [`generate_track`] makes a held-out track from a seed.
//!
//! Everything a driver may use arrives through these arguments. There is no wall clock and no
//! global state, so a run is a pure function of its request.
//!
//! The parts: [`model`] (what a car can do at the limit), [`line`] (the racing line),
//! [`profile`] (the speed profile), [`control`] (the per-step controller), and [`generator`]
//! (held-out tracks).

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
    /// Distance along the centerline of the CG's nearest centerline point, `[0, length)`, m.
    pub s_m: f64,
    /// Signed lateral offset of the CG from the centerline, positive to the right, m.
    pub offset_m: f64,
    /// Car heading minus the centerline heading at `s_m`, wrapped to `(-pi, pi]`, rad.
    /// Positive means the car points to the right of the track direction.
    pub heading_error_rad: f64,
    /// Centerline curvature at `s_m`, 1/m, positive turning right.
    pub curvature: f64,
    /// Whether each wheel (FL, FR, RL, RR) is on the track surface.
    pub wheels_on_track: [bool; 4],
    /// Timing progress (laps times length plus distance into the lap) per SIM_API.md, m. It
    /// never decreases, and stops at the next gate until the car crosses it.
    pub timing_progress_m: f64,
    /// The timing gate the car must cross next. A car that went around it (`side` is
    /// `Past`) makes no timing progress until it comes back and crosses it forwards.
    pub next_gate: NextGate,
}

/// The next timing gate (PHYSICS.md section 10).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NextGate {
    /// Index into `TrackModel::gates`.
    pub index: usize,
    /// Distance of the gate along the centerline, m.
    pub s_m: f64,
    /// The gate's ends, world m: left and right of the direction of travel.
    pub left: [f64; 2],
    pub right: [f64; 2],
    /// Whether the car is before, at, or past the gate's line.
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

/// Another car near this one, as the driver sees it. Empty in time trials; Phase 4 races
/// fill it in.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct NearbyCar {
    /// CG position, world m.
    pub x: f64,
    pub y: f64,
    /// CG velocity, world m/s.
    pub vx: f64,
    pub vy: f64,
    /// Heading, rad.
    pub heading: f64,
    /// Its wheelbase and track width, m (the body is larger; Phase 4 defines contact shapes).
    pub wheelbase_m: f64,
    pub track_width_m: f64,
    /// Its timing progress, m (comparable with [`TrackPosition::timing_progress_m`]).
    pub progress_m: f64,
    /// Its grid index (the request's `cars` order).
    pub car_index: usize,
    /// Its contact body from its CG: to the nose, to the tail, and the width, m. The race fills
    /// these and the fields below together; `body_width_m > 0` marks them as filled.
    pub body_front_m: f64,
    pub body_rear_m: f64,
    pub body_width_m: f64,
    /// Its centerline projection: distance along the centerline and lateral offset, m.
    pub s_m: f64,
    pub offset_m: f64,
    /// Its signed distance along the track from the viewing car, wrapped to half a lap, m,
    /// positive ahead.
    pub ds_m: f64,
    /// Its speed, m/s.
    pub speed_ms: f64,
    /// The flying lap its driver plans in it at its tires' current wear, s (its own speed
    /// profile, [`Driver::planned_lap_s`]), or 0 when unknown.
    pub pace_s: f64,
}

/// Everything the driver may look at in one step.
#[derive(Debug, Clone, Copy)]
pub struct DriverInput<'a> {
    /// Simulated time at the start of this step, s.
    pub t_s: f64,
    /// The car being driven.
    pub spec: &'a CarSpec,
    pub car: &'a CarState,
    /// The previous step's output (zeroed before the first step): accelerations, per-wheel
    /// load, capacity, demand, utilization, lock and spin state, gear, rpm.
    pub last: &'a StepOutput,
    pub track: &'a TrackModel,
    pub position: TrackPosition,
    /// Other cars, nearest first. Empty in time trials.
    pub nearby: &'a [NearbyCar],
}

/// The standard driver for one car on one track.
#[derive(Debug, Clone)]
pub struct Driver {
    plan: Plan,
    state: control::State,
    /// The manner in force ([`Command`]); `Balanced` races on `plan`.
    command: Command,
    /// Plans of the other manners, built the first time each is asked for.
    manners: Vec<(Command, Plan)>,
}

/// Grip the controller plans with, as a fraction of the model's limit: headroom for tracking
/// corrections, gusts of load transfer, and the yaw dynamics the quasi-steady model leaves
/// out. [`theoretical_lap_s`] plans with the full limit.
const PLAN_GRIP: f64 = 0.98;

/// Everything precomputed for one car on one track.
#[derive(Debug, Clone)]
pub(crate) struct Plan {
    pub model: model::CarModel,
    pub line: Arc<line::Line>,
    /// Target speed at each line sample, m/s, on fresh tires.
    pub speed: Vec<f64>,
    /// The same on fully worn tires (the compound's whole grip loss at full wear, `worn_loss`):
    /// the controller interpolates by the grip actually lost. Wear changes the grip-limited parts
    /// of the lap (cornering, braking, traction) and nothing that power or the limiter sets.
    pub speed_worn: Vec<f64>,
    /// The braking envelope on fresh and on fully worn tires (`profile::Profile::envelope`):
    /// where the plan is limited by drive, a car with more drive than its plan (in another
    /// car's tow) may go faster, up to the speed from which it can still brake for the corners.
    pub envelope: Vec<f64>,
    pub envelope_worn: Vec<f64>,
    /// Grip loss of the worn profile (the compound's loss at full wear), 0-1.
    pub worn_loss: f64,
    /// The car's limits at the planning grip.
    pub limits: profile::Limits,
    /// For racecraft, per line sample: the direction of the next corner (+1 right, -1 left, 0
    /// none on the lap) and the distance to it, m; and the distance to the next braking zone
    /// of the speed profile, m.
    pub corner_dir: Vec<f64>,
    pub corner_dist: Vec<f64>,
    pub brake_dist: Vec<f64>,
    /// Straight-line braking deceleration by speed, for racecraft (`traffic::brake_table`).
    pub brake_table: Vec<f64>,
    /// The flying lap of the planned profile (fresh tires, the grip the controller plans with),
    /// s: the pace this driver will attempt in this car.
    pub lap_s: f64,
    /// The same on fully worn tires (`speed_worn`), s.
    pub lap_worn_s: f64,
    /// Share of each wheel's remaining friction drive and brake may use while racing.
    pub long_use: f64,
    /// Covers the inside of the next corner against a car close behind (`defend`).
    pub defend: bool,
    /// Lifts off the throttle this long before each braking zone, s (`save_tires`; 0 never).
    pub coast_s: f64,
}

impl Plan {
    /// The plan for `model` on `line` at `manner`'s planning grip.
    fn build(spec: &CarSpec, model: model::CarModel, line: Arc<line::Line>, m: manner::Manner) -> Plan {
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
        // A braking zone starts where the profile drops by more than a gear shift's coasting
        // costs over the next few samples.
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

/// A corner, for racecraft, is where the racing line is tighter than this radius, m.
const CORNER_RADIUS_M: f64 = 150.0;
/// A braking zone, for racecraft, starts where the planned speed drops by more than this
/// (m/s) within this many samples.
const BRAKE_ZONE_DROP_MS: f64 = 2.0;
const BRAKE_ZONE_SAMPLES: usize = 10;

/// Per sample, the distance to the next sample (wrapping) where `hit` holds, and that sample's
/// `value`: `(value, distance)`, `(0, infinity)` if none on the lap.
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

/// A racing line for one track and one car geometry ([`LineGeometry`]). Building it is the
/// largest part of planning, so a run can build it once and pass it to both
/// [`Driver::with_line`] and [`theoretical_lap_with_line`], and a race can share it between
/// cars whose geometry is equal. Cheap to clone.
///
/// A line is bound to what it was built from: the car geometry, compared exactly, and a
/// fingerprint of the track's sampled centerline (every sample's position, the width, and the
/// spacing), not only its id, so a different circuit under the same id never reuses it. Handed
/// a line that does not fit, [`Driver::with_line`] and [`theoretical_lap_with_line`] build the
/// right one instead (they cannot fail or panic), with the same result as [`Driver::new`].
#[derive(Debug, Clone)]
pub struct RacingLine {
    geometry: LineGeometry,
    track: u64,
    line: Arc<line::Line>,
}

/// A fingerprint of the track geometry a racing line depends on: FNV-1a over the bits of the
/// width, the sample spacing, and every centerline sample's position and heading.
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
    /// The line for cars of `geometry` on `track`.
    pub fn new(track: &TrackModel, geometry: LineGeometry) -> RacingLine {
        RacingLine {
            geometry,
            track: track_fingerprint(track),
            line: Arc::new(line::Line::build(track, &geometry)),
        }
    }

    /// The line for the car `spec` on `track`.
    pub fn for_car(spec: &CarSpec, track: &TrackModel) -> RacingLine {
        RacingLine::new(track, LineGeometry::of(spec))
    }

    /// The car geometry this line was built for.
    pub fn geometry(&self) -> LineGeometry {
        self.geometry
    }

    /// Whether this line fits the car `spec` on `track`: built for this car geometry on this
    /// exact track geometry.
    pub fn fits(&self, spec: &CarSpec, track: &TrackModel) -> bool {
        self.geometry == LineGeometry::of(spec)
            && self.track == track_fingerprint(track)
            && self.line.len() == track.sample_count()
    }

    /// The line itself, rebuilt if it does not fit this car and track.
    fn for_use(&self, spec: &CarSpec, track: &TrackModel) -> Arc<line::Line> {
        if self.fits(spec, track) {
            Arc::clone(&self.line)
        } else {
            Arc::new(line::Line::build(track, &LineGeometry::of(spec)))
        }
    }
}

impl Driver {
    /// Builds the driver for `spec` on `track`: the racing line for this car's width and the
    /// speed profile for its own capabilities. `seed` is accepted for interface stability;
    /// the standard driver drives the same way for every seed.
    pub fn new(spec: &CarSpec, track: &TrackModel, seed: u32) -> Driver {
        Driver::with_line(spec, track, &RacingLine::for_car(spec, track), seed)
    }

    /// [`Driver::new`] with a racing line built beforehand (it is rebuilt if it was made for a
    /// different car geometry or track).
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

    /// Races in the manner of `command` from the next step on ([`Command`], `manner.rs`).
    /// `Balanced` is the standard driver exactly; the plan of another manner is built the first
    /// time it is asked for (a speed profile, a few milliseconds) and kept.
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

    /// This driver in the manner of `command` ([`Driver::set_command`]).
    #[must_use]
    pub fn with_command(mut self, command: Command) -> Driver {
        self.set_command(command);
        self
    }

    /// The manner in force.
    pub fn command(&self) -> Command {
        self.command
    }

    /// The plan of the manner in force.
    fn active(&self) -> &Plan {
        if self.command == Command::Balanced {
            return &self.plan;
        }
        self.manners
            .iter()
            .find(|(c, _)| *c == self.command)
            .map_or(&self.plan, |(_, p)| p)
    }

    /// The controls for the next step.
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

    /// The plan at centerline sample `i` (wrapped): line offset (m, positive right), line
    /// curvature (1/m), and target speed (m/s). For diagnostics and tests.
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

    /// The racing line's bound on `|offset|` at centerline sample `i` (wrapped), m. For
    /// diagnostics and tests.
    pub fn line_bound_at(&self, i: usize) -> f64 {
        let b = &self.plan.line.bounds;
        b.get(i % b.len().max(1)).copied().unwrap_or(0.0)
    }

    /// Controller internals of the last step, for diagnostics: wanted acceleration (m/s^2),
    /// the lateral acceleration the pedals budgeted for (m/s^2), the largest brake input and
    /// the largest drive force (N) the grip allowed (0 when not in that mode), the curvature
    /// the path loop wanted and the one commanded (1/m), and the feedforward and yaw-feedback
    /// steer (rad).
    pub fn debug(&self) -> [f64; 8] {
        let [a, b, c, d] = self.state.debug;
        let [e, f, g, h] = self.state.debug_steer;
        [a, b, c, d, e, f, g, h]
    }

    /// Racecraft internals, for diagnostics and tests: the lane's offset from the line (m),
    /// the side of a pass in progress (0 for none), whether traffic held the car back this step,
    /// and how long following has been holding it (s).
    pub fn racecraft_debug(&self) -> (f64, f64, bool, f64) {
        self.state.racecraft_debug()
    }

    /// Whether racecraft is passing a car, and whether it is giving way to one. For diagnostics
    /// and training.
    pub fn manoeuvre(&self) -> (bool, bool) {
        self.state.manoeuvre()
    }

    /// Gap to the car ahead that racecraft follows, m (infinite for none). For diagnostics.
    pub fn racecraft_gap(&self) -> f64 {
        self.state.racecraft_gap()
    }

    /// The flying lap this driver plans in this car, s: its own speed profile at the grip the
    /// controller plans with (what it will actually attempt, a little slower than
    /// [`theoretical_lap_s`]), at the tires' wear as of the last step: between the fresh and the
    /// fully worn profile by the grip the tires have lost, as the controller drives. Fresh
    /// before the first step. Shown to other drivers as [`NearbyCar::pace_s`], so the courtesy
    /// rule compares the pace the cars have now, not the pace they had on new tires.
    pub fn planned_lap_s(&self) -> f64 {
        let p = self.active();
        p.lap_s + (p.lap_worn_s - p.lap_s) * self.state.worn_share
    }

    /// This driver with the courtesy rule set (`None` turns it off). The standard driver races
    /// with [`Courtesy::STANDARD`]: it lets a car through whose planned lap is at least 1%
    /// quicker than its own and that has shown it on the road, once that car has been close
    /// behind for a while (`traffic` module docs). Off is for tests and comparisons.
    #[must_use]
    pub fn with_courtesy(mut self, rule: Option<Courtesy>) -> Driver {
        self.state.set_courtesy(rule);
        self
    }

    /// Courtesy so far, for diagnostics: yields started, yields completed (the other car went
    /// by), and the grid index of the car the last completed yield let by.
    pub fn courtesy_debug(&self) -> (u32, u32, Option<usize>) {
        self.state.courtesy_debug()
    }

    /// The courtesy rule's record of the car with grid index `key`: seconds this car has been
    /// close behind it and whether a corner exit fell in that time; the same for it close
    /// behind this car. For diagnostics.
    pub fn courtesy_close(&self, key: usize) -> (f64, bool, f64, bool) {
        self.state.courtesy_close(key)
    }

    /// The last yield's separation across the road (m), road left before the braking zone (s),
    /// time the other car needs to get by (s), and its grid index. For diagnostics.
    pub fn courtesy_probe(&self) -> [f64; 4] {
        self.state.courtesy_probe()
    }

    /// Passes this car started for a yield it was owed, lifts it started for a yield it gave,
    /// and steps it was owed a yield. For diagnostics.
    pub fn courtesy_diag(&self) -> [u32; 3] {
        self.state.courtesy_diag()
    }

    /// Whether the controller is racing (not recovering). For diagnostics and tests.
    pub fn is_racing(&self) -> bool {
        self.state.mode == control::Mode::Race
    }

    /// For experiments: a lane `shift[i]` m off this car's racing line at each centerline
    /// sample (kept inside the line's own edge bounds, which the lane may use), with the speed profile of that path at
    /// `grip` of the model's limit (fresh and worn). `attack` lets the car use its braking
    /// envelope on straights.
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

    /// For experiments: the minimum-curvature path confined to `lo[i]..=hi[i]` (offsets from the
    /// centerline, within the racing line's bounds) at each centerline sample, as offsets from
    /// the racing line.
    #[doc(hidden)]
    pub fn lab_band(&self, track: &TrackModel, lo: &[f64], hi: &[f64]) -> Vec<f64> {
        let line = &self.plan.line;
        line.band_offsets(track, lo, hi)
            .iter()
            .zip(&line.offset)
            .map(|(e, o)| e - o)
            .collect()
    }

    /// For experiments: drive `lane` (racecraft keeps its following and side-by-side rules but
    /// starts no pass), or the normal racecraft with `None`.
    #[doc(hidden)]
    pub fn set_lab_lane(&mut self, lane: Option<LabLane>) {
        self.state.lab = lane;
    }
}

/// A lane and its speed profile, for experiments ([`Driver::lab_lane`]).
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
    /// The lane's planned speed at centerline sample `i`, m/s (fresh tires).
    pub fn speed_at(&self, i: usize) -> f64 {
        let n = self.speed.len().max(1);
        self.speed.get(i % n).copied().unwrap_or(0.0)
    }
    /// The lane's offset from the racing line at sample `i`, m.
    pub fn shift_at(&self, i: usize) -> f64 {
        let n = self.shift.len().max(1);
        self.shift.get(i % n).copied().unwrap_or(0.0)
    }
}

/// Lap time of the driver's own grip-limited speed profile for `spec` on `track`, flying lap,
/// fresh tires, s: the racing line this car's driver uses, the full cornering, braking, and
/// traction limits of the car model (which keeps the rear axle's yaw stability reserve, see
/// `model.rs`), and the shift policy's time without drive. The controller plans the same way
/// at 98% of grip.
pub fn theoretical_lap_s(spec: &CarSpec, track: &TrackModel) -> Result<f64, SimError> {
    theoretical_lap_with_line(spec, track, &RacingLine::for_car(spec, track))
}

/// [`theoretical_lap_s`] on a racing line built beforehand (rebuilt if it does not fit).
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

/// A held-out track with `kind: "generated"` and its `generator` block, from `seed`: see
/// [`generator`]. Deterministic for a seed; passes every track check.
pub fn generate_track(seed: u32) -> Result<Track, SimError> {
    generator::generate(seed)
}
