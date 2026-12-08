//! The static checks of spec 8.2, on the records of stages 2 and 3: the
//! structural and anchor checks find a broken model, and the atomicity,
//! composition and machine checks predict what `mentalvm` may witness.

mod atomicity;
mod composition;
mod machine;
mod structure;

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Anchor, Behavior, Diagnostic, Entry, EntryKind, External, Field, Id, Move, Node, PortKind,
    PortOn, StandsFor, StateVar, TransitionFrom, Written,
};

use crate::mechanical::{Mechanical, handler};
use crate::python::{Facts, PythonFile, Sites};

/// The findings of every check of spec 8.2, sorted. A model that fails
/// the structural or anchor check gets only those errors, as the
/// predictions read a model whose references all hold.
#[must_use]
pub fn check(
    mechanical: &Mechanical,
    facts: &Facts,
    sites: &Sites,
    files: &[PythonFile],
) -> Vec<Diagnostic> {
    let mut found = structure::check(mechanical, facts, sites, files);
    if found.is_empty() {
        let model = Model::new(mechanical, facts, sites);
        found.extend(atomicity::check(&model));
        found.extend(composition::check(&model));
        found.extend(machine::check(&model));
    }
    found.sort();
    found.dedup();
    found
}

/// The records the predictions read, by what names them. Built only from
/// a model the structural check passed, so a lookup by a reference finds
/// its record.
struct Model<'m> {
    mechanical: &'m Mechanical,
    entries: BTreeMap<&'m Id, &'m Entry>,
    /// The entry point of each provided port.
    provided: BTreeMap<&'m Id, &'m Id>,
    behaviors: BTreeMap<&'m Id, &'m Behavior>,
    state_vars: BTreeMap<&'m Id, &'m StateVar>,
    fields: BTreeMap<&'m Id, &'m Field>,
    anchors: BTreeMap<&'m Id, &'m Anchor>,
    /// The behaviors whose nodes stand for each effect, with the node.
    makers: BTreeMap<&'m Id, Vec<(&'m Behavior, &'m Node)>>,
    /// The entry point each sending effect starts, from the required ports.
    sends: BTreeMap<&'m Id, &'m Id>,
}

impl<'m> Model<'m> {
    fn new(mechanical: &'m Mechanical, facts: &'m Facts, sites: &'m Sites) -> Model<'m> {
        let mut provided = BTreeMap::new();
        let mut sends = BTreeMap::new();
        for port in &mechanical.ports {
            match &port.kind {
                PortKind::Provided { entry } => {
                    provided.insert(&port.id, entry);
                }
                PortKind::Required {
                    on: PortOn::Entry(entry),
                    effects,
                } => sends.extend(effects.iter().map(|effect| (effect, entry))),
                PortKind::Required { .. } => {}
            }
        }
        let mut makers: BTreeMap<&Id, Vec<(&Behavior, &Node)>> = BTreeMap::new();
        for behavior in &mechanical.behaviors {
            for node in &behavior.nodes {
                if let StandsFor::Effect(effect) = &node.stands_for {
                    makers.entry(effect).or_default().push((behavior, node));
                }
            }
        }
        let anchors = sites.anchors.iter().chain(&facts.anchors);
        Model {
            mechanical,
            entries: facts
                .entries
                .iter()
                .map(|entry| (&entry.id, entry))
                .collect(),
            provided,
            behaviors: mechanical.behaviors.iter().map(|b| (&b.id, b)).collect(),
            state_vars: mechanical.state_vars.iter().map(|v| (&v.id, v)).collect(),
            fields: facts
                .fields
                .iter()
                .map(|field| (&field.id, field))
                .collect(),
            anchors: anchors
                .chain(&mechanical.anchors)
                .map(|anchor| (&anchor.id, anchor))
                .collect(),
            makers,
            sends,
        }
    }

    /// The entry point a behavior's port provides.
    fn entry(&self, behavior: &Behavior) -> &'m Entry {
        let entry = self.provided[&behavior.port];
        self.entries[entry]
    }

    fn kind(&self, behavior: &Behavior) -> &'m EntryKind {
        &self.entry(behavior).kind
    }

    /// The name of the function a behavior runs: `generate_report`.
    fn name(&self, behavior: &Behavior) -> &'m str {
        let runs = handler(self.kind(behavior))
            .expect("a behavior whose nodes stand for effects runs a handler");
        last(&runs.name)
    }

    fn behavior(&self, r#move: &Move) -> &'m Behavior {
        let behavior = r#move.id.parent().expect("a move is under its behavior");
        self.behaviors[&behavior]
    }

    /// The effect a move sends to the store.
    fn closes(&self, r#move: &Move) -> &'m Id {
        let behavior = self.behavior(r#move);
        let node = behavior.nodes.iter().find(|node| node.id == r#move.closes);
        node.and_then(Model::effect)
            .expect("a move closes at a node of its behavior that stands for an effect")
    }

    /// What effect a node stands for, if any.
    fn effect(node: &Node) -> Option<&Id> {
        match &node.stands_for {
            StandsFor::Effect(effect) => Some(effect),
            StandsFor::Site(_) | StandsFor::Obligation(_) | StandsFor::Starts(_) => None,
        }
    }

    fn makers(&self, effect: &Id) -> &[(&'m Behavior, &'m Node)] {
        self.makers.get(effect).map_or(&[], Vec::as_slice)
    }

    /// A state variable as the code names it: `Report.status`.
    fn variable(&self, var: &Id) -> String {
        let field = self.fields[&self.state_vars[var].field];
        format!("{}.{}", last(&field.owner.name), field.name)
    }

    fn anchor(&self, id: &Id) -> &'m Anchor {
        self.anchors.get(id).expect("every effect has its anchor")
    }

    /// Where a record stands: `src/app/tasks.py:32`.
    fn at(&self, id: &Id) -> String {
        let anchor = self.anchor(id);
        format!("{}:{}", anchor.path, <[u32; 2]>::from(anchor.lines)[0])
    }

    /// Where an effect stands, with the functions whose behaviors make it.
    fn made(&self, effect: &Id) -> String {
        let names: BTreeSet<&str> = self
            .makers(effect)
            .iter()
            .map(|(behavior, _)| self.name(behavior))
            .collect();
        let at = self.at(effect);
        if names.is_empty() {
            at
        } else {
            format!(
                "{at} in {}",
                names.into_iter().collect::<Vec<_>>().join(", ")
            )
        }
    }
}

/// The last part of a dotted name.
fn last(name: &str) -> &str {
    name.rsplit('.')
        .next()
        .expect("a split yields at least one part")
}

/// A value as the code writes it, its enum's name left out: `PENDING`.
fn value(written: &Written) -> &str {
    match written {
        Written::Member(member) => last(&member.name),
        Written::Literal(literal) => literal,
    }
}

/// What a transition writes.
fn to(written: Option<&Written>) -> &str {
    written.map_or("an unknown value", value)
}

/// Where a transition starts.
fn from(from: &TransitionFrom) -> &str {
    match from {
        TransitionFrom::None => "no row",
        TransitionFrom::Any => "any value",
        TransitionFrom::Value(written) => value(written),
    }
}

/// A definition outside the repository by its dotted path.
fn external(external: &External) -> String {
    if external.name.is_empty() {
        external.module.clone()
    } else {
        format!("{}.{}", external.module, external.name)
    }
}

/// The items as a list in prose: `a, b or c`.
fn joined<'a>(items: impl IntoIterator<Item = &'a str>, word: &str) -> String {
    let items: Vec<&str> = items.into_iter().collect();
    let (last, rest) = items
        .split_last()
        .expect("a list in prose has an item: each caller lists what it found");
    if rest.is_empty() {
        (*last).to_owned()
    } else {
        format!("{} {word} {last}", rest.join(", "))
    }
}

#[cfg(test)]
mod tests;
