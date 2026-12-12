//! Stage 6: the ladder of levels, cut from the model at the outcome, goal,
//! activation and move levels. A move class is the stage 3 `move` record
//! itself, so only the classes above it are written here. Stage 4 adds
//! the charters and names an LLM wrote, each pointing to its answer by
//! `call`.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::Id;
use crate::record::fact::Written;
use crate::record::mechanical::{Behavior, Machine, Move, StandsFor, TransitionFrom};

/// One level of the ladder: one line of `level.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Level {
    pub id: Id,
    pub kind: LevelKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charter: Option<Charter>,
    /// The `move` IDs outside the cone of influence of every outcome's
    /// subject; only the move level has any.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub support: BTreeSet<Id>,
}

/// The levels, from the top: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LevelKind {
    Outcome,
    Goal,
    Activation,
    Move,
}

/// What a level is for, which stage 4 writes. The rest of a charter
/// follows from the level's kind.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Charter {
    pub readers: String,
    pub question: String,
    /// The hash of the accepted answer, which the call ledger names.
    pub call: String,
}

/// A kind of step at the outcome, goal or activation level: one line of
/// `step_class.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepClass {
    pub id: Id,
    pub on: ClassOn,
    /// The step map: the classes of the level below that make up this
    /// one, `move` IDs in closing order for an activation, and sorted
    /// `step_class` IDs otherwise; an activation that closes no move has
    /// none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<Id>,
    /// The upper-state transitions its lower steps may make.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub changes: BTreeSet<Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<StepName>,
}

/// The code names a step class is identified by.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum ClassOn {
    /// A subject's `var` ID and one of its rest states.
    Outcome { var: Id, state: Written },
    /// The actor's entity ID and the `port` ID of the provided port it
    /// drives.
    Goal { actor: Id, port: Id },
    /// The `port` ID of the provided port whose behavior runs.
    Activation { port: Id },
}

/// One upper-state transition, of one row of the state variable `var`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub var: Id,
    pub from: TransitionFrom,
    /// Left out when the write's value is unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Written>,
}

/// The changes of a move whose nodes are `nodes`, of `behavior`: the
/// transitions of `machines` whose `by` effect one of those nodes stands
/// for.
///
/// # Panics
///
/// If a machine's ID has no parent: a machine lies under its state
/// variable.
#[must_use]
pub fn move_changes(
    nodes: &BTreeSet<Id>,
    behavior: &Behavior,
    machines: &[Machine],
) -> BTreeSet<Change> {
    let effects: BTreeSet<&Id> = (behavior.nodes.iter())
        .filter(|node| nodes.contains(&node.id))
        .filter_map(|node| match &node.stands_for {
            StandsFor::Effect(effect) => Some(effect),
            StandsFor::Site(_) | StandsFor::Obligation(_) | StandsFor::Starts(_) => None,
        })
        .collect();
    (machines.iter())
        .flat_map(|machine| {
            let var = (machine.id.parent()).expect("a machine lies under its state variable");
            (machine.transitions.iter())
                .filter(|transition| effects.contains(&transition.by))
                .map(move |transition| Change {
                    var: var.clone(),
                    from: transition.from.clone(),
                    to: transition.to.clone(),
                })
        })
        .collect()
}

/// `closed`, the moves one path of `behavior` closes in the order it first
/// closes them, in the order of its activation class: the moves first
/// closed inside one loop (one strongly connected part of the behavior's
/// graph) in the order the behavior lists their closing nodes, whichever
/// turn closed them first, and the others in closing order. Paths that
/// close the same moves of a loop on different turns are one class. As
/// the path reaches each move from the one before it, a move lies in the
/// loop of the one before it when its closing node reaches back to that
/// one's.
///
/// # Panics
///
/// If a move closes at no node of `behavior`: a move closes at a node of
/// its behavior.
#[must_use]
pub fn activation_order<'a>(behavior: &Behavior, mut closed: Vec<&'a Move>) -> Vec<&'a Move> {
    let position = |step: &Move| {
        (behavior.nodes.iter())
            .position(|node| node.id == step.closes)
            .expect("a move closes at a node of its behavior")
    };
    let one_loop = |earlier: &&Move, later: &&Move| {
        reachable(behavior, Some(&later.closes)).contains(&earlier.closes)
    };
    for run in closed.chunk_by_mut(one_loop) {
        run.sort_by_key(|step| position(step));
    }
    closed
}

/// The nodes of `behavior` a path from `from` reaches, `from` among them;
/// from `None`, the nodes a path from the start reaches.
#[must_use]
pub fn reachable<'a>(behavior: &'a Behavior, from: Option<&'a Id>) -> BTreeSet<&'a Id> {
    let mut reached: BTreeSet<&Id> = from.into_iter().collect();
    let mut stack = vec![from];
    while let Some(at) = stack.pop() {
        for edge in &behavior.edges {
            if edge.from.as_ref() == at
                && let Some(next) = &edge.to
                && reached.insert(next)
            {
                stack.push(Some(next));
            }
        }
    }
    reached
}

/// Whether an open activation of `behavior` that has closed the moves
/// `closed` and stands at `at` (`None`: before its first node) can still
/// become one of the activation class whose moves are `class`: the class
/// holds every move it closed, and each of the class's other moves closes
/// at a node `at` reaches, in whatever turn of a loop.
#[must_use]
pub fn can_become(behavior: &Behavior, at: Option<&Id>, closed: &[&Move], class: &[&Move]) -> bool {
    let ahead = reachable(behavior, at);
    closed.iter().all(|step| class.contains(step))
        && (class.iter())
            .filter(|step| !closed.contains(step))
            .all(|step| ahead.contains(&step.closes))
}

/// The name stage 4 gives a step class, verb first, with what the step
/// is for.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepName {
    pub text: String,
    pub so_that: String,
    /// The hash of the accepted answer, which the call ledger names.
    pub call: String,
}

#[cfg(test)]
mod tests;
