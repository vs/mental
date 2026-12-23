use std::collections::BTreeSet;

use mental_extract::{Facts, Mechanical};
use std::collections::BTreeMap;

use mental_model::{
    Anchor, Behavior, Call, Charter, Code, Definition, Diagnostic, Entity, EntityKind, Id, Kind,
    Level, Lines, Name, Predicate, Source, StepClass, StepName, Summary, Term, jsonl,
};
use proptest::prelude::*;
use schemars::JsonSchema;
use serde_json::{Value, json};

use super::answer::{
    CharterAnswer, GroupAnswer, NamesAnswer, StepAnswer, SummaryAnswer, TermAnswer,
    VocabularyAnswer,
};
use super::checks::tests::{
    SOURCES, derived, id, reference_answers, reference_components, reference_records,
    reference_terms,
};
use super::checks::{Check, Failure, check_summary};
use super::schema::schema;
use super::task::{
    LOCK, Named, Role, Task, key, render_charter, render_group, render_names, render_repair,
    render_steps, render_summary, render_vocabulary, template,
};
use super::{Asker, Finished, Stage4};
use crate::backend::Line;
use crate::cache::canonical;
use crate::stage6::Component;
use crate::stage6::Ladder;

const ANCHORS: &str = include_str!("../../../examples/report-jobs/model/anchors.jsonl");
const TERMS: &str = include_str!("../../../examples/report-jobs/model/term.jsonl");
const README: &str = include_str!("../../../examples/report-jobs/README.md");
const STEP_CLASSES: &str = include_str!("../../../examples/report-jobs/model/step_class.jsonl");
const LEVELS: &str = include_str!("../../../examples/report-jobs/model/level.jsonl");
const TEMPLATES: [(&str, &str); 8] = [
    ("system.md", include_str!("../../prompts/system.md")),
    ("vocabulary.md", include_str!("../../prompts/vocabulary.md")),
    ("name.md", include_str!("../../prompts/name.md")),
    ("summarize.md", include_str!("../../prompts/summarize.md")),
    ("step.md", include_str!("../../prompts/step.md")),
    ("charter.md", include_str!("../../prompts/charter.md")),
    ("group.md", include_str!("../../prompts/group.md")),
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

/// report-jobs' step classes as stage 6 gives them, unnamed.
fn classes() -> Vec<StepClass> {
    let mut classes: Vec<StepClass> = jsonl::read(STEP_CLASSES).unwrap();
    for class in &mut classes {
        class.name = None;
    }
    classes
}

/// report-jobs' levels as stage 6 gives them, without charters.
fn levels() -> Vec<Level> {
    let mut levels: Vec<Level> = jsonl::read(LEVELS).unwrap();
    for level in &mut levels {
        level.charter = None;
    }
    levels
}

/// report-jobs' facts that stage 4 reads: what each module holds and the
/// calls between them.
fn facts() -> Facts {
    Facts {
        entries: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/entry.jsonl"
        ))
        .unwrap(),
        calls: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/call.jsonl"
        ))
        .unwrap(),
        effects: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/effect.jsonl"
        ))
        .unwrap(),
        stored: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/stored.jsonl"
        ))
        .unwrap(),
        obligations: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/obligation.jsonl"
        ))
        .unwrap(),
        flows: jsonl::read(include_str!(
            "../../../examples/report-jobs/model/flow.jsonl"
        ))
        .unwrap(),
        ..Facts::default()
    }
}

/// report-jobs' default split, as stage 6 gives it: one component per
/// module.
fn components() -> Vec<Component> {
    let split = reference_components().into_iter().map(|entity| {
        let EntityKind::Component { unit, modules } = entity.kind else {
            panic!("reference_components holds only components");
        };
        Component {
            id: entity.id,
            unit,
            modules,
        }
    });
    split.collect()
}

/// report-jobs' ladder as stage 6 gives it.
fn ladder() -> Ladder {
    Ladder {
        levels: levels(),
        classes: classes(),
        components: components(),
        warnings: Vec::new(),
    }
}

/// The words report-jobs' goal and outcome names never say: its
/// database's, and the name of each package its packs cover.
fn barrier() -> BTreeSet<String> {
    let words = [
        "boto3",
        "botocore",
        "celery",
        "click",
        "db",
        "fastapi",
        "kombu",
        "postgres",
        "pydantic",
        "requests",
        "sqlalchemy",
        "stdlib",
    ];
    words.map(str::to_owned).into()
}

/// report-jobs' sources, by path.
fn files() -> Vec<(String, String)> {
    SOURCES
        .iter()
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
        schema::<StepAnswer>(),
        schema::<CharterAnswer>(),
        schema::<GroupAnswer>(),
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
fn each_role_is_logged_with_its_templates_lock_line() {
    let locked = |role: Role| {
        let template = template(role);
        format!("{} {} {}", template.name, template.version, template.hash)
    };
    let roles = [
        Role::Vocabulary,
        Role::Name,
        Role::Summarize,
        Role::Step,
        Role::Charter,
        Role::Group,
        Role::Repair,
    ];
    let lines: Vec<String> = roles.into_iter().map(locked).collect();
    assert_eq!(lines, LOCK.lines().skip(1).collect::<Vec<_>>());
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
    let extra = format!("{LOCK}other.md 1 00\n");
    assert_eq!(
        stale(&extra),
        Err("other.md is locked but is no template".to_owned())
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
    let task = render_vocabulary(&id("reports"), &anchored(), &files(), Some(README), &[]);
    insta::assert_snapshot!(rendered(&task));
}

#[test]
fn a_vocabulary_task_without_a_readme_has_no_readme_section() {
    let task = render_vocabulary(&id("reports"), &anchored(), &files(), None, &[]);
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
const ANSWERS: [(&str, &str); 6] = [
    (
        r#"{"cases":[{"name":"n","guard":"","reaches":[]}]}"#,
        "/cases/0",
    ),
    (
        r#"{"terms":[{"term":"t","sense":"s","path":"p","quote":"q"}]}"#,
        "/terms/0",
    ),
    (r#"{"names":[{"id":"i","text":"t"}]}"#, "/names/0"),
    (
        r#"{"names":[{"id":"i","text":"t","so_that":"s"}]}"#,
        "/names/0",
    ),
    (r#"{"readers":"r","question":"q"}"#, ""),
    (
        r#"{"components":[{"name":"n","modules":["m"]}]}"#,
        "/components/0",
    ),
];
const FIELDS: [&str; 17] = [
    "cases",
    "name",
    "guard",
    "reaches",
    "terms",
    "term",
    "sense",
    "path",
    "quote",
    "names",
    "id",
    "text",
    "so_that",
    "readers",
    "question",
    "components",
    "modules",
];

/// Whether `answer` reads as the answer of its kind, the kind of
/// `ANSWERS[kind]`.
fn reads(kind: usize, answer: Value) -> bool {
    match kind {
        0 => serde_json::from_value::<SummaryAnswer>(answer).is_ok(),
        1 => serde_json::from_value::<VocabularyAnswer>(answer).is_ok(),
        2 => serde_json::from_value::<NamesAnswer>(answer).is_ok(),
        3 => serde_json::from_value::<StepAnswer>(answer).is_ok(),
        4 => serde_json::from_value::<CharterAnswer>(answer).is_ok(),
        _ => serde_json::from_value::<GroupAnswer>(answer).is_ok(),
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
        let key =
            "(cases|terms|names|name|guard|reaches|term|sense|path|quote|id|text|so_that|readers|question|components|modules|[a-z]{1,3})";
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
        kind in 0..6usize,
        answer in json_value(),
    ) {
        reads(kind, answer);
    }

    #[test]
    fn an_unknown_field_is_always_turned_down(
        kind in 0..6usize,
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
    Stage4::new(
        &id("reports"),
        &anchored(),
        &facts(),
        &ladder(),
        &barrier(),
        &files(),
        Some(README),
    )
}

/// The line of `answers.jsonl` about `subject`.
fn line(subject: &[Id]) -> Line {
    let found = reference_answers()
        .into_iter()
        .find(|line| line.subject == subject);
    found.expect("answers.jsonl has a line about the subject of every task")
}

/// The right answer to `task`: its line of `answers.jsonl`, of its role,
/// or its unit's line for a repair.
fn right(task: &Task) -> Value {
    let line = line(&task.subject);
    assert!(task.role == Role::Repair || line.role == task.role);
    line.answer
}

/// report-jobs' vocabulary as a right answer gives it.
fn vocabulary() -> Value {
    line(&[id("reports")]).answer
}

/// The names answer giving each of `named`, a record and its name.
fn names(named: &[(&str, &str)]) -> Value {
    let given: Vec<Value> = (named.iter())
        .map(|(record, text)| json!({"id": record, "text": text}))
        .collect();
    json!({"names": given})
}

/// The name `answers.jsonl` gives `record`.
fn reference_name(record: &str) -> String {
    let mut answer: NamesAnswer = serde_json::from_value(line(&[id(record)]).answer).unwrap();
    assert_eq!(answer.names.len(), 1, "a names line holds one name");
    answer.names.remove(0).text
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
            return stage.finish(Asker::Build);
        }
        for task in &round {
            let accepted = stage.accept(task, &right(task));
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
    let vocabulary = render_vocabulary(&id("reports"), &anchored(), &files(), Some(README), &[]);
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
    let classes = classes();
    let childless = (classes.iter())
        .filter(|class| class.children.is_empty())
        .map(|class| render_steps(&[class], &[], &terms));
    let components = components();
    let split: Vec<&Component> = components.iter().collect();
    let grouped = render_group(&split, &facts(), &terms);
    let mut expected: Vec<Task> = (named.chain(summarized).chain(childless))
        .chain([grouped])
        .collect();
    expected.sort_by(|a, b| a.subject.cmp(&b.subject));
    assert_eq!(expected.len(), 53 + 6 + 5 + 1);
    assert_eq!(stage.ready_tasks(), expected);
}

/// Every round answered from `answers.jsonl` passes its checks the first
/// time, and stage 4 gives the names, summaries, step names, charters and
/// terms the reference holds, each term with its anchor.
#[test]
fn test_r5_the_reference_answers_pass_and_give_the_reference_records() {
    let finished = finish_rightly(stage()).unwrap();
    let reference = reference_records();
    let name_of = |id: &Id, name: &Option<Name>| {
        let name = name
            .clone()
            .expect("the reference names every record stage 4 names");
        (id.clone(), name)
    };
    let names: BTreeMap<Id, Name> = (reference.entities.iter().map(|r| name_of(&r.id, &r.name)))
        .chain(reference.ports.iter().map(|r| name_of(&r.id, &r.name)))
        .chain(reference.state_vars.iter().map(|r| name_of(&r.id, &r.name)))
        .chain(reference.predicates.iter().map(|r| name_of(&r.id, &r.name)))
        .chain(reference.moves.iter().map(|r| name_of(&r.id, &r.name)))
        .collect();
    assert_eq!(finished.names, names);
    let summaries: BTreeMap<Id, Summary> = (reference.behaviors.into_iter())
        .map(|b| {
            (
                b.id,
                b.summary.expect("the reference summarizes every behavior"),
            )
        })
        .collect();
    assert_eq!(finished.summaries, summaries);
    let steps: BTreeMap<Id, StepName> = (jsonl::read::<StepClass>(STEP_CLASSES).unwrap())
        .into_iter()
        .map(|class| {
            (
                class.id,
                class.name.expect("the reference names every class"),
            )
        })
        .collect();
    assert_eq!(finished.steps, steps);
    let charters: BTreeMap<Id, Charter> = (jsonl::read::<Level>(LEVELS).unwrap().into_iter())
        .map(|level| {
            let charter = level
                .charter
                .expect("the reference gives every level a charter");
            (level.id, charter)
        })
        .collect();
    assert_eq!(finished.charters, charters);
    let anchors: BTreeMap<Id, Anchor> = (jsonl::read::<Anchor>(ANCHORS).unwrap().into_iter())
        .map(|anchor| (anchor.id.clone(), anchor))
        .collect();
    let terms: Vec<(Term, Anchor)> = (jsonl::read::<Term>(TERMS).unwrap().into_iter())
        .map(|term| {
            let anchor = anchors[&term.id].clone();
            (term, anchor)
        })
        .collect();
    assert_eq!(finished.terms, terms);
    assert_eq!(finished.components, reference_components());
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
    let rendered = render_repair(&task, &gap(), &accepted.failures);
    assert_eq!(
        repair,
        Task {
            tries: 1,
            ..rendered
        }
    );
    assert!(repair.slice.contains(&gap().to_string()));
    for failure in &accepted.failures {
        assert!(repair.slice.contains(&failure.message));
    }
    assert_eq!(stage.ready_tasks().len(), 53 + 6 + 5 + 1);
}

#[test]
fn two_failures_then_a_right_answer_succeeds() {
    let mut stage = named_stage();
    fail_get_report(&mut stage, 2);
    let task = ready(&stage, GET_REPORT);
    let right = right(&task);
    assert_eq!(task.role, Role::Repair);
    let accepted = stage.accept(&task, &right);
    assert_eq!(accepted.items, [(task.key, right)]);
    assert!(finish_rightly(stage).is_ok());
}

#[test]
fn three_failures_then_a_right_answer_succeeds() {
    let mut stage = named_stage();
    fail_get_report(&mut stage, 3);
    let task = ready(&stage, GET_REPORT);
    let right = right(&task);
    let accepted = stage.accept(&task, &right);
    assert_eq!(messages(&accepted.failures), Vec::<String>::new());
    let finished = finish_rightly(stage).unwrap();
    assert_eq!(
        finished.summaries[&id(GET_REPORT)].call,
        canonical(&right).1
    );
}

#[test]
fn four_failures_give_summary_unchecked() {
    let mut stage = named_stage();
    let last = fail_get_report(&mut stage, 4);
    let asked = stage.ready_tasks();
    assert!(!asked.iter().any(|task| task.subject == [id(GET_REPORT)]));
    assert_eq!(asked.len(), 53 + 5 + 5 + 1);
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
    let again = ready(&stage, GET_REPORT);
    assert_eq!(
        again,
        Task {
            tries: 1,
            ..task.clone()
        }
    );
    assert_ne!(again.hash(), task.hash(), "the next try is its own task");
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
    let database = reference_name(DATABASE);
    let updated_at = reference_name(UPDATED_AT);
    let answer = names(&[(DATABASE, &database), (UPDATED_AT, &updated_at)]);
    let accepted = stage.accept(&packed(&[DATABASE, STATUS, UPDATED_AT]), &answer);
    assert_eq!(
        accepted.items,
        [
            (name_key(DATABASE), names(&[(DATABASE, &database)])),
            (name_key(UPDATED_AT), names(&[(UPDATED_AT, &updated_at)])),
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
    assert_eq!(ready(&stage, STATUS), Task { tries: 1, ..repair });
    let finished = finish_rightly(stage).unwrap();
    let call_of_its_own = canonical(&names(&[(DATABASE, &database)])).1;
    assert_eq!(finished.names[&id(DATABASE)].call, call_of_its_own);
}

#[test]
fn an_extra_id_in_a_packed_answer_fails_the_ids_check() {
    let mut stage = named_stage();
    let database = reference_name(DATABASE);
    let status = reference_name(STATUS);
    let extra = "reports/db/store:report";
    let answer = names(&[(DATABASE, &database), (STATUS, &status), (extra, "Reports")]);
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
fn names_are_packed_size_to_a_task_where_the_first_of_each_was() {
    let mut stage = named_stage();
    let summary = ready(&stage, GET_REPORT);
    let (database, status) = (ready(&stage, DATABASE), ready(&stage, STATUS));
    let round = [
        database.clone(),
        summary.clone(),
        status.clone(),
        ready(&stage, UPDATED_AT),
    ];
    assert_eq!(stage.pack(round.to_vec(), 1), round);
    assert_eq!(
        stage.pack(round.to_vec(), 2),
        [packed(&[DATABASE, STATUS]), summary, packed(&[UPDATED_AT])]
    );
    stage.accept(&database, &names(&[]));
    let repair = ready(&stage, DATABASE);
    assert_eq!(
        stage.pack(vec![repair.clone(), status], 2),
        [repair, packed(&[STATUS])],
        "a repair is asked alone"
    );
}

#[test]
fn a_packed_task_is_about_each_of_its_names_units() {
    let stage = named_stage();
    let keys = stage.units(&packed(&[DATABASE, STATUS]));
    assert_eq!(keys, [name_key(DATABASE), name_key(STATUS)]);
    let summary = ready(&stage, GET_REPORT);
    assert_eq!(stage.units(&summary), [summary.key]);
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
        assert_eq!(ready(&stage, record), Task { tries: 1, ..repair });
    }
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
        stage.finish(Asker::Build).unwrap_err(),
        [unchecked("reports", Code::TermUnchecked, &last.join("; "))]
    );
}

#[test]
#[should_panic(expected = "finish follows the last round, when no task is ready")]
fn finishing_before_the_last_round_is_a_bug() {
    let _ = stage().finish(Asker::Build);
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

#[test]
fn a_cached_answer_that_passes_settles_its_unit() {
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    assert_eq!(
        messages(&stage.recheck(&task, &vocabulary())),
        Vec::<String>::new()
    );
    assert_eq!(stage.ready_tasks(), named_stage().ready_tasks());
}

#[test]
fn a_cached_answer_that_fails_counts_no_try() {
    let mut stage = named_stage();
    let task = ready(&stage, GET_REPORT);
    assert!(!stage.recheck(&task, &gap()).is_empty());
    assert_eq!(ready(&stage, GET_REPORT), task);
    fail_get_report(&mut stage, 3);
    let repair = ready(&stage, GET_REPORT);
    assert_eq!(
        messages(&stage.accept(&repair, &right(&repair)).failures),
        Vec::<String>::new()
    );
}

/// report-jobs' vocabulary answer, its terms as written.
fn vocabulary_terms() -> Vec<TermAnswer> {
    serde_json::from_value::<VocabularyAnswer>(vocabulary())
        .unwrap()
        .terms
}

#[test]
fn a_stale_vocabulary_keeps_the_first_of_each_term_that_holds_and_is_added_to() {
    let mut terms = vocabulary_terms();
    let dropped = terms.remove(0);
    let kept = terms.clone();
    let broken = TermAnswer {
        quote: "a line in no file".to_owned(),
        ..dropped.clone()
    };
    let repeated = TermAnswer {
        sense: "the same term again".to_owned(),
        ..terms[0].clone()
    };
    terms.insert(0, broken);
    terms.push(repeated);
    let cached = serde_json::to_value(VocabularyAnswer { terms }).unwrap();
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    assert!(!stage.recheck(&task, &cached).is_empty());
    let asked = render_vocabulary(&id("reports"), &anchored(), &files(), Some(README), &kept);
    assert!(asked.slice.contains("<kept-terms>"));
    assert_eq!(asked.key, task.key);
    assert_eq!(stage.ready_tasks(), std::slice::from_ref(&asked));
    let fresh = serde_json::to_value(VocabularyAnswer {
        terms: vec![dropped.clone()],
    })
    .unwrap();
    let accepted = stage.accept(&asked, &fresh);
    assert_eq!(messages(&accepted.failures), Vec::<String>::new());
    let whole = VocabularyAnswer {
        terms: kept.into_iter().chain([dropped]).collect(),
    };
    let own = serde_json::to_value(whole).unwrap();
    assert_eq!(accepted.items, [(task.key, own)]);
}

#[test]
fn a_stale_vocabulary_off_its_schema_keeps_nothing() {
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    assert!(!stage.recheck(&task, &json!({"terms": 3})).is_empty());
    assert_eq!(stage.ready_tasks(), [task]);
}

/// It keeps stage 6's default split, unnamed, as no group is asked.
#[test]
fn a_stage_with_nothing_to_name_or_summarize_asks_nothing() {
    let mut derived = anchored();
    derived.entities.clear();
    derived.ports.clear();
    derived.state_vars.clear();
    derived.predicates.clear();
    derived.moves.clear();
    let barrier = BTreeSet::new();
    let helper = Component {
        id: id("reports/component:helper"),
        unit: id("reports/unit:reports"),
        modules: ["helper".to_owned()].into(),
    };
    let ladder = Ladder {
        levels: Vec::new(),
        classes: Vec::new(),
        components: vec![helper.clone()],
        warnings: Vec::new(),
    };
    let (system, facts) = (id("reports"), Facts::default());
    let summarized = Stage4::new(&system, &derived, &facts, &ladder, &barrier, &files(), None);
    assert_eq!(summarized.ready_tasks().len(), 1);
    derived.behaviors.clear();
    let stage = Stage4::new(&system, &derived, &facts, &ladder, &barrier, &files(), None);
    assert_eq!(stage.ready_tasks(), []);
    let finished = stage.finish(Asker::Build).unwrap();
    assert!(finished.names.is_empty() && finished.summaries.is_empty());
    assert!(finished.steps.is_empty() && finished.charters.is_empty());
    assert_eq!(finished.terms, []);
    assert_eq!(finished.components, [helper.entity()]);
}

/// Stage 4 of report-jobs whose cached vocabulary failed its recheck for
/// its first term alone, with its vocabulary task and the terms it keeps.
fn kept_stage() -> (Stage4, Task, Vec<TermAnswer>) {
    let mut terms = vocabulary_terms();
    terms[0].quote = "a line in no file".to_owned();
    let kept = terms[1..].to_vec();
    let cached = serde_json::to_value(VocabularyAnswer { terms }).unwrap();
    let mut stage = stage();
    let task = stage.ready_tasks().remove(0);
    assert!(!stage.recheck(&task, &cached).is_empty());
    (stage, task, kept)
}

/// The kept terms as the vocabulary's own answer.
fn kept_answer(kept: &[TermAnswer]) -> Value {
    serde_json::to_value(VocabularyAnswer {
        terms: kept.to_vec(),
    })
    .unwrap()
}

/// The warning of a vocabulary keyed `key` that stands on its `kept` terms
/// after its last try to add to them failed with `last`.
fn kept_warning(key: &str, kept: usize, last: &str) -> Diagnostic {
    Diagnostic {
        id: Some(id("reports")),
        code: Code::TermAdditionUnchecked,
        at: None,
        message: format!(
            "the LLM gave no terms to add to the {kept} kept ones that pass their checks in 4 \
             tries, the last failing with: {last}; the kept terms stand; to ask for more, delete \
             `.mental/cache/{key}.json` and build again"
        ),
    }
}

/// A term is dropped only when its anchor breaks: a vocabulary whose
/// additions fail their last try keeps the terms that hold, and its names
/// and summaries are asked with them.
#[test]
fn four_failing_additions_settle_the_vocabulary_on_its_kept_terms() {
    let (mut stage, task, kept) = kept_stage();
    let nowhere = json!({"terms": [{
        "term": "nowhere", "sense": "A file that is not there.",
        "path": "src/app/nowhere.py", "quote": "nowhere = 1"
    }]});
    let mut tries = Vec::new();
    for _ in 0..4 {
        tries.push(stage.accept(&stage.ready_tasks()[0], &nowhere));
    }
    let last = tries.pop().unwrap();
    assert!(tries.iter().all(|accepted| accepted.items.is_empty()));
    let own = kept_answer(&kept);
    assert_eq!(last.items, [(task.key.clone(), own.clone())]);
    let roles: BTreeSet<Role> = stage.ready_tasks().iter().map(|task| task.role).collect();
    assert_eq!(
        roles,
        BTreeSet::from([Role::Name, Role::Summarize, Role::Step, Role::Group])
    );
    let finished = finish_rightly(stage).unwrap();
    let call = canonical(&own).1;
    assert_eq!(finished.terms.len(), kept.len());
    assert!(finished.terms.iter().all(|(term, _)| term.call == call));
    let failed = messages(&last.failures).join("; ");
    assert_eq!(
        finished.warnings,
        [kept_warning(&task.key, kept.len(), &failed)]
    );
}

#[test]
fn a_refused_last_try_settles_the_vocabulary_on_its_kept_terms() {
    let (mut stage, task, kept) = kept_stage();
    for _ in 0..3 {
        let accepted = stage.fail(&stage.ready_tasks()[0], "the LLM refused");
        assert!(accepted.items.is_empty() && accepted.failures.is_empty());
    }
    let accepted = stage.fail(&stage.ready_tasks()[0], "the answer hit max_tokens");
    assert_eq!(accepted.items, [(task.key.clone(), kept_answer(&kept))]);
    assert_eq!(
        finish_rightly(stage).unwrap().warnings,
        [kept_warning(
            &task.key,
            kept.len(),
            "the answer hit max_tokens"
        )]
    );
}

/// A replayed answer is the whole vocabulary, so it repeats the kept terms:
/// each repeated verbatim is the kept term, not a second one.
#[test]
fn a_whole_vocabulary_that_fixes_a_kept_vocabulary_is_accepted_whole() {
    let (mut stage, task, kept) = kept_stage();
    let terms = vocabulary_terms();
    let whole = serde_json::to_value(VocabularyAnswer {
        terms: terms.clone(),
    })
    .unwrap();
    let accepted = stage.accept(&task, &whole);
    assert_eq!(messages(&accepted.failures), Vec::<String>::new());
    let own = kept_answer(
        &kept
            .into_iter()
            .chain([terms[0].clone()])
            .collect::<Vec<_>>(),
    );
    assert_eq!(accepted.items, [(task.key, own)]);
    let finished = finish_rightly(stage).unwrap();
    assert_eq!(finished.terms.len(), terms.len());
    assert_eq!(finished.warnings, []);
}

/// A kept term stands as it is, so an answer can't give its ID another
/// sense, path or quote.
#[test]
fn a_term_with_a_kept_terms_id_and_other_words_fails_the_vocabulary_check() {
    let (mut stage, task, kept) = kept_stage();
    let changed = TermAnswer {
        sense: "Another sense.".to_owned(),
        ..kept[0].clone()
    };
    let answer = serde_json::to_value(VocabularyAnswer {
        terms: vec![changed],
    })
    .unwrap();
    let accepted = stage.accept(&task, &answer);
    assert_eq!(accepted.items, []);
    let id = format!(
        "reports/term:{}",
        mental_model::slugify(&kept[0].term).unwrap().as_str()
    );
    assert_eq!(
        messages(&accepted.failures),
        [format!(
            "vocabulary: the term `{term}` has the ID `{id}` of the kept term `{term}`, which \
             stands as it is; leave it out of the answer, or add a term with another ID",
            term = kept[0].term
        )]
    );
}

const GET_REPORT_NONE: &str = "reports/level:activation/class:api-get-report-none";
const CREATE_REPORT_NONE: &str = "reports/level:activation/class:api-create-report-none";
const CREATE_REPORT_COMMIT: &str =
    "reports/level:activation/class:api-create-report-callee-s-commit";
const GET_REPORT_GOAL: &str = "reports/level:goal/class:client-api-get-report";
const CREATE_REPORT_GOAL: &str = "reports/level:goal/class:client-api-create-report";
const DONE: &str = "reports/level:outcome/class:report-status-done";
const OUTCOME_LEVEL: &str = "reports/level:outcome";
const GOAL_LEVEL: &str = "reports/level:goal";
const ACTIVATION_LEVEL: &str = "reports/level:activation";
const MOVE_LEVEL: &str = "reports/level:move";

/// Stage 4 of report-jobs answered rightly, round by round, until the
/// round that first asks about `subject`.
fn asking(subject: &str) -> Stage4 {
    let mut stage = stage();
    loop {
        let round = stage.ready_tasks();
        assert!(!round.is_empty(), "no round asks about {subject}");
        if round.iter().any(|task| task.subject == [id(subject)]) {
            return stage;
        }
        for task in &round {
            let accepted = stage.accept(task, &right(task));
            assert_eq!(messages(&accepted.failures), Vec::<String>::new());
        }
    }
}

/// The step names answer giving `class` the name `text`, for `so_that`.
fn step(class: &str, text: &str, so_that: &str) -> Value {
    json!({"names": [{"id": class, "text": text, "so_that": so_that}]})
}

/// The step task about `class`, when it is ready, answered with `answer`:
/// the failures.
fn answer_step(stage: &mut Stage4, class: &str, answer: &Value) -> Vec<Failure> {
    stage.accept(&ready(stage, class), answer).failures
}

/// A goal's task shows each of its activation classes with the name and
/// purpose its answer gave; an activation's shows each move with its name.
#[test]
fn step_task_lists_a_class_with_its_children_s_names() {
    let stage = asking(CREATE_REPORT_GOAL);
    let classes = classes();
    let class = |id: &str| classes.iter().find(|c| c.id.as_str() == id).unwrap();
    let goal = class(CREATE_REPORT_GOAL);
    let answers: Vec<(Id, StepAnswer)> = (reference_answers().into_iter())
        .filter(|line| line.role == Role::Step)
        .map(|line| {
            (
                line.subject[0].clone(),
                serde_json::from_value(line.answer).unwrap(),
            )
        })
        .collect();
    let named: Vec<Named> = (goal.children.iter())
        .map(|child| {
            let (_, answer) = answers.iter().find(|(id, _)| id == child).unwrap();
            Named {
                id: child,
                name: &answer.names[0].text,
                so_that: Some(&answer.names[0].so_that),
            }
        })
        .collect();
    let task = ready(&stage, CREATE_REPORT_GOAL);
    assert_eq!(task, render_steps(&[goal], &named, &reference_terms()));
    assert!(task.slice.contains(
        r#"{"id":"reports/level:activation/class:api-create-report-none","name":"Create no new report","so_that":"So that a repeated or wrong request leaves the reports as they are."}"#
    ));
    let stage = asking(CREATE_REPORT_COMMIT);
    let task = ready(&stage, CREATE_REPORT_COMMIT);
    let made = "reports/api/beh:create-report/move:callee-s-commit";
    let name = reference_name(made);
    let child = format!(r#"{{"id":"{made}","name":"{name}"}}"#);
    assert!(task.slice.contains(&child), "{}", task.slice);
    insta::assert_snapshot!(rendered(&task));
}

/// A class's unit opens in the round after its last child is named: the
/// activations that close no move with the names, the others and the goal
/// whose one activation closes none after their moves, the other goals
/// after their activations, and the outcomes after their goals. A level's
/// charter opens in the round after its last class is named, the move
/// level's after the names. Each unit is asked once, so a move named in
/// the names round is never asked again.
#[test]
fn step_and_charter_units_open_after_what_they_hold_is_named() {
    let mut stage = stage();
    let mut rounds: Vec<BTreeSet<String>> = Vec::new();
    let mut asked: Vec<Id> = Vec::new();
    loop {
        let round = stage.ready_tasks();
        if round.is_empty() {
            break;
        }
        let above = (round.iter()).filter(|task| matches!(task.role, Role::Step | Role::Charter));
        rounds.push(above.map(|task| task.subject[0].to_string()).collect());
        for task in &round {
            asked.extend(task.subject.iter().cloned());
            stage.accept(task, &right(task));
        }
    }
    let once: BTreeSet<&Id> = asked.iter().collect();
    assert_eq!(once.len(), asked.len());
    assert_eq!(
        asked
            .iter()
            .filter(|id| id.kind() == Some(Kind::Move))
            .count(),
        anchored().moves.len()
    );
    let activation = |slug: &str| format!("reports/level:activation/class:{slug}");
    let goal = |slug: &str| format!("reports/level:goal/class:{slug}");
    let generate = "worker-generate-report-callee-s-commit-0-callee-s-commit-";
    let expected: Vec<BTreeSet<String>> = vec![
        BTreeSet::new(),
        [
            "api-create-report-none",
            "api-get-report-none",
            "command-retry-none",
            "scheduler-requeue-stuck-none",
            "worker-generate-report-none",
        ]
        .map(activation)
        .into(),
        [
            activation("api-create-report-callee-s-commit"),
            activation("command-retry-callee-s-commit"),
            activation(&format!("{generate}1")),
            activation(&format!("{generate}2")),
            activation("worker-requeue-stuck-callee-s-commit"),
            goal("client-api-get-report"),
            MOVE_LEVEL.to_owned(),
        ]
        .into(),
        [
            goal("client-api-create-report"),
            goal("clock-scheduler-requeue-stuck"),
            goal("operator-command-retry"),
            ACTIVATION_LEVEL.to_owned(),
        ]
        .into(),
        [
            DONE,
            "reports/level:outcome/class:report-status-failed",
            GOAL_LEVEL,
        ]
        .map(str::to_owned)
        .into(),
        [OUTCOME_LEVEL.to_owned()].into(),
    ];
    assert_eq!(rounds, expected);
}

/// A class whose child has no name yet asks nothing, even when its other
/// children are named: a failed move name holds its activation back.
#[test]
fn a_step_unit_waits_while_a_child_s_name_is_repaired() {
    let mut stage = named_stage();
    let made = "reports/api/beh:create-report/move:callee-s-commit";
    for task in stage.ready_tasks() {
        let answer = if task.subject == [id(made)] {
            names(&[])
        } else {
            right(&task)
        };
        stage.accept(&task, &answer);
    }
    let asked: Vec<Id> = stage
        .ready_tasks()
        .into_iter()
        .flat_map(|t| t.subject)
        .collect();
    assert!(asked.contains(&id(made)));
    assert!(!asked.contains(&id(CREATE_REPORT_COMMIT)));
    assert!(asked.contains(&id(GET_REPORT_GOAL)));
}

/// A name says only what its class's children touch: "pending" is the
/// value the create-report commit writes, so the activation that makes it
/// may say it and the one that makes no move may not.
#[test]
fn a_step_name_saying_a_guarded_phrase_outside_its_children_s_footprints_is_repaired() {
    let mut stage = named_stage();
    let text = "Create a pending report";
    let so_that = "So that a worker can generate the report.";
    let failures = answer_step(
        &mut stage,
        CREATE_REPORT_NONE,
        &step(CREATE_REPORT_NONE, text, so_that),
    );
    assert_eq!(
        messages(&failures),
        [format!(
            "names: the name `{text}` of `{CREATE_REPORT_NONE}` says `pending`, which the record \
             does not read, write or reach; name only what it touches"
        )]
    );
    assert_eq!(failures[0].check, Check::Names);
    assert_eq!(ready(&stage, CREATE_REPORT_NONE).role, Role::Repair);
}

#[test]
fn a_step_name_saying_a_guarded_phrase_its_children_touch_passes() {
    let mut stage = asking(CREATE_REPORT_COMMIT);
    let text = "Create a pending report";
    let so_that = "So that a worker can generate the report.";
    let answer = step(CREATE_REPORT_COMMIT, text, so_that);
    assert_eq!(
        messages(&answer_step(&mut stage, CREATE_REPORT_COMMIT, &answer)),
        Vec::<String>::new()
    );
    let finished = finish_rightly(stage).unwrap();
    let expected = StepName {
        text: text.to_owned(),
        so_that: so_that.to_owned(),
        call: canonical(&answer).1,
    };
    assert_eq!(finished.steps[&id(CREATE_REPORT_COMMIT)], expected);
}

/// A goal's name is checked for both, and each failing check is said.
#[test]
fn a_goal_name_saying_a_barrier_word_is_repaired() {
    let mut stage = asking(GET_REPORT_GOAL);
    let text = "Read a pending report from the db";
    let answer = step(GET_REPORT_GOAL, text, "So that the client knows.");
    let failures = answer_step(&mut stage, GET_REPORT_GOAL, &answer);
    let checks: Vec<Check> = failures.iter().map(|failure| failure.check).collect();
    assert_eq!(checks, [Check::Names, Check::Barrier]);
    assert_eq!(
        failures[1].message,
        format!(
            "barrier: the name or purpose of `{GET_REPORT_GOAL}` says `db`, the name of a system \
             or a package the project uses, which a goal or an outcome never says; name the step \
             in the words of the people it serves"
        )
    );
    assert_eq!(ready(&stage, GET_REPORT_GOAL).role, Role::Repair);
}

/// The barrier holds for the purpose too.
#[test]
fn an_outcome_name_saying_celery_is_repaired() {
    let mut stage = asking(DONE);
    let answer = step(
        DONE,
        "Deliver a report",
        "So that Celery and SQLAlchemy finish the job.",
    );
    let failures = answer_step(&mut stage, DONE, &answer);
    assert_eq!(
        messages(&failures),
        [format!(
            "barrier: the name or purpose of `{DONE}` says `celery`, `sqlalchemy`, the name of a \
             system or a package the project uses, which a goal or an outcome never says; name \
             the step in the words of the people it serves"
        )]
    );
    assert_eq!(failures[0].check, Check::Barrier);
    assert_eq!(ready(&stage, DONE).role, Role::Repair);
}

#[test]
fn an_activation_name_may_say_a_barrier_word() {
    let mut stage = named_stage();
    let answer = step(
        GET_REPORT_NONE,
        "Read a report from the db",
        "So that celery is idle.",
    );
    assert_eq!(
        messages(&answer_step(&mut stage, GET_REPORT_NONE, &answer)),
        Vec::<String>::new()
    );
}

#[test]
fn step_unchecked_after_three_repairs() {
    let mut stage = named_stage();
    let wrong = step(GET_REPORT_NONE, "123", "So that.");
    let mut last = Vec::new();
    for _ in 0..4 {
        last = messages(&answer_step(&mut stage, GET_REPORT_NONE, &wrong));
    }
    assert_eq!(
        last,
        [format!(
            "names: the name `123` of `{GET_REPORT_NONE}` has no ASCII letter; name the record in \
             words"
        )]
    );
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(
            GET_REPORT_NONE,
            Code::StepUnchecked,
            &last.join("; ")
        )]
    );
}

/// Step names are packed among themselves, apart from the names, each
/// pack where its first task was.
#[test]
fn step_names_are_packed_apart_from_names() {
    let stage = named_stage();
    let (database, status) = (ready(&stage, DATABASE), ready(&stage, STATUS));
    let (create, get) = (
        ready(&stage, CREATE_REPORT_NONE),
        ready(&stage, GET_REPORT_NONE),
    );
    let round = [create.clone(), database, get, status];
    let classes = classes();
    let class = |id: &str| classes.iter().find(|c| c.id.as_str() == id).unwrap();
    let both = render_steps(
        &[class(CREATE_REPORT_NONE), class(GET_REPORT_NONE)],
        &[],
        &reference_terms(),
    );
    assert_eq!(
        stage.pack(round.to_vec(), 2),
        [both.clone(), packed(&[DATABASE, STATUS])]
    );
    assert_eq!(
        stage.units(&both),
        [
            key(&["step", CREATE_REPORT_NONE]),
            key(&["step", GET_REPORT_NONE])
        ]
    );
    assert_eq!(stage.pack(vec![create.clone()], 2), [create]);
}

/// The charter answer giving `readers` and `question`.
fn charter(readers: &str, question: &str) -> Value {
    json!({"readers": readers, "question": question})
}

/// The goal level's charter task shows the level and each goal class with
/// the name and purpose its answer gave; the move level's shows each move
/// with its name.
#[test]
fn charter_task_renders_its_level_s_kind_and_classes() {
    let stage = asking(GOAL_LEVEL);
    let levels = levels();
    let level = (levels.iter())
        .find(|level| level.id.as_str() == GOAL_LEVEL)
        .unwrap();
    let reference: Vec<StepClass> = jsonl::read(STEP_CLASSES).unwrap();
    let named: Vec<Named> = (reference.iter())
        .filter(|class| class.id.parent().as_ref() == Some(&level.id))
        .map(|class| {
            let name = class.name.as_ref().unwrap();
            Named {
                id: &class.id,
                name: &name.text,
                so_that: Some(&name.so_that),
            }
        })
        .collect();
    assert_eq!(named.len(), 4);
    let task = ready(&stage, GOAL_LEVEL);
    assert_eq!(task, render_charter(level, &named, &reference_terms()));
    assert_eq!(
        (task.role, task.key.as_str()),
        (Role::Charter, key(&["charter", GOAL_LEVEL]).as_str())
    );
    assert!(
        task.slice
            .contains(r#"{"id":"reports/level:goal","kind":"goal"}"#)
    );
    assert!(task.slice.contains(
        r#"{"id":"reports/level:goal/class:client-api-get-report","name":"Check on a report","so_that":"So that the client knows whether its report is ready."}"#
    ));
    insta::assert_snapshot!(rendered(&task));
    let stage = asking(MOVE_LEVEL);
    let task = ready(&stage, MOVE_LEVEL);
    assert!(
        task.slice
            .contains(r#"{"id":"reports/level:move","kind":"move"}"#)
    );
    for made in &anchored().moves {
        let name = reference_name(made.id.as_str());
        let line = format!(r#"{{"id":"{}","name":"{name}"}}"#, made.id);
        assert!(task.slice.contains(&line), "{}", task.slice);
    }
}

/// F10: a charter whose question has no letter fails the names check and
/// is asked again as its repair, whose right answer gives the charter.
#[test]
fn charter_with_an_empty_question_is_repaired() {
    let mut stage = asking(MOVE_LEVEL);
    let task = ready(&stage, MOVE_LEVEL);
    let empty = charter("Developers chasing a concurrency problem", "");
    let accepted = stage.accept(&task, &empty);
    assert_eq!(accepted.items, []);
    assert_eq!(
        messages(&accepted.failures),
        [format!(
            "names: `{MOVE_LEVEL}`'s charter has no ASCII letter in its question; ask in words \
             what the level answers"
        )]
    );
    assert_eq!(accepted.failures[0].check, Check::Names);
    let repair = ready(&stage, MOVE_LEVEL);
    let rendered = render_repair(&task, &empty, &accepted.failures);
    assert_eq!(
        repair,
        Task {
            tries: 1,
            ..rendered
        }
    );
    let right = right(&repair);
    let accepted = stage.accept(&repair, &right);
    assert_eq!(accepted.items, [(task.key, right.clone())]);
    let finished = finish_rightly(stage).unwrap();
    let expected = Charter {
        readers: right["readers"].as_str().unwrap().to_owned(),
        question: right["question"].as_str().unwrap().to_owned(),
        call: canonical(&right).1,
    };
    assert_eq!(finished.charters[&id(MOVE_LEVEL)], expected);
}

/// F10: a charter whose readers and question both fail is unchecked after
/// its last repair, each failure said.
#[test]
fn charter_unchecked_after_three_repairs() {
    let mut stage = asking(MOVE_LEVEL);
    let wrong = charter("", "?");
    let mut last = Vec::new();
    for _ in 0..4 {
        last = messages(&stage.accept(&ready(&stage, MOVE_LEVEL), &wrong).failures);
    }
    assert_eq!(
        last,
        [
            format!(
                "names: `{MOVE_LEVEL}`'s charter has no ASCII letter in its readers; say in \
                 words who reads the level"
            ),
            format!(
                "names: `{MOVE_LEVEL}`'s charter has no ASCII letter in its question; ask in \
                 words what the level answers"
            ),
        ]
    );
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(
            MOVE_LEVEL,
            Code::CharterUnchecked,
            &last.join("; ")
        )]
    );
}

const APP_API: &str = "reports/component:app-api";
const APP_MODELS: &str = "reports/component:app-models";

/// The group answer giving each of `boxes`, a name and its modules.
fn group(boxes: &[(&str, &[&str])]) -> Value {
    let given: Vec<Value> = (boxes.iter())
        .map(|(name, modules)| json!({"name": name, "modules": modules}))
        .collect();
    json!({"components": given})
}

/// report-jobs' reference boxes, with `changed` in place of the box of
/// its first module.
fn reference_group_but(changed: (&str, &[&str])) -> Value {
    let mut boxes: Vec<(&str, &[&str])> = vec![
        ("Report routes", &["app.api"]),
        ("Retry command", &["app.cli"]),
        ("Report and order tables", &["app.models"]),
        ("Report worker tasks", &["app.tasks"]),
    ];
    let at = (boxes.iter())
        .position(|(_, modules)| modules[0] == changed.1[0])
        .unwrap();
    boxes[at] = changed;
    group(&boxes)
}

/// Answers the group task of `stage` with `answer`; the failures.
fn answer_group(stage: &mut Stage4, answer: &Value) -> Vec<String> {
    let task = ready(stage, APP_API);
    messages(&stage.accept(&task, answer).failures)
}

/// The group task shows the default split, each module's component, and
/// no call edge, as report-jobs' handlers call no function of another
/// module; it is asked once per build unit with the names, of the strong
/// model.
#[test]
fn group_task_shows_the_default_split() {
    let stage = named_stage();
    let task = ready(&stage, APP_API);
    let ids = ["group", APP_API, "reports/component:app-cli", APP_MODELS];
    let ids = [&ids[..], &["reports/component:app-tasks"]].concat();
    assert_eq!(
        (task.role, task.key.as_str(), task.model),
        (Role::Group, key(&ids).as_str(), "claude-sonnet-5-5")
    );
    assert!(task.slice.contains(
        r#"{"id":"reports/component:app-models","unit":"reports/unit:reports","modules":["app.models"]}"#
    ));
    insta::assert_snapshot!(rendered(&task));
}

/// A call between two modules of the split is an edge, shown once; a call
/// within one module, to or from a module outside the split, or of
/// another build unit, is none.
#[test]
fn group_task_shows_each_call_between_two_modules_once() {
    let call = |n: usize, from: &str, to: &str| Call {
        id: id(&format!(
            "reports/unit:{}/call:c{n}",
            if n == 7 { "other" } else { "reports" }
        )),
        from: Definition {
            module: from.to_owned(),
            name: "f".to_owned(),
        },
        to: Definition {
            module: to.to_owned(),
            name: "g".to_owned(),
        },
        sites: BTreeSet::new(),
        source: Source::Extractor,
    };
    let facts = Facts {
        calls: vec![
            call(1, "app.api", "app.models"),
            call(2, "app.api", "app.models"),
            call(3, "app.api", "app.api"),
            call(4, "app.api", "app.db"),
            call(5, "app.db", "app.api"),
            call(6, "app.tasks", "app.cli"),
            call(7, "app.tasks", "app.models"),
        ],
        ..facts()
    };
    let components = components();
    let split: Vec<&Component> = components.iter().collect();
    let task = render_group(&split, &facts, &reference_terms());
    let calls = (task.slice.split("<calls>\n").nth(1))
        .and_then(|rest| rest.split("</calls>").next())
        .unwrap();
    assert_eq!(
        calls,
        "{\"from\":\"app.api\",\"to\":\"app.models\"}\n{\"from\":\"app.tasks\",\"to\":\"app.cli\"}\n"
    );
}

/// A passing answer that merges two modules gives one box under the ID of
/// its first module, named, its call the answer's hash.
#[test]
fn group_answer_merging_two_modules_gives_one_component() {
    let mut stage = named_stage();
    let merged = group(&[
        ("Report routes and retry command", &["app.cli", "app.api"]),
        ("Report and order tables", &["app.models"]),
        ("Report worker tasks", &["app.tasks"]),
    ]);
    assert_eq!(answer_group(&mut stage, &merged), Vec::<String>::new());
    let finished = finish_rightly(stage).unwrap();
    let call = canonical(&merged).1;
    let component = |at: &str, modules: &[&str], text: &str| Entity {
        id: id(at),
        kind: EntityKind::Component {
            unit: id("reports/unit:reports"),
            modules: modules.iter().map(|m| (*m).to_owned()).collect(),
        },
        name: Some(Name {
            text: text.to_owned(),
            call: call.clone(),
        }),
    };
    assert_eq!(
        finished.components,
        [
            component(
                APP_API,
                &["app.api", "app.cli"],
                "Report routes and retry command"
            ),
            component(APP_MODELS, &["app.models"], "Report and order tables"),
            component(
                "reports/component:app-tasks",
                &["app.tasks"],
                "Report worker tasks"
            ),
        ]
    );
}

/// F11: an answer that leaves a module out goes back as a repair, whose
/// right answer gives the reference's components.
#[test]
fn group_answer_leaving_a_module_out_is_repaired() {
    let mut stage = named_stage();
    let task = ready(&stage, APP_API);
    let short = group(&[
        ("Report routes", &["app.api"]),
        ("Report and order tables", &["app.models"]),
        ("Report worker tasks", &["app.tasks"]),
    ]);
    let accepted = stage.accept(&task, &short);
    assert_eq!(accepted.items, []);
    assert_eq!(
        messages(&accepted.failures),
        [
            "IDs: the answer leaves out the module `app.cli`; put every module the task lists in \
          one box"
        ]
    );
    let repair = ready(&stage, APP_API);
    let rendered = render_repair(&task, &short, &accepted.failures);
    assert_eq!(
        repair,
        Task {
            tries: 1,
            ..rendered
        }
    );
    let right = right(&repair);
    let accepted = stage.accept(&repair, &right);
    assert_eq!(accepted.items, [(task.key, right)]);
    let finished = finish_rightly(stage).unwrap();
    assert_eq!(finished.components, reference_components());
}

/// F11: a module in two boxes, or twice in one, is repaired.
#[test]
fn group_answer_putting_a_module_in_two_boxes_is_repaired() {
    let mut stage = named_stage();
    let twice = reference_group_but(("Report routes", &["app.api", "app.cli"]));
    assert_eq!(
        answer_group(&mut stage, &twice),
        ["IDs: the answer lists the module `app.cli` 2 times; put each module in exactly one box"]
    );
    let doubled = reference_group_but(("Report routes", &["app.api", "app.api"]));
    assert_eq!(
        answer_group(&mut stage, &doubled),
        ["IDs: the answer lists the module `app.api` 2 times; put each module in exactly one box"]
    );
}

/// F11: a module the task does not list, and a box with no module, are
/// repaired.
#[test]
fn group_answer_naming_an_unknown_module_is_repaired() {
    let mut stage = named_stage();
    let unknown = reference_group_but(("Report routes", &["app.api", "app.nowhere"]));
    assert_eq!(
        answer_group(&mut stage, &unknown),
        [
            "IDs: the answer lists the module `app.nowhere`, which the task does not list; put \
          only the modules it lists in boxes"
        ]
    );
    let mut empty = reference_group_but(("Report routes", &["app.api"]));
    let boxes = empty["components"].as_array_mut().unwrap();
    boxes.push(json!({"name": "Nothing", "modules": []}));
    assert_eq!(
        answer_group(&mut stage, &empty),
        ["IDs: the box `Nothing` holds no module; give each box a module"]
    );
}

/// F11: a box whose name says a phrase its modules never touch is
/// repaired: no module of `app.models` retries.
#[test]
fn group_box_name_failing_name_truth_is_repaired() {
    let mut stage = named_stage();
    let wrong = reference_group_but(("Retry tables", &["app.models"]));
    assert_eq!(
        answer_group(&mut stage, &wrong),
        [format!(
            "names: the name `Retry tables` of `{APP_MODELS}` says `retry`, which the record \
             does not read, write or reach; name only what it touches"
        )]
    );
    let nameless = reference_group_but(("42", &["app.models"]));
    assert_eq!(
        answer_group(&mut stage, &nameless),
        [format!(
            "names: the name `42` of `{APP_MODELS}` has no ASCII letter; name the record in words"
        )]
    );
}

/// Two boxes splitting the modules of one default component, which share
/// a slug, would take one ID, and are repaired; each build unit is grouped
/// by its own task, about its own modules.
#[test]
fn each_build_unit_is_grouped_alone_and_a_shared_slug_stays_in_one_box() {
    let component = |at: &str, unit: &str, modules: &[&str]| Component {
        id: id(at),
        unit: id(unit),
        modules: modules.iter().map(|m| (*m).to_owned()).collect(),
    };
    let ladder = Ladder {
        components: vec![
            component(APP_API, "reports/unit:reports", &["app.api", "app_api"]),
            component(APP_MODELS, "reports/unit:reports", &["app.models"]),
            component("reports/component:jobs", "reports/unit:other", &["jobs"]),
        ],
        ..ladder()
    };
    let mut stage = Stage4::new(
        &id("reports"),
        &anchored(),
        &facts(),
        &ladder,
        &barrier(),
        &files(),
        Some(README),
    );
    stage.accept(&stage.ready_tasks()[0], &vocabulary());
    let other = ready(&stage, "reports/component:jobs");
    assert!(other.slice.contains(r#""modules":["jobs"]"#));
    assert!(!other.slice.contains("app.api"));
    let split = group(&[
        ("Report routes", &["app.api"]),
        ("Report routing", &["app_api"]),
        ("Report and order tables", &["app.models"]),
    ]);
    assert_eq!(
        answer_group(&mut stage, &split),
        [format!(
            "IDs: the boxes `Report routes` and `Report routing` both take the ID `{APP_API}`, as \
             `app.api` and `app_api` share a slug; put them in one box"
        )]
    );
    let joined = group(&[
        ("Report routes", &["app_api", "app.api"]),
        ("Report and order tables", &["app.models"]),
    ]);
    assert_eq!(answer_group(&mut stage, &joined), Vec::<String>::new());
}

/// A box's name is held to the facts of its own build unit's modules: a
/// module of another unit that shares its dotted name lends it no word.
#[test]
fn a_box_name_is_true_only_to_its_own_unit_s_modules() {
    let other = "reports/component:other-app-cli";
    let ladder = Ladder {
        components: vec![Component {
            id: id(other),
            unit: id("reports/unit:other"),
            modules: ["app.cli".to_owned()].into(),
        }],
        ..ladder()
    };
    let mut stage = Stage4::new(
        &id("reports"),
        &anchored(),
        &facts(),
        &ladder,
        &barrier(),
        &files(),
        Some(README),
    );
    stage.accept(&stage.ready_tasks()[0], &vocabulary());
    let task = ready(&stage, other);
    let retry = group(&[("Retry command", &["app.cli"])]);
    assert_eq!(
        messages(&stage.accept(&task, &retry).failures),
        [format!(
            "names: the name `Retry command` of `{other}` says `retry`, which the record does \
             not read, write or reach; name only what it touches"
        )]
    );
}

/// F11: after 3 repairs the group is unchecked, and the build fails with
/// `group-unchecked` on the unit's first component.
#[test]
fn group_unchecked_after_three_repairs() {
    let mut stage = named_stage();
    let short = group(&[("Report routes", &["app.api"])]);
    let mut last = Vec::new();
    for _ in 0..4 {
        last = answer_group(&mut stage, &short);
    }
    assert_eq!(last.len(), 3);
    assert_eq!(
        finish_rightly(stage).unwrap_err(),
        [unchecked(APP_API, Code::GroupUnchecked, &last.join("; "))]
    );
}
