//! Stage 3 through the public API, on the facts of each hand-written
//! reference: what it derives equals the stage 3 records written beside
//! them, without the names and summaries stage 4 gives them, byte for
//! byte. Java's facts feed the same code as Python's.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use mental_extract::{Facts, Guards, mechanical};
use mental_model::{
    Anchor, Behavior, Entity, EntityKind, External, Id, IsolationLevel, Kind, Move, Package, Port,
    Predicate, StateVar, Stored, jsonl,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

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

/// The file `name` in `dir` as stage 3 writes it: each record with what
/// stage 4 gives it cleared by `unnamed`.
fn without_stage_4<T: DeserializeOwned + Serialize + Ord>(
    dir: &Path,
    name: &str,
    unnamed: fn(&mut T),
) -> String {
    let mut records: Vec<T> = records(dir, name);
    records.iter_mut().for_each(unnamed);
    jsonl::write(&records)
}

/// Derives stage 3 from the facts of `example`'s reference and compares
/// each file it writes, and the anchors of its records, with the reference.
/// A reference holds no pack, so the exception a repeated unique value
/// raises, which its store rule names, is `unique_raises`: in the module
/// `module` of the package pinned as `pin`. Neither sets an isolation level
/// or has a version column, and both take Postgres' default level.
fn check_stage_3_of(example: &str, (pin, module, name): (&str, &str, &str)) {
    let dir = reference(example);
    let anchors: Vec<Anchor> = records(&dir, "anchors.jsonl");
    let stored: Vec<Stored> = records(&dir, "stored.jsonl");
    let unique_raises = External {
        package: Package::Pin(Id::parse(pin).expect("the test names a pin")),
        module: module.to_owned(),
        name: name.to_owned(),
    };
    let guards = Guards {
        unique_raises: stored
            .iter()
            .map(|stored| (stored.id.clone(), unique_raises.clone()))
            .collect(),
        version_raises: BTreeMap::new(),
        isolation: BTreeMap::new(),
        database: Some((
            Id::parse("postgres/rule:setting-isolation-level").expect("a rule's ID"),
            IsolationLevel::ReadCommitted,
        )),
    };
    let facts = Facts {
        entries: records(&dir, "entry.jsonl"),
        settings: records(&dir, "setting.jsonl"),
        effects: records(&dir, "effect.jsonl"),
        fields: records(&dir, "field.jsonl"),
        stored,
        obligations: records(&dir, "obligation.jsonl"),
        flows: records(&dir, "flow.jsonl"),
        anchors: anchors.clone(),
        guards,
        ..Facts::default()
    };
    let derived = mechanical(&facts, &records(&dir, "site.jsonl"));
    let stage_3_entities: Vec<Entity> = (records(&dir, "entity.jsonl").into_iter())
        .filter(|r: &Entity| matches!(r.kind, EntityKind::Service { .. } | EntityKind::System))
        .map(|r| Entity { name: None, ..r })
        .collect();
    assert_eq!(
        jsonl::write(&derived.entities),
        jsonl::write(&stage_3_entities)
    );
    assert_eq!(jsonl::write(&derived.stores), text(&dir, "store.jsonl"));
    assert_eq!(
        jsonl::write(&derived.ports),
        without_stage_4(&dir, "port.jsonl", |r: &mut Port| r.name = None)
    );
    assert_eq!(
        jsonl::write(&derived.state_vars),
        without_stage_4(&dir, "state_var.jsonl", |r: &mut StateVar| r.name = None)
    );
    assert_eq!(jsonl::write(&derived.machines), text(&dir, "machine.jsonl"));
    assert_eq!(
        jsonl::write(&derived.predicates),
        without_stage_4(&dir, "predicate.jsonl", |r: &mut Predicate| r.name = None)
    );
    assert_eq!(
        jsonl::write(&derived.behaviors),
        without_stage_4(&dir, "behavior.jsonl", |r: &mut Behavior| r.summary = None)
    );
    assert_eq!(
        jsonl::write(&derived.moves),
        without_stage_4(&dir, "move.jsonl", |r: &mut Move| r.name = None)
    );
    let stage_3: Vec<Anchor> = anchors
        .into_iter()
        .filter(|anchor| {
            matches!(
                anchor.id.kind(),
                Some(
                    Kind::Store
                        | Kind::Port
                        | Kind::StateVar
                        | Kind::Predicate
                        | Kind::Behavior
                        | Kind::Move
                )
            )
        })
        .collect();
    assert_eq!(jsonl::write(&derived.anchors), jsonl::write(&stage_3));
}

#[test]
fn test_r4_report_jobs_stage_3_follows_from_its_facts() {
    check_stage_3_of(
        "report-jobs",
        (
            "reports/unit:reports/pin:sqlalchemy",
            "sqlalchemy.exc",
            "IntegrityError",
        ),
    );
}

#[test]
fn test_r4_report_jobs_java_stage_3_follows_from_its_facts() {
    check_stage_3_of(
        "report-jobs-java",
        (
            "reports/unit:reports/pin:org-springframework-spring-tx",
            "org.springframework.dao",
            "DataIntegrityViolationException",
        ),
    );
}
