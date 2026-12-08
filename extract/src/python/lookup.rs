//! The pack lookup across a unit (guideline X9): the type a pack rule gives
//! a definition (the function a slot decorates, a name assigned from a
//! call), the type it gives a decorated function's first parameter, the
//! stored classes with their stored fields, and the class attributes a
//! value can name as members. Each is one step from a name to its
//! definition, and a definition two rules give different types gets none.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Definition, Id, Outcome, Rule, RuleKind, Selector, SiteKind, Symbol, VersionBy, When,
};
use ruff_python_ast::{Expr, StmtClassDef, StmtFunctionDef};
use ruff_text_size::{Ranged, TextRange};

use super::facts::{Context, Place, Syntax, UsedPack, Value, select};

/// A stored field of a stored class.
pub(super) struct Stored<'a> {
    /// The file that defines it, as its index among the unit's files.
    pub(super) file: usize,
    /// The statement that assigns it.
    pub(super) range: TextRange,
    /// The rule by which the library writes it on every update.
    pub(super) implicit: Option<&'a Id>,
    /// What the store rule's `default_by` gives in its call: the value
    /// the library gives it when the constructor call leaves it out.
    pub(super) default: Option<&'a Expr>,
    /// Whether the store rule's `key_by` is `True` in its call.
    pub(super) key: bool,
    /// Whether a keyword of the store rule's `unique_by` is `True` in its call.
    pub(super) unique: bool,
    pub(super) pack: UsedPack<'a>,
}

/// The store rule that stores a class, with its pack.
#[derive(Clone, Copy)]
pub(super) struct Store<'a> {
    pub(super) rule: &'a Rule,
    /// What a class attribute is assigned a call of when it is stored.
    field: &'a Definition,
    abstract_by: Option<&'a str>,
    written_by: Option<&'a Selector>,
    default_by: Option<&'a Selector>,
    key_by: Option<&'a Selector>,
    unique_by: &'a BTreeSet<Selector>,
    pub(super) version_by: Option<&'a VersionBy>,
    pub(super) pack: UsedPack<'a>,
}

pub(super) struct Lookup<'a> {
    types: BTreeMap<Definition, Option<&'a Symbol>>,
    params: BTreeMap<Definition, Option<&'a Symbol>>,
    functions: BTreeMap<Definition, &'a StmtFunctionDef>,
    /// Each name assigned once, with the file and the value.
    assigned: BTreeMap<Definition, Option<(usize, &'a Expr)>>,
    members: BTreeSet<Definition>,
    /// Each name with one binding in its scope.
    once_bound: BTreeSet<Definition>,
    /// Each stored class, with the store rule and its pack.
    pub(super) stores: BTreeMap<Definition, Store<'a>>,
    /// Each class the store rule's `abstract_by` makes no stored class,
    /// with the rule that stores its subclasses.
    abstract_stores: BTreeMap<Definition, Store<'a>>,
    /// Each stored field, by its class and name.
    pub(super) fields: BTreeMap<(Definition, String), Stored<'a>>,
    /// Where each stored class is defined: its file and the range of its name.
    pub(super) stored_at: BTreeMap<Definition, (usize, TextRange)>,
    /// Each stored class with no constructor of its own that inherits one
    /// from a class of the repository.
    pub(super) inherits_constructor: BTreeSet<Definition>,
}

impl<'a> Lookup<'a> {
    /// The lookup of a unit whose files are seen as `contexts`, with the
    /// syntax of each in `syntaxes`.
    pub(super) fn new(contexts: &[Context<'a>], syntaxes: &[Syntax<'a>]) -> Lookup<'a> {
        let mut lookup = Lookup {
            types: BTreeMap::new(),
            params: BTreeMap::new(),
            functions: BTreeMap::new(),
            assigned: BTreeMap::new(),
            members: BTreeSet::new(),
            once_bound: BTreeSet::new(),
            stores: BTreeMap::new(),
            abstract_stores: BTreeMap::new(),
            fields: BTreeMap::new(),
            stored_at: BTreeMap::new(),
            inherits_constructor: BTreeSet::new(),
        };
        let mut bindings: BTreeMap<&Definition, usize> = BTreeMap::new();
        for at in syntaxes.iter().flat_map(|syntax| &syntax.bound) {
            *bindings.entry(at).or_default() += 1;
        }
        lookup.once_bound = bindings
            .iter()
            .filter(|(_, count)| **count == 1)
            .map(|(at, _)| (*at).clone())
            .collect();
        let mut classes = Vec::new();
        for (file, syntax) in syntaxes.iter().enumerate() {
            lookup
                .functions
                .extend(syntax.functions.iter().map(|(at, def)| (at.clone(), *def)));
            for (at, value, _) in &syntax.assigned {
                if lookup.once_bound.contains(at) {
                    once(&mut lookup.assigned, at, (file, *value));
                } else {
                    lookup.assigned.insert(at.clone(), None);
                }
            }
            classes.extend(syntax.classes.iter().map(|(class, at)| (file, *class, at)));
        }
        let class_names: BTreeSet<&Definition> = classes.iter().map(|(_, _, at)| *at).collect();
        lookup.members = lookup
            .assigned
            .iter()
            .filter(|(at, value)| {
                let class = at.name.rsplit_once('.').map(|(class, _)| Definition {
                    module: at.module.clone(),
                    name: class.to_owned(),
                });
                class.is_some_and(|class| class_names.contains(&class))
                    && value.is_some_and(|(_, value)| value.is_literal_expr())
            })
            .map(|(at, _)| at.clone())
            .collect();
        for (context, syntax) in contexts.iter().zip(syntaxes) {
            lookup.types_of(context, syntax);
        }
        lookup.stored(contexts, syntaxes, &classes);
        lookup
    }

    /// The types the rules of `context` give its decorated functions, their
    /// first parameters and the names it assigns from a call, each bound
    /// once in its scope.
    fn types_of(&mut self, context: &Context<'a>, syntax: &Syntax<'a>) {
        for (def, at) in &syntax.decorated {
            if !self.once_bound.contains(at) {
                continue;
            }
            for decorator in &def.decorator_list {
                let expression = &decorator.expression;
                let (_, rules) = context
                    .rules_at(expression.range(), SiteKind::Decorator)
                    .expect("every decorator is a site");
                let place = Place::Decorator {
                    expression,
                    decorated: at.clone(),
                    name: def.name.as_str(),
                };
                for (rule, _) in rules {
                    if let RuleKind::Type { gives, to, when } = &rule.kind
                        && holds(when.as_ref(), &place, context.text)
                    {
                        if *to == Selector::Decorated {
                            once(&mut self.types, at, gives);
                        } else if *to == Selector::Param(0) {
                            once(&mut self.params, at, gives);
                        }
                    }
                }
            }
        }
        for (at, value, _) in &syntax.assigned {
            let Some(call) = value
                .as_call_expr()
                .filter(|_| self.once_bound.contains(at))
            else {
                continue;
            };
            let (_, rules) = context
                .rules_at(call.range(), SiteKind::Callee)
                .expect("every call outside a decorator is a site");
            for (rule, _) in rules {
                if let RuleKind::Type {
                    gives,
                    to: Selector::Result,
                    when,
                } = &rule.kind
                    && holds(when.as_ref(), &Place::Call(call), context.text)
                {
                    once(&mut self.types, at, gives);
                }
            }
        }
    }

    /// The stored classes among `classes`, each with its file and node, and
    /// their stored fields: a class is stored when a base is a name
    /// assigned from a call a store rule is about, or is a stored class,
    /// unless the rule's `abstract_by` makes it abstract: then its
    /// subclasses are stored. Its stored fields are the attributes its body
    /// assigns a call of the rule's `field`, plainly or with an annotation.
    fn stored(
        &mut self,
        contexts: &[Context<'a>],
        syntaxes: &[Syntax<'a>],
        classes: &[(usize, &'a StmtClassDef, &Definition)],
    ) {
        let found = |lookup: &Self| lookup.stores.len() + lookup.abstract_stores.len();
        loop {
            let before = found(self);
            for (file, class, at) in classes {
                if self.stores.contains_key(*at) || self.abstract_stores.contains_key(*at) {
                    continue;
                }
                let Some(store) = class
                    .bases()
                    .iter()
                    .find_map(|base| self.store_rule(contexts, &contexts[*file], base))
                else {
                    continue;
                };
                if self.is_abstract(at, store) {
                    self.abstract_stores.insert((*at).clone(), store);
                } else {
                    self.stores.insert((*at).clone(), store);
                }
            }
            if found(self) == before {
                break;
            }
        }
        let by_name: BTreeMap<&Definition, (usize, &StmtClassDef)> = classes
            .iter()
            .map(|(file, class, at)| (*at, (*file, *class)))
            .collect();
        self.inherits_constructor = self
            .stores
            .keys()
            .filter(|class| {
                !self.constructs(class)
                    && self.inherits(contexts, &by_name, class, &mut BTreeSet::new())
            })
            .cloned()
            .collect();
        for (file, node, class) in classes {
            let Some(store) = self.stores.get(*class).copied() else {
                continue;
            };
            self.stored_at
                .insert((*class).clone(), (*file, node.name.range()));
            let context = &contexts[*file];
            for (at, value, range) in &syntaxes[*file].assigned {
                let attribute = at
                    .name
                    .strip_prefix(&class.name)
                    .and_then(|rest| rest.strip_prefix('.'));
                let attribute = attribute.filter(|name| !name.contains('.'));
                let Some((attribute, call)) = attribute.zip(value.as_call_expr()) else {
                    continue;
                };
                let made = context.site(call.range(), SiteKind::Callee);
                let Some((_, Outcome::External(made))) = made else {
                    continue;
                };
                let made = Definition {
                    module: made.module.clone(),
                    name: made.name.clone(),
                };
                if made != *store.field {
                    continue;
                }
                let place = Place::Call(call);
                let implicit = store
                    .written_by
                    .and_then(|selector| select(selector, &place, context.text))
                    .map(|_| &store.rule.id);
                let default = store.default_by.and_then(|selector| {
                    match select(selector, &place, context.text)? {
                        Value::Expr(expr) => Some(expr),
                        Value::Definition(_) | Value::Text(_) => None,
                    }
                });
                let set = |selector: &Selector| {
                    select(selector, &place, context.text).and_then(|value| value.boolean())
                        == Some(true)
                };
                let key = store.key_by.is_some_and(set);
                let unique = store.unique_by.iter().any(set);
                self.fields.insert(
                    ((*class).clone(), attribute.to_owned()),
                    Stored {
                        file: *file,
                        range: *range,
                        implicit,
                        default,
                        key,
                        unique,
                        pack: store.pack,
                    },
                );
            }
        }
    }

    /// Whether `class` assigns the attribute `store`'s `abstract_by` names
    /// `True`, once.
    fn is_abstract(&self, class: &Definition, store: Store) -> bool {
        store.abstract_by.is_some_and(|attribute| {
            let at = Definition {
                module: class.module.clone(),
                name: format!("{}.{attribute}", class.name),
            };
            matches!(
                self.value_at(&at),
                Some((_, Expr::BooleanLiteral(literal))) if literal.value
            )
        })
    }

    /// Whether the repository defines a constructor of `class`.
    fn constructs(&self, class: &Definition) -> bool {
        self.functions.contains_key(&Definition {
            module: class.module.clone(),
            name: format!("{}.__init__", class.name),
        })
    }

    /// Whether a class of the repository among the bases of `class`, or
    /// theirs, defines a constructor; `seen` holds the classes looked at.
    fn inherits<'b>(
        &self,
        contexts: &[Context<'a>],
        classes: &BTreeMap<&'b Definition, (usize, &StmtClassDef)>,
        class: &Definition,
        seen: &mut BTreeSet<&'b Definition>,
    ) -> bool {
        let (file, node) = classes[class];
        node.bases().iter().any(|base| {
            let Some(Outcome::Resolved(at)) = contexts[file].defined(base) else {
                return false;
            };
            let Some((base, _)) = classes.get_key_value(&at) else {
                return false;
            };
            seen.insert(base)
                && (self.constructs(base) || self.inherits(contexts, classes, base, seen))
        })
    }

    /// The store rule a class with the base `base` is stored by.
    fn store_rule(
        &self,
        contexts: &[Context<'a>],
        context: &Context<'a>,
        base: &Expr,
    ) -> Option<Store<'a>> {
        let Outcome::Resolved(at) = context.defined(base)? else {
            return None;
        };
        if let Some(found) = self.stores.get(&at).or(self.abstract_stores.get(&at)) {
            return Some(*found);
        }
        let (file, value) = self.assigned.get(&at).copied().flatten()?;
        let call = value.as_call_expr()?;
        let (_, rules) = contexts[file].rules_at(call.range(), SiteKind::Callee)?;
        rules.iter().find_map(|(rule, pack)| {
            if let RuleKind::Store {
                field,
                abstract_by,
                written_by,
                default_by,
                key_by,
                unique_by,
                version_by,
                ..
            } = &rule.kind
            {
                Some(Store {
                    rule,
                    field,
                    abstract_by: abstract_by.as_deref(),
                    written_by: written_by.as_ref(),
                    default_by: default_by.as_ref(),
                    key_by: key_by.as_ref(),
                    unique_by,
                    version_by: version_by.as_ref(),
                    pack: *pack,
                })
            } else {
                None
            }
        })
    }

    /// The type a rule gives `expr`, a name or attribute in the function,
    /// class or module `within`: the first parameter of a decorated
    /// function, or what its definition is given.
    pub(super) fn type_of(
        &self,
        context: &Context,
        expr: &Expr,
        within: &Definition,
    ) -> Option<&'a Symbol> {
        if self.first_parameter(expr, within) {
            return self.params.get(within).copied().flatten();
        }
        let Outcome::Resolved(at) = context.defined(expr)? else {
            return None;
        };
        self.types.get(&at).copied().flatten()
    }

    /// The function `expr` stands for: one it names, or the decorated
    /// function `within` when `expr` is its first parameter and a rule
    /// gives that parameter a type.
    pub(super) fn function_of(
        &self,
        context: &Context,
        expr: &Expr,
        within: &Definition,
    ) -> Option<Definition> {
        if self.first_parameter(expr, within) {
            return self
                .params
                .get(within)
                .copied()
                .flatten()
                .map(|_| within.clone());
        }
        let Outcome::Resolved(at) = context.defined(expr)? else {
            return None;
        };
        self.functions.contains_key(&at).then_some(at)
    }

    /// Whether `expr` is the name of the first parameter of `within`.
    pub(super) fn first_parameter(&self, expr: &Expr, within: &Definition) -> bool {
        let first = self.functions.get(within).and_then(|def| {
            def.parameters
                .posonlyargs
                .iter()
                .chain(&def.parameters.args)
                .next()
        });
        match (expr.as_name_expr(), first) {
            (Some(name), Some(first)) => name.id == first.parameter.name.id,
            _ => false,
        }
    }

    /// The value `expr` is assigned, when it names a name assigned once:
    /// the file it is in and the value.
    pub(super) fn value_of(&self, context: &Context, expr: &Expr) -> Option<(usize, &'a Expr)> {
        self.value_at(&self.assigned_name(context, expr)?)
    }

    /// The value the name `at` is assigned, when it is assigned once: the
    /// file it is in and the value.
    pub(super) fn value_at(&self, at: &Definition) -> Option<(usize, &'a Expr)> {
        self.assigned.get(at).copied().flatten()
    }

    /// The function the repository defines as `at`.
    pub(super) fn function(&self, at: &Definition) -> Option<&'a StmtFunctionDef> {
        self.functions.get(at).copied()
    }

    /// The name `expr` names, when it is a name assigned once.
    pub(super) fn assigned_name(&self, context: &Context, expr: &Expr) -> Option<Definition> {
        let Outcome::Resolved(at) = context.defined(expr)? else {
            return None;
        };
        self.assigned.get(&at).copied().flatten().map(|_| at)
    }

    /// The class attribute `expr` names, when the repository assigns it a
    /// literal in the class: a member, as of an enum.
    pub(super) fn member(&self, context: &Context, expr: &Expr) -> Option<Definition> {
        let Outcome::Resolved(at) = context.defined(expr)? else {
            return None;
        };
        self.members.contains(&at).then_some(at)
    }

    /// The stored class `expr` is an instance of, or names.
    pub(super) fn store_of(&self, context: &Context, expr: &Expr) -> Option<Definition> {
        let Outcome::Resolved(class) = context.class_of(expr)? else {
            return None;
        };
        self.stores.contains_key(&class).then_some(class)
    }
}

/// Records `value` for `at`, unless `at` has one: then it has none.
fn once<V>(map: &mut BTreeMap<Definition, Option<V>>, at: &Definition, value: V) {
    match map.entry(at.clone()) {
        Entry::Vacant(vacant) => {
            vacant.insert(Some(value));
        }
        Entry::Occupied(mut taken) => {
            taken.insert(None);
        }
    }
}

/// Whether a rule that holds `when` holds at `place`: the selector gives a
/// value, equal to `equals` when the rule says one, as a string or as
/// written.
fn holds(when: Option<&When>, place: &Place, text: &str) -> bool {
    let Some(when) = when else {
        return true;
    };
    let Some(value) = select(&when.from, place, text) else {
        return false;
    };
    when.equals.as_ref().is_none_or(|equals| {
        value.string().as_ref() == Some(equals) || value.written(text) == *equals
    })
}

#[cfg(test)]
mod tests;
