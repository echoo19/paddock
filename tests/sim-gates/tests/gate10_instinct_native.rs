//! BUILD "Phase 10", items 1 and 3, native against WASM: "native and WASM give the same controls
//! and the same race hash"; "the same race and log run in Rust and in WASM agree".
//!
//! The same requests are run here through `sim_core::api` and, in the same test, through the built
//! WASM package (`crates/sim-wasm/pkg`) under Node. The whole responses must be equal: the result
//! with its hashes, and the replay with the instinct's trace (one sample per frame of its last
//! hidden layer and its three outputs, the controls it gave). Nothing is compared against a
//! number written here. Needs `scripts/build-wasm.sh` first (the full `./check.sh` builds it before
//! this suite runs).
//!
//! The race is the drive's race (docs/API.md "The race and the clock"): the three baseline cars in
//! entry id order, then the reference design last on the grid with the instinct, five laps on the
//! first public track by id, contact on.

use std::fs;
use std::process::Command;

use serde_json::{Value, json};
use sim_core::{RaceArgs, TimeTrialArgs, api};
use sim_gates::{json_files, read_json, repo_path};

fn drive_track() -> Value {
    let first = json_files("tracks")
        .into_iter()
        .next()
        .expect("at least one public track");
    serde_json::from_str(&fs::read_to_string(&first).expect("read the track")).expect("track json")
}

fn field() -> Vec<Value> {
    let mut cars: Vec<Value> = ["reference", "optimizer-20", "optimizer-unlimited"]
        .iter()
        .map(|name| {
            let entry = read_json(format!("packages/baselines/entries/{name}.json"));
            json!({ "car_id": entry["id"], "name": entry["name"], "design": entry["design"] })
        })
        .collect();
    cars.sort_by(|a, b| {
        a["car_id"]
            .as_str()
            .unwrap_or("")
            .cmp(b["car_id"].as_str().unwrap_or(""))
    });
    cars
}

fn race(radio: Value) -> Value {
    let mut cars = field();
    cars.push(json!({
        "car_id": "team",
        "name": "Team car",
        "design": read_json("schemas/examples/design.reference.json"),
        "driver": { "kind": "instinct", "radio": radio },
    }));
    json!({
        "cars": cars,
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": drive_track(),
        "laps": 5,
        "seed": 7,
        "contact": true,
        "record_replay": true,
    })
}

fn practice(radio: Value) -> Value {
    json!({
        "design": read_json("schemas/examples/design.reference.json"),
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": drive_track(),
        "laps": 2,
        "seed": 1,
        "record_replay": true,
        "driver": { "kind": "instinct", "radio": radio },
    })
}

fn log() -> Value {
    json!([
        { "t_s": 12.0031, "command": "push" },
        { "t_s": 40, "command": "defend" },
        { "t_s": 95.5, "command": "save_tires" },
        { "t_s": 150.25, "command": "balanced" },
        { "t_s": 200.001, "command": "push" },
    ])
}

/// A response as JSON text reads it: the WASM export returns text, and a number written as `0`
/// parses as an integer where `to_value` would keep an f64 `0.0`, so both sides go through text.
fn as_text<T: serde::Serialize>(response: &T) -> Value {
    serde_json::from_str(&serde_json::to_string(response).expect("response serializes"))
        .expect("response parses")
}

/// The first place two JSON values differ, as a path with both sides, or None.
fn first_difference(a: &Value, b: &Value, path: &str) -> Option<String> {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            let mut keys: Vec<&String> = x.keys().chain(y.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter().find_map(|k| match (x.get(k), y.get(k)) {
                (Some(p), Some(q)) => first_difference(p, q, &format!("{path}.{k}")),
                _ => Some(format!("{path}.{k}: present on one side only")),
            })
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Some(format!("{path}: {} items against {}", x.len(), y.len()));
            }
            x.iter()
                .zip(y)
                .enumerate()
                .find_map(|(i, (p, q))| first_difference(p, q, &format!("{path}[{i}]")))
        }
        // Numbers by value, bit for bit: the two writers spell an integral f64 differently ("0.0"
        // natively, "0" from the WASM export), which says nothing about the simulation.
        (Value::Number(x), Value::Number(y)) => {
            let (p, q) = (x.as_f64(), y.as_f64());
            if p.map(f64::to_bits) == q.map(f64::to_bits) {
                None
            } else {
                Some(format!("{path}: native {a} against WASM {b}"))
            }
        }
        _ if a == b => None,
        _ => Some(format!("{path}: native {a} against WASM {b}")),
    }
}

fn native_race(request: &Value) -> Value {
    // RaceArgs: the request with its cars' driver blocks, as the WASM export parses it.
    let parsed: RaceArgs = serde_json::from_value(request.clone()).expect("race request parses");
    let response =
        api::run_race_args(&parsed).unwrap_or_else(|err| panic!("native run_race: {err:?}"));
    as_text(&response)
}

fn native_practice(request: &Value) -> Value {
    let parsed: TimeTrialArgs =
        serde_json::from_value(request.clone()).expect("time trial request parses");
    let response = api::run_time_trial_args(&parsed)
        .unwrap_or_else(|err| panic!("native run_time_trial: {err:?}"));
    as_text(&response)
}

/// Runs each `(export, request)` through the WASM package under Node and returns the values.
fn wasm(calls: &[(&str, &Value)]) -> Vec<Value> {
    let pkg = repo_path("crates/sim-wasm/pkg/sim_wasm.js");
    assert!(
        pkg.exists(),
        "{} is missing: run scripts/build-wasm.sh",
        pkg.display()
    );
    let dir = repo_path(".tmp/qa/gate10-native");
    fs::create_dir_all(&dir).expect("scratch directory");
    let input = dir.join("calls.json");
    let output = dir.join("values.json");
    let list: Vec<Value> = calls
        .iter()
        .map(|(f, r)| json!({ "fn": f, "request": r }))
        .collect();
    fs::write(&input, serde_json::to_string(&list).expect("calls")).expect("write calls");
    let script = dir.join("run.cjs");
    fs::write(
        &script,
        r#"const fs = require('fs');
const [pkg, input, output] = process.argv.slice(2);
const sim = require(pkg);
const out = JSON.parse(fs.readFileSync(input, 'utf8')).map(({ fn, request }) => {
  const envelope = JSON.parse(sim[fn](JSON.stringify(request)));
  if (!envelope.ok) throw new Error(fn + ': ' + JSON.stringify(envelope.error));
  return envelope.value;
});
fs.writeFileSync(output, JSON.stringify(out));
"#,
    )
    .expect("write script");
    let status = Command::new("node")
        .arg(&script)
        .arg(&pkg)
        .arg(&input)
        .arg(&output)
        .status()
        .expect("node runs");
    assert!(status.success(), "the WASM run failed: {status}");
    serde_json::from_str(&fs::read_to_string(&output).expect("read values")).expect("values")
}

#[test]
fn native_and_wasm_give_the_same_instinct_race_with_a_radio_log() {
    let with_log = race(log());
    let alone = race(json!([]));
    let solo = practice(json!([{ "t_s": 0, "command": "push" }]));
    let native = [
        native_race(&with_log),
        native_race(&alone),
        native_practice(&solo),
    ];
    let wasm = wasm(&[
        ("run_race", &with_log),
        ("run_race", &alone),
        ("run_time_trial", &solo),
    ]);
    for (i, name) in ["race with a radio log", "network alone", "practice"]
        .iter()
        .enumerate()
    {
        let (n, w) = (&native[i], &wasm[i]);
        // The controls first, so that a difference says where it is.
        assert!(
            n["replay"]["instinct"]["trace"].is_array(),
            "{name}: no instinct trace in the native replay"
        );
        // The controls first, then the whole response; a difference is named by its path.
        assert_eq!(
            first_difference(
                &n["replay"]["instinct"],
                &w["replay"]["instinct"],
                "instinct"
            ),
            None,
            "{name}: the instinct's controls differ between native and WASM"
        );
        assert_eq!(
            first_difference(n, w, "response"),
            None,
            "{name}: native and WASM responses differ"
        );
    }
    assert_eq!(
        native[0]["result"]["replay_hash"], wasm[0]["result"]["replay_hash"],
        "the race hash"
    );
    assert_ne!(
        native[0]["result"]["replay_hash"], native[1]["result"]["replay_hash"],
        "the radio log is an input of the race"
    );
}

#[test]
fn a_radio_log_re_simulates_natively_and_an_empty_log_is_the_network_alone() {
    let a = native_race(&race(log()));
    let b = native_race(&race(log()));
    assert_eq!(a, b, "the same race and log re-simulate to the same bytes");
    let empty = native_race(&race(json!([])));
    let balanced = native_race(&race(json!([{ "t_s": 0, "command": "balanced" }])));
    assert_eq!(
        empty["result"]["replay_hash"], balanced["result"]["replay_hash"],
        "an empty log and a log that only says balanced are one race"
    );
    assert_eq!(empty, balanced);
}
