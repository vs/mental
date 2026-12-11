//! The records inside a pack: what a library is and what its symbols mean.
//! A pack's IDs start at its package: `celery`, `celery/rule:…`.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use std::collections::BTreeSet;

use crate::Id;
use crate::record::Source;
use crate::record::fact::{EffectKind, PackClass, Rows, is_false};
use crate::record::mechanical::{Delivery, IsolationLevel};
use crate::record::site::Definition;

/// The one record that says what a pack is: one line of a pack's `pack.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pack {
    pub id: Id,
    pub ecosystem: String,
    pub package: String,
    /// Absent for a database, whose version the code does not give.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The hash of what generated the pack.
    pub generator: String,
    pub class: PackClass,
    /// The rules list every effect and slot of the package.
    #[serde(default, skip_serializing_if = "is_false")]
    pub closed: bool,
    pub source: Source,
}

/// What one symbol of the package means: one line of a pack's `rule.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: Id,
    /// Absent on a database's rule, which is about no code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<Symbol>,
    /// A member of the symbol the library makes at run time, as the
    /// settings of `Celery.conf` are; no installed code defines it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member: Option<String>,
    pub kind: RuleKind,
    pub source: Source,
}

/// What a rule is about.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Symbol {
    /// A definition of the package, where the checker finds it.
    Definition(Definition),
    /// A type the pack defines, because the library builds it at run time
    /// and no installed code defines it: what `boto3.client("s3")` returns.
    PackType(String),
}

/// What a symbol means, and where each fact's values come from in the code.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum RuleKind {
    /// The symbol registers an entry point.
    Slot(Slot),
    /// A call of the symbol reaches outside.
    Effect {
        effect: EffectKind,
        /// A write held in memory until a flush sends it.
        #[serde(default, skip_serializing_if = "is_false")]
        pending: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        on: Option<Selector>,
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        /// The exceptions a call may raise, by where the checker finds them;
        /// the extractor names the project's pin of each when it writes a fact.
        raises: BTreeSet<Definition>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timeout: Option<Measure>,
        /// The argument that makes the call an insert when it is a call of
        /// a stored class, or a name bound once to one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        inserts: Option<Selector>,
        /// The `chain:` selectors whose arguments are the query's comparisons.
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        filters: BTreeSet<Selector>,
        /// How many rows a read returns.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rows: Option<Rows>,
        /// The argument or chained call that asks for a lock on the rows a
        /// read returns, held until the transaction ends.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lock: Option<Selector>,
        /// The mapping from fields to values a write sets.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sets: Option<Selector>,
    },
    /// The subclasses of what the symbol returns are stored, and a class
    /// attribute assigned a call of `field` is a stored field.
    Store {
        field: Definition,
        /// The class attribute that makes a subclass no stored class when
        /// the class assigns it `True`; its own subclasses are stored.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        abstract_by: Option<String>,
        /// The keyword of `field` by which the library writes the field on
        /// every update.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        written_by: Option<Selector>,
        /// The keyword of `field` whose value the library gives a field the
        /// constructor call leaves out.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        default_by: Option<Selector>,
        /// The keyword of `field` that makes the field part of the primary
        /// key when `True`: a key of one field makes it unique.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        key_by: Option<Selector>,
        /// The keywords of `field` that make the field unique when `True`.
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        unique_by: BTreeSet<Selector>,
        /// What a flush raises when a unique field takes a value another
        /// row holds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unique_raises: Option<Definition>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version_by: Option<VersionBy>,
        /// What a flush raises when the row's version changed since it was read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version_raises: Option<Definition>,
    },
    /// What the checker cannot tell: the type `to` takes.
    Type {
        gives: Symbol,
        to: Selector,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        when: Option<When>,
    },
    /// The symbol reads the environment.
    Config {
        access: Access,
        name: Selector,
        required: bool,
    },
    /// The symbol fixes an option that changes behavior.
    Setting {
        name: String,
        value: SettingValue,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        means: Option<Means>,
        /// What a flush raises when the option's value makes a second
        /// writer fail.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raises: Option<Definition>,
    },
}

/// The class attribute of a stored class whose item `key` names its
/// version column, as `__mapper_args__` with `version_id_col`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VersionBy {
    pub attribute: String,
    pub key: String,
}

/// What an option is: a closed list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Means {
    /// The isolation level of the transactions.
    Isolation,
    /// Whether a task's message is acknowledged once its handler ends, so
    /// it is redelivered until then: `True` makes the task's delivery
    /// at-least-once.
    LateAck,
}

/// Where a setting's value comes from: the code, or, on a database's rule,
/// the level the database takes when the code sets none. Written as the
/// selector's or the level's text, which share no word.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum SettingValue {
    From(Selector),
    Level(IsolationLevel),
}

impl Serialize for SettingValue {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            SettingValue::From(selector) => selector.serialize(serializer),
            SettingValue::Level(level) => level.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for SettingValue {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<SettingValue, D::Error> {
        let text = String::deserialize(deserializer)?;
        if let Ok(selector) = text.parse() {
            return Ok(SettingValue::From(selector));
        }
        IsolationLevel::ALL
            .into_iter()
            .find(|level| level.word() == text)
            .map(SettingValue::Level)
            .ok_or_else(|| {
                serde::de::Error::custom(format!(
                    "`{text}` is neither a selector nor an isolation level; the selectors are \
                     arg:<i>, kw:<name>, receiver, origin:arg:<i>, chain:<member>, decorated, \
                     decorated:name, param:<i>, result, assigned, key and item:<key>, and the \
                     levels \
                     read-uncommitted, read-committed, repeatable-read, serializable and \
                     autocommit"
                ))
            })
    }
}

/// The entry point a slot registers, and where its fields come from.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub enum Slot {
    Route {
        handler: Selector,
        method: String,
        path: Selector,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        router: Option<RouterSelector>,
    },
    Task {
        handler: Selector,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<Selector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queue: Option<Selector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bound: Option<Selector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_retries: Option<Selector>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retry_delay: Option<Measure>,
        /// How often a message reaches the task when the code sets nothing.
        delivery: Delivery,
    },
    /// A table of timers: one entry point per item of `each`.
    Schedule {
        each: Selector,
        name: Selector,
        runs: Selector,
        every: Measure,
    },
    Command {
        handler: Selector,
        name: Selector,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<Selector>,
    },
}

/// Where a route slot takes its router from: the receiver alone, as the
/// router is what the receiver's name is defined as.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RouterSelector {
    Receiver,
}

/// How the symbol is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Access {
    Call,
    Subscript,
}

/// A duration or count the code writes in `unit`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Measure {
    pub from: Selector,
    pub unit: Unit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Unit {
    /// Seconds, written to a record as milliseconds.
    S,
    Ms,
}

/// A rule holds only where `from` is given, and equals `equals` if set.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct When {
    pub from: Selector,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub equals: Option<String>,
}

/// Where a value comes from at a site the rule matches: a closed list,
/// written as text such as `arg:0`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Selector {
    /// `arg:<i>`: positional argument `i` of the call.
    Arg(u32),
    /// `kw:<name>`: a keyword argument.
    Kw(String),
    /// `receiver`: the object the symbol is a member of at the site.
    Receiver,
    /// `origin:arg:<i>`: argument `i` of the first call of the receiver's
    /// chain of calls, as `Report` in `s.query(Report).filter().all()`.
    Origin(u32),
    /// `chain:<member>`: the arguments of each call of `member` in the
    /// receiver's chain of calls, as `filter` in `s.query(Report).filter(…).all()`.
    Chain(String),
    /// `decorated`: the function the symbol decorates, by its path.
    Decorated,
    /// `decorated:name`: that function's own name.
    DecoratedName,
    /// `param:<i>`: parameter `i` of the decorated function.
    Param(u32),
    /// `result`: what the call returns.
    Result,
    /// `assigned`: the value assigned to the member.
    Assigned,
    /// `key`: the key of an item of `each`, or of a subscript.
    Key,
    /// `item:<key>`: the value under `key` in an item of `each`.
    Item(String),
}

/// Why a text is not a selector.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SelectorError(pub String);

impl fmt::Display for SelectorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "`{}` is not a selector; the selectors are arg:<i>, kw:<name>, receiver, \
             origin:arg:<i>, chain:<member>, decorated, decorated:name, param:<i>, result, \
             assigned, key and item:<key>",
            self.0
        )
    }
}

impl std::error::Error for SelectorError {}

impl FromStr for Selector {
    type Err = SelectorError;

    /// Accepts only the canonical form; nothing is normalized.
    fn from_str(text: &str) -> Result<Selector, SelectorError> {
        let fail = || SelectorError(text.to_owned());
        let index = |digits: &str| {
            let canonical = digits == "0" || (!digits.starts_with('0') && !digits.is_empty());
            digits
                .parse::<u32>()
                .ok()
                .filter(|_| canonical && digits.bytes().all(|b| b.is_ascii_digit()))
                .ok_or_else(fail)
        };
        let name = |name: &str| {
            let word = name.bytes().enumerate().all(|(i, b)| {
                b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit())
            });
            (word && !name.is_empty())
                .then(|| name.to_owned())
                .ok_or_else(fail)
        };
        match text {
            "receiver" => Ok(Selector::Receiver),
            "decorated" => Ok(Selector::Decorated),
            "decorated:name" => Ok(Selector::DecoratedName),
            "result" => Ok(Selector::Result),
            "assigned" => Ok(Selector::Assigned),
            "key" => Ok(Selector::Key),
            _ => {
                if let Some(digits) = text.strip_prefix("origin:arg:") {
                    index(digits).map(Selector::Origin)
                } else if let Some(digits) = text.strip_prefix("arg:") {
                    index(digits).map(Selector::Arg)
                } else if let Some(digits) = text.strip_prefix("param:") {
                    index(digits).map(Selector::Param)
                } else if let Some(word) = text.strip_prefix("kw:") {
                    name(word).map(Selector::Kw)
                } else if let Some(word) = text.strip_prefix("item:") {
                    name(word).map(Selector::Item)
                } else if let Some(word) = text.strip_prefix("chain:") {
                    name(word).map(Selector::Chain)
                } else {
                    Err(fail())
                }
            }
        }
    }
}

impl fmt::Display for Selector {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Selector::Arg(i) => write!(f, "arg:{i}"),
            Selector::Kw(name) => write!(f, "kw:{name}"),
            Selector::Receiver => f.write_str("receiver"),
            Selector::Origin(i) => write!(f, "origin:arg:{i}"),
            Selector::Chain(member) => write!(f, "chain:{member}"),
            Selector::Decorated => f.write_str("decorated"),
            Selector::DecoratedName => f.write_str("decorated:name"),
            Selector::Param(i) => write!(f, "param:{i}"),
            Selector::Result => f.write_str("result"),
            Selector::Assigned => f.write_str("assigned"),
            Selector::Key => f.write_str("key"),
            Selector::Item(key) => write!(f, "item:{key}"),
        }
    }
}

impl Serialize for Selector {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Selector {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Selector, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests;
