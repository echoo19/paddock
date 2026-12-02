//! The instinct: a small feed-forward network evaluated every step that turns what the standard
//! driver sees, plus the radio command in force, into steering, throttle and brake. Weights are
//! trained offline by imitation (`train.rs`) and compiled in; nothing learns during a race.

pub mod config;
pub mod eval;
pub mod fixtures;
pub mod net;
pub mod seat;
pub mod train;

use std::sync::Arc;

use super::control::{line_at, sample_at, worn_share};
use super::{Command, DriverInput, PLAN_GRIP, Plan, RacingLine, manner, model};
use crate::math::{atan2, clamp, cos, round_i32, sin, wrap_angle};
use crate::race::RaceDriver;
use crate::replay::GateSide;
use crate::track::TrackModel;
use crate::vehicle::Controls;
use crate::{CarSpec, SimError};

pub use net::{
    Activations, INPUTS, InputGroup, Layer, MAX_PARAMETERS, Net, OUTPUTS, Shape, ShapeError,
    feature_group, parameter_count, softsign,
};
pub use seat::NetSeat;

pub const HIDDEN_1: usize = 64;
/// The last hidden layer is the one the replay's trace shows.
pub const LAYER_SIZE: usize = 32;
/// Last hidden layer, then steer, throttle, brake.
pub const TRACE_WIDTH: usize = LAYER_SIZE + OUTPUTS;
pub const PARAMETERS: usize = INPUTS * HIDDEN_1
    + HIDDEN_1
    + HIDDEN_1 * LAYER_SIZE
    + LAYER_SIZE
    + LAYER_SIZE * OUTPUTS
    + OUTPUTS;

pub const WEIGHTS_FORMAT: &str = net::FORMAT_1;

const WEIGHTS: &str = include_str!("weights.txt");

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

impl Net {
    pub fn compiled() -> Result<Net, SimError> {
        Net::parse(WEIGHTS).map_err(|e| SimError::internal(format!("instinct weights: {e}")))
    }
}

/// Line curvature preview: seconds ahead, with a minimum distance in m.
const STEER_LOOK_S: [f64; 5] = [0.0, 0.12, 0.3, 0.55, 1.0];
const STEER_LOOK_MIN_M: [f64; 5] = [0.0, 1.0, 3.0, 7.0, 12.0];
const SPEED_LOOK_S: [f64; 3] = [0.25, 1.0, 2.5];
const SPEED_LOOK_MIN_M: f64 = 2.0;
/// Corner and braking-zone distances saturate here, m.
const CORNER_LOOK_M: f64 = 200.0;
const GAP_SCALE_M: f64 = 50.0;

/// Writes one step's inputs into `x`, each scaled to about -1..1 and clamped. Returns how many
/// were written. The order is the network's input layout; do not reorder.
pub(crate) fn features(
    plan: &Plan,
    input: &DriverInput<'_>,
    command: Command,
    seen: &Seen,
    x: &mut [f64; INPUTS],
) -> usize {
    let model = &plan.model;
    let spec = input.spec;
    let line = &plan.line;
    let ds = line.ds_c;
    let pos = &input.position;
    let car = input.car;
    let last = input.last;
    let s = pos.s_m;
    let v = car.speed_ms();
    let (vxb, vyb) = car.body_velocity();
    let g = model.g.max(1.0);

    let here = line_at(line, s);
    let lateral = pos.offset_m - here.offset;
    let heading_err = wrap_angle(car.heading - here.heading);
    let slip = if v > 2.0 {
        atan2(vyb, vxb.abs().max(0.1))
    } else {
        0.0
    };
    let course_err = wrap_angle(heading_err + slip);

    let mut f = [0.0; INPUTS];
    let mut k = 0;
    let mut put = |value: f64, lo: f64, hi: f64| {
        if let Some(slot) = f.get_mut(k) {
            *slot = if value.is_finite() {
                clamp(value, lo, hi)
            } else {
                0.0
            };
        }
        k += 1;
    };

    // The car.
    put(v / 50.0, -1.0, 2.0);
    put(vyb / 5.0, -3.0, 3.0);
    put(car.yaw_rate, -3.0, 3.0);
    put(last.ax_body_ms2 / 20.0, -3.0, 3.0);
    put(last.ay_body_ms2 / 20.0, -3.0, 3.0);

    // The line.
    put(lateral / 2.0, -4.0, 4.0);
    put(heading_err * 4.0, -4.0, 4.0);
    put(course_err * 4.0, -4.0, 4.0);
    let to_steer = model.wb / model.max_steer.max(1e-3);
    for (t, m) in STEER_LOOK_S.iter().zip(STEER_LOOK_MIN_M) {
        let d = (v * t).max(m);
        put(
            3.0 * to_steer * sample_at(&line.curvature, ds, s + d),
            -3.0,
            3.0,
        );
    }

    // The speed profile, between fresh and worn by the grip the tires have lost.
    let worn = worn_share(plan, input);
    let planned = |d: f64| {
        let fresh = sample_at(&plan.speed, ds, s + d);
        let w = sample_at(&plan.speed_worn, ds, s + d);
        fresh + (w - fresh) * worn
    };
    for t in SPEED_LOOK_S {
        put(
            (planned((v * t).max(SPEED_LOOK_MIN_M)) - v) / 10.0,
            -3.0,
            3.0,
        );
    }
    // Braking envelope: in a tow the car may run above its clean-air plan up to this.
    let envelope = |d: f64| {
        let fresh = sample_at(&plan.envelope, ds, s + d);
        let w = sample_at(&plan.envelope_worn, ds, s + d);
        fresh + (w - fresh) * worn
    };
    for t in [SPEED_LOOK_S[0], SPEED_LOOK_S[1]] {
        put(
            (envelope((v * t).max(SPEED_LOOK_MIN_M)) - v) / 10.0,
            -3.0,
            3.0,
        );
    }
    let reach = (v * SPEED_LOOK_S[0]).max(SPEED_LOOK_MIN_M);
    let target = planned(reach);
    let accel = (target * target - v * v) / (2.0 * reach);
    put(accel / g, -3.0, 3.0);
    // The same as pedal travel, drag included.
    let drag = model.drag(v);
    let brake_need = (model.m * (-accel) - drag).max(0.0) / model.brake_max.max(1.0);
    put(brake_need, 0.0, 2.0);
    let full = spec.full_throttle_force_n(car.gear, vxb.abs()).max(1.0);
    put((model.m * accel + drag) / full, -2.0, 2.0);

    // Brake input at which each axle locks and throttle at which the driven wheels spin.
    let caps = last.wheels.map(|w| w.capacity_n);
    let bf = model.brake_max * model.brake_front / 2.0;
    let br = model.brake_max * (1.0 - model.brake_front) / 2.0;
    let front_cap = get(&caps, 0).min(get(&caps, 1));
    let rear_cap = get(&caps, 2).min(get(&caps, 3));
    put(if bf > 0.0 { front_cap / bf } else { 2.0 }, 0.0, 2.0);
    put(if br > 0.0 { rear_cap / br } else { 2.0 }, 0.0, 2.0);
    let sf = model.drive_front;
    let mut drive_cap = f64::INFINITY;
    if sf > 0.0 {
        drive_cap = drive_cap.min(front_cap / (sf / 2.0));
    }
    if sf < 1.0 {
        drive_cap = drive_cap.min(rear_cap / ((1.0 - sf) / 2.0));
    }
    put(drive_cap / full, 0.0, 3.0);
    let cap_sum: f64 = caps.iter().sum();
    put(
        model.m * last.ay_body_ms2.abs() / cap_sum.max(1.0),
        0.0,
        2.0,
    );
    let w = &last.wheels;
    let pair = |a: usize, f: &dyn Fn(&crate::vehicle::WheelOutput) -> f64| {
        0.5 * (w.get(a).map_or(0.0, f) + w.get(a + 1).map_or(0.0, f))
    };
    put(pair(0, &|w| w.utilization), 0.0, 2.0);
    put(pair(2, &|w| w.utilization), 0.0, 2.0);
    let peak = model.alpha_peak.max(1e-3);
    put(pair(0, &|w| w.slip_angle_rad) / peak, -3.0, 3.0);
    put(pair(2, &|w| w.slip_angle_rad) / peak, -3.0, 3.0);
    put(f64::from(u8::from(last.lockup)), 0.0, 1.0);
    put(f64::from(u8::from(last.wheelspin)), 0.0, 1.0);
    put(f64::from(u8::from(last.shifting)), 0.0, 1.0);

    // The road.
    let half = input.track.width_m() / 2.0;
    let off = pos.wheels_on_track.iter().filter(|on| !**on).count();
    put(off as f64 / 4.0, 0.0, 1.0);
    put(pos.offset_m / half.max(1.0), -3.0, 3.0);
    put((half - pos.offset_m.abs()) / 2.0, -3.0, 3.0);
    put(
        f64::from(u8::from(pos.next_gate.side == GateSide::Past)),
        0.0,
        1.0,
    );
    // Next timing gate in the car's frame: its middle and its direction of travel.
    let gate = &pos.next_gate;
    let (gx, gy) = (
        0.5 * (gate.left[0] + gate.right[0]) - car.x,
        0.5 * (gate.left[1] + gate.right[1]) - car.y,
    );
    let (ch, sh) = (cos(car.heading), sin(car.heading));
    put((gx * ch + gy * sh) / 20.0, -3.0, 3.0);
    put((-gx * sh + gy * ch) / 20.0, -3.0, 3.0);
    let (ax, ay) = (gate.right[0] - gate.left[0], gate.right[1] - gate.left[1]);
    let (dx, dy) = (ay, -ax);
    let dn = crate::math::hypot(dx, dy).max(1e-9);
    put((dx * ch + dy * sh) / dn, -1.0, 1.0);
    put((-dx * sh + dy * ch) / dn, -1.0, 1.0);
    put(sin(pos.heading_error_rad), -1.0, 1.0);
    put(cos(pos.heading_error_rad), -1.0, 1.0);
    let n = plan.corner_dir.len().max(1);
    let i = ((s / ds).max(0.0).floor() as usize) % n;
    put(get(&plan.corner_dir, i), -1.0, 1.0);
    put(get(&plan.corner_dist, i) / CORNER_LOOK_M, 0.0, 1.0);
    put(get(&plan.brake_dist, i) / CORNER_LOOK_M, 0.0, 1.0);

    // The tires.
    put(car.mean_wear() * 4.0, 0.0, 4.0);
    put(worn, 0.0, 1.0);

    // The command.
    for c in Command::ALL {
        put(f64::from(u8::from(c == command)), 0.0, 1.0);
    }

    // The nearest cars: two ahead, one behind.
    let mut ahead = input
        .nearby
        .iter()
        .filter(|o| o.body_width_m > 0.0 && o.ds_m > 0.0);
    let behind = input
        .nearby
        .iter()
        .find(|o| o.body_width_m > 0.0 && o.ds_m <= 0.0);
    let slots = [ahead.next(), ahead.next(), behind];
    for (j, slot) in slots.into_iter().enumerate() {
        match slot {
            Some(o) => {
                let gap = if j < 2 {
                    o.ds_m - spec.body_front_m - o.body_rear_m
                } else {
                    -o.ds_m - spec.body_rear_m - o.body_front_m
                };
                let their_line = line_at(line, o.s_m).offset;
                put(1.0, 0.0, 1.0);
                put(gap / GAP_SCALE_M, -1.0, 3.0);
                put((o.offset_m - pos.offset_m) / 3.0, -3.0, 3.0);
                put((o.speed_ms - v) / 10.0, -3.0, 3.0);
                put((o.offset_m - their_line) / 3.0, -3.0, 3.0);
                // Inverse time to contact.
                let closing = if j < 2 {
                    v - o.speed_ms
                } else {
                    o.speed_ms - v
                };
                put(closing / gap.max(1.0) / 2.0, -2.0, 3.0);
                put((o.speed_ms - planned(o.ds_m.max(0.0))) / 10.0, -3.0, 3.0);
                let (fast, slow) = if j < 2 {
                    (v, o.speed_ms)
                } else {
                    (o.speed_ms, v)
                };
                let need = (fast * fast - slow * slow).max(0.0) / (2.0 * (gap - 1.5).max(0.5));
                put(need / g, 0.0, 3.0);
                put(seen.accel(o.car_index) / g, -3.0, 3.0);
            }
            None => {
                put(0.0, 0.0, 1.0);
                put(3.0, -1.0, 3.0);
                put(0.0, -3.0, 3.0);
                put(0.0, -3.0, 3.0);
                put(0.0, -3.0, 3.0);
                put(0.0, -2.0, 3.0);
                put(0.0, -3.0, 3.0);
                put(0.0, 0.0, 3.0);
                put(0.0, -3.0, 3.0);
            }
        }
    }
    *x = f;
    k
}

/// Clamps the outputs; when both pedals are above zero only the larger applies.
pub fn decode(y: &[f64; OUTPUTS]) -> Controls {
    let steer = clamp(get(y, 0), -1.0, 1.0);
    let mut throttle = clamp(get(y, 1), 0.0, 1.0);
    let mut brake = clamp(get(y, 2), 0.0, 1.0);
    if throttle >= brake {
        brake = 0.0;
    } else {
        throttle = 0.0;
    }
    Controls {
        throttle,
        brake,
        steer,
    }
}

const MAX_CARS: usize = 12;
/// Per-step smoothing of other cars' measured acceleration.
const ACCEL_SMOOTHING: f64 = 0.1;

/// Other cars' last seen speed and smoothed acceleration, by grid index.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub(crate) struct Seen {
    t: [f64; MAX_CARS],
    v: [f64; MAX_CARS],
    a: [f64; MAX_CARS],
    known: [bool; MAX_CARS],
}

impl Seen {
    fn update(&mut self, input: &DriverInput<'_>) {
        for o in input.nearby {
            let k = o.car_index;
            let (Some(t), Some(v), Some(a), Some(known)) = (
                self.t.get_mut(k),
                self.v.get_mut(k),
                self.a.get_mut(k),
                self.known.get_mut(k),
            ) else {
                continue;
            };
            // Only a car seen on the previous step gives a measured change.
            if *known && (input.t_s - *t - crate::DT).abs() < 1e-9 {
                let raw = (o.speed_ms - *v) / crate::DT;
                *a += ACCEL_SMOOTHING * (raw - *a);
            } else {
                *a = 0.0;
            }
            *t = input.t_s;
            *v = o.speed_ms;
            *known = true;
        }
    }

    /// m/s^2, 0 when unknown.
    fn accel(&self, k: usize) -> f64 {
        self.a.get(k).copied().unwrap_or(0.0)
    }
}

fn scale127(x: f64) -> i8 {
    let v = round_i32(clamp(x, -1.0, 1.0) * 127.0).clamp(-127, 127);
    i8::try_from(v).unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct InstinctDriver {
    plan: Plan,
    net: Arc<Net>,
    command: Command,
    x: [f64; INPUTS],
    act: Activations,
    controls: Controls,
    worn: f64,
    seen: Seen,
    /// Always [`INPUTS`]; a test checks it.
    written: usize,
}

impl InstinctDriver {
    /// `line` is rebuilt if it does not fit this car. `seed` is unused: the network is
    /// deterministic, the argument keeps the driver interface uniform.
    pub fn new(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> InstinctDriver {
        // The compiled weights always parse (tested); the zero net is a panic-free fallback.
        let net = Net::compiled().unwrap_or_else(|_| Net::zeros(&Shape::committed()));
        InstinctDriver::with_net(spec, track, line, seed, Arc::new(net))
    }

    pub fn with_net(
        spec: &CarSpec,
        track: &TrackModel,
        line: &RacingLine,
        seed: u32,
        net: Arc<Net>,
    ) -> InstinctDriver {
        let _ = seed;
        let model = model::CarModel::new(spec);
        let line = line.for_use(spec, track);
        let balanced = manner::Manner::of(Command::Balanced, PLAN_GRIP, super::control::LONG_USE);
        InstinctDriver {
            plan: Plan::build(spec, model, line, balanced),
            act: Activations::for_net(&net),
            net,
            command: Command::Balanced,
            x: [0.0; INPUTS],
            controls: Controls::default(),
            worn: 0.0,
            seen: Seen::default(),
            written: 0,
        }
    }

    /// Takes effect from the next step.
    pub fn set_command(&mut self, command: Command) {
        self.command = command;
    }

    pub fn command(&self) -> Command {
        self.command
    }

    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        self.seen.update(input);
        self.written = features(&self.plan, input, self.command, &self.seen, &mut self.x);
        self.net.forward(&self.x, &mut self.act);
        self.worn = worn_share(&self.plan, input);
        self.controls = decode(&self.act.y);
        self.controls
    }

    pub fn inputs(&self) -> &[f64; INPUTS] {
        &self.x
    }

    pub fn inputs_written(&self) -> usize {
        self.written
    }

    pub fn activations(&self) -> &Activations {
        &self.act
    }

    pub fn controls(&self) -> Controls {
        self.controls
    }

    pub fn net(&self) -> &Net {
        &self.net
    }

    pub fn layer_size(&self) -> usize {
        self.net.shape().last_width()
    }

    /// One trace sample of the committed shape (SIM_API.md): last hidden layer, then steer,
    /// throttle, brake, each scaled to -127..127. All zero before the first step.
    pub fn trace(&self) -> [i8; TRACE_WIDTH] {
        let mut out = [0i8; TRACE_WIDTH];
        for (o, h) in out.iter_mut().zip(self.act.last_hidden()) {
            *o = scale127(*h);
        }
        let c = self.controls;
        for (k, value) in [c.steer, c.throttle, c.brake].into_iter().enumerate() {
            if let Some(o) = out.get_mut(LAYER_SIZE + k) {
                *o = scale127(value);
            }
        }
        out
    }

    /// [`InstinctDriver::trace`] for a network of any shape.
    pub fn trace_into(&self, out: &mut Vec<i8>) {
        out.clear();
        out.extend(self.act.last_hidden().iter().map(|h| scale127(*h)));
        out.resize(self.layer_size(), 0);
        let c = self.controls;
        out.extend([c.steer, c.throttle, c.brake].map(scale127));
    }

    /// Planned flying lap at the current tire wear, s. Other drivers see it as this car's pace.
    pub fn planned_lap_s(&self) -> f64 {
        let p = &self.plan;
        p.lap_s + (p.lap_worn_s - p.lap_s) * self.worn
    }

    /// m, positive right.
    pub fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        let i = (track.wrap_s(s_m) / track.ds_m()).round();
        let i = if i > 0.0 { i as usize } else { 0 };
        let o = &self.plan.line.offset;
        o.get(i % o.len().max(1)).copied().unwrap_or(0.0)
    }
}

impl RaceDriver for InstinctDriver {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        InstinctDriver::control(self, input)
    }

    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        InstinctDriver::line_offset_m(self, track, s_m)
    }

    fn planned_lap_s(&self) -> f64 {
        InstinctDriver::planned_lap_s(self)
    }
}

#[cfg(test)]
mod lab_tests;
#[cfg(test)]
mod tests;
