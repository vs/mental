use mental_model::When;
use ruff_python_parser::parse_expression;

use super::*;

#[test]
fn a_rule_holds_when_its_selector_gives_the_value_it_names() {
    let text = "make(\"s3\", bound=True)";
    let call = parse_expression(text).unwrap().into_expr();
    let place = Place::Call(call.as_call_expr().unwrap());
    let when = |from: &str, equals: Option<&str>| When {
        from: from.parse().unwrap(),
        equals: equals.map(str::to_owned),
    };
    assert!(holds(None, &place, text), "a rule with no condition holds");
    assert!(holds(Some(&when("arg:0", Some("s3"))), &place, text));
    assert!(holds(Some(&when("kw:bound", Some("True"))), &place, text));
    assert!(holds(Some(&when("kw:bound", None)), &place, text));
    assert!(!holds(Some(&when("arg:0", Some("sqs"))), &place, text));
    assert!(!holds(Some(&when("kw:missing", None)), &place, text));
}

#[test]
fn a_definition_given_two_values_has_none() {
    let at = Definition {
        module: "m".to_owned(),
        name: "f".to_owned(),
    };
    let mut map = BTreeMap::new();
    once(&mut map, &at, 1);
    assert_eq!(map.get(&at), Some(&Some(1)));
    once(&mut map, &at, 2);
    once(&mut map, &at, 3);
    assert_eq!(map.get(&at), Some(&None));
}
