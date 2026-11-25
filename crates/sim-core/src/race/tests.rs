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
