//! Native tests of the export envelope: every call returns a well-formed envelope with the
//! right error code, and nothing panics on hostile input.

use serde_json::{Value, json};
use sim_gates::{example, read_json, ruleset_json};
use sim_wasm::{
    generate_track_json, run_race_json, run_scripted_json, run_time_trial_json, sim_version_string,
    theoretical_lap_json, track_geometry_json, validate_design_json,
};

/// Parses an envelope and checks its shape strictly. Returns `(code, message)` for errors, or
/// panics for a successful envelope.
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

/// Parses a successful envelope strictly and returns its value.
fn ok_value(envelope: &str) -> Value {
    let value: Value = serde_json::from_str(envelope)
        .unwrap_or_else(|err| panic!("envelope is not JSON ({err}): {envelope}"));
    let object = value.as_object().expect("envelope is an object");
    assert_eq!(object.get("ok"), Some(&json!(true)), "{envelope}");
    assert_eq!(
        object.len(),
        2,
        "ok envelope has only ok and value: {envelope}"
    );
    object["value"].clone()
}

fn assert_code(envelope: &str, code: &str) -> String {
    let (actual, message) = error_of(envelope);
    assert_eq!(actual, code, "message: {message}");
    message
}

fn rules() -> Value {
    read_json("rules/gt3-v1.json")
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
    assert_eq!(sim_version_string(), "0.6.0");
    assert_eq!(sim_version_string(), sim_core::SIM_VERSION);
    assert_eq!(sim_wasm::sim_version(), "0.6.0");
}

#[test]
fn validate_design_envelopes() {
    let rules = ruleset_json("gt3-v1");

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
    for any in ["42", "null", "\"car\"", "{}", "{\"turbo\":true}"] {
        let result = ok_value(&validate_design_json(any, &rules));
        assert_eq!(result["valid"], json!(false), "{any}");
        assert!(!result["errors"].as_array().unwrap().is_empty(), "{any}");
    }
    let result = ok_value(&validate_design_json(&design().to_string(), &rules));
    assert_eq!(result["valid"], json!(true), "{result}");

    // A ruleset that parses but makes no sense is invalid_ruleset.
    let nonsense = rules_value_with(|r| r["limits"]["wheelbase_m"] = json!([3.2, 2.2]));
    let msg = assert_code(
        &validate_design_json(&design().to_string(), &nonsense),
        "invalid_ruleset",
    );
    assert!(msg.contains("limits.wheelbase_m"), "{msg}");
}

fn rules_value_with(edit: impl FnOnce(&mut Value)) -> String {
    let mut value = rules();
    edit(&mut value);
    value.to_string()
}

#[test]
fn track_geometry_envelopes() {
    let geometry = ok_value(&track_geometry_json(&track().to_string()));
    assert_eq!(geometry["track_id"], json!("example-ring"));
    let geometry = ok_value(&track_geometry_json(
        &example("track.generated.json").to_string(),
    ));
    assert_eq!(geometry["kind"], json!("generated"));

    // A figure eight crosses itself.
    let mut eight = track();
    eight["control_points"] = json!([
        [0, 0],
        [200, 200],
        [400, 0],
        [200, -200],
        [0, 0.5],
        [-200, 200],
        [-400, 0],
        [-200, -200]
    ]);
    let msg = assert_code(&track_geometry_json(&eight.to_string()), "invalid_track");
    assert!(
        msg.contains("overlaps itself") || msg.contains("closer than"),
        "{msg}"
    );

    let mut few = track();
    few["control_points"] = json!([[0, 0], [100, 0], [100, 100]]);
    let msg = assert_code(&track_geometry_json(&few.to_string()), "invalid_request");
    assert!(msg.contains("at least 4"), "{msg}");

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
    // A generated track: kind generated, its own seed in the generator block, accepted by
    // track validation, the same for the same seed and different for another.
    let mut geometries = Vec::new();
    for seed in [0.0, 1.0, 42.0, 4_294_967_295.0] {
        let envelope = generate_track_json(seed);
        assert_eq!(
            envelope,
            generate_track_json(seed),
            "seed {seed} is not repeatable"
        );
        let track = ok_value(&envelope);
        assert_eq!(track["kind"], json!("generated"), "{track}");
        assert_eq!(track["generator"]["seed"], json!(seed as u64), "{track}");
        let typed: sim_core::Track = serde_json::from_value(track.clone())
            .unwrap_or_else(|err| panic!("seed {seed}: not a Track ({err})"));
        assert_eq!(
            typed.generator.map(|g| u64::from(g.seed)),
            Some(seed as u64)
        );
        let geometry = ok_value(&track_geometry_json(&track.to_string()));
        geometries.push(geometry["centerline"].clone());
    }
    for (a, b) in geometries.iter().zip(geometries.iter().skip(1)) {
        assert_ne!(a, b, "two seeds gave the same track");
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
    // The driver's own grip-limited lap: positive, and a little below the lap it drives.
    let request = json!({ "design": design(), "ruleset": rules(), "track": track() });
    let theoretical = ok_value(&theoretical_lap_json(&request.to_string()))["lap_time_s"]
        .as_f64()
        .expect("lap_time_s is a number");
    let trial = ok_value(&run_time_trial_json(&time_trial_request().to_string()));
    let best = trial["telemetry"]["best_lap_s"]
        .as_f64()
        .expect("a best lap");
    assert!(
        theoretical > 0.0 && theoretical < best && best < theoretical * 1.03,
        "theoretical {theoretical} s, best {best} s"
    );
    assert_eq!(
        trial["telemetry"]["theoretical_lap_s"].as_f64(),
        Some((theoretical * 1000.0).round() / 1000.0)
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
    // The standard driver finishes the example ring.
    let out = ok_value(&run_time_trial_json(&time_trial_request().to_string()));
    assert_eq!(out["telemetry"]["status"], json!("finished"));
    assert_eq!(out["telemetry"]["laps_completed"], json!(3));
    assert_eq!(out["replay"]["hash"], out["telemetry"]["replay_hash"]);
    assert_eq!(out["replay"]["cars"][0]["name"], json!("Reference"));

    let mut request = time_trial_request();
    request["record_replay"] = json!(false);
    request["car_id"] = json!("x");
    request["name"] = json!("X");
    let quiet = ok_value(&run_time_trial_json(&request.to_string()));
    assert!(quiet.get("replay").is_none());
    assert_ne!(
        quiet["telemetry"]["replay_hash"],
        out["telemetry"]["replay_hash"]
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
    let out = ok_value(&run_race_json(&race_request().to_string()));
    assert_eq!(out["replay"]["hash"], out["result"]["replay_hash"]);
    assert_eq!(out["result"]["grid"], json!(["a", "b"]));
    assert_eq!(out["replay"]["cars"][0]["model"], json!("m"));

    // Neither hash depends on record_replay.
    let mut request = race_request();
    request["record_replay"] = json!(false);
    let quiet = ok_value(&run_race_json(&request.to_string()));
    assert!(quiet.get("replay").is_none());
    assert_eq!(quiet["result"], out["result"]);

    let mut request = race_request();
    request["contact"] = json!(false);
    let ghosts = ok_value(&run_race_json(&request.to_string()));
    assert_eq!(ghosts["result"]["contact"], json!(false));

    let mut request = race_request();
    request["cars"][1]["design"]["aero"]["splitter_pct"] = json!(150);
    let msg = assert_code(&run_race_json(&request.to_string()), "invalid_design");
    assert!(
        msg.contains("cars[1]") && msg.contains("/aero/splitter_pct"),
        "{msg}"
    );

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

/// `cars[].penalty_s` through the export: 0 is the same bytes as absent, out of range and
/// non-numbers are `invalid_request`, and a penalty shows in the classification.
#[test]
fn run_race_steward_penalty_envelopes() {
    let plain = run_race_json(&race_request().to_string());
    let mut request = race_request();
    request["cars"][0]["penalty_s"] = json!(0);
    request["cars"][1]["penalty_s"] = json!(0.0);
    assert_eq!(run_race_json(&request.to_string()), plain);

    for bad in [
        json!(-1),
        json!(600.5),
        json!(1e308),
        json!(null),
        json!("5"),
    ] {
        let mut request = race_request();
        request["cars"][1]["penalty_s"] = bad.clone();
        let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
        assert!(msg.contains("cars[1].penalty_s"), "{bad}: {msg}");
    }

    let mut request = race_request();
    request["cars"][1]["penalty_s"] = json!(600);
    let out = ok_value(&run_race_json(&request.to_string()));
    let rows = out["result"]["classification"].as_array().unwrap();
    let b = rows.iter().find(|r| r["car_id"] == json!("b")).unwrap();
    assert!(b["penalty_s"].as_f64().unwrap() >= 600.0, "{b}");
    assert_eq!(out["replay"]["events"][1]["type"], json!("penalty"));
    assert_eq!(out["replay"]["events"][1]["t_s"], json!(0.0));
    assert_eq!(out["replay"]["events"][1]["car"], json!(1));
    assert_eq!(out["replay"]["events"][1]["time_s"], json!(600.0));
    assert_eq!(out["replay"]["events"][1]["source"], json!("stewards"));
    let sourced: Vec<&Value> = out["replay"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e.get("source").is_some())
        .collect();
    assert_eq!(sourced.len(), 1, "only the steward event has a source");
    let plain: Value = serde_json::from_str(&plain).unwrap();
    assert!(
        plain["value"]["replay"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e.get("source").is_none())
    );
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
    let rules = ruleset_json("gt3-v1");
    for input in inputs {
        assert_code(&track_geometry_json(input), "invalid_request");
        assert_code(&theoretical_lap_json(input), "invalid_request");
        assert_code(&run_time_trial_json(input), "invalid_request");
        assert_code(&run_race_json(input), "invalid_request");
        assert_code(&run_scripted_json(input), "invalid_request");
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

fn scripted_request() -> Value {
    json!({
        "design": design(), "ruleset": rules(), "track": track(), "seed": 9, "duration_s": 12.5,
        "inputs": [
            { "t_s": 0.0, "throttle": 1.0, "brake": 0.0, "steer": 0.0 },
            { "t_s": 5.0, "throttle": 0.0, "brake": 0.8, "steer": -0.25 }
        ]
    })
}

/// The request `smoke.mjs` runs through the WASM build. Native and WASM must agree on its hash.
#[test]
fn native_hash_matches_the_wasm_smoke_test() {
    let request = json!({
        "design": design(), "ruleset": rules(), "track": track(), "seed": 11, "duration_s": 20,
        "inputs": [
            { "t_s": 0, "throttle": 1, "brake": 0, "steer": 0 },
            { "t_s": 8, "throttle": 0, "brake": 1, "steer": 0.5 }
        ]
    });
    let out = ok_value(&run_scripted_json(&request.to_string()));
    assert_eq!(
        out["replay_hash"],
        json!("19327a4e843745a31a942b13e29e2ba70826dc068df9477ed06fcfa45b7ee6da")
    );
}

/// The time trial `smoke.mjs` runs through the WASM build with the standard driver.
/// Native and WASM must agree; the hash changes whenever the driver does.
#[test]
fn native_time_trial_hash_matches_the_wasm_smoke_test() {
    let request =
        json!({ "design": design(), "ruleset": rules(), "track": track(), "laps": 2, "seed": 3 });
    let out = ok_value(&run_time_trial_json(&request.to_string()));
    assert_eq!(
        out["telemetry"]["replay_hash"],
        json!("07921ea4f83c29a217d5761daab7f7e734c89a3131ee02fda65bb9b53b1d193b")
    );
}

/// The race `smoke.mjs` runs through the WASM build. Native and WASM must agree on both
/// hashes; they change whenever the driver or the race rules do.
#[test]
fn native_race_hashes_match_the_wasm_smoke_test() {
    let request = json!({
        "cars": [
            { "car_id": "reference", "name": "Reference", "design": design() },
            { "car_id": "minimal", "name": "Minimal", "design": example("design.minimal.json") },
            { "car_id": "third", "name": "Third", "design": design() }
        ],
        "ruleset": rules(), "track": track(), "laps": 2, "seed": 7
    });
    let out = ok_value(&run_race_json(&request.to_string()));
    assert_eq!(
        (&out["result"]["result_hash"], &out["result"]["replay_hash"]),
        (
            &json!("3655197074d06c34a64fb8438048ac3b7f4d548bb2f2a3030f0b6e88513220e1"),
            &json!("002c7bc346d07e368d6e6f09ea2d040a0247e968a1c563c53949ab9cf0e2c2fa")
        )
    );
}

#[test]
fn run_scripted_envelopes() {
    let out = ok_value(&run_scripted_json(&scripted_request().to_string()));
    assert_eq!(out["final_state"]["t_s"], json!(12.5));
    assert_eq!(out["replay"]["hash"], out["replay_hash"]);

    let mut request = scripted_request();
    request["initial_speed_ms"] = json!(30.0);
    request["record_replay"] = json!(false);
    let quiet = ok_value(&run_scripted_json(&request.to_string()));
    assert!(quiet.get("replay").is_none());

    // The hash does not depend on record_replay.
    let mut request = scripted_request();
    request["record_replay"] = json!(false);
    let without = ok_value(&run_scripted_json(&request.to_string()));
    assert_eq!(without["replay_hash"], out["replay_hash"]);

    let mut request = scripted_request();
    request["design"]["chassis"]["wheelbase_m"] = json!(9.0);
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_design");
    assert!(msg.contains("/chassis/wheelbase_m"), "{msg}");

    let mut request = scripted_request();
    request["inputs"][1]["throttle"] = json!("full");
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_request");
    assert!(msg.contains("request_json at inputs[1].throttle"), "{msg}");

    let mut request = scripted_request();
    request["inputs"][1]["steer"] = json!(-1.5);
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_request");
    assert!(
        msg.contains("inputs[1].steer must be between -1 and 1"),
        "{msg}"
    );

    let mut request = scripted_request();
    request["inputs"][1]["t_s"] = json!(-1.0);
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_request");
    assert!(msg.contains("sorted by t_s"), "{msg}");

    let mut request = scripted_request();
    request["duration_s"] = json!(601);
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_request");
    assert!(msg.starts_with("duration_s"), "{msg}");
}

#[test]
fn nested_ruleset_and_track_parse_errors_are_invalid_request() {
    let mut request = scripted_request();
    request["ruleset"]["components"]
        .as_object_mut()
        .unwrap()
        .remove("gearbox");
    let msg = assert_code(&run_scripted_json(&request.to_string()), "invalid_request");
    assert!(msg.contains("request_json at ruleset.components"), "{msg}");
    assert!(msg.contains("missing field `gearbox`"), "{msg}");

    let mut request = time_trial_request();
    request["track"]["control_points"] = json!("none");
    let msg = assert_code(
        &run_time_trial_json(&request.to_string()),
        "invalid_request",
    );
    assert!(
        msg.contains("request_json at track.control_points"),
        "{msg}"
    );

    let no_nominal = rules_value_with(|r| {
        r["components"]["tire_widths"]["narrow"]
            .as_object_mut()
            .unwrap()
            .remove("nominal_load_n");
    });
    let msg = assert_code(
        &validate_design_json(&design().to_string(), &no_nominal),
        "invalid_request",
    );
    assert!(
        msg.contains("ruleset_json at components.tire_widths.narrow"),
        "{msg}"
    );
}

/// The smoke test's race with the instinct in the last car and a radio log, as `smoke.mjs`
/// runs it.
fn instinct_race_request() -> Value {
    json!({
        "cars": [
            { "car_id": "reference", "name": "Reference", "design": design() },
            { "car_id": "minimal", "name": "Minimal", "design": example("design.minimal.json") },
            { "car_id": "third", "name": "Third", "design": design(), "driver": {
                "kind": "instinct",
                "radio": [
                    { "t_s": 4.0, "command": "push" },
                    { "t_s": 21.5, "command": "save_tires" },
                    { "t_s": 40.0, "command": "defend" }
                ]
            } }
        ],
        "ruleset": rules(), "track": track(), "laps": 2, "seed": 7
    })
}

/// The `driver` block and `stop_at_s` through the export: a race with a radio log and the race
/// status, both pinned in `smoke.mjs` as well (native and WASM must agree). They change
/// whenever the driver, the instinct network, or the race rules do; update both together.
#[test]
fn native_instinct_race_and_status_match_the_wasm_smoke_test() {
    let out = ok_value(&run_race_json(&instinct_race_request().to_string()));
    assert_eq!(out["replay"]["instinct"]["car"], json!(2));
    assert_eq!(out["replay"]["hash"], out["result"]["replay_hash"]);
    let mut request = instinct_race_request();
    request["stop_at_s"] = json!(30.0);
    let status = run_race_json(&request.to_string());
    let value = ok_value(&status);
    assert_eq!(value.as_object().unwrap().len(), 1, "{value}");
    assert_eq!(value["status"]["t_s"], json!(30.0));
    assert_eq!(value["status"]["cars"][2]["command"], json!("save_tires"));
    assert_eq!(
        (
            &out["result"]["result_hash"],
            &out["result"]["replay_hash"],
            &json!(sim_core::hash::sha256_hex(status.as_bytes()))
        ),
        (
            &json!("da459d86e69a074036d59f642f148828eddd4663e472d620470ea3882729d475"),
            &json!("0bb2b1d75d35ddfa427cee9c7326ae0b2b2550b518ce778a7e601549a4839385"),
            &json!("93eb860ecb92f69779d005ed214b2285b0df27326f43f81a2f183ee39f5416db")
        )
    );
}

#[test]
fn run_race_instinct_envelopes() {
    // No driver block and no stop_at_s: the same bytes as ever (pinned above).
    let mut request = instinct_race_request();
    request["cars"][2].as_object_mut().unwrap().remove("driver");
    let plain = run_race_json(&request.to_string());
    let value = ok_value(&plain);
    assert!(value["replay"].get("instinct").is_none());

    // An empty log is the network alone, and a log that only says balanced is the same race.
    let mut alone = instinct_race_request();
    alone["cars"][2]["driver"]["radio"] = json!([]);
    let mut balanced = alone.clone();
    balanced["cars"][2]["driver"]["radio"] = json!([{ "t_s": 0, "command": "balanced" }]);
    assert_eq!(
        run_race_json(&alone.to_string()),
        run_race_json(&balanced.to_string())
    );

    let mut two = instinct_race_request();
    two["cars"][1]["driver"] = json!({ "kind": "instinct", "radio": [] });
    let msg = assert_code(&run_race_json(&two.to_string()), "invalid_request");
    assert!(msg.contains("at most one car"), "{msg}");

    for (edit, path) in [
        (
            json!({ "kind": "instinct", "radio": [{ "t_s": 1, "command": "attack" }] }),
            "cars[2].driver.radio[0].command",
        ),
        (
            json!({ "kind": "pilot", "radio": [] }),
            "cars[2].driver.kind",
        ),
        (
            json!({ "kind": "instinct", "radio": [], "extra": 1 }),
            "cars[2].driver",
        ),
        (
            json!({ "kind": "instinct", "radio": [{ "t_s": -1, "command": "push" }] }),
            "cars[2].driver.radio[0].t_s",
        ),
        (
            json!({ "kind": "instinct", "radio": [{ "t_s": 5, "command": "push" }, { "t_s": 5, "command": "defend" }] }),
            "cars[2].driver.radio[1].t_s",
        ),
        (json!(null), "cars[2].driver"),
    ] {
        let mut request = instinct_race_request();
        request["cars"][2]["driver"] = edit.clone();
        let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
        assert!(msg.contains(path), "{edit}: {msg}");
    }
    for bad in [json!(0), json!(-1), json!("5"), json!(null)] {
        let mut request = instinct_race_request();
        request["stop_at_s"] = bad.clone();
        let msg = assert_code(&run_race_json(&request.to_string()), "invalid_request");
        assert!(msg.contains("stop_at_s"), "{bad}: {msg}");
    }
    // A design error still wins over the radio.
    let mut request = instinct_race_request();
    request["stop_at_s"] = json!(10);
    request["cars"][0]["design"]["aero"]["splitter_pct"] = json!(150);
    assert_code(&run_race_json(&request.to_string()), "invalid_design");
}

/// The driver's practice: the smoke test's time trial with the instinct and a radio log, as
/// `smoke.mjs` runs it. Native and WASM must agree on the hash and on the whole envelope; they
/// change whenever the driver, the instinct network, or the physics do.
#[test]
fn native_practice_matches_the_wasm_smoke_test() {
    let practice = |radio: Value| {
        json!({
            "design": design(), "ruleset": rules(), "track": track(), "laps": 2, "seed": 3,
            "driver": { "kind": "instinct", "radio": radio }
        })
    };
    let request = practice(json!([
        { "t_s": 5.0, "command": "push" },
        { "t_s": 30.0, "command": "save_tires" }
    ]));
    let envelope = run_time_trial_json(&request.to_string());
    let out = ok_value(&envelope);
    assert_eq!(out["replay"]["instinct"]["car"], json!(0));
    assert_eq!(
        out["replay"]["instinct"]["commands"],
        json!([
            { "t_s": 0.0, "command": "balanced" },
            { "t_s": 5.0, "command": "push" },
            { "t_s": 30.0, "command": "save_tires" }
        ])
    );
    // An empty radio is the same run as one that only says balanced.
    assert_eq!(
        run_time_trial_json(&practice(json!([])).to_string()),
        run_time_trial_json(&practice(json!([{ "t_s": 0, "command": "balanced" }])).to_string())
    );
    let msg = assert_code(
        &run_time_trial_json(
            &practice(json!([{ "t_s": 1, "command": "push" }, { "t_s": 0.5, "command": "push" }]))
                .to_string(),
        ),
        "invalid_request",
    );
    assert!(msg.contains("driver.radio[1].t_s"), "{msg}");
    assert_eq!(
        (
            &out["telemetry"]["replay_hash"],
            &json!(sim_core::hash::sha256_hex(envelope.as_bytes()))
        ),
        (
            &json!("36d8c41d2b091bb04dc7bcd15cd114d544bddc87ce988f62ad9d7a239cb7975a"),
            &json!("4d9cd207008f4482b9d4d744b4b9f9f74897892d88c96a4de1951323314ded2c")
        )
    );
}

/// The Phase 10 gate's check, as `smoke.mjs` runs it through the WASM build: an instinct race
/// with a radio log on a public track gives the same controls and the same race hash natively
/// and in WASM. The controls are the instinct car's steer, throttle and brake in every frame
/// (`steer_mrad`, `throttle_pct`, `brake_pct`) and the network's three outputs in every trace
/// sample, as one integer array; its SHA-256 over the JSON text is pinned in both places with
/// the replay and result hashes. They change whenever the instinct network or the physics do.
#[test]
fn native_instinct_controls_and_hash_match_the_wasm_smoke_test() {
    let request = json!({
        "cars": [
            { "car_id": "minimal", "name": "Minimal", "design": example("design.minimal.json") },
            { "car_id": "reference", "name": "Reference", "design": design() },
            { "car_id": "instinct", "name": "Instinct", "design": design(), "driver": {
                "kind": "instinct",
                "radio": [
                    { "t_s": 6.0, "command": "push" },
                    { "t_s": 35.0, "command": "defend" },
                    { "t_s": 60.0, "command": "save_tires" },
                    { "t_s": 90.0, "command": "balanced" }
                ]
            } }
        ],
        "ruleset": rules(), "track": read_json("tracks/long-reach.json"), "laps": 2, "seed": 11
    });
    let out = ok_value(&run_race_json(&request.to_string()));
    let replay = &out["replay"];
    let block = &replay["instinct"];
    assert_eq!(block["car"], json!(2));
    assert_eq!(block["layer_size"], json!(sim_core::driver::LAYER_SIZE));
    let commands: Vec<&str> = block["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["command"].as_str().unwrap())
        .collect();
    assert_eq!(
        commands,
        ["balanced", "push", "defend", "save_tires", "balanced"]
    );
    let controls = instinct_controls(replay);
    assert!(controls.iter().any(|v| *v != 0));
    let finished = out["result"]["classification"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["car_id"] == json!("instinct"))
        .unwrap()["status"]
        .clone();
    assert_eq!(finished, json!("finished"));
    assert_eq!(
        (
            &json!(sim_core::hash::sha256_hex(
                serde_json::to_string(&controls).unwrap().as_bytes()
            )),
            &out["result"]["replay_hash"],
            &out["result"]["result_hash"]
        ),
        (
            &json!("c5f398d03433e355e78f8700ebfae9f157f10a3e637c431350545609937b125e"),
            &json!("1febc8e6acfa96700bd3a2c327247ab7852de690031c865be3aebd5ac3c2e2e6"),
            &json!("1bfee624227103db4a8a035fe9549ecd0cc48f1a93ad1b7dff8380c95e8547bf")
        )
    );
}

/// The instinct car's controls in a race replay: per frame its steer, throttle and brake
/// channels, then per trace sample the network's three outputs.
fn instinct_controls(replay: &Value) -> Vec<i64> {
    let car = replay["instinct"]["car"].as_u64().unwrap() as usize;
    let width = replay["instinct"]["layer_size"].as_u64().unwrap() as usize + 3;
    let frames = replay["frames"][car].as_array().unwrap();
    let channels = replay["channels"].as_array().unwrap().len();
    let mut out: Vec<i64> = Vec::new();
    for frame in frames.chunks(channels) {
        out.extend(frame[4..7].iter().map(|v| v.as_i64().unwrap()));
    }
    for sample in replay["instinct"]["trace"]
        .as_array()
        .unwrap()
        .chunks(width)
    {
        out.extend(sample[width - 3..].iter().map(|v| v.as_i64().unwrap()));
    }
    out
}
