use mental_model::{Definition, Delivery, TransitionFrom, Written};
use proptest::prelude::*;
use proptest::sample::Index;

use super::*;
use crate::load::load;
use crate::load::tests::report_jobs;
use crate::replay::fill;
use crate::search::tests::{generated, part, small_bounds, tiny, tiny_models, transitions};
use crate::search::{Mode, OutcomeKind, explore, offered};
use crate::step::tests::{DELIVERED, Run, STATUS, id, member, pipeline};
use crate::step::{Cap, Fired, fire, initial, is_preemption};

/// `create` adds a PENDING job and sends it at least once to `run`, which
/// reads it and sets it RUNNING or DONE: the machine allows neither from
/// RUNNING, nor DONE from PENDING.
fn finishing() -> Program {
    pipeline(Delivery::AtLeastOnce, &["RUNNING", "DONE"]).0
}

/// The run that sets the job RUNNING and, from a redelivery, DONE.
const FINISHED: &[&str] = &[
    "redeliver n:send",
    "move port:run",
    "data RUNNING",
    "move port:run",
    "move port:run",
    "deliver n:send",
    "move port:run",
    "data DONE",
    "move port:run",
    "move port:run",
];

/// The choices of a run that fires the choices labeled `wants`.
fn schedule(program: &Program, wants: &[&[&str]]) -> Vec<Choice> {
    let mut run = Run::new(program);
    run.choose_all(&wants.concat());
    (run.steps.iter()).map(|step| step.choice.clone()).collect()
}

/// An illegal write of DONE by `run`'s write, `from` a status.
fn done_from(from: &str) -> Violation {
    Violation {
        kind: OutcomeKind::IllegalWrite,
        var: Some(id(STATUS)),
        from: Some(TransitionFrom::Value(member(from))),
        to: Some(member("DONE")),
        by: Some(id("t/unit:t/effect:set-status")),
    }
}

#[test]
fn witness_cannot_shrink_into_another_violation() {
    let program = finishing();
    let bounds = Bounds::acceptance();
    let witness = schedule(&program, &[DELIVERED, FINISHED]);
    let first_commit = DELIVERED.len() + 4;
    let uncommitted = [&witness[..first_commit], &witness[first_commit + 1..]].concat();

    let (_, shrunk) = fill(&program, &uncommitted, &bounds);
    let minimized = minimize(&program, &witness, &done_from("RUNNING"), &bounds).unwrap();

    assert_eq!(
        shrunk.as_ref().and_then(Violation::of),
        Some(done_from("PENDING")),
        "without the first commit, the redelivery writes DONE from PENDING"
    );
    assert_eq!(minimized, witness);
    reproduce(&program, &minimized, &bounds, &done_from("RUNNING")).unwrap();
}

/// The clock's requeue run, which touches no row while the store is empty.
const REQUEUED: &[&str] = &[
    "send port:requeue-stuck",
    "move port:requeue-stuck",
    "deliver n:task-app-tasks-requeue-stuck",
    "move port:requeue-stuck",
    "move port:requeue-stuck",
];

#[test]
fn unrelated_run_before_the_claim_race_is_deleted() {
    let program = load(&report_jobs()).unwrap();
    let bounds = Bounds::acceptance();
    let unclocked = Bounds {
        schedule_firings: 0,
        retries: 0,
        max_rounds: 0,
        ..bounds.clone()
    };
    let running = TransitionFrom::Value(Written::Member(Definition {
        module: "app.models".to_owned(),
        name: "ReportStatus.RUNNING".to_owned(),
    }));
    let report = explore(&program, &unclocked);
    let Some((race, claimed)) = (report.violations.into_iter())
        .find(|(violation, _)| violation.from.as_ref() == Some(&running))
    else {
        unreachable!("search finds the claim race");
    };
    let requeued = schedule(&program, &[REQUEUED]);
    let witness = [requeued.as_slice(), &claimed].concat();

    let minimized = minimize(&program, &witness, &race, &bounds).unwrap();

    assert!(
        !requeued.iter().any(|choice| minimized.contains(choice)),
        "{minimized:?}"
    );
    assert_eq!(preemptions(&program, &minimized), 1);
    assert_eq!(reproduce(&program, &minimized, &bounds, &race), Ok(()));
}

/// The preemptions of a run that fires `schedule`.
fn preemptions(program: &Program, schedule: &[Choice]) -> usize {
    let mut config = initial(program);
    let mut preemptions = 0;
    for choice in schedule {
        preemptions += usize::from(is_preemption(&config, choice));
        if let Fired::Next(next, _) = fire(program, &config, choice) {
            config = next;
        }
    }
    preemptions
}

#[test]
fn round_cap_at_below_and_above_what_the_witness_needs() {
    // The second redelivery is never delivered: round 1 deletes it, and
    // round 2 deletes nothing.
    let program = finishing();
    let bounds = Bounds {
        duplicates: 2,
        ..Bounds::acceptance()
    };
    let redelivered = schedule(&program, &[DELIVERED, &FINISHED[..1], FINISHED]);
    let witness = schedule(&program, &[DELIVERED, FINISHED]);
    let violation = done_from("RUNNING");

    for (rounds, minimized) in [
        (
            0,
            Err(MinimizeError::Exceeded {
                best: redelivered.clone(),
            }),
        ),
        (
            1,
            Err(MinimizeError::Exceeded {
                best: witness.clone(),
            }),
        ),
        (2, Ok(witness.clone())),
        (3, Ok(witness.clone())),
    ] {
        let capped = Bounds {
            max_rounds: rounds,
            ..bounds.clone()
        };

        let result = minimize(&program, &redelivered, &violation, &capped);

        assert_eq!(result, minimized, "max rounds {rounds}");
    }
    let exceeded = MinimizeError::Exceeded { best: witness };
    assert_eq!(
        exceeded.to_string(),
        "the minimizer reached its round cap before the witness stopped shrinking; it kept the \
         shortest witness found, of 15 choices: raise the cap with --max-rounds"
    );
    assert_eq!(Cap::Minimize.flag(), "--max-rounds");
}

#[test]
fn schedule_that_does_not_replay_to_its_violation_is_not_reproduced() {
    let program = finishing();
    let bounds = Bounds::acceptance();
    let witness = schedule(&program, &[DELIVERED, FINISHED]);
    let unfinished = &witness[..witness.len() - 1];

    let short = minimize(&program, unfinished, &done_from("RUNNING"), &bounds);
    let other = minimize(&program, &witness, &done_from("PENDING"), &bounds);

    let Err(error) = short else {
        unreachable!("an unfinished witness reproduces nothing: {short:?}");
    };
    let MinimizeError::NotReproduced {
        verdicts, outcome, ..
    } = &error
    else {
        unreachable!("not reproduced, not {error:?}");
    };
    let mut matched = vec![Verdict::Matched; unfinished.len() - 1];
    matched.push(Verdict::Diverged);
    assert_eq!((verdicts, outcome), (&matched, &None));
    assert!(
        (error.to_string()).starts_with(&format!(
            "the witness does not replay to {}: {} of {} choices matched and the run goes on \
             past its schedule; ",
            done_from("RUNNING"),
            unfinished.len() - 1,
            unfinished.len()
        )),
        "{error}"
    );
    assert!(
        error.to_string().ends_with(
            "; the minimizer takes only a schedule that replays to its violation: replay it to \
             see where it diverges, and report a witness search found as a mentalvm bug"
        ),
        "{error}"
    );
    assert!(
        matches!(
            &other,
            Err(MinimizeError::NotReproduced {
                outcome: Some(_),
                ..
            })
        ),
        "a witness of another violation: {other:?}"
    );
}

/// The choices of a run that takes the offered choice each of `picks`
/// points at, and how it ended; `None` when it has not.
fn walk(program: &Program, bounds: &Bounds, picks: &[Index]) -> (Vec<Choice>, Option<Outcome>) {
    let mut config = initial(program);
    let mut choices = Vec::new();
    for pick in picks {
        let offers = offered(program, bounds, &config, Mode::Search);
        if offers.is_empty() {
            break;
        }
        let choice = pick.get(&offers).clone();
        choices.push(choice.clone());
        match fire(program, &config, &choice) {
            Fired::Next(next, _) => config = next,
            Fired::End(outcome, _) => return (choices, Some(outcome)),
        }
    }
    (choices, None)
}

/// Checks that `minimized` replays to `violation`, is no longer than
/// `input` and minimizes to itself.
fn assert_minimal(
    program: &Program,
    bounds: &Bounds,
    violation: &Violation,
    input: &[Choice],
    minimized: &[Choice],
) -> Result<(), TestCaseError> {
    prop_assert_eq!(reproduce(program, minimized, bounds, violation), Ok(()));
    prop_assert!(minimized.len() <= input.len());
    let again = minimize(program, minimized, violation, bounds);
    prop_assert_eq!(again.as_deref(), Ok(minimized));
    Ok(())
}

/// Minimizes every witness search finds, as search found it, and the
/// witness of a run that takes the offered choices `picks` points at,
/// when it ends in a violation, and checks each result.
fn assert_minimized(
    program: &Program,
    bounds: &Bounds,
    picks: &[Index],
) -> Result<(), TestCaseError> {
    let unminimized = Bounds {
        max_rounds: 0,
        ..bounds.clone()
    };
    let mut witnesses = explore(program, &unminimized).violations;
    let (walked, outcome) = walk(program, bounds, picks);
    witnesses.extend(
        outcome
            .as_ref()
            .and_then(Violation::of)
            .map(|violation| (violation, walked)),
    );

    for (violation, witness) in &witnesses {
        let minimized = minimize(program, witness, violation, bounds);
        let Ok(minimized) = minimized else {
            return Err(TestCaseError::fail(format!("{minimized:?}")));
        };
        assert_minimal(program, bounds, violation, witness, &minimized)?;
    }
    Ok(())
}

fn picks() -> impl Strategy<Value = Vec<Index>> {
    proptest::collection::vec(any::<Index>(), 0..48)
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn minimized_witness_ends_in_its_violation_and_is_a_fixpoint_on_the_tiny_models(
        (model, bounds) in tiny_models(),
        picks in picks(),
    ) {
        assert_minimized(&tiny(model), &bounds, &picks)?;
    }

    #[test]
    fn minimized_witness_ends_in_its_violation_and_is_a_fixpoint_on_generated_models(
        parts in proptest::collection::vec(part(), 1..=4),
        machine in transitions(),
        delivery in prop_oneof![Just(Delivery::AtMostOnce), Just(Delivery::AtLeastOnce)],
        bounds in small_bounds(1),
        picks in picks(),
    ) {
        assert_minimized(&generated(&parts, &machine, delivery), &bounds, &picks)?;
    }
}
