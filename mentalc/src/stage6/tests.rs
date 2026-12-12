use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use mental_extract::{Facts, Mechanical};
use mental_model::{
    Behavior, Change, ClassOn, Code, Definition, Diagnostic, Id, Lines, Location, Machine, Move,
    StepClass, Transition, TransitionFrom, Written, activation_order, jsonl,
};
use proptest::collection::{btree_set, vec};
use proptest::prelude::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::json;

use super::{CAP, Ladder, derive, sequences};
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

/// One path closes `a`, one `a` then `b`, and one nothing: three classes,
/// each with its moves in closing order and the changes they make, under
/// the activation level, beside the move level.
#[test]
fn paths_closing_a_then_a_b_then_none_make_three_classes() {
    let derived = mechanical(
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
        vec![closing("a"), closing("b")],
        vec![Machine {
            id: id("app/db/store:job/var:status/machine:status"),
            transitions: BTreeSet::from([Transition {
                from: TransitionFrom::None,
                to: Some(pending()),
                by: id(&effect("a")),
            }]),
        }],
    );
    let ladder = ladder(&derived);
    let levels: Vec<&str> = ladder
        .levels
        .iter()
        .map(|level| level.id.as_str())
        .collect();
    assert_eq!(levels, ["app/level:activation", "app/level:move"]);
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
    assert_eq!(
        jsonl::write(&ladder.classes),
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

fn reference<T: DeserializeOwned + Serialize + Ord>(name: &str) -> Vec<T> {
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    let text = fs::read_to_string(model.join(name)).expect("the reference has the file");
    jsonl::read(&text).expect("the reference's files are canonical")
}

/// report-jobs' stage 3 records, as its reference holds them.
fn report_jobs() -> Mechanical {
    Mechanical {
        ports: reference("port.jsonl"),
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
        ..Facts::default()
    };
    let linked = Linked {
        wires: reference("wire.jsonl"),
        actors: Vec::new(),
    };
    derive(&id("reports"), &report_jobs(), &facts, &linked).expect("report-jobs' ladder derives")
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
    let expected = on_port(reference("step_class.jsonl"));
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

/// Every level and class of report-jobs is the reference's.
#[test]
fn report_jobs_derives_its_reference_ladder() {
    let ladder = report_jobs_ladder();
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    let text = |name: &str| fs::read_to_string(model.join(name)).expect("the reference has it");
    assert_eq!(jsonl::write(&ladder.levels), text("level.jsonl"));
    assert_eq!(jsonl::write(&ladder.classes), text("step_class.jsonl"));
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
    /// the classes of a walk that merges nothing, or stops at the cap.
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
        let (found, reached) = sequences(&behavior, &closing);
        let (expected, expected_reached) = raw_sequences(&behavior, &closing);
        if expected.len() > CAP {
            prop_assert_eq!(found.len(), CAP + 1);
            prop_assert!(found.is_subset(&expected));
        } else {
            prop_assert_eq!(found, expected);
            prop_assert_eq!(reached, expected_reached);
        }
    }
}
