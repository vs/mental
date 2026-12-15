//! Models of `mentalvm`'s corpus and their witnesses, the claim model's
//! `DONE->RUNNING` one first, and the report-jobs example's model, for the
//! unit tests.
#![expect(
    clippy::disallowed_methods,
    reason = "compiled only for unit tests: reads mentalvm's corpus models"
)]

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use mental_model::{Definition, Id, TransitionFrom, Written};
use mentalvm::{
    Bounds, FILES, ModelFiles, Program, Violation, explore, load, model_hash, witness_file_name,
};
use tempfile::TempDir;

use crate::index::Index;
use crate::journal::Opened;

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../mentalvm/tests/corpus");
const REPORT_JOBS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../examples/report-jobs/model");

/// A project whose `.mental/` holds the corpus model `model`, as `mentalc
/// build` writes it.
pub(crate) fn project(model: &str) -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    let mental = dir.path().join(".mental");
    fs::create_dir_all(mental.join("model")).expect("the temporary directory is writable");
    for file in FILES {
        fs::copy(Path::new(CORPUS).join(model).join(file), mental.join(file))
            .expect("a corpus model has each model file");
    }
    dir
}

/// The corpus model `model`, such as `bug/claim`, and its hash.
pub(crate) fn model(model: &str) -> (Program, String) {
    model_keeping(model, |_| true)
}

/// The corpus model `model` with only the lines of its files `keep` takes,
/// and its hash.
fn model_keeping(model: &str, keep: impl Fn(&str) -> bool) -> (Program, String) {
    let folder = Path::new(CORPUS).join(model);
    let files = ModelFiles(
        (FILES.iter())
            .map(|&file| {
                let text = fs::read_to_string(folder.join(file))
                    .expect("a corpus model has each model file");
                let kept = (text.split_inclusive('\n')).filter(|line| keep(line));
                (file.to_owned(), kept.collect())
            })
            .collect(),
    );
    let program = load(&files).expect("a corpus model loads");
    (program, model_hash(&files))
}

/// Every file of the corpus model `model`'s `model/` folder that holds
/// records, by its name there, as `mentaldbg` reads `.mental/model/`.
pub(crate) fn records(model: &str) -> BTreeMap<String, String> {
    jsonl_files(&Path::new(CORPUS).join(model).join("model"))
}

/// The index of the claim corpus model, which has no anchors, read once.
pub(crate) fn claim_index() -> &'static Index {
    static INDEX: LazyLock<Index> = LazyLock::new(|| {
        Index::read(&records("bug/claim"), None).expect("the claim corpus model indexes")
    });
    &INDEX
}

/// Each ID of the claim corpus model, from its systems down.
pub(crate) fn claim_ids() -> Vec<Id> {
    let index = claim_index();
    let mut ids = Vec::new();
    let mut under = vec![None];
    while let Some(id) = under.pop() {
        for child in index.children(id.as_ref()) {
            ids.push(child.clone());
            under.push(Some(child.clone()));
        }
    }
    ids
}

/// The model `mentalc build` writes for the report-jobs example, with
/// every record shape it writes: its files that hold records, and its
/// anchors.
pub(crate) fn report_jobs() -> (BTreeMap<String, String>, String) {
    let mut files = jsonl_files(Path::new(REPORT_JOBS));
    let anchors = (files.remove("anchors.jsonl")).expect("the example's model has its anchors");
    (files, anchors)
}

/// The text of each `.jsonl` file in `folder`, by its name.
fn jsonl_files(folder: &Path) -> BTreeMap<String, String> {
    (fs::read_dir(folder).expect("a model folder lists"))
        .map(|file| {
            let file = file.expect("the model folder reads");
            let name = file
                .file_name()
                .into_string()
                .expect("a model file's name is UTF-8");
            (
                name,
                fs::read_to_string(file.path()).expect("a model file reads"),
            )
        })
        .filter(|(name, _)| Path::new(name).extension() == Some("jsonl".as_ref()))
        .collect()
}

/// The claim model and the run `open` of its `DONE->RUNNING` witness
/// journals, as `explore` finds it within the corpus's bounds.
pub(crate) fn claim() -> (Program, Opened) {
    let status = |name: &str| {
        Written::Member(Definition {
            module: "app.models".to_owned(),
            name: format!("ReportStatus.{name}"),
        })
    };
    witness_where("bug/claim", |violation| {
        (&violation.from, &violation.to)
            == (
                &Some(TransitionFrom::Value(status("DONE"))),
                &Some(status("RUNNING")),
            )
    })
}

/// The claim model and its witness's first 7 steps, a run the depth cap
/// ends after them: its moves complete at 1, 3, 4, 5 and 6, and none at
/// its end, 7.
pub(crate) fn capped_at_7() -> (Program, Opened) {
    let (program, opened) = claim();
    let capped = Opened {
        name: "capped".to_owned(),
        bounds: Bounds {
            max_depth: 7,
            ..opened.bounds.clone()
        },
        schedule: opened.schedule[..7].to_vec(),
        ..opened
    };
    (program, capped)
}

/// The claim model with no move level, a ladder of outcome, goal,
/// activation and effect, and the run `open` of its `DONE->RUNNING`
/// witness, which replays on it as on the claim model.
pub(crate) fn claim_without_moves() -> (Program, Opened) {
    let (_, opened) = claim();
    let (program, model) = model_keeping("bug/claim", |line| !line.contains("/level:move"));
    (program, Opened { model, ..opened })
}

/// The corpus model `model`, such as `bug/deadlock`, and the run `open` of
/// the first witness `explore` finds within the corpus's bounds.
pub(crate) fn witness(model: &str) -> (Program, Opened) {
    witness_where(model, |_| true)
}

/// The corpus model `name` and the run `open` of the first witness its
/// search finds that `pick` takes.
fn witness_where(name: &str, pick: impl Fn(&Violation) -> bool) -> (Program, Opened) {
    let (program, model) = model(name);
    let bounds_json = fs::read_to_string(Path::new(CORPUS).join(name).join("bounds.json"))
        .expect("a corpus model has its bounds");
    let bounds: Bounds =
        serde_json::from_str(&bounds_json).expect("a corpus model's bounds read as bounds");
    let (violation, schedule) = (explore(&program, &bounds).violations.into_iter())
        .find(|(violation, _)| pick(violation))
        .expect("the corpus model's search finds the witness asked for");
    let opened = Opened {
        name: format!(".mental/runs/{}", witness_file_name(&violation)),
        model,
        bounds,
        schedule,
    };
    (program, opened)
}
