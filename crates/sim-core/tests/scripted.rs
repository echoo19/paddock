//! `run_scripted` request and response types from SIM_API.md.

mod common;

use serde_json::{Value, json};
use sim_core::{ErrorCode, ScriptedInput, ScriptedRequest, ScriptedResponse, SimError, api};

use common::{SchemaSet, read_repo_json};

fn input(t_s: f64, throttle: f64, brake: f64, steer: f64) -> Value {
    json!({ "t_s": t_s, "throttle": throttle, "brake": brake, "steer": steer })
}

fn request(duration_s: f64, inputs: Vec<Value>) -> Value {
    json!({
        "design": read_repo_json("schemas/examples/design.reference.json"),
        "ruleset": read_repo_json("rules/formula-a-v1.json"),
        "track": read_repo_json("schemas/examples/track.example.json"),
        "seed": 3,
        "duration_s": duration_s,
        "inputs": inputs,
    })
}

fn parse(value: Value) -> ScriptedRequest {
    serde_json::from_value(value).unwrap()
}

#[test]
fn defaults_apply() {
    let req = parse(request(10.0, vec![input(0.0, 1.0, 0.0, 0.0)]));
    assert_eq!(req.initial_speed_ms, 0.0);
    assert!(req.record_replay);
    assert_eq!(req.check(), Ok(()));
    let out = api::run_scripted(&req).unwrap();
    assert_eq!(out.final_state.t_s, 10.0);
    assert!(out.replay.is_some());

    let mut value = request(10.0, vec![]);
    value["initial_speed_ms"] = json!(25.0);
    value["record_replay"] = json!(false);
    let req = parse(value);
    assert_eq!(req.initial_speed_ms, 25.0);
    assert!(!req.record_replay);
    assert_eq!(req.check(), Ok(()), "an empty script is allowed");
}

#[test]
fn duration_bounds() {
    assert!(parse(request(600.0, vec![])).check().is_ok());
    assert!(parse(request(0.001, vec![])).check().is_ok());
    for bad in [0.0, -1.0, 600.0001] {
        let err = parse(request(bad, vec![])).check().unwrap_err();
        assert!(err.starts_with("duration_s"), "{err}");
    }
}

#[test]
fn inputs_must_be_sorted_by_time() {
    let sorted = vec![
        input(0.0, 1.0, 0.0, 0.0),
        input(2.0, 0.0, 1.0, -1.0),
        input(2.0, 0.5, 0.0, 1.0),
    ];
    assert!(parse(request(10.0, sorted)).check().is_ok());

    let unsorted = vec![input(2.0, 1.0, 0.0, 0.0), input(1.0, 1.0, 0.0, 0.0)];
    let err = parse(request(10.0, unsorted)).check().unwrap_err();
    assert!(err.contains("sorted by t_s"), "{err}");
}

#[test]
fn input_ranges() {
    let cases = [
        (input(0.0, 1.1, 0.0, 0.0), "inputs[0].throttle"),
        (input(0.0, -0.1, 0.0, 0.0), "inputs[0].throttle"),
        (input(0.0, 0.0, 1.5, 0.0), "inputs[0].brake"),
        (input(0.0, 0.0, -0.5, 0.0), "inputs[0].brake"),
        (input(0.0, 0.0, 0.0, 1.01), "inputs[0].steer"),
        (input(0.0, 0.0, 0.0, -1.01), "inputs[0].steer"),
    ];
    for (bad, needle) in cases {
        let err = parse(request(10.0, vec![bad])).check().unwrap_err();
        assert!(
            err.starts_with(needle),
            "{err:?} should start with {needle:?}"
        );
    }
    assert!(
        parse(request(10.0, vec![input(0.0, 0.0, 0.0, -1.0)]))
            .check()
            .is_ok()
    );

    let mut value = request(10.0, vec![]);
    value["initial_speed_ms"] = json!(-1.0);
    let err = parse(value).check().unwrap_err();
    assert!(err.starts_with("initial_speed_ms"), "{err}");
}

#[test]
fn non_finite_numbers_are_rejected() {
    // JSON cannot carry NaN or infinity, but native callers can build them.
    let mut req = parse(request(10.0, vec![input(0.0, 0.0, 0.0, 0.0)]));
    req.inputs[0] = ScriptedInput {
        t_s: f64::NAN,
        throttle: 0.0,
        brake: 0.0,
        steer: 0.0,
    };
    assert!(req.check().unwrap_err().starts_with("inputs[0].t_s"));
    req.inputs[0].t_s = 0.0;
    req.inputs[0].steer = f64::NAN;
    assert!(req.check().unwrap_err().starts_with("inputs[0].steer"));
    req.inputs[0].steer = 0.0;
    req.duration_s = f64::INFINITY;
    assert!(req.check().unwrap_err().starts_with("duration_s"));
    req.duration_s = 10.0;
    req.initial_speed_ms = f64::NAN;
    assert!(req.check().unwrap_err().starts_with("initial_speed_ms"));

    let err = api::run_scripted(&req).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidRequest);
}

#[test]
fn shape_is_strict() {
    let mut value = request(10.0, vec![input(0.0, 1.0, 0.0, 0.0)]);
    value["inputs"][0]["clutch"] = json!(1.0);
    assert!(serde_json::from_value::<ScriptedRequest>(value).is_err());

    let mut value = request(10.0, vec![]);
    value.as_object_mut().unwrap().remove("inputs");
    assert!(serde_json::from_value::<ScriptedRequest>(value).is_err());

    let mut value = request(10.0, vec![]);
    value["initial_speed_ms"] = Value::Null;
    assert!(serde_json::from_value::<ScriptedRequest>(value).is_err());

    let value = request(10.0, vec![json!([0.0, 1.0, 0.0, 0.0])]);
    assert!(serde_json::from_value::<ScriptedRequest>(value).is_err());
}

#[test]
fn response_round_trips_and_its_replay_matches_the_schema() {
    let response = json!({
        "replay_hash": "a".repeat(64),
        "replay": read_repo_json("schemas/examples/replay.example.json"),
        "final_state": {
            "t_s": 10.0, "x": 120.5, "y": -3.25, "heading_rad": 0.1,
            "speed_ms": 41.0, "yaw_rate_rads": 0.02
        },
        "max_speed_ms": 44.5,
        "distance_m": 260.0
    });
    let typed: ScriptedResponse = serde_json::from_value(response.clone()).unwrap();
    let back = serde_json::to_value(&typed).unwrap();
    assert_eq!(common::json_diff(&response, &back), None);
    SchemaSet::load()
        .validate("replay", &back["replay"])
        .unwrap();

    let mut without_replay = response;
    without_replay.as_object_mut().unwrap().remove("replay");
    let typed: ScriptedResponse = serde_json::from_value(without_replay).unwrap();
    assert!(
        serde_json::to_value(&typed)
            .unwrap()
            .get("replay")
            .is_none()
    );
}
