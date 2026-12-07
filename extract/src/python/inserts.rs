//! Inserts: an effect whose rule's `inserts` finds a call of a stored
//! class, in the argument or in a name bound once to one, adds a row, and
//! the values the row starts with are what the call gives each stored
//! field (specification 6.5): by keyword; by position, through the
//! parameter-to-field map of a constructor of the repository's own; or, for
//! a field the call leaves out, by the column default the library gives it.
//! A class that inherits a constructor of the repository's own gives none.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{Definition, Given, Insert, Outcome, Selector, SiteKind, Written};
use ruff_python_ast::visitor::{self, Visitor};
use ruff_python_ast::{Expr, ExprCall, Stmt, StmtFunctionDef};
use ruff_text_size::Ranged;

use super::effects::{Known, values};
use super::facts::{Context, Place, Value, select};
use super::lookup::Lookup;

/// The insert of the effect `selector` makes at `call`, when the argument
/// it selects is a call of a stored class, or a name bound once to one.
pub(super) fn insert(
    context: &Context,
    selector: &Selector,
    call: &ExprCall,
    known: &Known,
) -> Option<Insert> {
    let Some(Value::Expr(argument)) = select(selector, &Place::Call(call), context.text) else {
        return None;
    };
    let (context, built) = if let Expr::Call(built) = argument {
        (context, built)
    } else {
        let (file, value) = known.lookup.value_of(context, argument)?;
        (&known.contexts[file], value.as_call_expr()?)
    };
    let (site, Outcome::Resolved(class)) = context
        .site(built.range(), SiteKind::Callee)
        .expect("every call outside a decorator is a site")
    else {
        return None;
    };
    known.lookup.stores.get(class)?;
    let constructor = Definition {
        module: class.module.clone(),
        name: format!("{}.__init__", class.name),
    };
    let values = if known.lookup.inherits_constructor.contains(class) {
        BTreeSet::new()
    } else if let Some(init) = known.lookup.function(&constructor) {
        mapped(context, known.lookup, class, init, built)
    } else {
        keywords(context, known, class, built)
    };
    Some(Insert {
        site: site.clone(),
        values,
    })
}

/// What a call of the library's constructor gives: each keyword that names
/// a stored field, and, when the call passes nothing by position or `**`,
/// each column default of a field it leaves out.
fn keywords(
    context: &Context,
    known: &Known,
    class: &Definition,
    built: &ExprCall,
) -> BTreeSet<Given> {
    let lookup = known.lookup;
    let mut given = BTreeSet::new();
    for keyword in &built.arguments.keywords {
        let Some(field) = &keyword.arg else {
            continue;
        };
        if lookup
            .fields
            .contains_key(&(class.clone(), field.to_string()))
        {
            given.extend(written(context, lookup, &keyword.value).map(|value| Given {
                field: field.to_string(),
                value,
                default: false,
            }));
        }
    }
    let spread = !built.arguments.args.is_empty()
        || built
            .arguments
            .keywords
            .iter()
            .any(|keyword| keyword.arg.is_none());
    if spread {
        return given;
    }
    for ((owner, field), stored) in &lookup.fields {
        if owner != class || built.arguments.find_keyword(field).is_some() {
            continue;
        }
        let Some(default) = stored.default else {
            continue;
        };
        given.extend(
            written(&known.contexts[stored.file], lookup, default).map(|value| Given {
                field: field.clone(),
                value,
                default: true,
            }),
        );
    }
    given
}

/// What a call of the class's own constructor `init` gives: each argument,
/// by position or keyword, whose parameter the constructor assigns to a
/// stored field at its top level, and to that field nowhere else.
fn mapped(
    context: &Context,
    lookup: &Lookup,
    class: &Definition,
    init: &StmtFunctionDef,
    built: &ExprCall,
) -> BTreeSet<Given> {
    let parameters = &init.parameters;
    let positional: Vec<&str> = parameters
        .posonlyargs
        .iter()
        .chain(&parameters.args)
        .map(|parameter| parameter.parameter.name.as_str())
        .collect();
    let Some((this, positional)) = positional.split_first() else {
        return BTreeSet::new();
    };
    let named: BTreeSet<&str> = parameters
        .iter_non_variadic_params()
        .map(|parameter| parameter.parameter.name.as_str())
        .filter(|name| name != this)
        .collect();
    let fields = assigned(this, &named, &init.body);
    let by_position = built
        .arguments
        .args
        .iter()
        .take_while(|argument| !argument.is_starred_expr())
        .zip(positional.iter().copied());
    let by_keyword = built.arguments.keywords.iter().filter_map(|keyword| {
        let name = keyword.arg.as_ref()?.as_str();
        named.contains(name).then_some((&keyword.value, name))
    });
    let mut given = BTreeSet::new();
    for (argument, parameter) in by_position.chain(by_keyword) {
        let Some(value) = written(context, lookup, argument) else {
            continue;
        };
        for (field, _) in fields.iter().filter(|(_, from)| **from == parameter) {
            if lookup
                .fields
                .contains_key(&(class.clone(), (*field).to_owned()))
            {
                given.insert(Given {
                    field: (*field).to_owned(),
                    value: value.clone(),
                    default: false,
                });
            }
        }
    }
    given
}

/// Each field of `this` that a statement of `body`'s top level assigns one
/// of `parameters`, with that parameter, when the body assigns the field
/// nowhere else.
fn assigned<'a>(
    this: &str,
    parameters: &BTreeSet<&str>,
    body: &'a [Stmt],
) -> BTreeMap<&'a str, &'a str> {
    let mut writes = Writes {
        this,
        counts: BTreeMap::new(),
    };
    writes.visit_body(body);
    body.iter()
        .filter_map(|statement| {
            let Stmt::Assign(assign) = statement else {
                return None;
            };
            let ([Expr::Attribute(target)], Expr::Name(parameter)) =
                (assign.targets.as_slice(), &*assign.value)
            else {
                return None;
            };
            let field = target.attr.as_str();
            let mapped = target
                .value
                .as_name_expr()
                .is_some_and(|name| name.id == this)
                && parameters.contains(parameter.id.as_str())
                && writes.counts.get(field) == Some(&1);
            mapped.then_some((field, parameter.id.as_str()))
        })
        .collect()
}

/// How many times a body writes each field of `this`.
struct Writes<'a, 'b> {
    this: &'b str,
    counts: BTreeMap<&'a str, usize>,
}

impl<'a> Visitor<'a> for Writes<'a, '_> {
    fn visit_expr(&mut self, expr: &'a Expr) {
        if let Expr::Attribute(target) = expr
            && target.ctx.is_store()
            && target
                .value
                .as_name_expr()
                .is_some_and(|name| name.id == self.this)
        {
            *self.counts.entry(target.attr.as_str()).or_default() += 1;
        }
        visitor::walk_expr(self, expr);
    }
}

/// The one value `expr` writes, when it is a member or a literal.
fn written(context: &Context, lookup: &Lookup, expr: &Expr) -> Option<Written> {
    let mut written = values(context, lookup, expr)?.into_iter();
    match (written.next(), written.next()) {
        (Some(value), None) => Some(value),
        _ => None,
    }
}
