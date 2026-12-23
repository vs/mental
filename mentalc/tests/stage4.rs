//! Stage 4 as `mentalc build` runs it, through `rounds::run`: report-jobs'
//! stage 3 records from its reference, asked of a scripted backend or of
//! its `answers.jsonl`, with the cache and the call ledger in a temporary
//! `.mental/`. An `Err` from `rounds::run` is what `mentalc build` exits 2
//! with, writing nothing; a diagnostic outcome, exit 1.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use mental_extract::{Facts, Mechanical};
use mental_model::{
    Anchor, Charter, ClassOn, Code, Entity, EntityKind, Id, Level, LevelKind, Name, StepClass,
    StepName, Summary, Term, jsonl,
};
use mentalc::backend::{Attempt, Backend, BackendError, Outcome, Replay};
use mentalc::cache::Cache;
use mentalc::ledger::{KnownBy, Ledger, Line, Tokens};
use mentalc::rounds::{Ran, run};
use mentalc::stage4::{Finished, Role, Stage4, Task};
use mentalc::{Component, Ladder};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;

const GET_REPORT: &str = "reports/api/beh:get-report";
/// Every task of report-jobs' stage 4, a repair not counted: the
/// vocabulary, 53 names, 6 summaries, 16 step names, 4 charters and 1
/// group.
const TASKS: usize = 81;

fn example() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs")
}

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test's IDs are valid")
}

fn reference<T: serde::de::DeserializeOwned + serde::Serialize + Ord>(name: &str) -> Vec<T> {
    let text = fs::read_to_string(example().join("model").join(name))
        .expect("the example holds every file of its reference");
    jsonl::read(&text).expect("the reference is canonical")
}

/// report-jobs' entities but stage 5's actors and stage 4's components.
fn stage_3_entities() -> Vec<Entity> {
    let entities: Vec<Entity> = reference("entity.jsonl");
    (entities.into_iter())
        .filter(|r| {
            !matches!(
                r.kind,
                EntityKind::Actor { .. } | EntityKind::Component { .. }
            )
        })
        .collect()
}

/// report-jobs' components, named as its reference names them.
fn components() -> Vec<Entity> {
    let entities: Vec<Entity> = reference("entity.jsonl");
    (entities.into_iter())
        .filter(|r| matches!(r.kind, EntityKind::Component { .. }))
        .collect()
}

/// report-jobs' facts that tell what each module holds and calls.
fn facts() -> Facts {
    Facts {
        entries: reference("entry.jsonl"),
        calls: reference("call.jsonl"),
        effects: reference("effect.jsonl"),
        stored: reference("stored.jsonl"),
        obligations: reference("obligation.jsonl"),
        flows: reference("flow.jsonl"),
        ..Facts::default()
    }
}

/// report-jobs' stage 3 records, as its reference holds them without what
/// stage 4 gives or stage 5's actors, with the anchors of those records.
fn derived() -> Mechanical {
    let mut derived = Mechanical {
        entities: stage_3_entities(),
        stores: reference("store.jsonl"),
        ports: reference("port.jsonl"),
        state_vars: reference("state_var.jsonl"),
        machines: reference("machine.jsonl"),
        predicates: reference("predicate.jsonl"),
        behaviors: reference("behavior.jsonl"),
        moves: reference("move.jsonl"),
        anchors: Vec::new(),
    };
    derived.entities.iter_mut().for_each(|r| r.name = None);
    derived.ports.iter_mut().for_each(|r| r.name = None);
    derived.state_vars.iter_mut().for_each(|r| r.name = None);
    derived.predicates.iter_mut().for_each(|r| r.name = None);
    derived.moves.iter_mut().for_each(|r| r.name = None);
    derived.behaviors.iter_mut().for_each(|r| r.summary = None);
    let records: BTreeSet<Id> = (derived.entities.iter().map(|r| r.id.clone()))
        .chain(derived.stores.iter().map(|r| r.id.clone()))
        .chain(derived.ports.iter().map(|r| r.id.clone()))
        .chain(derived.state_vars.iter().map(|r| r.id.clone()))
        .chain(derived.predicates.iter().map(|r| r.id.clone()))
        .chain(derived.behaviors.iter().map(|r| r.id.clone()))
        .chain(derived.moves.iter().map(|r| r.id.clone()))
        .collect();
    derived.anchors = (reference::<Anchor>("anchors.jsonl").into_iter())
        .filter(|anchor| records.contains(&anchor.id))
        .collect();
    derived
}

/// report-jobs' Python files, each a path and its text.
fn files() -> Vec<(String, String)> {
    ["api", "cli", "db", "models", "tasks"]
        .map(|module| {
            let path = format!("src/app/{module}.py");
            let text = fs::read_to_string(example().join(&path)).expect("report-jobs has it");
            (path, text)
        })
        .to_vec()
}

/// report-jobs' step classes as stage 6 gives them, unnamed, but those
/// on a port or a variable `derived` lacks.
fn classes(derived: &Mechanical) -> Vec<StepClass> {
    let has_port = |port: &Id| derived.ports.iter().any(|r| r.id == *port);
    let has_var = |var: &Id| derived.state_vars.iter().any(|r| r.id == *var);
    let mut classes: Vec<StepClass> = reference("step_class.jsonl");
    classes.retain(|class| match &class.on {
        ClassOn::Outcome { var, .. } => has_var(var),
        ClassOn::Goal { port, .. } | ClassOn::Activation { port } => has_port(port),
    });
    for class in &mut classes {
        class.name = None;
    }
    classes
}

/// report-jobs' levels as stage 6 gives them, without charters, but the
/// goal and outcome levels when `derived` has no state variable.
fn levels(derived: &Mechanical) -> Vec<Level> {
    let mut levels: Vec<Level> = reference("level.jsonl");
    levels.retain(|level| {
        matches!(level.kind, LevelKind::Activation | LevelKind::Move)
            || !derived.state_vars.is_empty()
    });
    for level in &mut levels {
        level.charter = None;
    }
    levels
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

/// Stage 4 of report-jobs with `derived` as its stage 3, and stage 6's
/// default split.
fn stage(derived: &Mechanical) -> Stage4 {
    let readme = fs::read_to_string(example().join("README.md")).expect("report-jobs has one");
    let split = (components().into_iter()).map(|r| {
        let EntityKind::Component { unit, modules } = r.kind else {
            panic!("components() holds only components");
        };
        Component {
            id: r.id,
            unit,
            modules,
        }
    });
    let ladder = Ladder {
        levels: levels(derived),
        classes: classes(derived),
        components: split.collect(),
        warnings: Vec::new(),
    };
    Stage4::new(
        &id("reports"),
        derived,
        &facts(),
        &ladder,
        &barrier(),
        &files(),
        Some(&readme),
    )
}

#[derive(Deserialize)]
struct AnswerLine {
    role: Role,
    subject: Vec<Id>,
    answer: Value,
}

/// Each answer of `answers.jsonl`, by its role and subject.
fn reference_answers() -> BTreeMap<(Role, Vec<Id>), Value> {
    let text = fs::read_to_string(example().join("answers.jsonl")).expect("report-jobs has it");
    (text.lines())
        .map(|line| {
            let line: AnswerLine = serde_json::from_str(line).expect("answers.jsonl reads");
            ((line.role, line.subject), line.answer)
        })
        .collect()
}

/// A backend that answers each task from `answers.jsonl`, but gives
/// `wrong` the first `times` it is asked about `failing`, asks `pack`
/// names or step names a call and changes the first names answer by
/// `first`, and keeps
/// the role and subject of each task it is asked. It says which LLM
/// answered.
struct Scripted {
    answers: BTreeMap<(Role, Vec<Id>), Value>,
    failing: Vec<Id>,
    wrong: Outcome,
    times: usize,
    pack: usize,
    first: Option<fn(&mut Vec<Value>)>,
    asked: Vec<(Role, Vec<Id>)>,
}

impl Scripted {
    fn right() -> Scripted {
        Scripted::failing(&[], Outcome::Failed(String::new()), 0)
    }

    fn failing(subject: &[&str], wrong: Outcome, times: usize) -> Scripted {
        Scripted {
            answers: reference_answers(),
            failing: subject.iter().map(|s| id(s)).collect(),
            wrong,
            times,
            pack: 1,
            first: None,
            asked: Vec::new(),
        }
    }

    /// Asks 25 names a call, as `agent-cli` does, the first packed answer
    /// the right one changed by `first`.
    fn packing(first: fn(&mut Vec<Value>)) -> Scripted {
        Scripted {
            pack: 25,
            first: Some(first),
            ..Scripted::right()
        }
    }
}

impl Backend for Scripted {
    fn name(&self) -> &'static str {
        "scripted"
    }

    fn pack(&self) -> usize {
        self.pack
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let attempts = round.iter().map(|task| {
            self.asked.push((task.role, task.subject.clone()));
            let outcome = if task.subject == self.failing && self.times > 0 {
                self.times -= 1;
                match &self.wrong {
                    Outcome::Answered(answer) => Outcome::Answered(answer.clone()),
                    Outcome::Failed(reason) => Outcome::Failed(reason.clone()),
                }
            } else if matches!(task.role, Role::Name | Role::Step) {
                let mut names: Vec<Value> = (task.subject.iter())
                    .flat_map(|record| {
                        let line = &self.answers[&(task.role, vec![record.clone()])];
                        line["names"].as_array().expect("a names line").clone()
                    })
                    .collect();
                if let Some(change) = self.first.take_if(|_| task.role == Role::Name) {
                    change(&mut names);
                }
                Outcome::Answered(json!({"names": names}))
            } else {
                let unit = (task.unit_role(), task.subject.clone());
                Outcome::Answered(self.answers[&unit].clone())
            };
            Attempt {
                task: task.key.clone(),
                outcome,
                tokens: Tokens {
                    input: 10,
                    cached: 0,
                    output: 1,
                },
                cost_usd: 0.25,
                model: Some("scripted-llm".to_owned()),
            }
        });
        (attempts.collect(), Ok(()))
    }
}

/// A backend for a build that must ask nothing.
struct Nothing;

impl Backend for Nothing {
    fn name(&self) -> &'static str {
        "nothing"
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        panic!("asked {} with every answer cached", round[0].about());
    }
}

/// Runs report-jobs' stage 4 with `derived` as its stage 3 in `mental`,
/// asking `backend`, or offline with none.
fn build(
    mental: &Path,
    derived: &Mechanical,
    backend: Option<&mut dyn Backend>,
) -> anyhow::Result<Ran> {
    let mut ledger = Ledger::open(mental)?;
    let open = backend.map(|backend| move || Ok(backend));
    run(stage(derived), open, &Cache::open(mental), &mut ledger)
}

/// The records stage 4 gives report-jobs, from its reference.
fn reference_finished() -> Finished {
    let mut names: BTreeMap<Id, Name> = BTreeMap::new();
    let mut name = |id: &Id, given: Option<Name>| {
        names.insert(id.clone(), given.expect("the reference names it"));
    };
    for r in stage_3_entities() {
        name(&r.id, r.name);
    }
    for r in reference::<mental_model::Port>("port.jsonl") {
        name(&r.id, r.name);
    }
    for r in reference::<mental_model::StateVar>("state_var.jsonl") {
        name(&r.id, r.name);
    }
    for r in reference::<mental_model::Predicate>("predicate.jsonl") {
        name(&r.id, r.name);
    }
    for r in reference::<mental_model::Move>("move.jsonl") {
        name(&r.id, r.name);
    }
    let summaries: BTreeMap<Id, Summary> = (reference::<mental_model::Behavior>("behavior.jsonl"))
        .into_iter()
        .map(|b| (b.id, b.summary.expect("the reference summarizes it")))
        .collect();
    let steps: BTreeMap<Id, StepName> = (reference::<StepClass>("step_class.jsonl"))
        .into_iter()
        .map(|class| (class.id, class.name.expect("the reference names it")))
        .collect();
    let charters: BTreeMap<Id, Charter> = (reference::<Level>("level.jsonl"))
        .into_iter()
        .map(|level| {
            (
                level.id,
                level.charter.expect("the reference gives it a charter"),
            )
        })
        .collect();
    let anchors: BTreeMap<Id, Anchor> = (reference::<Anchor>("anchors.jsonl").into_iter())
        .map(|anchor| (anchor.id.clone(), anchor))
        .collect();
    let terms = (reference::<Term>("term.jsonl").into_iter())
        .map(|term| {
            let anchor = anchors[&term.id].clone();
            (term, anchor)
        })
        .collect();
    Finished {
        names,
        summaries,
        steps,
        charters,
        terms,
        components: components(),
        warnings: Vec::new(),
    }
}

fn assert_finished(ran: &Ran, expected: &Finished) {
    let finished = ran.outcome.as_ref().expect("every answer passes");
    assert_eq!(finished.names, expected.names);
    assert_eq!(finished.summaries, expected.summaries);
    assert_eq!(finished.steps, expected.steps);
    assert_eq!(finished.charters, expected.charters);
    assert_eq!(finished.terms, expected.terms);
    assert_eq!(finished.components, expected.components);
    assert_eq!(finished.warnings, expected.warnings);
}

/// Each line of the ledger in `mental`: none before the first call.
fn ledger(mental: &Path) -> Vec<Line> {
    let text = match fs::read_to_string(mental.join("calls.jsonl")) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => panic!("the ledger does not read: {error}"),
    };
    (text.lines())
        .map(|line| serde_json::from_str(line).expect("each ledger line reads"))
        .collect()
}

/// Every file under `dir`, by its path, with its bytes.
fn tree(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in fs::read_dir(dir).expect("the folder reads") {
        let path = entry.expect("an entry reads").path();
        if path.is_dir() {
            files.extend(tree(&path));
        } else {
            let bytes = fs::read(&path).expect("the file reads");
            files.insert(path, bytes);
        }
    }
    files
}

/// The summary of `GET /reports/{id}` that leaves out every case.
fn no_cases() -> Outcome {
    Outcome::Answered(json!({"cases": []}))
}

#[test]
fn test_r5_the_reference_answers_build_the_reference_stage_4() {
    let mental = TempDir::new().unwrap();
    let mut replay = Replay::open(&example().join("answers.jsonl")).unwrap();
    let ran = build(mental.path(), &derived(), Some(&mut replay)).unwrap();
    assert_finished(&ran, &reference_finished());
    assert_eq!((ran.asked.tasks, ran.asked.calls), (TASKS, TASKS));
    assert_eq!((ran.asked.cached, ran.asked.repairs), (0, 0));
    let lines = ledger(mental.path());
    assert_eq!(lines.len(), TASKS);
    assert!((lines.iter()).all(|line| line.model_known_by == KnownBy::Requested));
}

/// Fails the summary of `GET /reports/{id}` `times` with `wrong`, and
/// answers the rest rightly.
fn fail_get_report(wrong: Outcome, times: usize) -> (TempDir, Ran, Scripted) {
    let mental = TempDir::new().expect("a temporary folder");
    let mut backend = Scripted::failing(&[GET_REPORT], wrong, times);
    let ran = build(mental.path(), &derived(), Some(&mut backend)).expect("the build runs");
    (mental, ran, backend)
}

#[test]
fn two_failures_then_a_right_answer_build() {
    let (_mental, ran, backend) = fail_get_report(no_cases(), 2);
    assert_finished(&ran, &reference_finished());
    assert_eq!((ran.asked.calls, ran.asked.repairs), (TASKS + 2, 2));
    let asked = (backend.asked.iter()).filter(|(_, subject)| *subject == [id(GET_REPORT)]);
    let roles: Vec<Role> = asked.map(|(role, _)| *role).collect();
    assert_eq!(roles, [Role::Summarize, Role::Repair, Role::Repair]);
}

/// A refused call gives no answer to repair, so its task is asked again
/// as it was, and each call after the first counts as a repair.
#[test]
fn three_failures_then_a_right_answer_build() {
    let refused = Outcome::Failed("the LLM refused".to_owned());
    let (_mental, ran, backend) = fail_get_report(refused, 3);
    assert_finished(&ran, &reference_finished());
    assert_eq!((ran.asked.calls, ran.asked.repairs), (TASKS + 3, 3));
    let asked = (backend.asked.iter()).filter(|(_, subject)| *subject == [id(GET_REPORT)]);
    assert!(asked.map(|(role, _)| *role).eq([Role::Summarize; 4]));
}

#[test]
fn four_failures_exit_1_with_summary_unchecked_and_no_term_file() {
    let (_mental, ran, _) = fail_get_report(no_cases(), 4);
    let unchecked = ran.outcome.expect_err("the summary fails its last repair");
    let codes: Vec<(Code, Option<Id>)> = (unchecked.into_iter())
        .map(|diagnostic| (diagnostic.code, diagnostic.id))
        .collect();
    assert_eq!(codes, [(Code::SummaryUnchecked, Some(id(GET_REPORT)))]);
    assert_eq!((ran.asked.calls, ran.asked.repairs), (TASKS + 3, 3));
}

#[test]
fn a_second_build_offline_calls_nothing_and_writes_the_same_bytes() {
    let (mental, first, _) = fail_get_report(no_cases(), 1);
    let written = tree(mental.path());
    let second = build(mental.path(), &derived(), None).unwrap();
    assert_finished(&second, first.outcome.as_ref().unwrap());
    assert_eq!(tree(mental.path()), written);
    assert_eq!((second.asked.tasks, second.asked.cached), (TASKS, TASKS));
    assert_eq!((second.asked.calls, second.asked.tokens), (0, 0));
    assert_eq!(second.asked.cost_usd, 0.0);
}

#[test]
fn a_build_counts_the_tokens_and_cost_of_every_call() {
    let (_mental, ran, _) = fail_get_report(no_cases(), 1);
    let calls = u32::try_from(TASKS + 1).unwrap();
    assert_eq!(ran.asked.tokens, 11 * u64::from(calls));
    assert_eq!(ran.asked.cost_usd, 0.25 * f64::from(calls));
}

/// report-jobs' stage 3 with the code of `GET /reports/{id}` changed, as
/// its anchor's quote shows it.
fn changed_get_report() -> Mechanical {
    let mut derived = derived();
    let anchor = (derived.anchors.iter_mut()).find(|anchor| anchor.id == id(GET_REPORT));
    anchor
        .expect("the handler has an anchor")
        .quote
        .push_str("\n    # changed");
    derived
}

#[test]
fn a_changed_handler_asks_only_its_summary_again_and_keeps_every_passing_name() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let mut backend = Scripted::right();
    let ran = build(mental.path(), &changed_get_report(), Some(&mut backend)).unwrap();
    assert_eq!(backend.asked, [(Role::Summarize, vec![id(GET_REPORT)])]);
    assert_eq!((ran.asked.cached, ran.asked.calls), (TASKS - 1, 1));
    assert_eq!(ran.asked.misses, Vec::<String>::new());
    assert_finished(&ran, &reference_finished());
}

/// report-jobs' stage 3 with no `order` table: the database's name,
/// `Report and order database`, says what it no longer touches.
fn without_orders() -> Mechanical {
    let mut derived = derived();
    derived
        .stores
        .retain(|store| store.id != id("reports/db/store:order"));
    derived
}

#[test]
fn a_change_that_fails_a_name_asks_only_that_name() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let mut backend = Scripted::right();
    backend.answers.insert(
        (Role::Name, vec![id("reports/db")]),
        json!({"names": [{"id": "reports/db", "text": "Report database"}]}),
    );
    let ran = build(mental.path(), &without_orders(), Some(&mut backend)).unwrap();
    assert_eq!(backend.asked, [(Role::Name, vec![id("reports/db")])]);
    let finished = ran.outcome.unwrap();
    assert_eq!(finished.names[&id("reports/db")].text, "Report database");
}

/// The backend answers the same name again, so it fails all four tries.
#[test]
fn a_cached_answer_failing_its_checks_is_an_explained_miss() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let ran = build(
        mental.path(),
        &without_orders(),
        Some(&mut Scripted::right()),
    )
    .unwrap();
    assert_eq!(
        ran.asked.misses,
        [
            "the cached answer to the name task about `reports/db` fails its checks now: names: \
             the name `Report and order database` of `reports/db` says `order`, which the record \
             does not read, write or reach; name only what it touches; asked again"
        ]
    );
    assert_eq!(
        (ran.asked.tasks, ran.asked.cached, ran.asked.calls),
        (TASKS, TASKS - 1, 4)
    );
}

#[test]
fn a_miss_under_offline_exits_2_naming_role_and_subject() {
    let mental = TempDir::new().unwrap();
    let error = build(mental.path(), &derived(), None).unwrap_err();
    assert_eq!(
        error.to_string(),
        "`--offline` forbids every LLM call, and the cache has no answer to the vocabulary task \
         about `reports`; build without `--offline` to ask it"
    );
}

#[test]
fn a_failing_cached_answer_under_offline_exits_2_naming_it() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let error = build(mental.path(), &without_orders(), None).unwrap_err();
    let message = error.to_string();
    assert!(
        message.starts_with(
            "the cached answer to the name task about `reports/db` fails its checks now: "
        ) && message.ends_with("; build without `--offline` to ask it again"),
        "{message}"
    );
}

#[test]
fn a_corrupt_entry_exits_2_naming_it() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let entries = tree(&mental.path().join("cache"));
    let entry = entries.keys().next().unwrap();
    fs::write(entry, "{").unwrap();
    let error = build(mental.path(), &derived(), Some(&mut Nothing)).unwrap_err();
    let message = error.to_string();
    assert!(
        message.starts_with(&format!("the cache entry `{}` ", entry.display()))
            && message.ends_with("; delete it and build again"),
        "{message}"
    );
}

#[test]
fn the_ledger_has_a_line_per_call_and_every_call_field_names_an_answer_in_it() {
    let (mental, ran, _) = fail_get_report(no_cases(), 2);
    let lines = ledger(mental.path());
    assert_eq!(lines.len(), ran.asked.calls);
    let failed: Vec<&Line> = lines
        .iter()
        .filter(|line| !line.checks.is_empty())
        .collect();
    assert_eq!(failed.len(), 2);
    assert!(failed.iter().all(|line| line.items.is_empty()));
    for line in &lines {
        let answer = line.answer.as_ref().expect("every scripted call answers");
        assert!(
            mental
                .path()
                .join("answers")
                .join(format!("{answer}.json"))
                .is_file()
        );
        assert_eq!(line.backend, "scripted");
        assert_eq!(line.model, "scripted-llm");
        assert_eq!(line.model_known_by, KnownBy::Reported);
    }
    let items: BTreeSet<&str> = (lines.iter())
        .flat_map(|line| line.items.iter().map(|item| item.answer.as_str()))
        .collect();
    let finished = ran.outcome.unwrap();
    let calls = (finished.names.values().map(|name| name.call.as_str()))
        .chain(
            finished
                .summaries
                .values()
                .map(|summary| summary.call.as_str()),
        )
        .chain(finished.steps.values().map(|step| step.call.as_str()))
        .chain(
            finished
                .charters
                .values()
                .map(|charter| charter.call.as_str()),
        )
        .chain(finished.terms.iter().map(|(term, _)| term.call.as_str()));
    for call in calls {
        assert!(
            items.contains(call),
            "no ledger line gave the answer {call}"
        );
    }
}

#[test]
fn a_torn_ledger_exits_2_naming_it() {
    let mental = TempDir::new().unwrap();
    build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap();
    let path = mental.path().join("calls.jsonl");
    let text = fs::read_to_string(&path).unwrap();
    fs::write(&path, &text[..text.len() - 10]).unwrap();
    let error = build(mental.path(), &derived(), Some(&mut Nothing)).unwrap_err();
    assert!(
        error.to_string().contains(&format!("`{}`", path.display())),
        "{error}"
    );
}

#[test]
fn a_failed_cache_write_exits_2_and_a_rerun_asks_once_more() {
    let mental = TempDir::new().unwrap();
    let cache = mental.path().join("cache");
    fs::create_dir(&cache).unwrap();
    let mut permissions = fs::metadata(&cache).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&cache, permissions.clone()).unwrap();
    let error = build(mental.path(), &derived(), Some(&mut Scripted::right())).unwrap_err();
    assert!(error.to_string().starts_with("cannot write `"), "{error}");
    let left = fs::read_dir(&cache).unwrap().count();
    assert_eq!(left, 0, "no entry and no temp file");
    let logged = ledger(mental.path());
    assert_eq!(
        logged.len(),
        1,
        "the vocabulary's line is written before its entry"
    );
    #[expect(
        clippy::permissions_set_readonly_false,
        reason = "the test's own folder"
    )]
    permissions.set_readonly(false);
    fs::set_permissions(&cache, permissions).unwrap();
    let mut backend = Scripted::right();
    let ran = build(mental.path(), &derived(), Some(&mut backend)).unwrap();
    assert_eq!(backend.asked[0], (Role::Vocabulary, vec![id("reports")]));
    assert_eq!(ran.asked.calls, TASKS);
    assert_eq!(ledger(mental.path()).len(), 1 + TASKS);
    assert_finished(&ran, &reference_finished());
}

/// report-jobs' stage 3 cut down to the behavior of `GET /reports/{id}`
/// and the one predicate it decides, so its stage 4 is six calls in two
/// rounds: the vocabulary, then the predicate's name, the summary, the
/// group of report-jobs' modules and the charters of the activation and
/// move levels, which hold no class; with no port, it has no step class.
fn get_report_alone() -> Mechanical {
    let mut derived = derived();
    derived.entities.clear();
    derived.ports.clear();
    derived.state_vars.clear();
    let predicate = id("reports/api/pred:app-api-get-report-condition-report-is-none");
    derived.predicates.retain(|r| r.id == predicate);
    derived.behaviors.retain(|r| r.id == id(GET_REPORT));
    derived.moves.clear();
    derived
}

/// How [`Countdown`] fails its call.
#[derive(Clone, Copy, PartialEq)]
enum Failing {
    /// The call gives no answer, as a refusal or a timeout does.
    Attempt,
    /// The backend cannot answer at all, so it stops at the call.
    Backend,
    /// The backend loses the call but answers the rest of its round, as
    /// a batch with one errored request does, and stops after it.
    Lost,
    /// The backend answers the call and the rest of its round, but stops
    /// after it, as a batch whose results hold a line that does not read.
    Stray,
}

/// A backend that answers rightly but for call `k` of the build, counting
/// from 1, which fails as `failing` says, and counts the calls it answered.
struct Countdown {
    inner: Scripted,
    k: usize,
    failing: Failing,
    answered: usize,
}

impl Countdown {
    fn new(k: usize, failing: Failing) -> Countdown {
        Countdown {
            inner: Scripted::right(),
            k,
            failing,
            answered: 0,
        }
    }

    fn failure(&self) -> String {
        format!("call {} fails", self.k)
    }
}

impl Backend for Countdown {
    fn name(&self) -> &'static str {
        self.inner.name()
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let failed = (self.k.checked_sub(self.answered + 1)).filter(|at| *at < round.len());
        let (mut attempts, answered) = self.inner.answer(round);
        answered.expect("a scripted backend answers every task");
        let stopped = match failed {
            Some(at) if self.failing == Failing::Backend => {
                attempts.truncate(at);
                Err(BackendError(self.failure()))
            }
            Some(at) if self.failing == Failing::Lost => {
                attempts.remove(at);
                Err(BackendError(self.failure()))
            }
            Some(_) if self.failing == Failing::Stray => Err(BackendError(self.failure())),
            Some(at) => {
                attempts[at].outcome = Outcome::Failed(self.failure());
                Ok(())
            }
            None => Ok(()),
        };
        self.answered += attempts.len();
        (attempts, stopped)
    }
}

/// Asserts that each cache entry in `mental` is whole and names the answer
/// of an item of a ledger line.
#[track_caller]
fn assert_every_entry_logged(mental: &Path) {
    let logged: BTreeSet<(String, String)> = (ledger(mental).into_iter())
        .flat_map(|line| line.items)
        .map(|item| (item.key, item.answer))
        .collect();
    let cache = mental.join("cache");
    let entries = if cache.is_dir() {
        tree(&cache)
    } else {
        BTreeMap::new()
    };
    for (path, bytes) in entries {
        let name = path.file_name().and_then(|name| name.to_str());
        let key = (name.and_then(|name| name.strip_suffix(".json")))
            .unwrap_or_else(|| panic!("`{}` is no `<key>.json` entry", path.display()));
        let entry: Value = serde_json::from_slice(&bytes).expect("an entry is whole");
        let answer = entry["answer"].as_str().expect("an entry names its answer");
        assert!(
            logged.contains(&(key.to_owned(), answer.to_owned())),
            "no ledger line gave the entry `{}`",
            path.display()
        );
    }
}

/// Each call of a build fails in turn, each way. A call that gives no
/// answer is asked again and the build ends as a clean one does. A backend
/// that cannot answer stops the build with its error, which `mentalc
/// build` exits 2 with before it writes a model file; the cache and the
/// ledger keep every call before it, its own round's included, and a
/// rerun asks only from the failed call on. A backend that loses the call
/// but answers the rest of its round stops the build the same way, and
/// the cache and the ledger keep the rest of the round too; one that
/// answers its whole round but stops after it keeps the whole round.
#[test]
fn test_r5_every_failed_call_is_repaired_or_reported() {
    let derived = get_report_alone();
    let clean_dir = TempDir::new().unwrap();
    let mut clean_backend = Scripted::right();
    let clean = build(clean_dir.path(), &derived, Some(&mut clean_backend)).unwrap();
    let expected = clean.outcome.as_ref().expect("every answer passes");
    assert_eq!((clean.asked.calls, clean.asked.repairs), (6, 0));
    for k in 1..=clean.asked.calls {
        let mental = TempDir::new().unwrap();
        let mut refused = Countdown::new(k, Failing::Attempt);
        let ran = build(mental.path(), &derived, Some(&mut refused)).unwrap();
        assert_finished(&ran, expected);
        let calls = (ran.asked.calls, ran.asked.repairs);
        assert_eq!(calls, (clean.asked.calls + 1, 1), "call {k} refused");
        assert_eq!(
            ledger(mental.path()).len(),
            ran.asked.calls,
            "call {k} refused"
        );
        assert_every_entry_logged(mental.path());

        let mental = TempDir::new().unwrap();
        let mut broken = Countdown::new(k, Failing::Backend);
        let error = build(mental.path(), &derived, Some(&mut broken)).unwrap_err();
        assert_eq!(error.to_string(), broken.failure());
        assert_eq!(broken.answered, k - 1, "call {k}");
        assert_eq!(ledger(mental.path()).len(), k - 1, "call {k}");
        assert_every_entry_logged(mental.path());
        let mut rest = Scripted::right();
        let rerun = build(mental.path(), &derived, Some(&mut rest)).unwrap();
        assert_finished(&rerun, expected);
        assert_eq!(rest.asked, clean_backend.asked[k - 1..], "call {k} broken");
        assert_eq!(rerun.asked.cached, k - 1, "call {k} broken");

        let mental = TempDir::new().unwrap();
        let mut lost = Countdown::new(k, Failing::Lost);
        let error = build(mental.path(), &derived, Some(&mut lost)).unwrap_err();
        assert_eq!(error.to_string(), lost.failure());
        let logged = ledger(mental.path()).len();
        assert_eq!(logged, lost.answered, "call {k} lost");
        assert!(logged >= k - 1, "call {k} lost");
        assert_every_entry_logged(mental.path());
        let mut rest = Scripted::right();
        let rerun = build(mental.path(), &derived, Some(&mut rest)).unwrap();
        assert_finished(&rerun, expected);
        let mut again = vec![clean_backend.asked[k - 1].clone()];
        again.extend_from_slice(&clean_backend.asked[logged + 1..]);
        assert_eq!(rest.asked, again, "call {k} lost");
        assert_eq!(rerun.asked.cached, logged, "call {k} lost");

        let mental = TempDir::new().unwrap();
        let mut stray = Countdown::new(k, Failing::Stray);
        let error = build(mental.path(), &derived, Some(&mut stray)).unwrap_err();
        assert_eq!(error.to_string(), stray.failure());
        let logged = ledger(mental.path()).len();
        assert_eq!(logged, stray.answered, "call {k} stray");
        assert!(logged >= k, "call {k} stray");
        assert_every_entry_logged(mental.path());
        let mut rest = Scripted::right();
        let rerun = build(mental.path(), &derived, Some(&mut rest)).unwrap();
        assert_finished(&rerun, expected);
        assert_eq!(rest.asked, clean_backend.asked[logged..], "call {k} stray");
        assert_eq!(rerun.asked.cached, logged, "call {k} stray");
    }
}

/// The calls of a build of report-jobs that packs its 53 names and its
/// step names 25 to a call: the vocabulary, three packs of names, the 6
/// summaries, the group, a pack of step names in each of the four rounds
/// that name step classes, and the 4 charters.
const PACKED_CALLS: usize = 1 + 3 + 6 + 1 + 4 + 4;

/// Review Focus 3, end to end: a packed answer missing one name has only
/// that name repaired; its neighbors are accepted, and cached, by the
/// packed call, whose one ledger line lists every unit it asked. The name
/// missing is a move's, so the step classes above the move wait a round
/// for its repair, which takes one more call of step names.
#[test]
fn a_packed_call_missing_a_name_repairs_only_that_name() {
    let mental = TempDir::new().unwrap();
    let mut backend = Scripted::packing(|names| {
        names.remove(1);
    });
    let ran = build(mental.path(), &derived(), Some(&mut backend)).unwrap();
    assert_finished(&ran, &reference_finished());
    assert_eq!(ran.asked.tasks, TASKS);
    assert_eq!((ran.asked.calls, ran.asked.repairs), (PACKED_CALLS + 2, 1));
    let lines = ledger(mental.path());
    assert_eq!(lines.len(), ran.asked.calls);
    let pack = &backend.asked[1].1;
    let missing = pack[1].clone();
    assert_eq!(
        missing,
        id("reports/api/beh:create-report/move:callee-s-commit")
    );
    assert_eq!(pack.len(), 25);
    let first = &lines[1];
    assert_eq!((first.role, &first.records), (Role::Name, pack));
    assert_eq!(first.units.len(), 25);
    assert_eq!(first.items.len(), 24);
    let failures: Vec<&str> = first.checks.iter().map(|c| c.failure.as_str()).collect();
    assert_eq!(
        failures,
        [format!(
            "IDs: the answer has no name for `{missing}`; name every record the task lists"
        )]
    );
    let repairs: Vec<&(Role, Vec<Id>)> = (backend.asked.iter())
        .filter(|(role, _)| *role == Role::Repair)
        .collect();
    assert_eq!(repairs, [&(Role::Repair, vec![missing])]);
    let repair = (lines.iter())
        .find(|line| line.role == Role::Repair)
        .expect("the repair has a line");
    assert_eq!(repair.units, [first.units[1].clone()]);
}

/// Review Focus 3, end to end: an ID a packed answer was not asked fails
/// the IDs check, visibly in the ledger, and costs no name a repair.
#[test]
fn an_extra_id_in_a_packed_call_fails_visibly_and_repairs_nothing() {
    let mental = TempDir::new().unwrap();
    let mut backend = Scripted::packing(|names| {
        names.push(json!({"id": "reports/nowhere", "text": "Nowhere"}));
    });
    let ran = build(mental.path(), &derived(), Some(&mut backend)).unwrap();
    assert_finished(&ran, &reference_finished());
    assert_eq!((ran.asked.calls, ran.asked.repairs), (PACKED_CALLS, 0));
    let lines = ledger(mental.path());
    assert_eq!(lines.len(), PACKED_CALLS);
    let first = &lines[1];
    assert_eq!((first.units.len(), first.items.len()), (25, 25));
    let failures: Vec<&str> = first.checks.iter().map(|c| c.failure.as_str()).collect();
    assert_eq!(
        failures,
        [
            "IDs: the answer names `reports/nowhere`, which the task does not list; name only \
             the records it lists"
        ]
    );
}
