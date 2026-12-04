//! The core's entry point for the browser: the viewer's worker hands it a
//! project's files as JSON and gets the snapshot back as JSON.

use wasm_bindgen::prelude::wasm_bindgen;

use crate::{File, Source, snapshot};

/// The snapshot of the files in `files_json`, `[{"path": …, "text": …}]`,
/// as JSON; the error is the message that says what is wrong and the fix.
///
/// # Errors
///
/// When `files_json` is not such a list, or its files give no snapshot.
///
/// # Panics
///
/// Never: a snapshot holds only strings, numbers and lists, which JSON writes.
#[wasm_bindgen]
pub fn snapshot_json(files_json: &str) -> Result<String, String> {
    let sources: Vec<Source> = serde_json::from_str(files_json)
        .map_err(|error| format!("the files handed to the core do not read: {error}"))?;
    let files: Vec<File<'_>> = sources
        .iter()
        .map(|source| File {
            path: &source.path,
            text: &source.text,
        })
        .collect();
    let snapshot = snapshot(&files).map_err(|error| error.to_string())?;
    Ok(serde_json::to_string(&snapshot).expect("a snapshot is written as JSON"))
}
