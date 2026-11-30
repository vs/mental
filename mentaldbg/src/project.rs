//! What `serve` hands a viewer: a project's files, for the core to read.

use serde::{Deserialize, Serialize};

use crate::Source;

/// The files of one project that a viewer needs, as they are now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Project {
    /// Changes whenever one of the files does.
    pub revision: String,
    /// The project directory, absolute, for links that open a file in an editor.
    pub dir: String,
    /// The files of `.mental/` the core reads and the files the anchors
    /// name, each by its path relative to `dir`.
    pub files: Vec<Source>,
}

/// What `serve` answers at `/api/revision`: the revision alone, so a viewer
/// can tell a change without reading every file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Revision {
    /// The same revision `Project` carries.
    pub revision: String,
}
