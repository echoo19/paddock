//! Replay recording: progress and lap tracking from track projection, interpolated line
//! crossings, sticky per-frame flags, integer frames, events, and `replay_hash`.

use serde::Serialize;

use crate::math::{atan2, round_i32, wrap_angle};
use crate::track::TrackModel;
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

/// Tracks one car along the track: unwrapped progress, line and sector crossings (with
/// times interpolated inside the step), sticky flags between frames, and its frames.
#[derive(Debug, Clone)]
pub struct CarRecorder {
    car_index: u32,
    /// Unwrapped progress, meters: laps times length plus distance into the lap.
    progress_m: f64,
    s_m: f64,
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
            s_m: 0.0,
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

    pub fn progress_m(&self) -> f64 {
        self.progress_m
    }

    pub fn laps_completed(&self) -> u32 {
        self.laps_completed
    }

    pub fn best_lap_s(&self) -> Option<f64> {
        self.best_lap_s
    }

    /// Updates progress after a step that ran from `t0` to `t1`, emitting sector, lap,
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
        let proj = track.project_near(car.x, car.y, self.s_m);
        let mut delta = proj.s_m - self.s_m;
        if delta > length / 2.0 {
            delta -= length;
        } else if delta <= -length / 2.0 {
            delta += length;
        }
        let p0 = self.progress_m;
        let p1 = p0 + delta;
        self.progress_m = p1;
        self.s_m = proj.s_m;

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
            let tc = t0 + (t1 - t0) * frac;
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
