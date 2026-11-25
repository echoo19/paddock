//! `schemas/ruleset.schema.json`

use serde::{Deserialize, Serialize};

use super::{Drivetrain, Point, TireCompound, TireWidth};

/// An inclusive `[min, max]` range.
pub type Range = [f64; 2];

/// A versioned ruleset: hard limits, budget costs, and component physics.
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
    /// Maximum total cost in points.
    pub budget_cap: f64,
    /// Cars lighter than this are rejected.
    pub min_mass_kg: f64,
    pub limits: Limits,
    pub costs: Costs,
    pub components: Components,
}

/// Hard parameter ranges, `[min, max]` inclusive.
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
    pub front_wing_pct: Range,
    pub rear_wing_pct: Range,
    pub brake_tier: Range,
    pub brake_bias_front_pct: Range,
}

/// Budget cost table, in points.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Costs {
    /// Cost of engine tiers 1..5, index 0 is tier 1.
    pub engine_tier: [f64; 5],
    pub drivetrain: PerDrivetrain<f64>,
    pub tire_compound: PerCompound<f64>,
    pub tire_width: PerWidth<f64>,
    /// Cost of brake tiers 1..3, index 0 is tier 1.
    pub brake_tier: [f64; 3],
    pub front_wing_per_pct: f64,
    pub rear_wing_per_pct: f64,
}

/// One value per drivetrain option.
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

/// One value per tire compound.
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

/// One value per tire width.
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

/// Physical properties of each choice. Read by the simulator.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Components {
    pub environment: Environment,
    pub chassis: ChassisComponent,
    /// One per tier, index 0 is tier 1.
    pub engines: [Engine; 5],
    pub gearbox: Gearbox,
    pub drivetrains: PerDrivetrain<DrivetrainComponent>,
    pub tire_compounds: PerCompound<TireCompoundComponent>,
    pub tire_widths: PerWidth<TireWidthComponent>,
    pub tire_model: TireModel,
    /// One per tier, index 0 is tier 1.
    pub brakes: [BrakeComponent; 3],
    pub aero: AeroComponent,
    /// Car-to-car contact, slipstream, body shape, and the start (`components.racing`,
    /// optional). When absent the simulator uses [`RacingComponent::DEFAULT`], the defaults in
    /// PHYSICS.md section 15, so a ruleset without it means exactly those numbers.
    #[serde(
        default,
        deserialize_with = "super::non_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub racing: Option<RacingComponent>,
}

impl Components {
    /// The racing numbers in force: `racing`, or [`RacingComponent::DEFAULT`] when absent.
    pub fn racing(&self) -> RacingComponent {
        self.racing.clone().unwrap_or(RacingComponent::DEFAULT)
    }
}

/// Numbers for multi-car races (PHYSICS.md section 15).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct RacingComponent {
    /// Body ahead of the front axle, m. Body length is the wheelbase plus both overhangs.
    pub front_overhang_m: f64,
    /// Body behind the rear axle, m.
    pub rear_overhang_m: f64,
    /// Coefficient of restitution of car-to-car contact, 0-1.
    pub contact_restitution: f64,
    /// Coulomb friction coefficient between two car bodies in contact.
    pub contact_friction: f64,
    /// Fraction of a follower's drag removed directly behind another car, 0-1.
    pub slipstream_drag_reduction: f64,
    /// Fraction of a follower's downforce lost directly behind another car, 0-1.
    pub slipstream_downforce_loss: f64,
    /// Gap behind the leading car's tail at which the wake has faded to nothing, m.
    pub slipstream_range_m: f64,
    /// Half-width of the wake at the leading car's tail, as a multiple of its body width.
    pub slipstream_half_width: f64,
    /// Shortest start reaction time, s.
    pub start_reaction_min_s: f64,
    /// Spread of the start reaction time above the minimum, s (uniform, from the seed).
    pub start_reaction_spread_s: f64,
}

impl RacingComponent {
    /// The numbers used when a ruleset has no `components.racing` block.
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
    /// Multiplier on the friction of a tire outside the track edges.
    pub off_track_grip_scale: f64,
    /// Rolling drag of a tire outside the track edges, N per m/s of contact patch speed.
    pub off_track_drag_n_per_ms: f64,
    /// Most rolling drag of a tire outside the track edges, as a multiple of its load.
    pub off_track_drag_max_g: f64,
    /// Time added for each track-limits excursion, s.
    pub track_limits_penalty_s: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct ChassisComponent {
    /// Tub, driver, and fixed parts, before any chosen component.
    pub base_mass_kg: f64,
    pub mass_per_m_wheelbase_kg: f64,
    pub mass_per_m_track_width_kg: f64,
    pub cg_height_m: f64,
    pub wheel_radius_m: f64,
    /// Yaw inertia is this factor times mass times `(wheelbase^2 + track_width^2) / 12`.
    pub yaw_inertia_factor: f64,
    /// Front wheel steer angle at full lock (steer input 1), radians.
    pub max_steer_rad: f64,
    /// Time constant of the first-order lag between tire forces and load transfer, seconds.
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

/// Makes gear count a tradeoff: every gear adds mass and every shift interrupts drive.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct Gearbox {
    /// Time with no drive torque during each gear change.
    pub shift_time_s: f64,
    pub mass_per_gear_kg: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct DrivetrainComponent {
    pub mass_kg: f64,
    /// Fraction of engine torque that reaches the wheels.
    pub efficiency: f64,
    /// Percent of drive torque sent to the front axle.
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
    /// Vertical load on one tire at which its friction coefficient equals
    /// `mu_peak * mu_scale`.
    pub nominal_load_n: f64,
    /// Fractional change in friction coefficient per kN of load on one tire away from
    /// `nominal_load_n`: lower above it, higher below it.
    pub load_sensitivity: f64,
    /// Mass of the set of four.
    pub mass_kg: f64,
    /// Drag area (m^2) added by the set of four.
    pub cd_a: f64,
}

/// Shape of the tire force curves, shared by every compound and width.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
#[serde(deny_unknown_fields)]
pub struct TireModel {
    /// Slip angle at which lateral force peaks, radians.
    pub peak_slip_angle_rad: f64,
    /// Friction of a fully sliding tire as a fraction of its peak friction. In `(0, 1)`.
    pub sliding_mu_ratio: f64,
    /// Longitudinal slip ratio at peak force; sets the sliding speed of a gripping tire.
    pub peak_slip_ratio: f64,
    /// Lower bound on the load-sensitivity factor.
    pub load_factor_floor: f64,
    /// Demand above grip, as a fraction of grip, over which a tire goes from peak force to
    /// fully sliding.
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
    pub front_wing_cl_a_max: f64,
    pub front_wing_cd_a_max: f64,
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
