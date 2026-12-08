//! The machine check (spec 8.2): no state is stranded, left by an exit
//! that some way into it is not sure to be followed by.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Behavior, Code, Diagnostic, Edge, EdgeWhen, EntryKind, Id, Machine, Node, StandsFor,
    Transition, TransitionFrom, Written,
};

use super::{Model, joined, to, value};

pub(super) fn check(model: &Model) -> Vec<Diagnostic> {
    let mut found = Vec::new();
    for machine in &model.mechanical.machines {
        let states: BTreeSet<&Written> = machine
            .transitions
            .iter()
            .flat_map(|transition| match &transition.from {
                TransitionFrom::Value(from) => vec![Some(from), transition.to.as_ref()],
                TransitionFrom::None | TransitionFrom::Any => vec![transition.to.as_ref()],
            })
            .flatten()
            .collect();
        for state in states {
            found.extend(stranded(model, machine, state));
        }
    }
    found
}

/// The finding of `state`, when it has an exit and some way into it has
/// no sure exit.
fn stranded(model: &Model, machine: &Machine, state: &Written) -> Option<Diagnostic> {
    let stays = |transition: &Transition| transition.to.as_ref() == Some(state);
    let from_state = |transition: &Transition| match &transition.from {
        TransitionFrom::Value(from) => from == state,
        TransitionFrom::Any => true,
        TransitionFrom::None => false,
    };
    let exits: Vec<&Transition> = machine
        .transitions
        .iter()
        .filter(|t| from_state(t) && !stays(t))
        .collect();
    if exits.is_empty() {
        return None;
    }
    let ways_in: BTreeMap<&Id, bool> = machine
        .transitions
        .iter()
        .filter(|t| stays(t) && !matches!(&t.from, TransitionFrom::Value(from) if from == state))
        .filter(|way_in| !exits.iter().any(|exit| sure(model, way_in, exit)))
        .fold(BTreeMap::new(), |mut ways, way_in| {
            *ways.entry(&way_in.by).or_default() |= way_in.from == TransitionFrom::None;
            ways
        });
    if ways_in.is_empty() {
        return None;
    }
    let by = |effect: &Id, insert: bool| {
        let anchor = model.anchor(effect);
        let what = if insert { "insert" } else { "write" };
        (
            (&anchor.path, anchor.lines),
            format!("the {what} at {}", model.made(effect)),
        )
    };
    let exits: BTreeSet<_> = exits
        .iter()
        .map(|exit| {
            let (place, made) = by(&exit.by, false);
            (
                (to(exit.to.as_ref()), place),
                format!("to {} by {made}", to(exit.to.as_ref())),
            )
        })
        .collect();
    let ways_in: BTreeSet<_> = ways_in
        .into_iter()
        .map(|(effect, insert)| by(effect, insert))
        .collect();
    let var = machine
        .id
        .parent()
        .expect("a machine is under its variable");
    Some(Diagnostic {
        id: Some(machine.id.clone()),
        code: Code::StateStranded,
        at: None,
        message: format!(
            "prediction: {} can stay {} for good: its exits ({}) are not sure to come after {}; \
             send the message of each exit on every path after these writes, or let a schedule \
             move such rows on",
            model.variable(&var),
            value(state),
            exits
                .iter()
                .map(|(_, exit)| exit.as_str())
                .collect::<Vec<_>>()
                .join(", "),
            joined(ways_in.iter().map(|(_, way_in)| way_in.as_str()), "or"),
        ),
    })
}

/// Whether `exit` is sure to come after `way_in`: its port is triggered
/// by a request, a command or a schedule; a schedule starts its port's
/// entry point; or every behavior that makes the way in goes on, on every
/// path, to make the exit or to send its port's message.
fn sure(model: &Model, way_in: &Transition, exit: &Transition) -> bool {
    let makers = model.makers(&exit.by);
    let messaged = |behavior: &Behavior| matches!(model.kind(behavior), EntryKind::Task { .. });
    if makers.iter().any(|(behavior, _)| !messaged(behavior)) {
        return true;
    }
    let entries: BTreeSet<&Id> = makers
        .iter()
        .map(|(behavior, _)| &model.entry(behavior).id)
        .collect();
    let scheduled = model.mechanical.behaviors.iter().flat_map(|b| &b.nodes);
    if scheduled
        .into_iter()
        .any(|node| matches!(&node.stands_for, StandsFor::Starts(entry) if entries.contains(entry)))
    {
        return true;
    }
    let ways = model.makers(&way_in.by);
    !ways.is_empty()
        && ways
            .iter()
            .all(|(behavior, node)| !leaves(model, behavior, node, &exit.by, &entries))
}

/// Whether a path of `behavior` after the write of `node` leaves it
/// without passing a node of `exit` or the normal edge of a send that
/// starts one of `entries`. Paths start at the normal edges of the
/// closing node of each move that holds the write, or of the write itself
/// when no move holds it.
fn leaves(
    model: &Model,
    behavior: &Behavior,
    node: &Node,
    exit: &Id,
    entries: &BTreeSet<&Id>,
) -> bool {
    let moves = model.mechanical.moves.iter().filter(|r#move| {
        r#move.id.parent().as_ref() == Some(&behavior.id) && r#move.nodes.contains(&node.id)
    });
    let mut starts: Vec<&Id> = moves.map(|r#move| &r#move.closes).collect();
    if starts.is_empty() {
        starts.push(&node.id);
    }
    let mut edges: BTreeMap<&Id, Vec<&Edge>> = BTreeMap::new();
    for edge in &behavior.edges {
        if let Some(from) = &edge.from {
            edges.entry(from).or_default().push(edge);
        }
    }
    let out = |from: &Id| edges.get(from).into_iter().flatten().copied();
    let mut next: Vec<&Edge> = starts
        .into_iter()
        .flat_map(|start| out(start).filter(|edge| normal(edge)))
        .collect();
    let nodes: BTreeMap<&Id, &Node> = behavior.nodes.iter().map(|node| (&node.id, node)).collect();
    let mut seen = BTreeSet::new();
    while let Some(edge) = next.pop() {
        let Some(to) = &edge.to else {
            return true;
        };
        if !seen.insert(to) {
            continue;
        }
        let effect = Model::effect(nodes[to]);
        if effect == Some(exit) {
            continue;
        }
        let sends = effect.and_then(|effect| model.sends.get(effect));
        let sent = sends.is_some_and(|entry| entries.contains(entry));
        next.extend(out(to).filter(|edge| !(sent && normal(edge))));
    }
    false
}

/// Whether an edge is taken when no exception is raised.
fn normal(edge: &Edge) -> bool {
    !matches!(edge.when, Some(EdgeWhen::Raise | EdgeWhen::Raises(_)))
}

#[cfg(test)]
mod tests;
