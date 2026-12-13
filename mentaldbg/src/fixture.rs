//! Models of `mentalvm`'s corpus and the claim model's `DONE->RUNNING`
//! witness, for the unit tests.

use std::fs;
use std::path::Path;

use mental_model::{Definition, TransitionFrom, Written};
use mentalvm::{Bounds, FILES, ModelFiles, Program, explore, load, model_hash, witness_file_name};

use crate::journal::Opened;

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../mentalvm/tests/corpus");

/// The corpus model `model`, such as `bug/claim`, and its hash.
pub(crate) fn model(model: &str) -> (Program, String) {
    let folder = Path::new(CORPUS).join(model);
    let files = ModelFiles(
        (FILES.iter())
            .map(|&file| {
                let text = fs::read_to_string(folder.join(file))
                    .expect("a corpus model has each model file");
                (file.to_owned(), text)
            })
            .collect(),
    );
    let program = load(&files).expect("a corpus model loads");
    (program, model_hash(&files))
}

/// The claim model and the run `open` of its `DONE->RUNNING` witness
/// journals, as `explore` finds it within the corpus's bounds.
pub(crate) fn claim() -> (Program, Opened) {
    let (program, model) = model("bug/claim");
    let bounds_json = fs::read_to_string(Path::new(CORPUS).join("bug/claim/bounds.json"))
        .expect("a corpus model has its bounds");
    let bounds: Bounds =
        serde_json::from_str(&bounds_json).expect("a corpus model's bounds read as bounds");
    let status = |name: &str| {
        Written::Member(Definition {
            module: "app.models".to_owned(),
            name: format!("ReportStatus.{name}"),
        })
    };
    let (violation, schedule) = (explore(&program, &bounds).violations.into_iter())
        .find(|(violation, _)| {
            (&violation.from, &violation.to)
                == (
                    &Some(TransitionFrom::Value(status("DONE"))),
                    &Some(status("RUNNING")),
                )
        })
        .expect("the claim's search finds the write DONE->RUNNING");
    let opened = Opened {
        name: format!(".mental/runs/{}", witness_file_name(&violation)),
        model,
        bounds,
        schedule,
    };
    (program, opened)
}
