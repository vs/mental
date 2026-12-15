#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::fs;
use std::path::{Path, PathBuf};

use super::*;

#[track_caller]
fn module(path: &str, roots: &[&str]) -> String {
    module_name(path, &roots.iter().map(|root| (*root).to_owned()).collect())
}

#[test]
fn a_module_is_its_path_under_the_root() {
    assert_eq!(module("app/jobs/run.py", &["."]), "app.jobs.run");
    assert_eq!(module("src/app/run.py", &["src"]), "app.run");
}

#[test]
fn a_package_is_its_folder() {
    assert_eq!(module("app/__init__.py", &["."]), "app");
    assert_eq!(module("__init__.py", &["."]), "");
    assert_eq!(module("app/x__init__.py", &["."]), "app.x__init__");
}

#[test]
fn the_deepest_root_names_the_module() {
    assert_eq!(module("src/app/run.py", &[".", "src"]), "app.run");
    assert_eq!(module("tools/run.py", &[".", "src"]), "tools.run");
}

#[test]
fn a_path_that_is_no_module_is_named_by_its_path() {
    assert_eq!(
        module("code-generation/gen.py", &["."]),
        "code-generation/gen.py"
    );
    let migration = "mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py";
    assert_eq!(module(migration, &["."]), migration);
    assert_eq!(module("app/class/x.py", &["."]), "app/class/x.py");
    assert_eq!(module("app/tasks.py", &["."]), "app.tasks");
}

#[test]
fn a_package_that_is_no_module_keeps_its_init_file() {
    assert_eq!(
        module("dev/code-generation/utils/__init__.py", &["."]),
        "dev/code-generation/utils/__init__.py"
    );
    assert_eq!(module("src/my-app/run.py", &[".", "src"]), "my-app/run.py");
}

/// The one collision of a path name with a module name (specification
/// 6.2), kept until the owner says whether such a name starts with `./`.
#[test]
fn a_dotted_stem_under_the_root_is_named_as_a_module_can_be() {
    assert_eq!(module("gen.code.py", &["."]), "gen.code.py");
    assert_eq!(module("gen/code/py.py", &["."]), "gen.code.py");
}

proptest::proptest! {
    /// A file's name is its path, when a part of it is no identifier, or a
    /// dotted name ty accepts that gives the path back.
    #[test]
    fn a_name_is_the_path_or_a_module_that_gives_it_back(
        parts in proptest::collection::vec("[a-zA-Z0-9_. -]{1,6}|__init__|class", 1..4)
    ) {
        let path = format!("{}.py", parts.join("/"));
        let name = module(&path, &["."]);
        if name == path {
            proptest::prop_assert!(parts
                .iter()
                .any(|part| part.contains('.') || ModuleName::new(part).is_none()));
        } else {
            let back = name.replace('.', "/");
            proptest::prop_assert!(name.is_empty() || ModuleName::new(&name).is_some());
            proptest::prop_assert!(
                path == format!("{back}.py")
                    || path == format!("{back}/__init__.py")
                    || (name.is_empty() && path == "__init__.py"),
                "{path} named {name}"
            );
        }
    }
}

#[test]
fn a_group_drops_only_trailing_digit_segments() {
    assert_eq!(group("m-callee-s-commit-0-12"), "m-callee-s-commit");
    assert_eq!(group("m-callee-s3-put-object"), "m-callee-s3-put-object");
    assert_eq!(group("m-callee-2-x"), "m-callee-2-x");
}

fn fixtures(dir: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && !path.ends_with(".venv") {
            fixtures(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "py") {
            found.push(path);
        }
    }
}

/// Parsing and listing see one file and no checker, so every prefix of
/// every fixture is listed, sites and obligations, without a panic and
/// with each syntax error.
#[test]
fn no_prefix_of_a_fixture_panics_and_each_syntax_error_is_reported() {
    let mut found = Vec::new();
    fixtures(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures"),
        &mut found,
    );
    for path in found {
        let text = fs::read_to_string(&path).unwrap();
        for (end, _) in text.char_indices() {
            let prefix = &text[..end];
            let (module, diagnostics) = parse::parse("fixture.py", prefix);
            sites::sites("fixture", &module.body);
            obligations::obligations("fixture", prefix, &module.body);
            let errors = ruff_python_parser::parse_unchecked_source(
                prefix,
                ruff_python_ast::PySourceType::Python,
            )
            .errors()
            .len();
            assert_eq!(
                diagnostics.len(),
                errors,
                "{} up to byte {end}",
                path.display()
            );
        }
    }
}

fn rule(id: &str, kind: RuleKind) -> mental_model::Rule {
    mental_model::Rule {
        id: Id::parse(id).unwrap(),
        symbol: None,
        member: None,
        kind,
        source: Source::Extractor,
    }
}

fn task_slot(delivery: Delivery) -> RuleKind {
    RuleKind::Slot(mental_model::Slot::Task {
        handler: mental_model::Selector::Decorated,
        name: None,
        queue: None,
        bound: None,
        max_retries: None,
        retry_delay: None,
        delivery,
    })
}

fn late_ack() -> RuleKind {
    RuleKind::Setting {
        name: "acks_late".to_owned(),
        value: mental_model::SettingValue::From(mental_model::Selector::Assigned),
        means: Some(Means::LateAck),
        raises: None,
    }
}

/// The pack of `package`, with a task slot of `delivery`, a route slot and
/// a late-ack setting rule.
fn generated(package: &str, delivery: Delivery) -> Generated {
    Generated {
        pack: mental_model::Pack {
            id: Id::root(&slugify(package).unwrap()),
            ecosystem: "python".to_owned(),
            package: package.to_owned(),
            version: Some("1.0".to_owned()),
            generator: "g".to_owned(),
            class: mental_model::PackClass::Modelled,
            closed: true,
            source: Source::Extractor,
        },
        rules: vec![
            rule(&format!("{package}/rule:slot-task"), task_slot(delivery)),
            rule(
                &format!("{package}/rule:slot-route"),
                RuleKind::Slot(mental_model::Slot::Route {
                    handler: mental_model::Selector::Decorated,
                    method: "GET".to_owned(),
                    path: mental_model::Selector::Arg(0),
                    router: None,
                }),
            ),
            rule(&format!("{package}/rule:setting-acks"), late_ack()),
        ],
    }
}

fn acks(package: &str, value: &str) -> Setting {
    Setting {
        id: Id::parse(&format!("app/unit:app/setting:{package}-acks")).unwrap(),
        name: "acks_late".to_owned(),
        value: value.to_owned(),
        site: Id::parse("app/unit:app/site:app-write-receiver-conf-acks").unwrap(),
        rule: Id::parse(&format!("{package}/rule:setting-acks")).unwrap(),
        source: Source::Extractor,
    }
}

/// Each task entry takes its slot's delivery, unless a late-ack setting of
/// the slot's pack decides it: `True` makes it at-least-once, `False`
/// at-most-once. A setting of another pack decides nothing, and where the
/// setting is no `True` or `False`, or is written more than once, the
/// entry has no delivery: the extractor never guesses one. A route has no
/// delivery from its slot.
#[test]
fn delivery_of_a_task_entry() {
    let lib = generated("lib", Delivery::AtMostOnce);
    let other = generated("other", Delivery::AtLeastOnce);
    let (lib_record, other_record) = (
        Id::parse("app/unit:app/pack:lib").unwrap(),
        Id::parse("app/unit:app/pack:other").unwrap(),
    );
    let packs = [
        UsedPack {
            record: &lib_record,
            pack: &lib,
        },
        UsedPack {
            record: &other_record,
            pack: &other,
        },
    ];
    let kinds = rule_kinds(&packs);
    let work = Id::parse("app/unit:app/entry:task-app-work").unwrap();
    let ship = Id::parse("app/unit:app/entry:task-app-ship").unwrap();
    let route = Id::parse("app/unit:app/entry:route-app-get").unwrap();
    let slots = BTreeMap::from([
        (work.clone(), Id::parse("lib/rule:slot-task").unwrap()),
        (ship.clone(), Id::parse("other/rule:slot-task").unwrap()),
        (route, Id::parse("lib/rule:slot-route").unwrap()),
    ]);
    let of = |settings: &[Setting]| {
        let found = deliveries(&kinds, &slots, settings);
        (found.get(&work).cloned(), found.len())
    };
    let other_ship = (ship.clone(), (Delivery::AtLeastOnce, None));
    assert_eq!(
        deliveries(&kinds, &slots, &[]),
        BTreeMap::from([(work.clone(), (Delivery::AtMostOnce, None)), other_ship])
    );
    let set = acks("lib", "True");
    assert_eq!(
        of(std::slice::from_ref(&set)),
        (Some((Delivery::AtLeastOnce, Some(set.id.clone()))), 2)
    );
    let unset = acks("lib", "False");
    assert_eq!(
        of(std::slice::from_ref(&unset)),
        (Some((Delivery::AtMostOnce, Some(unset.id.clone()))), 2)
    );
    let elsewhere = acks("other", "True");
    assert_eq!(
        deliveries(&kinds, &slots, std::slice::from_ref(&elsewhere)),
        BTreeMap::from([
            (work.clone(), (Delivery::AtMostOnce, None)),
            (ship, (Delivery::AtLeastOnce, Some(elsewhere.id.clone()))),
        ])
    );
    assert_eq!(of(&[acks("lib", "ACKS_LATE")]), (None, 1));
    assert_eq!(of(&[set, unset]), (None, 1));
}
