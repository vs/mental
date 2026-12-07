//! A declaration, with what the checker found for each definition it
//! names, to its pack: a symbol the installed version does not define where
//! the declaration says, or a version outside the declaration's range,
//! fails it.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Code, Definition, Diagnostic, External, Id, Outcome, Pack, PackClass, Package, Rule, RuleKind,
    Source, Symbol, slugify,
};

use super::Declared;

/// A pack, as generated from a declaration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Generated {
    pub pack: Pack,
    pub rules: Vec<Rule>,
}

/// The installed package a declaration is checked against.
#[derive(Clone, Copy, Debug)]
pub struct Installed<'a> {
    /// What the checker names the package as: its pin, or the standard library.
    pub package: &'a Package,
    pub version: &'a str,
    /// The record a diagnostic names: the pin, or for the standard library
    /// the build unit.
    pub record: &'a Id,
}

/// Each definition of `declared` the checker must find, with whether it is
/// a rule's own symbol and so must be in the declared package. A pack type
/// and the members of one are the pack's own, and nothing checks them.
pub(crate) fn named(declared: &Declared) -> impl Iterator<Item = (&Definition, bool)> {
    declared.rules.iter().flat_map(|rule| {
        let own = match &rule.symbol {
            Some(Symbol::Definition(at)) => Some((at, true)),
            Some(Symbol::PackType(_)) | None => None,
        };
        let others: Vec<&Definition> = match &rule.kind {
            RuleKind::Effect { raises, .. } => raises.iter().collect(),
            RuleKind::Store {
                field,
                unique_raises,
                version_raises,
                ..
            } => [Some(field), unique_raises.as_ref(), version_raises.as_ref()]
                .into_iter()
                .flatten()
                .collect(),
            RuleKind::Setting { raises, .. } => raises.iter().collect(),
            RuleKind::Type {
                gives: Symbol::Definition(at),
                ..
            } => vec![at],
            RuleKind::Type {
                gives: Symbol::PackType(_),
                ..
            }
            | RuleKind::Slot(_)
            | RuleKind::Config { .. } => Vec::new(),
        };
        own.into_iter()
            .chain(others.into_iter().map(|at| (at, false)))
    })
}

/// The pack of `declared`, when `installed` lies in its versions and the
/// checker found every definition it names where it says: `found` holds
/// the outcomes the checker gave each.
///
/// # Errors
///
/// A `declaration-version` when the version lies outside the declaration's
/// range, else a `declaration-symbol-missing` per definition not found.
///
/// # Panics
///
/// When `found` lacks a definition [`named`] gives: the caller asks the
/// checker for each; or when `declared` is a database's, which no unit
/// installs.
pub(crate) fn generate(
    declared: &Declared,
    installed: &Installed,
    generator: &str,
    found: &BTreeMap<&Definition, BTreeSet<Outcome>>,
) -> Result<Generated, Vec<Diagnostic>> {
    let file = format!("packs/python/{}.toml", declared.package);
    let versions = declared
        .versions
        .as_ref()
        .expect("only a package's declaration is checked against what a unit installs");
    if !versions.contains(installed.version) {
        return Err(vec![Diagnostic {
            id: Some(installed.record.clone()),
            code: Code::DeclarationVersion,
            at: None,
            message: format!(
                "{} {} lies outside the versions `{}` that the declaration `{file}` was \
                 written for; use a version in that range, or extend the declaration after \
                 checking it against {}",
                declared.package, installed.version, versions, installed.version
            ),
        }]);
    }
    let mut missing = Vec::new();
    for (at, own) in named(declared) {
        let outcomes = found
            .get(at)
            .expect("the checker was asked for every definition a declaration names");
        let defined = |outcome: &Outcome| match outcome {
            Outcome::External(External {
                package,
                module,
                name,
            }) => {
                *module == at.module && *name == at.name && (!own || package == installed.package)
            }
            Outcome::Resolved(_) | Outcome::Unresolved { .. } => false,
        };
        if !outcomes.is_empty() && outcomes.iter().all(defined) {
            continue;
        }
        let instead = if outcomes.is_empty() {
            "the type checker finds nothing by that name".to_owned()
        } else {
            let places: Vec<String> = outcomes
                .iter()
                .filter(|outcome| !defined(outcome))
                .map(|outcome| place(outcome, at))
                .collect();
            format!("the type checker finds {}", places.join(" and "))
        };
        missing.push(Diagnostic {
            id: Some(installed.record.clone()),
            code: Code::DeclarationSymbolMissing,
            at: None,
            message: format!(
                "the declaration `{file}` names `{}:{}`, which {} {} does not define there: \
                 {instead}; correct the declaration for this version",
                at.module, at.name, declared.package, installed.version
            ),
        });
    }
    if !missing.is_empty() {
        return Err(missing);
    }
    Ok(pack(declared, Some(installed.version), generator))
}

/// The pack of a database's declaration, which names no symbol to check
/// and no version.
#[must_use]
pub fn generate_database(declared: &Declared, generator: &str) -> Generated {
    pack(declared, None, generator)
}

fn pack(declared: &Declared, version: Option<&str>, generator: &str) -> Generated {
    Generated {
        pack: Pack {
            id: Id::root(
                &slugify(&declared.package)
                    .expect("a declared package is a normalized name, so a slug"),
            ),
            ecosystem: "python".to_owned(),
            package: declared.package.clone(),
            version: version.map(str::to_owned),
            generator: generator.to_owned(),
            class: if declared.inert {
                PackClass::Inert
            } else {
                PackClass::Modelled
            },
            closed: declared.closed,
            source: Source::Extractor,
        },
        rules: declared.rules.clone(),
    }
}

/// Where the checker found a name that is not `at` of the declared
/// package, as a declaration would write it.
fn place(outcome: &Outcome, at: &Definition) -> String {
    match outcome {
        Outcome::External(External { module, name, .. }) => {
            if *module == at.module && *name == at.name {
                "it in another package".to_owned()
            } else {
                format!("`{module}:{name}`")
            }
        }
        Outcome::Resolved(Definition { module, name }) => {
            format!("`{module}:{name}` in the project")
        }
        Outcome::Unresolved { .. } => "it in a file no pinned package installed".to_owned(),
    }
}

#[cfg(test)]
mod tests;
