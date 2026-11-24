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
//! **The bodies below are placeholders** written by the sim engineer so the time-trial runner
//! can be tested end to end. They are marked `PLACEHOLDER` and are not the standard driver.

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
    /// PLACEHOLDER state: integral of the speed error.
    speed_integral: f64,
}

/// PLACEHOLDER target speed, m/s: slow enough that any valid car holds the centerline.
const PLACEHOLDER_SPEED_MS: f64 = 10.0;
/// PLACEHOLDER look-ahead distance for pure pursuit, m.
const PLACEHOLDER_LOOKAHEAD_M: f64 = 8.0;

impl Driver {
    /// Builds the driver for `spec` on `track`. `seed` is the run's seed, for any deliberate
    /// variation the driver wants (the same seed must give the same driving).
    ///
    /// PLACEHOLDER: precomputes nothing.
    pub fn new(spec: &CarSpec, track: &TrackModel, seed: u32) -> Driver {
        let _ = (spec, track, seed);
        Driver {
            speed_integral: 0.0,
        }
    }

    /// The controls for the next step.
    ///
    /// PLACEHOLDER: pure pursuit of the centerline 8 m ahead at a steady 10 m/s.
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let car = input.car;
        let target = input
            .track
            .point_at(input.position.s_m + PLACEHOLDER_LOOKAHEAD_M);
        let (dx, dy) = (target.x - car.x, target.y - car.y);
        let bearing = crate::math::atan2(dy, dx);
        let alpha = crate::math::wrap_angle(bearing - car.heading);
        let distance = crate::math::hypot(dx, dy).max(1.0);
        let wheel_angle =
            crate::math::atan(2.0 * input.spec.wheelbase_m * crate::math::sin(alpha) / distance);
        let steer = wheel_angle / input.spec.max_steer_rad;

        let error = PLACEHOLDER_SPEED_MS - car.speed_ms();
        self.speed_integral = (self.speed_integral + error * crate::DT).clamp(-5.0, 5.0);
        let push = 0.3 * error + 0.2 * self.speed_integral;
        Controls {
            throttle: push.clamp(0.0, 1.0),
            brake: (-push).clamp(0.0, 1.0),
            steer: steer.clamp(-1.0, 1.0),
        }
    }
}

/// Lap time of the driver's own grip-limited speed profile for `spec` on `track`, flying lap,
/// fresh tires, s.
///
/// PLACEHOLDER: always an error, so nobody mistakes it for a real number.
pub fn theoretical_lap_s(spec: &CarSpec, track: &TrackModel) -> Result<f64, SimError> {
    let _ = (spec, track);
    Err(SimError::not_implemented(
        "theoretical_lap (the standard driver is still a placeholder)",
    ))
}

/// A held-out track with `kind: "generated"` and its `generator` block, from `seed`.
///
/// PLACEHOLDER: not implemented.
pub fn generate_track(seed: u32) -> Result<Track, SimError> {
    let _ = seed;
    Err(SimError::not_implemented(
        "generate_track (the track generator is not written yet)",
    ))
}
