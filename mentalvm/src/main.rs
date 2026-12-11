//! `mentalvm`: parses the arguments, runs the command in the current
//! directory, and reports a failure of the tool itself with exit code 2.

use std::io;
use std::process::ExitCode;

use anyhow::Context;
use clap::Parser;
use mentalvm::Cli;

fn main() -> ExitCode {
    let ran = std::env::current_dir()
        .context("cannot read the current directory")
        .and_then(|dir| mentalvm::execute(&Cli::parse(), &dir, &mut io::stdout().lock()));
    match ran {
        Ok(status) => ExitCode::from(status.code()),
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}
