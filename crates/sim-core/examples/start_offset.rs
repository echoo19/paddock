//! How the reference car launches from offset standing starts (`start_offset`), on each public
//! track. Native, for development; WASM is canonical.
//!
//! ```text
//! cargo run --release -p sim-core --example start_offset -- [laps]
//! ```
//!
//! For every track and offset: the run's status, laps, total and best lap, the time the car
//! first exceeds 1 m/s and 10 m/s (the launch), the launch delay against the normal start, and
//! the stall and off-track incidents.

use std::cell::RefCell;
use std::rc::Rc;

use sim_core::driver::{Driver, DriverInput};
use sim_core::time_trial::{Controller, run_args_with_controller};
use sim_core::{
    Design, IncidentType, Ruleset, StartOffset, TimeTrialArgs, TimeTrialRequest, Track, api,
};

fn read<T: serde::de::DeserializeOwned>(relative: &str) -> T {
    let path = format!("{}/../../{relative}", env!("CARGO_MANIFEST_DIR"));
    let text =
        std::fs::read_to_string(&path).unwrap_or_else(|err| panic!("cannot read {path}: {err}"));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{path} does not parse: {err}"))
}

/// First time the speed went above `v`, s.
fn first_above(log: &[(f64, f64)], v: f64) -> f64 {
    log.iter()
        .find(|(_, s)| *s > v)
        .map_or(f64::NAN, |(t, _)| *t)
}

struct Outcome {
    line: String,
    launch_1: f64,
    launch_10: f64,
}

fn run(args: &TimeTrialArgs) -> Outcome {
    let log: Rc<RefCell<Vec<(f64, f64)>>> = Rc::default();
    let sink = Rc::clone(&log);
    let response = run_args_with_controller(args, &mut |spec, track, seed| -> Controller<'_> {
        let mut driver = Driver::new(spec, track, seed);
        let sink = Rc::clone(&sink);
        Box::new(move |input: &DriverInput<'_>| {
            if input.t_s < 10.0 {
                sink.borrow_mut().push((input.t_s, input.car.speed_ms()));
            }
            driver.control(input)
        })
    })
    .unwrap_or_else(|err| panic!("{}: {}", err.code, err.message));
    // The standard driver through a controller must be the run the API gives.
    let official = api::run_time_trial_args(args).expect("the official run");
    assert_eq!(
        official.telemetry.replay_hash, response.telemetry.replay_hash,
        "controller run differs from the official one"
    );
    let t = &response.telemetry;
    let count = |kind: IncidentType| t.incidents.iter().filter(|i| i.kind == kind).count();
    let log = log.borrow();
    let launch_1 = first_above(&log, 1.0);
    let launch_10 = first_above(&log, 10.0);
    let laps: Vec<String> = t.laps.iter().map(|l| format!("{:.3}", l.time_s)).collect();
    Outcome {
        line: format!(
            "{:?} {}/{} total {:.3} best {:?} laps [{}] stall {} off {} limits {} spin {}",
            t.status,
            t.laps_completed,
            t.laps_requested,
            t.total_time_s,
            t.best_lap_s,
            laps.join(", "),
            count(IncidentType::Stall),
            count(IncidentType::OffTrack),
            count(IncidentType::TrackLimits),
            count(IncidentType::Spin),
        ),
        launch_1,
        launch_10,
    }
}

fn main() {
    let laps: u32 = std::env::args()
        .nth(1)
        .map_or(3, |s| s.parse().expect("laps must be a whole number"));
    let design: Design = read("schemas/examples/design.reference.json");
    let ruleset: Ruleset = read("rules/gt3-v1.json");
    let offsets: &[(f64, f64)] = &[
        (0.0, 0.0),
        (0.0, -1.0),
        (0.0, 1.0),
        (5.0, 0.0),
        (5.0, -1.0),
        (5.0, 1.0),
        (2.5, 0.5),
        (0.5, -0.25),
    ];
    for track_file in ["copper-quay", "hollow-ridge", "long-reach"] {
        let track: Track = read(&format!("tracks/{track_file}.json"));
        let request = TimeTrialRequest {
            design: design.clone(),
            ruleset: ruleset.clone(),
            track,
            laps,
            seed: 1,
            record_replay: false,
            car_id: "car".to_owned(),
            name: None,
        };
        let mut base: Option<(f64, f64)> = None;
        println!("{track_file}");
        for &(back_m, lateral_m) in offsets {
            let args = TimeTrialArgs {
                request: request.clone(),
                start_offset: Some(StartOffset { back_m, lateral_m }),
                driver: None,
            };
            let out = run(&args);
            let (b1, b10) = *base.get_or_insert((out.launch_1, out.launch_10));
            println!(
                "  back {back_m:>4} lateral {lateral_m:>5}: >1 m/s at {:.4} s (delay {:+.4}), \
                 >10 m/s at {:.4} s (delay {:+.4}); {}",
                out.launch_1,
                out.launch_1 - b1,
                out.launch_10,
                out.launch_10 - b10,
                out.line
            );
        }
    }
}
