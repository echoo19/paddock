//! The native build reproduces the golden replays recorded from WASM in `tests/golden/`
//! (CLAUDE.md: native and WASM must agree bit for bit):
//!
//! - `phase1-scripted.json`: driverless scripted runs;
//! - `phase2-time-trials.json`: time trials with the standard driver on public and generated
//!   tracks (so the driver and the track generator agree across builds too).

use serde_json::{Value, json};
use sim_core::{SIM_VERSION, ScriptedRequest, TimeTrialRequest};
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

#[test]
fn native_time_trials_reproduce_wasm_golden_hashes() {
    let golden = read_json("tests/golden/phase2-time-trials.json");
    assert_eq!(golden["sim_version"], json!(SIM_VERSION));
    let ruleset = read_json(golden["ruleset"].as_str().expect("ruleset path"));
    let cases = golden["cases"].as_array().expect("cases");
    assert!(cases.len() >= 5);
    for case in cases {
        let name = case["name"].as_str().expect("name");
        let track_spec = case["track"].as_str().expect("track");
        let track = match track_spec.strip_prefix("generated:") {
            Some(seed) => {
                let seed: u32 = seed.parse().expect("generator seed");
                serde_json::to_value(sim_core::api::generate_track(seed).expect("generate"))
                    .expect("track json")
            }
            None => read_json(track_spec),
        };
        let request = json!({
            "design": read_json(case["design"].as_str().expect("design path")),
            "ruleset": ruleset.clone(),
            "track": track,
            "laps": case["laps"].clone(),
            "seed": case["seed"].clone(),
            "record_replay": false,
        });
        let request: TimeTrialRequest = serde_json::from_value(request)
            .unwrap_or_else(|err| panic!("{name}: request does not parse: {err}"));
        let response = sim_core::api::run_time_trial(&request)
            .unwrap_or_else(|err| panic!("{name}: run_time_trial failed: {err:?}"));
        let t = serde_json::to_value(&response.telemetry).expect("telemetry json");
        println!(
            "{name}: native {} total {} theoretical {}",
            t["replay_hash"], t["total_time_s"], t["theoretical_lap_s"]
        );
        for key in [
            "replay_hash",
            "status",
            "laps_completed",
            "total_time_s",
            "theoretical_lap_s",
        ] {
            assert_eq!(t[key], case[key], "{name}: native {key} differs from WASM");
        }
    }
}
