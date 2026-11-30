//! Trains the instinct network and writes its weights (SPEC "The driver").
//!
//! ```text
//! cargo run --release -p sim-core --example train_instinct              # train, write weights.txt
//! cargo run --release -p sim-core --example train_instinct -- --check   # train, compare with weights.txt
//! cargo run --release -p sim-core --example train_instinct -- --eval [weights]  # the gate's figures
//! cargo run --release -p sim-core --example train_instinct -- --teacher # the standard driver's manners
//! ```
//!
//! Training reads its settings from `schemas/examples/lab-train-config.committed.json` through
//! the same configuration path as `gt3-train` (and checks they are `train::Config::standard()`).
//! `--threads N` sets the worker threads for the training runs (default 4); the weights do not
//! depend on it. `--seed N` trains from another seed (for experiments). `--out PATH` writes
//! somewhere else than the committed file. `--check` exits with status 1 if the retrained
//! weights differ from the committed file by a single byte.

use std::sync::Arc;
use std::time::Instant;

use sim_core::driver::Command;
use sim_core::driver::instinct::{Net, PARAMETERS, config, eval, fixtures, train};

const WEIGHTS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/src/driver/instinct/weights.txt"
);
const COMMITTED_CONFIG: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../schemas/examples/lab-train-config.committed.json"
);

fn arg_after(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let threads = arg_after(&args, "--threads")
        .and_then(|t| t.parse().ok())
        .unwrap_or(4);
    if args.iter().any(|a| a == "--teacher") {
        teacher();
        return;
    }
    if let Some(spec) = arg_after(&args, "--trace") {
        // --trace <track index>:<design name>:<t0>:<t1> [--weights file]
        let path = arg_after(&args, "--weights").unwrap_or(WEIGHTS.to_string());
        trace(&spec, &path);
        return;
    }
    if args.iter().any(|a| a == "--noise") {
        noise();
        return;
    }
    if args.iter().any(|a| a == "--solo") {
        let path = arg_after(&args, "--solo")
            .filter(|p| !p.starts_with("--"))
            .unwrap_or(WEIGHTS.to_string());
        solo(&path);
        return;
    }
    if args.iter().any(|a| a == "--eval") {
        let path = arg_after(&args, "--eval")
            .filter(|p| !p.starts_with("--"))
            .unwrap_or(WEIGHTS.to_string());
        evaluate(&path);
        return;
    }
    // The committed instinct's configuration, read the way gt3-train reads a job's.
    let text = std::fs::read_to_string(COMMITTED_CONFIG)
        .unwrap_or_else(|e| panic!("cannot read {COMMITTED_CONFIG}: {e}"));
    let mut cfg = train::Config::parse(&text)
        .unwrap_or_else(|r| panic!("{COMMITTED_CONFIG}: {}: {}", r.setting, r.message));
    let resources = config::Resources::compiled().unwrap_or_else(|e| panic!("{}", e.message));
    cfg.check_with(&resources)
        .unwrap_or_else(|r| panic!("{COMMITTED_CONFIG}: {}: {}", r.setting, r.message));
    cfg.threads = threads;
    assert_eq!(
        cfg,
        train::Config {
            threads,
            ..train::Config::standard()
        },
        "{COMMITTED_CONFIG} is not train::Config::standard()"
    );
    if let Some(seed) = arg_after(&args, "--seed").and_then(|s| s.parse().ok()) {
        cfg.seed = seed;
    }
    let started = Instant::now();
    let trained = train::train(&cfg, &mut |line| {
        println!("[{:>6.1} s] {line}", started.elapsed().as_secs_f64());
    })
    .unwrap_or_else(|e| panic!("training failed: {}", e.message));
    let text = train::weights_text(&cfg, &trained);
    println!(
        "trained {} parameters on {} samples in {:.1} s",
        PARAMETERS,
        trained.samples,
        started.elapsed().as_secs_f64()
    );
    if args.iter().any(|a| a == "--check") {
        let committed = std::fs::read_to_string(WEIGHTS).unwrap_or_default();
        if committed == text {
            println!("the retrained weights are identical to {WEIGHTS}");
        } else {
            let at = committed
                .bytes()
                .zip(text.bytes())
                .position(|(a, b)| a != b);
            println!(
                "the retrained weights DIFFER from {WEIGHTS} (first difference at byte {at:?})"
            );
            std::process::exit(1);
        }
        return;
    }
    let out = arg_after(&args, "--out").unwrap_or(WEIGHTS.to_string());
    std::fs::write(&out, text).unwrap_or_else(|e| panic!("cannot write {out}: {e}"));
    println!("wrote {out}");
}

fn teacher() {
    let tracks = fixtures::public_tracks().unwrap_or_default();
    let reference = fixtures::reference().unwrap_or_else(|e| panic!("{}", e.message));
    for (id, track) in &tracks {
        for c in Command::ALL {
            let laps = eval::practice(track, &reference, &[c, c], None).unwrap_or_default();
            let lap2 = laps.get(1);
            println!(
                "{id:>14} {:>10}: lap 2 {:>8.3} s, wear {:>6.3} pts, clean {}",
                c.as_str(),
                lap2.map_or(f64::NAN, |l| l.time_s),
                lap2.map_or(f64::NAN, |l| l.wear_pct),
                lap2.is_some_and(|l| l.clean)
            );
        }
    }
}

fn evaluate(path: &str) {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    let net = Arc::new(Net::parse(&text).unwrap_or_else(|e| panic!("{path}: {e}")));
    let tracks = fixtures::public_tracks().unwrap_or_default();
    let designs = fixtures::gate_designs().unwrap_or_default();
    let started = Instant::now();
    let mut worst: f64 = 0.0;
    for (tid, track) in &tracks {
        for (did, design) in &designs {
            let (_, std_fig) = eval::gate_race(track, design, 5, 1, None, Command::Balanced)
                .unwrap_or_else(|e| panic!("{}", e.message));
            let (ins_r, ins) = eval::gate_race(
                track,
                design,
                5,
                1,
                Some(Arc::clone(&net)),
                Command::Balanced,
            )
            .unwrap_or_else(|e| panic!("{}", e.message));
            let ratio = ins.total_time_s / std_fig.total_time_s - 1.0;
            worst = worst.max(ratio);
            println!(
                "{tid:>13} {did:>22}: standard {:>8.3} s (P{}), instinct {:>8.3} s (P{}) {:+6.2}%  laps {} off {} limits {} spins {} contacts {} retired {}",
                std_fig.total_time_s,
                std_fig.position,
                ins.total_time_s,
                ins.position,
                100.0 * ratio,
                ins.laps_completed,
                ins.off_track,
                ins.track_limits,
                ins.spins,
                ins.contacts,
                ins.retired
            );
            if ins.off_track > 0 || ratio.abs() > 0.02 {
                for i in ins_r.result.incidents.iter().filter(|i| {
                    i.car_id.as_deref() == Some(eval::CAR_ID)
                        || i.other_car_id.as_deref() == Some(eval::CAR_ID)
                }) {
                    println!(
                        "      {:>8.2} s lap {} s {:>7.1} m {:?} {:?} -> {:?}",
                        i.t_s, i.lap, i.s_m, i.kind, i.car_id, i.other_car_id
                    );
                }
            }
        }
    }
    println!(
        "worst {:+.2}%  ({:.1} s)",
        100.0 * worst,
        started.elapsed().as_secs_f64()
    );
    for (tid, track) in &tracks {
        let reference = fixtures::reference().unwrap_or_else(|e| panic!("{}", e.message));
        for c in [Command::Push, Command::Balanced, Command::SaveTires] {
            let laps = eval::practice(track, &reference, &[c, c], Some(Arc::clone(&net)))
                .unwrap_or_default();
            let lap2 = laps.get(1);
            println!(
                "{tid:>13} {:>10}: lap 2 {:>8.3} s, wear {:>6.3} pts, clean {}",
                c.as_str(),
                lap2.map_or(f64::NAN, |l| l.time_s),
                lap2.map_or(f64::NAN, |l| l.wear_pct),
                lap2.is_some_and(|l| l.clean)
            );
        }
    }
}

fn solo(path: &str) {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    let net = Arc::new(Net::parse(&text).unwrap_or_else(|e| panic!("{path}: {e}")));
    for (tid, track) in &fixtures::public_tracks().unwrap_or_default() {
        for (did, design) in &fixtures::gate_designs().unwrap_or_default() {
            let c = [Command::Balanced; 3];
            let s = eval::practice(track, design, &c, None).unwrap_or_default();
            let i = eval::practice(track, design, &c, Some(Arc::clone(&net))).unwrap_or_default();
            let t = |v: &[eval::PracticeLap]| v.iter().skip(1).map(|l| l.time_s).sum::<f64>();
            println!(
                "{tid:>13} {did:>28}: standard {:>8.3} s, instinct {:>8.3} s {:+6.2}% clean {}",
                t(&s),
                t(&i),
                100.0 * (t(&i) / t(&s) - 1.0),
                i.iter().all(|l| l.clean)
            );
        }
    }
}

fn trace(spec: &str, path: &str) {
    use sim_core::driver::instinct::InstinctDriver;
    use sim_core::driver::{Driver, DriverInput};
    use sim_core::race::RaceDriver;
    let parts: Vec<&str> = spec.split(':').collect();
    let ti: usize = parts.first().and_then(|p| p.parse().ok()).unwrap_or(0);
    let name = parts.get(1).copied().unwrap_or("reference");
    let t0: f64 = parts.get(2).and_then(|p| p.parse().ok()).unwrap_or(0.0);
    let t1: f64 = parts
        .get(3)
        .and_then(|p| p.parse().ok())
        .unwrap_or(t0 + 10.0);
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    let net = Arc::new(Net::parse(&text).unwrap_or_else(|e| panic!("{path}: {e}")));
    let tracks = fixtures::public_tracks().unwrap_or_default();
    let (_, track) = &tracks[ti];
    let designs = fixtures::gate_designs().unwrap_or_default();
    let (_, design) = designs
        .iter()
        .find(|(n, _)| n == name)
        .cloned()
        .unwrap_or_else(|| designs[0].clone());
    struct Spy {
        me: InstinctDriver,
        teacher: Driver,
        t0: f64,
        t1: f64,
        n: u64,
    }
    impl RaceDriver for Spy {
        fn control(&mut self, input: &DriverInput<'_>) -> sim_core::vehicle::Controls {
            let l = self.teacher.control(input);
            let c = self.me.control(input);
            self.n += 1;
            if input.t_s >= self.t0 && input.t_s <= self.t1 && self.n.is_multiple_of(24) {
                let near: Vec<String> = input
                    .nearby
                    .iter()
                    .take(2)
                    .map(|o| {
                        format!(
                            "[ds {:6.1} off {:5.2} v {:5.1}]",
                            o.ds_m, o.offset_m, o.speed_ms
                        )
                    })
                    .collect();
                println!(
                    "t {:7.2} s {:7.1} off {:5.2} v {:5.1} | net {:+.3} {:.2} {:.2} | teacher {:+.3} {:.2} {:.2} racing {} {:?} | {}",
                    input.t_s,
                    input.position.s_m,
                    input.position.offset_m,
                    input.car.speed_ms(),
                    c.steer,
                    c.throttle,
                    c.brake,
                    l.steer,
                    l.throttle,
                    l.brake,
                    self.teacher.is_racing(),
                    self.teacher.manoeuvre(),
                    near.join(" ")
                );
            }
            c
        }
        fn line_offset_m(&self, track: &sim_core::track::TrackModel, s_m: f64) -> f64 {
            self.me.line_offset_m(track, s_m)
        }
        fn planned_lap_s(&self) -> f64 {
            self.me.planned_lap_s()
        }
    }
    let field = fixtures::baseline_designs().unwrap_or_default();
    let mut cars = Vec::new();
    for id in eval::FIELD {
        let d = field.iter().find(|(i, _)| i == id).map(|(_, d)| d.clone());
        cars.push(serde_json::json!({ "car_id": id, "name": id, "design": d }));
    }
    cars.push(serde_json::json!({ "car_id": eval::CAR_ID, "name": "Driven", "design": design }));
    let req: sim_core::RaceRequest = serde_json::from_value(serde_json::json!({
        "cars": cars, "ruleset": fixtures::ruleset().unwrap_or_else(|e| panic!("{}", e.message)), "track": track,
        "laps": 5, "seed": 1, "contact": true, "record_replay": false,
    }))
    .unwrap_or_else(|e| panic!("{e}"));
    let r = sim_core::race::run_race_with(&req, &mut |i,
                                                      spec,
                                                      tm,
                                                      seed,
                                                      line|
     -> Box<dyn RaceDriver> {
        if i == eval::driven_index() {
            Box::new(Spy {
                me: InstinctDriver::with_net(spec, tm, line, seed, Arc::clone(&net)),
                teacher: Driver::with_line(spec, tm, line, seed),
                t0,
                t1,
                n: 0,
            })
        } else {
            Box::new(Driver::with_line(spec, tm, line, seed))
        }
    })
    .unwrap_or_else(|e| panic!("{}", e.message));
    println!("{:?}", eval::figures(&r, eval::CAR_ID));
}

/// How far apart two standard drivers are in the gate race when one of them steers 0.0005 of
/// full lock off what it wants: the race's own sensitivity, which bounds what any comparison of
/// one race can show.
fn noise() {
    use sim_core::driver::{Driver, DriverInput};
    use sim_core::race::RaceDriver;
    struct Nudged(Driver);
    impl RaceDriver for Nudged {
        fn control(&mut self, input: &DriverInput<'_>) -> sim_core::vehicle::Controls {
            let mut c = self.0.control(input);
            c.steer += 0.0005;
            c
        }
        fn line_offset_m(&self, track: &sim_core::track::TrackModel, s_m: f64) -> f64 {
            RaceDriver::line_offset_m(&self.0, track, s_m)
        }
        fn planned_lap_s(&self) -> f64 {
            self.0.planned_lap_s()
        }
    }
    let field = fixtures::baseline_designs().unwrap_or_default();
    for (tid, track) in &fixtures::public_tracks().unwrap_or_default() {
        for (did, design) in &fixtures::gate_designs().unwrap_or_default() {
            let (_, a) = eval::gate_race(track, design, 5, 1, None, Command::Balanced)
                .unwrap_or_else(|e| panic!("{}", e.message));
            let mut cars = Vec::new();
            for id in eval::FIELD {
                let d = field.iter().find(|(i, _)| i == id).map(|(_, d)| d.clone());
                cars.push(serde_json::json!({ "car_id": id, "name": id, "design": d }));
            }
            cars.push(
                serde_json::json!({ "car_id": eval::CAR_ID, "name": "Driven", "design": design }),
            );
            let req: sim_core::RaceRequest = serde_json::from_value(serde_json::json!({
                "cars": cars, "ruleset": fixtures::ruleset().unwrap_or_else(|e| panic!("{}", e.message)), "track": track,
                "laps": 5, "seed": 1, "contact": true, "record_replay": false,
            }))
            .unwrap_or_else(|e| panic!("{e}"));
            let r = sim_core::race::run_race_with(&req, &mut |i,
                                                              spec,
                                                              tm,
                                                              seed,
                                                              line|
             -> Box<dyn RaceDriver> {
                let d = Driver::with_line(spec, tm, line, seed);
                if i == eval::driven_index() {
                    Box::new(Nudged(d))
                } else {
                    Box::new(d)
                }
            })
            .unwrap_or_else(|e| panic!("{}", e.message));
            let b = eval::figures(&r, eval::CAR_ID);
            println!(
                "{tid:>13} {did:>28}: standard {:>8.3} s, nudged {:>8.3} s {:+6.2}% off {}",
                a.total_time_s,
                b.total_time_s,
                100.0 * (b.total_time_s / a.total_time_s - 1.0),
                b.off_track
            );
        }
    }
}
