//! Car-to-car contact (PHYSICS.md section 15.2): oriented rectangles, a separating-axis test,
//! one impulse along the contact normal with restitution, Coulomb friction along the tangent,
//! and a positional correction that leaves no overlap.
//!
//! Every impulse is applied equally and oppositely to the two cars, so linear and angular
//! momentum are conserved. The normal impulse at most reverses the closing speed scaled by the
//! restitution (at most 1), and the friction impulse at most stops the sliding, so neither can
//! add kinetic energy. The positional correction moves the cars apart without touching their
//! velocities.

use crate::car::CarSpec;
use crate::vehicle::CarState;

/// Overlap left after a positional correction, m: the correction pushes this far past touching
/// so rounding never leaves two cars welded together.
pub const SEPARATION_SLOP_M: f64 = 5e-3;

/// A car's body for contact: a rectangle around its CG, plus its mass properties.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Body {
    /// CG position, world m.
    pub x: f64,
    pub y: f64,
    /// Unit forward vector of the body (`cos heading`, `sin heading`).
    pub ux: f64,
    pub uy: f64,
    /// CG to the front edge, m.
    pub front: f64,
    /// CG to the rear edge, m.
    pub rear: f64,
    /// Half the body width, m.
    pub half_width: f64,
    /// CG velocity, world m/s.
    pub vx: f64,
    pub vy: f64,
    /// Yaw rate, rad/s, positive clockwise on screen (from +x toward +y).
    pub yaw_rate: f64,
    pub mass: f64,
    pub inertia: f64,
}

impl Body {
    /// The body of `car` with the footprint of `spec`.
    pub fn of(spec: &CarSpec, car: &CarState) -> Body {
        let (s, c) = car.heading_sin_cos();
        Body {
            x: car.x,
            y: car.y,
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

    /// Writes position and velocity back into `car` (heading is never changed by contact).
    pub fn write_to(&self, car: &mut CarState) {
        car.x = self.x;
        car.y = self.y;
        car.vx = self.vx;
        car.vy = self.vy;
        car.yaw_rate = self.yaw_rate;
    }

    /// The rectangle's center, world m.
    pub fn center(&self) -> [f64; 2] {
        let c = (self.front - self.rear) / 2.0;
        [self.x + c * self.ux, self.y + c * self.uy]
    }

    /// Half length and half width of the rectangle, m.
    pub fn half_extents(&self) -> (f64, f64) {
        ((self.front + self.rear) / 2.0, self.half_width)
    }

    /// Radius of the circle around the CG that contains the rectangle, m.
    pub fn reach(&self) -> f64 {
        let l = self.front.max(self.rear);
        (l * l + self.half_width * self.half_width).sqrt()
    }

    /// The four corners, world m: front-left, front-right, rear-right, rear-left.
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

    /// Whether `p` is inside (or on) the rectangle.
    pub fn contains(&self, p: [f64; 2]) -> bool {
        let (dx, dy) = (p[0] - self.x, p[1] - self.y);
        let a = dx * self.ux + dy * self.uy;
        let b = -dx * self.uy + dy * self.ux;
        a <= self.front + 1e-12 && a >= -self.rear - 1e-12 && b.abs() <= self.half_width + 1e-12
    }

    /// Velocity of the body point `p`, world m/s.
    pub fn point_velocity(&self, p: [f64; 2]) -> [f64; 2] {
        let (rx, ry) = (p[0] - self.x, p[1] - self.y);
        [self.vx - self.yaw_rate * ry, self.vy + self.yaw_rate * rx]
    }

    /// Kinetic energy, translational plus rotational, J.
    pub fn kinetic_energy(&self) -> f64 {
        0.5 * self.mass * (self.vx * self.vx + self.vy * self.vy)
            + 0.5 * self.inertia * self.yaw_rate * self.yaw_rate
    }

    /// Where `p` is on the body: "front", "rear", or "side".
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

    fn apply_impulse(&mut self, p: [f64; 2], j: [f64; 2]) {
        let (rx, ry) = (p[0] - self.x, p[1] - self.y);
        self.vx += j[0] / self.mass;
        self.vy += j[1] / self.mass;
        self.yaw_rate += (rx * j[1] - ry * j[0]) / self.inertia;
    }

    /// Inverse effective mass of the body at `p` along the unit direction `d`.
    fn inverse_mass_along(&self, p: [f64; 2], d: [f64; 2]) -> f64 {
        let (rx, ry) = (p[0] - self.x, p[1] - self.y);
        let rxd = rx * d[1] - ry * d[0];
        1.0 / self.mass + rxd * rxd / self.inertia
    }
}

/// An overlap between two bodies.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Manifold {
    /// Unit normal pointing from the first body to the second.
    pub normal: [f64; 2],
    /// Penetration depth along the normal, m (positive).
    pub depth: f64,
    /// Contact point, world m.
    pub point: [f64; 2],
}

/// The separating-axis test of two rectangles. `None` when they do not overlap (touching
/// counts as not overlapping).
pub fn collide(a: &Body, b: &Body) -> Option<Manifold> {
    let ca = a.center();
    let cb = b.center();
    let d = [cb[0] - ca[0], cb[1] - ca[1]];
    let (la, wa) = a.half_extents();
    let (lb, wb) = b.half_extents();
    let axes_a = [[a.ux, a.uy], [-a.uy, a.ux]];
    let axes_b = [[b.ux, b.uy], [-b.uy, b.ux]];
    let dot = |u: [f64; 2], v: [f64; 2]| u[0] * v[0] + u[1] * v[1];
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
    // Contact point: the mean of the corners of each body inside the other; without any (two
    // rectangles crossing like a plus sign), midway between the deepest points of each.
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

/// What one contact did.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Impulse {
    /// Normal impulse, N s (0 when the bodies were already separating).
    pub normal_ns: f64,
    /// Friction impulse magnitude, N s.
    pub friction_ns: f64,
    /// Closing speed along the normal before the impulse, m/s (0 when separating).
    pub closing_ms: f64,
    /// Speed of each body's contact point toward the other along the normal, m/s: who drove
    /// into whom.
    pub approach_ms: [f64; 2],
}

/// Applies the contact impulse for `m` to `a` and `b`: along the normal, enough to turn the
/// closing speed `v` into a separating speed `restitution * v`; then friction along the
/// tangent, at most `friction` times the normal impulse and never more than stops the sliding.
pub fn resolve(
    a: &mut Body,
    b: &mut Body,
    m: &Manifold,
    restitution: f64,
    friction: f64,
) -> Impulse {
    let n = m.normal;
    let p = m.point;
    let rel = |a: &Body, b: &Body| {
        let va = a.point_velocity(p);
        let vb = b.point_velocity(p);
        [vb[0] - va[0], vb[1] - va[1]]
    };
    let va = a.point_velocity(p);
    let vb = b.point_velocity(p);
    let approach_ms = [va[0] * n[0] + va[1] * n[1], -(vb[0] * n[0] + vb[1] * n[1])];
    let v = rel(a, b);
    let vn = v[0] * n[0] + v[1] * n[1];
    if vn >= 0.0 || vn.is_nan() {
        return Impulse {
            approach_ms,
            ..Impulse::default()
        };
    }
    let e = restitution.clamp(0.0, 1.0);
    let k_n = a.inverse_mass_along(p, n) + b.inverse_mass_along(p, n);
    let jn = -(1.0 + e) * vn / k_n;
    a.apply_impulse(p, [-jn * n[0], -jn * n[1]]);
    b.apply_impulse(p, [jn * n[0], jn * n[1]]);

    // Friction along the tangent of the new relative velocity.
    let v = rel(a, b);
    let vn2 = v[0] * n[0] + v[1] * n[1];
    let vt = [v[0] - vn2 * n[0], v[1] - vn2 * n[1]];
    let speed_t = (vt[0] * vt[0] + vt[1] * vt[1]).sqrt();
    let mut jt = 0.0;
    if speed_t > 1e-9 && friction > 0.0 {
        let t = [vt[0] / speed_t, vt[1] / speed_t];
        let k_t = a.inverse_mass_along(p, t) + b.inverse_mass_along(p, t);
        jt = (speed_t / k_t).min(friction * jn);
        // Opposes the sliding of b relative to a.
        a.apply_impulse(p, [jt * t[0], jt * t[1]]);
        b.apply_impulse(p, [-jt * t[0], -jt * t[1]]);
    }
    Impulse {
        normal_ns: jn,
        friction_ns: jt,
        closing_ms: -vn,
        approach_ms,
    }
}

/// Moves `a` and `b` apart along the normal so they no longer overlap, each by a share inverse
/// to its mass. Velocities are untouched.
pub fn separate(a: &mut Body, b: &mut Body, m: &Manifold) {
    let total = a.mass + b.mass;
    let push = m.depth + SEPARATION_SLOP_M;
    let (sa, sb) = (push * b.mass / total, push * a.mass / total);
    a.x -= m.normal[0] * sa;
    a.y -= m.normal[1] * sa;
    b.x += m.normal[0] * sb;
    b.y += m.normal[1] * sb;
}

/// Velocity passes of the contact solver per step (a pile-up needs several).
pub const VELOCITY_ITERATIONS: usize = 4;
/// Position passes of the contact solver per step.
pub const POSITION_ITERATIONS: usize = 32;

/// A pair of bodies in contact in one call of [`solve`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Touch {
    pub i: usize,
    pub j: usize,
    /// Change of relative velocity from all the normal impulses, m/s.
    pub dv: f64,
    /// Each body's approach speed along the normal at the first impulse, m/s.
    pub approach: [f64; 2],
    /// Contact point at the first impulse, world m.
    pub point: [f64; 2],
    /// Closing speed at the first impulse, m/s.
    pub closing: f64,
}

/// Two distinct elements of a slice, mutably (`i < j`).
pub(crate) fn pair_mut<T>(v: &mut [T], i: usize, j: usize) -> Option<(&mut T, &mut T)> {
    if i >= j {
        return None;
    }
    let (left, right) = v.split_at_mut_checked(j)?;
    Some((left.get_mut(i)?, right.first_mut()?))
}

/// Resolves every overlapping pair among `pairs` (indices into `bodies`, `i < j`, visited in
/// the given order): [`VELOCITY_ITERATIONS`] passes of impulses (Gauss-Seidel: a pile-up passes
/// its impulses down the line), then up to [`POSITION_ITERATIONS`] passes of [`separate`].
/// Returns the pairs that overlapped at the start, in `pairs` order.
pub fn solve(
    bodies: &mut [Option<Body>],
    pairs: &[(usize, usize)],
    restitution: f64,
    friction: f64,
) -> Vec<Touch> {
    let mut touched: Vec<Touch> = Vec::new();
    for iteration in 0..VELOCITY_ITERATIONS {
        let mut any = false;
        for &(i, j) in pairs {
            let Some((Some(a), Some(b))) = pair_mut(bodies, i, j) else {
                continue;
            };
            let Some(m) = collide(a, b) else {
                continue;
            };
            let imp = resolve(a, b, &m, restitution, friction);
            if imp.normal_ns > 0.0 {
                any = true;
            }
            let dv = imp.normal_ns * (1.0 / a.mass + 1.0 / b.mass);
            match touched.iter_mut().find(|p| p.i == i && p.j == j) {
                Some(p) => p.dv += dv,
                None if iteration == 0 => touched.push(Touch {
                    i,
                    j,
                    dv,
                    approach: imp.approach_ms,
                    point: m.point,
                    closing: imp.closing_ms,
                }),
                None => {}
            }
        }
        if !any {
            break;
        }
    }
    for _ in 0..POSITION_ITERATIONS {
        let mut moved = false;
        for &(i, j) in pairs {
            let Some((Some(a), Some(b))) = pair_mut(bodies, i, j) else {
                continue;
            };
            if let Some(m) = collide(a, b) {
                separate(a, b, &m);
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }
    touched
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::{cos, sin};

    fn body(x: f64, y: f64, heading: f64, vx: f64, vy: f64) -> Body {
        Body {
            x,
            y,
            ux: cos(heading),
            uy: sin(heading),
            front: 2.2,
            rear: 2.0,
            half_width: 1.0,
            vx,
            vy,
            yaw_rate: 0.0,
            mass: 700.0,
            inertia: 900.0,
        }
    }

    #[test]
    fn separated_bodies_do_not_collide() {
        let a = body(0.0, 0.0, 0.0, 0.0, 0.0);
        let b = body(4.3, 0.0, 0.0, 0.0, 0.0);
        assert!(collide(&a, &b).is_none());
        let b = body(0.0, 2.01, 0.0, 0.0, 0.0);
        assert!(collide(&a, &b).is_none());
    }

    #[test]
    fn a_rear_end_points_along_the_cars_and_conserves_momentum() {
        let mut a = body(0.0, 0.0, 0.0, 30.0, 0.0);
        let mut b = body(4.0, 0.2, 0.0, 20.0, 0.0);
        let m = collide(&a, &b).expect("overlap");
        assert!((m.normal[0] - 1.0).abs() < 1e-12, "{m:?}");
        assert!((m.depth - 0.2).abs() < 1e-9, "{m:?}");
        let p0 = [a.mass * a.vx + b.mass * b.vx, a.mass * a.vy + b.mass * b.vy];
        let e0 = a.kinetic_energy() + b.kinetic_energy();
        let imp = resolve(&mut a, &mut b, &m, 0.2, 0.3);
        assert!(imp.normal_ns > 0.0);
        assert!(imp.approach_ms[0] > imp.approach_ms[1]); // a drove into b
        let p1 = [a.mass * a.vx + b.mass * b.vx, a.mass * a.vy + b.mass * b.vy];
        assert!((p0[0] - p1[0]).abs() < 1e-6 && (p0[1] - p1[1]).abs() < 1e-6);
        assert!(a.kinetic_energy() + b.kinetic_energy() <= e0 + 1e-6);
        separate(&mut a, &mut b, &m);
        assert!(collide(&a, &b).is_none());
    }
}
