//! What training and the gate measure on: the ruleset, the public tracks, the reference design,
//! the baseline entries, legal designs drawn at random, and the gate's spread of designs.

use serde_json::{Value, json};

use crate::rng::Rng;
use crate::{CarSpec, Design, Ruleset, SimError, Track};

const RULES: &str = include_str!("../../../../../rules/gt3-v1.json");
const REFERENCE: &str = include_str!("../../../../../schemas/examples/design.reference.json");
const TRACKS: [&str; 3] = [
    include_str!("../../../../../tracks/copper-quay.json"),
    include_str!("../../../../../tracks/hollow-ridge.json"),
    include_str!("../../../../../tracks/long-reach.json"),
];
/// The baseline entries (`packages/baselines/entries`), by id.
const ENTRIES: [(&str, &str); 4] = [
    (
        "reference",
        include_str!("../../../../../packages/baselines/entries/reference.json"),
    ),
    (
        "random",
        include_str!("../../../../../packages/baselines/entries/random.json"),
    ),
    (
        "optimizer-20",
        include_str!("../../../../../packages/baselines/entries/optimizer-20.json"),
    ),
    (
        "optimizer-unlimited",
        include_str!("../../../../../packages/baselines/entries/optimizer-unlimited.json"),
    ),
];

fn bad(what: &str, err: impl std::fmt::Display) -> SimError {
    SimError::internal(format!("instinct fixtures: {what}: {err}"))
}

/// The GT3 v1 ruleset.
pub fn ruleset() -> Result<Ruleset, SimError> {
    serde_json::from_str(RULES).map_err(|e| bad("ruleset", e))
}

/// The public tracks, by id: Copper Quay, Hollow Ridge, Long Reach.
pub fn public_tracks() -> Result<Vec<(String, Track)>, SimError> {
    TRACKS
        .iter()
        .map(|text| {
            let v: Value = serde_json::from_str(text).map_err(|e| bad("track", e))?;
            let id = v
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("track")
                .to_string();
            let track: Track = serde_json::from_value(v).map_err(|e| bad("track", e))?;
            Ok((id, track))
        })
        .collect()
}

fn reference_value() -> Result<Value, SimError> {
    serde_json::from_str(REFERENCE).map_err(|e| bad("reference design", e))
}

/// The reference design.
pub fn reference() -> Result<Design, SimError> {
    serde_json::from_value(reference_value()?).map_err(|e| bad("reference design", e))
}

/// The baseline entries' designs, by entry id (`reference`, `random`, `optimizer-20`,
/// `optimizer-unlimited`).
pub fn baseline_designs() -> Result<Vec<(String, Design)>, SimError> {
    ENTRIES
        .iter()
        .map(|(id, text)| {
            let v: Value = serde_json::from_str(text).map_err(|e| bad(id, e))?;
            let d = v.get("design").cloned().unwrap_or(Value::Null);
            let design: Design = serde_json::from_value(d).map_err(|e| bad(id, e))?;
            Ok(((*id).to_string(), design))
        })
        .collect()
}

/// Whether `design` is legal under `rules` (it builds a car).
pub fn legal(design: &Design, rules: &Ruleset) -> bool {
    CarSpec::new(design, rules).is_ok()
}

/// Sets `design[group][field]` (both levels exist in the reference design).
fn set(design: &mut Value, group: &str, field: &str, value: Value) {
    if let Some(g) = design.get_mut(group).and_then(Value::as_object_mut) {
        g.insert(field.to_string(), value);
    }
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// A legal design drawn from `rng`: every chassis, aero and brake number uniform over most of
/// its legal range, every discrete choice uniform, four to six gears spaced geometrically from
/// a first gear of 2.4 to 3.6 to a top gear of 0.75 to 1.15, a final drive of 3.0 to 4.4.
/// Draws that are over the budget are drawn again; after 200 the reference is returned.
pub fn random_design(rng: &mut Rng, rules: &Ruleset) -> Result<Design, SimError> {
    let base = reference_value()?;
    for _ in 0..200 {
        let mut d = base.clone();
        set(
            &mut d,
            "chassis",
            "wheelbase_m",
            json!(round3(rng.range(2.35, 3.1))),
        );
        set(
            &mut d,
            "chassis",
            "track_width_m",
            json!(round3(rng.range(1.55, 2.0))),
        );
        set(
            &mut d,
            "chassis",
            "weight_dist_front_pct",
            json!(round3(rng.range(42.0, 58.0))),
        );
        set(
            &mut d,
            "chassis",
            "roll_stiffness_front_pct",
            json!(round3(rng.range(35.0, 65.0))),
        );
        set(&mut d, "powertrain", "engine_tier", json!(1 + rng.below(5)));
        let drive = ["RWD", "RWD", "AWD", "FWD"];
        set(
            &mut d,
            "powertrain",
            "drivetrain",
            json!(drive.get(rng.below(4) as usize).copied().unwrap_or("RWD")),
        );
        let gears = 4 + rng.below(3) as usize;
        let first = rng.range(2.4, 3.6);
        let top = rng.range(0.75, 1.15);
        let ratios: Vec<f64> = (0..gears)
            .map(|k| {
                let u = k as f64 / (gears - 1) as f64;
                round3(first * libm::pow(top / first, u))
            })
            .collect();
        set(&mut d, "powertrain", "gear_ratios", json!(ratios));
        set(
            &mut d,
            "powertrain",
            "final_drive",
            json!(round3(rng.range(3.0, 4.4))),
        );
        set(
            &mut d,
            "aero",
            "splitter_pct",
            json!(round3(rng.range(5.0, 95.0))),
        );
        set(
            &mut d,
            "aero",
            "rear_wing_pct",
            json!(round3(rng.range(5.0, 95.0))),
        );
        let compound = ["soft", "medium", "hard"];
        set(
            &mut d,
            "tires",
            "compound",
            json!(
                compound
                    .get(rng.below(3) as usize)
                    .copied()
                    .unwrap_or("medium")
            ),
        );
        let width = ["narrow", "standard", "wide"];
        set(
            &mut d,
            "tires",
            "width",
            json!(
                width
                    .get(rng.below(3) as usize)
                    .copied()
                    .unwrap_or("standard")
            ),
        );
        set(&mut d, "brakes", "size_tier", json!(1 + rng.below(3)));
        set(
            &mut d,
            "brakes",
            "bias_front_pct",
            json!(round3(rng.range(52.0, 72.0))),
        );
        let Ok(design) = serde_json::from_value::<Design>(d) else {
            continue;
        };
        if legal(&design, rules) {
            return Ok(design);
        }
    }
    reference()
}

/// A named change to the reference design: (group, field, value) triples.
type Variant<'a> = (&'a str, &'a [(&'a str, &'a str, Value)]);

/// The gate's spread of designs: the reference first, the four baseline entries, then legal
/// variants that move one or two choices each (engine, tires, drivetrain, aero, brakes,
/// chassis), none of them drawn the way training draws its designs.
pub fn gate_designs() -> Result<Vec<(String, Design)>, SimError> {
    let rules = ruleset()?;
    let base = reference_value()?;
    let mut out: Vec<(String, Design)> = vec![("reference".to_string(), reference()?)];
    for (id, d) in baseline_designs()? {
        if id != "reference" {
            out.push((format!("baseline-{id}"), d));
        }
    }
    let variants: [Variant; 10] = [
        ("tier1", &[("powertrain", "engine_tier", json!(1))]),
        (
            "tier5-hard",
            &[
                ("powertrain", "engine_tier", json!(5)),
                ("tires", "compound", json!("hard")),
            ],
        ),
        (
            "soft-wide",
            &[
                ("tires", "compound", json!("soft")),
                ("tires", "width", json!("wide")),
            ],
        ),
        (
            "hard-narrow",
            &[
                ("tires", "compound", json!("hard")),
                ("tires", "width", json!("narrow")),
            ],
        ),
        ("awd", &[("powertrain", "drivetrain", json!("AWD"))]),
        ("fwd", &[("powertrain", "drivetrain", json!("FWD"))]),
        (
            "low-drag",
            &[
                ("aero", "splitter_pct", json!(15)),
                ("aero", "rear_wing_pct", json!(20)),
            ],
        ),
        (
            "high-downforce",
            &[
                ("aero", "splitter_pct", json!(85)),
                ("aero", "rear_wing_pct", json!(90)),
            ],
        ),
        (
            "big-brakes-rear-bias",
            &[
                ("brakes", "size_tier", json!(3)),
                ("brakes", "bias_front_pct", json!(54)),
            ],
        ),
        (
            "long-narrow",
            &[
                ("chassis", "wheelbase_m", json!(3.05)),
                ("chassis", "track_width_m", json!(1.6)),
                ("chassis", "weight_dist_front_pct", json!(44)),
            ],
        ),
    ];
    for (name, changes) in variants {
        let mut d = base.clone();
        for (group, field, value) in changes {
            set(&mut d, group, field, value.clone());
        }
        let design: Design = serde_json::from_value(d).map_err(|e| bad(name, e))?;
        if legal(&design, &rules) {
            out.push((name.to_string(), design));
        }
    }
    Ok(out)
}
