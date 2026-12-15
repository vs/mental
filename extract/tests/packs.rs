//! Packs generated from declarations, each symbol checked by ty against
//! the fixtures' environment: `greet` 1.0 is pinned and installed, `stray`
//! is installed with no pin.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use mental_extract::{
    Declaration, DistRecord, Environment, Generated, PythonFile, ResolveError, analyse,
    generate_database, reached_packs, read_declaration,
};
use mental_model::{
    BuildUnit, Checker, Code, Diagnostic, External, Id, Origin, Outcome, Pack, PackClass, Package,
    Pin, Python, PythonFrom, Site, SiteKind, Source,
};

const SITE_PACKAGES: &str = ".venv/lib/python3.12/site-packages";

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn unit() -> BuildUnit {
    BuildUnit {
        id: Id::parse("fx/unit:fx").expect("a unit ID"),
        dir: ".".to_owned(),
        roots: BTreeSet::from([".".to_owned()]),
        python: Some(Python {
            version: "3.12".to_owned(),
            from: PythonFrom::PythonVersionFile,
        }),
        requires_python: None,
        lock: None,
        environment: Some(".venv".to_owned()),
        source: Source::Extractor,
    }
}

fn greet() -> Pin {
    Pin {
        id: Id::parse("fx/unit:fx/pin:greet").expect("a pin ID"),
        package: "greet".to_owned(),
        version: "1.0".to_owned(),
        origin: Origin::Registry("https://pypi.org/simple".to_owned()),
        source: Source::Extractor,
    }
}

/// A site whose outcome is in `package`.
fn site(slug: &str, package: Package) -> Site {
    Site {
        id: Id::parse(&format!("fx/unit:fx/site:{slug}")).expect("the test names sites with slugs"),
        kind: SiteKind::Import,
        outcome: Outcome::External(External {
            package,
            module: "m".to_owned(),
            name: String::new(),
        }),
        checker: Checker {
            name: "ty".to_owned(),
            version: "0.0.105".to_owned(),
        },
        source: Source::Extractor,
    }
}

/// Sites that reach `greet` and the standard library.
fn sites() -> Vec<Site> {
    vec![
        site("greet", Package::Pin(greet().id)),
        site("os", Package::Stdlib),
    ]
}

/// `declarations`, by text, read.
fn declared(declarations: &[&str]) -> Vec<mental_extract::Declared> {
    declarations
        .iter()
        .map(|text| read_declaration("test.toml", text).expect("the test's declarations read"))
        .collect()
}

/// Generates the packs of `declarations`, by text, that `sites` of `unit`
/// reach.
fn generate(
    unit: &BuildUnit,
    sites: &[Site],
    declarations: &[&str],
) -> Result<(Vec<Generated>, Vec<Diagnostic>), ResolveError> {
    let site_packages = dir().join(SITE_PACKAGES);
    let records: Vec<(String, String)> = ["greet-1.0.dist-info", "stray-2.0.dist-info"]
        .into_iter()
        .map(|dist_info| {
            let text = fs::read_to_string(site_packages.join(dist_info).join("RECORD"))
                .expect("every .dist-info of the fixtures has a RECORD");
            (dist_info.to_owned(), text)
        })
        .collect();
    let records: Vec<DistRecord> = records
        .iter()
        .map(|(dist_info, text)| DistRecord { dist_info, text })
        .collect();
    let project_dir = dir();
    let environment = Environment {
        project_dir: project_dir.to_str().expect("the fixtures' path is UTF-8"),
        records: &records,
    };
    let declared = declared(declarations);
    let declarations: Vec<Declaration> = declared
        .iter()
        .map(|declared| Declaration {
            declared,
            generator: "g",
        })
        .collect();
    let pins = [greet()];
    let files: [PythonFile; 0] = [];
    let analysis = analyse(unit, &pins, &environment, &files, &declarations)?;
    let reached = reached_packs(unit, &pins, sites, &declarations)?;
    let mut packs = Vec::new();
    let mut diagnostics = Vec::new();
    for generated in analysis.generate_packs(&reached) {
        match generated {
            Ok(generated) => packs.push(generated),
            Err(problems) => diagnostics.extend(problems),
        }
    }
    Ok((packs, diagnostics))
}

/// What a generation gives, as one line per pack and per diagnostic.
fn lines(result: (Vec<Generated>, Vec<Diagnostic>)) -> Vec<String> {
    let (packs, diagnostics) = result;
    let packs = packs.into_iter().map(|generated| {
        format!(
            "pack {} {} {} rules",
            generated.pack.package,
            generated
                .pack
                .version
                .as_deref()
                .expect("a package's pack has its version"),
            generated.rules.len()
        )
    });
    let diagnostics = diagnostics.into_iter().map(|diagnostic| {
        let id = diagnostic.id.as_ref().map_or("", Id::as_str).to_owned();
        format!("{:?} {id}: {}", diagnostic.code, diagnostic.message)
    });
    packs.chain(diagnostics).collect()
}

const GREET: &str = "package = \"greet\"\nversions = \">=1, <2\"\nclosed = true\n\
     [[effect]]\nsymbol = \"greet:hello\"\neffect = \"send\"\nraises = [\"builtins:ValueError\"]\n";

const STDLIB: &str = "package = \"stdlib\"\nversions = \">=3.12\"\nclosed = true\n\
     [[config]]\nsymbol = \"os:getenv\"\naccess = \"call\"\nname = \"arg:0\"\nrequired = false\n\
     [[config]]\nsymbol = \"os:environ\"\naccess = \"subscript\"\nname = \"key\"\nrequired = true\n";

#[test]
fn each_reached_package_with_a_declaration_is_listed_at_its_installed_version() {
    let stray = Package::Pin(Id::parse("fx/unit:fx/pin:stray").unwrap());
    let unreached = "package = \"requests\"\nversions = \">=1\"\ninert = true\n";
    let declared = declared(&[STDLIB, unreached, GREET]);
    let declarations: Vec<Declaration> = declared
        .iter()
        .map(|declared| Declaration {
            declared,
            generator: "g",
        })
        .collect();
    let pins = [
        greet(),
        Pin {
            id: Id::parse("fx/unit:fx/pin:stray").unwrap(),
            package: "stray".to_owned(),
            version: "2.0".to_owned(),
            ..greet()
        },
    ];
    let mut sites = sites();
    sites.push(site("stray", stray));
    let unit = unit();
    let reached: Vec<String> = reached_packs(&unit, &pins, &sites, &declarations)
        .unwrap()
        .iter()
        .map(|reached| {
            format!(
                "{} {} {} {:?}",
                reached.declaration.declared.package,
                reached.installed.version,
                reached.installed.record.as_str(),
                reached.installed.package
            )
        })
        .collect();
    assert_eq!(
        reached,
        [
            "greet 1.0 fx/unit:fx/pin:greet Pin(Id(\"fx/unit:fx/pin:greet\"))",
            "stdlib 3.12 fx/unit:fx Stdlib",
        ]
    );
}

/// `postgres` is also the name of a package on the Python index: a pin of
/// that name reaches no database's declaration, which has no versions to
/// check it against.
#[test]
fn a_pin_named_as_a_database_reaches_no_declaration() {
    let postgres = "database = \"postgres\"\nisolation = \"read-committed\"\n";
    let declared = declared(&[GREET, postgres]);
    let declarations: Vec<Declaration> = declared
        .iter()
        .map(|declared| Declaration {
            declared,
            generator: "g",
        })
        .collect();
    let pin = Pin {
        id: Id::parse("fx/unit:fx/pin:postgres").unwrap(),
        package: "postgres".to_owned(),
        version: "4.0".to_owned(),
        ..greet()
    };
    let mut sites = sites();
    sites.push(site("postgres", Package::Pin(pin.id.clone())));
    let unit = unit();
    let pins = [greet(), pin];
    let reached = reached_packs(&unit, &pins, &sites, &declarations).unwrap();
    let reached: Vec<&str> = reached
        .iter()
        .map(|reached| reached.declaration.declared.package.as_str())
        .collect();
    assert_eq!(reached, ["greet"]);
}

/// A database's declaration names no package to check: its pack has no
/// version, and its rules are the declaration's.
#[test]
fn a_database_declaration_is_its_pack_with_no_version() {
    let declared = read_declaration(
        "postgres.toml",
        "database = \"postgres\"\nisolation = \"read-committed\"\n",
    )
    .expect("the declaration reads");
    let generated = generate_database(&declared, "g");
    assert_eq!(
        generated.pack,
        Pack {
            id: Id::parse("postgres").expect("a pack ID"),
            ecosystem: "python".to_owned(),
            package: "postgres".to_owned(),
            version: None,
            generator: "g".to_owned(),
            class: PackClass::Modelled,
            closed: false,
            source: Source::Extractor,
        }
    );
    assert_eq!(generated.rules, declared.rules);
}

#[test]
fn a_declaration_of_each_reached_package_is_checked_into_its_pack() {
    let unreached = "package = \"requests\"\nversions = \">=1\"\ninert = true\n";
    assert_eq!(
        lines(generate(&unit(), &sites(), &[GREET, STDLIB, unreached]).unwrap()),
        ["pack greet 1.0 1 rules", "pack stdlib 3.12 2 rules"]
    );
}

#[test]
fn each_symbol_not_where_declared_is_reported_and_fails_its_pack() {
    let greet = "package = \"greet\"\nversions = \">=1\"\nclosed = true\n\
         [[effect]]\nsymbol = \"greet:goodbye\"\neffect = \"send\"\n\
         [[effect]]\nsymbol = \"greet:hello\"\neffect = \"send\"\nraises = [\"stray:thing\"]\n";
    let stdlib = "package = \"stdlib\"\nversions = \">=3.12\"\nclosed = true\n\
         [[effect]]\nsymbol = \"random:Random.random\"\neffect = \"random\"\n";
    let head = "DeclarationSymbolMissing";
    let tail = "correct the declaration for this version";
    assert_eq!(
        lines(generate(&unit(), &sites(), &[greet, stdlib]).unwrap()),
        [
            format!(
                "{head} fx/unit:fx/pin:greet: the declaration `packs/python/greet.toml` names \
                 `greet:goodbye`, which greet 1.0 does not define there: the type checker finds \
                 nothing by that name; {tail}"
            ),
            format!(
                "{head} fx/unit:fx/pin:greet: the declaration `packs/python/greet.toml` names \
                 `stray:thing`, which greet 1.0 does not define there: the type checker finds it \
                 in a file no pinned package installed; {tail}"
            ),
            format!(
                "{head} fx/unit:fx: the declaration `packs/python/stdlib.toml` names \
                 `random:Random.random`, which stdlib 3.12 does not define there: the type \
                 checker finds `_random:Random.random`; {tail}"
            ),
        ]
    );
}

#[test]
fn a_version_outside_the_declaration_fails_its_pack() {
    let greet = "package = \"greet\"\nversions = \">=2\"\ninert = true\n";
    let result = generate(&unit(), &sites(), &[greet]).unwrap();
    assert_eq!(result.0, []);
    assert_eq!(
        result
            .1
            .iter()
            .map(|diagnostic| diagnostic.code)
            .collect::<Vec<_>>(),
        [Code::DeclarationVersion]
    );
}

#[test]
fn sites_that_reach_no_package_generate_nothing() {
    let project = Site {
        outcome: Outcome::Unresolved {
            reason: mental_model::Reason::NotFound,
        },
        ..site("local", Package::Stdlib)
    };
    assert_eq!(
        lines(generate(&unit(), &[project], &[GREET, STDLIB]).unwrap()),
        Vec::<String>::new()
    );
}

#[test]
fn a_unit_with_no_python_version_cannot_be_checked() {
    let unit = BuildUnit {
        python: None,
        ..unit()
    };
    assert_eq!(
        generate(&unit, &sites(), &[GREET]),
        Err(ResolveError::Unprepared {
            missing: "Python version"
        })
    );
}

#[test]
fn a_unit_with_no_environment_cannot_be_checked() {
    let unit = BuildUnit {
        environment: None,
        ..unit()
    };
    assert_eq!(
        generate(&unit, &sites(), &[GREET]),
        Err(ResolveError::Unprepared {
            missing: "environment"
        })
    );
}
