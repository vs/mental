use super::*;
use crate::run::tests::chained;
use crate::search::{Counts, OutcomeKind};
use crate::step::Choice;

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

    let written = witnesses("0000000000000000", &deepest).unwrap();
    let error = witnesses("0000000000000000", &deeper).unwrap_err();

    assert_eq!(written.len(), 1);
    insta::assert_snapshot!(error.to_string(), @"the witness deadlock--96e7094a65d03ab0.json holds a chain of messages deeper than a run file reads back, 39 activations each sent by the one before (recursion limit exceeded); search again with a lower --retries or --max-depth");
}

#[test]
fn two_witnesses_of_one_name_are_an_internal_error() {
    let twice = report(vec![Vec::new(), Vec::new()]);

    let error = witnesses("0000000000000000", &twice).unwrap_err();

    insta::assert_snapshot!(error.to_string(), @"internal error: two witnesses of this search are both named deadlock--96e7094a65d03ab0.json; report it as a mentalvm bug, with the model and the flags of the search");
}
