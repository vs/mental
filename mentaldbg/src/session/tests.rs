use mental_model::Written;
use mentalvm::{Cap, Choice, Outcome, initial, offered, render, run};

use super::*;
use crate::fixture::{claim, model, witness};
use crate::journal::{Action, By, Entry, Level, Opened};

fn entry(seq: u64, action: Action) -> Entry {
    Entry {
        seq,
        by: By::Person,
        action,
    }
}

/// The claim model and its witness opened, at `position` and `level`.
fn opened_at(position: usize, level: Level) -> (Program, Session) {
    let (program, opened) = claim();
    let mut session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();
    session.position = position;
    session.level = level;
    (program, session)
}

fn name(session: &Session) -> &str {
    &session.run.as_ref().unwrap().name
}

/// F4: `open` of the witness in a new session gives its 19 steps, at
/// position 0, at the model's top level.
#[test]
fn open_of_the_witness_starts_at_0_at_the_top() {
    let (program, opened) = claim();

    let session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();

    let run = session.run.as_ref().unwrap();
    assert_eq!(run.steps.len(), 19);
    assert_eq!(
        run.configs.len(),
        19,
        "the initial configuration and one after each step but the 19th, which ends the run"
    );
    assert_eq!((session.position, session.level), (0, Level::Outcome));
}

/// Whether a run ended as a row of a table expects.
type Ends = fn(&Outcome) -> bool;

/// F4: the run keeps a configuration for each position but one past a
/// step that ends the run, where `mentalvm run` ends it: a violation, a
/// zero-time cycle or the configurations cap leaves none after its step;
/// the depth cap and a normal end stop at a configuration, before a step.
#[test]
fn a_step_that_ends_the_run_leaves_no_configuration_after_it() {
    let (program, opened) = claim();
    let first_offered = |bounds| Opened {
        name: "first-offered".to_owned(),
        bounds,
        schedule: Vec::new(),
        ..opened.clone()
    };
    let capped = first_offered(Bounds {
        max_configurations: 5,
        ..opened.bounds.clone()
    });
    let shallow = first_offered(Bounds {
        max_depth: 5,
        ..opened.bounds.clone()
    });
    let locked = model("correct/claim-locked").0;
    let normal = first_offered(opened.bounds.clone());
    let rows: [(Ends, (Program, Opened), usize); 7] = [
        (
            |ended| matches!(ended, Outcome::IllegalWrite { .. }),
            (program, opened.clone()),
            0,
        ),
        (
            |ended| matches!(ended, Outcome::Deadlock { .. }),
            witness("bug/deadlock"),
            0,
        ),
        (
            |ended| matches!(ended, Outcome::ModelGap(_)),
            witness("bug/model-gap"),
            0,
        ),
        (
            |ended| matches!(ended, Outcome::ZeroTimeCycle),
            witness("bug/zero-time-cycle"),
            0,
        ),
        (
            |ended| {
                *ended
                    == Outcome::BoundExceeded {
                        cap: Cap::Configurations,
                    }
            },
            (model("bug/claim").0, capped),
            0,
        ),
        (
            |ended| *ended == Outcome::BoundExceeded { cap: Cap::Depth },
            (model("bug/claim").0, shallow),
            1,
        ),
        (|ended| *ended == Outcome::Normal, (locked, normal), 1),
    ];

    for (ends, (program, opened), after_the_last_step) in rows {
        let ended = run(&program, &opened.schedule, &opened.bounds).outcome;
        assert!(ended.as_ref().is_some_and(ends), "{ended:?}");

        let session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();

        let run = session.run.unwrap();
        assert_eq!(
            run.configs.len(),
            run.steps.len() + after_the_last_step,
            "{ended:?}"
        );
    }
}

/// F4: an `open` on a session that has moved starts at 0 at the top.
#[test]
fn open_after_moving_starts_at_0_at_the_top() {
    let (program, mut session) = opened_at(5, Level::Move);
    let (_, opened) = claim();

    session
        .apply(&program, entry(2, Action::Open(opened)))
        .unwrap();

    assert_eq!((session.position, session.level), (0, Level::Outcome));
}

/// F4: only the entries from the last `open` count, so a session whose
/// earlier run no longer replays opens again.
#[test]
fn an_open_after_one_that_no_longer_replays_folds() {
    let (program, opened) = claim();
    let mut stale = opened.clone();
    let Choice::Data { value, .. } = &mut stale.schedule[7] else {
        unreachable!("the witness decides a predicate at step 8");
    };
    *value = Written::Literal("neither".to_owned());
    let entries = vec![
        entry(1, Action::Open(stale)),
        entry(2, Action::Open(opened)),
    ];

    let session = fold(&program, entries).unwrap();

    assert_eq!(session.run.unwrap().steps.len(), 19);
}

/// F4: a later `open` starts the run, position and level over.
#[test]
fn a_later_open_starts_the_run_position_and_level_over() {
    let (program, opened) = claim();
    let again = Opened {
        name: "again".to_owned(),
        ..opened.clone()
    };
    let entries = vec![
        entry(1, Action::Open(opened)),
        entry(2, Action::Level(Level::Move)),
        entry(3, Action::Open(again)),
    ];

    let session = fold(&program, entries).unwrap();

    assert_eq!(name(&session), "again");
    assert_eq!((session.position, session.level), (0, Level::Outcome));
}

/// F8: `level` changes only the level, to any level the model has, the
/// effect level included, which every model has.
#[test]
fn level_changes_the_level() {
    let (program, opened) = claim();
    let mut session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();

    for level in [Level::Move, Level::Effect] {
        session
            .apply(&program, entry(2, Action::Level(level)))
            .unwrap();

        assert_eq!((session.position, session.level), (0, level));
    }
}

/// F18: `open` refuses a run that does not replay as it was made, saying
/// each choice's verdict: here step 8 decides a predicate with a value the
/// model never offers for it.
#[test]
fn an_open_that_does_not_replay_lists_each_verdict() {
    let (program, mut opened) = claim();
    let Choice::Data { value, .. } = &mut opened.schedule[7] else {
        unreachable!("the witness decides a predicate at step 8");
    };
    assert_eq!(*value, Written::Literal("false".to_owned()));
    *value = Written::Literal("neither".to_owned());

    let error = fold(&program, vec![entry(1, Action::Open(opened.clone()))]).unwrap_err();

    let name = &opened.name;
    assert_eq!(
        error.to_string(),
        format!(
            "the run {name} does not replay on this model: choice 8 infeasible, choice 9 \
             diverged, choice 19 diverged, 16 of 19 choices matched; open a run `mentalvm \
             search` wrote on this model, or see where this one parts with `mentalvm run {name}`"
        )
    );
}

/// F8: at the goal level, `where` at 19 shows the client's "create a
/// report" goal, its two deliveries, and the write `DONE->RUNNING` that
/// fails the run check.
#[test]
fn where_at_19_at_goal_shows_the_breach() {
    let (program, session) = opened_at(19, Level::Goal);

    let shown = session.whereabouts(&program).unwrap().to_string();

    assert_eq!(
        shown,
        format!(
            "{}: step 19 of 19 at the goal level\ngoal g1 client-api-create-report: deliveries: \
             2; status none->PENDING, status PENDING->RUNNING, status RUNNING->DONE, status \
             DONE->RUNNING\n  step 19 fails the run check: status DONE->RUNNING is in no \
             outcome class it can belong to, such as report-status-done\n",
            name(&session)
        )
    );
}

/// F8: at 10 the goal is still open: `where` at the outcome level, the
/// claim model's top, shows it with the classes it can still become, as
/// milestone 6 tags a trace that ends early, and no breach. Its goal class
/// is the port's, known from its first step.
#[test]
fn where_at_10_tags_what_the_goal_can_still_become() {
    let (program, session) = opened_at(10, Level::Outcome);

    let shown = session.whereabouts(&program).unwrap().to_string();

    assert_eq!(
        shown,
        format!(
            "{}: step 10 of 19 at the outcome level\noutcome g1 \
             report-status-done|report-status-failed: deliveries: 2; status none->PENDING\n",
            name(&session)
        )
    );
}

/// F8: at 0 nothing has fired; `where` names the first choice offered.
#[test]
fn where_at_0_says_nothing_has_fired() {
    let (program, session) = opened_at(0, Level::Outcome);
    let bounds = &session.run.as_ref().unwrap().bounds;
    let first = offered(&program, bounds, &initial(&program)).remove(0);

    let shown = session.whereabouts(&program).unwrap().to_string();

    assert_eq!(
        shown,
        format!(
            "{}: step 0 of 19 at the outcome level\nnothing has fired; the first choice offered \
             is {}\n",
            name(&session),
            serde_json::to_string(&first).unwrap()
        )
    );
}

/// F8: at 0 of a run within bounds that allow nothing, `where` says that
/// nothing is offered.
#[test]
fn where_at_0_of_a_run_offered_nothing_says_so() {
    let (program, opened) = claim();
    let nothing = Opened {
        bounds: Bounds {
            requests: 0,
            schedule_firings: 0,
            commands: 0,
            ..opened.bounds.clone()
        },
        schedule: Vec::new(),
        ..opened
    };
    let session = fold(&program, vec![entry(1, Action::Open(nothing))]).unwrap();

    assert_eq!(
        session.whereabouts(&program).unwrap().to_string(),
        format!(
            "{}: step 0 of 0 at the outcome level\nnothing has fired, and nothing is offered\n",
            name(&session)
        )
    );
}

/// F8: at the effect level each step is its own instance: `where` shows
/// the step's trace line.
#[test]
fn where_at_effect_shows_the_step_s_trace_line() {
    let (program, session) = opened_at(19, Level::Effect);
    let steps = &session.run.as_ref().unwrap().steps;

    let shown = session.whereabouts(&program).unwrap().to_string();

    let trace = render(&program, steps);
    assert_eq!(
        shown,
        format!(
            "{}: step 19 of 19 at the effect level\n{}\n",
            name(&session),
            trace.lines().last().unwrap()
        )
    );
}

/// F8: no activation holds step 7, a redelivery: `where` says so.
#[test]
fn where_at_a_redelivery_says_no_instance_holds_it() {
    let (program, session) = opened_at(7, Level::Activation);

    let shown = session.whereabouts(&program).unwrap().to_string();

    assert_eq!(
        shown,
        format!(
            "{}: step 7 of 19 at the activation level\nno activation holds step 7, a \
             redelivery\n",
            name(&session)
        )
    );
}

#[test]
fn where_with_no_run_is_none() {
    let (program, _) = claim();

    assert_eq!(
        fold(&program, Vec::new()).unwrap().whereabouts(&program),
        None
    );
}

/// F8: a level the model lacks is refused with the levels it has and why,
/// as `mentalvm replay --level` refuses it.
#[test]
fn level_the_model_lacks_names_the_levels_it_has() {
    let (program, _) = model("bug/zero-time-cycle");

    let error = fold(&program, vec![entry(1, Action::Level(Level::Goal))])
        .unwrap_err()
        .to_string();

    assert!(
        error.starts_with(
            ".mental/model/level.jsonl: the model has no goal level to fold to, only \
             activation, move; "
        ),
        "{error}"
    );
    assert!(
        error.contains("goals and outcomes need a status field with an enum"),
        "{error}"
    );
}

/// F8: a model with no goal or outcome level opens at its top, the
/// activation level.
#[test]
fn a_model_without_goals_opens_at_its_top_level() {
    let (program, _) = model("bug/zero-time-cycle");

    assert_eq!(fold(&program, Vec::new()).unwrap().level, Level::Activation);
}
