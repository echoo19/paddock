//! Shared helpers for the gate 1 suites: an independent closed-form model of a car computed
//! straight from `rules/paddock-gt-v1.json` and a design (SPEC.md "Car design and regulations",
//! `crates/sim-core/PHYSICS.md` sections 2 to 8), a seeded RNG, and design builders.
//!
//! Nothing here calls a sim-core helper to get a prediction. sim-core is used only to build a
//! `CarSpec` and step a `CarState`, which is how the tests drive the simulated car.

#![allow(dead_code)]

pub mod timing;

use serde_json::{Value, json};
use sim_core::{CarSpec, Design, Ruleset};
use sim_gates::read_json;

pub const RULESET: &str = "paddock-gt-v1";

/// The ruleset as raw JSON. The model reads every number from here by JSON pointer.
pub fn rules_json() -> Value {
    read_json(format!("rules/{RULESET}.json"))
}

/// The ruleset as the simulator's typed struct, only for passing to `CarSpec::new`.
pub fn rules_typed() -> Ruleset {
    sim_gates::ruleset(RULESET)
}

pub fn num(v: &Value, pointer: &str) -> f64 {
    v.pointer(pointer)
        .and_then(Value::as_f64)
        .unwrap_or_else(|| panic!("missing number at {pointer}"))
}

/// A mid-range valid design. Callers override fields with [`set`].
pub fn base_design() -> Value {
    json!({
        "ruleset": RULESET,
        "chassis": {
            "wheelbase_m": 2.7,
            "track_width_m": 1.75,
            "weight_dist_front_pct": 47,
            "roll_stiffness_front_pct": 50
        },
        "powertrain": {
            "engine_tier": 3,
            "drivetrain": "RWD",
            "gear_ratios": [3.2, 2.3, 1.75, 1.4, 1.15, 0.95],
            "final_drive": 3.8
        },
        "aero": { "splitter_pct": 0, "rear_wing_pct": 0 },
        "tires": { "compound": "medium", "width": "standard" },
        "brakes": { "size_tier": 2, "bias_front_pct": 60 }
    })
}

/// Sets `design[pointer] = value` (the parent object must exist).
pub fn set(design: &mut Value, pointer: &str, value: Value) {
    *design
        .pointer_mut(pointer)
        .unwrap_or_else(|| panic!("no field {pointer} in design")) = value;
}

pub fn typed_design(design: &Value) -> Design {
    serde_json::from_value(design.clone())
        .unwrap_or_else(|err| panic!("design does not parse: {err}\n{design}"))
}

pub fn car_spec(design: &Value) -> CarSpec {
    CarSpec::new(&typed_design(design), &rules_typed())
        .unwrap_or_else(|err| panic!("CarSpec::new rejected the design: {err:?}\n{design}"))
}

/// Id of the test-only zero-lift variant of the ruleset.
pub const ZERO_LIFT: &str = "paddock-gt-v1-zero-lift";

/// A test-only variant of paddock-gt-v1 with no body lift (`aero.body_cl_a = 0`) under its own
/// id (SIM_API.md: a changed ruleset ships under a new id). With the splitter and wing at 0 a car on it
/// has no downforce at all, which is the "without downforce" cornering case.
pub fn rules_json_zero_lift() -> Value {
    let mut rules = rules_json();
    rules["id"] = json!(ZERO_LIFT);
    rules["name"] = json!("Paddock GT v1, zero lift (test variant)");
    rules["components"]["aero"]["body_cl_a"] = json!(0.0);
    rules
}

/// `CarSpec` for a design under an arbitrary ruleset document.
pub fn car_spec_with(design: &Value, rules: &Value) -> CarSpec {
    let typed: Ruleset = serde_json::from_value(rules.clone()).expect("ruleset parses");
    CarSpec::new(&typed_design(design), &typed)
        .unwrap_or_else(|err| panic!("CarSpec::new rejected the design: {err:?}\n{design}"))
}

/// Runs the simulator's own validator under an arbitrary ruleset document.
pub fn validate_with(design: &Value, rules: &Value) -> Value {
    let typed: Ruleset = serde_json::from_value(rules.clone()).expect("ruleset parses");
    let result = sim_core::api::validate_design(design, &typed)
        .unwrap_or_else(|err| panic!("validate_design failed: {err:?}"));
    serde_json::to_value(result).expect("serialize ValidationResult")
}

/// Runs the simulator's own validator and returns its result as JSON.
pub fn validate(design: &Value) -> Value {
    let result = sim_core::api::validate_design(design, &rules_typed())
        .unwrap_or_else(|err| panic!("validate_design failed: {err:?}"));
    serde_json::to_value(result).expect("serialize ValidationResult")
}

// -------------------------------------------------------------------------------------------
// Independent model
// -------------------------------------------------------------------------------------------

/// Every number the closed-form predictions need, computed from the ruleset JSON and design.
#[derive(Debug, Clone)]
pub struct Model {
    pub m: f64,
    pub g: f64,
    pub rho: f64,
    pub wheelbase: f64,
    pub track: f64,
    pub h: f64,
    pub r_wheel: f64,
    pub wd: f64,
    /// CG to front axle and CG to rear axle.
    pub a: f64,
    pub b: f64,
    pub phi_f: f64,
    pub cda: f64,
    pub cla_f: f64,
    pub cla_r: f64,
    pub mu0: f64,
    pub k_ls: f64,
    pub nominal_load: f64,
    pub lf_floor: f64,
    pub mu_slide_ratio: f64,
    pub alpha_peak: f64,
    pub grip_loss_full_wear: f64,
    pub torque_curve: Vec<(f64, f64)>,
    pub idle_rpm: f64,
    pub redline_rpm: f64,
    pub ratios: Vec<f64>,
    pub final_drive: f64,
    pub eta: f64,
    pub drive_front: f64,
    pub brake_max: f64,
    pub bias: f64,
    pub max_steer: f64,
    /// Onset band over which a wheel past its grip goes from peak force to sliding friction
    /// (`tire_model.slide_onset_band`, sim 0.3.0).
    pub slide_band: f64,
    /// Load-transfer lag (`chassis.load_transfer_time_s`, sim 0.3.0).
    pub transfer_time: f64,
}

fn idx(design: &Value, pointer: &str) -> usize {
    let v = design
        .pointer(pointer)
        .and_then(Value::as_u64)
        .unwrap_or_else(|| panic!("missing integer {pointer}"));
    usize::try_from(v).expect("index fits usize")
}

fn text<'a>(design: &'a Value, pointer: &str) -> &'a str {
    design
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("missing string {pointer}"))
}

impl Model {
    pub fn new(design: &Value, rules: &Value) -> Model {
        let c = |p: &str| num(rules, &format!("/components{p}"));
        let d = |p: &str| num(design, p);
        let tier = idx(design, "/powertrain/engine_tier") - 1;
        let brake_tier = idx(design, "/brakes/size_tier") - 1;
        let dt = text(design, "/powertrain/drivetrain");
        let width = text(design, "/tires/width");
        let compound = text(design, "/tires/compound");
        let ratios: Vec<f64> = design
            .pointer("/powertrain/gear_ratios")
            .and_then(Value::as_array)
            .expect("gear_ratios")
            .iter()
            .map(|r| r.as_f64().expect("ratio"))
            .collect();

        let wheelbase = d("/chassis/wheelbase_m");
        let track = d("/chassis/track_width_m");
        let wd = d("/chassis/weight_dist_front_pct") / 100.0;
        let m = c("/chassis/base_mass_kg")
            + wheelbase * c("/chassis/mass_per_m_wheelbase_kg")
            + track * c("/chassis/mass_per_m_track_width_kg")
            + c(&format!("/engines/{tier}/mass_kg"))
            + c(&format!("/drivetrains/{dt}/mass_kg"))
            + c(&format!("/tire_widths/{width}/mass_kg"))
            + c(&format!("/brakes/{brake_tier}/mass_kg"))
            + ratios.len() as f64 * c("/gearbox/mass_per_gear_kg");

        let fw = d("/aero/splitter_pct") / 100.0;
        let rw = d("/aero/rear_wing_pct") / 100.0;
        let track_min = num(rules, "/limits/track_width_m/0");
        let cda = c("/aero/body_cd_a")
            + (track - track_min).max(0.0) * c("/aero/body_cd_a_per_m_track_width")
            + c(&format!("/tire_widths/{width}/cd_a"))
            + fw * c("/aero/splitter_cd_a_max")
            + rw * c("/aero/rear_wing_cd_a_max");
        let cop = c("/aero/body_cop_front_pct") / 100.0;
        let cla_f = c("/aero/body_cl_a") * cop + fw * c("/aero/splitter_cl_a_max");
        let cla_r = c("/aero/body_cl_a") * (1.0 - cop) + rw * c("/aero/rear_wing_cl_a_max");

        let curve = rules
            .pointer(&format!("/components/engines/{tier}/torque_curve"))
            .and_then(Value::as_array)
            .expect("torque curve")
            .iter()
            .map(|p| (p[0].as_f64().expect("rpm"), p[1].as_f64().expect("nm")))
            .collect();

        Model {
            m,
            g: c("/environment/gravity_ms2"),
            rho: c("/environment/air_density_kgm3"),
            wheelbase,
            track,
            h: c("/chassis/cg_height_m"),
            r_wheel: c("/chassis/wheel_radius_m"),
            wd,
            a: wheelbase * (1.0 - wd),
            b: wheelbase * wd,
            phi_f: d("/chassis/roll_stiffness_front_pct") / 100.0,
            cda,
            cla_f,
            cla_r,
            mu0: c(&format!("/tire_compounds/{compound}/mu_peak"))
                * c(&format!("/tire_widths/{width}/mu_scale")),
            k_ls: c(&format!("/tire_widths/{width}/load_sensitivity")) / 1000.0,
            nominal_load: c(&format!("/tire_widths/{width}/nominal_load_n")),
            lf_floor: c("/tire_model/load_factor_floor"),
            mu_slide_ratio: c("/tire_model/sliding_mu_ratio"),
            alpha_peak: c("/tire_model/peak_slip_angle_rad"),
            grip_loss_full_wear: c(&format!(
                "/tire_compounds/{compound}/grip_loss_at_full_wear"
            )),
            torque_curve: curve,
            idle_rpm: c(&format!("/engines/{tier}/idle_rpm")),
            redline_rpm: c(&format!("/engines/{tier}/redline_rpm")),
            ratios,
            final_drive: d("/powertrain/final_drive"),
            eta: c(&format!("/drivetrains/{dt}/efficiency")),
            drive_front: c(&format!("/drivetrains/{dt}/front_torque_pct")) / 100.0,
            brake_max: c(&format!("/brakes/{brake_tier}/max_force_n")),
            bias: d("/brakes/bias_front_pct") / 100.0,
            max_steer: c("/chassis/max_steer_rad"),
            slide_band: c("/tire_model/slide_onset_band"),
            transfer_time: c("/chassis/load_transfer_time_s"),
        }
    }

    pub fn of(design: &Value) -> Model {
        Model::new(design, &rules_json())
    }

    /// Aero drag coefficient k in `drag = k V^2`.
    pub fn k_drag(&self) -> f64 {
        0.5 * self.rho * self.cda
    }

    pub fn drag(&self, v: f64) -> f64 {
        self.k_drag() * v * v
    }

    pub fn downforce(&self, v: f64) -> (f64, f64) {
        let q = 0.5 * self.rho * v * v;
        (q * self.cla_f, q * self.cla_r)
    }

    /// Friction coefficient at a wheel load (fresh tire).
    pub fn mu(&self, fz: f64) -> f64 {
        self.mu0 * (1.0 - self.k_ls * (fz - self.nominal_load)).max(self.lf_floor)
    }

    /// Friction capacity mu * Fz of one wheel.
    pub fn cap(&self, fz: f64) -> f64 {
        let fz = fz.max(0.0);
        self.mu(fz) * fz
    }

    // ---- powertrain --------------------------------------------------------------------

    pub fn torque(&self, rpm: f64) -> f64 {
        let pts = &self.torque_curve;
        let first = pts[0];
        let last = pts[pts.len() - 1];
        if rpm <= first.0 {
            return first.1;
        }
        if rpm >= last.0 {
            return last.1;
        }
        for w in pts.windows(2) {
            let (r0, t0) = w[0];
            let (r1, t1) = w[1];
            if rpm <= r1 {
                return t0 + (t1 - t0) * (rpm - r0) / (r1 - r0);
            }
        }
        last.1
    }

    /// Peak engine power over [idle, redline], W, by a fine scan.
    pub fn peak_power(&self) -> (f64, f64) {
        let mut best = (0.0, 0.0);
        let n = 70_000;
        for i in 0..=n {
            let rpm =
                self.idle_rpm + (self.redline_rpm - self.idle_rpm) * f64::from(i) / f64::from(n);
            let p = self.torque(rpm) * rpm * std::f64::consts::TAU / 60.0;
            if p > best.0 {
                best = (p, rpm);
            }
        }
        best
    }

    /// Engine rpm in gear `g` (0-based) at road speed `v`, no wheel slip.
    pub fn rpm(&self, g: usize, v: f64) -> f64 {
        v / self.r_wheel * self.ratios[g] * self.final_drive * 60.0 / std::f64::consts::TAU
    }

    /// Full-throttle tractive force in gear `g` at speed `v` (0 above the redline).
    pub fn gear_force(&self, g: usize, v: f64) -> f64 {
        let rpm = self.rpm(g, v);
        if rpm > self.redline_rpm {
            return 0.0;
        }
        let ratio = self.ratios[g] * self.final_drive;
        self.torque(rpm.max(self.idle_rpm)) * ratio * self.eta / self.r_wheel
    }

    pub fn best_gear_force(&self, v: f64) -> f64 {
        (0..self.ratios.len())
            .map(|g| self.gear_force(g, v))
            .fold(0.0, f64::max)
    }

    /// Upshift speeds of the documented shift policy (PHYSICS.md section 6, sim 0.5.0): for
    /// gear `g` (0-based) the lowest speed at which gear `g+1` gives at least as much
    /// full-throttle force as gear `g` while gear `g` still gives some, or 0.999 of gear `g`'s
    /// redline speed if that comes first; forced non-decreasing. Found here by a fine scan
    /// and bisection (the forces are piecewise linear in speed), not by the simulator's knot
    /// walk.
    pub fn upshift_speeds(&self) -> Vec<f64> {
        let mut out: Vec<f64> = Vec::new();
        for g in 0..self.ratios.len().saturating_sub(1) {
            let cap = 0.999 * self.redline_speed(g);
            let better = |v: f64| {
                let fg = self.gear_force(g, v);
                fg > 0.0 && self.gear_force(g + 1, v) >= fg
            };
            let step = 1e-3;
            let mut v = 0.0;
            let mut crossover = f64::INFINITY;
            while v < cap {
                if better(v) {
                    let (mut lo, mut hi) = ((v - step).max(0.0), v);
                    for _ in 0..80 {
                        let mid = 0.5 * (lo + hi);
                        if better(mid) {
                            hi = mid;
                        } else {
                            lo = mid;
                        }
                    }
                    crossover = hi;
                    break;
                }
                v += step;
            }
            let u = crossover.min(cap);
            let floor = out.last().copied().unwrap_or(0.0);
            out.push(u.max(floor));
        }
        out
    }

    /// The gear (0-based) the documented policy selects at road speed `v` when accelerating:
    /// the number of upshift speeds at or below `v`.
    pub fn policy_gear(&self, upshifts: &[f64], v: f64) -> usize {
        upshifts.iter().filter(|&&u| u <= v).count()
    }

    /// Drag-limited top speed under the documented shift policy and the hard rev limiter
    /// (PHYSICS.md sections 6 and 8.1, sim 0.5.0): the first speed at which the full-throttle
    /// force in the policy's gear no longer exceeds drag. Drive is cut at the redline (no
    /// fade), and the box upshifts at 0.999 of a gear's redline speed if no crossover comes
    /// first, so the answer can sit exactly on an upshift point or on the top gear's redline.
    pub fn top_speed_policy(&self) -> f64 {
        let upshifts = self.upshift_speeds();
        let excess = |v: f64| self.gear_force(self.policy_gear(&upshifts, v), v) - self.drag(v);
        let step = 1e-3;
        let mut v = step;
        while excess(v) > 0.0 {
            v += step;
            assert!(v < 400.0, "no top speed found");
        }
        let (mut lo, mut hi) = (v - step, v);
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if excess(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    /// Drag-limited top speed through the gears: the first speed where the best gear's
    /// tractive force no longer exceeds drag (rev limit in top gear included).
    pub fn top_speed_geared(&self) -> f64 {
        let excess = |v: f64| self.best_gear_force(v) - self.drag(v);
        let step = 0.001;
        let mut v = step;
        while excess(v) > 0.0 {
            v += step;
            assert!(v < 400.0, "no top speed found");
        }
        let (mut lo, mut hi) = (v - step, v);
        for _ in 0..60 {
            let mid = 0.5 * (lo + hi);
            if excess(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    /// Pure power bound: peak power at the wheels equals drag power, `P eta = k V^3`.
    /// No geared car can exceed it.
    pub fn top_speed_power_bound(&self) -> f64 {
        (self.peak_power().0 * self.eta / self.k_drag()).cbrt()
    }

    /// Road speed at the redline in gear `g`.
    pub fn redline_speed(&self, g: usize) -> f64 {
        self.redline_rpm * std::f64::consts::TAU / 60.0 * self.r_wheel
            / (self.ratios[g] * self.final_drive)
    }

    // ---- braking -----------------------------------------------------------------------

    /// Static axle loads plus downforce at speed `v`: (front axle, rear axle).
    pub fn axle_loads_static(&self, v: f64) -> (f64, f64) {
        let (df, dr) = self.downforce(v);
        (
            self.m * self.g * self.wd + df,
            self.m * self.g * (1.0 - self.wd) + dr,
        )
    }

    /// Axle loads (front, rear) when the tires push the car with a total longitudinal force
    /// `fx_tire` (forward positive, body frame), in a steady state.
    ///
    /// First principles: the tire forces act at the ground, a height `h` below the CG; drag
    /// acts at the CG (PHYSICS.md section 3), so it has no pitch moment. Moment balance about
    /// the CG moves `fx_tire * h / L` from the front axle to the rear (rearward when driving,
    /// forward when braking). Clamped so neither axle goes negative, which conserves the total.
    pub fn axle_loads(&self, v: f64, fx_tire: f64) -> (f64, f64) {
        let (front0, rear0) = self.axle_loads_static(v);
        let shift = (fx_tire * self.h / self.wheelbase).clamp(-rear0, front0);
        (front0 - shift, rear0 + shift)
    }

    /// Per-wheel braking force for brake demand `demand` at load `fz`, sim 0.3.0
    /// (PHYSICS.md sections 5 and 8.2): the demand while it grips (`U <= 1`); past grip the
    /// force goes from the peak `C` to sliding friction `mu_s C` over the onset band
    /// (`s = min(1, (U - 1) / w)`, wheels straight so `cos(alpha) = 1`).
    pub fn brake_wheel_force(&self, demand: f64, fz: f64) -> f64 {
        self.brake_wheel_force_worn(demand, fz, 0.0)
    }

    /// The same on a tire with `wear` (0 to 1): its capacity is `mu(Fz) Fz (1 - loss * wear)`
    /// (PHYSICS.md section 5, `grip_loss_at_full_wear`).
    pub fn brake_wheel_force_worn(&self, demand: f64, fz: f64, wear: f64) -> f64 {
        let c = self.cap(fz) * (1.0 - self.grip_loss_full_wear * wear);
        if c <= 0.0 {
            return 0.0;
        }
        let u = demand / c;
        if u <= 1.0 {
            demand
        } else {
            let s = ((u - 1.0) / self.slide_band).min(1.0);
            c * ((1.0 - s) + s * self.mu_slide_ratio)
        }
    }

    /// Wheel loads (front each, rear each) while braking at deceleration `decel` with no
    /// lateral load, sim 0.3.0: the tire force is `-(m A - D)`, drag moves no load.
    pub fn straight_loads(&self, v: f64, decel: f64) -> (f64, f64) {
        let tire = -(self.m * decel - self.drag(v));
        let (front, rear) = self.axle_loads(v, tire);
        (front / 2.0, rear / 2.0)
    }

    fn solve_decel(&self, residual: impl Fn(f64) -> f64) -> f64 {
        let (mut lo, mut hi) = (0.0, 200.0);
        assert!(
            residual(lo) > 0.0 && residual(hi) < 0.0,
            "braking residual has no sign change"
        );
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if residual(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    /// Brake demand per wheel (front each, rear each) at brake input `beta`.
    pub fn brake_demands(&self, beta: f64) -> (f64, f64) {
        (
            beta * self.brake_max * self.bias / 2.0,
            beta * self.brake_max * (1.0 - self.bias) / 2.0,
        )
    }

    /// Deceleration at speed `v` under brake `beta`, sim 0.3.0 (PHYSICS.md 8.2): the fixed
    /// point of brake force, load transfer, per-wheel grip with the onset band, and drag.
    pub fn brake_decel(&self, v: f64, beta: f64) -> f64 {
        self.brake_decel_worn(v, beta, 0.0, 0.0)
    }

    /// [`Model::brake_decel`] on tires worn by `wear_front` and `wear_rear`: a stop that locks
    /// a wheel wears it, and a worn tire grips less.
    pub fn brake_decel_worn(&self, v: f64, beta: f64, wear_front: f64, wear_rear: f64) -> f64 {
        let (bf, br) = self.brake_demands(beta);
        self.solve_decel(|a: f64| {
            let (fz_f, fz_r) = self.straight_loads(v, a);
            2.0 * self.brake_wheel_force_worn(bf, fz_f, wear_front)
                + 2.0 * self.brake_wheel_force_worn(br, fz_r, wear_rear)
                + self.drag(v)
                - self.m * a
        })
    }

    /// The same under the sim 0.2.0 rules the first gate-1 tests encoded: load transfer from
    /// the whole deceleration `m A h / L` (drag included), and a locked wheel dropping at once
    /// to sliding friction. Kept only to report old-model numbers next to the new ones.
    pub fn brake_decel_v020(&self, v: f64, beta: f64) -> f64 {
        let (bf, br) = self.brake_demands(beta);
        let (df, dr) = self.downforce(v);
        let step_force = |demand: f64, fz: f64| {
            let c = self.cap(fz);
            if demand <= c {
                demand
            } else {
                self.mu_slide_ratio * c
            }
        };
        self.solve_decel(|a: f64| {
            let transfer = self.m * a * self.h / (2.0 * self.wheelbase);
            let fz_f = (self.m * self.g * self.wd / 2.0 + df / 2.0 + transfer).max(0.0);
            let fz_r = (self.m * self.g * (1.0 - self.wd) / 2.0 + dr / 2.0 - transfer).max(0.0);
            2.0 * step_force(bf, fz_f) + 2.0 * step_force(br, fz_r) + self.drag(v) - self.m * a
        })
    }

    /// Brake utilization (front, rear) at speed `v` in the steady state under brake `beta`.
    pub fn brake_utilization(&self, v: f64, beta: f64) -> (f64, f64) {
        let (bf, br) = self.brake_demands(beta);
        let a = self.brake_decel(v, beta);
        let (fz_f, fz_r) = self.straight_loads(v, a);
        (bf / self.cap(fz_f), br / self.cap(fz_r))
    }

    /// The best any car with these tires could do: every wheel at its peak grip.
    pub fn ideal_decel(&self, v: f64) -> f64 {
        let residual = |a: f64| {
            let (fz_f, fz_r) = self.straight_loads(v, a);
            2.0 * self.cap(fz_f) + 2.0 * self.cap(fz_r) + self.drag(v) - self.m * a
        };
        let (mut lo, mut hi) = (0.0, 200.0);
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if residual(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }

    /// Stopping distance `integral_0^V0 V / A(V) dV`, composite Simpson.
    pub fn stopping_distance(&self, v0: f64, decel: impl Fn(f64) -> f64) -> f64 {
        let n = 4000;
        let hstep = v0 / f64::from(n);
        let f = |v: f64| v / decel(v);
        let mut sum = f(0.0) + f(v0);
        for i in 1..n {
            let v = hstep * f64::from(i);
            sum += if i % 2 == 1 { 4.0 } else { 2.0 } * f(v);
        }
        sum * hstep / 3.0
    }

    /// Whether any wheel locks anywhere in a stop from `v0` under full brake.
    pub fn locks_during_stop(&self, v0: f64, beta: f64) -> bool {
        (0..=400).any(|i| {
            let v = v0 * f64::from(i) / 400.0;
            let (uf, ur) = self.brake_utilization(v, beta);
            uf > 1.0 || ur > 1.0
        })
    }

    // ---- cornering ---------------------------------------------------------------------

    /// Wheel loads FL, FR, RL, RR in a steady right turn with lateral acceleration `lat` and
    /// total longitudinal tire force `fx_tire`, sim 0.3.0 (PHYSICS.md section 4): lateral
    /// transfer `m A h / T` split by roll stiffness and bounded by half each axle's load, so
    /// a lifted wheel carries 0 and its partner exactly the axle load.
    pub fn corner_loads_with(&self, v: f64, lat: f64, fx_tire: f64) -> [f64; 4] {
        let (front, rear) = self.axle_loads(v, fx_tire);
        let lateral = self.m * lat * self.h / self.track;
        let dff = (self.phi_f * lateral).clamp(-front / 2.0, front / 2.0);
        let dfr = ((1.0 - self.phi_f) * lateral).clamp(-rear / 2.0, rear / 2.0);
        [
            front / 2.0 + dff,
            front / 2.0 - dff,
            rear / 2.0 + dfr,
            rear / 2.0 - dfr,
        ]
    }

    /// Wheel loads with no longitudinal tire force (the plain bound's assumption).
    pub fn corner_loads(&self, v: f64, lat: f64) -> [f64; 4] {
        self.corner_loads_with(v, lat, 0.0)
    }

    /// Simple grip-and-load bound: the largest lateral acceleration at which each axle can
    /// carry its share of the lateral force (front `b/L`, rear `a/L`).
    /// Returns (A, limiting axle: "front" or "rear").
    pub fn corner_limit_simple(&self, v: f64) -> (f64, &'static str) {
        self.corner_limit_with(v, |_| 0.0, |_, _, cap_f, cap_r| (cap_f, cap_r))
    }

    /// Steer angle at the limit and the drive force that holds speed there
    /// (PHYSICS.md 8.3): `delta = L A / V^2 + alpha_peak`,
    /// `F_need = 0.5 rho CdA V^2 + (m A b / L) tan(delta)`.
    pub fn corner_need(&self, v: f64, lat: f64) -> (f64, f64) {
        let delta = self.wheelbase * lat / (v * v) + self.alpha_peak;
        let front_lat = self.m * lat * self.b / self.wheelbase;
        (delta, self.drag(v) + front_lat * delta.tan())
    }

    fn refined_caps(&self, v: f64, lat: f64, loads: [f64; 4]) -> (f64, f64) {
        let (delta, need) = self.corner_need(v, lat);
        let per_front = need * self.drive_front / 2.0;
        let per_rear = need * (1.0 - self.drive_front) / 2.0;
        let lat_cap = |fz: f64, x: f64| {
            let c = self.cap(fz);
            if x >= c { 0.0 } else { (c * c - x * x).sqrt() }
        };
        let cap_f = (lat_cap(loads[0], per_front) + lat_cap(loads[1], per_front)) * delta.cos();
        let cap_r = lat_cap(loads[2], per_rear) + lat_cap(loads[3], per_rear);
        (cap_f, cap_r)
    }

    /// Refined prediction, sim 0.3.0 (PHYSICS.md 8.3): front force tilted by the steer
    /// angle, the driven wheels spending part of their friction circle on the drive force
    /// `F_need` that holds speed, and that drive force moving `F_need h / L` of load from the
    /// front axle to the rear.
    pub fn corner_limit_refined(&self, v: f64) -> (f64, &'static str) {
        self.corner_limit_with(
            v,
            |lat| self.corner_need(v, lat).1,
            |lat, loads, _, _| self.refined_caps(v, lat, loads),
        )
    }

    /// The refined prediction as the sim 0.2.0 tests built it: no longitudinal load transfer
    /// from the drive force. Kept only to report old-model numbers next to the new ones.
    pub fn corner_limit_refined_v020(&self, v: f64) -> (f64, &'static str) {
        self.corner_limit_with(
            v,
            |_| 0.0,
            |lat, loads, _, _| self.refined_caps(v, lat, loads),
        )
    }

    fn corner_limit_with(
        &self,
        v: f64,
        fx_tire: impl Fn(f64) -> f64,
        caps: impl Fn(f64, [f64; 4], f64, f64) -> (f64, f64),
    ) -> (f64, &'static str) {
        let check = |lat: f64| {
            let loads = self.corner_loads_with(v, lat, fx_tire(lat));
            let cap_f = self.cap(loads[0]) + self.cap(loads[1]);
            let cap_r = self.cap(loads[2]) + self.cap(loads[3]);
            let (cf, cr) = caps(lat, loads, cap_f, cap_r);
            let need_f = self.m * lat * self.b / self.wheelbase;
            let need_r = self.m * lat * self.a / self.wheelbase;
            (need_f <= cf, need_r <= cr)
        };
        // Feasibility is monotone in A for these loads: demand grows, capacity falls.
        let mut lo = 0.0;
        let mut hi = 100.0;
        assert!(check(lo) == (true, true));
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if check(mid) == (true, true) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let (front_ok, _) = check(hi);
        (lo, if front_ok { "rear" } else { "front" })
    }

    /// First-principles ceiling: total friction of all four tires, `m A <= sum mu_i Fz_i`.
    pub fn corner_limit_total_grip(&self, v: f64) -> f64 {
        let mut lo = 0.0;
        let mut hi = 100.0;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            let total: f64 = self
                .corner_loads(v, mid)
                .iter()
                .map(|&fz| self.cap(fz))
                .sum();
            if self.m * mid <= total {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    }

    /// Budget cost from the ruleset cost table (SPEC.md "Regulations").
    pub fn cost(design: &Value, rules: &Value) -> f64 {
        let tier = idx(design, "/powertrain/engine_tier") - 1;
        let brake_tier = idx(design, "/brakes/size_tier") - 1;
        num(rules, &format!("/costs/engine_tier/{tier}"))
            + num(
                rules,
                &format!(
                    "/costs/drivetrain/{}",
                    text(design, "/powertrain/drivetrain")
                ),
            )
            + num(
                rules,
                &format!("/costs/tire_compound/{}", text(design, "/tires/compound")),
            )
            + num(
                rules,
                &format!("/costs/tire_width/{}", text(design, "/tires/width")),
            )
            + num(rules, &format!("/costs/brake_tier/{brake_tier}"))
            + num(design, "/aero/splitter_pct") * num(rules, "/costs/splitter_per_pct")
            + num(design, "/aero/rear_wing_pct") * num(rules, "/costs/rear_wing_per_pct")
    }
}

pub fn rel_err(sim: f64, analytic: f64) -> f64 {
    (sim - analytic) / analytic
}

// -------------------------------------------------------------------------------------------
// Seeded RNG (SplitMix64), so the property suites are reproducible and independent of any
// RNG the simulator uses.
// -------------------------------------------------------------------------------------------

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in [0, 1).
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.next_u64() % n as u64) as usize
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }

    /// A value in [lo, hi] that hits each bound with probability `p_edge` (corners of the
    /// parameter space get exercised).
    pub fn edgy(&mut self, lo: f64, hi: f64, p_edge: f64) -> f64 {
        let u = self.unit();
        if u < p_edge / 2.0 {
            lo
        } else if u < p_edge {
            hi
        } else {
            self.range(lo, hi)
        }
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

/// A random design drawn from the whole parameter space of the ruleset limits, with bounds
/// hit often. It is in range but may be over budget or under the minimum mass.
pub fn random_design(rng: &mut Rng, rules: &Value) -> Value {
    let lim = |name: &str, i: usize| num(rules, &format!("/limits/{name}/{i}"));
    let p = 0.3;
    let mut e = |name: &str| rng.edgy(lim(name, 0), lim(name, 1), p);
    let wheelbase = e("wheelbase_m");
    let track = e("track_width_m");
    let wd = e("weight_dist_front_pct");
    let roll = e("roll_stiffness_front_pct");
    let fd = e("final_drive");
    let fw = e("splitter_pct");
    let rw = e("rear_wing_pct");
    let bias = e("brake_bias_front_pct");

    let tier_lo = lim("engine_tier", 0) as i64;
    let tier_hi = lim("engine_tier", 1) as i64;
    let engine = tier_lo + rng.below((tier_hi - tier_lo + 1) as usize) as i64;
    let btier_lo = lim("brake_tier", 0) as i64;
    let btier_hi = lim("brake_tier", 1) as i64;
    let brake = btier_lo + rng.below((btier_hi - btier_lo + 1) as usize) as i64;

    let gmin = lim("gear_count", 0) as usize;
    let gmax = lim("gear_count", 1) as usize;
    let count = gmin + rng.below(gmax - gmin + 1);
    let (rmin, rmax) = (lim("gear_ratio", 0), lim("gear_ratio", 1));
    // Strictly descending ratios: sorted random draws, sometimes pinned to the bounds.
    // Redraw in the (rare) case two draws collide.
    let ratios = loop {
        let mut ratios: Vec<f64> = (0..count).map(|_| rng.range(rmin, rmax)).collect();
        ratios.sort_by(|x, y| y.total_cmp(x));
        if rng.chance(0.25) {
            ratios[0] = rmax;
        }
        if rng.chance(0.25) {
            let last = ratios.len() - 1;
            ratios[last] = rmin;
        }
        if ratios.windows(2).all(|w| w[1] < w[0]) {
            break ratios;
        }
    };

    json!({
        "ruleset": RULESET,
        "chassis": {
            "wheelbase_m": wheelbase,
            "track_width_m": track,
            "weight_dist_front_pct": wd,
            "roll_stiffness_front_pct": roll
        },
        "powertrain": {
            "engine_tier": engine,
            "drivetrain": *rng.pick(&["FWD", "RWD", "AWD"]),
            "gear_ratios": ratios,
            "final_drive": fd
        },
        "aero": { "splitter_pct": fw, "rear_wing_pct": rw },
        "tires": {
            "compound": *rng.pick(&["soft", "medium", "hard"]),
            "width": *rng.pick(&["narrow", "standard", "wide"])
        },
        "brakes": { "size_tier": brake, "bias_front_pct": bias }
    })
}
