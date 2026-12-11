use mental_model::{Kind, jsonl, slugify};
use ruff_python_ast::PySourceType;

use super::*;
use crate::python::facts::Syntax;
use crate::python::obligations::obligations;

fn id(kind: Kind, words: &str) -> Id {
    let unit = Id::parse("u/unit:u").unwrap();
    unit.child(kind, &slugify(words).unwrap())
}

/// The flows of `source` in module `m`, one per line, an inner scope's
/// before its outer one's: the scope, then its
/// steps as JSON with each ID's unit left out. A call of `e_<name>()` is an
/// effect, one of `own_<name>()` a call of the repository, and an `except`
/// type is a handler-type site.
#[track_caller]
fn check(source: &str) -> String {
    let parsed = ruff_python_parser::parse_unchecked_source(source, PySourceType::Python);
    assert_eq!(parsed.errors(), []);
    let body = &parsed.syntax().body;
    let listed = obligations("m", source, body);
    let ids: Vec<Id> = listed
        .iter()
        .map(|listed| {
            id(
                Kind::Obligation,
                &format!("{} {}", listed.kind.as_str(), listed.words),
            )
        })
        .collect();
    let syntax = Syntax::of("m", body);
    let mut effects: Vec<(At, Id)> = Vec::new();
    let mut calls: Vec<(At, Id)> = Vec::new();
    for (call, _) in &syntax.calls {
        let at = (call.start(), call.end());
        let name = call.func.as_name_expr().map(|name| name.id.as_str());
        if let Some(effect) = name.and_then(|name| name.strip_prefix("e_")) {
            effects.push((at, id(Kind::Effect, effect)));
        } else if let Some(callee) = name.and_then(|name| name.strip_prefix("own_")) {
            calls.push((at, id(Kind::Site, callee)));
        }
    }
    let mut handler_types: Vec<(At, Id)> = Vec::new();
    for stmt in body.iter().filter_map(|stmt| stmt.as_function_def_stmt()) {
        for inner in &stmt.body {
            if let Stmt::Try(block) = inner {
                for ExceptHandler::ExceptHandler(clause) in &block.handlers {
                    if let Some(caught) = clause.type_.as_deref() {
                        let words = format!("type {}", &source[caught.range()]);
                        handler_types
                            .push(((caught.start(), caught.end()), id(Kind::Site, &words)));
                    }
                }
            }
        }
    }
    let marks = Marks {
        obligations: listed
            .iter()
            .zip(&ids)
            .map(|(listed, id)| ((listed.range.start(), listed.range.end(), listed.kind), id))
            .collect(),
        effects: effects.iter().map(|(at, id)| (*at, vec![id])).collect(),
        calls: calls.iter().map(|(at, id)| (*at, id)).collect(),
        handler_types: handler_types.iter().map(|(at, id)| (*at, id)).collect(),
    };
    flows("m", body, &marks)
        .iter()
        .map(|flow| {
            let steps = jsonl::write(std::slice::from_ref(&flow.steps));
            let line = crate::anchor::lines(source, flow.range.into());
            let [first, _]: [u32; 2] = line.into();
            let scope = format!("{}.{}", flow.within.module, flow.within.name);
            format!(
                "{} @{first} {}",
                scope.trim_end_matches('.'),
                steps.trim_end()
            )
            .replace("u/unit:u/", "")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn a_flow_nests_steps_as_the_code_does() {
    let source = "\
@decorate
def f(a, b):
    x = e_get()
    while True:
        if a:
            break
        for y in e_list():
            own_g(y)
    try:
        e_put(x)
    except E:
        if b:
            raise
        return 1
    with e_open() as s:
        s.v = e_put(1 if a else e_clock())
";
    assert_eq!(
        check(source),
        concat!(
            r#"m.f @2 [{"effect":"effect:get"},"#,
            r#"{"loop":{"ob":"ob:loop-while-true","endless":true,"body":["#,
            r#"{"if":{"test":{"ob":"ob:condition-a"},"then":[{"break":"ob:exit-break"}]}},"#,
            r#"{"effect":"effect:list"},"#,
            r#"{"loop":{"ob":"ob:loop-for-y-in-e-list","body":[{"call":"site:g"}]}}]}},"#,
            r#"{"try":{"body":[{"effect":"effect:put"}],"#,
            r#""handlers":[{"ob":"ob:handler-e","types":["site:type-e"],"body":["#,
            r#"{"if":{"test":{"ob":"ob:condition-b"},"then":[{"raise":"ob:exit-raise"}]}},"#,
            r#"{"return":"ob:exit-return"}]}]}},"#,
            r#"{"effect":"effect:open"},"#,
            r#"{"if":{"test":{"ob":"ob:condition-a"},"else":[{"effect":"effect:clock"}]}},"#,
            r#"{"effect":"effect:put"}]"#,
        )
    );
}

/// Only the literal `True` makes a loop endless: a `while` on any other
/// test, `1` and `False` included, may take no turn.
#[test]
fn only_a_while_on_the_literal_true_is_endless() {
    assert_eq!(
        check(concat!(
            "def f():\n    while 1:\n        e_put()\n    while False:\n        e_put()\n",
            "    while e_more():\n        e_put()\n",
        )),
        concat!(
            r#"m.f @1 [{"loop":{"ob":"ob:loop-while-1","body":[{"effect":"effect:put"}]}},"#,
            r#"{"loop":{"ob":"ob:loop-while-false","body":[{"effect":"effect:put"}]}},"#,
            r#"{"loop":{"ob":"ob:loop-while-e-more","head":[{"effect":"effect:more"}],"#,
            r#""body":[{"effect":"effect:put"}]}}]"#,
        )
    );
}

#[test]
fn an_and_of_two_tests_keeps_its_operands_in_order() {
    assert_eq!(
        check("def f(a, b, c):\n    if b and (a or c):\n        e_put()\n    assert c\n"),
        concat!(
            r#"m.f @1 [{"if":{"test":{"and":[{"ob":"ob:condition-b"},"#,
            r#"{"or":[{"ob":"ob:condition-a"},{"ob":"ob:condition-c"}]}]},"#,
            r#""then":[{"effect":"effect:put"}]}},"#,
            r#"{"assert":{"test":{"ob":"ob:condition-c"}}}]"#,
        )
    );
}

#[test]
fn a_function_with_no_effect_obligation_or_call_has_no_flow() {
    assert_eq!(
        check("def f(a):\n    b = a + 1\n    return b\n\ndef g():\n    e_put()\n"),
        r#"m.g @5 [{"effect":"effect:put"}]"#
    );
}

/// A dict comprehension's element is its key, then its value.
#[test]
fn a_comprehension_is_a_loop_whose_ifs_decide_its_element() {
    assert_eq!(
        check("xs = [e_put(x) for x in e_list() if x]\n"),
        concat!(
            r#"m @1 [{"effect":"effect:list"},"#,
            r#"{"loop":{"ob":"ob:loop-for-x-in-e-list","body":["#,
            r#"{"if":{"test":{"ob":"ob:condition-x"},"then":[{"effect":"effect:put"}]}}]}}]"#,
        )
    );
    assert_eq!(
        check("xs = {e_key(k): e_put(v) for k, v in e_list()}\n"),
        concat!(
            r#"m @1 [{"effect":"effect:list"},"#,
            r#"{"loop":{"ob":"ob:loop-for-k-v-in-e-list","body":["#,
            r#"{"effect":"effect:key"},{"effect":"effect:put"}]}}]"#,
        )
    );
}

/// A `with` runs each item's context, then what its `as` target evaluates,
/// then its body.
#[test]
fn a_with_runs_its_items_then_its_body() {
    assert_eq!(
        check("def f(o):\n    with e_lock(), e_open() as o[e_key()]:\n        e_put()\n"),
        concat!(
            r#"m.f @1 [{"effect":"effect:lock"},{"effect":"effect:open"},"#,
            r#"{"effect":"effect:key"},{"effect":"effect:put"}]"#,
        )
    );
}

#[test]
fn an_elif_is_an_if_in_else_and_a_nested_def_has_its_own_flow() {
    assert_eq!(
        check(
            "def f(a, b):\n    if a:\n        e_one()\n    elif e_check(b):\n        e_two()\n    \
             else:\n        def g():\n            e_three()\n        return\n    e_four()\n"
        ),
        concat!(
            r#"m.f.g @7 [{"effect":"effect:three"}]"#,
            "\n",
            r#"m.f @1 [{"if":{"test":{"ob":"ob:condition-a"},"then":[{"effect":"effect:one"}],"#,
            r#""else":[{"effect":"effect:check"},"#,
            r#"{"if":{"test":{"ob":"ob:condition-e-check-b"},"then":[{"effect":"effect:two"}],"#,
            r#""else":[{"return":"ob:exit-return"}]}}]}},{"effect":"effect:four"}]"#,
        )
    );
}

#[test]
fn a_match_lists_each_case_with_its_guard() {
    assert_eq!(
        check(
            "def f(a):\n    match a:\n        case 1 if e_check():\n            e_one()\n        \
             case _:\n            continue\n"
        ),
        concat!(
            r#"m.f @1 [{"match":{"cases":[{"ob":"ob:condition-1","guard":{"ob":"ob:condition-e-check"},"#,
            r#""body":[{"effect":"effect:check"},{"effect":"effect:one"}]},"#,
            r#"{"ob":"ob:condition","body":[{"continue":"ob:exit-continue"}]}]}}]"#,
        )
    );
}

#[test]
fn a_header_s_tests_are_in_the_scope_around_it() {
    let source = "\
@e_task(bound=1 if a else 2)
def build(limit=3 if b else 4) -> e_kind() if c else None:
    e_send()

class Job(e_base() if d else object, meta=e_meta() if f else type):
    pass
";
    assert_eq!(
        check(source),
        concat!(
            r#"m.build @2 [{"effect":"effect:send"}]"#,
            "\n",
            r#"m @1 [{"if":{"test":{"ob":"ob:condition-a"}}},{"effect":"effect:task"},"#,
            r#"{"if":{"test":{"ob":"ob:condition-b"}}},"#,
            r#"{"if":{"test":{"ob":"ob:condition-c"},"then":[{"effect":"effect:kind"}]}},"#,
            r#"{"if":{"test":{"ob":"ob:condition-d"},"then":[{"effect":"effect:base"}]}},"#,
            r#"{"if":{"test":{"ob":"ob:condition-f"},"then":[{"effect":"effect:meta"}]}}]"#,
        )
    );
    let parsed = ruff_python_parser::parse_unchecked_source(source, PySourceType::Python);
    let scopes: Vec<String> = obligations("m", source, &parsed.syntax().body)
        .iter()
        .map(|listed| format!("{} in {:?}", listed.words, listed.within.name))
        .collect();
    assert_eq!(
        scopes,
        [
            r#"a in """#,
            r#"b in """#,
            r#"c in """#,
            r#"d in """#,
            r#"f in """#
        ]
    );
}

#[test]
fn a_try_with_no_step_is_no_step() {
    assert_eq!(
        check("def f():\n    try:\n        pass\n    finally:\n        pass\n    e_one()\n"),
        r#"m.f @1 [{"effect":"effect:one"}]"#
    );
}
