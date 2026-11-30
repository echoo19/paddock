//! `run_scripted`: one car, no driver, inputs played from a script.

use serde::Serialize;

use crate::car::CarSpec;
use crate::math::hypot;
use crate::replay::{CarRecorder, FRAME_DT_S, FRAME_HZ, replay_hash};
use crate::track::TrackModel;
use crate::validate::check_ruleset;
use crate::vehicle::{CarState, Controls, STEP_HZ, StepOutput};
use crate::{
    DEFAULT_CAR_ID, DEFAULT_CAR_NAME, Design, Replay, ReplayCar, ReplayChannels, ReplayEvent,
    ReplayEventType, ReplayFormat, ReplayKind, Ruleset, SIM_VERSION, ScriptedFinalState,
    ScriptedInput, ScriptedRequest, ScriptedResponse, SimError, Track,
};

/// Physics steps per replay frame.
const STEPS_PER_FRAME: u64 = (STEP_HZ as u64) / (FRAME_HZ as u64);

/// The request as it enters the hash: every default filled in, `record_replay` removed, in
/// struct field order.
#[derive(Serialize)]
struct NormalizedScripted<'a> {
    design: &'a Design,
    ruleset: &'a Ruleset,
    track: &'a Track,
    seed: u32,
    duration_s: f64,
    initial_speed_ms: f64,
    inputs: &'a [ScriptedInput],
}

/// The script's input at time `t`: the last input with `t_s <= t` (a later entry wins a tie),
/// or all zeros before the first.
fn input_at(inputs: &[ScriptedInput], t: f64) -> Controls {
    let index = inputs.partition_point(|i| i.t_s <= t);
    match index.checked_sub(1).and_then(|i| inputs.get(i)) {
        Some(i) => Controls {
            throttle: i.throttle,
            brake: i.brake,
            steer: i.steer,
        },
        None => Controls::default(),
    }
}

/// Runs a scripted request. See SIM_API.md and PHYSICS.md for the semantics.
pub fn run_scripted(request: &ScriptedRequest) -> Result<ScriptedResponse, SimError> {
    request.check().map_err(SimError::invalid_request)?;
    check_ruleset(&request.ruleset)?;
    let spec = CarSpec::new(&request.design, &request.ruleset)?;
    let track = TrackModel::new(&request.track)?;

    let start = track.start();
    let mut car = CarState::new(
        &spec,
        start.x,
        start.y,
        start.heading,
        request.initial_speed_ms,
    );
    // Scripted runs are not scored: no track-limits rule (no flagged laps, no penalties).
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = vec![ReplayEvent {
        t_s: 0.0,
        kind: ReplayEventType::Start,
        car: 0,
        other_car: None,
        lap: None,
        sector: None,
        time_s: None,
        x: None,
        y: None,
        intensity: None,
        source: None,
    }];

    // Whole steps, then one shorter step for any remainder, so the run ends at duration_s.
    let duration = request.duration_s;
    let full_steps = (duration * STEP_HZ + 1e-6).floor() as u64;
    let remainder = duration - full_steps as f64 / STEP_HZ;

    let mut max_speed = car.speed_ms();
    let mut distance = 0.0;
    let mut t = 0.0;

    let frame = |recorder: &mut CarRecorder, car: &CarState, t: f64| {
        let controls = input_at(&request.inputs, t);
        let steer = controls.steer.clamp(-1.0, 1.0) * spec.max_steer_rad;
        let gear = u8::try_from(car.gear + 1).unwrap_or(u8::MAX);
        recorder.record_frame(&track, car, controls, steer, gear);
    };
    frame(&mut recorder, &car, 0.0);

    let step = |k_dt: (f64, f64),
                car: &mut CarState,
                recorder: &mut CarRecorder,
                events: &mut Vec<ReplayEvent>|
     -> Result<(StepOutput, f64), SimError> {
        let (t0, dt) = k_dt;
        let controls = input_at(&request.inputs, t0);
        let (x0, y0) = (car.x, car.y);
        let on_track = recorder.wheels_on_track(&track, &spec, car);
        let out = car.step_by(&spec, controls, on_track, dt);
        if !car.is_finite() {
            return Err(SimError::internal(format!(
                "the car state became non-finite at t = {:.4} s",
                t0 + dt
            )));
        }
        recorder.after_step(&track, car, &out, t0, t0 + dt, events);
        Ok((out, hypot(car.x - x0, car.y - y0)))
    };

    for k in 0..full_steps {
        let t0 = k as f64 / STEP_HZ;
        let (out, moved) = step((t0, 1.0 / STEP_HZ), &mut car, &mut recorder, &mut events)?;
        distance += moved;
        max_speed = max_speed.max(out.speed_ms);
        t = (k + 1) as f64 / STEP_HZ;
        if (k + 1) % STEPS_PER_FRAME == 0 {
            frame(&mut recorder, &car, t);
        }
    }
    if remainder > 1e-9 {
        let t0 = full_steps as f64 / STEP_HZ;
        let (out, moved) = step((t0, remainder), &mut car, &mut recorder, &mut events)?;
        distance += moved;
        max_speed = max_speed.max(out.speed_ms);
        t = t0 + remainder;
    }
    if !(distance.is_finite() && max_speed.is_finite()) {
        return Err(SimError::internal(
            "the run produced a non-finite distance or speed",
        ));
    }

    let frames = vec![recorder.frames];
    let normalized = NormalizedScripted {
        design: &request.design,
        ruleset: &request.ruleset,
        track: &request.track,
        seed: request.seed,
        duration_s: request.duration_s,
        initial_speed_ms: request.initial_speed_ms,
        inputs: &request.inputs,
    };
    let hash = replay_hash(SIM_VERSION, &normalized, &frames, &events)?;

    let replay = request.record_replay.then(|| {
        let frame_count = frames.first().map_or(0, Vec::len) / crate::REPLAY_CHANNEL_COUNT;
        Replay {
            format: ReplayFormat::Gt3Replay1,
            kind: ReplayKind::TimeTrial,
            sim_version: SIM_VERSION.to_owned(),
            ruleset: request.ruleset.id.clone(),
            seed: request.seed,
            laps: 1,
            track: track.geometry().clone(),
            dt_s: FRAME_DT_S,
            frame_count: u32::try_from(frame_count).unwrap_or(u32::MAX),
            channels: ReplayChannels,
            cars: vec![ReplayCar {
                car_id: DEFAULT_CAR_ID.to_owned(),
                name: request
                    .design
                    .cosmetic
                    .as_ref()
                    .and_then(|c| c.name.clone())
                    .unwrap_or_else(|| DEFAULT_CAR_NAME.to_owned()),
                design: request.design.clone(),
                body: None,
                model: None,
                harness: None,
            }],
            frames: frames.clone(),
            events: events.clone(),
            instinct: None,
            hash: hash.clone(),
        }
    });

    Ok(ScriptedResponse {
        replay_hash: hash,
        replay,
        final_state: ScriptedFinalState {
            t_s: t,
            x: car.x,
            y: car.y,
            heading_rad: car.heading,
            speed_ms: car.speed_ms(),
            yaw_rate_rads: car.yaw_rate,
        },
        max_speed_ms: max_speed,
        distance_m: distance,
    })
}
