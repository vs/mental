use mental_model::{Pack, PackClass};

use super::*;
use crate::pack::Generated;
use crate::python::facts::UsedPack;
use crate::python::lookup::Stored;

fn at(name: &str) -> Definition {
    Definition {
        module: "app".to_owned(),
        name: name.to_owned(),
    }
}

fn write(slug: &str, field: &str) -> Effect {
    Effect {
        id: Id::parse(&format!("app/unit:app/effect:{slug}")).unwrap(),
        site: Id::parse(&format!("app/unit:app/site:{slug}")).unwrap(),
        within: at("main"),
        kind: EffectKind::Write,
        pending: true,
        on: Some(Touched::Store {
            class: at("Item"),
            field: Some(field.to_owned()),
        }),
        values: BTreeSet::new(),
        filters: BTreeSet::new(),
        through: None,
        raises: BTreeSet::new(),
        timeout: None,
        insert: None,
        rows: None,
        lock: false,
        source: Source::Extractor,
    }
}

#[test]
fn a_field_is_tracked_when_tested_and_changed_after_its_row_is_made() {
    let pack = Generated {
        pack: Pack {
            id: Id::parse("lib").unwrap(),
            ecosystem: "python".to_owned(),
            package: "lib".to_owned(),
            version: Some("1.0".to_owned()),
            generator: "g".to_owned(),
            class: PackClass::Modelled,
            closed: false,
            source: Source::Extractor,
        },
        rules: Vec::new(),
    };
    let record = Id::parse("app/unit:app/pack:lib").unwrap();
    let implicit = Id::parse("lib/rule:store-lib-base").unwrap();
    let mut lookup = Lookup::new(&[], &[]);
    for (name, by_library) in [
        ("state", false),
        ("stamp", true),
        ("note", false),
        ("key", false),
    ] {
        lookup.fields.insert(
            (at("Item"), name.to_owned()),
            Stored {
                file: 0,
                range: TextRange::default(),
                implicit: by_library.then_some(&implicit),
                default: None,
                key: false,
                unique: false,
                pack: UsedPack {
                    record: &record,
                    pack: &pack,
                },
            },
        );
    }
    let read = Effect {
        kind: EffectKind::Read,
        on: Some(Touched::Store {
            class: at("Item"),
            field: None,
        }),
        ..write("main-read", "state")
    };
    let effects = [
        write("main-state", "state"),
        write("main-note", "note"),
        read,
    ];
    let test = |field: &str, by: &str| {
        (
            (at("Item"), field.to_owned()),
            Id::parse(&format!("app/unit:app/ob:{by}")).unwrap(),
        )
    };
    let tests = [
        test("state", "main-if"),
        test("stamp", "main-if"),
        test("key", "main-if"),
    ];
    let unit = Id::parse("app/unit:app").unwrap();
    let tracked: Vec<String> = tracked(&unit, &lookup, &effects, &tests)
        .into_iter()
        .map(|(field, _, _)| {
            format!(
                "{} {} {} {}",
                field.id.as_str(),
                field.tests.len(),
                field.writes.len(),
                field.implicit.is_some()
            )
        })
        .collect();
    assert_eq!(
        tracked,
        [
            "app/unit:app/field:app-item-stamp 1 0 true",
            "app/unit:app/field:app-item-state 1 1 false",
        ]
    );
}
