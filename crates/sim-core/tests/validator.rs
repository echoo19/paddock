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

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a number: {v}"))
}

/// The cost lines of a design, read straight from the ruleset JSON by the rule SPEC.md
/// states (tier tables are indexed by tier - 1, wings cost per percent), in report order.
fn expected_cost_lines(design: &Value, rules: &Value) -> Vec<(&'static str, f64)> {
    let costs = &rules["costs"];
    let tier = |v: &Value| usize::try_from(v.as_u64().unwrap() - 1).unwrap();
    let key = |v: &Value| v.as_str().unwrap().to_owned();
    vec![
        (
            "engine_tier",
            num(&costs["engine_tier"][tier(&design["powertrain"]["engine_tier"])]),
        ),
        (
            "drivetrain",
            num(&costs["drivetrain"][key(&design["powertrain"]["drivetrain"])]),
        ),
        (
            "tire_compound",
            num(&costs["tire_compound"][key(&design["tires"]["compound"])]),
        ),
        (
            "tire_width",
            num(&costs["tire_width"][key(&design["tires"]["width"])]),
        ),
        (
            "brake_tier",
            num(&costs["brake_tier"][tier(&design["brakes"]["size_tier"])]),
        ),
        (
            "front_wing",
            num(&costs["front_wing_per_pct"]) * num(&design["aero"]["front_wing_pct"]),
        ),
        (
            "rear_wing",
            num(&costs["rear_wing_per_pct"]) * num(&design["aero"]["rear_wing_pct"]),
        ),
    ]
}

fn expected_cost(design: &Value, rules: &Value) -> f64 {
    expected_cost_lines(design, rules)
        .iter()
        .map(|(_, p)| p)
        .sum()
}

/// The design's mass from the ruleset JSON (PHYSICS.md section 2).
fn expected_mass(design: &Value, rules: &Value) -> f64 {
    let c = &rules["components"];
    let tier = |v: &Value| usize::try_from(v.as_u64().unwrap() - 1).unwrap();
    let key = |v: &Value| v.as_str().unwrap().to_owned();
    num(&c["chassis"]["base_mass_kg"])
        + num(&design["chassis"]["wheelbase_m"]) * num(&c["chassis"]["mass_per_m_wheelbase_kg"])
        + num(&design["chassis"]["track_width_m"]) * num(&c["chassis"]["mass_per_m_track_width_kg"])
        + num(&c["engines"][tier(&design["powertrain"]["engine_tier"])]["mass_kg"])
        + num(&c["drivetrains"][key(&design["powertrain"]["drivetrain"])]["mass_kg"])
        + num(&c["tire_widths"][key(&design["tires"]["width"])]["mass_kg"])
        + num(&c["brakes"][tier(&design["brakes"]["size_tier"])]["mass_kg"])
        + design["powertrain"]["gear_ratios"]
            .as_array()
            .unwrap()
            .len() as f64
            * num(&c["gearbox"]["mass_per_gear_kg"])
}

/// Rounds like the validator's report (costs to 1e-6, mass to 1e-3), so equality is exact.
fn round(x: f64, places: u32) -> f64 {
    let f = (0..places).fold(1.0, |f, _| f * 10.0);
    (x * f).round() / f
}

#[test]
fn examples_are_valid_with_costs_mass_and_derived_numbers() {
    let rules = rules_value();
    let cap = num(&rules["budget_cap"]);
    let reference = reference();
    let result = validate(&reference);
    assert!(result.valid, "{:?}", result.errors);
    let lines = expected_cost_lines(&reference, &rules);
    let total = round(expected_cost(&reference, &rules), 6);
    assert_eq!(result.cost.total, total);
    assert_eq!(result.cost.cap, cap);
    assert_eq!(result.cost.remaining, round(cap - total, 6));
    let got: Vec<(&str, f64)> = result
        .cost
        .breakdown
        .iter()
        .map(|l| (l.item.as_str(), l.points))
        .collect();
    let want: Vec<(&str, f64)> = lines.iter().map(|&(i, p)| (i, round(p, 6))).collect();
    assert_eq!(got, want);
    assert_eq!(
        result.mass_kg,
        Some(round(expected_mass(&reference, &rules), 3))
    );
    assert_eq!(result.min_mass_kg, Some(num(&rules["min_mass_kg"])));
    assert!(result.mass_kg.unwrap() >= num(&rules["min_mass_kg"]));
    let d = result.derived.unwrap();
    assert!(d.peak_power_kw.unwrap() > 100.0);
    assert!(d.theoretical_top_speed_kph.unwrap() > 150.0);
    // PHYSICS.md section 3: front share of the wings' and body's lift area.
    let aero = &rules["components"]["aero"];
    let cop = num(&aero["body_cop_front_pct"]) / 100.0;
    let cla_f = num(&aero["body_cl_a"]) * cop
        + num(&reference["aero"]["front_wing_pct"]) / 100.0 * num(&aero["front_wing_cl_a_max"]);
    let cla_r = num(&aero["body_cl_a"]) * (1.0 - cop)
        + num(&reference["aero"]["rear_wing_pct"]) / 100.0 * num(&aero["rear_wing_cl_a_max"]);
    assert_eq!(
        d.aero_balance_front_pct.unwrap(),
        round(100.0 * cla_f / (cla_f + cla_r), 2)
    );

    let minimal = read_repo_json("schemas/examples/design.minimal.json");
    let result = validate(&minimal);
    assert!(result.valid, "{:?}", result.errors);
    assert_eq!(result.cost.total, round(expected_cost(&minimal, &rules), 6));
    assert_eq!(
        result.mass_kg,
        Some(round(expected_mass(&minimal, &rules), 3))
    );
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
    let rules = rules_value();
    let cap = num(&rules["budget_cap"]);
    let min_mass = num(&rules["min_mass_kg"]);

    let mut design = reference();
    design["powertrain"]["engine_tier"] = json!(5);
    design["powertrain"]["drivetrain"] = json!("AWD");
    design["tires"]["compound"] = json!("soft");
    design["tires"]["width"] = json!("wide");
    assert!(
        expected_cost(&design, &rules) > cap,
        "case must be over budget"
    );
    let result = validate(&design);
    assert_eq!(
        codes(&result),
        [(String::new(), ValidationErrorCode::OverBudget)]
    );
    assert_eq!(result.cost.total, round(expected_cost(&design, &rules), 6));
    assert!(result.cost.total > cap);
    assert!(result.cost.remaining < 0.0);
    assert!(
        result.derived.is_some(),
        "derived numbers still help fix the design"
    );

    // Exactly at the cap is fine. Under formula-a-v1: engine tier 4, RWD, soft, standard
    // width, brake tier 3, wings 10/100.
    let mut at_cap = reference();
    at_cap["powertrain"]["engine_tier"] = json!(4);
    at_cap["powertrain"]["drivetrain"] = json!("RWD");
    at_cap["tires"]["compound"] = json!("soft");
    at_cap["tires"]["width"] = json!("standard");
    at_cap["brakes"]["size_tier"] = json!(3);
    at_cap["aero"]["front_wing_pct"] = json!(10);
    at_cap["aero"]["rear_wing_pct"] = json!(100);
    assert_eq!(
        round(expected_cost(&at_cap, &rules), 6),
        cap,
        "the at-cap case no longer sums to the cap under this ruleset; rebuild it"
    );
    let result = validate(&at_cap);
    assert_eq!(result.cost.total, cap);
    assert_eq!(result.cost.remaining, 0.0);
    assert!(result.valid, "{:?}", result.errors);
    // One more percent of front wing goes over.
    at_cap["aero"]["front_wing_pct"] = json!(11);
    assert_eq!(
        codes(&validate(&at_cap)),
        [(String::new(), ValidationErrorCode::OverBudget)]
    );

    // The lightest car the limits allow is under the minimum mass, and that is its only error.
    let mut light = reference();
    light["chassis"]["wheelbase_m"] = json!(2.2);
    light["chassis"]["track_width_m"] = json!(1.5);
    light["powertrain"]["engine_tier"] = json!(1);
    light["powertrain"]["drivetrain"] = json!("FWD");
    light["powertrain"]["gear_ratios"] = json!([3.0]);
    light["tires"]["width"] = json!("narrow");
    light["brakes"]["size_tier"] = json!(1);
    let light_mass = expected_mass(&light, &rules);
    assert!(light_mass < min_mass, "case must be under the minimum mass");
    assert!(expected_cost(&light, &rules) <= cap);
    let result = validate(&light);
    assert_eq!(result.mass_kg, Some(round(light_mass, 3)));
    assert_eq!(result.min_mass_kg, Some(min_mass));
    assert!(!result.valid);
    assert_eq!(
        codes(&result),
        [(String::new(), ValidationErrorCode::UnderMinMass)]
    );
    assert!(result.derived.is_some());

    // Ballast through the ruleset: at exactly the minimum it is valid, a gram under it is not.
    let mut ballast = rules.clone();
    let base = num(&ballast["components"]["chassis"]["base_mass_kg"]);
    ballast["components"]["chassis"]["base_mass_kg"] = json!(base + (min_mass - light_mass));
    let at_min: Ruleset = serde_json::from_value(ballast.clone()).unwrap();
    let result = api::validate_design(&light, &at_min).unwrap();
    assert_eq!(result.mass_kg, Some(min_mass));
    assert!(result.valid, "{:?}", result.errors);
    ballast["components"]["chassis"]["base_mass_kg"] =
        json!(base + (min_mass - light_mass) - 0.001);
    let under: Ruleset = serde_json::from_value(ballast).unwrap();
    let result = api::validate_design(&light, &under).unwrap();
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
