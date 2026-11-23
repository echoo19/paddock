//! Negative tests: documents that break the schema shape must fail to deserialize, and request
//! defaults from SIM_API.md must apply.

mod common;

use serde_json::{Value, json};
use sim_core::{
    Design, Drivetrain, Entry, RaceRequest, Replay, SimError, TheoreticalLapRequest,
    TimeTrialRequest, TimeTrialResponse, api,
};

use common::{SchemaSet, read_repo_json};

fn reference_design() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

fn ruleset() -> Value {
    read_repo_json("rules/formula-a-v1.json")
}

fn track() -> Value {
    read_repo_json("schemas/examples/track.example.json")
}

/// Asserts the design fails to deserialize and the error mentions `needle`.
fn assert_design_rejected(design: Value, needle: &str) {
    let err = serde_json::from_value::<Design>(design).expect_err("design should be rejected");
    let message = err.to_string();
    assert!(
        message.contains(needle),
        "error {message:?} does not mention {needle:?}"
    );
}

#[test]
fn reference_design_parses() {
    let design: Design = serde_json::from_value(reference_design()).unwrap();
    assert_eq!(design.powertrain.drivetrain, Drivetrain::Rwd);
    assert_eq!(design.powertrain.gear_ratios.len(), 6);
    assert_eq!(
        design.cosmetic.and_then(|c| c.name).as_deref(),
        Some("Reference")
    );
}

#[test]
fn design_with_unknown_top_level_field_is_rejected() {
    let mut design = reference_design();
    design["turbo"] = json!(true);
    assert_design_rejected(design, "unknown field `turbo`");
}

#[test]
fn design_with_unknown_nested_field_is_rejected() {
    let mut design = reference_design();
    design["aero"]["diffuser_pct"] = json!(20);
    assert_design_rejected(design, "unknown field `diffuser_pct`");
}

#[test]
fn design_with_out_of_enum_drivetrain_is_rejected() {
    let mut design = reference_design();
    design["powertrain"]["drivetrain"] = json!("4WD");
    assert_design_rejected(design, "unknown variant `4WD`");
}

#[test]
fn design_enums_are_case_sensitive() {
    let mut design = reference_design();
    design["powertrain"]["drivetrain"] = json!("rwd");
    assert_design_rejected(design, "unknown variant `rwd`");

    let mut design = reference_design();
    design["tires"]["compound"] = json!("Soft");
    assert_design_rejected(design, "unknown variant `Soft`");
}

#[test]
fn design_with_wrong_types_is_rejected() {
    let mut design = reference_design();
    design["chassis"]["wheelbase_m"] = json!("2.7");
    assert_design_rejected(design, "invalid type: string \"2.7\", expected f64");

    let mut design = reference_design();
    design["powertrain"]["engine_tier"] = json!(2.5);
    assert_design_rejected(design, "invalid type: floating point `2.5`, expected u8");

    let mut design = reference_design();
    design["powertrain"]["gear_ratios"] = json!(3.1);
    assert_design_rejected(design, "expected a sequence");
}

#[test]
fn design_missing_required_field_is_rejected() {
    let mut design = reference_design();
    design.as_object_mut().unwrap().remove("brakes");
    assert_design_rejected(design, "missing field `brakes`");
}

#[test]
fn structs_only_deserialize_from_objects() {
    // Plain serde derives would accept a struct as a positional array.
    let chassis = json!([2.7, 1.75, 47, 52]);
    let mut design = reference_design();
    design["chassis"] = chassis;
    assert_design_rejected(
        design,
        "invalid type: sequence, expected a JSON object (Chassis)",
    );

    let positional: Vec<Value> = reference_design()
        .as_object()
        .unwrap()
        .values()
        .cloned()
        .collect();
    assert_design_rejected(Value::Array(positional), "expected a JSON object (Design)");

    assert!(serde_json::from_value::<sim_core::Ruleset>(json!([])).is_err());
}

#[test]
fn enums_only_deserialize_from_strings() {
    // Plain serde derives would accept the externally tagged form {"RWD": null}.
    let mut design = reference_design();
    design["powertrain"]["drivetrain"] = json!({ "RWD": null });
    assert_design_rejected(design, "expected a string (Drivetrain)");

    let mut design = reference_design();
    design["tires"]["width"] = json!(1);
    assert_design_rejected(design, "expected a string (TireWidth)");
}

#[test]
fn optional_fields_reject_explicit_null() {
    let mut design = reference_design();
    design["cosmetic"] = Value::Null;
    assert_design_rejected(
        design,
        "invalid type: null, expected a JSON object (Cosmetic)",
    );

    let mut design = reference_design();
    design["cosmetic"]["number"] = Value::Null;
    assert_design_rejected(design, "invalid type: null, expected u8");

    let mut telemetry = read_repo_json("schemas/examples/telemetry.example.json");
    telemetry["best_lap_s"] = Value::Null;
    assert!(serde_json::from_value::<sim_core::Telemetry>(telemetry).is_err());

    // Absent optional fields are still fine.
    let mut design = reference_design();
    design.as_object_mut().unwrap().remove("cosmetic");
    let parsed: Design = serde_json::from_value(design).unwrap();
    assert_eq!(parsed.cosmetic, None);
}

#[test]
fn envelopes_are_strict_too() {
    use sim_core::Envelope;
    assert!(serde_json::from_str::<Envelope<Value>>(r#"[true, 1, null]"#).is_err());
    assert!(serde_json::from_str::<Envelope<Value>>(r#"{"ok":false,"error":null}"#).is_err());
    assert_eq!(
        serde_json::from_str::<Envelope<Value>>(r#"{"ok":true,"value":null}"#).unwrap(),
        Envelope::Ok(Value::Null)
    );
}

#[test]
fn replay_channels_must_match_exactly() {
    let mut replay = read_repo_json("schemas/examples/replay.example.json");
    assert!(serde_json::from_value::<Replay>(replay.clone()).is_ok());
    replay["channels"].as_array_mut().unwrap().swap(0, 1);
    let err = serde_json::from_value::<Replay>(replay).unwrap_err();
    assert!(err.to_string().contains("replay channels must be exactly"));
}

#[test]
fn format_constants_are_enforced() {
    let mut replay = read_repo_json("schemas/examples/replay.example.json");
    replay["format"] = json!("paddock-replay-2");
    assert!(serde_json::from_value::<Replay>(replay).is_err());

    let mut entry = read_repo_json("schemas/examples/entry.example.json");
    entry["format"] = json!("paddock-entry-0");
    assert!(serde_json::from_value::<Entry>(entry).is_err());
}

#[test]
fn seeds_outside_u32_are_rejected() {
    let request = json!({
        "design": reference_design(), "ruleset": ruleset(), "track": track(),
        "laps": 3, "seed": 4_294_967_296_u64,
    });
    assert!(serde_json::from_value::<TimeTrialRequest>(request).is_err());

    let request = json!({
        "design": reference_design(), "ruleset": ruleset(), "track": track(),
        "laps": 3, "seed": -1,
    });
    assert!(serde_json::from_value::<TimeTrialRequest>(request).is_err());
}

#[test]
fn time_trial_request_defaults() {
    let request: TimeTrialRequest = serde_json::from_value(json!({
        "design": reference_design(), "ruleset": ruleset(), "track": track(),
        "laps": 3, "seed": 4_294_967_295_u64,
    }))
    .unwrap();
    assert!(request.record_replay);
    assert_eq!(request.car_id, "car");
    assert_eq!(request.name, None);
    assert_eq!(request.car_name(), "Reference");
    assert_eq!(request.seed, u32::MAX);
    assert_eq!(request.check(), Ok(()));

    let minimal: TimeTrialRequest = serde_json::from_value(json!({
        "design": read_repo_json("schemas/examples/design.minimal.json"),
        "ruleset": ruleset(), "track": track(), "laps": 1, "seed": 0,
        "record_replay": false, "car_id": "x",
    }))
    .unwrap();
    assert!(!minimal.record_replay);
    assert_eq!(minimal.car_id, "x");
    assert_eq!(minimal.car_name(), "Car");
}

#[test]
fn time_trial_request_rejects_unknown_options_and_bad_laps() {
    let request = json!({
        "design": reference_design(), "ruleset": ruleset(), "track": track(),
        "laps": 3, "seed": 1, "record_reply": false,
    });
    assert!(serde_json::from_value::<TimeTrialRequest>(request).is_err());

    for laps in [0, 51] {
        let request: TimeTrialRequest = serde_json::from_value(json!({
            "design": reference_design(), "ruleset": ruleset(), "track": track(),
            "laps": laps, "seed": 1,
        }))
        .unwrap();
        assert!(request.check().is_err(), "laps {laps} should fail");
        let err = api::run_time_trial(&request).unwrap_err();
        assert_eq!(err.code, sim_core::ErrorCode::InvalidRequest);
    }
}

fn race_car(car_id: &str) -> Value {
    json!({ "car_id": car_id, "name": car_id, "design": reference_design() })
}

#[test]
fn race_request_defaults_and_checks() {
    let request: RaceRequest = serde_json::from_value(json!({
        "cars": [race_car("a"), race_car("b")],
        "ruleset": ruleset(), "track": track(), "laps": 5, "seed": 7,
    }))
    .unwrap();
    assert!(request.contact);
    assert!(request.record_replay);
    assert_eq!(request.check(), Ok(()));
    assert_eq!(
        api::run_race(&request),
        Err(SimError::not_implemented("run_race"))
    );

    let cases = [
        (vec![race_car("a")], "between 2 and 12"),
        (vec![race_car("a"); 13], "between 2 and 12"),
        (vec![race_car("a"), race_car("a")], "not unique"),
    ];
    for (cars, needle) in cases {
        let request: RaceRequest = serde_json::from_value(json!({
            "cars": cars, "ruleset": ruleset(), "track": track(), "laps": 5, "seed": 7,
        }))
        .unwrap();
        let err = request.check().unwrap_err();
        assert!(err.contains(needle), "{err:?} does not mention {needle:?}");
    }
}

#[test]
fn theoretical_lap_request_parses() {
    let request: TheoreticalLapRequest = serde_json::from_value(json!({
        "design": reference_design(), "ruleset": ruleset(), "track": track(),
    }))
    .unwrap();
    assert_eq!(request.track.id, "example-ring");
}

#[test]
fn time_trial_response_parts_match_their_schemas() {
    let telemetry = read_repo_json("schemas/examples/telemetry.example.json");
    let replay = read_repo_json("schemas/examples/replay.example.json");
    let response: TimeTrialResponse = serde_json::from_value(json!({
        "telemetry": telemetry, "replay": replay,
    }))
    .unwrap();
    let out = serde_json::to_value(&response).unwrap();
    let schemas = SchemaSet::load();
    schemas.validate("telemetry", &out["telemetry"]).unwrap();
    schemas.validate("replay", &out["replay"]).unwrap();

    let without_replay = TimeTrialResponse {
        replay: None,
        ..response
    };
    let out = serde_json::to_value(&without_replay).unwrap();
    assert!(out.get("replay").is_none(), "absent replay must be omitted");
}
