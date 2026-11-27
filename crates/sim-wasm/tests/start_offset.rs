//! `start_offset` through the export: the JSON request takes it, absent or zero gives the same
//! bytes, and bad values are `invalid_request` envelopes.

use serde_json::{Value, json};
use sim_gates::{example, read_json, ruleset_json};
use sim_wasm::run_time_trial_json;

fn request(offset: Option<Value>) -> String {
    let mut value = json!({
        "design": example("design.reference.json"),
        "ruleset": serde_json::from_str::<Value>(&ruleset_json("paddock-gt-v1")).unwrap(),
        "track": read_json("tracks/long-reach.json"),
        "laps": 1,
        "seed": 11,
    });
    if let Some(offset) = offset {
        value["start_offset"] = offset;
    }
    value.to_string()
}

fn envelope(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

#[test]
fn absent_and_zero_offsets_give_identical_envelopes() {
    let plain = run_time_trial_json(&request(None));
    assert_eq!(envelope(&plain)["ok"], json!(true), "{plain}");
    for offset in [
        json!({}),
        json!({ "back_m": 0, "lateral_m": 0 }),
        json!({ "lateral_m": -0.0 }),
    ] {
        assert!(
            run_time_trial_json(&request(Some(offset.clone()))) == plain,
            "{offset} changed the output"
        );
    }
    let moved = envelope(&run_time_trial_json(&request(Some(
        json!({ "back_m": 1.5, "lateral_m": -1 }),
    ))));
    assert_eq!(moved["ok"], json!(true));
    assert_eq!(moved["value"]["telemetry"]["status"], json!("finished"));
    assert_ne!(
        moved["value"]["telemetry"]["replay_hash"],
        envelope(&plain)["value"]["telemetry"]["replay_hash"]
    );
}

#[test]
fn bad_offsets_are_invalid_request_envelopes() {
    for (offset, needle) in [
        (json!({ "back_m": 5.01 }), "start_offset.back_m"),
        (json!({ "back_m": -0.5 }), "start_offset.back_m"),
        (json!({ "lateral_m": 1.01 }), "start_offset.lateral_m"),
        (json!({ "lateral_m": -3 }), "start_offset.lateral_m"),
        (json!({ "sideways_m": 0.5 }), "unknown field `sideways_m`"),
        (json!({ "back_m": "2" }), "start_offset.back_m"),
        (json!(null), "start_offset"),
    ] {
        let out = envelope(&run_time_trial_json(&request(Some(offset.clone()))));
        assert_eq!(out["ok"], json!(false), "{offset}");
        assert_eq!(out["error"]["code"], json!("invalid_request"), "{offset}");
        let message = out["error"]["message"].as_str().unwrap();
        assert!(message.contains(needle), "{offset}: {message}");
    }
}
