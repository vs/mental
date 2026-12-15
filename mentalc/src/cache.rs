//! The answer cache (specification 9.4), the file-system edge of stage 4's
//! answers. An answer is kept once, in canonical form, at
//! `.mental/answers/<hash>.json`; an accepted item's entry,
//! `.mental/cache/<key>.json`, holds `{"answer":"<hash>"}`. Each file is
//! written beside its place and renamed in, so a reader never sees half of
//! one.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: writes the answer cache under `.mental/`"
)]

use std::fmt;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// `answer` as it is hashed and stored, with keys sorted and no whitespace,
/// as `serde_json` writes a value without its `preserve_order` feature, and
/// the hex blake3 hash of that text, which an LLM-written record keeps as
/// its `call`.
#[must_use]
pub fn canonical(answer: &Value) -> (String, String) {
    let text = answer.to_string();
    let hash = blake3::hash(text.as_bytes()).to_hex().to_string();
    (text, hash)
}

pub struct Cache {
    answers: PathBuf,
    entries: PathBuf,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    answer: String,
}

#[derive(Debug)]
pub enum CacheError {
    /// An entry that does not read, or names an answer that is missing,
    /// cannot be read or does not hash to its name; never taken for a miss
    /// (specification 9.4).
    Unusable {
        entry: PathBuf,
        reason: String,
    },
    /// An answer the call ledger names that is missing, cannot be read or
    /// does not hash to its name.
    Lost {
        answer: PathBuf,
        reason: String,
    },
    Unwritable {
        path: PathBuf,
        error: io::Error,
    },
}

impl fmt::Display for CacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CacheError::Unusable { entry, reason } => write!(
                f,
                "the cache entry `{}` {reason}; delete it and build again",
                entry.display()
            ),
            CacheError::Lost { answer, reason } => write!(
                f,
                "the answer `{}`, which the call ledger names, {reason}; put it back, or remove \
                 the ledger's lines that name it, and run again",
                answer.display()
            ),
            CacheError::Unwritable { path, error } => write!(
                f,
                "cannot write `{}` ({error}); free some space, or check that `{}` is a folder \
                 mentalc may write to",
                path.display(),
                path.parent().unwrap_or(path).display()
            ),
        }
    }
}

impl std::error::Error for CacheError {}

impl Cache {
    /// The cache in `mental`, the project's `.mental/` folder, which a put
    /// makes when it is not there.
    #[must_use]
    pub fn open(mental: &Path) -> Cache {
        Cache {
            answers: mental.join("answers"),
            entries: mental.join("cache"),
        }
    }

    /// The answer cached under `key`, or `None` when there is no entry.
    ///
    /// # Errors
    ///
    /// When the entry is there but cannot be used.
    pub fn get(&self, key: &str) -> Result<Option<Value>, CacheError> {
        let entry = self.entries.join(format!("{key}.json"));
        let unusable = |reason: String| CacheError::Unusable {
            entry: entry.clone(),
            reason,
        };
        let text = match fs::read_to_string(&entry) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(unusable(format!("cannot be read ({error})"))),
        };
        let Entry { answer: hash } = serde_json::from_str(&text)
            .map_err(|error| unusable(format!("does not read ({error})")))?;
        self.read(&hash).map(Some).map_err(|(path, reason)| {
            unusable(format!(
                "names the answer `{}`, which {reason}",
                path.display()
            ))
        })
    }

    /// The answer kept under `hash`, which the call ledger names.
    ///
    /// # Errors
    ///
    /// When the answer is missing, cannot be read or does not hash to its
    /// name.
    pub fn answer(&self, hash: &str) -> Result<Value, CacheError> {
        (self.read(hash)).map_err(|(answer, reason)| CacheError::Lost { answer, reason })
    }

    /// The answer kept under `hash`, else its path and why it cannot be had.
    fn read(&self, hash: &str) -> Result<Value, (PathBuf, String)> {
        let path = self.answers.join(format!("{hash}.json"));
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Err((path, "is missing".to_owned()));
            }
            Err(error) => return Err((path, format!("cannot be read ({error})"))),
        };
        match serde_json::from_str(&text) {
            Ok(answer) if canonical(&answer).1 == hash => Ok(answer),
            Ok(_) | Err(_) => Err((path, "does not hash to its name".to_owned())),
        }
    }

    /// Keeps `answer` under `key`, and returns its hash.
    ///
    /// # Errors
    ///
    /// When the answer or the entry cannot be written; the entry is then
    /// as it was.
    ///
    /// # Panics
    ///
    /// When an entry, one string field, does not serialize.
    pub fn put(&self, key: &str, answer: &Value) -> Result<String, CacheError> {
        let hash = self.keep(answer)?;
        let entry = Entry {
            answer: hash.clone(),
        };
        let text = serde_json::to_string(&entry).expect("an entry is one string field");
        write(&self.entries.join(format!("{key}.json")), &text)?;
        Ok(hash)
    }

    /// Keeps `answer` by its hash, with no entry, as a failed answer is
    /// kept for the call ledger to name; returns the hash.
    ///
    /// # Errors
    ///
    /// When the answer cannot be written.
    pub fn keep(&self, answer: &Value) -> Result<String, CacheError> {
        let (text, hash) = canonical(answer);
        write(&self.answers.join(format!("{hash}.json")), &text)?;
        Ok(hash)
    }
}

/// Writes `text` to `path` whole: to a file beside it, on the disk before
/// it is renamed in, so a name never stands for a part of its text. A file
/// left beside it by a failure is removed.
fn write(path: &Path, text: &str) -> Result<(), CacheError> {
    let unwritable = |error| CacheError::Unwritable {
        path: path.to_owned(),
        error,
    };
    let (folder, name) = (path.parent(), path.file_name());
    let (folder, name) = folder
        .zip(name)
        .expect("a cache file is a named file in a folder");
    let partial = folder.join(format!(
        ".{}.{}.partial",
        name.to_string_lossy(),
        std::process::id()
    ));
    fs::create_dir_all(folder).map_err(unwritable)?;
    File::create(&partial)
        .and_then(|mut file| {
            file.write_all(text.as_bytes())?;
            file.sync_data()
        })
        .and_then(|()| fs::rename(&partial, path))
        .map_err(|error| {
            let _ = fs::remove_file(&partial);
            unwritable(error)
        })
}

#[cfg(test)]
mod tests;
