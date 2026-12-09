//! Moves and verdicts (spec 8.1): the groups of a behavior's nodes that
//! each make one change to a store, and whether another activation can
//! come between a move's reads and its write.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Behavior, Comparison, Definition, Edge, EdgeWhen, Effect, EffectKind, Evidence, External,
    Field, Id, IsolationFrom, IsolationLevel, Kind, Move, Obligation, ObligationKind, Operator,
    Outcome, Rows, Setting, Site, StandsFor, StateVar, Stored, Touched, Verdict,
};

use super::Mechanical;
use super::behaviors::{Around, Index, caught};
use super::entities::{slug_of, unit_of};
use crate::python::{Facts, Guards};

/// Adds to `mechanical` the moves of each of its behaviors, each with its
/// anchor, and to each behavior an edge from a move's closing node for
/// each exception the move's evidence raises, to the first handler
/// `around` the node that takes it, else out.
pub(super) fn derive(facts: &Facts, sites: &[Site], around: &Around, mechanical: &mut Mechanical) {
    let index = Index::new(facts, sites);
    let lookup = Lookup::new(facts, sites);
    let state_vars = &mechanical.state_vars;
    for behavior in &mut mechanical.behaviors {
        let graph = Graph::new(behavior, &lookup);
        let mut edges = Vec::new();
        for (closes, nodes) in graph.moves(&lookup) {
            let found = lookup.made(&behavior.id, &graph, closes, nodes, state_vars);
            for raised in found.evidence.iter().filter_map(raised) {
                edges.push(Edge {
                    from: Some(closes.clone()),
                    to: caught(&index, &around[closes], raised),
                    when: Some(EdgeWhen::Raises(raised.clone())),
                });
            }
            let effect = &graph.effects[closes].id;
            mechanical.anchors.push(index.anchor(&found.id, effect));
            mechanical.moves.push(found);
        }
        behavior.edges.extend(edges);
    }
    mechanical.moves.sort();
}

/// What a piece of evidence makes a second writer get, if anything.
fn raised(evidence: &Evidence) -> Option<&External> {
    match evidence {
        Evidence::Isolation { raises, .. } => raises.as_ref(),
        Evidence::Version { raises, .. } | Evidence::Unique { raises, .. } => Some(raises),
        Evidence::Lock { .. } | Evidence::Conditional { .. } => None,
    }
}

/// Whether a level makes a second writer of a row it read fail.
fn fails(level: IsolationLevel) -> bool {
    matches!(
        level,
        IsolationLevel::RepeatableRead | IsolationLevel::Serializable
    )
}

/// The facts moves are made from, by what names them.
struct Lookup<'f> {
    effects: BTreeMap<&'f Id, &'f Effect>,
    obligations: BTreeMap<&'f Id, &'f Obligation>,
    /// The class each callee site constructs.
    classes: BTreeMap<&'f Id, &'f Definition>,
    /// The stored classes of each unit, by their class.
    stored: BTreeMap<(Id, &'f Definition), &'f Stored>,
    fields: BTreeMap<&'f Id, &'f Field>,
    settings: &'f [Setting],
    guards: &'f Guards,
}

impl<'f> Lookup<'f> {
    fn new(facts: &'f Facts, sites: &'f [Site]) -> Lookup<'f> {
        Lookup {
            effects: facts.effects.iter().map(|e| (&e.id, e)).collect(),
            obligations: facts.obligations.iter().map(|ob| (&ob.id, ob)).collect(),
            classes: sites
                .iter()
                .filter_map(|site| match &site.outcome {
                    Outcome::Resolved(class) => Some((&site.id, class)),
                    Outcome::External(_) | Outcome::Unresolved { .. } => None,
                })
                .collect(),
            stored: facts
                .stored
                .iter()
                .map(|stored| ((unit_of(&stored.id), &stored.class), stored))
                .collect(),
            fields: facts
                .fields
                .iter()
                .map(|field| (&field.id, field))
                .collect(),
            settings: &facts.settings,
            guards: &facts.guards,
        }
    }

    /// The stored class `effect` writes to, when it is a write to a store:
    /// a write of one of its fields, or an insert of one of its rows.
    fn store_written(&self, effect: &Effect) -> Option<&'f Stored> {
        let class = match (&effect.on, &effect.insert) {
            (_, Some(insert)) => self.classes.get(&insert.site).copied()?,
            (Some(Touched::Store { class, .. }), None) if effect.kind == EffectKind::Write => class,
            (Some(_) | None, None) => return None,
        };
        self.stored.get(&(unit_of(&effect.id), class)).copied()
    }

    /// The move of `behavior` that closes at `closes` and holds `nodes`.
    fn made(
        &self,
        behavior: &Id,
        graph: &Graph<'_, 'f>,
        closes: &Id,
        nodes: BTreeSet<Id>,
        state_vars: &[StateVar],
    ) -> Move {
        let effects: Vec<(&Id, &Effect)> = nodes
            .iter()
            .filter_map(|node| Some((node, *graph.effects.get(node)?)))
            .collect();
        let written: BTreeMap<&Definition, &Stored> = effects
            .iter()
            .filter_map(|(_, effect)| self.store_written(effect))
            .map(|stored| (&stored.class, stored))
            .collect();
        let reads: Vec<(&Id, &Effect)> = effects
            .iter()
            .filter(|(_, effect)| {
                effect.kind == EffectKind::Read
                    && matches!(&effect.on, Some(Touched::Store { class, .. }) if written.contains_key(class))
            })
            .copied()
            .collect();
        let tested = nodes
            .iter()
            .filter_map(|node| graph.obligations.get(node))
            .filter(|ob| ob.kind == ObligationKind::Condition)
            .filter_map(|ob| ob.compares.as_ref());
        let unit = unit_of(&graph.effects[closes].id);
        let evidence = self.evidence(&unit, &effects, &reads, tested.clone());
        let one_row =
            !reads.is_empty() && reads.iter().all(|(_, read)| read.rows == Some(Rows::One));
        let guards = |piece: &Evidence| match piece {
            Evidence::Isolation { level, .. } => one_row && fails(*level),
            Evidence::Lock { .. }
            | Evidence::Conditional { .. }
            | Evidence::Version { .. }
            | Evidence::Unique { .. } => true,
        };
        let verdict = if reads.is_empty()
            && !tested
                .into_iter()
                .any(|c| written.contains_key(&c.store.class))
        {
            Verdict::Atomic
        } else if evidence.iter().any(guards) {
            Verdict::Guarded
        } else {
            Verdict::NonAtomic
        };
        Move {
            id: behavior.child(Kind::Move, &slug_of(closes)),
            closes: closes.clone(),
            writes: self.writes(&effects, state_vars),
            nodes,
            verdict,
            evidence,
            name: None,
        }
    }

    /// The evidence of a move of `unit` made of `effects`, with the `reads`
    /// of the stores it writes and the comparisons its conditions have
    /// `tested`. A write is conditional when it compares a field the move
    /// compared with a known value: a lookup by a variable key is no test.
    fn evidence<'c>(
        &self,
        unit: &Id,
        effects: &[(&Id, &Effect)],
        reads: &[(&Id, &'c Effect)],
        tested: impl Iterator<Item = &'c Comparison>,
    ) -> BTreeSet<Evidence> {
        let filtered = reads
            .iter()
            .flat_map(|(_, read)| &read.filters)
            .filter_map(|filter| filter.compares.as_ref());
        let read_fields: BTreeSet<(&Definition, &str)> = tested
            .chain(filtered.clone())
            .filter(|compares| !compares.values.is_empty())
            .map(|compares| (&compares.store.class, compares.store.field.as_str()))
            .collect();
        let mut evidence = BTreeSet::from([self.isolation(unit)]);
        for (node, effect) in effects {
            let compares_read = effect
                .filters
                .iter()
                .filter_map(|f| f.compares.as_ref())
                .any(|compares| {
                    read_fields.contains(&(&compares.store.class, compares.store.field.as_str()))
                });
            if effect.kind == EffectKind::Write && compares_read {
                evidence.insert(Evidence::Conditional {
                    node: (*node).clone(),
                });
            }
            let Some(stored) = effect.insert.as_ref().and(self.store_written(effect)) else {
                continue;
            };
            let fields: BTreeSet<String> = filtered
                .clone()
                .filter(|compares| {
                    compares.store.class == stored.class
                        && compares.op == Some(Operator::Eq)
                        && stored.unique.contains(&compares.store.field)
                })
                .map(|compares| compares.store.field.clone())
                .collect();
            if let (false, Some(raises)) =
                (fields.is_empty(), self.guards.unique_raises.get(&stored.id))
            {
                evidence.insert(Evidence::Unique {
                    fields,
                    raises: raises.clone(),
                });
            }
        }
        for (node, read) in reads {
            if read.lock {
                evidence.insert(Evidence::Lock {
                    node: (*node).clone(),
                });
            }
        }
        let updated: BTreeMap<&Id, &Stored> = effects
            .iter()
            .filter(|(_, effect)| effect.insert.is_none())
            .filter_map(|(_, effect)| self.store_written(effect))
            .map(|stored| (&stored.id, stored))
            .collect();
        for stored in updated.values() {
            let raises = self.guards.version_raises.get(&stored.id);
            if let (Some(field), Some(raises)) = (&stored.version, raises) {
                evidence.insert(Evidence::Version {
                    field: field.clone(),
                    raises: raises.clone(),
                });
            }
        }
        evidence
    }

    /// The state variables `effects` give a value: a write of the field,
    /// or an insert of a row of its class with a value for it.
    fn writes(&self, effects: &[(&Id, &Effect)], state_vars: &[StateVar]) -> BTreeSet<Id> {
        let gives = |field: &Field, effect: &Effect| {
            field.writes.contains(&effect.id)
                || effect.insert.as_ref().is_some_and(|insert| {
                    unit_of(&effect.id) == unit_of(&field.id)
                        && self.classes.get(&insert.site) == Some(&&field.owner)
                        && insert.values.iter().any(|given| given.field == field.name)
                })
        };
        state_vars
            .iter()
            .filter(|var| {
                let field = self.fields[&var.field];
                effects.iter().any(|(_, effect)| gives(field, effect))
            })
            .map(|var| var.id.clone())
            .collect()
    }

    /// The isolation level of `unit`'s transactions: its setting's, when
    /// its value names a level, else the database's default.
    fn isolation(&self, unit: &Id) -> Evidence {
        let set = self.settings.iter().find_map(|setting| {
            let raises = self.guards.isolation.get(&setting.id)?;
            let level = IsolationLevel::of_setting(&setting.value)?;
            (unit_of(&setting.id) == *unit).then_some((setting, level, raises))
        });
        if let Some((setting, level, raises)) = set {
            return Evidence::Isolation {
                level,
                from: IsolationFrom::Setting(setting.id.clone()),
                raises: raises.clone().filter(|_| fails(level)),
            };
        }
        let (rule, level) = self.guards.database.clone().expect(
            "a move writes a stored class, and the build gives the database's default to a unit with one",
        );
        Evidence::Isolation {
            level,
            from: IsolationFrom::Default(rule),
            raises: None,
        }
    }
}

/// A behavior's nodes as moves see them: the facts they stand for, the
/// edges into each, and the nodes that close a move, in the flow's order.
struct Graph<'b, 'f> {
    effects: BTreeMap<&'b Id, &'f Effect>,
    obligations: BTreeMap<&'b Id, &'f Obligation>,
    /// Where each node is entered from: a node, or the start.
    entered: BTreeMap<&'b Id, Vec<Option<&'b Id>>>,
    closing: Vec<&'b Id>,
}

/// The nodes on the paths to a closing node, back to the closing nodes
/// they start after, or the start.
struct Region<'b> {
    nodes: BTreeSet<&'b Id>,
    after: BTreeSet<&'b Id>,
    from_start: bool,
}

impl<'b, 'f> Graph<'b, 'f> {
    fn new(behavior: &'b Behavior, lookup: &Lookup<'f>) -> Graph<'b, 'f> {
        let mut graph = Graph {
            effects: BTreeMap::new(),
            obligations: BTreeMap::new(),
            entered: BTreeMap::new(),
            closing: Vec::new(),
        };
        for node in &behavior.nodes {
            match &node.stands_for {
                StandsFor::Effect(effect) => {
                    graph.effects.insert(&node.id, lookup.effects[effect]);
                }
                StandsFor::Obligation(ob) => {
                    graph.obligations.insert(&node.id, lookup.obligations[ob]);
                }
                StandsFor::Site(_) | StandsFor::Starts(_) => {}
            }
        }
        for edge in &behavior.edges {
            if let Some(to) = &edge.to {
                graph
                    .entered
                    .entry(to)
                    .or_default()
                    .push(edge.from.as_ref());
            }
        }
        graph.closing = behavior
            .nodes
            .iter()
            .map(|node| &node.id)
            .filter(|node| graph.closes(node, lookup))
            .collect();
        graph
    }

    /// Whether `node` closes a move: a flush that inserts or has a pending
    /// write to a store on some path to it since the last flush, or a
    /// write to a store that is not pending.
    fn closes(&self, node: &Id, lookup: &Lookup) -> bool {
        let Some(effect) = self.effects.get(node) else {
            return false;
        };
        match effect.kind {
            EffectKind::Flush => effect.insert.is_some() || self.pending_before(node, lookup),
            EffectKind::Write => !effect.pending && lookup.store_written(effect).is_some(),
            EffectKind::Read
            | EffectKind::Send
            | EffectKind::Request
            | EffectKind::Clock
            | EffectKind::Random => false,
        }
    }

    fn pending_before(&self, flush: &Id, lookup: &Lookup) -> bool {
        let mut seen = BTreeSet::new();
        let mut stack = vec![flush];
        while let Some(node) = stack.pop() {
            for from in self.entered.get(node).into_iter().flatten().flatten() {
                let effect = self.effects.get(from);
                if effect.is_some_and(|effect| effect.kind == EffectKind::Flush)
                    || !seen.insert(*from)
                {
                    continue;
                }
                if effect
                    .is_some_and(|effect| effect.pending && lookup.store_written(effect).is_some())
                {
                    return true;
                }
                stack.push(from);
            }
        }
        false
    }

    fn region(&self, closes: &'b Id) -> Region<'b> {
        let mut region = Region {
            nodes: BTreeSet::from([closes]),
            after: BTreeSet::new(),
            from_start: false,
        };
        let mut stack = vec![closes];
        while let Some(node) = stack.pop() {
            for from in self.entered.get(node).into_iter().flatten() {
                match from {
                    None => region.from_start = true,
                    Some(from) if self.closing.contains(from) => {
                        region.after.insert(from);
                    }
                    Some(from) => {
                        if region.nodes.insert(from) {
                            stack.push(from);
                        }
                    }
                }
            }
        }
        region
    }

    /// Each move, as its closing node and its nodes: two consecutive
    /// closing nodes are one move, closing at the later, when the later's
    /// paths start only after the earlier and hold only writes to a store
    /// the earlier's move writes (the `write-run` rule).
    fn moves(&self, lookup: &Lookup) -> Vec<(&'b Id, BTreeSet<Id>)> {
        let regions: BTreeMap<&Id, Region> = self
            .closing
            .iter()
            .map(|closes| (*closes, self.region(closes)))
            .collect();
        let stores_of = |nodes: &BTreeSet<&Id>| -> BTreeSet<&Id> {
            let effects = nodes.iter().filter_map(|node| self.effects.get(node));
            let written = effects.filter_map(|effect| lookup.store_written(effect));
            written.map(|stored| &stored.id).collect()
        };
        let continued: BTreeMap<&Id, &Id> = regions
            .iter()
            .filter_map(|(closes, region)| {
                let [earlier] = region.after.iter().collect::<Vec<_>>()[..] else {
                    return None;
                };
                let earlier_writes = stores_of(&regions[earlier].nodes);
                let to_earlier = |node: &&Id| {
                    let effect = self.effects.get(node);
                    let stored = effect.and_then(|effect| lookup.store_written(effect));
                    stored.is_some_and(|stored| earlier_writes.contains(&stored.id))
                };
                let closing_writes =
                    self.effects[closes].kind != EffectKind::Write || to_earlier(closes);
                let continues = closing_writes
                    && region
                        .nodes
                        .iter()
                        .filter(|node| *node != closes)
                        .all(to_earlier);
                let only_after_earlier =
                    matches!((region.from_start, earlier == closes), (false, false));
                continues.then(|| {
                    only_after_earlier.then_some((*closes, *earlier)).expect(
                        "a path to a closing node from the start besides its earlier one, or \
                         round a loop back to it, passes a test, a loop or a handler, so no \
                         write-run",
                    )
                })
            })
            .collect();
        let continued_into: BTreeSet<&Id> = continued.values().copied().collect();
        self.closing
            .iter()
            .filter(|closes| !continued_into.contains(*closes))
            .map(|closes| {
                let mut nodes = BTreeSet::new();
                let mut at = Some(*closes);
                while let Some(closing) = at {
                    nodes.extend(regions[closing].nodes.iter().map(|node| (*node).clone()));
                    at = continued.get(closing).copied();
                }
                (*closes, nodes)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests;
