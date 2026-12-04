//! `mentaldbg`: parses the arguments, runs the command, and reports a
//! failure of the tool itself with exit code 2.

use std::io;
use std::process::ExitCode;

use clap::Parser;
use mentaldbg::Cli;

fn main() -> ExitCode {
    match mentaldbg::run(&Cli::parse(), &mut io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::from(2)
        }
    }
}
