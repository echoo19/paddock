//! A training job's configuration (`schemas/lab-train-config.schema.json`, SPEC "The driver
//! lab"), checked by hand against the schema's limits and the parameter cap, and the data
//! training reads: the ruleset, the public tracks, the baseline entries and the reference
//! design, compiled in or read from a repository.
//!
//! A refusal names the setting as a JSON pointer into the configuration (`/fit/batch`,
//! `/hidden/1`, `""` for the whole document) and says what is wrong.

use std::path::Path;

use serde_json::{Map, Value, json};

use super::fixtures;
use super::net::{InputGroup, Shape, ShapeError};
use crate::{Design, Ruleset, SimError, Track};

/// The seed the committed weights were trained from.
pub const SEED: u32 = 20_261_129;

/// The cars a job trains in.
#[derive(Debug, Clone, PartialEq)]
pub struct TrainingCars {
    /// The reference design (`schemas/examples/design.reference.json`).
    pub reference: bool,
    /// The baseline entries' designs (`packages/baselines/entries`).
    pub baselines: bool,
    /// Legal designs drawn at random from the job's seed.
    pub random_designs: u32,
    /// A new random design for every car that takes one, instead of one of the
    /// `random_designs` drawn at the start (the committed instinct's training; proposed for the
    /// schema as `training_cars.redraw`).
    pub redraw: bool,
}

/// The tracks a job trains on.
#[derive(Debug, Clone, PartialEq)]
pub struct TrainingTracks {
    /// Public track ids, in the repository's order (by id) whatever order they were given in.
    pub public: Vec<String>,
    /// Tracks generated from the job's seed.
    pub generated: u32,
}

/// How often each manner is the command in force.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Manners {
    pub push: f64,
    pub balanced: f64,
    pub save_tires: f64,
    pub defend: f64,
}

/// The fit after each iteration.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fit {
    pub epochs: usize,
    pub final_epochs: usize,
    pub lr_start: f64,
    pub lr_end: f64,
    pub batch: usize,
}

/// A training job.
#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    pub seed: u32,
    /// The input groups and hidden widths.
    pub shape: Shape,
    /// DAgger iterations (the first is driven by the teacher).
    pub iterations: usize,
    /// Runs per iteration.
    pub runs: usize,
    /// Laps per run.
    pub laps: u32,
    pub training_cars: TrainingCars,
    pub tracks: TrainingTracks,
    /// The share of runs that are races.
    pub race_share: f64,
    /// How many other cars a race run has, drawn between these.
    pub race_cars: (u32, u32),
    /// Noise on the controls and steering kicks in some runs.
    pub noise: bool,
    pub kicks: bool,
    pub manners: Manners,
    pub fit: Fit,
    /// A sample is kept every this many steps (not a setting of the lab: 6).
    pub record_every: u64,
    /// Worker threads for the runs (the result does not depend on it).
    pub threads: usize,
}

/// Why a configuration is refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// JSON pointer to the setting.
    pub setting: String,
    pub message: String,
}

impl Refusal {
    fn at(setting: &str, message: impl Into<String>) -> Refusal {
        Refusal {
            setting: setting.to_string(),
            message: message.into(),
        }
    }
}

/// Keeps a share written in decimal at the value it reads as (a threshold of `1 - 0.7` is 0.3,
/// not 0.30000000000000004): rounded to 12 decimals.
pub(crate) fn tidy(x: f64) -> f64 {
    (x * 1e12).round() / 1e12
}

impl Config {
    /// The configuration of the committed weights
    /// (`schemas/examples/lab-train-config.committed.json`).
    pub fn standard() -> Config {
        Config {
            seed: SEED,
            shape: Shape::committed(),
            iterations: 14,
            runs: 48,
            laps: 3,
            training_cars: TrainingCars {
                reference: false,
                baselines: true,
                random_designs: 32,
                redraw: true,
            },
            tracks: TrainingTracks {
                public: vec![
                    "copper-quay".to_string(),
                    "hollow-ridge".to_string(),
                    "long-reach".to_string(),
                ],
                generated: 3,
            },
            race_share: 0.7,
            race_cars: (2, 4),
            noise: true,
            kicks: true,
            manners: Manners {
                push: 0.25,
                balanced: 0.3,
                save_tires: 0.25,
                defend: 0.2,
            },
            fit: Fit {
                epochs: 4,
                final_epochs: 6,
                lr_start: 2e-3,
                lr_end: 1e-4,
                batch: 256,
            },
            record_every: 6,
            threads: 4,
        }
    }

    /// A small run for tests of the training code itself: the committed run's settings, two
    /// iterations of four one-lap runs, a sample every 24 steps.
    pub fn quick(seed: u32) -> Config {
        Config {
            seed,
            iterations: 2,
            runs: 4,
            laps: 1,
            fit: Fit {
                epochs: 1,
                final_epochs: 1,
                lr_start: 2e-3,
                lr_end: 1e-3,
                batch: 64,
            },
            record_every: 24,
            threads: 2,
            ..Config::standard()
        }
    }

    /// Training laps the job costs: iterations x runs x laps.
    pub fn laps_cost(&self) -> u64 {
        self.iterations as u64 * self.runs as u64 * u64::from(self.laps)
    }

    /// The configuration in a JSON text (the schema's document).
    pub fn parse(text: &str) -> Result<Config, Refusal> {
        let v: Value = serde_json::from_str(text)
            .map_err(|e| Refusal::at("", format!("the configuration is not JSON: {e}")))?;
        Config::from_json(&v)
    }

    /// The configuration in the schema's document, checked against the schema and the
    /// parameter cap. Public track ids are checked against the tracks by [`Config::check_with`].
    pub fn from_json(v: &Value) -> Result<Config, Refusal> {
        let root = object(v, "")?;
        only(
            root,
            "",
            &[
                "seed",
                "hidden",
                "inputs",
                "iterations",
                "runs",
                "laps",
                "training_cars",
                "tracks",
                "race_share",
                "race_cars",
                "noise",
                "kicks",
                "manners",
                "fit",
            ],
        )?;
        let seed = int(need(root, "", "seed")?, "/seed", 0, u64::from(u32::MAX))?;

        let hidden_v = need(root, "", "hidden")?;
        let hidden_a = array(hidden_v, "/hidden")?;
        if hidden_a.is_empty() || hidden_a.len() > 2 {
            return Err(Refusal::at(
                "/hidden",
                format!("one or two hidden layers, got {}", hidden_a.len()),
            ));
        }
        let mut hidden = Vec::new();
        for (k, w) in hidden_a.iter().enumerate() {
            hidden.push(int(w, &format!("/hidden/{k}"), 4, 64)? as usize);
        }

        let inputs_a = array(need(root, "", "inputs")?, "/inputs")?;
        let mut groups: Vec<InputGroup> = Vec::new();
        for (k, g) in inputs_a.iter().enumerate() {
            let at = format!("/inputs/{k}");
            let name = g
                .as_str()
                .ok_or_else(|| Refusal::at(&at, "an input group is a string"))?;
            let group = InputGroup::parse(name).ok_or_else(|| {
                Refusal::at(
                    &at,
                    format!(
                        "unknown input group \"{}\"; the groups are {}",
                        clip(name),
                        InputGroup::ALL.map(InputGroup::as_str).join(", ")
                    ),
                )
            })?;
            if groups.contains(&group) {
                return Err(Refusal::at(
                    &at,
                    format!("the input group {name} is named twice"),
                ));
            }
            groups.push(group);
        }
        let shape = Shape::new(&groups, &hidden).map_err(|e| match e {
            ShapeError::Width(k, m) => Refusal::at(&format!("/hidden/{k}"), m),
            ShapeError::Group(m) => Refusal::at("/inputs", m),
            ShapeError::Layers(m) | ShapeError::Parameters(m) => Refusal::at("/hidden", m),
        })?;

        let iterations = int(need(root, "", "iterations")?, "/iterations", 1, 20)? as usize;
        let runs = int(need(root, "", "runs")?, "/runs", 4, 64)? as usize;
        let laps = int(need(root, "", "laps")?, "/laps", 1, 3)? as u32;

        let tc = object(need(root, "", "training_cars")?, "/training_cars")?;
        only(
            tc,
            "/training_cars",
            &["reference", "baselines", "random_designs", "redraw"],
        )?;
        let training_cars = TrainingCars {
            reference: boolean(
                need(tc, "/training_cars", "reference")?,
                "/training_cars/reference",
            )?,
            baselines: boolean(
                need(tc, "/training_cars", "baselines")?,
                "/training_cars/baselines",
            )?,
            random_designs: int(
                need(tc, "/training_cars", "random_designs")?,
                "/training_cars/random_designs",
                0,
                32,
            )? as u32,
            redraw: match tc.get("redraw") {
                None => false,
                Some(v) => boolean(v, "/training_cars/redraw")?,
            },
        };
        if !training_cars.reference && !training_cars.baselines && training_cars.random_designs == 0
        {
            return Err(Refusal::at(
                "/training_cars",
                "no training car: the reference design, the baseline entries or at least one random design",
            ));
        }
        if training_cars.redraw && training_cars.random_designs == 0 {
            return Err(Refusal::at(
                "/training_cars/redraw",
                "redraw draws the random designs afresh, so random_designs must be at least 1",
            ));
        }

        let tr = object(need(root, "", "tracks")?, "/tracks")?;
        only(tr, "/tracks", &["public", "generated"])?;
        let public_a = array(need(tr, "/tracks", "public")?, "/tracks/public")?;
        let mut public: Vec<String> = Vec::new();
        for (k, id) in public_a.iter().enumerate() {
            let at = format!("/tracks/public/{k}");
            let id = id
                .as_str()
                .ok_or_else(|| Refusal::at(&at, "a public track id is a string"))?;
            if id.is_empty() {
                return Err(Refusal::at(&at, "a public track id is not empty"));
            }
            if public.iter().any(|p| p == id) {
                return Err(Refusal::at(
                    &at,
                    format!("the public track {} is named twice", clip(id)),
                ));
            }
            public.push(id.to_string());
        }
        let generated = int(need(tr, "/tracks", "generated")?, "/tracks/generated", 0, 6)? as u32;
        if public.is_empty() && generated == 0 {
            return Err(Refusal::at(
                "/tracks",
                "at least one track in all: a public track or a generated one",
            ));
        }

        let race_share = number(need(root, "", "race_share")?, "/race_share", 0.0, 1.0)?;
        let race_cars = match root.get("race_cars") {
            None => (1, 4),
            Some(v) => {
                let rc = object(v, "/race_cars")?;
                only(rc, "/race_cars", &["min", "max"])?;
                let min = int(need(rc, "/race_cars", "min")?, "/race_cars/min", 1, 4)? as u32;
                let max = int(need(rc, "/race_cars", "max")?, "/race_cars/max", 1, 4)? as u32;
                if min > max {
                    return Err(Refusal::at(
                        "/race_cars",
                        format!("min ({min}) is more than max ({max})"),
                    ));
                }
                (min, max)
            }
        };
        let noise = match root.get("noise") {
            None => true,
            Some(v) => boolean(v, "/noise")?,
        };
        let kicks = match root.get("kicks") {
            None => true,
            Some(v) => boolean(v, "/kicks")?,
        };

        let m = object(need(root, "", "manners")?, "/manners")?;
        only(m, "/manners", &["push", "balanced", "save_tires", "defend"])?;
        let weight = |k: &str| -> Result<f64, Refusal> {
            number(need(m, "/manners", k)?, &format!("/manners/{k}"), 0.0, 1.0)
        };
        let manners = Manners {
            push: weight("push")?,
            balanced: weight("balanced")?,
            save_tires: weight("save_tires")?,
            defend: weight("defend")?,
        };
        if [
            manners.push,
            manners.balanced,
            manners.save_tires,
            manners.defend,
        ]
        .iter()
        .all(|w| *w <= 0.0)
        {
            return Err(Refusal::at(
                "/manners",
                "at least one manner has a weight above zero",
            ));
        }

        let f = object(need(root, "", "fit")?, "/fit")?;
        only(
            f,
            "/fit",
            &["epochs", "final_epochs", "lr_start", "lr_end", "batch"],
        )?;
        let fit = Fit {
            epochs: int(need(f, "/fit", "epochs")?, "/fit/epochs", 1, 8)? as usize,
            final_epochs: int(need(f, "/fit", "final_epochs")?, "/fit/final_epochs", 1, 12)?
                as usize,
            lr_start: number(need(f, "/fit", "lr_start")?, "/fit/lr_start", 0.00001, 0.01)?,
            lr_end: number(need(f, "/fit", "lr_end")?, "/fit/lr_end", 0.00001, 0.01)?,
            batch: int(need(f, "/fit", "batch")?, "/fit/batch", 32, 1024)? as usize,
        };

        Ok(Config {
            seed: seed as u32,
            shape,
            iterations,
            runs,
            laps,
            training_cars,
            tracks: TrainingTracks { public, generated },
            race_share,
            race_cars,
            noise,
            kicks,
            manners,
            fit,
            record_every: 6,
            threads: 1,
        })
    }

    /// Checks the public track ids against `resources` and puts them in its order.
    pub fn check_with(&mut self, resources: &Resources) -> Result<(), Refusal> {
        for (k, id) in self.tracks.public.iter().enumerate() {
            if !resources.public_tracks.iter().any(|(i, _)| i == id) {
                return Err(Refusal::at(
                    &format!("/tracks/public/{k}"),
                    format!(
                        "no public track {}; the public tracks are {}",
                        clip(id),
                        resources
                            .public_tracks
                            .iter()
                            .map(|(i, _)| i.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                ));
            }
        }
        let chosen = std::mem::take(&mut self.tracks.public);
        self.tracks.public = resources
            .public_tracks
            .iter()
            .filter(|(i, _)| chosen.contains(i))
            .map(|(i, _)| i.clone())
            .collect();
        Ok(())
    }

    /// The configuration as the schema's document (`redraw` only when set).
    pub fn to_json(&self) -> Value {
        let mut cars = json!({
            "reference": self.training_cars.reference,
            "baselines": self.training_cars.baselines,
            "random_designs": self.training_cars.random_designs,
        });
        if self.training_cars.redraw
            && let Some(o) = cars.as_object_mut()
        {
            o.insert("redraw".to_string(), Value::Bool(true));
        }
        json!({
            "seed": self.seed,
            "hidden": self.shape.hidden(),
            "inputs": self.shape.groups().iter().map(|g| g.as_str()).collect::<Vec<_>>(),
            "iterations": self.iterations,
            "runs": self.runs,
            "laps": self.laps,
            "training_cars": cars,
            "tracks": { "public": self.tracks.public, "generated": self.tracks.generated },
            "race_share": self.race_share,
            "race_cars": { "min": self.race_cars.0, "max": self.race_cars.1 },
            "noise": self.noise,
            "kicks": self.kicks,
            "manners": {
                "push": self.manners.push,
                "balanced": self.manners.balanced,
                "save_tires": self.manners.save_tires,
                "defend": self.manners.defend,
            },
            "fit": {
                "epochs": self.fit.epochs,
                "final_epochs": self.fit.final_epochs,
                "lr_start": self.fit.lr_start,
                "lr_end": self.fit.lr_end,
                "batch": self.fit.batch,
            },
        })
    }
}

fn clip(s: &str) -> String {
    s.chars().take(40).collect()
}

fn escape(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

fn object<'a>(v: &'a Value, at: &str) -> Result<&'a Map<String, Value>, Refusal> {
    v.as_object()
        .ok_or_else(|| Refusal::at(at, "must be an object"))
}

fn array<'a>(v: &'a Value, at: &str) -> Result<&'a Vec<Value>, Refusal> {
    v.as_array()
        .ok_or_else(|| Refusal::at(at, "must be an array"))
}

fn only(o: &Map<String, Value>, at: &str, keys: &[&str]) -> Result<(), Refusal> {
    // In key order (serde_json's map is ordered), so the refusal is the same every time.
    for k in o.keys() {
        if !keys.contains(&k.as_str()) {
            return Err(Refusal::at(
                &format!("{at}/{}", escape(k)),
                format!("{} is not a setting here", clip(k)),
            ));
        }
    }
    Ok(())
}

fn need<'a>(o: &'a Map<String, Value>, at: &str, key: &str) -> Result<&'a Value, Refusal> {
    o.get(key)
        .ok_or_else(|| Refusal::at(&format!("{at}/{key}"), "is required"))
}

fn int(v: &Value, at: &str, lo: u64, hi: u64) -> Result<u64, Refusal> {
    let bad = || Refusal::at(at, format!("must be an integer from {lo} to {hi}"));
    let n = v.as_number().ok_or_else(bad)?;
    if let Some(u) = n.as_u64() {
        return if (lo..=hi).contains(&u) {
            Ok(u)
        } else {
            Err(bad())
        };
    }
    // JSON Schema's integer is any number with no fraction (4.0 is 4).
    match n.as_f64() {
        Some(f) if f.fract() == 0.0 && f >= lo as f64 && f <= hi as f64 => Ok(f as u64),
        _ => Err(bad()),
    }
}

fn number(v: &Value, at: &str, lo: f64, hi: f64) -> Result<f64, Refusal> {
    match v.as_f64() {
        Some(x) if v.is_number() && x.is_finite() && x >= lo && x <= hi => Ok(x),
        _ => Err(Refusal::at(
            at,
            format!("must be a number from {lo} to {hi}"),
        )),
    }
}

fn boolean(v: &Value, at: &str) -> Result<bool, Refusal> {
    v.as_bool()
        .ok_or_else(|| Refusal::at(at, "must be true or false"))
}

/// What training reads: the ruleset, the public tracks (by id, in id order), the baseline
/// entries (in [`ENTRY_ORDER`], then any others by id) and the reference design.
#[derive(Debug, Clone, PartialEq)]
pub struct Resources {
    pub ruleset: Ruleset,
    pub public_tracks: Vec<(String, Track)>,
    pub entries: Vec<(String, Design)>,
    pub reference: Design,
}

/// The order of the baseline entries training picks from.
pub const ENTRY_ORDER: [&str; 4] = ["reference", "random", "optimizer-20", "optimizer-unlimited"];

fn bad(what: &str, err: impl std::fmt::Display) -> SimError {
    SimError::internal(format!("training resources: {what}: {err}"))
}

impl Resources {
    /// The data compiled into the simulator (`fixtures`).
    pub fn compiled() -> Result<Resources, SimError> {
        Ok(Resources {
            ruleset: fixtures::ruleset()?,
            public_tracks: fixtures::public_tracks()?,
            entries: fixtures::baseline_designs()?,
            reference: fixtures::reference()?,
        })
    }

    /// The data of the repository at `root`: `rules/gt3-v1.json`, `tracks/*.json`,
    /// `packages/baselines/entries/*.json`, `schemas/examples/design.reference.json`.
    pub fn from_repo(root: &Path) -> Result<Resources, SimError> {
        let read = |rel: &Path| -> Result<Value, SimError> {
            let path = root.join(rel);
            let text =
                std::fs::read_to_string(&path).map_err(|e| bad(&path.display().to_string(), e))?;
            serde_json::from_str(&text).map_err(|e| bad(&path.display().to_string(), e))
        };
        let ruleset: Ruleset = serde_json::from_value(read(Path::new("rules/gt3-v1.json"))?)
            .map_err(|e| bad("ruleset", e))?;
        let reference: Design =
            serde_json::from_value(read(Path::new("schemas/examples/design.reference.json"))?)
                .map_err(|e| bad("reference design", e))?;
        let json_files = |dir: &str| -> Result<Vec<std::path::PathBuf>, SimError> {
            let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(root.join(dir))
                .map_err(|e| bad(dir, e))?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|x| x == "json"))
                .collect();
            files.sort();
            Ok(files)
        };
        let mut public_tracks = Vec::new();
        for path in json_files("tracks")? {
            let v = read(&path)?;
            let id = v
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| bad(&path.display().to_string(), "no id"))?
                .to_string();
            let track: Track = serde_json::from_value(v).map_err(|e| bad(&id, e))?;
            public_tracks.push((id, track));
        }
        public_tracks.sort_by(|a, b| a.0.cmp(&b.0));
        let mut entries = Vec::new();
        for path in json_files("packages/baselines/entries")? {
            let v = read(&path)?;
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("entry")
                .to_string();
            let design: Design =
                serde_json::from_value(v.get("design").cloned().unwrap_or(Value::Null))
                    .map_err(|e| bad(&id, e))?;
            entries.push((id, design));
        }
        let rank = |id: &str| {
            ENTRY_ORDER
                .iter()
                .position(|e| *e == id)
                .unwrap_or(ENTRY_ORDER.len())
        };
        entries.sort_by(|a, b| rank(&a.0).cmp(&rank(&b.0)).then(a.0.cmp(&b.0)));
        Ok(Resources {
            ruleset,
            public_tracks,
            entries,
            reference,
        })
    }

    /// The baseline entry `id`'s design.
    pub fn entry(&self, id: &str) -> Option<&Design> {
        self.entries.iter().find(|(i, _)| i == id).map(|(_, d)| d)
    }
}
