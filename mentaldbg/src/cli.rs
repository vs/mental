//! The command line of `mentaldbg`.

use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::Context;
use clap::{Parser, Subcommand, ValueEnum};
use schemars::{JsonSchema, schema_for};

use crate::{Project, Revision, Snapshot};

/// Shows a model that `mentalc` built.
#[derive(Debug, Parser)]
#[command(name = "mentaldbg", version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Clone, Debug, Subcommand)]
pub enum Command {
    /// Prints the JSON Schema of what the viewer is handed, which its
    /// TypeScript types are generated from.
    Schema {
        #[arg(value_enum)]
        of: Contract,
    },
    /// Serves the viewer and the project's model on 127.0.0.1, and prints
    /// the URL to open.
    Serve {
        /// The project directory, which holds `.mental/`.
        #[arg(default_value = ".")]
        dir: PathBuf,
        /// The port; 0 takes any free one.
        #[arg(long, default_value_t = 0)]
        port: u16,
        /// The built viewer; by default `viewer/dist` of this repository.
        #[arg(long)]
        ui: Option<PathBuf>,
    },
}

/// A type the viewer reads.
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum Contract {
    /// What the core makes of a model.
    Snapshot,
    /// What `serve` hands over: a project's files.
    Project,
    /// What `serve` answers when asked whether the files changed.
    Revision,
}

/// Runs `cli` and prints to `out`.
///
/// # Errors
///
/// When the output cannot be written, or `serve` cannot start.
pub fn run(cli: &Cli, out: &mut dyn Write) -> anyhow::Result<()> {
    match &cli.command {
        Command::Schema { of } => {
            let schema = match of {
                Contract::Snapshot => schema::<Snapshot>(),
                Contract::Project => schema::<Project>(),
                Contract::Revision => schema::<Revision>(),
            };
            out.write_all(schema.as_bytes())
                .context("cannot write the schema")
        }
        Command::Serve { dir, port, ui } => {
            let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../viewer/dist");
            crate::serve::serve(dir, *port, ui.as_deref().unwrap_or(&built), out)
        }
    }
}

fn schema<T: JsonSchema>() -> String {
    let schema = serde_json::to_string_pretty(&schema_for!(T))
        .expect("a schema is written as JSON: its keys are strings");
    schema + "\n"
}
