use std::fs;

use proptest::prelude::*;
use tempfile::TempDir;

use super::*;
use crate::stage4::{Check, Role};

/// The line of a call to the unit keyed `unit`; it passed when `passed`.
fn line(unit: &str, passed: bool) -> Line {
    let answer = "f00d".to_owned();
    Line {
        role: if passed {
            Role::Summarize
        } else {
            Role::Repair
        },
        backend: "agent-cli".to_owned(),
        model: "claude-sonnet-5-5".to_owned(),
        model_known_by: KnownBy::Reported,
        template: Template {
            name: "summarize".to_owned(),
            version: 2,
            hash: "c20f".to_owned(),
        },
        units: vec![unit.to_owned()],
        answer: Some(answer.clone()),
        items: if passed {
            vec![Item {
                key: unit.to_owned(),
                answer,
            }]
        } else {
            Vec::new()
        },
        records: vec![Id::parse("reports/api/beh:get-report").unwrap()],
        checks: vec![Verdict {
            check: Check::Agreement,
            passed,
            failure: (!passed).then(|| "agreement: list `send-report`".to_owned()),
        }],
        tokens: Tokens {
            input: 1200,
            cached: 1000,
            output: 80,
        },
        cost_usd: 0.0125,
    }
}

/// The line of a call that gave no answer, such as a refusal.
fn no_answer(unit: &str) -> Line {
    Line {
        answer: None,
        checks: Vec::new(),
        ..line(unit, false)
    }
}

/// A fresh `.mental/` folder, which is not made yet, in the folder that
/// holds it.
fn mental() -> (PathBuf, TempDir) {
    let dir = TempDir::new().unwrap();
    (dir.path().join(".mental"), dir)
}

/// The message of `error`, which must name `path`.
#[track_caller]
fn naming(error: &LedgerError, path: &Path) -> String {
    let message = error.to_string();
    assert!(
        message.contains(&format!("`{}`", path.display())),
        "{message}"
    );
    message
}

#[test]
fn append_writes_one_whole_line() {
    let (mental, _dir) = mental();
    let mut ledger = Ledger::open(&mental).unwrap();
    let [first, second] = [line("a", false), no_answer("b")];
    ledger.append(&first).unwrap();
    ledger.append(&second).unwrap();
    let text = fs::read_to_string(mental.join("calls.jsonl")).unwrap();
    let written: Vec<&str> = text.split_inclusive('\n').collect();
    assert_eq!(written.len(), 2, "{text}");
    assert!(written.iter().all(|line| line.ends_with('\n')));
    assert_eq!(serde_json::from_str::<Line>(written[0]).unwrap(), first);
    assert!(
        written[0].starts_with("{\"role\":\"repair\",\"backend\":\"agent-cli\""),
        "{}",
        written[0]
    );
    assert!(written[1].contains("\"answer\":null"), "{}", written[1]);
    assert_eq!(Ledger::open(&mental).unwrap().lines, [first, second]);
}

#[test]
fn a_role_is_written_as_its_word() {
    for role in [Role::Vocabulary, Role::Name, Role::Summarize, Role::Repair] {
        let written = serde_json::to_string(&role).unwrap();
        assert_eq!(written, format!("\"{}\"", role.word()));
    }
}

#[test]
fn a_ledger_not_yet_written_is_empty() {
    let (mental, _dir) = mental();
    let ledger = Ledger::open(&mental).unwrap();
    assert_eq!(ledger.lines, Vec::<Line>::new());
    assert!(!mental.exists());
}

#[test]
fn a_torn_last_line_is_an_error_naming_the_ledger() {
    let (mental, _dir) = mental();
    let mut ledger = Ledger::open(&mental).unwrap();
    ledger.append(&line("a", true)).unwrap();
    let path = mental.join("calls.jsonl");
    let whole = fs::read_to_string(&path).unwrap();
    let torn = format!("{whole}{}", &whole[..whole.len() / 2]);
    fs::write(&path, &torn).unwrap();
    let error = Ledger::open(&mental).unwrap_err();
    let message = naming(&error, &path);
    assert!(
        message.starts_with("line 2 of the call ledger"),
        "{message}"
    );
    assert!(message.contains("remove that line"), "{message}");

    fs::write(&path, format!("{whole}{}", whole.trim_end())).unwrap();
    let message = naming(&Ledger::open(&mental).unwrap_err(), &path);
    assert!(message.contains("does not end its line"), "{message}");
}

#[test]
fn a_line_that_does_not_read_is_an_error_naming_its_number() {
    let (mental, _dir) = mental();
    let path = mental.join("calls.jsonl");
    let whole = serde_json::to_string(&line("a", true)).unwrap() + "\n";
    let unknown = whole.replacen("{\"role\"", "{\"at\":1,\"role\"", 1);
    for text in [format!("\n{whole}"), format!("{whole}{unknown}")] {
        fs::create_dir_all(&mental).unwrap();
        fs::write(&path, &text).unwrap();
        let message = naming(&Ledger::open(&mental).unwrap_err(), &path);
        assert!(message.starts_with("line "), "{message}");
    }
}

#[test]
fn an_unreadable_ledger_is_an_error_naming_it() {
    let (mental, _dir) = mental();
    let path = mental.join("calls.jsonl");
    fs::create_dir_all(&path).unwrap();
    let message = naming(&Ledger::open(&mental).unwrap_err(), &path);
    assert!(
        message.starts_with("cannot read the call ledger"),
        "{message}"
    );
}

#[test]
fn a_failed_append_is_an_error_naming_the_ledger_and_keeps_no_line() {
    let (mental, dir) = mental();
    let path = mental.join("calls.jsonl");
    let mut ledger = Ledger::open(&mental).unwrap();
    fs::create_dir_all(&path).unwrap();
    let message = naming(&ledger.append(&line("a", false)).unwrap_err(), &path);
    assert!(
        message.starts_with("cannot append to the call ledger"),
        "{message}"
    );
    assert_eq!(ledger.attempts("a"), 0);

    let mental = dir.path().join("file");
    let mut ledger = Ledger::open(&mental).unwrap();
    fs::write(&mental, "").unwrap();
    naming(
        &ledger.append(&line("a", false)).unwrap_err(),
        &mental.join("calls.jsonl"),
    );
}

#[test]
#[should_panic(expected = "a cost is a finite number")]
fn a_cost_that_is_not_a_number_is_a_bug() {
    let (mental, _dir) = mental();
    let mut ledger = Ledger::open(&mental).unwrap();
    let line = Line {
        cost_usd: f64::NAN,
        ..line("a", true)
    };
    let _ = ledger.append(&line);
}

#[test]
fn attempts_counts_the_failed_lines_of_a_unit() {
    let (mental, _dir) = mental();
    let mut ledger = Ledger::open(&mental).unwrap();
    for line in [
        line("a", false),
        no_answer("a"),
        line("b", false),
        line("c", false),
        line("c", true),
        line("c", false),
    ] {
        ledger.append(&line).unwrap();
    }
    assert_eq!(ledger.attempts("a"), 2);
    assert_eq!(ledger.attempts("b"), 1);
    assert_eq!(ledger.attempts("c"), 1, "a pass starts the count again");
    assert_eq!(ledger.attempts("d"), 0);
    assert_eq!(Ledger::open(&mental).unwrap().attempts("a"), 2);
}

#[test]
fn a_packed_call_counts_a_failure_only_for_the_units_it_failed() {
    let (mental, _dir) = mental();
    let mut ledger = Ledger::open(&mental).unwrap();
    let packed = Line {
        units: vec!["a".to_owned(), "b".to_owned()],
        ..line("a", true)
    };
    ledger.append(&line("a", false)).unwrap();
    ledger.append(&packed).unwrap();
    assert_eq!(ledger.attempts("a"), 0);
    assert_eq!(ledger.attempts("b"), 1);
}

#[cfg(unix)]
#[test]
fn a_failed_sync_is_an_error_naming_the_ledger_and_keeps_no_line() {
    let (mental, _dir) = mental();
    let path = mental.join("calls.jsonl");
    fs::create_dir_all(&mental).unwrap();
    std::os::unix::fs::symlink("/dev/null", &path).unwrap();
    let mut ledger = Ledger::open(&mental).unwrap();
    let message = naming(&ledger.append(&line("a", false)).unwrap_err(), &path);
    assert!(
        message.starts_with("cannot append to the call ledger"),
        "{message}"
    );
    assert_eq!(ledger.attempts("a"), 0);
}

proptest! {
    #[test]
    fn any_ledger_text_opens_or_fails_naming_the_ledger(text in "\\PC{0,60}(\n\\PC{0,20}){0,3}") {
        let (mental, _dir) = mental();
        fs::create_dir_all(&mental).unwrap();
        let path = mental.join("calls.jsonl");
        fs::write(&path, &text).unwrap();
        match Ledger::open(&mental) {
            Ok(ledger) => prop_assert!(ledger.lines.is_empty() && text.is_empty()),
            Err(error) => {
                naming(&error, &path);
            }
        }
    }
}
