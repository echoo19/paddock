//! Timing gates: finite line segments across the track, passed in order (PHYSICS.md section 10).

use crate::Point;
use crate::math::hypot;

use super::TrackModel;

/// Target spacing between gates, m.
pub const GATE_SPACING_M: f64 = 10.0;
/// A gate reaches this far past the inside edge (less where the bend is tight), m.
pub const GATE_INSIDE_TOLERANCE_M: f64 = 2.0;
/// A gate reaches this far past the outside edge, m.
pub const GATE_RUN_OFF_M: f64 = 10.0;
/// Gates stop this far short of another part of the track's surface, m.
const GATE_CLEARANCE_M: f64 = 0.25;
/// Gates stop this far short of another gate they would otherwise cross, m.
const GATE_GAP_M: f64 = 0.05;

/// What a gate marks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateKind {
    /// The start/finish line (gate 0).
    Start,
    /// The start of sector 2 or 3.
    Sector(u8),
    /// An ordinary checkpoint.
    Checkpoint,
}

/// One timing gate.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gate {
    /// Distance along the centerline of the gate's center, m.
    pub s_m: f64,
    /// The gate's center, on the centerline.
    pub center: Point,
    /// End on the left of the direction of travel, and end on the right.
    pub left: Point,
    pub right: Point,
    /// Unit direction of travel at the gate.
    pub tangent: Point,
    pub kind: GateKind,
}

/// Where a moving point crosses a gate: the fraction along the step, if it crosses the finite
/// segment in the forward direction.
pub fn forward_crossing(gate: &Gate, from: Point, to: Point) -> Option<f64> {
    let (dx, dy) = (to[0] - from[0], to[1] - from[1]);
    if dx * gate.tangent[0] + dy * gate.tangent[1] <= 0.0 {
        return None;
    }
    let (ex, ey) = (gate.right[0] - gate.left[0], gate.right[1] - gate.left[1]);
    let denom = dx * ey - dy * ex;
    if denom == 0.0 {
        return None;
    }
    let (wx, wy) = (gate.left[0] - from[0], gate.left[1] - from[1]);
    // from + u (to - from) = left + v (right - left)
    let u = (wx * ey - wy * ex) / denom;
    let v = (wx * dy - wy * dx) / denom;
    ((0.0..=1.0).contains(&u) && (0.0..=1.0).contains(&v)).then_some(u)
}

/// Builds the gates of a track: about every 10 m, always at 0 and the two sector starts.
pub(crate) fn build(model: &TrackModel) -> Vec<Gate> {
    let length = model.length_m();
    let width = model.width_m();
    let half = width / 2.0;
    let count = ((length / GATE_SPACING_M).round() as usize).max(3);
    let mut positions: Vec<(f64, GateKind)> = (0..count)
        .map(|k| {
            let s = length * k as f64 / count as f64;
            (
                s,
                if k == 0 {
                    GateKind::Start
                } else {
                    GateKind::Checkpoint
                },
            )
        })
        .collect();
    // Move the nearest checkpoint onto each sector start.
    for (sector, s) in [
        (2u8, model.sector_starts_m()[1]),
        (3u8, model.sector_starts_m()[2]),
    ] {
        let nearest = (1..count)
            .min_by(|&a, &b| {
                let da = (positions.get(a).map_or(0.0, |p| p.0) - s).abs();
                let db = (positions.get(b).map_or(0.0, |p| p.0) - s).abs();
                da.total_cmp(&db)
            })
            .unwrap_or(1);
        if let Some(slot) = positions.get_mut(nearest) {
            *slot = (s, GateKind::Sector(sector));
        }
    }
    positions.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Initial extents: inside a little past the edge, outside to the run-off.
    let mut gates: Vec<(Gate, f64, f64)> = positions
        .iter()
        .map(|&(s, kind)| {
            let p = model.point_at(s);
            let (sin_h, cos_h) = (crate::math::sin(p.heading), crate::math::cos(p.heading));
            let radius = if p.curvature.abs() > 1e-12 {
                1.0 / p.curvature.abs()
            } else {
                f64::INFINITY
            };
            let inside = half + GATE_INSIDE_TOLERANCE_M.min(0.5 * (radius - half).max(0.0));
            let outside = half + GATE_RUN_OFF_M;
            // Right is the inside of a right-hand (positive curvature) bend.
            let (right_ext, left_ext) = if p.curvature > 0.0 {
                (inside, outside)
            } else if p.curvature < 0.0 {
                (outside, inside)
            } else {
                (inside, inside)
            };
            let gate = Gate {
                s_m: s,
                center: [p.x, p.y],
                left: [0.0, 0.0],
                right: [0.0, 0.0],
                tangent: [cos_h, sin_h],
                kind,
            };
            (gate, left_ext, right_ext)
        })
        .collect();

    clip_against_other_parts(model, &mut gates, half);
    for (gate, left, right) in &mut gates {
        place(gate, *left, *right);
    }
    clip_crossing_gates(&mut gates, half);
    gates.into_iter().map(|(g, _, _)| g).collect()
}

/// The right-hand normal at a gate (heading turned 90 degrees clockwise on screen).
fn normal(gate: &Gate) -> Point {
    [-gate.tangent[1], gate.tangent[0]]
}

fn place(gate: &mut Gate, left: f64, right: f64) {
    let n = normal(gate);
    gate.left = [gate.center[0] - left * n[0], gate.center[1] - left * n[1]];
    gate.right = [gate.center[0] + right * n[0], gate.center[1] + right * n[1]];
}

/// Shortens each side of each gate so it stops short of any other part of the track: a
/// centerline sample whose distance along the track is much longer than the straight line to
/// it (more than 1.5 times plus 4 m). The gate stops half way between its own edge and the
/// other part's surface, but never inside its own track width.
fn clip_against_other_parts(model: &TrackModel, gates: &mut [(Gate, f64, f64)], half: f64) {
    let length = model.length_m();
    let reach = half + GATE_RUN_OFF_M + half + GATE_CLEARANCE_M;
    let samples = model.sample_count();
    // A coarse grid over the centerline samples.
    let cell = reach.max(4.0);
    let points: Vec<(f64, f64, f64)> = (0..samples)
        .map(|i| {
            let p = model.sample(i);
            (p.x, p.y, i as f64 * model.ds_m())
        })
        .collect();
    let (min_x, min_y) = points
        .iter()
        .fold((f64::INFINITY, f64::INFINITY), |(a, b), p| {
            (a.min(p.0), b.min(p.1))
        });
    let key = |x: f64, y: f64| {
        (
            ((x - min_x) / cell).floor() as i64,
            ((y - min_y) / cell).floor() as i64,
        )
    };
    let mut grid: std::collections::BTreeMap<(i64, i64), Vec<usize>> = Default::default();
    for (i, p) in points.iter().enumerate() {
        grid.entry(key(p.0, p.1)).or_default().push(i);
    }
    let radius = half + GATE_CLEARANCE_M;
    for (gate, left, right) in gates.iter_mut() {
        let n = normal(gate);
        let (cx, cy) = (gate.center[0], gate.center[1]);
        let (kx, ky) = key(cx, cy);
        for gx in kx - 1..=kx + 1 {
            for gy in ky - 1..=ky + 1 {
                let Some(list) = grid.get(&(gx, gy)) else {
                    continue;
                };
                for &i in list {
                    let Some(&(qx, qy, qs)) = points.get(i) else {
                        continue;
                    };
                    let straight = hypot(qx - cx, qy - cy);
                    let mut along_track = (qs - gate.s_m).abs();
                    along_track = along_track.min(length - along_track);
                    if along_track <= 1.5 * straight + 4.0 {
                        continue; // the same stretch of track
                    }
                    let along = (qx - cx) * n[0] + (qy - cy) * n[1];
                    let perp = ((qx - cx) * n[1] - (qy - cy) * n[0]).abs();
                    if perp >= radius {
                        continue;
                    }
                    let to_surface = along.abs() - (radius * radius - perp * perp).sqrt();
                    let limit = (half + (to_surface - half) / 2.0).max(half);
                    if along > 0.0 {
                        *right = right.min(limit);
                    } else {
                        *left = left.min(limit);
                    }
                }
            }
        }
    }
}

/// Shortens gates that cross another gate, on the side where they cross, to stop just short
/// of the crossing (never inside the track width). Repeats until no two gates cross.
fn clip_crossing_gates(gates: &mut [(Gate, f64, f64)], half: f64) {
    let count = gates.len();
    // Only gates whose centers are within two gate lengths can cross.
    let cell = gates.iter().map(|(_, l, r)| l + r).fold(1.0_f64, f64::max);
    let key = |g: &Gate| {
        (
            (g.center[0] / cell).floor() as i64,
            (g.center[1] / cell).floor() as i64,
        )
    };
    let mut grid: std::collections::BTreeMap<(i64, i64), Vec<usize>> = Default::default();
    for (i, (g, _, _)) in gates.iter().enumerate() {
        grid.entry(key(g)).or_default().push(i);
    }
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for i in 0..count {
        let Some((g, _, _)) = gates.get(i) else {
            continue;
        };
        let (kx, ky) = key(g);
        for gx in kx - 1..=kx + 1 {
            for gy in ky - 1..=ky + 1 {
                for &j in grid.get(&(gx, gy)).map_or(&[][..], Vec::as_slice) {
                    if j > i {
                        pairs.push((i, j));
                    }
                }
            }
        }
    }
    for _pass in 0..8 {
        let mut changed = false;
        for &(i, j) in &pairs {
            let (Some(a), Some(b)) = (gates.get(i).map(|g| g.0), gates.get(j).map(|g| g.0)) else {
                continue;
            };
            let Some((ta, tb)) = segment_intersection(a.left, a.right, b.left, b.right) else {
                continue;
            };
            for (index, gate, t) in [(i, a, ta), (j, b, tb)] {
                let len = hypot(gate.right[0] - gate.left[0], gate.right[1] - gate.left[1]);
                let Some(entry) = gates.get_mut(index) else {
                    continue;
                };
                let from_left = t * len;
                let left_ext = entry.1;
                if from_left < left_ext {
                    // The crossing is on the left side.
                    entry.1 = (left_ext - from_left - GATE_GAP_M).max(half);
                } else {
                    entry.2 = (from_left - left_ext - GATE_GAP_M).max(half);
                }
                let (l, r) = (entry.1, entry.2);
                place(&mut entry.0, l, r);
            }
            changed = true;
        }
        if !changed {
            break;
        }
    }
}

/// Parameters along both segments where they intersect, if they do.
pub(crate) fn segment_intersection(
    a0: Point,
    a1: Point,
    b0: Point,
    b1: Point,
) -> Option<(f64, f64)> {
    let (dx, dy) = (a1[0] - a0[0], a1[1] - a0[1]);
    let (ex, ey) = (b1[0] - b0[0], b1[1] - b0[1]);
    let denom = dx * ey - dy * ex;
    if denom == 0.0 {
        return None;
    }
    let (wx, wy) = (b0[0] - a0[0], b0[1] - a0[1]);
    let t = (wx * ey - wy * ex) / denom;
    let u = (wx * dy - wy * dx) / denom;
    ((0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u)).then_some((t, u))
}
