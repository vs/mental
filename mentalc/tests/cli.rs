//! `mentalc build` as a user runs it: the real binary on a copy of a
//! project, with its exit code, its output and the files it writes.

use std::fs;
use std::path::Path;
use std::process::Command;

use insta_cmd::assert_cmd_snapshot;
use mental_model::{Anchor, BuildUnit, jsonl};
use tempfile::TempDir;

const EXAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../examples/report-jobs");

/// A copy of report-jobs' build files and its `src/`, with no `.venv`.
fn report_jobs() -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    for name in ["pyproject.toml", "uv.lock", ".python-version"] {
        fs::copy(Path::new(EXAMPLE).join(name), dir.path().join(name)).expect("report-jobs has it");
    }
    fs::create_dir(dir.path().join("src")).expect("the copy has no `src/` yet");
    dir
}

/// Gives the copy an environment as `uv sync` makes one, with nothing
/// installed in it.
fn sync(dir: &TempDir) {
    fs::create_dir_all(dir.path().join(".venv/lib/python3.12/site-packages"))
        .expect("the copy has no `.venv/` yet");
    fs::write(
        dir.path().join(".venv/pyvenv.cfg"),
        "home = /usr/local/bin\nuv = 0.9.2\nversion_info = 3.12.8\n",
    )
    .expect("`.venv/` is writable");
}

/// Installs a distribution `<name>-<version>` in the copy's environment,
/// as `uv sync` would: its files, and a `RECORD` that lists them.
fn install(dir: &TempDir, dist: &str, files: &[(&str, &str)]) {
    let site_packages = dir.path().join(".venv/lib/python3.12/site-packages");
    for (path, text) in files {
        let file = site_packages.join(path);
        fs::create_dir_all(file.parent().expect("an installed file is in a folder"))
            .expect("site-packages is writable");
        fs::write(file, text).expect("site-packages is writable");
    }
    let record: Vec<String> = files.iter().map(|(path, _)| format!("{path},,")).collect();
    let dist_info = site_packages.join(format!("{dist}.dist-info"));
    fs::create_dir(&dist_info).expect("the distribution is not installed yet");
    fs::write(dist_info.join("RECORD"), record.join("\n")).expect("site-packages is writable");
}

/// Every file a build with both stages writes.
const FILES: [&str; 7] = [
    "model/format.json",
    "model/build_unit.jsonl",
    "model/pin.jsonl",
    "model/site.jsonl",
    "anchors.jsonl",
    "diagnostics.jsonl",
    "resolution.json",
];

fn mentalc(dir: &TempDir, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentalc"));
    command.args(args).current_dir(dir.path());
    command
}

fn written(dir: &TempDir, path: &str) -> String {
    fs::read_to_string(dir.path().join(".mental").join(path)).expect("the build wrote it")
}

fn reference(name: &str) -> String {
    fs::read_to_string(Path::new(EXAMPLE).join("model").join(name)).expect("the reference has it")
}

/// Goal 1: without `.venv`, the reference without its `environment`, and
/// the one gap with its fix.
#[test]
fn build_without_an_environment() {
    let dir = report_jobs();
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    error[environment-missing] reports/unit:reports: the project has no environment (`.venv/pyvenv.cfg`); run `uv sync` to make it
    wrote .mental/ (build units: 1, pins: 40)

    ----- stderr -----
    ");
    let mut units: Vec<BuildUnit> = jsonl::read(&reference("build_unit.jsonl")).unwrap();
    units[0].environment = None;
    assert_eq!(
        written(&dir, "model/build_unit.jsonl"),
        jsonl::write(&units)
    );
    assert_eq!(written(&dir, "model/pin.jsonl"), reference("pin.jsonl"));
    let build_anchors: Vec<Anchor> = jsonl::read::<Anchor>(&reference("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(|anchor| {
            let kind = anchor.id.as_str().rsplit('/').next();
            kind.is_some_and(|kind| kind.starts_with("unit:") || kind.starts_with("pin:"))
        })
        .collect();
    assert_eq!(written(&dir, "anchors.jsonl"), jsonl::write(&build_anchors));
    assert_eq!(written(&dir, "model/format.json"), "{\"version\":1}\n");
    assert_eq!(
        written(&dir, "diagnostics.jsonl"),
        "{\"id\":\"reports/unit:reports\",\"code\":\"environment-missing\",\"message\":\"the project has no environment (`.venv/pyvenv.cfg`); run `uv sync` to make it\"}\n"
    );
}

#[test]
fn build_json_prints_the_diagnostics_lines() {
    let dir = report_jobs();
    assert_cmd_snapshot!(mentalc(&dir, &["build", "--json"]), @r#"
    success: false
    exit_code: 1
    ----- stdout -----
    {"id":"reports/unit:reports","code":"environment-missing","message":"the project has no environment (`.venv/pyvenv.cfg`); run `uv sync` to make it"}

    ----- stderr -----
    "#);
}

/// After `uv sync`, with no Python file: both stages run, and stage 2
/// finds no site.
#[test]
fn build_with_an_environment_runs_both_stages() {
    let dir = report_jobs();
    sync(&dir);
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: true
    exit_code: 0
    ----- stdout -----
    wrote .mental/ (build units: 1, pins: 40, sites: 0: resolved 0, external 0, unresolved 0)

    ----- stderr -----
    ");
    assert_eq!(
        written(&dir, "model/build_unit.jsonl"),
        reference("build_unit.jsonl")
    );
    assert_eq!(written(&dir, "model/site.jsonl"), "");
    assert_eq!(written(&dir, "diagnostics.jsonl"), "");
    assert_eq!(
        written(&dir, "resolution.json"),
        "{\"all\":{\"resolved\":0,\"external\":0},\"kinds\":{}}\n"
    );
}

/// Stage 2 runs only when stage 1 found no gap, and its files from an
/// earlier build go when it does not run.
#[test]
fn a_gap_in_the_build_model_stops_before_the_sites() {
    let dir = report_jobs();
    sync(&dir);
    assert!(mentalc(&dir, &["build"]).status().unwrap().success());
    fs::remove_dir_all(dir.path().join(".venv")).unwrap();
    assert_eq!(mentalc(&dir, &["build"]).status().unwrap().code(), Some(1));
    let gone = ["model/site.jsonl", "resolution.json"]
        .map(|path| dir.path().join(".mental").join(path).exists());
    assert_eq!(gone, [false, false]);
}

/// An environment ty cannot use fails the tool, not the project.
#[test]
fn an_environment_with_no_site_packages_fails_the_tool() {
    let dir = report_jobs();
    fs::create_dir(dir.path().join(".venv")).unwrap();
    fs::write(
        dir.path().join(".venv/pyvenv.cfg"),
        "home = /usr/local/bin\nversion_info = 3.12.8\n",
    )
    .unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: cannot run the type checker on `reports/unit:reports`: the type checker could not open the project: Failed to discover the site-packages directory; check that the project directory and its environment are readable
    ");
}

#[test]
fn a_directory_that_is_no_project_gets_no_model() {
    let dir = TempDir::new().unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    error[project-missing]: there is no `pyproject.toml` here, so there is no project to build; run mentalc in a project's directory, or make one with `uv init`
    wrote nothing: there is no build unit

    ----- stderr -----
    ");
    assert!(!dir.path().join(".mental").exists());
}

/// A model of an earlier build would read as the project's current one.
#[test]
fn a_build_with_no_unit_removes_the_earlier_model() {
    let dir = report_jobs();
    sync(&dir);
    assert!(mentalc(&dir, &["build"]).status().unwrap().success());
    fs::remove_file(dir.path().join("pyproject.toml")).unwrap();
    assert_eq!(mentalc(&dir, &["build"]).status().unwrap().code(), Some(1));
    let left: Vec<&str> = FILES
        .into_iter()
        .filter(|path| dir.path().join(".mental").join(path).exists())
        .collect();
    assert_eq!(left, Vec::<&str>::new());
}

#[test]
fn a_file_that_cannot_be_read_fails_the_tool() {
    let dir = report_jobs();
    fs::remove_file(dir.path().join("uv.lock")).unwrap();
    fs::create_dir(dir.path().join("uv.lock")).unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: cannot read `uv.lock`; make it a readable UTF-8 file, or remove it: Is a directory (os error 21)
    ");
}

#[test]
fn an_unknown_command_is_bad_usage() {
    let dir = TempDir::new().unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &["bild"]), @r"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: unrecognized subcommand 'bild'

      tip: a similar subcommand exists: 'build'

    Usage: mentalc <COMMAND>

    For more information, try '--help'.
    ");
}

/// Goal 4 of milestone 2: celery 5.7.0, as installed here, has no
/// `Task.retry`, which Celery's declaration names, so the build fails and
/// says which symbol and which version.
#[test]
fn a_declared_symbol_the_installed_version_lacks_fails_the_build() {
    let dir = report_jobs();
    sync(&dir);
    install(
        &dir,
        "celery-5.7.0",
        &[
            ("celery/__init__.py", ""),
            ("celery/app/__init__.py", ""),
            (
                "celery/app/base.py",
                "class Celery:\n    def task(self): ...\n    @property\n    def conf(self): ...\n",
            ),
            (
                "celery/app/task.py",
                "class Task:\n    def delay(self): ...\n    def apply_async(self): ...\n",
            ),
            ("celery/exceptions.py", "class Retry(Exception): ...\n"),
        ],
    );
    install(
        &dir,
        "kombu-5.7.0",
        &[
            ("kombu/__init__.py", ""),
            (
                "kombu/exceptions.py",
                "class OperationalError(Exception): ...\n",
            ),
        ],
    );
    fs::create_dir_all(dir.path().join("src/app")).expect("`src/` is writable");
    fs::write(
        dir.path().join("src/app/tasks.py"),
        "from celery.app.task import Task\n",
    )
    .expect("`src/app/` is writable");
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    error[declaration-symbol-missing] reports/unit:reports/pin:celery: the declaration `packs/python/celery.toml` names `celery.app.task:Task.retry`, which celery 5.7.0 does not define there: the type checker finds nothing by that name; correct the declaration for this version
    wrote .mental/ (build units: 1, pins: 40, sites: 1: resolved 0, external 1, unresolved 0)

    ----- stderr -----
    ");
}
