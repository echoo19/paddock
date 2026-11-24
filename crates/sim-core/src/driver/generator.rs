//! The seeded track generator (version 1): held-out tracks for benchmark mode.
//!
//! A track is a closed polygon of corner vertices, each rounded by a circular fillet, joined
//! by straights, written as Catmull-Rom control points (points along each arc, points along
//! each straight, guard points near the ends of long straights so the spline meets the arcs
//! cleanly). The polygon is star-shaped around the origin (vertices at increasing angles), so
//! it never crosses itself; some vertices are pulled inward, which makes direction changes.
//! Each track draws a style (how its corner radii are distributed), a length, a width, a
//! vertex count, and a driving direction, so tracks vary in length, corner count, and
//! character.
//!
//! The start line goes in the middle of the longest straight with collinear neighbours. A
//! candidate is accepted only if the simulator's own validation passes ([`TrackModel::new`]),
//! the start is at least [`START_CLEARANCE_M`] from every corner, separate parts of the
//! circuit stay [`PART_CLEARANCE_M`] beyond the track width apart, the tightest bend is near
//! [`MIN_FILLET_M`] or wider, and the track has at least [`MIN_CORNERS`] corners turning both
//! ways (no ovals). A rejected candidate is followed by the next draw from the same seeded
//! stream, so the result is a pure function of the seed.

use crate::math::{atan2, cos, hypot, sin, tan};
use crate::rng::Rng;
use crate::track::TrackModel;
use crate::{SimError, Track, TrackGenerator, TrackKind};

/// The generator version recorded in every track it makes.
pub const GENERATOR_VERSION: u32 = 1;
/// Lap length range, m. The upper end keeps every valid design able to finish within the
/// runner's time limit: the slowest legal gearing tops out near 9 m/s.
const LENGTH_RANGE_M: [f64; 2] = [1400.0, 2600.0];
/// Track width range, m: two cars side by side with room to pass.
const WIDTH_RANGE_M: [f64; 2] = [10.0, 14.0];
/// Vertex count range.
const VERTEX_RANGE: [u32; 2] = [6, 13];
/// Tightest fillet radius, m (hairpins every car can take: the longest legal wheelbase turns
/// at about 7.6 m at full lock).
const MIN_FILLET_M: f64 = 14.0;
/// The start line is at least this far from any corner, m (SIM_API.md asks for 30).
const START_CLEARANCE_M: f64 = 40.0;
/// Separate parts of the track stay this far apart beyond one track width, m.
const PART_CLEARANCE_M: f64 = 18.0;
/// Fewest corners a generated track may have (it must also turn both ways).
const MIN_CORNERS: usize = 5;
/// Most turning angle at one vertex, rad (about 150 degrees).
const MAX_TURN_RAD: f64 = 2.6;
/// A fillet's tangent may use at most this share of each adjacent polygon edge.
const TANGENT_SHARE: f64 = 0.45;
/// Candidates tried before giving up (each draw is cheap to reject).
const MAX_ATTEMPTS: usize = 400;

/// Spacing of control points: along arcs at most this angle and this length; along straights
/// at most this length, with a guard point this far from each end of a long straight.
const ARC_STEP_RAD: f64 = 0.26;
const ARC_STEP_M: f64 = 30.0;
const STRAIGHT_STEP_M: f64 = 90.0;
const GUARD_M: f64 = 8.0;
const GUARD_MIN_STRAIGHT_M: f64 = 24.0;

type P = (f64, f64);

/// A corner style: the share of slow, medium, and fast fillets, and their radius ranges.
struct Style {
    weights: [f64; 3],
}

const RADII: [[f64; 2]; 3] = [[MIN_FILLET_M, 35.0], [35.0, 90.0], [90.0, 260.0]];

/// A fillet at one vertex.
struct Fillet {
    tin: P,
    tout: P,
    center: P,
    radius: f64,
    turn: f64,
    /// +1 turning right on screen (clockwise), -1 left.
    side: f64,
}

/// Generates the track for `seed`. Errors only if no candidate passes, which the tests show
/// does not happen for the seeds they cover.
pub fn generate(seed: u32) -> Result<Track, SimError> {
    let mut rng = Rng::new(seed);
    for _ in 0..MAX_ATTEMPTS {
        if let Some(track) = candidate(&mut rng, seed) {
            return Ok(track);
        }
    }
    Err(SimError::internal(format!(
        "generate_track({seed}): no valid track after {MAX_ATTEMPTS} attempts"
    )))
}

fn track_id(seed: u32) -> String {
    format!("gen-{GENERATOR_VERSION}-{seed}")
}

fn candidate(rng: &mut Rng, seed: u32) -> Option<Track> {
    let style = match rng.below(4) {
        0 => Style {
            weights: [0.6, 0.3, 0.1],
        },
        1 => Style {
            weights: [0.15, 0.35, 0.5],
        },
        _ => Style {
            weights: [0.35, 0.4, 0.25],
        },
    };
    let target_length = rng.range(LENGTH_RANGE_M[0], LENGTH_RANGE_M[1]);
    let width = (rng.range(WIDTH_RANGE_M[0], WIDTH_RANGE_M[1]) * 2.0).round() / 2.0;
    let count = (VERTEX_RANGE[0] + rng.below(VERTEX_RANGE[1] - VERTEX_RANGE[0] + 1)) as usize;
    let clockwise = rng.below(2) == 0;

    // Star-shaped polygon: jittered angles, random radii, some vertices pulled inward.
    let mut verts: Vec<P> = Vec::with_capacity(count);
    let two_pi = 2.0 * std::f64::consts::PI;
    let spin = rng.range(0.0, two_pi);
    let stretch = rng.range(0.6, 1.0);
    for k in 0..count {
        let a = spin + two_pi * (k as f64 + rng.range(-0.3, 0.3)) / count as f64;
        let r = if rng.below(4) == 0 {
            rng.range(0.4, 0.65)
        } else {
            rng.range(0.75, 1.0)
        };
        verts.push((r * cos(a), stretch * r * sin(a)));
    }
    if !clockwise {
        verts.reverse();
    }
    // Scale so the polygon is roughly the target length (fillets shorten it a little).
    let perimeter: f64 = (0..count)
        .map(|k| dist(at(&verts, k), at(&verts, k + 1)))
        .sum();
    if perimeter <= 0.0 {
        return None;
    }
    let scale = target_length / perimeter;
    for v in &mut verts {
        *v = (v.0 * scale, v.1 * scale);
    }

    // Fillets.
    let mut fillets: Vec<Fillet> = Vec::with_capacity(count);
    for k in 0..count {
        let prev = at(&verts, k + count - 1);
        let here = at(&verts, k);
        let next = at(&verts, k + 1);
        let din = unit(sub(here, prev))?;
        let dout = unit(sub(next, here))?;
        let cross = din.0 * dout.1 - din.1 * dout.0;
        let dot = (din.0 * dout.0 + din.1 * dout.1).clamp(-1.0, 1.0);
        let turn = atan2(cross.abs(), dot);
        if turn > MAX_TURN_RAD || turn < 0.05 {
            return None;
        }
        let class = pick(rng, &style.weights);
        let [lo, hi] = RADII.get(class).copied().unwrap_or([MIN_FILLET_M, 60.0]);
        let wanted = rng.range(lo, hi);
        let room = TANGENT_SHARE * dist(prev, here).min(dist(here, next));
        let half_tan = tan(turn / 2.0);
        let radius = wanted.min(room / half_tan.max(1e-9));
        if radius < MIN_FILLET_M.max(width / 2.0 + 4.0) {
            return None;
        }
        let t = radius * half_tan;
        let tin = (here.0 - din.0 * t, here.1 - din.1 * t);
        let tout = (here.0 + dout.0 * t, here.1 + dout.1 * t);
        let side = if cross > 0.0 { 1.0 } else { -1.0 };
        // Toward the center: the direction of travel turned 90 degrees toward the turn.
        let normal = (-din.1 * side, din.0 * side);
        let center = (tin.0 + normal.0 * radius, tin.1 + normal.1 * radius);
        fillets.push(Fillet {
            tin,
            tout,
            center,
            radius,
            turn,
            side,
        });
    }

    // The start goes on the longest straight.
    let straight = |k: usize| -> (P, P, f64) {
        let a = fillets.get(k).map_or((0.0, 0.0), |f| f.tout);
        let b = fillets.get((k + 1) % count).map_or((0.0, 0.0), |f| f.tin);
        (a, b, dist(a, b))
    };
    let start_after = (0..count).max_by(|&i, &j| straight(i).2.total_cmp(&straight(j).2))?;
    let (sa, sb, start_len) = straight(start_after);
    if start_len < 2.0 * START_CLEARANCE_M + 40.0 {
        return None;
    }

    // Control points, beginning with the start straight from its midpoint.
    let dir = unit(sub(sb, sa))?;
    let along = |o: f64| (sa.0 + dir.0 * o, sa.1 + dir.1 * o);
    let mid = start_len / 2.0;
    let mut points: Vec<P> = vec![along(mid), along(mid + 30.0)];
    straight_points(&mut points, mid + 30.0, start_len, &along, (false, true));
    for step in 1..=count {
        let k = (start_after + step) % count;
        let f = fillets.get(k)?;
        arc_points(&mut points, f);
        if k == start_after {
            // Back on the start straight: up to the point before the start.
            straight_points(&mut points, 0.0, mid - 30.0, &along, (true, false));
            points.push(along(mid - 30.0));
        } else {
            let (a, b, len) = straight(k);
            let d = unit(sub(b, a))?;
            let on = |o: f64| (a.0 + d.0 * o, a.1 + d.1 * o);
            straight_points(&mut points, 0.0, len, &on, (true, true));
        }
    }
    let control_points: Vec<[f64; 2]> = points
        .iter()
        .map(|p| [(p.0 * 10.0).round() / 10.0, (p.1 * 10.0).round() / 10.0])
        .collect();

    let track = Track {
        id: track_id(seed),
        name: format!("Generated {seed}"),
        kind: TrackKind::Generated,
        description: Some(format!(
            "Held-out track from the seeded generator, version {GENERATOR_VERSION}, seed {seed}."
        )),
        width_m: width,
        control_points,
        default_laps: Some(5),
        generator: Some(TrackGenerator {
            version: GENERATOR_VERSION,
            seed,
        }),
    };
    accept(&track).then_some(track)
}

/// The checks every generated track must pass.
fn accept(track: &Track) -> bool {
    let Ok(model) = TrackModel::new(track) else {
        return false;
    };
    let length = model.length_m();
    if length < LENGTH_RANGE_M[0] * 0.85 || length > LENGTH_RANGE_M[1] * 1.05 {
        return false;
    }
    if model.min_radius_m() < MIN_FILLET_M * 0.7 {
        return false;
    }
    let clear = model.corners().iter().all(|c| {
        [c.start_m, c.end_m]
            .iter()
            .all(|p| p.min(length - p) >= START_CLEARANCE_M)
    });
    if !clear {
        return false;
    }
    // Real character, not an oval: enough corners, and bends both ways.
    let corners = model.corners();
    let rights = corners
        .iter()
        .filter(|c| c.direction == crate::TurnDirection::Right)
        .count();
    if corners.len() < MIN_CORNERS || rights == 0 || rights == corners.len() {
        return false;
    }
    parts_apart(&model)
}

/// Whether separate parts of the circuit (centerline samples far apart along the track but
/// close in a straight line) stay at least one width plus [`PART_CLEARANCE_M`] apart.
fn parts_apart(model: &TrackModel) -> bool {
    let n = model.sample_count();
    let ds = model.ds_m();
    let length = model.length_m();
    let limit = model.width_m() + PART_CLEARANCE_M;
    let pts: Vec<P> = (0..n)
        .map(|i| {
            let p = model.sample(i);
            (p.x, p.y)
        })
        .collect();
    for i in (0..n).step_by(2) {
        let a = at(&pts, i);
        for j in (i + 1..n).step_by(2) {
            let b = at(&pts, j);
            let straight = dist(a, b);
            if straight >= limit {
                continue;
            }
            let mut gap = (j - i) as f64 * ds;
            gap = gap.min(length - gap);
            if gap > 1.5 * straight + 4.0 + limit {
                return false;
            }
        }
    }
    true
}

fn arc_points(points: &mut Vec<P>, f: &Fillet) {
    let a0 = atan2(f.tin.1 - f.center.1, f.tin.0 - f.center.0);
    let arc = f.radius * f.turn;
    let steps = ((f.turn / ARC_STEP_RAD)
        .ceil()
        .max((arc / ARC_STEP_M).ceil()) as usize)
        .max(2);
    for j in 0..=steps {
        let a = a0 + f.side * f.turn * j as f64 / steps as f64;
        points.push((
            f.center.0 + f.radius * cos(a),
            f.center.1 + f.radius * sin(a),
        ));
    }
    let _ = f.tout;
}

/// Points strictly between `from` and `to` along a straight, at most [`STRAIGHT_STEP_M`]
/// apart. On a long straight, a guard point [`GUARD_M`] from each end that meets an arc
/// (`guards`: at `from`, at `to`), so the spline joins the arc cleanly.
fn straight_points(
    points: &mut Vec<P>,
    from: f64,
    to: f64,
    on: &dyn Fn(f64) -> P,
    guards: (bool, bool),
) {
    let len = to - from;
    if len <= GUARD_MIN_STRAIGHT_M {
        return;
    }
    let g0 = if guards.0 { GUARD_M } else { 0.0 };
    let g1 = if guards.1 { GUARD_M } else { 0.0 };
    if guards.0 {
        points.push(on(from + g0));
    }
    let inner = len - g0 - g1;
    let m = (inner / STRAIGHT_STEP_M).ceil().max(1.0) as usize;
    for j in 1..m {
        points.push(on(from + g0 + inner * j as f64 / m as f64));
    }
    if guards.1 {
        points.push(on(to - g1));
    }
}

fn pick(rng: &mut Rng, weights: &[f64; 3]) -> usize {
    let total: f64 = weights.iter().sum();
    let mut x = rng.range(0.0, total);
    for (i, w) in weights.iter().enumerate() {
        if x < *w {
            return i;
        }
        x -= w;
    }
    2
}

fn at(v: &[P], i: usize) -> P {
    let n = v.len().max(1);
    v.get(i % n).copied().unwrap_or((0.0, 0.0))
}

fn sub(a: P, b: P) -> P {
    (a.0 - b.0, a.1 - b.1)
}

fn dist(a: P, b: P) -> f64 {
    hypot(b.0 - a.0, b.1 - a.1)
}

fn unit(v: P) -> Option<P> {
    let l = hypot(v.0, v.1);
    (l > 1e-9).then(|| (v.0 / l, v.1 / l))
}
