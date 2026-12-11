//! The same model and bounds give byte-identical run files (V23).

use std::collections::BTreeMap;

use mental_model::jsonl;
use mentalvm::{
    Bounds, FILES, ModelFiles, RunFile, RunResult, explore, load, model_hash, to_json,
    witness_file_name,
};

/// A client's `add` inserts a PENDING job and commits it, and the job's
/// machine starts it at RUNNING: one illegal write.
const TINY: &[(&str, &str)] = &[
    (
        "model/behavior.jsonl",
        r#"{"id":"t/api/beh:add","port":"t/api/port:add","nodes":[{"id":"t/api/beh:add/n:add","kind":"write","effect":"t/unit:t/effect:add"},{"id":"t/api/beh:add/n:commit","kind":"flush","effect":"t/unit:t/effect:commit"}],"edges":[{"to":"t/api/beh:add/n:add"},{"from":"t/api/beh:add/n:add","to":"t/api/beh:add/n:commit"},{"from":"t/api/beh:add/n:commit"}]}"#,
    ),
    (
        "model/effect.jsonl",
        concat!(
            r#"{"id":"t/unit:t/effect:add","site":"t/unit:t/site:add","in":{"module":"app","name":"add"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Job"}}},"insert":{"site":"t/unit:t/site:job","values":[{"field":"status","value":{"member":{"module":"app","name":"Status.PENDING"}}}]},"source":"extractor"}"#,
            "\n",
            r#"{"id":"t/unit:t/effect:commit","site":"t/unit:t/site:commit","in":{"module":"app","name":"add"},"kind":"flush","source":"extractor"}"#,
        ),
    ),
    (
        "model/entity.jsonl",
        r#"{"id":"t/actor:client","kind":{"actor":{"drives":["t/api/port:add"]}}}"#,
    ),
    (
        "model/field.jsonl",
        r#"{"id":"t/unit:t/field:status","owner":{"module":"app","name":"Job"},"name":"status","source":"extractor"}"#,
    ),
    (
        "model/machine.jsonl",
        r#"{"id":"t/db/store:job/var:status/machine:status","transitions":[{"from":"none","to":{"member":{"module":"app","name":"Status.RUNNING"}},"by":"t/unit:t/effect:add"}]}"#,
    ),
    (
        "model/port.jsonl",
        r#"{"id":"t/api/port:add","kind":{"provided":{"entry":"t/unit:t/entry:add"}}}"#,
    ),
    (
        "model/state_var.jsonl",
        r#"{"id":"t/db/store:job/var:status","field":"t/unit:t/field:status"}"#,
    ),
    (
        "model/store.jsonl",
        r#"{"id":"t/db/store:job","stored":"t/unit:t/stored:job"}"#,
    ),
    (
        "model/stored.jsonl",
        r#"{"id":"t/unit:t/stored:job","class":{"module":"app","name":"Job"},"rule":"t/rule:store","source":"extractor"}"#,
    ),
];

/// The tiny model as a build writes it; a file it does not list is empty.
fn tiny() -> ModelFiles {
    let mut files: BTreeMap<String, String> = (FILES.iter())
        .map(|&file| (file.to_owned(), String::new()))
        .collect();
    for &(file, text) in TINY {
        files.insert(file.to_owned(), format!("{text}\n"));
    }
    files.insert("model/format.json".to_owned(), jsonl::format_json());
    ModelFiles(files)
}

/// Each witness's file name and run file, as `mentalvm search` writes them.
fn witnesses(files: &ModelFiles, bounds: &Bounds) -> Vec<(String, String)> {
    let program = load(files).expect("the tiny model loads");
    let report = explore(&program, bounds);
    (report.violations.into_iter())
        .map(|(violation, schedule)| {
            let name = witness_file_name(&violation);
            let run = RunFile {
                model: model_hash(files),
                bounds: bounds.clone(),
                binding: BTreeMap::new(),
                schedule,
                result: RunResult::Violation(violation),
            };
            (name, to_json(&run))
        })
        .collect()
}

#[test]
fn explore_twice_writes_byte_identical_run_files() {
    let files = tiny();
    let bounds = Bounds {
        requests: 2,
        ..Bounds::acceptance()
    };

    let first = witnesses(&files, &bounds);

    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!(first, witnesses(&files, &bounds));
}
