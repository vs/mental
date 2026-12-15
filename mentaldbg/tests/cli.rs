//! The `mentaldbg` binary as a user runs it in a project's root: its
//! actions, exit codes and output, and the session's journal
//! `.mental/session.jsonl`.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod project;

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use std::process::Output;
use std::thread;
use std::time::{Duration, Instant};

use clap::Parser;
use mentaldbg::{By, Cli, Status, execute};
use project::{binary, project, ran, ran_within, searched};

const JOURNAL: &str = ".mental/session.jsonl";

/// Three entries, the second an agent's.
const GOOD: &str = "\
{\"seq\":1,\"by\":\"person\",\"action\":{\"level\":\"goal\"}}
{\"seq\":2,\"by\":\"agent\",\"action\":{\"level\":\"move\"}}
{\"seq\":3,\"by\":\"person\",\"action\":{\"level\":\"effect\"}}
";

/// The claim corpus model's project with `journal` as its session.
fn session(journal: &str) -> tempfile::TempDir {
    let dir = project("bug/claim");
    fs::write(dir.path().join(JOURNAL), journal).expect("`.mental/` is writable");
    dir
}

fn stdout(output: &Output) -> &str {
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    str::from_utf8(&output.stdout).expect("mentaldbg prints UTF-8")
}

fn stderr(output: &Output) -> &str {
    assert_eq!(output.status.code(), Some(2), "{output:?}");
    str::from_utf8(&output.stderr).expect("mentaldbg prints UTF-8")
}

/// F3: a journal line that does not parse is refused with its position,
/// and the journal is left as it was.
#[test]
fn history_refuses_a_bad_journal_and_leaves_it() {
    let journal = format!("{}\n{{\"seq\": 2,\n", GOOD.lines().next().unwrap());
    let dir = session(&journal);

    let error = stderr(&ran(dir.path(), &["history"])).to_owned();

    assert!(
        error.starts_with("error: line 2, column 10 of .mental/session.jsonl"),
        "{error}"
    );
    assert!(
        error.ends_with("delete line 2 of .mental/session.jsonl\n"),
        "{error}"
    );
    let left = fs::read(dir.path().join(JOURNAL)).expect("the journal is still there");
    assert_eq!(left, journal.as_bytes());
}

/// F3: `--since` lists only the entries after that `seq`.
#[test]
fn history_since_lists_the_entries_after_it() {
    let dir = session(GOOD);

    assert_eq!(
        stdout(&ran(dir.path(), &["history", "--since", "1"])),
        "2 agent {\"level\":\"move\"}\n3 person {\"level\":\"effect\"}\n"
    );
    assert_eq!(stdout(&ran(dir.path(), &["history"])).lines().count(), 3);
}

#[test]
fn history_of_no_session_lists_nothing() {
    let dir = project("bug/claim");

    assert_eq!(stdout(&ran(dir.path(), &["history"])), "");
}

#[test]
fn history_says_where_the_next_page_starts() {
    let dir = session(GOOD);

    assert_eq!(
        stdout(&ran(dir.path(), &["history", "--limit", "2"])),
        "1 person {\"level\":\"goal\"}\n2 agent {\"level\":\"move\"}\n\
         more entries remain: list them with --limit 2 --cursor 2\n"
    );
    assert_eq!(
        stdout(&ran(dir.path(), &["history", "--cursor", "2"])),
        "3 person {\"level\":\"effect\"}\n"
    );
}

/// F12: the hint after a `--since` page, followed exactly as printed, lists
/// the next page of the same filtered listing.
#[test]
fn a_since_pages_hint_lists_its_next_page() {
    let dir = session(&format!(
        "{GOOD}{{\"seq\":4,\"by\":\"agent\",\"action\":{{\"level\":\"outcome\"}}}}\n"
    ));

    let first = stdout(&ran(
        dir.path(),
        &["history", "--since", "2", "--limit", "1"],
    ))
    .to_owned();
    let (listed, hint) = first.split_once('\n').expect("a page and its hint");
    let next = (hint.strip_prefix("more entries remain: list them with "))
        .and_then(|hint| hint.strip_suffix('\n'))
        .expect("the hint names the next listing's arguments");
    let args: Vec<&str> = ["history"].into_iter().chain(next.split(' ')).collect();

    assert_eq!(listed, "3 person {\"level\":\"effect\"}");
    assert_eq!(
        stdout(&ran(dir.path(), &args)),
        "4 agent {\"level\":\"outcome\"}\n"
    );
}

/// F12: with no `--limit`, a page holds 50 entries and its hint names none.
#[test]
fn history_pages_at_50_by_default() {
    let journal: Vec<String> = (1..=52)
        .map(|seq| {
            format!("{{\"seq\":{seq},\"by\":\"person\",\"action\":{{\"level\":\"goal\"}}}}\n")
        })
        .collect();
    let dir = session(&journal.concat());

    let first = stdout(&ran(dir.path(), &["history", "--since", "1"])).to_owned();

    assert_eq!(first.lines().count(), 51);
    assert!(first.starts_with("2 person "), "{first}");
    assert!(
        first.ends_with(
            "51 person {\"level\":\"goal\"}\n\
             more entries remain: list them with --since 1 --cursor 50\n"
        ),
        "{first}"
    );
    assert_eq!(
        stdout(&ran(
            dir.path(),
            &["history", "--since", "1", "--cursor", "50"]
        )),
        "52 person {\"level\":\"goal\"}\n"
    );
}

#[test]
fn history_as_json_is_a_page_of_entries() {
    let dir = session(GOOD);

    assert_eq!(
        stdout(&ran(
            dir.path(),
            &["history", "--since", "1", "--limit", "1", "--json"]
        )),
        "{\"items\":[{\"seq\":2,\"by\":\"agent\",\"action\":{\"level\":\"move\"}}],\"cursor\":\"1\"}\n"
    );
}

/// F12: a listing that ends on its page gives no cursor.
#[test]
fn history_as_json_of_a_short_journal_has_no_cursor() {
    let dir = session(GOOD);

    assert_eq!(
        stdout(&ran(dir.path(), &["history", "--json"])),
        format!(
            "{{\"items\":[{}]}}\n",
            GOOD.lines().collect::<Vec<_>>().join(",")
        )
    );
}

#[test]
fn history_refuses_a_limit_of_0() {
    let dir = session(GOOD);

    assert_eq!(
        stderr(&ran(dir.path(), &["history", "--limit", "0"])),
        "error: the limit is 0, which lists nothing: list again without it, or with a limit of \
         1 or more\n"
    );
}

#[test]
fn a_journal_that_cannot_be_read_is_an_error() {
    let dir = project("bug/claim");
    fs::create_dir(dir.path().join(JOURNAL)).expect("`.mental/` is writable");

    let error = stderr(&ran(dir.path(), &["history"])).to_owned();

    assert!(
        error.starts_with(
            "error: cannot read .mental/session.jsonl; check that it is a file you may read: "
        ),
        "{error}"
    );
}

struct Closed(io::ErrorKind);

impl Write for Closed {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(self.0.into())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// `mentaldbg history` of three entries, printing to an output that fails
/// every write with `kind`.
fn history_printing_to(kind: io::ErrorKind) -> anyhow::Result<Status> {
    let dir = session(GOOD);
    let cli = Cli::try_parse_from(["mentaldbg", "history"]).expect("`history` parses");
    execute(
        &cli,
        dir.path(),
        By::Person,
        Duration::ZERO,
        &mut io::empty(),
        &mut Closed(kind),
    )
}

#[test]
fn a_reader_that_quits_is_no_failure() {
    assert_eq!(
        history_printing_to(io::ErrorKind::BrokenPipe).unwrap(),
        Status::Success
    );
}

#[test]
fn output_that_cannot_be_written_fails_the_tool() {
    let error = history_printing_to(io::ErrorKind::StorageFull).unwrap_err();

    assert_eq!(error.to_string(), "cannot write the output");
}

/// The claim model's project with its witnesses in `.mental/runs/`, and the
/// path of its `DONE->RUNNING` witness.
fn claim() -> (tempfile::TempDir, String) {
    let dir = project("bug/claim");
    let witness = (searched(dir.path(), "bug/claim").into_iter())
        .find(|path| path.contains("--done--running--"))
        .expect("the claim's search finds the write DONE->RUNNING");
    (dir, witness)
}

fn journal(dir: &Path) -> String {
    fs::read_to_string(dir.join(JOURNAL)).expect("the journal reads")
}

/// F4, F8: `open` journals the run and shows step 0; `where` shows the
/// same, as JSON with `--json`.
#[test]
fn open_journals_the_run_and_where_shows_step_0() {
    let (dir, witness) = claim();

    let opened = stdout(&ran(dir.path(), &["open", &witness])).to_owned();

    let head = format!("{witness}: step 0 of 19 at the outcome level\nnothing has fired; ");
    assert!(opened.starts_with(&head), "{opened}");
    assert_eq!(stdout(&ran(dir.path(), &["where"])), opened);
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["where", "--json"])))
            .expect("`where --json` prints JSON");
    assert_eq!(json["run"], witness.as_str());
    assert_eq!(
        (json["position"].as_u64(), json["length"].as_u64()),
        (Some(0), Some(19))
    );
    assert_eq!(json["level"], "outcome");
    let entries = journal(dir.path());
    assert_eq!(entries.lines().count(), 1, "{entries}");
    assert!(
        entries.starts_with("{\"seq\":1,\"by\":\"person\",\"action\":{\"open\":{"),
        "{entries}"
    );
}

/// F4: a later `open` keeps the entries before it in `history`.
#[test]
fn a_later_open_keeps_the_entries_before_it() {
    let (dir, witness) = claim();

    stdout(&ran(dir.path(), &["open", &witness]));
    let moved = stdout(&ran(dir.path(), &["level", "move"])).to_owned();
    stdout(&ran(dir.path(), &["open", &witness]));

    assert!(
        moved.contains("step 0 of 19 at the move level\n"),
        "{moved}"
    );
    let listed = stdout(&ran(dir.path(), &["history"])).to_owned();
    let seqs: Vec<&str> = listed.lines().map(|line| &line[..2]).collect();
    assert_eq!(seqs, ["1 ", "2 ", "3 "], "{listed}");
    assert!(
        stdout(&ran(dir.path(), &["where"])).contains("at the outcome level"),
        "a later open starts at the top"
    );
}

/// F18: no `.mental/model/`: `mentalvm`'s load error, with its fix.
#[test]
fn an_action_without_a_model_gives_mentalvm_s_error() {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");

    assert_eq!(
        stderr(&ran(dir.path(), &["where"])),
        "error: there is no model in .mental/model/; run `mentalc build` in the project's root, \
         then run mentalvm there\n"
    );
}

#[test]
fn a_model_that_does_not_load_gives_mentalvm_s_error() {
    let dir = project("bug/claim");
    fs::write(dir.path().join(".mental/model/entity.jsonl"), "{\n").expect("writable");

    let error = stderr(&ran(dir.path(), &["where"])).to_owned();

    assert!(
        error.starts_with("error: .mental/model/entity.jsonl, line 1"),
        "{error}"
    );
}

#[test]
fn history_outside_a_project_says_where_to_run() {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");

    let error = stderr(&ran(dir.path(), &["history"])).to_owned();

    assert!(
        error.starts_with(
            "error: cannot open .mental/session.lock; run mentaldbg in a project's root, where \
             `mentalc build` wrote .mental/: "
        ),
        "{error}"
    );
}

/// F18: no session: `where`, `state`, `choices`, `flip` and `search` say
/// to `open` a run, naming each witness in `.mental/runs/`.
#[test]
fn where_with_no_session_names_open_and_the_witnesses() {
    let dir = project("bug/claim");
    let witnesses = searched(dir.path(), "bug/claim");

    for action in [
        &["where"][..],
        &["state"],
        &["choices"],
        &["flip"],
        &["search"],
        &["note", "x"],
        &["notes"],
    ] {
        assert_eq!(
            stderr(&ran(dir.path(), action)),
            format!(
                "error: no session: no run is open; open one with `mentaldbg open <run file>`: \
                 {}\n",
                witnesses.join(", ")
            )
        );
    }
}

/// F18: with no run files either, the error says that `mentalvm search`
/// writes them; the refused `level` journals nothing.
#[test]
fn level_with_no_session_and_no_runs_says_to_search() {
    let dir = project("bug/claim");

    assert_eq!(
        stderr(&ran(dir.path(), &["level", "goal"])),
        "error: no session: no run is open; `mentalvm search` writes a run file to \
         .mental/runs/ for each violation it finds: open one with `mentaldbg open <run file>`\n"
    );
    assert!(!dir.path().join(JOURNAL).exists());
}

/// F18: `.mental/runs/` holding no run file, only the lock `mentalvm`
/// leaves there and a folder, is as good as no run files.
#[test]
fn where_with_no_run_file_in_runs_says_to_search() {
    let dir = project("bug/claim");
    let runs = dir.path().join(".mental/runs");
    fs::create_dir_all(runs.join("folder.json")).expect("`.mental/` is writable");
    fs::write(runs.join(".lock"), "").expect("`.mental/runs/` is writable");

    let error = stderr(&ran(dir.path(), &["where"])).to_owned();

    assert!(
        error.starts_with("error: no session: no run is open; `mentalvm search` writes a run file"),
        "{error}"
    );
}

/// F18: a run that does not replay as it was made: `open` refuses it,
/// saying how to see where it parts, and journals nothing; the session's
/// unit tests check each verdict's text.
#[test]
fn open_of_a_run_that_does_not_replay_is_refused() {
    let (dir, witness) = claim();
    let mut run: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join(&witness)).expect("reads"))
            .expect("a run file is JSON");
    run["schedule"]
        .as_array_mut()
        .expect("a schedule")
        .remove(0);
    fs::write(dir.path().join("edited.json"), run.to_string()).expect("writable");

    let error = stderr(&ran(dir.path(), &["open", "edited.json"])).to_owned();

    assert!(
        error.starts_with("error: the run edited.json does not replay on this model: choice 1 "),
        "{error}"
    );
    assert!(
        error.ends_with("see where this one parts with `mentalvm run edited.json`\n"),
        "{error}"
    );
    assert!(!dir.path().join(JOURNAL).exists());
}

#[test]
fn open_of_a_missing_run_file_says_what_to_give() {
    let dir = project("bug/claim");

    let error = stderr(&ran(dir.path(), &["open", "nowhere.json"])).to_owned();

    assert!(
        error.starts_with(
            "error: cannot read the run file nowhere.json; give the path of a run file \
             `mentalvm search` or `mentalvm run` wrote: "
        ),
        "{error}"
    );
}

#[test]
fn open_of_a_file_that_is_not_a_run_names_it() {
    let dir = project("bug/claim");
    fs::write(dir.path().join("other.json"), "{}").expect("writable");

    let error = stderr(&ran(dir.path(), &["open", "other.json"])).to_owned();

    assert!(error.starts_with("error: other.json, "), "{error}");
}

/// A run file an older mentalvm wrote, with a 16-digit model hash, is
/// refused with `mentalvm`'s message, and journals nothing.
#[test]
fn open_refuses_a_run_file_an_older_mentalvm_wrote() {
    let (dir, witness) = claim();
    let text = fs::read_to_string(dir.path().join(&witness)).expect("reads");
    let (head, rest) = text.split_once('\n').expect("a run file has lines");
    let (_, rest) = rest.split_once('\n').expect("a run file has lines");
    let old = format!("{head}\n  \"model\": \"0123456789abcdef\",\n{rest}");
    fs::write(dir.path().join("old.json"), old).expect("writable");

    let output = ran(dir.path(), &["open", "old.json"]);

    assert_eq!(output.status.code(), Some(2));
    let error = stderr(&output).to_owned();
    assert!(
        error.starts_with("error: old.json, line 2, column 29: the model hash"),
        "{error}"
    );
    assert!(error.contains("written by an older mentalvm"), "{error}");
    assert!(!dir.path().join(JOURNAL).exists());
}

/// F8: a level the model lacks is refused, naming the levels it has, and
/// journals nothing.
#[test]
fn level_the_model_lacks_is_refused_and_not_journaled() {
    let dir = project("bug/zero-time-cycle");
    let witnesses = searched(dir.path(), "bug/zero-time-cycle");
    stdout(&ran(dir.path(), &["open", &witnesses[0]]));
    let before = journal(dir.path());

    let error = stderr(&ran(dir.path(), &["level", "goal"])).to_owned();

    assert!(
        error.starts_with(
            "error: .mental/model/level.jsonl: the model has no goal level to fold to, only \
             activation, move; "
        ),
        "{error}"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F18: the model changed since `open`, here its move level dropped:
/// `where`, `level`, the moves, `state`, `choices`, `choose`, `flip`,
/// `search` and `save` say to `open` again and journal nothing, while
/// `history`, `run` and `open` work, and `where` after either. A `run`
/// starts the session over, as an `open` does, so the `level move` before
/// it no longer counts.
#[test]
fn a_model_changed_since_open_says_to_open_again() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["level", "move"]));
    stdout(&ran(dir.path(), &["note", "before", "the", "rebuild"]));
    let levels = dir.path().join(".mental/model/level.jsonl");
    let text = fs::read_to_string(&levels).expect("reads");
    let kept: String = (text.split_inclusive('\n'))
        .filter(|line| !line.contains("/level:move"))
        .collect();
    assert_ne!(kept, text);
    fs::write(&levels, kept).expect("writable");

    for action in [
        &["where"][..],
        &["level", "goal"],
        &["next"],
        &["goto", "3"],
        &["state"],
        &["choices"],
        &["choose", "1"],
        &["flip"],
        &["search"],
        &["search", "--open", "1"],
        &["save", "run.json"],
        &["note", "x"],
    ] {
        let error = stderr(&ran(dir.path(), action)).to_owned();
        assert!(
            error.starts_with(&format!(
                "error: the model changed since {witness} was opened: "
            )),
            "{error}"
        );
        assert!(
            error.contains("open a run again with `mentaldbg open <run file>`"),
            "{error}"
        );
    }
    assert_eq!(stdout(&ran(dir.path(), &["history"])).lines().count(), 3);
    assert_eq!(
        stdout(&ran(dir.path(), &["notes"])),
        "step 0, by person: before the rebuild\n"
    );
    stdout(&ran(dir.path(), &["run"]));
    stdout(&ran(dir.path(), &["where"]));
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["where"]));
}

/// F18: the lock held past its wait: an error saying another `mentaldbg`
/// holds it, within 7 s, for an action that only reads the session, as
/// `where`, `choices` and `search`, and one that appends, as `flip`. The
/// actions wait at once, so the test lasts one wait.
#[test]
fn the_lock_held_past_its_wait_is_an_error() {
    let (dir, witness) = claim();
    let path = dir.path();
    stdout(&ran(path, &["open", &witness]));
    let lock = File::create(path.join(".mental/session.lock")).expect("writable");
    lock.lock().expect("no one else holds the lock");

    let outputs = thread::scope(|scope| {
        let waiting = ["where", "choices", "search", "flip"].map(|action| {
            let output = scope
                .spawn(move || ran_within(binary(path, &[action]), "", Duration::from_secs(7)));
            (action, output)
        });
        waiting.map(|(action, output)| (action, output.join().expect("the action ran")))
    });

    for (action, output) in outputs {
        let error = stderr(&output).to_owned();
        assert!(
            error
                == "error: another mentaldbg holds .mental/session.lock; wait for it, or end it\n",
            "{action}: {error}"
        );
    }
}

/// F18: a journal that cannot be appended to is an error, and the session
/// stays as it was.
#[test]
fn a_journal_that_cannot_be_appended_to_is_an_error() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let path = dir.path().join(JOURNAL);
    let mut permissions = fs::metadata(&path)
        .expect("the journal is there")
        .permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions).expect("the journal's mode can be set");

    let error = stderr(&ran(dir.path(), &["level", "goal"])).to_owned();

    assert!(
        error.starts_with(
            "error: cannot append to .mental/session.jsonl; check that it is a file you may \
             write: "
        ),
        "{error}"
    );
    assert_eq!(journal(dir.path()).lines().count(), 1);
}

/// Review focus 1: two sides acting at once both land whole, each with its
/// own `seq`, in the order they took the lock, and the session is the fold
/// of both: its level is the last one journaled.
#[test]
fn two_processes_appending_at_once_get_distinct_seqs() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let deadline = Instant::now() + Duration::from_secs(60);

    thread::scope(|scope| {
        for level in ["move", "goal"] {
            let dir = dir.path();
            scope.spawn(move || {
                for _ in 0..20 {
                    let left = deadline.saturating_duration_since(Instant::now());
                    stdout(&ran_within(binary(dir, &["level", level]), "", left));
                }
            });
        }
    });

    let entries = journal(dir.path());
    let seqs: Vec<u64> = (entries.lines())
        .map(|line| {
            let entry: serde_json::Value = serde_json::from_str(line).expect("each line parses");
            entry["seq"].as_u64().expect("each entry has its seq")
        })
        .collect();
    assert_eq!(seqs, (1..=41).collect::<Vec<u64>>());
    let last: serde_json::Value =
        serde_json::from_str(entries.lines().last().expect("41 lines")).expect("it parses");
    let place: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["where", "--json"])))
            .expect("`where --json` prints JSON");
    assert_eq!(
        place["level"], last["action"]["level"],
        "each side folds both"
    );
}

/// Review focus 2: a torn last line is refused, naming it, and the journal's
/// bytes are left as they were.
#[test]
fn a_torn_last_line_is_refused_and_left_as_it_was() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let path = dir.path().join(JOURNAL);
    let mut journal = fs::OpenOptions::new()
        .append(true)
        .open(&path)
        .expect("appendable");
    journal.write_all(b"{\"seq\": 9").expect("appendable");
    let torn = fs::read(&path).expect("reads");

    let error = stderr(&ran(dir.path(), &["where"])).to_owned();

    assert!(
        error.starts_with(
            "error: line 2, column 10 of .mental/session.jsonl: the line does not end with a \
             newline"
        ),
        "{error}"
    );
    assert_eq!(fs::read(&path).expect("reads"), torn);
}

/// The exit code of `output`, and what it printed to stdout.
fn exited(output: &Output) -> (Option<i32>, String) {
    let printed = String::from_utf8(output.stdout.clone()).expect("mentaldbg prints UTF-8");
    (output.status.code(), printed)
}

/// F5, exit codes: a move that lands on the step that ends the run in a
/// violation exits 1, and shows where it landed; one that lands before it
/// exits 0.
#[test]
fn moving_onto_the_violation_exits_1() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));

    let (code, landed) = exited(&ran(dir.path(), &["goto", "19"]));
    assert_eq!(code, Some(1), "{landed}");
    assert_eq!(landed, stdout(&ran(dir.path(), &["where"])));
    assert!(
        landed.starts_with(&format!("{witness}: step 19 of 19 at the outcome level\n")),
        "{landed}"
    );

    let (code, landed) = exited(&ran(dir.path(), &["goto", "18"]));
    assert_eq!(code, Some(0), "{landed}");
    assert!(landed.contains("step 18 of 19"), "{landed}");
    assert_eq!(journal(dir.path()).lines().count(), 3);
}

/// Review focus 5: `goto` past the run's end is an error that gives the
/// range of steps, and journals nothing.
#[test]
fn goto_past_the_end_is_refused_and_not_journaled() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let before = journal(dir.path());

    assert_eq!(
        stderr(&ran(dir.path(), &["goto", "20"])),
        "error: the run has no step 20: go to a step from 0 to 19\n"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F5: a move with nowhere to go says so, exits 0 even at the violation's
/// step, and journals nothing.
#[test]
fn next_at_the_end_says_so_and_journals_nothing() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    assert_eq!(exited(&ran(dir.path(), &["goto", "19"])).0, Some(1));
    let before = journal(dir.path());

    assert_eq!(
        stdout(&ran(dir.path(), &["next"])),
        "already at step 19 of 19\n"
    );
    assert_eq!(
        stdout(&ran(dir.path(), &["next", "--json"])),
        "{\"already\":{\"position\":19,\"length\":19}}\n"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F3, F5: each move is journaled under its name by the one who took it,
/// and shows where it landed, as JSON with `--json` as `where --json`
/// shows it.
#[test]
fn each_move_is_journaled_and_shows_where_it_landed() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let moves = [
        (&["level", "move"][..], "{\"level\":\"move\"}"),
        (&["next"], "{\"next\":{}}"),
        (&["step"], "{\"step\":{}}"),
        (&["back-next"], "{\"back-next\":{}}"),
        (&["back-step"], "{\"back-step\":{}}"),
        (&["finish"], "{\"finish\":{}}"),
        (&["back-finish"], "{\"back-finish\":{}}"),
        (&["goto", "13", "--json"], "{\"goto\":{\"step\":13}}"),
    ];

    for (seq, (args, _)) in (2..).zip(moves) {
        let landed = stdout(&ran(dir.path(), args)).to_owned();
        let place = if args.contains(&"--json") {
            stdout(&ran(dir.path(), &["where", "--json"])).to_owned()
        } else {
            stdout(&ran(dir.path(), &["where"])).to_owned()
        };
        assert_eq!(landed, place, "seq {seq}, {args:?}");
    }

    let listed = stdout(&ran(dir.path(), &["history", "--since", "1"])).to_owned();
    let expected: Vec<String> = (2..)
        .zip(moves)
        .map(|(seq, (_, action))| format!("{seq} person {action}"))
        .collect();
    assert_eq!(listed.lines().collect::<Vec<_>>(), expected);
}

/// F9, F12: `state` shows the state at the position, its store resolved
/// from the focus, and its hint, followed as printed, lists the next page;
/// as JSON with `--json`. It journals nothing, and refuses a store that is
/// no store. At the step that ended the run it shows the state after the
/// step before.
#[test]
fn state_shows_the_position_and_journals_nothing() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["goto", "14"]));
    stdout(&ran(dir.path(), &["cd", "reports/db"]));
    let before = journal(dir.path());

    let first = stdout(&ran(
        dir.path(),
        &["state", "--store", "store:report", "--limit", "1"],
    ))
    .to_owned();
    let hint = (first.lines())
        .find_map(|line| line.strip_prefix("more activations remain: list them with "))
        .expect("a hint names the next page's arguments");
    let next = stdout(&ran(dir.path(), &hint.split(' ').collect::<Vec<_>>())).to_owned();
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["state", "--json"]))).expect("JSON");
    let refused = stderr(&ran(
        dir.path(),
        &["state", "--store", "store:report/var:status"],
    ))
    .to_owned();

    assert!(
        first.starts_with(
            "state after step 14 of 19\nrow reports/db/store:report r1: var:status=RUNNING\n\
             activation a2 "
        ),
        "{first}"
    );
    assert_eq!(
        hint,
        "state --store /reports/db/store:report --limit 1 --activations-cursor 1"
    );
    assert!(next.contains("\nactivation a3 "), "{next}");
    assert!(!next.contains("activation a2 "), "{next}");
    assert_eq!(
        (&json["position"], &json["after"]),
        (&14.into(), &14.into())
    );
    assert_eq!(json["activations"]["items"][1]["name"], "a3");
    assert!(
        refused.starts_with(
            "error: `store:report/var:status` names reports/db/store:report/var:status, a \
             state_var, where `--store` needs a store: "
        ),
        "{refused}"
    );
    assert_eq!(journal(dir.path()), before);

    assert_eq!(exited(&ran(dir.path(), &["goto", "19"])).0, Some(1));
    let ended = stdout(&ran(dir.path(), &["state"])).to_owned();

    assert!(
        ended.starts_with("state after step 18 of 19; step 19 ended the run, "),
        "{ended}"
    );
}

/// F18: `state` reads the model's index only for `--store`: with an
/// unreadable `.mental/anchors.jsonl`, no session still says so, a plain
/// `state` shows the state, and `--store` names the file.
#[test]
fn state_reads_the_index_only_for_a_store() {
    let (dir, witness) = claim();
    fs::create_dir(dir.path().join(".mental/anchors.jsonl")).expect("`.mental/` is writable");

    let none = stderr(&ran(dir.path(), &["state"])).to_owned();
    stdout(&ran(dir.path(), &["open", &witness]));
    let plain = stdout(&ran(dir.path(), &["state"])).to_owned();
    let store = stderr(&ran(
        dir.path(),
        &["state", "--store", "reports/db/store:report"],
    ))
    .to_owned();

    assert!(none.starts_with("error: no session: "), "{none}");
    assert!(plain.starts_with("state after step 0 of 19\n"), "{plain}");
    assert!(
        store.starts_with("error: cannot read .mental/anchors.jsonl; "),
        "{store}"
    );
}

/// F10: `cd` journals the ID it resolved, only when the focus changes, and
/// `ls` and `show` start from it; `cd` alone goes to the model's root.
#[test]
fn cd_journals_the_focus_and_ls_and_show_start_from_it() {
    let dir = project("bug/claim");

    let went = stdout(&ran(dir.path(), &["cd", "reports/worker"])).to_owned();
    let again = stdout(&ran(dir.path(), &["cd", "/reports/worker", "--json"])).to_owned();
    let listed = stdout(&ran(dir.path(), &["ls"])).to_owned();
    let shown = stdout(&ran(dir.path(), &["show", "port:generate-report"])).to_owned();
    let root = stdout(&ran(dir.path(), &["cd"])).to_owned();

    assert_eq!(went, "at /reports/worker\n");
    assert_eq!(again, "{\"focus\":\"reports/worker\"}\n");
    assert_eq!(listed.lines().count(), 7, "{listed}");
    assert!(
        listed.contains("reports/worker/beh:generate-report\n"),
        "{listed}"
    );
    assert!(
        shown.starts_with("reports/worker/port:generate-report\nkind: provided\n"),
        "{shown}"
    );
    assert_eq!(root, "at /\n");
    assert_eq!(
        journal(dir.path()),
        "{\"seq\":1,\"by\":\"person\",\"action\":{\"cd\":{\"id\":\"reports/worker\"}}}\n\
         {\"seq\":2,\"by\":\"person\",\"action\":{\"cd\":{\"id\":null}}}\n"
    );
    assert_eq!(stdout(&ran(dir.path(), &["ls"])), "reports\n");
}

/// F10: a `cd` to an ID the model lacks is refused with the IDs nearest it,
/// and journals nothing.
#[test]
fn a_refused_cd_journals_nothing() {
    let dir = project("bug/claim");

    let error = stderr(&ran(dir.path(), &["cd", "reports/wrk"])).to_owned();

    assert!(
        error.starts_with("error: the model has no ID reports/wrk; the nearest: reports/worker, "),
        "{error}"
    );
    assert!(
        error.ends_with("; run `mentaldbg ls` to list the IDs under the focus\n"),
        "{error}"
    );
    assert!(!dir.path().join(JOURNAL).exists());
}

/// F10, F12: `ls` pages its IDs, and its hint, followed as printed, lists
/// the next page; as JSON, a page of IDs.
#[test]
fn ls_pages_and_its_hint_lists_the_next_page() {
    let dir = project("bug/claim");

    let first = stdout(&ran(dir.path(), &["ls", "reports/worker", "--limit", "5"])).to_owned();
    let (listed, hint) = first
        .rsplit_once("more IDs remain: list them with ")
        .unwrap();
    let args: Vec<&str> = hint.trim_end().split(' ').collect();
    let rest = stdout(&ran(dir.path(), &args)).to_owned();

    assert_eq!(listed.lines().count(), 5, "{first}");
    assert_eq!(
        args,
        ["ls", "/reports/worker", "--limit", "5", "--cursor", "5"]
    );
    assert_eq!(rest.lines().count(), 2, "{rest}");
    assert_eq!(
        stdout(&ran(dir.path(), &["ls", "--json"])),
        "{\"items\":[\"reports\"]}\n"
    );
}

/// F12: with no `--limit`, `ls` lists 50 IDs and its hint names none; the
/// hint, followed, lists the 51st.
#[test]
fn ls_pages_at_50_by_default() {
    let dir = project("bug/claim");
    let ports: Vec<String> = (1..=51)
        .map(|port| format!("{{\"id\":\"reports/extra/port:p{port}\"}}\n"))
        .collect();
    fs::write(dir.path().join(".mental/model/extra.jsonl"), ports.concat()).expect("writable");

    let listed = stdout(&ran(dir.path(), &["ls", "reports/extra"])).to_owned();
    let rest = stdout(&ran(
        dir.path(),
        &["ls", "/reports/extra", "--cursor", "50"],
    ))
    .to_owned();

    assert_eq!(listed.lines().count(), 51, "{listed}");
    assert!(
        listed.ends_with("more IDs remain: list them with ls /reports/extra --cursor 50\n"),
        "{listed}"
    );
    assert_eq!(rest, "reports/extra/port:p9\n");
}

/// F10: `show` prints a record's kind and name, its anchor from
/// `.mental/anchors.jsonl`, and as JSON the same; an ID with no record of
/// its own, as the system or the root, says to `ls` it.
#[test]
fn show_prints_the_record_and_refuses_an_id_without_one() {
    let dir = project("bug/claim");
    fs::write(
        dir.path().join(".mental/anchors.jsonl"),
        "{\"id\":\"reports/api\",\"path\":\"src/app/api.py\",\"lines\":[3,9],\"quote\":\"app\"}\n",
    )
    .expect("`.mental/` is writable");

    let shown = stdout(&ran(dir.path(), &["show", "reports/api"])).to_owned();
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["show", "reports/api", "--json"])))
            .expect("`show --json` prints JSON");

    assert_eq!(
        shown,
        "reports/api\nkind: service\nname: Report API\nanchor: src/app/api.py:3-9\n"
    );
    assert_eq!(
        (
            &json["kind"],
            &json["name"]["text"],
            &json["anchor"]["lines"]
        ),
        (
            &serde_json::json!("service"),
            &serde_json::json!("Report API"),
            &serde_json::json!([3, 9])
        )
    );
    assert_eq!(
        stderr(&ran(dir.path(), &["show", "reports"])),
        "error: /reports has no record of its own, only the IDs under it: list them with \
         `mentaldbg ls /reports`\n"
    );
    assert_eq!(
        stderr(&ran(dir.path(), &["show"])),
        "error: / has no record of its own, only the IDs under it: list them with \
         `mentaldbg ls /`\n"
    );
}

/// F4, F18: the focus carries over an `open`, and `cd`, `ls` and `show`
/// work when the model changed since it.
#[test]
fn navigating_works_over_an_open_and_a_changed_model() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["cd", "reports/db"]));
    stdout(&ran(dir.path(), &["open", &witness]));
    let entity = dir.path().join(".mental/model/entity.jsonl");
    let text = fs::read_to_string(&entity).expect("reads");
    fs::write(&entity, text.replace("Report API", "Report service")).expect("writable");

    let listed = stdout(&ran(dir.path(), &["ls"])).to_owned();
    let went = stdout(&ran(dir.path(), &["cd", "../api"])).to_owned();
    let shown = stdout(&ran(dir.path(), &["show"])).to_owned();

    assert_eq!(listed, "reports/db/store:report\n");
    assert_eq!(went, "at /reports/api\n");
    assert!(shown.contains("name: Report service\n"), "{shown}");
    assert!(
        stderr(&ran(dir.path(), &["where"])).starts_with("error: the model changed since "),
        "`where` still needs the model the run was opened on"
    );
}

/// F18: a focus a later build no longer has: `ls` and `show` say so,
/// naming the IDs nearest it, and `cd` goes away from it.
#[test]
fn a_focus_the_model_no_longer_has_says_to_cd_away() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["cd", "reports/db"]));
    stdout(&ran(dir.path(), &["open", &witness]));
    for file in fs::read_dir(dir.path().join(".mental/model")).expect("lists") {
        let path = file.expect("reads").path();
        let text = fs::read_to_string(&path).expect("reads");
        fs::write(&path, text.replace("reports/db", "reports/database")).expect("writable");
    }

    let listed = stderr(&ran(dir.path(), &["ls"])).to_owned();
    let shown = stderr(&ran(dir.path(), &["show"])).to_owned();
    let went = stdout(&ran(dir.path(), &["cd", "../api"])).to_owned();

    assert!(
        listed.starts_with(
            "error: the focus /reports/db is no longer in the model, which was built again \
             since `cd` went there; the nearest: reports/database, "
        ),
        "{listed}"
    );
    assert_eq!(shown, listed);
    assert_eq!(went, "at /reports/api\n");
}

/// F18: navigating with no `.mental/model/` says to build it.
#[test]
fn navigating_without_a_model_says_to_build_it() {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");

    let error = stderr(&ran(dir.path(), &["ls"])).to_owned();

    assert!(
        error.starts_with(
            "error: there is no model in .mental/model/; run `mentalc build` in the project's \
             root, then run mentaldbg there: "
        ),
        "{error}"
    );
}

/// F18: a model file or `.mental/anchors.jsonl` that cannot be read names
/// it and says to build again.
#[test]
fn a_model_file_that_cannot_be_read_names_it() {
    for (file, named) in [
        (
            ".mental/model/extra.jsonl",
            "error: cannot read .mental/model/extra.jsonl; ",
        ),
        (
            ".mental/anchors.jsonl",
            "error: cannot read .mental/anchors.jsonl; ",
        ),
    ] {
        let dir = project("bug/claim");
        fs::create_dir(dir.path().join(file)).expect("`.mental/` is writable");

        let error = stderr(&ran(dir.path(), &["ls"])).to_owned();

        assert!(
            error.starts_with(&format!("{named}run `mentalc build` to write it again: ")),
            "{error}"
        );
    }
}

/// F18: navigating checks `.mental/model/format.json` first: a model in
/// an older format, or none, says to build again; one in a newer format,
/// to build `mentaldbg` from `mentalc`'s checkout.
#[test]
fn navigating_a_model_of_another_format_says_to_build_it() {
    let dir = project("bug/claim");
    let format = dir.path().join(".mental/model/format.json");

    fs::write(&format, "not JSON").expect("writable");
    let not_a_format = stderr(&ran(dir.path(), &["ls"])).to_owned();
    fs::write(&format, "{\"version\":6}\n").expect("writable");
    let older = stderr(&ran(dir.path(), &["cd", "reports"])).to_owned();
    fs::write(&format, "{\"version\":999}\n").expect("writable");
    let newer = stderr(&ran(dir.path(), &["ls"])).to_owned();
    fs::remove_file(&format).expect("removable");
    let none = stderr(&ran(dir.path(), &["show"])).to_owned();

    assert_eq!(
        not_a_format,
        "error: `format.json` does not name a format version; run `mentalc build` to write the \
         model again\n"
    );
    assert!(
        older.starts_with("error: the model is in format version 6 and this build reads "),
        "{older}"
    );
    assert!(
        older.ends_with("; run `mentalc build` to write the model again\n"),
        "{older}"
    );
    assert!(
        newer.starts_with("error: the model is in format version 999 and this build reads "),
        "{newer}"
    );
    assert!(
        newer.ends_with(
            "; build `mentaldbg` from the same checkout as `mentalc`, which wrote the newer \
             format\n"
        ),
        "{newer}"
    );
    assert!(
        none.starts_with("error: there is no model in .mental/model/; run `mentalc build` "),
        "{none}"
    );
    assert!(!dir.path().join(JOURNAL).exists());
}

/// F10: a line of a model file that is no record names its file and line.
#[test]
fn a_model_line_that_is_no_record_names_it() {
    let dir = project("bug/claim");
    fs::write(dir.path().join(".mental/model/extra.jsonl"), "{}\n").expect("writable");

    let error = stderr(&ran(dir.path(), &["ls"])).to_owned();

    assert!(
        error.starts_with("error: line 1 of .mental/model/extra.jsonl: missing field `id`"),
        "{error}"
    );
}

/// The claim witness's first 7 steps as a run file in `dir`, which the
/// depth cap ends after them, in no violation; its path from `dir`.
fn capped_at_7(dir: &Path, witness: &str) -> String {
    let mut run: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.join(witness)).expect("reads"))
            .expect("a run file is JSON");
    run["bounds"]["max_depth"] = 7.into();
    run["schedule"]
        .as_array_mut()
        .expect("a schedule")
        .truncate(7);
    fs::write(dir.join("capped.json"), run.to_string()).expect("writable");
    "capped.json".to_owned()
}

/// F6, exit codes: `continue` stops where a breakpoint holds and exits 0;
/// with none ahead it goes to the run's end, here the depth cap's and no
/// violation, and exits 1; at the end it stays, exits 0 and journals
/// nothing. `back-continue` stops where one held, and with none before
/// goes to 0, exiting 0 both times. Each is journaled under its name.
#[test]
fn continue_with_no_break_ahead_exits_1() {
    let (dir, witness) = claim();
    let capped = capped_at_7(dir.path(), &witness);
    stdout(&ran(dir.path(), &["open", &capped]));
    stdout(&ran(
        dir.path(),
        &[
            "break",
            "reports/worker/beh:generate-report/move:callee-s-commit-0",
        ],
    ));

    let stops = [
        ("continue", 0, 6),
        ("continue", 1, 7),
        ("back-continue", 0, 6),
        ("back-continue", 0, 0),
    ];
    for (action, code, step) in stops {
        let (exited_with, landed) = exited(&ran(dir.path(), &[action]));
        assert_eq!(exited_with, Some(code), "{action}: {landed}");
        assert!(
            landed.starts_with(&format!(
                "{capped}: step {step} of 7 at the outcome level\n"
            )),
            "{action}: {landed}"
        );
        assert_eq!(landed, stdout(&ran(dir.path(), &["where"])));
    }
    stdout(&ran(dir.path(), &["goto", "7"]));
    let before = journal(dir.path());

    assert_eq!(
        stdout(&ran(dir.path(), &["continue"])),
        "already at step 7 of 7\n"
    );
    assert_eq!(journal(dir.path()), before);
    let listed = stdout(&ran(dir.path(), &["history", "--since", "2"])).to_owned();
    assert_eq!(
        listed,
        "3 person {\"continue\":{}}\n4 person {\"continue\":{}}\n5 person \
         {\"back-continue\":{}}\n6 person {\"back-continue\":{}}\n7 person \
         {\"goto\":{\"step\":7}}\n"
    );
}

/// F6: `break` resolves its IDs from the focus, journals the condition
/// with them whole and lists the breakpoints, as JSON with `--json`;
/// `breaks` lists them, numbered from 1; `delete` of a number none has is
/// refused with the list and journals nothing, and `delete 1` removes the
/// first, so the second is 1 after it.
#[test]
fn break_breaks_and_delete_keep_the_breakpoints() {
    let dir = project("bug/claim");
    stdout(&ran(dir.path(), &["cd", "reports/db/store:report"]));

    let set = stdout(&ran(dir.path(), &["break", "var:status", "=", "DONE"])).to_owned();
    let more = stdout(&ran(dir.path(), &["break", "DONE->RUNNING", "--json"])).to_owned();
    let listed = stdout(&ran(dir.path(), &["breaks"])).to_owned();
    let before = journal(dir.path());
    let refused = stderr(&ran(dir.path(), &["delete", "9"])).to_owned();
    let unchanged = journal(dir.path());
    let deleted = stdout(&ran(dir.path(), &["delete", "1"])).to_owned();
    let none = stdout(&ran(dir.path(), &["delete", "1", "--json"])).to_owned();

    let status = "reports/db/store:report/var:status";
    assert_eq!(set, format!("1 {status} = DONE\n"));
    assert_eq!(
        more,
        format!(
            "{{\"breaks\":[{{\"number\":1,\"condition\":{{\"var\":{{\"var\":\"{status}\",\
             \"value\":\"DONE\"}}}}}},{{\"number\":2,\"condition\":{{\"transition\":\
             {{\"from\":\"DONE\",\"to\":\"RUNNING\"}}}}}}]}}\n"
        )
    );
    assert_eq!(listed, format!("1 {status} = DONE\n2 DONE->RUNNING\n"));
    assert_eq!(
        refused,
        format!(
            "error: there is no breakpoint 9: 1 {status} = DONE, 2 DONE->RUNNING; delete one by \
             its number\n"
        )
    );
    assert_eq!(unchanged, before);
    assert_eq!(
        deleted,
        format!("deleted 1 {status} = DONE\n1 DONE->RUNNING\n")
    );
    assert_eq!(
        none,
        "{\"deleted\":{\"number\":1,\"condition\":{\"transition\":{\"from\":\"DONE\",\
         \"to\":\"RUNNING\"}}},\"breaks\":[]}\n"
    );
    assert_eq!(stdout(&ran(dir.path(), &["breaks"])), "no breakpoints\n");
    let journaled: Vec<String> = journal(dir.path())
        .lines()
        .skip(1)
        .map(str::to_owned)
        .collect();
    assert_eq!(
        journaled,
        [
            format!(
                "{{\"seq\":2,\"by\":\"person\",\"action\":{{\"break\":{{\"var\":{{\"var\":\
                 \"{status}\",\"value\":\"DONE\"}}}}}}}}"
            ),
            "{\"seq\":3,\"by\":\"person\",\"action\":{\"break\":{\"transition\":{\"from\":\
             \"DONE\",\"to\":\"RUNNING\"}}}}"
                .to_owned(),
            "{\"seq\":4,\"by\":\"person\",\"action\":{\"delete\":{\"number\":1}}}".to_owned(),
            "{\"seq\":5,\"by\":\"person\",\"action\":{\"delete\":{\"number\":1}}}".to_owned(),
        ]
    );
}

/// F6: a `break` on an ID the model lacks is refused with the IDs nearest
/// it, one on an ID of the wrong kind with its kind, and one of no form
/// with the forms; none journals anything.
#[test]
fn break_on_an_unknown_id_is_refused() {
    let dir = project("bug/claim");

    let unknown = stderr(&ran(dir.path(), &["break", "reports/wrk", "=", "DONE"])).to_owned();
    let formless = stderr(&ran(dir.path(), &["break", "DONE", "to", "RUNNING"])).to_owned();
    let behavior = stderr(&ran(
        dir.path(),
        &["break", "reports/worker/beh:generate-report"],
    ))
    .to_owned();

    assert!(
        unknown
            .starts_with("error: the model has no ID reports/wrk; the nearest: reports/worker, "),
        "{unknown}"
    );
    assert!(
        formless.starts_with("error: `DONE to RUNNING` is no break condition: give "),
        "{formless}"
    );
    assert!(
        behavior.contains(", a behavior, where the condition needs a node or a move: "),
        "{behavior}"
    );
    assert!(!dir.path().join(JOURNAL).exists());
}

/// F4, F18: the breakpoints carry over an `open`, and `break`, `breaks`
/// and `delete` work when the model changed since it, while `continue`
/// refuses, as it reads the run.
#[test]
fn breakpoints_work_over_an_open_and_a_changed_model() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["break", "violation"]));
    stdout(&ran(dir.path(), &["open", &witness]));
    let (code, landed) = exited(&ran(dir.path(), &["continue"]));
    assert_eq!(code, Some(1), "{landed}");
    assert!(landed.contains("step 19 of 19"), "{landed}");
    let entity = dir.path().join(".mental/model/entity.jsonl");
    let text = fs::read_to_string(&entity).expect("reads");
    fs::write(&entity, text.replace("Report API", "Report service")).expect("writable");

    let set = stdout(&ran(dir.path(), &["break", "PENDING->RUNNING"])).to_owned();
    let deleted = stdout(&ran(dir.path(), &["delete", "1"])).to_owned();
    let listed = stdout(&ran(dir.path(), &["breaks"])).to_owned();

    assert_eq!(set, "1 violation\n2 PENDING->RUNNING\n");
    assert_eq!(deleted, "deleted 1 violation\n1 PENDING->RUNNING\n");
    assert_eq!(listed, "1 PENDING->RUNNING\n");
    assert!(
        stderr(&ran(dir.path(), &["back-continue"])).starts_with("error: the model changed since "),
        "`back-continue` still needs the model the run was opened on"
    );
}

/// F7, F12: `choices` lists the choices offered for the next step,
/// numbered, the run's own marked, and journals nothing; a refused `choose`
/// journals nothing; `flip` forks the run, lands after the step it fires,
/// shows where as `where` does, and is journaled.
#[test]
fn choices_lists_and_choose_and_flip_fork_the_run() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["goto", "11"]));
    let before = journal(dir.path());

    let listed = stdout(&ran(dir.path(), &["choices"])).to_owned();
    let lines: Vec<&str> = listed.lines().collect();
    assert_eq!(lines.len(), 3, "{listed}");
    assert_eq!(lines[0], "choices for step 12, after step 11 of 19:");
    assert!(lines[1].starts_with("1 (the run's): 12 "), "{listed}");
    assert!(lines[2].starts_with("2: 12 "), "{listed}");
    let paged = stdout(&ran(dir.path(), &["choices", "--limit", "1"])).to_owned();
    assert_eq!(
        paged,
        format!(
            "{}\n{}\nmore choices remain: list them with choices --limit 1 --cursor 1\n",
            lines[0], lines[1]
        )
    );
    assert_eq!(
        stdout(&ran(
            dir.path(),
            &["choices", "--limit", "1", "--cursor", "1"]
        )),
        format!("{}\n{}\n", lines[0], lines[2])
    );
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["choices", "--json"])))
            .expect("`choices --json` prints JSON");
    assert_eq!(
        (&json["position"], &json["length"]),
        (&11.into(), &19.into())
    );
    assert_eq!(json["items"][0]["number"], 1);
    assert_eq!(json["items"][0]["own"], true);
    assert_eq!(json["items"][1]["own"], false);
    assert_eq!(
        json["items"][1]["line"].as_str(),
        lines[2].strip_prefix("2: ")
    );
    let error = stderr(&ran(dir.path(), &["choose", "3"])).to_owned();
    assert_eq!(
        error,
        format!(
            "error: there is no choice 3 for step 12: choose one by its number, as `mentaldbg \
             choices` lists them:\n{}\n{}\n",
            lines[1], lines[2]
        )
    );
    assert_eq!(journal(dir.path()), before);

    let flipped = stdout(&ran(dir.path(), &["flip"])).to_owned();

    assert!(
        flipped.starts_with(&format!("{witness} forked at 11: step 12 of ")),
        "{flipped}"
    );
    assert_eq!(flipped, stdout(&ran(dir.path(), &["where"])));
    let history = stdout(&ran(dir.path(), &["history", "--since", "2"])).to_owned();
    assert_eq!(history, "3 person {\"flip\":{\"step\":11}}\n");
}

/// F7, exit codes: a `choose` that fires the step that ends the run in a
/// violation exits 1, as a move landing there does, and is journaled;
/// `choices` there says to go back first.
#[test]
fn choosing_the_violation_exits_1() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["goto", "18"]));

    let (code, landed) = exited(&ran(dir.path(), &["choose", "1"]));

    assert_eq!(code, Some(1), "{landed}");
    assert!(
        landed.starts_with(&format!("{witness} forked at 18: step 19 of 19 ")),
        "{landed}"
    );
    assert!(
        journal(dir.path()).ends_with("\"action\":{\"choose\":{\"k\":1,\"step\":18}}}\n"),
        "{}",
        journal(dir.path())
    );
    let error = stderr(&ran(dir.path(), &["choices"])).to_owned();
    assert!(
        error.starts_with("error: nothing is offered after step 19, where the run ends: "),
        "{error}"
    );
}

/// F13, F4: `run` journals a fresh run of the acceptance bounds and shows
/// step 0, exiting 0; it needs no run open and works over a changed model.
#[test]
fn run_journals_a_fresh_run_and_shows_step_0() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["break", "violation"]));

    let fresh = stdout(&ran(dir.path(), &["run"])).to_owned();

    assert!(fresh.starts_with("run: step 0 of "), "{fresh}");
    assert!(fresh.contains(" at the outcome level\n"), "{fresh}");
    assert_eq!(stdout(&ran(dir.path(), &["where"])), fresh);
    let entries = journal(dir.path());
    let last = entries.lines().last().expect("`run` is journaled");
    assert!(
        last.starts_with("{\"seq\":3,\"by\":\"person\",\"action\":{\"run\":{\"name\":\"run\","),
        "{last}"
    );
    assert!(last.contains("\"schedule\":[]"), "{last}");
    assert_eq!(stdout(&ran(dir.path(), &["breaks"])).lines().count(), 1);
}

/// F13, F12, exit codes: `search` from 13 of the claim witness lists the
/// write `DONE->RUNNING` with a page hint naming `--limit` and `--cursor`,
/// as one JSON object with `--json`, journals nothing and exits 0; `search
/// --open 1` journals an `open` of its first violation's run at 0.
#[test]
fn search_lists_the_violations_and_open_journals_one() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["goto", "13"]));
    let before = journal(dir.path());

    let listed = stdout(&ran(dir.path(), &["search"])).to_owned();

    let lines: Vec<&str> = listed.lines().collect();
    assert_eq!(lines.len(), 4, "{listed}");
    assert!(
        lines[0].starts_with("searched from step 13 of 19 within the run's bounds: explored "),
        "{listed}"
    );
    assert!(lines[1].starts_with("1: "), "{listed}");
    assert!(listed.contains("DONE->RUNNING"), "{listed}");
    assert_eq!(journal(dir.path()), before);
    let paged = stdout(&ran(dir.path(), &["search", "--limit", "1"])).to_owned();
    assert_eq!(
        paged,
        format!(
            "{}\n{}\nmore violations remain: list them with search --limit 1 --cursor 1\n",
            lines[0], lines[1]
        )
    );
    assert_eq!(
        stdout(&ran(dir.path(), &["search", "--cursor", "2"])),
        format!("{}\n{}\n", lines[0], lines[3])
    );
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["search", "--json"])))
            .expect("`search --json` prints JSON");
    assert_eq!(json["position"], 13);
    assert_eq!(json["items"][0]["number"], 1);
    assert_eq!(
        json["items"][0]["line"].as_str(),
        lines[1].strip_prefix("1: ")
    );

    let (code, opened) = exited(&ran(dir.path(), &["search", "--open", "1"]));

    assert_eq!(code, Some(0), "{opened}");
    assert!(
        opened.starts_with(&format!(
            "{witness} searched from 13: violation 1: step 0 of "
        )),
        "{opened}"
    );
    let entries = journal(dir.path());
    assert_eq!(entries.lines().count(), 3, "{entries}");
    assert!(
        entries
            .lines()
            .last()
            .unwrap()
            .starts_with("{\"seq\":3,\"by\":\"person\",\"action\":{\"open\":{"),
        "{entries}"
    );
}

/// F13: a search the run's bounds cut short says which cap stopped it,
/// and one that finds nothing says so.
#[test]
fn a_search_says_when_a_cap_stopped_it_or_it_found_nothing() {
    let (dir, witness) = claim();
    let capped = capped_at_7(dir.path(), &witness);
    stdout(&ran(dir.path(), &["open", &capped]));
    stdout(&ran(dir.path(), &["goto", "7"]));

    let listed = stdout(&ran(dir.path(), &["search"])).to_owned();

    assert!(
        listed.ends_with(
            "no violation within the run's bounds\nthe search stopped at the run's \
             --max-depth bound before it explored everything\n"
        ),
        "{listed}"
    );
}

/// F13: `save` writes the run, here forked by `flip`, as a run file that
/// `mentalvm` replays to the end, every choice matched; it journals
/// nothing.
#[test]
fn save_writes_a_run_file_mentalvm_replays() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["goto", "11"]));
    stdout(&ran(dir.path(), &["flip"]));
    let before = journal(dir.path());

    assert_eq!(
        stdout(&ran(dir.path(), &["save", "forked.json"])),
        "wrote forked.json\n"
    );

    assert_eq!(journal(dir.path()), before);
    let files = mentalvm::read_model(dir.path()).expect("the project has a model");
    let program = mentalvm::load(&files).expect("the claim model loads");
    let text = fs::read_to_string(dir.path().join("forked.json")).expect("`save` wrote it");
    let saved = mentalvm::from_json(&text).expect("`save` writes a run file");
    assert_eq!(saved.model, mentalvm::model_hash(&files));
    let replayed = mentalvm::run(&program, &saved.schedule, &saved.bounds);
    assert!(
        (replayed.verdicts.iter()).all(|verdict| *verdict == mentalvm::Verdict::Matched),
        "{:?}",
        replayed.verdicts
    );
    assert_eq!(replayed.steps.len(), saved.schedule.len());
    let json: serde_json::Value =
        serde_json::from_str(stdout(&ran(dir.path(), &["save", "again.json", "--json"])))
            .expect("`save --json` prints JSON");
    assert_eq!(json, serde_json::json!({ "wrote": "again.json" }));
}

/// F13: `save` to a path that exists leaves the file as it was, says to
/// pick another path and journals nothing.
#[test]
fn save_refuses_an_existing_path() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    fs::write(dir.path().join("mine.json"), "mine").expect("writable");
    let before = journal(dir.path());

    let error = stderr(&ran(dir.path(), &["save", "mine.json"])).to_owned();

    assert_eq!(
        error,
        "error: mine.json already exists: save to another path, as mentaldbg never overwrites \
         a file\n"
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("mine.json")).expect("reads"),
        "mine"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F13: `save` that cannot write, here into a folder that is a file, says
/// so and what to give instead.
#[test]
fn save_that_cannot_write_says_so() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    fs::write(dir.path().join("plain"), "").expect("writable");

    let error = stderr(&ran(dir.path(), &["save", "plain/run.json"])).to_owned();

    assert!(
        error.starts_with(
            "error: cannot write the run file plain/run.json; save to a path in a folder you \
             may write: "
        ),
        "{error}"
    );
}

/// F11, F12: `note` pins its words, joined by one space, to the position,
/// shows the note and journals it with its step and who took it; `notes`
/// lists each with its step and `by`, a page at a time with a hint naming
/// `--limit` and `--cursor`, as one JSON object with `--json`, and journals
/// nothing.
#[test]
fn note_pins_a_note_and_notes_lists_them() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));

    let pinned = stdout(&ran(dir.path(), &["note", "starts", "PENDING"])).to_owned();
    stdout(&ran(dir.path(), &["goto", "14"]));
    let cli = Cli::try_parse_from(["mentaldbg", "note", " the second  claim", "--json"])
        .expect("`note` parses");
    let mut by_agent = Vec::new();
    let status = execute(
        &cli,
        dir.path(),
        By::Agent,
        Duration::ZERO,
        &mut io::empty(),
        &mut by_agent,
    )
    .expect("an agent's note");
    let before = journal(dir.path());
    let listed = stdout(&ran(dir.path(), &["notes"])).to_owned();
    let first = stdout(&ran(dir.path(), &["notes", "--limit", "1"])).to_owned();
    let second = stdout(&ran(
        dir.path(),
        &["notes", "--limit", "1", "--cursor", "1"],
    ))
    .to_owned();
    let json = stdout(&ran(dir.path(), &["notes", "--json", "--limit", "1"])).to_owned();

    assert_eq!(pinned, "step 0, by person: starts PENDING\n");
    assert_eq!(status, Status::Success);
    assert_eq!(
        String::from_utf8(by_agent).expect("UTF-8"),
        "{\"step\":14,\"by\":\"agent\",\"text\":\" the second  claim\"}\n"
    );
    assert_eq!(
        before.lines().last(),
        Some(
            "{\"seq\":4,\"by\":\"agent\",\"action\":{\"note\":{\"step\":14,\"text\":\
             \" the second  claim\"}}}"
        )
    );
    assert_eq!(
        listed,
        "step 0, by person: starts PENDING\nstep 14, by agent:  the second  claim\n"
    );
    assert_eq!(
        first,
        "step 0, by person: starts PENDING\n\
         more notes remain: list them with notes --limit 1 --cursor 1\n"
    );
    assert_eq!(second, "step 14, by agent:  the second  claim\n");
    assert_eq!(
        json,
        "{\"items\":[{\"step\":0,\"by\":\"person\",\"text\":\"starts PENDING\"}],\
         \"cursor\":\"1\"}\n"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F4, F11: the notes belong to their run: after a later `open`, `run` or
/// `search --open`, `notes` lists none, while `history` still holds each.
#[test]
fn notes_belong_to_their_run() {
    let (dir, witness) = claim();

    for opener in [
        &["open", &witness][..],
        &["run"],
        &["search", "--open", "1"],
    ] {
        stdout(&ran(dir.path(), &["open", &witness]));
        stdout(&ran(dir.path(), &["note", "one"]));
        stdout(&ran(dir.path(), &["goto", "3"]));
        stdout(&ran(dir.path(), &["note", "two"]));

        stdout(&ran(dir.path(), opener));

        assert_eq!(stdout(&ran(dir.path(), &["notes"])), "no notes\n");
        let history = stdout(&ran(dir.path(), &["history"])).to_owned();
        assert!(
            history.contains(" person {\"note\":{\"step\":0,\"text\":\"one\"}}\n"),
            "{history}"
        );
        assert!(
            history.contains(" person {\"note\":{\"step\":3,\"text\":\"two\"}}\n"),
            "{history}"
        );
    }
}

/// F4, F7, F11: a fork keeps only the notes at the steps both runs share:
/// of a note at 0 and one at 19 of the witness, a `flip` at 11 keeps the
/// one at 0, and journals the step it forks at.
#[test]
fn a_fork_keeps_the_notes_up_to_its_step() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["note", "at", "the", "start"]));
    assert_eq!(exited(&ran(dir.path(), &["goto", "19"])).0, Some(1));
    stdout(&ran(dir.path(), &["note", "the", "illegal", "write"]));
    stdout(&ran(dir.path(), &["goto", "11"]));

    stdout(&ran(dir.path(), &["flip"]));

    assert_eq!(
        stdout(&ran(dir.path(), &["notes"])),
        "step 0, by person: at the start\n"
    );
    assert!(
        journal(dir.path()).ends_with("\"action\":{\"flip\":{\"step\":11}}}\n"),
        "{}",
        journal(dir.path())
    );
}

/// F3, F11: `history --since 3` lists the entries after the third, a note
/// among them.
#[test]
fn history_since_3_lists_the_entries_after_the_third() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    stdout(&ran(dir.path(), &["note", "starts", "PENDING"]));
    stdout(&ran(dir.path(), &["goto", "14"]));
    stdout(&ran(dir.path(), &["note", "the", "second", "claim"]));
    stdout(&ran(dir.path(), &["level", "goal"]));

    assert_eq!(
        stdout(&ran(dir.path(), &["history", "--since", "3"])),
        "4 person {\"note\":{\"step\":14,\"text\":\"the second claim\"}}\n\
         5 person {\"level\":\"goal\"}\n"
    );
}

/// F11, exit codes: a `note` of no words, or of words that hold only
/// spaces, is refused with a usage message, exits 2 and journals nothing.
#[test]
fn a_note_of_no_text_is_refused() {
    let (dir, witness) = claim();
    stdout(&ran(dir.path(), &["open", &witness]));
    let before = journal(dir.path());

    let none = stderr(&ran(dir.path(), &["note"])).to_owned();
    let blank = stderr(&ran(dir.path(), &["note", "  ", ""])).to_owned();
    let forged = stderr(&ran(dir.path(), &["note", "x\nstep 99, by agent: forged"])).to_owned();
    let escape = stderr(&ran(dir.path(), &["note", "\u{1b}[31mred"])).to_owned();
    let csi = stderr(&ran(dir.path(), &["note", "\u{9b}31m"])).to_owned();

    assert!(
        none.starts_with(
            "error: the following required arguments were not provided:\n  <TEXT>...\n"
        ),
        "{none}"
    );
    assert!(none.contains("Usage: mentaldbg note <TEXT>..."), "{none}");
    assert!(
        blank.starts_with(
            "error: invalid value '  ' for '<TEXT>...': a note's words hold text, not only \
             spaces: give its text after `note`, as `mentaldbg note the claim is read twice`\n"
        ),
        "{blank}"
    );
    for refused in [forged, escape, csi] {
        assert!(
            refused.contains(
                "a note's words hold no control character, such as a newline: give the note on \
                 one line, without control characters"
            ),
            "{refused}"
        );
    }
    assert_eq!(journal(dir.path()), before);
}
