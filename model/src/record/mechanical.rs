//! Stage 3: the mechanical model, derived from facts and packs alone. A
//! stage 3 record stores no `source`: the facts it is derived from carry
//! theirs. Stage 4 adds the names and summaries an LLM wrote, each
//! pointing to its answer by `call`, and changes nothing else.

use std::collections::BTreeSet;

use serde::{Deserialize, Deserializer, Serialize};

use crate::record::fact::Written;
use crate::record::site::External;
use crate::{Guard, Id};

/// Reads a set or list that always has a member, as spec 8.3 gives it: an
/// empty one is rejected, never read as nothing.
fn non_empty<'de, D, C>(deserializer: D) -> Result<C, D::Error>
where
    D: Deserializer<'de>,
    C: Deserialize<'de>,
    for<'a> &'a C: IntoIterator,
{
    let items = C::deserialize(deserializer)?;
    if (&items).into_iter().next().is_none() {
        return Err(serde::de::Error::custom(
            "the list is empty, and this field always has a member: write its members, or \
             leave out the record, which then stands for nothing",
        ));
    }
    Ok(items)
}

/// The display name stage 4 gives a record, which never changes its ID.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Name {
    pub text: String,
    /// The hash of the accepted answer, which the call ledger names.
    pub call: String,
}

/// A service the code runs as, an outside system that holds stores, an
/// actor that starts interactions from outside, or a component of a build
/// unit's code: one line of `entity.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entity {
    pub id: Id,
    pub kind: EntityKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum EntityKind {
    /// Entry points of one kind. `unit` holds the `unit` ID it runs from.
    Service { unit: Id },
    /// An outside system that holds stores, as `db` holds the stored classes.
    System,
    /// A kind of outside starter, which stage 5 adds: `client`, `operator`
    /// or `clock`. `drives` holds the `port` IDs of the provided ports it
    /// sends to.
    Actor {
        #[serde(deserialize_with = "non_empty")]
        drives: BTreeSet<Id>,
    },
    /// A box of a build unit's modules that services use, which stage 6
    /// adds. `unit` holds the `unit` ID, and `modules` the dotted names of
    /// its modules.
    Component {
        unit: Id,
        #[serde(deserialize_with = "non_empty")]
        modules: BTreeSet<String>,
    },
}

/// Data that outlives an interaction: one line of `store.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Store {
    pub id: Id,
    /// The `stored` ID of its class.
    pub stored: Id,
}

/// A point on an entity's boundary: one line of `port.jsonl`. A provided
/// port's trigger is not stored: it is read from its entry's kind.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Port {
    pub id: Id,
    pub kind: PortKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum PortKind {
    /// Where the system is entered. `entry` holds an `entry` ID.
    Provided { entry: Id },
    /// What a service's effects reach. `effects` holds `effect` IDs, and is
    /// empty on the port of a schedule's send, which has no effect fact.
    Required {
        on: PortOn,
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        effects: BTreeSet<Id>,
    },
}

/// A link from a required port to the provided port it reaches, which
/// stage 5 adds: one line of `wire.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wire {
    pub id: Id,
    /// The `port` ID of the required port.
    pub from: Id,
    /// The `port` ID of the provided port.
    pub to: Id,
    #[serde(rename = "match")]
    pub matching: Match,
    pub delivery: Delivery,
    /// The `setting` ID that decided `delivery`, left out when none did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setting: Option<Id>,
}

/// How a wire's ends were joined: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Match {
    /// By a key both ends name, such as the entry point a send starts.
    Exact,
}

/// How often a message sent along a wire reaches its provided port: a
/// closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Delivery {
    /// Acknowledged on receipt: never twice, and lost if its handler stops.
    AtMostOnce,
    /// Acknowledged when its handler ends: redelivered until then, so it may
    /// arrive twice.
    AtLeastOnce,
}

/// What a required port reaches, as an effect's `on` names it, with a store
/// of stage 3 in place of a stored class.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum PortOn {
    /// Holds a `store` ID.
    Store(Id),
    /// Holds a `config` ID.
    Config(Id),
    /// Holds an `entry` ID.
    Entry(Id),
    /// A queue, bucket or address the code names by a literal.
    Named(String),
}

/// A tracked field with its domain: one line of `state_var.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StateVar {
    pub id: Id,
    /// The `field` ID it is derived from.
    pub field: Id,
    /// The values its writes, inserts and comparisons name.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub domain: BTreeSet<Written>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
}

/// The lifecycle of a state variable: one line of `machine.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Machine {
    pub id: Id,
    /// Sorted by `from` (no row, any value, then values), `to` (an unknown
    /// value first), then `by`: their order as a set.
    #[serde(deserialize_with = "non_empty")]
    pub transitions: BTreeSet<Transition>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transition {
    pub from: TransitionFrom,
    /// Left out when the write's value is unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Written>,
    /// The `effect` ID of the write or insert that makes it.
    pub by: Id,
}

/// Where a transition starts.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(
    rename_all = "kebab-case",
    deny_unknown_fields,
    expecting = "a transition starts from `none`, `any` or a value, `{\"member\":…}` or `{\"literal\":…}`"
)]
pub enum TransitionFrom {
    /// No row: the transition is an insert.
    None,
    /// No test before the write established a value: an exit of every state.
    Any,
    /// The value the paths to the write established, written as itself.
    #[serde(untagged)]
    Value(Written),
}

/// A test in a handler's flow, or a fork at an effect's exception or a
/// loop's turn: one line of `predicate.jsonl`. The variable a test compares
/// is found from its fact's comparison.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Predicate {
    pub id: Id,
    pub from: PredicateFrom,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum PredicateFrom {
    /// An operand of a condition. Holds an `ob` ID.
    Obligation(Id),
    /// A comparison of a query's filters: the `effect` ID of the read or
    /// conditional update, and the comparison's text as written.
    Filter { effect: Id, text: String },
    /// Whether an effect's node raises `exception`: the node ID, and the
    /// exception, by where the checker finds it.
    Raises { node: Id, exception: External },
    /// Whether a loop takes another turn. Holds the loop's node ID.
    Turns(Id),
}

/// What a provided port does, at full detail: one line of `behavior.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Behavior {
    pub id: Id,
    /// The `port` ID of the provided port.
    pub port: Id,
    /// In the order of the handler's flow.
    #[serde(deserialize_with = "non_empty")]
    pub nodes: Vec<Node>,
    /// The edge that enters the behavior among them.
    #[serde(deserialize_with = "non_empty")]
    pub edges: BTreeSet<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<Summary>,
}

/// What a behavior does as a few named cases, which stage 4 writes.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Summary {
    /// The hash of the accepted answer, which the call ledger names.
    pub call: String,
    /// In the order of the answer.
    #[serde(deserialize_with = "non_empty")]
    pub cases: Vec<SummaryCase>,
}

/// One case of a summary: the paths through the behavior its guard allows.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SummaryCase {
    /// A case ID, under its behavior, its slug made from `name`.
    pub id: Id,
    pub name: String,
    /// Left out on the otherwise case, which stands for every path no
    /// other case's guard allows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guard: Option<Guard>,
    /// The node IDs its paths reach, as the glossary's *reaches* says.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub reaches: BTreeSet<Id>,
}

/// One action of a behavior, standing for one fact.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "NodeLine", into = "NodeLine")]
pub struct Node {
    /// A node ID, under its behavior.
    pub id: Id,
    pub kind: NodeKind,
    pub stands_for: StandsFor,
    /// The `pred` IDs whose value becomes known at the node.
    pub decides: BTreeSet<Id>,
}

/// An effect's kind, `call`, or an obligation's kind: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NodeKind {
    Read,
    Write,
    Flush,
    Send,
    Request,
    Clock,
    Random,
    /// A call of a repository function that is no accessor.
    Call,
    Condition,
    Loop,
    Handler,
    Exit,
}

impl NodeKind {
    /// Whether a node of this kind may stand for `fact`.
    fn fits(self, fact: &StandsFor) -> bool {
        match fact {
            StandsFor::Effect(_) => matches!(
                self,
                NodeKind::Read
                    | NodeKind::Write
                    | NodeKind::Flush
                    | NodeKind::Send
                    | NodeKind::Request
                    | NodeKind::Clock
                    | NodeKind::Random
            ),
            StandsFor::Site(_) => self == NodeKind::Call,
            StandsFor::Obligation(_) => matches!(
                self,
                NodeKind::Condition | NodeKind::Loop | NodeKind::Handler | NodeKind::Exit
            ),
            StandsFor::Starts(_) => self == NodeKind::Send,
        }
    }
}

/// The one fact a node stands for, written as the field of its name.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum StandsFor {
    /// Holds an `effect` ID.
    Effect(Id),
    /// The `site` ID of a call.
    Site(Id),
    /// Holds an `ob` ID.
    Obligation(Id),
    /// The `entry` ID a schedule's message starts, as a schedule's send has
    /// no effect fact.
    Starts(Id),
}

impl StandsFor {
    fn field(&self) -> &'static str {
        match self {
            StandsFor::Effect(_) => "effect",
            StandsFor::Site(_) => "site",
            StandsFor::Obligation(_) => "obligation",
            StandsFor::Starts(_) => "starts",
        }
    }
}

/// A node as a line holds it: [`StandsFor`] is one of four fields.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeLine {
    id: Id,
    kind: NodeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effect: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    site: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    obligation: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    starts: Option<Id>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    decides: BTreeSet<Id>,
}

impl From<Node> for NodeLine {
    fn from(node: Node) -> NodeLine {
        let mut line = NodeLine {
            id: node.id,
            kind: node.kind,
            effect: None,
            site: None,
            obligation: None,
            starts: None,
            decides: node.decides,
        };
        match node.stands_for {
            StandsFor::Effect(id) => line.effect = Some(id),
            StandsFor::Site(id) => line.site = Some(id),
            StandsFor::Obligation(id) => line.obligation = Some(id),
            StandsFor::Starts(id) => line.starts = Some(id),
        }
        line
    }
}

/// Read through serde, which reports the error with its line and column.
impl TryFrom<NodeLine> for Node {
    type Error = String;

    fn try_from(line: NodeLine) -> Result<Node, String> {
        let id = &line.id;
        let facts = "`effect`, `site`, `obligation` and `starts`";
        let mut named = [
            line.effect.map(StandsFor::Effect),
            line.site.map(StandsFor::Site),
            line.obligation.map(StandsFor::Obligation),
            line.starts.map(StandsFor::Starts),
        ]
        .into_iter()
        .flatten();
        let stands_for = match (named.next(), named.next()) {
            (Some(fact), None) => fact,
            (None, _) => {
                return Err(format!(
                    "the node `{id}` names none of {facts}; give it the one fact it stands for"
                ));
            }
            (Some(_), Some(_)) => {
                return Err(format!(
                    "the node `{id}` names more than one of {facts}; keep the one fact it stands for"
                ));
            }
        };
        if !line.kind.fits(&stands_for) {
            let kind = serde_json::to_string(&line.kind)
                .expect("a node kind serializes: it is a unit variant");
            return Err(format!(
                "the node `{id}` of kind `{}` names `{}`; an effect's node takes its kind, \
                 `starts` is a `send`'s, `site` a `call`'s and `obligation` a `condition`'s, \
                 `loop`'s, `handler`'s or `exit`'s",
                kind.trim_matches('"'),
                stands_for.field()
            ));
        }
        Ok(Node {
            id: line.id,
            kind: line.kind,
            stands_for,
            decides: line.decides,
        })
    }
}

/// A step from one node to the next. Sorted by `from`, `to`, then `when`,
/// each left out first.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edge {
    /// Left out on the edge that enters the behavior.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Id>,
    /// Left out on an edge that leaves it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Id>,
    /// Left out on an edge always taken.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<EdgeWhen>,
}

/// When an edge is taken.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum EdgeWhen {
    /// Out of a condition that holds.
    True,
    /// Out of a condition that does not.
    False,
    /// Out of a loop, into its turn.
    Iterate,
    /// Out of a loop, past it.
    Done,
    /// Out of a `raise` whose exception no fact names.
    Raise,
    /// An exception, by where the checker finds it.
    Raises(External),
}

/// A group of nodes that makes one change to shared state: one line of
/// `move.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Move {
    pub id: Id,
    /// The node ID that sends its write to the store.
    pub closes: Id,
    /// Node IDs, the closing node included.
    #[serde(deserialize_with = "non_empty")]
    pub nodes: BTreeSet<Id>,
    /// The `var` IDs its writes and its insert give a value.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub writes: BTreeSet<Id>,
    pub verdict: Verdict,
    /// Its isolation among them.
    #[serde(deserialize_with = "non_empty")]
    pub evidence: BTreeSet<Evidence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Name>,
}

/// What can come between a move's reads and its write: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    /// It reads nothing it writes.
    Atomic,
    /// It reads, and its evidence guards its write inside the store.
    Guarded,
    /// It reads, decides in the program, then writes with nothing in the
    /// store to stop another activation.
    NonAtomic,
}

/// What guards a move, or would: a closed list.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Evidence {
    /// The level of the transaction the move runs in; every move has it.
    Isolation {
        level: IsolationLevel,
        from: IsolationFrom,
        /// What the second writer gets, at a level that makes it fail.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raises: Option<External>,
    },
    /// A read that locks the rows it returns. Holds its node ID.
    Lock { node: Id },
    /// A write whose filters compare a field the move read. Holds its node ID.
    Conditional { node: Id },
    /// The store's version column.
    Version { field: String, raises: External },
    /// The store's unique fields that a read in the move filters by `eq`.
    Unique {
        #[serde(deserialize_with = "non_empty")]
        fields: BTreeSet<String>,
        raises: External,
    },
}

/// How much a transaction sees of others: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IsolationLevel {
    ReadUncommitted,
    ReadCommitted,
    RepeatableRead,
    Serializable,
    Autocommit,
}

impl IsolationLevel {
    pub const ALL: [IsolationLevel; 5] = [
        IsolationLevel::ReadUncommitted,
        IsolationLevel::ReadCommitted,
        IsolationLevel::RepeatableRead,
        IsolationLevel::Serializable,
        IsolationLevel::Autocommit,
    ];

    /// The level as the model writes it: `read-committed`.
    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            IsolationLevel::ReadUncommitted => "read-uncommitted",
            IsolationLevel::ReadCommitted => "read-committed",
            IsolationLevel::RepeatableRead => "repeatable-read",
            IsolationLevel::Serializable => "serializable",
            IsolationLevel::Autocommit => "autocommit",
        }
    }

    /// The level a setting's value names, as the code writes it: without
    /// its quotes, in capitals and with `_` read as a space, one of
    /// `READ UNCOMMITTED`, `READ COMMITTED`, `REPEATABLE READ`,
    /// `SERIALIZABLE` and `AUTOCOMMIT`.
    #[must_use]
    pub fn of_setting(value: &str) -> Option<IsolationLevel> {
        let unquoted = ['"', '\'']
            .into_iter()
            .find_map(|quote| value.strip_prefix(quote)?.strip_suffix(quote))
            .unwrap_or(value);
        let named = unquoted.to_ascii_uppercase().replace('_', " ");
        IsolationLevel::ALL
            .into_iter()
            .find(|level| level.word().to_ascii_uppercase().replace('-', " ") == named)
    }
}

/// Where an isolation level comes from.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum IsolationFrom {
    /// The code sets it. Holds a `setting` ID.
    Setting(Id),
    /// The database's default. Holds the `rule` ID of its declaration.
    Default(Id),
}

#[cfg(test)]
mod tests;
