//! R6 on report-jobs (F13): `mentalvm search` finds the claim race and the
//! lost update, the claim fix leaves only the lost update, and both fixes
//! leave none, within the acceptance bounds. R7 on report-jobs (F16): each
//! claim witness, replayed at the goal level, shows the client's request
//! delivered twice and fails the run check, with the claim's cause at the
//! move level, while the map check passes. Each test copies report-jobs,
//! fixes the copy's code, builds it with the `mentalc` binary beside this
//! test's own and searches it. The copies link report-jobs' environment,
//! which `uv sync` makes, so these tests run when `RUN_SLOW_TESTS` is set
//! (CONTRIBUTING.md, Exceptions). One search of report-jobs takes about
//! 10 GB, so the tests take turns.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::{Mutex, PoisonError};

use mentalvm::{FILES, Fired, ModelFiles, fire, from_json, initial, is_preemption, load};
use serde::Deserialize;
use tempfile::TempDir;

const SITE_PACKAGES: &str = "lib/python3.12/site-packages";

const TASKS: &str = "src/app/tasks.py";

/// The claim fix: the claim reads the row under its lock.
const CLAIM: (&str, &str) = (
    "report = s.get(Report, report_id)",
    "report = s.get(Report, report_id, with_for_update=True)",
);

/// The requeue fix: `requeue_stuck` reads the rows it requeues under
/// their locks.
const REQUEUE: (&str, &str) = (
    "Report.updated_at < cutoff).all()",
    "Report.updated_at < cutoff).with_for_update().all()",
);

/// The worker fix: before the upload, the worker reads the row again under
/// its lock and stops unless it is still RUNNING. `current is None` narrows
/// `current` to a `Report`, which ties the test to the row's status.
const RECHECK: (&str, &str) = (
    "page += 1\n\n",
    "page += 1\n\n        \
     current = s.get(Report, report_id, with_for_update=True, populate_existing=True)\n        \
     if current is None or current.status != ReportStatus.RUNNING:\n            \
     return\n\n",
);

/// The answers stage 4 asks for once both fixes change report-jobs' code.
const FIXED_ANSWERS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/data/report-jobs-fixed-answers.jsonl"
);

/// What the RUNNING→RUNNING claim race prints in a search.
const CLAIM_RACE: &str = "illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0";

/// Held through each test, so no two searches run at once.
static SEARCHING: Mutex<()> = Mutex::new(());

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

fn change(dir: &TempDir, path: &str, from: &str, to: &str) {
    let path = dir.path().join(path);
    let text = fs::read_to_string(&path).expect("report-jobs has the file");
    assert!(text.contains(from), "{} holds `{from}`", path.display());
    fs::write(&path, text.replace(from, to)).expect("the copy's file can be written");
}

/// What an answer line answers.
#[derive(Deserialize, PartialEq)]
struct Asked {
    role: String,
    subject: Vec<String>,
}

/// The copy's `answers.jsonl` with each line [`FIXED_ANSWERS`] answers
/// again replaced by its line there: the replay backend refuses two
/// answers to one task.
fn answered_after_the_fixes(dir: &TempDir) {
    let asked = |line: &str| -> Asked {
        serde_json::from_str(line).expect("an answer line names its role and subject")
    };
    let fixture = fs::read_to_string(FIXED_ANSWERS).expect("the fixture reads");
    let replaced: Vec<Asked> = fixture.lines().map(asked).collect();
    let path = dir.path().join("answers.jsonl");
    let answers = fs::read_to_string(&path).expect("the copy has its answers");
    let mut kept = String::new();
    for line in (answers.lines()).filter(|line| !replaced.contains(&asked(line))) {
        kept.push_str(line);
        kept.push('\n');
    }
    kept.push_str(&fixture);
    fs::write(&path, kept).expect("the copy's answers can be written");
}

/// The `mentalc` binary beside this test's `mentalvm`, in
/// `target/<profile>/`: a path, as `mentalvm` may not depend on `mentalc`.
fn mentalc() -> PathBuf {
    let mentalc = Path::new(env!("CARGO_BIN_EXE_mentalvm")).with_file_name("mentalc");
    let release = if mentalc.ends_with("release/mentalc") {
        " --release"
    } else {
        ""
    };
    assert!(
        mentalc.is_file(),
        "{} is missing; run `cargo build -p mental-mentalc{release}` first",
        mentalc.display()
    );
    mentalc
}

/// A copy of report-jobs with `fixes` applied to its tasks, built with
/// stage 4 answered from the copy's `answers.jsonl`, which `answers` may
/// change first.
fn built(venv: &Path, fixes: &[(&str, &str)], answers: impl FnOnce(&TempDir)) -> TempDir {
    let dir = report_jobs(|link| symlink(venv, link).expect("the copy links the environment"));
    for (from, to) in fixes {
        change(&dir, TASKS, from, to);
    }
    answers(&dir);
    let output = Command::new(mentalc())
        .args(["build", "--llm", "replay=answers.jsonl"])
        .current_dir(dir.path())
        .env("MENTAL_HOME", dir.path().join(".home"))
        .output()
        .expect("mentalc runs");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    dir
}

/// `mentalvm` run with `args` in `dir`, to its end.
fn mentalvm(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mentalvm"))
        .args(args)
        .current_dir(dir)
        .output()
        .expect("the built mentalvm runs")
}

/// What `mentalvm search` printed in `dir`, after it exited with `code`
/// having searched within all its bounds and minimized every witness.
fn searched(dir: &TempDir, code: i32) -> String {
    let output = mentalvm(dir.path(), &["search"]);
    let stdout = String::from_utf8(output.stdout).expect("mentalvm prints UTF-8");
    assert_eq!(
        output.status.code(),
        Some(code),
        "{stdout}{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        !(stdout.lines())
            .any(|line| line.starts_with("bound exceeded")
                || line.starts_with("witness not minimal")),
        "{stdout}"
    );
    stdout
}

/// Each violation a search printed, with its witness's path in the project.
fn violations(stdout: &str) -> Vec<(&str, &str)> {
    (stdout.lines())
        .filter_map(|line| {
            let (found, witness) = line.rsplit_once(", ")?;
            let (violation, _choices) = found.rsplit_once(": ")?;
            witness
                .starts_with(".mental/runs/")
                .then_some((violation, witness))
        })
        .collect()
}

/// The violations, one a line.
fn listed(violations: &[(&str, &str)]) -> String {
    (violations.iter())
        .map(|(violation, _)| *violation)
        .collect::<Vec<_>>()
        .join("\n")
}

/// How many choices of the witness at `witness` in `dir` preempt an
/// activation.
fn preemptions(dir: &TempDir, witness: &str) -> usize {
    let mental = dir.path().join(".mental");
    let read = |file: &str| fs::read_to_string(mental.join(file)).expect("the build wrote it");
    let files = ModelFiles(
        (FILES.iter())
            .map(|&file| (file.to_owned(), read(file)))
            .collect(),
    );
    let program = load(&files).expect("the build's model loads");
    let run = from_json(&read(&witness[".mental/".len()..])).expect("the witness reads");
    let mut config = initial(&program);
    let mut count = 0;
    for choice in &run.schedule {
        count += usize::from(is_preemption(&config, choice));
        match fire(&program, &config, choice) {
            Fired::Next(next, _) => config = next,
            Fired::End(..) => break,
        }
    }
    count
}

#[test]
fn test_r6_search_finds_both_races() {
    let Some(venv) = environment() else {
        return;
    };
    let _turn = SEARCHING.lock().unwrap_or_else(PoisonError::into_inner);
    let dir = built(&venv, &[], |_| ());

    let stdout = searched(&dir, 1);

    let found = violations(&stdout);
    insta::assert_snapshot!(listed(&found), @"
    illegal write status DONE->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status DONE->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status DONE->PENDING by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status DONE->PENDING by app-tasks-requeue-stuck-write-receiver-report-status
    illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    illegal write status FAILED->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status FAILED->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status FAILED->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    illegal write status PENDING->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status PENDING->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    ");
    let (_, race) = (found.iter())
        .find(|(violation, _)| *violation == CLAIM_RACE)
        .expect("search finds the claim race");
    assert_eq!(preemptions(&dir, race), 1, "{race}");
    let replayed = mentalvm(dir.path(), &["replay", race]);
    assert!(replayed.status.success(), "{replayed:?}");
    insta::assert_snapshot!(String::from_utf8(replayed.stdout).unwrap(), @"
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 data false a1 api create-report condition-req-end-req-start-days-366: app-api-create-report-condition-req-end-req-start-days-366 false <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-query-filter-by-one-or-none: read report none <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     4 data false a1 api create-report condition-existing: app-api-create-report-condition-existing false <- order 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     5 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 4  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     6 return a1 api create-report callee-s-commit <- order 5  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     7 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 6  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     8 return a1 api create-report callee-generate-report-delay <- order 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     9 move a1 api create-report callee-generate-report-delay: send m2 to entry-task-app-tasks-generate-report r1; end <- order 8  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
    10 deliver m2 a2 worker generate-report: start m2 r1 <- send->receive 9  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
    11 redeliver m2: redeliver m2 as m3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation not shown; move not shown]
    12 move a2 worker generate-report callee-s-get: read report r1 status=PENDING <- order 10, write->read 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    13 deliver m3 a3 worker generate-report: start m3 r1 <- send->receive 11  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
    14 move a3 worker generate-report callee-s-get: read report r1 status=PENDING <- order 13, write->read 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    15 data false a3 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 14  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    16 move a3 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 15  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    17 move a3 worker generate-report callee-s-commit-0: commit r1 status PENDING->RUNNING; turn r1 <- order 16, read->overwrite 12, write->write 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    18 move a3 worker generate-report callee-s-query-filter-order-by-offset-limit-all: read order none <- order 17  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-1|callee-s-commit-2]
    19 data true a3 worker generate-report condition-not-orders: app-tasks-generate-report-condition-not-orders true <- order 18  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-1|callee-s-commit-2]
    20 data false a2 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 12  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    21 move a3 worker generate-report callee-s3-put-object: call, waits <- order 19  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-1|callee-s-commit-2]
    22 move a2 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 20  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    23 move a2 worker generate-report callee-s-commit-0: illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0 <- order 22  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    23 of 23 choices matched
    the run ends in illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    ");
}

#[test]
fn test_r6_claim_fix_leaves_only_the_lost_update() {
    let Some(venv) = environment() else {
        return;
    };
    let _turn = SEARCHING.lock().unwrap_or_else(PoisonError::into_inner);
    let original = built(&venv, &[], |_| ());
    let stdout = searched(&original, 1);
    let claims: Vec<&str> = (violations(&stdout).into_iter())
        .filter(|(violation, _)| violation.ends_with("-status-0"))
        .map(|(_, witness)| witness)
        .collect();
    assert!(!claims.is_empty(), "{stdout}");
    let fixed = built(&venv, &[CLAIM], |_| ());

    for claim in claims {
        let witness = original.path().join(claim);
        let replayed = mentalvm(fixed.path(), &["replay", witness.to_str().unwrap()]);

        assert_eq!(replayed.status.code(), Some(1), "{replayed:?}");
        let stdout = String::from_utf8(replayed.stdout).unwrap();
        let waits = (stdout.lines())
            .find(|line| line.contains(" generate-report callee-s-get: waits for "))
            .and_then(|line| line.split_whitespace().next())
            .expect("the second activation waits for the claim's lock");
        let waits: usize = waits.parse().expect("a trace line starts with its choice");
        let first = (stdout.lines()).find(|line| line.starts_with("choice "));
        assert_eq!(
            first,
            Some(format!("choice {} infeasible", waits + 1).as_str()),
            "{claim}: {stdout}"
        );
    }
    let stdout = searched(&fixed, 1);
    let found = violations(&stdout);
    assert!(
        (found.iter()).all(|(violation, _)| !violation.ends_with("-status-0")),
        "{stdout}"
    );
    insta::assert_snapshot!(listed(&found), @"
    illegal write status DONE->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status DONE->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status DONE->PENDING by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status DONE->PENDING by app-tasks-requeue-stuck-write-receiver-report-status
    illegal write status FAILED->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status FAILED->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    illegal write status PENDING->DONE by app-tasks-generate-report-write-receiver-report-status-2
    illegal write status PENDING->FAILED by app-tasks-generate-report-write-receiver-report-status-1
    ");
}

#[test]
fn test_r6_both_fixes_are_clean() {
    let Some(venv) = environment() else {
        return;
    };
    let _turn = SEARCHING.lock().unwrap_or_else(PoisonError::into_inner);
    let dir = built(&venv, &[CLAIM, REQUEUE, RECHECK], answered_after_the_fixes);

    let stdout = searched(&dir, 0);

    let bounds = "bounds: --requests 1 --schedule-firings 1 --commands 0 \
                  --activations-per-port 2 --duplicates 1 --preemptions 1 --turns 1 --retries 1 ";
    assert!(stdout.starts_with(bounds), "{stdout}");
    assert!(stdout.ends_with("\nnone within these bounds\n"), "{stdout}");
}

#[test]
fn test_r7_claim_race_shows_at_the_goal_level() {
    let Some(venv) = environment() else {
        return;
    };
    let _turn = SEARCHING.lock().unwrap_or_else(PoisonError::into_inner);
    let dir = built(&venv, &[], |_| ());
    let stdout = searched(&dir, 1);
    let claims: Vec<(&str, &str)> = (violations(&stdout).into_iter())
        .filter(|(violation, _)| violation.ends_with("-status-0"))
        .collect();
    assert_eq!(claims.len(), 3, "{stdout}");

    for (violation, witness) in claims {
        let replayed = mentalvm(dir.path(), &["replay", witness, "--level", "goal"]);

        assert_eq!(replayed.status.code(), Some(1), "{replayed:?}");
        let folded = String::from_utf8(replayed.stdout).unwrap();
        let transition = (violation.strip_prefix("illegal write "))
            .and_then(|rest| rest.split_once(" by "))
            .map(|(transition, _)| transition)
            .expect("an illegal write names its transition");
        assert!(
            [
                "status DONE->RUNNING",
                "status RUNNING->RUNNING",
                "status FAILED->RUNNING"
            ]
            .contains(&transition),
            "{violation}"
        );
        let mut lines = folded.lines();
        let goal = lines.next().unwrap_or_default();
        assert!(
            goal.starts_with(
                r#"goal g1 client-api-create-report "Request a report": deliveries: 2; "#
            ) && goal.ends_with(&format!(", {transition}")),
            "{folded}"
        );
        let breach = lines.next().unwrap_or_default();
        assert!(
            breach.starts_with("  step ")
                && breach.contains(&format!(
                    " fails the run check: {transition} is in no outcome class "
                )),
            "{folded}"
        );
        let moves: Vec<&str> = lines.filter(|line| line.starts_with("    move ")).collect();
        let stored: Vec<&&str> = (moves.iter())
            .filter(|line| {
                line.starts_with("    move a1.")
                    && line.contains(r#" callee-s-commit "Store a new pending report": "#)
            })
            .collect();
        assert!(
            matches!(stored[..], [one] if one.contains("; status none->PENDING")),
            "{folded}"
        );
        let claims: Vec<&&str> = (moves.iter())
            .filter(|line| {
                line.contains(r#" callee-s-commit-0 "Claim a pending report as running": "#)
            })
            .collect();
        let breaking = (claims.iter())
            .position(|claim| claim.contains(&format!("; {transition} <- ")))
            .unwrap_or_else(|| panic!("no claim makes {transition}: {folded}"));
        assert!(
            (claims.iter().enumerate())
                .any(|(at, claim)| at != breaking && claim.contains(" read->overwrite ")),
            "{folded}"
        );
    }
    let checked = mentalvm(dir.path(), &["check"]);
    let stdout = String::from_utf8(checked.stdout).unwrap();
    assert_eq!(checked.status.code(), Some(0), "{stdout}");
    assert!(stdout.ends_with("\nthe map check passes\n"), "{stdout}");
}
