//! One file's syntax tree to its flows: each function's, class's or
//! module's statements reduced to the effects, obligations and calls of
//! the repository in them, nested as the code nests them and in the order
//! they run.

use std::collections::BTreeMap;

use mental_model::{Case, Definition, Handler, Id, ObligationKind, Step, Test};
use ruff_python_ast::visitor::{self, Visitor};
use ruff_python_ast::{
    BoolOp, Comprehension, Decorator, ExceptHandler, Expr, Identifier, Stmt, StmtClassDef, StmtFor,
    StmtFunctionDef, StmtIf, StmtMatch, StmtTry, StmtWhile, TypeParams,
};
use ruff_text_size::{Ranged, TextRange, TextSize};

use super::obligations::{handler_header, loop_header};

/// Where something is written: its first and last offsets.
pub(super) type At = (TextSize, TextSize);

/// What one file's steps are made of, by where each is written.
pub(super) struct Marks<'a> {
    /// Each obligation, by its anchor's range and its kind.
    pub(super) obligations: BTreeMap<(TextSize, TextSize, ObligationKind), &'a Id>,
    /// The effects of each call or write target.
    pub(super) effects: BTreeMap<At, Vec<&'a Id>>,
    /// The site of each call of a repository function.
    pub(super) calls: BTreeMap<At, &'a Id>,
    /// Each handler-type site.
    pub(super) handler_types: BTreeMap<At, &'a Id>,
}

/// A flow before it has an ID.
pub(super) struct Listed {
    pub(super) within: Definition,
    pub(super) steps: Vec<Step>,
    /// What its anchor covers: the name of its `def` or `class`, or the start
    /// of its module.
    pub(super) range: TextRange,
}

/// The flows of the module `module`: one per scope that holds a step.
pub(super) fn flows(module: &str, body: &[Stmt], marks: &Marks) -> Vec<Listed> {
    let mut walk = Walk {
        marks,
        scope: vec![module.to_owned()],
        listed: Vec::new(),
    };
    walk.scope(body, TextRange::default());
    walk.listed
}

struct Walk<'m, 'a> {
    marks: &'m Marks<'a>,
    scope: Vec<String>,
    listed: Vec<Listed>,
}

impl Walk<'_, '_> {
    /// Lists the flow of the scope walked, whose body is `body`, when it
    /// has a step.
    fn scope(&mut self, body: &[Stmt], range: TextRange) {
        let steps = self.block(body);
        if !steps.is_empty() {
            self.listed.push(Listed {
                within: Definition {
                    module: self.scope[0].clone(),
                    name: self.scope[1..].join("."),
                },
                steps,
                range,
            });
        }
    }

    /// The steps of a `def` or `class`'s `header`, its decorators, type
    /// parameters and what its parentheses and annotations evaluate, which
    /// run in the scope around it; and the flow of its own scope.
    fn definition(
        &mut self,
        header: impl FnOnce(&mut Parts<'_, '_, '_>),
        name: &Identifier,
        body: &[Stmt],
        steps: &mut Vec<Step>,
    ) {
        header(&mut Parts { walk: self, steps });
        self.scope.push(name.to_string());
        self.scope(body, name.range());
        self.scope.pop();
    }

    fn block(&mut self, body: &[Stmt]) -> Vec<Step> {
        let mut steps = Vec::new();
        for stmt in body {
            self.stmt(stmt, &mut steps);
        }
        steps
    }

    fn obligation(&self, range: TextRange, kind: ObligationKind) -> Option<Id> {
        let key = (range.start(), range.end(), kind);
        self.marks.obligations.get(&key).map(|id| (*id).clone())
    }

    /// The obligation of `kind` at `range`, which the obligations of the
    /// same tree hold.
    fn listed(&self, range: TextRange, kind: ObligationKind) -> Id {
        self.obligation(range, kind)
            .expect("the obligations are listed from the same tree as the flow")
    }

    /// The test a condition makes, combining its operands as the code does.
    fn test(&self, expr: &Expr) -> Test {
        if let Expr::BoolOp(operation) = expr {
            let operands = operation.values.iter().map(|operand| self.test(operand));
            match operation.op {
                BoolOp::And => Test::And(operands.collect()),
                BoolOp::Or => Test::Or(operands.collect()),
            }
        } else {
            Test::Ob(self.listed(expr.range(), ObligationKind::Condition))
        }
    }

    /// The handler-type sites written in `caught`.
    fn types(&self, caught: Option<&Expr>) -> Vec<Id> {
        let Some(caught) = caught else {
            return Vec::new();
        };
        self.marks
            .handler_types
            .iter()
            .filter(|((start, end), _)| caught.range().contains_range(TextRange::new(*start, *end)))
            .map(|(_, site)| (*site).clone())
            .collect()
    }

    fn stmt(&mut self, stmt: &Stmt, steps: &mut Vec<Step>) {
        match stmt {
            Stmt::FunctionDef(def) => {
                let header = |parts: &mut Parts| parts.function_header(def);
                self.definition(header, &def.name, &def.body, steps);
            }
            Stmt::ClassDef(class) => {
                let header = |parts: &mut Parts| parts.class_header(class);
                self.definition(header, &class.name, &class.body, steps);
            }
            Stmt::If(branch) => {
                self.expr(&branch.test, steps);
                steps.push(self.branch(branch));
            }
            Stmt::While(repeat) => steps.push(self.repeat_while(repeat)),
            Stmt::For(repeat) => {
                self.expr(&repeat.iter, steps);
                steps.push(self.repeat_for(repeat));
            }
            Stmt::Try(block) => steps.extend(self.attempt(block)),
            Stmt::With(with) => {
                for item in &with.items {
                    self.expr(&item.context_expr, steps);
                    if let Some(target) = &item.optional_vars {
                        self.expr(target, steps);
                    }
                }
                steps.extend(self.block(&with.body));
            }
            Stmt::Match(choice) => {
                self.expr(&choice.subject, steps);
                steps.push(self.choice(choice));
            }
            Stmt::Assert(assertion) => {
                self.expr(&assertion.test, steps);
                steps.push(Step::Assert {
                    test: self.test(&assertion.test),
                });
            }
            Stmt::Return(exit) => {
                if let Some(value) = &exit.value {
                    self.expr(value, steps);
                }
                if let Some(ob) = self.obligation(stmt.range(), ObligationKind::Exit) {
                    steps.push(Step::Return(ob));
                }
            }
            Stmt::Raise(exit) => {
                for raised in exit.exc.iter().chain(&exit.cause) {
                    self.expr(raised, steps);
                }
                steps.push(Step::Raise(self.listed(stmt.range(), ObligationKind::Exit)));
            }
            Stmt::Break(_) => {
                steps.push(Step::Break(self.listed(stmt.range(), ObligationKind::Exit)));
            }
            Stmt::Continue(_) => {
                steps.push(Step::Continue(
                    self.listed(stmt.range(), ObligationKind::Exit),
                ));
            }
            Stmt::Assign(assign) => {
                self.expr(&assign.value, steps);
                for target in &assign.targets {
                    self.expr(target, steps);
                }
            }
            Stmt::AnnAssign(assign) => {
                if let Some(value) = &assign.value {
                    self.expr(value, steps);
                }
                self.expr(&assign.target, steps);
            }
            Stmt::AugAssign(assign) => {
                self.expr(&assign.value, steps);
                self.expr(&assign.target, steps);
            }
            Stmt::Expr(statement) => self.expr(&statement.value, steps),
            Stmt::Delete(delete) => {
                for target in &delete.targets {
                    self.expr(target, steps);
                }
            }
            Stmt::TypeAlias(_)
            | Stmt::Import(_)
            | Stmt::ImportFrom(_)
            | Stmt::Global(_)
            | Stmt::Nonlocal(_)
            | Stmt::Pass(_)
            | Stmt::IpyEscapeCommand(_) => {}
        }
    }

    /// The step of an `if`, its `elif`s nested in its `else`; the steps of
    /// its test come before it.
    fn branch(&mut self, branch: &StmtIf) -> Step {
        let mut otherwise = Vec::new();
        for clause in branch.elif_else_clauses.iter().rev() {
            otherwise = match &clause.test {
                Some(test) => {
                    let mut arm = Vec::new();
                    self.expr(test, &mut arm);
                    arm.push(Step::If {
                        test: self.test(test),
                        then: self.block(&clause.body),
                        otherwise,
                    });
                    arm
                }
                None => self.block(&clause.body),
            };
        }
        Step::If {
            test: self.test(&branch.test),
            then: self.block(&branch.body),
            otherwise,
        }
    }

    /// The step of a `while`, the steps of its test in its head.
    fn repeat_while(&mut self, repeat: &StmtWhile) -> Step {
        let mut head = Vec::new();
        self.expr(&repeat.test, &mut head);
        Step::Loop {
            ob: self.listed(
                loop_header(repeat.range(), &repeat.test),
                ObligationKind::Loop,
            ),
            endless: matches!(&*repeat.test, Expr::BooleanLiteral(literal) if literal.value),
            head,
            body: self.block(&repeat.body),
            otherwise: self.block(&repeat.orelse),
        }
    }

    /// The step of a `for`, the steps of its target first in its body; the
    /// steps of its iterable come before it.
    fn repeat_for(&mut self, repeat: &StmtFor) -> Step {
        let mut body = Vec::new();
        self.expr(&repeat.target, &mut body);
        body.extend(self.block(&repeat.body));
        Step::Loop {
            ob: self.listed(
                loop_header(repeat.range(), &repeat.iter),
                ObligationKind::Loop,
            ),
            endless: false,
            head: Vec::new(),
            body,
            otherwise: self.block(&repeat.orelse),
        }
    }

    /// The step of a `try`, unless it holds no step and no handler.
    fn attempt(&mut self, block: &StmtTry) -> Option<Step> {
        let body = self.block(&block.body);
        let mut handlers = Vec::new();
        for handler in &block.handlers {
            let ExceptHandler::ExceptHandler(clause) = handler;
            handlers.push(Handler {
                ob: self.listed(handler_header(clause), ObligationKind::Handler),
                types: self.types(clause.type_.as_deref()),
                body: self.block(&clause.body),
            });
        }
        let otherwise = self.block(&block.orelse);
        let finally = self.block(&block.finalbody);
        let empty = [&body, &otherwise, &finally]
            .iter()
            .all(|steps| steps.is_empty());
        (!(handlers.is_empty() && empty)).then_some(Step::Try {
            body,
            handlers,
            otherwise,
            finally,
        })
    }

    /// The step of a `match`; the steps of its subject come before it.
    fn choice(&mut self, choice: &StmtMatch) -> Step {
        let cases = choice
            .cases
            .iter()
            .map(|case| {
                let mut body = Vec::new();
                if let Some(guard) = &case.guard {
                    self.expr(guard, &mut body);
                }
                body.extend(self.block(&case.body));
                Case {
                    ob: self.listed(case.pattern.range(), ObligationKind::Condition),
                    guard: case.guard.as_deref().map(|guard| self.test(guard)),
                    body,
                }
            })
            .collect();
        Step::Match { cases }
    }

    /// The steps of `expr`, in the order it runs them: each part before the
    /// whole, so a call's receiver and arguments before the call.
    fn expr(&mut self, expr: &Expr, steps: &mut Vec<Step>) {
        match expr {
            Expr::If(choice) => {
                self.expr(&choice.test, steps);
                let mut then = Vec::new();
                self.expr(&choice.body, &mut then);
                let mut otherwise = Vec::new();
                self.expr(&choice.orelse, &mut otherwise);
                steps.push(Step::If {
                    test: self.test(&choice.test),
                    then,
                    otherwise,
                });
                return;
            }
            Expr::ListComp(list) => {
                return self.comprehension(&list.generators, &[&list.elt], steps);
            }
            Expr::SetComp(set) => return self.comprehension(&set.generators, &[&set.elt], steps),
            Expr::Generator(generator) => {
                return self.comprehension(&generator.generators, &[&generator.elt], steps);
            }
            Expr::DictComp(dict) => {
                let elements: Vec<&Expr> = dict
                    .key
                    .iter()
                    .map(Box::as_ref)
                    .chain([&*dict.value])
                    .collect();
                return self.comprehension(&dict.generators, &elements, steps);
            }
            Expr::Lambda(lambda) => return self.expr(&lambda.body, steps),
            Expr::BoolOp(_)
            | Expr::Named(_)
            | Expr::BinOp(_)
            | Expr::UnaryOp(_)
            | Expr::Dict(_)
            | Expr::Set(_)
            | Expr::Await(_)
            | Expr::Yield(_)
            | Expr::YieldFrom(_)
            | Expr::Compare(_)
            | Expr::Call(_)
            | Expr::FString(_)
            | Expr::TString(_)
            | Expr::StringLiteral(_)
            | Expr::BytesLiteral(_)
            | Expr::NumberLiteral(_)
            | Expr::BooleanLiteral(_)
            | Expr::NoneLiteral(_)
            | Expr::EllipsisLiteral(_)
            | Expr::Attribute(_)
            | Expr::Subscript(_)
            | Expr::Starred(_)
            | Expr::Name(_)
            | Expr::List(_)
            | Expr::Tuple(_)
            | Expr::Slice(_)
            | Expr::IpyEscapeCommand(_) => {}
        }

        visitor::walk_expr(&mut Parts { walk: self, steps }, expr);
        if matches!(expr, Expr::Call(_) | Expr::Attribute(_)) {
            let at = (expr.start(), expr.end());
            if let Some(effects) = self.marks.effects.get(&at) {
                steps.extend(effects.iter().map(|effect| Step::Effect((*effect).clone())));
            } else if let Some(site) = self.marks.calls.get(&at) {
                steps.push(Step::Call((*site).clone()));
            }
        }
    }

    /// The steps of a comprehension: a loop per `for`, whose body holds its
    /// `if`s, each deciding the rest, and the next `for` or the elements.
    fn comprehension(
        &mut self,
        generators: &[Comprehension],
        elements: &[&Expr],
        steps: &mut Vec<Step>,
    ) {
        let Some((first, rest)) = generators.split_first() else {
            for element in elements {
                self.expr(element, steps);
            }
            return;
        };
        self.expr(&first.iter, steps);
        let mut decided = Vec::new();
        self.comprehension(rest, elements, &mut decided);
        for test in first.ifs.iter().rev() {
            let mut arm = Vec::new();
            self.expr(test, &mut arm);
            arm.push(Step::If {
                test: self.test(test),
                then: decided,
                otherwise: Vec::new(),
            });
            decided = arm;
        }
        steps.push(Step::Loop {
            ob: self.listed(
                loop_header(first.range(), &first.iter),
                ObligationKind::Loop,
            ),
            endless: false,
            head: Vec::new(),
            body: decided,
            otherwise: Vec::new(),
        });
    }
}

/// Routes each part of an expression back to [`Walk::expr`].
struct Parts<'w, 'm, 'a> {
    walk: &'w mut Walk<'m, 'a>,
    steps: &'w mut Vec<Step>,
}

impl<'e> Parts<'_, '_, '_> {
    /// Routes a `def`'s decorators, type parameters, parameters and return
    /// annotation.
    fn function_header(&mut self, def: &'e StmtFunctionDef) {
        self.decorated(&def.decorator_list, def.type_params.as_deref());
        self.visit_parameters(&def.parameters);
        if let Some(returns) = &def.returns {
            self.visit_annotation(returns);
        }
    }

    /// Routes a `class`'s decorators, type parameters and arguments.
    fn class_header(&mut self, class: &'e StmtClassDef) {
        self.decorated(&class.decorator_list, class.type_params.as_deref());
        if let Some(arguments) = &class.arguments {
            self.visit_arguments(arguments);
        }
    }

    fn decorated(&mut self, decorators: &'e [Decorator], type_params: Option<&'e TypeParams>) {
        for decorator in decorators {
            self.visit_decorator(decorator);
        }
        if let Some(params) = type_params {
            self.visit_type_params(params);
        }
    }
}

impl<'e> Visitor<'e> for Parts<'_, '_, '_> {
    fn visit_expr(&mut self, expr: &'e Expr) {
        self.walk.expr(expr, self.steps);
    }
}

#[cfg(test)]
mod tests;
