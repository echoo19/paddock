//! Where a car-step's time goes, natively: planning, driver control, the physics step, and the
//! timing recorder (projection, gates, replay bookkeeping). Profiling only; WASM is canonical.
//!
//! ```text
//! cargo run --release -p sim-core --example profile_step -- <design.json> <track.json> [seconds]
//! ```

use std::time::Instant;

use sim_core::driver::{Driver, DriverInput, RacingLine, TrackPosition};
use sim_core::math::wrap_angle;
use sim_core::replay::CarRecorder;
use sim_core::time_trial::next_gate_view;
use sim_core::{CarSpec, CarState, Design, Ruleset, StepOutput, Track, TrackModel};

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    let text =
        std::fs::read_to_string(path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: profile_step <design.json> <track.json> [seconds]");
        std::process::exit(2);
    }
    let design: Design = read(&args[1]);
    let track: Track = read(&args[2]);
    let ruleset: Ruleset = read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../rules/paddock-gt-v1.json"
    ));
    let seconds: f64 = args.get(3).map_or(600.0, |s| s.parse().expect("seconds"));
    let spec = CarSpec::new(&design, &ruleset).expect("design");
    let track = TrackModel::new(&track).expect("track");

    let t = Instant::now();
    let line = RacingLine::for_car(&spec, &track);
    let line_s = t.elapsed().as_secs_f64();
    let t = Instant::now();
    let mut driver = Driver::with_line(&spec, &track, &line, 1);
    let profile_s = t.elapsed().as_secs_f64();

    let start = track.start();
    let mut car = CarState::new(&spec, start.x, start.y, start.heading, 0.0);
    let mut recorder = CarRecorder::on_start_line(0)
        .with_track_limits(spec.track_width_m / 2.0, spec.track_limits_penalty_s);
    let mut events = Vec::new();
    let mut last = StepOutput::default();
    let steps = (seconds * sim_core::STEP_HZ) as u64;
    let (mut view_s, mut control_s, mut physics_s, mut record_s) = (0.0, 0.0, 0.0, 0.0);
    let wall = Instant::now();
    for k in 0..steps {
        let t0 = k as f64 / sim_core::STEP_HZ;
        let a = Instant::now();
        let (proj, on_track) = recorder.track_view(&track, &spec, &car);
        let center = track.point_at(proj.s_m);
        let input = DriverInput {
            t_s: t0,
            spec: &spec,
            car: &car,
            last: &last,
            track: &track,
            position: TrackPosition {
                s_m: proj.s_m,
                offset_m: proj.offset_m,
                heading_error_rad: wrap_angle(car.heading - center.heading),
                curvature: center.curvature,
                wheels_on_track: on_track,
                timing_progress_m: recorder.progress_m(),
                next_gate: next_gate_view(&recorder, &track, &car),
            },
            nearby: &[],
        };
        let b = Instant::now();
        let controls = driver.control(&input);
        let c = Instant::now();
        last = car.step_on(&spec, controls, on_track);
        let d = Instant::now();
        recorder.after_step(&track, &car, &last, t0, t0 + sim_core::DT, &mut events);
        if (k + 1) % 12 == 0 {
            recorder.record_frame(&track, &car, controls, 0.0, last.gear);
        }
        let e = Instant::now();
        view_s += (b - a).as_secs_f64();
        control_s += (c - b).as_secs_f64();
        physics_s += (d - c).as_secs_f64();
        record_s += (e - d).as_secs_f64();
    }
    let wall = wall.elapsed().as_secs_f64();
    let us = |s: f64| s / steps as f64 * 1e6;
    println!(
        "planning: racing line {:.1} ms, speed profiles {:.1} ms",
        line_s * 1e3,
        profile_s * 1e3
    );
    println!(
        "{steps} steps, {:.3} us per step wall (timer overhead included)",
        us(wall)
    );
    println!(
        "  track view + input {:.3} us, driver control {:.3} us, physics {:.3} us, recorder {:.3} us",
        us(view_s),
        us(control_s),
        us(physics_s),
        us(record_s)
    );
    println!(
        "laps {} progress {:.0} m",
        recorder.laps_completed(),
        recorder.progress_m()
    );
}
