//! Track geometry: derivation from a [`Track`] and fast projection onto the centerline.
//!
//! [`TrackModel::new`] builds a closed centripetal Catmull-Rom spline through the control
//! points, resamples it at an even spacing near [`TARGET_DS_M`], and derives edges, signed
//! curvature, sectors, and corners. [`TrackModel::project`] and [`TrackModel::project_near`]
//! map a world position to distance along the centerline and signed lateral offset, which lap
//! timing, off-track detection, and the driver build on.
//!
//! The model keeps full-precision samples for the simulation. [`TrackModel::geometry`] is the
//! published JSON form, with positions rounded to millimeters.

pub mod gates;
mod spline;

pub use gates::{Gate, GateKind};

use crate::math::{cos, round_to, sin, wrap_angle};
use crate::{
    Bounds, Corner, Point, Pose, SimError, Track, TrackGeometry, TrackKind, TurnDirection,
};

/// Target spacing of the resampled centerline, meters.
pub const TARGET_DS_M: f64 = 2.0;
/// Curvature above this (radius under 200 m) counts as cornering.
const CORNER_KAPPA: f64 = 1.0 / 200.0;
/// Cornering runs this close together in the same direction merge into one corner, meters.
const CORNER_MERGE_M: f64 = 12.0;
/// Runs that turn less than this are kinks, not corners, degrees.
const CORNER_MIN_ANGLE_DEG: f64 = 12.0;
/// Consecutive control points must be at least this far apart, meters.
const MIN_POINT_SPACING_M: f64 = 1.0;
/// Fewest samples a track may have.
const MIN_SAMPLES: usize = 8;
/// Track width limits from `track.schema.json`.
const WIDTH_RANGE: [f64; 2] = [8.0, 20.0];
/// Most control points a track may have.
pub const MAX_CONTROL_POINTS: usize = 500;
/// Largest control point coordinate magnitude, meters.
pub const MAX_COORDINATE_M: f64 = 20_000.0;
/// Longest lap, meters.
pub const MAX_LENGTH_M: f64 = 20_000.0;
/// The centerline radius must exceed half the track width by this much, meters.
pub const RADIUS_MARGIN_M: f64 = 1.0;
/// Non-adjacent edge segments closer than this (m) touch: the track overlaps itself.
const EDGE_CONTACT_M: f64 = 0.05;
/// [`TrackModel::project_near`] searches this many samples either side of the hint.
const LOCAL_WINDOW: usize = 6;

/// A point on the centerline.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CenterlinePoint {
    pub x: f64,
    pub y: f64,
    /// Direction of travel, rad, clockwise from +x.
    pub heading: f64,
    /// Signed curvature, 1/m, positive turning right (clockwise).
    pub curvature: f64,
}

/// A world position expressed relative to the centerline.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Projection {
    /// Distance along the centerline from the start line, in `[0, length)`.
    pub s_m: f64,
    /// Signed lateral offset from the centerline, meters, positive to the right of the
    /// direction of travel.
    pub offset_m: f64,
    /// Distance from the position to the centerline, meters (`|offset_m|` up to the polyline's
    /// corners).
    pub distance_m: f64,
}

/// A track ready for simulation. Cheap to share by reference.
#[derive(Debug, Clone, PartialEq)]
pub struct TrackModel {
    width_m: f64,
    length_m: f64,
    ds_m: f64,
    xs: Vec<f64>,
    ys: Vec<f64>,
    headings: Vec<f64>,
    curvature: Vec<f64>,
    sector_starts_m: [f64; 3],
    /// Smallest centerline radius found by the fold check, m.
    min_radius_m: f64,
    /// Timing gates in order along the lap; gate 0 is the start line.
    gates: Vec<Gate>,
    /// Bounding circles `(cx, cy, r)` of runs of [`BLOCK`] consecutive segments, for the
    /// global projection search.
    blocks: Vec<(f64, f64, f64)>,
    geometry: TrackGeometry,
}

/// Segments per bounding circle in the projection search.
const BLOCK: usize = 16;

impl TrackModel {
    /// Derives the geometry of `track`.
    ///
    /// Errors: `invalid_request` for problems the track schema already rules out (fewer than
    /// four control points, width outside 8..=20 m, a non-finite coordinate, a malformed id);
    /// `invalid_track` for a track that is well formed but unusable: more than 500 control
    /// points, a coordinate beyond 20,000 m, a lap longer than 20 km, control points closer
    /// than 1 m, a centerline radius under half the width plus 1 m, or edges that cross or
    /// touch (the track overlaps or retraces itself).
    pub fn new(track: &Track) -> Result<TrackModel, SimError> {
        check_schema_rules(track)?;
        let points = &track.control_points;
        let count = points.len();
        // Size limits, checked before anything is allocated.
        if count > MAX_CONTROL_POINTS {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: {count} control points, more than {MAX_CONTROL_POINTS}.",
                track.id
            )));
        }
        if let Some(i) = points
            .iter()
            .position(|p| p[0].abs() > MAX_COORDINATE_M || p[1].abs() > MAX_COORDINATE_M)
        {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: control_points[{i}] is more than {MAX_COORDINATE_M} m from the \
                 origin on an axis.",
                track.id
            )));
        }
        // A spline through the points is at least as long as the polygon through them.
        let polygon: f64 = (0..count)
            .map(|i| {
                let p = points.get(i).copied().unwrap_or([0.0, 0.0]);
                let q = points.get((i + 1) % count).copied().unwrap_or([0.0, 0.0]);
                crate::math::hypot(q[0] - p[0], q[1] - p[1])
            })
            .sum();
        if polygon > MAX_LENGTH_M {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: the lap is at least {:.0} m, longer than {MAX_LENGTH_M} m.",
                track.id, polygon
            )));
        }
        for i in 0..count {
            let p = points.get(i).copied().unwrap_or([0.0, 0.0]);
            let q = points.get((i + 1) % count).copied().unwrap_or([0.0, 0.0]);
            let gap = crate::math::hypot(q[0] - p[0], q[1] - p[1]);
            if gap < MIN_POINT_SPACING_M {
                return Err(SimError::invalid_track(format!(
                    "Invalid track {}: control points {i} and {} are {gap:.3} m apart, less than \
                     {MIN_POINT_SPACING_M} m.",
                    track.id,
                    (i + 1) % count
                )));
            }
        }

        let segments = spline::build_segments(points);
        let spline_length: f64 = segments.iter().map(spline::Segment::length).sum();
        if !spline_length.is_finite() || spline_length <= 0.0 {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: the centerline has no length.",
                track.id
            )));
        }
        if spline_length > MAX_LENGTH_M {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: the lap is {spline_length:.0} m, longer than {MAX_LENGTH_M} m.",
                track.id
            )));
        }
        // The inside edge must not fold: check the radius on the cubics themselves, densely and
        // at both ends of every segment, not only at the 2 m samples.
        let min_radius = track.width_m / 2.0 + RADIUS_MARGIN_M;
        let mut start_of_segment = 0.0;
        let mut max_kappa: f64 = 0.0;
        for seg in &segments {
            let (kappa, at) = seg.max_curvature();
            max_kappa = max_kappa.max(kappa);
            if kappa * min_radius >= 1.0 {
                return Err(SimError::invalid_track(format!(
                    "Invalid track {}: at {:.1} m the centerline turns with radius {:.2} m; it \
                     must be at least half the track width plus {RADIUS_MARGIN_M} m ({min_radius} \
                     m) or the inside edge folds over itself.",
                    track.id,
                    start_of_segment + at,
                    1.0 / kappa
                )));
            }
            start_of_segment += seg.length();
        }
        let n = ((spline_length / TARGET_DS_M).round() as usize).max(MIN_SAMPLES);
        let ds_m = spline_length / n as f64;
        let length_m = ds_m * n as f64;
        let samples = spline::resample(&segments, n, spline_length);
        if samples.len() != n {
            return Err(SimError::internal("track resampling lost samples"));
        }

        let half = track.width_m / 2.0;
        let xs: Vec<f64> = samples.iter().map(|s| s.x).collect();
        let ys: Vec<f64> = samples.iter().map(|s| s.y).collect();
        let headings: Vec<f64> = samples.iter().map(|s| s.heading).collect();
        let curvature: Vec<f64> = samples.iter().map(|s| s.curvature).collect();

        let edge = |sign: f64| -> Vec<Point> {
            samples
                .iter()
                .map(|s| {
                    // Right-hand normal on screen (y down): heading turned clockwise by 90 deg.
                    let (nx, ny) = (-sin(s.heading), cos(s.heading));
                    [s.x + sign * half * nx, s.y + sign * half * ny]
                })
                .collect()
        };
        let left = edge(-1.0);
        let right = edge(1.0);
        if let Some(at) = edges_cross(&left, &right) {
            return Err(SimError::invalid_track(format!(
                "Invalid track {}: the track edges cross near {:.1} m, so the circuit overlaps \
                 itself.",
                track.id,
                at as f64 * ds_m
            )));
        }

        let sector_starts_m = [
            0.0,
            round_to(length_m / 3.0, 3),
            round_to(2.0 * length_m / 3.0, 3),
        ];
        let corners = detect_corners(&curvature, ds_m, length_m);

        let round_pt = |p: &Point| [round_to(p[0], 3), round_to(p[1], 3)];
        let left_r: Vec<Point> = left.iter().map(round_pt).collect();
        let right_r: Vec<Point> = right.iter().map(round_pt).collect();
        let mut bounds = Bounds {
            min_x: f64::INFINITY,
            min_y: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_y: f64::NEG_INFINITY,
        };
        for p in left_r.iter().chain(right_r.iter()) {
            bounds.min_x = bounds.min_x.min(p[0]);
            bounds.min_y = bounds.min_y.min(p[1]);
            bounds.max_x = bounds.max_x.max(p[0]);
            bounds.max_y = bounds.max_y.max(p[1]);
        }
        let start = Pose {
            x: round_to(xs.first().copied().unwrap_or(0.0), 3),
            y: round_to(ys.first().copied().unwrap_or(0.0), 3),
            heading_rad: round_to(wrap_angle(headings.first().copied().unwrap_or(0.0)), 6),
        };
        let geometry = TrackGeometry {
            track_id: track.id.clone(),
            name: track.name.clone(),
            kind: track.kind,
            length_m,
            width_m: track.width_m,
            ds_m,
            centerline: xs
                .iter()
                .zip(&ys)
                .map(|(x, y)| [round_to(*x, 3), round_to(*y, 3)])
                .collect(),
            left_edge: left_r,
            right_edge: right_r,
            curvature: curvature.iter().map(|k| round_to(*k, 6)).collect(),
            sector_starts_m,
            corners,
            start,
            bounds,
        };

        let blocks = bounding_blocks(&xs, &ys);
        let mut model = TrackModel {
            width_m: track.width_m,
            length_m,
            ds_m,
            xs,
            ys,
            headings,
            curvature,
            sector_starts_m,
            min_radius_m: if max_kappa > 0.0 {
                1.0 / max_kappa
            } else {
                f64::INFINITY
            },
            gates: Vec::new(),
            blocks,
            geometry,
        };
        model.gates = gates::build(&model);
        Ok(model)
    }

    /// The smallest radius of the centerline anywhere on its cubics, m (a lower bound: the
    /// true minimum is at least this).
    pub fn min_radius_m(&self) -> f64 {
        self.min_radius_m
    }

    /// The timing gates in driving order; gate 0 is the start line (PHYSICS.md section 10).
    pub fn gates(&self) -> &[Gate] {
        &self.gates
    }

    /// The published geometry (positions rounded to millimeters).
    pub fn geometry(&self) -> &TrackGeometry {
        &self.geometry
    }

    pub fn kind(&self) -> TrackKind {
        self.geometry.kind
    }

    /// Lap length, meters. Exactly `ds_m * sample_count`.
    pub fn length_m(&self) -> f64 {
        self.length_m
    }

    /// Spacing of the centerline samples, meters.
    pub fn ds_m(&self) -> f64 {
        self.ds_m
    }

    pub fn sample_count(&self) -> usize {
        self.xs.len()
    }

    /// Track width, edge to edge, meters.
    pub fn width_m(&self) -> f64 {
        self.width_m
    }

    /// Where each of the three sectors starts, meters from the start line. The first is 0.
    pub fn sector_starts_m(&self) -> [f64; 3] {
        self.sector_starts_m
    }

    /// Corners in driving order by apex, 1-based ids.
    pub fn corners(&self) -> &[Corner] {
        &self.geometry.corners
    }

    /// The start line pose at full precision: centerline sample 0, facing along the track.
    pub fn start(&self) -> CenterlinePoint {
        self.sample(0)
    }

    /// Centerline sample `i` (wrapped).
    pub fn sample(&self, i: usize) -> CenterlinePoint {
        let n = self.xs.len().max(1);
        let i = i % n;
        CenterlinePoint {
            x: self.xs.get(i).copied().unwrap_or(0.0),
            y: self.ys.get(i).copied().unwrap_or(0.0),
            heading: self.headings.get(i).copied().unwrap_or(0.0),
            curvature: self.curvature.get(i).copied().unwrap_or(0.0),
        }
    }

    /// The centerline at distance `s_m` (any real number; wrapped into the lap), linearly
    /// interpolated between samples, heading along the shortest arc.
    pub fn point_at(&self, s_m: f64) -> CenterlinePoint {
        let s = self.wrap_s(s_m);
        let f = s / self.ds_m;
        let i = f.floor().max(0.0) as usize;
        let u = f - f.floor();
        let a = self.sample(i);
        let b = self.sample(i + 1);
        CenterlinePoint {
            x: a.x + (b.x - a.x) * u,
            y: a.y + (b.y - a.y) * u,
            heading: wrap_angle(a.heading + wrap_angle(b.heading - a.heading) * u),
            curvature: a.curvature + (b.curvature - a.curvature) * u,
        }
    }

    /// `s_m` wrapped into `[0, length)`.
    pub fn wrap_s(&self, s_m: f64) -> f64 {
        if !s_m.is_finite() {
            return 0.0;
        }
        let l = self.length_m;
        let w = s_m - l * (s_m / l).floor();
        if w >= l || w < 0.0 { 0.0 } else { w }
    }

    /// Projects a world position onto the centerline: the nearest point of the sampled
    /// centerline polyline, ties to the lowest segment. Exact, and fast: whole blocks of
    /// segments are skipped when their bounding circle is farther than the best point so far.
    pub fn project(&self, x: f64, y: f64) -> Projection {
        let n = self.xs.len();
        let lower_bounds: Vec<f64> = self
            .blocks
            .iter()
            .map(|&(cx, cy, r)| (crate::math::hypot(x - cx, y - cy) - r).max(0.0))
            .collect();
        let block_segments = |b: usize| (b * BLOCK..((b + 1) * BLOCK).min(n)).map(|i| i as isize);
        let nearest_block = lower_bounds
            .iter()
            .enumerate()
            .fold(
                (0, f64::INFINITY),
                |acc, (b, lb)| if *lb < acc.1 { (b, *lb) } else { acc },
            )
            .0;
        let bound = self
            .best_of(x, y, block_segments(nearest_block))
            .map_or(f64::INFINITY, |(p, _)| p.distance_m);
        let candidates = lower_bounds
            .iter()
            .enumerate()
            .filter(|(_, lb)| **lb <= bound)
            .flat_map(|(b, _)| block_segments(b));
        self.best_of(x, y, candidates).map_or(
            Projection {
                s_m: 0.0,
                offset_m: 0.0,
                distance_m: f64::INFINITY,
            },
            |(p, _)| p,
        )
    }

    /// Projects a world position, searching only near `s_hint_m` (a previous projection of
    /// the same moving object). Falls back to [`TrackModel::project`] when the closest point
    /// is at the edge of the local window or the position is far from the track, so it is
    /// never worse than a global search, only faster.
    pub fn project_near(&self, x: f64, y: f64, s_hint_m: f64) -> Projection {
        let n = self.xs.len() as isize;
        let center = (self.wrap_s(s_hint_m) / self.ds_m).floor() as isize;
        let w = LOCAL_WINDOW as isize;
        if 2 * w + 1 >= n {
            return self.project(x, y);
        }
        match self.best_of(x, y, (center - w..=center + w).map(|i| i.rem_euclid(n))) {
            Some((p, k))
                if k != 0 && k != (2 * w) as usize && p.distance_m <= 2.0 * self.width_m =>
            {
                p
            }
            _ => self.project(x, y),
        }
    }

    /// The nearest point over the segments starting at `indices`, with the position of the
    /// winner in the iteration. Ties go to the lowest segment index, so the local and global
    /// searches agree exactly.
    fn best_of(
        &self,
        x: f64,
        y: f64,
        indices: impl Iterator<Item = isize>,
    ) -> Option<(Projection, usize)> {
        let n = self.xs.len();
        let mut best: Option<(f64, f64, f64, usize, usize)> = None; // d2, t, side, seg, k
        for (k, i) in indices.enumerate() {
            let i = i.rem_euclid(n.max(1) as isize) as usize;
            let a = self.sample(i);
            let b = self.sample(i + 1);
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let len2 = dx * dx + dy * dy;
            let t = if len2 > 0.0 {
                (((x - a.x) * dx + (y - a.y) * dy) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let (qx, qy) = (a.x + dx * t, a.y + dy * t);
            let d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
            if best.is_none_or(|(bd, _, _, bi, _)| d2 < bd || (d2 == bd && i < bi)) {
                let len = len2.sqrt();
                // Signed distance along the right-hand normal (-dy, dx) / len.
                let side = if len > 0.0 {
                    ((x - qx) * -dy + (y - qy) * dx) / len
                } else {
                    0.0
                };
                best = Some((d2, t, side, i, k));
            }
        }
        best.map(|(d2, t, side, i, k)| {
            (
                Projection {
                    s_m: self.wrap_s((i as f64 + t) * self.ds_m),
                    offset_m: side,
                    distance_m: d2.sqrt(),
                },
                k,
            )
        })
    }
}

/// Bounding circle of each run of [`BLOCK`] segments (its points, including the endpoint
/// shared with the next run).
fn bounding_blocks(xs: &[f64], ys: &[f64]) -> Vec<(f64, f64, f64)> {
    let n = xs.len();
    let point = |i: usize| {
        (
            xs.get(i % n.max(1)).copied().unwrap_or(0.0),
            ys.get(i % n.max(1)).copied().unwrap_or(0.0),
        )
    };
    (0..n.div_ceil(BLOCK))
        .map(|b| {
            let range = b * BLOCK..=((b + 1) * BLOCK).min(n);
            let count = (range.end() - range.start() + 1) as f64;
            let (sx, sy) = range
                .clone()
                .map(point)
                .fold((0.0, 0.0), |(ax, ay), (px, py)| (ax + px, ay + py));
            let (cx, cy) = (sx / count, sy / count);
            let r = range
                .map(point)
                .map(|(px, py)| crate::math::hypot(px - cx, py - cy))
                .fold(0.0, f64::max);
            // A hair of slack so rounding can never exclude the true nearest segment.
            (cx, cy, r * (1.0 + 1e-9) + 1e-9)
        })
        .collect()
}

fn check_schema_rules(track: &Track) -> Result<(), SimError> {
    let bad = |msg: String| Err(SimError::invalid_request(format!("track: {msg}")));
    if track.id.is_empty()
        || !track
            .id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return bad(format!("id must match ^[a-z0-9-]+$, got {:?}", track.id));
    }
    if track.name.is_empty() {
        return bad("name must not be empty".to_owned());
    }
    let [lo, hi] = WIDTH_RANGE;
    if !(track.width_m >= lo && track.width_m <= hi) {
        return bad(format!(
            "width_m must be between {lo} and {hi}, got {}",
            track.width_m
        ));
    }
    if track.control_points.len() < 4 {
        return bad(format!(
            "control_points must have at least 4 points, got {}",
            track.control_points.len()
        ));
    }
    if let Some(i) = track
        .control_points
        .iter()
        .position(|p| !(p[0].is_finite() && p[1].is_finite()))
    {
        return bad(format!("control_points[{i}] must be finite numbers"));
    }
    if track.default_laps == Some(0) {
        return bad("default_laps must be at least 1".to_owned());
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Corners
// ---------------------------------------------------------------------------------------------

/// Corners from the curvature profile: runs of `|kappa| >= 1/200` in one direction (after a
/// 5-sample moving average), merged across gaps under 12 m, dropped under 12 degrees.
fn detect_corners(raw: &[f64], ds: f64, length: f64) -> Vec<Corner> {
    let n = raw.len();
    if n == 0 {
        return Vec::new();
    }
    let at = |i: isize| {
        raw.get(i.rem_euclid(n as isize) as usize)
            .copied()
            .unwrap_or(0.0)
    };
    let smooth: Vec<f64> = (0..n as isize)
        .map(|i| (-2..=2).map(|k| at(i + k)).sum::<f64>() / 5.0)
        .collect();
    // Start scanning at the straightest sample so no run wraps the scan boundary.
    let start = smooth
        .iter()
        .enumerate()
        .fold((0usize, f64::INFINITY), |(bi, bv), (i, v)| {
            if v.abs() < bv { (i, v.abs()) } else { (bi, bv) }
        })
        .0;
    let sign_at = |k: usize| {
        let v = smooth.get((start + k) % n).copied().unwrap_or(0.0);
        if v.abs() >= CORNER_KAPPA {
            v.signum()
        } else {
            0.0
        }
    };

    // (from, to inclusive, sign), offsets from `start`.
    let mut runs: Vec<(usize, usize, f64)> = Vec::new();
    for k in 0..n {
        let sign = sign_at(k);
        match runs.last_mut() {
            Some(run) if run.1 + 1 == k && run.2 == sign && sign != 0.0 => run.1 = k,
            _ if sign != 0.0 => runs.push((k, k, sign)),
            _ => {}
        }
    }
    let merge_gap = (CORNER_MERGE_M / ds).round() as usize;
    let mut merged: Vec<(usize, usize, f64)> = Vec::new();
    for run in runs {
        match merged.last_mut() {
            Some(last) if last.2 == run.2 && run.0 - last.1 <= merge_gap => last.1 = run.1,
            _ => merged.push(run),
        }
    }

    let mut corners = Vec::new();
    for (from, to, sign) in merged {
        let mut angle = 0.0;
        let mut apex = from;
        let mut peak = 0.0;
        for k in from..=to {
            let kv = raw.get((start + k) % n).copied().unwrap_or(0.0).abs();
            angle += kv * ds;
            if kv > peak {
                peak = kv;
                apex = k;
            }
        }
        let angle_deg = angle.to_degrees();
        if angle_deg < CORNER_MIN_ANGLE_DEG || peak <= 0.0 {
            continue;
        }
        let pos = |k: usize| round_to((((start + k) % n) as f64 * ds) % length, 3);
        corners.push(Corner {
            id: 0,
            direction: if sign > 0.0 {
                TurnDirection::Right
            } else {
                TurnDirection::Left
            },
            start_m: pos(from),
            apex_m: pos(apex),
            end_m: pos(to),
            min_radius_m: round_to(1.0 / peak, 2),
            angle_deg: round_to(angle_deg, 1),
        });
    }
    corners.sort_by(|a, b| a.apex_m.total_cmp(&b.apex_m));
    for (i, c) in corners.iter_mut().enumerate() {
        c.id = u32::try_from(i + 1).unwrap_or(u32::MAX);
    }
    corners
}

// ---------------------------------------------------------------------------------------------
// Edge crossing test
// ---------------------------------------------------------------------------------------------

/// Whether any two non-adjacent segments of the two closed edge polylines cross. Returns the
/// sample index of a crossing. Uses a uniform grid so it is near linear in the sample count.
fn edges_cross(left: &[Point], right: &[Point]) -> Option<usize> {
    let n = left.len();
    if n < 3 || right.len() != n {
        return None;
    }
    // Segment id: 0..n left edge, n..2n right edge. Segment k joins point k and k+1 (wrapped).
    let seg = |id: usize| -> (Point, Point) {
        let (poly, k) = if id < n { (left, id) } else { (right, id - n) };
        let a = poly.get(k).copied().unwrap_or([0.0, 0.0]);
        let b = poly.get((k + 1) % n).copied().unwrap_or([0.0, 0.0]);
        (a, b)
    };
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    let mut longest: f64 = 0.0;
    for id in 0..2 * n {
        let (a, b) = seg(id);
        min_x = min_x.min(a[0]).min(b[0]);
        min_y = min_y.min(a[1]).min(b[1]);
        max_x = max_x.max(a[0]).max(b[0]);
        max_y = max_y.max(a[1]).max(b[1]);
        longest = longest.max(crate::math::hypot(b[0] - a[0], b[1] - a[1]));
    }
    // Cells a few segments wide, and never more than about a million of them.
    let extent = (max_x - min_x).max(max_y - min_y).max(1.0);
    let cell = (4.0 * longest + EDGE_CONTACT_M)
        .max(extent / 1000.0)
        .max(1e-3);
    let nx = ((max_x - min_x) / cell).floor() as usize + 1;
    let ny = ((max_y - min_y) / cell).floor() as usize + 1;
    let mut grid: Vec<Vec<usize>> = vec![Vec::new(); nx * ny];
    let cell_of =
        |v: f64, lo: f64, count: usize| (((v - lo) / cell).floor() as usize).min(count - 1);
    for id in 0..2 * n {
        let (a, b) = seg(id);
        let e = EDGE_CONTACT_M;
        let (x0, x1) = (
            cell_of((a[0].min(b[0]) - e).max(min_x), min_x, nx),
            cell_of(a[0].max(b[0]) + e, min_x, nx),
        );
        let (y0, y1) = (
            cell_of((a[1].min(b[1]) - e).max(min_y), min_y, ny),
            cell_of(a[1].max(b[1]) + e, min_y, ny),
        );
        for cy in y0..=y1 {
            for cx in x0..=x1 {
                if let Some(list) = grid.get_mut(cy * nx + cx) {
                    list.push(id);
                }
            }
        }
    }
    let adjacent = |p: usize, q: usize| {
        if (p < n) != (q < n) {
            return false;
        }
        let (i, j) = (p % n, q % n);
        i == j || (i + 1) % n == j || (j + 1) % n == i
    };
    for list in &grid {
        for (k, &p) in list.iter().enumerate() {
            for &q in list.iter().skip(k + 1) {
                if adjacent(p, q) {
                    continue;
                }
                let (a, b) = seg(p);
                let (c, d) = seg(q);
                if segments_touch(a, b, c, d) {
                    return Some(p % n);
                }
            }
        }
    }
    None
}

fn orient(a: Point, b: Point, c: Point) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// Two segments cross, or come within [`EDGE_CONTACT_M`] of each other (touching, collinear
/// overlap, or a retraced edge).
fn segments_touch(a: Point, b: Point, c: Point, d: Point) -> bool {
    let d1 = orient(c, d, a);
    let d2 = orient(c, d, b);
    let d3 = orient(a, b, c);
    let d4 = orient(a, b, d);
    let crosses = ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0))
        && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0));
    crosses
        || point_segment_distance(a, c, d) <= EDGE_CONTACT_M
        || point_segment_distance(b, c, d) <= EDGE_CONTACT_M
        || point_segment_distance(c, a, b) <= EDGE_CONTACT_M
        || point_segment_distance(d, a, b) <= EDGE_CONTACT_M
}

fn point_segment_distance(p: Point, a: Point, b: Point) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let len2 = dx * dx + dy * dy;
    let t = if len2 > 0.0 {
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    crate::math::hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t))
}
