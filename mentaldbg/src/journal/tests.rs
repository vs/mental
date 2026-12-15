use mental_model::Id;
use mentalvm::{ActivationId, Bounds, Choice, Env, MessageId, Sched, Sender};
use proptest::prelude::*;
use proptest::sample::select;

use super::*;

fn ids() -> impl Strategy<Value = Id> {
    ("[a-z][a-z0-9]{0,3}", "[a-z][a-z0-9]{0,5}").prop_map(|(entity, slug)| {
        Id::parse(&format!("t/{entity}/port:{slug}")).expect("the pattern makes an ID")
    })
}

fn message() -> impl Strategy<Value = MessageId> {
    (ids(), ids(), any::<u32>(), any::<u32>()).prop_map(|(actor, node, occurrence, copy)| {
        MessageId {
            from: Sender::Actor(actor),
            node,
            occurrence,
            copy,
        }
    })
}

/// A few of a schedule's choices: `mentalvm`'s run-file tests round-trip
/// every form of `Choice`, so these show only that the journal carries
/// them unchanged.
fn choice() -> impl Strategy<Value = Choice> {
    prop_oneof![
        (ids(), ids()).prop_map(|(actor, port)| Choice::Env(Env::Send { actor, port })),
        message().prop_map(|message| Choice::Sched(Sched::Deliver(message))),
        (ids(), message()).prop_map(|(port, message)| {
            Choice::Sched(Sched::Move(ActivationId { port, message }))
        }),
    ]
}

fn opened() -> impl Strategy<Value = Opened> {
    let bounds = (any::<u32>(), any::<u64>()).prop_map(|(requests, max_configurations)| Bounds {
        requests,
        max_configurations,
        ..Bounds::acceptance()
    });
    let schedule = proptest::collection::vec(choice(), 0..4);
    (any::<String>(), "[0-9a-f]{64}", bounds, schedule).prop_map(
        |(name, model, bounds, schedule)| Opened {
            name,
            model,
            bounds,
            schedule,
        },
    )
}

fn condition() -> impl Strategy<Value = Condition> {
    prop_oneof![
        (ids(), any::<String>()).prop_map(|(var, value)| Condition::Var { var, value }),
        (
            proptest::option::of(ids()),
            any::<String>(),
            any::<String>()
        )
            .prop_map(|(var, from, to)| Condition::Transition { var, from, to }),
        ids().prop_map(|id| Condition::Node { id }),
        Just(Condition::Violation),
    ]
}

fn action() -> impl Strategy<Value = Action> {
    let level = select(vec![
        Level::Outcome,
        Level::Goal,
        Level::Activation,
        Level::Move,
        Level::Effect,
    ]);
    prop_oneof![
        opened().prop_map(Action::Open),
        opened().prop_map(Action::Run),
        level.prop_map(Action::Level),
        Just(Action::Next {}),
        Just(Action::Step {}),
        Just(Action::Finish {}),
        Just(Action::BackNext {}),
        Just(Action::BackStep {}),
        Just(Action::BackFinish {}),
        any::<usize>().prop_map(|step| Action::Goto { step }),
        proptest::option::of(ids()).prop_map(|id| Action::Cd { id }),
        condition().prop_map(Action::Break),
        any::<usize>().prop_map(|number| Action::Delete { number }),
        Just(Action::Continue {}),
        Just(Action::BackContinue {}),
        (any::<usize>(), any::<usize>()).prop_map(|(k, step)| Action::Choose { k, step }),
        any::<usize>().prop_map(|step| Action::Flip { step }),
        (any::<usize>(), any::<String>()).prop_map(|(step, text)| Action::Note { step, text }),
    ]
}

fn entry() -> impl Strategy<Value = Entry> {
    let by = select(vec![By::Person, By::Agent]);
    (any::<u64>(), by, action()).prop_map(|(seq, by, action)| Entry { seq, by, action })
}

/// Bytes a journal may hold: any, any text, and lines of JSON.
fn journal_bytes() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        any::<Vec<u8>>(),
        any::<String>().prop_map(String::into_bytes),
        proptest::collection::vec(
            prop_oneof![
                entry().prop_map(|entry| line(&entry)),
                "[{}\":, a-z0-9\\[\\]\n]{0,40}",
            ],
            0..4
        )
        .prop_map(|lines| lines.concat().into_bytes()),
    ]
}

proptest! {
    /// F3: every entry the journal writes reads back as itself.
    #[test]
    fn every_action_round_trips(entry in entry()) {
        let text = line(&entry);

        prop_assert!(text.ends_with('\n') && text.matches('\n').count() == 1, "{text}");
        prop_assert_eq!(parse(text.as_bytes()), Ok(vec![entry]));
    }

    /// F3: any bytes either parse or fail at a line and column inside them.
    #[test]
    fn any_text_parses_or_fails_with_a_position(bytes in journal_bytes()) {
        if let Err(error) = parse(&bytes) {
            let lines = bytes.split_inclusive(|&byte| byte == b'\n').count();
            prop_assert!((1..=lines).contains(&error.line), "{error:?}");
            prop_assert!(error.column >= 1, "{error:?}");
        }
    }
}

const GOOD: &str = "{\"seq\":1,\"by\":\"person\",\"action\":{\"level\":\"goal\"}}\n";

/// F3: a line that does not parse names its line and column.
#[test]
fn a_bad_line_names_its_line_and_column() {
    let error = parse(format!("{GOOD}{{\"seq\": 2,\n").as_bytes()).unwrap_err();

    assert_eq!((error.line, error.column), (2, 10));
    assert_eq!(
        error.to_string(),
        "line 2, column 10 of .mental/session.jsonl: EOF while parsing a value; \
         mentaldbg leaves the journal as it is: to go on, delete line 2 of \
         .mental/session.jsonl"
    );
}

/// F3: a last line an append cut short is refused, not dropped.
#[test]
fn a_torn_last_line_is_an_error() {
    let error = parse(format!("{GOOD}{{\"seq\":2,\"by\":\"per").as_bytes()).unwrap_err();

    assert_eq!((error.line, error.column), (2, 19));
    assert!(
        error
            .to_string()
            .ends_with("delete line 2 of .mental/session.jsonl")
    );
}

#[test]
fn a_last_line_that_parses_but_has_no_newline_is_torn() {
    let error = parse(GOOD.trim_end().as_bytes()).unwrap_err();

    assert_eq!((error.line, error.column), (1, GOOD.len()));
    assert_eq!(
        error.problem,
        "the line does not end with a newline, as when an append was cut short"
    );
}

#[test]
fn an_empty_line_is_an_error_at_its_first_column() {
    let error = parse(format!("{GOOD}\n{GOOD}").as_bytes()).unwrap_err();

    assert_eq!((error.line, error.column), (2, 1));
}

#[test]
fn an_unknown_field_is_an_error() {
    let entry = "{\"seq\":1,\"by\":\"agent\",\"action\":{\"level\":\"goal\"},\"at\":0}\n";
    let open = line(&Entry {
        seq: 1,
        by: By::Person,
        action: Action::Open(Opened {
            name: "claim".to_owned(),
            model: "0".repeat(64),
            bounds: Bounds::acceptance(),
            schedule: vec![],
        }),
    })
    .replace("\"schedule\":[]", "\"schedule\":[],\"at\":0");

    assert_eq!(
        parse(entry.as_bytes()).unwrap_err().problem,
        "unknown field `at`, expected one of `seq`, `by`, `action`"
    );
    assert!(open.contains("\"at\":0"), "{open}");
    assert_eq!(
        parse(open.as_bytes()).unwrap_err().problem,
        "unknown field `at`, expected one of `name`, `model`, `bounds`, `schedule`"
    );
}

/// An `open` line an older mentaldbg wrote holds a 16-digit model hash:
/// it is refused, with how to go on.
#[test]
fn a_journal_with_an_old_model_hash_is_refused() {
    let open = line(&Entry {
        seq: 1,
        by: By::Person,
        action: Action::Open(Opened {
            name: "claim".to_owned(),
            model: "0123456789abcdef".to_owned(),
            bounds: Bounds::acceptance(),
            schedule: vec![],
        }),
    });

    let error = parse(open.as_bytes()).unwrap_err();

    assert_eq!(
        error.problem,
        "the model hash `0123456789abcdef` is not 64 hex digits: an older mentaldbg wrote this \
         line; once it is deleted, open the run again with `mentaldbg open <run file>`"
    );
    assert!(
        error
            .to_string()
            .ends_with("delete line 1 of .mental/session.jsonl"),
        "{error}"
    );
}

/// F3: a move is journaled as its name holding its arguments.
#[test]
fn a_move_is_its_name_and_its_arguments() {
    let entry = |action| Entry {
        seq: 7,
        by: By::Agent,
        action,
    };

    assert_eq!(
        line(&entry(Action::BackNext {})),
        "{\"seq\":7,\"by\":\"agent\",\"action\":{\"back-next\":{}}}\n"
    );
    assert_eq!(
        line(&entry(Action::Goto { step: 13 })),
        "{\"seq\":7,\"by\":\"agent\",\"action\":{\"goto\":{\"step\":13}}}\n"
    );
}

/// F3, F6: a breakpoint is journaled as its condition, its IDs whole; a
/// transition on any variable holds no `var`.
#[test]
fn a_break_is_its_condition() {
    let entry = |condition| Entry {
        seq: 8,
        by: By::Person,
        action: Action::Break(condition),
    };
    let status = Id::parse("reports/db/store:report/var:status").unwrap();

    assert_eq!(
        line(&entry(Condition::Transition {
            var: None,
            from: "DONE".to_owned(),
            to: "RUNNING".to_owned(),
        })),
        "{\"seq\":8,\"by\":\"person\",\"action\":{\"break\":{\"transition\":{\"from\":\"DONE\",\
         \"to\":\"RUNNING\"}}}}\n"
    );
    assert_eq!(
        line(&entry(Condition::Var {
            var: status,
            value: "DONE".to_owned(),
        })),
        "{\"seq\":8,\"by\":\"person\",\"action\":{\"break\":{\"var\":{\"var\":\
         \"reports/db/store:report/var:status\",\"value\":\"DONE\"}}}}\n"
    );
    assert_eq!(
        line(&entry(Condition::Violation)),
        "{\"seq\":8,\"by\":\"person\",\"action\":{\"break\":\"violation\"}}\n"
    );
}

/// F6: a condition prints as `break` takes it, its IDs whole.
#[test]
fn a_condition_prints_as_break_takes_it() {
    let status = Id::parse("reports/db/store:report/var:status").unwrap();
    let transition = |var| Condition::Transition {
        var,
        from: "DONE".to_owned(),
        to: "RUNNING".to_owned(),
    };
    let rows = [
        (
            Condition::Var {
                var: status.clone(),
                value: "DONE".to_owned(),
            },
            "reports/db/store:report/var:status = DONE",
        ),
        (transition(None), "DONE->RUNNING"),
        (
            transition(Some(status.clone())),
            "reports/db/store:report/var:status DONE->RUNNING",
        ),
        (
            Condition::Node { id: status },
            "reports/db/store:report/var:status",
        ),
        (Condition::Violation, "violation"),
    ];

    for (condition, text) in rows {
        assert_eq!(condition.to_string(), text);
    }
}

/// F15: an action prints as it is typed at the terminal, as the terminal
/// shows another process's entry; a fork's and a note's step left out.
#[test]
fn an_action_prints_as_it_is_typed() {
    let opened = Opened {
        name: ".mental/runs/w.json".to_owned(),
        model: "hash".to_owned(),
        bounds: Bounds::acceptance(),
        schedule: Vec::new(),
    };
    let rows = [
        (Action::Open(opened.clone()), "open .mental/runs/w.json"),
        (Action::Level(Level::Activation), "level activation"),
        (Action::Next {}, "next"),
        (Action::Step {}, "step"),
        (Action::Finish {}, "finish"),
        (Action::BackNext {}, "back-next"),
        (Action::BackStep {}, "back-step"),
        (Action::BackFinish {}, "back-finish"),
        (Action::Goto { step: 13 }, "goto 13"),
        (Action::Cd { id: None }, "cd /"),
        (
            Action::Cd {
                id: Some(Id::parse("reports/api").unwrap()),
            },
            "cd /reports/api",
        ),
        (Action::Break(Condition::Violation), "break violation"),
        (Action::Delete { number: 2 }, "delete 2"),
        (Action::Continue {}, "continue"),
        (Action::BackContinue {}, "back-continue"),
        (Action::Choose { k: 3, step: 11 }, "choose 3"),
        (Action::Flip { step: 11 }, "flip"),
        (Action::Run(opened), "run"),
        (
            Action::Note {
                step: 11,
                text: "the fork".to_owned(),
            },
            "note the fork",
        ),
    ];

    for (action, typed) in rows {
        assert_eq!(action.to_string(), typed);
    }
}

#[test]
fn no_text_is_no_entries() {
    assert_eq!(parse(b""), Ok(vec![]));
}
