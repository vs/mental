//! Stage 2 for Python: parse each file, list its reference sites, resolve
//! each with the type checker, and give each its ID within the build unit;
//! check the declarations of the packages the sites reach with the same
//! checker, and generate their packs.

mod obligations;
mod parse;
mod resolve;
mod sites;

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

use mental_model::{
    Anchor, BuildUnit, Checker, Code, Definition, Diagnostic, Kind, Obligation, Outcome, Package,
    Pin, Reason, Site, SiteKind, Slug, Source, slugify,
};
use ruff_text_size::{TextLen, TextRange, TextSize};

use crate::pack::{self, Declared, Generated, Installed};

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

/// Lists every reference site of the unit's files and resolves it with ty.
/// A file that does not parse gives a `syntax-error` per error, and the
/// sites of the tree the parser recovered; an import of a module that is
/// nowhere gives a `module-missing`, or a `module-optional` when a handler
/// of a failed import guards it.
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
pub fn extract_sites(
    unit: &BuildUnit,
    pins: &[Pin],
    environment: &Environment,
    files: &[PythonFile],
) -> Result<(Sites, Vec<Diagnostic>), ResolveError> {
    let resolver = resolve::Resolver::new(unit, pins, environment, files)?;
    let mut diagnostics = Vec::new();
    let mut found = Vec::new();
    for file in files {
        let (module, problems) = parse::parse(file.path, file.text);
        diagnostics.extend(problems);
        let listed = sites::sites(&module_name(file.path, &unit.roots), &module.body);
        let checked = resolver.check(file, &listed);
        for (site, check) in listed.iter().zip(&checked) {
            if let Some(call) = site.call
                && !escapes(check, &checked[call])
            {
                continue;
            }
            let words = format!("{} {} {}", site.scope, site.kind.as_str(), site.name);
            found.push(Found {
                file,
                range: site.range,
                kind: site.kind,
                written: site.name.clone(),
                guarded: site.guarded,
                slug: slugify(&words).expect("a site's words hold its kind's name"),
                outcome: check.outcome.clone(),
            });
        }
    }
    found.sort_by(|a, b| a.position().cmp(&b.position()));
    let slugs = counted(found.iter().map(|site| &site.slug));
    let mut sites = Sites {
        sites: Vec::new(),
        anchors: Vec::new(),
    };
    for (site, slug) in found.into_iter().zip(slugs) {
        let id = unit.id.child(Kind::Site, &slug);
        if site.outcome
            == (Outcome::Unresolved {
                reason: Reason::MissingModule,
            })
        {
            let (code, fix) = if site.guarded {
                (
                    Code::ModuleOptional,
                    "the handler that guards it runs instead; add the package with `uv add` if the code needs it",
                )
            } else {
                (
                    Code::ModuleMissing,
                    "run `uv sync`, or add the package that provides it with `uv add`",
                )
            };
            diagnostics.push(Diagnostic {
                id: Some(id.clone()),
                code,
                at: None,
                message: format!(
                    "the import `{}` names a module that is neither under a root nor in the \
                     environment; {fix}",
                    site.written
                ),
            });
        }
        let (path, text) = (site.file.path, site.file.text);
        sites.anchors.push(crate::anchor::anchor(
            id.clone(),
            path,
            text,
            site.range.into(),
        ));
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
    Ok((sites, diagnostics))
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

/// The file that names each definition the declarations name, so the
/// checker can be asked for it; under `.mental/`, which `mentalc` owns, so
/// it stands for no file of the repository.
const SYMBOLS: &str = ".mental/symbols.py";

/// A package the unit's sites reach that has a declaration, at the version
/// installed: what its pack is found in a store by, or generated for.
#[derive(Clone, Copy, Debug)]
pub struct Reached<'a> {
    pub declaration: &'a Declaration<'a>,
    pub installed: Installed<'a>,
}

/// Each package the unit's sites reach that has a declaration, in the order
/// of their packages: the version installed is the pin's, or for the
/// standard library the unit's Python version.
///
/// # Errors
///
/// When the unit has no Python version, as [`extract_sites`].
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
        if let Some(declaration) = declarations
            .iter()
            .find(|declaration| declaration.declared.package == name)
        {
            reached.push(Reached {
                declaration,
                installed,
            });
        }
    }
    Ok(reached)
}

/// Generates the pack of each of `reached`, in its order: it checks that
/// the installed version lies in the declaration's versions, and asks ty
/// for every definition the declaration names. A version outside the range
/// gives a `declaration-version`, and a definition ty does not find where
/// the declaration says, or a rule's symbol it finds in another package, a
/// `declaration-symbol-missing`, in place of the pack.
///
/// # Errors
///
/// As [`extract_sites`].
///
/// # Panics
///
/// Never on its input: it asks the checker only about the file of names it
/// writes itself, and only at a name.
pub fn generate_packs(
    unit: &BuildUnit,
    pins: &[Pin],
    environment: &Environment,
    reached: &[Reached],
) -> Result<Vec<Result<Generated, Vec<Diagnostic>>>, ResolveError> {
    let asked: BTreeSet<&Definition> = reached
        .iter()
        .flat_map(|reached| pack::named(reached.declaration.declared).map(|(at, _)| at))
        .collect();
    let mut text = String::new();
    let mut asks = Vec::new();
    for (index, at) in asked.iter().enumerate() {
        writeln!(text, "import {} as _{index}", at.module).expect("a String takes any text");
        let line = format!("_{index}.{}", at.name);
        let last = line
            .rfind('.')
            .expect("an alias and a name have a dot between")
            + 1;
        asks.push(text.text_len() + line[..last].text_len());
        text.push_str(&line);
        text.push('\n');
    }
    let file = PythonFile {
        path: SYMBOLS,
        text: &text,
    };
    let resolver = resolve::Resolver::new(unit, pins, environment, &[file])?;
    let found: BTreeMap<&Definition, BTreeSet<Outcome>> = asked
        .into_iter()
        .zip(resolver.declarations(&file, &asks))
        .collect();
    Ok(reached
        .iter()
        .map(|reached| {
            pack::generate(
                reached.declaration.declared,
                &reached.installed,
                reached.declaration.generator,
                &found,
            )
        })
        .collect())
}

/// The obligations of a build unit, with the anchor of each.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Obligations {
    pub obligations: Vec<Obligation>,
    pub anchors: Vec<Anchor>,
}

/// Lists what a summary of each function of the unit's files must mention:
/// each operand of a condition, each loop, each `except` clause and each
/// exit. It reads the syntax tree alone; a file that does not parse gives
/// the obligations of the tree the parser recovered, and its errors are
/// reported by [`extract_sites`].
///
/// # Panics
///
/// When a file is not a `.py` file under one of the unit's roots: `mentalc`
/// passes only those.
#[must_use]
pub fn extract_obligations(unit: &BuildUnit, files: &[PythonFile]) -> Obligations {
    let mut found = Vec::new();
    for file in files {
        let (module, _) = parse::parse(file.path, file.text);
        let module_name = module_name(file.path, &unit.roots);
        for listed in obligations::obligations(&module_name, file.text, &module.body) {
            let scope = match listed.within.name.as_str() {
                "" => listed.within.module.clone(),
                name => format!("{}.{name}", listed.within.module),
            };
            let words = format!("{scope} {} {}", listed.kind.as_str(), listed.words);
            let slug = slugify(&words).expect("an obligation's words hold its kind's name");
            found.push((file, listed, slug));
        }
    }
    found.sort_by_key(|(file, listed, _)| (file.path, listed.range.start(), listed.range.end()));
    let slugs = counted(found.iter().map(|(_, _, slug)| slug));
    let mut obligations = Obligations {
        obligations: Vec::new(),
        anchors: Vec::new(),
    };
    for ((file, listed, _), slug) in found.into_iter().zip(slugs) {
        let id = unit.id.child(Kind::Obligation, &slug);
        obligations.anchors.push(crate::anchor::anchor(
            id.clone(),
            file.path,
            file.text,
            listed.range.into(),
        ));
        obligations.obligations.push(Obligation {
            id,
            within: listed.within,
            kind: listed.kind,
            source: Source::Extractor,
        });
    }
    obligations.obligations.sort();
    obligations.anchors.sort();
    obligations
}

/// The slugs of records listed in order, each of a group of two or more
/// with its order in the group appended, counted from 0.
fn counted<'s>(slugs: impl Iterator<Item = &'s Slug> + Clone) -> Vec<Slug> {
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

/// The module a file is: its path under the deepest root that holds it,
/// without `.py` or a final `__init__`, with `.` between folders.
fn module_name(path: &str, roots: &BTreeSet<String>) -> String {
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
    package.replace('/', ".")
}

#[cfg(test)]
mod tests;
