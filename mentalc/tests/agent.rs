//! The `agent` backend as a coding agent drives it: `mentalc task next`
//! and `mentalc task submit` on a copy of a project, one process each, with
//! the state only in the cache and the call ledger, then `mentalc build
//! --llm agent`.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

const EXAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../examples/report-jobs");

/// A copy of report-jobs' build files and its `src/`, with an environment
/// as `uv sync` makes one, with nothing installed in it.
fn report_jobs() -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    for name in ["pyproject.toml", "uv.lock", ".python-version"] {
        fs::copy(Path::new(EXAMPLE).join(name), dir.path().join(name)).expect("report-jobs has it");
    }
    fs::create_dir(dir.path().join("src")).expect("the copy has no `src/` yet");
    fs::create_dir_all(dir.path().join(".venv/lib/python3.12/site-packages"))
        .expect("the copy has no `.venv/` yet");
    fs::write(
        dir.path().join(".venv/pyvenv.cfg"),
        "home = /usr/local/bin\nuv = 0.9.2\nversion_info = 3.12.8\n",
    )
    .expect("`.venv/` is writable");
    dir
}

/// Installs a click that has the one symbol click's declaration names, as
/// `uv sync` would: its files, and a `RECORD` that lists them.
fn install_click(dir: &TempDir) {
    let site_packages = dir.path().join(".venv/lib/python3.12/site-packages");
    let files = [
        ("click/__init__.py", ""),
        (
            "click/core.py",
            "class Group:\n    def command(self, *args, **options): ...\n",
        ),
    ];
    fs::create_dir_all(site_packages.join("click")).expect("site-packages is writable");
    for (path, text) in files {
        fs::write(site_packages.join(path), text).expect("site-packages is writable");
    }
    let record: Vec<String> = files.iter().map(|(path, _)| format!("{path},,")).collect();
    let dist_info = site_packages.join("click-8.5.1.dist-info");
    fs::create_dir(&dist_info).expect("click is not installed yet");
    fs::write(dist_info.join("RECORD"), record.join("\n")).expect("site-packages is writable");
}

/// The answers to [`importing_os`]'s five tasks, as replay lines.
const ANSWERS: [&str; 5] = [
    r#"{"role":"vocabulary","subject":["reports"],"answer":{"terms":[]}}"#,
    r#"{"role":"name","subject":["reports/command"],"answer":{"names":[{"id":"reports/command","text":"Command"}]}}"#,
    r#"{"role":"name","subject":["reports/command/port:run"],"answer":{"names":[{"id":"reports/command/port:run","text":"Run"}]}}"#,
    r#"{"role":"charter","subject":["reports/level:activation"],"answer":{"readers":"Developers","question":"How does each service handle one call?"}}"#,
    r#"{"role":"charter","subject":["reports/level:move"],"answer":{"readers":"Developers chasing a concurrency problem","question":"Which changes to shared state can run at once?"}}"#,
];

/// A copy of report-jobs with one file, which imports from the standard
/// library and registers a command, so stage 4 asks the vocabulary, the
/// names of its service and entry point and the charters of its activation
/// and move levels; its `answers.jsonl` holds [`ANSWERS`].
fn importing_os() -> TempDir {
    let dir = report_jobs();
    install_click(&dir);
    fs::write(
        dir.path().join("src/main.py"),
        "import os\nfrom click.core import Group\n\ngrp = Group()\n\n\n@grp.command()\ndef run():\n    pass\n",
    )
    .expect("`src/` is writable");
    fs::write(dir.path().join("answers.jsonl"), ANSWERS.join("\n") + "\n")
        .expect("the copy is writable");
    dir
}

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

/// A task as `task next --json` and `task submit --json` print it.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Handed {
    task: String,
    role: String,
    subject: Vec<String>,
    prompt: String,
    schema: Value,
}

/// What `task next` and `task submit` print once no task is open.
const NONE_OPEN_TEXT: &str = "no task is open: every task is answered or out of tries; run \
                              `mentalc build --llm agent` to write the model";

/// [`NONE_OPEN_TEXT`] as `task next --json` and `task submit --json` print
/// it.
const NONE_OPEN: &str = concat!(
    r#"{"task":null,"message":"no task is open: every task is answered or out of tries; run "#,
    r#"`mentalc build --llm agent` to write the model"}"#,
    "\n"
);

/// The task `output` prints, which must have succeeded.
#[track_caller]
fn handed(output: &Output) -> Handed {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(0), "{stdout}{stderr}");
    assert!(
        stdout.ends_with('\n') && stdout.lines().count() == 1,
        "{stdout}"
    );
    serde_json::from_str(&stdout).unwrap_or_else(|error| panic!("{error}: {stdout}"))
}

fn next(dir: &TempDir) -> Output {
    (mentalc(dir, &["task", "next", "--json"]).output()).expect("mentalc runs")
}

/// `task submit <task>` with `answer` on its stdin.
fn submit(dir: &TempDir, task: &str, answer: &[u8]) -> Output {
    let mut child = mentalc(dir, &["task", "submit", task, "--json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("mentalc runs");
    let mut stdin = child.stdin.take().expect("stdin is piped");
    stdin.write_all(answer).expect("mentalc reads its stdin");
    drop(stdin);
    child.wait_with_output().expect("mentalc runs")
}

/// The answer of [`ANSWERS`] to the task `handed` asks, found by its role
/// and subject.
fn reference_answer(handed: &Handed) -> String {
    let line = (ANSWERS.iter())
        .map(|line| serde_json::from_str::<Value>(line).expect("each answer is JSON"))
        .find(|line| {
            line["role"] == handed.role.as_str() && line["subject"] == json!(handed.subject)
        })
        .unwrap_or_else(|| panic!("no answer to {handed:?}"));
    line["answer"].to_string()
}

/// A term whose quote is no line of the file, which fails the vocabulary's
/// checks.
const WRONG_TERMS: &[u8] = br#"{"terms":[{"term":"group","sense":"The command group.","path":"src/main.py","quote":"no such line"}]}"#;

/// Each file under `.mental/` but the stores, by its path, so a test sees
/// all that a command wrote.
fn written(dir: &TempDir) -> BTreeMap<String, String> {
    fn walk(root: &Path, folder: &Path, files: &mut BTreeMap<String, String>) {
        let Ok(entries) = fs::read_dir(folder) else {
            return;
        };
        for entry in entries {
            let path = entry.expect("`.mental/` reads").path();
            let name = (path.strip_prefix(root).expect("a path under `.mental/`"))
                .to_string_lossy()
                .into_owned();
            if name == "packs" {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, files);
            } else {
                files.insert(name, fs::read_to_string(&path).expect("`.mental/` reads"));
            }
        }
    }
    let root = dir.path().join(".mental");
    let mut files = BTreeMap::new();
    walk(&root, &root, &mut files);
    files
}

/// The ledger's lines, each read as JSON.
fn ledger(dir: &TempDir) -> Vec<Value> {
    let text = fs::read_to_string(dir.path().join(".mental/calls.jsonl")).unwrap_or_default();
    text.lines()
        .map(|line| serde_json::from_str(line).expect("each ledger line is JSON"))
        .collect()
}

/// Rewrites the ledger's lines as `edit` changes them, as a hand would.
fn edit_ledger(dir: &TempDir, edit: impl FnOnce(&mut Vec<Value>)) {
    let mut lines = ledger(dir);
    edit(&mut lines);
    let text: String = lines.iter().map(|line| line.to_string() + "\n").collect();
    fs::write(dir.path().join(".mental/calls.jsonl"), text).expect("the ledger is writable");
}

/// Submits [`WRONG_TERMS`] `times` times, each to the task open then, and
/// returns what the last submit printed.
fn fail(dir: &TempDir, times: usize) -> Output {
    let mut output = next(dir);
    for _ in 0..times {
        output = submit(dir, &handed(&output).task, WRONG_TERMS);
    }
    output
}

#[track_caller]
fn assert_exit_2(output: &Output, says: &[&str]) {
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(output.status.code(), Some(2), "{stderr}");
    assert!(output.stdout.is_empty(), "{stderr}");
    for said in says {
        assert!(stderr.contains(said), "`{said}` not in: {stderr}");
    }
}

#[test]
fn next_returns_the_first_unanswered_task() {
    let dir = importing_os();
    let task = handed(&next(&dir));
    assert_eq!(
        (task.role.as_str(), &task.subject[..]),
        ("vocabulary", &["reports".to_owned()][..])
    );
    assert_eq!(task.task.len(), 64, "{}", task.task);
    assert!(
        task.task.bytes().all(|b| b.is_ascii_hexdigit()),
        "{}",
        task.task
    );
    assert!(task.prompt.contains("<answer-schema>"), "{}", task.prompt);
    assert!(task.prompt.contains("grp = Group()"), "{}", task.prompt);
    assert_eq!(task.schema["type"], "object", "{}", task.schema);
    assert_eq!(
        handed(&next(&dir)).task,
        task.task,
        "asking again changes nothing"
    );
    let written = written(&dir);
    assert!(written.is_empty(), "{:?}", written.keys());
}

#[test]
fn a_wrong_answer_returns_its_repair() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let repair = handed(&submit(&dir, &first.task, WRONG_TERMS));
    assert_eq!(repair.role, "repair");
    assert_eq!(repair.subject, first.subject);
    assert_ne!(repair.task, first.task);
    assert!(
        repair.prompt.starts_with(&first.prompt),
        "{}",
        repair.prompt
    );
    assert!(repair.prompt.contains("no such line"), "{}", repair.prompt);
    assert_eq!(
        handed(&next(&dir)).task,
        repair.task,
        "the repair stays open"
    );
    let lines = ledger(&dir);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["backend"], "agent");
    assert_eq!(lines[0]["role"], "vocabulary");
    assert_eq!(lines[0]["task"], first.task.as_str());
    assert_eq!(lines[0]["items"], Value::Array(Vec::new()));
    assert_ne!(lines[0]["checks"], Value::Array(Vec::new()));
    let written = written(&dir);
    assert!(
        !written.keys().any(|path| path.starts_with("cache/")),
        "a failed answer is kept, not cached: {:?}",
        written.keys()
    );
}

/// The reference answers submitted one task at a time give the `.mental/`
/// a replay build writes, the model, the cache and the kept answers alike;
/// only the ledger, which names the backend, differs.
#[test]
fn submitting_the_reference_answers_one_by_one_then_building_matches_replay() {
    let dir = importing_os();
    let mut output = next(&dir);
    let mut submitted = 0;
    while output.stdout != NONE_OPEN.as_bytes() {
        let task = handed(&output);
        assert_ne!(task.role, "repair", "{task:?}");
        output = submit(&dir, &task.task, reference_answer(&task).as_bytes());
        submitted += 1;
        assert!(submitted <= ANSWERS.len(), "{output:?}");
    }
    assert_eq!(output.status.code(), Some(0));
    assert_eq!(submitted, ANSWERS.len());
    assert_eq!(next(&dir).stdout, NONE_OPEN.as_bytes());

    let built = mentalc(&dir, &["build", "--llm", "agent"])
        .output()
        .unwrap();
    let stdout = String::from_utf8(built.stdout).unwrap();
    assert_eq!(built.status.code(), Some(0), "{stdout}");
    assert!(
        stdout.ends_with(
            "stage 4: tasks 5, from the cache 5, calls 0, repairs 0, tokens 0, cost $0.00\n"
        ),
        "{stdout}"
    );
    let replayed = importing_os();
    let output = mentalc(&replayed, &["build", "--llm", "replay=answers.jsonl"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let but_the_ledger = |dir: &TempDir| {
        let mut files = written(dir);
        files.remove("calls.jsonl");
        files
    };
    assert_eq!(but_the_ledger(&dir), but_the_ledger(&replayed));
    let backends: Vec<Value> = ledger(&dir)
        .iter()
        .map(|line| line["backend"].clone())
        .collect();
    assert_eq!(backends, ["agent"; 5]);
}

#[test]
fn a_submit_for_a_task_no_longer_open_names_task_next() {
    let dir = importing_os();
    let vocabulary = handed(&next(&dir));
    let name = handed(&submit(&dir, &vocabulary.task, br#"{"terms":[]}"#));
    assert_eq!(name.role, "name");
    let before = written(&dir);
    let output = submit(&dir, &vocabulary.task, br#"{"terms":[]}"#);
    assert_exit_2(
        &output,
        &[
            &format!("`{}` is no open task", vocabulary.task),
            "run `mentalc task next`",
        ],
    );
    assert_eq!(written(&dir), before, "nothing is cached, kept or logged");
}

/// A task given as a path, or as a unit's cache key, is refused before
/// anything is written: what a submit names never becomes a path.
#[test]
fn a_task_that_is_a_path_or_a_cache_key_writes_nothing() {
    let dir = importing_os();
    let output = submit(&dir, "../x", br#"{"terms":[]}"#);
    assert_exit_2(
        &output,
        &["`../x` is no open task", "run `mentalc task next`"],
    );
    assert!(written(&dir).is_empty());
    assert!(!dir.path().join("x.json").exists());

    let vocabulary = handed(&next(&dir));
    assert!(
        submit(&dir, &vocabulary.task, br#"{"terms":[]}"#)
            .status
            .success()
    );
    let key = ledger(&dir)[0]["units"][0].as_str().unwrap().to_owned();
    let before = written(&dir);
    assert_exit_2(
        &submit(&dir, &key, br#"{"terms":[]}"#),
        &["is no open task"],
    );
    assert_eq!(written(&dir), before);
}

/// Each wrong answer counts a try in its own process: the unit is asked
/// its repair after the first, second and third, and is out of tries after
/// the fourth; a fifth, to the last repair, is no open task.
#[test]
fn tries_are_counted_across_processes() {
    let dir = importing_os();
    let mut task = handed(&next(&dir));
    let first = task.task.clone();
    for tries in 1..=3 {
        let last = task.task.clone();
        task = handed(&submit(&dir, &last, WRONG_TERMS));
        assert_eq!(task.role, "repair", "after {tries} tries");
        assert_eq!(handed(&next(&dir)).task, task.task, "after {tries} tries");
    }
    assert_ne!(task.task, first);
    let output = submit(&dir, &task.task, WRONG_TERMS);
    assert_eq!(output.stdout, NONE_OPEN.as_bytes(), "{output:?}");
    assert_eq!(next(&dir).stdout, NONE_OPEN.as_bytes());
    assert_exit_2(&submit(&dir, &task.task, WRONG_TERMS), &["is no open task"]);
    assert_eq!(ledger(&dir).len(), 4);

    let built = mentalc(&dir, &["build", "--llm", "agent"])
        .output()
        .unwrap();
    let stdout = String::from_utf8(built.stdout).unwrap();
    assert_eq!(built.status.code(), Some(1), "{stdout}");
    let key = ledger(&dir)[0]["units"][0].as_str().unwrap().to_owned();
    let mut lines = stdout.lines();
    let no_subject = lines.next().unwrap();
    assert!(
        no_subject.starts_with("warning[levels-no-subject]"),
        "{stdout}"
    );
    let unchecked = lines.next().unwrap();
    assert!(
        unchecked.starts_with("error[term-unchecked] reports: the LLM gave no answer that passes its checks in 4 tries"),
        "{stdout}"
    );
    let ways_out = format!(
        "; to ask it anew, remove the lines of `.mental/calls.jsonl` whose `units` hold `{key}`, \
         or build with another `--llm`, such as `agent-cli`; a change to its code asks it anew too"
    );
    assert!(unchecked.ends_with(&ways_out), "{stdout}");
}

/// A unit out of tries is asked anew once its lines leave the ledger, as
/// its diagnostic says.
#[test]
fn removing_a_units_lines_asks_it_anew() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    assert_eq!(fail(&dir, 4).stdout, NONE_OPEN.as_bytes());
    let key = ledger(&dir)[0]["units"][0].clone();
    edit_ledger(&dir, |lines| {
        lines.retain(|line| !line["units"].as_array().unwrap().contains(&key));
    });
    assert_eq!(handed(&next(&dir)).task, first.task);
}

/// Each try is its own task, even when the same wrong answer makes its
/// repair read alike: an answer sent again to a repair already answered,
/// as after a lost reply, is no open task and counts nothing.
#[test]
fn an_answer_sent_again_to_an_answered_repair_counts_nothing() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let repair = handed(&submit(&dir, &first.task, WRONG_TERMS));
    let second = handed(&submit(&dir, &repair.task, WRONG_TERMS));
    assert_eq!(second.role, "repair");
    assert_eq!(second.prompt, repair.prompt, "the same failure reads alike");
    assert_ne!(second.task, repair.task, "but is the next try");
    let before = written(&dir);
    for answered in [&repair.task, &first.task] {
        assert_exit_2(
            &submit(&dir, answered, WRONG_TERMS),
            &[
                "is no open task: it is answered, already tried,",
                "run `mentalc task next`",
            ],
        );
    }
    assert_eq!(written(&dir), before);
    assert_eq!(handed(&next(&dir)).task, second.task);
}

/// An `agent` line with no answer, as a hand may leave it, is a call that
/// gave none: it counts a try, and the unit is asked its task again.
#[test]
fn a_line_with_no_answer_counts_a_try() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let repair = handed(&submit(&dir, &first.task, WRONG_TERMS));
    edit_ledger(&dir, |lines| {
        lines[0]["answer"] = Value::Null;
        lines[0]["checks"] = json!([]);
    });
    let again = handed(&next(&dir));
    assert_eq!(again.role, "vocabulary");
    assert_eq!(again.prompt, first.prompt);
    assert_ne!(again.task, first.task);
    assert_ne!(again.task, repair.task);
    assert_eq!(fail(&dir, 3).stdout, NONE_OPEN.as_bytes(), "4 tries");
}

/// A line that failed its checks when it was written, but whose answer
/// passes them now, as when the checks changed since, is stale: it counts
/// no try and settles nothing, and the unit is asked its task again. A
/// read writes nothing, and `--offline`, under which `agent` reads alike,
/// changes nothing.
#[test]
fn a_failed_line_that_passes_now_is_asked_again() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    handed(&submit(
        &dir,
        &first.task,
        reference_answer(&first).as_bytes(),
    ));
    let mut key = String::new();
    edit_ledger(&dir, |lines| {
        key = lines[0]["items"][0]["key"].as_str().unwrap().to_owned();
        lines[0]["items"] = json!([]);
        lines[0]["checks"] = json!([{"check": "vocabulary", "failure": "under older checks"}]);
    });
    fs::remove_file(dir.path().join(format!(".mental/cache/{key}.json"))).unwrap();
    let before = written(&dir);
    assert_eq!(handed(&next(&dir)).task, first.task);
    for build in [
        &["build", "--llm", "agent"][..],
        &["build", "--llm", "agent", "--offline"],
    ] {
        assert_exit_2(
            &mentalc(&dir, build).output().unwrap(),
            &["1 task of stage 4 is open"],
        );
    }
    assert_eq!(written(&dir), before);
    assert_eq!(handed(&fail(&dir, 3)).role, "repair", "3 tries, not 4");
}

/// Two submits of one task at once both find it open, and both are
/// logged: the second line, to a try already counted, counts none.
#[test]
fn a_task_answered_twice_at_once_counts_one_try() {
    let dir = importing_os();
    let second = handed(&fail(&dir, 2));
    let calls = dir.path().join(".mental/calls.jsonl");
    let lines = fs::read_to_string(&calls).unwrap();
    let last = lines.lines().last().unwrap().to_owned() + "\n";
    fs::write(&calls, lines + &last).unwrap();
    assert_eq!(handed(&next(&dir)).task, second.task, "2 tries, not 3");
    assert_eq!(handed(&fail(&dir, 1)).role, "repair", "3 tries, not 4");
    assert_eq!(fail(&dir, 1).stdout, NONE_OPEN.as_bytes());
}

/// Tries are counted against the task as asked now: once the code it
/// shows changes, the failed answers to the old one count none, so a unit
/// out of tries is asked anew after a fix.
#[test]
fn a_changed_input_resets_the_count() {
    let dir = importing_os();
    assert_eq!(fail(&dir, 4).stdout, NONE_OPEN.as_bytes(), "out of tries");
    let main = fs::read_to_string(dir.path().join("src/main.py")).unwrap();
    fs::write(dir.path().join("src/main.py"), main.replace("grp", "cli")).unwrap();
    assert_eq!(handed(&next(&dir)).role, "vocabulary");
    assert_eq!(
        handed(&fail(&dir, 3)).role,
        "repair",
        "3 tries since the change"
    );
    assert_eq!(
        fail(&dir, 1).stdout,
        NONE_OPEN.as_bytes(),
        "4 tries since the change"
    );
}

/// A unit accepted, then asked again because its cache entry went, is
/// asked its first task: the tries before its acceptance count none.
#[test]
fn tries_before_an_acceptance_count_none() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let repair = handed(&submit(&dir, &first.task, WRONG_TERMS));
    let name = handed(&submit(&dir, &repair.task, br#"{"terms":[]}"#));
    assert_eq!(name.role, "name");
    let key = ledger(&dir)[1]["items"][0]["key"]
        .as_str()
        .unwrap()
        .to_owned();
    fs::remove_file(dir.path().join(format!(".mental/cache/{key}.json"))).unwrap();
    assert_eq!(handed(&next(&dir)).task, first.task);
}

/// Under `agent`, only the agent's own failed answers count: the tries of
/// a build another backend drove count none.
#[test]
fn another_backends_tries_count_none() {
    let dir = importing_os();
    let wrong = String::from_utf8(WRONG_TERMS.to_vec()).unwrap();
    let line = format!(r#"{{"role":"vocabulary","subject":["reports"],"answer":{wrong}}}"#);
    fs::write(dir.path().join("answers.jsonl"), line + "\n").unwrap();
    let replayed = mentalc(&dir, &["build", "--llm", "replay=answers.jsonl"])
        .output()
        .unwrap();
    assert_eq!(replayed.status.code(), Some(1), "{replayed:?}");
    assert_eq!(ledger(&dir).len(), 4);
    assert_eq!(handed(&next(&dir)).role, "vocabulary");
}

#[test]
fn an_answer_for_the_wrong_schema_is_a_failed_try() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let repair = handed(&submit(&dir, &first.task, br#"{"names":[]}"#));
    assert_eq!(repair.role, "repair");
    assert!(repair.prompt.contains("schema"), "{}", repair.prompt);
    let lines = ledger(&dir);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["checks"][0]["check"], "schema");
}

/// An answer that is not JSON, or not text, is refused at the door: it
/// counts no try, and nothing is kept or logged.
#[test]
fn stdin_that_is_not_json_counts_no_try() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    let output = submit(&dir, &first.task, b"terms: none");
    assert_exit_2(
        &output,
        &["the answer on stdin is not JSON", "mentalc task submit"],
    );
    let output = submit(&dir, &first.task, b"");
    assert_exit_2(&output, &["the answer on stdin is not JSON"]);
    let output = submit(&dir, &first.task, b"\xff\xfe");
    assert_exit_2(&output, &["cannot read the answer from stdin"]);
    assert!(written(&dir).is_empty());
    assert_eq!(handed(&next(&dir)).task, first.task);
}

/// `build --llm agent` asks nothing: with a task open, it exits 2 naming
/// how many and `mentalc task next`, and writes no model.
#[test]
fn building_with_a_task_open_names_task_next() {
    let dir = importing_os();
    let output = mentalc(&dir, &["build", "--llm", "agent"])
        .output()
        .unwrap();
    assert_exit_2(
        &output,
        &["1 task of stage 4 is open", "run `mentalc task next`"],
    );
    assert!(!dir.path().join(".mental/model").exists());

    let vocabulary = handed(&next(&dir));
    assert!(
        submit(&dir, &vocabulary.task, br#"{"terms":[]}"#)
            .status
            .success()
    );
    let output = mentalc(&dir, &["build", "--llm", "agent"])
        .output()
        .unwrap();
    assert_exit_2(&output, &["4 tasks of stage 4 are open"]);
}

/// A failed answer the ledger names, which is gone from `answers/`, stops
/// the count with exit 2 naming it and the fix.
#[test]
fn a_lost_failed_answer_names_the_fix() {
    let dir = importing_os();
    let first = handed(&next(&dir));
    handed(&submit(&dir, &first.task, WRONG_TERMS));
    let hash = ledger(&dir)[0]["answer"].as_str().unwrap().to_owned();
    let answer = format!(".mental/answers/{hash}.json");
    fs::remove_file(dir.path().join(&answer)).unwrap();
    assert_exit_2(
        &next(&dir),
        &[
            &format!("{answer}`, which the call ledger names, is missing"),
            "put it back, or remove the ledger's lines that name it",
        ],
    );
}

/// A project stage 4 has nothing to ask of has no task open, and builds.
#[test]
fn with_nothing_to_ask_no_task_is_open() {
    let dir = report_jobs();
    assert_eq!(next(&dir).stdout, NONE_OPEN.as_bytes());
    let text = mentalc(&dir, &["task", "next"]).output().unwrap();
    assert_eq!(text.stdout, format!("{NONE_OPEN_TEXT}\n").as_bytes());
    let output = mentalc(&dir, &["build", "--llm", "agent"])
        .output()
        .unwrap();
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert_eq!(output.status.code(), Some(0), "{stdout}");
}

/// A build that stops before stage 4 has no task to hand out.
#[test]
fn a_build_that_stops_before_stage_four_has_no_task() {
    let dir = TempDir::new().unwrap();
    assert_exit_2(
        &next(&dir),
        &["stops before stage 4", "run `mentalc build`"],
    );
    assert_exit_2(&submit(&dir, "../x", b"{}"), &["stops before stage 4"]);
}
