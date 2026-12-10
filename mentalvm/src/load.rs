//! The boundary: reads the files `mentalc build` wrote into a checked
//! [`Program`], and refuses a model `mentalvm` cannot run, naming the file,
//! the line and the field, and saying how to proceed.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use mental_model::jsonl::{self, FORMAT_VERSION, FormatError, ReadReason};
use mental_model::{
    Behavior, Diagnostic, Effect, Entity, EntityKind, Evidence, Field, Id, IsolationFrom,
    IsolationLevel, Machine, Move, Obligation, Port, PortKind, PortOn, Predicate, PredicateFrom,
    Setting, Severity, StandsFor, StateVar, Store, Stored, Wire,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

const DIAGNOSTICS: &str = "diagnostics.jsonl";
const FORMAT: &str = "model/format.json";
const BEHAVIOR: &str = "model/behavior.jsonl";
const EFFECT: &str = "model/effect.jsonl";
const ENTITY: &str = "model/entity.jsonl";
const FIELD: &str = "model/field.jsonl";
const MACHINE: &str = "model/machine.jsonl";
const MOVE: &str = "model/move.jsonl";
const OBLIGATION: &str = "model/obligation.jsonl";
const PORT: &str = "model/port.jsonl";
const PREDICATE: &str = "model/predicate.jsonl";
const SETTING: &str = "model/setting.jsonl";
const STATE_VAR: &str = "model/state_var.jsonl";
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
    MACHINE,
    MOVE,
    OBLIGATION,
    PORT,
    PREDICATE,
    SETTING,
    STATE_VAR,
    STORE,
    STORED,
    WIRE,
];

const REBUILD: &str = "run `mentalc build` to write the model again";

/// The text of a build's files, by their path under `.mental/`, as named in
/// [`FILES`].
pub struct ModelFiles(pub BTreeMap<String, String>);

/// A model [`load`] checked: every reference it follows resolves, the build
/// reported no error, and every transaction runs at READ COMMITTED.
#[derive(Debug)]
#[non_exhaustive]
pub struct Program;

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
/// error the build reported, a reference that does not resolve, or an
/// isolation level other than READ COMMITTED.
pub fn load(files: &ModelFiles) -> Result<Program, LoadError> {
    refuse_build_errors(&read(files, DIAGNOSTICS)?)?;
    check_format(text(files, FORMAT)?)?;
    let records = Records {
        behaviors: read(files, BEHAVIOR)?,
        effects: read(files, EFFECT)?,
        entities: read(files, ENTITY)?,
        fields: read(files, FIELD)?,
        machines: read(files, MACHINE)?,
        moves: read(files, MOVE)?,
        obligations: read(files, OBLIGATION)?,
        ports: read(files, PORT)?,
        predicates: read(files, PREDICATE)?,
        settings: read(files, SETTING)?,
        state_vars: read(files, STATE_VAR)?,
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
    Ok(Program)
}

struct Records {
    behaviors: Vec<Behavior>,
    effects: Vec<Effect>,
    entities: Vec<Entity>,
    fields: Vec<Field>,
    machines: Vec<Machine>,
    moves: Vec<Move>,
    obligations: Vec<Obligation>,
    ports: Vec<Port>,
    predicates: Vec<Predicate>,
    settings: Vec<Setting>,
    state_vars: Vec<StateVar>,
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
    let Some((line, error)) =
        numbered(diagnostics).find(|(_, diagnostic)| diagnostic.code.severity() == Severity::Error)
    else {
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
mod tests;
