//! Stored classes: one `stored` fact per class a store rule stores, with
//! the stored fields its rule's `unique_by` makes unique, the field its
//! `key_by` makes the whole primary key, and the field its `version_by`
//! names as its version column.

use std::collections::BTreeSet;

use mental_model::{Definition, Id, Kind, Source, Stored, VersionBy, slugify};
use ruff_python_ast::Expr;
use ruff_text_size::TextRange;

use super::lookup::Lookup;

/// The `stored` fact of each stored class of `lookup`, with the file that
/// defines the class, as its index among the unit's files, and the range
/// of its name.
pub(super) fn stored(unit: &Id, lookup: &Lookup) -> Vec<(Stored, usize, TextRange)> {
    lookup
        .stores
        .iter()
        .map(|(class, store)| {
            let (file, range) = lookup.stored_at[class];
            let own = || {
                lookup
                    .fields
                    .iter()
                    .filter(|((owner, _), _)| owner == class)
            };
            let key: Vec<&String> = own()
                .filter(|(_, field)| field.key)
                .map(|((_, name), _)| name)
                .collect();
            let mut unique: BTreeSet<String> = own()
                .filter(|(_, field)| field.unique)
                .map(|((_, name), _)| name.clone())
                .collect();
            if let [only] = key[..] {
                unique.insert(only.clone());
            }
            let slug = slugify(&format!("{}.{}", class.module, class.name))
                .expect("a class's name is an identifier, so it has a slug");
            let stored = Stored {
                id: unit.child(Kind::Stored, &slug),
                class: class.clone(),
                unique,
                version: store.version_by.and_then(|by| version(lookup, class, by)),
                rule: store.rule.id.clone(),
                source: Source::Pack {
                    id: store.pack.record.clone(),
                    unchecked: false,
                },
            };
            (stored, file, range)
        })
        .collect()
}

/// The stored field of `class` that `by` names as its version column: the
/// class attribute `by.attribute`, assigned once a dictionary whose item
/// `by.key` names the field.
fn version(lookup: &Lookup, class: &Definition, by: &VersionBy) -> Option<String> {
    let attribute = Definition {
        module: class.module.clone(),
        name: format!("{}.{}", class.name, by.attribute),
    };
    let (_, Expr::Dict(table)) = lookup.value_at(&attribute)? else {
        return None;
    };
    let item = table.iter().find(|item| {
        item.key
            .as_ref()
            .and_then(Expr::as_string_literal_expr)
            .is_some_and(|key| key.value.to_str() == by.key)
    })?;
    let field = item.value.as_name_expr()?.id.to_string();
    lookup
        .fields
        .contains_key(&(class.clone(), field.clone()))
        .then_some(field)
}
