//! Semantic IDs: `<system>/<kind>:<slug>/<kind>:<slug>…`, where the segment
//! after the system may be an entity's bare slug (`reports/worker/…`), built
//! only by [`Id::parse`] or from slugs, so every `Id` has its one canonical
//! text form.

use std::fmt;
use std::ops::Range;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// The kind of a record, named by the prefix of the last segment of its ID.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A build unit: `reports/unit:reports`.
    Unit,
    /// A package pinned by a build unit's lockfile: `reports/unit:reports/pin:sqlalchemy`.
    Pin,
    /// A reference site: `reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0`.
    Site,
    /// An entry point: `reports/unit:reports/entry:task-app-tasks-generate-report`.
    Entry,
    /// An effect, named by its site: `reports/unit:reports/effect:app-tasks-generate-report-callee-s-commit-0`.
    Effect,
    /// A tracked field: `reports/unit:reports/field:app-models-report-status`.
    Field,
    /// An obligation: `reports/unit:reports/ob:app-tasks-generate-report-condition-report-is-none`.
    Obligation,
    /// A call edge: `reports/unit:reports/call:app-api-create-report-to-app-tasks-generate-report`.
    Call,
    /// A configuration read: `reports/unit:reports/config:webhook-url`.
    Config,
    /// A library setting: `reports/unit:reports/setting:celery-task-acks-late`.
    Setting,
    /// A stored class: `reports/unit:reports/stored:app-models-report`.
    Stored,
    /// The flow of a function or module: `reports/unit:reports/flow:app-tasks-generate-report`.
    Flow,
    /// A pack the build used: `reports/unit:reports/pack:celery`.
    Pack,
    /// A rule of a pack, under the package: `celery/rule:effect-celery-app-task-task-delay`.
    Rule,
    /// A service or an outside system, directly under the system and with
    /// no prefix: `reports/worker`, `reports/db`.
    Entity,
    /// A store of an outside system: `reports/db/store:report`.
    Store,
    /// An actor, under the system: `reports/actor:client`.
    Actor,
    /// A port of an entity: `reports/api/port:create-report`.
    Port,
    /// A wire, under its required port: `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`.
    Wire,
    /// A state variable: `reports/db/store:report/var:status`.
    StateVar,
    /// The machine of a state variable: `reports/db/store:report/var:status/machine:status`.
    Machine,
    /// A predicate: `reports/worker/pred:app-tasks-generate-report-condition-report-is-none`.
    Predicate,
    /// The behavior of a provided port: `reports/worker/beh:generate-report`.
    Behavior,
    /// A node of a behavior: `reports/worker/beh:generate-report/n:callee-s-get`.
    Node,
    /// A move of a behavior: `reports/worker/beh:generate-report/move:callee-s-commit-0`.
    Move,
    /// A case of a behavior's summary: `reports/worker/beh:generate-report/case:upload-fails`.
    Case,
    /// A term of the project's vocabulary, under the system: `reports/term:report`.
    Term,
    /// A level of the ladder, under the system: `reports/level:goal`.
    Level,
    /// A step class, under its level: `reports/level:goal/class:client-api-create-report`.
    StepClass,
    /// A component of a build unit's code, under the system: `reports/component:app-models`.
    Component,
}

impl Kind {
    const ALL: [Kind; 30] = [
        Kind::Unit,
        Kind::Pin,
        Kind::Site,
        Kind::Entry,
        Kind::Effect,
        Kind::Field,
        Kind::Obligation,
        Kind::Call,
        Kind::Config,
        Kind::Setting,
        Kind::Stored,
        Kind::Flow,
        Kind::Pack,
        Kind::Rule,
        Kind::Entity,
        Kind::Store,
        Kind::Actor,
        Kind::Port,
        Kind::Wire,
        Kind::StateVar,
        Kind::Machine,
        Kind::Predicate,
        Kind::Behavior,
        Kind::Node,
        Kind::Move,
        Kind::Case,
        Kind::Term,
        Kind::Level,
        Kind::StepClass,
        Kind::Component,
    ];

    /// The prefix of the kind's segment; an entity's segment has none.
    fn prefix(self) -> Option<&'static str> {
        Some(match self {
            Kind::Unit => "unit",
            Kind::Pin => "pin",
            Kind::Site => "site",
            Kind::Entry => "entry",
            Kind::Effect => "effect",
            Kind::Field => "field",
            Kind::Obligation => "ob",
            Kind::Call => "call",
            Kind::Config => "config",
            Kind::Setting => "setting",
            Kind::Stored => "stored",
            Kind::Flow => "flow",
            Kind::Pack => "pack",
            Kind::Rule => "rule",
            Kind::Entity => return None,
            Kind::Store => "store",
            Kind::Actor => "actor",
            Kind::Port => "port",
            Kind::Wire => "wire",
            Kind::StateVar => "var",
            Kind::Machine => "machine",
            Kind::Predicate => "pred",
            Kind::Behavior => "beh",
            Kind::Node => "n",
            Kind::Move => "move",
            Kind::Case => "case",
            Kind::Term => "term",
            Kind::Level => "level",
            Kind::StepClass => "class",
            Kind::Component => "component",
        })
    }

    fn from_prefix(prefix: &str) -> Option<Kind> {
        Kind::ALL
            .into_iter()
            .find(|kind| kind.prefix() == Some(prefix))
    }
}

/// A name in the slug alphabet: `[a-z0-9]+(-[a-z0-9]+)*`, with at least one
/// letter. Made from a code name by [`slugify`], and from nothing else.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Slug(String);

impl Slug {
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The slug of a code name: ASCII letters lowercased, digits kept, and each
/// run of other characters made one hyphen, with none at either end.
/// `None` when the name has no ASCII letter.
#[must_use]
pub fn slugify(code_name: &str) -> Option<Slug> {
    let mut slug = String::with_capacity(code_name.len());
    for c in code_name.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    if slug.ends_with('-') {
        slug.pop();
    }
    parse_slug(&slug, 0).is_ok().then_some(Slug(slug))
}

/// A semantic ID. Its order is the byte order of its text.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Id(String);

impl Id {
    /// Accepts only the canonical form; nothing is normalized.
    ///
    /// # Errors
    ///
    /// When `text` is not an ID: the error names the reason and its place.
    pub fn parse(text: &str) -> Result<Id, IdError> {
        let mut at = 0;
        for (index, segment) in text.split('/').enumerate() {
            parse_segment(segment, at, index).map_err(|(span, reason)| IdError {
                input: text.to_owned(),
                span,
                reason,
            })?;
            at += segment.len() + 1;
        }
        Ok(Id(text.to_owned()))
    }

    /// The ID of a system, named after its project.
    #[must_use]
    pub fn root(name: &Slug) -> Id {
        Id(name.0.clone())
    }

    /// # Panics
    ///
    /// When `kind` is [`Kind::Entity`] and `self` is no system: an entity
    /// lies directly under its system.
    #[must_use]
    pub fn child(&self, kind: Kind, slug: &Slug) -> Id {
        if let Some(prefix) = kind.prefix() {
            return Id(format!("{}/{prefix}:{}", self.0, slug.0));
        }
        assert!(
            !self.0.contains('/'),
            "an entity lies directly under its system, and `{self}` is no system"
        );
        Id(format!("{}/{}", self.0, slug.0))
    }

    /// The ID this one lies under; `None` for a system.
    #[must_use]
    pub fn parent(&self) -> Option<Id> {
        let (parent, _) = self.0.rsplit_once('/')?;
        Some(Id(parent.to_owned()))
    }

    /// The kind its last segment names; `None` for a system.
    #[must_use]
    pub fn kind(&self) -> Option<Kind> {
        let (_, segment) = self.0.rsplit_once('/')?;
        match segment.split_once(':') {
            Some((prefix, _)) => Kind::from_prefix(prefix),
            None => Some(Kind::Entity),
        }
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for Id {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Id, D::Error> {
        let text = String::deserialize(deserializer)?;
        Id::parse(&text).map_err(serde::de::Error::custom)
    }
}

/// Why a text is not an ID, at the byte span of `input` that shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdError {
    pub input: String,
    pub span: Range<usize>,
    pub reason: IdReason,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdReason {
    EmptySegment,
    KindOnRoot,
    MissingKind,
    UnknownKind,
    EmptySlug,
    BadCharacter,
    BadHyphen,
    NoLetter,
}

impl fmt::Display for IdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let shown = &self.input[self.span.clone()];
        let explanation = match self.reason {
            IdReason::EmptySegment => {
                "a segment is empty; look for a doubled or trailing `/`".to_owned()
            }
            IdReason::KindOnRoot => {
                "the first segment is the system's name and takes no kind".to_owned()
            }
            IdReason::MissingKind => format!(
                "`{shown}` has no kind; write it as `<kind>:<slug>`; only an entity, directly under the system, has none"
            ),
            IdReason::UnknownKind => {
                let kinds: Vec<&str> = Kind::ALL.into_iter().filter_map(Kind::prefix).collect();
                format!(
                    "`{shown}` is not a kind; the kinds are {}",
                    kinds.join(", ")
                )
            }
            IdReason::EmptySlug => "the slug after the kind is empty".to_owned(),
            IdReason::BadCharacter => format!(
                "`{shown}` is not allowed in a slug, which has only a-z, 0-9 and single hyphens"
            ),
            IdReason::BadHyphen => {
                "a hyphen in a slug must stand between two letters or digits".to_owned()
            }
            IdReason::NoLetter => format!("the slug `{shown}` has no letter"),
        };
        let (input, at) = (&self.input, self.span.start);
        write!(f, "invalid ID `{input}` at byte {at}: {explanation}")
    }
}

impl std::error::Error for IdError {}

type Fault = (Range<usize>, IdReason);

/// Parses segment `index` of an ID: the system's name at 0, an entity or a
/// kinded segment at 1, a kinded segment below.
fn parse_segment(segment: &str, at: usize, index: usize) -> Result<(), Fault> {
    if segment.is_empty() {
        return Err((at..at, IdReason::EmptySegment));
    }
    if index == 0 {
        if let Some(colon) = segment.find(':') {
            return Err((at + colon..at + colon + 1, IdReason::KindOnRoot));
        }
        return parse_slug(segment, at);
    }
    let Some((prefix, slug)) = segment.split_once(':') else {
        if index == 1 {
            return parse_slug(segment, at);
        }
        return Err((at..at + segment.len(), IdReason::MissingKind));
    };
    if Kind::from_prefix(prefix).is_none() {
        return Err((at..at + prefix.len(), IdReason::UnknownKind));
    }
    let slug_at = at + prefix.len() + 1;
    if slug.is_empty() {
        return Err((slug_at..slug_at, IdReason::EmptySlug));
    }
    parse_slug(slug, slug_at)
}

/// The one definition of the slug alphabet; `slug` starts at byte `at` of
/// the text being parsed.
fn parse_slug(slug: &str, at: usize) -> Result<(), Fault> {
    for (i, c) in slug.char_indices() {
        let span = at + i..at + i + c.len_utf8();
        match c {
            'a'..='z' | '0'..='9' => {}
            '-' => {
                if i == 0 || i + 1 == slug.len() || slug[..i].ends_with('-') {
                    return Err((span, IdReason::BadHyphen));
                }
            }
            _ => return Err((span, IdReason::BadCharacter)),
        }
    }
    if !slug.bytes().any(|b| b.is_ascii_lowercase()) {
        return Err((at..at + slug.len(), IdReason::NoLetter));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
