//! The command line: `mentaldbg <action>`, in a project's root, on the
//! session's journal `.mental/session.jsonl`. The file-system and output
//! edge: each action reads the model, then holds the lock
//! `.mental/session.lock` while it reads the journal, computes and appends.

use std::fmt::{self, Write as _};
use std::fs::{self, File, TryLockError};
use std::io::{self, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow, bail};
use clap::Parser;
use mentalvm::{Program, from_json, load, model_hash, read_model};
use serde::Serialize;

use crate::command::{Command, Page, page};
use crate::journal::{Action, By, Entry, Opened, line, parse};
use crate::session::{Moved, Place, Session, fold};

const JOURNAL: &str = ".mental/session.jsonl";
const LOCK: &str = ".mental/session.lock";
const RUNS: &str = ".mental/runs";
/// How long an action waits for another `mentaldbg` to release the lock.
const WAIT: Duration = Duration::from_secs(5);
const RETRY: Duration = Duration::from_millis(20);

/// Steps a run of the model `mentalc build` wrote, on one journaled session
/// per project.
#[derive(Debug, Parser)]
#[command(name = "mentaldbg", version)]
pub struct Cli {
    #[command(subcommand)]
    command: Command,
    /// Print the result as JSON
    #[arg(long, global = true)]
    json: bool,
}

/// How an action that ran ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Done: exit code 0.
    Success,
    /// A move landed on the step that ends the run in a violation: exit
    /// code 1.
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
/// failure.
///
/// # Errors
///
/// A model that cannot be read or loaded; a run file that cannot be read,
/// or that does not replay on the model; the lock held past its wait; a
/// journal that cannot be read, does not parse or cannot be appended to; no
/// session, or a model changed since its `open`; a level the model lacks; a
/// `goto` past the run's end; a listing's bad limit or cursor; or output
/// that cannot be written.
///
/// # Panics
///
/// When an entry or a place does not serialize, or an action that checked
/// that a run is open finds none: a bug.
pub fn execute(cli: &Cli, dir: &Path, by: By, out: &mut dyn Write) -> anyhow::Result<Status> {
    let (text, status) = match &cli.command {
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
            let text = if cli.json {
                serde_json::to_string(&listed).expect("a page of entries serializes") + "\n"
            } else {
                history(&listed, *since, *limit)
            };
            (text, Status::Success)
        }
        Command::Open { path } => {
            let (program, hash) = model(dir)?;
            let opened = read_run(dir, path, hash)?;
            let _lock = locked(dir)?;
            let mut entries = read_journal(dir)?;
            let entry = next(&entries, by, Action::Open(opened));
            entries.push(entry.clone());
            let session = fold(&program, entries)?;
            append(dir, &entry)?;
            (
                printed(cli.json, &place(&session, &program)),
                Status::Success,
            )
        }
        Command::Where => {
            let (program, hash) = model(dir)?;
            let _lock = locked(dir)?;
            let session = current(dir, &program, &hash, read_journal(dir)?)?;
            (
                printed(cli.json, &place(&session, &program)),
                Status::Success,
            )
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
                printed(cli.json, &place(&session, &program)),
                Status::Success,
            )
        }
        Command::Next => moving(dir, by, cli.json, Action::Next {})?,
        Command::Step => moving(dir, by, cli.json, Action::Step {})?,
        Command::Finish => moving(dir, by, cli.json, Action::Finish {})?,
        Command::BackNext => moving(dir, by, cli.json, Action::BackNext {})?,
        Command::BackStep => moving(dir, by, cli.json, Action::BackStep {})?,
        Command::BackFinish => moving(dir, by, cli.json, Action::BackFinish {})?,
        Command::Goto { step } => moving(dir, by, cli.json, Action::Goto { step: *step })?,
    };
    match out.write_all(text.as_bytes()) {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(status),
    }
}

/// Takes the move `action` by `by` and shows where it landed, journaling
/// it only when it changes the position or the level; a landing on the
/// step that ends the run in a violation fails.
fn moving(dir: &Path, by: By, json: bool, action: Action) -> anyhow::Result<(String, Status)> {
    let (program, hash) = model(dir)?;
    let _lock = locked(dir)?;
    let entries = read_journal(dir)?;
    let entry = next(&entries, by, action);
    let mut session = current(dir, &program, &hash, entries)?;
    let moved = session.moved(&program, &entry)?;
    let status = match moved {
        Moved::Already { .. } => Status::Success,
        Moved::To(_) => {
            append(dir, &entry)?;
            if session.at_violation() {
                Status::Failure
            } else {
                Status::Success
            }
        }
    };
    Ok((printed(json, &moved), status))
}

/// The model `mentalc build` wrote to `dir`, loaded, and its hash.
fn model(dir: &Path) -> anyhow::Result<(Program, String)> {
    let files = read_model(dir)?;
    let program = load(&files).map_err(|error| anyhow!(".mental/{error}"))?;
    Ok((program, model_hash(&files)))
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
/// leaves at most a torn last line, which the next read refuses.
fn append(dir: &Path, entry: &Entry) -> anyhow::Result<()> {
    (File::options().create(true).append(true))
        .open(dir.join(JOURNAL))
        .and_then(|mut journal| journal.write_all(line(entry).as_bytes()))
        .with_context(|| {
            format!("cannot append to {JOURNAL}; check that it is a file you may write")
        })
}

/// The session of `entries` on `program`, of hash `model`, refused when no
/// run is open or the model changed since its `open`.
fn current(
    dir: &Path,
    program: &Program,
    model: &str,
    entries: Vec<Entry>,
) -> anyhow::Result<Session> {
    let last_open = (entries.iter().rev()).find_map(|entry| match &entry.action {
        Action::Open(opened) => Some(opened),
        _ => None,
    });
    if let Some(opened) = last_open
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

fn printed(json: bool, shown: &(impl Serialize + fmt::Display)) -> String {
    if json {
        serde_json::to_string(shown)
            .expect("a place or a move serializes: it holds text and numbers")
            + "\n"
    } else {
        shown.to_string()
    }
}

/// The journal's entries; none before the first action that changes the
/// session writes it.
fn read_journal(dir: &Path) -> anyhow::Result<Vec<Entry>> {
    let bytes = match fs::read(dir.join(JOURNAL)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => {
            return Err(error).with_context(|| {
                format!("cannot read {JOURNAL}; check that it is a file you may read")
            });
        }
    };
    Ok(parse(&bytes)?)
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
