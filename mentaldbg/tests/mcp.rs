//! `mentaldbg mcp` as a coding agent's client runs it: one JSON-RPC
//! message a line on its stdin, each reply a line on its stdout, until the
//! input ends.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod project;

use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, ExitStatus, Stdio};
use std::str;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use clap::Parser;
use mentaldbg::{By, Cli, Status, execute};
use project::{binary, project, ran, ran_within, searched};
use serde_json::{Value, json};
use tempfile::TempDir;

/// How long a server may take to answer every line and end.
const LIMIT: Duration = Duration::from_secs(10);

/// The replies of `mentaldbg mcp`, run in `dir` on `lines`, one each, then
/// the end of its input, and how it exited.
fn served(dir: &Path, lines: &[String]) -> (Vec<Value>, ExitStatus) {
    replied(binary(dir, &["mcp"]), lines)
}

/// The replies of `mentaldbg mcp` with `flags`, run as [`served`] runs it,
/// with only the folder `path` on its `PATH`.
fn served_on(path: &Path, dir: &Path, flags: &[&str], lines: &[String]) -> Vec<Value> {
    let mut server = binary(dir, &[&["mcp"], flags].concat());
    server.env("PATH", path);
    let (replies, status) = replied(server, lines);
    assert!(status.success(), "{status}");
    replies
}

/// The replies of the server `command` on `lines`, one each, then the end
/// of its input, and how it exited.
fn replied(command: Command, lines: &[String]) -> (Vec<Value>, ExitStatus) {
    let input = lines.join("\n") + "\n";
    let output = ran_within(command, &input, LIMIT);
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
    assert_eq!(listed["result"]["tools"].as_array().map(Vec::len), Some(30));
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
fn serving(input: &mut dyn io::BufRead, out: &mut (dyn Write + Send)) -> anyhow::Result<Status> {
    let dir = tempfile::TempDir::new().expect("a temporary directory can be made");
    let cli = Cli::try_parse_from(["mentaldbg", "mcp"]).expect("`mcp` parses");
    execute(&cli, dir.path(), By::Person, Duration::ZERO, input, out)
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

    let error = execute(
        &cli,
        dir.path(),
        By::Person,
        Duration::ZERO,
        &mut ping.as_bytes(),
        &mut out,
    );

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

/// A folder holding a fake `mentalc`, a `#!/bin/sh` script that runs
/// `body`, to be a `PATH` of its own, so `body` names each program by its
/// absolute path; `{dir}` in `body` is the folder, where the fake records
/// what it saw.
fn fake(body: &str) -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    let script = format!(
        "#!/bin/sh\n{}\n",
        body.replace("{dir}", &dir.path().display().to_string())
    );
    let mentalc = dir.path().join("mentalc");
    fs::write(&mentalc, script).expect("the folder is writable");
    fs::set_permissions(&mentalc, fs::Permissions::from_mode(0o755))
        .expect("the fake is ours to change");
    dir
}

/// What the fake recorded in its folder as `name`.
fn recorded(fake: &TempDir, name: &str) -> String {
    fs::read_to_string(fake.path().join(name)).expect("the fake recorded it")
}

/// A folder holding the folder `project`, which has no `.mental/`.
fn outer() -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    fs::create_dir(dir.path().join("project")).expect("the folder is writable");
    dir
}

/// Ends the process of the pid the fake recorded as `name`, which it left
/// running.
fn end(fake: &TempDir, name: &str) {
    let pid = recorded(fake, name);
    let ended = Command::new("/bin/kill").arg(pid.trim()).status();
    assert!(ended.expect("kill runs").success(), "{pid} was running");
}

/// What a task the fake hands out prints, as `mentalc task next --json`
/// prints it.
fn handed() -> Value {
    json!({
        "task": "3f2a",
        "role": "name",
        "subject": ["reports/worker"],
        "prompt": "Name each step.",
        "schema": {"type": "object"},
    })
}

/// F17: `task_next` runs `mentalc task next --json` in the call's project,
/// with nothing on its stdin, and returns what it prints, its JSON as
/// `structuredContent` and its text as `content`; the session's journal
/// is not touched.
#[test]
fn task_next_returns_mentalc_s_json() {
    let mentalc = fake(&format!(
        "printf '%s\\n' \"$@\" >'{{dir}}/argv'\n/bin/pwd -P >'{{dir}}/cwd'\n\
         /bin/cat >'{{dir}}/stdin'\nprintf '%s\\n' '{}'",
        handed()
    ));
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({"project": "project"}))],
    );

    assert_eq!(
        replies,
        [json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": {
                "content": [{"type": "text", "text": format!("{}\n", handed())}],
                "structuredContent": handed(),
                "isError": false,
            },
        })]
    );
    assert_eq!(recorded(&mentalc, "argv"), "task\nnext\n--json\n");
    let project = fs::canonicalize(dir.path().join("project")).unwrap();
    assert_eq!(
        recorded(&mentalc, "cwd"),
        format!("{}\n", project.display())
    );
    assert_eq!(recorded(&mentalc, "stdin"), "");
    assert!(!dir.path().join("project/.mental").exists());
}

/// F17: `task_submit` runs `mentalc task submit --json -- <task>`, so a
/// hash that reads as a flag stays the hash, with the answer, larger than
/// a pipe holds, written to its stdin to its end; the largest
/// `--task-timeout-ms`, a day, is taken.
#[test]
fn task_submit_writes_the_answer_to_stdin() {
    let none = json!({"task": null, "message": "no task is open"});
    let mentalc = fake(&format!(
        "printf '%s\\n' \"$@\" >'{{dir}}/argv'\n/bin/cat >'{{dir}}/stdin'\nprintf '%s\\n' '{none}'"
    ));
    let answer = json!({"names": vec!["step"; 50_000]}).to_string();
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        &dir.path().join("project"),
        &["--task-timeout-ms", "86400000"],
        &[called(
            1,
            "task_submit",
            &json!({"task": "--3f2a", "answer": answer}),
        )],
    );

    assert_eq!(
        replies[0]["result"]["structuredContent"], none,
        "{replies:?}"
    );
    assert_eq!(
        recorded(&mentalc, "argv"),
        "task\nsubmit\n--json\n--\n--3f2a\n"
    );
    assert_eq!(recorded(&mentalc, "stdin"), answer);
}

/// F17: a `mentalc` that exits without reading its answer does not hold
/// the call, however large the answer.
#[test]
fn a_mentalc_that_reads_no_answer_does_not_hold_the_call() {
    let mentalc = fake(&format!("printf '%s\\n' '{}'", handed()));
    let answer = "x".repeat(1 << 20);
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(
            1,
            "task_submit",
            &json!({"task": "3f2a", "answer": answer}),
        )],
    );

    assert_eq!(replies[0]["result"]["structuredContent"], handed());
}

/// F17, F18: with no `mentalc` on the `PATH`, a task tool is an `isError`
/// result saying to install it, and the server answers the next line.
#[test]
fn no_mentalc_on_the_path_says_to_install_it() {
    let empty = TempDir::new().unwrap();
    let dir = outer();

    let replies = served_on(
        empty.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({})), request(2, "ping")],
    );

    assert_eq!(replies[0]["result"]["isError"], true);
    assert_eq!(
        text(&replies[0]),
        "no mentalc on PATH to run `mentalc task next --json`: install it, as `cargo install \
         --path mentalc` does in the Mental repository, or put the folder that holds it on the \
         PATH of the agent that runs mentaldbg, then call again"
    );
    assert_eq!(replies[1]["result"], json!({}));
}

/// F17, F18: a `project` that is no folder is an `isError` result naming
/// it, though `mentalc` is on the `PATH`.
#[test]
fn a_project_that_is_no_folder_is_an_error_result() {
    let mentalc = fake(&format!("printf '%s\\n' '{}'", handed()));
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({"project": "nowhere"}))],
    );

    assert_eq!(replies[0]["result"]["isError"], true);
    let nowhere = fs::canonicalize(dir.path()).unwrap().join("nowhere");
    assert!(
        text(&replies[0]).starts_with(&format!(
            "cannot run `mentalc task next --json` in {}; check that `project` names a \
             project's root and that the mentalc on PATH runs: ",
            nowhere.display()
        )),
        "{}",
        replies[0]
    );
}

/// F17, F18: a `mentalc` on the `PATH` that cannot run is an `isError`
/// result saying to check it, not to install it.
#[test]
fn a_mentalc_that_cannot_run_is_an_error_result() {
    let mentalc = fake("exit 0");
    let script = mentalc.path().join("mentalc");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o644))
        .expect("the fake is ours to change");
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({}))],
    );

    assert_eq!(replies[0]["result"]["isError"], true);
    let project = fs::canonicalize(dir.path()).unwrap();
    assert_eq!(
        text(&replies[0]),
        format!(
            "cannot run `mentalc task next --json` in {}; check that `project` names a \
             project's root and that the mentalc on PATH runs: Permission denied (os error 13)",
            project.display()
        )
    );
}

/// F17, F18: a `mentalc` that exits non-zero is an `isError` result
/// carrying its exit and its stderr, which says what failed and what to
/// run.
#[test]
fn a_failing_mentalc_carries_its_stderr() {
    let mentalc = fake(
        "printf 'error: the build stops before stage 4, so there is no task to hand out; run \
         `mentalc build` to see why\\n' >&2\nexit 2",
    );
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({}))],
    );

    assert_eq!(replies[0]["result"]["isError"], true);
    assert_eq!(
        text(&replies[0]),
        "`mentalc task next --json` failed (exit status: 2): error: the build stops before \
         stage 4, so there is no task to hand out; run `mentalc build` to see why"
    );
}

/// F17, F18: a `mentalc` that exits 0 but prints no JSON object, as one of
/// another version might, is an `isError` result quoting what it printed.
#[test]
fn a_mentalc_that_prints_no_json_is_an_error_result() {
    let mentalc = fake("printf 'task 3f2a\\nrole: name\\n'");
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &[],
        &[called(1, "task_next", &json!({}))],
    );

    assert_eq!(replies[0]["result"]["isError"], true);
    let printed = text(&replies[0]);
    assert!(
        printed.starts_with(
            "`mentalc task next --json` printed no JSON object: task 3f2a\nrole: name; build \
             mentalc from the same checkout as mentaldbg: "
        ),
        "{printed}"
    );
}

/// F17: a `mentalc` past `--task-timeout-ms` is killed and reaped while the
/// server goes on, and the call returns at once, though a process it
/// started still holds its output: an `isError` result saying it was
/// killed.
#[test]
fn a_hanging_mentalc_is_killed_and_reaped() {
    let mentalc = fake("echo $$ >'{dir}/pid'\n/bin/sleep 30 &\necho $! >'{dir}/sleep'\nwait");
    let dir = outer();
    let mut server = binary(dir.path(), &["mcp", "--task-timeout-ms", "2000"])
        .env("PATH", mentalc.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the built mentaldbg runs");
    let mut stdin = server.stdin.take().expect("stdin is piped");
    let stdout = server.stdout.take().expect("stdout is piped");
    let (sender, replies) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let _ = sender.send(line.expect("the server prints UTF-8 lines"));
        }
    });
    let started = Instant::now();

    writeln!(stdin, "{}", called(1, "task_next", &json!({}))).unwrap();
    let reply = replies.recv_timeout(LIMIT);
    let alive = Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", recorded(&mentalc, "pid").trim()])
        .output()
        .expect("ps runs");
    drop(stdin);
    let status = server.wait().expect("the server is reaped");
    end(&mentalc, "sleep");

    let reply: Value = serde_json::from_str(&reply.expect("a reply within 10 s")).unwrap();
    assert!(started.elapsed() < LIMIT);
    assert_eq!(reply["result"]["isError"], true);
    assert_eq!(
        text(&reply),
        "`mentalc task next --json` ran past its limit of 2s and was killed; run it in the \
         project's root to see where it stops"
    );
    let state = String::from_utf8_lossy(&alive.stdout);
    assert!(
        !alive.status.success(),
        "the fake is gone, not a zombie: {state}"
    );
    assert!(status.success(), "{status}");
}

/// F17: a `mentalc` that ends while a process it started still holds its
/// output past `--task-timeout-ms` is an `isError` result, given at the
/// limit.
#[test]
fn a_process_holding_mentalc_s_output_is_an_error_result() {
    let mentalc = fake(&format!(
        "/bin/sleep 30 &\necho $! >'{{dir}}/sleep'\nprintf '%s\\n' '{}'",
        handed()
    ));
    let dir = outer();

    let replies = served_on(
        mentalc.path(),
        dir.path(),
        &["--task-timeout-ms", "2000"],
        &[called(1, "task_next", &json!({}))],
    );
    end(&mentalc, "sleep");

    assert_eq!(replies[0]["result"]["isError"], true);
    assert_eq!(
        text(&replies[0]),
        "`mentalc task next --json` ended, but a process it started still held its output at \
         its limit of 2s; end that process, then call again"
    );
}

/// F17: `--task-timeout-ms` takes 1 ms to a day; 0, which would kill each
/// `mentalc` at once, and more than a day are refused, naming the range.
#[test]
fn the_task_timeout_is_1_ms_to_a_day() {
    for taken in ["1", "86400000"] {
        assert!(Cli::try_parse_from(["mentaldbg", "mcp", "--task-timeout-ms", taken]).is_ok());
    }
    for refused in ["0", "86400001"] {
        let error = Cli::try_parse_from(["mentaldbg", "mcp", "--task-timeout-ms", refused])
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(&format!("{refused} is not in 1..=86400000")),
            "{error}"
        );
    }
}
