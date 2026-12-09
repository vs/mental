//! Stage 3, the mechanical model: records derived from facts and sites
//! alone, with no LLM, no type checker and no syntax tree, so the facts of
//! any language feed it (spec 8).

mod behaviors;
mod entities;
mod machines;
mod moves;

use std::collections::BTreeSet;

use mental_model::{
    Anchor, Behavior, Entity, Id, Machine, Move, Port, Predicate, Site, StateVar, Store,
};

pub(crate) use entities::handler;

use crate::python::Facts;

/// The records of stage 3, with the anchor of each that stands at one place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mechanical {
    pub entities: Vec<Entity>,
    pub stores: Vec<Store>,
    pub ports: Vec<Port>,
    pub state_vars: Vec<StateVar>,
    pub machines: Vec<Machine>,
    pub predicates: Vec<Predicate>,
    pub behaviors: Vec<Behavior>,
    pub moves: Vec<Move>,
    pub anchors: Vec<Anchor>,
}

/// Stage 3 of every build unit, from the facts and sites stage 2 found in
/// them all, since a service and a store are named apart from those of
/// other units.
///
/// # Panics
///
/// When a unit has a stored class that a move writes but
/// `facts.guards.database` is `None`: the build gives every unit with a
/// stored class the database's default isolation level. When two predicates
/// share an ID: each predicate ID names one record.
#[must_use]
pub fn mechanical(facts: &Facts, sites: &[Site]) -> Mechanical {
    let mut mechanical = entities::derive(facts, sites);
    let around = behaviors::derive(facts, sites, &mut mechanical);
    machines::derive(facts, sites, &mut mechanical);
    moves::derive(facts, sites, &around, &mut mechanical);
    behaviors::exception_predicates(facts, sites, &mut mechanical);
    let ids: BTreeSet<&Id> = mechanical
        .predicates
        .iter()
        .map(|found| &found.id)
        .collect();
    assert_eq!(
        ids.len(),
        mechanical.predicates.len(),
        "each predicate ID names one record"
    );
    mechanical
}

#[cfg(test)]
mod tests;
