//! The `mentaldbg` binary as a user runs it in a project's root: its
//! actions, exit codes and output, and the session's journal
//! `.mental/session.jsonl`.

mod project;

use std::fs;
use std::io::{self, Write};
use std::process::Output;

use clap::Parser;
use mentaldbg::{Cli, execute};
use project::{project, ran};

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
fn history_printing_to(kind: io::ErrorKind) -> anyhow::Result<()> {
    let dir = session(GOOD);
    let cli = Cli::try_parse_from(["mentaldbg", "history"]).expect("`history` parses");
    execute(&cli, dir.path(), &mut Closed(kind))
}

#[test]
fn a_reader_that_quits_is_no_failure() {
    history_printing_to(io::ErrorKind::BrokenPipe).unwrap();
}

#[test]
fn output_that_cannot_be_written_fails_the_tool() {
    let error = history_printing_to(io::ErrorKind::StorageFull).unwrap_err();

    assert_eq!(error.to_string(), "cannot write the output");
}
