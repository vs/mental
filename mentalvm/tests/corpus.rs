//! Each corpus model searched as a user searches it (V20): `mentalvm search`
//! within the model's bounds on a copy of its `.mental/`, then every witness
//! the search wrote read back, checked by replay (V21) and replayed with
//! `mentalvm replay` (V22).
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod models;
mod project;

use std::fmt::Write as _;
use std::fs;

use mental_model::{Definition, Written};
use mentalvm::{Bounds, OutcomeKind, RunResult, explore, from_json, load, reproduce};

/// The flags that give `mentalvm search` the bounds `bounds`.
fn flags(bounds: &Bounds) -> Vec<String> {
    let value = serde_json::to_value(bounds).expect("bounds serialize");
    let mut flags = Vec::new();
    for (field, value) in value.as_object().expect("bounds serialize as an object") {
        flags.push(format!("--{}", field.replace('_', "-")));
        flags.push(value.to_string());
    }
    flags
}

/// What a user sees: the search, then each witness replayed.
#[test]
fn each_model_s_search_finds_its_outcome_and_each_witness_replays() {
    for model in models::models() {
        let project = project::project(&model);
        let bounds = models::bounds(&model);
        let mut args = vec!["search".to_owned()];
        args.extend(flags(&bounds));
        let args: Vec<&str> = args.iter().map(String::as_str).collect();

        let searched = project::ran(project.path(), &args);

        let stdout = String::from_utf8(searched.stdout).unwrap();
        let mut seen = format!(
            "$ mentalvm {}\nexit code {}\n{stdout}",
            args.join(" "),
            searched.status.code().unwrap()
        );
        let clean = model.starts_with("correct/");
        assert_eq!(searched.status.success(), clean, "{model}: {seen}");
        if clean {
            assert!(
                stdout.contains("none within these bounds"),
                "{model}: {stdout}"
            );
        }
        let program = load(&models::files(&model)).unwrap();
        let runs = project.path().join(".mental/runs");
        let mut witnesses: Vec<String> = (fs::read_dir(&runs).unwrap())
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name != ".lock")
            .collect();
        witnesses.sort();
        assert_eq!(witnesses.is_empty(), clean || model == "bug/bound-exceeded");
        for witness in witnesses {
            let run = from_json(&fs::read_to_string(runs.join(&witness)).unwrap()).unwrap();
            let RunResult::Violation(violation) = &run.result else {
                unreachable!("{model}: {witness} is a witness, not {:?}", run.result);
            };
            assert_eq!(
                reproduce(&program, &run.schedule, &run.bounds, violation),
                Ok(()),
                "{model}: {witness}"
            );
            let path = format!(".mental/runs/{witness}");

            let replayed = project::ran(project.path(), &["replay", &path]);

            assert!(replayed.status.success(), "{model}: {witness}");
            let stdout = String::from_utf8(replayed.stdout).unwrap();
            write!(seen, "\n$ mentalvm replay {path}\n{stdout}").unwrap();
        }
        insta::with_settings!({
            snapshot_path => format!("corpus/{model}"),
            prepend_module_to_snapshot => false,
            omit_expression => true,
        }, {
            insta::assert_snapshot!("search", seen);
        });
    }
}

/// F14: the race report-jobs has, cut down to the claim, is found, and the
/// same claim with its read locked is clean within the same bounds.
#[test]
fn the_claim_s_race_is_found_and_the_locked_claim_is_clean() {
    let search = |model: &str| {
        explore(
            &load(&models::files(model)).unwrap(),
            &models::bounds(model),
        )
    };
    let running = Written::Member(Definition {
        module: "app.models".to_owned(),
        name: "ReportStatus.RUNNING".to_owned(),
    });

    let claim = search("bug/claim");
    let locked = search("correct/claim-locked");

    assert_eq!(
        models::bounds("bug/claim"),
        models::bounds("correct/claim-locked")
    );
    assert!(
        (claim.violations.iter()).any(|(violation, _)| violation.kind == OutcomeKind::IllegalWrite
            && violation.to.as_ref() == Some(&running)),
        "{:?}",
        claim.violations
    );
    assert_eq!((locked.violations, locked.exceeded), (Vec::new(), None));
}

/// F16: the claim witness folded to the client's goal: its task delivered
/// twice, the transition `DONE->RUNNING` its changes do not hold, and below
/// it the two claim moves, the second with the read of the first it
/// overwrote. Of the three claim witnesses, this one writes `DONE->RUNNING`.
#[test]
fn the_claim_witness_fails_the_run_check_at_the_goal_level() {
    let project = project::project("bug/claim");
    assert_eq!(
        project::ran(project.path(), &["search"]).status.code(),
        Some(1)
    );
    let witness = ".mental/runs/illegal-write--status--done--running--app-tasks-generate-report-\
                   write-receiver-report-status-0--3a6a961e851e3b1d.json";

    let replayed = project::ran(project.path(), &["replay", witness, "--level", "goal"]);

    assert_eq!(replayed.status.code(), Some(1), "the run check fails");
    insta::assert_snapshot!(String::from_utf8(replayed.stdout).unwrap(), @r#"
    goal g1 client-api-create-report: deliveries: 2; status none->PENDING, status PENDING->RUNNING, status RUNNING->DONE, status DONE->RUNNING
      step 19 fails the run check: status DONE->RUNNING is in no outcome class it can belong to, such as report-status-done
      activation a1 api-create-report-callee-s-commit: deliveries: 1; status none->PENDING
        move a1.1 not shown: deliveries: 1
        move a1.2 callee-s-commit "Store a new pending report": deliveries: 1; status none->PENDING <- order 1
        move a1.3 not shown: deliveries: 1 <- order 3
      activation a2 worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2: deliveries: 1; status DONE->RUNNING <- send->receive 4, write->read 3
        move a2.1 not shown: deliveries: 1 <- send->receive 4
        move a2.2 callee-s-commit-0 "Claim a pending report as running": deliveries: 1; status DONE->RUNNING <- order 5, write->read 3
      activation a3 worker-generate-report-callee-s-commit-0-callee-s-commit-2: deliveries: 1; status PENDING->RUNNING, status RUNNING->DONE <- read->overwrite 6, send->receive 7, write->read 3, write->write 3
        move a3.1 not shown: deliveries: 1 <- send->receive 7
        move a3.2 callee-s-commit-0 "Claim a pending report as running": deliveries: 1; status PENDING->RUNNING <- order 10, read->overwrite 6, write->read 3, write->write 3
        move a3.3 callee-s-commit-2 "Mark the report done": deliveries: 1; status RUNNING->DONE <- order 14, write->write 14
    19 of 19 choices matched
    the run ends in illegal write status DONE->RUNNING by app-tasks-generate-report-write-receiver-report-status-0
    "#);
}

/// F17: the map check of each correct model passes, as `mentalvm check`
/// runs it.
#[test]
fn each_correct_model_s_check_exits_0() {
    for model in models::models() {
        if !model.starts_with("correct/") {
            continue;
        }
        let project = project::project(&model);

        let checked = project::ran(project.path(), &["check"]);

        let stdout = String::from_utf8(checked.stdout).unwrap();
        assert!(checked.status.success(), "{model}: {stdout}");
        assert!(stdout.contains("the map check passes"), "{model}: {stdout}");
    }
}
