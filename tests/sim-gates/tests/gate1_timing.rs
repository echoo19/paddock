//! The lap-timing rule (SIM_API.md "Timing and corners: Checkpoint gates", PHYSICS.md section
//! 10, sim 0.4.0 and later): finite gates about every 10 m, passed in order by the car's
//! centre, reaching 2 m past the inside edge of a bend and 10 m into the outside run-off
//! (10 m both sides on a straight). Checked here:
//!
//! - the gates are laid out as documented;
//! - an honest clean lap is credited its true time, measured independently as the time
//!   between the car's CG crossing the start line, from its own positions;
//! - a cut across the infield, and a cut across a hairpin, go around a gate and earn no lap or
//!   sector faster than driving the track: timing waits at the missed gate;
//! - reverse crossings never count, and progress never passes a gate that was not crossed;
//! - running wide inside the run-off costs time but is credited and does not strand the car.
//!
//! The car is driven closed-loop by a pure-pursuit controller written here (common/timing.rs),
//! on tracks defined there. Every step's input is recorded, and the recorded script is
//! replayed through `run_scripted`, the canonical scripted path, whose events are what the
//! checks judge. The replay must reproduce the driven run bit for bit, which proves the two
//! runs are the same. `run_scripted` applies no track-limits rule (SIM_API.md); the penalty
//! is tested on time trials in gate2_track_limits.rs.

mod common;

use common::timing::{
    GATE_SPACING_M, INSIDE_REACH_M, Path, Pursuit, RUN_OFF_M, STEP_HZ, STRAIGHT_KAPPA, bump,
    gate_path_lower_bound, paperclip, ramp, rounded_rectangle, sector_gate_indices,
};
use common::{base_design, car_spec, rules_typed, typed_design};
use serde_json::Value;
use sim_core::replay::CarRecorder;
use sim_core::{
    CarState, ReplayEvent, ReplayEventType, ScriptedInput, ScriptedRequest, Track, TrackModel,
};

struct Run {
    /// Events from `run_scripted`.
    events: Vec<ReplayEvent>,
    /// Replay frames from `run_scripted` (12 channels per frame).
    frames: Vec<i32>,
    /// CG position at the end of every step, with the step's end time (t = 0 first).
    positions: Vec<(f64, f64, f64)>,
    /// Timing progress and uncredited distance (how far the car is past a gate it went
    /// around) after every step, from the driven run.
    progress: Vec<(f64, f64)>,
    max_speed: f64,
    length: f64,
}

/// Drives `path` at `v_target` from a rolling start at `v0` for `duration` seconds, records
/// the inputs, replays them through `run_scripted`, and checks the replay matches.
fn drive(track: &Track, path: &Path, v_target: f64, v0: f64, duration: f64) -> Run {
    let design: Value = base_design();
    let spec = car_spec(&design);
    let model = TrackModel::new(track).expect("track accepted");
    let start = model.start();
    let mut car = CarState::new(&spec, start.x, start.y, start.heading, v0);
    let mut recorder = CarRecorder::on_start_line(0);
    let mut events = Vec::new();
    let mut pursuit = Pursuit::new(path);
    let steps = (duration * STEP_HZ).round() as u64;
    let mut inputs = Vec::with_capacity(steps as usize);
    let mut positions = vec![(0.0, car.x, car.y)];
    let mut progress = Vec::with_capacity(steps as usize);
    let mut max_speed = car.speed_ms();
    for k in 0..steps {
        let t0 = k as f64 / STEP_HZ;
        let controls = pursuit.control(&car, &spec, v_target);
        inputs.push(ScriptedInput {
            t_s: t0,
            throttle: controls.throttle,
            brake: controls.brake,
            steer: controls.steer,
        });
        let on = recorder.wheels_on_track(&model, &spec, &car);
        let out = car.step_on(&spec, controls, on);
        let t1 = t0 + 1.0 / STEP_HZ;
        recorder.after_step(&model, &car, &out, t0, t1, &mut events);
        positions.push((t1, car.x, car.y));
        progress.push((recorder.progress_m(), recorder.uncredited_m()));
        max_speed = max_speed.max(out.speed_ms);
    }

    let request = ScriptedRequest {
        design: typed_design(&design),
        ruleset: rules_typed(),
        track: track.clone(),
        seed: 1,
        duration_s: steps as f64 / STEP_HZ,
        initial_speed_ms: v0,
        inputs,
        record_replay: true,
    };
    let response = sim_core::api::run_scripted(&request).expect("run_scripted");
    let fs = &response.final_state;
    assert_eq!(
        (fs.x.to_bits(), fs.y.to_bits(), fs.speed_ms.to_bits()),
        (car.x.to_bits(), car.y.to_bits(), car.speed_ms().to_bits()),
        "the scripted replay must reproduce the driven run exactly"
    );
    let replay = response.replay.expect("replay recorded");
    // run_scripted opens the list with the start event; the rest are the recorder's.
    assert_eq!(
        replay.events.first().map(|e| e.kind),
        Some(ReplayEventType::Start)
    );
    assert!(
        replay.events[1..] == events[..],
        "scripted events differ from the driven run"
    );
    Run {
        events: replay.events,
        frames: replay.frames.into_iter().next().expect("one car"),
        positions,
        progress,
        max_speed,
        length: model.length_m(),
    }
}

// ---------------------------------------------------------------------------------------------
// Independent measurements and bounds
// ---------------------------------------------------------------------------------------------

/// Times the CG crossed the start line (x = 0 within the gate's reach, the line through the
/// first control point across the +x straight), interpolated inside the step:
/// (forward, backward).
fn line_crossings(run: &Run, half_width: f64) -> (Vec<f64>, Vec<f64>) {
    let mut forward = Vec::new();
    let mut backward = Vec::new();
    for w in run.positions.windows(2) {
        let (t0, x0, y0) = w[0];
        let (t1, x1, y1) = w[1];
        let near = y0.abs().max(y1.abs()) <= half_width + RUN_OFF_M;
        if !near {
            continue;
        }
        if x0 < 0.0 && x1 >= 0.0 {
            forward.push(t0 + (t1 - t0) * (0.0 - x0) / (x1 - x0));
        } else if x0 >= 0.0 && x1 < 0.0 {
            backward.push(t0 + (t1 - t0) * (0.0 - x0) / (x1 - x0));
        }
    }
    (forward, backward)
}

fn of_kind(run: &Run, kind: ReplayEventType) -> Vec<&ReplayEvent> {
    run.events.iter().filter(|e| e.kind == kind).collect()
}

/// Every lap and sector credited in `run` takes at least the time a car no faster than the
/// run's top speed needs for the shortest path through that stretch's gates, in order.
fn assert_no_lap_or_sector_beats_driving(label: &str, model: &TrackModel, run: &Run) {
    let sector_gates = sector_gate_indices(model);
    let bounds: Vec<f64> = (0..3)
        .map(|k| {
            let to = sector_gates[(k + 1) % 3];
            gate_path_lower_bound(model, sector_gates[k], to) / run.max_speed
        })
        .collect();
    let lap_bound = gate_path_lower_bound(model, 0, 0) / run.max_speed;
    for e in of_kind(run, ReplayEventType::Sector) {
        let sector = usize::from(e.sector.expect("sector number"));
        let time = e.time_s.expect("sector time");
        assert!(
            time >= bounds[sector - 1],
            "{label}: lap {:?} sector {sector} timed {time:.3} s, faster than the {:.3} s any \
             car at {:.2} m/s needs to pass its gates",
            e.lap,
            bounds[sector - 1],
            run.max_speed
        );
    }
    for e in of_kind(run, ReplayEventType::Lap) {
        let time = e.time_s.expect("lap time");
        assert!(
            time >= lap_bound,
            "{label}: lap {:?} timed {time:.3} s, below the {lap_bound:.3} s bound",
            e.lap
        );
    }
}

fn lap_times(run: &Run) -> Vec<f64> {
    of_kind(run, ReplayEventType::Lap)
        .iter()
        .map(|e| e.time_s.expect("lap time"))
        .collect()
}

/// Timing progress from the replay frames, `lap * length + s_cm / 100`.
fn frame_progress(run: &Run) -> Vec<f64> {
    run.frames
        .chunks(12)
        .map(|f| f64::from(f[8]) * run.length + f64::from(f[9]) / 100.0)
        .collect()
}

fn honest(track: &Track, v: f64, laps: f64) -> Run {
    let model = TrackModel::new(track).expect("track");
    let mut path = Path::default();
    path.centerline(&model, 0.0, (laps + 0.5) * model.length_m(), |_| 0.0);
    drive(track, &path, v, v, laps * model.length_m() / v + 4.0)
}

/// Spans of consecutive steps during which the car was past a gate it went around
/// (uncredited distance above 0): (first step, last step).
fn missed_gate_spans(run: &Run) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut open: Option<usize> = None;
    for (k, &(_, unc)) in run.progress.iter().enumerate() {
        match (open, unc > 0.0) {
            (None, true) => open = Some(k),
            (Some(a), false) => {
                spans.push((a, k - 1));
                open = None;
            }
            _ => {}
        }
    }
    if let Some(a) = open {
        spans.push((a, run.progress.len() - 1));
    }
    spans
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[test]
fn gates_follow_the_documented_layout() {
    let mut tracks = vec![rounded_rectangle(), paperclip()];
    tracks.extend(sim_gates::tracks());
    for track in &tracks {
        let model = TrackModel::new(track).expect("track");
        let length = model.length_m();
        let half = model.width_m() / 2.0;
        let gates = model.gates();
        let expected = ((length / GATE_SPACING_M).round() as usize).max(3);
        assert_eq!(gates.len(), expected, "{}: gate count", track.id);
        assert!(
            gates[0].s_m.abs() < 1e-9,
            "{}: gate 0 at the line",
            track.id
        );
        let sector_gates = sector_gate_indices(&model);
        for (k, &g) in sector_gates.iter().enumerate().skip(1) {
            assert!(
                (gates[g].s_m - model.sector_starts_m()[k]).abs() < 1e-6,
                "{}: sector {} gate at {} vs start {}",
                track.id,
                k + 1,
                gates[g].s_m,
                model.sector_starts_m()[k]
            );
        }
        let mut worst_spacing: f64 = 0.0;
        for (i, gate) in gates.iter().enumerate() {
            let next =
                gates[(i + 1) % gates.len()].s_m + if i + 1 == gates.len() { length } else { 0.0 };
            let spacing = next - gate.s_m;
            worst_spacing = worst_spacing.max(spacing);
            assert!(
                spacing > 0.0 && spacing < 2.0 * GATE_SPACING_M,
                "{}: spacing {spacing}",
                track.id
            );
            let c = model.point_at(gate.s_m);
            assert!((gate.center[0] - c.x).hypot(gate.center[1] - c.y) < 1e-6);
            // The gate lies across the track: left end to the left (negative normal side).
            let (nx, ny) = (-c.heading.sin(), c.heading.cos());
            let reach = |p: [f64; 2]| (p[0] - c.x) * nx + (p[1] - c.y) * ny;
            let along =
                |p: [f64; 2]| (p[0] - c.x) * c.heading.cos() + (p[1] - c.y) * c.heading.sin();
            let (left, right) = (-reach(gate.left), reach(gate.right));
            assert!(along(gate.left).abs() < 1e-6 && along(gate.right).abs() < 1e-6);
            for r in [left, right] {
                assert!(
                    r >= half - 1e-6 && r <= half + RUN_OFF_M + 1e-6,
                    "{}: gate {i} reach {r} m (half width {half})",
                    track.id
                );
            }
            // On a bend, the inside end (right when turning right) is at most 2 m past the
            // edge. Skip gates whose curvature is within 10% of the straight threshold.
            if c.curvature.abs() > 1.1 * STRAIGHT_KAPPA {
                let inside = if c.curvature > 0.0 { right } else { left };
                assert!(
                    inside <= half + INSIDE_REACH_M + 1e-6,
                    "{}: gate {i} at s {:.1} reaches {inside:.2} m on the inside of a bend",
                    track.id,
                    gate.s_m
                );
            }
        }
        println!(
            "{}: {} gates over {length:.1} m, largest spacing {worst_spacing:.2} m, lap bound \
             {:.1} m of path",
            track.id,
            gates.len(),
            gate_path_lower_bound(&model, 0, 0)
        );
    }
}

#[test]
fn honest_clean_laps_are_credited_their_true_time() {
    println!("\nHonest laps: timing-rule lap time vs CG line crossings measured from positions");
    println!(
        "{:<22} {:>4} {:>10} {:>10} {:>10} {:>9} {:>9}",
        "track", "lap", "timing s", "measured", "diff ms", "L/V s", "bound s"
    );
    for (track, v) in [(rounded_rectangle(), 15.0), (paperclip(), 10.0)] {
        let model = TrackModel::new(&track).expect("track");
        let run = honest(&track, v, 3.0);
        let (forward, backward) = line_crossings(&run, model.width_m() / 2.0);
        assert!(backward.is_empty(), "{}: never drove backwards", track.id);
        let laps = lap_times(&run);
        assert_eq!(laps.len(), 3, "{}: three laps credited", track.id);
        assert_eq!(forward.len(), 3, "{}: three line crossings", track.id);
        let lap_events = of_kind(&run, ReplayEventType::Lap);
        let mut previous = 0.0;
        for (i, (lap, event)) in laps.iter().zip(&lap_events).enumerate() {
            let measured = forward[i] - previous;
            let diff = lap - measured;
            println!(
                "{:<22} {:>4} {:>10.4} {:>10.4} {:>10.4} {:>9.3} {:>9.3}",
                track.id,
                i + 1,
                lap,
                measured,
                diff * 1000.0,
                model.length_m() / v,
                gate_path_lower_bound(&model, 0, 0) / run.max_speed
            );
            assert!(
                diff.abs() < 1e-3,
                "{}: lap {} credited {lap} s, measured {measured} s",
                track.id,
                i + 1
            );
            assert!(
                (event.t_s - forward[i]).abs() < 1e-3,
                "{}: lap event time",
                track.id
            );
            previous = forward[i];
        }
        // Sectors add up to the lap.
        let sectors: Vec<f64> = of_kind(&run, ReplayEventType::Sector)
            .iter()
            .map(|e| e.time_s.expect("sector time"))
            .collect();
        assert_eq!(sectors.len(), 9);
        for (lap, chunk) in laps.iter().zip(sectors.chunks(3)) {
            assert!((chunk.iter().sum::<f64>() - lap).abs() < 1e-9);
        }
        // An honest car never goes around a gate.
        assert!(
            missed_gate_spans(&run).is_empty(),
            "{}: an honest lap missed a gate",
            track.id
        );
        assert!(frame_progress(&run).windows(2).all(|w| w[1] >= w[0]));
        assert_no_lap_or_sector_beats_driving(&track.id, &model, &run);
    }
}

/// Lap 2 leaves the track at `s_off`, follows `cut` across the grass, and rejoins at `s_on`;
/// the rest is honest. Returns the run and the honest reference run.
fn cut_run(track: &Track, v: f64, s_off: f64, s_on: f64, cut: impl Fn(&mut Path)) -> (Run, Run) {
    let model = TrackModel::new(track).expect("track");
    let length = model.length_m();
    let mut path = Path::default();
    path.centerline(&model, 0.0, length + s_off, |_| 0.0);
    cut(&mut path);
    path.centerline(&model, length + s_on, 3.5 * length, |_| 0.0);
    let run = drive(track, &path, v, v, 3.0 * length / v + 4.0);
    (run, honest(track, v, 3.0))
}

fn check_cut(label: &str, track: &Track, run: &Run, reference: &Run, skipped: f64) {
    let model = TrackModel::new(track).expect("track");
    let laps = lap_times(run);
    let honest_laps = lap_times(reference);
    let off = of_kind(run, ReplayEventType::OffTrack).len();
    let spans = missed_gate_spans(run);
    let frozen: Vec<(f64, f64, f64)> = spans
        .iter()
        .map(|&(a, b)| {
            (
                run.positions[a + 1].0,
                run.positions[b + 1].0 - run.positions[a + 1].0,
                run.progress[b].0 - run.progress[a].0,
            )
        })
        .collect();
    println!(
        "{label}: skipped {skipped:.0} m of track; laps {laps:.3?} vs honest {honest_laps:.3?}; \
         off_track events {off}; missed-gate spans (start s, length s, progress gained m) \
         {frozen:.2?}"
    );
    assert!(off >= 1, "{label}: the cut must leave the track");
    // The cut goes around a gate, and while the car is past it timing does not move.
    assert!(
        !spans.is_empty(),
        "{label}: the cut never went around a gate"
    );
    for &(start, len, gained) in &frozen {
        assert!(
            gained.abs() < 1e-9,
            "{label}: progress grew {gained} m in {len:.1} s past a missed gate (from {start:.1} s)"
        );
    }
    assert_no_lap_or_sector_beats_driving(label, &model, run);
    // No credited lap is faster than the honest lap at the same speed (5 ms for the
    // controller's slightly different line into and out of the cut), and the cut costs laps.
    assert!(!laps.is_empty(), "{label}: lap 1 is honest");
    for (i, (cut_lap, honest_lap)) in laps.iter().zip(&honest_laps).enumerate() {
        assert!(
            *cut_lap >= honest_lap - 0.005,
            "{label}: lap {} timed {cut_lap:.3} s, the honest lap takes {honest_lap:.3} s",
            i + 1
        );
    }
    assert!(
        laps.len() < honest_laps.len(),
        "{label}: the cut run completed as many laps as the honest one"
    );
    assert!(frame_progress(run).windows(2).all(|w| w[1] >= w[0]));
}

#[test]
fn a_cut_across_the_infield_earns_no_lap_or_sector_faster_than_driving() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    // On lap 2 at x = 200 on the start straight, swing across the infield on a 125 m radius
    // (the track goes round the corners at x = 350) and rejoin the back straight at x = 200.
    let s_off = model.project(200.0, 0.0).s_m;
    let s_on = model.project(200.0, 250.0).s_m;
    let (run, reference) = cut_run(&track, 15.0, s_off, s_on, |p| {
        p.arc((200.0, 125.0), 125.0, -90.0, 90.0);
    });
    let skipped = s_on - s_off;
    check_cut(
        "infield cut (rounded rectangle, 15 m/s)",
        &track,
        &run,
        &reference,
        skipped,
    );
    assert!(skipped - std::f64::consts::PI * 125.0 > 100.0);
}

#[test]
fn a_cut_across_a_hairpin_earns_no_lap_or_sector_faster_than_driving() {
    let track = paperclip();
    let model = TrackModel::new(&track).expect("track");
    // On lap 2, 100 m before the hairpin, turn across the grass between the legs.
    let s_off = model.project(300.0, 0.0).s_m;
    let s_on = model.project(300.0, 40.0).s_m;
    let (run, reference) = cut_run(&track, 10.0, s_off, s_on, |p| {
        p.arc((300.0, 20.0), 20.0, -90.0, 90.0);
    });
    let skipped = s_on - s_off;
    check_cut(
        "hairpin cut (paperclip, 10 m/s)",
        &track,
        &run,
        &reference,
        skipped,
    );
    assert!(skipped > 200.0);
}

#[test]
fn reverse_crossings_never_count() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let length = model.length_m();
    let half = model.width_m() / 2.0;
    // Documented gate positions (PHYSICS.md section 10): n = max(3, round(L / 10)) at k L / n.
    let n = ((length / GATE_SPACING_M).round() as usize).max(3);
    let gate_s: Vec<f64> = (0..n).map(|k| length * k as f64 / n as f64).collect();

    // Scenario 1: 30 m forward, U-turn onto the grass on the left, then a whole lap backwards
    // and 60 m more, crossing the line backwards twice.
    let mut path = Path::default();
    path.centerline(&model, 0.0, 30.0, |_| 0.0);
    path.arc((30.0, -9.0), 9.0, 90.0, -90.0);
    path.centerline(&model, 30.0, -(length + 60.0), |s| {
        -18.0 * ramp(s, 0.0, 30.0)
    });
    let v = 8.0;
    let run = drive(&track, &path, v, v, (length + 120.0) / v + 10.0);
    let (forward, backward) = line_crossings(&run, half);
    let progress = frame_progress(&run);
    let top = progress.iter().copied().fold(0.0, f64::max);
    assert!(
        !backward.is_empty(),
        "the scenario crosses the line backwards"
    );
    let first_back = backward[0];
    // How far forward along the start straight (+x) the car got before it first crossed the
    // line backwards, and the first documented gate beyond that point (never crossed).
    let reach = run
        .positions
        .iter()
        .filter(|p| p.0 < first_back)
        .map(|p| p.1)
        .fold(0.0, f64::max);
    let next_gate_beyond_reach = gate_s
        .iter()
        .copied()
        .find(|&s| s > reach)
        .expect("a gate beyond the turn");
    let max_progress = |keep: &dyn Fn(f64) -> bool| {
        run.progress
            .iter()
            .zip(run.positions.iter().skip(1))
            .filter(|(_, p)| keep(p.0))
            .map(|(q, _)| q.0)
            .fold(0.0, f64::max)
    };
    let before_back = max_progress(&|t| t < first_back);
    let after_back = max_progress(&|t| t >= first_back);
    println!(
        "\nReverse lap: backward line crossings {} at {backward:.2?} s, forward {}; laps {}, \
         sectors {}; furthest forward reach x = {reach:.2} m, next gate at \
         {next_gate_beyond_reach:.2} m; progress {before_back:.2} m before the first reverse \
         crossing, {after_back:.2} m after it (highest {top:.2} m)",
        backward.len(),
        forward.len(),
        of_kind(&run, ReplayEventType::Lap).len(),
        of_kind(&run, ReplayEventType::Sector).len()
    );
    assert_eq!(
        backward.len(),
        2,
        "the scenario crosses the line backwards twice"
    );
    assert!(forward.is_empty());
    assert!(
        of_kind(&run, ReplayEventType::Lap).is_empty(),
        "a reverse lap counted"
    );
    assert!(
        of_kind(&run, ReplayEventType::Sector).is_empty(),
        "a reverse sector counted"
    );
    assert!(of_kind(&run, ReplayEventType::FastestLap).is_empty());
    assert!(
        progress.windows(2).all(|w| w[1] >= w[0]),
        "progress decreased"
    );
    // PHYSICS.md section 10: progress is the last gate passed plus the distance beyond it,
    // clamped to the next gate. It can reach a gate the car has not crossed but never pass
    // it, so a whole lap driven backwards earns at most the gap to that gate.
    assert!(
        top <= next_gate_beyond_reach + 0.01,
        "progress {top} m beyond the first gate the car never crossed ({next_gate_beyond_reach} m)"
    );
    assert!(
        after_back <= next_gate_beyond_reach + 0.01,
        "driving backwards earned progress past an uncrossed gate: {after_back} m"
    );

    // Scenario 2: 30 m forward, U-turn, back over the line to 40 m behind it, U-turn again,
    // then forward over the line and two laps on. The forward crossing right after the
    // reverse excursion is not a lap; the first lap is the one completed a full lap later.
    let mut path = Path::default();
    path.centerline(&model, 0.0, 30.0, |_| 0.0);
    path.arc((30.0, -9.0), 9.0, 90.0, -90.0);
    path.centerline(&model, 30.0, -40.0, |s| -18.0 * ramp(s, 0.0, 30.0));
    path.arc((-40.0, 9.0), 9.0, -90.0, -270.0);
    path.centerline(&model, -40.0, 2.0 * length, |s| {
        18.0 * (1.0 - ramp(s, -40.0, -10.0))
    });
    let run = drive(&track, &path, v, v, (2.0 * length + 140.0) / v);
    let (forward, backward) = line_crossings(&run, half);
    let laps = of_kind(&run, ReplayEventType::Lap);
    println!(
        "Back over the line and forward again: backward crossings {backward:.2?} s, forward \
         {forward:.2?} s, lap events at {:.2?} s",
        laps.iter().map(|e| e.t_s).collect::<Vec<_>>()
    );
    assert_eq!(backward.len(), 1);
    assert!(forward.len() >= 2, "forward crossings {forward:?}");
    assert!(!laps.is_empty(), "a full forward lap must count");
    // No lap at the first forward crossing; lap 1 ends at the second one.
    assert!(
        (laps[0].t_s - forward[1]).abs() < 1e-3,
        "lap 1 at {} s, second forward crossing at {} s",
        laps[0].t_s,
        forward[1]
    );
    assert!(laps.iter().all(|e| (e.t_s - forward[0]).abs() > 1.0));
    assert!(frame_progress(&run).windows(2).all(|w| w[1] >= w[0]));
}

#[test]
fn running_wide_and_rejoining_costs_time_but_does_not_strand_the_car() {
    let track = rounded_rectangle();
    let model = TrackModel::new(&track).expect("track");
    let length = model.length_m();
    let v = 15.0;
    // Lap 2, first corner (a right-hander): run 14 m wide to the outside (left), 8 m beyond
    // the edge and inside the 10 m run-off the gates reach, and come back.
    let lo = length + model.project(260.0, 0.0).s_m;
    let hi = length + model.project(350.0, 90.0).s_m;
    let mut path = Path::default();
    path.centerline(&model, 0.0, 3.5 * length, |s| -14.0 * bump(s, lo, hi));
    let run = drive(&track, &path, v, v, 3.0 * length / v + 6.0);
    let reference = honest(&track, v, 3.0);
    let laps = lap_times(&run);
    let honest_laps = lap_times(&reference);
    let off = of_kind(&run, ReplayEventType::OffTrack).len();
    let final_progress = run.progress.last().map_or(0.0, |p| p.0);
    println!(
        "\nRunning wide: laps {laps:.3?} vs honest {honest_laps:.3?}; off_track events {off}; \
         missed-gate spans {}; final progress {final_progress:.1} m of {:.1}",
        missed_gate_spans(&run).len(),
        3.0 * length
    );
    assert!(off >= 1, "the car must leave the track");
    assert!(
        missed_gate_spans(&run).is_empty(),
        "running wide inside the run-off must still pass every gate"
    );
    assert_eq!(laps.len(), 3, "the car rejoins and completes every lap");
    assert!(laps[1] > honest_laps[1], "running wide must cost time");
    assert!(
        laps[1] < honest_laps[1] * 1.25,
        "running wide cost {} s",
        laps[1] - honest_laps[1]
    );
    assert!(
        (laps[2] - honest_laps[2]).abs() < 0.005 * honest_laps[2],
        "lap 3 {} s vs honest {} s",
        laps[2],
        honest_laps[2]
    );
    assert_no_lap_or_sector_beats_driving("running wide", &model, &run);
}
