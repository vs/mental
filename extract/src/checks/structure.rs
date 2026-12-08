//! The structural and anchor checks (spec 8.2): every reference of stage 3
//! names a record, and every anchor of stages 2 and 3 quotes its file.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    AnchorStatus, Code, Diagnostic, Evidence, Id, IsolationFrom, Location, PortKind, PortOn,
    PredicateFrom, StandsFor,
};

use crate::mechanical::Mechanical;
use crate::python::{Facts, PythonFile, Sites};

/// What the user does about a broken model, which only a fault of the
/// compiler makes.
const FAULT: &str = "this is a fault of mentalc, not of the project: report it with the \
                     project's files";

pub(super) fn check(
    mechanical: &Mechanical,
    facts: &Facts,
    sites: &Sites,
    files: &[PythonFile],
) -> Vec<Diagnostic> {
    let mut found = references(mechanical, facts, sites);
    found.extend(anchors(mechanical, facts, sites, files));
    found
}

fn ids<'r, T: 'r>(records: &'r [T], id: impl Fn(&'r T) -> &'r Id) -> BTreeSet<&'r Id> {
    records.iter().map(id).collect()
}

/// The ID of each record a reference of stage 3 can name, by kind.
struct Known<'r> {
    stored: BTreeSet<&'r Id>,
    entries: BTreeSet<&'r Id>,
    configs: BTreeSet<&'r Id>,
    effects: BTreeSet<&'r Id>,
    fields: BTreeSet<&'r Id>,
    obligations: BTreeSet<&'r Id>,
    settings: BTreeSet<&'r Id>,
    calls: BTreeSet<&'r Id>,
    stores: BTreeSet<&'r Id>,
    state_vars: BTreeSet<&'r Id>,
    predicates: BTreeSet<&'r Id>,
    provided: BTreeSet<&'r Id>,
    /// Each behavior's nodes, by the behavior's ID.
    nodes: BTreeMap<&'r Id, BTreeSet<&'r Id>>,
}

impl<'r> Known<'r> {
    fn new(mechanical: &'r Mechanical, facts: &'r Facts, sites: &'r Sites) -> Self {
        Known {
            stored: ids(&facts.stored, |r| &r.id),
            entries: ids(&facts.entries, |r| &r.id),
            configs: ids(&facts.configs, |r| &r.id),
            effects: ids(&facts.effects, |r| &r.id),
            fields: ids(&facts.fields, |r| &r.id),
            obligations: ids(&facts.obligations, |r| &r.id),
            settings: ids(&facts.settings, |r| &r.id),
            calls: ids(&sites.sites, |r| &r.id),
            stores: ids(&mechanical.stores, |r| &r.id),
            state_vars: ids(&mechanical.state_vars, |r| &r.id),
            predicates: ids(&mechanical.predicates, |r| &r.id),
            provided: mechanical
                .ports
                .iter()
                .filter(|port| matches!(port.kind, PortKind::Provided { .. }))
                .map(|port| &port.id)
                .collect(),
            nodes: mechanical
                .behaviors
                .iter()
                .map(|behavior| (&behavior.id, ids(&behavior.nodes, |node| &node.id)))
                .collect(),
        }
    }
}

/// A `reference-missing` error when `holder` names `named` as its `what`
/// and `known` does not hold it.
fn missing(holder: &Id, what: &str, named: &Id, known: &BTreeSet<&Id>) -> Option<Diagnostic> {
    (!known.contains(named)).then(|| Diagnostic {
        id: Some(holder.clone()),
        code: Code::ReferenceMissing,
        at: None,
        message: format!(
            "`{holder}` names `{named}` as its {what}, and the model holds no such record; \
             {FAULT}"
        ),
    })
}

/// A `reference-missing` error for each reference of stage 3 that names
/// no record of stage 2 or 3.
fn references(mechanical: &Mechanical, facts: &Facts, sites: &Sites) -> Vec<Diagnostic> {
    let known = Known::new(mechanical, facts, sites);
    let mut found = between_records(mechanical, &known);
    found.extend(in_behaviors(mechanical, &known));
    found
}

/// The references of stores, ports, state variables, machines and
/// predicates.
fn between_records(mechanical: &Mechanical, known: &Known) -> Vec<Diagnostic> {
    let mut found = Vec::new();
    let mut need = |holder: &Id, what: &str, named: &Id, known: &BTreeSet<&Id>| {
        found.extend(missing(holder, what, named, known));
    };
    for store in &mechanical.stores {
        need(&store.id, "stored class", &store.stored, &known.stored);
    }
    for port in &mechanical.ports {
        let id = &port.id;
        match &port.kind {
            PortKind::Provided { entry } => need(id, "entry point", entry, &known.entries),
            PortKind::Required { on, effects: made } => {
                match on {
                    PortOn::Store(store) => need(id, "store", store, &known.stores),
                    PortOn::Config(config) => need(id, "config", config, &known.configs),
                    PortOn::Entry(entry) => need(id, "entry point", entry, &known.entries),
                    PortOn::Named(_) => {}
                }
                for effect in made {
                    need(id, "effect", effect, &known.effects);
                }
            }
        }
    }
    for var in &mechanical.state_vars {
        need(&var.id, "field", &var.field, &known.fields);
    }
    for machine in &mechanical.machines {
        let var = machine
            .id
            .parent()
            .expect("a machine ID is under its variable");
        need(&machine.id, "variable", &var, &known.state_vars);
        for transition in &machine.transitions {
            need(
                &machine.id,
                "transition's write",
                &transition.by,
                &known.effects,
            );
        }
    }
    for predicate in &mechanical.predicates {
        let id = &predicate.id;
        match &predicate.from {
            PredicateFrom::Obligation(ob) => need(id, "obligation", ob, &known.obligations),
            PredicateFrom::Filter { effect, .. } => need(id, "effect", effect, &known.effects),
        }
    }
    found
}

/// The references of behaviors, their nodes and edges, and of moves, whose
/// nodes are their behavior's.
fn in_behaviors(mechanical: &Mechanical, known: &Known) -> Vec<Diagnostic> {
    let mut found = Vec::new();
    let mut need = |holder: &Id, what: &str, named: &Id, known: &BTreeSet<&Id>| {
        found.extend(missing(holder, what, named, known));
    };
    for behavior in &mechanical.behaviors {
        let id = &behavior.id;
        need(id, "port", &behavior.port, &known.provided);
        for node in &behavior.nodes {
            match &node.stands_for {
                StandsFor::Effect(effect) => need(id, "node's effect", effect, &known.effects),
                StandsFor::Site(site) => need(id, "node's call", site, &known.calls),
                StandsFor::Obligation(ob) => need(id, "node's obligation", ob, &known.obligations),
                StandsFor::Starts(entry) => need(id, "node's entry point", entry, &known.entries),
            }
            for predicate in &node.decides {
                need(id, "node's predicate", predicate, &known.predicates);
            }
        }
        let ends = behavior
            .edges
            .iter()
            .flat_map(|edge| [&edge.from, &edge.to]);
        for end in ends.flatten() {
            need(id, "edge's end", end, &known.nodes[id]);
        }
    }
    for r#move in &mechanical.moves {
        let id = &r#move.id;
        let behavior = id.parent().expect("a move ID is under its behavior");
        let Some(nodes) = known.nodes.get(&behavior) else {
            need(id, "behavior", &behavior, &BTreeSet::new());
            continue;
        };
        need(id, "closing node", &r#move.closes, nodes);
        for node in &r#move.nodes {
            need(id, "node", node, nodes);
        }
        for evidence in &r#move.evidence {
            match evidence {
                Evidence::Lock { node } | Evidence::Conditional { node } => {
                    need(id, "evidence's node", node, nodes);
                }
                Evidence::Isolation {
                    from: IsolationFrom::Setting(setting),
                    ..
                } => need(id, "isolation's setting", setting, &known.settings),
                Evidence::Isolation {
                    from: IsolationFrom::Default(_),
                    ..
                }
                | Evidence::Version { .. }
                | Evidence::Unique { .. } => {}
            }
        }
        for var in &r#move.writes {
            need(id, "variable", var, &known.state_vars);
        }
    }
    found
}

/// An `anchor-broken` error for each anchor of stages 2 and 3 whose quote
/// is not where it says in the file the build read.
fn anchors(
    mechanical: &Mechanical,
    facts: &Facts,
    sites: &Sites,
    files: &[PythonFile],
) -> Vec<Diagnostic> {
    let texts: BTreeMap<&str, &str> = files.iter().map(|file| (file.path, file.text)).collect();
    let all = sites
        .anchors
        .iter()
        .chain(&facts.anchors)
        .chain(&mechanical.anchors);
    all.filter_map(|anchor| {
        let text = texts.get(anchor.path.as_str()).copied();
        let [first, last] = <[u32; 2]>::from(anchor.lines);
        let (path, id) = (&anchor.path, &anchor.id);
        let problem = match (text, anchor.status(text)) {
            (_, AnchorStatus::Exact) => return None,
            (None, _) => format!("names {path}, which the build did not read"),
            (Some(_), AnchorStatus::Broken) => {
                format!("quotes text that is not in {path} as the build read it")
            }
            (Some(_), AnchorStatus::Moved(lines)) => {
                let [from, to] = <[u32; 2]>::from(lines);
                format!(
                    "puts its quote at lines {first}-{last} of {path}, and it stands at lines \
                     {from}-{to}"
                )
            }
        };
        Some(Diagnostic {
            id: Some(id.clone()),
            code: Code::AnchorBroken,
            at: Some(Location {
                path: path.clone(),
                lines: anchor.lines,
            }),
            message: format!("the anchor of `{id}` {problem}; {FAULT}"),
        })
    })
    .collect()
}

#[cfg(test)]
mod tests;
