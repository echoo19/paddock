
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

pub const SCHEMA_BASE: &str = "https://gt3.invalid/schemas/";

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .expect("repo root exists")
}

/// Sorted `*.json` files directly in `dir`; empty if `dir` is missing.
pub fn json_files(dir: &str) -> Vec<PathBuf> {
    let dir = repo_root().join(dir);
    let Ok(read) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = read
        .map(|entry| entry.expect("readable directory entry").path())
        .filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
}

pub fn read_json(path: &Path) -> Value {
    let text = fs::read_to_string(path)
        .unwrap_or_else(|err| panic!("cannot read {}: {err}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|err| panic!("{} is not valid JSON: {err}", path.display()))
}

pub fn read_repo_json(relative: &str) -> Value {
    read_json(&repo_root().join(relative))
}

pub fn file_name(path: &Path) -> &str {
    path.file_name()
        .and_then(|name| name.to_str())
        .expect("utf-8 file name")
}

pub fn schema_names() -> Vec<String> {
    json_files("schemas")
        .iter()
        .filter_map(|path| {
            file_name(path)
                .strip_suffix(".schema.json")
                .map(str::to_owned)
        })
        .collect()
}

/// Every schema is registered under its `$id`, so `$ref`s resolve offline and an unregistered
/// reference fails to build instead of being fetched.
pub struct SchemaSet {
    validators: BTreeMap<String, jsonschema::Validator>,
}

impl SchemaSet {
    pub fn load() -> Self {
        let mut documents = Vec::new();
        for name in schema_names() {
            let file = format!("{name}.schema.json");
            let schema = read_repo_json(&format!("schemas/{file}"));
            let id = schema
                .get("$id")
                .and_then(Value::as_str)
                .unwrap_or_else(|| panic!("schemas/{file} has no $id"))
                .to_owned();
            assert_eq!(
                id,
                format!("{SCHEMA_BASE}{file}"),
                "unexpected $id in {file}"
            );
            documents.push((name, id, schema));
        }

        let registry = jsonschema::Registry::new()
            .extend(
                documents
                    .iter()
                    .map(|(_, id, schema)| (id.clone(), schema.clone())),
            )
            .expect("schema ids are valid URIs")
            .prepare()
            .expect("schema registry prepares offline");

        let validators = documents
            .iter()
            .map(|(name, _, schema)| {
                let validator = jsonschema::options()
                    .offline()
                    .with_registry(&registry)
                    .build(schema)
                    .unwrap_or_else(|err| panic!("{name}.schema.json does not compile: {err}"));
                (name.clone(), validator)
            })
            .collect();
        SchemaSet { validators }
    }

    pub fn validate(&self, name: &str, value: &Value) -> Result<(), String> {
        let validator = self
            .validators
            .get(name)
            .ok_or_else(|| format!("no schema named {name}"))?;
        let errors: Vec<String> = validator
            .iter_errors(value)
            .map(|err| format!("{} at {}", err, err.instance_path()))
            .collect();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}

/// Numbers compare by value (`678` == `678.0`). Returns the JSON pointer of the first
/// difference.
pub fn json_diff(expected: &Value, actual: &Value) -> Option<String> {
    diff_at(expected, actual, String::new())
}

fn diff_at(expected: &Value, actual: &Value, path: String) -> Option<String> {
    match (expected, actual) {
        (Value::Number(a), Value::Number(b)) => {
            let same = match (a.as_i64(), b.as_i64()) {
                (Some(x), Some(y)) => x == y,
                _ => match (a.as_u64(), b.as_u64()) {
                    (Some(x), Some(y)) => x == y,
                    _ => a.as_f64() == b.as_f64(),
                },
            };
            (!same).then(|| format!("{path}: expected {a}, got {b}"))
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                return Some(format!(
                    "{path}: expected {} items, got {}",
                    a.len(),
                    b.len()
                ));
            }
            a.iter()
                .zip(b)
                .enumerate()
                .find_map(|(i, (x, y))| diff_at(x, y, format!("{path}/{i}")))
        }
        (Value::Object(a), Value::Object(b)) => {
            if let Some(key) = a.keys().find(|key| !b.contains_key(*key)) {
                return Some(format!("{path}/{key}: missing after round trip"));
            }
            if let Some(key) = b.keys().find(|key| !a.contains_key(*key)) {
                return Some(format!("{path}/{key}: added by round trip"));
            }
            a.iter()
                .find_map(|(key, x)| diff_at(x, &b[key], format!("{path}/{key}")))
        }
        _ => (expected != actual).then(|| format!("{path}: expected {expected}, got {actual}")),
    }
}
