//! A stand-in for racecraft, for the simulator's own tests and measurements only: `run_race`
//! never uses it. The standard driver drives as if alone until the driver engineer's racecraft
//! lands; this wrapper lets the simulator check that contact and slipstream make passing
//! possible and fair with *some* traffic behaviour.
//!
//! It wraps the standard [`Driver`] and changes only two things. When a car is close ahead in
//! its lane, it picks the side with more room and drives a lane offset beside that car (by
//! showing the driver an offset shifted by the lane change, so the driver's own path loop puts
//! it there); it eases back to the racing line once clear. When it is about to run into the car
//! ahead and cannot get beside it, it lifts and brakes.

use crate::driver::{Driver, DriverInput};
use crate::math::{cos, sin};
use crate::track::TrackModel;
use crate::vehicle::Controls;

use super::RaceDriver;

/// Cars this far ahead along the track or closer are traffic, m.
const LOOK_AHEAD_M: f64 = 40.0;
/// Lateral clearance from another car's center line the pass aims for, m.
const PASS_CLEARANCE_M: f64 = 2.6;
/// Fastest change of the lane offset, m/s.
const SHIFT_RATE_MS: f64 = 2.5;
/// Brake when closing on a car in the lane within this gap, s of closing time.
const BRAKE_TTC_S: f64 = 0.35;

/// The standard driver with stand-in traffic behaviour.
#[derive(Debug, Clone)]
pub struct StandIn {
    driver: Driver,
    /// Current lane offset relative to the racing line, m.
    shift: f64,
}

impl StandIn {
    pub fn new(driver: Driver) -> Self {
        StandIn { driver, shift: 0.0 }
    }
}

impl RaceDriver for StandIn {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let track = input.track;
        let pos = input.position;
        let length = track.length_m();
        let half = track.width_m() / 2.0;
        let line = RaceDriver::line_offset_m(&self.driver, track, pos.s_m);
        let v = input.car.speed_ms();
        let my_heading = input.car.heading;
        let (hx, hy) = (cos(my_heading), sin(my_heading));

        // The nearest car ahead whose lane overlaps ours, and anything alongside.
        let mut target: Option<f64> = None;
        let mut brake = false;
        let mut alongside: Option<f64> = None;
        let me_offset = pos.offset_m;
        for other in input.nearby {
            let p = track.project_near(other.x, other.y, pos.s_m);
            let mut ds = p.s_m - pos.s_m;
            if ds > length / 2.0 {
                ds -= length;
            } else if ds < -length / 2.0 {
                ds += length;
            }
            let lateral = p.offset_m - me_offset;
            if ds.abs() < 6.0 && lateral.abs() < 3.5 {
                alongside = Some(p.offset_m);
            }
            if ds <= 0.0 || ds > LOOK_AHEAD_M || lateral.abs() > 2.4 {
                continue;
            }
            let closing = v - (other.vx * hx + other.vy * hy);
            if closing <= 0.0 && ds > 12.0 {
                continue;
            }
            // Pass on the side with more room.
            let left_room = p.offset_m + half;
            let right_room = half - p.offset_m;
            let aim = if left_room > right_room {
                p.offset_m - PASS_CLEARANCE_M
            } else {
                p.offset_m + PASS_CLEARANCE_M
            };
            target.get_or_insert(aim);
            if closing > 0.0 && lateral.abs() < 2.3 && (ds - 5.0) / closing < BRAKE_TTC_S {
                brake = true;
            }
        }
        let limit = (half - 1.5).max(0.0);
        let wanted = match (target, alongside) {
            (Some(aim), _) => aim.clamp(-limit, limit) - line,
            // Beside someone: hold the lane.
            (None, Some(_)) => self.shift,
            (None, None) => 0.0,
        };
        let step = SHIFT_RATE_MS * crate::DT;
        self.shift += (wanted - self.shift).clamp(-step, step);
        let mut shifted = *input;
        shifted.position.offset_m = pos.offset_m - self.shift;
        let mut c = self.driver.control(&shifted);
        if brake && (self.shift - wanted).abs() > 0.5 {
            c.throttle = 0.0;
            c.brake = c.brake.max(0.3);
        }
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.driver, track, s_m)
    }
}
