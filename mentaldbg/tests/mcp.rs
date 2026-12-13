//! `mentaldbg mcp` as a coding agent's client runs it: one JSON-RPC
//! message a line on its stdin, each reply a line on its stdout, until the
//! input ends.

mod project;

use std::fs;
use std::io::{self, BufReader, Read, Write};
use std::path::Path;
use std::process::ExitStatus;
use std::str;
use std::time::Duration;

use clap::Parser;
use mentaldbg::{By, Cli, Status, execute};
use project::{project, ran, ran_within, searched};
use serde_json::{Value, json};

/// How long a server may take to answer every line and end.
const LIMIT: Duration = Duration::from_secs(10);

/// The replies of `mentaldbg mcp`, run in `dir` on `lines`, one each, then
/// the end of its input, and how it exited.
fn served(dir: &Path, lines: &[String]) -> (Vec<Value>, ExitStatus) {
    let input = lines.join("\n") + "\n";
    let output = ran_within(dir, &["mcp"], &input, LIMIT);
    let printed = str::from_utf8(&output.stdout).expect("the server prints UTF-8");
    let replies = (printed.lines())
        .map(|line| serde_json::from_str(line).expect("each reply is one line of JSON"))
        .collect();
    (replies, output.status)
}

fn request(id: u64, method: &str) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method}).to_string()
}

fn called(id: u64, name: &str, arguments: &Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": {"name": name, "arguments": arguments},
    })
    .to_string()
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
    fs::read_to_string(dir.join(".mental/session.jsonl")).unwrap_or_default()
}

fn text(reply: &Value) -> &str {
    reply["result"]["content"][0]["text"]
        .as_str()
        .expect("a tool result holds one text item")
}

/// F16: a session over MCP: `initialize`, `tools/list`, a `tools/call` of
/// `open` and of `where`, each journaled by the agent, a line that is not
/// JSON, a move that lands on a violation, which is no error but exits 1
/// on the command line, and one past the run's end, which is; each line is
/// answered, and the end of the input ends the server with exit code 0.
#[test]
fn a_session_over_mcp_answers_each_line_and_ends_at_end_of_input() {
    let (dir, witness) = claim();

    let (replies, status) = served(
        dir.path(),
        &[
            request(1, "initialize"),
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}).to_string(),
            request(2, "tools/list"),
            called(3, "open", &json!({"path": witness})),
            called(4, "where", &json!({})),
            "not json".to_owned(),
            called(5, "goto", &json!({"step": 19})),
            called(6, "goto", &json!({"step": 20})),
        ],
    );

    assert!(status.success(), "{status}");
    let [initialized, listed, opened, at, bad, violation, past] = replies.as_slice() else {
        panic!("a reply to each request, none to the notification: {replies:?}");
    };
    assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(listed["result"]["tools"].as_array().map(Vec::len), Some(28));
    assert_eq!(opened["result"]["isError"], false, "{opened}");
    assert_eq!(at["id"], 4);
    assert_eq!(at["result"]["isError"], false);
    assert_eq!(at["result"]["structuredContent"]["position"], 0);
    assert_eq!(at["result"]["structuredContent"]["exit_code"], 0);
    assert!(
        text(at).starts_with(&format!("{witness}: step 0 of 19")),
        "{at}"
    );
    assert_eq!(bad["id"], Value::Null);
    assert_eq!(bad["error"]["code"], -32700);
    assert_eq!(violation["result"]["isError"], false);
    assert_eq!(violation["result"]["structuredContent"]["position"], 19);
    assert_eq!(violation["result"]["structuredContent"]["exit_code"], 1);
    assert_eq!(past["result"]["isError"], true);
    assert!(
        text(past).starts_with("the run has no step 20: go to a step from 0 to 19"),
        "{past}"
    );
    let journaled = journal(dir.path());
    assert_eq!(journaled.lines().count(), 2, "{journaled}");
    assert!(
        journaled
            .lines()
            .all(|line| line.contains("\"by\":\"agent\"")),
        "{journaled}"
    );
}

/// F16, F18: a call in a project with no model is an `isError` result with
/// `mentalvm`'s load error and its fix, and the server answers the next
/// line.
#[test]
fn a_project_without_a_model_is_an_error_result() {
    let (dir, _) = claim();
    fs::create_dir(dir.path().join("elsewhere")).expect("the project is writable");

    let (replies, status) = served(
        dir.path(),
        &[
            called(1, "where", &json!({"project": "elsewhere"})),
            request(2, "ping"),
        ],
    );

    assert!(status.success(), "{status}");
    let [missing, pinged] = replies.as_slice() else {
        panic!("a reply to each line: {replies:?}");
    };
    assert_eq!(missing["result"]["isError"], true);
    assert!(text(missing).contains("mentalc build"), "{missing}");
    assert_eq!(pinged, &json!({"jsonrpc": "2.0", "id": 2, "result": {}}));
}

/// F18: a `note` whose text holds a newline is refused over MCP as on the
/// command line, saying to give it on one line, and journals nothing.
#[test]
fn a_note_with_a_newline_is_refused_and_journals_nothing() {
    let (dir, witness) = claim();
    assert!(ran(dir.path(), &["open", &witness]).status.success());
    let before = journal(dir.path());

    let (replies, _) = served(
        dir.path(),
        &[called(2, "note", &json!({"text": ["two", "lines\nhere"]}))],
    );

    let [refused] = replies.as_slice() else {
        panic!("one reply: {replies:?}");
    };
    assert_eq!(refused["result"]["isError"], true);
    assert!(
        text(refused).contains("give the note on one line, without control characters"),
        "{refused}"
    );
    assert_eq!(journal(dir.path()), before);
}

/// F16: `save` with a `project` writes the run file under that project,
/// from the server's working directory, not under the directory itself.
#[test]
fn save_writes_under_the_call_s_project() {
    let (dir, witness) = claim();
    let outer = dir
        .path()
        .parent()
        .expect("a temporary project has a parent");
    let project = (dir.path().file_name())
        .and_then(|name| name.to_str())
        .expect("a temporary project's name is UTF-8");
    let saved = format!("saved-by-mcp-{project}.json");

    let (replies, status) = served(
        outer,
        &[
            called(1, "open", &json!({"path": witness, "project": project})),
            called(2, "save", &json!({"path": saved, "project": project})),
        ],
    );

    assert!(status.success(), "{status}");
    assert_eq!(replies[1]["result"]["structuredContent"]["wrote"], saved);
    assert!(dir.path().join(&saved).is_file());
    assert!(!outer.join(&saved).exists());
}

/// An output that fails every write with `kind`, counting the writes.
struct Closed {
    kind: io::ErrorKind,
    writes: usize,
}

impl Closed {
    fn new(kind: io::ErrorKind) -> Closed {
        Closed { kind, writes: 0 }
    }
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

struct Unreadable;

impl Read for Unreadable {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::ErrorKind::ConnectionReset.into())
    }
}

/// `mentaldbg mcp` in a fresh folder, reading `input` and writing to `out`.
fn serving(input: &mut dyn io::BufRead, out: &mut dyn Write) -> anyhow::Result<Status> {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");
    let cli = Cli::try_parse_from(["mentaldbg", "mcp"]).expect("`mcp` parses");
    execute(&cli, dir.path(), By::Person, input, out)
}

/// F16: a client that quits before its reply is written ends the server
/// with no error, as a reader that quits ends an action, and the server
/// answers none of the lines after it.
#[test]
fn a_client_that_quits_ends_the_server() {
    let pings: String = (1..=3).map(|id| request(id, "ping") + "\n").collect();
    let mut out = Closed::new(io::ErrorKind::BrokenPipe);

    let status = serving(&mut pings.as_bytes(), &mut out);

    assert_eq!(status.unwrap(), Status::Success);
    assert_eq!(out.writes, 1);
}

/// F16, F18: `mcp` speaks JSON-RPC, so `--json` is refused before it
/// reads a line, saying to run it without.
#[test]
fn mcp_refuses_json() {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");
    let cli = Cli::try_parse_from(["mentaldbg", "mcp", "--json"]).expect("`--json` is global");
    let ping = request(1, "ping") + "\n";
    let mut out = Vec::new();

    let error = execute(&cli, dir.path(), By::Person, &mut ping.as_bytes(), &mut out);

    assert_eq!(
        error.unwrap_err().to_string(),
        "`mcp` speaks JSON-RPC, one message a line, and has no --json: run `mentaldbg mcp` \
         without it"
    );
    assert_eq!(out, b"");
}

/// F16: a reply that cannot be written for another reason is the
/// server's error.
#[test]
fn a_reply_that_cannot_be_written_is_an_error() {
    let ping = format!("{}\n", request(1, "ping"));

    let error = serving(
        &mut ping.as_bytes(),
        &mut Closed::new(io::ErrorKind::StorageFull),
    );

    assert_eq!(error.unwrap_err().to_string(), "cannot write the output");
}

/// F16: input that cannot be read is the server's error, saying so.
#[test]
fn input_that_cannot_be_read_is_an_error() {
    let error = serving(&mut BufReader::new(Unreadable), &mut Vec::new());

    assert_eq!(
        error.unwrap_err().to_string(),
        "cannot read the next message from stdin"
    );
}
