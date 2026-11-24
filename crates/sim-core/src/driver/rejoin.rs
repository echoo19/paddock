//! Rejoin paths for recovery: the shortest forward path of bounded curvature (a Dubins path,
//! arc-straight-arc) from the car's pose to a pose that crosses the next timing gate forwards.
//!
//! Screen coordinates (x right, y down), headings clockwise from +x. A right turn (`side`
//! +1) increases the heading; its circle's center is `R` along the right-hand normal
//! `(-sin h, cos h)`.

use crate::math::{asin, atan2, cos, hypot, sin, wrap_angle};

const TWO_PI: f64 = 2.0 * std::f64::consts::PI;

/// A position and heading.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Pose {
    pub x: f64,
    pub y: f64,
    pub heading: f64,
}

/// One arc-straight-arc path.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Path {
    /// First arc: side (+1 right, -1 left) and angle swept, rad.
    pub first_side: f64,
    pub first_angle: f64,
    /// Heading and length of the straight, m.
    pub straight_heading: f64,
    pub straight: f64,
    /// Last arc.
    pub last_side: f64,
    pub last_angle: f64,
    pub radius: f64,
}

impl Path {
    pub fn length(&self) -> f64 {
        self.radius * (self.first_angle + self.last_angle) + self.straight
    }

    /// Mean curvature over the next `window` meters of the path (past its end, straight on),
    /// 1/m, positive for a right turn.
    pub fn mean_curvature(&self, window: f64) -> f64 {
        let w = window.max(1e-6);
        let first = (self.first_angle * self.radius).min(w);
        let last_from = self.first_angle * self.radius + self.straight;
        let last = (w - last_from).clamp(0.0, self.last_angle * self.radius);
        (self.first_side * first + self.last_side * last) / (self.radius * w)
    }
}

fn normal(h: f64) -> (f64, f64) {
    (-sin(h), cos(h))
}

/// Angle in `[0, 2 pi)`.
fn turn_angle(a: f64) -> f64 {
    let w = a - TWO_PI * (a / TWO_PI).floor();
    if w >= TWO_PI { 0.0 } else { w }
}

/// The shortest of the four arc-straight-arc paths from `from` to `to` with turning radius
/// `radius`. `None` only for a degenerate radius.
pub(crate) fn shortest(from: Pose, to: Pose, radius: f64) -> Option<Path> {
    if radius.is_nan() || radius <= 0.0 {
        return None;
    }
    let mut best: Option<Path> = None;
    for s0 in [1.0, -1.0] {
        for s1 in [1.0, -1.0] {
            if let Some(p) = candidate(from, to, radius, s0, s1)
                && best.is_none_or(|b| p.length() < b.length())
            {
                best = Some(p);
            }
        }
    }
    best
}

fn candidate(from: Pose, to: Pose, r: f64, s0: f64, s1: f64) -> Option<Path> {
    let (n0x, n0y) = normal(from.heading);
    let (n1x, n1y) = normal(to.heading);
    let c0 = (from.x + s0 * r * n0x, from.y + s0 * r * n0y);
    let c1 = (to.x + s1 * r * n1x, to.y + s1 * r * n1y);
    let (dx, dy) = (c1.0 - c0.0, c1.1 - c0.1);
    let d = hypot(dx, dy);
    let (theta, straight) = if s0 == s1 {
        // Outer tangent: parallel to the line between the centers.
        (atan2(dy, dx), d)
    } else {
        // Inner tangent: crosses between the circles.
        if d < 2.0 * r {
            return None;
        }
        let straight = (d * d - 4.0 * r * r).max(0.0).sqrt();
        let base = atan2(dy, dx);
        let tilt = asin((2.0 * r / d).min(1.0));
        // The heading whose tangent point on the first circle, run along the straight, lands
        // on the second circle's tangent point.
        let lands = |theta: f64| {
            let (nx, ny) = normal(theta);
            let t0 = (c0.0 - s0 * r * nx, c0.1 - s0 * r * ny);
            let t1 = (t0.0 + straight * cos(theta), t0.1 + straight * sin(theta));
            hypot(t1.0 + s1 * r * nx - c1.0, t1.1 + s1 * r * ny - c1.1)
        };
        let (a, b) = (base + tilt, base - tilt);
        (if lands(a) <= lands(b) { a } else { b }, straight)
    };
    Some(Path {
        first_side: s0,
        first_angle: turn_angle(s0 * (theta - from.heading)),
        straight_heading: wrap_angle(theta),
        straight,
        last_side: s1,
        last_angle: turn_angle(s1 * (to.heading - theta)),
        radius: r,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Walks a path in small steps and returns where it ends.
    fn walk(from: Pose, p: &Path) -> Pose {
        let mut pose = from;
        let ds = 0.01;
        let arc = |side: f64, angle: f64, pose: &mut Pose| {
            let steps = (angle * p.radius / ds).round() as usize;
            for _ in 0..steps {
                let dh = side * angle / steps as f64;
                let mid = pose.heading + 0.5 * dh;
                let len = angle * p.radius / steps as f64;
                pose.x += len * cos(mid);
                pose.y += len * sin(mid);
                pose.heading += dh;
            }
        };
        arc(p.first_side, p.first_angle, &mut pose);
        pose.x += p.straight * cos(p.straight_heading);
        pose.y += p.straight * sin(p.straight_heading);
        pose.heading = p.straight_heading;
        arc(p.last_side, p.last_angle, &mut pose);
        pose
    }

    #[test]
    fn paths_end_at_the_goal() {
        let goals = [
            Pose {
                x: 30.0,
                y: 5.0,
                heading: 0.0,
            },
            Pose {
                x: -20.0,
                y: 0.0,
                heading: 0.0,
            },
            Pose {
                x: 0.0,
                y: 3.0,
                heading: 0.0,
            },
            Pose {
                x: 10.0,
                y: -25.0,
                heading: 2.5,
            },
            Pose {
                x: -5.0,
                y: 40.0,
                heading: -1.2,
            },
        ];
        let start = Pose {
            x: 0.0,
            y: 0.0,
            heading: 0.4,
        };
        for goal in goals {
            let p = shortest(start, goal, 8.0).unwrap();
            let end = walk(start, &p);
            assert!(
                hypot(end.x - goal.x, end.y - goal.y) < 0.05
                    && wrap_angle(end.heading - goal.heading).abs() < 0.01,
                "{goal:?}: ended at {end:?}"
            );
        }
        // Mean curvature: a full window on the first arc is that arc's curvature; a window
        // reaching past a straight into the last arc counts only the part on the arc.
        let p = Path {
            first_side: 1.0,
            first_angle: 1.0,
            straight_heading: 0.0,
            straight: 4.0,
            last_side: -1.0,
            last_angle: 1.0,
            radius: 8.0,
        };
        assert!((p.mean_curvature(5.0) - 1.0 / 8.0).abs() < 1e-12);
        assert!((p.mean_curvature(16.0) - (8.0 - 4.0) / (8.0 * 16.0)).abs() < 1e-12);
        // Straight ahead is just a straight.
        let p = shortest(
            start,
            Pose {
                x: 50.0 * cos(0.4),
                y: 50.0 * sin(0.4),
                heading: 0.4,
            },
            8.0,
        )
        .unwrap();
        assert!((p.length() - 50.0).abs() < 1e-6 && p.first_angle < 1e-9 && p.last_angle < 1e-9);
    }
}
