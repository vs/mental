//! The call ledger (specification 9.4), the file-system edge of stage 4's
//! calls: `.mental/calls.jsonl`, one line appended per call, failed calls
//! and repairs included.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: appends the call ledger under `.mental/`"
)]

use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use mental_model::Id;
use serde::{Deserialize, Serialize};

use crate::stage4::{Check, Role};

/// One call to the LLM, as the ledger keeps it. A record an accepted
/// answer produced keeps the `answer` of one of the line's `items` as its
/// `call`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Line {
    pub role: Role,
    pub backend: String,
    pub model: String,
    pub model_known_by: KnownBy,
    pub template: Template,
    /// The hash of the task as it was asked, which a repair's key does not
    /// tell apart from its unit's first task.
    pub task: String,
    /// The key of each unit the call asked for: one, or a unit per record
    /// of a packed names call. A repair shares its unit's key.
    pub units: Vec<String>,
    /// The hash of the answer as a whole; `None` for a call that gave no
    /// answer.
    pub answer: Option<String>,
    /// Each item the call settled, under its cache key: a packed names
    /// answer gives one per name it got right, and the vocabulary's last
    /// failed try gives its kept terms.
    pub items: Vec<Item>,
    /// What the task asks about: the system, the records it names, or the
    /// behavior it summarizes.
    pub records: Vec<Id>,
    /// Each check the answer failed: none when every item passed, or the
    /// call gave no answer.
    pub checks: Vec<Verdict>,
    pub tokens: Tokens,
    pub cost_usd: f64,
}

/// How the ledger knows which LLM answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KnownBy {
    /// The backend said which LLM answered.
    Reported,
    /// Only the LLM asked for is known.
    Requested,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub name: String,
    pub version: u32,
    pub hash: String,
}

/// An accepted item: its cache key and the hash of its own answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    pub key: String,
    pub answer: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Verdict {
    pub check: Check,
    pub failure: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    pub input: u64,
    pub cached: u64,
    pub output: u64,
}

#[derive(Debug)]
pub struct Ledger {
    path: PathBuf,
    /// Every line, in the order appended.
    lines: Vec<Line>,
}

#[derive(Debug)]
pub enum LedgerError {
    /// A line that does not read: the last one when a crash cut an append
    /// short.
    Torn {
        path: PathBuf,
        number: usize,
        reason: String,
    },
    Unreadable {
        path: PathBuf,
        error: io::Error,
    },
    Unwritable {
        path: PathBuf,
        error: io::Error,
    },
}

impl fmt::Display for LedgerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LedgerError::Torn {
                path,
                number,
                reason,
            } => write!(
                f,
                "line {number} of the call ledger `{}` {reason}; remove that line, which a crash \
                 may have cut short, and build again",
                path.display()
            ),
            LedgerError::Unreadable { path, error } => write!(
                f,
                "cannot read the call ledger `{}` ({error}); check that it is a file mentalc may \
                 read",
                path.display()
            ),
            LedgerError::Unwritable { path, error } => write!(
                f,
                "cannot append to the call ledger `{}` ({error}); free some space, or check that \
                 mentalc may write to it, and build again",
                path.display()
            ),
        }
    }
}

impl std::error::Error for LedgerError {}

impl Ledger {
    /// The ledger in `mental`, the project's `.mental/` folder, once every
    /// line it holds reads; empty when it is not there yet.
    ///
    /// # Errors
    ///
    /// When the ledger cannot be read, or a line does not read, as the
    /// last one does when a crash cut an append short.
    pub fn open(mental: &Path) -> Result<Ledger, LedgerError> {
        let path = mental.join("calls.jsonl");
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(LedgerError::Unreadable { path, error }),
        };
        let mut lines = Vec::new();
        for (index, line) in text.split_inclusive('\n').enumerate() {
            let read = match line.strip_suffix('\n') {
                Some(line) => serde_json::from_str::<Line>(line)
                    .map_err(|error| format!("does not read ({error})")),
                None => Err("does not end its line".to_owned()),
            };
            match read {
                Ok(line) => lines.push(line),
                Err(reason) => {
                    let number = index + 1;
                    return Err(LedgerError::Torn {
                        path,
                        number,
                        reason,
                    });
                }
            }
        }
        Ok(Ledger { path, lines })
    }

    /// Every line, those this ledger appended included, in their order.
    #[must_use]
    pub fn lines(&self) -> &[Line] {
        &self.lines
    }

    /// Appends `line` with one write, so a crash leaves it whole or torn,
    /// and a torn line is found when the ledger is opened; it is on the disk
    /// when this returns, so no cache entry written after it outlives it.
    ///
    /// # Errors
    ///
    /// When the ledger cannot be written; the build then stops before it
    /// writes the cache entries of the line's items.
    ///
    /// # Panics
    ///
    /// When the line's cost is not a finite number, which JSON cannot hold.
    pub fn append(&mut self, line: &Line) -> Result<(), LedgerError> {
        assert!(line.cost_usd.is_finite(), "a cost is a finite number");
        let mut text = serde_json::to_string(line).expect("a line is strings, numbers and lists");
        text.push('\n');
        let folder = self.path.parent().expect("the ledger is in `.mental/`");
        fs::create_dir_all(folder)
            .and_then(|()| {
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.path)
            })
            .and_then(|mut file| {
                file.write_all(text.as_bytes())?;
                file.sync_data()
            })
            .map_err(|error| LedgerError::Unwritable {
                path: self.path.clone(),
                error,
            })?;
        self.lines.push(line.clone());
        Ok(())
    }
}

#[cfg(test)]
mod tests;
