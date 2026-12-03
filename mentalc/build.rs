//! Hashes the source `mentalc` is built from into `MENTALC_SOURCE`. A pack's
//! generator hash includes it, so a pack that a build of other source
//! generated has other coordinates and is never read back, though the
//! version stays the same between releases (specification 6.6).

#[path = "src/source.rs"]
mod source;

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
    for source in SOURCES {
        println!("cargo::rerun-if-changed=../{source}");
    }
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let hash = source::hash(&workspace, &SOURCES)
        .unwrap_or_else(|error| panic!("cannot hash the source of mentalc: {error}"));
    println!("cargo::rustc-env=MENTALC_SOURCE={hash}");
}
