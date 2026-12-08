//! The atomicity check (spec 8.2): a `non-atomic` move races when another
//! activation can change the variable it writes from a value it read.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{Code, Diagnostic, EntryKind, Move, TransitionFrom, Verdict};

use super::{Model, from, joined, to};

pub(super) fn check(model: &Model) -> Vec<Diagnostic> {
    model
        .mechanical
        .moves
        .iter()
        .filter(|r#move| r#move.verdict == Verdict::NonAtomic)
        .filter_map(|r#move| race(model, r#move))
        .collect()
}

/// The finding of a `non-atomic` move, when another activation can come
/// between its reads and its write.
fn race(model: &Model, r#move: &Move) -> Option<Diagnostic> {
    let behavior = model.behavior(r#move);
    let effects: BTreeSet<_> = behavior
        .nodes
        .iter()
        .filter(|node| r#move.nodes.contains(&node.id))
        .filter_map(Model::effect)
        .collect();
    let mut clauses = Vec::new();
    let mut variables = Vec::new();
    for machine in &model.mechanical.machines {
        let var = machine
            .id
            .parent()
            .expect("a machine is under its variable");
        if !r#move.writes.contains(&var) {
            continue;
        }
        let own = machine
            .transitions
            .iter()
            .filter(|transition| effects.contains(&transition.by));
        let read: BTreeSet<&TransitionFrom> = own.clone().map(|t| &t.from).collect();
        let written: BTreeSet<&str> = own.map(|t| to(t.to.as_ref())).collect();
        let mut rivals: BTreeMap<(bool, &str), BTreeSet<&str>> = BTreeMap::new();
        for transition in &machine.transitions {
            if !changes(&transition.from, &read) {
                continue;
            }
            for (maker, _) in model.makers(&transition.by) {
                let once = matches!(model.kind(maker), EntryKind::Command { .. });
                if once && maker.port == behavior.port {
                    continue;
                }
                rivals
                    .entry((maker.id != behavior.id, model.name(maker)))
                    .or_default()
                    .insert(to(transition.to.as_ref()));
            }
        }
        if rivals.is_empty() {
            continue;
        }
        let rivals: Vec<String> = rivals
            .into_iter()
            .map(|((other, name), values)| {
                let who = if other {
                    name.to_owned()
                } else {
                    format!("a second activation of {name}")
                };
                format!("{who} can write {}", joined(values, "or"))
            })
            .collect();
        let variable = model.variable(&var);
        clauses.push(format!(
            "reads {variable} as {} and writes {} with nothing in the store to stop another \
             activation, and in between {}",
            joined(read.into_iter().map(from), "or"),
            joined(written, "or"),
            rivals.join(", and "),
        ));
        variables.push(variable);
    }
    if clauses.is_empty() {
        return None;
    }
    Some(Diagnostic {
        id: Some(r#move.id.clone()),
        code: Code::MoveRace,
        at: None,
        message: format!(
            "prediction: the move closing at {} in {} {}; lock the rows it reads, or make its \
             write conditional on {}",
            model.at(model.closes(r#move)),
            model.name(behavior),
            clauses.join(", and it "),
            joined(variables.iter().map(String::as_str), "and"),
        ),
    })
}

/// Whether a transition from `from` can change a value a move read as
/// `read`: an insert only where the move found no row, a write from any
/// value where it read a row, and a write from a value where it read that
/// value or any value.
fn changes(from: &TransitionFrom, read: &BTreeSet<&TransitionFrom>) -> bool {
    match from {
        TransitionFrom::None => read.contains(&TransitionFrom::None),
        TransitionFrom::Any => read.iter().any(|r| !matches!(r, TransitionFrom::None)),
        TransitionFrom::Value(_) => read.contains(&TransitionFrom::Any) || read.contains(from),
    }
}

#[cfg(test)]
mod tests;
