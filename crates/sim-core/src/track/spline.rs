//! Closed centripetal Catmull-Rom spline through the control points, resampled by arc length.

use crate::Point;
use crate::math::{atan2, hypot};

/// One cubic segment `p(t) = ((a t + b) t + c) t + d` for `t` in `[0, 1]`, with a table of
/// cumulative arc length at `steps` even sub-steps of `t`.
pub(crate) struct Segment {
    a: [f64; 2],
    b: [f64; 2],
    c: [f64; 2],
    d: [f64; 2],
    /// `table[k]` is the arc length from `t = 0` to `t = k / steps`.
    table: Vec<f64>,
}

/// A point on the spline with its first two derivatives' geometric meaning.
#[derive(Debug, Clone, Copy)]
pub(crate) struct SplineSample {
    pub x: f64,
    pub y: f64,
    pub heading: f64,
    pub curvature: f64,
}

// 3-point Gauss-Legendre nodes and weights on [0, 1].
const GL_T: [f64; 3] = [
    0.5 - 0.387_298_334_620_741_7, // sqrt(15) / 10
    0.5,
    0.5 + 0.387_298_334_620_741_7,
];
const GL_W: [f64; 3] = [5.0 / 18.0, 8.0 / 18.0, 5.0 / 18.0];

impl Segment {
    /// The segment from `p1` to `p2` with neighbours `p0` and `p3` (centripetal, alpha 1/2).
    fn new(p0: Point, p1: Point, p2: Point, p3: Point) -> Segment {
        let dist = |p: Point, q: Point| hypot(q[0] - p[0], q[1] - p[1]).sqrt();
        let t01 = dist(p0, p1);
        let t12 = dist(p1, p2);
        let t23 = dist(p2, p3);
        // Barry-Goldman tangents for one coordinate, then the cubic's coefficients.
        let coeffs = |q0: f64, q1: f64, q2: f64, q3: f64| {
            let m1 = q2 - q1 + t12 * ((q1 - q0) / t01 - (q2 - q0) / (t01 + t12));
            let m2 = q2 - q1 + t12 * ((q3 - q2) / t23 - (q3 - q1) / (t12 + t23));
            (
                2.0 * (q1 - q2) + m1 + m2,
                -3.0 * (q1 - q2) - 2.0 * m1 - m2,
                m1,
                q1,
            )
        };
        let (ax, bx, cx, dx) = coeffs(p0[0], p1[0], p2[0], p3[0]);
        let (ay, by, cy, dy) = coeffs(p0[1], p1[1], p2[1], p3[1]);
        let (a, b, c, d) = ([ax, ay], [bx, by], [cx, cy], [dx, dy]);
        let chord = hypot(p2[0] - p1[0], p2[1] - p1[1]);
        // At least 64 sub-steps, and no sub-step longer than about half a meter.
        let steps = (chord / 0.5).ceil().clamp(64.0, 1e6) as usize;
        let mut seg = Segment {
            a,
            b,
            c,
            d,
            table: Vec::with_capacity(steps + 1),
        };
        let mut total = 0.0;
        seg.table.push(0.0);
        let h = 1.0 / steps as f64;
        for k in 0..steps {
            let t0 = k as f64 * h;
            let mut len = 0.0;
            for (gt, gw) in GL_T.iter().zip(GL_W) {
                len += gw * seg.speed(t0 + gt * h);
            }
            total += len * h;
            seg.table.push(total);
        }
        seg
    }

    fn derivative(&self, t: f64) -> [f64; 2] {
        let f = |k: usize| {
            let (a, b, c) = (
                self.a.get(k).copied().unwrap_or(0.0),
                self.b.get(k).copied().unwrap_or(0.0),
                self.c.get(k).copied().unwrap_or(0.0),
            );
            (3.0 * a * t + 2.0 * b) * t + c
        };
        [f(0), f(1)]
    }

    fn speed(&self, t: f64) -> f64 {
        let [dx, dy] = self.derivative(t);
        hypot(dx, dy)
    }

    /// An upper bound on the largest `|curvature|` anywhere on the segment, within a relative
    /// 1e-6 of the true maximum, and the arc length where the maximum was found.
    ///
    /// Branch and bound over the parameter: on an interval, the curvature numerator
    /// `N(t) = p'(t) x p''(t)` is a quadratic (bounded exactly by its ends and vertex) and the
    /// speed `|p'(t)|` is at least `|p'(mid)| - max|p''| * width / 2` (`p''` is linear, so its
    /// maximum is at an end). Their ratio bounds `|curvature|` on the whole interval, so no
    /// tighter spot can hide between samples.
    pub(crate) fn max_curvature(&self) -> (f64, f64) {
        let curvature = |t: f64| self.sample(t).curvature.abs();
        let mut best = (0.0_f64, 0.0_f64); // (curvature, t)
        let mut stack: Vec<(f64, f64)> = (0..64)
            .map(|k| (f64::from(k) / 64.0, f64::from(k + 1) / 64.0))
            .collect();
        for &t in &[0.0, 1.0] {
            let k = curvature(t);
            if k > best.0 {
                best = (k, t);
            }
        }
        let mut unresolved: f64 = 0.0;
        let mut budget = 200_000usize;
        while let Some((t0, t1)) = stack.pop() {
            let mid = 0.5 * (t0 + t1);
            let k = curvature(mid);
            if k > best.0 {
                best = (k, mid);
            }
            let bound = self.curvature_bound(t0, t1);
            if bound <= best.0 * (1.0 + 1e-6) {
                continue;
            }
            if budget == 0 || t1 - t0 < 1e-12 {
                unresolved = unresolved.max(bound);
                continue;
            }
            budget -= 1;
            stack.push((t0, mid));
            stack.push((mid, t1));
        }
        let steps = self.table.len().saturating_sub(1).max(1);
        let index = (best.1 * steps as f64).floor() as usize;
        let arc = self.table.get(index.min(steps)).copied().unwrap_or(0.0);
        (best.0.max(unresolved), arc)
    }

    /// An upper bound on `|curvature|` over `[t0, t1]` (infinite if the speed bound reaches 0).
    fn curvature_bound(&self, t0: f64, t1: f64) -> f64 {
        let cross = |u: [f64; 2], w: [f64; 2]| u[0] * w[1] - u[1] * w[0];
        let get = |v: &[f64; 2]| [v[0], v[1]];
        let (a, b, c) = (get(&self.a), get(&self.b), get(&self.c));
        // N(t) = -6 (a x b) t^2 + 6 (c x a) t + 2 (c x b)
        let (q2, q1, q0) = (-6.0 * cross(a, b), 6.0 * cross(c, a), 2.0 * cross(c, b));
        let n_at = |t: f64| ((q2 * t + q1) * t + q0).abs();
        let mut max_n = n_at(t0).max(n_at(t1));
        if q2 != 0.0 {
            let vertex = -q1 / (2.0 * q2);
            if vertex > t0 && vertex < t1 {
                max_n = max_n.max(n_at(vertex));
            }
        }
        let second = |t: f64| {
            let [dx, dy] = [6.0 * a[0] * t + 2.0 * b[0], 6.0 * a[1] * t + 2.0 * b[1]];
            hypot(dx, dy)
        };
        let max_second = second(t0).max(second(t1));
        let mid = 0.5 * (t0 + t1);
        let speed = self.speed(mid) - max_second * (t1 - t0) / 2.0;
        if speed <= 0.0 {
            return f64::INFINITY;
        }
        max_n / (speed * speed * speed)
    }

    pub(crate) fn length(&self) -> f64 {
        self.table.last().copied().unwrap_or(0.0)
    }

    /// The parameter `t` at arc length `local` from the segment start.
    fn param_at(&self, local: f64) -> f64 {
        let steps = self.table.len().saturating_sub(1).max(1);
        // Binary search for the last table entry <= local.
        let (mut lo, mut hi) = (0usize, steps);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if self.table.get(mid).copied().unwrap_or(f64::INFINITY) <= local {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let l0 = self.table.get(lo).copied().unwrap_or(0.0);
        let l1 = self.table.get(hi).copied().unwrap_or(l0);
        let frac = if l1 > l0 {
            ((local - l0) / (l1 - l0)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (lo as f64 + frac) / steps as f64
    }

    fn sample(&self, t: f64) -> SplineSample {
        let pos = |k: usize| {
            let (a, b, c, d) = (
                self.a.get(k).copied().unwrap_or(0.0),
                self.b.get(k).copied().unwrap_or(0.0),
                self.c.get(k).copied().unwrap_or(0.0),
                self.d.get(k).copied().unwrap_or(0.0),
            );
            ((a * t + b) * t + c) * t + d
        };
        let second = |k: usize| {
            let (a, b) = (
                self.a.get(k).copied().unwrap_or(0.0),
                self.b.get(k).copied().unwrap_or(0.0),
            );
            6.0 * a * t + 2.0 * b
        };
        let [dx, dy] = self.derivative(t);
        let (ddx, ddy) = (second(0), second(1));
        let sp = hypot(dx, dy);
        // With y down, a positive cross product turns clockwise on screen (a right turn).
        let curvature = if sp > 1e-9 {
            (dx * ddy - dy * ddx) / (sp * sp * sp)
        } else {
            0.0
        };
        SplineSample {
            x: pos(0),
            y: pos(1),
            heading: atan2(dy, dx),
            curvature,
        }
    }
}

/// The closed spline through `points` (at least 2 distinct consecutive points).
pub(crate) fn build_segments(points: &[Point]) -> Vec<Segment> {
    let n = points.len();
    let at = |i: usize| points.get(i % n).copied().unwrap_or([0.0, 0.0]);
    (0..n)
        .map(|i| Segment::new(at(i + n - 1), at(i), at(i + 1), at(i + 2)))
        .collect()
}

/// `n` samples spaced `length / n` apart along the closed spline, starting at the first point.
pub(crate) fn resample(segments: &[Segment], n: usize, total: f64) -> Vec<SplineSample> {
    let ds = total / n as f64;
    let mut out = Vec::new();
    if out.try_reserve_exact(n).is_err() {
        return out;
    }
    let mut index = 0usize;
    let mut start = 0.0;
    for i in 0..n {
        let target = i as f64 * ds;
        while index + 1 < segments.len()
            && target > start + segments.get(index).map_or(0.0, Segment::length)
        {
            start += segments.get(index).map_or(0.0, Segment::length);
            index += 1;
        }
        if let Some(seg) = segments.get(index) {
            out.push(seg.sample(seg.param_at(target - start)));
        }
    }
    out
}
