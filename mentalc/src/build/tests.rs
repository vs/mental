#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use mental_model::{BuildUnit, Code, EntityKind, Id, Name, Source};
use serde::Serialize;
use serde::de::DeserializeOwned;

use super::*;

fn cause(slug: &str, sites: usize, entries: usize) -> RootCause {
    RootCause {
        diagnostic: Diagnostic {
            id: Some(Id::parse(&format!("app/unit:app/site:{slug}")).unwrap()),
            code: Code::SiteUnresolved,
            at: None,
            message: slug.to_owned(),
        },
        sites,
        entries,
    }
}

/// The root causes stage 2 collects from every build unit, in the order
/// they come, are printed largest effect first and written sorted.
#[test]
fn the_gaps_of_every_unit_print_largest_first_and_are_written_sorted() {
    let model = BuildModel {
        units: vec![BuildUnit {
            id: Id::parse("app/unit:app").unwrap(),
            dir: ".".to_owned(),
            roots: BTreeSet::from([".".to_owned()]),
            python: None,
            requires_python: None,
            lock: None,
            environment: None,
            source: Source::Extractor,
        }],
        pins: Vec::new(),
        anchors: Vec::new(),
        left_out: Vec::new(),
    };
    let stage_two = StageTwo {
        files: Vec::new(),
        sites: Sites {
            sites: Vec::new(),
            anchors: Vec::new(),
        },
        facts: Facts::default(),
        packs: Vec::new(),
        diagnostics: Vec::new(),
        causes: vec![
            cause("a-small", 1, 1),
            cause("b-large", 3, 1),
            cause("c-wide", 1, 2),
        ],
    };
    let built = build(model, Vec::new(), Some(stage_two));
    let printed: Vec<&str> = built
        .diagnostics
        .iter()
        .map(|diagnostic| diagnostic.message.as_str())
        .collect();
    assert_eq!(printed, ["b-large", "c-wide", "a-small"]);
    let (_, written) = built
        .files
        .iter()
        .find(|(path, _)| *path == "diagnostics.jsonl")
        .unwrap();
    let written: Vec<&str> = written
        .as_deref()
        .unwrap()
        .lines()
        .map(|line| line.rsplit('"').nth(1).unwrap())
        .collect();
    assert_eq!(written, ["a-small", "b-large", "c-wide"]);
}

/// The text of `name` in report-jobs' reference model.
fn reference_text(name: &str) -> String {
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    fs::read_to_string(model.join(name)).unwrap()
}

fn reference<T: DeserializeOwned + Serialize + Ord>(name: &str) -> Vec<T> {
    jsonl::read(&reference_text(name)).unwrap()
}

/// Stage 4's records, written into report-jobs' stage 3 records, give the
/// files of its reference, with stage 5's actors and stage 4's components
/// among the entities.
#[test]
fn a_finished_stage_four_writes_the_reference_files() {
    let (actors, entities): (Vec<Entity>, Vec<Entity>) = reference::<Entity>("entity.jsonl")
        .into_iter()
        .partition(|entity| matches!(entity.kind, EntityKind::Actor { .. }));
    let (components, entities): (Vec<Entity>, Vec<Entity>) = (entities.into_iter())
        .partition(|entity| matches!(entity.kind, EntityKind::Component { .. }));
    assert_eq!((actors.len(), components.len()), (3, 4));
    let mut derived = Mechanical {
        entities,
        stores: reference("store.jsonl"),
        ports: reference("port.jsonl"),
        state_vars: reference("state_var.jsonl"),
        machines: reference("machine.jsonl"),
        predicates: reference("predicate.jsonl"),
        behaviors: reference("behavior.jsonl"),
        moves: reference("move.jsonl"),
        anchors: Vec::new(),
    };
    let mut names: BTreeMap<Id, Name> = BTreeMap::new();
    let mut take = |id: &Id, name: &mut Option<Name>| {
        names.insert(id.clone(), name.take().unwrap());
    };
    (derived.entities.iter_mut()).for_each(|r| take(&r.id, &mut r.name));
    (derived.ports.iter_mut()).for_each(|r| take(&r.id, &mut r.name));
    (derived.state_vars.iter_mut()).for_each(|r| take(&r.id, &mut r.name));
    (derived.predicates.iter_mut()).for_each(|r| take(&r.id, &mut r.name));
    (derived.moves.iter_mut()).for_each(|r| take(&r.id, &mut r.name));
    let summaries = (derived.behaviors.iter_mut())
        .map(|b| (b.id.clone(), b.summary.take().unwrap()))
        .collect();
    let mut ladder = Ladder {
        levels: reference("level.jsonl"),
        classes: reference("step_class.jsonl"),
        components: Vec::new(),
        warnings: Vec::new(),
    };
    let charters = (ladder.levels.iter_mut())
        .map(|level| (level.id.clone(), level.charter.take().unwrap()))
        .collect();
    let steps = (ladder.classes.iter_mut())
        .map(|class| (class.id.clone(), class.name.take().unwrap()))
        .collect();
    let anchors: Vec<Anchor> = reference("anchors.jsonl");
    let terms = (reference::<Term>("term.jsonl").into_iter())
        .map(|term| {
            let anchor = anchors.iter().find(|anchor| anchor.id == term.id).unwrap();
            (term, anchor.clone())
        })
        .collect();
    let paths = STAGE_THREE.into_iter().chain([
        "model/level.jsonl",
        "model/step_class.jsonl",
        "model/term.jsonl",
        "anchors.jsonl",
        "diagnostics.jsonl",
    ]);
    let mut built = Built {
        files: paths.map(|path| (path, None)).collect(),
        units: 1,
        pins: 0,
        sites: None,
        facts: None,
        derived: None,
        diagnostics: Vec::new(),
        stage_three: Some(StageThree {
            system: Id::parse("reports").unwrap(),
            facts: Facts::default(),
            derived,
            ladder,
            barrier: BTreeSet::new(),
            files: Vec::new(),
        }),
        linked: Some(Linked {
            wires: reference("wire.jsonl"),
            actors,
        }),
        gaps: 0,
        anchors: Vec::new(),
    };
    let warning = Diagnostic {
        id: Some(Id::parse("reports").unwrap()),
        code: Code::TermAdditionUnchecked,
        at: None,
        message: "the kept terms stand".to_owned(),
    };
    built.finish(Ok(Finished {
        names,
        summaries,
        steps,
        charters,
        terms,
        components,
        warnings: vec![warning.clone()],
    }));
    for (path, text) in &built.files[..11] {
        let name = path.trim_start_matches("model/");
        assert_eq!(text.as_deref(), Some(&*reference_text(name)), "{path}");
    }
    assert_eq!(built.diagnostics, std::slice::from_ref(&warning));
    assert_eq!(built.files[12].1, Some(jsonl::write(&[warning])));
    assert_eq!(built.status(), Status::Success);
}
