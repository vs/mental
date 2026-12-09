use std::collections::BTreeSet;

use mental_extract::Mechanical;
use std::collections::BTreeMap;

use mental_model::{Anchor, Behavior, Code, Diagnostic, Id, Lines, Name, Predicate, jsonl};
use proptest::prelude::*;
use schemars::JsonSchema;
use serde_json::{Value, json};

use super::answer::{NamesAnswer, SummaryAnswer, VocabularyAnswer};
use super::checks::tests::{
    REFERENCE_NAMES, REFERENCE_VOCABULARY, SOURCES, derived, id, reference_summaries,
    reference_terms,
};
use super::checks::{Check, Failure, check_summary};
use super::schema::schema;
use super::task::{
    Role, Task, key, render_names, render_repair, render_summary, render_vocabulary,
};
use super::{Finished, Stage4, call};

const ANCHORS: &str = include_str!("../../../examples/report-jobs/model/anchors.jsonl");
const README: &str = include_str!("../../../examples/report-jobs/README.md");
/// A report-jobs source no entry point or store stands in.
const DB: (&str, &str) = (
    "src/app/db.py",
    include_str!("../../../examples/report-jobs/src/app/db.py"),
);
const LOCK: &str = include_str!("../../prompts.lock");
const TEMPLATES: [(&str, &str); 5] = [
    ("system.md", include_str!("../../prompts/system.md")),
    ("vocabulary.md", include_str!("../../prompts/vocabulary.md")),
    ("name.md", include_str!("../../prompts/name.md")),
    ("summarize.md", include_str!("../../prompts/summarize.md")),
    ("repair.md", include_str!("../../prompts/repair.md")),
];

/// report-jobs' stage 3 records with the anchors of those that stand at
/// one place, as stage 3 gives them.
fn anchored() -> Mechanical {
    let mut derived = derived();
    let records: BTreeSet<Id> = (derived.entities.iter().map(|r| r.id.clone()))
        .chain(derived.stores.iter().map(|r| r.id.clone()))
        .chain(derived.ports.iter().map(|r| r.id.clone()))
        .chain(derived.state_vars.iter().map(|r| r.id.clone()))
        .chain(derived.predicates.iter().map(|r| r.id.clone()))
        .chain(derived.behaviors.iter().map(|r| r.id.clone()))
        .chain(derived.moves.iter().map(|r| r.id.clone()))
        .collect();
    derived.anchors = jsonl::read::<Anchor>(ANCHORS)
        .unwrap()
        .into_iter()
        .filter(|anchor| records.contains(&anchor.id))
        .collect();
    derived
}

/// report-jobs' sources, by path.
fn files() -> Vec<(String, String)> {
    (SOURCES.iter().chain([&DB]))
        .map(|&(path, text)| (path.to_owned(), text.to_owned()))
        .collect()
}

fn behavior(derived: &Mechanical, behavior: &str) -> Behavior {
    let found = derived.behaviors.iter().find(|b| b.id.as_str() == behavior);
    found.unwrap().clone()
}

/// `task` as text, one field after another.
fn rendered(task: &Task) -> String {
    let subject: Vec<&str> = task.subject.iter().map(Id::as_str).collect();
    format!(
        "role: {}\nsubject: {}\nkey: {}\nmodel: {}\neffort: {}\n\n=== prefix ===\n{}=== slice ===\n{}",
        task.role.word(),
        subject.join(", "),
        task.key,
        task.model,
        task.effort,
        task.prefix,
        task.slice
    )
}

/// Asserts that every object of `value` that has properties requires
/// them all and allows no other, and that nothing in it is an integer or
/// a bound structured outputs reject.
fn assert_restricted(value: &Value) {
    match value {
        Value::Object(object) => {
            assert_ne!(object.get("type"), Some(&json!("integer")), "{value}");
            for keyword in [
                "minimum",
                "maximum",
                "minLength",
                "maxLength",
                "minItems",
                "$ref",
            ] {
                assert!(!object.contains_key(keyword), "{keyword} in {value}");
            }
            if let Some(Value::Object(properties)) = object.get("properties") {
                let keys: Vec<Value> = properties.keys().map(|key| json!(key)).collect();
                assert_eq!(object["required"], Value::Array(keys), "{value}");
                assert_eq!(object["additionalProperties"], json!(false), "{value}");
            }
            object.values().for_each(assert_restricted);
        }
        Value::Array(items) => items.iter().for_each(assert_restricted),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

#[test]
fn every_schema_requires_every_field_and_has_no_integer() {
    let schemas = [
        schema::<VocabularyAnswer>(),
        schema::<NamesAnswer>(),
        schema::<SummaryAnswer>(),
    ];
    for schema in &schemas {
        assert_restricted(schema);
        assert_eq!(schema.get("$schema"), None);
        assert_eq!(schema.get("title"), None);
    }
    assert_eq!(
        schemas[1],
        json!({
            "description": "The display names of the records a task lists.",
            "type": "object",
            "properties": {
                "names": {
                    "type": "array",
                    "items": {
                        "description": "One record's display name.",
                        "type": "object",
                        "properties": {
                            "id": {
                                "description": "The record's ID, exactly as listed.",
                                "type": "string"
                            },
                            "text": {"description": "The name, in a few words.", "type": "string"}
                        },
                        "required": ["id", "text"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["names"],
            "additionalProperties": false
        })
    );
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct Bounded {
    #[schemars(length(max = 3))]
    word: String,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct Counted {
    count: i64,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct MaybeCounted {
    count: Option<i64>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct Ranged {
    #[schemars(range(min = 0.0))]
    share: f64,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct Chain {
    next: Vec<Chain>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct Counts {
    by_word: BTreeMap<String, String>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
struct MaybeCounts {
    by_word: Option<BTreeMap<String, String>>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "only its schema is read")]
enum Shape {
    Circle { radius: String },
    Square { side: String },
}

#[test]
#[should_panic(expected = "an answer schema holds Some(\"maxLength\")")]
fn a_length_bound_is_refused() {
    schema::<Bounded>();
}

#[test]
#[should_panic(expected = "an answer schema holds Some(\"minimum\")")]
fn a_numeric_bound_is_refused() {
    schema::<Ranged>();
}

#[test]
#[should_panic(expected = "an answer schema holds Some(\"$ref\")")]
fn a_recursive_type_is_refused() {
    schema::<Chain>();
}

#[test]
#[should_panic(expected = "an answer schema holds an object without properties")]
fn a_map_is_refused() {
    schema::<Counts>();
}

#[test]
#[should_panic(expected = "an answer schema holds an object without properties")]
fn an_optional_map_is_refused() {
    schema::<MaybeCounts>();
}

#[test]
#[should_panic(expected = "an answer schema holds an integer type")]
fn an_integer_is_refused() {
    schema::<Counted>();
}

#[test]
#[should_panic(expected = "an answer schema holds an integer type")]
fn an_optional_integer_is_refused() {
    schema::<MaybeCounted>();
}

#[test]
fn one_of_becomes_any_of_with_every_variant_closed() {
    let schema = schema::<Shape>();
    assert_eq!(schema.get("oneOf"), None);
    assert_eq!(schema["anyOf"].as_array().map(Vec::len), Some(2));
    assert_restricted(&schema);
}

/// The templates whose hash differs from their line in `lock`, each with
/// its hash; `Err` when a line is malformed, a template has no line or two,
/// or a line names no template.
fn stale(lock: &str) -> Result<Vec<(&str, String)>, String> {
    let mut locked: BTreeMap<&str, &str> = BTreeMap::new();
    for line in lock.lines() {
        let fields: Vec<&str> = line.split(' ').collect();
        let [name, version, hash] = fields[..] else {
            return Err(format!(
                "a lock line is `<template> <version> <blake3>`: {line}"
            ));
        };
        if !version.parse::<u32>().is_ok_and(|version| version > 0) {
            return Err(format!("a version is a number above 0: {line}"));
        }
        if locked.insert(name, hash).is_some() {
            return Err(format!("{name} has two lock lines"));
        }
    }
    let mut changed = Vec::new();
    for (name, text) in TEMPLATES {
        let hash = locked
            .remove(name)
            .ok_or_else(|| format!("{name} has no lock line"))?;
        let actual = blake3::hash(text.as_bytes()).to_hex().to_string();
        if actual != hash {
            changed.push((name, actual));
        }
    }
    match locked.keys().next() {
        Some(extra) => Err(format!("{extra} is locked but is no template")),
        None => Ok(changed),
    }
}

#[test]
fn prompts_lock_matches_every_template() {
    assert_eq!(
        stale(LOCK),
        Ok(Vec::new()),
        "a template changed: raise its version in mentalc/prompts.lock and write its new hash"
    );
}

#[test]
fn a_lock_missing_a_template_or_naming_another_or_twice_is_stale() {
    let without_repair: Vec<&str> = (LOCK.lines())
        .filter(|line| !line.starts_with("repair.md "))
        .collect();
    assert_eq!(
        stale(&without_repair.join("\n")),
        Err("repair.md has no lock line".to_owned())
    );
    let extra = format!("{LOCK}group.md 1 00\n");
    assert_eq!(
        stale(&extra),
        Err("group.md is locked but is no template".to_owned())
    );
    let twice = format!("{LOCK}{}\n", LOCK.lines().next().unwrap());
    assert_eq!(
        stale(&twice),
        Err("system.md has two lock lines".to_owned())
    );
    let short = format!("{LOCK}name.md 1\n");
    assert!(stale(&short).unwrap_err().starts_with("a lock line is"));
    let worded = LOCK.replacen("system.md 1 ", "system.md one ", 1);
    assert!(
        stale(&worded)
            .unwrap_err()
            .starts_with("a version is a number")
    );
    let zero = LOCK.replacen("system.md 1 ", "system.md 0 ", 1);
    assert!(
        stale(&zero)
            .unwrap_err()
            .starts_with("a version is a number")
    );
    let edited = LOCK.replacen("repair.md 1 8", "repair.md 1 0", 1);
    let changed: Vec<&str> = (stale(&edited).unwrap().iter())
        .map(|(name, _)| *name)
        .collect();
    assert_eq!(changed, ["repair.md"]);
}

#[test]
fn a_summary_key_ignores_model_and_effort_and_changes_with_one_byte_of_slice() {
    let derived = anchored();
    let terms = reference_terms();
    let summarized = behavior(&derived, "reports/worker/beh:generate-report");
    let task = render_summary(&summarized, &derived, &terms);
    assert_eq!(task.key, key(&["summarize", &task.prefix, &task.slice]));
    let mut moved = derived.clone();
    let quoted = moved.anchors.iter_mut().find(|a| a.id == summarized.id);
    quoted.unwrap().quote.push('x');
    let changed = render_summary(&summarized, &moved, &terms);
    assert_eq!(changed.prefix, task.prefix);
    assert_eq!(changed.slice.len(), task.slice.len() + 1);
    assert_ne!(changed.key, task.key);
}

#[test]
fn a_summary_key_ignores_the_line_numbers_of_its_anchors() {
    let derived = anchored();
    let terms = reference_terms();
    let summarized = behavior(&derived, "reports/api/beh:get-report");
    let task = render_summary(&summarized, &derived, &terms);
    let mut shifted = derived.clone();
    for anchor in &mut shifted.anchors {
        let [first, last] = <[u32; 2]>::from(anchor.lines);
        anchor.lines = Lines::new(first + 1, last + 1).unwrap();
    }
    assert_eq!(render_summary(&summarized, &shifted, &terms).key, task.key);
}

#[test]
fn a_name_key_depends_only_on_the_record_id() {
    let status = id("reports/db/store:report/var:status");
    let task = render_names(
        std::slice::from_ref(&status),
        &anchored(),
        &reference_terms(),
    );
    let bare = render_names(std::slice::from_ref(&status), &derived(), &[]);
    assert_ne!((&bare.prefix, &bare.slice), (&task.prefix, &task.slice));
    assert_eq!(bare.key, task.key);
    let other = id("reports/db/store:report/var:updated-at");
    assert_ne!(render_names(&[other], &derived(), &[]).key, task.key);
}

#[test]
fn rendered_vocabulary_task() {
    let task = render_vocabulary(&id("reports"), &anchored(), &files(), Some(README));
    insta::assert_snapshot!(rendered(&task));
}

#[test]
fn a_vocabulary_task_without_a_readme_has_no_readme_section() {
    let task = render_vocabulary(&id("reports"), &anchored(), &files(), None);
    assert!(task.slice.starts_with("<entry-points>\n"), "{}", task.slice);
}

#[test]
fn rendered_name_task() {
    let records = [
        "reports/db",
        "reports/api/port:create-report",
        "reports/db/store:report/var:status",
        "reports/api/pred:app-api-create-report-condition-existing",
        "reports/api/beh:create-report/move:callee-s-commit",
    ]
    .map(id);
    let task = render_names(&records, &anchored(), &reference_terms());
    insta::assert_snapshot!(rendered(&task));
}

#[test]
#[should_panic(expected = "a name task names records of the mechanical model")]
fn a_name_task_for_a_record_not_in_the_model_is_a_bug() {
    render_names(&[id("reports/nowhere")], &derived(), &[]);
}

#[test]
fn rendered_summary_task_for_generate_report() {
    let derived = anchored();
    let summarized = behavior(&derived, "reports/worker/beh:generate-report");
    let task = render_summary(&summarized, &derived, &reference_terms());
    insta::assert_snapshot!(rendered(&task));
}

#[test]
fn a_repair_appends_the_answer_and_its_failures_to_its_unit() {
    let derived = anchored();
    let summarized = behavior(&derived, "reports/api/beh:get-report");
    let unit = render_summary(&summarized, &derived, &reference_terms());
    let decided: BTreeSet<&Id> = summarized.nodes.iter().flat_map(|n| &n.decides).collect();
    let predicates: Vec<&Predicate> = (derived.predicates.iter())
        .filter(|p| decided.contains(&p.id))
        .collect();
    let answer = json!({"cases": [{"name": "Found", "guard": "", "reaches": []}]});
    let read: SummaryAnswer = serde_json::from_value(answer.clone()).unwrap();
    let failures = check_summary(&summarized, &predicates, &read).unwrap_err();
    let repair = render_repair(&unit, &answer, &failures);
    let unchanged = Task {
        role: Role::Summarize,
        slice: unit.slice.clone(),
        ..repair.clone()
    };
    assert_eq!(unchanged, unit);
    assert!(rendered(&repair).starts_with("role: repair\n"));
    insta::assert_snapshot!(repair.slice.strip_prefix(&unit.slice).unwrap());
}

#[test]
fn a_names_answer_reads_each_name() {
    let answer = json!({"names": [{"id": "reports/db", "text": "Report database"}]});
    let read: NamesAnswer = serde_json::from_value(answer).unwrap();
    let names: Vec<(&str, &str)> = (read.names.iter())
        .map(|name| (name.id.as_str(), name.text.as_str()))
        .collect();
    assert_eq!(names, [("reports/db", "Report database")]);
}

/// A right answer of each kind and the path of an object in it.
const ANSWERS: [(&str, &str); 3] = [
    (
        r#"{"cases":[{"name":"n","guard":"","reaches":[]}]}"#,
        "/cases/0",
    ),
    (
        r#"{"terms":[{"term":"t","sense":"s","path":"p","quote":"q"}]}"#,
        "/terms/0",
    ),
    (r#"{"names":[{"id":"i","text":"t"}]}"#, "/names/0"),
];
const FIELDS: [&str; 12] = [
    "cases", "name", "guard", "reaches", "terms", "term", "sense", "path", "quote", "names", "id",
    "text",
];

/// Whether `answer` reads as the answer of its kind, the kind of
/// `ANSWERS[kind]`.
fn reads(kind: usize, answer: Value) -> bool {
    match kind {
        0 => serde_json::from_value::<SummaryAnswer>(answer).is_ok(),
        1 => serde_json::from_value::<VocabularyAnswer>(answer).is_ok(),
        _ => serde_json::from_value::<NamesAnswer>(answer).is_ok(),
    }
}

fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        "[a-z ]{0,6}".prop_map(Value::from),
    ];
    leaf.prop_recursive(4, 32, 4, |inner| {
        let key = "(cases|terms|names|name|guard|reaches|term|sense|path|quote|id|text|[a-z]{1,3})";
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::Array),
            prop::collection::btree_map(key, inner, 0..4)
                .prop_map(|map| Value::Object(map.into_iter().collect())),
        ]
    })
}

proptest! {
    #[test]
    fn any_json_reads_as_an_answer_or_fails_without_panicking(
        kind in 0..3usize,
        answer in json_value(),
    ) {
        reads(kind, answer);
    }

    #[test]
    fn an_unknown_field_is_always_turned_down(
        kind in 0..3usize,
        field in "[a-z_]{1,8}",
        nested: bool,
    ) {
        prop_assume!(!FIELDS.contains(&field.as_str()));
        let (text, inner) = ANSWERS[kind];
        let mut answer: Value = serde_json::from_str(text).unwrap();
        prop_assert!(reads(kind, answer.clone()));
        let object = if nested { answer.pointer_mut(inner) } else { Some(&mut answer) };
        object.unwrap().as_object_mut().unwrap().insert(field, json!("x"));
        prop_assert!(!reads(kind, answer));
    }
}

/// Stage 4 of report-jobs before any answer.
fn stage() -> Stage4 {
    Stage4::new(&id("reports"), &anchored(), &files(), Some(README))
}

/// report-jobs' vocabulary as a right answer gives it, without the terms
/// at `left_out`.
fn vocabulary_without(left_out: &[usize]) -> Value {
    let terms: Vec<Value> = (REFERENCE_VOCABULARY.iter().enumerate())
        .filter(|(at, _)| !left_out.contains(at))
        .map(|(_, &(term, sense, path, quote))| {
            json!({"term": term, "sense": sense, "path": path, "quote": quote})
        })
        .collect();
    json!({"terms": terms})
}

fn vocabulary() -> Value {
    vocabulary_without(&[])
}

fn summary(answer: &SummaryAnswer) -> Value {
    let cases: Vec<Value> = (answer.cases.iter())
        .map(|case| json!({"name": case.name, "guard": case.guard, "reaches": case.reaches}))
        .collect();
    json!({"cases": cases})
}

/// The names answer giving each of `named`, a record and its name.
fn names(named: &[(&str, &str)]) -> Value {
    let given: Vec<Value> = (named.iter())
        .map(|(record, text)| json!({"id": record, "text": text}))
        .collect();
    json!({"names": given})
}

fn reference_name(record: &Id) -> &'static str {
    let found = REFERENCE_NAMES
        .iter()
        .find(|(named, _)| *named == record.as_str());
    found.unwrap().1
}

/// The right answer to a task about `subject`: the vocabulary of the
/// system, a behavior's summary, or the names of records.
fn right(subject: &[Id]) -> Value {
    if subject == [id("reports")] {
        return vocabulary();
    }
    let summaries = reference_summaries();
    if let Some((_, answer)) = summaries
        .iter()
        .find(|(behavior, _)| subject == std::slice::from_ref(behavior))
    {
        return summary(answer);
    }
    let named: Vec<(&str, &str)> = (subject.iter())
        .map(|record| (record.as_str(), reference_name(record)))
        .collect();
    names(&named)
}

/// Stage 4 of report-jobs once its vocabulary is accepted.
fn named_stage() -> Stage4 {
    let mut stage = stage();
    let accepted = stage.accept(&stage.ready_tasks()[0], &vocabulary());
    assert_eq!(messages(&accepted.failures), Vec::<String>::new());
    stage
}

/// The ready task about `subject` alone.
fn ready(stage: &Stage4, subject: &str) -> Task {
    let found = (stage.ready_tasks().into_iter()).find(|task| task.subject == [id(subject)]);
    found.unwrap_or_else(|| panic!("no task about {subject} is ready"))
}

/// Answers every round rightly, then finishes.
fn finish_rightly(mut stage: Stage4) -> Result<Finished, Vec<Diagnostic>> {
    loop {
        let round = stage.ready_tasks();
        if round.is_empty() {
            return stage.finish();
        }
        for task in &round {
            let accepted = stage.accept(task, &right(&task.subject));
            assert_eq!(messages(&accepted.failures), Vec::<String>::new());
        }
    }
}

fn messages(failures: &[Failure]) -> Vec<String> {
    failures
        .iter()
        .map(|failure| failure.message.clone())
        .collect()
}

const GET_REPORT: &str = "reports/api/beh:get-report";

/// A summary of `GET /reports/{id}` that leaves out the missing report, so
/// its guards leave a gap.
fn gap() -> Value {
    json!({"cases": [{
        "name": "report found",
        "guard": "!reports/api/pred:app-api-get-report-condition-report-is-none",
        "reaches": [
            "reports/api/beh:get-report/n:callee-s-get",
            "reports/api/beh:get-report/n:condition-report-is-none"
        ]
    }]})
}

/// Answers the summary of `GET /reports/{id}` with [`gap`] `times`; the
/// failures of the last answer.
fn fail_get_report(stage: &mut Stage4, times: usize) -> Vec<Failure> {
    let mut failures = Vec::new();
    for _ in 0..times {
        let accepted = stage.accept(&ready(stage, GET_REPORT), &gap());
        assert_eq!(accepted.items, []);
        failures = accepted.failures;
    }
    failures
}

/// The diagnostic of a unit about `subject` that failed its last repair,
/// the last time with `last`.
fn unchecked(subject: &str, code: Code, last: &str) -> Diagnostic {
    Diagnostic {
        id: Some(id(subject)),
        code,
        at: None,
        message: format!(
            "the LLM gave no answer that passes its checks in 4 tries, the last failing with: \
             {last}; build again to ask anew"
        ),
    }
}

#[test]
fn the_first_round_is_the_vocabulary_alone() {
    let vocabulary = render_vocabulary(&id("reports"), &anchored(), &files(), Some(README));
    assert_eq!(stage().ready_tasks(), [vocabulary]);
}

#[test]
fn the_second_round_holds_every_name_and_every_summary() {
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    let accepted = stage.accept(&task, &vocabulary());
    assert_eq!(accepted.items, [(task.key, vocabulary())]);
    let (derived, terms) = (anchored(), reference_terms());
    let records = (derived.entities.iter().map(|r| &r.id))
        .chain(derived.ports.iter().map(|r| &r.id))
        .chain(derived.state_vars.iter().map(|r| &r.id))
        .chain(derived.predicates.iter().map(|r| &r.id))
        .chain(derived.moves.iter().map(|r| &r.id));
    let named = records.map(|record| render_names(std::slice::from_ref(record), &derived, &terms));
    let summarized = (derived.behaviors.iter())
        .map(|behavior: &Behavior| render_summary(behavior, &derived, &terms));
    let mut expected: Vec<Task> = named.chain(summarized).collect();
    expected.sort_by(|a, b| a.subject.cmp(&b.subject));
    assert_eq!(expected.len(), 53 + 6);
    assert_eq!(stage.ready_tasks(), expected);
}

#[test]
fn the_reference_answers_give_every_name_summary_and_term() {
    let finished = finish_rightly(stage()).unwrap();
    assert_eq!(finished.terms.len(), REFERENCE_VOCABULARY.len());
    let ids: Vec<&Id> = finished.terms.iter().map(|(term, _)| &term.id).collect();
    assert!(ids.is_sorted(), "{ids:?}");
    let vocabulary_call = call(&vocabulary());
    assert!(
        (finished.terms.iter())
            .all(|(term, anchor)| term.call == vocabulary_call && anchor.id == term.id)
    );
    assert_eq!(finished.names.len(), REFERENCE_NAMES.len());
    let status = id(STATUS);
    let text = reference_name(&status);
    let expected = Name {
        text: text.to_owned(),
        call: call(&names(&[(STATUS, text)])),
    };
    assert_eq!(finished.names[&status], expected);
    assert_eq!(finished.summaries.len(), 6);
    let get = &finished.summaries[&id(GET_REPORT)];
    assert_eq!(get.call, call(&right(&[id(GET_REPORT)])));
    assert_eq!(
        get.cases[0].id,
        id("reports/api/beh:get-report/case:report-found")
    );
}

#[test]
fn a_failed_answer_becomes_a_repair_naming_the_check_and_assignment() {
    let mut stage = named_stage();
    let task = ready(&stage, GET_REPORT);
    let accepted = stage.accept(&task, &gap());
    assert_eq!(accepted.items, []);
    let checks: Vec<Check> = accepted.failures.iter().map(|f| f.check).collect();
    assert_eq!(checks, [Check::GuardAlgebra, Check::Coverage]);
    let assignment = "reports/api/pred:app-api-get-report-condition-report-is-none=true";
    let gap_failure = &accepted.failures[0].message;
    assert!(gap_failure.contains(assignment), "{gap_failure}");
    let repair = ready(&stage, GET_REPORT);
    assert_eq!(repair, render_repair(&task, &gap(), &accepted.failures));
    assert!(repair.slice.contains(&gap().to_string()));
    for failure in &accepted.failures {
        assert!(repair.slice.contains(&failure.message));
    }
    assert_eq!(stage.ready_tasks().len(), 53 + 6);
}

#[test]
fn two_failures_then_a_right_answer_succeeds() {
    let mut stage = named_stage();
    fail_get_report(&mut stage, 2);
    let right = right(&[id(GET_REPORT)]);
    let task = ready(&stage, GET_REPORT);
    assert_eq!(task.role, Role::Repair);
    let accepted = stage.accept(&task, &right);
    assert_eq!(accepted.items, [(task.key, right)]);
    assert!(finish_rightly(stage).is_ok());
}

#[test]
fn three_failures_then_a_right_answer_succeeds() {
    let mut stage = named_stage();
    fail_get_report(&mut stage, 3);
    let right = right(&[id(GET_REPORT)]);
    let accepted = stage.accept(&ready(&stage, GET_REPORT), &right);
    assert_eq!(messages(&accepted.failures), Vec::<String>::new());
    let finished = finish_rightly(stage).unwrap();
    assert_eq!(finished.summaries[&id(GET_REPORT)].call, call(&right));
}

#[test]
fn four_failures_give_summary_unchecked() {
    let mut stage = named_stage();
    let last = fail_get_report(&mut stage, 4);
    let asked = stage.ready_tasks();
    assert!(!asked.iter().any(|task| task.subject == [id(GET_REPORT)]));
    assert_eq!(asked.len(), 53 + 5);
    let last = messages(&last).join("; ");
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(GET_REPORT, Code::SummaryUnchecked, &last)]
    );
}

#[test]
fn a_refusal_counts_against_the_cap() {
    let mut stage = named_stage();
    let task = ready(&stage, GET_REPORT);
    stage.fail(&task, "the LLM refused");
    assert_eq!(ready(&stage, GET_REPORT), task);
    fail_get_report(&mut stage, 2);
    let repair = ready(&stage, GET_REPORT);
    stage.fail(&repair, "the answer hit max_tokens");
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(
            GET_REPORT,
            Code::SummaryUnchecked,
            "the answer hit max_tokens"
        )]
    );
}

const STATUS: &str = "reports/db/store:report/var:status";
const UPDATED_AT: &str = "reports/db/store:report/var:updated-at";
const DATABASE: &str = "reports/db";

/// The task naming `records` together.
fn packed(records: &[&str]) -> Task {
    let records: Vec<Id> = records.iter().map(|record| id(record)).collect();
    render_names(&records, &anchored(), &reference_terms())
}

fn name_key(record: &str) -> String {
    key(&["name", record])
}

#[test]
fn a_packed_answer_missing_a_name_repairs_only_that_name() {
    let mut stage = named_stage();
    let database = reference_name(&id(DATABASE));
    let updated_at = reference_name(&id(UPDATED_AT));
    let answer = names(&[(DATABASE, database), (UPDATED_AT, updated_at)]);
    let accepted = stage.accept(&packed(&[DATABASE, STATUS, UPDATED_AT]), &answer);
    assert_eq!(
        accepted.items,
        [
            (name_key(DATABASE), names(&[(DATABASE, database)])),
            (name_key(UPDATED_AT), names(&[(UPDATED_AT, updated_at)])),
        ]
    );
    assert_eq!(
        messages(&accepted.failures),
        [format!(
            "IDs: the answer has no name for `{STATUS}`; name every record the task lists"
        )]
    );
    let asked = stage.ready_tasks();
    assert!(!asked.iter().any(|task| [id(DATABASE)] == task.subject[..]));
    assert!(
        !asked
            .iter()
            .any(|task| [id(UPDATED_AT)] == task.subject[..])
    );
    let repair = render_repair(&packed(&[STATUS]), &names(&[]), &accepted.failures);
    assert_eq!(ready(&stage, STATUS), repair);
    let finished = finish_rightly(stage).unwrap();
    let call_of_its_own = call(&names(&[(DATABASE, database)]));
    assert_eq!(finished.names[&id(DATABASE)].call, call_of_its_own);
}

#[test]
fn an_extra_id_in_a_packed_answer_fails_the_ids_check() {
    let mut stage = named_stage();
    let database = reference_name(&id(DATABASE));
    let status = reference_name(&id(STATUS));
    let extra = "reports/db/store:report";
    let answer = names(&[(DATABASE, database), (STATUS, status), (extra, "Reports")]);
    let accepted = stage.accept(&packed(&[DATABASE, STATUS]), &answer);
    let keys: Vec<&str> = accepted.items.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(keys, [name_key(DATABASE), name_key(STATUS)]);
    let [failure] = &accepted.failures[..] else {
        panic!("one failure: {:?}", accepted.failures);
    };
    assert_eq!((failure.check, &failure.case), (Check::Ids, &None));
    assert_eq!(
        failure.message,
        format!(
            "IDs: the answer names `{extra}`, which the task does not list; name only the \
             records it lists"
        )
    );
    let asked = stage.ready_tasks();
    let about = |record: &str| asked.iter().any(|task| [id(record)] == task.subject[..]);
    assert!(!about(DATABASE) && !about(STATUS));
}

#[test]
fn a_record_named_twice_fails_the_ids_check() {
    let mut stage = named_stage();
    let twice = names(&[(DATABASE, "Database"), (DATABASE, "Store")]);
    let accepted = stage.accept(&packed(&[DATABASE]), &twice);
    assert_eq!(accepted.items, []);
    assert_eq!(
        messages(&accepted.failures),
        [format!(
            "IDs: the answer names `{DATABASE}` 2 times; name each record once"
        )]
    );
    assert_eq!(ready(&stage, DATABASE).role, Role::Repair);
}

#[test]
fn a_wrong_name_is_repaired_and_after_its_last_repair_gives_name_unchecked() {
    let mut stage = named_stage();
    let port = "reports/api/port:get-report";
    let wrong = names(&[(port, "Fetch a report and its order from S3")]);
    let mut last = Vec::new();
    for _ in 0..4 {
        let accepted = stage.accept(&ready(&stage, port), &wrong);
        assert_eq!(accepted.failures[0].check, Check::Names);
        last = messages(&accepted.failures);
    }
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(port, Code::NameUnchecked, &last.join("; "))]
    );
}

#[test]
fn an_answer_off_its_schema_fails_the_schema_check_and_is_repaired() {
    let mut stage = stage();
    let vocabulary = stage.ready_tasks().remove(0);
    let accepted = stage.accept(&vocabulary, &json!({"words": []}));
    assert_eq!(
        messages(&accepted.failures),
        [
            "schema: unknown field `words`, expected `terms`; answer with JSON that matches the \
             answer schema"
        ]
    );
    assert_eq!(accepted.failures[0].check, Check::Schema);
    assert_eq!(stage.ready_tasks()[0].role, Role::Repair);
    let mut stage = named_stage();
    let accepted = stage.accept(&ready(&stage, GET_REPORT), &json!({"cases": "none"}));
    let [failure] = &accepted.failures[..] else {
        panic!("one failure: {:?}", accepted.failures);
    };
    assert_eq!(failure.check, Check::Schema);
    assert_eq!(ready(&stage, GET_REPORT).role, Role::Repair);
    let unnamed = json!({"names": [{"id": DATABASE}]});
    let accepted = stage.accept(&packed(&[DATABASE, STATUS]), &unnamed);
    assert_eq!(
        messages(&accepted.failures),
        ["schema: missing field `text`; answer with JSON that matches the answer schema"]
    );
    for record in [DATABASE, STATUS] {
        let repair = render_repair(&packed(&[record]), &unnamed, &accepted.failures);
        assert_eq!(ready(&stage, record), repair);
    }
}

#[test]
fn a_repaired_vocabulary_keeps_every_term_that_passed() {
    let mut stage = stage();
    let cutoff = REFERENCE_VOCABULARY.len() - 1;
    let mut broken = vocabulary();
    broken["terms"][cutoff]["quote"] = json!("    cutoff = None");
    let task = stage.ready_tasks().remove(0);
    let accepted = stage.accept(&task, &broken);
    assert_eq!(accepted.failures.len(), 1);
    let dropped = vocabulary_without(&[1, cutoff]);
    let accepted = stage.accept(&stage.ready_tasks()[0], &dropped);
    assert_eq!(
        messages(&accepted.failures),
        [
            "vocabulary: the term `order` passed in an earlier answer and is missing; give every \
             term that passed again, and fix only those that failed"
        ]
    );
    let kept = vocabulary_without(&[cutoff]);
    let accepted = stage.accept(&stage.ready_tasks()[0], &kept);
    assert_eq!(accepted.items, [(task.key, kept)]);
    assert_eq!(finish_rightly(stage).unwrap().terms.len(), cutoff);
}

#[test]
fn a_vocabulary_failing_its_last_repair_gives_term_unchecked_and_asks_nothing_more() {
    let mut stage = stage();
    let mut broken = vocabulary();
    broken["terms"][0]["path"] = json!("src/app/nowhere.py");
    let mut last = Vec::new();
    for _ in 0..4 {
        last = messages(&stage.accept(&stage.ready_tasks()[0], &broken).failures);
    }
    assert_eq!(stage.ready_tasks(), []);
    assert_eq!(
        stage.finish().unwrap_err(),
        [unchecked("reports", Code::TermUnchecked, &last.join("; "))]
    );
}

#[test]
#[should_panic(expected = "finish follows the last round, when no task is ready")]
fn finishing_before_the_last_round_is_a_bug() {
    let _ = stage().finish();
}

#[test]
#[should_panic(expected = "accept and fail take a task of ready_tasks, while its unit is open")]
fn an_answer_to_a_unit_already_accepted_is_a_bug() {
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    stage.accept(&task, &vocabulary());
    stage.accept(&task, &vocabulary());
}

#[test]
#[should_panic(expected = "accept and fail take a task of ready_tasks, while its unit is open")]
fn a_name_task_before_the_vocabulary_is_a_bug() {
    stage().accept(&packed(&[DATABASE]), &names(&[(DATABASE, "Database")]));
}
