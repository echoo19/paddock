//! A slow car on pole and a faster one behind it, with the production driver: how much contact
//! costs the faster car against running as ghosts over the same seeds (native; WASM is
//! canonical).
//!
//! ```text
//! cargo run --release -p sim-core --example race_blocking -- [track.json] [laps] [seeds] [first_seed]
//! ```
//!
//! Defaults: Long Reach, 1 lap, seeds 0..10. Two pole cars are tried in turn: the minimal
//! design (the review's case) and a wide slow car (the minimal design at the widest track and
//! tires the ruleset allows). The reference design starts second each time. Per seed it prints
//! the reference car's classified time and position with contact and as ghosts, and the contact
//! incidents; then the mean loss.

use serde_json::{Value, json};
use sim_core::race::run_race;
use sim_core::{IncidentType, RaceCar, RaceRequest, RaceResult, Ruleset, RunStatus, Track};

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

fn entry(id: &str, design: &Value) -> RaceCar {
    RaceCar {
        car_id: id.into(),
        name: id.into(),
        design: serde_json::from_value(design.clone()).expect("design"),
        model: None,
        harness: None,
        penalty_s: None,
    }
}

/// The reference car's classified time, position, and status, and the race's contact count.
fn reference_result(r: &RaceResult) -> (f64, u32, RunStatus, usize) {
    let c = r
        .classification
        .iter()
        .find(|c| c.car_id == "reference")
        .expect("reference classified");
    let contacts = r
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::Contact)
        .count();
    (c.total_time_s, c.position, c.status, contacts)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let track_path = args
        .get(1)
        .cloned()
        .unwrap_or_else(|| format!("{root}/tracks/long-reach.json"));
    let laps: u32 = args.get(2).map_or(1, |s| s.parse().expect("laps"));
    let seeds: u32 = args.get(3).map_or(10, |s| s.parse().expect("seeds"));
    let first: u32 = args.get(4).map_or(0, |s| s.parse().expect("first seed"));
    let track: Track = read(&track_path);
    let ruleset: Ruleset = read(&format!("{root}/rules/paddock-gt-v1.json"));
    let reference: Value = read(&format!("{root}/schemas/examples/design.reference.json"));
    let minimal: Value = read(&format!("{root}/schemas/examples/design.minimal.json"));
    let mut wide = minimal.clone();
    wide["chassis"]["track_width_m"] = json!(ruleset.limits.track_width_m[1]);
    wide["tires"]["width"] = json!("wide");

    for (label, pole) in [("minimal", &minimal), ("wide slow", &wide)] {
        println!(
            "{label} car on pole, reference second, {} x {laps} laps",
            track.id
        );
        let (mut loss_sum, mut finished, mut contacts_sum) = (0.0, 0, 0);
        for seed in first..first + seeds {
            let request = |contact| RaceRequest {
                cars: vec![entry("pole", pole), entry("reference", &reference)],
                ruleset: ruleset.clone(),
                track: track.clone(),
                laps,
                seed,
                contact,
                record_replay: false,
            };
            let on = run_race(&request(true)).expect("race").result;
            let off = run_race(&request(false)).expect("race").result;
            let (t_on, p_on, s_on, contacts) = reference_result(&on);
            let (t_off, p_off, _, _) = reference_result(&off);
            contacts_sum += contacts;
            if s_on == RunStatus::Finished {
                finished += 1;
                loss_sum += t_on - t_off;
            }
            println!(
                "  seed {seed}: reference contact {t_on:.3} s P{p_on} ({s_on:?}), ghost {t_off:.3} s \
                 P{p_off}, loss {:+.3} s, {contacts} contacts",
                t_on - t_off
            );
        }
        println!(
            "  {label}: reference finished {finished}/{seeds} with contact, mean loss {:.3} s, {:.1} \
             contacts per race",
            if finished > 0 {
                loss_sum / f64::from(finished)
            } else {
                0.0
            },
            contacts_sum as f64 / f64::from(seeds)
        );
    }
}
