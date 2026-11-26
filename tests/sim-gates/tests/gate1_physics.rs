//! Gate 1 (BUILD.md, Phase 1), items 1 to 3: top speed, braking distance, and steady-state
//! cornering against analytic values.
//!
//! The analytic values come from `common::Model`, which this suite computes from the ruleset
//! JSON and the design (SPEC.md and crates/sim-core/PHYSICS.md), never from sim-core helpers.
//! The simulated values come from stepping a `CarState` with `Controls` and reading back the
//! state and `StepOutput`. Run with `--nocapture` to see the tables.

mod common;

use common::{Model, base_design, car_spec, rel_err, set, validate};
use serde_json::{Value, json};
use sim_core::{CarSpec, CarState, Controls, DT, StepOutput};

fn assert_valid(design: &Value) {
    let result = validate(design);
    assert_eq!(
        result["valid"],
        json!(true),
        "test design must be valid: {}\n{design}",
        result["errors"]
    );
}

// =============================================================================================
// Item 1: top speed within 2% of the analytic drag-limited value
// =============================================================================================

struct TopSpeedRun {
    terminal: f64,
    max_speed: f64,
    drift: f64,
}

/// Full throttle from a standstill for `seconds`. Terminal speed is the mean of the last 2 s;
/// `drift` is how much that mean moved from the 2 s before (convergence check).
fn run_full_throttle(spec: &CarSpec, seconds: f64) -> TopSpeedRun {
    let mut car = CarState::new(spec, 0.0, 0.0, 0.0, 0.0);
    let steps = (seconds / DT).round() as usize;
    let window = (2.0 / DT).round() as usize;
    let mut speeds = Vec::with_capacity(steps);
    let mut max_speed: f64 = 0.0;
    for _ in 0..steps {
        let out = car.step(
            spec,
            Controls {
                throttle: 1.0,
                brake: 0.0,
                steer: 0.0,
            },
        );
        max_speed = max_speed.max(out.speed_ms);
        speeds.push(out.speed_ms);
    }
    let mean = |s: &[f64]| s.iter().sum::<f64>() / s.len() as f64;
    let last = mean(&speeds[steps - window..]);
    let before = mean(&speeds[steps - 2 * window..steps - window]);
    TopSpeedRun {
        terminal: last,
        max_speed,
        drift: (last - before).abs() / last,
    }
}

/// A design whose top gear puts the engine exactly at its peak-power rpm at the power-limited
/// top speed (my own calculation), with six gears spaced geometrically from 3.0.
fn matched_gearing(mut design: Value, top_gear_scale: f64) -> Value {
    let model = Model::of(&design);
    let v = model.top_speed_power_bound();
    let (_, rpm_peak) = model.peak_power();
    let final_drive = 3.5;
    let overall = rpm_peak * std::f64::consts::TAU / 60.0 * model.r_wheel / v;
    let top = overall / final_drive * top_gear_scale;
    let first: f64 = 3.0;
    let ratios: Vec<f64> = (0..6)
        .map(|i| {
            let r = first * (top / first).powf(f64::from(i) / 5.0);
            (r * 10_000.0).round() / 10_000.0
        })
        .collect();
    set(&mut design, "/powertrain/gear_ratios", json!(ratios));
    set(&mut design, "/powertrain/final_drive", json!(final_drive));
    design
}

fn top_speed_design(
    tier: u8,
    drivetrain: &str,
    fw: f64,
    rw: f64,
    width: &str,
    track: f64,
    scale: f64,
) -> Value {
    let mut d = base_design();
    set(&mut d, "/powertrain/engine_tier", json!(tier));
    set(&mut d, "/powertrain/drivetrain", json!(drivetrain));
    set(&mut d, "/aero/front_wing_pct", json!(fw));
    set(&mut d, "/aero/rear_wing_pct", json!(rw));
    set(&mut d, "/tires/width", json!(width));
    set(&mut d, "/tires/compound", json!("hard"));
    set(&mut d, "/brakes/size_tier", json!(1));
    set(&mut d, "/chassis/track_width_m", json!(track));
    matched_gearing(d, scale)
}

#[test]
fn item1_top_speed_within_2pct_of_drag_limited_value() {
    // (label, tier, drivetrain, front wing, rear wing, tire width, track width, top-gear scale)
    let cases = [
        (
            "T1 tier1 RWD no wings",
            1,
            "RWD",
            0.0,
            0.0,
            "narrow",
            1.5,
            1.0,
        ),
        (
            "T2 tier5 RWD no wings",
            5,
            "RWD",
            0.0,
            0.0,
            "standard",
            1.75,
            1.0,
        ),
        (
            "T3 tier3 AWD full wings",
            3,
            "AWD",
            100.0,
            100.0,
            "wide",
            2.0,
            1.0,
        ),
        (
            "T4 tier4 FWD 40/60 wings",
            4,
            "FWD",
            40.0,
            60.0,
            "standard",
            1.6,
            1.0,
        ),
    ];
    println!("\nItem 1: top speed, power-matched gearing (sim vs geared analytic)");
    println!(
        "{:<26} {:>8} {:>9} {:>9} {:>9} {:>8} {:>9}",
        "case", "CdA", "sim km/h", "ana km/h", "P-bound", "err %", "max km/h"
    );
    for (label, tier, dt, fw, rw, width, track, scale) in cases {
        let design = top_speed_design(tier, dt, fw, rw, width, track, scale);
        assert_valid(&design);
        let model = Model::of(&design);
        let spec = car_spec(&design);
        let analytic = model.top_speed_geared();
        let bound = model.top_speed_power_bound();
        let run = run_full_throttle(&spec, 240.0);
        let err = rel_err(run.terminal, analytic);
        println!(
            "{:<26} {:>8.4} {:>9.2} {:>9.2} {:>9.2} {:>8.3} {:>9.2}",
            label,
            model.cda,
            run.terminal * 3.6,
            analytic * 3.6,
            bound * 3.6,
            err * 100.0,
            run.max_speed * 3.6
        );
        assert!(
            run.drift < 2e-4,
            "{label}: speed has not settled (drift {})",
            run.drift
        );
        assert!(
            err.abs() <= 0.02,
            "{label}: top speed error {:.3}%",
            err * 100.0
        );
        // Physics ceiling: a geared car can never beat peak power against drag.
        assert!(
            run.max_speed <= bound * 1.001,
            "{label}: max speed {} exceeds the power bound {}",
            run.max_speed,
            bound
        );
        // With matched gearing the geared value and the pure power bound coincide.
        assert!(
            rel_err(analytic, bound).abs() < 0.005,
            "{label}: gearing not matched"
        );
    }
}

#[test]
fn item1_note_gearing_limited_top_speed() {
    // Same engine and aero, top gear 40% too short (rev limited) or 40% too tall (over-geared).
    let cases = [
        ("G1 tier3 short top gear", 1.4),
        ("G2 tier3 tall top gear", 0.6),
    ];
    println!("\nItem 1 note: gearing-limited top speed");
    println!(
        "{:<26} {:>9} {:>9} {:>9} {:>9} {:>8}",
        "case", "sim km/h", "ana km/h", "redline", "P-bound", "err %"
    );
    for (label, scale) in cases {
        let design = top_speed_design(3, "RWD", 0.0, 0.0, "standard", 1.75, scale);
        assert_valid(&design);
        let model = Model::of(&design);
        let spec = car_spec(&design);
        let analytic = model.top_speed_geared();
        let bound = model.top_speed_power_bound();
        let redline = model.redline_speed(model.ratios.len() - 1);
        let run = run_full_throttle(&spec, 240.0);
        let err = rel_err(run.terminal, analytic);
        println!(
            "{:<26} {:>9.2} {:>9.2} {:>9.2} {:>9.2} {:>8.3}",
            label,
            run.terminal * 3.6,
            analytic * 3.6,
            redline * 3.6,
            bound * 3.6,
            err * 100.0
        );
        assert!(
            err.abs() <= 0.02,
            "{label}: top speed error {:.3}%",
            err * 100.0
        );
        assert!(
            run.max_speed <= bound * 1.001,
            "{label}: beats the power bound"
        );
        // Gearing, not drag, limits these cars: clearly below the power bound.
        assert!(
            analytic < bound * 0.97,
            "{label}: expected a gearing-limited case"
        );
        if scale > 1.0 {
            assert!(
                rel_err(analytic, redline).abs() < 1e-6,
                "{label}: expected the rev limit to set the top speed"
            );
        }
    }
}

// =============================================================================================
// First-principles audit applied to every step of the braking and cornering runs
// =============================================================================================

/// Per-step checks that hold whatever the documented model says (review brief checks (a) and
/// (b)): no tire delivers more than its peak friction times its load, with the peak friction
/// computed here from the ruleset (`mu0 * LF(Fz) * (1 - loss * wear)`, on the track surface);
/// the four loads are non-negative and sum to weight plus downforce; the aero forces are the
/// documented `q * ClA` and `q * CdA` at the speed the step started from.
#[derive(Debug, Default, Clone, Copy)]
struct Audit {
    steps: usize,
    /// Steps where some wheel was inside the onset band (0 < slide fraction < 1).
    onset_steps: usize,
    /// Largest `|F| / (mu Fz)` seen on any wheel.
    max_force_ratio: f64,
    /// Largest `|sum Fz - (m g + Df + Dr)|`, N.
    max_load_error_n: f64,
    /// Largest `|Df| + |Dr|` seen, N.
    max_downforce_n: f64,
}

impl Audit {
    fn check(&mut self, model: &Model, v_start: f64, wear_before: [f64; 4], out: &StepOutput) {
        let close = |a: f64, b: f64| (a - b).abs() <= 1e-9 * b.abs().max(1.0);
        let (df, dr) = model.downforce(v_start);
        assert!(
            close(out.downforce_front_n, df) && close(out.downforce_rear_n, dr),
            "downforce ({}, {}) vs q ClA ({df}, {dr})",
            out.downforce_front_n,
            out.downforce_rear_n
        );
        assert!(close(out.drag_n, model.drag(v_start)), "drag");
        let total: f64 = out.wheels.iter().map(|w| w.load_n).sum();
        let weight = model.m * model.g + df + dr;
        let load_err = (total - weight).abs();
        assert!(
            load_err <= 1e-9 * weight,
            "loads sum to {total} N, weight plus downforce is {weight} N"
        );
        let mut onset = false;
        for (w, wear) in out.wheels.iter().zip(wear_before) {
            assert!(w.load_n >= 0.0, "negative wheel load {w:?}");
            assert!(w.on_track, "these runs are on the track surface");
            let peak = model.cap(w.load_n) * (1.0 - model.grip_loss_full_wear * wear);
            assert!(
                close(w.capacity_n, peak),
                "capacity {} vs mu(Fz) Fz (1 - loss wear) = {peak}",
                w.capacity_n
            );
            let force = w.fx_n.hypot(w.fy_n);
            assert!(
                force <= peak * (1.0 + 1e-9) + 1e-9,
                "tire force {force} N above peak friction times load {peak} N: {w:?}"
            );
            if peak > 0.0 {
                self.max_force_ratio = self.max_force_ratio.max(force / peak);
            }
            onset |= w.slide_fraction > 0.0 && w.slide_fraction < 1.0;
        }
        self.steps += 1;
        self.onset_steps += usize::from(onset);
        self.max_load_error_n = self.max_load_error_n.max(load_err);
        self.max_downforce_n = self
            .max_downforce_n
            .max(out.downforce_front_n.abs() + out.downforce_rear_n.abs());
    }
}

// =============================================================================================
// Item 2: braking distance from 200 km/h within 5% of the analytic value
// =============================================================================================

struct BrakeRun {
    distance: f64,
    time: f64,
    lateral_drift: f64,
    any_lock: bool,
    audit: Audit,
    /// (time at the end of the step, speed at the start, deceleration during the step).
    trace: Vec<(f64, f64, f64)>,
    /// Mean tire wear (front pair, rear pair) at the start of each step of `trace`.
    wear: Vec<[f64; 2]>,
}

/// Constant brake `beta`, no throttle, wheels straight, from `v0` until the car stops.
fn run_brake(spec: &CarSpec, model: &Model, v0: f64, beta: f64) -> BrakeRun {
    let mut car = CarState::new(spec, 0.0, 0.0, 0.0, v0);
    let mut distance = 0.0;
    let mut t = 0.0;
    let mut any_lock = false;
    let mut audit = Audit::default();
    let mut trace = Vec::new();
    let mut wear = Vec::new();
    while car.speed_ms() > 1e-3 && t < 60.0 {
        let v = car.speed_ms();
        let (x0, y0) = (car.x, car.y);
        let wear_before = car.wear;
        let out = car.step(
            spec,
            Controls {
                throttle: 0.0,
                brake: beta,
                steer: 0.0,
            },
        );
        t += DT;
        distance += (car.x - x0).hypot(car.y - y0);
        any_lock |= out.lockup;
        audit.check(model, v, wear_before, &out);
        trace.push((t, v, -out.ax_body_ms2));
        wear.push([
            0.5 * (wear_before[0] + wear_before[1]),
            0.5 * (wear_before[2] + wear_before[3]),
        ]);
    }
    assert!(car.speed_ms() <= 1e-3, "car did not stop within 60 s");
    BrakeRun {
        distance,
        time: t,
        lateral_drift: car.y.abs(),
        any_lock,
        audit,
        trace,
        wear,
    }
}

/// Whether the documented model predicts a lockup anywhere in a stop from `v0`: in the steady
/// state at some speed, or on the first steps, before the load-transfer lag has moved any
/// load forward (PHYSICS.md section 4: the filtered force starts at zero).
fn predicts_lock(model: &Model, v0: f64, beta: f64) -> bool {
    let (bf, br) = model.brake_demands(beta);
    let (front0, rear0) = model.axle_loads_static(v0);
    let at_start = bf > model.cap(front0 / 2.0) || br > model.cap(rear0 / 2.0);
    at_start || model.locks_during_stop(v0, beta)
}

type BrakeCase = (
    &'static str,
    f64,
    f64,
    u8,
    f64,
    &'static str,
    &'static str,
    u8,
    &'static str,
    f64,
);

/// (label, front wing, rear wing, brake tier, bias, compound, width, engine tier, drivetrain,
/// weight front %). B6 and B7 are set up so no wheel locks in the steady state (closed form).
const BRAKE_CASES: [BrakeCase; 7] = [
    (
        "B1 no wing, brake1, 60%",
        0.0,
        0.0,
        1,
        60.0,
        "hard",
        "narrow",
        2,
        "RWD",
        47.0,
    ),
    (
        "B2 full wing, brake3, 60%",
        100.0,
        100.0,
        3,
        60.0,
        "soft",
        "wide",
        2,
        "RWD",
        47.0,
    ),
    (
        "B3 no wing, brake3, 75%",
        0.0,
        0.0,
        3,
        75.0,
        "medium",
        "standard",
        3,
        "FWD",
        47.0,
    ),
    (
        "B4 full wing, brake2, 50%",
        100.0,
        100.0,
        2,
        50.0,
        "hard",
        "standard",
        2,
        "AWD",
        47.0,
    ),
    (
        "B5 no wing, brake2, 55%",
        0.0,
        0.0,
        2,
        55.0,
        "soft",
        "wide",
        3,
        "RWD",
        47.0,
    ),
    (
        "B6 no wing, brake1, 50%",
        0.0,
        0.0,
        1,
        50.0,
        "soft",
        "wide",
        2,
        "RWD",
        40.0,
    ),
    (
        "B7 full wing, brake1, 50%",
        100.0,
        100.0,
        1,
        50.0,
        "soft",
        "wide",
        2,
        "RWD",
        40.0,
    ),
];

fn brake_design(case: &BrakeCase) -> Value {
    let (_, fw, rw, brake, bias, compound, width, tier, dt, wd) = *case;
    let mut d = base_design();
    set(&mut d, "/aero/front_wing_pct", json!(fw));
    set(&mut d, "/aero/rear_wing_pct", json!(rw));
    set(&mut d, "/brakes/size_tier", json!(brake));
    set(&mut d, "/brakes/bias_front_pct", json!(bias));
    set(&mut d, "/tires/compound", json!(compound));
    set(&mut d, "/tires/width", json!(width));
    set(&mut d, "/powertrain/engine_tier", json!(tier));
    set(&mut d, "/powertrain/drivetrain", json!(dt));
    set(&mut d, "/chassis/weight_dist_front_pct", json!(wd));
    d
}

#[test]
fn item2_braking_from_200kph_within_5pct() {
    let v0 = 200.0 / 3.6;
    println!("\nItem 2: braking from 200 km/h, brake 1.0 (sim vs integrated steady-state decel)");
    println!(
        "{:<27} {:>6} {:>7} {:>7} {:>6} {:>7} {:>6} {:>7} {:>7} {:>5} {:>5} {:>6} {:>7}",
        "case",
        "mass",
        "sim m",
        "0.3.0",
        "err%",
        "0.2.0",
        "err%",
        "ideal",
        "closed",
        "lockA",
        "lockS",
        "onset",
        "max F/C"
    );
    for case in &BRAKE_CASES {
        let label = case.0;
        let d = brake_design(case);
        assert_valid(&d);
        let model = Model::of(&d);
        let spec = car_spec(&d);

        let analytic = model.stopping_distance(v0, |v| model.brake_decel(v, 1.0));
        let analytic_old = model.stopping_distance(v0, |v| model.brake_decel_v020(v, 1.0));
        let ideal = model.stopping_distance(v0, |v| model.ideal_decel(v));
        let steady_lock = model.locks_during_stop(v0, 1.0);
        let locks = predicts_lock(&model, v0, 1.0);
        let k = model.k_drag();
        let closed = model.m / (2.0 * k) * (1.0 + k * v0 * v0 / model.brake_max).ln();
        let run = run_brake(&spec, &model, v0, 1.0);
        let err = rel_err(run.distance, analytic);
        let err_old = rel_err(run.distance, analytic_old);
        println!(
            "{:<27} {:>6.1} {:>7.2} {:>7.2} {:>6.2} {:>7.2} {:>6.2} {:>7.2} {:>7} {:>5} {:>5} {:>6} {:>7.5}",
            label,
            model.m,
            run.distance,
            analytic,
            err * 100.0,
            analytic_old,
            err_old * 100.0,
            ideal,
            if steady_lock {
                "-".to_string()
            } else {
                format!("{closed:.2}")
            },
            locks,
            run.any_lock,
            run.audit.onset_steps,
            run.audit.max_force_ratio,
        );
        assert!(
            err.abs() <= 0.05,
            "{label}: braking distance error {:.2}%",
            err * 100.0
        );
        // No car stops shorter than its tires allow.
        assert!(
            run.distance >= ideal * 0.99,
            "{label}: beats the all-wheels-at-peak bound"
        );
        // Straight line: no yaw from symmetric braking.
        assert!(
            run.lateral_drift < 1e-6,
            "{label}: drifted {} m sideways",
            run.lateral_drift
        );
        assert!(run.time > 0.0);
        if !steady_lock {
            // My numeric integration and the closed form agree when nothing locks.
            assert!(
                rel_err(analytic, closed).abs() < 1e-4,
                "{label}: integration check"
            );
        }
        assert_eq!(
            locks, run.any_lock,
            "{label}: lockup prediction vs simulator"
        );
    }
}

// =============================================================================================
// Item 3: steady-state cornering force within 5% of the grip and load prediction
// =============================================================================================

#[derive(Debug, Clone, Copy, Default)]
struct CornerPoint {
    steer: f64,
    lat_accel: f64,
    ay_body: f64,
    speed: f64,
    beta: f64,
}

struct CornerSweep {
    best: CornerPoint,
    points: usize,
    ended_by_spin: bool,
    audit: Audit,
}

/// Quasi-static steer sweep at constant speed. Steer rises in small steps; at each step the
/// car settles for 1.3 s with a PI speed hold on the throttle, then the last 0.5 s is
/// averaged. A point counts when speed, yaw rate and gear were steady over the window. The
/// result is the largest steady lateral acceleration `V * r` (centripetal, from the state).
/// Every step goes through the first-principles audit.
fn corner_sweep(spec: &CarSpec, model: &Model, v_target: f64) -> CornerSweep {
    let mut car = CarState::new(spec, 0.0, 0.0, 0.0, v_target);
    let mut integ = 0.0_f64;
    let mut steer = 0.0_f64;
    let mut best = CornerPoint::default();
    let mut points = 0;
    let mut ended_by_spin = false;
    let mut audit = Audit::default();
    let (kp, ki) = (0.6, 0.8);

    let ramp_steps = (0.2 / DT).round() as usize;
    let hold_steps = (1.3 / DT).round() as usize;
    let window = (0.5 / DT).round() as usize;

    let mut step_once = |car: &mut CarState, steer_cmd: f64, integ: &mut f64| {
        let err = v_target - car.speed_ms();
        *integ = (*integ + err * DT).clamp(-0.5, 1.0 / ki);
        let u = kp * err + ki * *integ;
        let controls = Controls {
            throttle: u.clamp(0.0, 1.0),
            brake: (-u * 0.2).clamp(0.0, 1.0),
            steer: steer_cmd,
        };
        let v = car.speed_ms();
        let wear_before = car.wear;
        let out = car.step(spec, controls);
        audit.check(model, v, wear_before, &out);
        (out, u)
    };

    // Settle straight first.
    for _ in 0..(2.0 / DT) as usize {
        step_once(&mut car, 0.0, &mut integ);
    }

    let mut below_peak = 0;
    let increment = 0.004;
    while steer + increment <= 1.0 {
        let start = steer;
        let target = steer + increment;
        steer = target;
        let mut lat = 0.0;
        let mut ay = 0.0;
        let mut spd = 0.0;
        let mut beta_sum = 0.0;
        let mut r_min = f64::INFINITY;
        let mut r_max = f64::NEG_INFINITY;
        let mut v_min = f64::INFINITY;
        let mut v_max = f64::NEG_INFINITY;
        let mut shifted = false;
        let mut saturated = false;
        let mut spun = false;
        for i in 0..(ramp_steps + hold_steps) {
            let s = if i < ramp_steps {
                start + (target - start) * (i + 1) as f64 / ramp_steps as f64
            } else {
                target
            };
            let (out, u) = step_once(&mut car, s, &mut integ);
            let (vxb, vyb) = car.body_velocity();
            let beta = vyb.atan2(vxb);
            if beta.abs() > 0.6 || car.speed_ms() < 0.7 * v_target {
                spun = true;
                break;
            }
            if i >= ramp_steps + hold_steps - window {
                let v = car.speed_ms();
                lat += v * car.yaw_rate;
                ay += out.ay_body_ms2;
                spd += v;
                beta_sum += beta;
                r_min = r_min.min(car.yaw_rate);
                r_max = r_max.max(car.yaw_rate);
                v_min = v_min.min(v);
                v_max = v_max.max(v);
                shifted |= out.shifting;
                saturated |= u >= 1.0;
            }
        }
        if spun {
            ended_by_spin = true;
            break;
        }
        let n = window as f64;
        let point = CornerPoint {
            steer,
            lat_accel: lat / n,
            ay_body: ay / n,
            speed: spd / n,
            beta: beta_sum / n,
        };
        let r_mean = 0.5 * (r_min + r_max);
        let steady = (point.speed - v_target).abs() < 0.005 * v_target
            && (v_max - v_min) < 0.005 * v_target
            && (r_max - r_min) < 0.01 * r_mean.abs() + 1e-3
            && !shifted
            && !saturated;
        if steady {
            points += 1;
            if point.lat_accel > best.lat_accel {
                best = point;
                below_peak = 0;
            } else if point.lat_accel < 0.9 * best.lat_accel {
                below_peak += 1;
            }
        }
        // Well past the peak in steady understeer: nothing more to find.
        if below_peak >= 25 {
            break;
        }
    }
    CornerSweep {
        best,
        points,
        ended_by_spin,
        audit,
    }
}

/// Steady cornering held by a yaw-rate controller instead of a fixed steer angle. A car whose
/// rear axle saturates first can be open-loop unstable before its grip limit: at a fixed steer
/// it spins before reaching the steady state the gate asks about, although that steady state
/// exists and a driver holds it. Here the target lateral acceleration `A` rises in steps of
/// 0.05 m/s^2; at each the steer is a PI loop on the yaw rate `A / V`, the throttle the same
/// PI speed hold as the sweep. A point counts when speed, yaw rate and body slip angle were all
/// steady over the last 0.5 s of a 2.5 s hold and neither input was saturated, so `V * r` is
/// the centripetal acceleration. Every step goes through the first-principles audit.
fn corner_hold(spec: &CarSpec, model: &Model, v_target: f64, from: f64, to: f64) -> CornerSweep {
    let mut car = CarState::new(spec, 0.0, 0.0, 0.0, v_target);
    let (mut iv, mut ir) = (0.0_f64, 0.0_f64);
    let (kp_r, ki_r) = (1.0, 3.0);
    let mut best = CornerPoint::default();
    let mut points = 0;
    let mut ended_by_spin = false;
    let mut audit = Audit::default();
    let hold = (2.5 / DT).round() as usize;
    let window = (0.5 / DT).round() as usize;
    let mut a = from;
    'targets: while a <= to {
        let r_target = a / v_target;
        let (mut lat, mut ay, mut spd, mut steer_sum, mut beta_sum) = (0.0, 0.0, 0.0, 0.0, 0.0);
        let (mut r_min, mut r_max) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut v_min, mut v_max) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut b_min, mut b_max) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut shifted, mut saturated) = (false, false);
        for i in 0..hold {
            let err_v = v_target - car.speed_ms();
            iv = (iv + err_v * DT).clamp(-0.5, 1.0 / 0.8);
            let u = 0.6 * err_v + 0.8 * iv;
            let err_r = r_target - car.yaw_rate;
            ir = (ir + err_r * DT).clamp(-1.0, 1.0);
            let steer = (kp_r * err_r + ki_r * ir).clamp(-1.0, 1.0);
            let controls = Controls {
                throttle: u.clamp(0.0, 1.0),
                brake: (-u * 0.2).clamp(0.0, 1.0),
                steer,
            };
            let v = car.speed_ms();
            let wear_before = car.wear;
            let out = car.step(spec, controls);
            audit.check(model, v, wear_before, &out);
            let (vxb, vyb) = car.body_velocity();
            let beta = vyb.atan2(vxb);
            if beta.abs() > 0.6 || car.speed_ms() < 0.7 * v_target {
                ended_by_spin = true;
                break 'targets;
            }
            if i >= hold - window {
                let v = car.speed_ms();
                lat += v * car.yaw_rate;
                ay += out.ay_body_ms2;
                spd += v;
                steer_sum += steer;
                beta_sum += beta;
                r_min = r_min.min(car.yaw_rate);
                r_max = r_max.max(car.yaw_rate);
                v_min = v_min.min(v);
                v_max = v_max.max(v);
                b_min = b_min.min(beta);
                b_max = b_max.max(beta);
                shifted |= out.shifting;
                saturated |= u >= 1.0 || steer.abs() >= 1.0;
            }
        }
        let n = window as f64;
        let point = CornerPoint {
            steer: steer_sum / n,
            lat_accel: lat / n,
            ay_body: ay / n,
            speed: spd / n,
            beta: beta_sum / n,
        };
        let r_mean = 0.5 * (r_min + r_max);
        let steady = (point.speed - v_target).abs() < 0.005 * v_target
            && (v_max - v_min) < 0.005 * v_target
            && (r_max - r_min) < 0.01 * r_mean.abs() + 1e-3
            && (b_max - b_min) < 0.002
            && !shifted
            && !saturated;
        if steady {
            points += 1;
            if point.lat_accel > best.lat_accel {
                best = point;
            }
        }
        a += 0.05;
    }
    CornerSweep {
        best,
        points,
        ended_by_spin,
        audit,
    }
}

struct CornerCase {
    label: &'static str,
    /// Run on the zero-lift test ruleset (no downforce at all with the wings at 0).
    zero_lift: bool,
    drivetrain: &'static str,
    tier: u8,
    wings: (f64, f64),
    speed: f64,
    weight_front: f64,
    roll_front: f64,
}

/// (label, zero lift, drivetrain, engine tier, wings, speed, weight front %, roll front %).
type CornerRow = (
    &'static str,
    bool,
    &'static str,
    u8,
    (f64, f64),
    f64,
    f64,
    f64,
);

const fn corner(row: CornerRow) -> CornerCase {
    let (label, zero_lift, drivetrain, tier, wings, speed, weight_front, roll_front) = row;
    CornerCase {
        label,
        zero_lift,
        drivetrain,
        tier,
        wings,
        speed,
        weight_front,
        roll_front,
    }
}

const CORNER_CASES: [CornerCase; 9] = [
    corner((
        "K1 RWD no wings 25 m/s",
        false,
        "RWD",
        3,
        (0.0, 0.0),
        25.0,
        47.0,
        50.0,
    )),
    corner((
        "K2 RWD full aero 50 m/s",
        false,
        "RWD",
        4,
        (100.0, 100.0),
        50.0,
        47.0,
        50.0,
    )),
    corner((
        "K3 FWD no wings 25 m/s",
        false,
        "FWD",
        3,
        (0.0, 0.0),
        25.0,
        55.0,
        55.0,
    )),
    corner((
        "K4 FWD full aero 50 m/s",
        false,
        "FWD",
        4,
        (100.0, 100.0),
        50.0,
        55.0,
        55.0,
    )),
    corner((
        "K5 AWD 60/60 aero 40 m/s",
        false,
        "AWD",
        3,
        (60.0, 60.0),
        40.0,
        50.0,
        70.0,
    )),
    corner((
        "K6 RWD no wings rear-lim",
        false,
        "RWD",
        3,
        (0.0, 0.0),
        25.0,
        40.0,
        30.0,
    )),
    corner((
        "K1z RWD zero lift 25 m/s",
        true,
        "RWD",
        3,
        (0.0, 0.0),
        25.0,
        47.0,
        50.0,
    )),
    corner((
        "K3z FWD zero lift 25 m/s",
        true,
        "FWD",
        3,
        (0.0, 0.0),
        25.0,
        55.0,
        55.0,
    )),
    corner((
        "K6z RWD zero lift rear-lim",
        true,
        "RWD",
        3,
        (0.0, 0.0),
        25.0,
        40.0,
        30.0,
    )),
];

#[test]
fn item3_steady_state_cornering_within_5pct() {
    println!("\nItem 3: steady-state cornering, max steady V*r over a quasi-static steer sweep");
    println!(
        "  plain = grip-and-load bound (no drive force, no steer tilt); refined = PHYSICS.md 8.3"
    );
    println!(
        "{:<27} {:>5} {:>7} {:>7} {:>6} {:>7} {:>6} {:>7} {:>6} {:>7} {:>4} {:>8}",
        "case",
        "limit",
        "sim",
        "plain",
        "err%",
        "ref0.3",
        "err%",
        "ref0.2",
        "err%",
        "total",
        "pts",
        "max F/C"
    );
    let mut outside_plain = Vec::new();
    for case in &CORNER_CASES {
        let rules = if case.zero_lift {
            common::rules_json_zero_lift()
        } else {
            common::rules_json()
        };
        let mut d = base_design();
        if case.zero_lift {
            set(&mut d, "/ruleset", json!(common::ZERO_LIFT));
        }
        set(&mut d, "/powertrain/drivetrain", json!(case.drivetrain));
        set(&mut d, "/powertrain/engine_tier", json!(case.tier));
        set(&mut d, "/aero/front_wing_pct", json!(case.wings.0));
        set(&mut d, "/aero/rear_wing_pct", json!(case.wings.1));
        set(
            &mut d,
            "/chassis/weight_dist_front_pct",
            json!(case.weight_front),
        );
        set(
            &mut d,
            "/chassis/roll_stiffness_front_pct",
            json!(case.roll_front),
        );
        set(&mut d, "/brakes/size_tier", json!(1));
        let verdict = common::validate_with(&d, &rules);
        assert_eq!(verdict["valid"], json!(true), "{}: {verdict}", case.label);
        let model = Model::new(&d, &rules);
        let spec = common::car_spec_with(&d, &rules);
        let v = case.speed;

        let (plain, axle) = model.corner_limit_simple(v);
        let (refined, _) = model.corner_limit_refined(v);
        let (refined_old, _) = model.corner_limit_refined_v020(v);
        let total = model.corner_limit_total_grip(v);
        let sweep = corner_sweep(&spec, &model, v);
        let held = corner_hold(&spec, &model, v, 0.6 * refined, 1.1 * total);
        let sim = sweep.best.lat_accel;
        let sim_held = held.best.lat_accel;
        let err_held = rel_err(sim_held, refined);
        let err_plain = rel_err(sim, plain);
        let err_refined = rel_err(sim, refined);
        let err_old = rel_err(sim, refined_old);
        println!(
            "{:<27} {:>5} {:>7.3} {:>7.3} {:>6.2} {:>7.3} {:>6.2} {:>7.3} {:>6.2} {:>7.3} {:>4} {:>8.6}",
            case.label,
            axle,
            sim,
            plain,
            err_plain * 100.0,
            refined,
            err_refined * 100.0,
            refined_old,
            err_old * 100.0,
            total,
            sweep.points,
            sweep.audit.max_force_ratio,
        );
        println!(
            "    yaw-rate hold: {:.3} m/s^2 ({:+.2}% from refined), steer {:.3}, beta {:.4} rad, \
             {} steady points, spin-ended {}",
            sim_held,
            err_held * 100.0,
            held.best.steer,
            held.best.beta,
            held.points,
            held.ended_by_spin,
        );
        let (delta, need) = model.corner_need(v, refined);
        println!(
            "    steer {:.3} speed {:.3} beta {:.4} rad, cornering force {:.0} N, ay_body {:.3}, \
             spin-ended {}, F_need {:.0} N (drag {:.0} N), delta {:.3} rad, onset steps {}, \
             max |Df|+|Dr| {:.3} N",
            sweep.best.steer,
            sweep.best.speed,
            sweep.best.beta,
            model.m * sim,
            sweep.best.ay_body,
            sweep.ended_by_spin,
            need,
            model.drag(v),
            delta,
            sweep.audit.onset_steps,
            sweep.audit.max_downforce_n,
        );
        if err_plain.abs() > 0.05 {
            outside_plain.push(format!(
                "{}: {:.2}% from the plain bound; the drive force F_need = {:.0} N that holds \
                 speed moves {:.0} N of load off the front axle and uses driven-tire grip, and \
                 the front force is tilted by {:.3} rad of steer",
                case.label,
                err_plain * 100.0,
                need,
                need * model.h / model.wheelbase,
                delta
            ));
        }

        assert!(sweep.points >= 20, "{}: too few steady points", case.label);
        assert!(
            held.points >= 10,
            "{}: too few steady points under the yaw-rate hold",
            case.label
        );
        // Physics ceiling: never more lateral force than all four tires' friction.
        assert!(
            sim <= total * 1.005,
            "{}: corners beyond total tire grip",
            case.label
        );
        assert!(
            sim_held <= total * 1.005,
            "{}: corners beyond total tire grip under the yaw-rate hold",
            case.label
        );
        // (d): no downforce at all on the zero-lift ruleset with the wings at 0.
        if case.zero_lift {
            assert_eq!(
                sweep.audit.max_downforce_n, 0.0,
                "{}: downforce must be exactly zero",
                case.label
            );
            assert_eq!(
                held.audit.max_downforce_n, 0.0,
                "{}: downforce must be exactly zero under the yaw-rate hold",
                case.label
            );
        } else {
            assert!(sweep.audit.max_downforce_n > 0.0);
        }
        // The gate item: the steady state, held by the yaw-rate controller, is within 5% of the
        // grip-and-load prediction of the documented model.
        assert!(
            err_held.abs() <= 0.05,
            "{}: {:.2}% from the grip-and-load prediction under the yaw-rate hold",
            case.label,
            err_held * 100.0
        );
        // The fixed-steer sweep is held to the same 5% wherever it reaches the limit. A sweep
        // that ends in a spin met an unstable car before the limit; it is reported, and it
        // still may not exceed the prediction by more than 5%.
        if sweep.ended_by_spin {
            assert!(
                err_refined <= 0.05,
                "{}: {:.2}% above the grip-and-load prediction",
                case.label,
                err_refined * 100.0
            );
            if err_refined < -0.05 {
                outside_plain.push(format!(
                    "{}: the fixed-steer sweep spun at {:.2}% from the prediction; the car is \
                     open-loop unstable before its limit, and the yaw-rate hold reaches {:+.2}%",
                    case.label,
                    err_refined * 100.0,
                    err_held * 100.0
                ));
            }
        } else {
            assert!(
                err_refined.abs() <= 0.05,
                "{}: {:.2}% from the grip-and-load prediction",
                case.label,
                err_refined * 100.0
            );
        }
    }
    for note in &outside_plain {
        println!("  NOTE {note}");
    }
}

// =============================================================================================
// First-principles checks (c), (d), (e)
// =============================================================================================

/// (c) A car holding a steady speed pushes on the ground with a drive force equal to drag.
/// Drag acts at the CG (PHYSICS.md section 3), the drive force at the ground `h` below it, so
/// the couple `D h` must move exactly `D h / L` of load from the front axle to the rear.
/// Coasting (no tire force) must move none. Checked as a pitch-moment balance about the CG.
#[test]
fn fp_c_drive_force_at_steady_speed_shifts_load_rearward_by_the_couple() {
    println!("\n(c) steady-speed load shift: rear axle gain vs drag couple D h / L");
    println!(
        "{:<28} {:>7} {:>8} {:>8} {:>9} {:>9} {:>8} {:>10}",
        "case", "V m/s", "drag N", "tire N", "shift N", "D h/L N", "err %", "moment res"
    );
    let held = |design: &Value, label: &'static str, hold: Option<f64>| {
        assert_valid(design);
        (label, design.clone(), hold)
    };
    let cases = [
        held(
            &top_speed_design(5, "RWD", 0.0, 0.0, "standard", 1.75, 1.0),
            "T2 top speed RWD",
            None,
        ),
        held(
            &top_speed_design(3, "AWD", 100.0, 100.0, "wide", 2.0, 1.0),
            "T3 top speed AWD wings",
            None,
        ),
        held(
            &top_speed_design(4, "FWD", 40.0, 60.0, "standard", 1.6, 1.0),
            "T4 top speed FWD wings",
            None,
        ),
        held(&base_design(), "base held at 40 m/s", Some(40.0)),
    ];
    for (label, design, hold) in cases {
        let model = Model::of(&design);
        let spec = car_spec(&design);
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, hold.unwrap_or(0.0));
        let mut integ = 0.0;
        let mut last = None;
        for _ in 0..(240.0 / DT) as usize {
            let throttle = match hold {
                None => 1.0,
                Some(target) => {
                    let err = target - car.speed_ms();
                    integ = (integ + err * DT).clamp(0.0, 2.0);
                    (0.6 * err + 0.8 * integ).clamp(0.0, 1.0)
                }
            };
            let v = car.speed_ms();
            let out = car.step(
                &spec,
                Controls {
                    throttle,
                    brake: 0.0,
                    steer: 0.0,
                },
            );
            last = Some((v, out));
        }
        let (v, out) = last.expect("ran");
        let drag = model.drag(v);
        let (tire_fx, _) = out.tire_force_body_n();
        let (front0, rear0) = model.axle_loads_static(v);
        let (df, dr) = model.downforce(v);
        let front = out.wheels[0].load_n + out.wheels[1].load_n;
        let rear = out.wheels[2].load_n + out.wheels[3].load_n;
        let shift = rear - rear0;
        let expected = drag * model.h / model.wheelbase;
        let err = rel_err(shift, expected);
        // Pitch moment about the CG, nose-up positive: drive force at the ground (h below),
        // axle reactions at +a and -b, downforce at the axles.
        let moment = tire_fx * model.h + (front - df) * model.a - (rear - dr) * model.b;
        let moment_rel = moment / (model.m * model.g * model.wheelbase);
        println!(
            "{:<28} {:>7.3} {:>8.1} {:>8.1} {:>9.2} {:>9.2} {:>8.4} {:>10.2e}",
            label,
            v,
            drag,
            tire_fx,
            shift,
            expected,
            err * 100.0,
            moment_rel
        );
        assert!(
            rel_err(tire_fx, drag).abs() < 2e-3,
            "{label}: not at a steady speed"
        );
        assert!(shift > 0.0, "{label}: drive force must load the rear axle");
        assert!(
            (front0 - front - shift).abs() < 1e-6 * front0,
            "{label}: what the rear gains the front loses"
        );
        assert!(
            err.abs() < 2e-3,
            "{label}: shift {shift} N vs D h / L {expected} N"
        );
        assert!(
            moment_rel.abs() < 1e-4,
            "{label}: pitch moment does not balance"
        );
    }

    // Coasting: drag alone, at the CG, moves no load at any speed.
    let design = top_speed_design(3, "AWD", 100.0, 100.0, "wide", 2.0, 1.0);
    let model = Model::of(&design);
    let spec = car_spec(&design);
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 70.0);
    let mut worst: f64 = 0.0;
    for _ in 0..(10.0 / DT) as usize {
        let v = car.speed_ms();
        let out = car.step(&spec, Controls::default());
        let (front0, rear0) = model.axle_loads_static(v);
        let front = out.wheels[0].load_n + out.wheels[1].load_n;
        let rear = out.wheels[2].load_n + out.wheels[3].load_n;
        worst = worst.max((front - front0).abs()).max((rear - rear0).abs());
    }
    println!(
        "  coasting 70 m/s -> {:.2} m/s over 10 s: largest axle load change {worst:.3e} N",
        car.speed_ms()
    );
    assert!(worst < 1e-6, "coasting moved {worst} N of load");
}

/// (d) With both wings at 0 on the zero-lift ruleset, no downforce at any speed, on either
/// axle, exactly. (The cornering cases K1z, K3z, K6z check the same on every step of item 3.)
#[test]
fn fp_d_zero_lift_ruleset_and_zero_wings_give_exactly_zero_downforce() {
    let rules = common::rules_json_zero_lift();
    let mut d = base_design();
    set(&mut d, "/ruleset", json!(common::ZERO_LIFT));
    let verdict = common::validate_with(&d, &rules);
    assert_eq!(verdict["valid"], json!(true), "{verdict}");
    assert_eq!(
        verdict["derived"]["downforce_area_m2"],
        json!(0.0),
        "{verdict}"
    );
    let spec = common::car_spec_with(&d, &rules);
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 90.0);
    for k in 0..(30.0 / DT) as usize {
        let steer = if k % 2000 < 1000 { 0.05 } else { -0.05 };
        let out = car.step(
            &spec,
            Controls {
                throttle: 1.0,
                brake: 0.0,
                steer,
            },
        );
        assert_eq!(out.downforce_front_n, 0.0, "front downforce at step {k}");
        assert_eq!(out.downforce_rear_n, 0.0, "rear downforce at step {k}");
    }
    // The base ruleset's body lift is not zero, so the variant is what makes the case clean.
    assert!(common::num(&common::rules_json(), "/components/aero/body_cl_a") > 0.0);
    println!(
        "\n(d) zero-lift variant, wings 0, 90 m/s start, 30 s weaving: Df = Dr = 0 on every step"
    );
}

/// Reversals of the deceleration after the load-transfer transient and above the brake-fade
/// band: how many times the step-to-step change of the deceleration changes sign, and the
/// largest swing between two consecutive turning points relative to the mean deceleration.
/// A step-to-step limit cycle reverses on almost every step; a settled run, whose steady
/// state only drifts with speed (drag, downforce, wheels entering the onset band), reverses
/// at most a few times.
fn reversals(trace: &[(f64, f64, f64)]) -> (usize, f64, usize) {
    let pts: Vec<f64> = trace
        .iter()
        .filter(|(t, v, _)| *t >= 0.5 && *v >= 3.0)
        .map(|p| p.2)
        .collect();
    if pts.len() < 3 {
        return (0, 0.0, pts.len());
    }
    let mean_a = pts.iter().sum::<f64>() / pts.len() as f64;
    let mut count = 0;
    let mut last_sign = 0.0;
    let mut turning = vec![pts[0]];
    for k in 1..pts.len() {
        let d = pts[k] - pts[k - 1];
        if d.abs() > 1e-9 * mean_a {
            let s = d.signum();
            if last_sign != 0.0 && s != last_sign {
                count += 1;
                turning.push(pts[k - 1]);
            }
            last_sign = s;
        }
    }
    let swing = if count == 0 {
        0.0
    } else {
        turning
            .windows(2)
            .skip(1)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0, f64::max)
    };
    (count, swing / mean_a, pts.len())
}

/// Steady-state deceleration `A(V)` of the documented model on a 0.05 m/s grid up to `v0`,
/// and the largest deviation a first-order lag of `transfer_time` can produce near each grid
/// speed: `tau * |dA/dt|` with `dA/dt = (dA/dV) * (-A)`, maximized over the speeds the car
/// passes in the 4 lag constants before.
struct SteadyDecel {
    dv: f64,
    a: Vec<f64>,
    lag_bound: Vec<f64>,
}

impl SteadyDecel {
    fn new(model: &Model, v0: f64, beta: f64) -> SteadyDecel {
        let dv = 0.05;
        let n = (v0 / dv).ceil() as usize + 2;
        let a: Vec<f64> = (0..=n)
            .map(|i| model.brake_decel(i as f64 * dv, beta))
            .collect();
        let rate: Vec<f64> = (0..=n)
            .map(|i| {
                let lo = i.saturating_sub(1);
                let hi = (i + 1).min(n);
                ((a[hi] - a[lo]) / ((hi - lo) as f64 * dv) * a[i]).abs()
            })
            .collect();
        let tau = model.transfer_time;
        let lag_bound = (0..=n)
            .map(|i| {
                let reach = ((4.0 * tau * a[i]) / dv).ceil() as usize;
                let top = (i + reach).min(n);
                tau * rate[i..=top].iter().copied().fold(0.0, f64::max)
            })
            .collect();
        SteadyDecel { dv, a, lag_bound }
    }

    fn at(&self, v: f64) -> (f64, f64) {
        let i = ((v / self.dv).round() as usize).min(self.a.len() - 1);
        (self.a[i], self.lag_bound[i])
    }
}

/// (e) Constant-input braking settles to the documented steady deceleration instead of a
/// step-to-step limit cycle, including brake levels that hold a wheel inside the onset band.
#[test]
fn fp_e_constant_braking_has_no_limit_cycle() {
    let v0 = 200.0 / 3.6;
    println!(
        "\n(e) constant-input braking from 200 km/h: deceleration oscillation and steady-state fit"
    );
    println!(
        "{:<27} {:>5} {:>6} {:>6} {:>5} {:>9} {:>6} {:>8} {:>9}",
        "case", "beta", "Uf mid", "Ur mid", "rev", "swing", "onset", "fit err%", "excess"
    );
    let mut onset_runs = 0;
    for case in &BRAKE_CASES {
        let d = brake_design(case);
        let model = Model::of(&d);
        let spec = car_spec(&d);
        // Full brake, half brake, and a level that holds the front at 1.05 utilization at
        // 100 km/h (inside the onset band) when the brakes can reach it.
        let mut levels = vec![1.0, 0.5];
        let target = |beta: f64| model.brake_utilization(v0 / 2.0, beta).0 - 1.05;
        if target(1.0) > 0.0 && target(0.05) < 0.0 {
            let (mut lo, mut hi) = (0.05, 1.0);
            for _ in 0..60 {
                let mid = 0.5 * (lo + hi);
                if target(mid) > 0.0 {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            levels.push(0.5 * (lo + hi));
        }
        for beta in levels {
            let run = run_brake(&spec, &model, v0, beta);
            let (count, swing, n) = reversals(&run.trace);
            let (uf, ur) = model.brake_utilization(v0 / 2.0, beta);
            let steady = SteadyDecel::new(&model, v0, beta);
            // Distance from the documented steady state beyond what the load-transfer lag
            // explains (0.2% of A allowed for the grid and the finite step).
            let mut fit: f64 = 0.0;
            let mut excess: f64 = 0.0;
            let mut worst = (0.0, 0.0, 0.0, 0.0);
            for (&(t, v, a), &[wear_f, wear_r]) in run.trace.iter().zip(&run.wear) {
                if t < 0.5 || v < 3.0 {
                    continue;
                }
                // The documented steady state on the tires as worn as they are at this step:
                // a locked stop on soft tires wears them by a few percent, and the simulator
                // grips less for it (PHYSICS.md section 5). The lag allowance is the fresh
                // model's; wear changes far more slowly than the load transfer.
                let (_, lag) = steady.at(v);
                let target = model.brake_decel_worn(v, beta, wear_f, wear_r);
                fit = fit.max((a - target).abs() / target);
                let e = (a - target).abs() - lag - 0.002 * target;
                if e > excess {
                    worst = (v, a, target, lag);
                }
                excess = excess.max(e);
            }
            println!(
                "{:<27} {:>5.3} {:>6.3} {:>6.3} {:>5} {:>9.2e} {:>6} {:>8.3} {:>9.4}",
                case.0,
                beta,
                uf,
                ur,
                count,
                swing,
                run.audit.onset_steps,
                fit * 100.0,
                excess
            );
            if excess > 0.0 {
                println!(
                    "    worst at {:.2} m/s: simulated {:.4} m/s^2, documented steady state {:.4}, \
                     lag allowance {:.4}",
                    worst.0, worst.1, worst.2, worst.3
                );
            }
            assert!(n > 100, "{}: too short a run to judge", case.0);
            if run.audit.onset_steps > 0 {
                onset_runs += 1;
            }
            assert!(
                count <= 4 && swing < 1e-3,
                "{} beta {beta}: deceleration reverses {count} times, largest swing {:.3}% of \
                 the mean",
                case.0,
                swing * 100.0
            );
            assert!(
                excess <= 0.0,
                "{} beta {beta}: deceleration {:.3}% from the documented steady state, {excess} \
                 m/s^2 more than the load-transfer lag explains",
                case.0,
                fit * 100.0
            );
        }
    }
    assert!(
        onset_runs >= 5,
        "too few runs exercised the onset band ({onset_runs})"
    );
}

/// Control for (e): the reversal detector does flag a step-to-step cycle riding on a smooth
/// deceleration (the kind a stepwise lock model produces), and passes the smooth curve alone.
#[test]
fn fp_e_reversal_detector_catches_a_step_to_step_cycle() {
    let smooth: Vec<(f64, f64, f64)> = (0..2000)
        .map(|k| {
            let t = k as f64 * DT;
            (t, 55.0 - 10.0 * t, 25.0 - 0.3 * t)
        })
        .collect();
    let (count, swing, _) = reversals(&smooth);
    assert_eq!((count, swing), (0, 0.0));
    let chatter: Vec<(f64, f64, f64)> = smooth
        .iter()
        .enumerate()
        .map(|(k, &(t, v, a))| (t, v, a * if k % 2 == 0 { 1.01 } else { 0.99 }))
        .collect();
    let (count, swing, _) = reversals(&chatter);
    assert!(count > 1000 && swing > 0.01, "{count} {swing}");
}
