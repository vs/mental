//! The records of the model, one struct per kind, each kind in its own JSONL
//! file. Every record declares its `id` first, so its derived order sorts
//! by ID, as [`crate::jsonl`] requires.

mod build;
mod fact;
mod level;
mod llm;
mod mechanical;
mod pack;
mod site;

pub use build::{BuildUnit, Lock, Origin, Pin, Python, PythonFrom};
pub use fact::{
    Call, Case, Comparison, Config, Effect, EffectKind, Entry, EntryKind, Field, Filter, Flow,
    Given, Handler, Insert, Obligation, ObligationKind, Operator, PackClass, PackUse, Rows, Runs,
    Setting, Step, Stored, StoredField, Test, Touched, Written,
};
pub use level::{
    Change, Charter, ClassOn, Level, LevelKind, StepClass, StepName, activation_order, can_become,
    move_changes, reachable,
};
pub use llm::Term;
pub use mechanical::{
    Behavior, Delivery, Edge, EdgeWhen, Entity, EntityKind, Evidence, IsolationFrom,
    IsolationLevel, Machine, Match, Move, Name, Node, NodeKind, Port, PortKind, PortOn, Predicate,
    PredicateFrom, StandsFor, StateVar, Store, Summary, SummaryCase, Transition, TransitionFrom,
    Verdict, Wire,
};
pub use pack::{
    Access, Means, Measure, Pack, RouterSelector, Rule, RuleKind, Selector, SelectorError,
    SettingValue, Slot, Symbol, Unit, VersionBy, When,
};
pub use site::{Checker, Definition, External, Outcome, Package, Reason, Site, SiteKind};

use serde::{Deserialize, Serialize};

use crate::Id;

/// What made a record.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Source {
    /// The extractor, from the project's files.
    Extractor,
    /// A rule of a pack the build used.
    Pack {
        /// The `pack` ID of the model's record of that pack.
        id: Id,
        /// The rule names a member of a pack type, which no installed code
        /// defines, so nothing checked that it exists.
        #[serde(default, skip_serializing_if = "fact::is_false")]
        unchecked: bool,
    },
}
