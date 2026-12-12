//! Stage 4's tasks (specification 9.3): what the LLM is asked about one
//! unit, rendered from the records it answers about, with the schema its
//! answer is constrained to and the key an accepted answer is kept under.

use std::collections::BTreeSet;
use std::fmt::Write;

use mental_extract::{Facts, Mechanical};
use mental_model::{Behavior, Entity, EntityKind, Id, Kind, Level, PortKind, StepClass, Term};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ledger::Template;
use crate::stage4::answer::{
    CharterAnswer, GroupAnswer, NamesAnswer, StepAnswer, SummaryAnswer, TermAnswer,
    VocabularyAnswer,
};
use crate::stage4::checks::{Failure, own_slug};
use crate::stage4::schema::schema;

const SYSTEM: &str = include_str!("../../prompts/system.md");
const VOCABULARY: &str = include_str!("../../prompts/vocabulary.md");
const NAME: &str = include_str!("../../prompts/name.md");
const SUMMARIZE: &str = include_str!("../../prompts/summarize.md");
const STEP: &str = include_str!("../../prompts/step.md");
const CHARTER: &str = include_str!("../../prompts/charter.md");
const GROUP: &str = include_str!("../../prompts/group.md");
const REPAIR: &str = include_str!("../../prompts/repair.md");
/// Each template's version and hash, one `<template> <version> <blake3>`
/// line each; a test holds every hash to its template.
pub(crate) const LOCK: &str = include_str!("../../prompts.lock");

/// Names, step names, charters and the vocabulary: short answers a small
/// model gives well.
const SMALL: (&str, &str) = ("claude-haiku-5-5", "low");
/// Summaries and groups, and their repairs, which must split a graph's
/// paths, or a unit's modules, exactly.
const STRONG: (&str, &str) = ("claude-sonnet-5-5", "medium");

/// What a task asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Vocabulary,
    Name,
    Summarize,
    Step,
    Charter,
    Group,
    /// Its unit's task again, with the failed answer and what failed.
    Repair,
}

impl Role {
    #[must_use]
    pub fn word(self) -> &'static str {
        match self {
            Role::Vocabulary => "vocabulary",
            Role::Name => "name",
            Role::Summarize => "summarize",
            Role::Step => "step",
            Role::Charter => "charter",
            Role::Group => "group",
            Role::Repair => "repair",
        }
    }
}

/// One call to the LLM. What stays the same across calls comes first, in
/// `prefix`, so prompt caching serves it; the unit comes last, in `slice`.
#[derive(Clone, Debug, PartialEq)]
pub struct Task {
    pub role: Role,
    /// The system for the vocabulary, the records for names, the step
    /// classes for step names, the level for its charter, the behavior for
    /// a summary, and a build unit's first component for its group.
    pub subject: Vec<Id>,
    /// The system prompt, the role's template, the glossary and the
    /// answer schema.
    pub prefix: String,
    pub slice: String,
    pub schema: Value,
    /// The key of the unit's accepted answer (specification 9.4): for a
    /// summary, its content without the model and effort; for names, step
    /// names, a charter and the vocabulary, the IDs they are about; for a
    /// group, the IDs of its unit's default split. A repair keeps its
    /// unit's.
    pub key: String,
    pub model: &'static str,
    pub effort: &'static str,
    /// The failed tries of its unit before it: 0 for a first task, and n
    /// for the repair after the n-th failed try.
    pub tries: usize,
}

impl Task {
    /// The role that first asks the task's unit, which a repair is about
    /// too: the vocabulary of the system, the summary of a behavior, the
    /// step name of a step class, the charter of a level, the group of a
    /// build unit's components, or the name of any other record.
    #[must_use]
    pub fn unit_role(&self) -> Role {
        match self.subject[0].kind() {
            None => Role::Vocabulary,
            Some(Kind::Behavior) => Role::Summarize,
            Some(Kind::StepClass) => Role::Step,
            Some(Kind::Level) => Role::Charter,
            Some(Kind::Component) => Role::Group,
            Some(_) => Role::Name,
        }
    }

    /// The task as a message names it, such as: the summarize task about
    /// `reports/api/beh:get-report`.
    #[must_use]
    pub fn about(&self) -> String {
        let subject: Vec<String> = self.subject.iter().map(|id| format!("`{id}`")).collect();
        let role = self.unit_role().word();
        format!("the {role} task about {}", subject.join(", "))
    }

    /// The hash of the task as it is asked, which tells apart what its key
    /// does not: a unit's first task from its repairs, each repair from the
    /// next even when they read alike, and a task from the one the unit is
    /// asked once its code changes.
    #[must_use]
    pub fn hash(&self) -> String {
        let tries = self.tries.to_string();
        key(&[self.role.word(), &self.prefix, &self.slice, &tries])
    }
}

/// The vocabulary task of `system`: its README, the terms `kept` from an
/// earlier vocabulary, its entry points, its stores with their state
/// variables, and the files of `files`, each a path and its text, that any
/// of them stands in, whole, so a term can quote any line of them. Its key
/// is the system's, whatever it shows.
pub(crate) fn render_vocabulary(
    system: &Id,
    derived: &Mechanical,
    files: &[(String, String)],
    readme: Option<&str>,
    kept: &[TermAnswer],
) -> Task {
    let mut slice = String::new();
    if let Some(readme) = readme {
        slice.push_str(&section("readme", readme));
    }
    if !kept.is_empty() {
        slice.push_str(&section("kept-terms", &lines(kept.iter())));
    }
    let entries = derived
        .ports
        .iter()
        .filter(|port| matches!(port.kind, PortKind::Provided { .. }));
    slice.push_str(&section("entry-points", &lines(entries.clone())));
    let stores = lines(derived.stores.iter()) + &lines(derived.state_vars.iter());
    slice.push_str(&section("stores", &stores));
    let anchored: BTreeSet<&Id> = (entries.map(|port| &port.id))
        .chain(derived.stores.iter().map(|store| &store.id))
        .chain(derived.state_vars.iter().map(|var| &var.id))
        .collect();
    slice.push_str(&anchors(&anchored, derived));
    let paths: BTreeSet<&str> = (derived.anchors.iter())
        .filter(|anchor| anchored.contains(&anchor.id))
        .map(|anchor| anchor.path.as_str())
        .collect();
    for (path, text) in files
        .iter()
        .filter(|(path, _)| paths.contains(path.as_str()))
    {
        let text = text.strip_suffix('\n').unwrap_or(text);
        write!(slice, "<file path=\"{path}\">\n{text}\n</file>\n\n")
            .expect("a String takes any text");
    }
    let schema = schema::<VocabularyAnswer>();
    Task {
        role: Role::Vocabulary,
        subject: vec![system.clone()],
        prefix: prefix(VOCABULARY, None, &schema),
        slice,
        schema,
        key: key(&["vocabulary", system.as_str()]),
        model: SMALL.0,
        effort: SMALL.1,
        tries: 0,
    }
}

/// The task naming `records`, entities, ports, state variables, predicates
/// or moves of `derived`, with `terms` as the glossary. Its key holds only
/// the records' IDs, so a name is kept while its record exists.
///
/// # Panics
///
/// When a record is none of those in `derived`.
pub(crate) fn render_names(records: &[Id], derived: &Mechanical, terms: &[Term]) -> Task {
    let line = |id: &Id| {
        (derived.entities.iter().find(|r| r.id == *id).map(json))
            .or_else(|| derived.ports.iter().find(|r| r.id == *id).map(json))
            .or_else(|| derived.state_vars.iter().find(|r| r.id == *id).map(json))
            .or_else(|| derived.predicates.iter().find(|r| r.id == *id).map(json))
            .or_else(|| derived.moves.iter().find(|r| r.id == *id).map(json))
            .expect("a name task names records of the mechanical model")
    };
    let listed: String = records.iter().map(|id| line(id) + "\n").collect();
    let mut slice = section("records", &listed);
    slice.push_str(&anchors(&records.iter().collect(), derived));
    let ids = records.iter().map(Id::as_str);
    let schema = schema::<NamesAnswer>();
    Task {
        role: Role::Name,
        subject: records.to_vec(),
        prefix: prefix(NAME, Some(terms), &schema),
        slice,
        schema,
        key: key(&std::iter::once("name").chain(ids).collect::<Vec<_>>()),
        model: SMALL.0,
        effort: SMALL.1,
        tries: 0,
    }
}

/// A child of a step class as a step task shows it, or a class of a level
/// as a charter task does: its ID and its name, with what it is for when it
/// is a step class.
#[derive(Serialize)]
pub(crate) struct Named<'a> {
    pub(crate) id: &'a Id,
    pub(crate) name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) so_that: Option<&'a str>,
}

/// The task naming `classes`, step classes, from `children`, the named
/// children of them all, with `terms` as the glossary. Its key holds only
/// the classes' IDs, as a names task's does.
pub(crate) fn render_steps(classes: &[&StepClass], children: &[Named], terms: &[Term]) -> Task {
    let mut slice = section("classes", &lines(classes.iter().copied()));
    slice.push_str(&section("children", &lines(children.iter())));
    let ids = classes.iter().map(|class| class.id.as_str());
    let schema = schema::<StepAnswer>();
    Task {
        role: Role::Step,
        subject: classes.iter().map(|class| class.id.clone()).collect(),
        prefix: prefix(STEP, Some(terms), &schema),
        slice,
        schema,
        key: key(&std::iter::once("step").chain(ids).collect::<Vec<_>>()),
        model: SMALL.0,
        effort: SMALL.1,
        tries: 0,
    }
}

/// The task writing the charter of `level` from `classes`, its classes
/// with their names, with `terms` as the glossary. Its key holds only the
/// level's ID, so a charter is kept while its level exists.
pub(crate) fn render_charter(level: &Level, classes: &[Named], terms: &[Term]) -> Task {
    let mut slice = section("level", &json(level));
    slice.push_str(&section("classes", &lines(classes.iter())));
    let schema = schema::<CharterAnswer>();
    Task {
        role: Role::Charter,
        subject: vec![level.id.clone()],
        prefix: prefix(CHARTER, Some(terms), &schema),
        slice,
        schema,
        key: key(&[Role::Charter.word(), level.id.as_str()]),
        model: SMALL.0,
        effort: SMALL.1,
        tries: 0,
    }
}

/// A call from a function of one module to a function of another, as a
/// group task shows it.
#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct Edge<'a> {
    from: &'a str,
    to: &'a str,
}

/// The task grouping `split`, the default components of one build unit,
/// each one module or the modules that share its slug, into named
/// components, with each call of `facts` between two of their modules
/// once, and `terms` as the glossary. Its key holds only the split's IDs,
/// so a group is kept while its unit's modules are.
pub(crate) fn render_group(split: &[&Entity], facts: &Facts, terms: &[Term]) -> Task {
    let modules: BTreeSet<&str> = (split.iter())
        .flat_map(|&entity| component(entity).1.iter().map(String::as_str))
        .collect();
    let edges: BTreeSet<Edge> = (facts.calls.iter())
        .map(|call| Edge {
            from: &call.from.module,
            to: &call.to.module,
        })
        .filter(|edge| {
            edge.from != edge.to && modules.contains(edge.from) && modules.contains(edge.to)
        })
        .collect();
    let mut slice = section("components", &lines(split.iter().copied()));
    slice.push_str(&section("calls", &lines(edges.iter())));
    let ids = split.iter().map(|component| component.id.as_str());
    let schema = schema::<GroupAnswer>();
    Task {
        role: Role::Group,
        subject: vec![split[0].id.clone()],
        prefix: prefix(GROUP, Some(terms), &schema),
        slice,
        schema,
        key: key(&std::iter::once(Role::Group.word())
            .chain(ids)
            .collect::<Vec<_>>()),
        model: STRONG.0,
        effort: STRONG.1,
        tries: 0,
    }
}

/// The build unit and the modules of `entity`, a component.
///
/// # Panics
///
/// When `entity` is no component: stage 6 makes only components.
pub(crate) fn component(entity: &Entity) -> (&Id, &BTreeSet<String>) {
    let EntityKind::Component { unit, modules } = &entity.kind else {
        panic!("stage 6 makes only components");
    };
    (unit, modules)
}

/// The task summarizing `behavior` of `derived`, with `terms` as the
/// glossary: its nodes and edges, the predicates they decide, and the
/// anchors of the behavior and its predicates.
pub(crate) fn render_summary(behavior: &Behavior, derived: &Mechanical, terms: &[Term]) -> Task {
    let decided: BTreeSet<&Id> = behavior.nodes.iter().flat_map(|n| &n.decides).collect();
    let predicates = (derived.predicates.iter()).filter(|p| decided.contains(&p.id));
    let mut slice = format!(
        "<behavior id=\"{}\" port=\"{}\">\n\n",
        behavior.id, behavior.port
    );
    slice.push_str(&section("nodes", &lines(behavior.nodes.iter())));
    slice.push_str(&section("edges", &lines(behavior.edges.iter())));
    slice.push_str(&section("predicates", &lines(predicates)));
    let mut anchored = decided;
    anchored.insert(&behavior.id);
    slice.push_str(&anchors(&anchored, derived));
    slice.push_str("</behavior>\n");
    let schema = schema::<SummaryAnswer>();
    let prefix = prefix(SUMMARIZE, Some(terms), &schema);
    Task {
        role: Role::Summarize,
        subject: vec![behavior.id.clone()],
        key: key(&[Role::Summarize.word(), &prefix, &slice]),
        prefix,
        slice,
        schema,
        model: STRONG.0,
        effort: STRONG.1,
        tries: 0,
    }
}

/// The repair of `unit`, the task whose `answer` failed `failures`: the
/// same call with the answer and each failure appended, so it keeps the
/// unit's prefix, schema, model and key.
pub(crate) fn render_repair(unit: &Task, answer: &Value, failures: &[Failure]) -> Task {
    let mut failed = String::new();
    for failure in failures {
        writeln!(failed, "- {}", failure.message).expect("a String takes any text");
    }
    let slice = format!(
        "{}\n{REPAIR}\n{}{}",
        unit.slice,
        section("answer", &answer.to_string()),
        section("failures", &failed)
    );
    Task {
        role: Role::Repair,
        slice,
        ..unit.clone()
    }
}

/// The template `role` is asked with, with the version and hash of its
/// line in [`LOCK`].
pub(crate) fn template(role: Role) -> Template {
    let name = format!("{}.md", role.word());
    let line = (LOCK.lines())
        .find_map(|line| line.strip_prefix(&format!("{name} ")))
        .expect("prompts.lock has a line for each template, as a test checks");
    let (version, hash) = line
        .split_once(' ')
        .expect("a lock line is `<template> <version> <blake3>`, as a test checks");
    Template {
        name,
        version: version
            .parse()
            .expect("a lock line's version is a number, as a test checks"),
        hash: hash.to_owned(),
    }
}

/// The stable part of a task: the system prompt, `template`, the glossary
/// of `terms` when the task has one, and `schema`.
fn prefix(template: &str, terms: Option<&[Term]>, schema: &Value) -> String {
    let mut prefix = format!("{SYSTEM}\n{template}\n");
    if let Some(terms) = terms {
        let mut glossary = String::new();
        for term in terms {
            let word = own_slug(&term.id).replace('-', " ");
            writeln!(glossary, "- {word}: {}", term.sense).expect("a String takes any text");
        }
        prefix.push_str(&section("glossary", &glossary));
    }
    let schema = serde_json::to_string_pretty(schema).expect("a JSON value serializes");
    prefix + &section("answer-schema", &schema)
}

/// `body` between the tags `name`, each on a line of its own.
fn section(name: &str, body: &str) -> String {
    let body = body.strip_suffix('\n').unwrap_or(body);
    format!("<{name}>\n{body}\n</{name}>\n\n")
}

/// One JSON line per record.
fn lines<'a, T: Serialize + 'a>(records: impl Iterator<Item = &'a T>) -> String {
    records.map(|record| json(record) + "\n").collect()
}

/// An anchor as a task shows it: without its line numbers, which move
/// whenever code above it changes and would re-key a summary that didn't.
#[derive(Serialize)]
struct Quoted<'a> {
    id: &'a Id,
    path: &'a str,
    quote: &'a str,
}

/// The anchors of `records` in `derived`, as a section of JSON lines.
fn anchors(records: &BTreeSet<&Id>, derived: &Mechanical) -> String {
    let quoted: Vec<Quoted> = (derived.anchors.iter())
        .filter(|anchor| records.contains(&anchor.id))
        .map(|anchor| Quoted {
            id: &anchor.id,
            path: &anchor.path,
            quote: &anchor.quote,
        })
        .collect();
    section("anchors", &lines(quoted.iter()))
}

fn json<T: Serialize>(record: &T) -> String {
    serde_json::to_string(record).expect("a record serializes, its map keys all strings")
}

/// The hex blake3 hash of `parts`, each with its length before it, so no
/// two lists of parts hash alike by sharing their concatenation.
pub(super) fn key(parts: &[&str]) -> String {
    let mut hasher = blake3::Hasher::new();
    for part in parts {
        hasher.update(&(part.len() as u64).to_le_bytes());
        hasher.update(part.as_bytes());
    }
    hasher.finalize().to_hex().to_string()
}
