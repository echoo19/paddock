//! `gt3-train`: one training job of the driver lab (SPEC "The driver lab"), run natively.
//!
//! ```text
//! gt3-train --config <file> --out <dir> --repo <repo root> [--threads N]
//! ```
//!
//! Reads the job's configuration (`schemas/lab-train-config.schema.json`), and the ruleset, the
//! public tracks, the baseline entries and the reference design from the repository; checks the
//! configuration against the schema's limits and the 10,000-parameter cap; trains; and writes
//! `<dir>/weights.txt` (`gt3-instinct-2`) and `<dir>/progress.jsonl`, one JSON line per
//! iteration and a last line when the job is done, each flushed as it is written (and echoed on
//! stdout):
//!
//! ```text
//! {"kind":"iteration","iteration":1,"of":14,"laps_used":144,"samples":..,"loss":..,
//!  "rollouts":{"runs":..,"finished":..,"excursions":..,"time_vs_teacher_pct":..}}
//! {"kind":"done","parameters":7235,"laps_used":2016,"weights_sha256":"..","seconds":..}
//! ```
//!
//! `iteration` counts from 1. A configuration that is refused writes nothing, prints one line
//! `{"kind":"refused","setting":"<json pointer>","message":".."}` on stdout and exits with
//! status 2. Any other failure is a line `{"kind":"error","message":".."}` (in `progress.jsonl`
//! too once it exists) and status 1. The weights do not depend on `--threads` (default: the
//! machine's cores, at most 8).

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use serde::Serialize;
use sim_core::driver::instinct::config::{Config, Resources};
use sim_core::driver::instinct::train::{self, Progress};
use sim_core::hash::sha256_hex;

struct Args {
    config: PathBuf,
    out: PathBuf,
    repo: PathBuf,
    threads: usize,
}

const USAGE: &str = "usage: gt3-train --config <file> --out <dir> --repo <repo root> [--threads N]";

fn parse_args() -> Result<Args, String> {
    let mut config = None;
    let mut out = None;
    let mut repo = None;
    let mut threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(8);
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let mut value = || {
            args.next()
                .ok_or_else(|| format!("{flag} needs a value; {USAGE}"))
        };
        match flag.as_str() {
            "--config" => config = Some(PathBuf::from(value()?)),
            "--out" => out = Some(PathBuf::from(value()?)),
            "--repo" => repo = Some(PathBuf::from(value()?)),
            "--threads" => {
                let v = value()?;
                threads = v
                    .parse()
                    .ok()
                    .filter(|n| (1..=256).contains(n))
                    .ok_or_else(|| format!("--threads is a number from 1 to 256, got {v}"))?;
            }
            other => return Err(format!("unknown argument {other}; {USAGE}")),
        }
    }
    Ok(Args {
        config: config.ok_or_else(|| format!("--config is required; {USAGE}"))?,
        out: out.ok_or_else(|| format!("--out is required; {USAGE}"))?,
        repo: repo.ok_or_else(|| format!("--repo is required; {USAGE}"))?,
        threads,
    })
}

/// Writes one line to stdout, flushed.
fn say(line: &str) {
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

/// One line of output, its fields in the documented order (`kind` first).
fn text<T: Serialize>(line: &T) -> String {
    serde_json::to_string(line)
        .unwrap_or_else(|_| r#"{"kind":"error","message":"unprintable line"}"#.to_string())
}

#[derive(Serialize)]
struct Refused<'a> {
    kind: &'static str,
    setting: &'a str,
    message: &'a str,
}

#[derive(Serialize)]
struct Failed<'a> {
    kind: &'static str,
    message: &'a str,
}

#[derive(Serialize)]
struct Rollouts {
    runs: usize,
    finished: usize,
    excursions: usize,
    time_vs_teacher_pct: Option<f64>,
}

#[derive(Serialize)]
struct Iteration {
    kind: &'static str,
    iteration: usize,
    of: usize,
    laps_used: u64,
    samples: usize,
    loss: f64,
    rollouts: Rollouts,
}

#[derive(Serialize)]
struct Done {
    kind: &'static str,
    parameters: usize,
    laps_used: u64,
    weights_sha256: String,
    seconds: f64,
}

/// The progress file: each line written to it and to stdout, flushed.
struct Log {
    file: File,
}

impl Log {
    fn create(dir: &Path) -> Result<Log, String> {
        let path = dir.join("progress.jsonl");
        let file =
            File::create(&path).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        Ok(Log { file })
    }

    fn line(&mut self, line: &str) -> Result<(), String> {
        writeln!(self.file, "{line}")
            .and_then(|()| self.file.flush())
            .map_err(|e| format!("cannot write progress.jsonl: {e}"))?;
        say(line);
        Ok(())
    }
}

fn error(message: &str, log: Option<&mut Log>) -> ExitCode {
    let line = text(&Failed {
        kind: "error",
        message,
    });
    match log {
        Some(log) => {
            if log.line(&line).is_err() {
                say(&line);
            }
        }
        None => say(&line),
    }
    ExitCode::from(1)
}

fn refused(setting: &str, message: &str) -> ExitCode {
    say(&text(&Refused {
        kind: "refused",
        setting,
        message,
    }));
    ExitCode::from(2)
}

fn iteration_line(p: &Progress) -> String {
    text(&Iteration {
        kind: "iteration",
        iteration: p.iteration + 1,
        of: p.of,
        laps_used: p.laps_used,
        samples: p.samples,
        loss: p.loss,
        rollouts: Rollouts {
            runs: p.rollouts.runs,
            finished: p.rollouts.finished,
            excursions: p.rollouts.excursions,
            time_vs_teacher_pct: p.rollouts.time_vs_teacher_pct,
        },
    })
}

fn main() -> ExitCode {
    let started = Instant::now();
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => return error(&e, None),
    };
    let config_text = match std::fs::read_to_string(&args.config) {
        Ok(t) => t,
        Err(e) => {
            return error(
                &format!(
                    "cannot read the configuration {}: {e}",
                    args.config.display()
                ),
                None,
            );
        }
    };
    let mut cfg = match Config::parse(&config_text) {
        Ok(c) => c,
        Err(r) => return refused(&r.setting, &r.message),
    };
    let resources = match Resources::from_repo(&args.repo) {
        Ok(r) => r,
        Err(e) => return error(&e.message, None),
    };
    if let Err(r) = cfg.check_with(&resources) {
        return refused(&r.setting, &r.message);
    }
    cfg.threads = args.threads;

    if let Err(e) = std::fs::create_dir_all(&args.out) {
        return error(&format!("cannot create {}: {e}", args.out.display()), None);
    }
    let mut log = match Log::create(&args.out) {
        Ok(l) => l,
        Err(e) => return error(&e, None),
    };
    let mut write_failed: Option<String> = None;
    let trained = train::train_with(&cfg, &resources, &mut |p| {
        if write_failed.is_none()
            && let Err(e) = log.line(&iteration_line(p))
        {
            write_failed = Some(e);
        }
    });
    let trained = match trained {
        Ok(t) => t,
        Err(e) => return error(&format!("training failed: {}", e.message), Some(&mut log)),
    };
    if let Some(e) = write_failed {
        return error(&e, Some(&mut log));
    }
    let weights = train::weights_text_v2(&cfg, &trained);
    let path = args.out.join("weights.txt");
    if let Err(e) = std::fs::write(&path, weights.as_bytes()) {
        return error(
            &format!("cannot write {}: {e}", path.display()),
            Some(&mut log),
        );
    }
    let done = text(&Done {
        kind: "done",
        parameters: trained.net.len(),
        laps_used: cfg.laps_cost(),
        weights_sha256: sha256_hex(weights.as_bytes()),
        seconds: started.elapsed().as_secs_f64(),
    });
    match log.line(&done) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => error(&e, None),
    }
}
