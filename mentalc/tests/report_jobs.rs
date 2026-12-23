//! The acceptance of milestone 1 on report-jobs with its environment
//! (goals 2 to 4), goal 5 of milestone 2, packs read back from a store, the
//! records of stage 3 that milestone 3 derives and the findings its checks
//! predict, and the names, summaries and terms stage 4 gives them from
//! report-jobs' `answers.jsonl`, submitted through `mentalc task` too: the
//! real `mentalc` on a copy of the project whose `.venv` links to
//! report-jobs' own. `uv sync` makes that environment; these tests run when
//! `RUN_SLOW_TESTS` is set. CI cannot make it yet (CONTRIBUTING.md,
//! Exceptions). r9's builds by the user's `claude` spend tokens, so it
//! also needs `RUN_LLM_TESTS`.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use insta_cmd::assert_cmd_snapshot;
use mental_model::{
    Code, Definition, Delivery, Diagnostic, Entity, EntityKind, Id, Level, Match, Move, Outcome,
    PackUse, Site, SiteKind, StepClass, Verdict, Wire, jsonl,
};
use serde_json::{Value, json};
use tempfile::TempDir;

const SITE_PACKAGES: &str = "lib/python3.12/site-packages";

fn example() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples/report-jobs")
        .canonicalize()
        .expect("report-jobs is in examples/")
}

/// report-jobs' environment, when the slow tests run; `None` otherwise.
fn environment() -> Option<PathBuf> {
    std::env::var_os("RUN_SLOW_TESTS")?;
    let venv = example().join(".venv");
    assert!(
        venv.join(SITE_PACKAGES).is_dir(),
        "report-jobs has no environment; run `uv sync --locked` in examples/report-jobs"
    );
    Some(venv)
}

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("the copy's folder can be made");
    for entry in fs::read_dir(from).expect("report-jobs' folder reads") {
        let entry = entry.expect("a folder entry reads");
        let name = entry.file_name();
        if entry.file_type().expect("an entry has a type").is_dir() {
            if name != "__pycache__" {
                copy_folder(&entry.path(), &to.join(&name));
            }
        } else {
            fs::copy(entry.path(), to.join(&name)).expect("a file copies");
        }
    }
}

/// A copy of report-jobs' build files, README, answers and source, with
/// `.venv` made by `venv`.
fn report_jobs(venv: impl FnOnce(&Path)) -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    let files = [
        "pyproject.toml",
        "uv.lock",
        ".python-version",
        "README.md",
        "answers.jsonl",
    ];
    for name in files {
        fs::copy(example().join(name), dir.path().join(name)).expect("report-jobs has it");
    }
    copy_folder(&example().join("src"), &dir.path().join("src"));
    venv(&dir.path().join(".venv"));
    dir
}

/// `mentalc` in `dir`, whose `.home` is the Mental folder.
fn mentalc_in(dir: &TempDir) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentalc"));
    command
        .current_dir(dir.path())
        .env("MENTAL_HOME", dir.path().join(".home"));
    command
}

/// `mentalc build` in `dir`, with stage 4 answered from the copy's
/// `answers.jsonl`.
fn mentalc(dir: &TempDir) -> Command {
    let mut command = mentalc_in(dir);
    command.args(["build", "--llm", "replay=answers.jsonl"]);
    command
}

/// `mentalc task <args> --json` in `dir`, with `answer` on its stdin: the
/// JSON line it prints.
fn task(dir: &TempDir, args: &[&str], answer: &[u8]) -> Value {
    let mut child = mentalc_in(dir)
        .arg("task")
        .args(args)
        .arg("--json")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("mentalc runs");
    let mut stdin = child.stdin.take().expect("stdin is piped");
    stdin.write_all(answer).expect("mentalc reads its stdin");
    drop(stdin);
    let output = child.wait_with_output().expect("mentalc runs");
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).expect("`--json` prints one JSON line")
}

/// Each file under `.mental/` by its path, the call ledger aside.
fn all_but_the_ledger(dir: &TempDir) -> BTreeMap<PathBuf, String> {
    fn walk(root: &Path, folder: &Path, files: &mut BTreeMap<PathBuf, String>) {
        for entry in fs::read_dir(folder).expect("`.mental/` reads") {
            let path = entry.expect("`.mental/` reads").path();
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                let name = path.strip_prefix(root).expect("a path under `.mental/`");
                files.insert(
                    name.to_owned(),
                    fs::read_to_string(&path).expect("`.mental/` reads"),
                );
            }
        }
    }
    let root = dir.path().join(".mental");
    let mut files = BTreeMap::new();
    walk(&root, &root, &mut files);
    assert!(
        files.remove(Path::new("calls.jsonl")).is_some(),
        "the build logs its calls"
    );
    files
}

fn written(dir: &TempDir, path: &str) -> String {
    fs::read_to_string(dir.path().join(".mental").join(path)).expect("the build wrote it")
}

/// The copy's file at `path` with `from` replaced by `to`.
fn change(dir: &TempDir, path: &str, from: &str, to: &str) {
    let path = dir.path().join(path);
    let text = fs::read_to_string(&path).expect("report-jobs has the file");
    assert!(text.contains(from), "{} holds `{from}`", path.display());
    fs::write(&path, text.replace(from, to)).expect("the copy's file can be written");
}

/// Each diagnostic of `diagnostics.jsonl`, by its code and its record.
fn findings(dir: &TempDir) -> Vec<(Code, String)> {
    jsonl::read::<Diagnostic>(&written(dir, "diagnostics.jsonl"))
        .expect("the build writes diagnostics it reads")
        .into_iter()
        .map(|diagnostic| {
            let id = diagnostic.id.map(|id| id.as_str().to_owned());
            (diagnostic.code, id.unwrap_or_default())
        })
        .collect()
}

/// The verdict of each move of `move.jsonl`, with the move's ID.
fn verdicts(dir: &TempDir) -> Vec<(Verdict, String)> {
    jsonl::read::<Move>(&written(dir, "model/move.jsonl"))
        .expect("the build writes moves it reads")
        .into_iter()
        .map(|found| (found.verdict, found.id.as_str().to_owned()))
        .collect()
}

/// The reference's file `name`.
fn reference(name: &str) -> String {
    fs::read_to_string(example().join("model").join(name))
        .expect("the example holds every file of its reference")
}

fn listed<const N: usize, T>(items: [(T, &str); N]) -> Vec<(T, String)> {
    items
        .into_iter()
        .map(|(item, id)| (item, id.to_owned()))
        .collect()
}

const CREATE_REPORT: &str = "reports/api/beh:create-report/move:callee-s-commit";
const RETRY: &str = "reports/command/beh:retry/move:callee-s-commit";
const CLAIM: &str = "reports/worker/beh:generate-report/move:callee-s-commit-0";
const FAIL: &str = "reports/worker/beh:generate-report/move:callee-s-commit-1";
const FINISH: &str = "reports/worker/beh:generate-report/move:callee-s-commit-2";
const REQUEUE_STUCK: &str = "reports/worker/beh:requeue-stuck/move:callee-s-commit";
const STATUS: &str = "reports/db/store:report/var:status/machine:status";
const WEBHOOK_URL: &str = "reports/unit:reports/config:webhook-url";

/// report-jobs' diagnostics as it is: its four predicted findings and its
/// optional config.
fn four_findings() -> Vec<(Code, String)> {
    listed([
        (Code::OutcomeUnhandled, CREATE_REPORT),
        (Code::StateStranded, STATUS),
        (Code::ConfigOptional, WEBHOOK_URL),
        (Code::MoveRace, CLAIM),
        (Code::MoveRace, REQUEUE_STUCK),
    ])
}

/// Goals 2 and 4: every site has the outcome the reference gives it, and
/// every `report.status = …` resolves to `Report`; with milestone 2's
/// facts and obligations, and milestone 3's flows, stores and machines,
/// equal to the reference. The records stage 4 names are
/// [`test_r5_report_jobs_summaries_pass_their_checks`]'s.
#[test]
fn test_r1_report_jobs_builds_to_its_reference() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    assert_cmd_snapshot!(mentalc(&dir), @"
    success: true
    exit_code: 0
    ----- stdout -----
    warning[outcome-unhandled] reports/api/beh:create-report/move:callee-s-commit: prediction: the move closing at src/app/api.py:31 in create_report raises sqlalchemy.exc.IntegrityError when another activation has inserted a row with the same idempotency_key first, and create_report does not catch it, so it ends with the error; catch sqlalchemy.exc.IntegrityError and use the row the other activation inserted
    warning[state-stranded] reports/db/store:report/var:status/machine:status: prediction: Report.status can stay PENDING for good: its exits (to RUNNING by the write at src/app/tasks.py:31 in generate_report) are not sure to come after the insert at src/app/api.py:30 in create_report, the write at src/app/cli.py:22 in retry, the write at src/app/tasks.py:50 in generate_report or the write at src/app/tasks.py:72 in requeue_stuck; send the message of each exit on every path after these writes, or let a schedule move such rows on
    warning[config-optional] reports/unit:reports/config:webhook-url: every read of `WEBHOOK_URL` has a default, so the model carries both the case where it is set and the case where it is not; nothing needs fixing
    warning[move-race] reports/worker/beh:generate-report/move:callee-s-commit-0: prediction: the move closing at src/app/tasks.py:32 in generate_report reads Report.status as PENDING and writes RUNNING with nothing in the store to stop another activation, and in between a second activation of generate_report can write RUNNING, and requeue_stuck can write PENDING; lock the rows it reads, or make its write conditional on Report.status
    warning[move-race] reports/worker/beh:requeue-stuck/move:callee-s-commit: prediction: the move closing at src/app/tasks.py:73 in requeue_stuck reads Report.status as PENDING or RUNNING and writes PENDING with nothing in the store to stop another activation, and in between a second activation of requeue_stuck can write PENDING, and generate_report can write DONE, FAILED, PENDING or RUNNING; lock the rows it reads, or make its write conditional on Report.status
    wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 105, unresolved 7; facts: entries 6, effects 27, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6; mechanical model: entities 5, stores 2, ports 16, state variables 2, machines 1, predicates 24, behaviors 6, moves 6, wires 4, actors 3, levels 4, step classes 16, components 4)
    stage 4: tasks 81, from the cache 0, calls 81, repairs 0, tokens 0, cost $0.00

    ----- stderr -----
    ");
    for name in [
        "build_unit.jsonl",
        "pin.jsonl",
        "site.jsonl",
        "entry.jsonl",
        "call.jsonl",
        "config.jsonl",
        "setting.jsonl",
        "effect.jsonl",
        "field.jsonl",
        "stored.jsonl",
        "obligation.jsonl",
        "flow.jsonl",
        "entity.jsonl",
        "store.jsonl",
        "machine.jsonl",
        "wire.jsonl",
        "level.jsonl",
        "step_class.jsonl",
    ] {
        assert_eq!(
            written(&dir, &format!("model/{name}")),
            reference(name),
            "{name}"
        );
    }
    assert_eq!(
        written(&dir, "diagnostics.jsonl"),
        "{\"id\":\"reports/api/beh:create-report/move:callee-s-commit\",\
         \"code\":\"outcome-unhandled\",\"message\":\"prediction: the move closing at \
         src/app/api.py:31 in create_report raises sqlalchemy.exc.IntegrityError when another \
         activation has inserted a row with the same idempotency_key first, and create_report \
         does not catch it, so it ends with the error; catch sqlalchemy.exc.IntegrityError and \
         use the row the other activation inserted\"}\n\
         {\"id\":\"reports/db/store:report/var:status/machine:status\",\
         \"code\":\"state-stranded\",\"message\":\"prediction: Report.status can stay PENDING \
         for good: its exits (to RUNNING by the write at src/app/tasks.py:31 in \
         generate_report) are not sure to come after the insert at src/app/api.py:30 in \
         create_report, the write at src/app/cli.py:22 in retry, the write at \
         src/app/tasks.py:50 in generate_report or the write at src/app/tasks.py:72 in \
         requeue_stuck; send the message of each exit on every path after these writes, or let \
         a schedule move such rows on\"}\n\
         {\"id\":\"reports/unit:reports/config:webhook-url\",\"code\":\"config-optional\",\
         \"message\":\"every read of `WEBHOOK_URL` has a default, so the model carries both the \
         case where it is set and the case where it is not; nothing needs fixing\"}\n\
         {\"id\":\"reports/worker/beh:generate-report/move:callee-s-commit-0\",\
         \"code\":\"move-race\",\"message\":\"prediction: the move closing at \
         src/app/tasks.py:32 in generate_report reads Report.status as PENDING and writes \
         RUNNING with nothing in the store to stop another activation, and in between a second \
         activation of generate_report can write RUNNING, and requeue_stuck can write PENDING; \
         lock the rows it reads, or make its write conditional on Report.status\"}\n\
         {\"id\":\"reports/worker/beh:requeue-stuck/move:callee-s-commit\",\
         \"code\":\"move-race\",\"message\":\"prediction: the move closing at \
         src/app/tasks.py:73 in requeue_stuck reads Report.status as PENDING or RUNNING and \
         writes PENDING with nothing in the store to stop another activation, and in between a \
         second activation of requeue_stuck can write PENDING, and generate_report can write \
         DONE, FAILED, PENDING or RUNNING; lock the rows it reads, or make its write \
         conditional on Report.status\"}\n"
    );
    let sites: Vec<Site> = jsonl::read(&written(&dir, "model/site.jsonl")).unwrap();
    let status_writes: Vec<&Outcome> = sites
        .iter()
        .filter(|site| {
            site.kind == SiteKind::WriteReceiver && site.id.as_str().contains("report-status")
        })
        .map(|site| &site.outcome)
        .collect();
    assert_eq!(status_writes.len(), 5);
    for outcome in status_writes {
        assert_eq!(
            *outcome,
            Outcome::Resolved(Definition {
                module: "app.models".to_owned(),
                name: "Report".to_owned(),
            })
        );
    }
}

/// A second build writes the same bytes, reading every pack from the
/// project store alone (goal 5 of milestone 2) and every answer from the
/// cache, under `--offline`.
#[test]
fn test_r1_a_second_build_reads_every_pack_and_writes_the_same_bytes() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    assert!(mentalc(&dir).status().unwrap().success());
    let packs: Vec<String> = jsonl::read::<PackUse>(&written(&dir, "model/pack.jsonl"))
        .unwrap()
        .iter()
        .map(|pack| {
            let pin = pack.pin.as_ref().map_or("", |pin| pin.as_str());
            let version = pack.version.as_deref().unwrap_or("-");
            format!("{} {version} {pin}", pack.package)
        })
        .collect();
    assert_eq!(
        packs,
        [
            "boto3 1.44.6 reports/unit:reports/pin:boto3",
            "botocore 1.44.6 reports/unit:reports/pin:botocore",
            "celery 5.7.0 reports/unit:reports/pin:celery",
            "click 8.5.1 reports/unit:reports/pin:click",
            "fastapi 0.165.0 reports/unit:reports/pin:fastapi",
            "kombu 5.7.0 reports/unit:reports/pin:kombu",
            "postgres - ",
            "pydantic 2.14.3 reports/unit:reports/pin:pydantic",
            "requests 2.34.2 reports/unit:reports/pin:requests",
            "sqlalchemy 2.0.58 reports/unit:reports/pin:sqlalchemy",
            "stdlib 3.12 ",
        ]
    );
    let files = [
        "model/site.jsonl",
        "model/pack.jsonl",
        "model/entry.jsonl",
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
    let first = files.map(|path| written(&dir, path));
    fs::remove_dir_all(dir.path().join(".home")).unwrap();
    assert!(mentalc(&dir).arg("--offline").status().unwrap().success());
    assert_eq!(files.map(|path| written(&dir, path)), first);
    assert!(
        !dir.path().join(".home").exists(),
        "the second build generated no pack"
    );
}

/// Goal 3: with one package taken out of the environment, its import is a
/// `module-missing` that names the fix, and the build fails.
#[test]
fn test_r1_a_package_missing_from_the_environment_fails_the_build() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|copy| {
        let installed = copy.join(SITE_PACKAGES);
        fs::create_dir_all(&installed).unwrap();
        fs::copy(venv.join("pyvenv.cfg"), copy.join("pyvenv.cfg")).unwrap();
        for entry in fs::read_dir(venv.join(SITE_PACKAGES)).unwrap() {
            let name = entry.unwrap().file_name();
            let name = name.to_str().unwrap();
            if name != "requests" && !name.starts_with("requests-") {
                symlink(venv.join(SITE_PACKAGES).join(name), installed.join(name)).unwrap();
            }
        }
    });
    assert_cmd_snapshot!(mentalc(&dir), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    warning[config-optional] reports/unit:reports/config:webhook-url: every read of `WEBHOOK_URL` has a default, so the model carries both the case where it is set and the case where it is not; nothing needs fixing
    error[module-missing] reports/unit:reports/site:app-tasks-import-requests: the import `requests` names a module that is neither under a root nor in the environment; run `uv sync`, or add the package that provides it with `uv add`
    wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 103, unresolved 9; facts: entries 6, effects 26, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6)

    ----- stderr -----
    ");
}

/// Goal 4 of milestone 3: with the claim's read locking its row, the
/// claim's move is guarded and the duplicate claim is no longer predicted;
/// `requeue_stuck`'s overwrite still is.
#[test]
fn test_r4_with_for_update_guards_the_claim() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    change(
        &dir,
        "src/app/tasks.py",
        "report = s.get(Report, report_id)",
        "report = s.get(Report, report_id, with_for_update=True)",
    );
    assert!(mentalc(&dir).status().unwrap().success());
    assert!(verdicts(&dir).contains(&(Verdict::Guarded, CLAIM.to_owned())));
    assert_eq!(
        findings(&dir),
        listed([
            (Code::OutcomeUnhandled, CREATE_REPORT),
            (Code::StateStranded, STATUS),
            (Code::ConfigOptional, WEBHOOK_URL),
            (Code::MoveRace, REQUEUE_STUCK),
        ])
    );
}

/// The names of the predicates `SERIALIZABLE` adds: each commit raising
/// the serialization error.
const SERIALIZATION_NAMES: [(&str, &str); 6] = [
    (
        "reports/api/pred:app-api-create-report-callee-s-commit-raises-operationalerror",
        "Report insert conflicts",
    ),
    (
        "reports/command/pred:app-cli-retry-callee-s-commit-raises-operationalerror",
        "Retry conflicts",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-s-commit-0-raises-operationalerror",
        "Claim conflicts",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-s-commit-1-raises-operationalerror",
        "Failure conflicts",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-s-commit-2-raises-operationalerror",
        "Finish conflicts",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-callee-s-commit-raises-operationalerror",
        "Requeue conflicts",
    ),
];

/// The step name of the activation class `SERIALIZABLE` adds: the claim
/// that ends with the serialization error.
const SERIALIZATION_STEP: (&str, &str, &str) = (
    "reports/level:activation/class:worker-generate-report-callee-s-commit-0",
    "Claim the report",
    "So that no other worker generates the report.",
);

/// Goal 4 of milestone 3: under `SERIALIZABLE` the claim's move and
/// `retry`'s are guarded and the duplicate claim is no longer predicted,
/// `requeue_stuck`'s stays non-atomic, and every move can fail with the
/// serialization error, which no caller catches. The summaries of every
/// behavior with such a move leave that error out, so they fail their
/// checks.
#[test]
fn test_r4_serializable_guards_the_claim_and_asks_each_move_for_the_error() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    change(
        &dir,
        "src/app/db.py",
        "create_engine(os.environ[\"DATABASE_URL\"])",
        "create_engine(os.environ[\"DATABASE_URL\"], isolation_level=\"SERIALIZABLE\")",
    );
    let mut answers = fs::read_to_string(dir.path().join("answers.jsonl")).unwrap();
    for (id, name) in SERIALIZATION_NAMES {
        let names = json!({"names": [{"id": id, "text": name}]});
        let line = json!({"role": "name", "subject": [id], "answer": names});
        answers += &(line.to_string() + "\n");
    }
    let (class, text, so_that) = SERIALIZATION_STEP;
    let names = json!({"names": [{"id": class, "text": text, "so_that": so_that}]});
    let line = json!({"role": "step", "subject": [class], "answer": names});
    answers += &(line.to_string() + "\n");
    fs::write(dir.path().join("answers.jsonl"), answers).unwrap();
    assert_eq!(mentalc(&dir).status().unwrap().code(), Some(1));
    let verdicts = verdicts(&dir);
    assert!(verdicts.contains(&(Verdict::Guarded, CLAIM.to_owned())));
    assert!(verdicts.contains(&(Verdict::Guarded, RETRY.to_owned())));
    assert!(verdicts.contains(&(Verdict::NonAtomic, REQUEUE_STUCK.to_owned())));
    assert_eq!(
        findings(&dir),
        listed([
            (Code::SummaryUnchecked, "reports/api/beh:create-report"),
            (Code::OutcomeUnhandled, CREATE_REPORT),
            (Code::SummaryUnchecked, "reports/command/beh:retry"),
            (Code::OutcomeUnhandled, RETRY),
            (Code::StateStranded, STATUS),
            (Code::ConfigOptional, WEBHOOK_URL),
            (Code::SummaryUnchecked, "reports/worker/beh:generate-report"),
            (Code::OutcomeUnhandled, CLAIM),
            (Code::OutcomeUnhandled, FAIL),
            (Code::OutcomeUnhandled, FINISH),
            (Code::SummaryUnchecked, "reports/worker/beh:requeue-stuck"),
            (Code::MoveRace, REQUEUE_STUCK),
            (Code::OutcomeUnhandled, REQUEUE_STUCK),
        ])
    );
    let diagnostics: Vec<Diagnostic> = jsonl::read(&written(&dir, "diagnostics.jsonl")).unwrap();
    let serialization = "raises sqlalchemy.exc.OperationalError when another activation's \
                         transaction conflicts with its own at the serializable level";
    for diagnostic in &diagnostics {
        if diagnostic.code == Code::OutcomeUnhandled {
            assert!(diagnostic.message.contains(serialization), "{diagnostic:?}");
        }
    }
    let create_report = diagnostics
        .iter()
        .find(|d| d.code == Code::OutcomeUnhandled);
    assert!(
        create_report
            .unwrap()
            .message
            .contains("sqlalchemy.exc.IntegrityError")
    );
}

/// Goal 1 of milestone 3: the build needs no LLM and runs no program:
/// with no API key and an empty `PATH`, stage 4 answered from a file, it
/// builds report-jobs and predicts its four findings.
#[test]
fn test_r4_report_jobs_builds_with_no_llm_and_nothing_run() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    let mut command = mentalc(&dir);
    command
        .env_clear()
        .env("PATH", "")
        .env("MENTAL_HOME", dir.path().join(".home"));
    assert!(command.status().unwrap().success());
    assert_eq!(findings(&dir), four_findings());
}

/// Milestone 4: report-jobs' answers pass every check, and give its records
/// the reference's names and summaries, and its terms with their anchors.
#[test]
fn test_r5_report_jobs_summaries_pass_their_checks() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    let output = mentalc(&dir).output().unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(0), "{stdout}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 81, from the cache 0, calls 81, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    assert_eq!(findings(&dir), four_findings());
    for name in [
        "entity.jsonl",
        "port.jsonl",
        "state_var.jsonl",
        "predicate.jsonl",
        "behavior.jsonl",
        "move.jsonl",
        "term.jsonl",
    ] {
        assert_eq!(
            written(&dir, &format!("model/{name}")),
            reference(name),
            "{name}"
        );
    }
    assert_eq!(written(&dir, "anchors.jsonl"), reference("anchors.jsonl"));
}

/// Milestone 5's stage 5 on report-jobs: each send to a task is wired to
/// the worker's port for it, at least once as `task_acks_late` makes it,
/// and the routes, the command and the schedule are each driven by an
/// actor.
#[test]
fn test_r6_report_jobs_links_and_closes() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    assert!(mentalc(&dir).status().unwrap().success());
    let wires = written(&dir, "model/wire.jsonl");
    assert_eq!(wires, reference("wire.jsonl"));
    let ends: Vec<(String, String)> = jsonl::read::<Wire>(&wires)
        .unwrap()
        .into_iter()
        .map(|wire| {
            assert_eq!(wire.matching, Match::Exact);
            assert_eq!(wire.delivery, Delivery::AtLeastOnce);
            let setting = wire.setting.as_ref().map(Id::as_str);
            assert_eq!(
                setting,
                Some("reports/unit:reports/setting:celery-task-acks-late")
            );
            (wire.from.as_str().to_owned(), wire.to.as_str().to_owned())
        })
        .collect();
    let generate_report = "reports/worker/port:generate-report";
    let ends_as_listed: Vec<(String, String)> = [
        (
            "reports/api/port:entry-task-app-tasks-generate-report",
            generate_report,
        ),
        (
            "reports/command/port:entry-task-app-tasks-generate-report",
            generate_report,
        ),
        (
            "reports/scheduler/port:entry-task-app-tasks-requeue-stuck",
            "reports/worker/port:requeue-stuck",
        ),
        (
            "reports/worker/port:entry-task-app-tasks-generate-report",
            generate_report,
        ),
    ]
    .map(|(from, to)| (from.to_owned(), to.to_owned()))
    .into();
    assert_eq!(ends, ends_as_listed);
    let actors: Vec<(String, Vec<String>)> =
        jsonl::read::<Entity>(&written(&dir, "model/entity.jsonl"))
            .unwrap()
            .into_iter()
            .filter_map(|entity| match entity.kind {
                EntityKind::Actor { drives } => Some((
                    entity.id.as_str().to_owned(),
                    drives.iter().map(|port| port.as_str().to_owned()).collect(),
                )),
                EntityKind::Service { .. } | EntityKind::System | EntityKind::Component { .. } => {
                    None
                }
            })
            .collect();
    let driving = |actor: &str, ports: &[&str]| {
        let ports = ports.iter().map(|port| (*port).to_owned()).collect();
        (actor.to_owned(), ports)
    };
    assert_eq!(
        actors,
        [
            driving(
                "reports/actor:client",
                &[
                    "reports/api/port:create-report",
                    "reports/api/port:get-report"
                ]
            ),
            driving(
                "reports/actor:clock",
                &["reports/scheduler/port:requeue-stuck"]
            ),
            driving("reports/actor:operator", &["reports/command/port:retry"]),
        ]
    );
}

/// F11 on report-jobs: its answers submitted one task at a time through
/// `task next` and `task submit`, each passing its checks, then
/// `build --llm agent`, write the `.mental/` a replay build writes; only
/// the call ledger, which names the backend, differs.
#[test]
fn f11_report_jobs_answers_submitted_one_by_one_build_as_replay() {
    let Some(venv) = environment() else {
        return;
    };
    let replayed = report_jobs(|link| symlink(&venv, link).unwrap());
    assert!(mentalc(&replayed).status().unwrap().success());
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    let answers: Vec<Value> = fs::read_to_string(example().join("answers.jsonl"))
        .expect("report-jobs has its answers")
        .lines()
        .map(|line| serde_json::from_str(line).expect("each answer is JSON"))
        .collect();
    let mut handed = task(&dir, &["next"], b"");
    let mut submitted = 0;
    while !handed["task"].is_null() {
        assert_ne!(handed["role"], "repair", "{handed}");
        let answer = (answers.iter())
            .find(|line| line["role"] == handed["role"] && line["subject"] == handed["subject"])
            .unwrap_or_else(|| panic!("no answer to {handed}"));
        let hash = handed["task"]
            .as_str()
            .expect("a task is named by its hash");
        handed = task(
            &dir,
            &["submit", hash],
            answer["answer"].to_string().as_bytes(),
        );
        submitted += 1;
        assert!(submitted <= answers.len(), "{handed}");
    }
    assert_eq!(submitted, answers.len());

    let built = mentalc_in(&dir)
        .args(["build", "--llm", "agent"])
        .output()
        .unwrap();
    let stdout = String::from_utf8(built.stdout).unwrap();
    assert_eq!(built.status.code(), Some(0), "{stdout}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 81, from the cache 81, calls 0, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    assert_eq!(all_but_the_ledger(&dir), all_but_the_ledger(&replayed));
}

/// R7: report-jobs builds the reference's four levels, and each class
/// lists its `children` one level down: every outcome holds goals, every
/// goal activation classes, and the activation classes hold every move,
/// report-jobs having no support; and F11, F12: the reference's named
/// components, which the build's last line counts.
#[test]
fn test_r7_report_jobs_builds_its_levels() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    let output = mentalc(&dir).output().unwrap();
    assert!(output.status.success(), "{output:?}");
    let components = |text: &str| -> Vec<Entity> {
        (jsonl::read::<Entity>(text).unwrap().into_iter())
            .filter(|entity| matches!(entity.kind, EntityKind::Component { .. }))
            .collect()
    };
    let built = components(&written(&dir, "model/entity.jsonl"));
    assert_eq!(built, components(&reference("entity.jsonl")));
    assert_eq!(built.len(), 4);
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(
        stdout.contains("levels 4, step classes 16, components 4)"),
        "{stdout}"
    );
    for name in ["level.jsonl", "step_class.jsonl"] {
        assert_eq!(
            written(&dir, &format!("model/{name}")),
            reference(name),
            "{name}"
        );
    }
    let levels: Vec<Level> = jsonl::read(&written(&dir, "model/level.jsonl")).unwrap();
    assert!(levels.iter().all(|level| level.support.is_empty()));
    let classes: Vec<StepClass> = jsonl::read(&written(&dir, "model/step_class.jsonl")).unwrap();
    let on = |kind: &str| -> Vec<&StepClass> {
        let level = format!("reports/level:{kind}/");
        (classes.iter())
            .filter(|class| class.id.as_str().starts_with(&level))
            .collect()
    };
    for (kind, below) in [("outcome", "goal"), ("goal", "activation")] {
        let below: BTreeSet<&Id> = on(below).iter().map(|class| &class.id).collect();
        for class in on(kind) {
            assert!(!class.children.is_empty(), "{} has no children", class.id);
            assert!(
                class.children.iter().all(|child| below.contains(child)),
                "{}",
                class.id
            );
        }
    }
    let moves: BTreeSet<Id> = jsonl::read::<Move>(&written(&dir, "model/move.jsonl"))
        .unwrap()
        .into_iter()
        .map(|step| step.id)
        .collect();
    let held: BTreeSet<Id> = (on("activation").into_iter())
        .flat_map(|class| class.children.clone())
        .collect();
    assert_eq!(held, moves);
}

/// R9: two builds of report-jobs with the default backend, the user's
/// signed-in `claude` and no API key, write the same `.mental/`, the
/// second from the cache alone. With `--nocapture` it prints what each
/// build printed, its exit code and its wall time: the measured build of
/// docs/findings.md.
#[test]
fn test_r9_agent_cli_builds_are_deterministic() {
    if std::env::var_os("RUN_LLM_TESTS").is_none() {
        return;
    }
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    let build = || {
        let started = Instant::now();
        let output = (mentalc_in(&dir).arg("build"))
            .env_remove("ANTHROPIC_API_KEY")
            .output()
            .unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        println!(
            "{stdout}{stderr}exit {:?}; wall time {:.1?}",
            output.status.code(),
            started.elapsed()
        );
        let stage_four = (stdout.lines())
            .find(|line| line.starts_with("stage 4: "))
            .expect("each build prints a stage 4 line")
            .to_owned();
        (output.status.code(), stage_four)
    };
    let (first, _) = build();
    let files = all_but_the_ledger(&dir);
    let (second, second_stage_four) = build();
    assert_eq!(second, first);
    assert!(
        second_stage_four.contains(", calls 0,"),
        "{second_stage_four}"
    );
    assert_eq!(all_but_the_ledger(&dir), files);
}
