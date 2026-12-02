//! `schemas/design.schema.json`

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Design {
    /// A plain string so a mismatch reaches `validate_design` as `wrong_ruleset`.
    pub ruleset: String,
    pub chassis: Chassis,
    pub powertrain: Powertrain,
    pub aero: Aero,
    pub tires: Tires,
    pub brakes: Brakes,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub cosmetic: Option<Cosmetic>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Chassis {
    pub wheelbase_m: f64,
    pub track_width_m: f64,
    pub weight_dist_front_pct: f64,
    pub roll_stiffness_front_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Powertrain {
    /// 1 (small) to 5 (large).
    #[serde(deserialize_with = "super::integral")]
    pub engine_tier: u8,
    pub drivetrain: Drivetrain,
    /// First gear first, strictly descending.
    pub gear_ratios: Vec<f64>,
    pub final_drive: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub enum Drivetrain {
    #[serde(rename = "FWD")]
    Fwd,
    #[serde(rename = "RWD")]
    Rwd,
    #[serde(rename = "AWD")]
    Awd,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Aero {
    pub splitter_pct: f64,
    pub rear_wing_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Tires {
    pub compound: TireCompound,
    pub width: TireWidth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum TireCompound {
    Soft,
    Medium,
    Hard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum TireWidth {
    Narrow,
    Standard,
    Wide,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Brakes {
    /// 1 (small) to 3 (large).
    #[serde(deserialize_with = "super::integral")]
    pub size_tier: u8,
    pub bias_front_pct: f64,
}

/// No effect on performance.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Cosmetic {
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub body_style: Option<BodyStyle>,
    /// `#rrggbb`
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub primary_color: Option<String>,
    /// `#rrggbb`
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub secondary_color: Option<String>,
    /// `#rrggbb`
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub accent_color: Option<String>,
    /// 0 to 99.
    #[serde(
        default,
        deserialize_with = "super::integral_opt",
        skip_serializing_if = "Option::is_none"
    )]
    pub number: Option<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(rename_all = "snake_case")]
pub enum BodyStyle {
    Coupe,
    Endurance,
    Wedge,
    Fastback,
}

json_object!(Design, Chassis, Powertrain, Aero, Tires, Brakes, Cosmetic);
json_string_enum!(Drivetrain, TireCompound, TireWidth, BodyStyle);
