//! The call graph: each call whose site resolves to a function of the
//! repository, from the function, class or module that makes it. A call of
//! a class constructs an object and is no edge.

use std::collections::BTreeSet;

use mental_model::{Call, Definition, Id, Kind, Outcome, SiteKind, Source, slugify};
use ruff_text_size::{Ranged, TextRange};

use super::facts::{Context, Syntax, keep};
use super::{Facts, PythonFile};

/// One call of a repository function, before the calls of one pair are one
/// record.
pub(super) struct Made {
    pub(super) from: Definition,
    pub(super) to: Definition,
    pub(super) site: Id,
    pub(super) range: TextRange,
}

/// The calls of one file into `functions`, every function the unit defines.
pub(super) fn calls(
    context: &Context,
    syntax: &Syntax,
    functions: &BTreeSet<Definition>,
) -> Vec<Made> {
    syntax
        .calls
        .iter()
        .filter_map(|(call, from)| {
            let (site, outcome) = context.site(call.range(), SiteKind::Callee)?;
            let Outcome::Resolved(to) = outcome else {
                return None;
            };
            functions.contains(to).then(|| Made {
                from: from.clone(),
                to: to.clone(),
                site: site.clone(),
                range: call.range(),
            })
        })
        .collect()
}

/// The calls of each pair of functions as one record, added to `found`,
/// anchored at the first call.
pub(super) fn edges(made: Vec<(&PythonFile, Made)>, unit: &Id, found: &mut Facts) {
    let dotted = |at: &Definition| {
        if at.name.is_empty() {
            at.module.clone()
        } else {
            format!("{}.{}", at.module, at.name)
        }
    };
    for (file, call) in made {
        let words = format!("{} to {}", dotted(&call.from), dotted(&call.to));
        let slug = slugify(&words).expect("a call's words hold `to`");
        let id = unit.child(Kind::Call, &slug);
        if let Some(edge) = found.calls.iter_mut().find(|edge| edge.id == id) {
            edge.sites.insert(call.site);
            continue;
        }
        let edge = Call {
            id,
            from: call.from,
            to: call.to,
            sites: BTreeSet::from([call.site]),
            source: Source::Extractor,
        };
        keep(
            &mut found.calls,
            &mut found.anchors,
            edge,
            |edge| &edge.id,
            file,
            call.range,
        );
    }
}

#[cfg(test)]
mod tests;
