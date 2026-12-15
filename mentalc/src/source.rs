//! The hash of the source `mentalc` is built from, which a pack's generator
//! includes. The build script compiles this file (`build.rs`), and so do
//! its tests; `mentalc` itself reads the result as `MENTALC_SOURCE`.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: the build script reads the workspace's Rust source to hash it"
)]

use std::fs;
use std::io;
use std::path::Path;

/// The hash of `sources`, files and folders relative to `workspace`, in
/// hex. A file counts by its path and the hash of its bytes; a folder by
/// each `.rs` file under it, in the order of their paths. Names that start
/// with `.` are left out, as an editor's lock and swap files and the
/// system's own are.
///
/// # Errors
///
/// When a source cannot be read, with the path that failed.
pub(crate) fn hash(workspace: &Path, sources: &[&str]) -> io::Result<String> {
    let mut hasher = blake3::Hasher::new();
    for source in sources {
        add(&mut hasher, workspace, source, true)?;
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn add(
    hasher: &mut blake3::Hasher,
    workspace: &Path,
    relative: &str,
    listed: bool,
) -> io::Result<()> {
    let failed = |error: io::Error| io::Error::new(error.kind(), format!("`{relative}`: {error}"));
    let path = workspace.join(relative);
    if path.is_dir() {
        let mut names = Vec::new();
        for entry in fs::read_dir(&path).map_err(failed)? {
            let name = entry.map_err(failed)?.file_name();
            let name = name.to_string_lossy().into_owned();
            if !name.starts_with('.') {
                names.push(name);
            }
        }
        names.sort();
        for name in names {
            add(hasher, workspace, &format!("{relative}/{name}"), false)?;
        }
    } else if listed
        || Path::new(relative)
            .extension()
            .is_some_and(|ext| ext == "rs")
    {
        let bytes = fs::read(&path).map_err(failed)?;
        hasher.update(relative.as_bytes());
        hasher.update(b"\0");
        hasher.update(blake3::hash(&bytes).as_bytes());
    }
    Ok(())
}

// The build script compiles this file through `#[path]`, from which
// rustfmt would look for the tests in `src/tests.rs`.
#[cfg(test)]
#[path = "source/tests.rs"]
mod tests;
