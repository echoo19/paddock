//! `schemas/track-geometry.schema.json`

use serde::{Deserialize, Serialize};

use super::{Point, TrackKind};

/// Geometry derived from a [`super::Track`]. Sampled arrays are spaced `ds_m` apart along the
/// centerline, starting at the start/finish line; the last sample connects to the first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TrackGeometry {
    pub track_id: String,
    pub name: String,
    pub kind: TrackKind,
    pub length_m: f64,
    pub width_m: f64,
    pub ds_m: f64,
    pub centerline: Vec<Point>,
    pub left_edge: Vec<Point>,
    pub right_edge: Vec<Point>,
    /// Signed curvature (1/m) per sample. Positive turns right on screen (clockwise).
    pub curvature: Vec<f64>,
    /// Distance from the start line where each of the three sectors begins.
    pub sector_starts_m: [f64; 3],
    pub corners: Vec<Corner>,
    pub start: Pose,
    pub bounds: Bounds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Corner {
    /// 1-based, in driving order.
    pub id: u32,
    pub direction: TurnDirection,
    pub start_m: f64,
    pub apex_m: f64,
    pub end_m: f64,
    pub min_radius_m: f64,
    /// Total heading change through the corner.
    pub angle_deg: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum TurnDirection {
    Left,
    Right,
}

/// Pose on the centerline at the start/finish line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Pose {
    pub x: f64,
    pub y: f64,
    pub heading_rad: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

json_object!(TrackGeometry, Corner, Pose, Bounds);
json_string_enum!(TurnDirection);
