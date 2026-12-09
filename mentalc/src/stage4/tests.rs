use std::collections::BTreeSet;

use mental_extract::Mechanical;
use std::collections::BTreeMap;

use mental_model::{Anchor, Behavior, Id, Lines, Predicate, jsonl};
use proptest::prelude::*;
use schemars::JsonSchema;
use serde_json::{Value, json};

use super::answer::{NamesAnswer, SummaryAnswer, VocabularyAnswer};
use super::checks::check_summary;
use super::checks::tests::{SOURCES, derived, id, reference_terms};
use super::schema::schema;
use super::task::{
    Role, Task, key, render_names, render_repair, render_summary, render_vocabulary,
};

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
