//! Simulator gate tests live in `tests/` of this crate (owned by QA). This library holds the
//! shared helpers: locating the repo root and loading rules, tracks, and schema examples.
//!
//! Helpers panic with a clear message on any problem, because they are only used by tests.

use std::fs;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde_json::Value;
use sim_core::{Ruleset, Track};

/// The repository root (the directory holding `Cargo.toml`, `schemas/`, `rules/`, `tracks/`).
pub fn repo_root() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    root.canonicalize()
        .unwrap_or_else(|err| panic!("cannot resolve repo root {}: {err}", root.display()))
}

/// Absolute path of `relative` inside the repo.
pub fn repo_path(relative: impl AsRef<Path>) -> PathBuf {
    repo_root().join(relative)
}

/// Reads a repo file as text.
pub fn read_text(relative: impl AsRef<Path>) -> String {
    let path = repo_path(relative);
    fs::read_to_string(&path).unwrap_or_else(|err| panic!("cannot read {}: {err}", path.display()))
}

/// Reads a repo file as untyped JSON.
pub fn read_json(relative: impl AsRef<Path>) -> Value {
    let relative = relative.as_ref();
    serde_json::from_str(&read_text(relative))
        .unwrap_or_else(|err| panic!("{} is not valid JSON: {err}", relative.display()))
}

/// Reads a repo file into a typed value.
pub fn load<T: DeserializeOwned>(relative: impl AsRef<Path>) -> T {
    let relative = relative.as_ref();
    serde_json::from_str(&read_text(relative)).unwrap_or_else(|err| {
        panic!(
            "{} does not parse as {}: {err}",
            relative.display(),
            std::any::type_name::<T>()
        )
    })
}

/// Every `*.json` file directly inside the repo directory `dir`, sorted by name.
/// A missing directory yields an empty list.
pub fn json_files(dir: impl AsRef<Path>) -> Vec<PathBuf> {
    let dir = repo_path(dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .map(|entry| {
            entry
                .unwrap_or_else(|err| panic!("cannot list {}: {err}", dir.display()))
                .path()
        })
        .filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    files.sort();
    files
}

/// File stems of every `*.json` in a repo directory, sorted (e.g. ruleset or track ids).
fn json_stems(dir: &str) -> Vec<String> {
    json_files(dir)
        .iter()
        .filter_map(|path| path.file_stem()?.to_str().map(str::to_owned))
        .collect()
}

/// `rules/<id>.json` as text, for passing to the WASM exports.
pub fn ruleset_json(id: &str) -> String {
    read_text(format!("rules/{id}.json"))
}

/// `rules/<id>.json` as a [`Ruleset`].
pub fn ruleset(id: &str) -> Ruleset {
    load(format!("rules/{id}.json"))
}

/// Ids of every ruleset in `rules/`.
pub fn ruleset_ids() -> Vec<String> {
    json_stems("rules")
}

/// `tracks/<id>.json` as a [`Track`].
pub fn track(id: &str) -> Track {
    load(format!("tracks/{id}.json"))
}

/// Ids of every public track in `tracks/`.
pub fn track_ids() -> Vec<String> {
    json_stems("tracks")
}

/// Every public track in `tracks/`, sorted by id.
pub fn tracks() -> Vec<Track> {
    track_ids().iter().map(|id| track(id)).collect()
}

/// `schemas/examples/<name>` as untyped JSON, e.g. `example("design.reference.json")`.
pub fn example(name: &str) -> Value {
    read_json(format!("schemas/examples/{name}"))
}

/// `schemas/examples/<name>` as a typed value.
pub fn example_as<T: DeserializeOwned>(name: &str) -> T {
    load(format!("schemas/examples/{name}"))
}
