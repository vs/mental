//! What the fact stages share: the rules of the packs a build uses, by the
//! symbol each is about, and the values a rule's selectors take at a site.
//! A value is taken only as the code writes it: a literal, a name, or the
//! function a decorator decorates; anything else gives no value.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{Anchor, Definition, Id, Outcome, Rule, Selector, SiteKind, Symbol, Unit};
use ruff_python_ast::visitor::{self, Visitor};
use ruff_python_ast::{
    Expr, ExprAttribute, ExprCall, ExprSubscript, Number, Stmt, StmtClassDef, StmtFunctionDef,
};
use ruff_text_size::{Ranged, TextRange, TextSize};

use super::PythonFile;
use crate::pack::Generated;

/// A pack the build uses, with the `pack` record the model holds of it.
#[derive(Clone, Copy, Debug)]
pub struct UsedPack<'a> {
    /// The ID of the model's `pack` record, which a fact that rests on the
    /// pack names as its source.
    pub record: &'a Id,
    pub pack: &'a Generated,
}

/// The rules of the packs a build uses, by the definition each is about.
pub(super) struct Rules<'a> {
    by_symbol: BTreeMap<&'a Symbol, Vec<(&'a Rule, UsedPack<'a>)>>,
}

impl<'a> Rules<'a> {
    pub(super) fn new(packs: &[UsedPack<'a>]) -> Rules<'a> {
        let mut by_symbol: BTreeMap<&Symbol, Vec<_>> = BTreeMap::new();
        for used in packs {
            for rule in &used.pack.rules {
                if let Some(symbol) = &rule.symbol {
                    by_symbol.entry(symbol).or_default().push((rule, *used));
                }
            }
        }
        Rules { by_symbol }
    }

    /// The rules about the member `member` of `of`, a type a rule gives: a
    /// definition's member is a definition of its own, and a pack type's is
    /// named by the rule.
    pub(super) fn members(&self, of: &Symbol, member: &str) -> Vec<(&'a Rule, UsedPack<'a>)> {
        let (symbol, named) = match of {
            Symbol::Definition(at) => {
                let at = Definition {
                    module: at.module.clone(),
                    name: format!("{}.{member}", at.name),
                };
                (Symbol::Definition(at), None)
            }
            Symbol::PackType(_) => (of.clone(), Some(member)),
        };
        self.by_symbol
            .get(&symbol)
            .into_iter()
            .flatten()
            .filter(|(rule, _)| rule.member.as_deref() == named)
            .copied()
            .collect()
    }

    /// The rules about what `outcome` names, when it is a library's.
    pub(super) fn of(&self, outcome: &Outcome) -> &[(&'a Rule, UsedPack<'a>)] {
        let Outcome::External(external) = outcome else {
            return &[];
        };
        let at = Symbol::Definition(Definition {
            module: external.module.clone(),
            name: external.name.clone(),
        });
        self.by_symbol.get(&at).map_or(&[], Vec::as_slice)
    }
}

/// Where a rule's selectors take their values from at one site.
pub(super) enum Place<'a> {
    /// A decorator, called or not, of the function `decorated`, whose own
    /// name is `name`.
    Decorator {
        expression: &'a Expr,
        decorated: Definition,
        name: &'a str,
    },
    Call(&'a ExprCall),
    /// The write `receiver.<member> = assigned`.
    Write {
        receiver: &'a Expr,
        assigned: &'a Expr,
    },
    Subscript(&'a ExprSubscript),
    /// One item of the table a rule's `each` gives.
    Item {
        key: &'a Expr,
        value: &'a Expr,
    },
}

/// What a selector gives at a place.
pub(super) enum Value<'a> {
    Expr(&'a Expr),
    Definition(Definition),
    /// A name, as written.
    Text(String),
}

/// The value `selector` gives at `place`, in a file whose text is `text`;
/// `None` when the code gives none there.
pub(super) fn select<'a>(selector: &Selector, place: &Place<'a>, text: &str) -> Option<Value<'a>> {
    let call = match place {
        Place::Decorator { expression, .. } => expression.as_call_expr(),
        Place::Call(call) => Some(*call),
        Place::Write { .. } | Place::Subscript(_) | Place::Item { .. } => None,
    };
    match (selector, place) {
        (Selector::Arg(index), _) => call?
            .arguments
            .find_positional(*index as usize)
            .map(Value::Expr),
        (Selector::Kw(name), _) => call?
            .arguments
            .find_keyword(name)
            .map(|keyword| Value::Expr(&keyword.value)),
        (Selector::Origin(index), Place::Call(call)) => {
            let mut origin = *call;
            while let Some(inner) = origin
                .func
                .as_attribute_expr()
                .and_then(|attribute| attribute.value.as_call_expr())
            {
                origin = inner;
            }
            origin
                .arguments
                .find_positional(*index as usize)
                .map(Value::Expr)
        }
        (Selector::Receiver, _) => named(receiver(place)?, text),
        (Selector::Decorated, Place::Decorator { decorated, .. }) => {
            Some(Value::Definition(decorated.clone()))
        }
        (Selector::DecoratedName, Place::Decorator { name, .. }) => {
            Some(Value::Text((*name).to_owned()))
        }
        (Selector::Assigned, Place::Write { assigned, .. }) => Some(Value::Expr(assigned)),
        (Selector::Key, Place::Subscript(subscript)) => Some(Value::Expr(&subscript.slice)),
        (Selector::Key, Place::Item { key, .. }) => Some(Value::Expr(key)),
        (Selector::Item(wanted), Place::Item { value, .. }) => {
            let Expr::Dict(table) = value else {
                return None;
            };
            table
                .iter()
                .find(|item| {
                    item.key
                        .as_ref()
                        .and_then(string_literal)
                        .is_some_and(|key| key == *wanted)
                })
                .map(|item| Value::Expr(&item.value))
        }
        _ => None,
    }
}

/// The object the symbol at `place` is a member of.
pub(super) fn receiver<'a>(place: &Place<'a>) -> Option<&'a Expr> {
    match place {
        Place::Write { receiver, .. } => Some(receiver),
        Place::Decorator { expression, .. } => {
            let called = expression
                .as_call_expr()
                .map_or(*expression, |call| &*call.func);
            Some(&called.as_attribute_expr()?.value)
        }
        Place::Call(call) => Some(&call.func.as_attribute_expr()?.value),
        Place::Subscript(_) | Place::Item { .. } => None,
    }
}

/// A name or attribute, as written.
fn named<'a>(expr: &Expr, text: &str) -> Option<Value<'a>> {
    matches!(expr, Expr::Name(_) | Expr::Attribute(_))
        .then(|| Value::Text(text[expr.range()].to_owned()))
}

fn string_literal(expr: &Expr) -> Option<&str> {
    expr.as_string_literal_expr()
        .map(|literal| literal.value.to_str())
}

impl Value<'_> {
    /// The value as a string: a string literal's, a definition's dotted
    /// path, or a name.
    pub(super) fn string(&self) -> Option<String> {
        match self {
            Value::Expr(expr) => string_literal(expr).map(str::to_owned),
            Value::Definition(at) if at.name.is_empty() => Some(at.module.clone()),
            Value::Definition(at) => Some(format!("{}.{}", at.module, at.name)),
            Value::Text(name) => Some(name.clone()),
        }
    }

    /// The value as the code writes it.
    pub(super) fn written(&self, text: &str) -> String {
        match self {
            Value::Expr(expr) => text[expr.range()].to_owned(),
            Value::Definition(_) | Value::Text(_) => {
                self.string().expect("a definition or a name is a string")
            }
        }
    }

    pub(super) fn definition(&self) -> Option<Definition> {
        match self {
            Value::Definition(at) => Some(at.clone()),
            Value::Expr(_) | Value::Text(_) => None,
        }
    }

    pub(super) fn boolean(&self) -> Option<bool> {
        match self {
            Value::Expr(Expr::BooleanLiteral(literal)) => Some(literal.value),
            Value::Expr(_) | Value::Definition(_) | Value::Text(_) => None,
        }
    }

    pub(super) fn count(&self) -> Option<u32> {
        match self {
            Value::Expr(Expr::NumberLiteral(literal)) => match &literal.value {
                Number::Int(int) => int.as_u64().and_then(|count| u32::try_from(count).ok()),
                Number::Float(_) | Number::Complex { .. } => None,
            },
            Value::Expr(_) | Value::Definition(_) | Value::Text(_) => None,
        }
    }

    /// The value, a duration the code writes in `unit`, in whole
    /// milliseconds; none for a duration finer than that.
    pub(super) fn millis(&self, unit: Unit, text: &str) -> Option<u64> {
        let Value::Expr(Expr::NumberLiteral(literal)) = self else {
            return None;
        };
        let places = match unit {
            Unit::S => 3,
            Unit::Ms => 0,
        };
        match &literal.value {
            Number::Int(int) => int.as_u64()?.checked_mul(10_u64.pow(places)),
            Number::Float(_) => decimal(&text[literal.range()], places),
            Number::Complex { .. } => None,
        }
    }
}

/// A decimal literal such as `300.0` or `1_000.5`, times `10^places`, when
/// that is whole.
fn decimal(written: &str, places: u32) -> Option<u64> {
    let digits: String = written.chars().filter(|c| *c != '_').collect();
    let (whole, fraction) = digits.split_once('.')?;
    let fraction = fraction.trim_end_matches('0');
    let all_digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    if !all_digits(whole) || !all_digits(fraction) || fraction.len() > places as usize {
        return None;
    }
    let scale = 10_u64.pow(places);
    let whole: u64 = if whole.is_empty() {
        0
    } else {
        whole.parse().ok()?
    };
    let fraction: u64 = if fraction.is_empty() {
        0
    } else {
        let padded = format!("{fraction:0<width$}", width = places as usize);
        padded.parse().ok()?
    };
    whole.checked_mul(scale)?.checked_add(fraction)
}

/// Facts by their ID as they are found, each with its anchor. Of two with
/// one ID, neither is kept: the extractor does not choose between them,
/// and the sites they rest on stay open, as `celery.conf.acks` written
/// twice does not say which value the build ends with.
pub(super) struct Kept<T> {
    /// Each record found with an ID, and its anchor, in the order found.
    by_id: BTreeMap<Id, Vec<(T, Anchor)>>,
}

impl<T> Kept<T> {
    pub(super) fn new() -> Kept<T> {
        Kept {
            by_id: BTreeMap::new(),
        }
    }

    /// Adds `record`, whose ID is `id`, anchored at `range` of `file`.
    pub(super) fn add(&mut self, id: &Id, record: T, file: &PythonFile, range: TextRange) {
        let anchor = crate::anchor::anchor(id.clone(), file.path, file.text, range.into());
        self.by_id
            .entry(id.clone())
            .or_default()
            .push((record, anchor));
    }

    /// Whether a record with the ID `id` is kept so far.
    pub(super) fn holds(&self, id: &Id) -> bool {
        self.by_id.get(id).is_some_and(|found| found.len() == 1)
    }

    /// The records kept so far.
    pub(super) fn records(&self) -> impl Iterator<Item = &T> {
        self.kept().map(|(record, _)| record)
    }

    /// The records kept so far, each with its anchor.
    fn kept(&self) -> impl Iterator<Item = &(T, Anchor)> {
        self.by_id
            .values()
            .filter_map(|found| match found.as_slice() {
                [one] => Some(one),
                _ => None,
            })
    }

    /// The records found with an ID another shares, so not kept, each with
    /// its anchor, in the order of their IDs and then as found.
    pub(super) fn repeated(&self) -> impl Iterator<Item = &(T, Anchor)> {
        self.by_id
            .values()
            .filter(|found| found.len() > 1)
            .flatten()
    }

    /// Moves the records kept, in the order of their IDs, and their anchors.
    pub(super) fn finish(self, records: &mut Vec<T>, anchors: &mut Vec<Anchor>) {
        for found in self.by_id.into_values() {
            if let Ok([(record, anchor)]) = <[_; 1]>::try_from(found) {
                records.push(record);
                anchors.push(anchor);
            }
        }
    }
}

/// A file's sites, by where each is written and its kind's name.
pub(super) type SitesAt<'a> = BTreeMap<(TextSize, TextSize, &'static str), (&'a Id, &'a Outcome)>;

/// One file as the fact stages see it: its module, text and sites, the
/// rules of the packs, and the type checker's "go to declaration".
pub(super) struct Context<'a> {
    pub(super) unit: &'a Id,
    pub(super) text: &'a str,
    pub(super) rules: &'a Rules<'a>,
    /// The file's sites, by where each is written and its kind.
    pub(super) sites: SitesAt<'a>,
    /// Every declaration ty finds for the name at an offset of the file.
    pub(super) declared: &'a dyn Fn(TextSize) -> BTreeSet<Outcome>,
    /// Every type definition ty finds for the value at an offset.
    pub(super) typed: &'a dyn Fn(TextSize) -> BTreeSet<Outcome>,
}

impl<'a> Context<'a> {
    /// The site of `kind` written at `range`.
    pub(super) fn site(&self, range: TextRange, kind: SiteKind) -> Option<(&'a Id, &'a Outcome)> {
        self.sites
            .get(&(range.start(), range.end(), kind.as_str()))
            .copied()
    }

    /// The rules about what the call or decorator site at `range` names.
    pub(super) fn rules_at(
        &self,
        range: TextRange,
        kind: SiteKind,
    ) -> Option<(&'a Id, &[(&'a Rule, UsedPack<'a>)])> {
        let (site, outcome) = self.site(range, kind)?;
        Some((site, self.rules.of(outcome)))
    }

    /// The rules about what `expr`, a name or attribute, is defined as:
    /// the one step of the pack lookup, from a name to its definition,
    /// which ty finds whatever the name's type.
    pub(super) fn rules_of(&self, expr: &Expr) -> &[(&'a Rule, UsedPack<'a>)] {
        self.defined(expr)
            .map_or(&[], |outcome| self.rules.of(&outcome))
    }

    /// What `expr`, a name or attribute, is defined as, when ty finds one
    /// definition for it.
    pub(super) fn defined(&self, expr: &Expr) -> Option<Outcome> {
        one((self.declared)(asked(expr)?))
    }

    /// The class of the value `expr`, a name or attribute, is, or the class
    /// it names, when ty finds one.
    pub(super) fn class_of(&self, expr: &Expr) -> Option<Outcome> {
        one((self.typed)(asked(expr)?))
    }
}

/// Where ty is asked about `expr`: a name at its start, an attribute at
/// its last part; nothing else is asked.
fn asked(expr: &Expr) -> Option<TextSize> {
    if let Expr::Name(name) = expr {
        Some(name.range.start())
    } else {
        Some(expr.as_attribute_expr()?.attr.range.start())
    }
}

/// The one outcome of `found`, when there is exactly one.
fn one(found: BTreeSet<Outcome>) -> Option<Outcome> {
    let mut found = found.into_iter();
    match (found.next(), found.next()) {
        (Some(outcome), None) => Some(outcome),
        _ => None,
    }
}

/// What the fact stages read in one file's syntax tree.
#[derive(Default)]
pub(super) struct Syntax<'a> {
    /// Each function with decorators, by its definition.
    pub(super) decorated: Vec<(&'a StmtFunctionDef, Definition)>,
    /// Each `<receiver>.<member> = <value>`, with the function, class or
    /// module that makes it.
    pub(super) writes: Vec<(&'a ExprAttribute, &'a Expr, Definition)>,
    /// Each `<name> = <value>`, by the name's definition, with the range of
    /// the statement.
    pub(super) assigned: Vec<(Definition, &'a Expr, TextRange)>,
    /// Each class, by its definition.
    pub(super) classes: Vec<(&'a StmtClassDef, Definition)>,
    /// Each binding of a name, by the name's definition: an assignment, a
    /// target of a loop, `with`, `except` or pattern, a parameter, an
    /// import, a `def` or a `class`.
    pub(super) bound: Vec<Definition>,
    /// Each attribute the code reads.
    pub(super) attributes: Vec<&'a ExprAttribute>,
    /// Each call, with the function, class or module that makes it.
    pub(super) calls: Vec<(&'a ExprCall, Definition)>,
    /// Each subscript the code reads.
    pub(super) reads: Vec<&'a ExprSubscript>,
    /// Every function the file defines, by its definition.
    pub(super) functions: BTreeMap<Definition, &'a StmtFunctionDef>,
}

impl<'a> Syntax<'a> {
    pub(super) fn of(module: &str, body: &'a [Stmt]) -> Syntax<'a> {
        let mut walk = Walk {
            module: module.to_owned(),
            scope: Vec::new(),
            found: Syntax::default(),
        };
        walk.visit_body(body);
        walk.found
    }
}

struct Walk<'a> {
    module: String,
    /// The classes and functions around the statement walked.
    scope: Vec<String>,
    found: Syntax<'a>,
}

impl<'a> Walk<'a> {
    fn within(&self) -> Definition {
        Definition {
            module: self.module.clone(),
            name: self.scope.join("."),
        }
    }

    /// Records a binding of `name` in the scope walked.
    fn bind(&mut self, name: &str) {
        let mut at = self.within();
        at.name = if at.name.is_empty() {
            name.to_owned()
        } else {
            format!("{}.{name}", at.name)
        };
        self.found.bound.push(at);
    }

    /// Records `target = value`, written in the statement at `range`.
    fn assign(&mut self, target: &'a Expr, value: &'a Expr, range: TextRange) {
        if let Expr::Attribute(attribute) = target {
            self.found.writes.push((attribute, value, self.within()));
        } else if let Expr::Name(name) = target {
            let mut at = self.within();
            at.name = if at.name.is_empty() {
                name.id.to_string()
            } else {
                format!("{}.{}", at.name, name.id)
            };
            self.found.assigned.push((at, value, range));
        }
    }
}

impl<'a> Visitor<'a> for Walk<'a> {
    fn visit_stmt(&mut self, stmt: &'a Stmt) {
        match stmt {
            Stmt::FunctionDef(def) => {
                self.bind(def.name.as_str());
                for decorator in &def.decorator_list {
                    self.visit_decorator(decorator);
                }
                if let Some(type_params) = &def.type_params {
                    self.visit_type_params(type_params);
                }
                self.visit_parameters(&def.parameters);
                if let Some(returns) = &def.returns {
                    self.visit_annotation(returns);
                }
                self.scope.push(def.name.to_string());
                let parameters = &def.parameters;
                let named = parameters
                    .iter_non_variadic_params()
                    .map(|parameter| &parameter.parameter)
                    .chain(parameters.vararg.as_deref())
                    .chain(parameters.kwarg.as_deref());
                for parameter in named {
                    self.bind(parameter.name.as_str());
                }
                let at = self.within();
                self.found.functions.insert(at.clone(), def);
                if !def.decorator_list.is_empty() {
                    self.found.decorated.push((def, at));
                }
                self.visit_body(&def.body);
                self.scope.pop();
            }
            Stmt::ClassDef(class) => {
                self.bind(class.name.as_str());
                for decorator in &class.decorator_list {
                    self.visit_decorator(decorator);
                }
                if let Some(type_params) = &class.type_params {
                    self.visit_type_params(type_params);
                }
                if let Some(arguments) = &class.arguments {
                    self.visit_arguments(arguments);
                }
                self.scope.push(class.name.to_string());
                self.found.classes.push((class, self.within()));
                self.visit_body(&class.body);
                self.scope.pop();
            }
            Stmt::Assign(assign) => {
                for target in &assign.targets {
                    self.assign(target, &assign.value, assign.range);
                }
                visitor::walk_stmt(self, stmt);
            }
            Stmt::AnnAssign(assign) => {
                if let Some(value) = &assign.value {
                    self.assign(&assign.target, value, assign.range);
                }
                visitor::walk_stmt(self, stmt);
            }
            Stmt::Return(_)
            | Stmt::Delete(_)
            | Stmt::TypeAlias(_)
            | Stmt::AugAssign(_)
            | Stmt::For(_)
            | Stmt::While(_)
            | Stmt::If(_)
            | Stmt::With(_)
            | Stmt::Match(_)
            | Stmt::Raise(_)
            | Stmt::Try(_)
            | Stmt::Assert(_)
            | Stmt::Import(_)
            | Stmt::ImportFrom(_)
            | Stmt::Global(_)
            | Stmt::Nonlocal(_)
            | Stmt::Expr(_)
            | Stmt::Pass(_)
            | Stmt::Break(_)
            | Stmt::Continue(_)
            | Stmt::IpyEscapeCommand(_) => visitor::walk_stmt(self, stmt),
        }
    }

    fn visit_alias(&mut self, alias: &'a ruff_python_ast::Alias) {
        let name = alias.asname.as_ref().unwrap_or(&alias.name);
        let first = name.as_str().split('.').next().unwrap_or_default();
        self.bind(first);
    }

    fn visit_except_handler(&mut self, handler: &'a ruff_python_ast::ExceptHandler) {
        let ruff_python_ast::ExceptHandler::ExceptHandler(clause) = handler;
        if let Some(name) = &clause.name {
            self.bind(name.as_str());
        }
        visitor::walk_except_handler(self, handler);
    }

    fn visit_pattern(&mut self, pattern: &'a ruff_python_ast::Pattern) {
        let name = if let ruff_python_ast::Pattern::MatchAs(capture) = pattern {
            capture.name.as_ref()
        } else if let ruff_python_ast::Pattern::MatchStar(star) = pattern {
            star.name.as_ref()
        } else if let ruff_python_ast::Pattern::MatchMapping(mapping) = pattern {
            mapping.rest.as_ref()
        } else {
            None
        };
        if let Some(name) = name {
            self.bind(name.as_str());
        }
        visitor::walk_pattern(self, pattern);
    }

    fn visit_expr(&mut self, expr: &'a Expr) {
        if let Expr::Name(name) = expr
            && name.ctx.is_store()
        {
            self.bind(name.id.as_str());
        }
        if let Expr::Call(call) = expr {
            self.found.calls.push((call, self.within()));
        } else if let Expr::Subscript(subscript) = expr
            && subscript.ctx.is_load()
        {
            self.found.reads.push(subscript);
        } else if let Expr::Attribute(attribute) = expr
            && attribute.ctx.is_load()
        {
            self.found.attributes.push(attribute);
        }
        visitor::walk_expr(self, expr);
    }
}

#[cfg(test)]
mod tests;
