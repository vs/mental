//! The boundary: reads the files `mentalc build` wrote into a checked
//! [`Program`], and refuses a model `mentalvm` cannot run, naming the file,
//! the line and the field, and saying how to proceed.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use mental_model::jsonl::{self, FORMAT_VERSION, FormatError, ReadReason};
use mental_model::{
    Behavior, ClassOn, Comparison, Definition, Diagnostic, EdgeWhen, Effect, Entity, EntityKind,
    Evidence, External, Field, Id, IsolationFrom, IsolationLevel, Level, LevelKind, Machine, Move,
    NodeKind, Obligation, Operator, Port, PortKind, PortOn, Predicate, PredicateFrom, Rows,
    Setting, Severity, StandsFor, StateVar, StepClass, Store, Stored, Touched, TransitionFrom,
    Wire, Written, move_changes, reachable,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::levels::Ladder;

const DIAGNOSTICS: &str = "diagnostics.jsonl";
const FORMAT: &str = "model/format.json";
const BEHAVIOR: &str = "model/behavior.jsonl";
const EFFECT: &str = "model/effect.jsonl";
const ENTITY: &str = "model/entity.jsonl";
const FIELD: &str = "model/field.jsonl";
pub(crate) const LEVEL: &str = "model/level.jsonl";
const MACHINE: &str = "model/machine.jsonl";
const MOVE: &str = "model/move.jsonl";
const OBLIGATION: &str = "model/obligation.jsonl";
const PORT: &str = "model/port.jsonl";
const PREDICATE: &str = "model/predicate.jsonl";
const SETTING: &str = "model/setting.jsonl";
const STATE_VAR: &str = "model/state_var.jsonl";
const STEP_CLASS: &str = "model/step_class.jsonl";
const STORE: &str = "model/store.jsonl";
const STORED: &str = "model/stored.jsonl";
const WIRE: &str = "model/wire.jsonl";

/// Every file [`load`] reads, by its path under `.mental/`.
pub const FILES: &[&str] = &[
    DIAGNOSTICS,
    FORMAT,
    BEHAVIOR,
    EFFECT,
    ENTITY,
    FIELD,
    LEVEL,
    MACHINE,
    MOVE,
    OBLIGATION,
    PORT,
    PREDICATE,
    SETTING,
    STATE_VAR,
    STEP_CLASS,
    STORE,
    STORED,
    WIRE,
];

pub(crate) const REBUILD: &str = "run `mentalc build` to write the model again";

/// The text of a build's files, by their path under `.mental/`, as named in
/// [`FILES`].
pub struct ModelFiles(pub BTreeMap<String, String>);

/// A model [`load`] checked, indexed as the step reads it: every reference
/// the step or the trace's tags follow resolves to one target, the build
/// reported no error, and every transaction runs at READ COMMITTED.
#[derive(Debug)]
pub struct Program {
    /// Each provided port's behavior, by the port.
    pub(crate) flows: BTreeMap<Id, Flow>,
    /// Each wire, by the required port it leaves.
    pub(crate) wires: BTreeMap<Id, Wire>,
    /// Each actor, with its kind and the provided ports it drives.
    pub(crate) actors: BTreeMap<Id, (ActorKind, BTreeSet<Id>)>,
    /// The `(from, to)` pairs each state variable's machine allows, by the
    /// variable; a variable with no machine takes any write.
    pub(crate) legal: BTreeMap<Id, BTreeSet<(TransitionFrom, Option<Written>)>>,
    /// The levels the trace tags each step with.
    pub(crate) ladder: Ladder,
}

/// Who an actor stands for, which says what bound its sends count against.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum ActorKind {
    /// Sends requests to routes.
    Client,
    /// Runs commands.
    Operator,
    /// Fires schedules.
    Clock,
}

impl ActorKind {
    /// The kind an actor's ID names, as stage 5 writes it.
    fn of(actor: &Id) -> Option<ActorKind> {
        let (_, last) = actor.as_str().rsplit_once('/')?;
        match last.strip_prefix("actor:")? {
            "client" => Some(ActorKind::Client),
            "operator" => Some(ActorKind::Operator),
            "clock" => Some(ActorKind::Clock),
            _ => None,
        }
    }
}

/// One behavior: its nodes, and its edges by the node they leave, `None`
/// for the edge that enters it.
#[derive(Debug)]
pub(crate) struct Flow {
    pub(crate) nodes: BTreeMap<Id, Node>,
    pub(crate) edges: Edges,
}

/// A behavior's edges by the node they leave, each with its `when` and the
/// node it enters; `None` is the start or the end.
pub(crate) type Edges = BTreeMap<Option<Id>, Vec<(Option<EdgeWhen>, Option<Id>)>>;

#[derive(Debug)]
pub(crate) struct Node {
    pub(crate) does: Does,
    /// The exceptions the node's `raises` predicates name.
    pub(crate) raises: BTreeSet<External>,
}

/// What a node does when an activation reaches it.
#[derive(Debug)]
pub(crate) enum Does {
    /// Reads rows of `store`: the activation's own row by key, or else every
    /// row its filter predicates hold for; with `lock`, it locks each row
    /// until its transaction ends.
    Read {
        store: Id,
        by_key: bool,
        filters: Vec<(Id, Decision)>,
        lock: bool,
    },
    /// A pending write of `var` (`None`: a field no state variable tracks),
    /// with one of `values` (none: a value the model does not know), or an
    /// insert with the values it gives tracked fields.
    Write {
        store: Id,
        var: Option<Id>,
        values: Vec<Written>,
        insert: Option<Vec<(Id, Written)>>,
        effect: Id,
    },
    Flush,
    /// A send through a required port, or out of the model (`None`).
    Send {
        port: Option<Id>,
    },
    /// A call outside the model, which waits for its answer.
    Call,
    Condition {
        predicate: Id,
        decision: Decision,
    },
    /// `per_row` when its body writes or sends; else each turn is a `data`
    /// choice of its `turns` predicate, or with none (`while True`) always
    /// taken. `forget` holds the predicates its body decides, decided again
    /// each turn.
    Loop {
        per_row: bool,
        turns: Option<Id>,
        forget: BTreeSet<Id>,
    },
    Exit,
    /// Nothing the step models: a handler, a call of the repository's own
    /// code, a clock or a random read.
    Pass,
}

impl Does {
    /// Whether the node is a schedule point: a store read, write or flush, a
    /// send, or an outside call.
    pub(crate) fn is_schedule_point(&self) -> bool {
        matches!(
            self,
            Self::Read { .. } | Self::Write { .. } | Self::Flush | Self::Send { .. } | Self::Call
        )
    }
}

/// How a predicate other than a `raises` one is decided.
#[derive(Clone, Debug)]
pub(crate) enum Decision {
    /// Holds when the variable's value is among `values` (`inside`), or when
    /// it is not (`!inside`).
    Evaluate {
        var: Id,
        values: BTreeSet<Written>,
        inside: bool,
    },
    /// A `data` choice.
    Choose,
}

/// Why [`load`] refused a model: where, what, and how to proceed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadError {
    /// Its path under `.mental/`.
    pub file: String,
    pub line: Option<usize>,
    pub field: Option<String>,
    pub problem: String,
    pub fix: String,
}

impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.file)?;
        if let Some(line) = self.line {
            write!(f, ", line {line}")?;
        }
        if let Some(field) = &self.field {
            write!(f, ", field `{field}`")?;
        }
        write!(f, ": {}; {}", self.problem, self.fix)
    }
}

impl std::error::Error for LoadError {}

/// Reads and checks the model; no I/O.
///
/// # Errors
///
/// A missing or unreadable file, a format other than this build's, an
/// error the build reported, a reference that does not resolve, an
/// isolation level other than READ COMMITTED, or a ladder that does not
/// hold together, as one that leaves out a move a path reaches.
pub fn load(files: &ModelFiles) -> Result<Program, LoadError> {
    refuse_build_errors(&read(files, DIAGNOSTICS)?)?;
    check_format(text(files, FORMAT)?)?;
    let records = Records {
        behaviors: read(files, BEHAVIOR)?,
        effects: read(files, EFFECT)?,
        entities: read(files, ENTITY)?,
        fields: read(files, FIELD)?,
        levels: read(files, LEVEL)?,
        machines: read(files, MACHINE)?,
        moves: read(files, MOVE)?,
        obligations: read(files, OBLIGATION)?,
        ports: read(files, PORT)?,
        predicates: read(files, PREDICATE)?,
        settings: read(files, SETTING)?,
        state_vars: read(files, STATE_VAR)?,
        step_classes: read(files, STEP_CLASS)?,
        stores: read(files, STORE)?,
        stored: read(files, STORED)?,
        wires: read(files, WIRE)?,
    };
    let known = Known::of(&records);
    known.check_wiring(&records)?;
    known.check_behaviors(&records.behaviors)?;
    known.check_predicates(&records.predicates)?;
    known.check_state(&records)?;
    records.check_isolation()?;
    records.program()
}

struct Records {
    behaviors: Vec<Behavior>,
    effects: Vec<Effect>,
    entities: Vec<Entity>,
    fields: Vec<Field>,
    levels: Vec<Level>,
    machines: Vec<Machine>,
    moves: Vec<Move>,
    obligations: Vec<Obligation>,
    ports: Vec<Port>,
    predicates: Vec<Predicate>,
    settings: Vec<Setting>,
    state_vars: Vec<StateVar>,
    step_classes: Vec<StepClass>,
    stores: Vec<Store>,
    stored: Vec<Stored>,
    wires: Vec<Wire>,
}

/// The IDs each reference the step follows may name; a reference only
/// readers follow, such as a site's, is left to them.
struct Known<'a> {
    provided: BTreeSet<&'a Id>,
    required: BTreeSet<&'a Id>,
    /// Each entity with an entry one of its required ports is on.
    started: BTreeSet<(Option<Id>, &'a Id)>,
    effects: BTreeSet<&'a Id>,
    obligations: BTreeSet<&'a Id>,
    predicates: BTreeSet<&'a Id>,
    nodes: BTreeSet<&'a Id>,
    stores: BTreeSet<&'a Id>,
    classes: BTreeSet<&'a Id>,
    fields: BTreeSet<&'a Id>,
    vars: BTreeSet<&'a Id>,
}

impl<'a> Known<'a> {
    fn of(records: &'a Records) -> Known<'a> {
        let ports = || records.ports.iter();
        Known {
            provided: (ports())
                .filter(|port| matches!(port.kind, PortKind::Provided { .. }))
                .map(|port| &port.id)
                .collect(),
            required: (ports())
                .filter(|port| matches!(port.kind, PortKind::Required { .. }))
                .map(|port| &port.id)
                .collect(),
            started: (ports())
                .filter_map(|port| match &port.kind {
                    PortKind::Required {
                        on: PortOn::Entry(entry),
                        ..
                    } => Some((port.id.parent(), entry)),
                    PortKind::Required { .. } | PortKind::Provided { .. } => None,
                })
                .collect(),
            effects: records.effects.iter().map(|effect| &effect.id).collect(),
            obligations: records.obligations.iter().map(|ob| &ob.id).collect(),
            predicates: records.predicates.iter().map(|pred| &pred.id).collect(),
            nodes: (records.behaviors.iter())
                .flat_map(|behavior| &behavior.nodes)
                .map(|node| &node.id)
                .collect(),
            stores: records.stores.iter().map(|store| &store.id).collect(),
            classes: records.stored.iter().map(|class| &class.id).collect(),
            fields: records.fields.iter().map(|field| &field.id).collect(),
            vars: records.state_vars.iter().map(|var| &var.id).collect(),
        }
    }

    /// The actors, the ports and the wires between them.
    fn check_wiring(&self, records: &Records) -> Result<(), LoadError> {
        for (line, entity) in numbered(&records.entities) {
            if let EntityKind::Actor { drives } = &entity.kind {
                for port in drives {
                    let at = (ENTITY, line, "kind.actor.drives");
                    resolve(
                        &self.provided,
                        port,
                        at,
                        "a provided port in model/port.jsonl",
                    )?;
                }
            }
        }
        for (line, port) in numbered(&records.ports) {
            if let PortKind::Required { on, effects } = &port.kind {
                if let PortOn::Store(store) = on {
                    let at = (PORT, line, "kind.required.on.store");
                    resolve(&self.stores, store, at, "a store in model/store.jsonl")?;
                }
                for effect in effects {
                    let at = (PORT, line, "kind.required.effects");
                    resolve(&self.effects, effect, at, "an effect in model/effect.jsonl")?;
                }
            }
        }
        for (line, wire) in numbered(&records.wires) {
            let at = (WIRE, line, "from");
            resolve(
                &self.required,
                &wire.from,
                at,
                "a required port in model/port.jsonl",
            )?;
            let at = (WIRE, line, "to");
            resolve(
                &self.provided,
                &wire.to,
                at,
                "a provided port in model/port.jsonl",
            )?;
        }
        Ok(())
    }

    fn check_behaviors(&self, behaviors: &[Behavior]) -> Result<(), LoadError> {
        for (line, behavior) in numbered(behaviors) {
            let at = |field: &str| (BEHAVIOR, line, field.to_owned());
            let port = &behavior.port;
            resolve(
                &self.provided,
                port,
                at("port"),
                "a provided port in model/port.jsonl",
            )?;
            let entity = port.parent();
            for (index, node) in behavior.nodes.iter().enumerate() {
                match &node.stands_for {
                    StandsFor::Effect(effect) => {
                        let at = at(&format!("nodes[{index}].effect"));
                        resolve(&self.effects, effect, at, "an effect in model/effect.jsonl")?;
                    }
                    StandsFor::Obligation(ob) => {
                        let at = at(&format!("nodes[{index}].obligation"));
                        let what = "an obligation in model/obligation.jsonl";
                        resolve(&self.obligations, ob, at, what)?;
                    }
                    StandsFor::Starts(entry) => {
                        let at = at(&format!("nodes[{index}].starts"));
                        let found = self.started.contains(&(entity.clone(), entry));
                        let what = "an entry a required port of the same entity is on, in \
                                    model/port.jsonl";
                        require(found, entry, at, what)?;
                    }
                    StandsFor::Site(_) => {}
                }
                for predicate in &node.decides {
                    let at = at(&format!("nodes[{index}].decides"));
                    let what = "a predicate in model/predicate.jsonl";
                    resolve(&self.predicates, predicate, at, what)?;
                }
            }
            let own: BTreeSet<&Id> = behavior.nodes.iter().map(|node| &node.id).collect();
            for (index, edge) in behavior.edges.iter().enumerate() {
                for (end, node) in [("from", &edge.from), ("to", &edge.to)] {
                    if let Some(node) = node {
                        let at = at(&format!("edges[{index}].{end}"));
                        resolve(&own, node, at, "a node of this behavior")?;
                    }
                }
            }
        }
        Ok(())
    }

    fn check_predicates(&self, predicates: &[Predicate]) -> Result<(), LoadError> {
        for (line, predicate) in numbered(predicates) {
            let at = |field| (PREDICATE, line, field);
            let (known, id, at, what) = match &predicate.from {
                PredicateFrom::Obligation(ob) => (
                    &self.obligations,
                    ob,
                    at("from.obligation"),
                    "an obligation in model/obligation.jsonl",
                ),
                PredicateFrom::Filter { effect, .. } => (
                    &self.effects,
                    effect,
                    at("from.filter.effect"),
                    "an effect in model/effect.jsonl",
                ),
                PredicateFrom::Raises { node, .. } => (
                    &self.nodes,
                    node,
                    at("from.raises.node"),
                    "a node in model/behavior.jsonl",
                ),
                PredicateFrom::Turns(node) => (
                    &self.nodes,
                    node,
                    at("from.turns"),
                    "a node in model/behavior.jsonl",
                ),
            };
            resolve(known, id, at, what)?;
        }
        Ok(())
    }

    /// The stores, their state variables and each variable's machine.
    fn check_state(&self, records: &Records) -> Result<(), LoadError> {
        for (line, store) in numbered(&records.stores) {
            let at = (STORE, line, "stored");
            let what = "a stored class in model/stored.jsonl";
            resolve(&self.classes, &store.stored, at, what)?;
        }
        for (line, var) in numbered(&records.state_vars) {
            let at = (STATE_VAR, line, "field");
            resolve(&self.fields, &var.field, at, "a field in model/field.jsonl")?;
            let under = (var.id.parent()).is_some_and(|store| self.stores.contains(&store));
            let at = (STATE_VAR, line, "id");
            require(under, &var.id, at, "under a store in model/store.jsonl")?;
        }
        for (line, machine) in numbered(&records.machines) {
            let under = (machine.id.parent()).is_some_and(|var| self.vars.contains(&var));
            let at = (MACHINE, line, "id");
            let what = "under a state variable in model/state_var.jsonl";
            require(under, &machine.id, at, what)?;
        }
        Ok(())
    }
}

impl Records {
    /// The step models READ COMMITTED only.
    fn check_isolation(&self) -> Result<(), LoadError> {
        let settings: BTreeMap<&Id, &Setting> = (self.settings.iter())
            .map(|setting| (&setting.id, setting))
            .collect();
        for (line, step) in numbered(&self.moves) {
            for evidence in &step.evidence {
                if let Evidence::Isolation { level, from, .. } = evidence
                    && *level != IsolationLevel::ReadCommitted
                {
                    let at = (MOVE, line, "evidence");
                    let by = match from {
                        IsolationFrom::Setting(id) => {
                            let Some(setting) = settings.get(id) else {
                                return Err(dangling(id, at, "a setting in model/setting.jsonl"));
                            };
                            format!("set by `{} = {}` (`{id}`)", setting.name, setting.value)
                        }
                        IsolationFrom::Default(rule) => format!("by default (rule `{rule}`)"),
                    };
                    let problem = format!(
                        "the move `{}` runs at isolation level {}, {by}, and mentalvm models \
                         read-committed only",
                        step.id,
                        level.word()
                    );
                    return Err(LoadError {
                        fix: "set the isolation level to READ COMMITTED, then run `mentalc build`"
                            .to_owned(),
                        ..refusal(MOVE, Some(line), Some("evidence".to_owned()), problem)
                    });
                }
            }
        }
        Ok(())
    }

    /// The ladder, refusing a reference it holds that does not resolve, a
    /// class under no level of its kind, a level whose ID names another
    /// kind, support off the move level, a goal's or outcome's children out
    /// of order, and a move a path from its behavior's start reaches that
    /// neither an activation class nor the support list names.
    fn ladder(&self) -> Result<Ladder, LoadError> {
        let flows = self.flows()?;
        let (kinds, support) = self.levels()?;
        let named = self.check_classes(&flows)?;
        for (behavior, moves) in flows.values() {
            let reached = reachable(behavior, None);
            let left_out = (moves.iter()).find(|step| {
                reached.contains(&step.closes)
                    && !named.contains(&step.id)
                    && !support.contains(&step.id)
            });
            if let Some(step) = left_out {
                let problem = format!(
                    "the move `{}` closes at a node a path from its behavior's start reaches, \
                     and neither an activation class in model/step_class.jsonl nor the move \
                     level's support names it",
                    step.id
                );
                let move_level = (numbered(&self.levels))
                    .find(|(_, level)| level.kind == LevelKind::Move)
                    .map(|(line, _)| line);
                let field = Some("support".to_owned());
                return Err(refusal(LEVEL, move_level, field, problem));
            }
        }
        let move_changes = (flows.values())
            .flat_map(|(behavior, moves)| {
                (moves.iter()).map(|step| {
                    let changes = move_changes(&step.nodes, behavior, &self.machines);
                    (step.id.clone(), changes)
                })
            })
            .collect();
        Ok(Ladder {
            kinds,
            classes: self.step_classes.clone(),
            flows,
            support,
            move_changes,
        })
    }

    /// Each provided port's behavior and its moves, refusing a move under
    /// no behavior or closing at no node of its own.
    fn flows(&self) -> Result<BTreeMap<Id, (Behavior, Vec<Move>)>, LoadError> {
        let mut flows: BTreeMap<Id, (Behavior, Vec<Move>)> = (self.behaviors.iter())
            .map(|behavior| (behavior.port.clone(), (behavior.clone(), Vec::new())))
            .collect();
        let ports: BTreeMap<&Id, &Id> = (self.behaviors.iter())
            .map(|behavior| (&behavior.id, &behavior.port))
            .collect();
        for (line, step) in numbered(&self.moves) {
            let port = step
                .id
                .parent()
                .and_then(|behavior| ports.get(&behavior).copied());
            let Some(port) = port else {
                let what = "under a behavior in model/behavior.jsonl";
                return Err(dangling(&step.id, (MOVE, line, "id"), what));
            };
            let (behavior, moves) = flows
                .get_mut(port)
                .expect("each behavior's port has a flow");
            let found = behavior.nodes.iter().any(|node| node.id == step.closes);
            let at = (MOVE, line, "closes");
            require(found, &step.closes, at, "a node of its behavior")?;
            moves.push(step.clone());
        }
        Ok(flows)
    }

    /// The kinds of the levels and the move level's support, refusing a
    /// level whose ID names another kind, support off the move level, and
    /// support that names no move.
    fn levels(&self) -> Result<(BTreeSet<LevelKind>, BTreeSet<Id>), LoadError> {
        let moves: BTreeSet<&Id> = self.moves.iter().map(|step| &step.id).collect();
        let mut kinds = BTreeSet::new();
        let mut support = BTreeSet::new();
        for (line, level) in numbered(&self.levels) {
            let word = serde_json::to_value(level.kind).expect("a level's kind is written");
            let word = word
                .as_str()
                .expect("a level's kind is written as its name");
            let named = (level.id.as_str().rsplit_once('/'))
                .and_then(|(_, own)| own.strip_prefix("level:"));
            if named != Some(word) {
                let problem = format!("the level `{}` has the kind `{word}`", level.id);
                return Err(refusal(LEVEL, Some(line), Some("kind".to_owned()), problem));
            }
            if level.kind != LevelKind::Move && !level.support.is_empty() {
                let problem = format!(
                    "the {word} level `{}` lists support, which only the move level has",
                    level.id
                );
                return Err(refusal(
                    LEVEL,
                    Some(line),
                    Some("support".to_owned()),
                    problem,
                ));
            }
            for entry in &level.support {
                let at = (LEVEL, line, "support");
                resolve(&moves, entry, at, "a move in model/move.jsonl")?;
            }
            kinds.insert(level.kind);
            support.extend(level.support.iter().cloned());
        }
        Ok((kinds, support))
    }

    /// The moves the activation classes name, refusing a class under no
    /// level of its kind, a class whose subject or child does not resolve,
    /// and a goal's or outcome's children out of order.
    fn check_classes<'a>(
        &'a self,
        flows: &'a BTreeMap<Id, (Behavior, Vec<Move>)>,
    ) -> Result<BTreeSet<&'a Id>, LoadError> {
        let actors: BTreeMap<&Id, &BTreeSet<Id>> = (self.entities.iter())
            .filter_map(|entity| match &entity.kind {
                EntityKind::Actor { drives } => Some((&entity.id, drives)),
                _ => None,
            })
            .collect();
        let vars: BTreeSet<&Id> = self.state_vars.iter().map(|var| &var.id).collect();
        let levels: BTreeMap<&Id, LevelKind> = (self.levels.iter())
            .map(|level| (&level.id, level.kind))
            .collect();
        let of_kind = |kind: fn(&ClassOn) -> bool| -> BTreeSet<&Id> {
            (self.step_classes.iter())
                .filter(|class| kind(&class.on))
                .map(|class| &class.id)
                .collect()
        };
        let activations = of_kind(|on| matches!(on, ClassOn::Activation { .. }));
        let goals = of_kind(|on| matches!(on, ClassOn::Goal { .. }));
        let mut named: BTreeSet<&Id> = BTreeSet::new();
        for (line, class) in numbered(&self.step_classes) {
            let at = |field: &str| (STEP_CLASS, line, field.to_owned());
            let kind = match class.on {
                ClassOn::Activation { .. } => LevelKind::Activation,
                ClassOn::Goal { .. } => LevelKind::Goal,
                ClassOn::Outcome { .. } => LevelKind::Outcome,
            };
            let found = (class.id.parent()).is_some_and(|level| levels.get(&level) == Some(&kind));
            let what = "a class under a level of its kind in model/level.jsonl";
            require(found, &class.id, at("id"), what)?;
            let (children, what): (BTreeSet<&Id>, _) = match &class.on {
                ClassOn::Activation { port } => {
                    let Some((_, moves)) = flows.get(port) else {
                        let what = "a port with a behavior in model/behavior.jsonl";
                        return Err(dangling(port, at("on.activation.port"), what));
                    };
                    named.extend(&class.children);
                    let moves = moves.iter().map(|step| &step.id).collect();
                    (moves, "a move of the class's port in model/move.jsonl")
                }
                ClassOn::Goal { actor, port } => {
                    let Some(drives) = actors.get(actor) else {
                        let what = "an actor in model/entity.jsonl";
                        return Err(dangling(actor, at("on.goal.actor"), what));
                    };
                    let what = "a port the actor drives in model/entity.jsonl";
                    require(drives.contains(port), port, at("on.goal.port"), what)?;
                    let what = "an activation class in model/step_class.jsonl";
                    (activations.clone(), what)
                }
                ClassOn::Outcome { var, .. } => {
                    let what = "a state variable in model/state_var.jsonl";
                    resolve(&vars, var, at("on.outcome.var"), what)?;
                    (goals.clone(), "a goal class in model/step_class.jsonl")
                }
            };
            for child in &class.children {
                resolve(&children, child, at("children"), what)?;
            }
            let in_closing_order = matches!(class.on, ClassOn::Activation { .. });
            if !in_closing_order && !class.children.is_sorted_by(|one, next| one < next) {
                let problem = format!(
                    "the children of `{}` are out of order or list one class twice, and \
                     `mentalc` writes them sorted",
                    class.id
                );
                return Err(refusal(
                    STEP_CLASS,
                    Some(line),
                    Some("children".to_owned()),
                    problem,
                ));
            }
        }
        Ok(named)
    }

    /// Indexes the checked records as the step and the ladder read them,
    /// refusing what they cannot follow to exactly one target.
    fn program(&self) -> Result<Program, LoadError> {
        let index = Index::of(self);
        let mut flows = BTreeMap::new();
        for (line, behavior) in numbered(&self.behaviors) {
            let flow = index.flow(line, behavior)?;
            if flows.insert(behavior.port.clone(), flow).is_some() {
                let problem = format!(
                    "`{}` has a second behavior, and the step runs one per port",
                    behavior.port
                );
                return Err(refusal(
                    BEHAVIOR,
                    Some(line),
                    Some("port".to_owned()),
                    problem,
                ));
            }
        }
        let mut wires = BTreeMap::new();
        for (line, wire) in numbered(&self.wires) {
            if !flows.contains_key(&wire.to) {
                return Err(no_behavior(&wire.to, (WIRE, line, "to")));
            }
            if wires.insert(wire.from.clone(), wire.clone()).is_some() {
                let problem = format!(
                    "`{}` has a second wire, and a message it sends must have one receiver",
                    wire.from
                );
                return Err(refusal(WIRE, Some(line), Some("from".to_owned()), problem));
            }
        }
        let mut actors = BTreeMap::new();
        for (line, entity) in numbered(&self.entities) {
            if let EntityKind::Actor { drives } = &entity.kind {
                if let Some(port) = drives.iter().find(|port| !flows.contains_key(*port)) {
                    return Err(no_behavior(port, (ENTITY, line, "kind.actor.drives")));
                }
                let Some(kind) = ActorKind::of(&entity.id) else {
                    let problem = format!(
                        "`{}` is not an actor `mentalvm` knows: it ends in `actor:client`, `actor:operator` or `actor:clock`",
                        entity.id
                    );
                    return Err(refusal(ENTITY, Some(line), Some("id".to_owned()), problem));
                };
                actors.insert(entity.id.clone(), (kind, drives.clone()));
            }
        }
        let mut legal: BTreeMap<Id, BTreeSet<_>> = BTreeMap::new();
        for machine in &self.machines {
            let var = (machine.id.parent()).expect("load checked each machine is under a variable");
            let pairs =
                (machine.transitions.iter()).map(|step| (step.from.clone(), step.to.clone()));
            legal.entry(var).or_default().extend(pairs);
        }
        Ok(Program {
            flows,
            wires,
            actors,
            legal,
            ladder: self.ladder()?,
        })
    }
}

fn no_behavior(port: &Id, at: At<&str>) -> LoadError {
    let what = "a port with a behavior in model/behavior.jsonl, which the step needs to run what \
                reaches it";
    dangling(port, at, what)
}

/// The checked records, by what the step looks them up by.
struct Index<'a> {
    effects: BTreeMap<&'a Id, (usize, &'a Effect)>,
    predicates: BTreeMap<&'a Id, (usize, &'a Predicate)>,
    obligations: BTreeMap<&'a Id, &'a Obligation>,
    /// Each store, by the class it stores.
    stores: BTreeMap<&'a Definition, &'a Id>,
    /// Each state variable, by its field's class and name.
    vars: BTreeMap<(&'a Definition, &'a str), &'a Id>,
    /// Each required port on an entry, by its entity and the entry.
    sends: BTreeMap<(Option<Id>, &'a Id), &'a Id>,
}

impl<'a> Index<'a> {
    fn of(records: &'a Records) -> Index<'a> {
        let classes: BTreeMap<&Id, &Definition> = (records.stored.iter())
            .map(|stored| (&stored.id, &stored.class))
            .collect();
        let fields: BTreeMap<&Id, &Field> = (records.fields.iter())
            .map(|field| (&field.id, field))
            .collect();
        Index {
            effects: (numbered(&records.effects))
                .map(|(line, effect)| (&effect.id, (line, effect)))
                .collect(),
            predicates: (numbered(&records.predicates))
                .map(|(line, predicate)| (&predicate.id, (line, predicate)))
                .collect(),
            obligations: (records.obligations.iter())
                .map(|ob| (&ob.id, ob))
                .collect(),
            stores: (records.stores.iter())
                .map(|store| (classes[&store.stored], &store.id))
                .collect(),
            vars: (records.state_vars.iter())
                .map(|var| {
                    let field = fields[&var.field];
                    ((&field.owner, field.name.as_str()), &var.id)
                })
                .collect(),
            sends: (records.ports.iter())
                .filter_map(|port| match &port.kind {
                    PortKind::Required {
                        on: PortOn::Entry(entry),
                        ..
                    } => Some(((port.id.parent(), entry), &port.id)),
                    PortKind::Required { .. } | PortKind::Provided { .. } => None,
                })
                .collect(),
        }
    }

    fn flow(&self, line: usize, behavior: &Behavior) -> Result<Flow, LoadError> {
        let mut edges: BTreeMap<Option<Id>, Vec<_>> = BTreeMap::new();
        for edge in &behavior.edges {
            let way = (edge.when.clone(), edge.to.clone());
            edges.entry(edge.from.clone()).or_default().push(way);
        }
        let entity = behavior.port.parent();
        let mut nodes = BTreeMap::new();
        for (index, node) in behavior.nodes.iter().enumerate() {
            let at = |field: &str| (BEHAVIOR, line, format!("nodes[{index}].{field}"));
            let too_many = |what: &str, decides: usize, follows: &str| {
                let problem = format!(
                    "the {what} `{}` decides {decides} predicates besides `raises` ones, and \
                     the step follows {follows}",
                    node.id
                );
                let (file, line, field) = at("decides");
                refusal(file, Some(line), Some(field), problem)
            };
            let mut raises = BTreeSet::new();
            let mut decides = Vec::new();
            for predicate in &node.decides {
                let (line, record) = self.predicates[predicate];
                match &record.from {
                    PredicateFrom::Raises { exception, .. } => {
                        raises.insert(exception.clone());
                    }
                    PredicateFrom::Obligation(_)
                    | PredicateFrom::Filter { .. }
                    | PredicateFrom::Turns(_) => {
                        decides.push((predicate.clone(), self.decision(record, line)?));
                    }
                }
            }
            let does = match (&node.stands_for, node.kind) {
                (StandsFor::Starts(entry), _) => Does::Send {
                    port: Some(
                        (*(self.sends.get(&(entity.clone(), entry))).expect(
                            "load checked a required port of the entity is on each started entry",
                        ))
                        .clone(),
                    ),
                },
                (StandsFor::Effect(effect), kind) => {
                    let (effect_line, effect) = self.effects[effect];
                    self.effect(
                        kind,
                        effect,
                        effect_line,
                        entity.as_ref(),
                        decides,
                        at("effect"),
                    )?
                }
                (StandsFor::Obligation(_), NodeKind::Condition) => {
                    let [(predicate, decision)] = <[_; 1]>::try_from(decides)
                        .map_err(|decides| too_many("condition", decides.len(), "exactly one"))?;
                    Does::Condition {
                        predicate,
                        decision,
                    }
                }
                (StandsFor::Obligation(_), NodeKind::Loop) => {
                    if decides.len() > 1 {
                        return Err(too_many("loop", decides.len(), "at most one"));
                    }
                    let body = body(&edges, &node.id);
                    let inside =
                        || (behavior.nodes.iter()).filter(|inner| body.contains(&inner.id));
                    Does::Loop {
                        per_row: inside()
                            .any(|inner| matches!(inner.kind, NodeKind::Write | NodeKind::Send)),
                        turns: decides.into_iter().next().map(|(predicate, _)| predicate),
                        forget: inside()
                            .flat_map(|inner| inner.decides.iter().cloned())
                            .collect(),
                    }
                }
                (StandsFor::Obligation(_), NodeKind::Exit) => Does::Exit,
                (StandsFor::Obligation(_) | StandsFor::Site(_), _) => Does::Pass,
            };
            nodes.insert(node.id.clone(), Node { does, raises });
        }
        let flow = Flow { nodes, edges };
        followable(line, behavior, &flow)?;
        Ok(flow)
    }

    /// What an effect's node does, by the node's kind and what the effect
    /// touches; `decides` holds its filters' predicates.
    fn effect(
        &self,
        kind: NodeKind,
        effect: &Effect,
        line: usize,
        entity: Option<&Id>,
        decides: Vec<(Id, Decision)>,
        at: At<String>,
    ) -> Result<Does, LoadError> {
        let store = |class: &Definition| {
            (self.stores.get(class).map(|store| (*store).clone())).ok_or_else(|| {
                let problem = format!(
                    "`{}.{}` is not the class of a store in model/store.jsonl",
                    class.module, class.name
                );
                refusal(
                    EFFECT,
                    Some(line),
                    Some("on.store.class".to_owned()),
                    problem,
                )
            })
        };
        Ok(match (kind, &effect.on) {
            (NodeKind::Flush, _) => Does::Flush,
            (NodeKind::Read, Some(Touched::Store { class, .. })) => Does::Read {
                store: store(class)?,
                by_key: effect.filters.is_empty() && effect.rows != Some(Rows::Many),
                filters: decides,
                lock: effect.lock,
            },
            (NodeKind::Write, Some(Touched::Store { class, field })) => {
                let var = |name: &str| self.vars.get(&(class, name)).map(|var| (*var).clone());
                Does::Write {
                    store: store(class)?,
                    var: field.as_deref().and_then(var),
                    values: effect.values.iter().cloned().collect(),
                    insert: (effect.insert.as_ref()).map(|insert| {
                        (insert.values.iter())
                            .filter_map(|given| Some((var(&given.field)?, given.value.clone())))
                            .collect()
                    }),
                    effect: effect.id.clone(),
                }
            }
            (NodeKind::Send, Some(Touched::Entry(entry))) => {
                let Some(port) = self.sends.get(&(entity.cloned(), entry)) else {
                    let what = "an entry a required port of the behavior's entity is on, in \
                                model/port.jsonl";
                    return Err(dangling(entry, at, what));
                };
                Does::Send {
                    port: Some((*port).clone()),
                }
            }
            (NodeKind::Send, Some(Touched::Named(_))) => Does::Send { port: None },
            (NodeKind::Request, _)
            | (
                NodeKind::Read | NodeKind::Write | NodeKind::Send,
                Some(Touched::Config(_) | Touched::Named(_)),
            ) => Does::Call,
            (NodeKind::Read | NodeKind::Write | NodeKind::Send, _) => {
                let problem = format!(
                    "the effect `{}` stands for a {} node, which the step runs only on a store \
                     (a read or write), an entry or a named target (a send), a setting or a \
                     named target (an outside call)",
                    effect.id,
                    format!("{kind:?}").to_lowercase()
                );
                return Err(refusal(EFFECT, Some(line), Some("on".to_owned()), problem));
            }
            (
                NodeKind::Clock
                | NodeKind::Random
                | NodeKind::Call
                | NodeKind::Condition
                | NodeKind::Loop
                | NodeKind::Handler
                | NodeKind::Exit,
                _,
            ) => Does::Pass,
        })
    }

    /// How the step decides a predicate other than a `raises` one: by its
    /// comparison when that names a tracked field the step can evaluate,
    /// and else as a `data` choice.
    fn decision(&self, predicate: &Predicate, line: usize) -> Result<Decision, LoadError> {
        let compares: Option<&Comparison> = match &predicate.from {
            PredicateFrom::Obligation(ob) => self.obligations[ob].compares.as_ref(),
            PredicateFrom::Filter { effect, text } => {
                let (_, effect) = self.effects[effect];
                let Some(filter) = effect.filters.iter().find(|filter| filter.text == *text) else {
                    let problem = format!(
                        "`{text}` is not one of the filters of `{}` in model/effect.jsonl",
                        effect.id
                    );
                    let field = Some("from.filter.text".to_owned());
                    return Err(refusal(PREDICATE, Some(line), field, problem));
                };
                filter.compares.as_ref()
            }
            PredicateFrom::Turns(_) | PredicateFrom::Raises { .. } => None,
        };
        let Some(comparison) = compares else {
            return Ok(Decision::Choose);
        };
        let var = self
            .vars
            .get(&(&comparison.store.class, comparison.store.field.as_str()));
        let inside = match comparison.op {
            Some(Operator::Eq | Operator::In) => true,
            Some(Operator::Ne | Operator::NotIn) => false,
            _ => return Ok(Decision::Choose),
        };
        Ok(match var {
            Some(var) if !comparison.values.is_empty() => Decision::Evaluate {
                var: (*var).clone(),
                values: comparison.values.clone(),
                inside,
            },
            _ => Decision::Choose,
        })
    }
}

/// Refuses a flow the step cannot follow: one not entered by exactly one
/// plain edge, or with a node that raises off a schedule point or leaves by
/// other edges than the step leaves it by.
fn followable(line: usize, behavior: &Behavior, flow: &Flow) -> Result<(), LoadError> {
    if !matches!(flow.edges.get(&None).map(Vec::as_slice), Some([(None, _)])) {
        let problem = format!(
            "the behavior `{}` is not entered by exactly one plain edge, which the step enters \
             it by",
            behavior.id
        );
        let field = Some("edges".to_owned());
        return Err(refusal(BEHAVIOR, Some(line), field, problem));
    }
    for (index, id) in behavior.nodes.iter().map(|node| &node.id).enumerate() {
        let node = &flow.nodes[id];
        let at = |field: &str, problem: String| {
            let field = Some(format!("nodes[{index}].{field}"));
            refusal(BEHAVIOR, Some(line), field, problem)
        };
        if !node.raises.is_empty() && !node.does.is_schedule_point() {
            let problem = format!(
                "the node `{id}` decides `raises` predicates, and only a schedule point (a store \
                 read, write or flush, a send or an outside call) raises in the step"
            );
            return Err(at("decides", problem));
        }
        let out = flow
            .edges
            .get(&Some(id.clone()))
            .map_or(&[][..], Vec::as_slice);
        if let Err(follows) = follows(node, out) {
            let problem =
                format!("the node `{id}` leaves by edges the step does not follow: {follows}");
            return Err(at("id", problem));
        }
        if let Does::Write {
            store,
            var: Some(var),
            insert: None,
            ..
        } = &node.does
            && !binds(flow, id, store)
        {
            let problem = format!(
                "the write `{id}` changes `{var}`, whose machine the step checks on the row \
                 written, and no read by key, no insert and no loop over held rows before it \
                 gives that row"
            );
            return Err(LoadError {
                fix: "mentalvm checks a write only on a row read by key, inserted, or in a loop \
                      over a query's rows: read the row by key or loop over the rows before \
                      writing it, or report the pattern as one mentalvm should check"
                    .to_owned(),
                ..at("id", problem)
            });
        }
    }
    Ok(())
}

/// Whether the step knows the row `write` writes in `store`: one a read by
/// key of `store` or an insert into it before it took, or one a loop over
/// held rows around it turns on.
fn binds(flow: &Flow, write: &Id, store: &Id) -> bool {
    flow.nodes.iter().any(|(at, node)| match &node.does {
        Does::Read {
            store: taken,
            by_key: true,
            ..
        }
        | Does::Write {
            store: taken,
            insert: Some(_),
            ..
        } => taken == store && ahead(&flow.edges, at, |_| true).contains(write),
        Does::Loop { per_row: true, .. } => body(&flow.edges, at).contains(write),
        _ => false,
    })
}

/// Whether `out`, a node's out-edges, are the ones the step leaves it by,
/// and else which those are.
fn follows(node: &Node, out: &[(Option<EdgeWhen>, Option<Id>)]) -> Result<(), &'static str> {
    let mut ways: Vec<&Option<EdgeWhen>> = out.iter().map(|(when, _)| when).collect();
    ways.sort();
    let (fits, follows) = match &node.does {
        Does::Condition { .. } => (
            ways == [&Some(EdgeWhen::True), &Some(EdgeWhen::False)],
            "a condition leaves by one `true` and one `false` edge",
        ),
        Does::Loop {
            per_row: false,
            turns: None,
            ..
        } => (
            ways == [&Some(EdgeWhen::Iterate)],
            "a loop with no predicate always turns, by one `iterate` edge",
        ),
        Does::Loop { .. } => (
            ways == [&Some(EdgeWhen::Iterate), &Some(EdgeWhen::Done)],
            "a loop leaves by one `iterate` and one `done` edge",
        ),
        Does::Exit => (
            ways == [&None] || ways == [&Some(EdgeWhen::Raise)],
            "an exit leaves by one plain or `raise` edge",
        ),
        Does::Read { .. }
        | Does::Write { .. }
        | Does::Flush
        | Does::Send { .. }
        | Does::Call
        | Does::Pass => {
            let by_raises =
                (node.raises.iter()).map(|exception| Some(EdgeWhen::Raises(exception.clone())));
            let expected: Vec<Option<EdgeWhen>> = std::iter::once(None).chain(by_raises).collect();
            (
                ways.into_iter().eq(expected.iter()),
                "a node leaves by one plain edge, and by one `raises` edge for each exception it \
                 raises",
            )
        }
    };
    if fits { Ok(()) } else { Err(follows) }
}

/// The nodes of a loop's body: those its `iterate` edges lead to that lead
/// back to it.
fn body(edges: &Edges, at: &Id) -> BTreeSet<Id> {
    let ahead = ahead(edges, at, |when| *when == Some(EdgeWhen::Iterate));
    let mut back = BTreeSet::from([at.clone()]);
    while let Some(node) = (ahead.iter())
        .find(|node| !back.contains(*node) && next(edges, node).any(|to| back.contains(&to)))
        .cloned()
    {
        back.insert(node);
    }
    back.remove(at);
    back
}

/// The nodes the edges out of `at` whose `when` passes `take` lead to, on
/// paths that do not come back through `at`.
fn ahead(edges: &Edges, at: &Id, take: impl Fn(&Option<EdgeWhen>) -> bool) -> BTreeSet<Id> {
    let mut ahead = BTreeSet::new();
    let mut todo: Vec<Id> = (edges.get(&Some(at.clone())).into_iter().flatten())
        .filter(|(when, _)| take(when))
        .filter_map(|(_, to)| to.clone())
        .collect();
    while let Some(node) = todo.pop() {
        if node != *at && ahead.insert(node.clone()) {
            todo.extend(next(edges, &node));
        }
    }
    ahead
}

/// The nodes the edges out of `from` enter.
fn next<'a>(edges: &'a Edges, from: &Id) -> impl Iterator<Item = Id> + 'a {
    (edges.get(&Some(from.clone())).into_iter().flatten()).filter_map(|(_, to)| to.clone())
}

/// Where a refusal points: the file, the line and the field.
type At<F> = (&'static str, usize, F);

/// Each record with its line number.
fn numbered<T>(records: &[T]) -> impl Iterator<Item = (usize, &T)> {
    records
        .iter()
        .enumerate()
        .map(|(index, record)| (index + 1, record))
}

fn resolve<F: Into<String>>(
    known: &BTreeSet<&Id>,
    id: &Id,
    at: At<F>,
    what: &str,
) -> Result<(), LoadError> {
    require(known.contains(id), id, at, what)
}

fn require<F: Into<String>>(found: bool, id: &Id, at: At<F>, what: &str) -> Result<(), LoadError> {
    if found {
        Ok(())
    } else {
        Err(dangling(id, at, what))
    }
}

fn dangling<F: Into<String>>(id: &Id, (file, line, field): At<F>, what: &str) -> LoadError {
    let problem = format!("`{id}` is not {what}");
    refusal(file, Some(line), Some(field.into()), problem)
}

/// A refusal whose fix is to build the model again.
fn refusal(file: &str, line: Option<usize>, field: Option<String>, problem: String) -> LoadError {
    LoadError {
        file: file.to_owned(),
        line,
        field,
        problem,
        fix: REBUILD.to_owned(),
    }
}

/// A build that stopped at an error left a model it did not finish.
fn refuse_build_errors(diagnostics: &[Diagnostic]) -> Result<(), LoadError> {
    let first_error =
        numbered(diagnostics).find(|(_, diagnostic)| diagnostic.code.severity() == Severity::Error);
    let Some((line, error)) = first_error else {
        return Ok(());
    };
    let code = serde_json::to_value(error.code).expect("a code is written as a string");
    let code = code.as_str().expect("a code is written as its name");
    let problem = format!("the build reported the error `{code}`: {}", error.message);
    Err(LoadError {
        fix: "fix the errors `mentalc build` reports first, then run it again".to_owned(),
        ..refusal(DIAGNOSTICS, Some(line), Some("code".to_owned()), problem)
    })
}

fn check_format(text: &str) -> Result<(), LoadError> {
    jsonl::read_format(text).map_err(|error| match error {
        FormatError::NotAFormatFile => refusal(
            FORMAT,
            None,
            None,
            "the file does not name a format version".to_owned(),
        ),
        FormatError::Version { found } => {
            let problem = format!(
                "the model is in format version {found}, and mentalvm reads version \
                 {FORMAT_VERSION}"
            );
            let error = refusal(FORMAT, Some(1), Some("version".to_owned()), problem);
            if found > FORMAT_VERSION {
                LoadError {
                    fix: "build `mentalvm` from the same checkout as `mentalc`, which wrote the \
                          newer format"
                        .to_owned(),
                    ..error
                }
            } else {
                error
            }
        }
    })
}

fn text<'a>(files: &'a ModelFiles, file: &str) -> Result<&'a str, LoadError> {
    (files.0.get(file).map(String::as_str))
        .ok_or_else(|| refusal(file, None, None, "the file is missing".to_owned()))
}

fn read<T: DeserializeOwned + Serialize + Ord>(
    files: &ModelFiles,
    file: &str,
) -> Result<Vec<T>, LoadError> {
    jsonl::read(text(files, file)?).map_err(|error| {
        let problem = match error.reason {
            ReadReason::NoFinalNewline => {
                "the line is cut off: the file does not end with a newline".to_owned()
            }
            ReadReason::Invalid { column, message } => format!("column {column}: {message}"),
            ReadReason::NotCanonical { column } => format!(
                "column {column}: the line differs here from how `mentalc` writes the record"
            ),
            ReadReason::Unsorted => "the record sorts before the one above it".to_owned(),
        };
        refusal(file, Some(error.line), None, problem)
    })
}

#[cfg(test)]
pub(crate) mod tests;
