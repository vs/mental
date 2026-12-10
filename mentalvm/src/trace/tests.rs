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
