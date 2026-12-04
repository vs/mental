//! The native core's time on the generated model that `mise run
//! viewer:bench` writes: `cargo run --release --example bench -- <dir>`.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{env, fs};

use mentaldbg::File;

/// Every file under `dir`, by its path from `dir`, sorted.
fn read(dir: &Path, under: &Path, into: &mut Vec<(String, String)>) -> Result<(), Box<dyn Error>> {
    for entry in fs::read_dir(under)? {
        let path = entry?.path();
        if path.is_dir() {
            read(dir, &path, into)?;
        } else {
            let relative = path
                .strip_prefix(dir)?
                .to_str()
                .ok_or("a path is not UTF-8")?;
            into.push((relative.to_owned(), fs::read_to_string(&path)?));
        }
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    let dir = PathBuf::from(
        env::args()
            .nth(1)
            .ok_or("name the generated project: bench <dir>; `mise run viewer:bench` writes it")?,
    );
    let mut texts = Vec::new();
    read(&dir, &dir, &mut texts)?;
    texts.sort();
    let files: Vec<File<'_>> = texts
        .iter()
        .map(|(path, text)| File { path, text })
        .collect();
    let mut times: Vec<Duration> = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        let snapshot = mentaldbg::snapshot(&files)?;
        times.push(start.elapsed());
        assert!(!snapshot.edges.is_empty(), "the generated model has edges");
    }
    times.sort();
    let median = times[times.len() / 2].as_secs_f64() * 1000.0;
    let verdict = if median <= 500.0 { "met" } else { "MISSED" };
    println!("bench: snapshot natively, median of 5: {median:.1} ms (target 500 ms, {verdict})");
    Ok(())
}
