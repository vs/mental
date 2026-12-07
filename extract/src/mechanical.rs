//! Stage 3, the mechanical model: records derived from facts and sites
//! alone, with no LLM, no type checker and no syntax tree, so the facts of
//! any language feed it (spec 8).

mod entities;

use mental_model::{Anchor, Entity, Port, Site, StateVar, Store};

use crate::python::Facts;

/// The records of stage 3, with the anchor of each that stands at one place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mechanical {
    pub entities: Vec<Entity>,
    pub stores: Vec<Store>,
    pub ports: Vec<Port>,
    pub state_vars: Vec<StateVar>,
    pub anchors: Vec<Anchor>,
}

/// Stage 3 of every build unit, from the facts and sites stage 2 found in
/// them all, since a service and a store are named apart from those of
/// other units.
#[must_use]
pub fn mechanical(facts: &Facts, sites: &[Site]) -> Mechanical {
    entities::derive(facts, sites)
}
