//! The speed profile: the fastest speed at every point of the racing line this car can follow.
//! Cornering limit per point, then a backward braking pass and a forward drive pass with the
//! gearbox. Longitudinal limits are tabulated over speed and lateral fraction, interpolated
//! bilinearly.

use super::line::Line;
use super::model::{CarModel, Mode};

/// Speed grid spacing of the cornering limit, m/s.
const CORNER_DV: f64 = 0.5;
/// Speed grid spacing of the longitudinal tables, m/s.
const TABLE_DV: f64 = 2.0;
/// Lateral fractions 0, 1/(N-1), ..., 1.
const TABLE_NR: usize = 11;
/// Lowest planned speed, m/s.
const MIN_SPEED: f64 = 3.0;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

fn lerp_table(table: &[f64], dv: f64, v: f64) -> f64 {
    let f = (v / dv).max(0.0);
    let i = f.floor() as usize;
    let u = f - f.floor();
    let last = table.len().saturating_sub(1);
    if i >= last {
        return get(table, last);
    }
    get(table, i) + (get(table, i + 1) - get(table, i)) * u
}

#[derive(Debug, Clone)]
pub(crate) struct Limits {
    /// At `k * CORNER_DV`, m/s^2.
    pub a_lat_max: Vec<f64>,
    /// `[speed][fraction]` of (largest drive force, c1, c0, sideslip).
    drive: Vec<[(f64, f64, f64, f64); TABLE_NR]>,
    /// `[speed][fraction]` of (net contact force, brake input, sideslip).
    brake: Vec<[(f64, f64, f64); TABLE_NR]>,
    pub v_top: f64,
}

impl Limits {
    pub fn new(model: &CarModel, grip: f64) -> Limits {
        let spec = model.spec();
        let v_top = spec.top_speed_ms().max(MIN_SPEED + 1.0);
        let v_max = v_top + 2.0 * TABLE_DV;
        let corner_count = (v_max / CORNER_DV).ceil() as usize + 2;
        let a_lat_max: Vec<f64> = (0..corner_count)
            .map(|k| model.max_lateral(k as f64 * CORNER_DV, grip))
            .collect();
        let table_count = (v_max / TABLE_DV).ceil() as usize + 2;
        let mut drive = Vec::with_capacity(table_count);
        let mut brake = Vec::with_capacity(table_count);
        for k in 0..table_count {
            let v = k as f64 * TABLE_DV;
            let amax = lerp_table(&a_lat_max, CORNER_DV, v);
            let mut d = [(0.0, 1.0, 0.0, 0.0); TABLE_NR];
            let mut b = [(0.0, 0.0, 0.0); TABLE_NR];
            for (r, (dslot, bslot)) in d.iter_mut().zip(b.iter_mut()).enumerate() {
                let a_lat = amax * r as f64 / (TABLE_NR - 1) as f64;
                let lim = model.long_limit(v, a_lat, Mode::Drive, grip);
                *dslot = (lim.effort, lim.c1, lim.c0, lim.beta);
                let lim = model.long_limit(v, a_lat, Mode::Brake, grip);
                *bslot = (lim.fx_n, lim.effort, lim.beta);
            }
            drive.push(d);
            brake.push(b);
        }
        Limits {
            a_lat_max,
            drive,
            brake,
            v_top,
        }
    }

    pub fn a_lat(&self, v: f64) -> f64 {
        lerp_table(&self.a_lat_max, CORNER_DV, v)
    }

    fn cell(&self, v: f64, a_lat: f64) -> (usize, f64, usize, f64) {
        let count = self.drive.len();
        let f = (v / TABLE_DV).max(0.0);
        let mut i = f.floor() as usize;
        let mut u = f - f.floor();
        if i + 1 >= count {
            i = count.saturating_sub(2);
            u = 1.0;
        }
        let amax = self.a_lat(v).max(1e-9);
        let r = (a_lat.abs() / amax).clamp(0.0, 1.0) * (TABLE_NR - 1) as f64;
        let mut j = r.floor() as usize;
        let mut w = r - r.floor();
        if j + 1 >= TABLE_NR {
            j = TABLE_NR - 2;
            w = 1.0;
        }
        (i, u, j, w)
    }

    /// (largest drive force, c1, c0, sideslip), contact force `c1 * F + c0`.
    pub fn drive(&self, v: f64, a_lat: f64) -> (f64, f64, f64, f64) {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.drive
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or((0.0, 1.0, 0.0, 0.0))
        };
        let mix = |p: (f64, f64, f64, f64), q: (f64, f64, f64, f64), t: f64| {
            (
                p.0 + (q.0 - p.0) * t,
                p.1 + (q.1 - p.1) * t,
                p.2 + (q.2 - p.2) * t,
                p.3 + (q.3 - p.3) * t,
            )
        };
        let lo = mix(at(i, j), at(i, j + 1), w);
        let hi = mix(at(i + 1, j), at(i + 1, j + 1), w);
        mix(lo, hi, u)
    }

    /// (net contact force, negative; brake input; sideslip).
    pub fn brake(&self, v: f64, a_lat: f64) -> (f64, f64, f64) {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.brake
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or((0.0, 0.0, 0.0))
        };
        let mix = |p: (f64, f64, f64), q: (f64, f64, f64), t: f64| {
            (
                p.0 + (q.0 - p.0) * t,
                p.1 + (q.1 - p.1) * t,
                p.2 + (q.2 - p.2) * t,
            )
        };
        let lo = mix(at(i, j), at(i, j + 1), w);
        let hi = mix(at(i + 1, j), at(i + 1, j + 1), w);
        mix(lo, hi, u)
    }

    pub fn corner_speed(&self, kappa: f64) -> f64 {
        let k = kappa.abs();
        let count = self.a_lat_max.len();
        let v_at = |i: usize| i as f64 * CORNER_DV;
        let fits = |i: usize| get(&self.a_lat_max, i) >= k * v_at(i) * v_at(i);
        let mut i = count.saturating_sub(1);
        while i > 0 && !fits(i) {
            i -= 1;
        }
        if i + 1 >= count {
            return self.v_top;
        }
        // Between grid points i (fits) and i + 1 (does not).
        let (v0, v1) = (v_at(i), v_at(i + 1));
        let (a0, a1) = (get(&self.a_lat_max, i), get(&self.a_lat_max, i + 1));
        let g = |t: f64| {
            let v = v0 + (v1 - v0) * t;
            a0 + (a1 - a0) * t - k * v * v
        };
        let (mut lo, mut hi) = (0.0, 1.0);
        for _ in 0..30 {
            let mid = 0.5 * (lo + hi);
            if g(mid) >= 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        (v0 + (v1 - v0) * lo).min(self.v_top)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Profile {
    /// Planned speed per line sample, m/s.
    pub v: Vec<f64>,
    /// Highest speed from which the car can still brake for every corner ahead, m/s (cornering and
    /// braking passes only, so at least `v`).
    pub envelope: Vec<f64>,
    /// Flying lap, s.
    pub lap_time_s: f64,
}

impl Profile {
    pub fn build(model: &CarModel, limits: &Limits, line: &Line) -> Profile {
        // Effective curvature (see `transient_curvature`); the line's own on the first pass.
        let mut kappa: Vec<f64> = line.curvature.iter().map(|k| k.abs()).collect();
        let mut out = Profile::passes(model, limits, line, &kappa);
        for _ in 0..TRANSIENT_PASSES {
            kappa = transient_curvature(model, line, &out);
            out = Profile::passes(model, limits, line, &kappa);
        }
        out
    }

    fn passes(model: &CarModel, limits: &Limits, line: &Line, kappa: &[f64]) -> Profile {
        let n = line.len();
        let spec = model.spec();
        let next = |i: usize| (i + 1) % n;
        let prev = |i: usize| (i + n - 1) % n;
        let kappa_eff = |i: usize| get(kappa, i);

        let corner: Vec<f64> = (0..n)
            .map(|i| limits.corner_speed(kappa_eff(i)).max(MIN_SPEED))
            .collect();

        // Twice around so the wrap settles.
        let start = argmin(&corner);
        let mut back = corner.clone();
        let mut i = start;
        for _ in 0..2 * n {
            let p = prev(i);
            let v = get(&back, i);
            let a_lat = v * v * kappa_eff(p);
            let (fx, _, beta) = limits.brake(v, a_lat);
            let decel = (-model.path_accel(v, fx, a_lat, beta)).max(0.0);
            let reach = (v * v + 2.0 * decel * get(&line.seg, p)).sqrt();
            if let Some(slot) = back.get_mut(p) {
                *slot = slot.min(reach);
            }
            i = p;
        }

        let start = argmin(&back);
        let mut v = get(&back, start);
        let mut gearbox = Gearbox {
            gear: spec.gear_for_speed(v),
            timer: 0.0,
        };
        let envelope = back.clone();
        let mut out = back.clone();
        let mut i = start;
        for lap in 0..2 {
            for _ in 0..n {
                if lap == 1
                    && let Some(slot) = out.get_mut(i)
                {
                    *slot = v;
                }
                let j = next(i);
                let reach = drive_segment(
                    model,
                    limits,
                    &mut gearbox,
                    v,
                    get(&line.seg, i),
                    kappa_eff(i),
                );
                v = reach.min(get(&back, j));
                i = j;
            }
        }

        let lap_time_s = (0..n)
            .map(|i| 2.0 * get(&line.seg, i) / (get(&out, i) + get(&out, next(i))).max(1e-6))
            .sum();
        Profile {
            v: out,
            envelope,
            lap_time_s,
        }
    }
}

const TRANSIENT_PASSES: usize = 2;
/// Sub-steps per segment at shift events.
const SEGMENT_EVENTS: usize = 8;

/// The shift policy of PHYSICS.md section 6.
#[derive(Debug, Clone, Copy)]
struct Gearbox {
    gear: usize,
    /// No drive while this runs, s.
    timer: f64,
}

/// Path speed where the rev limiter holds the car in `gear`, or `None` below redline. The simulator
/// caps drive at `m (v_red - road) / DT`, so the car settles `F_hold DT / m` below the redline.
fn limiter_hold(model: &CarModel, limits: &Limits, gear: usize, v: f64, kappa: f64) -> Option<f64> {
    let spec = model.spec();
    let v_red = spec.redline_speed_ms(gear);
    if !v_red.is_finite() {
        return None;
    }
    // Sideslip depends weakly on speed.
    let mut u = v.max(v_red);
    for _ in 0..3 {
        let a_lat = u * u * kappa;
        let (traction, c1, c0, beta) = limits.drive(u, a_lat);
        let cb = crate::math::cos(beta).max(0.5);
        // Path acceleration is linear in drive force.
        let a0 = model.path_accel(u, c0, a_lat, beta);
        let slope = model.path_accel(u, c1 + c0, a_lat, beta) - a0;
        if slope <= 0.0 {
            return None;
        }
        let hold = (-a0 / slope).max(0.0);
        let below = v_red * (1.0 - 1e-9);
        if spec.full_throttle_force_n(gear, below).min(traction) < hold {
            return None;
        }
        let road = v_red - hold * crate::DT / spec.mass_kg;
        u = road / cb;
    }
    Some(u)
}

/// Full-throttle speed at the end of one segment. The segment is split at shift start and end so a
/// shift costs exactly its time. The shift policy uses road speed, as the physics does.
fn drive_segment(
    model: &CarModel,
    limits: &Limits,
    gb: &mut Gearbox,
    v0: f64,
    ds: f64,
    kappa: f64,
) -> f64 {
    let spec = model.spec();
    let mut v = v0;
    let mut left = ds;
    for _ in 0..SEGMENT_EVENTS {
        if left <= 1e-9 {
            break;
        }
        let a_lat = v * v * kappa;
        let (traction, c1, c0, beta) = limits.drive(v, a_lat);
        let road = v * crate::math::cos(beta);
        if gb.timer <= 0.0 {
            let target = spec.gear_for_speed(road);
            let shift = if target > gb.gear {
                true
            } else if target < gb.gear {
                let entry = gb
                    .gear
                    .checked_sub(1)
                    .and_then(|g| spec.upshift_speeds_ms.get(g))
                    .copied()
                    .unwrap_or(0.0);
                road < entry * (1.0 - crate::vehicle::DOWNSHIFT_MARGIN)
            } else {
                false
            };
            if shift {
                gb.gear = target;
                gb.timer = spec.shift_time_s;
            }
        }
        let engine = if gb.timer > 0.0 {
            0.0
        } else {
            spec.full_throttle_force_n(gb.gear, road)
        };
        let force = engine.min(traction);
        let accel = model.path_accel(v, c1 * force + c0, a_lat, beta);
        let hold = if gb.timer > 0.0 {
            None
        } else {
            limiter_hold(model, limits, gb.gear, v, kappa)
        };
        if let Some(v_hold) = hold
            && v >= v_hold * (1.0 - 1e-9)
        {
            v = v_hold;
            left = 0.0;
            break;
        }
        let event = if gb.timer > 0.0 {
            (v * gb.timer + 0.5 * accel * gb.timer * gb.timer).max(1e-3)
        } else {
            match spec.upshift_speeds_ms.get(gb.gear) {
                Some(&u) if accel > 0.0 => {
                    let v_cross = u / crate::math::cos(beta).max(0.5);
                    if v_cross > v {
                        ((v_cross * v_cross - v * v) / (2.0 * accel)).max(1e-3)
                    } else {
                        1e-3
                    }
                }
                _ => f64::INFINITY,
            }
        };
        let to_hold = match hold {
            Some(v_hold) if accel > 0.0 => ((v_hold * v_hold - v * v) / (2.0 * accel)).max(1e-3),
            _ => f64::INFINITY,
        };
        let step = left.min(event).min(to_hold);
        let cap = hold.unwrap_or(f64::INFINITY);
        // Midpoint step: acceleration falls with speed.
        let accel_at = |u: f64| {
            // The limiter keeps the car below redline, where the engine gives no force.
            let u = u.min(cap);
            let a_lat = u * u * kappa;
            let (traction, c1, c0, beta) = limits.drive(u, a_lat);
            let engine = if gb.timer > 0.0 {
                0.0
            } else {
                spec.full_throttle_force_n(gb.gear, u * crate::math::cos(beta))
            };
            model.path_accel(u, c1 * engine.min(traction) + c0, a_lat, beta)
        };
        let v_mid = (v * v + accel * step).max(MIN_SPEED * MIN_SPEED).sqrt();
        let accel = accel_at(v_mid);
        let v_next = (v * v + 2.0 * accel * step)
            .max(MIN_SPEED * MIN_SPEED)
            .sqrt()
            .min(cap.max(v));
        let dt = 2.0 * step / (v + v_next).max(1e-6);
        if gb.timer > 0.0 {
            gb.timer = (gb.timer - dt).max(0.0);
            if step < left && event <= step {
                gb.timer = 0.0;
            }
        }
        v = v_next;
        left -= step;
    }
    if left > 1e-9 {
        let cap = if gb.timer > 0.0 {
            None
        } else {
            limiter_hold(model, limits, gb.gear, v, kappa)
        }
        .unwrap_or(f64::INFINITY);
        let a_lat = v * v * kappa;
        let (traction, c1, c0, beta) = limits.drive(v, a_lat);
        let engine = if gb.timer > 0.0 {
            0.0
        } else {
            spec.full_throttle_force_n(gb.gear, v * crate::math::cos(beta))
        };
        let accel = model.path_accel(v, c1 * engine.min(traction) + c0, a_lat, beta);
        v = (v * v + 2.0 * accel * left)
            .max(MIN_SPEED * MIN_SPEED)
            .sqrt()
            .min(cap.max(v));
    }
    v
}

/// Effective curvature magnitude per sample. Changing the yaw rate
/// (`I_z v (kappa dv/ds + v dkappa/ds)`) loads one axle more than the steady split, and lateral
/// load transfer lags by `load_transfer_time_s`, which changes total grip through load
/// sensitivity. Returns the steady curvature that asks as much of the more loaded axle.
fn transient_curvature(model: &CarModel, line: &Line, profile: &Profile) -> Vec<f64> {
    let n = line.len();
    let at = |v: &[f64], i: isize| get(v, i.rem_euclid(n as isize) as usize);
    let spec = model.spec();
    let tau = spec.load_transfer_time_s.max(1e-6);
    // Twice around so the wrap settles.
    let a_lat: Vec<f64> = (0..n)
        .map(|i| get(&profile.v, i) * get(&profile.v, i) * get(&line.curvature, i))
        .collect();
    let mut lagged = vec![0.0; n];
    let mut state = get(&a_lat, n.saturating_sub(1));
    for lap in 0..2 {
        for i in 0..n {
            let v = get(&profile.v, i).max(MIN_SPEED);
            let dt = get(&line.seg, i) / v;
            state += (dt / (tau + dt)) * (get(&a_lat, i) - state);
            if lap == 1
                && let Some(slot) = lagged.get_mut(i)
            {
                *slot = state;
            }
        }
    }
    (0..n as isize)
        .map(|i| {
            let k = at(&line.curvature, i);
            let v = at(&profile.v, i).max(MIN_SPEED);
            let ds_back = at(&line.seg, i - 1);
            let ds_fwd = at(&line.seg, i);
            let span = (ds_back + ds_fwd).max(1e-6);
            let dk = (at(&line.curvature, i + 1) - at(&line.curvature, i - 1)) / span;
            let dv = (at(&profile.v, i + 1) - at(&profile.v, i - 1)) / span;
            let a = v * v * k;
            let moment = model.yaw_inertia * v * (k * dv + v * dk);
            let front = (model.m * a * model.b + moment) / model.wb;
            let rear = (model.m * a * model.a - moment) / model.wb;
            let a_eq = (front.abs() * model.wb / (model.m * model.b))
                .max(rear.abs() * model.wb / (model.m * model.a));
            let grip = |a_t: f64| -> f64 {
                model
                    .loads_at(v, a_t)
                    .iter()
                    .map(|z| model.capacity(*z, 1.0))
                    .sum()
            };
            let lag_gain = grip(a.abs()) / grip(at(&lagged, i).abs()).max(1e-6);
            a_eq * lag_gain / (v * v)
        })
        .collect()
}

fn argmin(v: &[f64]) -> usize {
    v.iter()
        .enumerate()
        .fold(
            (0, f64::INFINITY),
            |(bi, bv), (i, x)| {
                if *x < bv { (i, *x) } else { (bi, bv) }
            },
        )
        .0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CarSpec, CarState, Controls, Design, Ruleset};

    #[test]
    fn profile_acceleration_matches_the_simulator_through_the_gears() {
        // On a straight the profile's full-throttle run, shifts included, matches the simulator.
        let ruleset: Ruleset =
            serde_json::from_str(include_str!("../../../../rules/gt3-v1.json")).unwrap();
        let design: Design = serde_json::from_str(include_str!(
            "../../../../schemas/examples/design.reference.json"
        ))
        .unwrap();
        let spec = CarSpec::new(&design, &ruleset).unwrap();
        let model = CarModel::new(&spec);
        let limits = Limits::new(&model, 1.0);
        let distance = 600.0;
        // Full throttle from 20 m/s, throttle capped to keep the driven wheels inside grip.
        let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 20.0);
        let mut t = 0.0;
        let mut last = car.step(
            &spec,
            Controls {
                throttle: 0.0,
                brake: 0.0,
                steer: 0.0,
            },
        );
        t += crate::DT;
        while car.x < distance {
            let rear_grip = last.wheels[2].capacity_n + last.wheels[3].capacity_n;
            let full = spec.full_throttle_force_n(car.gear, car.body_velocity().0);
            let throttle = if full > 0.0 {
                (0.999 * rear_grip / full).min(1.0)
            } else {
                1.0
            };
            last = car.step(
                &spec,
                Controls {
                    throttle,
                    brake: 0.0,
                    steer: 0.0,
                },
            );
            t += crate::DT;
        }
        let mut gb = Gearbox {
            gear: spec.gear_for_speed(20.0),
            timer: 0.0,
        };
        let (mut v, mut s, mut tp) = (20.0, 0.0, 0.0);
        while s < distance {
            let next = drive_segment(&model, &limits, &mut gb, v, 2.0, 0.0);
            tp += 4.0 / (v + next);
            v = next;
            s += 2.0;
        }
        // The rest (about 0.4%) is load transfer lag after each shift, which the steady profile
        // does not model.
        assert!(
            (tp - t).abs() < 0.005 * t,
            "profile {tp} s vs simulator {t} s"
        );
    }

    /// Reference design with one `[5.0]` gear and a 6.0 final drive: mostly on the rev limiter.
    fn limiter_car(drivetrain: &str) -> CarSpec {
        let ruleset: Ruleset =
            serde_json::from_str(include_str!("../../../../rules/gt3-v1.json")).unwrap();
        let mut design: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../schemas/examples/design.reference.json"
        ))
        .unwrap();
        design["powertrain"]["gear_ratios"] = serde_json::json!([5.0]);
        design["powertrain"]["final_drive"] = serde_json::json!(6.0);
        design["powertrain"]["drivetrain"] = serde_json::json!(drivetrain);
        let design: Design = serde_json::from_value(design).unwrap();
        CarSpec::new(&design, &ruleset).unwrap()
    }

    #[test]
    fn the_profile_holds_the_rev_limiter_like_the_simulator() {
        // The midpoint step once predicted a speed above redline, found no engine force, and
        // coasted. The limiter holds the car at redline.
        for drivetrain in ["RWD", "FWD", "AWD"] {
            let spec = limiter_car(drivetrain);
            let model = CarModel::new(&spec);
            let limits = Limits::new(&model, 1.0);
            let distance = 300.0;
            let mut car = CarState::new(&spec, 0.0, 0.0, 0.0, 3.0);
            let mut last = car.step(
                &spec,
                Controls {
                    throttle: 0.0,
                    brake: 0.0,
                    steer: 0.0,
                },
            );
            let mut t = crate::DT;
            while car.x < distance {
                let driven: f64 = (0..4)
                    .map(|i| {
                        let share = if i < 2 {
                            spec.drive_front / 2.0
                        } else {
                            0.5 - spec.drive_front / 2.0
                        };
                        if share > 0.0 {
                            last.wheels[i].capacity_n / share
                        } else {
                            f64::INFINITY
                        }
                    })
                    .fold(f64::INFINITY, f64::min);
                let full = spec.full_throttle_force_n(car.gear, car.body_velocity().0);
                let throttle = if full > 0.0 {
                    (0.999 * driven / full).min(1.0)
                } else {
                    1.0
                };
                last = car.step(
                    &spec,
                    Controls {
                        throttle,
                        brake: 0.0,
                        steer: 0.0,
                    },
                );
                t += crate::DT;
            }
            let held = car.speed_ms();
            let mut gb = Gearbox {
                gear: spec.gear_for_speed(3.0),
                timer: 0.0,
            };
            let (mut v, mut s, mut tp) = (3.0, 0.0, 0.0);
            while s < distance {
                let next = drive_segment(&model, &limits, &mut gb, v, 2.0, 0.0);
                tp += 4.0 / (v + next);
                v = next;
                s += 2.0;
            }
            assert!(
                (v - held).abs() < 0.005 * held,
                "{drivetrain}: profile ends at {v} m/s, the simulator holds {held} m/s"
            );
            assert!(
                (tp - t).abs() < 0.01 * t,
                "{drivetrain}: profile {tp} s vs simulator {t} s"
            );
        }
    }

    #[test]
    fn less_torque_never_makes_a_limiter_car_faster() {
        // Cutting design 137's torque to 20% made it faster when the profile coasted past redline.
        let track: crate::Track =
            serde_json::from_str(include_str!("../../../../tracks/long-reach.json")).unwrap();
        let track = crate::TrackModel::new(&track).unwrap();
        for drivetrain in ["RWD", "FWD", "AWD"] {
            let spec = limiter_car(drivetrain);
            let full = crate::driver::theoretical_lap_s(&spec, &track).unwrap();
            for share in [0.8, 0.5, 0.2] {
                let mut weak = spec.clone();
                for point in &mut weak.torque_curve {
                    point[1] *= share;
                }
                let lap = crate::driver::theoretical_lap_s(&weak, &track).unwrap();
                assert!(
                    lap >= full - 1e-9,
                    "{drivetrain}: {share} of the torque laps in {lap} s, full torque {full} s"
                );
            }
        }
    }

    #[test]
    fn a_higher_inertia_car_needs_more_grip_through_a_direction_change() {
        // Changing yaw rate loads one axle, so through an inflection the effective curvature
        // exceeds the line's, more so with more yaw inertia.
        let ruleset: Ruleset =
            serde_json::from_str(include_str!("../../../../rules/gt3-v1.json")).unwrap();
        let track: crate::Track =
            serde_json::from_str(include_str!("../../../../tracks/hollow-ridge.json")).unwrap();
        let track = crate::TrackModel::new(&track).unwrap();
        let mut design: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../schemas/examples/design.reference.json"
        ))
        .unwrap();
        let model_of = |design: &serde_json::Value| {
            let design: Design = serde_json::from_value(design.clone()).unwrap();
            CarModel::new(&CarSpec::new(&design, &ruleset).unwrap())
        };
        // Same line and speed profile: only the car differs.
        let short_model = model_of(&design);
        let line = Line::build(
            &track,
            &super::super::line::LineGeometry::of(short_model.spec()),
        );
        let limits = Limits::new(&short_model, 1.0);
        let plain: Vec<f64> = line.curvature.iter().map(|k| k.abs()).collect();
        let profile = Profile::passes(&short_model, &limits, &line, &plain);
        let short = transient_curvature(&short_model, &line, &profile);
        design["chassis"]["wheelbase_m"] = serde_json::json!(3.2);
        let long = transient_curvature(&model_of(&design), &line, &profile);
        let n = line.len();
        let inflections: Vec<usize> = (0..n)
            .filter(|&i| line.curvature[i] * line.curvature[(i + 1) % n] < 0.0)
            .collect();
        assert!(!inflections.is_empty());
        for i in inflections {
            assert!(short[i] > line.curvature[i].abs(), "sample {i}");
            assert!(
                long[i] > short[i],
                "sample {i}: long {} short {}",
                long[i],
                short[i]
            );
        }
    }
}
