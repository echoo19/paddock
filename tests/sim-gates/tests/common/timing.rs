//! Test tracks, a pure-pursuit path follower, and bounds from the checkpoint-gate rule
//! (PHYSICS.md section 10). The follower never uses the standard driver.

use std::f64::consts::PI;

use serde_json::json;
use sim_core::{CarSpec, CarState, Controls, Track, TrackModel};

pub const STEP_HZ: f64 = 240.0;
// Gate rule constants, PHYSICS.md section 10.
pub const GATE_SPACING_M: f64 = 10.0;
/// Reach past the inside edge of a bend.
pub const INSIDE_REACH_M: f64 = 2.0;
/// Reach into the outside run-off (both sides on a straight).
pub const RUN_OFF_M: f64 = 10.0;
pub const STRAIGHT_KAPPA: f64 = 2e-3;

pub fn straight(a: (f64, f64), b: (f64, f64), step: f64) -> Vec<[f64; 2]> {
    let len = (b.0 - a.0).hypot(b.1 - a.1);
    let n = (len / step).ceil().max(1.0) as usize;
    (0..n)
        .map(|i| {
            let u = i as f64 / n as f64;
            [a.0 + (b.0 - a.0) * u, a.1 + (b.1 - a.1) * u]
        })
        .collect()
}

/// Screen angles, clockwise from +x, 15 degree steps, `to` exclusive.
pub fn arc(c: (f64, f64), r: f64, from: f64, to: f64) -> Vec<[f64; 2]> {
    let n = ((to - from).abs() / 15.0).round() as usize;
    (0..n)
        .map(|i| {
            let a = (from + (to - from) * i as f64 / n as f64).to_radians();
            [c.0 + r * a.cos(), c.1 + r * a.sin()]
        })
        .collect()
}

pub fn track(id: &str, points: Vec<[f64; 2]>) -> Track {
    serde_json::from_value(json!({
        "id": id,
        "name": id,
        "kind": "mixed",
        "width_m": 12,
        "control_points": points,
    }))
    .expect("track parses")
}

/// Track A: rounded rectangle, clockwise, start at (0, 0) along +x, corners of radius 40.
/// The infield is 476 m by 226 m of grass.
pub fn rounded_rectangle() -> Track {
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

/// Track B: paperclip, two 600 m legs 40 m apart, hairpins of radius 20, 28 m of grass
/// between the legs.
pub fn paperclip() -> Track {
    let mut p = Vec::new();
    p.extend(straight((0.0, 0.0), (400.0, 0.0), 50.0));
    p.extend(arc((400.0, 20.0), 20.0, -90.0, 90.0));
    p.extend(straight((400.0, 40.0), (-200.0, 40.0), 50.0));
    p.extend(arc((-200.0, 20.0), 20.0, 90.0, 270.0));
    p.extend(straight((-200.0, 0.0), (0.0, 0.0), 50.0));
    track("qa-paperclip", p)
}

#[derive(Default, Clone)]
pub struct Path {
    pub pts: Vec<(f64, f64)>,
    pub cum: Vec<f64>,
}

impl Path {
    pub fn push(&mut self, p: (f64, f64)) {
        let d = match self.pts.last() {
            Some(q) => (p.0 - q.0).hypot(p.1 - q.1),
            None => 0.0,
        };
        if self.pts.is_empty() || d > 1e-9 {
            self.cum.push(self.cum.last().copied().unwrap_or(0.0) + d);
            self.pts.push(p);
        }
    }

    /// Centerline from `s_from` to `s_to` in either direction, offset right (negative left).
    pub fn centerline(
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

    pub fn arc(&mut self, c: (f64, f64), r: f64, from: f64, to: f64) {
        let n = ((to - from).to_radians().abs() * r / 0.5).ceil() as usize;
        for i in 0..=n {
            let a = (from + (to - from) * i as f64 / n as f64).to_radians();
            self.push((c.0 + r * a.cos(), c.1 + r * a.sin()));
        }
    }
}

pub fn bump(s: f64, lo: f64, hi: f64) -> f64 {
    if s <= lo || s >= hi {
        0.0
    } else {
        (PI * (s - lo) / (hi - lo)).sin().powi(2)
    }
}

/// Ramps 0 -> 1 over [a, b], holds to c, back to 0 by d.
pub fn plateau(s: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    ramp(s, a, b) * (1.0 - ramp(s, c, d))
}

pub fn ramp(s: f64, lo: f64, hi: f64) -> f64 {
    let u = ((s - lo) / (hi - lo)).clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

pub struct Pursuit<'a> {
    pub path: &'a Path,
    pub idx: usize,
    pub integ: f64,
    /// Lookahead `look0 + look_per_ms * speed`, m. Pure pursuit cuts a bend of radius R by
    /// about lookahead^2 / (2 R).
    pub look0: f64,
    pub look_per_ms: f64,
}

impl<'a> Pursuit<'a> {
    pub fn new(path: &'a Path) -> Self {
        Pursuit {
            path,
            idx: 0,
            integ: 0.0,
            look0: 5.0,
            look_per_ms: 0.4,
        }
    }

    pub fn with_lookahead(mut self, look0: f64, look_per_ms: f64) -> Self {
        self.look0 = look0;
        self.look_per_ms = look_per_ms;
        self
    }

    pub fn control(&mut self, car: &CarState, spec: &CarSpec, v_target: f64) -> Controls {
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
        let look = self.look0 + self.look_per_ms * v;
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

type P = (f64, f64);

fn point_segment(p: P, a: P, b: P) -> f64 {
    let (vx, vy) = (b.0 - a.0, b.1 - a.1);
    let len2 = vx * vx + vy * vy;
    let t = if len2 > 0.0 {
        (((p.0 - a.0) * vx + (p.1 - a.1) * vy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (p.0 - a.0 - t * vx).hypot(p.1 - a.1 - t * vy)
}

fn cross(o: P, a: P, b: P) -> f64 {
    (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0)
}

pub fn segment_distance(a0: P, a1: P, b0: P, b1: P) -> f64 {
    let d1 = cross(a0, a1, b0);
    let d2 = cross(a0, a1, b1);
    let d3 = cross(b0, b1, a0);
    let d4 = cross(b0, b1, a1);
    if d1 * d2 < 0.0 && d3 * d4 < 0.0 {
        return 0.0;
    }
    point_segment(a0, b0, b1)
        .min(point_segment(a1, b0, b1))
        .min(point_segment(b0, a0, a1))
        .min(point_segment(b1, a0, a1))
}

/// (left end, right end).
pub fn gate_segment(model: &TrackModel, i: usize) -> (P, P) {
    let g = &model.gates()[i];
    ((g.left[0], g.left[1]), (g.right[0], g.right[1]))
}

/// Lower bound on any path from gate `from` to gate `to` through every gate between (wraps;
/// `to == from` is a whole lap): the sum of distances between consecutive gate segments.
pub fn gate_path_lower_bound(model: &TrackModel, from: usize, to: usize) -> f64 {
    let n = model.gates().len();
    let mut total = 0.0;
    let mut i = from;
    loop {
        let j = (i + 1) % n;
        let (a0, a1) = gate_segment(model, i);
        let (b0, b1) = gate_segment(model, j);
        total += segment_distance(a0, a1, b0, b1);
        i = j;
        if i == to {
            break;
        }
    }
    total
}

/// Sector start gates: 0, then nearest `L/3` and `2L/3`.
pub fn sector_gate_indices(model: &TrackModel) -> [usize; 3] {
    let starts = model.sector_starts_m();
    let gates = model.gates();
    let nearest = |s: f64| {
        (0..gates.len())
            .min_by(|&a, &b| {
                (gates[a].s_m - s)
                    .abs()
                    .total_cmp(&(gates[b].s_m - s).abs())
            })
            .expect("gates")
    };
    [0, nearest(starts[1]), nearest(starts[2])]
}
