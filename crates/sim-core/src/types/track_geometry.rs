//! `schemas/track-geometry.schema.json`

use serde::{Deserialize, Serialize};

use super::{Point, TrackKind};

/// Sampled arrays are `ds_m` apart along the centerline from the start/finish line and wrap.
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
    /// 1/m. Positive turns right on screen (clockwise).
    pub curvature: Vec<f64>,
    pub sector_starts_m: [f64; 3],
    pub corners: Vec<Corner>,
    pub start: Pose,
    pub bounds: Bounds,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Corner {
    pub id: u32,
    pub direction: TurnDirection,
    pub start_m: f64,
    pub apex_m: f64,
    pub end_m: f64,
    pub min_radius_m: f64,
    pub angle_deg: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum TurnDirection {
    Left,
    Right,
}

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
