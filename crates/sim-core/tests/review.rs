//! Regression tests for the outside review of sim 0.2.0 (`.tmp/codex/20261123-172738-31531.md`).
//! Each test is named after the finding it reproduces.

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

mod common;

use serde_json::{Value, json};
use sim_core::replay::CarRecorder;
use sim_core::{
    CarSpec, CarState, Controls, Design, ErrorCode, ReplayEvent, ReplayEventType, Ruleset,
    ScriptedRequest, StepOutput, Track, TrackModel, api,
};

use common::read_repo_json;

fn rules_value() -> Value {
    read_repo_json("rules/formula-a-v1.json")
}

fn rules() -> Ruleset {
    serde_json::from_value(rules_value()).unwrap()
}

fn reference_value() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

fn design(edit: impl FnOnce(&mut Value)) -> Design {
    let mut d = reference_value();
    edit(&mut d);
    serde_json::from_value(d).unwrap()
}

fn spec(d: &Design) -> CarSpec {
    CarSpec::new(d, &rules()).unwrap()
}

/// A circle of `radius` through `n` control points, driven clockwise on screen.
fn ring(radius: f64, n: usize, width: f64) -> Value {
    let points: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let a = 2.0 * std::f64::consts::PI * i as f64 / n as f64;
            [radius * a.cos(), radius * a.sin()]
        })
        .collect();
    json!({ "id": "ring", "name": "Ring", "kind": "mixed", "width_m": width, "control_points": points })
}

fn track(value: Value) -> Track {
    serde_json::from_value(value).unwrap()
}

fn scripted(
    d: &Design,
    t: Value,
    duration: f64,
    v0: f64,
    inputs: Value,
) -> sim_core::ScriptedResponse {
    let request: ScriptedRequest = serde_json::from_value(json!({
        "design": d, "ruleset": rules(), "track": t, "seed": 1,
        "duration_s": duration, "initial_speed_ms": v0, "inputs": inputs,
    }))
    .unwrap();
    api::run_scripted(&request).unwrap()
}

// ---------------------------------------------------------------------------------------------
// Finding 1: a lifted wheel must not create grip. Loads always sum to weight plus downforce.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_1_wheel_lift_conserves_load() {
    let d = design(|d| {
        d["chassis"]["wheelbase_m"] = json!(2.2);
        d["chassis"]["track_width_m"] = json!(1.5);
        d["chassis"]["weight_dist_front_pct"] = json!(60);
        d["chassis"]["roll_stiffness_front_pct"] = json!(30);
        d["aero"]["front_wing_pct"] = json!(100);
        d["aero"]["rear_wing_pct"] = json!(0);
        d["tires"]["compound"] = json!("soft");
        d["brakes"]["size_tier"] = json!(3);
    });
    let s = spec(&d);
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 50.0);
    let mut lifted = false;
    for step in 0..2400 {
        let out = car.step(
            &s,
            Controls {
                throttle: 0.0,
                brake: 0.0,
                steer: 0.7,
            },
        );
        let total: f64 = out.wheels.iter().map(|w| w.load_n).sum();
        let expected = s.mass_kg * s.gravity_ms2 + out.downforce_front_n + out.downforce_rear_n;
        assert!(
            (total - expected).abs() <= 1e-9 * expected,
            "step {step}: loads sum to {total}, weight plus downforce is {expected}"
        );
        for w in &out.wheels {
            assert!(w.load_n >= 0.0, "step {step}: negative load {}", w.load_n);
        }
        lifted |= out.wheels.iter().any(|w| w.load_n == 0.0);
    }
    assert!(lifted, "the scenario should lift a wheel");
}

// ---------------------------------------------------------------------------------------------
// Finding 2: timing never credits track the car did not drive.
// ---------------------------------------------------------------------------------------------

/// Moves a car through `path` (world positions, one per 1/240 s step) and returns the events.
fn drive_path(model: &TrackModel, path: &[(f64, f64)]) -> (Vec<ReplayEvent>, CarRecorder) {
    let s = spec(&design(|_| {}));
    let start = model.start();
    let mut car = CarState::new(&s, start.x, start.y, start.heading, 0.0);
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = Vec::new();
    for (k, &(x, y)) in path.iter().enumerate() {
        let t0 = k as f64 / 240.0;
        let t1 = (k + 1) as f64 / 240.0;
        car.x = x;
        car.y = y;
        recorder.after_step(model, &car, &StepOutput::default(), t0, t1, &mut events);
    }
    (events, recorder)
}

/// Positions along the centerline from `s0` to `s1` at `speed`, offset `offset` to the right.
fn along(model: &TrackModel, s0: f64, s1: f64, speed: f64, offset: f64) -> Vec<(f64, f64)> {
    let n = ((s1 - s0).abs() / speed * 240.0).ceil() as usize;
    (1..=n)
        .map(|k| {
            let s = s0 + (s1 - s0) * k as f64 / n as f64;
            let p = model.point_at(s);
            (
                p.x - offset * p.heading.sin(),
                p.y + offset * p.heading.cos(),
            )
        })
        .collect()
}

/// Straight-line positions from `a` to `b` at `speed`.
fn straight(a: (f64, f64), b: (f64, f64), speed: f64) -> Vec<(f64, f64)> {
    let len = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
    let n = (len / speed * 240.0).ceil().max(1.0) as usize;
    (1..=n)
        .map(|k| {
            let f = k as f64 / n as f64;
            (a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f)
        })
        .collect()
}

fn times(events: &[ReplayEvent], kind: ReplayEventType) -> Vec<f64> {
    events
        .iter()
        .filter(|e| e.kind == kind)
        .map(|e| e.time_s.unwrap())
        .collect()
}

#[test]
fn finding_2_review_ring_shortcut_earns_nothing() {
    // The review's scenario: 8 m ring of radius 45 m, reference car at 18 m/s turning inside.
    let t = ring(45.0, 16, 8.0);
    let model = TrackModel::new(&track(t.clone())).unwrap();
    let length = model.length_m();
    let out = scripted(
        &design(|_| {}),
        t,
        20.0,
        18.0,
        json!([{ "t_s": 0, "throttle": 0.05, "brake": 0, "steer": 0.3 }]),
    );
    let replay = out.replay.unwrap();
    let fastest = out.max_speed_ms;
    for e in &replay.events {
        if let Some(time) = e.time_s {
            let distance = if e.kind == ReplayEventType::Sector {
                length / 3.0
            } else {
                length
            };
            assert!(
                time >= distance / fastest * 0.999,
                "{:?} credited {distance:.1} m in {time:.3} s at most {fastest:.1} m/s",
                e.kind
            );
        }
    }
}

#[test]
fn finding_2_cutting_across_the_infield_is_never_faster_than_the_track() {
    // Drive a third of the lap, cut straight across the ring to the far side, finish the lap.
    let model = TrackModel::new(&track(ring(150.0, 24, 12.0))).unwrap();
    let length = model.length_m();
    let speed = 40.0;
    let mut path = along(&model, 0.0, length / 6.0, speed, 0.0);
    let from = *path.last().unwrap();
    let to_s = length * 2.0 / 3.0;
    let to = model.point_at(to_s);
    path.extend(straight(from, (to.x, to.y), speed));
    path.extend(along(&model, to_s, 2.0 * length, speed, 0.0));
    let (events, _) = drive_path(&model, &path);
    let honest_lap = length / speed;
    for lap in times(&events, ReplayEventType::Lap) {
        assert!(
            lap >= honest_lap * 0.999,
            "lap {lap:.3} s beats driving it ({honest_lap:.3} s)"
        );
    }
    for sector in times(&events, ReplayEventType::Sector) {
        assert!(sector >= honest_lap / 3.0 * 0.999, "sector {sector:.3} s");
    }
}

#[test]
fn finding_2_cutting_a_hairpin_is_never_faster_than_the_track() {
    // A long track with a hairpin at the far end: cut the hairpin straight across.
    let t = json!({ "id": "hairpin", "name": "Hairpin", "kind": "tight", "width_m": 10,
        "control_points": [[0, 0], [200, 0], [400, 0], [470, 20], [490, 60], [470, 100], [400, 120],
                           [200, 120], [0, 120], [-70, 100], [-90, 60], [-70, 20]] });
    let model = TrackModel::new(&track(t)).unwrap();
    let length = model.length_m();
    let speed = 30.0;
    // Find the hairpin's entry (x = 400 on the top straight) and exit (x = 400, bottom).
    let entry = model.project(400.0, 0.0).s_m;
    let exit = model.project(400.0, 120.0).s_m;
    let mut path = along(&model, 0.0, entry, speed, 0.0);
    path.extend(straight(*path.last().unwrap(), (400.0, 120.0), speed));
    path.extend(along(&model, exit, length + 10.0, speed, 0.0));
    let (events, _) = drive_path(&model, &path);
    let laps = times(&events, ReplayEventType::Lap);
    assert!(laps.len() <= 1);
    for lap in laps {
        assert!(
            lap >= length / speed * 0.999,
            "lap {lap:.3} s with a cut hairpin"
        );
    }
    let sectors = times(&events, ReplayEventType::Sector);
    for sector in sectors {
        assert!(
            sector >= length / 3.0 / speed * 0.999,
            "sector {sector:.3} s"
        );
    }
}

#[test]
fn finding_2_running_wide_costs_time_but_does_not_strand() {
    // Run 15 m wide of a ring for a stretch, rejoin a little further on, then drive normally:
    // later laps time exactly as if nothing had happened.
    let model = TrackModel::new(&track(ring(150.0, 24, 12.0))).unwrap();
    let length = model.length_m();
    let speed = 40.0;
    let mut path = along(&model, 0.0, 100.0, speed, 0.0);
    path.extend(along(&model, 100.0, 200.0, speed, -15.0));
    path.extend(along(&model, 200.0, 3.0 * length + 1.0, speed, 0.0));
    let (events, recorder) = drive_path(&model, &path);
    let laps = times(&events, ReplayEventType::Lap);
    assert_eq!(laps.len(), 3, "{laps:?}");
    assert!(laps[0] >= length / speed * 0.999);
    for lap in &laps[1..] {
        assert!((lap - length / speed).abs() < 0.01, "later lap {lap}");
    }
    assert_eq!(recorder.laps_completed(), 3);
}

#[test]
fn finding_2_reverse_crossings_never_count() {
    let model = TrackModel::new(&track(ring(150.0, 24, 12.0))).unwrap();
    let length = model.length_m();
    // Forward 20 m, back 60 m over the line, forward again round a full lap.
    let mut path = along(&model, 0.0, 20.0, 20.0, 0.0);
    path.extend(along(&model, 20.0, -40.0, 20.0, 0.0));
    path.extend(along(&model, -40.0, length + 5.0, 30.0, 0.0));
    let (events, recorder) = drive_path(&model, &path);
    let laps = times(&events, ReplayEventType::Lap);
    assert_eq!(laps.len(), 1, "only the real lap counts: {laps:?}");
    assert_eq!(recorder.laps_completed(), 1);
    // Driving back over the line and forward again must not complete a lap early.
    let first_lap_end = events
        .iter()
        .find(|e| e.kind == ReplayEventType::Lap)
        .unwrap()
        .t_s;
    let honest_end = (20.0 + 60.0) / 20.0 + (length + 40.0) / 30.0;
    assert!(
        first_lap_end > honest_end - 1.0,
        "lap ended at {first_lap_end}"
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 3: constant brake input must not make a two-step lock/release cycle.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_3_constant_braking_does_not_oscillate() {
    let d = design(|d| {
        d["chassis"]["wheelbase_m"] = json!(2.2);
        d["chassis"]["weight_dist_front_pct"] = json!(40);
        d["brakes"]["size_tier"] = json!(3);
        d["brakes"]["bias_front_pct"] = json!(50);
    });
    let s = spec(&d);
    for brake in [0.5, 0.52, 0.545, 0.57, 0.6, 0.7, 1.0] {
        let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 28.0);
        let mut previous: Option<f64> = None;
        let mut worst: f64 = 0.0;
        let mut step = 0;
        while car.speed_ms() > 6.0 {
            let out = car.step(
                &s,
                Controls {
                    throttle: 0.0,
                    brake,
                    steer: 0.0,
                },
            );
            if step > 60
                && let Some(p) = previous
            {
                worst = worst.max((out.ax_body_ms2 - p).abs());
            }
            previous = Some(out.ax_body_ms2);
            step += 1;
        }
        assert!(
            worst < 0.1,
            "brake {brake}: deceleration jumps {worst:.3} m/s^2 between steps"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 4: oversized tracks are rejected before allocation.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_4_track_size_limits() {
    let many: Vec<[f64; 2]> = (0..501)
        .map(|i| {
            let a = 2.0 * std::f64::consts::PI * i as f64 / 501.0;
            [2000.0 * a.cos(), 2000.0 * a.sin()]
        })
        .collect();
    let cases = [
        json!({ "id": "many", "name": "M", "kind": "mixed", "width_m": 10, "control_points": many }),
        json!({ "id": "far", "name": "F", "kind": "mixed", "width_m": 10,
                "control_points": [[0, 0], [20001, 0], [20001, 300], [0, 300]] }),
        ring(4000.0, 64, 12.0), // about 25 km
        json!({ "id": "huge", "name": "H", "kind": "mixed", "width_m": 10,
                "control_points": [[0, 0], [1e300, 0], [1e300, 1e300], [0, 1e300]] }),
    ];
    for value in cases {
        let id = value["id"].clone();
        let err = api::track_geometry(&track(value)).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidTrack, "{id}: {}", err.message);
    }
    // 500 points within 20 km is fine.
    let ok: Vec<[f64; 2]> = (0..500)
        .map(|i| {
            let a = 2.0 * std::f64::consts::PI * i as f64 / 500.0;
            [1000.0 * a.cos(), 1000.0 * a.sin()]
        })
        .collect();
    api::track_geometry(&track(
        json!({ "id": "ok", "name": "O", "kind": "mixed", "width_m": 10, "control_points": ok }),
    ))
    .unwrap();
}

// ---------------------------------------------------------------------------------------------
// Finding 5: huge initial speeds are refused, drag never reverses or adds speed.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_5_initial_speed_limit_and_non_reversing_drag() {
    let t = read_repo_json("schemas/examples/track.example.json");
    for v0 in [150.000001, 1e6, 1e200] {
        let request: ScriptedRequest = serde_json::from_value(json!({
            "design": design(|_| {}), "ruleset": rules(), "track": t, "seed": 1,
            "duration_s": 1.0 / 240.0, "initial_speed_ms": v0, "inputs": [],
        }))
        .unwrap();
        let err = api::run_scripted(&request).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest, "{v0}");
        assert!(
            err.message.starts_with("initial_speed_ms"),
            "{}",
            err.message
        );
    }
    let out = scripted(&design(|_| {}), t, 1.0 / 240.0, 150.0, json!([]));
    assert!(out.final_state.speed_ms < 150.0 && out.final_state.speed_ms > 140.0);

    // Drag alone on a light, draggy car at an absurd speed still only slows it.
    let s = spec(&design(|d| {
        d["aero"]["front_wing_pct"] = json!(100);
        d["aero"]["rear_wing_pct"] = json!(100);
    }));
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 1e6);
    let before = car.speed_ms();
    car.step(&s, Controls::default());
    assert!(
        car.speed_ms() < before && car.speed_ms() > 0.0,
        "{}",
        car.speed_ms()
    );
    assert!(car.body_velocity().0 > 0.0, "drag reversed the car");
}

// ---------------------------------------------------------------------------------------------
// Findings 6 and 7: retraced and folded tracks are rejected.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_6_retraced_track_is_rejected() {
    // The same four points twice: the spline traces one circuit twice. Far from the origin
    // (as in the review) the two traversals touch without a proper crossing.
    let r = 50.1;
    for (cx, cy) in [
        (0.0, 0.0),
        (15000.0, 15000.0),
        (-19000.0, 12345.0),
        (19999.0, 19999.0 - r),
    ] {
        let p = |x: f64, y: f64| json!([cx + x, cy + y]);
        let t = json!({ "id": "twice", "name": "Twice", "kind": "mixed", "width_m": 10,
            "control_points": [p(r, 0.0), p(0.0, r), p(-r, 0.0), p(0.0, -r), p(r, 0.0), p(0.0, r), p(-r, 0.0), p(0.0, -r)] });
        match api::track_geometry(&track(t)) {
            Err(err) => assert_eq!(err.code, ErrorCode::InvalidTrack, "{}", err.message),
            Ok(g) => panic!(
                "center ({cx}, {cy}): accepted a {:.2} m retraced lap",
                g.length_m
            ),
        }
    }
}

#[test]
fn finding_7_fold_between_samples_is_rejected() {
    let t = json!({ "id": "fold", "name": "Fold", "kind": "mixed", "width_m": 15,
        "control_points": [[0, 0], [40, 0], [48, 12], [30, 35], [0, 40], [-15, 20]] });
    let err = api::track_geometry(&track(t)).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTrack, "{}", err.message);
}

// ---------------------------------------------------------------------------------------------
// Finding 8: a spinning wheel dissipates no more than the drive power it does not use.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_8_wheelspin_energy_within_the_drive_budget() {
    let s = spec(&design(|_| {}));
    let mut found_spin = false;
    for k in 0..400 {
        let throttle = 0.5 + 0.5 * k as f64 / 400.0;
        let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 15.0);
        let out = car.step(
            &s,
            Controls {
                throttle,
                brake: 0.0,
                steer: 0.0,
            },
        );
        let u = 15.0;
        // Rear-drive car going straight: the rear wheels share the drive equally.
        let per_wheel_drive = out.drive_force_n / 2.0;
        for w in &out.wheels[2..] {
            if w.spinning {
                found_spin = true;
                // It never dissipates more than the drive power the engine delivers to it.
                let budget = per_wheel_drive * u + 1e-6;
                assert!(
                    w.sliding_power_w <= budget,
                    "throttle {throttle:.4}: spin dissipates {:.0} W, drive power is {budget:.0} W",
                    w.sliding_power_w
                );
            }
        }
    }
    assert!(found_spin);
}

// ---------------------------------------------------------------------------------------------
// Finding 9: drag acts at the CG and moves no load.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_9_coasting_keeps_the_static_plus_downforce_split() {
    let s = spec(&design(|_| {}));
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 60.0);
    for step in 0..240 {
        let out = car.step(&s, Controls::default());
        let front = out.wheels[0].load_n + out.wheels[1].load_n;
        let expected = s.mass_kg * s.gravity_ms2 * s.weight_front + out.downforce_front_n;
        assert!(
            (front - expected).abs() < 1e-6 * expected,
            "step {step}: front axle {front:.3} N, static plus downforce {expected:.3} N"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 10: full brake holds a car at full throttle.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_10_brakes_hold_a_powered_car() {
    let s = spec(&design(|_| {}));
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..(240 * 30) {
        car.step(
            &s,
            Controls {
                throttle: 1.0,
                brake: 1.0,
                steer: 0.0,
            },
        );
    }
    let moved = (car.x * car.x + car.y * car.y).sqrt();
    assert!(moved < 0.01, "moved {moved:.3} m with both pedals down");
}

// ---------------------------------------------------------------------------------------------
// Finding 14: integral numbers spelled with a decimal point are integers.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_14_integral_floats_are_integers() {
    let mut d = reference_value();
    d["powertrain"]["engine_tier"] = json!(3.0);
    d["brakes"]["size_tier"] = json!(2.0);
    d["cosmetic"]["number"] = json!(7.0);
    let result = api::validate_design(&d, &rules()).unwrap();
    assert!(result.valid, "{:?}", result.errors);

    // Run requests accept the same spelling, and integral seeds too.
    let request: ScriptedRequest = serde_json::from_value(json!({
        "design": d, "ruleset": rules_value(), "track": read_repo_json("schemas/examples/track.example.json"),
        "seed": 7.0, "duration_s": 1, "inputs": [],
    }))
    .unwrap();
    assert_eq!(request.seed, 7);
    assert_eq!(request.design.powertrain.engine_tier, 3);
    api::run_scripted(&request).unwrap();

    // Fractions stay invalid, naming the field.
    d["powertrain"]["engine_tier"] = json!(2.5);
    let result = api::validate_design(&d, &rules()).unwrap();
    assert!(
        result
            .errors
            .iter()
            .any(|e| e.field == "/powertrain/engine_tier")
    );
    let mut bad = d.clone();
    bad["powertrain"]["engine_tier"] = json!(2.5);
    assert!(serde_json::from_value::<Design>(bad).is_err());
}

// ---------------------------------------------------------------------------------------------
// Finding 15: the budget is checked on the unrounded sum.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_15_tiny_overspend_is_over_budget() {
    let mut d = reference_value();
    d["powertrain"]["engine_tier"] = json!(5);
    d["powertrain"]["drivetrain"] = json!("AWD");
    d["tires"]["compound"] = json!("soft");
    d["tires"]["width"] = json!("standard");
    d["brakes"]["size_tier"] = json!(2);
    d["aero"]["front_wing_pct"] = json!(40.000004);
    d["aero"]["rear_wing_pct"] = json!(100);
    let result = api::validate_design(&d, &rules()).unwrap();
    assert!(
        !result.valid,
        "100.0000004 points must be over a 100 point cap"
    );
    assert!(
        result
            .errors
            .iter()
            .any(|e| e.code == sim_core::ValidationErrorCode::OverBudget)
    );
}
