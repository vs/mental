//! The condition under which each node of a behavior is reached, and each
//! way of leaving it taken, over its predicates, as a reduced ordered BDD
//! (specification 9.2). The walk counts a loop as zero or one turn: an edge
//! back into a loop goes where the loop's `done` edge goes. An endless loop
//! has no `done` edge and always takes its first turn; an edge back into it
//! goes where its `break`, or else its `return`, goes.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use biodivine_lib_bdd::{Bdd, BddVariable, BddVariableSet};
use mental_model::{
    Behavior, Edge, EdgeWhen, External, Guard, Id, Node, NodeKind, Predicate, PredicateFrom,
};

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
    exits: BTreeMap<Leaving, Bdd>,
    feasible: Bdd,
}

/// A way of leaving a behavior, each a distinct exit: the edge that leaves
/// carries no exception, the exception of a `raise` no fact names, or its
/// own exception.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Leaving {
    Return,
    Raise,
    Raises(External),
}

impl Leaving {
    fn of(edge: &Edge) -> Leaving {
        match &edge.when {
            Some(EdgeWhen::Raises(exception)) => Leaving::Raises(exception.clone()),
            Some(EdgeWhen::Raise) => Leaving::Raise,
            None | Some(EdgeWhen::True | EdgeWhen::False | EdgeWhen::Iterate | EdgeWhen::Done) => {
                Leaving::Return
            }
        }
    }
}

impl fmt::Display for Leaving {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Leaving::Return => f.write_str("returning"),
            Leaving::Raise => f.write_str("raising an exception no fact names"),
            Leaving::Raises(exception) => {
                write!(f, "raising `{}.{}`", exception.module, exception.name)
            }
        }
    }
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
    /// A node no path from the entry reaches is reached under no condition,
    /// so the walk leaves out the edges out of it.
    ///
    /// # Panics
    ///
    /// When `behavior` breaks what stage 3 guarantees: a condition, or a
    /// loop with a `done` edge, that decides no predicate of its kind, an
    /// endless loop that no exit node leaves, a cycle on a path from the
    /// entry that does not run through a loop node, or no path to an exit.
    pub(crate) fn new(behavior: &Behavior, predicates: &[&Predicate]) -> Reach {
        let walk = Walk::new(behavior, predicates);
        let (reached, back) = walk.search();
        let mut redirected = Vec::new();
        for edge in &behavior.edges {
            if edge.from.is_none() {
                redirected.push((None, edge, walk.variables.mk_true()));
            }
        }
        for node in behavior
            .nodes
            .iter()
            .filter(|node| reached.contains(&node.id))
        {
            let outgoing = walk.outgoing(&node.id);
            for (edge, condition) in outgoing.iter().zip(walk.conditions(node, outgoing)) {
                redirected.push((Some(&node.id), walk.target(edge, &back), condition));
            }
        }
        let (nodes, exits) = walk.propagate(&redirected);
        let feasible = exits
            .values()
            .fold(walk.variables.mk_false(), |any, exit| any.or(exit));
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
            exits,
            feasible,
        }
    }

    /// The condition under which the behavior is left each way it can be.
    pub(crate) fn exits(&self) -> &BTreeMap<Leaving, Bdd> {
        &self.exits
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

    /// One assignment under which `condition` holds: the BDD's
    /// lexicographically first, false before true in variable order, which
    /// need not set the fewest variables true.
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

/// An edge as the walk takes it: from a node, or into the behavior; the
/// edge whose end it goes to, as [`Walk::target`] finds it; and the
/// condition it is taken under from its node.
type Redirected<'b> = (Option<&'b Id>, &'b Edge, Bdd);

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
        let endless = !outgoing
            .iter()
            .any(|edge| edge.when == Some(EdgeWhen::Done));
        outgoing
            .iter()
            .map(|edge| match &edge.when {
                None | Some(EdgeWhen::Raise) => always.clone(),
                Some(EdgeWhen::True) => self.decided(node, obligation),
                Some(EdgeWhen::False) => self.decided(node, obligation).not(),
                Some(EdgeWhen::Iterate) if endless => always.clone(),
                Some(EdgeWhen::Iterate) => self.decided(node, turns),
                Some(EdgeWhen::Done) => self.decided(node, turns).not(),
                Some(EdgeWhen::Raises(_)) => taken
                    .remove(edge)
                    .expect("every raises edge has its variable"),
            })
            .collect()
    }

    /// The nodes a path from the entry reaches, and the edges among them
    /// that go back into a node on the way to them, found by a depth-first
    /// search from the node the behavior's one entering edge goes to.
    /// Stage 3 builds its graphs from structured code, so they are
    /// reducible and every such search finds the same edges back, whatever
    /// the order of nodes and edges: those into a node every path to them
    /// passes. Each goes into a loop.
    fn search(&self) -> (BTreeSet<&'b Id>, BTreeSet<&'b Edge>) {
        let entered = self
            .behavior
            .edges
            .iter()
            .find(|edge| edge.from.is_none())
            .and_then(|edge| edge.to.as_ref());
        let mut on_path: BTreeMap<&Id, bool> =
            entered.map(|root| (root, true)).into_iter().collect();
        let mut stack: Vec<(&Id, usize)> = entered.map(|root| (root, 0)).into_iter().collect();
        let mut back = BTreeSet::new();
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
        (on_path.into_keys().collect(), back)
    }

    /// The edge whose end the walk takes `edge` to: itself; for an edge
    /// back into a loop, the one that loop's `done` edge leads on to; or,
    /// for one back into an endless loop, the one its way out leads on to.
    fn target(&self, edge: &'b Edge, back: &BTreeSet<&'b Edge>) -> &'b Edge {
        if !back.contains(edge) {
            return edge;
        }
        let looped = edge.to.as_ref().expect("an edge back goes to a node");
        let done = self
            .outgoing(looped)
            .iter()
            .find(|out| out.when == Some(EdgeWhen::Done))
            .copied();
        self.target(done.unwrap_or_else(|| self.way_out(looped, back)), back)
    }

    /// The edge a later turn of `looped`, an endless loop, leaves it by: of
    /// the edges out of an exit node, always taken, that a walk from its
    /// body meets outside the body (the nodes that reach an edge back into
    /// it without passing it), one that goes to a node, as a `break`'s
    /// does, before one out of the behavior, as a `return`'s does, then
    /// the lowest.
    fn way_out(&self, looped: &'b Id, back: &BTreeSet<&'b Edge>) -> &'b Edge {
        let edges = &self.behavior.edges;
        let mut body = BTreeSet::from([looped]);
        let mut stack: Vec<&Id> = (back.iter())
            .filter(|edge| edge.to.as_ref() == Some(looped))
            .filter_map(|edge| edge.from.as_ref())
            .collect();
        while let Some(node) = stack.pop() {
            if body.insert(node) {
                let into = edges.iter().filter(|edge| edge.to.as_ref() == Some(node));
                stack.extend(into.filter_map(|edge| edge.from.as_ref()));
            }
        }
        let mut ways = Vec::new();
        let mut seen = body.clone();
        let mut stack: Vec<&Id> = body.iter().copied().collect();
        while let Some(node) = stack.pop() {
            for edge in self.outgoing(node) {
                if !body.contains(node)
                    && self.nodes[node].kind == NodeKind::Exit
                    && edge.when.is_none()
                {
                    ways.push(*edge);
                } else if let Some(to) = &edge.to
                    && seen.insert(to)
                {
                    stack.push(to);
                }
            }
        }
        (ways.into_iter())
            .min_by_key(|edge| (edge.to.is_none(), *edge))
            .expect("stage 3 makes a loop endless only when a `break` or `return` leaves it")
    }

    /// Each node's reach condition and each way of leaving's, from
    /// `redirected`, the edges as the walk takes them, which hold no cycle:
    /// a node is passed on once every edge into it has been.
    fn propagate(
        &self,
        redirected: &[Redirected<'b>],
    ) -> (BTreeMap<Id, Bdd>, BTreeMap<Leaving, Bdd>) {
        let mut reach: BTreeMap<&Id, Bdd> = self
            .nodes
            .keys()
            .map(|id| (*id, self.variables.mk_false()))
            .collect();
        let mut waiting: BTreeMap<&Id, usize> = BTreeMap::new();
        for (_, edge, _) in redirected {
            if let Some(to) = &edge.to {
                *waiting.entry(to).or_default() += 1;
            }
        }
        let unentered = self.nodes.keys().filter(|id| !waiting.contains_key(*id));
        let mut ready: Vec<Option<&Id>> = vec![None];
        ready.extend(unentered.map(|id| Some(*id)));
        let mut exits: BTreeMap<Leaving, Bdd> = BTreeMap::new();
        let mut passed = 0;
        while let Some(from) = ready.pop() {
            let here = match from {
                Some(node) => {
                    passed += 1;
                    reach[node].clone()
                }
                None => self.variables.mk_true(),
            };
            for (_, edge, condition) in redirected.iter().filter(|(source, ..)| *source == from) {
                let taken = here.and(condition);
                let Some(to) = &edge.to else {
                    let exit = exits
                        .entry(Leaving::of(edge))
                        .or_insert_with(|| self.variables.mk_false());
                    *exit = exit.or(&taken);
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
                    ready.push(Some(to));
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
        (reach, exits)
    }
}
