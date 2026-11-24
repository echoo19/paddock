//! Planar four-wheel vehicle dynamics: the native stepping API.
//!
//! ```
//! use sim_core::{CarSpec, CarState, Controls, Design, Ruleset, DT};
//! # let ruleset: Ruleset = serde_json::from_str(include_str!("../../../rules/formula-a-v1.json")).unwrap();
//! # let design: Design = serde_json::from_str(include_str!("../../../schemas/examples/design.reference.json")).unwrap();
//! let spec = CarSpec::new(&design, &ruleset).unwrap();
//! // On the origin, facing +x, at rest.
//! let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 0.0);
//! for _ in 0..240 {
//!     let out = car.step(&spec, Controls { throttle: 1.0, brake: 0.0, steer: 0.0 });
//!     assert!(out.speed_ms.is_finite());
//! }
//! assert!(car.speed_ms() > 5.0); // one second of full throttle
//! assert_eq!(DT, 1.0 / 240.0);
//! ```
//!
//! Frames: world x right, y down, heading clockwise from +x. The body frame has x forward and
//! y to the car's right, so a positive body `ay` points to the right of the car. Wheels are
//! ordered front-left, front-right, rear-left, rear-right ([`crate::car::WHEEL_NAMES`]).
//! Every formula is in `PHYSICS.md`.

use crate::car::CarSpec;
use crate::math::{atan2, clamp, cos, hypot, sin, wrap_angle};

/// Physics steps per simulated second.
pub const STEP_HZ: f64 = 240.0;

/// Fixed physics timestep, seconds: `1 / STEP_HZ`. 240 Hz is 12 steps per 20 Hz replay frame.
pub const DT: f64 = 1.0 / STEP_HZ;

/// Below this longitudinal wheel speed (m/s) the slip angle uses this value as its denominator,
/// so the tire model stays finite and stable at a standstill.
pub const LOW_SPEED_MS: f64 = 3.0;

/// Brake force fades in linearly over this wheel speed (m/s) around zero, so the brakes hold a
/// stopped car without pushing it backwards.
pub const BRAKE_FADE_MS: f64 = 0.5;

/// A downshift waits until the speed is this fraction below the upshift speed into the current
/// gear, so the box does not hunt between two gears.
pub const DOWNSHIFT_MARGIN: f64 = 0.03;

/// Driver inputs. Out-of-range values are clamped and NaN counts as 0.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Controls {
    /// 0..1, fraction of full-throttle engine torque.
    pub throttle: f64,
    /// 0..1, fraction of the brake system's maximum force.
    pub brake: f64,
    /// -1..1, fraction of full lock. Positive steers right (clockwise).
    pub steer: f64,
}

impl Controls {
    fn sanitized(self) -> Controls {
        let fix = |v: f64, lo: f64| if v.is_nan() { 0.0 } else { clamp(v, lo, 1.0) };
        Controls {
            throttle: fix(self.throttle, 0.0),
            brake: fix(self.brake, 0.0),
            steer: fix(self.steer, -1.0),
        }
    }
}

/// The dynamic state of one car. Construct with [`CarState::new`] and advance with
/// [`CarState::step`].
#[derive(Debug, Clone, PartialEq)]
pub struct CarState {
    /// Position of the CG, world meters.
    pub x: f64,
    pub y: f64,
    /// Heading, rad, in (-pi, pi]. 0 along +x, positive clockwise.
    pub heading: f64,
    /// Velocity of the CG, world m/s.
    pub vx: f64,
    pub vy: f64,
    /// Yaw rate, rad/s, positive clockwise.
    pub yaw_rate: f64,
    /// Current gear, 0-based.
    pub gear: usize,
    /// Seconds of the current gear change left; no drive torque while positive.
    pub shift_timer_s: f64,
    /// Wear of each tire, 0-1, in wheel order.
    pub wear: [f64; 4],
    /// Body-frame acceleration of the previous step (m/s^2), used for load transfer.
    pub ax_body: f64,
    pub ay_body: f64,
    /// Sliding energy dissipated by each tire so far, J.
    pub sliding_energy_j: [f64; 4],
}

/// What one wheel did during a step.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WheelOutput {
    /// Vertical load, N.
    pub load_n: f64,
    /// Peak friction coefficient at this load and wear.
    pub mu: f64,
    /// Friction capacity `mu * load`, N.
    pub capacity_n: f64,
    /// Longitudinal force in the wheel's frame (forward positive), N.
    pub fx_n: f64,
    /// Lateral force in the wheel's frame (to the wheel's right positive), N.
    pub fy_n: f64,
    /// Slip angle, rad. Positive when the contact patch moves to the wheel's right.
    pub slip_angle_rad: f64,
    /// Brake demand exceeded grip.
    pub locked: bool,
    /// Drive demand exceeded grip.
    pub spinning: bool,
    /// Locked, spinning, or past the peak slip angle.
    pub sliding: bool,
    /// Sliding power dissipated, W.
    pub sliding_power_w: f64,
    /// Tire wear after the step, 0-1.
    pub wear: f64,
}

/// What the car did during a step. Accelerations are those applied during the step.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct StepOutput {
    /// Acceleration of the CG in the body frame, m/s^2 (x forward, y right).
    pub ax_body_ms2: f64,
    pub ay_body_ms2: f64,
    /// Yaw acceleration, rad/s^2.
    pub yaw_accel_rads2: f64,
    /// Speed after the step, m/s.
    pub speed_ms: f64,
    /// Gear during the step, 1-based.
    pub gear: u8,
    /// Engine speed during the step, rpm (at least idle).
    pub rpm: f64,
    /// A gear change was in progress (no drive torque).
    pub shifting: bool,
    /// Front wheel steer angle, rad.
    pub steer_rad: f64,
    /// Drive force requested at the wheels before grip limits, N.
    pub drive_force_n: f64,
    /// Brake force requested before grip limits, N.
    pub brake_force_n: f64,
    /// Aerodynamic drag, N.
    pub drag_n: f64,
    /// Downforce on the front and rear axles, N.
    pub downforce_front_n: f64,
    pub downforce_rear_n: f64,
    /// Per wheel, in wheel order.
    pub wheels: [WheelOutput; 4],
    /// Any wheel locked.
    pub lockup: bool,
    /// Any wheel spinning.
    pub wheelspin: bool,
    /// Any wheel sliding.
    pub sliding: bool,
}

impl StepOutput {
    /// Sum of tire forces in the body frame (x forward, y right), N.
    pub fn tire_force_body_n(&self) -> (f64, f64) {
        let mut fx = 0.0;
        let mut fy = 0.0;
        let delta = self.steer_rad;
        for (i, w) in self.wheels.iter().enumerate() {
            let (bx, by) = if i < 2 {
                rotate(w.fx_n, w.fy_n, delta)
            } else {
                (w.fx_n, w.fy_n)
            };
            fx += bx;
            fy += by;
        }
        (fx, fy)
    }
}

/// Rotates `(x, y)` by `angle` (positive clockwise on screen, from x toward y).
fn rotate(x: f64, y: f64, angle: f64) -> (f64, f64) {
    let (s, c) = (sin(angle), cos(angle));
    (x * c - y * s, x * s + y * c)
}

impl CarState {
    /// A car with its CG at `(x, y)`, facing `heading`, moving straight ahead at `speed_ms`,
    /// in the gear the shift policy picks for that speed, fresh tires.
    pub fn new(spec: &CarSpec, x: f64, y: f64, heading: f64, speed_ms: f64) -> CarState {
        let heading = wrap_angle(heading);
        let speed = if speed_ms.is_finite() { speed_ms } else { 0.0 };
        CarState {
            x,
            y,
            heading,
            vx: speed * cos(heading),
            vy: speed * sin(heading),
            yaw_rate: 0.0,
            gear: spec.gear_for_speed(speed),
            shift_timer_s: 0.0,
            wear: [0.0; 4],
            ax_body: 0.0,
            ay_body: 0.0,
            sliding_energy_j: [0.0; 4],
        }
    }

    /// Speed of the CG, m/s.
    pub fn speed_ms(&self) -> f64 {
        hypot(self.vx, self.vy)
    }

    /// Velocity in the body frame `(forward, right)`, m/s.
    pub fn body_velocity(&self) -> (f64, f64) {
        let (s, c) = (sin(self.heading), cos(self.heading));
        (self.vx * c + self.vy * s, -self.vx * s + self.vy * c)
    }

    /// Mean tire wear, 0-1.
    pub fn mean_wear(&self) -> f64 {
        self.wear.iter().sum::<f64>() / 4.0
    }

    /// Advances the car by one fixed timestep [`DT`].
    pub fn step(&mut self, spec: &CarSpec, controls: Controls) -> StepOutput {
        self.step_by(spec, controls, DT)
    }

    /// Advances by `dt` seconds. Only the final, shorter step of a run uses anything but [`DT`].
    pub(crate) fn step_by(&mut self, spec: &CarSpec, controls: Controls, dt: f64) -> StepOutput {
        let controls = controls.sanitized();
        let m = spec.mass_kg;
        let g = spec.gravity_ms2;
        let (sin_h, cos_h) = (sin(self.heading), cos(self.heading));
        let (vxb, vyb) = (
            self.vx * cos_h + self.vy * sin_h,
            -self.vx * sin_h + self.vy * cos_h,
        );
        let speed = self.speed_ms();

        // Aero.
        let (down_f, down_r) = spec.downforce_n(speed);
        let drag = spec.drag_n(speed);

        // Vertical loads: static + aero + longitudinal and lateral transfer (previous step).
        let static_f = m * g * spec.weight_front / 2.0;
        let static_r = m * g * (1.0 - spec.weight_front) / 2.0;
        let long = m * self.ax_body * spec.cg_height_m / spec.wheelbase_m / 2.0;
        let lat_total = m * self.ay_body * spec.cg_height_m / spec.track_width_m;
        let lat_f = lat_total * spec.roll_front;
        let lat_r = lat_total * (1.0 - spec.roll_front);
        let front = static_f + down_f / 2.0 - long;
        let rear = static_r + down_r / 2.0 + long;
        // Positive ay (acceleration to the right) moves load onto the left wheels.
        let loads = [
            (front + lat_f).max(0.0),
            (front - lat_f).max(0.0),
            (rear + lat_r).max(0.0),
            (rear - lat_r).max(0.0),
        ];

        // Gearbox.
        let road_speed = vxb.abs();
        if self.shift_timer_s <= 0.0 {
            let target = spec.gear_for_speed(road_speed);
            let shift = if target > self.gear {
                true
            } else if target < self.gear {
                let entry = self
                    .gear
                    .checked_sub(1)
                    .and_then(|g| spec.upshift_speeds_ms.get(g))
                    .copied()
                    .unwrap_or(0.0);
                road_speed < entry * (1.0 - DOWNSHIFT_MARGIN)
            } else {
                false
            };
            if shift {
                self.gear = target;
                self.shift_timer_s = spec.shift_time_s;
            }
        }
        let shifting = self.shift_timer_s > 0.0;
        let raw_rpm = spec.rpm_at(self.gear, road_speed);
        let drive_total = if shifting {
            0.0
        } else {
            controls.throttle * spec.full_throttle_force_n(self.gear, road_speed)
        };
        let brake_total = controls.brake * spec.brake_max_force_n;
        let drive = [
            drive_total * spec.drive_front / 2.0,
            drive_total * spec.drive_front / 2.0,
            drive_total * (1.0 - spec.drive_front) / 2.0,
            drive_total * (1.0 - spec.drive_front) / 2.0,
        ];
        let brake = [
            brake_total * spec.brake_front / 2.0,
            brake_total * spec.brake_front / 2.0,
            brake_total * (1.0 - spec.brake_front) / 2.0,
            brake_total * (1.0 - spec.brake_front) / 2.0,
        ];

        // Wheel positions in the body frame.
        let (a, b, half) = (
            spec.cg_to_front_m,
            spec.cg_to_rear_m,
            spec.track_width_m / 2.0,
        );
        let pos = [(a, -half), (a, half), (-b, -half), (-b, half)];
        let delta = controls.steer * spec.max_steer_rad;
        let (sin_d, cos_d) = (sin(delta), cos(delta));

        let mut wheels = [WheelOutput::default(); 4];
        let mut fx_body = 0.0;
        let mut fy_body = 0.0;
        let mut yaw_moment = 0.0;
        let r = self.yaw_rate;
        for (i, out) in wheels.iter_mut().enumerate() {
            let front_wheel = i < 2;
            let (px, py) = pos.get(i).copied().unwrap_or((0.0, 0.0));
            let load = loads.get(i).copied().unwrap_or(0.0);
            let wear = self.wear.get(i).copied().unwrap_or(0.0);
            // Contact patch velocity in the body frame, then in the wheel frame.
            let (cvx, cvy) = (vxb - r * py, vyb + r * px);
            let (sin_s, cos_s) = if front_wheel {
                (sin_d, cos_d)
            } else {
                (0.0, 1.0)
            };
            // Into the wheel frame (rotate by -steer).
            let (wvx, wvy) = (cvx * cos_s + cvy * sin_s, -cvx * sin_s + cvy * cos_s);
            let slip = atan2(wvy, wvx.abs().max(LOW_SPEED_MS));

            let mu = spec.tire_mu_at(load, wear);
            let cap = mu * load;
            let brake_i = brake.get(i).copied().unwrap_or(0.0);
            let drive_i = drive.get(i).copied().unwrap_or(0.0);
            let brake_dir = clamp(wvx / BRAKE_FADE_MS, -1.0, 1.0);
            let demand = drive_i - brake_i * brake_dir;

            let (fx, fy, locked, spinning, power);
            if cap <= 0.0 {
                // Wheel in the air.
                (fx, fy, locked, spinning, power) = (0.0, 0.0, false, false, 0.0);
            } else if demand.abs() <= cap {
                let u = demand / cap;
                fx = demand;
                fy = -cap * spec.tire_lateral_curve(slip) * (1.0 - u * u).max(0.0).sqrt();
                locked = false;
                spinning = false;
                power =
                    (fy * wvy).abs() + fx.abs() * spec.tire_peak_slip_ratio * u.abs() * wvx.abs();
            } else {
                // Saturated: the tire slides at the sliding friction, its force along the
                // slip direction, which leaves it almost no lateral grip.
                let slide = spec.tire_sliding_ratio * cap;
                fx = demand.signum() * slide * cos(slip);
                fy = -slide * sin(slip);
                locked = brake_i * brake_dir.abs() > drive_i;
                spinning = !locked;
                power = slide * hypot(wvx, wvy);
            }
            let past_peak = slip.abs() > spec.tire_peak_slip_angle_rad;
            let new_wear = clamp(wear + spec.tire_wear_per_j * power * dt, 0.0, 1.0);
            if let Some(w) = self.wear.get_mut(i) {
                *w = new_wear;
            }
            if let Some(e) = self.sliding_energy_j.get_mut(i) {
                *e += power * dt;
            }

            // Back to the body frame (rotate by +steer).
            let (bx, by) = (fx * cos_s - fy * sin_s, fx * sin_s + fy * cos_s);
            fx_body += bx;
            fy_body += by;
            yaw_moment += px * by - py * bx;
            *out = WheelOutput {
                load_n: load,
                mu,
                capacity_n: cap,
                fx_n: fx,
                fy_n: fy,
                slip_angle_rad: slip,
                locked,
                spinning,
                sliding: locked || spinning || (past_peak && cap > 0.0),
                sliding_power_w: power,
                wear: new_wear,
            };
        }

        // Drag acts against the velocity.
        let (drag_bx, drag_by) = if speed > 0.0 {
            (-drag * vxb / speed, -drag * vyb / speed)
        } else {
            (0.0, 0.0)
        };
        let ax_b = (fx_body + drag_bx) / m;
        let ay_b = (fy_body + drag_by) / m;
        let yaw_accel = yaw_moment / spec.yaw_inertia_kgm2;

        // Semi-implicit Euler in the world frame.
        let (ax_w, ay_w) = (ax_b * cos_h - ay_b * sin_h, ax_b * sin_h + ay_b * cos_h);
        self.vx += ax_w * dt;
        self.vy += ay_w * dt;
        self.yaw_rate += yaw_accel * dt;
        self.x += self.vx * dt;
        self.y += self.vy * dt;
        self.heading = wrap_angle(self.heading + self.yaw_rate * dt);
        self.ax_body = ax_b;
        self.ay_body = ay_b;
        let gear_during_step = self.gear;
        if self.shift_timer_s > 0.0 {
            self.shift_timer_s = (self.shift_timer_s - dt).max(0.0);
        }

        StepOutput {
            ax_body_ms2: ax_b,
            ay_body_ms2: ay_b,
            yaw_accel_rads2: yaw_accel,
            speed_ms: self.speed_ms(),
            gear: u8::try_from(gear_during_step + 1).unwrap_or(u8::MAX),
            rpm: raw_rpm.max(spec.idle_rpm),
            shifting,
            steer_rad: delta,
            drive_force_n: drive_total,
            brake_force_n: brake_total,
            drag_n: drag,
            downforce_front_n: down_f,
            downforce_rear_n: down_r,
            lockup: wheels.iter().any(|w| w.locked),
            wheelspin: wheels.iter().any(|w| w.spinning),
            sliding: wheels.iter().any(|w| w.sliding),
            wheels,
        }
    }
}
