//! A project as `mentalvm` finds it after `mentalc build`: a temporary
//! folder whose `.mental/` holds a model of the corpus.

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use tempfile::TempDir;

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus");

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

/// `mentalvm` run with `args` in `dir`.
pub fn mentalvm(dir: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentalvm"));
    command.args(args).current_dir(dir);
    command
}

/// `mentalvm` run to its end.
pub fn ran(dir: &Path, args: &[&str]) -> Output {
    mentalvm(dir, args)
        .output()
        .expect("the built mentalvm runs")
}
