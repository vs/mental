//! Tracked fields: each stored field that code tests, in a condition or a
//! query filter, and that changes after its row is created, by a pending
//! write or by the library on every update. A field only tested is a key,
//! and one only written is output (decision D8). What a test compares a
//! stored field with is a comparison.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Comparison, Definition, Effect, EffectKind, Field, Filter, Id, Kind, Operator, Selector,
    Source, StoredField, Touched, Written, slugify,
};
use ruff_python_ast::{CmpOp, Expr, ExprCall, UnaryOp};
use ruff_text_size::{Ranged, TextRange};

use super::effects::values;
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

/// A test's text: as written, with each run of whitespace one space.
pub(super) fn spaced(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The stored field `expr` names: an attribute of an instance of a stored
/// class, or of the class itself.
fn stored_field(context: &Context, lookup: &Lookup, expr: &Expr) -> Option<StoredField> {
    let attribute = expr.as_attribute_expr()?;
    let class = lookup.store_of(context, &attribute.value)?;
    field_of(lookup, class, attribute.attr.as_str())
}

/// The stored field `name` of `class`, when it is one.
fn field_of(lookup: &Lookup, class: Definition, name: &str) -> Option<StoredField> {
    let field = (class, name.to_owned());
    lookup.fields.contains_key(&field).then_some(StoredField {
        class: field.0,
        field: field.1,
    })
}

/// What the test `expr` compares, when it compares a stored field: by an
/// operator, by a call of a member of the field (`Order.created.between(…)`),
/// or the negation of such a test.
pub(super) fn comparison(context: &Context, lookup: &Lookup, expr: &Expr) -> Option<Comparison> {
    if let Expr::UnaryOp(negation) = expr
        && negation.op == UnaryOp::Not
    {
        let compared = comparison(context, lookup, &negation.operand)?;
        return Some(Comparison {
            op: compared.op.map(Operator::negated),
            ..compared
        });
    }
    if let Expr::Call(call) = expr {
        return Some(Comparison {
            store: stored_field(context, lookup, &call.func.as_attribute_expr()?.value)?,
            op: None,
            values: BTreeSet::new(),
        });
    }
    let compare = expr.as_compare_expr()?;
    let ([op], [left, right]) = (&*compare.ops, &*compare.operands) else {
        return None;
    };
    let op = operator(*op);
    let (store, op, other) = match stored_field(context, lookup, left) {
        Some(store) => (store, op, right),
        None => (stored_field(context, lookup, right)?, mirrored(op)?, left),
    };
    Some(Comparison {
        store,
        op: Some(op),
        values: compared(context, lookup, op, other),
    })
}

fn operator(op: CmpOp) -> Operator {
    match op {
        CmpOp::Eq | CmpOp::Is => Operator::Eq,
        CmpOp::NotEq | CmpOp::IsNot => Operator::Ne,
        CmpOp::Lt => Operator::Lt,
        CmpOp::LtE => Operator::Le,
        CmpOp::Gt => Operator::Gt,
        CmpOp::GtE => Operator::Ge,
        CmpOp::In => Operator::In,
        CmpOp::NotIn => Operator::NotIn,
    }
}

/// The operator that compares the field when it stands on the right of
/// `op`; a field on the right of `in` holds the value, which no operator
/// says.
fn mirrored(op: Operator) -> Option<Operator> {
    match op {
        Operator::Eq | Operator::Ne => Some(op),
        Operator::Lt => Some(Operator::Gt),
        Operator::Le => Some(Operator::Ge),
        Operator::Gt => Some(Operator::Lt),
        Operator::Ge => Some(Operator::Le),
        Operator::In | Operator::NotIn => None,
    }
}

/// The values a test by `op` compares with `other`, when each is a member or
/// a literal: for `in`, each item of a tuple, list or set written out.
fn compared(context: &Context, lookup: &Lookup, op: Operator, other: &Expr) -> BTreeSet<Written> {
    let written_out = other
        .as_tuple_expr()
        .map(|tuple| &tuple.elts)
        .or_else(|| other.as_list_expr().map(|list| &list.elts))
        .or_else(|| other.as_set_expr().map(|set| &set.elts))
        .filter(|_| matches!(op, Operator::In | Operator::NotIn));
    let Some(items) = written_out else {
        return values(context, lookup, other).unwrap_or_default();
    };
    let each: Option<Vec<BTreeSet<Written>>> = items
        .iter()
        .map(|item| values(context, lookup, item))
        .collect();
    each.unwrap_or_default().into_iter().flatten().collect()
}

/// The tests of the query `call` makes: each argument of each call of a
/// member that `selectors` chain along the chain of calls of its receiver,
/// and each keyword of one, which tests that field of `class`, the stored
/// class the query reads, for equality.
pub(super) fn filters(
    context: &Context,
    lookup: &Lookup,
    call: &ExprCall,
    selectors: &BTreeSet<Selector>,
    class: Option<&Definition>,
) -> BTreeSet<Filter> {
    let mut found = BTreeSet::new();
    for (member, call) in chain(call) {
        let chained = |selector: &Selector| matches!(selector, Selector::Chain(m) if m == member);
        if selectors.iter().any(chained) {
            for argument in &call.arguments.args {
                found.insert(Filter {
                    text: spaced(&context.text[argument.range()]),
                    compares: comparison(context, lookup, argument),
                });
            }
            for keyword in &call.arguments.keywords {
                let field = keyword
                    .arg
                    .as_ref()
                    .zip(class)
                    .and_then(|(name, class)| field_of(lookup, class.clone(), name.as_str()));
                found.insert(Filter {
                    text: spaced(&context.text[keyword.range()]),
                    compares: field.map(|store| Comparison {
                        store,
                        op: Some(Operator::Eq),
                        values: values(context, lookup, &keyword.value).unwrap_or_default(),
                    }),
                });
            }
        }
    }
    found
}

/// The calls of the chain of `call`'s receiver, each with the member it
/// calls, from the call's receiver back to the chain's first call.
pub(super) fn chain(call: &ExprCall) -> impl Iterator<Item = (&str, &ExprCall)> {
    fn receiver(call: &ExprCall) -> Option<&ExprCall> {
        call.func
            .as_attribute_expr()
            .and_then(|attribute| attribute.value.as_call_expr())
    }
    std::iter::successors(receiver(call), |call| receiver(call)).filter_map(|call| {
        let member = call.func.as_attribute_expr()?.attr.as_str();
        Some((member, call))
    })
}

/// The field a mapping of one item from a stored field to a value sets, and
/// what it writes there.
pub(super) fn set(
    context: &Context,
    lookup: &Lookup,
    mapping: &Expr,
) -> Option<(StoredField, BTreeSet<Written>)> {
    let [item] = &*mapping.as_dict_expr()?.items else {
        return None;
    };
    let store = stored_field(context, lookup, item.key.as_ref()?)?;
    Some((
        store,
        values(context, lookup, &item.value).unwrap_or_default(),
    ))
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
