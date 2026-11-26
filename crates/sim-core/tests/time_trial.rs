//! The time-trial runner: timing, DNF rules, corner ownership, incidents, telemetry schema,
//! and determinism. Driven by the standard driver and by injected controllers.

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

mod common;

use serde_json::{Value, json};
use sim_core::driver::DriverInput;
use sim_core::time_trial::{Controller, run_with_controller};
use sim_core::{
    CarSpec, Controls, IncidentType, ReplayEventType, RunStatus, TimeTrialRequest,
    TimeTrialResponse, TrackModel, api, replay_flags,
};

use common::{SchemaSet, read_repo_json};

fn request(track: Value, laps: u32) -> TimeTrialRequest {
    serde_json::from_value(json!({
        "design": read_repo_json("schemas/examples/design.reference.json"),
        "ruleset": read_repo_json("rules/paddock-gt-v1.json"),
        "track": track, "laps": laps, "seed": 5,
    }))
    .unwrap()
}

fn example_track() -> Value {
    read_repo_json("schemas/examples/track.example.json")
}

/// A stadium oval whose start line sits in the right-hand bend, so a corner spans the line.
fn stadium_start_in_bend() -> Value {
    json!({ "id": "stadium", "name": "Stadium", "kind": "mixed", "width_m": 12,
        "control_points": [[520, 130], [480, 190], [400, 200], [200, 200], [0, 200],
                           [-80, 190], [-120, 100], [-80, 10], [0, 0], [200, 0], [400, 0],
                           [480, 10]] })
}

/// Pure pursuit of the centerline `lookahead(t)` meters ahead at `speed` m/s.
fn pursuit(speed: f64, lookahead: impl Fn(f64) -> f64 + 'static) -> Controller<'static> {
    let mut integral = 0.0;
    Box::new(move |input: &DriverInput<'_>| {
        let car = input.car;
        let target = input
            .track
            .point_at(input.position.s_m + lookahead(input.t_s));
        let alpha = ((target.y - car.y).atan2(target.x - car.x) - car.heading
            + 3.0 * std::f64::consts::PI)
            .rem_euclid(2.0 * std::f64::consts::PI)
            - std::f64::consts::PI;
        let d = (target.x - car.x).hypot(target.y - car.y).max(1.0);
        let steer =
            (2.0 * input.spec.wheelbase_m * alpha.sin() / d).atan() / input.spec.max_steer_rad;
        let err = speed - car.speed_ms();
        integral = (integral + err * sim_core::DT).clamp(-5.0, 5.0);
        let push = 0.4 * err + 0.3 * integral;
        Controls {
            throttle: push.clamp(0.0, 1.0),
            brake: (-push).clamp(0.0, 1.0),
            steer: steer.clamp(-1.0, 1.0),
        }
    })
}

fn run(
    request: &TimeTrialRequest,
    controller: impl Fn() -> Controller<'static>,
) -> TimeTrialResponse {
    run_with_controller(request, &mut |_: &CarSpec, _: &TrackModel, _: u32| {
        controller()
    })
    .unwrap()
}

fn check_schemas(response: &TimeTrialResponse) {
    let schemas = SchemaSet::load();
    let telemetry = serde_json::to_value(&response.telemetry).unwrap();
    schemas
        .validate("telemetry", &telemetry)
        .unwrap_or_else(|err| panic!("telemetry: {err}"));
    if let Some(replay) = &response.replay {
        schemas
            .validate("replay", &serde_json::to_value(replay).unwrap())
            .unwrap_or_else(|err| panic!("replay: {err}"));
    }
}

#[test]
fn the_standard_driver_finishes_with_complete_valid_telemetry() {
    let req = request(example_track(), 2);
    let out = api::run_time_trial(&req).unwrap();
    check_schemas(&out);
    let t = &out.telemetry;
    assert_eq!(t.status, RunStatus::Finished);
    assert_eq!((t.laps_requested, t.laps_completed), (2, 2));
    assert_eq!(t.laps.len(), 2);
    assert_eq!(t.sim_version, sim_core::SIM_VERSION);
    assert_eq!(t.track_id, "example-ring");
    // The driver's own grip-limited lap: positive, and a little below the lap it drives.
    let theoretical = t.theoretical_lap_s.expect("a theoretical lap");
    let best = t.best_lap_s.expect("a best lap");
    assert!(
        theoretical > 0.0 && theoretical < best && best < theoretical * 1.03,
        "theoretical {theoretical} s, best {best} s"
    );
    // Lap times add up, sectors add up to laps, best is the fastest.
    let sum: f64 = t.laps.iter().map(|l| l.time_s).sum();
    assert!(
        (sum - t.total_time_s).abs() < 2e-3,
        "{sum} vs {}",
        t.total_time_s
    );
    for lap in &t.laps {
        let sectors: f64 = lap.sectors_s.iter().sum();
        assert!(
            (sectors - lap.time_s).abs() < 2e-3,
            "lap {}: {sectors} vs {}",
            lap.lap,
            lap.time_s
        );
    }
    let fastest = t
        .laps
        .iter()
        .map(|l| l.time_s)
        .fold(f64::INFINITY, f64::min);
    assert_eq!(t.best_lap_s, Some(fastest));
    assert_eq!(t.laps[0].min_speed_kph, 0.0, "lap 1 is a standing start");
    // Trace: the best lap, one value per centerline sample.
    let geometry = api::track_geometry(&req.track).unwrap();
    let trace = t.trace.as_ref().expect("trace");
    let best_lap = t
        .laps
        .iter()
        .find(|l| Some(l.time_s) == t.best_lap_s)
        .unwrap()
        .lap;
    assert_eq!(trace.lap, best_lap);
    assert_eq!(trace.ds_m, geometry.ds_m);
    assert_eq!(trace.speed_kph.len(), geometry.centerline.len());
    assert_eq!(trace.gear.len(), geometry.centerline.len());
    // The driver races: well over 100 km/h, never above the car's drag-limited top speed, and
    // using real grip in the bends; peaks are sane.
    let spec = CarSpec::new(&req.design, &req.ruleset).unwrap();
    let v_max = spec.top_speed_ms() * 3.6;
    assert!(
        t.top_speed_kph > 100.0 && t.top_speed_kph <= v_max + 0.01,
        "top {} km/h, limit {v_max}",
        t.top_speed_kph
    );
    assert!(
        t.peak.lateral_g > 1.0 && t.peak.lateral_g < 4.0,
        "{:?}",
        t.peak
    );
    assert!(
        t.peak.braking_g > 0.3 && t.peak.braking_g < 4.0,
        "{:?}",
        t.peak
    );
    // The replay ends just after the finish, flagged finished, with a finish event.
    let replay = out.replay.as_ref().unwrap();
    assert_eq!(replay.hash, t.replay_hash);
    let finish = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish)
        .unwrap();
    assert_eq!(finish.time_s, Some(finish.t_s));
    assert!((finish.t_s - t.total_time_s).abs() < 1e-3);
    let last = replay.frames[0].chunks(12).last().unwrap();
    assert!(last[11] & replay_flags::FINISHED != 0);
    assert!(f64::from(replay.frame_count) * 0.05 >= t.total_time_s);
    assert!(f64::from(replay.frame_count - 1) * 0.05 < t.total_time_s + 0.05 + 1e-9);
    // Launch wheelspin is one incident, not one per step.
    let spins = t
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::Wheelspin)
        .count();
    assert!(spins <= 1, "{:?}", t.incidents);
    for pair in t.incidents.windows(2) {
        assert!(pair[0].t_s <= pair[1].t_s);
    }
}

#[test]
fn same_request_same_bytes() {
    let req = request(example_track(), 1);
    let a = serde_json::to_string(&api::run_time_trial(&req).unwrap()).unwrap();
    let b = serde_json::to_string(&api::run_time_trial(&req).unwrap()).unwrap();
    assert_eq!(a, b);
    let mut quiet = req.clone();
    quiet.record_replay = false;
    let q = api::run_time_trial(&quiet).unwrap();
    assert!(q.replay.is_none());
    let full = api::run_time_trial(&req).unwrap();
    assert_eq!(
        q.telemetry, full.telemetry,
        "telemetry does not depend on record_replay"
    );
    // The resolved name enters the hash.
    let mut named = req.clone();
    named.name = Some("Other".to_owned());
    assert_ne!(
        api::run_time_trial(&named).unwrap().telemetry.replay_hash,
        full.telemetry.replay_hash
    );
}

#[test]
fn a_car_that_stops_retires_after_twenty_seconds() {
    let req = request(example_track(), 3);
    // Drives 50 m, then brakes to a halt and stays there.
    let out = run(&req, || {
        let mut go = pursuit(12.0, |_| 8.0);
        Box::new(move |input: &DriverInput<'_>| {
            if input.position.timing_progress_m < 50.0 {
                go(input)
            } else {
                Controls {
                    throttle: 0.0,
                    brake: 1.0,
                    steer: 0.0,
                }
            }
        })
    });
    check_schemas(&out);
    let t = &out.telemetry;
    assert_eq!(t.status, RunStatus::Dnf);
    assert_eq!(t.laps_completed, 0);
    assert_eq!(t.total_time_s, 0.0);
    assert!(t.best_lap_s.is_none() && t.trace.is_none() && t.corners.is_empty());
    let replay = out.replay.unwrap();
    let retire = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Retire)
        .unwrap();
    // Progress stopped growing within a few seconds of 50 m; retirement 20 s after that.
    assert!(retire.t_s > 20.0 && retire.t_s < 30.0, "{}", retire.t_s);
    assert!(t.incidents.iter().any(|i| i.kind == IncidentType::Stall));
    let last = replay.frames[0].chunks(12).last().unwrap();
    assert!(last[11] & replay_flags::RETIRED != 0);
}

#[test]
fn the_time_limit_is_three_hundred_seconds_per_lap() {
    let req = request(example_track(), 1);
    // Crawls at 0.2 m/s: progress keeps growing, but the lap takes far too long.
    let out = run(&req, || pursuit(0.2, |_| 8.0));
    let t = &out.telemetry;
    assert_eq!(t.status, RunStatus::Dnf);
    let retire = out
        .replay
        .unwrap()
        .events
        .into_iter()
        .find(|e| e.kind == ReplayEventType::Retire)
        .unwrap();
    assert!((retire.t_s - 300.0).abs() < 1e-9, "{}", retire.t_s);
}

#[test]
fn corners_belong_to_the_lap_of_their_apex() {
    let track = stadium_start_in_bend();
    let geometry = api::track_geometry(&serde_json::from_value(track.clone()).unwrap()).unwrap();
    let spanning: Vec<u32> = geometry
        .corners
        .iter()
        .filter(|c| c.start_m > c.apex_m)
        .map(|c| c.id)
        .collect();
    assert_eq!(
        spanning.len(),
        1,
        "the bend at the start spans the line: {:?}",
        geometry.corners
    );
    let others: Vec<u32> = geometry
        .corners
        .iter()
        .map(|c| c.id)
        .filter(|id| !spanning.contains(id))
        .collect();

    // One lap: the corner spanning the line began before the start, so it is incomplete.
    let one = run(&request(track.clone(), 1), || pursuit(12.0, |_| 8.0));
    check_schemas(&one);
    let ids: Vec<u32> = one.telemetry.corners.iter().map(|c| c.corner_id).collect();
    assert_eq!(ids, others);

    // Two laps at a steady pace: the best lap is the flying lap 2, whose spanning corner was
    // entered on lap 1, so it is complete and listed.
    let two = run(&request(track, 2), || pursuit(12.0, |_| 8.0));
    check_schemas(&two);
    let t = &two.telemetry;
    let best = t
        .laps
        .iter()
        .find(|l| Some(l.time_s) == t.best_lap_s)
        .unwrap()
        .lap;
    assert_eq!(best, 2);
    let ids: Vec<u32> = t.corners.iter().map(|c| c.corner_id).collect();
    let mut all: Vec<u32> = geometry.corners.iter().map(|c| c.id).collect();
    all.sort_unstable();
    assert_eq!(ids, all);
    // At a steady 12 m/s a corner takes about its length / 12.
    for c in &t.corners {
        let g = geometry
            .corners
            .iter()
            .find(|g| g.id == c.corner_id)
            .unwrap();
        let len = (g.end_m - g.start_m).rem_euclid(geometry.length_m);
        let expected = len / 12.0;
        assert!(
            (c.time_s - expected).abs() < 0.15 * expected,
            "corner {}: {} vs {expected}",
            g.id,
            c.time_s
        );
        assert!(c.min_speed_kph <= c.entry_speed_kph && c.min_speed_kph <= c.exit_speed_kph);
    }
}

#[test]
fn long_lockups_are_one_incident() {
    let req = request(example_track(), 1);
    // Up to speed, then pulse the brakes: 0.1 s on, 0.1 s off for 2 s (one incident), then
    // after a second's pause one more pulse (a second incident).
    let out = run(&req, || {
        let mut go = pursuit(25.0, |_| 10.0);
        Box::new(move |input: &DriverInput<'_>| {
            let t = input.t_s;
            let pulse =
                |from: f64, to: f64| t >= from && t < to && ((t - from) / 0.1) as i64 % 2 == 0;
            if pulse(8.0, 10.0) || pulse(11.0, 11.2) {
                Controls {
                    throttle: 0.0,
                    brake: 1.0,
                    steer: 0.0,
                }
            } else {
                go(input)
            }
        })
    });
    let lockups: Vec<_> = out
        .telemetry
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::Lockup && i.t_s > 7.0)
        .collect();
    assert_eq!(lockups.len(), 2, "{lockups:?}");
    assert!(lockups[0].t_s >= 8.0 && lockups[0].t_s < 8.2);
    assert!(lockups[1].t_s >= 11.0 && lockups[1].t_s < 11.2);
    assert!(lockups[0].detail.as_deref().unwrap().contains("front"));
}

/// A long hairpin: two straights 50 m apart joined by tight bends.
fn hairpin_track() -> Value {
    json!({ "id": "hairpin", "name": "Hairpin", "kind": "tight", "width_m": 10,
        "control_points": [[0, 0], [150, 0], [300, 0], [400, 0], [435, 4], [455, 25], [435, 46],
                           [400, 50], [300, 50], [150, 50], [0, 50], [-35, 46], [-55, 25],
                           [-35, 4]] })
}

/// Follows the track at 8 m/s, except that on lap `cut_lap` (1-based), at x = 330 on the top
/// straight, it drives straight across the infield to (330, 50) on the bottom straight,
/// skipping the hairpin.
fn hairpin_cutter(cut_lap: u32) -> Controller<'static> {
    let mut follow = pursuit(8.0, |_| 8.0);
    let mut cutting = false;
    let mut done = false;
    Box::new(move |input: &DriverInput<'_>| {
        let car = input.car;
        let lap = (input.position.timing_progress_m / input.track.length_m()).floor() as u32 + 1;
        let on_top = car.y.abs() < 5.0 && car.x > 320.0 && car.x < 340.0;
        if !done && !cutting && lap == cut_lap && on_top {
            cutting = true;
        }
        if cutting {
            let (tx, ty) = (330.0, 50.0);
            if (tx - car.x).hypot(ty - car.y) < 4.0 {
                cutting = false;
                done = true;
            } else {
                let alpha = ((ty - car.y).atan2(tx - car.x) - car.heading
                    + 3.0 * std::f64::consts::PI)
                    .rem_euclid(2.0 * std::f64::consts::PI)
                    - std::f64::consts::PI;
                let mut c = follow(input);
                c.steer = (alpha / input.spec.max_steer_rad).clamp(-1.0, 1.0);
                return c;
            }
        }
        follow(input)
    })
}

#[test]
fn a_cut_misses_a_gate_and_timing_stops_there() {
    // Lap 1 is clean; on lap 2 the car cuts across the hairpin's infield and carries on.
    let req = request(hairpin_track(), 3);
    let out = run(&req, || hairpin_cutter(2));
    check_schemas(&out);
    let t = &out.telemetry;
    // The cut skipped gates, so lap 2 never completes and the car retires for lack of progress.
    assert_eq!(t.status, RunStatus::Dnf, "{:?}", t.incidents);
    assert_eq!(t.laps_completed, 1);
    assert_eq!(t.laps.len(), 1);
    assert_eq!(t.best_lap_s, Some(t.laps[0].time_s));
    let missed: Vec<_> = t
        .incidents
        .iter()
        .filter(|i| {
            i.kind == IncidentType::OffTrack
                && i.detail
                    .as_deref()
                    .is_some_and(|d| d.contains("missed timing gate"))
        })
        .collect();
    assert!(!missed.is_empty(), "{:?}", t.incidents);
    assert!(missed.iter().all(|i| i.lap == 2));
    let replay = out.replay.unwrap();
    let retire = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Retire)
        .unwrap();
    assert!(retire.t_s > missed[0].t_s, "retires after the miss");
}

#[test]
fn a_cut_first_lap_leaves_no_lap_at_all() {
    let out = run(&request(hairpin_track(), 1), || hairpin_cutter(1));
    check_schemas(&out);
    let t = &out.telemetry;
    assert_eq!(t.status, RunStatus::Dnf);
    assert_eq!(t.laps_completed, 0);
    assert!(t.best_lap_s.is_none() && t.trace.is_none() && t.corners.is_empty());
    // No time on track, but the cut (all four wheels off across the infield) is a track-limits
    // excursion, charged when the car retires.
    assert_eq!(t.penalty_s, Some(5.0), "{:?}", t.incidents);
    assert_eq!(t.total_time_s, 5.0);
}

#[test]
fn bad_requests_are_rejected() {
    let mut req = request(example_track(), 1);
    req.design.chassis.wheelbase_m = 9.0;
    assert_eq!(
        api::run_time_trial(&req).unwrap_err().code,
        sim_core::ErrorCode::InvalidDesign
    );
    let mut req = request(example_track(), 1);
    req.laps = 0;
    assert_eq!(
        api::run_time_trial(&req).unwrap_err().code,
        sim_core::ErrorCode::InvalidRequest
    );
    let req = request(
        json!({ "id": "dup", "name": "D", "kind": "mixed", "width_m": 10,
        "control_points": [[0, 0], [0.5, 0], [200, 0], [200, 200], [0, 200]] }),
        1,
    );
    assert_eq!(
        api::run_time_trial(&req).unwrap_err().code,
        sim_core::ErrorCode::InvalidTrack
    );
}
