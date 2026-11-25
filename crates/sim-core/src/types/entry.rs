//! `schemas/entry.schema.json`

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Design, RunStatus};

/// A submitted car, one JSON file in the garage folder. Written by the server; the simulator
/// only reads it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub format: EntryFormat,
    pub id: String,
    pub name: String,
    pub kind: EntryKind,
    /// Which baseline this is, when `kind` is `baseline`.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub baseline: Option<BaselineKind>,
    pub agent: AgentIdentity,
    pub mode: EntryMode,
    pub design: Design,
    /// The agent's written design notes.
    pub notes: String,
    pub ruleset: String,
    pub sim_version: String,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub session_id: Option<String>,
    /// Session start, ISO 8601 UTC.
    pub created_at: String,
    pub submitted_at: String,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub test_runs_used: Option<u32>,
    /// Absent for unlimited.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub test_budget: Option<u32>,
    /// Present when the session was part of a hint experiment.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub experiment: Option<EntryExperiment>,
    /// Every call in the session, in order.
    pub build_history: Vec<BuildStep>,
}

/// The hint experiment an entry's session belonged to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct EntryExperiment {
    pub id: String,
    pub arm: ExperimentArm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum ExperimentArm {
    Hint,
    Control,
}

/// The entry format constant, `paddock-entry-1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub enum EntryFormat {
    #[default]
    #[serde(rename = "paddock-entry-1")]
    PaddockEntry1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Agent,
    Baseline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum BaselineKind {
    Reference,
    Random,
    #[serde(rename = "optimizer_20")]
    Optimizer20,
    OptimizerUnlimited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum EntryMode {
    Benchmark,
    FreePlay,
}

/// Self-declared identity. Not verified in v1.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct AgentIdentity {
    pub model: String,
    pub harness: String,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub harness_version: Option<String>,
    /// Always false in v1 (schema `const: false`).
    pub verified: bool,
}

/// One call in a session's build history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct BuildStep {
    pub seq: u32,
    pub at: String,
    pub tool: String,
    /// False if the call was rejected or errored.
    pub ok: bool,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<String>,
    /// Design passed to validate_design, run_test, or submit_entry, when it is structurally a
    /// Design.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub design: Option<Design>,
    /// The raw value passed as the design when it was not structurally a Design, kept as
    /// received. Any JSON value, including `null`: absent is `None`, `null` is
    /// `Some(Value::Null)`.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub rejected_design: Option<Value>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub track_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub laps: Option<u32>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub seed: Option<u32>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub test_run_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub result: Option<TestRunSummary>,
    /// Outcome of validate_design.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub valid: Option<bool>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub cost_total: Option<f64>,
    /// The rationale passed to run_test or submit_entry (`schemas/rationale.schema.json`),
    /// kept as received: the simulator never interprets it.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub rationale: Option<Value>,
}

/// Headline result of a test run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TestRunSummary {
    pub status: RunStatus,
    pub total_time_s: f64,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub best_lap_s: Option<f64>,
    /// Every completed lap, in order.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub lap_times_s: Option<Vec<f64>>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub top_speed_kph: Option<f64>,
}

json_object!(
    Entry,
    EntryExperiment,
    AgentIdentity,
    BuildStep,
    TestRunSummary
);
json_string_enum!(
    EntryFormat,
    EntryKind,
    BaselineKind,
    EntryMode,
    ExperimentArm
);
