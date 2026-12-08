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
fn a_lock_is_a_keyword_given_a_value_or_a_member_the_chain_calls() {
    let locked = |selector: &str, text: &str| {
        let expr = parse_expression(text).unwrap().into_expr();
        let call = expr.as_call_expr().unwrap();
        locks(&selector.parse().unwrap(), call, text)
    };
    let kw = "kw:with_for_update";
    assert!(locked(kw, "s.get(R, 1, with_for_update=True)"));
    assert!(locked(kw, "s.get(R, 1, with_for_update=flag)"));
    assert!(!locked(kw, "s.get(R, 1, with_for_update=False)"));
    assert!(!locked(kw, "s.get(R, 1, with_for_update=None)"));
    assert!(!locked(kw, "s.get(R, 1)"));
    let chain = "chain:with_for_update";
    assert!(locked(
        chain,
        "s.query(R).with_for_update().filter(x).all()"
    ));
    assert!(!locked(chain, "s.query(R).filter(x).all()"));
    assert!(
        !locked(chain, "with_for_update()"),
        "the call itself is no link of its chain"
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
