//! `mentalc build` and `mentalc task` as a user runs them: the real binary on a copy of a
//! project, with its exit code, its output and the files it writes.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::Command;

use insta_cmd::{SpawnExt, assert_cmd_snapshot};
use mental_model::{Anchor, BuildUnit, Code, Diagnostic, Id, PackUse, jsonl};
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

/// Every file a build with every stage writes.
const FILES: [&str; 29] = [
    "model/format.json",
    "model/build_unit.jsonl",
    "model/pin.jsonl",
    "model/site.jsonl",
    "model/pack.jsonl",
    "model/entry.jsonl",
    "model/call.jsonl",
    "model/config.jsonl",
    "model/setting.jsonl",
    "model/effect.jsonl",
    "model/field.jsonl",
    "model/stored.jsonl",
    "model/obligation.jsonl",
    "model/flow.jsonl",
    "model/entity.jsonl",
    "model/store.jsonl",
    "model/port.jsonl",
    "model/state_var.jsonl",
    "model/machine.jsonl",
    "model/predicate.jsonl",
    "model/behavior.jsonl",
    "model/move.jsonl",
    "model/wire.jsonl",
    "model/level.jsonl",
    "model/step_class.jsonl",
    "model/term.jsonl",
    "anchors.jsonl",
    "diagnostics.jsonl",
    "resolution.json",
];

/// `mentalc` with `args` in `dir`, whose `.home` is the Mental folder, so
/// that no test reads or writes the user's own store.
fn mentalc(dir: &TempDir, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentalc"));
    command
        .args(args)
        .current_dir(dir.path())
        .env("MENTAL_HOME", dir.path().join(".home"));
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
fn test_r1_build_without_an_environment() {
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
    assert_eq!(written(&dir, "model/format.json"), "{\"version\":7}\n");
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

/// After `uv sync`, with no Python file: every stage runs, stage 2 finds no
/// site, stage 3 derives no record and stage 4 has nothing to ask.
#[test]
fn build_with_an_environment_runs_every_stage() {
    let dir = report_jobs();
    sync(&dir);
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    warning[levels-no-subject]: no state variable has a lifecycle machine, so the model has no goal or outcome level: goals and outcomes need a status field with an enum, such as `status = Column(Enum(JobStatus))`, that the code tests and writes; add one, or go on with the activation and move levels
    wrote .mental/ (build units: 1, pins: 40, sites: 0: resolved 0, external 0, unresolved 0; facts: entries 0, effects 0, fields 0, calls 0, configs 0, settings 0, stored 0, obligations 0, flows 0; mechanical model: entities 0, stores 0, ports 0, state variables 0, machines 0, predicates 0, behaviors 0, moves 0, wires 0, actors 0, levels 2, step classes 0, components 0)
    stage 4: tasks 0, from the cache 0, calls 0, repairs 0, tokens 0, cost $0.00

    ----- stderr -----
    ");
    assert_eq!(
        written(&dir, "model/build_unit.jsonl"),
        reference("build_unit.jsonl")
    );
    assert_eq!(written(&dir, "model/site.jsonl"), "");
    assert_eq!(written(&dir, "model/term.jsonl"), "");
    let diagnostics: Vec<Diagnostic> = jsonl::read(&written(&dir, "diagnostics.jsonl")).unwrap();
    let codes: Vec<Code> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic.code)
        .collect();
    assert_eq!(codes, [Code::LevelsNoSubject]);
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
    let left: Vec<&str> = FILES[3..26]
        .iter()
        .copied()
        .chain(["resolution.json"])
        .filter(|path| dir.path().join(".mental").join(path).exists())
        .collect();
    assert_eq!(left, Vec::<&str>::new());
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

/// Only the vocabulary task reads `README.md`, so a build that stops
/// before stage 4 gives its own diagnostics whatever the README holds.
#[test]
fn a_readme_that_is_not_utf8_leaves_stage_1_its_diagnostics() {
    let dir = TempDir::new().unwrap();
    fs::write(dir.path().join("README.md"), b"# Reports\xff\n").unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &["build"]), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    error[project-missing]: there is no `pyproject.toml` here, so there is no project to build; run mentalc in a project's directory, or make one with `uv init`
    wrote nothing: there is no build unit

    ----- stderr -----
    ");
}

#[test]
fn a_readme_that_is_not_utf8_fails_the_tool_at_stage_4() {
    let dir = importing_os();
    fs::write(dir.path().join("README.md"), b"# Reports\xff\n").unwrap();
    assert_cmd_snapshot!(mentalc(&dir, &REPLAY), @r"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: cannot read `README.md`; make it a readable UTF-8 file, or remove it: stream did not contain valid UTF-8
    ");
    assert!(!dir.path().join(".mental/model").exists());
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
    error[entry-missing] reports/unit:reports: the unit has 1 sites and no entry point, so nothing in it is reachable and no gap is checked: no slot in the declarations of `celery` matched a site; register a route, task, schedule or command a declaration has a slot for, or add the slot the code registers with to the declaration of its library in mentalc
    wrote .mental/ (build units: 1, pins: 40, sites: 1: resolved 0, external 1, unresolved 0; facts: entries 0, effects 0, fields 0, calls 0, configs 0, settings 0, stored 0, obligations 0, flows 0)

    ----- stderr -----
    ");
}

/// Installs a click that has the one symbol click's declaration names.
fn install_click(dir: &TempDir) {
    install(
        dir,
        "click-8.5.1",
        &[
            ("click/__init__.py", ""),
            (
                "click/core.py",
                "class Group:\n    def command(self, *args, **options): ...\n",
            ),
        ],
    );
}

/// `mentalc build` with its stage 4 answered from the project's
/// `answers.jsonl`.
const REPLAY: [&str; 3] = ["build", "--llm", "replay=answers.jsonl"];

/// Writes `answers`, each a replay line, to the copy's `answers.jsonl`.
fn answers(dir: &TempDir, answers: &[&str]) {
    fs::write(dir.path().join("answers.jsonl"), answers.join("\n") + "\n")
        .expect("the copy is writable");
}

/// An empty vocabulary, which passes its checks: no term is required.
const NO_TERMS: &str = r#"{"role":"vocabulary","subject":["reports"],"answer":{"terms":[]}}"#;

/// The charters of the activation and move levels, which every model with
/// an entry point has.
const CHARTERS: [&str; 2] = [
    r#"{"role":"charter","subject":["reports/level:activation"],"answer":{"readers":"Developers","question":"How does each service handle one call?"}}"#,
    r#"{"role":"charter","subject":["reports/level:move"],"answer":{"readers":"Developers chasing a concurrency problem","question":"Which changes to shared state can run at once?"}}"#,
];

/// A copy of report-jobs with an environment and one file, which imports
/// from the standard library and registers a command, so the unit has an
/// entry point, and the answers that name its service and entry point and
/// write its levels' charters.
fn importing_os() -> TempDir {
    let dir = report_jobs();
    sync(&dir);
    install_click(&dir);
    fs::write(
        dir.path().join("src/main.py"),
        "import os\nfrom click.core import Group\n\ngrp = Group()\n\n\n@grp.command()\ndef run():\n    pass\n",
    )
    .expect("`src/` is writable");
    let lines = [
        NO_TERMS,
        r#"{"role":"name","subject":["reports/command"],"answer":{"names":[{"id":"reports/command","text":"Command"}]}}"#,
        r#"{"role":"name","subject":["reports/command/port:run"],"answer":{"names":[{"id":"reports/command/port:run","text":"Run"}]}}"#,
    ];
    answers(&dir, &[&lines[..], &CHARTERS[..]].concat());
    dir
}

/// `mentalc task next` prints the open task, the project's vocabulary, as
/// text for a person, and with `--json` as one line for an agent.
#[test]
fn task_next_prints_the_open_task() {
    let dir = importing_os();
    assert_cmd_snapshot!(mentalc(&dir, &["task", "next"]), @r#"
    success: true
    exit_code: 0
    ----- stdout -----
    task 4739ac1a372b03d9fcb3585c3b61405abe2034dba479632480c11575fa42c02a
    role: vocabulary
    subject: reports
    answer: pipe JSON that matches the answer schema into `mentalc task submit 4739ac1a372b03d9fcb3585c3b61405abe2034dba479632480c11575fa42c02a`

    # Your part in building a model

    You help `mentalc` build a model of a software system from its code. Tools have already read the code: a task gives you records, IDs and lines of code taken from it, and you answer in words. Every answer is checked against those records before it is used, and an answer that fails comes back to you with what failed.

    - Answer only from what the task gives you. You cannot open files or run anything.
    - Every ID you write must appear in the task, written in full, exactly as given. Never invent, shorten or change an ID.
    - Answer with JSON that matches the answer schema, and nothing else.
    - Write short, plain English, in the project's own words where the glossary gives them.

    # Task: the project's vocabulary

    Find the words the project's people use for what it does: the things it stores, the states they pass through, the jobs it runs and the requests it serves. The task gives you the README when there is one; the entry points, and the stores with their state variables, each a record on a JSON line; the anchors of those records, the lines of code each stands at; and the files they stand in, whole.

    Give each word as a term:

    - `term`: the word or short phrase, as the project writes it in prose, such as `report` or `idempotency key`. It must hold an ASCII letter, and no two terms may give the same slug, the lowercase words joined by `-`.
    - `sense`: one sentence saying what the word means in this project.
    - `path`: the path of a file the task gives, exactly as given, that uses the word.
    - `quote`: one or more whole lines copied exactly from that file, indentation included, that use the word. Never cut a line, and leave off the trailing newline (one is tolerated).

    When the task gives kept terms, they are already part of the vocabulary: give only terms to add to them, none with the slug of a kept term.

    Prefer the words a reader of the code meets often, and skip those every program shares, such as `function` or `error`.

    <answer-schema>
    {
      "additionalProperties": false,
      "description": "The project's vocabulary: the words its people use for what it does.",
      "properties": {
        "terms": {
          "items": {
            "additionalProperties": false,
            "description": "One term of the vocabulary, with whole lines of code that use it.",
            "properties": {
              "path": {
                "description": "The path of a given file that uses the word, exactly as given.",
                "type": "string"
              },
              "quote": {
                "description": "Whole lines copied exactly from that file that use the word.",
                "type": "string"
              },
              "sense": {
                "description": "What the word means in the project, in one sentence.",
                "type": "string"
              },
              "term": {
                "description": "The word or short phrase, as the project writes it.",
                "type": "string"
              }
            },
            "required": [
              "path",
              "quote",
              "sense",
              "term"
            ],
            "type": "object"
          },
          "type": "array"
        }
      },
      "required": [
        "terms"
      ],
      "type": "object"
    }
    </answer-schema>

    <entry-points>
    {"id":"reports/command/port:run","kind":{"provided":{"entry":"reports/unit:reports/entry:command-main-run"}}}
    </entry-points>

    <stores>

    </stores>

    <anchors>
    {"id":"reports/command/port:run","path":"src/main.py","quote":"@grp.command()"}
    </anchors>

    <file path="src/main.py">
    import os
    from click.core import Group

    grp = Group()


    @grp.command()
    def run():
        pass
    </file>


    ----- stderr -----
    "#);
    assert_cmd_snapshot!(mentalc(&dir, &["task", "next", "--json"]), @r##"
    success: true
    exit_code: 0
    ----- stdout -----
    {"task":"4739ac1a372b03d9fcb3585c3b61405abe2034dba479632480c11575fa42c02a","role":"vocabulary","subject":["reports"],"prompt":"# Your part in building a model\n\nYou help `mentalc` build a model of a software system from its code. Tools have already read the code: a task gives you records, IDs and lines of code taken from it, and you answer in words. Every answer is checked against those records before it is used, and an answer that fails comes back to you with what failed.\n\n- Answer only from what the task gives you. You cannot open files or run anything.\n- Every ID you write must appear in the task, written in full, exactly as given. Never invent, shorten or change an ID.\n- Answer with JSON that matches the answer schema, and nothing else.\n- Write short, plain English, in the project's own words where the glossary gives them.\n\n# Task: the project's vocabulary\n\nFind the words the project's people use for what it does: the things it stores, the states they pass through, the jobs it runs and the requests it serves. The task gives you the README when there is one; the entry points, and the stores with their state variables, each a record on a JSON line; the anchors of those records, the lines of code each stands at; and the files they stand in, whole.\n\nGive each word as a term:\n\n- `term`: the word or short phrase, as the project writes it in prose, such as `report` or `idempotency key`. It must hold an ASCII letter, and no two terms may give the same slug, the lowercase words joined by `-`.\n- `sense`: one sentence saying what the word means in this project.\n- `path`: the path of a file the task gives, exactly as given, that uses the word.\n- `quote`: one or more whole lines copied exactly from that file, indentation included, that use the word. Never cut a line, and leave off the trailing newline (one is tolerated).\n\nWhen the task gives kept terms, they are already part of the vocabulary: give only terms to add to them, none with the slug of a kept term.\n\nPrefer the words a reader of the code meets often, and skip those every program shares, such as `function` or `error`.\n\n<answer-schema>\n{\n  \"additionalProperties\": false,\n  \"description\": \"The project's vocabulary: the words its people use for what it does.\",\n  \"properties\": {\n    \"terms\": {\n      \"items\": {\n        \"additionalProperties\": false,\n        \"description\": \"One term of the vocabulary, with whole lines of code that use it.\",\n        \"properties\": {\n          \"path\": {\n            \"description\": \"The path of a given file that uses the word, exactly as given.\",\n            \"type\": \"string\"\n          },\n          \"quote\": {\n            \"description\": \"Whole lines copied exactly from that file that use the word.\",\n            \"type\": \"string\"\n          },\n          \"sense\": {\n            \"description\": \"What the word means in the project, in one sentence.\",\n            \"type\": \"string\"\n          },\n          \"term\": {\n            \"description\": \"The word or short phrase, as the project writes it.\",\n            \"type\": \"string\"\n          }\n        },\n        \"required\": [\n          \"path\",\n          \"quote\",\n          \"sense\",\n          \"term\"\n        ],\n        \"type\": \"object\"\n      },\n      \"type\": \"array\"\n    }\n  },\n  \"required\": [\n    \"terms\"\n  ],\n  \"type\": \"object\"\n}\n</answer-schema>\n\n<entry-points>\n{\"id\":\"reports/command/port:run\",\"kind\":{\"provided\":{\"entry\":\"reports/unit:reports/entry:command-main-run\"}}}\n</entry-points>\n\n<stores>\n\n</stores>\n\n<anchors>\n{\"id\":\"reports/command/port:run\",\"path\":\"src/main.py\",\"quote\":\"@grp.command()\"}\n</anchors>\n\n<file path=\"src/main.py\">\nimport os\nfrom click.core import Group\n\ngrp = Group()\n\n\n@grp.command()\ndef run():\n    pass\n</file>\n\n","schema":{"additionalProperties":false,"description":"The project's vocabulary: the words its people use for what it does.","properties":{"terms":{"items":{"additionalProperties":false,"description":"One term of the vocabulary, with whole lines of code that use it.","properties":{"path":{"description":"The path of a given file that uses the word, exactly as given.","type":"string"},"quote":{"description":"Whole lines copied exactly from that file that use the word.","type":"string"},"sense":{"description":"What the word means in the project, in one sentence.","type":"string"},"term":{"description":"The word or short phrase, as the project writes it.","type":"string"}},"required":["path","quote","sense","term"],"type":"object"},"type":"array"}},"required":["terms"],"type":"object"}}

    ----- stderr -----
    "##);
}

/// The hash of the task open in `dir`.
fn open_task(dir: &TempDir) -> String {
    let output = (mentalc(dir, &["task", "next", "--json"]).output()).expect("mentalc runs");
    let handed: serde_json::Value =
        serde_json::from_slice(&output.stdout).expect("`task next --json` prints JSON");
    (handed["task"].as_str())
        .expect("a task is open")
        .to_owned()
}

/// `mentalc task submit` takes the vocabulary and prints the task open
/// next, a name, in both forms.
#[test]
fn task_submit_prints_the_next_task() {
    for json in [false, true] {
        let dir = importing_os();
        let task = open_task(&dir);
        let mut args = vec!["task", "submit", &task];
        args.extend(json.then_some("--json"));
        let mut submit = mentalc(&dir, &args);
        let mut output = submit.pass_stdin(r#"{"terms":[]}"#);
        if json {
            assert_cmd_snapshot!(output, @r##"
            success: true
            exit_code: 0
            ----- stdout -----
            {"task":"ce356625c3df1e37a4b704b1ca4463b789623d10045f506fe528b0b1a237e0c6","role":"name","subject":["reports/command"],"prompt":"# Your part in building a model\n\nYou help `mentalc` build a model of a software system from its code. Tools have already read the code: a task gives you records, IDs and lines of code taken from it, and you answer in words. Every answer is checked against those records before it is used, and an answer that fails comes back to you with what failed.\n\n- Answer only from what the task gives you. You cannot open files or run anything.\n- Every ID you write must appear in the task, written in full, exactly as given. Never invent, shorten or change an ID.\n- Answer with JSON that matches the answer schema, and nothing else.\n- Write short, plain English, in the project's own words where the glossary gives them.\n\n# Task: display names\n\nGive each record the task lists a display name: a few words that tell a reader what the record is or does. Each record is a JSON line, and the anchors give the line of code it stands at when it has one.\n\n- `id`: the record's ID, exactly as listed. Name every listed record once, and no other.\n- `text`: the name. It must hold an ASCII letter. Name only what the record reads, writes or reaches: a name that mentions a store, a field, a port or a glossary term the record does not touch is turned down.\n\nWhat each kind of record is:\n\n- an entity, such as `reports/api`: a service the project runs, or a system it uses;\n- a port, `…/port:…`: a way into a service (provided), or a way out of it to a store, a queue, a setting or another service (required);\n- a state variable, `…/var:…`: a stored field whose value the project's logic reads or writes;\n- a predicate, `…/pred:…`: a condition the code decides, such as a branch, a filter, an exception raised, or a loop taking another turn;\n- a move, `…/move:…`: steps that make one change to shared state.\n\nName a predicate by what holds when it is true, such as `Report not found`, and a move by the change it makes, such as `Mark the report done`.\n\n<glossary>\n\n</glossary>\n\n<answer-schema>\n{\n  \"additionalProperties\": false,\n  \"description\": \"The display names of the records a task lists.\",\n  \"properties\": {\n    \"names\": {\n      \"items\": {\n        \"additionalProperties\": false,\n        \"description\": \"One record's display name.\",\n        \"properties\": {\n          \"id\": {\n            \"description\": \"The record's ID, exactly as listed.\",\n            \"type\": \"string\"\n          },\n          \"text\": {\n            \"description\": \"The name, in a few words.\",\n            \"type\": \"string\"\n          }\n        },\n        \"required\": [\n          \"id\",\n          \"text\"\n        ],\n        \"type\": \"object\"\n      },\n      \"type\": \"array\"\n    }\n  },\n  \"required\": [\n    \"names\"\n  ],\n  \"type\": \"object\"\n}\n</answer-schema>\n\n<records>\n{\"id\":\"reports/command\",\"kind\":{\"service\":{\"unit\":\"reports/unit:reports\"}}}\n</records>\n\n<anchors>\n\n</anchors>\n\n","schema":{"additionalProperties":false,"description":"The display names of the records a task lists.","properties":{"names":{"items":{"additionalProperties":false,"description":"One record's display name.","properties":{"id":{"description":"The record's ID, exactly as listed.","type":"string"},"text":{"description":"The name, in a few words.","type":"string"}},"required":["id","text"],"type":"object"},"type":"array"}},"required":["names"],"type":"object"}}

            ----- stderr -----
            "##);
        } else {
            assert_cmd_snapshot!(output, @r#"
            success: true
            exit_code: 0
            ----- stdout -----
            task ce356625c3df1e37a4b704b1ca4463b789623d10045f506fe528b0b1a237e0c6
            role: name
            subject: reports/command
            answer: pipe JSON that matches the answer schema into `mentalc task submit ce356625c3df1e37a4b704b1ca4463b789623d10045f506fe528b0b1a237e0c6`

            # Your part in building a model

            You help `mentalc` build a model of a software system from its code. Tools have already read the code: a task gives you records, IDs and lines of code taken from it, and you answer in words. Every answer is checked against those records before it is used, and an answer that fails comes back to you with what failed.

            - Answer only from what the task gives you. You cannot open files or run anything.
            - Every ID you write must appear in the task, written in full, exactly as given. Never invent, shorten or change an ID.
            - Answer with JSON that matches the answer schema, and nothing else.
            - Write short, plain English, in the project's own words where the glossary gives them.

            # Task: display names

            Give each record the task lists a display name: a few words that tell a reader what the record is or does. Each record is a JSON line, and the anchors give the line of code it stands at when it has one.

            - `id`: the record's ID, exactly as listed. Name every listed record once, and no other.
            - `text`: the name. It must hold an ASCII letter. Name only what the record reads, writes or reaches: a name that mentions a store, a field, a port or a glossary term the record does not touch is turned down.

            What each kind of record is:

            - an entity, such as `reports/api`: a service the project runs, or a system it uses;
            - a port, `…/port:…`: a way into a service (provided), or a way out of it to a store, a queue, a setting or another service (required);
            - a state variable, `…/var:…`: a stored field whose value the project's logic reads or writes;
            - a predicate, `…/pred:…`: a condition the code decides, such as a branch, a filter, an exception raised, or a loop taking another turn;
            - a move, `…/move:…`: steps that make one change to shared state.

            Name a predicate by what holds when it is true, such as `Report not found`, and a move by the change it makes, such as `Mark the report done`.

            <glossary>

            </glossary>

            <answer-schema>
            {
              "additionalProperties": false,
              "description": "The display names of the records a task lists.",
              "properties": {
                "names": {
                  "items": {
                    "additionalProperties": false,
                    "description": "One record's display name.",
                    "properties": {
                      "id": {
                        "description": "The record's ID, exactly as listed.",
                        "type": "string"
                      },
                      "text": {
                        "description": "The name, in a few words.",
                        "type": "string"
                      }
                    },
                    "required": [
                      "id",
                      "text"
                    ],
                    "type": "object"
                  },
                  "type": "array"
                }
              },
              "required": [
                "names"
              ],
              "type": "object"
            }
            </answer-schema>

            <records>
            {"id":"reports/command","kind":{"service":{"unit":"reports/unit:reports"}}}
            </records>

            <anchors>

            </anchors>


            ----- stderr -----
            "#);
        }
    }
}

/// A cached answer that fails its checks on the changed code is asked
/// again, and the build says why.
#[test]
fn a_cached_answer_failing_on_changed_code_is_noted_and_asked_again() {
    let dir = importing_os();
    let mut lines = fs::read_to_string(dir.path().join("answers.jsonl")).unwrap();
    lines = lines.replace(
        r#""terms":[]"#,
        r#""terms":[{"term":"group","sense":"The command group.","path":"src/main.py","quote":"grp = Group()"}]"#,
    );
    fs::write(dir.path().join("answers.jsonl"), &lines).unwrap();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    let main = fs::read_to_string(dir.path().join("src/main.py")).unwrap();
    fs::write(dir.path().join("src/main.py"), main.replace("grp", "cli")).unwrap();
    answers(&dir, &[NO_TERMS]);
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    let mut lines = stdout.lines();
    let no_subject = lines.next().unwrap();
    assert!(
        no_subject.starts_with("warning[levels-no-subject]"),
        "{stdout}"
    );
    let note = lines.next().unwrap();
    assert!(
        note.starts_with(
            "note: the cached answer to the vocabulary task about `reports` fails its checks \
             now: "
        ) && note.ends_with("; asked again"),
        "{stdout}"
    );
    assert!(
        stdout.ends_with(
            "stage 4: tasks 5, from the cache 4, calls 1, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    assert_eq!(written(&dir, "model/term.jsonl"), "");
}

/// The standard library's pack in the store at `store`, as a path from
/// `dir`: `<store>/python/stdlib/3.12/<format>-<generator>`.
fn stdlib_pack(dir: &TempDir, store: &str) -> String {
    let versions = format!("{store}/python/stdlib/3.12");
    let names: Vec<String> = fs::read_dir(dir.path().join(&versions))
        .expect("the store holds the standard library's pack")
        .map(|entry| {
            let entry = entry.expect("the store's folder reads");
            entry
                .file_name()
                .into_string()
                .expect("a pack's folder name is UTF-8")
        })
        .collect();
    let [name] = names.as_slice() else {
        panic!("one pack of the standard library is kept, not {names:?}");
    };
    format!("{versions}/{name}")
}

/// Stage 3 runs only when stage 2 found no error, and its files from an
/// earlier build go when it does not run.
#[test]
fn a_gap_in_the_facts_stops_before_stage_three() {
    let dir = importing_os();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    assert_eq!(
        written(&dir, "model/port.jsonl"),
        "{\"id\":\"reports/command/port:run\",\"kind\":{\"provided\":{\"entry\":\
         \"reports/unit:reports/entry:command-main-run\"}},\"name\":{\"text\":\"Run\",\
         \"call\":\"8eb3e132fa005368207577a0ae8dabeab5a70f1ebf703cf33b7a4b58ab4ed0f3\"}}\n"
    );
    fs::write(
        dir.path().join("src/main.py"),
        "from click.core import Group\n\ngrp = Group()\n\n\n@grp.command()\ndef run(x):\n    x.go()\n",
    )
    .expect("`src/` is writable");
    assert_eq!(mentalc(&dir, &REPLAY).status().unwrap().code(), Some(1));
    let left: Vec<&str> = FILES
        .iter()
        .copied()
        .filter(|path| dir.path().join(".mental").join(path).exists())
        .collect();
    assert_eq!(
        left,
        [&FILES[..14], &FILES[26..]].concat(),
        "stage 2's files stay"
    );
}

/// Every file of `.mental/` but the stores.
fn model(dir: &TempDir) -> Vec<String> {
    FILES.map(|path| written(dir, path)).to_vec()
}

/// Goal 5 of milestone 2: a pack generated once is read from a store from
/// then on, and the model is the same bytes whichever store it came from;
/// stage 4's answers come from the cache, so `--offline` asks nothing.
#[test]
fn a_second_build_reads_each_pack_from_a_store() {
    let dir = importing_os();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    let first = model(&dir);
    let used = &first[4];
    let stdlib = used
        .lines()
        .find(|pack| pack.starts_with("{\"id\":\"reports/unit:reports/pack:stdlib\","))
        .expect("the model records the standard library's pack");
    assert!(
        stdlib.starts_with(
            "{\"id\":\"reports/unit:reports/pack:stdlib\",\"ecosystem\":\"python\",\
             \"package\":\"stdlib\",\"version\":\"3.12\",\"format\":7,\"generator\":\""
        ) && stdlib.ends_with("\"class\":\"modelled\",\"closed\":true,\"source\":\"extractor\"}"),
        "{stdlib}"
    );
    assert!(
        !used.contains("pack:postgres"),
        "a unit with no stored class uses no database"
    );
    let in_project = stdlib_pack(&dir, ".mental/packs");
    let in_home = stdlib_pack(&dir, ".home/packs");
    let origin =
        |pack: &str| fs::read_to_string(dir.path().join(pack).join("origin.json")).unwrap();
    assert_eq!(origin(&in_project), "{\"from\":\"generated\"}\n");
    assert_eq!(origin(&in_home), "{\"from\":\"generated\"}\n");

    fs::remove_dir_all(dir.path().join(".mental/packs")).unwrap();
    assert!(
        mentalc(&dir, &["build", "--offline"])
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(model(&dir), first);
    assert_eq!(origin(&in_project), "{\"from\":\"user\"}\n");

    fs::remove_dir_all(dir.path().join(".home")).unwrap();
    assert!(
        mentalc(&dir, &["build", "--offline"])
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(model(&dir), first, "the project store alone is enough");
    assert!(!dir.path().join(".home").exists());

    fs::write(dir.path().join(&in_project).join("rule.jsonl"), "").unwrap();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    assert_ne!(
        written(&dir, "model/pack.jsonl"),
        *used,
        "the stored pack, not a generated one, is used"
    );
}

/// `--offline` asks no backend, so it opens none: a cached build needs no
/// key for `api`, nor `claude` for the default `agent-cli`.
#[test]
fn an_offline_build_opens_no_backend() {
    let dir = importing_os();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    let first = model(&dir);
    for llm in ["api", "agent-cli"] {
        let output = mentalc(&dir, &["build", "--offline", "--llm", llm])
            .env_remove("ANTHROPIC_API_KEY")
            .env("PATH", "")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "--llm {llm}: {stderr}");
        assert_eq!(model(&dir), first, "--llm {llm}");
    }
}

/// A build the cache answers whole makes no call, so the default backend
/// is never opened and needs no `claude`.
#[test]
fn a_cached_build_needs_no_claude() {
    let dir = importing_os();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    let first = model(&dir);
    let output = mentalc(&dir, &["build"]).env("PATH", "").output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stdout}{stderr}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 5, from the cache 5, calls 0, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    assert_eq!(model(&dir), first);
}

/// A project with nothing to name or summarize asks stage 4 nothing, so it
/// builds with the default backend and no `claude`.
#[test]
fn a_build_with_nothing_to_ask_needs_no_claude() {
    let dir = report_jobs();
    sync(&dir);
    let output = mentalc(&dir, &["build"]).env("PATH", "").output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stdout}{stderr}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 0, from the cache 0, calls 0, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
}

/// A module whose name has no ASCII letter still gets a component, under
/// its build unit's slug, and the project builds.
#[test]
fn a_module_with_no_ascii_letter_builds() {
    let dir = report_jobs();
    sync(&dir);
    let code = "def f(x):\n    if x:\n        return 2\n    return 1\n";
    fs::write(dir.path().join("src/模块.py"), code).unwrap();
    let output = mentalc(&dir, &["build"]).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(0), "{stdout}{stderr}");
    assert!(stdout.contains(", components 1)"), "{stdout}");
}

/// A flow in a function no entry point runs makes a component but nothing
/// to name, so stage 4 asks nothing and the build writes the default
/// split, unnamed.
#[test]
fn a_component_with_nothing_to_ask_is_written_unnamed() {
    let dir = report_jobs();
    sync(&dir);
    let code = "def f(x):\n    if x:\n        return 2\n    return 1\n";
    fs::write(dir.path().join("src/helper.py"), code).unwrap();
    let output = mentalc(&dir, &["build"]).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(0), "{stdout}{stderr}");
    assert!(
        stdout.contains(", components 1)\nstage 4: tasks 0,"),
        "{stdout}"
    );
    assert_eq!(
        written(&dir, "model/entity.jsonl"),
        "{\"id\":\"reports/component:helper\",\"kind\":{\"component\":{\"unit\":\"reports/unit:reports\",\"modules\":[\"helper\"]}}}\n"
    );
}

/// A uv workspace in `root/` whose members `a`, `b` and `c` hold a flow
/// in the modules `app.models`, `app.models` and `a.app.models`: `a`'s
/// component adds its unit's slug, as `b`'s has `app.models` too, and so
/// takes the ID of `c`'s, which the build reports rather than writing one
/// ID for two units' boxes.
#[test]
fn two_units_components_of_one_id_fail_the_build() {
    let dir = TempDir::new().expect("a temporary directory can be made");
    let package = |name: &str| {
        format!(
            "[[package]]\nname = \"{name}\"\nversion = \"0.1.0\"\nsource = {{ editable = \"packages/{name}\" }}\n"
        )
    };
    let lock = format!(
        "version = 1\n\n{}\n{}\n{}",
        package("a"),
        package("b"),
        package("c")
    );
    let code = "def f(x):\n    if x:\n        return 2\n    return 1\n";
    let files = [
        (
            "pyproject.toml",
            "[tool.uv.workspace]\nmembers = [\"packages/*\"]\n",
        ),
        ("uv.lock", lock.as_str()),
        (".python-version", "3.12\n"),
        (
            ".venv/pyvenv.cfg",
            "home = /usr/local/bin\nversion_info = 3.12.8\n",
        ),
        ("packages/a/pyproject.toml", "[project]\nname = \"a\"\n"),
        ("packages/a/app/models.py", code),
        ("packages/b/pyproject.toml", "[project]\nname = \"b\"\n"),
        ("packages/b/app/models.py", code),
        ("packages/c/pyproject.toml", "[project]\nname = \"c\"\n"),
        ("packages/c/a/app/models.py", code),
    ];
    for (name, text) in files {
        let path = dir.path().join("root").join(name);
        fs::create_dir_all(path.parent().expect("every file is in the root")).unwrap();
        fs::write(path, text).unwrap();
    }
    fs::create_dir_all(dir.path().join("root/.venv/lib/python3.12/site-packages")).unwrap();
    let output = (mentalc(&dir, &["build"]).current_dir(dir.path().join("root")))
        .output()
        .unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(1), "{stdout}{stderr}");
    let text = fs::read_to_string(dir.path().join("root/.mental/diagnostics.jsonl")).unwrap();
    let diagnostics: Vec<Diagnostic> = jsonl::read(&text).unwrap();
    let taken = Diagnostic {
        id: Some(Id::parse("root/component:a-app-models").unwrap()),
        code: Code::LevelsClassIdTaken,
        at: None,
        message: "the components of root/unit:a (app.models) and root/unit:c (a.app.models) \
                  take one ID, root/component:a-app-models; rename a module or raise an issue"
            .to_owned(),
    };
    assert!(diagnostics.contains(&taken), "{text}");
}

/// `mentalc build` with `args` on a copy whose answers a fake `claude`
/// running `script` gives, found on a `PATH` of its own besides the
/// system's tools.
#[cfg(unix)]
fn with_fake_claude(dir: &TempDir, script: &str, args: &[&str]) -> std::process::Output {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.path().join(".bin");
    fs::create_dir(&bin).expect("the copy has no `.bin/` yet");
    fs::write(bin.join("claude"), format!("#!/bin/sh\n{script}\n")).expect("`.bin/` is writable");
    let executable = fs::Permissions::from_mode(0o755);
    fs::set_permissions(bin.join("claude"), executable).expect("the fake is ours to change");
    let path = format!("{}:/usr/bin:/bin", bin.display());
    mentalc(dir, args)
        .env("PATH", path)
        .output()
        .expect("`mentalc` runs")
}

/// The result a real `claude -p --output-format json` prints when it
/// answers `answer`.
#[cfg(unix)]
fn claude_result(answer: &str) -> String {
    format!(
        r#"{{"type":"result","subtype":"success","is_error":false,"result":"","stop_reason":"end_turn","total_cost_usd":0.5,"usage":{{"input_tokens":10,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":5}},"modelUsage":{{"claude-haiku-5-5":{{}}}},"structured_output":{answer}}}"#
    )
}

/// The default backend answers through `claude`, by the schema each call
/// is held to: the vocabulary in one call, the unit's two names packed
/// into another, and each level's charter in one of its own.
#[cfg(unix)]
#[test]
fn a_build_answers_through_claude_packing_the_names() {
    let dir = importing_os();
    let names = r#"{"names":[{"id":"reports/command","text":"Command"},{"id":"reports/command/port:run","text":"Run"}]}"#;
    let charter = r#"{"readers":"Developers","question":"How does the command run?"}"#;
    let script = format!(
        "cat >/dev/null\ncase \"$*\" in\n*'\"readers\"'*) printf '%s' '{}' ;;\n*'\"names\"'*) printf '%s' '{}' ;;\n*) printf '%s' '{}' ;;\nesac",
        claude_result(charter),
        claude_result(names),
        claude_result(r#"{"terms":[]}"#)
    );
    let output = with_fake_claude(&dir, &script, &["build"]);
    let stdout = String::from_utf8(output.stdout).unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stdout}{stderr}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 5, from the cache 0, calls 4, repairs 0, tokens 60, cost $2.00\n"
        ),
        "{stdout}"
    );
    assert!(written(&dir, "model/entity.jsonl").contains(r#""name":{"text":"Command""#));
    assert!(written(&dir, "model/port.jsonl").contains(r#""name":{"text":"Run""#));
    assert!(written(&dir, "model/level.jsonl").contains(r#""charter":{"readers":"Developers""#));
}

/// A `claude` that is not signed in stops the build with exit 2 and the
/// way to sign in, writing nothing.
#[cfg(unix)]
#[test]
fn a_claude_not_signed_in_exits_2_naming_login() {
    let dir = importing_os();
    let reply = r#"{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","stop_reason":null,"total_cost_usd":0,"usage":{"input_tokens":0,"output_tokens":0},"modelUsage":{}}"#;
    let script = format!("cat >/dev/null\nprintf '%s' '{reply}'\nexit 1");
    let output = with_fake_claude(&dir, &script, &["build"]);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(2), "{stderr}");
    assert!(
        stderr.contains(
            "run `claude` and `/login`, or pass `--llm api` (Not logged in · Please run /login)"
        ),
        "{stderr}"
    );
    assert!(
        !dir.path().join(".mental/model").exists(),
        "nothing is written"
    );
}

/// With no `claude` on `PATH`, the default backend exits 2 naming how to
/// install it, or what to use instead.
#[test]
fn test_r9_no_claude_on_the_path_exits_2_naming_the_install() {
    let dir = importing_os();
    let empty = TempDir::new().unwrap();
    let output = mentalc(&dir, &["build"])
        .env("PATH", empty.path())
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(2), "{stderr}");
    assert!(
        stderr.contains("install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`"),
        "{stderr}"
    );
}

/// `--llm api` without `ANTHROPIC_API_KEY` exits 2 naming the variable.
#[test]
fn test_r9_api_without_a_key_exits_2_naming_anthropic_api_key() {
    let dir = importing_os();
    let output = mentalc(&dir, &["build", "--llm", "api"])
        .env_remove("ANTHROPIC_API_KEY")
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(2), "{stderr}");
    assert!(
        stderr.contains("the `api` backend needs ANTHROPIC_API_KEY"),
        "{stderr}"
    );
}

/// An `ANTHROPIC_API_KEY` that is not UTF-8 exits 2 naming the variable,
/// before anything is built.
#[cfg(unix)]
#[test]
fn an_api_key_that_is_not_utf8_exits_2_naming_it() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let dir = report_jobs();
    let output = mentalc(&dir, &["build"])
        .env("ANTHROPIC_API_KEY", OsStr::from_bytes(b"sk-\xff"))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        "error: ANTHROPIC_API_KEY is not UTF-8; set it to the key as Anthropic gave it\n"
    );
    assert!(!dir.path().join(".mental").exists());
}

#[test]
fn a_stored_pack_that_does_not_read_fails_the_build() {
    let dir = importing_os();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    let pack = stdlib_pack(&dir, ".mental/packs");
    fs::write(dir.path().join(&pack).join("pack.jsonl"), "{}\n").unwrap();
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!(
            "error[pack-invalid] reports/unit:reports: the stored pack `{pack}` does not read: \
             `pack.jsonl`, line 1, column 2: missing field `id`; delete that folder and build \
             again\n\
             wrote .mental/ (build units: 1, pins: 40, sites: 4: resolved 0, external 4, \
             unresolved 0; facts: entries 1, effects 0, fields 0, calls 0, configs 0, settings 0, \
             stored 0, obligations 0, flows 0)\n"
        )
    );
    assert!(!written(&dir, "model/pack.jsonl").contains("pack:stdlib"));
}

/// With no `MENTAL_HOME`, or an empty one, the Mental folder is `~/.mental`.
#[test]
fn the_user_store_is_in_home_unless_mental_home_is_set() {
    let dir = importing_os();
    for mental_home in [None, Some("")] {
        let mut command = mentalc(&dir, &REPLAY);
        command.env("HOME", dir.path().join(".user"));
        match mental_home {
            None => command.env_remove("MENTAL_HOME"),
            Some(value) => command.env("MENTAL_HOME", value),
        };
        assert!(command.status().unwrap().success());
        stdlib_pack(&dir, ".user/.mental/packs");
        fs::remove_dir_all(dir.path().join(".user")).unwrap();
        fs::remove_dir_all(dir.path().join(".mental/packs")).unwrap();
    }
    assert!(!dir.path().join(".home").exists());
}

#[test]
fn with_no_home_there_is_no_user_store() {
    let dir = importing_os();
    let mut command = mentalc(&dir, &REPLAY);
    command.env_remove("MENTAL_HOME").env_remove("HOME");
    assert_cmd_snapshot!(command, @r"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: neither MENTAL_HOME nor HOME is set, so there is no user store of packs; set MENTAL_HOME to a folder mentalc may write to
    ");
}

/// The gate fails the build on a gap an entry point reaches, and prints
/// each root cause largest first; `diagnostics.jsonl` keeps them sorted.
#[test]
fn a_counting_gap_fails_the_build() {
    let dir = report_jobs();
    sync(&dir);
    install_click(&dir);
    fs::create_dir_all(dir.path().join("src/app")).expect("`src/` is writable");
    fs::write(
        dir.path().join("src/app/cli.py"),
        "from click.core import Group\n\ngrp = Group()\n\n\n@grp.command()\ndef run(x, y):\n    x.go()\n    y.a()\n    y.b()\n",
    )
    .expect("`src/app/` is writable");
    let output = mentalc(&dir, &["build"]).output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    let stdout = String::from_utf8(output.stdout).unwrap();
    let codes: Vec<&str> = stdout
        .lines()
        .map(|line| line.split(' ').next().unwrap())
        .collect();
    assert_eq!(
        codes,
        ["error[site-unresolved]", "error[site-unresolved]", "wrote"],
        "{stdout}"
    );
    let printed: Vec<&str> = stdout.lines().take(2).collect();
    assert!(printed[0].contains("`app.cli:run.y`"), "{stdout}");
    assert!(printed[1].contains("`app.cli:run.x`"), "{stdout}");
    let written = written(&dir, "diagnostics.jsonl");
    let ids: Vec<&str> = written
        .lines()
        .map(|line| line.split('"').nth(3).unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            "reports/unit:reports/site:app-cli-run-callee-x-go",
            "reports/unit:reports/site:app-cli-run-callee-y-a"
        ]
    );
}

/// A development script no entry point reaches imports a module that is
/// nowhere: a warning, and the build goes on.
#[test]
fn a_missing_module_in_a_script_warns_and_builds() {
    let dir = importing_os();
    fs::write(dir.path().join("src/seed.py"), "import faker\n").expect("`src/` is writable");
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(0), "{stdout}");
    let diagnostics = written(&dir, "diagnostics.jsonl");
    let [no_subject, missing] = diagnostics.lines().collect::<Vec<_>>()[..] else {
        panic!("two diagnostics, not {diagnostics}");
    };
    assert!(
        no_subject.contains("\"code\":\"levels-no-subject\""),
        "{no_subject}"
    );
    assert_eq!(
        missing,
        "{\"id\":\"reports/unit:reports/site:seed-import-faker\",\
         \"code\":\"module-missing-unreached\",\"message\":\"the import `faker` names a module \
         that is neither under a root nor in the environment; no entry point reaches it; run \
         `uv sync`, or add the package that provides it with `uv add`\"}"
    );
}

/// Installs a `sqlalchemy` that has every symbol its declaration names,
/// with what each returns where the code's types depend on it.
fn install_sqlalchemy(dir: &TempDir) {
    install(
        dir,
        "sqlalchemy-2.0.58",
        &[
            ("sqlalchemy/__init__.py", ""),
            (
                "sqlalchemy/exc.py",
                "class IntegrityError(Exception): ...\nclass OperationalError(Exception): ...\n",
            ),
            ("sqlalchemy/engine/__init__.py", ""),
            (
                "sqlalchemy/engine/base.py",
                "class Connection:\n    def execution_options(self, **options): ...\n\n\
                 class Engine:\n    def execution_options(self, **options): ...\n",
            ),
            (
                "sqlalchemy/engine/create.py",
                "from sqlalchemy.engine.base import Engine\n\n\
                 def create_engine(url, **options) -> Engine: ...\n",
            ),
            ("sqlalchemy/orm/__init__.py", ""),
            (
                "sqlalchemy/orm/decl_api.py",
                "def declarative_base() -> type: ...\n",
            ),
            (
                "sqlalchemy/orm/exc.py",
                "class StaleDataError(Exception): ...\n",
            ),
            (
                "sqlalchemy/orm/query.py",
                "class Query:\n    def all(self): ...\n    def first(self): ...\n    \
                 def one(self): ...\n    def one_or_none(self): ...\n    \
                 def update(self, values): ...\n",
            ),
            (
                "sqlalchemy/orm/session.py",
                "class Session:\n    def get(self, entity, ident): ...\n    \
                 def add(self, instance): ...\n    def delete(self, instance): ...\n    \
                 def commit(self): ...\n    def flush(self): ...\n\n\
                 def sessionmaker(**options): ...\n",
            ),
            ("sqlalchemy/sql/__init__.py", ""),
            (
                "sqlalchemy/sql/schema.py",
                "class Column:\n    def __init__(self, *args, **kwargs): ...\n",
            ),
        ],
    );
}

/// The names of [`storing_job`]'s records, of the component of its one
/// module and of the activation classes of its command, which stores the
/// job or, when its code changes, nothing.
const STORING_JOB_NAMES: [&str; 9] = [
    r#"{"role":"group","subject":["reports/component:main"],"answer":{"components":[{"name":"Main job command","modules":["main"]}]}}"#,
    r#"{"role":"name","subject":["reports/command"],"answer":{"names":[{"id":"reports/command","text":"Command"}]}}"#,
    r#"{"role":"name","subject":["reports/command/beh:run/move:callee-s-commit"],"answer":{"names":[{"id":"reports/command/beh:run/move:callee-s-commit","text":"Commit the job"}]}}"#,
    r#"{"role":"name","subject":["reports/command/port:run"],"answer":{"names":[{"id":"reports/command/port:run","text":"Run"}]}}"#,
    r#"{"role":"name","subject":["reports/command/port:store-job"],"answer":{"names":[{"id":"reports/command/port:store-job","text":"Job store"}]}}"#,
    r#"{"role":"name","subject":["reports/command/pred:main-run-condition-job-is-not-none"],"answer":{"names":[{"id":"reports/command/pred:main-run-condition-job-is-not-none","text":"Job found"}]}}"#,
    r#"{"role":"name","subject":["reports/db"],"answer":{"names":[{"id":"reports/db","text":"Database"}]}}"#,
    r#"{"role":"step","subject":["reports/level:activation/class:command-run-callee-s-commit"],"answer":{"names":[{"id":"reports/level:activation/class:command-run-callee-s-commit","text":"Commit the job","so_that":"So that the job's status is kept."}]}}"#,
    r#"{"role":"step","subject":["reports/level:activation/class:command-run-none"],"answer":{"names":[{"id":"reports/level:activation/class:command-run-none","text":"Run the command","so_that":"So that the command ends with nothing changed."}]}}"#,
];

/// The summary of [`storing_job`]'s command, a case for a job found and
/// one for none.
const STORING_JOB_SUMMARY: &str = r#"{"role":"summarize","subject":["reports/command/beh:run"],"answer":{"cases":[{"name":"job found","guard":"reports/command/pred:main-run-condition-job-is-not-none","reaches":["reports/command/beh:run/n:callee-s-get","reports/command/beh:run/n:condition-job-is-not-none","reports/command/beh:run/n:write-receiver-job-status","reports/command/beh:run/n:callee-s-commit"]},{"name":"no job","guard":"","reaches":["reports/command/beh:run/n:callee-s-get","reports/command/beh:run/n:condition-job-is-not-none","reports/command/beh:run/n:callee-s-commit"]}]}}"#;

/// A copy of report-jobs whose command stores a job's status through
/// `sqlalchemy`, with the answers that name and summarize its records and
/// write its levels' charters.
fn storing_job() -> TempDir {
    let dir = report_jobs();
    sync(&dir);
    install_click(&dir);
    install_sqlalchemy(&dir);
    fs::write(
        dir.path().join("src/main.py"),
        "from click.core import Group\n\
         from sqlalchemy.orm.decl_api import declarative_base\n\
         from sqlalchemy.orm.session import Session\n\
         from sqlalchemy.sql.schema import Column\n\n\
         Base = declarative_base()\n\n\n\
         class Job(Base):\n    __tablename__ = \"job\"\n    id = Column(primary_key=True)\n    \
         status = Column()\n\n\n\
         grp = Group()\n\n\n\
         @grp.command()\ndef run():\n    s = Session()\n    job: Job | None = s.get(Job, 1)\n    \
         if job is not None:\n        job.status = \"done\"\n    s.commit()\n",
    )
    .expect("`src/` is writable");
    let lines = [NO_TERMS, STORING_JOB_SUMMARY];
    answers(&dir, &[&lines[..], &STORING_JOB_NAMES, &CHARTERS].concat());
    dir
}

/// A unit with a stored class uses the database's pack, and its moves take
/// the level of the database's rule when the code sets none.
#[test]
fn a_stored_class_takes_the_databases_default_level() {
    let dir = storing_job();
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(0), "{stdout}");
    let packs: Vec<(String, Option<Id>, Option<String>)> =
        jsonl::read::<PackUse>(&written(&dir, "model/pack.jsonl"))
            .unwrap()
            .into_iter()
            .map(|pack| (pack.package, pack.pin, pack.version))
            .collect();
    let pin =
        |package: &str| Some(Id::parse(&format!("reports/unit:reports/pin:{package}")).unwrap());
    assert_eq!(
        packs,
        [
            ("click".to_owned(), pin("click"), Some("8.5.1".to_owned())),
            ("postgres".to_owned(), None, None),
            (
                "sqlalchemy".to_owned(),
                pin("sqlalchemy"),
                Some("2.0.58".to_owned())
            ),
        ]
    );
    assert_eq!(
        written(&dir, "model/move.jsonl"),
        "{\"id\":\"reports/command/beh:run/move:callee-s-commit\",\
         \"closes\":\"reports/command/beh:run/n:callee-s-commit\",\
         \"nodes\":[\"reports/command/beh:run/n:callee-s-commit\",\
         \"reports/command/beh:run/n:callee-s-get\",\
         \"reports/command/beh:run/n:condition-job-is-not-none\",\
         \"reports/command/beh:run/n:write-receiver-job-status\"],\
         \"verdict\":\"non-atomic\",\"evidence\":[{\"isolation\":{\"level\":\"read-committed\",\
         \"from\":{\"default\":\"postgres/rule:setting-isolation-level\"}}}],\
         \"name\":{\"text\":\"Commit the job\",\
         \"call\":\"5302bdfb020473693fdb479f340e0200ac9ba15d3dc69e30813e158030f91d49\"}}\n"
    );
}

/// [`storing_job`]'s status is a column with no enum, so no variable has a
/// machine and the model has no subject: the build succeeds with the
/// activation and move levels, each with its charter, and warns that
/// goals and outcomes need a status field with an enum.
#[test]
fn a_build_with_no_subject_warns() {
    let dir = storing_job();
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(0), "{stdout}");
    let warning = "warning[levels-no-subject]: no state variable has a lifecycle machine, so the \
                   model has no goal or outcome level: goals and outcomes need a status field \
                   with an enum";
    assert!(stdout.starts_with(warning), "{stdout}");
    let diagnostics: Vec<Diagnostic> = jsonl::read(&written(&dir, "diagnostics.jsonl")).unwrap();
    let codes: Vec<Code> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic.code)
        .collect();
    assert_eq!(codes, [Code::LevelsNoSubject]);
    assert_eq!(
        written(&dir, "model/level.jsonl"),
        "{\"id\":\"reports/level:activation\",\"kind\":\"activation\",\"charter\":\
         {\"readers\":\"Developers\",\"question\":\"How does each service handle one call?\",\
         \"call\":\"22e4eb2e31c050cb3ab8fb15a912ca61a54dc7f161656675f08f9a6372c28502\"}}\n\
         {\"id\":\"reports/level:move\",\"kind\":\"move\",\"charter\":\
         {\"readers\":\"Developers chasing a concurrency problem\",\
         \"question\":\"Which changes to shared state can run at once?\",\
         \"call\":\"b1c4c6316cf8c0b121dadd28d0b2710d7a99b863cf0c39b35a7ee31d32cc446e\"}}\n"
    );
}

/// A command with seven commits, each of which a path may skip, has 128
/// sequences of moves, over the cap of 64 activation classes: the build
/// fails before stage 4, and an earlier build's levels and step classes
/// go.
#[test]
fn a_port_over_the_class_cap_fails_the_build_and_writes_no_levels() {
    let dir = storing_job();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    assert!(written(&dir, "model/step_class.jsonl").contains("reports/command/port:run"));
    let stores = (0..7).fold(String::new(), |mut stores, index| {
        writeln!(
            stores,
            "    if flags[{index}]:\n        job.status = \"{index}\"\n        s.commit()"
        )
        .expect("a `String` takes any text");
        stores
    });
    fs::write(
        dir.path().join("src/main.py"),
        "from click.core import Group\n\
         from sqlalchemy.orm.decl_api import declarative_base\n\
         from sqlalchemy.orm.session import Session\n\
         from sqlalchemy.sql.schema import Column\n\n\
         Base = declarative_base()\n\n\n\
         class Job(Base):\n    __tablename__ = \"job\"\n    id = Column(primary_key=True)\n    \
         status = Column()\n\n\n\
         grp = Group()\n\n\n\
         @grp.command()\ndef run(flags: list[bool]):\n    s = Session()\n    job: Job = s.get(Job, 1)\n"
            .to_owned()
            + &stores,
    )
    .expect("`src/` is writable");
    assert_cmd_snapshot!(mentalc(&dir, &REPLAY), @"
    success: false
    exit_code: 1
    ----- stdout -----
    error[levels-too-many-classes] src/main.py:19: the port reports/command/port:run of `run` in src/main.py has at least 65 activation classes, more than the cap of 64, as its paths close that many sequences of moves; split the function or raise an issue
    wrote .mental/ (build units: 1, pins: 40, sites: 27: resolved 9, external 18, unresolved 0; facts: entries 1, effects 15, fields 0, calls 0, configs 0, settings 0, stored 1, obligations 7, flows 1; mechanical model: entities 2, stores 1, ports 2, state variables 0, machines 0, predicates 7, behaviors 1, moves 7, wires 0, actors 1, levels 0, step classes 0, components 0)

    ----- stderr -----
    ");
    for path in ["model/level.jsonl", "model/step_class.jsonl"] {
        assert!(!dir.path().join(".mental").join(path).exists(), "{path}");
    }
}

/// A handler that nothing in its `try` raises into is entered by no path,
/// so the move closing in it is in no activation class, and the build goes
/// on past stage 6.
#[test]
fn a_move_in_a_handler_no_path_enters_builds() {
    let dir = storing_job();
    fs::write(
        dir.path().join("src/main.py"),
        "from click.core import Group\n\
         from sqlalchemy.orm.decl_api import declarative_base\n\
         from sqlalchemy.orm.session import Session\n\
         from sqlalchemy.sql.schema import Column\n\n\
         Base = declarative_base()\n\n\n\
         class Job(Base):\n    __tablename__ = \"job\"\n    id = Column(primary_key=True)\n    \
         status = Column()\n\n\n\
         grp = Group()\n\n\n\
         @grp.command()\ndef run():\n    s = Session()\n    job: Job = s.get(Job, 1)\n    \
         try:\n        x = int(\"1\")\n    except ValueError:\n        job.status = \"failed\"\n        \
         s.commit()\n",
    )
    .expect("`src/` is writable");
    let summary = r#"{"role":"summarize","subject":["reports/command/beh:run"],"answer":{"cases":[{"name":"run","guard":"","reaches":["reports/command/beh:run/n:callee-s-get"]}]}}"#;
    let lines = [NO_TERMS, summary];
    answers(&dir, &[&lines[..], &STORING_JOB_NAMES, &CHARTERS].concat());
    assert_cmd_snapshot!(mentalc(&dir, &REPLAY), @"
    success: true
    exit_code: 0
    ----- stdout -----
    warning[levels-no-subject]: no state variable has a lifecycle machine, so the model has no goal or outcome level: goals and outcomes need a status field with an enum, such as `status = Column(Enum(JobStatus))`, that the code tests and writes; add one, or go on with the activation and move levels
    wrote .mental/ (build units: 1, pins: 40, sites: 17: resolved 3, external 14, unresolved 0; facts: entries 1, effects 3, fields 0, calls 0, configs 0, settings 0, stored 1, obligations 1, flows 1; mechanical model: entities 2, stores 1, ports 2, state variables 0, machines 0, predicates 0, behaviors 1, moves 1, wires 0, actors 1, levels 2, step classes 1, components 1)
    stage 4: tasks 11, from the cache 0, calls 11, repairs 0, tokens 0, cost $0.00

    ----- stderr -----
    ");
    assert_eq!(
        written(&dir, "model/step_class.jsonl"),
        "{\"id\":\"reports/level:activation/class:command-run-none\",\
         \"on\":{\"activation\":{\"port\":\"reports/command/port:run\"}},\
         \"name\":{\"text\":\"Run the command\",\
         \"so_that\":\"So that the command ends with nothing changed.\",\
         \"call\":\"1ad550d1ad4e245fe42873ec6088d5f23b735c88e7d2082fc02265b972a9a1ae\"}}\n"
    );
}

/// A summary that fails its checks four times fails the build: the stage
/// 3 files and the step classes are written bare, without the names the
/// other answers gave, and an earlier build's terms go.
#[test]
fn a_summary_failing_four_times_writes_stage_three_bare_and_no_terms() {
    let dir = storing_job();
    assert!(mentalc(&dir, &REPLAY).status().unwrap().success());
    assert!(written(&dir, "model/entity.jsonl").contains("\"name\""));
    assert!(written(&dir, "model/step_class.jsonl").contains("\"name\""));
    fs::remove_dir_all(dir.path().join(".mental/cache")).unwrap();
    let wrong =
        r#"{"role":"summarize","subject":["reports/command/beh:run"],"answer":{"cases":[]}}"#;
    let lines = [NO_TERMS, wrong];
    answers(&dir, &[&lines[..], &STORING_JOB_NAMES, &CHARTERS].concat());
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(1), "{stdout}");
    assert!(
        (stdout.lines().nth(1)).is_some_and(
            |line| line.starts_with("error[summary-unchecked] reports/command/beh:run: ")
        ),
        "{stdout}"
    );
    assert!(
        stdout.ends_with(
            "stage 4: tasks 12, from the cache 0, calls 15, repairs 3, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    let diagnostics: Vec<Diagnostic> = jsonl::read(&written(&dir, "diagnostics.jsonl")).unwrap();
    let codes: Vec<Code> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic.code)
        .collect();
    assert_eq!(codes, [Code::LevelsNoSubject, Code::SummaryUnchecked]);
    for path in FILES[14..22].iter().chain(&FILES[24..25]) {
        let text = written(&dir, path);
        assert!(
            !text.contains("\"name\"") && !text.contains("\"summary\""),
            "{path}: {text}"
        );
    }
    assert!(!dir.path().join(".mental/model/term.jsonl").exists());
}

/// A group answer that leaves out the unit's one module fails its checks
/// four times and fails the build with `group-unchecked`: `entity.jsonl`
/// holds stage 6's default split, the module's own component, unnamed.
#[test]
fn a_group_failing_four_times_writes_the_default_split_unnamed() {
    let dir = storing_job();
    let wrong =
        r#"{"role":"group","subject":["reports/component:main"],"answer":{"components":[]}}"#;
    let lines = [NO_TERMS, STORING_JOB_SUMMARY, wrong];
    answers(
        &dir,
        &[&lines[..], &STORING_JOB_NAMES[1..], &CHARTERS].concat(),
    );
    let output = mentalc(&dir, &REPLAY).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(1), "{stdout}");
    let diagnostics: Vec<Diagnostic> = jsonl::read(&written(&dir, "diagnostics.jsonl")).unwrap();
    let codes: Vec<Code> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic.code)
        .collect();
    assert_eq!(codes, [Code::LevelsNoSubject, Code::GroupUnchecked]);
    let component = "{\"id\":\"reports/component:main\",\"kind\":{\"component\":\
                     {\"unit\":\"reports/unit:reports\",\"modules\":[\"main\"]}}}\n";
    assert!(written(&dir, "model/entity.jsonl").contains(component));
    assert!(stdout.contains("components 1)"), "{stdout}");
}
