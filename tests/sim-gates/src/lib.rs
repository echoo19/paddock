//! Test helpers for locating the repo and loading rules, tracks and schema examples. They
//! panic on any problem.

use std::fs;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde_json::Value;
use sim_core::{Ruleset, Track};

pub fn repo_root() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    root.canonicalize()
        .unwrap_or_else(|err| panic!("cannot resolve repo root {}: {err}", root.display()))
}

pub fn repo_path(relative: impl AsRef<Path>) -> PathBuf {
    repo_root().join(relative)
}

pub fn read_text(relative: impl AsRef<Path>) -> String {
    let path = repo_path(relative);
    fs::read_to_string(&path).unwrap_or_else(|err| panic!("cannot read {}: {err}", path.display()))
}

pub fn read_json(relative: impl AsRef<Path>) -> Value {
    let relative = relative.as_ref();
    serde_json::from_str(&read_text(relative))
        .unwrap_or_else(|err| panic!("{} is not valid JSON: {err}", relative.display()))
}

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

/// Sorted by name. A missing directory yields an empty list.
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

fn json_stems(dir: &str) -> Vec<String> {
    json_files(dir)
        .iter()
        .filter_map(|path| path.file_stem()?.to_str().map(str::to_owned))
        .collect()
}

pub fn ruleset_json(id: &str) -> String {
    read_text(format!("rules/{id}.json"))
}

pub fn ruleset(id: &str) -> Ruleset {
    load(format!("rules/{id}.json"))
}

pub fn ruleset_ids() -> Vec<String> {
    json_stems("rules")
}

pub fn track(id: &str) -> Track {
    load(format!("tracks/{id}.json"))
}

pub fn track_ids() -> Vec<String> {
    json_stems("tracks")
}

pub fn tracks() -> Vec<Track> {
    track_ids().iter().map(|id| track(id)).collect()
}

pub fn example(name: &str) -> Value {
    read_json(format!("schemas/examples/{name}"))
}

pub fn example_as<T: DeserializeOwned>(name: &str) -> T {
    load(format!("schemas/examples/{name}"))
}
