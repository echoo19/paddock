#![allow(clippy::disallowed_methods)] // Test-side bounds need not match WASM bit for bit.
//! Property test: 10,000 random valid designs under random scripted inputs never produce a NaN
//! or infinite value, and stay physically bounded. Uses the crate's own seeded PRNG, so every
//! run checks the same designs.

mod common;

use serde_json::{Value, json};
use sim_core::rng::Rng;
use sim_core::{
    CarSpec, CarState, Controls, DT, Design, Ruleset, ScriptedRequest, StepOutput, api,
    validate::validate_design,
};

use common::read_repo_json;

const DESIGNS: usize = 10_000;
/// Simulated seconds per design on the native stepping API.
const SECONDS: f64 = 4.0;
/// Every this many designs also goes through the full `run_scripted` path with a replay.
const SCRIPTED_EVERY: usize = 250;

fn pick<'a>(rng: &mut Rng, options: &[&'a str]) -> &'a str {
    options[rng.below(options.len() as u32) as usize]
}

/// A random design inside the ruleset limits. It may break the budget or minimum mass.
fn random_design(rng: &mut Rng, r: &Ruleset) -> Value {
    let l = &r.limits;
    let range = |rng: &mut Rng, [lo, hi]: [f64; 2]| {
        // A quarter of the time sit exactly on a bound, to exercise the extremes.
        match rng.below(8) {
            0 => lo,
            1 => hi,
            _ => rng.range(lo, hi),
        }
    };
    let gears = 1 + rng.below(l.gear_count[1] as u32) as usize;
    let mut ratios: Vec<f64> = (0..gears).map(|_| range(rng, l.gear_ratio)).collect();
    ratios.sort_by(|a, b| b.total_cmp(a));
    ratios.dedup();
    json!({
        "ruleset": r.id,
        "chassis": {
            "wheelbase_m": range(rng, l.wheelbase_m),
            "track_width_m": range(rng, l.track_width_m),
            "weight_dist_front_pct": range(rng, l.weight_dist_front_pct),
            "roll_stiffness_front_pct": range(rng, l.roll_stiffness_front_pct),
        },
        "powertrain": {
            "engine_tier": 1 + rng.below(5),
            "drivetrain": pick(rng, &["FWD", "RWD", "AWD"]),
            "gear_ratios": ratios,
            "final_drive": range(rng, l.final_drive),
        },
        "aero": {
            "front_wing_pct": range(rng, l.front_wing_pct),
            "rear_wing_pct": range(rng, l.rear_wing_pct),
        },
        "tires": {
            "compound": pick(rng, &["soft", "medium", "hard"]),
            "width": pick(rng, &["narrow", "standard", "wide"]),
        },
        "brakes": {
            "size_tier": 1 + rng.below(3),
            "bias_front_pct": range(rng, l.brake_bias_front_pct),
        },
    })
}

fn random_valid_design(rng: &mut Rng, r: &Ruleset) -> Design {
    loop {
        let value = random_design(rng, r);
        if validate_design(&value, r).unwrap().valid {
            return serde_json::from_value(value).unwrap();
        }
    }
}

/// Piecewise-constant random inputs, including full lock, both pedals, and nothing at all.
fn random_controls(rng: &mut Rng) -> Controls {
    let pedal = |rng: &mut Rng| match rng.below(4) {
        0 => 0.0,
        1 => 1.0,
        _ => rng.next_f64(),
    };
    Controls {
        throttle: pedal(rng),
        brake: if rng.below(3) == 0 { pedal(rng) } else { 0.0 },
        steer: match rng.below(5) {
            0 => -1.0,
            1 => 1.0,
            2 => 0.0,
            _ => rng.range(-1.0, 1.0),
        },
    }
}

fn check(out: &StepOutput, car: &CarState, spec: &CarSpec, design: usize, step: usize) {
    let fail = |what: &str, v: f64| panic!("design {design} step {step}: {what} = {v}");
    let finite = |what: &str, v: f64| {
        if !v.is_finite() {
            fail(what, v);
        }
    };
    for (what, v) in [
        ("x", car.x),
        ("y", car.y),
        ("heading", car.heading),
        ("vx", car.vx),
        ("vy", car.vy),
        ("yaw_rate", car.yaw_rate),
        ("ax", out.ax_body_ms2),
        ("ay", out.ay_body_ms2),
        ("yaw_accel", out.yaw_accel_rads2),
        ("rpm", out.rpm),
        ("drag", out.drag_n),
    ] {
        finite(what, v);
    }
    for w in &out.wheels {
        for (what, v) in [
            ("load", w.load_n),
            ("fx", w.fx_n),
            ("fy", w.fy_n),
            ("slip", w.slip_angle_rad),
            ("mu", w.mu),
            ("power", w.sliding_power_w),
        ] {
            finite(what, v);
        }
        if !(0.0..=1.0).contains(&w.wear) {
            fail("wear", w.wear);
        }
        if w.load_n < 0.0 {
            fail("load", w.load_n);
        }
    }
    // Load is conserved: the four loads sum to weight plus downforce, none negative.
    let total: f64 = out.wheels.iter().map(|w| w.load_n).sum();
    let expected = spec.mass_kg * spec.gravity_ms2 + out.downforce_front_n + out.downforce_rear_n;
    if (total - expected).abs() > 1e-9 * expected {
        fail("load sum minus weight plus downforce", total - expected);
    }
    for w in &out.wheels {
        if w.fx_n.hypot(w.fy_n) > w.capacity_n * (1.0 + 1e-9) + 1e-9 {
            fail(
                "tire force over capacity",
                w.fx_n.hypot(w.fy_n) - w.capacity_n,
            );
        }
    }
    // Physical bounds: no car in this ruleset reaches 120 m/s, spins faster than 30 rad/s,
    // or pulls more than 10 g.
    if out.speed_ms > 120.0 {
        fail("speed", out.speed_ms);
    }
    if car.yaw_rate.abs() > 30.0 {
        fail("yaw rate", car.yaw_rate);
    }
    if out.ax_body_ms2.hypot(out.ay_body_ms2) > 100.0 {
        fail("acceleration", out.ax_body_ms2.hypot(out.ay_body_ms2));
    }
}

#[test]
fn random_valid_designs_stay_finite_and_bounded() {
    let ruleset: Ruleset =
        serde_json::from_value(read_repo_json("rules/formula-a-v1.json")).unwrap();
    let track = read_repo_json("schemas/examples/track.example.json");
    let mut rng = Rng::new(20_261_123);
    let steps = (SECONDS / DT) as usize;
    let mut total_steps = 0usize;
    for index in 0..DESIGNS {
        let design = random_valid_design(&mut rng, &ruleset);
        let spec = CarSpec::new(&design, &ruleset).unwrap();
        let initial = match rng.below(3) {
            0 => 0.0,
            _ => rng.range(0.0, 80.0),
        };
        let mut car = CarState::new(&spec, 0.0, 0.0, rng.range(-3.2, 3.2), initial);
        let mut controls = random_controls(&mut rng);
        let mut surface = [true; 4];
        let mut inputs = vec![];
        for step in 0..steps {
            if rng.below(60) == 0 {
                controls = random_controls(&mut rng);
            }
            if rng.below(120) == 0 {
                // Now and then put some wheels on the off-track surface.
                surface = if rng.below(2) == 0 {
                    [true; 4]
                } else {
                    [0, 1, 2, 3].map(|_| rng.below(2) == 0)
                };
            }
            if step % 24 == 0 {
                inputs.push(json!({
                    "t_s": step as f64 * DT, "throttle": controls.throttle,
                    "brake": controls.brake, "steer": controls.steer,
                }));
            }
            let out = car.step_on(&spec, controls, surface);
            check(&out, &car, &spec, index, step);
            total_steps += 1;
        }

        if index % SCRIPTED_EVERY == 0 {
            let request: ScriptedRequest = serde_json::from_value(json!({
                "design": design, "ruleset": ruleset, "track": track, "seed": index,
                "duration_s": 30.0, "initial_speed_ms": initial, "inputs": inputs,
            }))
            .unwrap();
            let out = api::run_scripted(&request).unwrap();
            let text = serde_json::to_string(&out).unwrap();
            assert!(
                !text.contains("NaN") && !text.contains("inf"),
                "design {index}"
            );
            for v in [
                out.final_state.x,
                out.final_state.y,
                out.max_speed_ms,
                out.distance_m,
            ] {
                assert!(v.is_finite(), "design {index}");
            }
        }
    }
    println!("{DESIGNS} designs, {total_steps} steps, all finite and bounded");
}

#[test]
fn a_car_at_rest_stays_at_rest() {
    let ruleset: Ruleset =
        serde_json::from_value(read_repo_json("rules/formula-a-v1.json")).unwrap();
    let mut rng = Rng::new(5);
    for _ in 0..200 {
        let design = random_valid_design(&mut rng, &ruleset);
        let spec = CarSpec::new(&design, &ruleset).unwrap();
        let mut car = CarState::new(&spec, 1.0, 2.0, 0.5, 0.0);
        for controls in [
            Controls::default(),
            Controls {
                throttle: 0.0,
                brake: 1.0,
                steer: 1.0,
            },
        ] {
            for _ in 0..2400 {
                car.step(&spec, controls);
            }
            assert_eq!((car.x, car.y, car.heading), (1.0, 2.0, 0.5));
            assert_eq!(car.speed_ms(), 0.0);
        }
        // Braking a slowly rolling car stops it without reversing.
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 0.3);
        for _ in 0..2400 {
            car.step(
                &spec,
                Controls {
                    throttle: 0.0,
                    brake: 1.0,
                    steer: 0.0,
                },
            );
            assert!(car.body_velocity().0 >= 0.0);
        }
        assert!(car.speed_ms() < 1e-3);
    }
}
