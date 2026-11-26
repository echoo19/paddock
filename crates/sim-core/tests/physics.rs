#![allow(clippy::disallowed_methods)] // Test-side analytics need not match WASM bit for bit.
//! Physics checks against closed-form predictions written from PHYSICS.md.
//!
//! The analytic side here is computed from the ruleset and design directly, not from `CarSpec`
//! methods, so a bug in the car model cannot cancel out in the comparison.

mod common;

use serde_json::{Value, json};
use sim_core::{
    CarSpec, CarState, Controls, DT, Design, Drivetrain, Ruleset, ScriptedRequest, api,
};

use common::read_repo_json;

fn ruleset() -> Ruleset {
    serde_json::from_value(read_repo_json("rules/formula-a-v1.json")).unwrap()
}

fn reference() -> Design {
    serde_json::from_value(read_repo_json("schemas/examples/design.reference.json")).unwrap()
}

/// Independent model numbers from PHYSICS.md sections 2-7.
struct Analytic {
    m: f64,
    g: f64,
    rho: f64,
    cda: f64,
    cla_f: f64,
    cla_r: f64,
    l: f64,
    t: f64,
    h: f64,
    wd: f64,
    phi_f: f64,
    mu0: f64,
    nominal: f64,
    ls: f64,
    floor: f64,
    mu_s: f64,
    band: f64,
    alpha_peak: f64,
    brake_max: f64,
    bias: f64,
    drive_front: f64,
    curve: Vec<[f64; 2]>,
    idle: f64,
    redline: f64,
    ratios: Vec<f64>,
    eta: f64,
    radius: f64,
}

impl Analytic {
    fn new(d: &Design, r: &Ruleset) -> Analytic {
        let c = &r.components;
        let engine = &c.engines[usize::from(d.powertrain.engine_tier) - 1];
        let brake = &c.brakes[usize::from(d.brakes.size_tier) - 1];
        let dt = c.drivetrains.get(d.powertrain.drivetrain);
        let width = c.tire_widths.get(d.tires.width);
        let compound = c.tire_compounds.get(d.tires.compound);
        let ch = &d.chassis;
        let m = c.chassis.base_mass_kg
            + ch.wheelbase_m * c.chassis.mass_per_m_wheelbase_kg
            + ch.track_width_m * c.chassis.mass_per_m_track_width_kg
            + engine.mass_kg
            + dt.mass_kg
            + width.mass_kg
            + brake.mass_kg
            + d.powertrain.gear_ratios.len() as f64 * c.gearbox.mass_per_gear_kg;
        let fw = d.aero.front_wing_pct / 100.0;
        let rw = d.aero.rear_wing_pct / 100.0;
        let a = &c.aero;
        let cop = a.body_cop_front_pct / 100.0;
        Analytic {
            m,
            g: c.environment.gravity_ms2,
            rho: c.environment.air_density_kgm3,
            cda: a.body_cd_a
                + (ch.track_width_m - r.limits.track_width_m[0]).max(0.0)
                    * a.body_cd_a_per_m_track_width
                + width.cd_a
                + fw * a.front_wing_cd_a_max
                + rw * a.rear_wing_cd_a_max,
            cla_f: a.body_cl_a * cop + fw * a.front_wing_cl_a_max,
            cla_r: a.body_cl_a * (1.0 - cop) + rw * a.rear_wing_cl_a_max,
            l: ch.wheelbase_m,
            t: ch.track_width_m,
            h: c.chassis.cg_height_m,
            wd: ch.weight_dist_front_pct / 100.0,
            phi_f: ch.roll_stiffness_front_pct / 100.0,
            mu0: compound.mu_peak * width.mu_scale,
            nominal: width.nominal_load_n,
            ls: width.load_sensitivity / 1000.0,
            floor: c.tire_model.load_factor_floor,
            mu_s: c.tire_model.sliding_mu_ratio,
            band: c.tire_model.slide_onset_band,
            alpha_peak: c.tire_model.peak_slip_angle_rad,
            brake_max: brake.max_force_n,
            bias: d.brakes.bias_front_pct / 100.0,
            drive_front: dt.front_torque_pct / 100.0,
            curve: engine.torque_curve.clone(),
            idle: engine.idle_rpm,
            redline: engine.redline_rpm,
            ratios: d
                .powertrain
                .gear_ratios
                .iter()
                .map(|g| g * d.powertrain.final_drive)
                .collect(),
            eta: dt.efficiency,
            radius: c.chassis.wheel_radius_m,
        }
    }

    fn q(&self, v: f64) -> f64 {
        0.5 * self.rho * v * v
    }

    fn torque(&self, rpm: f64) -> f64 {
        let first = self.curve[0];
        if rpm <= first[0] {
            return first[1];
        }
        for w in self.curve.windows(2) {
            let ([r0, t0], [r1, t1]) = (w[0], w[1]);
            if rpm <= r1 {
                return t0 + (t1 - t0) * (rpm - r0) / (r1 - r0);
            }
        }
        self.curve[self.curve.len() - 1][1]
    }

    /// Best full-throttle force over all gears, with the rev limiter.
    fn max_force(&self, v: f64) -> f64 {
        self.ratios
            .iter()
            .map(|g| {
                let rpm = v / self.radius * g * 60.0 / (2.0 * std::f64::consts::PI);
                if rpm > self.redline {
                    0.0
                } else {
                    self.torque(rpm.max(self.idle)) * g * self.eta / self.radius
                }
            })
            .fold(0.0, f64::max)
    }

    /// PHYSICS.md 8.1: first speed where the best gear's force no longer beats drag.
    fn top_speed(&self) -> f64 {
        let net = |v: f64| self.max_force(v) - self.q(v) * self.cda;
        let mut v = 0.01;
        while net(v) > 0.0 {
            v += 0.01;
        }
        let (mut lo, mut hi) = (v - 0.01, v);
        for _ in 0..60 {
            let mid = 0.5 * (lo + hi);
            if net(mid) > 0.0 { lo = mid } else { hi = mid }
        }
        lo
    }

    fn mu(&self, fz: f64) -> f64 {
        self.mu0 * (1.0 - self.ls * (fz - self.nominal)).max(self.floor)
    }

    /// PHYSICS.md 8.2: deceleration at speed v with brake input beta, by fixed point.
    /// Returns (decel, any wheel locked).
    /// Tire force of a braking wheel with brake demand `b` at load `fz` (PHYSICS.md 5 and 8.2):
    /// the demand up to grip, then a linear slide from grip to sliding friction across the
    /// onset band.
    fn brake_wheel(&self, b: f64, fz: f64) -> (f64, bool) {
        let cap = self.mu(fz) * fz;
        if b <= cap {
            (b, false)
        } else {
            let slide = ((b / cap - 1.0) / self.band).min(1.0);
            (cap * ((1.0 - slide) + slide * self.mu_s), true)
        }
    }

    /// PHYSICS.md 8.2: steady deceleration at speed v with brake input beta. Load transfer
    /// comes from the tire forces only (drag acts at the CG). Solved by bisection on the
    /// residual, with the root checked. Returns (decel, any wheel locked).
    fn braking_decel(&self, v: f64, beta: f64) -> (f64, bool) {
        let bf = beta * self.brake_max * self.bias / 2.0;
        let br = beta * self.brake_max * (1.0 - self.bias) / 2.0;
        let drag = self.q(v) * self.cda;
        let tires = |a: f64| {
            // Tire force total is m*a - drag; it moves load forward by that times h / L.
            let shift = (self.m * a - drag) * self.h / (2.0 * self.l);
            let fz_f = self.m * self.g * self.wd / 2.0 + self.q(v) * self.cla_f / 2.0 + shift;
            let fz_r =
                self.m * self.g * (1.0 - self.wd) / 2.0 + self.q(v) * self.cla_r / 2.0 - shift;
            let (ff, lf) = self.brake_wheel(bf, fz_f.max(0.0));
            let (fr, lr) = self.brake_wheel(br, fz_r.max(0.0));
            (2.0 * ff + 2.0 * fr, lf || lr)
        };
        let residual = |a: f64| tires(a).0 + drag - self.m * a;
        let (mut lo, mut hi) = (0.0, 100.0);
        assert!(residual(lo) > 0.0 && residual(hi) < 0.0);
        for _ in 0..100 {
            let mid = 0.5 * (lo + hi);
            if residual(mid) > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let a = 0.5 * (lo + hi);
        assert!(
            residual(a).abs() < 1e-6 * self.m * self.g,
            "no converged braking fixed point at {v} m/s: residual {}",
            residual(a)
        );
        (a, tires(a).1)
    }

    /// Stopping distance from v0 by integrating v / A(v) dv.
    fn braking_distance(&self, v0: f64, beta: f64) -> (f64, bool) {
        let n = 20_000;
        let dv = v0 / n as f64;
        let mut d = 0.0;
        let mut any_lock = false;
        for k in 0..n {
            let v = (k as f64 + 0.5) * dv;
            let (a, locked) = self.braking_decel(v, beta);
            any_lock |= locked;
            d += v / a * dv;
        }
        (d, any_lock)
    }

    /// Axle loads at lateral acceleration `ay` and speed `v`, (FL, FR, RL, RR).
    /// Wheel loads at lateral force `m * ay` and net body-frame longitudinal contact force
    /// `fx_net` (PHYSICS.md 4: axle shift bounded by the axle loads, lateral transfer split by
    /// roll stiffness, each axle bounded by half its load with the excess moved to the other
    /// axle). Load is conserved; nothing is clamped into existence.
    fn cornering_loads(&self, v: f64, ay: f64, fx_net: f64) -> [f64; 4] {
        let front0 = self.m * self.g * self.wd + self.q(v) * self.cla_f;
        let rear0 = self.m * self.g * (1.0 - self.wd) + self.q(v) * self.cla_r;
        let shift = (fx_net * self.h / self.l).clamp(-rear0, front0);
        let (front, rear) = (front0 - shift, rear0 + shift);
        let lateral = self.m * ay * self.h / self.t;
        let (lf, lr) = (front / 2.0, rear / 2.0);
        let mut df = (lateral * self.phi_f).clamp(-lf, lf);
        let mut dr = (lateral * (1.0 - self.phi_f)).clamp(-lr, lr);
        let residual = lateral - df - dr;
        let new_r = (dr + residual).clamp(-lr, lr);
        df = (df + residual - (new_r - dr)).clamp(-lf, lf);
        dr = new_r;
        [
            front / 2.0 + df,
            front / 2.0 - df,
            rear / 2.0 + dr,
            rear / 2.0 - dr,
        ]
    }

    /// PHYSICS.md 8.3, the plain grip-and-load bound.
    fn cornering_limit_simple(&self, v: f64) -> f64 {
        self.cornering_limit(v, false)
    }

    /// PHYSICS.md 8.3, refined with the steer tilt and the drive force that holds speed.
    fn cornering_limit_refined(&self, v: f64) -> f64 {
        self.cornering_limit(v, true)
    }

    fn cornering_limit(&self, v: f64, refined: bool) -> f64 {
        let a_dist = self.l * (1.0 - self.wd);
        let b_dist = self.l * self.wd;
        let ok = |ay: f64| {
            let delta = self.l * ay / (v * v) + self.alpha_peak;
            let need_f = self.m * ay * b_dist / self.l;
            // Gross drive demand: drag plus the front tires' scrub. The net body-frame contact
            // force, which sets pitch transfer, is just the drag in a steady state.
            let f_need = self.q(v) * self.cda + need_f * delta.tan();
            let z = self.cornering_loads(v, ay, if refined { self.q(v) * self.cda } else { 0.0 });
            let cap: Vec<f64> = z.iter().map(|fz| self.mu(*fz) * fz).collect();
            let need_r = self.m * ay * a_dist / self.l;
            if !refined {
                return need_f <= cap[0] + cap[1] && need_r <= cap[2] + cap[3];
            }
            let share = [
                self.drive_front,
                self.drive_front,
                1.0 - self.drive_front,
                1.0 - self.drive_front,
            ];
            let lat: Vec<f64> = cap
                .iter()
                .zip(share)
                .map(|(c, s)| {
                    let x = f_need * s / 2.0;
                    (c * c - x * x).max(0.0).sqrt()
                })
                .collect();
            need_f <= (lat[0] + lat[1]) * delta.cos() && need_r <= lat[2] + lat[3]
        };
        let (mut lo, mut hi) = (0.0, 200.0);
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if ok(mid) { lo = mid } else { hi = mid }
        }
        lo
    }
}

/// A track whose start sits mid-way along a 1 km straight (its neighbours are collinear), so a
/// car driving straight from the line stays on the track surface.
fn straight_track() -> Value {
    json!({ "id": "drag-strip", "name": "Drag strip", "kind": "fast", "width_m": 12,
        "control_points": [[0, 0], [500, 0], [1000, 0], [1100, 150], [1000, 300], [0, 300],
                           [-500, 300], [-600, 150], [-500, 0]] })
}

fn scripted(
    design: &Design,
    duration: f64,
    initial: f64,
    inputs: Value,
) -> sim_core::ScriptedResponse {
    let request: ScriptedRequest = serde_json::from_value(json!({
        "design": design, "ruleset": ruleset(), "track": straight_track(), "seed": 1,
        "duration_s": duration, "initial_speed_ms": initial, "inputs": inputs,
        "record_replay": false,
    }))
    .unwrap();
    api::run_scripted(&request).unwrap()
}

/// The base design of QA's gate-1 tests (`tests/sim-gates/tests/common`), edited.
fn qa_base(edit: impl FnOnce(&mut Design)) -> Design {
    let mut d = reference();
    d.chassis.roll_stiffness_front_pct = 50.0;
    d.powertrain.gear_ratios = vec![3.2, 2.3, 1.75, 1.4, 1.15, 0.95];
    d.powertrain.final_drive = 3.8;
    d.aero.front_wing_pct = 0.0;
    d.aero.rear_wing_pct = 0.0;
    d.cosmetic = None;
    edit(&mut d);
    d
}

fn with(edit: impl FnOnce(&mut Design)) -> Design {
    let mut d = reference();
    edit(&mut d);
    d
}

#[test]
fn top_speed_matches_drag_limit() {
    let cases = [
        (
            "tier 1, no wings",
            with(|d| {
                d.powertrain.engine_tier = 1;
                d.aero.front_wing_pct = 0.0;
                d.aero.rear_wing_pct = 0.0;
            }),
        ),
        ("tier 3, reference wings", reference()),
        (
            "tier 5, full wings",
            with(|d| {
                d.powertrain.engine_tier = 5;
                d.powertrain.drivetrain = Drivetrain::Fwd;
                d.aero.front_wing_pct = 100.0;
                d.aero.rear_wing_pct = 100.0;
                d.tires.compound = sim_core::TireCompound::Hard;
                d.tires.width = sim_core::TireWidth::Narrow;
                d.brakes.size_tier = 1;
            }),
        ),
    ];
    for (name, design) in cases {
        let analytic = Analytic::new(&design, &ruleset()).top_speed();
        // Native stepping on the open plane: a scripted run would leave the example track's
        // 200 m straight and slow on the off-track surface.
        let spec = CarSpec::new(&design, &ruleset()).unwrap();
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 0.0);
        let mut top: f64 = 0.0;
        for _ in 0..(150 * 240) {
            let o = car.step(
                &spec,
                Controls {
                    throttle: 1.0,
                    brake: 0.0,
                    steer: 0.0,
                },
            );
            top = top.max(o.speed_ms);
        }
        struct Out {
            max_speed_ms: f64,
        }
        let out = Out { max_speed_ms: top };
        let err = (out.max_speed_ms - analytic) / analytic;
        println!(
            "top speed {name}: sim {:.3} m/s, analytic {analytic:.3} m/s, error {:+.3}%",
            out.max_speed_ms,
            100.0 * err
        );
        assert!(err.abs() < 0.02, "{name}: {err}");
        // The car model's own number agrees with the independent one.
        let spec = CarSpec::new(&design, &ruleset()).unwrap();
        assert!(
            (spec.top_speed_ms() - analytic).abs() < 1e-3 * analytic,
            "{name}"
        );
    }
}

#[test]
fn braking_distance_from_200_kph() {
    let v0 = 200.0 / 3.6;
    let cases = [
        (
            "tier 1 brakes (no lockup)",
            with(|d| d.brakes.size_tier = 1),
            false,
        ),
        ("reference, tier 2 (front lockup)", reference(), true),
        // QA case B1 kept its 60% front bias and 47% front weight until the Phase 3 ruleset
        // (tier 1 at 6.8 kN against hard tires at mu 1.46), where those wheels no longer lock.
        // The weakest brake on the least grip still locks a lightly loaded axle: an even split
        // with the weight forward puts the rear wheels past grip.
        (
            "QA case B1: hard narrow, tier 1, 50% bias, 60% front weight (rear locks)",
            qa_base(|d| {
                d.brakes.size_tier = 1;
                d.brakes.bias_front_pct = 50.0;
                d.chassis.weight_dist_front_pct = 60.0;
                d.tires.compound = sim_core::TireCompound::Hard;
                d.tires.width = sim_core::TireWidth::Narrow;
                d.powertrain.engine_tier = 2;
            }),
            true,
        ),
        (
            "tier 3, 75% front",
            with(|d| {
                d.brakes.size_tier = 3;
                d.brakes.bias_front_pct = 75.0;
                d.powertrain.engine_tier = 2;
            }),
            true,
        ),
    ];
    for (name, design, expect_lock) in cases {
        let a = Analytic::new(&design, &ruleset());
        let (analytic, locks) = a.braking_distance(v0, 1.0);
        assert_eq!(locks, expect_lock, "{name}: lockup prediction");
        let out = scripted(
            &design,
            12.0,
            v0,
            json!([{ "t_s": 0, "throttle": 0, "brake": 1, "steer": 0 }]),
        );
        assert!(out.final_state.speed_ms < 0.05, "{name}: still moving");
        // The native API on the open plane gives the same stop.
        let spec = CarSpec::new(&design, &ruleset()).unwrap();
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, v0);
        let mut sim_locked = false;
        for _ in 0..(12 * 240) {
            let o = car.step(
                &spec,
                Controls {
                    throttle: 0.0,
                    brake: 1.0,
                    steer: 0.0,
                },
            );
            sim_locked |= o.lockup;
        }
        // The simulator's own wheels agree with the prediction, and a locked axle on a
        // symmetric car still stops straight.
        assert_eq!(sim_locked, expect_lock, "{name}: simulator lockup");
        assert!(car.y.abs() < 1e-9 && car.heading.abs() < 1e-9, "{name}");
        assert!(
            (car.x - out.distance_m).abs() < 1e-6 * car.x,
            "{name}: native {} vs scripted {}",
            car.x,
            out.distance_m
        );
        let err = (out.distance_m - analytic) / analytic;
        println!(
            "braking {name}: sim {:.3} m, analytic {analytic:.3} m, error {:+.3}%",
            out.distance_m,
            100.0 * err
        );
        assert!(err.abs() < 0.05, "{name}: {err}");
        if !expect_lock {
            let k = 0.5 * a.rho * a.cda;
            let closed = a.m / (2.0 * k) * (1.0 + k * v0 * v0 / a.brake_max).ln();
            assert!(
                (closed - analytic).abs() < 1e-3 * closed,
                "{name}: closed form"
            );
        }
    }
}

/// Holds `v` with a PI throttle controller while slowly winding on steer, and returns the
/// highest lateral acceleration held steady (1 s windows within 2% of the target speed).
fn skidpad(design: &Design, rules: &Ruleset, v: f64) -> f64 {
    let spec = CarSpec::new(design, rules).unwrap();
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, v);
    let duration = 80.0;
    let steps = (duration / DT) as usize;
    let (mut integral, mut best, mut sum, mut count) = (0.0, 0.0_f64, 0.0, 0usize);
    let mut spun = false;
    for k in 0..steps {
        let t = k as f64 * DT;
        let steer = (t / duration) * 0.5;
        let err = v - car.speed_ms();
        integral += err * DT;
        let throttle = (0.3 * err + 0.5 * integral).clamp(0.0, 1.0);
        let out = car.step(
            &spec,
            Controls {
                throttle,
                brake: 0.0,
                steer,
            },
        );
        let (vx, vy) = car.body_velocity();
        spun |= vy.abs() > 0.5 * vx.abs();
        if !spun && (car.speed_ms() - v).abs() < 0.02 * v {
            sum += out.ay_body_ms2;
            count += 1;
        }
        if k % 240 == 239 {
            if count > 200 {
                best = best.max(sum / count as f64);
            }
            sum = 0.0;
            count = 0;
        }
    }
    best
}

#[test]
fn steady_state_cornering_matches_grip_and_load() {
    // "Without downforce" means none at all: a ruleset variant with no body lift, no wings.
    let mut flat = ruleset();
    flat.components.aero.body_cl_a = 0.0;
    let no_wings = |d: &mut Design| {
        d.aero.front_wing_pct = 0.0;
        d.aero.rear_wing_pct = 0.0;
    };
    let cases = [
        ("no downforce, 20 m/s", with(no_wings), flat.clone(), 20.0),
        ("no downforce, 30 m/s", with(no_wings), flat.clone(), 30.0),
        (
            "full wings, 45 m/s",
            with(|d| {
                d.aero.front_wing_pct = 100.0;
                d.aero.rear_wing_pct = 100.0;
                d.powertrain.engine_tier = 2;
            }),
            ruleset(),
            45.0,
        ),
        (
            "QA case K2: RWD tier 4, full wings, 50 m/s",
            qa_base(|d| {
                d.aero.front_wing_pct = 100.0;
                d.aero.rear_wing_pct = 100.0;
                d.powertrain.engine_tier = 4;
                d.brakes.size_tier = 1;
            }),
            ruleset(),
            50.0,
        ),
        (
            "full wings FWD, 40 m/s",
            with(|d| {
                d.aero.front_wing_pct = 100.0;
                d.aero.rear_wing_pct = 100.0;
                d.powertrain.engine_tier = 2;
                d.powertrain.drivetrain = Drivetrain::Fwd;
                d.chassis.weight_dist_front_pct = 40.0;
            }),
            ruleset(),
            40.0,
        ),
    ];
    for (name, design, rules, v) in cases {
        let a = Analytic::new(&design, &rules);
        if name.starts_with("no downforce") {
            let spec = CarSpec::new(&design, &rules).unwrap();
            assert_eq!(
                spec.downforce_n(v),
                (0.0, 0.0),
                "{name}: downforce must be off"
            );
            let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, v);
            let out = car.step(&spec, Controls::default());
            assert_eq!((out.downforce_front_n, out.downforce_rear_n), (0.0, 0.0));
        } else {
            assert!(Analytic::new(&design, &rules).q(v) * (a.cla_f + a.cla_r) > 1000.0);
        }
        let simple = a.cornering_limit_simple(v);
        let refined = a.cornering_limit_refined(v);
        let measured = skidpad(&design, &rules, v);
        let err = (measured - refined) / refined;
        println!(
            "cornering {name}: sim {measured:.3} m/s^2, prediction {refined:.3} (plain bound \
             {simple:.3}), error {:+.2}% (vs plain {:+.2}%)",
            100.0 * err,
            100.0 * (measured - simple) / simple
        );
        assert!(err.abs() < 0.05, "{name}: {err}");
        assert!(measured <= simple * 1.001, "{name}: above the grip bound");
    }
}

#[test]
fn every_wheel_force_respects_its_friction_circle() {
    // A messy run with locks, spins, and slides: no wheel ever exceeds mu * Fz.
    let spec = CarSpec::new(&reference(), &ruleset()).unwrap();
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 40.0);
    for k in 0..(240 * 20) {
        let t = k as f64 * DT;
        let controls = Controls {
            throttle: if (t as i64) % 3 == 0 { 1.0 } else { 0.0 },
            brake: if (t as i64) % 3 == 1 { 1.0 } else { 0.0 },
            steer: (t * 1.3).sin(),
        };
        let out = car.step(&spec, controls);
        for w in out.wheels {
            let f = (w.fx_n * w.fx_n + w.fy_n * w.fy_n).sqrt();
            assert!(
                f <= w.capacity_n * (1.0 + 1e-9) + 1e-9,
                "{f} > {}",
                w.capacity_n
            );
            assert!((w.capacity_n - w.mu * w.load_n).abs() < 1e-6);
        }
    }
}

#[test]
fn levers_move_the_car() {
    // A few sanity directions every Phase 3 lever relies on.
    let r = ruleset();
    let top = |d: &Design| CarSpec::new(d, &r).unwrap().top_speed_ms();
    assert!(top(&with(|d| d.aero.rear_wing_pct = 100.0)) < top(&reference()));
    assert!(top(&with(|d| d.powertrain.engine_tier = 4)) > top(&reference()));
    assert!(top(&with(|d| d.chassis.track_width_m = 2.0)) < top(&reference()));
    assert!(top(&with(|d| d.tires.width = sim_core::TireWidth::Wide)) < top(&reference()));

    let corner = |d: &Design| Analytic::new(d, &r).cornering_limit_simple(30.0);
    assert!(
        corner(&with(|d| d.tires.compound = sim_core::TireCompound::Soft)) > corner(&reference())
    );
    assert!(corner(&with(|d| d.chassis.track_width_m = 2.0)) > corner(&reference()));
    // Roll stiffness moves grip between axles: the limiting axle changes the limit.
    assert_ne!(
        corner(&with(|d| d.chassis.roll_stiffness_front_pct = 30.0)),
        corner(&with(|d| d.chassis.roll_stiffness_front_pct = 70.0))
    );
}
