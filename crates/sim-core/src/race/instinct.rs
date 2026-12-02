//! The instinct car in a race: [`Seat`] wraps an [`InstinctDriver`], feeds it the radio and
//! records its trace after every step.

use crate::driver::{DriverInput, InstinctDriver, RacingLine, TRACE_WIDTH};
use crate::track::TrackModel;
use crate::vehicle::{Controls, STEP_HZ};
use crate::{CarSpec, Command, RadioCall};

use super::RaceDriver;

/// Later radio calls are clamped to this, s. Every race ends long before (300 s per lap, at
/// most 50 laps).
const RADIO_HORIZON_S: f64 = 1.0e7;

/// First step whose start time `k / STEP_HZ` is at or after `t_s`.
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

/// Resolves a radio log to (step, command) changes. On a shared step the last call wins; calls
/// that change nothing are dropped. `balanced` is implied before the first entry.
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

pub fn step_time(k: u64) -> f64 {
    k as f64 / STEP_HZ
}

pub const LAYER_SIZE: usize = crate::driver::LAYER_SIZE;

pub fn driver_command(command: Command) -> crate::driver::Command {
    match command {
        Command::Push => crate::driver::Command::Push,
        Command::Balanced => crate::driver::Command::Balanced,
        Command::SaveTires => crate::driver::Command::SaveTires,
        Command::Defend => crate::driver::Command::Defend,
    }
}

#[derive(Debug, Clone)]
pub struct Seat {
    net: InstinctDriver,
    sample: [i8; TRACE_WIDTH],
}

impl Seat {
    pub fn new(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> Self {
        Seat::of(InstinctDriver::new(spec, track, line, seed))
    }

    pub fn of(net: InstinctDriver) -> Self {
        Seat {
            sample: net.trace(),
            net,
        }
    }

    pub fn network(&self) -> &InstinctDriver {
        &self.net
    }
}

impl RaceDriver for Seat {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let c = self.net.control(input);
        self.sample = self.net.trace();
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        self.net.line_offset_m(track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        self.net.planned_lap_s()
    }

    fn set_command(&mut self, command: Command) {
        self.net.set_command(driver_command(command));
    }

    fn trace_layer_size(&self) -> usize {
        LAYER_SIZE
    }

    fn trace_sample(&self) -> &[i8] {
        &self.sample
    }
}
