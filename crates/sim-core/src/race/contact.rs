//! Car-to-car contact (PHYSICS.md section 15.2). Bodies move at constant velocity through a
//! step, contacts are found in time order by conservative advancement, and simultaneous
//! contacts are solved together by Jacobi passes, so the result does not depend on car order.
//! Velocities change only by equal and opposite impulses, so momentum is conserved.

use crate::car::CarSpec;
use crate::math::{cos, sin, wrap_angle};
use crate::vehicle::CarState;

/// Pairs closer than this are touching: they are solved together at a contact, m.
pub const CONTACT_SKIN_M: f64 = 1e-3;
/// Conservative advancement stops this close to touching, m.
pub const TOI_TOLERANCE_M: f64 = 2e-4;
/// A touching pair approaches when its contact points close faster than this, m/s.
pub const APPROACH_EPS_MS: f64 = 1e-4;
/// Most overlap the step may leave between two bodies, m (checked before returning).
pub const RESIDUAL_OVERLAP_M: f64 = 5e-3;
/// The fallback separation pushes this far past touching, m.
pub const SEPARATION_SLOP_M: f64 = 5e-3;
pub const MAX_EVENTS: usize = 64;
pub const MAX_ADVANCE_STEPS: usize = 64;
pub const SOLVER_PASSES: usize = 2000;
/// An impulse phase has converged when no contact wants to change its velocity by more, m/s.
pub const SOLVER_TOLERANCE_MS: f64 = 1e-7;
/// Contact points within this of the closest distance are averaged into the contact point, m.
const MANIFOLD_SLOP_M: f64 = 2e-3;
/// Extra room in the swept broad phase, m.
const SWEEP_MARGIN_M: f64 = 0.05;
const NONE: usize = usize::MAX;
const FALLBACK_PASSES: usize = 1000;

/// A rectangle around the CG plus mass properties. Positions in world m.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Body {
    pub x: f64,
    pub y: f64,
    pub heading: f64,
    pub ux: f64,
    pub uy: f64,
    /// CG to the front and rear edges, m.
    pub front: f64,
    pub rear: f64,
    pub half_width: f64,
    pub vx: f64,
    pub vy: f64,
    /// Yaw rate, rad/s, positive clockwise on screen.
    pub yaw_rate: f64,
    pub mass: f64,
    pub inertia: f64,
}

impl Body {
    pub fn of(spec: &CarSpec, car: &CarState) -> Body {
        let (s, c) = car.heading_sin_cos();
        Body {
            x: car.x,
            y: car.y,
            heading: car.heading,
            ux: c,
            uy: s,
            front: spec.body_front_m,
            rear: spec.body_rear_m,
            half_width: spec.body_width_m / 2.0,
            vx: car.vx,
            vy: car.vy,
            yaw_rate: car.yaw_rate,
            mass: spec.mass_kg,
            inertia: spec.yaw_inertia_kgm2,
        }
    }

    pub fn with_heading(mut self, heading: f64) -> Body {
        self.heading = heading;
        self.ux = cos(heading);
        self.uy = sin(heading);
        self
    }

    pub fn advanced(&self, dt: f64) -> Body {
        let mut b = *self;
        b.x = self.x + self.vx * dt;
        b.y = self.y + self.vy * dt;
        let turn = self.yaw_rate * dt;
        if turn != 0.0 {
            b = b.with_heading(wrap_angle(self.heading + turn));
        }
        b
    }

    /// Rectangle center, which is not the CG.
    pub fn center(&self) -> [f64; 2] {
        let c = (self.front - self.rear) / 2.0;
        [self.x + c * self.ux, self.y + c * self.uy]
    }

    pub fn half_extents(&self) -> (f64, f64) {
        ((self.front + self.rear) / 2.0, self.half_width)
    }

    /// Radius around the CG that contains the rectangle, m.
    pub fn reach(&self) -> f64 {
        let l = self.front.max(self.rear);
        (l * l + self.half_width * self.half_width).sqrt()
    }

    /// Front-left, front-right, rear-right, rear-left.
    pub fn corners(&self) -> [[f64; 2]; 4] {
        let (fx, fy) = (self.ux, self.uy);
        let (rx, ry) = (-self.uy, self.ux); // body right
        let at = |a: f64, b: f64| [self.x + a * fx + b * rx, self.y + a * fy + b * ry];
        let w = self.half_width;
        [
            at(self.front, -w),
            at(self.front, w),
            at(-self.rear, w),
            at(-self.rear, -w),
        ]
    }

    /// Outward normals of the edges from corner `k` to `k + 1`: front, right, rear, left.
    fn edge_normals(&self) -> [[f64; 2]; 4] {
        let (rx, ry) = (-self.uy, self.ux);
        [
            [self.ux, self.uy],
            [rx, ry],
            [-self.ux, -self.uy],
            [-rx, -ry],
        ]
    }

    pub fn contains(&self, p: [f64; 2]) -> bool {
        let (dx, dy) = (p[0] - self.x, p[1] - self.y);
        let a = dx * self.ux + dy * self.uy;
        let b = -dx * self.uy + dy * self.ux;
        a <= self.front + 1e-12 && a >= -self.rear - 1e-12 && b.abs() <= self.half_width + 1e-12
    }

    pub fn point_velocity(&self, p: [f64; 2]) -> [f64; 2] {
        let (rx, ry) = (p[0] - self.x, p[1] - self.y);
        [self.vx - self.yaw_rate * ry, self.vy + self.yaw_rate * rx]
    }

    pub fn kinetic_energy(&self) -> f64 {
        0.5 * self.mass * (self.vx * self.vx + self.vy * self.vy)
            + 0.5 * self.inertia * self.yaw_rate * self.yaw_rate
    }

    pub fn momentum(&self) -> [f64; 2] {
        [self.mass * self.vx, self.mass * self.vy]
    }

    /// About the fixed world point `o`, orbital plus spin, positive clockwise on screen.
    pub fn angular_momentum_about(&self, o: [f64; 2]) -> f64 {
        let (rx, ry) = (self.x - o[0], self.y - o[1]);
        self.mass * (rx * self.vy - ry * self.vx) + self.inertia * self.yaw_rate
    }

    pub fn part_at(&self, p: [f64; 2]) -> &'static str {
        let (dx, dy) = (p[0] - self.x, p[1] - self.y);
        let a = dx * self.ux + dy * self.uy;
        let len = self.front + self.rear;
        if a > self.front - 0.3 * len {
            "front"
        } else if a < -self.rear + 0.3 * len {
            "rear"
        } else {
            "side"
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Manifold {
    /// From the first body to the second.
    pub normal: [f64; 2],
    pub depth: f64,
    pub point: [f64; 2],
}

fn dot(u: [f64; 2], v: [f64; 2]) -> f64 {
    u[0] * v[0] + u[1] * v[1]
}

fn cross(u: [f64; 2], v: [f64; 2]) -> f64 {
    u[0] * v[1] - u[1] * v[0]
}

/// Separating-axis test. Touching counts as not overlapping.
pub fn collide(a: &Body, b: &Body) -> Option<Manifold> {
    let ca = a.center();
    let cb = b.center();
    let d = [cb[0] - ca[0], cb[1] - ca[1]];
    let (la, wa) = a.half_extents();
    let (lb, wb) = b.half_extents();
    let axes_a = [[a.ux, a.uy], [-a.uy, a.ux]];
    let axes_b = [[b.ux, b.uy], [-b.uy, b.ux]];
    let mut best: Option<([f64; 2], f64)> = None;
    for axis in axes_a.iter().chain(axes_b.iter()) {
        let ra = la * dot(axes_a[0], *axis).abs() + wa * dot(axes_a[1], *axis).abs();
        let rb = lb * dot(axes_b[0], *axis).abs() + wb * dot(axes_b[1], *axis).abs();
        let dist = dot(d, *axis);
        let overlap = ra + rb - dist.abs();
        if overlap <= 0.0 {
            return None;
        }
        if best.is_none_or(|(_, o)| overlap < o) {
            let n = if dist < 0.0 {
                [-axis[0], -axis[1]]
            } else {
                *axis
            };
            best = Some((n, overlap));
        }
    }
    let (normal, depth) = best?;
    // Mean of the corners inside the other body; for a plus-sign crossing with none, midway
    // between the deepest points.
    let mut sum = [0.0, 0.0];
    let mut count = 0.0;
    for p in b.corners() {
        if a.contains(p) {
            sum = [sum[0] + p[0], sum[1] + p[1]];
            count += 1.0;
        }
    }
    for p in a.corners() {
        if b.contains(p) {
            sum = [sum[0] + p[0], sum[1] + p[1]];
            count += 1.0;
        }
    }
    let point = if count > 0.0 {
        [sum[0] / count, sum[1] / count]
    } else {
        let deepest = |body: &Body, n: [f64; 2]| {
            body.corners()
                .into_iter()
                .fold(None::<([f64; 2], f64)>, |acc, p| {
                    let v = dot(p, n);
                    if acc.is_none_or(|(_, best)| v > best) {
                        Some((p, v))
                    } else {
                        acc
                    }
                })
                .map_or([body.x, body.y], |(p, _)| p)
        };
        let pa = deepest(a, normal);
        let pb = deepest(b, [-normal[0], -normal[1]]);
        [(pa[0] + pb[0]) / 2.0, (pa[1] + pb[1]) / 2.0]
    };
    Some(Manifold {
        normal,
        depth,
        point,
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Separation {
    /// m; negative is penetration depth.
    pub distance: f64,
    /// From the first body to the second.
    pub normal: [f64; 2],
    pub point: [f64; 2],
    /// Impulse points: midpoints of every feature pair within 2 mm of the closest, at least
    /// 1 cm apart. One point for an overlap.
    pub points: [[f64; 2]; 4],
    pub count: usize,
}

impl Separation {
    pub fn points(&self) -> &[[f64; 2]] {
        self.points.get(..self.count).unwrap_or_default()
    }
}

const POINT_MERGE_M: f64 = 0.01;

fn closest_on_segment(p: [f64; 2], s0: [f64; 2], s1: [f64; 2]) -> ([f64; 2], bool) {
    let d = [s1[0] - s0[0], s1[1] - s0[1]];
    let len2 = dot(d, d);
    let t = if len2 > 0.0 {
        dot([p[0] - s0[0], p[1] - s0[1]], d) / len2
    } else {
        0.0
    };
    let t = t.clamp(0.0, 1.0);
    ([s0[0] + d[0] * t, s0[1] + d[1] * t], t > 0.0 && t < 1.0)
}

/// Signed distance: the separating-axis overlap, or else the closest vertex-edge distance.
pub fn separation(a: &Body, b: &Body) -> Separation {
    if let Some(m) = collide(a, b) {
        return Separation {
            distance: -m.depth,
            normal: m.normal,
            point: m.point,
            points: [m.point; 4],
            count: 1,
        };
    }
    let (ca, cb) = (a.corners(), b.corners());
    let (na, nb) = (a.edge_normals(), b.edge_normals());
    // Every vertex against every edge of the other body: (distance, normal a to b, midpoint).
    let mut candidates = [(f64::INFINITY, [0.0; 2], [0.0; 2]); 32];
    let mut k = 0;
    for (verts, edges, normals, flip) in [(&cb, &ca, &na, false), (&ca, &cb, &nb, true)] {
        for &p in verts.iter() {
            for (e, (&s0, &edge_normal)) in edges.iter().zip(normals.iter()).enumerate() {
                let s1 = edges.get((e + 1) % 4).copied().unwrap_or(s0);
                let (q, interior) = closest_on_segment(p, s0, s1);
                let (dx, dy) = (p[0] - q[0], p[1] - q[1]);
                let d = (dx * dx + dy * dy).sqrt();
                // From the edge's body toward the vertex's body.
                let n = if interior || d < 1e-9 {
                    edge_normal
                } else {
                    [dx / d, dy / d]
                };
                let n = if flip { [-n[0], -n[1]] } else { n };
                if let Some(slot) = candidates.get_mut(k) {
                    *slot = (d, n, [(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0]);
                }
                k += 1;
            }
        }
    }
    let mut best = 0;
    for (i, c) in candidates.iter().enumerate() {
        if c.0 < candidates.get(best).map_or(f64::INFINITY, |b| b.0) {
            best = i;
        }
    }
    let (distance, normal, _) = candidates.get(best).copied().unwrap_or_default();
    let mut sum = [0.0, 0.0];
    let mut count = 0.0;
    let mut points = [[0.0; 2]; 4];
    let mut kept = 0;
    for c in &candidates {
        if c.0 <= distance + MANIFOLD_SLOP_M {
            sum = [sum[0] + c.2[0], sum[1] + c.2[1]];
            count += 1.0;
            let p = c.2;
            let near = points.get(..kept).unwrap_or_default().iter().any(|q| {
                let (dx, dy) = (p[0] - q[0], p[1] - q[1]);
                dx * dx + dy * dy < POINT_MERGE_M * POINT_MERGE_M
            });
            if !near && let Some(slot) = points.get_mut(kept) {
                *slot = p;
                kept += 1;
            }
        }
    }
    Separation {
        distance,
        normal,
        point: [sum[0] / count, sum[1] / count],
        points,
        count: kept.max(1),
    }
}

/// A body's path through a step: start, (step fraction, position) where its velocity changed,
/// and end.
#[derive(Debug, Clone, Copy)]
pub struct Path<'a> {
    pub start: [f64; 2],
    pub waypoints: &'a [(f64, [f64; 2])],
    pub end: [f64; 2],
}

/// Moments, in time order with the contacts, when a body may leave contact (a car taking the
/// flag).
pub trait Exits {
    /// Step fraction of body `i`'s next exit along `path`. Called again whenever the path
    /// changes, until [`Exits::exit`] has been called for it.
    fn exit_time(&mut self, i: usize, path: &Path<'_>) -> Option<f64>;
    /// Ties are broken by index. Returns whether the body leaves contact.
    fn exit(&mut self, i: usize, tau: f64) -> bool;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NoExits;

impl Exits for NoExits {
    fn exit_time(&mut self, _: usize, _: &Path<'_>) -> Option<f64> {
        None
    }

    fn exit(&mut self, _: usize, _: f64) -> bool {
        false
    }
}

#[derive(Debug, Clone, Default)]
pub struct Motion {
    pub present: bool,
    pub in_contact: bool,
    /// The body at step fraction `anchor`, moving at its velocity from there. After
    /// [`Solver::run`], the body at the end of the step.
    pub body: Body,
    pub anchor: f64,
    pub start: [f64; 2],
    /// (step fraction, position) where the velocity changed. A fallback separation adds a
    /// point at 1, the position before the move.
    pub waypoints: Vec<(f64, [f64; 2])>,
    pub dv: [f64; 2],
    pub dw: f64,
    pub corrected: bool,
    exit: Option<f64>,
    exit_done: bool,
}

impl Motion {
    pub fn at(&self, tau: f64, dt: f64) -> Body {
        self.body.advanced((tau - self.anchor) * dt)
    }

    pub fn changed(&self) -> bool {
        !self.waypoints.is_empty() || self.corrected
    }

    fn position_at(&self, tau: f64, dt: f64) -> [f64; 2] {
        let s = (tau - self.anchor) * dt;
        [
            self.body.x + self.body.vx * s,
            self.body.y + self.body.vy * s,
        ]
    }

    fn reset(&mut self, body: Option<Body>) {
        self.waypoints.clear();
        self.present = body.is_some();
        self.in_contact = body.is_some();
        self.body = body.unwrap_or_default();
        self.anchor = 0.0;
        self.start = [self.body.x, self.body.y];
        self.dv = [0.0, 0.0];
        self.dw = 0.0;
        self.corrected = false;
        self.exit = None;
        self.exit_done = false;
    }

    fn path(&self, dt: f64) -> Path<'_> {
        Path {
            start: self.start,
            waypoints: &self.waypoints,
            end: self.position_at(1.0, dt),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Touch {
    /// `i < j`.
    pub i: usize,
    pub j: usize,
    pub tau: f64,
    /// N s; 0 for a fallback separation.
    pub normal_ns: f64,
    /// Relative velocity change from the normal impulse, m/s.
    pub dv: f64,
    /// Each body's speed toward the other along the normal before the impulse, m/s.
    pub approach: [f64; 2],
    pub point: [f64; 2],
    pub closing: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SolverStats {
    pub events: usize,
    pub event_cap_hits: usize,
    pub advance_cap_hits: usize,
    pub fallbacks: usize,
    /// Largest overlap left at the end of the step, m.
    pub residual_m: f64,
}

#[derive(Debug, Clone, Copy)]
struct Pair {
    i: usize,
    j: usize,
    /// Step fraction of the next contact, infinite for none.
    next: f64,
    active: bool,
}

#[derive(Debug, Clone, Copy, Default)]
struct GroupBody {
    index: usize,
    vx: f64,
    vy: f64,
    w: f64,
    inv_m: f64,
    inv_i: f64,
    mass: f64,
    inertia: f64,
    deg: u32,
}

#[derive(Debug, Clone, Copy, Default)]
struct GroupContact {
    i: usize,
    j: usize,
    a: usize,
    b: usize,
    n: [f64; 2],
    t: [f64; 2],
    /// Set on the pair's first point only.
    report: Option<[f64; 2]>,
    ra: [f64; 2],
    rb: [f64; 2],
    kn: f64,
    kt: f64,
    weight: f64,
    vn0: f64,
    approach: [f64; 2],
    /// Normal impulse over all phases, N s.
    normal: f64,
    /// This phase's accumulated impulse, N s.
    acc: f64,
    delta: f64,
}

/// Keeps its buffers between steps.
#[derive(Debug, Clone, Default)]
pub struct Solver {
    motions: Vec<Motion>,
    pairs: Vec<Pair>,
    pair_of: Vec<usize>,
    bodies: Vec<GroupBody>,
    contacts: Vec<GroupContact>,
    touches: Vec<Touch>,
    stats: SolverStats,
    dt: f64,
    restitution: f64,
    friction: f64,
}

impl Solver {
    pub fn new() -> Solver {
        Solver::default()
    }

    pub fn motion(&self, i: usize) -> Option<&Motion> {
        self.motions.get(i).filter(|m| m.present)
    }

    pub fn touches(&self) -> &[Touch] {
        &self.touches
    }

    pub fn stats(&self) -> SolverStats {
        self.stats
    }

    pub fn run(
        &mut self,
        bodies: &[Option<Body>],
        dt: f64,
        restitution: f64,
        friction: f64,
        contact: bool,
        exits: &mut dyn Exits,
    ) {
        let n = bodies.len();
        self.dt = dt;
        self.restitution = restitution.clamp(0.0, 1.0);
        self.friction = friction.max(0.0);
        self.touches.clear();
        self.stats = SolverStats::default();
        self.motions.resize_with(n, Motion::default);
        for (m, b) in self.motions.iter_mut().zip(bodies) {
            m.reset(*b);
        }
        for i in 0..n {
            self.refresh_exit(i, exits);
        }
        self.pairs.clear();
        self.pair_of.clear();
        self.pair_of.resize(n * n, NONE);
        if contact {
            for i in 0..n {
                for j in (i + 1)..n {
                    self.add_pair_if_close(i, j, 0.0);
                }
            }
        }

        loop {
            let mut best = f64::INFINITY;
            let mut exit_of: Option<usize> = None;
            let mut pair_hit = false;
            for (i, m) in self.motions.iter().enumerate() {
                if m.present
                    && !m.exit_done
                    && let Some(t) = m.exit
                    && t < best
                {
                    best = t;
                    exit_of = Some(i);
                }
            }
            for p in &self.pairs {
                if p.active && p.next < best {
                    best = p.next;
                    pair_hit = true;
                    exit_of = None;
                }
            }
            if best > 1.0 || (exit_of.is_none() && !pair_hit) {
                break;
            }
            if self.stats.events >= MAX_EVENTS {
                self.stats.event_cap_hits += 1;
                break;
            }
            self.stats.events += 1;
            if let Some(i) = exit_of {
                if let Some(m) = self.motions.get_mut(i) {
                    m.exit_done = true;
                }
                if exits.exit(i, best) {
                    if let Some(m) = self.motions.get_mut(i) {
                        m.in_contact = false;
                    }
                    for p in &mut self.pairs {
                        if p.i == i || p.j == i {
                            p.active = false;
                        }
                    }
                }
            } else {
                self.contact_event(best, exits);
            }
        }

        for m in &mut self.motions {
            if m.present {
                m.body = m.at(1.0, dt);
                m.anchor = 1.0;
            }
        }
        if contact {
            self.check_residual();
        }
    }

    fn refresh_exit(&mut self, i: usize, exits: &mut dyn Exits) {
        let dt = self.dt;
        let Some(m) = self.motions.get(i) else { return };
        if !m.present || m.exit_done {
            return;
        }
        let after = m.anchor;
        let t = exits.exit_time(i, &m.path(dt)).map(|t| t.max(after));
        if let Some(m) = self.motions.get_mut(i) {
            m.exit = t;
        }
    }

    /// Swept bounding circles: whether `i` and `j` can meet in the rest of the step.
    fn close(&self, i: usize, j: usize, tau: f64) -> bool {
        let (Some(a), Some(b)) = (self.motions.get(i), self.motions.get(j)) else {
            return false;
        };
        if !(a.present && b.present && a.in_contact && b.in_contact) {
            return false;
        }
        let dt = self.dt;
        let (pa, pb) = (a.position_at(tau, dt), b.position_at(tau, dt));
        let left = (1.0 - tau) * dt;
        let rel = [
            (a.body.vx - b.body.vx) * left,
            (a.body.vy - b.body.vy) * left,
        ];
        let reach = a.body.reach() + b.body.reach() + dot(rel, rel).sqrt() + SWEEP_MARGIN_M;
        let d = [pb[0] - pa[0], pb[1] - pa[1]];
        dot(d, d) <= reach * reach
    }

    fn add_pair_if_close(&mut self, i: usize, j: usize, tau: f64) {
        let n = self.motions.len();
        let Some(slot) = self.pair_of.get(i * n + j).copied() else {
            return;
        };
        if slot != NONE || !self.close(i, j, tau) {
            return;
        }
        if let Some(s) = self.pair_of.get_mut(i * n + j) {
            *s = self.pairs.len();
        }
        self.pairs.push(Pair {
            i,
            j,
            next: f64::INFINITY,
            active: true,
        });
        self.arm(self.pairs.len() - 1, tau);
    }

    fn pair_at(&self, k: usize, tau: f64) -> Option<(Body, Body)> {
        let p = self.pairs.get(k)?;
        let dt = self.dt;
        Some((
            self.motions.get(p.i)?.at(tau, dt),
            self.motions.get(p.j)?.at(tau, dt),
        ))
    }

    /// Conservative advancement: the gap closes no faster than the normal relative velocity
    /// plus each body's rotation times its reach, so no glancing contact is skipped.
    fn arm(&mut self, k: usize, tau: f64) {
        let next = self.next_contact(k, tau);
        if let Some(p) = self.pairs.get_mut(k) {
            p.next = next;
        }
    }

    fn next_contact(&mut self, k: usize, tau0: f64) -> f64 {
        let Some((a, b)) = self.pair_at(k, tau0) else {
            return f64::INFINITY;
        };
        let dt = self.dt;
        let mut s = separation(&a, &b);
        let mut target = 0.0;
        if s.distance <= CONTACT_SKIN_M {
            if closing_speed(&a, &b, &s) < -APPROACH_EPS_MS {
                return tau0;
            }
            // Touching but not approaching: wait for a fresh approach, at most half a skin
            // deeper than now.
            target = (s.distance - CONTACT_SKIN_M)
                .max(-CONTACT_SKIN_M / 2.0)
                .min(s.distance - 2.0 * TOI_TOLERANCE_M);
        }
        let rel = [(a.vx - b.vx) * dt, (a.vy - b.vy) * dt];
        let rot = (a.yaw_rate * dt).abs() * a.reach() + (b.yaw_rate * dt).abs() * b.reach();
        let full = dot(rel, rel).sqrt() + rot;
        if full <= 0.0 {
            return f64::INFINITY;
        }
        let mut tau = tau0;
        for _ in 0..MAX_ADVANCE_STEPS {
            let d = s.distance;
            if d <= target + TOI_TOLERANCE_M {
                return tau;
            }
            let advance = if d > 0.0 {
                let closing = dot(rel, s.normal).max(0.0) + rot;
                let to_touch = if closing > 0.0 {
                    d / closing
                } else {
                    f64::INFINITY
                };
                to_touch + (-target).max(0.0) / full
            } else {
                (d - target) / full
            };
            if advance.is_nan() {
                return f64::INFINITY;
            }
            tau += advance;
            if tau > 1.0 {
                return f64::INFINITY;
            }
            let Some((a, b)) = self.pair_at(k, tau) else {
                return f64::INFINITY;
            };
            s = separation(&a, &b);
        }
        self.stats.advance_cap_hits += 1;
        tau
    }

    fn contact_event(&mut self, tau: f64, exits: &mut dyn Exits) {
        let dt = self.dt;
        self.contacts.clear();
        self.bodies.clear();
        let mut any_approach = false;
        for k in 0..self.pairs.len() {
            let Some(p) = self.pairs.get(k).copied() else {
                continue;
            };
            if !p.active {
                continue;
            }
            let Some((a, b)) = self.pair_at(k, tau) else {
                continue;
            };
            let s = separation(&a, &b);
            if s.distance > CONTACT_SKIN_M {
                continue;
            }
            let closing = closing_speed(&a, &b, &s);
            if closing < -APPROACH_EPS_MS {
                any_approach = true;
            }
            let va = a.point_velocity(s.point);
            let vb = b.point_velocity(s.point);
            let approach = [dot(va, s.normal), -dot(vb, s.normal)];
            let la = self.local_body(p.i, &a);
            let lb = self.local_body(p.j, &b);
            let n = s.normal;
            let t = [-n[1], n[0]];
            for (q, &point) in s.points().iter().enumerate() {
                let ra = [point[0] - a.x, point[1] - a.y];
                let rb = [point[0] - b.x, point[1] - b.y];
                let k_along = |d: [f64; 2]| {
                    let (ca, cb) = (cross(ra, d), cross(rb, d));
                    1.0 / a.mass + 1.0 / b.mass + ca * ca / a.inertia + cb * cb / b.inertia
                };
                self.contacts.push(GroupContact {
                    i: p.i,
                    j: p.j,
                    a: la,
                    b: lb,
                    n,
                    t,
                    report: (q == 0).then_some(s.point),
                    ra,
                    rb,
                    kn: k_along(n),
                    kt: k_along(t),
                    weight: 1.0,
                    vn0: closing,
                    approach,
                    normal: 0.0,
                    acc: 0.0,
                    delta: 0.0,
                });
            }
        }
        if !any_approach {
            // A graze that did not touch: look again from here.
            for k in 0..self.pairs.len() {
                if self.pairs.get(k).is_some_and(|p| p.active && p.next <= tau) {
                    self.arm(k, tau);
                }
            }
            return;
        }

        for gb in &self.bodies {
            if let Some(m) = self.motions.get_mut(gb.index)
                && m.anchor != tau
            {
                m.body = m.at(tau, dt);
                m.anchor = tau;
            }
        }
        for c in &self.contacts {
            for idx in [c.a, c.b] {
                if let Some(gb) = self.bodies.get_mut(idx) {
                    gb.deg += 1;
                }
            }
        }
        let bodies = &self.bodies;
        for c in &mut self.contacts {
            let deg = |i: usize| bodies.get(i).map_or(1, |b| b.deg.max(1));
            c.weight = 1.0 / f64::from(deg(c.a).max(deg(c.b)));
        }
        solve_group(
            &mut self.bodies,
            &mut self.contacts,
            self.restitution,
            self.friction,
        );

        let mut changed: Vec<usize> = Vec::new();
        for gb in &self.bodies {
            let Some(m) = self.motions.get_mut(gb.index) else {
                continue;
            };
            let (dvx, dvy, dw) = (gb.vx - m.body.vx, gb.vy - m.body.vy, gb.w - m.body.yaw_rate);
            if dvx == 0.0 && dvy == 0.0 && dw == 0.0 {
                continue;
            }
            m.body.vx = gb.vx;
            m.body.vy = gb.vy;
            m.body.yaw_rate = gb.w;
            m.dv = [m.dv[0] + dvx, m.dv[1] + dvy];
            m.dw += dw;
            m.waypoints.push((tau, [m.body.x, m.body.y]));
            changed.push(gb.index);
        }
        // One touch per pair, summing the impulse over its points.
        for c in &self.contacts {
            let Some(point) = c.report else { continue };
            let normal: f64 = self
                .contacts
                .iter()
                .filter(|o| o.i == c.i && o.j == c.j)
                .map(|o| o.normal)
                .sum();
            if normal > 0.0 {
                let (gi, gj) = (self.bodies.get(c.a), self.bodies.get(c.b));
                let inv = gi.map_or(0.0, |b| b.inv_m) + gj.map_or(0.0, |b| b.inv_m);
                self.touches.push(Touch {
                    i: c.i,
                    j: c.j,
                    tau,
                    normal_ns: normal,
                    dv: normal * inv,
                    approach: c.approach,
                    point,
                    closing: (-c.vn0).max(0.0),
                });
            }
        }
        let n = self.motions.len();
        for &i in &changed {
            self.refresh_exit(i, exits);
            for j in 0..n {
                if j != i {
                    self.add_pair_if_close(i.min(j), i.max(j), tau);
                }
            }
        }
        for k in 0..self.pairs.len() {
            let Some(p) = self.pairs.get(k).copied() else {
                continue;
            };
            if p.active && (p.next <= tau || changed.contains(&p.i) || changed.contains(&p.j)) {
                self.arm(k, tau);
            }
        }
    }

    fn local_body(&mut self, index: usize, body: &Body) -> usize {
        if let Some(k) = self.bodies.iter().position(|b| b.index == index) {
            return k;
        }
        self.bodies.push(GroupBody {
            index,
            vx: body.vx,
            vy: body.vy,
            w: body.yaw_rate,
            inv_m: 1.0 / body.mass,
            inv_i: 1.0 / body.inertia,
            mass: body.mass,
            inertia: body.inertia,
            deg: 0,
        });
        self.bodies.len() - 1
    }

    /// Beyond [`RESIDUAL_OVERLAP_M`], which the solver should never leave, moves overlapping
    /// bodies apart and reports each pair moved as a touch.
    fn check_residual(&mut self) {
        let n = self.motions.len();
        let overlap = |m: &[Motion], i: usize, j: usize| -> Option<Manifold> {
            let (a, b) = (m.get(i)?, m.get(j)?);
            if !(a.present && b.present && a.in_contact && b.in_contact) {
                return None;
            }
            collide(&a.body, &b.body)
        };
        let mut worst: f64 = 0.0;
        for p in &self.pairs {
            if p.active
                && let Some(m) = overlap(&self.motions, p.i, p.j)
            {
                worst = worst.max(m.depth);
            }
        }
        self.stats.residual_m = worst;
        if worst <= RESIDUAL_OVERLAP_M {
            return;
        }
        self.stats.fallbacks += 1;
        // Jacobi passes, so car order does not matter: each push is weighted by one over the
        // most overlaps either car has.
        let mut pushes: Vec<(usize, usize, Manifold)> = Vec::new();
        let mut deg = vec![0u32; n];
        for _ in 0..FALLBACK_PASSES {
            pushes.clear();
            deg.fill(0);
            for i in 0..n {
                for j in (i + 1)..n {
                    if let Some(m) = overlap(&self.motions, i, j) {
                        pushes.push((i, j, m));
                        for k in [i, j] {
                            if let Some(d) = deg.get_mut(k) {
                                *d += 1;
                            }
                        }
                    }
                }
            }
            if pushes.is_empty() {
                break;
            }
            for &(i, j, m) in &pushes {
                let (Some(a), Some(b)) = (self.motions.get(i), self.motions.get(j)) else {
                    continue;
                };
                let weight = 1.0
                    / f64::from(
                        deg.get(i)
                            .copied()
                            .unwrap_or(1)
                            .max(deg.get(j).copied().unwrap_or(1))
                            .max(1),
                    );
                let (ma, mb) = (a.body.mass, b.body.mass);
                let push = weight * (m.depth + SEPARATION_SLOP_M);
                let (sa, sb) = (push * mb / (ma + mb), push * ma / (ma + mb));
                for (idx, s) in [(i, -sa), (j, sb)] {
                    if let Some(mo) = self.motions.get_mut(idx) {
                        if !mo.corrected {
                            mo.corrected = true;
                            mo.waypoints.push((1.0, [mo.body.x, mo.body.y]));
                        }
                        mo.body.x += m.normal[0] * s;
                        mo.body.y += m.normal[1] * s;
                    }
                }
                if !self
                    .touches
                    .iter()
                    .any(|t| t.i == i && t.j == j && t.tau >= 1.0)
                {
                    self.touches.push(Touch {
                        i,
                        j,
                        tau: 1.0,
                        point: m.point,
                        ..Touch::default()
                    });
                }
            }
        }
        let mut worst: f64 = 0.0;
        for i in 0..n {
            for j in (i + 1)..n {
                if let Some(m) = overlap(&self.motions, i, j) {
                    worst = worst.max(m.depth);
                }
            }
        }
        self.stats.residual_m = worst;
    }
}

/// Negative when closing.
fn normal_speed_at(a: &Body, b: &Body, n: [f64; 2], p: [f64; 2]) -> f64 {
    let va = a.point_velocity(p);
    let vb = b.point_velocity(p);
    dot([vb[0] - va[0], vb[1] - va[1]], n)
}

/// Fastest closing over the contact points, negative when closing.
fn closing_speed(a: &Body, b: &Body, s: &Separation) -> f64 {
    s.points()
        .iter()
        .map(|&p| normal_speed_at(a, b, s.normal, p))
        .fold(f64::INFINITY, f64::min)
}

fn relative_velocity(bodies: &[GroupBody], c: &GroupContact) -> [f64; 2] {
    let (Some(a), Some(b)) = (bodies.get(c.a), bodies.get(c.b)) else {
        return [0.0, 0.0];
    };
    let va = [a.vx - a.w * c.ra[1], a.vy + a.w * c.ra[0]];
    let vb = [b.vx - b.w * c.rb[1], b.vy + b.w * c.rb[0]];
    [vb[0] - va[0], vb[1] - va[1]]
}

/// `p` along `d` on the second body, the opposite on the first.
fn apply(bodies: &mut [GroupBody], c: &GroupContact, d: [f64; 2], p: f64) {
    if let Some(b) = bodies.get_mut(c.b) {
        b.vx += p * d[0] * b.inv_m;
        b.vy += p * d[1] * b.inv_m;
        b.w += p * cross(c.rb, d) * b.inv_i;
    }
    if let Some(a) = bodies.get_mut(c.a) {
        a.vx -= p * d[0] * a.inv_m;
        a.vy -= p * d[1] * a.inv_m;
        a.w -= p * cross(c.ra, d) * a.inv_i;
    }
}

fn group_energy(bodies: &[GroupBody]) -> f64 {
    bodies
        .iter()
        .map(|b| 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy) + 0.5 * b.inertia * b.w * b.w)
        .sum()
}

/// Relaxed projected Jacobi passes of inelastic normal impulses. Each update is weighted by one
/// over the most contacts either car has, so a pass can only remove energy.
fn normal_passes(bodies: &mut [GroupBody], contacts: &mut [GroupContact]) {
    for c in contacts.iter_mut() {
        c.acc = 0.0;
    }
    for _ in 0..SOLVER_PASSES {
        let mut residual: f64 = 0.0;
        for c in contacts.iter_mut() {
            let vn = dot(relative_velocity(bodies, c), c.n);
            let target = (c.acc - vn / c.kn).max(0.0);
            residual = residual.max((target - c.acc).abs() * c.kn);
            c.delta = c.weight * (target - c.acc);
        }
        if residual <= SOLVER_TOLERANCE_MS {
            break;
        }
        for c in contacts.iter_mut() {
            apply(bodies, c, c.n, c.delta);
            c.acc += c.delta;
        }
    }
    for c in contacts.iter_mut() {
        c.normal += c.acc;
    }
}

fn solve_group(
    bodies: &mut [GroupBody],
    contacts: &mut [GroupContact],
    restitution: f64,
    friction: f64,
) {
    let before = group_energy(bodies);
    normal_passes(bodies, contacts);

    // Restitution all at once, never above the energy before the contact.
    if restitution > 0.0 {
        let mut scale = 1.0;
        for _ in 0..30 {
            for c in contacts.iter() {
                apply(bodies, c, c.n, scale * restitution * c.normal);
            }
            if group_energy(bodies) <= before {
                break;
            }
            for c in contacts.iter() {
                apply(bodies, c, c.n, -scale * restitution * c.normal);
            }
            scale *= 0.5;
            if scale < 1e-6 {
                scale = 0.0;
                break;
            }
        }
        for c in contacts.iter_mut() {
            c.normal *= 1.0 + scale * restitution;
        }
    }

    // Coulomb friction along each tangent.
    if friction > 0.0 {
        for c in contacts.iter_mut() {
            c.acc = 0.0;
        }
        for _ in 0..SOLVER_PASSES {
            let mut residual: f64 = 0.0;
            for c in contacts.iter_mut() {
                let bound = friction * c.normal;
                let vt = dot(relative_velocity(bodies, c), c.t);
                let target = (c.acc - vt / c.kt).clamp(-bound, bound);
                residual = residual.max((target - c.acc).abs() * c.kt);
                c.delta = c.weight * (target - c.acc);
            }
            if residual <= SOLVER_TOLERANCE_MS {
                break;
            }
            for c in contacts.iter_mut() {
                apply(bodies, c, c.t, c.delta);
                c.acc += c.delta;
            }
        }
    }

    // Friction can turn a contact back toward its partner.
    let approaching = contacts
        .iter()
        .any(|c| dot(relative_velocity(bodies, c), c.n) < -SOLVER_TOLERANCE_MS);
    if approaching {
        normal_passes(bodies, contacts);
    }
}

/// One step of free flight with contact, for tests and tools.
pub fn solve_step(
    bodies: &mut [Option<Body>],
    dt: f64,
    restitution: f64,
    friction: f64,
) -> (Vec<Touch>, SolverStats) {
    let mut solver = Solver::new();
    solver.run(bodies, dt, restitution, friction, true, &mut NoExits);
    for (i, b) in bodies.iter_mut().enumerate() {
        if let (Some(b), Some(m)) = (b.as_mut(), solver.motion(i)) {
            *b = m.body;
        }
    }
    (solver.touches.clone(), solver.stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(x: f64, y: f64, heading: f64, vx: f64, vy: f64) -> Body {
        Body {
            x,
            y,
            front: 2.2,
            rear: 2.0,
            half_width: 1.0,
            vx,
            vy,
            yaw_rate: 0.0,
            mass: 700.0,
            inertia: 900.0,
            ..Body::default()
        }
        .with_heading(heading)
    }

    #[test]
    fn separated_bodies_do_not_collide() {
        let a = body(0.0, 0.0, 0.0, 0.0, 0.0);
        let b = body(4.3, 0.0, 0.0, 0.0, 0.0);
        assert!(collide(&a, &b).is_none());
        let s = separation(&a, &b);
        assert!((s.distance - 0.1).abs() < 1e-12, "{s:?}");
        assert!((s.normal[0] - 1.0).abs() < 1e-12);
        let b = body(0.0, 2.01, 0.0, 0.0, 0.0);
        assert!(collide(&a, &b).is_none());
        let s = separation(&a, &b);
        assert!((s.distance - 0.01).abs() < 1e-12, "{s:?}");
        // Middle of the shared stretch, rear 2.0 m to front 2.2 m.
        assert!((s.point[0] - 0.1).abs() < 1e-9, "{s:?}");
    }

    #[test]
    fn separation_is_antisymmetric() {
        let a = body(0.0, 0.0, 0.3, 0.0, 0.0);
        let b = body(3.9, 2.4, -0.7, 0.0, 0.0);
        let (ab, ba) = (separation(&a, &b), separation(&b, &a));
        assert_eq!(ab.distance, ba.distance);
        assert_eq!(ab.normal, [-ba.normal[0], -ba.normal[1]]);
    }

    #[test]
    fn a_rear_end_meets_at_touching_and_conserves_momentum() {
        // b's tail is 2 cm ahead of a's nose and a closes at 10 m/s.
        let dt = 1.0 / 240.0;
        let mut bodies = vec![
            Some(body(0.0, 0.0, 0.0, 30.0, 0.0)),
            Some(body(4.2 + 0.02, 0.0, 0.0, 20.0, 0.0)),
        ];
        let p0: f64 = bodies.iter().flatten().map(|b| b.momentum()[0]).sum();
        let e0: f64 = bodies.iter().flatten().map(Body::kinetic_energy).sum();
        let (touches, stats) = solve_step(&mut bodies, dt, 0.2, 0.3);
        assert_eq!(touches.len(), 1, "{touches:?}");
        let t = touches[0];
        // 2 cm at 10 m/s: 2 ms.
        assert!((t.tau * dt - 0.002).abs() < 1e-4, "{t:?}");
        assert!(t.approach[0] > t.approach[1]); // a drove into b
        let p1: f64 = bodies.iter().flatten().map(|b| b.momentum()[0]).sum();
        let e1: f64 = bodies.iter().flatten().map(Body::kinetic_energy).sum();
        assert!((p0 - p1).abs() < 1e-9 * p0.abs());
        assert!(e1 <= e0);
        assert_eq!(stats.fallbacks, 0);
        let (a, b) = (bodies[0].unwrap(), bodies[1].unwrap());
        assert!(collide(&a, &b).is_none());
        assert!(((b.vx - a.vx) - 2.0).abs() < 1e-6, "{} {}", a.vx, b.vx);
    }
}
