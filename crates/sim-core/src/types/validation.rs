//! `schemas/validation-result.schema.json`

use serde::{Deserialize, Serialize};

/// What `validate_design` returns.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ValidationResult {
    pub valid: bool,
    pub errors: Vec<ValidationError>,
    /// Present even when the design is invalid, as far as it could be computed.
    pub cost: CostReport,
    /// Total car mass. Absent if it could not be computed.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub mass_kg: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub min_mass_kg: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub derived: Option<Derived>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ValidationError {
    /// JSON pointer into the design, e.g. `/powertrain/gear_ratios/2`. Empty for whole-design
    /// errors such as the budget cap.
    pub field: String,
    pub code: ValidationErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum ValidationErrorCode {
    Missing,
    WrongType,
    OutOfRange,
    NotAllowed,
    UnknownField,
    GearOrder,
    OverBudget,
    UnderMinMass,
    WrongRuleset,
    SanityLimit,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct CostReport {
    pub total: f64,
    pub cap: f64,
    pub remaining: f64,
    pub breakdown: Vec<CostLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct CostLine {
    /// Cost table line, e.g. `engine_tier`.
    pub item: String,
    /// The value chosen, as text.
    pub choice: String,
    pub points: f64,
}

/// Headline numbers computed from the design.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Derived {
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub peak_power_kw: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub power_to_weight_kw_per_tonne: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub drag_area_m2: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub downforce_area_m2: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub aero_balance_front_pct: Option<f64>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub theoretical_top_speed_kph: Option<f64>,
}

json_object!(
    ValidationResult,
    ValidationError,
    CostReport,
    CostLine,
    Derived
);
json_string_enum!(ValidationErrorCode);
