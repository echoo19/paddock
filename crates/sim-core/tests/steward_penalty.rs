//! Steward penalties on race cars (`RaceCar.penalty_s`, SIM_API.md "Steward penalties"): absent
//! and 0 give the same bytes, a penalty reorders the classification without touching how any
//! car drives, the replay carries one `penalty` event for it at time 0, and out-of-range values
//! are `invalid_request`.

mod common;

use serde_json::{Value, json};
use sim_core::driver::{Driver, DriverInput};
use sim_core::race::{RaceDriver, run_race_with};
use sim_core::{
    Classification, Controls, ErrorCode, IncidentType, PenaltySource, RaceRequest, RaceResponse,
    ReplayEvent, ReplayEventType, RunStatus, TrackModel, api,
};

use common::{SchemaSet, read_repo_json};

fn rules() -> Value {
    read_repo_json("rules/formula-a-v1.json")
}

fn reference() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

/// Variant `i` of the reference design, so the cars finish apart.
fn variant(i: usize) -> Value {
    let mut d = reference();
    let f = i as f64;
    d["aero"]["front_wing_pct"] = json!(40.0 + (f * 7.0) % 25.0);
    d["aero"]["rear_wing_pct"] = json!(45.0 + (f * 5.0) % 25.0);
    d["powertrain"]["final_drive"] = json!(3.5 + (f * 0.07) % 0.5);
    d
}

/// A race request as JSON: `n` variants, no penalties.
fn request_json(track: &str, n: usize, laps: u32, seed: u32) -> Value {
    let cars: Vec<Value> = (0..n)
        .map(|i| json!({ "car_id": format!("car{}", i + 1), "name": format!("Car {}", i + 1), "design": variant(i) }))
        .collect();
    json!({
        "cars": cars,
        "ruleset": rules(),
        "track": read_repo_json(track),
        "laps": laps,
        "seed": seed,
    })
}

fn parse(request: &Value) -> RaceRequest {
    serde_json::from_value(request.clone()).unwrap()
}

fn race(request: &Value) -> RaceResponse {
    api::run_race(&parse(request)).unwrap()
}

fn with_penalty(request: &Value, car: usize, penalty: Value) -> Value {
    let mut r = request.clone();
    r["cars"][car]["penalty_s"] = penalty;
    r
}

fn bytes(r: &RaceResponse) -> String {
    serde_json::to_string(r).unwrap()
}

fn events(r: &RaceResponse) -> &[ReplayEvent] {
    &r.replay.as_ref().unwrap().events
}

/// The time the car at grid index `car` took the flag, from its `finish` event.
fn finish_t(r: &RaceResponse, car: u32) -> Option<f64> {
    events(r)
        .iter()
        .find(|e| e.kind == ReplayEventType::Finish && e.car == car)
        .map(|e| e.t_s)
}

const TRACKS: &[&str] = &[
    "schemas/examples/track.example.json",
    "tracks/copper-quay.json",
    "tracks/hollow-ridge.json",
];

/// Further tracks the searches below may use when the first ones give no race of the shape
/// they need.
const MORE_TRACKS: &[&str] = &["tracks/long-reach.json"];

#[test]
fn absent_and_zero_give_identical_bytes() {
    for track in TRACKS {
        let plain = request_json(track, 3, 2, 7);
        let base = race(&plain);
        for zero in [json!(0), json!(0.0), json!(-0.0)] {
            let mut zeroed = plain.clone();
            for car in zeroed["cars"].as_array_mut().unwrap() {
                car["penalty_s"] = zero.clone();
            }
            let out = race(&zeroed);
            assert_eq!(bytes(&out), bytes(&base), "{track} with penalty_s {zero}");
            assert_eq!(out.result.replay_hash, base.result.replay_hash);
            assert_eq!(out.result.result_hash, base.result.result_hash);
        }
        // No race without a steward penalty has a penalty event at time 0, and no event in it
        // carries a source.
        assert!(
            !events(&base)
                .iter()
                .any(|e| e.kind == ReplayEventType::Penalty && e.t_s == 0.0)
        );
        assert!(events(&base).iter().all(|e| e.source.is_none()));
    }
}

/// The classification row of the car at grid index `car`.
fn row(r: &RaceResponse, car: u32) -> Classification {
    let id = format!("car{}", car + 1);
    r.result
        .classification
        .iter()
        .find(|c| c.car_id == id)
        .cloned()
        .unwrap()
}

/// Least room, s, the constructed penalty leaves on each side of the classified total it aims
/// for, so millisecond rounding of the totals can never decide the order.
const MARGIN_S: f64 = 0.25;

/// A race with the shape the classification test needs, found rather than assumed: the car
/// that crosses first is also P1 before any steward penalty, and the car classified P2 finished
/// on the same lap after it. Returns the request, the unpenalised race, the first car across,
/// the P2 car, and a steward penalty built from the race's own totals that puts the first car
/// across between P2 and P3 (or just behind P2 when nobody else is on the lead lap).
fn race_with_a_beatable_leader() -> (Value, RaceResponse, u32, u32, f64) {
    let mut tried = Vec::new();
    for track in TRACKS.iter().chain(MORE_TRACKS) {
        for n in [3usize, 4, 5] {
            for seed in [7u32, 1, 2, 3, 5, 11, 13] {
                let plain = request_json(track, n, 2, seed);
                let base = race(&plain);
                let laps = base.result.laps;
                let first_across = (0..n as u32)
                    .filter_map(|c| finish_t(&base, c).map(|t| (t, c)))
                    .min_by(|a, b| a.0.total_cmp(&b.0));
                let lead_lap: Vec<&Classification> = base
                    .result
                    .classification
                    .iter()
                    .filter(|c| c.laps_completed == laps)
                    .collect();
                let shape = match (first_across, lead_lap.as_slice()) {
                    (Some((t_first, first)), [p1, p2, rest @ ..])
                        if p1.car_id == format!("car{}", first + 1) =>
                    {
                        let second: u32 = p2.car_id[3..].parse::<u32>().unwrap() - 1;
                        let after = finish_t(&base, second).is_some_and(|t| t > t_first);
                        let lo = p2.total_time_s - p1.total_time_s;
                        let target = match rest.first() {
                            // Halfway between P2's total and P3's.
                            Some(p3) => (p3.total_time_s - p2.total_time_s >= 2.0 * MARGIN_S)
                                .then(|| lo + (p3.total_time_s - p2.total_time_s) / 2.0),
                            None => Some(lo + 1.0),
                        };
                        match target {
                            Some(p) if after && lo >= 0.0 => {
                                Some((first, second, round3(p.max(lo + MARGIN_S))))
                            }
                            _ => None,
                        }
                    }
                    _ => None,
                };
                if let Some((first, second, penalty)) = shape {
                    if penalty <= 600.0 {
                        eprintln!(
                            "{track} n {n} seed {seed}: car{} crosses first, car{} is P2, \
                             steward penalty {penalty} s ({} races tried before)",
                            first + 1,
                            second + 1,
                            tried.len()
                        );
                        return (plain, base, first, second, penalty);
                    }
                }
                tried.push(format!("{track} n {n} seed {seed}"));
            }
        }
    }
    panic!(
        "no race where the first car across is P1 and a later finisher on its lap can be put \
         ahead of it by a steward penalty; tried {tried:?}"
    );
}

/// The car that crosses first carries a steward penalty sized from the race's own totals to
/// drop it behind exactly one later finisher. It is first on the road and second in the
/// classification, and nothing about the driving changes.
#[test]
fn penalised_first_car_across_is_classified_behind_a_later_finisher() {
    let schemas = SchemaSet::load();
    let (plain, base, first, second, penalty) = race_with_a_beatable_leader();
    let laps = base.result.laps;
    let t_first = finish_t(&base, first).unwrap();
    assert_eq!(row(&base, first).laps_completed, laps);
    assert_eq!(row(&base, second).laps_completed, laps);
    assert_eq!(row(&base, first).position, 1);
    assert_eq!(row(&base, second).position, 2);
    assert!(finish_t(&base, second).unwrap() > t_first);

    let penalised_req = with_penalty(&plain, first as usize, json!(penalty));
    let pen = race(&penalised_req);

    // Same driving: frames, contact, laps, top speeds, incidents, fastest lap.
    let (rb, rp) = (base.replay.as_ref().unwrap(), pen.replay.as_ref().unwrap());
    assert_eq!(rp.frames, rb.frames, "frames changed");
    assert_eq!(rp.frame_count, rb.frame_count);
    assert_eq!(rp.cars, rb.cars, "replay cars changed");
    assert_eq!(pen.result.incidents, base.result.incidents);
    assert_eq!(pen.result.fastest_lap, base.result.fastest_lap);

    // The events are the unpenalised ones plus one penalty event at 0, with the penalised
    // car's finish total moved by the penalty.
    let mut expected: Vec<ReplayEvent> = events(&base).to_vec();
    let mut penalty_event = expected[0].clone();
    penalty_event.kind = ReplayEventType::Penalty;
    penalty_event.car = first;
    penalty_event.lap = Some(1);
    penalty_event.time_s = Some(penalty);
    penalty_event.source = Some(PenaltySource::Stewards);
    expected.insert(1, penalty_event);
    for e in &mut expected {
        if e.kind == ReplayEventType::Finish && e.car == first {
            e.time_s = e.time_s.map(|t| t + penalty);
        }
    }
    assert_eq!(events(&pen), expected.as_slice());
    assert_eq!(
        finish_t(&pen, first),
        Some(t_first),
        "it still crosses first"
    );

    // Classification: the car that was P2 wins; the penalised car is P2 with the penalty in its
    // total, its penalty_s, and its gap, and every car behind keeps its place.
    let winner = row(&pen, second);
    let loser = row(&pen, first);
    assert_eq!(winner.position, 1);
    assert_eq!(winner.gap_s, None);
    assert_eq!(loser.position, 2);
    assert_eq!(loser.status, RunStatus::Finished);
    assert_eq!(loser.laps_completed, laps);
    let base_first = row(&base, first);
    let base_penalty = base_first.penalty_s.unwrap_or(0.0);
    assert_eq!(loser.penalty_s, Some(round3(base_penalty + penalty)));
    assert!((loser.total_time_s - (base_first.total_time_s + penalty)).abs() < 0.0015);
    let gap = loser.gap_s.expect("same lap count as the winner");
    assert!((gap - (loser.total_time_s - winner.total_time_s)).abs() < 0.0015);
    assert_eq!(loser.best_lap_s, base_first.best_lap_s);
    assert_eq!(loser.top_speed_kph, base_first.top_speed_kph);
    assert_eq!(loser.overtakes, base_first.overtakes);
    assert_eq!(loser.incident_count, base_first.incident_count);
    assert_eq!(
        row(&pen, second).total_time_s,
        row(&base, second).total_time_s
    );
    for other in base.result.classification.iter().skip(2) {
        let now = pen
            .result
            .classification
            .iter()
            .find(|c| c.car_id == other.car_id)
            .unwrap();
        assert_eq!(now.position, other.position, "{}", other.car_id);
        assert_eq!(now.total_time_s, other.total_time_s, "{}", other.car_id);
    }

    // Different input and result, so different hashes; the output is still schema-valid and
    // deterministic.
    assert_ne!(pen.result.result_hash, base.result.result_hash);
    assert_ne!(pen.result.replay_hash, base.result.replay_hash);
    assert_eq!(bytes(&race(&penalised_req)), bytes(&pen));
    let out = serde_json::to_value(&pen).unwrap();
    schemas.validate("race-result", &out["result"]).unwrap();
    schemas.validate("replay", &out["replay"]).unwrap();
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// The steward penalties the event test gives a four-car field, by grid index: none on car 1,
/// the maximum on car 2, an explicit 0 on car 3, and a fraction of a second on car 4.
const STEWARDS: [(usize, Option<f64>); 4] = [
    (0, None),
    (1, Some(600.0)),
    (2, Some(0.0)),
    (3, Some(12.25)),
];

fn with_stewards(plain: &Value) -> Value {
    let mut req = plain.clone();
    for (car, penalty) in STEWARDS {
        if let Some(p) = penalty {
            req["cars"][car]["penalty_s"] = json!(p);
        }
    }
    req
}

/// What one race pair showed: cars that carry both a steward penalty and track-limits time, and
/// whether the race has a track-limits penalty event.
struct Seen {
    combined: usize,
    limits_event: bool,
}

/// Checks the steward events and totals of `pen` (the race with [`STEWARDS`]) against `base`
/// (the same race without them).
fn check_stewards(label: &str, base: &RaceResponse, pen: &RaceResponse) -> Seen {
    assert_eq!(
        pen.replay.as_ref().unwrap().frames,
        base.replay.as_ref().unwrap().frames,
        "{label}: frames changed"
    );
    assert_eq!(pen.result.incidents, base.result.incidents, "{label}");
    let ev = events(pen);
    assert_eq!(ev[0].kind, ReplayEventType::Start);
    let at_zero: Vec<_> = ev
        .iter()
        .filter(|e| e.kind == ReplayEventType::Penalty && e.t_s == 0.0)
        .map(|e| (e.car, e.lap, e.time_s, e.x, e.y, e.source))
        .collect();
    let stewards = Some(PenaltySource::Stewards);
    assert_eq!(
        at_zero,
        vec![
            (1, Some(1), Some(600.0), None, None, stewards),
            (3, Some(1), Some(12.25), None, None, stewards),
        ],
        "{label}"
    );
    assert_eq!(ev[1].kind, ReplayEventType::Penalty);
    assert_eq!(ev[2].kind, ReplayEventType::Penalty);
    assert_eq!(ev.len(), events(base).len() + 2, "{label}");
    // Every other penalty event is track limits: after time 0 and with no source.
    let limits: Vec<_> = ev
        .iter()
        .filter(|e| e.kind == ReplayEventType::Penalty && e.t_s > 0.0)
        .collect();
    assert!(
        limits.iter().all(|e| e.source.is_none()),
        "{label}: {limits:?}"
    );
    assert!(
        ev.iter()
            .filter(|e| e.source.is_some())
            .all(|e| e.kind == ReplayEventType::Penalty && e.t_s == 0.0)
    );
    let mut combined = 0;
    for (i, steward) in STEWARDS {
        let extra = steward.unwrap_or(0.0);
        let (b, p) = (row(base, i as u32), row(pen, i as u32));
        let limits = b.penalty_s.unwrap_or(0.0);
        if limits > 0.0 && extra > 0.0 {
            combined += 1;
        }
        let expected = (limits + extra > 0.0).then(|| round3(limits + extra));
        assert_eq!(p.penalty_s, expected, "{label} {}", b.car_id);
        assert!(
            (p.total_time_s - (b.total_time_s + extra)).abs() < 0.0015,
            "{label} {}",
            b.car_id
        );
        assert_eq!(p.laps_completed, b.laps_completed);
        assert_eq!(p.best_lap_s, b.best_lap_s);
        assert_eq!(p.incident_count, b.incident_count);
    }
    Seen {
        combined,
        limits_event: !limits.is_empty(),
    }
}

/// The grid index of the car that [`Cutter`] drives in the constructed track-limits race. It
/// carries a steward penalty in [`STEWARDS`].
const CUTTER: usize = 3;

/// The standard driver, except that on one 40 m stretch it steers the whole car beyond the edge
/// on the side it is already on. It cannot avoid track limits there, whatever the ruleset.
struct Cutter {
    driver: Driver,
    from_m: f64,
}

impl RaceDriver for Cutter {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let mut c = self.driver.control(input);
        let p = input.position;
        if p.s_m > self.from_m && p.s_m < self.from_m + 40.0 {
            let away = if p.offset_m < 0.0 { -1.0 } else { 1.0 };
            let target = away * (input.track.width_m() / 2.0 + 2.0);
            c.steer = (0.15 * (target - p.offset_m) - 1.5 * p.heading_error_rad).clamp(-0.6, 0.6);
        }
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.driver, track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        RaceDriver::planned_lap_s(&self.driver)
    }
}

/// `request` with the standard driver in every car but [`CUTTER`], which runs wide at
/// `cut_frac` of the lap.
fn race_with_cutter(request: &Value, cut_frac: f64) -> RaceResponse {
    run_race_with(&parse(request), &mut |i, spec, track, seed, line| {
        let driver = Driver::with_line(spec, track, line, seed);
        if i == CUTTER {
            let from_m = cut_frac * track.length_m();
            Box::new(Cutter { driver, from_m })
        } else {
            Box::new(driver)
        }
    })
    .unwrap()
}

/// One `penalty` event per penalised car at time 0, charged to lap 1, right after the start
/// event in grid order; none for a car with 0. Across tracks and seeds the penalty adds to
/// track-limits time and never changes frames.
#[test]
fn penalty_events_at_time_zero_and_driving_unchanged() {
    // Cars that carry a steward penalty and also go beyond track limits; races with a
    // track-limits penalty event next to the steward ones.
    let mut combined = 0;
    let mut limits_events = 0;
    for (k, track) in TRACKS.iter().enumerate() {
        for seed in [3u32, 11] {
            let plain = request_json(track, 4, 2, seed + k as u32);
            let seen = check_stewards(
                &format!("{track} seed {seed}"),
                &race(&plain),
                &race(&with_stewards(&plain)),
            );
            combined += seen.combined;
            limits_events += usize::from(seen.limits_event);
        }
    }

    // The standard driver rarely leaves the road, so whether those races hold a track-limits
    // excursion depends on the ruleset and the driver of the day. Build one on purpose: a car
    // that carries a steward penalty is made to run wide, and the two penalties must add.
    let mut tried = Vec::new();
    let built = TRACKS.iter().chain(MORE_TRACKS).find_map(|track| {
        [0.35, 0.55, 0.75].into_iter().find_map(|frac| {
            let plain = request_json(track, 4, 2, 3);
            let base = race_with_cutter(&plain, frac);
            let cutter = row(&base, CUTTER as u32);
            let off = base.result.incidents.iter().any(|i| {
                i.kind == IncidentType::TrackLimits
                    && i.car_id.as_deref() == Some(cutter.car_id.as_str())
            });
            if off && cutter.penalty_s.is_some_and(|p| p > 0.0) {
                Some((format!("{track} cutter at {frac}"), plain, base, frac))
            } else {
                tried.push(format!("{track} at {frac}: {:?}", cutter.penalty_s));
                None
            }
        })
    });
    let (label, plain, base, frac) = built
        .unwrap_or_else(|| panic!("the cutter never drew a track-limits penalty; tried {tried:?}"));
    eprintln!(
        "{combined} natural steward and track-limits combinations, {limits_events} natural \
         races with a track-limits event; built {label}"
    );
    let seen = check_stewards(
        &label,
        &base,
        &race_with_cutter(&with_stewards(&plain), frac),
    );
    assert!(
        seen.combined > 0,
        "{label}: the cutter's penalties did not combine"
    );
    assert!(seen.limits_event, "{label}: no track-limits penalty event");
    combined += seen.combined;
    limits_events += usize::from(seen.limits_event);

    assert!(
        combined > 0,
        "no race combined a steward penalty with track limits"
    );
    assert!(
        limits_events > 0,
        "no race had a track-limits penalty event"
    );
}

#[test]
fn out_of_range_penalty_is_invalid_request() {
    let plain = request_json("schemas/examples/track.example.json", 2, 1, 1);
    for bad in [-0.001, -5.0, 600.001, 601.0, 1e300] {
        let req = parse(&with_penalty(&plain, 1, json!(bad)));
        let err = api::run_race(&req).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest, "{bad}");
        assert!(
            err.message.contains("cars[1].penalty_s"),
            "{bad}: {}",
            err.message
        );
    }
    // Non-finite values cannot come from JSON, but a typed request can carry them.
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut req = parse(&plain);
        req.cars[0].penalty_s = Some(bad);
        let err = api::run_race(&req).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest, "{bad}");
    }
    // null and non-numbers do not parse.
    for bad in [json!(null), json!("5"), json!(true)] {
        assert!(
            serde_json::from_value::<RaceRequest>(with_penalty(&plain, 0, bad.clone())).is_err(),
            "{bad}"
        );
    }
    // Both ends of the range are accepted.
    for ok in [0.0, 600.0] {
        assert!(api::run_race(&parse(&with_penalty(&plain, 0, json!(ok)))).is_ok());
    }
}

/// The request round-trips the field as given; absent stays absent.
#[test]
fn race_car_penalty_round_trips() {
    let plain = request_json("schemas/examples/track.example.json", 2, 1, 1);
    let back = serde_json::to_value(parse(&plain)).unwrap();
    assert!(back["cars"][0].get("penalty_s").is_none());
    let with = with_penalty(&plain, 0, json!(7.5));
    let back = serde_json::to_value(parse(&with)).unwrap();
    assert_eq!(back["cars"][0]["penalty_s"], json!(7.5));
}
