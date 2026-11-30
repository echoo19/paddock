//! BUILD "Phase 11", item 1: "A configuration at the committed instinct's settings reproduces the
//! committed weights byte for byte through `gt3-train`".
//!
//! The configuration is the committed one (`schemas/examples/lab-train-config.committed.json`, the
//! file docs/API.md names as the committed instinct's settings). `gt3-train` is built from the
//! repository into a target directory of this test's own under `.tmp/` (so the nested cargo never
//! waits on the lock of the `cargo test` that runs it) and run as the server runs it (`--config`,
//! `--out`, `--repo`). It writes `gt3-instinct-2`; the committed file is `gt3-instinct-1`, and
//! SIM_API.md says the two hold "the parameters in the same order and decimal form" and that the
//! committed instinct is "the same network written with every input group and widths 64 and 32".
//! So the header must say exactly that, and the parameter lines must be the committed file's,
//! byte for byte and in order. The committed file must be the blob at HEAD, and the run must leave
//! it as it was.
//!
//! About ten minutes on eight threads: `tests/sim-gates` runs only in the full `./check.sh`.

use std::fs;
use std::process::Command;

use serde_json::Value;
use sim_gates::{repo_path, repo_root};

const WEIGHTS: &str = "crates/sim-core/src/driver/instinct/weights.txt";
const CONFIG: &str = "schemas/examples/lab-train-config.committed.json";

/// Lines that are neither empty nor `#` comments.
fn content_lines(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .map(str::to_owned)
        .collect()
}

#[test]
fn the_committed_configuration_reproduces_the_committed_weights_through_gt3_train() {
    let path = repo_path(WEIGHTS);
    let before = fs::read(&path).unwrap_or_else(|e| panic!("no committed weights: {e}"));
    let committed = Command::new("git")
        .current_dir(repo_root())
        .args(["show", &format!("HEAD:{WEIGHTS}")])
        .output()
        .expect("git runs");
    assert!(committed.status.success(), "{WEIGHTS} is not committed");
    assert_eq!(
        content_lines(&String::from_utf8_lossy(&before)),
        content_lines(&String::from_utf8_lossy(&committed.stdout)),
        "the working copy of {WEIGHTS} differs from the committed file"
    );
    let config: Value =
        serde_json::from_str(&fs::read_to_string(repo_path(CONFIG)).expect("config")).unwrap();
    assert_eq!(config["hidden"], serde_json::json!([64, 32]));

    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
    let target = repo_path(".tmp/qa/gate11-train-target");
    let build = Command::new(cargo)
        .current_dir(repo_root())
        .env("CARGO_TARGET_DIR", &target)
        .args(["build", "--release", "-p", "sim-core", "--bin", "gt3-train"])
        .output()
        .expect("cargo runs");
    assert!(
        build.status.success(),
        "building gt3-train failed:\n{}",
        String::from_utf8_lossy(&build.stderr)
    );
    let exe = target.join("release").join(if cfg!(windows) {
        "gt3-train.exe"
    } else {
        "gt3-train"
    });

    let out = repo_path(format!(".tmp/qa/gate11-retrain-{}", std::process::id()));
    let _ = fs::remove_dir_all(&out);
    let run = Command::new(&exe)
        .args(["--config".as_ref(), repo_path(CONFIG).as_os_str()])
        .args(["--out".as_ref(), out.as_os_str()])
        .args(["--repo".as_ref(), repo_root().as_os_str()])
        .output()
        .expect("gt3-train runs");
    let tail = |b: &[u8]| -> String {
        let t = String::from_utf8_lossy(b);
        let l: Vec<&str> = t.lines().collect();
        l[l.len().saturating_sub(20)..].join("\n")
    };
    assert!(
        run.status.success(),
        "gt3-train failed ({}):\n{}\n{}",
        run.status,
        tail(&run.stdout),
        tail(&run.stderr)
    );

    let trained = fs::read_to_string(out.join("weights.txt")).expect("weights.txt");
    let got = content_lines(&trained);
    let want = content_lines(&String::from_utf8_lossy(&committed.stdout));
    assert_eq!(want[0], "gt3-instinct-1");
    assert_eq!(want[1].trim(), "78 64 32 3");
    assert_eq!(got[0], "gt3-instinct-2");
    assert_eq!(
        got[1],
        "inputs car_dynamics line profile landmarks cars tires"
    );
    assert_eq!(got[2], "hidden 64 32");
    let (got_params, want_params) = (&got[3..], &want[2..]);
    assert_eq!(
        got_params.len(),
        7235,
        "the committed shape has 7,235 parameters"
    );
    assert_eq!(got_params.len(), want_params.len(), "parameter count");
    if let Some(i) = (0..want_params.len()).find(|&i| got_params[i] != want_params[i]) {
        panic!(
            "parameter {i} differs: trained {} against committed {}",
            got_params[i], want_params[i]
        );
    }

    // The done line: the laps it used are the job's cost, 14 x 48 x 3.
    let progress = fs::read_to_string(out.join("progress.jsonl")).expect("progress.jsonl");
    let done: Value = serde_json::from_str(progress.lines().last().expect("a last line")).unwrap();
    assert_eq!(done["kind"], "done");
    assert_eq!(done["parameters"], 7235);
    assert_eq!(done["laps_used"], 14 * 48 * 3);

    assert_eq!(
        fs::read(&path).expect("weights"),
        before,
        "the run changed {WEIGHTS}"
    );
}
