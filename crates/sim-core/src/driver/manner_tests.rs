//! The four manners of the standard driver (`manner.rs`): `balanced` is the driver exactly,
//! `push` is faster than `save_tires` and wears its tires more, and `defend` changes nothing
//! without a rival close behind and covers the inside with one.

use serde_json::json;

use super::instinct::{eval, fixtures};
use super::{Command, DEFEND_SHIFT_M, Driver};
use crate::race::{RaceDriver, run_race, run_race_with};
use crate::time_trial::{run_time_trial, run_with_controller};
use crate::track::TrackModel;
use crate::{Design, RaceRequest, TimeTrialRequest, Track};

fn tracks() -> Vec<(String, Track)> {
    fixtures::public_tracks().unwrap()
}

fn time_trial(track: &Track, design: &Design, laps: u32) -> TimeTrialRequest {
    serde_json::from_value(json!({
        "design": design,
        "ruleset": fixtures::ruleset().unwrap(),
        "track": track,
        "laps": laps,
        "seed": 3,
    }))
    .unwrap()
}

fn two_car_race(track: &Track, front: &Design, back: &Design, laps: u32) -> RaceRequest {
    serde_json::from_value(json!({
        "cars": [
            { "car_id": "front", "name": "Front", "design": front },
            { "car_id": "back", "name": "Back", "design": back },
        ],
        "ruleset": fixtures::ruleset().unwrap(),
        "track": track,
        "laps": laps,
        "seed": 11,
    }))
    .unwrap()
}

#[test]
fn balanced_is_the_standard_driver_byte_for_byte() {
    let reference = fixtures::reference().unwrap();
    for (id, track) in tracks() {
        // A time trial: the standard driver against one set to balanced after a detour through
        // the other manners (their plans are built and kept, and must not leak).
        let req = time_trial(&track, &reference, 2);
        let plain = run_time_trial(&req).unwrap();
        let switched = run_with_controller(&req, &mut |spec, tm, seed| {
            let mut d = Driver::new(spec, tm, seed)
                .with_command(Command::Push)
                .with_command(Command::SaveTires)
                .with_command(Command::Defend)
                .with_command(Command::Balanced);
            Box::new(move |input| d.control(input))
        })
        .unwrap();
        assert_eq!(
            serde_json::to_string(&plain.telemetry).unwrap(),
            serde_json::to_string(&switched.telemetry).unwrap(),
            "{id}: balanced differs from the standard driver"
        );
        // A race: the same.
        let field = fixtures::baseline_designs().unwrap();
        let race = two_car_race(&track, &field[1].1, &reference, 2);
        let plain = run_race(&race).unwrap();
        let switched = run_race_with(&race, &mut |_,
                                                  spec,
                                                  tm,
                                                  seed,
                                                  line|
         -> Box<dyn RaceDriver> {
            Box::new(
                Driver::with_line(spec, tm, line, seed)
                    .with_command(Command::Defend)
                    .with_command(Command::Balanced),
            )
        })
        .unwrap();
        assert_eq!(
            plain.result.result_hash, switched.result.result_hash,
            "{id}"
        );
        assert_eq!(
            plain.result.replay_hash, switched.result.replay_hash,
            "{id}"
        );
    }
}

#[test]
fn push_is_faster_than_save_tires_and_wears_the_tires_more() {
    for (id, design) in fixtures::gate_designs().unwrap().into_iter().take(5) {
        for (tid, track) in tracks() {
            let push = eval::practice(&track, &design, &[Command::Push; 2], None).unwrap();
            let save = eval::practice(&track, &design, &[Command::SaveTires; 2], None).unwrap();
            let bal = eval::practice(&track, &design, &[Command::Balanced; 2], None).unwrap();
            let (p, s, b) = (push[1], save[1], bal[1]);
            assert!(
                p.clean && s.clean && b.clean,
                "{tid} {id}: a lap was not clean"
            );
            assert!(
                p.time_s < b.time_s && b.time_s < s.time_s,
                "{tid} {id}: {p:?} {b:?} {s:?}"
            );
            assert!(p.wear_pct > s.wear_pct, "{tid} {id}: {p:?} {s:?}");
            assert!(b.wear_pct > s.wear_pct, "{tid} {id}: {b:?} {s:?}");
        }
    }
}

/// The defending car's lane off its racing line, sampled every step.
struct Probe {
    driver: Driver,
    shifts: std::rc::Rc<std::cell::RefCell<Vec<f64>>>,
}

impl RaceDriver for Probe {
    fn control(&mut self, input: &super::DriverInput<'_>) -> crate::vehicle::Controls {
        let c = self.driver.control(input);
        self.shifts
            .borrow_mut()
            .push(self.driver.racecraft_debug().0);
        c
    }
    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
    fn planned_lap_s(&self) -> f64 {
        self.driver.planned_lap_s()
    }
}

#[test]
fn defend_is_balanced_alone_and_covers_the_inside_with_a_rival_behind() {
    let reference = fixtures::reference().unwrap();
    let (_, track) = tracks().into_iter().next().unwrap();
    // Alone: identical.
    let req = time_trial(&track, &reference, 2);
    let plain = run_time_trial(&req).unwrap();
    let defending = run_with_controller(&req, &mut |spec, tm, seed| {
        let mut d = Driver::new(spec, tm, seed).with_command(Command::Defend);
        Box::new(move |input| d.control(input))
    })
    .unwrap();
    assert_eq!(
        serde_json::to_string(&plain.telemetry).unwrap(),
        serde_json::to_string(&defending.telemetry).unwrap()
    );
    // With an identical car behind it on the grid: the front car moves off its line, by no more
    // than the defending shift, and the race differs from the balanced one.
    let race = two_car_race(&track, &reference, &reference, 2);
    let run = |command: Command| {
        let shifts = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let r = run_race_with(&race, &mut |i,
                                           spec,
                                           tm,
                                           seed,
                                           line|
         -> Box<dyn RaceDriver> {
            let d = Driver::with_line(spec, tm, line, seed);
            if i == 0 {
                Box::new(Probe {
                    driver: d.with_command(command),
                    shifts: std::rc::Rc::clone(&shifts),
                })
            } else {
                Box::new(d)
            }
        })
        .unwrap();
        let s = shifts.borrow().clone();
        (r, s)
    };
    let (bal, bal_shift) = run(Command::Balanced);
    let (def, def_shift) = run(Command::Defend);
    assert_ne!(bal.result.replay_hash, def.result.replay_hash);
    let most = |v: &[f64]| v.iter().skip(240 * 8).fold(0.0_f64, |m, s| m.max(s.abs()));
    assert!(
        most(&def_shift) > most(&bal_shift) + 0.5,
        "defend moved {} m, balanced {} m",
        most(&def_shift),
        most(&bal_shift)
    );
    assert!(most(&def_shift) <= DEFEND_SHIFT_M + 1e-6);
    let fig = eval::figures(&def, "front");
    assert!(!fig.retired && fig.off_track == 0, "{fig:?}");
}
