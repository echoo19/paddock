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
mod line;
mod model;
mod profile;
mod rejoin;
#[cfg(test)]
mod tests;

pub use line::LineGeometry;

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
    /// The same with the front tires, and with the rear tires, fully worn (the compound's
    /// whole grip loss on that axle): the controller interpolates by each axle's own wear.
    /// Wear changes the grip-limited parts of the lap (cornering, braking, traction) and
    /// nothing that power or the limiter sets.
    pub speed_front_worn: Vec<f64>,
    pub speed_rear_worn: Vec<f64>,
    /// The car's limits at the planning grip.
    pub limits: profile::Limits,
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
        let limits = profile::Limits::new(&model, PLAN_GRIP);
        let fresh = profile::Profile::build(&limits, &line);
        // Worn axles: the same transient grip scales as fresh (the transients barely change
        // with grip), so only the steady passes run again.
        let worn = |wear: [f64; 4]| {
            let limits = profile::Limits::new(&model.with_wear(wear), PLAN_GRIP);
            profile::Profile::with_scale(&limits, &line, &fresh.scale).v
        };
        let speed_front_worn = worn([1.0, 1.0, 0.0, 0.0]);
        let speed_rear_worn = worn([0.0, 0.0, 1.0, 1.0]);
        Driver {
            plan: Plan {
                model,
                line,
                speed: fresh.v,
                speed_front_worn,
                speed_rear_worn,
                limits,
            },
            state: control::State::default(),
        }
    }

    /// The controls for the next step.
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        control::control(&self.plan, &mut self.state, input)
    }

    /// The plan at the track's centerline sample `i` (wrapped; the plan's own samples start
    /// at the line's anchor, so this interpolates): line offset (m, positive right), line
    /// curvature (1/m), and target speed (m/s). For diagnostics and tests.
    pub fn plan_at(&self, i: usize) -> (f64, f64, f64) {
        let line = &self.plan.line;
        let s = self.sample_s(i);
        (
            line.at(&line.offset, s),
            line.at(&line.curvature, s),
            line.at(&self.plan.speed, s),
        )
    }

    /// The racing line's bound on `|offset|` at the track's centerline sample `i` (wrapped,
    /// interpolated), m. For diagnostics and tests.
    pub fn line_bound_at(&self, i: usize) -> f64 {
        let line = &self.plan.line;
        line.at(&line.bounds, self.sample_s(i))
    }

    /// Centerline distance of the track's sample `i`, m.
    fn sample_s(&self, i: usize) -> f64 {
        let line = &self.plan.line;
        (i % line.len().max(1)) as f64 * line.ds_c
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

    /// Whether the controller is racing (not recovering). For diagnostics and tests.
    pub fn is_racing(&self) -> bool {
        self.state.mode == control::Mode::Race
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
    let lap = profile::Profile::build(&limits, &line).lap_time_s;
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
