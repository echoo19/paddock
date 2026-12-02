//! `schemas/ruleset.schema.json`

use serde::{Deserialize, Serialize};

use super::{Drivetrain, Point, TireCompound, TireWidth};

/// Inclusive `[min, max]`.
pub type Range = [f64; 2];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Ruleset {
    pub id: String,
    #[serde(deserialize_with = "super::integral")]
    pub version: u32,
    pub name: String,
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    /// Points.
    pub budget_cap: f64,
    pub min_mass_kg: f64,
    pub limits: Limits,
    pub costs: Costs,
    pub components: Components,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub wheelbase_m: Range,
    pub track_width_m: Range,
    pub weight_dist_front_pct: Range,
    pub roll_stiffness_front_pct: Range,
    pub engine_tier: Range,
    pub gear_count: Range,
    pub gear_ratio: Range,
    pub final_drive: Range,
    pub splitter_pct: Range,
    pub rear_wing_pct: Range,
    pub brake_tier: Range,
    pub brake_bias_front_pct: Range,
}

/// Points.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Costs {
    /// Index 0 is tier 1.
    pub engine_tier: [f64; 5],
    pub drivetrain: PerDrivetrain<f64>,
    pub tire_compound: PerCompound<f64>,
    pub tire_width: PerWidth<f64>,
    /// Index 0 is tier 1.
    pub brake_tier: [f64; 3],
    pub splitter_per_pct: f64,
    pub rear_wing_per_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct PerDrivetrain<T> {
    #[serde(rename = "FWD")]
    pub fwd: T,
    #[serde(rename = "RWD")]
    pub rwd: T,
    #[serde(rename = "AWD")]
    pub awd: T,
}

impl<T> PerDrivetrain<T> {
    pub fn get(&self, drivetrain: Drivetrain) -> &T {
        match drivetrain {
            Drivetrain::Fwd => &self.fwd,
            Drivetrain::Rwd => &self.rwd,
            Drivetrain::Awd => &self.awd,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct PerCompound<T> {
    pub soft: T,
    pub medium: T,
    pub hard: T,
}

impl<T> PerCompound<T> {
    pub fn get(&self, compound: TireCompound) -> &T {
        match compound {
            TireCompound::Soft => &self.soft,
            TireCompound::Medium => &self.medium,
            TireCompound::Hard => &self.hard,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct PerWidth<T> {
    pub narrow: T,
    pub standard: T,
    pub wide: T,
}

impl<T> PerWidth<T> {
    pub fn get(&self, width: TireWidth) -> &T {
        match width {
            TireWidth::Narrow => &self.narrow,
            TireWidth::Standard => &self.standard,
            TireWidth::Wide => &self.wide,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Components {
    pub environment: Environment,
    pub chassis: ChassisComponent,
    /// Index 0 is tier 1.
    pub engines: [Engine; 5],
    pub gearbox: Gearbox,
    pub drivetrains: PerDrivetrain<DrivetrainComponent>,
    pub tire_compounds: PerCompound<TireCompoundComponent>,
    pub tire_widths: PerWidth<TireWidthComponent>,
    pub tire_model: TireModel,
    /// Index 0 is tier 1.
    pub brakes: [BrakeComponent; 3],
    pub aero: AeroComponent,
    /// Absent means [`RacingComponent::DEFAULT`] (PHYSICS.md section 15).
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub racing: Option<RacingComponent>,
}

impl Components {
    pub fn racing(&self) -> RacingComponent {
        self.racing.clone().unwrap_or(RacingComponent::DEFAULT)
    }
}

/// Multi-car race numbers. PHYSICS.md section 15 has a table of what each field means.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RacingComponent {
    pub front_overhang_m: f64,
    pub rear_overhang_m: f64,
    pub contact_restitution: f64,
    pub contact_friction: f64,
    pub slipstream_drag_reduction: f64,
    pub slipstream_downforce_loss: f64,
    pub slipstream_range_m: f64,
    /// Wake half-width at the leader's tail, in leader body widths.
    pub slipstream_half_width: f64,
    pub start_reaction_min_s: f64,
    /// Uniform spread above the minimum, drawn from the seed.
    pub start_reaction_spread_s: f64,
}

impl RacingComponent {
    pub const DEFAULT: RacingComponent = RacingComponent {
        front_overhang_m: 0.9,
        rear_overhang_m: 0.6,
        contact_restitution: 0.2,
        contact_friction: 0.3,
        slipstream_drag_reduction: 0.3,
        slipstream_downforce_loss: 0.1,
        slipstream_range_m: 40.0,
        slipstream_half_width: 0.6,
        start_reaction_min_s: 0.2,
        start_reaction_spread_s: 0.25,
    };
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Environment {
    pub gravity_ms2: f64,
    pub air_density_kgm3: f64,
    /// Off-track tire friction multiplier.
    pub off_track_grip_scale: f64,
    /// Off-track rolling drag per tire, N per m/s of contact patch speed.
    pub off_track_drag_n_per_ms: f64,
    /// Cap on that drag, as a multiple of the tire's load.
    pub off_track_drag_max_g: f64,
    /// Per excursion, s.
    pub track_limits_penalty_s: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ChassisComponent {
    /// Tub, driver, and fixed parts.
    pub base_mass_kg: f64,
    pub mass_per_m_wheelbase_kg: f64,
    pub mass_per_m_track_width_kg: f64,
    pub cg_height_m: f64,
    pub wheel_radius_m: f64,
    /// Yaw inertia is this factor times mass times `(wheelbase^2 + track_width^2) / 12`.
    pub yaw_inertia_factor: f64,
    /// Front wheel angle at steer input 1, rad.
    pub max_steer_rad: f64,
    /// First-order lag from tire forces to load transfer, s.
    pub load_transfer_time_s: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Engine {
    #[serde(deserialize_with = "super::integral")]
    pub tier: u8,
    pub mass_kg: f64,
    pub idle_rpm: f64,
    pub redline_rpm: f64,
    /// `[rpm, torque_nm]` points, ascending rpm, linearly interpolated.
    pub torque_curve: Vec<Point>,
}

/// Every gear adds mass and every shift interrupts drive.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Gearbox {
    /// No drive torque during a shift, s.
    pub shift_time_s: f64,
    pub mass_per_gear_kg: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct DrivetrainComponent {
    pub mass_kg: f64,
    pub efficiency: f64,
    pub front_torque_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TireCompoundComponent {
    pub mu_peak: f64,
    pub wear_rate: f64,
    pub grip_loss_at_full_wear: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TireWidthComponent {
    pub width_m: f64,
    pub mu_scale: f64,
    /// Load on one tire at which mu equals `mu_peak * mu_scale`, N.
    pub nominal_load_n: f64,
    /// Fractional drop in mu per kN above `nominal_load_n` (rise below it).
    pub load_sensitivity: f64,
    /// Set of four.
    pub mass_kg: f64,
    /// Set of four, m^2.
    pub cd_a: f64,
}

/// Tire force curve shape, shared by every compound and width.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TireModel {
    /// rad.
    pub peak_slip_angle_rad: f64,
    /// Sliding mu over peak mu, in `(0, 1)`.
    pub sliding_mu_ratio: f64,
    /// Sets the sliding speed of a gripping tire.
    pub peak_slip_ratio: f64,
    pub load_factor_floor: f64,
    /// Demand above grip, as a fraction of grip, from peak force to fully sliding.
    pub slide_onset_band: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct BrakeComponent {
    #[serde(deserialize_with = "super::integral")]
    pub tier: u8,
    pub mass_kg: f64,
    pub max_force_n: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct AeroComponent {
    pub body_cd_a: f64,
    pub body_cl_a: f64,
    pub body_cd_a_per_m_track_width: f64,
    pub splitter_cl_a_max: f64,
    pub splitter_cd_a_max: f64,
    pub rear_wing_cl_a_max: f64,
    pub rear_wing_cd_a_max: f64,
    pub body_cop_front_pct: f64,
}

json_object!(
    Ruleset,
    Limits,
    Costs,
    PerDrivetrain<T>,
    PerCompound<T>,
    PerWidth<T>,
    Components,
    Environment,
    ChassisComponent,
    Engine,
    Gearbox,
    DrivetrainComponent,
    TireCompoundComponent,
    TireWidthComponent,
    TireModel,
    BrakeComponent,
    AeroComponent,
    RacingComponent,
);
