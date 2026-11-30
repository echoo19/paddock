//! BUILD "Phase 10", item 1: "retraining from the committed seed reproduces the committed weights
//! byte for byte".
//!
//! Runs the repository's training command in its checking mode (docs/briefs/phase10-driver.md,
//! `crates/sim-core/examples/train_instinct.rs`):
//!
//! ```text
//! cargo run --release -p sim-core --example train_instinct -- --check
//! ```
//!
//! which retrains from the committed seed and exits non-zero if the result differs from the
//! committed weights by a single byte. This test also holds the file itself to what is committed
//! (the working copy is the blob at HEAD) and checks the run left it as it was, so a `--check`
//! that rewrote the file could not pass. About ten minutes: `tests/sim-gates` runs only in the full
//! `./check.sh` pass ("rust gate tests"), never in `./check.sh quick`.
//!
//! The nested cargo builds into its own target directory under `.tmp/`, so that it never waits on
//! the lock of the `cargo test` that runs it.

use std::fs;
use std::process::Command;

use sim_gates::{repo_path, repo_root};

const WEIGHTS: &str = "crates/sim-core/src/driver/instinct/weights.txt";

#[test]
fn retraining_from_the_committed_seed_reproduces_the_committed_weights_byte_for_byte() {
    let path = repo_path(WEIGHTS);
    let before =
        fs::read(&path).unwrap_or_else(|err| panic!("no committed weights at {WEIGHTS}: {err}"));

    // The file is the committed one.
    let committed = Command::new("git")
        .current_dir(repo_root())
        .args(["show", &format!("HEAD:{WEIGHTS}")])
        .output()
        .expect("git runs");
    assert!(
        committed.status.success(),
        "{WEIGHTS} is not committed: {}",
        String::from_utf8_lossy(&committed.stderr)
    );
    // git may check text out with CRLF on Windows: compare line by line.
    let lines = |b: &[u8]| -> Vec<String> {
        String::from_utf8_lossy(b)
            .lines()
            .map(str::to_owned)
            .collect()
    };
    assert_eq!(
        lines(&before),
        lines(&committed.stdout),
        "the working copy of {WEIGHTS} differs from the committed file"
    );

    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
    let target = repo_path(".tmp/qa/gate10-retrain-target");
    let run = Command::new(cargo)
        .current_dir(repo_root())
        .env("CARGO_TARGET_DIR", &target)
        .args([
            "run",
            "--release",
            "-p",
            "sim-core",
            "--example",
            "train_instinct",
            "--",
            "--check",
        ])
        .output()
        .expect("cargo runs");
    let tail = |b: &[u8]| -> String {
        let text = String::from_utf8_lossy(b);
        let lines: Vec<&str> = text.lines().collect();
        lines[lines.len().saturating_sub(20)..].join("\n")
    };
    assert!(
        run.status.success(),
        "train_instinct --check failed ({}):\n{}\n{}",
        run.status,
        tail(&run.stdout),
        tail(&run.stderr)
    );

    let after = fs::read(&path).expect("the weights are still there");
    assert_eq!(after, before, "the check changed {WEIGHTS}");
}
