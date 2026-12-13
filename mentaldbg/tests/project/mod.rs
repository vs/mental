//! A project as `mentaldbg` finds it after `mentalc build`: a temporary
//! folder whose `.mental/` holds a model of `mentalvm`'s corpus, and the
//! witnesses `mentalvm search` writes for it.

use std::fs;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use mentalvm::{Bounds, explore, load, model_hash, read_model, witnesses};
use tempfile::TempDir;

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../mentalvm/tests/corpus");

/// A project whose `.mental/` is a copy of the corpus model `model`, such
/// as `bug/claim`.
pub fn project(model: &str) -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    let from = Path::new(CORPUS).join(model);
    let mental = dir.path().join(".mental");
    fs::create_dir_all(mental.join("model")).expect("the copy has no `.mental/` yet");
    let diagnostics = "diagnostics.jsonl";
    fs::copy(from.join(diagnostics), mental.join(diagnostics))
        .expect("a corpus model has its diagnostics");
    for entry in fs::read_dir(from.join("model")).expect("a corpus model has `model/`") {
        let entry = entry.expect("the corpus folder reads");
        fs::copy(entry.path(), mental.join("model").join(entry.file_name()))
            .expect("`.mental/model/` is writable");
    }
    dir
}

/// `mentaldbg` run with `args` in `dir` to its end.
pub fn ran(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mentaldbg"))
        .args(args)
        .current_dir(dir)
        .output()
        .expect("the built mentaldbg runs")
}

/// `mentaldbg` run with `args` in `dir` to its end, killed past `limit`.
pub fn ran_within(dir: &Path, args: &[&str], limit: Duration) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_mentaldbg"))
        .args(args)
        .current_dir(dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the built mentaldbg runs");
    let deadline = Instant::now() + limit;
    while child
        .try_wait()
        .expect("the child can be waited on")
        .is_none()
    {
        if Instant::now() > deadline {
            child.kill().expect("a running child can be killed");
            child.wait().expect("a killed child is reaped");
            panic!("mentaldbg {args:?} ran past {limit:?}");
        }
        thread::sleep(Duration::from_millis(10));
    }
    child.wait_with_output().expect("the child's output reads")
}

/// Writes to `dir`'s `.mental/runs/` the witnesses `mentalvm search` writes
/// for its model, `model` of the corpus, within that model's bounds, and the
/// lock file `.lock` it leaves there; gives the witnesses' paths from `dir`,
/// sorted.
pub fn searched(dir: &Path, model: &str) -> Vec<String> {
    let files = read_model(dir).expect("the project has a model");
    let program = load(&files).expect("a corpus model loads");
    let bounds_json = fs::read_to_string(Path::new(CORPUS).join(model).join("bounds.json"))
        .expect("a corpus model has its bounds");
    let bounds: Bounds =
        serde_json::from_str(&bounds_json).expect("a corpus model's bounds read as bounds");
    let report = explore(&program, &bounds);
    let runs = dir.join(".mental/runs");
    fs::create_dir_all(&runs).expect("`.mental/` is writable");
    fs::write(runs.join(".lock"), "").expect("`.mental/runs/` is writable");
    let mut paths = Vec::new();
    for (name, json) in witnesses(&model_hash(&files), &report).expect("the witnesses write") {
        fs::write(runs.join(&name), json).expect("`.mental/runs/` is writable");
        paths.push(format!(".mental/runs/{name}"));
    }
    paths.sort();
    paths
}
