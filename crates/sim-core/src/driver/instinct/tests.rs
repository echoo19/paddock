//! Tests of the instinct, among them the Phase 10 gate's instinct items (BUILD "Phase 10"):
//! the network's size, `balanced` on the drive's track (Copper Quay) with the reference design
//! and a spread of legal designs (five laps from the back of the grid, no retirement, at most one
//! off-track excursion, within 3% of the standard driver's total time), solo flying laps within
//! 1.5% of the standard driver's on every public track for each of those designs, `push` faster
//! than `save_tires` with more wear, and the training's determinism. Reproducing the committed weights from the
//! seed retrains for minutes and is run by
//! `cargo run --release -p sim-core --example train_instinct -- --check`.

#![allow(clippy::disallowed_methods)] // Test-side arithmetic need not match WASM bit for bit.

use std::sync::Arc;

use super::*;
use crate::driver::Command;
use crate::race::run_race_with;

fn compiled() -> Arc<Net> {
    Arc::new(Net::compiled().unwrap())
}

#[test]
fn the_network_has_two_hidden_layers_and_at_most_ten_thousand_parameters() {
    let net = Net::compiled().unwrap();
    assert_eq!(net.len(), PARAMETERS);
    const { assert!(PARAMETERS <= 10_000) };
    assert_eq!(net.shape(), &Shape::committed());
    assert_eq!(net.shape().parameters(), PARAMETERS);
    let layers = net.layers();
    assert_eq!(layers.len(), 3);
    assert_eq!(layers[0].w.len(), INPUTS * HIDDEN_1);
    assert_eq!(layers[1].w.len(), HIDDEN_1 * LAYER_SIZE);
    assert_eq!(layers[2].w.len(), LAYER_SIZE * OUTPUTS);
    // Trained, not a placeholder.
    assert!(net.params().filter(|p| **p != 0.0).count() > PARAMETERS / 2);
    eprintln!(
        "instinct: {INPUTS} inputs, hidden {HIDDEN_1} and {LAYER_SIZE}, {OUTPUTS} outputs, {PARAMETERS} parameters"
    );
}

#[test]
fn the_weights_file_reads_back_bit_for_bit() {
    let net = Net::compiled().unwrap();
    let text = net.to_text_v1(&["a note".to_string()]).unwrap();
    let again = Net::parse(&text).unwrap();
    assert!(
        net.params()
            .zip(again.params())
            .all(|(a, b)| a.to_bits() == b.to_bits())
    );
    assert_eq!(again.to_text_v1(&["a note".to_string()]).unwrap(), text);
    assert!(Net::parse("gt3-instinct-1\n1 2 3 4\n").is_err());
    assert!(Net::parse(&text.replace("gt3-instinct-1", "other")).is_err());
    let short: String = text.lines().take(10).collect::<Vec<_>>().join("\n");
    assert!(Net::parse(&short).is_err());
    // The committed file is that network in that format: its parameters line for line.
    let committed: Vec<&str> = WEIGHTS.lines().filter(|l| !l.starts_with('#')).collect();
    let written: Vec<&str> = text.lines().filter(|l| !l.starts_with('#')).collect();
    assert_eq!(committed, written);
}

#[test]
fn softsign_is_bounded_odd_and_monotone() {
    let xs = [-1e9, -10.0, -1.0, -0.1, 0.0, 0.1, 1.0, 10.0, 1e9];
    for w in xs.windows(2) {
        assert!(softsign(w[0]) < softsign(w[1]));
    }
    for x in xs {
        assert!(softsign(x).abs() < 1.0);
        assert_eq!(softsign(-x), -softsign(x));
    }
    assert_eq!(softsign(1.0), 0.5);
}

#[test]
fn decode_clamps_and_applies_one_pedal() {
    let c = decode(&[2.0, 0.7, 0.2]);
    assert_eq!((c.steer, c.throttle, c.brake), (1.0, 0.7, 0.0));
    let c = decode(&[-3.0, 0.1, 0.4]);
    assert_eq!((c.steer, c.throttle, c.brake), (-1.0, 0.0, 0.4));
    let c = decode(&[0.25, -1.0, 9.0]);
    assert_eq!((c.steer, c.throttle, c.brake), (0.25, 0.0, 1.0));
}

#[test]
fn the_trace_is_the_last_layer_and_the_controls_scaled_to_127() {
    let tracks = fixtures::public_tracks().unwrap();
    let (_, track) = &tracks[0];
    let design = fixtures::reference().unwrap();
    let samples = std::cell::RefCell::new(Vec::new());
    let req = serde_json::from_value::<crate::TimeTrialRequest>(serde_json::json!({
        "design": design, "ruleset": fixtures::ruleset().unwrap(), "track": track, "laps": 1, "seed": 2,
    }))
    .unwrap();
    crate::time_trial::run_with_controller(&req, &mut |spec, tm, seed| {
        let line = RacingLine::for_car(spec, tm);
        let mut d = InstinctDriver::new(spec, tm, &line, seed);
        assert_eq!(d.trace(), [0; TRACE_WIDTH], "zero before the first step");
        let samples = &samples;
        Box::new(move |input| {
            let c = d.control(input);
            samples
                .borrow_mut()
                .push((d.trace(), d.activations().clone(), c));
            c
        })
    })
    .unwrap();
    let samples = samples.into_inner();
    assert!(samples.len() > 1000);
    let mut lo = [i8::MAX; TRACE_WIDTH];
    let mut hi = [i8::MIN; TRACE_WIDTH];
    for (trace, act, c) in &samples {
        for (k, h) in act.last_hidden().iter().enumerate() {
            assert_eq!(i32::from(trace[k]), (h * 127.0).round() as i32);
        }
        assert_eq!(
            i32::from(trace[LAYER_SIZE]),
            (c.steer * 127.0).round() as i32
        );
        assert_eq!(
            i32::from(trace[LAYER_SIZE + 1]),
            (c.throttle * 127.0).round() as i32
        );
        assert_eq!(
            i32::from(trace[LAYER_SIZE + 2]),
            (c.brake * 127.0).round() as i32
        );
        assert!(trace.iter().all(|v| (-127..=127).contains(v)));
        assert!(trace[LAYER_SIZE + 1] >= 0 && trace[LAYER_SIZE + 2] >= 0);
        for k in 0..TRACE_WIDTH {
            lo[k] = lo[k].min(trace[k]);
            hi[k] = hi[k].max(trace[k]);
        }
    }
    // The panel lights up: most hidden units and all three outputs move during a lap.
    let moving = (0..TRACE_WIDTH).filter(|&k| hi[k] > lo[k]).count();
    assert!(
        moving >= TRACE_WIDTH * 3 / 4,
        "{moving} of {TRACE_WIDTH} move"
    );
    for k in LAYER_SIZE..TRACE_WIDTH {
        assert!(hi[k] - lo[k] > 60, "output {k} spans {}..{}", lo[k], hi[k]);
    }
}

#[test]
fn the_command_reaches_the_network_as_one_hot() {
    let tracks = fixtures::public_tracks().unwrap();
    let (_, track) = &tracks[1];
    let design = fixtures::reference().unwrap();
    let req = serde_json::from_value::<crate::TimeTrialRequest>(serde_json::json!({
        "design": design, "ruleset": fixtures::ruleset().unwrap(), "track": track, "laps": 1, "seed": 2,
    }))
    .unwrap();
    let seen = std::cell::RefCell::new(Vec::new());
    crate::time_trial::run_with_controller(&req, &mut |spec, tm, seed| {
        let line = RacingLine::for_car(spec, tm);
        let mut d = InstinctDriver::new(spec, tm, &line, seed);
        let mut step = 0usize;
        let seen = &seen;
        Box::new(move |input| {
            let c = Command::ALL[(step / 2400) % 4];
            d.set_command(c);
            step += 1;
            let out = d.control(input);
            assert_eq!(
                d.inputs_written(),
                INPUTS,
                "every input written, none left over"
            );
            let x = d.inputs();
            let hot: Vec<f64> = (0..4).map(|k| x[INPUTS - 27 - 4 + k]).collect();
            seen.borrow_mut().push((c, hot));
            out
        })
    })
    .unwrap();
    for (c, hot) in seen.into_inner() {
        for (k, v) in hot.iter().enumerate() {
            assert_eq!(*v, if k == c.index() { 1.0 } else { 0.0 }, "{c:?} {hot:?}");
        }
    }
}

#[test]
fn the_compiled_driver_is_the_network_of_the_weights_file() {
    let tracks = fixtures::public_tracks().unwrap();
    let (_, track) = &tracks[2];
    let design = fixtures::reference().unwrap();
    let (a, _) =
        eval::gate_race(track, &design, 1, 5, Some(compiled()), Command::Balanced).unwrap();
    // The same race built through `InstinctDriver::new`, twice: identical.
    let req: crate::RaceRequest = serde_json::from_value(serde_json::json!({
        "cars": a.result.grid.iter().map(|id| {
            let d = if id == eval::CAR_ID { design.clone() } else {
                fixtures::baseline_designs().unwrap().into_iter().find(|(i, _)| i == id).unwrap().1
            };
            serde_json::json!({ "car_id": id, "name": if id == eval::CAR_ID { "Driven" } else { id.as_str() }, "design": d })
        }).collect::<Vec<_>>(),
        "ruleset": fixtures::ruleset().unwrap(), "track": track, "laps": 1, "seed": 5, "contact": true, "record_replay": false,
    }))
    .unwrap();
    for _ in 0..2 {
        let b = run_race_with(&req, &mut |i,
                                          spec,
                                          tm,
                                          seed,
                                          line|
         -> Box<dyn crate::race::RaceDriver> {
            if i == eval::driven_index() {
                Box::new(InstinctDriver::new(spec, tm, line, seed))
            } else {
                Box::new(crate::driver::Driver::with_line(spec, tm, line, seed))
            }
        })
        .unwrap();
        assert_eq!(a.result.result_hash, b.result.result_hash);
        assert_eq!(a.result.replay_hash, b.result.replay_hash);
    }
}

/// The gate's balanced races on one public track: every design, five laps from the back of the
/// grid, instinct against the standard driver in the same car on the same field and seed.
fn balanced_gate(track_index: usize) {
    let tracks = fixtures::public_tracks().unwrap();
    let (tid, track) = &tracks[track_index];
    let designs = fixtures::gate_designs().unwrap();
    assert!(
        designs.len() >= 11,
        "the reference and at least ten other legal designs"
    );
    assert_eq!(designs[0].0, "reference");
    let net = compiled();
    let mut failures = Vec::new();
    for (did, design) in &designs {
        let (_, standard) = eval::gate_race(track, design, 5, 1, None, Command::Balanced).unwrap();
        let (_, instinct) = eval::gate_race(
            track,
            design,
            5,
            1,
            Some(Arc::clone(&net)),
            Command::Balanced,
        )
        .unwrap();
        let ratio = instinct.total_time_s / standard.total_time_s - 1.0;
        eprintln!(
            "{tid} {did}: standard {:.3} s P{}, instinct {:.3} s P{} ({:+.2}%), {} laps, off track {}, \
             track limits {}, spins {}, contacts {}, retired {}",
            standard.total_time_s,
            standard.position,
            instinct.total_time_s,
            instinct.position,
            100.0 * ratio,
            instinct.laps_completed,
            instinct.off_track,
            instinct.track_limits,
            instinct.spins,
            instinct.contacts,
            instinct.retired
        );
        assert!(
            !standard.retired && standard.laps_completed == 5,
            "{tid} {did}: {standard:?}"
        );
        if instinct.retired || instinct.laps_completed != 5 {
            failures.push(format!("{did}: retired ({instinct:?})"));
        }
        if instinct.off_track > 1 {
            failures.push(format!(
                "{did}: {} off-track excursions",
                instinct.off_track
            ));
        }
        // Within 3% means no more than 3% slower: a standard car held up in traffic where the
        // instinct got by is not a failure of the instinct.
        if ratio > 0.03 {
            failures.push(format!(
                "{did}: {:+.2}% against the standard driver",
                100.0 * ratio
            ));
        }
    }
    assert!(failures.is_empty(), "{tid}: {failures:#?}");
}

#[test]
fn balanced_on_the_drive_track_finishes_cleanly_within_three_percent_of_the_standard_driver() {
    // Copper Quay, the first public track: the track every drive is raced on (BUILD Phase 10).
    // The other public tracks' race figures are printed by `--eval` and not asserted.
    balanced_gate(0);
}

#[test]
fn balanced_solo_laps_are_within_one_and_a_half_percent_of_the_standard_driver_everywhere() {
    let net = compiled();
    let designs = fixtures::gate_designs().unwrap();
    assert!(
        designs.len() >= 11,
        "the reference and at least ten other legal designs"
    );
    let mut failures = Vec::new();
    for (tid, track) in fixtures::public_tracks().unwrap() {
        for (did, design) in &designs {
            // Three laps held in balanced; laps 2 and 3 are flying laps.
            let c = [Command::Balanced; 3];
            let standard = eval::practice(&track, design, &c, None).unwrap();
            let instinct = eval::practice(&track, design, &c, Some(Arc::clone(&net))).unwrap();
            assert_eq!(instinct.len(), 3, "{tid} {did}: {instinct:?}");
            for lap in 1..3 {
                let (s, i) = (standard[lap], instinct[lap]);
                let ratio = i.time_s / s.time_s - 1.0;
                eprintln!(
                    "{tid} {did} lap {}: standard {:.3} s, instinct {:.3} s ({:+.2}%), clean {}",
                    lap + 1,
                    s.time_s,
                    i.time_s,
                    100.0 * ratio,
                    i.clean
                );
                if ratio.abs() > 0.015 {
                    failures.push(format!(
                        "{tid} {did} lap {}: {:+.2}%",
                        lap + 1,
                        100.0 * ratio
                    ));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn push_is_faster_than_save_tires_over_a_lap_and_wears_the_tires_more() {
    let design = fixtures::reference().unwrap();
    let net = compiled();
    for (tid, track) in fixtures::public_tracks().unwrap() {
        // A flying lap in each: the second lap of a practice run held in that command.
        let push =
            eval::practice(&track, &design, &[Command::Push; 2], Some(Arc::clone(&net))).unwrap();
        let save = eval::practice(
            &track,
            &design,
            &[Command::SaveTires; 2],
            Some(Arc::clone(&net)),
        )
        .unwrap();
        let (p, s) = (push[1], save[1]);
        eprintln!(
            "{tid}: push {:.3} s, {:.3} pts of wear; save_tires {:.3} s, {:.3} pts",
            p.time_s, p.wear_pct, s.time_s, s.wear_pct
        );
        assert!(p.time_s < s.time_s, "{tid}: push {p:?}, save_tires {s:?}");
        assert!(
            p.wear_pct > s.wear_pct,
            "{tid}: push {p:?}, save_tires {s:?}"
        );
    }
}

#[test]
fn training_is_deterministic_and_does_not_depend_on_the_thread_count() {
    let mut a = train::Config::quick(7);
    a.threads = 1;
    let mut b = a.clone();
    b.threads = 3;
    let ta = train::train(&a, &mut |_| {}).unwrap();
    let tb = train::train(&b, &mut |_| {}).unwrap();
    let text_a = train::weights_text(&a, &ta);
    assert_eq!(text_a, train::weights_text(&b, &tb));
    assert!(ta.samples > 1000);
    // Another seed trains another network.
    let c = train::Config::quick(8);
    let tc = train::train(&c, &mut |_| {}).unwrap();
    assert_ne!(ta.net, tc.net);
}
