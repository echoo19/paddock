//! Slipstream (PHYSICS.md section 15.3): a car in another car's wake has less drag and less
//! downforce.
//!
//! The wake strength `w` in `[0, 1]` of a leader on a follower is the product of
//!
//! - a longitudinal factor of the gap `g` from the leader's tail to the follower's nose:
//!   `(1 - g / range)^2 * min(1, g / 1 m)` for `0 <= g <= range`, and 0 beyond `range` or once
//!   the bodies overlap lengthwise (`g <= 0`): the tow fades out over the last meter before the
//!   follower's nose reaches the leader's tail, so it ends at the overlap without a jump;
//! - a lateral factor of the follower's CG offset `y` from the leader's center line:
//!   `max(0, 1 - (y / h)^2)` with the wake half-width `h = half_width * body width of the
//!   leader * (1 + g / range)`, so the wake widens as it fades;
//! - the alignment of the two cars, `max(0, cos(heading difference))`;
//! - the leader's speed relative to the follower's, `clamp(v_leader / max(v_follower, 1), 0, 1)`:
//!   a slow or stopped car gives little or no tow.
//!
//! The wake only acts along the track: the leader must be ahead of the follower by a plausible
//! distance along the centerline (`0 < ds <= range + both bodies + 10 m`), so a car on another
//! part of the circuit that happens to lie in the cone in world space gives no tow.
//!
//! A follower takes the strongest wake of the cars around it (wakes do not add). Drag is
//! scaled by `1 - slipstream_drag_reduction * w` and downforce by
//! `1 - slipstream_downforce_loss * w`. The leader is never helped.

use crate::RacingComponent;
use crate::vehicle::AirScale;

/// A car as the wake model sees it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WakeCar {
    pub x: f64,
    pub y: f64,
    /// Unit forward vector.
    pub ux: f64,
    pub uy: f64,
    pub speed_ms: f64,
    /// CG to the front and to the rear of the body, m.
    pub front: f64,
    pub rear: f64,
    pub body_width_m: f64,
}

/// Below this wake strength the replay's slipstream flag is not set.
pub const FLAG_THRESHOLD: f64 = 0.05;

/// Over the last this much gap before the follower's nose reaches the leader's tail the tow
/// fades out, m.
pub const OVERLAP_FADE_M: f64 = 1.0;
/// Room for curvature between the along-track distance and the straight-line gap, m.
pub const TRACK_SLACK_M: f64 = 10.0;

/// The wake of `leader` on `follower`, 0-1. `ahead_m` is the leader's distance ahead of the
/// follower along the track (centerline projections, wrapped to half a lap).
pub fn wake(leader: &WakeCar, follower: &WakeCar, ahead_m: f64, racing: &RacingComponent) -> f64 {
    let range = racing.slipstream_range_m;
    if range.is_nan() || range <= 0.0 {
        return 0.0;
    }
    // Ahead along the track, and no further than the wake could reach.
    if !(ahead_m > 0.0 && ahead_m <= range + leader.rear + follower.front + TRACK_SLACK_M) {
        return 0.0;
    }
    let (dx, dy) = (follower.x - leader.x, follower.y - leader.y);
    // Too far apart to matter, a cheap test before any projection: the wake reaches at most
    // `range` past the tail and twice its half-width at the tail to either side.
    let reach = range
        + leader.rear
        + follower.front
        + 2.0 * racing.slipstream_half_width.abs() * leader.body_width_m;
    if dx * dx + dy * dy > reach * reach {
        return 0.0;
    }
    // Leader frame: `behind` positive behind the leader, `lateral` to its right.
    let behind = -(dx * leader.ux + dy * leader.uy);
    let lateral = -dx * leader.uy + dy * leader.ux;
    let gap = behind - leader.rear - follower.front;
    if gap > range || gap <= 0.0 {
        return 0.0;
    }
    let f = 1.0 - gap / range;
    let long = f * f * (gap / OVERLAP_FADE_M).min(1.0);
    let half = racing.slipstream_half_width * leader.body_width_m * (1.0 + gap.max(0.0) / range);
    if half.is_nan() || half <= 0.0 {
        return 0.0;
    }
    let r = lateral / half;
    let lat = (1.0 - r * r).max(0.0);
    let align = (leader.ux * follower.ux + leader.uy * follower.uy).max(0.0);
    let speed = (leader.speed_ms / follower.speed_ms.max(1.0)).clamp(0.0, 1.0);
    (long * lat * align * speed).clamp(0.0, 1.0)
}

/// The air a car with wake strength `w` drives in.
pub fn air_for(w: f64, racing: &RacingComponent) -> AirScale {
    let w = w.clamp(0.0, 1.0);
    if w <= 0.0 {
        return AirScale::CLEAN;
    }
    AirScale {
        drag: 1.0 - racing.slipstream_drag_reduction.clamp(0.0, 1.0) * w,
        downforce: 1.0 - racing.slipstream_downforce_loss.clamp(0.0, 1.0) * w,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn car(x: f64, y: f64, speed: f64) -> WakeCar {
        WakeCar {
            x,
            y,
            ux: 1.0,
            uy: 0.0,
            speed_ms: speed,
            front: 2.2,
            rear: 2.0,
            body_width_m: 2.0,
        }
    }

    const R: RacingComponent = RacingComponent::DEFAULT;

    /// The wake on a straight along +x, where the along-track distance is the x difference.
    fn w(leader: &WakeCar, follower: &WakeCar) -> f64 {
        wake(leader, follower, leader.x - follower.x, &R)
    }

    #[test]
    fn strongest_directly_behind_and_fading_with_distance() {
        let leader = car(0.0, 0.0, 60.0);
        let mut last = f64::INFINITY;
        for i in 0..=60 {
            let gap = 1.0 + f64::from(i);
            let f = car(-(2.0 + 2.2 + gap), 0.0, 60.0);
            let v = w(&leader, &f);
            assert!((0.0..=1.0).contains(&v));
            assert!(v <= last + 1e-15, "not monotone at gap {gap}: {v} > {last}");
            last = v;
        }
        let at_one = (1.0 - 1.0 / R.slipstream_range_m) * (1.0 - 1.0 / R.slipstream_range_m);
        assert!((w(&leader, &car(-5.2, 0.0, 60.0)) - at_one).abs() < 1e-15);
        assert_eq!(
            w(&leader, &car(-(4.2 + R.slipstream_range_m), 0.0, 60.0)),
            0.0
        );
    }

    #[test]
    fn ends_at_the_overlap_without_a_jump() {
        let leader = car(0.0, 0.0, 60.0);
        // Nose on the tail, and half a meter inside it: no tow.
        assert_eq!(w(&leader, &car(-4.2, 0.0, 60.0)), 0.0);
        assert_eq!(w(&leader, &car(-3.7, 0.0, 60.0)), 0.0);
        // Fading in over the last meter.
        let mut last = 0.0;
        for i in 1..=10 {
            let gap = f64::from(i) * 0.1;
            let v = w(&leader, &car(-(4.2 + gap), 0.0, 60.0));
            assert!(v > last, "gap {gap}");
            last = v;
        }
    }

    #[test]
    fn fades_with_lateral_offset_and_is_zero_alongside_or_ahead() {
        let leader = car(0.0, 0.0, 60.0);
        let mut last = f64::INFINITY;
        for i in 0..=40 {
            let y = f64::from(i) * 0.1;
            let v = w(&leader, &car(-14.2, y, 60.0));
            assert!(v <= last + 1e-15);
            assert!(
                (v - w(&leader, &car(-14.2, -y, 60.0))).abs() < 1e-15,
                "symmetric"
            );
            last = v;
        }
        assert_eq!(last, 0.0);
        assert_eq!(w(&leader, &car(0.0, 2.5, 60.0)), 0.0); // alongside
        assert_eq!(w(&leader, &car(10.0, 0.0, 60.0)), 0.0); // ahead
        assert!(w(&leader, &car(-10.0, 0.0, 60.0)) > 0.0);
        assert_eq!(w(&car(0.0, 0.0, 0.0), &car(-10.0, 0.0, 60.0)), 0.0); // stopped
    }

    #[test]
    fn only_along_the_track() {
        let leader = car(0.0, 0.0, 60.0);
        let follower = car(-10.0, 0.0, 60.0);
        assert!(wake(&leader, &follower, 10.0, &R) > 0.5);
        // The same world positions on another part of the lap, or with the leader behind.
        assert_eq!(wake(&leader, &follower, 300.0, &R), 0.0);
        assert_eq!(wake(&leader, &follower, -10.0, &R), 0.0);
        assert_eq!(wake(&leader, &follower, 0.0, &R), 0.0);
    }

    #[test]
    fn air_is_bounded() {
        for w in [-1.0, 0.0, 0.3, 1.0, 2.0] {
            let a = air_for(w, &R);
            assert!(a.drag >= 1.0 - R.slipstream_drag_reduction && a.drag <= 1.0);
            assert!(a.downforce >= 1.0 - R.slipstream_downforce_loss && a.downforce <= 1.0);
        }
        assert_eq!(air_for(0.0, &R), AirScale::CLEAN);
    }
}
