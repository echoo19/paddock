//! Trains the instinct network and writes its weights (SPEC "The driver").
//!
//! ```text
//! cargo run --release -p sim-core --example train_instinct              # train, write weights.txt
//! cargo run --release -p sim-core --example train_instinct -- --check   # train, compare with weights.txt
//! cargo run --release -p sim-core --example train_instinct -- --eval [weights]  # the gate's figures
//! cargo run --release -p sim-core --example train_instinct -- --teacher # the standard driver's manners
//! ```
//!
//! `--threads N` sets the worker threads for the training runs (default 4); the weights do not
//! depend on it. `--out PATH` writes somewhere else than the committed file. `--check` exits
//! with status 1 if the retrained weights differ from the committed file by a single byte.

use std::sync::Arc;
use std::time::Instant;

use sim_core::driver::Command;
use sim_core::driver::instinct::{Net, PARAMETERS, eval, fixtures, train};

const WEIGHTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/driver/instinct/weights.txt");

fn arg_after(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let threads = arg_after(&args, "--threads").and_then(|t| t.parse().ok()).unwrap_or(4);
    if args.iter().any(|a| a == "--teacher") {
        teacher();
        return;
    }
    if args.iter().any(|a| a == "--solo") {
        let path = arg_after(&args, "--solo").filter(|p| !p.starts_with("--")).unwrap_or(WEIGHTS.to_string());
        solo(&path);
        return;
    }
    if args.iter().any(|a| a == "--eval") {
        let path = arg_after(&args, "--eval").filter(|p| !p.starts_with("--")).unwrap_or(WEIGHTS.to_string());
        evaluate(&path);
        return;
    }
    let mut cfg = train::Config::standard();
    cfg.threads = threads;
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
            let at = committed.bytes().zip(text.bytes()).position(|(a, b)| a != b);
            println!("the retrained weights DIFFER from {WEIGHTS} (first difference at byte {at:?})");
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
    let net = Arc::new(Net::parse(&text).unwrap_or_else(|e| panic!("{}", e.message)));
    let tracks = fixtures::public_tracks().unwrap_or_default();
    let designs = fixtures::gate_designs().unwrap_or_default();
    let started = Instant::now();
    let mut worst: f64 = 0.0;
    for (tid, track) in &tracks {
        for (did, design) in &designs {
            let (_, std_fig) = eval::gate_race(track, design, 5, 1, None, Command::Balanced)
                .unwrap_or_else(|e| panic!("{}", e.message));
            let (ins_r, ins) = eval::gate_race(track, design, 5, 1, Some(Arc::clone(&net)), Command::Balanced)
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
                    i.car_id.as_deref() == Some(eval::CAR_ID) || i.other_car_id.as_deref() == Some(eval::CAR_ID)
                }) {
                    println!(
                        "      {:>8.2} s lap {} s {:>7.1} m {:?} {:?} -> {:?}",
                        i.t_s, i.lap, i.s_m, i.kind, i.car_id, i.other_car_id
                    );
                }
            }
        }
    }
    println!("worst {:+.2}%  ({:.1} s)", 100.0 * worst, started.elapsed().as_secs_f64());
    for (tid, track) in &tracks {
        let reference = fixtures::reference().unwrap_or_else(|e| panic!("{}", e.message));
        for c in [Command::Push, Command::Balanced, Command::SaveTires] {
            let laps = eval::practice(track, &reference, &[c, c], Some(Arc::clone(&net))).unwrap_or_default();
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
    let net = Arc::new(Net::parse(&text).unwrap_or_else(|e| panic!("{}", e.message)));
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
