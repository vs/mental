//! Stage 3 through the public API, on the facts of each hand-written
//! reference: what it derives equals the stage 3 records written beside
//! them, byte for byte, but for the evidence edges of moves, which no
//! code derives yet. Java's facts feed the same code as Python's.

use std::fs;
use std::path::{Path, PathBuf};

use mental_extract::{Facts, mechanical};
use mental_model::{Anchor, Kind, jsonl};
use serde::Serialize;
use serde::de::DeserializeOwned;

mod common;
use common::without_evidence;

fn reference(example: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples")
        .join(example)
        .join("model")
}

fn text(dir: &Path, name: &str) -> String {
    fs::read_to_string(dir.join(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn records<T: DeserializeOwned + Serialize + Ord>(dir: &Path, name: &str) -> Vec<T> {
    jsonl::read(&text(dir, name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

/// Derives stage 3 from the facts of `example`'s reference and compares
/// each file it writes, and the anchors of its records, with the reference.
fn check_stage_3_of(example: &str) {
    let dir = reference(example);
    let anchors: Vec<Anchor> = records(&dir, "anchors.jsonl");
    let facts = Facts {
        entries: records(&dir, "entry.jsonl"),
        effects: records(&dir, "effect.jsonl"),
        fields: records(&dir, "field.jsonl"),
        stored: records(&dir, "stored.jsonl"),
        obligations: records(&dir, "obligation.jsonl"),
        flows: records(&dir, "flow.jsonl"),
        anchors: anchors.clone(),
        ..Facts::default()
    };
    let derived = mechanical(&facts, &records(&dir, "site.jsonl"));
    assert_eq!(jsonl::write(&derived.entities), text(&dir, "entity.jsonl"));
    assert_eq!(jsonl::write(&derived.stores), text(&dir, "store.jsonl"));
    assert_eq!(jsonl::write(&derived.ports), text(&dir, "port.jsonl"));
    assert_eq!(
        jsonl::write(&derived.state_vars),
        text(&dir, "state_var.jsonl")
    );
    assert_eq!(jsonl::write(&derived.machines), text(&dir, "machine.jsonl"));
    assert_eq!(
        jsonl::write(&derived.predicates),
        text(&dir, "predicate.jsonl")
    );
    assert_eq!(
        jsonl::write(&derived.behaviors),
        jsonl::write(&without_evidence(records(&dir, "behavior.jsonl")))
    );
    let stage_3: Vec<Anchor> = anchors
        .into_iter()
        .filter(|anchor| {
            matches!(
                anchor.id.kind(),
                Some(Kind::Store | Kind::Port | Kind::StateVar | Kind::Predicate | Kind::Behavior)
            )
        })
        .collect();
    assert_eq!(jsonl::write(&derived.anchors), jsonl::write(&stage_3));
}

#[test]
fn r4_report_jobs_stage_3_follows_from_its_facts() {
    check_stage_3_of("report-jobs");
}

#[test]
fn r4_report_jobs_java_stage_3_follows_from_its_facts() {
    check_stage_3_of("report-jobs-java");
}
