use mental_model::Verdict;

use crate::checks::tests::{Fixture, MACHINE};

/// The route `create`, which inserts a job and then sends `work` its
/// message with `queue`, by `edges` after its flush; and the task `work`,
/// which claims the job.
fn queued(nodes: &[&str], edges: &[&str]) -> Fixture {
    let mut all = vec!["write add", "flush commit"];
    all.extend(nodes);
    let mut flow = vec!["->add", "add>commit"];
    flow.extend(edges);
    let mut fixture = Fixture::new();
    fixture
        .behavior("route", "create", &all, &flow)
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush save"],
            &["->get", "get>claim", "claim>save", "save>-"],
        )
        .transition("none", "PENDING", "add")
        .transition("PENDING", "RUNNING", "claim")
        .r#move("create", "commit", &["add"], Verdict::Atomic, &[])
        .r#move("work", "save", &["get", "claim"], Verdict::Guarded, &[]);
    fixture
}

fn stranded(way_in: &str) -> String {
    format!(
        "state-stranded {MACHINE}: prediction: Job.status can stay PENDING for good: its exits \
         (to RUNNING by the write at src/claim.py:1 in work) are not sure to come after \
         {way_in}; send the message of each exit on every path after these writes, or let a \
         schedule move such rows on"
    )
}

#[test]
fn a_state_whose_only_exit_needs_a_message_is_stranded() {
    let fixture = queued(
        &["send queue>work"],
        &["commit>queue", "queue>-", "queue>-:raises"],
    );
    assert_eq!(
        fixture.checked(),
        [stranded("the insert at src/add.py:1 in create")]
    );
}

#[test]
fn a_send_on_every_path_makes_the_exit_sure() {
    let fixture = queued(&["send queue>work"], &["commit>queue", "queue>-"]);
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_state_a_command_leaves_is_not_stranded() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "route",
            "create",
            &["write add", "flush commit"],
            &["->add", "add>commit", "commit>-"],
        )
        .behavior(
            "command",
            "run",
            &["write claim", "flush save"],
            &["->claim", "claim>save", "save>-"],
        )
        .transition("none", "PENDING", "add")
        .transition("PENDING", "RUNNING", "claim");
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_transition_from_any_value_is_an_exit_of_every_state() {
    let mut fixture = queued(&[], &["commit>-"]);
    fixture
        .behavior(
            "command",
            "reset",
            &["write reset", "flush keep"],
            &["->reset", "reset>keep", "keep>-"],
        )
        .transition("any", "DONE", "reset");
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_state_a_schedule_starts_the_exit_of_is_not_stranded() {
    let mut fixture = queued(&[], &["commit>-"]);
    fixture.schedule("tick", "work");
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_later_write_of_the_exit_on_every_path_makes_it_sure() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["write add", "flush commit", "write claim", "flush save"],
            &[
                "->add",
                "add>commit",
                "commit>claim",
                "claim>save",
                "save>-",
            ],
        )
        .transition("none", "PENDING", "add")
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["add"], Verdict::Atomic, &[]);
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_path_that_skips_the_later_write_strands_the_state() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &[
                "write add",
                "flush commit",
                "condition fresh",
                "write claim",
                "flush save",
            ],
            &[
                "->add",
                "add>commit",
                "commit>fresh",
                "fresh>claim:true",
                "fresh>-:false",
                "claim>save",
                "save>-",
            ],
        )
        .transition("none", "PENDING", "add")
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["add"], Verdict::Atomic, &[]);
    assert_eq!(
        fixture.checked(),
        [stranded("the insert at src/add.py:1 in work")]
    );
}

#[test]
fn a_write_no_move_holds_starts_its_paths_at_its_own_node() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "route",
            "create",
            &["write add", "send queue>work"],
            &["->add", "add>queue", "queue>-", "queue>-:raises"],
        )
        .behavior(
            "task",
            "work",
            &["write claim", "flush save"],
            &["->claim", "claim>save", "save>-"],
        )
        .transition("none", "PENDING", "add")
        .transition("PENDING", "RUNNING", "claim");
    assert_eq!(
        fixture.checked(),
        [stranded("the insert at src/add.py:1 in create")]
    );
}

#[test]
fn a_way_in_no_behavior_makes_has_no_sure_exit() {
    let mut fixture = queued(&["send queue>work"], &["commit>queue", "queue>-"]);
    fixture.effect("load").transition("DONE", "PENDING", "load");
    assert_eq!(fixture.checked(), [stranded("the write at src/load.py:1")]);
}

#[test]
fn a_self_transition_is_no_exit() {
    let mut fixture = queued(
        &["send queue>work"],
        &["commit>queue", "queue>-", "queue>-:raises"],
    );
    fixture
        .behavior(
            "command",
            "touch",
            &["write keep", "flush save"],
            &["->keep", "keep>save", "save>-"],
        )
        .transition("PENDING", "PENDING", "keep");
    assert_eq!(
        fixture.checked(),
        [stranded("the insert at src/add.py:1 in create")]
    );
}

#[test]
fn a_self_transition_is_no_way_in() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "touch",
            &["write keep", "flush save"],
            &["->keep", "keep>save", "save>-"],
        )
        .behavior(
            "task",
            "work",
            &["write claim", "flush done"],
            &["->claim", "claim>done", "done>-"],
        )
        .transition("PENDING", "PENDING", "keep")
        .transition("PENDING", "RUNNING", "claim");
    assert_eq!(fixture.checked(), Vec::<String>::new());
}
