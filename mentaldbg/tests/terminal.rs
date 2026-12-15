//! `mentaldbg` with no arguments, the terminal, as a person runs it in a
//! project's root: a prompt, a line an action, and the entries another
//! process appends to the session's journal printed as they land.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod console;
mod project;

use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use clap::Parser;
use console::{Server, Terminal, claim};
use mentaldbg::{By, Cli, Status, execute};
use project::{binary, ran_within};
use serde_json::json;

/// How long F15's test may take.
const LIMIT: Duration = Duration::from_secs(20);

/// The terminal run in-process in `dir` on `input`, a line each, and what
/// it printed.
fn typed(dir: &Path, input: &str) -> (anyhow::Result<Status>, String) {
    let mut out = Vec::new();
    let ended = run(dir, &["mentaldbg"], &mut input.as_bytes(), &mut out);
    (
        ended,
        String::from_utf8(out).expect("the terminal prints UTF-8"),
    )
}

fn run(
    dir: &Path,
    args: &[&str],
    input: &mut dyn io::BufRead,
    out: &mut (dyn Write + Send),
) -> anyhow::Result<Status> {
    let cli = Cli::try_parse_from(args).expect("the arguments parse");
    execute(&cli, dir, By::Person, Duration::ZERO, input, out)
}

/// F15: with the witness open, the terminal's prompt names the run, the
/// level, the position and the focus; an agent's `next` over MCP while the
/// terminal waits prints as `agent: next -> step 19` within 2 s, and the
/// prompt follows the position; `quit` exits 0, as does a second terminal
/// at the end of its input.
#[test]
fn the_terminal_prints_the_agent_s_moves() {
    let deadline = Instant::now() + LIMIT;
    let (dir, witness) = claim();
    let (mut person, prompt) = Terminal::start(dir.path(), &witness, deadline);
    assert_eq!(prompt, format!("{witness} outcome 0/19 /> "));
    let mut agent = Server::start(dir.path(), deadline);

    let (moved, _) = agent.call("next", &json!({}));
    let called = Instant::now();
    let shown = person.prompted();

    assert!(called.elapsed() < Duration::from_secs(2), "{shown}");
    assert!(
        moved.starts_with(&format!("{witness}: step 19 of 19")),
        "{moved}"
    );
    assert_eq!(
        shown,
        format!("\nagent: next -> step 19\n{witness} outcome 19/19 /> ")
    );
    assert_eq!(
        person.typed("where"),
        format!("{moved}{witness} outcome 19/19 /> ")
    );
    assert!(person.ended("quit").success());
    let second = ran_within(binary(dir.path(), &[]), "", LIMIT);
    assert!(second.status.success(), "{second:?}");
    assert_eq!(
        String::from_utf8_lossy(&second.stdout),
        format!("{witness} outcome 19/19 /> ")
    );
}

/// F15: each line runs as the one-shot command's arguments, by the
/// person, its text printed; a blank line prompts again; an error, a line
/// of no action, `mcp` and `--json` print the error and the terminal goes
/// on; `help` lists the actions and `quit`; with no run open the prompt is
/// `mentaldbg> `; `quit` ends it, the lines after it unread.
#[test]
fn each_line_runs_as_an_action_and_an_error_does_not_end_the_terminal() {
    let (dir, witness) = claim();
    fs::remove_file(dir.path().join(".mental/session.jsonl")).unwrap();
    let at = |step| format!("{witness} outcome {step}/19 /> ");

    let (ended, printed) = typed(
        dir.path(),
        &format!(
            "\n   \nwhere\nopen {witness}\nnext\ngoto 20\nnext --json\nmcp\nhelp\nnot-an-action\n\
             quit\nback-next\n"
        ),
    );

    assert_eq!(ended.unwrap(), Status::Success);
    let mut rest = printed.as_str();
    for expected in [
        "mentaldbg> mentaldbg> mentaldbg> error: no session: no run is open; open one with \
         `mentaldbg open <run file>`: "
            .to_owned(),
        format!("mentaldbg> {witness}: step 0 of 19 at the outcome level\n"),
        format!("{}{witness}: step 19 of 19 at the outcome level\n", at(0)),
        format!(
            "{}error: the run has no step 20: go to a step from 0 to 19",
            at(19)
        ),
        format!("{}error: unexpected argument '--json' found", at(19)),
        format!("{}error: unrecognized subcommand 'mcp'", at(19)),
        format!(
            "{}Type an action, as `mentaldbg <action>` takes it, or `quit`\n\n\
             Usage: mentaldbg <COMMAND>",
            at(19)
        ),
        "  quit           End the terminal\n".to_owned(),
        format!("{}error: unrecognized subcommand 'not-an-action'", at(19)),
    ] {
        let found = (rest.find(&expected))
            .unwrap_or_else(|| panic!("{expected:?} is printed in order in:\n{printed}"));
        rest = &rest[found + expected.len()..];
    }
    assert!(rest.ends_with(&at(19)), "{rest}");
    let journal = fs::read_to_string(dir.path().join(".mental/session.jsonl")).unwrap();
    let by: Vec<&str> = (journal.lines())
        .map(|line| &line[line.find("\"by\":").unwrap()..][..14])
        .collect();
    assert_eq!(
        by,
        ["\"by\":\"person\",", "\"by\":\"person\","],
        "{journal}"
    );
}

/// F15: the end of input ends the terminal with exit code 0, a last line
/// with no newline run first; a reader that quits ends it too.
#[test]
fn the_end_of_input_or_of_the_reader_ends_the_terminal() {
    let (dir, witness) = claim();

    let (ended, printed) = typed(dir.path(), "next");

    assert_eq!(ended.unwrap(), Status::Success);
    assert!(
        printed.ends_with(&format!("{witness} outcome 19/19 /> ")),
        "{printed}"
    );
    let mut closed = Closed {
        kind: io::ErrorKind::BrokenPipe,
        writes: 0,
    };
    let quit = run(
        dir.path(),
        &["mentaldbg"],
        &mut "where\nwhere\n".as_bytes(),
        &mut closed,
    );
    assert_eq!(quit.unwrap(), Status::Success);
    assert_eq!(closed.writes, 1, "nothing is written after the reader quit");
}

/// F18: output that cannot be written and input that cannot be read end
/// the terminal with an error, exit code 2; `--json` with no action is
/// refused, as the terminal prints text.
#[test]
fn the_terminal_s_failures_are_errors() {
    let (dir, _) = claim();
    let mut closed = Closed {
        kind: io::ErrorKind::PermissionDenied,
        writes: 0,
    };

    let unwritable = run(
        dir.path(),
        &["mentaldbg"],
        &mut "where\n".as_bytes(),
        &mut closed,
    );
    let unreadable = run(
        dir.path(),
        &["mentaldbg"],
        &mut io::BufReader::new(Unreadable),
        &mut Vec::new(),
    );
    let json = run(
        dir.path(),
        &["mentaldbg", "--json"],
        &mut io::empty(),
        &mut Vec::new(),
    );

    let message = |ended: anyhow::Result<Status>| format!("{:#}", ended.unwrap_err());
    assert_eq!(
        message(unwritable),
        "cannot write the output: permission denied"
    );
    assert_eq!(closed.writes, 1);
    assert_eq!(
        message(unreadable),
        "cannot read the next line from stdin: connection reset"
    );
    assert_eq!(
        message(json),
        "--json prints one action's result as JSON, and the terminal prints text: give the \
         action, as `mentaldbg where --json`, or run `mentaldbg` alone for the terminal"
    );
}

/// Output whose reader is gone: each write fails with `kind`.
struct Closed {
    kind: io::ErrorKind,
    writes: usize,
}

impl Write for Closed {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        self.writes += 1;
        Err(self.kind.into())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Input that cannot be read.
struct Unreadable;

impl Read for Unreadable {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::ErrorKind::ConnectionReset.into())
    }
}
