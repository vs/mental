//! The command line: `mentaldbg history`, in a project's root, on the
//! session's journal `.mental/session.jsonl`. The file-system and output
//! edge.

use std::fmt::Write as _;
use std::fs;
use std::io::{self, Write};
use std::path::Path;

use anyhow::Context;
use clap::Parser;

use crate::command::{Command, Page, page};
use crate::journal::{Entry, parse};

const JOURNAL: &str = ".mental/session.jsonl";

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

/// Runs the action `cli` names in the project at `dir`, writing what it
/// prints to `out`; a reader that quits early is no failure.
///
/// # Errors
///
/// A journal that cannot be read or does not parse, a listing's bad limit
/// or cursor, or output that cannot be written.
///
/// # Panics
///
/// When an entry does not serialize: a bug, as an entry holds no map.
pub fn execute(cli: &Cli, dir: &Path, out: &mut dyn Write) -> anyhow::Result<()> {
    let text = match &cli.command {
        Command::History {
            since,
            limit,
            cursor,
        } => {
            let after = (read_journal(dir)?.into_iter())
                .filter(|entry| since.is_none_or(|since| entry.seq > since))
                .collect();
            let listed = page(after, *limit, cursor.as_deref())?;
            if cli.json {
                serde_json::to_string(&listed).expect("a page of entries serializes") + "\n"
            } else {
                history(&listed, *since, *limit)
            }
        }
    };
    match out.write_all(text.as_bytes()) {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(()),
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
