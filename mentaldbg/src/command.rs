//! The actions, each defined once, the paging every listing shares, the
//! break conditions' text forms, and the state at a position. Pure.

use std::collections::BTreeMap;
use std::fmt::{self, Write as _};
use std::path::PathBuf;

use clap::{Args, Subcommand};
use mental_model::Id;
use mentalvm::{ActivationView, ChannelView, LockView, RowView, View, ending, view};
use schemars::JsonSchema;
use serde::Serialize;

use crate::index::{Index, IndexError};
use crate::journal::{Condition, Level};
use crate::session::Run;

/// Each action, as the command line parses it and as MCP lists it: a tool
/// of the action's name, its arguments the input schema's properties.
#[derive(Debug, Subcommand, JsonSchema)]
#[schemars(tag = "tool", rename_all = "kebab-case", deny_unknown_fields)]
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
    /// Show what the run holds at the position: each store's rows, the
    /// live activations, each wire's messages and the locks; at a step
    /// that ended the run, what it held after the step before, and how it
    /// ended.
    State(StateArgs),
    /// List the choices for the step after the position, numbered from 1,
    /// each with the trace line firing it prints, the run's own marked.
    Choices {
        /// The most choices to list [default: 50].
        #[arg(long)]
        limit: Option<usize>,
        /// Go on where the last listing stopped.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Fork the run: fire the choice of this number for the step after the
    /// position, go on with the first choice offered, as `mentalvm run`
    /// does, and go to the step it fired.
    Choose {
        /// Its number, as `choices` lists it.
        k: usize,
    },
    /// Fork the run, as `choose` does, at the first choice other than the
    /// run's own.
    Flip,
    /// Open a fresh run, as `mentalvm run` makes one: the first choice
    /// offered each time, within the acceptance bounds.
    Run,
    /// Search every ordering the run's bounds allow from the position, the
    /// run's choices up to it kept, and list the violations found, numbered
    /// from 1.
    Search {
        /// Open the run of the violation of this number, as `search` lists
        /// it.
        #[arg(long, conflicts_with_all = ["limit", "cursor"])]
        open: Option<usize>,
        /// The most violations to list [default: 50].
        #[arg(long)]
        limit: Option<usize>,
        /// Go on where the last listing stopped.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Pin a note to the position, as the run's notes and the journal keep
    /// it.
    Note {
        /// The note's text: its words, joined by one space.
        #[arg(required = true, value_parser = word)]
        text: Vec<String>,
    },
    /// List the notes of the run open, each with its step and who took it.
    Notes {
        /// The most notes to list [default: 50].
        #[arg(long)]
        limit: Option<usize>,
        /// Go on where the last listing stopped.
        #[arg(long)]
        cursor: Option<String>,
    },
    /// Write the run as a run file `mentalvm replay` reads, to a path that
    /// does not exist yet.
    Save {
        /// From the project's root.
        path: PathBuf,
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

/// What `state` lists, and from where.
#[derive(Debug, Default, Args, JsonSchema)]
#[schemars(deny_unknown_fields)]
pub(crate) struct StateArgs {
    /// List only this store's rows: a path or an ID, as `cd` takes it.
    #[arg(long)]
    pub(crate) store: Option<String>,
    /// List only this activation, named as `state` names it, such as `a2`.
    #[arg(long)]
    activation: Option<String>,
    /// The most rows, and the most activations, to list [default: 50].
    #[arg(long)]
    limit: Option<usize>,
    /// Go on where the last listing of rows stopped.
    #[arg(long)]
    rows_cursor: Option<String>,
    /// Go on where the last listing of activations stopped.
    #[arg(long)]
    activations_cursor: Option<String>,
}

/// A word of a note, refused when it holds only spaces, so no note is
/// blank, or a control character, such as a newline or an escape, so
/// `notes` prints each note as one line of plain text.
fn word(text: &str) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err(
            "a note's words hold text, not only spaces: give its text after `note`, \
             as `mentaldbg note the claim is read twice`"
                .to_owned(),
        );
    }
    if text.chars().any(char::is_control) {
        return Err(
            "a note's words hold no control character, such as a newline: give the note on \
             one line, without control characters"
                .to_owned(),
        );
    }
    Ok(text.to_owned())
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

/// An ID, as typed, that names nothing of the kind wanted; each `needs`
/// says what needs it and of what kind, as `the condition needs a
/// variable`.
#[derive(Debug)]
pub(crate) enum IdError {
    /// An ID that resolves to the model's root.
    Root {
        text: String,
        needs: &'static str,
    },
    /// An ID, resolved, of another kind: its record's kind, `None` with no
    /// record of its own.
    Kind {
        text: String,
        id: Id,
        found: Option<String>,
        needs: &'static str,
    },
    Index(IndexError),
}

impl fmt::Display for IdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            IdError::Root { text, needs } => write!(
                f,
                "`{text}` names the model's root, where {needs}: name one under it, as \
                 `mentaldbg ls` lists them"
            ),
            IdError::Kind {
                text,
                id,
                found,
                needs,
            } => {
                write!(f, "`{text}` names {id}, ")?;
                match found {
                    Some(kind) => write!(f, "a {kind}")?,
                    None => f.write_str("an ID with no record of its own")?,
                }
                write!(f, ", where {needs}: name one, as `mentaldbg ls` lists them")
            }
            IdError::Index(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for IdError {}

/// The ID `text` names on `index` from `focus`, when `takes` takes it.
fn typed(
    index: &Index,
    focus: Option<&Id>,
    text: &str,
    needs: &'static str,
    takes: &dyn Fn(&Id) -> bool,
) -> Result<Id, IdError> {
    match index.resolve(focus, text) {
        Ok(Some(id)) if takes(&id) => Ok(id),
        Ok(Some(id)) => Err(IdError::Kind {
            text: text.to_owned(),
            found: index.record(&id).map(|record| record.kind.clone()),
            id,
            needs,
        }),
        Ok(None) => Err(IdError::Root {
            text: text.to_owned(),
            needs,
        }),
        Err(error) => Err(IdError::Index(error)),
    }
}

/// A break condition's text that does not name one.
#[derive(Debug)]
pub(crate) enum ConditionError {
    /// Text of none of the forms.
    Form(String),
    /// A transition of more than one `->`, which no step could commit.
    Arrows(String),
    Id(IdError),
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
            ConditionError::Arrows(text) => write!(
                f,
                "`{text}` has more than one `->`, and a transition takes one: give \
                 `<from>-><to>` or `<variable> <from>-><to>`, quoted in a shell, as \
                 `'DONE->RUNNING'`"
            ),
            ConditionError::Id(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for ConditionError {}

/// The condition `text` gives, its IDs resolved on `index` from `focus`.
///
/// # Errors
///
/// Text of none of the forms, a transition of more than one `->`, or an ID
/// the model lacks, that is its root, or that is of a kind the form cannot
/// take.
pub(crate) fn condition(
    text: &str,
    index: &Index,
    focus: Option<&Id>,
) -> Result<Condition, ConditionError> {
    let form = || ConditionError::Form(text.to_owned());
    let kind = |id: &Id| index.record(id).map(|record| record.kind.as_str());
    let id = |text: &str, needs: &'static str, takes: &dyn Fn(&Id) -> bool| {
        typed(index, focus, text, needs, takes).map_err(ConditionError::Id)
    };
    let variable = |text: &str| {
        let needs = "the condition needs a variable";
        id(text, needs, &|id| kind(id) == Some("state_var"))
    };
    let node = |text: &str| {
        let under_a_behavior =
            |id: &Id| id.parent().is_some_and(|up| kind(&up) == Some("behavior"));
        id(
            text,
            "the condition needs a node or a move",
            &under_a_behavior,
        )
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
            let (from, to) = transition(text, word)?;
            Ok(Condition::Transition {
                var: None,
                from: from.to_owned(),
                to: to.to_owned(),
            })
        }
        [word] if word.ends_with('-') => Err(form()),
        [word] => Ok(Condition::Node { id: node(word)? }),
        [var, word] => {
            let (from, to) = transition(text, word)?;
            Ok(Condition::Transition {
                var: Some(variable(var)?),
                from: from.to_owned(),
                to: to.to_owned(),
            })
        }
        _ => Err(form()),
    }
}

/// The `from` and `to` of `word`, `<from>-><to>`, a word of the condition
/// `text`.
fn transition<'a>(text: &str, word: &'a str) -> Result<(&'a str, &'a str), ConditionError> {
    if word.matches("->").count() > 1 {
        return Err(ConditionError::Arrows(text.to_owned()));
    }
    (word.split_once("->"))
        .filter(|(from, to)| !from.is_empty() && !to.is_empty())
        .ok_or_else(|| ConditionError::Form(text.to_owned()))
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

/// The store `text` names on `index` from `focus`, for `state --store`.
///
/// # Errors
///
/// An ID the model lacks, its root, or an ID that is no store.
pub(crate) fn resolve_store(index: &Index, focus: Option<&Id>, text: &str) -> Result<Id, IdError> {
    let is_store = |id: &Id| {
        index
            .record(id)
            .is_some_and(|record| record.kind == "store")
    };
    typed(index, focus, text, "`--store` needs a store", &is_store)
}

/// A `state` that cannot be shown as asked.
#[derive(Debug)]
pub(crate) enum StateError {
    /// A name no live activation has after the step `after`, and the names
    /// of those live.
    Activation {
        name: String,
        after: usize,
        live: Vec<String>,
    },
    /// A bad limit, or a bad cursor of the list `what` names, `rows` or
    /// `activations`.
    Page {
        what: &'static str,
        error: CommandError,
    },
}

impl fmt::Display for StateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StateError::Activation { name, after, live } if live.is_empty() => write!(
                f,
                "no live activation is named {name} at step {after}, as none is live; show the \
                 state without `--activation`"
            ),
            StateError::Activation { name, after, live } => write!(
                f,
                "no live activation is named {name} at step {after}; name one that is: {}",
                live.join(", ")
            ),
            StateError::Page {
                what,
                error: CommandError::Cursor(cursor),
            } => write!(
                f,
                "`--{what}-cursor {cursor}` is not where the {what}' listing stopped: list again \
                 without it"
            ),
            StateError::Page { error, .. } => error.fmt(f),
        }
    }
}

impl std::error::Error for StateError {}

/// What a run holds at a position, as `state` shows it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct State {
    position: usize,
    /// The run's steps.
    length: usize,
    /// The steps the view is after: the position, or the step before it
    /// when the position's step ended the run, leaving no configuration.
    after: usize,
    /// How the run ended, when the position's step ended it.
    #[serde(skip_serializing_if = "Option::is_none")]
    ended: Option<String>,
    #[serde(flatten)]
    shown: Shown,
}

impl fmt::Display for State {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let State {
            position,
            length,
            after,
            ended,
            shown,
        } = self;
        let ended = (ended.as_ref()).map_or_else(String::new, |ended| {
            format!("; step {position} ended the run, leaving no state after it: {ended}")
        });
        writeln!(f, "state after step {after} of {length}{ended}")?;
        shown.fmt(f)
    }
}

/// A view, narrowed and paged as `state` was asked.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Shown {
    rows: Page<StoreRow>,
    activations: Page<ActivationView>,
    channels: BTreeMap<Id, ChannelView>,
    locks: Vec<LockView>,
    /// Where to go on with the rows, when more remain.
    #[serde(skip)]
    more_rows: Option<String>,
    /// Where to go on with the activations, when more remain.
    #[serde(skip)]
    more_activations: Option<String>,
}

impl fmt::Display for Shown {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for StoreRow { store, row, values } in &self.rows.items {
            let values: Vec<String> = (values.iter())
                .map(|(var, value)| format!("{}={value}", last(var)))
                .collect();
            writeln!(f, "row {store} {row}: {}", values.join(", "))?;
        }
        if let Some(more) = &self.more_rows {
            writeln!(f, "{more}")?;
        }
        for activation in &self.activations.items {
            let ActivationView {
                name,
                port,
                node,
                pending,
                waiting,
            } = activation;
            write!(f, "activation {name} {port} at {node}")?;
            if *waiting {
                f.write_str(", waiting")?;
            }
            let pending: Vec<String> = (pending.iter())
                .map(|write| format!("{} {}={}", write.row, last(&write.var), write.to))
                .collect();
            if !pending.is_empty() {
                write!(f, "; pending {}", pending.join(", "))?;
            }
            writeln!(f)?;
        }
        if let Some(more) = &self.more_activations {
            writeln!(f, "{more}")?;
        }
        for (port, ChannelView { queued, held }) in &self.channels {
            let messages: Vec<String> = [("queued", queued), ("held", held)]
                .into_iter()
                .filter(|(_, names)| !names.is_empty())
                .map(|(how, names)| format!("{how} {}", names.join(", ")))
                .collect();
            writeln!(f, "channel {port}: {}", messages.join("; "))?;
        }
        for LockView { row, holder } in &self.locks {
            writeln!(f, "lock {row} held by {holder}")?;
        }
        Ok(())
    }
}

/// The last segment of `id`, as `var:status`.
fn last(id: &Id) -> &str {
    (id.as_str().rsplit_once('/')).map_or(id.as_str(), |(_, last)| last)
}

/// A row, and the store it is in.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct StoreRow {
    store: Id,
    row: String,
    /// The value of each variable the row has one of.
    values: BTreeMap<Id, String>,
}

/// What `run` holds at `position`, narrowed to `store`, as
/// `resolve_store` read `args`' store, and as the rest of `args` asks.
///
/// # Errors
///
/// A name no live activation has; or a bad limit or cursor.
pub(crate) fn state(
    run: &Run,
    position: usize,
    store: Option<&Id>,
    args: &StateArgs,
) -> Result<State, StateError> {
    let (after, ended) = match run.configs.get(position) {
        Some(_) => (position, None),
        None => (position - 1, Some(ending(Some(&run.outcome)))),
    };
    let viewed = view(&run.steps[..after], &run.configs[after]);
    Ok(State {
        position,
        length: run.steps.len(),
        after,
        ended,
        shown: shown(viewed, after, store, args)?,
    })
}

/// `viewed`, the view after the step `after`: its rows of `store`, or of
/// every store, and its activations, or the one `args` names, each paged
/// as `args` asks; its messages and locks.
fn shown(
    viewed: View,
    after: usize,
    store: Option<&Id>,
    args: &StateArgs,
) -> Result<Shown, StateError> {
    let View {
        stores,
        activations,
        channels,
        locks,
    } = viewed;
    let rows = (stores.into_iter())
        .filter(|(id, _)| store.is_none_or(|store| id == store))
        .flat_map(|(store, rows)| {
            (rows.into_iter()).map(move |RowView { row, values }| StoreRow {
                store: store.clone(),
                row,
                values,
            })
        })
        .collect();
    let activations = match &args.activation {
        None => activations,
        Some(name) => {
            let (named, others): (Vec<_>, Vec<_>) =
                (activations.into_iter()).partition(|activation| activation.name == *name);
            if named.is_empty() {
                return Err(StateError::Activation {
                    name: name.clone(),
                    after,
                    live: others
                        .into_iter()
                        .map(|activation| activation.name)
                        .collect(),
                });
            }
            named
        }
    };
    let paged = |what, error| StateError::Page { what, error };
    let rows = page(rows, args.limit, args.rows_cursor.as_deref())
        .map_err(|error| paged("rows", error))?;
    let activations = page(activations, args.limit, args.activations_cursor.as_deref())
        .map_err(|error| paged("activations", error))?;
    let mut again = String::from("state");
    if let Some(store) = store {
        let _ = write!(again, " --store /{store}");
    }
    if let Some(name) = &args.activation {
        let _ = write!(again, " --activation {name}");
    }
    if let Some(limit) = args.limit {
        let _ = write!(again, " --limit {limit}");
    }
    let more = |what: &str, next: &Option<String>, other: (&str, &Option<String>)| {
        next.as_ref().map(|next| {
            let mut hint = format!("more {what} remain: list them with {again}");
            if let (flag, Some(cursor)) = other {
                let _ = write!(hint, " --{flag} {cursor}");
            }
            let _ = write!(hint, " --{what}-cursor {next}");
            hint
        })
    };
    Ok(Shown {
        more_rows: more(
            "rows",
            &rows.cursor,
            ("activations-cursor", &args.activations_cursor),
        ),
        more_activations: more(
            "activations",
            &activations.cursor,
            ("rows-cursor", &args.rows_cursor),
        ),
        rows,
        activations,
        channels,
        locks,
    })
}

#[cfg(test)]
mod tests;
