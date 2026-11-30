//! The record format of Mental's model: semantic IDs, records, anchors,
//! diagnostics and canonical JSONL. It touches no file, clock or network:
//! callers pass strings in and get strings out.
#![deny(clippy::wildcard_enum_match_arm)]

mod anchor;
mod diagnostic;
mod id;
pub mod jsonl;
mod record;
mod report;

pub use anchor::{Anchor, Lines};
pub use diagnostic::{Code, Diagnostic, Location, Severity};
pub use id::{Id, IdError, IdReason, Kind, Slug, slugify};
pub use record::{
    BuildUnit, Call, Checker, Config, Definition, Effect, EffectKind, Entry, EntryKind, External,
    Field, Lock, Obligation, ObligationKind, Origin, Outcome, PackClass, PackUse, Package, Pin,
    Python, PythonFrom, Reason, Runs, Setting, Site, SiteKind, Source, Touched, Written,
};
pub use report::{Resolution, Tally};
