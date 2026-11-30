//! Shows a model. The core turns the files of `.mental/` and the source
//! files its anchors name into a snapshot, everything a viewer knows about
//! one model. It touches no file, clock or network: callers pass texts in.
#![deny(clippy::wildcard_enum_match_arm)]

mod snapshot;

pub use snapshot::{
    Edge, Field, File, Node, NodeAnchor, NodeDiagnostic, NodeKind, Severity, Snapshot,
    SnapshotError, Source, Status, snapshot,
};
