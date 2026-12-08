use std::collections::BTreeSet;

use mental_model::{Evidence, IsolationFrom, IsolationLevel, Verdict};

use crate::checks::tests::{Fixture, id, store_error};

fn unique() -> Evidence {
    Evidence::Unique {
        fields: BTreeSet::from(["key".to_owned()]),
        raises: store_error(),
    }
}

/// The route `create`, which inserts a job: with `edges` after its flush.
fn create(edges: &[&str], nodes: &[&str]) -> Fixture {
    let mut all = vec!["read find", "write add", "flush commit"];
    all.extend(nodes);
    let mut flow = vec!["->find", "find>add", "add>commit", "commit>-"];
    flow.extend(edges);
    let mut fixture = Fixture::new();
    fixture
        .behavior("route", "create", &all, &flow)
        .transition("none", "PENDING", "add");
    fixture
}

#[test]
fn an_outcome_the_caller_does_not_handle_is_outcome_unhandled() {
    let mut fixture = create(&["commit>-:raises"], &[]);
    fixture.r#move(
        "create",
        "commit",
        &["find", "add"],
        Verdict::Guarded,
        &[unique()],
    );
    assert_eq!(
        fixture.checked(),
        [
            "outcome-unhandled s/api/beh:create/move:commit: prediction: the move closing at \
             src/commit.py:1 in create raises frame.Error when another activation has \
             inserted a row with the same key first, and create does not catch it, so it ends \
             with the error; catch frame.Error and use the row the other activation inserted"
        ]
    );
}

#[test]
fn a_handled_outcome_is_none() {
    let mut fixture = create(
        &["commit>caught:raises", "caught>answer", "answer>-"],
        &["handler caught", "exit answer"],
    );
    fixture.r#move(
        "create",
        "commit",
        &["find", "add"],
        Verdict::Guarded,
        &[unique()],
    );
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_serialization_error_under_serializable_must_be_handled() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "command",
            "fix",
            &["read look", "write fix", "flush save"],
            &["->look", "look>fix", "fix>save", "save>-", "save>-:raises"],
        )
        .transition("PENDING", "RUNNING", "fix")
        .r#move(
            "fix",
            "save",
            &["look", "fix"],
            Verdict::Guarded,
            &[Evidence::Isolation {
                level: IsolationLevel::Serializable,
                from: IsolationFrom::Default(id("frame/rule:level")),
                raises: Some(store_error()),
            }],
        );
    assert_eq!(
        fixture.checked(),
        [
            "outcome-unhandled s/command/beh:fix/move:save: prediction: the move closing at \
             src/save.py:1 in fix raises frame.Error when another activation's transaction \
             conflicts with its own at the serializable level, and fix does not catch it, so \
             it ends with the error; catch frame.Error and run the transaction again"
        ]
    );
}

#[test]
fn each_unhandled_outcome_of_a_move_is_named_in_its_one_finding() {
    let mut fixture = create(&["commit>-:raises"], &[]);
    fixture.r#move(
        "create",
        "commit",
        &["find", "add"],
        Verdict::Guarded,
        &[
            unique(),
            Evidence::Version {
                field: "version".to_owned(),
                raises: store_error(),
            },
        ],
    );
    assert_eq!(
        fixture.checked(),
        [
            "outcome-unhandled s/api/beh:create/move:commit: prediction: the move closing at \
             src/commit.py:1 in create raises frame.Error when another activation has changed \
             the row since it read it, and frame.Error when another activation has inserted a \
             row with the same key first, and create does not catch them, so it ends with the \
             error; catch frame.Error, read the row again and redo the change, and catch \
             frame.Error and use the row the other activation inserted"
        ]
    );
}
