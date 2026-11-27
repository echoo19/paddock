//! The racing line: a minimum-curvature path inside the track edges.
//!
//! The line is a lateral offset `e_i` from the centerline at every centerline sample `i`, so
//! the driver can look it up by the simulator's projection (`position.s_m`). The offsets
//! minimize the sum of squared second differences of the line's points (a discrete
//! minimum-curvature line) subject to `|e_i| <= half_width - margin`, where the margin keeps
//! all four wheels of this car on the track. The objective is exactly quadratic in the offsets
//! (`H e = -g` with `H` cyclic pentadiagonal), so the problem is solved exactly: a primal-dual
//! active-set loop fixes the offsets that sit on their bounds, and each pass solves the cyclic
//! system directly (a banded `L D L^T` factorization plus a 2x2 Schur complement for the
//! wrap-around). An iterative smoother stops far from the optimum on this ill-conditioned
//! fourth-order problem, and where it stopped depended on where sample 0 (the start line)
//! sat; the exact optimum does not. The offsets are solved along the normals of the sampled
//! polyline (see [`solve_on_polyline`]) for the same reason.

use crate::math::{atan2, cos, hypot, sin, tan};
use crate::track::TrackModel;

/// The racing line, sampled at the centerline samples.
#[derive(Debug, Clone)]
pub(crate) struct Line {
    /// Centerline sample spacing, m.
    pub ds_c: f64,
    /// Lateral offset from the centerline, positive to the right, m.
    pub offset: Vec<f64>,
    /// Direction of the line, rad.
    pub heading: Vec<f64>,
    /// Signed curvature of the line, 1/m, positive turning right.
    pub curvature: Vec<f64>,
    /// Distance along the line from sample `i` to sample `i + 1`, m.
    pub seg: Vec<f64>,
    /// Largest allowed `|offset|` at each sample, m.
    pub bounds: Vec<f64>,
}

/// What of a car its racing line depends on. Cars with equal geometry drive the same line, so
/// a race can build it once for all of them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LineGeometry {
    /// Half the car's track width, m.
    pub half_track_m: f64,
    /// Distance from the CG to the farther axle, m: how far a wheel swings sideways when the
    /// car points across the track.
    pub axle_reach_m: f64,
    /// Wheelbase, m, and front wheel angle at full lock, rad: the tightest bend the car can
    /// drive is `tan(lock) / wheelbase`.
    pub wheelbase_m: f64,
    pub max_steer_rad: f64,
    /// The car's plain grip (`mu g`, m/s^2) and top speed (m/s): how much lateral acceleration
    /// it will pull in a bend of a given curvature, which sets the tracking allowance.
    pub grip_ms2: f64,
    pub top_speed_ms: f64,
}

impl LineGeometry {
    pub fn of(spec: &crate::CarSpec) -> LineGeometry {
        LineGeometry {
            half_track_m: spec.track_width_m / 2.0,
            axle_reach_m: spec.cg_to_front_m.max(spec.cg_to_rear_m),
            wheelbase_m: spec.wheelbase_m,
            max_steer_rad: spec.max_steer_rad,
            grip_ms2: spec.tire_mu * spec.gravity_ms2,
            top_speed_ms: spec.top_speed_ms(),
        }
    }

    /// The tightest curvature the line may ask of this car, 1/m: [`LOCK_USE`] of full lock,
    /// leaving the rest for slip angles and corrections.
    fn max_curvature(&self) -> f64 {
        tan(LOCK_USE * self.max_steer_rad) / self.wheelbase_m.max(1e-6)
    }

    /// How far from the CG, across the track, the outermost wheel sits when the car points
    /// `angle` (rad) away from the track direction: the simulator's on-track test measures each
    /// wheel's displacement along the track normal at the CG's projection.
    /// [`LineGeometry::wheel_reach`] with the body slipping by [`BODY_SLIP_ALLOWANCE_RAD`]
    /// either way of the line's direction: the worse of the two, the same for a left and a
    /// right bend.
    pub(crate) fn wheel_reach_slipping(&self, angle: f64) -> f64 {
        self.wheel_reach(angle.abs() + BODY_SLIP_ALLOWANCE_RAD)
    }

    fn wheel_reach(&self, angle: f64) -> f64 {
        let a = angle.abs().min(std::f64::consts::FRAC_PI_2);
        self.half_track_m * cos(a) + self.axle_reach_m * sin(a)
    }
}

/// Allowance for tracking error between the line and the car: this much, m, plus
/// [`TRACKING_PER_ACCEL_S2`] times the lateral acceleration there (the error grows with it),
/// judged over [`ALLOWANCE_WINDOW_M`] either side.
const TRACKING_ALLOWANCE_M: f64 = 0.25;
/// The allowance is never below this, m: on a straight or a gentle exit the car still holds
/// a steady error of up to this much. Both this and [`TRACKING_PER_ACCEL_S2`] grew with Paddock GT
/// v1 (from 0.45 m and 0.04 s^2): with its higher centre of gravity and stronger load
/// sensitivity the cars stray further from the line through direction changes and on power
/// out of slow corners (measured over 900 random-design runs, `artifacts/driver/`).
const TRACKING_ALLOWANCE_MIN_M: f64 = 0.55;
const TRACKING_PER_ACCEL_S2: f64 = 0.05;
const ALLOWANCE_WINDOW_M: f64 = 30.0;
/// Allowance for the car pointing off its path (body slip), rad.
const BODY_SLIP_ALLOWANCE_RAD: f64 = 0.06;
/// Passes between the line and the edge bounds its own angles imply.
const CLEARANCE_PASSES: usize = 3;
/// Share of full lock a planned line may need geometrically.
const LOCK_USE: f64 = 0.8;
/// Passes of widening for full lock. Each pushes the line outward (a linear term in the
/// objective, starting at [`LOCK_PUSH_START_M`] and growing by [`LOCK_PUSH_STEP`]) within
/// [`LOCK_PUSH_SPREAD`] samples of every sample that needs too much lock.
const LOCK_PASSES: usize = 12;
const LOCK_PUSH_START_M: f64 = 0.002;
const LOCK_PUSH_STEP: f64 = 2.0;
const LOCK_PUSH_SPREAD: isize = 6;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

impl Line {
    pub fn len(&self) -> usize {
        self.offset.len()
    }

    /// Builds the line on `track` for a car of `geometry`: every wheel stays on the track with
    /// an allowance for tracking error, where the wheels' reach across the track depends on how
    /// far the line (and the car on it) points away from the track direction.
    pub fn build(track: &TrackModel, geometry: &LineGeometry) -> Line {
        let frame = Frame::of(track);
        let n = frame.len();
        let half = track.width_m() / 2.0;
        // Tracking allowance per sample: the car strays further from its line the harder it
        // corners, so the allowance grows with the lateral acceleration it will pull there,
        // estimated from the centerline's curvature (not the line's own, which would feed back)
        // over a window either side, capped by its grip and top speed.
        let allowance: Vec<f64> = {
            let curv: Vec<f64> = (0..n).map(|i| track.sample(i).curvature.abs()).collect();
            let ds = track.ds_m().max(1e-6);
            let reach = (ALLOWANCE_WINDOW_M / ds).ceil() as isize;
            let v_top = geometry.top_speed_ms;
            let a_raw: Vec<f64> = curv
                .iter()
                .map(|k| geometry.grip_ms2.min(v_top * v_top * k))
                .collect();
            // A tent-weighted maximum: the allowance ramps in and out over the window instead
            // of stepping, so the bounds (and a line riding them) have no kinks.
            (0..n as isize)
                .map(|i| {
                    let a_lat = (-reach..=reach)
                        .map(|d| {
                            let w = 1.0 - (d.unsigned_abs() as f64 * ds) / ALLOWANCE_WINDOW_M;
                            get(&a_raw, (i + d).rem_euclid(n as isize) as usize) * w.max(0.0)
                        })
                        .fold(0.0, f64::max);
                    TRACKING_ALLOWANCE_MIN_M
                        .max(TRACKING_ALLOWANCE_M + TRACKING_PER_ACCEL_S2 * a_lat)
                })
                .collect()
        };
        let bound_at = |angle: f64, i: usize| {
            // The body slips either way of the line's direction: the worse of the two, so
            // mirror-image bends get the same margin.
            (half - geometry.wheel_reach_slipping(angle) - get(&allowance, i)).max(0.0)
        };
        let solve_line = |bounds: &[f64], push: &[f64]| {
            Line::from_offsets(
                track,
                &frame,
                solve_on_polyline(&frame, bounds, push),
                bounds.to_vec(),
            )
        };
        let first: Vec<f64> = (0..n).map(|i| bound_at(0.0, i)).collect();
        let mut line = solve_line(&first, &[]);
        let k_lock = geometry.max_curvature();
        // An outward push on the line where it needs more lock than the car has; none until
        // then.
        let mut push: Vec<f64> = Vec::new();
        let mut strength = LOCK_PUSH_START_M;
        for pass in 0..CLEARANCE_PASSES + LOCK_PASSES {
            // A bend tighter than the car can steer cannot be cured by speed. The plain
            // minimum-curvature objective favours the inside of a very tight bend (offset
            // points bunch up there and look straighter than they are), so push that stretch
            // of line outward, harder each pass.
            if pass >= CLEARANCE_PASSES {
                let tight: Vec<usize> = (0..n)
                    .filter(|&i| get(&line.curvature, i).abs() > k_lock)
                    .collect();
                if tight.is_empty() {
                    break;
                }
                if push.is_empty() {
                    push = vec![0.0; n];
                }
                for &i in &tight {
                    // Outward is away from the turn: a negative offset in a right-hand bend.
                    let outward = -get(&line.curvature, i).signum();
                    for k in -LOCK_PUSH_SPREAD..=LOCK_PUSH_SPREAD {
                        let j = (i as isize + k).rem_euclid(n as isize) as usize;
                        if let Some(p) = push.get_mut(j) {
                            *p = outward * strength.max(p.abs());
                        }
                    }
                }
                strength *= LOCK_PUSH_STEP;
            }
            let bounds: Vec<f64> = (0..n)
                .map(|i| {
                    let across =
                        crate::math::wrap_angle(get(&line.heading, i) - track.sample(i).heading);
                    bound_at(across, i)
                })
                .collect();
            line = solve_line(&bounds, &push);
        }
        line
    }

    /// A path at offsets `e` from the centerline of `track` (another lane than the racing
    /// line), with its own headings, curvature, and segment lengths, and the racing line's
    /// `bounds`.
    pub fn with_offsets(track: &TrackModel, e: Vec<f64>, bounds: Vec<f64>) -> Line {
        Line::from_offsets(track, &Frame::of(track), e, bounds)
    }

    /// The minimum-curvature path within `lo[i] <= e <= hi[i]` (each kept inside this line's
    /// own bounds): a lane confined to part of the road. Its offsets from the centerline.
    pub fn band_offsets(&self, track: &TrackModel, lo: &[f64], hi: &[f64]) -> Vec<f64> {
        let n = self.len();
        let (lo, hi): (Vec<f64>, Vec<f64>) = (0..n)
            .map(|i| {
                let b = get(&self.bounds, i);
                let l = get(lo, i).clamp(-b, b);
                (l, get(hi, i).clamp(l, b))
            })
            .unzip();
        solve_band_on_polyline(&Frame::of(track), &lo, &hi)
    }

    /// The line with offsets `e` on `frame`: positions, headings, curvature, segment lengths.
    fn from_offsets(track: &TrackModel, frame: &Frame, e: Vec<f64>, bounds: Vec<f64>) -> Line {
        let n = frame.len();
        let x: Vec<f64> = (0..n)
            .map(|i| get(&frame.cx, i) + get(&e, i) * get(&frame.nx, i))
            .collect();
        let y: Vec<f64> = (0..n)
            .map(|i| get(&frame.cy, i) + get(&e, i) * get(&frame.ny, i))
            .collect();
        let at = |v: &[f64], i: isize| get(v, i.rem_euclid(n as isize) as usize);
        let seg: Vec<f64> = (0..n as isize)
            .map(|i| hypot(at(&x, i + 1) - at(&x, i), at(&y, i + 1) - at(&y, i)).max(1e-6))
            .collect();
        let heading: Vec<f64> = (0..n as isize)
            .map(|i| atan2(at(&y, i + 1) - at(&y, i - 1), at(&x, i + 1) - at(&x, i - 1)))
            .collect();
        // Curvature of the circle through the points two samples either side (about 8 m of
        // chord), then a short moving average.
        let raw: Vec<f64> = (0..n as isize)
            .map(|i| {
                let (ax, ay) = (at(&x, i - 2), at(&y, i - 2));
                let (bx, by) = (at(&x, i), at(&y, i));
                let (qx, qy) = (at(&x, i + 2), at(&y, i + 2));
                menger(ax, ay, bx, by, qx, qy)
            })
            .collect();
        let curvature: Vec<f64> = (0..n as isize)
            .map(|i| (at(&raw, i - 1) + 2.0 * at(&raw, i) + at(&raw, i + 1)) / 4.0)
            .collect();
        Line {
            ds_c: track.ds_m(),
            offset: e,
            heading,
            curvature,
            seg,
            bounds,
        }
    }
}

/// The centerline samples and their right-hand normals.
struct Frame {
    cx: Vec<f64>,
    cy: Vec<f64>,
    nx: Vec<f64>,
    ny: Vec<f64>,
}

impl Frame {
    fn of(track: &TrackModel) -> Frame {
        let n = track.sample_count();
        let mut f = Frame {
            cx: Vec::with_capacity(n),
            cy: Vec::with_capacity(n),
            nx: Vec::with_capacity(n),
            ny: Vec::with_capacity(n),
        };
        for i in 0..n {
            let p = track.sample(i);
            f.cx.push(p.x);
            f.cy.push(p.y);
            f.nx.push(-sin(p.heading));
            f.ny.push(cos(p.heading));
        }
        f
    }

    fn len(&self) -> usize {
        self.cx.len()
    }

    /// The same points with normals from the polyline's own direction (central differences).
    fn polyline_normals(&self) -> Frame {
        let n = self.len();
        let mut nx = Vec::with_capacity(n);
        let mut ny = Vec::with_capacity(n);
        for i in 0..n as isize {
            let (a, b) = (self.wrap(i - 1), self.wrap(i + 1));
            let (tx, ty) = (
                get(&self.cx, b) - get(&self.cx, a),
                get(&self.cy, b) - get(&self.cy, a),
            );
            let l = hypot(tx, ty).max(1e-12);
            // Right-hand normal of the direction (tx, ty), on screen (y down).
            nx.push(-ty / l);
            ny.push(tx / l);
        }
        Frame {
            cx: self.cx.clone(),
            cy: self.cy.clone(),
            nx,
            ny,
        }
    }

    fn wrap(&self, i: isize) -> usize {
        i.rem_euclid(self.len().max(1) as isize) as usize
    }

    /// Dot product of the normals at samples `i` and `j` (wrapped).
    fn dot(&self, i: isize, j: isize) -> f64 {
        let (i, j) = (self.wrap(i), self.wrap(j));
        get(&self.nx, i) * get(&self.nx, j) + get(&self.ny, i) * get(&self.ny, j)
    }
}

/// The quadratic `J(e) = sum_k |p_(k-1) - 2 p_k + p_(k+1)|^2` with `p_i = c_i + e_i n_i`:
/// `J = e^T H e / 2 + g^T e + const` up to a factor of two, `H` cyclic pentadiagonal.
struct Quadratic {
    /// `H[i][i]`, `H[i][i+1]`, `H[i][i+2]` (indices wrapped).
    d: Vec<f64>,
    o1: Vec<f64>,
    o2: Vec<f64>,
    g: Vec<f64>,
}

/// A tiny ridge on the diagonal so `H` stays safely positive definite on long straights.
const RIDGE: f64 = 1e-9;

impl Quadratic {
    /// The quadratic, plus a linear term `-push . e` (a push toward positive `push`).
    fn of(frame: &Frame, push: &[f64]) -> Quadratic {
        let n = frame.len();
        let c = |i: isize| {
            let i = frame.wrap(i);
            (get(&frame.cx, i), get(&frame.cy, i))
        };
        let d0 = |k: isize| {
            let (a, b, q) = (c(k - 1), c(k), c(k + 1));
            (a.0 - 2.0 * b.0 + q.0, a.1 - 2.0 * b.1 + q.1)
        };
        let mut out = Quadratic {
            d: vec![6.0 + RIDGE; n],
            o1: Vec::with_capacity(n),
            o2: Vec::with_capacity(n),
            g: Vec::with_capacity(n),
        };
        for i in 0..n as isize {
            out.o1.push(-4.0 * frame.dot(i, i + 1));
            out.o2.push(frame.dot(i, i + 2));
            let (a, b, q) = (d0(i - 1), d0(i), d0(i + 1));
            let w = frame.wrap(i);
            let (ux, uy) = (get(&frame.nx, w), get(&frame.ny, w));
            out.g
                .push((a.0 - 2.0 * b.0 + q.0) * ux + (a.1 - 2.0 * b.1 + q.1) * uy - get(push, w));
        }
        out
    }

    fn len(&self) -> usize {
        self.d.len()
    }

    /// `H[i][j]` for `|i - j| <= 2` around the loop, else 0.
    fn entry(&self, i: usize, j: usize) -> f64 {
        let n = self.len();
        if i == j {
            return get(&self.d, i);
        }
        let fwd = (j + n - i) % n;
        let back = (i + n - j) % n;
        match (fwd, back) {
            (1, _) => get(&self.o1, i),
            (_, 1) => get(&self.o1, j),
            (2, _) => get(&self.o2, i),
            (_, 2) => get(&self.o2, j),
            _ => 0.0,
        }
    }

    /// `(H e)_i`.
    fn times(&self, e: &[f64], i: usize) -> f64 {
        let n = self.len();
        (0..5)
            .map(|k| {
                let j = (i + n + k - 2) % n;
                self.entry(i, j) * get(e, j)
            })
            .sum()
    }
}

/// Minimum-curvature offsets within `|e_i| <= bounds_i`: the exact optimum of the quadratic,
/// by a primal-dual active-set loop over direct solves.
fn solve(frame: &Frame, bounds: &[f64], push: &[f64]) -> Vec<f64> {
    let n = frame.len();
    if n < 6 {
        return vec![0.0; n];
    }
    let q = Quadratic::of(frame, push);
    // fixed[i]: 0 free, +1 at its upper bound, -1 at its lower bound.
    let mut fixed = vec![0i8; n];
    let mut e = solve_fixed(&q, bounds, &fixed);
    for _ in 0..ACTIVE_SET_PASSES {
        let next: Vec<i8> = (0..n)
            .map(|i| {
                let b = get(bounds, i);
                let ei = get(&e, i);
                // Gradient of J at e; a variable held at a bound stays there while the
                // objective still pushes it outward.
                let grad = q.times(&e, i) + get(&q.g, i);
                match fixed.get(i).copied().unwrap_or(0) {
                    1 if grad <= 0.0 => 1,
                    -1 if grad >= 0.0 => -1,
                    _ if ei > b => 1,
                    _ if ei < -b => -1,
                    _ => 0,
                }
            })
            .collect();
        if next == fixed {
            break;
        }
        fixed = next;
        e = solve_fixed(&q, bounds, &fixed);
    }
    // Numerical safety: never outside the bounds.
    for (o, b) in e.iter_mut().zip(bounds) {
        *o = o.clamp(-b, *b);
    }
    e
}

/// Solves for the line with the normals of the sampled centerline polyline itself (central
/// differences), then measures the offsets back along the spline normals the simulator uses.
/// The spline's analytic heading and the polyline through its 2 m samples disagree slightly
/// where the spline's curvature jumps (where its cubic pieces meet), and how the samples fall
/// on those jumps depends on where sample 0, the start line, sits; offsetting along the
/// analytic normals carried that phase-dependent noise into the line.
fn solve_on_polyline(frame: &Frame, bounds: &[f64], push: &[f64]) -> Vec<f64> {
    let n = frame.len();
    let poly = frame.polyline_normals();
    let e = solve(&poly, bounds, push);
    (0..n)
        .map(|i| {
            let px = get(&poly.cx, i) + get(&e, i) * get(&poly.nx, i);
            let py = get(&poly.cy, i) + get(&e, i) * get(&poly.ny, i);
            let o = (px - get(&frame.cx, i)) * get(&frame.nx, i)
                + (py - get(&frame.cy, i)) * get(&frame.ny, i);
            o.clamp(-get(bounds, i), get(bounds, i))
        })
        .collect()
}

/// Minimum-curvature offsets within `lo_i <= e_i <= hi_i` (another lane than the racing line,
/// confined to part of the road), on the polyline normals and measured back along the spline
/// normals as [`solve_on_polyline`] does.
fn solve_band_on_polyline(frame: &Frame, lo: &[f64], hi: &[f64]) -> Vec<f64> {
    let n = frame.len();
    if n < 6 {
        return vec![0.0; n];
    }
    let poly = frame.polyline_normals();
    let q = Quadratic::of(&poly, &[]);
    let at = |i: usize, f: i8| if f > 0 { get(hi, i) } else { get(lo, i) };
    let solve_held = |fixed: &[i8]| {
        let held = |i: usize| match fixed.get(i).copied().unwrap_or(0) {
            0 => None,
            f => Some(at(i, f)),
        };
        let m = |i: usize, j: usize| -> f64 {
            match (held(i), held(j)) {
                (Some(_), _) | (_, Some(_)) => f64::from(u8::from(i == j)),
                _ => q.entry(i, j),
            }
        };
        let rhs: Vec<f64> = (0..n)
            .map(|i| match held(i) {
                Some(v) => v,
                None => {
                    let mut r = -get(&q.g, i);
                    for k in 0..5 {
                        let j = (i + n + k - 2) % n;
                        if j != i
                            && let Some(v) = held(j)
                        {
                            r -= q.entry(i, j) * v;
                        }
                    }
                    r
                }
            })
            .collect();
        solve_cyclic(n, &m, &rhs)
    };
    let mut fixed = vec![0i8; n];
    let mut e = solve_held(&fixed);
    for _ in 0..ACTIVE_SET_PASSES {
        let next: Vec<i8> = (0..n)
            .map(|i| {
                let ei = get(&e, i);
                let grad = q.times(&e, i) + get(&q.g, i);
                match fixed.get(i).copied().unwrap_or(0) {
                    1 if grad <= 0.0 => 1,
                    -1 if grad >= 0.0 => -1,
                    _ if ei > get(hi, i) => 1,
                    _ if ei < get(lo, i) => -1,
                    _ => 0,
                }
            })
            .collect();
        if next == fixed {
            break;
        }
        fixed = next;
        e = solve_held(&fixed);
    }
    (0..n)
        .map(|i| {
            let ei = get(&e, i).clamp(get(lo, i), get(hi, i));
            let px = get(&poly.cx, i) + ei * get(&poly.nx, i);
            let py = get(&poly.cy, i) + ei * get(&poly.ny, i);
            let o = (px - get(&frame.cx, i)) * get(&frame.nx, i)
                + (py - get(&frame.cy, i)) * get(&frame.ny, i);
            o.clamp(get(lo, i), get(hi, i))
        })
        .collect()
}

/// Passes of the active-set loop, at most (it settles in a handful on real tracks).
const ACTIVE_SET_PASSES: usize = 100;

/// Solves `H e = -g` with the variables in `fixed` held at their bounds.
fn solve_fixed(q: &Quadratic, bounds: &[f64], fixed: &[i8]) -> Vec<f64> {
    let n = q.len();
    let held = |i: usize| -> Option<f64> {
        match fixed.get(i).copied().unwrap_or(0) {
            1 => Some(get(bounds, i)),
            -1 => Some(-get(bounds, i)),
            _ => None,
        }
    };
    // The system with held variables replaced by identity rows (and their columns moved to
    // the right-hand side), which keeps it symmetric and cyclic pentadiagonal.
    let m = |i: usize, j: usize| -> f64 {
        match (held(i), held(j)) {
            (Some(_), _) | (_, Some(_)) => {
                if i == j {
                    1.0
                } else {
                    0.0
                }
            }
            _ => q.entry(i, j),
        }
    };
    let rhs: Vec<f64> = (0..n)
        .map(|i| match held(i) {
            Some(v) => v,
            None => {
                let mut r = -get(&q.g, i);
                for k in 0..5 {
                    let j = (i + n + k - 2) % n;
                    if j != i
                        && let Some(v) = held(j)
                    {
                        r -= q.entry(i, j) * v;
                    }
                }
                r
            }
        })
        .collect();
    solve_cyclic(n, &m, &rhs)
}

/// Solves a symmetric positive definite cyclic pentadiagonal system `M x = r` given by its
/// entries `m(i, j)`: the leading `(n-2)` block is banded (factored as `L D L^T`), and the last
/// two unknowns, which the wrap-around couples to the first two, come from a 2x2 Schur
/// complement.
fn solve_cyclic(n: usize, m: &dyn Fn(usize, usize) -> f64, r: &[f64]) -> Vec<f64> {
    let k = n - 2;
    let (p, q) = (n - 2, n - 1);
    // Banded factorization of the leading block: D (diagonal), L1 and L2 (first and second
    // subdiagonals of the unit lower factor).
    let mut dd: Vec<f64> = Vec::with_capacity(k);
    let mut l1: Vec<f64> = Vec::with_capacity(k);
    let mut l2: Vec<f64> = Vec::with_capacity(k);
    let back =
        |v: &[f64], i: usize, by: usize| -> f64 { i.checked_sub(by).map_or(0.0, |j| get(v, j)) };
    for i in 0..k {
        let di = m(i, i)
            - back(&l1, i, 1) * back(&l1, i, 1) * back(&dd, i, 1)
            - back(&l2, i, 2) * back(&l2, i, 2) * back(&dd, i, 2);
        let di = if di.abs() > 1e-300 { di } else { 1e-300 };
        dd.push(di);
        l1.push(if i + 1 < k {
            (m(i + 1, i) - back(&l2, i, 1) * back(&l1, i, 1) * back(&dd, i, 1)) / di
        } else {
            0.0
        });
        l2.push(if i + 2 < k { m(i + 2, i) / di } else { 0.0 });
    }
    let band_solve = |rhs: &[f64]| -> Vec<f64> {
        let mut y: Vec<f64> = Vec::with_capacity(k);
        for i in 0..k {
            let v =
                get(rhs, i) - back(&l1, i, 1) * back(&y, i, 1) - back(&l2, i, 2) * back(&y, i, 2);
            y.push(v);
        }
        let mut x = vec![0.0; k];
        for i in (0..k).rev() {
            let v = get(&y, i) / get(&dd, i)
                - get(&l1, i) * get(&x, i + 1)
                - get(&l2, i) * get(&x, i + 2);
            if let Some(slot) = x.get_mut(i) {
                *slot = v;
            }
        }
        x
    };
    // Coupling columns of the last two unknowns into the leading block.
    let col = |c: usize| -> Vec<f64> { (0..k).map(|i| m(i, c)).collect() };
    let (bp, bq) = (col(p), col(q));
    let ry: Vec<f64> = (0..k).map(|i| get(r, i)).collect();
    let (ay, ap, aq) = (band_solve(&ry), band_solve(&bp), band_solve(&bq));
    let dotk = |a: &[f64], b: &[f64]| -> f64 { a.iter().zip(b).map(|(x, y)| x * y).sum() };
    // Schur complement S = C - B^T A^-1 B, right-hand side t = r_z - B^T A^-1 r_y.
    let s11 = m(p, p) - dotk(&bp, &ap);
    let s12 = m(p, q) - dotk(&bp, &aq);
    let s21 = m(q, p) - dotk(&bq, &ap);
    let s22 = m(q, q) - dotk(&bq, &aq);
    let t1 = get(r, p) - dotk(&bp, &ay);
    let t2 = get(r, q) - dotk(&bq, &ay);
    let det = s11 * s22 - s12 * s21;
    let (zp, zq) = if det.abs() > 1e-300 {
        ((t1 * s22 - s12 * t2) / det, (s11 * t2 - s21 * t1) / det)
    } else {
        (0.0, 0.0)
    };
    let mut x: Vec<f64> = (0..k)
        .map(|i| get(&ay, i) - get(&ap, i) * zp - get(&aq, i) * zq)
        .collect();
    x.push(zp);
    x.push(zq);
    x
}

/// Signed curvature of the circle through three points, positive turning right on screen
/// (x right, y down), matching the centerline's convention.
fn menger(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    let (ux, uy) = (bx - ax, by - ay);
    let (vx, vy) = (cx - bx, cy - by);
    let cross = ux * vy - uy * vx;
    let la = hypot(ux, uy);
    let lb = hypot(vx, vy);
    let lc = hypot(cx - ax, cy - ay);
    let denom = la * lb * lc;
    if denom > 0.0 {
        2.0 * cross / denom
    } else {
        0.0
    }
}
