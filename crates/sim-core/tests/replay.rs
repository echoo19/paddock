//! Scripted runs and replay recording: schema validity, the documented hash, determinism,
//! input timing, sticky flags, and interpolated line crossings.

mod common;

use serde_json::{Value, json};
use sim_core::replay::CarRecorder;
use sim_core::{
    CarState, ReplayEventType, ScriptedRequest, ScriptedResponse, StepOutput, Track, TrackModel,
    api, hash::sha256_hex, replay_flags,
};

use common::{SchemaSet, read_repo_json};

fn request(extra: Value) -> ScriptedRequest {
    let mut value = json!({
        "design": read_repo_json("schemas/examples/design.reference.json"),
        "ruleset": read_repo_json("rules/paddock-gt-v1.json"),
        "track": read_repo_json("schemas/examples/track.example.json"),
        "seed": 7,
        "duration_s": 20.0,
        "inputs": [
            { "t_s": 0, "throttle": 1, "brake": 0, "steer": 0 },
            { "t_s": 5, "throttle": 0, "brake": 0.8, "steer": 0 },
            { "t_s": 7.5, "throttle": 0.6, "brake": 0, "steer": 0.3 }
        ],
    });
    for (k, v) in extra.as_object().unwrap() {
        value[k] = v.clone();
    }
    serde_json::from_value(value).unwrap()
}

fn run(req: &ScriptedRequest) -> ScriptedResponse {
    api::run_scripted(req).unwrap()
}

/// The replay hash recomputed from SIM_API.md, independently of the simulator's code.
fn documented_hash(req: &ScriptedRequest, response: &ScriptedResponse) -> String {
    let s = |v: &dyn erased::Ser| v.json();
    let request = format!(
        "{{\"design\":{},\"ruleset\":{},\"track\":{},\"seed\":{},\"duration_s\":{},\"initial_speed_ms\":{},\"inputs\":{}}}",
        s(&req.design),
        s(&req.ruleset),
        s(&req.track),
        s(&req.seed),
        s(&req.duration_s),
        s(&req.initial_speed_ms),
        s(&req.inputs),
    );
    let replay = response.replay.as_ref().unwrap();
    let mut bytes = format!("paddock-replay-1\n{}\n{request}\n", replay.sim_version).into_bytes();
    for car in &replay.frames {
        for v in car {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
    }
    bytes.extend_from_slice(serde_json::to_string(&replay.events).unwrap().as_bytes());
    sha256_hex(&bytes)
}

mod erased {
    pub trait Ser {
        fn json(&self) -> String;
    }
    impl<T: serde::Serialize> Ser for T {
        fn json(&self) -> String {
            serde_json::to_string(self).unwrap()
        }
    }
}

#[test]
fn replay_matches_schema_and_documented_hash() {
    let req = request(json!({}));
    let out = run(&req);
    let replay = out.replay.as_ref().unwrap();
    let json = serde_json::to_value(replay).unwrap();
    SchemaSet::load().validate("replay", &json).unwrap();

    assert_eq!(replay.sim_version, "0.6.0");
    assert_eq!(replay.laps, 1);
    assert_eq!(replay.seed, 7);
    assert_eq!(replay.dt_s, 0.05);
    assert_eq!(replay.frame_count, 401, "frames at 0, 0.05, ..., 20.0");
    assert_eq!(replay.frames[0].len(), 401 * 12);
    assert_eq!(replay.hash, out.replay_hash);
    assert_eq!(out.final_state.t_s, 20.0);
    assert_eq!(replay.events[0].kind, ReplayEventType::Start);
    for pair in replay.events.windows(2) {
        assert!(pair[0].t_s <= pair[1].t_s, "events in time order");
    }
    assert_eq!(documented_hash(&req, &out), out.replay_hash);

    // Frame 0 is the start pose, on lap 0 at s = 0, in first gear.
    let f = &replay.frames[0];
    let start = &replay.track.start;
    assert_eq!(f[0], (start.x * 100.0).round() as i32);
    assert_eq!(f[1], (start.y * 100.0).round() as i32);
    assert_eq!((f[7], f[8], f[9]), (1, 0, 0));
    let length_cm = replay.track.length_m * 100.0;
    for frame in replay.frames[0].chunks(12) {
        assert!(frame[9] >= 0 && f64::from(frame[9]) < length_cm);
        assert!(frame[2] > -3142 && frame[2] <= 3142);
        assert!((0..=1000).contains(&frame[10]));
    }
}

#[test]
fn same_request_same_bytes_and_seed_enters_the_hash() {
    let a = run(&request(json!({})));
    let b = run(&request(json!({})));
    assert_eq!(
        serde_json::to_string(&a).unwrap(),
        serde_json::to_string(&b).unwrap()
    );
    let other_seed = run(&request(json!({ "seed": 8 })));
    assert_ne!(other_seed.replay_hash, a.replay_hash);
    // The physics ignores the seed.
    assert_eq!(other_seed.replay.unwrap().frames, a.replay.unwrap().frames);
    let quiet = run(&request(json!({ "record_replay": false })));
    assert!(quiet.replay.is_none());
    assert_eq!(quiet.replay_hash, a.replay_hash);
}

#[test]
fn inputs_switch_exactly_at_their_time() {
    let out = run(&request(json!({})));
    let frames = &out.replay.unwrap().frames[0];
    let frame = |k: usize| &frames[k * 12..k * 12 + 12];
    // t = 4.95 s: full throttle. t = 5.0 s: 80% brake.
    assert_eq!((frame(99)[5], frame(99)[6]), (100, 0));
    assert_eq!((frame(100)[5], frame(100)[6]), (0, 80));
    // t = 7.5 s: 60% throttle and steer 0.3 of 0.4 rad lock.
    assert_eq!((frame(150)[5], frame(150)[4]), (60, 120));

    // Before the first input everything is zero; a tie at the same time takes the later one.
    let req = request(json!({ "duration_s": 2.0, "inputs": [
        { "t_s": 1, "throttle": 1, "brake": 0, "steer": 0 },
        { "t_s": 1, "throttle": 0.5, "brake": 0, "steer": 0 }
    ]}));
    let out = run(&req);
    let frames = &out.replay.unwrap().frames[0];
    assert_eq!(frames[19 * 12 + 5], 0);
    assert_eq!(frames[19 * 12 + 3], 0, "no input, no movement");
    assert_eq!(frames[20 * 12 + 5], 50);
}

#[test]
fn durations_that_are_not_whole_steps_end_on_time() {
    for duration in [0.001, 0.37, 12.345] {
        let out = run(&request(json!({ "duration_s": duration })));
        assert_eq!(out.final_state.t_s, duration);
        let replay = out.replay.unwrap();
        assert_eq!(replay.frame_count, (duration * 20.0).floor() as u32 + 1);
    }
}

#[test]
fn flags_are_sticky_and_marks_follow_the_wheels() {
    // Brake hard from speed with a reference car: the fronts lock at low speed.
    let out = run(&request(json!({
        "duration_s": 6.0, "initial_speed_ms": 50.0,
        "inputs": [{ "t_s": 0, "throttle": 0, "brake": 1, "steer": 0 }]
    })));
    let frames = &out.replay.unwrap().frames[0];
    let flags: Vec<i32> = frames.chunks(12).map(|f| f[11]).collect();
    let lock = flags.iter().any(|f| f & replay_flags::LOCKUP != 0);
    assert!(lock, "front lockup expected");
    let marked = flags
        .iter()
        .find(|f| *f & replay_flags::LOCKUP != 0)
        .unwrap();
    assert!(marked & replay_flags::TIRE_MARK_FL != 0 && marked & replay_flags::TIRE_MARK_FR != 0);
    assert_eq!(flags[0], 0, "nothing has happened at t = 0");

    // Full throttle from a standstill in a RWD car: rear wheelspin marks.
    let out = run(&request(json!({
        "duration_s": 2.0, "inputs": [{ "t_s": 0, "throttle": 1, "brake": 0, "steer": 0 }]
    })));
    let frames = &out.replay.unwrap().frames[0];
    let spin = frames
        .chunks(12)
        .map(|f| f[11])
        .find(|f| f & replay_flags::WHEELSPIN != 0)
        .expect("wheelspin");
    assert!(spin & replay_flags::TIRE_MARK_RL != 0 && spin & replay_flags::TIRE_MARK_RR != 0);
    assert!(spin & (replay_flags::TIRE_MARK_FL | replay_flags::TIRE_MARK_FR) == 0);
}

#[test]
fn driving_off_the_track_is_flagged_and_reported() {
    // Flat out straight ahead: the example ring's first straight ends and the car leaves.
    let out = run(&request(json!({
        "duration_s": 15.0, "inputs": [{ "t_s": 0, "throttle": 1, "brake": 0, "steer": 0 }]
    })));
    let replay = out.replay.unwrap();
    let off = replay
        .events
        .iter()
        .find(|e| e.kind == ReplayEventType::OffTrack)
        .expect("off_track event");
    assert!(off.x.is_some() && off.y.is_some());
    assert!(
        replay.frames[0]
            .chunks(12)
            .any(|f| f[11] & replay_flags::OFF_TRACK != 0)
    );
    assert!(out.distance_m > 150.0);

    // The off-track surface costs speed: the same 15 s on the open plane (all wheels on the
    // track surface) ends faster.
    let request = request(json!({}));
    let spec = sim_core::CarSpec::new(&request.design, &request.ruleset).unwrap();
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..(15 * 240) {
        car.step(
            &spec,
            sim_core::Controls {
                throttle: 1.0,
                brake: 0.0,
                steer: 0.0,
            },
        );
    }
    assert!(
        out.final_state.speed_ms < car.speed_ms() - 5.0,
        "off track {} m/s, on the plane {} m/s",
        out.final_state.speed_ms,
        car.speed_ms()
    );
    let flags = replay.frames[0].chunks(12).map(|f| f[11]);
    assert!(flags.clone().any(|f| f & replay_flags::OFF_TRACK != 0));
}

#[test]
fn line_crossings_are_interpolated_inside_the_step() {
    // Move a car along the centerline at a constant 37 m/s, step by step, and check the
    // sector and lap times are exact rather than snapped to the 1/240 s step.
    let track: Track =
        serde_json::from_value(read_repo_json("schemas/examples/track.example.json")).unwrap();
    let model = TrackModel::new(&track).unwrap();
    let ruleset = serde_json::from_value(read_repo_json("rules/paddock-gt-v1.json")).unwrap();
    let design =
        serde_json::from_value(read_repo_json("schemas/examples/design.reference.json")).unwrap();
    let spec = sim_core::CarSpec::new(&design, &ruleset).unwrap();
    let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 0.0);
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = Vec::new();
    let speed = 37.0;
    let length = model.length_m();
    let total = 2.0 * length / speed + 1.0;
    let mut k = 0u32;
    loop {
        let t0 = f64::from(k) / 240.0;
        let t1 = f64::from(k + 1) / 240.0;
        if t0 > total {
            break;
        }
        let p = model.point_at(speed * t1);
        car.x = p.x;
        car.y = p.y;
        car.heading = p.heading;
        recorder.after_step(&model, &car, &StepOutput::default(), t0, t1, &mut events);
        k += 1;
    }
    let laps: Vec<_> = events
        .iter()
        .filter(|e| e.kind == ReplayEventType::Lap)
        .collect();
    assert_eq!(laps.len(), 2);
    let lap_time = length / speed;
    for (i, lap) in laps.iter().enumerate() {
        assert_eq!(lap.lap, Some(i as u32 + 1));
        // Exact up to the chord-versus-arc difference of the sampled centerline.
        assert!(
            (lap.time_s.unwrap() - lap_time).abs() < 2e-3,
            "{:?} vs {lap_time}",
            lap.time_s
        );
        assert!((lap.t_s - lap_time * (i + 1) as f64).abs() < 4e-3);
    }
    let sectors: Vec<_> = events
        .iter()
        .filter(|e| e.kind == ReplayEventType::Sector)
        .collect();
    assert_eq!(sectors.len(), 6);
    assert_eq!(sectors[3].lap, Some(2));
    assert_eq!(sectors[3].sector, Some(1));
    for s in &sectors {
        assert!(
            (s.time_s.unwrap() - lap_time / 3.0).abs() < 2e-3,
            "{:?}",
            s.time_s
        );
    }
    let fastest = events
        .iter()
        .filter(|e| e.kind == ReplayEventType::FastestLap)
        .count();
    assert!(fastest >= 1);
    assert_eq!(recorder.laps_completed(), 2);
}
