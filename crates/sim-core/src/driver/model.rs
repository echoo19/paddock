//! What one car can do at the limit, from its own [`CarSpec`].
//!
//! The model does not re-derive the car's physics. Every limit is a *trim* of the simulator
//! itself: a state (speed, sideslip, yaw rate, steer, throttle or brake, the load-transfer
//! state, and tire wear) whose forces, evaluated by one [`crate::CarState::step`], give the
//! path's normal acceleration, the yaw acceleration it needs, and (when asked) a given path
//! acceleration. Newton's method on steer, sideslip, and the longitudinal command finds it.
//! Per-wheel loads, load sensitivity, the friction circle, the drive and brake split, steering
//! geometry, drag, the rev limiter, and the frames are therefore exactly the simulator's.
//!
//! On top of the trim the planner keeps what a driver needs in hand (PHYSICS.md 8.3):
//!
//! - the steer stays within [`STEER_RESERVE`] of full lock, both turn directions alike;
//! - every tire stays inside its grip (no lock or spin) and at or below its peak slip angle;
//! - each axle keeps lateral room for a yaw correction scaled by the car's own yaw inertia;
//! - the car stays stable in yaw with the driver's yaw control, judged on the axles'
//!   cornering stiffness measured from the simulator's forces.
//!
//! All functions are pure and deterministic.

use crate::CarSpec;
use crate::math::{atan, cos, sin, tan};
use crate::vehicle::{CarState, Controls, StepOutput};

/// Share of full lock a planned state may need, slip included: the rest is for the
/// controller's corrections.
pub(crate) const STEER_RESERVE: f64 = 0.85;
/// Yaw-control reserve: each axle keeps lateral room for half the yaw moment that corrects a
/// yaw-rate error of [`YAW_ERROR_SHARE`] of the yaw rate within [`YAW_RESPONSE_S`]. It scales
/// with the car's own yaw inertia and yaw rate, and is zero on a straight.
const YAW_ERROR_SHARE: f64 = 0.1;
pub(crate) const YAW_RESPONSE_S: f64 = 0.25;
/// Yaw stability with the driver's yaw control: the planned state must satisfy
/// `m V^2 (a C_f - b C_r) <= YAW_AUTHORITY C_f C_r L^2` with the axles' cornering stiffness.
const YAW_AUTHORITY: f64 = 4.0;
/// Newton iterations of a trim, and its tolerances: accelerations (m/s^2), yaw acceleration
/// (rad/s^2), and the settled load transfer (N).
const TRIM_ITERATIONS: usize = 20;
const TRIM_TOL_ACCEL: f64 = 1e-3;
const TRIM_TOL_YAW: f64 = 1e-3;
const TRIM_TOL_TRANSFER_N: f64 = 0.5;
/// Newton gives up after this many full (undamped) steps that each shrink the residual by less
/// than [`STALL_RATIO`]: past the limit there is no trim and the residual stalls.
const STALL_AFTER: usize = 2;
const STALL_RATIO: f64 = 0.9;
const STALL_TRANSFER_N: f64 = 50.0;
/// Residuals below this multiple of the tolerance are converging, not stalled.
const STALL_FLOOR: f64 = 100.0;
/// Finite-difference steps: steer and sideslip (rad), longitudinal command (N).
const FD_ANGLE: f64 = 1e-5;
const FD_FORCE: f64 = 1.0;
/// Bisection steps of the cornering limit (after stepping up by [`CONTINUATION_STEP`],
/// m/s^2) and of the drive and brake searches.
const CORNER_BISECTION: usize = 12;
const CONTINUATION_STEP: f64 = 1.0;
/// The engine may not hold speed in a bend only where its full force is under this multiple of
/// drag.
const NEAR_TOP_SPEED: f64 = 3.0;
/// A warm start begins the climb at this share of the nearby speed's limit.
const START_SHARE: f64 = 0.9;
const LONG_BISECTION: usize = 10;
/// Bisection steps for the longitudinal force an axle can add.
const AXLE_BISECTION: usize = 24;
/// Predicted steps of a limit search, and the share of the way to each prediction taken.
const ESTIMATE_STEPS: usize = 4;
const ESTIMATE_SHARE: f64 = 0.999;
/// A prediction within this share of the command's range of the present point is converged.
const ESTIMATE_DONE: f64 = 1e-3;
/// Pedal grid of the straight-line brake search (then refined around the best).
const STRAIGHT_BRAKE_GRID: usize = 12;
const GOLDEN_STEPS: usize = 8;

/// Whether the car is driving or braking along the path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Drive,
    Brake,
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
    /// Yaw moment of inertia, kg m^2.
    pub yaw_inertia: f64,
    /// Sliding friction share and slide onset band of the tire curve (PHYSICS.md section 5).
    pub sliding: f64,
    pub onset_band: f64,
    spec: CarSpec,
    /// Tire wear the limits are found at, per wheel (0-1).
    wear: [f64; 4],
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

/// How the longitudinal command of a trim is given.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Command {
    /// A drive force at the wheels, N (throttle in the policy's gear).
    Drive(f64),
    /// A brake input, 0..1.
    Brake(f64),
    /// Whatever drive (positive, N) or brake (negative, N of brake force) gives this path
    /// acceleration, m/s^2.
    Accel(f64),
}

/// The load-transfer state of a trim.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Transfer {
    /// Settled: the transfer equals the contact forces (a fixed point).
    Settled,
    /// Given body-frame contact forces the transfer lags behind, N.
    Lagged(f64, f64),
}

/// A solved trim.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Trim {
    /// Front wheel angle, rad (signed like the turn).
    pub delta: f64,
    /// Sideslip: the velocity's angle to the car's axis, rad, positive to the right.
    pub beta: f64,
    /// The longitudinal command: drive force (N, positive) or brake force (N, negative).
    pub command: f64,
    /// Acceleration along and across the path, m/s^2 (normal positive to the right).
    pub a_t: f64,
    pub a_n: f64,
    /// Load-transfer state the trim used, N.
    pub transfer: (f64, f64),
    /// The simulator's step output at the trim.
    pub out: StepOutput,
}

/// What a limit search is for: the checks on the wheels differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Use {
    /// Cornering and driving: no wheel spins or locks.
    Corner,
    /// Straight-line braking: a front past its first lock is allowed (it is still rolling the
    /// car straight); a rear only where the car stays stable in yaw.
    StraightBrake,
    /// A transient the plan itself makes (turn-in, a change of direction, the load transfer
    /// catching up): the yaw moment it needs is part of the trim, so no further yaw-correction
    /// room is kept; grip, slip, steer, and stability are checked as for [`Use::Corner`].
    Transient,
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
            wear: [0.0; 4],
        }
    }

    /// The same car with every tire's grip scaled by `grip` (a planning margin).
    pub fn with_grip(&self, grip: f64) -> CarModel {
        let mut spec = self.spec.clone();
        spec.tire_mu *= grip;
        CarModel {
            spec,
            ..self.clone()
        }
    }

    /// The same car with tire wear `wear` (per wheel, 0-1).
    pub fn with_wear(&self, wear: [f64; 4]) -> CarModel {
        CarModel {
            wear,
            ..self.clone()
        }
    }

    /// The interval of longitudinal force magnitudes per wheel (`x` up to both capacities) that
    /// leave enough lateral room for `need(x)`, `need` linear in `x`. The margin
    /// `room(x) - need(x)` is concave (two circle terms less a linear one), so the feasible set
    /// is one interval. On a steered driven axle drive adds a lateral component, so `x = 0` can
    /// be infeasible while some drive is feasible; then the margin's maximum (ternary search)
    /// lies inside the interval. `None` if no `x` fits.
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

    pub fn spec(&self) -> &CarSpec {
        &self.spec
    }

    pub fn drag(&self, v: f64) -> f64 {
        self.spec.drag_n(v)
    }

    /// Friction capacity of a fresh tire at `load`, scaled by `grip`.
    pub fn capacity(&self, load: f64, grip: f64) -> f64 {
        grip * self.spec.tire_mu_at(load, 0.0) * load
    }

    /// Settled loads at speed `v` holding speed with lateral acceleration `a_lat` (no
    /// sideslip): for checks and for the controller's first step.
    pub fn loads_at(&self, v: f64, a_lat: f64) -> [f64; 4] {
        let (down_f, down_r) = self.spec.downforce_n(v);
        wheel_loads(self, down_f, down_r, self.drag(v), self.m * a_lat.abs())
    }

    /// One evaluation of the simulator's forces: the car at speed `v` with sideslip `beta`,
    /// yaw rate `r`, front wheel angle `delta`, longitudinal command `x` (drive N if positive,
    /// brake N if negative), and load-transfer state `transfer`. Returns the step output and
    /// the drive force actually commanded (it is capped at full throttle).
    fn probe(
        &self,
        v: f64,
        beta: f64,
        r: f64,
        delta: f64,
        x: f64,
        transfer: (f64, f64),
    ) -> Option<StepOutput> {
        let (vx, vy) = (v * cos(beta), v * sin(beta));
        let road = vx.abs();
        let gear = self.spec.gear_for_speed(road);
        let (throttle, brake) = if x >= 0.0 {
            let full = self.spec.full_throttle_force_n(gear, road);
            if x > full * (1.0 + 1e-9) + 1e-9 {
                return None;
            }
            (if full > 0.0 { x / full } else { 0.0 }, 0.0)
        } else {
            let pedal = -x / self.brake_max.max(1e-9);
            if pedal > 1.0 + 1e-9 {
                return None;
            }
            (0.0, pedal)
        };
        let mut car = CarState {
            x: 0.0,
            y: 0.0,
            heading: 0.0,
            vx,
            vy,
            yaw_rate: r,
            gear,
            shift_timer_s: 0.0,
            wear: self.wear,
            ax_body: 0.0,
            ay_body: 0.0,
            transfer_fx_n: transfer.0,
            transfer_fy_n: transfer.1,
            sliding_energy_j: [0.0; 4],
        };
        Some(car.step(
            &self.spec,
            Controls {
                throttle: throttle.clamp(0.0, 1.0),
                brake: brake.clamp(0.0, 1.0),
                steer: delta / self.max_steer.max(1e-9),
            },
        ))
    }

    /// Path accelerations (along, across) of a step output with sideslip `beta`.
    fn path_frame(out: &StepOutput, beta: f64) -> (f64, f64) {
        let (sb, cb) = (sin(beta), cos(beta));
        let (ax, ay) = (out.ax_body_ms2, out.ay_body_ms2);
        (ax * cb + ay * sb, -ax * sb + ay * cb)
    }

    /// The trim at speed `v` on a path of curvature `kappa` (signed, positive turning right)
    /// with yaw acceleration `yaw_acc` and longitudinal `command`, starting from `guess`.
    /// `None` if there is none (the car cannot make that path in that state).
    pub fn trim(
        &self,
        v: f64,
        kappa: f64,
        yaw_acc: f64,
        command: Command,
        transfer: Transfer,
        guess: Option<&Trim>,
    ) -> Option<Trim> {
        let v = v.max(0.5);
        let r = v * kappa;
        let a_n_want = v * v * kappa;
        let free_x = matches!(command, Command::Accel(_));
        let fixed_x = match command {
            Command::Drive(f) => f.max(0.0),
            Command::Brake(p) => -p.clamp(0.0, 1.0) * self.brake_max,
            Command::Accel(_) => 0.0,
        };
        let a_t_want = match command {
            Command::Accel(a) => a,
            _ => 0.0,
        };
        // The simulator is mirror-symmetric: a guess for a turn the other way is mirrored
        // (Newton from the mirror image of the answer can miss it near the limit).
        let mirrored;
        let guess = match guess {
            Some(t) if t.delta * kappa < 0.0 && kappa.abs() * v * v > 0.5 => {
                mirrored = Trim {
                    delta: -t.delta,
                    beta: -t.beta,
                    a_n: -t.a_n,
                    transfer: (t.transfer.0, -t.transfer.1),
                    ..*t
                };
                Some(&mirrored)
            }
            other => other,
        };
        let (mut delta, mut beta, mut x, mut tr) = match guess {
            Some(t) => (
                t.delta,
                t.beta,
                if free_x { t.command } else { fixed_x },
                t.transfer,
            ),
            None => (
                atan(self.wb * kappa),
                self.b * kappa,
                if free_x {
                    self.m * a_t_want + self.drag(v)
                } else {
                    fixed_x
                },
                (self.m * a_t_want + self.drag(v), self.m * a_n_want),
            ),
        };
        if let Transfer::Lagged(fx, fy) = transfer {
            tr = (fx, fy);
        }
        // A true straight is symmetric: no steer, no sideslip; only the transfer (and the
        // command, if free) need finding.
        if kappa == 0.0 && yaw_acc == 0.0 {
            return self.straight_trim(v, free_x, x, a_t_want, transfer, tr);
        }
        let residual = |out: &StepOutput, beta: f64| {
            let (a_t, a_n) = Self::path_frame(out, beta);
            (
                a_n - a_n_want,
                out.yaw_accel_rads2 - yaw_acc,
                a_t - a_t_want,
            )
        };
        let mut last_norm = f64::INFINITY;
        let mut full_steps = 0;
        let mut last_full = false;
        for _ in 0..TRIM_ITERATIONS {
            let out = self.probe(v, beta, r, delta, x, tr)?;
            let (e1, e2, e3) = residual(&out, beta);
            // Give up once Newton stops making progress: past the limit there is no trim and
            // the residual stalls.
            let norm = e1.abs() + e2.abs() + if free_x { e3.abs() } else { 0.0 };
            // (Only once the settled transfer has stopped moving: while it moves the residual
            // can rise and still converge.)
            let transfer_moving = matches!(transfer, Transfer::Settled) && {
                let c = out.tire_force_body_n();
                (c.0 - tr.0).abs().max((c.1 - tr.1).abs()) > STALL_TRANSFER_N
            };
            let near = norm < STALL_FLOOR * TRIM_TOL_ACCEL;
            if last_full && !transfer_moving && !near && norm > STALL_RATIO * last_norm {
                full_steps += 1;
                if full_steps >= STALL_AFTER {
                    return None;
                }
            }
            last_norm = norm;
            let contact = out.tire_force_body_n();
            let settled_err = match transfer {
                Transfer::Settled => (contact.0 - tr.0).abs().max((contact.1 - tr.1).abs()),
                Transfer::Lagged(..) => 0.0,
            };
            let done = e1.abs() < TRIM_TOL_ACCEL
                && e2.abs() < TRIM_TOL_YAW
                && (!free_x || e3.abs() < TRIM_TOL_ACCEL)
                && settled_err < TRIM_TOL_TRANSFER_N;
            if done {
                let (a_t, a_n) = Self::path_frame(&out, beta);
                return Some(Trim {
                    delta,
                    beta,
                    command: x,
                    a_t,
                    a_n,
                    transfer: tr,
                    out,
                });
            }
            // Jacobian by forward differences at the same transfer.
            let d = |dd: f64, db: f64, dx: f64| -> Option<(f64, f64, f64)> {
                let o = self.probe(v, beta + db, r, delta + dd, x + dx, tr)?;
                let (f1, f2, f3) = residual(&o, beta + db);
                let h = dd + db + dx;
                Some(((f1 - e1) / h, (f2 - e2) / h, (f3 - e3) / h))
            };
            let jd = d(FD_ANGLE, 0.0, 0.0)?;
            let jb = d(0.0, FD_ANGLE, 0.0)?;
            let step = if free_x {
                // Toward full throttle or brake the difference must stay inside the command's
                // range: step the other way near the top.
                let jx = d(0.0, 0.0, FD_FORCE)
                    .or_else(|| d(0.0, 0.0, -FD_FORCE).map(|(a, b, c)| (a, b, c)))?;
                solve3(
                    [[jd.0, jb.0, jx.0], [jd.1, jb.1, jx.1], [jd.2, jb.2, jx.2]],
                    [-e1, -e2, -e3],
                )?
            } else {
                let (s0, s1) = solve2([[jd.0, jb.0], [jd.1, jb.1]], [-e1, -e2])?;
                [s0, s1, 0.0]
            };
            let [sd, sb, sx] = step;
            if !(sd.is_finite() && sb.is_finite() && sx.is_finite()) {
                return None;
            }
            // Damped: angles by at most 0.1 rad, the command by at most a tenth of the weight.
            let scale = (0.1 / sd.abs().max(1e-12))
                .min(0.1 / sb.abs().max(1e-12))
                .min(0.1 * self.m * self.g / sx.abs().max(1e-12))
                .min(1.0);
            last_full = scale >= 1.0;
            delta = (delta + scale * sd).clamp(-self.max_steer, self.max_steer);
            beta = (beta + scale * sb).clamp(-0.6, 0.6);
            x += scale * sx;
            if let Transfer::Settled = transfer {
                tr = contact;
            }
        }
        None
    }

    /// [`CarModel::trim`] on a straight: steer and sideslip zero, the transfer by fixed point
    /// and a free command by Newton on the path acceleration (`d a / d x = 1 / m` up to the
    /// grip, refined by the secant).
    fn straight_trim(
        &self,
        v: f64,
        free_x: bool,
        x0: f64,
        a_t_want: f64,
        transfer: Transfer,
        tr0: (f64, f64),
    ) -> Option<Trim> {
        let (mut x, mut tr) = (x0, tr0);
        let mut prev: Option<(f64, f64)> = None;
        for _ in 0..TRIM_ITERATIONS * 2 {
            let out = self.probe(v, 0.0, 0.0, 0.0, x, tr)?;
            let (a_t, a_n) = Self::path_frame(&out, 0.0);
            let e = a_t - a_t_want;
            let contact = out.tire_force_body_n();
            let settled_err = match transfer {
                Transfer::Settled => (contact.0 - tr.0).abs().max((contact.1 - tr.1).abs()),
                Transfer::Lagged(..) => 0.0,
            };
            if (!free_x || e.abs() < TRIM_TOL_ACCEL) && settled_err < TRIM_TOL_TRANSFER_N {
                return Some(Trim {
                    delta: 0.0,
                    beta: 0.0,
                    command: x,
                    a_t,
                    a_n,
                    transfer: tr,
                    out,
                });
            }
            if free_x {
                let slope = match prev {
                    Some((px, pe)) if (x - px).abs() > 1e-6 && (e - pe).abs() > 1e-9 => {
                        (e - pe) / (x - px)
                    }
                    _ => 1.0 / self.m,
                };
                prev = Some((x, e));
                if slope <= 0.0 {
                    return None;
                }
                x -= e / slope;
            }
            if let Transfer::Settled = transfer {
                tr = contact;
            }
        }
        None
    }

    /// Lateral force of each axle (wheel frame) and its cornering stiffness (N/rad), measured
    /// from the simulator: the change of the axles' lateral force with sideslip at `t`.
    fn axle_stiffness(&self, v: f64, kappa: f64, t: &Trim) -> Option<(f64, f64)> {
        let o = self.probe(
            v.max(0.5),
            t.beta + FD_ANGLE,
            v.max(0.5) * kappa,
            t.delta,
            t.command,
            t.transfer,
        )?;
        let axle = |out: &StepOutput, k: usize| {
            out.wheels.get(k).map_or(0.0, |w| w.fy_n)
                + out.wheels.get(k + 1).map_or(0.0, |w| w.fy_n)
        };
        // More sideslip to the right moves every contact patch right: a stiff tire pushes back
        // (its force falls), so the stiffness is minus the change.
        let c_f = -(axle(&o, 0) - axle(&t.out, 0)) / FD_ANGLE;
        let c_r = -(axle(&o, 2) - axle(&t.out, 2)) / FD_ANGLE;
        Some((c_f, c_r))
    }

    /// Whether trim `t` (at `v` on curvature `kappa`) is one a driver can hold.
    pub fn holdable(&self, v: f64, kappa: f64, t: &Trim, use_: Use) -> bool {
        if t.delta.abs() > STEER_RESERVE * self.max_steer {
            return false;
        }
        let w = &t.out.wheels;
        for (k, wheel) in w.iter().enumerate() {
            if wheel.capacity_n <= 0.0 {
                continue;
            }
            let front = k < 2;
            let over = wheel.utilization > 1.0;
            match use_ {
                Use::Corner | Use::Transient => {
                    if over {
                        return false;
                    }
                }
                Use::StraightBrake => {
                    // A front past first lock is allowed; a rear past it only if stable (below).
                    if over && wheel.spinning {
                        return false;
                    }
                    let _ = front;
                }
            }
            if wheel.slip_angle_rad.abs() > self.alpha_peak * (1.0 + 1e-6) {
                return false;
            }
        }
        // Yaw-correction room on each axle.
        let r = (v * kappa).abs();
        if r > 0.0 && use_ != Use::Transient {
            let moment = self.yaw_inertia * YAW_ERROR_SHARE * r / YAW_RESPONSE_S;
            for (k, lever) in [(0usize, self.a), (2, self.b)] {
                let (mut force, mut room) = (0.0, 0.0);
                for wheel in w.iter().skip(k).take(2) {
                    force += wheel.fy_n;
                    let u = wheel.utilization.min(1.0);
                    room += wheel.capacity_n * (1.0 - u * u).max(0.0).sqrt();
                }
                if force.abs() + 0.5 * moment / lever.max(0.1) > room {
                    return false;
                }
            }
        }
        // Stability in yaw with the driver's yaw control.
        let need_check = r > 0.0 || w.iter().skip(2).any(|w| w.locked);
        if need_check {
            let Some((c_f, c_r)) = self.axle_stiffness(v, kappa, t) else {
                return false;
            };
            if c_r <= 0.0 {
                return false;
            }
            let c_f = c_f.max(0.0);
            let oversteer = self.a * c_f - self.b * c_r;
            if oversteer > 0.0
                && self.m * v * v * oversteer > YAW_AUTHORITY * c_f * c_r * self.wb * self.wb
            {
                return false;
            }
        }
        true
    }

    /// The trim holding speed `v` on a path of lateral acceleration `a_lat` (turning right),
    /// if the car can hold it.
    /// Near top speed the engine cannot hold speed in a bend; the car still makes the bend at
    /// full throttle, losing a little speed, so that counts as holding it.
    fn hold(&self, v: f64, a_lat: f64, guess: Option<&Trim>) -> Option<Trim> {
        let v = v.max(1.0);
        let kappa = a_lat.abs() / (v * v);
        let ok = |t: &Trim| t.command >= 0.0 && self.holdable(v, kappa, t, Use::Corner);
        if let Some(t) = self.trim(v, kappa, 0.0, Command::Accel(0.0), Transfer::Settled, guess)
            && ok(&t)
        {
            return Some(t);
        }
        // Only near top speed can the engine fall short of holding speed (drag is most of
        // what it gives there).
        let full = self.spec.policy_drive_force_n(v);
        if full > NEAR_TOP_SPEED * self.drag(v) {
            return None;
        }
        let t = self.trim(
            v,
            kappa,
            0.0,
            Command::Drive(full),
            Transfer::Settled,
            guess,
        )?;
        (t.a_t < 0.0 && ok(&t)).then_some(t)
    }

    /// The trim holding speed `v` on a path of lateral acceleration `a_lat`, holdable or not,
    /// found by continuation from a straight in steps of [`CONTINUATION_STEP`] (Newton from a
    /// cold start can miss a trim that exists).
    pub fn hold_trim(&self, v: f64, a_lat: f64) -> Option<Trim> {
        self.hold_trim_from(v, a_lat, None)
    }

    /// [`CarModel::hold_trim`] continuing from `from` (the hold trim at the same speed and a
    /// smaller lateral acceleration) instead of from a straight.
    pub fn hold_trim_from(&self, v: f64, a_lat: f64, from: Option<(f64, &Trim)>) -> Option<Trim> {
        let v = v.max(1.0);
        let target = a_lat.abs();
        let (mut a, mut t) = match from {
            Some((a, t)) if a <= target => (a, *t),
            _ => (
                0.0,
                self.trim(v, 0.0, 0.0, Command::Accel(0.0), Transfer::Settled, None)?,
            ),
        };
        while a < target {
            a = (a + CONTINUATION_STEP).min(target);
            t = self.trim(
                v,
                a / (v * v),
                0.0,
                Command::Accel(0.0),
                Transfer::Settled,
                Some(&t),
            )?;
        }
        Some(t)
    }

    /// The largest lateral acceleration the car can hold at speed `v`, m/s^2: up from a
    /// straight in steps of [`CONTINUATION_STEP`] while the trim is holdable, then bisection.
    pub fn max_lateral(&self, v: f64) -> f64 {
        self.max_lateral_from(v, None).0
    }

    /// [`CarModel::max_lateral`], starting the climb from `start` (a holdable trim at a
    /// nearby speed and its lateral acceleration). Returns the limit and its trim.
    pub fn max_lateral_from(&self, v: f64, start: Option<(f64, &Trim)>) -> (f64, Option<Trim>) {
        let v = v.max(1.0);
        let (down_f, down_r) = self.spec.downforce_n(v);
        let total = self.m * self.g + down_f + down_r;
        let cap = 2.0 * self.spec.tire_mu * total / self.m + 1.0;
        // Start from a nearby speed's limit (a little below it) if that trim holds here.
        let warm = start.and_then(|(a, t)| {
            let a = START_SHARE * a;
            self.hold(v, a, Some(t)).map(|t| (a, t))
        });
        let (mut lo, mut t) = match warm {
            Some(w) => w,
            None => match self.hold(v, 0.0, None) {
                Some(t) => (0.0, t),
                None => return (0.0, None),
            },
        };
        let mut hi = cap;
        while lo < cap {
            let next = lo + CONTINUATION_STEP;
            match self.hold(v, next, Some(&t)) {
                Some(n) => {
                    lo = next;
                    t = n;
                }
                None => {
                    hi = next;
                    break;
                }
            }
        }
        let mut guess = Some(t);
        for _ in 0..CORNER_BISECTION {
            let mid = 0.5 * (lo + hi);
            match self.hold(v, mid, guess.as_ref()) {
                Some(t) => {
                    lo = mid;
                    guess = Some(t);
                }
                None => hi = mid,
            }
        }
        (lo, guess)
    }

    /// The drive forces (N) with which the car holds a path of lateral acceleration `a_lat` at
    /// speed `v`: the interval `[lo, hi]` (on a steered driven axle the lower end can be above
    /// zero: steering can need drive), up to full throttle in the policy's gear, and the trims
    /// at both ends. `None` if no drive force holds the path.
    pub fn drive_interval(&self, v: f64, a_lat: f64) -> Option<(Trim, Trim)> {
        self.drive_interval_with(v, a_lat, self.hold_trim(v, a_lat))
    }

    /// [`CarModel::drive_interval`] with the hold trim at `(v, a_lat)` given.
    pub fn drive_interval_with(
        &self,
        v: f64,
        a_lat: f64,
        held: Option<Trim>,
    ) -> Option<(Trim, Trim)> {
        let v = v.max(1.0);
        let kappa = a_lat.abs() / (v * v);
        let full = self.spec.policy_drive_force_n(v);
        let at = |f: f64, guess: Option<&Trim>| -> Option<Trim> {
            let t = self.trim(v, kappa, 0.0, Command::Drive(f), Transfer::Settled, guess)?;
            self.holdable(v, kappa, &t, Use::Corner).then_some(t)
        };
        // A feasible drive force: none, the force that holds speed, or a scan.
        let mut seed: Option<(f64, Trim)> = at(0.0, held.as_ref()).map(|t| (0.0, t));
        if seed.is_none()
            && let Some(h) = held
            && h.command <= full
            && let Some(t) = at(h.command, Some(&h))
        {
            seed = Some((h.command, t));
        }
        if seed.is_none() {
            for k in 1..=8 {
                let f = full * f64::from(k) / 8.0;
                if let Some(t) = at(f, held.as_ref()) {
                    seed = Some((f, t));
                    break;
                }
            }
        }
        let (f0, t0) = seed?;
        let search = |mut good: f64, mut good_t: Trim, mut bad: f64| {
            for _ in 0..LONG_BISECTION {
                let mid = 0.5 * (good + bad);
                match at(mid, Some(&good_t)) {
                    Some(t) => {
                        good = mid;
                        good_t = t;
                    }
                    None => bad = mid,
                }
            }
            good_t
        };
        let lo = if f0 <= 0.0 { t0 } else { search(f0, t0, 0.0) };
        let sf = self.drive_front / 2.0;
        let shares = [sf, sf, 0.5 - sf, 0.5 - sf];
        let hi = search_up(f0, t0, full, at, |p, t| {
            utilization_estimate(p, t, shares, 1.0)
        });
        Some((lo, hi))
    }

    /// The hardest braking on a path of lateral acceleration `a_lat` at speed `v`: the trim at
    /// the largest brake input that keeps every wheel inside its grip (on a straight, the input
    /// that stops hardest, past first lock where that is more and the car stays stable).
    pub fn brake_limit(&self, v: f64, a_lat: f64) -> Option<Trim> {
        self.brake_limit_with(v, a_lat, self.hold_trim(v, a_lat))
    }

    /// [`CarModel::brake_limit`] with the hold trim at `(v, a_lat)` given.
    pub fn brake_limit_with(&self, v: f64, a_lat: f64, held: Option<Trim>) -> Option<Trim> {
        let v = v.max(1.0);
        if a_lat.abs() <= 0.0 {
            return self.straight_brake(v);
        }
        let kappa = a_lat.abs() / (v * v);
        let at = |p: f64, guess: Option<&Trim>| -> Option<Trim> {
            let t = self.trim(v, kappa, 0.0, Command::Brake(p), Transfer::Settled, guess)?;
            self.holdable(v, kappa, &t, Use::Corner).then_some(t)
        };
        let coast = at(0.0, held.as_ref())?;
        let bf = self.brake_front / 2.0;
        let shares = [bf, bf, 0.5 - bf, 0.5 - bf];
        let unit = self.brake_max;
        Some(search_up(0.0, coast, 1.0, at, |p, t| {
            utilization_estimate(p, t, shares, unit)
        }))
    }

    /// Straight-line braking: the brake input that stops hardest (the simulator's own force
    /// law past each wheel's first lock), among those the car stays stable at.
    pub fn straight_brake(&self, v: f64) -> Option<Trim> {
        let at = |p: f64, guess: Option<&Trim>| -> Option<Trim> {
            let t = self.trim(v, 0.0, 0.0, Command::Brake(p), Transfer::Settled, guess)?;
            self.holdable(v, 0.0, &t, Use::StraightBrake).then_some(t)
        };
        let mut best: Option<(f64, Trim)> = None;
        let mut guess: Option<Trim> = None;
        let consider = |p: f64, best: &mut Option<(f64, Trim)>, guess: &mut Option<Trim>| {
            if let Some(t) = at(p, guess.as_ref()) {
                if best.as_ref().is_none_or(|(_, b)| t.a_t < b.a_t) {
                    *best = Some((p, t));
                }
                *guess = Some(t);
            }
        };
        for k in 0..=STRAIGHT_BRAKE_GRID {
            consider(
                f64::from(k as u32) / STRAIGHT_BRAKE_GRID as f64,
                &mut best,
                &mut guess,
            );
        }
        // Refine around the best grid point (golden section on the bracket).
        if let Some((p0, _)) = best {
            let step = 1.0 / STRAIGHT_BRAKE_GRID as f64;
            let (mut lo, mut hi) = ((p0 - step).max(0.0), (p0 + step).min(1.0));
            let mut g = None;
            for _ in 0..GOLDEN_STEPS {
                let m1 = lo + 0.382 * (hi - lo);
                let m2 = lo + 0.618 * (hi - lo);
                let a1 = at(m1, g.as_ref()).map_or(f64::INFINITY, |t| t.a_t);
                let a2 = at(m2, g.as_ref()).map_or(f64::INFINITY, |t| t.a_t);
                if a1 < a2 {
                    hi = m2;
                } else {
                    lo = m1;
                }
                g = best.as_ref().map(|b| b.1);
            }
            consider(lo, &mut best, &mut guess);
            consider(0.5 * (lo + hi), &mut best, &mut guess);
        }
        best.map(|(_, t)| t)
    }
}

/// The largest `p` in `[lo, hi]` at which `at` gives a trim, from a trim at `lo`: steps to
/// `estimate` (where the trim predicts the first wheel reaches its grip, utilization being
/// close to linear in the command) while that holds, then a short bisection.
fn search_up(
    lo: f64,
    lo_t: Trim,
    hi: f64,
    at: impl Fn(f64, Option<&Trim>) -> Option<Trim>,
    estimate: impl Fn(f64, &Trim) -> f64,
) -> Trim {
    let (mut lo, mut lo_t, mut hi) = (lo, lo_t, hi);
    let mut failed = false;
    for _ in 0..ESTIMATE_STEPS {
        let e = estimate(lo, &lo_t).min(hi);
        // At the predicted limit already (a wheel at its grip, or the command's top).
        if e <= lo + ESTIMATE_DONE * (hi.abs().max(1e-9)) {
            return lo_t;
        }
        let target = lo + (e - lo) * ESTIMATE_SHARE;
        match at(target, Some(&lo_t)) {
            Some(t) => {
                lo = target;
                lo_t = t;
            }
            None => {
                hi = target;
                failed = true;
                break;
            }
        }
    }
    if !failed {
        return lo_t;
    }
    // Another limit (stability, slip, steer) came first: bisect the bracket.
    for _ in 0..LONG_BISECTION {
        let mid = 0.5 * (lo + hi);
        match at(mid, Some(&lo_t)) {
            Some(t) => {
                lo = mid;
                lo_t = t;
            }
            None => hi = mid,
        }
    }
    lo_t
}

/// The command (`p` scaled) at which the first wheel with a share of it reaches full
/// utilization, by linear extrapolation from a trim at command `p` (utilization grows in
/// proportion to the wheel's longitudinal force).
fn utilization_estimate(p: f64, t: &Trim, shares: [f64; 4], unit: f64) -> f64 {
    let mut best = f64::INFINITY;
    for (w, share) in t.out.wheels.iter().zip(shares) {
        if share <= 0.0 || w.capacity_n <= 0.0 {
            continue;
        }
        // Longitudinal room: what the friction circle leaves after the lateral force.
        let lateral = (w.fy_n / w.capacity_n).abs().min(1.0);
        let room = w.capacity_n * (1.0 - lateral * lateral).max(0.0).sqrt();
        best = best.min(room / (share * unit));
    }
    if best.is_finite() {
        best.max(p)
    } else {
        f64::INFINITY
    }
}

/// Solves the 2x2 system `m x = b`.
fn solve2(m: [[f64; 2]; 2], b: [f64; 2]) -> Option<(f64, f64)> {
    let [[a, bb], [c, d]] = m;
    let det = a * d - bb * c;
    if det.abs() < 1e-300 {
        return None;
    }
    Some(((b[0] * d - bb * b[1]) / det, (a * b[1] - c * b[0]) / det))
}

/// Solves the 3x3 system `m x = b` (Cramer's rule).
fn solve3(m: [[f64; 3]; 3], b: [f64; 3]) -> Option<[f64; 3]> {
    let det3 = |m: [[f64; 3]; 3]| {
        let [[a, bb, c], [d, e, f], [g, h, i]] = m;
        a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g)
    };
    let det = det3(m);
    if det.abs() < 1e-300 {
        return None;
    }
    let mut out = [0.0; 3];
    for (k, slot) in out.iter_mut().enumerate() {
        let mut mk = m;
        for (row, bv) in mk.iter_mut().zip(b) {
            if let Some(cell) = row.get_mut(k) {
                *cell = bv;
            }
        }
        *slot = det3(mk) / det;
    }
    Some(out)
}

/// Tan for tests and the controller's kinematic steer.
#[allow(dead_code)]
fn tan_of(x: f64) -> f64 {
    tan(x)
}
