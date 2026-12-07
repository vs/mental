use std::collections::BTreeSet;

use mental_model::{BuildUnit, Code, Id, Source};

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
        sites: Sites {
            sites: Vec::new(),
            anchors: Vec::new(),
        },
        obligations: Obligations {
            obligations: Vec::new(),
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
