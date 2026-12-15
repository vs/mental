#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use mental_extract::{Facts, Mechanical};
use mental_model::{
    Behavior, Change, ClassOn, Code, Definition, Diagnostic, Entity, EntityKind, Flow, Id, Level,
    LevelKind, Lines, Location, Machine, Move, Source, StepClass, Stored, Transition,
    TransitionFrom, Written, activation_order, jsonl, reachable,
};
use proptest::collection::{btree_set, vec};
use proptest::prelude::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;

use super::{CAP, Component, Ladder, derive, sequences};
use crate::stage5::Linked;

const BEHAVIOR: &str = "app/worker/beh:work";
const PORT: &str = "app/worker/port:work";
const LEVEL: &str = "app/level:activation/class:worker-work";
const ENTRY: &str = "app/unit:app/entry:task-app-worker-work";

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test's IDs are valid")
}

fn node(slug: &str) -> String {
    format!("{BEHAVIOR}/n:{slug}")
}

fn effect(slug: &str) -> String {
    format!("app/unit:app/effect:{slug}")
}

/// The behavior of [`PORT`] whose nodes are `slugs`, each the flush of its
/// own effect, joined by `edges`, where `""` stands for the way in or out.
fn behavior(slugs: &[&str], edges: &[(&str, &str)]) -> Behavior {
    let nodes: Vec<_> = (slugs.iter())
        .map(|slug| json!({"id": node(slug), "kind": "flush", "effect": effect(slug)}))
        .collect();
    let end = |slug: &str| (!slug.is_empty()).then(|| node(slug));
    let edges: Vec<_> = (edges.iter())
        .map(|(from, to)| json!({"from": end(from), "to": end(to)}))
        .collect();
    serde_json::from_value(json!({"id": BEHAVIOR, "port": PORT, "nodes": nodes, "edges": edges}))
        .expect("the test's behavior reads")
}

/// The move that closes at the node `slug` and holds only it.
fn closing(slug: &str) -> Move {
    serde_json::from_value(json!({
        "id": format!("{BEHAVIOR}/move:{slug}"),
        "closes": node(slug),
        "nodes": [node(slug)],
        "verdict": "atomic",
        "evidence": [{"isolation": {
            "level": "read-committed",
            "from": {"default": "app/unit:app/rule:read-committed"},
        }}],
    }))
    .expect("the test's move reads")
}

/// Stage 3's records with `behaviors`, `moves` and `machines`, and the
/// port [`PORT`], which [`ENTRY`] provides, and the anchor of [`BEHAVIOR`]
/// at line 4 of `app/worker.py`.
fn mechanical(behaviors: Vec<Behavior>, moves: Vec<Move>, machines: Vec<Machine>) -> Mechanical {
    Mechanical {
        entities: Vec::new(),
        stores: Vec::new(),
        ports: vec![
            serde_json::from_value(json!({"id": PORT, "kind": {"provided": {"entry": ENTRY}}}))
                .expect("the test's port reads"),
        ],
        state_vars: Vec::new(),
        machines,
        predicates: Vec::new(),
        behaviors,
        moves,
        anchors: vec![
            serde_json::from_value(json!({
                "id": BEHAVIOR, "path": "app/worker.py", "lines": [4, 4], "quote": "def work():",
            }))
            .expect("the test's anchor reads"),
        ],
    }
}

/// The stage 6 records of `derived`, whose [`ENTRY`] is the task that
/// runs `app.worker.work`.
fn try_ladder(derived: &Mechanical) -> Result<Ladder, Vec<Diagnostic>> {
    let entry = json!({
        "id": ENTRY,
        "kind": {"task": {"handler": {"module": "app.worker", "name": "work"}}},
        "site": "app/unit:app/site:app-worker-work-decorator-task",
        "source": "extractor",
    });
    let facts = Facts {
        entries: vec![serde_json::from_value(entry).expect("the test's entry reads")],
        ..Facts::default()
    };
    let linked = Linked {
        wires: Vec::new(),
        actors: Vec::new(),
    };
    derive(&id("app"), derived, &facts, &linked)
}

fn ladder(derived: &Mechanical) -> Ladder {
    try_ladder(derived).expect("the ladder derives")
}

fn class_ids(ladder: &Ladder) -> BTreeSet<&str> {
    ladder
        .classes
        .iter()
        .map(|class| class.id.as_str())
        .collect()
}

fn pending() -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: "JobStatus.PENDING".to_owned(),
    })
}

/// One path closes `a`, one `a` then `b`, and one nothing: three
/// activation classes, each with its moves in closing order and the
/// changes they make. `a` makes `none→PENDING` and `b` writes the status,
/// so neither is support.
#[test]
fn paths_closing_a_then_a_b_then_none_make_three_classes() {
    let mut derived = mechanical(
        vec![behavior(
            &["fork", "a", "b"],
            &[
                ("", "fork"),
                ("fork", ""),
                ("fork", "a"),
                ("a", ""),
                ("a", "b"),
                ("b", ""),
            ],
        )],
        vec![
            closing("a"),
            Move {
                writes: BTreeSet::from([id("app/db/store:job/var:status")]),
                ..closing("b")
            },
        ],
        vec![Machine {
            id: id("app/db/store:job/var:status/machine:status"),
            transitions: BTreeSet::from([Transition {
                from: TransitionFrom::None,
                to: Some(pending()),
                by: id(&effect("a")),
            }]),
        }],
    );
    derived.anchors.push(read(json!({
        "id": "app/db/store:job/var:status", "path": "app/models.py", "lines": [1, 1],
        "quote": "class Job:",
    })));
    let ladder = ladder(&derived);
    let inserted = BTreeSet::from([Change {
        var: id("app/db/store:job/var:status"),
        from: TransitionFrom::None,
        to: Some(pending()),
    }]);
    let class = |slug: &str, moves: &[&str], changes: &BTreeSet<Change>| StepClass {
        id: id(&format!("{LEVEL}-{slug}")),
        on: ClassOn::Activation { port: id(PORT) },
        children: (moves.iter())
            .map(|slug| id(&format!("{BEHAVIOR}/move:{slug}")))
            .collect(),
        changes: changes.clone(),
        name: None,
    };
    let activations: Vec<&StepClass> = (ladder.classes.iter())
        .filter(|class| matches!(class.on, ClassOn::Activation { .. }))
        .collect();
    assert_eq!(
        jsonl::write(&activations),
        jsonl::write(&[
            class("a", &["a"], &inserted),
            class("a-b", &["a", "b"], &inserted),
            class("none", &[], &BTreeSet::new()),
        ])
    );
}

/// A loop that closes `a` on every turn closes it once per class: the
/// path that turns twice is the class of the path that turns once.
#[test]
fn a_loop_around_a_move_counts_it_once() {
    let derived = mechanical(
        vec![behavior(
            &["loop", "a"],
            &[("", "loop"), ("loop", "a"), ("a", "loop"), ("loop", "")],
        )],
        vec![closing("a")],
        Vec::new(),
    );
    assert_eq!(
        class_ids(&ladder(&derived)),
        BTreeSet::from([
            "app/level:activation/class:worker-work-a",
            "app/level:activation/class:worker-work-none",
        ])
    );
}

/// A loop that branches to one of four moves on each turn closes any
/// subset of them, in any order of turns: one class per subset, its moves
/// in the order the behavior lists their nodes, so 16 and not the 65
/// orders of first closes.
#[test]
fn a_loop_branching_to_four_moves_builds() {
    let mut edges = vec![("", "loop"), ("loop", "")];
    for slug in ["a", "b", "c", "d"] {
        edges.extend([("loop", slug), (slug, "loop")]);
    }
    let derived = mechanical(
        vec![behavior(&["loop", "d", "c", "b", "a"], &edges)],
        ["a", "b", "c", "d"].map(closing).into(),
        Vec::new(),
    );
    let ladder = ladder(&derived);
    assert_eq!(ladder.classes.len(), 16);
    assert!(
        class_ids(&ladder).contains("app/level:activation/class:worker-work-d-c-b-a"),
        "{:?}",
        class_ids(&ladder)
    );
}

/// A handler nothing in its `try` raises into is entered by no edge: the
/// move closing in it is on no path, so it is in no class, and no run can
/// reach it either.
#[test]
fn a_move_no_path_reaches_is_in_no_class() {
    let derived = mechanical(
        vec![behavior(
            &["a", "handler"],
            &[("", "a"), ("a", ""), ("handler", "")],
        )],
        vec![closing("a"), closing("handler")],
        Vec::new(),
    );
    assert_eq!(
        class_ids(&ladder(&derived)),
        BTreeSet::from(["app/level:activation/class:worker-work-a"])
    );
}

const JOB: &str = "app/db/store:job";

/// A step of a [`System`]'s behavior: the node `n:<slug>`, which stands for
/// the effect `<entity>-<port>-<slug>`.
enum Step<'a> {
    /// A flush closing a move that writes the variables of `job` it names.
    Commit(&'a str, &'a [&'a str]),
    /// A send through a required port wired to the provided port `to`.
    Send(&'a str, &'a str),
    /// A schedule's send, which starts the entry point `task-<slug>`
    /// through a required port wired to the provided port `to`.
    Start(&'a str, &'a str),
}

/// A system of the store `job`, built a port, a variable and an actor at a
/// time.
struct System {
    derived: Mechanical,
    facts: Facts,
    linked: Linked,
}

fn system() -> System {
    System {
        derived: Mechanical {
            ports: Vec::new(),
            anchors: Vec::new(),
            ..mechanical(Vec::new(), Vec::new(), Vec::new())
        },
        facts: Facts::default(),
        linked: Linked {
            wires: Vec::new(),
            actors: Vec::new(),
        },
    }
}

/// The state `JobStatus.<name>`, or the literal `<name>` when it is lower
/// case, as a column of strings holds.
fn state(name: &str) -> Written {
    if name.chars().all(char::is_lowercase) {
        return Written::Literal(name.to_owned());
    }
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: format!("JobStatus.{name}"),
    })
}

fn read<T: DeserializeOwned>(value: serde_json::Value) -> T {
    serde_json::from_value(value).expect("the test's record reads")
}

impl System {
    /// Adds the provided port `app/<entity>/port:<port>`, which a task
    /// runs, and its behavior, which takes `steps` in one line.
    fn port(mut self, entity: &str, port: &str, steps: &[Step]) -> System {
        let provided = format!("app/{entity}/port:{port}");
        let behavior = format!("app/{entity}/beh:{port}");
        let entry = format!("app/unit:app/entry:task-{entity}-{port}");
        let node = |slug: &str| format!("{behavior}/n:{slug}");
        let effect = |slug: &str| format!("app/unit:app/effect:{entity}-{port}-{slug}");
        let mut nodes = Vec::new();
        let mut line = vec![None];
        for step in steps {
            let slug = match step {
                Step::Commit(slug, writes) => {
                    let writes: Vec<String> = (writes.iter())
                        .map(|var| format!("{JOB}/var:{var}"))
                        .collect();
                    self.derived.moves.push(read(json!({
                        "id": format!("{behavior}/move:{slug}"),
                        "closes": node(slug),
                        "nodes": [node(slug)],
                        "writes": writes,
                        "verdict": "atomic",
                        "evidence": [{"isolation": {
                            "level": "read-committed",
                            "from": {"default": "app/unit:app/rule:read-committed"},
                        }}],
                    })));
                    nodes.push(json!({"id": node(slug), "kind": "flush", "effect": effect(slug)}));
                    slug
                }
                Step::Send(slug, to) => {
                    let required = format!("app/{entity}/port:send-{slug}");
                    self.derived.ports.push(read(json!({
                        "id": required,
                        "kind": {"required": {"on": {"named": slug}, "effects": [effect(slug)]}},
                    })));
                    self.linked.wires.push(read(json!({
                        "id": format!("{required}/wire:{slug}"),
                        "from": required,
                        "to": to,
                        "match": "exact",
                        "delivery": "at-least-once",
                    })));
                    nodes.push(json!({"id": node(slug), "kind": "send", "effect": effect(slug)}));
                    slug
                }
                Step::Start(slug, to) => {
                    let required = format!("app/{entity}/port:entry-task-{slug}");
                    let starts = format!("app/unit:app/entry:task-{slug}");
                    self.derived.ports.push(read(json!({
                        "id": required,
                        "kind": {"required": {"on": {"entry": starts}}},
                    })));
                    self.linked.wires.push(read(json!({
                        "id": format!("{required}/wire:{slug}"),
                        "from": required,
                        "to": to,
                        "match": "exact",
                        "delivery": "at-least-once",
                    })));
                    nodes.push(json!({"id": node(slug), "kind": "send", "starts": starts}));
                    slug
                }
            };
            line.push(Some(node(slug)));
        }
        line.push(None);
        let edges: Vec<_> = (line.windows(2))
            .map(|pair| json!({"from": pair[0], "to": pair[1]}))
            .collect();
        self.derived.behaviors.push(read(
            json!({"id": behavior, "port": provided, "nodes": nodes, "edges": edges}),
        ));
        self.derived.ports.push(read(
            json!({"id": provided, "kind": {"provided": {"entry": entry}}}),
        ));
        for anchored in [&behavior, &provided] {
            self.derived.anchors.push(read(json!({
                "id": anchored, "path": format!("app/{entity}.py"), "lines": [1, 1], "quote": "def run():",
            })));
        }
        self.facts.entries.push(read(json!({
            "id": entry,
            "kind": {"task": {"handler": {"module": format!("app.{entity}"), "name": "run"}}},
            "site": format!("app/unit:app/site:{entity}-{port}"),
            "source": "extractor",
        })));
        self
    }

    /// Adds the variable `var:<var>` of `job`, which the effects `tests`
    /// test and whose machine, when there are `transitions`, makes each
    /// `(from, to, effect)`, `from` being `none`, `any` or a state.
    fn var(mut self, var: &str, tests: &[&str], transitions: &[(&str, &str, &str)]) -> System {
        let variable = format!("{JOB}/var:{var}");
        let field = format!("app/unit:app/field:app-models-job-{var}");
        let tests: Vec<String> = (tests.iter())
            .map(|slug| format!("app/unit:app/effect:{slug}"))
            .collect();
        self.facts.fields.push(read(json!({
            "id": field,
            "owner": {"module": "app.models", "name": "Job"},
            "name": var,
            "tests": tests,
            "source": "extractor",
        })));
        self.derived
            .state_vars
            .push(read(json!({"id": variable, "field": field})));
        self.derived.anchors.push(read(json!({
            "id": variable, "path": "app/models.py", "lines": [1, 1], "quote": "class Job:",
        })));
        let transitions: BTreeSet<Transition> = (transitions.iter())
            .map(|(from, to, effect)| Transition {
                from: match *from {
                    "none" => TransitionFrom::None,
                    "any" => TransitionFrom::Any,
                    from => TransitionFrom::Value(state(from)),
                },
                to: Some(state(to)),
                by: id(&format!("app/unit:app/effect:{effect}")),
            })
            .collect();
        if !transitions.is_empty() {
            self.derived.machines.push(Machine {
                id: id(&format!("{variable}/machine:{var}")),
                transitions,
            });
        }
        self
    }

    /// Adds the actor `app/actor:<actor>`, which drives the ports `drives`.
    fn actor(mut self, actor: &str, drives: &[&str]) -> System {
        self.linked.actors.push(read(json!({
            "id": format!("app/actor:{actor}"),
            "kind": {"actor": {"drives": drives}},
        })));
        self
    }

    fn ladder(&self) -> Ladder {
        derive(&id("app"), &self.derived, &self.facts, &self.linked).expect("the ladder derives")
    }
}

/// The classes of `ladder` at the level `kind`, by ID, each with the IDs of
/// its children.
fn on_level<'a>(ladder: &'a Ladder, kind: &str) -> BTreeMap<&'a str, Vec<&'a str>> {
    let level = format!("/level:{kind}/");
    (ladder.classes.iter())
        .filter(|class| class.id.as_str().contains(&level))
        .map(|class| {
            let children = class.children.iter().map(Id::as_str).collect();
            (class.id.as_str(), children)
        })
        .collect()
}

/// The client submits a job, which a worker claims and finishes, and an
/// operator cancels it from any state. The worker leaves `PENDING` and
/// `RUNNING`, so the outcomes are `DONE`, which only the operator leaves,
/// and `CANCELLED`, which a write from any state to it does not leave.
#[test]
fn a_state_a_worker_leaves_is_no_rest_state() {
    let ladder = system()
        .port(
            "api",
            "submit",
            &[
                Step::Commit("add", &["status"]),
                Step::Send("delay", "app/worker/port:run"),
            ],
        )
        .port(
            "worker",
            "run",
            &[
                Step::Commit("claim", &["status"]),
                Step::Commit("finish", &["status"]),
            ],
        )
        .port("command", "cancel", &[Step::Commit("cancel", &["status"])])
        .var(
            "status",
            &[],
            &[
                ("none", "PENDING", "api-submit-add"),
                ("PENDING", "RUNNING", "worker-run-claim"),
                ("RUNNING", "DONE", "worker-run-finish"),
                ("any", "CANCELLED", "command-cancel-cancel"),
            ],
        )
        .actor("client", &["app/api/port:submit"])
        .actor("operator", &["app/command/port:cancel"])
        .ladder();
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([
            (
                "app/level:outcome/class:job-status-cancelled",
                vec!["app/level:goal/class:operator-command-cancel"]
            ),
            (
                "app/level:outcome/class:job-status-done",
                vec!["app/level:goal/class:client-api-submit"]
            ),
        ])
    );
}

/// A worker that archives a job from any state leaves `PENDING` and
/// `DONE`, though the operator alone writes `DONE`: only `ARCHIVED` is an
/// outcome.
#[test]
fn a_worker_s_write_from_any_state_leaves_every_other_state() {
    let ladder = system()
        .port("api", "submit", &[Step::Commit("add", &["status"])])
        .port(
            "command",
            "approve",
            &[
                Step::Commit("approve", &["status"]),
                Step::Send("delay", "app/worker/port:archive"),
            ],
        )
        .port("worker", "archive", &[Step::Commit("archive", &["status"])])
        .var(
            "status",
            &[],
            &[
                ("none", "PENDING", "api-submit-add"),
                ("PENDING", "DONE", "command-approve-approve"),
                ("any", "ARCHIVED", "worker-archive-archive"),
            ],
        )
        .actor("client", &["app/api/port:submit"])
        .actor("operator", &["app/command/port:approve"])
        .ladder();
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([(
            "app/level:outcome/class:job-status-archived",
            vec!["app/level:goal/class:operator-command-approve"]
        )])
    );
}

/// One schedule module starts two tasks, nightly and weekly: each
/// schedule's goal holds only the task it starts, and each literal state
/// its task writes is an outcome under that goal.
#[test]
fn a_schedule_s_goal_holds_only_the_task_it_starts() {
    let ladder = system()
        .port(
            "beat",
            "nightly",
            &[Step::Start("tally", "app/worker/port:tally")],
        )
        .port(
            "beat",
            "weekly",
            &[Step::Start("report", "app/worker/port:report")],
        )
        .port("worker", "tally", &[Step::Commit("count", &["status"])])
        .port("worker", "report", &[Step::Commit("mail", &["status"])])
        .var(
            "status",
            &[],
            &[
                ("none", "counted", "worker-tally-count"),
                ("none", "mailed", "worker-report-mail"),
            ],
        )
        .actor("clock", &["app/beat/port:nightly", "app/beat/port:weekly"])
        .ladder();
    assert_eq!(
        on_level(&ladder, "goal"),
        BTreeMap::from([
            (
                "app/level:goal/class:clock-beat-nightly",
                vec![
                    "app/level:activation/class:beat-nightly-none",
                    "app/level:activation/class:worker-tally-count"
                ]
            ),
            (
                "app/level:goal/class:clock-beat-weekly",
                vec![
                    "app/level:activation/class:beat-weekly-none",
                    "app/level:activation/class:worker-report-mail"
                ]
            ),
        ])
    );
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([
            (
                "app/level:outcome/class:job-status-counted",
                vec!["app/level:goal/class:clock-beat-nightly"]
            ),
            (
                "app/level:outcome/class:job-status-mailed",
                vec!["app/level:goal/class:clock-beat-weekly"]
            ),
        ])
    );
}

/// Stage 5 makes only actors; an entity of another kind among them is a
/// bug.
#[test]
#[should_panic(expected = "stage 5 makes only actors")]
fn an_actor_of_another_kind_panics_naming_the_invariant() {
    let mut system = system()
        .port("api", "submit", &[Step::Commit("add", &["status"])])
        .var("status", &[], &[("none", "PENDING", "api-submit-add")]);
    system.linked.actors.push(read(json!({
        "id": "app/actor:client",
        "kind": "system",
    })));
    system.ladder();
}

/// The client's insert takes `PENDING` from a column default, so its move
/// makes the transition `none→PENDING` but writes no variable: it is in
/// the cone, so no support, and the activation class holds it.
#[test]
fn a_move_making_a_transition_without_writing_is_no_support() {
    let ladder = system()
        .port("api", "submit", &[Step::Commit("add", &[])])
        .var("status", &[], &[("none", "PENDING", "api-submit-add")])
        .actor("client", &["app/api/port:submit"])
        .ladder();
    let support: Vec<&BTreeSet<Id>> = (ladder.levels.iter())
        .map(|level| &level.support)
        .filter(|support| !support.is_empty())
        .collect();
    assert_eq!(support, Vec::<&BTreeSet<Id>>::new());
    assert_eq!(
        on_level(&ladder, "activation"),
        BTreeMap::from([(
            "app/level:activation/class:api-submit-add",
            vec!["app/api/beh:submit/move:add"]
        )])
    );
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([(
            "app/level:outcome/class:job-status-pending",
            vec!["app/level:goal/class:client-api-submit"]
        )])
    );
}

/// The client's insert leaves `none` and nothing leaves `PENDING`: `none`
/// is where a job starts, not where it ends, so `PENDING` is the one
/// outcome.
#[test]
fn none_is_no_rest_state() {
    let ladder = system()
        .port("api", "submit", &[Step::Commit("add", &["status"])])
        .var("status", &[], &[("none", "PENDING", "api-submit-add")])
        .actor("client", &["app/api/port:submit"])
        .ladder();
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([(
            "app/level:outcome/class:job-status-pending",
            vec!["app/level:goal/class:client-api-submit"]
        )])
    );
}

/// The client's insert gives a job its status and its phase, and the
/// operator closes the phase: outcomes for each variable, and the client's
/// goal, which changes both, under an outcome of each.
#[test]
fn two_machines_give_outcomes_for_each_and_a_goal_changing_both_sits_under_both() {
    let ladder = system()
        .port(
            "api",
            "submit",
            &[Step::Commit("add", &["phase", "status"])],
        )
        .port("command", "close", &[Step::Commit("close", &["phase"])])
        .var(
            "phase",
            &[],
            &[
                ("none", "OPEN", "api-submit-add"),
                ("OPEN", "CLOSED", "command-close-close"),
            ],
        )
        .var("status", &[], &[("none", "PENDING", "api-submit-add")])
        .actor("client", &["app/api/port:submit"])
        .actor("operator", &["app/command/port:close"])
        .ladder();
    let client = "app/level:goal/class:client-api-submit";
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([
            (
                "app/level:outcome/class:job-phase-closed",
                vec!["app/level:goal/class:operator-command-close"]
            ),
            ("app/level:outcome/class:job-phase-open", vec![client]),
            ("app/level:outcome/class:job-status-pending", vec![client]),
        ])
    );
    let goal = (ladder.classes.iter())
        .find(|class| class.id.as_str() == client)
        .expect("the client has a goal");
    let changed: BTreeSet<&str> = (goal.changes.iter())
        .map(|change| change.var.as_str())
        .collect();
    assert_eq!(
        changed,
        BTreeSet::from(["app/db/store:job/var:phase", "app/db/store:job/var:status"])
    );
}

/// The client's port writes the status, reading the owner, and a note no
/// one reads; a worker that reads the count sends to the client's port. The
/// owner and the count are in the status's cone, so only the note's move
/// and the worker's move that writes nothing are support, in no class.
#[test]
fn a_move_outside_every_subject_s_cone_is_support() {
    let ladder = system()
        .port(
            "api",
            "submit",
            &[
                Step::Commit("add", &["status"]),
                Step::Commit("log", &["note"]),
                Step::Commit("own", &["owner"]),
            ],
        )
        .port(
            "worker",
            "tally",
            &[
                Step::Commit("count", &["count"]),
                Step::Commit("ping", &[]),
                Step::Send("again", "app/api/port:submit"),
            ],
        )
        .var("status", &[], &[("none", "PENDING", "api-submit-add")])
        .var("owner", &["api-submit-add"], &[])
        .var("note", &[], &[])
        .var("count", &["worker-tally-again"], &[])
        .actor("client", &["app/api/port:submit"])
        .ladder();
    let support: Vec<&BTreeSet<Id>> = (ladder.levels.iter())
        .filter(|level| level.kind == LevelKind::Move)
        .map(|level| &level.support)
        .collect();
    assert_eq!(
        support,
        [&BTreeSet::from([
            id("app/api/beh:submit/move:log"),
            id("app/worker/beh:tally/move:ping"),
        ])]
    );
    assert_eq!(
        on_level(&ladder, "activation"),
        BTreeMap::from([
            (
                "app/level:activation/class:api-submit-add-own",
                vec!["app/api/beh:submit/move:add", "app/api/beh:submit/move:own"]
            ),
            (
                "app/level:activation/class:worker-tally-count",
                vec!["app/worker/beh:tally/move:count"]
            ),
        ])
    );
}

/// With no variable that has a machine, there is no subject: the build
/// keeps the activation and move levels, sets no move apart as support,
/// and says what goals and outcomes need.
#[test]
fn a_project_with_no_subject_builds_activation_and_move_levels() {
    let ladder = system()
        .port("api", "submit", &[Step::Commit("add", &["note"])])
        .var("note", &["api-submit-add"], &[])
        .actor("client", &["app/api/port:submit"])
        .ladder();
    let levels: Vec<(&str, &BTreeSet<Id>)> = (ladder.levels.iter())
        .map(|level| (level.id.as_str(), &level.support))
        .collect();
    let none = BTreeSet::new();
    assert_eq!(
        levels,
        [("app/level:activation", &none), ("app/level:move", &none)]
    );
    assert_eq!(
        class_ids(&ladder),
        BTreeSet::from(["app/level:activation/class:api-submit-add"])
    );
    let [warning] = ladder.warnings.as_slice() else {
        panic!("one warning, not {:?}", ladder.warnings);
    };
    assert_eq!(
        (warning.id.as_ref(), warning.code, warning.at.as_ref()),
        (None, Code::LevelsNoSubject, None)
    );
    assert!(
        warning
            .message
            .contains("goals and outcomes need a status field with an enum"),
        "{}",
        warning.message
    );
}

fn reference<T: DeserializeOwned + Serialize + Ord>(name: &str) -> Vec<T> {
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    let text = fs::read_to_string(model.join(name)).expect("the reference has the file");
    jsonl::read(&text).expect("the reference's files are canonical")
}

/// report-jobs' step classes as its reference holds them, without the
/// names stage 4 gives them.
fn reference_classes() -> Vec<StepClass> {
    let mut classes: Vec<StepClass> = reference("step_class.jsonl");
    for class in &mut classes {
        class.name = None;
    }
    classes
}

/// report-jobs' stage 3 records, as its reference holds them.
fn report_jobs() -> Mechanical {
    Mechanical {
        ports: reference("port.jsonl"),
        state_vars: reference("state_var.jsonl"),
        anchors: reference("anchors.jsonl"),
        ..mechanical(
            reference("behavior.jsonl"),
            reference("move.jsonl"),
            reference("machine.jsonl"),
        )
    }
}

fn report_jobs_ladder() -> Ladder {
    let facts = Facts {
        entries: reference("entry.jsonl"),
        fields: reference("field.jsonl"),
        flows: reference("flow.jsonl"),
        stored: reference("stored.jsonl"),
        ..Facts::default()
    };
    let entities: Vec<Entity> = reference("entity.jsonl");
    let linked = Linked {
        wires: reference("wire.jsonl"),
        actors: (entities.into_iter())
            .filter(|entity| matches!(entity.kind, EntityKind::Actor { .. }))
            .collect(),
    };
    derive(&id("reports"), &report_jobs(), &facts, &linked).expect("report-jobs' ladder derives")
}

/// A transition of report-jobs' status from `from`, `none` or a state, to
/// `to`.
fn status(from: &str, to: &str) -> Change {
    let written = |name: &str| {
        Written::Member(Definition {
            module: "app.models".to_owned(),
            name: format!("ReportStatus.{name}"),
        })
    };
    Change {
        var: id("reports/db/store:report/var:status"),
        from: if from == "none" {
            TransitionFrom::None
        } else {
            TransitionFrom::Value(written(from))
        },
        to: Some(written(to)),
    }
}

/// The client's request to create a report holds its activations and the
/// worker's, through the wire of its send; asking for a report changes
/// nothing.
#[test]
fn report_jobs_has_four_goals() {
    let ladder = report_jobs_ladder();
    let goals = on_level(&ladder, "goal");
    assert_eq!(
        goals.keys().copied().collect::<Vec<_>>(),
        [
            "reports/level:goal/class:client-api-create-report",
            "reports/level:goal/class:client-api-get-report",
            "reports/level:goal/class:clock-scheduler-requeue-stuck",
            "reports/level:goal/class:operator-command-retry",
        ]
    );
    let activations = on_level(&ladder, "activation");
    let create: Vec<&str> = (activations.keys().copied())
        .filter(|class| {
            class.contains("class:api-create-report-")
                || class.contains("class:worker-generate-report-")
        })
        .collect();
    assert_eq!(create.len(), 5);
    assert_eq!(
        goals["reports/level:goal/class:client-api-create-report"],
        create
    );
    let changes = |goal: &str| {
        (ladder.classes.iter())
            .find(|class| class.id.as_str() == goal)
            .map(|class| class.changes.clone())
            .expect("report-jobs has the goal")
    };
    assert_eq!(
        changes("reports/level:goal/class:client-api-create-report"),
        BTreeSet::from([
            status("none", "PENDING"),
            status("PENDING", "RUNNING"),
            status("RUNNING", "DONE"),
            status("RUNNING", "FAILED"),
            status("RUNNING", "PENDING"),
        ])
    );
    assert_eq!(
        changes("reports/level:goal/class:client-api-get-report"),
        BTreeSet::new()
    );
}

/// `FAILED` is left only by the operator's retry and `DONE` never: both
/// are outcomes, and every goal that runs the worker reaches both.
#[test]
fn report_jobs_has_the_outcomes_done_and_failed() {
    let ladder = report_jobs_ladder();
    let goals = vec![
        "reports/level:goal/class:client-api-create-report",
        "reports/level:goal/class:clock-scheduler-requeue-stuck",
        "reports/level:goal/class:operator-command-retry",
    ];
    assert_eq!(
        on_level(&ladder, "outcome"),
        BTreeMap::from([
            (
                "reports/level:outcome/class:report-status-done",
                goals.clone()
            ),
            ("reports/level:outcome/class:report-status-failed", goals),
        ])
    );
}

/// Every move of report-jobs writes the status, so none is support, and
/// the status is a subject, so there is no warning.
#[test]
fn report_jobs_has_no_support() {
    let ladder = report_jobs_ladder();
    assert!(
        ladder.levels.iter().all(|level| level.support.is_empty()),
        "{:?}",
        ladder.levels
    );
    assert_eq!(ladder.warnings, []);
}

/// `generate_report`'s summary has 12 cases, which differ by what changes
/// no state; its classes are its sequences of moves, as the reference
/// writes them.
#[test]
fn generate_report_s_cases_make_one_class_per_move_sequence() {
    let port = id("reports/worker/port:generate-report");
    let on_port = |classes: Vec<StepClass>| -> Vec<StepClass> {
        (classes.into_iter())
            .filter(|class| class.on == ClassOn::Activation { port: port.clone() })
            .collect()
    };
    let derived = on_port(report_jobs_ladder().classes);
    let expected = on_port(reference_classes());
    assert_eq!(jsonl::write(&derived), jsonl::write(&expected));
    let behaviors: Vec<Behavior> = reference("behavior.jsonl");
    let generate = (behaviors.iter())
        .find(|behavior| behavior.port == port)
        .expect("report-jobs has generate_report");
    let cases = generate
        .summary
        .as_ref()
        .expect("the reference is named")
        .cases
        .len();
    assert_eq!((expected.len(), cases), (3, 12));
}

/// Every level and class of report-jobs is the reference's, without the
/// charters and names stage 4 gives them.
#[test]
fn report_jobs_derives_its_reference_ladder() {
    let ladder = report_jobs_ladder();
    let mut levels: Vec<Level> = reference("level.jsonl");
    for level in &mut levels {
        level.charter = None;
    }
    assert_eq!(jsonl::write(&ladder.levels), jsonl::write(&levels));
    assert_eq!(ladder.classes, reference_classes());
}

/// report-jobs' default split is its reference's components, unnamed: one
/// for each module holding a flow or a stored class, which leaves out
/// `app.db`.
#[test]
fn default_split_is_one_component_per_module() {
    let mut expected: Vec<Entity> = (reference::<Entity>("entity.jsonl").into_iter())
        .filter(|entity| matches!(entity.kind, EntityKind::Component { .. }))
        .collect();
    for component in &mut expected {
        component.name = None;
    }
    assert_eq!(expected.len(), 4);
    let split: Vec<Entity> = (report_jobs_ladder().components.iter())
        .map(Component::entity)
        .collect();
    assert_eq!(split, expected);
}

/// Two modules whose dotted names give one slug share the component of
/// that slug, and a module with flows in two functions is in it once.
#[test]
fn modules_sharing_a_slug_share_a_component() {
    let flow = |slug: &str, module: &str| Flow {
        id: id(&format!("app/unit:app/flow:{slug}")),
        within: Definition {
            module: module.to_owned(),
            name: "f".to_owned(),
        },
        steps: Vec::new(),
        source: Source::Extractor,
    };
    let stored = Stored {
        id: id("app/unit:app/stored:app-models-job"),
        class: Definition {
            module: "app.models".to_owned(),
            name: "Job".to_owned(),
        },
        unique: BTreeSet::new(),
        version: None,
        rule: id("sqlalchemy/rule:store"),
        source: Source::Extractor,
    };
    let facts = Facts {
        flows: vec![
            flow("app-a-b-f", "app.a_b"),
            flow("app-a-b-f-2", "app.a.b"),
            flow("app-a-b-g", "app.a_b"),
        ],
        stored: vec![stored],
        ..Facts::default()
    };
    let linked = Linked {
        wires: Vec::new(),
        actors: Vec::new(),
    };
    let derived = mechanical(Vec::new(), Vec::new(), Vec::new());
    let ladder = derive(&id("app"), &derived, &facts, &linked).expect("the ladder derives");
    let component = |slug: &str, modules: &[&str]| Component {
        id: id(&format!("app/component:{slug}")),
        unit: id("app/unit:app"),
        modules: modules.iter().map(|&module| module.to_owned()).collect(),
    };
    assert_eq!(
        ladder.components,
        [
            component("app-a-b", &["app.a.b", "app.a_b"]),
            component("app-models", &["app.models"]),
        ]
    );
}

/// A module whose dotted name has no ASCII letter takes the slug of its
/// name with its build unit's slug before it, which keeps the name's
/// digits: `模块` and `模块2` of the unit `app` make `app` and `app-2`.
#[test]
fn a_module_with_no_ascii_letter_takes_its_unit_s_slug() {
    let ladder = ladder_of(&[("app", "模块"), ("app", "模块2")]).expect("the ladder derives");
    assert_eq!(
        ladder.components,
        [
            component("app", "app", &["模块"]),
            component("app-2", "app", &["模块2"]),
        ]
    );
}

/// The ladder of the system `app` whose only facts are a flow `f` in each
/// `(unit, module)` of `flows`.
fn ladder_of(flows: &[(&str, &str)]) -> Result<Ladder, Vec<Diagnostic>> {
    let flow = |&(unit, module): &(&str, &str)| Flow {
        id: id(&format!("app/unit:{unit}/flow:f")),
        within: Definition {
            module: module.to_owned(),
            name: "f".to_owned(),
        },
        steps: Vec::new(),
        source: Source::Extractor,
    };
    let facts = Facts {
        flows: flows.iter().map(flow).collect(),
        ..Facts::default()
    };
    let linked = Linked {
        wires: Vec::new(),
        actors: Vec::new(),
    };
    let derived = mechanical(Vec::new(), Vec::new(), Vec::new());
    derive(&id("app"), &derived, &facts, &linked)
}

/// The component `app/component:<slug>` of the build unit `app/unit:<unit>`
/// and `modules`.
fn component(slug: &str, unit: &str, modules: &[&str]) -> Component {
    Component {
        id: id(&format!("app/component:{slug}")),
        unit: id(&format!("app/unit:{unit}")),
        modules: modules.iter().map(|&module| module.to_owned()).collect(),
    }
}

/// Two build units with a module of one dotted name each get a component
/// of their own, which adds its unit's slug, as two units' stores do; a
/// module of one unit alone keeps its slug.
#[test]
fn two_units_with_a_module_of_one_name_get_a_component_each() {
    let flows = [("a", "app.models"), ("b", "app.models"), ("b", "app.api")];
    let ladder = ladder_of(&flows).expect("the ladder derives");
    assert_eq!(
        ladder.components,
        [
            component("a-app-models", "a", &["app.models"]),
            component("app-api", "b", &["app.api"]),
            component("b-app-models", "b", &["app.models"]),
        ]
    );
}

/// A component whose ID adds its unit's slug merges with the component of
/// its unit that already has that ID, as modules whose names give one slug
/// share it.
#[test]
fn a_unit_s_slug_making_its_own_component_s_id_merges_them() {
    let flows = [
        ("a", "app.models"),
        ("a", "a.app.models"),
        ("b", "app.models"),
    ];
    let ladder = ladder_of(&flows).expect("the ladder derives");
    assert_eq!(
        ladder.components,
        [
            component("a-app-models", "a", &["a.app.models", "app.models"]),
            component("b-app-models", "b", &["app.models"]),
        ]
    );
}

/// A component whose ID adds its unit's slug and makes another unit's ID
/// is the error `levels-class-id-taken`, naming both units and their
/// modules, rather than one ID for two units' boxes.
#[test]
fn a_unit_s_slug_making_another_unit_s_component_s_id_is_taken() {
    let flows = [
        ("a", "app.models"),
        ("b", "app.models"),
        ("c", "a.app.models"),
    ];
    let Err(errors) = ladder_of(&flows) else {
        panic!("two units' components take one ID");
    };
    let taken = Diagnostic {
        id: Some(id("app/component:a-app-models")),
        code: Code::LevelsClassIdTaken,
        at: None,
        message: "the components of app/unit:a (app.models) and app/unit:c (a.app.models) take \
                  one ID, app/component:a-app-models; rename a module or raise an issue"
            .to_owned(),
    };
    assert_eq!(errors, [taken]);
}

/// A behavior whose paths fork into `count` moves, each closing a path of
/// its own: `count` classes.
fn fan(count: usize) -> Mechanical {
    let moves: Vec<String> = (0..count).map(|index| format!("m{index}")).collect();
    let mut slugs: Vec<&str> = vec!["fork"];
    slugs.extend(moves.iter().map(String::as_str));
    let mut edges: Vec<(&str, &str)> = vec![("", "fork")];
    for slug in &moves {
        edges.extend([("fork", slug.as_str()), (slug.as_str(), "")]);
    }
    mechanical(
        vec![behavior(&slugs, &edges)],
        moves.iter().map(|slug| closing(slug)).collect(),
        Vec::new(),
    )
}

#[test]
fn a_port_with_63_or_64_classes_builds() {
    for count in [63, 64] {
        assert_eq!(ladder(&fan(count)).classes.len(), count);
    }
}

#[test]
fn a_port_with_65_classes_fails() {
    let Err(errors) = try_ladder(&fan(65)) else {
        panic!("65 classes are over the cap");
    };
    let [error] = errors.as_slice() else {
        panic!("one error per port over the cap, not {errors:?}");
    };
    let at = Location {
        path: "app/worker.py".to_owned(),
        lines: Lines::new(4, 4).expect("line 4 is a line"),
    };
    assert_eq!(
        (error.id.as_ref(), error.code, error.at.as_ref()),
        (Some(&id(PORT)), Code::LevelsTooManyClasses, Some(&at))
    );
    assert!(
        error.message.starts_with(
            "the port app/worker/port:work of `work` in app/worker.py has at least 65 activation \
             classes, more than the cap of 64"
        ) && error
            .message
            .contains("split the function or raise an issue"),
        "{}",
        error.message
    );
}

/// `count` forks in a row, each with one branch through a step of its own
/// and one past it; a move closes at each step when `moves` is set.
fn optional_steps(count: usize, moves: bool) -> Mechanical {
    let forks: Vec<String> = (0..count).map(|index| format!("fork{index}")).collect();
    let steps: Vec<String> = (0..count).map(|index| format!("step{index}")).collect();
    let mut slugs: Vec<&str> = Vec::new();
    let mut edges: Vec<(&str, &str)> = vec![("", "fork0")];
    for (index, (fork, step)) in forks.iter().zip(&steps).enumerate() {
        let next = forks.get(index + 1).map_or("", String::as_str);
        slugs.extend([fork.as_str(), step.as_str()]);
        edges.extend([
            (fork.as_str(), step.as_str()),
            (step.as_str(), next),
            (fork.as_str(), next),
        ]);
    }
    let moves = if moves {
        steps.iter().map(|step| closing(step)).collect()
    } else {
        Vec::new()
    };
    mechanical(vec![behavior(&slugs, &edges)], moves, Vec::new())
}

/// 20 commits a path may each skip make 2^20 sequences of moves; the walk
/// stops at the 65th, so the error comes at once.
#[test]
fn twenty_optional_commits_fail_fast() {
    let derived = optional_steps(20, true);
    let start = Instant::now();
    let Err(errors) = try_ladder(&derived) else {
        panic!("2^20 classes are over the cap");
    };
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "{:?}",
        start.elapsed()
    );
    assert_eq!(
        errors.iter().map(|error| error.code).collect::<Vec<_>>(),
        [Code::LevelsTooManyClasses]
    );
}

/// 20 forks in a row whose branches close no move are one class, and the
/// walk merges the paths that meet with the same moves closed.
#[test]
fn twenty_forks_closing_no_move_are_one_class_at_once() {
    let derived = optional_steps(20, false);
    let start = Instant::now();
    let ladder = ladder(&derived);
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "{:?}",
        start.elapsed()
    );
    assert_eq!(
        class_ids(&ladder),
        BTreeSet::from(["app/level:activation/class:worker-work-none"])
    );
}

/// Moves `a`, `b` and `a-b`: the path closing `a` then `b` and the path
/// closing `a-b` both make the ID `worker-work-a-b`, which fails the build
/// rather than merge two classes.
#[test]
fn two_classes_with_one_id_fail() {
    let derived = mechanical(
        vec![behavior(
            &["fork", "a", "b", "a-b"],
            &[
                ("", "fork"),
                ("fork", "a"),
                ("a", "b"),
                ("b", ""),
                ("fork", "a-b"),
                ("a-b", ""),
            ],
        )],
        vec![closing("a"), closing("b"), closing("a-b")],
        Vec::new(),
    );
    let Err(errors) = try_ladder(&derived) else {
        panic!("two classes take one ID");
    };
    let taken = Diagnostic {
        id: Some(id(&format!("{LEVEL}-a-b"))),
        code: Code::LevelsClassIdTaken,
        at: Some(Location {
            path: "app/worker.py".to_owned(),
            lines: Lines::new(4, 4).expect("line 4 is a line"),
        }),
        message: "two step classes take the ID app/level:activation/class:worker-work-a-b: the \
                  activation class of the port app/worker/port:work of `work` in app/worker.py \
                  closing a, b, and the activation class of the port app/worker/port:work of \
                  `work` in app/worker.py closing a-b; rename one of the functions or raise an \
                  issue"
            .to_owned(),
    };
    assert_eq!(errors, [taken]);
}

/// Every first-close sequence of the paths of `behavior`, each put in
/// [`activation_order`] only once its path is out, and the nodes those
/// paths reach: a walk that tells its states apart by the raw order of the
/// moves closed so far, so it merges no two turn orders of a loop.
fn raw_sequences<'a, 'b>(
    behavior: &'b Behavior,
    closing: &BTreeMap<&Id, &'a Move>,
) -> (BTreeSet<Vec<&'a Move>>, BTreeSet<&'b Id>) {
    let mut found = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut todo: Vec<(Option<&Id>, Vec<&Move>)> = vec![(None, Vec::new())];
    while let Some((at, closed)) = todo.pop() {
        for edge in (behavior.edges.iter()).filter(|edge| edge.from.as_ref() == at) {
            let mut closed = closed.clone();
            let Some(node) = &edge.to else {
                found.insert(closed);
                continue;
            };
            if let Some(&step) = closing.get(node)
                && !closed.contains(&step)
            {
                closed.push(step);
            }
            if seen.insert((node, closed.clone())) {
                todo.push((Some(node), closed));
            }
        }
    }
    let found = (found.into_iter())
        .map(|raw| activation_order(behavior, raw))
        .collect();
    (found, seen.into_iter().map(|(node, _)| node).collect())
}

/// A behavior of 2 to 10 nodes `n1`, `n2`, ..., listed in the order
/// given, with up to 30 edges, where 0 is the way in or out, and up to 5
/// of its nodes closing a move.
fn graphs() -> impl Strategy<Value = (Vec<usize>, Vec<(usize, usize)>, BTreeSet<usize>)> {
    (2..=10_usize).prop_flat_map(|count| {
        (
            Just((1..=count).collect::<Vec<_>>()).prop_shuffle(),
            vec((0..=count, 0..=count), 1..=3 * count),
            btree_set(1..=count, 0..=count.min(5)),
        )
    })
}

proptest! {
    /// The walk, which puts each sequence in activation order as it goes
    /// and merges the paths that meet with the same moves closed, finds
    /// the classes of a walk that merges nothing, or stops at the cap; and
    /// [`reachable`] from the start finds the nodes that walk reaches.
    #[test]
    fn the_walk_finds_the_classes_of_a_walk_that_merges_nothing(
        (order, edges, closes) in graphs()
    ) {
        let name = |index: &usize| if *index == 0 { String::new() } else { format!("n{index}") };
        let slugs: Vec<String> = order.iter().map(name).collect();
        let slugs: Vec<&str> = slugs.iter().map(String::as_str).collect();
        let edges: Vec<(String, String)> = (edges.iter())
            .map(|(from, to)| (name(from), name(to)))
            .collect();
        let edges: Vec<(&str, &str)> = (edges.iter())
            .map(|(from, to)| (from.as_str(), to.as_str()))
            .collect();
        let behavior = behavior(&slugs, &edges);
        let moves: Vec<Move> = closes.iter().map(|index| closing(&name(index))).collect();
        let closing: BTreeMap<&Id, &Move> = moves.iter().map(|step| (&step.closes, step)).collect();
        let found = sequences(&behavior, &closing);
        let (expected, expected_reached) = raw_sequences(&behavior, &closing);
        prop_assert_eq!(reachable(&behavior, None), expected_reached);
        if expected.len() > CAP {
            prop_assert_eq!(found.len(), CAP + 1);
            prop_assert!(found.is_subset(&expected));
        } else {
            prop_assert_eq!(found, expected);
        }
    }
}
