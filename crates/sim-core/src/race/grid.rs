//! The starting grid (PHYSICS.md section 15.1): two wide and staggered, behind the start line.
//!
//! Grid position `k` (0 is pole) has its front line `FIRST_ROW_M + k * pitch` behind the start
//! line along the centerline, where `pitch` is the longest body the ruleset allows (maximum
//! wheelbase plus both overhangs) plus [`SLOT_GAP_M`]. Each car's nose sits on its slot's front
//! line, so its CG is `body_front_m` further back.
//!
//! The two columns are [`COLUMN_SEPARATION_M`] apart and centered on the racing line at each
//! slot, so every car launches close to the line it will drive (a car launched far off its line
//! has to turn harder than it can at walking pace). Even positions (pole, 3rd, 5th, ...) are in
//! the column on the pole side, odd ones in the other. The pole side is the side of the
//! centerline the racing line is on at the start line (right when it is on the centerline).
//! Where a column would put a car's body within [`EDGE_ROOM_M`] of a track edge, both columns
//! shift toward the middle. Every car faces along the centerline.

use crate::car::CarSpec;
use crate::math::{cos, sin};
use crate::track::TrackModel;
use crate::{Ruleset, SimError};

/// Distance from the start line back to the pole car's nose, m.
pub const FIRST_ROW_M: f64 = 1.0;
/// Room between the longest possible body and the next slot's front line, m.
pub const SLOT_GAP_M: f64 = 2.0;
/// Lateral distance between the two grid columns, m.
pub const COLUMN_SEPARATION_M: f64 = 3.0;
/// Least room between a grid car's body and the track edge, m.
pub const EDGE_ROOM_M: f64 = 0.5;

/// A car's place on the grid.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Slot {
    /// CG position, world m.
    pub x: f64,
    pub y: f64,
    /// Heading, rad: the centerline's.
    pub heading: f64,
    /// Distance of the CG behind the start line along the centerline, m.
    pub distance_m: f64,
    /// Lateral offset from the centerline, m, positive right.
    pub offset_m: f64,
}

/// Distance between successive grid positions, m.
pub fn pitch_m(ruleset: &Ruleset) -> f64 {
    let racing = ruleset.components.racing();
    ruleset.limits.wheelbase_m[1] + racing.front_overhang_m + racing.rear_overhang_m + SLOT_GAP_M
}

/// The slots for `cars` in grid order. `line(s)` is the racing line's lateral offset at `s`
/// along the centerline (positive right).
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
