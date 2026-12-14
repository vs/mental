//! A project as `mentaldbg` finds it after `mentalc build`: a temporary
//! folder whose `.mental/` holds a model of `mentalvm`'s corpus, and the
//! witnesses `mentalvm search` writes for it.

use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::thread::{self, JoinHandle};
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
    binary(dir, args)
        .output()
        .expect("the built mentaldbg runs")
}

/// The built `mentaldbg` with `args`, to run in `dir`.
pub fn binary(dir: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentaldbg"));
    command.args(args).current_dir(dir);
    command
}

/// `command` run to its end, `input` its stdin, killed past `limit`.
pub fn ran_within(mut command: Command, input: &str, limit: Duration) -> Output {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the built mentaldbg runs");
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let input = input.to_owned();
    let writer = thread::spawn(move || stdin.write_all(input.as_bytes()));
    let stdout = read_on_a_thread(child.stdout.take().expect("stdout is piped"));
    let stderr = read_on_a_thread(child.stderr.take().expect("stderr is piped"));
    let deadline = Instant::now() + limit;
    let status = loop {
        if let Some(status) = child.try_wait().expect("the child can be waited on") {
            break status;
        }
        if Instant::now() > deadline {
            child.kill().expect("a running child can be killed");
            child.wait().expect("a killed child is reaped");
            panic!("{command:?} ran past {limit:?}");
        }
        thread::sleep(Duration::from_millis(10));
    };
    writer
        .join()
        .expect("the writer thread ends")
        .expect("mentaldbg reads its stdin to the end");
    Output {
        status,
        stdout: stdout.join().expect("the stdout thread ends"),
        stderr: stderr.join().expect("the stderr thread ends"),
    }
}

fn read_on_a_thread(mut pipe: impl Read + Send + 'static) -> JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes)
            .expect("the child's output reads");
        bytes
    })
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
