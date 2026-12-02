//! Track limits on time trials (PHYSICS.md section 10), driven by a path follower through
//! `time_trial::run_with_controller`. Each scenario is checked against the car's own positions
//! projected onto the centerline here.

mod common;

use common::timing::{Path, Pursuit, plateau, rounded_rectangle};
use common::{base_design, car_spec, rules_typed, typed_design};
use serde_json::Value;
use sim_core::time_trial::{Controller, run_with_controller};
use sim_core::{TimeTrialRequest, Track, TrackModel};

const V: f64 = 15.0;
const PENALTY_S: f64 = 5.0;

struct Outcome {
    telemetry: Value,
    events: Vec<Value>,
    /// (t, |offset|, progress) per replay frame.
    frames: Vec<(f64, f64, f64)>,
}

fn run(track: &Track, path: &Path, laps: u32) -> Outcome {
    run_with_look(track, path, laps, (5.0, 0.4))
}

fn run_with_look(track: &Track, path: &Path, laps: u32, look: (f64, f64)) -> Outcome {
    let design = base_design();
    let request = TimeTrialRequest {
        design: typed_design(&design),
        ruleset: rules_typed(),
        track: track.clone(),
        laps,
        seed: 1,
        record_replay: true,
        car_id: "qa".to_owned(),
        name: None,
    };
    let response = run_with_controller(&request, &mut |_spec, _track, _seed| -> Controller<'_> {
        let mut pursuit = Pursuit::new(path).with_lookahead(look.0, look.1);
        Box::new(move |input| pursuit.control(input.car, input.spec, V))
    })
    .expect("time trial runs");
    let model = TrackModel::new(track).expect("track");
    let replay = serde_json::to_value(response.replay.expect("replay")).expect("replay json");
    let telemetry = serde_json::to_value(&response.telemetry).expect("telemetry json");
    assert_eq!(replay["hash"], telemetry["replay_hash"]);
    let dt = replay["dt_s"].as_f64().expect("dt");
    let length = model.length_m();
    let frames = replay["frames"][0]
        .as_array()
        .expect("frames")
        .chunks(12)
        .enumerate()
        .map(|(k, f)| {
            let n = |i: usize| f[i].as_f64().expect("int");
            let p = model.project(n(0) / 100.0, n(1) / 100.0);
            (
                k as f64 * dt,
                p.offset_m.abs(),
                n(8) * length + n(9) / 100.0,
            )
        })
        .collect();
    let events = replay["events"].as_array().expect("events").clone();
    Outcome {
        telemetry,
        events,
        frames,
    }
}

fn incidents<'a>(t: &'a Value, kind: &str) -> Vec<&'a Value> {
    t["incidents"]
        .as_array()
        .expect("incidents")
        .iter()
        .filter(|i| i["type"] == kind)
        .collect()
}

fn events<'a>(o: &'a Outcome, kind: &str) -> Vec<&'a Value> {
    o.events.iter().filter(|e| e["type"] == kind).collect()
}

fn lap_times(t: &Value) -> Vec<f64> {
    t["laps"]
        .as_array()
        .expect("laps")
        .iter()
        .map(|l| l["time_s"].as_f64().expect("time"))
        .collect()
}

fn lap_penalty(t: &Value, lap: usize) -> f64 {
    t["laps"][lap - 1]["penalty_s"].as_f64().unwrap_or(0.0)
}

fn f(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a number: {v}"))
}

/// A path along the centerline for `laps + 0.5` laps with `offset(s)` (positive right).
fn path_with(model: &TrackModel, laps: f64, offset: impl Fn(f64) -> f64) -> Path {
    let mut path = Path::default();
    path.centerline(model, 0.0, (laps + 0.5) * model.length_m(), offset);
    path
}

fn halves(model: &TrackModel) -> (f64, f64) {
    let spec = car_spec(&base_design());
    (spec.track_width_m / 2.0, model.width_m() / 2.0)
}

#[test]
fn one_excursion_with_all_four_wheels_off_costs_exactly_one_penalty() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let (half_car, half_road) = halves(&model);
    let length = model.length_m();
    // Lap 2, start straight: 2 m beyond the limit and back (gates reach 10 m past the edge).
    let target = half_road + half_car + 2.0;
    let path = path_with(&model, 3.0, |s| {
        -target
            * plateau(
                s,
                length + 40.0,
                length + 70.0,
                length + 150.0,
                length + 180.0,
            )
    });
    let o = run(&track, &path, 3);
    let t = &o.telemetry;
    let limit = half_road + half_car;
    let worst = o.frames.iter().map(|f| f.1).fold(0.0, f64::max);
    let beyond: Vec<f64> = o
        .frames
        .iter()
        .filter(|f| f.1 > limit)
        .map(|f| f.0)
        .collect();
    let laps = lap_times(t);
    println!(
        "One excursion: max offset {worst:.2} m (limit {limit:.3}), beyond the limit {:.2} s to \
         {:.2} s; laps {laps:?}, lap penalties {:?}, penalty_s {}, total {}, best {}",
        beyond.first().copied().unwrap_or(f64::NAN),
        beyond.last().copied().unwrap_or(f64::NAN),
        (1..=laps.len())
            .map(|l| lap_penalty(t, l))
            .collect::<Vec<_>>(),
        t["penalty_s"],
        t["total_time_s"],
        t["best_lap_s"]
    );
    assert!(worst > limit + 1.0, "the car never went fully off");
    assert!(
        beyond.windows(2).all(|w| w[1] - w[0] < 0.051),
        "one continuous excursion"
    );
    assert_eq!(t["status"], "finished");
    assert_eq!(t["laps_completed"], 3);
    let tl = incidents(t, "track_limits");
    assert_eq!(tl.len(), 1, "one track_limits incident: {tl:?}");
    assert_eq!(tl[0]["lap"], 2);
    assert!((f(&t["penalty_s"]) - PENALTY_S).abs() < 1e-9);
    assert!((lap_penalty(t, 2) - PENALTY_S).abs() < 1e-9);
    assert_eq!(lap_penalty(t, 1), 0.0);
    assert_eq!(lap_penalty(t, 3), 0.0);
    let sum: f64 = laps.iter().sum();
    assert!(
        (f(&t["total_time_s"]) - (sum + PENALTY_S)).abs() < 0.003,
        "total is time on track plus the penalty"
    );
    // Lap 1 has the standing start, so lap 3 is best.
    assert!((f(&t["best_lap_s"]) - laps[2]).abs() < 1e-9);
    assert!(
        laps[1] < laps[0],
        "lap 2 on track is quicker than the standing lap 1"
    );
    assert_eq!(t["trace"]["lap"], 3);
    // The penalty lands at the first gate passed back within the limits.
    let pe = events(&o, "penalty");
    assert_eq!(pe.len(), 1);
    assert_eq!(pe[0]["lap"], 2);
    assert!((f(&pe[0]["time_s"]) - PENALTY_S).abs() < 1e-9);
    let back = beyond.last().copied().expect("excursion") + 0.05;
    let at = f(&pe[0]["t_s"]);
    assert!(
        at >= back - 0.06 && at <= back + 1.5,
        "penalty event at {at} s, car back within the limits at {back} s"
    );
    assert!(
        events(&o, "fastest_lap").iter().all(|e| e["lap"] != 2),
        "no fastest_lap event for a flagged lap"
    );
}

#[test]
fn two_wheels_off_costs_nothing() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let (half_car, half_road) = halves(&model);
    let length = model.length_m();
    // Centre 0.35 m beyond the edge, inner wheels 0.5 m inside it.
    let target = half_road + half_car - 0.5;
    let path = path_with(&model, 3.0, |s| {
        -target
            * plateau(
                s,
                length + 40.0,
                length + 70.0,
                length + 150.0,
                length + 180.0,
            )
    });
    let o = run(&track, &path, 3);
    let t = &o.telemetry;
    let worst = o.frames.iter().map(|f| f.1).fold(0.0, f64::max);
    println!(
        "Two wheels off: max offset {worst:.3} m (edge {half_road}, limit {:.3}); incidents {}",
        half_road + half_car,
        t["incidents"]
    );
    assert!(worst > half_road + 0.1, "the centre went beyond the edge");
    assert!(
        worst < half_road + half_car - 0.1,
        "the scenario must keep two wheels on"
    );
    assert_eq!(t["status"], "finished");
    assert_eq!(t["laps_completed"], 3);
    assert!(!incidents(t, "off_track").is_empty(), "off_track reported");
    assert!(incidents(t, "track_limits").is_empty());
    assert!(t.get("penalty_s").is_none());
    assert!((1..=3).all(|l| lap_penalty(t, l) == 0.0));
    assert!(events(&o, "penalty").is_empty());
    let laps = lap_times(t);
    let best = laps.iter().copied().fold(f64::INFINITY, f64::min);
    assert!((f(&t["best_lap_s"]) - best).abs() < 1e-9);
    assert!((f(&t["total_time_s"]) - laps.iter().sum::<f64>()).abs() < 0.003);
}

#[test]
fn going_around_a_gate_earns_no_progress_and_the_car_retires() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let (_, half_road) = halves(&model);
    let length = model.length_m();
    // Lap 2: 20 m off, beyond the gates' 10 m run-off. The follower never goes back.
    let target = half_road + 14.0;
    let path = path_with(&model, 3.0, |s| {
        -target
            * plateau(
                s,
                length + 40.0,
                length + 80.0,
                length + 120.0,
                length + 160.0,
            )
    });
    let o = run(&track, &path, 3);
    let t = &o.telemetry;
    let laps = lap_times(t);
    let retire = events(&o, "retire");
    let missed: Vec<&Value> = incidents(t, "off_track")
        .into_iter()
        .filter(|i| i["detail"].as_str().is_some_and(|d| d.contains("gate")))
        .collect();
    println!(
        "Around a gate: status {}, laps {laps:?}, penalty {}, total {}, retire {:?}, missed-gate \
         incidents {}",
        t["status"],
        t["penalty_s"],
        t["total_time_s"],
        retire.first().map(|e| &e["t_s"]),
        missed.len()
    );
    assert_eq!(t["status"], "dnf");
    assert_eq!(t["laps_completed"], 1);
    assert_eq!(retire.len(), 1);
    assert!(!missed.is_empty(), "a missed-gate incident names the gate");
    assert_eq!(missed[0]["lap"], 2);
    // The no-progress rule fires 20 s after progress last grew by 1 m. Find that time from
    // the 20 Hz frames, interpolated.
    let t_ret = f(&retire[0]["t_s"]);
    let final_progress = o.frames.iter().map(|fr| fr.2).fold(0.0, f64::max);
    let last_metre = o
        .frames
        .windows(2)
        .find(|w| w[1].2 > final_progress - 1.0)
        .map(|w| {
            let (a, b) = (w[0], w[1]);
            a.0 + (b.0 - a.0) * ((final_progress - 1.0 - a.2) / (b.2 - a.2)).clamp(0.0, 1.0)
        })
        .expect("progress");
    println!(
        "  progress froze at {final_progress:.2} m; last metre reached at {last_metre:.3} s; \
         retired at {t_ret:.3} s ({:.3} s later)",
        t_ret - last_metre
    );
    assert!(
        (t_ret - (last_metre + 20.0)).abs() < 0.06,
        "retired {t_ret} s, 20 s after the last metre of progress would be {} s",
        last_metre + 20.0
    );
    let progress_s = final_progress - length;
    let missed_s = f(&missed[0]["s_m"]);
    assert!(
        progress_s <= missed_s + 0.01,
        "progress {progress_s} m into lap 2 is past the missed gate at {missed_s} m"
    );
    // The open excursion is charged at retirement to the uncompleted lap 2.
    assert!((f(&t["penalty_s"]) - PENALTY_S).abs() < 1e-9);
    assert_eq!(lap_penalty(t, 1), 0.0);
    assert!((f(&t["total_time_s"]) - (laps[0] + PENALTY_S)).abs() < 0.002);
    assert_eq!(incidents(t, "track_limits").len(), 1);
}

#[test]
fn a_corner_cut_inside_the_gates_is_penalised_and_never_pays() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let (half_car, half_road) = halves(&model);
    let length = model.length_m();
    let corner_spans: Vec<(f64, f64)> = [
        ((310.0, 0.0), (350.0, 40.0)),
        ((350.0, 210.0), (310.0, 250.0)),
        ((-110.0, 250.0), (-150.0, 210.0)),
        ((-150.0, 40.0), (-110.0, 0.0)),
    ]
    .iter()
    .map(|&(a, b)| (model.project(a.0, a.1).s_m, model.project(b.0, b.1).s_m))
    .collect();
    let on_lap2_corners = |s: f64, depth: f64| {
        corner_spans
            .iter()
            .map(|&(a, b)| {
                let (a, b) = (length + a, length + b);
                depth * plateau(s, a - 25.0, a, b, b + 25.0)
            })
            .fold(0.0, f64::max)
    };
    // Cut: centre 0.4 m beyond the limit, still inside the gates' 1.125 m reach for this car.
    // Legal: inner wheels 0.2 m inside the edge.
    let cut_depth = half_road + half_car + 0.4;
    let legal_depth = half_road - half_car - 0.2;
    let short = (2.0, 0.15);
    let cut = run_with_look(
        &track,
        &path_with(&model, 3.0, |s| on_lap2_corners(s, cut_depth)),
        3,
        short,
    );
    let legal = run_with_look(
        &track,
        &path_with(&model, 3.0, |s| on_lap2_corners(s, legal_depth)),
        3,
        short,
    );
    let (tc, tl) = (&cut.telemetry, &legal.telemetry);
    let (lc, ll) = (lap_times(tc), lap_times(tl));
    let pen2 = lap_penalty(tc, 2);
    let worst_cut = cut.frames.iter().map(|f| f.1).fold(0.0, f64::max);
    let worst_legal = legal.frames.iter().map(|f| f.1).fold(0.0, f64::max);
    println!(
        "Corner cut: lap 2 {:.3} s + {pen2} s penalty vs legal inside line {:.3} s (max offset \
         cut {worst_cut:.2} m, legal {worst_legal:.2} m, limit {:.3} m); track_limits incidents {}",
        lc[1],
        ll[1],
        half_road + half_car,
        incidents(tc, "track_limits").len()
    );
    assert!(worst_cut > half_road + half_car + 0.1);
    assert!(
        worst_cut < half_road + 2.0,
        "the cut must stay inside the gates' 2 m reach"
    );
    assert!(worst_legal < half_road + half_car - 0.3);
    assert_eq!(tc["laps_completed"], 3, "every gate was passed");
    assert_eq!(tl["laps_completed"], 3);
    assert!(incidents(tl, "track_limits").is_empty());
    assert_eq!(incidents(tc, "track_limits").len(), 4);
    assert!((pen2 - 4.0 * PENALTY_S).abs() < 1e-9);
    assert!((f(&tc["penalty_s"]) - 4.0 * PENALTY_S).abs() < 1e-9);
    assert!(lc[1] < ll[1], "the cut lap should be quicker on track");
    assert!(lc[1] + pen2 > ll[1], "the cut paid off");
    assert!(
        (f(&tc["best_lap_s"]) - lc[2]).abs() < 1e-9,
        "the cut lap is not the best"
    );
}
