//! A guard against a sandbagged theoretical lap (a finding for the Phase 2 report, with a
//! loose sanity bound): QA's own quasi-steady-state lap-time estimate for a car on a track,
//! built only from the track geometry, the ruleset and the design (PHYSICS.md sections 2 to
//! 8), compared with the simulator's `theoretical_lap` (the driver's own speed profile).
//!
//! The estimate, and its simplifications:
//!
//! - Line: the minimum-curvature line (sum of squared second differences of
//!   `p_i = c_i + e_i n_i`) on the centerline resampled every ~4 m, solved exactly as a
//!   box-bounded QP (dense Cholesky inside a primal-dual active-set loop). Bounds keep every
//!   wheel on the pavement with the car square to the track: `|e| <= W/2 - T/2`. No tracking
//!   allowance, no extra reach from the car's yaw angle.
//! - Cornering: the steady-state axle limit with load transfer, load sensitivity, aero
//!   load, the steer-angle tilt of the front force and the drive force that holds speed
//!   (`Model::corner_limit_refined`, PHYSICS.md 8.3). Quasi-steady: no load-transfer lag, no
//!   yaw-acceleration demand, no reserve for corrections.
//! - Braking: the deceleration at the largest brake input that locks no wheel, with the
//!   design's brake bias and longitudinal load transfer (PHYSICS.md 8.2).
//! - Traction: the documented shift policy (0.12 s with no drive at each upshift), the
//!   driven axle's grip with the load the drive force moves onto it, both wheels of an axle
//!   assumed equally loaded.
//! - Combined grip: a friction ellipse between the cornering limit and the braking or
//!   traction limit at that speed. Point mass otherwise; flying lap; fresh tires.
//!
//! The same estimate is the yardstick for gate 3's last item (BUILD.md Phase 3: no valid design
//! beats the physical lower bound on lap time). The simulator's theoretical lap is the
//! driver's own plan, so a car beating it says little; this estimate shares no code with the
//! simulator. `no_car_laps_far_under_the_independent_estimate` runs the balance run's winners,
//! the reference cars, the baseline entries and a seeded set of random valid designs on every
//! public track and compares each car's fastest clean lap with the estimate for that car.
//! The estimate is quasi-steady and its line is not time-optimal, so it is a yardstick, not a
//! proof: the test reports how close any car gets and fails if one laps more than 3% under it.

mod common;

use common::{Model, rules_json};
use serde_json::Value;
use sim_core::{Design, TimeTrialRequest, TrackModel};
use sim_gates::{example, read_json, ruleset, tracks};

/// Target spacing of the resampled line, m.
const LINE_SPACING_M: f64 = 4.0;

// ---------------------------------------------------------------------------------------------
// Minimum-curvature line
// ---------------------------------------------------------------------------------------------

struct Line {
    pts: Vec<(f64, f64)>,
}

fn cholesky_solve(a: &[f64], n: usize, b: &[f64]) -> Vec<f64> {
    let mut l = vec![0.0; n * n];
    for i in 0..n {
        for j in 0..=i {
            let mut s = a[i * n + j];
            for k in 0..j {
                s -= l[i * n + k] * l[j * n + k];
            }
            if i == j {
                assert!(s > 0.0, "matrix not positive definite");
                l[i * n + i] = s.sqrt();
            } else {
                l[i * n + j] = s / l[j * n + j];
            }
        }
    }
    let mut y = vec![0.0; n];
    for i in 0..n {
        let mut s = b[i];
        for k in 0..i {
            s -= l[i * n + k] * y[k];
        }
        y[i] = s / l[i * n + i];
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let mut s = y[i];
        for k in i + 1..n {
            s -= l[k * n + i] * x[k];
        }
        x[i] = s / l[i * n + i];
    }
    x
}

/// Minimum-curvature line with every offset within `bound` of the centreline.
fn min_curvature_line(model: &TrackModel, bound: f64) -> Line {
    let length = model.length_m();
    let n = (length / LINE_SPACING_M).round() as usize;
    let centre: Vec<(f64, f64, f64, f64)> = (0..n)
        .map(|i| {
            let c = model.point_at(length * i as f64 / n as f64);
            (c.x, c.y, -c.heading.sin(), c.heading.cos())
        })
        .collect();
    // J = sum_i |a_i + n_{i-1} e_{i-1} - 2 n_i e_i + n_{i+1} e_{i+1}|^2; H = 2 B^T B, g = 2 B^T a.
    let mut h = vec![0.0; n * n];
    let mut g = vec![0.0; n];
    for i in 0..n {
        let idx = [(i + n - 1) % n, i, (i + 1) % n];
        let w = [1.0, -2.0, 1.0];
        let ax = centre[idx[0]].0 - 2.0 * centre[idx[1]].0 + centre[idx[2]].0;
        let ay = centre[idx[0]].1 - 2.0 * centre[idx[1]].1 + centre[idx[2]].1;
        let cols: Vec<(usize, f64, f64)> = (0..3)
            .map(|k| (idx[k], w[k] * centre[idx[k]].2, w[k] * centre[idx[k]].3))
            .collect();
        for &(p, px, py) in &cols {
            g[p] += 2.0 * (px * ax + py * ay);
            for &(q, qx, qy) in &cols {
                h[p * n + q] += 2.0 * (px * qx + py * qy);
            }
        }
    }
    // A tiny ridge removes the null space of uniform shifts on a straight-free loop.
    for i in 0..n {
        h[i * n + i] += 1e-9;
    }
    let (lo, hi) = (-bound, bound);
    let mut e = vec![0.0; n];
    let mut state = vec![0i8; n]; // -1 at lower bound, 1 at upper, 0 free
    for _iteration in 0..200 {
        let free: Vec<usize> = (0..n).filter(|&i| state[i] == 0).collect();
        for i in 0..n {
            if state[i] < 0 {
                e[i] = lo;
            } else if state[i] > 0 {
                e[i] = hi;
            }
        }
        let m = free.len();
        let mut a = vec![0.0; m * m];
        let mut b = vec![0.0; m];
        for (r, &i) in free.iter().enumerate() {
            let mut rhs = -g[i];
            for j in 0..n {
                if state[j] != 0 {
                    rhs -= h[i * n + j] * e[j];
                }
            }
            b[r] = rhs;
            for (c, &j) in free.iter().enumerate() {
                a[r * m + c] = h[i * n + j];
            }
        }
        if m > 0 {
            let x = cholesky_solve(&a, m, &b);
            for (r, &i) in free.iter().enumerate() {
                e[i] = x[r];
            }
        }
        let grad: Vec<f64> = (0..n)
            .map(|i| g[i] + (0..n).map(|j| h[i * n + j] * e[j]).sum::<f64>())
            .collect();
        let mut next = vec![0i8; n];
        for i in 0..n {
            let mu = if state[i] == 0 { 0.0 } else { -grad[i] };
            if e[i] + mu < lo - 1e-12 {
                next[i] = -1;
            } else if e[i] + mu > hi + 1e-12 {
                next[i] = 1;
            }
        }
        if next == state {
            break;
        }
        state = next;
    }
    let pts = centre
        .iter()
        .zip(&e)
        .map(|(c, &ei)| (c.0 + ei * c.2, c.1 + ei * c.3))
        .collect();
    Line { pts }
}

/// Signed curvature at each point from the circle through it and its neighbours.
fn curvature(pts: &[(f64, f64)]) -> Vec<f64> {
    let n = pts.len();
    (0..n)
        .map(|i| {
            let a = pts[(i + n - 1) % n];
            let b = pts[i];
            let c = pts[(i + 1) % n];
            let cross = (b.0 - a.0) * (c.1 - b.1) - (b.1 - a.1) * (c.0 - b.0);
            let ab = (b.0 - a.0).hypot(b.1 - a.1);
            let bc = (c.0 - b.0).hypot(c.1 - b.1);
            let ca = (a.0 - c.0).hypot(a.1 - c.1);
            2.0 * cross / (ab * bc * ca)
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Speed profile
// ---------------------------------------------------------------------------------------------

struct Limits {
    lateral: Vec<f64>,
    braking: Vec<f64>,
    traction: Vec<f64>,
    dv: f64,
}

impl Limits {
    fn new(model: &Model, v_max: f64) -> Limits {
        let dv = 0.5;
        let count = (v_max / dv).ceil() as usize + 2;
        let mut lateral = Vec::with_capacity(count);
        let mut braking = Vec::with_capacity(count);
        let mut traction = Vec::with_capacity(count);
        for k in 0..count {
            let v = (k as f64 * dv).max(5.0);
            lateral.push(model.corner_limit_refined(v).0);
            braking.push(max_unlocked_decel(model, v));
            traction.push(traction_force(model, v));
        }
        Limits {
            lateral,
            braking,
            traction,
            dv,
        }
    }

    fn at(table: &[f64], dv: f64, v: f64) -> f64 {
        let x = (v / dv).max(0.0);
        let k = (x.floor() as usize).min(table.len() - 2);
        let u = (x - k as f64).min(1.0);
        table[k] * (1.0 - u) + table[k + 1] * u
    }
}

/// Deceleration at the largest brake input that locks no wheel (or full brake).
fn max_unlocked_decel(model: &Model, v: f64) -> f64 {
    let locks = |beta: f64| {
        let (uf, ur) = model.brake_utilization(v, beta);
        uf > 1.0 || ur > 1.0
    };
    if !locks(1.0) {
        return model.brake_decel(v, 1.0);
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..50 {
        let mid = 0.5 * (lo + hi);
        if locks(mid) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    model.brake_decel(v, lo)
}

/// The largest drive force the driven wheels can put down at speed `v` in a straight line,
/// with the load the drive moves rearward (equal load on both wheels of an axle).
fn traction_force(model: &Model, v: f64) -> f64 {
    let mut f = 0.0;
    for _ in 0..60 {
        let (front, rear) = model.axle_loads(v, f);
        let cf = 2.0 * model.cap(front / 2.0);
        let cr = 2.0 * model.cap(rear / 2.0);
        let share = model.drive_front;
        let limit = if share <= 0.0 {
            cr
        } else if share >= 1.0 {
            cf
        } else {
            (cf / share).min(cr / (1.0 - share))
        };
        f = 0.5 * f + 0.5 * limit;
    }
    f
}

fn estimate_lap(model: &Model, line: &Line) -> f64 {
    let pts = &line.pts;
    let n = pts.len();
    let kappa = curvature(pts);
    let ds: Vec<f64> = (0..n)
        .map(|i| {
            let (a, b) = (pts[i], pts[(i + 1) % n]);
            (b.0 - a.0).hypot(b.1 - a.1)
        })
        .collect();
    let v_top = model.top_speed_policy();
    let lim = Limits::new(model, v_top + 5.0);
    let lat = |v: f64| Limits::at(&lim.lateral, lim.dv, v);
    let usage = |v: f64, k: f64| (v * v * k.abs() / lat(v)).min(1.0);
    // Cornering limit per point.
    let v_corner: Vec<f64> = kappa
        .iter()
        .map(|&k| {
            if k.abs() < 1e-6 {
                return v_top;
            }
            let (mut lo, mut hi) = (0.0, v_top);
            for _ in 0..60 {
                let mid = 0.5 * (lo + hi);
                if mid * mid * k.abs() <= lat(mid) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            lo
        })
        .collect();
    let start = (0..n)
        .min_by(|&a, &b| v_corner[a].total_cmp(&v_corner[b]))
        .expect("points");
    let upshifts = model.upshift_speeds();
    let mut v = v_corner.clone();
    // Forward pass (twice round, so the wrap settles), with sub-steps and the shift pause.
    let sub = 8;
    for _round in 0..2 {
        let mut speed = v[start];
        let mut gear = model.policy_gear(&upshifts, speed);
        let mut shift_left = 0.0;
        for step in 0..n {
            let i = (start + step) % n;
            let j = (i + 1) % n;
            let h = ds[i] / f64::from(sub);
            for _ in 0..sub {
                // PHYSICS.md section 6: shift up at the policy speed; shift down only below
                // 97% of the upshift speed into the current gear (hysteresis).
                let want = model.policy_gear(&upshifts, speed);
                let down = want < gear && speed < 0.97 * upshifts[gear - 1];
                if shift_left <= 0.0 && (want > gear || down) {
                    gear = want;
                    shift_left = 0.12;
                }
                let u = usage(speed, kappa[i]);
                let drive = if shift_left > 0.0 {
                    0.0
                } else {
                    let engine = model.gear_force(gear, speed);
                    let grip = Limits::at(&lim.traction, lim.dv, speed) * (1.0 - u * u).sqrt();
                    engine.min(grip)
                };
                let a = (drive - model.drag(speed)) / model.m;
                let next = (speed * speed + 2.0 * a * h).max(0.01).sqrt();
                shift_left -= h / (0.5 * (speed + next)).max(0.1);
                speed = next;
            }
            speed = speed.min(v[j]);
            v[j] = speed;
        }
    }
    // Backward pass.
    for _round in 0..2 {
        let mut speed = v[start];
        for step in 0..n {
            let j = (start + n - step) % n;
            let i = (j + n - 1) % n;
            let h = ds[i] / f64::from(sub);
            for _ in 0..sub {
                let u = usage(speed, kappa[j]);
                let a = Limits::at(&lim.braking, lim.dv, speed) * (1.0 - u * u).sqrt();
                speed = (speed * speed + 2.0 * a * h).sqrt();
            }
            speed = speed.min(v[i]);
            v[i] = speed;
        }
    }
    (0..n)
        .map(|i| ds[i] / (0.5 * (v[i] + v[(i + 1) % n])).max(0.1))
        .sum()
}

fn theoretical(design: &Design, track: &sim_core::Track) -> f64 {
    let request = sim_core::TheoreticalLapRequest {
        design: design.clone(),
        ruleset: ruleset("paddock-gt-v1"),
        track: track.clone(),
    };
    sim_core::api::theoretical_lap(&request)
        .expect("theoretical lap")
        .lap_time_s
}

#[test]
fn theoretical_lap_is_close_to_an_independent_quasi_steady_estimate() {
    let rules = rules_json();
    let mut designs: Vec<(String, Value)> =
        vec![("reference".to_owned(), example("design.reference.json"))];
    // Two more designs with very different character, to see the comparison is not tuned
    // to one car: a high-downforce AWD car and a low-drag FWD car.
    let mut grip = example("design.reference.json");
    grip["powertrain"]["drivetrain"] = "AWD".into();
    grip["aero"]["splitter_pct"] = 100.into();
    grip["aero"]["rear_wing_pct"] = 100.into();
    grip["tires"]["compound"] = "soft".into();
    // Under the frozen prices the grip car on the reference tier 3 engine is 103 points; it
    // is a grip car, so the engine steps down to keep it legal.
    grip["powertrain"]["engine_tier"] = 2.into();
    designs.push(("AWD, full aero, soft, T2".to_owned(), grip));
    let mut slim = example("design.reference.json");
    slim["powertrain"]["drivetrain"] = "FWD".into();
    slim["powertrain"]["engine_tier"] = 5.into();
    slim["aero"]["splitter_pct"] = 0.into();
    slim["aero"]["rear_wing_pct"] = 0.into();
    slim["tires"]["compound"] = "hard".into();
    slim["tires"]["width"] = "narrow".into();
    designs.push(("FWD, tier 5, no aero".to_owned(), slim));

    println!(
        "\n{:<24} {:<13} {:>9} {:>9} {:>9} {:>8}",
        "design", "track", "QA est s", "theo s", "theo/est", "line m"
    );
    let mut worst_slow: f64 = 0.0;
    let mut worst_fast: f64 = f64::INFINITY;
    for (label, design_json) in &designs {
        let valid = common::validate(design_json);
        assert_eq!(valid["valid"], true, "{label}: {valid}");
        let design: Design = serde_json::from_value(design_json.clone()).expect("design");
        let model = Model::new(design_json, &rules);
        for track in tracks() {
            let track_model = TrackModel::new(&track).expect("track");
            let bound = track_model.width_m() / 2.0 - model.track / 2.0;
            let line = min_curvature_line(&track_model, bound);
            let line_len: f64 = line
                .pts
                .iter()
                .zip(line.pts.iter().cycle().skip(1))
                .map(|(a, b)| (b.0 - a.0).hypot(b.1 - a.1))
                .sum();
            let estimate = estimate_lap(&model, &line);
            let theo = theoretical(&design, &track);
            let ratio = theo / estimate;
            worst_slow = worst_slow.max(ratio);
            worst_fast = worst_fast.min(ratio);
            println!(
                "{label:<24} {:<13} {estimate:>9.3} {theo:>9.3} {:>8.2}% {line_len:>8.1}",
                track.id,
                100.0 * (ratio - 1.0)
            );
        }
    }
    println!(
        "theoretical vs QA estimate: from {:+.2}% to {:+.2}%",
        100.0 * (worst_fast - 1.0),
        100.0 * (worst_slow - 1.0)
    );
    // Loose sanity bounds, not a gate item: the driver's own profile includes effects this
    // estimate leaves out (tracking allowance, yaw transients, load-transfer lag), so it
    // should be somewhat slower, but not much slower, and never much faster.
    assert!(
        worst_fast > 0.97,
        "the theoretical lap is more than 3% faster than a simple physical estimate"
    );
    assert!(
        worst_slow < 1.10,
        "the theoretical lap is more than 10% slower than a simple physical estimate"
    );
}

// ---------------------------------------------------------------------------------------------
// Gate 3: real laps against the independent estimate
// ---------------------------------------------------------------------------------------------

/// xorshift64*: a seeded generator for the random designs below.
struct Xorshift(u64);

impl Xorshift {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
    fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[(self.next() * items.len() as f64) as usize % items.len()]
    }
}

fn round_to(x: f64, places: i32) -> f64 {
    let k = 10f64.powi(places);
    (x * k).round() / k
}

/// One draw over the whole design space (valid or not): every number uniform in its range,
/// every choice uniform, and a gearbox whose top gear reaches 150 to 320 km/h at the redline.
fn draw_design(rng: &mut Xorshift, rules: &Value) -> Value {
    let lim = |key: &str, i: usize| common::num(rules, &format!("/limits/{key}/{i}"));
    let uniform = |rng: &mut Xorshift, key: &str, places: i32| {
        round_to(rng.range(lim(key, 0), lim(key, 1)), places)
    };
    let tier = 1 + (rng.next() * 5.0) as usize % 5;
    let redline = common::num(
        rules,
        &format!("/components/engines/{}/redline_rpm", tier - 1),
    );
    let wheel = common::num(rules, "/components/chassis/wheel_radius_m");
    let count = 1 + (rng.next() * 6.0) as usize % 6;
    let top_overall =
        redline * std::f64::consts::TAU / 60.0 * wheel * 3.6 / rng.range(150.0, 320.0);
    let spread = if count == 1 { 1.0 } else { rng.range(1.8, 3.2) };
    let final_drive = round_to(rng.range(lim("final_drive", 0), lim("final_drive", 1)), 3);
    let ratios: Vec<f64> = (0..count)
        .map(|i| {
            let step = if count == 1 {
                0.0
            } else {
                (count - 1 - i) as f64 / (count - 1) as f64
            };
            round_to(top_overall * spread.powf(step) / final_drive, 3)
        })
        .collect();
    serde_json::json!({
        "ruleset": "paddock-gt-v1",
        "chassis": {
            "wheelbase_m": uniform(rng, "wheelbase_m", 3),
            "track_width_m": uniform(rng, "track_width_m", 3),
            "weight_dist_front_pct": uniform(rng, "weight_dist_front_pct", 1),
            "roll_stiffness_front_pct": uniform(rng, "roll_stiffness_front_pct", 1),
        },
        "powertrain": {
            "engine_tier": tier,
            "drivetrain": rng.pick(&["FWD", "RWD", "AWD"]),
            "gear_ratios": ratios,
            "final_drive": final_drive,
        },
        "aero": {
            "splitter_pct": uniform(rng, "splitter_pct", 1),
            "rear_wing_pct": uniform(rng, "rear_wing_pct", 1),
        },
        "tires": {
            "compound": rng.pick(&["soft", "medium", "hard"]),
            "width": rng.pick(&["narrow", "standard", "wide"]),
        },
        "brakes": {
            "size_tier": 1 + (rng.next() * 3.0) as usize % 3,
            "bias_front_pct": uniform(rng, "brake_bias_front_pct", 1),
        },
    })
}

/// The fastest lap without a track-limits penalty of a native 3-lap time trial, s.
fn fastest_clean_lap(design: &Design, track: &sim_core::Track) -> Option<f64> {
    let request = TimeTrialRequest {
        design: design.clone(),
        ruleset: ruleset("paddock-gt-v1"),
        track: track.clone(),
        laps: 3,
        seed: 1,
        record_replay: false,
        car_id: "car".to_owned(),
        name: None,
    };
    let response = sim_core::api::run_time_trial(&request).expect("time trial");
    let telemetry = serde_json::to_value(response.telemetry).expect("telemetry json");
    telemetry["laps"]
        .as_array()
        .expect("laps")
        .iter()
        .filter(|lap| lap.get("penalty_s").and_then(Value::as_f64).unwrap_or(0.0) == 0.0)
        .filter_map(|lap| lap["time_s"].as_f64())
        .min_by(f64::total_cmp)
}

/// How many random valid designs join the named cars.
const RANDOM_DESIGNS: usize = 60;
/// A car lapping more than this far under the independent estimate is a finding.
const FLOOR_RATIO: f64 = 0.97;

#[test]
fn no_car_laps_far_under_the_independent_estimate() {
    let rules = rules_json();
    let mut designs: Vec<(String, Value)> = Vec::new();
    let balance = read_json("packages/baselines/data/balance.json");
    for objective in ["tight", "mixed", "fast", "public", "protocol"] {
        designs.push((
            format!("{objective} winner"),
            balance["winners"][objective]["design"].clone(),
        ));
    }
    designs.push((
        "schema reference".to_owned(),
        example("design.reference.json"),
    ));
    for entry in ["reference", "random", "optimizer-20", "optimizer-unlimited"] {
        let file = read_json(format!("packages/baselines/entries/{entry}.json"));
        designs.push((format!("baseline {entry}"), file["design"].clone()));
    }
    let mut rng = Xorshift(0x9E37_79B9_7F4A_7C15);
    let mut refused = 0;
    while designs.len() < 10 + RANDOM_DESIGNS {
        let design = draw_design(&mut rng, &rules);
        if common::validate(&design)["valid"] == true {
            designs.push((format!("random {}", designs.len() - 10), design));
        } else {
            refused += 1;
            assert!(refused < 100_000, "the validator refuses nearly every draw");
        }
    }

    let mut rows: Vec<(f64, f64, String)> = Vec::new();
    let mut no_clean_lap = 0;
    for track in tracks() {
        let track_model = TrackModel::new(&track).expect("track");
        // One line per 0.1 m of car track width, rounded down: a car never gets less room
        // than it has, so the estimate errs on the quick side.
        let mut lines: Vec<(i64, Line)> = Vec::new();
        for (label, design_json) in &designs {
            assert_eq!(common::validate(design_json)["valid"], true, "{label}");
            let design: Design = serde_json::from_value(design_json.clone()).expect("design");
            let model = Model::new(design_json, &rules);
            let bucket = (model.track * 10.0).floor() as i64;
            if !lines.iter().any(|(b, _)| *b == bucket) {
                let bound = track_model.width_m() / 2.0 - bucket as f64 / 20.0;
                lines.push((bucket, min_curvature_line(&track_model, bound)));
            }
            let line = &lines.iter().find(|(b, _)| *b == bucket).expect("line").1;
            let estimate = estimate_lap(&model, line);
            let theo = theoretical(&design, &track);
            match fastest_clean_lap(&design, &track) {
                Some(lap) => rows.push((
                    lap / estimate,
                    theo / estimate,
                    format!("{label} on {}: lap {lap:.3} s, estimate {estimate:.3} s, theoretical {theo:.3} s", track.id),
                )),
                None => no_clean_lap += 1,
            }
        }
    }
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    let under = rows.iter().filter(|r| r.0 < 1.0).count();
    let median = rows[rows.len() / 2].0;
    println!(
        "\nreal laps against the independent estimate: {} car-track pairs ({} designs, {refused} draws refused, {no_clean_lap} without a clean lap)",
        rows.len(),
        designs.len()
    );
    println!(
        "lap / estimate: smallest {:+.2}%, median {:+.2}%, largest {:+.2}%; {under} under the estimate",
        100.0 * (rows[0].0 - 1.0),
        100.0 * (median - 1.0),
        100.0 * (rows[rows.len() - 1].0 - 1.0)
    );
    let theo_min = rows.iter().map(|r| r.1).fold(f64::INFINITY, f64::min);
    let theo_max = rows.iter().map(|r| r.1).fold(0.0, f64::max);
    println!(
        "theoretical / estimate over the same pairs: {:+.2}% to {:+.2}%",
        100.0 * (theo_min - 1.0),
        100.0 * (theo_max - 1.0)
    );
    for row in rows.iter().take(8) {
        println!("  {:+.2}%  {}", 100.0 * (row.0 - 1.0), row.2);
    }
    assert!(
        rows.len() >= 3 * designs.len() - 6,
        "too few clean laps to judge"
    );
    assert!(
        rows[0].0 > FLOOR_RATIO,
        "a car laps more than 3% under the independent estimate: {}",
        rows[0].2
    );
}
