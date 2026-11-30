use super::*;

/// The obligations of `source` in module `m`, one per line: kind, scope,
/// words, and the lines its anchor covers.
#[track_caller]
fn check(source: &str) -> String {
    let parsed =
        ruff_python_parser::parse_unchecked_source(source, ruff_python_ast::PySourceType::Python);
    assert_eq!(parsed.errors(), []);
    obligations("m", source, &parsed.syntax().body)
        .iter()
        .map(|listed| {
            let lines = crate::anchor::lines(source, listed.range.into());
            let [first, last]: [u32; 2] = lines.into();
            let scope = [listed.within.module.as_str(), listed.within.name.as_str()]
                .join(".")
                .trim_end_matches('.')
                .to_owned();
            let span = if first == last {
                format!("{first}")
            } else {
                format!("{first}-{last}")
            };
            format!("{} {scope} {} @{span}", listed.kind.as_str(), listed.words)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn each_operand_of_and_and_or_is_one_condition() {
    assert_eq!(
        check("def f(a, b, c):\n    if a and (b or not c):\n        g()\n"),
        "condition m.f a @2\ncondition m.f b @2\ncondition m.f not c @2"
    );
}

#[test]
fn an_elif_is_a_condition_and_an_else_is_not() {
    assert_eq!(
        check(
            "def f(a):\n    if a > 1:\n        g()\n    elif a < 0:\n        h()\n    else:\n        k()\n"
        ),
        "condition m.f a > 1 @2\ncondition m.f a < 0 @4"
    );
}

#[test]
fn a_conditional_expression_and_an_assert_are_conditions() {
    assert_eq!(
        check("def f(a):\n    assert a\n    return 1 if a.ok else 2\n"),
        "condition m.f a @2\ncondition m.f a.ok @3"
    );
}

#[test]
fn a_loop_is_named_by_its_header_alone() {
    assert_eq!(
        check("def f(xs):\n    for x in xs:\n        g(x)\n    while True:\n        g()\n"),
        "loop m.f for x in xs @2\nloop m.f while True @4"
    );
}

#[test]
fn a_comprehension_has_a_loop_per_for_and_a_condition_per_if() {
    assert_eq!(
        check("def f(xs):\n    return [y for x in xs if x for y in x]\n"),
        "loop m.f for x in xs @2\ncondition m.f x @2\nloop m.f for y in x @2"
    );
}

#[test]
fn a_handler_is_named_by_its_types() {
    assert_eq!(
        check(
            "def f():\n    try:\n        g()\n    except (KeyError, ValueError) as e:\n        h()\n    except:\n        k()\n"
        ),
        "handler m.f (KeyError, ValueError) @4\nhandler m.f  @6"
    );
}

#[test]
fn a_return_before_the_end_is_an_exit_and_one_at_the_end_is_not() {
    assert_eq!(
        check("def f(a):\n    if a:\n        return 1\n    with g():\n        return 2\n"),
        "condition m.f a @2\nexit m.f return @3"
    );
}

#[test]
fn a_return_in_a_loop_is_never_at_the_end() {
    assert_eq!(
        check("def f(xs):\n    for x in xs:\n        return x\n"),
        "loop m.f for x in xs @2\nexit m.f return @3"
    );
}

#[test]
fn a_return_in_a_try_body_is_at_the_end_only_with_no_else() {
    assert_eq!(
        check("def f():\n    try:\n        return g()\n    except E:\n        return 1\n"),
        "handler m.f E @4"
    );
    assert_eq!(
        check(
            "def f():\n    try:\n        return g()\n    except E:\n        pass\n    else:\n        return 2\n"
        ),
        "exit m.f return @3\nhandler m.f E @4"
    );
}

#[test]
fn a_return_after_a_loop_else_is_at_the_end() {
    assert_eq!(
        check("def f(xs):\n    while xs:\n        break\n    else:\n        return 1\n"),
        "loop m.f while xs @2\nexit m.f break @3"
    );
}

#[test]
fn raise_break_and_continue_are_always_exits() {
    assert_eq!(
        check(
            "def f(xs):\n    for x in xs:\n        if x:\n            continue\n        break\n    raise E()\n"
        ),
        "loop m.f for x in xs @2\ncondition m.f x @3\nexit m.f continue @4\nexit m.f break @5\nexit m.f raise @6"
    );
}

#[test]
fn a_match_case_is_a_condition_and_so_are_its_guards() {
    assert_eq!(
        check(
            "def f(v):\n    match v:\n        case 1 | 2 if v and ok:\n            return 0\n        case _:\n            pass\n"
        ),
        "condition m.f 1 | 2 @3\ncondition m.f v @3\ncondition m.f ok @3\ncondition m.f _ @5"
    );
}

#[test]
fn an_obligation_belongs_to_the_innermost_scope() {
    assert_eq!(
        check(
            "if DEBUG:\n    pass\nclass C:\n    def m(self, x):\n        def inner():\n            if x:\n                pass\n"
        ),
        "condition m DEBUG @1\ncondition m.C.m.inner x @6"
    );
}

#[test]
fn a_condition_inside_a_test_and_a_decorator_is_found() {
    assert_eq!(
        check("@d(1 if a else 2)\ndef f():\n    if (b if c else e):\n        pass\n"),
        "condition m.f a @1\ncondition m.f b if c else e @3\ncondition m.f c @3"
    );
}

#[test]
fn a_header_over_several_lines_ends_with_its_iterable() {
    assert_eq!(
        check("def f(xs):\n    for x in (\n        xs\n    ):\n        pass\n"),
        "loop m.f for x in (\n        xs @2-3"
    );
}

#[test]
fn set_and_dict_comprehensions_have_loops_and_conditions() {
    assert_eq!(
        check("def f(xs, ks):\n    a = {x for x in xs}\n    return {k: 1 for k in ks if k}\n"),
        "loop m.f for x in xs @2\nloop m.f for k in ks @3\ncondition m.f k @3"
    );
}

#[test]
fn a_condition_in_an_annotation_or_a_type_parameter_is_found() {
    assert_eq!(
        check(
            "def f[T = (int if FAST else str)]() -> (A if B else C):\n    pass\nclass K[U = (D if E else F)]:\n    pass\n"
        ),
        "condition m.f FAST @1\ncondition m.f B @1\ncondition m.K E @3"
    );
}

#[test]
fn a_return_in_a_finally_or_a_for_else_at_the_end_is_the_end() {
    assert_eq!(
        check("def f(xs):\n    try:\n        g()\n    finally:\n        return 1\n"),
        ""
    );
    assert_eq!(
        check("def f(xs):\n    for x in xs:\n        pass\n    else:\n        return 1\n"),
        "loop m.f for x in xs @2"
    );
    assert_eq!(
        check("def f(xs):\n    for x in xs:\n        pass\n    else:\n        return 1\n    g()\n"),
        "loop m.f for x in xs @2\nexit m.f return @5"
    );
}
