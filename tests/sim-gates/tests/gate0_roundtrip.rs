//! Gate 0 (BUILD.md, Phase 0): Rust types round-trip the examples.
//!
//! Every file in `schemas/examples/` (schema chosen by file-name prefix), `rules/` (Ruleset),
//! and `tracks/` (Track) must deserialize into its sim-core type and serialize back to the same
//! JSON, with numbers compared by value. Each type must also refuse a document with an unknown
//! top-level field or with any top-level field the schema lists as required removed, so the
//! Rust types are as strict as the schemas at the root.
//!
//! Schemas the simulator never consumes have TypeScript types only (DECISIONS.md, 2026-11-24,
//! ruled for `audit` and `rationale`; their successors `build-log`, `briefing` and `inspection`,
//! and the Phase 8 team contracts, are documents the server and web read and the simulator never
//! sees, so the same ruling applies). They are listed by name in `TS_ONLY`; any other schema
//! without a Rust type fails here rather than being skipped. Their examples are round-tripped
//! through the TS types by `tests/gates/phase0`. The Rust `Entry` carries an entry's build logs
//! and briefing as opaque JSON, so entry examples that hold them still round-trip here.
//!
//! `lab-train-config` (Phase 11) has no serde type: the trainer parses it by hand
//! (`driver::instinct::config`). Its examples go through that parser and back
//! (`Config::from_json`, then `Config::to_json`) and are held to the same checks as every other
//! Rust-typed kind. The lab's documents (`lab-session`, `showcase-lab`, `showcase-lab-entry`)
//! are server and web documents and fall under the TS-only ruling.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use sim_core::driver::instinct::config::Config as TrainConfig;
use sim_core::{
    Design, Entry, RaceResult, Replay, Ruleset, Telemetry, Track, TrackGeometry, ValidationResult,
};
use sim_gates::{json_files, read_json};

const SCHEMA_SUFFIX: &str = ".schema.json";

/// Schemas with TypeScript types only, by the orchestrator's ruling. Not round-tripped in Rust.
const TS_ONLY: &[&str] = &[
    "briefing",
    "build-log",
    "inspection",
    "lab-session",
    "showcase",
    "showcase-lab",
    "showcase-lab-entry",
    "showcase-team",
    "team-report",
    "team-session",
];

/// Schemas that have a Rust type in sim-core.
const RUST_TYPED: &[&str] = &[
    "design",
    "entry",
    "lab-train-config",
    "race-result",
    "replay",
    "ruleset",
    "telemetry",
    "track",
    "track-geometry",
    "validation-result",
];

fn schema_kinds() -> Vec<String> {
    json_files("schemas")
        .iter()
        .filter_map(|p| name(p).strip_suffix(SCHEMA_SUFFIX).map(str::to_owned))
        .collect()
}

fn name(path: &Path) -> &str {
    path.file_name()
        .and_then(|n| n.to_str())
        .expect("utf-8 name")
}

/// Deserializes into `T` and serializes back to JSON.
fn through<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let typed: T = serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
    serde_json::to_value(&typed).map_err(|e| e.to_string())
}

fn through_kind(kind: &str, value: &Value) -> Result<Value, String> {
    match kind {
        "design" => through::<Design>(value),
        "entry" => through::<Entry>(value),
        "race-result" => through::<RaceResult>(value),
        "replay" => through::<Replay>(value),
        "ruleset" => through::<Ruleset>(value),
        "telemetry" => through::<Telemetry>(value),
        "track" => through::<Track>(value),
        "track-geometry" => through::<TrackGeometry>(value),
        "validation-result" => through::<ValidationResult>(value),
        "lab-train-config" => TrainConfig::from_json(value)
            .map(|c| c.to_json())
            .map_err(|r| format!("{:?} {}", r.setting, r.message)),
        other => panic!("gate 0 has no Rust type mapped for schema {other:?}"),
    }
}

/// The files whose schema has a Rust type.
fn rust_cases() -> Vec<(String, PathBuf)> {
    cases()
        .into_iter()
        .filter(|(kind, _)| !TS_ONLY.contains(&kind.as_str()))
        .collect()
}

/// `None` when equal; numbers compare by value so `47` and `47.0` match.
fn first_difference(a: &Value, b: &Value, at: &str) -> Option<String> {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let equal = match (x.as_i64(), y.as_i64()) {
                (Some(i), Some(j)) => i == j,
                _ => match (x.as_u64(), y.as_u64()) {
                    (Some(i), Some(j)) => i == j,
                    _ => x.as_f64().zip(y.as_f64()).is_some_and(|(i, j)| i == j),
                },
            };
            (!equal).then(|| format!("{at}: {x} became {y}"))
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Some(format!("{at}: {} items became {}", x.len(), y.len()));
            }
            x.iter()
                .zip(y)
                .enumerate()
                .find_map(|(i, (p, q))| first_difference(p, q, &format!("{at}/{i}")))
        }
        (Value::Object(x), Value::Object(y)) => {
            let mut keys: Vec<&String> = x.keys().chain(y.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter().find_map(|k| match (x.get(k), y.get(k)) {
                (Some(p), Some(q)) => first_difference(p, q, &format!("{at}/{k}")),
                (Some(_), None) => Some(format!("{at}/{k}: dropped")),
                (None, Some(q)) => Some(format!("{at}/{k}: added as {q}")),
                (None, None) => None,
            })
        }
        _ => (a != b).then(|| format!("{at}: {a} became {b}")),
    }
}

/// Schema kind from an example name: the text before the first dot must name a schema file.
fn kind_for_example(file: &str, kinds: &[String]) -> Result<String, String> {
    let (prefix, rest) = file
        .split_once('.')
        .ok_or_else(|| format!("{file}: expected <schema>.<label>.json"))?;
    if !rest.ends_with(".json") || rest == "json" {
        return Err(format!("{file}: expected <schema>.<label>.json"));
    }
    if kinds.iter().any(|k| k == prefix) {
        Ok(prefix.to_owned())
    } else {
        Err(format!("{file}: unknown prefix {prefix:?}"))
    }
}

fn cases() -> Vec<(String, PathBuf)> {
    let kinds = schema_kinds();
    let mut out = Vec::new();
    for path in json_files("schemas/examples") {
        let kind = kind_for_example(name(&path), &kinds).unwrap_or_else(|e| panic!("{e}"));
        out.push((kind, path));
    }
    out.extend(
        json_files("rules")
            .into_iter()
            .map(|p| ("ruleset".to_owned(), p)),
    );
    out.extend(
        json_files("tracks")
            .into_iter()
            .map(|p| ("track".to_owned(), p)),
    );
    out
}

/// The path relative to the repository root, its parts joined with `/` on every platform, so
/// that it compares with the forward-slash paths written in this file (`display()` would give
/// backslashes on Windows).
fn relative(path: &Path) -> String {
    let root = sim_gates::repo_root();
    path.strip_prefix(&root)
        .unwrap_or(path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

#[test]
fn prefix_rule_rejects_unknown_names() {
    let kinds = schema_kinds();
    assert_eq!(
        kind_for_example("track-geometry.example.json", &kinds).as_deref(),
        Ok("track-geometry")
    );
    assert!(kind_for_example("widget.example.json", &kinds).is_err());
    assert!(kind_for_example("designs.example.json", &kinds).is_err());
    assert!(kind_for_example("design.json", &kinds).is_err());
}

#[test]
fn every_schema_has_a_file_to_round_trip() {
    let covered: Vec<String> = cases().into_iter().map(|(k, _)| k).collect();
    let missing: Vec<String> = schema_kinds()
        .into_iter()
        .filter(|k| !covered.contains(k))
        .collect();
    assert!(missing.is_empty(), "schemas with no example: {missing:?}");
    assert!(
        cases()
            .iter()
            .any(|(_, p)| relative(p) == "rules/gt3-v1.json"),
        "rules/gt3-v1.json is missing"
    );
}

#[test]
fn every_schema_is_rust_typed_or_ruled_ts_only() {
    let mut kinds = schema_kinds();
    kinds.sort();
    let mut expected: Vec<String> = RUST_TYPED
        .iter()
        .chain(TS_ONLY)
        .map(|k| (*k).to_owned())
        .collect();
    expected.sort();
    assert_eq!(
        kinds, expected,
        "a schema is neither Rust-typed nor in the TS-only ruling"
    );
    assert!(RUST_TYPED.iter().all(|k| !TS_ONLY.contains(k)));
    // Every Rust-typed kind is mapped (through_kind panics on an unmapped kind).
    for kind in RUST_TYPED {
        let _ = through_kind(kind, &Value::Null);
    }
}

#[test]
fn every_file_round_trips_through_its_rust_type() {
    let mut failures = Vec::new();
    for (kind, path) in rust_cases() {
        let original = read_json(relative(&path));
        match through_kind(&kind, &original) {
            Err(err) => failures.push(format!(
                "{} ({kind}): does not deserialize: {err}",
                relative(&path)
            )),
            Ok(back) => {
                if let Some(diff) = first_difference(&original, &back, "") {
                    failures.push(format!("{} ({kind}): {diff}", relative(&path)));
                }
                // A second pass must be a fixed point.
                match through_kind(&kind, &back) {
                    Ok(again) if again == back => {}
                    Ok(_) => {
                        failures.push(format!("{}: second round trip differs", relative(&path)))
                    }
                    Err(err) => {
                        failures.push(format!("{}: second pass fails: {err}", relative(&path)))
                    }
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn rust_types_reject_unknown_and_missing_top_level_fields() {
    let mut failures = Vec::new();
    let mut checked = 0;
    for (kind, path) in rust_cases() {
        let original = read_json(relative(&path));
        let schema = read_json(format!("schemas/{kind}{SCHEMA_SUFFIX}"));
        let object: &Map<String, Value> = original.as_object().expect("top level is an object");

        let mut extra = original.clone();
        extra["zz_gate0_unknown"] = json!(1);
        if through_kind(&kind, &extra).is_ok() {
            failures.push(format!(
                "{}: unknown top-level field accepted",
                relative(&path)
            ));
        }
        checked += 1;

        let required = schema["required"]
            .as_array()
            .expect("schema lists required");
        for key in required.iter().filter_map(Value::as_str) {
            if !object.contains_key(key) {
                failures.push(format!("{}: example lacks required {key}", relative(&path)));
                continue;
            }
            let mut without = original.clone();
            without.as_object_mut().unwrap().remove(key);
            if through_kind(&kind, &without).is_ok() {
                failures.push(format!(
                    "{} ({kind}): accepted with required field {key:?} removed",
                    relative(&path)
                ));
            }
            checked += 1;
        }
    }
    assert!(checked > 20, "too few mutations checked: {checked}");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
