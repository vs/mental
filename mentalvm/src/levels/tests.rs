use mental_model::{EdgeWhen, TransitionFrom, Written};

use crate::load::tests::report_jobs;
use crate::load::{Decision, Does};
use crate::load::{ModelFiles, load};
use crate::step::tests::{JOBS, Model, Run, at, condition, id, node, send};
use crate::step::{ActivationId, RowId, Sched, StepId};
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
            "id": work_node(slug), "kind": "flush", "effect": format!("t/unit:t/effect:{slug}"),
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
