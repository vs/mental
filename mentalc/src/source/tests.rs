#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::fs;

use tempfile::TempDir;

use super::*;

/// A workspace with `Cargo.lock` and the crate folder `src/` holding
/// `files`, written in their order.
fn workspace(files: &[(&str, &str)]) -> TempDir {
    let dir = TempDir::new().unwrap();
    fs::write(dir.path().join("Cargo.lock"), "lock").unwrap();
    for (path, text) in files {
        let file = dir.path().join("src").join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    dir
}

const SOURCES: [&str; 2] = ["Cargo.lock", "src"];

fn hashed(dir: &TempDir) -> String {
    hash(dir.path(), &SOURCES).unwrap()
}

#[test]
fn the_hash_changes_with_any_byte_of_a_nested_source() {
    let base = hashed(&workspace(&[("lib.rs", "a"), ("pack/generate.rs", "b")]));
    assert_eq!(base.len(), 64);
    for changed in [
        workspace(&[("lib.rs", "a"), ("pack/generate.rs", "c")]),
        workspace(&[("lib.rs", "a"), ("pack/generated.rs", "b")]),
        workspace(&[("lib.rs", "a")]),
    ] {
        assert_ne!(hashed(&changed), base);
    }
    let lock = workspace(&[("lib.rs", "a"), ("pack/generate.rs", "b")]);
    fs::write(lock.path().join("Cargo.lock"), "other").unwrap();
    assert_ne!(hashed(&lock), base);
}

#[test]
fn the_hash_is_the_same_whatever_order_the_files_were_made_in() {
    assert_eq!(
        hashed(&workspace(&[("b.rs", "1"), ("a/x.rs", "2"), ("a.rs", "3")])),
        hashed(&workspace(&[("a.rs", "3"), ("a/x.rs", "2"), ("b.rs", "1")]))
    );
}

/// An editor's lock and swap files, the system's own and other files beside
/// the sources change nothing: an Emacs lock is a link that leads nowhere.
#[cfg(unix)]
#[test]
fn hidden_and_other_files_beside_the_sources_are_left_out() {
    let dir = workspace(&[("lib.rs", "a")]);
    let base = hashed(&dir);
    std::os::unix::fs::symlink("nowhere", dir.path().join("src/.#lib.rs")).unwrap();
    fs::write(dir.path().join("src/.DS_Store"), "x").unwrap();
    fs::write(dir.path().join("src/.lib.rs.swp"), "x").unwrap();
    fs::create_dir(dir.path().join("src/.hidden")).unwrap();
    fs::write(dir.path().join("src/.hidden/x.rs"), "x").unwrap();
    fs::write(dir.path().join("src/notes.txt"), "x").unwrap();
    assert_eq!(hashed(&dir), base);
}

#[test]
fn a_source_that_cannot_be_read_names_its_path() {
    let dir = workspace(&[("lib.rs", "a")]);
    fs::remove_file(dir.path().join("Cargo.lock")).unwrap();
    let error = hash(dir.path(), &SOURCES).unwrap_err().to_string();
    assert!(error.starts_with("`Cargo.lock`: "), "{error}");
    let error = hash(dir.path(), &["src/missing"]).unwrap_err().to_string();
    assert!(error.starts_with("`src/missing`: "), "{error}");
}
