//! The command line: `mentaldbg <action>`, in a project's root, on the
//! session's journal `.mental/session.jsonl`, or `mentaldbg` alone, the
//! terminal. The file-system, process and output edge: each action reads
//! the model, then holds the lock `.mental/session.lock` while it reads the
//! journal, computes and appends; a task tool runs `mentalc`; the terminal
//! polls the journal without the lock.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: reads `.mental/` and run files, holds the session lock, appends to the journal and runs `mentalc`"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::{self, Write as _};
use std::fs::{self, File, TryLockError};
use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::process::{self, Output, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow, bail};
use clap::{Parser, Subcommand};
use mental_model::Id;
use mental_model::jsonl::{FORMAT_VERSION, FormatError, read_format};
use mentalvm::{Program, RunFile, from_json, load, model_hash, read_model, to_json};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::command::{Command, Page, StateArgs, condition, page, resolve_store, state};
use crate::index::{Index, IndexError};
use crate::journal::{Action, By, Entry, Opened, line, parse};
use crate::mcp::{self, Call, Called, Task, ToolResult};
use crate::session::{
    Found, Moved, Noted, Offer, Place, Session, Witness, fold, fresh, last_opened, notes,
    opened_after_search, set_up,
};

const MODEL: &str = ".mental/model";
const ANCHORS: &str = ".mental/anchors.jsonl";
const JOURNAL: &str = ".mental/session.jsonl";
const LOCK: &str = ".mental/session.lock";
const RUNS: &str = ".mental/runs";
/// How long an action waits for another `mentaldbg` to release the lock.
const WAIT: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_millis(20);
/// How often a running `mentalc` is checked on.
const POLL: Duration = Duration::from_millis(20);
/// How often the terminal reads the journal for the entries another
/// process appended.
const WATCH: Duration = Duration::from_millis(200);

/// Steps a run of the model `mentalc build` wrote, on one journaled session
/// per project.
#[derive(Debug, Parser)]
#[command(name = "mentaldbg", version)]
pub struct Cli {
    /// With none, the terminal.
    #[command(subcommand)]
    invocation: Option<Invocation>,
    /// Print the result as JSON
    #[arg(long, global = true)]
    json: bool,
}

/// An action, or the server that serves them.
#[derive(Debug, Subcommand)]
enum Invocation {
    #[command(flatten)]
    Action(Command),
    /// Serve the actions to a coding agent over MCP, one JSON-RPC message a
    /// line on stdin and stdout, each call taken by the agent.
    Mcp {
        /// How long a task tool's `mentalc` may run before it is killed, in
        /// milliseconds, from 1 to a day; for tests.
        #[arg(long, hide = true, value_parser = clap::value_parser!(u64).range(1..=86_400_000))]
        task_timeout_ms: Option<u64>,
    },
}

/// Type an action, as `mentaldbg <action>` takes it, or `quit`.
#[derive(Debug, Parser)]
#[command(name = "mentaldbg", no_binary_name = true)]
pub(crate) enum Typed {
    #[command(flatten)]
    Action(Command),
    /// End the terminal.
    Quit,
}

/// How an action that ran ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Done: exit code 0.
    Success,
    /// A move, `choose` or `flip` landed on the step that ends the run in a
    /// violation, or a `continue` found no breakpoint ahead: exit code 1.
    Failure,
}

impl Status {
    #[must_use]
    pub fn code(self) -> u8 {
        match self {
            Status::Success => 0,
            Status::Failure => 1,
        }
    }
}

/// Runs the action `cli` names in the project at `dir`, taken by `by`,
/// writing what it prints to `out`; a reader that quits early is no
/// failure. `mcp` serves the actions on the messages `input` holds, each
/// call taken by the agent, to its end, and kills a task tool's `mentalc`
/// past `task_limit`, unless `--task-timeout-ms` gives another limit. With
/// no action, the terminal runs each line `input` holds as an action taken
/// by `by`, until `quit` or its end, and prints the entries another process
/// appends to the journal meanwhile.
///
/// # Errors
///
/// A model that cannot be read or loaded; a run file that cannot be read,
/// or that does not replay on the model; the lock held past its wait; a
/// journal that cannot be read, does not parse or cannot be appended to; no
/// session, or a model changed since its `open`; a level the model lacks; a
/// `goto` past the run's end; an ID the model lacks, or `show` of one with
/// no record; a break condition of no form; a `delete` of a number no
/// breakpoint has; a `state` of an ID that is no store, or of a name no
/// live activation has; `choices`, `choose` or `flip` at the run's end, a
/// `choose` of a number no choice has, or a `flip` with only the run's own
/// choice offered; a `search --open` of a number no violation has, or whose
/// journal changed during the search; an `open` or `search --open` of a run
/// too deep for the journal to read back; a `save` to a path that exists or
/// cannot be written, or of a run too deep for a run file to read back; a
/// listing's bad limit or cursor; output that cannot be written; or, for
/// `mcp` and the terminal, `--json` or input that cannot be read. Over MCP
/// each of the action's errors is the call's `isError` result instead, and
/// the server goes on; at the terminal it is printed, and the terminal goes
/// on.
///
/// # Panics
///
/// When an entry or a place does not serialize, or an action that checked
/// that a run is open finds none: a bug.
pub fn execute(
    cli: &Cli,
    dir: &Path,
    by: By,
    task_limit: Duration,
    input: &mut dyn BufRead,
    out: &mut (dyn Write + Send),
) -> anyhow::Result<Status> {
    let command = match &cli.invocation {
        Some(Invocation::Action(command)) => command,
        None if cli.json => bail!(
            "--json prints one action's result as JSON, and the terminal prints text: give the \
             action, as `mentaldbg where --json`, or run `mentaldbg` alone for the terminal"
        ),
        None => {
            terminal(dir, by, input, out)?;
            return Ok(Status::Success);
        }
        Some(Invocation::Mcp { .. }) if cli.json => bail!(
            "`mcp` speaks JSON-RPC, one message a line, and has no --json: run `mentaldbg mcp` \
             without it"
        ),
        Some(Invocation::Mcp { task_timeout_ms }) => {
            let task_limit = task_timeout_ms.map_or(task_limit, Duration::from_millis);
            serve(dir, task_limit, input, out)?;
            return Ok(Status::Success);
        }
    };
    let (printed, status) = ran(command, dir, by)?;
    let text = if cli.json {
        printed.json + "\n"
    } else {
        printed.text
    };
    wrote(out, &text)?;
    Ok(status)
}

/// What an action prints: its text, and its JSON, one object, which
/// `--json` prints and an MCP call returns as its `structuredContent`.
#[derive(Debug)]
struct Printed {
    text: String,
    json: String,
    /// The seq of the entry the action appended to the journal, which the
    /// terminal that took it does not print again as it lands.
    journaled: Option<u64>,
}

fn printed(shown: &(impl Serialize + fmt::Display)) -> Printed {
    Printed {
        text: shown.to_string(),
        json: serde_json::to_string(shown).expect(
            "a place, a move, a focus, a record, the breakpoints, a deleted one, a state, \
             choices, a search, a saved file, a note or a page of notes serialize: they hold \
             text, numbers, IDs and maps keyed by IDs",
        ),
        journaled: None,
    }
}

/// What an action that appended the entry `seq` prints.
fn journaled(shown: &(impl Serialize + fmt::Display), seq: u64) -> Printed {
    Printed {
        journaled: Some(seq),
        ..printed(shown)
    }
}

/// Runs `command` in the project at `dir`, taken by `by`, for the command
/// line and an MCP call alike.
fn ran(command: &Command, dir: &Path, by: By) -> anyhow::Result<(Printed, Status)> {
    Ok(match command {
        Command::History {
            since,
            limit,
            cursor,
        } => {
            let _lock = locked(dir)?;
            let after = (read_journal(dir)?.into_iter())
                .filter(|entry| since.is_none_or(|since| entry.seq > since))
                .collect();
            let listed = page(after, *limit, cursor.as_deref())?;
            let printed = Printed {
                text: history(&listed, *since, *limit),
                json: serde_json::to_string(&listed).expect("a page of entries serializes"),
                journaled: None,
            };
            (printed, Status::Success)
        }
        Command::Open { path } => {
            let (program, hash) = model(dir)?;
            let opened = read_run(dir, path, hash)?;
            let _lock = locked(dir)?;
            let entries = read_journal(dir)?;
            started(dir, &program, entries, by, Action::Open(opened))?
        }
        Command::Where => {
            let (program, hash) = model(dir)?;
            let _lock = locked(dir)?;
            let session = current(dir, &program, &hash, read_journal(dir)?)?;
            (printed(&place(&session, &program)), Status::Success)
        }
        Command::Level { level } => {
            let (program, hash) = model(dir)?;
            let _lock = locked(dir)?;
            let entries = read_journal(dir)?;
            let entry = next(&entries, by, Action::Level(*level));
            let mut session = current(dir, &program, &hash, entries)?;
            session.apply(&program, &entry)?;
            append(dir, &entry)?;
            (
                journaled(&place(&session, &program), entry.seq),
                Status::Success,
            )
        }
        Command::Next => moving(dir, by, |_| Action::Next {})?,
        Command::Step => moving(dir, by, |_| Action::Step {})?,
        Command::Finish => moving(dir, by, |_| Action::Finish {})?,
        Command::BackNext => moving(dir, by, |_| Action::BackNext {})?,
        Command::BackStep => moving(dir, by, |_| Action::BackStep {})?,
        Command::BackFinish => moving(dir, by, |_| Action::BackFinish {})?,
        Command::Goto { step } => moving(dir, by, |_| Action::Goto { step: *step })?,
        Command::Cd { id } => cd(dir, by, id.as_deref())?,
        Command::Ls { id, limit, cursor } => ls(dir, id.as_deref(), *limit, cursor.as_deref())?,
        Command::Show { id } => show(dir, id.as_deref())?,
        Command::Break { condition } => set_break(dir, by, &condition.join(" "))?,
        Command::Breaks => {
            let _lock = locked(dir)?;
            let breaks = set_up(&read_journal(dir)?).listed();
            (printed(&breaks), Status::Success)
        }
        Command::Delete { number } => {
            let _lock = locked(dir)?;
            let entries = read_journal(dir)?;
            let deleted = set_up(&entries).deleting(*number)?;
            let entry = next(&entries, by, Action::Delete { number: *number });
            append(dir, &entry)?;
            (journaled(&deleted, entry.seq), Status::Success)
        }
        Command::Continue => moving(dir, by, |_| Action::Continue {})?,
        Command::BackContinue => moving(dir, by, |_| Action::BackContinue {})?,
        Command::State(args) => show_state(dir, args)?,
        Command::Choices { limit, cursor } => choices(dir, *limit, cursor.as_deref())?,
        Command::Choose { k } => moving(dir, by, |step| Action::Choose { k: *k, step })?,
        Command::Flip => moving(dir, by, |step| Action::Flip { step })?,
        Command::Run => {
            let (program, hash) = model(dir)?;
            let _lock = locked(dir)?;
            let entries = read_journal(dir)?;
            started(dir, &program, entries, by, fresh(hash))?
        }
        Command::Search {
            open,
            limit,
            cursor,
        } => search(dir, by, *open, *limit, cursor.as_deref())?,
        Command::Save { path } => save(dir, path)?,
        Command::Note { text } => note(dir, by, text.join(" "))?,
        Command::Notes { limit, cursor } => list_notes(dir, *limit, cursor.as_deref())?,
    })
}

/// Writes `text` to `out`, saying whether the reader took it: one that
/// quit early is no failure, so nothing more is written.
fn wrote(out: &mut dyn Write, text: &str) -> anyhow::Result<bool> {
    match out.write_all(text.as_bytes()).and_then(|()| out.flush()) {
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => Ok(false),
        written => {
            written.context("cannot write the output")?;
            Ok(true)
        }
    }
}

/// Runs the terminal in the project at `dir`: a prompt, then each line
/// `input` holds run as an action taken by `by`, what it prints written to
/// `out`, until `quit`, the end of `input` or a reader that quits.
/// Meanwhile a thread reads the journal every [`WATCH`] and prints each
/// entry another process appended.
fn terminal(
    dir: &Path,
    by: By,
    input: &mut dyn BufRead,
    out: &mut (dyn Write + Send),
) -> anyhow::Result<()> {
    let screen = Mutex::new(Screen::new(dir, out));
    let (stop, stopped) = mpsc::channel::<()>();
    thread::scope(|scope| {
        let screen = &screen;
        scope.spawn(move || {
            while stopped.recv_timeout(WATCH) == Err(RecvTimeoutError::Timeout) {
                polled(dir, &mut shared(screen));
            }
        });
        let ended = prompting(dir, by, input, screen);
        drop(stop);
        ended
    })
}

/// The terminal's output, which its loop and its poller share, so each
/// writes whole lines and the poller's never fall inside an action's.
struct Screen<'a> {
    out: &'a mut (dyn Write + Send),
    /// How many of the journal's entries the terminal printed or took;
    /// past its end when it was cut short, or did not read as the terminal
    /// started.
    seen: usize,
    /// The seqs of the entries this terminal appended that the poller has
    /// not read yet, which it does not print.
    own: BTreeSet<u64>,
    /// Whether the loop waits for a line, its prompt ending the output.
    waiting: bool,
    /// The poller's last error, printed once until the journal reads again.
    failed: Option<String>,
    /// How the output ended, when it did: `Ok` when its reader quit, else
    /// the error writing to it.
    ended: Option<anyhow::Result<()>>,
}

impl<'a> Screen<'a> {
    /// The screen of a terminal starting in the project at `dir`, printing
    /// to `out`, which has seen the journal as it is: all of it, whatever
    /// it holds once it reads, when it does not read now.
    fn new(dir: &Path, out: &'a mut (dyn Write + Send)) -> Self {
        Screen {
            out,
            seen: journal_now(dir).map_or(usize::MAX, |entries| entries.len()),
            own: BTreeSet::new(),
            waiting: false,
            failed: None,
            ended: None,
        }
    }

    /// Writes `text` until the output ends; after, nothing is written.
    fn show(&mut self, text: &str) {
        if self.ended.is_none() {
            self.ended = match wrote(self.out, text) {
                Ok(true) => None,
                Ok(false) => Some(Ok(())),
                Err(error) => Some(Err(error)),
            };
        }
    }

    /// How the terminal ends, once its output did.
    fn end(&mut self) -> Option<anyhow::Result<()>> {
        self.ended.as_ref()?;
        self.ended.replace(Ok(()))
    }

    /// A line for each of `entries`, the journal's, past those seen that
    /// another process appended: `<by>: <action>`, then ` -> step <n>`
    /// when a run is open after it on the model it was opened on. A journal
    /// cut short, as when a line is deleted to go on, is followed from its
    /// new end.
    fn landed(&mut self, dir: &Path, entries: &[Entry]) -> String {
        let from = self.seen;
        self.seen = entries.len();
        let others: Vec<usize> = (from..entries.len())
            .filter(|&at| !self.own.remove(&entries[at].seq))
            .collect();
        if others.is_empty() {
            return String::new();
        }
        let model = model(dir).ok();
        let mut text = String::new();
        for at in others {
            let Entry { by, action, .. } = &entries[at];
            let _ = write!(text, "{by}: {action}");
            if let Some(step) = step_after(dir, model.as_ref(), &entries[..=at]) {
                let _ = write!(text, " -> step {step}");
            }
            text.push('\n');
        }
        text
    }
}

/// The terminal's screen, held by its loop or its poller.
fn shared<'s, 'a>(screen: &'s Mutex<Screen<'a>>) -> MutexGuard<'s, Screen<'a>> {
    (screen.lock()).expect("the terminal's loop and poller do not panic while they hold its screen")
}

/// Prompts, then runs the line `input` holds as an action taken by `by`,
/// holding the screen while it runs, so the poller knows the entry it
/// appends as the terminal's own; until `quit`, the end of `input` or of
/// the output.
fn prompting(
    dir: &Path,
    by: By,
    input: &mut dyn BufRead,
    screen: &Mutex<Screen>,
) -> anyhow::Result<()> {
    let mut line = Vec::new();
    loop {
        {
            let mut screen = shared(screen);
            screen.waiting = true;
            screen.show(&prompt(dir));
            if let Some(ended) = screen.end() {
                return ended;
            }
        }
        line.clear();
        let read =
            (input.read_until(b'\n', &mut line)).context("cannot read the next line from stdin")?;
        if read == 0 {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&line);
        let words: Vec<&str> = text.split_whitespace().collect();
        if words.is_empty() {
            continue;
        }
        let mut screen = shared(screen);
        screen.waiting = false;
        let shown = match Typed::try_parse_from(words) {
            Ok(Typed::Quit) => return Ok(()),
            Ok(Typed::Action(command)) => match ran(&command, dir, by) {
                Ok((printed, _)) => {
                    screen.own.extend(printed.journaled);
                    printed.text
                }
                Err(error) => format!("error: {error:#}\n"),
            },
            Err(error) => error.to_string(),
        };
        screen.show(&shown);
    }
}

/// Prints, on `screen`, the entries another process appended to the
/// journal since the last poll, or the error reading it, once; while the
/// loop waits, after ending its prompt's line, and prompts again.
fn polled(dir: &Path, screen: &mut Screen) {
    let text = match journal_now(dir) {
        Ok(entries) => {
            screen.failed = None;
            screen.landed(dir, &entries)
        }
        Err(error) => {
            let error = format!("error: {error:#}\n");
            if screen.failed.as_ref() == Some(&error) {
                return;
            }
            screen.failed = Some(error.clone());
            error
        }
    };
    if text.is_empty() {
        return;
    }
    if screen.waiting {
        screen.show(&format!("\n{text}{}", prompt(dir)));
    } else {
        screen.show(&text);
    }
}

/// The position after the last of `entries` on `model`, the program and
/// its hash, when a run of it is open then, as the prompt shows it.
fn step_after(dir: &Path, model: Option<&(Program, String)>, entries: &[Entry]) -> Option<usize> {
    let (program, hash) = model?;
    let session = current(dir, program, hash, entries.to_vec()).ok()?;
    Some(session.position)
}

/// The terminal's prompt, `<run> <level> <position>/<length> <focus>> `,
/// or `mentaldbg> ` while no run's place can be shown, as with no model,
/// no run open or the model changed since its `open`, which the next
/// action's error says.
fn prompt(dir: &Path) -> String {
    let at = || -> anyhow::Result<String> {
        let (program, hash) = model(dir)?;
        let session = current(dir, &program, &hash, journal_now(dir)?)?;
        let run = (session.run.as_ref()).expect("`current` checked that a run is open");
        let length = run.steps.len();
        let focus = path(session.setup.focus.as_ref());
        let Session {
            position, level, ..
        } = session;
        Ok(format!(
            "{} {level} {position}/{length} {focus}> ",
            run.name
        ))
    };
    at().unwrap_or_else(|_| "mentaldbg> ".to_owned())
}

/// Answers each message `input` holds, a line each, on `out`, running each
/// call in its project, from `dir`, by the agent, a task tool's `mentalc`
/// for at most `task_limit`, until `input` ends or the reader quits.
fn serve(
    dir: &Path,
    task_limit: Duration,
    input: &mut dyn BufRead,
    out: &mut dyn Write,
) -> anyhow::Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = (input.read_until(b'\n', &mut line))
            .context("cannot read the next message from stdin")?;
        if read == 0 {
            return Ok(());
        }
        let mut call = |call: Call| answered(dir, &call, task_limit);
        if let Some(reply) = mcp::reply(&line, &mut call)
            && !wrote(out, &(reply + "\n"))?
        {
            return Ok(());
        }
    }
}

/// The result of `call`, run in its project, from `dir`: an action by the
/// agent, or a task tool's `mentalc` for at most `task_limit`.
fn answered(dir: &Path, call: &Call, task_limit: Duration) -> ToolResult {
    let project =
        (call.project.as_ref()).map_or_else(|| dir.to_owned(), |project| dir.join(project));
    let result = match &call.called {
        Called::Action(command) => ran(command, &project, By::Agent)
            .map(|(printed, status)| ToolResult::ran(printed.text, &printed.json, status.code())),
        Called::Task(task) => handed(&project, task, task_limit),
    };
    result.unwrap_or_else(|error| ToolResult::failed(format!("{error:#}")))
}

/// What `mentalc` prints for `task` in the project at `dir`, run for at
/// most `limit`: its JSON object, and its text as it printed it. The
/// session does not change, so nothing is journaled.
fn handed(dir: &Path, task: &Task, limit: Duration) -> anyhow::Result<ToolResult> {
    let (args, answer) = match task {
        Task::TaskNext {} => (vec!["task", "next", "--json"], ""),
        Task::TaskSubmit { task, answer } => (
            vec!["task", "submit", "--json", "--", task.as_str()],
            answer.as_str(),
        ),
    };
    let output = mentalc(dir, &args, answer, limit)?;
    let ran = format!("mentalc {}", args.join(" "));
    if !output.status.success() {
        bail!(
            "`{ran}` failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let printed = String::from_utf8_lossy(&output.stdout).into_owned();
    let structured: Map<String, Value> = serde_json::from_str(&printed).with_context(|| {
        format!(
            "`{ran}` printed no JSON object: {}; build mentalc from the same checkout as \
             mentaldbg",
            printed.trim()
        )
    })?;
    Ok(ToolResult::returned(printed, structured))
}

/// Runs `mentalc` with `args` in `dir`, found on `PATH`, and gives what it
/// printed, read on threads so neither pipe fills. `stdin` is written on a
/// thread of its own, so a `mentalc` that reads none of it cannot hold the
/// call; its exit says what it made of it. Past `limit`, `mentalc` is
/// killed and reaped, and its readers, which a process it started may
/// hold, are left behind.
fn mentalc(dir: &Path, args: &[&str], stdin: &str, limit: Duration) -> anyhow::Result<Output> {
    let ran = format!("mentalc {}", args.join(" "));
    let deadline = Instant::now() + limit;
    let spawned = process::Command::new("mentalc")
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Err(error) if error.kind() == io::ErrorKind::NotFound && dir.is_dir() => bail!(
            "no mentalc on PATH to run `{ran}`: install it, as `cargo install --path mentalc` \
             does in the Mental repository, or put the folder that holds it on the PATH of the \
             agent that runs mentaldbg, then call again"
        ),
        spawned => spawned.with_context(|| {
            format!(
                "cannot run `{ran}` in {}; check that `project` names a project's root and that \
                 the mentalc on PATH runs",
                dir.display()
            )
        })?,
    };
    let mut input = child.stdin.take().expect("stdin is piped");
    let answer = stdin.to_owned();
    thread::spawn(move || input.write_all(answer.as_bytes()));
    let stdout = read_on_a_thread(child.stdout.take().expect("stdout is piped"));
    let stderr = read_on_a_thread(child.stderr.take().expect("stderr is piped"));
    let status = loop {
        if let Some(status) = (child.try_wait()).expect("mentalc is our child, not yet reaped") {
            break status;
        }
        if Instant::now() >= deadline {
            child.kill().expect("mentalc is our child, not yet reaped");
            child
                .wait()
                .expect("mentalc is our child, killed, not yet reaped");
            bail!(
                "`{ran}` ran past its limit of {limit:?} and was killed; run it in the project's \
                 root to see where it stops"
            );
        }
        thread::sleep(POLL);
    };
    let printed = |reader: JoinHandle<io::Result<Vec<u8>>>| {
        while !reader.is_finished() {
            if Instant::now() >= deadline {
                bail!(
                    "`{ran}` ended, but a process it started still held its output at its limit \
                     of {limit:?}; end that process, then call again"
                );
            }
            thread::sleep(POLL);
        }
        let read = reader
            .join()
            .expect("reading a pipe to its end does not panic");
        Ok(read.expect("a pipe reads to its end, as `read_to_end` retries an interrupted read"))
    };
    Ok(Output {
        status,
        stdout: printed(stdout)?,
        stderr: printed(stderr)?,
    })
}

/// What `pipe` holds to its end, read on a thread of its own.
fn read_on_a_thread(mut pipe: impl Read + Send + 'static) -> JoinHandle<io::Result<Vec<u8>>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes).map(|_| bytes)
    })
}

/// Takes the move, `choose` or `flip` that `action` makes of the position
/// by `by` and shows where it landed, journaling it only when it changes
/// the position or the level; a landing on the step that ends the run in a
/// violation fails, as does a `continue` that lands where no breakpoint
/// holds.
fn moving(
    dir: &Path,
    by: By,
    action: impl FnOnce(usize) -> Action,
) -> anyhow::Result<(Printed, Status)> {
    let (program, hash) = model(dir)?;
    let _lock = locked(dir)?;
    let entries = read_journal(dir)?;
    let mut session = current(dir, &program, &hash, entries.clone())?;
    let entry = next(&entries, by, action(session.position));
    let moved = session.moved(&program, &entry)?;
    let status = match moved {
        Moved::Already { .. } => Status::Success,
        Moved::To(_) => {
            append(dir, &entry)?;
            let missed = matches!(entry.action, Action::Continue {}) && !session.at_break(&program);
            if session.at_violation() || missed {
                Status::Failure
            } else {
                Status::Success
            }
        }
    };
    let journaled = matches!(moved, Moved::To(_)).then_some(entry.seq);
    let printed = Printed {
        journaled,
        ..printed(&moved)
    };
    Ok((printed, status))
}

/// Starts the run that `action`, an `open` or a `run` by `by`, opens after
/// `entries`, read under the lock the caller holds, journals it and shows
/// step 0.
fn started(
    dir: &Path,
    program: &Program,
    mut entries: Vec<Entry>,
    by: By,
    action: Action,
) -> anyhow::Result<(Printed, Status)> {
    let entry = next(&entries, by, action);
    entries.push(entry.clone());
    let session = fold(program, entries)?;
    append(dir, &entry)?;
    Ok((
        journaled(&place(&session, program), entry.seq),
        Status::Success,
    ))
}

/// Searches from the position, holding no lock while it searches, and
/// lists the violations found a page at a time, or with `open` starts the
/// run of the violation of that number, unless the journal changed
/// meanwhile.
fn search(
    dir: &Path,
    by: By,
    open: Option<usize>,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> anyhow::Result<(Printed, Status)> {
    let (program, hash, read, mut found) = searched_now(dir)?;
    if let Some(k) = open {
        let witness = found.opened(k, hash)?;
        return started_unless_moved(dir, by, &program, read, witness);
    }
    let listed = page(std::mem::take(&mut found.witnesses), limit, cursor)?;
    let mut again = String::from("search");
    if let Some(limit) = limit {
        let _ = write!(again, " --limit {limit}");
    }
    let searched = Searched {
        found,
        more: (listed.cursor.as_ref()).map(|cursor| {
            format!("more violations remain: list them with {again} --cursor {cursor}")
        }),
        listed,
    };
    Ok((printed(&searched), Status::Success))
}

/// The model and its hash, how many entries the journal held when it was
/// read, and the search from the position of the session they give; the
/// lock is held while it reads, not while it searches.
fn searched_now(dir: &Path) -> anyhow::Result<(Program, String, usize, Found)> {
    let (program, hash) = model(dir)?;
    let (read, session) = {
        let _lock = locked(dir)?;
        let entries = read_journal(dir)?;
        (entries.len(), current(dir, &program, &hash, entries)?)
    };
    let found = session.searched(&program);
    Ok((program, hash, read, found))
}

/// Starts the run of `witness`, found by a search of the journal's first
/// `read` entries, unless the journal changed since.
fn started_unless_moved(
    dir: &Path,
    by: By,
    program: &Program,
    read: usize,
    witness: Opened,
) -> anyhow::Result<(Printed, Status)> {
    let _lock = locked(dir)?;
    let entries = read_journal(dir)?;
    let action = opened_after_search(read, &entries, witness)?;
    started(dir, program, entries, by, action)
}

/// What `search` shows: how much it explored, then a page of the
/// violations found.
#[derive(Serialize)]
struct Searched {
    #[serde(flatten)]
    found: Found,
    #[serde(flatten)]
    listed: Page<Witness>,
    /// Where to go on, when more remain.
    #[serde(skip)]
    more: Option<String>,
}

impl fmt::Display for Searched {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Searched {
            found,
            listed,
            more,
        } = self;
        found.fmt(f)?;
        for witness in &listed.items {
            writeln!(f, "{witness}")?;
        }
        if let Some(more) = more {
            writeln!(f, "{more}")?;
        }
        if listed.items.is_empty() {
            writeln!(f, "no violation within the run's bounds")?;
        }
        if let Some(cap) = found.exceeded {
            let flag = cap.flag();
            let stopped = format!("the search stopped at the run's {flag} bound");
            writeln!(f, "{stopped} before it explored everything")?;
        }
        Ok(())
    }
}

/// Writes the run as a run file to `path`, from `dir`, which must not
/// exist: `save` never overwrites a file.
fn save(dir: &Path, path: &Path) -> anyhow::Result<(Printed, Status)> {
    let (program, hash) = model(dir)?;
    let session = {
        let _lock = locked(dir)?;
        current(dir, &program, &hash, read_journal(dir)?)?
    };
    let run = (session.run.as_ref()).expect("the action checked that a run is open");
    let text = readable_json(&run.saved(hash))?;
    let name = path.display().to_string();
    let written = (File::options().write(true).create_new(true))
        .open(dir.join(path))
        .and_then(|mut file| file.write_all(text.as_bytes()));
    match written {
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => bail!(
            "{name} already exists: save to another path, as mentaldbg never overwrites a file"
        ),
        written => written.with_context(|| {
            format!("cannot write the run file {name}; save to a path in a folder you may write")
        })?,
    }
    Ok((printed(&Wrote { wrote: name }), Status::Success))
}

/// The JSON of `run`, when it reads back: a run whose chain of messages is
/// deeper than `from_json` reads cannot be saved. The journal's own check
/// does not cover it: the journal holds the schedule an `open` began with,
/// not the steps a `run` or a fork went on to, which a save writes.
fn readable_json(run: &RunFile) -> anyhow::Result<String> {
    let text = to_json(run);
    match from_json(&text) {
        Ok(_) => Ok(text),
        Err(error) => bail!(
            "{}, so it cannot be saved; step through it in this session instead, as mentalvm \
             could not replay its run file",
            too_deep("a run file", &error.problem)
        ),
    }
}

/// Why a run is refused that `reader`, the journal or a run file, would
/// not read back, as its `problem` says.
fn too_deep(reader: &str, problem: &str) -> String {
    format!("the run holds a chain of messages deeper than {reader} reads back ({problem})")
}

/// The run file `save` wrote.
#[derive(Serialize)]
struct Wrote {
    wrote: String,
}

impl fmt::Display for Wrote {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(f, "wrote {}", self.wrote)
    }
}

/// The model `mentalc build` wrote to `dir`, loaded, and its hash.
fn model(dir: &Path) -> anyhow::Result<(Program, String)> {
    let files = read_model(dir)?;
    let program = load(&files).map_err(|error| anyhow!(".mental/{error}"))?;
    Ok((program, model_hash(&files)))
}

/// Goes to `id` from the focus, or with none to the model's root, and
/// journals it when the focus changes.
fn cd(dir: &Path, by: By, id: Option<&str>) -> anyhow::Result<(Printed, Status)> {
    let navigation = Navigation::read(dir)?;
    let focus = &navigation.focus;
    let to = match id {
        Some(text) => navigation.index.resolve(focus.as_ref(), text)?,
        None => None,
    };
    let mut journaled = None;
    if to != *focus {
        let entry = next(&navigation.entries, by, Action::Cd { id: to.clone() });
        append(dir, &entry)?;
        journaled = Some(entry.seq);
    }
    let printed = Printed {
        journaled,
        ..printed(&Focus { focus: to })
    };
    Ok((printed, Status::Success))
}

/// Sets a breakpoint on the condition `text` gives, its IDs resolved from
/// the focus, and lists the breakpoints.
fn set_break(dir: &Path, by: By, text: &str) -> anyhow::Result<(Printed, Status)> {
    let mut navigation = Navigation::read(dir)?;
    let condition = condition(text, &navigation.index, navigation.focus.as_ref())?;
    let entry = next(&navigation.entries, by, Action::Break(condition));
    append(dir, &entry)?;
    let seq = entry.seq;
    navigation.entries.push(entry);
    let breaks = set_up(&navigation.entries).listed();
    Ok((journaled(&breaks, seq), Status::Success))
}

/// Lists, a page at a time, the IDs directly under `id`, or under the
/// focus.
fn ls(
    dir: &Path,
    id: Option<&str>,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> anyhow::Result<(Printed, Status)> {
    let navigation = Navigation::read(dir)?;
    let under = navigation.at(id)?;
    let listed = page(navigation.index.children(under.as_ref()), limit, cursor)?;
    let printed = Printed {
        text: listing(&listed, under.as_ref(), limit),
        json: serde_json::to_string(&listed).expect("a page of IDs serializes"),
        journaled: None,
    };
    Ok((printed, Status::Success))
}

/// Shows the state at the position, as `args` asks; only a `--store`
/// reads the model's index, to resolve it from the focus.
fn show_state(dir: &Path, args: &StateArgs) -> anyhow::Result<(Printed, Status)> {
    let (program, hash) = model(dir)?;
    let _lock = locked(dir)?;
    let session = current(dir, &program, &hash, read_journal(dir)?)?;
    let run = (session.run.as_ref()).expect("the action checked that a run is open");
    let store = match &args.store {
        Some(text) => {
            let focus = session.setup.focus.as_ref();
            Some(resolve_store(&read_index(dir)?, focus, text)?)
        }
        None => None,
    };
    let state = state(run, session.position, store.as_ref(), args)?;
    Ok((printed(&state), Status::Success))
}

/// Lists, a page at a time, the choices for the step after the position.
fn choices(
    dir: &Path,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> anyhow::Result<(Printed, Status)> {
    let (program, hash) = model(dir)?;
    let _lock = locked(dir)?;
    let session = current(dir, &program, &hash, read_journal(dir)?)?;
    let listed = page(session.offers(&program)?, limit, cursor)?;
    let run = (session.run.as_ref()).expect("the action checked that a run is open");
    let mut again = String::from("choices");
    if let Some(limit) = limit {
        let _ = write!(again, " --limit {limit}");
    }
    let choices = Choices {
        position: session.position,
        length: run.steps.len(),
        more: (listed.cursor.as_ref())
            .map(|cursor| format!("more choices remain: list them with {again} --cursor {cursor}")),
        listed,
    };
    Ok((printed(&choices), Status::Success))
}

/// What `choices` shows: a page of the choices for the step after the
/// position.
#[derive(Serialize)]
struct Choices {
    position: usize,
    /// The run's steps.
    length: usize,
    #[serde(flatten)]
    listed: Page<Offer>,
    /// Where to go on, when more remain.
    #[serde(skip)]
    more: Option<String>,
}

impl fmt::Display for Choices {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Choices {
            position,
            length,
            listed,
            more,
        } = self;
        let step = position + 1;
        let header = format!("choices for step {step}, after step {position} of {length}:");
        writeln!(f, "{header}")?;
        for offer in &listed.items {
            writeln!(f, "{offer}")?;
        }
        if let Some(more) = more {
            writeln!(f, "{more}")?;
        }
        Ok(())
    }
}

/// Pins the note `text` by `by` to the position, journals it and shows it.
fn note(dir: &Path, by: By, text: String) -> anyhow::Result<(Printed, Status)> {
    let (program, hash) = model(dir)?;
    let _lock = locked(dir)?;
    let entries = read_journal(dir)?;
    let session = current(dir, &program, &hash, entries.clone())?;
    let noted = session.note(by, text);
    let entry = next(&entries, by, noted.action());
    append(dir, &entry)?;
    Ok((journaled(&noted, entry.seq), Status::Success))
}

/// Lists, a page at a time, the notes of the run open; the journal alone
/// gives them, so they list when the model changed since its `open`.
fn list_notes(
    dir: &Path,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> anyhow::Result<(Printed, Status)> {
    let _lock = locked(dir)?;
    let all = notes(&read_journal(dir)?).ok_or_else(|| no_session(dir))?;
    let listed = page(all, limit, cursor)?;
    let mut again = String::from("notes");
    if let Some(limit) = limit {
        let _ = write!(again, " --limit {limit}");
    }
    let notes = Notes {
        more: (listed.cursor.as_ref())
            .map(|cursor| format!("more notes remain: list them with {again} --cursor {cursor}")),
        listed,
    };
    Ok((printed(&notes), Status::Success))
}

/// What `notes` shows: a page of the notes of the run open.
#[derive(Serialize)]
struct Notes {
    #[serde(flatten)]
    listed: Page<Noted>,
    /// Where to go on, when more remain.
    #[serde(skip)]
    more: Option<String>,
}

impl fmt::Display for Notes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Notes { listed, more } = self;
        if listed.items.is_empty() {
            writeln!(f, "no notes")?;
        }
        for note in &listed.items {
            write!(f, "{note}")?;
        }
        if let Some(more) = more {
            writeln!(f, "{more}")?;
        }
        Ok(())
    }
}

/// Shows the record of `id`, or of the focus.
fn show(dir: &Path, id: Option<&str>) -> anyhow::Result<(Printed, Status)> {
    let navigation = Navigation::read(dir)?;
    let shown = navigation.at(id)?;
    let Some(record) = (shown.as_ref()).and_then(|shown| navigation.index.record(shown)) else {
        let path = path(shown.as_ref());
        bail!(
            "{path} has no record of its own, only the IDs under it: list them with \
             `mentaldbg ls {path}`"
        );
    };
    Ok((printed(record), Status::Success))
}

/// What `cd`, `ls`, `show` and `break` read: the model's index, then,
/// under the lock it holds, the journal's entries and the focus they give.
/// They need no run, nor the model a run was opened on.
struct Navigation {
    index: Index,
    entries: Vec<Entry>,
    focus: Option<Id>,
    _lock: File,
}

impl Navigation {
    fn read(dir: &Path) -> anyhow::Result<Navigation> {
        let index = read_index(dir)?;
        let lock = locked(dir)?;
        let entries = read_journal(dir)?;
        let focus = set_up(&entries).focus;
        Ok(Navigation {
            index,
            entries,
            focus,
            _lock: lock,
        })
    }

    /// The ID `id` names from the focus; with none, the focus, which the
    /// model must still have.
    fn at(&self, id: Option<&str>) -> Result<Option<Id>, IndexError> {
        match id {
            Some(text) => self.index.resolve(self.focus.as_ref(), text),
            None => self.index.focused(self.focus.as_ref()),
        }
    }
}

/// The index of the model `mentalc build` wrote to `dir`, once its
/// `format.json` names this build's format: every file of `.mental/model/`
/// that holds records, and `.mental/anchors.jsonl` when there is one.
fn read_index(dir: &Path) -> anyhow::Result<Index> {
    let missing = "there is no model in .mental/model/; run `mentalc build` in the project's \
                   root, then run mentaldbg there";
    let format = fs::read_to_string(dir.join(MODEL).join("format.json")).context(missing)?;
    read_format(&format).map_err(|error| match error {
        FormatError::Version { found } if found > FORMAT_VERSION => anyhow!(
            "the model is in format version {found} and this build reads version \
             {FORMAT_VERSION}; build `mentaldbg` from the same checkout as `mentalc`, which \
             wrote the newer format"
        ),
        error => anyhow!(error),
    })?;
    let mut model = BTreeMap::new();
    for file in fs::read_dir(dir.join(MODEL)).context(missing)? {
        let file = file.context(missing)?;
        let name = file.file_name().to_string_lossy().into_owned();
        if Path::new(&name).extension() == Some("jsonl".as_ref()) {
            let text = fs::read_to_string(file.path()).with_context(|| {
                format!("cannot read {MODEL}/{name}; run `mentalc build` to write it again")
            })?;
            model.insert(name, text);
        }
    }
    let anchors = match fs::read_to_string(dir.join(ANCHORS)) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => {
            return Err(error).with_context(|| {
                format!("cannot read {ANCHORS}; run `mentalc build` to write it again")
            });
        }
    };
    Ok(Index::read(&model, anchors.as_deref())?)
}

/// The run file at `path`, from `dir`, opened on the model of hash
/// `model`.
fn read_run(dir: &Path, path: &Path, model: String) -> anyhow::Result<Opened> {
    let name = path.display().to_string();
    let text = fs::read_to_string(dir.join(path)).with_context(|| {
        format!(
            "cannot read the run file {name}; give the path of a run file `mentalvm search` or \
             `mentalvm run` wrote"
        )
    })?;
    let run = from_json(&text).map_err(|error| anyhow!("{name}, {error}"))?;
    Ok(Opened {
        name,
        model,
        bounds: run.bounds,
        schedule: run.schedule,
    })
}

/// Holds the session's lock, waiting for another `mentaldbg` to release it
/// for at most [`WAIT`]; dropping the file releases it.
fn locked(dir: &Path) -> anyhow::Result<File> {
    let file = (File::options().create(true).write(true).truncate(false))
        .open(dir.join(LOCK))
        .with_context(|| {
            format!(
                "cannot open {LOCK}; run mentaldbg in a project's root, where `mentalc build` \
                 wrote .mental/"
            )
        })?;
    let deadline = Instant::now() + WAIT;
    loop {
        match file.try_lock() {
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => thread::sleep(RETRY),
            Err(TryLockError::WouldBlock) => {
                bail!("another mentaldbg holds {LOCK}; wait for it, or end it")
            }
            locked => {
                let cannot = format!(
                    "cannot lock {LOCK}; check that .mental/ is on a file system with file locks"
                );
                locked.context(cannot)?;
                return Ok(file);
            }
        }
    }
}

/// The entry of `action` by `by` after `entries`.
fn next(entries: &[Entry], by: By, action: Action) -> Entry {
    Entry {
        seq: entries.last().map_or(1, |last| last.seq + 1),
        by,
        action,
    }
}

/// Appends `entry` to the journal in one write, so an action cut short
/// leaves at most a torn last line, which the next read refuses; an entry
/// that would not read back is refused, as only the `open` of a run whose
/// chain of messages is too deep can be.
fn append(dir: &Path, entry: &Entry) -> anyhow::Result<()> {
    let text = line(entry);
    if let Err(error) = parse(text.as_bytes()) {
        bail!(
            "{}, so it cannot be opened; step through the current session instead",
            too_deep("the journal", &error.problem)
        );
    }
    (File::options().create(true).append(true))
        .open(dir.join(JOURNAL))
        .and_then(|mut journal| journal.write_all(text.as_bytes()))
        .with_context(|| {
            format!("cannot append to {JOURNAL}; check that it is a file you may write")
        })
}

/// The session of `entries` on `program`, of hash `model`, refused when no
/// run is open or the model changed since its `open` or `run`.
fn current(
    dir: &Path,
    program: &Program,
    model: &str,
    entries: Vec<Entry>,
) -> anyhow::Result<Session> {
    if let Some((_, opened)) = last_opened(&entries)
        && opened.model != model
    {
        bail!(
            "the model changed since {} was opened: its hash was {}, it is {model} now; open \
             a run again with `mentaldbg open <run file>`, such as one `mentalvm search` \
             writes on this model",
            opened.name,
            opened.model
        );
    }
    let session = fold(program, entries)?;
    if session.run.is_none() {
        return Err(no_session(dir));
    }
    Ok(session)
}

/// No run is open: says to open one, naming the run files in
/// `.mental/runs/`: its regular `.json` files, not `mentalvm`'s `.lock`.
fn no_session(dir: &Path) -> anyhow::Error {
    let mut runs: Vec<String> = (fs::read_dir(dir.join(RUNS)).into_iter().flatten().flatten())
        .filter(|run| {
            run.file_type().is_ok_and(|kind| kind.is_file())
                && run.file_name().to_string_lossy().ends_with(".json")
        })
        .map(|run| format!("{RUNS}/{}", run.file_name().display()))
        .collect();
    runs.sort();
    if runs.is_empty() {
        anyhow!(
            "no session: no run is open; `mentalvm search` writes a run file to {RUNS}/ for each \
             violation it finds: open one with `mentaldbg open <run file>`"
        )
    } else {
        anyhow!(
            "no session: no run is open; open one with `mentaldbg open <run file>`: {}",
            runs.join(", ")
        )
    }
}

/// Where `session`, which has a run, stands.
fn place(session: &Session, program: &Program) -> Place {
    (session.whereabouts(program)).expect("the action checked that a run is open")
}

/// The focus after a `cd`.
#[derive(Serialize)]
struct Focus {
    focus: Option<Id>,
}

impl fmt::Display for Focus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(f, "at {}", path(self.focus.as_ref()))
    }
}

/// `id` as a path from the model's root, which any focus takes alike.
fn path(id: Option<&Id>) -> String {
    id.map_or_else(|| "/".to_owned(), |id| format!("/{id}"))
}

/// The journal's entries; none before the first action that changes the
/// session writes it.
fn read_journal(dir: &Path) -> anyhow::Result<Vec<Entry>> {
    Ok(parse(&journal_bytes(dir)?)?)
}

/// The journal's complete lines, read without the lock: a last line with
/// no newline yet, which another process may be writing, waits for the
/// next read.
fn journal_now(dir: &Path) -> anyhow::Result<Vec<Entry>> {
    let bytes = journal_bytes(dir)?;
    let complete = (bytes.iter().rposition(|&byte| byte == b'\n')).map_or(0, |last| last + 1);
    Ok(parse(&bytes[..complete])?)
}

/// The journal's text; none before the first action that changes the
/// session writes it.
fn journal_bytes(dir: &Path) -> anyhow::Result<Vec<u8>> {
    match fs::read(dir.join(JOURNAL)) {
        Ok(bytes) => Ok(bytes),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error).with_context(|| {
            format!("cannot read {JOURNAL}; check that it is a file you may read")
        }),
    }
}

/// One ID a line, then where to go on: the hint names the listing by its
/// path from the root, `under`, as the focus may change, and `limit` when
/// given.
fn listing(listed: &Page<&Id>, under: Option<&Id>, limit: Option<usize>) -> String {
    let mut text = String::new();
    for id in &listed.items {
        let _ = writeln!(text, "{id}");
    }
    if let Some(cursor) = &listed.cursor {
        let _ = write!(text, "more IDs remain: list them with ls {}", path(under));
        if let Some(limit) = limit {
            let _ = write!(text, " --limit {limit}");
        }
        let _ = writeln!(text, " --cursor {cursor}");
    }
    text
}

/// One line an entry, `<seq> <by> <action as JSON>`, then where to go on:
/// the cursor indexes the listing after `since`, so the hint repeats it, and
/// `limit` when given.
fn history(listed: &Page<Entry>, since: Option<u64>, limit: Option<usize>) -> String {
    let mut text = String::new();
    for entry in &listed.items {
        let action = serde_json::to_string(&entry.action).expect("an action serializes");
        let _ = writeln!(text, "{} {} {action}", entry.seq, entry.by);
    }
    if let Some(cursor) = &listed.cursor {
        text.push_str("more entries remain: list them with");
        if let Some(since) = since {
            let _ = write!(text, " --since {since}");
        }
        if let Some(limit) = limit {
            let _ = write!(text, " --limit {limit}");
        }
        let _ = writeln!(text, " --cursor {cursor}");
    }
    text
}

#[cfg(test)]
mod tests;
