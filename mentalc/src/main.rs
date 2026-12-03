//! `mentalc`: parses the arguments, runs the command in the current
//! directory with the user's Mental folder (`$MENTAL_HOME`, else
//! `~/.mental`), and reports a failure of the tool itself with exit code 2.

use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use clap::Parser;
use mentalc::{Cli, Status};

fn main() -> ExitCode {
    match run(&Cli::parse()) {
        Ok(status) => ExitCode::from(status.code()),
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}

fn run(cli: &Cli) -> anyhow::Result<Status> {
    let dir = std::env::current_dir().context("cannot read the current directory")?;
    let set = |name| std::env::var_os(name).filter(|value| !value.is_empty());
    let home = set("MENTAL_HOME")
        .map(PathBuf::from)
        .or_else(|| set("HOME").map(|home| PathBuf::from(home).join(".mental")))
        .context(
            "neither MENTAL_HOME nor HOME is set, so there is no user store of packs; set \
             MENTAL_HOME to a folder mentalc may write to",
        )?;
    mentalc::run(cli, &dir, &home, &mut io::stdout().lock())
}
