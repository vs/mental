use std::collections::BTreeMap;

use ruff_python_parser::parse_expression;

use super::*;
use crate::python::facts::Rules;

#[test]
fn an_effect_carries_its_sites_slug() {
    let unit = Id::parse("app/unit:app").unwrap();
    let site = Id::parse("app/unit:app/site:app-main-callee-s-commit-0").unwrap();
    assert_eq!(
        effect_id(&unit, &site).as_str(),
        "app/unit:app/effect:app-main-callee-s-commit-0"
    );
}

#[test]
fn a_write_writes_literals_and_members_or_nothing_known() {
    let unit = Id::parse("app/unit:app").unwrap();
    let rules = Rules::new(&[]);
    let nothing = |_| BTreeSet::new();
    let lookup = Lookup::new(&[], &[]);
    let written = |text: &str| {
        let expr = parse_expression(text).unwrap().into_expr();
        let context = Context {
            unit: &unit,
            text,
            rules: &rules,
            sites: BTreeMap::new(),
            declared: &nothing,
            typed: &nothing,
        };
        values(&context, &lookup, &expr).map(|values| {
            values
                .into_iter()
                .map(|value| match value {
                    Written::Literal(text) => text,
                    Written::Member(at) => at.name,
                })
                .collect::<Vec<_>>()
        })
    };
    assert_eq!(written("3"), Some(vec!["3".to_owned()]));
    assert_eq!(
        written("None if flag else \"x\""),
        Some(vec!["\"x\"".to_owned(), "None".to_owned()])
    );
    assert_eq!(
        written("1 if flag else other"),
        None,
        "one value is unknown"
    );
    assert_eq!(written("other if flag else 1"), None);
    assert_eq!(written("Status.DONE"), None, "ty finds no member here");
}
