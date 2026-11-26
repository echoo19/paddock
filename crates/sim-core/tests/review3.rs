//! Regression tests for the review of sim 0.4.0 (`.tmp/codex/sim-040-review.md`).

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

mod common;

use serde_json::{Value, json};
use sim_core::driver::DriverInput;
use sim_core::replay::CarRecorder;
use sim_core::time_trial::{Controller, run_with_controller};
use sim_core::{
    CarSpec, CarState, Controls, Design, ErrorCode, IncidentType, ReplayEvent, ReplayEventType,
    Ruleset, ScriptedRequest, StepOutput, TimeTrialRequest, TimeTrialResponse, Track, TrackModel,
    api,
};

use common::read_repo_json;

const STEP: f64 = 1.0 / 240.0;

fn rules_value() -> Value {
    read_repo_json("rules/paddock-gt-v1.json")
}

fn rules() -> Ruleset {
    serde_json::from_value(rules_value()).unwrap()
}

fn reference() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

fn design(edit: impl FnOnce(&mut Value)) -> Design {
    let mut d = reference();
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

fn model(value: &Value) -> TrackModel {
    TrackModel::new(&serde_json::from_value::<Track>(value.clone()).unwrap()).unwrap()
}

fn trial(track: Value, laps: u32, seed: u32) -> TimeTrialRequest {
    serde_json::from_value(json!({
        "design": reference(), "ruleset": rules_value(), "track": track, "laps": laps, "seed": seed,
    }))
    .unwrap()
}

fn of(events: &[ReplayEvent], kind: ReplayEventType) -> Vec<&ReplayEvent> {
    events.iter().filter(|e| e.kind == kind).collect()
}

fn run(request: &TimeTrialRequest, make: impl Fn() -> Controller<'static>) -> TimeTrialResponse {
    run_with_controller(request, &mut |_: &CarSpec, _: &TrackModel, _: u32| make()).unwrap()
}

// ---------------------------------------------------------------------------------------------
// Finding 1: the replay never shows a lap before the start gate is crossed, and incidents
// never name a lap that does not exist.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_1_replay_lap_waits_for_the_crossing() {
    let out = api::run_time_trial(&trial(ring(5.6, 16, 8.0), 1, 1)).unwrap();
    let t = &out.telemetry;
    let replay = out.replay.as_ref().unwrap();
    let lap_t = of(&replay.events, ReplayEventType::Lap)
        .first()
        .map(|e| e.t_s);
    for (k, frame) in replay.frames[0].chunks(12).enumerate() {
        let frame_t = k as f64 * 0.05;
        if lap_t.is_none_or(|t| frame_t < t) {
            assert_eq!(
                frame[8], 0,
                "frame at {frame_t:.2} s shows lap {} before the crossing at {lap_t:?}",
                frame[8]
            );
        }
    }
    for incident in &t.incidents {
        assert!(
            incident.lap <= t.laps_completed + 1 && incident.lap <= t.laps_requested,
            "incident on lap {} of a {}-lap run: {incident:?}",
            incident.lap,
            t.laps_requested
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 2a: passing a gate from the run-off exceeds track limits; that lap cannot be best.
// ---------------------------------------------------------------------------------------------

/// A circuit that opens with a chicane the run-off lets a straight line cut.
fn chicane_track() -> Value {
    json!({ "id": "chicane", "name": "Chicane", "kind": "mixed", "width_m": 8,
        "control_points": [[0, 0], [12, 2], [23, 6.75], [28, 6.25], [34, 6.75], [46, 1], [60, 0],
                           [150, 0], [250, 0], [310, 30], [320, 90], [270, 130], [150, 130],
                           [30, 130], [-40, 100], [-60, 40], [-30, 5]] })
}

#[test]
fn finding_2_track_limits_flag_the_lap() {
    // Laps 1 and 3 at 9 m/s on the pavement. Lap 2 at 14 m/s, and out onto the run-off beside
    // the straight after the chicane (7.5 m from the centerline, 3.5 m beyond the edge) past a
    // few gates. Lap 2 is the fastest but breaks track limits, so lap 3 is the best lap.
    let track = chicane_track();
    let length = model(&track).length_m();
    let out = run(&trial(track, 3, 1), move || {
        let mut integral = 0.0;
        Box::new(move |input: &DriverInput<'_>| {
            let s = input.position.s_m;
            let lap = (input.position.timing_progress_m / length).floor() as u32 + 1;
            // Out to 7.5 m over 15 m, hold 15 m, back over 25 m.
            let ramp = ((s - 75.0) / 15.0)
                .min(1.0)
                .min((130.0 - s) / 25.0)
                .clamp(0.0, 1.0);
            let offset = if lap == 2 { 7.5 * ramp } else { 0.0 };
            let speed = if lap == 2 { 14.0 } else { 9.0 };
            aim(input, (10.0, offset), speed, &mut integral)
        })
    });

    let t = &out.telemetry;
    assert_eq!(t.laps_completed, 3, "{:?}", t.incidents);
    // One excursion: one track_limits incident, one 5 s penalty charged to lap 2.
    let limits: Vec<_> = t
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::TrackLimits)
        .collect();
    assert_eq!(limits.len(), 1, "{:?}", t.incidents);
    assert_eq!(limits[0].lap, 2);
    let events = &out.replay.as_ref().unwrap().events;
    let penalties = of(events, ReplayEventType::Penalty);
    assert_eq!(penalties.len(), 1, "{penalties:?}");
    assert_eq!(
        (penalties[0].lap, penalties[0].time_s),
        (Some(2), Some(5.0))
    );
    assert!(penalties[0].t_s > limits[0].t_s);
    assert_eq!(t.penalty_s, Some(5.0));
    let lap_penalties: Vec<Option<f64>> = t.laps.iter().map(|l| l.penalty_s).collect();
    assert_eq!(lap_penalties, [None, Some(5.0), None]);
    // Lap 2 is the quickest on track and counts, but it cannot be the best lap, and the trace
    // and corners come from lap 3. The total is time on track plus the penalty.
    let fastest = t
        .laps
        .iter()
        .min_by(|a, b| a.time_s.total_cmp(&b.time_s))
        .unwrap();
    assert_eq!(fastest.lap, 2, "{:?}", t.laps);
    let on_track: f64 = t.laps.iter().map(|l| l.time_s).sum();
    assert!(
        (on_track + 5.0 - t.total_time_s).abs() < 2e-3,
        "{on_track} + 5 vs {}",
        t.total_time_s
    );
    let finish = of(events, ReplayEventType::Finish)[0];
    assert!((finish.time_s.unwrap() - t.total_time_s).abs() < 1e-3);
    assert_eq!(t.best_lap_s, Some(t.laps[2].time_s));
    assert_eq!(t.trace.as_ref().unwrap().lap, 3);
    assert!(!t.corners.is_empty());
    let fastest_events: Vec<u32> = of(events, ReplayEventType::FastestLap)
        .iter()
        .map(|e| e.lap.unwrap())
        .collect();
    assert!(!fastest_events.contains(&2), "{fastest_events:?}");
}

#[test]
fn an_excursion_still_open_at_the_line_is_charged_at_the_finish() {
    // One lap; out onto the run-off on the outside of the last bend (7.5 m right of the
    // centerline) and across the line from there.
    let track = chicane_track();
    let length = model(&track).length_m();
    let out = run(&trial(track, 1, 1), move || {
        let mut integral = 0.0;
        Box::new(move |input: &DriverInput<'_>| {
            let s = input.position.s_m;
            let ramp = ((s - (length - 45.0)) / 15.0).clamp(0.0, 1.0);
            let offset = if input.position.timing_progress_m > 100.0 {
                -7.5 * ramp
            } else {
                0.0
            };
            aim(input, (10.0, offset), 10.0, &mut integral)
        })
    });
    let t = &out.telemetry;
    let events = &out.replay.as_ref().unwrap().events;
    assert_eq!(t.laps_completed, 1, "{:?}", t.incidents);
    let finish = of(events, ReplayEventType::Finish)[0];
    let penalties = of(events, ReplayEventType::Penalty);
    assert_eq!(penalties.len(), 1, "{:?}", t.incidents);
    assert_eq!(penalties[0].t_s, finish.t_s);
    assert_eq!(t.penalty_s, Some(5.0));
    assert_eq!(t.laps[0].penalty_s, Some(5.0));
    assert!((t.total_time_s - (t.laps[0].time_s + 5.0)).abs() < 2e-3);
    assert!((finish.time_s.unwrap() - t.total_time_s).abs() < 1e-3);
    // The only lap broke track limits: there is no best lap.
    assert_eq!(t.best_lap_s, None);
    assert!(t.trace.is_none());
}

/// Track limits are all four wheels off (center more than half the car's track width beyond
/// the edge), judged after every step, so a cut that leaves and rejoins between two gates is
/// still an excursion; it ends at the next gate passed within the limit.
#[test]
fn track_limits_are_four_wheels_off_judged_between_gates_too() {
    let m = model(&ring(160.0, 32, 12.0));
    let half_track = 0.875;
    let limit = 6.0 + half_track;
    // Along the ring 1 m at a time from just after gate 1 to just before gate 2, stepping out
    // to `offset` (positive outward) for the middle 2 m.
    let path = |offset: f64| {
        let (g1, g2) = (m.gates()[1].s_m, m.gates()[2].s_m);
        let mut pts = vec![];
        let mut s = 0.5;
        while s < g2 + 3.0 {
            let mid = (g1 + g2) / 2.0;
            let off = if (s - mid).abs() <= 1.0 { offset } else { 0.0 };
            let c = m.point_at(s);
            // Positive offset is to the right of travel, the outside of this left-hand ring.
            pts.push((c.x - c.heading.sin() * -off, c.y + c.heading.cos() * -off));
            s += 0.5;
        }
        pts
    };
    let run = |offset: f64| {
        let spec = CarSpec::new(&design(|_| {}), &rules()).unwrap();
        let start = m.start();
        let mut car = CarState::new(&spec, start.x, start.y, start.heading, 0.0);
        let mut recorder = CarRecorder::on_start_line(0).with_track_limits(half_track, 5.0);
        let mut events = Vec::new();
        for (k, &(x, y)) in path(offset).iter().enumerate() {
            car.x = x;
            car.y = y;
            recorder.after_step(
                &m,
                &car,
                &StepOutput::default(),
                k as f64 * STEP,
                (k + 1) as f64 * STEP,
                &mut events,
            );
        }
        (
            recorder.take_breaches().len(),
            of(&events, ReplayEventType::Penalty).len(),
        )
    };
    // Two wheels on the grass: no breach. All four wheels off for 2 m between two gates: one
    // excursion, charged at the next gate, which the car passes on the road.
    assert_eq!(run(limit - 0.05), (0, 0));
    assert_eq!(run(limit + 0.05), (1, 1));
}

// ---------------------------------------------------------------------------------------------
// Finding 3: the ruleset cannot ask for unbounded preparation work.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_3_rulesets_that_cause_unbounded_work_are_rejected() {
    let curve: Vec<[f64; 2]> = (0..65)
        .map(|i| [1000.0 + 100.0 * f64::from(i), 150.0])
        .collect();
    let edits: Vec<(&str, Value)> = vec![
        ("/limits/gear_ratio", json!([1e-6, 5])),
        ("/limits/final_drive", json!([1e-6, 6])),
        ("/components/engines/0/torque_curve", json!(curve)),
        ("/components/chassis/wheel_radius_m", json!(50)),
        ("/components/aero/body_cl_a", json!(500)),
        ("/components/aero/body_cd_a", json!(500)),
    ];
    for (field, value) in edits {
        let mut r = rules_value();
        *r.pointer_mut(field).unwrap() = value;
        if field.contains("engines/0") {
            r["components"]["engines"][0]["redline_rpm"] = json!(7500);
        }
        let r: Ruleset = serde_json::from_value(r).unwrap();
        let err = api::validate_design(&reference(), &r).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRuleset, "{field}");
    }
}

#[test]
fn finding_3_upshift_speeds_are_exact_crossovers() {
    // Each upshift speed is where the next gear's force first matches this gear's, or, for a
    // gear that runs out of revs first, 0.1% below its redline speed.
    let spec = CarSpec::new(&design(|_| {}), &rules()).unwrap();
    for (g, &u) in spec.upshift_speeds_ms.iter().enumerate() {
        let gap = |v: f64| spec.full_throttle_force_n(g + 1, v) - spec.full_throttle_force_n(g, v);
        let at_redline = (u - spec.redline_speed_ms(g) * (1.0 - 1e-3)).abs() < 1e-9;
        if at_redline {
            assert!(
                (1..1000).all(|k| gap(u * f64::from(k) / 1000.0) < 0.0),
                "gear {g}: crossover before the redline"
            );
        } else {
            assert!(gap(u + 1e-6) >= -1e-6, "gear {g}: not crossed at {u}");
            assert!(gap(u - 1e-3) < 0.0, "gear {g}: crossed before {u}");
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 4: touching a gate from its exit side and retreating is not a crossing.
// ---------------------------------------------------------------------------------------------

fn drive_points(m: &TrackModel, points: &[(f64, f64)]) -> CarRecorder {
    let spec = CarSpec::new(&design(|_| {}), &rules()).unwrap();
    let start = m.start();
    let mut car = CarState::new(&spec, start.x, start.y, start.heading, 0.0);
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = Vec::new();
    for (k, &(x, y)) in points.iter().enumerate() {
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
    recorder
}

#[test]
fn finding_4_touch_from_the_exit_side_does_not_count() {
    let m = model(&ring(160.0, 32, 12.0));
    let gate = m.gates()[1];
    let (c, t) = (gate.center, gate.tangent);
    let at = |along: f64, across: f64| {
        let n = [-t[1], t[0]];
        (
            c[0] + along * t[0] + across * n[0],
            c[1] + along * t[1] + across * n[1],
        )
    };
    // Far round the outer end of gate 1 onto its exit side, then onto the gate's line inside
    // the segment, and back to the exit side.
    let mut points = vec![at(-5.0, 0.0), at(-5.0, -40.0), at(5.0, -40.0), at(5.0, 0.0)];
    points.extend([at(0.0, 0.0), at(5.0, 0.0), at(0.0, 1.0), at(3.0, 1.0)]);
    let recorder = drive_points(&m, &points);
    assert_eq!(
        recorder.next_gate_index(),
        1,
        "a touch from the exit side counted"
    );
    // A genuine pass from the entry side through the gate's end does count.
    let left_end_along = 0.0;
    let left = [gate.left[0] - c[0], gate.left[1] - c[1]];
    let across = left[0] * -t[1] + left[1] * t[0];
    let points = vec![
        at(-5.0, across),
        at(-0.5, across),
        at(left_end_along + 0.5, across),
    ];
    let recorder = drive_points(&m, &points);
    assert_eq!(
        recorder.next_gate_index(),
        2,
        "a pass through the gate's end did not count"
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 5: surface drag can only slow the car, whatever the downforce.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_5_surface_drag_never_adds_energy() {
    // Lift areas up to 10 each are the most an accepted ruleset allows; 100 (the review's
    // reproduction) and an unlimited drag cap show the bound holds for any coefficients.
    for lift in [10.0, 100.0] {
        let mut spec = CarSpec::new(&design(|_| {}), &rules()).unwrap();
        spec.lift_area_front_m2 = lift;
        spec.lift_area_rear_m2 = lift;
        spec.off_track_drag_n_per_ms = 1000.0;
        spec.off_track_drag_max_g = 1e9;
        // All four wheels off, no yaw: a straight-line coast that must slow, never reverse.
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 150.0);
        for _ in 0..240 {
            let v0 = car.body_velocity().0;
            car.step_on(&spec, Controls::default(), [false; 4]);
            let v1 = car.body_velocity().0;
            assert!(v1 >= 0.0 && v1 <= v0, "lift {lift}: {v0} -> {v1} m/s");
        }
        for surface in [
            [false, true, false, true],
            [false; 4],
            [true, true, false, false],
        ] {
            for v0 in [150.0, 60.0, 10.0] {
                let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, v0);
                car.yaw_rate = 0.5;
                let energy = |c: &CarState| {
                    0.5 * spec.mass_kg * c.speed_ms().powi(2)
                        + 0.5 * spec.yaw_inertia_kgm2 * c.yaw_rate.powi(2)
                };
                let mut before = energy(&car);
                for _ in 0..240 {
                    // Drag on one side may spin the car (that is physical), but it can never
                    // add energy.
                    car.step_on(&spec, Controls::default(), surface);
                    let after = energy(&car);
                    assert!(
                        after <= before * (1.0 + 1e-9) + 1e-9,
                        "lift {lift}, {surface:?}, {v0} m/s: energy {before} -> {after}"
                    );
                    before = after;
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 6: wear power is continuous across spin onset with the brake applied too.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_6_spin_onset_is_continuous_with_both_pedals() {
    let s = CarSpec::new(&design(|_| {}), &rules()).unwrap();
    for brake in [0.1, 0.3] {
        let power = |throttle: f64| {
            let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 15.0);
            let out = car.step(
                &s,
                Controls {
                    throttle,
                    brake,
                    steer: 0.0,
                },
            );
            (out.wheels[2].sliding_power_w, out.wheels[2].spinning)
        };
        let mut previous = power(0.3);
        let mut crossed = false;
        for k in 1..=20_000 {
            let throttle = 0.3 + 0.7 * f64::from(k) / 20_000.0;
            let now = power(throttle);
            crossed |= now.1 != previous.1;
            assert!(
                (now.0 - previous.0).abs() < 0.02 * previous.0.max(1.0),
                "brake {brake}, throttle {throttle}: {} W -> {} W",
                previous.0,
                now.0
            );
            previous = now;
        }
        assert!(crossed, "brake {brake}: the sweep must cross the onset");
    }
}

// ---------------------------------------------------------------------------------------------
// Finding 7: rotating or moving a track does not change its gates or a run on it.
// ---------------------------------------------------------------------------------------------

fn stadium(rotate: f64, shift: (f64, f64)) -> Value {
    let mut points = vec![];
    for i in 0..20 {
        points.push([f64::from(i) * 10.0, 0.0]);
    }
    for i in 0..=8 {
        let a = -std::f64::consts::FRAC_PI_2 + std::f64::consts::PI * f64::from(i) / 8.0;
        points.push([200.0 + 40.0 * a.cos(), 40.0 + 40.0 * a.sin()]);
    }
    for i in (0..20).rev() {
        points.push([f64::from(i) * 10.0, 80.0]);
    }
    for i in 1..8 {
        let a = std::f64::consts::FRAC_PI_2 + std::f64::consts::PI * f64::from(i) / 8.0;
        points.push([40.0 * a.cos(), 40.0 + 40.0 * a.sin()]);
    }
    points.dedup_by(|a, b| (a[0] - b[0]).hypot(a[1] - b[1]) < 1.0);
    let (s, c) = rotate.sin_cos();
    let moved: Vec<[f64; 2]> = points
        .iter()
        .map(|p| [p[0] * c - p[1] * s + shift.0, p[0] * s + p[1] * c + shift.1])
        .collect();
    json!({ "id": "stadium", "name": "Stadium", "kind": "mixed", "width_m": 8, "control_points": moved })
}

#[test]
fn finding_7_gates_and_runs_ignore_rotation() {
    let a = model(&stadium(0.0, (0.0, 0.0)));
    let b = model(&stadium(0.6435, (1234.5, -987.25)));
    assert_eq!(a.gates().len(), b.gates().len());
    for (ga, gb) in a.gates().iter().zip(b.gates()) {
        let ext = |g: &sim_core::track::Gate| {
            (
                (g.left[0] - g.center[0]).hypot(g.left[1] - g.center[1]),
                (g.right[0] - g.center[0]).hypot(g.right[1] - g.center[1]),
            )
        };
        let (ea, eb) = (ext(ga), ext(gb));
        assert!(
            (ea.0 - eb.0).abs() < 1e-6 && (ea.1 - eb.1).abs() < 1e-6,
            "gate at {}: {ea:?} vs {eb:?}",
            ga.s_m
        );
    }
    // The same scripted drive credits the same progress on both.
    let progress = |track: Value| {
        let request: ScriptedRequest = serde_json::from_value(json!({
            "design": reference(), "ruleset": rules_value(), "track": track, "seed": 1,
            "duration_s": 4.0, "initial_speed_ms": 25.0,
            "inputs": [{ "t_s": 0, "throttle": 0.3, "brake": 0, "steer": -0.1 }],
        }))
        .unwrap();
        let replay = api::run_scripted(&request).unwrap().replay.unwrap();
        let last = replay.frames[0].chunks(12).last().unwrap().to_vec();
        f64::from(last[8]) * replay.track.length_m + f64::from(last[9]) / 100.0
    };
    let (pa, pb) = (
        progress(stadium(0.0, (0.0, 0.0))),
        progress(stadium(0.6435, (1234.5, -987.25))),
    );
    assert!((pa - pb).abs() < 0.05, "{pa} vs {pb}");
}

// ---------------------------------------------------------------------------------------------
// Finding 8: no progress over the last 20 s retires the car, whenever the last metre was.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_8_no_progress_is_judged_over_the_last_twenty_seconds() {
    // Creep to 0.9 m by about 1 s and hold; at 17 s edge on to just past 1 m, then hold for
    // good. The last metre was completed at about 17 s, but the car made under 1 m in the 20 s
    // before about 21 s, so it must retire then, not 20 s after the metre.
    let out = run(
        &trial(read_repo_json("schemas/examples/track.example.json"), 1, 1),
        || {
            Box::new(|input: &DriverInput<'_>| {
                let target = if input.t_s < 17.0 { 0.9 } else { 1.05 };
                let p = input.position.timing_progress_m;
                if p < target - 0.002 && input.car.speed_ms() < 0.5 {
                    Controls {
                        throttle: 0.05,
                        brake: 0.0,
                        steer: 0.0,
                    }
                } else {
                    Controls {
                        throttle: 0.0,
                        brake: 1.0,
                        steer: 0.0,
                    }
                }
            })
        },
    );
    let replay = out.replay.unwrap();
    let progress_at = |t: f64| {
        let k = (t / 0.05).round() as usize;
        let f = &replay.frames[0][k * 12..k * 12 + 12];
        f64::from(f[9]) / 100.0
    };
    assert!(
        progress_at(2.0) > 0.5 && progress_at(16.0) < 1.0,
        "{} {}",
        progress_at(2.0),
        progress_at(16.0)
    );
    assert!(progress_at(19.0) >= 1.0, "{}", progress_at(19.0));
    let retire = of(&replay.events, ReplayEventType::Retire)[0].t_s;
    assert!(retire > 19.0 && retire < 24.0, "retired at {retire} s");
}

// ---------------------------------------------------------------------------------------------
// Finding 9: the finish frame shows where the car really is.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_9_final_frame_progress_matches_the_car() {
    let track = ring(40.0, 32, 12.0);
    let m = model(&track);
    let out = api::run_time_trial(&trial(track, 1, 1)).unwrap();
    let replay = out.replay.unwrap();
    let frames: Vec<&[i32]> = replay.frames[0].chunks(12).collect();
    let last = frames.last().unwrap();
    let (x, y) = (f64::from(last[0]) / 100.0, f64::from(last[1]) / 100.0);
    let s = m.project(x, y).s_m;
    let shown = f64::from(last[9]) / 100.0;
    assert_eq!(last[8], 1);
    assert!(
        (shown - s).abs() < 0.1,
        "final frame shows {shown} m into the lap, the car is at {s} m"
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 10: the best lap is chosen before rounding.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_10_best_lap_is_ranked_unrounded() {
    // A controller of its own, so the test does not depend on the standard driver: laps 2 and 3
    // at 10 m/s, lap 3 a hundred-thousandth faster, lap 4 slower. Laps 2 and 3 round to the
    // same published time (24.960 s); lap 3 is faster by about 0.25 ms unrounded.
    let track = ring(40.0, 32, 10.0);
    let length = model(&track).length_m();
    let out = run(&trial(track, 4, 1), move || {
        let mut integral = 0.0;
        Box::new(move |input: &DriverInput<'_>| {
            let lap = (input.position.timing_progress_m / length).floor() as u32 + 1;
            let speed = match lap {
                1 | 2 => 10.0,
                3 => 10.0 * (1.0 + 1e-5),
                _ => 8.0,
            };
            aim(input, (10.0, 0.0), speed, &mut integral)
        })
    });
    let replay = out.replay.unwrap();
    let laps: Vec<(u32, f64)> = of(&replay.events, ReplayEventType::Lap)
        .iter()
        .map(|e| (e.lap.unwrap(), e.time_s.unwrap()))
        .collect();
    let truly_fastest = laps.iter().min_by(|a, b| a.1.total_cmp(&b.1)).unwrap().0;
    let rounded = |lap: u32| {
        out.telemetry
            .laps
            .iter()
            .find(|l| l.lap == lap)
            .unwrap()
            .time_s
    };
    let ties: Vec<u32> = out
        .telemetry
        .laps
        .iter()
        .filter(|l| l.time_s == rounded(truly_fastest) && l.lap != truly_fastest)
        .map(|l| l.lap)
        .collect();
    assert!(
        ties.iter().any(|&l| l < truly_fastest),
        "no earlier rounded tie: {laps:?}"
    );
    let fastest_event = of(&replay.events, ReplayEventType::FastestLap)
        .last()
        .unwrap()
        .lap
        .unwrap();
    assert_eq!(fastest_event, truly_fastest);
    assert_eq!(out.telemetry.trace.as_ref().unwrap().lap, truly_fastest);
    assert_eq!(out.telemetry.best_lap_s, Some(rounded(truly_fastest)));
}

// ---------------------------------------------------------------------------------------------
// Finding 11: corner telemetry times one complete traversal, never an abandoned entry joined to
// a later exit.
// ---------------------------------------------------------------------------------------------

/// Follows the track at `speed`, aiming `ahead` metres along it (negative: behind) and
/// `offset` metres to the left of the centerline (along (-sin h, cos h)). A target more than
/// a radian off the nose gets full lock, so the car turns round as tightly as it can.
fn aim(
    input: &DriverInput<'_>,
    (ahead, offset): (f64, f64),
    speed: f64,
    integral: &mut f64,
) -> Controls {
    let car = input.car;
    let c = input.track.point_at(input.position.s_m + ahead);
    let (tx, ty) = (
        c.x - c.heading.sin() * offset,
        c.y + c.heading.cos() * offset,
    );
    let alpha = ((ty - car.y).atan2(tx - car.x) - car.heading + 3.0 * std::f64::consts::PI)
        .rem_euclid(2.0 * std::f64::consts::PI)
        - std::f64::consts::PI;
    let d = (tx - car.x).hypot(ty - car.y).max(1.0);
    let steer = if alpha.abs() > 1.0 {
        alpha.signum()
    } else {
        (2.0 * input.spec.wheelbase_m * alpha.sin() / d).atan() / input.spec.max_steer_rad
    };
    let err = speed - car.speed_ms();
    *integral = (*integral + err * sim_core::DT).clamp(-5.0, 5.0);
    let push = 0.4 * err + 0.3 * *integral;
    Controls {
        throttle: push.clamp(0.0, 1.0),
        brake: (-push).clamp(0.0, 1.0),
        steer: steer.clamp(-1.0, 1.0),
    }
}

#[test]
fn finding_11_an_abandoned_corner_entry_is_not_timed() {
    let mut track = stadium(0.0, (0.0, 0.0));
    track["width_m"] = json!(20);
    let m = model(&track);
    let corner = m.corners()[0].clone();
    let start = corner.start_m;
    let lap = |turn_back: bool| {
        run(&trial(track.clone(), 1, 1), move || {
            // 0: into the corner from its left edge; 1: turned round to the right and back out
            // through its start; 2: turned round again, then through the corner.
            let mut phase = 0;
            let mut integral = 0.0;
            Box::new(move |input: &DriverInput<'_>| {
                let s = input.position.s_m;
                match phase {
                    0 if turn_back && s > start + 15.0 => phase = 1,
                    1 if s < start - 10.0 => phase = 2,
                    _ => {}
                }
                let near = (start - 40.0..start + 15.0).contains(&s);
                match phase {
                    0 if turn_back && near => aim(input, (12.0, 7.0), 5.0, &mut integral),
                    1 => aim(input, (-12.0, -7.0), 5.0, &mut integral),
                    _ => aim(input, (12.0, 0.0), 7.0, &mut integral),
                }
            })
        })
    };
    let clean = lap(false);
    let reversed = lap(true);
    for out in [&clean, &reversed] {
        assert_eq!(
            out.telemetry.laps_completed, 1,
            "{:?}",
            out.telemetry.incidents
        );
    }
    let time = |out: &TimeTrialResponse| {
        out.telemetry
            .corners
            .iter()
            .find(|c| c.corner_id == corner.id)
            .map(|c| c.time_s)
            .unwrap()
    };
    let extra = reversed.telemetry.total_time_s - clean.telemetry.total_time_s;
    assert!(extra > 5.0, "the reversal only cost {extra} s");
    // The reported traversal is the second, complete one: about as long as the clean one.
    assert!(
        (time(&reversed) - time(&clean)).abs() < 1.5,
        "corner time {} s with the reversal, {} s without",
        time(&reversed),
        time(&clean)
    );
}

// ---------------------------------------------------------------------------------------------
// Finding 12: no wheelspin chatter on the rev limiter, even with a tiny wheel and the brake on.
// ---------------------------------------------------------------------------------------------

#[test]
fn finding_12_limiter_with_small_wheels_and_brake_does_not_chatter() {
    let mut r = rules_value();
    r["components"]["chassis"]["wheel_radius_m"] = json!(0.12);
    let r: Ruleset = serde_json::from_value(r).unwrap();
    let d = design(|d| {
        d["powertrain"]["gear_ratios"] = json!([5.0]);
        d["powertrain"]["final_drive"] = json!(6.0);
    });
    let s = CarSpec::new(&d, &r).unwrap();
    let mut car = CarState::new(&s, 0.0, 0.0, 0.0, 0.0);
    let mut flips = 0;
    let mut last = None;
    for k in 0..(240 * 15) {
        let out = car.step(
            &s,
            Controls {
                throttle: 1.0,
                brake: 0.2,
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
    assert!(flips <= 2, "wheelspin flipped {flips} times in 5 s");
}
