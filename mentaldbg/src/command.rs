//! The actions, each defined once, and the paging every listing shares.
//! Pure.

use std::fmt;
use std::path::PathBuf;

use clap::Subcommand;
use serde::Serialize;

use crate::journal::Level;

#[derive(Debug, Subcommand)]
pub(crate) enum Command {
    /// Open a run file, such as a witness `mentalvm search` wrote to
    /// `.mental/runs/`, at step 0 at the model's top level.
    Open {
        /// The run file's path, from the project's root.
        path: PathBuf,
    },
    /// Show where the session stands: the step, and the line of the
    /// instance holding it at the level.
    Where,
    /// Show the run at another level.
    Level {
        /// The level; `effect` is one trace step.
        level: Level,
    },
    /// List the session's journal: each action that changed the session,
    /// in order, and who took it.
    History {
        /// List only the entries after this `seq`.
        #[arg(long)]
        since: Option<u64>,
        /// The most entries to list [default: 50].
        #[arg(long)]
        limit: Option<usize>,
        /// Go on where the last listing stopped; give it with that
        /// listing's `--since`, as a cursor counts the entries after it.
        #[arg(long)]
        cursor: Option<String>,
    },
}

/// The most items a listing gives when no limit is given.
const LIMIT: usize = 50;

/// One page of a listing, and where the next starts when more remain.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Page<T> {
    pub(crate) items: Vec<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cursor: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum CommandError {
    ZeroLimit,
    /// Not a number, or past the listing's end.
    Cursor(String),
}

impl fmt::Display for CommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CommandError::ZeroLimit => f.write_str(
                "the limit is 0, which lists nothing: list again without it, or with a limit \
                 of 1 or more",
            ),
            CommandError::Cursor(cursor) => write!(
                f,
                "the cursor `{cursor}` is not where a listing stopped: list again without it"
            ),
        }
    }
}

impl std::error::Error for CommandError {}

/// The page of `items` from `cursor`, the index of its first item as
/// decimal text, to at most `limit` items, 50 when not given.
///
/// # Errors
///
/// A limit of 0, or a cursor that is not a number or not an item's index.
pub(crate) fn page<T>(
    mut items: Vec<T>,
    limit: Option<usize>,
    cursor: Option<&str>,
) -> Result<Page<T>, CommandError> {
    let limit = limit.unwrap_or(LIMIT);
    if limit == 0 {
        return Err(CommandError::ZeroLimit);
    }
    let start = match cursor {
        None => 0,
        Some(text) => (text.parse().ok())
            .filter(|&start| start < items.len())
            .ok_or_else(|| CommandError::Cursor(text.to_owned()))?,
    };
    let end = start.saturating_add(limit).min(items.len());
    let cursor = (end < items.len()).then(|| end.to_string());
    items.truncate(end);
    Ok(Page {
        items: items.split_off(start),
        cursor,
    })
}

#[cfg(test)]
mod tests;
