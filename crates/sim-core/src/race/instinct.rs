//! The instinct car in a race: the radio schedule, the trace, and the network behind it.
//!
//! **Stand-in.** The driver engineer's `InstinctDriver` (in `src/driver`) is being built in
//! parallel. Until it is merged, [`StandInInstinct`] stands behind the same interface the
//! brief names (`new(spec, track, line, seed)`, `set_command`, `control`, the last sample of
//! the last hidden layer and the outputs scaled to -127..=127, `LAYER_SIZE`): it drives with
//! the standard driver, so `balanced` is today's driver exactly, and reports a fixed set of
//! scaled features as its "hidden layer". It is not a network. When the driver branch lands,
//! [`Seat`] wraps the real driver instead and nothing else in the race changes.

use crate::driver::{Driver, DriverInput, RacingLine};
use crate::math::round_i32;
use crate::track::TrackModel;
use crate::vehicle::{Controls, STEP_HZ};
use crate::{CarSpec, Command, RadioCall};

use super::RaceDriver;

/// A radio call this far in the future is treated as being here: every race has ended long
/// before (the time limit is 300 s per lap, at most 50 laps), s.
const RADIO_HORIZON_S: f64 = 1.0e7;

/// The index of the first step whose start time `k / STEP_HZ` is at or after `t_s`.
pub fn first_step_at_or_after(t_s: f64) -> u64 {
    let t = if t_s.is_nan() {
        0.0
    } else {
        t_s.clamp(0.0, RADIO_HORIZON_S)
    };
    // `t` is at most 1e7, so these casts and steps cannot overflow.
    let mut k = (t * STEP_HZ).ceil() as u64;
    while k > 0 && ((k - 1) as f64 / STEP_HZ) >= t {
        k -= 1;
    }
    while (k as f64 / STEP_HZ) < t {
        k += 1;
    }
    k
}

/// A radio log resolved to steps: the step at which each change of the command in force takes
/// effect, and the new command. Calls that take effect at the same step leave the last one in
/// force; calls that do not change the command in force are dropped. `balanced` is in force
/// before the first entry. An empty log and a log that only says `balanced` both give no
/// entries.
pub fn radio_schedule(radio: &[RadioCall]) -> Vec<(u64, Command)> {
    let mut by_step: Vec<(u64, Command)> = Vec::with_capacity(radio.len());
    for call in radio {
        let k = first_step_at_or_after(call.t_s);
        match by_step.last_mut() {
            Some(last) if last.0 == k => last.1 = call.command,
            _ => by_step.push((k, call.command)),
        }
    }
    let mut current = Command::Balanced;
    by_step.retain(|&(_, command)| {
        let change = command != current;
        current = command;
        change
    });
    by_step
}

/// The start time of step `k`, s.
pub fn step_time(k: u64) -> f64 {
    k as f64 / STEP_HZ
}

/// Units in the stand-in's "last hidden layer".
pub const LAYER_SIZE: usize = 16;

/// The stand-in for the instinct network (see the module docs).
#[derive(Debug, Clone)]
pub struct StandInInstinct {
    driver: Driver,
    command: Command,
    sample: [i8; LAYER_SIZE + 3],
}

/// `x` in -1..=1 scaled to -127..=127.
fn scaled(x: f64) -> i8 {
    let v = round_i32(x.clamp(-1.0, 1.0) * 127.0).clamp(-127, 127);
    i8::try_from(v).unwrap_or(0)
}

impl StandInInstinct {
    pub const LAYER_SIZE: usize = LAYER_SIZE;

    pub fn new(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> Self {
        StandInInstinct {
            driver: Driver::with_line(spec, track, line, seed),
            command: Command::Balanced,
            sample: [0; LAYER_SIZE + 3],
        }
    }

    pub fn set_command(&mut self, command: Command) {
        self.command = command;
    }

    pub fn command(&self) -> Command {
        self.command
    }

    /// The standard driver's controls, changed a little by the command so that a radio log
    /// changes the race: `balanced` and `push` are the standard driver, `save_tires` caps the
    /// throttle at 92% and `defend` at 97%. Records the trace sample.
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let mut c = self.driver.control(input);
        match self.command {
            Command::Balanced | Command::Push => {}
            Command::SaveTires => c.throttle *= 0.92,
            Command::Defend => c.throttle *= 0.97,
        }
        let car = input.car;
        let pos = &input.position;
        let half = (input.track.width_m() / 2.0).max(1.0);
        let nearest = input.nearby.first().map_or(1.0, |n| n.ds_m / 150.0);
        let one_hot = |k: Command| if self.command == k { 1.0 } else { -1.0 };
        let features: [f64; LAYER_SIZE] = [
            car.speed_ms() / 80.0 * 2.0 - 1.0,
            pos.offset_m / half,
            pos.heading_error_rad * 2.0,
            pos.curvature * 50.0,
            car.yaw_rate,
            car.mean_wear() * 10.0 * 2.0 - 1.0,
            input.last.gear as f64 / 3.0 - 1.0,
            c.throttle * 2.0 - 1.0,
            c.brake * 2.0 - 1.0,
            c.steer,
            input.nearby.len() as f64 / 3.0 - 1.0,
            nearest,
            one_hot(Command::Push),
            one_hot(Command::Balanced),
            one_hot(Command::SaveTires),
            one_hot(Command::Defend),
        ];
        for (out, f) in self.sample.iter_mut().zip(features) {
            *out = scaled(f);
        }
        let outputs = [c.steer, c.throttle, c.brake];
        for (out, f) in self.sample.iter_mut().skip(LAYER_SIZE).zip(outputs) {
            *out = scaled(f);
        }
        c
    }

    /// The last sample: the hidden layer, then steer, throttle, brake, each in -127..=127.
    pub fn sample(&self) -> &[i8] {
        &self.sample
    }
}

/// The instinct car's seat: what the race needs from its driver, around the network.
#[derive(Debug, Clone)]
pub struct Seat(pub StandInInstinct);

impl Seat {
    pub fn new(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> Self {
        Seat(StandInInstinct::new(spec, track, line, seed))
    }
}

impl RaceDriver for Seat {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        self.0.control(input)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        RaceDriver::line_offset_m(&self.0.driver, track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        RaceDriver::planned_lap_s(&self.0.driver)
    }

    fn set_command(&mut self, command: Command) {
        self.0.set_command(command);
    }

    fn trace_layer_size(&self) -> usize {
        StandInInstinct::LAYER_SIZE
    }

    fn trace_sample(&self) -> &[i8] {
        self.0.sample()
    }
}
