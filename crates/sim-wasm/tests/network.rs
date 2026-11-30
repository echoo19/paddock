//! Native tests of a network given as data (SIM_API.md "A network given as data", Phase 11):
//! `InstinctDriver.network` in `run_race` and `TimeTrialRequest.driver.network` in
//! `run_time_trial`.
//!
//! - The committed instinct written as `gt3-instinct-2` gives the same envelope, byte for byte,
//!   as no `network` (so the same result, replay and hashes).
//! - A network of another shape (`tests/fixtures/small-net.txt`: five input groups, one hidden
//!   layer of 20 units, trained by `gt3-train` from `tests/fixtures/small-net.config.json`)
//!   drives the race and the practice whose controls and hashes are pinned here and in
//!   `smoke.mjs`, so native and WASM agree.
//! - A malformed or over-limit network is `invalid_request` naming the problem.

use serde_json::{Value, json};
use sim_core::driver::instinct::Net;
use sim_gates::{example, read_json, read_text};
use sim_wasm::{run_race_json, run_time_trial_json};

fn ok_value(envelope: &str) -> Value {
    let value: Value = serde_json::from_str(envelope).unwrap();
    assert_eq!(
        value["ok"],
        json!(true),
        "{}",
        &envelope[..envelope.len().min(400)]
    );
    value["value"].clone()
}

fn error_of(envelope: &str) -> (String, String) {
    let value: Value = serde_json::from_str(envelope).unwrap();
    assert_eq!(
        value["ok"],
        json!(false),
        "{}",
        &envelope[..envelope.len().min(400)]
    );
    (
        value["error"]["code"].as_str().unwrap().to_owned(),
        value["error"]["message"].as_str().unwrap().to_owned(),
    )
}

fn small_net() -> String {
    read_text("crates/sim-wasm/tests/fixtures/small-net.txt")
}

/// The committed instinct as `gt3-instinct-2`.
fn committed_v2() -> String {
    Net::compiled()
        .unwrap()
        .to_text(&["the committed instinct".to_string()])
}

/// The Phase 10 gate race of `smoke.mjs` (the instinct last, with a radio log), with
/// `network` in the instinct's driver block when given.
fn race(network: Option<&str>) -> Value {
    let mut driver = json!({
        "kind": "instinct",
        "radio": [
            { "t_s": 6.0, "command": "push" },
            { "t_s": 35.0, "command": "defend" },
            { "t_s": 60.0, "command": "save_tires" },
            { "t_s": 90.0, "command": "balanced" }
        ]
    });
    if let Some(n) = network {
        driver["network"] = json!(n);
    }
    json!({
        "cars": [
            { "car_id": "minimal", "name": "Minimal", "design": example("design.minimal.json") },
            { "car_id": "reference", "name": "Reference", "design": example("design.reference.json") },
            { "car_id": "instinct", "name": "Instinct", "design": example("design.reference.json"), "driver": driver }
        ],
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": read_json("tracks/long-reach.json"),
        "laps": 2,
        "seed": 11
    })
}

/// The practice of `smoke.mjs`: two laps, push at 5 s and save_tires at 30 s.
fn practice(network: Option<&str>) -> Value {
    let mut driver = json!({
        "kind": "instinct",
        "radio": [{ "t_s": 5.0, "command": "push" }, { "t_s": 30.0, "command": "save_tires" }]
    });
    if let Some(n) = network {
        driver["network"] = json!(n);
    }
    json!({
        "design": example("design.reference.json"),
        "ruleset": read_json("rules/gt3-v1.json"),
        "track": example("track.example.json"),
        "laps": 2,
        "seed": 3,
        "driver": driver
    })
}

/// The instinct car's controls in a replay: per frame its steer, throttle and brake channels,
/// then per trace sample the network's three outputs (as in `envelope.rs`).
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

fn sha(controls: &[i64]) -> String {
    sim_core::hash::sha256_hex(serde_json::to_string(controls).unwrap().as_bytes())
}

#[test]
fn the_committed_network_as_data_gives_the_same_bytes_as_no_network() {
    let text = committed_v2();
    assert!(text.starts_with(
        "gt3-instinct-2\ninputs car_dynamics line profile landmarks cars tires\nhidden 64 32\n"
    ));
    let without = run_race_json(&race(None).to_string());
    let with = run_race_json(&race(Some(&text)).to_string());
    assert_eq!(with, without, "a race");
    // The pinned Phase 10 race is still that race.
    let out = ok_value(&with);
    assert_eq!(
        out["result"]["replay_hash"],
        json!("1febc8e6acfa96700bd3a2c327247ab7852de690031c865be3aebd5ac3c2e2e6")
    );
    let without = run_time_trial_json(&practice(None).to_string());
    let with = run_time_trial_json(&practice(Some(&text)).to_string());
    assert_eq!(with, without, "a practice");
    // The stopped race too.
    let mut stop = race(Some(&text));
    stop["stop_at_s"] = json!(30.0);
    let mut stop_without = race(None);
    stop_without["stop_at_s"] = json!(30.0);
    assert_eq!(
        run_race_json(&stop.to_string()),
        run_race_json(&stop_without.to_string())
    );
}

#[test]
fn a_network_of_another_shape_drives_the_pinned_race_and_practice() {
    let net = small_net();
    let parsed = Net::parse_given(&net).unwrap();
    assert_eq!(parsed.shape().hidden(), &[20]);
    assert_eq!(parsed.len(), 1103);

    let a = run_race_json(&race(Some(&net)).to_string());
    assert_eq!(
        a,
        run_race_json(&race(Some(&net)).to_string()),
        "repeatable"
    );
    let out = ok_value(&a);
    let replay = &out["replay"];
    assert_eq!(replay["instinct"]["car"], json!(2));
    assert_eq!(replay["instinct"]["layer_size"], json!(20));
    let frames = replay["frame_count"].as_u64().unwrap() as usize;
    assert_eq!(
        replay["instinct"]["trace"].as_array().unwrap().len(),
        frames * 23
    );
    let controls = instinct_controls(replay);
    assert!(controls.iter().any(|v| *v != 0));
    // Another network drives another race.
    assert_ne!(
        out["result"]["replay_hash"],
        ok_value(&run_race_json(&race(None).to_string()))["result"]["replay_hash"]
    );
    let race_pins = (
        sha(&controls),
        out["result"]["replay_hash"].as_str().unwrap().to_owned(),
        out["result"]["result_hash"].as_str().unwrap().to_owned(),
    );
    eprintln!("race pins {race_pins:?}");

    let envelope = run_time_trial_json(&practice(Some(&net)).to_string());
    let p = ok_value(&envelope);
    let block = &p["replay"]["instinct"];
    assert_eq!(block["layer_size"], json!(20));
    assert_ne!(
        p["telemetry"]["replay_hash"],
        ok_value(&run_time_trial_json(&practice(None).to_string()))["telemetry"]["replay_hash"]
    );
    let practice_pins = (
        p["telemetry"]["replay_hash"].as_str().unwrap().to_owned(),
        sim_core::hash::sha256_hex(envelope.as_bytes()),
    );
    eprintln!("practice pins {practice_pins:?}");
    assert_eq!(
        race_pins,
        (
            PINNED_RACE_CONTROLS.to_owned(),
            PINNED_RACE_REPLAY.to_owned(),
            PINNED_RACE_RESULT.to_owned()
        )
    );
    assert_eq!(
        practice_pins,
        (
            PINNED_PRACTICE_HASH.to_owned(),
            PINNED_PRACTICE_ENVELOPE.to_owned()
        )
    );
}

// Pinned in `smoke.mjs` as well: native and WASM must agree. They change whenever the physics,
// the driver's plan, the features or the network evaluation do.
const PINNED_RACE_CONTROLS: &str =
    "dc21cc10d58ffd2e65eee10b7a3d6ee34fb28d5659fe203f05617ba66e8d8608";
const PINNED_RACE_REPLAY: &str = "b733c35dd523e10ec3975a7a00861ceea15386ec0622504c7caeefecc1cc42a4";
const PINNED_RACE_RESULT: &str = "88cce8265858543bf0fb80140593b2663387bf322a7471043bd083aa8c4640f6";
const PINNED_PRACTICE_HASH: &str =
    "65c73188be7092e33c7dcf59e3369e9762462283df6a079a6d35676adbcca4ec";
const PINNED_PRACTICE_ENVELOPE: &str =
    "079967074796a2c808c01c5ca798258eabe98c244205ab4fad0b831002b8b604";

#[test]
fn a_malformed_or_over_limit_network_is_an_invalid_request_naming_the_problem() {
    let net = small_net();
    let cases: Vec<(String, &str)> = vec![
        (
            net.replacen("gt3-instinct-2", "gt3-instinct-9", 1),
            "format gt3-instinct-2",
        ),
        (
            Net::compiled().unwrap().to_text_v1(&[]).unwrap(),
            "format gt3-instinct-2",
        ),
        (
            net.replacen("inputs car_dynamics", "inputs wings", 1),
            "unknown input group \"wings\"",
        ),
        (
            net.replacen("inputs car_dynamics line", "inputs line car_dynamics", 1),
            "named once each, in the order",
        ),
        (net.replacen("hidden 20", "hidden 65", 1), "65 units"),
        (net.replacen("hidden 20", "hidden 3", 1), "3 units"),
        (
            net.replacen("hidden 20", "hidden 20 20 20", 1),
            "one or two hidden layers",
        ),
        (
            net.replacen("hidden 20", "hidden", 1),
            "one or two hidden layers",
        ),
        (
            net.replacen("hidden 20", "hidden 21", 1),
            "too few parameters",
        ),
        (
            net.replacen("hidden 20", "hidden 19", 1),
            "too many parameters",
        ),
        (format!("{net}0.5\n"), "too many parameters"),
        (
            net.lines()
                .map(|l| {
                    if l == net.lines().last().unwrap() {
                        "NaN"
                    } else {
                        l
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
            "not finite",
        ),
        (net.replacen("\n0", "\nzero", 1), "is not a number"),
        (String::new(), "format gt3-instinct-2"),
    ];
    for (text, expect) in cases {
        let (code, message) = error_of(&run_race_json(&race(Some(&text)).to_string()));
        assert_eq!(code, "invalid_request", "{message}");
        assert!(
            message.contains("cars[2].driver.network") && message.contains(expect),
            "expected \"{expect}\" in: {message}"
        );
        let (code, message) = error_of(&run_time_trial_json(&practice(Some(&text)).to_string()));
        assert_eq!(code, "invalid_request", "{message}");
        assert!(
            message.contains("driver.network") && message.contains(expect),
            "expected \"{expect}\" in: {message}"
        );
    }
    // Not a string.
    let mut r = race(None);
    r["cars"][2]["driver"]["network"] = json!(42);
    let (code, message) = error_of(&run_race_json(&r.to_string()));
    assert_eq!(code, "invalid_request");
    assert!(
        message.contains("cars[2].driver.network") && message.contains("string"),
        "{message}"
    );
    // Two networks.
    let mut r = race(Some(&net));
    r["cars"][0]["driver"] = json!({ "kind": "instinct", "radio": [], "network": net });
    let (code, message) = error_of(&run_race_json(&r.to_string()));
    assert_eq!(code, "invalid_request");
    assert!(message.contains("at most one network"), "{message}");
}
