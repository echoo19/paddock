# Project: GT3 physics model (sim 0.6.0)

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
  `v = (v + F_contact/m * dt) / (1 + k*V*dt/m); r += yaw_accel*dt; pos += v*dt;
  psi = wrap(psi + r*dt)`, with `F_contact` the sum of tire and off-track surface forces,
  `k = 0.5*rho*CdA` and `V` the speed at the start of the step. Drag enters as that scale
  factor, so it can only shrink the speed, never reverse it, and the steady state is exactly
  `F = k*V^2`.
- The world is a flat plane. Inside the track edges the surface has full grip; outside them a
  tire has reduced grip and rolling drag (section 5). `CarState::step` puts every wheel on the
  track surface; `CarState::step_on` takes the surface per wheel, and scripted runs set it from
  the track (section 10).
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
       + fw * aero.splitter_cd_a_max + rw * aero.rear_wing_cd_a_max
ClA_f  = aero.body_cl_a * cop + fw * aero.splitter_cl_a_max      cop = body_cop_front_pct/100
ClA_r  = aero.body_cl_a * (1 - cop) + rw * aero.rear_wing_cl_a_max
Drag   = q * CdA, acting at the CG against the velocity vector (no yaw moment)
Df     = q * ClA_f on the front axle,  Dr = q * ClA_r on the rear axle
```

`fw`, `rw` are the wing percents / 100. Derived numbers: `drag_area_m2 = CdA`,
`downforce_area_m2 = ClA_f + ClA_r`, `aero_balance_front_pct = 100 * ClA_f / (ClA_f + ClA_r)`
(50 when there is no downforce area).

## 4. Vertical loads (`vehicle::wheel_loads`)

Load transfer comes from the contact-patch forces only (tires plus off-track surface drag),
summed in the body frame and passed through a first-order lag, the suspension:

```
Fx_c, Fy_c = sum of contact-patch forces this step, body frame
lag  = dt / (chassis.load_transfer_time_s + dt)
Fx_t += lag * (Fx_c - Fx_t);  Fy_t += lag * (Fy_c - Fy_t)     (CarState.transfer_fx_n, _fy_n)
```

Each step's loads use the filtered `(Fx_t, Fy_t)` from the steps before it (zero at the
start). Drag acts at the CG height in this model, so it moves no load. With
`g = environment.gravity_ms2`:

```
front0 = m*g*wd     + Df          rear0 = m*g*(1-wd) + Dr
shift  = clamp(Fx_t * h / L, -rear0, front0)          longitudinal transfer (accelerating: rearward)
front  = front0 - shift,          rear  = rear0 + shift
lat    = Fy_t * h / T
dF_f   = clamp(phi_f * lat,     -front/2, front/2)
dF_r   = clamp((1-phi_f) * lat, -rear/2,  rear/2)
res    = lat - dF_f - dF_r                      roll moment an axle could not carry
dF_r'  = clamp(dF_r + res, -rear/2, rear/2);   dF_f' = clamp(dF_f + res - (dF_r' - dF_r), -front/2, front/2)
Fz_FL = front/2 + dF_f,  Fz_FR = front/2 - dF_f,  Fz_RL = rear/2 + dF_r,  Fz_RR = rear/2 - dF_r
```

(using the primed values). Load is conserved: the four loads always sum to `m*g + Df + Dr`
and none is negative. A lifted wheel carries 0 and the other wheel on that axle carries
exactly the axle's load, never more. The roll moment `Fy_t * h` is conserved too: what the
lifted axle cannot carry goes to the other axle, up to its own lift limit, so it is lost only
when both axles have lifted an inside wheel.
Positive lateral force (cornering right) loads the left wheels. In a steady state the lag has
no effect: `Fx_t` is the tire force holding speed and `Fy_t = m*ay`.

## 5. Tires (`CarSpec::tire_*`, `CarState::step_by`)

Per wheel `i`, with wear `w_i` in `[0, 1]`:

```
mu0   = tire_compounds[c].mu_peak * tire_widths[w].mu_scale
k_ls  = tire_widths[w].load_sensitivity / 1000                        per newton
LF(Fz)= max(tire_model.load_factor_floor, 1 - k_ls * (Fz - tire_widths[w].nominal_load_n))
mu_i  = mu0 * LF(Fz_i) * (1 - tire_compounds[c].grip_loss_at_full_wear * w_i)
S_i   = 1 on the track surface, environment.off_track_grip_scale off it
C_i   = mu_i * S_i * Fz_i                                             friction capacity
```

A wheel is off the track surface when its offset across the track exceeds half the track
width (section 10). Off the track a loaded wheel also feels rolling drag against its
contact-patch velocity `(cvx, cvy)` (body frame, speed `V_p`): viscous, scaled by its load
relative to a quarter of the car's weight, and at most `off_track_drag_max_g` times the
wheel's share of the car's weight (its load without the downforce part):

```
c_i = environment.off_track_drag_n_per_ms * Fz_i / (m*g/4)                       N per m/s
c_i = min(c_i, environment.off_track_drag_max_g * Fz_i * W/(W + D) / V_p)        W = m*g, D = downforce
k   = 1 / max(1, dt * sum_i c_i * (1/m + (px_i^2 + py_i^2)/I_z))
F_surface_i = -k * c_i * (cvx, cvy)                                               0 for an unloaded wheel
```

The forces are added to the contact-patch forces and the yaw moment after the wheel loop
(they are not limited by the friction circle). The common scale `k` keeps the combined
damping rate of all four wheels, on both the chassis's momentum and its yaw momentum, at or
below `1/dt`, so surface drag can only slow the motion it acts on and never reverses or
adds to it in a step, whatever the coefficients. The ruleset bounds the coefficient to at
most 1000 and the cap to at most 10.

gt3-v1 uses `off_track_grip_scale = 0.6` and `off_track_drag_n_per_ms = 30`: the
run-off is grass, a mild physical penalty. A car that runs wide loses time and rejoins; it
does not get stuck. The cap `off_track_drag_max_g = 7` is only a safety bound: at 30 N per
m/s it binds only above `V_p = 7 * m * g * W / (4 * 30 * (W + D))`, which even with downforce
tripling a wheel's load is about 116 m/s for a car at the 610 kg minimum mass (134 m/s for the
702.5 kg reference car), so it never binds in normal driving. Cutting is deterred by the
track-limits penalty (section 10), not by the surface.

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
D_i  = drive share of the wheel (section 6), >= 0
Bk_i = brake share of the wheel (section 7), >= 0
r_i  = clamp(|u| / 0.5, 0, 1)                         rolling weight (BRAKE_FADE_MS = 0.5 m/s)
Fb_i = (1 - r_i) * (-min(D_i, Bk_i)) + r_i * (-Bk_i * sign(u))       brake force
X_i  = D_i + Fb_i                                     total demand
```

A rolling brake (`|u| >= 0.5 m/s`) always opposes the wheel's motion at its full force. At
rest it cancels drive up to its capacity, so full brake holds a car at full throttle whenever
`Bk_i >= D_i` on each driven wheel. Across the band the two blend, which damps the remaining
motion.

Combined force (friction circle with longitudinal priority), with utilization
`U_i = |X_i| / C_i`, onset band `w = tire_model.slide_onset_band` and sliding friction
`mu_s * C_i`:

- If `C_i = 0` (wheel unloaded): `Fx = Fy = 0`, `U_i = 0`.
- If `U_i <= 1` (gripping): `Fx = X_i`, `Fy = -C_i * f(alpha_i) * sqrt(1 - U_i^2)`.
- If `U_i > 1` (saturated): slide fraction `s = min(1, (U_i - 1) / w)` and
  `Fx = sign(X_i) * C_i * ((1 - s) + s * mu_s * cos(alpha_i))`,
  `Fy = -s * mu_s * C_i * sin(alpha_i)`.
  The force moves continuously from peak force along the wheel (`s = 0`) to sliding friction
  along the slip direction (`s = 1`), so lock and release have no jump. It is a **lockup** if
  the brake is the cause (`Fb_i != 0` and `X_i` has the sign of `Fb_i`), otherwise
  **wheelspin**. A sliding wheel keeps almost no lateral grip, which is how lockup and
  wheelspin cost steering and stability.

A wheel is **sliding** if it is locked, spinning, or `|alpha_i| > peak_slip_angle_rad` (with
`C_i > 0`). A sliding wheel leaves a tire mark (replay flag bits 8-11).

Wear. Sliding power per wheel:

```
gripping:  P = |Fy * v| + |Fx| * tire_model.peak_slip_ratio * U_i * |u|
locked:    P = (1 - s) * |Fx| * peak_slip_ratio * |u| + s * |F| * sqrt(u^2 + v^2)
spinning:  P = |Fx| * peak_slip_ratio * |u| + max(0, |X_i| - |Fx|) * |u| + |Fy * v|
w_i += tire_compounds[c].wear_rate * 1e-6 * P * dt,  clamped to [0, 1]
```

(`wear_rate` is wear per megajoule.) `X_i = D_i + Fb_i` is the wheel's net longitudinal
demand (drive plus brake, section 5). Both saturated branches equal the gripping branch at
the onset (`U_i = 1`, `s = 0`, `|Fx| = |X_i| = C_i`, `Fy = 0`), so wear power is continuous
there with or without the brake applied. A spinning wheel adds the net demand power that
does not move the car, `(|X_i| - |Fx|) * |u|`, to the slip loss of the force it delivers. Replay `wear_permille` is the mean of the four wears. `WheelOutput.wear` is the wear
after the step, while `capacity_n` and `mu` were computed from the wear before it.

Body-frame force of a wheel: `(Fx, Fy)` rotated by the wheel's steer angle. Yaw moment:
`sum(px*Fy_b - py*Fx_b)`.

## 6. Powertrain

```
G_g   = gear_ratios[g] * final_drive
rpm_g(V) = |vx_b| / R_w * G_g * 60/(2 pi)                 road speed, no wheel slip
T(rpm)= engines[tier-1].torque_curve, linear between points, flat beyond the ends
F_g(V)= T(max(rpm_g, idle_rpm)) * G_g * eta / R_w, or 0 above redline_rpm
eta   = drivetrains[dt].efficiency
V_red,g = redline_rpm * 2pi/60 * R_w / G_g                 the gear's redline speed
F_drive = min(throttle * F_gear(V), m * max(0, V_red,gear - |vx_b|) / dt),
          or 0 while a shift is in progress
```

Rev limiter: the drive impulse of one step is at most what would take the car's mass from
its road speed to the gear's redline speed, so no step overshoots the redline whatever the
wheel size, gearing or brake. A car held on the limiter settles just under the redline
speed with a steady, small drive force instead of switching drive (and wheelspin) on and off.

Drive split: the front axle gets `drivetrains[dt].front_torque_pct/100` of `F_drive`, the rear
the rest, each axle split equally between its two wheels. Each wheel is limited by its own
grip (section 5), so drive beyond grip is wheelspin and lost.

Shift policy (one policy for every car, `CarSpec::gear_for_speed`):

- Upshift speeds `U_g` for `g = 1..n-1`: the lowest speed at which gear `g+1` gives at least
  as much full-throttle force as gear `g` (and gear `g` gives some), or
  `0.999 * V_red,g` (`REDLINE_SHIFT_MARGIN`) if that comes first. Forced non-decreasing.
  Both forces are piecewise linear in `V` between the speeds where either gear is at a
  torque-curve point, idle or redline, so the crossover is found exactly by checking those
  knots in order and interpolating linearly within the first bracket where the difference
  changes sign: at most `2 * (64 + 2)` knots per gear, a bounded amount of work for any
  accepted ruleset. The 0.1% margin hands over just before the limiter, which holds the car
  a hair under `V_red,g`.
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

Each wheel's brake force acts against its rolling direction, holds against drive at rest
(section 5, `Fb_i`), and is limited by that wheel's grip; beyond grip it locks (section 5).

## 8. Closed-form predictions

These follow exactly from sections 2 to 7. Tests in `tests/physics.rs` check the simulator
against them.

### 8.1 Drag-limited top speed

On a straight from a standstill at full throttle the car reaches the first speed `V_top` with

```
F_gear(V)(V) = 0.5 * rho * CdA * V^2       gear(V) = gear_for_speed(V)
```

For the gt3-v1 torque curves this gear is also the gear with the largest `F_g(V)`, so
`V_top` is the first root of `max_g F_g(V) = 0.5 rho CdA V^2`. The rev limiter is a hard cut
(section 6): a gear's force is 0 above its redline speed `V_red,g`, and the shift policy
leaves a gear at `0.999 * V_red,g` when its redline comes before the next gear's crossover.
So if the top gear reaches its redline before drag balances it, `V_top = V_red,top`
(rev-limited; on track the impulse bound holds the car a hair below it). There is no rolling
resistance. `CarSpec::top_speed_ms` finds `V_top` by scanning the policy-gear drive force
minus drag in 0.05 m/s steps to the first speed where it is not positive, then 60 bisection
steps; `theoretical_top_speed_kph` in `validate_design` is `3.6 * V_top`.

### 8.2 Straight-line braking

With throttle 0 and brake input `beta`, steer 0, the steady deceleration `A(V) > 0` at speed
`V` solves (loads from section 4 with the tire force `-(m*A - D(V))`, where `D = k*V^2` is
drag, which moves no load):

```
shift   = (m*A - D(V)) * h / (2L)
Fz_f(A) = m*g*wd/2     + Df(V)/2 + shift      each front wheel
Fz_r(A) = m*g*(1-wd)/2 + Dr(V)/2 - shift      each rear wheel
Bf = beta*F_Bmax*bias/2,  Br = beta*F_Bmax*(1-bias)/2
force(Bk, Fz) = Bk                                      if Bk <= C = mu(Fz)*Fz
              = C * ((1 - s) + s*mu_s),  s = min(1, (Bk/C - 1)/w)   otherwise (locking)
m*A = 2*force(Bf, Fz_f) + 2*force(Br, Fz_r) + D(V)
```

(`w = tire_model.slide_onset_band`.) The residual `2*force(...) + D - m*A` falls as `A` grows
for gt3-v1 cars, so bisection finds the unique root. The stopping distance is
`d = integral from 0 to V0 of V / A(V) dV`. When no wheel locks this is closed form:

```
d = m / (2k) * ln(1 + k*V0^2 / (beta*F_Bmax)),    k = 0.5 * rho * CdA
```

The simulator reaches this steady state through the load-transfer lag (section 4), which
costs a few centimeters at the start of the stop. Below 0.5 m/s the brake fades in linearly
(section 5), which adds about `m * 0.5^2 / (beta * F_Bmax)` of distance: about 1.4 cm for the
reference car at full brake, but 1.4 m at `beta = 0.01`.

### 8.3 Steady-state cornering

At constant speed `V` on a circle with lateral acceleration `A` (right turn), the axle loads
are section 4 with lateral force `m*A` and, in the refined prediction below, net body-frame
longitudinal contact force equal to the drag (in a steady state the contact forces along the
body balance the drag; the plain bound takes it as 0). Moment balance about the CG requires
the front axle to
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
F_need = 0.5*rho*CdA*V^2 + (m*A*b/L) * tan(delta)     gross drive demand (drag plus front scrub)
loads (section 4) use net contact force D(V) = 0.5*rho*CdA*V^2 for the pitch transfer
each driven wheel spends X = F_need * share / 2 of its capacity, leaving sqrt(C^2 - X^2)
front axle limit uses Cap_f * cos(delta)
```

Measured steady-state lateral acceleration matches the refined prediction within a few
percent (see the tests for the numbers). The refined prediction still leaves out two effects
the simulator includes: the sideways component of the drive force on steered front-drive
wheels (it points into the turn), and the drag component from the body's slip angle. On
front-drive cases the simulator therefore beats the refined prediction by a few percent.

## 9. Tracks (`track/`)

- The centerline is a closed centripetal (alpha = 1/2) Catmull-Rom spline through
  `control_points` in order, Barry-Goldman tangents, one cubic per pair of points. Arc length
  per segment by 3-point Gauss-Legendre over at least 64 equal parameter sub-steps (one per
  0.5 m of chord).
- JSON numbers are read as IEEE doubles before any check: `7.0000000000000001` is the number
  7, and is accepted wherever a whole number is.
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
  coordinates, a bad id or empty name.
- Rejected with `invalid_track`, checked in this order and before any large allocation: more
  than 500 control points; a coordinate beyond 20,000 m in magnitude; a polygon through the
  points longer than 20 km (the spline is at least that long); consecutive control points
  under 1 m apart; a spline longer than 20 km; a centerline radius under half the track width
  plus 1 m anywhere on the cubics, since the inside edge would fold; and any two non-adjacent edge
  segments (left or right) that cross or come within 5 cm of each other, which catches
  overlapping, touching, and retraced circuits.
- The radius check is a proven bound, not a sampling. On each cubic, branch and bound over
  the parameter: on an interval the curvature numerator `N(t) = p'(t) x p''(t)` is a quadratic,
  bounded exactly by its ends and vertex, and the speed is at least
  `|p'(mid)| - max|p''| * width / 2` (`p''` is linear, so its maximum is at an end). Their
  ratio bounds `|curvature|` on the whole interval. Intervals whose bound is within a relative
  1e-6 of the largest curvature found are settled; the rest are split. The result is an upper
  bound on the curvature (`TrackModel::min_radius_m` is a lower bound on the radius), so no
  tighter spot can hide between samples. Both ends of every cubic are included.
- Projection (`TrackModel::project`, `project_near`): nearest point on the sampled centerline
  polyline, `s = (i + t) * ds_m`, signed offset positive to the right. `project_near`
  searches 6 samples (about 12 m) either side of a hint and falls back to the global search when the
  nearest point is at the edge of that window or more than two track widths away.

## 10. Scripted runs and replays (`scripted.rs`, `replay.rs`)

- The car starts at the full-precision start sample, facing along the track, at
  `initial_speed_ms` (0 to 150 m/s), lap 0, progress 0. Note that the start sample's heading
  is the spline tangent there, which follows the neighbouring control points; a car driven
  straight from the line only follows a straight if the points either side of the start are
  collinear with it.
- Each step uses the script input active at the step's start time: the last input with
  `t_s <= t` (a later entry wins a tie), zeros before the first.
- Before each step the surface under each wheel is found: the CG is projected
  (`project_near`), and a wheel is on the track surface when its offset across the track
  (the CG's signed offset plus the wheel's displacement along the track normal at the CG's
  projection) is at most half the track width. The step uses `step_on` with that pattern.
- If any car state value becomes non-finite the run returns an `internal` error.
- The run takes `floor(duration*240 + 1e-6)` whole steps, then one shorter step for any
  remainder above 1e-9 s, so `final_state.t_s` is the duration.

**Timing gates** (`track/gates.rs`, built with the track). A gate is a finite line segment
across the track, perpendicular to the centerline at its distance `s`:

- Positions: `n = max(3, round(L / 10))` gates at `k * L / n`; the gate nearest each of the two
  sector starts is moved onto it, so gate 0 is the start line and two gates are the sector
  lines. About every 10 m.
- Extent from the centerline: on the inside of a bend (right of the direction of travel when
  the curvature is positive) `width/2 + min(2, (R - width/2) / 2)`, where `R` is the local
  radius, so gates never reach a hairpin's center; on the outside `width/2 + 10` (the
  run-off). A straight has run-off on both sides: `width/2 + 10` each. One test decides
  straightness for both the radius and the sides: `|curvature| <= 2e-3` (`STRAIGHT_KAPPA`,
  radius 500 m or more), so a rotated or moved copy of a track gets the same gates.
- Clipped against other parts of the track: a centerline sample is another part when its
  distance along the track from the gate exceeds `1.5 * (straight-line distance) + 4 m`.
  Each side stops half way between its own track edge and that part's surface (its centerline
  plus `width/2 + 0.25`), but never inside its own track width.
- Clipped against each other: where two gates cross, each is shortened on that side to stop
  5 cm short, never inside the track width. Repeated until no two gates cross.

**Crossing.** After each step the CG's swept segment (its position before and after the
step) is tested against the car's one *next gate*. With `a` the signed distance along the
gate's track direction from its line (points within 1e-9 m of the line are on it), it counts
only if the car goes from the entry side (`a < 0`, or on the line having last been on the
entry side) to strictly the exit side (`a > 0`), and the point where it meets the line lies
on the gate's finite segment, ends included. Touching the line and backing away does not
count; a pass through an end does. The crossing time is interpolated along the swept segment
inside the step. The next gate then advances, and the rest of the same step is tested
against it from the crossing point on, so several gates can be passed in one step. Crossing
any other gate, or the next gate backwards, does nothing. The car starts on gate 0 with gate 1 next. A car that goes around
its next gate (cuts inside beyond the gate's end or runs wider than the run-off) makes no
timing progress until it comes back and crosses that gate forwards; there is no other
credit and no time penalty.

**Track limits** are the real-racing criterion: a car is beyond them when all four wheels are
beyond the track edge, measured as its center being more than half the car's own track width
(`chassis.track_width_m / 2`) beyond the edge, that is more than
`width/2 + track_width_m/2` from the centerline. It is judged at every gate crossing (at the
crossing point) and after every step (the CG's distance from its centerline projection), so
a cut that leaves and rejoins between two gates is caught too. Being beyond the limits flags
the lap in progress: it still completes, counts toward laps completed, and gets its `lap`
event, but it cannot be the best lap (telemetry `best_lap_s`, `fastest_lap` events) and the
trace and corners never come from it.

An **excursion** starts the first time the car is beyond the limits and ends at the next
gate the car passes within them (center no more than half its track width beyond the edge).
Each excursion costs `components.environment.track_limits_penalty_s` (5 s in gt3-v1),
charged to the lap it started in: a `penalty` replay event at the time the excursion ended,
with that lap and `time_s` the penalty. An excursion still open when the run ends (across the
finish line, or at retirement) is charged then. Each excursion gives one `track_limits`
incident where it started. Gates still reach 2 m past the inside edge and 10 m into the
outside run-off for crossing: between "all four wheels off" and a gate's end a car is
credited but penalized; beyond a gate's end it has gone around the gate and earns no
progress until it comes back. Time trials and races apply the rule
(`CarRecorder::with_track_limits`); `run_scripted` is not scored and applies none (no flagged
laps, no penalties).

`tests/run_off.rs` drives four stretches where lines across the run-off are shorter than any
on the pavement (the review's chicane, an S, a bulge and a kink) with the reference car and
the most powerful, the least draggy and an AWD car, from three entry speeds (20 and 35 m/s and
the fastest the pavement plan allows, up to 50 m/s, after a 100 m straight run-up). Every
line is planned within the same limits: lateral grip, and braking within both the tires' grip
and what the test's controller can apply with the car's brakes. Lines within
limits: the pavement line (all four wheels on), one with the center on the edge (two wheels on
the grass), and one using the whole allowance. Cutting lines: elastic bands allowed 0.5 m past
the allowance or out to the gates' ends, the pavement line pulled half and three quarters of
the way to the straight, and the straight flat out. Every cutting line either goes around a
gate (and earns nothing for the stretch) or, with its penalty, takes at least as long as the
best line within limits; the smallest margin is 1.58 s (sim 0.6.0: the straight line through
the review chicane in the tier 5 car on narrow hard tires, entering at 40.8 m/s).

**Laps and sectors.** Crossing a sector gate ends a sector, and crossing gate 0 ends sector 3
and the lap: each emits a `sector` event (lap in progress, sector, sector time) and gate 0 a
`lap` event (lap time) and, when the lap is the best so far, `fastest_lap`. Times are the
interpolated crossing times, so a clean lap is timed exactly when the CG crosses the line. A
lap completes only when every gate of the lap has been passed in order. A `start` event at
t = 0 opens the list.

**Timing progress** `P` (replay `lap`/`s_cm`, ordering, the no-progress rule):
`laps * L + s(last gate passed) + beyond`, capped at `(laps + 1) * L - 0.005 m` (`LAP_EDGE_M`)
so the lap number only changes when gate 0 is actually crossed, and `P` never decreases
(after each step `P = max(P, candidate)`). With `span = s(next gate) - s(last gate)` and
`ahead = (s - s(last gate)) mod L` for the CG's centerline projection `s`: `beyond = ahead`
when `ahead <= span`; `span` when the projection is past the next gate by less than half of
the rest of the lap (credit stops at the uncrossed gate); otherwise 0 (the projection is
behind the last gate). `beyond` follows the projection, not the way the car faces or moves:
while a car turns round, reverses, or slides, any forward movement of its projection up to
the next gate counts (QA measured 1.85 m while a car drove backwards), but `P` never passes a gate the
car has not crossed and never goes back. Replay `lap` and every
incident's lap come from the laps actually completed.

**Next gate for the driver** (`CarRecorder::next_gate`, `gate_side`): the gate's index,
distance, and ends, and whether the car's centerline projection is more than 0.5 m before it
(`Behind`), within 0.5 m (`At`), or more than 0.5 m beyond it without having crossed it
(`Past`: the car went around it).

- `off_track` event when the CG goes from within to beyond half the track width of the
  centerline (flag bit 2 while beyond). `spin` event when the angle between heading and
  velocity exceeds 90 degrees above 3 m/s; it re-arms below 30 degrees or 1 m/s.
- Frames every 12 steps (20 Hz), frame 0 at t = 0: `x_cm, y_cm` = round(100 x),
  `heading_mrad` = round(1000 psi) wrapped to (-3142, 3142], `speed_cms`, `steer_mrad` (front
  wheel angle of the input active at the frame time), `throttle_pct`, `brake_pct` (that
  input), `gear` (1-based), `lap = floor(P/L)` and `s_cm` = floor(100 (P - lap*L)) clamped
  below the length (from timing progress, so `lap * length + s_cm` never decreases),
  `wear_permille`, `flags`. Flags 0, 1, 2, 5 and 8-11 are ORed over every step since the
  previous frame and cleared at each frame.
- `distance_m` sums the straight-line movement of the CG per step; `max_speed_ms` is the
  largest speed at the end of any step (or the initial speed).
- `replay_hash`: SHA-256 of `gt3-replay-1\n`, `0.6.0\n`, the request serialized with
  fields `design, ruleset, track, seed, duration_s, initial_speed_ms, inputs` (serde output,
  `record_replay` removed), `\n`, every frame integer as little-endian i32, then the events
  array as serde JSON.

## 11. Numerical stability

The stiffest dynamics are the tire lateral and yaw damping at low speed, with eigenvalues of
roughly `sum(C_alpha) / (m * V_eff)` and `sum(C_alpha * x^2) / (I_z * V_eff)`, where
`C_alpha = B*C*mu*Fz` per tire and `V_eff >= V_low = 3 m/s`. For every valid gt3-v1
design these stay well below `2/DT = 480 1/s`, so semi-implicit Euler is stable at any speed,
including a standstill. The brake fade gives a longitudinal stiffness of `F_Bmax / (0.5 m/s)`,
also far below the limit. Load transfer follows the contact-patch forces through a lag of
`load_transfer_time_s`, and lock or spin sets in continuously over the onset band. Under the
shipped ruleset (0.05 s lag, 0.1 band) the tested constant-brake regime settles to a steady
deceleration instead of a step-to-step limit cycle (`tests/review*.rs`, brake 0.5 to 1.0 on
a short-wheelbase, tail-light car); the ruleset checks require at least 0.02 s and 0.05 so an
accepted ruleset cannot remove the damping. The rev limiter's impulse bound (section 6) keeps
a car on the limiter from overshooting the redline and switching wheelspin on and off, with
any wheel size, gearing and brake. Drag enters as a velocity scale factor and cannot add
energy at any speed. The four wheels' off-track drag is scaled together so its combined
damping rate on the chassis and on the yaw is at most `1/dt` (section 5): it can only slow
the motion, never reverse it or add energy, for any coefficient and lift. The property test in
`tests/property.rs` drives 10,000 random valid designs with random inputs and random
off-track wheel patterns, and checks on every step that the state stays finite and bounded,
that no tire force exceeds its capacity, and that the four loads sum to weight plus
downforce.

## 12. Native stepping API (`sim_core`, see rustdoc for details)

```rust
use sim_core::{CarSpec, CarState, Controls, DT};

let spec = CarSpec::new(&design, &ruleset)?;          // validates; invalid_design / invalid_ruleset
let mut car = CarState::new(&spec, x, y, heading, speed_ms);   // straight ahead, policy gear
let out = car.step(&spec, Controls { throttle, brake, steer }); // advances DT = 1/240 s
let out = car.step_on(&spec, controls, [true, true, false, false]); // per-wheel track surface
```

- `CarSpec` exposes every derived number as a public field (`mass_kg`, `yaw_inertia_kgm2`,
  `cg_to_front_m`, `drag_area_m2`, `lift_area_front_m2`, `upshift_speeds_ms`,
  `off_track_grip_scale`, ...) and helpers that implement the formulas above:
  `full_throttle_force_n(gear, v)`, `gear_for_speed(v)`, `drag_n(v)`, `downforce_n(v)`,
  `tire_mu_at(load, wear)`, `tire_lateral_curve(alpha)`, `top_speed_ms()`, `peak_power_w()`.
- `CarState` holds `x, y, heading, vx, vy, yaw_rate, gear` (0-based), `shift_timer_s`, `wear`,
  the previous step's body acceleration `ax_body, ay_body` (informational), the filtered
  contact-patch forces `transfer_fx_n, transfer_fy_n` that set load transfer, and
  `sliding_energy_j`. Helpers: `speed_ms()`, `body_velocity()`, `mean_wear()`, `is_finite()`,
  `wheel_world_positions(spec)`.
- `StepOutput` (one per step): `ax_body_ms2, ay_body_ms2` (contact forces plus drag at the
  start-of-step speed, over mass, before integration; the velocity update applies drag as a
  scale factor, so the actual velocity change differs by O(dt)), `yaw_accel_rads2`, `speed_ms` (after it), `gear` (1-based), `rpm`, `shifting`, `steer_rad`,
  `drive_force_n`, `brake_force_n`, `drag_n`, `downforce_front_n, downforce_rear_n`,
  `lockup, wheelspin, sliding`, and `wheels[4]` (FL, FR, RL, RR). `tire_force_body_n()` sums
  the tire forces in the body frame.
- `WheelOutput`, for driving at the limit: `load_n`, `mu`, `capacity_n` (grip available, from
  the wear before the step), `fx_demand_n` (longitudinal force drive and brake asked for) and
  `fy_demand_n` (lateral force the slip angle asks for), `utilization = |fx_demand_n| /
  capacity_n` (above 1 the wheel is locking or spinning), `slide_fraction` (0 gripping to 1
  fully sliding), the delivered `fx_n, fy_n` (wheel frame), `slip_angle_rad`, `locked`,
  `spinning`, `sliding`, `on_track`, `sliding_power_w`, and `wear` (after the step).
  Threshold braking keeps every wheel's `utilization` at or just below 1; traction control
  does the same for the driven wheels.
- `Controls` are clamped to their ranges; NaN counts as 0.
- `TrackModel::new(&track)` gives `geometry()`, `length_m()`, `point_at(s)`, `project(x, y)`,
  `project_near(x, y, s_hint)`, `gates()`, and `min_radius_m()`. `replay::CarRecorder`
  applies the timing rule of section 10 and gives `progress_m()`, `laps_completed()`,
  `next_gate(track)`, `next_gate_index()`, `gate_side(track, car)`, `track_view`, and
  `wheels_on_track(track, spec, car)`.

## 13. Validator (`validate.rs`)

- Any JSON value is accepted as the design. Problems are errors with a JSON pointer `field`
  and a code from `validation-result.schema.json`, in document order: unknown keys of an
  object first, then its fields in schema order.
- Ranges come from `ruleset.limits` (inclusive); `engine_tier`, `size_tier`, and cosmetic
  `number` must be whole numbers (`3` and `3.0` are the same integer, as in JSON Schema;
  `2.5` is `wrong_type`). Every integer field of a run request (design tiers, seeds, laps,
  ruleset and track integers) accepts the same spellings. `gear_ratios` must have a count inside
  `limits.gear_count`, each ratio inside `limits.gear_ratio`, strictly descending
  (`gear_order` at the first gear that is not lower than the one before).
- Cost lines (`engine_tier, drivetrain, tire_compound, tire_width, brake_tier, splitter,
  rear_wing`) from `ruleset.costs`. `over_budget` when the unrounded sum exceeds the cap by
  more than 1e-9 (an absolute allowance for floating-point noise: a design 1e-9 or less over
  the cap is accepted); lines and total are rounded to 1e-6 only for reporting. Design
  numbers are IEEE doubles as parsed from JSON, so `40.0000000000000001` is 40. `under_min_mass` when the unrounded mass is below the minimum by more than 1e-9. Both have an
  empty `field`. `wrong_ruleset` when `/ruleset` names another id.
- `mass_kg` (rounded to 1 g) appears when every mass input parsed. `derived` appears when
  there are no structural errors (budget, mass, and ruleset-id errors still allow it): peak
  power and power-to-weight to 0.01, areas to 1e-4, balance to 0.01 percent, top speed to
  0.01 km/h.
- A ruleset that parses but fails its sanity checks (unordered limits, tier numbering, idle
  above redline, unsorted torque curve, non-physical constants, any number above 1e6) makes
  every export that takes it return `invalid_ruleset`. Ranges that keep preparing a car and
  running it bounded work: a torque curve has 2 to 64 points (`MAX_TORQUE_POINTS`, also
  `maxItems` in the schema); `limits.gear_ratio` within (0.1, 10] and `limits.final_drive`
  within (0.5, 20] at both ends; `chassis.wheel_radius_m` in (0.1, 1]; body lift and drag areas
  (including the drag per metre of track width) and every wing lift and drag area at most
  10 m^2; tire drag area at most 5 m^2;
  `environment.off_track_drag_max_g` in (0, 10]; `environment.track_limits_penalty_s` in
  [0, 60].

## 14. Time trials and telemetry (`time_trial.rs`)

The run (`run_time_trial` with the standard driver, or `time_trial::run_with_controller` with
any controller):

- The car's racing line is built once (`RacingLine::for_car`) and serves both the standard
  driver (`Driver::with_line`) and the theoretical lap.
- The car starts at rest at the start sample (section 10), lap 0. Before every step the CG is
  projected (`CarRecorder::track_view`), the driver gets a `DriverInput` (the car, the
  previous `StepOutput`, the projection, heading error, curvature, per-wheel surface, timing
  progress, the next gate with its ends and side, the time at the start of the step, and no
  nearby cars), and the car steps with
  `step_on` and the per-wheel surface. Timing follows section 10.
- **Start offset** (`start_offset` in the request, `TimeTrialArgs` on the Rust side; only for
  measuring noise floors). Absent, or `back_m` and `lateral_m` both 0 (either sign), is the
  normal start above and changes no output byte, replay hash included. Otherwise
  `0 <= back_m <= 5` and `-1 <= lateral_m <= 1` (anything else, or a non-finite value, is
  `invalid_request`), and the car starts at rest at the centerline point `L - back_m`
  (interpolated, `TrackModel::point_at`; the start sample itself when `back_m` is 0) moved
  `lateral_m` along the track normal there (`(-sin h, cos h)`, positive right), facing along
  the centerline. With `back_m > 0` the car is behind the line exactly like a grid car (section
  15.1: `CarRecorder::on_grid`): timing progress starts at `-back_m`, the replay shows lap -1
  until the first crossing of the start line, that crossing completes no lap, and lap 1 and
  sector 1 are still timed from the start signal (t = 0), so lap 1 includes the extra
  distance. With `back_m = 0` the car is on the line beside its center
  (`CarRecorder::on_start_line_at`) and timing is the normal start's. Nothing else changes: the
  driver, the racing line, and the theoretical lap are the same. Measured with the reference
  car on the three public tracks at the corners of the range (`examples/start_offset.rs`), the
  launch is within one step (1/240 s) of the normal start's to 1 m/s and within 13 ms to
  10 m/s, all three laps are clean, laps 2 and 3 move by at most 1 ms, and lap 1 grows by
  0.10 to 0.13 s at `back_m = 5` (sim 0.6.0).
- **Finish:** when the last requested lap is completed (interpolated crossing time). A
  `finish` event records the total time (time on track plus penalties); the car coasts on to the next 20 Hz frame, which
  carries the finished flag, and the run ends. During the coast the replay's progress and
  sticky flags keep following the car (so the last frame shows where it really is); the
  result, events and telemetry stay fixed at the crossing.
- **DNF:** from 20 s on, timing progress after each step is compared with the progress
  exactly 4800 steps (20 s, `NO_PROGRESS_WINDOW_S`) earlier; if it grew by less than 1 m the
  car retires. The run also stops at 300 s per lap requested (`SECONDS_PER_LAP_LIMIT`). Either way a `retire`
  event marks the time, the car stops, and the next frame carries the retired flag.
- The replay hash covers the request with `car_id` and `name` resolved (`name` defaults to
  `design.cosmetic.name`, then `"Car"`), in struct order, without `record_replay`, and with
  `start_offset` last only when it moves the car (so an absent or zero offset hashes as before
  the field existed).

How each telemetry number is measured:

- `laps[]`: from the lap events. `time_s` and `sectors_s` are the interpolated crossing
  intervals; `top_speed_kph`/`min_speed_kph` are the extremes of the car's speed at the end
  of every step in the lap (lap 1 starts at 0); `tire_wear_end` is the wear after the step
  that completed the lap.
- `total_time_s`: the time of the last completed lap's crossing (0 if none) plus `penalty_s`.
  This is the number scores use.
- `penalty_s`: the sum of every `penalty` event of the run (section 10), including an
  excursion charged at the finish or at retirement; absent when 0. Each lap's `penalty_s` is
  the sum of the penalties charged to that lap; absent when 0. A lap's `time_s` is time on
  track only.
- `best_lap_s`: the fastest completed lap that is not flagged for track limits (section 10),
  ranked by unrounded time (ties after rounding go to the truly faster lap), then rounded.
  The trace and corners come from that same lap. Every completed lap passed all its gates in
  order, so a lap that went around a gate never completes; the car makes no timing progress
  until it comes back to the gate it missed, and otherwise retires by the no-progress rule.
  Absent when no unflagged lap completed (flagged laps still count in `laps[]`,
  `laps_completed` and `total_time_s`).
- `theoretical_lap_s`: the driver's own grip-limited lap,
  `driver::theoretical_lap_with_line(spec, track, line)` on the same racing line the driver
  drives (built once per run with `RacingLine::for_car`); absent only if it returns an error.
- `top_speed_kph`: the highest end-of-step speed before the finish.
- `peak`: accelerations from `StepOutput.ax_body_ms2`/`ay_body_ms2` (all forces over mass)
  passed through a first-order filter with a 0.1 s time constant (`ACCEL_FILTER_S`), then
  `lateral_g = max |ay| / g`, `braking_g = max(-ax) / g`, `accel_g = max(ax) / g`.
- `tire_wear`: wear at the end of the run.
- Distance samples: every time timing progress passes a multiple of the track's `ds_m`, the
  runner stores the interpolated time and the step's speed, throttle, brake, gear, and the
  filtered lateral and longitudinal g. Sample `k` sits at progress `k * ds_m`. Sample 0 is the
  car at rest on the line, except after a start behind the line (start offset), where it is
  the step in which progress first reaches 0.
- `trace`: the samples of the best lap `b` (`k` from `(b-1) n` to `b n - 1`, `n` the sample
  count), so every array has the track's sample count; values rounded for size.
- `corners`: traversals are tracked per attempt from the CG's centerline projection `s`,
  step by step. An attempt starts when `s` passes the corner's `start_m` forwards (time
  interpolated, speed at the end of that step), records the lap in progress when it passes
  `apex_m`, and completes when it passes `end_m` (time interpolated). Leaving back through
  `start_m` abandons the attempt, so an entry is never joined to a later exit. For each
  corner, the first completed traversal whose apex fell in the best lap is listed:
  `entry_speed_kph` and `exit_speed_kph` are the speeds at its start and end,
  `min_speed_kph` the lowest end-of-step speed in between, `time_s` end minus start.
- `incidents`, each with the time, the lap in progress (`floor(progress / L) + 1`, which is
  always laps completed + 1, section 10), and `s_m` the timing progress within the lap:
  - `lockup` and `wheelspin`: one per episode of the step flag, where gaps under 0.5 s
    (`INCIDENT_MERGE_S`) join one episode; the detail lists every wheel involved.
  - `off_track`: one per episode of the CG beyond the track edge (same 0.5 s merging); the
    detail gives the most wheels off at once. A missed gate adds an `off_track` incident (once
    per gate per lap) when the car's projection gets more than 0.5 m beyond its next gate without
    crossing it; the detail names the gate and says timing waits for the car to come back.
  - `track_limits`: one per excursion (section 10), where it started.
  - `spin`: one per spin event (section 10).
  - `stall`: speed below 1 m/s for 3 s; one per stall, timed at its start.
  Incidents are sorted by time.
- Rounding (output only): times 1 ms, speeds 0.01 km/h (trace 0.1), g 0.001, wear 1e-4,
  `s_m` 1 cm.

## 15. Races (`race/`)

`run_race` (the standard driver in every car) and `race::run_race_with` (any driver per car,
for tests and driver development) run 2 to 12 cars. Everything not described here (the car,
the tires, timing gates, track limits, the DNF rules, incidents) is exactly as in a time trial.

**Car order.** Cars are indexed in grid order, the request's `cars` order, pole first. Every
loop over cars runs in that order and every loop over pairs visits `(i, j)` with `i < j` in
that order. Nothing iterates a hash map.

**Numbers.** The race numbers come from the ruleset's `components.racing` block
(`RacingComponent`). The block is optional: a ruleset without it (gt3-v1 today) uses
`RacingComponent::DEFAULT`, which is exactly:

| Field | Default | Meaning |
| --- | --- | --- |
| `front_overhang_m` | 0.9 | body ahead of the front axle |
| `rear_overhang_m` | 0.6 | body behind the rear axle |
| `contact_restitution` | 0.2 | coefficient of restitution of car-to-car contact |
| `contact_friction` | 0.3 | Coulomb friction between two bodies |
| `slipstream_drag_reduction` | 0.3 | drag removed at full wake strength |
| `slipstream_downforce_loss` | 0.1 | downforce lost at full wake strength |
| `slipstream_range_m` | 40 | gap behind a car's tail where its wake has faded to nothing |
| `slipstream_half_width` | 0.6 | wake half-width at the tail, in leader body widths |
| `start_reaction_min_s` | 0.2 | shortest start reaction |
| `start_reaction_spread_s` | 0.25 | spread of the start reaction above the minimum |

### 15.1 The grid (`race/grid.rs`)

- Pitch between grid positions: `limits.wheelbase_m[1] + front_overhang_m + rear_overhang_m +
  2` m (the longest body the ruleset allows plus 2 m, 6.7 m in gt3-v1).
- Position `k` (0 is pole) has its front line `1 + k * pitch` m behind the start line along the
  centerline; the car's nose is on it, so its CG is `body_front_m` further back, at distance
  `d_k` behind the line. Consecutive positions never overlap lengthwise.
- Two columns 3 m apart, centered on the pole car's racing line at each slot's distance
  (`RaceDriver::line_offset_m`), so no car launches far off the line it will drive. Even
  positions (pole, 3rd, ...) are in the column on the pole side, odd ones in the other. The pole
  side is the side of the centerline the racing line is on at the start line (right when it is
  within 5 cm of the centerline). When a column would bring the widest body in the race within
  0.5 m of a track edge, both columns shift toward the middle (and close up if the track is too
  narrow for 3 m).
- Each car sits at the centerline point `L - d_k` plus its column offset along the track normal,
  facing along the centerline, at rest, fresh tires. The race is `invalid_track` if the last
  car would reach back half a lap.
- Before its first crossing a grid car's timing progress is `-d` (lap -1 in the replay), its
  next gate is the first gate ahead of it, and track limits apply (to lap 1). It passes the
  gates ahead of it in order, including a sector line when the grid reaches back past one, but
  they time nothing: no sector event, and the sector clock is not reset. The first crossing
  of the start line completes no lap and emits no sector or lap event: lap 1 and sector 1 are
  timed from the start signal (t = 0).

### 15.2 Bodies and contact (`race/contact.rs`)

**Footprint** (`CarSpec`, also what the replay viewer should draw): a rectangle aligned with
the car's heading, from `body_front_m = cg_to_front_m + front_overhang_m` ahead of the CG to
`body_rear_m = cg_to_rear_m + rear_overhang_m` behind it, `body_width_m = track_width_m +
tire_width_m` wide (to the outer edges of the tires), centered laterally on the CG. With
`cg_to_front_m = wheelbase (1 - wd)` and `cg_to_rear_m = wheelbase wd`, the length is
`wheelbase + front_overhang_m + rear_overhang_m`. Mass and yaw inertia are the car's (section 2).

**Contact** applies between running cars only: a finished or retired car is removed from contact
(and from other drivers' view and from slipstream), and a car that takes the flag leaves contact
at the moment of its crossing, inside the step. With `contact: false` nothing below happens at
all (ghost cars); slipstream still applies. Contact never depends on the order of the cars.

1. Motion. After every car has stepped, each running car is a body moving through the step from
   its start-of-step pose at its path velocity: the step's average velocity `(end - start) /
   dt` and yaw rate `wrap(heading_end - heading_start) / dt`, so with no contact it reaches the
   integrator's end pose. Positions and headings change only by this motion and velocities only
   by impulses: there is no positional correction, so linear and angular momentum about any
   fixed point are conserved, and timing follows the car's physical path.
2. Broad phase: a pair is a candidate when its bounding circles (radius `hypot(max(body_front_m,
   body_rear_m), body_width_m / 2)`), swept by the relative motion over the rest of the step
   plus 5 cm, meet. A car whose velocity changes is checked against every other car again.
3. Time of impact, by conservative advancement per candidate pair: from the exact signed
   distance between the two rectangles (separating-axis overlap when they overlap; otherwise
   the closest vertex-edge pair; its contact points are the closest points' midpoints of every
   vertex-edge pair within 2 mm of the closest distance, merged within 1 cm, so two faces side
   by side touch at both ends of the shared stretch), the gap cannot close faster than the relative velocity along
   the normal plus each body's yaw rate times its reach, so the time advances by gap over that
   bound until the gap is within 0.2 mm. No contact can pass between two samples. Contacts are
   processed in time order (a car's flag-taking crossing at the same instant comes first).
4. At a contact every candidate pair within 1 mm (`CONTACT_SKIN_M`) is solved together, each
   of its contact points a contact, with the normal from step 3 and `r` from each CG to the
   point. A pair approaches when any of its points closes faster than 0.1 mm/s. Impulses, each applied
   equally and oppositely at the point: (a) inelastic normal impulses `>= 0` by relaxed
   projected Jacobi passes (each contact's own update `max(0, acc - v_n / k_n)` weighted by one
   over the most contacts either of its cars has, so every pass is a convex combination of
   single-contact updates and never adds energy) until no contact closes faster than 1e-7 m/s;
   `k_n = 1/m_a + 1/m_b + (r_a x n)^2 / I_a + (r_b x n)^2 / I_b`; (b) restitution: `e =
   contact_restitution` times each normal impulse, all at once (with exact complementarity
   this changes the energy by `(1 + e)(e - 1) q / 2 <= 0`; a check halves it if rounding ever
   says otherwise); (c) Coulomb friction along each tangent by the same relaxed passes, each
   bounded by `contact_friction` times its normal impulse and never more than stops the
   sliding; (d) the inelastic normal passes again if friction left a contact closing. For a
   single contact this is exactly `j = -(1 + e) v_n / k_n` and `j_t = min(|v_t| / k_t,
   friction j)`. Pairs touching but not approaching get nothing and are watched for a fresh
   approach (until they come a further 1 mm closer, but never more than 0.5 mm into overlap
   unless already there). Heading is never set
   directly; a change of yaw rate turns the car over the rest of the step.
5. Each car's state at the end of the step: its pose at the end of its path, and the
   integrator's velocity and yaw rate plus every change from contact.
6. Residual: at the end of the step no pair may overlap by more than 5 mm
   (`RESIDUAL_OVERLAP_M`); this is checked. Beyond it (which the solver should never produce)
   overlapping cars are moved apart along the separating-axis normal, shared inverse to mass,
   with every overlap the moves create included, until none is left; each pair moved is
   reported as a contact, and the move is timed at the end of the step. Limits: 64 events per
   step and 64 advancement iterations per pair.

**Episodes.** A pair's contact episode starts at its first overlapping step and continues while
the pair touches again within 0.5 s (`INCIDENT_MERGE_S`). Each episode gives one `contact`
replay event (at the first contact, at its time inside the step: `car` the striking car, `other_car` the other, `x`, `y` the
contact point in meters, `intensity` = relative velocity change from the normal impulses / 10
m/s, clamped to 0-1, raised to the largest step of the episode) and one `contact` incident
(`car_id` the striking car, `other_car_id` the other, lap and `s_m` of the striking car, detail
such as `front of car2 into the rear of car5, closing at 3.3 m/s`). The striking car is the one
whose contact point moved faster toward the other along the normal; "front", "rear", and "side"
are the 30% of the body length at each end and the middle. Both cars' frames get the contact
flag for every step in contact. Every contact refreshes each car's last contact. An `off_track`,
`spin`, or `track_limits` incident that starts within 3 s after a car's last contact (never
before it) says so in its detail, naming the other car, so a result shows who pushed whom off;
the note is fixed when the incident starts. Penalties still apply to a car pushed beyond track limits.

### 15.3 Slipstream (`race/slipstream.rs`)

The wake strength `w` of a running leader on a running follower, from start-of-step states, in
the leader's frame (`behind` along its heading, `y` across it):

- along the track: the leader's centerline distance ahead of the follower's, wrapped to half a
  lap, must be in `(0, range + body_rear_m(leader) + body_front_m(follower) + 10 m]`, so a car
  on another part of the circuit that lies in the cone in world space gives no tow;
- gap `g = behind - body_rear_m(leader) - body_front_m(follower)` (tail to nose);
- longitudinal factor `(1 - g / range)^2 * min(1, g / 1 m)` for `0 < g <= range`, and 0 beyond
  `range` or once the bodies overlap lengthwise (`g <= 0`): the tow fades out over the last
  meter, so it ends at the overlap without a jump;
- lateral factor `max(0, 1 - (y / h)^2)`, `h = slipstream_half_width * body_width_m(leader) *
  (1 + g / range)`;
- alignment `max(0, cos(heading difference))`;
- speed `clamp(v_leader / max(v_follower, 1), 0, 1)`, so a slow or stopped car gives no tow.

`w` is the product, clamped to 0-1, and a follower takes the largest `w` of all leaders (wakes
do not add). The step then runs in disturbed air (`CarState::step_in_air`): drag (the force and
the integrator's drag factor) times `1 - slipstream_drag_reduction w`, downforce on both axles
times `1 - slipstream_downforce_loss w`. Both are implemented. The leader is never helped. A
follower gains on a straight, but the wake vanishes before it pulls alongside; speed it carries
out of the wake can still take it past. In corners the follower pays with lost downforce. The frame's slipstream flag is set when `w > 0.05`. In clean air the scale is
exactly 1 and the step is bit for bit the time-trial step.

### 15.4 The seed

`Rng::new(seed)` draws, in grid order, one start reaction per car, `start_reaction_min_s +
start_reaction_spread_s * u` with `u` uniform in `[0, 1)`, then one driver seed per car (the
top 32 bits of the next draw) passed to `make`/`Driver::with_line`. Until its reaction time a
car is held with full brake and no throttle (its driver is still called every step). The seed
affects nothing else: no car's physical capability, grid slot, or numbers. The standard driver
currently ignores its seed.

### 15.5 What a driver sees of other cars

Each step, before anything moves, every running car's driver gets `DriverInput.nearby`: the
other running cars whose centerline projection is between 60 m behind and 150 m ahead of its
own along the track (`NEARBY_BEHIND_M`, `NEARBY_AHEAD_M`, distances wrapped to half a lap
either way, so across the start line too, and a lapped car counts by where it is, not by its
lap), sorted by the absolute distance along the track, ties by grid order. Finished and retired
cars are never listed (they are out of contact). Each `NearbyCar` carries its CG position and
velocity, heading, wheelbase, track width, timing progress (`progress_m`, comparable with the
driver's own `timing_progress_m`; it differs by whole laps for a lapped car), its grid index
(`car_index`), its body (`body_front_m`, `body_rear_m`, `body_width_m`), its centerline
projection (`s_m`, `offset_m`), its signed distance along the track from the viewing car
(`ds_m`, wrapped to half a lap, positive ahead), its speed (`speed_ms`), and the flying lap its
driver plans at its tires' current wear (`pace_s`, `RaceDriver::planned_lap_s`, 0 when it
has none). The race fills all
of these; `body_width_m > 0` marks them as filled. Every
driver sees the same start-of-step snapshot, so the order drivers are called in does not
matter.

**Giving way (driver convention, not physics).** The standard driver's racecraft includes a
yield rule (`driver/traffic.rs`, `Courtesy::STANDARD`, details in `src/driver/README.md`): a
clearly slower car lets a clearly quicker one by. The pace a car shows other drivers
(`pace_s`) is its planned lap at its tires' current wear, not on fresh tires: soft tires fade
fast enough under gt3-v1 for a fresh-tire plan to overstate a car's pace by up to 2.5%.
From the second lap on, car B behind car A is owed a yield when B's planned lap (`pace_s`) is
at least 1% quicker than A's, and either at
least 1.5% quicker (no road proof needed) or 1% to 1.5% quicker with the time gap between them
closed by at least 0.35 s lap on lap at one of 16 places around the lap, watched within 45 m
and counted on A's side only while A drives at 92% of its plan or more. Closeness: B within
0.8 s of A for a leaky 3 s with a corner exit in that time. The yielding car lifts to B's speed
minus 8 m/s (never below 75% of its plan) and steps 1 m aside once B has pulled out. With no
other car in sight the driver is unchanged, so time trials are bit for bit identical with and
without the rule. Most places gained between cars of clearly different pace come from this
rule. It is part of the driver, not of the simulator: the race loop knows nothing of it beyond
filling `pace_s`, and a driver given to `run_race_with` may ignore it.

### 15.6 The step

At `t0 = k / 240` each step: (1) snapshot; (2) every running car's driver; finished cars get
their cool-down controls; (3) slipstream for every running car; (4) every car that is not
retired or parked steps; (5) the motion inside the step in time order: contact (15.2) and each
running car's next start-line crossing along its path, where the flag rule (15.7) decides, in
time order with ties by grid order, whether it takes the flag (and so leaves contact there);
(6) timing for each car along its path through the step, including the bends where contact
changed its velocity (`CarRecorder::after_step_path`), then incidents; (7) the lap-completing
crossings of the step in time order (ties by grid order) decide the race's fastest lap;
(8) retirements; (9) overtakes, every step; every 12 steps a frame for every car.

### 15.7 The finish, retirement, and parking

- **The flag.** The first crossing (in time) that completes the race distance shows the flag
  (that car is first on the road; the winner is classified P1, which counts penalties). From then on every running car finishes at its own next crossing of the start
  line, whatever lap it is on (a grid car that has not reached the line finishes at its first
  crossing with 0 laps and no `finish` event). A finishing car's open track-limits excursion is
  charged at its crossing; its `finish` event carries its laps and total time (crossing time
  plus penalties). **Scoring stops at the crossing**, inside the step: laps, time, penalties,
  incidents, and top speed are frozen there; nothing after it in the step or later (track
  limits, incidents, events) counts.
- **Retirement** as in a time trial: less than 1 m of timing progress over the last 20 s
  (judged from 20 s on), or the time limit of 300 s per lap from the start signal, which
  retires every car still running. A retired car stops where it is (velocities zeroed), is
  removed from contact, slipstream and other drivers' view, and its frames repeat its last pose
  with the retired flag. A `retire` event carries the lap it was on.
- **Parking.** After its crossing a finished car is a ghost (out of contact and others' view)
  and cools down: no throttle; brake at least `4 m/s^2 * mass / max brake force` (more if its
  driver brakes harder, and full brake within 200 m of the start line); its driver still
  steers, shown an offset shifted so that its racing line lands on a parking line `half width -
  body_width_m / 2 - 0.5` m from the centerline, on the side away from the racing line where it
  crossed, eased in over 3 s. Below 0.3 m/s it is parked: held at rest for the rest of the run.
  Every track is far longer than the stopping distance, so a finished car never reaches the
  start gate again; its result is fixed at its crossing anyway (no track limits are judged
  after it), and its frames carry the finished flag.
- The run ends when no car is running, at the next frame boundary.

### 15.8 Classification and the result

- Sort by laps completed (at the finish or retirement) descending, then `total_time_s`
  ascending, then furthest timing progress (at the finish or retirement) descending, then grid
  position ascending. Status does not enter the sort.
- `total_time_s`: for a finished car its crossing time, for a retired car the time of its last
  lap-completing crossing, 0 for a car with no completed lap; plus `penalty_s` (every penalty
  charged, absent when 0).
- `gap_s`: `total_time_s` minus the first-classified car's (the winner, P1), for every other
  car with the same lap count; absent otherwise, and absent for everyone when no car completed
  the race distance (no winner).
- `best_lap_s`: the car's fastest lap not beyond track limits (unrounded comparison).
  `top_speed_kph`: its highest end-of-step speed while running, after contact; in the step of
  its final crossing, its speed at the crossing (interpolated within the step). `incident_count`: incidents
  naming it as `car_id` or `other_car_id`. `overtakes`: its overtakes (15.9), always present.
- `fastest_lap`: the fastest lap of the race not beyond track limits (ties to the earlier car
  in grid order), absent when no such lap was completed.
- `incidents`: every car's incidents (each with `car_id`) and the contact incidents, sorted by
  time (stable).
- Rounding as in telemetry: times 1 ms, speeds 0.01 km/h, `s_m` 1 cm.

### 15.9 Replay events

`start` (one, t = 0, car 0); `sector` and `lap` as in a time trial (none at a grid car's first
crossing); `fastest_lap` only when a lap beats the race's fastest so far (not each car's own
best); `overtake`; `contact`; `off_track`; `spin`; `penalty`; `finish`; `retire`. Every physics
step the running order of every pair of running cars is compared by timing progress; when it
differs from the pair's recorded order continuously for 2 s (`OVERTAKE_HOLD_S`) the new order
is recorded and an `overtake` event is written at the moment the order first changed (`car` the
passing car, `other_car` the car passed). Equal progress, or the old order for a single step,
interrupts the hold. Lapping a car is not an overtake (race progress already has the leader
ahead). When one of a pair finishes or retires, a change that had held for 2 s by that moment
counts, and the pair is settled for good.
Events are put in time order with a stable sort before hashing.

### 15.10 Hashes

Both hashes use the request normalized as `{cars, ruleset, track, laps, seed, contact}` (struct
order, `contact` filled in, `record_replay` removed; each car as `car_id, name, design` plus
`model` and `harness` when given). `replay_hash` is computed as in section 10 over every car's
frames in grid order and the sorted events (fed to SHA-256 in pieces, never copied into one
buffer); race replays carry each car's `body` (`front_m`, `rear_m`, `width_m` from its spec); `result_hash` per SIM_API.md over the
classification array and the fastest lap (`null` when absent).

### 15.11 Tools

- `race::run_race_with(request, make)` runs a race with any `RaceDriver` per car (the standard
  `Driver` implements it). `race::standin::StandIn` wraps the standard driver with a crude
  stand-in for traffic behaviour (move beside a car close ahead, lift when about to hit it); it
  exists only so the simulator can measure passing before the driver's racecraft lands, and
  `run_race` never uses it.
- Examples (native, for development; WASM is canonical): `race` (one race, classification,
  incidents, speed), `race_gate` (many seeds with the production driver by default, or the
  stand-in: finishes, retirements, contacts, the gains of a car about 2% faster starting last,
  hash repeatability), `race_blocking` (a slow car, and a wide slow car, on pole ahead of the
  reference car: its time with contact against as ghosts over the same seeds),
  `profile_step` (where a time-trial step's time goes).

### 15.12 The instinct car, the radio, and the race status (`race/instinct.rs`)

SIM_API.md "The instinct driver". New in Phase 10; nothing here changes a race without a
`driver` block or `stop_at_s`, so `SIM_VERSION`, every golden hash and the smoke test's pinned
race hashes are unchanged.

- **The argument.** `RaceArgs` is the whole `run_race` argument: a `RaceRequest` plus each car's
  `driver` block and `stop_at_s`, kept out of `RaceRequest` and `RaceCar` (as `start_offset` is
  kept out of `TimeTrialRequest`) so existing struct literals still compile. At most one car may
  have a block (`invalid_request` otherwise); radio `t_s` are finite, at least 0 and strictly
  increasing; `stop_at_s` is finite and above 0. `race::run_race_args` is what the WASM export
  calls; `race::run_race_args_with(args, make)` takes any drivers.
- **The driver.** The instinct car's `RaceDriver` also implements `set_command`,
  `trace_layer_size` (1 to 256) and `trace_sample` (the hidden units, then steer, throttle,
  brake, each -127..=127). Until the driver engineer's network is merged, `instinct::Seat` wraps
  `StandInInstinct`: the standard driver, with `save_tires` capping the throttle at 92% and
  `defend` at 97%, and 16 scaled features as its "layer". It is a stand-in, not a network.
- **The radio.** A call at `t_s` takes effect at step `k`, the first with `k / 240 >= t_s`
  (`first_step_at_or_after`, computed exactly in f64; times beyond 1e7 s are clamped there, long
  after any race has ended). `radio_schedule` resolves a log to the changes of the command in
  force: of several calls taking effect at one step the last wins, and calls that leave the
  command unchanged are dropped. `balanced` is set on the driver before the race and is in
  force until the first change. At the start of step `k`, before the drivers run, each change
  scheduled for `k` is passed to the driver.
- **The trace.** `Replay.instinct` holds the car index, the layer size, `commands` (`balanced`
  at 0, then each change at the start time of its step) and one sample per frame: the driver's
  last sample if its network ran since the previous frame, zeros otherwise (the first frame,
  a parked or a retired car). During the start reaction the network runs and its outputs are
  recorded although the car is held on the brake.
- **Hashes.** In the normalized request a car with a block carries `driver: {kind, radio}` after
  its other fields, with `radio` the schedule's changes each at its step's start time, so logs
  that make the same race (an empty log, a log that only says `balanced`, two calls at one
  step) hash the same. `replay_hash` appends a newline and the `instinct` block as JSON after
  the events when there is one; without one the bytes are section 15.10's.
- **Stopping early.** With `stop_at_s` the loop stops at the start of the first step at or after
  it (or where the run ends, if the race is over first) and returns `{status}`: no replay, no
  classification. Every field is a function of the state so far, so a status taken in passing
  during a full race equals the status of the race stopped there. `t_s` is the step's start
  time, exact. Position is by progress (timing progress while running; frozen at the flag or at
  retirement), ties by who finished first, then grid order. `gap_ahead_s` is the time since the
  car ahead first reached this car's progress (for a finished car, measured at its own
  crossing), interpolated linearly in a trail of (time, progress) kept at every frame and at the
  finish or retirement; it is null for the leader and while undefined (on the grid the car ahead
  was never as far back). `gap_behind_s` is the next car's `gap_ahead_s`. `last_lap_s` is the
  last completed lap (beyond track limits or not), `best_lap_s` the best within them, both
  rounded to 1 ms. Tire wear is the mean of each axle's two tires in percent, rounded to 0.01.
  Incidents: `contact` counts contact incidents the car was in, `spin` and `off_track` its own,
  `penalty` its track-limits excursions (a steward penalty is not an incident). `command` is the
  instinct car's command in force for the step at `t_s` (a call exactly at `t_s` is included).
- **Practice.** A time trial with `driver` (`TimeTrialArgs.driver`) is the same solo run with
  the instinct (`instinct::Seat`) driving: the radio is resolved and applied exactly as in a
  race (while the car is running), the replay carries the `instinct` block with `car: 0`, the
  normalized request carries `driver` after `start_offset`, and the block is appended to the
  replay hash input. Without `driver` a time trial gives the bytes it gave before.
  `time_trial::run_time_trial_with(args, make)` takes any `RaceDriver`.
