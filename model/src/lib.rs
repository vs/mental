//! The record format of Mental's model: semantic IDs, records, anchors,
//! diagnostics and canonical JSONL. It touches no file, clock or network:
//! callers pass strings in and get strings out.
#![deny(clippy::wildcard_enum_match_arm)]

mod anchor;
mod diagnostic;
mod guard;
mod id;
pub mod jsonl;
mod record;
mod report;

pub use anchor::{Anchor, AnchorStatus, Lines};
pub use diagnostic::{Code, Diagnostic, FAULT, Location, Severity};
pub use guard::{Guard, GuardError};
pub use id::{Id, IdError, IdReason, Kind, Slug, slugify};
pub use record::{
    Access, Behavior, BuildUnit, Call, Case, Change, Charter, Checker, ClassOn, Comparison, Config,
    Definition, Delivery, Edge, EdgeWhen, Effect, EffectKind, Entity, EntityKind, Entry, EntryKind,
    Evidence, External, Field, Filter, Flow, Given, Handler, Insert, IsolationFrom, IsolationLevel,
    Level, LevelKind, Lock, Machine, Match, Means, Measure, Move, Name, Node, NodeKind, Obligation,
    ObligationKind, Operator, Origin, Outcome, Pack, PackClass, PackUse, Package, Pin, Port,
    PortKind, PortOn, Predicate, PredicateFrom, Python, PythonFrom, Reason, RouterSelector, Rows,
    Rule, RuleKind, Runs, Selector, SelectorError, Setting, SettingValue, Site, SiteKind, Slot,
    Source, StandsFor, StateVar, Step, StepClass, StepName, Store, Stored, StoredField, Summary,
    SummaryCase, Symbol, Term, Test, Touched, Transition, TransitionFrom, Unit, Verdict, VersionBy,
    When, Wire, Written, activation_order, can_become, move_changes, reachable,
};
pub use report::{Resolution, Tally};
