//! The session's journal, `.mental/session.jsonl`: one entry a line, each
//! an action that changed the session, who took it, and its place in the
//! order. Pure: the edge reads and appends the file.

use std::fmt;

use clap::ValueEnum;
use mental_model::Id;
use mentalvm::{Bounds, Choice};
use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entry {
    pub(crate) seq: u64,
    pub(crate) by: By,
    pub(crate) action: Action,
}

/// Who took an action: a person at the terminal or the one-shot command,
/// or an agent through MCP.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum By {
    Person,
    Agent,
}

impl fmt::Display for By {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            By::Person => "person",
            By::Agent => "agent",
        })
    }
}

/// An action that changes the session. A move holds its arguments, so a
/// move without any is journaled as its name holding `{}`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Action {
    Open(Opened),
    Level(Level),
    Next {},
    Step {},
    Finish {},
    BackNext {},
    BackStep {},
    BackFinish {},
    Goto {
        step: usize,
    },
    /// The focus `cd` went to; `None`, the model's root.
    Cd {
        id: Option<Id>,
    },
    Break(Condition),
    /// The breakpoint of this number, from 1, removed.
    Delete {
        number: usize,
    },
    Continue {},
    BackContinue {},
    /// The choice of this number, from 1, as `choices` lists them, fired
    /// for the step after `step`, the position it was taken at.
    Choose {
        k: usize,
        step: usize,
    },
    /// The first choice for the step after `step`, the position it was
    /// taken at, other than the run's own, fired.
    Flip {
        step: usize,
    },
    /// A fresh run, `mentalvm run` of no schedule within the acceptance
    /// bounds, held as `open` holds its run.
    Run(Opened),
    /// A note's text, pinned to the position it was taken at.
    Note {
        step: usize,
        text: String,
    },
}

impl Action {
    /// The run an `open` or a `run` opened.
    pub(crate) fn opened(&self) -> Option<&Opened> {
        match self {
            Action::Open(opened) | Action::Run(opened) => Some(opened),
            _ => None,
        }
    }
}

/// As it is typed at the terminal; a fork's and a note's step, which the
/// position gives, left out.
impl fmt::Display for Action {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Action::Open(opened) => write!(f, "open {}", opened.name),
            Action::Level(level) => write!(f, "level {level}"),
            Action::Next {} => f.write_str("next"),
            Action::Step {} => f.write_str("step"),
            Action::Finish {} => f.write_str("finish"),
            Action::BackNext {} => f.write_str("back-next"),
            Action::BackStep {} => f.write_str("back-step"),
            Action::BackFinish {} => f.write_str("back-finish"),
            Action::Goto { step } => write!(f, "goto {step}"),
            Action::Cd { id: None } => f.write_str("cd /"),
            Action::Cd { id: Some(id) } => write!(f, "cd /{id}"),
            Action::Break(condition) => write!(f, "break {condition}"),
            Action::Delete { number } => write!(f, "delete {number}"),
            Action::Continue {} => f.write_str("continue"),
            Action::BackContinue {} => f.write_str("back-continue"),
            Action::Choose { k, .. } => write!(f, "choose {k}"),
            Action::Flip { .. } => f.write_str("flip"),
            Action::Run(_) => f.write_str("run"),
            Action::Note { text, .. } => write!(f, "note {text}"),
        }
    }
}

/// What a breakpoint stops on, its IDs resolved whole when it was set.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Condition {
    /// A variable some committed row comes to have the value of.
    Var { var: Id, value: String },
    /// A transition of the variable, or with none of any tracked one.
    Transition {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        var: Option<Id>,
        from: String,
        to: String,
    },
    /// A node a step runs, or a move a step's move instance holds.
    Node { id: Id },
    /// The step that ends the run in a violation.
    Violation,
}

/// As `break` takes it.
impl fmt::Display for Condition {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Condition::Var { var, value } => write!(f, "{var} = {value}"),
            Condition::Transition { var, from, to } => {
                if let Some(var) = var {
                    write!(f, "{var} ")?;
                }
                write!(f, "{from}->{to}")
            }
            Condition::Node { id } => write!(f, "{id}"),
            Condition::Violation => f.write_str("violation"),
        }
    }
}

/// A run opened, held inline so the session does not depend on its file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Opened {
    pub(crate) name: String,
    /// The hash of the model the run was made on.
    #[serde(deserialize_with = "model")]
    pub(crate) model: String,
    pub(crate) bounds: Bounds,
    pub(crate) schedule: Vec<Choice>,
}

fn model<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let model = String::deserialize(deserializer)?;
    if mentalvm::is_model_hash(&model) {
        return Ok(model);
    }
    Err(serde::de::Error::custom(format!(
        "the model hash `{model}` is not 64 hex digits: an older mentaldbg wrote this line; once \
         it is deleted, open the run again with `mentaldbg open <run file>`"
    )))
}

/// The level the run is shown and moved at, from the top down.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ValueEnum, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Level {
    Outcome,
    Goal,
    Activation,
    Move,
    Effect,
}

impl fmt::Display for Level {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let value = (self.to_possible_value()).expect("every level is a value of `level <kind>`");
        f.write_str(value.get_name())
    }
}

/// A journal line that does not parse; the file is left as it is.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct JournalError {
    /// From 1.
    pub(crate) line: usize,
    /// In bytes, from 1.
    pub(crate) column: usize,
    pub(crate) problem: String,
}

impl fmt::Display for JournalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let JournalError {
            line,
            column,
            problem,
        } = self;
        write!(
            f,
            "line {line}, column {column} of .mental/session.jsonl: {problem}; mentaldbg \
             leaves the journal as it is: to go on, delete line {line} of \
             .mental/session.jsonl"
        )
    }
}

impl std::error::Error for JournalError {}

/// The entries of the journal's bytes.
///
/// # Errors
///
/// The first line that is not an entry, or that does not end with a
/// newline, as the last line of an append cut short does not.
pub(crate) fn parse(journal: &[u8]) -> Result<Vec<Entry>, JournalError> {
    (journal.split_inclusive(|&byte| byte == b'\n').zip(1..))
        .map(|(text, line)| {
            let Some(json) = text.strip_suffix(b"\n") else {
                return Err(JournalError {
                    line,
                    column: text.len() + 1,
                    problem: "the line does not end with a newline, as when an append was cut \
                              short"
                        .to_owned(),
                });
            };
            serde_json::from_slice(json).map_err(|error| {
                let message = error.to_string();
                let position = format!(" at line {} column {}", error.line(), error.column());
                JournalError {
                    line,
                    column: error.column().max(1),
                    problem: (message.strip_suffix(&position))
                        .unwrap_or(&message)
                        .to_owned(),
                }
            })
        })
        .collect()
}

/// The journal line of `entry`, with its newline.
pub(crate) fn line(entry: &Entry) -> String {
    let json = serde_json::to_string(entry)
        .expect("an entry serializes: it holds strings, numbers, IDs and lists, and no map");
    json + "\n"
}

#[cfg(test)]
mod tests;
