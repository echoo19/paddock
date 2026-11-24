//! `validate_design`: structural checks, ranges from `ruleset.limits`, gear order, the cost
//! breakdown from `ruleset.costs`, mass against `ruleset.min_mass_kg`, and headline numbers.
//!
//! Everything numeric comes from the ruleset. Field names and allowed keys mirror
//! `schemas/design.schema.json`. Errors are reported in document order, each with a JSON pointer
//! into the design (empty for whole-design errors such as the budget cap).

use serde_json::{Map, Value};

use crate::car::CarSpec;
use crate::math::round_to;
use crate::{
    CostLine, CostReport, Derived, Design, Drivetrain, Range, Ruleset, SimError, TireCompound,
    TireWidth, ValidationError, ValidationErrorCode, ValidationResult,
};

/// Allowed keys of each design object, in schema order.
const TOP_KEYS: &[&str] = &[
    "ruleset",
    "chassis",
    "powertrain",
    "aero",
    "tires",
    "brakes",
    "cosmetic",
];
const CHASSIS_KEYS: &[&str] = &[
    "wheelbase_m",
    "track_width_m",
    "weight_dist_front_pct",
    "roll_stiffness_front_pct",
];
const POWERTRAIN_KEYS: &[&str] = &["engine_tier", "drivetrain", "gear_ratios", "final_drive"];
const AERO_KEYS: &[&str] = &["front_wing_pct", "rear_wing_pct"];
const TIRES_KEYS: &[&str] = &["compound", "width"];
const BRAKES_KEYS: &[&str] = &["size_tier", "bias_front_pct"];
const COSMETIC_KEYS: &[&str] = &[
    "name",
    "body_style",
    "primary_color",
    "secondary_color",
    "accent_color",
    "number",
];
const DRIVETRAINS: &[&str] = &["FWD", "RWD", "AWD"];
const COMPOUNDS: &[&str] = &["soft", "medium", "hard"];
const WIDTHS: &[&str] = &["narrow", "standard", "wide"];
const BODY_STYLES: &[&str] = &["open_wheel", "prototype", "wedge", "roadster"];

/// Costs and masses are compared unrounded with this tolerance, which only absorbs
/// floating-point noise in the sums (a design exactly at the cap or minimum mass passes).
const COMPARE_EPS: f64 = 1e-9;

/// Checks a design against a ruleset. Any JSON value is accepted as the design; problems with
/// it are reported in the result. Returns `invalid_ruleset` if the ruleset itself is unusable.
pub fn validate_design(design: &Value, ruleset: &Ruleset) -> Result<ValidationResult, SimError> {
    check_ruleset(ruleset)?;
    Ok(validate_checked(design, ruleset))
}

/// [`validate_design`] for a ruleset that already passed [`check_ruleset`].
pub(crate) fn validate_checked(design: &Value, ruleset: &Ruleset) -> ValidationResult {
    let mut c = Checker::default();
    let parsed = check_structure(design, ruleset, &mut c);
    let structural_ok = c.errors.is_empty();

    let (breakdown, exact_total) = cost_lines(&parsed, ruleset);
    let total = round_to(exact_total, 6);
    let cap = ruleset.budget_cap;
    // Compare the unrounded sum; the tolerance only absorbs floating-point noise.
    if exact_total > cap + COMPARE_EPS {
        let mut largest: Vec<&CostLine> = breakdown.iter().collect();
        largest.sort_by(|a, b| b.points.total_cmp(&a.points));
        let named: Vec<String> = largest
            .iter()
            .take(2)
            .map(|l| format!("{} {}", l.item, l.points))
            .collect();
        c.add(
            "",
            ValidationErrorCode::OverBudget,
            format!(
                "Design costs {} points, {} over the {cap} point cap. Largest lines: {}.",
                round_to(exact_total, 9),
                round_to(exact_total - cap, 9),
                named.join(", ")
            ),
        );
    }

    let mass = mass_of(&parsed, ruleset);
    if let Some(mass) = mass
        && mass < ruleset.min_mass_kg - COMPARE_EPS
    {
        c.add(
            "",
            ValidationErrorCode::UnderMinMass,
            format!(
                "Car mass is {} kg, {} kg under the {} kg minimum. Add mass with a longer \
                 wheelbase, a wider track, or heavier components.",
                round_to(mass, 3),
                round_to(ruleset.min_mass_kg - mass, 3),
                ruleset.min_mass_kg
            ),
        );
    }

    let derived = if structural_ok {
        serde_json::from_value::<Design>(design.clone())
            .ok()
            .map(|d| derived(&CarSpec::build(&d, ruleset)))
    } else {
        None
    };

    ValidationResult {
        valid: c.errors.is_empty(),
        errors: c.errors,
        cost: CostReport {
            total,
            cap,
            remaining: round_to(cap - total, 6),
            breakdown,
        },
        mass_kg: mass.map(|m| round_to(m, 3)),
        min_mass_kg: Some(ruleset.min_mass_kg),
        derived,
    }
}

fn derived(spec: &CarSpec) -> Derived {
    let peak_kw = spec.peak_power_w() / 1000.0;
    Derived {
        peak_power_kw: Some(round_to(peak_kw, 2)),
        power_to_weight_kw_per_tonne: Some(round_to(peak_kw / (spec.mass_kg / 1000.0), 2)),
        drag_area_m2: Some(round_to(spec.drag_area_m2, 4)),
        downforce_area_m2: Some(round_to(
            spec.lift_area_front_m2 + spec.lift_area_rear_m2,
            4,
        )),
        aero_balance_front_pct: Some(round_to(spec.aero_balance_front_pct(), 2)),
        theoretical_top_speed_kph: Some(round_to(spec.top_speed_ms() * 3.6, 2)),
    }
}

// ---------------------------------------------------------------------------------------------
// Structure and ranges
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
struct Checker {
    errors: Vec<ValidationError>,
}

impl Checker {
    fn add(&mut self, field: &str, code: ValidationErrorCode, message: String) {
        self.errors.push(ValidationError {
            field: field.to_owned(),
            code,
            message,
        });
    }

    /// The object at `obj[key]`, or `None` after recording why not.
    fn object<'a>(
        &mut self,
        obj: &'a Map<String, Value>,
        key: &str,
        base: &str,
        required: bool,
    ) -> Option<&'a Map<String, Value>> {
        let field = format!("{base}/{}", escape(key));
        match obj.get(key) {
            None => {
                if required {
                    self.add(
                        &field,
                        ValidationErrorCode::Missing,
                        format!("{key} is required."),
                    );
                }
                None
            }
            Some(Value::Object(map)) => Some(map),
            Some(other) => {
                self.add(
                    &field,
                    ValidationErrorCode::WrongType,
                    format!("{key} must be an object, got {}.", describe(other)),
                );
                None
            }
        }
    }

    fn unknown_keys(&mut self, obj: &Map<String, Value>, allowed: &[&str], base: &str) {
        for key in obj.keys() {
            if !allowed.contains(&key.as_str()) {
                self.add(
                    &format!("{base}/{}", escape(key)),
                    ValidationErrorCode::UnknownField,
                    format!(
                        "Unknown field \"{key}\". Allowed here: {}.",
                        allowed.join(", ")
                    ),
                );
            }
        }
    }

    /// A finite number in `range`. Returns the value only if it is fully valid.
    fn number(
        &mut self,
        obj: &Map<String, Value>,
        key: &str,
        base: &str,
        range: Range,
        unit: &str,
    ) -> Option<f64> {
        let field = format!("{base}/{key}");
        let value = self.present(obj, key, &field)?;
        let Some(v) = value
            .as_f64()
            .filter(|v| v.is_finite() && value.is_number())
        else {
            self.add(
                &field,
                ValidationErrorCode::WrongType,
                format!("{key} must be a number, got {}.", describe(value)),
            );
            return None;
        };
        self.in_range(&field, key, v, range, unit)
    }

    /// An integer (written without a fraction) in `range`.
    fn integer(
        &mut self,
        obj: &Map<String, Value>,
        key: &str,
        base: &str,
        range: Range,
    ) -> Option<f64> {
        let field = format!("{base}/{key}");
        let value = self.present(obj, key, &field)?;
        // JSON Schema integers: 3 and 3.0 are the same value; 2.5 is not an integer.
        let integral = value
            .as_f64()
            .filter(|v| value.is_number() && v.is_finite() && v.fract() == 0.0);
        let Some(v) = integral else {
            self.add(
                &field,
                ValidationErrorCode::WrongType,
                format!("{key} must be a whole number, got {}.", describe(value)),
            );
            return None;
        };
        self.in_range(&field, key, v, range, "")
    }

    fn in_range(
        &mut self,
        field: &str,
        key: &str,
        v: f64,
        range: Range,
        unit: &str,
    ) -> Option<f64> {
        let [lo, hi] = range;
        if v < lo || v > hi {
            let unit = if unit.is_empty() {
                String::new()
            } else {
                format!(" {unit}")
            };
            self.add(
                field,
                ValidationErrorCode::OutOfRange,
                format!("{key} must be between {lo} and {hi}{unit}, got {v}."),
            );
            return None;
        }
        Some(v)
    }

    fn choice<'a>(
        &mut self,
        obj: &'a Map<String, Value>,
        key: &str,
        base: &str,
        allowed: &[&str],
    ) -> Option<&'a str> {
        let field = format!("{base}/{key}");
        let value = self.present(obj, key, &field)?;
        let Some(s) = value.as_str() else {
            self.add(
                &field,
                ValidationErrorCode::WrongType,
                format!("{key} must be a string, got {}.", describe(value)),
            );
            return None;
        };
        if !allowed.contains(&s) {
            self.add(
                &field,
                ValidationErrorCode::NotAllowed,
                format!("{key} must be one of {}, got \"{s}\".", allowed.join(", ")),
            );
            return None;
        }
        Some(s)
    }

    fn present<'a>(
        &mut self,
        obj: &'a Map<String, Value>,
        key: &str,
        field: &str,
    ) -> Option<&'a Value> {
        let value = obj.get(key);
        if value.is_none() {
            self.add(
                field,
                ValidationErrorCode::Missing,
                format!("{key} is required."),
            );
        }
        value
    }
}

/// JSON pointer escaping for one reference token.
fn escape(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// Short description of a JSON value for messages, truncated so a huge value cannot flood them.
fn describe(value: &Value) -> String {
    let text = value.to_string();
    if text.chars().count() > 60 {
        let head: String = text.chars().take(57).collect();
        format!("{head}...")
    } else {
        text
    }
}

/// The parts of a design that passed their own checks.
#[derive(Default)]
struct Parsed {
    wheelbase: Option<f64>,
    track_width: Option<f64>,
    engine_tier: Option<usize>,
    drivetrain: Option<Drivetrain>,
    gear_count: Option<usize>,
    front_wing: Option<f64>,
    rear_wing: Option<f64>,
    compound: Option<TireCompound>,
    width: Option<TireWidth>,
    brake_tier: Option<usize>,
}

fn check_structure(design: &Value, ruleset: &Ruleset, c: &mut Checker) -> Parsed {
    let mut p = Parsed::default();
    let Some(root) = design.as_object() else {
        c.add(
            "",
            ValidationErrorCode::WrongType,
            format!(
                "The design must be a JSON object, got {}.",
                describe(design)
            ),
        );
        return p;
    };
    let limits = &ruleset.limits;
    c.unknown_keys(root, TOP_KEYS, "");

    match root.get("ruleset") {
        None => c.add(
            "/ruleset",
            ValidationErrorCode::Missing,
            format!("ruleset is required (\"{}\").", ruleset.id),
        ),
        Some(Value::String(id)) if *id == ruleset.id => {}
        Some(Value::String(id)) => c.add(
            "/ruleset",
            ValidationErrorCode::WrongRuleset,
            format!(
                "This design targets \"{id}\", but the ruleset is \"{}\".",
                ruleset.id
            ),
        ),
        Some(other) => c.add(
            "/ruleset",
            ValidationErrorCode::WrongType,
            format!("ruleset must be a string, got {}.", describe(other)),
        ),
    }

    if let Some(ch) = c.object(root, "chassis", "", true) {
        let base = "/chassis";
        c.unknown_keys(ch, CHASSIS_KEYS, base);
        p.wheelbase = c.number(ch, "wheelbase_m", base, limits.wheelbase_m, "m");
        p.track_width = c.number(ch, "track_width_m", base, limits.track_width_m, "m");
        c.number(
            ch,
            "weight_dist_front_pct",
            base,
            limits.weight_dist_front_pct,
            "%",
        );
        c.number(
            ch,
            "roll_stiffness_front_pct",
            base,
            limits.roll_stiffness_front_pct,
            "%",
        );
    }

    if let Some(pt) = c.object(root, "powertrain", "", true) {
        let base = "/powertrain";
        c.unknown_keys(pt, POWERTRAIN_KEYS, base);
        p.engine_tier = c
            .integer(pt, "engine_tier", base, limits.engine_tier)
            .map(tier_index);
        p.drivetrain = c
            .choice(pt, "drivetrain", base, DRIVETRAINS)
            .and_then(|s| match s {
                "FWD" => Some(Drivetrain::Fwd),
                "RWD" => Some(Drivetrain::Rwd),
                "AWD" => Some(Drivetrain::Awd),
                _ => None,
            });
        p.gear_count = check_gears(pt, ruleset, c);
        c.number(pt, "final_drive", base, limits.final_drive, "");
    }

    if let Some(aero) = c.object(root, "aero", "", true) {
        let base = "/aero";
        c.unknown_keys(aero, AERO_KEYS, base);
        p.front_wing = c.number(aero, "front_wing_pct", base, limits.front_wing_pct, "%");
        p.rear_wing = c.number(aero, "rear_wing_pct", base, limits.rear_wing_pct, "%");
    }

    if let Some(tires) = c.object(root, "tires", "", true) {
        let base = "/tires";
        c.unknown_keys(tires, TIRES_KEYS, base);
        p.compound = c
            .choice(tires, "compound", base, COMPOUNDS)
            .and_then(|s| match s {
                "soft" => Some(TireCompound::Soft),
                "medium" => Some(TireCompound::Medium),
                "hard" => Some(TireCompound::Hard),
                _ => None,
            });
        p.width = c
            .choice(tires, "width", base, WIDTHS)
            .and_then(|s| match s {
                "narrow" => Some(TireWidth::Narrow),
                "standard" => Some(TireWidth::Standard),
                "wide" => Some(TireWidth::Wide),
                _ => None,
            });
    }

    if let Some(brakes) = c.object(root, "brakes", "", true) {
        let base = "/brakes";
        c.unknown_keys(brakes, BRAKES_KEYS, base);
        p.brake_tier = c
            .integer(brakes, "size_tier", base, limits.brake_tier)
            .map(tier_index);
        c.number(
            brakes,
            "bias_front_pct",
            base,
            limits.brake_bias_front_pct,
            "%",
        );
    }

    if let Some(cosmetic) = c.object(root, "cosmetic", "", false) {
        check_cosmetic(cosmetic, c);
    }
    p
}

/// Engine and brake tiers are 1-based in designs and 0-based in the ruleset arrays. The range
/// check already passed and `check_ruleset` keeps tier limits inside the arrays.
fn tier_index(tier: f64) -> usize {
    (tier as usize).saturating_sub(1)
}

fn check_gears(pt: &Map<String, Value>, ruleset: &Ruleset, c: &mut Checker) -> Option<usize> {
    let field = "/powertrain/gear_ratios";
    let value = c.present(pt, "gear_ratios", field)?;
    let Some(items) = value.as_array() else {
        c.add(
            field,
            ValidationErrorCode::WrongType,
            format!(
                "gear_ratios must be an array of numbers, first gear first, got {}.",
                describe(value)
            ),
        );
        return None;
    };
    let mut ok = true;
    let [min_count, max_count] = ruleset.limits.gear_count;
    let count = items.len() as f64;
    if count < min_count || count > max_count {
        c.add(
            field,
            ValidationErrorCode::OutOfRange,
            format!(
                "gear_ratios must have {min_count} to {max_count} gears, got {}.",
                items.len()
            ),
        );
        ok = false;
    }
    let [lo, hi] = ruleset.limits.gear_ratio;
    let mut previous: Option<f64> = None;
    for (index, item) in items.iter().enumerate() {
        let gear = index + 1;
        let f = format!("{field}/{index}");
        let Some(ratio) = item.as_f64().filter(|r| r.is_finite()) else {
            c.add(
                &f,
                ValidationErrorCode::WrongType,
                format!("gear {gear} must be a number, got {}.", describe(item)),
            );
            ok = false;
            previous = None;
            continue;
        };
        if ratio < lo || ratio > hi {
            c.add(
                &f,
                ValidationErrorCode::OutOfRange,
                format!("gear {gear} ratio must be between {lo} and {hi}, got {ratio}."),
            );
            ok = false;
        }
        if let Some(prev) = previous
            && ratio >= prev
        {
            c.add(
                &f,
                ValidationErrorCode::GearOrder,
                format!(
                    "gear_ratios must be strictly descending: gear {gear} ({ratio}) is not lower \
                     than gear {index} ({prev})."
                ),
            );
            ok = false;
        }
        previous = Some(ratio);
    }
    ok.then_some(items.len())
}

fn check_cosmetic(cosmetic: &Map<String, Value>, c: &mut Checker) {
    let base = "/cosmetic";
    c.unknown_keys(cosmetic, COSMETIC_KEYS, base);
    for (key, value) in cosmetic {
        let field = format!("{base}/{}", escape(key));
        match key.as_str() {
            "name" => match value.as_str() {
                None => c.add(
                    &field,
                    ValidationErrorCode::WrongType,
                    format!("name must be a string, got {}.", describe(value)),
                ),
                Some(name) => {
                    let len = name.chars().count();
                    if !(1..=40).contains(&len) {
                        c.add(
                            &field,
                            ValidationErrorCode::OutOfRange,
                            format!("name must be 1 to 40 characters long, got {len}."),
                        );
                    }
                }
            },
            "body_style" => {
                c.choice(cosmetic, key, base, BODY_STYLES);
            }
            "primary_color" | "secondary_color" | "accent_color" => match value.as_str() {
                None => c.add(
                    &field,
                    ValidationErrorCode::WrongType,
                    format!("{key} must be a string, got {}.", describe(value)),
                ),
                Some(color) if !is_hex_color(color) => c.add(
                    &field,
                    ValidationErrorCode::NotAllowed,
                    format!(
                        "{key} must be a hex color like #22d3ee, got {}.",
                        describe(value)
                    ),
                ),
                Some(_) => {}
            },
            "number" => {
                c.integer(cosmetic, key, base, [0.0, 99.0]);
            }
            _ => {}
        }
    }
}

fn is_hex_color(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 7
        && bytes.first() == Some(&b'#')
        && bytes.iter().skip(1).all(u8::is_ascii_hexdigit)
}

// ---------------------------------------------------------------------------------------------
// Cost and mass
// ---------------------------------------------------------------------------------------------

fn drivetrain_name(d: Drivetrain) -> &'static str {
    match d {
        Drivetrain::Fwd => "FWD",
        Drivetrain::Rwd => "RWD",
        Drivetrain::Awd => "AWD",
    }
}

fn compound_name(c: TireCompound) -> &'static str {
    match c {
        TireCompound::Soft => "soft",
        TireCompound::Medium => "medium",
        TireCompound::Hard => "hard",
    }
}

fn width_name(w: TireWidth) -> &'static str {
    match w {
        TireWidth::Narrow => "narrow",
        TireWidth::Standard => "standard",
        TireWidth::Wide => "wide",
    }
}

/// The cost lines (points rounded to 1e-6 for reporting) and the unrounded total.
fn cost_lines(p: &Parsed, ruleset: &Ruleset) -> (Vec<CostLine>, f64) {
    let k = &ruleset.costs;
    let mut lines = Vec::new();
    let mut exact = 0.0;
    let mut add = |item: &str, choice: String, points: Option<f64>| {
        if let Some(points) = points {
            exact += points;
            lines.push(CostLine {
                item: item.to_owned(),
                choice,
                points: round_to(points, 6),
            });
        }
    };
    if let Some(tier) = p.engine_tier {
        add(
            "engine_tier",
            (tier + 1).to_string(),
            k.engine_tier.get(tier).copied(),
        );
    }
    if let Some(d) = p.drivetrain {
        add(
            "drivetrain",
            drivetrain_name(d).to_owned(),
            Some(*k.drivetrain.get(d)),
        );
    }
    if let Some(compound) = p.compound {
        add(
            "tire_compound",
            compound_name(compound).to_owned(),
            Some(*k.tire_compound.get(compound)),
        );
    }
    if let Some(width) = p.width {
        add(
            "tire_width",
            width_name(width).to_owned(),
            Some(*k.tire_width.get(width)),
        );
    }
    if let Some(tier) = p.brake_tier {
        add(
            "brake_tier",
            (tier + 1).to_string(),
            k.brake_tier.get(tier).copied(),
        );
    }
    if let Some(fw) = p.front_wing {
        add(
            "front_wing",
            fw.to_string(),
            Some(fw * k.front_wing_per_pct),
        );
    }
    if let Some(rw) = p.rear_wing {
        add("rear_wing", rw.to_string(), Some(rw * k.rear_wing_per_pct));
    }
    (lines, exact)
}

fn mass_of(p: &Parsed, ruleset: &Ruleset) -> Option<f64> {
    let c = &ruleset.components;
    let engine = c.engines.get(p.engine_tier?)?;
    let brake = c.brakes.get(p.brake_tier?)?;
    Some(
        c.chassis.base_mass_kg
            + p.wheelbase? * c.chassis.mass_per_m_wheelbase_kg
            + p.track_width? * c.chassis.mass_per_m_track_width_kg
            + engine.mass_kg
            + c.drivetrains.get(p.drivetrain?).mass_kg
            + c.tire_widths.get(p.width?).mass_kg
            + brake.mass_kg
            + p.gear_count? as f64 * c.gearbox.mass_per_gear_kg,
    )
}

// ---------------------------------------------------------------------------------------------
// Ruleset sanity
// ---------------------------------------------------------------------------------------------

/// Most points an engine's torque curve may have.
pub const MAX_TORQUE_POINTS: usize = 64;

/// Largest magnitude accepted for any ruleset number. Keeps every physics product finite.
const RULESET_MAX_ABS: f64 = 1e6;

/// Checks that a ruleset that parsed is also usable: ranges are ordered, tiers line up with
/// their arrays, every physical constant is finite and in its physical domain. Returns
/// `invalid_ruleset` naming every problem.
pub fn check_ruleset(ruleset: &Ruleset) -> Result<(), SimError> {
    let mut problems: Vec<String> = Vec::new();
    let mut num = |name: &str, v: f64, lo: f64, lo_inclusive: bool, hi: f64| {
        let low_ok = if lo_inclusive { v >= lo } else { v > lo };
        if !(v.is_finite() && low_ok && v <= hi && v.abs() <= RULESET_MAX_ABS) {
            let bound = if lo_inclusive { ">=" } else { ">" };
            problems.push(format!("{name} must be {bound} {lo} and <= {hi}, got {v}."));
        }
    };
    let big = RULESET_MAX_ABS;

    let id_ok = !ruleset.id.is_empty()
        && ruleset
            .id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let mut structural: Vec<String> = Vec::new();
    if !id_ok {
        structural.push(format!("id must match ^[a-z0-9-]+$, got {:?}.", ruleset.id));
    }
    if ruleset.version < 1 {
        structural.push("version must be at least 1.".to_owned());
    }
    num("budget_cap", ruleset.budget_cap, 0.0, false, big);
    num("min_mass_kg", ruleset.min_mass_kg, 0.0, false, big);

    let l = &ruleset.limits;
    let ranges: [(&str, Range, f64, bool, f64, bool); 12] = [
        ("wheelbase_m", l.wheelbase_m, 0.0, false, 20.0, false),
        ("track_width_m", l.track_width_m, 0.0, false, 20.0, false),
        (
            "weight_dist_front_pct",
            l.weight_dist_front_pct,
            0.0,
            false,
            100.0,
            false,
        ),
        (
            "roll_stiffness_front_pct",
            l.roll_stiffness_front_pct,
            0.0,
            true,
            100.0,
            false,
        ),
        ("engine_tier", l.engine_tier, 1.0, true, 5.0, true),
        ("gear_count", l.gear_count, 1.0, true, 20.0, true),
        ("gear_ratio", l.gear_ratio, 0.1, true, 10.0, false),
        ("final_drive", l.final_drive, 0.5, true, 20.0, false),
        ("front_wing_pct", l.front_wing_pct, 0.0, true, 100.0, false),
        ("rear_wing_pct", l.rear_wing_pct, 0.0, true, 100.0, false),
        ("brake_tier", l.brake_tier, 1.0, true, 3.0, true),
        (
            "brake_bias_front_pct",
            l.brake_bias_front_pct,
            0.0,
            true,
            100.0,
            false,
        ),
    ];
    for (name, [lo, hi], min, min_inclusive, max, integral) in ranges {
        let low_ok = if min_inclusive { lo >= min } else { lo > min };
        let integral_ok = !integral || (lo.fract() == 0.0 && hi.fract() == 0.0);
        if !(lo.is_finite() && hi.is_finite() && lo <= hi && low_ok && hi <= max && integral_ok) {
            let whole = if integral { "whole numbers " } else { "" };
            structural.push(format!(
                "limits.{name} must be an ordered range of {whole}inside {min}..={max}, got [{lo}, {hi}]."
            ));
        }
    }
    // A weight split of 100% would put the CG on an axle; keep it strictly inside.
    if l.weight_dist_front_pct[1] >= 100.0 {
        structural.push("limits.weight_dist_front_pct must stay below 100.".to_owned());
    }

    let k = &ruleset.costs;
    for (i, v) in k.engine_tier.iter().enumerate() {
        num(&format!("costs.engine_tier[{i}]"), *v, 0.0, true, big);
    }
    for (i, v) in k.brake_tier.iter().enumerate() {
        num(&format!("costs.brake_tier[{i}]"), *v, 0.0, true, big);
    }
    for (name, v) in [
        ("costs.drivetrain.FWD", k.drivetrain.fwd),
        ("costs.drivetrain.RWD", k.drivetrain.rwd),
        ("costs.drivetrain.AWD", k.drivetrain.awd),
        ("costs.tire_compound.soft", k.tire_compound.soft),
        ("costs.tire_compound.medium", k.tire_compound.medium),
        ("costs.tire_compound.hard", k.tire_compound.hard),
        ("costs.tire_width.narrow", k.tire_width.narrow),
        ("costs.tire_width.standard", k.tire_width.standard),
        ("costs.tire_width.wide", k.tire_width.wide),
        ("costs.front_wing_per_pct", k.front_wing_per_pct),
        ("costs.rear_wing_per_pct", k.rear_wing_per_pct),
    ] {
        num(name, v, 0.0, true, big);
    }

    let c = &ruleset.components;
    num(
        "components.environment.gravity_ms2",
        c.environment.gravity_ms2,
        0.0,
        false,
        1000.0,
    );
    num(
        "components.environment.air_density_kgm3",
        c.environment.air_density_kgm3,
        0.0,
        false,
        1000.0,
    );
    let ch = &c.chassis;
    num(
        "components.chassis.base_mass_kg",
        ch.base_mass_kg,
        0.0,
        false,
        big,
    );
    num(
        "components.chassis.mass_per_m_wheelbase_kg",
        ch.mass_per_m_wheelbase_kg,
        0.0,
        true,
        big,
    );
    num(
        "components.chassis.mass_per_m_track_width_kg",
        ch.mass_per_m_track_width_kg,
        0.0,
        true,
        big,
    );
    num(
        "components.chassis.cg_height_m",
        ch.cg_height_m,
        0.0,
        false,
        10.0,
    );
    num(
        "components.chassis.wheel_radius_m",
        ch.wheel_radius_m,
        0.1,
        true,
        1.0,
    );
    num(
        "components.chassis.yaw_inertia_factor",
        ch.yaw_inertia_factor,
        0.0,
        false,
        100.0,
    );
    num(
        "components.chassis.max_steer_rad",
        ch.max_steer_rad,
        0.0,
        false,
        1.0,
    );
    num(
        "components.chassis.load_transfer_time_s",
        ch.load_transfer_time_s,
        0.02,
        true,
        1.0,
    );
    num(
        "components.environment.off_track_grip_scale",
        c.environment.off_track_grip_scale,
        0.0,
        false,
        1.0,
    );
    num(
        "components.environment.off_track_drag_n_per_ms",
        c.environment.off_track_drag_n_per_ms,
        0.0,
        true,
        1000.0,
    );
    num(
        "components.environment.off_track_drag_max_g",
        c.environment.off_track_drag_max_g,
        0.0,
        false,
        10.0,
    );
    num(
        "components.environment.track_limits_penalty_s",
        c.environment.track_limits_penalty_s,
        0.0,
        true,
        60.0,
    );
    num(
        "components.tire_model.slide_onset_band",
        c.tire_model.slide_onset_band,
        0.05,
        true,
        1.0,
    );

    for (i, e) in c.engines.iter().enumerate() {
        let p = format!("components.engines[{i}]");
        if usize::from(e.tier) != i + 1 {
            structural.push(format!("{p} is tier {}, expected {}.", e.tier, i + 1));
        }
        num(&format!("{p}.mass_kg"), e.mass_kg, 0.0, false, big);
        num(&format!("{p}.idle_rpm"), e.idle_rpm, 0.0, false, 1e5);
        num(&format!("{p}.redline_rpm"), e.redline_rpm, 0.0, false, 1e5);
        if e.idle_rpm >= e.redline_rpm {
            structural.push(format!("{p}.idle_rpm must be below redline_rpm."));
        }
        if e.torque_curve.len() < 2 || e.torque_curve.len() > MAX_TORQUE_POINTS {
            structural.push(format!(
                "{p}.torque_curve needs 2 to {MAX_TORQUE_POINTS} points, has {}.",
                e.torque_curve.len()
            ));
        }
        let mut prev_rpm: Option<f64> = None;
        for (j, [rpm, torque]) in e.torque_curve.iter().enumerate() {
            num(&format!("{p}.torque_curve[{j}] rpm"), *rpm, 0.0, true, 1e5);
            num(
                &format!("{p}.torque_curve[{j}] torque"),
                *torque,
                0.0,
                true,
                1e5,
            );
            if let Some(prev) = prev_rpm
                && *rpm <= prev
            {
                structural.push(format!(
                    "{p}.torque_curve rpm must strictly ascend, point {j} does not."
                ));
            }
            prev_rpm = Some(*rpm);
        }
    }

    num(
        "components.gearbox.shift_time_s",
        c.gearbox.shift_time_s,
        0.0,
        true,
        10.0,
    );
    num(
        "components.gearbox.mass_per_gear_kg",
        c.gearbox.mass_per_gear_kg,
        0.0,
        true,
        big,
    );
    for (name, d) in [
        ("FWD", &c.drivetrains.fwd),
        ("RWD", &c.drivetrains.rwd),
        ("AWD", &c.drivetrains.awd),
    ] {
        let p = format!("components.drivetrains.{name}");
        num(&format!("{p}.mass_kg"), d.mass_kg, 0.0, true, big);
        num(&format!("{p}.efficiency"), d.efficiency, 0.0, false, 1.0);
        num(
            &format!("{p}.front_torque_pct"),
            d.front_torque_pct,
            0.0,
            true,
            100.0,
        );
    }
    for (name, t) in [
        ("soft", &c.tire_compounds.soft),
        ("medium", &c.tire_compounds.medium),
        ("hard", &c.tire_compounds.hard),
    ] {
        let p = format!("components.tire_compounds.{name}");
        num(&format!("{p}.mu_peak"), t.mu_peak, 0.0, false, 10.0);
        num(&format!("{p}.wear_rate"), t.wear_rate, 0.0, true, big);
        num(
            &format!("{p}.grip_loss_at_full_wear"),
            t.grip_loss_at_full_wear,
            0.0,
            true,
            1.0,
        );
    }
    for (name, w) in [
        ("narrow", &c.tire_widths.narrow),
        ("standard", &c.tire_widths.standard),
        ("wide", &c.tire_widths.wide),
    ] {
        let p = format!("components.tire_widths.{name}");
        num(&format!("{p}.width_m"), w.width_m, 0.0, false, 10.0);
        num(&format!("{p}.mu_scale"), w.mu_scale, 0.0, false, 10.0);
        num(
            &format!("{p}.nominal_load_n"),
            w.nominal_load_n,
            0.0,
            false,
            big,
        );
        num(
            &format!("{p}.load_sensitivity"),
            w.load_sensitivity,
            0.0,
            true,
            10.0,
        );
        num(&format!("{p}.mass_kg"), w.mass_kg, 0.0, true, big);
        num(&format!("{p}.cd_a"), w.cd_a, 0.0, true, 5.0);
    }
    let tm = &c.tire_model;
    num(
        "components.tire_model.peak_slip_angle_rad",
        tm.peak_slip_angle_rad,
        0.0,
        false,
        0.5,
    );
    num(
        "components.tire_model.sliding_mu_ratio",
        tm.sliding_mu_ratio,
        0.0,
        false,
        1.0,
    );
    if tm.sliding_mu_ratio >= 1.0 {
        structural.push("components.tire_model.sliding_mu_ratio must be below 1.".to_owned());
    }
    num(
        "components.tire_model.peak_slip_ratio",
        tm.peak_slip_ratio,
        0.0,
        false,
        1.0,
    );
    num(
        "components.tire_model.load_factor_floor",
        tm.load_factor_floor,
        0.0,
        false,
        1.0,
    );
    for (i, b) in c.brakes.iter().enumerate() {
        let p = format!("components.brakes[{i}]");
        if usize::from(b.tier) != i + 1 {
            structural.push(format!("{p} is tier {}, expected {}.", b.tier, i + 1));
        }
        num(&format!("{p}.mass_kg"), b.mass_kg, 0.0, true, big);
        num(&format!("{p}.max_force_n"), b.max_force_n, 0.0, false, big);
    }
    let a = &c.aero;
    num("components.aero.body_cd_a", a.body_cd_a, 0.0, false, 10.0);
    for (name, v) in [
        ("body_cl_a", a.body_cl_a),
        ("body_cd_a_per_m_track_width", a.body_cd_a_per_m_track_width),
        ("front_wing_cl_a_max", a.front_wing_cl_a_max),
        ("front_wing_cd_a_max", a.front_wing_cd_a_max),
        ("rear_wing_cl_a_max", a.rear_wing_cl_a_max),
        ("rear_wing_cd_a_max", a.rear_wing_cd_a_max),
    ] {
        num(&format!("components.aero.{name}"), v, 0.0, true, 10.0);
    }
    num(
        "components.aero.body_cop_front_pct",
        a.body_cop_front_pct,
        0.0,
        true,
        100.0,
    );

    if let Some(r) = &c.racing {
        for (name, v, lo, hi) in [
            ("front_overhang_m", r.front_overhang_m, 0.0, 3.0),
            ("rear_overhang_m", r.rear_overhang_m, 0.0, 3.0),
            ("contact_restitution", r.contact_restitution, 0.0, 1.0),
            ("contact_friction", r.contact_friction, 0.0, 2.0),
            (
                "slipstream_drag_reduction",
                r.slipstream_drag_reduction,
                0.0,
                0.9,
            ),
            (
                "slipstream_downforce_loss",
                r.slipstream_downforce_loss,
                0.0,
                0.9,
            ),
            ("slipstream_range_m", r.slipstream_range_m, 0.0, 200.0),
            ("slipstream_half_width", r.slipstream_half_width, 0.0, 5.0),
            ("start_reaction_min_s", r.start_reaction_min_s, 0.0, 2.0),
            (
                "start_reaction_spread_s",
                r.start_reaction_spread_s,
                0.0,
                2.0,
            ),
        ] {
            num(&format!("components.racing.{name}"), v, lo, true, hi);
        }
    }

    structural.extend(problems);
    if structural.is_empty() {
        Ok(())
    } else {
        Err(SimError::invalid_ruleset(format!(
            "Invalid ruleset {}: {}",
            ruleset.id,
            structural.join(" ")
        )))
    }
}

/// The first error of an invalid design as one line: `"<field>: <message>"`.
pub(crate) fn first_error_message(result: &ValidationResult) -> Option<String> {
    result.errors.first().map(|e| {
        if e.field.is_empty() {
            e.message.clone()
        } else {
            format!("{}: {}", e.field, e.message)
        }
    })
}
