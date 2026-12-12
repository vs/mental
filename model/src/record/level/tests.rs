use std::fmt::Debug;

use serde::de::DeserializeOwned;

use super::*;
use crate::{Definition, Transition, jsonl};

const CALL: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test writes valid IDs")
}

fn status(name: &str) -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: format!("ReportStatus.{name}"),
    })
}

/// Writes `records`, checks that the file is `expected`, and reads it back
/// to the same records, sorted.
#[track_caller]
fn round_trip<T>(records: &[T], expected: &str)
where
    T: Serialize + DeserializeOwned + Ord + Clone + Debug,
{
    let text = jsonl::write(records);
    assert_eq!(text, expected);
    let mut sorted = records.to_vec();
    sorted.sort();
    assert_eq!(jsonl::read::<T>(&text), Ok(sorted));
}

/// A level with and without a charter, and the move level with its support.
#[test]
fn level_round_trips() {
    let level = |kind_slug: &str, kind| Level {
        id: id(&format!("reports/level:{kind_slug}")),
        kind,
        charter: None,
        support: BTreeSet::new(),
    };
    let records = [
        Level {
            charter: Some(Charter {
                readers: "the people who asked for a report".to_owned(),
                question: "did each report end done or failed?".to_owned(),
                call: CALL.to_owned(),
            }),
            ..level("outcome", LevelKind::Outcome)
        },
        level("goal", LevelKind::Goal),
        level("activation", LevelKind::Activation),
        Level {
            support: BTreeSet::from([id("reports/worker/beh:heartbeat/move:callee-s-commit-0")]),
            ..level("move", LevelKind::Move)
        },
    ];
    round_trip(
        &records,
        concat!(
            r#"{"id":"reports/level:activation","kind":"activation"}"#,
            "\n",
            r#"{"id":"reports/level:goal","kind":"goal"}"#,
            "\n",
            r#"{"id":"reports/level:move","kind":"move","support":["reports/worker/beh:heartbeat/move:callee-s-commit-0"]}"#,
            "\n",
            r#"{"id":"reports/level:outcome","kind":"outcome","charter":{"readers":"the people who asked for a report","question":"did each report end done or failed?","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}}"#,
            "\n",
        ),
    );
}

/// A class of each level, with and without a name and changes, and an
/// activation that closes no move.
#[test]
fn step_class_round_trips() {
    let var = id("reports/db/store:report/var:status");
    let generate =
        "reports/level:activation/class:worker-generate-report-callee-s-commit-0-callee-s-commit-2";
    let records = [
        StepClass {
            id: id("reports/level:outcome/class:report-status-done"),
            on: ClassOn::Outcome {
                var: var.clone(),
                state: status("DONE"),
            },
            children: vec![id("reports/level:goal/class:client-api-create-report")],
            changes: BTreeSet::from([Change {
                var: var.clone(),
                from: TransitionFrom::Value(status("RUNNING")),
                to: Some(status("DONE")),
            }]),
            name: Some(StepName {
                text: "Deliver a report".to_owned(),
                so_that: "the client gets the report it asked for".to_owned(),
                call: CALL.to_owned(),
            }),
        },
        StepClass {
            id: id("reports/level:goal/class:client-api-create-report"),
            on: ClassOn::Goal {
                actor: id("reports/actor:client"),
                port: id("reports/api/port:create-report"),
            },
            children: vec![
                id("reports/level:activation/class:api-create-report-session-commit-0"),
                id(generate),
            ],
            changes: BTreeSet::from([
                Change {
                    var: var.clone(),
                    from: TransitionFrom::None,
                    to: Some(status("PENDING")),
                },
                Change {
                    var: var.clone(),
                    from: TransitionFrom::Any,
                    to: None,
                },
            ]),
            name: None,
        },
        StepClass {
            id: id(generate),
            on: ClassOn::Activation {
                port: id("reports/worker/port:generate-report"),
            },
            children: vec![
                id("reports/worker/beh:generate-report/move:callee-s-commit-0"),
                id("reports/worker/beh:generate-report/move:callee-s-commit-2"),
            ],
            changes: BTreeSet::new(),
            name: None,
        },
        StepClass {
            id: id("reports/level:activation/class:api-get-report-none"),
            on: ClassOn::Activation {
                port: id("reports/api/port:get-report"),
            },
            children: Vec::new(),
            changes: BTreeSet::new(),
            name: None,
        },
    ];
    round_trip(
        &records,
        concat!(
            r#"{"id":"reports/level:activation/class:api-get-report-none","on":{"activation":{"port":"reports/api/port:get-report"}}}"#,
            "\n",
            r#"{"id":"reports/level:activation/class:worker-generate-report-callee-s-commit-0-callee-s-commit-2","on":{"activation":{"port":"reports/worker/port:generate-report"}},"children":["reports/worker/beh:generate-report/move:callee-s-commit-0","reports/worker/beh:generate-report/move:callee-s-commit-2"]}"#,
            "\n",
            r#"{"id":"reports/level:goal/class:client-api-create-report","on":{"goal":{"actor":"reports/actor:client","port":"reports/api/port:create-report"}},"children":["reports/level:activation/class:api-create-report-session-commit-0","reports/level:activation/class:worker-generate-report-callee-s-commit-0-callee-s-commit-2"],"changes":[{"var":"reports/db/store:report/var:status","from":"none","to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}}},{"var":"reports/db/store:report/var:status","from":"any"}]}"#,
            "\n",
            r#"{"id":"reports/level:outcome/class:report-status-done","on":{"outcome":{"var":"reports/db/store:report/var:status","state":{"member":{"module":"app.models","name":"ReportStatus.DONE"}}}},"children":["reports/level:goal/class:client-api-create-report"],"changes":[{"var":"reports/db/store:report/var:status","from":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.DONE"}}}],"name":{"text":"Deliver a report","so_that":"the client gets the report it asked for","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}}"#,
            "\n",
        ),
    );
}

/// A move's changes are the transitions, of every machine, that the write
/// or insert of one of its nodes makes; a node that stands for no effect,
/// or a node outside the move, adds none.
#[test]
fn move_changes_takes_the_transitions_its_effects_make() {
    let behavior: Behavior = serde_json::from_value(serde_json::json!({
        "id": "app/worker/beh:work",
        "port": "app/worker/port:work",
        "nodes": [
            {"id": "app/worker/beh:work/n:condition-a", "kind": "condition", "obligation": "app/unit:app/ob:condition-a"},
            {"id": "app/worker/beh:work/n:write-a", "kind": "write", "effect": "app/unit:app/effect:write-a"},
            {"id": "app/worker/beh:work/n:write-b", "kind": "write", "effect": "app/unit:app/effect:write-b"},
            {"id": "app/worker/beh:work/n:callee-commit", "kind": "flush", "effect": "app/unit:app/effect:callee-commit"},
        ],
        "edges": [{"to": "app/worker/beh:work/n:condition-a"}],
    }))
    .expect("the test's behavior reads");
    let status = id("app/db/store:job/var:status");
    let owner = id("app/db/store:job/var:owner");
    let transition = |from, to, by: &str| Transition {
        from,
        to,
        by: id(by),
    };
    let machines = [
        Machine {
            id: id("app/db/store:job/var:status/machine:status"),
            transitions: BTreeSet::from([
                transition(
                    TransitionFrom::None,
                    Some(status_of("PENDING")),
                    "app/unit:app/effect:write-a",
                ),
                transition(
                    TransitionFrom::Value(status_of("PENDING")),
                    Some(status_of("DONE")),
                    "app/unit:app/effect:write-b",
                ),
            ]),
        },
        Machine {
            id: id("app/db/store:job/var:owner/machine:owner"),
            transitions: BTreeSet::from([transition(
                TransitionFrom::Any,
                None,
                "app/unit:app/effect:write-a",
            )]),
        },
    ];
    let nodes = BTreeSet::from([
        id("app/worker/beh:work/n:condition-a"),
        id("app/worker/beh:work/n:write-a"),
        id("app/worker/beh:work/n:callee-commit"),
    ]);
    assert_eq!(
        move_changes(&nodes, &behavior, &machines),
        BTreeSet::from([
            Change {
                var: status,
                from: TransitionFrom::None,
                to: Some(status_of("PENDING")),
            },
            Change {
                var: owner,
                from: TransitionFrom::Any,
                to: None,
            },
        ])
    );
}

fn status_of(name: &str) -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: format!("JobStatus.{name}"),
    })
}

/// The behavior whose nodes are `nodes`, each the flush of its own effect,
/// joined by `edges`, where `""` stands for the way in or out.
fn work(nodes: &[&str], edges: &[(&str, &str)]) -> Behavior {
    let end = |slug: &str| (!slug.is_empty()).then(|| work_node(slug));
    serde_json::from_value(serde_json::json!({
        "id": "app/worker/beh:work",
        "port": "app/worker/port:work",
        "nodes": (nodes.iter()).map(|slug| serde_json::json!({
            "id": work_node(slug), "kind": "flush", "effect": format!("app/unit:app/effect:{slug}"),
        })).collect::<Vec<_>>(),
        "edges": (edges.iter())
            .map(|(from, to)| serde_json::json!({"from": end(from), "to": end(to)}))
            .collect::<Vec<_>>(),
    }))
    .expect("the test's behavior reads")
}

fn work_node(slug: &str) -> String {
    format!("app/worker/beh:work/n:{slug}")
}

/// The moves of [`work`] closing at `closes`, in that order, each named
/// after its node.
fn moves(closes: &[&str]) -> Vec<Move> {
    (closes.iter())
        .map(|slug| {
            serde_json::from_value(serde_json::json!({
                "id": format!("app/worker/beh:work/move:{slug}"),
                "closes": work_node(slug),
                "nodes": [work_node(slug)],
                "verdict": "atomic",
                "evidence": [{"isolation": {
                    "level": "read-committed",
                    "from": {"default": "app/unit:app/rule:read-committed"},
                }}],
            }))
            .expect("the test's move reads")
        })
        .collect()
}

/// The [`activation_order`] of the moves closing at `closed`, in that
/// order, on the [`work`] behavior of `nodes` and `edges`.
fn order(nodes: &[&str], edges: &[(&str, &str)], closed: &[&str]) -> Vec<String> {
    let moves = moves(closed);
    activation_order(&work(nodes, edges), moves.iter().collect())
        .iter()
        .map(|step| {
            step.id
                .as_str()
                .rsplit(':')
                .next()
                .unwrap_or_default()
                .to_owned()
        })
        .collect()
}

/// The moves a path first closes inside one loop take the order of their
/// closing nodes in the behavior, whichever turn of the loop closed them
/// first; the moves outside it keep their closing order.
#[test]
fn activation_order_sorts_the_moves_of_one_loop_by_their_nodes() {
    let order = order(
        &["after", "loop", "a", "b", "before"],
        &[
            ("", "before"),
            ("before", "loop"),
            ("loop", "b"),
            ("b", "loop"),
            ("loop", "a"),
            ("a", "loop"),
            ("loop", "after"),
            ("after", ""),
        ],
        &["before", "b", "a", "after"],
    );
    assert_eq!(order, ["before", "a", "b", "after"]);
}

/// The moves of two loops one after the other are sorted each within its
/// own loop, and the first loop's stay before the second's, though the
/// behavior lists the second loop's nodes first.
#[test]
fn activation_order_keeps_two_loops_apart_in_closing_order() {
    let order = order(
        &["a2", "b2", "loop2", "a1", "b1", "loop1"],
        &[
            ("", "loop1"),
            ("loop1", "a1"),
            ("a1", "loop1"),
            ("loop1", "b1"),
            ("b1", "loop1"),
            ("loop1", "loop2"),
            ("loop2", "a2"),
            ("a2", "loop2"),
            ("loop2", "b2"),
            ("b2", "loop2"),
            ("loop2", ""),
        ],
        &["b1", "a1", "b2", "a2"],
    );
    assert_eq!(order, ["a1", "b1", "a2", "b2"]);
}

/// A loop inside a loop is one loop to the order: the moves of the inner
/// and the outer loop are sorted together by their closing nodes.
#[test]
fn activation_order_sorts_nested_loops_together() {
    let order = order(
        &["after", "inner", "i", "o", "outer", "before"],
        &[
            ("", "before"),
            ("before", "outer"),
            ("outer", "inner"),
            ("inner", "i"),
            ("i", "inner"),
            ("inner", "o"),
            ("o", "outer"),
            ("outer", "after"),
            ("after", ""),
        ],
        &["before", "o", "i", "after"],
    );
    assert_eq!(order, ["before", "i", "o", "after"]);
}

/// From the start, a path reaches what the entering edge leads to; from a
/// node, the node itself and what its edges lead to, and nothing behind it.
#[test]
fn reachable_takes_the_node_and_what_its_edges_lead_to() {
    let behavior = work(
        &["a", "b", "side"],
        &[("", "a"), ("a", "b"), ("b", ""), ("side", "b")],
    );
    let reached = |from: Option<&str>| {
        let from = from.map(|slug| id(&work_node(slug)));
        let reached = reachable(&behavior, from.as_ref());
        let mut slugs: Vec<String> = (reached.iter())
            .map(|node| {
                node.as_str()
                    .rsplit(':')
                    .next()
                    .unwrap_or_default()
                    .to_owned()
            })
            .collect();
        slugs.sort();
        slugs
    };

    assert_eq!(reached(None), ["a", "b"]);
    assert_eq!(reached(Some("b")), ["b"]);
    assert_eq!(reached(Some("side")), ["b", "side"]);
}

/// An open activation can become a class that holds every move it closed
/// and whose other moves close ahead of it: in a loop, a move the class
/// lists first can still close on a later turn.
#[test]
fn can_become_holds_the_closed_moves_and_reaches_the_others() {
    let behavior = work(
        &["loop", "a", "b", "after"],
        &[
            ("", "loop"),
            ("loop", "a"),
            ("a", "loop"),
            ("loop", "b"),
            ("b", "loop"),
            ("loop", "after"),
            ("after", ""),
        ],
    );
    let all = moves(&["a", "b", "after"]);
    let [a, b, after] = [&all[0], &all[1], &all[2]];
    let at = |slug: &str| id(&work_node(slug));
    let can = |at: Option<&Id>, closed: &[&Move], class: &[&Move]| {
        can_become(&behavior, at, closed, class)
    };

    assert!(can(None, &[], &[]));
    assert!(can(None, &[], &[a, b, after]));
    assert!(can(Some(&at("b")), &[b], &[a, b]));
    assert!(can(Some(&at("b")), &[b], &[a, b, after]));
    assert!(!can(Some(&at("b")), &[b], &[a]));
    assert!(!can(Some(&at("after")), &[after], &[a, after]));
    assert!(can(Some(&at("after")), &[a, after], &[a, after]));
}
