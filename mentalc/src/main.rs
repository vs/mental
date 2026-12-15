//! `mentalc`: parses the arguments, runs the command in the current
//! directory with the user's Mental folder (`$MENTAL_HOME`, else
//! `~/.mental`), `PATH` and `ANTHROPIC_API_KEY`, and reports a failure of
//! the tool itself with exit code 2.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: the CLI reads stdio, the current directory and the environment"
)]
#![expect(clippy::print_stderr, reason = "G12: main prints the error chain")]

use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::Context;
use clap::Parser;
use mentalc::{Cli, Env, Status};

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
    let api_key = set("ANTHROPIC_API_KEY")
        .map(OsString::into_string)
        .transpose()
        .ok()
        .context("ANTHROPIC_API_KEY is not UTF-8; set it to the key as Anthropic gave it")?;
    let env = Env {
        home,
        path: std::env::var_os("PATH"),
        api_key,
    };
    mentalc::run(
        cli,
        &dir,
        &env,
        &mut io::stdin().lock(),
        &mut io::stdout().lock(),
    )
}
