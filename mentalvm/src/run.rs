//! Run files: a run's schedule and how it ended, with the model and bounds
//! it ran on, as JSON. Pure: the CLI reads and writes the files.

use std::collections::BTreeMap;
use std::fmt;

use mental_model::{Id, Written};
use serde::{Deserialize, Deserializer, Serialize};

use crate::load::{FILES, ModelFiles};
use crate::search::{Bounds, OutcomeKind, Violation};
use crate::step::{Cap, Choice, Outcome};
use crate::trace;

/// A run, all by full ID (spec 12.6).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunFile {
    /// The [`model_hash`] of the model it ran on.
    pub model: String,
    pub bounds: Bounds,
    /// Empty: no fact ties a condition to its configuration read yet.
    #[serde(deserialize_with = "empty")]
    pub binding: BTreeMap<Id, Written>,
    pub schedule: Vec<Choice>,
    pub result: RunResult,
}

/// How the run ended; a run that has not ended is not stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum RunResult {
    Violation(Violation),
    BoundExceeded { cap: Cap },
    Normal,
}

impl RunResult {
    /// How a run that ended in `outcome` is stored.
    ///
    /// # Panics
    ///
    /// Never: every outcome but a normal end and a bound exceeded is a
    /// violation.
    #[must_use]
    pub fn of(outcome: &Outcome) -> RunResult {
        match outcome {
            Outcome::Normal => RunResult::Normal,
            Outcome::BoundExceeded { cap } => RunResult::BoundExceeded { cap: *cap },
            violated => RunResult::Violation(
                Violation::of(violated).expect("every other outcome is a violation"),
            ),
        }
    }
}

/// Why [`from_json`] refused a run file: where, and what.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunFileError {
    pub line: usize,
    pub column: usize,
    pub problem: String,
}

const FIX: &str = "write the run file again with `mentalvm search` or `mentalvm run`, or correct \
                   it where the message says";

impl fmt::Display for RunFileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let RunFileError {
            line,
            column,
            problem,
        } = self;
        write!(f, "line {line}, column {column}: {problem}; {FIX}")
    }
}

impl std::error::Error for RunFileError {}

/// A hash of the files of [`FILES`], in order; a run file whose `model`
/// differs ran on another model. A file outside [`FILES`] does not count.
/// shortcut: not cryptographic; switch to blake3 if run files are shared
/// between machines.
#[must_use]
pub fn model_hash(files: &ModelFiles) -> String {
    let mut bytes = Vec::new();
    for &file in FILES {
        match files.0.get(file) {
            Some(text) => {
                bytes.push(1);
                bytes.extend_from_slice(&(text.len() as u64).to_le_bytes());
                bytes.extend_from_slice(text.as_bytes());
            }
            None => bytes.push(0),
        }
    }
    format!("{:016x}", fnv1a(&bytes))
}

/// The 64-bit FNV-1a hash.
fn fnv1a(bytes: &[u8]) -> u64 {
    (bytes.iter()).fold(0xcbf2_9ce4_8422_2325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// The run file's text: indented JSON, one field or choice part per line,
/// and a final newline.
///
/// # Panics
///
/// Never: its map keys are IDs, which serialize as strings.
#[must_use]
pub fn to_json(run: &RunFile) -> String {
    let mut text = serde_json::to_string_pretty(run)
        .expect("a run file's map keys are IDs, which serialize as strings");
    text.push('\n');
    text
}

/// Reads a run file, laid out in any way; the model hash it holds is left
/// for the caller to compare with the model's.
///
/// # Errors
///
/// Text that is not JSON, or not a run file: a missing, unknown or
/// mistyped field, an ID that does not parse, or a binding that is not
/// empty.
pub fn from_json(text: &str) -> Result<RunFile, RunFileError> {
    serde_json::from_str(text).map_err(|error| {
        let message = error.to_string();
        let position = format!(" at line {} column {}", error.line(), error.column());
        RunFileError {
            line: error.line(),
            column: error.column(),
            problem: (message.strip_suffix(&position))
                .unwrap_or(&message)
                .to_owned(),
        }
    })
}

fn empty<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<Id, Written>, D::Error> {
    let binding = BTreeMap::deserialize(deserializer)?;
    if binding.is_empty() {
        return Ok(binding);
    }
    Err(serde::de::Error::custom(format!(
        "the binding names {} condition(s), and this mentalvm runs only with an empty binding",
        binding.len()
    )))
}

/// The longest file name the common file systems take, in bytes.
const NAME_MAX: usize = 255;

/// The file a violation's witness is stored in: one path component, the
/// slugs of the identity's parts joined by `--`, cut to fit, then a hash of
/// the whole identity, so that two violations alike in their slugs differ.
///
/// # Panics
///
/// Never: a violation holds no map.
#[must_use]
pub fn witness_file_name(violation: &Violation) -> String {
    let Violation {
        kind,
        var,
        from,
        to,
        by,
    } = violation;
    let kind = match kind {
        OutcomeKind::ModelGap => "model-gap",
        OutcomeKind::Deadlock => "deadlock",
        OutcomeKind::IllegalWrite => "illegal-write",
        OutcomeKind::ZeroTimeCycle => "zero-time-cycle",
    };
    let parts = [
        Some(kind),
        var.as_ref().map(trace::slug),
        from.as_ref().map(trace::from),
        to.as_ref().map(|to| trace::value(Some(to))),
        by.as_ref().map(trace::slug),
    ];
    let slugs: Vec<String> = (parts.into_iter().flatten())
        .map(file_safe)
        .filter(|slug| !slug.is_empty())
        .collect();
    let identity =
        serde_json::to_string(violation).expect("a violation holds no map, so it serializes");
    let suffix = format!("--{:016x}.json", fnv1a(identity.as_bytes()));
    let mut name = slugs.join("--");
    name.truncate(NAME_MAX - suffix.len());
    name + &suffix
}

/// The ASCII letters and digits of `text`, lowercased, each run of other
/// characters one `-`.
fn file_safe(text: &str) -> String {
    (text.split(|c: char| !c.is_ascii_alphanumeric()))
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .to_ascii_lowercase()
}

#[cfg(test)]
pub(crate) mod tests;
