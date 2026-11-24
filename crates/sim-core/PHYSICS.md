# Paddock physics model (sim 0.2.0)

This file is the specification of what `sim-core` computes. Every formula names the ruleset
field it reads (`components.*` unless written otherwise) and the code that implements it. If
the code and this file disagree, that is a bug in one of them.

Units are SI. Percent design fields are divided by 100 before use and written as fractions
below (`wd = weight_dist_front_pct / 100`).

## 1. Conventions and time

- World frame: x right, y down (screen coordinates). Heading `psi` is 0 along +x and grows
  clockwise on screen. Angles are wrapped to `(-pi, pi]`.
- Body frame: x forward, y to the car's right. A positive body `ay` points to the car's right.
  Yaw rate `r` is positive clockwise. The velocity of a body point `(px, py)` is
  `(vx_b - r*py, vy_b + r*px)`.
- Wheels are ordered FL, FR, RL, RR. Front wheels sit at `(+a, -T/2)` and `(+a, +T/2)`, rear
  wheels at `(-b, -T/2)` and `(-b, +T/2)`.
- Fixed timestep `DT = 1/240 s` (`vehicle::DT`, `STEP_HZ = 240`), 12 steps per 20 Hz replay
  frame. Step `k` starts at `t = k / 240` (computed by division, never by accumulation).
- Integration is semi-implicit Euler in the world frame, in this order:
  `v += a*dt; r += yaw_accel*dt; pos += v*dt; psi = wrap(psi + r*dt)`.
- The world is an infinite flat plane with uniform grip. The track only defines progress,
  timing, and the off-track flag; leaving it changes nothing physical in 0.2.0.
- Determinism: f64 throughout, every transcendental through the pure-Rust `libm` crate
  (`math.rs`), so native and WASM builds produce identical bits. No randomness is used by the
  physics. The seed only enters the hash.

## 2. Mass, geometry, inertia (`car.rs`, `CarSpec::build`)

```
m   = chassis.base_mass_kg
    + wheelbase_m   * chassis.mass_per_m_wheelbase_kg
    + track_width_m * chassis.mass_per_m_track_width_kg
    + engines[tier-1].mass_kg + drivetrains[dt].mass_kg + tire_widths[w].mass_kg
    + brakes[tier-1].mass_kg  + gear_count * gearbox.mass_per_gear_kg
L   = wheelbase_m, T = track_width_m, h = chassis.cg_height_m, R_w = chassis.wheel_radius_m
wd  = weight_dist_front_pct/100
a   = L*(1 - wd)        CG to front axle
b   = L*wd              CG to rear axle
I_z = chassis.yaw_inertia_factor * m * (L^2 + T^2) / 12
phi_f = roll_stiffness_front_pct/100      share of lateral load transfer on the front axle
delta_max = chassis.max_steer_rad         front wheel angle at steer input 1
```

The validator reports `m` as `mass_kg` and rejects `m < ruleset.min_mass_kg`.

## 3. Aero

```
q      = 0.5 * environment.air_density_kgm3 * V^2        V = |velocity of the CG|
CdA    = aero.body_cd_a
       + max(0, T - limits.track_width_m[0]) * aero.body_cd_a_per_m_track_width
       + tire_widths[w].cd_a
       + fw * aero.front_wing_cd_a_max + rw * aero.rear_wing_cd_a_max
ClA_f  = aero.body_cl_a * cop + fw * aero.front_wing_cl_a_max      cop = body_cop_front_pct/100
ClA_r  = aero.body_cl_a * (1 - cop) + rw * aero.rear_wing_cl_a_max
Drag   = q * CdA, acting at the CG against the velocity vector (no yaw moment)
Df     = q * ClA_f on the front axle,  Dr = q * ClA_r on the rear axle
```

`fw`, `rw` are the wing percents / 100. Derived numbers: `drag_area_m2 = CdA`,
`downforce_area_m2 = ClA_f + ClA_r`, `aero_balance_front_pct = 100 * ClA_f / (ClA_f + ClA_r)`
(50 when there is no downforce area).

## 4. Vertical loads

Using the body-frame CG acceleration `(ax, ay)` of the previous step (zero on the first step):

```
g     = environment.gravity_ms2
F_f   = m*g*wd/2     + Df/2 - m*ax*h/(2L)      each front wheel before lateral transfer
F_r   = m*g*(1-wd)/2 + Dr/2 + m*ax*h/(2L)      each rear wheel before lateral transfer
dF_f  = phi_f     * m*ay*h/T
dF_r  = (1-phi_f) * m*ay*h/T
Fz_FL = F_f + dF_f,  Fz_FR = F_f - dF_f,  Fz_RL = F_r + dF_r,  Fz_RR = F_r - dF_r
```

Each load is clamped to `>= 0`. Positive `ay` (cornering right) loads the left wheels.
`(ax, ay)` are the accelerations from all applied forces (tires plus drag) divided by `m`, in
the body frame.

## 5. Tires (`CarSpec::tire_*`, `CarState::step_by`)

Per wheel `i`, with wear `w_i` in `[0, 1]`:

```
mu0   = tire_compounds[c].mu_peak * tire_widths[w].mu_scale
k_ls  = tire_widths[w].load_sensitivity / 1000                        per newton
LF(Fz)= max(tire_model.load_factor_floor, 1 - k_ls * (Fz - tire_widths[w].nominal_load_n))
mu_i  = mu0 * LF(Fz_i) * (1 - tire_compounds[c].grip_loss_at_full_wear * w_i)
C_i   = mu_i * Fz_i                                                   friction capacity
```

Slip angle. The contact patch velocity in the body frame is rotated into the wheel frame
(front wheels are steered by `delta = steer * delta_max`, rear wheels by 0) giving
`(u, v)` = (along the wheel, to the wheel's right):

```
alpha_i = atan2(v, max(|u|, V_low))          V_low = 3 m/s  (vehicle::LOW_SPEED_MS)
```

`V_low` keeps the model finite at a standstill; above 3 m/s of rolling speed it has no effect.

Lateral curve (simplified Pacejka, `B` and `C` derived from the ruleset):

```
mu_s  = tire_model.sliding_mu_ratio                  in (0, 1)
C     = 2 - (2/pi) * asin(mu_s)                      so sin(C*pi/2) = mu_s
B     = tan(pi / (2C)) / tire_model.peak_slip_angle_rad
f(al) = sin(C * atan(B * al))                        f = 1 at the peak slip angle
```

Longitudinal demand, wheel frame, forward positive:

```
D_i  = drive share of the wheel (section 6)
Bk_i = brake share of the wheel (section 7)
X_i  = D_i - Bk_i * clamp(u / 0.5, -1, 1)            brakes fade in below 0.5 m/s (BRAKE_FADE_MS)
```

Combined force (friction circle with longitudinal priority):

- If `C_i = 0` (wheel unloaded): `Fx = Fy = 0`.
- If `|X_i| <= C_i` (gripping): `Fx = X_i`, `Fy = -C_i * f(alpha_i) * sqrt(1 - (X_i/C_i)^2)`.
- Otherwise the tire is saturated and slides at the sliding friction `S_i = mu_s * C_i`, its
  force along the slip direction:
  `Fx = sign(X_i) * S_i * cos(alpha_i)`, `Fy = -S_i * sin(alpha_i)`.
  It is a **lockup** if the brake term dominates (`Bk_i*|clamp(u/0.5)| > D_i`), otherwise
  **wheelspin**. A sliding wheel keeps almost no lateral grip, which is how lockup and
  wheelspin cost steering and stability.

A wheel is **sliding** if it is locked, spinning, or `|alpha_i| > peak_slip_angle_rad` (with
`C_i > 0`). A sliding wheel leaves a tire mark (replay flag bits 8-11).

Wear. Sliding power per wheel:

```
gripping:  P = |Fy * v| + |Fx| * tire_model.peak_slip_ratio * |X_i/C_i| * |u|
saturated: P = S_i * sqrt(u^2 + v^2)
w_i += tire_compounds[c].wear_rate * 1e-6 * P * dt,  clamped to [0, 1]
```

(`wear_rate` is wear per megajoule.) Replay `wear_permille` is the mean of the four wears.

Body-frame force of a wheel: `(Fx, Fy)` rotated by the wheel's steer angle. Yaw moment:
`sum(px*Fy_b - py*Fx_b)`.

## 6. Powertrain

```
G_g   = gear_ratios[g] * final_drive
rpm_g(V) = |vx_b| / R_w * G_g * 60/(2 pi)                 road speed, no wheel slip
T(rpm)= engines[tier-1].torque_curve, linear between points, flat beyond the ends
F_g(V)= 0                                                 if rpm_g(V) > redline_rpm (rev limiter)
      = T(max(rpm_g, idle_rpm)) * G_g * eta / R_w          otherwise
eta   = drivetrains[dt].efficiency
F_drive = throttle * F_gear(V), or 0 while a shift is in progress
```

Drive split: the front axle gets `drivetrains[dt].front_torque_pct/100` of `F_drive`, the rear
the rest, each axle split equally between its two wheels. Each wheel is limited by its own
grip (section 5), so drive beyond grip is wheelspin and lost.

Shift policy (one policy for every car, `CarSpec::gear_for_speed`):

- Upshift speeds `U_g` for `g = 1..n-1`: the lowest speed at which gear `g+1` gives at least
  as much full-throttle force as gear `g` (and gear `g` gives some), found by a 0.01 m/s scan
  and 50 bisection steps; or gear `g`'s redline speed if that comes first. Forced
  non-decreasing.
- `gear_for_speed(V)` = 1 + the number of `U_g <= |vx_b|`. On each step with no shift in
  progress: if `gear_for_speed > gear` shift up to it; if it is lower, shift down to it only
  once `|vx_b| < 0.97 * U_(gear-1)` (3% hysteresis, `DOWNSHIFT_MARGIN`).
- Every gear change sets a timer of `gearbox.shift_time_s`; while it runs (including the step
  that starts it) drive force is 0. At 240 Hz a 0.12 s shift costs 29 steps.
- The policy ignores throttle and brake, so the box is in the right gear when the driver
  gets back on the throttle. A car created with an initial speed starts in
  `gear_for_speed(V0)` with no shift in progress.

`peak_power_kw` is the exact maximum of `T(rpm) * rpm * 2pi/60` over `[idle_rpm, redline_rpm]`.

## 7. Brakes

```
F_B  = brake * brakes[tier-1].max_force_n
front wheels: F_B * bias/2 each, rear wheels: F_B * (1 - bias)/2 each   bias = bias_front_pct/100
```

Each wheel's brake force acts against its rolling direction and is limited by that wheel's
grip; beyond grip it locks (section 5).

## 8. Closed-form predictions

These follow exactly from sections 2 to 7. Tests in `tests/physics.rs` check the simulator
against them.

### 8.1 Drag-limited top speed

On a straight from a standstill at full throttle the car reaches the first speed `V_top` with

```
F_gear(V)(V) = 0.5 * rho * CdA * V^2       gear(V) = gear_for_speed(V)
```

For the formula-a-v1 torque curves this gear is also the gear with the largest `F_g(V)`, so
`V_top` is the first root of `max_g F_g(V) = 0.5 rho CdA V^2`. If the top gear reaches the
redline before that, `V_top` is the redline speed in top gear (rev-limited). There is no
rolling resistance. `theoretical_top_speed_kph` in `validate_design` is `3.6 * V_top`.

### 8.2 Straight-line braking

With throttle 0 and brake input `beta`, steer 0, the deceleration `A(V) > 0` at speed `V`
solves the fixed point (loads from section 4 with `ax = -A`, `ay = 0`):

```
Fz_f(A) = m*g*wd/2     + Df(V)/2 + m*A*h/(2L)     each front wheel
Fz_r(A) = m*g*(1-wd)/2 + Dr(V)/2 - m*A*h/(2L)     each rear wheel
Bf = beta*F_Bmax*bias/2,  Br = beta*F_Bmax*(1-bias)/2
force(Bk, Fz) = Bk                       if Bk <= mu(Fz)*Fz
              = mu_s * mu(Fz) * Fz       otherwise (locked)
m*A = 2*force(Bf, Fz_f) + 2*force(Br, Fz_r) + 0.5*rho*CdA*V^2
```

and the stopping distance is `d = integral from 0 to V0 of V / A(V) dV`. When no wheel locks
this is closed form:

```
d = m / (2k) * ln(1 + k*V0^2 / (beta*F_Bmax)),    k = 0.5 * rho * CdA
```

The simulator uses the previous step's acceleration for load transfer, so it follows this
fixed point with a one-step lag; the brake fade below 0.5 m/s adds under 2 cm.

### 8.3 Steady-state cornering

At constant speed `V` on a circle with lateral acceleration `A` (right turn, `ax = 0`), the
axle loads are section 4 with `ay = A`. Moment balance about the CG requires the front axle to
carry `m*A*b/L` and the rear `m*A*a/L` of the lateral force. The grip-and-load limit is the
largest `A` with

```
m*A*b/L <= Cap_f(A) = mu(Fz_FL)*Fz_FL + mu(Fz_FR)*Fz_FR
m*A*a/L <= Cap_r(A) = mu(Fz_RL)*Fz_RL + mu(Fz_RR)*Fz_RR
```

(found by bisection; `Cap` falls as `A` grows because of load sensitivity). The axle that
reaches its limit first decides understeer (front) or oversteer (rear). This bound ignores
two effects the simulator includes: the front force is tilted by the steer angle (factor
`cos(delta)`, about 1-2%), and the driven axle spends part of its friction circle on the
longitudinal force that holds speed against drag and tire scrub. A refined prediction
includes both:

```
delta  = L*A/V^2 + alpha_peak         steer angle at the limit (kinematic plus front slip)
F_need = 0.5*rho*CdA*V^2 + (m*A*b/L) * tan(delta)     drive force needed to hold speed
each driven wheel spends X = F_need * share / 2 of its capacity, leaving sqrt(C^2 - X^2)
front axle limit uses Cap_f * cos(delta)
```

Measured steady-state lateral acceleration matches the refined prediction within a few
percent (see the tests for the numbers).

## 9. Tracks (`track/`)

- The centerline is a closed centripetal (alpha = 1/2) Catmull-Rom spline through
  `control_points` in order, Barry-Goldman tangents, one cubic per pair of points. Arc length
  per segment by 3-point Gauss-Legendre over at least 64 sub-steps (at most 0.5 m each).
- `n = max(8, round(spline_length / 2))` samples, `ds_m = spline_length / n`,
  `length_m = ds_m * n`. Sample `i` is at arc length `i * ds_m`; sample 0 is the first control
  point (the start/finish line).
- Heading `atan2(y', x')`, curvature `(x'y'' - y'x'') / |p'|^3`, positive turning right.
- Edges: `center -/+ (width/2) * (-sin h, cos h)` for left/right.
- `sector_starts_m = [0, round3(L/3), round3(2L/3)]`.
- Corners: curvature smoothed by a 5-sample moving average; runs with `|kappa| >= 1/200` in
  one direction, merged across gaps up to 12 m, kept if they turn at least 12 degrees. Apex is
  the sample of largest raw `|kappa|`; `angle_deg` is the integral of raw `|kappa|`. Sorted by
  apex, ids 1-based.
- Published positions are rounded to 1 mm, curvature to 1e-6, start heading to 1e-6. The
  simulator uses the unrounded samples.
- Rejected with `invalid_request`: fewer than 4 points, width outside 8..20, non-finite
  coordinates, a bad id or empty name. Rejected with `invalid_track`: consecutive control
  points under 1 m apart, a centerline radius under half the track width (the inside edge
  would fold), or any two non-adjacent edge segments crossing (the track overlaps itself).
- Projection (`TrackModel::project`, `project_near`): nearest point on the sampled centerline
  polyline, `s = (i + t) * ds_m`, signed offset positive to the right. `project_near`
  searches 6 samples (about 12 m) either side of a hint and falls back to the global search when the
  nearest point is at the edge of that window or more than two track widths away.

## 10. Scripted runs and replays (`scripted.rs`, `replay.rs`)

- The car starts at the full-precision start sample, facing along the track, at
  `initial_speed_ms`, lap 0, progress 0.
- Each step uses the script input active at the step's start time: the last input with
  `t_s <= t` (a later entry wins a tie), zeros before the first.
- The run takes `floor(duration*240 + 1e-6)` whole steps, then one shorter step for any
  remainder above 1e-9 s, so `final_state.t_s` is the duration.
- Progress: after each step the CG is projected (`project_near` from the last `s`); the change
  in `s`, wrapped to `(-L/2, L/2]`, is added to an unwrapped progress `p`. `lap = floor(p/L)`,
  `s = p - lap*L`. Driving backwards over the line gives lap -1.
- Sector boundary `k = 1, 2, ...` sits at progress `floor(k/3)*L + sector_starts[k mod 3]`.
  The first time progress passes a boundary, the crossing time is interpolated linearly in
  progress within the step, and a `sector` event (lap in progress, sector, sector time) is
  emitted; every third boundary is the line, which also emits `lap` (lap time) and, when the
  lap is the best so far, `fastest_lap`. A `start` event at t = 0 opens the list.
- `off_track` event when the CG goes from within to beyond half the track width of the
  centerline (flag bit 2 while beyond). `spin` event when the angle between heading and
  velocity exceeds 90 degrees above 3 m/s; it re-arms below 30 degrees or 1 m/s.
- Frames every 12 steps (20 Hz), frame 0 at t = 0: `x_cm, y_cm` = round(100 x),
  `heading_mrad` = round(1000 psi) wrapped to (-3142, 3142], `speed_cms`, `steer_mrad` (front
  wheel angle of the input active at the frame time), `throttle_pct`, `brake_pct` (that
  input), `gear` (1-based), `lap`, `s_cm` = floor(100 s) clamped below the length,
  `wear_permille`, `flags`. Flags 0, 1, 2, 5 and 8-11 are ORed over every step since the
  previous frame and cleared at each frame.
- `distance_m` sums the straight-line movement of the CG per step; `max_speed_ms` is the
  largest speed at the end of any step (or the initial speed).
- `replay_hash`: SHA-256 of `paddock-replay-1\n`, `0.2.0\n`, the request serialized with
  fields `design, ruleset, track, seed, duration_s, initial_speed_ms, inputs` (serde output,
  `record_replay` removed), `\n`, every frame integer as little-endian i32, then the events
  array as serde JSON.

## 11. Numerical stability

The stiffest dynamics are the tire lateral and yaw damping at low speed, with eigenvalues of
roughly `sum(C_alpha) / (m * V_eff)` and `sum(C_alpha * x^2) / (I_z * V_eff)`, where
`C_alpha = B*C*mu*Fz` per tire and `V_eff >= V_low = 3 m/s`. For every valid formula-a-v1
design these stay well below `2/DT = 480 1/s`, so semi-implicit Euler is stable at any speed,
including a standstill. The brake fade gives a longitudinal stiffness of `F_Bmax / (0.5 m/s)`,
also far below the limit. The property test in `tests/physics.rs` drives 10,000 random valid
designs with random inputs and checks every state stays finite and bounded.

## 12. Native stepping API (`sim_core`, see rustdoc for details)

```rust
use sim_core::{CarSpec, CarState, Controls, DT};

let spec = CarSpec::new(&design, &ruleset)?;          // validates; invalid_design / invalid_ruleset
let mut car = CarState::new(&spec, x, y, heading, speed_ms);   // straight ahead, policy gear
let out = car.step(&spec, Controls { throttle, brake, steer }); // advances DT = 1/240 s
```

- `CarSpec` exposes every derived number as a public field (`mass_kg`, `yaw_inertia_kgm2`,
  `cg_to_front_m`, `drag_area_m2`, `lift_area_front_m2`, `upshift_speeds_ms`, ...) and helpers
  that implement the formulas above: `full_throttle_force_n(gear, v)`, `gear_for_speed(v)`,
  `drag_n(v)`, `downforce_n(v)`, `tire_mu_at(load, wear)`, `tire_lateral_curve(alpha)`,
  `top_speed_ms()`, `peak_power_w()`.
- `CarState` holds `x, y, heading, vx, vy, yaw_rate, gear` (0-based), `shift_timer_s`, `wear`,
  the previous step's body acceleration `ax_body, ay_body`, and `sliding_energy_j`. Helpers:
  `speed_ms()`, `body_velocity()`, `mean_wear()`.
- `StepOutput` (one per step): `ax_body_ms2, ay_body_ms2, yaw_accel_rads2` (applied during the
  step), `speed_ms` (after it), `gear` (1-based), `rpm`, `shifting`, `steer_rad`,
  `drive_force_n`, `brake_force_n`, `drag_n`, `downforce_front_n, downforce_rear_n`,
  `lockup, wheelspin, sliding`, and `wheels[4]` (FL, FR, RL, RR) with `load_n, mu, capacity_n,
  fx_n, fy_n` (wheel frame), `slip_angle_rad, locked, spinning, sliding, sliding_power_w, wear`.
  `tire_force_body_n()` sums the tire forces in the body frame.
- `Controls` are clamped to their ranges; NaN counts as 0.
- `TrackModel::new(&track)` gives `geometry()`, `length_m()`, `point_at(s)`, `project(x, y)`,
  and `project_near(x, y, s_hint)`.

## 13. Validator (`validate.rs`)

- Any JSON value is accepted as the design. Problems are errors with a JSON pointer `field`
  and a code from `validation-result.schema.json`, in document order: unknown keys of an
  object first, then its fields in schema order.
- Ranges come from `ruleset.limits` (inclusive); `engine_tier`, `size_tier`, and cosmetic
  `number` must be JSON integers (`3`, not `3.0`). `gear_ratios` must have a count inside
  `limits.gear_count`, each ratio inside `limits.gear_ratio`, strictly descending
  (`gear_order` at the first gear that is not lower than the one before).
- Cost lines (`engine_tier, drivetrain, tire_compound, tire_width, brake_tier, front_wing,
  rear_wing`) from `ruleset.costs`, each rounded to 1e-6; the total is rounded to 1e-6.
  `over_budget` when total > cap + 1e-9. `under_min_mass` when mass < min - 1e-9. Both have an
  empty `field`. `wrong_ruleset` when `/ruleset` names another id.
- `mass_kg` (rounded to 1 g) appears when every mass input parsed. `derived` appears when
  there are no structural errors (budget, mass, and ruleset-id errors still allow it): peak
  power and power-to-weight to 0.01, areas to 1e-4, balance to 0.01 percent, top speed to
  0.01 km/h.
- A ruleset that parses but fails its sanity checks (unordered limits, tier numbering, idle
  above redline, unsorted torque curve, non-physical constants, any number above 1e6) makes
  every export that takes it return `invalid_ruleset`.
