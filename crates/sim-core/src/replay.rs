//! Replay recording: progress and lap tracking from track projection, interpolated line
//! crossings, sticky per-frame flags, integer frames, events, and `replay_hash`.

use serde::Serialize;

use crate::car::CarSpec;
use crate::math::{atan2, cos, hypot, round_i32, sin, wrap_angle};
use crate::track::{Projection, TrackModel};
use crate::vehicle::{CarState, Controls, StepOutput};
use crate::{
    REPLAY_CHANNEL_COUNT, ReplayEvent, ReplayEventType, SimError, hash::sha256_hex, replay_flags,
};

/// Replay frame rate, Hz.
pub const FRAME_HZ: u32 = 20;
/// Seconds between replay frames.
pub const FRAME_DT_S: f64 = 1.0 / FRAME_HZ as f64;

/// A spin starts when the angle between the car's heading and its velocity exceeds this, rad.
const SPIN_START_RAD: f64 = std::f64::consts::FRAC_PI_2;
/// The spin detector re-arms once that angle falls back below this, rad.
const SPIN_REARM_RAD: f64 = std::f64::consts::FRAC_PI_6;
/// Spins are only detected above this speed, m/s.
const SPIN_MIN_SPEED_MS: f64 = 3.0;

/// The `replay_hash` from SIM_API.md: SHA-256 of `paddock-replay-1\n`, `sim_version\n`, the
/// normalized request JSON and a newline, every frame integer as little-endian `i32` car after
/// car, then the events array as JSON.
pub fn replay_hash<R: Serialize>(
    sim_version: &str,
    normalized_request: &R,
    frames: &[Vec<i32>],
    events: &[ReplayEvent],
) -> Result<String, SimError> {
    let request = serde_json::to_string(normalized_request)
        .map_err(|err| SimError::internal(format!("cannot serialize request: {err}")))?;
    let events = serde_json::to_string(events)
        .map_err(|err| SimError::internal(format!("cannot serialize events: {err}")))?;
    let frame_bytes: usize = frames.iter().map(Vec::len).sum::<usize>() * 4;
    let mut bytes = Vec::with_capacity(
        "paddock-replay-1".len()
            + sim_version.len()
            + request.len()
            + events.len()
            + 3
            + frame_bytes,
    );
    bytes.extend_from_slice(b"paddock-replay-1\n");
    bytes.extend_from_slice(sim_version.as_bytes());
    bytes.push(b'\n');
    bytes.extend_from_slice(request.as_bytes());
    bytes.push(b'\n');
    for car in frames {
        for v in car {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
    }
    bytes.extend_from_slice(events.as_bytes());
    Ok(sha256_hex(&bytes))
}

/// How far beyond the track edge (m) the CG may be while timing progress still advances.
pub const TIMING_TOLERANCE_M: f64 = 2.0;
/// Gaps between timing progress and the car's projected position below this (m) close at
/// once; they come from projection noise, not from skipped track.
pub const TIMING_SNAP_M: f64 = 0.5;
/// Lower bound on `1 - kappa * offset` in the progress-per-path limit, so the inside of a
/// hairpin can earn at most four times the path driven.
const TIMING_RATIO_FLOOR: f64 = 0.25;
/// Relative slack on the progress-per-path limit. It absorbs the sampled centerline's tiny
/// systematic excess (chords are shorter than arcs), so a car trailing its own position after
/// a cut does not drift further behind; it recovers a cut at no more than 1 m per km driven.
pub const TIMING_RATIO_SLACK: f64 = 1e-3;

/// Tracks one car along the track: timing progress (which only credits track the car
/// drove, PHYSICS.md section 10), line and sector crossings with times interpolated inside the
/// step, sticky flags between frames, and its frames.
#[derive(Debug, Clone)]
pub struct CarRecorder {
    car_index: u32,
    /// Timing progress, meters: laps times length plus distance into the lap. Never
    /// decreases. Lap and sector events and the replay `lap` and `s_cm` channels come from it.
    progress_m: f64,
    /// The car's own unwrapped centerline position while it is within the timing tolerance.
    position_m: f64,
    /// Last projection, used as the search hint.
    s_m: f64,
    /// CG position after the previous step (`None` before the first: the start line).
    last_xy: Option<(f64, f64)>,
    /// Path length driven outside the timing tolerance, not yet used to catch up, m.
    bank_m: f64,
    /// Whether the CG was within the timing tolerance after the previous step.
    in_bounds: bool,
    /// Start time of the off-track excursion whose path is in the bank. Crossings credited
    /// from the bank are timed across that excursion, not at the moment of rejoining.
    bank_since_t: Option<f64>,
    /// Index of the next sector boundary to reach (boundary k is at
    /// `(k / 3) * length + sector_starts[k % 3]`).
    next_boundary: u64,
    sector_start_t: f64,
    lap_start_t: f64,
    best_lap_s: Option<f64>,
    laps_completed: u32,
    flags: i32,
    off_track: bool,
    spinning: bool,
    /// Frames as a flat integer array, 12 channels per frame.
    pub frames: Vec<i32>,
}

impl CarRecorder {
    /// A recorder for a car that starts on the start line (progress 0, lap 0).
    pub fn on_start_line(car_index: u32) -> Self {
        CarRecorder {
            car_index,
            progress_m: 0.0,
            position_m: 0.0,
            s_m: 0.0,
            last_xy: None,
            bank_m: 0.0,
            in_bounds: true,
            bank_since_t: None,
            next_boundary: 1,
            sector_start_t: 0.0,
            lap_start_t: 0.0,
            best_lap_s: None,
            laps_completed: 0,
            flags: 0,
            off_track: false,
            spinning: false,
            frames: Vec::new(),
        }
    }

    /// Timing progress, meters (laps times length plus distance into the lap).
    pub fn progress_m(&self) -> f64 {
        self.progress_m
    }

    /// How far the car's position on the centerline is ahead of its timing progress: track
    /// it skipped and has not been credited for, m. 0 when timing has caught up.
    pub fn uncredited_m(&self) -> f64 {
        (self.position_m - self.progress_m).max(0.0)
    }

    pub fn laps_completed(&self) -> u32 {
        self.laps_completed
    }

    pub fn best_lap_s(&self) -> Option<f64> {
        self.best_lap_s
    }

    /// The CG's projection onto the centerline (searched near the last one) and which wheels
    /// are on the track surface: a wheel is on it when the CG's signed offset plus the
    /// wheel's displacement along the track normal at that projection is at most half the
    /// track width.
    pub fn track_view(
        &self,
        track: &TrackModel,
        spec: &CarSpec,
        car: &CarState,
    ) -> (Projection, [bool; 4]) {
        let proj = track.project_near(car.x, car.y, self.s_m);
        let center = track.point_at(proj.s_m);
        let (nx, ny) = (-sin(center.heading), cos(center.heading));
        let half = track.width_m() / 2.0;
        let on = car.wheel_world_positions(spec).map(|(wx, wy)| {
            let offset = proj.offset_m + (wx - car.x) * nx + (wy - car.y) * ny;
            offset.abs() <= half
        });
        (proj, on)
    }

    /// Which wheels of `car` are on the track surface (see [`CarRecorder::track_view`]).
    pub fn wheels_on_track(&self, track: &TrackModel, spec: &CarSpec, car: &CarState) -> [bool; 4] {
        self.track_view(track, spec, car).1
    }

    /// ORs `flags` into the next frame (for the finished and retired bits).
    pub fn add_flags(&mut self, flags: i32) {
        self.flags |= flags;
    }

    /// Updates timing after a step that ran from `t0` to `t1`, emitting sector, lap,
    /// fastest-lap, off-track, and spin events in time order, and gathering sticky flags.
    pub fn after_step(
        &mut self,
        track: &TrackModel,
        car: &CarState,
        out: &StepOutput,
        t0: f64,
        t1: f64,
        events: &mut Vec<ReplayEvent>,
    ) {
        let length = track.length_m();
        let wrap = |d: f64| {
            if d > length / 2.0 {
                d - length
            } else if d <= -length / 2.0 {
                d + length
            } else {
                d
            }
        };
        let proj = track.project_near(car.x, car.y, self.s_m);
        let (x0, y0) = self.last_xy.unwrap_or_else(|| {
            let start = track.start();
            (start.x, start.y)
        });
        let path = hypot(car.x - x0, car.y - y0);
        self.last_xy = Some((car.x, car.y));

        let limit = track.width_m() / 2.0 + TIMING_TOLERANCE_M;
        let in_bounds = proj.distance_m <= limit;
        let p0 = self.progress_m;
        let mut credit_from_t = t0;
        if in_bounds {
            if self.in_bounds {
                self.position_m += wrap(proj.s_m - self.s_m);
            } else {
                // Rejoining: place the car relative to its timing progress.
                self.position_m = p0 + wrap(proj.s_m - track.wrap_s(p0));
            }
            // Centerline progress per meter driven at this offset (PHYSICS.md section 10).
            let kappa = track.point_at(proj.s_m).curvature;
            let offset = proj.offset_m.clamp(-limit, limit);
            let ratio = 1.0 / (1.0 - kappa * offset).max(TIMING_RATIO_FLOOR);
            let earned = path * ratio * (1.0 + TIMING_RATIO_SLACK);
            let gap = self.position_m - p0;
            if gap > 0.0 {
                let advance = if gap <= earned + self.bank_m + TIMING_SNAP_M {
                    gap
                } else {
                    earned + self.bank_m
                };
                if advance > earned
                    && let Some(since) = self.bank_since_t
                {
                    // Part of this advance is distance driven off track: spread its crossings
                    // over the whole excursion.
                    credit_from_t = since;
                }
                self.bank_m = (self.bank_m - (advance - earned).max(0.0)).max(0.0);
                self.progress_m = p0 + advance;
            }
            if self.position_m <= self.progress_m || self.bank_m <= 0.0 {
                self.bank_m = 0.0;
                self.bank_since_t = None;
            }
        } else {
            // Off track beyond the tolerance: timing is frozen; the path driven is banked.
            if self.bank_since_t.is_none() {
                self.bank_since_t = Some(t0);
            }
            self.bank_m += path;
        }
        self.in_bounds = in_bounds;
        self.s_m = proj.s_m;
        let p1 = self.progress_m;

        // Line and sector crossings, first time each boundary is reached.
        let sectors = track.sector_starts_m();
        loop {
            let k = self.next_boundary;
            let lap_part = (k / 3) as f64 * length;
            let boundary = lap_part + sectors.get((k % 3) as usize).copied().unwrap_or(0.0);
            if !(p1 >= boundary && p1 > p0) {
                break;
            }
            let frac = ((boundary - p0) / (p1 - p0)).clamp(0.0, 1.0);
            let tc = credit_from_t + (t1 - credit_from_t) * frac;
            let lap_in_progress = u32::try_from((k - 1) / 3 + 1).unwrap_or(u32::MAX);
            let sector = u8::try_from((k - 1) % 3 + 1).unwrap_or(3);
            events.push(self.event(tc, ReplayEventType::Sector, |e| {
                e.lap = Some(lap_in_progress);
                e.sector = Some(sector);
                e.time_s = Some(tc - self.sector_start_t);
            }));
            self.sector_start_t = tc;
            if sector == 3 {
                let lap_time = tc - self.lap_start_t;
                self.laps_completed = lap_in_progress;
                events.push(self.event(tc, ReplayEventType::Lap, |e| {
                    e.lap = Some(lap_in_progress);
                    e.time_s = Some(lap_time);
                }));
                if self.best_lap_s.is_none_or(|best| lap_time < best) {
                    self.best_lap_s = Some(lap_time);
                    events.push(self.event(tc, ReplayEventType::FastestLap, |e| {
                        e.lap = Some(lap_in_progress);
                        e.time_s = Some(lap_time);
                    }));
                }
                self.lap_start_t = tc;
            }
            self.next_boundary += 1;
        }

        // Off track: the CG is outside the track edges.
        let off = proj.distance_m > track.width_m() / 2.0;
        if off && !self.off_track {
            events.push(self.event(t1, ReplayEventType::OffTrack, |e| {
                e.x = Some(car.x);
                e.y = Some(car.y);
            }));
        }
        self.off_track = off;

        // Spin: heading and velocity more than 90 degrees apart at speed.
        let (vxb, vyb) = car.body_velocity();
        let speed = car.speed_ms();
        let beta = if speed > 0.0 {
            atan2(vyb, vxb).abs()
        } else {
            0.0
        };
        if !self.spinning && speed > SPIN_MIN_SPEED_MS && beta > SPIN_START_RAD {
            self.spinning = true;
            events.push(self.event(t1, ReplayEventType::Spin, |e| {
                e.x = Some(car.x);
                e.y = Some(car.y);
            }));
        } else if self.spinning && (beta < SPIN_REARM_RAD || speed < 1.0) {
            self.spinning = false;
        }

        let mut flags = 0;
        if out.lockup {
            flags |= replay_flags::LOCKUP;
        }
        if out.wheelspin {
            flags |= replay_flags::WHEELSPIN;
        }
        if off {
            flags |= replay_flags::OFF_TRACK;
        }
        if out.sliding {
            flags |= replay_flags::SLIDING;
        }
        let marks = [
            replay_flags::TIRE_MARK_FL,
            replay_flags::TIRE_MARK_FR,
            replay_flags::TIRE_MARK_RL,
            replay_flags::TIRE_MARK_RR,
        ];
        for (wheel, bit) in out.wheels.iter().zip(marks) {
            if wheel.sliding {
                flags |= bit;
            }
        }
        self.flags |= flags;
    }

    fn event(
        &self,
        t: f64,
        kind: ReplayEventType,
        fill: impl FnOnce(&mut ReplayEvent),
    ) -> ReplayEvent {
        let mut e = ReplayEvent {
            t_s: t,
            kind,
            car: self.car_index,
            other_car: None,
            lap: None,
            sector: None,
            time_s: None,
            x: None,
            y: None,
            intensity: None,
        };
        fill(&mut e);
        e
    }

    /// Appends a frame for the car's current state and clears the sticky flags.
    pub fn record_frame(
        &mut self,
        track: &TrackModel,
        car: &CarState,
        controls: Controls,
        steer_rad: f64,
        gear: u8,
    ) {
        let length = track.length_m();
        let lap = (self.progress_m / length).floor();
        let s = (self.progress_m - lap * length).max(0.0);
        let s_cm_max = ((length * 100.0).ceil() as i64 - 1).max(0);
        let s_cm = ((s * 100.0).floor() as i64).clamp(0, s_cm_max);
        let mut heading = round_i32(wrap_angle(car.heading) * 1000.0);
        if heading <= -3142 {
            heading += 6284;
        }
        let frame: [i32; REPLAY_CHANNEL_COUNT] = [
            round_i32(car.x * 100.0),
            round_i32(car.y * 100.0),
            heading,
            round_i32(car.speed_ms() * 100.0),
            round_i32(steer_rad * 1000.0),
            round_i32(controls.throttle * 100.0),
            round_i32(controls.brake * 100.0),
            i32::from(gear),
            round_i32(lap),
            i32::try_from(s_cm).unwrap_or(0),
            round_i32(car.mean_wear() * 1000.0),
            self.flags,
        ];
        self.frames.extend_from_slice(&frame);
        self.flags = 0;
    }
}
