//! Tracked fields: each stored field that code tests, in a condition or a
//! query filter, and that changes after its row is created, by a pending
//! write or by the library on every update. A field only tested is a key,
//! and one only written is output (decision D8).

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{Definition, Effect, EffectKind, Field, Id, Kind, Source, Touched, slugify};
use ruff_python_ast::ExprCall;
use ruff_text_size::{Ranged, TextRange};

use super::facts::{Context, Syntax};
use super::lookup::Lookup;

/// A stored field, by its class and name.
pub(super) type FieldOf = (Definition, String);

/// The stored fields the code at `range` reads: an attribute of an instance
/// of a stored class, or of the class itself, that names a stored field.
pub(super) fn read_in(
    context: &Context,
    lookup: &Lookup,
    syntax: &Syntax,
    range: TextRange,
) -> Vec<FieldOf> {
    syntax
        .attributes
        .iter()
        .filter(|attribute| range.contains_range(attribute.range()))
        .filter_map(|attribute| {
            let class = lookup.store_of(context, &attribute.value)?;
            let field = (class, attribute.attr.to_string());
            lookup.fields.contains_key(&field).then_some(field)
        })
        .collect()
}

/// The stored fields of `class` a query filters on, along the chain of
/// calls that ends at `call`: the fields its arguments read, and those its
/// keywords name.
pub(super) fn filtered(
    context: &Context,
    lookup: &Lookup,
    syntax: &Syntax,
    call: &ExprCall,
    class: &Definition,
) -> Vec<FieldOf> {
    let mut found = Vec::new();
    let mut link = Some(call);
    while let Some(call) = link {
        for argument in &call.arguments.args {
            found.extend(read_in(context, lookup, syntax, argument.range()));
        }
        for keyword in &call.arguments.keywords {
            found.extend(read_in(context, lookup, syntax, keyword.value.range()));
            let named = keyword
                .arg
                .as_ref()
                .map(|name| (class.clone(), name.to_string()));
            found.extend(named.filter(|field| lookup.fields.contains_key(field)));
        }
        link = call
            .func
            .as_attribute_expr()
            .and_then(|attribute| attribute.value.as_call_expr());
    }
    found
}

/// The tracked fields among the stored fields of `lookup`, from what
/// `tests` says tests each and the pending writes among `effects`, each
/// with the file and range of the statement that defines it.
pub(super) fn tracked(
    unit: &Id,
    lookup: &Lookup,
    effects: &[Effect],
    tests: &[(FieldOf, Id)],
) -> Vec<(Field, usize, TextRange)> {
    let mut writes: BTreeMap<FieldOf, BTreeSet<Id>> = BTreeMap::new();
    for effect in effects {
        if let (
            EffectKind::Write,
            Some(Touched::Store {
                class,
                field: Some(field),
            }),
        ) = (effect.kind, &effect.on)
        {
            writes
                .entry((class.clone(), field.clone()))
                .or_default()
                .insert(effect.id.clone());
        }
    }
    let mut tested: BTreeMap<&FieldOf, BTreeSet<Id>> = BTreeMap::new();
    for (field, by) in tests {
        tested.entry(field).or_default().insert(by.clone());
    }
    let mut found = Vec::new();
    for (field, stored) in &lookup.fields {
        let Some(tests) = tested.remove(field) else {
            continue;
        };
        let writes = writes.remove(field).unwrap_or_default();
        if writes.is_empty() && stored.implicit.is_none() {
            continue;
        }
        let (owner, name) = field;
        let words = format!("{}.{} {name}", owner.module, owner.name);
        let slug = slugify(&words).expect("a field's words hold its name");
        let record = Field {
            id: unit.child(Kind::Field, &slug),
            owner: owner.clone(),
            name: name.clone(),
            tests,
            writes,
            implicit: stored.implicit.cloned(),
            source: Source::Pack {
                id: stored.pack.record.clone(),
                unchecked: false,
            },
        };
        found.push((record, stored.file, stored.range));
    }
    found
}

#[cfg(test)]
mod tests;
