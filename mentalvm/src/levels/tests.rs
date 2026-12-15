#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use mental_model::{Change, EdgeWhen, TransitionFrom, Written};

use crate::load::tests::report_jobs;
use crate::load::{Decision, Does};
use crate::load::{FILES, ModelFiles, load};
use crate::replay::run;
use crate::search::explore;
use crate::search::tests::enumerate;
use crate::step::tests::{JOBS, Model, Run, at, condition, id, label, node, send};
use crate::step::{ActivationId, Answer, Outcome, RowId, Sched, StepId};
use crate::trace::render;

use super::*;

/// report-jobs' client creates a report, and the worker claims it: its
/// first move, `callee-s-commit-0`, closes at the last step.
const CREATE_THEN_CLAIM: &[&str] = &[
    "send port:create-report",
    "data false",
    "move port:create-report",
    "data false",
    "move port:create-report",
    "return",
    "move port:create-report",
    "return",
    "move port:create-report",
    "deliver n:callee-generate-report-delay",
    "move port:generate-report",
    "data false",
    "move port:generate-report",
    "move port:generate-report",
];

const GENERATE: &str = "move port:generate-report";

/// After [`CREATE_THEN_CLAIM`], the worker finds no orders and leaves its
/// loop for the upload, steps 15 to 17, all on nodes both
/// `callee-s-commit-1` and `callee-s-commit-2` hold.
const INTO_THE_UPLOAD: &[&str] = &[GENERATE, "data true", GENERATE];

/// After [`INTO_THE_UPLOAD`], the upload returns and the worker commits the
/// report DONE with `callee-s-commit-2`, step 21.
const TO_DONE: &[&str] = &["return", GENERATE, GENERATE, GENERATE];

fn class(level: &str, slug: &str) -> Id {
    id(&format!("reports/level:{level}/class:{slug}"))
}

fn worker_moves(slugs: &[&str]) -> BTreeSet<Id> {
    (slugs.iter())
        .map(|slug| id(&format!("reports/worker/beh:generate-report/move:{slug}")))
        .collect()
}

/// The tags of report-jobs' run by `choices`, one list after another.
fn report_jobs_tags(choices: &[&[&str]]) -> Vec<Tags> {
    let program = load(&report_jobs()).unwrap();
    let mut run = Run::new(&program);
    for choices in choices {
        run.choose_all(choices);
    }
    project(&program, &run.steps)
}

#[test]
fn an_open_activation_is_tagged_with_the_classes_it_can_still_become() {
    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM]);

    let activations: Vec<Option<Tag>> = tags.into_iter().map(|tags| tags.activation).collect();
    let api = Some(Tag::Class(class(
        "activation",
        "api-create-report-callee-s-commit",
    )));
    let worker = (["1", "2"].iter())
        .map(|last| {
            let slug = format!("worker-generate-report-callee-s-commit-0-callee-s-commit-{last}");
            class("activation", &slug)
        })
        .collect();
    let worker = Some(Tag::Open(worker));
    assert_eq!(activations[..9], vec![api; 9]);
    assert_eq!(activations[9..], vec![worker; 5]);
}

/// Once the upload returns, step 18, the worker stands at the write of
/// DONE: the FAILED path's class is behind it, though the upload's node,
/// which it just ran, still reaches that path.
#[test]
fn an_open_activation_past_a_branch_is_tagged_only_with_what_its_next_node_reaches() {
    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM, INTO_THE_UPLOAD, &["return"]]);

    let done = class(
        "activation",
        "worker-generate-report-callee-s-commit-0-callee-s-commit-2",
    );
    let activations: Vec<Option<Tag>> = tags.into_iter().map(|tags| tags.activation).collect();
    assert_eq!(activations.len(), 18);
    assert_eq!(activations[9..], vec![Some(Tag::Open([done].into())); 9]);
}

#[test]
fn a_step_on_shared_nodes_joins_the_move_that_closes_next() {
    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM, INTO_THE_UPLOAD, TO_DONE]);

    let moves: Vec<BTreeSet<Id>> = tags.into_iter().map(|tags| tags.moves).collect();
    assert_eq!(moves[9], BTreeSet::new());
    assert_eq!(moves[10..14], vec![worker_moves(&["callee-s-commit-0"]); 4]);
    assert_eq!(moves[14..], vec![worker_moves(&["callee-s-commit-2"]); 7]);
}

#[test]
fn a_step_on_shared_nodes_is_tagged_with_both_when_the_trace_ends_first() {
    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM, INTO_THE_UPLOAD]);

    let moves: Vec<BTreeSet<Id>> = tags.into_iter().map(|tags| tags.moves).collect();
    let both = worker_moves(&["callee-s-commit-1", "callee-s-commit-2"]);
    assert_eq!(moves[14..], vec![both; 3]);
}

#[test]
fn an_activation_joins_the_goal_at_the_root_of_its_sender_chain() {
    let redeliver = ["redeliver n:callee-generate-report-delay"];

    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM, &redeliver]);

    let goal = Some(Tag::Class(class("goal", "client-api-create-report")));
    assert!(tags.iter().all(|tags| tags.goal == goal), "{tags:#?}");
    assert_eq!(tags[14].activation, Some(Tag::NotShown));
}

#[test]
fn a_goal_instance_reaches_its_outcome_at_the_commit_of_its_rest_state() {
    let tags = report_jobs_tags(&[CREATE_THEN_CLAIM, INTO_THE_UPLOAD, TO_DONE]);

    let outcomes: Vec<Option<Tag>> = tags.into_iter().map(|tags| tags.outcome).collect();
    let open = (["report-status-done", "report-status-failed"].iter())
        .map(|slug| class("outcome", slug))
        .collect();
    assert_eq!(outcomes[..20], vec![Some(Tag::Open(open)); 20]);
    let done = class("outcome", "report-status-done");
    assert_eq!(outcomes[20..], [Some(Tag::Class(done))]);
}

/// Keeps the lines of `file` that hold none of `dropped`.
fn drop_lines(files: &mut ModelFiles, file: &str, dropped: &[&str]) {
    let text = files.0.get_mut(file).unwrap();
    let kept: Vec<&str> = (text.lines())
        .filter(|line| !dropped.iter().any(|drop| line.contains(drop)))
        .collect();
    *text = kept.join("\n") + "\n";
}

#[test]
fn a_model_with_no_goal_level_tags_only_activations_and_moves() {
    let mut files = report_jobs();
    let upper = [
        "\"id\":\"reports/level:goal",
        "\"id\":\"reports/level:outcome",
    ];
    drop_lines(&mut files, "model/level.jsonl", &upper);
    drop_lines(&mut files, "model/step_class.jsonl", &upper);
    let program = load(&files).unwrap();
    let mut run = Run::new(&program);

    run.choose_all(CREATE_THEN_CLAIM);

    let tags = project(&program, &run.steps);
    assert!(
        (tags.iter()).all(
            |tags| (tags.outcome.is_none() && tags.goal.is_none()) && tags.activation.is_some()
        ),
        "{tags:#?}"
    );
    let trace = render(&program, &run.steps);
    let claim = trace.lines().last().unwrap();
    assert!(
        claim.ends_with(
            "  [activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|\
             worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]"
        ),
        "{claim}"
    );
}

const WORK: &str = "t/worker/port:work";

/// The node `slug` of `WORK`'s behavior, named as the step names it.
fn work_node(slug: &str) -> String {
    at(WORK, slug).to_string()
}

/// The effect the node `slug` of [`work`]'s behavior stands for.
fn effect_of(slug: &str) -> String {
    format!("t/unit:t/effect:{slug}")
}

/// A program that runs nothing, whose ladder has the activation and move
/// levels of `WORK`: its behavior of the nodes `nodes` and the `edges`
/// between them (`""` the start or the end), a move closing at each node
/// of `closes`, and an activation class of each list of `classes`, named
/// after its moves.
fn work(nodes: &[&str], edges: &[(&str, &str)], closes: &[&str], classes: &[&[&str]]) -> Program {
    let end = |slug: &str| (!slug.is_empty()).then(|| work_node(slug));
    let behavior: Behavior = serde_json::from_value(serde_json::json!({
        "id": "t/worker/beh:work",
        "port": WORK,
        "nodes": (nodes.iter()).map(|slug| serde_json::json!({
            "id": work_node(slug), "kind": "flush", "effect": effect_of(slug),
        })).collect::<Vec<_>>(),
        "edges": (edges.iter())
            .map(|(from, to)| serde_json::json!({"from": end(from), "to": end(to)}))
            .collect::<Vec<_>>(),
    }))
    .expect("the test's behavior reads");
    let move_id = |slug: &str| format!("t/worker/beh:work/move:{slug}");
    let moves = (closes.iter())
        .map(|slug| {
            serde_json::from_value(serde_json::json!({
                "id": move_id(slug),
                "closes": work_node(slug),
                "nodes": [work_node(slug)],
                "verdict": "atomic",
                "evidence": [{"isolation": {
                    "level": "read-committed",
                    "from": {"default": "t/unit:t/rule:read-committed"},
                }}],
            }))
            .expect("the test's move reads")
        })
        .collect();
    let classes = (classes.iter())
        .map(|children| {
            let slug = if children.is_empty() {
                "none".to_owned()
            } else {
                children.join("-")
            };
            serde_json::from_value(serde_json::json!({
                "id": format!("t/level:activation/class:{slug}"),
                "on": {"activation": {"port": WORK}},
                "children": children.iter().map(|slug| move_id(slug)).collect::<Vec<_>>(),
            }))
            .expect("the test's class reads")
        })
        .collect();
    let mut program = Model::new().0;
    program.ladder = Ladder {
        kinds: BTreeSet::from([LevelKind::Activation, LevelKind::Move]),
        classes,
        flows: BTreeMap::from([(id(WORK), (behavior, moves))]),
        support: BTreeSet::new(),
        move_changes: BTreeMap::new(),
    };
    program
}

/// The client's first request to `WORK`, run.
fn work_activation() -> ActivationId {
    ActivationId {
        port: id(WORK),
        message: MessageId {
            from: Sender::Actor(id("t/actor:client")),
            node: id(WORK),
            occurrence: 1,
            copy: 0,
        },
    }
}

/// One activation of `WORK` stepping through `path`, then standing at
/// `then`, or ended by its last step when `then` is `None`.
fn through(path: &[&str], then: Option<&str>) -> Vec<Step> {
    let activation = work_activation();
    let next = (path.iter().skip(1).copied().map(Some)).chain([then]);
    let mut steps: Vec<Step> = (path.iter().zip(next))
        .map(|(slug, next)| Step {
            choice: Choice::Sched(Sched::Move(activation.clone())),
            activation: Some(activation.clone()),
            node: Some(id(&work_node(slug))),
            events: Vec::new(),
            stands_at: next.map(|slug| id(&work_node(slug))),
        })
        .collect();
    if then.is_none() {
        let last = steps.last_mut().expect("the test's path has a step");
        last.events.push(Event::End {
            raised: false,
            rollback: false,
            acked: false,
        });
    }
    steps
}

fn activation_tags(program: &Program, steps: &[Step]) -> Vec<Option<Tag>> {
    (project(program, steps).into_iter())
        .map(|tags| tags.activation)
        .collect()
}

#[test]
fn an_activation_whose_moves_fit_no_class_is_not_shown() {
    let nodes = ["a", "b"];
    let edges = [("", "a"), ("a", "b"), ("a", ""), ("b", "")];
    let only_both = work(&nodes, &edges, &nodes, &[&["a", "b"]]);
    let only_b = work(&nodes, &edges, &nodes, &[&["b"]]);

    let ended = activation_tags(&only_both, &through(&["a"], None));
    let open = activation_tags(&only_b, &through(&["a"], Some("b")));

    assert_eq!(ended, [Some(Tag::NotShown)]);
    assert_eq!(open, [Some(Tag::NotShown)]);
}

/// The loop `l` turns through `x` into `a` or `b`: on its first turn the
/// activation closed `b`, and the class of both lists `a` first, so a
/// rule of classes that start with the moves closed would miss it.
#[test]
fn an_open_activation_in_a_loop_is_tagged_with_the_classes_holding_its_moves() {
    let nodes = ["l", "x", "a", "b"];
    let edges = [
        ("", "l"),
        ("l", "x"),
        ("x", "a"),
        ("x", "b"),
        ("a", "l"),
        ("b", "l"),
        ("l", ""),
    ];
    let program = work(
        &nodes,
        &edges,
        &["a", "b"],
        &[&[], &["a"], &["b"], &["a", "b"]],
    );

    let tags = activation_tags(&program, &through(&["l", "x", "b", "l"], Some("x")));

    let open = ["b", "a-b"].map(|slug| id(&format!("t/level:activation/class:{slug}")));
    assert_eq!(tags, vec![Some(Tag::Open(open.into())); 4]);
}

/// The same loop, ended after closing `b` and then `a`: the class lists
/// them in the order the activation reaches their nodes, `a` first.
#[test]
fn an_ended_activation_takes_the_class_of_its_moves_in_activation_order() {
    let nodes = ["l", "x", "a", "b"];
    let edges = [
        ("", "l"),
        ("l", "x"),
        ("x", "a"),
        ("x", "b"),
        ("a", "l"),
        ("b", "l"),
        ("l", ""),
    ];
    let program = work(&nodes, &edges, &["a", "b"], &[&["a"], &["b"], &["a", "b"]]);

    let tags = activation_tags(&program, &through(&["l", "x", "b", "l", "x", "a"], None));

    let both = id("t/level:activation/class:a-b");
    assert_eq!(tags, vec![Some(Tag::Class(both)); 6]);
}

/// The loop `s` turns into `a` or leaves through `b`, and both moves hold
/// `s`: each pass through `s` joins the move that closes next.
#[test]
fn a_step_on_a_node_two_moves_share_joins_the_one_that_closes_first() {
    let nodes = ["s", "a", "b"];
    let edges = [("", "s"), ("s", "a"), ("a", "s"), ("s", "b"), ("b", "")];
    let mut program = work(&nodes, &edges, &["a", "b"], &[&["a", "b"]]);
    let (_, moves) = program.ladder.flows.get_mut(&id(WORK)).unwrap();
    for step in moves {
        step.nodes.insert(id(&work_node("s")));
    }

    let tags = project(&program, &through(&["s", "a", "s", "b"], None));

    let moves: Vec<BTreeSet<Id>> = tags.into_iter().map(|tags| tags.moves).collect();
    let [a, b] =
        ["a", "b"].map(|slug| BTreeSet::from([id(&format!("t/worker/beh:work/move:{slug}"))]));
    assert_eq!(moves, [a.clone(), a, b.clone(), b]);
}

#[test]
fn an_ended_activation_is_classed_without_its_support_moves() {
    let nodes = ["a", "s"];
    let edges = [("", "a"), ("a", "s"), ("s", "")];
    let mut program = work(&nodes, &edges, &nodes, &[&["a"]]);
    program
        .ladder
        .support
        .insert(id("t/worker/beh:work/move:s"));

    let tags = activation_tags(&program, &through(&nodes, None));

    let a = id("t/level:activation/class:a");
    assert_eq!(tags, vec![Some(Tag::Class(a)); 2]);
}

/// `x` turns into `a` or `b`, and `a` sends through a port with no wire:
/// the run halts at `a`, past the branch, so the activation stands there
/// and can no longer become `b`'s class.
#[test]
fn an_activation_halted_past_a_branch_stands_at_the_node_it_halted_at() {
    let nodes = ["x", "a", "b"];
    let edges = [("", "x"), ("x", "a"), ("x", "b"), ("a", ""), ("b", "")];
    let mut program = (Model::new().actor(WORK))
        .flow(
            WORK,
            vec![
                ("x", node(condition("t/worker/pred:p", Decision::Choose))),
                ("a", node(send(JOBS))),
                ("b", node(Does::Flush)),
            ],
            &[
                ("start", "x", None),
                ("x", "a", Some(EdgeWhen::True)),
                ("x", "b", Some(EdgeWhen::False)),
                ("a", "end", None),
                ("b", "end", None),
            ],
        )
        .0;
    program.ladder = work(&nodes, &edges, &["a", "b"], &[&["a"], &["b"]]).ladder;
    let mut run = Run::new(&program);

    run.choose_all(&["send port:work", "data true", "move port:work"]);

    let halted = run.steps.last().unwrap();
    assert_eq!(halted.node, Some(id(&work_node("a"))));
    assert_eq!(halted.stands_at, halted.node);
    let a = id("t/level:activation/class:a");
    assert_eq!(
        activation_tags(&program, &run.steps),
        vec![Some(Tag::Open([a].into())); 3]
    );
}

#[test]
fn a_model_with_no_activation_level_tags_no_activation() {
    let nodes = ["a"];
    let mut program = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[]);
    program.ladder.kinds.remove(&LevelKind::Activation);
    let mut steps = through(&["a"], None);
    steps.push(Step {
        choice: Choice::Env(Env::Redeliver(work_activation().message)),
        activation: None,
        node: None,
        events: Vec::new(),
        stands_at: None,
    });

    let tags = project(&program, &steps);

    let moves = BTreeSet::from([id("t/worker/beh:work/move:a")]);
    assert_eq!(
        tags,
        [
            Tags {
                moves,
                ..Tags::default()
            },
            Tags::default()
        ]
    );
}

fn goal_class(actor: &str, port: &str) -> StepClass {
    serde_json::from_value(serde_json::json!({
        "id": format!("t/level:goal/class:{actor}-{port}"),
        "on": {"goal": {"actor": format!("t/actor:{actor}"), "port": format!("t/worker/port:{port}")}},
        "children": ["t/level:activation/class:a"],
    }))
    .expect("the test's goal class reads")
}

/// The outcome class of `var` written "done", over the goal class `goal`.
fn outcome_class(var: &str, goal: &str) -> StepClass {
    serde_json::from_value(serde_json::json!({
        "id": format!("t/level:outcome/class:{var}-done"),
        "on": {"outcome": {"var": format!("t/var:{var}"), "state": {"literal": "done"}}},
        "children": [format!("t/level:goal/class:{goal}")],
    }))
    .expect("the test's outcome class reads")
}

fn commit(var: &str, state: &str) -> Event {
    Event::Commit {
        row: RowId(StepId {
            activation: work_activation(),
            index: 0,
        }),
        changes: vec![(
            id(&format!("t/var:{var}")),
            TransitionFrom::Any,
            Some(Written::Literal(state.to_owned())),
            id(&effect_of("a")),
        )],
    }
}

#[test]
fn a_goal_instance_takes_its_own_actor_s_goal_and_the_outcome_its_commit_writes() {
    let nodes = ["a"];
    let mut program = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[&["a"]]);
    program
        .ladder
        .kinds
        .extend([LevelKind::Goal, LevelKind::Outcome]);
    program.ladder.classes.extend([
        goal_class("other", "work"),
        goal_class("client", "other"),
        goal_class("client", "work"),
        outcome_class("a", "client-work"),
        outcome_class("b", "client-work"),
        outcome_class("c", "other-work"),
    ]);
    let mut steps = through(&["a", "a", "a"], None);
    steps[0].events.push(commit("b", "running"));
    steps[1].events.push(commit("b", "done"));
    steps[2].events.push(commit("a", "done"));

    let tags = project(&program, &steps);

    let goal = Some(Tag::Class(id("t/level:goal/class:client-work")));
    let open = ["a", "b"].map(|var| id(&format!("t/level:outcome/class:{var}-done")));
    let done = id("t/level:outcome/class:b-done");
    let read: Vec<_> = (tags.into_iter())
        .map(|tags| (tags.goal, tags.outcome))
        .collect();
    assert_eq!(
        read,
        [
            (goal.clone(), Some(Tag::Open(open.into()))),
            (goal.clone(), Some(Tag::Class(done.clone()))),
            (goal, Some(Tag::Class(done))),
        ]
    );
}

const STATUS: &str = "t/var:status";

/// A change of `STATUS` from `from`, `none`, `any` or a state, to `to`.
fn change(from: &str, to: &str) -> Change {
    let from = match from {
        "none" => TransitionFrom::None,
        "any" => TransitionFrom::Any,
        state => TransitionFrom::Value(Written::Literal(state.to_owned())),
    };
    Change {
        var: id(STATUS),
        from,
        to: Some(Written::Literal(to.to_owned())),
    }
}

/// The commit of `changes` to the row `index` of [`work_activation`], made
/// by the write at the node `written_at` of [`work`].
fn commit_to(index: u32, written_at: &str, changes: Vec<Change>) -> Event {
    Event::Commit {
        row: RowId(StepId {
            activation: work_activation(),
            index,
        }),
        changes: (changes.into_iter())
            .map(|change| {
                (
                    change.var,
                    change.from,
                    change.to,
                    id(&effect_of(written_at)),
                )
            })
            .collect(),
    }
}

/// `WORK` with a machine on `STATUS`, the nodes `a` and `b` and a move `a`
/// that holds only `a`, its activation class, the client's goal and the
/// outcome over it; at each level, from the outcome down to the move,
/// the class holds the changes `held` lists for it.
fn levelled(held: [Vec<Change>; 4]) -> Program {
    let nodes = ["a", "b"];
    let edges = [("", "a"), ("a", "b"), ("b", "")];
    let mut program = work(&nodes, &edges, &["a"], &[&["a"]]);
    (program.ladder.kinds).extend([LevelKind::Goal, LevelKind::Outcome]);
    (program.ladder.classes).extend([
        goal_class("client", "work"),
        outcome_class("status", "client-work"),
    ]);
    let [outcome, goal, activation, step] = held;
    for class in &mut program.ladder.classes {
        let changes = match class.on {
            ClassOn::Outcome { .. } => &outcome,
            ClassOn::Goal { .. } => &goal,
            ClassOn::Activation { .. } => &activation,
        };
        class.changes = changes.iter().cloned().collect();
    }
    let changes = step.into_iter().collect();
    (program.ladder.move_changes).insert(id("t/worker/beh:work/move:a"), changes);
    program.legal.insert(id(STATUS), BTreeSet::new());
    program
}

/// The step of [`work_activation`] at `node` that does `events`.
fn doing(node: &str, events: Vec<Event>) -> Step {
    let mut step = through(&[node], None).remove(0);
    step.events = events;
    step
}

fn breach(level: LevelKind, class: &str, change: Change) -> Breach {
    let class = id(&format!("t/level:{}/class:{class}", word(level)));
    Breach {
        level,
        class,
        change,
    }
}

/// Review Focus 3: a requeue resets many rows in one commit step; each
/// row's transition runs from that row's own state.
#[test]
fn run_check_checks_each_row_s_transition() {
    let reset = change("running", "pending");
    let program = levelled([(); 4].map(|()| vec![reset.clone()]));
    let stale = change("done", "pending");

    let two_resets = doing(
        "a",
        vec![
            commit_to(1, "a", vec![reset.clone()]),
            commit_to(2, "a", vec![reset]),
        ],
    );
    let reset_and_stale = doing(
        "a",
        vec![
            commit_to(1, "a", vec![change("running", "pending")]),
            commit_to(2, "a", vec![stale.clone()]),
        ],
    );

    assert_eq!(run_check(&program, &two_resets), None);
    assert_eq!(
        run_check(&program, &reset_and_stale),
        Some(breach(LevelKind::Outcome, "status-done", stale))
    );
}

#[test]
fn run_check_reports_the_highest_failing_level() {
    let claim = change("pending", "running");
    let reset = change("running", "pending");
    let mut program = levelled([
        vec![claim.clone(), reset.clone()],
        vec![claim.clone()],
        vec![claim.clone()],
        vec![claim],
    ]);
    let stale = change("done", "running");
    let illegal = Outcome::IllegalWrite {
        var: id(STATUS),
        from: stale.from.clone(),
        to: stale.to.clone(),
        by: id(&effect_of("a")),
    };
    let resets = doing("a", vec![commit_to(1, "a", vec![reset.clone()])]);
    let overwrites = doing("a", vec![Event::Outcome(illegal)]);

    let only_the_outcome_holds = run_check(&program, &resets);
    let none_holds = run_check(&program, &overwrites);
    (program.ladder.kinds).retain(|kind| *kind > LevelKind::Goal);
    let below_the_goal = run_check(&program, &resets);

    assert_eq!(
        only_the_outcome_holds,
        Some(breach(LevelKind::Goal, "client-work", reset.clone()))
    );
    assert_eq!(
        none_holds,
        Some(breach(LevelKind::Outcome, "status-done", stale))
    );
    assert_eq!(
        below_the_goal,
        Some(breach(LevelKind::Activation, "a", reset))
    );
}

/// F17: a breach is the illegal write that ends its step only on that
/// write's own transition, never on a row the same flush committed first.
#[test]
fn a_breach_is_an_illegal_write_only_on_its_own_transition() {
    let (reset, stale) = (change("running", "pending"), change("done", "running"));
    let illegal = Event::Outcome(Outcome::IllegalWrite {
        var: id(STATUS),
        from: stale.from.clone(),
        to: stale.to.clone(),
        by: id(&effect_of("a")),
    });
    let commit = commit_to(1, "a", vec![reset.clone()]);
    let ends_illegally = doing("a", vec![commit.clone(), illegal]);
    let commits = doing("a", vec![commit]);
    let on = |change| breach(LevelKind::Goal, "client-work", change);

    assert!(is_illegal_write(&on(stale), &ends_illegally));
    assert!(!is_illegal_write(&on(reset.clone()), &ends_illegally));
    assert!(!is_illegal_write(&on(reset), &commits));
}

/// A change from any state holds a commit from a state, never the insert
/// of a new row; a variable with no machine is not checked; a write at a
/// node no move holds is checked from its goal up, and one at a node a
/// move holds without closing there, as the write-run rule makes, against
/// that move; a redelivery commits nothing.
#[test]
fn run_check_passes_a_transition_its_classes_hold() {
    let claim = change("pending", "running");
    let program = levelled([(); 4].map(|()| vec![change("any", "running")]));
    let untracked = Change {
        var: id("t/var:path"),
        ..change("none", "x")
    };
    let inserted = change("none", "running");
    let redelivery = Step {
        choice: Choice::Env(Env::Redeliver(work_activation().message)),
        activation: None,
        node: None,
        events: Vec::new(),
        stands_at: None,
    };

    let claims = doing("a", vec![commit_to(1, "a", vec![claim.clone(), untracked])]);
    let inserts = doing("a", vec![commit_to(1, "a", vec![inserted.clone()])]);
    let held_from_the_goal_up =
        levelled([vec![claim.clone()], vec![claim.clone()], vec![], vec![]]);
    let mut merged = levelled([vec![claim.clone()], vec![claim.clone()], vec![], vec![]]);
    let (_, moves) = merged.ladder.flows.get_mut(&id(WORK)).unwrap();
    moves[0].nodes.insert(id(&work_node("b")));
    let claims_at_b = doing("b", vec![commit_to(1, "b", vec![claim.clone()])]);
    let claims_in_the_move = doing("a", vec![commit_to(1, "a", vec![claim.clone()])]);

    assert_eq!(run_check(&program, &claims), None);
    assert_eq!(
        run_check(&program, &inserts),
        Some(breach(LevelKind::Outcome, "status-done", inserted))
    );
    assert_eq!(run_check(&held_from_the_goal_up, &claims_at_b), None);
    assert_eq!(
        run_check(&merged, &claims_at_b),
        Some(breach(LevelKind::Activation, "a", claim.clone()))
    );
    assert_eq!(
        run_check(&held_from_the_goal_up, &claims_in_the_move),
        Some(breach(LevelKind::Activation, "a", claim))
    );
    assert_eq!(run_check(&program, &redelivery), None);
}

#[test]
fn run_check_skips_a_level_with_no_class_and_checks_the_ones_below() {
    let claim = change("pending", "running");
    let mut program = levelled([vec![], vec![claim.clone()], vec![], vec![]]);
    (program.ladder.classes).retain(|class| !matches!(class.on, ClassOn::Outcome { .. }));
    let claims = doing("a", vec![commit_to(1, "a", vec![claim.clone()])]);

    assert_eq!(
        run_check(&program, &claims),
        Some(breach(LevelKind::Activation, "a", claim))
    );
}

/// [`work`] with the nodes `a` and `b` in turn, a move closing at each and
/// an activation class of each, a machine on `STATUS`, and the changes
/// `classes` gives each class and `moves` each move, `a`'s first.
fn two_moves(classes: [Vec<Change>; 2], moves: [Vec<Change>; 2]) -> Program {
    let nodes = ["a", "b"];
    let edges = [("", "a"), ("a", "b"), ("b", "")];
    let mut program = work(&nodes, &edges, &nodes, &[&["a"], &["b"]]);
    for (class, held) in program.ladder.classes.iter_mut().zip(classes) {
        class.changes = held.into_iter().collect();
    }
    for (slug, held) in nodes.into_iter().zip(moves) {
        let move_id = id(&format!("t/worker/beh:work/move:{slug}"));
        (program.ladder.move_changes).insert(move_id, held.into_iter().collect());
    }
    program.legal.insert(id(STATUS), BTreeSet::new());
    program
}

#[test]
fn run_check_takes_only_the_activation_classes_holding_the_write_s_move() {
    let claim = change("pending", "running");
    let program = two_moves([vec![], vec![claim.clone()]], [vec![], vec![claim.clone()]]);
    let claims = doing("a", vec![commit_to(1, "a", vec![claim.clone()])]);

    assert_eq!(
        run_check(&program, &claims),
        Some(breach(LevelKind::Activation, "a", claim))
    );
}

/// An `UPDATE` writes without a pending write, so stage 6 closes a move
/// there, while the transaction commits it at the flush after it, which
/// lies in the next move: the write's move holds the commit.
#[test]
fn run_check_checks_a_commit_against_the_move_of_its_write() {
    let claim = change("pending", "running");
    let done = change("running", "done");
    let nodes = ["c1", "f1", "c2"];
    let edges = [("", "c1"), ("c1", "f1"), ("f1", "c2"), ("c2", "")];
    let mut program = work(&nodes, &edges, &["c1", "c2"], &[&["c1", "c2"]]);
    program.ladder.classes[0].changes = BTreeSet::from([claim.clone(), done.clone()]);
    let move_id = |slug: &str| id(&format!("t/worker/beh:work/move:{slug}"));
    (program.ladder.move_changes).insert(move_id("c1"), BTreeSet::from([claim.clone()]));
    (program.ladder.move_changes).insert(move_id("c2"), BTreeSet::from([done]));
    let (_, moves) = program.ladder.flows.get_mut(&id(WORK)).unwrap();
    moves[1].nodes.insert(id(&work_node("f1")));
    program.legal.insert(id(STATUS), BTreeSet::new());
    let flush = doing("f1", vec![commit_to(1, "c1", vec![claim])]);

    assert_eq!(run_check(&program, &flush), None);
}

/// F17: report-jobs' operator reads the report to retry by an argument no
/// run binds to a row, so its read finds no row and the retry refuses on
/// either branch: its commit is the one class no run reaches. Every outcome
/// and goal is reached, and requeue's move closes even when no report is
/// stuck.
#[test]
fn check_lists_the_classes_no_run_reached() {
    let program = load(&report_jobs()).unwrap();

    let report = check(&program, 10_000, 1_000_000);

    assert_eq!((report.breach, report.exceeded), (None, None));
    assert_eq!(
        report.unreached,
        [id("reports/command/beh:retry/move:callee-s-commit")]
    );
}

/// F17: with the client's goal class holding neither the create's insert
/// nor the worker's claim, the first step of the first run breaks the map,
/// and the check stops there: the claim's breach, later in that run, is
/// never reported.
#[test]
fn check_stops_at_the_first_breach() {
    let mut program = load(&report_jobs()).unwrap();
    let goal = id("reports/level:goal/class:client-api-create-report");
    let status = id("reports/db/store:report/var:status");
    let state = |name: &str| {
        Written::Member(mental_model::Definition {
            module: "app.models".to_owned(),
            name: format!("ReportStatus.{name}"),
        })
    };
    let insert = Change {
        var: status.clone(),
        from: TransitionFrom::None,
        to: Some(state("PENDING")),
    };
    let claim = Change {
        var: status,
        from: TransitionFrom::Value(state("PENDING")),
        to: Some(state("RUNNING")),
    };
    let class = (program.ladder.classes.iter_mut())
        .find(|class| class.id == goal)
        .unwrap();
    assert!(class.changes.remove(&insert) && class.changes.remove(&claim));

    let (breach, choices) = check(&program, 10_000, 1_000_000).breach.unwrap();

    let breach = (breach.level, breach.class, breach.change);
    assert_eq!(breach, (LevelKind::Goal, goal, insert));
    let labels: Vec<String> = choices.iter().map(crate::step::tests::label).collect();
    assert_eq!(labels.last().unwrap(), "move port:create-report");
    assert!(!labels.iter().any(|label| label.contains("generate-report")));
}

/// F17: a step reaches the outcome class whose variable it brings to the
/// class's rest state, the goal class of the actor and port it sends to,
/// and the move that closes at its node, when the model has a move level.
#[test]
fn reached_names_the_outcome_goal_and_move_a_step_reaches() {
    let levelled = || {
        let mut program = levelled([(); 4].map(|()| Vec::new()));
        program.legal.insert(id("t/var:other"), BTreeSet::new());
        program
    };
    let program = levelled();
    let at_rest = |change| doing("a", vec![commit_to(1, "a", vec![change])]);
    let other = Change {
        var: id("t/var:other"),
        ..change("running", "done")
    };
    let mut send = doing("a", Vec::new());
    (send.activation, send.node) = (None, None);
    send.choice = Choice::Env(Env::Send {
        actor: id("t/actor:client"),
        port: id(WORK),
    });
    let mut no_moves = levelled();
    no_moves.ladder.kinds.remove(&LevelKind::Move);

    let outcome = id("t/level:outcome/class:status-done");
    let goal = id("t/level:goal/class:client-work");
    let move_a = id("t/worker/beh:work/move:a");
    let done = at_rest(change("running", "done"));
    assert_eq!(reached(&program, &done), [&outcome, &move_a]);
    assert_eq!(
        reached(&program, &at_rest(change("pending", "running"))),
        [&move_a]
    );
    assert_eq!(reached(&program, &at_rest(other)), [&move_a]);
    assert_eq!(
        reached(&program, &doing("b", Vec::new())),
        Vec::<&Id>::new()
    );
    assert_eq!(reached(&program, &send), [&goal]);
    for (actor, port) in [
        ("t/actor:other", WORK),
        ("t/actor:client", "t/worker/port:other"),
    ] {
        send.choice = Choice::Env(Env::Send {
            actor: id(actor),
            port: id(port),
        });
        assert_eq!(
            reached(&program, &send),
            Vec::<&Id>::new(),
            "{actor} to {port}"
        );
    }
    assert_eq!(reached(&no_moves, &done), [&outcome]);
}

/// F17: with nothing to run, the map check lists every outcome class, goal
/// class and move, but no move of a model without a move level.
#[test]
fn check_lists_moves_only_on_a_move_level() {
    let mut program = levelled([(); 4].map(|()| Vec::new()));
    let unreached = check(&program, 10, 10).unreached;
    program.ladder.kinds.remove(&LevelKind::Move);
    let without_moves = check(&program, 10, 10).unreached;

    let outcome = id("t/level:outcome/class:status-done");
    let goal = id("t/level:goal/class:client-work");
    let move_a = id("t/worker/beh:work/move:a");
    assert_eq!(unreached, [outcome.clone(), goal.clone(), move_a]);
    assert_eq!(without_moves, [outcome, goal]);
}

/// F15: report-jobs' task, delivered, redelivered and delivered again: two
/// activations of one message in the client's goal, one in each
/// activation.
#[test]
fn fold_counts_a_redelivered_message_twice() {
    let program = load(&report_jobs()).unwrap();
    let mut run = Run::new(&program);
    run.choose_all(CREATE_THEN_CLAIM).choose_all(&[
        "redeliver n:callee-generate-report-delay",
        "deliver n:callee-generate-report-delay",
    ]);

    let fold = |level| fold(&program, &run.steps, level).unwrap().0;

    insta::assert_snapshot!(fold(LevelKind::Outcome), @"outcome g1 report-status-done|report-status-failed: deliveries: 2; status none->PENDING, status PENDING->RUNNING");
    insta::assert_snapshot!(fold(LevelKind::Goal), @r#"goal g1 client-api-create-report "Request a report": deliveries: 2; status none->PENDING, status PENDING->RUNNING"#);
    insta::assert_snapshot!(fold(LevelKind::Activation), @r#"
    activation a1 api-create-report-callee-s-commit "Create a pending report": deliveries: 1; status none->PENDING
    activation a2 worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2: deliveries: 1; status PENDING->RUNNING <- send->receive 9, write->read 7, write->write 7
    activation a3 worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2|worker-generate-report-none: deliveries: 1 <- send->receive 15
    "#);
}

#[test]
fn fold_to_a_level_the_model_lacks_names_the_levels_it_has() {
    let nodes = ["a"];
    let program = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[&["a"]]);

    let mut bare = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[&["a"]]);
    bare.ladder.kinds.clear();

    let error = fold(&program, &through(&nodes, None), LevelKind::Goal).unwrap_err();
    let none = fold(&bare, &through(&nodes, None), LevelKind::Move).unwrap_err();

    insta::assert_snapshot!(error.to_string(), @"model/level.jsonl: the model has no goal level to fold to, only activation, move; fold to one of those: goals and outcomes need a status field with an enum, such as `status = Column(Enum(JobStatus))`, that the code tests and writes, as the warning `levels-no-subject` of `mentalc build` says");
    insta::assert_snapshot!(none.to_string(), @"model/level.jsonl: the model has no move level to fold to, nor any other; run `mentalc build` to write the model again");
}

/// F2: `instances` and `instance_line` refuse a level the model lacks with
/// `fold`'s error.
#[test]
fn instances_of_a_level_the_model_lacks_are_refused_as_fold_refuses_it() {
    let nodes = ["a"];
    let program = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[&["a"]]);
    let steps = through(&nodes, None);

    let folded = fold(&program, &steps, LevelKind::Goal)
        .unwrap_err()
        .to_string();
    let held = instances(&program, &steps, LevelKind::Goal).unwrap_err();
    let line = instance_line(&program, &steps, LevelKind::Goal, 0).unwrap_err();

    assert_eq!(held.to_string(), folded);
    assert_eq!(line.to_string(), folded);
}

#[test]
fn fold_shows_an_instance_no_class_fits_as_not_shown() {
    let nodes = ["a", "b"];
    let edges = [("", "a"), ("a", "b"), ("a", ""), ("b", "")];
    let only_both = work(&nodes, &edges, &nodes, &[&["a", "b"]]);

    let (folded, _) = fold(&only_both, &through(&["a"], None), LevelKind::Activation).unwrap();

    assert_eq!(folded, "activation a1 not shown: deliveries: 1\n");
    let held = instances(&only_both, &through(&["a"], None), LevelKind::Activation).unwrap();
    assert_eq!(
        held,
        [Some(Instance {
            name: "a1".to_owned(),
            classes: BTreeSet::new(),
        })]
    );
}

/// Each turn of a loop through the move's closing node is a move instance
/// of its own, named by the activation and the turn.
#[test]
fn fold_to_the_move_level_splits_a_loop_at_each_close() {
    let nodes = ["a"];
    let edges = [("", "a"), ("a", "a"), ("a", "")];
    let program = work(&nodes, &edges, &nodes, &[&["a"]]);

    let (folded, _) = fold(&program, &through(&["a", "a"], None), LevelKind::Move).unwrap();

    insta::assert_snapshot!(folded, @"
    move a1.1 a: deliveries: 1
    move a1.2 a: deliveries: 1 <- order 1
    ");
}

/// A move instance ends at the step that runs its closing node, not at a
/// step that leaves the activation standing there: report-jobs' commit is
/// answered first, as it can raise, and a flush can wait for a row's lock.
#[test]
fn fold_to_the_move_level_ends_a_run_only_where_its_closing_node_runs() {
    let nodes = ["a"];
    let program = work(&nodes, &[("", "a"), ("a", "")], &nodes, &[&["a"]]);
    let activation = work_activation();
    let a = id(&work_node("a"));
    let standing = |choice: Choice, events: Vec<Event>| Step {
        choice,
        activation: Some(activation.clone()),
        node: Some(a.clone()),
        events,
        stands_at: Some(a.clone()),
    };
    let answered = Choice::Env(Env::Answer {
        activation: activation.clone(),
        node: a.clone(),
        answer: Answer::Return,
    });
    let row = RowId(StepId {
        activation: activation.clone(),
        index: 0,
    });
    let waits = Event::Wait {
        row: row.clone(),
        holder: activation.clone(),
    };
    let mut steps = vec![
        standing(answered, Vec::new()),
        standing(Choice::Sched(Sched::Move(activation.clone())), vec![waits]),
    ];
    let mut picked = through(&nodes, None);
    picked[0].choice = Choice::Pick {
        row,
        activation: activation.clone(),
    };
    steps.append(&mut picked);

    let (folded, _) = fold(&program, &steps, LevelKind::Move).unwrap();

    assert_eq!(folded, "move a1.1 a: deliveries: 1\n");
}

/// A lock's pick runs the node it was waiting at, so a pick at the closing
/// node of a self-loop ends a turn's move instance as a move does.
#[test]
fn fold_to_the_move_level_ends_a_run_at_a_pick_of_its_closing_node() {
    let nodes = ["a"];
    let edges = [("", "a"), ("a", "a"), ("a", "")];
    let program = work(&nodes, &edges, &nodes, &[&["a"]]);
    let mut steps = through(&["a", "a"], None);
    steps[0].choice = Choice::Pick {
        row: RowId(StepId {
            activation: work_activation(),
            index: 0,
        }),
        activation: work_activation(),
    };

    let (folded, _) = fold(&program, &steps, LevelKind::Move).unwrap();

    assert_eq!(
        folded,
        "move a1.1 a: deliveries: 1\nmove a1.2 a: deliveries: 1 <- order 1\n"
    );
}

/// What L7 cut from the paths it walked: the paths; the activations that
/// ended, each cut by the moves it closed; the activations still open at
/// their path's end, which are not cut but must still be able to become a
/// static class; the goal instances, each cut by its actor and port; each
/// instance that fell in no static class, with its path; and the static
/// activation and goal classes no instance fell in.
#[derive(Default)]
struct Cut {
    paths: u64,
    activations: u64,
    open: u64,
    goals: u64,
    misfits: Vec<String>,
    unreached: Vec<Id>,
}

/// L7 on `program`: walks every path `bounds` allow, where an actor sends
/// only when every goal is at rest, and cuts each into the activation and
/// goal instances [`Folding`] names, each falling in the static class
/// [`project`] tags it with, spending at most `fuel` fires.
fn cut_runs(program: &Program, bounds: &Bounds, fuel: u32) -> Cut {
    let mut cut = Cut::default();
    let mut reached = BTreeSet::new();
    let walked = enumerate(program, bounds, Mode::Check, fuel, &mut |steps| {
        cut.paths += 1;
        let folding = Folding::new(program, steps);
        let mut instances: BTreeMap<(LevelKind, &str), (&Tag, String)> = BTreeMap::new();
        for ((step, goal), tags) in steps.iter().zip(&folding.goals).zip(&folding.tags) {
            let tag = (tags.goal.as_ref()).expect("report-jobs has a goal level");
            (instances.entry((LevelKind::Goal, goal))).or_insert_with(|| {
                let (actor, port, _) = root(message_of(step));
                (tag, format!("of {} at {}", slug(actor), slug(port)))
            });
        }
        let activations = (steps.iter().zip(&folding.activations).zip(&folding.tags)).filter_map(
            |((step, named), tags)| Some((step.activation.as_ref()?, &named.as_ref()?.0, tags)),
        );
        for (activation, name, tags) in activations {
            let tag = (tags.activation.as_ref()).expect("report-jobs has an activation level");
            (instances.entry((LevelKind::Activation, name)))
                .or_insert_with(|| (tag, format!("at {}", slug(&activation.port))));
        }
        for ((level, name), (tag, of)) in instances {
            match tag {
                Tag::Class(class) => {
                    let count = match level {
                        LevelKind::Goal => &mut cut.goals,
                        _ => &mut cut.activations,
                    };
                    *count += 1;
                    reached.insert(class.clone());
                }
                Tag::Open(_) => cut.open += 1,
                Tag::NotShown => {
                    let path: Vec<String> = steps.iter().map(|step| label(&step.choice)).collect();
                    cut.misfits.push(format!(
                        "{} {name} {of} on path {}: {}",
                        word(level),
                        cut.paths,
                        path.join(", ")
                    ));
                }
            }
        }
    });
    assert_eq!(
        walked,
        Some(()),
        "the walk spends no more fires than its form allows"
    );
    cut.unreached = (program.ladder.classes.iter())
        .filter(|class| matches!(class.on, ClassOn::Activation { .. } | ClassOn::Goal { .. }))
        .map(|class| class.id.clone())
        .filter(|id| !reached.contains(id))
        .collect();
    cut
}

/// The sequential bounds of the map check, with `duplicates`.
fn sequential(duplicates: u32) -> Bounds {
    Bounds {
        duplicates,
        ..Bounds::sequential(10_000, 1_000_000)
    }
}

/// F18, experiment L7: on report-jobs, every path's activation and goal
/// instances fall in a static class, and only the operator's retry commit
/// (see [`check_lists_the_classes_no_run_reached`]) is in a class no path
/// reaches. With `RUN_SLOW_TESTS`, the walk adds one duplicated delivery,
/// as D23 says; without it, it stays within T19's budget.
#[test]
fn l7_static_classes_match_cut_runs() {
    let program = load(&report_jobs()).unwrap();
    let bounds = sequential(u32::from(std::env::var_os("RUN_SLOW_TESTS").is_some()));
    let (fuel, counts) = match bounds.duplicates {
        0 => (3_000, (380, 1_964, 24, 1_105)),
        _ => (1_000_000, (144_234, 1_029_832, 11_726, 398_678)),
    };

    let cut = cut_runs(&program, &bounds, fuel);

    println!(
        "duplicates {}: paths {}, activations cut {}, open {}, goal instances {}; unreached {:?}",
        bounds.duplicates, cut.paths, cut.activations, cut.open, cut.goals, cut.unreached
    );
    assert_eq!(cut.misfits, Vec::<String>::new());
    assert_eq!((cut.paths, cut.activations, cut.open, cut.goals), counts);
    assert_eq!(
        cut.unreached,
        [id(
            "reports/level:activation/class:command-retry-callee-s-commit"
        )]
    );
}

/// L7 names each instance that falls in no static class, with its path:
/// without the client's goal class and the create's activation class, the
/// client's request and its first activation fit none.
#[test]
fn cut_runs_name_each_instance_no_static_class_holds() {
    let mut program = load(&report_jobs()).unwrap();
    let gone = [
        id("reports/level:goal/class:client-api-create-report"),
        id("reports/level:activation/class:api-create-report-callee-s-commit"),
    ];
    program
        .ladder
        .classes
        .retain(|class| !gone.contains(&class.id));
    let client_only = Bounds {
        schedule_firings: 0,
        commands: 0,
        ..sequential(0)
    };

    let cut = cut_runs(&program, &client_only, 3_000);

    let instances: BTreeSet<&str> = (cut.misfits.iter())
        .map(|misfit| misfit.split_once(" on path").unwrap().0)
        .collect();
    assert_eq!(
        instances,
        BTreeSet::from([
            "activation a1 at create-report",
            "goal g1 of client at create-report"
        ])
    );
    insta::assert_debug_snapshot!(&cut.misfits[..2], @r#"
    [
        "goal g1 of client at create-report on path 1: send port:create-report, data false, move port:create-report, data false, move port:create-report, return, move port:create-report, return, move port:create-report, deliver n:callee-generate-report-delay, move port:generate-report, data false, move port:generate-report, move port:generate-report, move port:generate-report, data false, data true",
        "activation a1 at create-report on path 1: send port:create-report, data false, move port:create-report, data false, move port:create-report, return, move port:create-report, return, move port:create-report, deliver n:callee-generate-report-delay, move port:generate-report, data false, move port:generate-report, move port:generate-report, move port:generate-report, data false, data true",
    ]
    "#);
}

/// Each model of the corpus, as `tests/models/mod.rs` lists them,
/// with its files and the bounds it is searched within.
pub(crate) fn corpus() -> Vec<(String, Program, Bounds)> {
    let corpus = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus");
    let mut models = Vec::new();
    for group in ["bug", "correct"] {
        for entry in std::fs::read_dir(corpus.join(group)).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let folder = corpus.join(group).join(&name);
            let read = |file: &str| std::fs::read_to_string(folder.join(file)).unwrap();
            let files = ModelFiles(
                FILES
                    .iter()
                    .map(|&file| (file.to_owned(), read(file)))
                    .collect(),
            );
            let bounds = serde_json::from_str(&read("bounds.json")).unwrap();
            models.push((format!("{group}/{name}"), load(&files).unwrap(), bounds));
        }
    }
    models
}

/// The top-level lines of `folded`, each with the lines under it that say
/// where one of its steps fails the run check.
fn top_lines(folded: &str) -> Vec<String> {
    let mut tops: Vec<String> = Vec::new();
    for line in folded.lines() {
        if !line.starts_with(' ') {
            tops.push(String::new());
        } else if !line.starts_with("  step ") {
            continue;
        }
        let top = (tops.last_mut()).expect("a fold starts with a top-level line");
        top.push_str(line);
        top.push('\n');
    }
    tops
}

/// F2: over each corpus witness and each model's run from nothing, at
/// each level the model has, the line of every instance [`instances`]
/// names is the top-level line [`fold`] prints for it, with where its
/// steps fail the run check.
#[test]
fn one_instance_s_line_matches_its_fold() {
    for (model, program, bounds) in corpus() {
        let mut schedules: Vec<Vec<Choice>> = vec![Vec::new()];
        schedules.extend(
            explore(&program, &bounds)
                .violations
                .into_iter()
                .map(|(_, witness)| witness),
        );
        for schedule in schedules {
            let steps = run(&program, &schedule, &bounds).steps;
            for level in levels(&program) {
                let (folded, _) = fold(&program, &steps, level).unwrap();
                let held = instances(&program, &steps, level).unwrap();

                let mut lines: Vec<String> = Vec::new();
                for (index, instance) in held.iter().enumerate() {
                    let line = instance_line(&program, &steps, level, index).unwrap();
                    assert_eq!(
                        line.is_some(),
                        instance.is_some(),
                        "{model}, step {}",
                        index + 1
                    );
                    if let Some(line) = line.filter(|line| !lines.contains(line)) {
                        lines.push(line);
                    }
                }

                assert_eq!(lines, top_lines(&folded), "{model}, {}", word(level));
            }
        }
    }
}
