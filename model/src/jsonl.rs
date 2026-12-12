//! Canonical JSONL: one record per line, lines in the records' order, each
//! exactly as [`write`] makes it, and a final newline. Every record type
//! declares its `id` first, so its derived order sorts by ID.

use std::fmt;

use serde::Serialize;
use serde::de::DeserializeOwned;

/// The one format version of the whole model. A model in another version
/// is not read: it is built again.
pub const FORMAT_VERSION: u32 = 7;

/// The text of `model/format.json`, which names [`FORMAT_VERSION`].
#[must_use]
pub fn format_json() -> String {
    written_format(FORMAT_VERSION)
}

fn written_format(version: u32) -> String {
    format!("{{\"version\":{version}}}\n")
}

/// Checks the text of `model/format.json` against [`FORMAT_VERSION`].
///
/// # Errors
///
/// When the text names no version, or another one.
pub fn read_format(text: &str) -> Result<(), FormatError> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Format {
        version: u32,
    }
    let Ok(Format { version }) = serde_json::from_str(text) else {
        return Err(FormatError::NotAFormatFile);
    };
    if text != written_format(version) {
        return Err(FormatError::NotAFormatFile);
    }
    if version == FORMAT_VERSION {
        Ok(())
    } else {
        Err(FormatError::Version { found: version })
    }
}

/// Why a `format.json` is not this build's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FormatError {
    NotAFormatFile,
    Version { found: u32 },
}

impl fmt::Display for FormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let problem = match self {
            FormatError::NotAFormatFile => {
                "`format.json` does not name a format version".to_owned()
            }
            FormatError::Version { found } => format!(
                "the model is in format version {found} and this build reads version {FORMAT_VERSION}"
            ),
        };
        write!(f, "{problem}; run `mentalc build` to write the model again")
    }
}

impl std::error::Error for FormatError {}

/// The file of `records`, sorted.
pub fn write<T: Serialize + Ord>(records: &[T]) -> String {
    let mut sorted: Vec<&T> = records.iter().collect();
    sorted.sort();
    let mut text = String::new();
    for record in sorted {
        text.push_str(&line(record));
        text.push('\n');
    }
    text
}

/// The records of a file [`write`] made. Anything else is rejected, so an
/// accepted file is written back to the same bytes.
///
/// # Errors
///
/// At the first line that is not a record, not canonical or out of order,
/// or when the file does not end with a newline.
pub fn read<T: DeserializeOwned + Serialize + Ord>(text: &str) -> Result<Vec<T>, ReadError> {
    let mut records: Vec<T> = Vec::new();
    if text.is_empty() {
        return Ok(records);
    }
    let Some(body) = text.strip_suffix('\n') else {
        let line = text.split('\n').count();
        return Err(ReadError {
            line,
            reason: ReadReason::NoFinalNewline,
        });
    };
    for (index, text_line) in body.split('\n').enumerate() {
        let line_number = index + 1;
        let fail = |reason| ReadError {
            line: line_number,
            reason,
        };
        let record: T = serde_json::from_str(text_line).map_err(|error| fail(invalid(&error)))?;
        let canonical = line(&record);
        if canonical != text_line {
            let differs_at = text_line
                .bytes()
                .zip(canonical.bytes())
                .position(|(a, b)| a != b);
            let column = differs_at.unwrap_or(canonical.len().min(text_line.len())) + 1;
            return Err(fail(ReadReason::NotCanonical { column }));
        }
        if records.last().is_some_and(|previous| *previous > record) {
            return Err(fail(ReadReason::Unsorted));
        }
        records.push(record);
    }
    Ok(records)
}

fn line<T: Serialize>(record: &T) -> String {
    serde_json::to_string(record)
        .expect("a record serializes: its fields are strings, numbers, IDs and records")
}

fn invalid(error: &serde_json::Error) -> ReadReason {
    let message = error.to_string();
    let position = format!(" at line {} column {}", error.line(), error.column());
    ReadReason::Invalid {
        column: error.column(),
        message: message
            .strip_suffix(&position)
            .unwrap_or(&message)
            .to_owned(),
    }
}

/// Why a file is not canonical JSONL, at a line counted from 1.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadError {
    pub line: usize,
    pub reason: ReadReason,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadReason {
    NoFinalNewline,
    /// Not a record: bad JSON, a missing or unknown field, a bad value.
    Invalid {
        column: usize,
        message: String,
    },
    /// A record, but not written the way [`write`] writes it; `column` is
    /// the first byte that differs, counted from 1.
    NotCanonical {
        column: usize,
    },
    Unsorted,
}

impl fmt::Display for ReadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let line = self.line;
        match &self.reason {
            ReadReason::NoFinalNewline => {
                write!(f, "line {line}: the file does not end with a newline")
            }
            ReadReason::Invalid { column, message } => {
                write!(f, "line {line}, column {column}: {message}")
            }
            ReadReason::NotCanonical { column } => write!(
                f,
                "line {line}, column {column}: the line differs here from how the record is written"
            ),
            ReadReason::Unsorted => {
                write!(f, "line {line}: the record sorts before the one above it")
            }
        }
    }
}

impl std::error::Error for ReadError {}

#[cfg(test)]
mod tests;
