# The standard driver

One controller drives every car. The simulator calls it through the interface in `mod.rs`;
everything else (physics, timing, DNF rules, replays, telemetry) is the simulator's job.
This directory belongs to the driver engineer.

## Interface

```rust
impl Driver {
    pub fn new(spec: &CarSpec, track: &TrackModel, seed: u32) -> Driver;
    pub fn with_line(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> Driver;
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls;
}
impl RacingLine {
    pub fn for_car(spec: &CarSpec, track: &TrackModel) -> RacingLine;
    pub fn fits(&self, spec: &CarSpec, track: &TrackModel) -> bool;
}
pub fn theoretical_lap_s(spec: &CarSpec, track: &TrackModel) -> Result<f64, SimError>;
pub fn theoretical_lap_with_line(spec: &CarSpec, track: &TrackModel, line: &RacingLine)
    -> Result<f64, SimError>;
pub fn generate_track(seed: u32) -> Result<Track, SimError>;
```

- `Driver::new` is called once per car per run. Precompute the plan here (racing line, speed
  profile) from the track and the car's own `CarSpec`. The racing line is the expensive part
  and depends only on the track and the car's geometry (`LineGeometry`: track width, axle
  reach, wheelbase, full lock). Build it once with `RacingLine::for_car` and pass it to
  `Driver::with_line` and `theoretical_lap_with_line`; cars whose geometry matches
  (`fits`) can share one. `Driver::new` and `theoretical_lap_s` build their own, with
  identical results.
- `Driver::control` is called once per physics step (`sim_core::DT` = 1/240 s) and returns
  `Controls { throttle 0..1, brake 0..1, steer -1..1 }` (out-of-range values are clamped).
  `DriverInput` carries:
  - `t_s`: simulated time at the start of the step;
  - `spec`, `car`: the car and its state (`x, y, heading, vx, vy, yaw_rate, gear`, wear, ...);
  - `last`: the previous step's `StepOutput`. Per wheel: `load_n`, `capacity_n` (grip
    available), `fx_demand_n` and `utilization` (`|demand| / capacity`; above 1 the wheel
    locks or spins), `slide_fraction`, `locked`, `spinning`, `on_track`. Also accelerations,
    gear, rpm, and `shifting`;
  - `track` and `position`: `s_m`, `offset_m` (positive right), `heading_error_rad`,
    `curvature`, `wheels_on_track`, `timing_progress_m`, and `next_gate` (index, distance,
    ends, and `side`: `Behind`, `At`, or `Past`). Laps are timed by ordered gates about every
    10 m (PHYSICS.md section 10). A car that goes around a gate (`side == Past`) makes no
    timing progress until it comes back and crosses that gate forwards, so recovery after an
    excursion steers back through `next_gate` before rejoining the line;
  - `nearby`: other cars (position, velocity, heading, wheelbase, track width, progress, and
    optionally grid index, body, centerline projection, distance along the track, and speed:
    a runner that fills those sets `body_width_m` above zero). It is empty in time trials.
- `theoretical_lap_s` is the lap time of the driver's own grip-limited speed profile: a flying
  lap on fresh tires. It is reported in telemetry and by the `theoretical_lap` export. Phase 2
  requires real laps to be within 3% of it.
- `generate_track` returns a `Track` with `kind: "generated"` and a `generator` block. It
  must pass every track check (`TrackModel::new`): at most 500 points, coordinates within
  20,000 m, a lap of at most 20 km, no bend tighter than half the width plus 1 m, edges that
  never touch, and the first point on a straight with its neighbours in line with it.

## Track limits and grass (sim 0.6.0)

- A wheel is on the track while its contact point is within the track edge. Two wheels on
  the grass is legal. **All four wheels off** (the car's center more than half its own track
  width beyond an edge, judged every step) is a track-limits excursion: 5 s added to
  `total_time_s` when it ends, the lap flagged (it cannot be the best lap), and a
  `track_limits` incident plus a penalty event. Telemetry carries `penalty_s` on the run and
  on each lap.
- Grass has grip 0.6 of the tarmac and light drag (30 N per m/s per wheel off).
- Gates reach 2 m past the inside edge and 10 m into the outside (10 m both sides on
  straights of radius 500 m or more). A crossing counts only from the entry side to the exit
  side, within the gate's ends.
- A clean lap has no `off_track`, `track_limits`, `spin`, or `contact` incident and no penalty.
  The driver plans every wheel inside the edge with an allowance (below), so the standard
  driver's laps are clean unless something knocks it off.

## Rules

- **Same code for every car.** No per-design special cases, no lookup of known designs.
- **Plans come only from the track and the car's own `CarSpec`** (the formulas in
  `PHYSICS.md`). The driver may not read other designs or anything outside its arguments.
- **Deterministic.** No wall clock, no global or static mutable state, no threads, no
  hash-map iteration, no randomness except a generator seeded from `seed`
  (`sim_core::rng::Rng`). Use `sim_core::math` for trig, not the `f64` methods (clippy
  enforces this), so native and WASM agree bit for bit.
- **No panics.** The crate denies `unwrap`, `expect`, `panic!`, and indexing outside tests.
- **Cheap per step.** Phase 4 needs 8 cars at 200x real time on WASM: 8 x 240 x 200 = 384,000
  car-steps per second, or about 2.6 us each. Physics, projection, and recording cost about
  0.6 us per car-step on WASM today, so `control` has roughly 1.5 to 2 us. Do the heavy work
  in `new`; in `control`, look things up by `position.s_m`.

## How the standard driver works

- **Car model** (`model.rs`): what this car can do at the limit, from its `CarSpec` alone:
  per-wheel loads with longitudinal and lateral transfer (the simulator's clamps), load
  sensitivity, a friction circle per wheel, the steer angle (front force tilt, scrub, braking
  and driving on steered wheels), and the drive force that holds speed against drag
  (PHYSICS.md 8.3). Each tire's full measured capacity is used. The only reserve is lateral:
  each axle keeps room for the yaw moment the controller needs to correct a heading error
  (`I_z` times a yaw-rate change over a response time), the same rule for front and rear,
  driven or not. A cornering state also has to be stable in yaw: the axles' cornering
  stiffness at their working slip (from the tire curve's slope) must satisfy
  `m V^2 (a C_f - b C_r) <= K C_f C_r L^2` with `K = 2`. A steered driven axle gets a feasible
  interval of drive force rather than a cap, since steering can need drive. The longitudinal
  limit agrees with the load transfer it causes: it is the largest force the car can apply at
  the loads that force itself causes, within every friction circle and, in a bend, stable in yaw
  at exactly that force (found by stepping up from none to the first that fails, then
  bisecting). Iterating loads and force instead does not settle when the limiting wheel loses
  grip faster than the force grows (a front-biased car braking in a bend with its roll
  stiffness mostly at the rear unloads its inside rear), and it planned stops the car could not
  make.
- **Racing line** (`line.rs`): the exact minimum-curvature line, sum of squared second
  differences of `p_i = c_i + e_i n_i` over the centerline polyline, solved as a box-bounded
  quadratic program (cyclic pentadiagonal system, banded LDL^T with a Schur complement for
  the wrap-around, primal-dual active set). It is independent of where the start line is.
  Bounds keep every wheel on the track: half the width less the wheel's real reach across the
  track at the line's angle to it (half track and the farther axle's distance from the CG),
  the body slipping either way of the line (so mirror-image bends get the same margin), less
  a tracking allowance of 0.25 m plus 0.05 s^2 times the lateral acceleration the car will
  pull there, never less than 0.55 m (from the centerline's curvature, tent-weighted over
  30 m, the car's grip and top speed: the car strays further from its line the harder it
  corners). Bends tighter than 80% of the
  car's full lock push the line outward until it can be steered.
- **Speed profile** (`profile.rs`): cornering limit per speed (tabulated), a backward braking
  pass and a forward pass. Path acceleration includes the projection of the lateral force on
  the path through the body's sideslip angle. Straight-line braking may go past the front's
  first lock where that stops the car faster, keeping turn-in authority. The forward pass runs
  the gearbox: segments split at each shift's start and end, no drive while shifting, shift
  points on road speed. Two passes add the transient: the yaw moment `I_z d(v kappa)/dt` and
  the lag of lateral load transfer, both taken from the grip budget. `theoretical_lap_s` is
  this profile at full grip; the controller plans at 98%. The rev limiter is an event of the
  forward pass: the profile holds the speed the simulator's limiter settles at. Tire wear
  lowers the grip limits only: a second profile at the compound's full-wear grip loss,
  interpolated by the grip the tires have lost, so a power-limited straight is not slowed by
  worn tires. The braking pass alone (the envelope, fresh and worn) is kept too: racecraft lets an
  attacking car run up to it on a straight.
- **Controller** (`control.rs`): second-order path tracking onto the line with curvature
  feedforward, steering from the kinematic angle plus a linear slip estimate, a lateral
  integral, yaw-rate damping, countersteer when the rear passes 80% of its peak slip angle,
  a front slip limiter that lifts when the front is at its limit, and a commanded curvature
  capped at what the car can hold. Slip and yaw-rate feedback fade in from 3 m/s to full at
  12 m/s: at a crawl the car turns almost kinematically within one step and that loop would
  alternate the steer every step. Speed follows the profile a short way ahead. Throttle and
  brake stay inside each wheel's remaining grip at the loads the last step reported, using
  the measured body velocity, with symmetric trims that back off on lockup, wheelspin, or a
  sliding axle. The brake input inverts the simulator's brake-force law at the measured
  capacities, so it delivers the deceleration asked; past the front's first lock only when
  the line is straight and the steering is not correcting.
- **Recovery** (`control.rs`, `rejoin.rs`): when spun, beyond the track limits, stopped, or
  past its next gate, the car picks a forward path of bounded curvature (arc-straight-arc)
  through the next gate: goals before the gate (with a straight run through it) and past it,
  in lanes across the road and on the racing line. Each candidate is walked over its whole
  length against the road edges and checked to cross the gate forwards between its ends by
  the recorder's own rule; paths that keep the car inside the track limits win over shorter
  ones that do not. The car holds one chosen path, re-solving only its turns each step, and
  searches again only when it drifts well off it, the path becomes infeasible, a check every
  0.25 s finds it no longer crosses the gate or now breaks the limits, or it is driven to
  its end (at most every 0.1 s). It stays in recovery until the gate index advances.
  Off the road, a recovering car waits (for at most 6 s) while a car comes up behind it on
  the road within 2.5 s, so it never rejoins across the track in front of traffic.
- **Racecraft** (`traffic.rs`): see its module docs. Each step in a race the other cars are
  put in the track frame (the runner's projection, body, and grid index when it gives them,
  else projected here with a body estimated from this car's own overhangs), and their
  offsets carried to this car's station along its racing line, so every lateral decision is
  made relative to the line. Two adjustments of the controller follow:
  - a *lane*: an offset from the racing line moved smoothly (bounded lateral speed and
    acceleration, slowing before the road's edge) toward a target kept inside the line's own
    edge bounds (the least of here and 0.5 s ahead). The target is the racing line; the lane
    the car launched in (fading over the first 160 m); a lane beside a car being passed; the
    outside of the next corner while a lapping car closes in; and always this car's own side
    of every car alongside, leaving that car room for its body and a 0.55 m clearance on its
    side of the road (where the road pushes it to its edge, room at the edge). Into a braking
    zone a car up to 5 m behind on the inside of the corner counts as alongside. When there
    is no room for both, the car further back brakes and drops in behind (an exact tie goes by
    world position).
  - *speed limits*: following every car ahead in the corridor between the car and its target
    lane (a cap that brakes in time for where that car will be slowest, predicted from its
    share of this car's profile, and, when it brakes harder than this car plans to, from its
    measured deceleration as if it were stopping; a gap of 1.5 m plus 0.06 s on straights and
    0.15 s into braking zones and bends; braking in a bend counts only the grip the turn
    leaves); and the lane's corner speed (the planned speed
    scaled by the lane's real curvature against the line's, and by the grip the car has: in a
    wake its measured downforce is short of the clean-air figure). When traffic asks for much
    harder braking than the plan, braking keeps less room for the turn.
  A pass starts where the line is straight and settled when the car ahead in the corridor is
  close, holding this car up (or slower than the plan there), and the car would be alongside
  before the next braking zone at its closing speed (the larger of what it has now and, held
  back, its plan's speed here over the other car's speed), or from within 5 m on the inside
  into a braking zone; of the sides with room it takes the inside of the next corner if the
  pass is on there, else the other. A lap with no braking zone has no deadline. It ends when
  complete (tail 1.5 m clear of the other's nose), when the other car pulls 45 m away, when
  the lane has been off the road for 1 s or is off it before the car is alongside, or at the
  braking zone when the car is not alongside (or diving within 5 m). A car within 40 m of the
  car ahead or passing *attacks*: on a straight its speed target is its braking envelope (the
  profile's braking pass, the speed from which it can still brake for every corner) rather
  than the clean-air plan, so a tow is not spent on lifting. Stuck detection does not count
  time held back by traffic (up to 8 s). A recovering car never drives into a car ahead whose
  body overlaps its own across the road. Stations behind the start of the lap wrap to its
  end. The wake's grip loss is measured at the speed the downforce was made at, and is not
  carried into the corner while passing (the passer will be out of the wake). An exact tie
  between cars ahead goes by position on the road, not grid order. With no car in sight and
  the lane back on the line racecraft returns nothing and the controller is exactly the
  time-trial controller.
- **Giving way** (`traffic.rs`, on in every race, `Courtesy::STANDARD`; `Driver::with_courtesy(None)`
  turns it off for tests and comparisons): a clearly slower car lets a clearly quicker one by.
  This is a published convention of the standard driver, the same for every car, and most places
  gained between cars of clearly different pace come from it: a clean pass on merit by a car
  2% quicker barely exists on the public tracks (0 in 153 replayed approaches).
  - *Who is owed a yield.* From the second lap on (both cars), car B behind car A is owed one
    when all of these hold: B's planned lap (`NearbyCar::pace_s`, its own speed profile at the
    planning grip, between the fresh and the fully worn profile by the grip its tires have lost)
    is at least 1% quicker than A's (judged the same way); B has been within 0.8 s of A (the gap between
    the bodies over the follower's speed) for a leaky 3 s (counting up while close, down at half
    rate while not) with a corner exit in that time; and either B is at least 1.5%
    quicker by plan, or B is 1% to 1.5% quicker by plan and has shown it on the road: at one of 16
    places around the lap (where A is) the gap is at least 0.35 s smaller than it was there one lap
    before (the tow and the corners come at the same places every lap, so only a real difference
    in lap time adds up), watched only within 45 m (which both cars always see) and, on A's side,
    only while A drives at 92% of its plan or more (closing on a car slowed by a mishap or held
    in a train shows nothing). Under GT3 v1, over 300 random designs on each public track,
    the planned lap at the tires' wear was at most 0.36% optimistic against the real flying laps
    in 95% of runs and more than 1.5% in 2 of 900 (two cars on Long Reach that cannot follow
    their own plan); the fresh-tire plan was more than 1.5% optimistic in 15 of 900, mostly on
    soft tires, which now wear ten times faster, which is why the pace shown is the pace at the
    current wear. So a car 1.5% quicker by plan is really quicker than the car it is let by, while one that is only 1% to 1.5% quicker by plan could be flattered by its plan
    and must prove it. A car boxed in from the start can prove nothing, which is why the larger
    margin needs no proof.
  - *What the yielding car does.* The yield starts only on a straight with road enough for B to
    get by before the next braking zone (at 8 m/s closing). A holds its line, lifts at once to
    8 m/s under B's speed (never below 75% of its plan), and once B has pulled 0.5 m out, steps
    1 m the other way if there is room. B, running the same rule, pulls out for it. The yield
    ends when B's tail is 1.5 m clear, at the next braking zone, after 15 s, or if B drops back
    past 1 s; the proof stays and the 3 s count starts again. One car at a time; never to a car A
    passed within its own planned lap; a lapping car keeps its own rule.
  - Identical cars never yield (no planned margin), and a car within 1% races normally.
- **Generator** (`generator.rs`): see its module docs. Version 1, ids `gen-1-<seed>`.

Any change to the driver changes time-trial replay hashes, including the pinned one in
`crates/sim-wasm/smoke.mjs` and `crates/sim-wasm/tests/envelope.rs` (the sim engineer owns
those files, so ask the orchestrator to re-pin them).

## Manners (Phase 10)

The standard driver races in one of four manners, which are also the instinct's radio
commands (`manner.rs`, `Command`): `Driver::set_command(c)` / `with_command(c)`. A driver is
built in `balanced`, which is the standard driver exactly (every existing race and hash is
unchanged); another manner's plan is built on the same racing line the first time it is asked
for.

| Manner | What changes |
| --- | --- |
| `push` | Plans at the model's full grip (not 98%); drive and brake use 99% of each wheel's remaining grip (not 97%) |
| `balanced` | Nothing |
| `save_tires` | Plans at 90% of the grip; drive and brake use 80%; lifts off the throttle for the last 0.6 s before each braking zone |
| `defend` | With a rival's nose within 25 m of its tail and a corner within 200 m, holds a lane up to 2.5 m toward that corner's inside; alone it is `balanced` |

## The instinct (Phase 10)

`instinct/` holds the network that drives every step of an instinct-driven car (SPEC "The
driver"), its training, and the gate's measurements.

```rust
impl InstinctDriver {
    pub fn new(spec: &CarSpec, track: &TrackModel, line: &RacingLine, seed: u32) -> InstinctDriver;
    pub fn set_command(&mut self, command: Command);
    pub fn control(&mut self, input: &DriverInput<'_>) -> Controls;
    pub fn trace(&self) -> [i8; TRACE_WIDTH]; // the last step: LAYER_SIZE hidden units, steer, throttle, brake
}
impl RaceDriver for InstinctDriver { /* control, line_offset_m, planned_lap_s */ }
pub const LAYER_SIZE: usize; pub const TRACE_WIDTH: usize = LAYER_SIZE + 3;
```

- **Inputs** (`instinct::features`, 78 of them, each scaled to about -1..1 and clamped): the
  car (speed, lateral velocity, yaw rate, accelerations), the racing line (lateral, heading and
  course error, the line's curvature ahead as steering at five previews), the speed profile (the
  planned speed at three previews against the speed, the braking envelope at two, the
  acceleration the plan asks for, as brake and throttle travel), grip (the brake input at which
  a front and a rear wheel lock, the throttle at which the driven wheels spin, lateral grip used,
  utilization and slip angle per axle, lock, spin, shifting), the road (wheels off, place across
  it, room to the edge, past the next gate, the next gate's middle and direction in the car's
  frame, heading against the track, the next corner and braking zone), the tires (wear and the
  grip lost), the command one-hot, and the nearest cars (two ahead, one behind: present, gap,
  lateral offset, speed difference, offset from their line, closing rate over the gap, their
  speed against this car's plan, the deceleration that would match their speed before the gap
  is gone, and their acceleration measured from step to step). The plan is the standard
  driver's own `balanced` line and profile for this car.
- **Network**: the committed one is 78 -> 64 -> 32 -> 3 (7,235 parameters), softsign
  `x / (1 + |x|)` on both hidden layers, linear outputs, f64, evaluated every step. Outputs are
  clamped (steer -1..1, throttle and brake 0..1) and only the larger pedal is applied. A network
  of another shape (Phase 11, below) is the same arithmetic over fewer inputs or other widths.
- **Trace**: each hidden unit times 127, steer times 127, throttle and brake times 127, rounded:
  the replay's `instinct.trace` sample (the sim engineer records one per frame).
- **Weights**: `instinct/weights.txt`, compiled in with `include_str!`. A format line, the layer
  sizes, `#` comment lines (the training config and log), then one parameter per line in the
  order `w1, b1, w2, b2, w3, b3` (row-major, one row per unit), each in the shortest decimal form
  that reads back to the same bits.
- **Training** (`instinct/train.rs`): DAgger from the standard driver in its four manners. 14
  iterations of 48 runs of three laps: solo runs and races (half of them on the drive's field,
  the rest two to four other cars), on the public tracks and three generated ones, in the
  baseline entries and legal designs drawn at random (never the gate's designs), with the
  command changed every 8 to 30 s and, in some runs, noise and short steering kicks. The teacher
  drives the first iteration and a third of the later runs; the network drives the rest. The
  teacher rides along in every run and its controls are the labels; samples of the teacher
  recovering, passing or giving way, and with cars close by, weigh more. The kept network is a
  running average of the fitted weights. About 10 to 15 minutes on four threads.
  `cargo run --release -p sim-core --example train_instinct` retrains from `train::SEED` and
  writes `weights.txt`; `-- --check` retrains and compares byte for byte (exit status 1 on any
  difference); `-- --eval [file]` prints the gate's figures; `-- --teacher` the standard driver's
  manners. Runs are split over worker threads by index and gathered in order, and the fit is
  single-threaded, so the weights do not depend on the thread count.
- **Gate measurements** (`instinct/eval.rs`, tests in `instinct/tests.rs`): a five-lap race on
  each public track from the back of the grid behind the baseline entries `optimizer-20`,
  `reference` and `random` (standard driver), the same race with the standard driver in the
  last car, and solo practice runs of one command per lap. The gate asserts the race on Copper
  Quay (the drive's track) and solo flying laps within 1.5% on every public track; `--eval`
  prints the races on the other tracks too.

## The driver lab (Phase 11)

SPEC "The driver lab": the trainer and the network made configurable, `gt3-train`, and a
network handed to a race or time trial as data.

### Input groups

`features` writes the same 78 features every step. Each is in exactly one input group of
`schemas/lab-train-config.schema.json` (`inputs`), or in the part every network reads.
`instinct::feature_group(i)` is the map; a test checks it covers every feature once.

| Group | Features (index) | What |
| --- | --- | --- |
| always read | 0; 47-50 | the car's speed; the command in force, one-hot |
| `car_dynamics` (18) | 1-4; 21-34 | lateral velocity, yaw rate, longitudinal and lateral acceleration; the brake input at which a front and a rear wheel lock, the throttle at which the driven wheels spin, lateral grip used, utilization and slip angle per axle, lock, spin, a shift in progress; wheels off the road, the place across the road, the room to the edge |
| `line` (8) | 5-12 | lateral, heading and course error against the racing line; its curvature at five previews as steering |
| `profile` (8) | 13-20 | the planned speed at three previews against the speed, the braking envelope at two, the acceleration the plan asks for, as brake and as throttle travel |
| `landmarks` (10) | 35-44 | the next timing gate passed or not, its middle and its direction in the car's frame, the heading against the track (sine and cosine), the next corner's direction and distance, the next braking zone's distance |
| `cars` (27) | 51-77 | the nearest cars, two ahead and one behind, nine features each |
| `tires` (2) | 45-46 | the mean tire wear, and the share of grip it has cost |

A network reads the always-read features and those of its groups **in feature order** (the
order of the table's index column, not the order of the groups), so a network with every group
reads the 78 features exactly as the committed one always has and evaluates to the same bits.
The schema's description of `inputs` says "the network reads them in the order of this enum";
that is the order a weights file names them in, not the order of a row's inputs (a wording
change and the descriptions of `car_dynamics` and `landmarks` are proposed to the orchestrator).

### Shapes and weights files

`instinct::Shape`: the groups read and one or two hidden layers of 4 to 64 units, at most
10,000 parameters. Under the width limits the cap cannot bind: the largest legal network (every
group, 64 and 64) has 9,411 parameters. `Net` holds any shape; the committed shape is evaluated
by a fixed-size path that does the same sums in the same order (a test checks both paths
against the code from before shapes, bit for bit, and prints their times).

`gt3-instinct-2`, the format of a network of any shape:

```text
gt3-instinct-2
inputs car_dynamics line profile landmarks cars tires
hidden 64 32
# comment lines (optional)
<one parameter per line>
```

`inputs` names the groups read, each once, in the schema's order (none: `inputs` alone);
`hidden` gives the widths, first to last. The parameters follow layer by layer, each layer's
weights (row-major, one row per unit, a row's inputs in feature order) and then its biases:
`w1, b1, w2, b2, w3, b3` for two hidden layers, as in `gt3-instinct-1`, each in the shortest
decimal form that reads back to the same bits. `Net::parse` reads both formats; `Net::to_text`
writes `-2`; `Net::to_text_v1` writes `-1`, which only the committed shape has. The committed
network written as `-2` reads back as the same network, and its parameter lines are the
committed file's.

### Training from a configuration

`instinct::config::Config` is the schema's document, checked by hand against every limit
(`Config::parse`, `Config::from_json`; a refusal names the setting as a JSON pointer) and the
public track ids against the repository (`check_with`). `train::train_with(cfg, resources,
progress)` trains; `Resources` is the ruleset, public tracks, baseline entries and reference
design, compiled in (`Resources::compiled`) or read from a repository (`Resources::from_repo`;
a test checks they are the same). How each setting enters training:

- **Cars.** The fixed designs are the reference design (`reference`) and the four baseline
  entries (`baselines`, in the order reference, random, optimizer-20, optimizer-unlimited). The
  random designs are `random_designs` legal designs drawn once from the job's seed, or, with
  `redraw` (proposed, below), a new legal design for every car that takes one. With both kinds
  in, a car is a fixed design three times in ten; else it is one of whichever is in.
- **Tracks.** The chosen public tracks in the repository's order (by id, whatever order they
  are given in), then `generated` tracks from the job's seed. With both kinds, every fourth run is
  on a generated track; else every run is on one of whichever is in.
- **Runs.** A run is a race with probability `race_share`. Half the races, when the baseline
  entries are in and `race_cars` allows three other cars, are on the drive's field (the three
  baseline entries ahead, this car last); the others have `race_cars.min` to `.max` other cars
  from the training cars, this car last three times in four. `noise` off makes every run
  noiseless; `kicks` off removes the steering kicks.
- **Manners.** The command at each change is drawn by the four weights (normalized).
  `balanced` is in force from the start until the first change, 0 to 20 s in; with no weight
  on `balanced` the first change is at the start.
- **Fit.** As before: `epochs` per iteration, `final_epochs` after the last, the learning rate
  geometric from `lr_start` to `lr_end` over the job, batches of `batch`.
- **Not settings** (as before): a third of the later runs are teacher-driven, a sample every 6
  steps, weighted up for the teacher's recoveries, passes and traffic, the running average of
  the weights, a command change every 8 to 30 s, the noise levels and the kick rate.

Shares written in decimal are compared as the decimals they read as (rounded to 12 places), so
`race_share` 0.7 is a solo threshold of exactly 0.3. A share or weight equal for two jobs gives
the same draws.

Each iteration reports (`train::Progress`): laps used (iterations done x runs x laps), samples,
the fit's loss, and the network's own runs (`rollouts`): how many, how many it finished, its
off-track excursions, and `time_vs_teacher_pct`, over its solo runs that both it and the
teacher finished, its total time against the teacher's on the same run (same car, track, seed,
commands, noise and kicks; the teacher's run is an extra simulation that keeps nothing). Races
are left out of that figure: the teacher's run of a race would cost a whole field again.

The committed instinct is `schemas/examples/lab-train-config.committed.json`
(`Config::standard()`): every group, 64 and 32, 14 iterations of 48 runs of 3 laps, the baseline
entries and fresh random designs (`redraw`), the three public tracks and three generated ones,
races 0.7 with 2 to 4 other cars, noise and kicks, manners 0.25 / 0.3 / 0.25 / 0.2, fit 4 / 6,
2e-3 to 1e-4, batch 256. `train_instinct` reads that file through `Config::parse`, so its
`--check` (the Phase 10 retrain gate) goes through the configuration path.

### `gt3-train`

```sh
cargo build --release -p sim-core --bin gt3-train
target/release/gt3-train --config <file> --out <dir> --repo <repo root> [--threads N]
```

(`target\release\gt3-train.exe` on Windows; `$CARGO_TARGET_DIR` moves both.) It reads the
configuration, the repository's resources, checks both, trains, and writes `<dir>/weights.txt`
(`gt3-instinct-2`, the configuration and the log in its comment lines) and
`<dir>/progress.jsonl`, each line flushed as written and echoed on stdout:

```text
{"kind":"iteration","iteration":1,"of":14,"laps_used":144,"samples":371583,"loss":0.0487...,"rollouts":{"runs":0,"finished":0,"excursions":0,"time_vs_teacher_pct":null}}
{"kind":"done","parameters":7235,"laps_used":2016,"weights_sha256":"...","seconds":...}
```

`iteration` counts from 1. A refused configuration writes nothing, prints
`{"kind":"refused","setting":"/fit/batch","message":"..."}` and exits with status 2; a failure
is `{"kind":"error","message":"..."}` and status 1. `--threads` (default: the cores, at most 8)
does not change the weights.

### A network as data

`instinct::seat::NetSeat` is the instinct car's seat for any network (the radio, and a trace of
its last hidden layer's width). `seat::run_race(args, net)` and `seat::run_time_trial(args, net)`
run with it, or exactly as `run_race_args` / `run_time_trial_args` with `None`. `crates/sim-wasm`
takes `driver.network` out of the request before it is parsed (so it is not in the hash input:
the committed network given as data gives the same envelope as none), reads it with
`Net::parse_given` (`gt3-instinct-2` only), and runs with it. A bad network is
`invalid_request` naming `cars[i].driver.network` (or `driver.network`) and the problem.

## Iterating natively

WASM is canonical, but native runs are fast for development:

```sh
source scripts/env.sh
cargo run --release -p sim-core --example time_trial -- \
    schemas/examples/design.reference.json tracks/<track>.json 5 [seed]
```

It prints lap and sector times, the best and theoretical lap, peaks, incidents, and steps per
second. For experiments with a different controller (tests, A/B of driver ideas), call
`sim_core::time_trial::run_with_controller(&request, &mut |spec, track, seed| ...)`, which
runs the same timing and telemetry with any `FnMut(&DriverInput) -> Controls`.
