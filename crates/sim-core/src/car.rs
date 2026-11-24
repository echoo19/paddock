//! The car model derived from a design and a ruleset: [`CarSpec`].
//!
//! Every number here is read from the ruleset's `components` block or computed from the design.
//! `PHYSICS.md` in this crate writes each formula out with the ruleset field it reads.

use std::f64::consts::PI;

use crate::math::{asin, atan, clamp, sin, tan};
use crate::validate::{check_ruleset, first_error_message, validate_checked};
use crate::{Design, Ruleset, SimError};

/// Wheel order used by every per-wheel array: front-left, front-right, rear-left, rear-right.
/// Matches the tire-mark bits 8-11 of the replay `flags` channel.
pub const WHEEL_NAMES: [&str; 4] = ["front_left", "front_right", "rear_left", "rear_right"];

/// A gear whose upshift point is the redline shifts this fraction below the redline speed.
pub const REDLINE_SHIFT_MARGIN: f64 = 1e-3;

/// Revolutions per minute per radian per second.
const RPM_PER_RAD_S: f64 = 60.0 / (2.0 * PI);

/// Everything the physics needs about one car, derived once from a design and a ruleset.
///
/// Build it with [`CarSpec::new`], which validates the design first. All fields are SI and
/// public for reading; changing them by hand gives a car the ruleset does not describe.
#[derive(Debug, Clone, PartialEq)]
pub struct CarSpec {
    // Environment
    /// `components.environment.gravity_ms2`.
    pub gravity_ms2: f64,
    /// `components.environment.air_density_kgm3`.
    pub air_density_kgm3: f64,

    // Mass and geometry
    /// Total mass, kg (see PHYSICS.md, "Mass").
    pub mass_kg: f64,
    /// Yaw moment of inertia, kg m^2.
    pub yaw_inertia_kgm2: f64,
    pub wheelbase_m: f64,
    pub track_width_m: f64,
    /// Distance from the CG forward to the front axle: `wheelbase * (1 - weight_front)`.
    pub cg_to_front_m: f64,
    /// Distance from the CG back to the rear axle: `wheelbase * weight_front`.
    pub cg_to_rear_m: f64,
    /// `components.chassis.cg_height_m`.
    pub cg_height_m: f64,
    /// `components.chassis.wheel_radius_m`.
    pub wheel_radius_m: f64,
    /// Front wheel angle at full steer input, rad.
    pub max_steer_rad: f64,
    /// Time constant of the lag between tire forces and load transfer, s.
    pub load_transfer_time_s: f64,
    /// Friction multiplier for a tire outside the track edges.
    pub off_track_grip_scale: f64,
    /// Rolling drag of a tire outside the track edges, N per m/s of contact patch speed.
    pub off_track_drag_n_per_ms: f64,
    /// Most rolling drag of a tire outside the track edges, as a multiple of its load.
    pub off_track_drag_max_g: f64,
    /// Time added for each track-limits excursion, s.
    pub track_limits_penalty_s: f64,
    /// Static weight on the front axle, fraction 0-1.
    pub weight_front: f64,
    /// Share of lateral load transfer taken by the front axle, fraction 0-1.
    pub roll_front: f64,

    // Aero
    /// Drag area `Cd*A`, m^2.
    pub drag_area_m2: f64,
    /// Downforce area acting on the front axle, m^2.
    pub lift_area_front_m2: f64,
    /// Downforce area acting on the rear axle, m^2.
    pub lift_area_rear_m2: f64,

    // Powertrain
    /// `[rpm, torque_nm]`, ascending rpm.
    pub torque_curve: Vec<[f64; 2]>,
    pub idle_rpm: f64,
    pub redline_rpm: f64,
    /// Gearbox ratios, first gear first.
    pub gear_ratios: Vec<f64>,
    pub final_drive: f64,
    /// Drivetrain efficiency, fraction of engine torque reaching the wheels.
    pub drivetrain_efficiency: f64,
    /// Share of drive torque sent to the front axle, fraction 0-1.
    pub drive_front: f64,
    /// Seconds with no drive torque during each gear change.
    pub shift_time_s: f64,
    /// Speed (m/s) at which the shift policy leaves each gear but the last for the next one.
    /// See [`CarSpec::gear_for_speed`].
    pub upshift_speeds_ms: Vec<f64>,

    // Brakes
    /// Total brake force at full brake input, N.
    pub brake_max_force_n: f64,
    /// Share of brake force on the front axle, fraction 0-1.
    pub brake_front: f64,

    // Tires
    /// Friction coefficient of a fresh tire at nominal load: `mu_peak * mu_scale`.
    pub tire_mu: f64,
    /// Load per tire at which the load factor is 1, N.
    pub tire_nominal_load_n: f64,
    /// Fractional friction change per newton away from nominal (`load_sensitivity / 1000`).
    pub tire_load_sensitivity_per_n: f64,
    /// Lower bound on the load factor.
    pub tire_load_factor_floor: f64,
    /// Wear added per joule of sliding energy (`wear_rate / 1e6`).
    pub tire_wear_per_j: f64,
    /// Fraction of grip lost at wear 1.
    pub tire_grip_loss_at_full_wear: f64,
    /// Friction of a fully sliding tire as a fraction of peak.
    pub tire_sliding_ratio: f64,
    /// Slip angle of peak lateral force, rad.
    pub tire_peak_slip_angle_rad: f64,
    /// Longitudinal slip ratio at peak force.
    pub tire_peak_slip_ratio: f64,
    /// Demand above grip, as a fraction of grip, over which a tire goes from peak to sliding.
    pub tire_slide_onset_band: f64,
    /// Lateral curve stiffness factor `B`.
    pub tire_curve_b: f64,
    /// Lateral curve shape factor `C`.
    pub tire_curve_c: f64,
    /// Tire width, m (for drawing).
    pub tire_width_m: f64,

    // Body (PHYSICS.md section 15): the rectangle used for car-to-car contact and drawn by the
    // replay viewer. Length is the wheelbase plus `components.racing` front and rear overhangs;
    // width is the track width plus one tire width (the outer edges of the tires).
    /// CG to the front of the body, m: `cg_to_front_m + front_overhang_m`.
    pub body_front_m: f64,
    /// CG to the back of the body, m: `cg_to_rear_m + rear_overhang_m`.
    pub body_rear_m: f64,
    /// Body width, m: `track_width_m + tire_width_m`.
    pub body_width_m: f64,
}

impl CarSpec {
    /// Builds the car for `design` under `ruleset`.
    ///
    /// Errors: `invalid_ruleset` if the ruleset fails its sanity checks, `invalid_design` (with
    /// the first validation error, `"<json pointer>: <message>"`) if the design is invalid.
    pub fn new(design: &Design, ruleset: &Ruleset) -> Result<CarSpec, SimError> {
        check_ruleset(ruleset)?;
        let value = serde_json::to_value(design)
            .map_err(|err| SimError::internal(format!("cannot serialize design: {err}")))?;
        let result = validate_checked(&value, ruleset);
        if let Some(message) = first_error_message(&result) {
            return Err(SimError::invalid_design(message));
        }
        Ok(CarSpec::build(design, ruleset))
    }

    /// Builds the car without validating. The design and ruleset must already be valid.
    pub(crate) fn build(design: &Design, ruleset: &Ruleset) -> CarSpec {
        let comp = &ruleset.components;
        let ch = &design.chassis;
        let pt = &design.powertrain;
        let engine_index = usize::from(pt.engine_tier).saturating_sub(1);
        let brake_index = usize::from(design.brakes.size_tier).saturating_sub(1);
        // Validated designs index inside both arrays; the fallbacks only keep this panic-free.
        let engine = comp.engines.get(engine_index).unwrap_or(&comp.engines[0]);
        let brake = comp.brakes.get(brake_index).unwrap_or(&comp.brakes[0]);
        let drivetrain = comp.drivetrains.get(pt.drivetrain);
        let compound = comp.tire_compounds.get(design.tires.compound);
        let width = comp.tire_widths.get(design.tires.width);
        let aero = &comp.aero;
        let tm = &comp.tire_model;
        let racing = comp.racing();

        let mass_kg = comp.chassis.base_mass_kg
            + ch.wheelbase_m * comp.chassis.mass_per_m_wheelbase_kg
            + ch.track_width_m * comp.chassis.mass_per_m_track_width_kg
            + engine.mass_kg
            + drivetrain.mass_kg
            + width.mass_kg
            + brake.mass_kg
            + pt.gear_ratios.len() as f64 * comp.gearbox.mass_per_gear_kg;

        let weight_front = ch.weight_dist_front_pct / 100.0;
        let yaw_inertia_kgm2 = comp.chassis.yaw_inertia_factor
            * mass_kg
            * (ch.wheelbase_m * ch.wheelbase_m + ch.track_width_m * ch.track_width_m)
            / 12.0;

        let fw = design.aero.front_wing_pct / 100.0;
        let rw = design.aero.rear_wing_pct / 100.0;
        let min_track = ruleset.limits.track_width_m[0];
        let drag_area_m2 = aero.body_cd_a
            + (ch.track_width_m - min_track).max(0.0) * aero.body_cd_a_per_m_track_width
            + width.cd_a
            + fw * aero.front_wing_cd_a_max
            + rw * aero.rear_wing_cd_a_max;
        let cop = aero.body_cop_front_pct / 100.0;
        let lift_area_front_m2 = aero.body_cl_a * cop + fw * aero.front_wing_cl_a_max;
        let lift_area_rear_m2 = aero.body_cl_a * (1.0 - cop) + rw * aero.rear_wing_cl_a_max;

        // Lateral curve sin(C atan(B alpha)): its far-slip value is sin(C pi/2) = sliding ratio
        // with C in (1, 2), and its peak (C atan(B alpha_peak) = pi/2) sits at alpha_peak.
        let sliding = clamp(tm.sliding_mu_ratio, 1e-6, 1.0 - 1e-9);
        let tire_curve_c = 2.0 - (2.0 / PI) * asin(sliding);
        let tire_curve_b = tan(PI / (2.0 * tire_curve_c)) / tm.peak_slip_angle_rad;

        let mut spec = CarSpec {
            gravity_ms2: comp.environment.gravity_ms2,
            air_density_kgm3: comp.environment.air_density_kgm3,
            mass_kg,
            yaw_inertia_kgm2,
            wheelbase_m: ch.wheelbase_m,
            track_width_m: ch.track_width_m,
            cg_to_front_m: ch.wheelbase_m * (1.0 - weight_front),
            cg_to_rear_m: ch.wheelbase_m * weight_front,
            cg_height_m: comp.chassis.cg_height_m,
            wheel_radius_m: comp.chassis.wheel_radius_m,
            max_steer_rad: comp.chassis.max_steer_rad,
            load_transfer_time_s: comp.chassis.load_transfer_time_s,
            off_track_grip_scale: comp.environment.off_track_grip_scale,
            off_track_drag_n_per_ms: comp.environment.off_track_drag_n_per_ms,
            off_track_drag_max_g: comp.environment.off_track_drag_max_g,
            track_limits_penalty_s: comp.environment.track_limits_penalty_s,
            weight_front,
            roll_front: ch.roll_stiffness_front_pct / 100.0,
            drag_area_m2,
            lift_area_front_m2,
            lift_area_rear_m2,
            torque_curve: engine.torque_curve.clone(),
            idle_rpm: engine.idle_rpm,
            redline_rpm: engine.redline_rpm,
            gear_ratios: pt.gear_ratios.clone(),
            final_drive: pt.final_drive,
            drivetrain_efficiency: drivetrain.efficiency,
            drive_front: drivetrain.front_torque_pct / 100.0,
            shift_time_s: comp.gearbox.shift_time_s,
            brake_max_force_n: brake.max_force_n,
            brake_front: design.brakes.bias_front_pct / 100.0,
            tire_mu: compound.mu_peak * width.mu_scale,
            tire_nominal_load_n: width.nominal_load_n,
            tire_load_sensitivity_per_n: width.load_sensitivity / 1000.0,
            tire_load_factor_floor: tm.load_factor_floor,
            tire_wear_per_j: compound.wear_rate / 1e6,
            tire_grip_loss_at_full_wear: compound.grip_loss_at_full_wear,
            tire_sliding_ratio: tm.sliding_mu_ratio,
            tire_peak_slip_angle_rad: tm.peak_slip_angle_rad,
            tire_peak_slip_ratio: tm.peak_slip_ratio,
            tire_slide_onset_band: tm.slide_onset_band,
            tire_curve_b,
            tire_curve_c,
            tire_width_m: width.width_m,
            body_front_m: ch.wheelbase_m * (1.0 - weight_front) + racing.front_overhang_m,
            body_rear_m: ch.wheelbase_m * weight_front + racing.rear_overhang_m,
            body_width_m: ch.track_width_m + width.width_m,
            upshift_speeds_ms: Vec::new(),
        };
        spec.upshift_speeds_ms = spec.compute_upshift_speeds();
        spec
    }

    // -----------------------------------------------------------------------------------------
    // Engine and gearing
    // -----------------------------------------------------------------------------------------

    /// Engine torque (N m) at `rpm` from the torque curve, linearly interpolated and held flat
    /// beyond its first and last points. Does not apply the rev limiter or idle clamp.
    pub fn curve_torque_nm(&self, rpm: f64) -> f64 {
        let mut prev: Option<[f64; 2]> = None;
        for &[r1, t1] in &self.torque_curve {
            if rpm <= r1 {
                return match prev {
                    None => t1,
                    Some([r0, t0]) => t0 + (t1 - t0) * (rpm - r0) / (r1 - r0),
                };
            }
            prev = Some([r1, t1]);
        }
        prev.map_or(0.0, |[_, t]| t)
    }

    /// Overall ratio (gearbox times final drive) of `gear` (0-based). 0 for a missing gear.
    pub fn overall_ratio(&self, gear: usize) -> f64 {
        self.gear_ratios
            .get(gear)
            .map_or(0.0, |g| g * self.final_drive)
    }

    /// Engine rpm turning the wheels at `speed_ms` in `gear` (0-based), before the idle clamp.
    pub fn rpm_at(&self, gear: usize, speed_ms: f64) -> f64 {
        speed_ms.abs() / self.wheel_radius_m * self.overall_ratio(gear) * RPM_PER_RAD_S
    }

    /// Total drive force at the wheels (N) at full throttle in `gear` (0-based) at `speed_ms`.
    ///
    /// `T(max(rpm, idle)) * ratio * final_drive * efficiency / wheel_radius`, and 0 above the
    /// redline. In a step the rev limiter also bounds drive so the car cannot pass the redline
    /// speed (`CarState::step`).
    pub fn full_throttle_force_n(&self, gear: usize, speed_ms: f64) -> f64 {
        let rpm = self.rpm_at(gear, speed_ms);
        if rpm > self.redline_rpm {
            return 0.0;
        }
        self.curve_torque_nm(rpm.max(self.idle_rpm))
            * self.overall_ratio(gear)
            * self.drivetrain_efficiency
            / self.wheel_radius_m
    }

    /// Road speed at which `gear` (0-based) reaches the redline, m/s (infinite for a missing
    /// gear). The rev limiter keeps the car at or below it (PHYSICS.md section 6).
    pub fn redline_speed_ms(&self, gear: usize) -> f64 {
        let ratio = self.overall_ratio(gear);
        if ratio > 0.0 {
            self.redline_rpm / (ratio * RPM_PER_RAD_S) * self.wheel_radius_m
        } else {
            f64::INFINITY
        }
    }

    /// The gear (0-based) the shift policy wants at `speed_ms` when accelerating: the number
    /// of upshift speeds at or below `speed_ms`.
    pub fn gear_for_speed(&self, speed_ms: f64) -> usize {
        self.upshift_speeds_ms
            .iter()
            .filter(|&&u| speed_ms.abs() >= u)
            .count()
    }

    /// Full-throttle drive force in the gear the shift policy picks at `speed_ms`, N.
    pub fn policy_drive_force_n(&self, speed_ms: f64) -> f64 {
        self.full_throttle_force_n(self.gear_for_speed(speed_ms), speed_ms)
    }

    /// Upshift speeds: entry `g` is the speed at which gear `g + 1` (0-based) starts giving at
    /// least as much full-throttle force as gear `g`, or gear `g`'s redline speed if that comes
    /// first. Solved exactly: between the speeds where either gear meets a torque-curve point,
    /// idle, or the redline, both forces are linear in speed. Forced non-decreasing.
    fn compute_upshift_speeds(&self) -> Vec<f64> {
        let mut out: Vec<f64> = Vec::new();
        for g in 0..self.gear_ratios.len().saturating_sub(1) {
            let v_red = self.redline_speed_ms(g);
            // Between these speeds both gears' forces are linear in speed: the torque curve's
            // breakpoints, the idle clamp, and the redline, seen from either gear.
            let mut knots: Vec<f64> = Vec::new();
            for gear in [g, g + 1] {
                let per_rpm = self.redline_speed_ms(gear) / self.redline_rpm;
                for rpm in self
                    .torque_curve
                    .iter()
                    .map(|p| p[0])
                    .chain([self.idle_rpm, self.redline_rpm])
                {
                    let v = rpm * per_rpm;
                    if v > 0.0 && v <= v_red {
                        knots.push(v);
                    }
                }
            }
            knots.push(v_red);
            knots.sort_by(f64::total_cmp);
            knots.dedup();
            let gap =
                |v: f64| self.full_throttle_force_n(g + 1, v) - self.full_throttle_force_n(g, v);
            let mut u = v_red;
            let mut previous: Option<(f64, f64)> = None;
            for &v in &knots {
                let d = gap(v);
                if d >= 0.0 && self.full_throttle_force_n(g, v) > 0.0 {
                    u = match previous {
                        Some((v0, d0)) if d0 < 0.0 => v0 + (v - v0) * (-d0) / (d - d0),
                        _ => v,
                    };
                    break;
                }
                previous = Some((v, d));
            }
            // The rev limiter holds the car just below the redline speed, so a gear whose limit
            // is the redline itself hands over a hair before it.
            let floor = out.last().copied().unwrap_or(0.0);
            out.push(u.min(v_red * (1.0 - REDLINE_SHIFT_MARGIN)).max(floor));
        }
        out
    }

    /// Peak engine power over `[idle_rpm, redline_rpm]`, W. Exact for the piecewise-linear curve.
    pub fn peak_power_w(&self) -> f64 {
        let power = |rpm: f64| self.curve_torque_nm(rpm) * rpm / RPM_PER_RAD_S;
        let (lo, hi) = (self.idle_rpm, self.redline_rpm);
        let mut best = power(lo).max(power(hi));
        let mut prev: Option<[f64; 2]> = None;
        for &[r1, t1] in &self.torque_curve {
            if r1 > lo && r1 < hi {
                best = best.max(power(r1));
            }
            if let Some([r0, t0]) = prev {
                // On a segment T = t0 + s (r - r0), P ~ r T(r) peaks where dP/dr = 0.
                let s = (t1 - t0) / (r1 - r0);
                if s < 0.0 {
                    let r = (s * r0 - t0) / (2.0 * s);
                    if r > r0.max(lo) && r < r1.min(hi) {
                        best = best.max(power(r));
                    }
                }
            }
            prev = Some([r1, t1]);
        }
        best
    }

    // -----------------------------------------------------------------------------------------
    // Aero
    // -----------------------------------------------------------------------------------------

    /// Aerodynamic drag at `speed_ms`, N: `0.5 * rho * CdA * v^2`.
    pub fn drag_n(&self, speed_ms: f64) -> f64 {
        0.5 * self.air_density_kgm3 * self.drag_area_m2 * speed_ms * speed_ms
    }

    /// Downforce on the (front, rear) axle at `speed_ms`, N.
    pub fn downforce_n(&self, speed_ms: f64) -> (f64, f64) {
        let q = 0.5 * self.air_density_kgm3 * speed_ms * speed_ms;
        (q * self.lift_area_front_m2, q * self.lift_area_rear_m2)
    }

    /// Front share of total downforce, percent. The body's split when there is no downforce.
    pub fn aero_balance_front_pct(&self) -> f64 {
        let total = self.lift_area_front_m2 + self.lift_area_rear_m2;
        if total > 0.0 {
            100.0 * self.lift_area_front_m2 / total
        } else {
            50.0
        }
    }

    /// Top speed from a standing start on a flat straight, m/s: the first speed at which the
    /// full-throttle force in the policy's gear ([`CarSpec::gear_for_speed`]) no longer
    /// exceeds drag. Rev-limited if the top gear hits
    /// the redline first. Found by a 0.05 m/s scan and 60 bisection steps.
    pub fn top_speed_ms(&self) -> f64 {
        let net = |v: f64| self.policy_drive_force_n(v) - self.drag_n(v);
        let step = 0.05;
        let mut lo = 0.0;
        let mut hi = step;
        // 2000 m/s is far above any car this model can describe; stop there regardless.
        while hi < 2000.0 && net(hi) > 0.0 {
            lo = hi;
            hi += step;
        }
        if net(hi) > 0.0 {
            return hi;
        }
        for _ in 0..60 {
            let mid = 0.5 * (lo + hi);
            if net(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    }

    // -----------------------------------------------------------------------------------------
    // Tires
    // -----------------------------------------------------------------------------------------

    /// Load factor on a tire's friction at vertical load `load_n`:
    /// `max(floor, 1 - sensitivity * (load - nominal))`.
    pub fn tire_load_factor(&self, load_n: f64) -> f64 {
        (1.0 - self.tire_load_sensitivity_per_n * (load_n - self.tire_nominal_load_n))
            .max(self.tire_load_factor_floor)
    }

    /// Peak friction coefficient of a tire at `load_n` with `wear` (0-1).
    pub fn tire_mu_at(&self, load_n: f64, wear: f64) -> f64 {
        self.tire_mu
            * self.tire_load_factor(load_n)
            * (1.0 - self.tire_grip_loss_at_full_wear * clamp(wear, 0.0, 1.0))
    }

    /// Normalized lateral curve `sin(C atan(B alpha))`: 1 at the peak slip angle, falling
    /// toward the sliding ratio beyond it. Odd in `alpha`.
    pub fn tire_lateral_curve(&self, slip_angle_rad: f64) -> f64 {
        sin(self.tire_curve_c * atan(self.tire_curve_b * slip_angle_rad))
    }
}
