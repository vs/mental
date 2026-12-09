use std::collections::BTreeSet;

use mental_model::{Evidence, Machine, StateVar, Transition, TransitionFrom, Verdict, jsonl};

use crate::checks::tests::{Fixture, fact, id};

/// The task `work`, which claims a job it read, and a schedule that
/// starts it, so no state of the job is stranded.
fn claim() -> Fixture {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush commit"],
            &["->get", "get>claim", "claim>commit", "commit>-"],
        )
        .schedule("tick", "work");
    fixture
}

/// The command `fix`, which writes a job it read.
fn fix(fixture: &mut Fixture) -> &mut Fixture {
    fixture.behavior(
        "command",
        "fix",
        &["read look", "write fix", "flush save"],
        &["->look", "look>fix", "fix>save", "save>-"],
    )
}

#[test]
fn a_non_atomic_move_another_activation_can_change_is_a_move_race() {
    let mut fixture = claim();
    fixture
        .behavior(
            "command",
            "reset",
            &["write reset", "flush keep"],
            &["->reset", "reset>keep", "keep>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .transition("any", "PENDING", "reset")
        .r#move("work", "commit", &["get", "claim"], Verdict::NonAtomic, &[]);
    assert_eq!(
        fixture.checked(),
        [
            "move-race s/worker/beh:work/move:commit: prediction: the move closing at \
             src/commit.py:1 in work reads Job.status as PENDING and writes RUNNING with \
             nothing in the store to stop another activation, and in between a second \
             activation of work can write RUNNING, and reset can write PENDING; lock the rows \
             it reads, or make its write conditional on Job.status"
        ]
    );
}

/// A rival that can write more than one value names each, a literal as
/// written, and a variable the move does not write is no part of its race.
#[test]
fn a_race_names_each_rival_value_of_only_the_variables_the_move_writes() {
    let mut fixture = claim();
    fixture
        .behavior(
            "command",
            "reset",
            &["write reset", "flush keep"],
            &["->reset", "reset>keep", "keep>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .transition("any", "PENDING", "reset")
        .transition("any", "'done'", "reset")
        .r#move("work", "commit", &["get", "claim"], Verdict::NonAtomic, &[]);
    let mut built = fixture.build();
    let field = fact("field", "app-job-kind");
    built.facts.fields.extend(
        jsonl::read(&format!(
            r#"{{"id":"{field}","owner":{{"module":"app","name":"Job"}},"name":"kind","source":"extractor"}}
"#
        ))
        .expect("a field record"),
    );
    built.mechanical.state_vars.push(StateVar {
        id: id("s/db/store:job/var:kind"),
        field,
        domain: BTreeSet::new(),
        name: None,
    });
    built.mechanical.machines.push(Machine {
        id: id("s/db/store:job/var:kind/machine:kind"),
        transitions: BTreeSet::from([Transition {
            from: TransitionFrom::Any,
            to: None,
            by: fact("effect", "reset"),
        }]),
    });
    assert_eq!(
        built.checked(),
        [
            "move-race s/worker/beh:work/move:commit: prediction: the move closing at \
             src/commit.py:1 in work reads Job.status as PENDING and writes RUNNING with \
             nothing in the store to stop another activation, and in between a second \
             activation of work can write RUNNING, and reset can write 'done' or PENDING; \
             lock the rows it reads, or make its write conditional on Job.status"
        ]
    );
}

#[test]
fn a_guarded_move_is_none() {
    let mut fixture = claim();
    fixture.transition("PENDING", "RUNNING", "claim").r#move(
        "work",
        "commit",
        &["get", "claim"],
        Verdict::Guarded,
        &[Evidence::Lock {
            node: id("s/worker/beh:work/n:get"),
        }],
    );
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_command_racing_only_itself_is_none() {
    let mut fixture = Fixture::new();
    fix(&mut fixture)
        .transition("PENDING", "RUNNING", "fix")
        .r#move("fix", "save", &["look", "fix"], Verdict::NonAtomic, &[]);
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_change_from_a_value_the_move_did_not_read_is_no_rival() {
    let mut fixture = claim();
    fix(&mut fixture)
        .behavior(
            "route",
            "create",
            &["write add", "flush insert"],
            &["->add", "add>insert", "insert>-"],
        )
        .transition("PENDING", "RUNNING", "fix")
        .transition("RUNNING", "DONE", "claim")
        .transition("none", "PENDING", "add")
        .r#move("fix", "save", &["look", "fix"], Verdict::NonAtomic, &[]);
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn an_insert_another_insert_can_precede_is_a_move_race() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "route",
            "create",
            &["read find", "write add", "flush insert"],
            &["->find", "find>add", "add>insert", "insert>-"],
        )
        .transition("none", "PENDING", "add")
        .r#move(
            "create",
            "insert",
            &["find", "add"],
            Verdict::NonAtomic,
            &[],
        );
    assert_eq!(
        fixture.checked(),
        [
            "move-race s/api/beh:create/move:insert: prediction: the move closing at \
             src/insert.py:1 in create reads Job.status as no row and writes PENDING with \
             nothing in the store to stop another activation, and in between a second \
             activation of create can write PENDING; lock the rows it reads, or make its \
             write conditional on Job.status"
        ]
    );
}

#[test]
fn a_move_that_read_any_value_races_every_change_of_a_row() {
    let mut fixture = claim();
    fix(&mut fixture)
        .behavior(
            "route",
            "create",
            &["write add", "flush insert"],
            &["->add", "add>insert", "insert>-"],
        )
        .transition("any", "RUNNING", "fix")
        .transition("RUNNING", "?", "claim")
        .transition("none", "PENDING", "add")
        .r#move("fix", "save", &["look", "fix"], Verdict::NonAtomic, &[]);
    assert_eq!(
        fixture.checked(),
        [
            "move-race s/command/beh:fix/move:save: prediction: the move closing at \
             src/save.py:1 in fix reads Job.status as any value and writes RUNNING with \
             nothing in the store to stop another activation, and in between work can write \
             an unknown value; lock the rows it reads, or make its write conditional on \
             Job.status"
        ]
    );
}

#[test]
fn a_change_from_any_value_is_no_rival_of_an_insert() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "command",
            "create",
            &["read find", "write add", "flush insert"],
            &["->find", "find>add", "add>insert", "insert>-"],
        )
        .behavior(
            "command",
            "reset",
            &["write reset", "flush keep"],
            &["->reset", "reset>keep", "keep>-"],
        )
        .transition("none", "PENDING", "add")
        .transition("any", "DONE", "reset")
        .r#move(
            "create",
            "insert",
            &["find", "add"],
            Verdict::NonAtomic,
            &[],
        );
    assert_eq!(fixture.checked(), Vec::<String>::new());
}
