//! The racing line: a minimum-curvature path inside the track edges.
//!
//! The line is a lateral offset `e_i` from the centerline at planning samples `i`, evenly
//! spaced along the centerline. The planning samples do not start at the timing line: they are
//! anchored at a point fixed by the circuit's shape (the phase of the centerline's first
//! Fourier harmonic, see [`anchor_s`]) and placed on the centerline curve itself by Hermite
//! interpolation of the track's samples and headings. Moving the start line therefore moves
//! nothing the line is built from, and the line is a function of the circuit alone. [`Line`]
//! keeps the anchor (`s0`), and every lookup by the simulator's `s_m` goes through it
//! ([`Line::at`]).
//!
//! The offsets minimize the sum of squared second differences of the line's points (a discrete
//! minimum-curvature line) subject to `|e_i| <= bound_i`, where the bound keeps all four wheels
//! of this car on the track, and to `|curvature_i| <= k_lock`, the tightest bend this car can
//! steer with [`LOCK_USE`] of its lock. The objective is exactly quadratic in the offsets
//! (`H e = -g` with `H` cyclic pentadiagonal). The edge bounds are handled exactly by a
//! primal-dual active-set loop over direct solves of the cyclic system (a banded `L D L^T`
//! factorization plus a 2x2 Schur complement for the wrap-around). The curvature bound is
//! linear in the offsets for a fixed line shape (the second difference's component along the
//! normal), so it enters as an augmented-Lagrangian penalty whose terms keep `H`
//! pentadiagonal; its multipliers, the bounds (which depend on the line's angle to the track),
//! and the linearization are updated together until the finished line satisfies both. The
//! offsets are solved along the normals of the sampled polyline (see [`solve_on_polyline`]).

use crate::math::{atan2, cos, hypot, sin, tan, wrap_angle};
use crate::track::TrackModel;

/// The racing line, at the planning samples.
#[derive(Debug, Clone)]
pub(crate) struct Line {
    /// Planning sample spacing, m (the track's sample spacing).
    pub ds_c: f64,
    /// Centerline distance of planning sample 0, m, in `[0, length)`: sample `i` sits at
    /// `s0 + i ds_c` (wrapped). Fixed by the circuit's shape, not by the start line.
    pub s0: f64,
    /// Lateral offset from the centerline curve, positive to the right, m.
    pub offset: Vec<f64>,
    /// Direction of the line, rad.
    pub heading: Vec<f64>,
    /// Signed curvature of the line, 1/m, positive turning right.
    pub curvature: Vec<f64>,
    /// Distance along the line from sample `i` to sample `i + 1`, m.
    pub seg: Vec<f64>,
    /// Largest allowed `|offset|` at each sample, m.
    pub bounds: Vec<f64>,
    /// Curvature of the centerline at each sample, 1/m: the simulator measures offsets from
    /// the chords between its samples, which sit inside the curve by a sagitta that depends
    /// on it ([`Line::offset_at`]).
    pub center_curvature: Vec<f64>,
}

/// What of a car its racing line depends on: its geometry (how far its wheels reach and how
/// tight it can turn) and the few capabilities that set how far it strays from the line (its
/// lateral grip and its top speed). Cars with equal values drive the same line, so a race can
/// build it once for all of them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LineGeometry {
    /// Half the car's track width, m.
    pub half_track_m: f64,
    /// Distance from the CG to the farther axle, m: how far a wheel swings sideways when the
    /// car points across the track.
    pub axle_reach_m: f64,
    /// Wheelbase, m, and front wheel angle at full lock, rad: the tightest bend the car can
    /// drive is `tan(lock) / wheelbase`.
    pub wheelbase_m: f64,
    pub max_steer_rad: f64,
    /// Lateral grip at a standstill, m/s^2 (tire friction at the static load times g), and
    /// the grip downforce adds per (m/s)^2 of speed, 1/m.
    pub grip_ms2: f64,
    pub grip_per_v2: f64,
    /// Top speed, m/s.
    pub top_speed_ms: f64,
}

impl LineGeometry {
    pub fn of(spec: &crate::CarSpec) -> LineGeometry {
        let static_load = spec.mass_kg * spec.gravity_ms2 / 4.0;
        let mu = spec.tire_mu * spec.tire_load_factor(static_load);
        let lift = spec.lift_area_front_m2 + spec.lift_area_rear_m2;
        LineGeometry {
            half_track_m: spec.track_width_m / 2.0,
            axle_reach_m: spec.cg_to_front_m.max(spec.cg_to_rear_m),
            wheelbase_m: spec.wheelbase_m,
            max_steer_rad: spec.max_steer_rad,
            grip_ms2: mu * spec.gravity_ms2,
            grip_per_v2: mu * 0.5 * spec.air_density_kgm3 * lift / spec.mass_kg.max(1.0),
            top_speed_ms: spec.top_speed_ms(),
        }
    }

    /// The lateral acceleration this car would corner at on a bend of curvature `kappa`,
    /// m/s^2: at its grip limit (`v^2 kappa = grip + grip_per_v2 v^2`), or at top speed on a
    /// bend gentle enough to take flat out.
    fn cornering_ms2(&self, kappa: f64) -> f64 {
        let k = kappa.abs();
        let v_top2 = self.top_speed_ms * self.top_speed_ms;
        let room = k - self.grip_per_v2;
        let v2 = if room > 0.0 {
            (self.grip_ms2 / room).min(v_top2)
        } else {
            v_top2
        };
        k * v2
    }

    /// How far this car is expected to stray from its line toward the edge on a bend of
    /// curvature `kappa`, m: a base for corrections plus the error the path loop leaves when
    /// its curvature feedforward misses a share of the bend, which grows with the lateral
    /// acceleration (`e ~ share (v T)^2 kappa = share T^2 a`).
    fn tracking_error(&self, kappa: f64) -> f64 {
        TRACKING_BASE_M + TRACKING_GAIN_S2 * self.cornering_ms2(kappa)
    }

    /// The distance over which a tracking error builds up and dies away on a bend of
    /// curvature `kappa`, m: the path loop's response time at the cornering speed.
    fn tracking_reach(&self, kappa: f64) -> f64 {
        let k = kappa.abs().max(1e-6);
        TRACKING_TIME_S * (self.cornering_ms2(kappa) / k).sqrt()
    }

    /// The tightest curvature the line may ask of this car, 1/m: [`LOCK_USE`] of full lock,
    /// leaving the rest for slip angles and corrections.
    pub(crate) fn max_curvature(&self) -> f64 {
        tan(LOCK_USE * self.max_steer_rad) / self.wheelbase_m.max(1e-6)
    }

    /// How far from the CG, across the track, the outermost wheel sits when the car points
    /// `angle` (rad) away from the track direction: the simulator's on-track test measures each
    /// wheel's displacement along the track normal at the CG's projection.
    fn wheel_reach(&self, angle: f64) -> f64 {
        let a = angle.abs().min(std::f64::consts::FRAC_PI_2);
        self.half_track_m * cos(a) + self.axle_reach_m * sin(a)
    }

    /// The farthest wheel reach for a car whose body points `angle` from the track direction
    /// give or take the body-slip allowance, either way: a mirror-image bend gets the same
    /// margin.
    fn wheel_reach_slipping(&self, angle: f64) -> f64 {
        self.wheel_reach(angle + BODY_SLIP_ALLOWANCE_RAD)
            .max(self.wheel_reach(angle - BODY_SLIP_ALLOWANCE_RAD))
    }
}

/// The tracking allowance (see [`LineGeometry::tracking_error`]): the base, m, and the share
/// of the lateral acceleration, s^2 (a feedforward error of about 13% of the curvature over the
/// path loop's 0.55 s preview: 0.13 x 0.55^2). Calibrated on the measured deviation toward
/// the edge, which grows from about 0.2 m below 9 m/s^2 to 0.85 m at 15 m/s^2.
const TRACKING_BASE_M: f64 = 0.25;
const TRACKING_GAIN_S2: f64 = 0.04;
/// Response time of the path loop, s (its preview time).
const TRACKING_TIME_S: f64 = 0.55;
/// Allowance for the car pointing off its path (body slip), rad.
const BODY_SLIP_ALLOWANCE_RAD: f64 = 0.06;
/// Share of full lock a planned line may need geometrically.
const LOCK_USE: f64 = 0.7;
/// Most passes of the outer loop (edge bounds from the line's angles, curvature multipliers,
/// linearization). It settles in a handful.
const LINE_PASSES: usize = 40;
/// Weight of the curvature penalty at a sample, relative to the objective's own weight there.
const CURVATURE_WEIGHT: f64 = 50.0;
/// The outer loop has settled when no bound moves by more than this, m, and the curvature
/// bound holds within [`CURVATURE_TOLERANCE`] (relative).
const BOUND_SETTLED_M: f64 = 1e-4;
const CURVATURE_TOLERANCE: f64 = 2e-3;
/// ... and no curvature weight changes by more than this (relative).
const WEIGHT_SETTLED: f64 = 1e-3;
/// Weight of the steering barrier in the objective (see `Solver::settle`).
const LOCK_BARRIER: f64 = 0.0;
/// Where the car's own curvature limit cannot be met, the smallest that can is found by this
/// many bisection steps between it and this multiple of it.
const RELAX_STEPS: usize = 8;
const RELAX_MAX: f64 = 1.3;

fn get(v: &[f64], i: usize) -> f64 {
    v.get(i).copied().unwrap_or(0.0)
}

impl Line {
    pub fn len(&self) -> usize {
        self.offset.len()
    }

    /// The planning samples either side of centerline distance `s` (any real number) and the
    /// fraction of the way from the first to the second.
    pub fn locate(&self, s: f64) -> (usize, usize, f64) {
        let n = self.len().max(1);
        let length = self.ds_c * n as f64;
        let rel = s - self.s0;
        let rel = if rel.is_finite() && length > 0.0 {
            rel - length * (rel / length).floor()
        } else {
            0.0
        };
        let f = (rel / self.ds_c.max(1e-9)).max(0.0);
        let i = (f.floor() as usize) % n;
        (i, (i + 1) % n, (f - f.floor()).clamp(0.0, 1.0))
    }

    /// A per-sample array of this line (or of a plan built on it) at centerline distance `s`,
    /// linearly interpolated.
    pub fn at(&self, values: &[f64], s: f64) -> f64 {
        let (i, j, u) = self.locate(s);
        get(values, i) + (get(values, j) - get(values, i)) * u
    }

    /// The line's heading at centerline distance `s`, rad, interpolated along the shorter arc.
    pub fn heading_at(&self, s: f64) -> f64 {
        let (i, j, u) = self.locate(s);
        let h0 = get(&self.heading, i);
        wrap_angle(h0 + wrap_angle(get(&self.heading, j) - h0) * u)
    }

    /// The line's offset at centerline distance `s` as the simulator measures offsets: from the
    /// chord between its centerline samples (every `ds_c` from the start line), which lies
    /// inside the curve by `u (1 - u) ds^2 kappa / 2` at fraction `u` along it.
    pub fn offset_at(&self, s: f64) -> f64 {
        let ds = self.ds_c.max(1e-9);
        let f = s / ds;
        let u = if f.is_finite() { f - f.floor() } else { 0.0 };
        self.at(&self.offset, s)
            - u * (1.0 - u) * ds * ds * self.at(&self.center_curvature, s) / 2.0
    }

    /// Builds the line on `track` for a car of `geometry`: every wheel stays on the track with
    /// an allowance for tracking error, where the wheels' reach across the track depends on how
    /// far the line (and the car on it) points away from the track direction, and no bend is
    /// tighter than the car can steer ([`LineGeometry::max_curvature`]). Where no line inside
    /// the edges is that gentle, the bound is relaxed to the smallest that can be met (found by
    /// bisection): a bend the car can barely steer is driven on the line of least peak
    /// curvature.
    pub fn build(track: &TrackModel, geometry: &LineGeometry) -> Line {
        let fresh = Solver::new(track, geometry);
        let k_lock = geometry.max_curvature();
        let mut solver = fresh.clone();
        if solver.settle(k_lock, LINE_PASSES) > CURVATURE_TOLERANCE {
            // The smallest limit that can be met, by bisection over a fixed bracket, each trial
            // from the same start, so the result depends only on the circuit and the car.
            let (mut lo, mut hi) = (k_lock, k_lock * RELAX_MAX);
            let mut best: Option<Solver> = None;
            for _ in 0..RELAX_STEPS {
                let mid = 0.5 * (lo + hi);
                let mut trial = fresh.clone();
                if trial.settle(mid, LINE_PASSES) <= CURVATURE_TOLERANCE {
                    hi = mid;
                    best = Some(trial);
                } else {
                    lo = mid;
                }
            }
            solver = match best {
                Some(b) => b,
                None => {
                    let mut widest = fresh;
                    widest.settle(hi, LINE_PASSES);
                    widest
                }
            };
        }
        solver.line(track)
    }

    /// The line through the points `e` along the normals of `poly`: offsets measured along the
    /// curve normals of `frame` (the simulator's measure), headings, curvature (of the circle
    /// through each point and its neighbours, then a short moving average, which cannot
    /// exceed the largest of the three), and segment lengths.
    fn from_points(
        track: &TrackModel,
        frame: &Frame,
        poly: &Frame,
        e: &[f64],
        bounds: Vec<f64>,
    ) -> Line {
        let n = frame.len();
        let p = |i: isize| poly.point(e, i);
        let seg: Vec<f64> = (0..n as isize)
            .map(|i| {
                let (a, b) = (p(i), p(i + 1));
                hypot(b.0 - a.0, b.1 - a.1).max(1e-6)
            })
            .collect();
        let heading: Vec<f64> = (0..n as isize)
            .map(|i| {
                let (a, b) = (p(i - 1), p(i + 1));
                atan2(b.1 - a.1, b.0 - a.0)
            })
            .collect();
        let raw: Vec<f64> = (0..n as isize)
            .map(|i| poly.second_difference(e, i as usize).1)
            .collect();
        let at = |v: &[f64], i: isize| get(v, i.rem_euclid(n.max(1) as isize) as usize);
        let curvature: Vec<f64> = (0..n as isize)
            .map(|i| (at(&raw, i - 1) + 2.0 * at(&raw, i) + at(&raw, i + 1)) / 4.0)
            .collect();
        Line {
            ds_c: track.ds_m(),
            s0: frame.s0,
            offset: along_frame(frame, poly, e, &bounds),
            heading,
            curvature,
            seg,
            bounds,
            center_curvature: frame.kappa.clone(),
        }
    }
}

/// The state of the line's outer loop: everything a pass updates.
#[derive(Clone)]
struct Solver {
    frame: Frame,
    poly: Frame,
    geometry: LineGeometry,
    half_width: f64,
    ds: f64,
    /// Weights of the objective's terms for true curvature, `(ds / spacing)^4`.
    weights: Vec<f64>,
    /// Edge bounds for the next solve, and those the current offsets were solved with.
    bounds: Vec<f64>,
    solved_with: Vec<f64>,
    /// Edge bounds held by the last solve (its warm start).
    fixed: Vec<i8>,
    /// The curvature bound per sample: the sign of the bend where it is held (0 when free),
    /// its multiplier as a shift of the target (m of second difference), and the ratio of the
    /// second difference to the curvature on the current line (the linearization).
    side: Vec<f64>,
    shift: Vec<f64>,
    scale: Vec<f64>,
    /// Offsets along the polyline normals.
    e: Vec<f64>,
    /// The tracking allowance at each sample, m.
    allowance: Vec<f64>,
}

impl Solver {
    fn new(track: &TrackModel, geometry: &LineGeometry) -> Solver {
        let frame = Frame::anchored(track);
        let poly = frame.polyline_normals();
        let n = frame.len();
        let ds = track.ds_m();
        let mut solver = Solver {
            frame,
            poly,
            geometry: *geometry,
            half_width: track.width_m() / 2.0,
            ds,
            weights: vec![1.0; n],
            bounds: Vec::new(),
            solved_with: Vec::new(),
            fixed: vec![0; n],
            side: vec![0.0; n],
            shift: vec![0.0; n],
            scale: vec![ds * ds; n],
            e: vec![0.0; n],
            allowance: Vec::new(),
        };
        solver.allowance = solver.allowances(&solver.frame.kappa);
        solver.bounds = (0..n).map(|i| solver.bound_at(i, 0.0)).collect();
        solver.solved_with.clone_from(&solver.bounds);
        solver
    }

    /// The bound on `|offset|` at sample `i` for a line at `angle` to the track: half the width
    /// less the farthest wheel's reach, the tracking allowance, and the sagitta of the
    /// simulator's chords (`ds^2 |kappa| / 8`: it measures edges from the chords between its
    /// samples, which cut inside the curve, so the outside of a bend is that much nearer).
    fn bound_at(&self, i: usize, angle: f64) -> f64 {
        let sagitta = self.ds * self.ds * get(&self.frame.kappa, i).abs() / 8.0;
        (self.half_width
            - self.geometry.wheel_reach_slipping(angle)
            - get(&self.allowance, i)
            - sagitta)
            .max(0.0)
    }

    /// The tracking allowance along a line of curvature `kappa` per sample: the error expected
    /// at each sample ([`LineGeometry::tracking_error`]), carried forward over the distance the
    /// path loop takes to remove it, so it holds up to and through the place where the line
    /// reaches the edge after a bend.
    fn allowances(&self, kappa: &[f64]) -> Vec<f64> {
        let n = kappa.len();
        let mut out = vec![0.0_f64; n];
        for (j, k) in kappa.iter().enumerate() {
            let error = self.geometry.tracking_error(*k);
            let reach = (self.geometry.tracking_reach(*k) / self.ds.max(1e-9)).ceil();
            let steps = (reach.max(0.0) as usize).min(n);
            for step in 0..=steps {
                if let Some(slot) = out.get_mut((j + step) % n.max(1)) {
                    *slot = slot.max(error);
                }
            }
        }
        out
    }

    /// Passes of the outer loop with the curvature limit `k_limit` until it settles (or
    /// `passes` run out). Returns how far the line's curvature exceeds the limit at worst
    /// (relative; 0 or less when it holds).
    fn settle(&mut self, k_limit: f64, passes: usize) -> f64 {
        let n = self.frame.len();
        let mut worst = f64::INFINITY;
        for _ in 0..passes {
            let limits: Vec<f64> = (0..n)
                .map(|i| k_limit * get(&self.scale, i) - get(&self.shift, i))
                .collect();
            let base = Quadratic::of(&self.poly, &self.weights);
            let (e, fixed, side) = solve_constrained(
                &base,
                &self.poly,
                &self.weights,
                &self.bounds,
                &limits,
                std::mem::take(&mut self.fixed),
                std::mem::take(&mut self.side),
            );
            self.e = e;
            self.fixed = fixed;
            self.side = side;
            self.solved_with.clone_from(&self.bounds);
            let poly = &self.poly;
            // The linearization (ratio of the normal second difference to the curvature
            // through the same three points, the measure the finished line reports) and the
            // multipliers, as shifts of the held targets.
            worst = f64::NEG_INFINITY;
            for i in 0..n {
                let (m, kappa) = poly.second_difference(&self.e, i);
                let sc = if kappa.abs() > 1e-9 && m / kappa > 0.0 {
                    m / kappa
                } else {
                    get(&self.scale, i)
                };
                worst = worst.max(kappa.abs() / k_limit - 1.0);
                let held = get(&self.side, i) != 0.0;
                let shift = get(&self.shift, i);
                if let (Some(b), Some(c)) = (self.shift.get_mut(i), self.scale.get_mut(i)) {
                    *b = if held {
                        (shift + m.abs() - k_limit * sc).clamp(0.0, MAX_SHIFT * k_limit * sc)
                    } else {
                        0.0
                    };
                    *c = sc;
                }
            }
            // Weights for true curvature from this line's spacing, and for the steering
            // barrier: the objective is `sum kappa^2 + LOCK_BARRIER kappa^8 / k_lock^6`, whose
            // reweighted form has weight `1 + 4 LOCK_BARRIER (kappa / k_lock)^6`. It is nothing
            // in an ordinary bend and keeps a bend near this car's lock from being taken tighter
            // than it must. Half way there each pass (geometrically), so the reweighting does
            // not overshoot.
            let k_lock = self.geometry.max_curvature().max(1e-9);
            let mut reweighted = 0.0_f64;
            for i in 0..n as isize {
                let (a, b, c) = (
                    poly.point(&self.e, i - 1),
                    poly.point(&self.e, i),
                    poly.point(&self.e, i + 1),
                );
                let spacing = 0.5 * (hypot(b.0 - a.0, b.1 - a.1) + hypot(c.0 - b.0, c.1 - b.1));
                let r = self.ds / spacing.max(1e-3 * self.ds);
                let near = menger(a.0, a.1, b.0, b.1, c.0, c.1) / k_lock;
                let near6 = near * near * near * near * near * near;
                let target = r * r * r * r * (1.0 + 4.0 * LOCK_BARRIER * near6);
                if let Some(slot) = self.weights.get_mut(poly.wrap(i)) {
                    let w = (*slot * target).sqrt();
                    reweighted = reweighted.max((w / *slot - 1.0).abs());
                    *slot = w;
                }
            }
            // Edge bounds from the line's angle to the track and the tracking allowance its
            // bends need.
            let kappa: Vec<f64> = (0..n)
                .map(|i| poly.second_difference(&self.e, i).1)
                .collect();
            self.allowance = self.allowances(&kappa);
            let next: Vec<f64> = (0..n as isize)
                .map(|i| {
                    let (a, b) = (poly.point(&self.e, i - 1), poly.point(&self.e, i + 1));
                    let w = poly.wrap(i);
                    // Against the centerline polyline's own direction (from positions only).
                    let heading = atan2(b.1 - a.1, b.0 - a.0);
                    let center = atan2(-get(&poly.nx, w), get(&poly.ny, w));
                    self.bound_at(w, wrap_angle(heading - center))
                })
                .collect();
            let moved = next
                .iter()
                .zip(&self.bounds)
                .fold(0.0_f64, |a, (x, y)| a.max((x - y).abs()));
            if moved < BOUND_SETTLED_M
                && reweighted < WEIGHT_SETTLED
                && worst <= CURVATURE_TOLERANCE
            {
                break;
            }
            self.bounds = next;
        }
        worst
    }

    /// The line the last pass solved.
    fn line(&self, track: &TrackModel) -> Line {
        Line::from_points(
            track,
            &self.frame,
            &self.poly,
            &self.e,
            self.solved_with.clone(),
        )
    }
}

/// The curvature multiplier may shift a sample's target by at most this share of its limit:
/// a bend no line can take within the car's lock stays as tight as the edges force, without
/// distorting the rest of the line.
const MAX_SHIFT: f64 = 0.5;

/// Where the planning samples start, m along the centerline from the start line: the phase of
/// the centerline's dominant first Fourier harmonic, `z(s) ~ c + A e^(+-i 2 pi s / L)`. Moving
/// the start line by `d` moves this point by `-d` in the new coordinates, so it is the same
/// place on the circuit. The track's samples lie exactly on its spline, and the sum over them
/// is the trapezoid rule on a smooth periodic function, so the phase is exact to far below a
/// millimeter wherever the samples fall.
fn anchor_s(track: &TrackModel) -> f64 {
    let n = track.sample_count();
    let length = track.length_m();
    if n == 0 || length <= 0.0 {
        return 0.0;
    }
    let w = 2.0 * std::f64::consts::PI / length;
    // Sums of z e^(-i w s) (plus) and z e^(+i w s) (minus), z = x + i y.
    let (mut pr, mut pi, mut mr, mut mi) = (0.0, 0.0, 0.0, 0.0);
    for k in 0..n {
        let p = track.sample(k);
        let a = w * k as f64 * track.ds_m();
        let (c, s) = (cos(a), sin(a));
        // (x + i y)(c - i s) and (x + i y)(c + i s).
        pr += p.x * c + p.y * s;
        pi += p.y * c - p.x * s;
        mr += p.x * c - p.y * s;
        mi += p.y * c + p.x * s;
    }
    let (plus, minus) = (hypot(pr, pi), hypot(mr, mi));
    if plus.max(minus) <= 0.0 {
        return 0.0;
    }
    // Plus: A e^(i w s0') with arg = w d for a start moved by d, so the anchor is -arg / w.
    // Minus: arg = -w d, so the anchor is +arg / w.
    let s0 = if plus >= minus {
        -atan2(pi, pr) / w
    } else {
        atan2(mi, mr) / w
    };
    track.wrap_s(s0)
}

/// The planning samples (on the centerline curve) and their right-hand normals.
#[derive(Clone)]
struct Frame {
    s0: f64,
    cx: Vec<f64>,
    cy: Vec<f64>,
    nx: Vec<f64>,
    ny: Vec<f64>,
    heading: Vec<f64>,
    kappa: Vec<f64>,
}

impl Frame {
    /// `n` samples every `ds` from [`anchor_s`], on the centerline curve: quintic Hermite
    /// interpolation between the track's samples with their exact headings and curvatures (the
    /// chord between samples cuts inside the curve by up to `ds^2 kappa / 8`, a few cm in a
    /// tight bend, and how the chords fall would again depend on the start line).
    fn anchored(track: &TrackModel) -> Frame {
        let n = track.sample_count();
        let ds = track.ds_m();
        let s0 = anchor_s(track);
        let mut f = Frame {
            s0,
            cx: Vec::with_capacity(n),
            cy: Vec::with_capacity(n),
            nx: Vec::with_capacity(n),
            ny: Vec::with_capacity(n),
            heading: Vec::with_capacity(n),
            kappa: Vec::with_capacity(n),
        };
        for j in 0..n {
            let s = track.wrap_s(s0 + j as f64 * ds);
            let fi = s / ds;
            let i = fi.floor().max(0.0) as usize;
            let u = (fi - fi.floor()).clamp(0.0, 1.0);
            let (a, b) = (track.sample(i), track.sample(i + 1));
            // Position, first, and second derivative in u (s = u ds): p, ds t, ds^2 kappa n.
            let (ta, tb) = (
                (cos(a.heading), sin(a.heading)),
                (cos(b.heading), sin(b.heading)),
            );
            let (va, vb) = ((ds * ta.0, ds * ta.1), (ds * tb.0, ds * tb.1));
            let (qa, qb) = (ds * ds * a.curvature, ds * ds * b.curvature);
            let (aa, ab) = ((-qa * ta.1, qa * ta.0), (-qb * tb.1, qb * tb.0));
            let (u2, u3) = (u * u, u * u * u);
            let (u4, u5) = (u3 * u, u3 * u2);
            let h = [
                1.0 - 10.0 * u3 + 15.0 * u4 - 6.0 * u5,
                u - 6.0 * u3 + 8.0 * u4 - 3.0 * u5,
                0.5 * (u2 - 3.0 * u3 + 3.0 * u4 - u5),
                0.5 * (u3 - 2.0 * u4 + u5),
                -4.0 * u3 + 7.0 * u4 - 3.0 * u5,
                10.0 * u3 - 15.0 * u4 + 6.0 * u5,
            ];
            let d = [
                -30.0 * u2 + 60.0 * u3 - 30.0 * u4,
                1.0 - 18.0 * u2 + 32.0 * u3 - 15.0 * u4,
                0.5 * (2.0 * u - 9.0 * u2 + 12.0 * u3 - 5.0 * u4),
                0.5 * (3.0 * u2 - 8.0 * u3 + 5.0 * u4),
                -12.0 * u2 + 28.0 * u3 - 15.0 * u4,
                30.0 * u2 - 60.0 * u3 + 30.0 * u4,
            ];
            let mix = |w: &[f64; 6], k: usize| {
                let pick = |v: (f64, f64)| if k == 0 { v.0 } else { v.1 };
                w[0] * pick((a.x, a.y))
                    + w[1] * pick(va)
                    + w[2] * pick(aa)
                    + w[3] * pick(ab)
                    + w[4] * pick(vb)
                    + w[5] * pick((b.x, b.y))
            };
            f.cx.push(mix(&h, 0));
            f.cy.push(mix(&h, 1));
            let heading = atan2(mix(&d, 1), mix(&d, 0));
            f.heading.push(heading);
            f.nx.push(-sin(heading));
            f.ny.push(cos(heading));
            f.kappa.push(a.curvature + (b.curvature - a.curvature) * u);
        }
        f
    }

    fn len(&self) -> usize {
        self.cx.len()
    }

    /// The same points with normals from the polyline's own direction (central differences).
    fn polyline_normals(&self) -> Frame {
        let n = self.len();
        let mut out = self.clone();
        out.nx.clear();
        out.ny.clear();
        for i in 0..n as isize {
            let (a, b) = (self.wrap(i - 1), self.wrap(i + 1));
            let (tx, ty) = (
                get(&self.cx, b) - get(&self.cx, a),
                get(&self.cy, b) - get(&self.cy, a),
            );
            let l = hypot(tx, ty).max(1e-12);
            // Right-hand normal of the direction (tx, ty), on screen (y down).
            out.nx.push(-ty / l);
            out.ny.push(tx / l);
        }
        out
    }

    fn wrap(&self, i: isize) -> usize {
        i.rem_euclid(self.len().max(1) as isize) as usize
    }

    /// Dot product of the normals at samples `i` and `j` (wrapped).
    fn dot(&self, i: isize, j: isize) -> f64 {
        let (i, j) = (self.wrap(i), self.wrap(j));
        get(&self.nx, i) * get(&self.nx, j) + get(&self.ny, i) * get(&self.ny, j)
    }

    /// The point at sample `i` (wrapped) offset by `e`.
    fn point(&self, e: &[f64], i: isize) -> (f64, f64) {
        let w = self.wrap(i);
        (
            get(&self.cx, w) + get(e, w) * get(&self.nx, w),
            get(&self.cy, w) + get(e, w) * get(&self.ny, w),
        )
    }

    /// At sample `i` of the line with offsets `e`: the second difference of its points along
    /// the normal (`(p_(i-1) - 2 p_i + p_(i+1)) . n_i`, linear in `e`), and the curvature of
    /// the circle through those three points.
    fn second_difference(&self, e: &[f64], i: usize) -> (f64, f64) {
        let i = i as isize;
        let (a, b, c) = (self.point(e, i - 1), self.point(e, i), self.point(e, i + 1));
        let w = self.wrap(i);
        let m =
            (a.0 - 2.0 * b.0 + c.0) * get(&self.nx, w) + (a.1 - 2.0 * b.1 + c.1) * get(&self.ny, w);
        (m, menger(a.0, a.1, b.0, b.1, c.0, c.1))
    }
}

/// Offsets `e` along the polyline normals of `poly`, measured back along the curve normals of
/// `frame` (the simulator's own measure) and kept inside `bounds`.
fn along_frame(frame: &Frame, poly: &Frame, e: &[f64], bounds: &[f64]) -> Vec<f64> {
    (0..frame.len())
        .map(|i| {
            let px = get(&poly.cx, i) + get(e, i) * get(&poly.nx, i);
            let py = get(&poly.cy, i) + get(e, i) * get(&poly.ny, i);
            let o = (px - get(&frame.cx, i)) * get(&frame.nx, i)
                + (py - get(&frame.cy, i)) * get(&frame.ny, i);
            o.clamp(-get(bounds, i), get(bounds, i))
        })
        .collect()
}

/// The quadratic `J(e) = sum_k |p_(k-1) - 2 p_k + p_(k+1)|^2` with `p_i = c_i + e_i n_i`:
/// `J = e^T H e + 2 g^T e + const`, `H` cyclic pentadiagonal.
#[derive(Clone)]
struct Quadratic {
    /// `H[i][i]`, `H[i][i+1]`, `H[i][i+2]` (indices wrapped).
    d: Vec<f64>,
    o1: Vec<f64>,
    o2: Vec<f64>,
    g: Vec<f64>,
}

/// A tiny ridge on the diagonal so `H` stays safely positive definite on long straights.
const RIDGE: f64 = 1e-9;

impl Quadratic {
    /// The objective with weight `weights_k` on second difference `k`: `(ds / seg_k)^4` on
    /// the line, so each term is its curvature squared times `ds^4` whatever the spacing of the
    /// line's points (they bunch on the inside of a bend, where the plain sum would understate
    /// the curvature and favour that side).
    fn of(frame: &Frame, weights: &[f64]) -> Quadratic {
        let n = frame.len();
        let c = |i: isize| {
            let i = frame.wrap(i);
            (get(&frame.cx, i), get(&frame.cy, i))
        };
        let mut out = Quadratic {
            d: vec![RIDGE; n],
            o1: vec![0.0; n],
            o2: vec![0.0; n],
            g: vec![0.0; n],
        };
        if n < 6 {
            return out;
        }
        let add = |v: &mut Vec<f64>, k: usize, x: f64| {
            if let Some(slot) = v.get_mut(k) {
                *slot += x;
            }
        };
        for k in 0..n as isize {
            let w = get(weights, frame.wrap(k));
            let (p, i, q) = (frame.wrap(k - 1), frame.wrap(k), frame.wrap(k + 1));
            let (a, b, z) = (c(k - 1), c(k), c(k + 1));
            let d0 = (a.0 - 2.0 * b.0 + z.0, a.1 - 2.0 * b.1 + z.1);
            let along = |j: usize| d0.0 * get(&frame.nx, j) + d0.1 * get(&frame.ny, j);
            add(&mut out.d, p, w);
            add(&mut out.d, i, 4.0 * w);
            add(&mut out.d, q, w);
            add(&mut out.o1, p, -2.0 * w * frame.dot(k - 1, k));
            add(&mut out.o1, i, -2.0 * w * frame.dot(k, k + 1));
            add(&mut out.o2, p, w * frame.dot(k - 1, k + 1));
            add(&mut out.g, p, w * along(p));
            add(&mut out.g, i, -2.0 * w * along(i));
            add(&mut out.g, q, w * along(q));
        }
        out
    }

    /// Adds `w (m_i - target)^2`, where `m_i = c0 + a . e` is the second
    /// difference at sample `i` along its normal: `a` has `n_(i-1) . n_i`, `-2`, and
    /// `n_(i+1) . n_i` at `i - 1`, `i`, `i + 1`, so `a a^T` stays inside the band.
    fn add_curvature_penalty(&mut self, frame: &Frame, i: usize, w: f64, target: f64) {
        let n = self.len();
        if n < 6 {
            return;
        }
        let ii = i as isize;
        let (p, q) = (frame.wrap(ii - 1), frame.wrap(ii + 1));
        let (alpha, beta) = (frame.dot(ii - 1, ii), frame.dot(ii + 1, ii));
        // The constant part: the centerline's own second difference along the normal.
        let (c0, _) = frame.second_difference(&[], i);
        let add = |v: &mut Vec<f64>, k: usize, x: f64| {
            if let Some(slot) = v.get_mut(k) {
                *slot += x;
            }
        };
        add(&mut self.d, p, w * alpha * alpha);
        add(&mut self.d, i, 4.0 * w);
        add(&mut self.d, q, w * beta * beta);
        add(&mut self.o1, p, -2.0 * w * alpha);
        add(&mut self.o1, i, -2.0 * w * beta);
        add(&mut self.o2, p, w * alpha * beta);
        let r = w * (c0 - target);
        add(&mut self.g, p, r * alpha);
        add(&mut self.g, i, -2.0 * r);
        add(&mut self.g, q, r * beta);
    }

    fn len(&self) -> usize {
        self.d.len()
    }

    /// `H[i][j]` for `|i - j| <= 2` around the loop, else 0.
    fn entry(&self, i: usize, j: usize) -> f64 {
        let n = self.len();
        if i == j {
            return get(&self.d, i);
        }
        let fwd = (j + n - i) % n;
        let back = (i + n - j) % n;
        match (fwd, back) {
            (1, _) => get(&self.o1, i),
            (_, 1) => get(&self.o1, j),
            (2, _) => get(&self.o2, i),
            (_, 2) => get(&self.o2, j),
            _ => 0.0,
        }
    }

    /// `(H e)_i`.
    fn times(&self, e: &[f64], i: usize) -> f64 {
        let n = self.len();
        (0..5)
            .map(|k| {
                let j = (i + n + k - 2) % n;
                self.entry(i, j) * get(e, j)
            })
            .sum()
    }
}

/// The exact minimizer of the quadratic within `|e_i| <= bounds_i`, by a primal-dual
/// active-set loop over direct solves, starting from the bounds held in `fixed` (0 free, +1 at
/// the upper bound, -1 at the lower). Returns the offsets and the bounds held at the end.
fn solve(q: &Quadratic, bounds: &[f64], mut fixed: Vec<i8>) -> (Vec<f64>, Vec<i8>) {
    let n = q.len();
    if n < 6 {
        return (vec![0.0; n], vec![0; n]);
    }
    fixed.resize(n, 0);
    let mut e = solve_fixed(q, bounds, &fixed);
    for _ in 0..ACTIVE_SET_PASSES {
        let next: Vec<i8> = (0..n)
            .map(|i| {
                let b = get(bounds, i);
                let ei = get(&e, i);
                // Gradient of J at e; a variable held at a bound stays there while the
                // objective still pushes it outward.
                let grad = q.times(&e, i) + get(&q.g, i);
                match fixed.get(i).copied().unwrap_or(0) {
                    1 if grad <= 0.0 => 1,
                    -1 if grad >= 0.0 => -1,
                    _ if ei > b => 1,
                    _ if ei < -b => -1,
                    _ => 0,
                }
            })
            .collect();
        if next == fixed {
            break;
        }
        fixed = next;
        e = solve_fixed(q, bounds, &fixed);
    }
    // Numerical safety: never outside the bounds.
    for (o, b) in e.iter_mut().zip(bounds) {
        *o = o.clamp(-b, *b);
    }
    (e, fixed)
}

/// The minimizer of `base` within the edge bounds with the curvature bound held where it
/// binds: `|m_i| <= limits_i` for the normal second difference `m_i`, as a penalty of weight
/// [`CURVATURE_WEIGHT`] times the objective's own at each held sample. The held samples are an
/// active set like the edge bounds: a sample is held (with the sign of its bend) where the
/// line would exceed its limit, and let go where the penalty pulls the line's curvature up
/// toward the limit instead of down. Starts from the bounds in `fixed` and the samples in
/// `side`; returns the offsets and both active sets.
fn solve_constrained(
    base: &Quadratic,
    poly: &Frame,
    weights: &[f64],
    bounds: &[f64],
    limits: &[f64],
    mut fixed: Vec<i8>,
    mut side: Vec<f64>,
) -> (Vec<f64>, Vec<i8>, Vec<f64>) {
    let n = base.len();
    side.resize(n, 0.0);
    let mut e = Vec::new();
    for _ in 0..CURVATURE_SET_PASSES {
        let mut q = base.clone();
        for i in 0..n {
            let sg = get(&side, i);
            if sg != 0.0 {
                let w = CURVATURE_WEIGHT * get(weights, i);
                q.add_curvature_penalty(poly, i, w, sg * get(limits, i));
            }
        }
        let (solved, held) = solve(&q, bounds, fixed);
        e = solved;
        fixed = held;
        let next: Vec<f64> = (0..n)
            .map(|i| {
                let (m, _) = poly.second_difference(&e, i);
                let (sg, limit) = (get(&side, i), get(limits, i));
                if sg != 0.0 {
                    if sg * m >= limit { sg } else { 0.0 }
                } else if m.abs() > limit {
                    m.signum()
                } else {
                    0.0
                }
            })
            .collect();
        if next == side {
            break;
        }
        side = next;
    }
    (e, fixed, side)
}

/// Passes of the curvature active set in one linearization, at most.
const CURVATURE_SET_PASSES: usize = 30;

/// Passes of the active-set loop, at most (it settles in a handful on real tracks).
const ACTIVE_SET_PASSES: usize = 100;

/// Solves `H e = -g` with the variables in `fixed` held at their bounds.
fn solve_fixed(q: &Quadratic, bounds: &[f64], fixed: &[i8]) -> Vec<f64> {
    let n = q.len();
    let held = |i: usize| -> Option<f64> {
        match fixed.get(i).copied().unwrap_or(0) {
            1 => Some(get(bounds, i)),
            -1 => Some(-get(bounds, i)),
            _ => None,
        }
    };
    // The system with held variables replaced by identity rows (and their columns moved to
    // the right-hand side), which keeps it symmetric and cyclic pentadiagonal.
    let m = |i: usize, j: usize| -> f64 {
        match (held(i), held(j)) {
            (Some(_), _) | (_, Some(_)) => {
                if i == j {
                    1.0
                } else {
                    0.0
                }
            }
            _ => q.entry(i, j),
        }
    };
    let rhs: Vec<f64> = (0..n)
        .map(|i| match held(i) {
            Some(v) => v,
            None => {
                let mut r = -get(&q.g, i);
                for k in 0..5 {
                    let j = (i + n + k - 2) % n;
                    if j != i
                        && let Some(v) = held(j)
                    {
                        r -= q.entry(i, j) * v;
                    }
                }
                r
            }
        })
        .collect();
    solve_cyclic(n, &m, &rhs)
}

/// Solves a symmetric positive definite cyclic pentadiagonal system `M x = r` given by its
/// entries `m(i, j)`: the leading `(n-2)` block is banded (factored as `L D L^T`), and the last
/// two unknowns, which the wrap-around couples to the first two, come from a 2x2 Schur
/// complement.
fn solve_cyclic(n: usize, m: &dyn Fn(usize, usize) -> f64, r: &[f64]) -> Vec<f64> {
    let k = n - 2;
    let (p, q) = (n - 2, n - 1);
    // Banded factorization of the leading block: D (diagonal), L1 and L2 (first and second
    // subdiagonals of the unit lower factor).
    let mut dd: Vec<f64> = Vec::with_capacity(k);
    let mut l1: Vec<f64> = Vec::with_capacity(k);
    let mut l2: Vec<f64> = Vec::with_capacity(k);
    let back =
        |v: &[f64], i: usize, by: usize| -> f64 { i.checked_sub(by).map_or(0.0, |j| get(v, j)) };
    for i in 0..k {
        let di = m(i, i)
            - back(&l1, i, 1) * back(&l1, i, 1) * back(&dd, i, 1)
            - back(&l2, i, 2) * back(&l2, i, 2) * back(&dd, i, 2);
        let di = if di.abs() > 1e-300 { di } else { 1e-300 };
        dd.push(di);
        l1.push(if i + 1 < k {
            (m(i + 1, i) - back(&l2, i, 1) * back(&l1, i, 1) * back(&dd, i, 1)) / di
        } else {
            0.0
        });
        l2.push(if i + 2 < k { m(i + 2, i) / di } else { 0.0 });
    }
    let band_solve = |rhs: &[f64]| -> Vec<f64> {
        let mut y: Vec<f64> = Vec::with_capacity(k);
        for i in 0..k {
            let v =
                get(rhs, i) - back(&l1, i, 1) * back(&y, i, 1) - back(&l2, i, 2) * back(&y, i, 2);
            y.push(v);
        }
        let mut x = vec![0.0; k];
        for i in (0..k).rev() {
            let v = get(&y, i) / get(&dd, i)
                - get(&l1, i) * get(&x, i + 1)
                - get(&l2, i) * get(&x, i + 2);
            if let Some(slot) = x.get_mut(i) {
                *slot = v;
            }
        }
        x
    };
    // Coupling columns of the last two unknowns into the leading block.
    let col = |c: usize| -> Vec<f64> { (0..k).map(|i| m(i, c)).collect() };
    let (bp, bq) = (col(p), col(q));
    let ry: Vec<f64> = (0..k).map(|i| get(r, i)).collect();
    let (ay, ap, aq) = (band_solve(&ry), band_solve(&bp), band_solve(&bq));
    let dotk = |a: &[f64], b: &[f64]| -> f64 { a.iter().zip(b).map(|(x, y)| x * y).sum() };
    // Schur complement S = C - B^T A^-1 B, right-hand side t = r_z - B^T A^-1 r_y.
    let s11 = m(p, p) - dotk(&bp, &ap);
    let s12 = m(p, q) - dotk(&bp, &aq);
    let s21 = m(q, p) - dotk(&bq, &ap);
    let s22 = m(q, q) - dotk(&bq, &aq);
    let t1 = get(r, p) - dotk(&bp, &ay);
    let t2 = get(r, q) - dotk(&bq, &ay);
    let det = s11 * s22 - s12 * s21;
    let (zp, zq) = if det.abs() > 1e-300 {
        ((t1 * s22 - s12 * t2) / det, (s11 * t2 - s21 * t1) / det)
    } else {
        (0.0, 0.0)
    };
    let mut x: Vec<f64> = (0..k)
        .map(|i| get(&ay, i) - get(&ap, i) * zp - get(&aq, i) * zq)
        .collect();
    x.push(zp);
    x.push(zq);
    x
}

/// Signed curvature of the circle through three points, positive turning right on screen
/// (x right, y down), matching the centerline's convention.
fn menger(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    let (ux, uy) = (bx - ax, by - ay);
    let (vx, vy) = (cx - bx, cy - by);
    let cross = ux * vy - uy * vx;
    let la = hypot(ux, uy);
    let lb = hypot(vx, vy);
    let lc = hypot(cx - ax, cy - ay);
    let denom = la * lb * lc;
    if denom > 0.0 {
        2.0 * cross / denom
    } else {
        0.0
    }
}
