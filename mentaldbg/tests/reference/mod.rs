//! The hand-written reference models of the examples, laid out as `mentalc`
//! writes `.mental/`, with the source files their anchors quote.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use mental_model::{Anchor, jsonl};

/// The example's folder in the repository.
pub fn example_dir(example: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../examples")
        .join(example)
}

/// Every file of the example a viewer is handed, as a path relative to the
/// project directory and its text: the reference model as `.mental/`, an
/// empty `diagnostics.jsonl`, and each file an anchor names.
pub fn project(example: &str) -> Vec<(String, String)> {
    let dir = example_dir(example);
    let read = |path: &str| fs::read_to_string(dir.join(path)).expect("the example has the file");
    let anchors = read("model/anchors.jsonl");
    let mut files = vec![
        (".mental/model/format.json".to_owned(), jsonl::format_json()),
        (".mental/diagnostics.jsonl".to_owned(), String::new()),
        (".mental/anchors.jsonl".to_owned(), anchors.clone()),
    ];
    for kind in ["build_unit", "pin", "site"] {
        files.push((
            format!(".mental/model/{kind}.jsonl"),
            read(&format!("model/{kind}.jsonl")),
        ));
    }
    let anchored: BTreeSet<String> = jsonl::read::<Anchor>(&anchors)
        .expect("the reference's anchors are canonical JSONL")
        .into_iter()
        .map(|anchor| anchor.path)
        .collect();
    for path in anchored {
        let text = read(&path);
        files.push((path, text));
    }
    files
}
