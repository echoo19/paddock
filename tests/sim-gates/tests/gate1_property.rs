//! Gate 1 (BUILD.md, Phase 1), item 5: no NaN or infinite value for 10,000 random valid
//! designs, each driven with random scripted inputs. Also checks that outputs stay physically
//! bounded, that every wheel respects its friction circle, that the four wheel loads sum to
//! weight plus downforce on every step, and that the validator's verdict,
//! cost, and mass agree with an independent calculation from the ruleset (SPEC.md
//! "Regulations": budget cap and minimum mass), and with the car model's mass.

mod common;

use common::{Model, Rng, random_design, rules_json, typed_design, validate};
use serde_json::Value;
use sim_core::{CarSpec, CarState, Controls, DT, StepOutput};

const DESIGNS: usize = 10_000;
const DURATION_S: f64 = 30.0;

fn finite_state(car: &CarState) -> bool {
    [
        car.x,
        car.y,
        car.heading,
        car.vx,
        car.vy,
        car.yaw_rate,
        car.shift_timer_s,
        car.ax_body,
        car.ay_body,
    ]
    .iter()
    .chain(car.wear.iter())
    .chain(car.sliding_energy_j.iter())
    .all(|v| v.is_finite())
}

fn finite_output(out: &StepOutput) -> bool {
    let top = [
        out.ax_body_ms2,
        out.ay_body_ms2,
        out.yaw_accel_rads2,
        out.speed_ms,
        out.rpm,
        out.steer_rad,
        out.drive_force_n,
        out.brake_force_n,
        out.drag_n,
        out.downforce_front_n,
        out.downforce_rear_n,
    ];
    top.iter().all(|v| v.is_finite())
        && out.wheels.iter().all(|w| {
            [
                w.load_n,
                w.mu,
                w.capacity_n,
                w.fx_n,
                w.fy_n,
                w.slip_angle_rad,
                w.sliding_power_w,
                w.wear,
            ]
            .iter()
            .all(|v| v.is_finite())
        })
}

/// One random control segment. Extremes are common: full lock, full throttle with full
/// brake, brake while steering.
fn random_controls(rng: &mut Rng) -> Controls {
    if rng.chance(0.08) {
        return Controls {
            throttle: 1.0,
            brake: 1.0,
            steer: if rng.chance(0.5) { 1.0 } else { -1.0 },
        };
    }
    Controls {
        throttle: rng.edgy(0.0, 1.0, 0.5),
        brake: if rng.chance(0.3) {
            rng.edgy(0.0, 1.0, 0.5)
        } else {
            0.0
        },
        steer: rng.edgy(-1.0, 1.0, 0.4),
    }
}

struct DriveStats {
    max_speed: f64,
    max_yaw: f64,
    /// Steps with at least one wheel off the track surface.
    off_track_steps: usize,
}

fn drive(spec: &CarSpec, model: &Model, rng: &mut Rng, label: &str) -> DriveStats {
    let v0 = if rng.chance(0.5) {
        0.0
    } else {
        rng.range(0.0, 95.0)
    };
    let mut car = CarState::new(
        spec,
        0.0,
        0.0,
        rng.range(-std::f64::consts::PI, std::f64::consts::PI),
        v0,
    );
    // A geared car cannot go faster than peak power against drag, unless it started faster.
    // Margin for the drive force acting at the wheels of a yawing car.
    let speed_cap = v0.max(model.top_speed_power_bound()) * 1.02 + 1.0;
    let steps = (DURATION_S / DT).round() as usize;
    let mut controls = random_controls(rng);
    // Which wheels are on the track surface (sim 0.3.0: off it a tire has less grip and
    // rolling drag). Often all four, otherwise a random pattern.
    let mut surface = [true; 4];
    let mut next_change = 0usize;
    let mut stats = DriveStats {
        max_speed: 0.0,
        max_yaw: 0.0,
        off_track_steps: 0,
    };
    for k in 0..steps {
        if k >= next_change {
            controls = random_controls(rng);
            surface = if rng.chance(0.6) {
                [true; 4]
            } else {
                [
                    rng.chance(0.5),
                    rng.chance(0.5),
                    rng.chance(0.5),
                    rng.chance(0.5),
                ]
            };
            next_change = k + (rng.range(0.05, 2.0) / DT).round().max(1.0) as usize;
        }
        let v_start = car.speed_ms();
        let out = car.step_on(spec, controls, surface);
        let t = (k + 1) as f64 * DT;
        // Load is conserved: the four loads sum to weight plus downforce (PHYSICS.md section
        // 4, computed here from the ruleset), whatever the inputs.
        let (df, dr) = model.downforce(v_start);
        let weight = model.m * model.g + df + dr;
        let total: f64 = out.wheels.iter().map(|w| w.load_n).sum();
        assert!(
            (total - weight).abs() <= 1e-9 * weight,
            "{label}: loads sum to {total} N, weight plus downforce {weight} N at step {k}"
        );
        assert!(
            finite_output(&out),
            "{label}: non-finite step output at step {k}: {out:?}"
        );
        assert!(
            finite_state(&car),
            "{label}: non-finite state at step {k}: {car:?}"
        );
        let speed = car.speed_ms();
        assert!(
            speed <= speed_cap,
            "{label}: speed {speed} above the physical cap {speed_cap} at step {k}"
        );
        assert!(
            car.yaw_rate.abs() < 30.0,
            "{label}: yaw rate {} at step {k}",
            car.yaw_rate
        );
        let reach = speed_cap * t + 1.0;
        assert!(
            car.x.abs() <= reach && car.y.abs() <= reach,
            "{label}: position ({}, {}) beyond reach {reach}",
            car.x,
            car.y
        );
        assert!((-std::f64::consts::PI..=std::f64::consts::PI).contains(&car.heading));
        assert!(
            car.wear.iter().all(|w| (0.0..=1.0).contains(w)),
            "{label}: wear out of range"
        );
        assert!((1..=spec.gear_ratios.len()).contains(&usize::from(out.gear)));
        if out.wheels.iter().any(|w| !w.on_track) {
            stats.off_track_steps += 1;
        }
        for (w, on) in out.wheels.iter().zip(surface) {
            assert_eq!(w.on_track, on, "{label}: surface pattern not applied");
            assert!(
                w.load_n >= 0.0 && w.capacity_n >= 0.0 && w.mu >= 0.0,
                "{label}: {w:?}"
            );
            assert!(
                w.fx_n.hypot(w.fy_n) <= w.capacity_n * (1.0 + 1e-9) + 1e-9,
                "{label}: tire force above friction capacity at step {k}: {w:?}"
            );
        }
        stats.max_speed = stats.max_speed.max(speed);
        stats.max_yaw = stats.max_yaw.max(car.yaw_rate.abs());
    }
    stats
}

fn approx(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol
}

#[test]
fn item5_ten_thousand_random_valid_designs_stay_finite_and_bounded() {
    let rules = rules_json();
    let cap = common::num(&rules, "/budget_cap");
    let min_mass = common::num(&rules, "/min_mass_kg");
    let mut rng = Rng::new(0x5EED_0001_u64);
    let mut valid = 0usize;
    let mut over_budget = 0usize;
    let mut under_mass = 0usize;
    let mut tiers = [0usize; 5];
    let mut gear_counts = [0usize; 7];
    let mut drivetrains = std::collections::BTreeMap::new();
    let mut all_corner = 0usize;
    let mut max_speed_seen: f64 = 0.0;
    let mut max_yaw_seen: f64 = 0.0;
    let mut off_track_steps = 0usize;
    let mut total_steps = 0usize;

    while valid < DESIGNS {
        let design = random_design(&mut rng, &rules);
        let result = validate(&design);
        let my_cost = Model::cost(&design, &rules);
        let model = Model::new(&design, &rules);
        let label = format!("design #{valid}: {design}");

        // The validator's numbers match an independent calculation.
        let reported_cost = result["cost"]["total"].as_f64().expect("cost.total");
        assert!(
            approx(reported_cost, my_cost, 2e-6),
            "{label}: cost {reported_cost} vs {my_cost}"
        );
        let reported_mass = result["mass_kg"].as_f64().expect("mass_kg present");
        assert!(
            approx(reported_mass, model.m, 6e-4),
            "{label}: mass {reported_mass} vs {}",
            model.m
        );
        let should_be_valid = my_cost <= cap + 1e-9 && model.m >= min_mass - 1e-9;
        let is_valid = result["valid"] == Value::Bool(true);
        assert_eq!(is_valid, should_be_valid, "{label}: verdict {result}");
        if !is_valid {
            let codes: Vec<&str> = result["errors"]
                .as_array()
                .expect("errors")
                .iter()
                .map(|e| e["code"].as_str().expect("code"))
                .collect();
            if my_cost > cap + 1e-9 {
                over_budget += 1;
                assert!(codes.contains(&"over_budget"), "{label}: {codes:?}");
            }
            if model.m < min_mass - 1e-9 {
                under_mass += 1;
                assert!(codes.contains(&"under_min_mass"), "{label}: {codes:?}");
            }
            continue;
        }

        // Validator and car model agree on mass.
        let spec = CarSpec::new(&typed_design(&design), &common::rules_typed())
            .unwrap_or_else(|err| panic!("{label}: valid design rejected by CarSpec: {err:?}"));
        assert!(
            approx(spec.mass_kg, model.m, 1e-9),
            "{label}: CarSpec mass {}",
            spec.mass_kg
        );
        assert!(approx(spec.mass_kg, reported_mass, 6e-4));

        let stats = drive(&spec, &model, &mut rng, &label);
        max_speed_seen = max_speed_seen.max(stats.max_speed);
        max_yaw_seen = max_yaw_seen.max(stats.max_yaw);
        off_track_steps += stats.off_track_steps;
        total_steps += (DURATION_S / DT).round() as usize;

        let tier = design["powertrain"]["engine_tier"].as_u64().expect("tier");
        tiers[usize::try_from(tier).expect("tier fits") - 1] += 1;
        gear_counts[model.ratios.len()] += 1;
        *drivetrains
            .entry(
                design["powertrain"]["drivetrain"]
                    .as_str()
                    .unwrap()
                    .to_string(),
            )
            .or_insert(0usize) += 1;
        let at_bound = |p: &str, lo: f64, hi: f64| {
            let v = common::num(&design, p);
            v == lo || v == hi
        };
        if at_bound("/chassis/wheelbase_m", 2.2, 3.2)
            && at_bound("/chassis/track_width_m", 1.5, 2.0)
            && at_bound("/chassis/weight_dist_front_pct", 40.0, 60.0)
            && at_bound("/chassis/roll_stiffness_front_pct", 30.0, 70.0)
        {
            all_corner += 1;
        }
        valid += 1;
    }

    println!(
        "\nItem 5: {valid} valid designs x {DURATION_S} s random inputs ({} steps each); \
         rejected {over_budget} over budget, {under_mass} under min mass",
        (DURATION_S / DT).round()
    );
    println!("  engine tiers {tiers:?}, gear counts {gear_counts:?}, drivetrains {drivetrains:?}");
    println!("  designs with all four chassis values at a bound: {all_corner}");
    println!("  max speed seen {max_speed_seen:.2} m/s, max |yaw rate| {max_yaw_seen:.2} rad/s");
    println!("  steps with a wheel off the track surface: {off_track_steps} of {total_steps}");
    assert!(
        off_track_steps * 10 > total_steps,
        "off-track surface barely exercised"
    );

    // The generator covered the space, including its corners.
    assert!(tiers.iter().all(|&n| n > 200), "engine tiers {tiers:?}");
    assert!(
        gear_counts[1..].iter().all(|&n| n > 200),
        "gear counts {gear_counts:?}"
    );
    assert_eq!(drivetrains.len(), 3);
    assert!(all_corner > 30, "corner coverage {all_corner}");
    assert!(
        over_budget > 0 && under_mass > 0,
        "generator never hit the budget or mass limits"
    );
}
