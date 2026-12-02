//! Hashes the source `mentalc` is built from into `MENTALC_SOURCE`. A pack's
//! generator hash includes it, so a pack that a build of other source
//! generated has other coordinates and is never read back, though the
//! version stays the same between releases (specification 6.6).

use std::fs;
use std::path::Path;

/// Each file and folder of the workspace whose content shapes a pack: the
/// crates that read, check and write it, and every dependency's version.
const SOURCES: [&str; 8] = [
    "Cargo.toml",
    "Cargo.lock",
    "model/Cargo.toml",
    "model/src",
    "extract/Cargo.toml",
    "extract/src",
    "mentalc/Cargo.toml",
    "mentalc/src",
];

fn main() {
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut hasher = blake3::Hasher::new();
    for source in SOURCES {
        println!("cargo::rerun-if-changed=../{source}");
        add(&mut hasher, &workspace, source);
    }
    println!(
        "cargo::rustc-env=MENTALC_SOURCE={}",
        hasher.finalize().to_hex()
    );
}

/// Adds the file at `relative`, by its path and the hash of its bytes, or
/// each file under the folder at `relative`, in the order of their names.
fn add(hasher: &mut blake3::Hasher, workspace: &Path, relative: &str) {
    let path = workspace.join(relative);
    if path.is_dir() {
        let mut names: Vec<String> = fs::read_dir(&path)
            .unwrap_or_else(|error| panic!("cannot read `{relative}`: {error}"))
            .map(|entry| {
                let entry =
                    entry.unwrap_or_else(|error| panic!("cannot read `{relative}`: {error}"));
                entry.file_name().into_string().unwrap_or_else(|name| {
                    panic!(
                        "`{relative}` holds `{}`, whose name is not UTF-8",
                        name.display()
                    )
                })
            })
            .collect();
        names.sort();
        for name in names {
            add(hasher, workspace, &format!("{relative}/{name}"));
        }
    } else {
        let bytes =
            fs::read(&path).unwrap_or_else(|error| panic!("cannot read `{relative}`: {error}"));
        hasher.update(relative.as_bytes());
        hasher.update(b"\0");
        hasher.update(blake3::hash(&bytes).as_bytes());
    }
}
