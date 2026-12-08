use mental_model::Reason;

use super::*;
use crate::pack::read_declaration;

const LIB: &str = "package = \"lib\"\nversions = \">=1, <2\"\nclosed = true\n\
     [[effect]]\nsymbol = \"lib.client:Client.send\"\neffect = \"send\"\nraises = [\"other.errors:Failed\"]\n\
     [[effect]]\nsymbol = \"@made\"\nmember = \"put\"\neffect = \"write\"\n\
     [[store]]\nsymbol = \"lib.orm:base\"\nfield = \"lib.orm:Column\"\n\
     [[type]]\nsymbol = \"lib:make\"\ngives = \"@made\"\nto = \"result\"\n\
     [[type]]\nsymbol = \"lib.app:App.task\"\ngives = \"lib.task:Task\"\nto = \"decorated\"\n\
     [[slot]]\nsymbol = \"lib.cli:Group.command\"\nentry = \"command\"\nhandler = \"decorated\"\nname = \"decorated:name\"\n\
     [[config]]\nsymbol = \"lib.env:read\"\naccess = \"call\"\nname = \"arg:0\"\nrequired = false\n\
     [[setting]]\nsymbol = \"lib.app:App.conf\"\nmember = \"acks\"\nvalue = \"assigned\"\n";

fn declared(text: &str) -> Declared {
    read_declaration("lib.toml", text).unwrap()
}

fn definition(text: &str) -> Definition {
    let (module, name) = text.split_once(':').unwrap();
    Definition {
        module: module.to_owned(),
        name: name.to_owned(),
    }
}

fn pin() -> Package {
    Package::Pin(Id::parse("app/unit:app/pin:lib").unwrap())
}

fn other_pin() -> Package {
    Package::Pin(Id::parse("app/unit:app/pin:other").unwrap())
}

fn external(package: &Package, at: &str) -> Outcome {
    let at = definition(at);
    Outcome::External(External {
        package: package.clone(),
        module: at.module,
        name: at.name,
    })
}

/// What a checker that finds each definition where the declaration says,
/// a rule's symbol in `lib` and the rest in `other`, gives; `change`
/// replaces what it gives for one.
fn found<'d>(
    declared: &'d Declared,
    change: &[(&str, BTreeSet<Outcome>)],
) -> BTreeMap<&'d Definition, BTreeSet<Outcome>> {
    named(declared)
        .map(|(at, own)| {
            let written = format!("{}:{}", at.module, at.name);
            let outcomes = change
                .iter()
                .find(|(changed, _)| *changed == written)
                .map_or_else(
                    || {
                        let package = if own { pin() } else { other_pin() };
                        BTreeSet::from([external(&package, &written)])
                    },
                    |(_, outcomes)| outcomes.clone(),
                );
            (at, outcomes)
        })
        .collect()
}

fn run(
    declared: &Declared,
    version: &str,
    change: &[(&str, BTreeSet<Outcome>)],
) -> Result<Generated, Vec<Diagnostic>> {
    let package = pin();
    let record = Id::parse("app/unit:app/pin:lib").unwrap();
    let installed = Installed {
        package: &package,
        version,
        record: &record,
    };
    generate(declared, &installed, "g", &found(declared, change))
}

/// The message of each diagnostic, after checking each names the pin.
#[track_caller]
fn messages(result: Result<Generated, Vec<Diagnostic>>, code: Code) -> Vec<String> {
    let diagnostics = result.unwrap_err();
    for diagnostic in &diagnostics {
        assert_eq!(diagnostic.code, code);
        assert_eq!(
            diagnostic.id.as_ref().map(Id::as_str),
            Some("app/unit:app/pin:lib")
        );
        assert_eq!(diagnostic.at, None);
    }
    diagnostics
        .into_iter()
        .map(|diagnostic| diagnostic.message)
        .collect()
}

#[test]
fn every_definition_but_a_pack_type_is_named_and_only_symbols_are_own() {
    let declared = declared(LIB);
    let named: Vec<String> = named(&declared)
        .map(|(at, own)| format!("{}:{} {own}", at.module, at.name))
        .collect();
    assert_eq!(
        named,
        [
            "lib.env:read true",
            "lib.client:Client.send true",
            "other.errors:Failed false",
            "lib.app:App.conf true",
            "lib.cli:Group.command true",
            "lib.orm:base true",
            "lib.orm:Column false",
            "lib.app:App.task true",
            "lib.task:Task false",
            "lib:make true",
        ]
    );
}

#[test]
fn a_declaration_whose_definitions_are_all_found_is_its_pack() {
    let declared = declared(LIB);
    let generated = run(&declared, "1.4.2", &[]).unwrap();
    assert_eq!(generated.rules, declared.rules);
    assert_eq!(
        generated.pack,
        Pack {
            id: Id::parse("lib").unwrap(),
            ecosystem: "python".to_owned(),
            package: "lib".to_owned(),
            version: Some("1.4.2".to_owned()),
            generator: "g".to_owned(),
            class: PackClass::Modelled,
            closed: true,
            source: Source::Extractor,
        }
    );
}

#[test]
fn an_inert_declaration_is_an_inert_pack() {
    let declared = declared("package = \"lib\"\nversions = \">=1\"\ninert = true\n");
    let generated = run(&declared, "1.0", &[]).unwrap();
    assert_eq!(generated.pack.class, PackClass::Inert);
    assert!(!generated.pack.closed);
    assert_eq!(generated.rules, []);
}

#[test]
fn a_version_outside_the_range_is_reported_and_nothing_is_checked() {
    let declared = declared(LIB);
    let nothing_found = [("lib.env:read", BTreeSet::new())];
    assert_eq!(
        messages(
            run(&declared, "2.0", &nothing_found),
            Code::DeclarationVersion
        ),
        [
            "lib 2.0 lies outside the versions `>=1, <2` that the declaration \
             `packs/python/lib.toml` was written for; use a version in that range, or extend \
             the declaration after checking it against 2.0"
        ]
    );
    assert!(run(&declared, "1.99", &[]).is_ok());
}

#[test]
fn each_definition_not_found_where_declared_is_reported_with_what_was_found() {
    let declared = declared(LIB);
    let project = Outcome::Resolved(definition("app.client:Client.send"));
    let elsewhere = external(&pin(), "lib.base:Base.command");
    let unpinned = Outcome::Unresolved {
        reason: Reason::NotFound,
    };
    let change = [
        ("lib.env:read", BTreeSet::new()),
        (
            "lib.client:Client.send",
            BTreeSet::from([project, external(&pin(), "lib.client:Client.send")]),
        ),
        ("lib.cli:Group.command", BTreeSet::from([elsewhere])),
        (
            "lib.app:App.conf",
            BTreeSet::from([external(&other_pin(), "lib.app:App.conf")]),
        ),
        ("lib.orm:Column", BTreeSet::from([unpinned])),
        ("lib:make", BTreeSet::from([external(&pin(), "lib:made")])),
    ];
    let head = "the declaration `packs/python/lib.toml` names";
    let tail = "correct the declaration for this version";
    assert_eq!(
        messages(
            run(&declared, "1.0", &change),
            Code::DeclarationSymbolMissing
        ),
        [
            format!(
                "{head} `lib.env:read`, which lib 1.0 does not define there: the type checker \
                 finds nothing by that name; {tail}"
            ),
            format!(
                "{head} `lib.client:Client.send`, which lib 1.0 does not define there: the type \
                 checker finds `app.client:Client.send` in the project; {tail}"
            ),
            format!(
                "{head} `lib.app:App.conf`, which lib 1.0 does not define there: the type \
                 checker finds it in another package; {tail}"
            ),
            format!(
                "{head} `lib.cli:Group.command`, which lib 1.0 does not define there: the type \
                 checker finds `lib.base:Base.command`; {tail}"
            ),
            format!(
                "{head} `lib.orm:Column`, which lib 1.0 does not define there: the type checker \
                 finds it in a file no pinned package installed; {tail}"
            ),
            format!(
                "{head} `lib:make`, which lib 1.0 does not define there: the type checker finds \
                 `lib:made`; {tail}"
            ),
        ]
    );
}

#[test]
fn a_definition_a_rule_only_names_may_be_in_any_package() {
    let declared = declared(LIB);
    let change = [(
        "other.errors:Failed",
        BTreeSet::from([external(&pin(), "other.errors:Failed")]),
    )];
    assert!(run(&declared, "1.0", &change).is_ok());
}
