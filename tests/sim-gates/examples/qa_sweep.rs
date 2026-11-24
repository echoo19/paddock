//! QA exploratory sweep (not part of `./check.sh`; the gate runs on WASM in
//! tests/gates/phase2). Native is used here only for volume. Run:
//!
//! ```text
//! cargo run --release -p sim-gates --example qa_sweep -- [designs] [generated_tracks] [seed]
//! ```
//!
//! Defaults: 3000 random valid designs x 3 public tracks x 3 laps, and the reference car on
//! 300 generated tracks (seeds drawn from the sweep seed) x 3 laps, plus 300 random designs
//! on 3 generated tracks each. Prints finish rates, failures with their parameters, penalty
//! and off-track counts, and the distribution of best lap against the theoretical lap.

#[path = "../tests/common/mod.rs"]
mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::Value;
use sim_core::{Design, TimeTrialRequest, Track, api};

struct Outcome {
    label: String,
    track: String,
    finished: bool,
    status: String,
    laps: u32,
    pct: f64,
    penalty: f64,
    off_track: usize,
    spins: usize,
    missed_gates: usize,
}

fn run(design: &Value, track: &Track, label: &str) -> Outcome {
    let request = TimeTrialRequest {
        design: serde_json::from_value::<Design>(design.clone()).expect("design"),
        ruleset: sim_gates::ruleset("formula-a-v1"),
        track: track.clone(),
        laps: 3,
        seed: 1,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let t =
        serde_json::to_value(api::run_time_trial(&request).expect("run").telemetry).expect("json");
    let count = |kind: &str| {
        t["incidents"]
            .as_array()
            .map_or(0, |a| a.iter().filter(|i| i["type"] == kind).count())
    };
    let missed = t["incidents"].as_array().map_or(0, |a| {
        a.iter()
            .filter(|i| {
                i["type"] == "off_track" && i["detail"].as_str().is_some_and(|d| d.contains("gate"))
            })
            .count()
    });
    let best = t["best_lap_s"].as_f64();
    let theo = t["theoretical_lap_s"].as_f64();
    Outcome {
        label: label.to_owned(),
        track: track.id.clone(),
        finished: t["status"] == "finished" && t["laps_completed"] == 3,
        status: t["status"].as_str().unwrap_or("?").to_owned(),
        laps: t["laps_completed"].as_u64().unwrap_or(0) as u32,
        pct: match (best, theo) {
            (Some(b), Some(th)) => 100.0 * (b - th) / th,
            _ => f64::NAN,
        },
        penalty: t["penalty_s"].as_f64().unwrap_or(0.0),
        off_track: count("off_track"),
        spins: count("spin"),
        missed_gates: missed,
    }
}

fn parallel(jobs: Vec<(Value, Track, String)>) -> Vec<Outcome> {
    let jobs = Arc::new(jobs);
    let next = Arc::new(AtomicUsize::new(0));
    let out = Arc::new(Mutex::new(Vec::new()));
    let workers = thread::available_parallelism().map_or(4, |n| n.get());
    let handles: Vec<_> = (0..workers)
        .map(|_| {
            let (jobs, next, out) = (jobs.clone(), next.clone(), out.clone());
            thread::spawn(move || {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some((design, track, label)) = jobs.get(i) else {
                        break;
                    };
                    let o = run(design, track, label);
                    out.lock().expect("lock").push((i, o));
                }
            })
        })
        .collect();
    for h in handles {
        h.join().expect("worker");
    }
    let mut v = Arc::try_unwrap(out)
        .ok()
        .expect("unique")
        .into_inner()
        .expect("lock");
    v.sort_by_key(|(i, _)| *i);
    v.into_iter().map(|(_, o)| o).collect()
}

fn quantile(xs: &[f64], q: f64) -> f64 {
    let mut s: Vec<f64> = xs.iter().copied().filter(|x| x.is_finite()).collect();
    if s.is_empty() {
        return f64::NAN;
    }
    s.sort_by(f64::total_cmp);
    s[((s.len() - 1) as f64 * q).round() as usize]
}

fn summarize(title: &str, outcomes: &[Outcome]) {
    let mut tracks: Vec<String> = outcomes.iter().map(|o| o.track.clone()).collect();
    tracks.sort();
    tracks.dedup();
    println!("\n== {title}");
    let group = |os: Vec<&Outcome>, name: &str| {
        let n = os.len();
        let fin = os.iter().filter(|o| o.finished).count();
        let pcts: Vec<f64> = os.iter().filter(|o| o.finished).map(|o| o.pct).collect();
        println!(
            "{name:<16} {fin}/{n} finished ({:.2}%); penalised {}, off_track {}, spun {}, missed gate {}; \
             best vs theoretical: median {:.2}%, p99 {:.2}%, max {:.2}%",
            100.0 * fin as f64 / n.max(1) as f64,
            os.iter().filter(|o| o.penalty > 0.0).count(),
            os.iter().filter(|o| o.off_track > 0).count(),
            os.iter().filter(|o| o.spins > 0).count(),
            os.iter().filter(|o| o.missed_gates > 0).count(),
            quantile(&pcts, 0.5),
            quantile(&pcts, 0.99),
            quantile(&pcts, 1.0)
        );
    };
    if tracks.len() <= 5 {
        for t in &tracks {
            group(outcomes.iter().filter(|o| &o.track == t).collect(), t);
        }
    }
    group(outcomes.iter().collect(), "all");
    let mut worst: Vec<&Outcome> = outcomes
        .iter()
        .filter(|o| o.finished && o.pct.is_finite())
        .collect();
    worst.sort_by(|a, b| b.pct.total_cmp(&a.pct));
    for o in worst.iter().take(5) {
        println!(
            "  WORST {:.2}% {} on {} (penalty {} s, off_track {}, spins {}, missed gates {})",
            o.pct, o.label, o.track, o.penalty, o.off_track, o.spins, o.missed_gates
        );
    }
    for o in outcomes
        .iter()
        .filter(|o| o.penalty > 0.0 || o.missed_gates > 0)
    {
        println!(
            "  INCIDENT {} on {}: penalty {} s, off_track {}, missed gates {}",
            o.label, o.track, o.penalty, o.off_track, o.missed_gates
        );
    }
    for o in outcomes.iter().filter(|o| !o.finished).take(40) {
        println!(
            "  FAIL {} on {}: {} with {} laps",
            o.label, o.track, o.status, o.laps
        );
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let designs: usize = args.get(1).map_or(3000, |s| s.parse().expect("designs"));
    let generated: u32 = args.get(2).map_or(300, |s| s.parse().expect("tracks"));
    let seed: u64 = args
        .get(3)
        .map_or(0x5EED_2026, |s| s.parse().expect("seed"));
    let rules = common::rules_json();
    let mut rng = common::Rng::new(seed);
    let mut pool = Vec::new();
    while pool.len() < designs {
        let d = common::random_design(&mut rng, &rules);
        if common::validate(&d)["valid"] == true {
            pool.push(d);
        }
    }
    let describe = |d: &Value| {
        format!(
            "T{} {} {}g [{}] fd {:.2} wb {:.2} wd {:.1} wings {:.0}/{:.0} {} {}",
            d["powertrain"]["engine_tier"],
            d["powertrain"]["drivetrain"].as_str().unwrap_or("?"),
            d["powertrain"]["gear_ratios"]
                .as_array()
                .map_or(0, Vec::len),
            d["powertrain"]["gear_ratios"]
                .as_array()
                .map(|a| a
                    .iter()
                    .map(|r| format!("{:.2}", r.as_f64().unwrap_or(0.0)))
                    .collect::<Vec<_>>()
                    .join(" "))
                .unwrap_or_default(),
            d["powertrain"]["final_drive"].as_f64().unwrap_or(0.0),
            d["chassis"]["wheelbase_m"].as_f64().unwrap_or(0.0),
            d["chassis"]["weight_dist_front_pct"]
                .as_f64()
                .unwrap_or(0.0),
            d["aero"]["front_wing_pct"].as_f64().unwrap_or(0.0),
            d["aero"]["rear_wing_pct"].as_f64().unwrap_or(0.0),
            d["tires"]["compound"].as_str().unwrap_or("?"),
            d["tires"]["width"].as_str().unwrap_or("?"),
        )
    };
    let public = sim_gates::tracks();
    let jobs: Vec<(Value, Track, String)> = pool
        .iter()
        .enumerate()
        .flat_map(|(i, d)| {
            public
                .iter()
                .map(move |t| (d.clone(), t.clone(), format!("#{i}")))
        })
        .map(|(d, t, l)| {
            let label = format!("{l} {}", describe(&d));
            (d, t, label)
        })
        .collect();
    summarize(
        &format!("{designs} random valid designs x public tracks"),
        &parallel(jobs),
    );

    let reference = sim_gates::example("design.reference.json");
    let seeds: Vec<u32> = (0..generated)
        .map(|_| (rng.next_u64() >> 32) as u32)
        .collect();
    let tracks: Vec<Track> = seeds
        .iter()
        .map(|&s| api::generate_track(s).expect("generate"))
        .collect();
    let jobs = tracks
        .iter()
        .map(|t| {
            (
                reference.clone(),
                t.clone(),
                format!("reference on {}", t.id),
            )
        })
        .collect();
    summarize(
        &format!("reference car x {generated} generated tracks"),
        &parallel(jobs),
    );

    let jobs = pool
        .iter()
        .take(300)
        .enumerate()
        .flat_map(|(i, d)| {
            tracks
                .iter()
                .skip(i % tracks.len().max(1))
                .take(3)
                .map(move |t| (d.clone(), t.clone(), format!("#{i}")))
        })
        .map(|(d, t, l)| {
            let label = format!("{l} {}", describe(&d));
            (d, t, label)
        })
        .collect();
    summarize(
        "300 random designs x 3 generated tracks each",
        &parallel(jobs),
    );
}
