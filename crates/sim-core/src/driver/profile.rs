//! The speed profile: the fastest speed at every point of the racing line that this car can
//! actually follow.
//!
//! 1. **Cornering limit.** For each speed on a grid, the largest lateral acceleration the car
//!    can hold ([`CarModel::max_lateral`], a trim of the simulator); at each line point the
//!    largest speed whose limit covers the line's curvature. Capped at the car's top speed.
//! 2. **Braking (backward pass).** Walking backwards from the slowest point, the speed before
//!    each point is limited by the path deceleration of the hardest brake trim there.
//! 3. **Acceleration (forward pass).** Walking forwards, the speed after each point is limited
//!    by the drive force in the gear the shift policy is in (no drive while a shift is in
//!    progress, the rev limiter held as the simulator holds it), by the drive interval of the
//!    trims there (traction, and on a steered driven axle the drive steering needs), and by
//!    drag, scrub, and sideslip, all inside the trims' path acceleration.
//! 4. **Transients.** The simulator's load transfer lags the contact forces, and a changing
//!    yaw rate needs a yaw moment. A sweep along the lap carries the lagged transfer exactly as
//!    the simulator steps it and checks a trim at every point with the planned speed, path
//!    acceleration, yaw acceleration, and that transfer. Where none is holdable the point's
//!    grip scale drops and the passes run again.
//!
//! The longitudinal limits are tabulated per car over speed and lateral acceleration (as a
//! fraction of the cornering limit at that speed) and interpolated bilinearly.

use super::line::Line;
use super::model::{CarModel, Command, Transfer, Trim, Use};

/// Speed grid spacing of the cornering limit, m/s.
const CORNER_DV: f64 = 1.0;
/// Speed grid spacing of the longitudinal tables, m/s.
const TABLE_DV: f64 = 2.0;
/// Lateral fractions in the longitudinal tables: 0, 1/(N-1), ..., 1.
const TABLE_NR: usize = 6;
/// Lowest speed the profile ever plans, m/s.
const MIN_SPEED: f64 = 3.0;
/// Rounds of the transient check, and the factor a failing point's grip scale drops by.
const TRANSIENT_ROUNDS: usize = 8;
const TRANSIENT_STEP: f64 = 0.97;
/// A failing point lowers the grip scale this far (in time at the planned speed) either side.
const TRANSIENT_SPREAD_S: f64 = 0.1;
/// The transient check judges with this much more grip than the plan: the steady profile sits
/// on its interpolated limit, and only a transient excess beyond that tolerance counts.
const TRANSIENT_TOLERANCE: f64 = 0.01;
/// Rounds of the drive-interval correction (a point where the available drive is below what
/// steering needs is planned slower).
const SHORT_DRIVE_ROUNDS: usize = 3;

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

/// The drive limit at one speed and lateral acceleration: the drive forces that hold the path
/// (`lo..hi`, N), the path acceleration at each end (m/s^2), and the sideslip (rad).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct DriveCell {
    pub lo: f64,
    pub hi: f64,
    pub at_lo: f64,
    pub at_hi: f64,
    pub beta: f64,
}

impl DriveCell {
    /// Path acceleration at drive force `f` (linear between the ends; below the interval the
    /// lower end's, which the caller treats as a shortfall).
    pub fn accel(&self, f: f64) -> f64 {
        let span = self.hi - self.lo;
        if span <= 1e-9 {
            return self.at_hi;
        }
        let u = ((f - self.lo) / span).clamp(0.0, 1.0);
        self.at_lo + (self.at_hi - self.at_lo) * u
    }

    fn mix(self, o: DriveCell, t: f64) -> DriveCell {
        let m = |a: f64, b: f64| a + (b - a) * t;
        DriveCell {
            lo: m(self.lo, o.lo),
            hi: m(self.hi, o.hi),
            at_lo: m(self.at_lo, o.at_lo),
            at_hi: m(self.at_hi, o.at_hi),
            beta: m(self.beta, o.beta),
        }
    }
}

/// The brake limit at one speed and lateral acceleration: path acceleration (negative,
/// m/s^2), brake input, and sideslip (rad).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct BrakeCell {
    pub a_t: f64,
    pub pedal: f64,
    pub beta: f64,
}

impl BrakeCell {
    fn mix(self, o: BrakeCell, t: f64) -> BrakeCell {
        let m = |a: f64, b: f64| a + (b - a) * t;
        BrakeCell {
            a_t: m(self.a_t, o.a_t),
            pedal: m(self.pedal, o.pedal),
            beta: m(self.beta, o.beta),
        }
    }
}

/// Longitudinal capability of one car, tabulated.
#[derive(Debug, Clone)]
pub(crate) struct Limits {
    /// The car the limits are of (grip and wear included).
    pub model: CarModel,
    /// Lateral acceleration the car can hold at `k * CORNER_DV`, m/s^2.
    pub a_lat_max: Vec<f64>,
    drive: Vec<[DriveCell; TABLE_NR]>,
    brake: Vec<[BrakeCell; TABLE_NR]>,
    pub v_top: f64,
}

impl Limits {
    /// The limits of `model` with every tire's grip scaled by `grip`.
    pub fn new(model: &CarModel, grip: f64) -> Limits {
        let model = model.with_grip(grip);
        let spec = model.spec();
        let v_top = spec.top_speed_ms().max(MIN_SPEED + 1.0);
        let v_max = v_top + 2.0 * TABLE_DV;
        let corner_count = (v_max / CORNER_DV).ceil() as usize + 2;
        // Each speed's climb starts from the previous speed's limit.
        let mut a_lat_max = Vec::with_capacity(corner_count);
        let mut prev: Option<(f64, Trim)> = None;
        for k in 0..corner_count {
            let (a, t) =
                model.max_lateral_from(k as f64 * CORNER_DV, prev.as_ref().map(|(a, t)| (*a, t)));
            a_lat_max.push(a);
            prev = t.map(|t| (a, t));
        }
        let table_count = (v_max / TABLE_DV).ceil() as usize + 2;
        let mut drive = Vec::with_capacity(table_count);
        let mut brake = Vec::with_capacity(table_count);
        for k in 0..table_count {
            let v = (k as f64 * TABLE_DV).max(1.0);
            let amax = lerp_table(&a_lat_max, CORNER_DV, v);
            let mut d = [DriveCell::default(); TABLE_NR];
            let mut b = [BrakeCell::default(); TABLE_NR];
            // The hold trim carried across the row, from one lateral fraction to the next.
            let mut held: Option<(f64, Trim)> = None;
            for r in 0..TABLE_NR {
                // Just inside the limit at the last fraction, so the bisection's tolerance
                // leaves a holdable state.
                let frac = r as f64 / (TABLE_NR - 1) as f64;
                let a_lat = amax * frac * (1.0 - 1e-3);
                let hold = model.hold_trim_from(v, a_lat, held.as_ref().map(|(a, t)| (*a, t)));
                if let Some(t) = hold {
                    held = Some((a_lat, t));
                }
                let cell = if let Some((lo, hi)) = model.drive_interval_with(v, a_lat, hold) {
                    DriveCell {
                        lo: lo.command,
                        hi: hi.command,
                        at_lo: lo.a_t,
                        at_hi: hi.a_t,
                        beta: hi.beta,
                    }
                } else {
                    d_prev(&d, r)
                };
                if let Some(slot) = d.get_mut(r) {
                    *slot = cell;
                }

                let bcell = if let Some(t) = model.brake_limit_with(v, a_lat, hold) {
                    BrakeCell {
                        a_t: t.a_t,
                        pedal: (-t.command / model.brake_max.max(1e-9)).clamp(0.0, 1.0),
                        beta: t.beta,
                    }
                } else {
                    // No brake trim: coasting at most (drag only).
                    BrakeCell {
                        a_t: -model.drag(v) / model.m,
                        pedal: 0.0,
                        beta: 0.0,
                    }
                };
                if let Some(slot) = b.get_mut(r) {
                    *slot = bcell;
                }
            }
            drive.push(d);
            brake.push(b);
        }
        Limits {
            model,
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

    /// Drive limit at `v` and lateral acceleration `a_lat`.
    pub fn drive(&self, v: f64, a_lat: f64) -> DriveCell {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.drive
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or_default()
        };
        let lo = at(i, j).mix(at(i, j + 1), w);
        let hi = at(i + 1, j).mix(at(i + 1, j + 1), w);
        lo.mix(hi, u)
    }

    /// Brake limit at `v` and lateral acceleration `a_lat`: (path acceleration, negative;
    /// brake input; sideslip).
    pub fn brake(&self, v: f64, a_lat: f64) -> (f64, f64, f64) {
        let (i, u, j, w) = self.cell(v, a_lat);
        let at = |i: usize, j: usize| {
            self.brake
                .get(i)
                .and_then(|row| row.get(j))
                .copied()
                .unwrap_or_default()
        };
        let lo = at(i, j).mix(at(i, j + 1), w);
        let hi = at(i + 1, j).mix(at(i + 1, j + 1), w);
        let c = lo.mix(hi, u);
        (c.a_t, c.pedal, c.beta)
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

/// The last filled drive cell before `r` (a row's cells past the cornering limit's numerical
/// edge reuse the previous one).
fn d_prev(d: &[DriveCell; TABLE_NR], r: usize) -> DriveCell {
    d.get(r.saturating_sub(1)).copied().unwrap_or_default()
}

/// A speed profile along a line.
#[derive(Debug, Clone)]
pub(crate) struct Profile {
    /// Planned speed at each line sample, m/s.
    pub v: Vec<f64>,
    /// Flying lap time, s.
    pub lap_time_s: f64,
    /// Grip scale at each sample the transient check left (1 where the steady limits hold).
    pub scale: Vec<f64>,
}

impl Profile {
    /// The profile, with the transient check.
    pub fn build(limits: &Limits, line: &Line) -> Profile {
        let n = line.len();
        let mut scale = vec![1.0; n];
        let mut out = Profile::with_scale(limits, line, &scale);
        for _ in 0..TRANSIENT_ROUNDS {
            let bad = transient_failures(limits, line, &out);
            if bad.is_empty() {
                break;
            }
            // Lower the grip scale around each failing point over about TRANSIENT_SPREAD_S
            // of travel, so the correction is a smooth slower stretch, not a dip (a dip
            // would itself need more yaw acceleration).
            let mut lowered = vec![false; n];
            for i in bad {
                let v = get(&out.v, i).max(MIN_SPEED);
                let reach = (v * TRANSIENT_SPREAD_S / line.ds_c.max(1e-6)).ceil() as isize;
                for k in -reach..=reach {
                    let j = (i as isize + k).rem_euclid(n as isize) as usize;
                    if let Some(flag) = lowered.get_mut(j) {
                        *flag = true;
                    }
                }
            }
            for (s, low) in scale.iter_mut().zip(&lowered) {
                if *low {
                    *s *= TRANSIENT_STEP;
                }
            }
            out = Profile::with_scale(limits, line, &scale);
        }
        out
    }

    /// The profile with a given grip scale per sample (no transient check): the passes, and
    /// the drive-interval correction.
    pub fn with_scale(limits: &Limits, line: &Line, scale: &[f64]) -> Profile {
        let mut scale = scale.to_vec();
        let mut out = Profile::passes(limits, line, &scale);
        for _ in 0..SHORT_DRIVE_ROUNDS {
            if out.1.is_empty() {
                break;
            }
            for &i in &out.1 {
                if let Some(s) = scale.get_mut(i) {
                    *s *= TRANSIENT_STEP;
                }
            }
            out = Profile::passes(limits, line, &scale);
        }
        let mut p = out.0;
        p.scale = scale;
        p
    }

    /// The cornering limit and the braking and acceleration passes with grip scale `scale`
    /// per sample. Also returns the samples where the drive available (engine, or none in a
    /// shift) fell below what holding the path needs.
    fn passes(limits: &Limits, line: &Line, scale: &[f64]) -> (Profile, Vec<usize>) {
        let n = line.len();
        let model = &limits.model;
        let spec = model.spec();
        let next = |i: usize| (i + 1) % n;
        let prev = |i: usize| (i + n - 1) % n;
        let kappa_at = |i: usize| get(&line.curvature, i).abs();
        let sc = |i: usize| get(scale, i).max(1e-3);

        // 1. Cornering limit, at each sample's grip scale.
        let corner: Vec<f64> = (0..n)
            .map(|i| limits.corner_speed(kappa_at(i) / sc(i)).max(MIN_SPEED))
            .collect();

        // 2. Backward pass from the slowest point, twice around so the wrap settles.
        let start = argmin(&corner);
        let mut back = corner.clone();
        let mut i = start;
        for _ in 0..2 * n {
            let p = prev(i);
            let v = get(&back, i);
            let a_lat = v * v * kappa_at(p) / sc(p);
            let (a_t, _, _) = limits.brake(v, a_lat);
            let decel = (-a_t * sc(p)).max(0.0);
            let reach = (v * v + 2.0 * decel * get(&line.seg, p)).sqrt();
            if let Some(slot) = back.get_mut(p) {
                *slot = slot.min(reach);
            }
            i = p;
        }

        // 3. Forward pass with the gearbox, from the slowest point, twice around.
        let start = argmin(&back);
        let mut v = get(&back, start);
        let mut gearbox = Gearbox {
            gear: spec.gear_for_speed(v),
            timer: 0.0,
        };
        let mut out = back.clone();
        let mut short = Vec::new();
        let mut i = start;
        for lap in 0..2 {
            for _ in 0..n {
                if lap == 1
                    && let Some(slot) = out.get_mut(i)
                {
                    *slot = v;
                }
                let j = next(i);
                let (reach, lacking) = drive_segment(
                    limits,
                    &mut gearbox,
                    v,
                    get(&line.seg, i),
                    kappa_at(i),
                    sc(i),
                );
                if lap == 1 && lacking {
                    short.push(i);
                }
                v = reach.min(get(&back, j));
                i = j;
            }
        }

        let lap_time_s = (0..n)
            .map(|i| 2.0 * get(&line.seg, i) / (get(&out, i) + get(&out, next(i))).max(1e-6))
            .sum();
        (
            Profile {
                v: out,
                lap_time_s,
                scale: Vec::new(),
            },
            short,
        )
    }
}

/// Sub-steps a segment may be split into at shift events.
const SEGMENT_EVENTS: usize = 8;

/// The gearbox as the profile runs it: the shift policy of PHYSICS.md section 6.
#[derive(Debug, Clone, Copy)]
struct Gearbox {
    gear: usize,
    /// Time left in a shift in progress (no drive), s.
    timer: f64,
}

/// Path acceleration at speed `u` on curvature `kappa` with grip scale `scale` and the gearbox
/// as it is: the drive the engine gives (none in a shift) up to the drive interval's top, and
/// whether that drive is below the interval's bottom (the car cannot hold the path there).
fn drive_accel(limits: &Limits, gb: &Gearbox, u: f64, kappa: f64, scale: f64) -> (f64, bool) {
    let spec = limits.model.spec();
    let a_lat = u * u * kappa / scale;
    let cell = limits.drive(u, a_lat);
    let road = u * crate::math::cos(cell.beta);
    let engine = if gb.timer > 0.0 {
        0.0
    } else {
        spec.full_throttle_force_n(gb.gear, road)
    };
    let top = cell.hi * scale;
    let force = engine.min(top);
    // Below the interval's bottom the steering needs more drive than there is.
    let lacking = force + 1e-6 < cell.lo;
    let a = cell.accel(force.max(cell.lo.min(top)));
    // The grip scale shrinks the part of the acceleration the tires give, not drag.
    let drag = -limits.model.drag(u) / limits.model.m;
    let a = if a > drag {
        drag + (a - drag) * scale
    } else {
        a
    };
    (a, lacking)
}

/// The path speed at which the rev limiter holds the car in `gear`, or `None` if the car cannot
/// reach its redline. The simulator caps drive at what brings the road speed to the redline
/// within one step (`m (v_red - road) / DT`), so a car whose drive exceeds the force that holds
/// speed settles where that cap equals it: just below the redline by `F_hold DT / m`.
fn limiter_hold(limits: &Limits, gear: usize, v: f64, kappa: f64, scale: f64) -> Option<f64> {
    let spec = limits.model.spec();
    let v_red = spec.redline_speed_ms(gear);
    if !v_red.is_finite() {
        return None;
    }
    let mut u = v.max(v_red);
    for _ in 0..3 {
        let cell = limits.drive(u, u * u * kappa / scale);
        let cb = crate::math::cos(cell.beta).max(0.5);
        // The drive force that holds speed: path acceleration is linear in it.
        let span = cell.hi - cell.lo;
        let slope = if span > 1e-9 {
            (cell.at_hi - cell.at_lo) / span
        } else {
            1.0 / limits.model.m
        };
        if slope <= 0.0 {
            return None;
        }
        let hold = (cell.lo - cell.at_lo / slope).max(0.0);
        let below = v_red * (1.0 - 1e-9);
        if spec.full_throttle_force_n(gear, below).min(cell.hi * scale) < hold {
            return None;
        }
        let road = v_red - hold * crate::DT / spec.mass_kg;
        u = road / cb;
    }
    Some(u)
}

/// Full-throttle (or traction-limited) acceleration over one line segment of length `ds` and
/// curvature `kappa` from speed `v`, running the gearbox: the segment is split where a shift
/// starts and ends and where the rev limiter is reached, so each costs exactly its time. The
/// shift policy uses road speed (along the car's axis), as the physics does. Returns the speed
/// at the end and whether the available drive fell short of what holding the path needs.
fn drive_segment(
    limits: &Limits,
    gb: &mut Gearbox,
    v0: f64,
    ds: f64,
    kappa: f64,
    scale: f64,
) -> (f64, bool) {
    let spec = limits.model.spec();
    let mut v = v0;
    let mut left = ds;
    let mut lacking = false;
    for _ in 0..SEGMENT_EVENTS {
        if left <= 1e-9 {
            break;
        }
        let beta = limits.drive(v, v * v * kappa / scale).beta;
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
        let (accel, short) = drive_accel(limits, gb, v, kappa, scale);
        lacking |= short;
        // The rev limiter: the speed it holds the car at in this gear. Already there: hold it
        // through the rest of the segment.
        let hold = if gb.timer > 0.0 {
            None
        } else {
            limiter_hold(limits, gb.gear, v, kappa, scale)
        };
        if let Some(v_hold) = hold
            && v >= v_hold * (1.0 - 1e-9)
        {
            v = v_hold;
            left = 0.0;
            break;
        }
        // The next event: the end of a shift in progress, the next upshift point, or the
        // limiter.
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
        // Midpoint (second-order) step, never evaluated past the limiter's speed.
        let v_mid = (v * v + accel * step)
            .max(MIN_SPEED * MIN_SPEED)
            .sqrt()
            .min(cap.max(v));
        let (accel, short) = drive_accel(limits, gb, v_mid, kappa, scale);
        lacking |= short;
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
    // Any remainder after the event budget is driven at the last acceleration, no faster than
    // the limiter holds.
    if left > 1e-9 {
        let cap = if gb.timer > 0.0 {
            None
        } else {
            limiter_hold(limits, gb.gear, v, kappa, scale)
        }
        .unwrap_or(f64::INFINITY);
        let (accel, short) = drive_accel(limits, gb, v, kappa, scale);
        lacking |= short;
        v = (v * v + 2.0 * accel * left)
            .max(MIN_SPEED * MIN_SPEED)
            .sqrt()
            .min(cap.max(v));
    }
    (v, lacking)
}

/// The samples of `profile` where the car cannot hold the plan once transients are counted:
/// the load transfer carried along the lap with the simulator's own first-order lag (exactly
/// as it steps it, `DT / (tau + DT)` per step), and the yaw moment `I_z d(v kappa)/dt` the
/// changing yaw rate needs. At each sample a trim with the planned speed, path acceleration,
/// yaw acceleration, and the lagged transfer must exist and be holdable.
fn transient_failures(limits: &Limits, line: &Line, profile: &Profile) -> Vec<usize> {
    let model = &limits.model.with_grip(1.0 + TRANSIENT_TOLERANCE);
    let spec = model.spec();
    let n = line.len();
    if n < 3 {
        return Vec::new();
    }
    let at = |v: &[f64], i: usize| get(v, i % n);
    let tau = spec.load_transfer_time_s.max(0.0);
    let keep = if tau > 0.0 {
        tau / (tau + crate::DT)
    } else {
        0.0
    };
    // Planned path acceleration, curvature, and yaw acceleration at each sample.
    let plan = |i: usize| {
        let v = at(&profile.v, i).max(MIN_SPEED);
        let v1 = at(&profile.v, i + 1).max(MIN_SPEED);
        let v0 = at(&profile.v, i + n - 1).max(MIN_SPEED);
        let seg = at(&line.seg, i).max(1e-6);
        let seg0 = at(&line.seg, i + n - 1).max(1e-6);
        let a_t = (v1 * v1 - v * v) / (2.0 * seg);
        let k = at(&line.curvature, i);
        let k1 = at(&line.curvature, i + 1);
        let k0 = at(&line.curvature, i + n - 1);
        let d_r = (v1 * k1 - v0 * k0) / (seg + seg0);
        (v, k, a_t, v * d_r, seg)
    };
    // Start where the car is slowest, with the transfer settled there.
    let start = argmin(&profile.v);
    let (v, k, a_t, _, _) = plan(start);
    let mut tr = (model.m * a_t + model.drag(v), model.m * v * v * k);
    let mut guess: Option<Trim> = model.hold_trim(v, v * v * k);
    let mut bad = Vec::new();
    for lap in 0..2 {
        for step in 0..n {
            let i = (start + step) % n;
            let (v, k, a_t, yaw_acc, seg) = plan(i);
            let contact = if lap == 0 {
                (model.m * a_t + model.drag(v), model.m * v * v * k)
            } else {
                // The same tolerance longitudinally: where the plan is at full throttle or at the
                // brake limit, the trim is asked for a hair less.
                let a_want = a_t - a_t.signum() * (TRANSIENT_TOLERANCE * a_t.abs() + 0.05);
                let a_want = if a_t.abs() < 0.05 { 0.0 } else { a_want };
                let want = Transfer::Lagged(tr.0, tr.1);
                let t = model
                    .trim(v, k, yaw_acc, Command::Accel(a_want), want, guess.as_ref())
                    .or_else(|| continued(model, v, k, yaw_acc, a_want, tr));
                let straight_brake = a_t < 0.0 && k.abs() * v * v < 1e-3 * model.g;
                let use_ = if straight_brake {
                    Use::StraightBrake
                } else {
                    Use::Transient
                };
                match t {
                    Some(t) if model.holdable(v, k, &t, use_) => {
                        guess = Some(t);
                        t.out.tire_force_body_n()
                    }
                    other => {
                        bad.push(i);
                        if let Some(t) = other {
                            guess = Some(t);
                        }
                        (model.m * a_t + model.drag(v), model.m * v * v * k)
                    }
                }
            };
            // The simulator's lag over the time to the next sample.
            let steps = seg / v / crate::DT;
            let decay = lag_decay(keep, steps);
            tr = (
                contact.0 + (tr.0 - contact.0) * decay,
                contact.1 + (tr.1 - contact.1) * decay,
            );
        }
    }
    bad
}

/// `keep` to the power `steps` (`steps >= 0`): the share of a transfer error left after
/// `steps` simulator steps. Whole steps by repeated squaring (multiplication only, so every
/// build computes the same bits); a fractional last step linearly.
fn lag_decay(keep: f64, steps: f64) -> f64 {
    let steps = steps.max(0.0);
    let whole = steps.floor();
    let mut n = whole as u64;
    let (mut base, mut out) = (keep, 1.0);
    while n > 0 {
        if n & 1 == 1 {
            out *= base;
        }
        base *= base;
        n >>= 1;
    }
    out * (1.0 - (steps - whole) * (1.0 - keep))
}

/// The trim at a transient state by continuation from the settled corner at the same speed
/// and curvature: path acceleration, yaw acceleration, and transfer blended in over a few
/// steps (Newton from a distant state can miss a trim that exists).
fn continued(
    model: &CarModel,
    v: f64,
    k: f64,
    yaw_acc: f64,
    a_t: f64,
    tr: (f64, f64),
) -> Option<Trim> {
    let base = model.hold_trim(v, v * v * k.abs())?;
    let mut t = model.trim(
        v,
        k,
        0.0,
        Command::Accel(0.0),
        Transfer::Settled,
        Some(&base),
    )?;
    let from = t.transfer;
    for step in 1..=CONTINUATION_STEPS {
        let f = step as f64 / CONTINUATION_STEPS as f64;
        let blend = Transfer::Lagged(from.0 + (tr.0 - from.0) * f, from.1 + (tr.1 - from.1) * f);
        t = model.trim(v, k, yaw_acc * f, Command::Accel(a_t * f), blend, Some(&t))?;
    }
    Some(t)
}

/// Steps of [`continued`].
const CONTINUATION_STEPS: usize = 6;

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
        // Review finding 12: on a straight the profile's full-throttle run, shifts
        // included, takes the time the simulator takes (a shift costs its time, not a whole
        // line segment).
        let ruleset: Ruleset =
            serde_json::from_str(include_str!("../../../../rules/formula-a-v1.json")).unwrap();
        let design: Design = serde_json::from_str(include_str!(
            "../../../../schemas/examples/design.reference.json"
        ))
        .unwrap();
        let spec = CarSpec::new(&design, &ruleset).unwrap();
        let model = CarModel::new(&spec);
        let limits = Limits::new(&model, 1.0);
        let distance = 600.0;
        // The simulator: full throttle from 20 m/s on a straight, with the throttle capped so
        // the driven wheels stay just inside their grip (the traction control the driver has
        // and the profile assumes).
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
        // The profile: 2 m segments.
        let mut gb = Gearbox {
            gear: spec.gear_for_speed(20.0),
            timer: 0.0,
        };
        let (mut v, mut s, mut tp) = (20.0, 0.0, 0.0);
        while s < distance {
            let next = drive_segment(&limits, &mut gb, v, 2.0, 0.0, 1.0).0;
            tp += 4.0 / (v + next);
            v = next;
            s += 2.0;
        }
        // What remains (about 0.4%) is the load transfer's lag after each shift: the rear load
        // rebuilds over `load_transfer_time_s` when drive returns, which the steady profile
        // does not model (about 0.01 s per shift here).
        assert!(
            (tp - t).abs() < 0.005 * t,
            "profile {tp} s vs simulator {t} s"
        );
    }

    /// The reference design with one `[5.0]` gear, a 6.0 final drive, and `drivetrain`: a car
    /// that spends most of a lap on its rev limiter (re-review finding 1).
    fn limiter_car(drivetrain: &str) -> CarSpec {
        let ruleset: Ruleset =
            serde_json::from_str(include_str!("../../../../rules/formula-a-v1.json")).unwrap();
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
        // Re-review finding 1: the midpoint step predicted a speed above the redline, found no
        // engine force there, and coasted the whole segment. The simulator's limiter only caps
        // drive at what reaches the redline within the step, so the car holds the redline.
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
                // Traction control as the driver has it: the driven wheels just inside grip.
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
                let next = drive_segment(&limits, &mut gb, v, 2.0, 0.0, 1.0).0;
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
        // Re-review finding 1: cutting design 137's torque to 20% made it faster, because the
        // profile coasted wherever its step overshot the redline.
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
}
