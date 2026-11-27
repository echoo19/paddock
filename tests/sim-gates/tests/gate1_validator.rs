//! Gate 1 supporting checks on `validate_design` (BUILD.md "Property tests": every invalid
//! design is rejected with a message naming the field). Expected fields and codes come from
//! `schemas/design.schema.json`, `schemas/validation-result.schema.json`, and the ruleset.

mod common;

use common::{Model, base_design, rules_json, set, validate};
use serde_json::{Value, json};

fn errors(result: &Value) -> Vec<(String, String, String)> {
    result["errors"]
        .as_array()
        .expect("errors array")
        .iter()
        .map(|e| {
            (
                e["field"].as_str().expect("field").to_string(),
                e["code"].as_str().expect("code").to_string(),
                e["message"].as_str().expect("message").to_string(),
            )
        })
        .collect()
}

fn expect_rejected(label: &str, design: &Value, field: &str, code: &str) {
    let result = validate(design);
    assert_eq!(result["valid"], json!(false), "{label}: accepted\n{design}");
    let errs = errors(&result);
    let hit = errs.iter().find(|(f, c, _)| f == field && c == code);
    assert!(
        hit.is_some(),
        "{label}: expected error ({field}, {code}), got {errs:?}"
    );
    let (_, _, message) = hit.expect("hit");
    assert!(!message.trim().is_empty(), "{label}: empty message");
    if !field.is_empty() {
        // The message names the field (its last path segment) so an agent can fix it.
        let leaf = field.rsplit('/').next().expect("leaf");
        let leaf_is_index = leaf.chars().all(|c| c.is_ascii_digit());
        if !leaf_is_index {
            assert!(
                message.contains(leaf) || message.contains(field),
                "{label}: message {message:?} does not name {field}"
            );
        }
    }
}

fn with(pointer: &str, value: Value) -> Value {
    let mut d = base_design();
    set(&mut d, pointer, value);
    d
}

fn without(parent: &str, key: &str) -> Value {
    let mut d = base_design();
    let obj = if parent.is_empty() {
        d.as_object_mut()
    } else {
        d.pointer_mut(parent).and_then(Value::as_object_mut)
    }
    .expect("object");
    obj.remove(key);
    d
}

#[test]
fn base_design_is_valid() {
    let result = validate(&base_design());
    assert_eq!(result["valid"], json!(true), "{result}");
}

#[test]
fn every_range_limit_is_enforced_on_both_sides() {
    let rules = rules_json();
    let numeric = [
        ("/chassis/wheelbase_m", "wheelbase_m"),
        ("/chassis/track_width_m", "track_width_m"),
        ("/chassis/weight_dist_front_pct", "weight_dist_front_pct"),
        (
            "/chassis/roll_stiffness_front_pct",
            "roll_stiffness_front_pct",
        ),
        ("/powertrain/final_drive", "final_drive"),
        ("/aero/splitter_pct", "splitter_pct"),
        ("/aero/rear_wing_pct", "rear_wing_pct"),
        ("/brakes/bias_front_pct", "brake_bias_front_pct"),
    ];
    for (pointer, limit) in numeric {
        let lo = common::num(&rules, &format!("/limits/{limit}/0"));
        let hi = common::num(&rules, &format!("/limits/{limit}/1"));
        let span = hi - lo;
        for bad in [lo - span * 0.01, hi + span * 0.01, lo - 1e6, hi + 1e6] {
            expect_rejected(
                &format!("{pointer}={bad}"),
                &with(pointer, json!(bad)),
                pointer,
                "out_of_range",
            );
        }
        // The bounds themselves are inside (inclusive ranges); the design may still fail on
        // budget or mass, but never with a range error on this field.
        for ok in [lo, hi] {
            let result = validate(&with(pointer, json!(ok)));
            assert!(
                !errors(&result).iter().any(|(f, _, _)| f == pointer),
                "{pointer}={ok} wrongly flagged: {result}"
            );
        }
    }
    for (pointer, limit) in [
        ("/powertrain/engine_tier", "engine_tier"),
        ("/brakes/size_tier", "brake_tier"),
    ] {
        let lo = common::num(&rules, &format!("/limits/{limit}/0")) as i64;
        let hi = common::num(&rules, &format!("/limits/{limit}/1")) as i64;
        expect_rejected(
            pointer,
            &with(pointer, json!(lo - 1)),
            pointer,
            "out_of_range",
        );
        expect_rejected(
            pointer,
            &with(pointer, json!(hi + 1)),
            pointer,
            "out_of_range",
        );
        expect_rejected(pointer, &with(pointer, json!(2.5)), pointer, "wrong_type");
    }
    let rmin = common::num(&rules, "/limits/gear_ratio/0");
    let rmax = common::num(&rules, "/limits/gear_ratio/1");
    expect_rejected(
        "ratio above max",
        &with("/powertrain/gear_ratios", json!([rmax + 0.1, 2.0, 1.0])),
        "/powertrain/gear_ratios/0",
        "out_of_range",
    );
    expect_rejected(
        "ratio below min",
        &with("/powertrain/gear_ratios", json!([3.0, 2.0, rmin - 0.1])),
        "/powertrain/gear_ratios/2",
        "out_of_range",
    );
}

#[test]
fn structural_errors_name_the_field() {
    let cases: Vec<(&str, Value, &str, &str)> = vec![
        (
            "missing chassis",
            without("", "chassis"),
            "/chassis",
            "missing",
        ),
        (
            "missing wheelbase",
            without("/chassis", "wheelbase_m"),
            "/chassis/wheelbase_m",
            "missing",
        ),
        (
            "missing drivetrain",
            without("/powertrain", "drivetrain"),
            "/powertrain/drivetrain",
            "missing",
        ),
        (
            "missing compound",
            without("/tires", "compound"),
            "/tires/compound",
            "missing",
        ),
        (
            "missing bias",
            without("/brakes", "bias_front_pct"),
            "/brakes/bias_front_pct",
            "missing",
        ),
        (
            "missing rear wing",
            without("/aero", "rear_wing_pct"),
            "/aero/rear_wing_pct",
            "missing",
        ),
        (
            "wheelbase as string",
            with("/chassis/wheelbase_m", json!("2.7")),
            "/chassis/wheelbase_m",
            "wrong_type",
        ),
        (
            "wheelbase null",
            with("/chassis/wheelbase_m", Value::Null),
            "/chassis/wheelbase_m",
            "wrong_type",
        ),
        (
            "tires as array",
            with("/tires", json!(["soft", "wide"])),
            "/tires",
            "wrong_type",
        ),
        (
            "gear ratios as number",
            with("/powertrain/gear_ratios", json!(3.0)),
            "/powertrain/gear_ratios",
            "wrong_type",
        ),
        (
            "bad drivetrain",
            with("/powertrain/drivetrain", json!("4WD")),
            "/powertrain/drivetrain",
            "not_allowed",
        ),
        (
            "bad compound",
            with("/tires/compound", json!("ultra")),
            "/tires/compound",
            "not_allowed",
        ),
        (
            "bad width",
            with("/tires/width", json!("huge")),
            "/tires/width",
            "not_allowed",
        ),
        ("unknown top-level key", base_design(), "", ""),
        (
            "ascending gears",
            with("/powertrain/gear_ratios", json!([2.0, 2.5, 1.0])),
            "/powertrain/gear_ratios/1",
            "gear_order",
        ),
        (
            "equal gears",
            with("/powertrain/gear_ratios", json!([3.0, 2.0, 2.0])),
            "/powertrain/gear_ratios/2",
            "gear_order",
        ),
        (
            "no gears",
            with("/powertrain/gear_ratios", json!([])),
            "/powertrain/gear_ratios",
            "out_of_range",
        ),
        (
            "seven gears",
            with(
                "/powertrain/gear_ratios",
                json!([4.0, 3.5, 3.0, 2.5, 2.0, 1.5, 1.0]),
            ),
            "/powertrain/gear_ratios",
            "out_of_range",
        ),
        (
            "wrong ruleset",
            with("/ruleset", json!("paddock-gt-v9")),
            "/ruleset",
            "wrong_ruleset",
        ),
        (
            "bad color",
            {
                let mut d = base_design();
                d["cosmetic"] = json!({ "primary_color": "red" });
                d
            },
            "/cosmetic/primary_color",
            "",
        ),
    ];
    for (label, design, field, code) in cases {
        if label == "unknown top-level key" {
            let mut d = base_design();
            d["turbo"] = json!(true);
            expect_rejected(label, &d, "/turbo", "unknown_field");
            let mut d = base_design();
            d["chassis"]["ballast_kg"] = json!(10);
            expect_rejected(
                "unknown nested key",
                &d,
                "/chassis/ballast_kg",
                "unknown_field",
            );
            continue;
        }
        if code.is_empty() {
            // Any code is fine as long as the field is named.
            let result = validate(&design);
            assert_eq!(result["valid"], json!(false), "{label}");
            assert!(
                errors(&result).iter().any(|(f, _, _)| f == field),
                "{label}: {result}"
            );
            continue;
        }
        expect_rejected(label, &design, field, code);
    }
    // Not an object at all.
    for (label, design) in [
        ("null", Value::Null),
        ("array", json!([1, 2])),
        ("string", json!("car")),
        ("number", json!(7)),
        ("empty object", json!({})),
    ] {
        let result = validate(&design);
        assert_eq!(result["valid"], json!(false), "{label}");
        assert!(!errors(&result).is_empty(), "{label}: no errors");
    }
}

#[test]
fn over_budget_and_under_min_mass_are_never_accepted() {
    let rules = rules_json();
    let cap = common::num(&rules, "/budget_cap");
    let min_mass = common::num(&rules, "/min_mass_kg");

    // Everything expensive: tier 5, AWD, soft, wide, big brakes, full aero.
    let mut rich = base_design();
    set(&mut rich, "/powertrain/engine_tier", json!(5));
    set(&mut rich, "/powertrain/drivetrain", json!("AWD"));
    set(&mut rich, "/tires/compound", json!("soft"));
    set(&mut rich, "/tires/width", json!("wide"));
    set(&mut rich, "/brakes/size_tier", json!(3));
    set(&mut rich, "/aero/splitter_pct", json!(100));
    set(&mut rich, "/aero/rear_wing_pct", json!(100));
    let cost = Model::cost(&rich, &rules);
    assert!(cost > cap);
    expect_rejected("over budget", &rich, "", "over_budget");
    let result = validate(&rich);
    assert!((result["cost"]["total"].as_f64().unwrap() - cost).abs() < 1e-6);
    assert!((result["cost"]["remaining"].as_f64().unwrap() - (cap - cost)).abs() < 1e-6);

    // Exactly at the cap is allowed: full rear wing, small brakes, the largest engine tier
    // that leaves the front splitter able to make up the rest, and the front splitter tuned so the
    // total is the cap. (Under the frozen prices the expensive car is far over the cap even
    // with no front splitter, so the tier comes down until the wing alone can reach it.)
    let mut at_cap = rich.clone();
    set(&mut at_cap, "/aero/rear_wing_pct", json!(100));
    set(&mut at_cap, "/aero/splitter_pct", json!(0));
    set(&mut at_cap, "/brakes/size_tier", json!(1));
    let per_pct = common::num(&rules, "/costs/splitter_per_pct");
    let mut pct = f64::NAN;
    for tier in (1..=5).rev() {
        set(&mut at_cap, "/powertrain/engine_tier", json!(tier));
        pct = (cap - Model::cost(&at_cap, &rules)) / per_pct;
        if (0.0..=100.0).contains(&pct) {
            break;
        }
    }
    assert!(
        (0.0..=100.0).contains(&pct),
        "cannot reach the cap with the front splitter at any engine tier: {pct}"
    );
    set(&mut at_cap, "/aero/splitter_pct", json!(pct));
    let result = validate(&at_cap);
    assert_eq!(result["valid"], json!(true), "exactly at cap: {result}");
    // And just over it is not.
    set(&mut at_cap, "/aero/splitter_pct", json!(pct + 0.01));
    expect_rejected("just over budget", &at_cap, "", "over_budget");

    // Everything light: tier 1, FWD, one gear, narrow tires, small brakes, short and narrow.
    let mut light = base_design();
    set(&mut light, "/powertrain/engine_tier", json!(1));
    set(&mut light, "/powertrain/drivetrain", json!("FWD"));
    set(&mut light, "/powertrain/gear_ratios", json!([2.0]));
    set(&mut light, "/tires/width", json!("narrow"));
    set(&mut light, "/brakes/size_tier", json!(1));
    set(&mut light, "/chassis/wheelbase_m", json!(2.2));
    set(&mut light, "/chassis/track_width_m", json!(1.5));
    let mass = Model::of(&light).m;
    assert!(mass < min_mass, "light design weighs {mass}");
    expect_rejected("under min mass", &light, "", "under_min_mass");
    let result = validate(&light);
    assert!((result["mass_kg"].as_f64().unwrap() - mass).abs() < 6e-4);
    assert_eq!(result["min_mass_kg"].as_f64(), Some(min_mass));
}

#[test]
fn derived_numbers_match_an_independent_calculation() {
    let rules = rules_json();
    let mut rng = common::Rng::new(0xD371_7ED0);
    let mut checked = 0;
    let mut worst_top_speed: f64 = 0.0;
    while checked < 400 {
        let design = common::random_design(&mut rng, &rules);
        let result = validate(&design);
        let model = Model::new(&design, &rules);
        let derived = &result["derived"];
        assert!(derived.is_object(), "derived missing: {result}");
        let get = |k: &str| derived[k].as_f64().unwrap_or_else(|| panic!("derived.{k}"));
        let label = format!("{design}");

        let (power, _) = model.peak_power();
        assert!(
            (get("peak_power_kw") - power / 1000.0).abs() <= 0.006,
            "{label}: power"
        );
        assert!(
            (get("power_to_weight_kw_per_tonne") - power / model.m).abs() <= 0.006,
            "{label}: power to weight"
        );
        assert!(
            (get("drag_area_m2") - model.cda).abs() <= 6e-5,
            "{label}: drag area"
        );
        let cla = model.cla_f + model.cla_r;
        assert!(
            (get("downforce_area_m2") - cla).abs() <= 6e-5,
            "{label}: downforce area"
        );
        assert!(
            (get("aero_balance_front_pct") - 100.0 * model.cla_f / cla).abs() <= 0.006,
            "{label}: aero balance"
        );
        // PHYSICS.md 8.1 (sim 0.5.0): the first speed where the force in the shift policy's
        // gear meets drag, with drive cut at the redline and upshifts at 0.999 of a gear's
        // redline speed. The old "best gear with a faded limiter" model no longer applies.
        let top = model.top_speed_policy() * 3.6;
        let diff = (get("theoretical_top_speed_kph") - top).abs();
        worst_top_speed = worst_top_speed.max(diff);
        assert!(
            diff <= 0.02,
            "{label}: theoretical_top_speed_kph {} vs my policy value {top}",
            get("theoretical_top_speed_kph")
        );
        // The policy can only lose to the best gear at each speed, and never beats the
        // power bound.
        assert!(top <= model.top_speed_geared() * 3.6 + 0.02, "{label}");
        assert!(top <= model.top_speed_power_bound() * 3.6 + 0.02, "{label}");
        checked += 1;
    }
    println!("derived checks: {checked} designs, worst top speed diff {worst_top_speed:.4} km/h");
}
