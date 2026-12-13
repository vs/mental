//! `mentaldbg`: parses the arguments, runs the action in the current
//! directory, and reports a failure of the tool itself with exit code 2.

use std::io;
use std::process::ExitCode;

use anyhow::Context;
use clap::Parser;
use mentaldbg::{By, Cli};

fn main() -> ExitCode {
    let ran = std::env::current_dir()
        .context("cannot read the current directory")
        .and_then(|dir| {
            mentaldbg::execute(&Cli::parse(), &dir, By::Person, &mut io::stdout().lock())
        });
    match ran {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}
