//! Regression tests for the second outside review (sim 0.3.0,
//! `.tmp/codex/20261123-222816-92670.md`). Timing cases drive the recorder with exact
//! positions so the expected crossing times are known independently.

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

mod common;

use serde_json::{Value, json};
use sim_core::replay::CarRecorder;
use sim_core::{
    CarSpec, CarState, Controls, Design, ErrorCode, ReplayEvent, ReplayEventType, Ruleset,
    ScriptedRequest, StepOutput, Track, TrackModel, api,
};

use common::read_repo_json;

const STEP: f64 = 1.0 / 240.0;

fn rules_value() -> Value {
    read_repo_json("rules/formula-a-v1.json")
}

fn rules() -> Ruleset {
    serde_json::from_value(rules_value()).unwrap()
}

fn design(edit: impl FnOnce(&mut Value)) -> Design {
    let mut d = read_repo_json("schemas/examples/design.reference.json");
    edit(&mut d);
    serde_json::from_value(d).unwrap()
}

fn ring(radius: f64, n: usize, width: f64) -> Value {
    let points: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let a = 2.0 * std::f64::consts::PI * i as f64 / n as f64;
            [radius * a.cos(), radius * a.sin()]
        })
        .collect();
    json!({ "id": "ring", "name": "Ring", "kind": "mixed", "width_m": width, "control_points": points })
}

fn model(value: Value) -> TrackModel {
    TrackModel::new(&serde_json::from_value::<Track>(value).unwrap()).unwrap()
}

/// A path built from pieces, one position per physics step, with each piece's start time.
struct Path {
    points: Vec<(f64, f64)>,
}

impl Path {
    fn new() -> Self {
        Path { points: Vec::new() }
    }

    fn t(&self) -> f64 {
        self.points.len() as f64 * STEP
    }

    /// Along the centerline from `s0` to `s1` at `speed`, `offset` meters to the right.
    fn along(&mut self, m: &TrackModel, s0: f64, s1: f64, speed: f64, offset: f64) -> &mut Self {
        let n = ((s1 - s0).abs() / (speed * STEP)).round().max(1.0) as usize;
        for k in 1..=n {
            let s = s0 + (s1 - s0) * k as f64 / n as f64;
            let p = m.point_at(s);
            self.points.push((
                p.x - offset * p.heading.sin(),
                p.y + offset * p.heading.cos(),
            ));
        }
        self
    }

    /// Straight to `to` at `speed`.
    fn to(&mut self, to: (f64, f64), speed: f64) -> &mut Self {
        let from = *self.points.last().unwrap_or(&(0.0, 0.0));
        let len = (to.0 - from.0).hypot(to.1 - from.1);
        let n = (len / (speed * STEP)).round().max(1.0) as usize;
        for k in 1..=n {
            let f = k as f64 / n as f64;
            self.points
                .push((from.0 + (to.0 - from.0) * f, from.1 + (to.1 - from.1) * f));
        }
        self
    }

    fn offset_point(m: &TrackModel, s: f64, offset: f64) -> (f64, f64) {
        let p = m.point_at(s);
        (
            p.x - offset * p.heading.sin(),
            p.y + offset * p.heading.cos(),
        )
    }

    /// Feeds every position to a recorder; returns the events and the recorder.
    fn drive(&self, m: &TrackModel) -> (Vec<ReplayEvent>, CarRecorder) {
        let s = CarSpec::new(&design(|_| {}), &rules()).unwrap();
        let start = m.start();
        let mut car = CarState::new(&s, start.x, start.y, start.heading, 0.0);
        let mut recorder = CarRecorder::on_start_line(0);
        let mut events = Vec::new();
        for (k, &(x, y)) in self.points.iter().enumerate() {
            car.x = x;
            car.y = y;
            recorder.after_step(
                m,
                &car,
                &StepOutput::default(),
                k as f64 * STEP,
                (k + 1) as f64 * STEP,
                &mut events,
            );
        }
        (events, recorder)
    }
}

fn of(events: &[ReplayEvent], kind: ReplayEventType) -> Vec<&ReplayEvent> {
    events.iter().filter(|e| e.kind == kind).collect()
}

// ---------------------------------------------------------------------------------------------
// Finding 1: no fastest lap from a cut; reversing or weaving pays nothing.
// ---------------------------------------------------------------------------------------------

/// Runs a scripted request natively step by step exactly as `run_scripted` does and returns
/// the CG position after every step (index 0 is the start).
fn positions(request: &ScriptedRequest) -> Vec<(f64, f64)> {
    let spec = CarSpec::new(&request.design, &request.ruleset).unwrap();
    let m = TrackModel::new(&request.track).unwrap();
    let start = m.start();
    let mut car = CarState::new(
        &spec,
        start.x,
        start.y,
        start.heading,
        request.initial_speed_ms,
    );
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = Vec::new();
    let mut out = vec![(car.x, car.y)];
    let steps = (request.duration_s * 240.0).round() as usize;
    for k in 0..steps {
        let t0 = k as f64 * STEP;
        let input = request.inputs.iter().rev().find(|i| i.t_s <= t0);
        let controls = input.map_or(Controls::default(), |i| Controls {
            throttle: i.throttle,
            brake: i.brake,
            steer: i.steer,
        });
        let on = recorder.wheels_on_track(&m, &spec, &car);
        let o = car.step_on(&spec, controls, on);
        recorder.after_step(&m, &car, &o, t0, t0 + STEP, &mut events);
        out.push((car.x, car.y));
    }
    out
}

/// Checks every lap event of a scripted run on a clockwise ring of `radius` and `width`
/// against an independent measurement: the moment the CG's path crossed the start line
/// `y = 0` downward, within the line's finite extent.
fn laps_match_line_crossings(
    radius: f64,
    n: usize,
    width: f64,
    v0: f64,
    throttle: f64,
    steer: f64,
    duration: f64,
) {
    let request: ScriptedRequest = serde_json::from_value(json!({
        "design": design(|_| {}), "ruleset": rules(), "track": ring(radius, n, width), "seed": 1,
        "duration_s": duration, "initial_speed_ms": v0,
        "inputs": [{ "t_s": 0, "throttle": throttle, "brake": 0, "steer": steer }],
    }))
    .unwrap();
    let out = api::run_scripted(&request).unwrap();
    let replay = out.replay.unwrap();
    let pos = positions(&request);
    // Independent line crossings: the start line is y = 0 at the start x = radius, reaching
    // at most 2.01 m inside the inner edge and 10.01 m outside the outer edge.
    let mut crossings = Vec::new();
    for (k, pair) in pos.windows(2).enumerate() {
        let ((x0, y0), (x1, y1)) = (pair[0], pair[1]);
        if y0 < 0.0 && y1 >= 0.0 {
            let f = -y0 / (y1 - y0);
            let x = x0 + (x1 - x0) * f;
            if x >= radius - width / 2.0 - 2.01 && x <= radius + width / 2.0 + 10.01 {
                crossings.push((k as f64 + f) * STEP);
            }
        }
    }
    let laps = of(&replay.events, ReplayEventType::Lap);
    for lap in &laps {
        assert!(
            crossings.iter().any(|c| (c - lap.t_s).abs() < 1e-6),
            "lap {:?} at {:.6} s is not at a line crossing; crossings {:?}",
            lap.lap,
            lap.t_s,
            crossings
        );
    }
    for fast in of(&replay.events, ReplayEventType::FastestLap) {
        assert!(crossings.iter().any(|c| (c - fast.t_s).abs() < 1e-6));
    }
}

#[test]
fn finding_1_ring_cut_earns_no_fastest_lap() {
    laps_match_line_crossings(20.0, 24, 8.0, 14.0, 0.1, 0.46, 20.0);
}

#[test]
fn finding_1_reversing_after_a_cut_pays_nothing() {
    let m = model(ring(160.0, 32, 12.0));
    let l = m.length_m();
    let mut p = Path::new();
    p.along(&m, 0.0, 900.0, 30.0, 0.0);
    // Out beyond the run-off, round the outside past the line, back in 20 m past it.
    p.to(Path::offset_point(&m, 900.0, -40.0), 30.0);
    p.along(&m, 900.0, l + 20.0, 30.0, -40.0);
    p.to(Path::offset_point(&m, l + 20.0, 0.0), 30.0);
    // Reverse 10 m, still past the line.
    p.along(&m, l + 20.0, l + 10.0, 5.0, 0.0);
    let (events, rec) = p.drive(&m);
    assert!(
        of(&events, ReplayEventType::Lap).is_empty(),
        "lap without driving the track"
    );
    assert_eq!(rec.laps_completed(), 0);
    // Weaving sideways in place earns nothing either.
    let before = rec.progress_m();
    let mut w = Path {
        points: p.points.clone(),
    };
    for _ in 0..10 {
        w.to(Path::offset_point(&m, l + 10.0, 5.0), 5.0);
        w.to(Path::offset_point(&m, l + 10.0, -5.0), 5.0);
    }
    let (events, rec) = w.drive(&m);
    assert!(of(&events, ReplayEventType::Lap).is_empty());
    assert!(
        rec.progress_m() <= before + 1e-9,
        "{} > {before}",
        rec.progress_m()
    );
    assert!(rec.progress_m() < 915.0);
    // Going back behind the missed stretch and driving it forwards completes the lap, timed
    // exactly when the CG crosses the line.
    w.along(&m, l + 10.0, 880.0, 30.0, 0.0);
    let t_back = w.t();
    w.along(&m, 880.0, l + 50.0, 30.0, 0.0);
    let (events, rec) = w.drive(&m);
    let laps = of(&events, ReplayEventType::Lap);
    assert_eq!(laps.len(), 1);
    let n = ((l + 50.0 - 880.0) / (30.0 * STEP)).round();
    let expected = t_back + (l - 880.0) / (l + 50.0 - 880.0) * n * STEP;
    assert!(
        (laps[0].t_s - expected).abs() < 1e-6,
        "{} vs {expected}",
        laps[0].t_s
    );
    assert_eq!(rec.laps_completed(), 1);
}

// ---------------------------------------------------------------------------------------------
// Finding 2: sector times are the moment the car crosses the sector line; clean laps are not
// timed late.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_2_sector_time_is_the_actual_crossing() {
    let m = model(ring(160.0, 32, 12.0));
    let s1 = m.sector_starts_m()[1];
    let mut p = Path::new();
    p.along(&m, 0.0, s1 - 30.0, 20.0, 0.0);
    // Around the sector line outside the run-off, back in 30 m past it.
    p.to(Path::offset_point(&m, s1 - 30.0, -40.0), 20.0);
    p.along(&m, s1 - 30.0, s1 + 30.0, 20.0, -40.0);
    p.to(Path::offset_point(&m, s1 + 30.0, 0.0), 20.0);
    p.along(&m, s1 + 30.0, s1 + 60.0, 20.0, 0.0);
    let (events, _) = p.drive(&m);
    assert!(
        of(&events, ReplayEventType::Sector).is_empty(),
        "sector credited without crossing it"
    );
    // Back behind the missed stretch, then forwards across the sector line.
    p.along(&m, s1 + 60.0, s1 - 40.0, 20.0, 0.0);
    let t0 = p.t();
    p.along(&m, s1 - 40.0, s1 + 20.0, 20.0, 0.0);
    let (events, _) = p.drive(&m);
    let sectors = of(&events, ReplayEventType::Sector);
    assert_eq!(sectors.len(), 1);
    let n = (60.0 / (20.0 * STEP)).round();
    let expected = t0 + 40.0 / 60.0 * n * STEP;
    assert!(
        (sectors[0].t_s - expected).abs() < 1e-6,
        "{} vs {expected}",
        sectors[0].t_s
    );
    assert!((sectors[0].time_s.unwrap() - expected).abs() < 1e-6);
}

#[test]
fn finding_2_clean_lap_is_timed_at_the_line() {
    // The review's case: 28-point, 12 m ring, 20 m wide, 14 m/s, steer 0.88.
    laps_match_line_crossings(12.0, 28, 20.0, 14.0, 0.1, 0.88, 15.0);
    // A plain clean lap along the centerline is timed at the line within a microsecond.
    let m = model(ring(160.0, 32, 12.0));
    let l = m.length_m();
    let mut p = Path::new();
    p.along(&m, 0.0, l + 30.0, 37.0, 0.0);
    let (events, _) = p.drive(&m);
    let laps = of(&events, ReplayEventType::Lap);
    assert_eq!(laps.len(), 1);
    let n = ((l + 30.0) / (37.0 * STEP)).round();
    let expected = l / (l + 30.0) * n * STEP;
    assert!(
        (laps[0].t_s - expected).abs() < 1e-6,
        "{} vs {expected}",
        laps[0].t_s
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 3: re-entry after more than half a lap, both directions.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_3_long_way_round_outside_earns_nothing() {
    let m = model(ring(160.0, 32, 12.0));
    let l = m.length_m();
    let mut p = Path::new();
    p.along(&m, 0.0, 5.0, 20.0, 0.0);
    p.to(Path::offset_point(&m, 5.0, -40.0), 20.0);
    p.along(&m, 5.0, 600.0, 30.0, -40.0);
    p.to(Path::offset_point(&m, 600.0, 0.0), 20.0);
    p.along(&m, 600.0, l + 20.0, 30.0, 0.0);
    let (events, rec) = p.drive(&m);
    assert!(of(&events, ReplayEventType::Lap).is_empty());
    // Only gate 1 (about 10 m), which it really crossed forwards at the end, counts.
    assert!(rec.progress_m() < 25.0, "{}", rec.progress_m());
}

#[test]
fn finding_3_backwards_half_lap_earns_nothing() {
    let m = model(ring(160.0, 32, 12.0));
    let mut p = Path::new();
    p.along(&m, 0.0, -600.0, 20.0, 0.0);
    p.to(Path::offset_point(&m, -600.0, -40.0), 20.0);
    p.to(Path::offset_point(&m, -600.0, 0.0), 20.0);
    p.along(&m, -600.0, 20.0, 30.0, 0.0);
    let (events, rec) = p.drive(&m);
    assert!(of(&events, ReplayEventType::Lap).is_empty());
    assert!(rec.progress_m() < 25.0, "{}", rec.progress_m());
}

// ---------------------------------------------------------------------------------------------
// More timing cases from the ruling.
// ---------------------------------------------------------------------------------------------

#[test]
fn hairpin_cut_earns_no_lap() {
    let t = json!({ "id": "hairpin", "name": "Hairpin", "kind": "tight", "width_m": 10,
        "control_points": [[0, 0], [150, 0], [300, 0], [400, 0], [435, 4], [455, 25], [435, 46],
                           [400, 50], [300, 50], [150, 50], [0, 50], [-35, 46], [-55, 25], [-35, 4]] });
    let m = model(t);
    let l = m.length_m();
    let entry = m.project(330.0, 0.0).s_m;
    let exit = m.project(330.0, 50.0).s_m;
    let mut p = Path::new();
    p.along(&m, 0.0, entry, 20.0, 0.0);
    p.to((330.0, 50.0), 20.0);
    p.along(&m, exit, l + 10.0, 20.0, 0.0);
    let (events, rec) = p.drive(&m);
    assert!(of(&events, ReplayEventType::Lap).is_empty());
    assert_eq!(rec.laps_completed(), 0);
}

#[test]
fn running_wide_inside_the_run_off_counts_and_beyond_it_does_not() {
    let m = model(ring(160.0, 32, 12.0));
    let l = m.length_m();
    // 12 m outside the centerline: 6 m beyond the edge, inside the 10 m run-off.
    let mut p = Path::new();
    p.along(&m, 0.0, 100.0, 30.0, 0.0);
    p.along(&m, 100.0, 200.0, 30.0, -12.0);
    p.along(&m, 200.0, l + 10.0, 30.0, 0.0);
    let (events, _) = p.drive(&m);
    assert_eq!(of(&events, ReplayEventType::Lap).len(), 1);
    // 25 m outside: the gates are missed, so the lap does not count.
    let mut p = Path::new();
    p.along(&m, 0.0, 100.0, 30.0, 0.0);
    p.along(&m, 100.0, 200.0, 30.0, -25.0);
    p.along(&m, 200.0, l + 10.0, 30.0, 0.0);
    let (events, rec) = p.drive(&m);
    assert!(of(&events, ReplayEventType::Lap).is_empty());
    assert_eq!(rec.laps_completed(), 0);
}

#[test]
fn spinning_on_a_gate_and_starting_backwards_count_once() {
    let m = model(ring(160.0, 32, 12.0));
    let l = m.length_m();
    let mut p = Path::new();
    // Backwards over the start line first, then forwards.
    p.along(&m, 0.0, -20.0, 10.0, 0.0);
    p.along(&m, -20.0, 100.0, 30.0, 0.0);
    // Rock back and forth across s = 100 to 110 several times.
    for _ in 0..4 {
        p.along(&m, 100.0, 110.0, 5.0, 0.0);
        p.along(&m, 110.0, 100.0, 5.0, 0.0);
    }
    let t0 = p.t();
    p.along(&m, 100.0, l + 40.0, 30.0, 0.0);
    let (events, rec) = p.drive(&m);
    let laps = of(&events, ReplayEventType::Lap);
    assert_eq!(laps.len(), 1);
    assert_eq!(rec.laps_completed(), 1);
    let n = ((l + 40.0 - 100.0) / (30.0 * STEP)).round();
    let expected = t0 + (l - 100.0) / (l + 40.0 - 100.0) * n * STEP;
    assert!(
        (laps[0].t_s - expected).abs() < 1e-6,
        "{} vs {expected}",
        laps[0].t_s
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 4: when a wheel lifts, the roll moment goes to the other axle.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_4_roll_moment_is_conserved_through_wheel_lift() {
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
    let s = CarSpec::new(&d, &rules()).unwrap();
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 50.0);
    let mut lifted = 0;
    for step in 0..2400 {
        let fy = car.transfer_fy_n;
        let out = car.step(
            &s,
            Controls {
                throttle: 0.0,
                brake: 0.0,
                steer: 0.7,
            },
        );
        let w = out.wheels;
        let moment =
            (w[0].load_n + w[2].load_n - w[1].load_n - w[3].load_n) * s.track_width_m / 2.0;
        let front_lifted = w[0].load_n == 0.0 || w[1].load_n == 0.0;
        let rear_lifted = w[2].load_n == 0.0 || w[3].load_n == 0.0;
        if front_lifted || rear_lifted {
            lifted += 1;
        }
        if !(front_lifted && rear_lifted) {
            assert!(
                (moment - fy * s.cg_height_m).abs() < 1e-6 * (1.0 + moment.abs()),
                "step {step}: roll moment {moment:.3} N m, lateral force times CG height {:.3}",
                fy * s.cg_height_m
            );
        }
    }
    assert!(lifted > 0, "the scenario should lift a wheel");
}

// ---------------------------------------------------------------------------------------------
// Finding 5: wear power is continuous across the wheelspin onset.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_5_sliding_power_is_continuous_at_spin_onset() {
    let s = CarSpec::new(&design(|_| {}), &rules()).unwrap();
    let power = |throttle: f64| {
        let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 15.0);
        let out = car.step(
            &s,
            Controls {
                throttle,
                brake: 0.0,
                steer: 0.0,
            },
        );
        (
            out.wheels[2].sliding_power_w,
            out.wheels[2].spinning,
            out.drive_force_n / 2.0,
            out.wheels[2].fx_n,
        )
    };
    let mut previous = power(0.5);
    let mut crossed = false;
    for k in 1..=20_000 {
        let throttle = 0.5 + 0.5 * f64::from(k) / 20_000.0;
        let now = power(throttle);
        crossed |= now.1 != previous.1;
        let jump = (now.0 - previous.0).abs();
        assert!(
            jump < 0.02 * previous.0.max(1.0),
            "throttle {throttle}: {} W -> {} W",
            previous.0,
            now.0
        );
        if now.1 {
            // Never more than the drive power the wheel gets, beyond the force it delivers.
            assert!(
                now.0 <= now.2 * 15.0 + 1e-6,
                "{} W > {} W",
                now.0,
                now.2 * 15.0
            );
        }
        previous = now;
    }
    assert!(crossed, "the sweep must cross the onset");
}

// ---------------------------------------------------------------------------------------------
// Finding 6: off-track drag scales with load and stays bounded.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_6_lifted_wheel_has_no_surface_drag() {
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
    let s = CarSpec::new(&d, &rules()).unwrap();
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 50.0);
    for _ in 0..2400 {
        let mut probe = car.clone();
        let out = probe.step(
            &s,
            Controls {
                throttle: 0.0,
                brake: 0.0,
                steer: 0.7,
            },
        );
        if let Some(i) = out.wheels.iter().position(|w| w.load_n == 0.0) {
            let mut surface = [true; 4];
            surface[i] = false;
            let mut off = car.clone();
            let o = off.step_on(
                &s,
                Controls {
                    throttle: 0.0,
                    brake: 0.0,
                    steer: 0.7,
                },
                surface,
            );
            assert_eq!(
                (o.ax_body_ms2, o.ay_body_ms2),
                (out.ax_body_ms2, out.ay_body_ms2)
            );
            return;
        }
        car.step(
            &s,
            Controls {
                throttle: 0.0,
                brake: 0.0,
                steer: 0.7,
            },
        );
    }
    panic!("no wheel lifted");
}

#[test]
fn finding_6_and_9_tuning_bounds() {
    for (field, value) in [
        (
            "/components/environment/off_track_drag_n_per_ms",
            json!(2000),
        ),
        ("/components/chassis/load_transfer_time_s", json!(0)),
        ("/components/tire_model/slide_onset_band", json!(1e-6)),
    ] {
        let mut r = rules_value();
        *r.pointer_mut(field).unwrap() = value;
        let r: Ruleset = serde_json::from_value(r).unwrap();
        let err = api::validate_design(
            &read_repo_json("schemas/examples/design.reference.json"),
            &r,
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRuleset, "{field}");
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 9: no wheelspin flicker on the rev limiter.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_9_rev_limiter_does_not_flicker() {
    let d = design(|d| {
        d["powertrain"]["gear_ratios"] = json!([5.0]);
        d["powertrain"]["final_drive"] = json!(6.0);
    });
    let s = CarSpec::new(&d, &rules()).unwrap();
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 0.0);
    let mut flips = 0;
    let mut last = None;
    for k in 0..(240 * 15) {
        let out = car.step(
            &s,
            Controls {
                throttle: 1.0,
                brake: 0.0,
                steer: 0.0,
            },
        );
        if k >= 240 * 10 {
            if last.is_some_and(|l| l != out.wheelspin) {
                flips += 1;
            }
            last = Some(out.wheelspin);
        }
    }
    assert!(
        flips <= 2,
        "wheelspin flipped {flips} times in 5 s on the limiter"
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 10: a rolling brake always opposes the wheel's motion.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_10_brake_opposes_backward_rolling() {
    let s = CarSpec::new(&design(|_| {}), &rules()).unwrap();
    for (throttle, brake) in [(0.4, 0.154), (0.1, 0.5), (0.0, 1.0), (1.0, 0.05)] {
        let mut car = CarState::new(&s, 0.0, 0.0, 0.0, -0.6);
        let out = car.step(
            &s,
            Controls {
                throttle,
                brake,
                steer: 0.0,
            },
        );
        for (i, w) in out.wheels.iter().enumerate() {
            let drive = if i < 2 { 0.0 } else { out.drive_force_n / 2.0 };
            let brake_force = w.fx_demand_n - drive;
            assert!(
                brake_force >= -1e-9,
                "throttle {throttle} brake {brake}, wheel {i}: brake force {brake_force}"
            );
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Earlier finding 7: the minimum radius holds everywhere on the cubics.
// ---------------------------------------------------------------------------------------------

/// Independent centripetal Catmull-Rom curvature, brute-forced at 20,000 points per segment.
fn brute_force_min_radius(points: &[[f64; 2]]) -> f64 {
    let n = points.len();
    let mut min_r = f64::INFINITY;
    for i in 0..n {
        let p = |k: usize| points[(i + n + k - 1) % n];
        let (p0, p1, p2, p3) = (p(0), p(1), p(2), p(3));
        let d = |a: [f64; 2], b: [f64; 2]| ((b[0] - a[0]).hypot(b[1] - a[1])).sqrt();
        let (t01, t12, t23) = (d(p0, p1), d(p1, p2), d(p2, p3));
        let coef = |k: usize| {
            let m1 = p2[k] - p1[k] + t12 * ((p1[k] - p0[k]) / t01 - (p2[k] - p0[k]) / (t01 + t12));
            let m2 = p2[k] - p1[k] + t12 * ((p3[k] - p2[k]) / t23 - (p3[k] - p1[k]) / (t12 + t23));
            (
                2.0 * (p1[k] - p2[k]) + m1 + m2,
                -3.0 * (p1[k] - p2[k]) - 2.0 * m1 - m2,
                m1,
            )
        };
        let ((ax, bx, cx), (ay, by, cy)) = (coef(0), coef(1));
        for j in 0..=20_000 {
            let t = f64::from(j) / 20_000.0;
            let (dx, dy) = (
                (3.0 * ax * t + 2.0 * bx) * t + cx,
                (3.0 * ay * t + 2.0 * by) * t + cy,
            );
            let (ddx, ddy) = (6.0 * ax * t + 2.0 * bx, 6.0 * ay * t + 2.0 * by);
            let k = (dx * ddy - dy * ddx).abs() / (dx * dx + dy * dy).powf(1.5);
            min_r = min_r.min(1.0 / k);
        }
    }
    min_r
}

#[test]
fn earlier_finding_7_radius_check_is_conservative() {
    let mut rng = sim_core::rng::Rng::new(77);
    let mut checked = 0;
    for _ in 0..300 {
        let n = 5 + rng.below(10) as usize;
        let points: Vec<[f64; 2]> = (0..n)
            .map(|i| {
                let a = 2.0 * std::f64::consts::PI * (i as f64 + rng.range(-0.3, 0.3)) / n as f64;
                let r = rng.range(60.0, 220.0);
                [r * a.cos(), r * a.sin()]
            })
            .collect();
        let width = rng.range(8.0, 20.0);
        let t = json!({ "id": "r", "name": "R", "kind": "generated", "width_m": width, "control_points": points });
        let truth = brute_force_min_radius(&points);
        match TrackModel::new(&serde_json::from_value::<Track>(t).unwrap()) {
            Ok(m) => {
                checked += 1;
                assert!(
                    truth >= width / 2.0 + 1.0 - 1e-6,
                    "accepted a track with radius {truth} at width {width}"
                );
                assert!(
                    m.min_radius_m() <= truth + 1e-6,
                    "reported {} above true {truth}",
                    m.min_radius_m()
                );
            }
            Err(e) if e.message.contains("radius") => {
                assert!(
                    truth < width / 2.0 + 1.0 + 0.5,
                    "rejected radius {truth} at width {width}: {}",
                    e.message
                );
            }
            Err(_) => {}
        }
    }
    assert!(checked > 20, "{checked}");
}
