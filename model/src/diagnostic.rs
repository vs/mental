//! The one record every tool reports a problem with.

use serde::{Deserialize, Serialize};

use crate::{Id, Lines};

/// What a diagnostic reports. Written as its kebab-case name, which never
/// changes: agents, tests and CI filter on it. Declared in the byte order of
/// those names, so diagnostics sort by code name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Code {
    /// An anchor of a stage 2 or 3 record names a file the build did not
    /// read, or quotes text that is nowhere in that file.
    AnchorBroken,
    /// The LLM gave no charter of a level that passes its checks, after
    /// the last repair.
    CharterUnchecked,
    /// Every read of a configuration value has a default.
    ConfigOptional,
    /// A declaration names a symbol the installed version of its package
    /// does not define where the declaration says.
    DeclarationSymbolMissing,
    /// The pinned version of a package lies outside the versions its
    /// declaration was written for.
    DeclarationVersion,
    /// Two records of the model have one ID, so a reference to it names
    /// neither for sure.
    DuplicateId,
    /// A build unit has code and no entry point, so nothing in it is
    /// reachable and the gate checks nothing.
    EntryMissing,
    /// The project has no `.venv`.
    EnvironmentMissing,
    /// The LLM gave no grouping of a build unit's modules into components
    /// that passes its checks, after the last repair.
    GroupUnchecked,
    /// The isolation level is set in more than one place, so no setting
    /// holds it and the database's default stands.
    IsolationRepeated,
    /// A setting an entry point reaches gives the isolation level a value
    /// that names no level.
    IsolationUnknown,
    /// A setting no entry point reaches, as in a development script, gives
    /// the isolation level a value that names no level.
    IsolationUnknownUnreached,
    /// The option that says whether a task's message is acknowledged once
    /// its handler ends is set in more than one place, so no setting holds
    /// it and no task of its library has a delivery.
    LateAckRepeated,
    /// That option is set to anything but a literal `True` or `False`, so
    /// no task of its library has a delivery.
    LateAckUnknown,
    /// Two step classes make one ID from their code names, as the moves
    /// `a`, `b` and `a-b` do, or two build units' components take one ID,
    /// as `a`'s `app.models` beside `b`'s and `c`'s `a.app.models` do, so
    /// their records would merge.
    LevelsClassIdTaken,
    /// No store has a state variable with a lifecycle machine, so the
    /// ladder has no goal or outcome level.
    LevelsNoSubject,
    /// A port's behavior has more activation classes than the cap.
    LevelsTooManyClasses,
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
    /// Prediction: another activation can change what a non-atomic move
    /// read between its read and its write.
    MoveRace,
    /// The LLM gave no name of a record that passes its check, after the
    /// last repair.
    NameUnchecked,
    /// Prediction: an outcome the store gives a move from its state, such
    /// as a unique conflict, leaves the behavior.
    OutcomeUnhandled,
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
    /// A stage 3 record names a record the model does not hold.
    ReferenceMissing,
    /// A site an entry point can reach has no target, and no fact closes it.
    SiteUnresolved,
    /// Prediction: a state has an exit that is not sure to come after some
    /// way in, so a row can stay in it.
    StateStranded,
    /// The LLM gave no name of a step class that passes its checks, after
    /// the last repair.
    StepUnchecked,
    /// The LLM gave no summary of a behavior that passes its checks, after
    /// the last repair.
    SummaryUnchecked,
    /// A file does not parse; the recovered tree is used.
    SyntaxError,
    /// The LLM gave no terms to add to a vocabulary's kept terms that pass
    /// their checks, after the last repair; the kept terms stand.
    TermAdditionUnchecked,
    /// The LLM gave no vocabulary that passes its checks, after the last
    /// repair.
    TermUnchecked,
}

/// The end of the message of a diagnostic that only a fault of `mentalc`
/// makes, saying what the user does about it.
pub const FAULT: &str = "this is a fault of mentalc, not of the project: report it with the \
                         project's files";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    /// Fails the command: it exits 1.
    Error,
    Warning,
}

impl Code {
    pub const ALL: [Code; 40] = [
        Code::AnchorBroken,
        Code::CharterUnchecked,
        Code::ConfigOptional,
        Code::DeclarationSymbolMissing,
        Code::DeclarationVersion,
        Code::DuplicateId,
        Code::EntryMissing,
        Code::EnvironmentMissing,
        Code::GroupUnchecked,
        Code::IsolationRepeated,
        Code::IsolationUnknown,
        Code::IsolationUnknownUnreached,
        Code::LateAckRepeated,
        Code::LateAckUnknown,
        Code::LevelsClassIdTaken,
        Code::LevelsNoSubject,
        Code::LevelsTooManyClasses,
        Code::LockAmbiguous,
        Code::LockInvalid,
        Code::LockMissing,
        Code::LockVersionUnknown,
        Code::ModuleMissing,
        Code::ModuleMissingUnreached,
        Code::ModuleOptional,
        Code::MoveRace,
        Code::NameUnchecked,
        Code::OutcomeUnhandled,
        Code::PackInvalid,
        Code::PackMissing,
        Code::ProjectInvalid,
        Code::ProjectMissing,
        Code::PythonVersionUnknown,
        Code::ReferenceMissing,
        Code::SiteUnresolved,
        Code::StateStranded,
        Code::StepUnchecked,
        Code::SummaryUnchecked,
        Code::SyntaxError,
        Code::TermAdditionUnchecked,
        Code::TermUnchecked,
    ];

    #[must_use]
    pub fn severity(self) -> Severity {
        match self {
            Code::AnchorBroken
            | Code::CharterUnchecked
            | Code::DeclarationSymbolMissing
            | Code::DeclarationVersion
            | Code::DuplicateId
            | Code::EntryMissing
            | Code::EnvironmentMissing
            | Code::GroupUnchecked
            | Code::IsolationUnknown
            | Code::LateAckRepeated
            | Code::LateAckUnknown
            | Code::LevelsClassIdTaken
            | Code::LevelsTooManyClasses
            | Code::LockAmbiguous
            | Code::LockInvalid
            | Code::LockMissing
            | Code::LockVersionUnknown
            | Code::ModuleMissing
            | Code::NameUnchecked
            | Code::PackInvalid
            | Code::PackMissing
            | Code::ProjectInvalid
            | Code::ProjectMissing
            | Code::PythonVersionUnknown
            | Code::ReferenceMissing
            | Code::SiteUnresolved
            | Code::StepUnchecked
            | Code::SummaryUnchecked
            | Code::TermUnchecked => Severity::Error,
            Code::ConfigOptional
            | Code::IsolationRepeated
            | Code::IsolationUnknownUnreached
            | Code::LevelsNoSubject
            | Code::ModuleMissingUnreached
            | Code::ModuleOptional
            | Code::MoveRace
            | Code::OutcomeUnhandled
            | Code::StateStranded
            | Code::SyntaxError
            | Code::TermAdditionUnchecked => Severity::Warning,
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
