//! Planar four-wheel vehicle dynamics: the native stepping API.
//!
//! ```
//! use sim_core::{CarSpec, CarState, Controls, Design, Ruleset, DT};
//! # let ruleset: Ruleset = serde_json::from_str(include_str!("../../../rules/paddock-gt-v1.json")).unwrap();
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

use std::cell::Cell;

use crate::car::CarSpec;
use crate::math::{atan2, clamp, cos, hypot, sin, wrap_angle};

/// Physics steps per simulated second.
pub const STEP_HZ: f64 = 240.0;

/// Fixed physics timestep, seconds: `1 / STEP_HZ`. 240 Hz is 12 steps per 20 Hz replay frame.
pub const DT: f64 = 1.0 / STEP_HZ;

/// Below this longitudinal wheel speed (m/s) the slip angle uses this value as its denominator,
/// so the tire model stays finite and stable at a standstill.
pub const LOW_SPEED_MS: f64 = 3.0;

/// Width (m/s of wheel speed) of the band around zero over which a brake goes from holding
/// against drive to opposing the wheel's motion at its full force. See PHYSICS.md section 5.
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

/// Multipliers on a car's aerodynamic drag and downforce for one step: 1 in clean air, less
/// in another car's wake.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AirScale {
    pub drag: f64,
    pub downforce: f64,
}

impl AirScale {
    /// Undisturbed air.
    pub const CLEAN: AirScale = AirScale {
        drag: 1.0,
        downforce: 1.0,
    };
}

impl Default for AirScale {
    fn default() -> Self {
        AirScale::CLEAN
    }
}

/// The dynamic state of one car. Construct with [`CarState::new`] and advance with
/// [`CarState::step`] or [`CarState::step_on`].
#[derive(Debug, Clone)]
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
    /// Body-frame acceleration of the previous step, m/s^2 (informational).
    pub ax_body: f64,
    pub ay_body: f64,
    /// Contact-patch forces (tires plus off-track drag) in the body frame, low-pass filtered
    /// with `chassis.load_transfer_time_s`. Load transfer is computed from these, N.
    pub transfer_fx_n: f64,
    pub transfer_fy_n: f64,
    /// Sliding energy dissipated by each tire so far, J.
    pub sliding_energy_j: [f64; 4],
    /// `(heading bits, sin, cos)` of the last heading whose sine and cosine were computed. A
    /// pure cache: [`CarState::heading_sin_cos`] recomputes whenever `heading` changed, so the
    /// values are always exactly `sin(heading)` and `cos(heading)`.
    trig: Cell<(u64, f64, f64)>,
}

impl PartialEq for CarState {
    /// Compares the state, not the trig cache.
    fn eq(&self, other: &Self) -> bool {
        self.x == other.x
            && self.y == other.y
            && self.heading == other.heading
            && self.vx == other.vx
            && self.vy == other.vy
            && self.yaw_rate == other.yaw_rate
            && self.gear == other.gear
            && self.shift_timer_s == other.shift_timer_s
            && self.wear == other.wear
            && self.ax_body == other.ax_body
            && self.ay_body == other.ay_body
            && self.transfer_fx_n == other.transfer_fx_n
            && self.transfer_fy_n == other.transfer_fy_n
            && self.sliding_energy_j == other.sliding_energy_j
    }
}

/// What one wheel did during a step.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WheelOutput {
    /// Vertical load, N.
    pub load_n: f64,
    /// Peak friction coefficient at this load, wear (before the step), and surface.
    pub mu: f64,
    /// Friction capacity `mu * load`, N, from the wear before the step.
    pub capacity_n: f64,
    /// Longitudinal force demanded by drive and brake before grip limits, wheel frame, N.
    pub fx_demand_n: f64,
    /// Lateral force the slip angle asks for before the friction circle, wheel frame, N.
    pub fy_demand_n: f64,
    /// `|fx_demand_n| / capacity_n`: above 1 the wheel locks or spins. 0 for an unloaded wheel.
    pub utilization: f64,
    /// 0 while gripping, rising to 1 as demand passes grip by the slide onset band.
    pub slide_fraction: f64,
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
    /// The wheel was on the track surface during the step.
    pub on_track: bool,
    /// Sliding power dissipated, W.
    pub sliding_power_w: f64,
    /// Tire wear after the step, 0-1. (`capacity_n` used the wear before the step.)
    pub wear: f64,
}

/// What the car did during a step. Accelerations are those applied during the step.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct StepOutput {
    /// Acceleration of the CG in the body frame, m/s^2 (x forward, y right): contact-patch
    /// forces plus drag at the start-of-step speed, divided by mass, before integration. The
    /// velocity update applies drag as a scale factor (PHYSICS.md section 1), so the actual
    /// change in velocity over the step differs from this by O(dt).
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
    /// Aerodynamic drag at the start of the step, N.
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

/// Wheel positions in the body frame `(forward, right)`, in wheel order.
pub fn wheel_positions(spec: &CarSpec) -> [(f64, f64); 4] {
    let (a, b, half) = (
        spec.cg_to_front_m,
        spec.cg_to_rear_m,
        spec.track_width_m / 2.0,
    );
    [(a, -half), (a, half), (-b, -half), (-b, half)]
}

/// Vertical wheel loads from PHYSICS.md section 4. Conserves load exactly: the four loads sum
/// to `m g + down_f + down_r` and none is negative.
fn wheel_loads(spec: &CarSpec, down_f: f64, down_r: f64, fx_t: f64, fy_t: f64) -> [f64; 4] {
    let m = spec.mass_kg;
    let g = spec.gravity_ms2;
    let front0 = m * g * spec.weight_front + down_f;
    let rear0 = m * g * (1.0 - spec.weight_front) + down_r;
    // Longitudinal transfer from contact-patch forces, bounded so neither axle goes negative.
    let shift = clamp(fx_t * spec.cg_height_m / spec.wheelbase_m, -rear0, front0);
    let front = front0 - shift;
    let rear = rear0 + shift;
    // Lateral transfer split by roll stiffness, each axle bounded by half its load. What one
    // axle cannot carry (its inside wheel has lifted) goes to the other up to its own bound,
    // so the roll moment is conserved while either axle can take it.
    let lateral = fy_t * spec.cg_height_m / spec.track_width_m;
    let (lim_f, lim_r) = (front / 2.0, rear / 2.0);
    let mut lat_f = clamp(lateral * spec.roll_front, -lim_f, lim_f);
    let mut lat_r = clamp(lateral * (1.0 - spec.roll_front), -lim_r, lim_r);
    let residual = lateral - lat_f - lat_r;
    if residual != 0.0 {
        let new_r = clamp(lat_r + residual, -lim_r, lim_r);
        let residual = residual - (new_r - lat_r);
        lat_r = new_r;
        lat_f = clamp(lat_f + residual, -lim_f, lim_f);
    }
    // Positive lateral force (to the right) moves load onto the left wheels.
    [
        (front / 2.0 + lat_f).max(0.0),
        (front / 2.0 - lat_f).max(0.0),
        (rear / 2.0 + lat_r).max(0.0),
        (rear / 2.0 - lat_r).max(0.0),
    ]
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
            transfer_fx_n: 0.0,
            transfer_fy_n: 0.0,
            sliding_energy_j: [0.0; 4],
            trig: Cell::new((heading.to_bits(), sin(heading), cos(heading))),
        }
    }

    /// `(sin(heading), cos(heading))`, computed once per heading. The physics step, the body
    /// velocity, the wheel positions, and the driver all need them every step.
    pub fn heading_sin_cos(&self) -> (f64, f64) {
        let bits = self.heading.to_bits();
        let (cached, s, c) = self.trig.get();
        if cached == bits {
            (s, c)
        } else {
            let (s, c) = (sin(self.heading), cos(self.heading));
            self.trig.set((bits, s, c));
            (s, c)
        }
    }

    /// Speed of the CG, m/s.
    pub fn speed_ms(&self) -> f64 {
        hypot(self.vx, self.vy)
    }

    /// Velocity in the body frame `(forward, right)`, m/s.
    pub fn body_velocity(&self) -> (f64, f64) {
        let (s, c) = self.heading_sin_cos();
        (self.vx * c + self.vy * s, -self.vx * s + self.vy * c)
    }

    /// Mean tire wear, 0-1.
    pub fn mean_wear(&self) -> f64 {
        self.wear.iter().sum::<f64>() / 4.0
    }

    /// Whether every state value is finite.
    pub fn is_finite(&self) -> bool {
        [
            self.x,
            self.y,
            self.heading,
            self.vx,
            self.vy,
            self.yaw_rate,
            self.shift_timer_s,
            self.ax_body,
            self.ay_body,
            self.transfer_fx_n,
            self.transfer_fy_n,
        ]
        .iter()
        .chain(&self.wear)
        .chain(&self.sliding_energy_j)
        .all(|v| v.is_finite())
    }

    /// World positions of the four wheels, in wheel order.
    pub fn wheel_world_positions(&self, spec: &CarSpec) -> [(f64, f64); 4] {
        let (s, c) = self.heading_sin_cos();
        wheel_positions(spec).map(|(px, py)| (self.x + px * c - py * s, self.y + px * s + py * c))
    }

    /// Advances the car by one fixed timestep [`DT`] with every wheel on the track surface.
    pub fn step(&mut self, spec: &CarSpec, controls: Controls) -> StepOutput {
        self.step_by(spec, controls, [true; 4], DT)
    }

    /// Advances by one timestep with each wheel on (`true`) or off the track surface. Off the
    /// track a tire has `off_track_grip_scale` of its grip and adds rolling drag.
    pub fn step_on(
        &mut self,
        spec: &CarSpec,
        controls: Controls,
        on_track: [bool; 4],
    ) -> StepOutput {
        self.step_by(spec, controls, on_track, DT)
    }

    /// [`CarState::step_on`] in disturbed air: drag and downforce scaled by `air` (a car in
    /// another's slipstream, PHYSICS.md section 15). [`AirScale::CLEAN`] gives exactly
    /// [`CarState::step_on`].
    pub fn step_in_air(
        &mut self,
        spec: &CarSpec,
        controls: Controls,
        on_track: [bool; 4],
        air: AirScale,
    ) -> StepOutput {
        self.step_scaled(spec, controls, on_track, DT, air)
    }

    /// Advances by `dt` seconds. Only the final, shorter step of a run uses anything but [`DT`].
    pub(crate) fn step_by(
        &mut self,
        spec: &CarSpec,
        controls: Controls,
        on_track: [bool; 4],
        dt: f64,
    ) -> StepOutput {
        self.step_scaled(spec, controls, on_track, dt, AirScale::CLEAN)
    }

    /// The step itself. Multiplying by the clean scale (exactly 1.0) changes no bits, so clean
    /// air is identical to the time-trial step.
    fn step_scaled(
        &mut self,
        spec: &CarSpec,
        controls: Controls,
        on_track: [bool; 4],
        dt: f64,
        air: AirScale,
    ) -> StepOutput {
        let controls = controls.sanitized();
        let m = spec.mass_kg;
        let (sin_h, cos_h) = self.heading_sin_cos();
        let (vxb, vyb) = (
            self.vx * cos_h + self.vy * sin_h,
            -self.vx * sin_h + self.vy * cos_h,
        );
        let speed = self.speed_ms();

        // Aero.
        let (down_f, down_r) = spec.downforce_n(speed);
        let (down_f, down_r) = (down_f * air.downforce, down_r * air.downforce);
        let drag = spec.drag_n(speed) * air.drag;

        // Vertical loads from the filtered contact-patch forces.
        let loads = wheel_loads(spec, down_f, down_r, self.transfer_fx_n, self.transfer_fy_n);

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
        // The rev limiter: drive can at most bring the car up to the gear's redline speed in
        // this step, so no step overshoots the redline.
        let to_redline = (spec.redline_speed_ms(self.gear) - road_speed).max(0.0);
        let drive_total = if shifting {
            0.0
        } else {
            (controls.throttle * spec.full_throttle_force_n(self.gear, road_speed))
                .min(m * to_redline / dt)
        };
        let brake_total = controls.brake * spec.brake_max_force_n;
        let df = spec.drive_front / 2.0;
        let bf = spec.brake_front / 2.0;
        let drive = [df, df, 0.5 - df, 0.5 - df].map(|share| drive_total * share);
        let brake = [bf, bf, 0.5 - bf, 0.5 - bf].map(|share| brake_total * share);

        let pos = wheel_positions(spec);
        let delta = controls.steer * spec.max_steer_rad;
        let (sin_d, cos_d) = (sin(delta), cos(delta));
        let mu_s = spec.tire_sliding_ratio;
        let band = spec.tire_slide_onset_band;

        let mut wheels = [WheelOutput::default(); 4];
        // Off-track surface damping per wheel: (coefficient, patch velocity, position).
        let mut surface_damping = [(0.0, 0.0, 0.0, 0.0, 0.0); 4];
        let mut fx_contact = 0.0;
        let mut fy_contact = 0.0;
        let mut yaw_moment = 0.0;
        let r = self.yaw_rate;
        for (i, out) in wheels.iter_mut().enumerate() {
            let front_wheel = i < 2;
            let (px, py) = pos.get(i).copied().unwrap_or((0.0, 0.0));
            let load = loads.get(i).copied().unwrap_or(0.0);
            let wear = self.wear.get(i).copied().unwrap_or(0.0);
            let on = on_track.get(i).copied().unwrap_or(true);
            // Contact patch velocity in the body frame, then in the wheel frame.
            let (cvx, cvy) = (vxb - r * py, vyb + r * px);
            let (sin_s, cos_s) = if front_wheel {
                (sin_d, cos_d)
            } else {
                (0.0, 1.0)
            };
            let (u, v) = (cvx * cos_s + cvy * sin_s, -cvx * sin_s + cvy * cos_s);
            let slip = atan2(v, u.abs().max(LOW_SPEED_MS));

            let surface = if on { 1.0 } else { spec.off_track_grip_scale };
            let mu = spec.tire_mu_at(load, wear) * surface;
            let cap = mu * load;
            let d_i = drive.get(i).copied().unwrap_or(0.0);
            let b_i = brake.get(i).copied().unwrap_or(0.0);
            // At rest the brake cancels drive up to its capacity (it holds the car); rolling,
            // it opposes the wheel's motion at full force. Across the fade band the two blend.
            let rolling = clamp(u.abs() / BRAKE_FADE_MS, 0.0, 1.0);
            let hold = -d_i.min(b_i);
            let oppose = if u > 0.0 {
                -b_i
            } else if u < 0.0 {
                b_i
            } else {
                0.0
            };
            let brake_force = (1.0 - rolling) * hold + rolling * oppose;
            let demand = d_i + brake_force;
            let lateral_demand = -cap * spec.tire_lateral_curve(slip);

            let utilization = if cap > 0.0 { demand.abs() / cap } else { 0.0 };
            let (fx, fy, slide, power);
            let mut locked = false;
            let mut spinning = false;
            if cap <= 0.0 {
                // Wheel in the air.
                (fx, fy, slide, power) = (0.0, 0.0, 0.0, 0.0);
            } else if utilization <= 1.0 {
                fx = demand;
                fy = lateral_demand * (1.0 - utilization * utilization).max(0.0).sqrt();
                slide = 0.0;
                power =
                    (fy * v).abs() + fx.abs() * spec.tire_peak_slip_ratio * utilization * u.abs();
            } else {
                // Past grip: blend from peak force along the wheel to sliding friction along
                // the slip direction as demand rises through the onset band.
                slide = ((utilization - 1.0) / band).min(1.0);
                let sign = demand.signum();
                let sliding = mu_s * cap;
                fx = sign * ((1.0 - slide) * cap + slide * sliding * cos(slip));
                fy = -slide * sliding * sin(slip);
                locked = brake_force != 0.0 && demand * brake_force > 0.0;
                spinning = !locked;
                // One wheel-power balance across the onset: the slip loss of the force the tire
                // delivers (as when gripping at its limit), plus, when spinning, the net demand
                // it does not deliver.
                let slip_loss = fx.abs() * spec.tire_peak_slip_ratio * u.abs();
                power = if locked {
                    // A locked tire slides at its road speed.
                    (1.0 - slide) * slip_loss + slide * hypot(fx, fy) * hypot(u, v)
                } else {
                    slip_loss + (demand.abs() - fx.abs()).max(0.0) * u.abs() + (fy * v).abs()
                };
            }
            let past_peak = slip.abs() > spec.tire_peak_slip_angle_rad;
            let new_wear = clamp(wear + spec.tire_wear_per_j * power * dt, 0.0, 1.0);
            if let Some(w) = self.wear.get_mut(i) {
                *w = new_wear;
            }
            if let Some(e) = self.sliding_energy_j.get_mut(i) {
                *e += power * dt;
            }

            // Back to the body frame (rotate by +steer), plus surface drag when off track.
            let (bx, by) = (fx * cos_s - fy * sin_s, fx * sin_s + fy * cos_s);
            if !on && load > 0.0 {
                // Surface drag: a viscous force against the patch velocity, scaled by the
                // wheel's load relative to a quarter of the car's weight. Applied after the loop,
                // once the combined damping is known.
                // At most `off_track_drag_max_g` times the wheel's share of the car's weight
                // (its load without the downforce part): the coefficient is reduced so c * V_p
                // never exceeds that.
                let weight = m * spec.gravity_ms2;
                let share = load / (weight / 4.0);
                let viscous = spec.off_track_drag_n_per_ms * share;
                let patch_speed = crate::math::hypot(cvx, cvy);
                let limit = spec.off_track_drag_max_g * load * weight / (weight + down_f + down_r);
                let c = if viscous * patch_speed > limit {
                    limit / patch_speed
                } else {
                    viscous
                };
                if let Some(slot) = surface_damping.get_mut(i) {
                    *slot = (c, cvx, cvy, px, py);
                }
            }
            fx_contact += bx;
            fy_contact += by;
            yaw_moment += px * by - py * bx;
            *out = WheelOutput {
                load_n: load,
                mu,
                capacity_n: cap,
                fx_demand_n: demand,
                fy_demand_n: lateral_demand,
                utilization,
                slide_fraction: slide,
                fx_n: fx,
                fy_n: fy,
                slip_angle_rad: slip,
                locked,
                spinning,
                sliding: locked || spinning || (past_peak && cap > 0.0),
                on_track: on,
                sliding_power_w: power,
                wear: new_wear,
            };
        }

        // Surface drag, scaled so the combined damping cannot reverse any motion in one step:
        // each wheel's damping c acts on the chassis with rate at most c (1/m + r^2/I), and the
        // sum of those rates times dt is held to at most 1.
        let rate: f64 = surface_damping
            .iter()
            .map(|(c, _, _, px, py)| c * (1.0 / m + (px * px + py * py) / spec.yaw_inertia_kgm2))
            .sum();
        let scale = if rate * dt > 1.0 {
            1.0 / (rate * dt)
        } else {
            1.0
        };
        for &(c, cvx, cvy, px, py) in &surface_damping {
            if c > 0.0 {
                let (bx, by) = (-c * scale * cvx, -c * scale * cvy);
                fx_contact += bx;
                fy_contact += by;
                yaw_moment += px * by - py * bx;
            }
        }

        // Drag acts at the CG against the velocity (reported explicitly, integrated below).
        let (drag_bx, drag_by) = if speed > 0.0 {
            (-drag * vxb / speed, -drag * vyb / speed)
        } else {
            (0.0, 0.0)
        };
        let ax_b = (fx_contact + drag_bx) / m;
        let ay_b = (fy_contact + drag_by) / m;
        let yaw_accel = yaw_moment / spec.yaw_inertia_kgm2;

        // Semi-implicit Euler in the world frame. Contact forces first, then drag as a
        // velocity scale factor, which can only shrink the speed and never reverses it.
        let (ax_w, ay_w) = (
            (fx_contact * cos_h - fy_contact * sin_h) / m,
            (fx_contact * sin_h + fy_contact * cos_h) / m,
        );
        let k = 0.5 * spec.air_density_kgm3 * spec.drag_area_m2 * air.drag;
        let drag_scale = 1.0 / (1.0 + k * speed * dt / m);
        self.vx = (self.vx + ax_w * dt) * drag_scale;
        self.vy = (self.vy + ay_w * dt) * drag_scale;
        self.yaw_rate += yaw_accel * dt;
        self.x += self.vx * dt;
        self.y += self.vy * dt;
        self.heading = wrap_angle(self.heading + self.yaw_rate * dt);
        self.ax_body = ax_b;
        self.ay_body = ay_b;
        // Load transfer follows the contact-patch forces through a first-order lag.
        let lag = dt / (spec.load_transfer_time_s + dt);
        self.transfer_fx_n += lag * (fx_contact - self.transfer_fx_n);
        self.transfer_fy_n += lag * (fy_contact - self.transfer_fy_n);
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
