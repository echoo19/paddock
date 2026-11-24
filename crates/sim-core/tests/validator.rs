//! `validate_design`: field-named errors, ranges from the ruleset, costs, mass, and the
//! ruleset sanity checks. Every result must match `validation-result.schema.json`.

mod common;

use serde_json::{Value, json};
use sim_core::{ErrorCode, Ruleset, ValidationErrorCode, ValidationResult, api};

use common::{SchemaSet, read_repo_json};

/// An edit applied to a JSON document.
type Edit = Box<dyn Fn(&mut Value)>;

fn rules_value() -> Value {
    read_repo_json("rules/formula-a-v1.json")
}

fn rules() -> Ruleset {
    serde_json::from_value(rules_value()).unwrap()
}

fn reference() -> Value {
    read_repo_json("schemas/examples/design.reference.json")
}

fn validate(design: &Value) -> ValidationResult {
    let result = api::validate_design(design, &rules()).unwrap();
    let json = serde_json::to_value(&result).unwrap();
    SchemaSet::load()
        .validate("validation-result", &json)
        .unwrap_or_else(|err| panic!("result does not match its schema: {err}\n{json}"));
    result
}

fn codes(result: &ValidationResult) -> Vec<(String, ValidationErrorCode)> {
    result
        .errors
        .iter()
        .map(|e| (e.field.clone(), e.code))
        .collect()
}

#[test]
fn examples_are_valid_with_costs_mass_and_derived_numbers() {
    let result = validate(&reference());
    assert!(result.valid, "{:?}", result.errors);
    // engine 24 + RWD 3 + medium 6 + standard 4 + brakes 4 + wings 5 + 6.6
    assert_eq!(result.cost.total, 52.6);
    assert_eq!(result.cost.cap, 100.0);
    assert_eq!(result.cost.remaining, 47.4);
    let items: Vec<&str> = result
        .cost
        .breakdown
        .iter()
        .map(|l| l.item.as_str())
        .collect();
    assert_eq!(
        items,
        [
            "engine_tier",
            "drivetrain",
            "tire_compound",
            "tire_width",
            "brake_tier",
            "front_wing",
            "rear_wing"
        ]
    );
    // 300 + 2.7*30 + 1.75*40 + 118 + 45 + 44 + 20 + 6*5
    assert_eq!(result.mass_kg, Some(708.0));
    assert_eq!(result.min_mass_kg, Some(610.0));
    let d = result.derived.unwrap();
    assert!(d.peak_power_kw.unwrap() > 100.0);
    assert!(d.theoretical_top_speed_kph.unwrap() > 150.0);
    assert!((d.aero_balance_front_pct.unwrap() - 41.73).abs() < 0.01);

    assert!(validate(&read_repo_json("schemas/examples/design.minimal.json")).valid);
}

#[test]
fn every_kind_of_error_names_its_field() {
    let cases: Vec<(Edit, &str, ValidationErrorCode)> = vec![
        (
            Box::new(|d| d["chassis"]["wheelbase_m"] = json!(3.5)),
            "/chassis/wheelbase_m",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["chassis"]["track_width_m"] = json!("wide")),
            "/chassis/track_width_m",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| {
                d["chassis"]
                    .as_object_mut()
                    .unwrap()
                    .remove("weight_dist_front_pct");
            }),
            "/chassis/weight_dist_front_pct",
            ValidationErrorCode::Missing,
        ),
        (
            Box::new(|d| d["chassis"]["roll_stiffness_front_pct"] = json!(80)),
            "/chassis/roll_stiffness_front_pct",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["powertrain"]["engine_tier"] = json!(6)),
            "/powertrain/engine_tier",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["powertrain"]["engine_tier"] = json!(2.5)),
            "/powertrain/engine_tier",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| d["powertrain"]["drivetrain"] = json!("4WD")),
            "/powertrain/drivetrain",
            ValidationErrorCode::NotAllowed,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([3.0, 3.0])),
            "/powertrain/gear_ratios/1",
            ValidationErrorCode::GearOrder,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([2.0, 2.5])),
            "/powertrain/gear_ratios/1",
            ValidationErrorCode::GearOrder,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([6.0])),
            "/powertrain/gear_ratios/0",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([])),
            "/powertrain/gear_ratios",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([4, 3.5, 3, 2.5, 2, 1.5, 1])),
            "/powertrain/gear_ratios",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["powertrain"]["gear_ratios"] = json!([3, "x"])),
            "/powertrain/gear_ratios/1",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| d["powertrain"]["final_drive"] = json!(1.5)),
            "/powertrain/final_drive",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["aero"]["front_wing_pct"] = json!(-1)),
            "/aero/front_wing_pct",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["aero"]["rear_wing_pct"] = json!(null)),
            "/aero/rear_wing_pct",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| d["tires"]["compound"] = json!("ultra")),
            "/tires/compound",
            ValidationErrorCode::NotAllowed,
        ),
        (
            Box::new(|d| d["tires"]["width"] = json!(3)),
            "/tires/width",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| d["brakes"]["size_tier"] = json!(0)),
            "/brakes/size_tier",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["brakes"]["bias_front_pct"] = json!(80)),
            "/brakes/bias_front_pct",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["chassis"]["turbo"] = json!(true)),
            "/chassis/turbo",
            ValidationErrorCode::UnknownField,
        ),
        (
            Box::new(|d| d["a/b~c"] = json!(1)),
            "/a~1b~0c",
            ValidationErrorCode::UnknownField,
        ),
        (
            Box::new(|d| d["ruleset"] = json!("formula-b-v1")),
            "/ruleset",
            ValidationErrorCode::WrongRuleset,
        ),
        (
            Box::new(|d| {
                d.as_object_mut().unwrap().remove("aero");
            }),
            "/aero",
            ValidationErrorCode::Missing,
        ),
        (
            Box::new(|d| d["tires"] = json!([])),
            "/tires",
            ValidationErrorCode::WrongType,
        ),
        (
            Box::new(|d| d["cosmetic"]["primary_color"] = json!("red")),
            "/cosmetic/primary_color",
            ValidationErrorCode::NotAllowed,
        ),
        (
            Box::new(|d| d["cosmetic"]["name"] = json!("")),
            "/cosmetic/name",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["cosmetic"]["number"] = json!(100)),
            "/cosmetic/number",
            ValidationErrorCode::OutOfRange,
        ),
        (
            Box::new(|d| d["cosmetic"]["body_style"] = json!("boat")),
            "/cosmetic/body_style",
            ValidationErrorCode::NotAllowed,
        ),
    ];
    for (edit, field, code) in cases {
        let mut design = reference();
        edit(&mut design);
        let result = validate(&design);
        assert!(!result.valid, "{field} should be invalid");
        assert!(
            codes(&result).contains(&(field.to_owned(), code)),
            "expected {code:?} at {field}, got {:?}",
            result.errors
        );
        let error = result.errors.iter().find(|e| e.field == field).unwrap();
        assert!(!error.message.is_empty());
        // The whole simulator refuses it too, naming the field.
        let err = sim_core::CarSpec::new(
            &match serde_json::from_value(design.clone()) {
                Ok(d) => d,
                Err(_) => continue, // a shape error is the request parser's job
            },
            &rules(),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidDesign);
        assert!(
            err.message.contains('/') || err.message.contains("ruleset"),
            "{}",
            err.message
        );
    }
}

#[test]
fn non_object_designs_are_reported_not_rejected() {
    for any in [json!(null), json!(42), json!("car"), json!([1]), json!({})] {
        let result = validate(&any);
        assert!(!result.valid);
        assert!(result.mass_kg.is_none());
        assert!(result.derived.is_none());
    }
    let result = validate(&json!({}));
    let fields: Vec<&str> = result.errors.iter().map(|e| e.field.as_str()).collect();
    assert_eq!(
        fields,
        [
            "/ruleset",
            "/chassis",
            "/powertrain",
            "/aero",
            "/tires",
            "/brakes"
        ]
    );
}

#[test]
fn budget_and_minimum_mass() {
    let mut design = reference();
    design["powertrain"]["engine_tier"] = json!(5);
    design["powertrain"]["drivetrain"] = json!("AWD");
    design["tires"]["compound"] = json!("soft");
    design["tires"]["width"] = json!("wide");
    let result = validate(&design);
    assert_eq!(
        codes(&result),
        [(String::new(), ValidationErrorCode::OverBudget)]
    );
    assert!(result.cost.total > 100.0);
    assert!(result.cost.remaining < 0.0);
    assert!(
        result.derived.is_some(),
        "derived numbers still help fix the design"
    );

    // Exactly at the cap is fine: 50 + 3 + 14 + 9 + 4 + 0.1 * 80 + 0.12 * 100 = 100.
    let mut at_cap = reference();
    at_cap["powertrain"]["engine_tier"] = json!(5);
    at_cap["tires"]["compound"] = json!("soft");
    at_cap["tires"]["width"] = json!("wide");
    at_cap["aero"]["front_wing_pct"] = json!(80);
    at_cap["aero"]["rear_wing_pct"] = json!(100);
    let result = validate(&at_cap);
    assert_eq!(result.cost.total, 100.0);
    assert!(result.valid, "{:?}", result.errors);

    let mut light = reference();
    light["chassis"]["wheelbase_m"] = json!(2.2);
    light["chassis"]["track_width_m"] = json!(1.5);
    light["powertrain"]["engine_tier"] = json!(1);
    light["powertrain"]["drivetrain"] = json!("FWD");
    light["powertrain"]["gear_ratios"] = json!([3.0]);
    light["tires"]["width"] = json!("narrow");
    light["brakes"]["size_tier"] = json!(1);
    let result = validate(&light);
    assert!(result.mass_kg.unwrap() < 610.0);
    assert_eq!(
        codes(&result),
        [(String::new(), ValidationErrorCode::UnderMinMass)]
    );
}

#[test]
fn limits_come_from_the_ruleset() {
    let mut tight = rules_value();
    tight["limits"]["wheelbase_m"] = json!([2.5, 2.6]);
    let tight: Ruleset = serde_json::from_value(tight).unwrap();
    let result = api::validate_design(&reference(), &tight).unwrap();
    assert!(codes(&result).contains(&(
        "/chassis/wheelbase_m".to_owned(),
        ValidationErrorCode::OutOfRange
    )));

    let mut cheap = rules_value();
    cheap["costs"]["engine_tier"] = json!([1, 1, 1, 1, 1]);
    let cheap: Ruleset = serde_json::from_value(cheap).unwrap();
    let result = api::validate_design(&reference(), &cheap).unwrap();
    assert_eq!(result.cost.breakdown[0].points, 1.0);
}

#[test]
fn nonsense_rulesets_are_invalid_ruleset() {
    let edits: Vec<(Edit, &str)> = vec![
        (
            Box::new(|r| r["limits"]["track_width_m"] = json!([2.0, 1.5])),
            "limits.track_width_m",
        ),
        (
            Box::new(|r| r["limits"]["engine_tier"] = json!([1, 6])),
            "limits.engine_tier",
        ),
        (
            Box::new(|r| r["components"]["engines"][2]["tier"] = json!(4)),
            "engines[2]",
        ),
        (
            Box::new(|r| r["components"]["engines"][0]["idle_rpm"] = json!(9000)),
            "idle_rpm",
        ),
        (
            Box::new(|r| {
                r["components"]["engines"][0]["torque_curve"] = json!([[1000, 90], [900, 100]])
            }),
            "torque_curve",
        ),
        (
            Box::new(|r| r["components"]["environment"]["gravity_ms2"] = json!(-9.81)),
            "gravity_ms2",
        ),
        (
            Box::new(|r| r["components"]["tire_model"]["sliding_mu_ratio"] = json!(1.0)),
            "sliding_mu_ratio",
        ),
        (
            Box::new(|r| r["components"]["drivetrains"]["AWD"]["efficiency"] = json!(1.5)),
            "efficiency",
        ),
        (Box::new(|r| r["budget_cap"] = json!(0)), "budget_cap"),
        (Box::new(|r| r["id"] = json!("Formula A")), "id"),
    ];
    for (edit, needle) in edits {
        let mut value = rules_value();
        edit(&mut value);
        let ruleset: Ruleset = serde_json::from_value(value).unwrap();
        let err = api::validate_design(&reference(), &ruleset).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRuleset, "{needle}");
        assert!(err.message.contains(needle), "{needle}: {}", err.message);
    }
}
