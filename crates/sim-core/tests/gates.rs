//! Timing gates: geometry invariants on hard layouts and on random tracks.

#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.

use serde_json::{Value, json};
use sim_core::track::{Gate, GateKind};
use sim_core::{Track, TrackModel};

fn model(value: Value) -> Result<TrackModel, sim_core::SimError> {
    TrackModel::new(&serde_json::from_value::<Track>(value).unwrap())
}

fn intersects(a: &Gate, b: &Gate) -> bool {
    let (p, r) = (a.left, [a.right[0] - a.left[0], a.right[1] - a.left[1]]);
    let (q, s) = (b.left, [b.right[0] - b.left[0], b.right[1] - b.left[1]]);
    let denom = r[0] * s[1] - r[1] * s[0];
    if denom == 0.0 {
        return false;
    }
    let w = [q[0] - p[0], q[1] - p[1]];
    let t = (w[0] * s[1] - w[1] * s[0]) / denom;
    let u = (w[0] * r[1] - w[1] * r[0]) / denom;
    (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u)
}

/// Every invariant gates must satisfy.
fn check_gates(m: &TrackModel, label: &str) {
    let gates = m.gates();
    let half = m.width_m() / 2.0;
    let length = m.length_m();
    assert!(gates.len() >= 3, "{label}");
    assert_eq!(gates[0].kind, GateKind::Start, "{label}");
    assert_eq!(gates[0].s_m, 0.0, "{label}");
    let sectors = m.sector_starts_m();
    for (k, sector) in [(2u8, sectors[1]), (3u8, sectors[2])] {
        assert!(
            gates
                .iter()
                .any(|g| g.kind == GateKind::Sector(k) && g.s_m == sector),
            "{label}: sector {k} gate"
        );
    }
    for (i, g) in gates.iter().enumerate() {
        // Ordered, about 10 m apart.
        let next = gates.get(i + 1).map_or(length, |n| n.s_m);
        assert!(next > g.s_m, "{label}: gate {i} out of order");
        assert!(
            next - g.s_m < 16.0,
            "{label}: gap after gate {i} is {}",
            next - g.s_m
        );
        // The center is on the centerline.
        let p = m.point_at(g.s_m);
        assert!(
            (p.x - g.center[0]).hypot(p.y - g.center[1]) < 1e-9,
            "{label}: gate {i} center"
        );
        // Spans the whole track width on both sides, and no more than the run-off.
        let left = (g.left[0] - g.center[0]).hypot(g.left[1] - g.center[1]);
        let right = (g.right[0] - g.center[0]).hypot(g.right[1] - g.center[1]);
        assert!(
            left >= half - 1e-9 && right >= half - 1e-9,
            "{label}: gate {i} spans {left} / {right}"
        );
        assert!(
            left <= half + 10.0 + 1e-9 && right <= half + 10.0 + 1e-9,
            "{label}: gate {i}"
        );
        // Perpendicular to the direction of travel.
        let along =
            (g.right[0] - g.left[0]) * g.tangent[0] + (g.right[1] - g.left[1]) * g.tangent[1];
        assert!(along.abs() < 1e-6, "{label}: gate {i} not perpendicular");
    }
    for i in 0..gates.len() {
        for j in (i + 1)..gates.len() {
            assert!(
                !intersects(&gates[i], &gates[j]),
                "{label}: gates {i} and {j} cross"
            );
        }
    }
    // No gate reaches onto another part of the track: every point of a gate beyond its own
    // edge projects back onto (about) the gate's own place on the centerline.
    for (i, g) in gates.iter().enumerate() {
        for f in 0..=40 {
            let t = f64::from(f) / 40.0;
            let x = g.left[0] + (g.right[0] - g.left[0]) * t;
            let y = g.left[1] + (g.right[1] - g.left[1]) * t;
            let proj = m.project(x, y);
            if proj.distance_m <= half {
                let mut ds = (proj.s_m - g.s_m).abs();
                ds = ds.min(length - ds);
                assert!(
                    ds < 2.0 * half + 2.0,
                    "{label}: gate {i} reaches another part of the track (s {})",
                    proj.s_m
                );
            }
        }
    }
}

/// A path of straights and arcs: `(length, turn)` pieces, where `turn` is the heading change
/// in radians (positive turns right), sampled into control points about every 1.5 m.
fn path(pieces: &[(f64, f64)]) -> Vec<[f64; 2]> {
    // Integrate in fine steps and keep a point every 1.5 m of arc length, so the spacing is
    // even regardless of piece boundaries.
    let total: f64 = pieces.iter().map(|p| p.0).sum();
    let spacing = total / (total / 1.5).round();
    let (mut x, mut y, mut h) = (0.0_f64, 0.0_f64, 0.0_f64);
    let mut points = vec![[x, y]];
    let mut travelled = 0.0;
    let mut next_mark = spacing;
    for &(length, turn) in pieces {
        let n = (length / 0.01).ceil().max(1.0) as usize;
        let (ds, dh) = (length / n as f64, turn / n as f64);
        for _ in 0..n {
            let chord = if dh.abs() > 1e-15 {
                2.0 * ds / dh * (dh / 2.0).sin()
            } else {
                ds
            };
            x += chord * (h + dh / 2.0).cos();
            y += chord * (h + dh / 2.0).sin();
            h += dh;
            travelled += ds;
            if travelled >= next_mark - 1e-9 {
                points.push([x, y]);
                next_mark += spacing;
            }
        }
    }
    // The last point closes onto the first.
    let last = points.pop().unwrap();
    assert!(
        last[0].hypot(last[1]) < 1e-3,
        "path does not close: {last:?}"
    );
    points
}

/// An arc of radius `r` turning `angle` (positive right), with spiral transitions of length
/// `spiral` at both ends (curvature ramping linearly in 8 pieces), so the spline through it
/// has no curvature step to overshoot.
fn eased_arc(r: f64, angle: f64, spiral: f64) -> Vec<(f64, f64)> {
    let k = angle.signum() / r;
    let pieces = 8;
    let piece = spiral / f64::from(pieces);
    let ramp: Vec<f64> = (0..pieces)
        .map(|i| k * (f64::from(i) + 0.5) / f64::from(pieces))
        .collect();
    let turned: f64 = ramp.iter().map(|kk| kk * piece).sum();
    let mut out: Vec<(f64, f64)> = ramp.iter().map(|kk| (piece, kk * piece)).collect();
    let body = angle - 2.0 * turned;
    out.push((body.abs() * r, body));
    out.extend(ramp.iter().rev().map(|kk| (piece, kk * piece)));
    out
}

/// A light-bulb turn of radius `r`: left `a`, right `pi + 2a`, left `a`, eased. It reverses
/// the heading and comes back offset to the right of where it started.
fn bulb(r: f64, a: f64) -> Vec<(f64, f64)> {
    let spiral = (0.6 * r * a).max(1.0);
    let mut out = eased_arc(r, -a, spiral);
    out.extend(eased_arc(r, std::f64::consts::PI + 2.0 * a, spiral));
    out.extend(eased_arc(r, -a, spiral));
    out
}

/// How far to the right of its entry a bulb ends.
fn bulb_offset(r: f64, a: f64) -> f64 {
    let (mut x, mut y, mut h) = (0.0_f64, 0.0_f64, 0.0_f64);
    for (length, turn) in bulb(r, a) {
        let n = 2000;
        for _ in 0..n {
            let (ds, dh) = (length / n as f64, turn / n as f64);
            x += ds * (h + dh / 2.0).cos();
            y += ds * (h + dh / 2.0).sin();
            h += dh;
        }
    }
    let _ = x;
    y
}

/// The bulb angle that puts the return `offset` meters to the right.
fn bulb_angle(r: f64, offset: f64) -> f64 {
    let (mut lo, mut hi) = (0.0, 1.5);
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        // A wider bulb (larger a) brings the return closer to the entry.
        if bulb_offset(r, mid) > offset {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

/// Two antiparallel straights `gap` meters apart center to center, joined by bulbs.
fn bulb_track(width: f64, gap: f64, r: f64) -> Value {
    let a = bulb_angle(r, gap);
    let mut pieces = vec![(150.0, 0.0)];
    pieces.extend(bulb(r, a));
    pieces.push((150.0, 0.0));
    pieces.extend(bulb(r, a));
    json!({ "id": "bulbs", "name": "Bulbs", "kind": "mixed", "width_m": width, "control_points": path(&pieces) })
}

#[test]
fn tight_hairpin() {
    // Width 12, a stadium whose two eased hairpins have an 8.5 m radius (the minimum is 7 m).
    let r = 8.5;
    let mut pieces = vec![(200.0, 0.0)];
    pieces.extend(eased_arc(r, std::f64::consts::PI, 6.0));
    pieces.push((200.0, 0.0));
    pieces.extend(eased_arc(r, std::f64::consts::PI, 6.0));
    let t = json!({ "id": "hairpin", "name": "Hairpin", "kind": "tight", "width_m": 12, "control_points": path(&pieces) });
    let m = model(t).unwrap_or_else(|e| panic!("{}", e.message));
    assert!(m.min_radius_m() < 9.0, "not tight: {}", m.min_radius_m());
    check_gates(&m, "tight hairpin");
}

#[test]
fn two_straights_one_meter_apart() {
    // Width 10, straights 11 m apart center to center: 1 m between their edges.
    let m = model(bulb_track(10.0, 11.0, 12.0)).unwrap_or_else(|e| panic!("{}", e.message));
    // The layout really has the other straight 11 m to the right of the first one's middle.
    let p = m.point_at(75.0);
    let (x, y) = (p.x - 11.0 * p.heading.sin(), p.y + 11.0 * p.heading.cos());
    let other = m.project(x, y);
    assert!(other.distance_m < 0.05, "{}", other.distance_m);
    assert!((other.s_m - 75.0).abs() > 100.0);
    check_gates(&m, "two straights 1 m apart");
}

#[test]
fn near_touching_return() {
    // Width 10, straights 10.3 m apart: 30 cm between the edges, and the bulbs' necks pass
    // close to their own entries.
    let m = model(bulb_track(10.0, 10.3, 9.0)).unwrap_or_else(|e| panic!("{}", e.message));
    check_gates(&m, "near-touching return");
}

#[test]
fn random_tracks_have_valid_gates() {
    let mut rng = sim_core::rng::Rng::new(2026);
    let mut checked = 0;
    for _ in 0..200 {
        let n = 6 + rng.below(14) as usize;
        let scale = rng.range(150.0, 900.0);
        let points: Vec<[f64; 2]> = (0..n)
            .map(|i| {
                let a = 2.0 * std::f64::consts::PI * (i as f64 + rng.range(-0.35, 0.35)) / n as f64;
                let r = scale * rng.range(0.45, 1.0);
                [r * a.cos(), r * a.sin()]
            })
            .collect();
        let width = rng.range(8.0, 20.0);
        let t = json!({ "id": "r", "name": "R", "kind": "generated", "width_m": width, "control_points": points });
        if let Ok(m) = model(t) {
            check_gates(&m, &format!("random track {checked}"));
            checked += 1;
        }
    }
    assert!(checked >= 50, "only {checked} random tracks were valid");
}
