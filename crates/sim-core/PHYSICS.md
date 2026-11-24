# Paddock physics model (sim 0.4.0)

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
       + fw * aero.front_wing_cd_a_max + rw * aero.rear_wing_cd_a_max
ClA_f  = aero.body_cl_a * cop + fw * aero.front_wing_cl_a_max      cop = body_cop_front_pct/100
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
contact-patch velocity `(cvx, cvy)` (body frame, speed `V_p`), scaled by its load relative to a
quarter of the car's weight and capped so that it can at most stop the wheel's share of mass
in one step:

```
F_surface = min(environment.off_track_drag_n_per_ms * Fz_i / (m*g/4) * V_p,  (Fz_i/g) * V_p / dt)
            directed against (cvx, cvy); 0 for an unloaded wheel
```

It is added to the contact-patch forces (it is not limited by the friction circle). The
ruleset bounds the coefficient to at most 1000.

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
locked:    P = (1 - s) * C_i * peak_slip_ratio * |u| + s * |F| * sqrt(u^2 + v^2)
spinning:  P = C_i * peak_slip_ratio * |u| + max(0, D_i*|u| - Fx*u) + |Fy * v|
w_i += tire_compounds[c].wear_rate * 1e-6 * P * dt,  clamped to [0, 1]
```

(`wear_rate` is wear per megajoule.) Both saturated branches equal the gripping branch at the
onset (`U_i = 1`, `s = 0`, `Fx = C_i`, `Fy = 0`), so wear power is continuous there. A
spinning wheel adds the drive power that does not move the car to the slip loss a gripping
tire has at its limit, and never dissipates more than the drive power delivered to it
(`D_i*|u|`, the engine turning at road speed), since its force stays above
`mu_s * C_i > peak_slip_ratio * C_i`. Replay `wear_permille` is the mean of the four wears. `WheelOutput.wear` is the wear
after the step, while `capacity_n` and `mu` were computed from the wear before it.

Body-frame force of a wheel: `(Fx, Fy)` rotated by the wheel's steer angle. Yaw moment:
`sum(px*Fy_b - py*Fx_b)`.

## 6. Powertrain

```
G_g   = gear_ratios[g] * final_drive
rpm_g(V) = |vx_b| / R_w * G_g * 60/(2 pi)                 road speed, no wheel slip
T(rpm)= engines[tier-1].torque_curve, linear between points, flat beyond the ends
Lim   = clamp((redline_rpm - rpm_g) / 250, 0, 1)        rev limiter (LIMITER_FADE_RPM = 250)
F_g(V)= Lim * T(max(rpm_g, idle_rpm)) * G_g * eta / R_w
eta   = drivetrains[dt].efficiency
F_drive = throttle * F_gear(V), or 0 while a shift is in progress
```

The rev limiter fades drive to zero over the last 250 rpm, so a car held on the limiter
settles at a steady speed instead of switching drive (and wheelspin) on and off.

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

For the formula-a-v1 torque curves this gear is also the gear with the largest `F_g(V)`, so
`V_top` is the first root of `max_g F_g(V) = 0.5 rho CdA V^2`. If the top gear reaches the
redline before that, `V_top` is where the top gear's faded force (section 6) meets drag, just
below the redline speed (rev-limited). There is no rolling resistance. `theoretical_top_speed_kph` in `validate_design` is `3.6 * V_top`.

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
for formula-a-v1 cars, so bisection finds the unique root. The stopping distance is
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
  run-off); on a straight `width/2 + 2` both sides.
- Clipped against other parts of the track: a centerline sample is another part when its
  distance along the track from the gate exceeds `1.5 * (straight-line distance) + 4 m`.
  Each side stops half way between its own track edge and that part's surface (its centerline
  plus `width/2 + 0.25`), but never inside its own track width.
- Clipped against each other: where two gates cross, each is shortened on that side to stop
  5 cm short, never inside the track width. Repeated until no two gates cross.

**Crossing.** After each step the CG's swept segment (its position before and after the
step) is tested against the car's one *next gate*: it counts only if the segment intersects
the gate's finite segment and the car moves forwards across it (positive along the track
direction at the gate). The crossing time is interpolated along the swept segment inside the
step. The next gate then advances, and the same step is tested against it from that point on,
so several gates can be passed in one step. Crossing any other gate, or the next gate
backwards, does nothing. The car starts on gate 0 with gate 1 next. A car that goes around
its next gate (cuts inside beyond the gate's end or runs wider than the run-off) makes no
timing progress until it comes back and crosses that gate forwards; there is no other
credit and no time penalty.

**Laps and sectors.** Crossing a sector gate ends a sector, and crossing gate 0 ends sector 3
and the lap: each emits a `sector` event (lap in progress, sector, sector time) and gate 0 a
`lap` event (lap time) and, when the lap is the best so far, `fastest_lap`. Times are the
interpolated crossing times, so a clean lap is timed exactly when the CG crosses the line. A
lap completes only when every gate of the lap has been passed in order. A `start` event at
t = 0 opens the list.

**Timing progress** `P` (replay `lap`/`s_cm`, ordering, the no-progress rule):
`laps * L + s(last gate passed) + beyond`, where `beyond` is the car's projected distance
past that gate clamped to `[0, s(next gate) - s(last gate)]` (0 if the projection is behind
the last gate), and `P` never decreases.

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
- `replay_hash`: SHA-256 of `paddock-replay-1\n`, `0.4.0\n`, the request serialized with
  fields `design, ruleset, track, seed, duration_s, initial_speed_ms, inputs` (serde output,
  `record_replay` removed), `\n`, every frame integer as little-endian i32, then the events
  array as serde JSON.

## 11. Numerical stability

The stiffest dynamics are the tire lateral and yaw damping at low speed, with eigenvalues of
roughly `sum(C_alpha) / (m * V_eff)` and `sum(C_alpha * x^2) / (I_z * V_eff)`, where
`C_alpha = B*C*mu*Fz` per tire and `V_eff >= V_low = 3 m/s`. For every valid formula-a-v1
design these stay well below `2/DT = 480 1/s`, so semi-implicit Euler is stable at any speed,
including a standstill. The brake fade gives a longitudinal stiffness of `F_Bmax / (0.5 m/s)`,
also far below the limit. Load transfer follows the contact-patch forces through a lag of
`load_transfer_time_s`, and lock or spin sets in continuously over the onset band. Under the
shipped ruleset (0.05 s lag, 0.1 band) the tested constant-brake regime settles to a steady
deceleration instead of a step-to-step limit cycle (`tests/review*.rs`, brake 0.5 to 1.0 on
a short-wheelbase, tail-light car); the ruleset checks require at least 0.02 s and 0.05 so an
accepted ruleset cannot remove the damping. The faded rev limiter (section 6) keeps a car on
the limiter from switching wheelspin on and off. Drag enters as a velocity scale factor and
cannot add energy at any speed. The off-track drag is bounded per wheel so it can at most
stop that wheel's share of mass in a step, and the ruleset caps its coefficient at 1000. The property test in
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
- Cost lines (`engine_tier, drivetrain, tire_compound, tire_width, brake_tier, front_wing,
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
  every export that takes it return `invalid_ruleset`.

## 14. Time trials and telemetry (`time_trial.rs`)

The run (`run_time_trial`, or `time_trial::run_with_controller` with any controller):

- The car starts at rest at the start sample (section 10), lap 0. Before every step the CG is
  projected (`CarRecorder::track_view`), the driver gets a `DriverInput` (the car, the
  previous `StepOutput`, the projection, heading error, curvature, per-wheel surface, timing
  progress, the next gate with its ends and side, the time at the start of the step, and no
  nearby cars), and the car steps with
  `step_on` and the per-wheel surface. Timing follows section 10.
- **Finish:** when the last requested lap is completed (interpolated crossing time). A
  `finish` event records the total time; the car coasts on to the next 20 Hz frame, which
  carries the finished flag, and the run ends.
- **DNF:** timing progress must grow by 1 m within every 20 s (`NO_PROGRESS_WINDOW_S`), and
  the run stops at 300 s per lap requested (`SECONDS_PER_LAP_LIMIT`). Either way a `retire`
  event marks the time, the car stops, and the next frame carries the retired flag.
- The replay hash covers the request with `car_id` and `name` resolved (`name` defaults to
  `design.cosmetic.name`, then `"Car"`), in struct order, without `record_replay`.

How each telemetry number is measured:

- `laps[]`: from the lap events. `time_s` and `sectors_s` are the interpolated crossing
  intervals; `top_speed_kph`/`min_speed_kph` are the extremes of the car's speed at the end
  of every step in the lap (lap 1 starts at 0); `tire_wear_end` is the wear after the step
  that completed the lap.
- `total_time_s`: the time of the last completed lap's crossing (0 if none).
- `best_lap_s`: the fastest completed lap. Every completed lap passed all its gates in order
  (section 10), so a lap that cut the track simply never completes; the car makes no timing
  progress until it comes back to the gate it missed, and otherwise retires by the
  no-progress rule. Absent when no lap completed.
- `theoretical_lap_s`: `driver::theoretical_lap_s(spec, track)`; absent when it returns an
  error (the placeholder driver always does).
- `top_speed_kph`: the highest end-of-step speed before the finish.
- `peak`: accelerations from `StepOutput.ax_body_ms2`/`ay_body_ms2` (all forces over mass)
  passed through a first-order filter with a 0.1 s time constant (`ACCEL_FILTER_S`), then
  `lateral_g = max |ay| / g`, `braking_g = max(-ax) / g`, `accel_g = max(ax) / g`.
- `tire_wear`: wear at the end of the run.
- Distance samples: every time timing progress passes a multiple of the track's `ds_m`, the
  runner stores the interpolated time and the step's speed, throttle, brake, gear, and the
  filtered lateral and longitudinal g. Sample `k` sits at progress `k * ds_m`.
- `trace`: the samples of the best lap `b` (`k` from `(b-1) n` to `b n - 1`, `n` the sample
  count), so every array has the track's sample count; values rounded for size.
- `corners`: for each corner, its traversal that belongs to the best lap by apex:
  apex at progress `(b-1) L + apex_m`, start `apex - ((apex_m - start_m) mod L)`, end
  `apex + ((end_m - apex_m) mod L)`. It is listed only if it is complete: the start is after
  the standing start (sample index at least 1) and the end was reached before the run ended.
  `entry_speed_kph` and `exit_speed_kph` are the speeds at the start and end samples,
  `min_speed_kph` the lowest sample between them, `time_s` the difference of their times.
- `incidents`, each with the time, the lap in progress (`floor(progress / L) + 1`), and `s_m`
  the timing progress within the lap:
  - `lockup` and `wheelspin`: one per episode of the step flag, where gaps under 0.5 s
    (`INCIDENT_MERGE_S`) join one episode; the detail lists every wheel involved.
  - `off_track`: one per episode of the CG beyond the track edge (same 0.5 s merging); the
    detail gives the most wheels off at once. A missed gate adds an `off_track` incident (once
    per gate) when the car's projection gets more than 0.5 m beyond its next gate without
    crossing it; the detail names the gate and says timing waits for the car to come back.
  - `spin`: one per spin event (section 10).
  - `stall`: speed below 1 m/s for 3 s; one per stall, timed at its start.
  Incidents are sorted by time.
- Rounding (output only): times 1 ms, speeds 0.01 km/h (trace 0.1), g 0.001, wear 1e-4,
  `s_m` 1 cm.
