//! The reference sites of Python files and their outcomes: every fixture in
//! `tests/fixtures/` against the `# $ kind=slug@outcome` expectations on
//! its lines, an independent count of every site, and report-jobs against
//! its hand-written reference; with report-jobs' own environment, every
//! declaration of `packs/` checked into its pack, and the facts those packs
//! give, and stage 3's records derived from them, machines and moves
//! included, equal to the reference without the names and summaries stage
//! 4 gives them.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use mental_extract::{
    Analysis, Declaration, Declared, DistRecord, Environment, Facts, Generated, LeftOut,
    PythonFile, Reached, ResolveError, Sites, UsedPack, analyse, check, mechanical, reached_packs,
    read_declaration,
};
use mental_model::{
    Anchor, BuildUnit, Code, Definition, Diagnostic, Entity, EntityKind, EntryKind, Evidence,
    External, Id, IsolationFrom, IsolationLevel, Kind, Obligation, Origin, Outcome, Package, Pin,
    Python, PythonFrom, Reason, Runs, Site, SiteKind, Source, StandsFor, TransitionFrom, Verdict,
    Written, jsonl,
};
use proptest::collection::vec;
use proptest::prelude::*;
use ruff_python_ast::visitor::{self, Visitor};
use ruff_python_ast::{Decorator, ExceptHandler, Expr, PySourceType, Stmt};
use ruff_python_parser::parse_unchecked_source;
use serde::Serialize;
use serde::de::DeserializeOwned;

const MARK: &str = "# $ ";
const SITE_PACKAGES: &str = "lib/python3.12/site-packages";

/// Asserts that `derived` are the records of `reference`, a stage 3 file of
/// a reference, each with what stage 4 gives it cleared by `unnamed`.
#[track_caller]
fn assert_stage_3<T: DeserializeOwned + Serialize + Ord>(
    derived: &[T],
    reference: &str,
    unnamed: fn(&mut T),
) {
    let mut records: Vec<T> = jsonl::read(reference).expect("the reference is canonical");
    records.iter_mut().for_each(unnamed);
    assert_eq!(jsonl::write(derived), jsonl::write(&records));
}

/// A project on disk, read the way `mentalc` reads it.
#[derive(Clone)]
struct Project {
    dir: PathBuf,
    unit: BuildUnit,
    pins: Vec<Pin>,
    /// The groups `uv sync` leaves out, of every unit of the build model.
    left_out: Vec<LeftOut>,
    records: Vec<(String, String)>,
    files: Vec<(String, String)>,
}

/// A unit whose environment is `environment`, relative to its directory.
fn unit(name: &str, root: &str, environment: &str) -> BuildUnit {
    BuildUnit {
        id: Id::parse(&format!("{name}/unit:{name}")).expect("the test names units with slugs"),
        dir: ".".to_owned(),
        roots: BTreeSet::from([root.to_owned()]),
        python: Some(Python {
            version: "3.12".to_owned(),
            from: PythonFrom::PythonVersionFile,
        }),
        requires_python: None,
        lock: None,
        environment: Some(environment.to_owned()),
        source: Source::Extractor,
    }
}

/// The `RECORD` of each distribution installed in `environment`.
fn records(environment: &Path) -> Vec<(String, String)> {
    let site_packages = environment.join(SITE_PACKAGES);
    let mut records: Vec<(String, String)> = fs::read_dir(&site_packages)
        .expect("the environment's site-packages reads; run `uv sync` for report-jobs")
        .map(|entry| entry.expect("a site-packages entry reads").file_name())
        .map(|name| {
            name.to_str()
                .expect("an installed name is UTF-8")
                .to_owned()
        })
        .filter(|name| name.ends_with(".dist-info"))
        .map(|name| {
            let text = fs::read_to_string(site_packages.join(&name).join("RECORD"))
                .expect("every .dist-info has a RECORD");
            (name, text)
        })
        .collect();
    records.sort();
    records
}

/// Every `.py` file under `tests/fixtures`, outside its environment.
fn fixtures() -> Project {
    fn walk(dir: &Path, found: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).expect("the fixture folder reads") {
            let path = entry.expect("a fixture folder entry reads").path();
            if path.is_dir() && !path.ends_with(".venv") {
                walk(&path, found);
            } else if path.extension().is_some_and(|extension| extension == "py") {
                found.push(path);
            }
        }
    }
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut found = Vec::new();
    walk(&dir, &mut found);
    found.sort();
    let files = found
        .into_iter()
        .map(|path| {
            let relative = path
                .strip_prefix(&dir)
                .expect("a fixture lies under the fixture folder")
                .to_str()
                .expect("a fixture path is UTF-8");
            let text = fs::read_to_string(&path).expect("a fixture reads as UTF-8");
            (relative.to_owned(), text)
        })
        .collect();
    let unit = unit("fx", ".", ".venv");
    let greet = Pin {
        id: Id::parse("fx/unit:fx/pin:greet").expect("a pin ID"),
        package: "greet".to_owned(),
        version: "1.0".to_owned(),
        origin: Origin::Registry("https://pypi.org/simple".to_owned()),
        source: Source::Extractor,
    };
    Project {
        records: records(&dir.join(".venv")),
        dir,
        unit,
        pins: vec![greet],
        left_out: Vec::new(),
        files,
    }
}

/// Resolves the project and checks what holds for every build: one anchor
/// per site, each quote at its lines, and IDs unique. The diagnostics are
/// the files' problems and those the gate finds with no pack.
fn build(project: &Project) -> Result<(Sites, Vec<Diagnostic>), ResolveError> {
    let (sites, diagnostics) = opened(project, |analysis| {
        let gated = analysis.gate(&analysis.facts(&[]), &project.pins, &[], &project.left_out);
        let diagnostics = [analysis.problems(), &gated.problems].concat();
        (analysis.sites().clone(), diagnostics)
    })?;
    let ids: BTreeSet<&Id> = sites.sites.iter().map(|site| &site.id).collect();
    assert_eq!(ids.len(), sites.sites.len(), "every site has its own ID");
    let anchored: Vec<&Id> = sites.anchors.iter().map(|anchor| &anchor.id).collect();
    let listed: Vec<&Id> = sites.sites.iter().map(|site| &site.id).collect();
    assert_eq!(anchored, listed, "one anchor per site");
    for anchor in &sites.anchors {
        let (_, text) = project
            .files
            .iter()
            .find(|(path, _)| *path == anchor.path)
            .expect("an anchor names a file that was listed");
        let [first, last]: [u32; 2] = anchor.lines.into();
        let lines: Vec<&str> = text
            .lines()
            .skip(first as usize - 1)
            .take((last - first + 1) as usize)
            .collect();
        assert_eq!(lines.join("\n"), anchor.quote, "{}", anchor.id);
    }
    Ok((sites, diagnostics))
}

/// What `check` returns from the project resolved with no declaration.
fn opened<T>(project: &Project, check: impl FnOnce(&Analysis) -> T) -> Result<T, ResolveError> {
    let files: Vec<PythonFile> = project
        .files
        .iter()
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let records: Vec<DistRecord> = project
        .records
        .iter()
        .map(|(dist_info, text)| DistRecord { dist_info, text })
        .collect();
    let environment = Environment {
        project_dir: project.dir.to_str().expect("the project path is UTF-8"),
        records: &records,
    };
    let analysis = analyse(&project.unit, &project.pins, &environment, &files, &[])?;
    Ok(check(&analysis))
}

/// `resolved:<module>:<name>`, `external:<pin or stdlib>:<module>:<name>`
/// or `unresolved:<reason>`.
fn written(outcome: &Outcome) -> String {
    match outcome {
        Outcome::Resolved(Definition { module, name }) => format!("resolved:{module}:{name}"),
        Outcome::External(External {
            package,
            module,
            name,
        }) => {
            let package = match package {
                Package::Pin(pin) => pin.as_str().rsplit_once(':').expect("a pin ID").1,
                Package::Stdlib => "stdlib",
            };
            format!("external:{package}:{module}:{name}")
        }
        Outcome::Unresolved { reason } => {
            let reason = match reason {
                Reason::MissingModule => "missing_module",
                Reason::NoType => "no_type",
                Reason::NotFound => "not_found",
                Reason::Ambiguous => "ambiguous",
                Reason::Dynamic => "dynamic",
                Reason::Unreachable => "unreachable",
            };
            format!("unresolved:{reason}")
        }
    }
}

/// `(line, kind, slug, outcome)` of each site, as `# $ kind=slug@outcome`
/// writes them; the outcome is compared only in a file whose marks give it.
type Seen = BTreeSet<(u32, String, String, String)>;

fn expected(text: &str) -> Seen {
    let mut seen = Seen::new();
    for (number, line) in (1..).zip(text.lines()) {
        let Some((_, marks)) = line.split_once(MARK) else {
            continue;
        };
        for mark in marks.split_whitespace() {
            let (kind, site) = mark
                .split_once('=')
                .expect("an expectation is written `kind=slug`");
            let (slug, outcome) = site.split_once('@').unwrap_or((site, ""));
            seen.insert((number, kind.to_owned(), slug.to_owned(), outcome.to_owned()));
        }
    }
    seen
}

fn found(sites: &Sites, path: &str, with_outcomes: bool) -> Seen {
    sites
        .sites
        .iter()
        .zip(&sites.anchors)
        .filter(|(_, anchor)| anchor.path == path)
        .map(|(site, anchor)| {
            let [first, _]: [u32; 2] = anchor.lines.into();
            let (_, slug) = site
                .id
                .as_str()
                .split_once("/site:")
                .expect("a site ID ends in a site segment");
            let outcome = if with_outcomes {
                written(&site.outcome)
            } else {
                String::new()
            };
            (
                first,
                site.kind.as_str().to_owned(),
                slug.to_owned(),
                outcome,
            )
        })
        .collect()
}

#[test]
fn every_fixture_lists_the_sites_and_outcomes_its_lines_expect() {
    let project = fixtures();
    let (sites, diagnostics) = build(&project).unwrap();
    for (path, text) in &project.files {
        let with_outcomes = expected(text)
            .iter()
            .any(|(_, _, _, outcome)| !outcome.is_empty());
        assert_eq!(found(&sites, path, with_outcomes), expected(text), "{path}");
        let broken = diagnostics.iter().any(|diagnostic| {
            diagnostic.code == Code::SyntaxError
                && diagnostic.at.as_ref().is_some_and(|at| at.path == *path)
        });
        assert_eq!(broken, path.starts_with("broken/"), "{path}");
    }
}

#[test]
fn a_syntax_error_says_where_and_what_to_do() {
    let (_, diagnostics) = build(&fixtures()).unwrap();
    let syntax: Vec<Diagnostic> = diagnostics
        .into_iter()
        .filter(|diagnostic| diagnostic.code == Code::SyntaxError)
        .collect();
    assert_eq!(
        jsonl::write(&syntax),
        r#"{"code":"syntax-error","at":{"path":"broken/recovery.py","lines":[4,4]},"message":"`broken/recovery.py` does not parse here: Expected `)`, found newline; the sites of the rest of the file come from the tree the parser recovered, so fix the syntax to list them all"}
{"code":"syntax-error","at":{"path":"broken/recovery.py","lines":[4,4]},"message":"`broken/recovery.py` does not parse here: Expected a parameter or the end of the parameter list; the sites of the rest of the file come from the tree the parser recovered, so fix the syntax to list them all"}
"#
    );
}

/// The fixtures register no entry point, so no import is reached.
#[test]
fn each_import_of_a_module_nowhere_is_an_error_where_reached_a_warning_elsewhere() {
    let (sites, diagnostics) = build(&fixtures()).unwrap();
    let missing: BTreeSet<&str> = sites
        .sites
        .iter()
        .filter(|site| written(&site.outcome) == "unresolved:missing_module")
        .map(|site| site.id.as_str())
        .collect();
    let reported = |code: Code| -> BTreeSet<&str> {
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.code == code)
            .filter_map(|diagnostic| diagnostic.id.as_ref().map(Id::as_str))
            .collect()
    };
    let (failing, unreached, optional) = (
        reported(Code::ModuleMissing),
        reported(Code::ModuleMissingUnreached),
        reported(Code::ModuleOptional),
    );
    assert_eq!(failing, BTreeSet::new());
    assert_eq!(
        optional,
        BTreeSet::from([
            "fx/unit:fx/site:resolve-optional-holder-import-class-absent",
            "fx/unit:fx/site:resolve-optional-import-fast-json",
            "fx/unit:fx/site:resolve-optional-import-inner-absent",
            "fx/unit:fx/site:resolve-optional-import-tuple-absent-thing",
        ])
    );
    assert_eq!(&unreached | &optional, missing);
    assert!(unreached.is_disjoint(&optional));
    let message = |id: &str| {
        &diagnostics
            .iter()
            .find(|diagnostic| diagnostic.id.as_ref().is_some_and(|at| at.as_str() == id))
            .unwrap()
            .message
    };
    assert_eq!(
        message("fx/unit:fx/site:resolve-outcomes-import-nowhere"),
        "the import `nowhere` names a module that is neither under a root nor in the \
         environment; no entry point reaches it; run `uv sync`, or add the package that \
         provides it with `uv add`"
    );
    assert_eq!(
        message("fx/unit:fx/site:resolve-optional-import-fast-json"),
        "the import `fast_json` names a module that is neither under a root nor in the \
         environment; the handler that guards it runs instead; add the package with `uv add` \
         if the code needs it"
    );
}

/// The fix of a missing module names the groups `uv sync` leaves out of
/// its own unit, never another unit's.
#[test]
fn the_fix_of_a_missing_module_names_only_its_units_groups_left_out() {
    let group = |unit: &str, group: &str| LeftOut {
        unit: Id::parse(unit).unwrap(),
        pyproject: "pyproject.toml".to_owned(),
        groups: BTreeMap::from([(group.to_owned(), BTreeSet::from(["pytest".to_owned()]))]),
    };
    let mut project = fixtures();
    project.left_out = vec![group("fx/unit:fx", "lint"), group("fx/unit:other", "docs")];
    let (_, diagnostics) = build(&project).unwrap();
    let nowhere = diagnostics
        .iter()
        .find(|diagnostic| {
            diagnostic
                .id
                .as_ref()
                .is_some_and(|id| id.as_str() == "fx/unit:fx/site:resolve-outcomes-import-nowhere")
        })
        .unwrap();
    assert_eq!(
        nowhere.message,
        "the import `nowhere` names a module that is neither under a root nor in the \
         environment; no entry point reaches it; run `uv sync`, or add the package that \
         provides it with `uv add`; if it is in a group that `uv sync` leaves out, of `lint`, \
         add that group to `[tool.uv] default-groups` in `pyproject.toml`, which is `[\"dev\"]` \
         when it is not set, then run `uv sync`"
    );
}

#[test]
fn the_order_of_files_changes_nothing() {
    let project = fixtures();
    let mut reversed = project.clone();
    reversed.files.reverse();
    assert_eq!(build(&reversed).unwrap(), build(&project).unwrap());
}

/// Runs the fixture test in a child process whose environment points ty
/// elsewhere: a decoy `greet` on `PYTHONPATH`, another environment, a
/// user configuration, a reversed constraint order and one thread.
#[test]
fn ambient_variables_change_no_outcome() {
    if std::env::var_os("MENTAL_DECOY_CHILD").is_some() {
        return;
    }
    let decoy = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/data/decoy");
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "every_fixture_lists_the_sites_and_outcomes_its_lines_expect",
            "--exact",
        ])
        .env("MENTAL_DECOY_CHILD", "1")
        .env("PYTHONPATH", &decoy)
        .env("VIRTUAL_ENV", &decoy)
        .env("CONDA_PREFIX", &decoy)
        .env("XDG_CONFIG_HOME", &decoy)
        .env("TY_CONSTRAINT_SET_ORDER", "reverse")
        .env("RAYON_NUM_THREADS", "1")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    assert!(
        stdout.contains("1 passed"),
        "the fixture test ran: {stdout}"
    );
}

#[test]
fn a_python_version_ty_does_not_check_is_an_error() {
    let mut project = fixtures();
    project.unit.python = Some(Python {
        version: "2.7".to_owned(),
        from: PythonFrom::PythonVersionFile,
    });
    let error = build(&project).unwrap_err();
    assert!(
        matches!(error, ResolveError::PythonVersion { .. }),
        "{error:?}"
    );
    assert!(
        error
            .to_string()
            .starts_with("the type checker does not check Python 2.7: "),
        "{error}"
    );
}

#[test]
fn a_unit_with_no_environment_or_python_version_is_an_error() {
    let mut project = fixtures();
    project.unit.environment = None;
    assert_eq!(
        build(&project).unwrap_err().to_string(),
        "the build unit records no environment, which the type checker needs; close the gaps \
         of the build model first"
    );
    project.unit.python = None;
    assert_eq!(
        build(&project).unwrap_err(),
        ResolveError::Unprepared {
            missing: "Python version"
        }
    );
}

/// ty makes the environment's path canonical; a project reached through a
/// symbolic link, as `/tmp` is on macOS, resolves alike.
#[cfg(unix)]
#[test]
fn a_project_reached_through_a_symbolic_link_resolves_alike() {
    let project = fixtures();
    let link = std::env::temp_dir().join(format!("mental-fixtures-{}", std::process::id()));
    let _ = fs::remove_file(&link);
    std::os::unix::fs::symlink(&project.dir, &link).unwrap();
    let mut linked = project.clone();
    linked.dir.clone_from(&link);
    let through_link = build(&linked);
    fs::remove_file(&link).unwrap();
    assert_eq!(through_link.unwrap(), build(&project).unwrap());
}

#[test]
fn a_project_directory_ty_cannot_match_is_an_error() {
    let mut project = fixtures();
    project.dir = project.dir.join("../fixtures");
    let error = build(&project).unwrap_err();
    assert!(matches!(error, ResolveError::ProjectDir(_)), "{error:?}");
    assert!(
        error
            .to_string()
            .ends_with("is relative or has a `..` segment; pass it absolute and with no `..`, as the type checker matches it against the roots"),
        "{error}"
    );
    project.dir = PathBuf::from("tests/fixtures");
    assert!(matches!(
        build(&project).unwrap_err(),
        ResolveError::ProjectDir(_)
    ));
}

#[test]
fn an_environment_that_is_not_there_is_an_error() {
    let mut project = fixtures();
    project.unit.environment = Some("no-such-environment".to_owned());
    let error = build(&project).unwrap_err();
    assert!(matches!(error, ResolveError::Project(_)), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with("the type checker could not open the project: "),
        "{error}"
    );
}

#[test]
fn a_file_no_longer_on_disk_is_checked_as_it_was_read() {
    let mut project = fixtures();
    project
        .files
        .push(("gone/missing.py".to_owned(), "import os\n".to_owned()));
    let (sites, _) = build(&project).unwrap();
    let gone = sites
        .anchors
        .iter()
        .position(|anchor| anchor.path == "gone/missing.py")
        .expect("the file that is gone has its site");
    assert_eq!(
        sites.sites[gone].outcome,
        Outcome::External(External {
            package: Package::Stdlib,
            module: "os".to_owned(),
            name: String::new(),
        })
    );
}

const LIB: &str = "class Greeter:\n    def hi(self): ...\n\ndef greet(name): ...\n";
const USES_LIB: &str =
    "from lib_x import Greeter, greet\n\nclass Loud(Greeter): ...\n\ngreet('x')\nGreeter().hi()\n";
const RECORD_X: (&str, &str) = ("lib_x-0.1.0.dist-info/RECORD", "lib_x.pth,,\n");

/// The unit `app`, whose root is the folder `dir` of a repository in `temp`
/// that holds `files`. The unit pins `pins`, and its environment, the
/// repository's `.venv`, holds `installed` in its `site-packages`, where
/// `{repo}` stands for the repository's path. The files of `packages/lib`, a
/// workspace member, are no files of the unit.
fn app(
    temp: &tempfile::TempDir,
    dir: &str,
    files: &[(&str, &str)],
    pins: &[&str],
    installed: &[(&str, &str)],
) -> Project {
    let repo = temp
        .path()
        .canonicalize()
        .expect("the directory is writable")
        .join("repo");
    let put = |path: PathBuf, text: &str| {
        fs::create_dir_all(path.parent().expect("every file is in the repository"))
            .expect("the directory is writable");
        fs::write(
            path,
            text.replace("{repo}", repo.to_str().expect("the path is UTF-8")),
        )
        .expect("the directory is writable");
    };
    for (path, text) in files {
        put(repo.join(path), text);
    }
    let environment = repo.join(".venv");
    put(environment.join("pyvenv.cfg"), "home = /usr/bin\n");
    for (path, text) in installed {
        put(environment.join(SITE_PACKAGES).join(path), text);
    }
    let unit = unit("app", ".", environment.to_str().expect("the path is UTF-8"));
    Project {
        dir: repo.join(dir),
        pins: pins
            .iter()
            .map(|name| Pin {
                id: Id::parse(&format!("{}/pin:{name}", unit.id)).expect("the name is a slug"),
                package: (*name).to_owned(),
                version: "0.1.0".to_owned(),
                origin: Origin::Path((*name).to_owned()),
                source: Source::Extractor,
            })
            .collect(),
        unit,
        left_out: Vec::new(),
        records: records(&environment),
        files: files
            .iter()
            .map(|(path, text)| (Path::new(path), text))
            .filter(|(path, _)| {
                !path.starts_with("packages/lib")
                    && path.extension().is_some_and(|extension| extension == "py")
            })
            .filter_map(|(path, text)| {
                let path = path.strip_prefix(dir).ok()?;
                Some((
                    path.to_str().expect("the path is UTF-8").to_owned(),
                    (*text).to_owned(),
                ))
            })
            .collect(),
    }
}

/// The outcome of each site of `app.py` in the project [`app`] makes, the
/// same when the project is reached through a symbolic link.
#[track_caller]
fn outcomes_of_app(
    dir: &str,
    files: &[(&str, &str)],
    pins: &[&str],
    installed: &[(&str, &str)],
) -> Vec<String> {
    let temp = tempfile::tempdir().expect("the directory is writable");
    let mut project = app(&temp, dir, files, pins, installed);
    let outcomes = |project: &Project| -> Vec<String> {
        let (sites, _) = build(project).expect("the project resolves");
        sites
            .sites
            .iter()
            .zip(&sites.anchors)
            .filter(|(_, anchor)| anchor.path == "app.py")
            .map(|(site, _)| written(&site.outcome))
            .collect()
    };
    let direct = outcomes(&project);
    #[cfg(unix)]
    {
        let link = temp.path().join("link");
        std::os::unix::fs::symlink(temp.path().join("repo"), &link)
            .expect("the directory is writable");
        project.dir = link.join(dir);
        assert_eq!(outcomes(&project), direct, "through a symbolic link");
    }
    direct
}

/// What `USES_LIB` names when `lib_x` is the pin `lib-x`.
const PINNED: [&str; 6] = [
    "external:lib-x:lib_x:Greeter",
    "external:lib-x:lib_x:greet",
    "external:lib-x:lib_x:Greeter",
    "external:lib-x:lib_x:greet",
    "external:lib-x:lib_x:Greeter",
    "external:lib-x:lib_x:Greeter.hi",
];

#[test]
fn a_dependency_installed_as_a_copy_or_editable_resolves_alike() {
    let app = ("app/app.py", USES_LIB);
    let copy = [
        ("lib_x-0.1.0.dist-info/RECORD", "lib_x/__init__.py,,\n"),
        ("lib_x/__init__.py", LIB),
    ];
    assert_eq!(outcomes_of_app("app", &[app], &["lib-x"], &copy), PINNED);
    let sibling = [app, ("lib/src/lib_x/__init__.py", LIB)];
    for pth in [
        "{repo}/lib/src",
        "# a comment\n\nimport sys\nimport\tos\n{repo}/gone\n../../../../lib/src \n",
    ] {
        let editable = [RECORD_X, ("lib_x.pth", pth)];
        assert_eq!(
            outcomes_of_app("app", &sibling, &["lib-x"], &editable),
            PINNED,
            "{pth}"
        );
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 12, ..ProptestConfig::default() })]

    #[test]
    fn a_pth_line_keeps_its_folder_whatever_lines_are_around_it(
        before in vec(".*", 0..4),
        after in vec(".*", 0..4),
    ) {
        let files = [("app/app.py", USES_LIB), ("lib/lib_x/__init__.py", LIB)];
        let pth = [before.join("\n"), "{repo}/lib".to_owned(), after.join("\n")].join("\n");
        let installed = [RECORD_X, ("lib_x.pth", pth.as_str())];
        prop_assert_eq!(outcomes_of_app("app", &files, &["lib-x"], &installed), PINNED);
    }
}

/// A root project whose root is its own folder holds its members' files, so
/// a member is under a root of the unit and is still a package of its own.
#[test]
fn a_workspace_member_under_the_root_projects_folder_is_its_pin() {
    let files = [
        ("app.py", USES_LIB),
        ("packages/lib/src/lib_x/__init__.py", LIB),
    ];
    let installed = [
        ("app-0.1.0.dist-info/RECORD", "app.pth,,\n"),
        ("app.pth", "{repo}"),
        RECORD_X,
        ("lib_x.pth", "{repo}/packages/lib/src"),
    ];
    assert_eq!(outcomes_of_app("", &files, &["lib-x"], &installed), PINNED);
    assert_eq!(
        outcomes_of_app("", &files, &[], &installed),
        ["unresolved:not_found"; 6]
    );
}

/// The root project's folder holds every member, and only its own files
/// are its own; `app` and its stub are the unit's.
#[test]
fn a_file_belongs_to_the_innermost_editable_folder_that_holds_it() {
    let files = [
        (
            "packages/app/app.py",
            "import base\nimport base.deep\nimport lib_x\nimport own\n",
        ),
        ("packages/app/own.pyi", ""),
        ("base/__init__.py", ""),
        ("base/deep.pyi", ""),
        ("packages/lib/lib_x.py", LIB),
    ];
    let installed = [
        ("app-0.1.0.dist-info/RECORD", "app.pth,,\n"),
        ("app.pth", "{repo}/packages/app"),
        ("base-0.1.0.dist-info/RECORD", "base.pth,,\n"),
        ("base.pth", "{repo}"),
        RECORD_X,
        ("lib_x.pth", "{repo}/packages/lib"),
    ];
    assert_eq!(
        outcomes_of_app("packages/app", &files, &["base"], &installed),
        [
            "external:base:base:",
            "external:base:base.deep:",
            "unresolved:not_found",
            "resolved:own:",
        ]
    );
}

/// `mentalc` reads a folder that is no workspace member as the unit's own
/// source, so what it defines is in the model, by its path when the folder
/// makes no module name.
#[test]
fn an_editable_package_whose_files_the_unit_holds_is_its_own() {
    for (folder, stub, module) in [
        ("vendor", None, "vendor.lib_x"),
        ("vendor", Some(LIB), "vendor.lib_x"),
        ("third-party", None, "third-party/lib_x/__init__.py"),
        ("third-party", Some(LIB), "third-party/lib_x/__init__.py"),
    ] {
        let source = format!("{folder}/lib_x/__init__.py");
        let stub_path = format!("{source}i");
        let mut files = vec![
            ("app.py", "from lib_x import greet\n"),
            (source.as_str(), LIB),
        ];
        files.extend(stub.map(|text| (stub_path.as_str(), text)));
        let pth = format!("{{repo}}/{folder}");
        let installed = [RECORD_X, ("lib_x.pth", pth.as_str())];
        assert_eq!(
            outcomes_of_app("", &files, &["lib-x"], &installed),
            [format!("resolved:{module}:greet")],
            "{files:?}"
        );
    }
}

/// `RECORD` may name a `.pth` file that is gone, and ty follows one that no
/// `RECORD` names.
#[test]
fn an_editable_folder_no_installed_distribution_names_is_not_found() {
    let files = [
        ("app/app.py", "import lib_x\n"),
        ("lib/lib_x/__init__.py", LIB),
    ];
    let installed = [RECORD_X, ("other.pth", "{repo}/lib")];
    assert_eq!(
        outcomes_of_app("app", &files, &["lib-x"], &installed),
        ["unresolved:not_found"]
    );
}

/// ty reads the stubs of `lib_x-stubs`, a folder that is no module.
#[test]
fn an_editable_file_that_is_no_module_is_not_found() {
    let files = [
        ("app/app.py", "from lib_x import greet\n"),
        ("lib/lib_x-stubs/__init__.pyi", LIB),
    ];
    let installed = [RECORD_X, ("lib_x.pth", "{repo}/lib")];
    assert_eq!(
        outcomes_of_app("app", &files, &["lib-x"], &installed),
        ["unresolved:not_found"]
    );
}

/// The number of sites of each syntax kind in a file, counted apart from
/// the extractor: every call that is not a decorator, decorator, imported
/// name, class base, attribute assigned to and type an `except` names.
#[derive(Default)]
struct Count(BTreeMap<&'static str, usize>);

impl Count {
    fn add(&mut self, kind: &'static str, n: usize) {
        *self.0.entry(kind).or_default() += n;
    }
}

impl<'a> Visitor<'a> for Count {
    fn visit_stmt(&mut self, stmt: &'a Stmt) {
        match stmt {
            Stmt::Import(import) => self.add("import", import.names.len()),
            Stmt::ImportFrom(import) => self.add("import", import.names.len()),
            Stmt::ClassDef(class) => self.add("base-class", class.bases().len()),
            _ => {}
        }
        visitor::walk_stmt(self, stmt);
    }

    fn visit_decorator(&mut self, decorator: &'a Decorator) {
        self.add("decorator", 1);
        if matches!(decorator.expression, Expr::Call(_)) {
            self.add("decorator-call", 1);
        }
        visitor::walk_decorator(self, decorator);
    }

    fn visit_expr(&mut self, expr: &'a Expr) {
        match expr {
            Expr::Call(_) => self.add("call", 1),
            Expr::Attribute(attribute) if attribute.ctx.is_store() => {
                self.add("write-receiver", 1);
            }
            _ => {}
        }
        visitor::walk_expr(self, expr);
    }

    fn visit_except_handler(&mut self, handler: &'a ExceptHandler) {
        let ExceptHandler::ExceptHandler(clause) = handler;
        let types = match clause.type_.as_deref() {
            None => 0,
            Some(Expr::Tuple(tuple)) => tuple.elts.len(),
            Some(_) => 1,
        };
        self.add("handler-type", types);
        visitor::walk_except_handler(self, handler);
    }
}

fn counted(text: &str) -> BTreeMap<&'static str, usize> {
    let mut count = Count::default();
    count.visit_body(
        &parse_unchecked_source(text, PySourceType::Python)
            .syntax()
            .body,
    );
    let calls = count.0.remove("call").unwrap_or(0);
    let decorator_calls = count.0.remove("decorator-call").unwrap_or(0);
    count.add("callee", calls - decorator_calls);
    count.0.retain(|_, n| *n > 0);
    count.0
}

fn listed(sites: &[&Site]) -> BTreeMap<&'static str, usize> {
    let mut count = Count::default();
    for site in sites.iter().filter(|site| site.kind != SiteKind::Escape) {
        count.add(site.kind.as_str(), 1);
    }
    count.0
}

fn check_every_site_listed_once(project: &Project) {
    let (sites, _) = build(project).expect("the project resolves");
    for (path, text) in &project.files {
        let of_file: Vec<&Site> = sites
            .sites
            .iter()
            .zip(&sites.anchors)
            .filter(|(_, anchor)| anchor.path == *path)
            .map(|(site, _)| site)
            .collect();
        assert_eq!(listed(&of_file), counted(text), "{path}");
    }
}

#[test]
fn every_site_of_every_fixture_is_listed_once() {
    check_every_site_listed_once(&fixtures());
}

/// report-jobs with its own environment, which `uv sync` makes; the
/// tests that need it run when `RUN_SLOW_TESTS` is set; CI cannot make it
/// yet (CONTRIBUTING.md, Exceptions).
fn report_jobs() -> Option<Project> {
    std::env::var_os("RUN_SLOW_TESTS")?;
    Some(report_jobs_in(".venv"))
}

/// report-jobs checked against `environment`, relative to its directory.
fn report_jobs_in(environment: &str) -> Project {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples/report-jobs")
        .canonicalize()
        .expect("report-jobs is in examples/");
    let files = ["api", "cli", "db", "models", "tasks"]
        .into_iter()
        .map(|module| {
            let path = format!("src/app/{module}.py");
            let text = fs::read_to_string(dir.join(&path)).expect("report-jobs' files read");
            (path, text)
        })
        .collect();
    let pins = jsonl::read(
        &fs::read_to_string(dir.join("model/pin.jsonl")).expect("the pin reference reads"),
    )
    .expect("the pin reference is canonical");
    Project {
        records: records(&dir.join(environment)),
        dir,
        unit: unit("reports", "src", environment),
        pins,
        left_out: Vec::new(),
        files,
    }
}

/// report-jobs checked against the fixtures' environment, where none of its
/// dependencies is installed: every site of the syntax tree, with its ID,
/// kind and anchor, is that of its reference whatever its outcome. Escapes
/// are left out, since telling one apart needs its dependencies.
fn report_jobs_without_its_dependencies() -> Project {
    report_jobs_in("../../extract/tests/fixtures/.venv")
}

#[test]
fn report_jobs_lists_its_reference_sites_without_its_dependencies() {
    let project = report_jobs_without_its_dependencies();
    let (sites, _) = build(&project).unwrap();
    let reference = project.dir.join("model");
    let read = |name: &str| fs::read_to_string(reference.join(name)).unwrap();
    let syntax = |site: &Site| site.kind != SiteKind::Escape;
    let listed: BTreeSet<(String, SiteKind)> = sites
        .sites
        .iter()
        .filter(|site| syntax(site))
        .map(|site| (site.id.to_string(), site.kind))
        .collect();
    let expected: BTreeSet<(String, SiteKind)> = jsonl::read::<Site>(&read("site.jsonl"))
        .unwrap()
        .into_iter()
        .filter(syntax)
        .map(|site| (site.id.to_string(), site.kind))
        .collect();
    assert_eq!(listed, expected);
    let escape = |id: &Id| id.as_str().contains("-escape-");
    let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&read("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(|anchor| anchor.id.as_str().contains("/site:") && !escape(&anchor.id))
        .collect();
    let built: Vec<Anchor> = sites
        .anchors
        .into_iter()
        .filter(|anchor| !escape(&anchor.id))
        .collect();
    assert_eq!(jsonl::write(&built), jsonl::write(&anchors));
}

/// Obligations come from the syntax tree, so each, with its text and
/// anchor, is that of the reference without report-jobs' dependencies;
/// what a condition compares needs the stored classes their pack gives.
#[test]
fn test_r4_report_jobs_lists_its_reference_obligations_without_its_dependencies() {
    let project = report_jobs_without_its_dependencies();
    let facts = opened(&project, |analysis| analysis.facts(&[])).unwrap();
    let read = |name: &str| fs::read_to_string(project.dir.join("model").join(name)).unwrap();
    let uncompared = |obligations: Vec<Obligation>| {
        let obligations: Vec<Obligation> = obligations
            .into_iter()
            .map(|obligation| Obligation {
                compares: None,
                ..obligation
            })
            .collect();
        jsonl::write(&obligations)
    };
    assert_eq!(
        uncompared(facts.obligations),
        uncompared(jsonl::read::<Obligation>(&read("obligation.jsonl")).unwrap())
    );
    let obligation = |anchor: &Anchor| anchor.id.kind() == Some(Kind::Obligation);
    let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&read("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(obligation)
        .collect();
    let built: Vec<Anchor> = facts.anchors.into_iter().filter(obligation).collect();
    assert_eq!(jsonl::write(&built), jsonl::write(&anchors));
}

#[test]
fn every_site_of_report_jobs_is_listed_once() {
    check_every_site_listed_once(&report_jobs_without_its_dependencies());
}

#[test]
fn report_jobs_resolves_to_its_reference_twice_alike() {
    let Some(project) = report_jobs() else {
        return;
    };
    let reference = project.dir.join("model");
    let read = |name: &str| fs::read_to_string(reference.join(name)).unwrap();
    let (sites, diagnostics) = build(&project).unwrap();
    assert_eq!(diagnostics, []);
    assert_eq!(jsonl::write(&sites.sites), read("site.jsonl"));
    let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&read("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(|anchor| anchor.id.as_str().contains("/site:"))
        .collect();
    assert_eq!(jsonl::write(&sites.anchors), jsonl::write(&anchors));
    assert_eq!(build(&project).unwrap(), (sites, diagnostics));
}

/// Runs `test` on report-jobs opened with every declaration of `packs/`,
/// and the pack generated from each declaration its sites reach.
fn with_report_jobs_packs(
    project: &Project,
    leave_out: Option<&str>,
    check: impl FnOnce(&Analysis, &[Reached], &[Generated]),
) {
    let packs = Path::new(env!("CARGO_MANIFEST_DIR")).join("../packs/python");
    let declared: Vec<_> = fs::read_dir(&packs)
        .expect("packs/python reads")
        .map(|entry| entry.expect("an entry of packs/python reads").path())
        .map(|path| {
            let text = fs::read_to_string(&path).expect("a declaration reads");
            read_declaration(path.to_str().expect("a path is UTF-8"), &text)
                .expect("every declaration reads")
        })
        .filter(|declared: &Declared| Some(declared.package.as_str()) != leave_out)
        .collect();
    let declarations: Vec<Declaration> = declared
        .iter()
        .map(|declared| Declaration {
            declared,
            generator: "g",
        })
        .collect();
    let records: Vec<DistRecord> = project
        .records
        .iter()
        .map(|(dist_info, text)| DistRecord { dist_info, text })
        .collect();
    let environment = Environment {
        project_dir: project.dir.to_str().expect("the project path is UTF-8"),
        records: &records,
    };
    let files: Vec<PythonFile> = project
        .files
        .iter()
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let analysis = analyse(
        &project.unit,
        &project.pins,
        &environment,
        &files,
        &declarations,
    )
    .expect("ty opens report-jobs");
    let reached = reached_packs(
        &project.unit,
        &project.pins,
        &analysis.sites().sites,
        &declarations,
    )
    .expect("report-jobs has its Python version");
    let generated: Vec<Generated> = analysis
        .generate_packs(&reached)
        .into_iter()
        .map(|generated| generated.expect("every declaration checks"))
        .collect();
    check(&analysis, &reached, &generated);
}

/// Every declaration checks against report-jobs' environment.
#[test]
fn every_declaration_checks_against_report_jobs_into_its_pack() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |_, _, generated| {
        let packs: Vec<String> = generated
            .iter()
            .map(|generated| {
                let version = generated
                    .pack
                    .version
                    .as_deref()
                    .expect("a package's pack has its version");
                format!("{} {version}", generated.pack.package)
            })
            .collect();
        assert_eq!(
            packs,
            [
                "boto3 1.44.6",
                "botocore 1.44.6",
                "celery 5.7.0",
                "click 8.5.1",
                "fastapi 0.165.0",
                "kombu 5.7.0",
                "pydantic 2.14.3",
                "requests 2.34.2",
                "sqlalchemy 2.0.58",
                "stdlib 3.12",
            ]
        );
    });
}

/// Goal 1 of milestone 2 for the facts of step 6, and goal 2 for the
/// sites they close: the entry points, settings, configuration reads,
/// calls, effects with their inserts, tracked fields and stored classes of
/// report-jobs equal the reference, each with its anchor; no setting gives
/// the isolation level, so none names an unknown one.
#[test]
fn test_r4_report_jobs_facts_equal_the_reference() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |analysis, reached, generated| {
        check_report_jobs_facts(&project, analysis, generated);
        let records = pack_records(generated);
        let facts = analysis.facts(&used(&records, generated));
        let gated = analysis.gate(&facts, &project.pins, reached, &[]);
        assert_eq!(gated.causes, [], "goal 1: the gate finds no counting gap");
        let codes: Vec<(Code, &str)> = gated
            .problems
            .iter()
            .map(|diagnostic| {
                let id = diagnostic.id.as_ref().map_or("", Id::as_str);
                (diagnostic.code, id)
            })
            .collect();
        assert_eq!(
            codes,
            [(
                Code::ConfigOptional,
                "reports/unit:reports/config:webhook-url"
            )],
            "`WEBHOOK_URL` is read at module level of `app.tasks`, which entry points reach"
        );
    });
}

/// Steps 5, 6 and 8 of milestone 3: from the facts and sites report-jobs'
/// code gives, stage 3's entities, stores, ports, state variables,
/// predicates, behaviors and moves, with their anchors, equal the
/// reference. Every obligation of a handler is a node of its behavior, so
/// on a branch of it.
#[test]
fn test_r4_every_obligation_of_report_jobs_is_on_a_branch() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |analysis, _, generated| {
        let facts = stage_3_facts(analysis, generated);
        let derived = mechanical(&facts, &analysis.sites().sites);
        let reference = |name: &str| {
            fs::read_to_string(project.dir.join("model").join(name)).expect("the reference has it")
        };
        let entities: Vec<Entity> = jsonl::read(&reference("entity.jsonl")).unwrap();
        let stage_3_entities: Vec<Entity> = (entities.into_iter())
            .filter(|r| matches!(r.kind, EntityKind::Service { .. } | EntityKind::System))
            .collect();
        assert_stage_3(&derived.entities, &jsonl::write(&stage_3_entities), |r| {
            r.name = None;
        });
        assert_eq!(jsonl::write(&derived.stores), reference("store.jsonl"));
        assert_stage_3(&derived.ports, &reference("port.jsonl"), |r| r.name = None);
        assert_stage_3(&derived.state_vars, &reference("state_var.jsonl"), |r| {
            r.name = None;
        });
        assert_stage_3(&derived.predicates, &reference("predicate.jsonl"), |r| {
            r.name = None;
        });
        assert_stage_3(&derived.behaviors, &reference("behavior.jsonl"), |r| {
            r.summary = None;
        });
        assert_stage_3(&derived.moves, &reference("move.jsonl"), |r| r.name = None);
        let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&reference("anchors.jsonl"))
            .expect("the reference's anchors are canonical")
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
        assert_eq!(jsonl::write(&derived.anchors), jsonl::write(&anchors));

        let generate_report = derived
            .behaviors
            .iter()
            .find(|behavior| behavior.id.as_str() == "reports/worker/beh:generate-report")
            .expect("generate_report has a behavior");
        let decided: BTreeSet<&Id> = generate_report
            .nodes
            .iter()
            .flat_map(|node| &node.decides)
            .collect();
        assert_eq!(
            (
                generate_report.nodes.len(),
                generate_report.edges.len(),
                decided.len()
            ),
            (25, 35, 10)
        );
        let on_a_node: BTreeSet<&Id> = derived
            .behaviors
            .iter()
            .flat_map(|behavior| &behavior.nodes)
            .filter_map(|node| match &node.stands_for {
                StandsFor::Obligation(id) => Some(id),
                StandsFor::Effect(_) | StandsFor::Site(_) | StandsFor::Starts(_) => None,
            })
            .collect();
        let handlers: Vec<&Definition> = facts
            .entries
            .iter()
            .filter_map(|entry| match &entry.kind {
                EntryKind::Route { handler, .. }
                | EntryKind::Task { handler, .. }
                | EntryKind::Command { handler, .. }
                | EntryKind::Schedule {
                    runs: Runs::Handler(handler),
                    ..
                } => Some(handler),
                EntryKind::Schedule {
                    runs: Runs::Entry(_),
                    ..
                } => None,
            })
            .collect();
        let handlers_own = facts
            .obligations
            .iter()
            .filter(|obligation| handlers.contains(&&obligation.within));
        for obligation in handlers_own {
            assert!(on_a_node.contains(&obligation.id), "{}", obligation.id);
        }
    });
}

/// Step 7 of milestone 3: from report-jobs' facts, the machine of
/// `Report.status` has a transition per value each write can write, from
/// what the paths to it establish, and its way in from no row: eight in
/// all, `requeue_stuck`'s `PENDING` to `PENDING` among them. It equals the
/// reference.
#[test]
fn test_r4_status_has_a_transition_per_write_and_its_way_in() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |analysis, _, generated| {
        let facts = stage_3_facts(analysis, generated);
        let derived = mechanical(&facts, &analysis.sites().sites);
        let [machine] = derived.machines.as_slice() else {
            panic!("one machine, not {:?}", derived.machines);
        };
        assert_eq!(
            machine.id.as_str(),
            "reports/db/store:report/var:status/machine:status"
        );
        let short = |value: &Written| match value {
            Written::Member(member) => member.name.trim_start_matches("ReportStatus.").to_owned(),
            Written::Literal(literal) => literal.clone(),
        };
        let transitions: Vec<String> = machine
            .transitions
            .iter()
            .map(|transition| {
                let from = match &transition.from {
                    TransitionFrom::None => "none".to_owned(),
                    TransitionFrom::Any => "any".to_owned(),
                    TransitionFrom::Value(value) => short(value),
                };
                let to = transition.to.as_ref().map_or("?".to_owned(), short);
                let by = transition.by.as_str().rsplit("effect:app-").next();
                format!("{from} -> {to} by {}", by.expect("an effect ID"))
            })
            .collect();
        assert_eq!(
            transitions,
            [
                "none -> PENDING by api-create-report-callee-s-add",
                "FAILED -> PENDING by cli-retry-write-receiver-report-status",
                "PENDING -> PENDING by tasks-requeue-stuck-write-receiver-report-status",
                "PENDING -> RUNNING by tasks-generate-report-write-receiver-report-status-0",
                "RUNNING -> DONE by tasks-generate-report-write-receiver-report-status-2",
                "RUNNING -> FAILED by tasks-generate-report-write-receiver-report-status-1",
                "RUNNING -> PENDING by tasks-generate-report-write-receiver-report-status-1",
                "RUNNING -> PENDING by tasks-requeue-stuck-write-receiver-report-status",
            ]
        );
        let reference = fs::read_to_string(project.dir.join("model/machine.jsonl"))
            .expect("the reference has its machines");
        assert_eq!(jsonl::write(&derived.machines), reference);
    });
}

/// Step 8 of milestone 3: report-jobs has six moves, one per commit. The
/// claim of `generate_report` and `requeue_stuck`'s move read the status,
/// decide in the program and write it at Postgres' default level, read
/// committed, with nothing in the store to stop a second activation:
/// non-atomic. `create_report`'s insert is guarded by the unique
/// `idempotency_key` its query filters by. They equal the reference.
#[test]
fn test_r4_the_claim_and_requeue_stuck_are_non_atomic_moves() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |analysis, _, generated| {
        let facts = stage_3_facts(analysis, generated);
        let derived = mechanical(&facts, &analysis.sites().sites);
        assert_eq!(derived.moves.len(), 6, "{:#?}", derived.moves);
        let of = |id: &str| {
            derived
                .moves
                .iter()
                .find(|found| found.id.as_str() == id)
                .unwrap_or_else(|| panic!("no move {id} in {:#?}", derived.moves))
        };
        let read_committed = Evidence::Isolation {
            level: IsolationLevel::ReadCommitted,
            from: IsolationFrom::Default(
                Id::parse("postgres/rule:setting-isolation-level").expect("a rule's ID"),
            ),
            raises: None,
        };
        for id in [
            "reports/worker/beh:generate-report/move:callee-s-commit-0",
            "reports/worker/beh:requeue-stuck/move:callee-s-commit",
        ] {
            let found = of(id);
            assert_eq!(
                (found.verdict, found.evidence.iter().collect::<Vec<_>>()),
                (Verdict::NonAtomic, vec![&read_committed]),
                "{id}"
            );
        }
        let create = of("reports/api/beh:create-report/move:callee-s-commit");
        assert_eq!(create.verdict, Verdict::Guarded);
        let unique: Vec<&BTreeSet<String>> = create
            .evidence
            .iter()
            .filter_map(|evidence| match evidence {
                Evidence::Unique { fields, .. } => Some(fields),
                _ => None,
            })
            .collect();
        assert_eq!(unique, [&BTreeSet::from(["idempotency_key".to_owned()])]);
        let reference = fs::read_to_string(project.dir.join("model/move.jsonl"))
            .expect("the reference has its moves");
        assert_stage_3(&derived.moves, &reference, |r| r.name = None);
    });
}

/// The checks predict report-jobs' four
/// findings and no other: the duplicate claim and `requeue_stuck`'s
/// overwrite, the unique conflict `create_report` answers with an error,
/// and the `PENDING` row left when queueing fails; every reference and
/// anchor holds.
#[test]
fn test_r4_report_jobs_predicts_its_four_findings() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, None, |analysis, _, generated| {
        let facts = stage_3_facts(analysis, generated);
        let sites = analysis.sites();
        let derived = mechanical(&facts, &sites.sites);
        let files: Vec<PythonFile> = project
            .files
            .iter()
            .map(|(path, text)| PythonFile { path, text })
            .collect();
        let found = check(&derived, &facts, sites, &files);
        let listed: Vec<(Code, &str)> = found
            .iter()
            .map(|diagnostic| {
                (
                    diagnostic.code,
                    diagnostic.id.as_ref().map_or("", Id::as_str),
                )
            })
            .collect();
        assert_eq!(
            listed,
            [
                (
                    Code::OutcomeUnhandled,
                    "reports/api/beh:create-report/move:callee-s-commit"
                ),
                (
                    Code::StateStranded,
                    "reports/db/store:report/var:status/machine:status"
                ),
                (
                    Code::MoveRace,
                    "reports/worker/beh:generate-report/move:callee-s-commit-0"
                ),
                (
                    Code::MoveRace,
                    "reports/worker/beh:requeue-stuck/move:callee-s-commit"
                ),
            ],
            "{found:#?}"
        );
        assert!(found[0].message.contains("sqlalchemy.exc.IntegrityError"));
        assert!(found[1].message.contains("can stay PENDING for good"));
        for diagnostic in &found {
            assert!(diagnostic.message.starts_with("prediction: "));
        }
    });
}

/// Goal 3: with Celery's declaration left out, the gate fails with a
/// `pack-missing` that names Celery, the entry points it can affect and
/// the fix.
#[test]
fn without_celerys_declaration_the_gate_fails_with_pack_missing() {
    let Some(project) = report_jobs() else {
        return;
    };
    with_report_jobs_packs(&project, Some("celery"), |analysis, reached, generated| {
        let records = pack_records(generated);
        let facts = analysis.facts(&used(&records, generated));
        let gaps = analysis.gate(&facts, &project.pins, reached, &[]).causes;
        let missing: Vec<&Diagnostic> = gaps
            .iter()
            .map(|gap| &gap.diagnostic)
            .filter(|gap| gap.code == Code::PackMissing)
            .collect();
        assert_eq!(missing.len(), 1, "{gaps:#?}");
        assert_eq!(
            missing[0].id.as_ref().map(Id::as_str),
            Some("reports/unit:reports/pin:celery")
        );
        assert_eq!(
            missing[0].message,
            "`celery` has no declaration in mentalc, so the 4 sites an entry point can reach in \
             it are unknown (callee 1, decorator 2, import 1); it can affect the entry points \
             `reports/unit:reports/entry:command-app-cli-retry`, \
             `reports/unit:reports/entry:route-app-api-create-report`, \
             `reports/unit:reports/entry:route-app-api-get-report`; add a declaration for \
             `celery` to mentalc, or declare it inert"
        );
    });
}

/// The facts report-jobs' code gives with its generated packs, and the
/// default isolation level of its database, which `mentalc` takes from
/// the Postgres pack.
fn stage_3_facts(analysis: &Analysis, generated: &[Generated]) -> Facts {
    let records = pack_records(generated);
    let mut facts = analysis.facts(&used(&records, generated));
    facts.guards.database = Some((
        Id::parse("postgres/rule:setting-isolation-level").expect("a rule's ID"),
        IsolationLevel::ReadCommitted,
    ));
    facts
}

/// The ID the model gives the record of each generated pack.
fn pack_records(generated: &[Generated]) -> Vec<Id> {
    generated
        .iter()
        .map(|pack| {
            Id::parse(&format!("reports/unit:reports/pack:{}", pack.pack.package))
                .expect("a pack's ID")
        })
        .collect()
}

/// Each generated pack, with its record's ID among `records`.
fn used<'a>(records: &'a [Id], generated: &'a [Generated]) -> Vec<UsedPack<'a>> {
    records
        .iter()
        .zip(generated)
        .map(|(record, pack)| UsedPack { record, pack })
        .collect()
}

fn check_report_jobs_facts(project: &Project, analysis: &Analysis, generated: &[Generated]) {
    let records = pack_records(generated);
    let used = used(&records, generated);
    let facts = analysis.facts(&used);
    let reference = |name: &str| {
        fs::read_to_string(project.dir.join("model").join(name)).expect("the reference has it")
    };
    assert_eq!(jsonl::write(&facts.entries), reference("entry.jsonl"));
    assert_eq!(jsonl::write(&facts.settings), reference("setting.jsonl"));
    assert_eq!(jsonl::write(&facts.configs), reference("config.jsonl"));
    assert_eq!(jsonl::write(&facts.calls), reference("call.jsonl"));
    assert_eq!(jsonl::write(&facts.effects), reference("effect.jsonl"));
    assert_eq!(jsonl::write(&facts.fields), reference("field.jsonl"));
    assert_eq!(jsonl::write(&facts.stored), reference("stored.jsonl"));
    assert_eq!(
        jsonl::write(&facts.obligations),
        reference("obligation.jsonl")
    );
    assert_eq!(jsonl::write(&facts.flows), reference("flow.jsonl"));
    let kinds = [
        "/entry:",
        "/setting:",
        "/config:",
        "/call:",
        "/effect:",
        "/field:",
        "/stored:",
        "/ob:",
        "/flow:",
    ];
    let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&reference("anchors.jsonl"))
        .expect("the reference's anchors are canonical")
        .into_iter()
        .filter(|anchor| kinds.iter().any(|kind| anchor.id.as_str().contains(kind)))
        .collect();
    assert_eq!(jsonl::write(&facts.anchors), jsonl::write(&anchors));
    let closed: BTreeSet<&str> = facts
        .entries
        .iter()
        .map(|entry| entry.site.as_str())
        .chain(facts.settings.iter().map(|setting| setting.site.as_str()))
        .filter(|site| site.contains("celery-conf"))
        .collect();
    assert_eq!(
        closed,
        BTreeSet::from([
            "reports/unit:reports/site:app-tasks-write-receiver-celery-conf-beat-schedule",
            "reports/unit:reports/site:app-tasks-write-receiver-celery-conf-task-acks-late",
        ]),
        "a pack closes the two writes to `celery.conf`, which ty cannot type"
    );
    let resting: BTreeSet<&Id> = facts
        .entries
        .iter()
        .map(|entry| &entry.site)
        .chain(facts.settings.iter().map(|setting| &setting.site))
        .chain(facts.effects.iter().map(|effect| &effect.site))
        .chain(facts.configs.iter().flat_map(|config| &config.sites))
        .collect();
    let open: Vec<&str> = analysis
        .sites()
        .sites
        .iter()
        .filter(|site| matches!(site.outcome, Outcome::Unresolved { .. }))
        .filter(|site| !resting.contains(&site.id))
        .map(|site| site.id.as_str())
        .collect();
    assert_eq!(
        open,
        Vec::<&str>::new(),
        "goal 2: a pack closes every unresolved site"
    );
}
