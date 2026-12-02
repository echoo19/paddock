//! The per-step controller: line and speed tracking, per-wheel grip limits, yaw damping, and
//! recovery. Everything heavy is precomputed in [`super::Plan`].

use super::line::Line;
use super::model::{CarModel, axle_long_room};
use super::{DriverInput, Plan};
use crate::math::{atan2, clamp, cos, sin, tan, wrap_angle};
use crate::replay::GateSide;
use crate::vehicle::Controls;

/// Lateral loop preview: time, s, and shortest distance, m.
const PREVIEW_S: f64 = 0.55;
const PREVIEW_MIN_M: f64 = 7.0;
/// Lateral integral time, s, and most error it may hold, m.
const LATERAL_INTEGRAL_S: f64 = 1.5;
const LATERAL_INTEGRAL_MAX: f64 = 0.5;
/// The integral accumulates only errors under this (m) above this speed (m/s).
const LATERAL_INTEGRAL_BAND_M: f64 = 0.75;
const LATERAL_INTEGRAL_MIN_MS: f64 = 10.0;
const ZETA: f64 = 0.9;
/// Reference curvature averaging window ahead, s.
const CURVATURE_LEAD_S: f64 = 0.12;
/// Steering may ask this much more lateral acceleration than the plan's limit.
const LATERAL_HEADROOM: f64 = 1.04;
/// Running wide, the speed target allows this much more lateral acceleration than the plan.
const TURN_HEADROOM: f64 = 1.15;
/// m/s.
const MIN_TARGET_MS: f64 = 3.0;
/// Below this the running-wide limit uses the curvature search, m/s.
const TURN_TABLE_MIN_MS: f64 = 5.0;
/// Countersteer from this share of the rear's peak slip angle, rad of steer per rad beyond.
const SLIDE_ONSET: f64 = 0.8;
const COUNTERSTEER_GAIN: f64 = 2.0;
/// The brake backs off past this multiple of the rear's peak slip angle.
const BRAKE_SLIDE: f64 = 1.25;
/// Front slip angle limit, in peak slip angles.
const FRONT_SLIP_LIMIT: f64 = 1.1;
/// A limiter cut above this (rad) is understeer: the speed target drops to this share of the
/// current speed.
const UNDERSTEER_CUT_RAD: f64 = 0.02;
const UNDERSTEER_SLOW: f64 = 0.95;
/// Slip limiter off below this, m/s: slip angles mean nothing at a crawl.
const LOW_SPEED_MS: f64 = 3.0;
/// Dimensionless, scaled by wheelbase over speed.
const YAW_GAIN: f64 = 4.0;
/// Speed loop preview, s, at least this many m.
const SPEED_LEAD_S: f64 = 0.25;
const SPEED_LEAD_MIN_M: f64 = 2.0;
/// Share of each wheel's remaining friction drive and brake may use.
pub(super) const LONG_USE: f64 = 0.97;
/// Drive and brake trims: factor per step on spin, lock, or a sliding driven axle; floor;
/// recovery per step.
const TRIM_DECAY: f64 = 0.95;
const TRIM_FLOOR: f64 = 0.4;
const TRIM_RECOVER: f64 = 0.02;
/// Braking counts as straight (the front may pass first lock) below this share of the lateral
/// limit, fading out toward it.
const STRAIGHT_BRAKE_SHARE: f64 = 0.1;
/// Floor on the brake input when lateral load leaves no room, so an over-fast car still
/// slows.
const MIN_BRAKE_ROOM: f64 = 0.15;

/// Enter recovery this far off the line's heading, rad.
const RECOVER_HEADING_RAD: f64 = 1.0;
/// Leave it within this, rad.
const REJOIN_HEADING_RAD: f64 = 0.3;
/// Rejoin turns use this share of the tires' grip (less on grass).
const TURN_GRIP: f64 = 0.85;
/// m/s, and planned deceleration before a turn per unit grip, m/s^2.
const RECOVER_MIN_MS: f64 = 4.0;
const RECOVER_TURN_MAX_MS: f64 = 12.0;
const RECOVER_CRUISE_MS: f64 = 20.0;
const RECOVER_DECEL: f64 = 6.0;
/// Faster than the turning speed by this, recovery slows before following a path, m/s.
const PATH_SPEED_MARGIN_MS: f64 = 4.0;
/// Below this first-arc angle the path is driven as straight (rad), with this heading gain.
const PATH_STRAIGHT_RAD: f64 = 0.03;
/// Window for the path's mean curvature, s, between [`PATH_WINDOW_MIN_M`] and the turning
/// radius.
const PATH_WINDOW_S: f64 = 0.4;
const PATH_WINDOW_MIN_M: f64 = 1.5;
/// Braking for a rejoin turn may use the grip this share of the lateral limit leaves.
const BRAKE_FIRST_SHARE: f64 = 0.5;
/// Recovery drive and brake grip share, so a car on grass does not spin in place.
const RECOVER_LONG_USE: f64 = 0.9;
/// Slower than this for [`STUCK_S`] after the start is stuck, m/s.
const STUCK_MS: f64 = 1.0;
const STUCK_S: f64 = 2.0;
/// Held back by traffic this long, a slow car may still count as stuck, s.
const HELD_STUCK_S: f64 = 8.0;
/// When traffic asks this much more deceleration than the plan (m/s^2), braking keeps room
/// for only this share of the line's lateral acceleration.
const TRAFFIC_BRAKE_MS2: f64 = 3.0;
const TRAFFIC_BRAKE_LAT_SHARE: f64 = 0.5;
/// An attacking car uses the braking envelope where the line is straighter than this, m.
const ATTACK_RADIUS_M: f64 = 150.0;
/// Floor speed for the lane's rate and acceleration, m/s.
const LANE_MIN_MS: f64 = 3.0;
/// Off the road, wait for a car this many seconds behind, for at most this long, s.
const REJOIN_WAIT_WINDOW_S: f64 = 2.5;
const REJOIN_WAIT_MAX_S: f64 = 6.0;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Race,
    /// Back to the road and forwards through the next gate.
    Rejoin,
}

#[derive(Debug, Clone)]
pub(crate) struct State {
    pub mode: Mode,
    /// s.
    slow_s: f64,
    /// Trims on top of the model-based traction and brake limits, 0..1.
    tc_trim: f64,
    abs_trim: f64,
    /// m s.
    lateral_integral: f64,
    /// Recovery lasts at least until the recorder has moved past this gate.
    rejoin_gate: usize,
    recovery: super::rejoin::Recovery,
    racecraft: super::traffic::Racecraft,
    /// Time held back by traffic without a break, and time spent waiting to rejoin, s.
    held_s: f64,
    waited_s: f64,
    pub lab: Option<super::LabLane>,
    /// Share of the worn profile's grip loss already lost, 0-1.
    pub worn_share: f64,
    /// Diagnostics, see [`super::Driver::debug`].
    pub debug: [f64; 4],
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
            racecraft: super::traffic::Racecraft::default(),
            held_s: 0.0,
            waited_s: 0.0,
            lab: None,
            worn_share: 0.0,
            debug: [0.0; 4],
            debug_steer: [0.0; 4],
        }
    }
}

impl State {
    pub(crate) fn racecraft_debug(&self) -> (f64, f64, bool, f64) {
        self.racecraft.debug()
    }

    pub(crate) fn manoeuvre(&self) -> (bool, bool) {
        self.racecraft.manoeuvre()
    }

    pub(crate) fn racecraft_gap(&self) -> f64 {
        self.racecraft.gap
    }

    pub(crate) fn set_courtesy(&mut self, rule: Option<super::traffic::Courtesy>) {
        self.racecraft.courtesy = rule;
    }

    pub(crate) fn courtesy_debug(&self) -> (u32, u32, Option<usize>) {
        self.racecraft.courtesy_debug()
    }

    pub(crate) fn courtesy_close(&self, key: usize) -> (f64, bool, f64, bool) {
        self.racecraft.courtesy_close(key)
    }

    pub(crate) fn courtesy_probe(&self) -> [f64; 4] {
        self.racecraft.yield_probe
    }

    pub(crate) fn courtesy_diag(&self) -> [u32; 3] {
        self.racecraft.yield_diag
    }
}

pub(super) struct LinePoint {
    pub offset: f64,
    pub heading: f64,
}

pub(super) fn line_at(line: &Line, s: f64) -> LinePoint {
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

pub(super) fn sample_at(values: &[f64], ds: f64, s: f64) -> f64 {
    let n = values.len().max(1);
    let f = (s / ds).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    get(values, i) + (get(values, j) - get(values, i)) * u
}

/// Static estimates before the first step.
fn capacities(input: &DriverInput<'_>, model: &CarModel) -> [f64; 4] {
    let caps = input.last.wheels.map(|w| w.capacity_n);
    if caps.iter().any(|c| *c > 0.0) {
        return caps;
    }
    let front = model.m * model.g * model.wd / 2.0;
    let rear = model.m * model.g * (1.0 - model.wd) / 2.0;
    [front, front, rear, rear].map(|z| model.capacity(z, 1.0))
}

/// Kinematic angle plus front slip minus rear slip at the current loads. Slip comes from the
/// tire curve's initial slope (`u / (B C)`), not its inverse: near the peak the inverse turns a
/// small load error into a large steering error. The yaw and path loops correct the rest.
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

/// Keeps the front tires near their peak slip angle; past it more lock only washes wide. The
/// front patch moves at `atan((v_y + a r) / v_x)` to the car's axis; the wheel angle stays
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

/// Countersteer, rad, for a rear axle past [`SLIDE_ONSET`] of its peak slip angle.
fn countersteer(model: &CarModel, input: &DriverInput<'_>) -> f64 {
    let w = &input.last.wheels;
    let rear = 0.5
        * (w.get(2).map_or(0.0, |w| w.slip_angle_rad) + w.get(3).map_or(0.0, |w| w.slip_angle_rad));
    let onset = SLIDE_ONSET * model.alpha_peak;
    if rear.abs() > onset {
        COUNTERSTEER_GAIN * (rear - onset * rear.signum()) * slip_trust(input)
    } else {
        0.0
    }
}

/// Trust in slip-angle feedback, 0..1. At a crawl slip angles swing across their range every
/// step and the steer would alternate sign. Off below [`LOW_SPEED_MS`], full from
/// [`TRUST_FULL_MS`].
fn slip_trust(input: &DriverInput<'_>) -> f64 {
    let (vx, _) = input.car.body_velocity();
    ((vx - LOW_SPEED_MS) / (TRUST_FULL_MS - LOW_SPEED_MS)).clamp(0.0, 1.0)
}

/// m/s.
const TRUST_FULL_MS: f64 = 12.0;

/// The simulator's brake-force law, N: the demand up to `cap`, then falling toward sliding
/// friction across the slide onset band.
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

/// The brake input up to `p_max` whose force along the car's axis comes closest to `wanted`
/// from below: the inverse of the simulator's piecewise-linear law at the measured capacities.
/// The input that gives the most if none reaches it.
pub(super) fn invert_brake(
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
    // Breakpoints: each wheel's first lock and full slide.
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

/// Throttle and brake for `accel` (m/s^2) along the path, within each wheel's remaining grip.
/// Drive leaves room for `a_lat_drive` (the steering's ask); braking only for `a_lat_brake`
/// (the line's), so an over-fast car slows and runs a little wide. The front's room uses the
/// steer angle `delta`, as the plan does.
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
    let v = input.car.speed_ms();
    let (sin_d, cos_d) = (sin(delta.abs()), cos(delta).max(0.3));
    let (y_front, _) = model.axle_lateral(v, a_lat_drive);
    let scrub = y_front * sin_d / cos_d;
    // The velocity points `slip` off the axis, so the lateral force has a component along it.
    let (vxb, vyb) = input.car.body_velocity();
    let slip = if vxb > LOW_SPEED_MS {
        atan2(vyb, vxb)
    } else {
        0.0
    };
    let (sb, cb) = (sin(slip), cos(slip));
    let lateral_force = model.m * input.last.ay_body_ms2;
    let need = (model.m * accel + model.drag(v)) * cb - lateral_force * sb + scrub;
    let [cfl, cfr, crl, crr] = caps;

    // Back off after a spin, lock, or a driven axle past its peak slip angle; recover slowly.
    let last = input.last;
    let axle_slip = |k: usize| {
        let w = &last.wheels;
        let a = w.get(k).map_or(0.0, |w| w.slip_angle_rad.abs());
        let b = w.get(k + 1).map_or(0.0, |w| w.slip_angle_rad.abs());
        0.5 * (a + b)
    };
    let sliding = (model.drive_front > 0.0 && axle_slip(0) > model.alpha_peak)
        || (model.drive_front < 1.0 && axle_slip(2) > model.alpha_peak);
    if last.wheelspin || sliding {
        state.tc_trim = (state.tc_trim * TRIM_DECAY).max(TRIM_FLOOR);
    } else {
        state.tc_trim = (state.tc_trim + TRIM_RECOVER).min(1.0);
    }
    // Where the plan found that braking past the front's first lock stops harder, a front lock is
    // intended and only a rear one backs off.
    let a_max = plan.limits.a_lat(v).max(1e-6);
    // Straight only if the line does not turn and the steering is not correcting.
    let line_straight = (1.0 - a_lat_brake.abs() / (STRAIGHT_BRAKE_SHARE * a_max)).max(0.0);
    let front_grip: f64 = caps.iter().take(2).sum::<f64>().max(1.0);
    let front_lateral: f64 = last
        .wheels
        .iter()
        .take(2)
        .map(|w| w.fy_n)
        .sum::<f64>()
        .abs();
    let steer_straight = (1.0 - front_lateral / (STRAIGHT_BRAKE_SHARE * front_grip)).max(0.0);
    let straightness = line_straight.min(steer_straight);
    let rear_locked = last.wheels.get(2).is_some_and(|w| w.locked)
        || last.wheels.get(3).is_some_and(|w| w.locked);
    let unwanted_lock = if straightness > 0.0 {
        rear_locked
    } else {
        last.lockup
    };
    // At the limit the rear sits at its peak slip angle; only well past it is it sliding.
    let rear_sliding = axle_slip(2) > BRAKE_SLIDE * model.alpha_peak;
    if unwanted_lock || rear_sliding {
        state.abs_trim = (state.abs_trim * TRIM_DECAY).max(TRIM_FLOOR);
    } else {
        state.abs_trim = (state.abs_trim + TRIM_RECOVER).min(1.0);
    }

    if need >= 0.0 {
        let (y_front, y_rear) = model.axle_lateral(v, a_lat_drive);
        let sf = model.drive_front;
        let front_need = |x: f64| ((y_front - 2.0 * x * sin_d) / cos_d).max(0.0);
        let front_room = CarModel::axle_x_interval(cfl, cfr, front_need).map_or(0.0, |i| i.1);
        let rear_room = axle_long_room(crl, crr, y_rear).unwrap_or(0.0);
        let mut f_max = f64::INFINITY;
        if sf > 0.0 {
            f_max = f_max.min(use_frac * front_room / (sf / 2.0));
        }
        if sf < 1.0 {
            f_max = f_max.min(use_frac * rear_room / ((1.0 - sf) / 2.0));
        }
        let c1 = sf / cos_d + (1.0 - sf);
        let gear = input.car.gear;
        let road = vxb.abs();
        let full = spec.full_throttle_force_n(gear, road);
        let wanted = need / c1;
        let force = wanted.min(f_max * state.tc_trim);
        state.debug = [accel, a_lat_drive, 0.0, f_max];
        let throttle = if full > 1.0 { force / full } else { 1.0 };
        (clamp(throttle, 0.0, 1.0), 0.0)
    } else {
        let wanted = -need;
        let (y_front, y_rear) = model.axle_lateral(v, a_lat_brake);
        let front_need = |x: f64| ((y_front + 2.0 * x * sin_d) / cos_d).max(0.0);
        let front_room =
            use_frac * CarModel::axle_x_interval(cfl, cfr, front_need).map_or(0.0, |i| i.1);
        let rear_room = use_frac * axle_long_room(crl, crr, y_rear).unwrap_or(0.0);
        let bf = model.brake_max * model.brake_front / 2.0;
        let br = model.brake_max * (1.0 - model.brake_front) / 2.0;
        let mut beta_max: f64 = 1.0;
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
                beta_max = beta_max.min(room.max(floor) / share);
            }
        }
        if straightness > 0.0 {
            // The plan's straight-line pedal, blended out as the line starts to turn.
            let (_, planned, _) = plan.limits.brake(v, 0.0);
            beta_max = beta_max.max(beta_max + (planned - beta_max) * straightness);
        }
        // Past first lock the force falls toward sliding friction, so the input is not simply force
        // over maximum force.
        let slips = last.wheels.map(|w| w.slip_angle_rad);
        let p_max = (beta_max * state.abs_trim).clamp(0.0, 1.0);
        let beta = invert_brake(spec, caps, slips, delta, wanted, p_max);
        state.debug = [accel, a_lat_brake, beta_max, 0.0];
        (0.0, clamp(beta, 0.0, 1.0))
    }
}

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

    // A car queued behind traffic is not stuck until [`HELD_STUCK_S`].
    if state.racecraft.held {
        state.held_s += crate::DT;
    } else {
        state.held_s = 0.0;
    }
    let held = state.racecraft.held && state.held_s < HELD_STUCK_S;
    if v < STUCK_MS && input.t_s > 1.0 && !held {
        state.slow_s += crate::DT;
    } else {
        state.slow_s = 0.0;
    }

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
            // Not before the recorder has moved past the gate that was next when the car got
            // lost: the road it is back on may be another part of the track, or beside the gate.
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
        state.racecraft.reset();
    } else {
        state.recovery.clear();
        state.waited_s = 0.0;
    }
    state.worn_share = worn_share(plan, input);
    let caps = capacities(input, model);
    match state.mode {
        Mode::Race => {
            let adjust = state.racecraft.update(plan, input, state.lab.as_ref());
            race(plan, state, input, caps, lateral, course_err, v, adjust)
        }
        Mode::Rejoin => rejoin(plan, state, input, caps, v),
    }
}

/// s, see [`super::Driver::planned_lap_s`].
pub(crate) fn pace_now(plan: &Plan, input: &DriverInput<'_>) -> f64 {
    plan.lap_s + (plan.lap_worn_s - plan.lap_s) * worn_share(plan, input)
}

/// 0-1, of `Plan::worn_loss`.
pub(super) fn worn_share(plan: &Plan, input: &DriverInput<'_>) -> f64 {
    let grip_loss = input.spec.tire_grip_loss_at_full_wear * input.car.mean_wear();
    if plan.worn_loss > 0.0 {
        (grip_loss / plan.worn_loss).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Racing on the line, or on the lane and speed limits racecraft sets. With `adjust` `None`
/// this is exactly the time-trial controller.
#[allow(clippy::too_many_arguments)]
fn race(
    plan: &Plan,
    state: &mut State,
    input: &DriverInput<'_>,
    caps: [f64; 4],
    lateral: f64,
    course_err: f64,
    v: f64,
    adjust: Option<super::traffic::Adjust>,
) -> Controls {
    let model = &plan.model;
    let line = &plan.line;
    let ds = line.ds_c;
    let s = input.position.s_m;

    // Second-order convergence onto the line over the preview distance.
    let preview = (v * PREVIEW_S).max(PREVIEW_MIN_M);
    let lead = (v * CURVATURE_LEAD_S).max(ds);
    let mut kappa_ref =
        0.5 * (sample_at(&line.curvature, ds, s) + sample_at(&line.curvature, ds, s + lead));
    // A lane: the line shifted across the road, heading turned by the lane's rate, curvature
    // plus the lane's acceleration.
    let (lateral, course_err) = match adjust {
        Some(a) => {
            let vv = v.max(LANE_MIN_MS);
            kappa_ref = kappa_ref / (1.0 - kappa_ref * a.shift).max(0.5) + a.shift_a / (vv * vv);
            (
                lateral - a.shift,
                wrap_angle(course_err - atan2(a.shift_v, vv)),
            )
        }
        None => (lateral, course_err),
    };
    // The integral removes the steady offset a feedforward error leaves in a long corner. Large
    // errors (launch, rejoin) are the proportional loop's job and would wind it up.
    if lateral.abs() < LATERAL_INTEGRAL_BAND_M && v > LATERAL_INTEGRAL_MIN_MS {
        let cap = LATERAL_INTEGRAL_MAX * LATERAL_INTEGRAL_S;
        state.lateral_integral = (state.lateral_integral + lateral * crate::DT).clamp(-cap, cap);
    }
    let kappa_want = kappa_ref
        - (lateral + state.lateral_integral / LATERAL_INTEGRAL_S) / (preview * preview)
        - 2.0 * ZETA * course_err / preview;
    // Cap at the lateral acceleration the car can hold: beyond it the tires only slide and the
    // yaw reference would fight a needed countersteer. The speed loop handles excess speed.
    let kappa_cap = LATERAL_HEADROOM * plan.limits.a_lat(v) / (v * v).max(1.0);
    let kappa_cmd = kappa_want.clamp(-kappa_cap, kappa_cap);
    let mut delta = steer_for(model, caps, v, kappa_cmd);
    let yaw_target = v * kappa_cmd;
    // At a crawl this loop's gain per step would exceed one (yaw rate about `v delta / L`), so it
    // fades in with speed like the slip feedback.
    let yaw_fb =
        YAW_GAIN * model.wb / v.max(5.0) * (yaw_target - input.car.yaw_rate) * slip_trust(input);
    state.debug_steer = [kappa_want, kappa_cmd, delta, yaw_fb];
    delta += yaw_fb;
    // Countersteer a sliding rear so the front stops adding rotation the rear cannot hold.
    delta += countersteer(model, input);
    let wanted = delta;
    let delta = limit_front_slip(model, input, delta);
    // Understeer: lifting is the only cure, so the speed target drops below the current speed.
    let understeer = (wanted - delta).abs() > UNDERSTEER_CUT_RAD && wanted.abs() > delta.abs();
    let steer = clamp(delta / model.max_steer, -1.0, 1.0);

    // Interpolated between the fresh and worn profiles by grip lost.
    let worn_share = state.worn_share;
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
    // Running wide: no faster than the car can take the wanted curvature. Near a standstill
    // lateral acceleration says nothing, so the curvature search answers there.
    let v_turn = if v > TURN_TABLE_MIN_MS {
        (TURN_HEADROOM * plan.limits.a_lat(v) / kappa_want.abs().max(1e-6)).sqrt()
    } else {
        plan.limits.corner_speed(kappa_want / TURN_HEADROOM)
    };
    let (speed, speed_worn, envelope, envelope_worn) = match &state.lab {
        Some(l) => (
            l.speed.as_slice(),
            l.speed_worn.as_slice(),
            l.envelope.as_slice(),
            l.envelope_worn.as_slice(),
        ),
        None => (
            plan.speed.as_slice(),
            plan.speed_worn.as_slice(),
            plan.envelope.as_slice(),
            plan.envelope_worn.as_slice(),
        ),
    };
    let fresh = sample_at(speed, ds, s + reach);
    let worn = sample_at(speed_worn, ds, s + reach);
    let mut planned = (fresh + (worn - fresh) * worn_share).max(MIN_TARGET_MS);
    // Attacking on a straight: up to the braking envelope, since a tow gives more drive than the
    // clean-air plan.
    if let Some(a) = adjust
        && a.attack
    {
        let straight = |x: f64| sample_at(&line.curvature, ds, x).abs() < 1.0 / ATTACK_RADIUS_M;
        if straight(s) && straight(s + reach) {
            let fresh = sample_at(envelope, ds, s + reach);
            let worn = sample_at(envelope_worn, ds, s + reach);
            planned = planned.max(fresh + (worn - fresh) * worn_share);
        }
    }
    let mut v_target = (planned * scale).min(v_turn);
    if understeer {
        v_target = v_target.min(UNDERSTEER_SLOW * v);
    }
    let mut accel = (v_target * v_target - v * v) / (2.0 * reach);
    let accel_plan = accel;
    if let Some(a) = adjust {
        let capped = v_target.min(a.v_cap);
        accel = accel
            .min((capped * capped - v * v) / (2.0 * reach))
            .min(a.accel_cap);
    }
    if plan.coast_s > 0.0 && accel > 0.0 && sample_at(&plan.brake_dist, ds, s) < v * plan.coast_s {
        accel = accel.min(0.0);
    }
    // Brake room for the lateral acceleration the plan needs here, at the planned speed.
    let v_plan = sample_at(&plan.speed, ds, s).min(v);
    let a_lat_line = v_plan * v_plan * sample_at(&line.curvature, ds, s);
    // Slowing for traffic comes first: the car may run a little wide rather than into the car
    // ahead.
    let traffic_brake = adjust.is_some() && accel < accel_plan - TRAFFIC_BRAKE_MS2 && accel < 0.0;
    let a_lat_brake = if traffic_brake {
        a_lat_line * TRAFFIC_BRAKE_LAT_SHARE
    } else {
        a_lat_line
    };
    let (throttle, brake) = pedals(
        input,
        plan,
        caps,
        accel,
        (
            a_lat_line.abs().max(input.last.ay_body_ms2.abs()),
            a_lat_brake,
        ),
        steer * model.max_steer,
        plan.long_use,
        state,
    );
    Controls {
        throttle,
        brake,
        steer,
    }
}

/// Recovery: follow a bounded-curvature path forwards through the next gate, inside track limits
/// where possible ([`super::rejoin::Recovery`]), at the speed the grip allows on each radius.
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
    // Static grip: the speed table carries the full-lock limit of high-speed corners.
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
    // Too fast for a path: stop in a straight line first, far more effective than braking while
    // turning, above all on grass.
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
        let slip = atan2(vyb, vxb.abs().max(0.1));
        (slip.clamp(-model.max_steer, model.max_steer), 0.0, 0.0)
    } else if let Some(p) = best {
        // Mean curvature over a short window ahead covers the steering's lag. Re-solving the held
        // path from the car's pose each step is the feedback.
        let window = (v * PATH_WINDOW_S).clamp(PATH_WINDOW_MIN_M, radius);
        let kappa = p.mean_curvature(window);
        let delta = crate::math::atan(model.wb * kappa).clamp(-model.max_steer, model.max_steer);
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
    // Off the road with a car coming up behind: never rejoin across the track in front of it.
    let v_target = if off
        && state.waited_s < REJOIN_WAIT_MAX_S
        && super::traffic::rejoin_wait(input, REJOIN_WAIT_WINDOW_S)
    {
        state.waited_s += crate::DT;
        0.0
    } else {
        v_target
    };
    let v_target = v_target.min(super::traffic::rejoin_cap(plan, input));
    // Spun: stop first, with all the grip there is.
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
        // No front-scrub term: at full lock or sliding backwards the steady-state estimate is
        // meaningless and would cancel the braking.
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
