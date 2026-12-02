//! The starting grid (PHYSICS.md section 15.1): two wide and staggered behind the start line,
//! columns centered on the racing line so every car launches close to the line it will drive.

use crate::car::CarSpec;
use crate::math::{cos, sin};
use crate::track::TrackModel;
use crate::{Ruleset, SimError};

/// Start line to the pole car's nose, m.
pub const FIRST_ROW_M: f64 = 1.0;
/// Room behind the longest legal body, m.
pub const SLOT_GAP_M: f64 = 2.0;
pub const COLUMN_SEPARATION_M: f64 = 3.0;
/// Least room between a body and the track edge, m.
pub const EDGE_ROOM_M: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Slot {
    pub x: f64,
    pub y: f64,
    /// The centerline's heading.
    pub heading: f64,
    /// CG distance behind the start line along the centerline, m.
    pub distance_m: f64,
    /// From the centerline, m, positive right.
    pub offset_m: f64,
}

/// Longest legal body plus [`SLOT_GAP_M`], m.
pub fn pitch_m(ruleset: &Ruleset) -> f64 {
    let racing = ruleset.components.racing();
    ruleset.limits.wheelbase_m[1] + racing.front_overhang_m + racing.rear_overhang_m + SLOT_GAP_M
}

/// `line(s)` is the racing line's offset at `s`, positive right. Even positions take the side
/// the line is on at the start; both columns shift inward to keep [`EDGE_ROOM_M`].
pub fn slots(
    track: &TrackModel,
    ruleset: &Ruleset,
    cars: &[&CarSpec],
    line: &dyn Fn(f64) -> f64,
) -> Result<Vec<Slot>, SimError> {
    let pitch = pitch_m(ruleset);
    let length = track.length_m();
    let half = track.width_m() / 2.0;
    let side = if line(0.0) < -0.05 { -1.0 } else { 1.0 };
    let widest = cars
        .iter()
        .map(|spec| spec.body_width_m)
        .fold(0.0, f64::max);
    let reach = (half - widest / 2.0 - EDGE_ROOM_M).max(0.0);
    let spread = (COLUMN_SEPARATION_M / 2.0).min(reach);
    let mut out = Vec::with_capacity(cars.len());
    for (k, spec) in cars.iter().enumerate() {
        let distance = FIRST_ROW_M + k as f64 * pitch + spec.body_front_m;
        if distance + spec.body_rear_m >= length / 2.0 {
            return Err(SimError::invalid_track(format!(
                "the track is too short for a grid of {} cars",
                cars.len()
            )));
        }
        let s = length - distance;
        let center = line(s).clamp(-(reach - spread), reach - spread);
        let offset = if k % 2 == 0 {
            center + side * spread
        } else {
            center - side * spread
        };
        let c = track.point_at(s);
        let (nx, ny) = (-sin(c.heading), cos(c.heading));
        out.push(Slot {
            x: c.x + offset * nx,
            y: c.y + offset * ny,
            heading: c.heading,
            distance_m: distance,
            offset_m: offset,
        });
    }
    Ok(out)
}
