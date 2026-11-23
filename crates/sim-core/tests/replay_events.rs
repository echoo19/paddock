//! Replay events must carry the payload their type requires. The schema enforces this with
//! `allOf`/`if`/`then`; `ReplayEvent::missing_payload` mirrors it in Rust. These tests check
//! both, and that they agree for every event type.

mod common;

use serde_json::{Value, json};
use sim_core::{Replay, ReplayEvent, ReplayEventType, replay_flags};

use common::{SchemaSet, read_repo_json};

const ALL_TYPES: [&str; 10] = [
    "start",
    "lap",
    "sector",
    "fastest_lap",
    "overtake",
    "contact",
    "off_track",
    "spin",
    "finish",
    "retire",
];

/// A valid value for each optional payload field.
fn payload_value(field: &str) -> Value {
    match field {
        "other_car" => json!(1),
        "lap" => json!(1),
        "sector" => json!(2),
        "time_s" => json!(10.5),
        "x" => json!(3.0),
        "y" => json!(-4.0),
        "intensity" => json!(0.5),
        other => panic!("unexpected payload field {other}"),
    }
}

/// The example replay with its events replaced by `events`.
fn replay_with_events(events: Vec<Value>) -> Value {
    let mut replay = read_repo_json("schemas/examples/replay.example.json");
    replay["events"] = Value::Array(events);
    replay
}

fn bare_event(kind: &str) -> Value {
    json!({ "t_s": 1.0, "type": kind, "car": 0 })
}

fn kind_of(name: &str) -> ReplayEventType {
    serde_json::from_value(json!(name)).unwrap()
}

#[test]
fn fastest_lap_without_time_s_fails_schema_validation() {
    let schemas = SchemaSet::load();
    let complete =
        json!({ "t_s": 30.0, "type": "fastest_lap", "car": 0, "lap": 1, "time_s": 29.7 });
    schemas
        .validate("replay", &replay_with_events(vec![complete.clone()]))
        .unwrap();

    let mut missing = complete;
    missing.as_object_mut().unwrap().remove("time_s");
    let err = schemas
        .validate("replay", &replay_with_events(vec![missing.clone()]))
        .unwrap_err();
    assert!(err.contains("time_s"), "{err}");

    // The Rust type still parses it (one struct with options) and reports the gap.
    let event: ReplayEvent = serde_json::from_value(missing).unwrap();
    assert_eq!(event.missing_payload(), vec!["time_s"]);
}

#[test]
fn every_event_type_requires_exactly_its_payload() {
    let schemas = SchemaSet::load();
    for name in ALL_TYPES {
        let required = kind_of(name).required_payload();

        // With the whole required payload, the event is valid in both.
        let mut full = bare_event(name);
        for field in required {
            full[*field] = payload_value(field);
        }
        schemas
            .validate("replay", &replay_with_events(vec![full.clone()]))
            .unwrap_or_else(|err| panic!("{name} with its payload should be valid: {err}"));
        let event: ReplayEvent = serde_json::from_value(full.clone()).unwrap();
        assert!(event.missing_payload().is_empty(), "{name}");

        // Dropping any one required field fails the schema, and Rust names that field.
        for field in required {
            let mut partial = full.clone();
            partial.as_object_mut().unwrap().remove(*field);
            assert!(
                schemas
                    .validate("replay", &replay_with_events(vec![partial.clone()]))
                    .is_err(),
                "{name} without {field} should fail the schema"
            );
            let event: ReplayEvent = serde_json::from_value(partial).unwrap();
            assert_eq!(event.missing_payload(), vec![*field], "{name}");
        }
    }
}

#[test]
fn event_lap_is_one_based() {
    let schemas = SchemaSet::load();
    let event = json!({ "t_s": 30.0, "type": "lap", "car": 0, "lap": 0, "time_s": 29.7 });
    let err = schemas
        .validate("replay", &replay_with_events(vec![event]))
        .unwrap_err();
    assert!(err.contains("lap"), "{err}");
}

#[test]
fn lap_channel_may_be_minus_one() {
    let replay: Replay =
        serde_json::from_value(read_repo_json("schemas/examples/replay.example.json")).unwrap();
    let lap = sim_core::REPLAY_CHANNELS
        .iter()
        .position(|name| *name == "lap")
        .unwrap();
    let channels = sim_core::REPLAY_CHANNEL_COUNT;
    let grid_car_laps: Vec<i32> = replay.frames[1]
        .chunks(channels)
        .map(|frame| frame[lap])
        .collect();
    assert_eq!(grid_car_laps, vec![-1, -1, -1]);
}

#[test]
fn flag_bits_cover_tire_marks() {
    let marks = replay_flags::TIRE_MARK_FL
        | replay_flags::TIRE_MARK_FR
        | replay_flags::TIRE_MARK_RL
        | replay_flags::TIRE_MARK_RR;
    assert_eq!(marks, 0b1111 << 8);
    assert_eq!(replay_flags::RETIRED, 1 << 7);

    // A frame using every defined bit is still a valid replay.
    let schemas = SchemaSet::load();
    let mut replay = read_repo_json("schemas/examples/replay.example.json");
    replay["frames"][0][11] = json!(0x0fff);
    schemas.validate("replay", &replay).unwrap();
}
