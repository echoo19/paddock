//! Native tests of the export envelope: every call returns a well-formed envelope with the
//! right error code, and nothing panics on hostile input.

use serde_json::{Value, json};
use sim_gates::{example, read_json, ruleset_json};
use sim_wasm::{
    generate_track_json, run_race_json, run_time_trial_json, sim_version_string,
    theoretical_lap_json, track_geometry_json, validate_design_json,
};

/// Parses an envelope and checks its shape strictly. Returns `(code, message)` for errors, or
/// panics for a successful envelope (nothing succeeds in Phase 0).
fn error_of(envelope: &str) -> (String, String) {
    let value: Value = serde_json::from_str(envelope)
        .unwrap_or_else(|err| panic!("envelope is not JSON ({err}): {envelope}"));
    let object = value.as_object().expect("envelope is an object");
    assert_eq!(object.get("ok"), Some(&json!(false)), "{envelope}");
    assert_eq!(
        object.len(),
        2,
        "error envelope has only ok and error: {envelope}"
    );
    let error = object["error"].as_object().expect("error is an object");
    assert_eq!(
        error.len(),
        2,
        "error has only code and message: {envelope}"
    );
    let code = error["code"].as_str().expect("code is a string").to_owned();
    let message = error["message"]
        .as_str()
        .expect("message is a string")
        .to_owned();
    assert!(!message.is_empty(), "message is empty: {envelope}");
    (code, message)
}

fn assert_code(envelope: &str, code: &str) -> String {
    let (actual, message) = error_of(envelope);
    assert_eq!(actual, code, "message: {message}");
    message
}

fn rules() -> Value {
    read_json("rules/formula-a-v1.json")
}

fn design() -> Value {
    example("design.reference.json")
}

fn track() -> Value {
    example("track.example.json")
}

fn time_trial_request() -> Value {
    json!({ "design": design(), "ruleset": rules(), "track": track(), "laps": 3, "seed": 1 })
}

fn race_request() -> Value {
    json!({
        "cars": [
            { "car_id": "a", "name": "A", "design": design(), "model": "m", "harness": "h" },
            { "car_id": "b", "name": "B", "design": example("design.minimal.json") }
        ],
        "ruleset": rules(), "track": track(), "laps": 5, "seed": 7
    })
}

#[test]
fn sim_version_matches_core() {
    assert_eq!(sim_version_string(), "0.1.0");
    assert_eq!(sim_version_string(), sim_core::SIM_VERSION);
    assert_eq!(sim_wasm::sim_version(), "0.1.0");
}

#[test]
fn validate_design_envelopes() {
    let rules = ruleset_json("formula-a-v1");

    let msg = assert_code(
        &validate_design_json("{not json", &rules),
        "invalid_request",
    );
    assert!(msg.starts_with("design_json is not valid JSON"), "{msg}");

    let msg = assert_code(&validate_design_json("", &rules), "invalid_request");
    assert!(msg.contains("design_json"), "{msg}");

    let msg = assert_code(
        &validate_design_json(&design().to_string(), "[]"),
        "invalid_request",
    );
    assert!(
        msg.starts_with("ruleset_json: invalid type: sequence"),
        "{msg}"
    );

    let bad_rules = rules_value_with(|r| r["costs"]["drivetrain"]["XWD"] = json!(1));
    let msg = assert_code(
        &validate_design_json(&design().to_string(), &bad_rules),
        "invalid_request",
    );
    assert!(msg.contains("ruleset_json at costs.drivetrain"), "{msg}");
    assert!(msg.contains("unknown field `XWD`"), "{msg}");

    // Any JSON value is accepted as a design; structural problems are the validator's job.
    for any in [
        "42",
        "null",
        "\"car\"",
        "{}",
        "{\"turbo\":true}",
        &design().to_string(),
    ] {
        assert_code(&validate_design_json(any, &rules), "not_implemented");
    }
}

fn rules_value_with(edit: impl FnOnce(&mut Value)) -> String {
    let mut value = rules();
    edit(&mut value);
    value.to_string()
}

#[test]
fn track_geometry_envelopes() {
    assert_code(
        &track_geometry_json(&track().to_string()),
        "not_implemented",
    );
    assert_code(
        &track_geometry_json(&example("track.generated.json").to_string()),
        "not_implemented",
    );

    let mut no_points = track();
    no_points.as_object_mut().unwrap().remove("control_points");
    let msg = assert_code(
        &track_geometry_json(&no_points.to_string()),
        "invalid_request",
    );
    assert!(msg.contains("missing field `control_points`"), "{msg}");

    let mut bad_kind = track();
    bad_kind["kind"] = json!("oval");
    let msg = assert_code(
        &track_geometry_json(&bad_kind.to_string()),
        "invalid_request",
    );
    assert!(msg.contains("track_json at kind"), "{msg}");
}

#[test]
fn generate_track_envelopes() {
    for seed in [0.0, 1.0, 42.0, 4_294_967_295.0] {
        assert_code(&generate_track_json(seed), "not_implemented");
    }
    for seed in [
        -1.0,
        0.5,
        4_294_967_296.0,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ] {
        let msg = assert_code(&generate_track_json(seed), "invalid_request");
        assert!(msg.starts_with("seed must be an integer"), "{msg}");
    }
}

#[test]
fn theoretical_lap_envelopes() {
    let request = json!({ "design": design(), "ruleset": rules(), "track": track() });
    assert_code(
        &theoretical_lap_json(&request.to_string()),
        "not_implemented",
    );

    let msg = assert_code(
        &theoretical_lap_json(&format!("{request} trailing")),
        "invalid_request",
    );
    assert!(msg.contains("not valid JSON"), "{msg}");

    let msg = assert_code(
        &theoretical_lap_json(r#"{"design":{},"ruleset":{},"track":{}}"#),
        "invalid_request",
    );
    assert!(msg.contains("missing field"), "{msg}");
}

#[test]
fn run_time_trial_envelopes() {
    assert_code(
        &run_time_trial_json(&time_trial_request().to_string()),
        "not_implemented",
    );

    let mut request = time_trial_request();
    request["record_replay"] = json!(false);
    request["car_id"] = json!("x");
    request["name"] = json!("X");
    assert_code(
        &run_time_trial_json(&request.to_string()),
        "not_implemented",
    );

    let mut request = time_trial_request();
    request["design"]["powertrain"]["drivetrain"] = json!("4WD");
    let msg = assert_code(
        &run_time_trial_json(&request.to_string()),
        "invalid_request",
    );
    assert!(
        msg.contains("request_json at design.powertrain.drivetrain"),
        "{msg}"
    );

    let mut request = time_trial_request();
    request["laps"] = json!(0);
    let msg = assert_code(
        &run_time_trial_json(&request.to_string()),
        "invalid_request",
    );
    assert!(msg.contains("laps must be between 1 and 50"), "{msg}");

    let mut request = time_trial_request();
    request.as_object_mut().unwrap().remove("seed");
    let msg = assert_code(
        &run_time_trial_json(&request.to_string()),
        "invalid_request",
    );
    assert!(msg.contains("missing field `seed`"), "{msg}");

    let mut request = time_trial_request();
    request["seed"] = json!(4_294_967_296_u64);
    let msg = assert_code(
        &run_time_trial_json(&request.to_string()),
        "invalid_request",
    );
    assert!(msg.contains("request_json at seed"), "{msg}");
}

#[test]
fn run_race_envelopes() {
    assert_code(
        &run_race_json(&race_request().to_string()),
        "not_implemented",
    );

    let mut request = race_request();
    request["contact"] = json!(false);
    request["record_replay"] = json!(false);
    assert_code(&run_race_json(&request.to_string()), "not_implemented");

    let mut request = race_request();
    request["cars"][1]["design"]["tires"]["width"] = json!("huge");
    let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
    assert!(
        msg.contains("request_json at cars[1].design.tires.width"),
        "{msg}"
    );

    let mut request = race_request();
    request["cars"].as_array_mut().unwrap().truncate(1);
    let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
    assert!(msg.contains("between 2 and 12"), "{msg}");

    let mut request = race_request();
    request["cars"][1]["car_id"] = json!("a");
    let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
    assert!(msg.contains("not unique"), "{msg}");
}

#[test]
fn hostile_input_never_panics() {
    let deep_array = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    let deep_object = "{\"a\":".repeat(10_000);
    let inputs = [
        "",
        " ",
        "\u{0}",
        "\u{feff}{}",
        "nul",
        "1e999999",
        "-",
        "\"\\ud800\"",
        &deep_array,
        &deep_object,
    ];
    let rules = ruleset_json("formula-a-v1");
    for input in inputs {
        assert_code(&track_geometry_json(input), "invalid_request");
        assert_code(&theoretical_lap_json(input), "invalid_request");
        assert_code(&run_time_trial_json(input), "invalid_request");
        assert_code(&run_race_json(input), "invalid_request");
        assert_code(
            &validate_design_json(&design().to_string(), input),
            "invalid_request",
        );
    }
    // As a design, only syntactically broken input is an error.
    assert_code(
        &validate_design_json(&deep_array, &rules),
        "invalid_request",
    );
    assert_code(&validate_design_json("", &rules), "invalid_request");
}
