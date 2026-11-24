//! The per-step controller: follows the racing line and the speed profile, keeps every wheel
//! inside its friction circle (threshold braking and traction control), damps yaw, and
//! recovers when the car is off line, off track, spun, stopped, or has gone around a timing
//! gate.
//!
//! Everything heavy is precomputed in [`super::Plan`]; a step is a few table lookups, a handful
//! of transcendental functions, and arithmetic.

use super::line::Line;
use super::model::CarModel;
use super::{DriverInput, Plan};
use crate::math::{atan2, clamp, cos, sin, tan, wrap_angle};
use crate::replay::GateSide;
use crate::vehicle::Controls;

/// Path tracking: the preview time and the shortest preview distance of the lateral loop.
const PREVIEW_S: f64 = 0.55;
const PREVIEW_MIN_M: f64 = 7.0;
/// Integral time of the lateral loop, s, and the most error it may integrate, m.
const LATERAL_INTEGRAL_S: f64 = 1.5;
const LATERAL_INTEGRAL_MAX: f64 = 0.5;
/// The integral only accumulates errors smaller than this, m, above this speed, m/s.
const LATERAL_INTEGRAL_BAND_M: f64 = 0.75;
const LATERAL_INTEGRAL_MIN_MS: f64 = 10.0;
/// Damping ratio of the lateral loop.
const ZETA: f64 = 0.9;
/// The reference curvature is averaged over this much time ahead of the car, s.
const CURVATURE_LEAD_S: f64 = 0.12;
/// The steering may ask for this much more lateral acceleration than the plan's limit.
const LATERAL_HEADROOM: f64 = 1.04;
/// Running wide, the speed target allows this much more lateral acceleration than the plan.
const TURN_HEADROOM: f64 = 1.15;
/// The speed target never goes below this, m/s.
const MIN_TARGET_MS: f64 = 3.0;
/// Below this speed the running-wide limit uses the curvature search, m/s.
const TURN_TABLE_MIN_MS: f64 = 5.0;
/// Countersteer starts when the rear slip angle passes this fraction of its peak, and adds
/// this many radians of steer per radian beyond it.
const SLIDE_ONSET: f64 = 0.8;
const COUNTERSTEER_GAIN: f64 = 2.0;
/// The brake backs off when the rear slip angle passes this multiple of its peak.
const BRAKE_SLIDE: f64 = 1.25;
/// The steering keeps the front slip angle within this many peak slip angles.
const FRONT_SLIP_LIMIT: f64 = 1.1;
/// When the slip limiter cuts more than this much steering (rad), the car is understeering
/// and the speed target drops to this share of the current speed.
const UNDERSTEER_CUT_RAD: f64 = 0.02;
const UNDERSTEER_SLOW: f64 = 0.95;
/// Below this forward speed the slip limiter is off, m/s (slip angles are not meaningful).
const LOW_SPEED_MS: f64 = 3.0;
/// Yaw-rate feedback gain (dimensionless, scaled by wheelbase over speed).
const YAW_GAIN: f64 = 4.0;
/// The speed loop looks this far ahead on the profile, s, and never less than this many m.
const SPEED_LEAD_S: f64 = 0.25;
const SPEED_LEAD_MIN_M: f64 = 2.0;
/// Fraction of each wheel's remaining friction the drive and brake may use.
const LONG_USE: f64 = 0.97;
/// Feedback trims on drive and brake: the factor per step while a wheel spins, locks, or a
/// driven axle slides, the floor, and the recovery per step.
const TRIM_DECAY: f64 = 0.95;
const TRIM_FLOOR: f64 = 0.4;
const TRIM_RECOVER: f64 = 0.02;
/// Braking counts as straight (the front may go past first lock) while the line's lateral
/// acceleration is under this share of the car's limit, fading out toward it.
const STRAIGHT_BRAKE_SHARE: f64 = 0.1;
/// Lower bound on the brake input allowed when the lateral load leaves no room, so an
/// over-fast car can still slow down.
const MIN_BRAKE_ROOM: f64 = 0.15;

/// Recovery: enter when the heading is this far off the line, rad.
const RECOVER_HEADING_RAD: f64 = 1.0;
/// Leave recovery when the heading is within this of the line, rad.
const REJOIN_HEADING_RAD: f64 = 0.3;
/// Rejoin turns (radii in `rejoin.rs`) are driven at the speed that uses this share of the
/// tires' grip (less on grass).
const TURN_GRIP: f64 = 0.85;
/// Rejoin speeds, m/s, and the deceleration planned ahead of a turn, m/s^2 (per unit grip).
const RECOVER_MIN_MS: f64 = 4.0;
const RECOVER_TURN_MAX_MS: f64 = 12.0;
const RECOVER_CRUISE_MS: f64 = 20.0;
const RECOVER_DECEL: f64 = 6.0;
/// Above the turning speed by more than this, recovery slows down before following a path,
/// m/s.
const PATH_SPEED_MARGIN_MS: f64 = 4.0;
/// Below this first-arc angle the rejoin path is driven as straight, rad, with this heading
/// gain.
const PATH_STRAIGHT_RAD: f64 = 0.03;
/// The rejoin path is steered by its mean curvature over the distance covered in this time,
/// s, at least [`PATH_WINDOW_MIN_M`] and at most the turning radius.
const PATH_WINDOW_S: f64 = 0.4;
const PATH_WINDOW_MIN_M: f64 = 1.5;
/// Slowing down for a rejoin turn, the brake may use grip up to the lateral load this share
/// of the car's limit leaves free.
const BRAKE_FIRST_SHARE: f64 = 0.5;
/// Share of each wheel's remaining grip drive and brake may use during recovery (traction
/// control keeps the driven wheels inside it, so a car on the grass does not spin in place).
const RECOVER_LONG_USE: f64 = 0.9;
/// A car slower than this for [`STUCK_S`] after the start counts as stuck, m/s.
const STUCK_MS: f64 = 1.0;
const STUCK_S: f64 = 2.0;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    /// Following the line at the profile speed.
    Race,
    /// Getting back to the road and through the next gate forwards (a planned rejoin path).
    Rejoin,
}

/// Controller state carried between steps.
#[derive(Debug, Clone)]
pub(crate) struct State {
    pub mode: Mode,
    /// Time the car has been slower than [`STUCK_MS`], s.
    slow_s: f64,
    /// Feedback trims on top of the model-based traction and brake limits (0..1).
    tc_trim: f64,
    abs_trim: f64,
    /// Integral of the lateral error from the line while racing, m s.
    lateral_integral: f64,
    /// The gate that was next when recovery started: recovery lasts at least until the
    /// recorder has moved past it.
    rejoin_gate: usize,
    /// The rejoin route being followed.
    recovery: super::rejoin::Recovery,
    /// Internals of the last step, for diagnostics: wanted acceleration, lateral
    /// acceleration, largest brake input allowed, largest drive force allowed.
    pub debug: [f64; 4],
    /// Steering internals of the last step, for diagnostics: wanted and commanded curvature,
    /// feedforward and yaw-feedback steer.
    pub debug_steer: [f64; 4],
}

impl Default for State {
    fn default() -> Self {
        State {
            mode: Mode::Race,
            slow_s: 0.0,
            tc_trim: 1.0,
            abs_trim: 1.0,
            lateral_integral: 0.0,
            rejoin_gate: 0,
            recovery: super::rejoin::Recovery::default(),
            debug: [0.0; 4],
            debug_steer: [0.0; 4],
        }
    }
}

/// Values of the line interpolated at a distance along the centerline.
struct LinePoint {
    offset: f64,
    heading: f64,
}

fn line_at(line: &Line, s: f64) -> LinePoint {
    let n = line.len().max(1);
    let f = (s / line.ds_c).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    let h0 = get(&line.heading, i);
    LinePoint {
        offset: get(&line.offset, i) + (get(&line.offset, j) - get(&line.offset, i)) * u,
        heading: wrap_angle(h0 + wrap_angle(get(&line.heading, j) - h0) * u),
    }
}

/// A per-sample array at a centerline distance, linearly interpolated.
fn sample_at(values: &[f64], ds: f64, s: f64) -> f64 {
    let n = values.len().max(1);
    let f = (s / ds).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    get(values, i) + (get(values, j) - get(values, i)) * u
}

/// Friction capacities of the four wheels as of the last step, or static estimates before
/// the first.
fn capacities(input: &DriverInput<'_>, model: &CarModel) -> [f64; 4] {
    let caps = input.last.wheels.map(|w| w.capacity_n);
    if caps.iter().any(|c| *c > 0.0) {
        return caps;
    }
    let front = model.m * model.g * model.wd / 2.0;
    let rear = model.m * model.g * (1.0 - model.wd) / 2.0;
    [front, front, rear, rear].map(|z| model.capacity(z, 1.0))
}

/// Steering for a path of curvature `kappa` at speed `v`: kinematic angle plus the front slip
/// minus the rear slip the lateral force needs at the current loads. Slip is taken from the
/// tire curve's initial slope (`u / (B C)`), not its inverse: near the peak the inverse is
/// so steep that a small error in the estimated load share becomes a large steering error,
/// and the yaw and path loops correct what the linear estimate leaves out.
fn steer_for(model: &CarModel, caps: [f64; 4], v: f64, kappa: f64) -> f64 {
    let a_lat = v * v * kappa;
    let y_front = (model.m * a_lat * model.b / model.wb).abs();
    let y_rear = (model.m * a_lat * model.a / model.wb).abs();
    let [fl, fr, rl, rr] = caps;
    let u_f = if fl + fr > 0.0 {
        y_front / (fl + fr)
    } else {
        1.0
    };
    let u_r = if rl + rr > 0.0 {
        y_rear / (rl + rr)
    } else {
        1.0
    };
    let per_u = 1.0 / (model.curve_b * model.curve_c);
    let slip = (u_f.min(1.0) - u_r.min(1.0)) * per_u;
    model.wb * kappa + slip * kappa.signum()
}

/// Keeps the front tires at or near their peak slip angle: past it they slide, give less
/// force, and the car washes wide however much more lock it is given. The front contact
/// patch moves at angle `atan((v_y + a r) / v_x)` to the car's axis; the wheel angle stays
/// within [`FRONT_SLIP_LIMIT`] peak slip angles of it.
fn limit_front_slip(model: &CarModel, input: &DriverInput<'_>, delta: f64) -> f64 {
    let (vx, vy) = input.car.body_velocity();
    if vx < LOW_SPEED_MS {
        return delta;
    }
    let patch = crate::math::atan((vy + model.a * input.car.yaw_rate) / vx);
    let reach = FRONT_SLIP_LIMIT * model.alpha_peak;
    delta.clamp(patch - reach, patch + reach)
}

/// Countersteer (rad) for a rear axle past [`SLIDE_ONSET`] of its peak slip angle.
fn countersteer(model: &CarModel, input: &DriverInput<'_>) -> f64 {
    let w = &input.last.wheels;
    let rear = 0.5
        * (w.get(2).map_or(0.0, |w| w.slip_angle_rad) + w.get(3).map_or(0.0, |w| w.slip_angle_rad));
    let onset = SLIDE_ONSET * model.alpha_peak;
    if rear.abs() > onset {
        COUNTERSTEER_GAIN * (rear - onset * rear.signum())
    } else {
        0.0
    }
}

/// The brake force (magnitude, N) of a wheel with capacity `cap` and slip angle `slip` asked
/// for `demand` (N): the simulator's force law. Up to the capacity it delivers the demand; past
/// it the force falls toward sliding friction across the slide onset band.
fn wheel_brake_force(spec: &crate::CarSpec, cap: f64, slip: f64, demand: f64) -> f64 {
    if cap <= 0.0 {
        return 0.0;
    }
    let u = demand / cap;
    if u <= 1.0 {
        return demand;
    }
    let slide = ((u - 1.0) / spec.tire_slide_onset_band.max(1e-9)).min(1.0);
    (1.0 - slide) * cap + slide * spec.tire_sliding_ratio * cap * cos(slip)
}

/// The brake input up to `p_max` whose total brake force along the car's axis (fronts tilted
/// by the steer `delta`) is closest to `wanted` from below: the inverse of the simulator's
/// piecewise-linear brake-force law at the measured capacities. If `wanted` is more than any
/// input up to `p_max` gives, the input that gives the most.
fn invert_brake(
    spec: &crate::CarSpec,
    caps: [f64; 4],
    slips: [f64; 4],
    delta: f64,
    wanted: f64,
    p_max: f64,
) -> f64 {
    let bf = spec.brake_max_force_n * spec.brake_front / 2.0;
    let br = spec.brake_max_force_n * (1.0 - spec.brake_front) / 2.0;
    let shares = [bf, bf, br, br];
    let tilt = [cos(delta), cos(delta), 1.0, 1.0];
    let total = |p: f64| -> f64 {
        (0..4)
            .map(|k| {
                get(&tilt, k)
                    * wheel_brake_force(spec, get(&caps, k), get(&slips, k), p * get(&shares, k))
            })
            .sum()
    };
    // Breakpoints of the piecewise-linear law: each wheel's first lock and full slide.
    let band = 1.0 + spec.tire_slide_onset_band;
    let mut points: Vec<f64> = vec![0.0, p_max];
    for k in 0..4 {
        let share = get(&shares, k);
        if share > 0.0 {
            for f in [1.0, band] {
                let p = f * get(&caps, k) / share;
                if p > 0.0 && p < p_max {
                    points.push(p);
                }
            }
        }
    }
    points.sort_by(f64::total_cmp);
    let mut best = (0.0, 0.0);
    let mut prev = (0.0, 0.0);
    for &p in &points {
        let t = total(p);
        if t >= wanted && prev.1 < wanted {
            // On this linear piece: the input that gives exactly `wanted`.
            let span = t - prev.1;
            return if span > 1e-9 {
                prev.0 + (p - prev.0) * (wanted - prev.1) / span
            } else {
                p
            };
        }
        if t > best.1 {
            best = (p, t);
        }
        prev = (p, t);
    }
    best.0
}

/// Throttle and brake for a wanted acceleration `accel` (m/s^2) along the path, within each
/// wheel's remaining grip at the loads, wear, and surface the last step measured.
///
/// The force along the car's axis comes from the body-frame balance: the path acceleration is
/// `a_x cos(beta) + a_y sin(beta)` with the measured body-frame `a_y` (drag included) and the
/// measured sideslip `beta`, and drag acts along the velocity. The front tires' lateral force
/// tilted by the signed steer `delta` is part of that balance (it scrubs or, countersteering,
/// pushes). Each axle must also give its lateral force: the larger of what it gives now and
/// what the path asks (`a_lat_drive` when driving, `a_lat_brake` when braking: a car that is
/// over speed still slows and runs a little wide), plus room for the yaw correction the
/// steering is making. On a steered driven axle that leaves an interval of drive force, both of
/// whose ends are honoured. The brake input inverts the simulator's brake-force law, so it
/// delivers the deceleration asked; past a front wheel's first lock only when the car is truly
/// going straight (no steering correction and no lateral demand) and the plan found that
/// stops harder.
#[allow(clippy::too_many_arguments)]
fn pedals(
    input: &DriverInput<'_>,
    plan: &Plan,
    caps: [f64; 4],
    accel: f64,
    (a_lat_drive, a_lat_brake): (f64, f64),
    delta: f64,
    use_frac: f64,
    state: &mut State,
) -> (f64, f64) {
    let model = &plan.model;
    let spec = input.spec;
    let last = input.last;
    let v = input.car.speed_ms();
    let (vxb, vyb) = input.car.body_velocity();
    let beta = if vxb > LOW_SPEED_MS {
        atan2(vyb, vxb)
    } else {
        0.0
    };
    let (sb, cb) = (sin(beta), cos(beta).max(0.3));
    let (sd, cd) = (sin(delta), cos(delta).max(0.3));
    let wheel = |k: usize| last.wheels.get(k).copied().unwrap_or_default();
    // Contact force along the car's axis that gives `accel` along the path (body frame).
    let ax_need = (accel - input.last.ay_body_ms2 * sb) / cb;
    let fx_contact = model.m * ax_need + model.drag(v) * cos(beta);
    // The fronts' lateral force tilted by the steer adds `-fy sin(delta)` along the axis.
    let fy_front_now = wheel(0).fy_n + wheel(1).fy_n;
    let fy_rear_now = wheel(2).fy_n + wheel(3).fy_n;
    let from_wheels = fx_contact + fy_front_now * sd;

    // Lateral force each axle must give (body frame, signed like the measured force): the
    // larger of now and the path's steady split, plus half the yaw-correction moment.
    let r = input.car.yaw_rate;
    let correction = model.yaw_inertia
        * (input.last.yaw_accel_rads2.abs() * super::model::YAW_RESPONSE_S + 0.1 * r.abs())
        / super::model::YAW_RESPONSE_S;
    let axle_need = |a_lat: f64| {
        let pick = |now: f64, planned: f64, lever: f64| {
            let sign = if now.abs() > 1.0 {
                now.signum()
            } else {
                planned.signum()
            };
            sign * (now.abs().max(planned.abs()) + 0.5 * correction / lever.max(0.1))
        };
        (
            pick(
                fy_front_now * cd + 0.0,
                model.m * a_lat * model.b / model.wb,
                model.a,
            ),
            pick(fy_rear_now, model.m * a_lat * model.a / model.wb, model.b),
        )
    };
    let [cfl, cfr, crl, crr] = caps;

    // Feedback trims: back off when a wheel spun or locked last step, or a driven axle is
    // past its peak slip angle (it is sliding sideways and drive makes it worse; the same rule
    // for driven fronts and driven rears); recover slowly.
    let axle_slip =
        |k: usize| 0.5 * (wheel(k).slip_angle_rad.abs() + wheel(k + 1).slip_angle_rad.abs());
    let sliding = (model.drive_front > 0.0 && axle_slip(0) > model.alpha_peak)
        || (model.drive_front < 1.0 && axle_slip(2) > model.alpha_peak);
    if last.wheelspin || sliding {
        state.tc_trim = (state.tc_trim * TRIM_DECAY).max(TRIM_FLOOR);
    } else {
        state.tc_trim = (state.tc_trim + TRIM_RECOVER).min(1.0);
    }

    if from_wheels >= 0.0 {
        let (y_front, y_rear) = axle_need(a_lat_drive);
        let sf = model.drive_front;
        // Front wheel-frame lateral need for a per-wheel drive force x (signed steer and
        // force: countersteer is handled by the signs).
        let front_need = |x: f64| ((y_front - 2.0 * x * sd) / cd).abs();
        let rear_need = |_x: f64| y_rear.abs();
        let front = CarModel::axle_x_interval(cfl, cfr, front_need);
        let rear = CarModel::axle_x_interval(crl, crr, rear_need);
        let (mut f_lo, mut f_hi): (f64, f64) = (0.0, f64::INFINITY);
        for (share, interval) in [(sf / 2.0, front), ((1.0 - sf) / 2.0, rear)] {
            if share > 0.0 {
                let (lo, hi) = interval.unwrap_or((0.0, 0.0));
                f_lo = f_lo.max(lo / share);
                f_hi = f_hi.min(use_frac * hi / share);
            }
        }
        let c1 = sf * cd + (1.0 - sf);
        let wanted = from_wheels / c1.max(0.3);
        // Below the interval the steering needs more drive than the wanted acceleration:
        // hold the path (the speed target, not the pedal, deals with the speed).
        let force = wanted.max(f_lo.min(f_hi)).min(f_hi * state.tc_trim);
        state.debug = [accel, a_lat_drive, f_lo, f_hi];
        let full = spec.full_throttle_force_n(input.car.gear, vxb.abs());
        let throttle = if full > 1.0 { force / full } else { 1.0 };
        (clamp(throttle, 0.0, 1.0), 0.0)
    } else {
        let wanted = -from_wheels;
        let (y_front, y_rear) = axle_need(a_lat_brake);
        let front_need = |x: f64| ((y_front + 2.0 * x * sd) / cd).abs();
        let rear_need = |_x: f64| y_rear.abs();
        let front_room =
            use_frac * CarModel::axle_x_interval(cfl, cfr, front_need).map_or(0.0, |i| i.1);
        let rear_room =
            use_frac * CarModel::axle_x_interval(crl, crr, rear_need).map_or(0.0, |i| i.1);
        let bf = model.brake_max * model.brake_front / 2.0;
        let br = model.brake_max * (1.0 - model.brake_front) / 2.0;
        let mut p_max: f64 = 1.0;
        for (k, (room, share)) in [
            (front_room, bf),
            (front_room, bf),
            (rear_room, br),
            (rear_room, br),
        ]
        .into_iter()
        .enumerate()
        {
            let floor = MIN_BRAKE_ROOM * get(&caps, k);
            if share > 0.0 {
                p_max = p_max.min(room.max(floor) / share);
            }
        }
        // Truly straight: no lateral demand on either axle beyond a small share of its grip
        // (the steering is not correcting). Then the plan's straight-line input applies, past
        // first lock where the plan found that stops harder and the car stays stable.
        let lateral_use =
            (y_front.abs() / (cfl + cfr).max(1.0)).max(y_rear.abs() / (crl + crr).max(1.0));
        let straightness = (1.0 - lateral_use / STRAIGHT_BRAKE_SHARE).max(0.0);
        let (_, planned, _) = plan.limits.brake(v, 0.0);
        if straightness > 0.0 {
            p_max = p_max.max(p_max + (planned - p_max) * straightness);
        }
        // Lock feedback: a lock the plan did not intend backs the brake off. Past first lock
        // is intended only going straight, and only up to the plan's input.
        let front_locked = wheel(0).locked || wheel(1).locked;
        let rear_locked = wheel(2).locked || wheel(3).locked;
        let intended =
            straightness > 0.0 && last.brake_force_n <= planned * model.brake_max * 1.001;
        let unwanted_lock = if intended {
            let rear_planned = {
                let rear_cap = crl.min(crr);
                br > 0.0 && planned * br > rear_cap
            };
            rear_locked && !rear_planned
        } else {
            front_locked || rear_locked
        };
        // At the cornering limit the rear sits at its peak slip angle; only well past it is it
        // sliding, and only then does the brake back off.
        let rear_sliding = axle_slip(2) > BRAKE_SLIDE * model.alpha_peak;
        if unwanted_lock || rear_sliding {
            state.abs_trim = (state.abs_trim * TRIM_DECAY).max(TRIM_FLOOR);
        } else {
            state.abs_trim = (state.abs_trim + TRIM_RECOVER).min(1.0);
        }
        let p_max = (p_max * state.abs_trim).clamp(0.0, 1.0);
        let slips = last.wheels.map(|w| w.slip_angle_rad);
        let pedal = invert_brake(spec, caps, slips, delta, wanted, p_max);
        state.debug = [accel, a_lat_brake, p_max, 0.0];
        (0.0, clamp(pedal, 0.0, 1.0))
    }
}

/// The controls for one step.
pub(crate) fn control(plan: &Plan, state: &mut State, input: &DriverInput<'_>) -> Controls {
    let model = &plan.model;
    let line = &plan.line;
    let pos = &input.position;
    let car = input.car;
    let v = car.speed_ms();
    let ds = line.ds_c;
    let half_width = input.track.width_m() / 2.0;

    let here = line_at(line, pos.s_m);
    let lateral = pos.offset_m - here.offset;
    let heading_err = wrap_angle(car.heading - here.heading);
    let (vxb, vyb) = car.body_velocity();
    let slip = if v > 2.0 {
        atan2(vyb, vxb.abs().max(0.1))
    } else {
        0.0
    };
    let course_err = wrap_angle(heading_err + slip);

    // Stuck detection.
    if v < STUCK_MS && input.t_s > 1.0 {
        state.slow_s += crate::DT;
    } else {
        state.slow_s = 0.0;
    }

    // Mode changes.
    let gate = &pos.next_gate;
    let wheels_off = pos.wheels_on_track.iter().filter(|on| !**on).count();
    let beyond_limits = pos.offset_m.abs() > half_width + input.spec.track_width_m / 2.0;
    match state.mode {
        Mode::Race => {
            let lost = gate.side == GateSide::Past
                || heading_err.abs() > RECOVER_HEADING_RAD
                || beyond_limits
                || state.slow_s > STUCK_S;
            if lost {
                state.mode = Mode::Rejoin;
                state.rejoin_gate = gate.index;
                state.recovery = super::rejoin::Recovery::default();
            }
        }
        Mode::Rejoin => {
            // Never before the recorder has advanced past the gate that was next when the
            // car got lost: back on the road is not through the gate (the road may be another
            // part of the track, or the car may be past the gate's line beside it).
            let back = gate.index != state.rejoin_gate
                && gate.side != GateSide::Past
                && wheels_off == 0
                && heading_err.abs() < REJOIN_HEADING_RAD
                && lateral.abs() < sample_at(&line.bounds, ds, pos.s_m).max(1.0);
            if back {
                state.mode = Mode::Race;
            }
        }
    }

    if state.mode != Mode::Race {
        state.lateral_integral = 0.0;
    } else {
        state.recovery.clear();
    }
    let caps = capacities(input, model);
    match state.mode {
        Mode::Race => race(plan, state, input, caps, lateral, course_err, v),
        Mode::Rejoin => rejoin(plan, state, input, caps, v),
    }
}

/// Racing: follow the line at the profile speed.
fn race(
    plan: &Plan,
    state: &mut State,
    input: &DriverInput<'_>,
    caps: [f64; 4],
    lateral: f64,
    course_err: f64,
    v: f64,
) -> Controls {
    let model = &plan.model;
    let line = &plan.line;
    let ds = line.ds_c;
    let s = input.position.s_m;

    // Lateral loop: second-order convergence onto the line over the preview distance.
    let preview = (v * PREVIEW_S).max(PREVIEW_MIN_M);
    let lead = (v * CURVATURE_LEAD_S).max(ds);
    let kappa_ref =
        0.5 * (sample_at(&line.curvature, ds, s) + sample_at(&line.curvature, ds, s + lead));
    // Integral action removes the steady offset a curvature feedforward error leaves in a long
    // corner (the proportional loop alone would hold half a meter of error at speed).
    // Only small errors at speed are integrated: large ones (the launch from the centerline,
    // a rejoin) are the proportional loop's job and would wind the integral up.
    if lateral.abs() < LATERAL_INTEGRAL_BAND_M && v > LATERAL_INTEGRAL_MIN_MS {
        let cap = LATERAL_INTEGRAL_MAX * LATERAL_INTEGRAL_S;
        state.lateral_integral = (state.lateral_integral + lateral * crate::DT).clamp(-cap, cap);
    }
    let kappa_want = kappa_ref
        - (lateral + state.lateral_integral / LATERAL_INTEGRAL_S) / (preview * preview)
        - 2.0 * ZETA * course_err / preview;
    // No more lateral acceleration than the car can hold at this speed: beyond it, more
    // steering only slides the tires, and the yaw reference would fight the countersteer a
    // sliding car needs. The speed loop deals with being too fast for the line.
    let kappa_cap = LATERAL_HEADROOM * plan.limits.a_lat(v) / (v * v).max(1.0);
    let kappa_cmd = kappa_want.clamp(-kappa_cap, kappa_cap);
    let mut delta = steer_for(model, caps, v, kappa_cmd);
    // Yaw damping toward the yaw rate the path asks for.
    let yaw_target = v * kappa_cmd;
    let yaw_fb = YAW_GAIN * model.wb / v.max(5.0) * (yaw_target - input.car.yaw_rate);
    state.debug_steer = [kappa_want, kappa_cmd, delta, yaw_fb];
    delta += yaw_fb;
    // Catch a sliding rear: countersteer by the rear slip angle beyond most of its peak, so
    // the front stops adding rotation the rear cannot hold.
    delta += countersteer(model, input);
    let wanted = delta;
    let delta = limit_front_slip(model, input, delta);
    // Understeering: the front tires are at their limit and the car cannot turn as much as
    // the path needs. Lifting is the only cure, so the speed target drops below the current
    // speed while the limiter is cutting the steering.
    let understeer = (wanted - delta).abs() > UNDERSTEER_CUT_RAD && wanted.abs() > delta.abs();
    let steer = clamp(delta / model.max_steer, -1.0, 1.0);

    // Speed loop: reach the profile speed a short way ahead, interpolated by each axle's own
    // wear between the fresh profile and the profiles with that axle fully worn.
    let w = &input.car.wear;
    let wear_front = 0.5 * (get(w, 0) + get(w, 1));
    let wear_rear = 0.5 * (get(w, 2) + get(w, 3));
    let mut scale = 1.0;
    let wheels_off = input
        .position
        .wheels_on_track
        .iter()
        .filter(|on| !**on)
        .count();
    if wheels_off > 0 {
        scale *= 0.9;
    }
    let reach = (v * SPEED_LEAD_S).max(SPEED_LEAD_MIN_M);
    // Running wide (the path loop wants more curvature than the line has): no faster than
    // the car can take that curvature.
    // Near a standstill lateral acceleration says nothing about steering, so the
    // curvature-based search answers there.
    let v_turn = if v > TURN_TABLE_MIN_MS {
        (TURN_HEADROOM * plan.limits.a_lat(v) / kappa_want.abs().max(1e-6)).sqrt()
    } else {
        plan.limits.corner_speed(kappa_want / TURN_HEADROOM)
    };
    let fresh = sample_at(&plan.speed, ds, s + reach);
    let front_worn = sample_at(&plan.speed_front_worn, ds, s + reach);
    let rear_worn = sample_at(&plan.speed_rear_worn, ds, s + reach);
    let planned = (fresh + (front_worn - fresh) * wear_front + (rear_worn - fresh) * wear_rear)
        .max(MIN_TARGET_MS);
    let mut v_target = (planned * scale).min(v_turn);
    if understeer {
        v_target = v_target.min(UNDERSTEER_SLOW * v);
    }
    let accel = (v_target * v_target - v * v) / (2.0 * reach);
    // The brake keeps room only for the lateral acceleration the plan needs here: at the
    // planned speed, not at an excess speed it is trying to shed.
    let v_plan = sample_at(&plan.speed, ds, s).min(v);
    let a_lat_line = v_plan * v_plan * sample_at(&line.curvature, ds, s);
    let (throttle, brake) = pedals(
        input,
        plan,
        caps,
        accel,
        (
            a_lat_line.abs().max(input.last.ay_body_ms2.abs()),
            a_lat_line,
        ),
        steer * model.max_steer,
        LONG_USE,
        state,
    );
    Controls {
        throttle,
        brake,
        steer,
    }
}

/// Recovery: follow a path of bounded curvature that crosses the next timing gate forwards
/// and keeps the car inside track limits where it can (planned and held by
/// [`super::rejoin::Recovery`]), turning at the speed the car's grip allows on that radius
/// and braking for each turn ahead of it.
fn rejoin(
    plan: &Plan,
    state: &mut State,
    input: &DriverInput<'_>,
    caps: [f64; 4],
    v: f64,
) -> Controls {
    let model = &plan.model;
    let car = input.car;
    let off = input.position.wheels_on_track.iter().any(|on| !*on);
    let surface = if off {
        input.spec.off_track_grip_scale
    } else {
        1.0
    };
    let full_lock = model.wb / tan(model.max_steer).max(1e-3);
    // Static grip (the tires' friction on this surface), not the speed table, which carries
    // the full-lock limit of high-speed corners.
    let grip = TURN_GRIP * surface * input.spec.tire_mu * input.spec.gravity_ms2;
    let ctx = super::rejoin::Context::new(
        input.track,
        input.position.next_gate,
        input.position.s_m,
        0.5 * input.spec.track_width_m,
        model.a.max(model.b),
        full_lock,
        (&plan.line.offset, plan.line.ds_c),
        input.nearby,
    );
    let turn_speed = |radius: f64| {
        (grip * radius)
            .sqrt()
            .clamp(RECOVER_MIN_MS, RECOVER_TURN_MAX_MS)
    };
    // Too fast to follow a rejoin path: stop first, braking in a straight line with all the
    // grip (much more effective than braking while turning, above all on grass); a path is
    // planned once the car can follow it.
    let comfortable = ctx.map_or(full_lock, |c| c.radius());
    let fast = v > turn_speed(comfortable) + PATH_SPEED_MARGIN_MS;
    let best = match ctx {
        Some(ctx) if !fast => state.recovery.path(&ctx, rejoin_pose(car), input.t_s),
        _ => {
            state.recovery.clear();
            None
        }
    };
    let radius = best.map_or(comfortable, |p| p.radius);
    let v_turn = turn_speed(radius);
    let (delta, v_target, kappa) = if fast {
        let (vxb, vyb) = car.body_velocity();
        // Wheels pointed along the direction of travel, so they roll rather than scrub.
        let slip = atan2(vyb, vxb.abs().max(0.1));
        (slip.clamp(-model.max_steer, model.max_steer), 0.0, 0.0)
    } else if let Some(p) = best {
        // The path's mean curvature over a short window ahead: the turn starts as the window
        // reaches it (covering the steering's lag), and a sliver of arc left by re-solving
        // asks for only a sliver of steering. Re-solving the held path from the car's pose
        // every step is the feedback.
        let window = (v * PATH_WINDOW_S).clamp(PATH_WINDOW_MIN_M, radius);
        let kappa = p.mean_curvature(window);
        let delta = crate::math::atan(model.wb * kappa).clamp(-model.max_steer, model.max_steer);
        // Brake ahead of the next turn of the path to the turning speed.
        let to_turn = if p.first_angle > PATH_STRAIGHT_RAD {
            0.0
        } else if p.last_angle > PATH_STRAIGHT_RAD {
            p.straight
        } else {
            f64::INFINITY
        };
        let v_allowed = (v_turn * v_turn + 2.0 * RECOVER_DECEL * surface * to_turn).sqrt();
        (delta, v_allowed.min(RECOVER_CRUISE_MS), kappa)
    } else {
        (0.0, RECOVER_MIN_MS, 0.0)
    };
    let steer = clamp(delta / model.max_steer, -1.0, 1.0);
    // Moving against the heading (spun): stop first, with all the grip there is.
    let (vxb, _) = car.body_velocity();
    let backwards = vxb < -0.5;
    let accel = if backwards {
        -10.0
    } else {
        2.0 * (v_target - v)
    };
    let a_lat = if backwards || fast {
        0.0
    } else {
        v * v * kappa
    };
    // Too fast for the turn: slowing down comes first, so the brake keeps most of the grip.
    let a_lat_brake = if v > v_target + 1.0 {
        a_lat.abs().min(BRAKE_FIRST_SHARE * plan.limits.a_lat(v))
    } else {
        a_lat
    };
    let (throttle, brake) = pedals(
        input,
        plan,
        caps,
        accel,
        (a_lat, a_lat_brake),
        // No front-scrub term: at full lock, or sliding backwards, the steady-state scrub
        // estimate is meaningless and would cancel the braking a recovery needs.
        0.0,
        RECOVER_LONG_USE,
        state,
    );
    Controls {
        throttle,
        brake,
        steer,
    }
}

fn rejoin_pose(car: &crate::vehicle::CarState) -> super::rejoin::Pose {
    super::rejoin::Pose {
        x: car.x,
        y: car.y,
        heading: car.heading,
    }
}
