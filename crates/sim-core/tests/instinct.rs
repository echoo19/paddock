//! The instinct car in a race (SIM_API.md "The instinct driver"): the `driver` block and its
//! radio, the replay's `instinct` block and the hash, and `stop_at_s` with a `RaceStatus`.
//!
//! Until the driver engineer's network is merged the instinct car runs on the simulator's
//! stand-in (`race::instinct`), so these tests check the race's handling of the instinct car,
//! not how well it drives.

mod common;

use std::cell::RefCell;

use serde_json::{Value, json};
use sim_core::driver::DriverInput;
use sim_core::race::instinct::{Seat, StandInInstinct, first_step_at_or_after, radio_schedule};
use sim_core::race::{RaceDriver, run_race_args_with, run_race_with};
use sim_core::{
    CarDriver, Command, Controls, ErrorCode, RaceArgs, RaceOutput, RaceRequest, RaceResponse,
    RaceStatus, RadioCall, STEP_HZ, TrackModel, api,
};

use common::{SchemaSet, read_repo_json};

fn reference() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

/// The smoke test's race: three cars on the example track, two laps, seed 7.
fn plain() -> Value {
    json!({
        "cars": [
            { "car_id": "reference", "name": "Reference", "design": reference() },
            { "car_id": "minimal", "name": "Minimal", "design": read_repo_json("schemas/examples/design.minimal.json") },
            { "car_id": "third", "name": "Third", "design": reference() }
        ],
        "ruleset": read_repo_json("rules/gt3-v1.json"),
        "track": read_repo_json("schemas/examples/track.example.json"),
        "laps": 2,
        "seed": 7
    })
}

/// The instinct car is at the back of the grid, as in the drive.
const INSTINCT: usize = 2;

/// `plain()` with the instinct in the last car and this radio log.
fn with_radio(radio: Value) -> Value {
    let mut r = plain();
    r["cars"][INSTINCT]["driver"] = json!({ "kind": "instinct", "radio": radio });
    r
}

fn args(request: &Value) -> RaceArgs {
    serde_json::from_value(request.clone()).unwrap()
}

fn run(request: &Value) -> Result<RaceOutput, sim_core::SimError> {
    api::run_race_args(&args(request))
}

fn race(request: &Value) -> RaceResponse {
    run(request).unwrap().into_response().unwrap()
}

fn status(request: &Value) -> RaceStatus {
    run(request).unwrap().into_status().unwrap()
}

fn bytes(r: &RaceResponse) -> String {
    serde_json::to_string(r).unwrap()
}

fn code(request: &Value) -> (ErrorCode, String) {
    match serde_json::from_value::<RaceArgs>(request.clone()) {
        Err(err) => (ErrorCode::InvalidRequest, err.to_string()),
        Ok(a) => {
            let err = api::run_race_args(&a).unwrap_err();
            (err.code, err.message)
        }
    }
}

const LOG: &str = r#"[
    { "t_s": 2.0, "command": "push" },
    { "t_s": 10.5001, "command": "save_tires" },
    { "t_s": 20.0, "command": "defend" },
    { "t_s": 30.25, "command": "balanced" }
]"#;

fn log() -> Value {
    serde_json::from_str(LOG).unwrap()
}

#[test]
fn requests_without_the_new_fields_give_the_same_bytes() {
    let request = plain();
    let a = args(&request);
    assert!(a.drivers.is_empty());
    assert_eq!(a.stop_at_s, None);
    // The whole argument serializes back to the request it was parsed from, defaults written.
    let written = serde_json::to_value(&a).unwrap();
    assert_eq!(common::json_diff(&with_defaults(&request), &written), None);
    let bare: RaceRequest = serde_json::from_value(request.clone()).unwrap();
    let old = api::run_race(&bare).unwrap();
    let new = race(&request);
    assert_eq!(bytes(&new), bytes(&old));
    assert!(new.replay.as_ref().unwrap().instinct.is_none());
    let text = bytes(&new);
    assert!(!text.contains("\"instinct\""));
}

#[test]
fn a_radio_log_re_simulates_to_the_same_hash() {
    let schemas = SchemaSet::load();
    let request = with_radio(log());
    let first = race(&request);
    let again = race(&request);
    assert_eq!(bytes(&first), bytes(&again));
    let replay = first.replay.as_ref().unwrap();
    assert_eq!(replay.hash, first.result.replay_hash);
    let value = serde_json::to_value(replay).unwrap();
    schemas.validate("replay", &value).unwrap();
    schemas
        .validate("race-result", &serde_json::to_value(&first.result).unwrap())
        .unwrap();

    // The block: the car, the layer, the commands as they took effect, a sample per frame.
    let block = replay.instinct.as_ref().unwrap();
    assert_eq!(block.car, INSTINCT as u32);
    assert_eq!(block.layer_size as usize, StandInInstinct::LAYER_SIZE);
    let step = |t: f64| first_step_at_or_after(t) as f64 / STEP_HZ;
    let expected: Vec<RadioCall> = [
        (0.0, Command::Balanced),
        (2.0, Command::Push),
        (step(10.5001), Command::SaveTires),
        (20.0, Command::Defend),
        (30.25, Command::Balanced),
    ]
    .iter()
    .map(|&(t_s, command)| RadioCall { t_s, command })
    .collect();
    assert_eq!(block.commands, expected);
    assert!(step(10.5001) > 10.5001 && step(10.5001) < 10.5001 + 1.0 / STEP_HZ);
    let width = block.layer_size as usize + 3;
    assert_eq!(block.trace.len(), replay.frame_count as usize * width);
    assert!(block.trace.iter().all(|v| (-127..=127).contains(v)));
    // The first frame is before the network ran; later frames carry samples.
    assert!(block.trace[..width].iter().all(|v| *v == 0));
    assert!(block.trace[width..].iter().any(|v| *v != 0));

    // A different log is a different race and a different hash.
    let mut other = log();
    other[1]["t_s"] = json!(12.0);
    let changed = race(&with_radio(other));
    assert_ne!(changed.result.replay_hash, first.result.replay_hash);
    // The radio changes the driving, not only the hash.
    let silent = race(&with_radio(json!([])));
    assert_ne!(silent.replay.as_ref().unwrap().frames, replay.frames);
    assert_ne!(changed.result.result_hash, first.result.result_hash);

    // Two calls that take effect at the same step are the same race, hash included.
    let mut same_step = log();
    same_step[1]["t_s"] = json!(10.5003);
    assert_eq!(
        first_step_at_or_after(10.5003),
        first_step_at_or_after(10.5001)
    );
    assert_eq!(bytes(&race(&with_radio(same_step))), bytes(&first));

    // Without the replay the hashes are the same.
    let mut quiet = request.clone();
    quiet["record_replay"] = json!(false);
    let quiet = race(&quiet);
    assert!(quiet.replay.is_none());
    assert_eq!(quiet.result, first.result);
}

#[test]
fn the_radio_and_the_trace_are_in_the_hash() {
    // The same frames and events with a different trace must hash differently: run the race
    // through `run_race_args_with` with a seat whose trace is shifted by one in one unit.
    struct Shifted(Seat, Vec<i8>);
    impl RaceDriver for Shifted {
        fn control(&mut self, input: &DriverInput<'_>) -> Controls {
            let c = self.0.control(input);
            self.1 = self.0.trace_sample().to_vec();
            if let Some(v) = self.1.first_mut() {
                *v = if *v == 0 { 1 } else { 0 };
            }
            c
        }
        fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
            self.0.line_offset_m(track, s_m)
        }
        fn planned_lap_s(&self) -> f64 {
            self.0.planned_lap_s()
        }
        fn set_command(&mut self, command: Command) {
            self.0.set_command(command);
        }
        fn trace_layer_size(&self) -> usize {
            self.0.trace_layer_size()
        }
        fn trace_sample(&self) -> &[i8] {
            &self.1
        }
    }
    let a = args(&with_radio(log()));
    let base = race(&with_radio(log()));
    let shifted = run_race_args_with(&a, &mut |i, spec, track, seed, line| {
        let seat = Seat::new(spec, track, line, seed);
        if i == INSTINCT {
            Box::new(Shifted(seat, Vec::new()))
        } else {
            Box::new(sim_core::driver::Driver::with_line(spec, track, line, seed))
        }
    })
    .unwrap()
    .into_response()
    .unwrap();
    let (rb, rs) = (base.replay.unwrap(), shifted.replay.unwrap());
    assert_eq!(rs.frames, rb.frames);
    assert_eq!(rs.events, rb.events);
    assert_ne!(rs.instinct, rb.instinct);
    assert_ne!(rs.hash, rb.hash);
    // The result hash covers the request, radio included, not the trace.
    assert_eq!(shifted.result.result_hash, base.result.result_hash);
}

#[test]
fn an_empty_log_is_a_balanced_log_and_the_network_alone() {
    let empty = race(&with_radio(json!([])));
    for radio in [
        json!([{ "t_s": 0.0, "command": "balanced" }]),
        json!([{ "t_s": 1.0, "command": "balanced" }, { "t_s": 5.0, "command": "balanced" }]),
        // Push for no step at all: both calls take effect at the same step.
        json!([{ "t_s": 3.0001, "command": "push" }, { "t_s": 3.0002, "command": "balanced" }]),
    ] {
        assert_eq!(
            bytes(&race(&with_radio(radio.clone()))),
            bytes(&empty),
            "{radio}"
        );
    }
    let block = empty.replay.as_ref().unwrap().instinct.as_ref().unwrap();
    assert_eq!(
        block.commands,
        vec![RadioCall {
            t_s: 0.0,
            command: Command::Balanced
        }]
    );

    // The network alone, driven without any driver block: the same driving.
    let alone = run_race_with(
        &serde_json::from_value(plain()).unwrap(),
        &mut |i, spec, track, seed, line| {
            if i == INSTINCT {
                Box::new(Seat::new(spec, track, line, seed))
            } else {
                Box::new(sim_core::driver::Driver::with_line(spec, track, line, seed))
            }
        },
    )
    .unwrap();
    let (re, ra) = (
        empty.replay.as_ref().unwrap(),
        alone.replay.as_ref().unwrap(),
    );
    assert_eq!(re.frames, ra.frames);
    assert_eq!(re.events, ra.events);
    assert_eq!(empty.result.classification, alone.result.classification);
    assert!(ra.instinct.is_none());
}

#[test]
fn a_call_takes_effect_at_the_first_step_at_or_after_its_time() {
    // On a step boundary, just after one, and between two.
    assert_eq!(first_step_at_or_after(0.0), 0);
    assert_eq!(first_step_at_or_after(1.0), 240);
    assert_eq!(first_step_at_or_after(1.0001), 241);
    assert_eq!(first_step_at_or_after(1.0 + 0.5 / STEP_HZ), 241);
    assert_eq!(first_step_at_or_after(241.0 / STEP_HZ), 241);
    for k in [1u64, 7, 239, 2400, 99_999] {
        let t = k as f64 / STEP_HZ;
        assert_eq!(first_step_at_or_after(t), k, "{t}");
        assert!((first_step_at_or_after(t) as f64 / STEP_HZ) >= t);
    }
    assert_eq!(
        radio_schedule(&[
            RadioCall {
                t_s: 0.0,
                command: Command::Balanced
            },
            RadioCall {
                t_s: 1.0,
                command: Command::Push
            },
            RadioCall {
                t_s: 1.5,
                command: Command::Push
            },
            RadioCall {
                t_s: 2.0001,
                command: Command::Defend
            },
            RadioCall {
                t_s: 2.0002,
                command: Command::SaveTires
            },
        ]),
        vec![(240, Command::Push), (481, Command::SaveTires)]
    );

    // In a race: what the instinct car's driver is told, against the time of each step it
    // drives.
    let seen: RefCell<Vec<(f64, Command)>> = RefCell::new(Vec::new());
    struct Watch<'a>(Seat, Command, &'a RefCell<Vec<(f64, Command)>>);
    impl RaceDriver for Watch<'_> {
        fn control(&mut self, input: &DriverInput<'_>) -> Controls {
            self.2.borrow_mut().push((input.t_s, self.1));
            self.0.control(input)
        }
        fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
            self.0.line_offset_m(track, s_m)
        }
        fn set_command(&mut self, command: Command) {
            self.1 = command;
            self.0.set_command(command);
        }
        fn trace_layer_size(&self) -> usize {
            self.0.trace_layer_size()
        }
        fn trace_sample(&self) -> &[i8] {
            self.0.trace_sample()
        }
    }
    let calls = [
        (1.0, Command::Push),
        (4.0 + 0.3 / STEP_HZ, Command::SaveTires),
        (9.0001, Command::Defend),
    ];
    let radio: Vec<Value> = calls
        .iter()
        .map(|(t, c)| json!({ "t_s": t, "command": c }))
        .collect();
    let a = args(&with_radio(json!(radio)));
    run_race_args_with(&a, &mut |i, spec, track, seed, line| {
        let seat = Seat::new(spec, track, line, seed);
        if i == INSTINCT {
            Box::new(Watch(seat, Command::Defend, &seen))
        } else {
            Box::new(seat)
        }
    })
    .unwrap();
    let seen = seen.into_inner();
    // Balanced is set before the race starts.
    assert_eq!(seen[0], (0.0, Command::Balanced));
    let mut before = Command::Balanced;
    for &(t, command) in &calls {
        let first = seen.iter().position(|&(_, c)| c == command).unwrap();
        assert!(
            seen[first].0 >= t,
            "{command:?} at {t}: first used at {}",
            seen[first].0
        );
        assert!(seen[first - 1].0 < t);
        assert_eq!(seen[first - 1].1, before);
        assert_eq!(seen[first].0, first_step_at_or_after(t) as f64 / STEP_HZ);
        before = command;
    }
}

#[test]
fn at_most_one_instinct_car_and_a_well_formed_radio() {
    let mut two = with_radio(json!([]));
    two["cars"][0]["driver"] = json!({ "kind": "instinct", "radio": [] });
    let (c, message) = code(&two);
    assert_eq!(c, ErrorCode::InvalidRequest);
    assert!(
        message.contains("cars[2].driver") && message.contains("cars[0]"),
        "{message}"
    );

    for (radio, field) in [
        (json!([{ "t_s": -1.0, "command": "push" }]), "radio[0].t_s"),
        (
            json!([{ "t_s": 2.0, "command": "push" }, { "t_s": 2.0, "command": "defend" }]),
            "radio[1].t_s",
        ),
        (
            json!([{ "t_s": 3.0, "command": "push" }, { "t_s": 1.0, "command": "defend" }]),
            "radio[1].t_s",
        ),
    ] {
        let (c, message) = code(&with_radio(radio));
        assert_eq!(c, ErrorCode::InvalidRequest);
        assert!(
            message.contains(&format!("cars[2].driver.{field}")),
            "{message}"
        );
    }
    // Shape: unknown commands, kinds, fields and null are rejected when parsing.
    for driver in [
        json!({ "kind": "instinct", "radio": [{ "t_s": 1.0, "command": "attack" }] }),
        json!({ "kind": "neural", "radio": [] }),
        json!({ "kind": "instinct" }),
        json!({ "kind": "instinct", "radio": [], "note": "x" }),
        json!({ "kind": "instinct", "radio": [{ "t_s": 1.0, "command": "push", "note": "go" }] }),
        Value::Null,
    ] {
        let mut r = plain();
        r["cars"][1]["driver"] = driver.clone();
        assert!(serde_json::from_value::<RaceArgs>(r).is_err(), "{driver}");
    }
    for stop in [json!(0.0), json!(-5.0)] {
        let mut r = plain();
        r["stop_at_s"] = stop.clone();
        let (c, message) = code(&r);
        assert_eq!(c, ErrorCode::InvalidRequest);
        assert!(message.contains("stop_at_s"), "{stop}: {message}");
    }
    let mut r = plain();
    r["stop_at_s"] = Value::Null;
    assert!(serde_json::from_value::<RaceArgs>(r).is_err());
}

#[test]
fn stop_at_s_returns_the_status_at_the_first_step_at_or_after_it() {
    let mut request = with_radio(log());
    request["stop_at_s"] = json!(20.0001);
    let out = run(&request).unwrap();
    let text = serde_json::to_string(&out).unwrap();
    let value: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        value.as_object().unwrap().keys().collect::<Vec<_>>(),
        vec!["status"]
    );
    let s = out.into_status().unwrap();
    assert_eq!(s.t_s, first_step_at_or_after(20.0001) as f64 / STEP_HZ);
    assert_eq!(s.cars.len(), 3);
    let ids: Vec<&str> = s.cars.iter().map(|c| c.car_id.as_str()).collect();
    assert_eq!(ids, ["reference", "minimal", "third"], "grid order");
    let mut by_place = s.cars.clone();
    by_place.sort_by_key(|c| c.position);
    assert_eq!(
        by_place.iter().map(|c| c.position).collect::<Vec<_>>(),
        [1, 2, 3]
    );
    for w in by_place.windows(2) {
        assert!(w[0].progress_m >= w[1].progress_m);
        // The gap behind one car is the gap ahead of the next.
        assert_eq!(w[0].gap_behind_s, w[1].gap_ahead_s);
        let gap = w[1].gap_ahead_s.unwrap();
        assert!(gap > 0.0 && gap < 10.0, "{gap}");
    }
    assert_eq!(by_place[0].gap_ahead_s, None);
    assert_eq!(by_place[2].gap_behind_s, None);
    for c in &s.cars {
        assert!(!c.finished && !c.retired);
        assert!(c.tire_wear_pct.front > 0.0 && c.tire_wear_pct.front < 100.0);
        assert!(c.tire_wear_pct.rear > 0.0 && c.tire_wear_pct.rear < 100.0);
        if c.lap > 0 {
            assert!(c.last_lap_s.is_some());
        }
    }
    // Only the instinct car has a command: the one in force for the step at t (defend from 20).
    assert_eq!(s.cars[INSTINCT].command, Some(Command::Defend));
    assert!(s.cars.iter().take(INSTINCT).all(|c| c.command.is_none()));
    assert!(!text.contains("\"command\":null"));

    // A call exactly at the stop time is in force at it.
    let mut at = request.clone();
    at["stop_at_s"] = json!(20.0);
    assert_eq!(status(&at).cars[INSTINCT].command, Some(Command::Defend));
    let mut before = request.clone();
    // 19.999 s would stop at the step at 20 s, where defend is already in force.
    before["stop_at_s"] = json!(19.99);
    assert_eq!(
        status(&before).cars[INSTINCT].command,
        Some(Command::SaveTires)
    );
    // The standard driver's cars report a status too.
    let mut no_instinct = plain();
    no_instinct["stop_at_s"] = json!(15.0);
    assert!(
        status(&no_instinct)
            .cars
            .iter()
            .all(|c| c.command.is_none())
    );
}

#[test]
fn the_status_does_not_depend_on_what_comes_later() {
    let mut request = with_radio(json!([{ "t_s": 5.0, "command": "push" }]));
    request["stop_at_s"] = json!(25.0);
    let base = status(&request);
    // Calls after the stop.
    let mut later = with_radio(json!([
        { "t_s": 5.0, "command": "push" },
        { "t_s": 25.0001, "command": "save_tires" },
        { "t_s": 40.0, "command": "defend" }
    ]));
    later["stop_at_s"] = json!(25.0);
    assert_eq!(status(&later), base);
    // A longer race: the flag is further away, nothing before it changes.
    let mut longer = request.clone();
    longer["laps"] = json!(5);
    assert_eq!(status(&longer), base);
    // Whether the replay is recorded.
    let mut quiet = request.clone();
    quiet["record_replay"] = json!(false);
    assert_eq!(status(&quiet), base);
    // And it is repeatable byte for byte.
    assert_eq!(
        serde_json::to_string(&status(&request)).unwrap(),
        serde_json::to_string(&base).unwrap()
    );
}

#[test]
fn a_stop_after_the_flag_is_the_end_of_the_race() {
    let full = race(&with_radio(log()));
    let mut request = with_radio(log());
    request["stop_at_s"] = json!(10_000.0);
    let s = status(&request);
    let frames = full.replay.as_ref().unwrap().frame_count;
    // The run ends on the frame after the last car stopped.
    assert!(
        (s.t_s - f64::from(frames - 1) / 20.0).abs() < 1e-9,
        "{} vs {frames}",
        s.t_s
    );
    for row in &full.result.classification {
        let car = s.cars.iter().find(|c| c.car_id == row.car_id).unwrap();
        assert_eq!(car.finished, row.status == sim_core::RunStatus::Finished);
        assert_eq!(car.lap, row.laps_completed);
        assert_eq!(car.best_lap_s, row.best_lap_s);
    }
    assert!(
        s.cars
            .iter()
            .all(|c| c.gap_ahead_s.is_none() || c.gap_ahead_s.unwrap() >= 0.0)
    );
}

#[test]
fn race_args_round_trip() {
    let mut request = with_radio(log());
    request["stop_at_s"] = json!(12.5);
    request["cars"][0]["penalty_s"] = json!(5.0);
    let a = args(&request);
    assert_eq!(a.instinct_car(), Some(INSTINCT));
    assert_eq!(
        a.driver(INSTINCT),
        Some(&CarDriver::with_radio(
            serde_json::from_value(log()).unwrap()
        ))
    );
    let written = serde_json::to_value(&a).unwrap();
    assert_eq!(common::json_diff(&with_defaults(&request), &written), None);
    let back: RaceArgs = serde_json::from_value(serde_json::to_value(&a).unwrap()).unwrap();
    assert_eq!(back, a);
}

/// `request` with the defaults the simulator writes when it serializes a request.
fn with_defaults(request: &Value) -> Value {
    let mut r = request.clone();
    r["contact"] = json!(true);
    r["record_replay"] = json!(true);
    r
}

// ------------------------------------------------------------------------------------------
// Practice: a time trial with the instinct (`TimeTrialRequest.driver`).
// ------------------------------------------------------------------------------------------

fn practice_plain() -> Value {
    json!({
        "design": reference(),
        "ruleset": read_repo_json("rules/gt3-v1.json"),
        "track": read_repo_json("schemas/examples/track.example.json"),
        "laps": 2,
        "seed": 3
    })
}

fn practice(radio: Value) -> Value {
    let mut r = practice_plain();
    r["driver"] = json!({ "kind": "instinct", "radio": radio });
    r
}

fn trial(request: &Value) -> sim_core::TimeTrialResponse {
    let args: sim_core::TimeTrialArgs = serde_json::from_value(request.clone()).unwrap();
    api::run_time_trial_args(&args).unwrap()
}

fn trial_bytes(request: &Value) -> String {
    serde_json::to_string(&trial(request)).unwrap()
}

#[test]
fn a_time_trial_without_a_driver_gives_the_same_bytes() {
    let request = practice_plain();
    let bare: sim_core::TimeTrialRequest = serde_json::from_value(request.clone()).unwrap();
    let old = serde_json::to_string(&api::run_time_trial(&bare).unwrap()).unwrap();
    assert_eq!(trial_bytes(&request), old);
    assert!(!old.contains("\"instinct\""));
}

#[test]
fn practice_with_a_radio_log_re_simulates_and_carries_the_trace() {
    let schemas = SchemaSet::load();
    let request = practice(log());
    let first = trial(&request);
    assert_eq!(
        trial_bytes(&request),
        serde_json::to_string(&first).unwrap()
    );
    let replay = first.replay.as_ref().unwrap();
    assert_eq!(replay.hash, first.telemetry.replay_hash);
    schemas
        .validate("replay", &serde_json::to_value(replay).unwrap())
        .unwrap();
    schemas
        .validate(
            "telemetry",
            &serde_json::to_value(&first.telemetry).unwrap(),
        )
        .unwrap();
    let block = replay.instinct.as_ref().unwrap();
    assert_eq!(block.car, 0);
    assert_eq!(
        block.commands.iter().map(|c| c.command).collect::<Vec<_>>(),
        [
            Command::Balanced,
            Command::Push,
            Command::SaveTires,
            Command::Defend,
            Command::Balanced
        ]
    );
    let step = |t: f64| first_step_at_or_after(t) as f64 / STEP_HZ;
    assert_eq!(
        block.commands.iter().map(|c| c.t_s).collect::<Vec<_>>(),
        [0.0, 2.0, step(10.5001), 20.0, 30.25]
    );
    let width = block.layer_size as usize + 3;
    assert_eq!(block.trace.len(), replay.frame_count as usize * width);
    assert!(block.trace[..width].iter().all(|v| *v == 0));

    // The radio changes the run and the hash; the network alone is a different run.
    let silent = trial(&practice(json!([])));
    assert_ne!(silent.replay.as_ref().unwrap().frames, replay.frames);
    assert_ne!(silent.telemetry.replay_hash, first.telemetry.replay_hash);

    // Without the replay the telemetry is the same.
    let mut quiet = request.clone();
    quiet["record_replay"] = json!(false);
    let quiet = trial(&quiet);
    assert!(quiet.replay.is_none());
    assert_eq!(quiet.telemetry, first.telemetry);
}

#[test]
fn practice_with_an_empty_log_is_a_balanced_log_and_the_network_alone() {
    let empty = trial_bytes(&practice(json!([])));
    for radio in [
        json!([{ "t_s": 0.0, "command": "balanced" }]),
        json!([{ "t_s": 2.0, "command": "balanced" }, { "t_s": 9.0, "command": "balanced" }]),
        json!([{ "t_s": 3.0001, "command": "save_tires" }, { "t_s": 3.0002, "command": "balanced" }]),
    ] {
        assert_eq!(trial_bytes(&practice(radio.clone())), empty, "{radio}");
    }
    // The network alone, without a driver block: the same driving.
    let args: sim_core::TimeTrialArgs = serde_json::from_value(practice_plain()).unwrap();
    let alone = sim_core::time_trial::run_time_trial_with(&args, &mut |spec, track, seed, line| {
        Box::new(Seat::new(spec, track, line, seed))
    })
    .unwrap();
    let empty: sim_core::TimeTrialResponse = serde_json::from_str(&empty).unwrap();
    let (re, ra) = (empty.replay.unwrap(), alone.replay.unwrap());
    assert_eq!(re.frames, ra.frames);
    assert_eq!(re.events, ra.events);
    assert!(ra.instinct.is_none());
}

#[test]
fn practice_rejects_a_bad_radio() {
    for (radio, field) in [
        (
            json!([{ "t_s": -0.5, "command": "push" }]),
            "driver.radio[0].t_s",
        ),
        (
            json!([{ "t_s": 4.0, "command": "push" }, { "t_s": 4.0, "command": "defend" }]),
            "driver.radio[1].t_s",
        ),
    ] {
        let args: sim_core::TimeTrialArgs = serde_json::from_value(practice(radio)).unwrap();
        let err = api::run_time_trial_args(&args).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest);
        assert!(err.message.contains(field), "{}", err.message);
    }
    let mut r = practice_plain();
    r["driver"] = json!({ "kind": "instinct", "radio": [], "laps": 3 });
    assert!(serde_json::from_value::<sim_core::TimeTrialArgs>(r).is_err());
}
