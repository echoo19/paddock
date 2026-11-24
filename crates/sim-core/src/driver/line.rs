//! The racing line: a minimum-curvature path inside the track edges.
//!
//! The line is a lateral offset `e_i` from the centerline at every centerline sample `i`, so
//! the driver can look it up by the simulator's projection (`position.s_m`). The offsets
//! minimize the sum of squared second differences of the line's points (a discrete
//! minimum-curvature line) subject to `|e_i| <= half_width - margin`, where the margin keeps
//! all four wheels of this car on the track. The problem is a convex quadratic program; it is
//! solved by projected Gauss-Seidel on a hierarchy of coarser sample spacings (every 2^k-th
//! sample, coarse to fine, interpolating between levels), which converges quickly at every
//! wavelength.

use crate::math::{atan2, cos, hypot, sin};
use crate::track::TrackModel;

/// Sweeps per level of the hierarchy, at most.
const MAX_SWEEPS: usize = 400;
/// A level is done when no offset moved more than this in a sweep, m.
const SWEEP_TOLERANCE_M: f64 = 1e-4;
/// The coarsest level keeps at least this many points.
const COARSEST_POINTS: usize = 12;

/// The racing line, sampled at the centerline samples.
#[derive(Debug, Clone)]
pub(crate) struct Line {
    /// Centerline sample spacing, m.
    pub ds_c: f64,
    /// Lateral offset from the centerline, positive to the right, m.
    pub offset: Vec<f64>,
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    /// Direction of the line, rad.
    pub heading: Vec<f64>,
    /// Signed curvature of the line, 1/m, positive turning right.
    pub curvature: Vec<f64>,
    /// Distance along the line from sample `i` to sample `i + 1`, m.
    pub seg: Vec<f64>,
    /// Largest allowed `|offset|`, m.
    pub bound: f64,
}

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

impl Line {
    pub fn len(&self) -> usize {
        self.offset.len()
    }

    /// Builds the line on `track` keeping the line at least `margin` from either edge.
    pub fn build(track: &TrackModel, margin: f64) -> Line {
        let n = track.sample_count();
        let bound = (track.width_m() / 2.0 - margin).max(0.0);
        let mut cx = Vec::with_capacity(n);
        let mut cy = Vec::with_capacity(n);
        let mut nx = Vec::with_capacity(n);
        let mut ny = Vec::with_capacity(n);
        for i in 0..n {
            let p = track.sample(i);
            cx.push(p.x);
            cy.push(p.y);
            nx.push(-sin(p.heading));
            ny.push(cos(p.heading));
        }
        let mut e = vec![0.0; n];

        // Levels: step 2^k down to 1.
        let mut step = 1usize;
        while n / (step * 2) >= COARSEST_POINTS {
            step *= 2;
        }
        loop {
            let idx: Vec<usize> = (0..n).step_by(step).collect();
            relax(&idx, &cx, &cy, &nx, &ny, &mut e, bound);
            if step > 1 {
                interpolate(&idx, n, &mut e);
            }
            if step == 1 {
                break;
            }
            step /= 2;
        }

        let x: Vec<f64> = (0..n)
            .map(|i| get(&cx, i) + get(&e, i) * get(&nx, i))
            .collect();
        let y: Vec<f64> = (0..n)
            .map(|i| get(&cy, i) + get(&e, i) * get(&ny, i))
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
            x,
            y,
            heading,
            curvature,
            seg,
            bound,
        }
    }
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

/// Projected Gauss-Seidel on the points `idx` (a sub-sampling of the line, closed): minimizes
/// the sum of squared second differences of the points over their offsets in `[-bound, bound]`.
fn relax(idx: &[usize], cx: &[f64], cy: &[f64], nx: &[f64], ny: &[f64], e: &mut [f64], bound: f64) {
    let m = idx.len();
    if m < 5 {
        return;
    }
    let sample = |k: isize| {
        idx.get(k.rem_euclid(m as isize) as usize)
            .copied()
            .unwrap_or(0)
    };
    for _ in 0..MAX_SWEEPS {
        let mut moved: f64 = 0.0;
        for k in 0..m as isize {
            let point = |j: isize, e: &[f64]| {
                let i = sample(j);
                let o = get(e, i);
                (get(cx, i) + o * get(nx, i), get(cy, i) + o * get(ny, i))
            };
            let p = [
                point(k - 2, e),
                point(k - 1, e),
                point(k, e),
                point(k + 1, e),
                point(k + 2, e),
            ];
            let second = |a: (f64, f64), b: (f64, f64), c: (f64, f64)| {
                (a.0 - 2.0 * b.0 + c.0, a.1 - 2.0 * b.1 + c.1)
            };
            let [p0, p1, p2, p3, p4] = p;
            let d_prev = second(p0, p1, p2);
            let d_here = second(p1, p2, p3);
            let d_next = second(p2, p3, p4);
            let i = sample(k);
            let (ux, uy) = (get(nx, i), get(ny, i));
            let dot = |d: (f64, f64)| d.0 * ux + d.1 * uy;
            let grad = dot(d_prev) - 2.0 * dot(d_here) + dot(d_next);
            let old = get(e, i);
            let new = (old - grad / 6.0).clamp(-bound, bound);
            if let Some(slot) = e.get_mut(i) {
                *slot = new;
            }
            moved = moved.max((new - old).abs());
        }
        if moved < SWEEP_TOLERANCE_M {
            break;
        }
    }
}

/// Fills the samples between the points of `idx` by linear interpolation of the offsets.
fn interpolate(idx: &[usize], n: usize, e: &mut [f64]) {
    let m = idx.len();
    for k in 0..m {
        let i0 = idx.get(k).copied().unwrap_or(0);
        let i1 = if k + 1 < m {
            idx.get(k + 1).copied().unwrap_or(0)
        } else {
            n
        };
        let e0 = get(e, i0);
        let e1 = get(e, i1 % n);
        let span = (i1 - i0) as f64;
        for i in i0 + 1..i1 {
            let u = (i - i0) as f64 / span;
            if let Some(slot) = e.get_mut(i) {
                *slot = e0 + (e1 - e0) * u;
            }
        }
    }
}
