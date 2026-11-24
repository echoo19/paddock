//! Replay recording: progress and lap tracking from track projection, interpolated line
//! crossings, sticky per-frame flags, integer frames, events, and `replay_hash`.

use serde::Serialize;

use crate::car::CarSpec;
use crate::math::{atan2, cos, round_i32, sin, wrap_angle};
use crate::track::gates::forward_crossing;
use crate::track::{Gate, GateKind, Projection, TrackModel};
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

/// Where the car is relative to its next timing gate, along the track (by centerline
/// projection).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateSide {
    /// Its projection is more than 0.5 m before the gate.
    Behind,
    /// Its projection is within 0.5 m of the gate.
    At,
    /// Its projection is more than 0.5 m beyond the gate, which it has not crossed: the car
    /// went around it and must come back to cross it forwards.
    Past,
}

/// Tracks one car along the track: ordered gate crossings (PHYSICS.md section 10), timing
/// progress, line and sector events timed at the actual crossing inside the step, sticky
/// flags between frames, and its frames.
#[derive(Debug, Clone)]
pub struct CarRecorder {
    car_index: u32,
    /// Timing progress, meters: laps times length plus the distance of the last gate passed
    /// plus the projection beyond it, clamped to the next gate. Never decreases.
    progress_m: f64,
    /// Last projection, used as the search hint.
    s_m: f64,
    /// CG position after the previous step (`None` before the first: the start line).
    last_xy: Option<(f64, f64)>,
    /// Index of the one gate the car must cross next.
    next_gate: usize,
    /// See [`CarRecorder::uncredited_m`].
    uncredited_m: f64,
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
    /// A recorder for a car that starts on the start line (gate 0 passed, progress 0, lap 0).
    pub fn on_start_line(car_index: u32) -> Self {
        CarRecorder {
            car_index,
            progress_m: 0.0,
            s_m: 0.0,
            last_xy: None,
            next_gate: 1,
            uncredited_m: 0.0,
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

    /// How far the car's centerline projection was ahead of its timing progress after the
    /// last step because it went around its next gate (gate side `Past`), m; 0 otherwise. This
    /// is track the car skipped: it earns nothing until the car comes back and crosses that
    /// gate.
    pub fn uncredited_m(&self) -> f64 {
        self.uncredited_m
    }

    pub fn laps_completed(&self) -> u32 {
        self.laps_completed
    }

    pub fn best_lap_s(&self) -> Option<f64> {
        self.best_lap_s
    }

    /// Index of the gate the car must cross next (into `TrackModel::gates`).
    pub fn next_gate_index(&self) -> usize {
        self.next_gate
    }

    /// The gate the car must cross next.
    pub fn next_gate<'t>(&self, track: &'t TrackModel) -> Option<&'t Gate> {
        track.gates().get(self.next_gate)
    }

    /// Where the car is relative to its next gate, measured along the track: its latest
    /// centerline projection against the gate's distance, wrapped to half a lap either way.
    pub fn gate_side(&self, track: &TrackModel, car: &CarState) -> GateSide {
        let Some(gate) = self.next_gate(track) else {
            return GateSide::Behind;
        };
        let _ = car;
        let length = track.length_m();
        let mut ahead = (self.s_m - gate.s_m).rem_euclid(length);
        if ahead > length / 2.0 {
            ahead -= length;
        }
        if ahead < -0.5 {
            GateSide::Behind
        } else if ahead > 0.5 {
            GateSide::Past
        } else {
            GateSide::At
        }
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
        let gates = track.gates();
        let count = gates.len().max(1);
        let proj = track.project_near(car.x, car.y, self.s_m);
        self.s_m = proj.s_m;
        let (x0, y0) = self.last_xy.unwrap_or_else(|| {
            let start = track.start();
            (start.x, start.y)
        });
        let (from, to) = ([x0, y0], [car.x, car.y]);
        self.last_xy = Some((car.x, car.y));

        // Gate crossings, in order: only the next gate counts, crossed forwards within its
        // finite segment. Several gates can fall in one step.
        let mut earliest = 0.0;
        while let Some(gate) = gates.get(self.next_gate) {
            let Some(u) = forward_crossing(gate, from, to).filter(|u| *u >= earliest) else {
                break;
            };
            earliest = u;
            let tc = t0 + (t1 - t0) * u;
            let lap_in_progress = self.laps_completed + 1;
            let sector_done = match gate.kind {
                GateKind::Sector(next) => Some(next - 1),
                GateKind::Start => Some(3),
                GateKind::Checkpoint => None,
            };
            if let Some(sector) = sector_done {
                events.push(self.event(tc, ReplayEventType::Sector, |e| {
                    e.lap = Some(lap_in_progress);
                    e.sector = Some(sector);
                    e.time_s = Some(tc - self.sector_start_t);
                }));
                self.sector_start_t = tc;
            }
            if gate.kind == GateKind::Start {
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
            self.next_gate = (self.next_gate + 1) % count;
        }

        // Timing progress: the last gate passed plus the projection beyond it, clamped to
        // the next gate, never decreasing.
        let last_index = (self.next_gate + count - 1) % count;
        let s_last = gates.get(last_index).map_or(0.0, |g| g.s_m);
        let s_next = if self.next_gate == 0 {
            length
        } else {
            gates.get(self.next_gate).map_or(length, |g| g.s_m)
        };
        let span = s_next - s_last;
        let ahead = (proj.s_m - s_last).rem_euclid(length);
        let beyond = if ahead <= span {
            ahead
        } else if ahead - span < (length - span) / 2.0 {
            span
        } else {
            0.0
        };
        let candidate = f64::from(self.laps_completed) * length + s_last + beyond;
        self.progress_m = self.progress_m.max(candidate);
        // Skipped track: the projection is beyond the next gate, which was not crossed.
        let mut past_gate = (proj.s_m - s_next).rem_euclid(length);
        if past_gate > length / 2.0 {
            past_gate -= length;
        }
        self.uncredited_m = if past_gate > 0.5 {
            let within = self.progress_m - (self.progress_m / length).floor() * length;
            let gap = (proj.s_m - within).rem_euclid(length);
            if gap > length / 2.0 { 0.0 } else { gap }
        } else {
            0.0
        };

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
