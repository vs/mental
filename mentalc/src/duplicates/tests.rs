#![expect(
    clippy::disallowed_methods,
    reason = "unit tests read report-jobs' tracked model"
)]

use std::fs;
use std::path::Path;

use mental_model::{Code, Diagnostic, FAULT, Id};

use super::*;

const OPERATOR: &str =
    r#"{"id":"reports/actor:operator","kind":{"actor":{"drives":["reports/command/port:retry"]}}}"#;
const CLOCK: &str = r#"{"id":"reports/actor:clock","kind":{"actor":{"drives":["reports/scheduler/port:requeue-stuck"]}}}"#;
const RETRY: &str = r#"{"id":"reports/command/port:retry","kind":{"provided":{"entry":"reports/unit:reports/entry:command-app-cli-retry"}}}"#;

/// A behavior with the nodes `x` and `y`, and the cases `c` and `d`, which
/// both reach `x`.
const BEHAVIOR: &str = r#"{"id":"reports/api/beh:b","port":"reports/api/port:p","nodes":[{"id":"reports/api/beh:b/n:x","kind":"exit"},{"id":"reports/api/beh:b/n:y","kind":"exit"}],"edges":[],"summary":{"cases":[{"id":"reports/api/beh:b/case:c","reaches":["reports/api/beh:b/n:x","reports/api/beh:b/n:y"]},{"id":"reports/api/beh:b/case:d","reaches":["reports/api/beh:b/n:x"]}]}}"#;

/// A move whose nodes are the behavior's, named by ID.
const MOVE: &str =
    r#"{"id":"reports/api/move:m","nodes":["reports/api/beh:b/n:x","reports/api/beh:b/n:y"]}"#;

fn duplicate(id: &str, message: &str) -> Diagnostic {
    Diagnostic {
        id: Some(Id::parse(id).unwrap()),
        code: Code::DuplicateId,
        at: None,
        message: format!("{message}: every ID names one record; {FAULT}"),
    }
}

#[test]
fn identical_records_are_one_duplicate() {
    let entities = format!("{OPERATOR}\n{OPERATOR}\n");

    assert_eq!(
        check([("model/entity.jsonl", entities.as_str())]),
        [duplicate(
            "reports/actor:operator",
            "the entity `reports/actor:operator` has the ID of the entity before it"
        )]
    );
}

#[test]
fn two_records_with_one_id_are_a_duplicate() {
    let clock = CLOCK.replace("actor:clock", "actor:operator");
    let entities = format!("{OPERATOR}\n{clock}\n");

    assert_eq!(
        check([("model/entity.jsonl", entities.as_str())]),
        [duplicate(
            "reports/actor:operator",
            "the entity `reports/actor:operator` has the ID of the entity before it"
        )]
    );
}

#[test]
fn an_id_in_two_files_is_a_duplicate() {
    let entities = format!("{OPERATOR}\n{CLOCK}\n");
    let ports = format!(
        "{RETRY}\n{}\n",
        RETRY.replace("reports/command/port:retry", "reports/actor:operator")
    );

    assert_eq!(
        check([
            ("model/entity.jsonl", entities.as_str()),
            ("model/port.jsonl", ports.as_str()),
        ]),
        [duplicate(
            "reports/actor:operator",
            "the port `reports/actor:operator` has the ID of the entity before it"
        )]
    );
}

#[test]
fn a_case_with_a_node_s_id_is_a_duplicate() {
    let behavior = format!(
        "{}\n",
        BEHAVIOR.replace(
            r#""id":"reports/api/beh:b/case:c""#,
            r#""id":"reports/api/beh:b/n:y""#
        )
    );

    assert_eq!(
        check([("model/behavior.jsonl", behavior.as_str())]),
        [duplicate(
            "reports/api/beh:b/n:y",
            "the case `reports/api/beh:b/n:y` has the ID of the node before it"
        )]
    );
}

#[test]
fn a_node_reached_by_many_cases_is_no_duplicate() {
    let behavior = format!("{BEHAVIOR}\n");
    let moves = format!("{MOVE}\n");

    assert_eq!(
        check([
            ("model/behavior.jsonl", behavior.as_str()),
            ("model/move.jsonl", moves.as_str()),
        ]),
        []
    );
}

#[test]
fn the_report_jobs_model_has_no_duplicate() {
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    let mut files: Vec<(String, String)> = fs::read_dir(&model)
        .expect("report-jobs' model is tracked")
        .map(|entry| entry.expect("its entries read").path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "jsonl")
        })
        .filter_map(|path| path.file_name()?.to_str().map(str::to_owned))
        .filter(|name| name != "anchors.jsonl")
        .map(|name| {
            let text = fs::read_to_string(model.join(&name)).expect("a model file reads");
            (format!("model/{name}"), text)
        })
        .collect();
    files.sort();

    assert!(files.len() > 20, "{}", files.len());
    assert_eq!(
        check(
            files
                .iter()
                .map(|(path, text)| (path.as_str(), text.as_str()))
        ),
        []
    );
}
