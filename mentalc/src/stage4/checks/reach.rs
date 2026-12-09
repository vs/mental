//! The condition under which each node of a behavior is reached, over its
//! predicates, as a reduced ordered BDD (specification 9.2). The walk counts
//! a loop as zero or one turn: an edge back into a loop goes where the
//! loop's `done` edge goes.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use biodivine_lib_bdd::{Bdd, BddVariable, BddVariableSet};
use mental_model::{Behavior, Edge, EdgeWhen, Guard, Id, Node, NodeKind, Predicate, PredicateFrom};

/// A behavior's reach conditions. Its variables are its predicates, in ID
/// order, then one for each `raises` edge whose node decides no predicate
/// for it, as a call node's edges are, which no guard can name.
pub(crate) struct Reach {
    variables: BddVariableSet,
    /// The name of each variable, by index: a predicate ID, or the edge as
    /// `<node> raises <module>.<name>`.
    names: Vec<String>,
    predicates: BTreeMap<Id, BddVariable>,
    nodes: BTreeMap<Id, Bdd>,
    feasible: Bdd,
}

/// A value for each variable of a behavior, by name.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Assignment(pub BTreeMap<String, bool>);

impl fmt::Display for Assignment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.0.is_empty() {
            return f.write_str("no predicates");
        }
        for (index, (name, value)) in self.0.iter().enumerate() {
            if index > 0 {
                f.write_str(", ")?;
            }
            write!(f, "{name}={value}")?;
        }
        Ok(())
    }
}

impl Reach {
    /// Walks `behavior` once; `predicates` are the ones its nodes decide.
    ///
    /// # Panics
    ///
    /// When `behavior` breaks what stage 3 guarantees: a condition or loop
    /// that decides no predicate of its kind, a loop with no `done` edge, a
    /// cycle that does not run through a loop node, or no path to an exit.
    pub(crate) fn new(behavior: &Behavior, predicates: &[&Predicate]) -> Reach {
        let walk = Walk::new(behavior, predicates);
        let back = walk.back_edges();
        let mut redirected = Vec::new();
        for edge in &behavior.edges {
            if edge.from.is_none() {
                redirected.push((None, edge.to.as_ref(), walk.variables.mk_true()));
            }
        }
        for node in &behavior.nodes {
            let outgoing = walk.outgoing(&node.id);
            for (edge, condition) in outgoing.iter().zip(walk.conditions(node, outgoing)) {
                redirected.push((Some(&node.id), walk.target(edge, &back), condition));
            }
        }
        let (nodes, feasible) = walk.propagate(&redirected);
        assert!(
            !feasible.is_false(),
            "stage 3 gives every behavior a path to an exit"
        );
        Reach {
            variables: walk.variables,
            names: walk.names,
            predicates: walk
                .predicates
                .into_iter()
                .map(|(id, (_, variable))| (id.clone(), variable))
                .collect(),
            nodes,
            feasible,
        }
    }

    /// The condition under which `node`, a node of the behavior, is reached.
    pub(crate) fn reach(&self, node: &Id) -> &Bdd {
        self.nodes
            .get(node)
            .expect("the checks ask only for nodes of the behavior")
    }

    /// The condition under which some exit is reached.
    pub(crate) fn feasible(&self) -> &Bdd {
        &self.feasible
    }

    /// The condition `guard` stands for, or the first ID in it that is no
    /// predicate of the behavior.
    pub(crate) fn guard<'g>(&self, guard: &'g Guard) -> Result<Bdd, &'g Id> {
        match guard {
            Guard::Pred(id) => self
                .predicates
                .get(id)
                .map(|variable| self.variables.mk_var(*variable))
                .ok_or(id),
            Guard::Not(operand) => Ok(self.guard(operand)?.not()),
            Guard::And(operands) => operands
                .iter()
                .try_fold(self.variables.mk_true(), |all, g| {
                    Ok(all.and(&self.guard(g)?))
                }),
            Guard::Or(operands) => operands
                .iter()
                .try_fold(self.variables.mk_false(), |any, g| {
                    Ok(any.or(&self.guard(g)?))
                }),
        }
    }

    /// One assignment under which `condition` holds: the first in the BDD's
    /// order, so as few variables true as the condition allows.
    pub(crate) fn witness(&self, condition: &Bdd) -> Assignment {
        let valuation = condition
            .first_valuation()
            .expect("the checks ask for a witness only of a condition that can hold");
        let values = self.names.iter().enumerate().map(|(index, name)| {
            (
                name.clone(),
                valuation.value(BddVariable::from_index(index)),
            )
        });
        Assignment(values.collect())
    }
}

/// An edge as the walk takes it: from a node, or into the behavior; to a
/// node, or out of it, once an edge back into a loop goes where the loop's
/// `done` edge goes; and the condition it is taken under from its node.
type Redirected<'b> = (Option<&'b Id>, Option<&'b Id>, Bdd);

/// The behavior as the walk reads it: its nodes and their outgoing edges
/// by ID, and the variable each fork is taken under.
struct Walk<'b> {
    behavior: &'b Behavior,
    nodes: BTreeMap<&'b Id, &'b Node>,
    outgoing: BTreeMap<&'b Id, Vec<&'b Edge>>,
    variables: BddVariableSet,
    names: Vec<String>,
    predicates: BTreeMap<&'b Id, (&'b Predicate, BddVariable)>,
    raises: BTreeMap<&'b Edge, BddVariable>,
}

impl<'b> Walk<'b> {
    fn new(behavior: &'b Behavior, predicates: &[&'b Predicate]) -> Walk<'b> {
        let mut sorted = predicates.to_vec();
        sorted.sort_by(|a, b| a.id.cmp(&b.id));
        let mut names: Vec<String> = sorted.iter().map(|p| p.id.to_string()).collect();
        let predicates: BTreeMap<&Id, (&Predicate, BddVariable)> = sorted
            .iter()
            .enumerate()
            .map(|(at, p)| (&p.id, (*p, BddVariable::from_index(at))))
            .collect();
        let nodes: BTreeMap<&Id, &Node> = behavior.nodes.iter().map(|n| (&n.id, n)).collect();
        let mut outgoing: BTreeMap<&Id, Vec<&Edge>> = BTreeMap::new();
        let mut raises = BTreeMap::new();
        for edge in &behavior.edges {
            let Some(from) = &edge.from else { continue };
            outgoing.entry(from).or_default().push(edge);
            let Some(EdgeWhen::Raises(exception)) = &edge.when else {
                continue;
            };
            let decided = nodes[from]
                .decides
                .iter()
                .filter_map(|id| predicates.get(id))
                .find(|(predicate, _)| {
                    matches!(&predicate.from, PredicateFrom::Raises { exception: thrown, .. } if thrown == exception)
                });
            let variable = decided.map_or_else(
                || {
                    names.push(format!(
                        "{from} raises {}.{}",
                        exception.module, exception.name
                    ));
                    BddVariable::from_index(names.len() - 1)
                },
                |(_, variable)| *variable,
            );
            raises.insert(edge, variable);
        }
        let count = u16::try_from(names.len()).expect("a behavior has fewer than 65535 forks");
        Walk {
            behavior,
            nodes,
            outgoing,
            variables: BddVariableSet::new_anonymous(count),
            names,
            predicates,
            raises,
        }
    }

    fn outgoing(&self, node: &Id) -> &[&'b Edge] {
        self.outgoing.get(node).map_or(&[], Vec::as_slice)
    }

    /// The variable of the predicate `node` decides that `fits`.
    fn decided(&self, node: &Node, fits: fn(&PredicateFrom) -> bool) -> Bdd {
        let variable = node
            .decides
            .iter()
            .filter_map(|id| self.predicates.get(id))
            .find(|(predicate, _)| fits(&predicate.from))
            .map(|(_, variable)| *variable)
            .expect("stage 3 has each condition and each loop decide its predicate");
        self.variables.mk_var(variable)
    }

    /// The condition each of `outgoing`, the edges out of `node`, is taken
    /// under. The k-th `raises` edge, in variable order, is taken under its
    /// variable and none of the earlier ones; an edge always taken, under
    /// none of them.
    fn conditions(&self, node: &Node, outgoing: &[&'b Edge]) -> Vec<Bdd> {
        let mut raising: Vec<(BddVariable, &Edge)> = outgoing
            .iter()
            .filter_map(|edge| Some((*self.raises.get(edge)?, *edge)))
            .collect();
        raising.sort();
        let mut raised = self.variables.mk_false();
        let mut taken = BTreeMap::new();
        for (variable, edge) in raising {
            let this = self.variables.mk_var(variable);
            taken.insert(edge, this.and_not(&raised));
            raised = raised.or(&this);
        }
        let always = raised.not();
        let obligation: fn(&PredicateFrom) -> bool =
            |from| matches!(from, PredicateFrom::Obligation(_));
        let turns: fn(&PredicateFrom) -> bool = |from| matches!(from, PredicateFrom::Turns(_));
        outgoing
            .iter()
            .map(|edge| match &edge.when {
                None | Some(EdgeWhen::Raise) => always.clone(),
                Some(EdgeWhen::True) => self.decided(node, obligation),
                Some(EdgeWhen::False) => self.decided(node, obligation).not(),
                Some(EdgeWhen::Iterate) => self.decided(node, turns),
                Some(EdgeWhen::Done) => self.decided(node, turns).not(),
                Some(EdgeWhen::Raises(_)) => taken
                    .remove(edge)
                    .expect("every raises edge has its variable"),
            })
            .collect()
    }

    /// The edges that go back into a node on the way to them, found by a
    /// depth-first search from the entry. Each goes into a loop.
    fn back_edges(&self) -> BTreeSet<&'b Edge> {
        let behavior = self.behavior;
        let entries = behavior.edges.iter().filter(|edge| edge.from.is_none());
        let roots = entries.filter_map(|edge| edge.to.as_ref());
        let mut on_path: BTreeMap<&Id, bool> = BTreeMap::new();
        let mut back = BTreeSet::new();
        for root in roots.chain(behavior.nodes.iter().map(|node| &node.id)) {
            if on_path.contains_key(root) {
                continue;
            }
            on_path.insert(root, true);
            let mut stack = vec![(root, 0)];
            while let Some((node, next)) = stack.pop() {
                let Some(&edge) = self.outgoing(node).get(next) else {
                    on_path.insert(node, false);
                    continue;
                };
                stack.push((node, next + 1));
                let Some(to) = &edge.to else { continue };
                match on_path.get(to) {
                    Some(true) => {
                        assert!(
                            self.nodes[to].kind == NodeKind::Loop,
                            "stage 3's only cycles run through a loop node"
                        );
                        back.insert(edge);
                    }
                    Some(false) => {}
                    None => {
                        on_path.insert(to, true);
                        stack.push((to, 0));
                    }
                }
            }
        }
        back
    }

    /// Where the walk takes `edge`: where it goes, or, for an edge back
    /// into a loop, where that loop's `done` edge is taken.
    fn target(&self, edge: &'b Edge, back: &BTreeSet<&'b Edge>) -> Option<&'b Id> {
        if !back.contains(edge) {
            return edge.to.as_ref();
        }
        let looped = edge.to.as_ref().expect("an edge back goes to a node");
        let done = self
            .outgoing(looped)
            .iter()
            .find(|out| out.when == Some(EdgeWhen::Done))
            .expect("stage 3 gives each loop a done edge");
        self.target(done, back)
    }

    /// Each node's reach condition and `feasible`, from `redirected`, the
    /// edges as the walk takes them, which hold no cycle: a node is passed
    /// on once every edge into it has been.
    fn propagate(&self, redirected: &[Redirected<'b>]) -> (BTreeMap<Id, Bdd>, Bdd) {
        let mut reach: BTreeMap<&Id, Bdd> = self
            .nodes
            .keys()
            .map(|id| (*id, self.variables.mk_false()))
            .collect();
        let mut waiting: BTreeMap<&Id, usize> = BTreeMap::new();
        for (_, to, _) in redirected {
            if let Some(to) = to {
                *waiting.entry(to).or_default() += 1;
            }
        }
        let unentered = self.nodes.keys().filter(|id| !waiting.contains_key(*id));
        let mut ready: Vec<Option<&Id>> = vec![None];
        ready.extend(unentered.map(|id| Some(*id)));
        let mut feasible = self.variables.mk_false();
        let mut passed = 0;
        while let Some(from) = ready.pop() {
            let here = match from {
                Some(node) => {
                    passed += 1;
                    reach[node].clone()
                }
                None => self.variables.mk_true(),
            };
            for (_, to, condition) in redirected.iter().filter(|(source, ..)| *source == from) {
                let taken = here.and(condition);
                let Some(to) = to else {
                    feasible = feasible.or(&taken);
                    continue;
                };
                let into = reach
                    .get_mut(to)
                    .expect("an edge goes to a node of its behavior");
                *into = into.or(&taken);
                let left = waiting
                    .get_mut(to)
                    .expect("every edge into a node is counted");
                *left -= 1;
                if *left == 0 {
                    ready.push(Some(*to));
                }
            }
        }
        assert_eq!(
            passed,
            self.nodes.len(),
            "stage 3's only cycles run through a loop node"
        );
        let reach = reach
            .into_iter()
            .map(|(id, bdd)| (id.clone(), bdd))
            .collect();
        (reach, feasible)
    }
}
