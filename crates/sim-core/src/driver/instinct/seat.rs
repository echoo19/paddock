//! The instinct seat for a network of any shape (SIM_API.md "A network given as data"). For the
//! committed network it matches `race::instinct::Seat` exactly.

use std::sync::Arc;

use super::{InstinctDriver, Net};
use crate::driver::{Driver, DriverInput, RacingLine};
use crate::race::RaceDriver;
use crate::race::instinct::driver_command;
use crate::track::TrackModel;
use crate::vehicle::Controls;
use crate::{CarSpec, Command, RaceArgs, RaceOutput, SimError, TimeTrialArgs, TimeTrialResponse};

#[derive(Debug, Clone)]
pub struct NetSeat {
    driver: InstinctDriver,
    sample: Vec<i8>,
}

impl NetSeat {
    pub fn new(
        spec: &CarSpec,
        track: &TrackModel,
        line: &RacingLine,
        seed: u32,
        net: Arc<Net>,
    ) -> NetSeat {
        NetSeat::of(InstinctDriver::with_net(spec, track, line, seed, net))
    }

    pub fn of(driver: InstinctDriver) -> NetSeat {
        let mut sample = Vec::new();
        driver.trace_into(&mut sample);
        NetSeat { driver, sample }
    }

    pub fn driver(&self) -> &InstinctDriver {
        &self.driver
    }
}

/// [`crate::race::run_race_args`] with the instinct car driving `net` when given.
pub fn run_race(args: &RaceArgs, net: Option<Arc<Net>>) -> Result<RaceOutput, SimError> {
    let Some(net) = net else {
        return crate::race::run_race_args(args);
    };
    let instinct_car = args.instinct_car();
    let mut built: Vec<(CarSpec, Driver)> = Vec::new();
    crate::race::run_race_args_with(args, &mut |i, spec, track, seed, line| {
        if Some(i) == instinct_car {
            return Box::new(NetSeat::new(spec, track, line, seed, Arc::clone(&net)));
        }
        let driver = match built.iter().find(|(s, _)| s == spec) {
            Some((_, d)) => d.clone(),
            None => {
                let d = Driver::with_line(spec, track, line, seed);
                built.push((spec.clone(), d.clone()));
                d
            }
        };
        Box::new(driver)
    })
}

/// [`crate::time_trial::run_time_trial_args`] with the instinct driving `net` when given. The
/// request must have a `driver` block.
pub fn run_time_trial(
    args: &TimeTrialArgs,
    net: Option<Arc<Net>>,
) -> Result<TimeTrialResponse, SimError> {
    let Some(net) = net else {
        return crate::time_trial::run_time_trial_args(args);
    };
    if args.driver.is_none() {
        return Err(SimError::invalid_request(
            "driver.network is given without a driver block",
        ));
    }
    crate::time_trial::run_time_trial_with(args, &mut |spec, track, seed, line| {
        Box::new(NetSeat::new(spec, track, line, seed, Arc::clone(&net)))
    })
}

impl RaceDriver for NetSeat {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        let c = self.driver.control(input);
        self.driver.trace_into(&mut self.sample);
        c
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        self.driver.line_offset_m(track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        self.driver.planned_lap_s()
    }

    fn set_command(&mut self, command: Command) {
        self.driver.set_command(driver_command(command));
    }

    fn trace_layer_size(&self) -> usize {
        self.driver.layer_size()
    }

    fn trace_sample(&self) -> &[i8] {
        &self.sample
    }
}
