#![allow(clippy::disallowed_methods)] // Test-side checks need not match WASM bit for bit.
//! Races: determinism, schema validity, the grid, the finish rule and classification, contact,
//! slipstream, the nearby list, parking and retirement, and a property test over random grids
//! of random designs on generated tracks.

mod common;

use std::cell::RefCell;
use std::rc::Rc;

use serde_json::{Value, json};
use sim_core::driver::{Driver, DriverInput, NearbyCar, RacingLine};
use sim_core::race::contact::{self, Body};
use sim_core::race::{RaceDriver, grid, run_race, run_race_with};
use sim_core::rng::Rng;
use sim_core::{
    CarSpec, CarState, Controls, Design, IncidentType, RaceCar, RaceRequest, RaceResponse,
    ReplayEventType, Ruleset, RunStatus, Track, TrackModel, api, replay_flags,
    validate::validate_design,
};

use common::{SchemaSet, read_repo_json};

fn rules() -> Ruleset {
    serde_json::from_value(read_repo_json("rules/formula-a-v1.json")).unwrap()
}

fn reference() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

fn public_track(name: &str) -> Track {
    serde_json::from_value(read_repo_json(&format!("tracks/{name}.json"))).unwrap()
}

/// Variant `i` of the reference design: wings and final drive nudged.
fn variant(i: usize) -> Design {
    let mut d = reference();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    serde_json::from_value(d).unwrap()
}

fn cars(designs: Vec<Design>) -> Vec<RaceCar> {
    designs
        .into_iter()
        .enumerate()
        .map(|(i, design)| RaceCar {
            car_id: format!("car{}", i + 1),
            name: format!("Car {}", i + 1),
            design,
            model: None,
            harness: None,
        })
        .collect()
}

fn request(n: usize, track: Track, laps: u32, seed: u32, contact: bool) -> RaceRequest {
    RaceRequest {
        cars: cars((0..n).map(variant).collect()),
        ruleset: rules(),
        track,
        laps,
        seed,
        contact,
        record_replay: true,
    }
}

/// Frame `f` of car `c`: the 12 channels.
fn frame(r: &RaceResponse, c: usize, f: usize) -> [i32; 12] {
    let frames = &r.replay.as_ref().unwrap().frames[c];
    frames[f * 12..f * 12 + 12].try_into().unwrap()
}

fn frame_count(r: &RaceResponse) -> usize {
    r.replay.as_ref().unwrap().frame_count as usize
}

#[test]
fn the_same_request_gives_the_same_bytes_and_the_seed_changes_the_start() {
    let req = request(4, public_track("copper-quay"), 2, 5, true);
    let a = serde_json::to_string(&run_race(&req).unwrap()).unwrap();
    let b = serde_json::to_string(&run_race(&req).unwrap()).unwrap();
    assert_eq!(a, b);
    let other = run_race(&RaceRequest {
        seed: 6,
        ..req.clone()
    })
    .unwrap();
    let first: RaceResponse = serde_json::from_str(&a).unwrap();
    assert_ne!(other.result.replay_hash, first.result.replay_hash);
    // Neither hash depends on record_replay.
    let quiet = run_race(&RaceRequest {
        record_replay: false,
        ..req
    })
    .unwrap();
    assert!(quiet.replay.is_none());
    assert_eq!(quiet.result, first.result);
}

#[test]
fn results_and_replays_match_their_schemas() {
    let schemas = SchemaSet::load();
    for (track, contact) in [("copper-quay", true), ("long-reach", false)] {
        let r = run_race(&request(5, public_track(track), 2, 3, contact)).unwrap();
        let result = serde_json::to_value(&r.result).unwrap();
        schemas.validate("race-result", &result).unwrap();
        let replay = serde_json::to_value(r.replay.as_ref().unwrap()).unwrap();
        schemas.validate("replay", &replay).unwrap();
        let replay = r.replay.as_ref().unwrap();
        assert_eq!(replay.hash, r.result.replay_hash);
        assert_eq!(replay.cars.len(), 5);
        assert!(
            replay
                .frames
                .iter()
                .all(|f| f.len() == replay.frame_count as usize * 12)
        );
        // Events in time order, one start.
        assert!(replay.events.windows(2).all(|w| w[0].t_s <= w[1].t_s));
        assert_eq!(
            replay
                .events
                .iter()
                .filter(|e| e.kind == ReplayEventType::Start)
                .count(),
            1
        );
        // Every grid car starts behind the line: lap -1 in the first frame.
        for c in 0..5 {
            assert_eq!(frame(&r, c, 0)[8], -1, "car {c}");
        }
        // Overtake events agree with the classification.
        for c in &r.result.classification {
            let index = replay
                .cars
                .iter()
                .position(|x| x.car_id == c.car_id)
                .unwrap();
            let events = replay
                .events
                .iter()
                .filter(|e| e.kind == ReplayEventType::Overtake && e.car as usize == index)
                .count();
            assert_eq!(c.overtakes, Some(events as u32));
        }
        assert_eq!(r.result.contact, contact);
    }
}

/// The largest design the ruleset allows.
fn biggest() -> Design {
    let mut d = reference();
    d["chassis"]["wheelbase_m"] = json!(3.2);
    d["chassis"]["track_width_m"] = json!(2.0);
    d["tires"]["width"] = json!("wide");
    d["powertrain"]["engine_tier"] = json!(1);
    d["aero"]["front_wing_pct"] = json!(0);
    d["aero"]["rear_wing_pct"] = json!(0);
    let design: Design = serde_json::from_value(d).unwrap();
    CarSpec::new(&design, &rules()).expect("valid");
    design
}

/// A racing line: lateral offset at a distance along the centerline.
type LineFn = Box<dyn Fn(f64) -> f64>;

fn check_grid(track: &Track, label: &str) {
    let model = TrackModel::new(track).unwrap();
    let ruleset = rules();
    let spec = CarSpec::new(&biggest(), &ruleset).unwrap();
    let specs: Vec<&CarSpec> = vec![&spec; 12];
    let length = model.length_m();
    let half = model.width_m() / 2.0;
    let driver_line = RacingLine::for_car(&spec, &model);
    let driver = Driver::with_line(&spec, &model, &driver_line, 1);
    let line_model = model.clone();
    // A line on the centerline, one far off the left edge (clamped onto the road), and the
    // standard driver's own.
    let lines: [(f64, LineFn); 3] = [
        (1.0, Box::new(|_| 0.0)),
        (-1.0, Box::new(|_| -40.0)),
        (
            0.0,
            Box::new(move |s| RaceDriver::line_offset_m(&driver, &line_model, s)),
        ),
    ];
    for (side, line) in &lines {
        let side = if *side == 0.0 {
            if line(0.0) < -0.05 { -1.0 } else { 1.0 }
        } else {
            *side
        };
        let slots = grid::slots(&model, &ruleset, &specs, line.as_ref()).unwrap();
        let bodies: Vec<Body> = slots
            .iter()
            .map(|s| Body::of(&spec, &CarState::new(&spec, s.x, s.y, s.heading, 0.0)))
            .collect();
        for (k, b) in bodies.iter().enumerate() {
            for corner in b.corners() {
                let p = model.project(corner[0], corner[1]);
                assert!(
                    p.offset_m.abs() < half,
                    "{label}: slot {k} corner off the road ({} m)",
                    p.offset_m
                );
                assert!(
                    p.s_m > length / 2.0 && p.s_m < length,
                    "{label}: slot {k} corner not behind the line (s {})",
                    p.s_m
                );
            }
            for (j, other) in bodies.iter().enumerate().skip(k + 1) {
                assert!(
                    contact::collide(b, other).is_none(),
                    "{label}: slots {k} and {j} overlap"
                );
            }
        }
        // Pole in the column on the racing line's side, then alternating, each further back.
        assert!(
            (slots[0].offset_m - slots[1].offset_m) * side > 0.0,
            "{label}"
        );
        assert!(
            (slots[2].offset_m - slots[1].offset_m) * side > 0.0,
            "{label}"
        );
        assert!(slots.windows(2).all(|w| w[1].distance_m > w[0].distance_m));
    }
}

#[test]
fn grid_slots_are_on_the_road_behind_the_line_and_apart() {
    for name in ["copper-quay", "hollow-ridge", "long-reach"] {
        check_grid(&public_track(name), name);
    }
    for seed in 0..40 {
        check_grid(
            &api::generate_track(seed).unwrap(),
            &format!("generated {seed}"),
        );
    }
}

/// A driver built from a closure over the standard driver's controls.
struct Wrapped<F: FnMut(&DriverInput<'_>, Controls) -> Controls> {
    driver: Driver,
    edit: F,
    shift: Option<(f64, f64, f64)>,
}

impl<F: FnMut(&DriverInput<'_>, Controls) -> Controls> RaceDriver for Wrapped<F> {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let mut shown = *input;
        if let Some((from, to, by)) = self.shift
            && input.position.s_m > from
            && input.position.s_m < to
            && input.t_s > 70.0
        {
            shown.position.offset_m -= by;
        }
        let c = self.driver.control(&shown);
        (self.edit)(input, c)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
}

#[test]
fn the_finish_rule_classifies_lapped_retired_and_penalised_cars() {
    let laps = 4;
    let req = RaceRequest {
        record_replay: true,
        ..request(4, public_track("copper-quay"), laps, 9, false)
    };
    let response = run_race_with(&req, &mut |i, spec, track, seed, line| {
        let driver = Driver::with_line(spec, track, line, seed);
        match i {
            // Slow: 6% throttle, so it is lapped.
            1 => Box::new(Wrapped {
                driver,
                edit: |_: &DriverInput<'_>, mut c: Controls| {
                    c.throttle = c.throttle.min(0.06);
                    c
                },
                shift: None,
            }),
            // Stops for good after 30 s: retired by the no-progress rule.
            2 => Box::new(Wrapped {
                driver,
                edit: |input: &DriverInput<'_>, c: Controls| {
                    if input.t_s > 30.0 {
                        Controls {
                            throttle: 0.0,
                            brake: 1.0,
                            steer: 0.0,
                        }
                    } else {
                        c
                    }
                },
                shift: None,
            }),
            // Drives beyond the edge once a lap on a stretch: track-limits penalties.
            3 => Box::new(Wrapped {
                driver,
                edit: |input: &DriverInput<'_>, mut c: Controls| {
                    let p = input.position;
                    if input.t_s > 70.0 && p.s_m > 700.0 && p.s_m < 760.0 {
                        let away = if p.offset_m < 0.0 { -1.0 } else { 1.0 };
                        let target = away * (input.track.width_m() / 2.0 + 3.0);
                        c.steer = (0.15 * (target - p.offset_m) - 1.5 * p.heading_error_rad)
                            .clamp(-0.6, 0.6);
                    }
                    c
                },
                shift: None,
            }),
            _ => Box::new(driver),
        }
    })
    .unwrap();
    let result = &response.result;
    let replay = response.replay.as_ref().unwrap();
    let by_id = |id: &str| {
        result
            .classification
            .iter()
            .find(|c| c.car_id == id)
            .unwrap()
    };
    let winner = &result.classification[0];
    assert!(
        winner.car_id == "car1" || winner.car_id == "car4",
        "{:#?}",
        result.classification
    );
    assert_eq!(winner.laps_completed, laps);
    assert_eq!(winner.status, RunStatus::Finished);
    assert!(winner.gap_s.is_none());

    let slow = by_id("car2");
    assert!(slow.laps_completed < laps, "{slow:?}");
    assert_eq!(slow.status, RunStatus::Finished);
    assert!(slow.gap_s.is_none(), "not on the lead lap: no gap");

    let quitter = by_id("car3");
    assert_eq!(quitter.status, RunStatus::Dnf);
    assert_eq!(quitter.position, 4);

    let wide = by_id("car4");
    let penalty = wide.penalty_s.unwrap_or_else(|| {
        panic!(
            "no track-limits penalty: {wide:?} {:?}",
            result
                .incidents
                .iter()
                .filter(|i| i.car_id.as_deref() == Some("car4"))
                .collect::<Vec<_>>()
        )
    });
    assert!(
        penalty >= 5.0 && (penalty / 5.0).fract() == 0.0,
        "{penalty}"
    );
    assert!(
        result
            .incidents
            .iter()
            .any(|i| i.kind == IncidentType::TrackLimits && i.car_id.as_deref() == Some("car4"))
    );
    if wide.laps_completed == laps {
        let gap = wide.gap_s.expect("lead lap: gap");
        assert!((wide.total_time_s - winner.total_time_s - gap).abs() < 2e-3);
    }

    // The classification order is the rule's.
    for w in result.classification.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let key =
            |c: &sim_core::Classification| (std::cmp::Reverse(c.laps_completed), c.total_time_s);
        assert!(
            key(a).0 < key(b).0 || (key(a).0 == key(b).0 && a.total_time_s <= b.total_time_s),
            "{a:?} before {b:?}"
        );
    }
    for (i, c) in result.classification.iter().enumerate() {
        assert_eq!(c.position as usize, i + 1);
    }

    // The flag: every finisher crosses at or after the winner, and only finishers with a lap
    // have a finish event.
    let index = |id: &str| replay.cars.iter().position(|c| c.car_id == id).unwrap() as u32;
    let finish_t = |car: u32| {
        replay
            .events
            .iter()
            .find(|e| e.kind == ReplayEventType::Finish && e.car == car)
            .map(|e| e.t_s)
    };
    // The road winner is the first finish event, and it completed the distance.
    let first = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish)
        .expect("a finish");
    assert_eq!(first.lap, Some(laps));
    for id in ["car1", "car2", "car4"] {
        let t = finish_t(index(id)).expect("finish event");
        assert!(t >= first.t_s, "{id} flagged before the winner");
    }
    assert!(finish_t(index("car3")).is_none());
    let retire = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::Retire && e.car == index("car3"))
        .expect("retire event");

    // The retired car's frames repeat its last pose with the retired flag.
    let q = index("car3") as usize;
    let first_retired = (retire.t_s / replay.dt_s).ceil() as usize + 1;
    let pose = frame(&response, q, first_retired);
    for f in first_retired..frame_count(&response) {
        let fr = frame(&response, q, f);
        assert_eq!(&fr[0..3], &pose[0..3], "frame {f}");
        assert!(fr[11] & replay_flags::RETIRED != 0);
    }

    // Finished cars park: their lap never moves on after the flag, and they end at rest off
    // the racing line with the finished flag.
    let last = frame_count(&response) - 1;
    let winner_index = index(&winner.car_id) as usize;
    let laps_at_finish = frame(&response, winner_index, last)[8];
    assert_eq!(laps_at_finish, laps as i32);
    let end = frame(&response, winner_index, last);
    assert!(end[11] & replay_flags::FINISHED != 0);
    assert!(end[3] < 100, "speed at the end {} cm/s", end[3]);
}

/// Momentum and energy of a set of bodies.
fn totals(bodies: &[Option<Body>]) -> ([f64; 2], f64) {
    let mut p = [0.0, 0.0];
    let mut e = 0.0;
    for b in bodies.iter().flatten() {
        p[0] += b.mass * b.vx;
        p[1] += b.mass * b.vy;
        e += b.kinetic_energy();
    }
    (p, e)
}

fn body(x: f64, y: f64, heading: f64, vx: f64, vy: f64, yaw: f64) -> Option<Body> {
    Some(Body {
        x,
        y,
        ux: heading.cos(),
        uy: heading.sin(),
        front: 2.2,
        rear: 2.1,
        half_width: 1.0,
        vx,
        vy,
        yaw_rate: yaw,
        mass: 680.0,
        inertia: 820.0,
    })
}

fn check_contact(label: &str, mut bodies: Vec<Option<Body>>) {
    let pairs: Vec<(usize, usize)> = (0..bodies.len())
        .flat_map(|i| (i + 1..bodies.len()).map(move |j| (i, j)))
        .collect();
    let (p0, e0) = totals(&bodies);
    let touches = contact::solve(&mut bodies, &pairs, 0.2, 0.3);
    assert!(!touches.is_empty(), "{label}: no contact");
    let (p1, e1) = totals(&bodies);
    let scale = 1.0 + p0[0].abs() + p0[1].abs();
    assert!(
        (p1[0] - p0[0]).abs() < 1e-9 * scale && (p1[1] - p0[1]).abs() < 1e-9 * scale,
        "{label}: momentum {p0:?} -> {p1:?}"
    );
    assert!(
        e1 <= e0 * (1.0 + 1e-12) + 1e-9,
        "{label}: energy {e0} -> {e1}"
    );
    for b in bodies.iter().flatten() {
        assert!(
            [b.x, b.y, b.vx, b.vy, b.yaw_rate]
                .iter()
                .all(|v| v.is_finite()),
            "{label}: NaN"
        );
    }
    for &(i, j) in &pairs {
        let (Some(a), Some(b)) = (&bodies[i], &bodies[j]) else {
            continue;
        };
        if let Some(m) = contact::collide(a, b) {
            panic!("{label}: bodies {i} and {j} still overlap by {} m", m.depth);
        }
    }
    // Every touching pair is now separating or resting at its contact point.
    for t in &touches {
        let (Some(a), Some(b)) = (&bodies[t.i], &bodies[t.j]) else {
            continue;
        };
        let speed = (b.vx - a.vx).hypot(b.vy - a.vy);
        assert!(speed.is_finite() && speed < 200.0, "{label}: launched");
    }
}

#[test]
fn contact_conserves_momentum_never_adds_energy_and_separates() {
    use std::f64::consts::FRAC_PI_2;
    check_contact(
        "head-on",
        vec![
            body(0.0, 0.0, 0.0, 30.0, 0.0, 0.0),
            body(4.2, 0.3, std::f64::consts::PI, -25.0, 0.0, 0.0),
        ],
    );
    check_contact(
        "rear-end",
        vec![
            body(0.0, 0.0, 0.0, 60.0, 0.0, 0.0),
            body(4.1, 0.6, 0.0, 45.0, 0.0, 0.1),
        ],
    );
    check_contact(
        "side swipe",
        vec![
            body(0.0, 0.0, 0.0, 50.0, 2.0, 0.0),
            body(1.0, 1.95, 0.05, 48.0, -1.0, 0.0),
        ],
    );
    check_contact(
        "parked across the track",
        vec![
            body(0.0, 0.0, 0.0, 40.0, 0.0, 0.0),
            body(3.0, 0.2, FRAC_PI_2, 0.0, 0.0, 0.0),
        ],
    );
    // Eight cars nose to tail and overlapping, the back ones fast: a pile-up.
    let pile: Vec<Option<Body>> = (0..8)
        .map(|k| {
            let k = f64::from(k);
            body(
                -k * 4.1,
                (k * 0.37).sin() * 0.8,
                0.02 * k,
                10.0 + 6.0 * k,
                0.0,
                0.0,
            )
        })
        .collect();
    check_contact("pile-up of 8", pile);
}

/// A driver that floors it toward the centerline: every car converges at the start.
struct Charger;

impl RaceDriver for Charger {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let p = input.position;
        Controls {
            throttle: 1.0,
            brake: 0.0,
            steer: (-0.25 * p.offset_m - 1.5 * p.heading_error_rad).clamp(-1.0, 1.0),
        }
    }

    fn line_offset_m(&self, _: &TrackModel, _: f64) -> f64 {
        0.0
    }
}

#[test]
fn a_pile_up_from_a_standing_start_stays_finite_and_apart() {
    let mut req = request(8, public_track("hollow-ridge"), 1, 2, true);
    req.record_replay = true;
    let r = run_race_with(&req, &mut |_, _, _, _, _| Box::new(Charger)).unwrap();
    let ruleset = rules();
    let specs: Vec<CarSpec> = req
        .cars
        .iter()
        .map(|c| CarSpec::new(&c.design, &ruleset).unwrap())
        .collect();
    assert!(
        r.result
            .incidents
            .iter()
            .filter(|i| i.kind == IncidentType::Contact)
            .count()
            >= 3,
        "the chargers collide"
    );
    // Frames are rounded to 1 cm and 1 mrad: allow 3 cm of overlap from rounding.
    for f in 0..frame_count(&r) {
        let bodies: Vec<(Body, bool)> = (0..8)
            .map(|c| {
                let fr = frame(&r, c, f);
                let car = CarState::new(
                    &specs[c],
                    f64::from(fr[0]) / 100.0,
                    f64::from(fr[1]) / 100.0,
                    f64::from(fr[2]) / 1000.0,
                    0.0,
                );
                (
                    Body::of(&specs[c], &car),
                    fr[11] & replay_flags::RETIRED == 0,
                )
            })
            .collect();
        for i in 0..8 {
            for j in i + 1..8 {
                if !(bodies[i].1 && bodies[j].1) {
                    continue;
                }
                if let Some(m) = contact::collide(&bodies[i].0, &bodies[j].0) {
                    assert!(
                        m.depth < 0.03,
                        "frame {f}: cars {i} and {j} overlap {} m",
                        m.depth
                    );
                }
            }
        }
    }
}

/// Two identical ghost cars: returns the follower's largest lead over the leader and its
/// smallest deficit, in meters of race progress.
fn tow(ruleset: Ruleset) -> (f64, f64) {
    let design = variant(0);
    let req = RaceRequest {
        cars: cars(vec![design.clone(), design]),
        ruleset,
        track: public_track("long-reach"),
        laps: 3,
        seed: 1,
        contact: false,
        record_replay: true,
    };
    let r = run_race(&req).unwrap();
    let length = r.replay.as_ref().unwrap().track.length_m;
    let progress = |fr: [i32; 12]| f64::from(fr[8]) * length + f64::from(fr[9]) / 100.0;
    let mut lead = f64::NEG_INFINITY;
    // Only while both are racing (before either finishes).
    for f in 200..frame_count(&r) {
        let (a, b) = (frame(&r, 0, f), frame(&r, 1, f));
        if (a[11] | b[11]) & replay_flags::FINISHED != 0 {
            break;
        }
        lead = lead.max(progress(b) - progress(a));
    }
    (lead, -lead)
}

#[test]
fn slipstream_draws_a_follower_up_but_never_past() {
    let with = tow(rules());
    let mut none = rules();
    let mut racing = none.components.racing();
    racing.slipstream_drag_reduction = 0.0;
    racing.slipstream_downforce_loss = 0.0;
    none.components.racing = Some(racing);
    let without = tow(none);
    eprintln!(
        "follower's closest approach to an identical leader: {:.2} m with slipstream, {:.2} m without",
        with.0, without.0
    );
    // With the tow the identical follower closes right up to the leader's gearbox; without
    // it, it stays where the grid put it.
    assert!(
        with.0 > without.0 + 2.0,
        "slipstream gain: closest {:.2} m with, {:.2} m without",
        with.0,
        without.0
    );
    // But the tow alone never takes it past an identical car.
    assert!(with.0 < 0.0, "the follower got ahead by {:.2} m", with.0);
}

/// What a driver was shown: time, its own centerline distance, and the nearby cars.
type Seen = Rc<RefCell<Vec<(f64, f64, Vec<NearbyCar>)>>>;

/// Records what the driver of car 0 is shown.
struct Recorder {
    driver: Driver,
    seen: Seen,
}

impl RaceDriver for Recorder {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        self.seen
            .borrow_mut()
            .push((input.t_s, input.position.s_m, input.nearby.to_vec()));
        self.driver.control(input)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
}

#[test]
fn drivers_see_the_cars_near_them_nearest_first() {
    let seen = Rc::new(RefCell::new(Vec::new()));
    let req = request(6, public_track("copper-quay"), 2, 4, true);
    let model = TrackModel::new(&req.track).unwrap();
    let length = model.length_m();
    let r = {
        let seen = Rc::clone(&seen);
        run_race_with(&req, &mut move |i, spec, track, seed, line| {
            let driver = Driver::with_line(spec, track, line, seed);
            if i == 0 {
                Box::new(Recorder {
                    driver,
                    seen: Rc::clone(&seen),
                })
            } else {
                Box::new(driver)
            }
        })
        .unwrap()
    };
    assert!(
        r.result
            .classification
            .iter()
            .all(|c| c.status == RunStatus::Finished)
    );
    let seen = seen.borrow();
    assert!(!seen.is_empty());
    let mut any = 0;
    let mut across_line = 0;
    for (t, s, nearby) in seen.iter() {
        if *t < 0.01 {
            // On the grid everyone is close.
            assert_eq!(nearby.len(), 5, "at the start: {}", nearby.len());
        }
        let mut last = -1.0;
        for car in nearby {
            any += 1;
            let p = model.project(car.x, car.y);
            let mut ds = p.s_m - s;
            if ds > length / 2.0 {
                ds -= length;
            } else if ds < -length / 2.0 {
                ds += length;
            }
            if (p.s_m - s).abs() > length / 2.0 {
                across_line += 1;
            }
            assert!(
                (-sim_core::race::NEARBY_BEHIND_M - 1.0..=sim_core::race::NEARBY_AHEAD_M + 1.0)
                    .contains(&ds),
                "t {t}: a car {ds} m away"
            );
            assert!(ds.abs() >= last - 0.5, "t {t}: not nearest first");
            last = ds.abs();
            assert!(car.wheelbase_m > 2.0 && car.track_width_m > 1.4);
        }
    }
    assert!(any > 0);
    assert!(across_line > 0, "cars across the start line are seen");
}

/// The standard driver from every slot. As ghosts (no contact) every car finishes, on every
/// public track. With contact the standard driver does not yet race in traffic (that is the
/// driver's racecraft, still to come), so cars may be knocked out; the race still ends with
/// every car finished or retired by the rules, and the same seed gives the same result hash.
#[test]
fn eight_standard_drivers_race_on_every_public_track() {
    for (k, name) in ["copper-quay", "hollow-ridge", "long-reach"]
        .iter()
        .enumerate()
    {
        let seed = 100 + k as u32;
        let ghosts = run_race(&RaceRequest {
            record_replay: false,
            ..request(8, public_track(name), 2, seed, false)
        })
        .unwrap();
        for c in &ghosts.result.classification {
            assert_eq!(c.status, RunStatus::Finished, "{name}: {c:?}");
            assert_eq!(c.laps_completed, 2, "{name}: {c:?}");
        }
        let race = |record_replay| {
            run_race(&RaceRequest {
                record_replay,
                ..request(8, public_track(name), 2, seed, true)
            })
            .unwrap()
        };
        let r = race(true);
        let replay = r.replay.as_ref().unwrap();
        for (i, c) in replay.cars.iter().enumerate() {
            let class = r
                .result
                .classification
                .iter()
                .find(|x| x.car_id == c.car_id)
                .unwrap();
            let retired = replay
                .events
                .iter()
                .any(|e| e.kind == ReplayEventType::Retire && e.car as usize == i);
            assert_eq!(retired, class.status == RunStatus::Dnf, "{name}: {class:?}");
        }
        assert_eq!(race(false).result.result_hash, r.result.result_hash);
    }
}

fn pick<'a>(rng: &mut Rng, options: &[&'a str]) -> &'a str {
    options[rng.below(options.len() as u32) as usize]
}

fn random_valid_design(rng: &mut Rng, r: &Ruleset) -> Design {
    let l = &r.limits;
    loop {
        let range = |rng: &mut Rng, [lo, hi]: [f64; 2]| rng.range(lo, hi);
        let gears = 3 + rng.below(4) as usize;
        let mut ratios: Vec<f64> = (0..gears).map(|_| range(rng, [0.7, 3.4])).collect();
        ratios.sort_by(|a, b| b.total_cmp(a));
        let value = json!({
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
                "final_drive": range(rng, [3.0, 4.5]),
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
        });
        if validate_design(&value, r).unwrap().valid {
            return serde_json::from_value(value).unwrap();
        }
    }
}

#[test]
fn random_grids_on_generated_tracks_stay_sane_and_terminate() {
    let ruleset = rules();
    let mut rng = Rng::new(20_241_124);
    for race in 0..10 {
        let track = api::generate_track(rng.next_u64() as u32).unwrap();
        let model = TrackModel::new(&track).unwrap();
        let n = 2 + rng.below(11) as usize;
        let designs: Vec<Design> = (0..n)
            .map(|_| random_valid_design(&mut rng, &ruleset))
            .collect();
        let req = RaceRequest {
            cars: cars(designs),
            ruleset: ruleset.clone(),
            track,
            laps: 1,
            seed: rng.next_u64() as u32,
            contact: rng.below(4) != 0,
            record_replay: true,
        };
        let r = run_race(&req).unwrap_or_else(|e| panic!("race {race}: {e}"));
        let limit = 300.0;
        let replay = r.replay.as_ref().unwrap();
        assert!(
            f64::from(replay.frame_count) * replay.dt_s <= limit + 1.0,
            "race {race} ran past the time limit"
        );
        // Every car inside a box around the track.
        let geometry = model.geometry();
        let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for p in &geometry.centerline {
            lo = [lo[0].min(p[0]), lo[1].min(p[1])];
            hi = [hi[0].max(p[0]), hi[1].max(p[1])];
        }
        for c in 0..n {
            for f in 0..frame_count(&r) {
                let fr = frame(&r, c, f);
                let (x, y) = (f64::from(fr[0]) / 100.0, f64::from(fr[1]) / 100.0);
                assert!(
                    x > lo[0] - 200.0
                        && x < hi[0] + 200.0
                        && y > lo[1] - 200.0
                        && y < hi[1] + 200.0,
                    "race {race}: car {c} at ({x}, {y})"
                );
                assert!(
                    fr[3] >= 0 && fr[3] < 150 * 100,
                    "race {race}: speed {}",
                    fr[3]
                );
                assert!(fr[8] >= -1);
            }
        }
        for c in &r.result.classification {
            assert!(c.total_time_s.is_finite() && c.total_time_s >= 0.0);
            assert!(c.top_speed_kph.is_finite());
        }
    }
}

/// Unused helper kept honest: the line passed to drivers fits the car.
#[test]
fn every_driver_gets_a_line_that_fits_its_car() {
    let req = request(3, public_track("copper-quay"), 1, 1, false);
    let mut fits = Vec::new();
    run_race_with(&req, &mut |_,
                              spec: &CarSpec,
                              track: &TrackModel,
                              seed,
                              line: &RacingLine| {
        fits.push(line.fits(spec, track));
        Box::new(Driver::with_line(spec, track, line, seed))
    })
    .unwrap();
    assert_eq!(fits, vec![true; 3]);
}

/// Every grid slot launches promptly: no car starts so far off its racing line that its driver
/// cannot pull away (each passes 5 m/s within its reaction plus about a second).
#[test]
fn every_grid_slot_launches_promptly() {
    for name in ["copper-quay", "hollow-ridge", "long-reach"] {
        let r = run_race(&request(12, public_track(name), 1, 3, false)).unwrap();
        let replay = r.replay.as_ref().unwrap();
        for (c, frames) in replay.frames.iter().enumerate() {
            let k = frames
                .chunks(12)
                .position(|f| f[3] > 500)
                .expect("the car moves");
            let t = k as f64 * replay.dt_s;
            assert!(
                t <= 1.6,
                "{name}: grid position {} reached 5 m/s at {t} s",
                c + 1
            );
        }
    }
}
