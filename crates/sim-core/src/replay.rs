//! Replay recording: progress and lap tracking from track projection, interpolated line
//! crossings, sticky per-frame flags, integer frames, events, and `replay_hash`.

use serde::Serialize;

use crate::car::CarSpec;
use crate::math::{atan2, cos, round_i32, sin, wrap_angle};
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

/// Timing progress stays this far short of the next lap until the start gate is crossed, m.
const LAP_EDGE_M: f64 = 0.005;

/// Points within this distance of a gate's line are on it, m (absorbs rounding).
const GATE_LINE_EPS_M: f64 = 1e-9;

/// Signed distance of `p` along `gate`'s direction from its line, snapped to 0 within
/// [`GATE_LINE_EPS_M`].
fn along_gate(gate: &Gate, p: [f64; 2]) -> f64 {
    let along =
        (p[0] - gate.center[0]) * gate.tangent[0] + (p[1] - gate.center[1]) * gate.tangent[1];
    if along.abs() < GATE_LINE_EPS_M {
        0.0
    } else {
        along
    }
}

/// -1, 0, or +1: which side of `gate`'s line `p` is on (entry side negative).
fn side_sign(gate: &Gate, p: [f64; 2]) -> f64 {
    let along = along_gate(gate, p);
    if along > 0.0 {
        1.0
    } else if along < 0.0 {
        -1.0
    } else {
        0.0
    }
}

/// A pass of the moving point `from -> to` through `gate`: from its entry side (or from on
/// the line, having last been on the entry side, `prev_side < 0`) to strictly its exit side,
/// through the finite segment (ends included). Returns the fraction of the move and the
/// crossing point's signed offset from the gate's center (positive to the right).
pub fn gate_crossing(
    gate: &Gate,
    from: [f64; 2],
    to: [f64; 2],
    prev_side: f64,
) -> Option<(f64, f64)> {
    let (a0, a1) = (along_gate(gate, from), along_gate(gate, to));
    let entry = if a0 != 0.0 { a0 < 0.0 } else { prev_side < 0.0 };
    if !(entry && a1 > 0.0) {
        return None;
    }
    let u = if a0 == 0.0 { 0.0 } else { -a0 / (a1 - a0) };
    let q = [
        from[0] + (to[0] - from[0]) * u,
        from[1] + (to[1] - from[1]) * u,
    ];
    let n = [-gate.tangent[1], gate.tangent[0]];
    let lateral = (q[0] - gate.center[0]) * n[0] + (q[1] - gate.center[1]) * n[1];
    let left = -((gate.left[0] - gate.center[0]) * n[0] + (gate.left[1] - gate.center[1]) * n[1]);
    let right = (gate.right[0] - gate.center[0]) * n[0] + (gate.right[1] - gate.center[1]) * n[1];
    (lateral >= -left - 1e-9 && lateral <= right + 1e-9).then_some((u, lateral))
}

/// Which wheels of `car` are on the track surface, given the projection `proj` of its CG: a
/// wheel is on it when the CG's signed offset plus the wheel's displacement along the track
/// normal at that projection is at most half the track width.
pub fn wheels_on_track_at(
    track: &TrackModel,
    spec: &CarSpec,
    car: &CarState,
    proj: &Projection,
) -> [bool; 4] {
    let center = track.point_at(proj.s_m);
    let (nx, ny) = (-sin(center.heading), cos(center.heading));
    let half = track.width_m() / 2.0;
    car.wheel_world_positions(spec).map(|(wx, wy)| {
        let offset = proj.offset_m + (wx - car.x) * nx + (wy - car.y) * ny;
        offset.abs() <= half
    })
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
    /// The full projection computed by the last [`CarRecorder::after_step`].
    last_projection: Option<Projection>,
    /// A race car that starts on the grid behind the start line and has not crossed it yet
    /// (lap -1 in the replay; crossing the line starts lap 1 without completing a lap).
    before_line: bool,
    /// When a grid car crossed the start line for the first time, until taken.
    first_crossing: Option<f64>,
    /// CG position after the previous step (`None` before the first: the start line).
    last_xy: Option<(f64, f64)>,
    /// Index of the one gate the car must cross next.
    next_gate: usize,
    /// See [`CarRecorder::uncredited_m`].
    uncredited_m: f64,
    /// Which side of the next gate the car was last on: -1 entry, +1 exit, 0 unknown. Used
    /// when a step starts exactly on the gate's line.
    gate_side_sign: f64,
    /// The lap in progress has passed a gate from the run-off (beyond the track-limits
    /// tolerance).
    lap_flagged: bool,
    /// Completed laps (1-based) that exceeded track limits.
    flagged_laps: Vec<u32>,
    /// Track-limits excursions started and not yet taken by the caller: (time, gate index,
    /// gate distance, lap in progress).
    breaches: Vec<(f64, usize, f64, u32)>,
    /// The lap in which the open track-limits excursion started, if one is open.
    excursion: Option<u32>,
    /// The track-limits rule, if this run applies one: how far the car's center may be beyond
    /// the track edge at a gate (half the car's track width: all four wheels off beyond it),
    /// m, and the time added for each excursion, s.
    limits: Option<(f64, f64)>,
    /// Penalties charged so far, s.
    penalty_total_s: f64,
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
            last_projection: None,
            before_line: false,
            first_crossing: None,
            last_xy: None,
            next_gate: 1,
            uncredited_m: 0.0,
            gate_side_sign: 0.0,
            lap_flagged: false,
            flagged_laps: Vec::new(),
            breaches: Vec::new(),
            excursion: None,
            limits: None,
            penalty_total_s: 0.0,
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

    /// A recorder for a race car on the grid with its center at `(x, y)`, `distance_m` behind
    /// the start line along the centerline (`0 < distance_m < length`). Its timing progress
    /// starts at `-distance_m`, its next gate is the first one ahead of it, and the replay shows
    /// lap -1 until it crosses the start line. That first crossing completes no lap and times
    /// nothing: lap 1 and sector 1 are timed from the start signal.
    pub fn on_grid(car_index: u32, track: &TrackModel, x: f64, y: f64, distance_m: f64) -> Self {
        let length = track.length_m();
        let s = track.wrap_s(length - distance_m);
        let gates = track.gates();
        let next_gate = gates
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, g)| g.s_m > s)
            .map_or(0, |(i, _)| i);
        let gate_side_sign = gates
            .get(next_gate)
            .map_or(-1.0, |g| match side_sign(g, [x, y]) {
                v if v > 0.0 => 1.0,
                _ => -1.0,
            });
        CarRecorder {
            progress_m: -distance_m,
            s_m: s,
            before_line: true,
            last_xy: Some((x, y)),
            next_gate,
            gate_side_sign,
            ..CarRecorder::on_start_line(car_index)
        }
    }

    /// Whether the car is still on its way from the grid to its first crossing of the start
    /// line.
    pub fn before_line(&self) -> bool {
        self.before_line
    }

    /// The time of a grid car's first crossing of the start line, once, if it happened since
    /// the last call.
    pub fn take_first_crossing(&mut self) -> Option<f64> {
        self.first_crossing.take()
    }

    /// The projection computed by the last [`CarRecorder::after_step`], if any.
    pub fn last_projection(&self) -> Option<Projection> {
        self.last_projection
    }

    /// Apply the track-limits rule (PHYSICS.md section 10): passing a gate with the center
    /// more than `half_track_m` (half the car's track width: all four wheels off) beyond the
    /// track edge starts an excursion and flags the lap; each excursion costs `penalty_s` (the
    /// ruleset's `components.environment.track_limits_penalty_s`). Without this call no lap is
    /// flagged and nothing is charged.
    pub fn with_track_limits(mut self, half_track_m: f64, penalty_s: f64) -> Self {
        self.limits = Some((half_track_m, penalty_s));
        self
    }

    /// Whether a track-limits excursion is open: the car last passed a gate beyond the
    /// tolerance.
    pub fn in_excursion(&self) -> bool {
        self.excursion.is_some()
    }

    /// Penalties charged so far, s.
    pub fn penalty_s(&self) -> f64 {
        self.penalty_total_s
    }

    /// Charges an excursion still open at time `t` (the end of the run), as if it ended then.
    pub fn close_excursion(&mut self, t: f64, events: &mut Vec<ReplayEvent>) {
        if let Some(lap) = self.excursion.take() {
            self.charge(t, lap, events);
        }
    }

    fn charge(&mut self, t: f64, lap: u32, events: &mut Vec<ReplayEvent>) {
        let penalty = self.limits.map_or(0.0, |(_, p)| p);
        if penalty > 0.0 {
            self.penalty_total_s += penalty;
            events.push(self.event(t, ReplayEventType::Penalty, |e| {
                e.lap = Some(lap);
                e.time_s = Some(penalty);
            }));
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

    /// Completed laps (1-based) during which the car passed a gate with all four wheels beyond
    /// the track edge (see [`CarRecorder::with_track_limits`]).
    pub fn flagged_laps(&self) -> &[u32] {
        &self.flagged_laps
    }

    /// Track-limits excursions started since the last call: (time, gate index, gate distance
    /// along the lap, lap in progress).
    pub fn take_breaches(&mut self) -> Vec<(f64, usize, f64, u32)> {
        std::mem::take(&mut self.breaches)
    }

    /// The car's latest centerline projection, m into the lap.
    pub fn projection_s_m(&self) -> f64 {
        self.s_m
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
        (proj, wheels_on_track_at(track, spec, car, &proj))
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
        self.last_projection = Some(proj);
        let (x0, y0) = self.last_xy.unwrap_or_else(|| {
            let start = track.start();
            (start.x, start.y)
        });
        let (from, to) = ([x0, y0], [car.x, car.y]);
        self.last_xy = Some((car.x, car.y));

        // Gate crossings, in order: only the next gate counts, passed from its entry side to
        // its exit side through its finite segment. Several gates can fall in one step.
        let limits = self
            .limits
            .map(|(half_track, _)| track.width_m() / 2.0 + half_track);
        let gate_before = self.next_gate;
        let mut from = from;
        let mut earliest = 0.0;
        while let Some(gate) = gates.get(self.next_gate) {
            let Some((u, lateral)) = gate_crossing(gate, from, to, self.gate_side_sign) else {
                break;
            };
            let u = earliest + (1.0 - earliest) * u;
            earliest = u;
            from = [x0 + (car.x - x0) * u, y0 + (car.y - y0) * u];
            let tc = t0 + (t1 - t0) * u;
            let lap_in_progress = self.laps_completed + 1;
            let beyond = limits.map(|limit| lateral.abs() > limit);
            if beyond == Some(true) {
                // All four wheels off: the lap is flagged, and an excursion starts unless one
                // is already open.
                self.lap_flagged = true;
                if self.excursion.is_none() {
                    self.excursion = Some(lap_in_progress);
                    self.breaches
                        .push((tc, self.next_gate, gate.s_m, lap_in_progress));
                }
            } else if beyond == Some(false)
                && let Some(started) = self.excursion.take()
            {
                // Back within limits: the excursion ends and is charged to the lap it started in.
                self.charge(tc, started, events);
            }
            // A grid car's first crossing of the start line starts lap 1: nothing is
            // completed or timed (lap 1 runs from the start signal).
            let first_crossing = self.before_line && gate.kind == GateKind::Start;
            if first_crossing {
                self.before_line = false;
                self.first_crossing = Some(tc);
            }
            let sector_done = match gate.kind {
                _ if first_crossing => None,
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
            if gate.kind == GateKind::Start && !first_crossing {
                let lap_time = tc - self.lap_start_t;
                self.laps_completed = lap_in_progress;
                let flagged = std::mem::take(&mut self.lap_flagged);
                if flagged {
                    self.flagged_laps.push(lap_in_progress);
                }
                events.push(self.event(tc, ReplayEventType::Lap, |e| {
                    e.lap = Some(lap_in_progress);
                    e.time_s = Some(lap_time);
                }));
                // A lap that broke track limits is never the fastest.
                if !flagged && self.best_lap_s.is_none_or(|best| lap_time < best) {
                    self.best_lap_s = Some(lap_time);
                    events.push(self.event(tc, ReplayEventType::FastestLap, |e| {
                        e.lap = Some(lap_in_progress);
                        e.time_s = Some(lap_time);
                    }));
                }
                self.lap_start_t = tc;
            }
            self.next_gate = (self.next_gate + 1) % count;
            // The crossing point is on the entry side of the new next gate (or unknown).
            self.gate_side_sign = gates
                .get(self.next_gate)
                .map_or(0.0, |g| side_sign(g, from));
            if self.gate_side_sign == 0.0 {
                self.gate_side_sign = -1.0;
            }
        }
        // Remember which side of the next gate the car ended on.
        if let Some(gate) = gates.get(self.next_gate) {
            let side = side_sign(gate, to);
            if side != 0.0 {
                self.gate_side_sign = side;
            } else if self.next_gate != gate_before {
                self.gate_side_sign = -1.0;
            }
        }

        // Track limits are judged all the time, not only at gates: ending the step with all
        // four wheels beyond the edge (center more than half the car's track width beyond it)
        // starts an excursion and flags the lap, so a cut between two gates is caught too. The
        // excursion still ends only at a gate passed within the limit.
        if let Some(limit) = limits
            && proj.distance_m > limit
        {
            let lap_in_progress = self.laps_completed + 1;
            self.lap_flagged = true;
            if self.excursion.is_none() {
                self.excursion = Some(lap_in_progress);
                self.breaches
                    .push((t1, self.next_gate, proj.s_m, lap_in_progress));
            }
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
        // Until the start gate is crossed, progress stays just short of the next lap. A grid
        // car before its first crossing is on lap -1.
        let laps_base = if self.before_line {
            -1.0
        } else {
            f64::from(self.laps_completed)
        };
        let lap_base = laps_base * length;
        let candidate = (lap_base + s_last + beyond).min(lap_base + length - LAP_EDGE_M);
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
