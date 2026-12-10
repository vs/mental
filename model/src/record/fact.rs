//! Stage 2: what the code does. Each fact says what the code shows, and
//! stage 3 derives its records from them.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::Id;
use crate::record::Source;
use crate::record::site::{Definition, External};

/// A place where the system is entered: one line of `entry.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub id: Id,
    pub kind: EntryKind,
    /// The site that registers it: a decorator, or a write to a schedule table.
    pub site: Id,
    pub source: Source,
}

/// What enters the system, with the fields its library gives it. Durations
/// are in milliseconds.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum EntryKind {
    /// An HTTP route.
    Route {
        handler: Definition,
        method: String,
        /// The decorator's argument alone, with no prefix of its router.
        path: String,
        /// The definition of the object the route is registered on.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        router: Option<Definition>,
    },
    /// A function a message starts: a Celery task, a queue listener.
    Task {
        handler: Definition,
        /// The name messages address it by.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        /// The queue it listens on, when the code names one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queue: Option<String>,
        /// The handler's first parameter is the task itself.
        #[serde(default, skip_serializing_if = "is_false")]
        bound: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_retries: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retry_delay: Option<u64>,
    },
    /// A timer.
    Schedule {
        runs: Runs,
        /// The name the code gives the schedule.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        every: u64,
    },
    /// A command of a command line.
    Command {
        handler: Definition,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<String>,
    },
}

/// What a schedule runs when it fires.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Runs {
    /// Another entry point, which it starts with a message. Holds an `entry` ID.
    Entry(Id),
    /// A function it calls.
    Handler(Definition),
}

/// A call or write that reaches outside the function: one line of
/// `effect.jsonl`. Its ID carries the slug of its site.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Effect {
    pub id: Id,
    pub site: Id,
    /// The function it is recorded in: the caller, when it goes through an accessor.
    #[serde(rename = "in")]
    pub within: Definition,
    pub kind: EffectKind,
    /// A write held in memory until a flush sends it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on: Option<Touched>,
    /// The enum members or literals a write can write.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub values: BTreeSet<Written>,
    /// The accessor the effect goes through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub through: Option<Definition>,
    /// The exceptions the pack rule names.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub raises: BTreeSet<External>,
    /// In milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout: Option<u64>,
    /// The row the effect adds, when it inserts one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insert: Option<Insert>,
    /// A query's tests: one per comparison its rule's `filters` selectors find.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub filters: BTreeSet<Filter>,
    /// How many rows a read returns, from its rule.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<Rows>,
    /// A read whose rows stay locked until its transaction ends.
    #[serde(default, skip_serializing_if = "is_false")]
    pub lock: bool,
    pub source: Source,
}

/// How many rows a read returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Rows {
    One,
    Many,
}

/// One comparison of a query, as written.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Filter {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compares: Option<Comparison>,
}

/// What a test compares a stored field with.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Comparison {
    pub store: StoredField,
    /// Left out when the test is no such operator, as `between`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op: Option<Operator>,
    /// Left out unless every value compared is a member or a literal.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub values: BTreeSet<Written>,
}

/// A field of a stored class.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoredField {
    pub class: Definition,
    pub field: String,
}

/// How a test compares: `is` is `eq`, `is not` is `ne`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Operator {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    In,
    NotIn,
}

impl Operator {
    /// The operator of the test's negation.
    #[must_use]
    pub fn negated(self) -> Operator {
        match self {
            Operator::Eq => Operator::Ne,
            Operator::Ne => Operator::Eq,
            Operator::Lt => Operator::Ge,
            Operator::Le => Operator::Gt,
            Operator::Gt => Operator::Le,
            Operator::Ge => Operator::Lt,
            Operator::In => Operator::NotIn,
            Operator::NotIn => Operator::In,
        }
    }
}

/// A new row, as the call of its stored class's constructor gives it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Insert {
    /// The `site` ID of the constructor call.
    pub site: Id,
    /// One per stored field the call or its column default gives a member
    /// or a literal, sorted by field.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub values: BTreeSet<Given>,
}

/// The value an insert gives one stored field.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Given {
    pub field: String,
    pub value: Written,
    /// The call leaves the field out, and its column default gives the value.
    #[serde(default, skip_serializing_if = "is_false")]
    pub default: bool,
}

/// What an effect does: a closed list that names no library.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EffectKind {
    Read,
    Write,
    /// Sends pending writes to the store and ends the transaction.
    Flush,
    /// Puts a message on a channel.
    Send,
    /// A call to another system that waits for the answer.
    Request,
    Clock,
    Random,
}

/// What an effect touches, as the code names it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Touched {
    /// The instances of a stored class, or one attribute of them.
    Store {
        class: Definition,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        field: Option<String>,
    },
    /// What a configuration read names: a bucket, a URL. Holds a `config` ID.
    Config(Id),
    /// The entry point a send starts. Holds an `entry` ID.
    Entry(Id),
    /// A queue, bucket or address the code names by a literal.
    Named(String),
}

/// A value a write can write.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Written {
    /// A member of an enum in the repository.
    Member(Definition),
    /// A literal, as the code writes it.
    Literal(String),
}

/// A stored field that code tests and that changes after its row is created:
/// one line of `field.jsonl`. Stage 3 derives a state variable from it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub id: Id,
    pub owner: Definition,
    pub name: String,
    /// The `ob` and `effect` IDs that test it.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub tests: BTreeSet<Id>,
    /// The `effect` IDs that write it.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub writes: BTreeSet<Id>,
    /// The `rule` ID by which the library writes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub implicit: Option<Id>,
    pub source: Source,
}

/// Something a summary of a function must mention: one line of
/// `obligation.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Obligation {
    pub id: Id,
    #[serde(rename = "in")]
    pub within: Definition,
    pub kind: ObligationKind,
    /// A condition's operand as written, each run of whitespace one space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// What a condition compares, when it compares a stored field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compares: Option<Comparison>,
    pub source: Source,
}

/// What a summary must mention. Written as [`ObligationKind::as_str`],
/// which is also the kind's word in an obligation's ID.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ObligationKind {
    /// One operand of a condition.
    Condition,
    Loop,
    /// An `except` or `catch` clause.
    Handler,
    /// A `return` before the end, a `raise`, a `break` or a `continue`.
    Exit,
}

impl ObligationKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            ObligationKind::Condition => "condition",
            ObligationKind::Loop => "loop",
            ObligationKind::Handler => "handler",
            ObligationKind::Exit => "exit",
        }
    }
}

/// One repository function calling another: one line of `call.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub id: Id,
    pub from: Definition,
    pub to: Definition,
    /// The `site` IDs of the calls.
    pub sites: BTreeSet<Id>,
    pub source: Source,
}

/// A value the code reads from its environment: one line of `config.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub id: Id,
    pub name: String,
    /// The code fails without it.
    pub required: bool,
    /// The `site` IDs of the reads; a read that is no site, such as a
    /// subscript, has only its anchor.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub sites: BTreeSet<Id>,
    pub source: Source,
}

/// A library option the code fixes to a value: one line of `setting.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setting {
    pub id: Id,
    pub name: String,
    /// As the code writes it.
    pub value: String,
    pub site: Id,
    /// The `rule` ID that gives the option its meaning.
    pub rule: Id,
    pub source: Source,
}

/// A class whose instances an ORM keeps in a store: one line of
/// `stored.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stored {
    pub id: Id,
    pub class: Definition,
    /// The stored fields no two rows may share a value of.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub unique: BTreeSet<String>,
    /// The stored field that is its version column.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The `rule` ID that stores it.
    pub rule: Id,
    pub source: Source,
}

/// A function's or module's statements reduced to its effects, obligations
/// and calls, nested as the code nests them: one line of `flow.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Flow {
    pub id: Id,
    #[serde(rename = "in")]
    pub within: Definition,
    pub steps: Vec<Step>,
    pub source: Source,
}

/// One step of a flow, in the order the code runs it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Step {
    /// An `effect` ID.
    Effect(Id),
    /// The `site` ID of a call of a repository function that is no accessor.
    Call(Id),
    /// The exit obligation of each.
    Return(Id),
    Raise(Id),
    Break(Id),
    Continue(Id),
    /// An `elif` is an `if` in `else`; a conditional expression is an `if`
    /// whose arms hold the effects of its branches.
    If {
        test: Test,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        then: Vec<Step>,
        #[serde(rename = "else", default, skip_serializing_if = "Vec::is_empty")]
        otherwise: Vec<Step>,
    },
    /// Its false outcome raises `AssertionError`.
    Assert {
        test: Test,
    },
    Loop {
        ob: Id,
        /// A `while True:`, which always takes its first turn and leaves
        /// only by a `break`, a `return` or a raise.
        #[serde(default, skip_serializing_if = "is_false")]
        endless: bool,
        /// The steps of a `while` test, run before each turn.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        head: Vec<Step>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        body: Vec<Step>,
        #[serde(rename = "else", default, skip_serializing_if = "Vec::is_empty")]
        otherwise: Vec<Step>,
    },
    Try {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        body: Vec<Step>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        handlers: Vec<Handler>,
        #[serde(rename = "else", default, skip_serializing_if = "Vec::is_empty")]
        otherwise: Vec<Step>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        finally: Vec<Step>,
    },
    Match {
        cases: Vec<Case>,
    },
}

/// An `except` or `catch` clause of a `try` step.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Handler {
    pub ob: Id,
    /// Its handler-type `site` IDs; none for a bare `except:`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub types: Vec<Id>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub body: Vec<Step>,
}

/// A `case` of a `match` step.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub ob: Id,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guard: Option<Test>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub body: Vec<Step>,
}

/// A test, as the code combines its condition obligations.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Test {
    Ob(Id),
    Not(Box<Test>),
    And(Vec<Test>),
    Or(Vec<Test>),
}

/// A pack the build used: one line of `pack.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackUse {
    pub id: Id,
    /// The `pin` ID of the package; absent for the standard library.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<Id>,
    pub ecosystem: String,
    pub package: String,
    /// Absent for a database, whose version the code does not give.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The version of the pack format.
    pub format: u32,
    /// The hash of what generated the pack.
    pub generator: String,
    /// The hash of the pack's content.
    pub digest: String,
    pub class: PackClass,
    /// The pack's rules list every effect and slot of the package.
    #[serde(default, skip_serializing_if = "is_false")]
    pub closed: bool,
    pub source: Source,
}

/// What Mental knows about a package's behavior.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PackClass {
    /// Rules describe it.
    Modelled,
    /// It has no effect on anything the model tracks and calls nothing back.
    Inert,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde calls `skip_serializing_if` with a reference"
)]
pub(crate) fn is_false(flag: &bool) -> bool {
    !*flag
}

#[cfg(test)]
mod tests;
