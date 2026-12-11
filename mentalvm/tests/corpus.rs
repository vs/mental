//! Each corpus model searched as a user searches it (V20): `mentalvm search`
//! within the model's bounds on a copy of its `.mental/`, then every witness
//! the search wrote read back, checked by replay (V21) and replayed with
//! `mentalvm replay` (V22).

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
