//! Slipstream (PHYSICS.md section 15.3): a car in another car's wake has less drag and less
//! downforce.
//!
//! The wake strength `w` in `[0, 1]` of a leader on a follower is the product of
//!
//! - a longitudinal factor of the gap `g` from the leader's tail to the follower's nose:
//!   `(1 - g / range)^2` for `0 <= g <= range`, ramping from 0 at `g = -1 m` to 1 at `g = 0`
//!   (the follower's nose reaching alongside the leader's tail), and 0 beyond `range` or
//!   further alongside;
//! - a lateral factor of the follower's CG offset `y` from the leader's center line:
//!   `max(0, 1 - (y / h)^2)` with the wake half-width `h = half_width * body width of the
//!   leader * (1 + g / range)`, so the wake widens as it fades;
//! - the alignment of the two cars, `max(0, cos(heading difference))`;
//! - the leader's speed relative to the follower's, `clamp(v_leader / max(v_follower, 1), 0, 1)`:
//!   a slow or stopped car gives little or no tow.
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

/// Gap over which the wake ramps in as the follower's nose comes alongside the leader's
/// tail, m.
const ALONGSIDE_RAMP_M: f64 = 1.0;

/// The wake of `leader` on `follower`, 0-1.
pub fn wake(leader: &WakeCar, follower: &WakeCar, racing: &RacingComponent) -> f64 {
    let range = racing.slipstream_range_m;
    if range.is_nan() || range <= 0.0 {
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
    if gap > range || gap < -ALONGSIDE_RAMP_M {
        return 0.0;
    }
    let long = if gap >= 0.0 {
        let f = 1.0 - gap / range;
        f * f
    } else {
        1.0 + gap / ALONGSIDE_RAMP_M
    };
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

    #[test]
    fn strongest_directly_behind_and_fading_with_distance() {
        let leader = car(0.0, 0.0, 60.0);
        let mut last = f64::INFINITY;
        for i in 0..=60 {
            let gap = f64::from(i);
            let f = car(-(2.0 + 2.2 + gap), 0.0, 60.0);
            let w = wake(&leader, &f, &R);
            assert!((0.0..=1.0).contains(&w));
            assert!(w <= last + 1e-15, "not monotone at gap {gap}: {w} > {last}");
            last = w;
        }
        assert_eq!(wake(&leader, &car(-4.2, 0.0, 60.0), &R), 1.0);
        assert_eq!(
            wake(&leader, &car(-(4.2 + R.slipstream_range_m), 0.0, 60.0), &R),
            0.0
        );
    }

    #[test]
    fn fades_with_lateral_offset_and_is_zero_alongside_or_ahead() {
        let leader = car(0.0, 0.0, 60.0);
        let mut last = f64::INFINITY;
        for i in 0..=40 {
            let y = f64::from(i) * 0.1;
            let w = wake(&leader, &car(-14.2, y, 60.0), &R);
            assert!(w <= last + 1e-15);
            assert!(
                (w - wake(&leader, &car(-14.2, -y, 60.0), &R)).abs() < 1e-15,
                "symmetric"
            );
            last = w;
        }
        assert_eq!(last, 0.0);
        assert_eq!(wake(&leader, &car(0.0, 2.5, 60.0), &R), 0.0); // alongside
        assert_eq!(wake(&leader, &car(10.0, 0.0, 60.0), &R), 0.0); // ahead
        assert!(wake(&leader, &car(-10.0, 0.0, 60.0), &R) > 0.0);
        assert_eq!(wake(&car(0.0, 0.0, 0.0), &car(-10.0, 0.0, 60.0), &R), 0.0); // stopped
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
