//! Turns a project's build files and Python source into the model's
//! records. It touches no file itself: callers pass file contents in.
#![deny(clippy::wildcard_enum_match_arm)]

mod anchor;
mod build;
mod checks;
mod mechanical;
mod pack;
mod python;

pub use build::{
    BuildModel, LeftOut, Member, ProjectFiles, Root, Workspace, build_model, workspace,
};
pub use checks::check;
pub use mechanical::{Mechanical, handler, mechanical};
pub use pack::{
    DeclarationError, Declared, Generated, Installed, generate_database, read_declaration,
};
pub use python::{
    Analysis, Declaration, DistRecord, Environment, Facts, Gated, Guards, PythonFile, Reached,
    ResolveError, RootCause, Sites, UsedPack, analyse, reached_packs,
};
