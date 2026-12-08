//! Effects: each call an effect rule is about, found by the call's site or,
//! where ty has no type for the receiver, by the type a pack rule gives
//! it; and each write to a stored field, which is a pending write until a
//! flush. An effect touches what its rule's `on` names: the task entry a
//! send starts, a stored class, the configuration read a name holds, or a
//! literal.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Definition, Effect, EffectKind, Entry, EntryKind, External, Id, Kind, Outcome, RuleKind,
    Selector, SiteKind, Source, Symbol, Touched, Written, slugify,
};
use ruff_python_ast::{Expr, ExprCall};
use ruff_text_size::{Ranged, TextRange, TextSize};

use super::facts::{Context, Place, Syntax, Value, select};
use super::lookup::Lookup;
use super::{fields, inserts};

/// The configuration read at each place, by the file's index among the
/// unit's files and the read's range.
pub(super) type ConfigsAt = BTreeMap<(usize, TextSize, TextSize), Id>;

/// What an effect's `on` and `values` are found among, beyond one file.
pub(super) struct Known<'a> {
    pub(super) lookup: &'a Lookup<'a>,
    /// Each of the unit's files, by its index.
    pub(super) contexts: &'a [Context<'a>],
    pub(super) entries: &'a [Entry],
    pub(super) configs: &'a ConfigsAt,
    /// Each exception a rule names, as the checker found it.
    pub(super) raised: &'a BTreeMap<Definition, External>,
}

/// The effects of one file, each with the range of its site and, for a
/// call, the call.
pub(super) fn effects<'s>(
    context: &Context,
    syntax: &Syntax<'s>,
    known: &Known,
) -> Vec<(Effect, TextRange, Option<&'s ExprCall>)> {
    let mut found = calls(context, syntax, known);
    found.extend(
        writes(context, syntax, known)
            .into_iter()
            .map(|(effect, range)| (effect, range, None)),
    );
    found
}

/// The effects of the calls of one file that an effect rule is about.
fn calls<'s>(
    context: &Context,
    syntax: &Syntax<'s>,
    known: &Known,
) -> Vec<(Effect, TextRange, Option<&'s ExprCall>)> {
    let mut found = Vec::new();
    for (call, within) in &syntax.calls {
        let Some((site, outcome)) = context.site(call.range(), SiteKind::Callee) else {
            continue;
        };
        let (rules, unchecked) = match outcome {
            Outcome::External(_) => {
                let own = context.rules.of(outcome).iter();
                let own = own.filter(|(rule, _)| rule.member.is_none());
                (own.copied().collect(), false)
            }
            Outcome::Resolved(_) => continue,
            Outcome::Unresolved { .. } => {
                let Some(attribute) = call.func.as_attribute_expr() else {
                    continue;
                };
                let Some(given) = known.lookup.type_of(context, &attribute.value, within) else {
                    continue;
                };
                let members = context.rules.members(given, attribute.attr.as_str());
                (members, matches!(given, Symbol::PackType(_)))
            }
        };
        for (rule, used) in rules {
            if let RuleKind::Effect {
                effect,
                pending,
                on,
                raises,
                timeout,
                inserts,
                filters,
                rows,
                lock,
                sets,
            } = &rule.kind
            {
                let place = Place::Call(call);
                let on = on
                    .as_ref()
                    .and_then(|on| touched(context, on, call, within, known));
                let class = match &on {
                    Some(Touched::Store { class, .. }) => Some(class),
                    Some(Touched::Config(_) | Touched::Entry(_) | Touched::Named(_)) | None => None,
                };
                let filters = fields::filters(context, known.lookup, call, filters, class);

                let set = sets.as_ref().and_then(|selector| {
                    let Some(Value::Expr(mapping)) = select(selector, &place, context.text) else {
                        return None;
                    };
                    fields::set(context, known.lookup, mapping)
                });
                let (on, values) = match set {
                    Some((store, values)) => (
                        Some(Touched::Store {
                            class: store.class,
                            field: Some(store.field),
                        }),
                        values,
                    ),
                    None => (on, BTreeSet::new()),
                };
                let effect = Effect {
                    id: effect_id(context.unit, site),
                    site: site.clone(),
                    within: within.clone(),
                    kind: *effect,
                    pending: *pending,
                    on,
                    values,
                    through: None,
                    raises: raises
                        .iter()
                        .filter_map(|at| known.raised.get(at).cloned())
                        .collect(),
                    timeout: timeout.as_ref().and_then(|measure| {
                        select(&measure.from, &place, context.text)?
                            .millis(measure.unit, context.text)
                    }),
                    insert: inserts
                        .as_ref()
                        .and_then(|selector| inserts::insert(context, selector, call, known)),
                    filters,
                    rows: *rows,
                    lock: lock
                        .as_ref()
                        .is_some_and(|selector| locks(selector, call, context.text)),
                    source: Source::Pack {
                        id: used.record.clone(),
                        unchecked,
                    },
                };
                found.push((effect, call.range(), Some(*call)));
            }
        }
    }
    found
}

/// The pending writes of one file: each write to a stored field of an
/// instance, but in its own class's constructor.
fn writes(context: &Context, syntax: &Syntax, known: &Known) -> Vec<(Effect, TextRange)> {
    let mut found = Vec::new();
    for (target, assigned, within) in &syntax.writes {
        let (site, outcome) = context
            .site(target.range(), SiteKind::WriteReceiver)
            .expect("every attribute assigned to is a site");
        let Outcome::Resolved(class) = outcome else {
            continue;
        };
        let field = (class.clone(), target.attr.to_string());
        let Some(stored) = known.lookup.fields.get(&field) else {
            continue;
        };
        let constructor = within.name.rsplit('.').next() == Some("__init__");
        if constructor && known.lookup.first_parameter(&target.value, within) {
            continue;
        }
        let effect = Effect {
            id: effect_id(context.unit, site),
            site: site.clone(),
            within: within.clone(),
            kind: EffectKind::Write,
            pending: true,
            on: Some(Touched::Store {
                class: class.clone(),
                field: Some(field.1),
            }),
            values: values(context, known.lookup, assigned).unwrap_or_default(),
            through: None,
            raises: BTreeSet::new(),
            timeout: None,
            insert: None,
            filters: BTreeSet::new(),
            rows: None,
            lock: false,
            source: Source::Pack {
                id: stored.pack.record.clone(),
                unchecked: false,
            },
        };
        found.push((effect, target.range()));
    }
    found
}

/// Whether the lock selector of `call`'s rule asks for a row lock: a
/// `chain:` selector when the chain calls its member, a `kw:` selector,
/// the other kind a pack reader lets through, when the call gives it a
/// value other than `False` or `None`.
fn locks(selector: &Selector, call: &ExprCall, text: &str) -> bool {
    if let Selector::Chain(wanted) = selector {
        return fields::chain(call).any(|(member, _)| member == wanted);
    }
    let Some(Value::Expr(expr)) = select(selector, &Place::Call(call), text) else {
        return false;
    };
    let off = matches!(expr, Expr::BooleanLiteral(literal) if !literal.value);
    !off && !expr.is_none_literal_expr()
}

/// What the effect of `on` at `call` in `within` touches.
fn touched(
    context: &Context,
    on: &Selector,
    call: &ExprCall,
    within: &Definition,
    known: &Known,
) -> Option<Touched> {
    let expr = if matches!(on, Selector::Receiver) {
        &*call.func.as_attribute_expr()?.value
    } else {
        let Some(super::facts::Value::Expr(expr)) = select(on, &Place::Call(call), context.text)
        else {
            return None;
        };
        expr
    };
    if let Some(text) = expr.as_string_literal_expr() {
        return Some(Touched::Named(text.value.to_str().to_owned()));
    }
    if let Some(handler) = known.lookup.function_of(context, expr, within) {
        let entry = known.entries.iter().find(|entry| {
            matches!(&entry.kind, EntryKind::Task { handler: task, .. } if *task == handler)
        })?;
        return Some(Touched::Entry(entry.id.clone()));
    }
    if let Some(class) = known.lookup.store_of(context, expr) {
        return Some(Touched::Store { class, field: None });
    }
    let (assigned_in, value) = known.lookup.value_of(context, expr)?;
    let key = (assigned_in, value.range().start(), value.range().end());
    known
        .configs
        .get(&key)
        .map(|id| Touched::Config(id.clone()))
}

/// Every value `expr` can write, when each is a member or a literal: both
/// branches of a conditional expression.
pub(super) fn values(context: &Context, lookup: &Lookup, expr: &Expr) -> Option<BTreeSet<Written>> {
    if let Some(choice) = expr.as_if_expr() {
        let mut both = values(context, lookup, &choice.body)?;
        both.extend(values(context, lookup, &choice.orelse)?);
        return Some(both);
    }
    if expr.is_literal_expr() {
        return Some(BTreeSet::from([Written::Literal(
            context.text[expr.range()].to_owned(),
        )]));
    }
    let member = lookup.member(context, expr)?;
    Some(BTreeSet::from([Written::Member(member)]))
}

/// The ID of the effect at `site`, which carries the site's slug.
fn effect_id(unit: &Id, site: &Id) -> Id {
    let (_, slug) = site
        .as_str()
        .rsplit_once("/site:")
        .expect("a site's ID ends in its slug");
    let slug = slugify(slug).expect("a site's slug is a slug");
    unit.child(Kind::Effect, &slug)
}

#[cfg(test)]
mod tests;
