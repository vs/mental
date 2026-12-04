//! The snapshot of the two reference models, through the public API.

mod reference;

use std::fs;
use std::path::PathBuf;

use mentaldbg::{File, NodeKind, Snapshot, Status, snapshot};

fn build(files: &[(String, String)]) -> Result<Snapshot, String> {
    let files: Vec<File<'_>> = files
        .iter()
        .map(|(path, text)| File { path, text })
        .collect();
    snapshot(&files).map_err(|error| error.to_string())
}

fn count(snapshot: &Snapshot, kind: NodeKind) -> usize {
    snapshot
        .nodes
        .iter()
        .filter(|node| node.kind == kind)
        .count()
}

/// The snapshot's JSON, checked against `tests/golden/<example>.json`, which
/// the viewer's WebAssembly test reads too. `UPDATE_GOLDEN=1` rewrites it.
#[track_caller]
fn assert_golden(example: &str, snapshot: &Snapshot) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/golden")
        .join(format!("{example}.json"));
    let json = serde_json::to_string(snapshot).expect("a snapshot is written as JSON") + "\n";
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        fs::write(&path, &json).expect("the golden folder is writable");
    }
    let golden = fs::read_to_string(&path).unwrap_or_default();
    assert!(
        golden == json,
        "{} differs from the snapshot; run the test with UPDATE_GOLDEN=1 and read the diff",
        path.display()
    );
}

#[test]
fn f1_report_jobs_snapshot() {
    let snapshot = build(&reference::project("report-jobs")).unwrap();
    assert_eq!(snapshot.root, "reports");
    assert_eq!(count(&snapshot, NodeKind::System), 1);
    assert_eq!(count(&snapshot, NodeKind::Unit), 1);
    assert_eq!(count(&snapshot, NodeKind::Pin), 40);
    assert_eq!(count(&snapshot, NodeKind::Site), 140);
    assert_eq!(count(&snapshot, NodeKind::File), 7);
    assert_eq!(snapshot.edges.len(), 133);
    assert_eq!(snapshot.sources.len(), 7);
    let anchors: Vec<&Status> = snapshot
        .nodes
        .iter()
        .filter_map(|node| node.anchor.as_ref())
        .map(|anchor| &anchor.status)
        .collect();
    assert_eq!(anchors.len(), 181);
    assert!(anchors.iter().all(|status| **status == Status::Exact));
    assert_golden("report-jobs", &snapshot);
}

#[test]
fn f1_report_jobs_java_snapshot() {
    let snapshot = build(&reference::project("report-jobs-java")).unwrap();
    assert_eq!(count(&snapshot, NodeKind::Unit), 1);
    assert_eq!(count(&snapshot, NodeKind::Pin), 130);
    assert_eq!(count(&snapshot, NodeKind::Site), 251);
    assert_eq!(count(&snapshot, NodeKind::File), 11);
    assert_eq!(snapshot.edges.len(), 251);
    assert_golden("report-jobs-java", &snapshot);
}

#[test]
fn f1_same_bytes_twice() {
    let files = reference::project("report-jobs");
    let mut reversed = files.clone();
    reversed.reverse();
    assert_eq!(
        serde_json::to_string(&build(&files).unwrap()).unwrap(),
        serde_json::to_string(&build(&reversed).unwrap()).unwrap()
    );
}

#[test]
fn f1_stage_one_only() {
    let mut files = reference::project("report-jobs");
    files.retain(|(path, _)| path != ".mental/model/site.jsonl");
    let snapshot = build(&files).unwrap();
    assert_eq!(count(&snapshot, NodeKind::Unit), 1);
    assert_eq!(count(&snapshot, NodeKind::Pin), 40);
    assert_eq!(count(&snapshot, NodeKind::Site), 0);
    assert_eq!(snapshot.edges.len(), 0);
    assert_eq!(count(&snapshot, NodeKind::File), 2);
}

#[test]
fn f3_rejects_non_canonical_line() {
    let mut files = reference::project("report-jobs");
    let site = files
        .iter_mut()
        .find(|(path, _)| path == ".mental/model/site.jsonl")
        .unwrap();
    site.1 = site.1.replacen("{\"id\":", "{ \"id\":", 1);
    assert_eq!(
        build(&files).unwrap_err(),
        "`.mental/model/site.jsonl` does not read: line 1, column 2: the line differs here from \
         how the record is written; run `mentalc build` to write the model again"
    );
}

#[test]
fn f3_rejects_other_format() {
    let mut files = reference::project("report-jobs");
    let format = files
        .iter_mut()
        .find(|(path, _)| path == ".mental/model/format.json")
        .unwrap();
    format.1 = "{\"version\":1}\n".to_owned();
    assert_eq!(
        build(&files).unwrap_err(),
        "the model is in format version 1 and this build reads version 2; run `mentalc build` \
         to write the model again"
    );
}

#[test]
fn f3_rejects_missing_file() {
    for required in [
        ".mental/model/format.json",
        ".mental/model/build_unit.jsonl",
        ".mental/model/pin.jsonl",
        ".mental/anchors.jsonl",
        ".mental/diagnostics.jsonl",
    ] {
        let mut files = reference::project("report-jobs");
        files.retain(|(path, _)| path != required);
        assert_eq!(
            build(&files).unwrap_err(),
            format!("the model has no `{required}`; run `mentalc build` to write the model again")
        );
    }
}
