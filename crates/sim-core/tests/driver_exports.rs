//! The driver's exports through the public API: generated tracks and the theoretical lap.

mod common;

use sim_core::{TrackKind, TrackModel, api};

use common::SchemaSet;

#[test]
fn generated_tracks_are_valid_repeatable_and_differ_by_seed() {
    let schemas = SchemaSet::load();
    let seeds = [0u32, 1, 7, 42, 1000, u32::MAX];
    let mut centerlines = Vec::new();
    for seed in seeds {
        let track =
            api::generate_track(seed).unwrap_or_else(|e| panic!("seed {seed}: {}", e.message));
        let value = serde_json::to_value(&track).unwrap();
        schemas
            .validate("track", &value)
            .unwrap_or_else(|err| panic!("seed {seed}: {err}"));
        assert_eq!(track.kind, TrackKind::Generated, "seed {seed}");
        assert_eq!(track.generator.as_ref().map(|g| g.seed), Some(seed));
        // Track validation accepts it.
        let model =
            TrackModel::new(&track).unwrap_or_else(|e| panic!("seed {seed}: {}", e.message));
        // The same seed gives the same track, byte for byte.
        let again = serde_json::to_string(&api::generate_track(seed).unwrap()).unwrap();
        assert_eq!(serde_json::to_string(&track).unwrap(), again, "seed {seed}");
        centerlines.push(model.geometry().centerline.clone());
    }
    for (i, a) in centerlines.iter().enumerate() {
        for (j, b) in centerlines.iter().enumerate().skip(i + 1) {
            assert_ne!(
                a, b,
                "seeds {} and {} gave the same track",
                seeds[i], seeds[j]
            );
        }
    }
}
