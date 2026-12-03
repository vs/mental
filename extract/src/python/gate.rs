//! The gate of stage 2 (specification 6.4): which gaps count, grouped by
//! root cause, largest effect first. A gap is a site no fact closes that is unresolved, or that
//! goes into a package with no declaration. It counts when an entry point
//! can reach it: it lies in a function reachable from the entry's handler
//! along call edges, or at module or class level, or on a decorator, base
//! class or escape, in a module such a function's module imports, directly
//! or not. A missing module is stage 1's error and no gap here, and
//! neither is a site that goes through a name its import binds.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Code, Definition, Diagnostic, Entry, EntryKind, Id, Outcome, Package, Reason, Runs, Site,
    SiteKind,
};

use super::Facts;

/// A site as the gate sees it.
pub(super) struct Seen<'a> {
    pub(super) site: &'a Site,
    /// The function, class or module that holds it.
    pub(super) within: &'a Definition,
    /// Where ty is asked what the binding the site goes through is: the
    /// file's path and the offset.
    pub(super) binding: Option<(&'a str, ruff_text_size::TextSize)>,
    /// For an import, the name it binds.
    pub(super) bound: Option<&'a str>,
}

/// What the gate needs beyond the sites.
pub(super) struct Known<'a> {
    pub(super) unit: &'a Id,
    /// Every function the unit defines.
    pub(super) functions: &'a BTreeSet<Definition>,
    pub(super) facts: &'a Facts,
    /// The name of each pinned package, and whether a declaration of it
    /// was reached; a package with none is `pack-missing`.
    pub(super) packages: &'a BTreeMap<Package, (String, bool)>,
    /// What the binding a site goes through is defined as, written as
    /// `module:name`: the root cause of an unresolved site.
    pub(super) binding: &'a dyn Fn(&Seen) -> Option<String>,
}

/// The counting gaps of one root cause, each with the entry points that
/// can reach it.
type Gaps<'a> = Vec<(&'a Seen<'a>, BTreeSet<&'a Id>)>;

/// The diagnostics of the counting gaps among `seen`, one per root cause.
pub(super) fn gate<'a>(seen: &'a [Seen<'a>], known: &Known<'a>) -> Vec<Diagnostic> {
    let reach = Reach::new(seen, known);
    let closed: BTreeSet<&Id> = known
        .facts
        .entries
        .iter()
        .map(|entry| &entry.site)
        .chain(known.facts.settings.iter().map(|setting| &setting.site))
        .chain(known.facts.effects.iter().map(|effect| &effect.site))
        .chain(known.facts.configs.iter().flat_map(|config| &config.sites))
        .collect();
    let followed: BTreeSet<String> = seen
        .iter()
        .filter(|one| {
            one.site.outcome
                == Outcome::Unresolved {
                    reason: Reason::MissingModule,
                }
        })
        .filter_map(|one| Some(dotted(one.within, one.bound?)))
        .collect();
    let mut missing: BTreeMap<&Package, Gaps> = BTreeMap::new();
    let mut unresolved: BTreeMap<(String, Why), Gaps> = BTreeMap::new();
    for one in seen {
        if closed.contains(&one.site.id) {
            continue;
        }
        let affected = reach.affected(one, known.functions);
        if affected.is_empty() {
            continue;
        }
        match &one.site.outcome {
            Outcome::External(external) => {
                let declared = known
                    .packages
                    .get(&external.package)
                    .is_some_and(|(_, declared)| *declared);
                if !declared {
                    missing
                        .entry(&external.package)
                        .or_default()
                        .push((one, affected));
                }
            }
            Outcome::Unresolved { reason } => {
                let Some(why) = Why::of(*reason) else {
                    continue;
                };
                let cause = (known.binding)(one).unwrap_or_else(|| one.site.id.to_string());
                if !followed.contains(&cause) {
                    unresolved
                        .entry((cause, why))
                        .or_default()
                        .push((one, affected));
                }
            }
            Outcome::Resolved(_) => {}
        }
    }
    let missing = missing
        .into_iter()
        .map(|(package, sites)| (pack_missing(known, package, &sites), effect(&sites)));
    let unresolved = unresolved
        .into_iter()
        .map(|((cause, why), sites)| (site_unresolved(&cause, why, &sites), effect(&sites)));
    let mut found: Vec<(Diagnostic, (usize, usize))> = missing.chain(unresolved).collect();
    found.sort_by(|(a, a_effect), (b, b_effect)| b_effect.cmp(a_effect).then_with(|| a.cmp(b)));
    found
        .into_iter()
        .map(|(diagnostic, _)| diagnostic)
        .collect()
}

/// The `pack-missing` of `package`, which the gaps `sites` go into.
fn pack_missing(known: &Known, package: &Package, sites: &Gaps) -> Diagnostic {
    let (name, _) = &known.packages[package];
    let record = match package {
        Package::Pin(pin) => pin.clone(),
        Package::Stdlib => known.unit.clone(),
    };
    let mut kinds: BTreeMap<&str, usize> = BTreeMap::new();
    for (one, _) in sites {
        *kinds.entry(one.site.kind.as_str()).or_default() += 1;
    }
    let kinds: Vec<String> = kinds
        .iter()
        .map(|(kind, count)| format!("{kind} {count}"))
        .collect();
    Diagnostic {
        id: Some(record),
        code: Code::PackMissing,
        at: None,
        message: format!(
            "`{name}` has no declaration in mentalc, so the {} sites an entry point can reach \
             in it are unknown ({}); it can affect {}; add a declaration for `{name}` to \
             mentalc, or declare it inert",
            sites.len(),
            kinds.join(", "),
            entries(sites)
        ),
    }
}

/// How large the effect of the gaps `sites` is: how many sites, then how
/// many entry points they can affect.
fn effect(sites: &Gaps) -> (usize, usize) {
    let entries: BTreeSet<&&Id> = sites.iter().flat_map(|(_, affected)| affected).collect();
    (sites.len(), entries.len())
}

/// The `site-unresolved` of the gaps `sites`, which go through `cause`, a
/// binding, or are the one site whose ID it is, for the reason `why`.
fn site_unresolved(cause: &str, why: Why, sites: &Gaps) -> Diagnostic {
    let (first, _) = sites[0];
    let named: Vec<String> = sites
        .iter()
        .map(|(one, _)| format!("`{}`", one.site.id))
        .collect();
    let what = if cause == first.site.id.as_str() {
        "the site has no target".to_owned()
    } else {
        format!("the type checker cannot follow `{cause}`")
    };
    Diagnostic {
        id: Some(first.site.id.clone()),
        code: Code::SiteUnresolved,
        at: None,
        message: format!(
            "{what} ({}) at {}; it can affect {}; {}",
            why.word(),
            named.join(", "),
            entries(sites),
            why.fix()
        ),
    }
}

/// The binding of `name` in the scope `within`, as `module:name`.
fn dotted(within: &Definition, name: &str) -> String {
    if within.name.is_empty() {
        format!("{}:{name}", within.module)
    } else {
        format!("{}:{}.{name}", within.module, within.name)
    }
}

/// The entry points `sites` can affect, as a message names them.
fn entries(sites: &Gaps) -> String {
    let all: BTreeSet<&&Id> = sites.iter().flat_map(|(_, affected)| affected).collect();
    let named: Vec<String> = all.iter().map(|id| format!("`{id}`")).collect();
    format!("the entry points {}", named.join(", "))
}

/// Why an unresolved site is a gap: its reason, but for a missing module,
/// which is stage 1's error.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Why {
    NoType,
    NotFound,
    Ambiguous,
    Dynamic,
    Unreachable,
}

impl Why {
    fn of(reason: Reason) -> Option<Why> {
        match reason {
            Reason::NoType => Some(Why::NoType),
            Reason::NotFound => Some(Why::NotFound),
            Reason::Ambiguous => Some(Why::Ambiguous),
            Reason::Dynamic => Some(Why::Dynamic),
            Reason::Unreachable => Some(Why::Unreachable),
            Reason::MissingModule => None,
        }
    }

    fn word(self) -> &'static str {
        match self {
            Why::NoType => "no type",
            Why::NotFound => "not found",
            Why::Ambiguous => "ambiguous",
            Why::Dynamic => "dynamic",
            Why::Unreachable => "unreachable",
        }
    }

    fn fix(self) -> &'static str {
        match self {
            Why::NoType => {
                "annotate it with its type, or give it one by a rule in the declaration of the \
                 library it comes from"
            }
            Why::NotFound => "check that it names something the code or the environment defines",
            Why::Ambiguous => "give it one definition, or annotate it with its type",
            Why::Dynamic => "write it with a name the type checker can follow",
            Why::Unreachable => {
                "the type checker finds that this code cannot run; fix what makes it \
                 unreachable, or remove the code"
            }
        }
    }
}

/// What each entry point reaches: the functions along call edges from its
/// handler, a class's call reaching its `__init__`, and their modules with
/// every module they import.
struct Reach<'a> {
    by_entry: Vec<(&'a Id, BTreeSet<&'a Definition>, BTreeSet<&'a str>)>,
}

impl<'a> Reach<'a> {
    fn new(seen: &[Seen<'a>], known: &Known<'a>) -> Reach<'a> {
        let mut edges: BTreeMap<&Definition, Vec<&Definition>> = BTreeMap::new();
        for call in &known.facts.calls {
            edges.entry(&call.from).or_default().push(&call.to);
        }
        for one in seen {
            if let (SiteKind::Callee, Outcome::Resolved(class)) = (one.site.kind, &one.site.outcome)
            {
                let constructor = Definition {
                    module: class.module.clone(),
                    name: format!("{}.__init__", class.name),
                };
                if let Some(constructor) = known.functions.get(&constructor) {
                    edges.entry(one.within).or_default().push(constructor);
                }
            }
        }
        let mut imports: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        for one in seen {
            if let (SiteKind::Import, Outcome::Resolved(at)) = (one.site.kind, &one.site.outcome) {
                imports
                    .entry(one.within.module.as_str())
                    .or_default()
                    .insert(at.module.as_str());
            }
        }
        let entries = &known.facts.entries;
        let by_entry = entries
            .iter()
            .filter_map(|entry| {
                let handler = handler(entry, entries)?;
                let mut functions = BTreeSet::from([handler]);
                let mut next = vec![handler];
                while let Some(at) = next.pop() {
                    for to in edges.get(at).into_iter().flatten() {
                        if functions.insert(to) {
                            next.push(to);
                        }
                    }
                }
                let mut modules: BTreeSet<&str> =
                    functions.iter().map(|at| at.module.as_str()).collect();
                let mut next: Vec<&str> = modules.iter().copied().collect();
                while let Some(module) = next.pop() {
                    for imported in imports.get(module).into_iter().flatten() {
                        if modules.insert(imported) {
                            next.push(imported);
                        }
                    }
                }
                Some((&entry.id, functions, modules))
            })
            .collect();
        Reach { by_entry }
    }

    /// The entry points that can reach `one`: through its function, or,
    /// for code that runs when its module is loaded and for the sites that
    /// make entry points and stores, through its module.
    fn affected(&self, one: &Seen, functions: &BTreeSet<Definition>) -> BTreeSet<&'a Id> {
        let in_function = functions.contains(one.within);
        let by_module = !in_function
            || matches!(
                one.site.kind,
                SiteKind::Decorator | SiteKind::BaseClass | SiteKind::Escape
            );
        self.by_entry
            .iter()
            .filter(|(_, reached, modules)| {
                (in_function && reached.contains(one.within))
                    || (by_module && modules.contains(one.within.module.as_str()))
            })
            .map(|(id, _, _)| *id)
            .collect()
    }
}

/// The function an entry point runs: its handler, or for a schedule that
/// starts another entry, that entry's.
fn handler<'a>(entry: &'a Entry, entries: &'a [Entry]) -> Option<&'a Definition> {
    match &entry.kind {
        EntryKind::Route { handler, .. }
        | EntryKind::Task { handler, .. }
        | EntryKind::Command { handler, .. }
        | EntryKind::Schedule {
            runs: Runs::Handler(handler),
            ..
        } => Some(handler),
        EntryKind::Schedule {
            runs: Runs::Entry(started),
            ..
        } => {
            let started = entries.iter().find(|other| other.id == *started)?;
            handler(started, entries)
        }
    }
}

#[cfg(test)]
mod tests;
