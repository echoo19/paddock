//! Racecraft: how the standard driver drives among other cars.
//!
//! Every step in a race the driver sees the other running cars near it
//! ([`super::NearbyCar`]). This module turns them into two adjustments of the plain
//! controller, so the car still drives its own racing line and speed profile and only departs
//! from them where traffic asks:
//!
//! - **A lane.** A lateral reference relative to the racing line (`shift`), moved smoothly
//!   (bounded lateral speed and acceleration) toward a target: the racing line; a lane beside
//!   a car being passed; the side of a car alongside, never closer than a body clearance; the
//!   outside of the next corner for a car about to be lapped; or the lane it launched in.
//!   The lane is kept inside the racing line's own edge bounds, so every wheel stays on the
//!   road. A lane off the line through a corner is tighter or wider than the line; the speed
//!   target is capped for it (the line's planned speed scaled by the extra curvature, with the
//!   braking needed to get there).
//! - **A following limit.** For every car ahead whose body overlaps the corridor between the
//!   car's current lateral position and its target lane: an acceleration that keeps a gap
//!   (gap control on distance and closing speed) and, if the car ahead is slower, brakes in
//!   time to reach its speed a safe gap behind it, assuming it may brake almost as hard as this
//!   car can.
//!
//! Decisions are deterministic and depend only on the [`super::DriverInput`]: the car ahead in
//! track terms has the right of way, and a squeeze is resolved by the car further back giving
//! way (an exact tie by world position), so two cars never wait for each other.
//!
//! With no other car in sight and the lane back on the line the module returns `None` and the
//! controller runs exactly as in a time trial, bit for bit.

use super::{DriverInput, Plan};
use crate::math::{cos, sin, wrap_angle};

/// Most other cars considered (a race has at most 12).
const MAX_SEEN: usize = 16;

/// Lateral clearance kept between bodies side by side, m.
const SIDE_CLEARANCE_M: f64 = 0.55;
/// A car counts as alongside when the bodies overlap along the track, with this margin ahead of
/// the car and this margin behind it (plus the closing speed times [`BEHIND_CLOSING_S`]), m.
const ALONGSIDE_AHEAD_M: f64 = 0.8;
const ALONGSIDE_BEHIND_M: f64 = 1.5;
const BEHIND_CLOSING_S: f64 = 0.4;
/// Corridor margin: a car ahead within this lateral distance of the corridor is followed, m.
const CORRIDOR_MARGIN_M: f64 = 0.35;
/// Gap kept behind a car being followed: this much plus the time gap times speed, m.
const GAP_MIN_M: f64 = 1.5;
const GAP_TIME_S: f64 = 0.08;
/// Gap control: natural period, s.
const GAP_PERIOD_S: f64 = 0.9;
/// Share of this car's straight-line braking that following and lane caps plan with.
const FOLLOW_BRAKE_SHARE: f64 = 0.8;
/// Cars further ahead than this many seconds of closing, or meters, are not followed yet.
const FOLLOW_HORIZON_M: f64 = 150.0;
/// The other car's speed ahead is sampled this often along the track, m.
const FOLLOW_STRIDE_M: f64 = 6.0;
/// A car ahead is assumed to drive at most this share of this car's own profile.
const MAX_PACE_SHARE: f64 = 1.3;

/// Lane dynamics: natural frequency (rad/s), lateral acceleration limit (m/s^2), and lateral
/// speed limit (m/s, and per m/s of forward speed).
const LANE_OMEGA: f64 = 1.6;
const LANE_ACCEL: f64 = 4.0;
const LANE_SPEED: f64 = 3.0;
const LANE_SPEED_PER_MS: f64 = 0.15;
/// The lane snaps back to the line (racecraft goes idle) within these limits, m and m/s.
const LANE_IDLE_M: f64 = 0.005;
const LANE_IDLE_MS: f64 = 0.01;
/// The lane may sit this far beyond the racing line's own edge bound, m (the bound carries a
/// tracking allowance; side by side the car may use some of it).
const LANE_EDGE_SLACK_M: f64 = 0.1;
/// A lane this far off the line gets a corner-speed check, m.
const LANE_CHECK_M: f64 = 0.25;
/// The lane's corner check: grip share of the line's limit, horizon (m), and how often it is
/// recomputed (steps).
const LANE_GRIP_SHARE: f64 = 0.96;
const LANE_HORIZON_M: f64 = 260.0;
const LANE_CHECK_STEPS: u32 = 4;

/// The launch lane is held for about this much distance, m (it fades with distance driven).
const LAUNCH_HOLD_M: f64 = 160.0;
/// A slow car this far off its reference re-anchors the reference to where it is, m and m/s.
const REANCHOR_M: f64 = 1.5;
const REANCHOR_MS: f64 = 8.0;

/// Passing: start when the car ahead in the corridor is within this gap (m, and seconds at
/// the current speed) and the car is being held up.
const PASS_GAP_M: f64 = 18.0;
const PASS_GAP_S: f64 = 0.6;
/// Held up: following has limited the car for this long (a leaky integral, s), or the car
/// ahead is this much slower than the plan at its position.
const PRESSURE_S: f64 = 0.35;
const SLOW_SHARE: f64 = 0.95;
/// A pass is given up when the target is this far ahead (m), after this long (s), and is
/// complete when the car's tail is this far ahead of the other's nose, m.
const PASS_LOST_M: f64 = 45.0;
const PASS_MAX_S: f64 = 25.0;
const PASS_DONE_M: f64 = 1.5;
/// Into a braking zone (within this many meters of it) a pass goes on only with the car's
/// nose at least this share of the other car's length past its tail.
const PASS_COMMIT_M: f64 = 12.0;
const PASS_COMMIT_SHARE: f64 = 0.4;
/// No new pass this long after one was given up, s.
const PASS_COOLDOWN_S: f64 = 1.5;
/// A lane is blocked by a car within this many meters behind the car's tail or ahead of the
/// target's nose.
const LANE_BLOCK_BEHIND_M: f64 = 3.0;
const LANE_BLOCK_AHEAD_M: f64 = 8.0;

/// Being lapped: a lapping car within this many meters behind and closing makes the car move
/// to the outside of the next corner if that corner is at least this far ahead, m.
const LAPPED_LOOK_M: f64 = 50.0;
const LAPPED_CORNER_M: f64 = 60.0;

/// What the driver knows of another car this step, in the track frame.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Seen {
    /// Its grid index if the runner says, else its slot in `nearby`.
    pub key: usize,
    /// Its CG along the track from this car's CG (wrapped, positive ahead), and its offset from
    /// the centerline, m.
    pub ds: f64,
    pub offset: f64,
    /// Its velocity along and across the track, m/s.
    pub v_along: f64,
    pub v_lat: f64,
    /// Its body's extent along and across the track about its CG, m.
    pub along: (f64, f64),
    pub across: (f64, f64),
    /// World position and velocity (to recognise it next step).
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    /// Its timing progress, m.
    pub progress: f64,
}

impl Seen {
    fn front(&self) -> f64 {
        self.ds + self.along.1
    }
    fn tail(&self) -> f64 {
        self.ds + self.along.0
    }
    fn left(&self) -> f64 {
        self.offset + self.across.0
    }
    fn right(&self) -> f64 {
        self.offset + self.across.1
    }
}

/// The extent of a rectangle body (`front` ahead of the CG, `rear` behind, half width `hw`)
/// pointing `phi` off the track direction, along and across the track: `(min, max)` each.
fn extent(front: f64, rear: f64, hw: f64, phi: f64) -> ((f64, f64), (f64, f64)) {
    let (s, c) = (sin(phi), cos(phi));
    let (a, b) = (front * c, -rear * c);
    let (p, q) = (front * s, -rear * s);
    let (hs, hc) = (hw * s.abs(), hw * c.abs());
    (
        (a.min(b) - hs, a.max(b) + hs),
        (p.min(q) - hc, p.max(q) + hc),
    )
}

/// The pass in progress.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Pass {
    /// The car being passed: its key and where it should be next step.
    key: usize,
    x: f64,
    y: f64,
    /// -1 left, +1 right.
    side: f64,
    since: f64,
}

/// Racecraft state carried between steps.
#[derive(Debug, Clone, Default)]
pub(crate) struct Racecraft {
    /// The lane: offset from the racing line, its rate, and its acceleration this step.
    pub shift: f64,
    pub shift_v: f64,
    shift_a: f64,
    /// The launch lane relative to the line, fading with distance.
    hold: f64,
    launched: bool,
    pass: Option<Pass>,
    /// When the last pass was given up, s.
    gave_up_t: Option<f64>,
    /// Time following has been limiting the car (leaky), s.
    pressure: f64,
    /// The lane's corner-speed cap and the steps until it is recomputed.
    lane_cap: f64,
    lane_cap_shift: f64,
    lane_cap_countdown: u32,
    /// Whether traffic is holding the car back this step (stuck detection ignores that).
    pub held: bool,
}

/// What racecraft asks of the controller this step.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Adjust {
    /// Lane offset from the racing line (m), its rate (m/s) and acceleration (m/s^2).
    pub shift: f64,
    pub shift_v: f64,
    pub shift_a: f64,
    /// Highest speed for the lane, m/s (infinite when it is the line).
    pub v_cap: f64,
    /// Highest acceleration following allows, m/s^2 (infinite when nothing is ahead).
    pub accel_cap: f64,
}

/// This car in the track frame.
struct Me {
    s: f64,
    offset: f64,
    v: f64,
    v_along: f64,
    along: (f64, f64),
    across: (f64, f64),
    progress: f64,
}

impl Me {
    fn front(&self) -> f64 {
        self.along.1
    }
    fn tail(&self) -> f64 {
        self.along.0
    }
}

/// The other cars in the track frame.
pub(crate) fn perceive(input: &DriverInput<'_>, out: &mut [Seen; MAX_SEEN]) -> usize {
    let track = input.track;
    let spec = input.spec;
    let length = track.length_m();
    // Proportions of an unknown body from this car's own: overhangs and tire width, with the
    // CG anywhere within this much of mid-wheelbase.
    let front_overhang = spec.body_front_m - spec.cg_to_front_m;
    let rear_overhang = spec.body_rear_m - spec.cg_to_rear_m;
    let tire = spec.body_width_m - spec.track_width_m;
    const CG_SPREAD_M: f64 = 0.35;
    let mut count = 0;
    for (k, o) in input.nearby.iter().enumerate() {
        let Some(slot) = out.get_mut(count) else {
            break;
        };
        let known = o.body_width_m > 0.0;
        let (s, offset, ds) = if known {
            (o.s_m, o.offset_m, o.ds_m)
        } else {
            let p = track.project_near(o.x, o.y, track.wrap_s(o.progress_m));
            let mut ds = p.s_m - input.position.s_m;
            if ds > length / 2.0 {
                ds -= length;
            } else if ds <= -length / 2.0 {
                ds += length;
            }
            (p.s_m, p.offset_m, ds)
        };
        let (front, rear, hw) = if known {
            (o.body_front_m, o.body_rear_m, o.body_width_m / 2.0)
        } else {
            (
                o.wheelbase_m / 2.0 + front_overhang.max(0.0) + CG_SPREAD_M,
                o.wheelbase_m / 2.0 + rear_overhang.max(0.0) + CG_SPREAD_M,
                (o.track_width_m + tire.max(0.0)) / 2.0,
            )
        };
        let theta = track.point_at(s).heading;
        let (st, ct) = (sin(theta), cos(theta));
        let (along, across) = extent(front, rear, hw, wrap_angle(o.heading - theta));
        *slot = Seen {
            key: if known { o.car_index } else { k },
            ds,
            offset,
            v_along: o.vx * ct + o.vy * st,
            v_lat: -o.vx * st + o.vy * ct,
            along,
            across,
            x: o.x,
            y: o.y,
            vx: o.vx,
            vy: o.vy,
            progress: o.progress_m,
        };
        count += 1;
    }
    count
}

fn me_of(input: &DriverInput<'_>) -> Me {
    let spec = input.spec;
    let pos = &input.position;
    let car = input.car;
    let theta = car.heading - pos.heading_error_rad;
    let (along, across) = extent(
        spec.body_front_m,
        spec.body_rear_m,
        spec.body_width_m / 2.0,
        pos.heading_error_rad,
    );
    Me {
        s: pos.s_m,
        offset: pos.offset_m,
        v: car.speed_ms(),
        v_along: car.vx * cos(theta) + car.vy * sin(theta),
        along,
        across,
        progress: pos.timing_progress_m,
    }
}

fn sample(values: &[f64], ds: f64, s: f64) -> f64 {
    let n = values.len().max(1);
    let f = (s / ds).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    let a = values.get(i).copied().unwrap_or(0.0);
    let b = values.get(j).copied().unwrap_or(0.0);
    a + (b - a) * u
}

/// Whether two intervals overlap with `margin`.
fn overlaps(a: (f64, f64), b: (f64, f64), margin: f64) -> bool {
    a.0 < b.1 + margin && b.0 < a.1 + margin
}

/// This car's straight-line braking deceleration at `v`, m/s^2.
fn brake_decel(plan: &Plan, v: f64) -> f64 {
    let (fx, _, beta) = plan.limits.brake(v, 0.0);
    (-plan.model.path_accel(v, fx, 0.0, beta)).max(1.0)
}

impl Racecraft {
    /// Whether racecraft is idle: nothing to adjust.
    fn idle(&self) -> bool {
        self.shift == 0.0 && self.shift_v == 0.0 && self.hold == 0.0 && self.pass.is_none()
    }

    /// Lane offset, pass in progress, held back.
    pub fn debug(&self) -> (f64, bool, bool) {
        (self.shift, self.pass.is_some(), self.held)
    }

    /// Clears everything (the car is recovering, or alone and back on its line).
    pub fn reset(&mut self) {
        *self = Racecraft {
            launched: self.launched,
            ..Racecraft::default()
        };
    }

    /// The adjustments for this step while racing, or `None` when there are none (alone and on
    /// the line).
    pub fn update(&mut self, plan: &Plan, input: &DriverInput<'_>) -> Option<Adjust> {
        self.held = false;
        if input.nearby.is_empty() && self.idle() {
            return None;
        }
        let line = &plan.line;
        let ds_c = line.ds_c;
        let me = me_of(input);
        let mut seen = [Seen::default(); MAX_SEEN];
        let count = perceive(input, &mut seen);
        let cars = seen.get(..count).unwrap_or(&[]);
        let line_here = sample(&line.offset, ds_c, me.s);
        let bound_here = sample(&line.bounds, ds_c, me.s) + LANE_EDGE_SLACK_M;
        let t = input.t_s;

        // The launch: hold the lane the car starts in, fading over the first stretch.
        if !self.launched {
            self.launched = true;
            if !cars.is_empty() {
                self.hold = me.offset - line_here;
                self.shift = self.hold;
            }
        }
        if self.hold != 0.0 {
            let fade = (me.v * crate::DT / LAUNCH_HOLD_M).min(1.0);
            self.hold *= 1.0 - fade;
            if self.hold.abs() < LANE_IDLE_M {
                self.hold = 0.0;
            }
        }
        // A slow car well off its reference (after contact, or launched off its line): the
        // reference moves to where the car is, so it pulls away along a lane it can steer.
        let reference = line_here + self.shift;
        if me.v < REANCHOR_MS && (me.offset - reference).abs() > REANCHOR_M {
            self.shift = me.offset - line_here;
            self.shift_v = 0.0;
            self.hold = self.shift;
        }

        // The car's own room across the road.
        let lane_lo = -bound_here;
        let lane_hi = bound_here;
        let half_left = -me.across.0;
        let half_right = me.across.1;

        // The pass in progress: find its car again.
        let mut target: Option<Seen> = None;
        if let Some(p) = self.pass {
            target = cars
                .iter()
                .filter(|c| {
                    if input.nearby.first().is_some_and(|n| n.body_width_m > 0.0) {
                        c.key == p.key
                    } else {
                        crate::math::hypot(c.x - p.x, c.y - p.y) < 2.5
                    }
                })
                .min_by(|a, b| {
                    crate::math::hypot(a.x - p.x, a.y - p.y)
                        .total_cmp(&crate::math::hypot(b.x - p.x, b.y - p.y))
                })
                .copied();
        }

        // The desired lane before the side-by-side constraints.
        let mut desired = line_here + self.hold;
        let corner = next_corner(plan, me.s);
        let brake_in = sample(&plan.brake_dist, ds_c, me.s);

        if let (Some(p), Some(c)) = (self.pass, target) {
            // Completed, lost, or no longer on.
            let done = me.tail() > c.front() + PASS_DONE_M;
            let lost = c.tail() - me.front() > PASS_LOST_M || t - p.since > PASS_MAX_S;
            let lane = pass_lane(&c, p.side, half_left, half_right);
            let room = lane >= lane_lo && lane <= lane_hi;
            // Into the braking zone the pass goes on only alongside.
            let overlap = me.front() - c.tail();
            let length = (c.along.1 - c.along.0).max(1.0);
            let committed = overlap >= PASS_COMMIT_SHARE * length;
            let braking_soon = brake_in < PASS_COMMIT_M + me.v * 0.3;
            let abort = lost || !room || (braking_soon && !committed && overlap < 0.0);
            if done {
                self.pass = None;
            } else if abort {
                self.pass = None;
                self.gave_up_t = Some(t);
            } else {
                desired = lane;
                self.pass = Some(Pass {
                    x: c.x + c.vx * crate::DT,
                    y: c.y + c.vy * crate::DT,
                    ..p
                });
            }
        } else if self.pass.is_some() {
            self.pass = None;
        }

        // Being lapped: a car behind with more progress, closing, moves this car to the
        // outside of the next corner while that corner is far enough off.
        if self.pass.is_none() {
            let length = input.track.length_m();
            let lapper = cars.iter().any(|c| {
                c.ds < 0.0
                    && c.ds > -LAPPED_LOOK_M
                    && c.progress > me.progress + 0.5 * length
                    && c.v_along > me.v_along - 1.0
            });
            if lapper && corner.1 > LAPPED_CORNER_M && brake_in > LAPPED_CORNER_M {
                let outside = -corner.0;
                desired = outside * (bound_here - LANE_EDGE_SLACK_M - 0.3).max(0.0);
            }
        }

        // Side by side: stay on this car's side of every car alongside, with a body clearance.
        let mut lo = lane_lo;
        let mut hi = lane_hi;
        let mut squeezed_by_ahead = false;
        for c in cars {
            let closing = (c.v_along - me.v_along).max(0.0);
            let behind = ALONGSIDE_BEHIND_M + BEHIND_CLOSING_S * closing;
            let alongside =
                c.tail() < me.front() + ALONGSIDE_AHEAD_M && c.front() > me.tail() - behind;
            if !alongside {
                continue;
            }
            let right_of_me = c.offset > me.offset
                || (c.offset == me.offset && (c.x, c.y) > (input.car.x, input.car.y));
            if right_of_me {
                hi = hi.min(c.left() - SIDE_CLEARANCE_M - half_right);
            } else {
                lo = lo.max(c.right() + SIDE_CLEARANCE_M + half_left);
            }
            if c.ds > 0.0 || (c.ds == 0.0 && (c.x, c.y) > (input.car.x, input.car.y)) {
                squeezed_by_ahead = true;
            }
        }
        let squeezed = lo > hi;
        let lane = if squeezed {
            0.5 * (lo + hi)
        } else {
            desired.clamp(lo, hi)
        };

        // Following: every car ahead in the corridor from here to the lane.
        let corridor = (
            me.offset.min(lane) - half_left,
            me.offset.max(lane) + half_right,
        );
        let mut accel_cap = f64::INFINITY;
        let mut follow_cap = f64::INFINITY;
        let mut leader: Option<(f64, Seen)> = None;
        let my_brake = brake_decel(plan, me.v.max(5.0));
        for c in cars {
            let gap = c.tail() - me.front();
            if c.ds <= 0.0 || gap > FOLLOW_HORIZON_M || gap < -0.5 * (me.along.1 - me.along.0) {
                continue;
            }
            // Its lateral position now, and where it is heading over the time to reach it.
            let closing = me.v_along - c.v_along;
            let reach_s = if closing > 0.1 {
                (gap.max(0.0) / closing).min(1.0)
            } else {
                1.0
            };
            let now = (c.left(), c.right());
            let drift = c.v_lat * reach_s;
            let later = (now.0 + drift, now.1 + drift);
            if !overlaps(corridor, now, CORRIDOR_MARGIN_M)
                && !overlaps(corridor, later, CORRIDOR_MARGIN_M)
            {
                continue;
            }
            let (cap, a) = follow(plan, &me, c, gap, my_brake);
            follow_cap = follow_cap.min(cap);
            accel_cap = accel_cap.min(a);
            if leader.is_none_or(|(g, _)| gap < g) {
                leader = Some((gap, *c));
            }
        }
        if squeezed && squeezed_by_ahead {
            // No room beside a car level or ahead: drop back behind it.
            accel_cap = accel_cap.min(-0.3 * my_brake);
        }

        // Pressure: how long following has held the car below its plan.
        let planned = sample(&plan.speed, ds_c, me.s + me.v * 0.25);
        let reach = (me.v * 0.25).max(2.0);
        let wanted = (planned * planned - me.v * me.v) / (2.0 * reach);
        let limited =
            accel_cap.min((follow_cap * follow_cap - me.v * me.v) / (2.0 * reach)) < wanted - 0.5;
        if limited {
            self.pressure += crate::DT;
            self.held = true;
        } else {
            self.pressure = (self.pressure - 0.5 * crate::DT).max(0.0);
        }

        // Start a pass on the car ahead.
        let cooling = self.gave_up_t.is_some_and(|g| t - g < PASS_COOLDOWN_S);
        if self.pass.is_none()
            && !cooling
            && let Some((gap, c)) = leader
        {
            let near = gap < PASS_GAP_M.max(PASS_GAP_S * me.v);
            let p_there = sample(&plan.speed, ds_c, me.s + c.ds);
            let slow = c.v_along < SLOW_SHARE * p_there;
            let pressing = self.pressure > PRESSURE_S;
            let lapping = c.progress + 0.5 * input.track.length_m() < me.progress;
            let wants = near && (slow || pressing || lapping) && !squeezed;
            let side = if wants {
                choose_side(
                    cars,
                    &me,
                    &c,
                    corner,
                    (lane_lo, lane_hi),
                    (half_left, half_right),
                )
            } else {
                None
            };
            if let Some(side) = side {
                self.pass = Some(Pass {
                    key: c.key,
                    x: c.x + c.vx * crate::DT,
                    y: c.y + c.vy * crate::DT,
                    side,
                    since: t,
                });
                self.pressure = 0.0;
            }
        }

        // Move the lane toward its target.
        let target_shift = lane - line_here;
        let v_max = (LANE_SPEED_PER_MS * me.v).min(LANE_SPEED);
        let w = LANE_OMEGA;
        let a = (w * w * (target_shift - self.shift) - 2.0 * w * self.shift_v)
            .clamp(-LANE_ACCEL, LANE_ACCEL);
        let v_new = (self.shift_v + a * crate::DT).clamp(-v_max, v_max);
        self.shift_a = (v_new - self.shift_v) / crate::DT;
        self.shift_v = v_new;
        self.shift += self.shift_v * crate::DT;
        let alone = cars.is_empty() && self.pass.is_none() && self.hold == 0.0;
        if alone && self.shift.abs() < LANE_IDLE_M && self.shift_v.abs() < LANE_IDLE_MS {
            self.shift = 0.0;
            self.shift_v = 0.0;
            self.shift_a = 0.0;
            return None;
        }

        // The lane's corner speed.
        let lane_shift = self.shift.abs().max(target_shift.abs());
        let lane_cap = if lane_shift > LANE_CHECK_M {
            let sign_shift = if target_shift.abs() >= self.shift.abs() {
                target_shift
            } else {
                self.shift
            };
            if self.lane_cap_countdown == 0 || (sign_shift - self.lane_cap_shift).abs() > 0.3 {
                self.lane_cap = lane_speed_cap(plan, me.s, me.v, sign_shift);
                self.lane_cap_shift = sign_shift;
                self.lane_cap_countdown = LANE_CHECK_STEPS;
            }
            self.lane_cap_countdown -= 1;
            self.lane_cap
        } else {
            self.lane_cap_countdown = 0;
            f64::INFINITY
        };
        let v_cap = lane_cap.min(follow_cap);

        Some(Adjust {
            shift: self.shift,
            shift_v: self.shift_v,
            shift_a: self.shift_a,
            v_cap,
            accel_cap,
        })
    }
}

/// Following car `c`, `gap` meters ahead (tail to nose): a speed cap and an acceleration
/// limit.
///
/// The car ahead is assumed to drive at the same share of this car's own speed profile as it
/// does now (it brakes for the same corners), so its speed `x` meters on is that share of the
/// profile there. The cap is the speed from which this car, braking at `brake` (m/s^2), still
/// gets down to the other car's speed at every such point before reaching it, a kept gap
/// behind. The acceleration limit holds the kept gap: a critically damped loop on the gap and
/// on the difference between this car's speed and the other car's pace carried to this car's
/// position (so a car following through a braking zone does not brake early just because the
/// car ahead got there first).
fn follow(plan: &Plan, me: &Me, c: &Seen, gap: f64, brake: f64) -> (f64, f64) {
    let line = &plan.line;
    let ds = line.ds_c;
    let v = me.v_along.max(0.0);
    let v_lead = c.v_along.max(0.0);
    let keep = GAP_MIN_M + GAP_TIME_S * v;
    let room = gap - keep;
    let s_lead = me.s + c.ds;
    let p_lead = sample(&plan.speed, ds, s_lead).max(1.0);
    let share = (v_lead / p_lead).clamp(0.0, MAX_PACE_SHARE);
    let pace_here = share * sample(&plan.speed, ds, me.s);
    let w = 2.0 * std::f64::consts::PI / GAP_PERIOD_S;
    let control = w * w * room / 4.0 + w * (pace_here - v);
    let b = FOLLOW_BRAKE_SHARE * brake;
    let horizon = v * v / (2.0 * b) + 2.0 * ds;
    let mut cap = (v_lead * v_lead + 2.0 * b * room).max(0.0).sqrt();
    let mut x = FOLLOW_STRIDE_M;
    while room + x < horizon && x < LANE_HORIZON_M {
        let v_x = share * sample(&plan.speed, ds, s_lead + x);
        cap = cap.min((v_x * v_x + 2.0 * b * (room + x)).max(0.0).sqrt());
        x += FOLLOW_STRIDE_M;
    }
    (cap, control)
}

/// The lane beside car `c` on `side` (-1 left, +1 right): the offset of this car's center, m.
fn pass_lane(c: &Seen, side: f64, half_left: f64, half_right: f64) -> f64 {
    if side < 0.0 {
        c.left() - SIDE_CLEARANCE_M - half_right
    } else {
        c.right() + SIDE_CLEARANCE_M + half_left
    }
}

/// The side to pass car `c` on, if either has room and is free of other cars: the inside of
/// the next corner if both do.
fn choose_side(
    cars: &[Seen],
    me: &Me,
    c: &Seen,
    corner: (f64, f64),
    (lo, hi): (f64, f64),
    (half_left, half_right): (f64, f64),
) -> Option<f64> {
    let free = |side: f64| {
        let lane = pass_lane(c, side, half_left, half_right);
        if lane < lo || lane > hi {
            return None;
        }
        let span = (
            lane - half_left - SIDE_CLEARANCE_M,
            lane + half_right + SIDE_CLEARANCE_M,
        );
        let from = me.tail() - LANE_BLOCK_BEHIND_M;
        let to = c.front() + LANE_BLOCK_AHEAD_M;
        let blocked = cars.iter().any(|o| {
            o.key != c.key
                && o.front() > from
                && o.tail() < to
                && overlaps(span, (o.left(), o.right()), 0.0)
        });
        if blocked {
            None
        } else {
            Some(if side < 0.0 { lane - lo } else { hi - lane })
        }
    };
    let left = free(-1.0);
    let right = free(1.0);
    match (left, right) {
        (Some(_), Some(_)) => Some(if corner.0 != 0.0 {
            corner.0
        } else if left >= right {
            -1.0
        } else {
            1.0
        }),
        (Some(_), None) => Some(-1.0),
        (None, Some(_)) => Some(1.0),
        (None, None) => None,
    }
}

/// The next corner from `s`: its direction (+1 right, -1 left, 0 none) and distance, m.
fn next_corner(plan: &Plan, s: f64) -> (f64, f64) {
    let n = plan.corner_dir.len().max(1);
    let i = ((s / plan.line.ds_c).max(0.0).floor() as usize) % n;
    (
        plan.corner_dir.get(i).copied().unwrap_or(0.0),
        plan.corner_dist.get(i).copied().unwrap_or(f64::INFINITY),
    )
}

/// Highest speed now for a lane `shift` m off the racing line: at each line sample ahead, the
/// planned speed scaled down where the lane is tighter than the line (the grip the line uses at
/// that speed), then the braking from here to there.
fn lane_speed_cap(plan: &Plan, s: f64, v: f64, shift: f64) -> f64 {
    let line = &plan.line;
    let n = line.len();
    if n == 0 {
        return f64::INFINITY;
    }
    let ds = line.ds_c;
    let f = (s / ds).max(0.0);
    let i0 = f.floor() as usize;
    let frac = f - f.floor();
    let steps = (LANE_HORIZON_M / ds).ceil() as usize;
    let mut cap = f64::INFINITY;
    for k in 1..=steps {
        let i = (i0 + k) % n;
        let x = (k as f64 - frac) * ds;
        let get = |v: &[f64]| v.get(i).copied().unwrap_or(0.0);
        let off = get(&line.offset);
        let bound = get(&line.bounds) + LANE_EDGE_SLACK_M;
        let d = (off + shift).clamp(-bound, bound) - off;
        let kl = get(&line.curvature);
        let kappa = kl / (1.0 - kl * d).max(0.3);
        let p = get(&plan.speed);
        let need = p * p * kappa.abs();
        let ok = LANE_GRIP_SHARE * plan.limits.a_lat(p);
        if need > ok && need > 0.0 {
            let v_k = p * (ok / need).sqrt();
            let b = FOLLOW_BRAKE_SHARE * brake_decel(plan, v_k);
            cap = cap.min((v_k * v_k + 2.0 * b * x).sqrt());
        }
        if x > v * v / (2.0 * 6.0) + 20.0 {
            break;
        }
    }
    cap
}

/// Whether a car recovering off the road should wait: a car is coming up behind on the road,
/// closing, within `window_s` seconds.
pub(crate) fn rejoin_wait(input: &DriverInput<'_>, window_s: f64) -> bool {
    if input.nearby.is_empty() {
        return false;
    }
    let me = me_of(input);
    let mut seen = [Seen::default(); MAX_SEEN];
    let count = perceive(input, &mut seen);
    let half_road = input.track.width_m() / 2.0;
    seen.get(..count).unwrap_or(&[]).iter().any(|c| {
        let on_road = c.offset.abs() < half_road;
        let closing = c.v_along - me.v_along.max(0.0);
        on_road
            && c.v_along > 5.0
            && c.ds < 0.0
            && closing > 0.0
            && (c.front() - me.tail()).abs() < c.v_along * window_s + 5.0
    })
}
