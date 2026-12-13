//! Steps a run of the model `mentalc build` wrote, for a person in the
//! terminal and an agent through MCP, on one journaled session per project.

#![warn(clippy::panic)]

mod cli;
mod command;
mod journal;

pub use cli::{Cli, execute};
