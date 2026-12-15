//! `mentaldbg`: parses the arguments, runs the action, serves them over
//! MCP, a task tool's `mentalc` for at most 15 min, or with none runs the
//! terminal, in the current directory; exits 1 when a move lands on the
//! step that ends the run in a violation or a `continue` no breakpoint
//! stopped, and reports a failure of the tool itself with exit code 2.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: stdin, stdout and the current directory"
)]
#![expect(clippy::print_stderr, reason = "G12: main prints the error chain")]

use std::io;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::Context;
use clap::Parser;
use mentaldbg::{By, Cli};

/// How long a task tool's `mentalc` may run before it is killed.
const TASK_LIMIT: Duration = Duration::from_mins(15);

fn main() -> ExitCode {
    let ran = std::env::current_dir()
        .context("cannot read the current directory")
        .and_then(|dir| {
            mentaldbg::execute(
                &Cli::parse(),
                &dir,
                By::Person,
                TASK_LIMIT,
                &mut io::stdin().lock(),
                &mut io::stdout(),
            )
        });
    match ran {
        Ok(status) => ExitCode::from(status.code()),
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}
