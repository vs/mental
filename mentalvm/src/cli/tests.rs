#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use mental_model::Delivery;

use super::*;
use crate::run::tests::chained;
use crate::search::{Counts, OutcomeKind, Violation};
use crate::step::Choice;
use crate::step::tests::{Model, RUN, node, send};

fn deadlock() -> Violation {
    Violation {
        kind: OutcomeKind::Deadlock,
        var: None,
        from: None,
        to: None,
        by: None,
    }
}

/// A report of `witnesses`, each a deadlock.
fn report(witnesses: Vec<Vec<Choice>>) -> Report {
    Report {
        bounds: Bounds::acceptance(),
        violations: (witnesses.into_iter())
            .map(|witness| (deadlock(), witness))
            .collect(),
        counts: Counts::default(),
        exceeded: None,
    }
}

#[test]
fn a_witness_reads_back_up_to_a_chain_of_39_activations() {
    let deepest = report(vec![chained(39).schedule]);
    let deeper = report(vec![chained(40).schedule]);

    let written = witnesses(
        "0000000000000000000000000000000000000000000000000000000000000000",
        &deepest,
    )
    .unwrap();
    let error = witnesses(
        "0000000000000000000000000000000000000000000000000000000000000000",
        &deeper,
    )
    .unwrap_err();

    assert_eq!(written.len(), 1);
    insta::assert_snapshot!(error.to_string(), @".mental/runs/deadlock--ddff6699b83009c4.json would hold a chain of messages deeper than a run file reads back, 39 activations each sent by the one before (recursion limit exceeded); search again with a lower --retries or --max-depth");
}

#[test]
fn two_witnesses_of_one_name_are_an_internal_error() {
    let twice = report(vec![Vec::new(), Vec::new()]);

    let error = witnesses(
        "0000000000000000000000000000000000000000000000000000000000000000",
        &twice,
    )
    .unwrap_err();

    insta::assert_snapshot!(error.to_string(), @"internal error: two witnesses of this search are both named deadlock--ddff6699b83009c4.json; report it as a mentalvm bug, with the model and the flags of the search");
}

const AGAIN: &str = "t/worker/port:again";

/// The client starts `run`, and each activation of `run` sends to `run`
/// again: a chain of messages as deep as the retries let it go.
fn echoing() -> Program {
    let model = (Model::new().actor(RUN))
        .wire(AGAIN, RUN, Delivery::AtMostOnce)
        .flow(
            RUN,
            vec![("again", node(send(AGAIN)))],
            &[("start", "again", None), ("again", "end", None)],
        );
    model.0
}

/// `mentalvm run` on `echoing` from a run file of no choices whose bounds
/// allow `retries`.
fn run_echoing(retries: u32) -> anyhow::Result<Status> {
    let dir = tempfile::tempdir().expect("a temporary directory can be made");
    let stored = RunFile {
        model: "0000000000000000000000000000000000000000000000000000000000000000".to_owned(),
        bounds: Bounds {
            retries,
            ..Bounds::acceptance()
        },
        binding: BTreeMap::new(),
        schedule: Vec::new(),
        result: RunResult::Normal,
    };
    ran(
        &echoing(),
        "0000000000000000000000000000000000000000000000000000000000000000",
        dir.path(),
        Some(stored),
        &mut String::new(),
    )
}

/// `mentalvm run` reads its run file back before it writes it, as search
/// does each witness: 40 retries chain 39 activations, one more is refused.
#[test]
fn run_refuses_to_write_a_chain_deeper_than_a_run_file_reads_back() {
    assert_eq!(run_echoing(40).unwrap(), Status::Success);
    insta::assert_snapshot!(run_echoing(41).unwrap_err().to_string(), @".mental/runs/run.json would hold a chain of messages deeper than a run file reads back, 39 activations each sent by the one before (recursion limit exceeded); search again with a lower --retries or --max-depth");
}
