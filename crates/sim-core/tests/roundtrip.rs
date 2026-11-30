//! Every example, ruleset, and track file must deserialize into its Rust type, serialize back to
//! the same JSON (numbers compared by value), and validate against its schema both before and
//! after the round trip. Schemas in [`TS_ONLY_KINDS`] have no Rust type; their examples are
//! validated against their schemas only.
//!
//! `lab-train-config` has no serde type: the trainer parses it by hand
//! (`driver::instinct::config`). Its examples go through that parser and back
//! (`Config::from_json`, then `Config::to_json`) and are compared like every other kind.

mod common;

use std::path::Path;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use sim_core::driver::instinct::config::Config as TrainConfig;
use sim_core::{
    Design, Entry, RaceResult, Replay, Ruleset, Telemetry, Track, TrackGeometry, ValidationResult,
};

use common::{SchemaSet, file_name, json_diff, json_files, read_json, schema_names};

/// Schema names that have a Rust type. Keep in sync with [`round_trip_as`].
const KNOWN_KINDS: &[&str] = &[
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

/// Schemas exempt from having a Rust type, each with its reason. Every other schema must be in
/// [`KNOWN_KINDS`]. Their examples are still validated against their schemas.
const TS_ONLY_KINDS: &[(&str, &str)] = &[
    (
        "build-log",
        "server-side claims an agent attaches to a design step; an entry keeps it as raw JSON \
         and the simulator never interprets it",
    ),
    (
        "inspection",
        "server-side stewards' inspection result; the simulator never reads or writes it",
    ),
    (
        "briefing",
        "server-side record of what a session was shown; an entry keeps it as raw JSON and the \
         simulator never interprets it",
    ),
    (
        "team-session",
        "server-side record of a team session; the simulator never reads or writes it",
    ),
    (
        "team-report",
        "server-side report over team sessions; the simulator never reads or writes it",
    ),
    (
        "showcase",
        "index document of the exported showcase bundle, written by the server",
    ),
    (
        "showcase-team",
        "one team's document in the exported showcase bundle, written by the server",
    ),
    (
        "lab-session",
        "server-side record of one driver lab session; the simulator never reads or writes it",
    ),
    (
        "showcase-lab",
        "index document of the exported driver lab bundle, written by the server",
    ),
    (
        "showcase-lab-entry",
        "one lab session's document in the exported driver lab bundle, written by the server",
    ),
];

fn is_ts_only(kind: &str) -> bool {
    TS_ONLY_KINDS.iter().any(|(name, _)| *name == kind)
}

fn round_trip<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let typed: T =
        serde_json::from_value(value.clone()).map_err(|err| format!("deserialize: {err}"))?;
    let text = serde_json::to_string(&typed).map_err(|err| format!("serialize: {err}"))?;
    serde_json::from_str(&text).map_err(|err| format!("re-parse: {err}"))
}

/// A training job's configuration through the trainer's own parser and back.
fn round_trip_train_config(value: &Value) -> Result<Value, String> {
    TrainConfig::from_json(value)
        .map(|config| config.to_json())
        .map_err(|refusal| format!("parse: {:?} {}", refusal.setting, refusal.message))
}

/// Deserializes `value` into the Rust type for schema `kind` and serializes it back.
fn round_trip_as(kind: &str, value: &Value) -> Result<Value, String> {
    match kind {
        "design" => round_trip::<Design>(value),
        "entry" => round_trip::<Entry>(value),
        "lab-train-config" => round_trip_train_config(value),
        "race-result" => round_trip::<RaceResult>(value),
        "replay" => round_trip::<Replay>(value),
        "ruleset" => round_trip::<Ruleset>(value),
        "telemetry" => round_trip::<Telemetry>(value),
        "track" => round_trip::<Track>(value),
        "track-geometry" => round_trip::<TrackGeometry>(value),
        "validation-result" => round_trip::<ValidationResult>(value),
        other => Err(format!("no Rust type for schema kind {other:?}")),
    }
}

/// Schema kind of an example file from its name: `track-geometry.example.json` is
/// `track-geometry`. Unknown prefixes are an error so new examples cannot be skipped.
fn kind_of_example(name: &str) -> Result<&str, String> {
    let (prefix, _) = name
        .split_once('.')
        .ok_or_else(|| format!("{name}: example names look like <schema>.<label>.json"))?;
    if KNOWN_KINDS.contains(&prefix) || is_ts_only(prefix) {
        Ok(prefix)
    } else {
        Err(format!(
            "{name}: unknown example prefix {prefix:?}; expected one of {KNOWN_KINDS:?} or a \
             TypeScript-only schema {TS_ONLY_KINDS:?}"
        ))
    }
}

/// Round-trips one file and validates it (a TypeScript-only kind is validated only). Returns a
/// description of every problem.
fn check_file(schemas: &SchemaSet, kind: &str, path: &Path) -> Result<(), String> {
    let name = file_name(path);
    let original = read_json(path);
    let mut problems = Vec::new();
    if let Err(err) = schemas.validate(kind, &original) {
        problems.push(format!("original fails {kind} schema: {err}"));
    }
    let round_trip = if is_ts_only(kind) {
        None
    } else {
        Some(round_trip_as(kind, &original))
    };
    match round_trip {
        None => {}
        Some(Err(err)) => problems.push(err),
        Some(Ok(back)) => {
            if let Some(diff) = json_diff(&original, &back) {
                problems.push(format!("round trip changed the JSON at {diff}"));
            }
            if let Err(err) = schemas.validate(kind, &back) {
                problems.push(format!("re-serialized JSON fails {kind} schema: {err}"));
            }
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!("{name} ({kind}): {}", problems.join(" | ")))
    }
}

fn check_all(schemas: &SchemaSet, files: &[(String, std::path::PathBuf)]) {
    let failures: Vec<String> = files
        .iter()
        .filter_map(|(kind, path)| check_file(schemas, kind, path).err())
        .collect();
    assert!(
        failures.is_empty(),
        "{} file(s) failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

fn example_files() -> Vec<(String, std::path::PathBuf)> {
    json_files("schemas/examples")
        .into_iter()
        .map(|path| {
            let kind = kind_of_example(file_name(&path)).unwrap_or_else(|err| panic!("{err}"));
            (kind.to_owned(), path)
        })
        .collect()
}

#[test]
fn every_example_round_trips_and_validates() {
    let files = example_files();
    assert!(!files.is_empty(), "schemas/examples has no JSON files");
    check_all(&SchemaSet::load(), &files);
}

#[test]
fn every_ruleset_round_trips_and_validates() {
    let files: Vec<_> = json_files("rules")
        .into_iter()
        .map(|path| ("ruleset".to_owned(), path))
        .collect();
    assert!(
        files
            .iter()
            .any(|(_, path)| file_name(path) == "gt3-v1.json"),
        "rules/gt3-v1.json is missing"
    );
    check_all(&SchemaSet::load(), &files);
}

#[test]
fn every_track_round_trips_and_validates() {
    // tracks/ may be empty early on; every file added later is covered automatically.
    let files: Vec<_> = json_files("tracks")
        .into_iter()
        .map(|path| ("track".to_owned(), path))
        .collect();
    check_all(&SchemaSet::load(), &files);
}

#[test]
fn every_schema_has_a_rust_type_and_a_sample() {
    let names = schema_names();
    assert!(!names.is_empty(), "no schemas found");
    let mut covered: Vec<String> = example_files().into_iter().map(|(kind, _)| kind).collect();
    if !json_files("rules").is_empty() {
        covered.push("ruleset".to_owned());
    }
    for name in &names {
        assert!(
            KNOWN_KINDS.contains(&name.as_str()) || is_ts_only(name),
            "schemas/{name}.schema.json has no Rust type in round_trip_as"
        );
        assert!(
            covered.contains(name),
            "schemas/{name}.schema.json has no example file to round-trip"
        );
    }
    for kind in KNOWN_KINDS {
        assert!(
            names.iter().any(|name| name == kind),
            "KNOWN_KINDS lists {kind} but schemas/{kind}.schema.json does not exist"
        );
    }
    for (kind, _) in TS_ONLY_KINDS {
        assert!(
            names.iter().any(|name| name == kind),
            "TS_ONLY_KINDS lists {kind} but schemas/{kind}.schema.json does not exist"
        );
        assert!(
            !KNOWN_KINDS.contains(kind),
            "{kind} is in both KNOWN_KINDS and TS_ONLY_KINDS"
        );
    }
}

#[test]
fn unknown_example_prefix_is_rejected() {
    assert!(kind_of_example("design.reference.json").is_ok());
    assert_eq!(
        kind_of_example("track-geometry.example.json"),
        Ok("track-geometry")
    );
    assert!(kind_of_example("car.example.json").is_err());
    assert!(kind_of_example("designs.example.json").is_err());
    assert!(kind_of_example("nodots").is_err());
    assert!(round_trip_as("car", &Value::Null).is_err());
    // TypeScript-only schemas are known example prefixes but still have no Rust type.
    for kind in [
        "build-log",
        "inspection",
        "briefing",
        "lab-session",
        "showcase-lab",
        "showcase-lab-entry",
    ] {
        assert_eq!(kind_of_example(&format!("{kind}.example.json")), Ok(kind));
        assert!(round_trip_as(kind, &Value::Null).is_err());
    }
    // The schemas the contracts removed are no longer known.
    assert!(kind_of_example("audit.example.json").is_err());
    assert!(kind_of_example("rationale.example.json").is_err());
    // The training configuration goes through the trainer's parser.
    assert_eq!(
        kind_of_example("lab-train-config.committed.json"),
        Ok("lab-train-config")
    );
    assert!(round_trip_as("lab-train-config", &Value::Null).is_err());
}

/// The trainer's parser is as strict as the schema at the root: an unknown top-level setting or
/// a missing required one is refused, and the round trip is a fixed point.
#[test]
fn lab_train_config_examples_parse_strictly() {
    let schemas = SchemaSet::load();
    let schema = common::read_repo_json("schemas/lab-train-config.schema.json");
    let required: Vec<&str> = schema["required"]
        .as_array()
        .expect("lab-train-config lists required settings")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let files: Vec<_> = example_files()
        .into_iter()
        .filter(|(kind, _)| kind == "lab-train-config")
        .collect();
    assert!(
        files
            .iter()
            .any(|(_, p)| file_name(p) == "lab-train-config.committed.json"),
        "lab-train-config.committed.json is missing"
    );
    for (_, path) in &files {
        let name = file_name(path);
        let original = read_json(path);
        let back = round_trip_as("lab-train-config", &original).unwrap();
        assert_eq!(
            round_trip_as("lab-train-config", &back).as_ref(),
            Ok(&back),
            "{name}: second round trip differs"
        );

        let mut extra = original.clone();
        extra["zz_unknown"] = serde_json::json!(1);
        assert!(schemas.validate("lab-train-config", &extra).is_err());
        assert!(
            round_trip_as("lab-train-config", &extra).is_err(),
            "{name}: unknown top-level setting accepted"
        );
        for key in &required {
            let mut without = original.clone();
            without
                .as_object_mut()
                .unwrap()
                .remove(*key)
                .unwrap_or_else(|| panic!("{name} lacks required {key}"));
            assert!(schemas.validate("lab-train-config", &without).is_err());
            assert!(
                round_trip_as("lab-train-config", &without).is_err(),
                "{name}: accepted with required {key} removed"
            );
        }
    }
}

#[test]
fn schema_validation_rejects_bad_documents_through_cross_file_refs() {
    use common::read_repo_json;
    use serde_json::json;
    let schemas = SchemaSet::load();

    let mut design = read_repo_json("schemas/examples/design.reference.json");
    schemas.validate("design", &design).unwrap();
    design["powertrain"]["drivetrain"] = json!("4WD");
    assert!(schemas.validate("design", &design).is_err());

    // replay.cars[].design is a $ref to design.schema.json.
    let mut replay = read_repo_json("schemas/examples/replay.example.json");
    schemas.validate("replay", &replay).unwrap();
    replay["cars"][0]["design"]["chassis"]["wheelbase_m"] = json!(9.0);
    let err = schemas.validate("replay", &replay).unwrap_err();
    assert!(err.contains("wheelbase_m"), "{err}");

    // race-result.incidents[] is a $ref to telemetry.schema.json#/$defs/incident.
    let mut result = read_repo_json("schemas/examples/race-result.example.json");
    schemas.validate("race-result", &result).unwrap();
    result["incidents"][0]["type"] = json!("explosion");
    assert!(schemas.validate("race-result", &result).is_err());
}

#[test]
fn json_diff_compares_numbers_by_value() {
    use serde_json::json;
    assert_eq!(json_diff(&json!({"a": 678}), &json!({"a": 678.0})), None);
    assert_eq!(json_diff(&json!([-5, 0.5]), &json!([-5.0, 0.5])), None);
    assert!(json_diff(&json!({"a": 678}), &json!({"a": 678.5})).is_some());
    assert!(json_diff(&json!({"a": 1}), &json!({"a": 1, "b": 2})).is_some());
    assert!(json_diff(&json!({"a": 1, "b": 2}), &json!({"a": 1})).is_some());
    assert!(json_diff(&json!([1, 2]), &json!([1])).is_some());
    assert!(json_diff(&json!("1"), &json!(1)).is_some());
}

/// The exempt schemas are really checked: their examples pass and an empty object fails.
#[test]
fn typescript_only_examples_are_validated() {
    let schemas = SchemaSet::load();
    let files: Vec<_> = example_files()
        .into_iter()
        .filter(|(kind, _)| is_ts_only(kind))
        .collect();
    for (kind, _) in TS_ONLY_KINDS {
        assert!(
            files.iter().any(|(k, _)| k == kind),
            "no example for {kind}"
        );
        assert!(
            schemas.validate(kind, &serde_json::json!({})).is_err(),
            "an empty object passes the {kind} schema"
        );
    }
    check_all(&schemas, &files);
}

/// `briefing` and a build step's `build_log` survive the round trip exactly and are left out
/// when absent; `null` is rejected; the removed `experiment` and `rationale` fields are unknown.
#[test]
fn entry_briefing_and_build_log_round_trip() {
    use common::read_repo_json;
    use serde_json::json;
    let schemas = SchemaSet::load();
    let inspected = read_repo_json("schemas/examples/entry.inspected.json");
    let entry: Entry = serde_json::from_value(inspected.clone()).unwrap();
    assert_eq!(entry.briefing.as_ref(), Some(&inspected["briefing"]));
    let with_log: Vec<_> = entry
        .build_history
        .iter()
        .filter_map(|step| step.build_log.as_ref())
        .collect();
    assert!(
        !with_log.is_empty(),
        "entry.inspected.json has no build_log"
    );
    let back = serde_json::to_value(&entry).unwrap();
    assert_eq!(json_diff(&inspected, &back), None);

    // A briefing with tips and the example build log, carried unchanged.
    let mut rich = inspected.clone();
    rich["briefing"] = read_repo_json("schemas/examples/briefing.example.json");
    let last = rich["build_history"].as_array().unwrap().len() - 1;
    rich["build_history"][last]["build_log"] =
        read_repo_json("schemas/examples/build-log.example.json");
    schemas.validate("entry", &rich).unwrap();
    let back =
        serde_json::to_value(serde_json::from_value::<Entry>(rich.clone()).unwrap()).unwrap();
    assert_eq!(json_diff(&rich, &back), None);
    schemas.validate("entry", &back).unwrap();

    let plain: Entry =
        serde_json::from_value(read_repo_json("schemas/examples/entry.example.json")).unwrap();
    let text = serde_json::to_string(&plain).unwrap();
    assert!(!text.contains("\"briefing\"") && !text.contains("\"build_log\""));

    let mut bad = inspected.clone();
    bad["briefing"] = Value::Null;
    assert!(serde_json::from_value::<Entry>(bad).is_err());
    let mut bad = inspected.clone();
    bad["build_history"][last]["build_log"] = Value::Null;
    assert!(serde_json::from_value::<Entry>(bad).is_err());

    // The fields the new contracts replaced are rejected, as the schema rejects them.
    let mut old = inspected.clone();
    old.as_object_mut().unwrap().remove("briefing");
    old["experiment"] = json!({ "id": "exp-1", "arm": "hint" });
    assert!(serde_json::from_value::<Entry>(old.clone()).is_err());
    assert!(schemas.validate("entry", &old).is_err());
    let mut old = inspected.clone();
    let step = rich["build_history"][last]["build_log"].clone();
    old["build_history"][last]
        .as_object_mut()
        .unwrap()
        .remove("build_log");
    old["build_history"][last]["rationale"] = step;
    assert!(serde_json::from_value::<Entry>(old.clone()).is_err());
    assert!(schemas.validate("entry", &old).is_err());

    // The simulator keeps both as raw JSON; their structure is checked by the schema.
    let mut malformed = inspected;
    malformed["briefing"]["control"] = json!("yes");
    assert!(schemas.validate("entry", &malformed).is_err());
}
