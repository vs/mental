//! The checks an answer passes before stage 4 accepts it (specification
//! 9.2): a summary's guards and each case's reaches are compared with the
//! reach conditions of the behavior's nodes; a term's quote with its file,
//! a name's words with what its record touches, and a goal's or an
//! outcome's with the names of the systems and packages it never says.

mod reach;
#[cfg(test)]
pub(super) mod tests;
mod words;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use biodivine_lib_bdd::Bdd;
use mental_model::{
    Behavior, Entity, EntityKind, Guard, Id, Kind, NodeKind, PackUse, Predicate, SummaryCase,
    slugify,
};
use serde::{Deserialize, Serialize};

use crate::stage4::answer::{CaseAnswer, SummaryAnswer};
use reach::Reach;
pub(crate) use words::{
    Phrases, check_barrier, check_name, check_terms, class_footprint, component_footprint,
    footprint, holding, own_slug,
};

/// What an answer is checked for; a summary's checks in the order they run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Check {
    /// The guards split the paths that reach an exit, each path into one case.
    GuardAlgebra,
    /// Each case holds on some path.
    Witness,
    /// A case lists each effect, call and exit all its paths reach, and no
    /// other, and all its paths leave the behavior the same ways.
    Agreement,
    /// Every node some path reaches is listed by a case, and a case lists a
    /// condition, loop or handler only where its paths reach it.
    Coverage,
    /// Names, guards and reaches are well formed and name the behavior's
    /// own predicates and nodes; a names answer names each record its task
    /// lists once, and no other.
    Ids,
    /// A term has an ID, and its quote stands in its file as whole lines.
    Vocabulary,
    /// A name's words that are terms or code names belong to what its
    /// record touches; a name, and a charter's readers and question, hold
    /// an ASCII letter.
    Names,
    /// A goal's or an outcome's name and purpose say no system or package
    /// the project uses.
    Barrier,
    /// The answer reads as its task's answer schema.
    Schema,
}

impl fmt::Display for Check {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Check::GuardAlgebra => "guard algebra",
            Check::Witness => "witness",
            Check::Agreement => "agreement",
            Check::Coverage => "coverage",
            Check::Ids => "IDs",
            Check::Vocabulary => "vocabulary",
            Check::Names => "names",
            Check::Barrier => "barrier",
            Check::Schema => "schema",
        })
    }
}

/// Why an answer is turned down: the check, the case when one is to blame,
/// and a message that says how to fix it; a summary's names an assignment.
#[derive(Debug)]
pub struct Failure {
    pub check: Check,
    pub case: Option<Id>,
    pub message: String,
}

/// The words a goal or an outcome never says: the own slug of each system
/// of `entities` and the name of each package of `packs`, as slugs.
pub(crate) fn barrier_words(entities: &[Entity], packs: &[PackUse]) -> BTreeSet<String> {
    let systems = (entities.iter())
        .filter(|entity| entity.kind == EntityKind::System)
        .map(|system| own_slug(&system.id).to_owned());
    let packages = (packs.iter())
        .filter_map(|pack| slugify(&pack.package))
        .map(|slug| slug.as_str().to_owned());
    systems.chain(packages).collect()
}

pub(crate) fn failure(check: Check, case: Option<&Id>, message: fmt::Arguments) -> Failure {
    Failure {
        check,
        case: case.cloned(),
        message: format!("{check}: {message}"),
    }
}

/// A case of the answer once its IDs check out, with the condition its
/// guard stands for among the paths that reach an exit.
struct Checked {
    case: SummaryCase,
    condition: Bdd,
}

/// Checks `answer`, a summary of `behavior`, whose nodes decide
/// `predicates`; its cases once every check passes, else every failure.
pub(crate) fn check_summary(
    behavior: &Behavior,
    predicates: &[&Predicate],
    answer: &SummaryAnswer,
) -> Result<Vec<SummaryCase>, Vec<Failure>> {
    let reach = Reach::new(behavior, predicates);
    let parsed = parse(behavior, &reach, answer)?;
    let cases = conditions(&reach, parsed)?;
    let mut failures = guard_algebra(&reach, &cases);
    failures.extend(witness(&reach, &cases));
    failures.extend(agreement(behavior, &reach, &cases));
    failures.extend(coverage(behavior, &reach, &cases));
    if failures.is_empty() {
        Ok(cases.into_iter().map(|checked| checked.case).collect())
    } else {
        Err(failures)
    }
}

/// Each case of `answer` with the condition of its guard, `None` on the
/// otherwise case, or every failure of the IDs check.
fn parse(
    behavior: &Behavior,
    reach: &Reach,
    answer: &SummaryAnswer,
) -> Result<Vec<(SummaryCase, Option<Bdd>)>, Vec<Failure>> {
    let example = reach.witness(reach.feasible());
    let nodes: BTreeSet<&Id> = behavior.nodes.iter().map(|node| &node.id).collect();
    let mut slugs: BTreeMap<String, &str> = BTreeMap::new();
    let mut failures = Vec::new();
    let mut parsed = Vec::new();
    for written in &answer.cases {
        let name = &written.name;
        let mut fail = |case: Option<&Id>, problem: fmt::Arguments| {
            let message = format_args!(
                "case `{name}` {problem}. One path to check the fixed case on is under `{example}`"
            );
            failures.push(failure(Check::Ids, case, message));
        };
        let Some(slug) = slugify(name) else {
            let problem = "has no ID, as its name has no ASCII letter; name it in words";
            fail(None, format_args!("{problem}"));
            continue;
        };
        let id = behavior.id.child(Kind::Case, &slug);
        if let Some(first) = slugs.insert(slug.as_str().to_owned(), name) {
            let problem =
                format!("has the ID `{id}`, as case `{first}` does; tell the names apart");
            fail(Some(&id), format_args!("{problem}"));
        }
        let (guard, condition) = parse_guard(reach, written).unwrap_or_else(|problem| {
            fail(Some(&id), format_args!("{problem}"));
            (None, None)
        });
        let (reaches, problems) = parse_reaches(behavior, &nodes, written);
        for problem in problems {
            fail(Some(&id), format_args!("{problem}"));
        }
        let name = name.clone();
        parsed.push((
            SummaryCase {
                id,
                name,
                guard,
                reaches,
            },
            condition,
        ));
    }
    if failures.is_empty() {
        Ok(parsed)
    } else {
        Err(failures)
    }
}

/// The guard of `written` and its condition, both `None` on the otherwise
/// case, or what is wrong with it.
fn parse_guard(
    reach: &Reach,
    written: &CaseAnswer,
) -> Result<(Option<Guard>, Option<Bdd>), String> {
    if written.guard.is_empty() {
        return Ok((None, None));
    }
    let guard: Guard = written
        .guard
        .parse()
        .map_err(|error| format!("has a malformed guard: {error}"))?;
    let condition = reach.guard(&guard).map_err(|unknown| {
        format!(
            "names `{unknown}` in its guard, which is no predicate its behavior's nodes decide; \
             use only those"
        )
    })?;
    Ok((Some(guard), Some(condition)))
}

/// The node IDs `written` lists, and what is wrong with each one that is
/// not a node of `behavior`, whose nodes are `nodes`.
fn parse_reaches(
    behavior: &Behavior,
    nodes: &BTreeSet<&Id>,
    written: &CaseAnswer,
) -> (BTreeSet<Id>, Vec<String>) {
    let mut reaches = BTreeSet::new();
    let mut problems = Vec::new();
    for text in &written.reaches {
        match Id::parse(text) {
            Ok(node) if nodes.contains(&node) => {
                reaches.insert(node);
            }
            Ok(_) => problems.push(format!(
                "lists `{text}`, which is no node of `{}`; list only its node IDs",
                behavior.id
            )),
            Err(error) => problems.push(format!("lists `{text}`, which is no ID: {error}")),
        }
    }
    (reaches, problems)
}

/// Each case with its condition among the paths that reach an exit; the
/// otherwise case's is what no other case's guard allows.
fn conditions(
    reach: &Reach,
    parsed: Vec<(SummaryCase, Option<Bdd>)>,
) -> Result<Vec<Checked>, Vec<Failure>> {
    let feasible = reach.feasible();
    let otherwise: Vec<&SummaryCase> = parsed
        .iter()
        .filter(|(_, g)| g.is_none())
        .map(|(case, _)| case)
        .collect();
    if let [first, second, ..] = otherwise.as_slice() {
        let example = reach.witness(feasible);
        let message = format_args!(
            "case `{}` and case `{}` both have no guard, so both would hold under `{example}`; \
             give every case but one a guard",
            first.name, second.name
        );
        return Err(vec![failure(
            Check::GuardAlgebra,
            Some(&second.id),
            message,
        )]);
    }
    let rest = unguarded(
        feasible,
        parsed.iter().filter_map(|(_, guard)| guard.as_ref()),
    );
    Ok(parsed
        .into_iter()
        .map(|(case, condition)| {
            let condition = condition.map_or_else(|| rest.clone(), |g| feasible.and(&g));
            Checked { case, condition }
        })
        .collect())
}

/// The paths among `feasible` that none of `guards` allows.
fn unguarded<'g>(feasible: &Bdd, guards: impl Iterator<Item = &'g Bdd>) -> Bdd {
    guards.fold(feasible.clone(), |rest, guard| rest.and_not(guard))
}

/// A gap where no case holds and no otherwise case takes it, and an
/// overlap where two guards hold at once.
fn guard_algebra(reach: &Reach, cases: &[Checked]) -> Vec<Failure> {
    let guarded: Vec<&Checked> = cases.iter().filter(|c| c.case.guard.is_some()).collect();
    let mut failures = Vec::new();
    if guarded.len() == cases.len() {
        let gap = unguarded(reach.feasible(), guarded.iter().map(|c| &c.condition));
        if !gap.is_false() {
            let message = format_args!(
                "no case holds under `{}`; add a case for it, or leave one case's guard empty \
                 to make it the otherwise case",
                reach.witness(&gap)
            );
            failures.push(failure(Check::GuardAlgebra, None, message));
        }
    }
    for (at, first) in guarded.iter().enumerate() {
        for second in &guarded[at + 1..] {
            let both = first.condition.and(&second.condition);
            if !both.is_false() {
                let message = format_args!(
                    "case `{}` and case `{}` both hold under `{}`; narrow one guard so each \
                     path falls in one case",
                    first.case.name,
                    second.case.name,
                    reach.witness(&both)
                );
                failures.push(failure(Check::GuardAlgebra, Some(&second.case.id), message));
            }
        }
    }
    failures
}

/// A case that holds on no path that reaches an exit.
fn witness(reach: &Reach, cases: &[Checked]) -> Vec<Failure> {
    let example = reach.witness(reach.feasible());
    let empty = cases.iter().filter(|checked| checked.condition.is_false());
    empty
        .map(|checked| {
            let name = &checked.case.name;
            let message = if checked.case.guard.is_some() {
                format!(
                    "case `{name}` holds on no path that reaches an exit, as under `{example}` it \
                     does not; rewrite its guard or remove the case"
                )
            } else {
                format!(
                    "case `{name}` has no guard, but the other cases hold on every path, as under \
                     `{example}`; remove it"
                )
            };
            failure(
                Check::Witness,
                Some(&checked.case.id),
                format_args!("{message}"),
            )
        })
        .collect()
}

/// Whether a case lists a node of `kind` exactly where all its paths
/// reach it: an effect, a call or an exit. A condition, loop or handler is
/// checked by coverage alone.
fn must_agree(kind: NodeKind) -> bool {
    match kind {
        NodeKind::Read
        | NodeKind::Write
        | NodeKind::Flush
        | NodeKind::Send
        | NodeKind::Request
        | NodeKind::Clock
        | NodeKind::Random
        | NodeKind::Call
        | NodeKind::Exit => true,
        NodeKind::Condition | NodeKind::Loop | NodeKind::Handler => false,
    }
}

/// A case that lists an effect, call or exit some of its paths miss, or
/// leaves out one all of them reach, and one whose paths leave the
/// behavior in different ways.
fn agreement(behavior: &Behavior, reach: &Reach, cases: &[Checked]) -> Vec<Failure> {
    let mut failures = Vec::new();
    let possible = cases.iter().filter(|checked| !checked.condition.is_false());
    for Checked { case, condition } in possible {
        for (leaving, exit) in reach.exits() {
            let hit = condition.and(exit);
            let miss = condition.and_not(exit);
            if !hit.is_false() && !miss.is_false() {
                let message = format_args!(
                    "case `{}` leaves by {leaving} under `{}` but not under `{}`; split it into a \
                     case that leaves that way and one that does not",
                    case.name,
                    reach.witness(&hit),
                    reach.witness(&miss)
                );
                failures.push(failure(Check::Agreement, Some(&case.id), message));
            }
        }
        for node in behavior.nodes.iter().filter(|node| must_agree(node.kind)) {
            let (id, name) = (&node.id, &case.name);
            let hit = condition.and(reach.reach(id));
            let miss = condition.and_not(reach.reach(id));
            let listed = case.reaches.contains(id);
            let message = if !hit.is_false() && !miss.is_false() {
                format!(
                    "case `{name}` reaches `{id}` under `{}` but not under `{}`; split it into a \
                     case that reaches it and one that does not",
                    reach.witness(&hit),
                    reach.witness(&miss)
                )
            } else if listed && hit.is_false() {
                format!(
                    "case `{name}` lists `{id}`, which none of its paths reach, as under `{}`; \
                     remove it from the case's reaches",
                    reach.witness(&miss)
                )
            } else if !listed && miss.is_false() {
                format!(
                    "case `{name}` leaves out `{id}`, which all its paths reach, as under `{}`; \
                     add it to the case's reaches",
                    reach.witness(&hit)
                )
            } else {
                continue;
            };
            failures.push(failure(
                Check::Agreement,
                Some(&case.id),
                format_args!("{message}"),
            ));
        }
    }
    failures
}

/// A node some path reaches that no case lists, and a condition, loop or
/// handler a case lists where none of its paths reach it.
fn coverage(behavior: &Behavior, reach: &Reach, cases: &[Checked]) -> Vec<Failure> {
    let mut failures = Vec::new();
    for node in &behavior.nodes {
        let reached = reach.feasible().and(reach.reach(&node.id));
        if !reached.is_false() && !cases.iter().any(|c| c.case.reaches.contains(&node.id)) {
            let message = format_args!(
                "no case lists `{}`, which is reached under `{}`; add it to the reaches of the \
                 cases whose paths reach it",
                node.id,
                reach.witness(&reached)
            );
            failures.push(failure(Check::Coverage, None, message));
        }
        if must_agree(node.kind) {
            continue;
        }
        for Checked { case, condition } in cases {
            let reached = condition.and(reach.reach(&node.id));
            if case.reaches.contains(&node.id) && !condition.is_false() && reached.is_false() {
                let message = format_args!(
                    "case `{}` lists `{}`, which none of its paths reach, as under `{}`; remove it \
                     from the case's reaches",
                    case.name,
                    node.id,
                    reach.witness(condition)
                );
                failures.push(failure(Check::Coverage, Some(&case.id), message));
            }
        }
    }
    failures
}
