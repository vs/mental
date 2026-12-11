use mental_model::Definition;

use super::*;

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

    insta::assert_snapshot!(render(&[step]), @" 1 send: illegal write status any->DONE by set-status");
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
        })
        .collect();

    insta::assert_snapshot!(render(&steps), @"
    1 move: deadlock: a1, a2 wait
    2 move: zero-time cycle
    3 move: bound exceeded: depth
    4 move: bound exceeded: configurations
    5 move: bound exceeded: minimizer rounds
    6 move: normal
    ");
}
