//! The library a debugger steps a run with (F1): what it shows of a
//! configuration, on the claim corpus's `DONE->RUNNING` witness.

mod models;

use std::collections::BTreeMap;

use mental_model::{Definition, Id, TransitionFrom, Written};
use mentalvm::{
    ActivationView, Bounds, ChannelView, Choice, Fired, PendingWrite, Program, RowView, View,
    explore, fire, initial, load, view,
};

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test's IDs are well formed")
}

fn status(name: &str) -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: format!("ReportStatus.{name}"),
    })
}

/// The claim model, its bounds, and the witness `explore` finds of its
/// write `DONE->RUNNING`.
fn claim() -> (Program, Bounds, Vec<Choice>) {
    let program = load(&models::files("bug/claim")).expect("the claim corpus model loads");
    let bounds = models::bounds("bug/claim");
    let report = explore(&program, &bounds);
    let (_, witness) = (report.violations.into_iter())
        .find(|(violation, _)| {
            violation.from == Some(TransitionFrom::Value(status("DONE")))
                && violation.to == Some(status("RUNNING"))
        })
        .expect("the claim's search finds the write DONE->RUNNING");
    (program, bounds, witness)
}

/// F1: given `initial`, every list of the view is empty, on each corpus
/// model, though each wire has its channel.
#[test]
fn view_of_initial_is_empty_on_each_corpus_model() {
    for model in models::models() {
        let program = load(&models::files(&model)).unwrap();

        let seen = view(&[], &initial(&program));

        let empty = View {
            stores: BTreeMap::new(),
            activations: Vec::new(),
            channels: BTreeMap::new(),
            locks: Vec::new(),
        };
        assert_eq!(seen, empty, "{model}");
    }
}

/// F1: at the witness's step 14, a3's commit of `PENDING->RUNNING`, the
/// view holds the report row RUNNING, a2 with its pending `status=RUNNING`
/// and a3 past its commit, both their messages held, and no lock.
#[test]
fn view_at_the_claim_witness_s_step_14() {
    let (program, _, witness) = claim();
    let mut config = initial(&program);
    let mut steps = Vec::new();
    for choice in &witness[..14] {
        let Fired::Next(next, step) = fire(&program, &config, choice) else {
            unreachable!("the witness ends only at its step 19");
        };
        config = next;
        steps.push(step);
    }

    let seen = view(&steps, &config);

    let store = "reports/db/store:report";
    let var = id("reports/db/store:report/var:status");
    let port = id("reports/worker/port:generate-report");
    let node = |slug: &str| id(&format!("reports/worker/beh:generate-report/n:{slug}"));
    assert_eq!(
        seen,
        View {
            stores: BTreeMap::from([(
                id(store),
                vec![RowView {
                    row: "r1".to_owned(),
                    values: BTreeMap::from([(var.clone(), "RUNNING".to_owned())]),
                }],
            )]),
            activations: vec![
                ActivationView {
                    name: "a2".to_owned(),
                    port: port.clone(),
                    node: node("callee-s-commit-0"),
                    pending: vec![PendingWrite {
                        row: "r1".to_owned(),
                        var,
                        to: "RUNNING".to_owned(),
                    }],
                    waiting: false,
                },
                ActivationView {
                    name: "a3".to_owned(),
                    port,
                    node: node("callee-s3-put-object"),
                    pending: Vec::new(),
                    waiting: false,
                },
            ],
            channels: BTreeMap::from([(
                id("reports/api/port:entry-task-app-tasks-generate-report"),
                ChannelView {
                    queued: Vec::new(),
                    held: vec!["m2".to_owned(), "m3".to_owned()],
                },
            )]),
            locks: Vec::new(),
        }
    );
}
