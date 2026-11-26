//! Racecraft tests: the standard driver in races (`race::run_race`, contact on), at a scale the
//! normal test pass can afford. `PADDOCK_RACE_SEEDS=<n>` runs the gate measurements over `n`
//! seeds instead of the default few and prints the per-seed results and the distribution of
//! places the fast car gains.

#![allow(clippy::disallowed_methods)] // Test-side statistics need not match WASM bit for bit.

use serde_json::{Value, json};

use super::theoretical_lap_s;
use crate::race::run_race;
use crate::track::TrackModel;
use crate::{
    CarSpec, Design, IncidentType, RaceCar, RaceRequest, RaceResponse, Ruleset, RunStatus, Track,
};

const RULES: &str = include_str!("../../../../rules/formula-a-v1.json");
const REFERENCE: &str = include_str!("../../../../schemas/examples/design.reference.json");
const MINIMAL: &str = include_str!("../../../../schemas/examples/design.minimal.json");
const TRACKS: [(&str, &str); 3] = [
    (
        "copper-quay",
        include_str!("../../../../tracks/copper-quay.json"),
    ),
    (
        "hollow-ridge",
        include_str!("../../../../tracks/hollow-ridge.json"),
    ),
    (
        "long-reach",
        include_str!("../../../../tracks/long-reach.json"),
    ),
];

fn ruleset() -> Ruleset {
    serde_json::from_str(RULES).unwrap()
}

fn reference_value() -> Value {
    serde_json::from_str(REFERENCE).unwrap()
}

fn track(name: &str) -> Track {
    let (_, text) = TRACKS.iter().find(|(n, _)| *n == name).unwrap();
    serde_json::from_str(text).unwrap()
}

fn design(v: &Value) -> Design {
    serde_json::from_value(v.clone()).unwrap()
}

/// Variant `i` of the reference design (the race gate's field): wings and final drive nudged.
fn variant(i: usize) -> Value {
    let mut d = reference_value();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    d
}

fn lap_of(d: &Value, track: &TrackModel) -> f64 {
    let spec = CarSpec::new(&design(d), &ruleset()).unwrap();
    theoretical_lap_s(&spec, track).unwrap()
}

/// The race gate's fast car: of a few engine, tire, and wing choices, the legal design whose
/// theoretical lap is closest to `share` of the field's mean (0.98 for the gate's 2%).
/// Under formula A v1 nothing on this grid is 4% quicker than the reference itself, so the
/// two-car tests race it against [`slow_reference`].
fn fast_car(field: &[Value], track: &TrackModel, share: f64) -> Value {
    let mean = field.iter().map(|d| lap_of(d, track)).sum::<f64>() / field.len() as f64;
    let mut best: Option<(f64, Value)> = None;
    // Medium and hard tires only: a soft tire wears so fast under formula A v1 that its fresh
    // lap overstates its pace over a race by a percent or more.
    for engine in [3, 4, 5] {
        for compound in ["medium", "hard"] {
            for wing in [20.0, 30.0, 40.0, 50.0, 60.0, 70.0] {
                let mut d = reference_value();
                d["powertrain"]["engine_tier"] = json!(engine);
                d["tires"]["compound"] = json!(compound);
                d["aero"]["front_wing_pct"] = json!(wing);
                d["aero"]["rear_wing_pct"] = json!(wing + 5.0);
                // Only legal designs: some of these combinations are over the budget.
                let Ok(spec) = CarSpec::new(&design(&d), &ruleset()) else {
                    continue;
                };
                let Ok(lap) = theoretical_lap_s(&spec, track) else {
                    continue;
                };
                let err = (lap / mean - share).abs();
                if best.as_ref().is_none_or(|(e, _)| err < *e) {
                    best = Some((err, d));
                }
            }
        }
    }
    best.unwrap().1
}

/// The reference with a tier 1 engine: the slower car of the two-car passing tests (about 4%
/// slower than the fast car chosen against it on Copper Quay by measured lap, more elsewhere).
fn slow_reference() -> Value {
    let mut d = reference_value();
    d["powertrain"]["engine_tier"] = json!(1);
    d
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

fn request(cars: Vec<RaceCar>, track: &Track, laps: u32, seed: u32, contact: bool) -> RaceRequest {
    RaceRequest {
        cars,
        ruleset: ruleset(),
        track: track.clone(),
        laps,
        seed,
        contact,
        record_replay: false,
    }
}

fn contacts(r: &RaceResponse) -> usize {
    r.result
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::Contact)
        .count()
}

fn penalties(r: &RaceResponse) -> usize {
    r.result
        .incidents
        .iter()
        .filter(|i| i.kind == IncidentType::TrackLimits)
        .count()
}

/// Contact incidents naming car `id` (striking or struck) from `from_s` on.
fn contacts_of(r: &RaceResponse, id: &str, from_s: f64) -> usize {
    r.result
        .incidents
        .iter()
        .filter(|i| {
            i.kind == IncidentType::Contact
                && i.t_s >= from_s
                && (i.car_id.as_deref() == Some(id) || i.other_car_id.as_deref() == Some(id))
        })
        .count()
}

fn dnfs(r: &RaceResponse) -> usize {
    r.result
        .classification
        .iter()
        .filter(|c| c.status == RunStatus::Dnf)
        .count()
}

fn seeds_from_env(default: u32) -> u32 {
    std::env::var("PADDOCK_RACE_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// Gate measurement on one track: 7 field cars and the fast car last on the grid, 10 laps.
struct GateStats {
    seeds: u32,
    finished: u32,
    retired: usize,
    gained: u32,
    gains: Vec<u32>,
    contacts: usize,
    penalties: usize,
    mismatches: u32,
}

/// The gate's grid on track `name`: 7 field cars, then the fast car last.
fn gate_cars(name: &str) -> (Track, Vec<RaceCar>) {
    let t = track(name);
    let model = TrackModel::new(&t).unwrap();
    let field: Vec<Value> = (0..7).map(variant).collect();
    let fast = fast_car(&field, &model, 0.98);
    let mut designs = field.clone();
    designs.push(fast);
    (t, race_cars(&designs))
}

fn gate_on(name: &str, seeds: u32, laps: u32, check_hash: bool) -> GateStats {
    let (t, cars) = gate_cars(name);
    let mut stats = GateStats {
        seeds,
        finished: 0,
        retired: 0,
        gained: 0,
        gains: vec![0; 8],
        contacts: 0,
        penalties: 0,
        mismatches: 0,
    };
    for seed in 0..seeds {
        let req = request(cars.clone(), &t, laps, seed, true);
        let r = run_race(&req).unwrap();
        if check_hash {
            let again = run_race(&req).unwrap();
            if again.result.result_hash != r.result.result_hash
                || again.result.replay_hash != r.result.replay_hash
            {
                stats.mismatches += 1;
            }
        }
        let dnf = dnfs(&r);
        stats.retired += dnf;
        if dnf == 0 {
            stats.finished += 1;
        }
        let pos = r
            .result
            .classification
            .iter()
            .find(|c| c.car_id == "car8")
            .map_or(8, |c| c.position);
        let gain = 8u32.saturating_sub(pos);
        if gain > 0 {
            stats.gained += 1;
        }
        if let Some(slot) = stats.gains.get_mut(gain as usize) {
            *slot += 1;
        }
        stats.contacts += contacts(&r);
        stats.penalties += penalties(&r);
        if seeds > 3 {
            eprintln!(
                "{name} seed {seed}: fast P{pos}, {dnf} dnf, {} contacts, {} penalties",
                contacts(&r),
                penalties(&r)
            );
        }
    }
    eprintln!(
        "{name}: {}/{} races all finished, {} retired, fast car gained in {}/{} ({:.1}%), gains \
         {:?}, {:.2} contacts and {:.2} penalties per race, {} hash mismatches",
        stats.finished,
        stats.seeds,
        stats.retired,
        stats.gained,
        stats.seeds,
        100.0 * f64::from(stats.gained) / f64::from(stats.seeds.max(1)),
        stats.gains,
        stats.contacts as f64 / f64::from(stats.seeds.max(1)),
        stats.penalties as f64 / f64::from(stats.seeds.max(1)),
        stats.mismatches,
    );
    stats
}

/// The Phase 4 gate setup (BUILD.md): every race finishes with no retirement and the same
/// seed gives the same hashes. The share of seeds in which the 2%-faster car gains places and
/// the distribution of places gained are printed (they are the gate's measurement, asserted by
/// the gate tests, not here).
#[test]
fn gate_races_finish_with_repeatable_hashes() {
    let seeds = seeds_from_env(2);
    // `PADDOCK_RACE_TRACK=<name>` measures one track only.
    let only = std::env::var("PADDOCK_RACE_TRACK").ok();
    let all: Vec<(&str, GateStats)> = TRACKS
        .iter()
        .filter(|(name, _)| only.as_deref().is_none_or(|o| o == *name))
        .map(|(name, _)| (*name, gate_on(name, seeds, 10, true)))
        .collect();
    for (name, s) in all {
        assert_eq!(s.finished, s.seeds, "{name}: a race had a retirement");
        assert_eq!(s.mismatches, 0, "{name}: a hash differed between runs");
    }
}

/// Every car keeps the same order of magnitude of contacts and no car is beyond the track
/// limits more than now and then: racecraft, not a field that crashes its way through.
#[test]
fn a_field_of_identical_cars_races_without_deadlock_and_with_little_contact() {
    let seeds = seeds_from_env(1);
    let d = reference_value();
    let designs = vec![d; 8];
    for (name, _) in TRACKS {
        let t = track(name);
        let mut total = 0;
        for seed in 0..seeds {
            let r = run_race(&request(race_cars(&designs), &t, 5, seed, true)).unwrap();
            assert_eq!(dnfs(&r), 0, "{name} seed {seed}: a car retired");
            total += contacts(&r);
            eprintln!(
                "{name} seed {seed}: identical cars, {} contacts, {} penalties",
                contacts(&r),
                penalties(&r)
            );
        }
        assert!(
            total as f64 / f64::from(seeds) < 8.0,
            "{name}: {total} contacts over {seeds} races of identical cars"
        );
    }
}

/// A slow, wide car on pole and a faster car second: the faster car gets past cleanly, and
/// contact does not change what either car would do as a ghost by much.
#[test]
fn a_faster_car_passes_a_slow_blocker_cleanly() {
    let minimal: Value = serde_json::from_str(MINIMAL).unwrap();
    let mut wide = minimal.clone();
    wide["chassis"]["track_width_m"] = json!(2.0);
    let reference = reference_value();
    for (name, _) in TRACKS {
        let t = track(name);
        let designs = vec![wide.clone(), reference.clone()];
        for seed in [7u32, 8] {
            let ghost = run_race(&request(race_cars(&designs), &t, 3, seed, false)).unwrap();
            let real = run_race(&request(race_cars(&designs), &t, 3, seed, true)).unwrap();
            let time = |r: &RaceResponse, id: &str| {
                r.result
                    .classification
                    .iter()
                    .find(|c| c.car_id == id)
                    .map_or(f64::NAN, |c| c.total_time_s)
            };
            eprintln!(
                "{name} seed {seed}: blocker ghost {:.3} contact {:.3}; reference ghost {:.3} \
                 contact {:.3}; {} contacts",
                time(&ghost, "car1"),
                time(&real, "car1"),
                time(&ghost, "car2"),
                time(&real, "car2"),
                contacts(&real)
            );
            assert_eq!(contacts(&real), 0, "{name} seed {seed}: contact");
            assert_eq!(dnfs(&real), 0, "{name} seed {seed}: retirement");
            let pos = |r: &RaceResponse, id: &str| {
                r.result
                    .classification
                    .iter()
                    .find(|c| c.car_id == id)
                    .map_or(0, |c| c.position)
            };
            assert_eq!(
                pos(&real, "car2"),
                1,
                "{name} seed {seed}: the faster car stayed behind"
            );
            assert!(
                time(&real, "car1") >= time(&ghost, "car1") - 0.05,
                "{name} seed {seed}: the slow car gained from contact"
            );
        }
    }
}

/// A standard driver with a scripted mishap: from `from_s` to `to_s` its controls are
/// replaced by `controls`.
struct Mishap {
    driver: super::Driver,
    from_s: f64,
    to_s: f64,
    controls: crate::Controls,
}

impl crate::race::RaceDriver for Mishap {
    fn control(&mut self, input: &super::DriverInput<'_>) -> crate::Controls {
        let c = self.driver.control(input);
        if input.t_s >= self.from_s && input.t_s < self.to_s {
            self.controls
        } else {
            c
        }
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        crate::race::RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
}

/// Runs `req` with car 0's driver given a mishap.
fn with_mishap(
    req: &RaceRequest,
    from_s: f64,
    to_s: f64,
    controls: crate::Controls,
) -> RaceResponse {
    crate::race::run_race_with(req, &mut |i, spec, track, seed, line| {
        let driver = super::Driver::with_line(spec, track, line, seed);
        if i == 0 {
            Box::new(Mishap {
                driver,
                from_s,
                to_s,
                controls,
            })
        } else {
            Box::new(driver)
        }
    })
    .unwrap()
}

fn position(r: &RaceResponse, id: &str) -> u32 {
    r.result
        .classification
        .iter()
        .find(|c| c.car_id == id)
        .map_or(0, |c| c.position)
}

#[test]
fn two_identical_cars_follow_without_contact() {
    let d = reference_value();
    for (name, _) in TRACKS {
        let r = run_race(&request(
            race_cars(&[d.clone(), d.clone()]),
            &track(name),
            3,
            3,
            true,
        ))
        .unwrap();
        assert_eq!(contacts(&r), 0, "{name}");
        assert_eq!(dnfs(&r), 0, "{name}");
    }
}

#[test]
fn a_few_percent_faster_car_passes_on_every_public_track() {
    for (name, _) in TRACKS {
        let t = track(name);
        let model = TrackModel::new(&t).unwrap();
        let slow = slow_reference();
        // A few percent faster: the design closest to 4% quicker over a lap.
        let fast = fast_car(std::slice::from_ref(&slow), &model, 0.96);
        let r = run_race(&request(race_cars(&[slow, fast]), &t, 8, 5, true)).unwrap();
        eprintln!(
            "{name}: fast car P{}, {} contacts, {} penalties",
            position(&r, "car2"),
            contacts(&r),
            penalties(&r)
        );
        assert_eq!(position(&r, "car2"), 1, "{name}: no pass");
        assert_eq!(contacts(&r), 0, "{name}: contact");
    }
}

#[test]
fn a_car_stopped_on_the_racing_line_is_avoided() {
    let d = reference_value();
    let stop = crate::Controls {
        throttle: 0.0,
        brake: 1.0,
        steer: 0.0,
    };
    for (name, _) in TRACKS {
        let req = request(
            race_cars(&[d.clone(), d.clone(), d.clone()]),
            &track(name),
            2,
            9,
            true,
        );
        // The leader stops dead 25 s in and stays there until it is retired.
        let r = with_mishap(&req, 25.0, 1e9, stop);
        eprintln!(
            "{name}: stopped car, {} contacts with it, {} in all",
            contacts_of(&r, "car1", 25.0),
            contacts(&r)
        );
        assert_eq!(
            contacts_of(&r, "car1", 25.0),
            0,
            "{name}: a car hit the stopped car"
        );
        for id in ["car2", "car3"] {
            let c = r
                .result
                .classification
                .iter()
                .find(|c| c.car_id == id)
                .unwrap();
            assert_eq!(c.status, RunStatus::Finished, "{name}: {id} did not finish");
        }
    }
}

#[test]
fn a_car_rejoining_from_the_grass_yields_to_traffic() {
    let d = reference_value();
    // The leader turns hard right for half a second at speed and goes off; the cars behind
    // come past while it recovers.
    let swerve = crate::Controls {
        throttle: 0.3,
        brake: 0.0,
        steer: 1.0,
    };
    for (name, _) in TRACKS {
        let req = request(
            race_cars(&[d.clone(), d.clone(), d.clone()]),
            &track(name),
            2,
            11,
            true,
        );
        let r = with_mishap(&req, 30.0, 30.5, swerve);
        eprintln!(
            "{name}: rejoin, {} contacts with the rejoining car, {} in all",
            contacts_of(&r, "car1", 30.0),
            contacts(&r)
        );
        assert_eq!(
            contacts_of(&r, "car1", 30.0),
            0,
            "{name}: the rejoining car touched another"
        );
        assert_eq!(dnfs(&r), 0, "{name}: retirement");
    }
}

#[test]
fn a_leader_laps_a_slow_car_cleanly() {
    // The minimal design with its one gear geared short (it tops out early): about 40% slower
    // than the reference on Copper Quay, so it is lapped within 8 laps.
    let mut slow: Value = serde_json::from_str(MINIMAL).unwrap();
    slow["powertrain"]["final_drive"] = serde_json::json!(6.0);
    let t = track("copper-quay");
    let r = run_race(&request(
        race_cars(&[slow, reference_value()]),
        &t,
        8,
        2,
        true,
    ))
    .unwrap();
    let laps = |id: &str| {
        r.result
            .classification
            .iter()
            .find(|c| c.car_id == id)
            .map_or(0, |c| c.laps_completed)
    };
    eprintln!(
        "lapping: {} and {} laps, {} contacts",
        laps("car2"),
        laps("car1"),
        contacts(&r)
    );
    assert_eq!(laps("car2"), 8);
    assert!(laps("car1") < 8, "the slow car was not lapped");
    assert_eq!(contacts(&r), 0);
    assert_eq!(dnfs(&r), 0);
}

#[test]
fn a_twelve_car_grid_launches_and_races_without_retirements() {
    let designs: Vec<Value> = (0..12).map(variant).collect();
    for (name, _) in TRACKS {
        let r = run_race(&request(race_cars(&designs), &track(name), 3, 21, true)).unwrap();
        eprintln!(
            "{name}: 12 cars, {} contacts, {} penalties",
            contacts(&r),
            penalties(&r)
        );
        assert_eq!(dnfs(&r), 0, "{name}");
        assert!(contacts(&r) <= 12, "{name}: {} contacts", contacts(&r));
    }
}

#[test]
fn eight_cars_race_on_generated_tracks() {
    let designs: Vec<Value> = (0..8).map(variant).collect();
    for seed in [3u32, 17, 40] {
        let t = super::generate_track(seed).unwrap();
        let r = run_race(&request(race_cars(&designs), &t, 3, seed, true)).unwrap();
        eprintln!(
            "generated {seed}: {} contacts, {} penalties",
            contacts(&r),
            penalties(&r)
        );
        assert_eq!(dnfs(&r), 0, "generated track {seed}");
    }
}

/// A standard driver given the courtesy rule `rule`, counting the yields it starts and
/// completes into `log`.
struct Courteous {
    d: super::Driver,
    log: std::rc::Rc<std::cell::RefCell<(u32, u32)>>,
    seen: (u32, u32),
}

impl crate::race::RaceDriver for Courteous {
    fn control(&mut self, input: &super::DriverInput<'_>) -> crate::Controls {
        let c = self.d.control(input);
        let (started, done, _) = self.d.courtesy_debug();
        let mut log = self.log.borrow_mut();
        log.0 += started - self.seen.0;
        log.1 += done - self.seen.1;
        self.seen = (started, done);
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        crate::race::RaceDriver::line_offset_m(&self.d, track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        self.d.planned_lap_s()
    }
}

/// The race with every driver given the courtesy rule `rule`: the response and the yields
/// started and completed.
fn courtesy_race(req: &RaceRequest, rule: Option<super::Courtesy>) -> (RaceResponse, (u32, u32)) {
    let log = std::rc::Rc::new(std::cell::RefCell::new((0, 0)));
    let r = crate::race::run_race_with(req, &mut |_, spec, track, seed, line| {
        Box::new(Courteous {
            d: super::Driver::with_line(spec, track, line, seed).with_courtesy(rule),
            log: log.clone(),
            seen: (0, 0),
        })
    })
    .unwrap();
    let counts = *log.borrow();
    (r, counts)
}

#[test]
fn the_standard_race_runs_the_standard_courtesy_rule() {
    let t = track("hollow-ridge");
    let cars = race_cars(&[reference_value(), variant(2), variant(5)]);
    let req = request(cars, &t, 3, 7, true);
    let plain = run_race(&req).unwrap();
    let (on, _) = courtesy_race(&req, Some(super::Courtesy::STANDARD));
    assert_eq!(plain.result.result_hash, on.result.result_hash);
    assert_eq!(plain.result.replay_hash, on.result.replay_hash);
    let (_, off) = courtesy_race(&req, None);
    assert_eq!(off, (0, 0), "the rule turned off still yielded");
}

#[test]
fn with_the_courtesy_rule_identical_cars_never_yield() {
    for (name, _) in TRACKS {
        let t = track(name);
        let req = request(race_cars(&vec![reference_value(); 4]), &t, 4, 3, true);
        let (r, counts) = courtesy_race(&req, Some(super::Courtesy::STANDARD));
        assert_eq!(counts, (0, 0), "{name}: a yield between identical cars");
        assert_eq!(dnfs(&r), 0, "{name}");
    }
}

#[test]
fn with_the_courtesy_rule_a_clearly_quicker_car_is_let_by() {
    for (name, _) in TRACKS {
        let t = track(name);
        let model = TrackModel::new(&t).unwrap();
        let slow = slow_reference();
        let fast = fast_car(std::slice::from_ref(&slow), &model, 0.96);
        let req = request(race_cars(&[slow, fast]), &t, 8, 5, true);
        let (r, counts) = courtesy_race(&req, Some(super::Courtesy::STANDARD));
        eprintln!(
            "{name}: fast car P{}, yields {counts:?}, {} contacts",
            position(&r, "car2"),
            contacts(&r)
        );
        assert_eq!(position(&r, "car2"), 1, "{name}: not let by");
        assert_eq!(contacts(&r), 0, "{name}: contact");
    }
}

/// A design whose planned lap flatters it (tier 5 on narrow hard tires, tall gearing, stiff front
/// roll: its real laps are 3.3% slower than planned on Long Reach) behind one that plans 1.4%
/// slower but is really 1.3% quicker (55.75 s against 56.49 s solo). The planned laps alone, in
/// the band where the rule asks for proof, would owe the flatterer a yield; the road never shows
/// it quicker, so it is never let by.
#[test]
fn a_car_whose_plan_flatters_it_is_not_let_by() {
    let t = track("long-reach");
    let model = TrackModel::new(&t).unwrap();
    let mut honest = reference_value();
    honest["powertrain"]["final_drive"] = serde_json::json!(3.1);
    honest["aero"]["front_wing_pct"] = serde_json::json!(20.0);
    honest["aero"]["rear_wing_pct"] = serde_json::json!(25.0);
    let mut flatterer = reference_value();
    flatterer["aero"] = serde_json::json!({"front_wing_pct": 34.71, "rear_wing_pct": 59.8});
    flatterer["brakes"] = serde_json::json!({"bias_front_pct": 73.94, "size_tier": 3});
    flatterer["chassis"] = serde_json::json!({"roll_stiffness_front_pct": 70.0,
        "track_width_m": 2.0, "weight_dist_front_pct": 55.81, "wheelbase_m": 2.67});
    flatterer["powertrain"] = serde_json::json!({"drivetrain": "RWD", "engine_tier": 5,
        "final_drive": 2.0, "gear_ratios": [5.0, 2.64, 1.79, 1.18, 0.5]});
    flatterer["tires"] = serde_json::json!({"compound": "hard", "width": "narrow"});
    let planned = |d: &Value| {
        let spec = CarSpec::new(&design(d), &ruleset()).unwrap();
        super::Driver::new(&spec, &model, 0).planned_lap_s()
    };
    let (h, f) = (planned(&honest), planned(&flatterer));
    assert!(
        f <= h * 0.99 && f > h * 0.985,
        "the plans no longer flatter within the proof band: {f} against {h}"
    );
    for seed in 1..=3 {
        let req = request(
            race_cars(&[honest.clone(), flatterer.clone()]),
            &t,
            6,
            seed,
            true,
        );
        let (r, counts) = courtesy_race(&req, Some(super::Courtesy::STANDARD));
        assert_eq!(counts.0, 0, "seed {seed}: a yield to the flatterer");
        assert_eq!(dnfs(&r), 0, "seed {seed}");
    }
}
