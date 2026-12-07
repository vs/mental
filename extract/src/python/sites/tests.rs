use super::*;

/// The sites of `source` in module `m`, one per line: kind, scope, name.
#[track_caller]
fn check(source: &str) -> String {
    let parsed =
        ruff_python_parser::parse_unchecked_source(source, ruff_python_ast::PySourceType::Python);
    assert_eq!(parsed.errors(), []);
    sites("m", &parsed.syntax().body)
        .iter()
        .map(|site| {
            let within = &site.within;
            let scope = if within.name.is_empty() {
                within.module.clone()
            } else {
                format!("{}.{}", within.module, within.name)
            };
            format!("{} {scope} {}", site.kind.as_str(), site.name)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn a_name_keeps_calls_and_subscripts_as_marks() {
    assert_eq!(
        check("a.b().c[0].d()\n"),
        "callee m a.b().c[].d\ncallee m a.b"
    );
}

#[test]
fn a_name_drops_what_is_not_a_name() {
    assert_eq!(
        check("', '.join(rows)\n(f or g)()\n"),
        "callee m .join\nescape m rows\ncallee m "
    );
}

#[test]
fn an_imported_name_follows_its_module() {
    assert_eq!(
        check("from . import x\nfrom ..p import y\nimport a.b\n"),
        "import m .x\nimport m p.y\nimport m a.b"
    );
}

#[test]
fn a_header_belongs_to_its_def_or_class() {
    assert_eq!(
        check("@d(e())\ndef f(x=g()):\n    pass\nclass C(B, k=h()):\n    pass\n"),
        "decorator m.f d\ncallee m.f e\ncallee m.f g\nbase-class m.C B\ncallee m.C h"
    );
}

#[test]
fn each_name_or_attribute_handed_to_a_call_is_an_escape_candidate() {
    assert_eq!(
        check("f(a, b.c, d(), key=e, other=1)\n"),
        "callee m f\nescape m a\nescape m b.c\nescape m e\ncallee m d"
    );
}

#[test]
fn a_subscripted_callee_is_asked_at_what_is_subscripted() {
    let source = "Repo[A]()\nm.Repo[A]()\nmake()[0]()\n@table[0](1)\ndef f():\n    pass\n";
    let parsed =
        ruff_python_parser::parse_unchecked_source(source, ruff_python_ast::PySourceType::Python);
    let asked: Vec<(String, Option<&str>, Option<&str>)> = sites("m", &parsed.syntax().body)
        .iter()
        .filter(|site| site.name.ends_with("[]"))
        .map(|site| {
            let rest = |at: TextSize| &source[usize::from(at)..][..4];
            (
                format!("{} {}", site.kind.as_str(), site.name),
                site.ask.map(rest),
                site.binding.map(rest),
            )
        })
        .collect();
    assert_eq!(
        asked,
        [
            ("callee Repo[]".to_owned(), Some("Repo"), Some("Repo")),
            ("callee m.Repo[]".to_owned(), Some("Repo"), Some("m.Re")),
            ("callee make()[]".to_owned(), None, None),
            ("decorator table[]".to_owned(), Some("tabl"), Some("tabl")),
        ]
    );
}
