#![allow(clippy::disallowed_methods)] // Test-side geometry need not match WASM bit for bit.
//! Track geometry derivation, rejection of bad tracks, and centerline projection.

mod common;

use serde_json::{Value, json};
use sim_core::{ErrorCode, Track, TrackModel, TurnDirection, api};

use common::{SchemaSet, read_repo_json};

fn track(value: Value) -> Track {
    serde_json::from_value(value).unwrap()
}

fn example() -> Value {
    read_repo_json("schemas/examples/track.example.json")
}

/// A circle of `radius` through `n` control points, driven clockwise on screen.
fn circle(radius: f64, n: usize, width: f64) -> Value {
    let points: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let a = 2.0 * std::f64::consts::PI * i as f64 / n as f64;
            [radius * a.cos(), radius * a.sin()]
        })
        .collect();
    json!({ "id": "circle", "name": "Circle", "kind": "mixed", "width_m": width, "control_points": points })
}

#[test]
fn geometry_follows_the_schema_and_its_invariants() {
    let schemas = SchemaSet::load();
    for value in [
        example(),
        read_repo_json("schemas/examples/track.generated.json"),
    ] {
        let geometry = api::track_geometry(&track(value.clone())).unwrap();
        let json = serde_json::to_value(&geometry).unwrap();
        schemas.validate("track-geometry", &json).unwrap();

        let n = geometry.centerline.len();
        assert!(n >= 8);
        assert_eq!(
            geometry.length_m,
            geometry.ds_m * n as f64,
            "length = ds * n exactly"
        );
        assert!((1.5..=2.5).contains(&geometry.ds_m), "ds {}", geometry.ds_m);
        assert_eq!(geometry.left_edge.len(), n);
        assert_eq!(geometry.right_edge.len(), n);
        assert_eq!(geometry.curvature.len(), n);
        assert_eq!(geometry.sector_starts_m[0], 0.0);
        assert!((geometry.sector_starts_m[1] - geometry.length_m / 3.0).abs() < 1e-3);
        assert!((geometry.sector_starts_m[2] - 2.0 * geometry.length_m / 3.0).abs() < 1e-3);

        // The first sample is the first control point and the start pose.
        let first = value["control_points"][0].as_array().unwrap();
        assert!((geometry.centerline[0][0] - first[0].as_f64().unwrap()).abs() < 1e-3);
        assert!((geometry.centerline[0][1] - first[1].as_f64().unwrap()).abs() < 1e-3);
        assert_eq!(geometry.start.x, geometry.centerline[0][0]);
        assert_eq!(geometry.start.y, geometry.centerline[0][1]);

        // Samples are about ds apart, edges are half a width out, bounds hold every edge point.
        let half = geometry.width_m / 2.0;
        for i in 0..n {
            let [x0, y0] = geometry.centerline[i];
            let [x1, y1] = geometry.centerline[(i + 1) % n];
            let gap = ((x1 - x0).powi(2) + (y1 - y0).powi(2)).sqrt();
            assert!(
                (gap - geometry.ds_m).abs() < 0.02 * geometry.ds_m,
                "gap {gap} at {i}"
            );
            for edge in [&geometry.left_edge, &geometry.right_edge] {
                let [ex, ey] = edge[i];
                let d = ((ex - x0).powi(2) + (ey - y0).powi(2)).sqrt();
                assert!((d - half).abs() < 2e-3, "edge {d} at {i}");
                assert!(ex >= geometry.bounds.min_x && ex <= geometry.bounds.max_x);
                assert!(ey >= geometry.bounds.min_y && ey <= geometry.bounds.max_y);
            }
        }

        // Corners: 1-based ids in apex order, consistent direction and radius.
        assert!(!geometry.corners.is_empty());
        for (i, c) in geometry.corners.iter().enumerate() {
            assert_eq!(c.id as usize, i + 1);
            if i > 0 {
                assert!(c.apex_m >= geometry.corners[i - 1].apex_m);
            }
            let k = geometry.curvature[(c.apex_m / geometry.ds_m).round() as usize % n];
            assert_eq!(k > 0.0, c.direction == TurnDirection::Right);
            assert!((1.0 / k.abs() - c.min_radius_m).abs() < 0.05 * c.min_radius_m);
        }
        // Deterministic.
        assert_eq!(api::track_geometry(&track(value)).unwrap(), geometry);
    }
}

#[test]
fn a_circle_has_its_length_and_curvature() {
    // A Catmull-Rom spline only approximates a circle: its curvature ripples between the
    // control points, less with more points.
    let geometry = api::track_geometry(&track(circle(100.0, 32, 12.0))).unwrap();
    let true_length = 2.0 * std::f64::consts::PI * 100.0;
    assert!(
        (geometry.length_m - true_length).abs() < 0.002 * true_length,
        "{}",
        geometry.length_m
    );
    let n = geometry.curvature.len() as f64;
    let mean = geometry.curvature.iter().sum::<f64>() / n;
    assert!((mean - 0.01).abs() < 1e-4, "mean curvature {mean}");
    for k in &geometry.curvature {
        assert!(
            (k - 0.01).abs() < 0.001,
            "curvature {k} (clockwise is positive)"
        );
    }
    // Driving clockwise on screen, the right edge is on the inside.
    let [rx, ry] = geometry.right_edge[0];
    assert!((rx * rx + ry * ry).sqrt() < 100.0);
}

#[test]
fn bad_tracks_are_rejected_with_the_right_code() {
    let cases: Vec<(Value, ErrorCode, &str)> = vec![
        (
            json!({ "id": "eight", "name": "Eight", "kind": "mixed", "width_m": 10,
                    "control_points": [[0, 0], [200, 200], [400, 0], [200, -200], [0, 1], [-200, 200], [-400, 0], [-200, -200]] }),
            ErrorCode::InvalidTrack,
            "overlaps itself",
        ),
        (
            json!({ "id": "dup", "name": "Dup", "kind": "mixed", "width_m": 10,
                    "control_points": [[0, 0], [0.5, 0], [200, 0], [200, 200], [0, 200]] }),
            ErrorCode::InvalidTrack,
            "less than 1 m",
        ),
        (
            circle(5.0, 8, 12.0),
            ErrorCode::InvalidTrack,
            "half the track width",
        ),
        (
            json!({ "id": "close", "name": "Close", "kind": "mixed", "width_m": 12,
                    "control_points": [[0, 0], [300, 0], [300, 8], [0, 8], [-50, 4]] }),
            ErrorCode::InvalidTrack,
            "",
        ),
        (
            json!({ "id": "few", "name": "Few", "kind": "mixed", "width_m": 10, "control_points": [[0, 0], [100, 0], [0, 100]] }),
            ErrorCode::InvalidRequest,
            "at least 4",
        ),
        (
            json!({ "id": "narrow", "name": "N", "kind": "mixed", "width_m": 4, "control_points": [[0, 0], [100, 0], [100, 100], [0, 100]] }),
            ErrorCode::InvalidRequest,
            "width_m",
        ),
        (
            json!({ "id": "Bad Id", "name": "N", "kind": "mixed", "width_m": 10, "control_points": [[0, 0], [100, 0], [100, 100], [0, 100]] }),
            ErrorCode::InvalidRequest,
            "id",
        ),
    ];
    for (value, code, needle) in cases {
        let id = value["id"].clone();
        let err = api::track_geometry(&track(value)).unwrap_err();
        assert_eq!(err.code, code, "{id}: {}", err.message);
        assert!(err.message.contains(needle), "{id}: {}", err.message);
    }
}

#[test]
fn projection_recovers_distance_and_offset() {
    let model = TrackModel::new(&track(example())).unwrap();
    let length = model.length_m();
    let mut hint = 0.0;
    let mut s = 0.0;
    while s < length {
        for offset in [-5.0, 0.0, 3.0] {
            let p = model.point_at(s);
            // Right of the direction of travel is (-sin h, cos h).
            let (x, y) = (
                p.x - offset * p.heading.sin(),
                p.y + offset * p.heading.cos(),
            );
            let global = model.project(x, y);
            let near = model.project_near(x, y, hint);
            assert_eq!(
                global, near,
                "near search must agree with the global one at {s}"
            );
            let ds = (global.s_m - s + length / 2.0).rem_euclid(length) - length / 2.0;
            // Projection is onto the sampled polyline (chords 2 m long), so a point off a
            // curve lands a few centimeters along from where the smooth normal would put it.
            let tolerance = if offset == 0.0 { 0.02 } else { 0.15 };
            assert!(
                ds.abs() < tolerance,
                "s {s}, offset {offset}: got {}",
                global.s_m
            );
            assert!(
                (global.offset_m - offset).abs() < 0.05,
                "offset {offset} at {s}: {}",
                global.offset_m
            );
        }
        hint = s;
        s += 7.3;
    }
    // Far from the hint, the fallback still finds the right place.
    let p = model.point_at(length / 2.0);
    let far = model.project_near(p.x, p.y, 0.0);
    assert!((far.s_m - length / 2.0).abs() < 0.05);
}
