//! Tests of the driver lab's side of the instinct (BUILD "Phase 11"): the input groups, networks
//! of any legal shape and their weights files, the training configuration and its limits, the
//! training's determinism over thread counts, and the network as data in a race.
//!
//! Reproducing the committed weights through the configuration path retrains for minutes and is
//! run by `cargo run --release -p sim-core --example train_instinct -- --check` (the gate test in
//! `tests/sim-gates`), which reads `schemas/examples/lab-train-config.committed.json`.

#![allow(clippy::disallowed_methods)] // Test-side arithmetic need not match WASM bit for bit.

use std::sync::Arc;

use serde_json::{Value, json};

use super::config::{Config, Resources};
use super::net::{MAX_WIDTH, MIN_WIDTH, check_parameters};
use super::*;
use crate::driver::Command;

const SCHEMA: &str = include_str!("../../../../../schemas/lab-train-config.schema.json");
const COMMITTED: &str =
    include_str!("../../../../../schemas/examples/lab-train-config.committed.json");

fn validator() -> jsonschema::Validator {
    let schema: Value = serde_json::from_str(SCHEMA).unwrap();
    jsonschema::options().offline().build(&schema).unwrap()
}

/// A small legal configuration of a non-default shape (one fast job).
fn small() -> Value {
    json!({
        "seed": 11,
        "hidden": [12, 8],
        "inputs": ["tires", "line", "profile"],
        "iterations": 2,
        "runs": 4,
        "laps": 1,
        "training_cars": { "reference": true, "baselines": true, "random_designs": 2 },
        "tracks": { "public": ["long-reach"], "generated": 1 },
        "race_share": 0.5,
        "race_cars": { "min": 1, "max": 3 },
        "noise": true,
        "kicks": true,
        "manners": { "push": 0.3, "balanced": 0.3, "save_tires": 0.2, "defend": 0.2 },
        "fit": { "epochs": 1, "final_epochs": 2, "lr_start": 0.002, "lr_end": 0.001, "batch": 64 }
    })
}

/// Sets the value at a JSON pointer (its parent exists).
fn set(v: &mut Value, pointer: &str, value: Value) {
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    let p = if parent.is_empty() {
        &mut *v
    } else {
        v.pointer_mut(parent).unwrap()
    };
    match p {
        Value::Object(o) => {
            o.insert(key.to_string(), value);
        }
        Value::Array(a) => a[key.parse::<usize>().unwrap()] = value,
        _ => panic!("{pointer}"),
    }
}

#[test]
fn every_feature_is_in_one_group_or_always_read() {
    let mut counts = [0usize; 6];
    let mut always = Vec::new();
    for i in 0..INPUTS {
        match feature_group(i) {
            Some(g) => counts[g as usize] += 1,
            None => always.push(i),
        }
    }
    // The car's speed and the command one-hot are always read.
    assert_eq!(always, [0, 47, 48, 49, 50]);
    // car_dynamics, line, profile, landmarks, cars, tires.
    assert_eq!(counts, [18, 8, 8, 10, 27, 2]);
    assert_eq!(counts.iter().sum::<usize>() + always.len(), INPUTS);
    // The groups are contiguous runs of features but for car_dynamics (the car's motion first,
    // then its grip and the road after the line and the profile).
    let committed = Shape::committed();
    assert_eq!(committed.inputs(), INPUTS);
    assert_eq!(committed.groups(), InputGroup::ALL);
    assert_eq!(committed.parameters(), PARAMETERS);
    let names: Vec<&str> = InputGroup::ALL.map(InputGroup::as_str).to_vec();
    assert_eq!(
        names,
        [
            "car_dynamics",
            "line",
            "profile",
            "landmarks",
            "cars",
            "tires"
        ]
    );
    // The schema's enum is the same list in the same order.
    let schema: Value = serde_json::from_str(SCHEMA).unwrap();
    assert_eq!(
        schema["properties"]["inputs"]["items"]["enum"],
        json!(names),
        "the schema's input groups"
    );
}

#[test]
fn a_shape_is_one_or_two_layers_of_4_to_64_units_within_the_parameter_cap() {
    let all = InputGroup::ALL;
    assert!(Shape::new(&all, &[MIN_WIDTH]).is_ok());
    assert!(Shape::new(&all, &[MAX_WIDTH, MAX_WIDTH]).is_ok());
    assert!(Shape::new(&[], &[MIN_WIDTH, MIN_WIDTH]).is_ok());
    assert!(matches!(
        Shape::new(&all, &[MIN_WIDTH - 1]),
        Err(ShapeError::Width(0, _))
    ));
    assert!(matches!(
        Shape::new(&all, &[8, MAX_WIDTH + 1]),
        Err(ShapeError::Width(1, _))
    ));
    assert!(matches!(Shape::new(&all, &[]), Err(ShapeError::Layers(_))));
    assert!(matches!(
        Shape::new(&all, &[8, 8, 8]),
        Err(ShapeError::Layers(_))
    ));
    assert!(matches!(
        Shape::new(&[InputGroup::Line, InputGroup::Line], &[8]),
        Err(ShapeError::Group(_))
    ));
    // The cap: 10,000 parameters is legal, one more is not.
    assert!(check_parameters(MAX_PARAMETERS).is_ok());
    assert!(matches!(
        check_parameters(MAX_PARAMETERS + 1),
        Err(ShapeError::Parameters(_))
    ));
    // Under the width limits the cap does not bind: the largest legal network has 9,411.
    assert_eq!(parameter_count(INPUTS, &[64, 64]), 9_411);
    assert_eq!(parameter_count(INPUTS, &[64]), 5_251);
    assert_eq!(parameter_count(5, &[4]), 39);
    assert_eq!(parameter_count(INPUTS, &[64, 32]), PARAMETERS);
    // Fewest inputs: the speed and the command.
    assert_eq!(Shape::new(&[], &[4]).unwrap().inputs(), 5);
}

fn random_net(shape: &Shape, seed: u32) -> Net {
    let mut rng = crate::rng::Rng::new(seed);
    let mut net = Net::zeros(shape);
    for p in net.params_mut() {
        *p = rng.range(-1.0, 1.0);
    }
    net
}

#[test]
fn weights_files_read_back_bit_for_bit_in_both_formats() {
    let committed = Net::compiled().unwrap();
    // gt3-instinct-2 of the committed network: the same network.
    let v2 = committed.to_text(&["note".into()]);
    assert!(v2.starts_with(
        "gt3-instinct-2\ninputs car_dynamics line profile landmarks cars tires\nhidden 64 32\n# note\n"
    ));
    let back = Net::parse(&v2).unwrap();
    assert_eq!(back, committed);
    assert!(
        back.params()
            .zip(committed.params())
            .all(|(a, b)| a.to_bits() == b.to_bits())
    );
    assert_eq!(back.to_text(&["note".into()]), v2);
    assert_eq!(Net::parse_given(&v2).unwrap(), committed);
    // Its parameter lines are the committed file's.
    let params = |t: &str| -> Vec<String> {
        t.lines()
            .skip(if t.starts_with("gt3-instinct-2") {
                3
            } else {
                2
            })
            .filter(|l| !l.starts_with('#'))
            .map(str::to_string)
            .collect()
    };
    assert_eq!(params(&v2), params(WEIGHTS));
    // -1 is read but not accepted as a network given as data.
    assert!(Net::parse_given(WEIGHTS).is_err());
    // Other shapes.
    for (k, (groups, hidden)) in [
        (vec![InputGroup::Line], vec![4]),
        (vec![], vec![64, 4]),
        (vec![InputGroup::Cars, InputGroup::Tires], vec![17, 33]),
        (InputGroup::ALL.to_vec(), vec![64, 64]),
    ]
    .into_iter()
    .enumerate()
    {
        let shape = Shape::new(&groups, &hidden).unwrap();
        let net = random_net(&shape, k as u32);
        let text = net.to_text(&[]);
        let back = Net::parse(&text).unwrap();
        assert_eq!(back, net);
        assert_eq!(back.len(), shape.parameters());
        assert!(
            net.to_text_v1(&[]).is_none(),
            "-1 is the committed shape only"
        );
    }
}

#[test]
fn a_network_reads_only_its_groups_in_feature_order() {
    let shape = Shape::new(&[InputGroup::Tires, InputGroup::Line], &[6]).unwrap();
    let net = random_net(&shape, 3);
    assert_eq!(
        net.features(),
        [0, 5, 6, 7, 8, 9, 10, 11, 12, 45, 46, 47, 48, 49, 50]
    );
    let mut x = [0.0; INPUTS];
    for (i, v) in x.iter_mut().enumerate() {
        *v = (i as f64 * 0.37).sin();
    }
    let mut act = Activations::for_net(&net);
    net.forward(&x, &mut act);
    let y = act.y;
    // By hand: the bias, then each weight times its input, in the order read.
    let layers = net.layers();
    let input: Vec<f64> = net.features().iter().map(|&i| x[i]).collect();
    let h: Vec<f64> = (0..6)
        .map(|j| {
            let mut z = layers[0].b[j];
            for (i, xi) in input.iter().enumerate() {
                z += layers[0].w[j * input.len() + i] * xi;
            }
            softsign(z)
        })
        .collect();
    for k in 0..OUTPUTS {
        let mut z = layers[1].b[k];
        for (i, hi) in h.iter().enumerate() {
            z += layers[1].w[k * 6 + i] * hi;
        }
        assert_eq!(z.to_bits(), y[k].to_bits());
    }
    assert_eq!(act.last_hidden(), h.as_slice());
    // Features of the groups it does not read change nothing.
    for i in (0..INPUTS).filter(|i| !net.features().contains(i)) {
        x[i] += 5.0;
    }
    net.forward(&x, &mut act);
    assert_eq!(act.y, y);
}

#[test]
fn the_committed_configuration_is_the_standard_one_and_valid_against_the_schema() {
    let mut cfg = Config::parse(COMMITTED).unwrap();
    cfg.check_with(&Resources::compiled().unwrap()).unwrap();
    assert_eq!(
        cfg,
        Config {
            threads: 1,
            ..Config::standard()
        }
    );
    assert_eq!(cfg.laps_cost(), 2016);
    // It round-trips through to_json.
    assert_eq!(Config::from_json(&cfg.to_json()).unwrap(), cfg);
    // The schema accepts it as committed, training_cars.redraw included.
    let v = validator();
    let mut doc: Value = serde_json::from_str(COMMITTED).unwrap();
    assert_eq!(doc["training_cars"]["redraw"], json!(true));
    assert!(v.is_valid(&doc), "the committed configuration is valid");
    // redraw is a boolean: the schema and the parser both refuse anything else.
    doc["training_cars"]["redraw"] = json!(1);
    assert!(!v.is_valid(&doc));
    let r = Config::from_json(&doc).expect_err("redraw 1");
    assert_eq!(r.setting, "/training_cars/redraw", "{}", r.message);
    // It is optional: without it the document is still valid.
    doc["training_cars"]
        .as_object_mut()
        .unwrap()
        .remove("redraw");
    assert!(v.is_valid(&doc));
    assert!(v.is_valid(&small()));
}

#[test]
fn every_limit_is_refused_at_both_ends_with_its_setting_named() {
    let v = validator();
    // (pointer, a value just outside, the legal end next to it)
    let ends: Vec<(&str, Value, Value)> = vec![
        ("/seed", json!(-1), json!(0)),
        ("/seed", json!(4_294_967_296u64), json!(4_294_967_295u64)),
        ("/hidden/0", json!(3), json!(4)),
        ("/hidden/0", json!(65), json!(64)),
        ("/iterations", json!(0), json!(1)),
        ("/iterations", json!(21), json!(20)),
        ("/runs", json!(3), json!(4)),
        ("/runs", json!(65), json!(64)),
        ("/laps", json!(0), json!(1)),
        ("/laps", json!(4), json!(3)),
        ("/training_cars/random_designs", json!(-1), json!(0)),
        ("/training_cars/random_designs", json!(33), json!(32)),
        ("/tracks/generated", json!(-1), json!(0)),
        ("/tracks/generated", json!(7), json!(6)),
        ("/race_share", json!(-0.01), json!(0.0)),
        ("/race_share", json!(1.01), json!(1.0)),
        ("/race_cars/min", json!(0), json!(1)),
        ("/race_cars/max", json!(5), json!(4)),
        ("/manners/push", json!(-0.1), json!(0.0)),
        ("/manners/push", json!(1.1), json!(1.0)),
        ("/manners/balanced", json!(-0.1), json!(0.0)),
        ("/manners/balanced", json!(1.1), json!(1.0)),
        ("/manners/save_tires", json!(-0.1), json!(0.0)),
        ("/manners/save_tires", json!(1.1), json!(1.0)),
        ("/manners/defend", json!(-0.1), json!(0.0)),
        ("/manners/defend", json!(1.1), json!(1.0)),
        ("/fit/epochs", json!(0), json!(1)),
        ("/fit/epochs", json!(9), json!(8)),
        ("/fit/final_epochs", json!(0), json!(1)),
        ("/fit/final_epochs", json!(13), json!(12)),
        ("/fit/lr_start", json!(0.000009), json!(0.00001)),
        ("/fit/lr_start", json!(0.0101), json!(0.01)),
        ("/fit/lr_end", json!(0.000009), json!(0.00001)),
        ("/fit/lr_end", json!(0.0101), json!(0.01)),
        ("/fit/batch", json!(31), json!(32)),
        ("/fit/batch", json!(1025), json!(1024)),
    ];
    for (pointer, outside, end) in ends {
        let mut doc = small();
        set(&mut doc, pointer, outside.clone());
        let r = Config::from_json(&doc).expect_err(pointer);
        assert_eq!(r.setting, pointer, "{outside}: {}", r.message);
        assert!(
            !v.is_valid(&doc),
            "the schema refuses {pointer} = {outside}"
        );
        let mut doc = small();
        set(&mut doc, pointer, end.clone());
        assert!(
            Config::from_json(&doc).is_ok(),
            "{pointer} = {end} is legal"
        );
        assert!(v.is_valid(&doc), "the schema accepts {pointer} = {end}");
    }

    // The other refusals: (an edit, the setting named, the schema refuses it too).
    type Edit = Box<dyn Fn(&mut Value)>;
    let cases: Vec<(Edit, &str, bool)> = vec![
        (Box::new(|d| set(d, "/hidden", json!([]))), "/hidden", true),
        (
            Box::new(|d| set(d, "/hidden", json!([8, 8, 8]))),
            "/hidden",
            true,
        ),
        (
            Box::new(|d| set(d, "/hidden/0", json!(8.5))),
            "/hidden/0",
            true,
        ),
        (
            Box::new(|d| set(d, "/hidden/0", json!("8"))),
            "/hidden/0",
            true,
        ),
        (
            Box::new(|d| set(d, "/inputs/0", json!("wings"))),
            "/inputs/0",
            true,
        ),
        (
            Box::new(|d| set(d, "/inputs/1", json!("tires"))),
            "/inputs/1",
            true,
        ),
        (
            Box::new(|d| set(d, "/inputs", json!("line"))),
            "/inputs",
            true,
        ),
        (Box::new(|d| set(d, "/seed", json!(1.5))), "/seed", true),
        (Box::new(|d| set(d, "/wings", json!(1))), "/wings", true),
        (
            Box::new(|d| set(d, "/fit/momentum", json!(0.9))),
            "/fit/momentum",
            true,
        ),
        (
            Box::new(|d| set(d, "/tracks/public/0", json!(""))),
            "/tracks/public/0",
            true,
        ),
        (
            Box::new(|d| set(d, "/tracks/public", json!(["long-reach", "long-reach"]))),
            "/tracks/public/1",
            true,
        ),
        (Box::new(|d| set(d, "/noise", json!("yes"))), "/noise", true),
        (Box::new(|d| set(d, "/kicks", json!(1))), "/kicks", true),
        (
            Box::new(|d| set(d, "/training_cars/reference", json!(null))),
            "/training_cars/reference",
            true,
        ),
        (
            Box::new(|d| {
                d.as_object_mut().unwrap().remove("fit");
            }),
            "/fit",
            true,
        ),
        (
            Box::new(|d| {
                d["fit"].as_object_mut().unwrap().remove("batch");
            }),
            "/fit/batch",
            true,
        ),
        // Beyond the schema's types and ranges: rules its descriptions state.
        (
            Box::new(|d| set(d, "/tracks", json!({ "public": [], "generated": 0 }))),
            "/tracks",
            false,
        ),
        (
            Box::new(|d| {
                set(
                    d,
                    "/manners",
                    json!({ "push": 0, "balanced": 0, "save_tires": 0, "defend": 0 }),
                )
            }),
            "/manners",
            false,
        ),
        (
            Box::new(|d| set(d, "/race_cars", json!({ "min": 3, "max": 2 }))),
            "/race_cars",
            false,
        ),
        (
            Box::new(|d| {
                set(
                    d,
                    "/training_cars",
                    json!({ "reference": false, "baselines": false, "random_designs": 0 }),
                )
            }),
            "/training_cars",
            false,
        ),
    ];
    for (edit, pointer, schema_refuses) in cases {
        let mut doc = small();
        edit(&mut doc);
        let r = Config::from_json(&doc).expect_err(pointer);
        assert_eq!(r.setting, pointer, "{doc}: {}", r.message);
        assert!(!r.message.is_empty());
        assert_eq!(!v.is_valid(&doc), schema_refuses, "the schema on {pointer}");
    }
    assert_eq!(Config::parse("{").unwrap_err().setting, "");
    assert_eq!(Config::parse("[]").unwrap_err().setting, "");

    // A public track that is not in the repository, named by its place in the list.
    let mut doc = small();
    set(&mut doc, "/tracks/public", json!(["long-reach", "nowhere"]));
    let mut cfg = Config::from_json(&doc).unwrap();
    let r = cfg.check_with(&Resources::compiled().unwrap()).unwrap_err();
    assert_eq!(r.setting, "/tracks/public/1");
    // Integers may be written with a zero fraction, as JSON Schema allows.
    let mut doc = small();
    set(&mut doc, "/runs", json!(8.0));
    assert_eq!(Config::from_json(&doc).unwrap().runs, 8);
    assert!(v.is_valid(&doc));
}

#[test]
fn public_tracks_are_trained_in_the_repository_order_whatever_the_order_given() {
    let res = Resources::compiled().unwrap();
    let mut a = small();
    set(
        &mut a,
        "/tracks/public",
        json!(["long-reach", "copper-quay"]),
    );
    let mut b = small();
    set(
        &mut b,
        "/tracks/public",
        json!(["copper-quay", "long-reach"]),
    );
    let mut ca = Config::from_json(&a).unwrap();
    let mut cb = Config::from_json(&b).unwrap();
    ca.check_with(&res).unwrap();
    cb.check_with(&res).unwrap();
    assert_eq!(ca, cb);
    assert_eq!(ca.tracks.public, ["copper-quay", "long-reach"]);
}

#[test]
fn the_repository_resources_are_the_compiled_ones() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    assert_eq!(
        Resources::from_repo(&root).unwrap(),
        Resources::compiled().unwrap()
    );
}

#[test]
fn a_small_job_gives_the_same_weights_on_one_and_four_threads_and_twice() {
    let res = Resources::compiled().unwrap();
    let mut cfg = Config::from_json(&small()).unwrap();
    cfg.check_with(&res).unwrap();
    let run = |threads: usize| {
        let mut c = cfg.clone();
        c.threads = threads;
        let mut lines = Vec::new();
        let t = train::train_with(&c, &res, &mut |p| lines.push(p.clone())).unwrap();
        (train::weights_text_v2(&cfg, &t), lines, t)
    };
    let (one, lines_one, t) = run(1);
    let (four, lines_four, _) = run(4);
    let (again, _, _) = run(4);
    assert_eq!(one, four);
    assert_eq!(one, again);
    assert_eq!(lines_one, lines_four);
    // The network is of the configured shape, and the file reads back as that network.
    assert_eq!(t.net.shape().hidden(), &[12, 8]);
    assert_eq!(
        t.net.shape().groups(),
        [InputGroup::Line, InputGroup::Profile, InputGroup::Tires]
    );
    assert_eq!(Net::parse_given(&one).unwrap(), t.net);
    // Progress: one line per iteration, laps used growing by runs x laps.
    assert_eq!(lines_one.len(), 2);
    assert_eq!(
        lines_one.iter().map(|p| p.laps_used).collect::<Vec<_>>(),
        [4, 8]
    );
    assert_eq!(
        lines_one[0].rollouts.runs, 0,
        "the teacher drives the first"
    );
    assert!(
        lines_one
            .iter()
            .all(|p| p.loss.is_finite() && p.samples > 0)
    );
    assert_eq!(lines_one[1].samples, t.samples);
    // Another seed trains another network.
    let mut other = cfg.clone();
    other.seed += 1;
    let t2 = train::train_with(&other, &res, &mut |_| {}).unwrap();
    assert_ne!(t2.net, t.net);
}

#[test]
fn a_network_of_another_shape_drives_a_race_and_the_committed_one_as_data_is_no_change() {
    let tracks = fixtures::public_tracks().unwrap();
    let (_, track) = &tracks[2];
    let reference = fixtures::reference().unwrap();
    let entries = fixtures::baseline_designs().unwrap();
    let args: crate::RaceArgs = serde_json::from_value(json!({
        "cars": [
            { "car_id": "a", "name": "A", "design": entries[1].1 },
            { "car_id": "i", "name": "I", "design": reference,
              "driver": { "kind": "instinct", "radio": [{ "t_s": 20.0, "command": "push" }] } }
        ],
        "ruleset": fixtures::ruleset().unwrap(), "track": track, "laps": 1, "seed": 4,
    }))
    .unwrap();
    let plain = seat::run_race(&args, None).unwrap();
    let as_data = seat::run_race(&args, Some(Arc::new(Net::compiled().unwrap()))).unwrap();
    assert_eq!(
        serde_json::to_string(&as_data).unwrap(),
        serde_json::to_string(&plain).unwrap()
    );
    let shape = Shape::new(&[InputGroup::Line, InputGroup::Profile], &[10]).unwrap();
    let other = seat::run_race(&args, Some(Arc::new(random_net(&shape, 9)))).unwrap();
    let r = other.into_response().unwrap();
    let block = r.replay.as_ref().unwrap().instinct.as_ref().unwrap();
    assert_eq!(block.layer_size, 10);
    assert_eq!(block.trace.len() % 13, 0);
    assert_ne!(
        r.result.replay_hash,
        plain.into_response().unwrap().result.replay_hash
    );
    let _ = Command::Balanced;
}

/// The committed network's evaluation as it was before shapes existed (fixed arrays), for a
/// comparison with the general one: the same bits, and how long each takes.
fn forward_fixed(net: &Net, x: &[f64; INPUTS]) -> [f64; OUTPUTS] {
    let l = net.layers();
    let (w1, b1, w2, b2, w3, b3) = (&l[0].w, &l[0].b, &l[1].w, &l[1].b, &l[2].w, &l[2].b);
    let mut h1 = [0.0; HIDDEN_1];
    let mut h2 = [0.0; LAYER_SIZE];
    let mut y = [0.0; OUTPUTS];
    for j in 0..HIDDEN_1 {
        let row = &w1[j * INPUTS..(j + 1) * INPUTS];
        let mut z = b1[j];
        for (w, xi) in row.iter().zip(x) {
            z += w * xi;
        }
        h1[j] = softsign(z);
    }
    for j in 0..LAYER_SIZE {
        let row = &w2[j * HIDDEN_1..(j + 1) * HIDDEN_1];
        let mut z = b2[j];
        for (w, h) in row.iter().zip(&h1) {
            z += w * h;
        }
        h2[j] = softsign(z);
    }
    for j in 0..OUTPUTS {
        let row = &w3[j * LAYER_SIZE..(j + 1) * LAYER_SIZE];
        let mut z = b3[j];
        for (w, h) in row.iter().zip(&h2) {
            z += w * h;
        }
        y[j] = z;
    }
    y
}

#[test]
fn every_evaluation_path_gives_the_old_bits_and_the_times_are_printed() {
    let net = Net::compiled().unwrap();
    let mut rng = crate::rng::Rng::new(5);
    let inputs: Vec<[f64; INPUTS]> = (0..2000)
        .map(|_| std::array::from_fn(|_| rng.range(-2.0, 2.0)))
        .collect();
    let mut act = Activations::for_net(&net);
    let mut general = Activations::for_net(&net);
    for x in &inputs {
        net.forward(x, &mut act);
        net.forward_general(x, &mut general);
        let fixed = forward_fixed(&net, x);
        assert!(
            act.y
                .iter()
                .zip(&fixed)
                .all(|(a, b)| a.to_bits() == b.to_bits())
        );
        assert!(
            general
                .y
                .iter()
                .zip(&fixed)
                .all(|(a, b)| a.to_bits() == b.to_bits())
        );
        assert_eq!(act, general);
    }
    // Timing, printed only (a busy machine makes any bound flaky).
    let rounds = 50;
    let n = (rounds * inputs.len()) as f64;
    let mut sink = 0.0;
    let mut time = |f: &mut dyn FnMut(&[f64; INPUTS]) -> f64| {
        let t = std::time::Instant::now();
        for _ in 0..rounds {
            for x in &inputs {
                sink += f(x);
            }
        }
        1e6 * t.elapsed().as_secs_f64() / n
    };
    let fast = time(&mut |x| {
        net.forward(x, &mut act);
        act.y[0]
    });
    let gen_us = time(&mut |x| {
        net.forward_general(x, &mut general);
        general.y[0]
    });
    let old = time(&mut |x| forward_fixed(&net, x)[0]);
    eprintln!(
        "forward per evaluation: committed fast path {fast:.3} us, general {gen_us:.3} us, \
         the code before shapes {old:.3} us ({sink:.1})"
    );
}
