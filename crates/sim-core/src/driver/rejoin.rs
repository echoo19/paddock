//! Rejoin paths for recovery: arc-straight-arc (Dubins) paths from the car's pose back to the
//! road and forwards through the next timing gate.
//!
//! A [`Recovery`] searches candidate goals and keeps one [`Route`], re-solving its turns from
//! the car's pose each step (that is the path feedback). It searches again when the car drifts
//! off the route, the route becomes infeasible, or a periodic check finds it no longer crosses
//! the gate or now breaks track limits. Which side of the gate the car is on comes from the
//! gate's ends, never from centerline progress, which wraps and jumps between nearby parts of a
//! track.
//!
//! A right turn (`side` +1) increases the heading; its circle's center is `R` along the
//! right-hand normal `(-sin h, cos h)`.

use super::{NearbyCar, NextGate};
use crate::math::{asin, atan2, cos, hypot, sin, wrap_angle};
use crate::track::TrackModel;

const TWO_PI: f64 = 2.0 * std::f64::consts::PI;

/// Turn radius as a multiple of full lock, and the tightest. A wider turn is used while its
/// path is within this share plus these meters of the tightest one's, so a car late into a turn
/// tightens it rather than give up on a goal.
const TURN_RADIUS_FACTOR: f64 = 1.3;
const TIGHT_RADIUS_FACTOR: f64 = 1.05;
const LATE_LENGTH_SHARE: f64 = 1.1;
const LATE_LENGTH_M: f64 = 3.0;
/// Goals: at least this far from the gate (m), then every turning radius, this many steps
/// before and after it, in this many lanes plus one on the racing line, this far inside the
/// edges beyond half the car's width (m).
const GOAL_FROM_GATE_M: f64 = 3.0;
const GOAL_STEPS: usize = 6;
const GOAL_LANES: usize = 3;
const GOAL_EDGE_M: f64 = 1.0;
/// Path meters per meter a goal sits off the racing line.
const LINE_WEIGHT: f64 = 0.5;
/// Walk spacing against the road, m, and the most where far outside the limits line.
const SAMPLE_M: f64 = 0.5;
const SAMPLE_MAX_M: f64 = 2.0;
/// A path is clean if, once its center is this far inside the track-limits line, it stays at
/// least this far inside, m. The car does not follow the path exactly.
const LIMIT_RETURN_M: f64 = 1.0;
const LIMIT_MARGIN_M: f64 = 0.2;
/// Extra cost per meter of path with a wheel off the road.
const OFF_WEIGHT: f64 = 0.5;
/// Most gate-crossing candidates walked against the road per search, shortest first.
const MAX_ASSESSED: usize = 48;
/// The kept turn combination survives while within this share of the radius of the shortest;
/// the route is dropped when the re-solved path exceeds what was left by this share of the
/// radius plus these meters; and it ends this close to the end of the straight beyond its goal.
const WORD_SWITCH_RADII: f64 = 1.0;
const DRIFT_RADII: f64 = 0.5;
const DRIFT_M: f64 = 2.0;
const DONE_M: f64 = 0.5;
/// Merging onto a goal's line, steer for a point this many turning radii ahead on it.
const MERGE_LEAD_RADII: f64 = 2.0;
/// Re-check interval of the kept route, and least interval between searches, s.
const CHECK_S: f64 = 0.25;
pub(crate) const SEARCH_MIN_S: f64 = 0.1;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Pose {
    pub x: f64,
    pub y: f64,
    pub heading: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Path {
    /// Side (+1 right, -1 left) and angle swept, rad.
    pub first_side: f64,
    pub first_angle: f64,
    /// Heading and length, m.
    pub straight_heading: f64,
    pub straight: f64,
    pub last_side: f64,
    pub last_angle: f64,
    pub radius: f64,
}

impl Path {
    pub fn length(&self) -> f64 {
        self.radius * (self.first_angle + self.last_angle) + self.straight
    }

    /// Mean curvature over the next `window` m (straight on past the end), 1/m, positive right.
    pub fn mean_curvature(&self, window: f64) -> f64 {
        let w = window.max(1e-6);
        let first = (self.first_angle * self.radius).min(w);
        let last_from = self.first_angle * self.radius + self.straight;
        let last = (w - last_from).clamp(0.0, self.last_angle * self.radius);
        (self.first_side * first + self.last_side * last) / (self.radius * w)
    }

    /// Pose `s` m along the path (straight on past the end).
    pub fn pose_at(&self, from: Pose, s: f64) -> Pose {
        let r = self.radius;
        let arc = |p: Pose, side: f64, len: f64| {
            let dh = side * len / r;
            let (nx, ny) = normal(p.heading);
            let (mx, my) = normal(p.heading + dh);
            Pose {
                x: p.x + side * r * (nx - mx),
                y: p.y + side * r * (ny - my),
                heading: p.heading + dh,
            }
        };
        let line = |p: Pose, heading: f64, len: f64| Pose {
            x: p.x + len * cos(heading),
            y: p.y + len * sin(heading),
            heading,
        };
        let s = s.max(0.0);
        let first = self.first_angle * r;
        let p = arc(from, self.first_side, s.min(first));
        if s <= first {
            return p;
        }
        let p = line(p, self.straight_heading, (s - first).min(self.straight));
        let s = s - first - self.straight;
        if s <= 0.0 {
            return p;
        }
        let last = self.last_angle * r;
        let p = arc(p, self.last_side, s.min(last));
        if s <= last {
            return p;
        }
        line(p, p.heading, s - last)
    }

    fn word(&self) -> (f64, f64) {
        (self.first_side, self.last_side)
    }
}

fn normal(h: f64) -> (f64, f64) {
    (-sin(h), cos(h))
}

fn turn_angle(a: f64) -> f64 {
    let w = a - TWO_PI * (a / TWO_PI).floor();
    if w >= TWO_PI { 0.0 } else { w }
}

const WORDS: [(f64, f64); 4] = [(1.0, 1.0), (1.0, -1.0), (-1.0, 1.0), (-1.0, -1.0)];

/// Shortest of the four arc-straight-arc paths. `None` only for a degenerate radius.
#[cfg(test)]
pub(crate) fn shortest(from: Pose, to: Pose, radius: f64) -> Option<Path> {
    WORDS
        .iter()
        .filter_map(|&w| solve(from, to, radius, w))
        .fold(None, |best: Option<Path>, p| {
            if best.is_none_or(|b| p.length() < b.length()) {
                Some(p)
            } else {
                best
            }
        })
}

pub(crate) fn solve(from: Pose, to: Pose, r: f64, (s0, s1): (f64, f64)) -> Option<Path> {
    if r.is_nan() || r <= 0.0 {
        return None;
    }
    let (n0x, n0y) = normal(from.heading);
    let (n1x, n1y) = normal(to.heading);
    let c0 = (from.x + s0 * r * n0x, from.y + s0 * r * n0y);
    let c1 = (to.x + s1 * r * n1x, to.y + s1 * r * n1y);
    let (dx, dy) = (c1.0 - c0.0, c1.1 - c0.1);
    let d = hypot(dx, dy);
    let (theta, straight) = if s0 == s1 {
        (atan2(dy, dx), d)
    } else {
        if d < 2.0 * r {
            return None;
        }
        let straight = (d * d - 4.0 * r * r).max(0.0).sqrt();
        let base = atan2(dy, dx);
        let tilt = asin((2.0 * r / d).min(1.0));
        // The heading whose tangent point on the first circle, run along the straight, lands on the
        // second circle's tangent point.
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

/// The next gate as the recorder sees it: a finite segment, passed forwards from its entry
/// side.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct GateLine {
    left: [f64; 2],
    /// Left-to-right unit vector, and the direction of travel through the gate.
    across: [f64; 2],
    along: [f64; 2],
    span: f64,
}

impl GateLine {
    pub fn of(gate: &NextGate) -> Option<GateLine> {
        let (dx, dy) = (gate.right[0] - gate.left[0], gate.right[1] - gate.left[1]);
        let span = hypot(dx, dy);
        if span.is_nan() || span <= 1e-6 {
            return None;
        }
        let across = [dx / span, dy / span];
        Some(GateLine {
            left: gate.left,
            across,
            along: [across[1], -across[0]],
            span,
        })
    }

    /// Negative on the entry side, m.
    pub fn along(&self, x: f64, y: f64) -> f64 {
        (x - self.left[0]) * self.along[0] + (y - self.left[1]) * self.along[1]
    }

    fn across(&self, x: f64, y: f64) -> f64 {
        (x - self.left[0]) * self.across[0] + (y - self.left[1]) * self.across[1]
    }

    /// Whether `path`, then `extension` m straight on, passes the gate by the recorder's rule:
    /// entry side to exit side between the ends. Exact: each primitive is intersected with the
    /// gate's line in order.
    pub fn crossed_by(&self, from: Pose, path: &Path, extension: f64) -> bool {
        let r = path.radius;
        let first = path.first_angle * r;
        let p1 = path.pose_at(from, first);
        let p2 = path.pose_at(from, first + path.straight);
        let p3 = path.pose_at(from, path.length());
        let mut side = if self.along(from.x, from.y) > 0.0 {
            1.0
        } else {
            -1.0
        };
        let mut crossed = false;
        let mut visit = |x: f64, y: f64, forwards: bool| {
            if !crossed && forwards && side < 0.0 {
                let at = self.across(x, y);
                crossed = (-1e-9..=self.span + 1e-9).contains(&at);
            }
            side = if forwards { 1.0 } else { -1.0 };
        };
        self.arc_crossings(from, path.first_side, path.first_angle, r, &mut visit);
        self.straight_crossing(p1, path.straight_heading, path.straight, &mut visit);
        self.arc_crossings(p2, path.last_side, path.last_angle, r, &mut visit);
        self.straight_crossing(p3, p3.heading, extension.max(0.0), &mut visit);
        crossed
    }

    fn straight_crossing(
        &self,
        p: Pose,
        heading: f64,
        length: f64,
        visit: &mut impl FnMut(f64, f64, bool),
    ) {
        let rate = cos(heading) * self.along[0] + sin(heading) * self.along[1];
        if rate.abs() < 1e-12 {
            return;
        }
        let l = -self.along(p.x, p.y) / rate;
        if l > 0.0 && l <= length {
            visit(p.x + l * cos(heading), p.y + l * sin(heading), rate > 0.0);
        }
    }

    /// Points are `center + r (cos phi, sin phi)` with `phi = heading - side pi/2 + side u`,
    /// `u` in `[0, angle]`; the distance beyond the line is `a_c + r cos(phi - tau)`.
    fn arc_crossings(
        &self,
        p: Pose,
        side: f64,
        angle: f64,
        r: f64,
        visit: &mut impl FnMut(f64, f64, bool),
    ) {
        if angle <= 0.0 || r <= 0.0 {
            return;
        }
        let (nx, ny) = normal(p.heading);
        let (cx, cy) = (p.x + side * r * nx, p.y + side * r * ny);
        let k = -self.along(cx, cy) / r;
        if k.abs() >= 1.0 {
            return;
        }
        let tau = atan2(self.along[1], self.along[0]);
        let half = std::f64::consts::FRAC_PI_2;
        let phi0 = p.heading - side * half;
        let root = half - asin(k);
        let mut hits = [tau + root, tau - root].map(|phi| {
            let u = turn_angle(side * (phi - phi0));
            (u, phi)
        });
        if hits[1].0 < hits[0].0 {
            hits.swap(0, 1);
        }
        for (u, phi) in hits {
            if u > 0.0 && u <= angle {
                let forwards = -side * sin(phi - tau) > 0.0;
                visit(cx + r * cos(phi), cy + r * sin(phi), forwards);
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Assessment {
    pub crosses: bool,
    /// Center never beyond the track-limits line once back inside it.
    pub clean: bool,
    pub off_m: f64,
    /// Farthest the center gets from the centerline once back inside the limits line, m.
    pub max_distance: f64,
}

impl Assessment {
    /// Crossing first, then clean.
    fn rank(&self) -> u8 {
        match (self.crosses, self.clean) {
            (true, true) => 0,
            (true, false) => 1,
            _ => 2,
        }
    }
}

/// A pose on the road to steer to, then drive straight on from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Goal {
    pub pose: Pose,
    /// Straight beyond it that crosses the gate, m (0 past the gate).
    pub extension: f64,
    /// Cost of sitting off the racing line, m.
    pub bias: f64,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Context<'a> {
    pub track: &'a TrackModel,
    pub gate: NextGate,
    pub line: GateLine,
    /// Hint for projecting path samples, m.
    pub s_hint: f64,
    /// Half the road width, and the track-limits line (all four wheels off beyond it), m.
    pub half_road: f64,
    pub limit: f64,
    /// Half track width, and the farther axle from the CG, m.
    pub half_track: f64,
    pub half_length: f64,
    /// Widest first: comfortable, between, tightest, m.
    pub radii: [f64; 3],
    /// Racing line offset per centerline sample, and the spacing, m.
    pub line_offset: &'a [f64],
    pub line_ds: f64,
    pub nearby: &'a [NearbyCar],
}

impl<'a> Context<'a> {
    /// `None` for a degenerate gate.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        track: &'a TrackModel,
        gate: NextGate,
        s_hint: f64,
        half_track: f64,
        half_length: f64,
        full_lock: f64,
        (line_offset, line_ds): (&'a [f64], f64),
        nearby: &'a [NearbyCar],
    ) -> Option<Context<'a>> {
        let comfortable = TURN_RADIUS_FACTOR * full_lock;
        let tightest = TIGHT_RADIUS_FACTOR * full_lock;
        Some(Context {
            track,
            gate,
            line: GateLine::of(&gate)?,
            s_hint,
            half_road: 0.5 * track.width_m(),
            limit: 0.5 * track.width_m() + half_track,
            half_track,
            half_length,
            radii: [comfortable, 0.5 * (comfortable + tightest), tightest],
            line_offset,
            line_ds,
            nearby,
        })
    }

    pub fn radius(&self) -> f64 {
        self.radii[0]
    }

    pub fn assess(&self, from: Pose, path: &Path, extension: f64) -> Assessment {
        let total = path.length() + extension.max(0.0);
        let unusable = Assessment {
            crosses: false,
            clean: false,
            off_m: f64::INFINITY,
            max_distance: f64::INFINITY,
        };
        if !total.is_finite() || !from.x.is_finite() || !from.y.is_finite() {
            return unusable;
        }
        let crosses = self.line.crossed_by(from, path, extension);
        let mut s_hint = self.s_hint;
        let mut inside = false;
        let mut max_distance: f64 = 0.0;
        let mut off_m = 0.0;
        let mut s = 0.0;
        let mut step = 0.0;
        loop {
            let p = path.pose_at(from, s);
            let proj = self.track.project_near(p.x, p.y, s_hint);
            s_hint = proj.s_m;
            let d = proj.distance_m;
            if s == 0.0 && d <= self.limit {
                inside = true;
            }
            if d <= self.limit - LIMIT_RETURN_M {
                inside = true;
            }
            if inside {
                max_distance = max_distance.max(d);
            }
            let rel = p.heading - self.track.point_at(proj.s_m).heading;
            let reach = self.half_track * cos(rel).abs() + self.half_length * sin(rel).abs();
            let wheel_off = d + reach > self.half_road;
            if wheel_off {
                off_m += step;
            }
            if s >= total - 1e-9 {
                break;
            }
            // Far outside the limits line no sample in between can be inside it.
            step = (d - self.limit).clamp(SAMPLE_M, SAMPLE_MAX_M);
            step = step.min(total - s);
            s += step;
        }
        Assessment {
            crosses,
            clean: max_distance <= self.limit - LIMIT_MARGIN_M,
            off_m,
            max_distance,
        }
    }

    /// Hook for traffic checks on a rejoin path. Accepts every path.
    pub fn traffic_allows(&self, from: Pose, path: &Path, extension: f64) -> bool {
        let _ = (from, path, extension, self.nearby);
        true
    }

    /// m, 0 without a line.
    fn line_at(&self, s: f64) -> f64 {
        let n = self.line_offset.len();
        if n == 0 || self.line_ds.is_nan() || self.line_ds <= 0.0 {
            return 0.0;
        }
        let f = self.track.wrap_s(s) / self.line_ds;
        let i = (f.floor().max(0.0) as usize) % n;
        let u = f - f.floor();
        let a = self.line_offset.get(i).copied().unwrap_or(0.0);
        let b = self.line_offset.get((i + 1) % n).copied().unwrap_or(a);
        a + (b - a) * u
    }

    /// Before the gate (then straight through it) and past it, across the road and on the racing
    /// line.
    fn goals(&self) -> impl Iterator<Item = Goal> + '_ {
        let lane_half = (self.half_road - self.half_track - GOAL_EDGE_M).max(0.0);
        let spacing = self.radius();
        let lanes = GOAL_LANES + 1;
        (0..2 * GOAL_STEPS * lanes).map(move |k| {
            let before = k >= GOAL_STEPS * lanes;
            let k = k % (GOAL_STEPS * lanes);
            let step = GOAL_FROM_GATE_M + spacing * (k / lanes) as f64;
            let s = self.gate.s_m + if before { -step } else { step };
            let line = self.line_at(s).clamp(-lane_half, lane_half);
            let offset = match k % lanes {
                GOAL_LANES => line,
                lane => (lane as f64 / (GOAL_LANES - 1) as f64 * 2.0 - 1.0) * lane_half,
            };
            let c = self.track.point_at(s);
            Goal {
                pose: Pose {
                    x: c.x - offset * sin(c.heading),
                    y: c.y + offset * cos(c.heading),
                    heading: c.heading,
                },
                extension: if before { step + GOAL_FROM_GATE_M } else { 0.0 },
                bias: LINE_WEIGHT * (offset - line).abs(),
            }
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Holds,
    /// Driven to the end of its straight.
    Ends,
    /// Infeasible, drifted from, or failing its periodic check.
    Lost,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Route {
    pub gate: usize,
    pub goal: Pose,
    /// m, 0 for a goal past the gate.
    pub extension: f64,
    bias: f64,
    pub radius: f64,
    /// The latest solution from the car's pose that held.
    pub path: Path,
    pub assessment: Assessment,
    /// Length when planned or when the goal last moved, and distance driven since, m.
    planned_m: f64,
    driven_m: f64,
    last_xy: (f64, f64),
    /// Latched once the approach is nearly driven.
    merging: bool,
    checked_t: f64,
}

impl Route {
    fn new(
        gate: usize,
        from: Pose,
        goal: Goal,
        path: Path,
        assessment: Assessment,
        t: f64,
    ) -> Route {
        Route {
            gate,
            goal: goal.pose,
            extension: goal.extension,
            bias: goal.bias,
            radius: path.radius,
            path,
            assessment,
            planned_m: path.length(),
            driven_m: 0.0,
            last_xy: (from.x, from.y),
            merging: false,
            checked_t: t,
        }
    }

    /// Re-solves the route from the car's pose. Near the goal's line the target becomes a point
    /// [`MERGE_LEAD_RADII`] ahead on that line, so a car arriving a little to one side merges
    /// instead of looping back to hit the goal exactly.
    fn follow(&mut self, ctx: &Context<'_>, from: Pose, t: f64) -> Step {
        self.driven_m += hypot(from.x - self.last_xy.0, from.y - self.last_xy.1);
        self.last_xy = (from.x, from.y);
        let (c, s) = (cos(self.goal.heading), sin(self.goal.heading));
        let beyond = (from.x - self.goal.x) * c + (from.y - self.goal.y) * s;
        let aside = (from.y - self.goal.y) * c - (from.x - self.goal.x) * s;
        let r = self.radius;
        let lead = MERGE_LEAD_RADII * r;
        let to_end = self.extension - beyond;
        self.merging = self.merging
            || (aside.abs() < r && beyond > -lead && self.planned_m - self.driven_m < lead);
        let merging = self.merging;
        if merging && to_end <= DONE_M {
            return Step::Ends;
        }
        let along = if merging {
            (beyond + lead).clamp(0.0, self.extension)
        } else {
            0.0
        };
        let target = Pose {
            x: self.goal.x + along * c,
            y: self.goal.y + along * s,
            heading: self.goal.heading,
        };
        let solutions = WORDS.map(|w| solve(from, target, r, w));
        let Some(shortest) = solutions
            .iter()
            .flatten()
            .map(Path::length)
            .min_by(f64::total_cmp)
        else {
            return Step::Lost;
        };
        let kept = solutions
            .iter()
            .flatten()
            .find(|p| p.word() == self.path.word())
            .filter(|p| p.length() <= shortest + WORD_SWITCH_RADII * r)
            .copied();
        let Some(path) = kept.or_else(|| {
            solutions
                .iter()
                .flatten()
                .find(|p| p.length() <= shortest)
                .copied()
        }) else {
            return Step::Lost;
        };
        // Drifted off. Near the end that only means the car is beside it, and the route is done.
        let expected = if merging {
            (along - beyond).max(0.0)
        } else {
            self.planned_m - self.driven_m
        };
        if path.length() > expected + DRIFT_RADII * r + DRIFT_M {
            return if merging && to_end < lead {
                Step::Ends
            } else {
                Step::Lost
            };
        }
        self.path = path;
        if t - self.checked_t >= CHECK_S {
            self.checked_t = t;
            let now = ctx.assess(from, &path, self.extension - along);
            let was_clean = self.assessment.clean;
            self.assessment = now;
            if !now.crosses || (was_clean && !now.clean) {
                return Step::Lost;
            }
        }
        Step::Holds
    }

    /// Path plus the straight beyond it, m.
    fn cost(&self) -> f64 {
        self.path.length() + self.extension + self.bias + OFF_WEIGHT * self.assessment.off_m
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct Recovery {
    pub route: Option<Route>,
    searched_t: Option<f64>,
}

impl Recovery {
    /// The kept route re-solved, or a new one. Between searches the car steers by the last path
    /// that held.
    pub fn path(&mut self, ctx: &Context<'_>, from: Pose, t: f64) -> Option<Path> {
        if self.route.is_some_and(|r| r.gate != ctx.gate.index) {
            self.route = None;
        }
        let holds = match self.route.as_mut() {
            Some(route) => route.follow(ctx, from, t) == Step::Holds,
            None => false,
        };
        let may_search = self.searched_t.is_none_or(|s| t - s >= SEARCH_MIN_S);
        if !holds && may_search {
            self.searched_t = Some(t);
            if let Some(found) = Recovery::search(ctx, from, t) {
                self.route = Some(found);
            }
        }
        self.route.map(|r| r.path)
    }

    pub fn clear(&mut self) {
        self.route = None;
    }

    /// Crossing the gate forwards first, then clean of track limits, then shortest with meters
    /// off the road counted extra.
    pub fn search(ctx: &Context<'_>, from: Pose, t: f64) -> Option<Route> {
        let mut best: Option<Route> = None;
        let mut fallback: Option<(Goal, Path)> = None;
        let mut assessed = 0;
        for (lower, goal, path) in Recovery::candidates(ctx, from) {
            if let Some(b) = &best
                && b.assessment.rank() == 0
                && lower >= b.cost()
            {
                break;
            }
            // The exact crossing test is cheap; only crossing paths are walked against the road.
            if !ctx.line.crossed_by(from, &path, goal.extension) {
                fallback = fallback.or(Some((goal, path)));
                continue;
            }
            if !ctx.traffic_allows(from, &path, goal.extension) {
                continue;
            }
            if assessed >= MAX_ASSESSED {
                break;
            }
            assessed += 1;
            let assessment = ctx.assess(from, &path, goal.extension);
            let route = Route::new(ctx.gate.index, from, goal, path, assessment, t);
            let better = best.is_none_or(|b| {
                (route.assessment.rank(), route.cost()) < (b.assessment.rank(), b.cost())
            });
            if better {
                best = Some(route);
            }
        }
        // Nothing crosses: head for the road until the car's pose allows a crossing path.
        best.or_else(|| {
            fallback.map(|(goal, path)| {
                let assessment = ctx.assess(from, &path, goal.extension);
                Route::new(ctx.gate.index, from, goal, path, assessment, t)
            })
        })
    }

    /// Shortest first, one per goal and turn combination, at the widest radius not much longer
    /// than the tightest. The cost is a lower bound: length plus straight plus goal bias.
    pub fn candidates(ctx: &Context<'_>, from: Pose) -> Vec<(f64, Goal, Path)> {
        let [comfortable, middle, tightest] = ctx.radii;
        let mut candidates: Vec<(f64, Goal, Path)> = Vec::new();
        for goal in ctx.goals() {
            for w in WORDS {
                let Some(tight) = solve(from, goal.pose, tightest, w) else {
                    continue;
                };
                let late = LATE_LENGTH_SHARE * tight.length() + LATE_LENGTH_M;
                let path = [comfortable, middle]
                    .iter()
                    .filter_map(|&r| solve(from, goal.pose, r, w))
                    .find(|p| p.length() <= late)
                    .unwrap_or(tight);
                candidates.push((path.length() + goal.extension + goal.bias, goal, path));
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        candidates
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            let at = p.pose_at(start, p.length());
            assert!(
                hypot(at.x - end.x, at.y - end.y) < 0.05
                    && wrap_angle(at.heading - end.heading).abs() < 0.01,
                "{goal:?}: pose_at gave {at:?}, walk {end:?}"
            );
            let on = p.pose_at(start, p.length() + 2.0);
            assert!(
                hypot(
                    on.x - at.x - 2.0 * cos(at.heading),
                    on.y - at.y - 2.0 * sin(at.heading)
                ) < 1e-9
            );
            for w in WORDS {
                if let Some(q) = solve(start, goal, 8.0, w) {
                    let e = q.pose_at(start, q.length());
                    assert!(hypot(e.x - goal.x, e.y - goal.y) < 0.05, "{goal:?} {w:?}");
                }
            }
        }
        // A full window on the first arc is its curvature; past a straight only the arc part
        // counts.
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

    #[test]
    fn the_exact_crossing_agrees_with_the_recorders_rule() {
        // Random paths and gates: the analytic test against a fine walk judged by the recorder's
        // own crossing function.
        let mut rng = crate::rng::Rng::new(5);
        let (mut crossed, mut missed) = (0, 0);
        for _ in 0..1000 {
            let center = [rng.range(-20.0, 20.0), rng.range(-20.0, 20.0)];
            let h = rng.range(-3.2, 3.2);
            let tangent = [cos(h), sin(h)];
            let n = [-tangent[1], tangent[0]];
            let (l, r) = (rng.range(2.0, 15.0), rng.range(2.0, 15.0));
            let gate = crate::track::Gate {
                s_m: 0.0,
                center,
                left: [center[0] - l * n[0], center[1] - l * n[1]],
                right: [center[0] + r * n[0], center[1] + r * n[1]],
                tangent,
                kind: crate::track::GateKind::Checkpoint,
            };
            let next = NextGate {
                index: 0,
                s_m: 0.0,
                left: gate.left,
                right: gate.right,
                side: crate::replay::GateSide::Behind,
            };
            let line = GateLine::of(&next).unwrap();
            let from = Pose {
                x: rng.range(-30.0, 30.0),
                y: rng.range(-30.0, 30.0),
                heading: rng.range(-3.2, 3.2),
            };
            let to = Pose {
                x: rng.range(-30.0, 30.0),
                y: rng.range(-30.0, 30.0),
                heading: rng.range(-3.2, 3.2),
            };
            let w = WORDS[rng.below(4) as usize];
            let Some(path) = solve(from, to, rng.range(4.0, 12.0), w) else {
                continue;
            };
            let extension = rng.range(0.0, 20.0);
            let exact = line.crossed_by(from, &path, extension);
            let total = path.length() + extension;
            let mut prev = from;
            let mut side = if line.along(from.x, from.y) > 0.0 {
                1.0
            } else {
                -1.0
            };
            let mut walked = false;
            let steps = (total / 0.005).ceil() as usize;
            for k in 1..=steps {
                let p = path.pose_at(from, total * k as f64 / steps as f64);
                if crate::replay::gate_crossing(&gate, [prev.x, prev.y], [p.x, p.y], side).is_some()
                {
                    walked = true;
                    break;
                }
                let a = line.along(p.x, p.y);
                if a != 0.0 {
                    side = a.signum();
                }
                prev = p;
            }
            // A crossing within a few millimeters of a gate end can go either way.
            if exact != walked {
                let near_end = (0..=1000).any(|k| {
                    let p = path.pose_at(from, total * k as f64 / 1000.0);
                    let d = |e: [f64; 2]| hypot(p.x - e[0], p.y - e[1]);
                    d(gate.left).min(d(gate.right)) < 0.05
                });
                assert!(
                    near_end,
                    "{from:?} {path:?} ext {extension}: {exact} vs {walked}"
                );
            }
            if walked {
                crossed += 1;
            } else {
                missed += 1;
            }
        }
        assert!(crossed > 100 && missed > 100, "{crossed} {missed}");
    }

    #[test]
    fn the_gate_line_uses_the_gates_own_ends() {
        // Heading +x: left end above (y smaller), right end below.
        let gate = NextGate {
            index: 3,
            s_m: 30.0,
            left: [30.0, -6.0],
            right: [30.0, 15.0],
            side: crate::replay::GateSide::Behind,
        };
        let line = GateLine::of(&gate).unwrap();
        assert!((line.along(25.0, 0.0) + 5.0).abs() < 1e-12);
        assert!((line.along(32.0, 40.0) - 2.0).abs() < 1e-12);
        assert!((line.across(30.0, 0.0) - 6.0).abs() < 1e-12);
        assert!(GateLine::of(&NextGate::default()).is_none());
    }
}
