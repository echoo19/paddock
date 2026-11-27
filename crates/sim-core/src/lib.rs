//! Project: GT3 simulator core.
//!
//! - [`types`]: serde types mirroring `schemas/*.schema.json` and the SIM_API request types.
//! - [`api`]: one function per WASM export in `schemas/SIM_API.md`.
//! - [`car`], [`vehicle`]: the car model and the native stepping API. Start with
//!   [`CarSpec::new`], [`CarState::new`], and [`CarState::step`]; `PHYSICS.md` has every
//!   equation.
//! - [`track`]: track geometry and projection onto the centerline.
//! - [`validate`]: `validate_design` and the ruleset sanity checks.
//! - [`replay`], [`scripted`], [`time_trial`]: replay recording, the scripted run, and the
//!   time-trial runner with its telemetry.
//! - [`race`]: the race runner (`run_race`): grid, contact, slipstream, the finish rule,
//!   classification, and the race replay.
//! - [`driver`]: the standard driver's interface (owned by the driver engineer).
//!
//! The crate is deterministic and builds for `wasm32-unknown-unknown`: no system time, no
//! threads, no OS randomness, no hash-map iteration in output, and every transcendental
//! function goes through [`math`] (pure-Rust libm), so native and WASM compute the same bits.
//! Library code never panics: indexing, `unwrap`, and `expect` are denied outside tests.

#![cfg_attr(
    not(test),
    deny(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::panic,
        clippy::indexing_slicing
    )
)]

pub mod api;
pub mod car;
pub mod driver;
pub mod hash;
pub mod math;
pub mod race;
pub mod replay;
pub mod rng;
pub mod scripted;
pub mod time_trial;
pub mod track;
pub mod types;
pub mod validate;
pub mod vehicle;

pub use car::{CarSpec, WHEEL_NAMES};
pub use track::{CenterlinePoint, Projection, TrackModel};
pub use types::*;
pub use vehicle::{AirScale, CarState, Controls, DT, STEP_HZ, StepOutput, WheelOutput};

/// Simulator version. Recorded in every telemetry, replay, and race result.
pub const SIM_VERSION: &str = "0.6.0";
