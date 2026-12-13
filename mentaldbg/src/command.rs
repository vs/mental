//! The actions, each defined once, the paging every listing shares, and
//! the break conditions' text forms. Pure.

use std::fmt;
use std::path::PathBuf;

use clap::Subcommand;
use mental_model::Id;
use serde::Serialize;

use crate::index::{Index, IndexError};
use crate::journal::{Condition, Level};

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
    /// Go to the next step where an instance at the level completes; the
    /// run's end when none.
    Next,
    /// Go, as `next`, to the next completion one level down, and show the
    /// run there.
    Step,
    /// Go to where the instance one level up that holds the position's step
    /// completes, or with none after the position, to the next completion
    /// one level up, and show the run there; at the top, to the run's end.
    Finish,
    /// Go back to the last step before the position where an instance at
    /// the level completes; step 0 when none.
    BackNext,
    /// Go back, as `back-next`, to the last completion one level down, and
    /// show the run there.
    BackStep,
    /// Go back to the step before the first step of the instance one level
    /// up that holds the position's step, or with none, to the last
    /// completion one level up, and show the run there; at the top, to
    /// step 0.
    BackFinish,
    /// Go to a step.
    Goto {
        /// The step, from 0, where nothing has fired, to the run's length.
        step: usize,
    },
    /// Go to an ID of the model, which `ls` and `show` start from.
    Cd {
        /// A path from the focus: its segments, `..` up one, and with a
        /// leading `/` from the model's root; or an ID whole. With none, the
        /// model's root.
        id: Option<String>,
    },
    /// List the IDs directly under an ID; under the model's root, its
    /// systems.
    Ls {
        /// A path or an ID, as `cd` takes it; with none, the focus.
        id: Option<String>,
        /// The most IDs to list [default: 50].
        #[arg(long)]
        limit: Option<usize>,
        /// Go on where the last listing stopped.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Show a record: its kind, and its name, summary and source anchor when
    /// the model has them.
    Show {
        /// A path or an ID, as `cd` takes it; with none, the focus.
        id: Option<String>,
    },
    /// Set a breakpoint, which `continue` and `back-continue` stop at.
    Break {
        /// `<variable> = <value>`, where a row's variable comes to have the
        /// value; `<from>-><to>`, a transition of any variable, or
        /// `<variable> <from>-><to>`, of one, quoted in a shell, as
        /// `'DONE->RUNNING'`; a node or move ID, where a step runs it; or
        /// `violation`, where the run ends in one. IDs as `cd` takes them.
        #[arg(required = true)]
        condition: Vec<String>,
    },
    /// List the breakpoints, numbered from 1.
    Breaks,
    /// Remove a breakpoint, saying which, and list the rest.
    Delete {
        /// Its number, as `breaks` lists it.
        number: usize,
    },
    /// Go to the next step where a breakpoint holds; the run's end when
    /// none.
    Continue,
    /// Go back to the last step before the position where a breakpoint
    /// holds; step 0 when none.
    BackContinue,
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

/// A break condition's text that does not name one.
#[derive(Debug)]
pub(crate) enum ConditionError {
    /// Text of none of the forms.
    Form(String),
    /// An ID that resolves to the model's root, as typed.
    Root(String),
    /// An ID, as typed and resolved, of a kind the form cannot take: its
    /// record's kind, `None` with no record of its own; and the kind needed.
    Kind {
        text: String,
        id: Id,
        found: Option<String>,
        needed: &'static str,
    },
    Id(IndexError),
}

impl fmt::Display for ConditionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConditionError::Form(text) => write!(
                f,
                "`{text}` is no break condition: give `<variable> = <value>`, `<from>-><to>`, \
                 `<variable> <from>-><to>`, a node or move ID, or `violation`, IDs as `cd` \
                 takes them; in a shell, quote a transition, as `'DONE->RUNNING'`, as `>` \
                 redirects"
            ),
            ConditionError::Root(text) => write!(
                f,
                "`{text}` names the model's root, which a condition cannot name: name a \
                 variable, node or move under it, as `mentaldbg ls` lists them"
            ),
            ConditionError::Kind {
                text,
                id,
                found,
                needed,
            } => {
                write!(f, "`{text}` names {id}, ")?;
                match found {
                    Some(kind) => write!(f, "a {kind}")?,
                    None => f.write_str("an ID with no record of its own")?,
                }
                write!(
                    f,
                    ", where the condition needs {needed}: name one, as `mentaldbg ls` lists them"
                )
            }
            ConditionError::Id(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for ConditionError {}

/// The condition `text` gives, its IDs resolved on `index` from `focus`.
///
/// # Errors
///
/// Text of none of the forms, or an ID the model lacks, that is its root,
/// or that is of a kind the form cannot take.
pub(crate) fn condition(
    text: &str,
    index: &Index,
    focus: Option<&Id>,
) -> Result<Condition, ConditionError> {
    let form = || ConditionError::Form(text.to_owned());
    let kind = |id: &Id| index.record(id).map(|record| record.kind.as_str());
    let id = |text: &str, needed: &'static str, takes: &dyn Fn(&Id) -> bool| match index
        .resolve(focus, text)
    {
        Ok(Some(id)) if takes(&id) => Ok(id),
        Ok(Some(id)) => Err(ConditionError::Kind {
            text: text.to_owned(),
            found: kind(&id).map(str::to_owned),
            id,
            needed,
        }),
        Ok(None) => Err(ConditionError::Root(text.to_owned())),
        Err(error) => Err(ConditionError::Id(error)),
    };
    let variable = |text: &str| id(text, "a variable", &|id| kind(id) == Some("state_var"));
    let node = |text: &str| {
        let under_a_behavior =
            |id: &Id| id.parent().is_some_and(|up| kind(&up) == Some("behavior"));
        id(text, "a node or a move", &under_a_behavior)
    };
    if let Some((var, value)) = text.split_once('=') {
        let (var, value) = (var.trim(), value.trim());
        if var.is_empty() || value.is_empty() || var.contains(char::is_whitespace) {
            return Err(form());
        }
        return Ok(Condition::Var {
            var: variable(var)?,
            value: value.to_owned(),
        });
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    match words[..] {
        ["violation"] => Ok(Condition::Violation),
        [word] if word.contains("->") => {
            let (from, to) = transition(word).ok_or_else(form)?;
            Ok(Condition::Transition {
                var: None,
                from: from.to_owned(),
                to: to.to_owned(),
            })
        }
        [word] if word.ends_with('-') => Err(form()),
        [word] => Ok(Condition::Node { id: node(word)? }),
        [var, word] => {
            let (from, to) = transition(word).ok_or_else(form)?;
            Ok(Condition::Transition {
                var: Some(variable(var)?),
                from: from.to_owned(),
                to: to.to_owned(),
            })
        }
        _ => Err(form()),
    }
}

/// The `from` and `to` of `word`, `<from>-><to>`.
fn transition(word: &str) -> Option<(&str, &str)> {
    (word.split_once("->")).filter(|(from, to)| !from.is_empty() && !to.is_empty())
}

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
