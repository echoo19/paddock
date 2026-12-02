//! `schemas/entry.schema.json`

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Design, RunStatus};

/// A submitted car. Written by the server; the simulator only reads it.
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
    /// `schemas/briefing.schema.json`, kept as received and never interpreted.
    #[serde(
        default,
        deserialize_with = "super::non_null_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub briefing: Option<Value>,
    pub build_history: Vec<BuildStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub enum EntryFormat {
    #[default]
    #[serde(rename = "gt3-entry-1")]
    Gt3Entry1,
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
    /// Schema `const: false`.
    pub verified: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct BuildStep {
    pub seq: u32,
    pub at: String,
    pub tool: String,
    pub ok: bool,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<String>,
    /// The design argument, when it parsed as a Design.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub design: Option<Design>,
    /// The design argument when it did not parse. Here `null` is `Some(Value::Null)`.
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
    /// `schemas/build-log.schema.json`, kept as received and never interpreted.
    #[serde(
        default,
        deserialize_with = "super::non_null_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub build_log: Option<Value>,
}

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

json_object!(Entry, AgentIdentity, BuildStep, TestRunSummary);
json_string_enum!(EntryFormat, EntryKind, BaselineKind, EntryMode);
