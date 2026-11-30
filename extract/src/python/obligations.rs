//! One file's syntax tree to its obligations: what a summary of each
//! function must mention. Each is listed with the scope that holds it, the
//! text its ID is made of, and the span its anchor covers.

use mental_model::{Definition, ObligationKind};
use ruff_python_ast::visitor::{self, Visitor};
use ruff_python_ast::{Comprehension, Decorator, ExceptHandler, Expr, MatchCase, Stmt, TypeParams};
use ruff_text_size::{Ranged, TextLen, TextRange};

/// An obligation before it has an ID.
pub(super) struct Listed {
    pub(super) kind: ObligationKind,
    /// The innermost module, class or function that holds it.
    pub(super) within: Definition,
    /// The words of its ID after the scope and the kind: a condition's
    /// operand, a loop's header, a handler's types, an exit's keyword.
    pub(super) words: String,
    /// What its anchor covers: the operand, the loop's or handler's header,
    /// the exit statement.
    pub(super) range: TextRange,
}

pub(super) fn obligations(module: &str, text: &str, body: &[Stmt]) -> Vec<Listed> {
    let mut walk = Walk {
        text,
        scope: vec![module.to_owned()],
        listed: Vec::new(),
        at_end: false,
    };
    walk.block(body, false);
    walk.listed
}

struct Walk<'t> {
    text: &'t str,
    scope: Vec<String>,
    listed: Vec<Listed>,
    /// Whether the statement walked is the last one its function runs, so
    /// a `return` there is the end and no early exit.
    at_end: bool,
}

impl Walk<'_> {
    /// Walks `body`, whose last statement is at the end when `at_end` is.
    fn block(&mut self, body: &[Stmt], at_end: bool) {
        for (index, stmt) in body.iter().enumerate() {
            self.at_end = at_end && index + 1 == body.len();
            self.visit_stmt(stmt);
        }
    }

    fn list(&mut self, kind: ObligationKind, words: &str, range: TextRange) {
        self.listed.push(Listed {
            kind,
            within: Definition {
                module: self.scope[0].clone(),
                name: self.scope[1..].join("."),
            },
            words: words.to_owned(),
            range,
        });
    }

    /// Lists each operand of the condition `test`: the operands of `and` and
    /// `or`, at any depth, each as written.
    fn condition(&mut self, test: &Expr) {
        if let Expr::BoolOp(operation) = test {
            for operand in &operation.values {
                self.condition(operand);
            }
        } else {
            self.list(
                ObligationKind::Condition,
                &self.text[test.range()],
                test.range(),
            );
        }
    }

    /// Lists a loop by its header, from its keyword to the end of `last`.
    fn header(&mut self, start: TextRange, last: &Expr) {
        let header = TextRange::new(start.start(), last.end());
        self.list(ObligationKind::Loop, &self.text[header], header);
    }

    /// Lists the loops of a comprehension and the conditions of its `if`s.
    fn loops(&mut self, generators: &[Comprehension]) {
        for generator in generators {
            self.header(generator.range(), &generator.iter);
            for test in &generator.ifs {
                self.condition(test);
            }
        }
    }

    /// Lists an `except` clause by its types, anchored on its header, and
    /// walks its body.
    fn handler(&mut self, handler: &ExceptHandler, at_end: bool) {
        let ExceptHandler::ExceptHandler(clause) = handler;
        let caught = clause.type_.as_deref();
        let words = caught.map_or("", |caught| &self.text[caught.range()]);
        let end = caught.map_or(clause.start() + "except".text_len(), Ranged::end);
        self.list(
            ObligationKind::Handler,
            words,
            TextRange::new(clause.start(), end),
        );
        if let Some(caught) = caught {
            self.visit_expr(caught);
        }
        self.block(&clause.body, at_end);
    }

    /// Lists a `case` by its pattern and the operands of its guard, and
    /// walks its body.
    fn case(&mut self, case: &MatchCase, at_end: bool) {
        let pattern = case.pattern.range();
        self.list(ObligationKind::Condition, &self.text[pattern], pattern);
        if let Some(guard) = &case.guard {
            self.condition(guard);
            self.visit_expr(guard);
        }
        self.block(&case.body, at_end);
    }

    fn exit(&mut self, keyword: &str, stmt: &Stmt) {
        self.list(ObligationKind::Exit, keyword, stmt.range());
    }

    /// Walks a `def` or `class` in its own scope: its decorators and type
    /// parameters, then the rest of its header, then its body.
    fn definition(
        &mut self,
        name: &str,
        decorators: &[Decorator],
        type_params: Option<&TypeParams>,
        header: impl FnOnce(&mut Self),
        body: (&[Stmt], bool),
    ) {
        self.scope.push(name.to_owned());
        for decorator in decorators {
            self.visit_decorator(decorator);
        }
        if let Some(params) = type_params {
            self.visit_type_params(params);
        }
        header(self);
        self.block(body.0, body.1);
        self.scope.pop();
    }
}

impl<'a> Visitor<'a> for Walk<'_> {
    fn visit_stmt(&mut self, stmt: &'a Stmt) {
        let at_end = self.at_end;
        match stmt {
            Stmt::FunctionDef(def) => self.definition(
                &def.name,
                &def.decorator_list,
                def.type_params.as_deref(),
                |walk| {
                    walk.visit_parameters(&def.parameters);
                    if let Some(returns) = &def.returns {
                        walk.visit_annotation(returns);
                    }
                },
                (&def.body, true),
            ),
            Stmt::ClassDef(class) => self.definition(
                &class.name,
                &class.decorator_list,
                class.type_params.as_deref(),
                |walk| {
                    if let Some(arguments) = &class.arguments {
                        walk.visit_arguments(arguments);
                    }
                },
                (&class.body, false),
            ),
            Stmt::If(branch) => {
                self.condition(&branch.test);
                self.visit_expr(&branch.test);
                self.block(&branch.body, at_end);
                for clause in &branch.elif_else_clauses {
                    if let Some(test) = &clause.test {
                        self.condition(test);
                        self.visit_expr(test);
                    }
                    self.block(&clause.body, at_end);
                }
            }
            Stmt::While(repeat) => {
                self.header(repeat.range(), &repeat.test);
                self.visit_expr(&repeat.test);
                self.block(&repeat.body, false);
                self.block(&repeat.orelse, at_end);
            }
            Stmt::For(repeat) => {
                self.header(repeat.range(), &repeat.iter);
                self.visit_expr(&repeat.target);
                self.visit_expr(&repeat.iter);
                self.block(&repeat.body, false);
                self.block(&repeat.orelse, at_end);
            }
            Stmt::Try(block) => {
                self.block(&block.body, at_end && block.orelse.is_empty());
                for handler in &block.handlers {
                    self.handler(handler, at_end);
                }
                self.block(&block.orelse, at_end);
                self.block(&block.finalbody, at_end);
            }
            Stmt::With(with) => {
                for item in &with.items {
                    self.visit_with_item(item);
                }
                self.block(&with.body, at_end);
            }
            Stmt::Match(choice) => {
                self.visit_expr(&choice.subject);
                for case in &choice.cases {
                    self.case(case, at_end);
                }
            }
            Stmt::Assert(assertion) => {
                self.condition(&assertion.test);
                visitor::walk_stmt(self, stmt);
            }
            Stmt::Return(_) => {
                if !at_end {
                    self.exit("return", stmt);
                }
                visitor::walk_stmt(self, stmt);
            }
            Stmt::Raise(_) => {
                self.exit("raise", stmt);
                visitor::walk_stmt(self, stmt);
            }
            Stmt::Break(_) => self.exit("break", stmt),
            Stmt::Continue(_) => self.exit("continue", stmt),
            Stmt::Delete(_)
            | Stmt::TypeAlias(_)
            | Stmt::Assign(_)
            | Stmt::AugAssign(_)
            | Stmt::AnnAssign(_)
            | Stmt::Import(_)
            | Stmt::ImportFrom(_)
            | Stmt::Global(_)
            | Stmt::Nonlocal(_)
            | Stmt::Expr(_)
            | Stmt::Pass(_)
            | Stmt::IpyEscapeCommand(_) => visitor::walk_stmt(self, stmt),
        }
    }

    fn visit_expr(&mut self, expr: &'a Expr) {
        match expr {
            Expr::If(choice) => self.condition(&choice.test),
            Expr::ListComp(list) => self.loops(&list.generators),
            Expr::SetComp(set) => self.loops(&set.generators),
            Expr::DictComp(dict) => self.loops(&dict.generators),
            Expr::Generator(generator) => self.loops(&generator.generators),
            Expr::BoolOp(_)
            | Expr::Named(_)
            | Expr::BinOp(_)
            | Expr::UnaryOp(_)
            | Expr::Lambda(_)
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
        visitor::walk_expr(self, expr);
    }
}

#[cfg(test)]
mod tests;
