//! The simulator's own measurement of the Phase 4 race gate items, natively (WASM is
//! canonical; speed is measured on WASM separately).
//!
//! ```text
//! cargo run --release -p sim-core --example race_gate -- <track.json> <laps> <seeds> [standard|standin] [first_seed]
//! ```
//!
//! The driver defaults to the production `standard` driver (what `run_race` uses); `standin` wraps
//! it in the simulator's crude stand-in for racecraft.
//!
//! The grid is 8 cars: 7 variants of the reference design and, last on the grid, a car whose
//! theoretical lap on this track is about 2% faster than the field's mean. Each seed is run
//! twice to check the result hash. Prints, per seed, the fast car's finishing position, and
//! a summary: races finished, cars retired, fast-car gains, hash mismatches.

use std::time::Instant;

use serde_json::{Value, json};
use sim_core::driver::Driver;
use sim_core::race::{RaceDriver, run_race_with, standin::StandIn};
use sim_core::{CarSpec, Design, RaceCar, RaceRequest, Ruleset, RunStatus, Track, TrackModel};

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

fn variant(reference: &Value, i: usize) -> Value {
    let mut d = reference.clone();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    d
}

fn theoretical(design: &Value, ruleset: &Ruleset, track: &TrackModel) -> Option<f64> {
    let design: Design = serde_json::from_value(design.clone()).ok()?;
    let spec = CarSpec::new(&design, ruleset).ok()?;
    sim_core::driver::theoretical_lap_s(&spec, track).ok()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: race_gate <track.json> <laps> <seeds> [standard|standin] [first_seed]");
        std::process::exit(2);
    }
    let track: Track = read(&args[1]);
    let laps: u32 = args[2].parse().expect("laps");
    let seeds: u32 = args[3].parse().expect("seeds");
    let standin = args.get(4).is_some_and(|m| m == "standin");
    let first: u32 = args.get(5).map_or(0, |s| s.parse().expect("first seed"));
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let ruleset: Ruleset = read(&format!("{root}/rules/formula-a-v1.json"));
    let reference: Value = read(&format!("{root}/schemas/examples/design.reference.json"));
    let model = TrackModel::new(&track).expect("track");

    let field_size: usize = std::env::var("FIELD")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(7);
    let field: Vec<Value> = (0..field_size).map(|i| variant(&reference, i)).collect();
    let laps_field: Vec<f64> = field
        .iter()
        .map(|d| theoretical(d, &ruleset, &model).expect("field design"))
        .collect();
    let mean = laps_field.iter().sum::<f64>() / laps_field.len() as f64;
    // The fast car: the candidate whose theoretical lap is closest to 2% under the field mean.
    let mut best: Option<(f64, Value)> = None;
    for engine in [3, 4] {
        for compound in ["medium", "soft"] {
            for wing in [30.0, 40.0, 50.0, 60.0, 70.0] {
                let mut d = reference.clone();
                d["powertrain"]["engine_tier"] = json!(engine);
                d["tires"]["compound"] = json!(compound);
                d["aero"]["front_wing_pct"] = json!(wing);
                d["aero"]["rear_wing_pct"] = json!(wing + 5.0);
                let Some(lap) = theoretical(&d, &ruleset, &model) else {
                    continue;
                };
                let err = (lap / mean - 0.98).abs();
                if best.as_ref().is_none_or(|(e, _)| err < *e) {
                    best = Some((err, d));
                }
            }
        }
    }
    let (_, fast) = best.expect("a valid fast car");
    let fast_lap = theoretical(&fast, &ruleset, &model).unwrap_or(0.0);
    println!(
        "field theoretical mean {mean:.3} s, fast car {fast_lap:.3} s ({:+.2}%)",
        (fast_lap / mean - 1.0) * 100.0
    );

    let mut cars: Vec<RaceCar> = field
        .iter()
        .enumerate()
        .map(|(i, d)| RaceCar {
            car_id: format!("car{}", i + 1),
            name: format!("Car {}", i + 1),
            design: serde_json::from_value(d.clone()).expect("design"),
            model: None,
            harness: None,
            penalty_s: None,
        })
        .collect();
    cars.push(RaceCar {
        car_id: "fast".into(),
        name: "Fast".into(),
        design: serde_json::from_value(fast).expect("design"),
        model: None,
        harness: None,
        penalty_s: None,
    });

    let (mut finished_races, mut retired, mut gained, mut mismatches) = (0, 0, 0, 0);
    let mut contacts = 0usize;
    let mut sim_s = 0.0;
    let wall = Instant::now();
    for seed in first..first + seeds {
        let request = RaceRequest {
            cars: cars.clone(),
            ruleset: ruleset.clone(),
            track: track.clone(),
            laps,
            seed,
            contact: true,
            record_replay: false,
        };
        let run = || {
            let mut make = |_: usize,
                            spec: &CarSpec,
                            track: &TrackModel,
                            seed: u32,
                            line: &sim_core::driver::RacingLine|
             -> Box<dyn RaceDriver> {
                let d = Driver::with_line(spec, track, line, seed);
                if standin {
                    Box::new(StandIn::new(d))
                } else {
                    Box::new(d)
                }
            };
            run_race_with(&request, &mut make).expect("race")
        };
        let a = run();
        let b = run();
        if a.result.result_hash != b.result.result_hash
            || a.result.replay_hash != b.result.replay_hash
        {
            mismatches += 1;
        }
        let r = &a.result;
        let dnf = r
            .classification
            .iter()
            .filter(|c| c.status == RunStatus::Dnf)
            .count();
        retired += dnf;
        if dnf == 0 {
            finished_races += 1;
        }
        contacts += r
            .incidents
            .iter()
            .filter(|i| i.kind == sim_core::IncidentType::Contact)
            .count();
        let pos = r
            .classification
            .iter()
            .find(|c| c.car_id == "fast")
            .map_or(0, |c| c.position);
        if (pos as usize) < field.len() + 1 {
            gained += 1;
        }
        sim_s += r
            .classification
            .iter()
            .map(|c| c.total_time_s - c.penalty_s.unwrap_or(0.0))
            .fold(0.0, f64::max);
        println!(
            "seed {seed}: fast car P{pos}, {dnf} dnf, winner {} {:.3}",
            r.classification.first().map_or("", |c| c.car_id.as_str()),
            r.classification.first().map_or(0.0, |c| c.total_time_s)
        );
    }
    let wall = wall.elapsed().as_secs_f64();
    println!(
        "{} drivers, {seeds} seeds x {laps} laps: {finished_races} races with every car finished, \
         {retired} cars retired, fast car gained places in {gained} ({:.1}%), {mismatches} hash \
         mismatches, {:.1} contacts per race; native {:.0}x real time (two runs per seed)",
        if standin { "stand-in" } else { "standard" },
        f64::from(gained) / f64::from(seeds) * 100.0,
        contacts as f64 / f64::from(seeds),
        2.0 * sim_s / wall
    );
}
