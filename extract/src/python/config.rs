//! Configuration reads: each read of the environment a config rule names,
//! as a call (`os.environ.get("X")`) or a subscript (`os.environ["X"]`),
//! whose name the code writes as a literal. A subscript is no site; the
//! one step of the pack lookup finds what it reads.

use mental_model::{
    Access, Code, Config, Diagnostic, Id, Kind, Rule, RuleKind, SiteKind, Source, slugify,
};
use ruff_text_size::{Ranged, TextRange};

use super::entries::source;
use super::facts::{Context, Place, Syntax, keep, select};
use super::{Facts, PythonFile};

/// One read, before the reads of one name are one record.
pub(super) struct Read {
    pub(super) name: String,
    pub(super) required: bool,
    /// The read's site; a subscript has none.
    pub(super) site: Option<Id>,
    pub(super) source: Source,
    pub(super) range: TextRange,
}

/// The configuration reads of one file, in the order they are written.
pub(super) fn reads(context: &Context, syntax: &Syntax) -> Vec<Read> {
    let mut found = Vec::new();
    for (call, _) in &syntax.calls {
        let Some((site, rules)) = context.rules_at(call.range(), SiteKind::Callee) else {
            continue;
        };
        for (rule, used) in rules {
            if let Some((name, required)) =
                named(rule, Access::Call, &Place::Call(call), context.text)
            {
                found.push(Read {
                    name,
                    required,
                    site: Some(site.clone()),
                    source: source(used.record),
                    range: call.range(),
                });
            }
        }
    }
    for subscript in &syntax.reads {
        for (rule, used) in context.rules_of(&subscript.value) {
            let place = Place::Subscript(subscript);
            if let Some((name, required)) = named(rule, Access::Subscript, &place, context.text) {
                found.push(Read {
                    name,
                    required,
                    site: None,
                    source: source(used.record),
                    range: subscript.range(),
                });
            }
        }
    }
    found.sort_by_key(|read| read.range.start());
    found
}

/// The name `rule` reads at `place` and whether it is required, when it
/// is a config rule read by `access` and the code writes the name as a
/// literal.
fn named(rule: &Rule, access: Access, place: &Place, text: &str) -> Option<(String, bool)> {
    if let RuleKind::Config {
        access: read,
        name,
        required,
    } = &rule.kind
        && *read == access
    {
        Some((select(name, place, text)?.string()?, *required))
    } else {
        None
    }
}

/// The reads of each name as one record, added to `found`, anchored at the
/// first read: required when any read is, with the sites of every read. A
/// record no read of which is required gives a `config-optional`.
pub(super) fn records(
    reads: Vec<(&PythonFile, Read)>,
    unit: &Id,
    found: &mut Facts,
) -> Vec<Diagnostic> {
    for (file, read) in reads {
        let Some(slug) = slugify(&read.name) else {
            continue;
        };
        let id = unit.child(Kind::Config, &slug);
        if let Some(config) = found.configs.iter_mut().find(|config| config.id == id) {
            config.required |= read.required;
            config.sites.extend(read.site);
            continue;
        }
        let config = Config {
            id,
            name: read.name,
            required: read.required,
            sites: read.site.into_iter().collect(),
            source: read.source,
        };
        keep(
            &mut found.configs,
            &mut found.anchors,
            config,
            |config| &config.id,
            file,
            read.range,
        );
    }
    found
        .configs
        .iter()
        .filter(|config| !config.required)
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
        .collect()
}

#[cfg(test)]
mod tests;
