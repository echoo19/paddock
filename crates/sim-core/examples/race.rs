//! Native race for development (WASM is canonical; this is for iteration and profiling).
//!
//! ```text
//! cargo run --release -p sim-core --example race -- <track.json> <laps> <seed> [cars] [design.json ...]
//! ```
//!
//! Without designs, the grid is `cars` (default 8) variants of the reference design. Prints the
//! classification, incidents by kind, and simulation speed.

use std::time::Instant;

use serde_json::{Value, json};
use sim_core::{Design, RaceCar, RaceRequest, Ruleset, Track, api};

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

/// Variant `i` of the reference design: wings and gearing nudged so cars differ a little.
fn variant(reference: &Value, i: usize) -> Value {
    let mut d = reference.clone();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    d["cosmetic"]["name"] = json!(format!("Car {}", i + 1));
    d
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: race <track.json> <laps> <seed> [cars] [design.json ...]");
        std::process::exit(2);
    }
    let track: Track = read(&args[1]);
    let laps: u32 = args[2].parse().expect("laps");
    let seed: u32 = args[3].parse().expect("seed");
    let count: usize = args.get(4).map_or(8, |s| s.parse().expect("cars"));
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let ruleset: Ruleset = read(&format!("{root}/rules/formula-a-v1.json"));
    let reference: Value = read(&format!("{root}/schemas/examples/design.reference.json"));
    let designs: Vec<Value> = if args.len() > 5 {
        args[5..].iter().map(|p| read::<Value>(p)).collect()
    } else {
        (0..count).map(|i| variant(&reference, i)).collect()
    };
    let cars: Vec<RaceCar> = designs
        .iter()
        .enumerate()
        .map(|(i, d)| RaceCar {
            car_id: format!("car{}", i + 1),
            name: format!("Car {}", i + 1),
            design: serde_json::from_value::<Design>(d.clone()).expect("design"),
            model: None,
            harness: None,
            penalty_s: None,
        })
        .collect();
    let request = RaceRequest {
        cars,
        ruleset,
        track,
        laps,
        seed,
        contact: std::env::var("GHOST").is_err(),
        record_replay: std::env::var("REPLAY").is_ok() || std::env::var("LAUNCH").is_ok(),
    };
    let started = Instant::now();
    let response = match api::run_race(&request) {
        Ok(r) => r,
        Err(err) => {
            eprintln!("{}: {}", err.code, err.message);
            std::process::exit(1);
        }
    };
    let wall = started.elapsed().as_secs_f64();
    let result = &response.result;
    let race_time = result
        .classification
        .iter()
        .map(|c| c.total_time_s - c.penalty_s.unwrap_or(0.0))
        .fold(0.0, f64::max);
    for c in &result.classification {
        println!(
            "P{:<2} {:<6} grid {:<2} {:?} laps {:<2} total {:>9.3} pen {:>4} gap {:>8} best {:>7} top {:>6.1} inc {:<3} ovt {}",
            c.position,
            c.car_id,
            c.grid_position,
            c.status,
            c.laps_completed,
            c.total_time_s,
            c.penalty_s.map_or("-".into(), |p| format!("{p}")),
            c.gap_s.map_or("-".into(), |g| format!("{g:.3}")),
            c.best_lap_s.map_or("-".into(), |b| format!("{b:.3}")),
            c.top_speed_kph,
            c.incident_count,
            c.overtakes.unwrap_or(0),
        );
    }
    let mut kinds: Vec<(String, usize)> = Vec::new();
    for inc in &result.incidents {
        let k = format!("{:?}", inc.kind);
        match kinds.iter_mut().find(|e| e.0 == k) {
            Some(e) => e.1 += 1,
            None => kinds.push((k, 1)),
        }
    }
    println!("incidents: {kinds:?}");
    if std::env::var("CONTACTS").is_ok() {
        for inc in result.incidents.iter().filter(|i| {
            matches!(
                i.kind,
                sim_core::IncidentType::Contact
                    | sim_core::IncidentType::TrackLimits
                    | sim_core::IncidentType::Spin
            )
        }) {
            println!(
                "  {:>8.3} {:?} {} {} {}",
                inc.t_s,
                inc.kind,
                inc.car_id.as_deref().unwrap_or(""),
                inc.other_car_id.as_deref().unwrap_or(""),
                inc.detail.as_deref().unwrap_or("")
            );
        }
    }
    if let Some(replay) = response
        .replay
        .as_ref()
        .filter(|_| std::env::var("LAUNCH").is_ok())
    {
        // Launch: when each car first passes 5 m/s.
        let launch: Vec<String> = replay
            .frames
            .iter()
            .map(|f| {
                let k = f.chunks(12).position(|fr| fr[3] > 500).unwrap_or(9999);
                format!("{:.2}", k as f64 * replay.dt_s)
            })
            .collect();
        println!("launch (5 m/s) s: {}", launch.join(" "));
    }
    let n = result.classification.len() as f64;
    println!(
        "fastest {:?}\nrace {:.1} s simulated in {:.3} s wall: {:.0}x real time, {:.3} us per car-step\nresult {}\nreplay {}",
        result.fastest_lap,
        race_time,
        wall,
        race_time / wall,
        wall / (race_time * 240.0 * n) * 1e6,
        result.result_hash,
        result.replay_hash
    );
}
