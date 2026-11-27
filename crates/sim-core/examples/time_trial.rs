//! Native time trial for fast driver iteration (WASM is canonical; this is for development).
//!
//! ```text
//! cargo run --release -p sim-core --example time_trial -- <design.json> <track.json> <laps> [seed]
//! ```
//!
//! Uses `rules/paddock-gt-v1.json`. Prints lap and sector times, track-limits penalties, the
//! best and theoretical lap, incidents, and simulation speed.

use std::time::Instant;

use sim_core::{Design, Ruleset, TimeTrialRequest, Track, api};

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: time_trial <design.json> <track.json> <laps> [seed]");
        std::process::exit(2);
    }
    let design: Design = read(&args[1]);
    let track: Track = read(&args[2]);
    let ruleset: Ruleset = read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../rules/paddock-gt-v1.json"
    ));
    let laps: u32 = args[3].parse().expect("laps must be a whole number");
    let seed: u32 = args
        .get(4)
        .map_or(1, |s| s.parse().expect("seed must be a u32"));

    let request = TimeTrialRequest {
        design,
        ruleset,
        track,
        laps,
        seed,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let started = Instant::now();
    let response = match api::run_time_trial(&request) {
        Ok(response) => response,
        Err(err) => {
            eprintln!("{}: {}", err.code, err.message);
            std::process::exit(1);
        }
    };
    let wall = started.elapsed().as_secs_f64();
    let t = &response.telemetry;

    println!(
        "{} on {}: {:?}, {}/{} laps",
        request.car_name(),
        t.track_id,
        t.status,
        t.laps_completed,
        t.laps_requested
    );
    for lap in &t.laps {
        println!(
            "  lap {:>2}  {:>8.3} s  sectors {:>7.3} {:>7.3} {:>7.3}  top {:>6.1} min {:>6.1} km/h{}",
            lap.lap,
            lap.time_s,
            lap.sectors_s[0],
            lap.sectors_s[1],
            lap.sectors_s[2],
            lap.top_speed_kph,
            lap.min_speed_kph,
            lap.penalty_s
                .map(|p| format!("  +{p:.1} s track limits"))
                .unwrap_or_default()
        );
    }
    match t.best_lap_s {
        Some(best) => println!("best lap      {best:.3} s"),
        None => println!("best lap      none"),
    }
    match t.theoretical_lap_s {
        Some(theory) => println!("theoretical   {theory:.3} s"),
        None => println!("theoretical   unavailable (driver::theoretical_lap_s returned an error)"),
    }
    match t.penalty_s {
        Some(penalty) => println!(
            "total time    {:.3} s (including {penalty:.1} s of track-limits penalties)",
            t.total_time_s
        ),
        None => println!("total time    {:.3} s", t.total_time_s),
    }
    println!(
        "peaks         lateral {:.2} g, braking {:.2} g, accel {:.2} g, top speed {:.1} km/h",
        t.peak.lateral_g, t.peak.braking_g, t.peak.accel_g, t.top_speed_kph
    );
    println!("incidents     {}", t.incidents.len());
    for incident in t.incidents.iter().take(20) {
        println!(
            "  {:>8.3} s  lap {:>2}  s {:>8.1} m  {:?}  {}",
            incident.t_s,
            incident.lap,
            incident.s_m,
            incident.kind,
            incident.detail.as_deref().unwrap_or("")
        );
    }
    let simulated = if t.status == sim_core::RunStatus::Finished {
        t.total_time_s - t.penalty_s.unwrap_or(0.0)
    } else {
        sim_core::time_trial::SECONDS_PER_LAP_LIMIT * f64::from(t.laps_requested)
    };
    let steps = simulated * sim_core::STEP_HZ;
    println!(
        "speed         {:.0} steps/s, {:.0}x real time (native, one car, {:.3} s wall)",
        steps / wall,
        simulated / wall,
        wall
    );
}
