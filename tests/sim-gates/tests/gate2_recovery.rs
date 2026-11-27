//! Recovery (BUILD.md Phase 2, SIM_API.md "Off track": "the car can always rejoin"): the
//! standard driver is knocked off its line on each public track by overriding its controls
//! for one to two seconds, natively, through `time_trial::run_with_controller` (the WASM API
//! has no way to inject an upset). The driver is still called every step so its own state
//! advances; its output is discarded during the override. Every upset run must rejoin and
//! finish all its laps. Time lost and incidents are printed for the report.

mod common;

use serde_json::Value;
use sim_core::driver::Driver;
use sim_core::time_trial::{Controller, run_with_controller};
use sim_core::{Controls, Design, TimeTrialRequest, Track, api};
use sim_gates::{example_as, ruleset, tracks};

const LAPS: u32 = 3;

struct Upset {
    name: &'static str,
    controls: Controls,
    duration_s: f64,
}

const UPSETS: [Upset; 4] = [
    Upset {
        name: "left lock, full throttle",
        controls: Controls {
            throttle: 1.0,
            brake: 0.0,
            steer: -1.0,
        },
        duration_s: 1.5,
    },
    Upset {
        name: "right lock, full brake",
        controls: Controls {
            throttle: 0.0,
            brake: 1.0,
            steer: 1.0,
        },
        duration_s: 1.0,
    },
    Upset {
        name: "straight on, full throttle",
        controls: Controls {
            throttle: 1.0,
            brake: 0.0,
            steer: 0.0,
        },
        duration_s: 2.0,
    },
    Upset {
        name: "right lock, full throttle",
        controls: Controls {
            throttle: 1.0,
            brake: 0.0,
            steer: 1.0,
        },
        duration_s: 2.0,
    },
];

fn request(design: &Design, track: &Track) -> TimeTrialRequest {
    TimeTrialRequest {
        design: design.clone(),
        ruleset: ruleset("paddock-gt-v1"),
        track: track.clone(),
        laps: LAPS,
        seed: 1,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    }
}

fn upset_run(req: &TimeTrialRequest, at_s: f64, upset: &Upset) -> Value {
    let response = run_with_controller(req, &mut |spec, track, seed| -> Controller<'_> {
        let mut driver = Driver::new(spec, track, seed);
        let (from, to) = (at_s, at_s + upset.duration_s);
        let forced = upset.controls;
        Box::new(move |input| {
            let own = driver.control(input);
            if input.t_s >= from && input.t_s < to {
                forced
            } else {
                own
            }
        })
    })
    .expect("time trial runs");
    serde_json::to_value(&response.telemetry).expect("telemetry json")
}

fn count(t: &Value, kind: &str) -> usize {
    t["incidents"]
        .as_array()
        .expect("incidents")
        .iter()
        .filter(|i| i["type"] == kind)
        .count()
}

fn missed_gates(t: &Value) -> usize {
    t["incidents"]
        .as_array()
        .expect("incidents")
        .iter()
        .filter(|i| {
            i["type"] == "off_track" && i["detail"].as_str().is_some_and(|d| d.contains("gate"))
        })
        .count()
}

#[test]
fn the_standard_driver_rejoins_and_finishes_after_forced_upsets() {
    let design: Design = example_as("design.reference.json");
    let mut failures = Vec::new();
    let mut runs = 0;
    let mut went_around_a_gate = 0;
    let mut spun = 0;
    let mut beyond_limits = 0;
    println!(
        "\n{:<13} {:<27} {:>7} {:>8} {:>8} {:>6} {:>5} {:>5} {:>5} {:>6}",
        "track", "upset", "at s", "status", "lost s", "pen s", "off", "gate", "spin", "limits"
    );
    for track in tracks() {
        let req = request(&design, &track);
        let clean = api::run_time_trial(&req).expect("clean run");
        let clean = serde_json::to_value(&clean.telemetry).expect("json");
        assert_eq!(clean["status"], "finished");
        let lap1 = clean["laps"][0]["time_s"].as_f64().expect("lap 1");
        let lap2 = clean["laps"][1]["time_s"].as_f64().expect("lap 2");
        let clean_total = clean["total_time_s"].as_f64().expect("total");
        for k in 0..6 {
            // Six points spread through lap 2.
            let at = lap1 + lap2 * (0.05 + 0.16 * f64::from(k));
            for upset in &UPSETS {
                let t = upset_run(&req, at, upset);
                runs += 1;
                let finished = t["status"] == "finished" && t["laps_completed"] == LAPS;
                let lost = t["total_time_s"].as_f64().unwrap_or(f64::NAN) - clean_total;
                let gates = missed_gates(&t);
                went_around_a_gate += usize::from(gates > 0);
                spun += usize::from(count(&t, "spin") > 0);
                beyond_limits += usize::from(count(&t, "track_limits") > 0);
                println!(
                    "{:<13} {:<27} {:>7.1} {:>8} {:>8.2} {:>6} {:>5} {:>5} {:>5} {:>6}",
                    track.id,
                    upset.name,
                    at,
                    t["status"].as_str().unwrap_or("?"),
                    lost,
                    t["penalty_s"].as_f64().unwrap_or(0.0),
                    count(&t, "off_track"),
                    gates,
                    count(&t, "spin"),
                    count(&t, "track_limits")
                );
                if !finished {
                    failures.push(format!(
                        "{} {} at {at:.1} s: {} with {} laps",
                        track.id, upset.name, t["status"], t["laps_completed"]
                    ));
                }
            }
        }
    }
    println!(
        "{runs} upset runs: {} did not finish; {went_around_a_gate} went around a gate, {spun} \
         spun, {beyond_limits} went beyond track limits",
        failures.len()
    );
    // The set must exercise the hard cases, or it proves little.
    assert!(
        went_around_a_gate > 0,
        "no upset sent the car around a gate"
    );
    assert!(spun > 0, "no upset spun the car");
    assert!(
        failures.is_empty(),
        "the car did not recover:\n{}",
        failures.join("\n")
    );
}
