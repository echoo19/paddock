//! [`CarSpec`]: the car derived from a design and the ruleset's `components` block.
//! `PHYSICS.md` gives each formula with the ruleset field it reads.

use std::f64::consts::PI;

use crate::math::{asin, atan, clamp, sin, tan};
use crate::validate::{check_ruleset, first_error_message, validate_checked};
use crate::{Design, Ruleset, SimError};

/// Order of every per-wheel array. Matches tire-mark bits 8-11 of the replay `flags` channel.
pub const WHEEL_NAMES: [&str; 4] = ["front_left", "front_right", "rear_left", "rear_right"];

pub const REDLINE_SHIFT_MARGIN: f64 = 1e-3;

const RPM_PER_RAD_S: f64 = 60.0 / (2.0 * PI);

/// SI units. Fields are public for reading; editing them gives a car the ruleset does not
/// describe.
#[derive(Debug, Clone, PartialEq)]
pub struct CarSpec {
    pub gravity_ms2: f64,
    pub air_density_kgm3: f64,

    pub mass_kg: f64,
    pub yaw_inertia_kgm2: f64,
    pub wheelbase_m: f64,
    pub track_width_m: f64,
    /// `wheelbase * (1 - weight_front)`.
    pub cg_to_front_m: f64,
    /// `wheelbase * weight_front`.
    pub cg_to_rear_m: f64,
    pub cg_height_m: f64,
    pub wheel_radius_m: f64,
    /// At full steer input.
    pub max_steer_rad: f64,
    /// Lag between tire forces and load transfer.
    pub load_transfer_time_s: f64,
    pub off_track_grip_scale: f64,
    /// N per m/s of contact patch speed.
    pub off_track_drag_n_per_ms: f64,
    /// Cap as a multiple of the wheel's load.
    pub off_track_drag_max_g: f64,
    pub track_limits_penalty_s: f64,
    /// 0-1.
    pub weight_front: f64,
    /// Front share of lateral load transfer, 0-1.
    pub roll_front: f64,

    /// `Cd*A`.
    pub drag_area_m2: f64,
    pub lift_area_front_m2: f64,
    pub lift_area_rear_m2: f64,

    /// `[rpm, torque_nm]`, ascending rpm.
    pub torque_curve: Vec<[f64; 2]>,
    pub idle_rpm: f64,
    pub redline_rpm: f64,
    pub gear_ratios: Vec<f64>,
    pub final_drive: f64,
    pub drivetrain_efficiency: f64,
    /// 0-1.
    pub drive_front: f64,
    /// No drive torque during a shift.
    pub shift_time_s: f64,
    /// See [`CarSpec::gear_for_speed`].
    pub upshift_speeds_ms: Vec<f64>,

    /// At full brake input.
    pub brake_max_force_n: f64,
    /// 0-1.
    pub brake_front: f64,

    /// Fresh tire at nominal load: `mu_peak * mu_scale`.
    pub tire_mu: f64,
    /// Load at which the load factor is 1.
    pub tire_nominal_load_n: f64,
    /// `load_sensitivity / 1000`.
    pub tire_load_sensitivity_per_n: f64,
    pub tire_load_factor_floor: f64,
    /// `wear_rate / 1e6`.
    pub tire_wear_per_j: f64,
    pub tire_grip_loss_at_full_wear: f64,
    /// Fully sliding friction as a fraction of peak.
    pub tire_sliding_ratio: f64,
    pub tire_peak_slip_angle_rad: f64,
    pub tire_peak_slip_ratio: f64,
    /// Demand above grip, as a fraction of grip, over which a tire goes from peak to sliding.
    pub tire_slide_onset_band: f64,
    /// Lateral curve factors `B` and `C`.
    pub tire_curve_b: f64,
    pub tire_curve_c: f64,
    pub tire_width_m: f64,

    // Contact and drawing rectangle (PHYSICS.md section 15): wheelbase plus overhangs, by track
    // width plus one tire width.
    pub body_front_m: f64,
    pub body_rear_m: f64,
    pub body_width_m: f64,
}

impl CarSpec {
    /// Errors with `invalid_ruleset`, or `invalid_design` carrying the first validation error.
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

    /// The design and ruleset must already be valid.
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

        let fw = design.aero.splitter_pct / 100.0;
        let rw = design.aero.rear_wing_pct / 100.0;
        let min_track = ruleset.limits.track_width_m[0];
        let drag_area_m2 = aero.body_cd_a
            + (ch.track_width_m - min_track).max(0.0) * aero.body_cd_a_per_m_track_width
            + width.cd_a
            + fw * aero.splitter_cd_a_max
            + rw * aero.rear_wing_cd_a_max;
        let cop = aero.body_cop_front_pct / 100.0;
        let lift_area_front_m2 = aero.body_cl_a * cop + fw * aero.splitter_cl_a_max;
        let lift_area_rear_m2 = aero.body_cl_a * (1.0 - cop) + rw * aero.rear_wing_cl_a_max;

        // sin(C atan(B alpha)): far-slip value sin(C pi/2) = sliding ratio, C in (1, 2), and
        // the peak sits at alpha_peak.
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

    /// Linear interpolation, flat beyond the ends. No rev limiter or idle clamp.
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

    /// Gearbox times final drive; 0 for a missing gear. Gears are 0-based throughout.
    pub fn overall_ratio(&self, gear: usize) -> f64 {
        self.gear_ratios
            .get(gear)
            .map_or(0.0, |g| g * self.final_drive)
    }

    /// Before the idle clamp.
    pub fn rpm_at(&self, gear: usize, speed_ms: f64) -> f64 {
        speed_ms.abs() / self.wheel_radius_m * self.overall_ratio(gear) * RPM_PER_RAD_S
    }

    /// `T(max(rpm, idle)) * ratio * final_drive * efficiency / wheel_radius`, 0 above the
    /// redline.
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

    /// Infinite for a missing gear. The rev limiter holds the car at or below it (PHYSICS.md
    /// section 6).
    pub fn redline_speed_ms(&self, gear: usize) -> f64 {
        let ratio = self.overall_ratio(gear);
        if ratio > 0.0 {
            self.redline_rpm / (ratio * RPM_PER_RAD_S) * self.wheel_radius_m
        } else {
            f64::INFINITY
        }
    }

    /// The number of upshift speeds at or below `speed_ms`.
    pub fn gear_for_speed(&self, speed_ms: f64) -> usize {
        self.upshift_speeds_ms
            .iter()
            .filter(|&&u| speed_ms.abs() >= u)
            .count()
    }

    pub fn policy_drive_force_n(&self, speed_ms: f64) -> f64 {
        self.full_throttle_force_n(self.gear_for_speed(speed_ms), speed_ms)
    }

    /// Entry `g`: where gear `g + 1` first gives at least gear `g`'s full-throttle force, or
    /// gear `g`'s redline speed if sooner. Solved exactly, since both forces are linear in speed
    /// between knots (torque-curve points, idle, redline). Forced non-decreasing.
    fn compute_upshift_speeds(&self) -> Vec<f64> {
        let mut out: Vec<f64> = Vec::new();
        for g in 0..self.gear_ratios.len().saturating_sub(1) {
            let v_red = self.redline_speed_ms(g);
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
            // The rev limiter holds the car just below the redline speed: shift a hair before.
            let floor = out.last().copied().unwrap_or(0.0);
            out.push(u.min(v_red * (1.0 - REDLINE_SHIFT_MARGIN)).max(floor));
        }
        out
    }

    /// Over `[idle_rpm, redline_rpm]`. Exact for the piecewise-linear curve.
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
                // On T = t0 + s (r - r0), P ~ r T(r) peaks where dP/dr = 0.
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

    /// `0.5 * rho * CdA * v^2`.
    pub fn drag_n(&self, speed_ms: f64) -> f64 {
        0.5 * self.air_density_kgm3 * self.drag_area_m2 * speed_ms * speed_ms
    }

    /// `(front, rear)`.
    pub fn downforce_n(&self, speed_ms: f64) -> (f64, f64) {
        let q = 0.5 * self.air_density_kgm3 * speed_ms * speed_ms;
        (q * self.lift_area_front_m2, q * self.lift_area_rear_m2)
    }

    /// 50 when there is no downforce.
    pub fn aero_balance_front_pct(&self) -> f64 {
        let total = self.lift_area_front_m2 + self.lift_area_rear_m2;
        if total > 0.0 {
            100.0 * self.lift_area_front_m2 / total
        } else {
            50.0
        }
    }

    /// First speed where full-throttle force in the policy's gear no longer exceeds drag
    /// (rev-limited if the top gear hits the redline first). A 0.05 m/s scan, then bisection.
    pub fn top_speed_ms(&self) -> f64 {
        let net = |v: f64| self.policy_drive_force_n(v) - self.drag_n(v);
        let step = 0.05;
        let mut lo = 0.0;
        let mut hi = step;
        // Far above any car this model can describe.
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

    /// `max(floor, 1 - sensitivity * (load - nominal))`.
    pub fn tire_load_factor(&self, load_n: f64) -> f64 {
        (1.0 - self.tire_load_sensitivity_per_n * (load_n - self.tire_nominal_load_n))
            .max(self.tire_load_factor_floor)
    }

    pub fn tire_mu_at(&self, load_n: f64, wear: f64) -> f64 {
        self.tire_mu
            * self.tire_load_factor(load_n)
            * (1.0 - self.tire_grip_loss_at_full_wear * clamp(wear, 0.0, 1.0))
    }

    /// `sin(C atan(B alpha))`: 1 at the peak slip angle, falling toward the sliding ratio.
    pub fn tire_lateral_curve(&self, slip_angle_rad: f64) -> f64 {
        sin(self.tire_curve_c * atan(self.tire_curve_b * slip_angle_rad))
    }
}
