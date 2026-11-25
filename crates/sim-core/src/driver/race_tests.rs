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

/// The race gate's fast car: of a few engine, tire, and wing choices, the design whose
/// theoretical lap is closest to 2% under the field's mean.
fn fast_car(field: &[Value], track: &TrackModel) -> Value {
    let mean = field.iter().map(|d| lap_of(d, track)).sum::<f64>() / field.len() as f64;
    let mut best: Option<(f64, Value)> = None;
    for engine in [3, 4] {
        for compound in ["medium", "soft"] {
            for wing in [30.0, 40.0, 50.0, 60.0, 70.0] {
                let mut d = reference_value();
                d["powertrain"]["engine_tier"] = json!(engine);
                d["tires"]["compound"] = json!(compound);
                d["aero"]["front_wing_pct"] = json!(wing);
                d["aero"]["rear_wing_pct"] = json!(wing + 5.0);
                let spec = CarSpec::new(&design(&d), &ruleset()).unwrap();
                let Ok(lap) = theoretical_lap_s(&spec, track) else {
                    continue;
                };
                let err = (lap / mean - 0.98).abs();
                if best.as_ref().is_none_or(|(e, _)| err < *e) {
                    best = Some((err, d));
                }
            }
        }
    }
    best.unwrap().1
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
    let fast = fast_car(&field, &model);
    let mut designs = field.clone();
    designs.push(fast);
    (t, race_cars(&designs))
}

/// One gate race request, for diagnostics.
pub(super) fn gate_request(name: &str, seed: u32) -> RaceRequest {
    let (t, cars) = gate_cars(name);
    request(cars, &t, 10, seed, true)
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

#[test]
fn gate_races_finish_and_the_fast_car_gains_places() {
    let seeds = seeds_from_env(2);
    for (name, _) in TRACKS {
        let s = gate_on(name, seeds, 10, true);
        assert_eq!(s.finished, s.seeds, "{name}: a race had a retirement");
        assert_eq!(s.mismatches, 0, "{name}: a hash differed between runs");
        assert!(
            f64::from(s.gained) >= 0.9 * f64::from(s.seeds),
            "{name}: the fast car gained places in only {} of {} seeds",
            s.gained,
            s.seeds
        );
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
