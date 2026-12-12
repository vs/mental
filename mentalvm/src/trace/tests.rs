use mental_model::Definition;

use super::*;
use crate::levels::{Tag, Tags};
use crate::step::tests::Model;

fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

#[test]
fn illegal_write_from_any_state_reads_as_any() {
    let step = Step {
        choice: Choice::Env(Env::Send {
            actor: id("t/actor:client"),
            port: id("t/api/port:create"),
        }),
        activation: None,
        node: None,
        stands_at: None,
        events: vec![Event::Outcome(Outcome::IllegalWrite {
            var: id("t/db/store:job/var:status"),
            from: TransitionFrom::Any,
            to: Some(Written::Member(Definition {
                module: "app".to_owned(),
                name: "Status.DONE".to_owned(),
            })),
            by: id("t/unit:t/effect:set-status"),
        })],
    };

    insta::assert_snapshot!(render(&Model::new().0, &[step]), @" 1 send: illegal write status any->DONE by set-status");
}

#[test]
fn each_outcome_reads_in_the_spec_s_words() {
    let activation = |occurrence| ActivationId {
        port: id("t/worker/port:run"),
        message: MessageId {
            from: crate::step::Sender::Actor(id("t/actor:client")),
            node: id("t/worker/port:run"),
            occurrence,
            copy: 0,
        },
    };
    let outcomes = [
        Outcome::Deadlock {
            waiting: [activation(1), activation(2)].into(),
        },
        Outcome::ZeroTimeCycle,
        Outcome::BoundExceeded { cap: Cap::Depth },
        Outcome::BoundExceeded {
            cap: Cap::Configurations,
        },
        Outcome::BoundExceeded { cap: Cap::Minimize },
        Outcome::Normal,
    ];
    let steps: Vec<Step> = (outcomes.into_iter())
        .map(|outcome| Step {
            choice: Choice::Sched(Sched::Move(activation(1))),
            activation: None,
            node: None,
            events: vec![Event::Outcome(outcome)],
            stands_at: None,
        })
        .collect();

    insta::assert_snapshot!(render(&Model::new().0, &steps), @"
    1 move: deadlock: a1, a2 wait
    2 move: zero-time cycle
    3 move: bound exceeded: depth
    4 move: bound exceeded: configurations
    5 move: bound exceeded: minimizer rounds
    6 move: normal
    ");
}

#[test]
fn a_violation_reads_as_its_outcome_with_a_question_mark_for_what_it_lacks() {
    let violation = |kind, var: Option<&str>, by: Option<&str>| Violation {
        kind,
        var: var.map(id),
        from: None,
        to: None,
        by: by.map(id),
    };
    let violations = [
        violation(OutcomeKind::IllegalWrite, None, None),
        violation(
            OutcomeKind::ModelGap,
            Some("t/db/store:job/var:status"),
            Some("t/unit:t/effect:set-status"),
        ),
        violation(OutcomeKind::ModelGap, None, Some("t/api/port:enqueue")),
        violation(OutcomeKind::ModelGap, None, None),
        violation(OutcomeKind::Deadlock, None, None),
        violation(OutcomeKind::ZeroTimeCycle, None, None),
    ];

    let read: Vec<String> = violations.iter().map(ToString::to_string).collect();

    insta::assert_snapshot!(read.join("\n"), @"
    illegal write ? ?->? by ?
    model gap: set-status writes status on no row
    model gap: a send through enqueue has no wire
    model gap: a send through ? has no wire
    deadlock
    zero-time cycle
    ");
}

#[test]
fn a_run_s_ending_names_its_outcome_and_how_to_go_further() {
    let endings = [
        None,
        Some(Outcome::Normal),
        Some(Outcome::BoundExceeded { cap: Cap::Depth }),
        Some(Outcome::Deadlock {
            waiting: BTreeSet::new(),
        }),
    ];

    let read: Vec<String> = endings.iter().map(|end| ending(end.as_ref())).collect();

    insta::assert_snapshot!(read.join("\n"), @"
    the run goes on past its schedule
    the run ends normally: no choice is offered
    the run ends in bound exceeded: depth; raise --max-depth
    the run ends in deadlock
    ");
}

#[test]
fn each_level_s_tag_reads_from_the_top_and_a_level_the_model_lacks_is_left_out() {
    let classes = |slugs: &[&str]| -> BTreeSet<Id> {
        (slugs.iter())
            .map(|slug| id(&format!("t/level:outcome/class:{slug}")))
            .collect()
    };
    let upper = Tags {
        outcome: Some(Tag::Open(classes(&["done", "failed"]))),
        goal: None,
        activation: Some(Tag::NotShown),
        moves: BTreeSet::new(),
    };
    let moved = Tags {
        goal: Some(Tag::Class(id("t/level:goal/class:client-api-create"))),
        moves: classes(&["one", "two"]),
        ..upper.clone()
    };

    assert_eq!(
        shown(&upper, false),
        ["outcome done|failed", "activation not shown"]
    );
    assert_eq!(
        shown(&upper, true),
        [
            "outcome done|failed",
            "activation not shown",
            "move not shown"
        ]
    );
    assert_eq!(
        shown(&moved, true),
        [
            "outcome done|failed",
            "goal client-api-create",
            "activation not shown",
            "move one|two"
        ]
    );
    assert_eq!(shown(&Tags::default(), false), Vec::<String>::new());
}
