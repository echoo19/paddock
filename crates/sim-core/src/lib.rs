//! GT3 simulator core. [`api`] has one function per WASM export in `schemas/SIM_API.md`;
//! `PHYSICS.md` has every equation.
//!
//! Deterministic on native and `wasm32-unknown-unknown`: no system time, threads, OS
//! randomness, or hash-map iteration in output, and transcendentals go through [`math`].
//! Library code may not index, `unwrap`, `expect`, or panic outside tests.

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

/// Recorded in every telemetry, replay, and race result.
pub const SIM_VERSION: &str = "0.6.0";
