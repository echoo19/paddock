//! What one car can do at the limit, from its own [`CarSpec`] (PHYSICS.md sections 2 to 8).
//!
//! The model is quasi-steady: the load transfer lag has settled, the car follows a path of
//! known curvature at speed `V` with lateral acceleration `A`, and the axles carry the lateral
//! force that balances the yaw moment (`m A b / L` front, `m A a / L` rear). On top of that it
//! includes what PHYSICS.md section 8.3 lists as the refinements the plain grip bound leaves
//! out:
//!
//! - per-wheel loads with longitudinal and lateral transfer, the same clamps as the simulator;
//! - load sensitivity, so the inside and outside wheels of an axle have different capacity;
//! - the friction circle per wheel (`Fy <= sqrt(C^2 - X^2)`), with drive and brake split
//!   equally between the two wheels of an axle, so the weaker wheel limits the axle;
//! - the steer angle: the front lateral force is tilted by it (`cos(delta)`), braking on
//!   steered wheels needs more lateral force and driving them less, and the tilted lateral
//!   force scrubs speed (`Fy tan(delta)`) that the drive must replace;
//! - the drive force that holds speed against drag shifts load rearward and uses part of the
//!   driven wheels' grip.
//!
//! All functions are pure and deterministic.

use crate::CarSpec;
use crate::math::{asin, tan};

/// Share of full lock a planned corner may need, slip included: the rest is for the
/// controller's corrections.
const STEER_RESERVE: f64 = 0.85;
/// Fixed-point passes on the steer angle in [`CarModel::can_hold`].
const STEER_ITERATIONS: usize = 3;
/// Share of the rear axle's grip the plan may use (the rest is the yaw stability reserve).
pub(crate) const REAR_STABILITY: f64 = 0.95;
/// Bisection steps for the longitudinal force an axle can add.
const AXLE_BISECTION: usize = 24;
/// Fixed-point passes between the longitudinal force and the load transfer it causes.
const LOAD_ITERATIONS: usize = 4;

/// Whether the car is driving or braking along the path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Drive,
    Brake,
}

/// The longitudinal limit at one speed and lateral acceleration.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LongLimit {
    /// Drive mode: the largest drive force at the wheels (N, the `F_drive` of PHYSICS.md
    /// section 6) the driven wheels can take. Brake mode: the largest brake input (0..1).
    pub effort: f64,
    /// Net body-frame longitudinal contact force at that effort, N (positive forward):
    /// `c1 * effort + c0` in drive mode.
    pub fx_n: f64,
    /// Drive mode: the contact force is `c1 * F + c0` for a drive force `F` up to `effort`.
    pub c1: f64,
    pub c0: f64,
    /// The front wheel angle the model expects, rad.
    pub delta: f64,
    /// Whether the lateral force alone fits within grip.
    pub feasible: bool,
}

/// The car model: derived numbers from the spec, and the limit solvers.
#[derive(Debug, Clone)]
pub(crate) struct CarModel {
    pub m: f64,
    pub g: f64,
    pub wb: f64,
    pub tw: f64,
    pub a: f64,
    pub b: f64,
    pub h: f64,
    pub wd: f64,
    pub roll_f: f64,
    pub k_drag: f64,
    pub q_front: f64,
    pub q_rear: f64,
    pub brake_max: f64,
    pub brake_front: f64,
    pub drive_front: f64,
    pub max_steer: f64,
    pub alpha_peak: f64,
    pub curve_b: f64,
    pub curve_c: f64,
    spec: CarSpec,
}

/// The four wheel loads (FL, FR, RL, RR) of PHYSICS.md section 4 for settled contact forces
/// `fx` (body x) and `fy` (body y, positive to the right), with downforce `down_f`, `down_r`.
pub(crate) fn wheel_loads(m: &CarModel, down_f: f64, down_r: f64, fx: f64, fy: f64) -> [f64; 4] {
    let front0 = m.m * m.g * m.wd + down_f;
    let rear0 = m.m * m.g * (1.0 - m.wd) + down_r;
    let shift = crate::math::clamp(fx * m.h / m.wb, -rear0, front0);
    let front = front0 - shift;
    let rear = rear0 + shift;
    let lateral = fy * m.h / m.tw;
    let (lim_f, lim_r) = (front / 2.0, rear / 2.0);
    let mut lat_f = crate::math::clamp(lateral * m.roll_f, -lim_f, lim_f);
    let mut lat_r = crate::math::clamp(lateral * (1.0 - m.roll_f), -lim_r, lim_r);
    let residual = lateral - lat_f - lat_r;
    if residual != 0.0 {
        let new_r = crate::math::clamp(lat_r + residual, -lim_r, lim_r);
        let residual = residual - (new_r - lat_r);
        lat_r = new_r;
        lat_f = crate::math::clamp(lat_f + residual, -lim_f, lim_f);
    }
    [
        (front / 2.0 + lat_f).max(0.0),
        (front / 2.0 - lat_f).max(0.0),
        (rear / 2.0 + lat_r).max(0.0),
        (rear / 2.0 - lat_r).max(0.0),
    ]
}

/// The largest longitudinal force magnitude each of two wheels (capacities `c1`, `c2`, equal
/// longitudinal force on both) can carry while together still giving lateral force `y`:
/// solves `sqrt(c1^2 - x^2) + sqrt(c2^2 - x^2) = y`. `None` when `y` alone exceeds them.
pub(crate) fn axle_long_room(c1: f64, c2: f64, y: f64) -> Option<f64> {
    let (big, small) = if c1 >= c2 { (c1, c2) } else { (c2, c1) };
    let y = y.abs();
    if y > big + small {
        return None;
    }
    // With the weaker wheel fully used longitudinally, the stronger still gives this much.
    if y <= (big * big - small * small).max(0.0).sqrt() {
        return Some(small.max(0.0));
    }
    let root = (y * y + small * small - big * big) / (2.0 * y);
    Some((small * small - root * root).max(0.0).sqrt())
}

/// Lateral force two wheels with capacities `c1`, `c2` can still give while each carries a
/// longitudinal force of magnitude `x`. Negative when `x` exceeds either capacity.
fn axle_lateral_room(c1: f64, c2: f64, x: f64) -> f64 {
    let x2 = x * x;
    if x2 > c1 * c1 || x2 > c2 * c2 {
        return -1.0;
    }
    (c1 * c1 - x2).sqrt() + (c2 * c2 - x2).sqrt()
}

impl CarModel {
    pub fn new(spec: &CarSpec) -> CarModel {
        let half_rho = 0.5 * spec.air_density_kgm3;
        CarModel {
            m: spec.mass_kg,
            g: spec.gravity_ms2,
            wb: spec.wheelbase_m,
            tw: spec.track_width_m,
            a: spec.cg_to_front_m,
            b: spec.cg_to_rear_m,
            h: spec.cg_height_m,
            wd: spec.weight_front,
            roll_f: spec.roll_front,
            k_drag: half_rho * spec.drag_area_m2,
            q_front: half_rho * spec.lift_area_front_m2,
            q_rear: half_rho * spec.lift_area_rear_m2,
            brake_max: spec.brake_max_force_n,
            brake_front: spec.brake_front,
            drive_front: spec.drive_front,
            max_steer: spec.max_steer_rad,
            alpha_peak: spec.tire_peak_slip_angle_rad,
            curve_b: spec.tire_curve_b,
            curve_c: spec.tire_curve_c,
            spec: spec.clone(),
        }
    }

    pub fn spec(&self) -> &CarSpec {
        &self.spec
    }

    pub fn drag(&self, v: f64) -> f64 {
        self.k_drag * v * v
    }

    /// Friction capacity of a fresh tire at `load`, scaled by `grip`.
    pub fn capacity(&self, load: f64, grip: f64) -> f64 {
        grip * self.spec.tire_mu_at(load, 0.0) * load
    }

    /// Planning capacities of the four wheels at `loads`: the rear axle keeps
    /// [`REAR_STABILITY`] of its grip in reserve, because a car whose rear is at its limit is
    /// unstable in yaw and cannot be held there.
    fn capacities(&self, loads: [f64; 4], grip: f64) -> [f64; 4] {
        let [fl, fr, rl, rr] = loads;
        [
            self.capacity(fl, grip),
            self.capacity(fr, grip),
            REAR_STABILITY * self.capacity(rl, grip),
            REAR_STABILITY * self.capacity(rr, grip),
        ]
    }

    /// Slip angle at which the tire gives `fraction` (0..1) of its available lateral force:
    /// the inverse of `sin(C atan(B alpha))` on its rising side.
    pub fn slip_for(&self, fraction: f64) -> f64 {
        let u = crate::math::clamp(fraction, 0.0, 1.0);
        tan(asin(u) / self.curve_c) / self.curve_b
    }

    /// Settled loads at speed `v` with contact forces `fx` and lateral acceleration `a_lat`.
    fn loads(&self, v: f64, fx: f64, a_lat: f64) -> [f64; 4] {
        let q = v * v;
        wheel_loads(
            self,
            self.q_front * q,
            self.q_rear * q,
            fx,
            self.m * a_lat.abs(),
        )
    }

    /// The largest longitudinal force magnitude per wheel (`x`, up to both capacities) that
    /// leaves enough lateral room for `need(x)`. `None` if even `x = 0` does not fit.
    fn axle_max_x(c1: f64, c2: f64, need: impl Fn(f64) -> f64) -> Option<f64> {
        if axle_lateral_room(c1, c2, 0.0) < need(0.0) {
            return None;
        }
        let hi0 = c1.min(c2);
        if axle_lateral_room(c1, c2, hi0) >= need(hi0) {
            return Some(hi0);
        }
        let (mut lo, mut hi) = (0.0, hi0);
        for _ in 0..AXLE_BISECTION {
            let mid = 0.5 * (lo + hi);
            if axle_lateral_room(c1, c2, mid) >= need(mid) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        Some(lo)
    }

    /// The front wheel angle for a path of lateral acceleration `a_lat` at speed `v` whose
    /// axles use `u_f`, `u_r` of their lateral room: kinematic plus front minus rear slip.
    fn steer_angle(&self, v: f64, a_lat: f64, u_f: f64, u_r: f64) -> f64 {
        self.steer_needed(v, a_lat, u_f, u_r)
            .clamp(0.0, self.max_steer)
    }

    /// [`CarModel::steer_angle`] before clipping to full lock: the kinematic angle
    /// `atan(L kappa)` plus front minus rear slip.
    fn steer_needed(&self, v: f64, a_lat: f64, u_f: f64, u_r: f64) -> f64 {
        let v2 = (v * v).max(1.0);
        let kin = crate::math::atan(self.wb * a_lat.abs() / v2);
        kin + self.slip_for(u_f) - self.slip_for(u_r)
    }

    /// The longitudinal limit at speed `v` and lateral acceleration `a_lat` (sign ignored), with
    /// tire capacities scaled by `grip`.
    pub fn long_limit(&self, v: f64, a_lat: f64, mode: Mode, grip: f64) -> LongLimit {
        let a_lat = a_lat.abs();
        let fy_front = self.m * a_lat * self.b / self.wb;
        let fy_rear = self.m * a_lat * self.a / self.wb;
        let sf = self.drive_front;
        let drag = self.drag(v);
        let mut fx = match mode {
            Mode::Drive => drag,
            Mode::Brake => -self.m * self.g,
        };
        let mut delta = self.steer_angle(v, a_lat, 0.5, 0.5);
        let mut out = LongLimit {
            effort: 0.0,
            fx_n: 0.0,
            c1: 1.0,
            c0: 0.0,
            delta,
            feasible: true,
        };
        for _ in 0..LOAD_ITERATIONS.max(STEER_ITERATIONS) {
            let loads = self.loads(v, fx, a_lat);
            let [cfl, cfr, crl, crr] = self.capacities(loads, grip);
            let (sin_d, cos_d) = (crate::math::sin(delta), crate::math::cos(delta).max(0.2));
            let tan_d = sin_d / cos_d;
            // Lateral force the front tires must give in their own frame for a per-wheel
            // longitudinal force x: braking tilts against the turn, driving with it.
            let sign = match mode {
                Mode::Drive => -1.0,
                Mode::Brake => 1.0,
            };
            let front_need = |x: f64| ((fy_front + sign * 2.0 * x * sin_d) / cos_d).max(0.0);
            let rear_need = |_x: f64| fy_rear;
            let xf = Self::axle_max_x(cfl, cfr, front_need);
            let xr = Self::axle_max_x(crl, crr, rear_need);
            let feasible = xf.is_some() && xr.is_some();
            let (xf_max, xr_max) = (xf.unwrap_or(0.0), xr.unwrap_or(0.0));
            let (x_front, x_rear, effort);
            match mode {
                Mode::Drive => {
                    let mut f = f64::INFINITY;
                    if sf > 0.0 {
                        f = f.min(xf_max / (sf / 2.0));
                    }
                    if sf < 1.0 {
                        f = f.min(xr_max / ((1.0 - sf) / 2.0));
                    }
                    if !feasible {
                        f = 0.0;
                    }
                    effort = f;
                    x_front = sf * f / 2.0;
                    x_rear = (1.0 - sf) * f / 2.0;
                    out.c1 = sf / cos_d + (1.0 - sf);
                    out.c0 = -fy_front * tan_d;
                    fx = out.c1 * f + out.c0;
                }
                Mode::Brake => {
                    let bf = self.brake_max * self.brake_front / 2.0;
                    let br = self.brake_max * (1.0 - self.brake_front) / 2.0;
                    let mut beta: f64 = 1.0;
                    if bf > 0.0 {
                        beta = beta.min(xf_max / bf);
                    }
                    if br > 0.0 {
                        beta = beta.min(xr_max / br);
                    }
                    if !feasible {
                        beta = 0.0;
                    }
                    effort = beta;
                    x_front = beta * bf;
                    x_rear = beta * br;
                    fx = -2.0 * x_front / cos_d - fy_front * tan_d - 2.0 * x_rear;
                }
            }
            // Steer angle from how much of each axle's lateral room the path uses.
            let room_f = axle_lateral_room(cfl, cfr, x_front);
            let room_r = axle_lateral_room(crl, crr, x_rear);
            let u_f = if room_f > 0.0 {
                front_need(x_front) / room_f
            } else {
                1.0
            };
            let u_r = if room_r > 0.0 { fy_rear / room_r } else { 1.0 };
            delta = self.steer_angle(v, a_lat, u_f, u_r);
            out.effort = effort;
            out.fx_n = fx;
            out.delta = delta;
            out.feasible = feasible;
        }
        out
    }

    /// Whether the car can hold speed `v` on a path with lateral acceleration `a_lat`: the
    /// drive force that balances drag and front scrub fits on the driven wheels with the
    /// lateral force each axle must carry.
    pub fn can_hold(&self, v: f64, a_lat: f64, grip: f64) -> bool {
        let a_lat = a_lat.abs();
        let fy_front = self.m * a_lat * self.b / self.wb;
        let fy_rear = self.m * a_lat * self.a / self.wb;
        let sf = self.drive_front;
        let drag = self.drag(v);
        let loads = self.loads(v, drag, a_lat);
        let [cfl, cfr, crl, crr] = self.capacities(loads, grip);
        // Lateral room with no longitudinal force first: the steer estimate needs it.
        let room_f0 = axle_lateral_room(cfl, cfr, 0.0);
        let room_r0 = axle_lateral_room(crl, crr, 0.0);
        if room_f0 <= 0.0 || room_r0 <= 0.0 {
            return a_lat == 0.0;
        }
        // The path must be drivable at all: the unclipped steer it needs within full lock. For
        // this check the rear slip gets no credit (it varies with the car's balance and the
        // inside and outside fronts differ at large lock), so a bend near full lock is taken
        // slowly enough to keep some turning authority in hand.
        let v2 = (v * v).max(1.0);
        let worst = crate::math::atan(self.wb * a_lat / v2) + self.slip_for(fy_front / room_f0);
        if worst > STEER_RESERVE * self.max_steer {
            return false;
        }
        let mut delta = self.steer_angle(v, a_lat, fy_front / room_f0, fy_rear / room_r0);
        for _ in 0..STEER_ITERATIONS {
            let (sin_d, cos_d) = (crate::math::sin(delta), crate::math::cos(delta).max(0.2));
            let tan_d = sin_d / cos_d;
            let c1 = sf / cos_d + (1.0 - sf);
            let force = ((drag + fy_front * tan_d) / c1).max(0.0);
            let xf = sf * force / 2.0;
            let xr = (1.0 - sf) * force / 2.0;
            let need_f = ((fy_front - 2.0 * xf * sin_d) / cos_d).max(0.0);
            let room_f = axle_lateral_room(cfl, cfr, xf);
            let room_r = axle_lateral_room(crl, crr, xr);
            if room_f < need_f || room_r < fy_rear {
                return false;
            }
            delta = self.steer_angle(v, a_lat, need_f / room_f, fy_rear / room_r);
        }
        true
    }

    /// The largest lateral acceleration the car can hold at speed `v` (bisection on
    /// [`CarModel::can_hold`]).
    pub fn max_lateral(&self, v: f64, grip: f64) -> f64 {
        let q = v * v;
        let total = self.m * self.g + (self.q_front + self.q_rear) * q;
        let mut hi = 2.0 * grip * self.spec.tire_mu * total / self.m + 1.0;
        let mut lo = 0.0;
        if self.can_hold(v, hi, grip) {
            return hi;
        }
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if self.can_hold(v, mid, grip) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    }
}
