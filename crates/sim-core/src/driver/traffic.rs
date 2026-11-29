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
//!   road, and leaves a car alongside room for its body on its side of the road. A lane off
//!   the line through a corner is tighter or wider than the line, and in another car's wake the
//!   car has less downforce than its plan: the speed target is capped for both (the planned
//!   speed scaled by the lane's real curvature against the line's and by the measured grip,
//!   with the braking needed to get there).
//! - **A following limit.** For every car ahead whose body overlaps the corridor between the
//!   car's current lateral position and its target lane: a speed cap that brakes in time to
//!   be a kept gap behind where that car will be slowest (its share of this car's profile
//!   carried ahead; when it brakes harder than this car plans to, as if it were stopping), with
//!   the braking a bend leaves; and, inside the kept gap, a loop that eases the car back out.
//!   Other cars are compared at this car's station: their offsets are carried along the racing
//!   line.
//!
//! Decisions are deterministic and depend only on the [`super::DriverInput`]: the car ahead in
//! track terms has the right of way, and a squeeze is resolved by the car further back giving
//! way (an exact tie by world position), so two cars never wait for each other.
//!
//! With no other car in sight and the lane back on the line the module returns `None` and the
//! controller runs exactly as in a time trial, bit for bit.
//!
//! **Giving way** ([`Courtesy::STANDARD`], on in every race unless the driver is built with
//! `with_courtesy(None)`): a car lets a car by whose planned lap is clearly quicker and that has
//! shown it on the road, once it has been close behind for a while (`Racecraft::courtesy_step`,
//! `Racecraft::owed`, the driver README). With the rule off nothing here changes.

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
/// Squeezed beside a car level or ahead with no room for both, the car brakes with this share
/// of its braking to drop in behind.
const SQUEEZE_BRAKE_SHARE: f64 = 0.7;
/// Corridor margin: a car ahead within this lateral distance of the corridor is followed, m.
const CORRIDOR_MARGIN_M: f64 = 0.35;
/// Gap kept behind a car being followed: this much plus the time gap times speed, m.
const GAP_MIN_M: f64 = 1.5;
const GAP_TIME_S: f64 = 0.15;
const GAP_TIME_STRAIGHT_S: f64 = 0.06;
/// Gap control inside the kept gap: natural frequency (rad/s), and how far the pace it holds
/// may differ from the other car's speed (m/s).
const GAP_OMEGA: f64 = 2.0;
const PACE_BAND_MS: f64 = 3.0;
/// Share of this car's straight-line braking that following and lane caps plan with.
const FOLLOW_BRAKE_SHARE: f64 = 0.8;
/// Cars further ahead than this many seconds of closing, or meters, are not followed yet.
const FOLLOW_HORIZON_M: f64 = 150.0;
/// The other car's speed ahead is sampled this often along the track, m.
const FOLLOW_STRIDE_M: f64 = 6.0;
/// A car ahead is assumed to drive at most this share of this car's own profile.
const MAX_PACE_SHARE: f64 = 1.3;
/// Smoothing of another car's measured deceleration per step (about 20 ms).
const DECEL_SMOOTHING: f64 = 0.2;

/// Lane dynamics: natural frequency (rad/s), lateral acceleration limit (m/s^2), and lateral
/// speed limit (m/s, and per m/s of forward speed).
const LANE_OMEGA: f64 = 1.6;
const LANE_ACCEL: f64 = 4.0;
const LANE_SPEED: f64 = 3.0;
const LANE_SPEED_PER_MS: f64 = 0.15;
/// The lane snaps back to the line (racecraft goes idle) within these limits, m and m/s.
const LANE_IDLE_M: f64 = 0.005;
const LANE_IDLE_MS: f64 = 0.01;
/// The lane keeps this much inside the racing line's own edge bound, m (off the line the car
/// tracks its lane less closely than its line, and the grass costs far more than the room).
const LANE_EDGE_SLACK_M: f64 = -0.3;
/// The lane's room across the road is the least of here and this far ahead, s.
const BOUND_LOOK_S: f64 = 0.5;
/// A lane this far off the line gets a corner-speed check, m.
const LANE_CHECK_M: f64 = 0.25;
/// The lane's corner check: grip share of the line's limit, horizon (m), and how often it is
/// recomputed (steps).
const LANE_GRIP_SHARE: f64 = 0.96;
const LANE_HORIZON_M: f64 = 260.0;
const LANE_CHECK_STEPS: u32 = 4;
/// The lane's corner check brakes with this share of the car's straight-line braking (scaled
/// by its grip): close to what its own profile brakes with, so a car behind another does not
/// brake far earlier than its plan.
const LANE_BRAKE_SHARE: f64 = 0.95;
/// The lane's curvature is measured over this many samples either side.
const LANE_CHORD_SAMPLES: isize = 3;

/// Grip below this share of the plan's gets the corner-speed check; the measured share is never
/// taken below this; and a loss is held, recovering over this time, s.
const GRIP_CHECK: f64 = 0.995;
const MIN_GRIP_SHARE: f64 = 0.7;
const GRIP_RECOVER_S: f64 = 1.0;

/// The launch lane is held for about this much distance, m (it fades with distance driven).
const LAUNCH_HOLD_M: f64 = 160.0;
/// A slow car this far off its reference re-anchors the reference to where it is, m and m/s.
const REANCHOR_M: f64 = 1.5;
const REANCHOR_MS: f64 = 8.0;

/// Passing: start when the car ahead in the corridor is within this gap (m, and seconds at
/// the current speed) and the car is being held up.
const PASS_GAP_M: f64 = 10.0;
const PASS_GAP_S: f64 = 0.35;
/// Held up: following has limited the car for this long (a leaky integral, s), or the car
/// ahead is this much slower than the plan at its position.
const PRESSURE_S: f64 = 0.35;
const SLOW_SHARE: f64 = 0.95;
/// A pass is given up when the target is this far ahead (m), after this long (s), and is
/// complete when the car's tail is this far ahead of the other's nose, m.
const PASS_LOST_M: f64 = 45.0;
const PASS_MAX_S: f64 = 25.0;
const PASS_DONE_M: f64 = 1.5;
/// A braking zone this close (m, plus 0.3 s at the current speed) ends a pass from the
/// outside that is not alongside.
const PASS_COMMIT_M: f64 = 12.0;
const PASS_COMMIT_S: f64 = 0.3;
/// From the inside of the corner a pass may go on into the braking zone with the car's nose up
/// to this far behind the other car's tail, m.
const PASS_DIVE_M: f64 = 5.0;
/// A car this close behind another (m) is in its tow and may use more speed than its plan on a
/// straight.
const ATTACK_GAP_M: f64 = 40.0;
/// On a lap without a braking zone a pass starts at this closing speed, m/s.
const PASS_CLOSING_MIN_MS: f64 = 0.5;
/// A pass starts only if, at the current closing speed, the car's nose gets this far past the
/// other car's tail before the braking zone (or within [`PASS_DIVE_M`] of it on the inside), m.
const PASS_REACH_MARGIN_M: f64 = 1.0;
/// A pass does not start where the line is tighter than this radius, m.
const CORNER_RADIUS_M: f64 = 150.0;
/// Nor where the line moves more than this across the road (m) over the next stretch (m).
const PASS_LINE_SWING_M: f64 = 1.0;
const PASS_SETTLED_M: f64 = 30.0;
/// A pass whose lane has been off the road this long is given up, s.
const PASS_CRAMPED_S: f64 = 1.0;
/// No new pass this long after one was given up, s.
const PASS_COOLDOWN_S: f64 = 1.5;
/// A lane is blocked by a car within this many meters behind the car's tail or ahead of the
/// target's nose.
const LANE_BLOCK_BEHIND_M: f64 = 3.0;
const LANE_BLOCK_AHEAD_M: f64 = 8.0;

/// Cars further ahead than this car's stopping distance at this deceleration (m/s^2) plus this
/// margin (m) are left out of racecraft this step.
const RELEVANT_DECEL_MS2: f64 = 6.0;
const RELEVANT_MARGIN_M: f64 = 40.0;
/// A recovering car plans with this share of its following braking (it may be on grass).
const REJOIN_BRAKE_SHARE: f64 = 0.6;

/// Being lapped: a lapping car within this many meters behind and closing makes the car move
/// to the outside of the next corner if that corner is at least this far ahead, m.
const LAPPED_LOOK_M: f64 = 50.0;
const LAPPED_CORNER_M: f64 = 60.0;

/// Courtesy ([`Courtesy::STANDARD`] unless set otherwise, [`super::Driver::with_courtesy`]): a car
/// lets a car through that is clearly quicker (its planned lap at least the rule's share faster
/// than this car's) once that car has been within this time behind for this long, with a corner
/// exit in that time, from the second lap on, s.
const YIELD_CLOSE_S: f64 = 0.5;

/// The courtesy rule's settings ([`super::Driver::with_courtesy`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Courtesy {
    /// A car is let by when its planned lap is at least this share (0-1) quicker.
    pub share: f64,
    /// Close means within this time gap, s.
    pub close_s: f64,
    /// Lift as soon as the yield is on (on a straight with road enough), before the quicker car
    /// has pulled out beside this car (it follows until it has).
    pub lift_early: bool,
}

impl Courtesy {
    /// The rule the standard driver races with: a car at least 1% quicker by planned lap (and
    /// proven quicker on the road) is let by once it has been within 0.8 s for a while, and the
    /// yielding car lifts as soon as the yield is on.
    pub const STANDARD: Courtesy = Courtesy {
        share: 0.01,
        close_s: 0.8,
        lift_early: true,
    };

    /// The rule at `share` with the first specification's closeness (0.5 s) and the lift after
    /// the cars are apart.
    pub fn at(share: f64) -> Courtesy {
        Courtesy {
            share,
            close_s: YIELD_CLOSE_S,
            lift_early: false,
        }
    }
}
const YIELD_PRESSURE_S: f64 = 3.0;
/// Where the planned laps alone could flatter: a car less than [`YIELD_PLAN_ENOUGH`] quicker by
/// plan must also show it on the road. The time gap between the cars (the distance between the
/// bodies over the follower's speed) is noted at [`YIELD_BINS`] places around the lap (where this
/// car is), and it must have *closed in*: at one of them it is at least [`YIELD_CLOSED_S`]
/// smaller than it was there a lap before (the tow and the corners come at the same places every
/// lap, so only a real difference in lap time adds up to it). Both planned laps are taken at the
/// cars' current tire wear (`control::pace_now`). Their optimism over real flying laps, over 300
/// random GT3 v1 designs on each public track, was at most 0.36% in 95% of runs and above
/// 1.5% in 2 of 900, so a car at least [`YIELD_PLAN_ENOUGH`] quicker by plan is really quicker
/// than the car it is let by, and a car boxed in behind from the start (which can show nothing)
/// still gets by.
const YIELD_CLOSED_S: f64 = 0.35;
const YIELD_PLAN_ENOUGH: f64 = 0.015;
const YIELD_BINS: usize = 16;
/// The gap is watched only within this distance, m, which both cars always see (a car sees
/// less far behind than ahead), so both reach the same verdict.
const YIELD_WATCH_M: f64 = 45.0;
/// For the lap-on-lap proof the car ahead counts a gap only while it drives at least this share of
/// its own plan (a car closing on one slowed by a mishap or held in a train has shown nothing).
const YIELD_AT_SPEED: f64 = 0.92;
/// A yield not yet lifting for is called off when the other car drops this far behind, s.
const YIELD_CANCEL_S: f64 = 1.0;
/// Lifting, the yielding car drives this much slower than the other car (m/s), never below
/// this share of its own plan.
const YIELD_CLOSING_MS: f64 = 8.0;
const YIELD_MIN_SHARE: f64 = 0.75;
/// The yielding car lifts once the bodies are this far apart across the road, m (the quicker
/// car is then outside its following corridor).
const YIELD_SEPARATION_M: f64 = CORRIDOR_MARGIN_M + 0.05;
/// The quicker car has pulled out once it is this far to one side (m), and the yielding car then
/// steps this far the other way off its line, m.
const YIELD_PULLED_OUT_M: f64 = 0.5;
const YIELD_STEP_M: f64 = 1.0;
/// A yield is given up after this long, s.
const YIELD_MAX_S: f64 = 15.0;
/// Lane moves are planned to take this much longer than the lane limits allow at best.
const YIELD_MOVE_FACTOR: f64 = 1.2;

/// A yield in progress: the car let by, when it started, and whether this car has started
/// lifting.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Yield {
    key: usize,
    since: f64,
    lifting: bool,
    /// The side this car has stepped to (-1 left, +1 right, 0 not yet).
    side: f64,
}

/// The road ahead for the courtesy rule this step: time left to the braking zone (s), whether it
/// is upon the car, the racing line's offset here and the lane's room across the road, m.
struct Road {
    left_s: f64,
    late: bool,
    line: f64,
    lo: f64,
    hi: f64,
}

/// How long a car has been close (within [`YIELD_CLOSE_S`]), whether a corner exit fell in that
/// time, and when it was last close.
#[derive(Debug, Clone, Copy, Default)]
struct Close {
    s: f64,
    exit: bool,
    t: f64,
    /// Within [`YIELD_CANCEL_S`] this step.
    within: bool,
    /// The gap at each place around the lap on the last pass (none where it was not watched),
    /// the place last step; and whether the gap has closed by [`YIELD_CLOSED_S`] lap on lap while
    /// in sight.
    bins: [Option<f64>; YIELD_BINS],
    bin: usize,
    closed: bool,
}

impl Close {
    /// Seen this step within the cancel gap, close long enough, with a corner exit in that time.
    fn held(&self, now: f64) -> bool {
        (now - self.t).abs() < 1e-9 && self.within && self.s >= YIELD_PRESSURE_S && self.exit
    }

    /// Whether the car behind has earned a yield: close long enough (`held`), with a planned lap
    /// at least `share` quicker than `lap_ahead` (the planned lap of the car ahead) and proven
    /// quicker on the road, or at least [`YIELD_PLAN_ENOUGH`] quicker by plan.
    fn earned(&self, now: f64, pace_behind: f64, lap_ahead: f64, share: f64) -> bool {
        self.held(now)
            && pace_behind > 0.0
            && lap_ahead > 0.0
            && ((self.closed && pace_behind <= lap_ahead * (1.0 - share))
                || pace_behind <= lap_ahead * (1.0 - share.max(YIELD_PLAN_ENOUGH)))
    }
}

/// What the courtesy rule remembers of another car (by grid index): how long it has been close
/// behind this car and this car close behind it; where it was along the track last step (and
/// when), and when this car last passed it (0 never).
#[derive(Debug, Clone, Copy, Default)]
struct Behind {
    behind: Close,
    ahead: Close,
    last_ds: f64,
    last_ds_t: f64,
    passed_t: f64,
}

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
    /// Its deceleration along the track, m/s^2 (positive braking), measured from step to step
    /// when the runner says which car it is, else 0.
    pub decel: f64,
    /// The lap its driver plans, s (0 unknown).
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
    /// How long the lane beside it has been off the road, s.
    cramped_s: f64,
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
    /// Each car's speed along the track last step and its smoothed deceleration, by grid index
    /// .
    seen_v: [f64; MAX_SEEN],
    seen_decel: [f64; MAX_SEEN],
    /// When each car was last seen, s.
    seen_t: [f64; MAX_SEEN],
    /// Share of the planned grip the car has (less in a wake), 0-1; 0 until first measured.
    grip: f64,
    /// Whether traffic is holding the car back this step (stuck detection ignores that).
    pub held: bool,
    /// The last pass event, for diagnostics: 1 started, 2 completed, 3 lost, 4 no room, 5 not
    /// alongside into a braking zone, 6 target gone.
    pub event: u8,
    /// Gap to the car ahead in the corridor (m, infinite for none), for diagnostics.
    pub gap: f64,
    /// The courtesy rule's share (`None`: off).
    pub courtesy: Option<Courtesy>,
    yielding: Option<Yield>,
    /// Per grid index: how long that car has been close behind (s), whether a corner exit fell
    /// in that time, and when it was last close; where it was along the track last step (and
    /// when), and when this car last passed it.
    behind: [Behind; MAX_SEEN],
    in_corner: bool,
    /// Yields started and completed, and the car the last completed one let by (diagnostics).
    yields: (u32, u32, Option<usize>),
    /// Passes started for an owed yield, lifts started for one, and steps a yield was owed to
    /// this car (diagnostics).
    pub yield_diag: [u32; 3],
    /// The last yield's separation across the road (m), road left (s), and time the other car
    /// needs to get by (s), and its key (diagnostics).
    pub yield_probe: [f64; 4],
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
    /// Attacking: on a straight the car may go faster than its plan (it has a tow).
    pub attack: bool,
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
pub(crate) fn perceive(
    input: &DriverInput<'_>,
    out: &mut [Seen; MAX_SEEN],
    (from_m, to_m): (f64, f64),
) -> usize {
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
        // Cars the runner places outside the window that matters are left out.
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
    // A station behind the start of the lap is near its end (a car just behind across the
    // start line).
    let s = if s < 0.0 { s + n as f64 * ds } else { s };
    let f = (s / ds).max(0.0);
    let i = (f.floor() as usize) % n;
    let j = (i + 1) % n;
    let u = f - f.floor();
    let a = values.get(i).copied().unwrap_or(0.0);
    let b = values.get(j).copied().unwrap_or(0.0);
    if a.is_infinite() || b.is_infinite() {
        // "None on the lap" (an infinite distance) stays infinite rather than becoming NaN.
        return if u == 0.0 { a } else { a.max(b) };
    }
    a + (b - a) * u
}

/// Whether two intervals overlap with `margin`.
fn overlaps(a: (f64, f64), b: (f64, f64), margin: f64) -> bool {
    a.0 < b.1 + margin && b.0 < a.1 + margin
}

/// This car's straight-line braking deceleration at `v`, m/s^2.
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

/// Speed step of [`brake_table`], m/s.
pub(crate) const BRAKE_TABLE_DV: f64 = 1.0;

/// This car's straight-line braking deceleration at each multiple of [`BRAKE_TABLE_DV`] up to
/// a little past `v_top`, m/s^2 (at least 1).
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
    /// Whether racecraft is idle: nothing to adjust.
    fn idle(&self) -> bool {
        self.shift == 0.0
            && self.shift_v == 0.0
            && self.hold == 0.0
            && self.pass.is_none()
            && self.yielding.is_none()
    }

    /// Whether a pass is in progress, and whether this car is giving way.
    pub fn manoeuvre(&self) -> (bool, bool) {
        (self.pass.is_some(), self.yielding.is_some())
    }

    /// Yields started, completed, and the car the last completed one let by.
    pub fn courtesy_debug(&self) -> (u32, u32, Option<usize>) {
        self.yields
    }

    /// The courtesy rule's record of car `key`: time close behind it and whether with a corner
    /// exit, time it has been close behind this car and whether with an exit (diagnostics).
    pub fn courtesy_close(&self, key: usize) -> (f64, bool, f64, bool) {
        self.behind.get(key).map_or((0.0, false, 0.0, false), |m| {
            (m.ahead.s, m.ahead.exit, m.behind.s, m.behind.exit)
        })
    }

    /// Lane offset, pass in progress (its side, 0 for none), held back, and pressure.
    pub fn debug(&self) -> (f64, f64, bool, f64) {
        (
            self.shift,
            self.pass.map_or(0.0, |p| p.side) + 10.0 * f64::from(self.event),
            self.held,
            self.pressure,
        )
    }

    /// Clears everything (the car is recovering, or alone and back on its line).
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

    /// The adjustments for this step while racing, or `None` when there are none (alone and on
    /// the line).
    pub fn update(
        &mut self,
        plan: &Plan,
        input: &DriverInput<'_>,
        lab: Option<&super::LabLane>,
    ) -> Option<Adjust> {
        self.held = false;
        // Only cars that can matter this step: from a lapping car's distance behind to this
        // car's stopping distance (and a margin) ahead.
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
        // Every lateral decision is made here, at this car's station, relative to its racing
        // line: another car's offset is carried from its own station by the line's offset
        // there, so a car on the line ahead counts as on the line wherever the line runs.
        for c in seen.iter_mut().take(count) {
            c.offset += line_here - sample(&line.offset, ds_c, me.s + c.ds);
        }
        // How hard each car is braking, from its speed last step (cars the runner names only).
        let named = input.nearby.first().is_some_and(|n| n.body_width_m > 0.0);
        for c in seen.iter_mut().take(count) {
            let k = c.key;
            if !named || k >= MAX_SEEN {
                continue;
            }
            let prev = self.seen_v.get(k).copied().unwrap_or(0.0);
            let last_t = self.seen_t.get(k).copied().unwrap_or(f64::NEG_INFINITY);
            // Seen last step too: a measured change; else start afresh.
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
        // The room across the road here and a little ahead (where the road narrows for the line
        // the lane closes before the car gets there, so following takes over in time).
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
        // Where a pass must be alongside (or diving on the inside) by: this far before the
        // braking zone.
        let commit_m = PASS_COMMIT_M + me.v * PASS_COMMIT_S;

        if let (Some(p), Some(c)) = (self.pass, target) {
            // Completed, lost, or no longer on.
            let done = me.tail() > c.front() + PASS_DONE_M;
            let lost = c.tail() - me.front() > PASS_LOST_M || t - p.since > PASS_MAX_S;
            let lane = pass_lane(&c, p.side, half_left, half_right);
            // Without room on that side (the other car moved over with its line) the lane is
            // held at the edge, which puts this car behind the other one again and following
            // takes over; the pass is given up if that lasts.
            let room = lane >= lane_lo && lane <= lane_hi;
            let cramped_s = if room { 0.0 } else { p.cramped_s + crate::DT };
            // Into a braking zone the pass goes on from the outside only alongside; from the
            // inside of the corner the car may stay in its lane close behind (the other car
            // turns in toward that lane only as following holds this car back, and gives room
            // once it is alongside).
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

        // Courtesy: letting a clearly quicker car by (off unless the driver has the rule).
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

        // Defending (`defend`): with a rival close behind and a corner coming, cover its
        // inside.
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
            // Into a braking zone a car close behind on the inside of the corner has dived:
            // leave it room as if it were alongside.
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
            // A car's width: room for it on its side of this car, where it is or, if that is
            // beyond the road, at the road's edge.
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
        // The time gap kept: short on a straight (close in the tow), longer into braking zones
        // and bends, where the car ahead slows hardest and this car has least braking in hand.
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
        // Braking in hand: in a bend the tires carry the turn too, so less is left for braking
        // (the friction circle at the lateral acceleration the line asks for here, and a little
        // ahead).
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
            let (cap, a) = follow(plan, &me, c, gap, my_brake, gap_s);
            follow_cap = follow_cap.min(cap);
            accel_cap = accel_cap.min(a);
            // The nearest car ahead leads; an exact tie goes by where the cars are, not by
            // their grid order.
            let rank = |g: f64, o: &Seen| (g, (o.offset - me.offset).abs(), o.x, o.y);
            if leader.is_none_or(|(g, o)| rank(gap, c) < rank(g, &o)) {
                leader = Some((gap, *c));
            }
        }
        self.gap = leader.map_or(f64::INFINITY, |(g, _)| g);
        // Attacking: in another car's tow or passing, the car may have more drive than its
        // clean-air plan assumes.
        let attack = self.pass.is_some() || leader.is_some_and(|(g, _)| g < ATTACK_GAP_M);
        if squeezed && squeezed_by_ahead {
            // No room beside a car level or ahead: drop back behind it.
            accel_cap = accel_cap.min(-SQUEEZE_BRAKE_SHARE * my_brake);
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
            && lab.is_none()
            && self.yielding.is_none()
            && let Some((gap, c)) = leader
        {
            let near = gap < PASS_GAP_M.max(PASS_GAP_S * me.v);
            let p_there = sample(&plan.speed, ds_c, me.s + c.ds);
            let slow = c.v_along < SLOW_SHARE * p_there;
            let pressing = self.pressure > PRESSURE_S;
            let lapping = c.progress + 0.5 * input.track.length_m() < me.progress;
            // Owed a yield under the courtesy rule: pull out for it on a straight with road enough.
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
            // Pull out only when the car will be alongside before the next braking zone at
            // the speed it is closing at now (in the tow, until late on the straight), or close
            // enough behind to stay on the inside into it; a slow car ahead is passed whenever
            // there is room.
            let p_here = sample(&plan.speed, ds_c, me.s);
            let reaches = |side: f64| {
                // Closing speed: what it has now, or, held back by the other car, what its own
                // plan has here over the other car's speed (following eats the closing speed it
                // would have).
                let closing = (me.v_along - c.v_along).max(p_here - c.v_along).max(0.0);
                // The same deadline a pass in progress is judged at (none on a lap without a
                // braking zone: any closing speed will do).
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
            // Out-braking: close behind into a braking zone, take the inside of the corner.
            let braking = brake_in < commit_m;
            let dives = |side: f64| braking && side == corner.0 && gap < PASS_DIVE_M;
            // Not from inside a corner or where the line itself still swings across the road
            // (a corner exit): moving over there costs more than it gains.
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

        // Move the lane toward its target.
        let target_shift = lane - line_here;
        let v_max = (LANE_SPEED_PER_MS * me.v).min(LANE_SPEED);
        let w = LANE_OMEGA;
        // An experiment's lane is tracked with its own rate and acceleration fed forward
        // (where nothing alongside moves it).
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
        // Never off the road: where the line swings across faster than the lane may move, the
        // lane runs along the edge bound.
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
        // Grip: in another car's wake the car has less downforce than its plan assumes. The
        // loss is measured (the downforce the last step produced against what the car makes in
        // clean air at that speed), the worst of the last moments held and recovering slowly.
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
        // Passing, the car will be out of the wake by the corner (beside the other car, or back
        // in the wake after giving up early enough to be measured again).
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
    /// The courtesy rule's bookkeeping this step (every car close ahead or behind: how long it
    /// has been within [`YIELD_CLOSE_S`], with a corner exit in that time; which cars this car
    /// passed), and the speed to lift to while letting a clearly quicker car by (infinite when
    /// not lifting).
    ///
    /// A car close behind for [`YIELD_PRESSURE_S`] with a corner exit in that time, from the
    /// second lap on, whose planned lap is at least the rule's share quicker than this car's,
    /// is let by: this car holds its line, and once that car has pulled out beside it (bodies
    /// a side clearance apart) on a straight with road enough for it to get by before the next
    /// braking zone, lifts to a little under that car's speed until its tail is clear. The
    /// yield is called off if that car drops back past [`YIELD_CANCEL_S`] before the lift, and
    /// ends at the next braking zone (the side-by-side rules from there). One car at a time;
    /// never to a car this car passed within its own lap time. The quicker car, running the
    /// same rule, knows it is owed the yield ([`Racecraft::owed`]) and pulls out for it.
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
        // Time close builds up while the car is within the time gap and drains at half that
        // rate while it is not (a gap hovering about the limit still counts as pressure); a
        // car out of sight starts again.
        let at_speed = me.v >= YIELD_AT_SPEED * sample(&plan.speed, line.ds_c, me.s);
        let bin =
            ((me.s / length.max(1.0)).clamp(0.0, 1.0) * YIELD_BINS as f64) as usize % YIELD_BINS;
        let tally = |close: bool, within: bool, gap: (Option<f64>, bool), c: &mut Close| {
            if !step(c.t) {
                *c = Close::default();
            }
            let (gap_any, counts) = gap;
            let gap_s = gap_any.filter(|_| counts);
            // Entering a new place on the lap: compare with the last lap there.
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
            // Passed it: it was ahead last step and is behind now.
            if step(m.last_ds_t) && m.last_ds > 0.0 && c.ds <= 0.0 {
                m.passed_t = t;
            }
            m.last_ds = c.ds;
            m.last_ds_t = t;
            // The time gap is the distance between the bodies over the follower's speed, the
            // same figure from either car.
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
                    // The car ahead at speed, judged by this car's own plan there (a quicker
                    // car's plan is a little faster than the other's).
                    c.v_along
                        >= (YIELD_AT_SPEED - 0.02) * sample(&plan.speed, line.ds_c, me.s + c.ds),
                ),
                &mut m.ahead,
            );
        }
        // Time for the other car to get by from where it is with this car lifting, s.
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
                // The time close starts again; the proof that the car is quicker stands.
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
            // Beside this car, the bodies a side clearance apart across the road.
            let sep =
                (me.offset + me.across.0 - c.right()).max(c.left() - (me.offset + me.across.1));
            self.yield_probe = [sep, road_s, pass_s(c), c.key as f64];
            let apart = sep >= YIELD_SEPARATION_M || rule.lift_early;
            let lifting = y.lifting || (apart && straight && road_s >= pass_s(c));
            if lifting && !y.lifting {
                self.yield_diag[1] += 1;
            }
            // Once it has pulled out to one side, this car steps the other way off its line.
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
        // Both cars' pace at their tires' current wear, as every driver shows it.
        let my_pace = super::control::pace_now(plan, input);
        let candidate = cars
            .iter()
            .filter(|c| {
                self.behind.get(c.key).is_some_and(|m| {
                    c.ds < 0.0
                        && m.behind.earned(t, c.pace, my_pace, rule.share)
                        && (m.passed_t == 0.0 || t - m.passed_t > plan.lap_s)
                })
                    // Not on the first lap, nor a car lapping this one (that has its own rule).
                    && c.progress >= length
                    && c.progress < me.progress + 0.5 * length
                    // Where the lift can start: on a straight with road enough to get by.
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

    /// Whether car `c` ahead owes this car a yield under the courtesy rule `share` (the same
    /// test it makes of this car from its side: this car close behind it for long enough with a
    /// corner exit, both past the first lap, this car's planned lap at least `share` quicker).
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
    // The other car's pace carried here, never far from its speed now (cars accelerate and
    // brake differently from this car's profile).
    let pace = pace_here.clamp(v_lead - PACE_BAND_MS, v_lead + PACE_BAND_MS);
    let w = GAP_OMEGA;
    // With room in hand the car closes up freely (braking in time is the cap's job); inside
    // the kept gap the loop eases it back out.
    let control = if room > 0.0 {
        f64::INFINITY
    } else {
        w * w * room + 2.0 * w * (pace - v)
    };
    let b = FOLLOW_BRAKE_SHARE * brake;
    let horizon = v * v / (2.0 * b) + 2.0 * ds;
    let mut cap = (v_lead * v_lead + 2.0 * b * room).max(0.0).sqrt();
    // A car braking harder than this car plans to: stop within its stopping distance plus the
    // room (both braking to a stop is the worst case).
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
/// The `defend` lane (an offset from the centerline, m): toward the inside of the next corner
/// by up to [`super::DEFEND_SHIFT_M`] off the racing line, within the lane's room, while a rival
/// (not a car lapping this one) has its nose within [`super::DEFEND_BEHIND_M`] of this car's
/// tail and that corner starts within [`super::DEFEND_CORNER_M`]. `None` otherwise.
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
    // Never further from the inside than the line already is.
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

/// Highest speed now for a lane `shift` m off the racing line with `grip` of the planned grip:
/// at each line sample ahead, the planned speed scaled down where the lane is tighter than the
/// line or the grip is short of the plan, then the braking from here to there.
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
    // Curvature of a path at offset `w(i)` from the centerline: the centerline's curvature at
    // that offset plus the offset's own bending, over a chord of `2 h` samples.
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
        // What the line itself needs there (the plan's own speed fits it), or most of the
        // limit, scaled by the grip the car has now.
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

/// The highest speed for a recovering car with traffic ahead of it: it stops a body clearance
/// short of any car ahead whose body overlaps its own across the road (it steers its own path,
/// so its current position stands for it), at a share of its braking.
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

/// Whether a car recovering off the road should wait: a car is coming up behind on the road,
/// closing, within `window_s` seconds.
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
