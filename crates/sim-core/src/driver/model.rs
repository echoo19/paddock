//! What one car can do at the limit, from its own [`CarSpec`] (PHYSICS.md sections 2 to 8).
//! Quasi-steady, with the refinements PHYSICS.md section 8.3 lists: per-wheel loads, load
//! sensitivity, a friction circle per wheel, steer angle tilt and scrub, and drive load transfer.

use crate::CarSpec;
use crate::math::{asin, tan};

/// Share of full lock a planned corner may use; the rest is for corrections.
const STEER_RESERVE: f64 = 0.85;
const STEER_ITERATIONS: usize = 3;
/// Yaw-control reserve: each axle keeps lateral room for half the moment that corrects this
/// share of the yaw rate within this time.
const YAW_ERROR_SHARE: f64 = 0.1;
const YAW_RESPONSE_S: f64 = 0.25;
/// Yaw stability: `m V^2 (a C_f - b C_r) <= YAW_AUTHORITY C_f C_r L^2`, tangent stiffnesses.
/// At 4 rear-heavy cars rotated past their line under trail braking.
const YAW_AUTHORITY: f64 = 2.0;
const AXLE_BISECTION: usize = 24;
/// Largest force that applies at its own loads: step up to `LOAD_SPAN` times the no-transfer
/// limit plus `LOAD_SPAN_N`, then bisect.
const LOAD_STEPS: usize = 6;
const LOAD_BISECTION: usize = 9;
const LOAD_SPAN: f64 = 1.5;
const LOAD_SPAN_N: f64 = 500.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Drive,
    Brake,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct LongLimit {
    /// Drive: largest drive force at the wheels, N (`F_drive`, PHYSICS.md section 6).
    /// Brake: largest brake input, 0..1.
    pub effort: f64,
    /// Net body-frame longitudinal contact force at that effort, N, forward positive.
    pub fx_n: f64,
    /// Drive mode: contact force is `c1 * F + c0` for drive force `F` up to `effort`.
    pub c1: f64,
    pub c0: f64,
    /// Front wheel angle, rad.
    pub delta: f64,
    /// Body sideslip, rad, positive into the turn.
    pub beta: f64,
    /// Whether the lateral force alone fits within grip.
    pub feasible: bool,
}

#[derive(Debug, Clone, Copy)]
struct AtLoads {
    caps: [f64; 4],
    /// Largest effort the friction circles allow, yaw stability not checked.
    effort_max: f64,
    fx_max: f64,
    feasible: bool,
    /// Drive: contact force `c1 F + c0`. Brake in a bend: `-c1 b + c0`.
    c1: f64,
    c0: f64,
    fy_front: f64,
    fy_rear: f64,
    sin_d: f64,
    cos_d: f64,
}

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
    /// Yaw inertia, kg m^2.
    pub yaw_inertia: f64,
    /// Tire curve sliding ratio and onset band (PHYSICS.md section 5).
    pub sliding: f64,
    pub onset_band: f64,
    spec: CarSpec,
}

/// Wheel loads (FL, FR, RL, RR) of PHYSICS.md section 4 for settled body-frame forces `fx`, `fy`.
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

/// Largest equal longitudinal force two wheels can carry while still giving lateral force `y`:
/// solves `sqrt(c1^2 - x^2) + sqrt(c2^2 - x^2) = y`.
pub(crate) fn axle_long_room(c1: f64, c2: f64, y: f64) -> Option<f64> {
    let (big, small) = if c1 >= c2 { (c1, c2) } else { (c2, c1) };
    let y = y.abs();
    if y > big + small {
        return None;
    }
    if y <= (big * big - small * small).max(0.0).sqrt() {
        return Some(small.max(0.0));
    }
    let root = (y * y + small * small - big * big) / (2.0 * y);
    Some((small * small - root * root).max(0.0).sqrt())
}

/// Zero lateral demand uses no room, even when the longitudinal force used all of it.
fn use_of(need: f64, room: f64) -> f64 {
    if need <= 0.0 {
        0.0
    } else if room > 0.0 {
        need / room
    } else {
        1.0
    }
}

/// Negative when `x` exceeds either capacity.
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
            yaw_inertia: spec.yaw_inertia_kgm2,
            sliding: spec.tire_sliding_ratio,
            onset_band: spec.tire_slide_onset_band,
            spec: spec.clone(),
        }
    }

    pub fn spec(&self) -> &CarSpec {
        &self.spec
    }

    pub fn drag(&self, v: f64) -> f64 {
        self.k_drag * v * v
    }

    pub fn capacity(&self, load: f64, grip: f64) -> f64 {
        grip * self.spec.tire_mu_at(load, 0.0) * load
    }

    fn capacities(&self, loads: [f64; 4], grip: f64) -> [f64; 4] {
        loads.map(|z| self.capacity(z, grip))
    }

    /// Steady yaw-balanced split plus each axle's share of the yaw-control reserve.
    pub fn axle_lateral(&self, v: f64, a_lat: f64) -> (f64, f64) {
        let a_lat = a_lat.abs();
        let r = a_lat / v.max(1.0);
        let moment = self.yaw_inertia * YAW_ERROR_SHARE * r / YAW_RESPONSE_S;
        (
            self.m * a_lat * self.b / self.wb + 0.5 * moment / self.a.max(0.1),
            self.m * a_lat * self.a / self.wb + 0.5 * moment / self.b.max(0.1),
        )
    }

    /// Rad, positive into the turn: `b |kappa|` less the rear slip angle.
    pub fn sideslip(&self, v: f64, a_lat: f64, u_rear: f64) -> f64 {
        let kappa = a_lat.abs() / (v * v).max(1.0);
        self.b * kappa - self.slip_for(u_rear)
    }

    fn curve_slope(&self, alpha: f64) -> f64 {
        let x = self.curve_b * alpha;
        self.curve_c * self.curve_b * crate::math::cos(self.curve_c * crate::math::atan(x))
            / (1.0 + x * x)
    }

    /// Bicycle model with tangent cornering stiffnesses. A rear at its peak has no stiffness left,
    /// so an oversteer-limited car cannot be planned at its rear's limit.
    pub fn yaw_stable(&self, v: f64, room_f: f64, u_f: f64, room_r: f64, u_r: f64) -> bool {
        let c_f = room_f.max(0.0) * self.curve_slope(self.slip_for(u_f));
        let c_r = room_r.max(0.0) * self.curve_slope(self.slip_for(u_r));
        let oversteer = self.a * c_f - self.b * c_r;
        oversteer <= 0.0
            || self.m * v * v * oversteer <= YAW_AUTHORITY * c_f * c_r * self.wb * self.wb
    }

    /// Inverse of `sin(C atan(B alpha))` on its rising side.
    pub fn slip_for(&self, fraction: f64) -> f64 {
        let u = crate::math::clamp(fraction, 0.0, 1.0);
        tan(asin(u) / self.curve_c) / self.curve_b
    }

    pub fn loads_at(&self, v: f64, a_lat: f64) -> [f64; 4] {
        self.loads(v, self.drag(v), a_lat)
    }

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

    /// Range of per-wheel longitudinal force that leaves lateral room for `need(x)`. The margin
    /// is concave, so the feasible set is one interval. On a steered driven axle `x = 0` can
    /// fail while some drive fits, so the interval is found from the margin's peak.
    pub(crate) fn axle_x_interval(
        c1: f64,
        c2: f64,
        need: impl Fn(f64) -> f64,
    ) -> Option<(f64, f64)> {
        let top = c1.min(c2).max(0.0);
        let margin = |x: f64| axle_lateral_room(c1, c2, x) - need(x);
        let inside = if margin(0.0) >= 0.0 {
            0.0
        } else {
            let (mut lo, mut hi) = (0.0, top);
            for _ in 0..AXLE_BISECTION {
                let (m1, m2) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
                if margin(m1) < margin(m2) {
                    lo = m1;
                } else {
                    hi = m2;
                }
            }
            let peak = 0.5 * (lo + hi);
            if margin(peak) < 0.0 {
                return None;
            }
            peak
        };
        let bisect = |mut good: f64, mut bad: f64| {
            for _ in 0..AXLE_BISECTION {
                let mid = 0.5 * (good + bad);
                if margin(mid) >= 0.0 {
                    good = mid;
                } else {
                    bad = mid;
                }
            }
            good
        };
        let lo = if inside <= 0.0 {
            0.0
        } else {
            bisect(inside, 0.0)
        };
        let hi = if margin(top) >= 0.0 {
            top
        } else {
            bisect(inside, top)
        };
        Some((lo, hi))
    }

    /// Past capacity the force falls toward sliding friction across the onset band (PHYSICS.md
    /// section 5, zero slip angle).
    fn wheel_force(&self, cap: f64, x: f64) -> f64 {
        if cap <= 0.0 {
            return 0.0;
        }
        let u = x / cap;
        if u <= 1.0 {
            return x;
        }
        let s = ((u - 1.0) / self.onset_band.max(1e-9)).min(1.0);
        cap * ((1.0 - s) + s * self.sliding)
    }

    /// Best straight-line brake input and total force. The front may brake past its first lock
    /// where that gives more force; the rear never does, since a sliding rear spins the car.
    fn best_straight_brake(&self, caps: [f64; 4]) -> (f64, f64) {
        let [fl, fr, rl, rr] = caps;
        let bf = self.brake_max * self.brake_front / 2.0;
        let br = self.brake_max * (1.0 - self.brake_front) / 2.0;
        let lock = |cap: f64, share: f64| {
            if share > 0.0 {
                cap / share
            } else {
                f64::INFINITY
            }
        };
        let rear_limit = lock(rl.min(rr), br).min(1.0);
        let total = |beta: f64| self.straight_brake_force(caps, beta);
        // Piecewise linear in the input, so the best is at a breakpoint.
        let band = 1.0 + self.onset_band;
        let candidates = [
            lock(fl, bf),
            lock(fr, bf),
            band * lock(fl, bf),
            band * lock(fr, bf),
            rear_limit,
        ];
        let mut best = (0.0, 0.0);
        for beta in candidates {
            let beta = beta.clamp(0.0, rear_limit);
            let f = total(beta);
            if f > best.1 {
                best = (beta, f);
            }
        }
        best
    }

    fn straight_brake_force(&self, caps: [f64; 4], beta: f64) -> f64 {
        let [fl, fr, rl, rr] = caps;
        let bf = self.brake_max * self.brake_front / 2.0;
        let br = self.brake_max * (1.0 - self.brake_front) / 2.0;
        self.wheel_force(fl, beta * bf)
            + self.wheel_force(fr, beta * bf)
            + self.wheel_force(rl, beta * br)
            + self.wheel_force(rr, beta * br)
    }

    fn steer_angle(&self, v: f64, a_lat: f64, u_f: f64, u_r: f64) -> f64 {
        self.steer_needed(v, a_lat, u_f, u_r)
            .clamp(0.0, self.max_steer)
    }

    /// Before clipping to full lock: `atan(L kappa)` plus front minus rear slip.
    fn steer_needed(&self, v: f64, a_lat: f64, u_f: f64, u_r: f64) -> f64 {
        let v2 = (v * v).max(1.0);
        let kin = crate::math::atan(self.wb * a_lat.abs() / v2);
        kin + self.slip_for(u_f) - self.slip_for(u_r)
    }

    /// Longitudinal limit at `v` and `|a_lat|` with grip scaled by `grip`.
    ///
    /// The force and its load transfer must agree. A fixed-point iteration can oscillate and
    /// settle on a stop the car cannot make, so this finds the largest force that applies at its
    /// own loads and, in a bend, is yaw stable at the matching effort (stability is not
    /// monotone in effort).
    pub fn long_limit(&self, v: f64, a_lat: f64, mode: Mode, grip: f64) -> LongLimit {
        let a_lat = a_lat.abs();
        let sign = match mode {
            Mode::Drive => 1.0,
            Mode::Brake => -1.0,
        };
        let mut delta = self.steer_angle(v, a_lat, 0.5, 0.5);
        let at = |y: f64, delta: f64| self.at_loads(v, a_lat, mode, grip, delta, sign * y);
        let applies = |y: f64, delta: f64| -> Option<(AtLoads, f64)> {
            let s = at(y, delta);
            if !s.feasible || sign * s.fx_max < y {
                return None;
            }
            let effort = self.effort_for(&s, mode, a_lat, sign * y);
            (a_lat <= 0.0 || self.stable_at(v, &s, mode, effort)).then_some((s, effort))
        };
        let mut y = 0.0;
        for pass in 0..STEER_ITERATIONS {
            if pass == 0 {
                // Step up to the first force that fails, then bisect. Later passes refine steer.
                let top = LOAD_SPAN * (sign * at(0.0, delta).fx_max).max(0.0) + LOAD_SPAN_N;
                let mut lo = 0.0;
                let mut hi = None;
                for k in 1..=LOAD_STEPS {
                    let trial = top * k as f64 / LOAD_STEPS as f64;
                    if applies(trial, delta).is_some() {
                        lo = trial;
                    } else {
                        hi = Some(trial);
                        break;
                    }
                }
                if let Some(mut hi) = hi {
                    for _ in 0..LOAD_BISECTION {
                        let mid = 0.5 * (lo + hi);
                        if applies(mid, delta).is_some() {
                            lo = mid;
                        } else {
                            hi = mid;
                        }
                    }
                }
                y = lo;
            }
            if pass > 0 && y > 0.0 && applies(y, delta).is_none() {
                // The refined steer moved the edge: back off.
                let (mut lo, mut hi) = (0.0, y);
                for _ in 0..LOAD_BISECTION {
                    let mid = 0.5 * (lo + hi);
                    if applies(mid, delta).is_some() {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                y = lo;
            }
            let s = at(y, delta);
            // Nothing applies: no braking, or in drive all the friction allows (the car slows).
            let effort = match applies(y, delta) {
                Some((_, effort)) => effort,
                None if mode == Mode::Drive && s.feasible && s.fx_max < 0.0 => s.effort_max,
                None => 0.0,
            };
            let (x_front, x_rear) = self.axle_forces(mode, effort);
            let room_f =
                axle_lateral_room(s.caps[0], s.caps[1], x_front.min(s.caps[0].min(s.caps[1])));
            let room_r =
                axle_lateral_room(s.caps[2], s.caps[3], x_rear.min(s.caps[2].min(s.caps[3])));
            let u_f = use_of(self.front_need(&s, mode, x_front), room_f);
            let u_r = use_of(s.fy_rear, room_r);
            let fx = self.fx_at(&s, mode, a_lat, effort);
            delta = self.steer_angle(v, a_lat, u_f, u_r);
            if pass + 1 == STEER_ITERATIONS {
                return LongLimit {
                    effort,
                    fx_n: fx,
                    c1: s.c1,
                    c0: s.c0,
                    delta,
                    beta: self.sideslip(v, a_lat, u_r),
                    feasible: s.feasible,
                };
            }
        }
        LongLimit {
            effort: 0.0,
            fx_n: 0.0,
            c1: 1.0,
            c0: 0.0,
            delta,
            beta: self.sideslip(v, a_lat, 0.5),
            feasible: false,
        }
    }

    fn axle_forces(&self, mode: Mode, effort: f64) -> (f64, f64) {
        match mode {
            Mode::Drive => (
                self.drive_front * effort / 2.0,
                (1.0 - self.drive_front) * effort / 2.0,
            ),
            Mode::Brake => (
                effort * self.brake_max * self.brake_front / 2.0,
                effort * self.brake_max * (1.0 - self.brake_front) / 2.0,
            ),
        }
    }

    /// Front lateral force in the tire frame: braking tilts it against the turn, driving with it.
    fn front_need(&self, s: &AtLoads, mode: Mode, x: f64) -> f64 {
        let tilt = match mode {
            Mode::Drive => -1.0,
            Mode::Brake => 1.0,
        };
        ((s.fy_front + tilt * 2.0 * x * s.sin_d) / s.cos_d).max(0.0)
    }

    fn fx_at(&self, s: &AtLoads, mode: Mode, a_lat: f64, effort: f64) -> f64 {
        match mode {
            Mode::Drive => s.c1 * effort + s.c0,
            Mode::Brake if a_lat <= 0.0 => -self.straight_brake_force(s.caps, effort),
            Mode::Brake => s.c0 - s.c1 * effort,
        }
    }

    fn effort_for(&self, s: &AtLoads, mode: Mode, a_lat: f64, fx: f64) -> f64 {
        let e = match mode {
            Mode::Drive if s.c1 > 0.0 => (fx - s.c0) / s.c1,
            Mode::Brake if a_lat <= 0.0 => {
                // Piecewise linear past the front's first lock: bisect.
                let (mut lo, mut hi) = (0.0, s.effort_max);
                for _ in 0..AXLE_BISECTION {
                    let mid = 0.5 * (lo + hi);
                    if self.straight_brake_force(s.caps, mid) < -fx {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                hi
            }
            Mode::Brake if s.c1 > 0.0 => (s.c0 - fx) / s.c1,
            _ => 0.0,
        };
        e.clamp(0.0, s.effort_max)
    }

    fn stable_at(&self, v: f64, s: &AtLoads, mode: Mode, effort: f64) -> bool {
        let [cfl, cfr, crl, crr] = s.caps;
        let (xf, xr) = self.axle_forces(mode, effort);
        let rf = axle_lateral_room(cfl, cfr, xf.min(cfl.min(cfr)));
        let rr = axle_lateral_room(crl, crr, xr.min(crl.min(crr)));
        let uf = use_of(self.front_need(s, mode, xf), rf);
        let ur = use_of(s.fy_rear, rr);
        rf > 0.0 && rr > 0.0 && self.yaw_stable(v, rf, uf, rr, ur)
    }

    #[allow(clippy::too_many_arguments)]
    fn at_loads(
        &self,
        v: f64,
        a_lat: f64,
        mode: Mode,
        grip: f64,
        delta: f64,
        fx_loads: f64,
    ) -> AtLoads {
        let (fy_front, fy_rear) = self.axle_lateral(v, a_lat);
        let sf = self.drive_front;
        let caps = self.capacities(self.loads(v, fx_loads, a_lat), grip);
        let [cfl, cfr, crl, crr] = caps;
        let (sin_d, cos_d) = (crate::math::sin(delta), crate::math::cos(delta).max(0.2));
        let tan_d = sin_d / cos_d;
        let mut s = AtLoads {
            caps,
            effort_max: 0.0,
            fx_max: 0.0,
            feasible: true,
            c1: 1.0,
            c0: 0.0,
            fy_front,
            fy_rear,
            sin_d,
            cos_d,
        };
        let xf = Self::axle_x_interval(cfl, cfr, |x| self.front_need(&s, mode, x));
        let xr = Self::axle_x_interval(crl, crr, |_| fy_rear);
        match mode {
            Mode::Drive => {
                // Each axle's per-wheel share of drive must sit inside its feasible interval.
                let mut lo: f64 = 0.0;
                let mut hi = f64::INFINITY;
                let mut ok = true;
                for (share, interval) in [(sf / 2.0, xf), ((1.0 - sf) / 2.0, xr)] {
                    match interval {
                        Some((a, b)) if share > 0.0 => {
                            lo = lo.max(a / share);
                            hi = hi.min(b / share);
                        }
                        Some((a, _)) => ok &= a <= 0.0,
                        None => ok = false,
                    }
                }
                s.feasible = ok && lo <= hi;
                s.effort_max = if s.feasible { hi } else { 0.0 };
                s.c1 = sf / cos_d + (1.0 - sf);
                s.c0 = -fy_front * tan_d;
            }
            Mode::Brake => {
                s.feasible = xf.is_some() && xr.is_some();
                let bf = self.brake_max * self.brake_front / 2.0;
                let br = self.brake_max * (1.0 - self.brake_front) / 2.0;
                if a_lat <= 0.0 {
                    s.effort_max = self.best_straight_brake(caps).0;
                } else {
                    let mut b: f64 = 1.0;
                    if bf > 0.0 {
                        b = b.min(xf.map_or(0.0, |i| i.1) / bf);
                    }
                    if br > 0.0 {
                        b = b.min(xr.map_or(0.0, |i| i.1) / br);
                    }
                    s.effort_max = if s.feasible { b } else { 0.0 };
                    s.c1 = 2.0 * bf / cos_d + 2.0 * br;
                    s.c0 = -fy_front * tan_d;
                }
            }
        }
        s.fx_max = self.fx_at(&s, mode, a_lat, s.effort_max);
        s
    }

    /// Path acceleration, m/s^2. With sideslip the lateral force has a component along the path.
    pub fn path_accel(&self, v: f64, fx: f64, a_lat: f64, beta: f64) -> f64 {
        let (sb, cb) = (crate::math::sin(beta), crate::math::cos(beta).max(0.5));
        (fx / cb + self.m * a_lat.abs() * sb / cb - self.drag(v)) / self.m
    }

    /// Whether the drive that holds `v` against drag and scrub fits with each axle's lateral load,
    /// within full lock.
    pub fn can_hold(&self, v: f64, a_lat: f64, grip: f64) -> bool {
        let a_lat = a_lat.abs();
        let (fy_front, fy_rear) = self.axle_lateral(v, a_lat);
        let sf = self.drive_front;
        let drag = self.drag(v);
        let loads = self.loads(v, drag, a_lat);
        let [cfl, cfr, crl, crr] = self.capacities(loads, grip);
        let room_f0 = axle_lateral_room(cfl, cfr, 0.0);
        let room_r0 = axle_lateral_room(crl, crr, 0.0);
        if room_f0 <= 0.0 || room_r0 <= 0.0 {
            return a_lat == 0.0;
        }
        // The unclipped steer must fit within the reserve, with no credit for rear slip, so
        // bends near full lock keep some authority.
        let v2 = (v * v).max(1.0);
        let worst = crate::math::atan(self.wb * a_lat / v2) + self.slip_for(fy_front / room_f0);
        if worst > STEER_RESERVE * self.max_steer {
            return false;
        }
        let mut delta = self.steer_angle(v, a_lat, fy_front / room_f0, fy_rear / room_r0);
        let mut beta = self.sideslip(v, a_lat, fy_rear / room_r0);
        for _ in 0..STEER_ITERATIONS {
            let (sin_d, cos_d) = (crate::math::sin(delta), crate::math::cos(delta).max(0.2));
            let tan_d = sin_d / cos_d;
            let c1 = sf / cos_d + (1.0 - sf);
            let (sb, cb) = (crate::math::sin(beta), crate::math::cos(beta).max(0.5));
            let fx_needed = drag * cb - self.m * a_lat * sb;
            let force = ((fx_needed + fy_front * tan_d) / c1).max(0.0);
            let xf = sf * force / 2.0;
            let xr = (1.0 - sf) * force / 2.0;
            let need_f = ((fy_front - 2.0 * xf * sin_d) / cos_d).max(0.0);
            let room_f = axle_lateral_room(cfl, cfr, xf);
            let room_r = axle_lateral_room(crl, crr, xr);
            if room_f < need_f || room_r < fy_rear {
                return false;
            }
            let (u_f, u_r) = (need_f / room_f, fy_rear / room_r);
            if a_lat > 0.0 && !self.yaw_stable(v, room_f, u_f, room_r, u_r) {
                return false;
            }
            delta = self.steer_angle(v, a_lat, u_f, u_r);
            beta = self.sideslip(v, a_lat, u_r);
        }
        true
    }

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
