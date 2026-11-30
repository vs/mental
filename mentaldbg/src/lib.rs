//! Shows a model. The core turns the files of `.mental/` and the source
//! files its anchors name into a snapshot, everything a viewer knows about
//! one model. It touches no file, clock or network: callers pass texts in.
//! The `cli` feature adds the command line.
#![deny(clippy::wildcard_enum_match_arm)]

#[cfg(feature = "cli")]
mod cli;
mod project;
#[cfg(feature = "cli")]
mod serve;
mod snapshot;
#[cfg(feature = "wasm")]
mod wasm;

#[cfg(feature = "cli")]
pub use cli::{Cli, Command, Contract, run};
pub use project::{Project, Revision};
pub use snapshot::{
    Edge, Field, File, Node, NodeAnchor, NodeDiagnostic, NodeKind, Severity, Snapshot,
    SnapshotError, Source, Status, snapshot,
};
#[cfg(feature = "wasm")]
pub use wasm::snapshot_json;
