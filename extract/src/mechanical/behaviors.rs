//! Predicates and behaviors (spec 8.3): a behavior per provided port, made
//! from its handler's own flow, and a predicate per test, per exception
//! edge out of an effect and per loop in it.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Anchor, Behavior, Definition, Edge, EdgeWhen, Effect, EffectKind, EntryKind, External, Flow,
    Handler, Id, Kind, Node, NodeKind, Outcome, PortKind, Predicate, PredicateFrom, Runs, Site,
    Slug, StandsFor, Step, Test, slugify,
};

use super::Mechanical;
use super::entities::{handler, slug_of, unit_of};
use crate::python::{Facts, counted};

/// Where an edge goes: a node, or out of the behavior.
type Target = Option<Id>;

/// The handlers of the `try` bodies around an effect's node, innermost
/// first, each with its node, by the effect's node.
pub(super) type Around<'f> = BTreeMap<Id, Vec<(Id, &'f Handler)>>;

/// Adds to `mechanical` the behavior of each of its provided ports whose
/// handler has a flow or that starts another entry point, and the
/// predicates of those flows, each with its anchor; gives the handlers
/// around each effect's node.
pub(super) fn derive<'f>(
    facts: &'f Facts,
    sites: &'f [Site],
    mechanical: &mut Mechanical,
) -> Around<'f> {
    let index = Index::new(facts, sites);
    let mut around = Around::new();
    let entries: BTreeMap<&Id, _> = facts
        .entries
        .iter()
        .map(|entry| (&entry.id, entry))
        .collect();
    let mut predicates = Predicates::new();
    for port in &mechanical.ports {
        let PortKind::Provided { entry } = &port.kind else {
            continue;
        };
        let entry = entries[entry];
        let service = port.id.parent().expect("a port lies under its service");
        let behavior = service.child(Kind::Behavior, &slug_of(&port.id));
        if let EntryKind::Schedule {
            runs: Runs::Entry(started),
            ..
        } = &entry.kind
        {
            let node = behavior.child(Kind::Node, &slug_of(started));
            let edges = [(None, Some(node.clone())), (Some(node.clone()), None)];
            mechanical.behaviors.push(Behavior {
                id: behavior.clone(),
                port: port.id.clone(),
                nodes: vec![Node {
                    id: node,
                    kind: NodeKind::Send,
                    stands_for: StandsFor::Starts(started.clone()),
                    decides: BTreeSet::new(),
                }],
                edges: edges
                    .into_iter()
                    .map(|(from, to)| Edge {
                        from,
                        to,
                        when: None,
                    })
                    .collect(),
                summary: None,
            });
            mechanical.anchors.push(index.anchor(&behavior, &entry.id));
            continue;
        }
        let runs = handler(&entry.kind).expect("an entry point that starts none runs a handler");
        let Some(flow) = index.flow(&unit_of(&entry.id), runs) else {
            continue;
        };
        let mut build = Build {
            index: &index,
            service: &service,
            behavior: &behavior,
            prefix: format!("{}-", slug_of_definition(runs).as_str()),
            nodes: Vec::new(),
            edges: BTreeSet::new(),
            loops: Vec::new(),
            tries: Vec::new(),
            around: &mut around,
            predicates: &mut predicates,
        };
        build.list(&flow.steps);
        let entered = build.block(&flow.steps, None);
        if build.nodes.is_empty() {
            continue;
        }
        build.edge(None, entered, None);
        let (nodes, edges) = (build.nodes, build.edges);
        mechanical.behaviors.push(Behavior {
            id: behavior.clone(),
            port: port.id.clone(),
            nodes,
            edges,
            summary: None,
        });
        mechanical.anchors.push(index.anchor(&behavior, &flow.id));
    }
    add(mechanical, predicates);
    around
}

/// Each predicate by its ID: the behavior whose node it names, the record
/// and its anchor.
type Predicates = BTreeMap<Id, (Id, Predicate, Anchor)>;

/// Keeps one record per predicate ID. A handler behind two entry points
/// gives each of its behaviors the same predicates; the record kept names
/// the node of the behavior with the lowest ID.
fn keep(predicates: &mut Predicates, behavior: &Id, predicate: Predicate, anchor: Anchor) {
    if predicates
        .get(&predicate.id)
        .is_none_or(|(kept, ..)| behavior < kept)
    {
        predicates.insert(predicate.id.clone(), (behavior.clone(), predicate, anchor));
    }
}

/// Adds to `mechanical` the predicates kept, each with its anchor.
fn add(mechanical: &mut Mechanical, predicates: Predicates) {
    for (_, predicate, anchor) in predicates.into_values() {
        mechanical.predicates.push(predicate);
        mechanical.anchors.push(anchor);
    }
}

/// Gives each exception edge out of an effect's node, from the effect's own
/// `raises` or its move's evidence, a predicate the node decides: whether
/// the edge is taken. Each is named by the effect's slug and the
/// exception's name, counted where two give one slug, and anchored at the
/// effect.
pub(super) fn exception_predicates(facts: &Facts, sites: &[Site], mechanical: &mut Mechanical) {
    let index = Index::new(facts, sites);
    let mut predicates = Predicates::new();
    for behavior in &mut mechanical.behaviors {
        let service = behavior
            .id
            .parent()
            .expect("a behavior lies under its service");
        let mut raised: BTreeMap<&Id, BTreeSet<&External>> = BTreeMap::new();
        for edge in &behavior.edges {
            if let (Some(from), Some(EdgeWhen::Raises(exception))) = (&edge.from, &edge.when) {
                raised.entry(from).or_default().insert(exception);
            }
        }
        for node in &mut behavior.nodes {
            let StandsFor::Effect(effect) = &node.stands_for else {
                continue;
            };
            let exceptions = raised.remove(&node.id).unwrap_or_default();
            let slugs: Vec<Slug> = exceptions
                .iter()
                .map(|exception| {
                    let named = format!("{} raises {}", slug_of(effect).as_str(), exception.name);
                    slugify(&named).expect("an effect's slug and more gives a slug")
                })
                .collect();
            for (exception, slug) in exceptions.into_iter().zip(counted(slugs.iter())) {
                let id = service.child(Kind::Predicate, &slug);
                let predicate = Predicate {
                    id: id.clone(),
                    from: PredicateFrom::Raises {
                        node: node.id.clone(),
                        exception: exception.clone(),
                    },
                    name: None,
                };
                let anchor = index.anchor(&id, effect);
                keep(&mut predicates, &behavior.id, predicate, anchor);
                node.decides.insert(id);
            }
        }
    }
    add(mechanical, predicates);
}

/// Where `raised` goes from a node with the handlers `around` it: to the
/// first that takes it, else out.
pub(super) fn caught(index: &Index, around: &[(Id, &Handler)], raised: &External) -> Target {
    let mut handlers = around.iter();
    let taking = handlers.find(|(_, handler)| index.takes(handler, raised));
    taking.map(|(node, _)| node.clone())
}

/// Whether a loop always takes its first turn: a `while True:` whose body a
/// `break` of its own or a `return` leaves. One that only a raise leaves
/// keeps its zero-turn path, so that its behavior keeps a path to an exit.
fn always_turns(endless: bool, body: &[Step]) -> bool {
    endless && leaves(body, true)
}

/// Whether `steps` hold a `return` or, when `own`, a `break` of the loop
/// they are the body of. A loop's `head` holds neither: it is the steps of
/// an expression.
fn leaves(steps: &[Step], own: bool) -> bool {
    steps.iter().any(|step| match step {
        Step::Return(_) => true,
        Step::Break(_) => own,
        Step::Effect(_)
        | Step::Call(_)
        | Step::Raise(_)
        | Step::Continue(_)
        | Step::Assert { .. } => false,
        Step::If {
            then, otherwise, ..
        } => leaves(then, own) || leaves(otherwise, own),
        Step::Loop {
            endless,
            body,
            otherwise,
            ..
        } => leaves(body, false) || (!always_turns(*endless, body) && leaves(otherwise, own)),
        Step::Try {
            body,
            handlers,
            otherwise,
            finally,
        } => {
            leaves(body, own)
                || handlers.iter().any(|handler| leaves(&handler.body, own))
                || leaves(otherwise, own)
                || leaves(finally, own)
        }
        Step::Match { cases } => cases.iter().any(|case| leaves(&case.body, own)),
    })
}

/// The slug a function's facts start with.
fn slug_of_definition(function: &Definition) -> Slug {
    slugify(&format!("{}.{}", function.module, function.name))
        .expect("a function's qualified name gives a slug")
}

/// The facts and sites a behavior is made from, by their IDs.
pub(super) struct Index<'f> {
    pub(super) effects: BTreeMap<&'f Id, &'f Effect>,
    sites: BTreeMap<&'f Id, &'f Site>,
    /// The definition each site that resolves to one names: a constructor
    /// call's class, and the function of each call step, whose site always
    /// resolves.
    pub(super) resolved: BTreeMap<&'f Id, &'f Definition>,
    /// The flows of each function, by its unit: more than one for two
    /// `def`s of one name or a Java method's overloads.
    pub(super) flows: BTreeMap<(Id, &'f Definition), Vec<&'f Flow>>,
    anchors: BTreeMap<&'f Id, &'f Anchor>,
}

impl<'f> Index<'f> {
    pub(super) fn new(facts: &'f Facts, sites: &'f [Site]) -> Index<'f> {
        let mut flows: BTreeMap<(Id, &Definition), Vec<&Flow>> = BTreeMap::new();
        for flow in &facts.flows {
            let key = (unit_of(&flow.id), &flow.within);
            flows.entry(key).or_default().push(flow);
        }
        Index {
            effects: facts.effects.iter().map(|e| (&e.id, e)).collect(),
            sites: sites.iter().map(|site| (&site.id, site)).collect(),
            resolved: sites
                .iter()
                .filter_map(|site| match &site.outcome {
                    Outcome::Resolved(at) => Some((&site.id, at)),
                    Outcome::External(_) | Outcome::Unresolved { .. } => None,
                })
                .collect(),
            flows,
            anchors: facts.anchors.iter().map(|a| (&a.id, a)).collect(),
        }
    }

    /// A handler's flow: of two with one function, as two `def`s of one
    /// name, the later, which Python runs, whose ID counts it last.
    fn flow(&self, unit: &Id, function: &Definition) -> Option<&'f Flow> {
        let flows = self.flows.get(&(unit.clone(), function))?;
        let order = |flow: &&&Flow| {
            let counted = flow.id.as_str().rsplit('-').next();
            counted.and_then(|order| order.parse::<u32>().ok())
        };
        flows.iter().max_by_key(order).copied()
    }

    /// The anchor of `record`, at `fact`'s.
    pub(super) fn anchor(&self, record: &Id, fact: &Id) -> Anchor {
        let at = self
            .anchors
            .get(fact)
            .expect("every entry, effect, obligation and flow fact has its anchor");
        Anchor {
            id: record.clone(),
            ..(*at).clone()
        }
    }

    /// The function a call site calls, when it has a flow in the site's
    /// unit; a call of a function with none, as an accessor, is no node.
    pub(super) fn callee(&self, site: &Id) -> Option<(Id, &'f Definition)> {
        let key = (unit_of(site), self.resolved[site]);
        self.flows.contains_key(&key).then_some(key)
    }

    /// Whether `handler` takes `raised`: its types name it, `Exception` or
    /// `BaseException`, or it has none. Shortcut (spec 8.3): a handler of
    /// another base class takes nothing, until a project catches one.
    pub(super) fn takes(&self, handler: &Handler, raised: &External) -> bool {
        handler.types.is_empty()
            || handler
                .types
                .iter()
                .any(|site| match &self.sites[site].outcome {
                    Outcome::External(named) => {
                        named == raised
                            || (matches!(named.module.as_str(), "builtins" | "java.lang")
                                && matches!(named.name.as_str(), "Exception" | "BaseException"))
                    }
                    Outcome::Resolved(_) | Outcome::Unresolved { .. } => false,
                })
    }

    /// The exceptions a function lets out of its flows: those its effects
    /// raise and its callees let out that no handler around them takes. A
    /// function already on `path` adds none, so a recursion ends.
    fn escapes(
        &self,
        callee: &(Id, &'f Definition),
        path: &mut BTreeSet<(Id, &'f Definition)>,
    ) -> BTreeSet<External> {
        let mut out = BTreeSet::new();
        if path.insert(callee.clone()) {
            for flow in &self.flows[callee] {
                self.escaping(&flow.steps, &mut Vec::new(), path, &mut out);
            }
            path.remove(callee);
        }
        out
    }

    fn escaping(
        &self,
        steps: &'f [Step],
        tries: &mut Vec<&'f [Handler]>,
        path: &mut BTreeSet<(Id, &'f Definition)>,
        out: &mut BTreeSet<External>,
    ) {
        let taken = |raised: &External, tries: &[&[Handler]]| {
            let mut handlers = tries.iter().flat_map(|handlers| handlers.iter());
            handlers.any(|handler| self.takes(handler, raised))
        };
        for step in steps {
            match step {
                Step::Effect(effect) => {
                    let raised = self.effects[effect].raises.iter();
                    out.extend(raised.filter(|raised| !taken(raised, tries)).cloned());
                }
                Step::Call(site) => {
                    if let Some(callee) = self.callee(site) {
                        let raised = self.escapes(&callee, path).into_iter();
                        out.extend(raised.filter(|raised| !taken(raised, tries)));
                    }
                }
                Step::Return(_)
                | Step::Raise(_)
                | Step::Break(_)
                | Step::Continue(_)
                | Step::Assert { .. } => {}
                Step::If {
                    then, otherwise, ..
                } => {
                    self.escaping(then, tries, path, out);
                    self.escaping(otherwise, tries, path, out);
                }
                Step::Loop {
                    head,
                    body,
                    otherwise,
                    ..
                } => {
                    for steps in [head, body, otherwise] {
                        self.escaping(steps, tries, path, out);
                    }
                }
                Step::Try {
                    body,
                    handlers,
                    otherwise,
                    finally,
                } => {
                    tries.push(handlers);
                    self.escaping(body, tries, path, out);
                    tries.pop();
                    for handler in handlers {
                        self.escaping(&handler.body, tries, path, out);
                    }
                    self.escaping(otherwise, tries, path, out);
                    self.escaping(finally, tries, path, out);
                }
                Step::Match { cases } => {
                    for case in cases {
                        self.escaping(&case.body, tries, path, out);
                    }
                }
            }
        }
    }
}

/// One behavior while it is made from its handler's flow.
struct Build<'b, 'f> {
    index: &'b Index<'f>,
    service: &'b Id,
    behavior: &'b Id,
    /// The handler's slug and a dash, which its facts' slugs start with.
    prefix: String,
    nodes: Vec<Node>,
    edges: BTreeSet<Edge>,
    /// Each loop around the step, with the step after it.
    loops: Vec<(Id, Target)>,
    /// The handlers of each `try` whose body holds the step.
    tries: Vec<&'f [Handler]>,
    around: &'b mut Around<'f>,
    predicates: &'b mut Predicates,
}

impl<'f> Build<'_, 'f> {
    /// The node of `fact`: its slug without its handler's.
    fn node(&self, fact: &Id) -> Id {
        let slug = slug_of(fact);
        let own = slug
            .as_str()
            .strip_prefix(&self.prefix)
            .and_then(slugify)
            .expect("a fact of a function's flow carries its function's slug");
        self.behavior.child(Kind::Node, &own)
    }

    fn edge(&mut self, from: Target, to: Target, when: Option<EdgeWhen>) {
        self.edges.insert(Edge { from, to, when });
    }

    /// Adds the nodes of `steps`, in the order of the flow, and the
    /// predicates they decide.
    fn list(&mut self, steps: &'f [Step]) {
        for step in steps {
            match step {
                Step::Effect(effect) => {
                    let effect = self.index.effects[effect];
                    let kind = match effect.kind {
                        EffectKind::Read => NodeKind::Read,
                        EffectKind::Write => NodeKind::Write,
                        EffectKind::Flush => NodeKind::Flush,
                        EffectKind::Send => NodeKind::Send,
                        EffectKind::Request => NodeKind::Request,
                        EffectKind::Clock => NodeKind::Clock,
                        EffectKind::Random => NodeKind::Random,
                    };
                    let decides = self.filters(effect);
                    self.push(
                        &effect.id,
                        kind,
                        StandsFor::Effect(effect.id.clone()),
                        decides,
                    );
                }
                Step::Call(site) => {
                    if self.index.callee(site).is_some() {
                        let fact = StandsFor::Site(site.clone());
                        self.push(site, NodeKind::Call, fact, BTreeSet::new());
                    }
                }
                Step::Return(ob) | Step::Raise(ob) | Step::Break(ob) | Step::Continue(ob) => {
                    self.obligation(ob, NodeKind::Exit);
                }
                Step::If {
                    test,
                    then,
                    otherwise,
                } => {
                    self.tests(test);
                    self.list(then);
                    self.list(otherwise);
                }
                Step::Assert { test } => self.tests(test),
                Step::Loop {
                    ob,
                    endless,
                    head,
                    body,
                    otherwise,
                } => {
                    let always = always_turns(*endless, body);
                    if always {
                        self.obligation(ob, NodeKind::Loop);
                    } else {
                        self.turns(ob);
                    }
                    self.list(head);
                    self.list(body);
                    if !always {
                        self.list(otherwise);
                    }
                }
                Step::Try {
                    body,
                    handlers,
                    otherwise,
                    finally,
                } => {
                    self.list(body);
                    for handler in handlers {
                        self.obligation(&handler.ob, NodeKind::Handler);
                        self.list(&handler.body);
                    }
                    self.list(otherwise);
                    self.list(finally);
                }
                Step::Match { cases } => {
                    for case in cases {
                        self.condition(&case.ob);
                        if let Some(guard) = &case.guard {
                            self.tests(guard);
                        }
                        self.list(&case.body);
                    }
                }
            }
        }
    }

    fn push(&mut self, fact: &Id, kind: NodeKind, stands_for: StandsFor, decides: BTreeSet<Id>) {
        self.nodes.push(Node {
            id: self.node(fact),
            kind,
            stands_for,
            decides,
        });
    }

    fn obligation(&mut self, ob: &Id, kind: NodeKind) {
        let fact = StandsFor::Obligation(ob.clone());
        self.push(ob, kind, fact, BTreeSet::new());
    }

    fn tests(&mut self, test: &Test) {
        match test {
            Test::Ob(ob) => self.condition(ob),
            Test::Not(test) => self.tests(test),
            Test::And(tests) | Test::Or(tests) => {
                for test in tests {
                    self.tests(test);
                }
            }
        }
    }

    /// A condition's node, which decides its predicate.
    fn condition(&mut self, ob: &Id) {
        let predicate = self.service.child(Kind::Predicate, &slug_of(ob));
        let from = PredicateFrom::Obligation(ob.clone());
        self.predicate(&predicate, from, ob);
        let fact = StandsFor::Obligation(ob.clone());
        self.push(ob, NodeKind::Condition, fact, BTreeSet::from([predicate]));
    }

    /// The predicates of a query's filters, named by the read's slug and the
    /// filter's text, counted where two give one slug.
    fn filters(&mut self, effect: &Effect) -> BTreeSet<Id> {
        let read = slug_of(&effect.id);
        let slugs: Vec<Slug> = effect
            .filters
            .iter()
            .map(|filter| {
                slugify(&format!("{} {}", read.as_str(), filter.text))
                    .expect("a read's slug and more gives a slug")
            })
            .collect();
        let mut decides = BTreeSet::new();
        for (filter, slug) in effect.filters.iter().zip(counted(slugs.iter())) {
            let predicate = self.service.child(Kind::Predicate, &slug);
            let from = PredicateFrom::Filter {
                effect: effect.id.clone(),
                text: filter.text.clone(),
            };
            self.predicate(&predicate, from, &effect.id);
            decides.insert(predicate);
        }
        decides
    }

    /// A loop's node, which decides whether it takes another turn.
    fn turns(&mut self, ob: &Id) {
        let slug = slugify(&format!("{} turns", slug_of(ob).as_str()))
            .expect("an obligation's slug and more gives a slug");
        let predicate = self.service.child(Kind::Predicate, &slug);
        let from = PredicateFrom::Turns(self.node(ob));
        self.predicate(&predicate, from, ob);
        let fact = StandsFor::Obligation(ob.clone());
        self.push(ob, NodeKind::Loop, fact, BTreeSet::from([predicate]));
    }

    fn predicate(&mut self, id: &Id, from: PredicateFrom, fact: &Id) {
        let anchor = self.index.anchor(id, fact);
        let predicate = Predicate {
            id: id.clone(),
            from,
            name: None,
        };
        keep(self.predicates, self.behavior, predicate, anchor);
    }

    /// Adds the edges of `steps`, which go on to `next`, and gives where
    /// they are entered: their first node, or `next` when they have none.
    fn block(&mut self, steps: &'f [Step], next: Target) -> Target {
        steps
            .iter()
            .rev()
            .fold(next, |next, step| self.step(step, next))
    }

    fn step(&mut self, step: &'f Step, next: Target) -> Target {
        match step {
            Step::Effect(effect) => {
                let node = self.node(effect);
                self.edge(Some(node.clone()), next, None);
                for raised in &self.index.effects[effect].raises {
                    self.raises(&node, raised);
                }
                self.around.insert(node.clone(), self.handlers());
                Some(node)
            }
            Step::Call(site) => {
                let Some(callee) = self.index.callee(site) else {
                    return next;
                };
                let node = self.node(site);
                self.edge(Some(node.clone()), next, None);
                for raised in &self.index.escapes(&callee, &mut BTreeSet::new()) {
                    self.raises(&node, raised);
                }
                Some(node)
            }
            Step::Return(ob) => Some(self.exit(ob, None)),
            Step::Break(ob) => {
                let (_, after) = self.loops.last().expect("a `break` lies in a loop");
                Some(self.exit(ob, after.clone()))
            }
            Step::Continue(ob) => {
                let (turn, _) = self.loops.last().expect("a `continue` lies in a loop");
                Some(self.exit(ob, Some(turn.clone())))
            }
            Step::Raise(ob) => {
                let node = self.node(ob);
                let handlers: Vec<Id> = self
                    .tries
                    .iter()
                    .flat_map(|handlers| handlers.iter())
                    .map(|handler| self.node(&handler.ob))
                    .collect();
                for handler in handlers.into_iter().map(Some).chain([None]) {
                    self.edge(Some(node.clone()), handler, Some(EdgeWhen::Raise));
                }
                Some(node)
            }
            Step::If {
                test,
                then,
                otherwise,
            } => {
                let then = self.block(then, next.clone());
                let otherwise = self.block(otherwise, next);
                self.test(test, then, otherwise)
            }
            Step::Assert { test } => self.test(test, next, None),
            Step::Loop {
                ob,
                endless,
                head,
                body,
                otherwise,
            } => {
                let otherwise = (!always_turns(*endless, body)).then_some(&otherwise[..]);
                Some(self.repeat(ob, head, body, otherwise, next))
            }
            Step::Try {
                body,
                handlers,
                otherwise,
                finally,
            } => {
                let after = self.block(finally, next);
                let otherwise = self.block(otherwise, after.clone());
                for handler in handlers {
                    let caught = self.block(&handler.body, after.clone());
                    let node = self.node(&handler.ob);
                    self.edge(Some(node), caught, None);
                }
                self.tries.push(handlers);
                let entered = self.block(body, otherwise);
                self.tries.pop();
                entered
            }
            Step::Match { cases } => cases.iter().rev().fold(next.clone(), |missed, case| {
                let body = self.block(&case.body, next.clone());
                let matched = match &case.guard {
                    Some(guard) => self.test(guard, body, missed.clone()),
                    None => body,
                };
                let node = self.node(&case.ob);
                self.edge(Some(node.clone()), matched, Some(EdgeWhen::True));
                self.edge(Some(node.clone()), missed, Some(EdgeWhen::False));
                Some(node)
            }),
        }
    }

    /// A loop's node: `iterate` into its `head` and `body`, whose end goes
    /// back to it, and, unless it always turns, `done` to its `otherwise`
    /// and on to `next`.
    fn repeat(
        &mut self,
        ob: &Id,
        head: &'f [Step],
        body: &'f [Step],
        otherwise: Option<&'f [Step]>,
        next: Target,
    ) -> Id {
        let node = self.node(ob);
        if let Some(otherwise) = otherwise {
            let done = self.block(otherwise, next.clone());
            self.edge(Some(node.clone()), done, Some(EdgeWhen::Done));
        }
        self.loops.push((node.clone(), next));
        let turn = self.block(body, Some(node.clone()));
        let iterate = self.block(head, turn);
        self.loops.pop();
        self.edge(Some(node.clone()), iterate, Some(EdgeWhen::Iterate));
        node
    }

    /// An exit's node, with its one edge to `to`.
    fn exit(&mut self, ob: &Id, to: Target) -> Id {
        let node = self.node(ob);
        self.edge(Some(node.clone()), to, None);
        node
    }

    /// The edge of an exception `node` raises, to the first handler of the
    /// innermost `try` around it that takes it, else out.
    fn raises(&mut self, node: &Id, raised: &External) {
        let caught = caught(self.index, &self.handlers(), raised);
        let when = EdgeWhen::Raises(raised.clone());
        self.edge(Some(node.clone()), caught, Some(when));
    }

    /// The handlers of the `try` bodies around the step, innermost first,
    /// each with its node.
    fn handlers(&self) -> Vec<(Id, &'f Handler)> {
        let innermost = self.tries.iter().rev().flat_map(|handlers| handlers.iter());
        innermost
            .map(|handler| (self.node(&handler.ob), handler))
            .collect()
    }

    /// Adds the edges of `test`, which goes on to `then` where it holds and
    /// to `otherwise` where not, and gives its first node. An `and` or an
    /// `or` goes on to its next operand only where the code does.
    fn test(&mut self, test: &Test, then: Target, otherwise: Target) -> Target {
        match test {
            Test::Ob(ob) => {
                let node = self.node(ob);
                self.edge(Some(node.clone()), then, Some(EdgeWhen::True));
                self.edge(Some(node.clone()), otherwise, Some(EdgeWhen::False));
                Some(node)
            }
            Test::Not(test) => self.test(test, otherwise, then),
            Test::And(tests) => tests
                .iter()
                .rev()
                .fold(then, |then, test| self.test(test, then, otherwise.clone())),
            Test::Or(tests) => tests.iter().rev().fold(otherwise, |otherwise, test| {
                self.test(test, then.clone(), otherwise)
            }),
        }
    }
}

#[cfg(test)]
mod tests;
