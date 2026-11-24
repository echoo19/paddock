//! The native build reproduces the golden scripted replays recorded from WASM in
//! `tests/golden/phase1-scripted.json` (CLAUDE.md: native and WASM must agree bit for bit).

use serde_json::{Value, json};
use sim_core::{SIM_VERSION, ScriptedRequest};
use sim_gates::read_json;

#[test]
fn native_build_reproduces_wasm_golden_hashes() {
    let golden = read_json("tests/golden/phase1-scripted.json");
    assert_eq!(
        golden["sim_version"],
        json!(SIM_VERSION),
        "golden file sim_version"
    );
    let ruleset = read_json(golden["ruleset"].as_str().expect("ruleset path"));
    let cases = golden["cases"].as_array().expect("cases");
    assert!(cases.len() >= 3);
    for case in cases {
        let name = case["name"].as_str().expect("name");
        let request = json!({
            "design": read_json(case["design"].as_str().expect("design path")),
            "ruleset": ruleset.clone(),
            "track": read_json(case["track"].as_str().expect("track path")),
            "seed": case["seed"].clone(),
            "duration_s": case["duration_s"].clone(),
            "initial_speed_ms": case["initial_speed_ms"].clone(),
            "inputs": case["inputs"].clone(),
            "record_replay": false,
        });
        let request: ScriptedRequest = serde_json::from_value(request)
            .unwrap_or_else(|err| panic!("{name}: request does not parse: {err}"));
        let response = sim_core::api::run_scripted(&request)
            .unwrap_or_else(|err| panic!("{name}: run_scripted failed: {err:?}"));
        assert_eq!(
            Value::String(response.replay_hash.clone()),
            case["replay_hash"],
            "{name}: native hash differs from the WASM golden hash"
        );
        assert_eq!(
            response.final_state.speed_ms.to_bits(),
            case["final_speed_ms"]
                .as_f64()
                .expect("final speed")
                .to_bits(),
            "{name}: final speed differs bitwise"
        );
    }
}
