//! The speed profile: the fastest speed at every point of the racing line that this car can
//! actually follow.
//!
//! 1. **Cornering limit.** For each speed on a grid, the largest lateral acceleration the car
//!    can hold ([`CarModel::max_lateral`]); at each line point the largest speed whose limit
//!    covers the line's curvature. Capped at the car's drag-limited top speed.
//! 2. **Braking (backward pass).** Walking backwards from the slowest point, the speed before
//!    each point is limited by the deceleration the car can make there with the lateral
//!    acceleration the line asks for: brake force by capacity and bias, each wheel within its
//!    friction circle, plus drag and front scrub.
//! 3. **Acceleration (forward pass).** Walking forwards, the speed after each point is limited
//!    by the drive force in the gear the shift policy is in (including the time with no drive
//!    while a shift is in progress), by traction on the driven wheels with the lateral load
//!    they carry, and by drag and scrub.
//!
//! The longitudinal limits are tabulated per car over speed and lateral acceleration (as a
//! fraction of the cornering limit at that speed) and interpolated bilinearly.

use super::line::Line;
use super::model::{CarModel, Mode};

/// Speed grid spacing of the cornering limit, m/s.
const CORNER_DV: f64 = 0.5;
/// Speed grid spacing of the longitudinal tables, m/s.
const TABLE_DV: f64 = 2.0;
/// Lateral fractions in the longitudinal tables: 0, 1/(N-1), ..., 1.
const TABLE_NR: usize = 11;
/// Lowest speed the profile ever plans, m/s.
const MIN_SPEED: f64 = 3.0;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

/// Linear interpolation in a table with spacing `dv` starting at 0.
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

/// Longitudinal capability of one car, tabulated.
#[derive(Debug, Clone)]
pub(crate) struct Limits {
    /// Lateral acceleration the car can hold at `k * CORNER_DV`, m/s^2.
    pub a_lat_max: Vec<f64>,
    /// Drive: `[speed][fraction]` of (largest drive force, c1, c0).
    drive: Vec<[(f64, f64, f64); TABLE_NR]>,
    /// Brake: `[speed][fraction]` of (net contact force, brake input).
    brake: Vec<[(f64, f64); TABLE_NR]>,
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
            let mut d = [(0.0, 1.0, 0.0); TABLE_NR];
            let mut b = [(0.0, 0.0); TABLE_NR];
            for (r, (dslot, bslot)) in d.iter_mut().zip(b.iter_mut()).enumerate() {
                let a_lat = amax * r as f64 / (TABLE_NR - 1) as f64;
                let lim = model.long_limit(v, a_lat, Mode::Drive, grip);
                *dslot = (lim.effort, lim.c1, lim.c0);
                let lim = model.long_limit(v, a_lat, Mode::Brake, grip);
                *bslot = (lim.fx_n, lim.effort);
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

    /// Lateral acceleration the car can hold at `v`, m/s^2.
    pub fn a_lat(&self, v: f64) -> f64 {
        lerp_table(&self.a_lat_max, CORNER_DV, v)
    }

    /// Bilinear weights into the longitudinal tables.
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

    /// Drive limit at `v` and `a_lat`: (largest drive force, c1, c0) with contact force
    /// `c1 * F + c0`.
    pub fn drive(&self, v: f64, a_lat: f64) -> (f64, f64, f64) {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.drive
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or((0.0, 1.0, 0.0))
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

    /// Brake limit at `v` and `a_lat`: (net contact force, negative; brake input).
    pub fn brake(&self, v: f64, a_lat: f64) -> (f64, f64) {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.brake
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or((0.0, 0.0))
        };
        let mix =
            |p: (f64, f64), q: (f64, f64), t: f64| (p.0 + (q.0 - p.0) * t, p.1 + (q.1 - p.1) * t);
        let lo = mix(at(i, j), at(i, j + 1), w);
        let hi = mix(at(i + 1, j), at(i + 1, j + 1), w);
        mix(lo, hi, u)
    }

    /// The highest speed at which the car can hold a path of curvature `kappa`, m/s.
    pub fn corner_speed(&self, kappa: f64) -> f64 {
        let k = kappa.abs();
        let count = self.a_lat_max.len();
        let v_at = |i: usize| i as f64 * CORNER_DV;
        let fits = |i: usize| get(&self.a_lat_max, i) >= k * v_at(i) * v_at(i);
        // Scan down from the top of the grid for the first speed that fits.
        let mut i = count.saturating_sub(1);
        while i > 0 && !fits(i) {
            i -= 1;
        }
        if i + 1 >= count {
            return self.v_top;
        }
        // Between grid points i (fits) and i + 1 (does not): solve on the linear segment.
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

/// A speed profile along a line.
#[derive(Debug, Clone)]
pub(crate) struct Profile {
    /// Planned speed at each line sample, m/s.
    pub v: Vec<f64>,
    /// Flying lap time, s.
    pub lap_time_s: f64,
}

impl Profile {
    pub fn build(model: &CarModel, limits: &Limits, line: &Line) -> Profile {
        let n = line.len();
        let spec = model.spec();
        let m = model.m;
        let next = |i: usize| (i + 1) % n;
        let prev = |i: usize| (i + n - 1) % n;

        // 1. Cornering limit.
        let corner: Vec<f64> = line
            .curvature
            .iter()
            .map(|k| limits.corner_speed(*k).max(MIN_SPEED))
            .collect();

        // 2. Backward pass from the slowest point, twice around so the wrap settles.
        let start = argmin(&corner);
        let mut back = corner.clone();
        let mut i = start;
        for _ in 0..2 * n {
            let p = prev(i);
            let v = get(&back, i);
            let kappa = get(&line.curvature, p);
            let a_lat = v * v * kappa.abs();
            let (fx, _) = limits.brake(v, a_lat);
            let decel = ((model.drag(v) - fx) / m).max(0.0);
            let reach = (v * v + 2.0 * decel * get(&line.seg, p)).sqrt();
            if let Some(slot) = back.get_mut(p) {
                *slot = slot.min(reach);
            }
            i = p;
        }

        // 3. Forward pass with the gearbox, from the slowest point, twice around.
        let start = argmin(&back);
        let mut v = get(&back, start);
        let mut gear = spec.gear_for_speed(v);
        let mut shift_timer = 0.0;
        let mut out = back.clone();
        let mut i = start;
        for lap in 0..2 {
            for _ in 0..n {
                if lap == 1
                    && let Some(slot) = out.get_mut(i)
                {
                    *slot = v;
                }
                // The shift policy of PHYSICS.md section 6, as the car would run it.
                if shift_timer <= 0.0 {
                    let target = spec.gear_for_speed(v);
                    let shift = if target > gear {
                        true
                    } else if target < gear {
                        let entry = gear
                            .checked_sub(1)
                            .and_then(|g| spec.upshift_speeds_ms.get(g))
                            .copied()
                            .unwrap_or(0.0);
                        v < entry * (1.0 - crate::vehicle::DOWNSHIFT_MARGIN)
                    } else {
                        false
                    };
                    if shift {
                        gear = target;
                        shift_timer = spec.shift_time_s;
                    }
                }
                let engine = if shift_timer > 0.0 {
                    0.0
                } else {
                    spec.full_throttle_force_n(gear, v)
                };
                let kappa = get(&line.curvature, i);
                let a_lat = v * v * kappa.abs();
                let (traction, c1, c0) = limits.drive(v, a_lat);
                let force = engine.min(traction);
                let accel = (c1 * force + c0 - model.drag(v)) / m;
                let ds = get(&line.seg, i);
                let j = next(i);
                let reach = (v * v + 2.0 * accel * ds).max(MIN_SPEED * MIN_SPEED).sqrt();
                let v_next = reach.min(get(&back, j));
                let dt = 2.0 * ds / (v + v_next).max(1e-6);
                if shift_timer > 0.0 {
                    shift_timer -= dt;
                }
                v = v_next;
                i = j;
            }
        }

        let lap_time_s = (0..n)
            .map(|i| 2.0 * get(&line.seg, i) / (get(&out, i) + get(&out, next(i))).max(1e-6))
            .sum();
        Profile { v: out, lap_time_s }
    }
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
