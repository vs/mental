//! `mentalvm`: runs the model `mentalc build` wrote. Only the command names
//! and `--help` exist so far; each command exits 2 saying it is not built.

use clap::error::ErrorKind;
use clap::{CommandFactory, Parser, Subcommand};

/// Runs the model `mentalc build` wrote.
#[derive(Parser)]
#[command(name = "mentalvm", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Follow a stored run, or else the first enabled choice each time
    Run,
    /// Search every ordering within the bounds for a violation
    Search,
    /// Give each choice of a stored run its verdict on the current model
    Replay,
}

fn main() {
    let name = match Cli::parse().command {
        Command::Run => "run",
        Command::Search => "search",
        Command::Replay => "replay",
    };
    Cli::command()
        .error(
            ErrorKind::InvalidSubcommand,
            format!("`mentalvm {name}` is not built yet"),
        )
        .exit()
}
