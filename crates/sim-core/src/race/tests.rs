//! Unit tests of the race internals.

use super::incidents::CarIncidents;
use super::{OVERTAKE_HOLD_S, Order};
use crate::vehicle::DT;

#[test]
fn a_later_contact_is_not_attached_to_an_earlier_incident() {
    let mut inc = CarIncidents::new("a", 1000.0);
    inc.last_contact = Some((10.0, "b".into()));
    inc.track_limits(5.0, 1, 100.0, 5.0);
    let detail = inc.list[0].detail.clone().unwrap();
    assert!(!detail.contains("after contact"), "{detail}");
    // Within 3 s after it, it is.
    inc.track_limits(12.0, 1, 200.0, 5.0);
    let detail = inc.list[1].detail.clone().unwrap();
    assert!(
        detail.contains("after contact with b at 10.00 s"),
        "{detail}"
    );
}

/// Feeds an order tracker one progress pair per physics step from `t0`, returning the passes.
fn feed(o: &mut Order, t0: f64, series: &[(f64, f64)]) -> Vec<(f64, bool)> {
    series
        .iter()
        .enumerate()
        .filter_map(|(k, &(a, b))| o.observe(a, b, t0 + (k + 1) as f64 * DT))
        .collect()
}

fn steps(seconds: f64) -> usize {
    (seconds / DT).round() as usize
}

#[test]
fn a_pass_counts_once_it_has_held_for_two_seconds() {
    let mut o = Order {
        first_ahead: true,
        ..Order::default()
    };
    // Car b moves ahead and stays there.
    let series = vec![(10.0, 11.0); steps(OVERTAKE_HOLD_S) + 2];
    let passes = feed(&mut o, 0.0, &series);
    assert_eq!(passes.len(), 1);
    let (since, first_passed) = passes[0];
    assert!(!first_passed);
    assert!(
        (since - DT).abs() < 1e-12,
        "stamped when the order changed: {since}"
    );
}

#[test]
fn a_lead_lost_for_one_step_restarts_the_hold() {
    let mut o = Order {
        first_ahead: true,
        ..Order::default()
    };
    // Ahead for 1.5 s, back behind for a single physics step (shorter than a replay frame),
    // ahead again for 1.5 s: never held for 2 s.
    let mut series = vec![(10.0, 11.0); steps(1.5)];
    series.push((12.0, 11.0));
    series.extend(vec![(10.0, 11.0); steps(1.5)]);
    assert!(feed(&mut o, 0.0, &series).is_empty());
    // Equal progress interrupts as well.
    let mut o = Order {
        first_ahead: true,
        ..Order::default()
    };
    let mut series = vec![(10.0, 11.0); steps(1.5)];
    series.push((11.0, 11.0));
    series.extend(vec![(10.0, 11.0); steps(1.5)]);
    assert!(feed(&mut o, 0.0, &series).is_empty());
}

#[test]
fn a_pass_held_up_to_the_flag_is_settled_at_the_crossing() {
    let mut o = Order {
        first_ahead: true,
        ..Order::default()
    };
    // Ahead for exactly the hold time by the moment the passer takes the flag, between two
    // checks.
    let series = vec![(10.0, 11.0); steps(OVERTAKE_HOLD_S) - 1];
    assert!(feed(&mut o, 0.0, &series).is_empty());
    let flag = DT + OVERTAKE_HOLD_S + 0.001;
    assert_eq!(o.settle(flag), Some((DT, false)));
    // Settled: nothing more.
    assert_eq!(o.observe(12.0, 11.0, 100.0), None);
    // Held for less than the hold time: no pass.
    let mut o = Order {
        first_ahead: true,
        ..Order::default()
    };
    feed(&mut o, 0.0, &vec![(10.0, 11.0); steps(1.0)]);
    assert_eq!(o.settle(1.5), None);
}

/// The smoke test's race with the instinct in the last car and a radio log.
fn instinct_race() -> crate::RaceArgs {
    let reference = include_str!("../../../../schemas/examples/design.reference.json");
    let minimal = include_str!("../../../../schemas/examples/design.minimal.json");
    let text = format!(
        r#"{{
            "cars": [
                {{ "car_id": "a", "name": "A", "design": {reference} }},
                {{ "car_id": "b", "name": "B", "design": {minimal} }},
                {{ "car_id": "c", "name": "C", "design": {reference},
                   "driver": {{ "kind": "instinct", "radio": [
                       {{ "t_s": 3.0, "command": "push" }},
                       {{ "t_s": 18.5, "command": "save_tires" }},
                       {{ "t_s": 33.0, "command": "defend" }}
                   ] }} }}
            ],
            "ruleset": {rules},
            "track": {track},
            "laps": 2,
            "seed": 7
        }}"#,
        rules = include_str!("../../../../rules/gt3-v1.json"),
        track = include_str!("../../../../schemas/examples/track.example.json"),
    );
    serde_json::from_str(&text).unwrap()
}

/// A status taken in passing during a full race is the status of a race stopped there: what
/// the race does later never reaches back.
#[test]
fn a_status_in_passing_is_the_status_of_a_race_stopped_there() {
    let args = instinct_race();
    let instinct = args.instinct_car();
    let mut make = |i: usize,
                    spec: &crate::CarSpec,
                    track: &crate::TrackModel,
                    seed: u32,
                    line: &crate::driver::RacingLine|
     -> Box<dyn super::RaceDriver> {
        if Some(i) == instinct {
            Box::new(super::instinct::Seat::new(spec, track, line, seed))
        } else {
            Box::new(crate::driver::Driver::with_line(spec, track, line, seed))
        }
    };
    // Before the start, during the launch, across radio calls, and late in the race.
    let probes: Vec<u64> = vec![0, 1, 100, 719, 720, 4439, 4440, 7919, 7920, 9000, 12_000];
    let (out, statuses) =
        super::run_core(&args.request, &args.drivers, None, &mut make, &probes).unwrap();
    assert!(out.into_response().is_some());
    assert_eq!(statuses.len(), probes.len());
    for (k, passing) in probes.iter().zip(&statuses) {
        assert_eq!(passing.t_s, *k as f64 / crate::STEP_HZ);
        if *k == 0 {
            // stop_at_s is above 0: the earliest stop is after the first step.
            continue;
        }
        let t = passing.t_s;
        let (stopped, _) =
            super::run_core(&args.request, &args.drivers, Some(t), &mut make, &[]).unwrap();
        let stopped = stopped.into_status().unwrap();
        assert_eq!(
            serde_json::to_string(&stopped).unwrap(),
            serde_json::to_string(passing).unwrap(),
            "step {k}"
        );
    }
    // The command in force follows the radio: each call is in force from the step at its time.
    let command = |i: usize| statuses[i].cars[2].command;
    use crate::Command::{Balanced, Defend, Push, SaveTires};
    let expected = [
        Balanced, Balanced, Balanced, Balanced, Push, Push, SaveTires, SaveTires, Defend, Defend,
        Defend,
    ];
    for (i, c) in expected.iter().enumerate() {
        assert_eq!(command(i), Some(*c), "step {}", probes[i]);
    }
}
