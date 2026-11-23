//! The shipped ruleset loads into the typed `Ruleset` and is internally consistent.

use sim_core::{Design, Ruleset};
use sim_gates::{example_as, ruleset, ruleset_ids};

#[test]
fn formula_a_v1_loads_into_ruleset() {
    let rules: Ruleset = ruleset("formula-a-v1");

    assert_eq!(rules.id, "formula-a-v1");
    assert_eq!(rules.version, 1);
    assert!(rules.budget_cap > 0.0);
    assert!(rules.min_mass_kg > 0.0);

    for (index, engine) in rules.components.engines.iter().enumerate() {
        assert_eq!(usize::from(engine.tier), index + 1, "engines[{index}].tier");
        assert!(
            engine.torque_curve.len() >= 2,
            "engines[{index}] torque curve"
        );
        assert!(
            engine.torque_curve.windows(2).all(|w| w[0][0] < w[1][0]),
            "engines[{index}] torque curve rpm must ascend"
        );
        assert!(
            engine.idle_rpm < engine.redline_rpm,
            "engines[{index}] rpm range"
        );
    }
    for (index, brake) in rules.components.brakes.iter().enumerate() {
        assert_eq!(usize::from(brake.tier), index + 1, "brakes[{index}].tier");
    }
    let gearbox = &rules.components.gearbox;
    assert!(gearbox.shift_time_s >= 0.0 && gearbox.mass_per_gear_kg >= 0.0);
    let widths = &rules.components.tire_widths;
    for (name, width) in [
        ("narrow", &widths.narrow),
        ("standard", &widths.standard),
        ("wide", &widths.wide),
    ] {
        assert!(
            width.nominal_load_n > 0.0,
            "tire_widths.{name}.nominal_load_n"
        );
    }

    let limits = &rules.limits;
    for (name, [min, max]) in [
        ("wheelbase_m", limits.wheelbase_m),
        ("track_width_m", limits.track_width_m),
        ("weight_dist_front_pct", limits.weight_dist_front_pct),
        ("roll_stiffness_front_pct", limits.roll_stiffness_front_pct),
        ("engine_tier", limits.engine_tier),
        ("gear_count", limits.gear_count),
        ("gear_ratio", limits.gear_ratio),
        ("final_drive", limits.final_drive),
        ("front_wing_pct", limits.front_wing_pct),
        ("rear_wing_pct", limits.rear_wing_pct),
        ("brake_tier", limits.brake_tier),
        ("brake_bias_front_pct", limits.brake_bias_front_pct),
    ] {
        assert!(min <= max, "limits.{name} is [{min}, {max}]");
    }
}

#[test]
fn every_ruleset_file_is_named_after_its_id() {
    let ids = ruleset_ids();
    assert!(ids.iter().any(|id| id == "formula-a-v1"));
    for id in ids {
        assert_eq!(ruleset(&id).id, id, "rules/{id}.json");
    }
}

#[test]
fn reference_design_targets_the_shipped_ruleset() {
    let design: Design = example_as("design.reference.json");
    assert_eq!(ruleset(&design.ruleset).id, design.ruleset);
}
