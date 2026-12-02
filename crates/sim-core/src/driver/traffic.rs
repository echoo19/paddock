//! Racecraft: how the standard driver drives among other cars.
//!
//! Traffic adjusts the plain controller in two ways: a lane (an offset from the racing line,
//! moved with bounded lateral speed and acceleration and kept inside the line's edge bounds)
//! and speed limits (following cars ahead in the corridor, and the lane's own corner speed).
//! Every lateral decision is made at this car's station, relative to its racing line.
//!
//! Decisions depend only on the [`super::DriverInput`]. The car ahead on track has the right of
//! way and a squeeze is resolved by the car further back giving way (exact ties by world
//! position), so two cars never wait for each other. With no car in sight and the lane back on
//! the line this returns `None` and the controller is the time-trial controller, bit for bit.

use super::{DriverInput, Plan};
use crate::math::{cos, sin, wrap_angle};

/// A race has at most 12 cars.
const MAX_SEEN: usize = 16;

/// Lateral clearance between bodies side by side, m.
const SIDE_CLEARANCE_M: f64 = 0.55;
/// Overlap margins for "alongside" ahead and behind, m; behind also adds closing speed times
/// [`BEHIND_CLOSING_S`].
const ALONGSIDE_AHEAD_M: f64 = 0.8;
const ALONGSIDE_BEHIND_M: f64 = 1.5;
const BEHIND_CLOSING_S: f64 = 0.4;
/// Squeezed with no room for both, the car brakes with this share to drop in behind.
const SQUEEZE_BRAKE_SHARE: f64 = 0.7;
/// A car within this of the corridor is followed, m.
const CORRIDOR_MARGIN_M: f64 = 0.35;
/// Following gap: this plus time gap times speed, m.
const GAP_MIN_M: f64 = 1.5;
const GAP_TIME_S: f64 = 0.15;
const GAP_TIME_STRAIGHT_S: f64 = 0.06;
/// Gap loop natural frequency (rad/s), and how far its pace may differ from the other car's
/// speed (m/s).
const GAP_OMEGA: f64 = 2.0;
const PACE_BAND_MS: f64 = 3.0;
/// Share of straight-line braking that following and lane caps plan with.
const FOLLOW_BRAKE_SHARE: f64 = 0.8;
/// Cars further ahead are not followed yet, m.
const FOLLOW_HORIZON_M: f64 = 150.0;
/// Sampling stride of the other car's speed ahead, m.
const FOLLOW_STRIDE_M: f64 = 6.0;
/// A car ahead is assumed to drive at most this share of this car's profile.
const MAX_PACE_SHARE: f64 = 1.3;
/// Per-step smoothing of another car's measured deceleration.
const DECEL_SMOOTHING: f64 = 0.2;

/// Lane dynamics: natural frequency (rad/s), lateral acceleration (m/s^2), lateral speed
/// (m/s, plus per m/s of forward speed).
const LANE_OMEGA: f64 = 1.6;
const LANE_ACCEL: f64 = 4.0;
const LANE_SPEED: f64 = 3.0;
const LANE_SPEED_PER_MS: f64 = 0.15;
/// Below these the lane snaps back to the line and racecraft goes idle, m and m/s.
const LANE_IDLE_M: f64 = 0.005;
const LANE_IDLE_MS: f64 = 0.01;
/// Margin inside the line's edge bound, m. Negative: the lane is tracked less closely than
/// the line, and the grass costs more than the room.
const LANE_EDGE_SLACK_M: f64 = -0.3;
/// Lane room is the least of here and this far ahead, s.
const BOUND_LOOK_S: f64 = 0.5;
/// A lane this far off the line gets a corner-speed check, m.
const LANE_CHECK_M: f64 = 0.25;
/// Corner check: grip share of the line's limit, horizon (m), recompute interval (steps).
const LANE_GRIP_SHARE: f64 = 0.96;
const LANE_HORIZON_M: f64 = 260.0;
const LANE_CHECK_STEPS: u32 = 4;
/// Corner check braking share, close to the profile's own so a following car does not brake
/// far earlier than its plan.
const LANE_BRAKE_SHARE: f64 = 0.95;
/// Samples either side for the lane's curvature.
const LANE_CHORD_SAMPLES: isize = 3;

/// Grip share below which the corner check runs, its floor, and the recovery time of a held
/// loss, s.
const GRIP_CHECK: f64 = 0.995;
const MIN_GRIP_SHARE: f64 = 0.7;
const GRIP_RECOVER_S: f64 = 1.0;

/// Launch lane hold distance, m, fading with distance driven.
const LAUNCH_HOLD_M: f64 = 160.0;
/// A slow car this far off its reference re-anchors it where it is, m and m/s.
const REANCHOR_M: f64 = 1.5;
const REANCHOR_MS: f64 = 8.0;

/// Pass when the car ahead in the corridor is within this gap (m, and s at current speed)
/// and the car is held up.
const PASS_GAP_M: f64 = 10.0;
const PASS_GAP_S: f64 = 0.35;
/// Held up: following has limited the car this long (leaky, s), or the car ahead is this
/// much slower than the plan.
const PRESSURE_S: f64 = 0.35;
const SLOW_SHARE: f64 = 0.95;
/// A pass is lost at this distance (m) or time (s), and done with the tail this far ahead of
/// the other's nose, m.
const PASS_LOST_M: f64 = 45.0;
const PASS_MAX_S: f64 = 25.0;
const PASS_DONE_M: f64 = 1.5;
/// An outside pass not alongside ends this close to a braking zone, m plus s at speed.
const PASS_COMMIT_M: f64 = 12.0;
const PASS_COMMIT_S: f64 = 0.3;
/// An inside pass may continue into the braking zone with the nose this far behind the
/// other's tail, m.
const PASS_DIVE_M: f64 = 5.0;
/// Within this gap a car is in the tow and may exceed its plan on a straight, m.
const ATTACK_GAP_M: f64 = 40.0;
/// Closing speed to start a pass on a lap with no braking zone, m/s.
const PASS_CLOSING_MIN_MS: f64 = 0.5;
/// A pass starts only if the nose would get this far past the other's tail before the braking
/// zone at the current closing speed, m.
const PASS_REACH_MARGIN_M: f64 = 1.0;
/// No pass where the line is tighter than this radius, m,
const CORNER_RADIUS_M: f64 = 150.0;
/// or swings more than this across the road (m) over the next stretch (m).
const PASS_LINE_SWING_M: f64 = 1.0;
const PASS_SETTLED_M: f64 = 30.0;
/// A pass whose lane has been off the road this long is given up, s.
const PASS_CRAMPED_S: f64 = 1.0;
/// No new pass this long after one was given up, s.
const PASS_COOLDOWN_S: f64 = 1.5;
/// A lane is blocked by a car this far behind the tail or ahead of the target's nose, m.
const LANE_BLOCK_BEHIND_M: f64 = 3.0;
const LANE_BLOCK_AHEAD_M: f64 = 8.0;

/// Cars beyond this car's stopping distance at this deceleration (m/s^2) plus this margin (m)
/// are ignored.
const RELEVANT_DECEL_MS2: f64 = 6.0;
const RELEVANT_MARGIN_M: f64 = 40.0;
/// A recovering car may be on grass.
const REJOIN_BRAKE_SHARE: f64 = 0.6;

/// A lapping car this close behind and closing moves this car to the outside of the next
/// corner, if that corner is at least this far ahead, m.
const LAPPED_LOOK_M: f64 = 50.0;
const LAPPED_CORNER_M: f64 = 60.0;

/// Default closeness for [`Courtesy::at`], s.
const YIELD_CLOSE_S: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Courtesy {
    /// Share (0-1) by which the follower's planned lap must be quicker.
    pub share: f64,
    /// Close means within this time gap, s.
    pub close_s: f64,
    /// Lift as soon as the yield is on, before the quicker car has pulled out.
    pub lift_early: bool,
}

impl Courtesy {
    /// Lets by a car 1% quicker by plan and proven on the road, within 0.8 s for a while.
    pub const STANDARD: Courtesy = Courtesy {
        share: 0.01,
        close_s: 0.8,
        lift_early: true,
    };

    /// Lifts only after the cars are apart.
    pub fn at(share: f64) -> Courtesy {
        Courtesy {
            share,
            close_s: YIELD_CLOSE_S,
            lift_early: false,
        }
    }
}
const YIELD_PRESSURE_S: f64 = 3.0;
/// A car less than [`YIELD_PLAN_ENOUGH`] quicker by plan must prove it on the road: the time
/// gap, noted at [`YIELD_BINS`] places around the lap, has shrunk by [`YIELD_CLOSED_S`] at one
/// of them since the lap before. The tow and corners repeat every lap, so only a real pace
/// difference adds up. Planned laps were at most 0.36% optimistic in 95% of 900 random-design
/// runs and above 1.5% in 2, so [`YIELD_PLAN_ENOUGH`] needs no proof, and a car boxed in from
/// the start still gets by.
const YIELD_CLOSED_S: f64 = 0.35;
const YIELD_PLAN_ENOUGH: f64 = 0.015;
const YIELD_BINS: usize = 16;
/// Within this distance both cars see each other, so both reach the same verdict, m.
const YIELD_WATCH_M: f64 = 45.0;
/// The car ahead counts a gap only while at this share of its plan or more (closing on a car
/// slowed by a mishap shows nothing).
const YIELD_AT_SPEED: f64 = 0.92;
/// A yield not yet lifting is called off at this gap, s.
const YIELD_CANCEL_S: f64 = 1.0;
/// While lifting: this much under the other car's speed (m/s), never below this share of
/// the plan.
const YIELD_CLOSING_MS: f64 = 8.0;
const YIELD_MIN_SHARE: f64 = 0.75;
/// Lift once the bodies are this far apart across the road (outside the corridor), m.
const YIELD_SEPARATION_M: f64 = CORRIDOR_MARGIN_M + 0.05;
/// The quicker car has pulled out at this lateral distance; then step this far the other
/// way, m.
const YIELD_PULLED_OUT_M: f64 = 0.5;
const YIELD_STEP_M: f64 = 1.0;
/// s.
const YIELD_MAX_S: f64 = 15.0;
/// Slack on lane-move time over the best the lane limits allow.
const YIELD_MOVE_FACTOR: f64 = 1.2;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Yield {
    key: usize,
    since: f64,
    lifting: bool,
    /// -1 left, +1 right, 0 not yet.
    side: f64,
}

/// Time to the braking zone (s), whether it is upon the car, line offset and lane room, m.
struct Road {
    left_s: f64,
    late: bool,
    line: f64,
    lo: f64,
    hi: f64,
}

/// Time within [`YIELD_CLOSE_S`], whether a corner exit fell in it, and when last close.
#[derive(Debug, Clone, Copy, Default)]
struct Close {
    s: f64,
    exit: bool,
    t: f64,
    within: bool,
    /// Gap per place around the lap on the last pass, the place last step, and whether the gap
    /// has closed by [`YIELD_CLOSED_S`] lap on lap.
    bins: [Option<f64>; YIELD_BINS],
    bin: usize,
    closed: bool,
}

impl Close {
    fn held(&self, now: f64) -> bool {
        (now - self.t).abs() < 1e-9 && self.within && self.s >= YIELD_PRESSURE_S && self.exit
    }

    /// Close long enough, and quicker by `share` and proven, or by [`YIELD_PLAN_ENOUGH`] on plan.
    fn earned(&self, now: f64, pace_behind: f64, lap_ahead: f64, share: f64) -> bool {
        self.held(now)
            && pace_behind > 0.0
            && lap_ahead > 0.0
            && ((self.closed && pace_behind <= lap_ahead * (1.0 - share))
                || pace_behind <= lap_ahead * (1.0 - share.max(YIELD_PLAN_ENOUGH)))
    }
}

/// Per other car: closeness both ways, where it was along the track last step and when, and
/// when this car last passed it (0 never).
#[derive(Debug, Clone, Copy, Default)]
struct Behind {
    behind: Close,
    ahead: Close,
    last_ds: f64,
    last_ds_t: f64,
    passed_t: f64,
}

/// Another car this step, in the track frame.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Seen {
    /// Grid index if the runner gives it, else its slot in `nearby`.
    pub key: usize,
    /// CG distance along the track from this car's CG (wrapped, positive ahead) and offset from
    /// the centerline, m.
    pub ds: f64,
    pub offset: f64,
    pub v_along: f64,
    pub v_lat: f64,
    /// Body extent along and across the track about the CG, m.
    pub along: (f64, f64),
    pub across: (f64, f64),
    /// World position and velocity, to recognise it next step.
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub progress: f64,
    /// Positive braking, m/s^2. Measured only when the runner names the car, else 0.
    pub decel: f64,
    /// Planned lap, s (0 unknown).
    pub pace: f64,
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

/// Extent along and across the track of a body pointing `phi` off the track direction:
/// `(min, max)` each.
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

#[derive(Debug, Clone, Copy, PartialEq)]
struct Pass {
    /// Its key and where it should be next step.
    key: usize,
    x: f64,
    y: f64,
    side: f64,
    since: f64,
    /// Time the lane beside it has been off the road, s.
    cramped_s: f64,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Racecraft {
    /// Offset from the racing line, its rate, and this step's acceleration.
    pub shift: f64,
    pub shift_v: f64,
    shift_a: f64,
    /// Launch lane relative to the line, fading with distance.
    hold: f64,
    launched: bool,
    pass: Option<Pass>,
    gave_up_t: Option<f64>,
    /// Leaky time following has limited the car, s.
    pressure: f64,
    lane_cap: f64,
    lane_cap_shift: f64,
    lane_cap_countdown: u32,
    /// Per grid index.
    seen_v: [f64; MAX_SEEN],
    seen_decel: [f64; MAX_SEEN],
    seen_t: [f64; MAX_SEEN],
    /// Share of planned grip available (less in a wake); 0 until measured.
    grip: f64,
    /// Stuck detection ignores time held back by traffic.
    pub held: bool,
    /// Last pass event: 1 started, 2 completed, 3 lost, 4 no room, 5 not alongside into a braking
    /// zone, 6 target gone.
    pub event: u8,
    /// m, infinite for none.
    pub gap: f64,
    pub courtesy: Option<Courtesy>,
    yielding: Option<Yield>,
    behind: [Behind; MAX_SEEN],
    in_corner: bool,
    yields: (u32, u32, Option<usize>),
    pub yield_diag: [u32; 3],
    pub yield_probe: [f64; 4],
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Adjust {
    /// m, m/s, m/s^2.
    pub shift: f64,
    pub shift_v: f64,
    pub shift_a: f64,
    /// m/s, infinite on the line.
    pub v_cap: f64,
    /// m/s^2, infinite with nothing ahead.
    pub accel_cap: f64,
    /// In a tow: on a straight the car may go faster than its plan.
    pub attack: bool,
}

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

pub(crate) fn perceive(
    input: &DriverInput<'_>,
    out: &mut [Seen; MAX_SEEN],
    (from_m, to_m): (f64, f64),
) -> usize {
    let track = input.track;
    let spec = input.spec;
    let length = track.length_m();
    // An unknown body's proportions are estimated from this car's own.
    let front_overhang = spec.body_front_m - spec.cg_to_front_m;
    let rear_overhang = spec.body_rear_m - spec.cg_to_rear_m;
    let tire = spec.body_width_m - spec.track_width_m;
    const CG_SPREAD_M: f64 = 0.35;
    let mut count = 0;
    for (k, o) in input.nearby.iter().enumerate() {
        if o.body_width_m > 0.0 && !(from_m..=to_m).contains(&o.ds_m) {
            continue;
        }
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
            decel: 0.0,
            pace: if known { o.pace_s } else { 0.0 },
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
    // A station behind the lap start is near its end.
    let s = if s < 0.0 { s + n as f64 * ds } else { s };
    let f = (s / ds).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    let a = values.get(i).copied().unwrap_or(0.0);
    let b = values.get(j).copied().unwrap_or(0.0);
    if a.is_infinite() || b.is_infinite() {
        // Keep "none on the lap" infinite rather than NaN.
        return if u == 0.0 { a } else { a.max(b) };
    }
    a + (b - a) * u
}

fn overlaps(a: (f64, f64), b: (f64, f64), margin: f64) -> bool {
    a.0 < b.1 + margin && b.0 < a.1 + margin
}

/// m/s^2.
fn brake_decel(plan: &Plan, v: f64) -> f64 {
    let f = (v / BRAKE_TABLE_DV).max(0.0);
    let i = f.floor() as usize;
    let u = f - f.floor();
    let at = |k: usize| {
        plan.brake_table
            .get(k.min(plan.brake_table.len().saturating_sub(1)))
            .copied()
            .unwrap_or(1.0)
    };
    at(i) + (at(i + 1) - at(i)) * u
}

/// m/s.
pub(crate) const BRAKE_TABLE_DV: f64 = 1.0;

/// Straight-line braking at each multiple of [`BRAKE_TABLE_DV`] past `v_top`, m/s^2, at
/// least 1.
pub(crate) fn brake_table(
    model: &super::model::CarModel,
    limits: &super::profile::Limits,
) -> Vec<f64> {
    let count = (limits.v_top / BRAKE_TABLE_DV).ceil() as usize + 4;
    (0..count)
        .map(|k| {
            let v = k as f64 * BRAKE_TABLE_DV;
            let (fx, _, beta) = limits.brake(v, 0.0);
            (-model.path_accel(v, fx, 0.0, beta)).max(1.0)
        })
        .collect()
}

impl Racecraft {
    fn idle(&self) -> bool {
        self.shift == 0.0
            && self.shift_v == 0.0
            && self.hold == 0.0
            && self.pass.is_none()
            && self.yielding.is_none()
    }

    pub fn manoeuvre(&self) -> (bool, bool) {
        (self.pass.is_some(), self.yielding.is_some())
    }

    pub fn courtesy_debug(&self) -> (u32, u32, Option<usize>) {
        self.yields
    }

    pub fn courtesy_close(&self, key: usize) -> (f64, bool, f64, bool) {
        self.behind.get(key).map_or((0.0, false, 0.0, false), |m| {
            (m.ahead.s, m.ahead.exit, m.behind.s, m.behind.exit)
        })
    }

    pub fn debug(&self) -> (f64, f64, bool, f64) {
        (
            self.shift,
            self.pass.map_or(0.0, |p| p.side) + 10.0 * f64::from(self.event),
            self.held,
            self.pressure,
        )
    }

    /// Called when recovering, or alone and back on the line.
    pub fn reset(&mut self) {
        *self = Racecraft {
            launched: self.launched,
            courtesy: self.courtesy,
            yields: self.yields,
            yield_diag: self.yield_diag,
            behind: self.behind.map(|b| Behind {
                passed_t: b.passed_t,
                ..Behind::default()
            }),
            ..Racecraft::default()
        };
    }

    /// `None` when alone and on the line.
    pub fn update(
        &mut self,
        plan: &Plan,
        input: &DriverInput<'_>,
        lab: Option<&super::LabLane>,
    ) -> Option<Adjust> {
        self.held = false;
        // From a lapping car's distance behind to this car's stopping distance ahead.
        let v_now = input.car.speed_ms();
        let window = (
            -LAPPED_LOOK_M,
            v_now * v_now / (2.0 * RELEVANT_DECEL_MS2) + RELEVANT_MARGIN_M,
        );
        let relevant = input
            .nearby
            .iter()
            .any(|o| o.body_width_m <= 0.0 || (window.0..=window.1).contains(&o.ds_m));
        if !relevant && self.idle() && lab.is_none() {
            return None;
        }
        let line = &plan.line;
        let ds_c = line.ds_c;
        let me = me_of(input);
        let mut seen = [Seen::default(); MAX_SEEN];
        let count = perceive(input, &mut seen, window);
        let line_here = sample(&line.offset, ds_c, me.s);
        // Other cars' offsets are carried to this car's station along the racing line, so a car on
        // the line ahead counts as on the line wherever the line runs.
        for c in seen.iter_mut().take(count) {
            c.offset += line_here - sample(&line.offset, ds_c, me.s + c.ds);
        }
        let named = input.nearby.first().is_some_and(|n| n.body_width_m > 0.0);
        for c in seen.iter_mut().take(count) {
            let k = c.key;
            if !named || k >= MAX_SEEN {
                continue;
            }
            let prev = self.seen_v.get(k).copied().unwrap_or(0.0);
            let last_t = self.seen_t.get(k).copied().unwrap_or(f64::NEG_INFINITY);
            let fresh = (input.t_s - last_t - crate::DT).abs() > 1e-9;
            let raw = if fresh {
                0.0
            } else {
                (prev - c.v_along) / crate::DT
            };
            if let Some(t) = self.seen_t.get_mut(k) {
                *t = input.t_s;
            }
            if let (Some(d), Some(v)) = (self.seen_decel.get_mut(k), self.seen_v.get_mut(k)) {
                let old = if fresh { 0.0 } else { *d };
                *d = old + DECEL_SMOOTHING * (raw - old);
                *v = c.v_along;
                c.decel = *d;
            }
        }
        let cars = seen.get(..count).unwrap_or(&[]);
        // Room here and a little ahead, so following takes over before a narrowing.
        let bound_here = sample(&line.bounds, ds_c, me.s).min(sample(
            &line.bounds,
            ds_c,
            me.s + me.v * BOUND_LOOK_S,
        )) + if lab.is_some() {
            0.0
        } else {
            LANE_EDGE_SLACK_M
        };
        let t = input.t_s;

        // Launch: hold the starting lane, fading with distance.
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
        // A slow car well off its reference (after contact, or launched off the line) re-anchors
        // it where it is, so it pulls away along a lane it can steer.
        let reference = line_here + self.shift;
        if me.v < REANCHOR_MS && (me.offset - reference).abs() > REANCHOR_M {
            self.shift = me.offset - line_here;
            self.shift_v = 0.0;
            self.hold = self.shift;
        }

        let lane_lo = -bound_here;
        let lane_hi = bound_here;
        let half_left = -me.across.0;
        let half_right = me.across.1;

        // Find the car being passed again.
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

        let mut desired = line_here + self.hold;
        let corner = next_corner(plan, me.s);
        let brake_in = sample(&plan.brake_dist, ds_c, me.s);
        // A pass must be alongside (or diving on the inside) this far before the braking zone.
        let commit_m = PASS_COMMIT_M + me.v * PASS_COMMIT_S;

        if let (Some(p), Some(c)) = (self.pass, target) {
            let done = me.tail() > c.front() + PASS_DONE_M;
            let lost = c.tail() - me.front() > PASS_LOST_M || t - p.since > PASS_MAX_S;
            let lane = pass_lane(&c, p.side, half_left, half_right);
            // Without room on that side the lane holds at the edge, which puts this car behind
            // and lets following take over; the pass is given up if that lasts.
            let room = lane >= lane_lo && lane <= lane_hi;
            let cramped_s = if room { 0.0 } else { p.cramped_s + crate::DT };
            // Into a braking zone an outside pass continues only alongside. On the inside the
            // car may stay close behind: the other car turns in toward it only as following
            // holds this car back.
            let overlap = me.front() - c.tail();
            let inside = corner.0 == p.side;
            let braking_soon = brake_in < commit_m;
            let dive = inside && overlap > -PASS_DIVE_M;
            let abort = lost
                || cramped_s > PASS_CRAMPED_S
                || (!room && overlap < 0.0)
                || (braking_soon && !dive && overlap < 0.0);
            self.event = if done {
                2
            } else if lost {
                3
            } else if cramped_s > PASS_CRAMPED_S {
                4
            } else if abort {
                5
            } else {
                self.event
            };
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
                    cramped_s,
                    ..p
                });
            }
        } else if self.pass.is_some() {
            self.pass = None;
            self.event = 6;
        }

        // Being lapped: move to the outside of the next corner while it is far enough off.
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

        // Courtesy.
        let road_s = (brake_in - commit_m) / me.v.max(1.0);
        let mut yield_cap = f64::INFINITY;
        if let Some(rule) = self.courtesy {
            let road = Road {
                left_s: road_s,
                late: brake_in < commit_m,
                line: line_here,
                lo: lane_lo,
                hi: lane_hi,
            };
            let (lane, cap) = self.courtesy_step(plan, input, &me, cars, &road, rule);
            if let Some(lane) = lane {
                desired = lane;
            }
            yield_cap = cap;
        }

        // Defend: cover the inside of the next corner.
        if plan.defend
            && self.pass.is_none()
            && self.yielding.is_none()
            && let Some(lane) = defend_lane(input, &me, cars, corner, line_here, bound_here)
        {
            desired = lane;
        }

        // An experiment's lane replaces every pass and courtesy decision.
        if let Some(l) = lab {
            self.pass = None;
            desired = line_here + sample(&l.shift, ds_c, me.s);
        }

        // Side by side: stay on this car's side of every car alongside, with a body clearance.
        let mut lo = lane_lo;
        let mut hi = lane_hi;
        let mut squeezed_by_ahead = false;
        for c in cars {
            let closing = (c.v_along - me.v_along).max(0.0);
            // Into a braking zone, a car close behind on the inside has dived: treat it as
            // alongside.
            let inside = corner.0 != 0.0 && (c.offset - me.offset) * corner.0 > 0.0;
            let dived = brake_in < commit_m && inside;
            let behind = if dived {
                PASS_DIVE_M
            } else {
                ALONGSIDE_BEHIND_M
            } + BEHIND_CLOSING_S * closing;
            let alongside =
                c.tail() < me.front() + ALONGSIDE_AHEAD_M && c.front() > me.tail() - behind;
            if !alongside {
                continue;
            }
            let right_of_me = c.offset > me.offset
                || (c.offset == me.offset && (c.x, c.y) > (input.car.x, input.car.y));
            // Room for its width on its side, or at the road's edge if it is beyond the road.
            if right_of_me {
                let its = c.offset.min(lane_hi);
                hi = hi.min(its + c.across.0 - SIDE_CLEARANCE_M - half_right);
            } else {
                let its = c.offset.max(lane_lo);
                lo = lo.max(its + c.across.1 + SIDE_CLEARANCE_M + half_left);
            }
            if c.ds > 0.0 || (c.ds == 0.0 && (c.x, c.y) > (input.car.x, input.car.y)) {
                squeezed_by_ahead = true;
            }
        }
        let squeezed = lo > hi;
        let lane = if squeezed {
            (0.5 * (lo + hi)).clamp(lane_lo, lane_hi)
        } else {
            desired.clamp(lo, hi)
        };

        // Following: every car ahead in the corridor from here to the lane.
        let corridor = (
            me.offset.min(lane) - half_left,
            me.offset.max(lane) + half_right,
        );
        // Short gap on a straight (close in the tow), longer into braking zones and bends.
        let gap_s = if brake_in < commit_m
            || sample(&line.curvature, ds_c, me.s).abs() > 1.0 / CORNER_RADIUS_M
        {
            GAP_TIME_S
        } else {
            GAP_TIME_STRAIGHT_S
        };
        let mut accel_cap = f64::INFINITY;
        let mut follow_cap = f64::INFINITY;
        let mut leader: Option<(f64, Seen)> = None;
        // In a bend the tires carry the turn too, so less is left for braking.
        let my_brake = {
            let kappa = sample(&line.curvature, ds_c, me.s)
                .abs()
                .max(sample(&line.curvature, ds_c, me.s + me.v * 0.5).abs());
            let use_lat = (me.v * me.v * kappa / plan.limits.a_lat(me.v).max(1.0)).min(1.0);
            brake_decel(plan, me.v.max(5.0)) * (1.0 - use_lat * use_lat).max(0.1).sqrt()
        };
        for c in cars {
            let gap = c.tail() - me.front();
            if c.ds <= 0.0 || gap > FOLLOW_HORIZON_M || gap < -0.5 * (me.along.1 - me.along.0) {
                continue;
            }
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
            let (cap, a) = follow(plan, &me, c, gap, my_brake, gap_s);
            follow_cap = follow_cap.min(cap);
            accel_cap = accel_cap.min(a);
            // The nearest car ahead leads; an exact tie goes by position, not grid order.
            let rank = |g: f64, o: &Seen| (g, (o.offset - me.offset).abs(), o.x, o.y);
            if leader.is_none_or(|(g, o)| rank(gap, c) < rank(g, &o)) {
                leader = Some((gap, *c));
            }
        }
        self.gap = leader.map_or(f64::INFINITY, |(g, _)| g);
        // In a tow or passing, the car may have more drive than its clean-air plan.
        let attack = self.pass.is_some() || leader.is_some_and(|(g, _)| g < ATTACK_GAP_M);
        if squeezed && squeezed_by_ahead {
            accel_cap = accel_cap.min(-SQUEEZE_BRAKE_SHARE * my_brake);
        }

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

        // Start a pass.
        let cooling = self.gave_up_t.is_some_and(|g| t - g < PASS_COOLDOWN_S);
        if self.pass.is_none()
            && !cooling
            && lab.is_none()
            && self.yielding.is_none()
            && let Some((gap, c)) = leader
        {
            let near = gap < PASS_GAP_M.max(PASS_GAP_S * me.v);
            let p_there = sample(&plan.speed, ds_c, me.s + c.ds);
            let slow = c.v_along < SLOW_SHARE * p_there;
            let pressing = self.pressure > PRESSURE_S;
            let lapping = c.progress + 0.5 * input.track.length_m() < me.progress;
            // Owed a yield: pull out on a straight with road enough.
            let owed = self.courtesy.is_some_and(|rule| {
                self.owed(
                    super::control::pace_now(plan, input),
                    &me,
                    &c,
                    input.track.length_m(),
                    t,
                    rule.share,
                )
            });
            if owed {
                self.yield_diag[2] += 1;
            }
            let wants_pass = near && (slow || pressing || lapping);
            let wants = (owed || wants_pass) && !squeezed;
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
            // Pull out only if alongside before the next braking zone at the current closing
            // speed, or close enough to stay on the inside into it. A slow car ahead is passed
            // whenever there is room.
            let p_here = sample(&plan.speed, ds_c, me.s);
            let reaches = |side: f64| {
                // Held back, following eats the closing speed: use the plan's speed here instead.
                let closing = (me.v_along - c.v_along).max(p_here - c.v_along).max(0.0);
                // No braking zone on the lap: any closing speed will do.
                if !brake_in.is_finite() {
                    return closing > PASS_CLOSING_MIN_MS;
                }
                let time_left = (brake_in - commit_m).max(0.0) / me.v.max(1.0);
                let needed = if side == corner.0 {
                    gap - PASS_DIVE_M
                } else {
                    gap + PASS_REACH_MARGIN_M
                };
                closing * time_left >= needed
            };
            // Out-braking: close behind into a braking zone, take the inside.
            let braking = brake_in < commit_m;
            let dives = |side: f64| braking && side == corner.0 && gap < PASS_DIVE_M;
            // Not in a corner or where the line still swings across the road (a corner exit).
            let ahead = sample(&line.offset, ds_c, me.s + PASS_SETTLED_M);
            let straight = sample(&line.curvature, ds_c, me.s).abs() < 1.0 / CORNER_RADIUS_M
                && (ahead - line_here).abs() < PASS_LINE_SWING_M;
            let owed_room = |side: f64| {
                let d = (pass_lane(&c, side, half_left, half_right) - me.offset).abs();
                let v_max = (LANE_SPEED_PER_MS * me.v).clamp(0.1, LANE_SPEED);
                let move_s = YIELD_MOVE_FACTOR * (d / v_max).max(2.0 * (d / LANE_ACCEL).sqrt());
                let by_s = (c.front() - me.tail() + PASS_DONE_M) / YIELD_CLOSING_MS;
                road_s >= move_s + by_s
            };
            let side = side.filter(|&s| {
                (wants_pass && (slow || (straight && reaches(s)) || dives(s)))
                    || (owed && straight && owed_room(s))
            });
            if let Some(side) = side {
                if owed {
                    self.yield_diag[0] += 1;
                }
                self.pass = Some(Pass {
                    key: c.key,
                    x: c.x + c.vx * crate::DT,
                    y: c.y + c.vy * crate::DT,
                    side,
                    since: t,
                    cramped_s: 0.0,
                });
                self.pressure = 0.0;
                self.event = 1;
            }
        }

        let target_shift = lane - line_here;
        let v_max = (LANE_SPEED_PER_MS * me.v).min(LANE_SPEED);
        let w = LANE_OMEGA;
        // An experiment's lane feeds its own rate and acceleration forward.
        let a = match lab {
            Some(l) if (lane - desired).abs() < 1e-9 => {
                let h = ds_c;
                let (a0, a1, a2) = (
                    sample(&l.shift, ds_c, me.s - h),
                    sample(&l.shift, ds_c, me.s),
                    sample(&l.shift, ds_c, me.s + h),
                );
                let v = me.v_along.max(0.0);
                let (ff_v, ff_a) = (
                    (a2 - a0) / (2.0 * h) * v,
                    (a2 - 2.0 * a1 + a0) / (h * h) * v * v,
                );
                w * w * (target_shift - self.shift) + 2.0 * w * (ff_v - self.shift_v) + ff_a
            }
            _ => w * w * (target_shift - self.shift) - 2.0 * w * self.shift_v,
        }
        .clamp(-LANE_ACCEL, LANE_ACCEL);
        let v_new = (self.shift_v + a * crate::DT).clamp(-v_max, v_max);
        self.shift_a = (v_new - self.shift_v) / crate::DT;
        self.shift_v = v_new;
        self.shift += self.shift_v * crate::DT;
        // Where the line swings across faster than the lane may move, the lane runs along the edge
        // bound.
        let (edge_lo, edge_hi) = (lane_lo - line_here, lane_hi - line_here);
        if self.shift < edge_lo {
            self.shift = edge_lo;
            self.shift_v = self.shift_v.max(0.0);
            self.shift_a = self.shift_a.max(0.0);
        } else if self.shift > edge_hi {
            self.shift = edge_hi;
            self.shift_v = self.shift_v.min(0.0);
            self.shift_a = self.shift_a.min(0.0);
        }
        let alone = cars.is_empty()
            && self.pass.is_none()
            && self.hold == 0.0
            && lab.is_none()
            && self.yielding.is_none();
        if alone && self.shift.abs() < LANE_IDLE_M && self.shift_v.abs() < LANE_IDLE_MS {
            self.shift = 0.0;
            self.shift_v = 0.0;
            self.shift_a = 0.0;
            return None;
        }

        // The lane's corner speed.
        let lane_shift = self.shift.abs().max(target_shift.abs());
        // In a wake the car has less downforce than planned. The loss is measured against clean-air
        // downforce at that speed; the worst recent value is held and recovers slowly.
        let last = input.last;
        // The downforce was made at the speed the last step started from.
        let v_made = (last.speed_ms - last.ax_body_ms2 * crate::DT).max(0.0);
        let clean = (plan.model.q_front + plan.model.q_rear) * v_made * v_made;
        let weight = plan.model.m * plan.model.g;
        let grip_now = if clean > 1.0 {
            ((weight + last.downforce_front_n + last.downforce_rear_n) / (weight + clean))
                .clamp(MIN_GRIP_SHARE, 1.0)
        } else {
            1.0
        };
        let held = if self.grip > 0.0 { self.grip } else { 1.0 };
        self.grip = grip_now.min(held + crate::DT / GRIP_RECOVER_S).min(1.0);
        // Passing, the car will be out of the wake by the corner.
        let short = self.grip < GRIP_CHECK && self.pass.is_none();
        let lane_cap = if lab.is_some() {
            // The experiment's lane has its own profile: only the wake's grip is checked.
            if short {
                lane_speed_cap(plan, input.track, me.s, me.v, 0.0, self.grip)
            } else {
                f64::INFINITY
            }
        } else if lane_shift > LANE_CHECK_M || short {
            let sign_shift = if target_shift.abs() >= self.shift.abs() {
                target_shift
            } else {
                self.shift
            };
            if self.lane_cap_countdown == 0 || (sign_shift - self.lane_cap_shift).abs() > 0.3 {
                let grip = if short { self.grip } else { 1.0 };
                self.lane_cap = lane_speed_cap(plan, input.track, me.s, me.v, sign_shift, grip);
                self.lane_cap_shift = sign_shift;
                self.lane_cap_countdown = LANE_CHECK_STEPS;
            }
            self.lane_cap_countdown -= 1;
            self.lane_cap
        } else {
            self.lane_cap_countdown = 0;
            f64::INFINITY
        };
        let v_cap = lane_cap.min(follow_cap).min(yield_cap);

        Some(Adjust {
            shift: self.shift,
            shift_v: self.shift_v,
            shift_a: self.shift_a,
            v_cap,
            accel_cap,
            attack: attack || lab.is_some_and(|l| l.attack),
        })
    }
}

impl Racecraft {
    /// Courtesy bookkeeping for this step, and the speed to lift to while letting a quicker car
    /// by (infinite when not lifting).
    ///
    /// A car close behind for [`YIELD_PRESSURE_S`] with a corner exit in that time, from the second
    /// lap on, that has earned it ([`Close::earned`]) is let by: this car holds its line, and once
    /// that car has pulled out on a straight with road enough, lifts until its tail is clear. The
    /// yield ends at the next braking zone. One car at a time; never to a car this car passed
    /// within its own lap time. The quicker car knows it is owed ([`Racecraft::owed`]).
    fn courtesy_step(
        &mut self,
        plan: &Plan,
        input: &DriverInput<'_>,
        me: &Me,
        cars: &[Seen],
        road: &Road,
        rule: Courtesy,
    ) -> (Option<f64>, f64) {
        let (road_s, late) = (road.left_s, road.late);
        let t = input.t_s;
        let line = &plan.line;
        let ds_c = line.ds_c;
        let length = input.track.length_m();
        let straight = sample(&line.curvature, ds_c, me.s).abs() < 1.0 / CORNER_RADIUS_M;
        let exit_now = self.in_corner && straight;
        self.in_corner = !straight;
        let step = |last: f64| (t - last - crate::DT).abs() < 1e-9;
        // Time close builds while within the gap and drains at half rate otherwise, so a gap
        // hovering at the limit still counts; a car out of sight starts again.
        let at_speed = me.v >= YIELD_AT_SPEED * sample(&plan.speed, line.ds_c, me.s);
        let bin =
            ((me.s / length.max(1.0)).clamp(0.0, 1.0) * YIELD_BINS as f64) as usize % YIELD_BINS;
        let tally = |close: bool, within: bool, gap: (Option<f64>, bool), c: &mut Close| {
            if !step(c.t) {
                *c = Close::default();
            }
            let (gap_any, counts) = gap;
            let gap_s = gap_any.filter(|_| counts);
            if bin != c.bin {
                if let Some(slot) = c.bins.get_mut(bin) {
                    if let (Some(g), Some(before)) = (gap_s, *slot) {
                        c.closed |= before - g >= YIELD_CLOSED_S;
                    }
                    *slot = gap_s;
                }
                c.bin = bin;
            }
            if close {
                c.s += crate::DT;
                c.exit |= exit_now;
            } else {
                c.s = (c.s - 0.5 * crate::DT).max(0.0);
                if c.s == 0.0 {
                    c.exit = false;
                }
            }
            c.within = within;
            c.t = t;
        };
        for c in cars {
            let Some(m) = self.behind.get_mut(c.key) else {
                continue;
            };
            if step(m.last_ds_t) && m.last_ds > 0.0 && c.ds <= 0.0 {
                m.passed_t = t;
            }
            m.last_ds = c.ds;
            m.last_ds_t = t;
            // Distance between bodies over the follower's speed: the same figure from either car.
            let behind = me.tail() - c.front();
            let v_behind = c.v_along.max(1.0);
            tally(
                c.ds < 0.0 && behind < rule.close_s * v_behind,
                c.ds < 0.0 && behind < YIELD_CANCEL_S * v_behind,
                (
                    (c.ds < 0.0 && behind < YIELD_WATCH_M).then(|| behind.max(0.0) / v_behind),
                    at_speed,
                ),
                &mut m.behind,
            );
            let ahead = c.tail() - me.front();
            let v_me = me.v_along.max(1.0);
            tally(
                c.ds > 0.0 && ahead < rule.close_s * v_me,
                c.ds > 0.0 && ahead < YIELD_CANCEL_S * v_me,
                (
                    (c.ds > 0.0 && ahead < YIELD_WATCH_M).then(|| ahead.max(0.0) / v_me),
                    // Judged by this car's own plan there.
                    c.v_along
                        >= (YIELD_AT_SPEED - 0.02) * sample(&plan.speed, line.ds_c, me.s + c.ds),
                ),
                &mut m.ahead,
            );
        }
        // Time for the other car to get by with this car lifting, s.
        let pass_s = |c: &Seen| (me.front() - c.tail() + PASS_DONE_M) / YIELD_CLOSING_MS;

        if let Some(y) = self.yielding {
            let found = cars.iter().find(|c| c.key == y.key);
            let keep = found.and_then(|c| {
                let done = c.tail() > me.front() + PASS_DONE_M;
                let gap = me.tail() - c.front();
                let opened = !y.lifting && gap > YIELD_CANCEL_S * c.v_along.max(1.0);
                let expired = t - y.since > YIELD_MAX_S;
                if done {
                    self.yields.1 += 1;
                    self.yields.2 = Some(c.key);
                }
                (!(done || opened || late || expired)).then_some(c)
            });
            let Some(c) = keep else {
                // The time close restarts; the proof stands.
                if let Some(m) = self.yielding.and_then(|y| self.behind.get_mut(y.key)) {
                    m.behind = Close {
                        bins: m.behind.bins,
                        bin: m.behind.bin,
                        closed: m.behind.closed,
                        t: m.behind.t,
                        ..Close::default()
                    };
                }
                self.yielding = None;
                return (None, f64::INFINITY);
            };
            let sep =
                (me.offset + me.across.0 - c.right()).max(c.left() - (me.offset + me.across.1));
            self.yield_probe = [sep, road_s, pass_s(c), c.key as f64];
            let apart = sep >= YIELD_SEPARATION_M || rule.lift_early;
            let lifting = y.lifting || (apart && straight && road_s >= pass_s(c));
            if lifting && !y.lifting {
                self.yield_diag[1] += 1;
            }
            let rel = c.offset - me.offset;
            let side = if y.side == 0.0 && rel.abs() > YIELD_PULLED_OUT_M {
                -rel.signum()
            } else {
                y.side
            };
            self.yielding = Some(Yield { lifting, side, ..y });
            let lane = (side != 0.0)
                .then(|| (road.line + side * YIELD_STEP_M).clamp(road.lo, road.hi.max(road.lo)));
            let cap = if lifting {
                let floor = YIELD_MIN_SHARE * sample(&plan.speed, ds_c, me.s);
                (c.v_along - YIELD_CLOSING_MS).max(floor)
            } else {
                f64::INFINITY
            };
            return (lane, cap);
        }

        if self.pass.is_some() || me.progress < length || plan.lap_s <= 0.0 {
            return (None, f64::INFINITY);
        }
        let my_pace = super::control::pace_now(plan, input);
        let candidate = cars
            .iter()
            .filter(|c| {
                self.behind.get(c.key).is_some_and(|m| {
                    c.ds < 0.0
                        && m.behind.earned(t, c.pace, my_pace, rule.share)
                        && (m.passed_t == 0.0 || t - m.passed_t > plan.lap_s)
                })
                    // Not on the first lap, nor for a lapping car (it has its own rule).
                    && c.progress >= length
                    && c.progress < me.progress + 0.5 * length
                    && straight
                    && road_s >= pass_s(c)
            })
            .max_by(|a, b| a.ds.total_cmp(&b.ds).then(a.key.cmp(&b.key)));
        if let Some(c) = candidate {
            self.yielding = Some(Yield {
                key: c.key,
                since: t,
                lifting: false,
                side: 0.0,
            });
            self.yields.0 += 1;
        }
        (None, f64::INFINITY)
    }

    /// The same test car `c` makes of this car from its side.
    fn owed(&self, my_pace: f64, me: &Me, c: &Seen, length: f64, t: f64, share: f64) -> bool {
        c.ds > 0.0
            && me.progress >= length
            && c.progress >= length
            && c.progress < me.progress + 0.5 * length
            && self
                .behind
                .get(c.key)
                .is_some_and(|m| m.ahead.earned(t, my_pace, c.pace, share))
    }
}

/// Following car `c`, `gap` m ahead (tail to nose): a speed cap and an acceleration limit.
///
/// The car ahead is assumed to keep its current share of this car's profile. The cap is the
/// speed from which this car, braking at `brake` (m/s^2), still gets down to the other car's
/// speed at every point before reaching it. The acceleration limit is a critically damped loop
/// on the gap and on the speed difference to the other car's pace carried to this position, so
/// a follower does not brake early because the car ahead got to the braking zone first.
fn follow(plan: &Plan, me: &Me, c: &Seen, gap: f64, brake: f64, gap_s: f64) -> (f64, f64) {
    let line = &plan.line;
    let ds = line.ds_c;
    let v = me.v_along.max(0.0);
    let v_lead = c.v_along.max(0.0);
    let keep = GAP_MIN_M + gap_s * v;
    let room = gap - keep;
    let s_lead = me.s + c.ds;
    let p_lead = sample(&plan.speed, ds, s_lead).max(1.0);
    let share = (v_lead / p_lead).clamp(0.0, MAX_PACE_SHARE);
    let pace_here = share * sample(&plan.speed, ds, me.s);
    // Cars accelerate and brake differently from this car's profile.
    let pace = pace_here.clamp(v_lead - PACE_BAND_MS, v_lead + PACE_BAND_MS);
    let w = GAP_OMEGA;
    // With room in hand the cap does the braking; inside the kept gap the loop eases it out.
    let control = if room > 0.0 {
        f64::INFINITY
    } else {
        w * w * room + 2.0 * w * (pace - v)
    };
    let b = FOLLOW_BRAKE_SHARE * brake;
    let horizon = v * v / (2.0 * b) + 2.0 * ds;
    let mut cap = (v_lead * v_lead + 2.0 * b * room).max(0.0).sqrt();
    // A car braking harder than this car plans to: both braking to a stop is the worst case.
    if c.decel > b {
        let stop = v_lead * v_lead / (2.0 * c.decel);
        cap = cap.min((2.0 * b * (room + stop)).max(0.0).sqrt());
    }
    let mut x = FOLLOW_STRIDE_M;
    while room + x < horizon && x < LANE_HORIZON_M {
        let v_x = share * sample(&plan.speed, ds, s_lead + x);
        cap = cap.min((v_x * v_x + 2.0 * b * (room + x)).max(0.0).sqrt());
        x += FOLLOW_STRIDE_M;
    }
    (cap, control)
}

/// Offset of this car's center beside car `c` on `side` (-1 left, +1 right), m.
fn pass_lane(c: &Seen, side: f64, half_left: f64, half_right: f64) -> f64 {
    if side < 0.0 {
        c.left() - SIDE_CLEARANCE_M - half_right
    } else {
        c.right() + SIDE_CLEARANCE_M + half_left
    }
}

/// A side with room and free of other cars; the inside of the next corner if both are.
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

/// Toward the inside of the next corner by up to [`super::DEFEND_SHIFT_M`], within the lane's
/// room, while a rival (not lapping) is within [`super::DEFEND_BEHIND_M`] behind and the corner
/// within [`super::DEFEND_CORNER_M`]. A centerline offset, m.
fn defend_lane(
    input: &DriverInput<'_>,
    me: &Me,
    cars: &[Seen],
    corner: (f64, f64),
    line_here: f64,
    bound_here: f64,
) -> Option<f64> {
    let (dir, dist) = corner;
    if dir == 0.0 || dist > super::DEFEND_CORNER_M {
        return None;
    }
    let length = input.track.length_m();
    let rival = cars.iter().any(|c| {
        c.ds < 0.0
            && me.tail() - c.front() < super::DEFEND_BEHIND_M
            && c.progress < me.progress + 0.5 * length
    });
    if !rival {
        return None;
    }
    let room = bound_here.max(0.0);
    let inside = (line_here + dir * super::DEFEND_SHIFT_M).clamp(-room, room);
    Some(if (inside - line_here) * dir > 0.0 {
        inside
    } else {
        line_here
    })
}

fn next_corner(plan: &Plan, s: f64) -> (f64, f64) {
    let n = plan.corner_dir.len().max(1);
    let i = ((s / plan.line.ds_c).max(0.0).floor() as usize) % n;
    (
        plan.corner_dir.get(i).copied().unwrap_or(0.0),
        plan.corner_dist.get(i).copied().unwrap_or(f64::INFINITY),
    )
}

/// Highest speed now for a lane `shift` m off the line at `grip` of the planned grip: the
/// planned speed scaled where the lane is tighter or grip short, then braking back to here.
fn lane_speed_cap(
    plan: &Plan,
    track: &crate::track::TrackModel,
    s: f64,
    v: f64,
    shift: f64,
    grip: f64,
) -> f64 {
    let line = &plan.line;
    let n = line.len();
    if n == 0 || track.sample_count() != n {
        return f64::INFINITY;
    }
    let ds = line.ds_c;
    let f = (s / ds).max(0.0);
    let i0 = f.floor() as usize;
    let frac = f - f.floor();
    let steps = (LANE_HORIZON_M / ds).ceil() as usize;
    let at = |k: isize| (i0 as isize + k).rem_euclid(n as isize) as usize;
    let line_off = |i: usize| line.offset.get(i).copied().unwrap_or(0.0);
    let lane_off = |i: usize| {
        let bound = line.bounds.get(i).copied().unwrap_or(0.0) + LANE_EDGE_SLACK_M;
        (line_off(i) + shift).clamp(-bound, bound)
    };
    // Curvature at offset `w(i)`: the centerline's at that offset plus the offset's own bending,
    // over a chord of `2 h` samples.
    let h = LANE_CHORD_SAMPLES;
    let span = (h as f64 * ds) * (h as f64 * ds);
    let curvature = |i: usize, k: isize, w: &dyn Fn(usize) -> f64| {
        let kc = track.sample(i).curvature;
        let bend = (w(at(k + h)) - 2.0 * w(i) + w(at(k - h))) / span;
        (kc + bend) / (1.0 - kc * w(i)).max(0.3)
    };
    let mut cap = f64::INFINITY;
    for k in 1..=steps as isize {
        let i = at(k);
        let x = (k as f64 - frac) * ds;
        let p = plan.speed.get(i).copied().unwrap_or(0.0);
        let kappa_lane = curvature(i, k, &lane_off);
        let kappa_line = curvature(i, k, &line_off);
        let need = p * p * kappa_lane.abs();
        let used = p * p * kappa_line.abs();
        let ok = grip * used.max(LANE_GRIP_SHARE * plan.limits.a_lat(p));
        if need > ok && need > 0.0 {
            let v_k = p * (ok / need).sqrt();
            let b = LANE_BRAKE_SHARE * grip * brake_decel(plan, v_k);
            cap = cap.min((v_k * v_k + 2.0 * b * x).sqrt());
        }
        if x > v * v / (2.0 * 6.0) + 20.0 {
            break;
        }
    }
    cap
}

/// A recovering car stops a body clearance short of any car ahead overlapping it across the
/// road, at a share of its braking.
pub(crate) fn rejoin_cap(plan: &Plan, input: &DriverInput<'_>) -> f64 {
    if input.nearby.is_empty() {
        return f64::INFINITY;
    }
    let me = me_of(input);
    let mut seen = [Seen::default(); MAX_SEEN];
    let count = perceive(input, &mut seen, (0.0, FOLLOW_HORIZON_M));
    let b = FOLLOW_BRAKE_SHARE * brake_decel(plan, me.v.max(5.0)) * REJOIN_BRAKE_SHARE;
    let mine = (me.offset + me.across.0, me.offset + me.across.1);
    seen.get(..count)
        .unwrap_or(&[])
        .iter()
        .filter(|c| c.ds > 0.0 && overlaps(mine, (c.left(), c.right()), CORRIDOR_MARGIN_M))
        .map(|c| {
            let room = c.tail() - me.front() - GAP_MIN_M;
            let v_lead = c.v_along.max(0.0);
            (v_lead * v_lead + 2.0 * b * room).max(0.0).sqrt()
        })
        .fold(f64::INFINITY, f64::min)
}

/// Whether a recovering car off the road should wait: a car is coming up behind on the road,
/// closing, within `window_s`.
pub(crate) fn rejoin_wait(input: &DriverInput<'_>, window_s: f64) -> bool {
    if input.nearby.is_empty() {
        return false;
    }
    let me = me_of(input);
    let mut seen = [Seen::default(); MAX_SEEN];
    let count = perceive(input, &mut seen, (f64::NEG_INFINITY, f64::INFINITY));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_station_behind_the_start_of_the_lap_is_near_its_end() {
        let values: Vec<f64> = (0..10).map(f64::from).collect();
        // 10 samples 2 m apart: -1 m is halfway between the last sample and the first.
        assert!((sample(&values, 2.0, -1.0) - 4.5).abs() < 1e-12);
        assert!((sample(&values, 2.0, 3.0) - 1.5).abs() < 1e-12);
    }

    #[test]
    fn no_braking_zone_on_the_lap_is_an_infinite_distance_not_nan() {
        let values = vec![f64::INFINITY; 8];
        assert_eq!(sample(&values, 2.0, 5.3), f64::INFINITY);
        assert_eq!(sample(&values, 2.0, 4.0), f64::INFINITY);
    }
}
