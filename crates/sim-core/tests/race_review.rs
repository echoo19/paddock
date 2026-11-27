#![allow(clippy::disallowed_methods)] // Test-side checks need not match WASM bit for bit.
//! Regressions for the race review (docs/reviews/12-sim-race.md): timing along the physical
//! path, scoring frozen at the flag, who wins, sectors from the back of the grid, replay
//! bodies, the all-DNF gap, top speed after contact, and leaving contact at the flag.

mod common;

use serde_json::{Value, json};
use sim_core::race::contact::{self, Body, Exits, Path, Solver};
use sim_core::race::run_race;
use sim_core::replay::CarRecorder;
use sim_core::{
    CarState, Design, RaceCar, RaceRequest, ReplayEventType, Ruleset, RunStatus, Track, TrackModel,
};

use common::read_repo_json;

fn rules() -> Ruleset {
    serde_json::from_value(read_repo_json("rules/paddock-gt-v1.json")).unwrap()
}

fn design(name: &str) -> Design {
    serde_json::from_value(read_repo_json(&format!(
        "schemas/examples/design.{name}.json"
    )))
    .unwrap()
}

fn public_track(name: &str) -> Track {
    serde_json::from_value(read_repo_json(&format!("tracks/{name}.json"))).unwrap()
}

fn car(id: &str, design: Design) -> RaceCar {
    RaceCar {
        car_id: id.into(),
        name: id.into(),
        design,
        model: None,
        harness: None,
        penalty_s: None,
    }
}

/// A grid recorder `behind` m short of the start line of Copper Quay, and the line's heading.
fn near_the_line(behind: f64) -> (TrackModel, CarRecorder, [f64; 2], [f64; 2]) {
    let track = TrackModel::new(&public_track("copper-quay")).unwrap();
    let start = track.point_at(0.0);
    let dir = [start.heading.cos(), start.heading.sin()];
    let p = [start.x - behind * dir[0], start.y - behind * dir[1]];
    let rec = CarRecorder::on_grid(0, &track, p[0], p[1], behind);
    (track, rec, p, dir)
}

fn reference_car_at(p: [f64; 2], heading: f64) -> CarState {
    let spec = sim_core::CarSpec::new(&design("reference"), &rules()).unwrap();
    CarState::new(&spec, p[0], p[1], heading, 0.0)
}

#[test]
fn a_push_over_the_line_is_timed_after_the_contact() {
    // Stopped 2 cm short; contact at 3/4 of the step pushes it 4 cm over the line by the end.
    let (track, mut rec, p, dir) = near_the_line(0.02);
    let heading = dir[1].atan2(dir[0]);
    let end = [p[0] + 0.04 * dir[0], p[1] + 0.04 * dir[1]];
    let car = reference_car_at(end, heading);
    let (t0, t1) = (1.0, 1.0 + 1.0 / 240.0);
    let t_contact = t0 + 0.75 / 240.0;
    let mut events = Vec::new();
    rec.after_step_path(
        &track,
        &car,
        &Default::default(),
        t0,
        t1,
        &[(t_contact, p)],
        false,
        &mut events,
    );
    let crossed = rec.take_first_crossing().expect("crossed");
    assert!(
        crossed > t_contact && crossed < t1,
        "crossing at {crossed}, contact at {t_contact}"
    );
    // The old way: one straight segment to the pushed pose, timed before the contact.
    let (track, mut rec, _, _) = near_the_line(0.02);
    rec.after_step(&track, &car, &Default::default(), t0, t1, &mut events);
    assert!(rec.take_first_crossing().expect("crossed") < t_contact);
}

#[test]
fn a_crossing_pushed_back_still_counts() {
    // Crosses 3 cm under its own motion by mid-step, is pushed back 5 cm by the end.
    let (track, mut rec, p, dir) = near_the_line(0.01);
    let heading = dir[1].atan2(dir[0]);
    let over = [p[0] + 0.04 * dir[0], p[1] + 0.04 * dir[1]];
    let back = [over[0] - 0.05 * dir[0], over[1] - 0.05 * dir[1]];
    let car = reference_car_at(back, heading);
    let (t0, t1) = (1.0, 1.0 + 1.0 / 240.0);
    let t_contact = t0 + 0.5 / 240.0;
    let mut events = Vec::new();
    rec.after_step_path(
        &track,
        &car,
        &Default::default(),
        t0,
        t1,
        &[(t_contact, over)],
        false,
        &mut events,
    );
    let crossed = rec.take_first_crossing().expect("the crossing counts");
    assert!(crossed > t0 && crossed < t_contact, "{crossed}");
}

/// Leaves contact when its path crosses x = 0.
struct LineAtZero;

impl Exits for LineAtZero {
    fn exit_time(&mut self, i: usize, path: &Path<'_>) -> Option<f64> {
        if i != 0 {
            return None;
        }
        let mut points = vec![(0.0, path.start)];
        points.extend_from_slice(path.waypoints);
        points.push((1.0, path.end));
        points.windows(2).find_map(|w| {
            let ((ta, a), (tb, b)) = (w[0], w[1]);
            (a[0] < 0.0 && b[0] >= 0.0).then(|| ta + (tb - ta) * (-a[0] / (b[0] - a[0])))
        })
    }

    fn exit(&mut self, i: usize, _: f64) -> bool {
        i == 0
    }
}

#[test]
fn a_car_that_takes_the_flag_inside_a_step_is_out_of_contact_from_then_on() {
    let dt = 1.0 / 240.0;
    let body = |x: f64, vx: f64| {
        Some(
            Body {
                x,
                front: 2.2,
                rear: 2.1,
                half_width: 1.0,
                vx,
                mass: 680.0,
                inertia: 820.0,
                ..Body::default()
            }
            .with_heading(0.0),
        )
    };
    // Car 0 crosses x = 0 a quarter into the step; car 1, behind and faster, would reach its
    // tail at about half the step.
    let bodies = vec![
        body(-0.25 * 0.05, 12.0),
        body(-4.3 - 0.06, 12.0 + 0.06 / (0.5 * dt)),
    ];
    let mut solver = Solver::new();
    solver.run(&bodies, dt, 0.2, 0.3, true, &mut LineAtZero);
    assert!(solver.touches().is_empty(), "{:?}", solver.touches());
    // Without the flag they touch.
    let mut solver = Solver::new();
    solver.run(&bodies, dt, 0.2, 0.3, true, &mut contact::NoExits);
    assert_eq!(solver.touches().len(), 1);
}

/// Long Reach starting at control point 18.
fn rotated_long_reach() -> Track {
    let mut track = public_track("long-reach");
    track.control_points.rotate_left(18);
    track.id = "long-reach-18".into();
    track
}

#[test]
fn no_penalty_is_charged_after_the_flag() {
    let req = RaceRequest {
        cars: vec![
            car("ref", design("reference")),
            car("min", design("minimal")),
        ],
        ruleset: rules(),
        track: rotated_long_reach(),
        laps: 1,
        seed: 3,
        contact: false,
        record_replay: true,
    };
    let r = run_race(&req).unwrap();
    let replay = r.replay.as_ref().unwrap();
    for (i, c) in replay.cars.iter().enumerate() {
        let class = r
            .result
            .classification
            .iter()
            .find(|x| x.car_id == c.car_id)
            .unwrap();
        if let Some(f) = replay
            .events
            .iter()
            .find(|e| e.kind == ReplayEventType::Finish && e.car as usize == i)
        {
            assert!(
                (f.time_s.unwrap() - class.total_time_s).abs() < 1e-3,
                "{}: finish {:?} vs classified {} (penalty {:?})",
                c.car_id,
                f.time_s,
                class.total_time_s,
                class.penalty_s
            );
            // No penalty event for this car after its finish.
            assert!(
                !replay
                    .events
                    .iter()
                    .any(|e| e.kind == ReplayEventType::Penalty
                        && e.car as usize == i
                        && e.t_s > f.t_s),
                "{}: penalty after the flag",
                c.car_id
            );
        }
    }
}

/// The winner is classified P1, which counts penalties; the gaps are from P1.
fn check_winner(r: &sim_core::RaceResponse) {
    let replay = r.replay.as_ref().unwrap();
    let class = &r.result.classification;
    let p1 = &class[0];
    assert!(p1.gap_s.is_none());
    for c in &class[1..] {
        if c.laps_completed == p1.laps_completed {
            let gap = c.gap_s.expect("same lap: a gap");
            assert!(
                (c.total_time_s - p1.total_time_s - gap).abs() < 2e-3,
                "{c:?}"
            );
            assert!(gap >= 0.0);
        } else {
            assert!(c.gap_s.is_none(), "{c:?}");
        }
    }
    // The flag came out at the first finish on the road, and everyone else finished after it.
    let first = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish)
        .expect("a finish");
    assert_eq!(first.lap, Some(r.result.laps));
    for e in replay
        .events
        .iter()
        .filter(|e| e.kind == ReplayEventType::Finish)
    {
        assert!(e.t_s >= first.t_s);
    }
}

#[test]
fn a_penalised_first_finisher_is_classified_behind_the_winner() {
    // The review's case: Copper Quay, one lap, twelve reference cars, seed 8.
    let reference = design("reference");
    let req = RaceRequest {
        cars: (0..12)
            .map(|i| car(&format!("c{}", i + 1), reference.clone()))
            .collect(),
        ruleset: rules(),
        track: public_track("copper-quay"),
        laps: 1,
        seed: 8,
        contact: true,
        record_replay: true,
    };
    let r = run_race(&req).unwrap();
    check_winner(&r);
    let replay = r.replay.as_ref().unwrap();
    let first = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish)
        .unwrap();
    let road = &replay.cars[first.car as usize].car_id;
    let p1 = &r.result.classification[0];
    eprintln!(
        "first on the road {road} at {:.3}; P1 {} {:.3}",
        first.t_s, p1.car_id, p1.total_time_s
    );
    // A deterministic version: a two-car ghost race where the car first over the line carries a
    // track-limits penalty and a slower car crosses less than that penalty later. How much
    // slower a given design is depends on the ruleset, so the clean car is the first of a ladder
    // of ever slower designs that gives the race this shape.
    let penalty = rules().components.environment.track_limits_penalty_s;
    let mut tried = Vec::new();
    let found = slower_designs().into_iter().find_map(|(label, slower)| {
        let req = RaceRequest {
            cars: vec![car("cutter", design("reference")), car("clean", slower)],
            ruleset: rules(),
            track: public_track("copper-quay"),
            laps: 1,
            seed: 1,
            contact: false,
            record_replay: true,
        };
        let r = sim_core::race::run_race_with(&req, &mut |i, spec, track, seed, line| {
            let driver = sim_core::driver::Driver::with_line(spec, track, line, seed);
            if i == 0 {
                Box::new(Cutter { driver })
            } else {
                Box::new(driver)
            }
        })
        .ok()?;
        let finish = |car: u32| {
            r.replay
                .as_ref()
                .unwrap()
                .events
                .iter()
                .find(|e| e.kind == ReplayEventType::Finish && e.car == car)
                .map(|e| e.t_s)
        };
        let behind = finish(1)
            .zip(finish(0))
            .map(|(clean, cutter)| clean - cutter);
        tried.push(format!("{label}: clean {behind:?} s behind"));
        // Clear of both ends, so rounding cannot decide the order.
        behind
            .is_some_and(|b| b > 0.05 && b < penalty - 0.05)
            .then_some((label, r))
    });
    let (label, r) = found.unwrap_or_else(|| {
        panic!("no slower design crossed less than {penalty} s behind the cutter: {tried:?}")
    });
    eprintln!("clean car: {label}");
    check_winner(&r);
    let replay = r.replay.as_ref().unwrap();
    let first = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish)
        .unwrap();
    let class = &r.result.classification;
    assert_eq!(
        replay.cars[first.car as usize].car_id, "cutter",
        "{class:?}"
    );
    assert_eq!(class[0].car_id, "clean", "{class:?}");
    let cutter = &class[1];
    assert_eq!(cutter.car_id, "cutter");
    assert_eq!(cutter.penalty_s, Some(penalty));
    assert!(cutter.gap_s.unwrap() > 0.0);
}

/// Designs slower than the reference, from a little to a lot, each with a label.
fn slower_designs() -> Vec<(String, Design)> {
    let mut out = Vec::new();
    for (tier, compound) in [
        (3, "hard"),
        (2, "medium"),
        (2, "hard"),
        (1, "medium"),
        (1, "hard"),
    ] {
        for rear_wing in [55.0, 75.0, 95.0] {
            let mut d = read_repo_json("schemas/examples/design.reference.json");
            d["powertrain"]["engine_tier"] = json!(tier);
            d["tires"]["compound"] = json!(compound);
            d["aero"]["rear_wing_pct"] = json!(rear_wing);
            out.push((
                format!("engine tier {tier}, {compound} tires, rear wing {rear_wing}"),
                serde_json::from_value(d).unwrap(),
            ));
        }
    }
    out
}

/// Where the cutter runs wide, m along the centerline.
const CUT: (f64, f64) = (700.0, 740.0);

/// The standard driver, but it runs wide with all four wheels off on one stretch: one
/// track-limits penalty, and little time lost.
struct Cutter {
    driver: sim_core::driver::Driver,
}

impl sim_core::race::RaceDriver for Cutter {
    fn control(&mut self, input: &sim_core::driver::DriverInput<'_>) -> sim_core::Controls {
        let mut c = self.driver.control(input);
        let p = input.position;
        let half = input.track.width_m() / 2.0;
        // On one stretch, put the whole car beyond the edge on the side it is already on.
        if p.s_m > CUT.0 && p.s_m < CUT.1 {
            let away = if p.offset_m < 0.0 { -1.0 } else { 1.0 };
            let target = away * (half + 2.0);
            c.steer = (0.15 * (target - p.offset_m) - 1.5 * p.heading_error_rad).clamp(-0.6, 0.6);
        }
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        sim_core::race::RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
}

/// A ring of the given length, 40 control points.
fn ring(length: f64) -> Track {
    let r = length / (2.0 * std::f64::consts::PI);
    let points: Vec<Value> = (0..40)
        .map(|k| {
            let a = k as f64 / 40.0 * 2.0 * std::f64::consts::PI;
            json!([r * a.cos(), r * a.sin()])
        })
        .collect();
    serde_json::from_value(json!({
        "id": "ring",
        "name": "Ring",
        "kind": "mixed",
        "width_m": 12,
        "control_points": points,
    }))
    .unwrap()
}

#[test]
fn the_back_of_the_grid_records_its_sectors_in_order() {
    let reference = design("reference");
    let req = RaceRequest {
        cars: (0..12)
            .map(|i| car(&format!("c{}", i + 1), reference.clone()))
            .collect(),
        ruleset: rules(),
        track: ring(194.77),
        laps: 1,
        seed: 7,
        contact: false,
        record_replay: true,
    };
    let r = run_race(&req).unwrap();
    let replay = r.replay.as_ref().unwrap();
    for c in 0..12u32 {
        let sectors: Vec<u8> = replay
            .events
            .iter()
            .filter(|e| e.kind == ReplayEventType::Sector && e.car == c && e.lap == Some(1))
            .map(|e| e.sector.unwrap())
            .collect();
        assert_eq!(
            sectors,
            vec![1, 2, 3],
            "car {c}: lap-one sectors {sectors:?}"
        );
    }
}

#[test]
fn race_replays_carry_bodies() {
    let req = RaceRequest {
        cars: vec![car("a", design("reference")), car("b", design("minimal"))],
        ruleset: rules(),
        track: public_track("copper-quay"),
        laps: 1,
        seed: 1,
        contact: true,
        record_replay: true,
    };
    let r = run_race(&req).unwrap();
    let replay = serde_json::to_value(r.replay.as_ref().unwrap()).unwrap();
    assert!(
        replay["cars"][0].get("body").is_some(),
        "no body in the replay"
    );
}

struct Parked;

impl sim_core::race::RaceDriver for Parked {
    fn control(&mut self, _: &sim_core::driver::DriverInput<'_>) -> sim_core::Controls {
        sim_core::Controls {
            throttle: 0.0,
            brake: 1.0,
            steer: 0.0,
        }
    }
    fn line_offset_m(&self, _: &TrackModel, _: f64) -> f64 {
        0.0
    }
}

#[test]
fn an_all_dnf_race_has_no_winner_and_no_gap() {
    let req = RaceRequest {
        cars: vec![car("a", design("minimal")), car("b", design("minimal"))],
        ruleset: rules(),
        track: public_track("copper-quay"),
        laps: 1,
        seed: 1,
        contact: true,
        record_replay: false,
    };
    let r = sim_core::race::run_race_with(&req, &mut |_, _, _, _, _| Box::new(Parked)).unwrap();
    for c in &r.result.classification {
        assert_eq!(c.laps_completed, 0);
        assert_eq!(c.status, RunStatus::Dnf);
        assert!(c.gap_s.is_none(), "{c:?}");
    }
}

/// Car 0 sits on the grid; car 1 floors it into its gearbox.
struct Rammer;

impl sim_core::race::RaceDriver for Rammer {
    fn control(&mut self, input: &sim_core::driver::DriverInput<'_>) -> sim_core::Controls {
        let p = input.position;
        let target = input
            .nearby
            .first()
            .map_or(p.offset_m, |o| input.track.project(o.x, o.y).offset_m);
        sim_core::Controls {
            throttle: 1.0,
            brake: 0.0,
            steer: (0.3 * (target - p.offset_m) - 1.5 * p.heading_error_rad).clamp(-1.0, 1.0),
        }
    }
    fn line_offset_m(&self, _: &TrackModel, _: f64) -> f64 {
        0.0
    }
}

#[test]
fn top_speed_counts_the_push() {
    let req = RaceRequest {
        cars: vec![
            car("sitter", design("minimal")),
            car("rammer", design("reference")),
        ],
        ruleset: rules(),
        track: public_track("long-reach"),
        laps: 1,
        seed: 1,
        contact: true,
        record_replay: true,
    };
    let r = sim_core::race::run_race_with(&req, &mut |i, _, _, _, _| {
        if i == 0 {
            Box::new(Parked)
        } else {
            Box::new(Rammer)
        }
    })
    .unwrap();
    let replay = r.replay.as_ref().unwrap();
    let frame_max = replay.frames[0].chunks(12).map(|f| f[3]).max().unwrap();
    let class = r
        .result
        .classification
        .iter()
        .find(|c| c.car_id == "sitter")
        .unwrap();
    eprintln!(
        "sitter: replay max {} cm/s, classified {} km/h",
        frame_max, class.top_speed_kph
    );
    assert!(
        f64::from(frame_max) / 100.0 * 3.6 <= class.top_speed_kph + 0.05,
        "replay {} km/h above the classified top speed {}",
        f64::from(frame_max) / 100.0 * 3.6,
        class.top_speed_kph
    );
}
