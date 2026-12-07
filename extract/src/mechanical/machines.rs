//! Machines (spec 8, 8.3): the lifecycle of each state variable whose
//! domain has a value, a transition per value each of its writes and
//! inserts can write, from what the paths to the write establish.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Behavior, Comparison, Definition, Edge, EdgeWhen, Effect, Field, Id, Kind, Machine, Node,
    Operator, Outcome, Site, StandsFor, Step, Transition, TransitionFrom, Written,
};

use super::Mechanical;
use super::behaviors;
use super::entities::{slug_of, unit_of};
use crate::python::Facts;

/// What the paths to a point establish of one variable: each value one
/// leaves it at, and `None` where one leaves it at no known value.
type Established = BTreeSet<Option<Written>>;

/// Adds to `mechanical` the machine of each of its state variables whose
/// domain has a value and that some write or insert makes a transition of.
pub(super) fn derive(facts: &Facts, sites: &[Site], mechanical: &mut Mechanical) {
    let fields: BTreeMap<&Id, &Field> = facts.fields.iter().map(|f| (&f.id, f)).collect();
    let index = Index {
        facts: behaviors::Index::new(facts, sites),
        comparisons: facts
            .obligations
            .iter()
            .filter_map(|ob| Some((&ob.id, ob.compares.as_ref()?)))
            .collect(),
        classes: sites
            .iter()
            .filter_map(|site| match &site.outcome {
                Outcome::Resolved(class) => Some((&site.id, class)),
                Outcome::External(_) | Outcome::Unresolved { .. } => None,
            })
            .collect(),
    };
    let mut machines = Vec::new();
    for state_var in &mechanical.state_vars {
        if state_var.domain.is_empty() {
            continue;
        }
        let variable = Variable {
            field: fields[&state_var.field],
            index: &index,
        };
        let mut before_writes: BTreeMap<&Id, Established> = BTreeMap::new();
        for behavior in &mechanical.behaviors {
            variable.reach(behavior, &mut before_writes);
        }
        let mut transitions = BTreeSet::new();
        for write in &variable.field.writes {
            let starts: Vec<TransitionFrom> = match before_writes.get(write) {
                Some(established) if !established.contains(&None) => {
                    let values = established.iter().flatten().cloned();
                    values.map(TransitionFrom::Value).collect()
                }
                Some(_) | None => vec![TransitionFrom::Any],
            };
            let ends = known_or_unknown(&index.facts.effects[write].values);
            for from in &starts {
                for to in &ends {
                    transitions.insert(Transition {
                        from: from.clone(),
                        to: to.clone(),
                        by: write.clone(),
                    });
                }
            }
        }
        for effect in &facts.effects {
            for to in variable.inserted(effect).into_iter().flatten() {
                transitions.insert(Transition {
                    from: TransitionFrom::None,
                    to,
                    by: effect.id.clone(),
                });
            }
        }
        if !transitions.is_empty() {
            machines.push(Machine {
                id: state_var.id.child(Kind::Machine, &slug_of(&state_var.id)),
                transitions,
            });
        }
    }
    mechanical.machines = machines;
}

/// The values a write names, or no known value when it names none.
fn known_or_unknown(values: &BTreeSet<Written>) -> Established {
    if values.is_empty() {
        return BTreeSet::from([None]);
    }
    values.iter().cloned().map(Some).collect()
}

/// The facts transitions are read from, by their IDs.
struct Index<'f> {
    /// The effects and the flows of the functions calls call.
    facts: behaviors::Index<'f>,
    /// What each condition compares, by its `ob` ID.
    comparisons: BTreeMap<&'f Id, &'f Comparison>,
    /// The class each constructor call builds, by its `site` ID.
    classes: BTreeMap<&'f Id, &'f Definition>,
}

/// How the paths through some steps pass a write of the variable.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Cover {
    /// Every path to their end or to a `return` in them passes one.
    Writes,
    /// Some path to a `return` passes none.
    Leaks,
    /// Some path to their end passes none.
    Open,
}

impl Cover {
    /// How two branches, one of which runs, cover the variable together.
    fn either(self, other: Cover) -> Cover {
        match (self, other) {
            (Cover::Leaks, _) | (_, Cover::Leaks) => Cover::Leaks,
            (Cover::Writes, Cover::Writes) => Cover::Writes,
            (Cover::Writes | Cover::Open, Cover::Writes | Cover::Open) => Cover::Open,
        }
    }
}

/// One state variable, by its field.
struct Variable<'i, 'f> {
    field: &'f Field,
    index: &'i Index<'f>,
}

impl<'f> Variable<'_, 'f> {
    /// Adds to `before_writes` what the paths through `behavior` establish
    /// before each write of the variable in it; a write no path reaches
    /// gets an empty set.
    fn reach<'b>(&self, behavior: &'b Behavior, before_writes: &mut BTreeMap<&'b Id, Established>) {
        let nodes: BTreeMap<&Id, &Node> = behavior.nodes.iter().map(|n| (&n.id, n)).collect();
        let mut leaving: BTreeMap<Option<&Id>, Vec<&Edge>> = BTreeMap::new();
        for edge in &behavior.edges {
            leaving.entry(edge.from.as_ref()).or_default().push(edge);
        }
        for node in &behavior.nodes {
            if let Some(write) = self.write_at(node) {
                before_writes.entry(write).or_default();
            }
        }
        let mut at: BTreeMap<Option<&Id>, Established> =
            BTreeMap::from([(None, BTreeSet::from([None]))]);
        let mut queue = vec![None];
        while let Some(from) = queue.pop() {
            let node = from.map(|id| nodes[id]);
            let incoming = at[&from].clone();
            if let Some(write) = node.and_then(|node| self.write_at(node)) {
                let before = self.filtered(self.index.facts.effects[write], incoming.clone());
                before_writes.entry(write).or_default().extend(before);
            }
            for edge in leaving.get(&from).into_iter().flatten() {
                let Some(to) = &edge.to else {
                    continue;
                };
                let stands_for = node.map(|node| &node.stands_for);
                let after = self.after(stands_for, edge.when.as_ref(), &incoming);
                let known = at.entry(Some(to)).or_default();
                let size = known.len();
                known.extend(after);
                if known.len() > size {
                    queue.push(Some(to));
                }
            }
        }
    }

    /// The write of the variable `node` stands for, if any.
    fn write_at<'b>(&self, node: &'b Node) -> Option<&'b Id> {
        match &node.stands_for {
            StandsFor::Effect(effect) if self.field.writes.contains(effect) => Some(effect),
            StandsFor::Effect(_)
            | StandsFor::Site(_)
            | StandsFor::Obligation(_)
            | StandsFor::Starts(_) => None,
        }
    }

    /// What holds after leaving a node that stands for `from` (`None` for
    /// the behavior's start) by an edge taken `when`: a condition's outcome
    /// leaves what it tests, an effect what it writes or what its filters
    /// pass, and its exception what held before; a call leaves what its
    /// callee's writes can leave, with what held before unless the callee
    /// writes on every path to its return and the call returns, and so
    /// nothing after a call whose callee never returns.
    fn after(
        &self,
        from: Option<&StandsFor>,
        when: Option<&EdgeWhen>,
        incoming: &Established,
    ) -> Established {
        let left = match (when, from) {
            (Some(EdgeWhen::True), Some(StandsFor::Obligation(ob))) => self.tested(ob, true),
            (Some(EdgeWhen::False), Some(StandsFor::Obligation(ob))) => self.tested(ob, false),
            (None, Some(StandsFor::Effect(effect))) => {
                let effect = self.index.facts.effects[effect];
                let written = self.written(effect);
                Some(written.unwrap_or_else(|| self.filtered(effect, incoming.clone())))
            }
            (_, Some(StandsFor::Site(site))) => {
                self.called(site).map(|(values, always)| match when {
                    None if always => values,
                    _ => &values | incoming,
                })
            }
            _ => None,
        };
        left.unwrap_or_else(|| incoming.clone())
    }

    /// What the callee of the call at `site` can leave the variable at,
    /// through its own calls too, and whether it writes it on every path
    /// to its return; `None` when the site calls no function with a flow.
    fn called(&self, site: &Id) -> Option<(Established, bool)> {
        let callee = self.index.facts.callee(site)?;
        let mut values = BTreeSet::new();
        let cover = self.function(&callee, &mut BTreeSet::new(), &mut values);
        Some((values, cover == Cover::Writes))
    }

    /// How every flow of a function covers the variable, adding to
    /// `values` what their writes and inserts leave. A function already on
    /// `path` adds nothing and counts as writing, so a recursion ends: a
    /// call of it returns only through a path of it that ends, which
    /// writes when every such path outside the recursion does.
    fn function(
        &self,
        callee: &(Id, &'f Definition),
        path: &mut BTreeSet<(Id, &'f Definition)>,
        values: &mut Established,
    ) -> Cover {
        if !path.insert(callee.clone()) {
            return Cover::Writes;
        }
        let mut cover = Cover::Writes;
        for flow in &self.index.facts.flows[callee] {
            if self.steps(&flow.steps, path, values) != Cover::Writes {
                cover = Cover::Open;
            }
        }
        path.remove(callee);
        cover
    }

    /// How `steps` cover the variable: as the first of them that decides.
    fn steps(
        &self,
        steps: &[Step],
        path: &mut BTreeSet<(Id, &'f Definition)>,
        values: &mut Established,
    ) -> Cover {
        let mut cover = Cover::Open;
        for step in steps {
            let step = self.step(step, path, values);
            if cover == Cover::Open {
                cover = step;
            }
        }
        cover
    }

    /// How one step covers the variable. A `raise`, `break` or `continue`
    /// reaches neither the end of its steps nor a `return`, so every path
    /// it ends passes a write.
    fn step(
        &self,
        step: &Step,
        path: &mut BTreeSet<(Id, &'f Definition)>,
        values: &mut Established,
    ) -> Cover {
        let mut steps = |steps: &[Step]| self.steps(steps, path, values);
        match step {
            Step::Effect(effect) => match self.written(self.index.facts.effects[effect]) {
                Some(left) => {
                    values.extend(left);
                    Cover::Writes
                }
                None => Cover::Open,
            },
            Step::Call(site) => match self.index.facts.callee(site) {
                Some(callee) => self.function(&callee, path, values),
                None => Cover::Open,
            },
            Step::Return(_) => Cover::Leaks,
            Step::Raise(_) | Step::Break(_) | Step::Continue(_) => Cover::Writes,
            Step::Assert { .. } => Cover::Open,
            Step::If {
                then, otherwise, ..
            } => steps(then).either(steps(otherwise)),
            Step::Loop {
                head,
                body,
                otherwise,
                ..
            } => match (steps(head), steps(body).either(steps(otherwise))) {
                (Cover::Writes, _) => Cover::Writes,
                (Cover::Leaks, _) | (_, Cover::Leaks) => Cover::Leaks,
                (Cover::Open, Cover::Writes | Cover::Open) => Cover::Open,
            },
            Step::Try {
                body,
                handlers,
                otherwise,
                finally,
            } => {
                let ran = match (steps(body), steps(otherwise)) {
                    (Cover::Open, then) => then,
                    (body, _) => body,
                };
                let handled = handlers.iter().map(|handler| steps(&handler.body));
                let handled = handled.fold(Cover::Writes, Cover::either);
                match (steps(finally), ran, handled) {
                    (Cover::Writes, _, _) | (_, Cover::Writes, Cover::Writes) => Cover::Writes,
                    (Cover::Leaks, _, _) | (_, Cover::Leaks, _) | (_, _, Cover::Leaks) => {
                        Cover::Leaks
                    }
                    _ => Cover::Open,
                }
            }
            Step::Match { cases } => {
                let cases = cases.iter().map(|case| steps(&case.body));
                cases.fold(Cover::Open, Cover::either)
            }
        }
    }

    /// What a condition leaves when its outcome is `holds`, when it leaves
    /// values of the variable.
    fn tested(&self, ob: &Id, holds: bool) -> Option<Established> {
        self.left(self.index.comparisons.get(ob)?, holds)
    }

    /// The values a comparison leaves the variable at when its outcome is
    /// `holds`: those it is `eq` or `in` and true, or `ne` or `not-in` and
    /// false. Any other leaves none of its own.
    fn left(&self, compares: &Comparison, holds: bool) -> Option<Established> {
        let store = &compares.store;
        if store.class != self.field.owner || store.field != self.field.name {
            return None;
        }
        let op = compares.op?;
        let op = if holds { op } else { op.negated() };
        match op {
            Operator::Eq | Operator::In if !compares.values.is_empty() => {
                Some(compares.values.iter().cloned().map(Some).collect())
            }
            Operator::Eq
            | Operator::In
            | Operator::Ne
            | Operator::NotIn
            | Operator::Lt
            | Operator::Le
            | Operator::Gt
            | Operator::Ge => None,
        }
    }

    /// What an effect's rows pass, all its filters at once: the values its
    /// filters on the variable leave, else `incoming`.
    fn filtered(&self, effect: &Effect, incoming: Established) -> Established {
        let left = effect.filters.iter().filter_map(|filter| {
            let compares = filter.compares.as_ref()?;
            self.left(compares, true)
        });
        left.reduce(|both, one| &both & &one).unwrap_or(incoming)
    }

    /// What an effect leaves the variable at when it writes it or inserts
    /// a row of its class.
    fn written(&self, effect: &Effect) -> Option<Established> {
        if self.field.writes.contains(&effect.id) {
            return Some(known_or_unknown(&effect.values));
        }
        self.inserted(effect)
    }

    /// What an insert in the variable's unit, of a row of its class,
    /// leaves its field at: the value it gives, or no known value.
    fn inserted(&self, effect: &Effect) -> Option<Established> {
        let insert = effect.insert.as_ref()?;
        let ours = unit_of(&effect.id) == unit_of(&self.field.id)
            && self.index.classes.get(&insert.site) == Some(&&self.field.owner);
        ours.then(|| {
            let given = insert.values.iter();
            let mut given = given.filter(|given| given.field == self.field.name);
            BTreeSet::from([given.next().map(|given| given.value.clone())])
        })
    }
}

#[cfg(test)]
pub(super) mod tests;
