//! The command line of `mentaldbg`.

use std::io::Write;

use anyhow::Context;
use clap::{Parser, Subcommand, ValueEnum};
use schemars::{JsonSchema, schema_for};

use crate::{Project, Snapshot};

/// Shows a model that `mentalc` built.
#[derive(Debug, Parser)]
#[command(name = "mentaldbg", version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Clone, Copy, Debug, Subcommand)]
pub enum Command {
    /// Prints the JSON Schema of what the viewer is handed, which its
    /// TypeScript types are generated from.
    Schema {
        #[arg(value_enum)]
        of: Contract,
    },
}

/// A type the viewer reads.
#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum Contract {
    /// What the core makes of a model.
    Snapshot,
    /// What `serve` hands over: a project's files.
    Project,
}

/// Runs `cli` and prints to `out`.
///
/// # Errors
///
/// When the output cannot be written.
pub fn run(cli: &Cli, out: &mut dyn Write) -> anyhow::Result<()> {
    let Command::Schema { of } = cli.command;
    let schema = match of {
        Contract::Snapshot => schema::<Snapshot>(),
        Contract::Project => schema::<Project>(),
    };
    out.write_all(schema.as_bytes())
        .context("cannot write the schema")
}

fn schema<T: JsonSchema>() -> String {
    let schema = serde_json::to_string_pretty(&schema_for!(T))
        .expect("a schema is written as JSON: its keys are strings");
    schema + "\n"
}
