//! Trains the instinct by imitating the standard driver (the teacher) with DAgger: the teacher
//! labels every step, the network drives most runs after the first iteration, and the network is
//! fitted with Adam to all samples so far.
//!
//! Deterministic on any thread count: one seeded [`crate::rng::Rng`], runs gathered in index
//! order, and a single-threaded fit.

use std::cell::RefCell;
use std::sync::Arc;

use serde_json::{Value, json};

use super::config::{Resources, tidy};
use super::net::{Layer, Shape};
use super::{InstinctDriver, Net, OUTPUTS, eval, fixtures};
use crate::driver::{Command, Driver, DriverInput, RacingLine, generate_track};
use crate::race::{RaceDriver, run_race_with};
use crate::rng::Rng;
use crate::time_trial::run_with_controller;
use crate::track::TrackModel;
use crate::vehicle::Controls;
use crate::{Design, IncidentType, RaceRequest, Ruleset, SimError, TimeTrialRequest, Track};

pub use super::config::{Config, Fit, Manners, Refusal, SEED, TrainingCars, TrainingTracks};

/// A sample's labels and loss weights; its inputs live in [`Data::x`].
#[derive(Debug, Clone, Copy)]
struct Meta {
    y: [f32; OUTPUTS],
    w_steer: f32,
    w: f32,
}

/// `stride` inputs per sample.
#[derive(Debug, Clone, Default)]
struct Data {
    stride: usize,
    x: Vec<f32>,
    meta: Vec<Meta>,
}

impl Data {
    fn new(stride: usize) -> Data {
        Data {
            stride,
            x: Vec::new(),
            meta: Vec::new(),
        }
    }

    fn len(&self) -> usize {
        self.meta.len()
    }

    fn row(&self, i: usize) -> &[f32] {
        self.x
            .get(i * self.stride..(i + 1) * self.stride)
            .unwrap_or(&[])
    }

    /// Exact reservation: a big job's data is gigabytes, and doubling could hold twice that.
    fn reserve(&mut self, samples: usize) {
        self.x.reserve_exact(samples * self.stride);
        self.meta.reserve_exact(samples);
    }

    fn append(&mut self, other: Data) {
        self.x.extend(other.x);
        self.meta.extend(other.meta);
    }
}

#[derive(Debug, Clone)]
struct Run {
    track: usize,
    design: Design,
    /// Empty for a solo run.
    field: Vec<Design>,
    slot: usize,
    seed: u32,
    /// Time ordered.
    schedule: Vec<(f64, Command)>,
    teacher_drives: bool,
    /// Standard deviations of steering (OU) and pedal noise.
    steer_noise: f64,
    pedal_noise: f64,
    kicks: bool,
}

struct Outcome {
    samples: Data,
    laps: u32,
    time_s: f64,
    finished: bool,
    excursions: usize,
}

struct Shadow<'a> {
    student: InstinctDriver,
    teacher: Driver,
    schedule: Vec<(f64, Command)>,
    next: usize,
    teacher_drives: bool,
    /// False for the teacher's reference run.
    record: bool,
    rng: Rng,
    steer_noise: f64,
    pedal_noise: f64,
    noise: [f64; 3],
    kicks: bool,
    kick: f64,
    kick_left_s: f64,
    step: u64,
    record_every: u64,
    out: &'a RefCell<Data>,
}

/// Control noise time constant.
const NOISE_TAU_S: f64 = 0.4;
/// Share of runs the teacher still drives after the first iteration.
const TEACHER_SHARE: f64 = 0.35;
/// Share of race runs on the fixed field (three baseline entries, this car last) when that
/// field is possible.
const DRIVE_FIELD_SHARE: f64 = 0.5;
/// Share of cars drawn from the fixed designs when random designs are also in.
const FIXED_SHARE: f64 = 0.3;
/// Mean time between steering kicks.
const KICK_EVERY_S: f64 = 15.0;
/// Sample weights. Close traffic is a car ahead within 45 m or behind within 8 m.
const RECOVERY_WEIGHT: f64 = 5.0;
const TRAFFIC_WEIGHT: f64 = 2.0;
const PASS_WEIGHT: f64 = 4.0;
const TRACK_SEED: u32 = 0x7472_6b73;
const DESIGN_SEED: u32 = 0x6465_7369;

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
        let mine = if self.record || !self.teacher_drives {
            self.student.control(input)
        } else {
            label
        };
        if self.record && self.step.is_multiple_of(self.record_every) {
            let x = self.student.inputs();
            let v = input.car.speed_ms();
            let w_steer = 20.0 * (1.0 + (v / 30.0) * (v / 30.0));
            // Rarer states count more.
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
            let mut out = self.out.borrow_mut();
            let read = self.student.net().features();
            out.x.extend(
                read.iter()
                    .map(|&i| x.get(i).copied().unwrap_or(0.0) as f32),
            );
            out.meta.push(Meta {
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
        // Occasional steering pulses, so the data shows recovery from being knocked off line.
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

/// Public tracks in resource order, then generated ones.
fn training_tracks(cfg: &Config, res: &Resources) -> Result<Vec<Track>, SimError> {
    let mut tracks: Vec<Track> = res
        .public_tracks
        .iter()
        .filter(|(id, _)| cfg.tracks.public.contains(id))
        .map(|(_, t)| t.clone())
        .collect();
    if tracks.len() != cfg.tracks.public.len() {
        return Err(SimError::internal(
            "training: a public track of the configuration is not in the resources",
        ));
    }
    let mut rng = Rng::new(cfg.seed ^ TRACK_SEED);
    for _ in 0..cfg.tracks.generated {
        tracks.push(generate_track((rng.next_u64() >> 32) as u32)?);
    }
    Ok(tracks)
}

/// Cumulative thresholds: `balanced`, `push`, `save_tires`, else `defend`.
#[derive(Debug, Clone, Copy)]
struct Manner {
    thresholds: [f64; 3],
    /// False makes the first change happen at the start.
    balanced: bool,
}

impl Manner {
    fn of(m: &super::config::Manners) -> Manner {
        let total = m.push + m.balanced + m.save_tires + m.defend;
        let total = if total > 0.0 { total } else { 1.0 };
        Manner {
            thresholds: [
                tidy(m.balanced / total),
                tidy((m.balanced + m.push) / total),
                tidy((m.balanced + m.push + m.save_tires) / total),
            ],
            balanced: m.balanced > 0.0,
        }
    }
}

/// `balanced` until a first change at 0 to 20 s, then a change every 8 to 30 s.
fn schedule(rng: &mut Rng, duration_s: f64, manner: &Manner) -> Vec<(f64, Command)> {
    let mut out = Vec::new();
    let mut t = if manner.balanced {
        rng.range(0.0, 20.0)
    } else {
        0.0
    };
    let [b, p, s] = manner.thresholds;
    while t < duration_s {
        let u = rng.next_f64();
        let c = if u < b {
            Command::Balanced
        } else if u < p {
            Command::Push
        } else if u < s {
            Command::SaveTires
        } else {
            Command::Defend
        };
        out.push((t, c));
        t += rng.range(8.0, 30.0);
    }
    out
}

struct Pool<'a> {
    fixed: Vec<Design>,
    /// Unused with `redraw`.
    random: Vec<Design>,
    redraw: bool,
    rules: &'a Ruleset,
    reference: &'a Design,
}

impl<'a> Pool<'a> {
    fn new(cfg: &Config, res: &'a Resources) -> Result<Pool<'a>, SimError> {
        let cars = &cfg.training_cars;
        let mut fixed = Vec::new();
        if cars.reference {
            fixed.push(res.reference.clone());
        }
        if cars.baselines {
            fixed.extend(res.entries.iter().map(|(_, d)| d.clone()));
        }
        let mut random = Vec::new();
        if !cars.redraw {
            let mut rng = Rng::new(cfg.seed ^ DESIGN_SEED);
            for _ in 0..cars.random_designs {
                random.push(fixtures::random_design(&mut rng, &res.ruleset)?);
            }
        }
        Ok(Pool {
            fixed,
            random,
            redraw: cars.redraw && cars.random_designs > 0,
            rules: &res.ruleset,
            reference: &res.reference,
        })
    }

    fn random_in(&self) -> bool {
        self.redraw || !self.random.is_empty()
    }

    fn fixed_one(&self, rng: &mut Rng) -> Design {
        self.fixed
            .get(rng.below(self.fixed.len() as u32) as usize)
            .cloned()
            .unwrap_or_else(|| self.reference.clone())
    }

    fn random_one(&self, rng: &mut Rng) -> Result<Design, SimError> {
        if self.redraw {
            fixtures::random_design(rng, self.rules)
        } else {
            Ok(self
                .random
                .get(rng.below(self.random.len() as u32) as usize)
                .cloned()
                .unwrap_or_else(|| self.reference.clone()))
        }
    }

    fn pick(&self, rng: &mut Rng) -> Result<Design, SimError> {
        if !self.fixed.is_empty() && self.random_in() {
            if rng.next_f64() < FIXED_SHARE {
                Ok(self.fixed_one(rng))
            } else {
                self.random_one(rng)
            }
        } else if !self.fixed.is_empty() {
            Ok(self.fixed_one(rng))
        } else {
            self.random_one(rng)
        }
    }
}

fn plan_runs(
    cfg: &Config,
    iteration: usize,
    res: &Resources,
    pool: &Pool<'_>,
) -> Result<Vec<Run>, SimError> {
    let mut rng = Rng::new(cfg.seed.wrapping_add(7919 * iteration as u32));
    let public = cfg.tracks.public.len();
    let generated = cfg.tracks.generated as usize;
    let manner = Manner::of(&cfg.manners);
    let (min_cars, max_cars) = cfg.race_cars;
    let solo_below = tidy(1.0 - cfg.race_share);
    let mut runs = Vec::with_capacity(cfg.runs);
    for r in 0..cfg.runs {
        // Public tracks three times as often as generated ones.
        let track = if public > 0 && generated > 0 {
            if r % 4 == 3 {
                public + rng.below(generated as u32) as usize
            } else {
                rng.below(public as u32) as usize
            }
        } else {
            rng.below(public.max(generated) as u32) as usize
        };
        let design = pool.pick(&mut rng)?;
        let solo = rng.next_f64() < solo_below;
        let mut field = Vec::new();
        let mut slot = 0;
        if !solo
            && cfg.training_cars.baselines
            && (min_cars..=max_cars).contains(&(eval::FIELD.len() as u32))
            && rng.next_f64() < DRIVE_FIELD_SHARE
        {
            for id in eval::FIELD {
                field.push(res.entry(id).unwrap_or(&res.reference).clone());
            }
            slot = field.len();
        } else if !solo {
            let others = (min_cars + rng.below(max_cars - min_cars + 1)) as usize;
            for _ in 0..others {
                field.push(pool.pick(&mut rng)?);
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
        let drawn = noise.get(rng.below(3) as usize).copied().unwrap_or(0.0);
        let steer_noise = if cfg.noise { drawn } else { 0.0 };
        let pedal_noise = if steer_noise > 0.0 { 0.08 } else { 0.0 };
        let kicks = rng.next_f64() < 0.3 && cfg.kicks;
        runs.push(Run {
            track,
            design,
            field,
            slot,
            seed: (rng.next_u64() >> 32) as u32,
            schedule: schedule(&mut rng, duration, &manner),
            teacher_drives,
            steer_noise,
            pedal_noise,
            kicks,
        });
    }
    Ok(runs)
}

/// With `reference`, the teacher drives and nothing is kept: the time to compare against.
fn run_one(
    run: &Run,
    reference: bool,
    cfg: &Config,
    track: &Track,
    rules: &Ruleset,
    net: &Arc<Net>,
) -> Result<Outcome, SimError> {
    let out = RefCell::new(Data::new(net.features().len()));
    let make_shadow =
        |spec: &crate::CarSpec, tm: &TrackModel, seed: u32, line: &RacingLine| Shadow {
            student: InstinctDriver::with_net(spec, tm, line, seed, Arc::clone(net)),
            teacher: Driver::with_line(spec, tm, line, seed),
            schedule: run.schedule.clone(),
            next: 0,
            teacher_drives: run.teacher_drives || reference,
            record: !reference,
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
    let (laps, time_s, finished, excursions) = if run.field.is_empty() {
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
            t.incidents
                .iter()
                .filter(|i| i.kind == IncidentType::OffTrack)
                .count(),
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
            r.result
                .incidents
                .iter()
                .filter(|i| i.kind == IncidentType::OffTrack && i.car_id.as_deref() == Some(&me))
                .count(),
        )
    };
    Ok(Outcome {
        samples: out.into_inner(),
        laps,
        time_s,
        finished,
        excursions,
    })
}

/// Task `i` runs on worker `i % threads`; results come back in task order.
fn run_all(
    tasks: &[(&Run, bool)],
    cfg: &Config,
    tracks: &[Track],
    rules: &Ruleset,
    net: &Arc<Net>,
) -> Result<Vec<Outcome>, SimError> {
    let threads = cfg.threads.max(1);
    let mut slots: Vec<Option<Result<Outcome, SimError>>> =
        (0..tasks.len()).map(|_| None).collect();
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|w| {
                scope.spawn(move || {
                    let mut done = Vec::new();
                    for (i, (run, reference)) in tasks.iter().enumerate().skip(w).step_by(threads) {
                        let r = match tracks.get(run.track) {
                            Some(t) => run_one(run, *reference, cfg, t, rules, net),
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

/// Glorot uniform weights, zero biases.
fn init(shape: &Shape, rng: &mut Rng) -> Net {
    let mut net = Net::zeros(shape);
    for layer in net.layers_mut() {
        let a = (6.0 / (layer.inputs + layer.units) as f64).sqrt();
        for v in &mut layer.w {
            *v = rng.range(-a, a);
        }
    }
    net
}

const RANGES: [(f64, f64); OUTPUTS] = [(-1.0, 1.0), (0.0, 1.0), (0.0, 1.0)];
/// Throttle and brake loss weights; steering's is per sample.
const W_THROTTLE: f64 = 1.0;
const W_BRAKE: f64 = 2.0;

struct Scratch {
    x: Vec<f64>,
    z: Vec<Vec<f64>>,
    h: Vec<Vec<f64>>,
    d: Vec<Vec<f64>>,
}

impl Scratch {
    fn new(net: &Net) -> Scratch {
        let widths = net.shape().hidden();
        Scratch {
            x: Vec::with_capacity(net.features().len()),
            z: widths.iter().map(|&w| vec![0.0; w]).collect(),
            h: widths.iter().map(|&w| vec![0.0; w]).collect(),
            d: widths.iter().map(|&w| vec![0.0; w]).collect(),
        }
    }
}

/// Same summation order as `Layer::unit`.
#[inline]
fn pre(layer: &Layer, j: usize, src: &[f64]) -> f64 {
    let row = layer
        .w
        .get(j * layer.inputs..(j + 1) * layer.inputs)
        .unwrap_or(&[]);
    let mut z = layer.b.get(j).copied().unwrap_or(0.0);
    for (w, xi) in row.iter().zip(src) {
        z += w * xi;
    }
    z
}

fn backprop(net: &Net, x: &[f32], m: &Meta, g: &mut Net, s: &mut Scratch) -> f64 {
    s.x.clear();
    s.x.extend(x.iter().map(|v| f64::from(*v)));
    let layers = net.layers();
    let hidden = layers.len().saturating_sub(1);
    for (l, layer) in layers.iter().enumerate().take(hidden) {
        let (before, rest) = s.h.split_at_mut(l);
        let src: &[f64] = if l == 0 {
            &s.x
        } else {
            before.last().map_or(&[], Vec::as_slice)
        };
        let (Some(h), Some(z)) = (rest.first_mut(), s.z.get_mut(l)) else {
            continue;
        };
        for (j, (hj, zj)) in h.iter_mut().zip(z.iter_mut()).enumerate() {
            let v = pre(layer, j, src);
            *zj = v;
            *hj = super::softsign(v);
        }
    }
    for d in &mut s.d {
        d.fill(0.0);
    }

    let sw = f64::from(m.w);
    let weights = [f64::from(m.w_steer) * sw, W_THROTTLE * sw, W_BRAKE * sw];
    let mut loss = 0.0;
    let last_h: &[f64] = s.h.last().map_or(&[], Vec::as_slice);
    let glayers = g.layers_mut();
    if let (Some(out), Some(gout), Some(dlast)) =
        (layers.get(hidden), glayers.get_mut(hidden), s.d.last_mut())
    {
        let width = out.inputs;
        for k in 0..OUTPUTS {
            let y = pre(out, k, last_h);
            let (lo, hi) = RANGES.get(k).copied().unwrap_or((-1.0, 1.0));
            let target = f64::from(m.y.get(k).copied().unwrap_or(0.0));
            let w = weights.get(k).copied().unwrap_or(1.0);
            // Error of the clamped output; the gradient passes straight through the clamp.
            let e = y.clamp(lo, hi) - target;
            loss += w * e * e;
            let dy = 2.0 * w * e;
            if dy == 0.0 {
                continue;
            }
            if let Some(b) = gout.b.get_mut(k) {
                *b += dy;
            }
            let row = out.w.get(k * width..(k + 1) * width).unwrap_or(&[]);
            let grow = gout
                .w
                .get_mut(k * width..(k + 1) * width)
                .unwrap_or(&mut []);
            for ((gw, h), (d, w)) in grow.iter_mut().zip(last_h).zip(dlast.iter_mut().zip(row)) {
                *gw += dy * h;
                *d += dy * w;
            }
        }
    }

    for l in (0..hidden).rev() {
        let (Some(layer), Some(glayer)) = (layers.get(l), glayers.get_mut(l)) else {
            continue;
        };
        let (dbefore, drest) = s.d.split_at_mut(l);
        let Some(dl) = drest.first() else {
            continue;
        };
        let src: &[f64] = if l == 0 {
            &s.x
        } else {
            s.h.get(l - 1).map_or(&[], Vec::as_slice)
        };
        let mut dprev = if l == 0 { None } else { dbefore.last_mut() };
        let zl = s.z.get(l).map_or(&[][..], Vec::as_slice);
        let n = layer.inputs;
        for (j, (z, dj)) in zl.iter().zip(dl).enumerate() {
            let den = 1.0 + z.abs();
            let dz = dj / (den * den);
            if dz == 0.0 {
                continue;
            }
            if let Some(b) = glayer.b.get_mut(j) {
                *b += dz;
            }
            let grow = glayer.w.get_mut(j * n..(j + 1) * n).unwrap_or(&mut []);
            match dprev.as_deref_mut() {
                Some(dp) => {
                    let row = layer.w.get(j * n..(j + 1) * n).unwrap_or(&[]);
                    for ((gw, h), (d, w)) in grow.iter_mut().zip(src).zip(dp.iter_mut().zip(row)) {
                        *gw += dz * h;
                        *d += dz * w;
                    }
                }
                None => {
                    for (gw, xi) in grow.iter_mut().zip(src) {
                        *gw += dz * xi;
                    }
                }
            }
        }
    }
    loss
}

struct Adam {
    m: Vec<f64>,
    v: Vec<f64>,
    b1t: f64,
    b2t: f64,
}

const ADAM_B1: f64 = 0.9;
const ADAM_B2: f64 = 0.999;
const ADAM_EPS: f64 = 1e-8;
/// The kept network is an EMA of the fitted weights, decayed per batch.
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

/// Learning rate decays geometrically from `lr0` to `lr1`. Returns the last pass's mean loss.
#[allow(clippy::too_many_arguments)]
fn fit(
    net: &mut Net,
    avg: &mut Net,
    adam: &mut Adam,
    data: &Data,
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
    let mut g = Net::zeros(net.shape());
    let mut scratch = Scratch::new(net);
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
                if let Some(m) = data.meta.get(i) {
                    sum += backprop(net, data.row(i), m, &mut g, &mut scratch);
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

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rollouts {
    pub runs: usize,
    pub finished: usize,
    pub excursions: usize,
    /// Network time against the teacher's on identical solo runs both finished, percent.
    pub time_vs_teacher_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    /// 0-based.
    pub iteration: usize,
    pub of: usize,
    pub laps_used: u64,
    pub samples: usize,
    pub loss: f64,
    pub rollouts: Rollouts,
    pub line: String,
}

#[derive(Debug, Clone)]
pub struct Trained {
    pub net: Net,
    pub notes: Vec<String>,
    pub samples: usize,
}

pub fn train(cfg: &Config, log: &mut dyn FnMut(&str)) -> Result<Trained, SimError> {
    let res = Resources::compiled()?;
    train_with(cfg, &res, &mut |p| log(&p.line))
}

pub fn train_with(
    cfg: &Config,
    res: &Resources,
    progress: &mut dyn FnMut(&Progress),
) -> Result<Trained, SimError> {
    let tracks = training_tracks(cfg, res)?;
    let pool = Pool::new(cfg, res)?;
    let mut rng = Rng::new(cfg.seed);
    let mut net = init(&cfg.shape, &mut rng);
    let mut avg = net.clone();
    let mut adam = Adam::new(net.len());
    let mut data = Data::new(net.features().len());
    let mut notes = Vec::new();
    let fits = cfg.iterations.max(1);
    let (lr_start, lr_end) = (cfg.fit.lr_start, cfg.fit.lr_end);
    let lr_at = |i: usize| lr_start * libm::pow(lr_end / lr_start, i as f64 / fits as f64);
    for it in 0..cfg.iterations {
        let runs = plan_runs(cfg, it, res, &pool)?;
        let frozen = Arc::new(avg.clone());
        // Runs, then a teacher reference for each solo run the network drives.
        let mut tasks: Vec<(&Run, bool)> = runs.iter().map(|r| (r, false)).collect();
        tasks.extend(
            runs.iter()
                .filter(|r| !r.teacher_drives && r.field.is_empty())
                .map(|r| (r, true)),
        );
        let mut outcomes = run_all(&tasks, cfg, &tracks, &res.ruleset, &frozen)?;
        let references = outcomes.split_off(runs.len());
        let mut finished = 0;
        let mut laps = 0;
        let mut student_runs = 0;
        let mut excursions = 0;
        let (mut mine_s, mut teacher_s, mut pairs) = (0.0, 0.0, 0usize);
        let mut refs = references.iter();
        for (run, o) in runs.iter().zip(&outcomes) {
            if !run.teacher_drives {
                student_runs += 1;
                finished += usize::from(o.finished);
                laps += o.laps;
                excursions += o.excursions;
                if run.field.is_empty()
                    && let Some(r) = refs.next()
                    && o.finished
                    && r.finished
                {
                    mine_s += o.time_s;
                    teacher_s += r.time_s;
                    pairs += 1;
                }
            }
        }
        data.reserve(outcomes.iter().map(|o| o.samples.len()).sum());
        for o in outcomes {
            data.append(o.samples);
        }
        let last = it + 1 == cfg.iterations;
        let epochs = if last {
            cfg.fit.final_epochs
        } else {
            cfg.fit.epochs
        };
        let (lr0, lr1) = if last {
            (lr_at(it), lr_end)
        } else {
            (lr_at(it), lr_at(it + 1))
        };
        let loss = fit(
            &mut net,
            &mut avg,
            &mut adam,
            &data,
            epochs,
            cfg.fit.batch,
            (lr0, lr1),
            &mut rng,
        );
        let line = format!(
            "iteration {it}: {} runs, network drove {student_runs} ({finished} finished, {laps} laps); {} samples; loss {loss:.5}",
            runs.len(),
            data.len()
        );
        progress(&Progress {
            iteration: it,
            of: cfg.iterations,
            laps_used: (it as u64 + 1) * cfg.runs as u64 * u64::from(cfg.laps),
            samples: data.len(),
            loss,
            rollouts: Rollouts {
                runs: student_runs,
                finished,
                excursions,
                time_vs_teacher_pct: (pairs > 0 && teacher_s > 0.0)
                    .then(|| 100.0 * (mine_s / teacher_s - 1.0)),
            },
            line: line.clone(),
        });
        notes.push(line);
    }
    Ok(Trained {
        net: avg,
        notes,
        samples: data.len(),
    })
}

fn header_notes(cfg: &Config, trained: &Trained, writer: &str) -> Vec<String> {
    let mut notes = vec![
        format!("The instinct's weights. Written by {writer}."),
        format!(
            "seed {} iterations {} runs {} laps {} epochs {}/{} record_every {} lr {}..{} batch {}",
            cfg.seed,
            cfg.iterations,
            cfg.runs,
            cfg.laps,
            cfg.fit.epochs,
            cfg.fit.final_epochs,
            cfg.record_every,
            cfg.fit.lr_start,
            cfg.fit.lr_end,
            cfg.fit.batch
        ),
    ];
    notes.extend(trained.notes.iter().cloned());
    notes
}

/// `gt3-instinct-1` for the committed shape, else `gt3-instinct-2`.
pub fn weights_text(cfg: &Config, trained: &Trained) -> String {
    let notes = header_notes(
        cfg,
        trained,
        "`cargo run --release -p sim-core --example train_instinct`",
    );
    trained
        .net
        .to_text_v1(&notes)
        .unwrap_or_else(|| trained.net.to_text(&notes))
}

/// `gt3-instinct-2` with the configuration in its header.
pub fn weights_text_v2(cfg: &Config, trained: &Trained) -> String {
    let mut notes = header_notes(cfg, trained, "gt3-train");
    notes.insert(1, format!("config {}", cfg.to_json()));
    trained.net.to_text(&notes)
}
