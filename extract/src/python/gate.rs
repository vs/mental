//! The gate of stage 2 (specification 6.4): which gaps count, grouped by
//! root cause, each with the size of its effect. A gap is a site no fact closes that is unresolved, or that
//! goes into a package with no declaration. It counts when an entry point
//! can reach it: it lies in a function reachable from the entry's handler
//! along call edges, or at module or class level, or on a decorator, base
//! class or escape, in a module such a function's module imports, directly
//! or not. A missing module is no gap, and neither is a site that goes
//! through a name its import binds: its import is an error where an entry
//! point reaches it and a warning elsewhere, and a configuration value
//! read with a default everywhere is a warning only where one reaches a
//! read. A unit with sites and no entry point reaches nothing, which is an
//! error of its own. Beside the gaps, a setting of the isolation level
//! that names no level is an error where an entry point reaches it and a
//! warning elsewhere, and one set in more than one place is a warning; a
//! late-ack setting set in more than one place, or to anything but `True`
//! or `False`, is an error wherever it is, as no task of its library then
//! has a delivery.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Anchor, Code, Config, Definition, Diagnostic, Entry, EntryKind, Id, IsolationLevel, Location,
    Means, Outcome, Package, Reason, Runs, Setting, Site, SiteKind, slugify,
};

use super::Facts;
use crate::LeftOut;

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
    /// The name as the code writes it: for an import, the module.
    pub(super) written: &'a str,
    /// Whether a handler of a failed import guards it.
    pub(super) guarded: bool,
    /// For a `not_found` target in an installed distribution the unit does
    /// not pin: the slug of its name.
    pub(super) unpinned: Option<&'a str>,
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
    /// The packages the unit reaches whose declaration has a slot.
    pub(super) slotted: &'a BTreeSet<&'a str>,
    /// The `means` of each setting rule that has one, by the rule's ID.
    pub(super) means: &'a BTreeMap<&'a Id, Means>,
    /// What the binding a site goes through is defined as, written as
    /// `module:name`: the root cause of an unresolved site.
    pub(super) binding: &'a dyn Fn(&Seen) -> Option<String>,
    /// The unit's groups that `uv sync` leaves out, which the fix of a
    /// missing module names.
    pub(super) left_out: Option<&'a LeftOut>,
}

/// The counting gaps of one root cause, each with the entry points that
/// can reach it.
type Gaps<'a> = Vec<(&'a Seen<'a>, BTreeSet<&'a Id>)>;

/// A root cause of counting gaps, with how large its effect is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RootCause {
    pub diagnostic: Diagnostic,
    /// How many counting sites it covers.
    pub sites: usize,
    /// How many entry points can reach them.
    pub entries: usize,
}

impl RootCause {
    /// The order gaps are printed in: largest effect first, most sites and
    /// then most entry points, then by the diagnostic.
    #[must_use]
    pub fn order(&self, other: &RootCause) -> std::cmp::Ordering {
        (other.sites, other.entries)
            .cmp(&(self.sites, self.entries))
            .then_with(|| self.diagnostic.cmp(&other.diagnostic))
    }
}

/// What the gate finds in a build unit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Gated {
    /// The counting gaps, one per root cause, or the unit's `entry-missing`.
    pub causes: Vec<RootCause>,
    /// For each import of a module that is nowhere, a `module-missing`
    /// where an entry point reaches it, a `module-missing-unreached`
    /// elsewhere, and a `module-optional` where a handler guards it; a
    /// `config-optional` for each configuration value read with a default
    /// everywhere, where an entry point reaches a read; and for each setting
    /// of the isolation level whose value names no level, an
    /// `isolation-unknown` where an entry point reaches it and an
    /// `isolation-unknown-unreached` elsewhere; an `isolation-repeated`
    /// for each isolation level set in more than one place; and a
    /// `late-ack-unknown` for each late-ack setting whose value is no
    /// `True` or `False`, and a `late-ack-repeated` for each set in more
    /// than one place.
    pub problems: Vec<Diagnostic>,
}

/// The counting gaps among `seen`, one per root cause, and the problems
/// that keep to what an entry point reaches.
pub(super) fn gate<'a>(seen: &'a [Seen<'a>], known: &Known<'a>) -> Gated {
    let reach = Reach::new(seen, known);
    let affected: Vec<BTreeSet<&Id>> = seen
        .iter()
        .map(|one| reach.affected(one, known.functions))
        .collect();
    let reached: BTreeSet<&Id> = seen
        .iter()
        .zip(&affected)
        .filter(|(_, affected)| !affected.is_empty())
        .map(|(one, _)| &one.site.id)
        .collect();
    let problems = seen
        .iter()
        .filter_map(|one| missing_module(one, reached.contains(&one.site.id), known.left_out))
        .chain(optional_configs(&known.facts.configs, &reached))
        .chain(unknown_levels(&known.facts.settings, known.means, &reached))
        .chain(unknown_late_acks(&known.facts.settings, known.means))
        .chain(repeated(&known.facts.repeated_settings, known.means))
        .collect();
    let causes = if known.facts.entries.is_empty() {
        entry_missing(seen.len(), known).into_iter().collect()
    } else {
        gaps(seen, affected, known)
    };
    Gated { causes, problems }
}

/// When `one` imports a module that is nowhere: its `module-optional` when
/// a handler of a failed import guards it, else its `module-missing` when
/// it is `reached`, else its `module-missing-unreached`; the fix of either
/// names the groups `left_out` that may provide it.
fn missing_module(one: &Seen, reached: bool, left_out: Option<&LeftOut>) -> Option<Diagnostic> {
    if one.site.outcome
        != (Outcome::Unresolved {
            reason: Reason::MissingModule,
        })
    {
        return None;
    }
    let (code, fix) = match (one.guarded, reached) {
        (true, _) => (
            Code::ModuleOptional,
            "the handler that guards it runs instead; add the package with `uv add` if the code \
             needs it"
                .to_owned(),
        ),
        (false, true) => (Code::ModuleMissing, sync(one.written, left_out)),
        (false, false) => (
            Code::ModuleMissingUnreached,
            format!("no entry point reaches it; {}", sync(one.written, left_out)),
        ),
    };
    Some(Diagnostic {
        id: Some(one.site.id.clone()),
        code,
        at: None,
        message: format!(
            "the import `{}` names a module that is neither under a root nor in the \
             environment; {fix}",
            one.written
        ),
    })
}

/// The fix for the missing module the import of `written` names: the
/// groups `left_out` that have a package whose slug is that of the module's
/// top-level name, as `uv.lock` lists no modules; else `uv sync`, with every
/// group left out named. A relative import names a module of the project,
/// which no group provides.
fn sync(written: &str, left_out: Option<&LeftOut>) -> String {
    let plain = "run `uv sync`, or add the package that provides it with `uv add`";
    let Some(left_out) = left_out.filter(|_| !written.starts_with('.')) else {
        return plain.to_owned();
    };
    if let Some(top) = written.split('.').next().and_then(slugify)
        && let Some(fix) = group_fix(left_out, top.as_str())
    {
        return format!(
            "the package `{}` of that name is in a group that `uv sync` leaves out; {fix}",
            top.as_str()
        );
    }
    let groups: Vec<String> = left_out
        .groups
        .keys()
        .map(|group| format!("`{group}`"))
        .collect();
    format!(
        "{plain}; if it is in a group that `uv sync` leaves out, of {}, {}",
        groups.join(", "),
        add_group("that group", left_out)
    )
}

/// The fix for what needs the package `slug`, when groups of `left_out`
/// have it: adding them where `uv sync` and mentalc read it.
fn group_fix(left_out: &LeftOut, slug: &str) -> Option<String> {
    let providing: Vec<String> = left_out
        .groups
        .iter()
        .filter(|(_, packages)| packages.contains(slug))
        .map(|(group, _)| format!("`{group}`"))
        .collect();
    (!providing.is_empty()).then(|| {
        format!(
            "{}, or add the package to the project's dependencies with `uv add` if the code \
             needs it when it runs",
            add_group(&providing.join(" or "), left_out)
        )
    })
}

/// The fix that adds `groups` to what `uv sync` installs, in the setting
/// both uv and mentalc read. A `uv sync --group` alone would install them
/// unpinned, and an absent setting stands for `dev`, which adding to it
/// would leave out.
fn add_group(groups: &str, left_out: &LeftOut) -> String {
    format!(
        "add {groups} to `[tool.uv] default-groups` in `{}`, which is `[\"dev\"]` when it is not \
         set, then run `uv sync`",
        left_out.pyproject
    )
}

/// The `config-optional` of each of `configs` that no read requires, where
/// one of its sites is `reached`. shortcut: a read by subscript is no site,
/// so it is never found reached, and no declaration makes one optional;
/// place it by its scope when one does.
fn optional_configs<'a>(
    configs: &'a [Config],
    reached: &'a BTreeSet<&Id>,
) -> impl Iterator<Item = Diagnostic> + 'a {
    configs
        .iter()
        .filter(|config| !config.required && config.sites.iter().any(|at| reached.contains(at)))
        .map(|config| Diagnostic {
            id: Some(config.id.clone()),
            code: Code::ConfigOptional,
            at: None,
            message: format!(
                "every read of `{}` has a default, so the model carries both the case where \
                 it is set and the case where it is not; nothing needs fixing",
                config.name
            ),
        })
}

/// For each of `settings` whose rule `means` the isolation level and whose
/// value names no level, its `isolation-unknown` when its site is
/// `reached`, else its `isolation-unknown-unreached`.
fn unknown_levels<'a>(
    settings: &'a [Setting],
    means: &'a BTreeMap<&Id, Means>,
    reached: &'a BTreeSet<&Id>,
) -> impl Iterator<Item = Diagnostic> + 'a {
    settings
        .iter()
        .filter(|setting| {
            means.get(&setting.rule) == Some(&Means::Isolation)
                && IsolationLevel::of_setting(&setting.value).is_none()
        })
        .map(|setting| {
            let (code, unreached) = if reached.contains(&setting.site) {
                (Code::IsolationUnknown, "")
            } else {
                (
                    Code::IsolationUnknownUnreached,
                    "no entry point reaches it; ",
                )
            };
            Diagnostic {
                id: Some(setting.id.clone()),
                code,
                at: None,
                message: format!(
                    "the isolation level is set to `{}`, which names no level the model knows: \
                     READ UNCOMMITTED, READ COMMITTED, REPEATABLE READ, SERIALIZABLE or \
                     AUTOCOMMIT; {unreached}set `{}` to one of them as a literal",
                    setting.value, setting.name
                ),
            }
        })
}

/// The `late-ack-unknown` of each of `settings` whose rule `means` late
/// acknowledgement and whose value is no literal `True` or `False`.
fn unknown_late_acks<'a>(
    settings: &'a [Setting],
    means: &'a BTreeMap<&Id, Means>,
) -> impl Iterator<Item = Diagnostic> + 'a {
    settings
        .iter()
        .filter(|setting| {
            means.get(&setting.rule) == Some(&Means::LateAck)
                && !["True", "False"].contains(&setting.value.as_str())
        })
        .map(|setting| Diagnostic {
            id: Some(setting.id.clone()),
            code: Code::LateAckUnknown,
            at: None,
            message: format!(
                "`{name}` is set to `{}`, which is no literal `True` or `False`, so no task of \
                 its library has a delivery; set `{name}` once, to `True` or `False`",
                setting.value,
                name = setting.name
            ),
        })
}

/// For each setting among `repeated`, whose places are next to each other,
/// that a rule which `means` the isolation level or late acknowledgement
/// makes in one of its places, its `isolation-repeated` or
/// `late-ack-repeated`, at the first.
fn repeated(repeated: &[(Setting, Anchor)], means: &BTreeMap<&Id, Means>) -> Vec<Diagnostic> {
    repeated
        .chunk_by(|one, other| one.0.id == other.0.id)
        .filter_map(|found| {
            let option = found
                .iter()
                .find_map(|(setting, _)| means.get(&setting.rule))?;
            let (setting, first) = &found[0];
            let at: Vec<String> = found
                .iter()
                .map(|(_, anchor)| {
                    format!("`{}:{}`", anchor.path, <[u32; 2]>::from(anchor.lines)[0])
                })
                .collect();
            let (last, rest) = at
                .split_last()
                .expect("a setting is repeated in two places or more");
            let places = format!("{} and {last}", rest.join(", "));
            let name = &setting.name;
            let (code, message) = match option {
                Means::Isolation => (
                    Code::IsolationRepeated,
                    format!(
                        "the isolation level is set in more than one place, at {places}, so the \
                         model keeps none of them and stage 3 takes the database's default \
                         level; set `{name}` in one place"
                    ),
                ),
                Means::LateAck => (
                    Code::LateAckRepeated,
                    format!(
                        "`{name}` is set in more than one place, at {places}, so the model keeps \
                         none of them and no task of its library has a delivery; set `{name}` \
                         once, to `True` or `False`"
                    ),
                ),
            };
            Some(Diagnostic {
                id: None,
                code,
                at: Some(Location {
                    path: first.path.clone(),
                    lines: first.lines,
                }),
                message,
            })
        })
        .collect()
}

/// The counting gaps among `seen`, one per root cause, given the entry
/// points that can reach each, in the order of `seen`.
fn gaps<'a>(
    seen: &'a [Seen<'a>],
    affected: Vec<BTreeSet<&'a Id>>,
    known: &Known<'a>,
) -> Vec<RootCause> {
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
    let mut unpinned: BTreeMap<&str, (String, Gaps)> = BTreeMap::new();
    for (one, affected) in seen.iter().zip(affected) {
        if closed.contains(&one.site.id) || affected.is_empty() {
            continue;
        }
        if let (Some(package), Some(left_out)) = (one.unpinned, known.left_out)
            && let Some(fix) = group_fix(left_out, package)
        {
            let (_, sites) = unpinned.entry(package).or_insert_with(|| (fix, Vec::new()));
            sites.push((one, affected));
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
    let unpinned = unpinned
        .into_iter()
        .map(|(package, (fix, sites))| (left_out_package(package, &fix, &sites), effect(&sites)));
    missing
        .chain(unresolved)
        .chain(unpinned)
        .map(|(diagnostic, (sites, entries))| RootCause {
            diagnostic,
            sites,
            entries,
        })
        .collect()
}

/// The `entry-missing` of a unit with `sites` sites and no entry point: no
/// gap in it counts, so a build that passed would have checked nothing.
/// A unit with no site has no code to enter.
fn entry_missing(sites: usize, known: &Known) -> Option<RootCause> {
    if sites == 0 {
        return None;
    }
    let slotted: Vec<String> = known
        .slotted
        .iter()
        .map(|package| format!("`{package}`"))
        .collect();
    let matched = if slotted.is_empty() {
        "no package it reaches has a declaration with a slot".to_owned()
    } else {
        format!(
            "no slot in the declarations of {} matched a site",
            slotted.join(", ")
        )
    };
    Some(RootCause {
        diagnostic: Diagnostic {
            id: Some(known.unit.clone()),
            code: Code::EntryMissing,
            at: None,
            message: format!(
                "the unit has {sites} sites and no entry point, so nothing in it is reachable \
                 and no gap is checked: {matched}; register a route, task, schedule or command \
                 a declaration has a slot for, or add the slot the code registers with to the \
                 declaration of its library in mentalc"
            ),
        },
        sites,
        entries: 0,
    })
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

/// The `site-unresolved` of the gaps `sites`, whose targets are in the
/// installed `package` that only groups `uv sync` leaves out have, so the
/// unit does not pin it, with the `fix` that adds those groups.
fn left_out_package(package: &str, fix: &str, sites: &Gaps) -> Diagnostic {
    let named: Vec<String> = sites
        .iter()
        .map(|(one, _)| format!("`{}`", one.site.id))
        .collect();
    Diagnostic {
        id: Some(sites[0].0.site.id.clone()),
        code: Code::SiteUnresolved,
        at: None,
        message: format!(
            "the target is in `{package}`, installed but not pinned, as only a group that `uv \
             sync` leaves out has it ({}) at {}; it can affect {}; {fix}",
            Why::NotFound.word(),
            named.join(", "),
            entries(sites)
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
/// whose import has a diagnostic of its own.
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
                "the type checker narrowed a type until this code cannot run, which is wrong where \
                 the value changes out of its sight, as in a signal handler or another thread: \
                 if the code can run, annotate the value with every type it holds there, and \
                 the branch stays in the model either way"
            }
        }
    }
}

/// What each entry point reaches: the functions along call edges from its
/// handler, a class's call reaching its `__init__`, and their modules with
/// every module they import. shortcut: an `__init__` a class only inherits
/// is not reached; follow its bases when a project needs it.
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
                let (functions, modules) = reached(handler, &edges, &imports, known.functions);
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

/// What `handler` reaches: the functions along `edges` from it, their
/// modules with every module they `imports`, and what the code at module
/// or class level of those modules calls when it is loaded, in turn.
fn reached<'a>(
    handler: &'a Definition,
    edges: &BTreeMap<&'a Definition, Vec<&'a Definition>>,
    imports: &BTreeMap<&'a str, BTreeSet<&'a str>>,
    functions: &BTreeSet<Definition>,
) -> (BTreeSet<&'a Definition>, BTreeSet<&'a str>) {
    let mut found = BTreeSet::from([handler]);
    let mut modules: BTreeSet<&str> = BTreeSet::new();
    let mut next = vec![handler];
    loop {
        while let Some(at) = next.pop() {
            for to in edges.get(at).into_iter().flatten() {
                if found.insert(to) {
                    next.push(to);
                }
            }
        }
        let mut pending: Vec<&str> = found.iter().map(|at| at.module.as_str()).collect();
        while let Some(module) = pending.pop() {
            if modules.insert(module) {
                pending.extend(imports.get(module).into_iter().flatten());
            }
        }
        next = edges
            .keys()
            .filter(|from| !functions.contains(**from) && modules.contains(from.module.as_str()))
            .flat_map(|from| &edges[from])
            .filter(|to| !found.contains(*to))
            .copied()
            .collect();
        if next.is_empty() {
            return (found, modules);
        }
        found.extend(&next);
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
