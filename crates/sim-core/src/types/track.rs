//! `schemas/track.schema.json`

use serde::{Deserialize, Serialize};

use super::Point;

/// A track source file: closed centripetal Catmull-Rom control points with constant width.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    /// Track width, edge to edge.
    pub width_m: f64,
    /// `[x, y]` in meters, driven in the order listed. The start/finish line is at the first.
    pub control_points: Vec<Point>,
    #[serde(
        default,
        deserialize_with = "super::integral_opt",
        skip_serializing_if = "Option::is_none"
    )]
    pub default_laps: Option<u32>,
    /// Present on generated tracks so they can be regenerated.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub generator: Option<TrackGenerator>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Tight,
    Fast,
    Mixed,
    Generated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TrackGenerator {
    #[serde(deserialize_with = "super::integral")]
    pub version: u32,
    #[serde(deserialize_with = "super::integral")]
    pub seed: u32,
}

json_object!(Track, TrackGenerator);
json_string_enum!(TrackKind);
