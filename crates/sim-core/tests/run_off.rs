//! Leaving the track must not pay: over a stretch where a straight line across the run-off is
//! shorter than any line on the pavement, the run-off line is slower in time, for ordinary
//! and extreme cars alike.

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

/// A smooth line on the pavement from x = -60 m to well past the stretch: an elastic band
/// pulled straight, kept within `room` of the centerline (so every wheel stays on), with a
/// grip-limited speed profile: lateral acceleration at most `a_lat`, braking at most
/// `a_brake` ahead of tighter parts.
fn pavement_path(m: &TrackModel, room: f64, a_lat: f64, a_brake: f64) -> Path {
    let length = m.length_m();
    let ds = 0.5;
    let count = (220.0 / ds) as usize;
    let mut points: Vec<[f64; 2]> = (0..count)
        .map(|i| {
            let c = m.point_at((length - 60.0 + i as f64 * ds).rem_euclid(length));
            [c.x, c.y]
        })
        .collect();
    let keep_inside = |p: [f64; 2]| {
        let proj = m.project(p[0], p[1]);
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
    with_profile(points, a_lat, a_brake)
}

/// `points` (0.5 m apart) with a grip-limited speed profile: lateral acceleration at most
/// `a_lat`, braking at most `a_brake` ahead of tighter parts.
fn with_profile(points: Vec<[f64; 2]>, a_lat: f64, a_brake: f64) -> Path {
    let count = points.len();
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
                (a_lat / k).sqrt().min(V_CAP)
            } else {
                V_CAP
            }
        })
        .collect();
    for i in (0..count - 1).rev() {
        speed[i] = speed[i].min((speed[i + 1] * speed[i + 1] + 2.0 * a_brake * 0.5).sqrt());
    }
    Path {
        brake: a_brake,
        points,
        speed,
    }
}

/// The straight line y = 0 from x = -60 m, flat out: across the run-off wherever the
/// stretch bends away from it.
fn straight_path() -> Path {
    let points: Vec<[f64; 2]> = (0..440)
        .map(|i| [-60.0 + f64::from(i) * 0.5, 0.0])
        .collect();
    let speed = vec![V_CAP; points.len()];
    Path {
        brake: 10.0,
        points,
        speed,
    }
}

const V_CAP: f64 = 200.0;

/// Planned braking as a fraction of the tires' friction times g.
const BRAKE_FRACTION: f64 = 0.6;

/// What one drive measured.
struct Drive {
    time_s: f64,
    most_wheels_off: usize,
    largest_offset_m: f64,
}

/// Pure pursuit along `path` from its first point at `v0` (full throttle below the path's
/// target speed, proportional braking above it) until x = `x_end`.
fn drive(spec: &CarSpec, m: &TrackModel, path: &Path, v0: f64, x_end: f64) -> Drive {
    let p = &path.points;
    let heading = (p[1][1] - p[0][1]).atan2(p[1][0] - p[0][0]);
    let mut car = CarState::new(spec, p[0][0], p[0][1], heading, v0);
    let mut recorder = CarRecorder::on_start_line(0);
    let mut out = Drive {
        time_s: 0.0,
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
            (0.0, (-err * 0.3).min(0.7))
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
            return out;
        }
    }
    // Never got there (stuck or spun out): infinitely slow.
    out.time_s = f64::INFINITY;
    out
}

#[test]
fn the_run_off_line_is_always_slower() {
    let failures = compare(&rules(), true);
    assert!(
        failures.is_empty(),
        "the run-off line was not slower:\n{}",
        failures.join("\n")
    );
}

/// Drives every geometry and car on the pavement line and the cutting lines under `rules`;
/// returns the cases where a line that left the pavement was not slower.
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
            "\n{:<15} {:<30} {:>5} {:>4} {:>9} {:>9} {:>8} {:>4} {:>6}",
            "geometry", "car", "v0", "cut", "pavement", "cutting", "delta", "off", "max d"
        );
    }
    let mut failures = Vec::new();
    for (name, width, feature) in &geometries {
        let m = circuit(*width, feature);
        for (car_name, d) in &cars {
            let spec = CarSpec::new(d, rules).unwrap();
            // Cautious grip limits for the pavement car: it must stay on.
            let a_brake = BRAKE_FRACTION * spec.tire_mu * spec.gravity_ms2;
            let room = width / 2.0 - spec.track_width_m / 2.0 - 0.4;
            let a_lat = 0.75 * spec.tire_mu * spec.gravity_ms2;
            let pave = pavement_path(&m, room, a_lat, a_brake);
            // Cutting lines: the pavement line pulled towards the straight y = 0 by a fraction
            // (1 is the straight itself, flat out).
            let cuts: Vec<(f64, Path)> = [0.5, 0.75]
                .iter()
                .map(|&f| {
                    let points = pave
                        .points
                        .iter()
                        .map(|p| [p[0], p[1] * (1.0 - f)])
                        .collect();
                    (f, with_profile(points, a_lat, a_brake))
                })
                .chain(std::iter::once((1.0, straight_path())))
                .collect();
            // Both start at the same speed, one the pavement car can carry into the stretch.
            for v0 in [20.0, 35.0, 50.0].map(|v: f64| v.min(pave.speed[0])) {
                let on = drive(&spec, &m, &pave, v0, 118.0);
                assert!(
                    on.time_s.is_finite(),
                    "{name} {car_name} {v0}: the pavement car never finished"
                );
                for (f, cut) in &cuts {
                    let off = drive(&spec, &m, cut, v0, 118.0);
                    if print {
                        println!(
                            "{name:<15} {car_name:<30} {v0:>5.1} {f:>4.2} {:>9.3} {:>9.3} {:>+8.3} {:>4} {:>6.2}",
                            on.time_s,
                            off.time_s,
                            off.time_s - on.time_s,
                            off.most_wheels_off,
                            off.largest_offset_m
                        );
                    }
                    assert_eq!(
                        on.most_wheels_off, 0,
                        "{name} {car_name} {v0}: the pavement car left the pavement"
                    );
                    if *f == 1.0 {
                        assert!(
                            off.largest_offset_m > width / 2.0 + 2.0,
                            "{name} {car_name} {v0}: the straight line never left the track by 2 m"
                        );
                    }
                    if off.most_wheels_off > 0 && off.time_s <= on.time_s {
                        failures.push(format!(
                        "{name}, {car_name}, {v0:.1} m/s, cut {f}: cutting {:.3} s ({} wheels off, \
                         {:.2} m from center), pavement {:.3} s",
                        off.time_s, off.most_wheels_off, off.largest_offset_m, on.time_s
                    ));
                    }
                }
            }
        }
    }
    failures
}
