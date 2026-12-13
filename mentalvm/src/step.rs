//! The step: the choices a configuration enables, and what firing one does.
//! Pure: nothing here reads a file, the clock, the environment or chance.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use mental_model::{Delivery, EdgeWhen, External, Id, TransitionFrom, Written};
use serde::{Deserialize, Serialize};

use crate::load::{Decision, Does, Flow, Program};
use crate::trace::{Event, Step, names, value};

/// An activation, named causally: the port it runs and the message that
/// started it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActivationId {
    pub port: Id,
    pub message: MessageId,
}

/// A message, named causally: who sent it, from which node (an actor's: the
/// port it drives), and the how-manyth such send it is; `copy` counts its
/// redeliveries, 0 for the message as sent.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MessageId {
    pub from: Sender,
    pub node: Id,
    pub occurrence: u32,
    pub copy: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Sender {
    Actor(Id),
    Activation(Box<ActivationId>),
}

/// A step of an activation: the how-manyth time a move or a pick ran it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepId {
    pub activation: ActivationId,
    pub index: u32,
}

/// A row, named by the step that inserted it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct RowId(pub StepId);

/// A row's state variables and their values; a variable it lacks has no
/// value the model knows.
pub type Row = BTreeMap<Id, Written>;

/// Everything a run has done so far.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Config {
    /// Each store's committed rows.
    pub(crate) stores: BTreeMap<Id, BTreeMap<RowId, Row>>,
    pub(crate) activations: BTreeMap<ActivationId, Arc<Activation>>,
    /// One per wire, by the required port it leaves.
    pub(crate) channels: BTreeMap<Id, Channel>,
    pub(crate) budgets: Budgets,
    /// The activation the last `sched` choice ran, while it lives.
    pub(crate) last: Option<ActivationId>,
    /// Each locked row's holder.
    pub(crate) locks: BTreeMap<RowId, ActivationId>,
}

/// A wire's messages, each with the row it carries: queued until delivered,
/// then held until the activation it started ends.
#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Channel {
    pub(crate) queued: BTreeMap<MessageId, Option<RowId>>,
    pub(crate) held: BTreeMap<MessageId, Option<RowId>>,
}

/// What the run has used of what search bounds.
#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Budgets {
    /// Each actor's sends.
    pub(crate) sends: BTreeMap<Id, u32>,
    /// Each message's redeliveries, by the message as sent.
    pub(crate) copies: BTreeMap<MessageId, u32>,
    pub(crate) preemptions: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Activation {
    /// The required port whose channel holds its message; `None` for an
    /// actor's.
    wire: Option<Id>,
    node: Id,
    /// The row it last touched, which a send carries.
    row: Option<RowId>,
    /// The rows its last read held.
    held: Vec<RowId>,
    /// What it read of each row, with its own pending writes.
    view: BTreeMap<RowId, Row>,
    /// Its writes since its last flush, by row.
    pending: BTreeMap<RowId, Pending>,
    /// The `data` predicates decided so far, but for a read's filters.
    decided: BTreeMap<Id, bool>,
    /// The `data` filters of a read decided so far, by the row each is for.
    filtered: BTreeMap<Id, BTreeMap<RowId, bool>>,
    /// The value a `data` choice gave the write it is at.
    chosen: Option<Written>,
    /// The `env` answer for the node it is at, decided before it runs.
    answer: Option<Answer>,
    /// At an outside call, until its answer.
    waiting: bool,
    /// The rows a locked read or a flush still needs, in row order; it waits
    /// for the first while another activation holds it.
    locking: Vec<RowId>,
    /// The turns of each loop so far.
    turns: BTreeMap<Id, u32>,
    /// The rows each per-row loop it is in has still to turn over: the
    /// rows it held as the loop first turned.
    loops: BTreeMap<Id, Vec<RowId>>,
    /// The sends of each send node so far.
    sent: BTreeMap<Id, u32>,
    /// The schedule points it passed.
    steps: u32,
}

impl Activation {
    /// Whether it waits: for an outside call's answer, or for a row's lock
    /// another activation holds.
    fn waits(&self, locks: &BTreeMap<RowId, ActivationId>) -> bool {
        self.waiting || (self.locking.first()).is_some_and(|row| locks.contains_key(row))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Pending {
    store: Id,
    /// Each variable's value (`None`: one the model does not know) and the
    /// effect that writes it.
    writes: BTreeMap<Id, (Option<Written>, Id)>,
}

/// A choice, named by IDs.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Choice {
    Sched(Sched),
    Env(Env),
    /// A predicate's truth (`"true"` or `"false"`), or a write's value.
    Data {
        node: Id,
        activation: ActivationId,
        turn: u32,
        /// The predicate it decides; `None` for a write's value.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        predicate: Option<Id>,
        /// The row a read's filter is decided for.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        row: Option<RowId>,
        value: Written,
    },
    /// Which activation waiting for a free row's lock gets it.
    Pick {
        row: RowId,
        activation: ActivationId,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Sched {
    Move(ActivationId),
    Deliver(MessageId),
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Env {
    Send {
        actor: Id,
        port: Id,
    },
    Redeliver(MessageId),
    /// What an outside call answers, or whether a node that `raises` does.
    Answer {
        activation: ActivationId,
        node: Id,
        answer: Answer,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Answer {
    Return,
    Raise(External),
}

/// What firing a choice gives: the next configuration, or how the run ends.
#[derive(Debug)]
pub enum Fired {
    Next(Config, Step),
    End(Outcome, Step),
}

/// How a run ends.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Outcome {
    ModelGap(Gap),
    Deadlock {
        waiting: BTreeSet<ActivationId>,
    },
    /// A flush of a write whose machine lacks the transition.
    IllegalWrite {
        var: Id,
        from: TransitionFrom,
        to: Option<Written>,
        by: Id,
    },
    /// A behavior that comes back to a node with no choice between.
    ZeroTimeCycle,
    BoundExceeded {
        cap: Cap,
    },
    Normal,
}

/// What the model leaves out that the step needs to go on.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Gap {
    /// A send through a required port no wire leaves.
    Unwired { message: MessageId, port: Id },
    /// A write to a tracked variable while the activation holds no row of
    /// the write's store, so its machine has no row to be checked on.
    Rowless { var: Id, by: Id },
}

/// A hard cap: a run's and search's depth and configurations, and the
/// minimizer's rounds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Cap {
    Depth,
    Configurations,
    Minimize,
}

impl Config {
    /// The most turns a live activation took of one loop that does not turn
    /// once per row: the rows it held bound such a loop already.
    pub(crate) fn most_turns(&self, program: &Program) -> u32 {
        let chosen = |(id, act): (&ActivationId, &Arc<Activation>)| {
            let nodes = &program.flows[&id.port].nodes;
            (act.turns.iter())
                .filter(|(node, _)| matches!(nodes[*node].does, Does::Loop { per_row: false, .. }))
                .map(|(_, turns)| *turns)
                .max()
        };
        self.activations
            .iter()
            .filter_map(chosen)
            .max()
            .unwrap_or(0)
    }
}

/// Nothing has run: every store empty, every channel empty.
#[must_use]
pub fn initial(program: &Program) -> Config {
    Config {
        stores: BTreeMap::new(),
        activations: BTreeMap::new(),
        channels: (program.wires.keys())
            .map(|port| (port.clone(), Channel::default()))
            .collect(),
        budgets: Budgets::default(),
        last: None,
        locks: BTreeMap::new(),
    }
}

/// Every choice `config` offers, sorted and deduplicated, none pruned.
#[must_use]
pub fn enabled(program: &Program, config: &Config) -> Vec<Choice> {
    let mut choices = Vec::new();
    for (actor, (_, ports)) in &program.actors {
        choices.extend(ports.iter().map(|port| {
            let (actor, port) = (actor.clone(), port.clone());
            Choice::Env(Env::Send { actor, port })
        }));
    }
    for (port, channel) in &config.channels {
        choices.extend(
            (channel.queued.keys()).map(|message| Choice::Sched(Sched::Deliver(message.clone()))),
        );
        if program.wires[port].delivery == Delivery::AtLeastOnce {
            choices.extend(
                (channel.held.keys()).map(|message| Choice::Env(Env::Redeliver(message.clone()))),
            );
        }
    }
    for (id, act) in &config.activations {
        if let Some(row) = act.locking.first() {
            if !config.locks.contains_key(row) {
                let (row, activation) = (row.clone(), id.clone());
                choices.push(Choice::Pick { row, activation });
            }
            continue;
        }
        let node = &program.flows[&id.port].nodes[&act.node];
        let answers = act.waiting
            || (act.answer.is_none()
                && !node.raises.is_empty()
                && !matches!(node.does, Does::Call));
        if answers {
            let raises = node
                .raises
                .iter()
                .map(|exception| Answer::Raise(exception.clone()));
            choices.extend(std::iter::once(Answer::Return).chain(raises).map(|answer| {
                let (activation, node) = (id.clone(), act.node.clone());
                Choice::Env(Env::Answer {
                    activation,
                    node,
                    answer,
                })
            }));
        } else if let Some(want) = wanted(act, &node.does, &config.stores) {
            choices.extend(want.values.into_iter().map(|value| Choice::Data {
                node: act.node.clone(),
                activation: id.clone(),
                turn: act.turns.values().sum(),
                predicate: want.predicate.cloned(),
                row: want.row.clone(),
                value,
            }));
        } else {
            choices.push(Choice::Sched(Sched::Move(id.clone())));
        }
    }
    choices.sort();
    choices.dedup();
    choices
}

/// Fires `choice`, which `enabled` offers on `config`.
///
/// # Panics
///
/// When `enabled` does not offer `choice` on `config`.
#[must_use]
pub fn fire(program: &Program, config: &Config, choice: &Choice) -> Fired {
    assert!(
        enabled(program, config).contains(choice),
        "fire runs only a choice `enabled` offers on the configuration"
    );
    let mut firing = Firing {
        program,
        config: config.clone(),
        events: Vec::new(),
    };
    if is_preemption(config, choice) {
        firing.config.budgets.preemptions += 1;
    }
    let (activation, node, result) = firing.fire(choice);
    let stands_at = match &result {
        Ok(()) => (activation.as_ref())
            .and_then(|id| firing.config.activations.get(id))
            .map(|act| act.node.clone()),
        Err(_) => node.clone(),
    };
    let mut step = Step {
        choice: choice.clone(),
        activation,
        node,
        events: firing.events,
        stands_at,
    };
    match result {
        Ok(()) => Fired::Next(firing.config, step),
        Err(outcome) => {
            step.events.push(Event::Outcome((*outcome).clone()));
            Fired::End(*outcome, step)
        }
    }
}

/// Whether `choice` switches away from the activation that ran last while it
/// can still step: a `sched` or `pick` choice of another activation, or a
/// delivery.
///
/// # Panics
///
/// When `config.last` names no activation of `config`, which no
/// configuration `initial` and `fire` give does.
#[must_use]
pub fn is_preemption(config: &Config, choice: &Choice) -> bool {
    let Some(last) = &config.last else {
        return false;
    };
    let current =
        (config.activations.get(last)).expect("`last` names a live activation: its end clears it");
    !current.waits(&config.locks)
        && match choice {
            Choice::Sched(Sched::Move(other))
            | Choice::Pick {
                activation: other, ..
            } => other != last,
            Choice::Sched(Sched::Deliver(_)) => true,
            Choice::Env(_) | Choice::Data { .. } => false,
        }
}

/// What a configuration holds, for a person or an agent to read: rows,
/// activations and messages named as `render` names them over the steps
/// that led to it, and values written as the trace writes them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct View {
    /// Each store's committed rows.
    pub stores: BTreeMap<Id, Vec<RowView>>,
    pub activations: Vec<ActivationView>,
    /// Each wire with a message queued or held, by the required port it
    /// leaves.
    pub channels: BTreeMap<Id, ChannelView>,
    pub locks: Vec<LockView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RowView {
    pub row: String,
    /// The value of each variable the row has one of.
    pub values: BTreeMap<Id, String>,
}

/// A live activation: the port it runs, the node it stands at, its writes
/// since its last flush, and whether it waits for an outside call's answer
/// or a row's lock another activation holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ActivationView {
    pub name: String,
    pub port: Id,
    pub node: Id,
    pub pending: Vec<PendingWrite>,
    pub waiting: bool,
}

/// A write not yet committed; `to` is `?` for a value the model cannot
/// name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PendingWrite {
    pub row: String,
    pub var: Id,
    pub to: String,
}

/// A wire's messages: queued until delivered, then held until the
/// activation each started ends.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ChannelView {
    pub queued: Vec<String>,
    pub held: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LockView {
    pub row: String,
    pub holder: String,
}

/// The view of `config`, which `steps` led to from `initial`.
#[must_use]
pub fn view(steps: &[Step], config: &Config) -> View {
    let mut names = names(steps);
    let mut stores = BTreeMap::new();
    for (store, rows) in &config.stores {
        let rows = (rows.iter())
            .map(|(row, values)| RowView {
                row: names.rows.name(row),
                values: (values.iter())
                    .map(|(var, written)| (var.clone(), value(Some(written)).to_owned()))
                    .collect(),
            })
            .collect();
        stores.insert(store.clone(), rows);
    }
    let mut activations = Vec::new();
    for (id, act) in &config.activations {
        let mut pending = Vec::new();
        for (row, writes) in &act.pending {
            for (var, (to, _)) in &writes.writes {
                pending.push(PendingWrite {
                    row: names.rows.name(row),
                    var: var.clone(),
                    to: value(to.as_ref()).to_owned(),
                });
            }
        }
        activations.push(ActivationView {
            name: names.activations.name(id),
            port: id.port.clone(),
            node: act.node.clone(),
            pending,
            waiting: act.waits(&config.locks),
        });
    }
    let mut channels = BTreeMap::new();
    for (port, channel) in &config.channels {
        if channel.queued.is_empty() && channel.held.is_empty() {
            continue;
        }
        let mut message_names = |messages: &BTreeMap<MessageId, Option<RowId>>| {
            (messages.keys())
                .map(|message| names.messages.name(message))
                .collect()
        };
        let queued = message_names(&channel.queued);
        let held = message_names(&channel.held);
        channels.insert(port.clone(), ChannelView { queued, held });
    }
    let locks = (config.locks.iter())
        .map(|(row, holder)| LockView {
            row: names.rows.name(row),
            holder: names.activations.name(holder),
        })
        .collect();
    View {
        stores,
        activations,
        channels,
        locks,
    }
}

/// The `data` choice an activation waits for at a node: the predicate it
/// decides (`None`: a write's value), the row a read's filter is decided
/// for, and the values it can take. A read waiting for its locks wants
/// none: it decided its filters for the rows it selected before it waited.
struct Want<'a> {
    predicate: Option<&'a Id>,
    row: Option<RowId>,
    values: Vec<Written>,
}

fn wanted<'a>(
    act: &Activation,
    does: &'a Does,
    stores: &BTreeMap<Id, BTreeMap<RowId, Row>>,
) -> Option<Want<'a>> {
    let undecided = |predicate: &&Id| !act.decided.contains_key(*predicate);
    let truths = |predicate: &'a Id, row: Option<RowId>| Want {
        predicate: Some(predicate),
        row,
        values: vec![truth(false), truth(true)],
    };
    match does {
        Does::Read { store, filters, .. } if act.locking.is_empty() => {
            (stores.get(store).into_iter().flatten()).find_map(|(id, row)| {
                Some(truths(
                    filter(act, filters, id, row).err()?,
                    Some(id.clone()),
                ))
            })
        }
        Does::Condition {
            predicate,
            decision: Decision::Choose,
        } => Some(predicate)
            .filter(undecided)
            .map(|predicate| truths(predicate, None)),
        Does::Loop {
            per_row: false,
            turns,
            ..
        } => (turns.as_ref().filter(undecided)).map(|predicate| truths(predicate, None)),
        Does::Write { values, .. } if values.len() > 1 && act.chosen.is_none() => Some(Want {
            predicate: None,
            row: None,
            values: values.clone(),
        }),
        _ => None,
    }
}

/// Whether a read's `filters` hold for a committed row, or else the first
/// `data` filter still to decide for it while none is known not to hold.
fn filter<'a>(
    act: &Activation,
    filters: &'a [(Id, Decision)],
    id: &RowId,
    row: &Row,
) -> Result<bool, &'a Id> {
    let mut undecided = None;
    for (predicate, decision) in filters {
        let decided = || act.filtered.get(predicate)?.get(id).copied();
        match evaluate(Some(row), decision).or_else(decided) {
            Some(false) => return Ok(false),
            Some(true) => {}
            None => {
                undecided.get_or_insert(predicate);
            }
        }
    }
    undecided.map_or(Ok(true), Err)
}

/// Whether a machine allows a write from `from`, by whether `holds` finds
/// a transition from a state: its own, or any state when the row had a
/// value.
pub(crate) fn allows(from: &TransitionFrom, holds: impl Fn(&TransitionFrom) -> bool) -> bool {
    holds(from) || (*from != TransitionFrom::None && holds(&TransitionFrom::Any))
}

fn truth(holds: bool) -> Written {
    Written::Literal(holds.to_string())
}

/// Whether a predicate that compares a state variable holds by the row's
/// value of it, an unread row having none; `None` for a `data` choice.
fn evaluate(row: Option<&Row>, decision: &Decision) -> Option<bool> {
    match decision {
        Decision::Evaluate {
            var,
            values,
            inside,
        } => Some(
            row.and_then(|row| row.get(var))
                .is_some_and(|value| values.contains(value))
                == *inside,
        ),
        Decision::Choose => None,
    }
}

/// Sets a variable of a row to a value, or to none the model knows.
fn set(row: &mut Row, var: &Id, to: Option<&Written>) {
    match to {
        Some(value) => row.insert(var.clone(), value.clone()),
        None => row.remove(var),
    };
}

/// The `when` of the edge an activation leaves a node by.
type Way = Option<EdgeWhen>;

/// The node the edge out of `from` by `way` leads to, or else how the
/// activation ends: raised when it leaves by a raise.
fn edge(flow: &Flow, from: Option<&Id>, way: &Way) -> Result<Id, bool> {
    let (_, to) = (flow.edges[&from.cloned()].iter())
        .find(|(when, _)| when == way)
        .expect("load checked each node has an out-edge for each way the step leaves it");
    to.clone()
        .ok_or(matches!(way, Some(EdgeWhen::Raise | EdgeWhen::Raises(_))))
}

/// How a firing ends the run, boxed as `Outcome` is large beside `()`.
type Halt = Box<Outcome>;

impl Choice {
    /// Whether firing it runs the schedule point its activation stands at:
    /// a move or a lock's pick does; an answer or a data choice does not: it
    /// readies the node for a later move, or resumes after a call that
    /// already ran.
    pub(crate) fn runs_its_node(&self) -> bool {
        matches!(self, Choice::Sched(Sched::Move(_)) | Choice::Pick { .. })
    }
}

/// A choice being fired.
struct Firing<'a> {
    program: &'a Program,
    config: Config,
    events: Vec<Event>,
}

impl Firing<'_> {
    /// Fires `choice`, giving the activation it steps and the node it was at.
    fn fire(&mut self, choice: &Choice) -> (Option<ActivationId>, Option<Id>, Result<(), Halt>) {
        match choice {
            Choice::Sched(Sched::Move(id)) | Choice::Pick { activation: id, .. } => {
                self.config.last = Some(id.clone());
                let act = self.take(id);
                let node = act.node.clone();
                (
                    Some(id.clone()),
                    Some(node),
                    self.advance(id, act, None, choice.runs_its_node()),
                )
            }
            Choice::Sched(Sched::Deliver(message)) => {
                let (id, result) = self.deliver(message);
                (Some(id), None, result)
            }
            Choice::Env(Env::Send { actor, port }) => {
                let sends = self.config.budgets.sends.entry(actor.clone()).or_default();
                let id = ActivationId {
                    port: port.clone(),
                    message: MessageId {
                        from: Sender::Actor(actor.clone()),
                        node: port.clone(),
                        occurrence: *sends,
                        copy: 0,
                    },
                };
                *sends += 1;
                (Some(id.clone()), None, self.start(&id, None, None))
            }
            Choice::Env(Env::Redeliver(message)) => {
                self.redeliver(message);
                (None, None, Ok(()))
            }
            Choice::Env(Env::Answer {
                activation: id,
                answer,
                ..
            }) => {
                let mut act = self.take(id);
                let node = act.node.clone();
                let leave = if act.waiting {
                    act.waiting = false;
                    Some(match answer {
                        Answer::Return => None,
                        Answer::Raise(exception) => Some(EdgeWhen::Raises(exception.clone())),
                    })
                } else {
                    act.answer = Some(answer.clone());
                    None
                };
                (
                    Some(id.clone()),
                    Some(node),
                    self.advance(id, act, leave, choice.runs_its_node()),
                )
            }
            Choice::Data {
                activation: id,
                predicate,
                row,
                value,
                ..
            } => {
                let mut act = self.take(id);
                let holds = *value == truth(true);
                if let Some(predicate) = predicate {
                    if let Some(row) = row {
                        let rows = act.filtered.entry(predicate.clone()).or_default();
                        rows.insert(row.clone(), holds);
                        self.events.push(Event::Holds {
                            predicate: predicate.clone(),
                            row: Some(row.clone()),
                            holds,
                        });
                    } else {
                        act.decided.insert(predicate.clone(), holds);
                    }
                } else {
                    act.chosen = Some(value.clone());
                }
                let node = act.node.clone();
                (
                    Some(id.clone()),
                    Some(node),
                    self.advance(id, act, None, choice.runs_its_node()),
                )
            }
        }
    }

    /// Hands a queued message to the port its wire leads to, held there
    /// until the activation it starts ends.
    fn deliver(&mut self, message: &MessageId) -> (ActivationId, Result<(), Halt>) {
        let (wire, channel) = (self.config.channels.iter_mut())
            .find(|(_, channel)| channel.queued.contains_key(message))
            .expect("an enabled delivery names a queued message");
        let row = channel.queued.remove(message).flatten();
        channel.held.insert(message.clone(), row.clone());
        let id = ActivationId {
            port: self.program.wires[wire].to.clone(),
            message: message.clone(),
        };
        let wire = Some(wire.clone());
        self.config.last = Some(id.clone());
        let result = self.start(&id, wire, row);
        (id, result)
    }

    /// Queues another copy of a held message, with the row it carries.
    fn redeliver(&mut self, message: &MessageId) {
        let base = MessageId {
            copy: 0,
            ..message.clone()
        };
        let copies = self.config.budgets.copies.entry(base).or_default();
        *copies += 1;
        let copy = MessageId {
            copy: *copies,
            ..message.clone()
        };
        let channel = (self.config.channels.values_mut())
            .find(|channel| channel.held.contains_key(message))
            .expect("an enabled redelivery names a held message");
        channel
            .queued
            .insert(copy.clone(), channel.held[message].clone());
        let message = message.clone();
        self.events.push(Event::Redeliver { message, copy });
    }

    fn take(&mut self, id: &ActivationId) -> Activation {
        let act = self.config.activations.remove(id);
        Arc::unwrap_or_clone(act.expect("an enabled choice names a live activation"))
    }

    /// Starts an activation at its behavior's entry.
    fn start(
        &mut self,
        id: &ActivationId,
        wire: Option<Id>,
        row: Option<RowId>,
    ) -> Result<(), Halt> {
        let row_event = row.clone();
        self.events.push(Event::Start {
            message: id.message.clone(),
            row: row_event,
        });
        match edge(&self.program.flows[&id.port], None, &None) {
            Ok(node) => {
                let act = Activation {
                    wire,
                    node,
                    row,
                    held: Vec::new(),
                    view: BTreeMap::new(),
                    pending: BTreeMap::new(),
                    decided: BTreeMap::new(),
                    filtered: BTreeMap::new(),
                    chosen: None,
                    answer: None,
                    waiting: false,
                    locking: Vec::new(),
                    turns: BTreeMap::new(),
                    loops: BTreeMap::new(),
                    sent: BTreeMap::new(),
                    steps: 0,
                };
                self.advance(id, act, None, false)
            }
            Err(raised) => {
                self.end(id, wire.as_ref(), raised, false);
                Ok(())
            }
        }
    }

    /// Runs `act` until it stops at a choice or ends: first out of its node
    /// by `leave`, if given; through the schedule point it is at when `go`
    /// (a move or a pick); and through every node no choice decides.
    fn advance(
        &mut self,
        id: &ActivationId,
        mut act: Activation,
        mut leave: Option<Way>,
        mut go: bool,
    ) -> Result<(), Halt> {
        let program = self.program;
        let flow = &program.flows[&id.port];
        let mut seen = BTreeSet::new();
        loop {
            if let Some(way) = leave.take() {
                match edge(flow, Some(&act.node), &way) {
                    Ok(node) => act.node = node,
                    Err(raised) => {
                        self.end(id, act.wire.as_ref(), raised, !act.pending.is_empty());
                        return Ok(());
                    }
                }
            }
            let node = &flow.nodes[&act.node];
            let point = node.does.is_schedule_point();
            if wanted(&act, &node.does, &self.config.stores).is_some() || (point && !go) {
                break;
            }
            if point {
                go = false;
                act.steps += 1;
                if let Some(Answer::Raise(exception)) = act.answer.take() {
                    self.events.push(Event::Raise(exception.clone()));
                    leave = Some(Some(EdgeWhen::Raises(exception)));
                    continue;
                }
            } else if !seen.insert(act.node.clone()) {
                return Err(Box::new(Outcome::ZeroTimeCycle));
            }
            leave = Some(match &node.does {
                Does::Read {
                    store,
                    by_key,
                    filters,
                    lock,
                } => {
                    if !self.read(id, &mut act, store, *by_key, filters, *lock)? {
                        break;
                    }
                    None
                }
                Does::Write {
                    store,
                    var,
                    values,
                    insert,
                    effect,
                } => {
                    if let Some(given) = insert {
                        self.insert(id, &mut act, store, given, effect);
                    } else {
                        let to = act.chosen.take().or_else(|| values.first().cloned());
                        self.write(&mut act, store, var.as_ref(), to, effect)?;
                    }
                    None
                }
                Does::Flush => {
                    if !self.flush(id, &mut act)? {
                        break;
                    }
                    None
                }
                Does::Send { port } => {
                    self.send(id, &mut act, port.as_ref())?;
                    None
                }
                Does::Call => {
                    act.waiting = true;
                    self.events.push(Event::Call);
                    break;
                }
                Does::Condition {
                    predicate,
                    decision,
                } => Some(if self.condition(&act, predicate, decision) {
                    EdgeWhen::True
                } else {
                    EdgeWhen::False
                }),
                Does::Loop {
                    per_row,
                    turns,
                    forget,
                } => {
                    let turn = self.turn(&mut act, *per_row, turns.as_ref(), forget);
                    if turn && *per_row {
                        seen.clear();
                    }
                    Some(if turn {
                        EdgeWhen::Iterate
                    } else {
                        EdgeWhen::Done
                    })
                }
                Does::Exit => flow.edges[&Some(act.node.clone())][0].0.clone(),
                Does::Pass => None,
            });
        }
        self.config.activations.insert(id.clone(), Arc::new(act));
        Ok(())
    }

    /// Whether a condition holds for the activation's row as it sees it.
    fn condition(&mut self, act: &Activation, predicate: &Id, decision: &Decision) -> bool {
        let row = act.row.as_ref().and_then(|row| act.view.get(row));
        let holds = evaluate(row, decision).unwrap_or_else(|| act.decided[predicate]);
        let predicate = predicate.clone();
        self.events.push(Event::Holds {
            predicate,
            row: None,
            holds,
        });
        holds
    }

    /// Whether a loop turns again: a loop that writes once per row held as
    /// it first turned, any other while its predicate is chosen true, or
    /// always without one.
    fn turn(
        &mut self,
        act: &mut Activation,
        per_row: bool,
        turns: Option<&Id>,
        forget: &BTreeSet<Id>,
    ) -> bool {
        let turn = if per_row {
            let rows = (act.loops.entry(act.node.clone())).or_insert_with(|| act.held.clone());
            if rows.is_empty() {
                act.loops.remove(&act.node);
                false
            } else {
                act.row = Some(rows.remove(0));
                true
            }
        } else {
            turns.is_none_or(|predicate| act.decided.remove(predicate) == Some(true))
        };
        if turn {
            *act.turns.entry(act.node.clone()).or_default() += 1;
            act.decided
                .retain(|predicate, _| !forget.contains(predicate));
            act.filtered
                .retain(|predicate, _| !forget.contains(predicate));
            let row = act.row.clone();
            self.events.push(Event::Turn { row });
        }
        turn
    }

    /// The committed rows a read selects: the activation's row by key, or
    /// else every row its filters hold for; with a `holder`, only the rows it
    /// locks, each checked again as it is now committed.
    fn selected(
        &self,
        holder: Option<&ActivationId>,
        act: &Activation,
        store: &Id,
        by_key: bool,
        filters: &[(Id, Decision)],
    ) -> Vec<RowId> {
        let rows = self.config.stores.get(store);
        let locked =
            |row: &RowId| holder.is_none_or(|holder| self.config.locks.get(row) == Some(holder));
        let matches = |(id, row): &(&RowId, &Row)| {
            locked(id)
                && filter(act, filters, id, row)
                    .expect("a read runs once it wants no data choice, and a lock is taken only on a row it selected")
        };
        if by_key {
            (act.row.iter())
                .filter(|row| rows.is_some_and(|rows| rows.contains_key(*row)))
                .cloned()
                .collect()
        } else {
            (rows.into_iter().flatten())
                .filter(matches)
                .map(|(id, _)| id.clone())
                .collect()
        }
    }

    /// Holds the rows a read selects, once it has their locks when it
    /// locks, and sees each with the activation's own pending writes.
    /// Whether it ran: a locked read waits for a row another holds.
    fn read(
        &mut self,
        id: &ActivationId,
        act: &mut Activation,
        store: &Id,
        by_key: bool,
        filters: &[(Id, Decision)],
        lock: bool,
    ) -> Result<bool, Halt> {
        if lock {
            if act.locking.is_empty() {
                act.locking = self.selected(None, act, store, by_key, filters);
            }
            if !self.lock(id, act, true)? {
                return Ok(false);
            }
        }
        act.held = self.selected(lock.then_some(id), act, store, by_key, filters);
        let rows = self.config.stores.get(store);
        let mut seen = Vec::new();
        for id in &act.held {
            let mut row = rows.expect("a held row is a committed row of the store")[id].clone();
            for (var, (to, _)) in act
                .pending
                .get(id)
                .map(|pending| &pending.writes)
                .into_iter()
                .flatten()
            {
                set(&mut row, var, to.as_ref());
            }
            seen.push((id.clone(), row.clone()));
            act.view.insert(id.clone(), row);
        }
        self.events.push(Event::Read {
            store: store.clone(),
            rows: seen,
        });
        Ok(true)
    }

    /// Takes, when `take`, the locks the activation still needs, in row
    /// order, until a row another activation holds: then it waits for that
    /// row, and the run ends in deadlock when the wait closes a cycle of
    /// waits. Whether it has every row it needs.
    fn lock(&mut self, id: &ActivationId, act: &mut Activation, take: bool) -> Result<bool, Halt> {
        let locks = &mut self.config.locks;
        let free = (act.locking.iter())
            .take_while(|row| locks.get(*row).is_none_or(|holder| holder == id))
            .count();
        for row in act.locking.drain(..free) {
            if take && locks.insert(row.clone(), id.clone()).is_none() {
                self.events.push(Event::Lock { row });
            }
        }
        let Some(row) = act.locking.first() else {
            return Ok(true);
        };
        let holder = locks[row].clone();
        let (row, mut next) = (row.clone(), holder.clone());
        self.events.push(Event::Wait { row, holder });
        let mut waiting = BTreeSet::from([id.clone()]);
        while next != *id {
            assert!(
                waiting.insert(next.clone()),
                "each cycle of waits ends the run as it closes"
            );
            let waits = self.config.activations[&next].locking.first();
            let Some(holder) = waits.and_then(|row| self.config.locks.get(row)) else {
                return Ok(false);
            };
            next = holder.clone();
        }
        Err(Box::new(Outcome::Deadlock { waiting }))
    }

    /// Releases every lock the activation holds.
    fn release(&mut self, id: &ActivationId) {
        let released = self.config.locks.extract_if(.., |_, holder| holder == id);
        self.events
            .extend(released.map(|(row, _)| Event::Release { row }));
    }

    /// A new row, pending with the values the insert gives, and touched.
    fn insert(
        &mut self,
        id: &ActivationId,
        act: &mut Activation,
        store: &Id,
        given: &[(Id, Written)],
        effect: &Id,
    ) {
        let row = RowId(StepId {
            activation: id.clone(),
            index: act.steps,
        });
        let writes = (given.iter())
            .map(|(var, value)| (var.clone(), (Some(value.clone()), effect.clone())))
            .collect();
        act.pending.insert(
            row.clone(),
            Pending {
                store: store.clone(),
                writes,
            },
        );
        act.view
            .insert(row.clone(), given.iter().cloned().collect());
        act.row = Some(row.clone());
        let values = given.to_vec();
        self.events.push(Event::Insert { row, values });
    }

    /// A pending write of the activation's row; a write to no state variable
    /// changes nothing the model tracks, and one with no row of its store is
    /// a model gap.
    fn write(
        &mut self,
        act: &mut Activation,
        store: &Id,
        var: Option<&Id>,
        to: Option<Written>,
        effect: &Id,
    ) -> Result<(), Halt> {
        if let Some(var) = var {
            let of_store = |row: &RowId| {
                (self.config.stores.get(store)).is_some_and(|rows| rows.contains_key(row))
                    || (act.pending.get(row)).is_some_and(|pending| pending.store == *store)
            };
            let Some(row) = act.row.clone().filter(of_store) else {
                let (var, by) = (var.clone(), effect.clone());
                return Err(Box::new(Outcome::ModelGap(Gap::Rowless { var, by })));
            };
            let pending = act.pending.entry(row.clone()).or_insert_with(|| Pending {
                store: store.clone(),
                writes: BTreeMap::new(),
            });
            assert_eq!(
                pending.store, *store,
                "a row ID names one row of one store: the step that inserted it"
            );
            pending
                .writes
                .insert(var.clone(), (to.clone(), effect.clone()));
            set(act.view.entry(row.clone()).or_default(), var, to.as_ref());
        }
        self.events.push(Event::Write {
            row: act.row.clone(),
            var: var.cloned(),
            to,
        });
        Ok(())
    }

    /// Commits the pending writes, each checked against its machine from the
    /// row's committed value, then releases every lock the activation holds.
    /// Whether it ran: it waits while another activation locks a row it
    /// writes.
    fn flush(&mut self, id: &ActivationId, act: &mut Activation) -> Result<bool, Halt> {
        act.locking = act.pending.keys().cloned().collect();
        if !self.lock(id, act, false)? {
            return Ok(false);
        }
        for (row, pending) in std::mem::take(&mut act.pending) {
            let committed = (self.config.stores.entry(pending.store).or_default())
                .entry(row.clone())
                .or_default();
            let mut changes = Vec::new();
            for (var, (to, by)) in pending.writes {
                let from = (committed.get(&var).cloned())
                    .map_or(TransitionFrom::None, TransitionFrom::Value);
                let legal = self.program.legal.get(&var).is_none_or(|legal| {
                    allows(&from, |from| legal.contains(&(from.clone(), to.clone())))
                });
                if !legal {
                    return Err(Box::new(Outcome::IllegalWrite { var, from, to, by }));
                }
                set(committed, &var, to.as_ref());
                changes.push((var, from, to, by));
            }
            self.events.push(Event::Commit { row, changes });
        }
        self.release(id);
        Ok(true)
    }

    /// Queues a message carrying the activation's row on the wire leaving
    /// `port`; a send out of the model (`None`) leaves it.
    fn send(
        &mut self,
        id: &ActivationId,
        act: &mut Activation,
        port: Option<&Id>,
    ) -> Result<(), Halt> {
        let Some(port) = port else {
            self.events.push(Event::Leave);
            return Ok(());
        };
        let sent = act.sent.entry(act.node.clone()).or_default();
        let message = MessageId {
            from: Sender::Activation(Box::new(id.clone())),
            node: act.node.clone(),
            occurrence: *sent,
            copy: 0,
        };
        *sent += 1;
        let Some(channel) = self.config.channels.get_mut(port) else {
            let port = port.clone();
            return Err(Box::new(Outcome::ModelGap(Gap::Unwired { message, port })));
        };
        channel.queued.insert(message.clone(), act.row.clone());
        self.events.push(Event::Send {
            message,
            port: port.clone(),
            row: act.row.clone(),
        });
        Ok(())
    }

    /// Ends an activation: drops its pending writes, releases its locks and
    /// acknowledges the message it holds.
    fn end(&mut self, id: &ActivationId, wire: Option<&Id>, raised: bool, rollback: bool) {
        if let Some(wire) = wire {
            let channel =
                (self.config.channels.get_mut(wire)).expect("an activation's wire has a channel");
            assert!(
                channel.held.remove(&id.message).is_some(),
                "a message is acknowledged once"
            );
        }
        self.config.last.take_if(|last| *last == *id);
        self.release(id);
        self.events.push(Event::End {
            raised,
            rollback,
            acked: wire.is_some(),
        });
    }
}

#[cfg(test)]
pub(crate) mod tests;
