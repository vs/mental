//! Steps a run of the model `mentalc build` wrote, for a person in the
//! terminal and an agent through MCP, on one journaled session per project.

#![warn(clippy::panic)]

mod cli;
mod command;
#[cfg(test)]
mod fixture;
mod index;
mod journal;
mod mcp;
mod session;

pub use cli::{Cli, Status, execute};
pub use journal::By;
