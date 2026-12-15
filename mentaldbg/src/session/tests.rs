#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::time::{Duration, Instant};

use mental_model::{Id, Written};
use mentalvm::{Cap, Choice, Outcome, RunResult, initial, offered, render, run};

use super::*;
use crate::fixture::{capped_at_7, claim, claim_without_moves, model, witness};
use crate::journal::{Action, By, Condition, Entry, Level, Opened};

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

/// F4: an `open` of another run on a session that has moved starts at 0
/// at the top, and moves go by the new run's instances.
#[test]
fn open_after_moving_starts_at_0_at_the_top() {
    let (program, mut session) = opened_at(5, Level::Move);
    let (_, capped) = capped_at_7();

    session
        .apply(&program, &entry(2, Action::Open(capped)))
        .unwrap();

    assert_eq!((session.position, session.level), (0, Level::Outcome));
    let run = session.run.as_ref().unwrap();
    assert_eq!((run.name.as_str(), run.steps.len()), ("capped", 7));
    assert_eq!(
        land(&program, run, 0, Level::Outcome, &[], &NEXT).unwrap(),
        (7, Level::Outcome)
    );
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

/// A transition from `from` to `to` of any variable.
fn transition(from: &str, to: &str) -> Condition {
    Condition::Transition {
        var: None,
        from: from.to_owned(),
        to: to.to_owned(),
    }
}

/// F4: the focus is where the last `cd` of the whole journal went, and the
/// breakpoints are those `break` set and `delete` did not remove, before an
/// `open` or after it; a `cd`, a `break` or a `delete` moves nothing in the
/// run.
#[test]
fn breaks_and_focus_carry_over_a_new_open() {
    let (program, opened) = claim();
    let db = Id::parse("reports/db").unwrap();
    let cd = |id: &Id| Action::Cd {
        id: Some(id.clone()),
    };
    let entries = vec![
        entry(1, cd(&Id::parse("reports/api").unwrap())),
        entry(2, Action::Open(opened.clone())),
        entry(3, Action::Goto { step: 4 }),
        entry(4, cd(&db)),
        entry(5, Action::Break(transition("DONE", "RUNNING"))),
        entry(6, Action::Break(Condition::Violation)),
        entry(7, Action::Delete { number: 1 }),
        entry(8, Action::Open(opened)),
        entry(9, Action::Level(Level::Goal)),
    ];

    assert_eq!(
        set_up(&entries[..1]).focus,
        Some(Id::parse("reports/api").unwrap())
    );
    assert_eq!(
        set_up(&entries[..3]).focus,
        Some(Id::parse("reports/api").unwrap())
    );
    assert_eq!(set_up(&entries[..4]).breaks, Vec::new());
    assert_eq!(
        set_up(&entries[..6]).breaks,
        vec![transition("DONE", "RUNNING"), Condition::Violation]
    );
    let setup = set_up(&entries);
    assert_eq!(
        (setup.focus, setup.breaks),
        (Some(db), vec![Condition::Violation])
    );
    assert_eq!(set_up(&[]).focus, None);
    let moved = fold(&program, entries[..7].to_vec()).unwrap();
    assert_eq!((moved.position, moved.level), (4, Level::Outcome));
    let reopened = fold(&program, entries.clone()).unwrap();
    assert_eq!(reopened.setup.breaks, vec![Condition::Violation]);
    assert_eq!((reopened.position, reopened.level), (0, Level::Goal));
    let root = entry(10, Action::Cd { id: None });
    assert_eq!(set_up(&[entries[3].clone(), root]).focus, None);
}

/// F8: `level` changes only the level, to any level the model has, the
/// effect level included, which every model has.
#[test]
fn level_changes_the_level() {
    let (program, opened) = claim();
    let mut session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();

    for level in [Level::Move, Level::Effect] {
        session
            .apply(&program, &entry(2, Action::Level(level)))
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
    let (program, opened) = witness("bug/zero-time-cycle");
    let entries = vec![
        entry(1, Action::Open(opened)),
        entry(2, Action::Level(Level::Goal)),
    ];

    let error = fold(&program, entries).unwrap_err().to_string();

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

/// Review focus 3: a long session folds within the test budget: an `open`
/// then 10 000 moves, `next` and `back-next` in turn.
#[test]
fn ten_thousand_moves_fold_within_a_second() {
    let (program, opened) = claim();
    let moves = (2..10_002).map(|seq| {
        let action = if seq % 2 == 0 {
            Action::Next {}
        } else {
            Action::BackNext {}
        };
        entry(seq, action)
    });
    let entries: Vec<Entry> = [entry(1, Action::Open(opened))]
        .into_iter()
        .chain(moves)
        .collect();
    let start = Instant::now();

    let session = fold(&program, entries).unwrap();

    let took = start.elapsed();
    assert!(took < Duration::from_secs(1), "{took:?}");
    assert_eq!((session.position, session.level), (0, Level::Outcome));
}

const NEXT: Action = Action::Next {};
const STEP: Action = Action::Step {};
const FINISH: Action = Action::Finish {};
const BACK_NEXT: Action = Action::BackNext {};
const BACK_STEP: Action = Action::BackStep {};
const BACK_FINISH: Action = Action::BackFinish {};

/// Where `action` lands from each of `rows`' position and level, on the
/// run `opened` of `program`; the rows it lands elsewhere from.
fn misses(
    (program, opened): (Program, Opened),
    rows: &[(Level, usize, Action, (usize, Level))],
) -> Vec<String> {
    let session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();
    let run = session.run.as_ref().unwrap();
    (rows.iter())
        .filter_map(|(level, position, action, expected)| {
            let landed = land(&program, run, *position, *level, &[], action).unwrap();
            (landed != *expected).then(|| {
                format!("{action:?} at {position} at {level}: {landed:?}, not {expected:?}")
            })
        })
        .collect()
}

/// F5: every verb at every level of the claim witness, from positions 0,
/// 7 (a redelivery, which no activation or move holds), 13 and 19, lands
/// where the Design's table says. The run's instances complete at:
/// outcome and goal g1 at 19; activations a1 at 4, a3 at 18 and a2 at 19;
/// moves a1.1 at 1, a1.2 at 3, a1.3 at 4, a2.1 at 5, a3.1 at 10, a3.2 at
/// 14, a3.3 at 18 and a2.2 at 19; at the effect level each step at itself.
/// At 7, the move and effect levels have no holding instance one level
/// up, so `finish` and `back-finish` go by the completions one up.
#[test]
fn each_verb_lands_where_the_table_says() {
    use Level::{Activation as A, Effect as E, Goal as G, Move as M, Outcome as O};
    let table = [
        (O, NEXT, [(19, O), (19, O), (19, O), (19, O)]),
        (O, STEP, [(19, G), (19, G), (19, G), (19, G)]),
        (O, FINISH, [(19, O), (19, O), (19, O), (19, O)]),
        (O, BACK_NEXT, [(0, O), (0, O), (0, O), (0, O)]),
        (O, BACK_STEP, [(0, G), (0, G), (0, G), (0, G)]),
        (O, BACK_FINISH, [(0, O), (0, O), (0, O), (0, O)]),
        (G, NEXT, [(19, G), (19, G), (19, G), (19, G)]),
        (G, STEP, [(4, A), (18, A), (18, A), (19, A)]),
        (G, FINISH, [(19, O), (19, O), (19, O), (19, O)]),
        (G, BACK_NEXT, [(0, G), (0, G), (0, G), (0, G)]),
        (G, BACK_STEP, [(0, A), (4, A), (4, A), (18, A)]),
        (G, BACK_FINISH, [(0, O), (0, O), (0, O), (0, O)]),
        (A, NEXT, [(4, A), (18, A), (18, A), (19, A)]),
        (A, STEP, [(1, M), (10, M), (14, M), (19, M)]),
        (A, FINISH, [(19, G), (19, G), (19, G), (19, G)]),
        (A, BACK_NEXT, [(0, A), (4, A), (4, A), (18, A)]),
        (A, BACK_STEP, [(0, M), (5, M), (10, M), (18, M)]),
        (A, BACK_FINISH, [(0, G), (0, G), (0, G), (0, G)]),
        (M, NEXT, [(1, M), (10, M), (14, M), (19, M)]),
        (M, STEP, [(1, E), (8, E), (14, E), (19, E)]),
        (M, FINISH, [(4, A), (18, A), (18, A), (19, A)]),
        (M, BACK_NEXT, [(0, M), (5, M), (10, M), (18, M)]),
        (M, BACK_STEP, [(0, E), (6, E), (12, E), (18, E)]),
        (M, BACK_FINISH, [(0, A), (4, A), (9, A), (4, A)]),
        (E, NEXT, [(1, E), (8, E), (14, E), (19, E)]),
        (E, STEP, [(1, E), (8, E), (14, E), (19, E)]),
        (E, FINISH, [(1, M), (10, M), (14, M), (19, M)]),
        (E, BACK_NEXT, [(0, E), (6, E), (12, E), (18, E)]),
        (E, BACK_STEP, [(0, E), (6, E), (12, E), (18, E)]),
        (E, BACK_FINISH, [(0, M), (5, M), (10, M), (5, M)]),
    ];
    let rows: Vec<_> = (table.into_iter())
        .flat_map(|(level, action, lands)| {
            ([0, 7, 13, 19].into_iter().zip(lands))
                .map(move |(position, landed)| (level, position, action.clone(), landed))
        })
        .collect();

    assert_eq!(misses(claim(), &rows), Vec::<String>::new());
}

/// F5: `finish` goes to where the holding instance completes, after the
/// completions of others one level up that interleave with it: a2's
/// activation and its move a2.2 complete at 19, after a3's at 18 and 10;
/// where the holding instance completes at the position, `finish` goes to
/// the next completion one level up, even when that is not the next
/// step: the one-step moves a1.1 and a3.1 complete at 1 and 10, and the
/// next moves at 3 and 14.
#[test]
fn finish_follows_the_holding_instance_past_others() {
    use Level::{Activation as A, Effect as E, Move as M};
    let rows = [
        (M, 6, FINISH, (19, A)),
        (E, 6, FINISH, (19, M)),
        (E, 4, FINISH, (5, M)),
        (E, 1, FINISH, (3, M)),
        (E, 10, FINISH, (14, M)),
    ];

    assert_eq!(misses(claim(), &rows), Vec::<String>::new());
}

/// F5: a level the model lacks is skipped: the zero-time cycle's model
/// has only activation and move levels, so its top is activation, where
/// `finish` and `back-finish` stay at the level and go to the run's end
/// and to 0, and from move `finish` goes up to activation. Its two steps
/// are one activation's one move.
#[test]
fn a_level_the_model_lacks_is_skipped() {
    use Level::{Activation as A, Effect as E, Move as M};
    let rows = [
        (A, 0, FINISH, (2, A)),
        (A, 2, BACK_FINISH, (0, A)),
        (A, 0, STEP, (2, M)),
        (M, 0, FINISH, (2, A)),
        (M, 2, BACK_STEP, (1, E)),
    ];

    assert_eq!(
        misses(witness("bug/zero-time-cycle"), &rows),
        Vec::<String>::new()
    );
}

/// F5: a level the model lacks between two it has is skipped both ways:
/// with no move level, `step` and `back-step` go from activation to
/// effect, and `finish` and `back-finish` from effect to activation, a3
/// holding steps 10 to 18.
#[test]
fn a_level_the_model_lacks_between_two_is_skipped() {
    use Level::{Activation as A, Effect as E};
    let rows = [
        (A, 7, STEP, (8, E)),
        (A, 13, BACK_STEP, (12, E)),
        (E, 13, FINISH, (18, A)),
        (E, 13, BACK_FINISH, (9, A)),
    ];

    assert_eq!(misses(claim_without_moves(), &rows), Vec::<String>::new());
}

/// F5: with no completion after the position at the level, `next` and
/// `finish` go to the run's end: the depth cap ends the run at 7, where no
/// move completes.
#[test]
fn with_no_completion_after_a_move_goes_to_the_end() {
    use Level::{Effect as E, Move as M};
    let rows = [(M, 6, NEXT, (7, M)), (E, 6, FINISH, (7, M))];

    assert_eq!(misses(capped_at_7(), &rows), Vec::<String>::new());
}

/// F5: `goto` goes to any step from 0 to the run's end, at the same level.
#[test]
fn goto_goes_to_the_step() {
    use Level::{Goal as G, Move as M};
    let rows = [0, 13, 19].map(|step| (M, 7, Action::Goto { step }, (step, M)));

    assert_eq!(misses(claim(), &rows), Vec::<String>::new());
    assert_eq!(
        misses(claim(), &[(G, 19, Action::Goto { step: 0 }, (0, G))]),
        Vec::<String>::new()
    );
}

/// Review focus 5: `goto` past the run's end is refused with the range of
/// steps, and the session stays where it was.
#[test]
fn goto_past_the_end_gives_the_range() {
    let (program, mut session) = opened_at(7, Level::Move);

    let error = session
        .moved(&program, &entry(2, Action::Goto { step: 20 }))
        .unwrap_err();

    assert_eq!(
        error.to_string(),
        "the run has no step 20: go to a step from 0 to 19"
    );
    assert_eq!((session.position, session.level), (7, Level::Move));
}

/// F5: `next` at the run's end and `back-next` at 0 move nowhere: they say
/// so, and are not journaled.
#[test]
fn next_at_the_end_and_back_next_at_0_stay() {
    for (position, action, said) in [
        (19, NEXT, "already at step 19 of 19\n"),
        (0, BACK_NEXT, "already at step 0 of 19\n"),
    ] {
        let (program, mut session) = opened_at(position, Level::Goal);

        let moved = session.moved(&program, &entry(2, action)).unwrap();

        assert_eq!(
            moved,
            Moved::Already {
                position,
                length: 19
            }
        );
        assert_eq!(moved.to_string(), said);
    }
}

/// F5: a verb that changes the level but not the position lands, so it is
/// journaled, and shows where it landed as `where` does.
#[test]
fn a_verb_that_changes_only_the_level_lands() {
    let (program, mut session) = opened_at(19, Level::Outcome);

    let moved = session.moved(&program, &entry(2, STEP)).unwrap();

    assert_eq!((session.position, session.level), (19, Level::Goal));
    let place = session.whereabouts(&program).unwrap();
    assert_eq!(moved.to_string(), place.to_string());
    assert_eq!(moved, Moved::To(place));
}

/// F5, F7: a move, `choose` or `flip` journaled before any `open`, which
/// only a hand-edited journal holds, changes nothing.
#[test]
fn a_move_before_any_open_changes_nothing() {
    let (program, _) = claim();

    for action in [NEXT, choose(1, 5), flip(5)] {
        let session = fold(&program, vec![entry(1, action)]).unwrap();

        assert!(session.run.is_none());
        assert_eq!((session.position, session.level), (0, Level::Outcome));
    }
}

/// F5: only the step that ends the run in a violation is one: not the
/// step before it, nor the end of a run that ends normally or at a cap.
#[test]
fn only_the_step_that_ends_the_run_in_a_violation_is_one() {
    let (program, opened) = claim();
    let first_offered = Opened {
        schedule: Vec::new(),
        ..opened.clone()
    };
    let capped = Opened {
        bounds: Bounds {
            max_configurations: 5,
            ..opened.bounds.clone()
        },
        ..first_offered.clone()
    };
    let locked = model("correct/claim-locked").0;
    let rows = [
        ((program, opened), None, true),
        (claim(), Some(18), false),
        (witness("bug/deadlock"), None, true),
        ((model("bug/claim").0, capped), None, false),
        ((locked, first_offered), None, false),
    ];

    for ((program, opened), position, violation) in rows {
        let mut session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();
        let end = session.run.as_ref().unwrap().steps.len();
        session.position = position.unwrap_or(end);

        assert_eq!(
            session.at_violation(),
            violation,
            "{:?} at {}",
            session.run.unwrap().outcome,
            session.position
        );
    }
}

const CONTINUE: Action = Action::Continue {};
const BACK_CONTINUE: Action = Action::BackContinue {};

/// Where `action` takes the session from `from`, at the move level, on the
/// claim witness, with a breakpoint on each of `conditions` set before it
/// was opened; and whether one holds there.
fn continued(conditions: &[Condition], from: usize, action: Action) -> (usize, bool) {
    let (program, opened) = claim();
    let actions = (conditions.iter().cloned().map(Action::Break)).chain([
        Action::Open(opened),
        Action::Level(Level::Move),
        Action::Goto { step: from },
        action,
    ]);
    let entries = (1..).zip(actions).map(|(seq, action)| entry(seq, action));

    let session = fold(&program, entries.collect()).unwrap();

    assert_eq!(session.level, Level::Move);
    (session.position, session.at_break(&program))
}

fn status_is_done() -> Condition {
    Condition::Var {
        var: Id::parse("reports/db/store:report/var:status").unwrap(),
        value: "DONE".to_owned(),
    }
}

const COMMIT_0: &str = "reports/worker/beh:generate-report/move:callee-s-commit-0";

fn commit_0() -> Condition {
    Condition::Node {
        id: Id::parse(COMMIT_0).unwrap(),
    }
}

/// F6: from 0, `continue` stops at the first step where a breakpoint
/// holds: a3's claim, `PENDING->RUNNING`, at 14; the illegal write
/// `DONE->RUNNING` at 19; the report's status first `DONE` at 18; the
/// worker's commit move `callee-s-commit-0` at 6, a2.2's first step, the
/// first a move instance whose classes hold it runs; the violation at 19;
/// with two, at the nearer one.
#[test]
fn continue_stops_where_a_breakpoint_first_holds() {
    let rows = [
        (vec![transition("PENDING", "RUNNING")], 14),
        (vec![transition("DONE", "RUNNING")], 19),
        (vec![status_is_done()], 18),
        (vec![commit_0()], 6),
        (vec![Condition::Violation], 19),
        (
            vec![Condition::Violation, transition("PENDING", "RUNNING")],
            14,
        ),
    ];

    for (conditions, stop) in rows {
        assert_eq!(
            continued(&conditions, 0, CONTINUE),
            (stop, true),
            "{conditions:?}"
        );
    }
}

/// F6: `back-continue` stops at the last step before the position where a
/// breakpoint holds: from 19 with `PENDING->RUNNING`, a3's claim at 14.
#[test]
fn back_continue_stops_where_a_breakpoint_last_held() {
    assert_eq!(
        continued(&[transition("PENDING", "RUNNING")], 19, BACK_CONTINUE),
        (14, true)
    );
    assert_eq!(continued(&[commit_0()], 19, BACK_CONTINUE), (14, true));
}

/// F6: `back-continue` stops at step 1 when a breakpoint holds there. No
/// condition holds at a run's step 1, the client's send, which runs no
/// node and is of no move class; so the run's move instance at step 1 is
/// given the commit move's class.
#[test]
fn back_continue_stops_at_step_1() {
    let (program, opened) = claim();
    let session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();
    let mut run = session.run.unwrap();
    let moves = (run.ladder.iter_mut())
        .find(|rung| rung.level == Level::Move)
        .unwrap();
    moves.holders[0]
        .as_mut()
        .unwrap()
        .classes
        .insert(Id::parse(COMMIT_0).unwrap());

    assert_eq!(
        land(
            &program,
            &run,
            6,
            Level::Move,
            &[commit_0()],
            &BACK_CONTINUE
        )
        .unwrap(),
        (1, Level::Move)
    );
}

/// F6: with no breakpoint that holds ahead, `continue` goes to the run's
/// end and `back-continue` to 0, where none holds; with none set, too.
#[test]
fn with_no_breakpoint_ahead_continue_goes_to_the_end() {
    let rows = [
        (vec![transition("PENDING", "RUNNING")], 14, CONTINUE, 19),
        (vec![], 0, CONTINUE, 19),
        (vec![status_is_done()], 18, BACK_CONTINUE, 0),
        (vec![], 19, BACK_CONTINUE, 0),
    ];

    for (conditions, from, action, end) in rows {
        assert_eq!(
            continued(&conditions, from, action.clone()),
            (end, false),
            "{action:?} from {from} with {conditions:?}"
        );
    }
}

/// F6: each form holds at exactly the steps the Design's table gives, so
/// at none of the others: a variable where it becomes the value, and not
/// at the run's last step, which leaves no configuration; a transition of
/// any variable or of the one named, the illegal write at 19 among them;
/// a node a step runs, here the claim's commit, by a3 at 14 and by a2 at
/// 19; a move the classes of its steps' move instance hold, here a2.2's
/// steps 6, 8, 9 and 19 and a3.2's 11 to 14; the
/// violation at the run's end only. A variable, transition or node the run
/// never reaches holds nowhere.
#[test]
fn each_form_holds_at_its_steps_only() {
    let (program, opened) = claim();
    let session = fold(&program, vec![entry(1, Action::Open(opened))]).unwrap();
    let run = session.run.as_ref().unwrap();
    let status = Id::parse("reports/db/store:report/var:status").unwrap();
    let updated = Id::parse("reports/db/store:report/var:updated-at").unwrap();
    let named = |var: &Id, from: &str, to: &str| Condition::Transition {
        var: Some(var.clone()),
        from: from.to_owned(),
        to: to.to_owned(),
    };
    let rows: [(Condition, Vec<usize>); 12] = [
        (status_is_done(), vec![18]),
        (
            Condition::Var {
                var: status.clone(),
                value: "PENDING".to_owned(),
            },
            vec![3],
        ),
        (transition("PENDING", "RUNNING"), vec![14]),
        (transition("PENDING", "DONE"), vec![]),
        (transition("DONE", "RUNNING"), vec![19]),
        (named(&status, "DONE", "RUNNING"), vec![19]),
        (named(&updated, "DONE", "RUNNING"), vec![]),
        (commit_0(), vec![6, 8, 9, 11, 12, 13, 14, 19]),
        (
            Condition::Node {
                id: Id::parse("reports/worker/beh:generate-report/n:callee-s-commit-0").unwrap(),
            },
            vec![14, 19],
        ),
        (Condition::Violation, vec![19]),
        (
            Condition::Var {
                var: status,
                value: "NEVER".to_owned(),
            },
            vec![],
        ),
        (
            Condition::Node {
                id: Id::parse("reports/nowhere").unwrap(),
            },
            vec![],
        ),
    ];

    for (condition, steps) in rows {
        let held: Vec<usize> = (1..=19)
            .filter(|&step| holds(&program, run, &condition, step))
            .collect();
        assert_eq!(held, steps, "{condition}");
    }
}

/// F6: `breaks` numbers the breakpoints from 1, one a line, with their
/// conditions as `break` takes them; with none, says so.
#[test]
fn breaks_numbers_them_from_1() {
    let entries = [
        entry(1, Action::Break(transition("DONE", "RUNNING"))),
        entry(2, Action::Break(Condition::Violation)),
    ];

    assert_eq!(
        set_up(&entries).listed().to_string(),
        "1 DONE->RUNNING\n2 violation\n"
    );
    assert_eq!(set_up(&[]).listed().to_string(), "no breakpoints\n");
}

/// F6: `delete` says which breakpoint it removed, then lists the rest; a
/// number none has is refused with the list.
#[test]
fn delete_names_the_one_it_removes() {
    let set = set_up(&[
        entry(1, Action::Break(transition("DONE", "RUNNING"))),
        entry(2, Action::Break(Condition::Violation)),
    ]);

    assert_eq!(
        set.deleting(1).unwrap().to_string(),
        "deleted 1 DONE->RUNNING\n1 violation\n"
    );
    assert_eq!(
        set.deleting(2).unwrap().to_string(),
        "deleted 2 violation\n1 DONE->RUNNING\n"
    );
    assert!(set.deleting(3).is_err());
}

/// F6: `delete 1` removes the first breakpoint, so the second is 1 after
/// it; `delete` of a number no breakpoint has is refused with the list, and
/// one past the last too; a journal that holds one anyway, by hand, drops
/// nothing.
#[test]
fn delete_removes_one_by_its_number() {
    let set = [
        entry(1, Action::Break(transition("DONE", "RUNNING"))),
        entry(2, Action::Break(Condition::Violation)),
    ];
    let deleted = |number| {
        let mut entries = set.to_vec();
        entries.push(entry(3, Action::Delete { number }));
        set_up(&entries).breaks
    };
    let refused = |number| set_up(&set).numbered(number).unwrap_err().to_string();

    assert_eq!(deleted(1), vec![Condition::Violation]);
    assert_eq!(deleted(2), vec![transition("DONE", "RUNNING")]);
    assert_eq!(set_up(&set).numbered(2).unwrap(), &Condition::Violation);
    for number in [0, 3, 9] {
        assert_eq!(
            refused(number),
            format!(
                "there is no breakpoint {number}: 1 DONE->RUNNING, 2 violation; delete one by \
                 its number"
            )
        );
        assert_eq!(deleted(number), set_up(&set).breaks);
    }
    assert_eq!(
        set_up(&[]).numbered(1).unwrap_err().to_string(),
        "there is no breakpoint 1: none is set; set one with `mentaldbg break <condition>`"
    );
}

/// A `flip` journaled at `step`.
fn flip(step: usize) -> Action {
    Action::Flip { step }
}

/// A `choose` of `k` journaled at `step`.
fn choose(k: usize, step: usize) -> Action {
    Action::Choose { k, step }
}

/// The session the claim witness's `open`, then `actions`, give.
fn after(actions: impl IntoIterator<Item = Action>) -> Result<(Program, Session), SessionError> {
    let (program, opened) = claim();
    let actions = [Action::Open(opened)].into_iter().chain(actions);
    let entries = (1..).zip(actions).map(|(seq, action)| entry(seq, action));
    let session = fold(&program, entries.collect())?;
    Ok((program, session))
}

/// The claim witness's first `position` choices.
fn witness_prefix(position: usize) -> Vec<Choice> {
    let (program, opened) = claim();
    let ran = run(&program, &opened.schedule, &opened.bounds);
    (ran.steps[..position].iter())
        .map(|step| step.choice.clone())
        .collect()
}

/// F7: at 11 the bounds offer two choices for step 12, numbered from 1:
/// a3's decision that the report is none, false as the witness made it,
/// marked as the run's, or true. Each shows the trace line firing it would
/// print: the run's own its step 12.
#[test]
fn choices_marks_the_run_s_own() {
    let (program, session) = after([Action::Goto { step: 11 }]).unwrap();
    let run = session.run.as_ref().unwrap();

    let offers = session.offers(&program).unwrap();

    assert_eq!(
        (offers.iter().map(|offer| offer.number)).collect::<Vec<_>>(),
        [1, 2]
    );
    let own: Vec<&Offer> = (offers.iter()).filter(|offer| offer.own).collect();
    assert_eq!(own.len(), 1, "{offers:?}");
    assert_eq!(own[0].choice, run.steps[11].choice);
    let Choice::Data {
        predicate, value, ..
    } = &own[0].choice
    else {
        unreachable!("the witness decides a predicate at step 12");
    };
    assert!(
        (predicate.as_ref()).is_some_and(|id| id.as_str().ends_with("condition-report-is-none")),
        "{predicate:?}"
    );
    assert_eq!(value, &Written::Literal("false".to_owned()));
    let trace = render(&program, &run.steps[..12]);
    assert_eq!(own[0].line, trace.lines().last().unwrap());
    let other = (offers.iter()).find(|offer| !offer.own).unwrap();
    assert!(other.line.starts_with("12 "), "{}", other.line);
    assert_ne!(other.line, own[0].line);
}

/// F7: `choose` of the other choice at 11 fires it as step 12 and lands
/// there, at the same level; the run goes on with the first choice
/// offered, as `mentalvm run` goes on, and is named for the fork.
#[test]
fn choose_another_fires_it_and_lands_after_it() {
    let (program, at_11) = after([Action::Level(Level::Move), Action::Goto { step: 11 }]).unwrap();
    let other = (at_11.offers(&program).unwrap().into_iter())
        .find(|offer| !offer.own)
        .unwrap();

    let (_, session) = after([
        Action::Level(Level::Move),
        Action::Goto { step: 11 },
        choose(other.number, 11),
    ])
    .unwrap();

    assert_eq!((session.position, session.level), (12, Level::Move));
    let run = session.run.as_ref().unwrap();
    assert_eq!(run.steps[11].choice, other.choice);
    let schedule = [witness_prefix(11), vec![other.choice]].concat();
    let ran = run_of(&program, &schedule);
    assert_eq!(run.steps, ran.steps);
    assert_eq!(run.configs, ran.configs);
    assert_eq!(Some(&run.outcome), ran.outcome.as_ref());
    assert_eq!(run.name, format!("{} forked at 11", name(&at_11)));
}

/// `mentalvm`'s run of `schedule` within the claim witness's bounds.
fn run_of(program: &Program, schedule: &[Choice]) -> mentalvm::Replayed {
    let (_, opened) = claim();
    run(program, schedule, &opened.bounds)
}

/// F7: `flip` forks as `choose` of the first choice offered other than
/// the run's own: at 7, where more than one other is offered, the first.
#[test]
fn flip_takes_the_first_other_choice() {
    let (program, at_7) = after([Action::Goto { step: 7 }]).unwrap();
    let others: Vec<Offer> = (at_7.offers(&program).unwrap().into_iter())
        .filter(|offer| !offer.own)
        .collect();
    assert!(others.len() >= 2, "{others:?}");

    let (_, flipped) = after([Action::Goto { step: 7 }, flip(7)]).unwrap();
    let (_, chosen) = after([Action::Goto { step: 7 }, choose(others[0].number, 7)]).unwrap();

    let (flipped, chosen) = (flipped.run.unwrap(), chosen.run.unwrap());
    assert_eq!(flipped.steps[7].choice, others[0].choice);
    assert_eq!((flipped.name, flipped.steps), (chosen.name, chosen.steps));
}

/// F7: a fork's moves and breakpoints go by the forked run's own
/// instances: every move, at every level and position, lands where it
/// lands on an `open` of the fork's schedule.
#[test]
fn a_fork_moves_by_its_own_instances() {
    let (program, flipped) = after([Action::Goto { step: 11 }, flip(11)]).unwrap();
    let forked = flipped.run.unwrap();
    let (_, opened) = claim();
    let schedule = (forked.steps.iter()).map(|step| step.choice.clone());
    let reopened = Opened {
        schedule: schedule.collect(),
        ..opened
    };
    let reopened = fold(&program, vec![entry(1, Action::Open(reopened))])
        .unwrap()
        .run
        .unwrap();
    let breaks = [Condition::Node {
        id: Id::parse(COMMIT_0).unwrap(),
    }];

    for level in ladder(&program) {
        for position in 0..=forked.steps.len() {
            for action in [
                NEXT,
                STEP,
                FINISH,
                BACK_NEXT,
                BACK_STEP,
                BACK_FINISH,
                CONTINUE,
                BACK_CONTINUE,
            ] {
                assert_eq!(
                    land(&program, &forked, position, level, &breaks, &action).unwrap(),
                    land(&program, &reopened, position, level, &breaks, &action).unwrap(),
                    "{action:?} at {position} at the {level} level"
                );
            }
        }
    }
}

/// F7: the breakpoints and the focus carry over a fork.
#[test]
fn breaks_and_focus_carry_over_a_fork() {
    let db = Id::parse("reports/db").unwrap();

    let (program, session) = after([
        Action::Cd {
            id: Some(db.clone()),
        },
        Action::Break(Condition::Violation),
        Action::Goto { step: 11 },
        flip(11),
    ])
    .unwrap();

    assert_eq!(session.setup.focus, Some(db));
    assert_eq!(session.setup.breaks, [Condition::Violation]);
    assert!(
        session
            .run
            .as_ref()
            .unwrap()
            .name
            .ends_with(" forked at 11")
    );
    assert!(!session.at_break(&program));
}

/// F7: a fork of a fork is named for both.
#[test]
fn a_fork_of_a_fork_names_both() {
    let (_, session) = after([
        Action::Goto { step: 11 },
        flip(11),
        Action::Goto { step: 3 },
        choose(1, 3),
    ])
    .unwrap();

    let run = session.run.unwrap();
    assert!(
        run.name.ends_with(" forked at 11 forked at 3"),
        "{}",
        run.name
    );
    assert_eq!(session.position, 4);
}

/// F7: `choose` of a number no choice has, 0 or past the list, is refused
/// with the choices offered, numbered, the run's own marked.
#[test]
fn choose_past_the_list_lists_them() {
    let (program, at_11) = after([Action::Goto { step: 11 }]).unwrap();
    let offers = at_11.offers(&program).unwrap();
    let listed: Vec<String> = (offers.iter())
        .map(|offer| {
            let own = if offer.own { " (the run's)" } else { "" };
            format!("{}{own}: {}", offer.number, offer.line)
        })
        .collect();

    for k in [0, 3] {
        let error = after([Action::Goto { step: 11 }, choose(k, 11)])
            .unwrap_err()
            .to_string();

        assert_eq!(
            error,
            format!(
                "there is no choice {k} for step 12: choose one by its number, as `mentaldbg \
                 choices` lists them:\n{}",
                listed.join("\n")
            )
        );
    }
}

/// F7: at 12 the bounds offer only the run's own choice, so `flip` has
/// none to take and says so; `choose 1` takes the run's own, a fork that
/// fires the same step 13, then goes on with the first choice offered,
/// where the witness need not.
#[test]
fn flip_with_only_the_run_s_choice_says_so() {
    let error = after([Action::Goto { step: 12 }, flip(12)])
        .unwrap_err()
        .to_string();

    assert_eq!(
        error,
        "no choice but the run's own is offered for step 13: go to another step to flip at; \
         `mentaldbg choices` lists a step's choices"
    );
    let (program, at_12) = after([Action::Goto { step: 12 }]).unwrap();
    let (_, same) = after([Action::Goto { step: 12 }, choose(1, 12)]).unwrap();
    assert_eq!(same.position, 13);
    assert_eq!(
        same.run.unwrap().steps[..13],
        at_12.run.as_ref().unwrap().steps[..13]
    );
    assert_eq!(at_12.offers(&program).unwrap().len(), 1);
}

/// F7: at the run's end nothing is offered: `choices`, `choose` and
/// `flip` say how the run ended and to go back first. At the violation
/// that ends the claim witness, at 19, no configuration follows; at the
/// depth cap, which ends a run at 7, one does and choices are enabled
/// there, but the bounds allow no step 8.
#[test]
fn choices_at_the_end_says_to_go_back() {
    let (program, at_19) = after([Action::Goto { step: 19 }]).unwrap();
    let said = at_19.offers(&program).unwrap_err().to_string();
    assert!(
        said.starts_with(
            "nothing is offered after step 19, where the run ends: the run ends in illegal write"
        ),
        "{said}"
    );
    assert!(
        said.ends_with("; go back first, as with `mentaldbg back-next` or `mentaldbg goto <step>`"),
        "{said}"
    );
    for action in [choose(1, 19), flip(19)] {
        let error = after([Action::Goto { step: 19 }, action])
            .unwrap_err()
            .to_string();
        assert_eq!(error, said);
    }

    let (program, capped) = capped_at_7();
    let mut session = fold(&program, vec![entry(1, Action::Open(capped))]).unwrap();
    session.position = 7;
    let run = session.run.as_ref().unwrap();
    assert_ne!(offered(&program, &run.bounds, &run.configs[7]), []);
    assert_eq!(
        session.offers(&program).unwrap_err().to_string(),
        "nothing is offered after step 7, where the run ends: the run ends in bound exceeded: \
         depth; raise --max-depth; go back first, as with `mentaldbg back-next` or `mentaldbg goto \
         <step>`"
    );
}

/// F7: the step a fork fires may end the run in a violation, which the
/// session then stands at.
#[test]
fn a_fork_may_land_on_a_violation() {
    let (program, at_18) = after([Action::Goto { step: 18 }]).unwrap();
    let offers = at_18.offers(&program).unwrap();

    let (_, session) = after([
        Action::Goto { step: 18 },
        choose(offers.iter().find(|offer| offer.own).unwrap().number, 18),
    ])
    .unwrap();

    assert_eq!(session.position, 19);
    assert!(session.at_violation());
}

/// F7: an offer that comes back to a configuration the run passed shows
/// the zero-time cycle firing it ends the run in, as the run's own step
/// does: at 1 of the zero-time-cycle witness, the run's own offer is the
/// line `where` shows at 2 at the effect level.
#[test]
fn an_offer_that_closes_a_zero_time_cycle_says_so() {
    let (program, opened) = witness("bug/zero-time-cycle");
    let entries = vec![
        entry(1, Action::Open(opened)),
        entry(2, Action::Level(Level::Effect)),
        entry(3, Action::Goto { step: 1 }),
    ];
    let at_1 = fold(&program, entries.clone()).unwrap();
    let at_2 = fold(&program, [entries, vec![entry(4, NEXT)]].concat()).unwrap();
    assert_eq!(at_2.position, 2);

    let own = (at_1.offers(&program).unwrap().into_iter())
        .find(|offer| offer.own)
        .unwrap();

    let place = at_2.whereabouts(&program).unwrap();
    assert!(own.line.contains("zero-time cycle"), "{}", own.line);
    assert_eq!(format!("{}\n", own.line), place.shown);
}

/// F13, F4: `run` opens a fresh run, `mentalvm run` of no schedule within
/// the acceptance bounds, named `run`, at 0 at the model's top level; the
/// breakpoints and the focus carry over it.
#[test]
fn run_opens_a_fresh_run_of_the_acceptance_bounds() {
    let (program, opened) = claim();
    let db = Id::parse("reports/db").unwrap();
    let entries = vec![
        entry(
            1,
            Action::Cd {
                id: Some(db.clone()),
            },
        ),
        entry(2, Action::Break(Condition::Violation)),
        entry(3, Action::Open(opened.clone())),
        entry(4, Action::Level(Level::Move)),
        entry(5, Action::Goto { step: 5 }),
        entry(6, fresh(opened.model.clone())),
    ];

    let session = fold(&program, entries).unwrap();

    let run = session.run.as_ref().unwrap();
    let ran = mentalvm::run(&program, &[], &Bounds::acceptance());
    assert_eq!(run.name, "run");
    assert_eq!(run.bounds, Bounds::acceptance());
    assert_eq!(run.steps, ran.steps);
    assert_eq!(Some(&run.outcome), ran.outcome.as_ref());
    assert_eq!((session.position, session.level), (0, Level::Outcome));
    assert_eq!(
        (session.setup.focus, session.setup.breaks),
        (Some(db), vec![Condition::Violation])
    );
    let Action::Run(journaled) = fresh(opened.model.clone()) else {
        unreachable!("`fresh` gives a `run`");
    };
    assert_eq!(
        (journaled.model, journaled.schedule),
        (opened.model, Vec::new()),
        "a `run` holds the model's hash, for the check that it did not change, and no schedule"
    );
}

/// The claim witness opened, at the move level, at 13.
fn at_13() -> (Program, Vec<Entry>, Session) {
    let (program, opened) = claim();
    let entries = vec![
        entry(1, Action::Open(opened)),
        entry(2, Action::Level(Level::Move)),
        entry(3, Action::Goto { step: 13 }),
    ];
    let session = fold(&program, entries.clone()).unwrap();
    (program, entries, session)
}

/// F13: from 13 of the claim witness, within its bounds, `search` finds the
/// write `DONE->RUNNING`, with a run whose first 13 choices are the
/// witness's; the violations are numbered from 1. It searches from the
/// run's first 13 choices: it explores what `explore_from` of them does.
#[test]
fn search_from_13_lists_the_violation() {
    let (program, _, session) = at_13();
    let bounds = &session.run.as_ref().unwrap().bounds;
    let expected = explore_from(&program, bounds, &witness_prefix(13));

    let found = session.searched(&program);

    assert_eq!((found.position, found.length), (13, 19));
    assert_eq!(found.exceeded, None);
    assert_eq!(
        (found.configurations, found.transitions, found.max_depth),
        (
            expected.counts.configurations,
            expected.counts.transitions,
            expected.counts.max_depth
        )
    );
    let schedules: Vec<&Vec<Choice>> = (found.witnesses.iter())
        .map(|witness| &witness.schedule)
        .collect();
    let expected_schedules: Vec<&Vec<Choice>> = (expected.violations.iter())
        .map(|(_, schedule)| schedule)
        .collect();
    assert_eq!(schedules, expected_schedules);
    let numbers: Vec<usize> = (found.witnesses.iter())
        .map(|witness| witness.number)
        .collect();
    assert_eq!(numbers, (1..=found.witnesses.len()).collect::<Vec<_>>());
    let done_running = (found.witnesses.iter())
        .find(|witness| witness.violation.to_string().contains("DONE->RUNNING"))
        .unwrap();
    assert_eq!(done_running.schedule[..13], witness_prefix(13));
    assert_eq!(done_running.choices, done_running.schedule.len());
    assert_eq!(
        done_running.to_string(),
        format!(
            "{}: {}: {} choices",
            done_running.number, done_running.violation, done_running.choices
        )
    );
}

/// F13, F4: `search --open 1` journals an `open` of the first violation's
/// run, with the witness's bounds and the model's hash, named for the
/// search; it starts with the witness's 13 choices, at 0 at the top level.
#[test]
fn search_open_1_starts_with_the_run_s_13_choices() {
    let (program, entries, session) = at_13();
    let (_, opened) = claim();
    let found = session.searched(&program);

    let witness = found.opened(1, opened.model.clone()).unwrap();
    let action = opened_after_search(3, &entries, witness.clone()).unwrap();

    assert_eq!(action, Action::Open(witness.clone()));
    assert_eq!(
        witness.name,
        format!("{} searched from 13: violation 1", opened.name)
    );
    assert_eq!(
        (&witness.model, &witness.bounds, &witness.schedule),
        (&opened.model, &opened.bounds, &found.witnesses[0].schedule)
    );
    let session = fold(&program, [entries, vec![entry(4, action)]].concat()).unwrap();
    assert_eq!((session.position, session.level), (0, Level::Outcome));
    let run = session.run.unwrap();
    let choices: Vec<Choice> = (run.steps[..13].iter())
        .map(|step| step.choice.clone())
        .collect();
    assert_eq!(choices, witness_prefix(13));
}

/// F13: `search --open <k>` keeps the run's own bounds, not the acceptance
/// bounds, and opens the k-th witness: here the last.
#[test]
fn search_open_the_last_keeps_the_run_s_bounds() {
    let (program, opened) = claim();
    let bounds = Bounds {
        max_configurations: 999_999,
        ..opened.bounds.clone()
    };
    let opened = Opened {
        bounds: bounds.clone(),
        ..opened
    };
    let entries = vec![
        entry(1, Action::Open(opened.clone())),
        entry(2, Action::Level(Level::Move)),
        entry(3, Action::Goto { step: 13 }),
    ];
    let found = fold(&program, entries).unwrap().searched(&program);
    let k = found.witnesses.len();
    assert!(k > 1, "{found:?}");

    let witness = found.opened(k, opened.model).unwrap();

    assert_eq!(
        (&witness.bounds, &witness.schedule),
        (&bounds, &found.witnesses[k - 1].schedule)
    );
}

/// F13: `search --open` of a number no violation has, 0 or past the list,
/// is refused, saying how many the search found.
#[test]
fn search_open_past_the_list_says_how_many_were_found() {
    let (program, _, session) = at_13();
    let found = session.searched(&program);
    let count = found.witnesses.len();

    for k in [0, count + 1] {
        let error = found.opened(k, String::new()).unwrap_err().to_string();

        assert_eq!(
            error,
            format!(
                "there is no violation {k} in the search from step 13, which found {count}: \
                 open one by its number, as `mentaldbg search` lists them"
            )
        );
    }
}

/// F13: a search holds no lock while it searches, so another action may
/// append meanwhile: its `--open` is refused when the journal changed
/// since the search read it, and taken when it did not.
#[test]
fn a_search_whose_journal_grew_is_refused() {
    let (_, opened) = claim();
    let entries: Vec<Entry> = (1..=4).map(|seq| entry(seq, NEXT)).collect();

    let grew = opened_after_search(3, &entries, opened.clone()).unwrap_err();
    let shrank = opened_after_search(5, &entries, opened.clone()).unwrap_err();

    assert_eq!(
        grew.to_string(),
        "the journal changed during the search: it held 3 entries when the search began and \
         holds 4 now, so the session may have moved; search again"
    );
    assert!(shrank.to_string().contains("held 5 entries"), "{shrank}");
    assert_eq!(
        opened_after_search(4, &entries, opened.clone()).unwrap(),
        Action::Open(opened)
    );
}

/// F13: a search from 0 of a run whose bounds cap it at 7 choices says the
/// depth cap stopped it.
#[test]
fn a_search_a_cap_stopped_says_which() {
    let (program, capped) = capped_at_7();
    let session = fold(&program, vec![entry(1, Action::Open(capped))]).unwrap();

    let found = session.searched(&program);

    assert_eq!(found.exceeded, Some(Cap::Depth));
}

/// F13: `save` writes the run as a run file of the model's hash and the
/// run's bounds, its schedule every step's choice, and how it ended: the
/// claim witness's violation, the depth cap, or a normal end.
#[test]
fn a_saved_run_holds_its_schedule_and_how_it_ended() {
    let (program, opened) = claim();
    let at_0 = fold(&program, vec![entry(1, Action::Open(opened.clone()))]).unwrap();
    let run = at_0.run.as_ref().unwrap();

    let saved = run.saved(opened.model.clone());

    let fired: Vec<Choice> = (run.steps.iter()).map(|step| step.choice.clone()).collect();
    assert_eq!(
        (&saved.model, &saved.bounds, &saved.schedule),
        (&opened.model, &opened.bounds, &fired)
    );
    assert!(saved.binding.is_empty());
    assert!(
        matches!(&saved.result, RunResult::Violation(violation) if violation.to_string().contains("DONE->RUNNING")),
        "{:?}",
        saved.result
    );
    let (program, capped) = capped_at_7();
    let capped = fold(&program, vec![entry(1, Action::Open(capped))]).unwrap();
    assert_eq!(
        capped.run.unwrap().saved(String::new()).result,
        RunResult::BoundExceeded { cap: Cap::Depth }
    );
    let locked = model("correct/claim-locked").0;
    let normal = Opened {
        schedule: Vec::new(),
        ..opened
    };
    let normal = fold(&locked, vec![entry(1, Action::Open(normal))]).unwrap();
    assert_eq!(
        normal.run.unwrap().saved(String::new()).result,
        RunResult::Normal
    );
}

fn note(step: usize, text: &str) -> Action {
    Action::Note {
        step,
        text: text.to_owned(),
    }
}

/// F11: a note pins its text to the position, by whoever took it, and
/// moves nothing; `notes` lists each with its step and `by`: one at 0 by a
/// person and one at 14 by an agent.
#[test]
fn notes_lists_each_with_its_step_and_by() {
    let (program, at_14) = after([Action::Goto { step: 14 }]).unwrap();
    let (_, opened) = claim();

    let pinned = at_14.note(By::Agent, "a3 reads the second claim".to_owned());
    let entries = vec![
        entry(1, Action::Open(opened)),
        entry(2, note(0, "starts PENDING")),
        entry(3, Action::Goto { step: 14 }),
        Entry {
            seq: 4,
            by: By::Agent,
            action: pinned.action(),
        },
    ];

    assert_eq!(pinned.action(), note(14, "a3 reads the second claim"));
    assert_eq!(
        notes(&entries).unwrap(),
        [
            Noted {
                step: 0,
                by: By::Person,
                text: "starts PENDING".to_owned(),
            },
            pinned,
        ]
    );
    let noted = fold(&program, entries).unwrap();
    assert_eq!((noted.position, noted.level), (14, Level::Outcome));
}

/// F4: the notes belong to their run: an `open` or a `run` after them
/// starts them over; a fork keeps only those at steps up to the one it
/// forks at, the steps both runs share, fork by fork; before any `open`
/// there is no run to list the notes of.
#[test]
fn notes_start_over_at_an_open_or_a_run() {
    let (_, opened) = claim();
    let noted = [
        entry(1, Action::Open(opened.clone())),
        entry(2, note(0, "first")),
        entry(3, Action::Goto { step: 5 }),
        entry(4, note(5, "fifth")),
        entry(5, Action::Goto { step: 14 }),
        entry(6, note(14, "fourteenth")),
    ];
    let steps = |entries: &[Entry]| -> Vec<usize> {
        (notes(entries).unwrap().iter())
            .map(|noted| noted.step)
            .collect()
    };

    for opener in [Action::Open(opened), fresh("hash".to_owned())] {
        let entries = [noted.clone().as_slice(), &[entry(7, opener)]].concat();
        assert_eq!(notes(&entries).unwrap(), []);
    }
    let forked = [
        noted.as_slice(),
        &[entry(7, Action::Goto { step: 11 }), entry(8, flip(11))],
    ]
    .concat();
    assert_eq!(steps(&forked), [0, 5]);
    let again = [
        forked.as_slice(),
        &[entry(9, Action::Goto { step: 3 }), entry(10, choose(1, 3))],
    ]
    .concat();
    assert_eq!(steps(&again), [0]);
    let at_its_step = [
        noted.as_slice(),
        &[entry(7, Action::Goto { step: 5 }), entry(8, flip(5))],
    ]
    .concat();
    assert_eq!(steps(&at_its_step), [0, 5]);
    assert_eq!(notes(&[]), None);
    assert_eq!(notes(&[entry(1, note(0, "hand-edited"))]), None);
}

/// F3, F7: a `choose` or `flip` journaled at a step other than the
/// position, which only a hand-edited journal holds, is refused as a
/// journal line, with its line and the advice to delete it.
#[test]
fn a_fork_journaled_off_the_position_is_refused() {
    for (fork, name, step) in [
        (flip(12), "flip", 12),
        (choose(1, 12), "choose", 12),
        (flip(10), "flip", 10),
        (choose(1, 10), "choose", 10),
    ] {
        let error = after([Action::Goto { step: 11 }, fork])
            .unwrap_err()
            .to_string();

        assert_eq!(
            error,
            format!(
                "line 3, column 1 of .mental/session.jsonl: the {name} forks the run at step \
                 {step}, where the session is at step 11; mentaldbg leaves the journal as it is: \
                 to go on, delete line 3 of .mental/session.jsonl"
            )
        );
    }
}
