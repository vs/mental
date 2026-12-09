use proptest::prelude::*;

use super::*;

const A: &str = "reports/api/pred:range-too-large";
const B: &str = "reports/api/pred:key-seen";
const C: &str = "reports/worker/pred:upload-raises-clienterror";
const D: &str = "reports/worker/pred:report-is-none";

fn pred(text: &str) -> Guard {
    Guard::Pred(Id::parse(text).unwrap())
}

fn not(guard: Guard) -> Guard {
    Guard::Not(Box::new(guard))
}

/// Parses `text`, which must be canonical, directly and through serde,
/// checks that both agree and print back to the same bytes, and returns the
/// guard.
#[track_caller]
fn round_trip(text: &str) -> Guard {
    let guard: Guard = text.parse().unwrap();
    assert_eq!(guard.to_string(), text);
    let json = serde_json::to_string(text).unwrap();
    assert_eq!(serde_json::from_str::<Guard>(&json).unwrap(), guard);
    assert_eq!(serde_json::to_string(&guard).unwrap(), json);
    guard
}

/// The error of parsing `text`, which serde must give with the same message.
#[track_caller]
fn error(text: &str) -> GuardError {
    let error = text.parse::<Guard>().unwrap_err();
    let json = serde_json::to_string(text).unwrap();
    let through_serde = serde_json::from_str::<Guard>(&json).unwrap_err();
    assert_eq!(through_serde.to_string(), error.to_string());
    error
}

#[test]
fn f3_the_glossary_example_round_trips() {
    let glossary = include_str!("../../../docs/glossary.md");
    let (_, after) = glossary
        .split_once("the stored form uses full IDs: `")
        .expect("the glossary's Guard entry gives the stored form of its example");
    let (text, _) = after.split_once('`').unwrap();
    assert_eq!(
        round_trip(text),
        Guard::And(vec![
            not(pred(
                "reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366"
            )),
            pred("reports/api/pred:app-api-create-report-condition-existing"),
        ])
    );
}

#[test]
fn f3_precedence_needs_no_parentheses_for_and_inside_or() {
    assert_eq!(
        round_trip(&format!("{A} | {B} & {C}")),
        Guard::Or(vec![pred(A), Guard::And(vec![pred(B), pred(C)])])
    );
    assert_eq!(
        round_trip(&format!("({A} | {B}) & {C}")),
        Guard::And(vec![Guard::Or(vec![pred(A), pred(B)]), pred(C)])
    );
    assert_eq!(
        round_trip(&format!("{A} & {B} & {C} | {D}")),
        Guard::Or(vec![Guard::And(vec![pred(A), pred(B), pred(C)]), pred(D)])
    );
    assert_eq!(
        round_trip(&format!("{A} | {B} | {C}")),
        Guard::Or(vec![pred(A), pred(B), pred(C)])
    );
}

#[test]
fn f3_negation_takes_one_operand_or_a_group() {
    assert_eq!(round_trip(&format!("!{A}")), not(pred(A)));
    assert_eq!(round_trip(&format!("!!{A}")), not(not(pred(A))));
    assert_eq!(
        round_trip(&format!("!({A} & {B})")),
        not(Guard::And(vec![pred(A), pred(B)]))
    );
    assert_eq!(
        round_trip(&format!("!({A} | {B}) & !{C}")),
        Guard::And(vec![not(Guard::Or(vec![pred(A), pred(B)])), not(pred(C))])
    );
}

#[test]
fn f3_each_non_canonical_text_fails_naming_its_canonical_text() {
    let cases = [
        (format!("{A}&{B}"), format!("{A} & {B}")),
        (format!("({A})"), A.to_owned()),
        (format!("{A}  &  {B}"), format!("{A} & {B}")),
        (format!("{A} & ({B} & {C})"), format!("{A} & {B} & {C}")),
        (format!(" {A}"), A.to_owned()),
        (format!("{A} "), A.to_owned()),
        (format!("{A} | ({B} | {C})"), format!("{A} | {B} | {C}")),
        (format!("({A} & {B}) | {C}"), format!("{A} & {B} | {C}")),
        (format!("!({A})"), format!("!{A}")),
        (format!("! {A}"), format!("!{A}")),
        (format!("( {A} | {B} ) & {C}"), format!("({A} | {B}) & {C}")),
        (format!("{A}\t& {B}"), format!("{A} & {B}")),
        (format!("{A} |\n{B}"), format!("{A} | {B}")),
    ];
    for (text, canonical) in cases {
        assert_eq!(
            error(&text),
            GuardError::NotCanonical {
                canonical: canonical.clone()
            },
            "{text:?}"
        );
    }
    assert_eq!(
        error(&format!("{A}&{B}")).to_string(),
        format!("the guard is not in canonical form; write it as `{A} & {B}`")
    );
}

#[test]
fn f3_syntax_errors_name_the_position() {
    let operand = "a predicate ID, `!` or `(`";
    let at_top = "`&`, `|` or the end of the guard";
    let in_group = "`&`, `|` or `)`";
    let n = A.len();
    let cases = [
        (format!("{A} &"), n + 2, operand),
        (format!("{A} |"), n + 2, operand),
        (format!("& {A}"), 0, operand),
        (String::new(), 0, operand),
        ("!".to_owned(), 1, operand),
        ("()".to_owned(), 1, operand),
        (format!("({A}"), n + 1, in_group),
        (format!("({A} {B})"), n + 2, in_group),
        (format!("{A})"), n, at_top),
        (format!("{A} {B}"), n + 1, at_top),
    ];
    for (text, position, expected) in cases {
        assert_eq!(
            error(&text),
            GuardError::Syntax { position, expected },
            "{text:?}"
        );
    }
    assert_eq!(
        error(&format!("{A} &")).to_string(),
        format!("invalid guard at byte {}: expected {operand}", n + 2)
    );
}

#[test]
fn f3_an_operand_that_is_no_id_names_its_position() {
    let text = format!("{A} & reports/api/pred:Key");
    let source = Id::parse("reports/api/pred:Key").unwrap_err();
    assert_eq!(
        error(&text),
        GuardError::Id {
            position: A.len() + 3,
            source
        }
    );
    assert_eq!(
        error(&text).to_string(),
        format!(
            "the operand at byte {} of the guard is not an ID: invalid ID \
             `reports/api/pred:Key` at byte 17: `K` is not allowed in a slug, which has \
             only a-z, 0-9 and single hyphens",
            A.len() + 3
        )
    );
}

#[test]
fn f3_nesting_stops_at_64_levels_of_negation_and_groups() {
    let too_deep = |position| GuardError::Syntax {
        position,
        expected: "at most 64 nested `!` and `(`",
    };
    for levels in [63, 64] {
        round_trip(&format!("{}{A}", "!".repeat(levels)));
    }
    let groups = |pairs| (0..pairs).fold(B.to_owned(), |inner, _| format!("!({A} | {inner})"));
    round_trip(&groups(32));
    let one_too_deep = format!("!{}", groups(32));
    assert_eq!(
        error(&one_too_deep),
        too_deep(one_too_deep.rfind('(').unwrap())
    );
    assert_eq!(error(&format!("{}{A}", "!".repeat(65))), too_deep(64));
    let parentheses = format!("{}{A}{}", "(".repeat(65), ")".repeat(65));
    assert_eq!(error(&parentheses), too_deep(64));
    assert_eq!(
        error(&parentheses).to_string(),
        "invalid guard at byte 64: expected at most 64 nested `!` and `(`"
    );
}

/// Splices operands that are themselves `And`s, as the parser does.
fn and(operands: Vec<Guard>) -> Guard {
    Guard::And(
        operands
            .into_iter()
            .flat_map(|operand| {
                if let Guard::And(inner) = operand {
                    inner
                } else {
                    vec![operand]
                }
            })
            .collect(),
    )
}

/// Splices operands that are themselves `Or`s, as the parser does.
fn or(operands: Vec<Guard>) -> Guard {
    Guard::Or(
        operands
            .into_iter()
            .flat_map(|operand| {
                if let Guard::Or(inner) = operand {
                    inner
                } else {
                    vec![operand]
                }
            })
            .collect(),
    )
}

/// Guards of the shape the parser builds: `And` and `Or` with two or more
/// operands, never one directly inside another of its kind.
fn guards() -> impl Strategy<Value = Guard> {
    let leaf = prop::sample::select(vec![A, B, C, D]).prop_map(pred);
    leaf.prop_recursive(4, 32, 4, |inner| {
        prop_oneof![
            inner.clone().prop_map(not),
            prop::collection::vec(inner.clone(), 2..4).prop_map(and),
            prop::collection::vec(inner, 2..4).prop_map(or),
        ]
    })
}

/// Texts made of the grammar's tokens, spaced well and badly.
fn token_texts() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop::sample::select(vec!["!", " & ", " | ", "&", "|", "(", ")", " ", "\t", A, B]),
        0..12,
    )
    .prop_map(|tokens| tokens.concat())
}

proptest! {
    #[test]
    fn f3_random_guards_round_trip(guard in guards()) {
        let text = guard.to_string();
        prop_assert_eq!(text.parse::<Guard>(), Ok(guard));
    }

    #[test]
    fn f3_random_bytes_never_panic(text in any::<String>()) {
        let _ = text.parse::<Guard>();
    }

    #[test]
    fn f3_a_token_text_is_accepted_only_when_it_prints_back_the_same(text in token_texts()) {
        match text.parse::<Guard>() {
            Ok(guard) => prop_assert_eq!(guard.to_string(), text),
            Err(GuardError::NotCanonical { canonical }) => {
                prop_assert_ne!(&canonical, &text);
                let reparsed = canonical.parse::<Guard>().map(|guard| guard.to_string());
                prop_assert_eq!(reparsed, Ok(canonical));
            }
            Err(GuardError::Syntax { .. } | GuardError::Id { .. }) => {}
        }
    }
}
