use mental_model::{Call, Checker, Config, External, Source};

use super::*;

fn at(module: &str, name: &str) -> Definition {
    Definition {
        module: module.to_owned(),
        name: name.to_owned(),
    }
}

fn id(text: &str) -> Id {
    Id::parse(&format!("app/unit:app/{text}")).unwrap()
}

fn site(slug: &str, kind: SiteKind, outcome: Outcome) -> Site {
    Site {
        id: id(&format!("site:{slug}")),
        kind,
        outcome,
        checker: Checker {
            name: "ty".to_owned(),
            version: "0".to_owned(),
        },
        source: Source::Extractor,
    }
}

fn unresolved(reason: Reason) -> Outcome {
    Outcome::Unresolved { reason }
}

fn external(pin: &str) -> Outcome {
    Outcome::External(External {
        package: Package::Pin(id(&format!("pin:{pin}"))),
        module: pin.to_owned(),
        name: "thing".to_owned(),
    })
}

fn task(slug: &str, handler: Definition) -> Entry {
    Entry {
        id: id(&format!("entry:{slug}")),
        kind: EntryKind::Task {
            handler,
            name: None,
            queue: None,
            bound: false,
            max_retries: None,
            retry_delay: None,
        },
        site: id("site:registered"),
        source: Source::Extractor,
    }
}

/// The root causes of the gate over `sites`, each in its scope with its
/// binding's definition, given `facts`.
fn run(sites: &[(Site, Definition, Option<&str>, Option<&str>)], facts: &Facts) -> Vec<String> {
    run_slotted(sites, facts, &[])
}

/// As [`run`], in a unit that reaches the packages `slotted`, whose
/// declarations have slots.
fn run_slotted(
    sites: &[(Site, Definition, Option<&str>, Option<&str>)],
    facts: &Facts,
    slotted: &[&str],
) -> Vec<String> {
    let mut gaps = gated(sites, &[], facts, slotted, None, &[]).causes;
    gaps.sort_by(RootCause::order);
    lines(gaps.into_iter().map(|gap| gap.diagnostic))
}

/// The problems the gate finds over `sites`, of which those whose slugs
/// are `guarded` are guarded, given `facts`.
fn warned(
    sites: &[(Site, Definition, Option<&str>, Option<&str>)],
    guarded: &[&str],
    facts: &Facts,
) -> Vec<String> {
    lines(gated(sites, guarded, facts, &[], None, &[]).problems)
}

fn lines(diagnostics: impl IntoIterator<Item = Diagnostic>) -> Vec<String> {
    diagnostics
        .into_iter()
        .map(|diagnostic| {
            format!(
                "{:?} {}: {}",
                diagnostic.code,
                diagnostic.id.unwrap(),
                diagnostic.message
            )
        })
        .collect()
}

/// The gate over `sites`, in a unit of which `uv sync` leaves out the
/// groups `left_out`, where the target of each site whose slug `unpinned`
/// lists is in the installed package it names, which the unit does not
/// pin; an import's module is written as the name it binds.
fn gated(
    sites: &[(Site, Definition, Option<&str>, Option<&str>)],
    guarded: &[&str],
    facts: &Facts,
    slotted: &[&str],
    left_out: Option<&LeftOut>,
    unpinned: &[(&str, &'static str)],
) -> Gated {
    let slotted: BTreeSet<&str> = slotted.iter().copied().collect();
    let named = |slugs: &[&str], site: &Site| {
        slugs
            .iter()
            .any(|slug| site.id == id(&format!("site:{slug}")))
    };
    let seen: Vec<Seen> = sites
        .iter()
        .map(|(site, within, _, bound)| Seen {
            site,
            within,
            binding: None,
            bound: *bound,
            written: bound.unwrap_or_default(),
            guarded: named(guarded, site),
            unpinned: unpinned
                .iter()
                .find(|(slug, _)| named(&[slug], site))
                .map(|(_, package)| *package),
        })
        .collect();
    let functions = BTreeSet::from([
        at("app.api", "handle"),
        at("app.api", "helper"),
        at("app.jobs", "work"),
        at("app.jobs", "unused"),
        at("app.jobs", "unused.inner"),
        at("app.api", "Store.__init__"),
        at("app.db", "setup"),
        at("tests.test_api", "test_handle"),
    ]);
    let packages = BTreeMap::from([
        (Package::Pin(id("pin:lib")), ("lib".to_owned(), true)),
        (Package::Pin(id("pin:raw")), ("raw".to_owned(), false)),
        (Package::Stdlib, ("stdlib".to_owned(), false)),
    ]);
    let binding = |one: &Seen| {
        sites
            .iter()
            .find(|(site, ..)| site.id == one.site.id)
            .and_then(|(_, _, binding, _)| binding.map(str::to_owned))
    };
    let unit = Id::parse("app/unit:app").unwrap();
    let known = Known {
        unit: &unit,
        functions: &functions,
        facts,
        packages: &packages,
        slotted: &slotted,
        isolation: &BTreeSet::new(),
        binding: &binding,
        left_out,
    };
    gate(&seen, &known)
}

/// A route handled by `app.api:handle`, which calls `helper`, and a task
/// `app.jobs:work` that a schedule starts; `app.api` imports `app.db`.
fn facts() -> Facts {
    let route = Entry {
        id: id("entry:route"),
        kind: EntryKind::Route {
            handler: at("app.api", "handle"),
            method: "GET".to_owned(),
            path: "/".to_owned(),
            router: None,
        },
        site: id("site:route"),
        source: Source::Extractor,
    };
    let schedule = Entry {
        id: id("entry:schedule"),
        kind: EntryKind::Schedule {
            runs: Runs::Entry(id("entry:work")),
            name: None,
            every: 1,
        },
        site: id("site:schedule"),
        source: Source::Extractor,
    };
    let lost = Entry {
        id: id("entry:lost"),
        kind: EntryKind::Schedule {
            runs: Runs::Entry(id("entry:nowhere")),
            name: None,
            every: 1,
        },
        site: id("site:lost"),
        source: Source::Extractor,
    };
    let timer = Entry {
        id: id("entry:timer"),
        kind: EntryKind::Schedule {
            runs: Runs::Handler(at("app.jobs", "work")),
            name: None,
            every: 1,
        },
        site: id("site:timer"),
        source: Source::Extractor,
    };
    Facts {
        entries: vec![
            route,
            task("work", at("app.jobs", "work")),
            schedule,
            lost,
            timer,
        ],
        calls: vec![
            Call {
                id: id("call:handle-helper"),
                from: at("app.api", "handle"),
                to: at("app.api", "helper"),
                sites: BTreeSet::new(),
                source: Source::Extractor,
            },
            Call {
                id: id("call:db-setup"),
                from: at("app.db", ""),
                to: at("app.db", "setup"),
                sites: BTreeSet::new(),
                source: Source::Extractor,
            },
            Call {
                id: id("call:helper-handle"),
                from: at("app.api", "helper"),
                to: at("app.api", "handle"),
                sites: BTreeSet::new(),
                source: Source::Extractor,
            },
        ],
        configs: vec![Config {
            id: id("config:home"),
            name: "HOME".to_owned(),
            required: true,
            sites: BTreeSet::from([id("site:closed")]),
            source: Source::Extractor,
        }],
        ..Facts::default()
    }
}

/// A site of each place the gate tells apart: in a reached function, at
/// module level of an imported module, in a function nothing reaches, on a
/// decorator of one, in a module nothing imports, closed by a fact, into
/// a declared package, and resolved.
type Scattered = (Site, Definition, Option<&'static str>, Option<&'static str>);

fn scattered() -> Vec<Scattered> {
    reached().into_iter().chain(unreached()).collect()
}

/// Sites an entry point reaches: through imports, a class's constructor and
/// call edges.
fn reached() -> Vec<Scattered> {
    let db_import = site(
        "import-db",
        SiteKind::Import,
        Outcome::Resolved(at("app.db", "")),
    );
    let api_import = site(
        "import-api",
        SiteKind::Import,
        Outcome::Resolved(at("app.api", "handle")),
    );
    vec![
        (db_import, at("app.api", ""), None, None),
        (api_import, at("app.db", ""), None, None),
        (
            site(
                "setup-callee",
                SiteKind::Callee,
                unresolved(Reason::Dynamic),
            ),
            at("app.db", "setup"),
            None,
            None,
        ),
        (
            site(
                "store",
                SiteKind::Callee,
                Outcome::Resolved(at("app.api", "Store")),
            ),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site(
                "plain",
                SiteKind::Callee,
                Outcome::Resolved(at("app.api", "Plain")),
            ),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site("store-init", SiteKind::Callee, unresolved(Reason::NoType)),
            at("app.api", "Store.__init__"),
            Some("app.api:Store.__init__.conn"),
            None,
        ),
        (
            site(
                "helper-missing",
                SiteKind::Callee,
                unresolved(Reason::NotFound),
            ),
            at("app.api", "helper"),
            Some("app.api:helper.x"),
            None,
        ),
        (
            site(
                "helper-callee",
                SiteKind::Callee,
                unresolved(Reason::NoType),
            ),
            at("app.api", "helper"),
            Some("app.api:helper.x"),
            None,
        ),
        (
            site(
                "helper-callee-again",
                SiteKind::Callee,
                unresolved(Reason::NoType),
            ),
            at("app.api", "helper"),
            Some("app.api:helper.x"),
            None,
        ),
        (
            site("db-module", SiteKind::Callee, unresolved(Reason::NotFound)),
            at("app.db", ""),
            None,
            None,
        ),
    ]
}

/// Sites the gate leaves out: in a function nothing reaches (a decorator
/// there counts by its module), in a module nothing imports, closed by a
/// fact, into a declared package, and resolved.
fn unreached() -> Vec<Scattered> {
    vec![
        (
            site(
                "unused-callee",
                SiteKind::Callee,
                unresolved(Reason::NoType),
            ),
            at("app.jobs", "unused"),
            None,
            None,
        ),
        (
            site(
                "unused-decorator",
                SiteKind::Decorator,
                unresolved(Reason::Dynamic),
            ),
            at("app.jobs", "unused.inner"),
            None,
            None,
        ),
        (
            site("elsewhere", SiteKind::Callee, unresolved(Reason::NoType)),
            at("app.other", ""),
            None,
            None,
        ),
        (
            site("closed", SiteKind::Callee, unresolved(Reason::NoType)),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site("declared", SiteKind::Callee, external("lib")),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site(
                "resolved",
                SiteKind::Callee,
                Outcome::Resolved(at("app.api", "helper")),
            ),
            at("app.api", "handle"),
            None,
            None,
        ),
    ]
}

#[test]
fn a_gap_counts_where_an_entry_point_reaches_it() {
    let sites = scattered();
    let route = "`app/unit:app/entry:route`";
    let jobs = "`app/unit:app/entry:schedule`, `app/unit:app/entry:timer`, \
                `app/unit:app/entry:work`";
    let fix_no_type = "annotate it with its type, or give it one by a rule in the declaration \
                       of the library it comes from";
    let fix_not_found = "check that it names something the code or the environment defines";
    assert_eq!(
        run(&sites, &facts()),
        [
            format!(
                "SiteUnresolved app/unit:app/site:helper-callee: the type checker cannot follow \
                 `app.api:helper.x` (no type) at `app/unit:app/site:helper-callee`, \
                 `app/unit:app/site:helper-callee-again`; it can affect the entry points \
                 {route}; {fix_no_type}"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:unused-decorator: the site has no target \
                 (dynamic) at `app/unit:app/site:unused-decorator`; it can affect the entry \
                 points {jobs}; write it with a name the type checker can follow"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:db-module: the site has no target (not found) \
                 at `app/unit:app/site:db-module`; it can affect the entry points {route}; \
                 {fix_not_found}"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:helper-missing: the type checker cannot follow \
                 `app.api:helper.x` (not found) at `app/unit:app/site:helper-missing`; it can \
                 affect the entry points {route}; {fix_not_found}"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:setup-callee: the site has no target \
                 (dynamic) at `app/unit:app/site:setup-callee`; it can affect the entry points \
                 {route}; write it with a name the type checker can follow"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:store-init: the type checker cannot follow \
                 `app.api:Store.__init__.conn` (no type) at `app/unit:app/site:store-init`; it \
                 can affect the entry points {route}; {fix_no_type}"
            ),
        ],
        "largest effect first: most sites, then most entry points"
    );
}

#[test]
fn a_package_with_no_declaration_is_one_gap_with_its_sites_by_kind() {
    let sites = [
        (
            site("import-raw", SiteKind::Import, external("raw")),
            at("app.api", ""),
            None,
            None,
        ),
        (
            site("raw-call", SiteKind::Callee, external("raw")),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site("raw-call-again", SiteKind::Callee, external("raw")),
            at("app.api", "helper"),
            None,
            None,
        ),
        (
            site(
                "os",
                SiteKind::Callee,
                Outcome::External(External {
                    package: Package::Stdlib,
                    module: "os".to_owned(),
                    name: "getcwd".to_owned(),
                }),
            ),
            at("app.api", "handle"),
            None,
            None,
        ),
    ];
    assert_eq!(
        run(&sites, &facts()),
        [
            "PackMissing app/unit:app/pin:raw: `raw` has no declaration in mentalc, so the 3 \
             sites an entry point can reach in it are unknown (callee 2, import 1); it can \
             affect the entry points `app/unit:app/entry:route`; add a declaration for `raw` to \
             mentalc, or declare it inert",
            "PackMissing app/unit:app: `stdlib` has no declaration in mentalc, so the 1 sites an \
             entry point can reach in it are unknown (callee 1); it can affect the entry points \
             `app/unit:app/entry:route`; add a declaration for `stdlib` to mentalc, or declare \
             it inert",
        ]
    );
}

#[test]
fn what_follows_a_missing_module_is_its_gap_already() {
    let sites = [
        (
            site(
                "import-gone",
                SiteKind::Import,
                unresolved(Reason::MissingModule),
            ),
            at("app.api", ""),
            None,
            Some("gone"),
        ),
        (
            site(
                "import-gone-in-helper",
                SiteKind::Import,
                unresolved(Reason::MissingModule),
            ),
            at("app.api", "helper"),
            None,
            Some("lost"),
        ),
        (
            site("gone-call", SiteKind::Callee, unresolved(Reason::NoType)),
            at("app.api", "handle"),
            Some("app.api:gone"),
            None,
        ),
        (
            site("lost-call", SiteKind::Callee, unresolved(Reason::NoType)),
            at("app.api", "helper"),
            Some("app.api:helper.lost"),
            None,
        ),
        (
            site("ambiguous", SiteKind::Callee, unresolved(Reason::Ambiguous)),
            at("app.api", "handle"),
            None,
            None,
        ),
        (
            site(
                "unreachable",
                SiteKind::Callee,
                unresolved(Reason::Unreachable),
            ),
            at("app.api", "handle"),
            None,
            None,
        ),
    ];
    let fixes: Vec<String> = run(&sites, &facts())
        .into_iter()
        .map(|line| line.rsplit("; ").next().unwrap().to_owned())
        .collect();
    assert_eq!(
        fixes,
        [
            "give it one definition, or annotate it with its type",
            "the type checker narrowed a type until this code cannot run, which is wrong \
             where the value changes out of its sight, as in a signal handler or another \
             thread: if the code can run, annotate the value with every type it holds there, \
             and the branch stays in the model either way",
        ]
    );
}

#[test]
fn every_reason_but_a_missing_module_has_its_words() {
    let words: Vec<&str> = [
        Reason::NoType,
        Reason::NotFound,
        Reason::Ambiguous,
        Reason::Dynamic,
        Reason::Unreachable,
    ]
    .into_iter()
    .map(|reason| Why::of(reason).unwrap().word())
    .collect();
    assert_eq!(
        words,
        [
            "no type",
            "not found",
            "ambiguous",
            "dynamic",
            "unreachable"
        ]
    );
    assert_eq!(Why::of(Reason::MissingModule), None);
}

#[test]
fn a_unit_with_sites_and_no_entry_point_is_entry_missing_alone() {
    let sites = scattered();
    let fix = "register a route, task, schedule or command a declaration has a slot for, or \
               add the slot the code registers with to the declaration of its library in mentalc";
    let start = format!(
        "EntryMissing app/unit:app: the unit has {} sites and no entry point, so nothing in it \
         is reachable and no gap is checked",
        sites.len()
    );
    assert_eq!(
        run_slotted(&sites, &Facts::default(), &["frame", "click"]),
        [format!(
            "{start}: no slot in the declarations of `click`, `frame` matched a site; {fix}"
        )]
    );
    assert_eq!(
        run(&sites, &Facts::default()),
        [format!(
            "{start}: no package it reaches has a declaration with a slot; {fix}"
        )]
    );
}

#[test]
fn a_unit_with_no_site_has_nothing_to_enter() {
    assert_eq!(
        run_slotted(&[], &Facts::default(), &["frame"]),
        Vec::<String>::new()
    );
    assert_eq!(run(&[], &facts()), Vec::<String>::new());
}

#[test]
fn gaps_are_ordered_by_sites_then_entry_points_then_diagnostic() {
    let gap = |slug: &str, sites, entries| RootCause {
        diagnostic: Diagnostic {
            id: Some(id(&format!("site:{slug}"))),
            code: Code::SiteUnresolved,
            at: None,
            message: String::new(),
        },
        sites,
        entries,
    };
    let mut gaps = [
        gap("a", 1, 1),
        gap("b", 1, 3),
        gap("c", 2, 1),
        gap("d", 1, 1),
    ];
    gaps.sort_by(RootCause::order);
    let order: Vec<String> = gaps
        .iter()
        .map(|gap| gap.diagnostic.id.as_ref().unwrap().to_string())
        .collect();
    assert_eq!(
        order,
        [
            "app/unit:app/site:c",
            "app/unit:app/site:b",
            "app/unit:app/site:a",
            "app/unit:app/site:d"
        ]
    );
}

/// An import of `module`, binding it, in the scope `within`, whose site
/// is `slug`.
fn import(slug: &str, within: Definition, module: &'static str) -> Scattered {
    (
        site(slug, SiteKind::Import, unresolved(Reason::MissingModule)),
        within,
        None,
        Some(module),
    )
}

const MISSING: &str = "names a module that is neither under a root nor in the environment";
const FIX_MISSING: &str = "run `uv sync`, or add the package that provides it with `uv add`";

#[test]
fn a_missing_module_an_entry_point_reaches_is_an_error() {
    let sites = [
        import("gone", at("app.api", ""), "gone"),
        import("lost", at("app.api", "helper"), "lost"),
    ];
    assert_eq!(
        warned(&sites, &[], &facts()),
        [
            format!(
                "ModuleMissing app/unit:app/site:gone: the import `gone` {MISSING}; {FIX_MISSING}"
            ),
            format!(
                "ModuleMissing app/unit:app/site:lost: the import `lost` {MISSING}; {FIX_MISSING}"
            ),
        ]
    );
}

#[test]
fn a_missing_module_no_entry_point_reaches_is_a_warning() {
    let sites = [
        import("script", at("app.other", ""), "gone"),
        import("unused", at("app.jobs", "unused"), "lost"),
    ];
    let unreached = |slug: &str, module: &str| {
        format!(
            "ModuleMissingUnreached app/unit:app/site:{slug}: the import `{module}` {MISSING}; \
             no entry point reaches it; {FIX_MISSING}"
        )
    };
    let expected = [unreached("script", "gone"), unreached("unused", "lost")];
    assert_eq!(warned(&sites, &[], &facts()), expected);
    assert_eq!(
        warned(&sites, &[], &Facts::default()),
        expected,
        "a unit with no entry point reaches no import"
    );
}

#[test]
fn a_guarded_missing_module_stays_optional() {
    let sites = [
        import("fast", at("app.api", ""), "fast_json"),
        import("faster", at("app.other", ""), "faster_json"),
    ];
    let optional = |slug: &str, module: &str| {
        format!(
            "ModuleOptional app/unit:app/site:{slug}: the import `{module}` {MISSING}; the \
             handler that guards it runs instead; add the package with `uv add` if the code \
             needs it"
        )
    };
    assert_eq!(
        warned(&sites, &["fast", "faster"], &facts()),
        [
            optional("fast", "fast_json"),
            optional("faster", "faster_json")
        ],
        "reached or not"
    );
}

/// The groups `dev` and `lint` of the unit's `app/pyproject.toml`, which
/// `uv sync` leaves out, with the slugs of the packages each would add.
fn left_out() -> LeftOut {
    let packages = |slugs: &[&str]| slugs.iter().map(|&slug| slug.to_owned()).collect();
    LeftOut {
        unit: Id::parse("app/unit:app").unwrap(),
        pyproject: "app/pyproject.toml".to_owned(),
        groups: BTreeMap::from([
            (
                "dev".to_owned(),
                packages(&["pluggy", "pytest", "pytest-cov"]),
            ),
            ("lint".to_owned(), packages(&["pytest", "ruff"])),
        ]),
    }
}

/// The problems of the gate over `sites`, in a unit of which `uv sync`
/// leaves out the groups of [`left_out`].
fn warned_left_out(sites: &[Scattered]) -> Vec<String> {
    lines(gated(sites, &[], &facts(), &[], Some(&left_out()), &[]).problems)
}

/// What a group's fix ends in: the change to the setting that both uv and
/// mentalc read, which an absent setting would turn from `dev` alone.
const DEFAULT_GROUPS: &str = "to `[tool.uv] default-groups` in `app/pyproject.toml`, which is \
                              `[\"dev\"]` when it is not set, then run `uv sync`";

#[test]
fn a_missing_module_a_left_out_group_provides_names_the_group() {
    let sites = [
        import("ruff", at("app.api", ""), "ruff.linter"),
        import("cov", at("app.other", ""), "pytest_cov"),
        import("pytest", at("app.other", ""), "pytest"),
    ];
    let named = |package: &str, groups: &str| {
        format!(
            "the package `{package}` of that name is in a group that `uv sync` leaves out; add \
             {groups} {DEFAULT_GROUPS}, or add the package to the project's dependencies with \
             `uv add` if the code needs it when it runs"
        )
    };
    assert_eq!(
        warned_left_out(&sites),
        [
            format!(
                "ModuleMissing app/unit:app/site:ruff: the import `ruff.linter` {MISSING}; {}",
                named("ruff", "`lint`")
            ),
            format!(
                "ModuleMissingUnreached app/unit:app/site:cov: the import `pytest_cov` {MISSING}; \
                 no entry point reaches it; {}",
                named("pytest-cov", "`dev`")
            ),
            format!(
                "ModuleMissingUnreached app/unit:app/site:pytest: the import `pytest` {MISSING}; \
                 no entry point reaches it; {}",
                named("pytest", "`dev` or `lint`")
            ),
        ]
    );
}

/// `_1` has no letter, so no slug, and no package can be named for it.
#[test]
fn a_missing_module_no_group_names_lists_the_groups_left_out() {
    let sites = [
        import("yaml", at("app.api", ""), "yaml"),
        import("digits", at("app.other", ""), "_1"),
    ];
    let listed = format!(
        "{FIX_MISSING}; if it is in a group that `uv sync` leaves out, of `dev`, `lint`, add that \
         group {DEFAULT_GROUPS}"
    );
    assert_eq!(
        warned_left_out(&sites),
        [
            format!("ModuleMissing app/unit:app/site:yaml: the import `yaml` {MISSING}; {listed}"),
            format!(
                "ModuleMissingUnreached app/unit:app/site:digits: the import `_1` {MISSING}; no \
                 entry point reaches it; {listed}"
            ),
        ]
    );
}

/// A relative import names a module of the project, which no group can
/// provide.
#[test]
fn a_missing_relative_import_names_no_group() {
    let sites = [import("sibling", at("app.api", ""), ".route")];
    assert_eq!(
        warned_left_out(&sites),
        [format!(
            "ModuleMissing app/unit:app/site:sibling: the import `.route` {MISSING}; {FIX_MISSING}"
        )]
    );
}

/// After `uv sync --group dev`, `pytest` is installed but not pinned, so ty
/// finds the targets in it and they are `not_found`: their fix is the
/// group's, while a package no group left out has keeps the generic one.
#[test]
fn a_site_in_a_package_only_a_left_out_group_has_names_the_group() {
    let not_found = |slug: &str, kind, within| {
        (
            site(slug, kind, unresolved(Reason::NotFound)),
            within,
            None,
            None,
        )
    };
    let sites = [
        not_found("fixture", SiteKind::Callee, at("app.api", "handle")),
        not_found("import-pytest", SiteKind::Import, at("app.api", "")),
        not_found("stray", SiteKind::Callee, at("app.api", "helper")),
    ];
    let unpinned = [
        ("fixture", "pytest"),
        ("import-pytest", "pytest"),
        ("stray", "stray"),
    ];
    let mut gaps = gated(&sites, &[], &facts(), &[], Some(&left_out()), &unpinned).causes;
    gaps.sort_by(RootCause::order);
    let route = "it can affect the entry points `app/unit:app/entry:route`";
    assert_eq!(
        lines(gaps.into_iter().map(|gap| gap.diagnostic)),
        [
            format!(
                "SiteUnresolved app/unit:app/site:fixture: the target is in `pytest`, installed \
                 but not pinned, as only a group that `uv sync` leaves out has it (not found) at \
                 `app/unit:app/site:fixture`, `app/unit:app/site:import-pytest`; {route}; add \
                 `dev` or `lint` {DEFAULT_GROUPS}, or add the package to the project's \
                 dependencies with `uv add` if the code needs it when it runs"
            ),
            format!(
                "SiteUnresolved app/unit:app/site:stray: the site has no target (not found) at \
                 `app/unit:app/site:stray`; {route}; check that it names something the code or \
                 the environment defines"
            ),
        ]
    );
    let no_group = gated(&sites[..1], &[], &facts(), &[], None, &unpinned[..1]).causes;
    assert!(
        no_group[0]
            .diagnostic
            .message
            .starts_with("the site has no target (not found)"),
        "with no group left out, the fix is the generic one"
    );
}

/// Review Focus 4: the module of the route's handler imports `app.util`,
/// whose top line imports a module that is nowhere.
#[test]
fn an_import_at_module_level_of_an_imported_module_is_reached() {
    let sites = [
        (
            site(
                "import-util",
                SiteKind::Import,
                Outcome::Resolved(at("app.util", "")),
            ),
            at("app.api", ""),
            None,
            None,
        ),
        import("gone", at("app.util", ""), "gone"),
    ];
    assert_eq!(
        warned(&sites, &[], &facts()),
        [format!(
            "ModuleMissing app/unit:app/site:gone: the import `gone` {MISSING}; {FIX_MISSING}"
        )]
    );
}

/// The facts of [`facts`] with `URL`, which has a default everywhere and
/// is read at `sites`; `HOME` is required and read in the route's handler.
fn with_optional_read(sites: &[&str]) -> Facts {
    let mut facts = facts();
    facts.configs.push(Config {
        id: id("config:url"),
        name: "URL".to_owned(),
        required: false,
        sites: sites
            .iter()
            .map(|slug| id(&format!("site:{slug}")))
            .collect(),
        source: Source::Extractor,
    });
    facts
}

/// A read of a configuration value in a test, one in the route's helper,
/// and the read of `HOME`.
fn reads() -> Vec<Scattered> {
    let read = |slug: &str, within: Definition| {
        (
            site(slug, SiteKind::Callee, external("lib")),
            within,
            None,
            None,
        )
    };
    vec![
        read("in-test", at("tests.test_api", "test_handle")),
        read("in-helper", at("app.api", "helper")),
        read("closed", at("app.api", "handle")),
    ]
}

#[test]
fn an_optional_read_only_a_test_reaches_gives_no_warning() {
    assert_eq!(
        warned(&reads(), &[], &with_optional_read(&["in-test"])),
        Vec::<String>::new()
    );
}

#[test]
fn an_optional_read_an_entry_point_reaches_warns() {
    assert_eq!(
        warned(
            &reads(),
            &[],
            &with_optional_read(&["in-test", "in-helper"])
        ),
        [
            "ConfigOptional app/unit:app/config:url: every read of `URL` has a default, so the \
             model carries both the case where it is set and the case where it is not; nothing \
             needs fixing"
        ]
    );
}
