//! BUILD "Phase 11", item 1: "a network of any legal shape gives the same controls and the same race
//! hash natively and in WASM", and SIM_API.md "A network given as data": "a request with the
//! committed instinct written out as `gt3-instinct-2` gives the same result, replay and hash as one
//! without it", and a malformed network is `invalid_request`.
//!
//! The networks are weights files written here in the `gt3-instinct-2` format as SIM_API.md states
//! it (a format line, `inputs` and the groups in the schema's order, `hidden` and the widths, then
//! every parameter), with parameters drawn from a fixed seed by a generator written here, over shapes
//! that reach both ends of the table: one layer of 4 reading only the speed and the command, two
//! layers of 64 reading every group, and shapes in between over different groups. One is trained by
//! the repository's `gt3-train` on a small configuration, so that a network that has learnt to drive
//! is among them. Natively the network goes through the trainer's own reader and the seat runner
//! (`Net::parse_given`, `seat::run_race`, the path the WASM export takes); in WASM through
//! `run_race` and `run_time_trial` of the built package with `driver.network` in the request. The
//! whole responses must be equal: the result with its hashes and the replay with the instinct's
//! trace (its last hidden layer and its three outputs at every frame: the controls it gave).
//!
//! Needs `scripts/build-wasm.sh` first. The trainer is built into its own target directory under
//! `.tmp/` so that the nested cargo never waits on the lock of the `cargo test` that runs it.

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};
use sim_core::driver::instinct::{Net, seat};
use sim_core::{RaceArgs, TimeTrialArgs, api};
use sim_gates::{read_json, read_text, repo_path, repo_root};

const GROUPS: [(&str, usize); 6] = [
    ("car_dynamics", 18),
    ("line", 8),
    ("profile", 8),
    ("landmarks", 10),
    ("cars", 27),
    ("tires", 2),
];
/// The speed and the command (one-hot over four), always read.
const ALWAYS_IN: usize = 5;

/// A small deterministic generator (xorshift64*), so the parameters do not depend on any crate.
struct Draw(u64);
impl Draw {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        let x = self.0.wrapping_mul(0x2545_f491_4f6c_dd1d);
        (x >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// A `gt3-instinct-2` file of this shape with parameters drawn in [-scale, scale].
fn drawn_network(groups: &[&str], hidden: &[usize], seed: u64, scale: f64) -> String {
    let mut inputs = ALWAYS_IN;
    let mut names = Vec::new();
    for (g, w) in GROUPS {
        if groups.contains(&g) {
            inputs += w;
            names.push(g);
        }
    }
    let mut d = Draw(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let mut text = String::from("gt3-instinct-2\n");
    text += &format!("inputs {}\n", names.join(" ")).replace("inputs \n", "inputs\n");
    text += &format!(
        "hidden {}\n",
        hidden
            .iter()
            .map(|h| h.to_string())
            .collect::<Vec<_>>()
            .join(" ")
    );
    text += "# drawn by tests/sim-gates/tests/gate11_network_native.rs\n";
    let mut n = inputs;
    for &w in hidden.iter().chain(std::iter::once(&3)) {
        for _ in 0..(n * w + w) {
            text += &format!("{:?}\n", (d.next() * 2.0 - 1.0) * scale);
        }
        n = w;
    }
    text
}

fn entry(id: &str) -> Value {
    read_json(format!("packages/baselines/entries/{id}.json"))
}

fn public_track(id: &str) -> Value {
    read_json(format!("tracks/{id}.json"))
}

/// The lab's race (SPEC "The driver lab", Scoring): behind optimizer-20, reference and random on
/// the standard driver, the car last on the grid with the instinct.
fn race(track: &Value, design: &Value, network: Option<&str>, laps: u32, seed: u64) -> Value {
    let mut cars: Vec<Value> = ["optimizer-20", "reference", "random"]
        .iter()
        .map(|id| {
            let e = entry(id);
            json!({ "car_id": e["id"], "name": e["name"], "design": e["design"] })
        })
        .collect();
    let mut driver = json!({ "kind": "instinct", "radio": [] });
    if let Some(n) = network {
        driver["network"] = json!(n);
    }
    cars.push(
        json!({ "car_id": "lab-car", "name": "Lab car", "design": design, "driver": driver }),
    );
    json!({
        "cars": cars,
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": track,
        "laps": laps,
        "seed": seed,
        "contact": true,
        "record_replay": true,
    })
}

fn solo(track: &Value, design: &Value, network: Option<&str>, laps: u32, seed: u64) -> Value {
    let mut driver = json!({ "kind": "instinct", "radio": [] });
    if let Some(n) = network {
        driver["network"] = json!(n);
    }
    json!({
        "design": design,
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": track,
        "laps": laps,
        "seed": seed,
        "record_replay": true,
        "driver": driver,
    })
}

/// A response as JSON text reads it (the WASM export returns text).
fn as_text<T: serde::Serialize>(response: &T) -> Value {
    serde_json::from_str(&serde_json::to_string(response).expect("serializes")).expect("parses")
}

/// The network of a request taken out, as the WASM export does it, and the rest.
fn split(request: &Value, race: bool) -> (Value, Option<Arc<Net>>) {
    let mut r = request.clone();
    let driver = if race {
        r["cars"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find_map(|c| c.get_mut("driver"))
    } else {
        r.get_mut("driver")
    };
    let net = driver
        .and_then(|d| d.as_object_mut())
        .and_then(|d| d.remove("network"))
        .map(|t| Arc::new(Net::parse_given(t.as_str().unwrap()).expect("the network reads")));
    (r, net)
}

fn native(fn_name: &str, request: &Value) -> Value {
    match fn_name {
        "run_race" => {
            let (r, net) = split(request, true);
            let args: RaceArgs = serde_json::from_value(r).expect("race request parses");
            let out = match net {
                Some(n) => seat::run_race(&args, Some(n)),
                None => api::run_race_args(&args),
            };
            as_text(&out.unwrap_or_else(|e| panic!("native run_race: {e:?}")))
        }
        "run_time_trial" => {
            let (r, net) = split(request, false);
            let args: TimeTrialArgs = serde_json::from_value(r).expect("time trial parses");
            let out = match net {
                Some(n) => seat::run_time_trial(&args, Some(n)),
                None => api::run_time_trial_args(&args),
            };
            as_text(&out.unwrap_or_else(|e| panic!("native run_time_trial: {e:?}")))
        }
        other => panic!("no native {other}"),
    }
}

/// Each `(export, request)` through the built WASM package under Node: the envelopes.
fn wasm(calls: &[(&str, Value)]) -> Vec<Value> {
    let pkg = repo_path("crates/sim-wasm/pkg/sim_wasm.js");
    assert!(
        pkg.exists(),
        "{} is missing: run scripts/build-wasm.sh",
        pkg.display()
    );
    let dir = repo_path(".tmp/qa/gate11-native");
    fs::create_dir_all(&dir).expect("scratch directory");
    // Tests run on threads of one process: each batch gets files of its own.
    static BATCH: AtomicUsize = AtomicUsize::new(0);
    let tag = format!(
        "{}-{}",
        std::process::id(),
        BATCH.fetch_add(1, Ordering::SeqCst)
    );
    let input = dir.join(format!("calls-{tag}.json"));
    let output = dir.join(format!("values-{tag}.json"));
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
const out = JSON.parse(fs.readFileSync(input, 'utf8')).map(({ fn, request }) =>
  JSON.parse(sim[fn](JSON.stringify(request))));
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

fn wasm_values(calls: &[(&str, Value)]) -> Vec<Value> {
    wasm(calls)
        .into_iter()
        .zip(calls)
        .map(|(env, (f, _))| {
            assert_eq!(env["ok"], json!(true), "WASM {f}: {}", env["error"]);
            env["value"].clone()
        })
        .collect()
}

/// The first place two JSON values differ (numbers bit for bit), or None.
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
        (Value::Number(x), Value::Number(y)) => {
            if x.as_f64().map(f64::to_bits) == y.as_f64().map(f64::to_bits) {
                None
            } else {
                Some(format!("{path}: {a} against {b}"))
            }
        }
        _ if a == b => None,
        _ => Some(format!("{path}: {a} against {b}")),
    }
}

/// The trainer, built from the repository into a target directory of this test's own.
fn trainer() -> PathBuf {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
    let target = repo_path(".tmp/qa/gate11-train-target");
    let build = Command::new(cargo)
        .current_dir(repo_root())
        .env("CARGO_TARGET_DIR", &target)
        .args(["build", "--release", "-p", "sim-core", "--bin", "gt3-train"])
        .output()
        .expect("cargo runs");
    assert!(
        build.status.success(),
        "building gt3-train failed:\n{}",
        String::from_utf8_lossy(&build.stderr)
    );
    let exe = if cfg!(windows) {
        "gt3-train.exe"
    } else {
        "gt3-train"
    };
    target.join("release").join(exe)
}

/// A network gt3-train trains on a small configuration (8 training laps).
fn trained_network() -> String {
    let dir = repo_path(format!(
        ".tmp/qa/gate11-native-train-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("scratch");
    let config = json!({
        "seed": 4242,
        "hidden": [24, 12],
        "inputs": ["car_dynamics", "line", "profile", "landmarks", "tires"],
        "iterations": 2, "runs": 4, "laps": 1,
        "training_cars": { "reference": true, "baselines": false, "random_designs": 0 },
        "tracks": { "public": ["copper-quay"], "generated": 0 },
        "race_share": 0,
        "manners": { "push": 0, "balanced": 1, "save_tires": 0, "defend": 0 },
        "fit": { "epochs": 2, "final_epochs": 3, "lr_start": 0.003, "lr_end": 0.001, "batch": 64 }
    });
    let file = dir.join("config.json");
    fs::write(&file, config.to_string()).expect("write config");
    let out = dir.join("out");
    let run = Command::new(trainer())
        .args(["--config".as_ref(), file.as_os_str()])
        .args(["--out".as_ref(), out.as_os_str()])
        .args(["--repo".as_ref(), repo_root().as_os_str()])
        .args(["--threads", "2"])
        .output()
        .expect("gt3-train runs");
    assert!(
        run.status.success(),
        "gt3-train failed:\n{}\n{}",
        String::from_utf8_lossy(&run.stdout),
        String::from_utf8_lossy(&run.stderr)
    );
    fs::read_to_string(out.join("weights.txt")).expect("weights.txt")
}

/// The committed instinct (`gt3-instinct-1`) written out as `gt3-instinct-2`: every group, 64 and 32.
fn committed_as_v2() -> String {
    let text = read_text("crates/sim-core/src/driver/instinct/weights.txt");
    let mut lines = text.lines();
    assert_eq!(lines.next(), Some("gt3-instinct-1"));
    assert_eq!(lines.next().map(str::trim), Some("78 64 32 3"));
    let mut out = String::from("gt3-instinct-2\n");
    out += "inputs car_dynamics line profile landmarks cars tires\n";
    out += "hidden 64 32\n";
    for l in lines.filter(|l| !l.trim().is_empty() && !l.starts_with('#')) {
        out += l.trim();
        out += "\n";
    }
    out
}

fn last_width(network: &str) -> u64 {
    let hidden = network
        .lines()
        .find(|l| l.starts_with("hidden"))
        .expect("hidden line");
    hidden.split_whitespace().last().unwrap().parse().unwrap()
}

#[test]
fn networks_of_every_legal_shape_drive_the_same_natively_and_in_wasm() {
    let design = read_json("schemas/examples/design.reference.json");
    let copper = public_track("copper-quay");
    let ridge = public_track("hollow-ridge");
    let networks: Vec<(String, String)> = vec![
        (
            "one layer of 4, speed and command only".into(),
            drawn_network(&[], &[4], 1, 0.6),
        ),
        (
            "two layers of 64, every group".into(),
            drawn_network(
                &[
                    "car_dynamics",
                    "line",
                    "profile",
                    "landmarks",
                    "cars",
                    "tires",
                ],
                &[64, 64],
                2,
                0.15,
            ),
        ),
        (
            "two layers of 4 over cars".into(),
            drawn_network(&["cars"], &[4, 4], 3, 0.5),
        ),
        (
            "one layer of 37 over line, profile and tires".into(),
            drawn_network(&["line", "profile", "tires"], &[37], 4, 0.3),
        ),
        (
            "33 and 9 over car_dynamics and landmarks".into(),
            drawn_network(&["car_dynamics", "landmarks"], &[33, 9], 5, 0.25),
        ),
        ("trained by gt3-train, 24 and 12".into(), trained_network()),
    ];
    let mut calls: Vec<(String, &str, Value)> = Vec::new();
    for (name, net) in &networks {
        calls.push((
            format!("{name}: race"),
            "run_race",
            race(&copper, &design, Some(net), 2, 17),
        ));
        calls.push((
            format!("{name}: solo"),
            "run_time_trial",
            solo(&ridge, &design, Some(net), 1, 5),
        ));
    }
    let wasm_out = wasm_values(
        &calls
            .iter()
            .map(|(_, f, r)| (*f, r.clone()))
            .collect::<Vec<_>>(),
    );
    let mut hashes = Vec::new();
    for ((name, f, request), w) in calls.iter().zip(&wasm_out) {
        let n = native(f, request);
        let net = if *f == "run_race" {
            request["cars"][3]["driver"]["network"].as_str().unwrap()
        } else {
            request["driver"]["network"].as_str().unwrap()
        };
        let instinct = &n["replay"]["instinct"];
        assert!(
            instinct["trace"].is_array(),
            "{name}: no instinct trace natively"
        );
        assert!(
            !instinct["trace"].as_array().unwrap().is_empty(),
            "{name}: an empty trace"
        );
        assert_eq!(
            instinct["layer_size"].as_u64(),
            Some(last_width(net)),
            "{name}: the trace's layer is the network's last hidden layer"
        );
        // The controls first, so that a difference says where it is; then the whole response.
        assert_eq!(
            first_difference(instinct, &w["replay"]["instinct"], "instinct"),
            None,
            "{name}: the controls differ between native and WASM"
        );
        assert_eq!(
            first_difference(&n, w, "response"),
            None,
            "{name}: native and WASM differ"
        );
        let hash = if *f == "run_race" {
            &n["result"]["replay_hash"]
        } else {
            &n["telemetry"]["replay_hash"]
        };
        assert!(hash.is_string(), "{name}: no replay hash in {f}");
        hashes.push(hash.clone());
    }
    // Different networks drive different races: the network is an input of the run.
    let mut distinct = hashes.clone();
    distinct.sort_by_key(|h| h.to_string());
    distinct.dedup();
    assert_eq!(
        distinct.len(),
        hashes.len(),
        "two networks gave the same run"
    );
}

#[test]
fn the_committed_instinct_given_as_data_is_the_run_without_a_network() {
    let design = read_json("schemas/examples/design.reference.json");
    let track = public_track("copper-quay");
    let given = committed_as_v2();
    let pairs = [
        (
            "race",
            "run_race",
            race(&track, &design, None, 3, 9),
            race(&track, &design, Some(&given), 3, 9),
        ),
        (
            "solo",
            "run_time_trial",
            solo(&track, &design, None, 2, 3),
            solo(&track, &design, Some(&given), 2, 3),
        ),
    ];
    let mut calls = Vec::new();
    for (_, f, without, with) in &pairs {
        calls.push((*f, without.clone()));
        calls.push((*f, with.clone()));
    }
    let w = wasm_values(&calls);
    for (i, (name, f, without, with)) in pairs.iter().enumerate() {
        let a = native(f, without);
        let b = native(f, with);
        assert_eq!(first_difference(&a, &b, name), None, "{name}: natively");
        assert_eq!(
            first_difference(&w[2 * i], &w[2 * i + 1], name),
            None,
            "{name}: in WASM"
        );
        assert_eq!(
            first_difference(&a, &w[2 * i], name),
            None,
            "{name}: native and WASM"
        );
    }
}

#[test]
fn a_malformed_or_over_limit_network_is_an_invalid_request() {
    let design = read_json("schemas/examples/design.reference.json");
    let track = public_track("copper-quay");
    let good = drawn_network(&["line"], &[8], 9, 0.3);
    let short: String = {
        let mut l: Vec<&str> = good.lines().collect();
        l.pop();
        l.join("\n") + "\n"
    };
    let bad = [
        ("one parameter short", short),
        ("a layer of 65", drawn_network(&["line"], &[65], 9, 0.3)),
        ("a layer of 3", drawn_network(&["line"], &[3], 9, 0.3)),
        ("three layers", drawn_network(&["line"], &[8, 8, 8], 9, 0.3)),
        (
            "an unknown group",
            good.replace("inputs line", "inputs radio"),
        ),
        (
            "an unknown format",
            good.replace("gt3-instinct-2", "gt3-instinct-9"),
        ),
        (
            "a parameter that is not a number",
            good.replacen("\n0", "\nzero", 1)
                .replacen("\n-0", "\nzero", 1),
        ),
    ];
    let calls: Vec<(&str, Value)> = bad
        .iter()
        .map(|(_, n)| ("run_race", race(&track, &design, Some(n), 1, 1)))
        .collect();
    let envs = wasm(&calls);
    for ((name, _), env) in bad.iter().zip(&envs) {
        assert_eq!(env["ok"], json!(false), "{name}: accepted");
        assert_eq!(
            env["error"]["code"],
            json!("invalid_request"),
            "{name}: {}",
            env["error"]
        );
    }
}
