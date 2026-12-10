//! Stage 2 for Python: parse each file, list its reference sites, resolve
//! each with the type checker, and give each its ID within the build unit;
//! check the declarations of the packages the sites reach with the same
//! checker, and generate their packs.

mod calls;
mod config;
mod effects;
mod entries;
mod facts;
mod fields;
mod flow;
mod gate;
mod inserts;
mod lookup;
mod obligations;
mod parse;
mod resolve;
mod settings;
mod sites;
mod stored;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use mental_model::{
    Anchor, BuildUnit, Call, Checker, Config, Definition, Delivery, Diagnostic, Effect, EffectKind,
    Entry, External, Field, Flow, Id, IsolationLevel, Kind, Means, Obligation, ObligationKind,
    Outcome, Package, Pin, RuleKind, Setting, Site, SiteKind, Slot, Slug, Source, Stored, Touched,
    slugify,
};
use ruff_python_ast::ModModule;
use ruff_text_size::{TextLen, TextRange, TextSize};
use ty_module_resolver::ModuleName;

use crate::LeftOut;
use crate::pack::{self, Declared, Generated, Installed};

pub use facts::UsedPack;
pub use gate::{Gated, RootCause};
pub use resolve::ResolveError;

/// One Python file of a build unit, as read from the project directory.
#[derive(Clone, Copy, Debug)]
pub struct PythonFile<'a> {
    /// Relative to the project directory, with `/` between folders, under
    /// one of the unit's roots, ending in `.py`.
    pub path: &'a str,
    pub text: &'a str,
}

/// What the type checker needs beside the build unit: where the project is
/// and which files each installed distribution holds. The environment's
/// directory and the Python version come from the build unit.
#[derive(Clone, Copy, Debug)]
pub struct Environment<'a> {
    /// The project directory: absolute, with no `..` segment, which ty would
    /// not match against the roots.
    pub project_dir: &'a str,
    /// The `RECORD` of each installed distribution.
    pub records: &'a [DistRecord<'a>],
}

/// The `RECORD` file of one installed distribution: the files it installed.
#[derive(Clone, Copy, Debug)]
pub struct DistRecord<'a> {
    /// The name of its folder in `site-packages`: `<name>-<version>.dist-info`.
    pub dist_info: &'a str,
    pub text: &'a str,
}

/// The reference sites of a build unit, with the anchor of each.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sites {
    pub sites: Vec<Site>,
    pub anchors: Vec<Anchor>,
}

/// A build unit opened in the type checker: its sites, resolved, and the
/// checker kept open for the declarations' symbols and the facts, so each
/// unit is checked once.
pub struct Analysis<'a> {
    unit: &'a BuildUnit,
    files: &'a [PythonFile<'a>],
    resolver: resolve::Resolver,
    symbols: Symbols,
    sites: Sites,
    /// Each site with where it is written, in the order of `sites`.
    located: Vec<Located<'a>>,
    problems: Vec<Diagnostic>,
}

/// A site's place in its file, for the facts that rest on it.
struct Located<'a> {
    path: &'a str,
    range: TextRange,
    kind: SiteKind,
    /// The function, class or module that holds the site.
    within: Definition,
    /// Where ty is asked what the binding the site goes through is.
    binding: Option<TextSize>,
    /// For an import, the name it binds.
    bound: Option<String>,
    /// The name as the code writes it: for an import, the module.
    written: String,
    /// Whether a handler of a failed import guards it.
    guarded: bool,
    /// For a `not_found` target in an installed distribution the unit does
    /// not pin: the slug of its name.
    unpinned: Option<String>,
}

/// Opens the unit's files in ty, with a file that names every definition
/// `declarations` name, and lists and resolves every reference site. A file
/// that does not parse gives a `syntax-error` per error, and the sites of
/// the tree the parser recovered; an import of a module that is nowhere is
/// for [`Analysis::gate`] to report, as it needs the entry points.
///
/// # Errors
///
/// When the project directory is relative or has a `..` segment, the build
/// unit records no environment or Python version, or ty cannot check that
/// version or open the project.
///
/// # Panics
///
/// When a file is not a `.py` file under one of the unit's roots: `mentalc`
/// passes only those.
pub fn analyse<'a>(
    unit: &'a BuildUnit,
    pins: &[Pin],
    environment: &Environment,
    files: &'a [PythonFile<'a>],
    declarations: &[Declaration],
) -> Result<Analysis<'a>, ResolveError> {
    let symbols = Symbols::new(declarations);
    let resolver = resolve::Resolver::new(unit, pins, environment, files, &symbols.file())?;
    let mut problems = Vec::new();
    let mut found = Vec::new();
    for file in files {
        let (module, file_problems) = parse::parse(file.path, file.text);
        problems.extend(file_problems);
        let listed = sites::sites(&module_name(file.path, &unit.roots), &module.body);
        let checked = resolver.check(file, &listed);
        for (site, check) in listed.iter().zip(&checked) {
            if let Some(call) = site.call
                && !escapes(check, &checked[call])
            {
                continue;
            }
            let (module, name) = (&site.within.module, &site.within.name);
            let words = format!("{module} {name} {} {}", site.kind.as_str(), site.name);
            found.push(Found {
                file,
                range: site.range,
                kind: site.kind,
                written: site.name.clone(),
                guarded: site.guarded,
                slug: slugify(&words).expect("a site's words hold its kind's name"),
                outcome: check.outcome.clone(),
                within: site.within.clone(),
                binding: site.binding,
                bound: site.bound.clone(),
                unpinned: check.unpinned.clone(),
            });
        }
    }
    found.sort_by(|a, b| a.position().cmp(&b.position()));
    let slugs = counted(found.iter().map(|site| &site.slug));
    let mut sites = Sites {
        sites: Vec::new(),
        anchors: Vec::new(),
    };
    let mut located = Vec::new();
    for (site, slug) in found.into_iter().zip(slugs) {
        let id = unit.id.child(Kind::Site, &slug);
        let (path, text) = (site.file.path, site.file.text);
        sites.anchors.push(crate::anchor::anchor(
            id.clone(),
            path,
            text,
            site.range.into(),
        ));
        located.push(Located {
            path,
            range: site.range,
            kind: site.kind,
            within: site.within,
            binding: site.binding,
            bound: site.bound,
            written: site.written,
            guarded: site.guarded,
            unpinned: site.unpinned,
        });
        sites.sites.push(Site {
            id,
            kind: site.kind,
            outcome: site.outcome,
            checker: Checker {
                name: "ty".to_owned(),
                version: resolve::TY_VERSION.to_owned(),
            },
            source: Source::Extractor,
        });
    }
    Ok(Analysis {
        unit,
        files,
        resolver,
        symbols,
        sites,
        located,
        problems,
    })
}

/// Whether a name handed to a call escapes: it is a repository `def` or
/// `class`, or the checker cannot say what it is and its type may be
/// called, and the callee is not in the repository, so outside code may
/// call it.
fn escapes(argument: &resolve::Checked, call: &resolve::Checked) -> bool {
    let outside = !matches!(call.outcome, Outcome::Resolved(_));
    let callable = match argument.outcome {
        Outcome::Resolved(_) => argument.definition,
        Outcome::External(_) => false,
        Outcome::Unresolved { .. } => !argument.uncallable,
    };
    outside && callable
}

/// A site with the slug of its words, before its group gives it a counter.
struct Found<'a> {
    file: &'a PythonFile<'a>,
    range: TextRange,
    kind: SiteKind,
    written: String,
    guarded: bool,
    slug: Slug,
    outcome: Outcome,
    within: Definition,
    binding: Option<TextSize>,
    bound: Option<String>,
    unpinned: Option<String>,
}

impl Found<'_> {
    /// The order of sites: by file, then where each starts and ends.
    fn position(&self) -> (&str, TextSize, TextSize) {
        (self.file.path, self.range.start(), self.range.end())
    }
}

/// A declaration, with the hash of what generates a pack from it.
#[derive(Clone, Copy, Debug)]
pub struct Declaration<'a> {
    pub declared: &'a Declared,
    pub generator: &'a str,
}

/// A package the unit's sites reach that has a declaration, at the version
/// installed: what its pack is found in a store by, or generated for.
#[derive(Clone, Copy, Debug)]
pub struct Reached<'a> {
    pub declaration: &'a Declaration<'a>,
    pub installed: Installed<'a>,
}

/// Each package the unit's sites reach that has a declaration, in the order
/// of their packages: the version installed is the pin's, or for the
/// standard library the unit's Python version. A database's declaration is
/// no package's, whatever a pin is named.
///
/// # Errors
///
/// When the unit has no Python version, as [`analyse`].
///
/// # Panics
///
/// When a site names a pin that is not in `pins`: `mentalc` passes the pins
/// the sites were resolved with.
pub fn reached_packs<'a>(
    unit: &'a BuildUnit,
    pins: &'a [Pin],
    sites: &'a [Site],
    declarations: &'a [Declaration<'a>],
) -> Result<Vec<Reached<'a>>, ResolveError> {
    let python = unit.python.as_ref().ok_or(ResolveError::Unprepared {
        missing: "Python version",
    })?;
    let packages: BTreeSet<&Package> = sites
        .iter()
        .filter_map(|site| match &site.outcome {
            Outcome::External(external) => Some(&external.package),
            Outcome::Resolved(_) | Outcome::Unresolved { .. } => None,
        })
        .collect();
    let mut reached = Vec::new();
    for package in packages {
        let (name, installed) = match package {
            Package::Pin(id) => {
                let pin = pins
                    .iter()
                    .find(|pin| pin.id == *id)
                    .expect("a site names only the pins it was resolved with");
                let installed = Installed {
                    package,
                    version: &pin.version,
                    record: id,
                };
                (pin.package.as_str(), installed)
            }
            Package::Stdlib => {
                let installed = Installed {
                    package,
                    version: &python.version,
                    record: &unit.id,
                };
                ("stdlib", installed)
            }
        };
        if let Some(declaration) = declarations.iter().find(|declaration| {
            declaration.declared.versions.is_some() && declaration.declared.package == name
        }) {
            reached.push(Reached {
                declaration,
                installed,
            });
        }
    }
    Ok(reached)
}

impl Analysis<'_> {
    /// The unit's reference sites, with their outcomes and anchors.
    #[must_use]
    pub fn sites(&self) -> &Sites {
        &self.sites
    }

    /// What listing and resolving the sites found wrong in the unit's files.
    #[must_use]
    pub fn problems(&self) -> &[Diagnostic] {
        &self.problems
    }

    /// Generates the pack of each of `reached`, in its order: it checks
    /// that the installed version lies in the declaration's versions, and
    /// asks ty for every definition the declaration names. A version
    /// outside the range gives a `declaration-version`, and a definition ty
    /// does not find where the declaration says, or a rule's symbol it
    /// finds in another package, a `declaration-symbol-missing`, in place of
    /// the pack.
    ///
    /// # Panics
    ///
    /// When a declaration of `reached` was not among those the unit was
    /// opened with: its symbols were not written for the checker.
    #[must_use]
    pub fn generate_packs(&self, reached: &[Reached]) -> Vec<Result<Generated, Vec<Diagnostic>>> {
        let asked: BTreeSet<&Definition> = reached
            .iter()
            .flat_map(|reached| pack::named(reached.declaration.declared).map(|(at, _)| at))
            .collect();
        let asks: Vec<TextSize> =
            asked
                .iter()
                .map(|at| {
                    *self.symbols.asks.get(*at).expect(
                        "the unit was opened with the declarations of every reached package",
                    )
                })
                .collect();
        let found: BTreeMap<&Definition, BTreeSet<Outcome>> = asked
            .into_iter()
            .zip(self.resolver.declarations(&self.symbols.file(), &asks))
            .collect();
        reached
            .iter()
            .map(|reached| {
                pack::generate(
                    reached.declaration.declared,
                    &reached.installed,
                    reached.declaration.generator,
                    &found,
                )
            })
            .collect()
    }
}

/// What a build unit's code does, as far as this stage finds it: its entry
/// points, calls between its functions, configuration reads, settings,
/// effects, tracked fields, stored classes, obligations and flows, with the
/// anchor of each.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Facts {
    pub entries: Vec<Entry>,
    pub calls: Vec<Call>,
    pub configs: Vec<Config>,
    pub settings: Vec<Setting>,
    pub effects: Vec<Effect>,
    pub fields: Vec<Field>,
    pub stored: Vec<Stored>,
    pub obligations: Vec<Obligation>,
    pub flows: Vec<Flow>,
    pub anchors: Vec<Anchor>,
    /// Each setting found in more than one place, so not kept, with the
    /// anchor of each place, in the order of their IDs: the gate reports an
    /// isolation level or a late-ack setting among them.
    pub repeated_settings: Vec<(Setting, Anchor)>,
    pub guards: Guards,
    /// Each task entry's delivery, by its ID, with the `setting` fact that
    /// decided it when one did; an entry whose delivery the code leaves
    /// unclear has none.
    pub deliveries: BTreeMap<Id, (Delivery, Option<Id>)>,
}

/// What stage 3 needs of the rules behind the facts to give a move its
/// evidence (spec 8.1), which no record of stage 2 holds: the exceptions
/// as the checker found them in the unit, and the database's default.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Guards {
    /// What a flush raises when a unique field of a stored class repeats a
    /// value, by the `stored` fact's ID.
    pub unique_raises: BTreeMap<Id, External>,
    /// What a flush raises when a row's version changed since its read, by
    /// the `stored` fact's ID.
    pub version_raises: BTreeMap<Id, External>,
    /// Each `setting` fact of an isolation level, by its ID, with what its
    /// rule raises.
    pub isolation: BTreeMap<Id, Option<External>>,
    /// The database's rule of the level a unit takes when its code sets
    /// none, and that level; set by the build for a unit with a stored
    /// class.
    pub database: Option<(Id, IsolationLevel)>,
}

/// What ty finds at an offset of one file.
type Ask<'a> = Box<dyn Fn(TextSize) -> BTreeSet<Outcome> + 'a>;

impl Analysis<'_> {
    /// The unit's facts, from its sites, its syntax and the rules of
    /// `packs`. Where two facts would have one ID, neither is written.
    ///
    /// # Panics
    ///
    /// When a file is not a `.py` file under one of the unit's roots, as
    /// [`analyse`].
    #[must_use]
    pub fn facts(&self, packs: &[UsedPack]) -> Facts {
        let rules = facts::Rules::new(packs);
        let trees: Vec<_> = self
            .files
            .iter()
            .map(|file| parse::parse(file.path, file.text).0)
            .collect();
        let syntaxes: Vec<facts::Syntax> = self
            .files
            .iter()
            .zip(&trees)
            .map(|(file, tree)| {
                facts::Syntax::of(&module_name(file.path, &self.unit.roots), &tree.body)
            })
            .collect();
        let declared: Vec<Ask> = self
            .files
            .iter()
            .map(|file| -> Ask {
                Box::new(move |at| first(self.resolver.declarations(file, &[at])))
            })
            .collect();
        let typed: Vec<Ask> = self
            .files
            .iter()
            .map(|file| -> Ask {
                Box::new(move |at| first(self.resolver.type_definitions(file, &[at])))
            })
            .collect();
        let contexts: Vec<facts::Context> = self
            .files
            .iter()
            .enumerate()
            .map(|(index, file)| facts::Context {
                unit: &self.unit.id,
                text: file.text,
                rules: &rules,
                sites: self.sites_of(file),
                declared: &*declared[index],
                typed: &*typed[index],
            })
            .collect();
        let lookup = lookup::Lookup::new(&contexts, &syntaxes);
        let mut found = Facts::default();
        let (configs_at, slots) = self.declared_facts(&contexts, &syntaxes, &lookup, &mut found);
        let raised = self.raised(packs);
        let known = effects::Known {
            lookup: &lookup,
            contexts: &contexts,
            entries: &found.entries,
            configs: &configs_at,
            raised: &raised,
        };
        let (effects, queries, mut effects_at) = self.effects(&contexts, &syntaxes, &known);
        let obligations = self.obligations(&trees, &contexts, &lookup);
        let tests = field_tests(
            &contexts,
            &syntaxes,
            &lookup,
            &effects,
            &queries,
            &obligations,
        );
        effects_at.retain(|(_, _, id)| effects.holds(id));
        self.flows(
            &trees,
            &contexts,
            &syntaxes,
            &obligations,
            &effects_at,
            &mut found,
        );
        for (obligation, file, range) in obligations {
            found.anchors.push(self.anchor(&obligation.id, file, range));
            found.obligations.push(obligation);
        }
        effects.finish(&mut found.effects, &mut found.anchors);
        for (field, file, range) in fields::tracked(&self.unit.id, &lookup, &found.effects, &tests)
        {
            found.anchors.push(self.anchor(&field.id, file, range));
            found.fields.push(field);
        }
        for (stored, file, range) in stored::stored(&self.unit.id, &lookup) {
            found.anchors.push(self.anchor(&stored.id, file, range));
            found.stored.push(stored);
        }
        let kinds = rule_kinds(packs);
        found.guards = guards(&kinds, &raised, &found.stored, &found.settings);
        let written = found.repeated_settings.iter().map(|(setting, _)| setting);
        found.deliveries = deliveries(&kinds, &slots, found.settings.iter().chain(written));
        found.entries.sort();
        found.calls.sort();
        found.configs.sort();
        found.settings.sort();
        found.effects.sort();
        found.fields.sort();
        found.stored.sort();
        found.obligations.sort();
        found.flows.sort();
        found.anchors.sort();
        found
    }

    /// The anchor of `id` at `range` of the file at `index`.
    fn anchor(&self, id: &mental_model::Id, index: usize, range: TextRange) -> Anchor {
        let file = &self.files[index];
        crate::anchor::anchor(id.clone(), file.path, file.text, range.into())
    }

    /// The effects of the unit's files, kept where no two have one ID, with
    /// the reads of a stored class's records, each with its file's index,
    /// ID, call and class, and the file's index, range and ID of each.
    fn effects<'s>(
        &self,
        contexts: &[facts::Context],
        syntaxes: &[facts::Syntax<'s>],
        known: &effects::Known,
    ) -> (facts::Kept<Effect>, Vec<Query<'s>>, Vec<EffectAt>) {
        let mut effects = facts::Kept::new();
        let mut queries = Vec::new();
        let mut effects_at = Vec::new();
        for (index, ((file, syntax), context)) in
            self.files.iter().zip(syntaxes).zip(contexts).enumerate()
        {
            for (effect, range, call) in effects::effects(context, syntax, known) {
                if let (Some(call), EffectKind::Read, Some(Touched::Store { class, field: None })) =
                    (call, effect.kind, &effect.on)
                {
                    queries.push((index, effect.id.clone(), call, class.clone()));
                }
                effects_at.push((index, range, effect.id.clone()));
                effects.add(&effect.id.clone(), effect, file, range);
            }
        }
        (effects, queries, effects_at)
    }

    /// The obligations of the unit's files, each with its file's index and
    /// range: a condition with its text, and what it compares when it
    /// compares a stored field.
    fn obligations(
        &self,
        trees: &[ModModule],
        contexts: &[facts::Context],
        lookup: &lookup::Lookup,
    ) -> Vec<(Obligation, usize, TextRange)> {
        let mut found = Vec::new();
        for (index, (file, tree)) in self.files.iter().zip(trees).enumerate() {
            let module = module_name(file.path, &self.unit.roots);
            for listed in obligations::obligations(&module, file.text, &tree.body) {
                let words = format!(
                    "{} {} {}",
                    dotted(&listed.within),
                    listed.kind.as_str(),
                    listed.words
                );
                let slug = slugify(&words).expect("an obligation's words hold its kind's name");
                found.push((index, listed, slug));
            }
        }
        found.sort_by_key(|(index, listed, _)| {
            let path = self.files[*index].path;
            (path, listed.range.start(), listed.range.end())
        });
        let slugs = counted(found.iter().map(|(_, _, slug)| slug));
        found
            .into_iter()
            .zip(slugs)
            .map(|((index, listed, _), slug)| {
                let condition = listed.kind == ObligationKind::Condition;
                let text = self.files[index].text;
                let obligation = Obligation {
                    id: self.unit.id.child(Kind::Obligation, &slug),
                    within: listed.within,
                    kind: listed.kind,
                    text: condition.then(|| fields::spaced(&text[listed.range])),
                    compares: listed
                        .operand
                        .and_then(|operand| fields::comparison(&contexts[index], lookup, operand)),
                    source: Source::Extractor,
                };
                (obligation, index, listed.range)
            })
            .collect()
    }

    /// The flow of each scope of the unit's files that holds a step, with
    /// its anchor, added to `found`. A step names one of `obligations`, one
    /// of the effects kept, each with its file's index and range, or a call
    /// of a repository function.
    fn flows(
        &self,
        trees: &[ModModule],
        contexts: &[facts::Context],
        syntaxes: &[facts::Syntax],
        obligations: &[(Obligation, usize, TextRange)],
        effects_at: &[EffectAt],
        found: &mut Facts,
    ) {
        let functions: BTreeSet<Definition> = syntaxes
            .iter()
            .flat_map(|syntax| syntax.functions.keys().cloned())
            .collect();
        let mut listed = Vec::new();
        for (index, ((file, tree), (context, syntax))) in self
            .files
            .iter()
            .zip(trees)
            .zip(contexts.iter().zip(syntaxes))
            .enumerate()
        {
            let made = calls::calls(context, syntax, &functions);
            let mut effects: BTreeMap<flow::At, Vec<&mental_model::Id>> = BTreeMap::new();
            for (_, range, id) in effects_at.iter().filter(|(at, _, _)| *at == index) {
                let ids = effects.entry((range.start(), range.end())).or_default();
                ids.push(id);
                ids.sort();
            }
            let marks = flow::Marks {
                obligations: obligations
                    .iter()
                    .filter(|(_, at, _)| *at == index)
                    .map(|(obligation, _, range)| {
                        (
                            (range.start(), range.end(), obligation.kind),
                            &obligation.id,
                        )
                    })
                    .collect(),
                effects,
                calls: made
                    .iter()
                    .map(|call| ((call.range.start(), call.range.end()), &call.site))
                    .collect(),
                handler_types: context
                    .sites
                    .iter()
                    .filter(|((_, _, kind), _)| *kind == SiteKind::HandlerType.as_str())
                    .map(|((start, end, _), (site, _))| ((*start, *end), *site))
                    .collect(),
            };
            let module = module_name(file.path, &self.unit.roots);
            for flow in flow::flows(&module, &tree.body, &marks) {
                let slug = slugify(&dotted(&flow.within)).expect("a scope's words hold its module");
                listed.push((file, flow, slug));
            }
        }
        listed.sort_by_key(|(file, flow, _)| (file.path, flow.range.start(), flow.range.end()));
        let slugs = counted(listed.iter().map(|(_, _, slug)| slug));
        for ((file, flow, _), slug) in listed.into_iter().zip(slugs) {
            let id = self.unit.id.child(Kind::Flow, &slug);
            found.anchors.push(crate::anchor::anchor(
                id.clone(),
                file.path,
                file.text,
                flow.range.into(),
            ));
            found.flows.push(Flow {
                id,
                within: flow.within,
                steps: flow.steps,
                source: Source::Extractor,
            });
        }
    }

    /// The entry points, settings, configuration reads and calls of the
    /// unit, added to `found`, with the configuration read at each place,
    /// by file and range, and the slot rule of each route, task and command
    /// kept, by its ID.
    fn declared_facts(
        &self,
        contexts: &[facts::Context],
        syntaxes: &[facts::Syntax],
        lookup: &lookup::Lookup,
        found: &mut Facts,
    ) -> (effects::ConfigsAt, BTreeMap<Id, Id>) {
        let functions: BTreeSet<Definition> = syntaxes
            .iter()
            .flat_map(|syntax| syntax.functions.keys().cloned())
            .collect();
        let mut entries = facts::Kept::new();
        let mut settings = facts::Kept::new();
        let mut scheduled = Vec::new();
        let mut reads = Vec::new();
        let mut configs_at = BTreeMap::new();
        let mut made = Vec::new();
        let mut slots = BTreeMap::new();
        for (index, ((file, syntax), context)) in
            self.files.iter().zip(syntaxes).zip(contexts).enumerate()
        {
            let (registered, timers) = entries::entries(context, syntax, lookup);
            for (entry, slot, range) in registered {
                slots.insert(entry.id.clone(), slot);
                entries.add(&entry.id.clone(), entry, file, range);
            }
            scheduled.extend(timers.into_iter().map(|timer| (file, timer)));
            for (setting, range) in settings::settings(context, syntax) {
                settings.add(&setting.id.clone(), setting, file, range);
            }
            for read in config::reads(context, syntax) {
                if let Some(slug) = slugify(&read.name) {
                    let at = (index, read.range.start(), read.range.end());
                    configs_at.insert(at, self.unit.id.child(Kind::Config, &slug));
                }
                reads.push((file, read));
            }
            made.extend(
                calls::calls(context, syntax, &functions)
                    .into_iter()
                    .map(|call| (file, call)),
            );
        }
        slots.retain(|entry, _| entries.holds(entry));
        entries::schedules(scheduled, &self.unit.id, &mut entries);
        entries.finish(&mut found.entries, &mut found.anchors);
        found.repeated_settings = settings.repeated().cloned().collect();
        settings.finish(&mut found.settings, &mut found.anchors);
        config::records(reads, &self.unit.id, found);
        calls::edges(made, &self.unit.id, found);
        (configs_at, slots)
    }

    /// The sites of `file`, by where each is written and its kind.
    fn sites_of(&self, file: &PythonFile) -> facts::SitesAt<'_> {
        self.located
            .iter()
            .zip(&self.sites.sites)
            .filter(|(located, _)| located.path == file.path)
            .map(|(located, site)| {
                let key = (
                    located.range.start(),
                    located.range.end(),
                    located.kind.as_str(),
                );
                (key, (&site.id, &site.outcome))
            })
            .collect()
    }

    /// Each exception a rule of `packs` names, as the checker finds it: an
    /// effect's, a store's and a setting's.
    fn raised(&self, packs: &[UsedPack]) -> BTreeMap<Definition, External> {
        let named: BTreeSet<&Definition> = packs
            .iter()
            .flat_map(|used| &used.pack.rules)
            .flat_map(|rule| match &rule.kind {
                RuleKind::Effect { raises, .. } => raises.iter().collect(),
                RuleKind::Store {
                    unique_raises,
                    version_raises,
                    ..
                } => unique_raises.iter().chain(version_raises).collect(),
                RuleKind::Setting { raises, .. } => raises.iter().collect(),
                RuleKind::Slot(_) | RuleKind::Type { .. } | RuleKind::Config { .. } => Vec::new(),
            })
            .collect();
        let named: Vec<(&Definition, TextSize)> = named
            .into_iter()
            .filter_map(|at| Some((at, *self.symbols.asks.get(at)?)))
            .collect();
        let asks: Vec<TextSize> = named.iter().map(|(_, ask)| *ask).collect();
        named
            .into_iter()
            .zip(self.resolver.declarations(&self.symbols.file(), &asks))
            .filter_map(|((at, _), found)| {
                let mut found = found.into_iter();
                match (found.next(), found.next()) {
                    (Some(Outcome::External(external)), None) => Some((at.clone(), external)),
                    _ => None,
                }
            })
            .collect()
    }
}

/// The kind of each rule of the packs a unit uses, by its ID, with the ID
/// of its pack's record.
type RuleKinds<'p> = BTreeMap<&'p Id, (&'p RuleKind, &'p Id)>;

fn rule_kinds<'p>(packs: &[UsedPack<'p>]) -> RuleKinds<'p> {
    packs
        .iter()
        .flat_map(|used| {
            used.pack
                .rules
                .iter()
                .map(|rule| (&rule.id, (&rule.kind, used.record)))
        })
        .collect()
}

/// The guards of the unit whose rules are those of `kinds`, of its
/// `stored` and `settings` facts, each exception as `raised` holds it; the
/// database's default is the build's to set.
fn guards(
    kinds: &RuleKinds,
    raised: &BTreeMap<Definition, External>,
    stored: &[Stored],
    settings: &[Setting],
) -> Guards {
    let store_raises: BTreeMap<&Id, [&Option<Definition>; 2]> = kinds
        .iter()
        .filter_map(|(id, (kind, _))| {
            if let RuleKind::Store {
                unique_raises,
                version_raises,
                ..
            } = kind
            {
                Some((*id, [unique_raises, version_raises]))
            } else {
                None
            }
        })
        .collect();
    let found = |named: &Option<Definition>| named.as_ref().and_then(|at| raised.get(at)).cloned();
    let mut guards = Guards::default();
    for stored in stored {
        let [unique_raises, version_raises] = store_raises[&stored.rule];
        if let Some(raises) = found(unique_raises) {
            guards.unique_raises.insert(stored.id.clone(), raises);
        }
        if let Some(raises) = found(version_raises) {
            guards.version_raises.insert(stored.id.clone(), raises);
        }
    }
    for setting in settings {
        let (kind, _) = kinds[&setting.rule];
        if let RuleKind::Setting {
            means: Some(Means::Isolation),
            raises,
            ..
        } = kind
        {
            guards.isolation.insert(setting.id.clone(), found(raises));
        }
    }
    guards
}

/// The delivery of each task entry among `slots`, which give each entry's
/// slot rule, by the entry's ID: its slot's, unless a late-ack setting
/// `written` by a rule of the slot's pack decides it, by `True` or `False`
/// as the code writes it. Where that pack's late-ack setting is written
/// more than once, or holds anything else, the entry has no delivery, as
/// the extractor never guesses one; the gate reports it.
fn deliveries<'s>(
    kinds: &RuleKinds,
    slots: &BTreeMap<Id, Id>,
    written: impl IntoIterator<Item = &'s Setting>,
) -> BTreeMap<Id, (Delivery, Option<Id>)> {
    let mut late_acks: BTreeMap<&Id, Vec<&Setting>> = BTreeMap::new();
    for setting in written {
        if let (
            RuleKind::Setting {
                means: Some(Means::LateAck),
                ..
            },
            pack,
        ) = kinds[&setting.rule]
        {
            late_acks.entry(pack).or_default().push(setting);
        }
    }
    slots
        .iter()
        .filter_map(|(entry, slot)| {
            let (RuleKind::Slot(Slot::Task { delivery, .. }), pack) = kinds[slot] else {
                return None;
            };
            let decided = match late_acks.get(pack).map(Vec::as_slice) {
                None => (*delivery, None),
                Some([setting]) => (late_ack(&setting.value)?, Some(setting.id.clone())),
                Some(_) => return None,
            };
            Some((entry.clone(), decided))
        })
        .collect()
}

/// The delivery a late-ack setting gives its pack's tasks, by its `value`
/// as the code writes it: `True` acknowledges a message once its handler
/// ends, `False` on receipt, and anything else decides nothing.
fn late_ack(value: &str) -> Option<Delivery> {
    match value {
        "True" => Some(Delivery::AtLeastOnce),
        "False" => Some(Delivery::AtMostOnce),
        _ => None,
    }
}

/// A read of a stored class's records: its file's index, its effect's ID,
/// its call and the class.
type Query<'s> = (
    usize,
    mental_model::Id,
    &'s ruff_python_ast::ExprCall,
    Definition,
);

/// An effect's file's index, range and ID.
type EffectAt = (usize, TextRange, mental_model::Id);

/// What tests each stored field: each condition that reads it, and each
/// read of a stored class among `queries` whose query filters on it; a
/// query whose effect shares its ID with another, so is not kept, tests
/// nothing.
fn field_tests(
    contexts: &[facts::Context],
    syntaxes: &[facts::Syntax],
    lookup: &lookup::Lookup,
    effects: &facts::Kept<Effect>,
    queries: &[Query],
    obligations: &[(Obligation, usize, TextRange)],
) -> Vec<(fields::FieldOf, mental_model::Id)> {
    let mut tests = Vec::new();
    let conditions = obligations
        .iter()
        .filter(|(obligation, _, _)| obligation.kind == ObligationKind::Condition);
    for (obligation, index, range) in conditions {
        let read = fields::read_in(&contexts[*index], lookup, &syntaxes[*index], *range);
        tests.extend(read.into_iter().map(|field| (field, obligation.id.clone())));
    }
    for (index, id, call, class) in queries.iter().filter(|query| effects.holds(&query.1)) {
        let filtered = fields::filtered(&contexts[*index], lookup, &syntaxes[*index], call, class);
        tests.extend(filtered.into_iter().map(|field| (field, id.clone())));
    }
    tests
}

/// The one answer ty gives to the one question it was asked.
fn first(mut answers: Vec<BTreeSet<Outcome>>) -> BTreeSet<Outcome> {
    answers
        .pop()
        .expect("ty answers each offset it is asked about")
}

impl Analysis<'_> {
    /// The gate (specification 6.4): a diagnostic per root cause of the
    /// counting gaps among the unit's sites, with the size of its effect,
    /// given its `facts`, the `pins` it was opened with and the packages
    /// with a declaration it `reached`. A gap whose package has no
    /// declaration is `pack-missing`; one that is unresolved is
    /// `site-unresolved`, grouped by the binding it goes through. A unit
    /// with sites and no entry point is `entry-missing` alone. Beside the
    /// gaps, the problems that keep to what an entry point reaches: an
    /// import of a module that is nowhere, whose fix names those of the
    /// groups `left_out` that are the unit's, a configuration value read
    /// with a default everywhere, and a setting of the isolation level, by
    /// a rule of a reached declaration, that names no level; and, wherever
    /// it is, an isolation level set in more than one place, and a late-ack
    /// setting set in more than one place or to no `True` or `False`.
    ///
    /// # Panics
    ///
    /// When a file is not a `.py` file under one of the unit's roots, as
    /// [`analyse`].
    #[must_use]
    pub fn gate(
        &self,
        facts: &Facts,
        pins: &[Pin],
        reached: &[Reached],
        left_out: &[LeftOut],
    ) -> Gated {
        let left_out = left_out.iter().find(|left| left.unit == self.unit.id);
        let functions: BTreeSet<Definition> = self
            .files
            .iter()
            .flat_map(|file| {
                let tree = parse::parse(file.path, file.text).0;
                let module = module_name(file.path, &self.unit.roots);
                facts::Syntax::of(&module, &tree.body)
                    .functions
                    .into_keys()
                    .collect::<Vec<_>>()
            })
            .collect();
        let declared: BTreeSet<&Package> = reached
            .iter()
            .map(|reached| reached.installed.package)
            .collect();
        let slotted: BTreeSet<&str> = reached
            .iter()
            .map(|reached| reached.declaration.declared)
            .filter(|declared| {
                declared
                    .rules
                    .iter()
                    .any(|rule| matches!(rule.kind, RuleKind::Slot(_)))
            })
            .map(|declared| declared.package.as_str())
            .collect();
        let means: BTreeMap<&Id, Means> = reached
            .iter()
            .flat_map(|reached| &reached.declaration.declared.rules)
            .filter_map(|rule| {
                if let RuleKind::Setting {
                    means: Some(means), ..
                } = rule.kind
                {
                    Some((&rule.id, means))
                } else {
                    None
                }
            })
            .collect();
        let packages: BTreeMap<Package, (String, bool)> = pins
            .iter()
            .map(|pin| (Package::Pin(pin.id.clone()), pin.package.clone()))
            .chain([(Package::Stdlib, "stdlib".to_owned())])
            .map(|(package, name)| {
                let known = declared.contains(&package);
                (package, (name, known))
            })
            .collect();
        let seen: Vec<gate::Seen> = self
            .located
            .iter()
            .zip(&self.sites.sites)
            .map(|(located, site)| gate::Seen {
                site,
                within: &located.within,
                binding: located.binding.map(|at| (located.path, at)),
                bound: located.bound.as_deref(),
                written: &located.written,
                guarded: located.guarded,
                unpinned: located.unpinned.as_deref(),
            })
            .collect();
        let binding = |one: &gate::Seen| -> Option<String> {
            let (path, at) = one.binding?;
            let file = self
                .files
                .iter()
                .find(|file| file.path == path)
                .expect("a located site's path is one of the unit's files");
            let found = first(self.resolver.declarations(file, &[at]));
            let mut found = found.into_iter();
            let at = match (found.next(), found.next()) {
                (Some(Outcome::Resolved(at)), None) => at,
                (Some(Outcome::External(external)), None) => Definition {
                    module: external.module,
                    name: external.name,
                },
                _ => return None,
            };
            Some(format!("{}:{}", at.module, at.name))
        };
        gate::gate(
            &seen,
            &gate::Known {
                unit: &self.unit.id,
                functions: &functions,
                facts,
                packages: &packages,
                slotted: &slotted,
                means: &means,
                binding: &binding,
                left_out,
            },
        )
    }
}

/// The file that names each definition the declarations name, so the
/// checker can be asked for it, with where it is asked for each. It is
/// under `.mental/`, which `mentalc` owns, so it stands for no file of the
/// repository, and is never written.
struct Symbols {
    text: String,
    asks: BTreeMap<Definition, TextSize>,
}

impl Symbols {
    const PATH: &'static str = ".mental/symbols.py";

    /// Each definition as `import <module> as _<i>` and `_<i>.<name>`,
    /// asked at the last segment of the name.
    fn new(declarations: &[Declaration]) -> Symbols {
        let named: BTreeSet<&Definition> = declarations
            .iter()
            .flat_map(|declaration| pack::named(declaration.declared).map(|(at, _)| at))
            .collect();
        let mut text = String::new();
        let mut asks = BTreeMap::new();
        for (index, at) in named.into_iter().enumerate() {
            writeln!(text, "import {} as _{index}", at.module).expect("a String takes any text");
            let line = format!("_{index}.{}", at.name);
            let last = line
                .rfind('.')
                .expect("an alias and a name have a dot between")
                + 1;
            asks.insert(at.clone(), text.text_len() + line[..last].text_len());
            text.push_str(&line);
            text.push('\n');
        }
        Symbols { text, asks }
    }

    fn file(&self) -> PythonFile<'_> {
        PythonFile {
            path: Symbols::PATH,
            text: &self.text,
        }
    }
}

/// A scope as its words: its module, then its dotted name within it.
fn dotted(at: &Definition) -> String {
    if at.name.is_empty() {
        at.module.clone()
    } else {
        format!("{}.{}", at.module, at.name)
    }
}

/// The slugs of records listed in order, each of a group of two or more
/// with its order in the group appended, counted from 0.
pub(crate) fn counted<'s>(slugs: impl Iterator<Item = &'s Slug> + Clone) -> Vec<Slug> {
    let mut group_sizes: BTreeMap<String, usize> = BTreeMap::new();
    for slug in slugs.clone() {
        *group_sizes.entry(group(slug.as_str())).or_default() += 1;
    }
    let mut next_in_group: BTreeMap<String, usize> = BTreeMap::new();
    slugs
        .map(|slug| {
            let key = group(slug.as_str());
            if group_sizes[&key] == 1 {
                return slug.clone();
            }
            let next = next_in_group.entry(key).or_default();
            let order = *next;
            *next += 1;
            slugify(&format!("{}-{order}", slug.as_str()))
                .expect("a slug with a counter appended is a slug")
        })
        .collect()
}

/// The group a slug counts in: the slug without its trailing segments made
/// only of digits, so `s.commit()` and `s.commit_0()` share one and a
/// counter never repeats a name.
fn group(slug: &str) -> String {
    let mut segments: Vec<&str> = slug.split('-').collect();
    while segments
        .last()
        .is_some_and(|segment| segment.bytes().all(|byte| byte.is_ascii_digit()))
    {
        segments.pop();
    }
    segments.join("-")
}

/// The module a file is, as [`module_of`] gives it, or for a file that is
/// no module its path under the root (specification 6.2).
fn module_name(path: &str, roots: &BTreeSet<String>) -> String {
    module_of(path, roots).unwrap_or_else(str::to_owned)
}

/// The module a file is: its path under the deepest root that holds it,
/// without `.py` or a final `__init__`, with `.` between folders. A file
/// whose folders or stem are not all identifiers, by ty's rule, is no
/// module: the error is its path under the root.
fn module_of<'p>(path: &'p str, roots: &BTreeSet<String>) -> Result<String, &'p str> {
    let under_root = roots
        .iter()
        .filter_map(|root| {
            if root == "." {
                Some(path)
            } else {
                path.strip_prefix(root.as_str())?.strip_prefix('/')
            }
        })
        .min_by_key(|relative| relative.len())
        .expect("mentalc passes only files under one of the unit's roots");
    let stem = under_root
        .strip_suffix(".py")
        .expect("mentalc passes only `.py` files");
    let package = match stem.strip_suffix("__init__") {
        Some(package) if package.is_empty() || package.ends_with('/') => {
            package.trim_end_matches('/')
        }
        Some(_) | None => stem,
    };
    let is_module = package.is_empty()
        || package
            .split('/')
            .all(|part| !part.contains('.') && ModuleName::new(part).is_some());
    if is_module {
        Ok(package.replace('/', "."))
    } else {
        Err(under_root)
    }
}

#[cfg(test)]
mod tests;
