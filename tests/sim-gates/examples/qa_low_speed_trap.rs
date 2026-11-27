//! QA reproduction (not a test): the standard driver's steering alternates sign every
//! physics step at about 2 m/s, and the scrub from that period-2 limit cycle can match the
//! whole drive force of a low-thrust car, trapping it at walking pace from the standing start.
//!
//! ```text
//! cargo run --release -p sim-gates --example qa_low_speed_trap
//! ```
//!
//! Prints eight consecutive steps of the driver's output for design #298 of the gate 2
//! random set on Copper Quay, the same car's straight-line launch with constant inputs
//! (`run_scripted`, physics only), and a sweep of tall single-gear cars.

use serde_json::{Value, json};
use sim_core::driver::Driver;
use sim_core::time_trial::{Controller, run_with_controller};
use sim_core::{Design, ScriptedRequest, TimeTrialRequest, api};
use std::cell::RefCell;
use std::rc::Rc;

fn design(tier: u32, drivetrain: &str, final_drive: f64) -> Value {
    json!({"ruleset":"paddock-gt-v1",
        "chassis":{"wheelbase_m":3.2,"track_width_m":1.719,"weight_dist_front_pct":45.588,"roll_stiffness_front_pct":46.861},
        "powertrain":{"engine_tier":tier,"drivetrain":drivetrain,"gear_ratios":[0.5],"final_drive":final_drive},
        "aero":{"splitter_pct":0,"rear_wing_pct":78.119},
        "tires":{"compound":"soft","width":"wide"},
        "brakes":{"size_tier":1,"bias_front_pct":71.201}})
}

fn request(d: &Value, laps: u32) -> TimeTrialRequest {
    TimeTrialRequest {
        design: serde_json::from_value(d.clone()).expect("design"),
        ruleset: sim_gates::ruleset("paddock-gt-v1"),
        track: sim_gates::track("copper-quay"),
        laps,
        seed: 1,
        record_replay: false,
        car_id: "car".into(),
        name: None,
    }
}

fn main() {
    let d298 = design(2, "AWD", 2.0);
    let log = Rc::new(RefCell::new(Vec::new()));
    let sink = log.clone();
    let response = run_with_controller(&request(&d298, 1), &mut |spec,
                                                                 track,
                                                                 seed|
     -> Controller<'_> {
        let mut driver = Driver::new(spec, track, seed);
        let sink = sink.clone();
        Box::new(move |input| {
            let c = driver.control(input);
            sink.borrow_mut().push((
                input.t_s,
                input.car.speed_ms(),
                c.throttle,
                c.brake,
                c.steer,
                input.last.drive_force_n,
            ));
            c
        })
    })
    .expect("run");
    println!("design #298 on copper-quay, standard driver, from t = 10 s:");
    for (t, v, thr, brk, steer, drive) in log.borrow().iter().skip(2400).take(8) {
        println!(
            "  t {t:.4} s  speed {v:.3} m/s  throttle {thr:.2}  brake {brk:.2}  steer {steer:+.3}  drive {drive:.0} N"
        );
    }
    let t = &response.telemetry;
    println!(
        "  result: {:?}, {} laps, top speed {} km/h, theoretical lap {:?} s",
        t.status, t.laps_completed, t.top_speed_kph, t.theoretical_lap_s
    );

    let straight: sim_core::Track = serde_json::from_value(sim_gates::read_json(
        "tests/gates/phase1/track-long-straight.json",
    ))
    .expect("track");
    let scripted = ScriptedRequest {
        design: serde_json::from_value::<Design>(d298.clone()).expect("design"),
        ruleset: sim_gates::ruleset("paddock-gt-v1"),
        track: straight,
        seed: 1,
        duration_s: 20.0,
        initial_speed_ms: 0.0,
        inputs: vec![sim_core::ScriptedInput {
            t_s: 0.0,
            throttle: 1.0,
            brake: 0.0,
            steer: 0.0,
        }],
        record_replay: false,
    };
    let s = api::run_scripted(&scripted).expect("scripted");
    println!(
        "same car, full throttle and no steering for 20 s (physics only): {:.2} m/s",
        s.final_state.speed_ms
    );

    println!("\ntall single gear (0.5), copper-quay, 1 lap:");
    for tier in [1, 2] {
        for dt in ["FWD", "RWD", "AWD"] {
            for fd in [2.0, 2.5, 3.0] {
                let t = api::run_time_trial(&request(&design(tier, dt, fd), 1))
                    .expect("run")
                    .telemetry;
                println!(
                    "  T{tier} {dt} fd {fd}: {:?}, lap 1 {:?} s, theoretical {:?} s, top {:.1} km/h",
                    t.status,
                    t.laps.first().map(|l| l.time_s),
                    t.theoretical_lap_s,
                    t.top_speed_kph
                );
            }
        }
    }
}
