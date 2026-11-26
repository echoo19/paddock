//! The driver engineer's sweeps (native, release). Every number in `artifacts/driver/` comes
//! from one of these commands:
//!
//! ```sh
//! source scripts/env.sh
//! cargo run --release -j 4 --manifest-path artifacts/driver/racelab/Cargo.toml -- <command>
//! ```
//!
//! - `ref10`: the reference car, 10 laps on each public track.
//! - `random <count> <seed>`: random legal designs (the driver tests' generator), 3 laps on
//!   each public track.
//! - `generated <count>`: the reference car and the widest-longest car on generated tracks
//!   `0..count`, 3 laps.
//! - `widest`: the widest-longest car on the public tracks and generated seeds 8 and 38.
//! - `fixtures`: the race fixtures and controls, their planned laps and costs.
//! - `race <seeds> [filter]`: the 18 race fixtures, giving way on and off, paired seeds.
//! - `controls <seeds>`: the seven Long Reach control runs, giving way on and off.
//! - `roll <track> <pct>...`: the public winner with front roll stiffness set to each value.
//!
//! `RACELAB_THREADS` sets the worker count (default 4).

#![allow(clippy::disallowed_methods)]

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value, json};
use sim_core::driver::{Driver, DriverInput, generate_track, theoretical_lap_s};
use sim_core::race::{RaceDriver, run_race_with};
use sim_core::rng::Rng;
use sim_core::time_trial::run_with_controller;
use sim_core::{
    CarSpec, Controls, Design, IncidentType, RaceCar, RaceRequest, RaceResponse, Ruleset,
    RunStatus, Telemetry, TimeTrialRequest, Track, TrackModel, api,
};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read_json(rel: &str) -> Value {
    let text = std::fs::read_to_string(repo().join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"));
    serde_json::from_str(&text).unwrap()
}

fn ruleset() -> Ruleset {
    serde_json::from_value(read_json("rules/formula-a-v1.json")).unwrap()
}

fn reference() -> Value {
    read_json("schemas/examples/design.reference.json")
}

fn public_winner() -> Value {
    let b = read_json("packages/baselines/data/balance.json");
    let mut d = b["winners"]["public"]["design"].clone();
    d["cosmetic"] = reference()["cosmetic"].clone();
    d
}

const TRACK_NAMES: [&str; 3] = ["copper-quay", "long-reach", "hollow-ridge"];

fn track(name: &str) -> Track {
    serde_json::from_value(read_json(&format!("tracks/{name}.json"))).unwrap()
}

fn design(v: &Value) -> Design {
    serde_json::from_value(v.clone()).unwrap()
}

fn validation(v: &Value, r: &Ruleset) -> (bool, f64, String) {
    let res = api::validate_design(v, r).unwrap();
    let err = res
        .errors
        .first()
        .map(|e| e.message.clone())
        .unwrap_or_default();
    (res.valid, res.cost.total, err)
}

fn spec(v: &Value, r: &Ruleset) -> CarSpec {
    CarSpec::new(&design(v), r).unwrap()
}

fn lap_of(v: &Value, r: &Ruleset, t: &TrackModel) -> f64 {
    theoretical_lap_s(&spec(v, r), t).unwrap()
}

fn planned_of(v: &Value, r: &Ruleset, t: &TrackModel) -> f64 {
    Driver::new(&spec(v, r), t, 0).planned_lap_s()
}

fn merge(target: &mut Value, patch: &Value) {
    match (target, patch) {
        (Value::Object(t), Value::Object(p)) => {
            for (k, v) in p {
                merge(t.entry(k.clone()).or_insert(Value::Null), v);
            }
        }
        (t, p) => *t = p.clone(),
    }
}

fn patched(base: &Value, patch: &Value) -> Value {
    let mut v = base.clone();
    merge(&mut v, patch);
    v
}

fn threads() -> usize {
    std::env::var("RACELAB_THREADS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(4)
}

/// `f` over `items` on worker threads, results in item order.
fn par_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let out: Mutex<Vec<Option<R>>> = Mutex::new((0..items.len()).map(|_| None).collect());
    std::thread::scope(|s| {
        for _ in 0..threads().max(1) {
            s.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    let Some(item) = items.get(i) else { break };
                    let r = f(item);
                    out.lock().unwrap()[i] = Some(r);
                }
            });
        }
    });
    out.into_inner()
        .unwrap()
        .into_iter()
        .map(|r| r.unwrap())
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Time trials
// ---------------------------------------------------------------------------------------------

struct Tt {
    finished: bool,
    laps: u32,
    /// Off-track (centre off or a missed gate), spin, and track-limits incidents.
    unclean: usize,
    /// Steps with any wheel off the track, and where the first one was.
    wheel_off: usize,
    first_off_s: Option<f64>,
    /// Least clearance of any wheel from the edge while racing (m) and where.
    clearance: (f64, f64),
    theo: f64,
    best: Option<f64>,
    /// Slowest flying lap (laps 2 on), s.
    worst_flying: Option<f64>,
    total: f64,
    detail: String,
}

fn unclean(t: &Telemetry) -> usize {
    t.incidents
        .iter()
        .filter(|i| {
            matches!(
                i.kind,
                IncidentType::OffTrack | IncidentType::Spin | IncidentType::TrackLimits
            )
        })
        .count()
}

fn run_tt(v: &Value, r: &Ruleset, track: &Track, laps: u32, seed: u32) -> Tt {
    let req = TimeTrialRequest {
        design: design(v),
        ruleset: r.clone(),
        track: track.clone(),
        laps,
        seed,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let off = std::cell::Cell::new(0usize);
    let first = std::cell::Cell::new(None);
    let clear = std::cell::Cell::new((f64::INFINITY, 0.0));
    let t = run_with_controller(
        &req,
        &mut |spec: &CarSpec, model: &TrackModel, seed: u32| {
            let mut driver = Driver::new(spec, model, seed);
            let (off, first, clear) = (&off, &first, &clear);
            let half = model.width_m() / 2.0;
            let (a, b, hw) = (
                spec.cg_to_front_m,
                spec.cg_to_rear_m,
                spec.track_width_m / 2.0,
            );
            Box::new(move |input: &DriverInput<'_>| {
                // Clearance of the outermost wheel from the edge, measured like the simulator's
                // on-track test (along the track normal at the CG's projection), while racing.
                if input.t_s > 0.0 && driver.is_racing() {
                    let p = &input.position;
                    let h = input.car.heading;
                    let hc = h - p.heading_error_rad;
                    let (nx, ny) = (-hc.sin(), hc.cos());
                    let (fx, fy) = (h.cos(), h.sin());
                    let (rx, ry) = (-h.sin(), h.cos());
                    let mut worst = f64::INFINITY;
                    for (l, w) in [(a, -hw), (a, hw), (-b, -hw), (-b, hw)] {
                        let dx = l * fx + w * rx;
                        let dy = l * fy + w * ry;
                        let o = p.offset_m + dx * nx + dy * ny;
                        worst = worst.min(half - o.abs());
                    }
                    if worst < clear.get().0 {
                        clear.set((worst, p.s_m));
                    }
                }
                if input.position.wheels_on_track.iter().any(|on| !on) {
                    off.set(off.get() + 1);
                    if first.get().is_none() {
                        first.set(Some(input.position.s_m));
                    }
                }
                driver.control(input)
            })
        },
    )
    .unwrap()
    .telemetry;
    let worst_flying = t
        .laps
        .iter()
        .skip(1)
        .map(|l| l.time_s)
        .fold(None, |a: Option<f64>, x| Some(a.map_or(x, |a| a.max(x))));
    let detail = t
        .incidents
        .iter()
        .filter(|i| {
            matches!(
                i.kind,
                IncidentType::OffTrack | IncidentType::Spin | IncidentType::TrackLimits
            )
        })
        .map(|i| format!("{:?}@{:.0}m lap{}", i.kind, i.s_m, i.lap))
        .collect::<Vec<_>>()
        .join(" ");
    Tt {
        finished: t.status == RunStatus::Finished,
        laps: t.laps_completed,
        unclean: unclean(&t),
        wheel_off: off.get(),
        first_off_s: first.get(),
        clearance: clear.get(),
        theo: t.theoretical_lap_s.unwrap_or(f64::NAN),
        best: t.best_lap_s,
        worst_flying,
        total: t.total_time_s,
        detail,
    }
}

fn pct(a: f64, b: f64) -> f64 {
    100.0 * (a - b) / b
}

fn cmd_ref10() {
    let r = ruleset();
    let d = reference();
    let rows = par_map(&TRACK_NAMES, |name| {
        (*name, run_tt(&d, &r, &track(name), 10, 7))
    });
    println!(
        "| track | finished | laps | unclean | wheel-off steps | least wheel clearance m | theoretical s | best s | best vs theo | worst flying lap vs theo |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (name, t) in rows {
        println!(
            "| {name} | {} | {} | {} | {} | {:.2} | {:.3} | {:.3} | {:+.2}% | {:+.2}% |",
            t.finished,
            t.laps,
            t.unclean,
            t.wheel_off,
            t.clearance.0,
            t.theo,
            t.best.unwrap_or(f64::NAN),
            pct(t.best.unwrap_or(f64::NAN), t.theo),
            pct(t.worst_flying.unwrap_or(f64::NAN), t.theo),
        );
        if !t.detail.is_empty() {
            println!("|   {} |", t.detail);
        }
    }
}

/// The driver tests' random design (a quarter of the values on a bound); may be invalid.
fn random_design_value(rng: &mut Rng, r: &Ruleset) -> Value {
    let l = &r.limits;
    let range = |rng: &mut Rng, [lo, hi]: [f64; 2]| match rng.below(8) {
        0 => lo,
        1 => hi,
        _ => rng.range(lo, hi),
    };
    let pick =
        |rng: &mut Rng, options: &[&'static str]| options[rng.below(options.len() as u32) as usize];
    let gears = 1 + rng.below(l.gear_count[1] as u32) as usize;
    let mut ratios: Vec<f64> = (0..gears).map(|_| range(rng, l.gear_ratio)).collect();
    ratios.sort_by(|a, b| b.total_cmp(a));
    ratios.dedup();
    json!({
        "ruleset": r.id,
        "chassis": {
            "wheelbase_m": range(rng, l.wheelbase_m),
            "track_width_m": range(rng, l.track_width_m),
            "weight_dist_front_pct": range(rng, l.weight_dist_front_pct),
            "roll_stiffness_front_pct": range(rng, l.roll_stiffness_front_pct),
        },
        "powertrain": {
            "engine_tier": 1 + rng.below(5),
            "drivetrain": pick(rng, &["FWD", "RWD", "AWD"]),
            "gear_ratios": ratios,
            "final_drive": range(rng, l.final_drive),
        },
        "aero": {
            "front_wing_pct": range(rng, l.front_wing_pct),
            "rear_wing_pct": range(rng, l.rear_wing_pct),
        },
        "tires": {
            "compound": pick(rng, &["soft", "medium", "hard"]),
            "width": pick(rng, &["narrow", "standard", "wide"]),
        },
        "brakes": {
            "size_tier": 1 + rng.below(3),
            "bias_front_pct": range(rng, l.brake_bias_front_pct),
        },
    })
}

fn random_designs(seed: u32, count: usize, r: &Ruleset) -> Vec<Value> {
    let mut rng = Rng::new(seed);
    let mut out = Vec::new();
    while out.len() < count {
        let v = random_design_value(&mut rng, r);
        if api::validate_design(&v, r).unwrap().valid {
            out.push(v);
        }
    }
    out
}

fn quantile(v: &[f64], q: f64) -> f64 {
    let mut s: Vec<f64> = v.iter().copied().filter(|x| x.is_finite()).collect();
    s.sort_by(f64::total_cmp);
    if s.is_empty() {
        return f64::NAN;
    }
    let i = ((s.len() - 1) as f64 * q).round() as usize;
    s[i]
}

fn short(v: &Value) -> String {
    format!(
        "wb{} tw{} wd{} roll{} e{} {} g{} fd{} w{}/{} {}/{} b{}/{}",
        v["chassis"]["wheelbase_m"],
        v["chassis"]["track_width_m"],
        v["chassis"]["weight_dist_front_pct"],
        v["chassis"]["roll_stiffness_front_pct"],
        v["powertrain"]["engine_tier"],
        v["powertrain"]["drivetrain"].as_str().unwrap_or(""),
        v["powertrain"]["gear_ratios"]
            .as_array()
            .map_or(0, |a| a.len()),
        v["powertrain"]["final_drive"],
        v["aero"]["front_wing_pct"],
        v["aero"]["rear_wing_pct"],
        v["tires"]["compound"].as_str().unwrap_or(""),
        v["tires"]["width"].as_str().unwrap_or(""),
        v["brakes"]["size_tier"],
        v["brakes"]["bias_front_pct"],
    )
}

fn tt_summary(label: &str, runs: &[(usize, Tt)], designs: &[Value]) {
    let n = runs.len();
    let finished = runs.iter().filter(|(_, t)| t.finished).count();
    let clean = runs.iter().filter(|(_, t)| t.unclean == 0).count();
    let on_road = runs.iter().filter(|(_, t)| t.wheel_off == 0).count();
    let best: Vec<f64> = runs
        .iter()
        .filter_map(|(_, t)| t.best.map(|b| pct(b, t.theo)))
        .collect();
    let worst: Vec<f64> = runs
        .iter()
        .filter_map(|(_, t)| t.worst_flying.map(|b| pct(b, t.theo)))
        .collect();
    let clears: Vec<f64> = runs.iter().map(|(_, t)| t.clearance.0).collect();
    let within3 = runs
        .iter()
        .filter(|(_, t)| t.best.is_some_and(|b| pct(b, t.theo) < 3.0))
        .count();
    println!(
        "| {label} | {finished}/{n} | {clean}/{n} | {on_road}/{n} | {within3}/{n} | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:.2} | {:.2} | {:.2} |",
        quantile(&best, 0.5),
        quantile(&best, 0.95),
        best.iter().copied().fold(f64::MIN, f64::max),
        quantile(&worst, 0.5),
        worst.iter().copied().fold(f64::MIN, f64::max),
        quantile(&clears, 0.5),
        quantile(&clears, 0.05),
        clears.iter().copied().fold(f64::INFINITY, f64::min),
    );
    let mut bad: Vec<&(usize, Tt)> = runs
        .iter()
        .filter(|(_, t)| {
            !t.finished
                || t.unclean > 0
                || t.wheel_off > 0
                || t.best.is_none_or(|b| pct(b, t.theo) >= 3.0)
        })
        .collect();
    bad.sort_by_key(|(i, _)| *i);
    for (i, t) in bad {
        eprintln!(
            "  {label} design {i}: finished {} laps {} unclean {} wheel-off {} (first {:?}) clearance {:.2} at {:.0} best {:+.2}% [{}] {}",
            t.finished,
            t.laps,
            t.unclean,
            t.wheel_off,
            t.first_off_s.map(|s| s.round()),
            t.clearance.0,
            t.clearance.1,
            t.best.map_or(f64::NAN, |b| pct(b, t.theo)),
            t.detail,
            short(&designs[*i]),
        );
    }
}

const TT_HEADER: &str = "| set | finished | clean (no off/spin/limits) | no wheel ever off | best within 3% | best vs theo median | p95 | max | worst flying median | max | least wheel clearance median m | p5 | min |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";

fn cmd_random(count: usize, seed: u32) {
    let r = ruleset();
    let designs = random_designs(seed, count, &r);
    let tracks: Vec<Track> = TRACK_NAMES.iter().map(|n| track(n)).collect();
    let jobs: Vec<(usize, usize)> = (0..tracks.len())
        .flat_map(|t| (0..designs.len()).map(move |d| (t, d)))
        .collect();
    let runs = par_map(&jobs, |&(t, d)| {
        (t, d, run_tt(&designs[d], &r, &tracks[t], 3, d as u32))
    });
    println!("{TT_HEADER}");
    for (k, name) in TRACK_NAMES.iter().enumerate() {
        let mine: Vec<(usize, Tt)> = runs
            .iter()
            .filter(|(t, _, _)| *t == k)
            .map(|(_, d, tt)| {
                (
                    *d,
                    Tt {
                        finished: tt.finished,
                        laps: tt.laps,
                        unclean: tt.unclean,
                        wheel_off: tt.wheel_off,
                        first_off_s: tt.first_off_s,
                        clearance: tt.clearance,
                        theo: tt.theo,
                        best: tt.best,
                        worst_flying: tt.worst_flying,
                        total: tt.total,
                        detail: tt.detail.clone(),
                    },
                )
            })
            .collect();
        tt_summary(name, &mine, &designs);
    }
}

fn widest() -> Value {
    patched(
        &reference(),
        &json!({ "chassis": { "wheelbase_m": 3.2, "track_width_m": 2.0, "weight_dist_front_pct": 40 } }),
    )
}

fn cmd_generated(count: u32) {
    let r = ruleset();
    let cars = [("reference", reference()), ("widest-longest", widest())];
    let tracks: Vec<Track> = (0..count).map(|s| generate_track(s).unwrap()).collect();
    println!("{TT_HEADER}");
    for (label, d) in &cars {
        let runs = par_map(&tracks, |t| run_tt(d, &r, t, 3, 7));
        let rows: Vec<(usize, Tt)> = runs.into_iter().enumerate().collect();
        let designs = vec![d.clone(); rows.len()];
        tt_summary(&format!("{label} on gen 0..{count}"), &rows, &designs);
    }
}

fn cmd_widest() {
    let r = ruleset();
    let mut tracks: Vec<Track> = TRACK_NAMES.iter().map(|n| track(n)).collect();
    tracks.push(generate_track(8).unwrap());
    tracks.push(generate_track(38).unwrap());
    let d = widest();
    let runs = par_map(&tracks, |t| (t.id.clone(), run_tt(&d, &r, t, 3, 7)));
    for (id, t) in runs {
        println!(
            "{id}: finished {} wheel-off steps {} first {:?} clearance {:.2} at {:.0} unclean {} best {:+.2}%",
            t.finished,
            t.wheel_off,
            t.first_off_s,
            t.clearance.0,
            t.clearance.1,
            t.unclean,
            pct(t.best.unwrap_or(f64::NAN), t.theo)
        );
    }
}

/// Planned lap (the driver's own profile at the planning grip) against real solo flying laps
/// (mean of laps 2 and 3 of a 3-lap time trial, clean runs only): the optimism behind the giving-way
/// rule's 1.5% no-proof margin.
fn cmd_optimism(count: usize, seed: u32) {
    let r = ruleset();
    let designs = random_designs(seed, count, &r);
    let tracks: Vec<(Track, TrackModel)> = TRACK_NAMES
        .iter()
        .map(|n| {
            let t = track(n);
            let m = TrackModel::new(&t).unwrap();
            (t, m)
        })
        .collect();
    let jobs: Vec<(usize, usize)> = (0..tracks.len())
        .flat_map(|t| (0..designs.len()).map(move |d| (t, d)))
        .collect();
    let rows = par_map(&jobs, |&(t, d)| {
        let (tr, tm) = &tracks[t];
        let plan = planned_of(&designs[d], &r, tm);
        let req = TimeTrialRequest {
            design: design(&designs[d]),
            ruleset: r.clone(),
            track: tr.clone(),
            laps: 3,
            seed: d as u32,
            record_replay: false,
            car_id: "car".to_owned(),
            name: None,
        };
        // The pace the driver shows (its planned lap at the current wear), averaged over the
        // flying laps.
        let acc = std::cell::Cell::new((0.0, 0usize));
        let length = tm.length_m();
        let tel = run_with_controller(
            &req,
            &mut |spec: &CarSpec, model: &TrackModel, seed: u32| {
                let mut driver = Driver::new(spec, model, seed);
                let acc = &acc;
                Box::new(move |input: &DriverInput<'_>| {
                    let c = driver.control(input);
                    if input.position.timing_progress_m >= length {
                        let (a, n) = acc.get();
                        acc.set((a + driver.planned_lap_s(), n + 1));
                    }
                    c
                })
            },
        )
        .unwrap()
        .telemetry;
        let (a, n) = acc.get();
        let shown = if n > 0 { a / n as f64 } else { plan };
        let flying: Vec<f64> = tel.laps.iter().skip(1).map(|l| l.time_s).collect();
        let ok = tel.status == RunStatus::Finished && unclean(&tel) == 0 && flying.len() == 2;
        let real = flying.iter().sum::<f64>() / flying.len().max(1) as f64;
        (t, d, plan, real, ok, shown)
    });
    println!(
        "| track | runs | fresh plan optimism min | p5 | median | p95 | max | shown pace (at wear) optimism min | p5 | median | p95 | max |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (k, name) in TRACK_NAMES.iter().enumerate() {
        let o: Vec<f64> = rows
            .iter()
            .filter(|r| r.0 == k && r.4)
            .map(|r| pct(r.3, r.2))
            .collect();
        let w: Vec<f64> = rows
            .iter()
            .filter(|r| r.0 == k && r.4)
            .map(|r| pct(r.3, r.5))
            .collect();
        let above = |v: &[f64], x: f64| v.iter().filter(|o| **o > x).count();
        println!(
            "| {name} | {} | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% | {:+.2}% |",
            o.len(),
            o.iter().copied().fold(f64::INFINITY, f64::min),
            quantile(&o, 0.05),
            quantile(&o, 0.5),
            quantile(&o, 0.95),
            o.iter().copied().fold(f64::MIN, f64::max),
            w.iter().copied().fold(f64::INFINITY, f64::min),
            quantile(&w, 0.05),
            quantile(&w, 0.5),
            quantile(&w, 0.95),
            w.iter().copied().fold(f64::MIN, f64::max),
        );
        eprintln!(
            "  {name}: over 1.0/1.5/2.0%: fresh {}/{}/{}, shown {}/{}/{}",
            above(&o, 1.0),
            above(&o, 1.5),
            above(&o, 2.0),
            above(&w, 1.0),
            above(&w, 1.5),
            above(&w, 2.0)
        );
    }
    let mut top: Vec<&(usize, usize, f64, f64, bool, f64)> = rows.iter().filter(|r| r.4).collect();
    top.sort_by(|a, b| pct(b.3, b.5).total_cmp(&pct(a.3, a.5)));
    for r in top.iter().take(12) {
        eprintln!(
            "  {} design {}: planned {:.3} shown {:.3} real {:.3} optimism shown {:+.2}% {}",
            TRACK_NAMES[r.0],
            r.1,
            r.2,
            r.5,
            r.3,
            pct(r.3, r.5),
            short(&designs[r.1])
        );
    }
}

/// Planned and theoretical laps of designs given as files, on a track.
fn cmd_laps(track_name: &str, files: &[String]) {
    let r = ruleset();
    let t = named_track(track_name);
    let tm = TrackModel::new(&t).unwrap();
    for f in files {
        let d = named(f);
        let (ok, cost, err) = validation(&d, &r);
        if !ok {
            println!("{f}: illegal ({cost:.1}): {err}");
            continue;
        }
        let tt = run_tt(&d, &r, &t, 3, 7);
        println!(
            "{f}: cost {cost:.1} theo {:.3} planned {:.3} real flying {:?} best {:?}",
            lap_of(&d, &r, &tm),
            planned_of(&d, &r, &tm),
            tt.worst_flying,
            tt.best
        );
    }
}

fn cmd_roll(name: &str, values: &[f64]) {
    let r = ruleset();
    let t = track(name);
    let tm = TrackModel::new(&t).unwrap();
    let base = public_winner();
    let rows = par_map(values, |&p| {
        let d = patched(
            &base,
            &json!({ "chassis": { "roll_stiffness_front_pct": p } }),
        );
        let tt = run_tt(&d, &r, &t, 3, 20261123);
        (p, lap_of(&d, &r, &tm), planned_of(&d, &r, &tm), tt)
    });
    println!(
        "| roll front % | theoretical s | planned s | 3-lap total s | best s | best vs theo | unclean | wheel-off steps |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (p, theo, plan, tt) in rows {
        println!(
            "| {p} | {theo:.3} | {plan:.3} | {:.3} | {:.3} | {:+.2}% | {} | {} |",
            tt.total,
            tt.best.unwrap_or(f64::NAN),
            pct(tt.best.unwrap_or(f64::NAN), theo),
            tt.unclean,
            tt.wheel_off
        );
    }
}

/// A car by name: `reference`, `widest`, `winner`, `winner-roll<pct>`, or a path to a design.
fn named(name: &str) -> Value {
    match name {
        "reference" => reference(),
        "widest" => widest(),
        "winner" => public_winner(),
        n if n.starts_with("winner-roll") => patched(
            &public_winner(),
            &json!({ "chassis": { "roll_stiffness_front_pct": n["winner-roll".len()..].parse::<f64>().unwrap() } }),
        ),
        path => serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap(),
    }
}

/// A track by name: a public track, or `gen<seed>`.
fn named_track(name: &str) -> Track {
    match name.strip_prefix("gen") {
        Some(seed) => generate_track(seed.parse().unwrap()).unwrap(),
        None => track(name),
    }
}

/// Per-step trace of one time trial between `from` and `to` m (every lap), every `every` steps.
fn cmd_trace(car: &str, track_name: &str, laps: u32, from: f64, to: f64, every: usize) {
    let r = ruleset();
    let t = named_track(track_name);
    let req = TimeTrialRequest {
        design: design(&named(car)),
        ruleset: r.clone(),
        track: t.clone(),
        laps,
        seed: 7,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let step = std::cell::Cell::new(0usize);
    println!(
        "t s_m off line bound lat_err v plan ay steer thr brk wheels_on head_err slip_f slip_r util_f util_r racing yaw v*k_cmd k_want k_cmd ff yaw_fb accel beta_max cap_fl cap_fr cap_rl cap_rr ax"
    );
    let tel = run_with_controller(&req, &mut |spec: &CarSpec, model: &TrackModel, seed: u32| {
        let mut driver = Driver::new(spec, model, seed);
        let step = &step;
        let ds = model.ds_m();
        Box::new(move |input: &DriverInput<'_>| {
            let c = driver.control(input);
            let k = step.get();
            step.set(k + 1);
            let p = &input.position;
            let i = (p.s_m / ds).round() as usize;
            let off_any = p.wheels_on_track.iter().any(|on| !on);
            if p.s_m >= from && p.s_m <= to && (k % every.max(1) == 0 || off_any) {
                let (line, _, plan) = driver.plan_at(i);
                let w = &input.last.wheels;
                let on: String = p
                    .wheels_on_track
                    .iter()
                    .map(|o| if *o { '1' } else { '0' })
                    .collect();
                println!(
                    "{:.3} {:.1} {:+.3} {:+.3} {:.3} {:+.3} {:.2} {:.2} {:+.2} {:+.3} {:.2} {:.2} {} {:+.3} {:+.3} {:+.3} {:.2} {:.2} {} {:+.3} {:+.3} {:+.4} {:+.4} {:+.4} {:+.4} {:+.2} {:.2} {:.0} {:.0} {:.0} {:.0} {:+.2}",
                    input.t_s,
                    p.s_m,
                    p.offset_m,
                    line,
                    driver.line_bound_at(i),
                    p.offset_m - line,
                    input.car.speed_ms(),
                    plan,
                    input.last.ay_body_ms2,
                    c.steer,
                    c.throttle,
                    c.brake,
                    on,
                    p.heading_error_rad,
                    0.5 * (w[0].slip_angle_rad + w[1].slip_angle_rad),
                    0.5 * (w[2].slip_angle_rad + w[3].slip_angle_rad),
                    0.5 * (w[0].utilization + w[1].utilization),
                    0.5 * (w[2].utilization + w[3].utilization),
                    driver.is_racing(),
                    input.car.yaw_rate,
                    input.car.speed_ms() * driver.debug()[5],
                    driver.debug()[4],
                    driver.debug()[5],
                    driver.debug()[6],
                    driver.debug()[7],
                    driver.debug()[0],
                    driver.debug()[2],
                    w[0].capacity_n,
                    w[1].capacity_n,
                    w[2].capacity_n,
                    w[3].capacity_n,
                    input.last.ax_body_ms2,
                );
            }
            c
        })
    })
    .unwrap()
    .telemetry;
    println!(
        "status {:?} laps {} best {:?} theo {:?} total {:.3}",
        tel.status, tel.laps_completed, tel.best_lap_s, tel.theoretical_lap_s, tel.total_time_s
    );
    for l in &tel.laps {
        println!("lap {} {:.3}", l.lap, l.time_s);
    }
    for i in &tel.incidents {
        println!(
            "{:?} t{:.1} s{:.0} lap{} {:?}",
            i.kind, i.t_s, i.s_m, i.lap, i.detail
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Races
// ---------------------------------------------------------------------------------------------

/// The race gate's field (driver race tests): the reference with wings and final drive nudged.
fn variant(i: usize) -> Value {
    let mut d = reference();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    d
}

/// Seven unlike cars, each with its wings set (from a grid of legal values) so its theoretical
/// lap on `t` is as close as it gets to the reference's: a field of equal pace and different
/// strengths.
fn mixed_field(r: &Ruleset, t: &TrackModel) -> Vec<Value> {
    let target = lap_of(&reference(), r, t);
    let archetypes = [
        json!({ "powertrain": { "drivetrain": "AWD", "engine_tier": 3 }, "tires": { "compound": "hard" } }),
        json!({ "powertrain": { "drivetrain": "FWD", "engine_tier": 4 }, "chassis": { "weight_dist_front_pct": 55 } }),
        json!({ "chassis": { "wheelbase_m": 2.3, "track_width_m": 1.6 }, "tires": { "width": "narrow" } }),
        json!({ "chassis": { "wheelbase_m": 3.0, "track_width_m": 1.9 } }),
        json!({ "powertrain": { "engine_tier": 2 }, "tires": { "compound": "soft" } }),
        json!({ "powertrain": { "engine_tier": 4 }, "tires": { "compound": "hard", "width": "narrow" }, "brakes": { "size_tier": 1 } }),
        json!({ "tires": { "width": "wide", "compound": "hard" }, "powertrain": { "engine_tier": 3 } }),
    ];
    archetypes
        .iter()
        .map(|a| {
            let base = patched(&reference(), a);
            let mut best: Option<(f64, Value)> = None;
            for front in (0..=20).map(|k| f64::from(k) * 5.0) {
                for rear_off in [-10.0, 0.0, 10.0] {
                    let rear = (front + rear_off).clamp(0.0, 100.0);
                    let d = patched(
                        &base,
                        &json!({ "aero": { "front_wing_pct": front, "rear_wing_pct": rear } }),
                    );
                    if !validation(&d, r).0 {
                        continue;
                    }
                    let err = (lap_of(&d, r, t) / target - 1.0).abs();
                    if best.as_ref().is_none_or(|(e, _)| err < *e) {
                        best = Some((err, d));
                    }
                }
            }
            best.map(|b| b.1).unwrap_or(base)
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    /// The race tests' fast car: engine 3-5, medium or hard, wings 20-80.
    Gate,
    /// Power: engine 4-5, wings up to 60, narrow or standard hard or medium tires.
    Straight,
    /// Grip: engine 2-4, wings 40 and up, medium, standard or wide.
    Corner,
    /// The gate kind on soft tires only.
    Soft,
}

/// Final drives the fixture grids try (the reference's 3.7 and either side).
const FINAL_DRIVES: [f64; 3] = [3.4, 3.7, 4.0];

/// Measured pace: mean of flying laps 2-10 of a solo 10-lap time trial (tire wear included), s.
fn solo_pace(d: &Value, r: &Ruleset, track: &Track) -> f64 {
    let req = TimeTrialRequest {
        design: design(d),
        ruleset: r.clone(),
        track: track.clone(),
        laps: 10,
        seed: 1,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let tel = api::run_time_trial(&req).unwrap().telemetry;
    let fl: Vec<f64> = tel.laps.iter().skip(1).map(|l| l.time_s).collect();
    if tel.status != RunStatus::Finished || fl.is_empty() {
        return f64::INFINITY;
    }
    fl.iter().sum::<f64>() / fl.len() as f64
}

/// Mean measured pace of a field, s.
fn field_pace(field: &[Value], r: &Ruleset, track: &Track) -> f64 {
    let p = par_map(field, |d| solo_pace(d, r, track));
    p.iter().sum::<f64>() / p.len().max(1) as f64
}

/// Of a grid of legal designs of `kind`, the one whose measured pace ([`solo_pace`]) is closest
/// to `target` s (only designs whose theoretical lap is within 3.5% below to 0.5% above it are
/// run: the plan is a little optimistic).
fn fast_car(kind: Kind, target: f64, r: &Ruleset, track: &Track, t: &TrackModel) -> Value {
    let mut cands: Vec<Value> = Vec::new();
    let wings = |lo: i32, hi: i32| (lo..=hi).step_by(5).map(f64::from).collect::<Vec<f64>>();
    match kind {
        Kind::Gate | Kind::Soft => {
            // Soft only for the worn-tire control: under formula A v1 a soft tire wears so fast
            // that its fresh lap overstates its pace over a race.
            let compounds: &[&str] = if kind == Kind::Soft {
                &["soft"]
            } else {
                &["medium", "hard"]
            };
            for engine in [3, 4, 5] {
                for compound in compounds {
                    for w in wings(20, 80) {
                        for fd in FINAL_DRIVES {
                            cands.push(patched(
                                &reference(),
                                &json!({ "powertrain": { "engine_tier": engine, "final_drive": fd },
                                         "tires": { "compound": compound },
                                         "aero": { "front_wing_pct": w, "rear_wing_pct": (w + 5.0).min(100.0) } }),
                            ));
                        }
                    }
                }
            }
        }
        Kind::Straight => {
            for engine in [4, 5] {
                for compound in ["hard", "medium"] {
                    for width in ["narrow", "standard"] {
                        for w in wings(0, 60) {
                            for fd in FINAL_DRIVES {
                                cands.push(patched(
                                    &reference(),
                                    &json!({ "powertrain": { "engine_tier": engine, "final_drive": fd },
                                             "tires": { "compound": compound, "width": width },
                                             "brakes": { "size_tier": 1 },
                                             "aero": { "front_wing_pct": w, "rear_wing_pct": w } }),
                                ));
                            }
                        }
                    }
                }
            }
        }
        Kind::Corner => {
            for engine in [2, 3, 4] {
                for compound in ["medium"] {
                    for width in ["standard", "wide"] {
                        for w in wings(40, 100) {
                            for fd in FINAL_DRIVES {
                                cands.push(patched(
                                    &reference(),
                                    &json!({ "powertrain": { "engine_tier": engine, "final_drive": fd },
                                             "tires": { "compound": compound, "width": width },
                                             "aero": { "front_wing_pct": w, "rear_wing_pct": w } }),
                                ));
                            }
                        }
                    }
                }
            }
        }
    }
    let near: Vec<Value> = cands
        .into_iter()
        .filter(|d| validation(d, r).0)
        .filter(|d| {
            let ratio = lap_of(d, r, t) / target;
            (0.965..=1.005).contains(&ratio)
        })
        .collect();
    let paces = par_map(&near, |d| solo_pace(d, r, track));
    let mut best: Option<(f64, Value)> = None;
    for (d, p) in near.into_iter().zip(paces) {
        let err = (p / target - 1.0).abs();
        if best.as_ref().is_none_or(|(e, _)| err < *e) {
            best = Some((err, d));
        }
    }
    best.expect("no legal fast car").1
}

struct Fixture {
    name: String,
    track: Track,
    designs: Vec<Value>,
    /// Grid index of the car whose places are counted.
    watch: usize,
}

fn mean_lap(designs: &[Value], r: &Ruleset, t: &TrackModel) -> f64 {
    designs.iter().map(|d| lap_of(d, r, t)).sum::<f64>() / designs.len() as f64
}

fn fixtures(r: &Ruleset) -> Vec<Fixture> {
    let mut out = Vec::new();
    for name in ["copper-quay", "hollow-ridge", "long-reach"] {
        let t = track(name);
        let tm = TrackModel::new(&t).unwrap();
        let fields = [
            ("variants", (0..7).map(variant).collect::<Vec<_>>()),
            ("mixed", mixed_field(r, &tm)),
        ];
        for (fname, field) in fields {
            let pace = field_pace(&field, r, &t);
            for (kname, kind) in [
                ("gate", Kind::Gate),
                ("straight-fast", Kind::Straight),
                ("corner-fast", Kind::Corner),
            ] {
                let mut designs = field.clone();
                designs.push(fast_car(kind, 0.98 * pace, r, &t, &tm));
                out.push(Fixture {
                    name: format!("{name} {fname} {kname}"),
                    track: t.clone(),
                    designs,
                    watch: 7,
                });
            }
        }
    }
    out
}

fn controls(r: &Ruleset) -> Vec<Fixture> {
    let t = track("long-reach");
    let tm = TrackModel::new(&t).unwrap();
    let field: Vec<Value> = (0..7).map(variant).collect();
    let pace = field_pace(&field, r, &t);
    let mut out = Vec::new();
    let with = |field: &[Value], last: Value| {
        let mut d = field.to_vec();
        d.push(last);
        d
    };
    out.push(Fixture {
        name: "equal (8 reference cars)".into(),
        track: t.clone(),
        designs: vec![reference(); 8],
        watch: 7,
    });
    out.push(Fixture {
        name: "T0.988 (1.2% quicker)".into(),
        track: t.clone(),
        designs: with(&field, fast_car(Kind::Gate, 0.988 * pace, r, &t, &tm)),
        watch: 7,
    });
    // Straight-fast against a corner-fast field and the reverse: the field cars spread about the
    // variants' pace, the fast car 2% quicker than its field.
    let spread = |kind: Kind| -> Vec<Value> {
        (0..7)
            .map(|i| fast_car(kind, (1.0 + 0.002 * (i as f64 - 3.0)) * pace, r, &t, &tm))
            .collect()
    };
    let corner_field = spread(Kind::Corner);
    let straight_field = spread(Kind::Straight);
    out.push(Fixture {
        name: "straight-fast against corner-fast field".into(),
        track: t.clone(),
        designs: with(
            &corner_field,
            fast_car(
                Kind::Straight,
                0.98 * field_pace(&corner_field, r, &t),
                r,
                &t,
                &tm,
            ),
        ),
        watch: 7,
    });
    out.push(Fixture {
        name: "corner-fast against straight-fast field".into(),
        track: t.clone(),
        designs: with(
            &straight_field,
            fast_car(
                Kind::Corner,
                0.98 * field_pace(&straight_field, r, &t),
                r,
                &t,
                &tm,
            ),
        ),
        watch: 7,
    });
    out.push(Fixture {
        name: "worn tires (fast car on soft, 2% quicker fresh)".into(),
        track: t.clone(),
        designs: with(&field, {
            // Chosen by its fresh-tire lap: quick on its first laps, fading as the softs wear.
            let mean = mean_lap(&field, r, &tm);
            let mut best: Option<(f64, Value)> = None;
            for w in (20..=80).step_by(5) {
                for engine in [3, 4, 5] {
                    let d = patched(
                        &reference(),
                        &json!({ "powertrain": { "engine_tier": engine }, "tires": { "compound": "soft" },
                                 "aero": { "front_wing_pct": w, "rear_wing_pct": (w + 5).min(100) } }),
                    );
                    if !validation(&d, r).0 {
                        continue;
                    }
                    let err = (lap_of(&d, r, &tm) / mean - 0.98).abs();
                    if best.as_ref().is_none_or(|(e, _)| err < *e) {
                        best = Some((err, d));
                    }
                }
            }
            best.expect("no soft car").1
        }),
        watch: 7,
    });
    let fast = fast_car(Kind::Gate, 0.98 * pace, r, &t, &tm);
    let mut pole = vec![fast.clone()];
    pole.extend(field.iter().cloned());
    out.push(Fixture {
        name: "pole (fast car first)".into(),
        track: t.clone(),
        designs: pole,
        watch: 0,
    });
    // Reversed grid: all eight by pace, slowest on pole.
    let mut all = with(&field, fast);
    let paces = par_map(&all, |d| solo_pace(d, r, &t));
    let mut keyed: Vec<(f64, Value)> = paces.into_iter().zip(all.drain(..)).collect();
    keyed.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.push(Fixture {
        name: "reversed grid (slowest first)".into(),
        track: t,
        designs: keyed.into_iter().map(|k| k.1).collect(),
        watch: 7,
    });
    out
}

fn race_cars(designs: &[Value]) -> Vec<RaceCar> {
    designs
        .iter()
        .enumerate()
        .map(|(i, d)| RaceCar {
            car_id: format!("car{}", i + 1),
            name: format!("Car {}", i + 1),
            design: design(d),
            model: None,
            harness: None,
            penalty_s: None,
        })
        .collect()
}

struct Counted {
    d: Driver,
    log: Rc<RefCell<u32>>,
    seen: u32,
}

impl RaceDriver for Counted {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let c = self.d.control(input);
        let (_, done, _) = self.d.courtesy_debug();
        *self.log.borrow_mut() += done - self.seen;
        self.seen = done;
        c
    }
    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.d, track, s_m)
    }
    fn planned_lap_s(&self) -> f64 {
        self.d.planned_lap_s()
    }
}

#[derive(Default, Clone, Copy)]
struct RaceStats {
    races: u32,
    finished: u32,
    retired: u32,
    gained: u32,
    held: u32,
    contacts: u32,
    penalties: u32,
    yields: u32,
}

fn race_once(f: &Fixture, r: &Ruleset, seed: u32, rule: bool) -> (RaceResponse, u32) {
    let req = RaceRequest {
        cars: race_cars(&f.designs),
        ruleset: r.clone(),
        track: f.track.clone(),
        laps: 10,
        seed,
        contact: true,
        record_replay: false,
    };
    let log = Rc::new(RefCell::new(0u32));
    let courtesy = if rule {
        Some(sim_core::driver::Courtesy::STANDARD)
    } else {
        None
    };
    let resp = run_race_with(&req, &mut |_, spec, track, seed, line| {
        Box::new(Counted {
            d: Driver::with_line(spec, track, line, seed).with_courtesy(courtesy),
            log: log.clone(),
            seen: 0,
        })
    })
    .unwrap();
    let y = *log.borrow();
    (resp, y)
}

fn tally(f: &Fixture, results: &[(RaceResponse, u32)]) -> RaceStats {
    let mut s = RaceStats::default();
    let id = format!("car{}", f.watch + 1);
    for (resp, y) in results {
        s.races += 1;
        let dnf = resp
            .result
            .classification
            .iter()
            .filter(|c| c.status == RunStatus::Dnf)
            .count() as u32;
        s.retired += dnf;
        if dnf == 0 {
            s.finished += 1;
        }
        let pos = resp
            .result
            .classification
            .iter()
            .find(|c| c.car_id == id)
            .map_or(99, |c| c.position);
        let start = f.watch as u32 + 1;
        if pos < start {
            s.gained += 1;
        }
        if pos <= start {
            s.held += 1;
        }
        s.contacts += resp
            .result
            .incidents
            .iter()
            .filter(|i| i.kind == IncidentType::Contact)
            .count() as u32;
        s.penalties += resp
            .result
            .incidents
            .iter()
            .filter(|i| i.kind == IncidentType::TrackLimits)
            .count() as u32;
        s.yields += y;
    }
    s
}

fn run_fixtures(fx: &[Fixture], r: &Ruleset, seeds: u32) {
    let jobs: Vec<(usize, u32, bool)> = (0..fx.len())
        .flat_map(|f| (0..seeds).flat_map(move |s| [(f, s, true), (f, s, false)]))
        .collect();
    let done = AtomicUsize::new(0);
    let total = jobs.len();
    let results = par_map(&jobs, |&(f, s, rule)| {
        let out = race_once(&fx[f], r, s, rule);
        let k = done.fetch_add(1, Ordering::Relaxed) + 1;
        if k % 50 == 0 {
            eprintln!("  {k}/{total} races");
        }
        out
    });
    println!(
        "| fixture | gain on | gain off | held on (pole) | all finished on | off | retirements on | off | contacts/race on | off | penalties/race on | off | yields/race on |"
    );
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (k, f) in fx.iter().enumerate() {
        let on: Vec<(RaceResponse, u32)> = jobs
            .iter()
            .zip(&results)
            .filter(|((fi, _, rule), _)| *fi == k && *rule)
            .map(|(_, r)| r.clone())
            .collect();
        let off: Vec<(RaceResponse, u32)> = jobs
            .iter()
            .zip(&results)
            .filter(|((fi, _, rule), _)| *fi == k && !*rule)
            .map(|(_, r)| r.clone())
            .collect();
        let (a, b) = (tally(f, &on), tally(f, &off));
        let p = |x: u32, n: u32| 100.0 * f64::from(x) / f64::from(n.max(1));
        let q = |x: u32, n: u32| f64::from(x) / f64::from(n.max(1));
        println!(
            "| {} | {:.0}% | {:.0}% | {:.0}% | {}/{} | {}/{} | {} | {} | {:.2} | {:.2} | {:.2} | {:.2} | {:.2} |",
            f.name,
            p(a.gained, a.races),
            p(b.gained, b.races),
            p(a.held, a.races),
            a.finished,
            a.races,
            b.finished,
            b.races,
            a.retired,
            b.retired,
            q(a.contacts, a.races),
            q(b.contacts, b.races),
            q(a.penalties, a.races),
            q(b.penalties, b.races),
            q(a.yields, a.races),
        );
    }
}

fn cmd_fixtures(r: &Ruleset) {
    for f in fixtures(r).iter().chain(controls(r).iter()) {
        let tm = TrackModel::new(&f.track).unwrap();
        let laps: Vec<f64> = f.designs.iter().map(|d| lap_of(d, r, &tm)).collect();
        let plans: Vec<f64> = f.designs.iter().map(|d| planned_of(d, r, &tm)).collect();
        let mean = laps.iter().sum::<f64>() / laps.len() as f64;
        // Measured pace: mean of flying laps 2-10 of a solo 10-lap run (tire wear included).
        let solo: Vec<f64> = par_map(&f.designs, |d| {
            let req = TimeTrialRequest {
                design: design(d),
                ruleset: r.clone(),
                track: f.track.clone(),
                laps: 10,
                seed: 1,
                record_replay: false,
                car_id: "car".to_owned(),
                name: None,
            };
            let tel = api::run_time_trial(&req).unwrap().telemetry;
            let fl: Vec<f64> = tel.laps.iter().skip(1).map(|l| l.time_s).collect();
            fl.iter().sum::<f64>() / fl.len().max(1) as f64
        });
        let watched = solo[f.watch];
        let others: Vec<f64> = solo
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != f.watch)
            .map(|(_, v)| *v)
            .collect();
        let field_mean = others.iter().sum::<f64>() / others.len().max(1) as f64;
        let quickest_other = others.iter().copied().fold(f64::INFINITY, f64::min);
        println!(
            "## {}: watched car{} solo {:.3} s, {:+.2}% vs field mean, {:+.2}% vs quickest other",
            f.name,
            f.watch + 1,
            watched,
            pct(watched, field_mean),
            pct(watched, quickest_other)
        );
        for (i, d) in f.designs.iter().enumerate() {
            let (ok, cost, err) = validation(d, r);
            println!(
                "  car{} legal {ok} cost {cost:.1} theo {:.3} ({:+.2}% vs mean) planned {:.3} solo {:.3} {} {}",
                i + 1,
                laps[i],
                pct(laps[i], mean),
                plans[i],
                solo[i],
                short(d),
                err
            );
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| args.get(i).cloned().unwrap_or_default();
    let r = ruleset();
    match arg(0).as_str() {
        "ref10" => cmd_ref10(),
        "random" => cmd_random(
            arg(1).parse().unwrap_or(300),
            arg(2).parse().unwrap_or(2026),
        ),
        "generated" => cmd_generated(arg(1).parse().unwrap_or(40)),
        "widest" => cmd_widest(),
        "one" => {
            let t = run_tt(
                &named(&arg(1)),
                &r,
                &named_track(&arg(2)),
                arg(3).parse().unwrap_or(3),
                7,
            );
            println!(
                "finished {} laps {} unclean {} wheel-off {} first {:?} clearance {:.2} at {:.0} best {:+.2}% total {:.3} [{}]",
                t.finished,
                t.laps,
                t.unclean,
                t.wheel_off,
                t.first_off_s,
                t.clearance.0,
                t.clearance.1,
                pct(t.best.unwrap_or(f64::NAN), t.theo),
                t.total,
                t.detail
            );
        }
        "plantime" => {
            // Wall time of building one driver (racing line and both profiles), for cost only.
            for name in TRACK_NAMES {
                let tm = TrackModel::new(&track(name)).unwrap();
                let sp = spec(&reference(), &r);
                let t0 = std::time::Instant::now();
                for _ in 0..5 {
                    let _ = Driver::new(&sp, &tm, 0);
                }
                println!(
                    "{name}: Driver::new {:.1} ms",
                    t0.elapsed().as_secs_f64() * 200.0
                );
            }
        }
        "dump" => {
            let designs = random_designs(
                arg(2).parse().unwrap_or(2026),
                arg(1).parse().unwrap_or(300),
                &r,
            );
            let i: usize = arg(3).parse().unwrap();
            println!("{}", serde_json::to_string_pretty(&designs[i]).unwrap());
        }
        "fixtures" => cmd_fixtures(&r),
        "race" => {
            let seeds = arg(1).parse().unwrap_or(50);
            let filter = arg(2);
            let fx: Vec<Fixture> = fixtures(&r)
                .into_iter()
                .filter(|f| filter.is_empty() || f.name.contains(&filter))
                .collect();
            run_fixtures(&fx, &r, seeds);
        }
        "controls" => {
            let seeds = arg(1).parse().unwrap_or(50);
            let filter = arg(2);
            let fx: Vec<Fixture> = controls(&r)
                .into_iter()
                .filter(|f| filter.is_empty() || f.name.contains(&filter))
                .collect();
            run_fixtures(&fx, &r, seeds);
        }
        "trace" => cmd_trace(
            &arg(1),
            &arg(2),
            arg(3).parse().unwrap_or(3),
            arg(4).parse().unwrap_or(0.0),
            arg(5).parse().unwrap_or(f64::INFINITY),
            arg(6).parse().unwrap_or(24),
        ),
        "optimism" => cmd_optimism(
            arg(1).parse().unwrap_or(300),
            arg(2).parse().unwrap_or(2026),
        ),
        "laps" => cmd_laps(&arg(1), &args[2..]),
        "roll" => {
            let values: Vec<f64> = args.iter().skip(2).filter_map(|v| v.parse().ok()).collect();
            cmd_roll(&arg(1), &values);
        }
        other => eprintln!("unknown command {other:?}; see the module docs"),
    }
}
