//! The corpus (V20): each folder `tests/corpus/{bug,correct}/<name>/` holds
//! a model as `mentalc build` writes `.mental/`, the bounds it is searched
//! within in `bounds.json`, and the snapshot of that search.

use std::fs;
use std::path::Path;

use mentalvm::{Bounds, FILES, ModelFiles};

const CORPUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus");

/// Each model of the corpus, as its folder under `tests/corpus/`, such as
/// `bug/claim`, in order.
pub fn models() -> Vec<String> {
    let mut models = Vec::new();
    for group in ["bug", "correct"] {
        let folder = Path::new(CORPUS).join(group);
        for entry in fs::read_dir(folder).expect("the corpus has both groups") {
            let entry = entry.expect("the corpus folder reads");
            let name = entry.file_name().into_string();
            models.push(format!(
                "{group}/{}",
                name.expect("a model's name is UTF-8")
            ));
        }
    }
    models.sort();
    models
}

/// The files of `model`, as `mentalvm` reads them from `.mental/`.
pub fn files(model: &str) -> ModelFiles {
    let folder = Path::new(CORPUS).join(model);
    let read = |file: &str| {
        fs::read_to_string(folder.join(file)).expect("a corpus model has each model file")
    };
    ModelFiles(
        (FILES.iter())
            .map(|&file| (file.to_owned(), read(file)))
            .collect(),
    )
}

/// The bounds `model` is searched within.
pub fn bounds(model: &str) -> Bounds {
    let path = Path::new(CORPUS).join(model).join("bounds.json");
    let text = fs::read_to_string(path).expect("a corpus model has its bounds");
    serde_json::from_str(&text).expect("a corpus model's bounds read as bounds")
}
