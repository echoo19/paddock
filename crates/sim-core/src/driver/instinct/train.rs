//! Training the instinct: imitation of the standard driver in its four manners, with DAgger.
//!
//! Each iteration rolls out a fixed list of runs (drawn from the seed): solo laps and races
//! against standard-driver cars, on the public tracks and on generated ones, in the reference
//! design, the baseline entries and legal designs drawn at random, with the command changed at
//! random times. In every run the standard driver (the teacher) rides along: each step it sees
//! the same input as the car and its controls, in the manner of the command in force, are the
//! label. In the first iteration the teacher drives (with a little noise on the controls, so
//! the data shows how it corrects); from then on the network drives and the teacher only
//! labels (DAgger: the network learns what to do in the states its own driving leads to). The
//! samples of every iteration are kept and the network is fitted to all of them (Adam, mean
//! squared error on the clamped outputs, steering weighted by speed).
//!
//! Deterministic: everything is drawn from [`crate::rng::Rng`] seeded from the config's seed,
//! runs are split over worker threads by index and gathered in index order, and the fit is
//! single-threaded, so the same seed gives the same weights byte for byte on any thread count.

use std::cell::RefCell;
use std::sync::Arc;

use serde_json::{Value, json};

use super::{INPUTS, InstinctDriver, Net, OUTPUTS, fixtures};
use crate::driver::{Command, Driver, DriverInput, RacingLine, generate_track};
use crate::race::{RaceDriver, run_race_with};
use crate::rng::Rng;
use crate::time_trial::run_with_controller;
use crate::track::TrackModel;
use crate::vehicle::Controls;
use crate::{Design, RaceRequest, Ruleset, SimError, TimeTrialRequest, Track};

/// The seed the committed weights were trained from.
pub const SEED: u32 = 20_261_129;

/// How a training run is set up.
#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    pub seed: u32,
    /// DAgger iterations (the first is driven by the teacher).
    pub iterations: usize,
    /// Runs per iteration.
    pub runs: usize,
    /// Laps per run.
    pub laps: u32,
    /// Passes over the aggregated data after each iteration, and after the last.
    pub epochs: usize,
    pub final_epochs: usize,
    /// A sample is kept every this many steps.
    pub record_every: u64,
    /// Worker threads for the runs (the result does not depend on it).
    pub threads: usize,
    /// Learning rate at the start and at the end (geometric in between).
    pub lr_start: f64,
    pub lr_end: f64,
    pub batch: usize,
}

impl Config {
    /// The configuration of the committed weights.
    pub fn standard() -> Config {
        Config {
            seed: SEED,
            iterations: 14,
            runs: 48,
            laps: 3,
            epochs: 4,
            final_epochs: 6,
            record_every: 6,
            threads: 4,
            lr_start: 2e-3,
            lr_end: 1e-4,
            batch: 256,
        }
    }

    /// A small run for tests of the training code itself.
    pub fn quick(seed: u32) -> Config {
        Config {
            seed,
            iterations: 2,
            runs: 4,
            laps: 1,
            epochs: 1,
            final_epochs: 1,
            record_every: 24,
            threads: 2,
            lr_start: 2e-3,
            lr_end: 1e-3,
            batch: 64,
        }
    }
}

/// One labelled step.
#[derive(Debug, Clone, Copy)]
struct Sample {
    x: [f32; INPUTS],
    y: [f32; OUTPUTS],
    /// Weight of the steering error, and of the whole sample.
    w_steer: f32,
    w: f32,
}

/// One run of an iteration.
#[derive(Debug, Clone)]
struct Run {
    track: usize,
    design: Design,
    /// Other cars, ahead of and behind the car on the grid; empty for a solo run.
    field: Vec<Design>,
    /// The car's grid slot among the field.
    slot: usize,
    seed: u32,
    /// Command changes, time ordered.
    schedule: Vec<(f64, Command)>,
    teacher_drives: bool,
    /// Noise on the applied steering (OU, standard deviation) and on the pedals.
    steer_noise: f64,
    pedal_noise: f64,
    kicks: bool,
}

/// What a run gave back.
struct Outcome {
    samples: Vec<Sample>,
    /// Laps completed, total time and whether the car finished, for the log.
    laps: u32,
    time_s: f64,
    finished: bool,
}

/// The teacher riding along with the network.
struct Shadow<'a> {
    student: InstinctDriver,
    teacher: Driver,
    schedule: Vec<(f64, Command)>,
    next: usize,
    teacher_drives: bool,
    rng: Rng,
    steer_noise: f64,
    pedal_noise: f64,
    noise: [f64; 3],
    kicks: bool,
    kick: f64,
    kick_left_s: f64,
    step: u64,
    record_every: u64,
    out: &'a RefCell<Vec<Sample>>,
}

/// Time constant of the control noise, s.
const NOISE_TAU_S: f64 = 0.4;
/// After the first iteration, the share of runs the teacher still drives: its own traffic,
/// passes and recoveries, with its racecraft's plan always the one the car follows.
const TEACHER_SHARE: f64 = 0.35;
/// Share of race runs on the drive's own field (SPEC "The driver": the three baseline entries,
/// this car from the back of the grid); the others draw a field of two to four cars.
const DRIVE_FIELD_SHARE: f64 = 0.5;
/// Mean time between steering kicks in a run with kicks, s.
const KICK_EVERY_S: f64 = 15.0;
/// Sample weights of the teacher recovering and of traffic close by (ahead within 45 m or
/// behind within 8 m).
const RECOVERY_WEIGHT: f64 = 5.0;
const TRAFFIC_WEIGHT: f64 = 2.0;
/// Sample weight of the teacher passing a car or giving way to one.
const PASS_WEIGHT: f64 = 4.0;

impl Shadow<'_> {
    fn drive(&mut self, input: &DriverInput<'_>) -> Controls {
        while let Some((t, c)) = self.schedule.get(self.next).copied() {
            if t > input.t_s {
                break;
            }
            self.teacher.set_command(c);
            self.student.set_command(c);
            self.next += 1;
        }
        let label = self.teacher.control(input);
        let mine = self.student.control(input);
        if self.step.is_multiple_of(self.record_every) {
            let x = self.student.inputs().map(|v| v as f32);
            let v = input.car.speed_ms();
            let w_steer = 20.0 * (1.0 + (v / 30.0) * (v / 30.0));
            // Rarer states count more: the teacher recovering, and a car close ahead or
            // alongside.
            let close = input
                .nearby
                .iter()
                .any(|o| o.body_width_m > 0.0 && o.ds_m > -8.0 && o.ds_m < 45.0);
            let (passing, yielding) = self.teacher.manoeuvre();
            let w = if !self.teacher.is_racing() {
                RECOVERY_WEIGHT
            } else if passing || yielding {
                PASS_WEIGHT
            } else if close {
                TRAFFIC_WEIGHT
            } else {
                1.0
            };
            self.out.borrow_mut().push(Sample {
                x,
                y: [
                    label.steer as f32,
                    label.throttle as f32,
                    label.brake as f32,
                ],
                w_steer: w_steer as f32,
                w: w as f32,
            });
        }
        self.step += 1;
        let mut c = if self.teacher_drives { label } else { mine };
        // Ornstein-Uhlenbeck noise, uniform increments of unit variance.
        let a = crate::DT / NOISE_TAU_S;
        let kick = (2.0 * a).sqrt() * 3.0_f64.sqrt();
        for n in &mut self.noise {
            *n = *n * (1.0 - a) + kick * self.rng.range(-1.0, 1.0);
        }
        let [ns, nt, nb] = self.noise;
        // Kicks: now and then a short pulse of steering, so the data shows how the teacher gets
        // back from a car knocked off its line (and, in DAgger runs, how the network does).
        if self.kicks {
            if self.kick_left_s > 0.0 {
                self.kick_left_s -= crate::DT;
                c.steer += self.kick;
            } else if self.rng.next_f64() < crate::DT / KICK_EVERY_S && input.car.speed_ms() > 15.0
            {
                self.kick_left_s = self.rng.range(0.15, 0.6);
                self.kick =
                    self.rng.range(0.08, 0.4) * if self.rng.next_f64() < 0.5 { -1.0 } else { 1.0 };
            }
        }
        c.steer = (c.steer + self.steer_noise * ns).clamp(-1.0, 1.0);
        c.throttle = (c.throttle * (1.0 + self.pedal_noise * nt)).clamp(0.0, 1.0);
        c.brake = (c.brake * (1.0 + self.pedal_noise * nb)).clamp(0.0, 1.0);
        c
    }
}

struct ShadowRacer<'a>(Shadow<'a>);

impl RaceDriver for ShadowRacer<'_> {
    fn control(&mut self, input: &DriverInput<'_>) -> Controls {
        self.0.drive(input)
    }
    fn line_offset_m(&self, track: &TrackModel, s_m: f64) -> f64 {
        self.0.student.line_offset_m(track, s_m)
    }
    fn planned_lap_s(&self) -> f64 {
        self.0.student.planned_lap_s()
    }
}

/// The tracks training drives: the public ones and a few generated ones.
fn training_tracks(seed: u32) -> Result<Vec<Track>, SimError> {
    let mut tracks: Vec<Track> = fixtures::public_tracks()?
        .into_iter()
        .map(|(_, t)| t)
        .collect();
    let mut rng = Rng::new(seed ^ 0x7472_6b73);
    for _ in 0..3 {
        tracks.push(generate_track((rng.next_u64() >> 32) as u32)?);
    }
    Ok(tracks)
}

/// A random command schedule over `duration_s`: `balanced` first, then a change every 8 to 30
/// s.
fn schedule(rng: &mut Rng, duration_s: f64) -> Vec<(f64, Command)> {
    let mut out = Vec::new();
    let mut t = rng.range(0.0, 20.0);
    while t < duration_s {
        let u = rng.next_f64();
        let c = if u < 0.3 {
            Command::Balanced
        } else if u < 0.55 {
            Command::Push
        } else if u < 0.8 {
            Command::SaveTires
        } else {
            Command::Defend
        };
        out.push((t, c));
        t += rng.range(8.0, 30.0);
    }
    out
}

fn plan_runs(
    cfg: &Config,
    iteration: usize,
    tracks: usize,
    rules: &Ruleset,
) -> Result<Vec<Run>, SimError> {
    let mut rng = Rng::new(cfg.seed.wrapping_add(7919 * iteration as u32));
    let entries = fixtures::baseline_designs()?;
    let pool: Vec<Design> = entries.iter().map(|(_, d)| d.clone()).collect();
    let pick = |rng: &mut Rng| -> Result<Design, SimError> {
        if rng.next_f64() < 0.3 {
            Ok(pool
                .get(rng.below(pool.len() as u32) as usize)
                .cloned()
                .unwrap_or(fixtures::reference()?))
        } else {
            fixtures::random_design(rng, rules)
        }
    };
    let mut runs = Vec::with_capacity(cfg.runs);
    for r in 0..cfg.runs {
        // Public tracks three times as often as generated ones.
        let track = if r % 4 == 3 && tracks > 3 {
            3 + rng.below((tracks - 3) as u32) as usize
        } else {
            rng.below(3) as usize
        };
        let design = pick(&mut rng)?;
        let solo = rng.next_f64() < 0.3;
        let mut field = Vec::new();
        let mut slot = 0;
        if !solo && rng.next_f64() < DRIVE_FIELD_SHARE {
            // The drive's own field: the three baseline entries ahead, this car last.
            for id in super::eval::FIELD {
                let d = entries
                    .iter()
                    .find(|(i, _)| i == id)
                    .map(|(_, d)| d.clone());
                field.push(d.map_or_else(fixtures::reference, Ok)?);
            }
            slot = field.len();
        } else if !solo {
            let others = 2 + rng.below(3) as usize;
            for _ in 0..others {
                field.push(pick(&mut rng)?);
            }
            slot = if rng.next_f64() < 0.75 {
                others
            } else {
                rng.below(others as u32 + 1) as usize
            };
        }
        let duration = 100.0 * f64::from(cfg.laps);
        let teacher_drives = iteration == 0 || rng.next_f64() < TEACHER_SHARE;
        let noise = [0.0, 0.004, 0.012];
        let steer_noise = noise.get(rng.below(3) as usize).copied().unwrap_or(0.0);
        let pedal_noise = if steer_noise > 0.0 { 0.08 } else { 0.0 };
        let kicks = rng.next_f64() < 0.3;
        runs.push(Run {
            track,
            design,
            field,
            slot,
            seed: (rng.next_u64() >> 32) as u32,
            schedule: schedule(&mut rng, duration),
            teacher_drives,
            steer_noise,
            pedal_noise,
            kicks,
        });
    }
    Ok(runs)
}

fn run_one(
    run: &Run,
    cfg: &Config,
    track: &Track,
    rules: &Ruleset,
    net: &Arc<Net>,
) -> Result<Outcome, SimError> {
    let out = RefCell::new(Vec::new());
    let make_shadow =
        |spec: &crate::CarSpec, tm: &TrackModel, seed: u32, line: &RacingLine| Shadow {
            student: InstinctDriver::with_net(spec, tm, line, seed, Arc::clone(net)),
            teacher: Driver::with_line(spec, tm, line, seed),
            schedule: run.schedule.clone(),
            next: 0,
            teacher_drives: run.teacher_drives,
            rng: Rng::new(run.seed ^ 0x6e6f_6973),
            steer_noise: run.steer_noise,
            pedal_noise: run.pedal_noise,
            noise: [0.0; 3],
            kicks: run.kicks,
            kick: 0.0,
            kick_left_s: 0.0,
            step: 0,
            record_every: cfg.record_every,
            out: &out,
        };
    let (laps, time_s, finished) = if run.field.is_empty() {
        let req: TimeTrialRequest = serde_json::from_value(json!({
            "design": run.design,
            "ruleset": rules,
            "track": track,
            "laps": cfg.laps,
            "seed": run.seed,
            "record_replay": false,
        }))
        .map_err(|e| SimError::internal(format!("training run: {e}")))?;
        let r = run_with_controller(&req, &mut |spec, tm, seed| {
            let line = RacingLine::for_car(spec, tm);
            let mut s = make_shadow(spec, tm, seed, &line);
            Box::new(move |input| s.drive(input))
        })?;
        let t = &r.telemetry;
        (
            t.laps_completed,
            t.total_time_s,
            t.status == crate::RunStatus::Finished,
        )
    } else {
        let mut cars: Vec<Value> = Vec::new();
        let mut others = run.field.iter();
        for i in 0..=run.field.len() {
            let d = if i == run.slot {
                run.design.clone()
            } else {
                others.next().cloned().unwrap_or(run.design.clone())
            };
            cars.push(
                json!({ "car_id": format!("car{i}"), "name": format!("Car {i}"), "design": d }),
            );
        }
        let req: RaceRequest = serde_json::from_value(json!({
            "cars": cars,
            "ruleset": rules,
            "track": track,
            "laps": cfg.laps,
            "seed": run.seed,
            "contact": true,
            "record_replay": false,
        }))
        .map_err(|e| SimError::internal(format!("training run: {e}")))?;
        let r = run_race_with(&req, &mut |i,
                                          spec,
                                          tm,
                                          seed,
                                          line|
         -> Box<dyn RaceDriver + '_> {
            if i == run.slot {
                Box::new(ShadowRacer(make_shadow(spec, tm, seed, line)))
            } else {
                Box::new(Driver::with_line(spec, tm, line, seed))
            }
        })?;
        let me = format!("car{}", run.slot);
        let c = r.result.classification.iter().find(|c| c.car_id == me);
        (
            c.map_or(0, |c| c.laps_completed),
            c.map_or(0.0, |c| c.total_time_s),
            c.is_some_and(|c| c.status == crate::RunStatus::Finished),
        )
    };
    Ok(Outcome {
        samples: out.into_inner(),
        laps,
        time_s,
        finished,
    })
}

/// Runs every run of an iteration over `threads` workers (run `i` on worker `i % threads`),
/// gathered in run order.
fn run_all(
    runs: &[Run],
    cfg: &Config,
    tracks: &[Track],
    rules: &Ruleset,
    net: &Arc<Net>,
) -> Result<Vec<Outcome>, SimError> {
    let threads = cfg.threads.max(1);
    let mut slots: Vec<Option<Result<Outcome, SimError>>> = (0..runs.len()).map(|_| None).collect();
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|w| {
                scope.spawn(move || {
                    let mut done = Vec::new();
                    for (i, run) in runs.iter().enumerate().skip(w).step_by(threads) {
                        let track = tracks.get(run.track);
                        let r = match track {
                            Some(t) => run_one(run, cfg, t, rules, net),
                            None => Err(SimError::internal("training run: no such track")),
                        };
                        done.push((i, r));
                    }
                    done
                })
            })
            .collect();
        for h in handles {
            if let Ok(done) = h.join() {
                for (i, r) in done {
                    if let Some(s) = slots.get_mut(i) {
                        *s = Some(r);
                    }
                }
            }
        }
    });
    slots
        .into_iter()
        .map(|s| s.unwrap_or_else(|| Err(SimError::internal("training run: a worker failed"))))
        .collect()
}

/// A network with weights drawn uniformly within the Glorot bound of each layer, biases zero.
fn init(rng: &mut Rng) -> Net {
    let mut net = Net::zeros();
    let fill = |w: &mut Vec<f64>, fan_in: usize, fan_out: usize, rng: &mut Rng| {
        let a = (6.0 / (fan_in + fan_out) as f64).sqrt();
        for v in w.iter_mut() {
            *v = rng.range(-a, a);
        }
    };
    fill(&mut net.w1, INPUTS, super::HIDDEN_1, rng);
    fill(&mut net.w2, super::HIDDEN_1, super::LAYER_SIZE, rng);
    fill(&mut net.w3, super::LAYER_SIZE, OUTPUTS, rng);
    net
}

/// Output ranges: steer, throttle, brake.
const RANGES: [(f64, f64); OUTPUTS] = [(-1.0, 1.0), (0.0, 1.0), (0.0, 1.0)];
/// Weights of the throttle and brake errors (the steering's is per sample).
const W_THROTTLE: f64 = 1.0;
const W_BRAKE: f64 = 2.0;

/// Adds one sample's gradient to `g` and returns its loss.
fn backprop(net: &Net, s: &Sample, g: &mut Net) -> f64 {
    use super::{HIDDEN_1 as H1, LAYER_SIZE as H2};
    let x: [f64; INPUTS] = s.x.map(f64::from);
    let mut z1 = [0.0; H1];
    let mut h1 = [0.0; H1];
    for j in 0..H1 {
        let row = net.w1.get(j * INPUTS..(j + 1) * INPUTS).unwrap_or(&[]);
        let mut z = net.b1.get(j).copied().unwrap_or(0.0);
        for (w, xi) in row.iter().zip(&x) {
            z += w * xi;
        }
        if let (Some(zz), Some(h)) = (z1.get_mut(j), h1.get_mut(j)) {
            *zz = z;
            *h = super::softsign(z);
        }
    }
    let mut z2 = [0.0; H2];
    let mut h2 = [0.0; H2];
    for j in 0..H2 {
        let row = net.w2.get(j * H1..(j + 1) * H1).unwrap_or(&[]);
        let mut z = net.b2.get(j).copied().unwrap_or(0.0);
        for (w, h) in row.iter().zip(&h1) {
            z += w * h;
        }
        if let (Some(zz), Some(h)) = (z2.get_mut(j), h2.get_mut(j)) {
            *zz = z;
            *h = super::softsign(z);
        }
    }
    let sw = f64::from(s.w);
    let weights = [f64::from(s.w_steer) * sw, W_THROTTLE * sw, W_BRAKE * sw];
    let mut loss = 0.0;
    let mut dh2 = [0.0; H2];
    for k in 0..OUTPUTS {
        let row = net.w3.get(k * H2..(k + 1) * H2).unwrap_or(&[]);
        let mut y = net.b3.get(k).copied().unwrap_or(0.0);
        for (w, h) in row.iter().zip(&h2) {
            y += w * h;
        }
        let (lo, hi) = RANGES.get(k).copied().unwrap_or((-1.0, 1.0));
        let target = f64::from(s.y.get(k).copied().unwrap_or(0.0));
        let w = weights.get(k).copied().unwrap_or(1.0);
        // The error of the clamped output; the gradient passes straight through the clamp.
        let e = y.clamp(lo, hi) - target;
        loss += w * e * e;
        let dy = 2.0 * w * e;
        if dy == 0.0 {
            continue;
        }
        if let Some(b) = g.b3.get_mut(k) {
            *b += dy;
        }
        let grow = g.w3.get_mut(k * H2..(k + 1) * H2).unwrap_or(&mut []);
        for ((gw, h), (d, w)) in grow.iter_mut().zip(&h2).zip(dh2.iter_mut().zip(row)) {
            *gw += dy * h;
            *d += dy * w;
        }
    }
    let mut dh1 = [0.0; H1];
    for j in 0..H2 {
        let z = z2.get(j).copied().unwrap_or(0.0);
        let d = 1.0 + z.abs();
        let dz = dh2.get(j).copied().unwrap_or(0.0) / (d * d);
        if dz == 0.0 {
            continue;
        }
        if let Some(b) = g.b2.get_mut(j) {
            *b += dz;
        }
        let row = net.w2.get(j * H1..(j + 1) * H1).unwrap_or(&[]);
        let grow = g.w2.get_mut(j * H1..(j + 1) * H1).unwrap_or(&mut []);
        for ((gw, h), (d1, w)) in grow.iter_mut().zip(&h1).zip(dh1.iter_mut().zip(row)) {
            *gw += dz * h;
            *d1 += dz * w;
        }
    }
    for j in 0..H1 {
        let z = z1.get(j).copied().unwrap_or(0.0);
        let d = 1.0 + z.abs();
        let dz = dh1.get(j).copied().unwrap_or(0.0) / (d * d);
        if dz == 0.0 {
            continue;
        }
        if let Some(b) = g.b1.get_mut(j) {
            *b += dz;
        }
        let grow =
            g.w1.get_mut(j * INPUTS..(j + 1) * INPUTS)
                .unwrap_or(&mut []);
        for (gw, xi) in grow.iter_mut().zip(&x) {
            *gw += dz * xi;
        }
    }
    loss
}

/// Adam's state.
struct Adam {
    m: Vec<f64>,
    v: Vec<f64>,
    b1t: f64,
    b2t: f64,
}

const ADAM_B1: f64 = 0.9;
const ADAM_B2: f64 = 0.999;
const ADAM_EPS: f64 = 1e-8;
/// The network that drives and is kept is the exponential moving average of the fitted
/// weights over the batches, with this decay per batch (steadier than the last batch's weights).
const EMA_DECAY: f64 = 0.999;

impl Adam {
    fn new(n: usize) -> Adam {
        Adam {
            m: vec![0.0; n],
            v: vec![0.0; n],
            b1t: 1.0,
            b2t: 1.0,
        }
    }

    fn step(&mut self, net: &mut Net, g: &Net, scale: f64, lr: f64) {
        self.b1t *= ADAM_B1;
        self.b2t *= ADAM_B2;
        let c1 = 1.0 - self.b1t;
        let c2 = 1.0 - self.b2t;
        for (((p, gr), m), v) in net
            .params_mut()
            .zip(g.params())
            .zip(self.m.iter_mut())
            .zip(self.v.iter_mut())
        {
            let gr = gr * scale;
            *m = ADAM_B1 * *m + (1.0 - ADAM_B1) * gr;
            *v = ADAM_B2 * *v + (1.0 - ADAM_B2) * gr * gr;
            let mh = *m / c1;
            let vh = *v / c2;
            *p -= lr * mh / (vh.sqrt() + ADAM_EPS);
        }
    }
}

/// Passes over `data` in an order shuffled by `rng`, with the learning rate going from
/// `lr0` to `lr1` geometrically over them. Returns the mean loss of the last pass.
#[allow(clippy::too_many_arguments)]
fn fit(
    net: &mut Net,
    avg: &mut Net,
    adam: &mut Adam,
    data: &[Sample],
    epochs: usize,
    batch: usize,
    (lr0, lr1): (f64, f64),
    rng: &mut Rng,
) -> f64 {
    let n = data.len();
    if n == 0 || epochs == 0 {
        return 0.0;
    }
    let mut order: Vec<usize> = (0..n).collect();
    let batches_per_epoch = n.div_ceil(batch.max(1));
    let total = (epochs * batches_per_epoch).max(1);
    let ratio = lr1 / lr0;
    let mut g = Net::zeros();
    let mut last = 0.0;
    let mut k = 0usize;
    for _ in 0..epochs {
        for i in (1..n).rev() {
            let j = rng.below(i as u32 + 1) as usize;
            order.swap(i, j);
        }
        let mut sum = 0.0;
        for chunk in order.chunks(batch.max(1)) {
            for p in g.params_mut() {
                *p = 0.0;
            }
            for &i in chunk {
                if let Some(s) = data.get(i) {
                    sum += backprop(net, s, &mut g);
                }
            }
            let lr = lr0 * libm::pow(ratio, k as f64 / total as f64);
            adam.step(net, &g, 1.0 / chunk.len() as f64, lr);
            for (a, p) in avg.params_mut().zip(net.params()) {
                *a += (1.0 - EMA_DECAY) * (p - *a);
            }
            k += 1;
        }
        last = sum / n as f64;
    }
    last
}

/// The result of training.
#[derive(Debug, Clone)]
pub struct Trained {
    pub net: Net,
    /// Lines for the weights file's header.
    pub notes: Vec<String>,
    /// Samples in the final data set.
    pub samples: usize,
}

/// Trains the instinct from `cfg`, logging progress through `log`.
pub fn train(cfg: &Config, log: &mut dyn FnMut(&str)) -> Result<Trained, SimError> {
    let rules = fixtures::ruleset()?;
    let tracks = training_tracks(cfg.seed)?;
    let mut rng = Rng::new(cfg.seed);
    let mut net = init(&mut rng);
    let mut avg = net.clone();
    let mut adam = Adam::new(net.len());
    let mut data: Vec<Sample> = Vec::new();
    let mut notes = Vec::new();
    let fits = cfg.iterations.max(1);
    let lr_at =
        |i: usize| cfg.lr_start * libm::pow(cfg.lr_end / cfg.lr_start, i as f64 / fits as f64);
    for it in 0..cfg.iterations {
        let runs = plan_runs(cfg, it, tracks.len(), &rules)?;
        let frozen = Arc::new(avg.clone());
        let outcomes = run_all(&runs, cfg, &tracks, &rules, &frozen)?;
        let mut finished = 0;
        let mut laps = 0;
        let mut student_runs = 0;
        for (run, o) in runs.iter().zip(&outcomes) {
            if !run.teacher_drives {
                student_runs += 1;
                finished += usize::from(o.finished);
                laps += o.laps;
            }
            let _ = o.time_s;
        }
        for o in outcomes {
            data.extend(o.samples);
        }
        let last = it + 1 == cfg.iterations;
        let epochs = if last { cfg.final_epochs } else { cfg.epochs };
        let (lr0, lr1) = if last {
            (lr_at(it), cfg.lr_end)
        } else {
            (lr_at(it), lr_at(it + 1))
        };
        let loss = fit(
            &mut net,
            &mut avg,
            &mut adam,
            &data,
            epochs,
            cfg.batch,
            (lr0, lr1),
            &mut rng,
        );
        let line = format!(
            "iteration {it}: {} runs, network drove {student_runs} ({finished} finished, {laps} laps); {} samples; loss {loss:.5}",
            runs.len(),
            data.len()
        );
        log(&line);
        notes.push(line);
    }
    Ok(Trained {
        net: avg,
        notes,
        samples: data.len(),
    })
}

/// The weights file for a training result: the config and the log in the header.
pub fn weights_text(cfg: &Config, trained: &Trained) -> String {
    let mut notes = vec![
        "The instinct's weights. Written by `cargo run --release -p sim-core --example train_instinct`.".to_string(),
        format!(
            "seed {} iterations {} runs {} laps {} epochs {}/{} record_every {} lr {}..{} batch {}",
            cfg.seed, cfg.iterations, cfg.runs, cfg.laps, cfg.epochs, cfg.final_epochs, cfg.record_every, cfg.lr_start, cfg.lr_end, cfg.batch
        ),
    ];
    notes.extend(trained.notes.iter().cloned());
    trained.net.to_text(&notes)
}
