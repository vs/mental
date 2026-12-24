use super::*;
use crate::python::DistRecord;

#[test]
fn a_patch_release_checks_as_its_minor_version() {
    assert_eq!(version("3.13.1").unwrap(), version("3.13").unwrap());
}

#[test]
fn a_version_that_is_not_one_is_an_error() {
    assert!(matches!(
        version("three"),
        Err(ResolveError::PythonVersion { .. })
    ));
}

/// The resolver of the unit `fx` of `tests/fixtures`, which pins nothing,
/// with `file` in it and `records` in its environment.
fn fixtures(file: &PythonFile, records: &[DistRecord]) -> Resolver {
    let unit = BuildUnit {
        id: mental_model::Id::parse("fx/unit:fx").unwrap(),
        dir: ".".to_owned(),
        roots: BTreeSet::from([".".to_owned()]),
        python: Some(mental_model::Python {
            version: "3.12".to_owned(),
            from: mental_model::PythonFrom::PythonVersionFile,
        }),
        requires_python: None,
        lock: None,
        environment: Some(".venv".to_owned()),
        source: mental_model::Source::Extractor,
    };
    let environment = Environment {
        project_dir: concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures"),
        records,
    };
    Resolver::new(&unit, &[], &environment, &[], file).unwrap()
}

#[test]
fn a_definition_on_no_search_path_is_not_found() {
    let symbols = PythonFile {
        path: "symbols.py",
        text: "",
    };
    let resolver = fixtures(&symbols, &[]);
    let outside = SystemPathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs"));
    let file = system_path_to_file(&resolver.db, &outside).unwrap();
    let (outcome, _) = resolver.target(file, TextRange::default());
    assert_eq!(
        outcome,
        Outcome::Unresolved {
            reason: Reason::NotFound
        }
    );
}

#[test]
fn an_editable_distribution_the_unit_does_not_pin_is_known_by_its_name() {
    let app = PythonFile {
        path: "app.py",
        text: "import local_pkg",
    };
    let named = |records: &[DistRecord]| {
        let resolver = fixtures(&app, records);
        resolver.unpinned(resolver.program(&app), TextSize::new(7))
    };
    let record = DistRecord {
        dist_info: "local_pkg-0.1.0.dist-info",
        text: "local_pkg.pth,,\n",
    };
    assert_eq!(named(&[record]).as_deref(), Some("local-pkg"));
    assert_eq!(named(&[]), None);
}

#[test]
fn definitions_with_one_outcome_are_one_target_a_def_when_any_is() {
    let outcome = |name: &str| {
        Outcome::Resolved(Definition {
            module: "m".to_owned(),
            name: name.to_owned(),
        })
    };
    let found = [
        (outcome("split"), false),
        (outcome("split"), true),
        (outcome("plain"), false),
        (outcome("plain"), false),
        (outcome("late"), true),
        (outcome("late"), false),
    ];
    assert_eq!(
        merged(found.into_iter()),
        Targets::from([
            (outcome("late"), true),
            (outcome("plain"), false),
            (outcome("split"), true),
        ])
    );
}
