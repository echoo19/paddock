//! Cutting the track never pays: over a stretch where lines across the run-off are shorter
//! than any line on the pavement, every line that breaks track limits takes at least as long,
//! once its track-limits penalty is added, as the best line that stays within limits, for
//! ordinary and extreme cars alike.

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

mod common;

use serde_json::{Value, json};
use sim_core::replay::CarRecorder;
use sim_core::{CarSpec, CarState, Controls, Design, Ruleset, Track, TrackModel};

use common::read_repo_json;

fn rules() -> Ruleset {
    serde_json::from_value(read_repo_json("rules/formula-a-v1.json")).unwrap()
}

fn design(edit: impl FnOnce(&mut Value)) -> Design {
    let mut d = read_repo_json("schemas/examples/design.reference.json");
    edit(&mut d);
    serde_json::from_value(d).unwrap()
}

/// A closed circuit whose first stretch, along +x from x = 0 to x = 120, follows `feature`
/// (centerline y at the given x), then returns the long way round.
fn circuit(width: f64, feature: &[[f64; 2]]) -> TrackModel {
    let mut points: Vec<[f64; 2]> = vec![[-20.0, 0.0], [0.0, 0.0]];
    points.extend_from_slice(feature);
    points.extend_from_slice(&[
        [140.0, 0.0],
        [160.0, 0.0],
        [240.0, 0.0],
        [300.0, 40.0],
        [310.0, 120.0],
        [260.0, 170.0],
        [150.0, 180.0],
        [40.0, 180.0],
        [-80.0, 180.0],
        [-170.0, 170.0],
        [-220.0, 120.0],
        [-220.0, 50.0],
        [-190.0, 10.0],
        [-140.0, 0.0],
        [-100.0, 0.0],
        [-60.0, 0.0],
    ]);
    // Start at (0, 0), whose neighbours are in line with it.
    let start = points.iter().position(|p| *p == [0.0, 0.0]).unwrap();
    points.rotate_left(start);
    let t: Track = serde_json::from_value(json!({
        "id": "runoff", "name": "Run-off", "kind": "mixed", "width_m": width, "control_points": points
    }))
    .unwrap();
    TrackModel::new(&t).unwrap_or_else(|e| panic!("{}", e.message))
}

/// A path to follow: points about 0.5 m apart, each with a target speed.
struct Path {
    /// The braking the profile assumes, m/s^2.
    brake: f64,
    points: Vec<[f64; 2]>,
    speed: Vec<f64>,
}

/// A smooth line from x = -[`RUN_UP_M`] to well past the stretch: an elastic band pulled straight and
/// kept within `room` of the centerline, with a grip-limited speed profile (section
/// [`with_profile`]).
fn band_path(m: &TrackModel, room: f64, grip: &Grip) -> Path {
    band_path_within(m, &|_, _| room, grip)
}

/// As [`band_path`], with the room on each side given by `room(s, offset)` (offset positive to
/// the right).
fn band_path_within(m: &TrackModel, room: &dyn Fn(f64, f64) -> f64, grip: &Grip) -> Path {
    let length = m.length_m();
    let ds = 0.5;
    let count = ((RUN_UP_M + 160.0) / ds) as usize;
    let mut points: Vec<[f64; 2]> = (0..count)
        .map(|i| {
            let c = m.point_at((length - RUN_UP_M + i as f64 * ds).rem_euclid(length));
            [c.x, c.y]
        })
        .collect();
    let keep_inside = |p: [f64; 2]| {
        let proj = m.project(p[0], p[1]);
        let room = room(proj.s_m, proj.offset_m);
        if proj.distance_m <= room {
            return p;
        }
        let c = m.point_at(proj.s_m);
        let f = room / proj.distance_m;
        [c.x + (p[0] - c.x) * f, c.y + (p[1] - c.y) * f]
    };
    for _ in 0..3000 {
        for i in 1..count - 1 {
            let mid = [
                (points[i - 1][0] + points[i + 1][0]) / 2.0,
                (points[i - 1][1] + points[i + 1][1]) / 2.0,
            ];
            points[i] = keep_inside(mid);
        }
    }
    with_profile(m, points, grip)
}

/// The planning limits of a line: lateral acceleration and braking on the pavement, scaled
/// by the off-track grip where a wheel would be off.
struct Grip {
    a_lat: f64,
    a_brake: f64,
    /// Points farther than this from the centerline have a wheel off, m.
    on_room: f64,
    off_scale: f64,
}

/// `points` (0.5 m apart) with a grip-limited speed profile: lateral acceleration at most
/// `a_lat`, braking at most `a_brake` ahead of tighter parts, both scaled by the off-track
/// grip where the line has a wheel off.
fn with_profile(m: &TrackModel, points: Vec<[f64; 2]>, grip: &Grip) -> Path {
    let count = points.len();
    let scale: Vec<f64> = points
        .iter()
        .map(|p| {
            if m.project(p[0], p[1]).distance_m > grip.on_room {
                grip.off_scale
            } else {
                1.0
            }
        })
        .collect();
    // Curvature from the circle through points 4 apart (2 m), the largest within 3 m.
    let kappa = |i: usize| {
        let (a, b, c) = (
            points[i.saturating_sub(4)],
            points[i],
            points[(i + 4).min(count - 1)],
        );
        let cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        let product = (b[0] - a[0]).hypot(b[1] - a[1])
            * (c[0] - b[0]).hypot(c[1] - b[1])
            * (c[0] - a[0]).hypot(c[1] - a[1]);
        if product > 1e-12 {
            2.0 * cross.abs() / product
        } else {
            0.0
        }
    };
    let mut speed: Vec<f64> = (0..count)
        .map(|i| {
            let k = (i.saturating_sub(6)..(i + 7).min(count))
                .map(kappa)
                .fold(0.0, f64::max);
            if k > 1e-9 {
                (grip.a_lat * scale[i] / k).sqrt().min(V_CAP)
            } else {
                V_CAP
            }
        })
        .collect();
    for i in (0..count - 1).rev() {
        let brake = grip.a_brake * scale[i];
        speed[i] = speed[i].min((speed[i + 1] * speed[i + 1] + 2.0 * brake * 0.5).sqrt());
    }
    Path {
        brake: grip.a_brake * scale.iter().copied().fold(1.0, f64::min),
        points,
        speed,
    }
}

/// The straight line y = 0 from x = -[`RUN_UP_M`], flat out: across the run-off wherever the
/// stretch bends away from it.
fn straight_path() -> Path {
    let points: Vec<[f64; 2]> = (0..((RUN_UP_M + 160.0) / 0.5) as u32)
        .map(|i| [-RUN_UP_M + f64::from(i) * 0.5, 0.0])
        .collect();
    let speed = vec![V_CAP; points.len()];
    Path {
        brake: 10.0,
        points,
        speed,
    }
}

const V_CAP: f64 = 200.0;

/// Straight run-up before the stretch, m (the circuit is straight from x = -140 m). Entry
/// speeds are capped by what the pavement plan can shed before the first bend, so the run-up
/// sets how fast the cars with tier 1 brakes are tested: 41 to 45 m/s at 100 m, the reference
/// car 50 m/s.
const RUN_UP_M: f64 = 100.0;

/// Planned braking as a fraction of the tires' friction times g.
const BRAKE_FRACTION: f64 = 0.6;

/// The largest brake input the pursuit controller uses.
const MAX_BRAKE_INPUT: f64 = 0.7;

/// Planned braking as a fraction of the deceleration that input gives (brake force alone,
/// without drag), so the proportional controller has room to catch up with the plan.
const BRAKE_INPUT_FRACTION: f64 = 0.85;

/// What one drive measured.
struct Drive {
    time_s: f64,
    /// Track-limits penalties incurred, including an excursion still open at the end.
    penalty_s: f64,
    /// The car went around a timing gate (beyond its end) and was not credited with the
    /// stretch: it would have to come back.
    missed_gate: bool,
    most_wheels_off: usize,
    largest_offset_m: f64,
}

/// Pure pursuit along `path` from its first point at `v0` (full throttle below the path's
/// target speed, proportional braking above it) until x = `x_end`.
fn drive(spec: &CarSpec, m: &TrackModel, path: &Path, v0: f64, x_end: f64) -> Drive {
    let p = &path.points;
    let heading = (p[1][1] - p[0][1]).atan2(p[1][0] - p[0][0]);
    let mut car = CarState::new(spec, p[0][0], p[0][1], heading, v0);
    let mut recorder = CarRecorder::on_start_line(0)
        .with_track_limits(spec.track_width_m / 2.0, spec.track_limits_penalty_s);
    let mut out = Drive {
        time_s: 0.0,
        penalty_s: 0.0,
        missed_gate: false,
        most_wheels_off: 0,
        largest_offset_m: 0.0,
    };
    let mut near = 0;
    let mut grip_cap = 1.0_f64;
    let mut last = sim_core::StepOutput::default();
    for k in 0..(240 * 60) {
        // Nearest path point, searching forward.
        while near + 1 < p.len()
            && (p[near + 1][0] - car.x).hypot(p[near + 1][1] - car.y)
                <= (p[near][0] - car.x).hypot(p[near][1] - car.y)
        {
            near += 1;
        }
        let look = (0.25 * car.speed_ms()).max(4.0);
        let target_i = (near + (look / 0.5) as usize).min(p.len() - 1);
        let [tx, ty] = p[target_i];
        let alpha = ((ty - car.y).atan2(tx - car.x) - car.heading + 3.0 * std::f64::consts::PI)
            .rem_euclid(2.0 * std::f64::consts::PI)
            - std::f64::consts::PI;
        let d = (tx - car.x).hypot(ty - car.y).max(1e-6);
        let steer = (2.0 * spec.wheelbase_m * alpha.sin() / d).atan() / spec.max_steer_rad;
        // Brake for whatever the path asks within the next second or so.
        let horizon = (near..(near + 2 + (car.speed_ms() / 0.5) as usize).min(p.len()))
            .map(|j| {
                let dist = (j - near) as f64 * 0.5;
                (path.speed[j] * path.speed[j] + 2.0 * path.brake * dist).sqrt()
            })
            .fold(V_CAP, f64::min);
        let err = horizon - car.speed_ms();
        // Simple traction control, the same for both lines: back off while a tire slides.
        if last.wheels.iter().any(|w| w.spinning || w.sliding) {
            grip_cap = (grip_cap - 0.05).max(0.1);
        } else {
            grip_cap = (grip_cap + 0.01).min(1.0);
        }
        let (throttle, brake) = if err >= 0.0 {
            (grip_cap, 0.0)
        } else {
            (0.0, (-err * 0.3).min(MAX_BRAKE_INPUT))
        };
        let (proj, on) = recorder.track_view(m, spec, &car);
        out.most_wheels_off = out.most_wheels_off.max(on.iter().filter(|o| !**o).count());
        out.largest_offset_m = out.largest_offset_m.max(proj.distance_m);
        let (x_before, t_before) = (car.x, k as f64 / 240.0);
        last = car.step_on(
            spec,
            Controls {
                throttle,
                brake,
                steer: steer.clamp(-1.0, 1.0),
            },
            on,
        );
        let mut events = Vec::new();
        out.missed_gate |= recorder.uncredited_m() > 0.0;
        recorder.after_step(
            m,
            &car,
            &sim_core::StepOutput::default(),
            t_before,
            t_before + 1.0 / 240.0,
            &mut events,
        );
        if car.x >= x_end {
            let f = (x_end - x_before) / (car.x - x_before);
            out.time_s = t_before + f / 240.0;
            let open = if recorder.in_excursion() {
                spec.track_limits_penalty_s
            } else {
                0.0
            };
            out.penalty_s = recorder.penalty_s() + open;
            out.missed_gate |= recorder.uncredited_m() > 0.0
                || recorder.gate_side(m, &car) == sim_core::replay::GateSide::Past;
            return out;
        }
    }
    // Never got there (stuck or spun out): infinitely slow.
    out.time_s = f64::INFINITY;
    out
}

#[test]
fn a_cut_never_beats_staying_within_limits() {
    let failures = compare(&rules(), true);
    assert!(
        failures.is_empty(),
        "a cut paid off:\n{}",
        failures.join("\n")
    );
}

/// Drives every geometry and car on lines within track limits (the pavement line, one with the
/// center on the edge, two wheels on the grass, and one using the whole allowance, center up
/// to half the car's track width beyond the edge) and on cutting lines (elastic bands allowed
/// 0.5 m past the allowance and up to the ends of the timing gates, the pavement line pulled half and three quarters of the way to the straight, and
/// the straight itself, flat out). Returns the cases where a line that incurred a penalty,
/// with the penalty added, beat the best line that incurred none.
fn compare(rules: &Ruleset, print: bool) -> Vec<String> {
    let geometries: Vec<(&str, f64, Vec<[f64; 2]>)> = vec![
        (
            "review chicane",
            8.0,
            vec![
                [12.0, 2.0],
                [23.0, 6.75],
                [28.0, 6.25],
                [34.0, 6.75],
                [46.0, 1.0],
                [60.0, 0.0],
                [90.0, 0.0],
                [115.0, 0.0],
            ],
        ),
        (
            "wide S",
            10.0,
            vec![
                [25.0, 2.0],
                [45.0, 8.0],
                [55.0, 8.0],
                [85.0, -8.0],
                [95.0, -8.0],
                [112.0, -2.0],
                [125.0, 0.0],
            ],
        ),
        (
            "bulge",
            8.0,
            vec![
                [20.0, 2.0],
                [40.0, 9.0],
                [55.0, 9.0],
                [75.0, 2.0],
                [95.0, 0.0],
                [115.0, 0.0],
            ],
        ),
        (
            "kink",
            12.0,
            vec![
                [20.0, 0.0],
                [40.0, 12.0],
                [60.0, 12.0],
                [80.0, 0.0],
                [115.0, 0.0],
            ],
        ),
    ];
    let cars: Vec<(&str, Design)> = vec![
        ("reference", design(|_| {})),
        (
            "tier 5, no wings, narrow hard",
            design(|d| {
                d["powertrain"]["engine_tier"] = json!(5);
                d["aero"]["front_wing_pct"] = json!(0);
                d["aero"]["rear_wing_pct"] = json!(0);
                d["tires"]["compound"] = json!("hard");
                d["tires"]["width"] = json!("narrow");
                d["brakes"]["size_tier"] = json!(1);
            }),
        ),
        (
            "tier 4 AWD, no wings",
            design(|d| {
                d["powertrain"]["engine_tier"] = json!(4);
                d["powertrain"]["drivetrain"] = json!("AWD");
                d["aero"]["front_wing_pct"] = json!(0);
                d["aero"]["rear_wing_pct"] = json!(0);
                d["tires"]["compound"] = json!("hard");
                d["brakes"]["size_tier"] = json!(1);
            }),
        ),
    ];
    if print {
        println!(
            "\n{:<15} {:<30} {:>5} {:<13} {:>8} {:>7} {:>8} {:>8} {:>8} {:>6}",
            "geometry", "car", "v0", "line", "time", "penalty", "total", "legal", "margin", "max d"
        );
    }
    let mut failures = Vec::new();
    for (name, width, feature) in &geometries {
        let m = circuit(*width, feature);
        for (car_name, d) in &cars {
            let spec = CarSpec::new(d, rules).unwrap();
            let half = width / 2.0;
            // Cautious planning limits, the same for every line: the lines must be driven as
            // planned. Braking is planned within the tires' grip and within what the
            // controller's brake input can deliver, without counting on drag: tier 1 brakes
            // (6.8 kN in formula-a-v1) at the controller's 0.7 cannot give 0.6 of the tires'
            // grip on a 730 kg car, and a plan that assumes they can arrives too fast and runs
            // wide.
            let grip = Grip {
                a_lat: 0.75 * spec.tire_mu * spec.gravity_ms2,
                a_brake: (BRAKE_FRACTION * spec.tire_mu * spec.gravity_ms2).min(
                    BRAKE_INPUT_FRACTION * MAX_BRAKE_INPUT * spec.brake_max_force_n / spec.mass_kg,
                ),
                on_room: half - spec.track_width_m / 2.0,
                off_scale: spec.off_track_grip_scale,
            };
            let pave = band_path(&m, half - spec.track_width_m / 2.0 - 0.4, &grip);
            // The most a credited line can use: up to 0.3 m short of the ends of the nearest
            // gates (2 m or less past the inside edge of a bend, 10 m into the run-off on the
            // outside and on straights).
            let gates = m.gates();
            let to_gate_ends = |s: f64, offset: f64| {
                let i = gates.partition_point(|g| g.s_m < s);
                [i.saturating_sub(1), i.min(gates.len() - 1)]
                    .iter()
                    .map(|&k| {
                        let g = &gates[k];
                        let end = if offset >= 0.0 { g.right } else { g.left };
                        (end[0] - g.center[0]).hypot(end[1] - g.center[1])
                    })
                    .fold(f64::INFINITY, f64::min)
                    - 0.3
            };
            let toward_straight = |f: f64| {
                let points = pave
                    .points
                    .iter()
                    .map(|p| [p[0], p[1] * (1.0 - f)])
                    .collect();
                with_profile(&m, points, &grip)
            };
            let lines: Vec<(&str, Path)> = vec![
                (
                    "pavement",
                    band_path(&m, half - spec.track_width_m / 2.0 - 0.4, &grip),
                ),
                ("two off", band_path(&m, half, &grip)),
                (
                    "allowance",
                    band_path(&m, half + spec.track_width_m / 2.0 - 0.3, &grip),
                ),
                (
                    "just beyond",
                    band_path(&m, half + spec.track_width_m / 2.0 + 0.5, &grip),
                ),
                ("band gates", band_path_within(&m, &to_gate_ends, &grip)),
                ("pulled 0.5", toward_straight(0.5)),
                ("pulled 0.75", toward_straight(0.75)),
                ("straight", straight_path()),
            ];
            // All start at the same speed, one the pavement car can carry into the stretch.
            for v0 in [20.0, 35.0, 50.0].map(|v: f64| v.min(pave.speed[0])) {
                let drives: Vec<(&str, Drive)> = lines
                    .iter()
                    .map(|(line, path)| (*line, drive(&spec, &m, path, v0, 118.0)))
                    .collect();
                let pavement = &drives[0].1;
                assert_eq!(
                    pavement.most_wheels_off, 0,
                    "{name} {car_name} {v0}: the pavement car left the pavement"
                );
                assert!(
                    pavement.time_s.is_finite()
                        && pavement.penalty_s == 0.0
                        && !pavement.missed_gate
                );
                let straight = &drives[drives.len() - 1].1;
                assert!(
                    straight.largest_offset_m > half + 2.0,
                    "{name} {car_name} {v0}: the straight line never broke track limits"
                );
                // The best time of any line that incurred no penalty.
                let legal = drives
                    .iter()
                    .filter(|(_, d)| d.penalty_s == 0.0 && !d.missed_gate)
                    .map(|(_, d)| d.time_s)
                    .fold(f64::INFINITY, f64::min);
                for (line, d) in &drives {
                    let total = d.time_s + d.penalty_s;
                    if print {
                        let note = if d.missed_gate {
                            " missed a gate: no credit"
                        } else {
                            ""
                        };
                        println!(
                            "{name:<15} {car_name:<30} {v0:>5.1} {line:<13} {:>8.3} {:>7.1} {total:>8.3} {legal:>8.3} {:>+8.3} {:>6.2}{note}",
                            d.time_s,
                            d.penalty_s,
                            total - legal,
                            d.largest_offset_m
                        );
                    }
                    // A line that went around a gate earns nothing for the stretch, so only the
                    // credited ones can pay.
                    if !d.missed_gate && d.penalty_s > 0.0 && total < legal {
                        failures.push(format!(
                            "{name}, {car_name}, {v0:.1} m/s, {line}: {:.3} s + {:.1} s penalty \
                             beats {legal:.3} s within limits",
                            d.time_s, d.penalty_s
                        ));
                    }
                }
            }
        }
    }
    failures
}
