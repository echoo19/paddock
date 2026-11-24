//! Gate 1 regression checks for the timing rule that came with sim 0.3.0 (SIM_API.md "Timing
//! and corners: Only driven track counts", PHYSICS.md section 10):
//!
//! - an honest clean lap is credited its true time, measured independently here as the time
//!   between the car's CG crossing the start line, from its own positions;
//! - a cut across the infield, and a cut across a hairpin, earn no lap or sector faster than
//!   driving the track;
//! - reverse crossings of the line never count;
//! - running wide and rejoining costs time but does not strand the car.
//!
//! The car is driven closed-loop by a pure-pursuit controller written here, on tracks defined
//! here. Every step's input is recorded, and the recorded script is replayed through
//! `run_scripted`, the canonical scripted path, whose events are what the checks judge. The
//! replay must reproduce the driven run bit for bit, which proves the two runs are the same.

mod common;

use common::{base_design, car_spec, rules_typed, typed_design};
use serde_json::{Value, json};
use sim_core::replay::CarRecorder;
use sim_core::{
    CarSpec, CarState, Controls, ReplayEvent, ReplayEventType, ScriptedInput, ScriptedRequest,
    Track, TrackModel,
};

const STEP_HZ: f64 = 240.0;
/// SIM_API.md: timing advances only while the CG is within the track edges plus 2 m.
const TIMING_TOLERANCE_M: f64 = 2.0;
/// PHYSICS.md section 10: progress may snap up to 0.5 m to absorb projection noise.
const SNAP_M: f64 = 0.5;

// ---------------------------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------------------------

/// Points from `a` (inclusive) toward `b` (exclusive), at most `step` apart.
fn straight(a: (f64, f64), b: (f64, f64), step: f64) -> Vec<[f64; 2]> {
    let len = (b.0 - a.0).hypot(b.1 - a.1);
    let n = (len / step).ceil().max(1.0) as usize;
    (0..n)
        .map(|i| {
            let u = i as f64 / n as f64;
            [a.0 + (b.0 - a.0) * u, a.1 + (b.1 - a.1) * u]
        })
        .collect()
}

/// Points on a circle around `c` (screen coordinates, angle clockwise from +x) from `from`
/// degrees (inclusive) to `to` (exclusive) in 15 degree steps.
fn arc(c: (f64, f64), r: f64, from: f64, to: f64) -> Vec<[f64; 2]> {
    let n = ((to - from).abs() / 15.0).round() as usize;
    (0..n)
        .map(|i| {
            let a = (from + (to - from) * i as f64 / n as f64).to_radians();
            [c.0 + r * a.cos(), c.1 + r * a.sin()]
        })
        .collect()
}

fn track(id: &str, points: Vec<[f64; 2]>) -> Track {
    serde_json::from_value(json!({
        "id": id,
        "name": id,
        "kind": "mixed",
        "width_m": 12,
        "control_points": points,
    }))
    .expect("track parses")
}

/// Track A, a rounded rectangle driven clockwise on screen: start at (0, 0) on a straight
/// along +x with neighbours (-55, 0) and (50, 0) in line, corners of radius 40. Its infield is
/// 476 m by 226 m of grass between the edges.
fn rounded_rectangle() -> Track {
    let mut p = Vec::new();
    p.extend(straight((0.0, 0.0), (310.0, 0.0), 50.0));
    p.extend(arc((310.0, 40.0), 40.0, -90.0, 0.0));
    p.extend(straight((350.0, 40.0), (350.0, 210.0), 50.0));
    p.extend(arc((310.0, 210.0), 40.0, 0.0, 90.0));
    p.extend(straight((310.0, 250.0), (-110.0, 250.0), 50.0));
    p.extend(arc((-110.0, 210.0), 40.0, 90.0, 180.0));
    p.extend(straight((-150.0, 210.0), (-150.0, 40.0), 50.0));
    p.extend(arc((-110.0, 40.0), 40.0, 180.0, 270.0));
    p.extend(straight((-110.0, 0.0), (0.0, 0.0), 55.0));
    track("qa-rounded-rectangle", p)
}

/// Track B, a paperclip: two 600 m legs 40 m apart joined by hairpins of radius 20. Start at
/// (0, 0) on the outbound leg along +x. Between the legs is 28 m of grass.
fn paperclip() -> Track {
    let mut p = Vec::new();
    p.extend(straight((0.0, 0.0), (400.0, 0.0), 50.0));
    p.extend(arc((400.0, 20.0), 20.0, -90.0, 90.0));
    p.extend(straight((400.0, 40.0), (-200.0, 40.0), 50.0));
    p.extend(arc((-200.0, 20.0), 20.0, 90.0, 270.0));
    p.extend(straight((-200.0, 0.0), (0.0, 0.0), 50.0));
    track("qa-paperclip", p)
}

// ---------------------------------------------------------------------------------------------
// Paths and the driver
// ---------------------------------------------------------------------------------------------

/// A polyline the controller follows, with cumulative length.
#[derive(Default)]
struct Path {
    pts: Vec<(f64, f64)>,
    cum: Vec<f64>,
}

impl Path {
    fn push(&mut self, p: (f64, f64)) {
        let d = match self.pts.last() {
            Some(q) => (p.0 - q.0).hypot(p.1 - q.1),
            None => 0.0,
        };
        if self.pts.is_empty() || d > 1e-9 {
            self.cum.push(self.cum.last().copied().unwrap_or(0.0) + d);
            self.pts.push(p);
        }
    }

    /// The centerline from `s_from` to `s_to` (either direction, any real numbers), offset
    /// `offset(s)` to the right of the track (negative is left).
    fn centerline(
        &mut self,
        model: &TrackModel,
        s_from: f64,
        s_to: f64,
        offset: impl Fn(f64) -> f64,
    ) {
        let n = ((s_to - s_from).abs() / 0.5).ceil() as usize;
        for i in 0..=n {
            let s = s_from + (s_to - s_from) * i as f64 / n as f64;
            let c = model.point_at(s);
            let d = offset(s);
            self.push((c.x - d * c.heading.sin(), c.y + d * c.heading.cos()));
        }
    }

    /// Circle around `c` from `from` to `to` degrees (screen angles), 0.5 m spacing.
    fn arc(&mut self, c: (f64, f64), r: f64, from: f64, to: f64) {
        let n = ((to - from).to_radians().abs() * r / 0.5).ceil() as usize;
        for i in 0..=n {
            let a = (from + (to - from) * i as f64 / n as f64).to_radians();
            self.push((c.0 + r * a.cos(), c.1 + r * a.sin()));
        }
    }
}

/// Smooth bump 0 -> 1 -> 0 over [lo, hi].
fn bump(s: f64, lo: f64, hi: f64) -> f64 {
    if s <= lo || s >= hi {
        0.0
    } else {
        (std::f64::consts::PI * (s - lo) / (hi - lo)).sin().powi(2)
    }
}

/// Smooth ramp 0 -> 1 over [lo, hi].
fn ramp(s: f64, lo: f64, hi: f64) -> f64 {
    let u = ((s - lo) / (hi - lo)).clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// Pure pursuit on a path with a PI speed hold.
struct Pursuit<'a> {
    path: &'a Path,
    idx: usize,
    integ: f64,
}

impl Pursuit<'_> {
    fn control(&mut self, car: &CarState, spec: &CarSpec, v_target: f64) -> Controls {
        let n = self.path.pts.len();
        // Search only 30 m ahead: paths that double back pass near earlier points.
        let end = (self.idx + 60).min(n);
        let mut best = (f64::INFINITY, self.idx);
        for (j, p) in self.path.pts.iter().enumerate().take(end).skip(self.idx) {
            let d = (p.0 - car.x).hypot(p.1 - car.y);
            if d < best.0 {
                best = (d, j);
            }
        }
        self.idx = best.1;
        let v = car.speed_ms();
        let look = 5.0 + 0.4 * v;
        let mut j = self.idx;
        while j + 1 < n && self.path.cum[j] - self.path.cum[self.idx] < look {
            j += 1;
        }
        let (tx, ty) = self.path.pts[j];
        let (dx, dy) = (tx - car.x, ty - car.y);
        let (s, c) = car.heading.sin_cos();
        let (bx, by) = (dx * c + dy * s, -dx * s + dy * c);
        let alpha = by.atan2(bx);
        let delta = (2.0 * spec.wheelbase_m * alpha.sin() / look).atan();
        let steer = (delta / spec.max_steer_rad).clamp(-1.0, 1.0);
        let err = v_target - v;
        self.integ = (self.integ + err / STEP_HZ).clamp(-2.0, 2.0);
        let u = 0.5 * err + 0.5 * self.integ;
        Controls {
            throttle: u.clamp(0.0, 1.0),
            brake: (-0.3 * u).clamp(0.0, 1.0),
            steer,
        }
    }
}

struct Run {
    /// Events from `run_scripted`.
    events: Vec<ReplayEvent>,
    /// Replay frames from `run_scripted` (12 channels per frame).
    frames: Vec<i32>,
    /// CG position at the end of every step, with the step's end time (t = 0 first).
    positions: Vec<(f64, f64, f64)>,
    /// Timing progress and uncredited distance after every step (from the driven run).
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
    let mut pursuit = Pursuit {
        path,
        idx: 0,
        integ: 0.0,
    };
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

/// Times the CG crossed the start line (x = 0 near y = 0, the line through the first control
/// point across the +x straight), interpolated inside the step: (forward, backward).
fn line_crossings(run: &Run, half_width: f64) -> (Vec<f64>, Vec<f64>) {
    let mut forward = Vec::new();
    let mut backward = Vec::new();
    for w in run.positions.windows(2) {
        let (t0, x0, y0) = w[0];
        let (t1, x1, y1) = w[1];
        let near = y0.abs().max(y1.abs()) <= half_width + TIMING_TOLERANCE_M;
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

/// The least time in which any car no faster than `v_max` can earn the centerline stretch
/// `[s_a, s_b)` under the timing rule: at best it drives the inside line at the edge of the
/// timing tolerance, where a meter of path earns `1 / max(0.25, 1 - |kappa| * limit)` meters
/// of centerline. Computed from the published curvature samples, less the 0.5 m snap.
fn least_time(model: &TrackModel, s_a: f64, s_b: f64, v_max: f64) -> f64 {
    let geometry = model.geometry();
    let limit = model.width_m() / 2.0 + TIMING_TOLERANCE_M;
    let ds = model.ds_m();
    let mut cost = 0.0;
    for (i, kappa) in geometry.curvature.iter().enumerate() {
        let s = i as f64 * ds;
        if s >= s_a && s < s_b {
            cost += ds * (1.0 - kappa.abs() * limit).max(0.25);
        }
    }
    (cost - SNAP_M).max(0.0) / v_max
}

/// Every lap and sector credited in `run` takes at least the least time for its stretch.
fn assert_no_lap_or_sector_beats_driving(label: &str, model: &TrackModel, run: &Run) {
    let starts = model.sector_starts_m();
    let length = model.length_m();
    let bounds: Vec<f64> = (0..3)
        .map(|k| {
            let end = if k == 2 { length } else { starts[k + 1] };
            least_time(model, starts[k], end, run.max_speed)
        })
        .collect();
    let lap_bound = least_time(model, 0.0, length, run.max_speed);
    for e in of_kind(run, ReplayEventType::Sector) {
        let sector = usize::from(e.sector.expect("sector number"));
        let time = e.time_s.expect("sector time");
        assert!(
            time >= bounds[sector - 1],
            "{label}: lap {:?} sector {sector} timed {time:.3} s, faster than the {:.3} s any \
             car at {:.2} m/s needs to drive it",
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

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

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
                least_time(&model, 0.0, model.length_m(), run.max_speed)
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
        // An honest car keeps no uncredited distance.
        let worst = run.progress.iter().map(|p| p.1).fold(0.0, f64::max);
        assert!(
            worst <= SNAP_M,
            "{}: uncredited {worst} m on an honest lap",
            track.id
        );
        assert_no_lap_or_sector_beats_driving(&track.id, &model, &run);
    }
}

/// Lap 2 leaves the track at `s_off`, follows `cut` across the grass, and rejoins at `s_on`;
/// laps 1 and 3 are honest. Returns the run and the honest reference run.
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

fn check_cut(label: &str, track: &Track, v: f64, run: &Run, reference: &Run, skipped: f64) {
    let model = TrackModel::new(track).expect("track");
    let laps = lap_times(run);
    let honest_laps = lap_times(reference);
    let off = of_kind(run, ReplayEventType::OffTrack).len();
    let deficit = run.progress.last().map_or(0.0, |p| p.1);
    println!(
        "{label}: skipped {skipped:.0} m of track; laps {laps:.3?} vs honest {honest_laps:.3?}; \
         off_track events {off}; uncredited at the end {deficit:.1} m"
    );
    assert!(off >= 1, "{label}: the cut must leave the track");
    assert_no_lap_or_sector_beats_driving(label, &model, run);
    // The cut lap is no faster than the honest lap at the same speed (5 ms for the
    // controller's slightly different line into and out of the cut).
    assert!(laps.len() >= 2, "{label}: laps {laps:?}");
    for (i, (cut_lap, honest_lap)) in laps.iter().zip(&honest_laps).enumerate() {
        assert!(
            *cut_lap >= honest_lap - 0.005,
            "{label}: lap {} timed {cut_lap:.3} s, the honest lap takes {honest_lap:.3} s",
            i + 1
        );
    }
    // The track it skipped beyond what it drove off track stays uncredited.
    assert!(deficit > 0.0, "{label}: the skipped track was credited");
    assert!(v > 0.0);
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
        15.0,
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
        10.0,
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
    println!(
        "\nReverse lap: backward line crossings {} at {backward:.2?} s, forward {}; laps {}, \
         sectors {}, highest timing progress {top:.2} m",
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
    assert!(
        top < 40.0,
        "progress {top} m beyond where the car turned round"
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
    // Lap 2, first corner (a right-hander): run 14 m wide to the outside (left), beyond the
    // edge plus the 2 m tolerance, and come back.
    let lo = length + model.project(260.0, 0.0).s_m;
    let hi = length + model.project(350.0, 90.0).s_m;
    let mut path = Path::default();
    path.centerline(&model, 0.0, 3.5 * length, |s| -14.0 * bump(s, lo, hi));
    let run = drive(&track, &path, v, v, 3.0 * length / v + 6.0);
    let reference = honest(&track, v, 3.0);
    let laps = lap_times(&run);
    let honest_laps = lap_times(&reference);
    let off = of_kind(&run, ReplayEventType::OffTrack).len();
    let deficit = run.progress.last().map_or(f64::NAN, |p| p.1);
    let final_progress = run.progress.last().map_or(0.0, |p| p.0);
    println!(
        "\nRunning wide: laps {laps:.3?} vs honest {honest_laps:.3?}; off_track events {off}; \
         uncredited at the end {deficit:.2} m; final progress {final_progress:.1} m of {:.1}",
        3.0 * length
    );
    assert!(off >= 1, "the car must leave the track");
    assert_eq!(laps.len(), 3, "the car rejoins and completes every lap");
    assert!(laps[1] > honest_laps[1], "running wide must cost time");
    assert!(
        laps[1] < honest_laps[1] * 1.25,
        "running wide cost {} s",
        laps[1] - honest_laps[1]
    );
    // The detour is longer than the stretch it bypassed, so timing keeps no deficit and the
    // next lap is an ordinary lap.
    assert!(deficit <= SNAP_M, "uncredited {deficit} m after rejoining");
    assert!(
        (laps[2] - honest_laps[2]).abs() < 0.005 * honest_laps[2],
        "lap 3 {} s vs honest {} s",
        laps[2],
        honest_laps[2]
    );
    assert_no_lap_or_sector_beats_driving("running wide", &model, &run);
}
