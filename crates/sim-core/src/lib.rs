//! Paddock simulator core.
//!
//! Phase 0 holds the contract types that mirror `schemas/*.schema.json` and the
//! typed API surface from `schemas/SIM_API.md`. Physics, the driver, and track
//! derivation land in later phases.
//!
//! The crate must stay deterministic and build for `wasm32-unknown-unknown`: no
//! system time, no threads, no OS randomness, no hash-map iteration in output.

pub mod api;
pub mod driver;
pub mod hash;
pub mod types;

pub use types::*;

/// Simulator version. Recorded in every telemetry, replay, and race result.
pub const SIM_VERSION: &str = "0.1.0";
