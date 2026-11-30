//! `start_offset` on the time-trial request (SIM_API.md "Start offset", PHYSICS.md section 14):
//! absent or zero gives the bytes of the normal start, the ranges are enforced, and a nonzero
//! offset changes the run while the reference car still launches promptly and finishes clean.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use serde_json::{Value, json};
use sim_core::driver::{Driver, DriverInput};
use sim_core::time_trial::{Controller, run_args_with_controller};
use sim_core::{
    ErrorCode, IncidentType, ReplayEventType, RunStatus, StartOffset, TimeTrialArgs,
    TimeTrialRequest, TimeTrialResponse, api,
};

use common::{SchemaSet, read_repo_json};

const PUBLIC_TRACKS: [&str; 3] = [
    "tracks/copper-quay.json",
    "tracks/hollow-ridge.json",
    "tracks/long-reach.json",
];

fn request_json(track: Value, laps: u32, seed: u32) -> Value {
    json!({
        "design": read_repo_json("schemas/examples/design.reference.json"),
        "ruleset": read_repo_json("rules/gt3-v1.json"),
        "track": track, "laps": laps, "seed": seed,
    })
}

fn args_with(mut base: Value, offset: Option<Value>) -> TimeTrialArgs {
    if let Some(offset) = offset {
        base["start_offset"] = offset;
    }
    serde_json::from_value(base).unwrap()
}

fn bytes(response: &TimeTrialResponse) -> String {
    serde_json::to_string(response).unwrap()
}

fn offset(back_m: f64, lateral_m: f64) -> Option<StartOffset> {
    Some(StartOffset { back_m, lateral_m })
}

#[test]
fn absent_and_zero_offsets_give_the_bytes_of_the_bare_request() {
    let base = request_json(read_repo_json("tracks/copper-quay.json"), 1, 3);
    let bare: TimeTrialRequest = serde_json::from_value(base.clone()).unwrap();
    let expected = bytes(&api::run_time_trial(&bare).unwrap());
    assert!(
        expected.contains("\"replay\""),
        "the replay is part of the bytes"
    );
    for offset in [
        None,
        Some(json!({})),
        Some(json!({ "back_m": 0 })),
        Some(json!({ "lateral_m": 0.0 })),
        Some(json!({ "back_m": 0, "lateral_m": 0 })),
        Some(json!({ "back_m": -0.0, "lateral_m": -0.0 })),
    ] {
        let args = args_with(base.clone(), offset.clone());
        let got = bytes(&api::run_time_trial_args(&args).unwrap());
        assert!(
            got == expected,
            "start_offset {offset:?} changed the output"
        );
    }
}

/// A zero offset reproduces every golden time-trial hash recorded before the field existed.
#[test]
fn a_zero_offset_reproduces_the_golden_hashes() {
    let golden = read_repo_json("tests/golden/phase2-time-trials.json");
    assert_eq!(golden["sim_version"], sim_core::SIM_VERSION);
    let cases = golden["cases"].as_array().unwrap();
    assert!(cases.len() >= 6);
    for case in cases {
        let track_ref = case["track"].as_str().unwrap();
        let track = match track_ref.strip_prefix("generated:") {
            Some(seed) => {
                serde_json::to_value(api::generate_track(seed.parse().unwrap()).unwrap()).unwrap()
            }
            None => read_repo_json(track_ref),
        };
        let mut base = request_json(
            track,
            case["laps"].as_u64().unwrap() as u32,
            case["seed"].as_u64().unwrap() as u32,
        );
        base["design"] = read_repo_json(case["design"].as_str().unwrap());
        base["record_replay"] = json!(false);
        let args = args_with(base, Some(json!({ "back_m": 0, "lateral_m": 0 })));
        let out = api::run_time_trial_args(&args).unwrap();
        assert_eq!(
            out.telemetry.replay_hash,
            case["replay_hash"].as_str().unwrap(),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn out_of_range_offsets_are_invalid_requests() {
    let base = request_json(read_repo_json("tracks/copper-quay.json"), 1, 1);
    let bare: TimeTrialRequest = serde_json::from_value(base).unwrap();
    for (back_m, lateral_m, field) in [
        (-0.001, 0.0, "back_m"),
        (5.001, 0.0, "back_m"),
        (0.0, 1.001, "lateral_m"),
        (0.0, -1.001, "lateral_m"),
        (f64::NAN, 0.0, "back_m"),
        (0.0, f64::INFINITY, "lateral_m"),
    ] {
        let args = TimeTrialArgs {
            request: bare.clone(),
            start_offset: offset(back_m, lateral_m),
            driver: None,
        };
        let err = api::run_time_trial_args(&args).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest, "{back_m}, {lateral_m}");
        assert!(
            err.message.starts_with(&format!("start_offset.{field}")),
            "{}",
            err.message
        );
    }
    // The ends of the ranges are allowed.
    for (back_m, lateral_m) in [(5.0, 1.0), (0.0, -1.0)] {
        let args = TimeTrialArgs {
            request: bare.clone(),
            start_offset: offset(back_m, lateral_m),
            driver: None,
        };
        assert!(args.check().is_ok());
    }
}

#[test]
fn the_offset_parses_strictly() {
    let base = request_json(read_repo_json("tracks/copper-quay.json"), 1, 1);
    for bad in [
        json!(null),
        json!({ "back": 1 }),
        json!({ "back_m": "1" }),
        json!([1, 0]),
    ] {
        let mut value = base.clone();
        value["start_offset"] = bad.clone();
        assert!(
            serde_json::from_value::<TimeTrialArgs>(value).is_err(),
            "{bad} parsed"
        );
    }
    // Round trip: the field is written only when present, after the request's own fields.
    let args = args_with(
        base.clone(),
        Some(json!({ "back_m": 2, "lateral_m": -0.5 })),
    );
    let text = serde_json::to_string(&args).unwrap();
    assert!(
        text.ends_with(r#""start_offset":{"back_m":2.0,"lateral_m":-0.5}}"#),
        "{text}"
    );
    assert_eq!(serde_json::from_str::<TimeTrialArgs>(&text).unwrap(), args);
    let plain = args_with(base, None);
    assert!(
        !serde_json::to_string(&plain)
            .unwrap()
            .contains("start_offset")
    );
}

/// Runs the standard driver and logs the car's speed at the start of every step of the first
/// `log_s` seconds.
fn logged_run(args: &TimeTrialArgs, log_s: f64) -> (TimeTrialResponse, Vec<(f64, f64)>) {
    let log: Rc<RefCell<Vec<(f64, f64)>>> = Rc::default();
    let sink = Rc::clone(&log);
    let response = run_args_with_controller(args, &mut |spec, track, seed| -> Controller<'_> {
        let mut driver = Driver::new(spec, track, seed);
        let sink = Rc::clone(&sink);
        Box::new(move |input: &DriverInput<'_>| {
            if input.t_s < log_s {
                sink.borrow_mut().push((input.t_s, input.car.speed_ms()));
            }
            driver.control(input)
        })
    })
    .unwrap();
    let log = log.borrow().clone();
    (response, log)
}

fn first_above(log: &[(f64, f64)], v: f64) -> f64 {
    log.iter()
        .find(|(_, speed)| *speed > v)
        .map_or(f64::INFINITY, |(t, _)| *t)
}

fn assert_clean(response: &TimeTrialResponse, what: &str) {
    let t = &response.telemetry;
    assert_eq!(t.status, RunStatus::Finished, "{what}");
    assert_eq!(t.laps_completed, 3, "{what}");
    assert_eq!(t.laps.len(), 3, "{what}");
    assert_eq!(t.penalty_s, None, "{what}");
    assert!(t.best_lap_s.is_some(), "{what}");
    let bad: Vec<_> = t
        .incidents
        .iter()
        .filter(|i| {
            matches!(
                i.kind,
                IncidentType::Stall
                    | IncidentType::OffTrack
                    | IncidentType::TrackLimits
                    | IncidentType::Spin
            )
        })
        .collect();
    assert!(bad.is_empty(), "{what}: {bad:?}");
}

/// On each public track, at the extremes of both ranges: the run differs from the normal
/// start, the reference car launches within a step or two of its normal launch (it does not
/// wait for the driver's stuck rule), and it finishes 3 clean laps.
#[test]
fn the_reference_car_launches_promptly_and_finishes_clean_from_offset_starts() {
    for track_file in PUBLIC_TRACKS {
        let base = request_json(read_repo_json(track_file), 3, 1);
        let normal_args = args_with(base.clone(), None);
        let (normal, normal_log) = logged_run(&normal_args, 5.0);
        assert_clean(&normal, track_file);
        let normal_launch = first_above(&normal_log, 1.0);
        let normal_10 = first_above(&normal_log, 10.0);
        assert!(normal_launch < 0.5, "{track_file}: {normal_launch}");

        for (back_m, lateral_m) in [(0.0, -1.0), (0.0, 1.0), (5.0, -1.0), (5.0, 1.0), (5.0, 0.0)] {
            let what = format!("{track_file}, back {back_m} m, lateral {lateral_m} m");
            let args = TimeTrialArgs {
                request: normal_args.request.clone(),
                start_offset: offset(back_m, lateral_m),
                driver: None,
            };
            let (out, log) = logged_run(&args, 5.0);
            assert_clean(&out, &what);
            let launch = first_above(&log, 1.0);
            let at_10 = first_above(&log, 10.0);
            assert!(
                (launch - normal_launch).abs() <= 0.02 && (at_10 - normal_10).abs() <= 0.05,
                "{what}: above 1 m/s at {launch} s (normal {normal_launch} s), above 10 m/s \
                 at {at_10} s (normal {normal_10} s)"
            );
            let (t, n) = (&out.telemetry, &normal.telemetry);
            assert_ne!(t.replay_hash, n.replay_hash, "{what}");
            assert_ne!(t.total_time_s, n.total_time_s, "{what}");
            // Lap 1 still runs from the start signal; starting behind the line makes it longer
            // by about the time the extra distance takes at launch speed.
            let lap1 = t.laps[0].time_s - n.laps[0].time_s;
            if back_m > 0.0 {
                assert!(
                    lap1 > 0.0 && lap1 < 0.5,
                    "{what}: lap 1 changed by {lap1} s"
                );
            } else {
                assert!(lap1.abs() < 0.2, "{what}: lap 1 changed by {lap1} s");
            }
        }
    }
}

#[test]
fn an_offset_start_is_deterministic_and_the_controller_run_is_the_official_one() {
    let base = request_json(read_repo_json("tracks/hollow-ridge.json"), 1, 9);
    let args = args_with(base, Some(json!({ "back_m": 3.25, "lateral_m": 0.75 })));
    let first = api::run_time_trial_args(&args).unwrap();
    let second = api::run_time_trial_args(&args).unwrap();
    assert!(bytes(&first) == bytes(&second));
    let (logged, _) = logged_run(&args, 0.0);
    assert!(bytes(&logged) == bytes(&first));
}

/// Behind the line: the replay and telemetry are valid, the first crossing completes no lap,
/// lap 1 and sector 1 are timed from the start signal, and the trace's first sample is the car
/// crossing the line, not the car at rest.
#[test]
fn a_start_behind_the_line_times_lap_one_from_the_signal() {
    let base = request_json(read_repo_json("tracks/copper-quay.json"), 1, 2);
    let args = args_with(base, Some(json!({ "back_m": 5, "lateral_m": -0.5 })));
    let out = api::run_time_trial_args(&args).unwrap();
    let schemas = SchemaSet::load();
    schemas
        .validate("telemetry", &serde_json::to_value(&out.telemetry).unwrap())
        .unwrap_or_else(|err| panic!("telemetry: {err}"));
    let replay = out.replay.as_ref().expect("replay");
    schemas
        .validate("replay", &serde_json::to_value(replay).unwrap())
        .unwrap_or_else(|err| panic!("replay: {err}"));

    let t = &out.telemetry;
    assert_eq!(t.status, RunStatus::Finished);
    assert_eq!(t.laps.len(), 1);
    let laps: Vec<_> = replay
        .events
        .iter()
        .filter(|e| e.kind == ReplayEventType::Lap)
        .collect();
    assert_eq!(laps.len(), 1, "the first crossing completes no lap");
    let lap = laps[0];
    assert_eq!(lap.time_s, Some(lap.t_s), "lap 1 is timed from t = 0");
    let first_sector = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Sector)
        .unwrap();
    assert_eq!(first_sector.sector, Some(1));
    assert_eq!(first_sector.time_s, Some(first_sector.t_s));
    assert_eq!(t.total_time_s, t.laps[0].time_s);
    assert_eq!(
        t.laps[0].min_speed_kph, 0.0,
        "lap 1 is still a standing start"
    );
    let trace = t.trace.as_ref().expect("trace");
    assert!(
        trace.speed_kph[0] > 5.0,
        "sample 0 is taken at the line: {}",
        trace.speed_kph[0]
    );
}
