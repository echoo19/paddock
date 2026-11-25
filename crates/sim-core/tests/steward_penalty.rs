//! Steward penalties on race cars (`RaceCar.penalty_s`, SIM_API.md "Steward penalties"): absent
//! and 0 give the same bytes, a penalty reorders the classification without touching how any
//! car drives, the replay carries one `penalty` event for it at time 0, and out-of-range values
//! are `invalid_request`.

mod common;

use serde_json::{Value, json};
use sim_core::{
    ErrorCode, PenaltySource, RaceRequest, RaceResponse, ReplayEvent, ReplayEventType, RunStatus,
    api,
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

/// The car that crosses first carries a steward penalty large enough to drop it behind the
/// second car home. It is first on the road and second in the classification, and nothing about
/// the driving changes.
#[test]
fn penalised_first_car_across_is_classified_behind_a_later_finisher() {
    let schemas = SchemaSet::load();
    let plain = request_json("schemas/examples/track.example.json", 3, 2, 7);
    let base = race(&plain);
    let laps = base.result.laps;

    // First and second across the line on the full distance, from the unpenalised race.
    let mut finishers: Vec<(f64, u32)> = (0..3u32)
        .filter_map(|c| finish_t(&base, c).map(|t| (t, c)))
        .collect();
    finishers.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (t_first, first) = finishers[0];
    let (t_second, second) = finishers[1];
    let row = |r: &RaceResponse, car: u32| {
        let id = format!("car{}", car + 1);
        r.result
            .classification
            .iter()
            .find(|c| c.car_id == id)
            .cloned()
            .unwrap()
    };
    assert_eq!(row(&base, first).laps_completed, laps);
    assert_eq!(row(&base, second).laps_completed, laps);
    assert_eq!(row(&base, first).position, 1);
    assert!(t_second > t_first);

    // Enough to fall behind the second car, not the third.
    let penalty = ((t_second - t_first) + 0.5).ceil();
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

    // Classification: the second car home wins; the penalised car is P2 with the penalty in
    // its total, its penalty_s, and its gap.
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
            let base = race(&plain);
            let mut req = with_penalty(&plain, 3, json!(12.25));
            req["cars"][1]["penalty_s"] = json!(600);
            req["cars"][2]["penalty_s"] = json!(0);
            let pen = race(&req);
            assert_eq!(
                pen.replay.as_ref().unwrap().frames,
                base.replay.as_ref().unwrap().frames,
                "{track} seed {seed}"
            );
            let ev = events(&pen);
            assert_eq!(ev[0].kind, ReplayEventType::Start);
            let at_zero: Vec<_> = ev
                .iter()
                .filter(|e| e.kind == ReplayEventType::Penalty && e.t_s == 0.0)
                .map(|e| (e.car, e.lap, e.time_s, e.x, e.y, e.source))
                .collect();
            assert_eq!(
                at_zero,
                vec![
                    (
                        1,
                        Some(1),
                        Some(600.0),
                        None,
                        None,
                        Some(PenaltySource::Stewards)
                    ),
                    (
                        3,
                        Some(1),
                        Some(12.25),
                        None,
                        None,
                        Some(PenaltySource::Stewards)
                    )
                ]
            );
            assert_eq!(ev[1].kind, ReplayEventType::Penalty);
            assert_eq!(ev[2].kind, ReplayEventType::Penalty);
            assert_eq!(ev.len(), events(&base).len() + 2);
            // Every other penalty event is track limits: after time 0 and with no source.
            let limits: Vec<_> = ev
                .iter()
                .filter(|e| e.kind == ReplayEventType::Penalty && e.t_s > 0.0)
                .collect();
            assert!(limits.iter().all(|e| e.source.is_none()), "{limits:?}");
            assert!(
                ev.iter()
                    .filter(|e| e.source.is_some())
                    .all(|e| e.kind == ReplayEventType::Penalty && e.t_s == 0.0)
            );
            if !limits.is_empty() {
                limits_events += 1;
            }
            for (i, extra) in [(1usize, 600.0), (2, 0.0), (3, 12.25), (0, 0.0)] {
                let id = format!("car{}", i + 1);
                let find = |r: &RaceResponse| {
                    r.result
                        .classification
                        .iter()
                        .find(|c| c.car_id == id)
                        .cloned()
                        .unwrap()
                };
                let (b, p) = (find(&base), find(&pen));
                let limits = b.penalty_s.unwrap_or(0.0);
                if limits > 0.0 && extra > 0.0 {
                    combined += 1;
                }
                let expected = (limits + extra > 0.0).then(|| round3(limits + extra));
                assert_eq!(p.penalty_s, expected, "{track} seed {seed} {id}");
                assert!((p.total_time_s - (b.total_time_s + extra)).abs() < 0.0015);
                assert_eq!(p.laps_completed, b.laps_completed);
                assert_eq!(p.best_lap_s, b.best_lap_s);
            }
        }
    }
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
