//! The `mentalvm` binary as a user runs it in a project's root: its
//! commands, exit codes and output, and the run files it writes in
//! `.mental/runs/`.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod project;

use std::collections::BTreeMap;
use std::fs::{self, File, Permissions};
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use clap::Parser;
use insta_cmd::assert_cmd_snapshot;
use mentalvm::{
    Bounds, Cli, OutcomeKind, RunFile, RunResult, Status, Violation, execute, from_json, to_json,
    witness_file_name,
};
use project::{mentalvm, project, ran};
use tempfile::TempDir;

/// The file in `.mental/runs/` whose lock one `mentalvm` holds while it
/// writes there.
const LOCK: &str = ".lock";

/// The names in `.mental/runs/` but the lock `mentalvm` keeps there, in
/// order.
fn runs(dir: &Path) -> Vec<String> {
    let read = fs::read_dir(dir.join(".mental/runs")).expect("the search made `.mental/runs/`");
    let mut names: Vec<String> = read
        .map(|entry| {
            let name = entry.expect("`.mental/runs/` reads").file_name();
            name.into_string().expect("a run file's name is UTF-8")
        })
        .filter(|name| name != LOCK)
        .collect();
    names.sort();
    names
}

/// `.mental/runs/` and the names in it after a search, each witness the
/// search wrote first.
fn searched(dir: &Path) -> Vec<String> {
    assert_eq!(ran(dir, &["search"]).status.code(), Some(1));
    runs(dir)
}

/// `command`'s exit status and stderr once it ends, its stdout dropped;
/// the test fails if it runs past 30 seconds, as a `mentalvm` that waits
/// on a FIFO or a lock would, instead of hanging.
fn in_time(mut command: Command) -> Output {
    let mut child = (command.stdout(Stdio::null()).stderr(Stdio::piped()))
        .spawn()
        .expect("the built mentalvm runs");
    let deadline = Instant::now() + Duration::from_secs(30);
    while child.try_wait().expect("the child is waited on").is_none() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    let ended = child.try_wait().expect("the child is waited on").is_some();
    if !ended {
        child.kill().expect("a running child can be killed");
    }
    let output = child.wait_with_output().expect("the child is waited on");
    assert!(ended, "mentalvm hung: {output:?}");
    output
}

/// A run file of `result` with no choices.
fn run_file(result: RunResult) -> String {
    to_json(&RunFile {
        model: "0".repeat(64),
        bounds: Bounds::acceptance(),
        binding: BTreeMap::new(),
        schedule: Vec::new(),
        result,
    })
}

/// A deadlock: no corpus model's search on the claim finds one.
fn deadlock() -> Violation {
    Violation {
        kind: OutcomeKind::Deadlock,
        var: None,
        from: None,
        to: None,
        by: None,
    }
}

#[test]
fn help_names_the_four_commands_and_search_s_bounds() {
    let dir = TempDir::new().unwrap();

    assert_cmd_snapshot!(mentalvm(dir.path(), &["--help"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    Runs the model `mentalc build` wrote

    Usage: mentalvm <COMMAND>

    Commands:
      run     Follow a stored run, then the first choice the bounds offer each time, until the run ends; writes it to `.mental/runs/run.json`
      search  Search every ordering within the bounds for a violation; writes each violation's witness to `.mental/runs/`
      replay  Give each choice of a stored run its verdict on the current model
      check   Check that each class holds every transition its steps make, in each run where an actor sends only when every goal is at rest; lists the classes no run reached
      help    Print this message or the help of the given subcommand(s)

    Options:
      -h, --help     Print help
      -V, --version  Print version

    ----- stderr -----
    ");
    assert_cmd_snapshot!(mentalvm(dir.path(), &["search", "--help"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    Search every ordering within the bounds for a violation; writes each violation's witness to `.mental/runs/`

    Usage: mentalvm search [OPTIONS]

    Options:
          --requests <REQUESTS>
              A client's sends [default: 1]
          --schedule-firings <SCHEDULE_FIRINGS>
              A clock's sends [default: 1]
          --commands <COMMANDS>
              An operator's sends [default: 0]
          --activations-per-port <ACTIVATIONS_PER_PORT>
              The activations of one port alive at once [default: 2]
          --duplicates <DUPLICATES>
              Redeliveries, of all messages together [default: 1]
          --preemptions <PREEMPTIONS>
              Choices that switch away from an activation that could step on [default: 1]
          --turns <TURNS>
              An activation's turns of one loop that does not turn once per row [default: 1]
          --retries <RETRIES>
              The sends back to its own port in a message's line of senders [default: 1]
          --max-depth <MAX_DEPTH>
              The choices on one path [default: 10000]
          --max-configurations <MAX_CONFIGURATIONS>
              The configurations explored [default: 1000000]
          --max-rounds <MAX_ROUNDS>
              The minimizer's rounds over one witness [default: 100]
      -h, --help
              Print help

    ----- stderr -----
    ");
}

/// F17: the map check of a model whose classes hold every transition its
/// runs make passes, and writes no run.
#[test]
fn check_on_a_correct_model_exits_0_with_its_bounds() {
    let project = project("correct/claim-locked");

    assert_cmd_snapshot!(mentalvm(project.path(), &["check"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    bounds: --max-depth 10000 --max-configurations 1000000; fixed: one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest
    the map check passes

    ----- stderr -----
    ");
    assert!(!project.path().join(".mental/runs").exists());
}

/// F17: the model gap ends every run that would finish a report, so the map
/// check lists the outcome classes and moves past it as unreached, and
/// leaves the gap itself to `search`.
#[test]
fn check_lists_the_classes_no_run_reached() {
    let project = project("bug/model-gap");

    assert_cmd_snapshot!(mentalvm(project.path(), &["check"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    bounds: --max-depth 10000 --max-configurations 1000000; fixed: one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest
    no run reached reports/level:outcome/class:report-status-done
    no run reached reports/level:outcome/class:report-status-failed
    no run reached reports/worker/beh:generate-report/move:callee-s-commit-0
    no run reached reports/worker/beh:generate-report/move:callee-s-commit-1
    no run reached reports/worker/beh:generate-report/move:callee-s-commit-2
    the map check passes

    ----- stderr -----
    ");
}

/// F17: the client's goal class no longer holds the worker's claim,
/// `PENDING->RUNNING`, so the first run that claims a report breaks the
/// map at the goal level, and shows at that level.
#[test]
fn check_on_a_class_missing_a_transition_exits_1_with_the_run_at_that_level() {
    let project = project("correct/claim-locked");
    let path = project.path().join(".mental/model/step_class.jsonl");
    let claim = ",{\"var\":\"reports/db/store:report/var:status\",\"from\":{\"member\":\
                 {\"module\":\"app.models\",\"name\":\"ReportStatus.PENDING\"}},\"to\":\
                 {\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.RUNNING\"}}}";
    let text = fs::read_to_string(&path).unwrap();
    let edited: Vec<String> = (text.lines())
        .map(|line| {
            if line.contains("\"id\":\"reports/level:goal/class:client-api-create-report\"") {
                assert!(line.contains(claim), "{line}");
                line.replacen(claim, "", 1)
            } else {
                line.to_owned()
            }
        })
        .collect();
    fs::write(&path, edited.join("\n") + "\n").unwrap();

    assert_cmd_snapshot!(mentalvm(project.path(), &["check"]), @r#"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --max-depth 10000 --max-configurations 1000000; fixed: one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest
    goal g1 client-api-create-report: deliveries: 1; status none->PENDING, status PENDING->RUNNING
      step 9 fails the run check: status PENDING->RUNNING is in no goal class it can belong to, such as client-api-create-report
      activation a1 api-create-report-callee-s-commit: deliveries: 1; status none->PENDING
        move a1.1 not shown: deliveries: 1
        move a1.2 callee-s-commit "Store a new pending report": deliveries: 1; status none->PENDING <- order 1
        move a1.3 not shown: deliveries: 1 <- order 3
      activation a2 worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2: deliveries: 1; status PENDING->RUNNING <- send->receive 4, write->read 3, write->write 3
        move a2.1 not shown: deliveries: 1 <- send->receive 4
        move a2.2 callee-s-commit-0 "Claim a pending report as running": deliveries: 1; status PENDING->RUNNING <- order 5, write->read 3, write->write 3
    the map check fails at the goal level: the classes `mentalc build` cut miss a transition this run makes; run `mentalc build` again, and if the check still fails, report it as a mentalc bug with the model

    ----- stderr -----
    "#);
}

/// `piece` cut from each place it stands in the model file `file` of
/// `project`.
fn cut(project: &Path, file: &str, piece: &str) {
    let path = project.join(".mental/model").join(file);
    let text = fs::read_to_string(&path).expect("the model file reads");
    assert!(text.contains(piece), "{file} holds {piece}");
    fs::write(&path, text.replace(piece, "")).expect("the model file can be written");
}

/// F17: with `RUNNING->DONE` gone from the machine and from every class, a
/// finished report is an illegal write; the map check fails on its
/// transition, which no class holds, and points at `mentalvm search`, not
/// at `mentalc`.
#[test]
fn check_on_an_illegal_write_points_at_search() {
    let project = project("correct/claim-locked");
    let (running, done) = (
        "{\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.RUNNING\"}}",
        "{\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.DONE\"}}",
    );
    let by = "reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-2";
    let status = "reports/db/store:report/var:status";
    let transition = format!(",{{\"from\":{running},\"to\":{done},\"by\":\"{by}\"}}");
    let change = format!(",{{\"var\":\"{status}\",\"from\":{running},\"to\":{done}}}");
    cut(project.path(), "machine.jsonl", &transition);
    cut(project.path(), "step_class.jsonl", &change);

    let output = mentalvm(project.path(), &["check"]).output().unwrap();

    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(1), "{stdout}");
    insta::assert_snapshot!(stdout.lines().last().unwrap(), @"the map check fails at the outcome level: the run ends in an illegal write, a transition its machine allows nowhere; run `mentalvm search` for its minimized witness, then fix the write or the machine");
}

/// A hard cap that ends the map check is never reported as a pass.
#[test]
fn check_reaching_a_hard_cap_says_bound_exceeded_and_exits_1() {
    let project = project("correct/claim-locked");

    assert_cmd_snapshot!(
        mentalvm(project.path(), &["check", "--max-configurations", "5"]),
        @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --max-depth 10000 --max-configurations 5; fixed: one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest
    bound exceeded: configurations, at --max-configurations 5; raise it to search further

    ----- stderr -----
    "
    );
    assert_cmd_snapshot!(mentalvm(project.path(), &["check", "--max-depth", "3"]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --max-depth 3 --max-configurations 1000000; fixed: one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest
    bound exceeded: depth, at --max-depth 3; raise it to search further

    ----- stderr -----
    ");
}

#[test]
fn a_command_mentalvm_cannot_parse_exits_2() {
    let project = project("bug/claim");

    assert_cmd_snapshot!(mentalvm(project.path(), &["search", "--requests", "many"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: invalid value 'many' for '--requests <REQUESTS>': invalid digit found in string

    For more information, try '--help'.
    ");
}

#[test]
fn cli_without_a_model_says_to_build_first() {
    let dir = TempDir::new().unwrap();

    assert_cmd_snapshot!(mentalvm(dir.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: there is no model in .mental/model/; run `mentalc build` in the project's root, then run mentalvm there
    ");
    for args in [&["run"][..], &["replay", "run.json"]] {
        let output = ran(dir.path(), args);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(stderr.contains("run `mentalc build`"), "{stderr}");
    }
}

/// F6: each model `load` refuses, refused with the file, the place and the
/// fix.
#[test]
fn search_on_a_model_load_refuses_exits_2_naming_the_file_and_the_fix() {
    let edit = |file: &str, change: &dyn Fn(String) -> String| {
        let project = project("bug/claim");
        let path = project.path().join(".mental").join(file);
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, change(text)).unwrap();
        project
    };
    let replaced = |from: &'static str, to: &'static str| {
        move |text: String| {
            assert!(text.contains(from), "{from}");
            text.replacen(from, to, 1)
        }
    };

    let cut = edit("model/effect.jsonl", &|text| {
        let second = text.find('\n').unwrap() + 1;
        text[..second + 40].to_owned()
    });
    assert_cmd_snapshot!(mentalvm(cut.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/effect.jsonl, line 2: the line is cut off: the file does not end with a newline; run `mentalc build` to write the model again
    ");
    let older = edit("model/format.json", &|_| "{\"version\":5}\n".to_owned());
    assert_cmd_snapshot!(mentalvm(older.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/format.json, line 1, field `version`: the model is in format version 5, and mentalvm reads version 7; run `mentalc build` to write the model again
    ");
    let unwired = edit(
        "model/wire.jsonl",
        &replaced(
            "\"to\":\"reports/worker/port:generate-report\"",
            "\"to\":\"reports/worker/port:gone\"",
        ),
    );
    assert_cmd_snapshot!(mentalvm(unwired.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/wire.jsonl, line 1, field `to`: `reports/worker/port:gone` is not a provided port in model/port.jsonl; run `mentalc build` to write the model again
    ");
    let serializable = edit(
        "model/move.jsonl",
        &replaced("\"level\":\"read-committed\"", "\"level\":\"serializable\""),
    );
    assert_cmd_snapshot!(mentalvm(serializable.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/move.jsonl, line 1, field `evidence`: the move `reports/api/beh:create-report/move:callee-s-commit` runs at isolation level serializable, by default (rule `postgres/rule:setting-isolation-level`), and mentalvm models read-committed only; set the isolation level to READ COMMITTED, then run `mentalc build`
    ");
    let failed = edit("diagnostics.jsonl", &|_| {
        "{\"id\":\"reports/worker/beh:generate-report\",\"code\":\"reference-missing\",\
         \"message\":\"the behavior names a node it does not have\"}\n"
            .to_owned()
    });
    assert_cmd_snapshot!(mentalvm(failed.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/diagnostics.jsonl, line 1, field `code`: the build reported the error `reference-missing`: the behavior names a node it does not have; fix the errors `mentalc build` reports first, then run it again
    ");
    let missing = project("bug/claim");
    fs::remove_file(missing.path().join(".mental/model/move.jsonl")).unwrap();
    assert_cmd_snapshot!(mentalvm(missing.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/move.jsonl: the file is missing; run `mentalc build` to write the model again
    ");
}

/// F13: a ladder whose class names a move the model lacks, or that leaves
/// out a move a path reaches, refused with the file, the place and the fix.
#[test]
fn search_on_a_dangling_ladder_exits_2_naming_the_file_and_the_fix() {
    let edit = |from: &str, to: &str| {
        let project = project("bug/claim");
        let path = project.path().join(".mental/model/step_class.jsonl");
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains(from), "{from}");
        fs::write(&path, text.replacen(from, to, 1)).unwrap();
        project
    };
    let commit = "\"children\":[\"reports/api/beh:create-report/move:callee-s-commit\"]";

    let dangling = edit(
        commit,
        "\"children\":[\"reports/api/beh:create-report/move:gone\"]",
    );
    let left_out = edit(&format!(",{commit}"), "");

    assert_cmd_snapshot!(mentalvm(dangling.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/step_class.jsonl, line 1, field `children`: `reports/api/beh:create-report/move:gone` is not a move of the class's port in model/move.jsonl; run `mentalc build` to write the model again
    ");
    assert_cmd_snapshot!(mentalvm(left_out.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/level.jsonl, line 3, field `support`: the move `reports/api/beh:create-report/move:callee-s-commit` closes at a node a path from its behavior's start reaches, and neither an activation class in model/step_class.jsonl nor the move level's support names it; run `mentalc build` to write the model again
    ");
}

#[test]
fn search_on_a_model_file_that_is_not_utf8_exits_2_naming_it() {
    let project = project("bug/claim");
    fs::write(project.path().join(".mental/model/move.jsonl"), [0xff]).unwrap();

    assert_cmd_snapshot!(mentalvm(project.path(), &["search"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: cannot read .mental/model/move.jsonl; run `mentalc build` to write it again: stream did not contain valid UTF-8
    ");
}

#[test]
fn search_finds_the_claim_race_within_the_acceptance_bounds_and_writes_its_witnesses() {
    let project = project("bug/claim");

    assert_cmd_snapshot!(mentalvm(project.path(), &["search"]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --requests 1 --schedule-firings 1 --commands 0 --activations-per-port 2 --duplicates 1 --preemptions 1 --turns 1 --retries 1 --max-depth 10000 --max-configurations 1000000 --max-rounds 100
    explored 224 configurations and 364 transitions, at most 25 choices deep
    illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 19 choices, .mental/runs/illegal-write--status--done--running--app-tasks-generate-report-write-receiver-report-status-0--3a6a961e851e3b1d.json
    illegal write status FAILED->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 20 choices, .mental/runs/illegal-write--status--failed--running--app-tasks-generate-report-write-receiver-report-status-0--24ce8ffab08c083e.json
    illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 16 choices, .mental/runs/illegal-write--status--running--running--app-tasks-generate-report-write-receiver-report-status-0--7a86c7dd98a12592.json

    ----- stderr -----
    ");
    insta::assert_debug_snapshot!(runs(project.path()), @r#"
    [
        "illegal-write--status--done--running--app-tasks-generate-report-write-receiver-report-status-0--3a6a961e851e3b1d.json",
        "illegal-write--status--failed--running--app-tasks-generate-report-write-receiver-report-status-0--24ce8ffab08c083e.json",
        "illegal-write--status--running--running--app-tasks-generate-report-write-receiver-report-status-0--7a86c7dd98a12592.json",
    ]
    "#);
}

#[test]
fn search_with_no_preemption_prints_its_bounds() {
    let project = project("bug/claim");

    assert_cmd_snapshot!(mentalvm(project.path(), &["search", "--preemptions", "0"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
    bounds: --requests 1 --schedule-firings 1 --commands 0 --activations-per-port 2 --duplicates 1 --preemptions 0 --turns 1 --retries 1 --max-depth 10000 --max-configurations 1000000 --max-rounds 100
    explored 75 configurations and 109 transitions, at most 25 choices deep
    none within these bounds

    ----- stderr -----
    ");
    assert_eq!(runs(project.path()), Vec::<String>::new());
}

/// A hard cap that ends the search is never reported clean.
#[test]
fn search_ended_by_a_hard_cap_says_bound_exceeded_and_exits_1() {
    let project = project("correct/claim-locked");

    assert_cmd_snapshot!(
        mentalvm(project.path(), &["search", "--max-configurations", "50"]),
        @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --requests 1 --schedule-firings 1 --commands 0 --activations-per-port 2 --duplicates 1 --preemptions 1 --turns 1 --retries 1 --max-depth 10000 --max-configurations 50 --max-rounds 100
    explored 50 configurations and 73 transitions, at most 19 choices deep
    bound exceeded: configurations, at --max-configurations 50; raise it to search further

    ----- stderr -----
    "
    );
    assert_cmd_snapshot!(mentalvm(project.path(), &["search", "--max-depth", "5"]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --requests 1 --schedule-firings 1 --commands 0 --activations-per-port 2 --duplicates 1 --preemptions 1 --turns 1 --retries 1 --max-depth 5 --max-configurations 1000000 --max-rounds 100
    explored 6 configurations and 5 transitions, at most 5 choices deep
    bound exceeded: depth, at --max-depth 5; raise it to search further

    ----- stderr -----
    ");
}

#[test]
fn search_whose_minimizer_hits_its_round_cap_says_the_witness_is_not_minimal() {
    let project = project("bug/claim");

    assert_cmd_snapshot!(mentalvm(project.path(), &["search", "--max-rounds", "0"]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    bounds: --requests 1 --schedule-firings 1 --commands 0 --activations-per-port 2 --duplicates 1 --preemptions 1 --turns 1 --retries 1 --max-depth 10000 --max-configurations 1000000 --max-rounds 0
    explored 224 configurations and 364 transitions, at most 25 choices deep
    illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 19 choices, .mental/runs/illegal-write--status--done--running--app-tasks-generate-report-write-receiver-report-status-0--3a6a961e851e3b1d.json
    illegal write status FAILED->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 20 choices, .mental/runs/illegal-write--status--failed--running--app-tasks-generate-report-write-receiver-report-status-0--24ce8ffab08c083e.json
    illegal write status RUNNING->RUNNING by app-tasks-generate-report-write-receiver-report-status-0: 16 choices, .mental/runs/illegal-write--status--running--running--app-tasks-generate-report-write-receiver-report-status-0--7a86c7dd98a12592.json
    witness not minimal: minimizer round cap, raise --max-rounds

    ----- stderr -----
    ");
}

/// A witness of the last search is a run file of a violation under that
/// violation's file name; nothing else in `.mental/runs/` is removed.
#[test]
fn search_replaces_the_witnesses_of_the_last_search() {
    let project = project("bug/claim");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(runs_dir.join("folder.json")).unwrap();
    let stale = witness_file_name(&deadlock());
    fs::write(
        runs_dir.join(&stale),
        run_file(RunResult::Violation(deadlock())),
    )
    .unwrap();
    fs::write(
        runs_dir.join("mine.json"),
        run_file(RunResult::Violation(deadlock())),
    )
    .unwrap();
    fs::write(runs_dir.join("run.json"), run_file(RunResult::Normal)).unwrap();
    fs::write(runs_dir.join("notes.json"), "not a run file\n").unwrap();
    fs::write(runs_dir.join("bytes.json"), [0xff, 0xfe]).unwrap();

    let after = searched(project.path());

    assert!(!after.contains(&stale), "{after:?}");
    for kept in [
        "bytes.json",
        "folder.json",
        "mine.json",
        "notes.json",
        "run.json",
    ] {
        assert!(after.contains(&kept.to_owned()), "{kept}: {after:?}");
    }
    assert_eq!(after.len(), 5 + 3, "{after:?}");
}

/// A model hash an older mentalvm wrote: 16 digits of FNV-1a.
const OLD_MODEL: &str = "0123456789abcdef";

/// `text`, a run file, with the model hash an older mentalvm wrote.
fn aged(text: &str) -> String {
    let mut run = from_json(text).expect("search writes run files that read back");
    OLD_MODEL.clone_into(&mut run.model);
    to_json(&run)
}

/// `name`, a witness's file name, with 16 other digits for its hash, as an
/// older mentalvm named it.
fn aged_name(name: &str) -> String {
    format!("{}{OLD_MODEL}.json", &name[..name.len() - 21])
}

#[test]
fn replay_refuses_a_run_file_an_older_mentalvm_wrote() {
    let project = project("bug/claim");
    let witness = searched(project.path()).remove(0);
    let file = project.path().join(".mental/runs").join(&witness);
    fs::write(&file, aged(&fs::read_to_string(&file).unwrap())).unwrap();

    let path = format!(".mental/runs/{witness}");
    for command in ["replay", "run"] {
        let output = ran(project.path(), &[command, &path]);

        assert_eq!(output.status.code(), Some(2), "{command}");
        let stderr = String::from_utf8(output.stderr).unwrap();
        let problem = "line 2, column 29: the model hash `0123456789abcdef` is not 64 hex digits: the \
                       file was written by an older mentalvm";
        assert!(stderr.contains(problem), "{command}: {stderr}");
        let fix = "write the run file again with `mentalvm search` or `mentalvm run`";
        assert!(stderr.contains(fix), "{command}: {stderr}");
    }
}

/// A witness an older mentalvm wrote is a witness of the last search too:
/// the next search removes it.
#[test]
fn search_removes_witnesses_an_older_mentalvm_wrote() {
    let project = project("bug/claim");
    let runs_dir = project.path().join(".mental/runs");
    let witnesses = searched(project.path());
    for witness in &witnesses {
        let text = fs::read_to_string(runs_dir.join(witness)).unwrap();
        fs::write(runs_dir.join(aged_name(witness)), aged(&text)).unwrap();
        fs::remove_file(runs_dir.join(witness)).unwrap();
    }

    assert_eq!(searched(project.path()), witnesses);
}

/// An old run file that is no witness stays: a run of `mentalvm run`, an
/// old run that ended normally under a witness's name, and a violation
/// under a name no violation gives.
#[test]
fn search_keeps_old_run_files_that_are_not_witnesses() {
    let project = project("bug/claim");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let normal = aged(&run_file(RunResult::Normal));
    let witness_like = aged_name(&witness_file_name(&deadlock()));
    let kept = [
        ("run.json", normal.clone()),
        (witness_like.as_str(), normal),
        (
            "keep--0123456789abcdef.json",
            aged(&run_file(RunResult::Violation(deadlock()))),
        ),
    ];
    for (name, text) in &kept {
        fs::write(runs_dir.join(name), text).unwrap();
    }

    let after = searched(project.path());

    for (name, _) in kept {
        assert!(after.contains(&name.to_owned()), "{name}: {after:?}");
    }
    assert_eq!(after.len(), 3 + 3, "{after:?}");
}

/// A search removes only regular files: a link named like a witness of
/// the last search stays, and so does what it points to.
#[cfg(unix)]
#[test]
fn search_leaves_a_link_named_like_a_witness() {
    let project = project("bug/claim");
    let first = searched(project.path()).remove(0);
    let runs_dir = project.path().join(".mental/runs");
    let target = project.path().join("kept.json");
    fs::rename(runs_dir.join(&first), &target).unwrap();
    std::os::unix::fs::symlink(&target, runs_dir.join(&first)).unwrap();

    let output = ran(project.path(), &["search", "--preemptions", "0"]);

    assert_eq!(output.status.code(), Some(0));
    assert_eq!(runs(project.path()), [first]);
    assert!(target.is_file());
}

/// A search never opens a FIFO in `.mental/runs/`, which would wait for a
/// writer forever.
#[cfg(unix)]
#[test]
fn search_passes_over_a_fifo_in_the_runs_folder() {
    let project = project("correct/claim-locked");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let made = Command::new("mkfifo")
        .arg(runs_dir.join("pipe.json"))
        .status()
        .unwrap();
    assert!(made.success());

    let search = in_time(mentalvm(project.path(), &["search"]));

    assert_eq!(search.status.code(), Some(0));
    assert_eq!(runs(project.path()), ["pipe.json"]);
}

/// A search killed while it wrote a witness leaves its temporary file; the
/// next search removes it, and only a regular file of the names a search
/// gives its temporary files.
#[test]
fn search_removes_the_temporary_file_a_killed_search_left() {
    let project = project("correct/claim-locked");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(runs_dir.join(".write-2.tmp")).unwrap();
    fs::write(runs_dir.join(".write-1.tmp"), "{\"model\"").unwrap();
    fs::write(runs_dir.join(".write-mine.tmp"), "").unwrap();

    let output = ran(project.path(), &["search"]);

    assert_eq!(output.status.code(), Some(0));
    assert_eq!(runs(project.path()), [".write-2.tmp", ".write-mine.tmp"]);
    assert!(runs_dir.join(LOCK).is_file());
}

/// One `mentalvm` writes `.mental/runs/` at a time: a search or a run that
/// finds the lock held exits 2 and leaves the folder as it was.
#[test]
fn search_or_run_while_another_mentalvm_writes_exits_2_and_changes_nothing() {
    let project = project("bug/claim");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(&runs_dir).unwrap();
    fs::write(runs_dir.join(".write-1.tmp"), "").unwrap();
    let held = File::create(runs_dir.join(LOCK)).unwrap();
    held.lock().unwrap();

    let search = in_time(mentalvm(project.path(), &["search"]));
    let run = in_time(mentalvm(project.path(), &["run"]));

    assert_eq!(
        (search.status.code(), run.status.code()),
        (Some(2), Some(2))
    );
    insta::assert_snapshot!(String::from_utf8(search.stderr).unwrap(), @"error: another mentalvm is writing .mental/runs/; wait for it to finish, then run mentalvm again");
    insta::assert_snapshot!(String::from_utf8(run.stderr).unwrap(), @"error: another mentalvm is writing .mental/runs/; wait for it to finish, then run mentalvm again");
    assert_eq!(runs(project.path()), [".write-1.tmp"]);
}

/// F12: a temporary file a search cannot remove stops it before it writes.
#[test]
fn search_that_cannot_remove_a_temporary_file_exits_2_naming_it() {
    let project = project("correct/claim-locked");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(&runs_dir).unwrap();
    fs::write(runs_dir.join(".write-1.tmp"), "").unwrap();
    fs::write(runs_dir.join(LOCK), "").unwrap();
    fs::set_permissions(&runs_dir, Permissions::from_mode(0o555)).unwrap();

    let output = ran(project.path(), &["search"]);

    fs::set_permissions(&runs_dir, Permissions::from_mode(0o755)).unwrap();
    assert_eq!(output.status.code(), Some(2));
    insta::assert_snapshot!(String::from_utf8(output.stderr).unwrap(), @"error: cannot write .mental/runs/.write-1.tmp; make .mental/runs/ writable, then run mentalvm again: Permission denied (os error 13)");
}

/// F12: a search that cannot write its witnesses changes nothing in
/// `.mental/runs/` and leaves no temporary file there. The empty folder
/// stops it at the lock; the one a search used before, at the witness.
#[test]
fn search_into_a_read_only_runs_folder_exits_2_and_leaves_it_as_it_was() {
    let empty = project("bug/claim");
    let stale = project("bug/claim");
    let name = witness_file_name(&deadlock());
    fs::create_dir_all(empty.path().join(".mental/runs")).unwrap();
    fs::create_dir_all(stale.path().join(".mental/runs")).unwrap();
    let witness = run_file(RunResult::Violation(deadlock()));
    fs::write(stale.path().join(".mental/runs").join(&name), witness).unwrap();
    fs::write(stale.path().join(".mental/runs").join(LOCK), "").unwrap();
    let read_only = |dir: &TempDir, mode| {
        fs::set_permissions(
            dir.path().join(".mental/runs"),
            Permissions::from_mode(mode),
        )
        .unwrap();
    };
    read_only(&empty, 0o555);
    read_only(&stale, 0o555);

    let writing = mentalvm(empty.path(), &["search"]).output().unwrap();
    let replacing = mentalvm(stale.path(), &["search"]).output().unwrap();

    read_only(&empty, 0o755);
    read_only(&stale, 0o755);
    assert_eq!(
        (writing.status.code(), replacing.status.code()),
        (Some(2), Some(2))
    );
    insta::assert_snapshot!(String::from_utf8(writing.stderr).unwrap(), @"error: cannot write .mental/runs/.lock; make .mental/runs/ writable, then run mentalvm again: Permission denied (os error 13)");
    insta::assert_snapshot!(String::from_utf8(replacing.stderr).unwrap(), @"error: cannot write .mental/runs/illegal-write--status--done--running--app-tasks-generate-report-write-receiver-report-status-0--3a6a961e851e3b1d.json; make .mental/runs/ writable, then run mentalvm again: Permission denied (os error 13)");
    assert_eq!(runs(empty.path()), Vec::<String>::new());
    assert_eq!(runs(stale.path()), [name]);
}

/// A witness renamed into place over a folder fails after its temporary
/// file is written: the temporary file is removed, and the last search's
/// witnesses stay, since they are removed only after every write.
#[test]
fn search_that_cannot_rename_a_witness_into_place_exits_2_and_keeps_the_last_witnesses() {
    let project = project("bug/claim");
    let first = searched(project.path()).remove(0);
    let blocked = project.path().join(".mental/runs").join(&first);
    fs::remove_file(&blocked).unwrap();
    fs::create_dir(&blocked).unwrap();
    fs::write(blocked.join("kept"), "").unwrap();

    let output = mentalvm(project.path(), &["search"]).output().unwrap();

    assert_eq!(output.status.code(), Some(2));
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(
        stderr.contains(&format!("cannot write .mental/runs/{first}")),
        "{stderr}"
    );
    let left = runs(project.path());
    assert!(left.iter().all(|name| !name.starts_with('.')), "{left:?}");
    assert!(left.contains(&first), "{left:?}");
    assert_eq!(left.len(), 3, "{left:?}");
}

#[test]
fn replay_or_run_of_a_witness_on_a_changed_model_says_so_and_exits_1() {
    let project = project("bug/claim");
    let witness = searched(project.path()).remove(0);
    let locked = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/corpus/correct/claim-locked/model/effect.jsonl"
    );
    fs::copy(locked, project.path().join(".mental/model/effect.jsonl")).unwrap();

    let path = format!(".mental/runs/{witness}");
    assert_cmd_snapshot!(mentalvm(project.path(), &["replay", &path]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    the model changed since .mental/runs/illegal-write--status--done--running--app-tasks-generate-report-write-receiver-report-status-0--3a6a961e851e3b1d.json was written: its hash was 098d20fc0626f33cd0e6ff7d0718d6d1c4306a08e89b4ab80790cf8af6c97073, it is b825bc830dd3df82d97f73fb3668c0b02cac3241263ef4df859d84347bf04a34 now; the verdicts are on the current model
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     4 move a1 api create-report callee-generate-report-delay: send m2 to entry-task-app-tasks-generate-report r1; end <- order 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     5 deliver m2 a2 worker generate-report: start m2 r1 <- send->receive 4  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
     6 move a2 worker generate-report callee-s-get: lock r1; read report r1 status=PENDING <- order 5, write->read 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     7 redeliver m2: redeliver m2 as m3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation not shown; move not shown]
     8 data false a2 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 6  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     9 move a2 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 8  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    10 deliver m3 a3 worker generate-report: start m3 r1 <- send->receive 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2|worker-generate-report-none; move not shown]
    11 move a3 worker generate-report callee-s-get: waits for r1 locked by a2 <- order 10  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2|worker-generate-report-none; move callee-s-commit-0]
    12 move a2 worker generate-report callee-s-commit-0: commit r1 status PENDING->RUNNING; release r1 <- order 9, write->write 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    choice 12 infeasible
    choice 13 infeasible
    choice 14 infeasible
    choice 15 infeasible
    choice 16 infeasible
    choice 17 infeasible
    choice 18 infeasible
    choice 19 diverged
    11 of 19 choices matched
    the run goes on past its schedule

    ----- stderr -----
    ");
    let followed = ran(project.path(), &["run", &path]);
    assert_eq!(followed.status.code(), Some(1), "a choice not matched");
    let stdout = String::from_utf8(followed.stdout).unwrap();
    assert!(stdout.contains("\nthe run ends normally"), "{stdout}");
}

#[test]
fn replay_of_a_file_that_is_missing_or_not_a_run_file_exits_2_naming_it() {
    let project = project("bug/claim");
    fs::create_dir_all(project.path().join(".mental/runs")).unwrap();
    fs::write(
        project.path().join(".mental/runs/notes.json"),
        "{\"model\":1}\n",
    )
    .unwrap();

    assert_cmd_snapshot!(mentalvm(project.path(), &["replay", "gone.json"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: cannot read the run file gone.json; give the path of a run file `mentalvm search` or `mentalvm run` wrote: No such file or directory (os error 2)
    ");
    assert_cmd_snapshot!(mentalvm(project.path(), &["replay", ".mental/runs/notes.json"]), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/runs/notes.json, line 1, column 10: invalid type: integer `1`, expected a string; write the run file again with `mentalvm search` or `mentalvm run`, or correct it where the message says
    ");
}

/// F15: a clean run of the claim folded to its moves, one line per move
/// instance with the move's name, its activation and its counts.
#[test]
fn replay_level_prints_one_line_per_instance_with_its_name_and_counts() {
    let project = project("bug/claim");
    assert_eq!(ran(project.path(), &["run"]).status.code(), Some(0));

    let args = ["replay", ".mental/runs/run.json", "--level", "move"];
    assert_cmd_snapshot!(mentalvm(project.path(), &args), @r#"
    success: true
    exit_code: 0
    ----- stdout -----
    move a1.1 not shown: deliveries: 1
    move a1.2 callee-s-commit "Store a new pending report": deliveries: 1; status none->PENDING <- order 1
    move a1.3 not shown: deliveries: 1 <- order 3
    move a2.1 not shown: deliveries: 1 <- send->receive 4
    move a2.2 callee-s-commit-0 "Claim a pending report as running": deliveries: 1; status PENDING->RUNNING <- order 5, write->read 3, write->write 3
    move a2.3 callee-s-commit-2 "Mark the report done": deliveries: 1; status RUNNING->DONE <- order 10, read->overwrite 13, write->write 10
    move a3.1 not shown: deliveries: 1 <- send->receive 7
    move a3.2 callee-s-commit-0 "Claim a pending report as running": deliveries: 1 <- order 12, write->read 10
    17 of 17 choices matched
    the run ends normally: no choice is offered

    ----- stderr -----
    "#);
}

#[test]
fn replay_level_the_model_lacks_exits_2_naming_the_levels_it_has() {
    let project = project("bug/claim");
    for file in ["level.jsonl", "step_class.jsonl"] {
        let path = project.path().join(".mental/model").join(file);
        let text = fs::read_to_string(&path).unwrap();
        let kept: Vec<&str> = (text.lines())
            .filter(|line| {
                !line.contains("\"id\":\"reports/level:goal")
                    && !line.contains("\"id\":\"reports/level:outcome")
            })
            .collect();
        fs::write(&path, kept.join("\n") + "\n").unwrap();
    }
    fs::write(project.path().join("run.json"), run_file(RunResult::Normal)).unwrap();

    let args = ["replay", "run.json", "--level", "goal"];
    assert_cmd_snapshot!(mentalvm(project.path(), &args), @"
    success: false
    exit_code: 2
    ----- stdout -----

    ----- stderr -----
    error: .mental/model/level.jsonl: the model has no goal level to fold to, only activation, move; fold to one of those: goals and outcomes need a status field with an enum, such as `status = Column(Enum(JobStatus))`, that the code tests and writes, as the warning `levels-no-subject` of `mentalc build` says
    ");
}

/// Review Focus 4: a witness written before `mentalc build` wrote the
/// levels, under the old model's hash, still replays on the rebuilt
/// model, with the note that the model changed, and folds to the goal.
#[test]
fn replay_level_of_a_witness_from_before_the_rebuild_folds_it() {
    let project = project("bug/claim");
    let witness = searched(project.path()).remove(0);
    let path = format!(".mental/runs/{witness}");
    let file = project.path().join(&path);
    let mut stored = from_json(&fs::read_to_string(&file).unwrap()).unwrap();
    let old = "0123456789abcdef".repeat(4);
    stored.model.clone_from(&old);
    fs::write(&file, to_json(&stored)).unwrap();

    let output = ran(project.path(), &["replay", &path, "--level", "goal"]);

    assert_eq!(output.status.code(), Some(1), "the run check fails");
    let stdout = String::from_utf8(output.stdout).unwrap();
    let note = format!("the model changed since {path} was written: its hash was {old}");
    assert!(stdout.starts_with(&note), "{stdout}");
    let goal = "\ngoal g1 client-api-create-report: deliveries: 2; ";
    assert!(stdout.contains(goal), "{stdout}");
    assert!(stdout.contains("\n19 of 19 choices matched\n"), "{stdout}");
}

#[test]
fn run_takes_the_first_offered_choice_each_time_and_writes_its_run_file() {
    let project = project("bug/claim");

    assert_cmd_snapshot!(mentalvm(project.path(), &["run"]), @"
    success: true
    exit_code: 0
    ----- stdout -----
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     4 move a1 api create-report callee-generate-report-delay: send m2 to entry-task-app-tasks-generate-report r1; end <- order 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     5 deliver m2 a2 worker generate-report: start m2 r1 <- send->receive 4  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
     6 move a2 worker generate-report callee-s-get: read report r1 status=PENDING <- order 5, write->read 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     7 redeliver m2: redeliver m2 as m3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation not shown; move not shown]
     8 data false a2 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 6  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     9 move a2 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 8  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    10 move a2 worker generate-report callee-s-commit-0: commit r1 status PENDING->RUNNING <- order 9, write->write 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    11 move a2 worker generate-report callee-s3-put-object: call, waits <- order 10  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    12 deliver m3 a3 worker generate-report: start m3 r1 <- send->receive 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-none; move not shown]
    13 move a3 worker generate-report callee-s-get: read report r1 status=RUNNING <- order 12, write->read 10  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-none; move callee-s-commit-0]
    14 return a2 worker generate-report callee-s3-put-object <- order 11  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    15 data false a3 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 true; end ack <- order 13  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-none; move callee-s-commit-0]
    16 move a2 worker generate-report write-receiver-report-status-2: write r1 status=DONE <- order 14  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    17 move a2 worker generate-report callee-s-commit-2: commit r1 status RUNNING->DONE; end ack <- order 16, read->overwrite 13, write->write 10  [outcome report-status-done; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    the run ends normally: no choice is offered
    wrote .mental/runs/run.json

    ----- stderr -----
    ");
    assert_eq!(runs(project.path()), ["run.json"]);
    let replayed = ran(project.path(), &["replay", ".mental/runs/run.json"]);
    assert_eq!(replayed.status.code(), Some(0));
}

#[test]
fn run_from_a_witness_ends_in_its_violation_and_exits_1() {
    let project = project("bug/claim");
    let witness = searched(project.path()).remove(0);

    let path = format!(".mental/runs/{witness}");
    assert_cmd_snapshot!(mentalvm(project.path(), &["run", &path]), @"
    success: false
    exit_code: 1
    ----- stdout -----
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     4 move a1 api create-report callee-generate-report-delay: send m2 to entry-task-app-tasks-generate-report r1; end <- order 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     5 deliver m2 a2 worker generate-report: start m2 r1 <- send->receive 4  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
     6 move a2 worker generate-report callee-s-get: read report r1 status=PENDING <- order 5, write->read 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     7 redeliver m2: redeliver m2 as m3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation not shown; move not shown]
     8 data false a2 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 6  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
     9 move a2 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 8  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    10 deliver m3 a3 worker generate-report: start m3 r1 <- send->receive 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
    11 move a3 worker generate-report callee-s-get: read report r1 status=PENDING <- order 10, write->read 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    12 data false a3 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 11  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    13 move a3 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 12  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    14 move a3 worker generate-report callee-s-commit-0: commit r1 status PENDING->RUNNING <- order 13, read->overwrite 6, write->write 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    15 move a3 worker generate-report callee-s3-put-object: call, waits <- order 14  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    16 return a3 worker generate-report callee-s3-put-object <- order 15  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    17 move a3 worker generate-report write-receiver-report-status-2: write r1 status=DONE <- order 16  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    18 move a3 worker generate-report callee-s-commit-2: commit r1 status RUNNING->DONE; end ack <- order 17, write->write 14  [outcome report-status-done; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-2]
    19 move a2 worker generate-report callee-s-commit-0: illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0 <- order 9  [outcome report-status-done; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    19 of 19 choices matched
    the run ends in illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    wrote .mental/runs/run.json

    ----- stderr -----
    ");
}

#[test]
fn run_that_reaches_its_depth_cap_says_bound_exceeded_and_exits_1() {
    let project = project("bug/claim");
    let runs_dir = project.path().join(".mental/runs");
    fs::create_dir_all(&runs_dir).unwrap();
    let capped = RunFile {
        model: "0".repeat(64),
        bounds: Bounds {
            max_depth: 3,
            ..Bounds::acceptance()
        },
        binding: BTreeMap::new(),
        schedule: Vec::new(),
        result: RunResult::Normal,
    };
    fs::write(runs_dir.join("capped.json"), to_json(&capped)).unwrap();

    assert_cmd_snapshot!(mentalvm(project.path(), &["run", ".mental/runs/capped.json"]), @"
    success: false
    exit_code: 1
    ----- stdout -----
    the model changed since .mental/runs/capped.json was written: its hash was 0000000000000000000000000000000000000000000000000000000000000000, it is 098d20fc0626f33cd0e6ff7d0718d6d1c4306a08e89b4ab80790cf8af6c97073 now; the verdicts are on the current model
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
    the run ends in bound exceeded: depth; raise --max-depth
    wrote .mental/runs/run.json

    ----- stderr -----
    ");
}

/// Fails every write with `kind`.
struct Closed(io::ErrorKind);

impl Write for Closed {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(self.0.into())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// `mentalvm search` on the locked claim, printing to an output that fails
/// every write with `kind`.
fn search_printing_to(kind: io::ErrorKind) -> anyhow::Result<Status> {
    let project = project("correct/claim-locked");
    let cli = Cli::try_parse_from(["mentalvm", "search"]).expect("`search` parses");
    execute(&cli, project.path(), &mut Closed(kind))
}

#[test]
fn a_reader_that_quits_is_no_failure() {
    assert_eq!(
        search_printing_to(io::ErrorKind::BrokenPipe).unwrap(),
        Status::Success
    );
}

#[test]
fn output_that_cannot_be_written_fails_the_tool() {
    let error = search_printing_to(io::ErrorKind::StorageFull).unwrap_err();

    assert_eq!(error.to_string(), "cannot write the output");
}
