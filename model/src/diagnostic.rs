//! The one record every tool reports a problem with.

use serde::{Deserialize, Serialize};

use crate::{Id, Lines};

/// What a diagnostic reports. Written as its kebab-case name, which never
/// changes: agents, tests and CI filter on it. Declared in the byte order of
/// those names, so diagnostics sort by code name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Code {
    /// Every read of a configuration value has a default.
    ConfigOptional,
    /// A declaration names a symbol the installed version of its package
    /// does not define where the declaration says.
    DeclarationSymbolMissing,
    /// The pinned version of a package lies outside the versions its
    /// declaration was written for.
    DeclarationVersion,
    /// A build unit has code and no entry point, so nothing in it is
    /// reachable and the gate checks nothing.
    EntryMissing,
    /// The project has no `.venv`.
    EnvironmentMissing,
    /// The isolation level is set in more than one place, so no setting
    /// holds it and the database's default stands.
    IsolationRepeated,
    /// A setting an entry point reaches gives the isolation level a value
    /// that names no level.
    IsolationUnknown,
    /// A setting no entry point reaches, as in a development script, gives
    /// the isolation level a value that names no level.
    IsolationUnknownUnreached,
    /// The `uv.lock` locks one package more than once, such as at one
    /// version per platform; a pin has one version.
    LockAmbiguous,
    /// The `uv.lock` does not read as a lockfile, does not lock the project,
    /// or holds a package with no fixed version or with a source this build
    /// does not read.
    LockInvalid,
    /// The project has no `uv.lock`.
    LockMissing,
    /// The `uv.lock` has a schema version this build does not read.
    LockVersionUnknown,
    /// An import an entry point reaches names a module found neither under
    /// a root nor in the environment.
    ModuleMissing,
    /// An import no entry point reaches, as in a development script, names
    /// a module found neither under a root nor in the environment.
    ModuleMissingUnreached,
    /// An import that a handler of `ImportError` or `ModuleNotFoundError`
    /// guards names a module found neither under a root nor in the
    /// environment, so the handler runs instead.
    ModuleOptional,
    /// A pack in a store does not read, or is in a format this build does
    /// not read.
    PackInvalid,
    /// A site an entry point can reach goes into a package that has no
    /// declaration.
    PackMissing,
    /// The `pyproject.toml` does not read, has no `[project]` name, or its
    /// name has no ASCII letter to name the system with.
    ProjectInvalid,
    /// The directory has no `pyproject.toml`.
    ProjectMissing,
    /// Neither `.python-version` nor the environment states a Python version.
    PythonVersionUnknown,
    /// A site an entry point can reach has no target, and no fact closes it.
    SiteUnresolved,
    /// A file does not parse; the recovered tree is used.
    SyntaxError,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    /// Fails the command: it exits 1.
    Error,
    Warning,
}

impl Code {
    pub const ALL: [Code; 22] = [
        Code::ConfigOptional,
        Code::DeclarationSymbolMissing,
        Code::DeclarationVersion,
        Code::EntryMissing,
        Code::EnvironmentMissing,
        Code::IsolationRepeated,
        Code::IsolationUnknown,
        Code::IsolationUnknownUnreached,
        Code::LockAmbiguous,
        Code::LockInvalid,
        Code::LockMissing,
        Code::LockVersionUnknown,
        Code::ModuleMissing,
        Code::ModuleMissingUnreached,
        Code::ModuleOptional,
        Code::PackInvalid,
        Code::PackMissing,
        Code::ProjectInvalid,
        Code::ProjectMissing,
        Code::PythonVersionUnknown,
        Code::SiteUnresolved,
        Code::SyntaxError,
    ];

    #[must_use]
    pub fn severity(self) -> Severity {
        match self {
            Code::DeclarationSymbolMissing
            | Code::DeclarationVersion
            | Code::EntryMissing
            | Code::EnvironmentMissing
            | Code::IsolationUnknown
            | Code::LockAmbiguous
            | Code::LockInvalid
            | Code::LockMissing
            | Code::LockVersionUnknown
            | Code::ModuleMissing
            | Code::PackInvalid
            | Code::PackMissing
            | Code::ProjectInvalid
            | Code::ProjectMissing
            | Code::PythonVersionUnknown
            | Code::SiteUnresolved => Severity::Error,
            Code::ConfigOptional
            | Code::IsolationRepeated
            | Code::IsolationUnknownUnreached
            | Code::ModuleMissingUnreached
            | Code::ModuleOptional
            | Code::SyntaxError => Severity::Warning,
        }
    }
}

/// A place in a file that no record stands for, such as a syntax error.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Location {
    /// Relative to the project directory, with `/` between folders.
    pub path: String,
    pub lines: Lines,
}

/// One line of `diagnostics.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Diagnostic {
    /// The record it is about, when there is one; its anchor is in `anchors.jsonl`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<Id>,
    pub code: Code,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<Location>,
    /// What is wrong and how to fix it, starting lowercase, with no final period.
    pub message: String,
}

#[cfg(test)]
mod tests;
