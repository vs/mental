use mental_model::Delivery;

use super::*;
use crate::levels::tests::corpus;
use crate::load::{Decision, Does};
use crate::minimize::reproduce;
use crate::search::{Violation, explore};
use crate::step::tests::{
    CREATE, DELIVERED, Model, RUN, Run, SWEEP, at, claim, guarded, id, insert, is, label, node,
    pipeline, scan, upload,
};
use crate::trace::render;

/// The choices of a run that fires the choices labeled `wants`.
fn schedule(program: &Program, wants: &[&str]) -> Vec<Choice> {
    let mut run = Run::new(program);
    run.choose_all(wants);
    (run.steps.iter()).map(|step| step.choice.clone()).collect()
}

/// Each stored choice's label with its verdict, then the outcome.
fn verdicts(schedule: &[Choice], replayed: &Replayed) -> String {
    assert_eq!(
        schedule.len(),
        replayed.verdicts.len(),
        "a verdict per choice"
    );
    let mut lines: Vec<String> = (schedule.iter().zip(&replayed.verdicts))
        .map(|(choice, verdict)| format!("{}: {verdict:?}", label(choice)))
        .collect();
    lines.push(format!("outcome: {:?}", replayed.outcome));
    lines.join("\n")
}

/// The race search finds in the guarded claim, and its witness.
fn race() -> (Violation, Vec<Choice>) {
    let report = explore(&guarded(), &Bounds::acceptance());
    let [found] = <[_; 1]>::try_from(report.violations).unwrap();
    found
}

/// The full run of one job through `pipeline`.
const PIPED: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
    "deliver n:send",
    "move port:run",
    "move port:run",
    "move port:run",
];

#[test]
fn witness_matches_on_its_own_model() {
    let program = guarded();
    let (violation, witness) = race();

    let replayed = replay(&program, &witness, &Bounds::acceptance());

    assert_eq!(replayed.steps.len(), witness.len());
    assert_eq!(
        reproduce(&program, &witness, &Bounds::acceptance(), &violation),
        Ok(())
    );
}

#[test]
fn run_that_ends_normally_replays_to_all_matched() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let ran = run(&program, &[], &Bounds::acceptance());
    let stored: Vec<Choice> = (ran.steps.iter()).map(|step| step.choice.clone()).collect();

    let replayed = replay(&program, &stored, &Bounds::acceptance());

    assert_eq!(ran.outcome, Some(Outcome::Normal));
    assert_eq!(replayed.verdicts, vec![Verdict::Matched; stored.len()]);
    assert_eq!((replayed.outcome, replayed.steps), (ran.outcome, ran.steps));
}

#[test]
fn race_witness_is_infeasible_against_a_locked_claim() {
    let (_, witness) = race();

    let program = claim();

    let replayed = replay(&program, &witness, &Bounds::acceptance());

    let shown = [
        verdicts(&witness, &replayed),
        render(&program, &replayed.steps),
    ];
    insta::assert_snapshot!(shown.join("\n"), @"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Matched
    move port:run: Matched
    move port:run: Matched
    redeliver n:send: Matched
    deliver n:send: Matched
    move port:run: Matched
    move port:run: Infeasible
    move port:run: Infeasible
    move port:run: Diverged
    outcome: None
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: lock r1; read job r1 status=PENDING; pending true <- order 5, write->read 3
     7 move a2 worker run set: write r1 status=RUNNING <- order 6
     8 redeliver m2: redeliver m2 as m3
     9 deliver m3 a3 worker run: start m3 r1 <- send->receive 8
    10 move a3 worker run get: waits for r1 locked by a2 <- order 9
    11 move a2 worker run commit: commit r1 status PENDING->RUNNING; release r1; end ack <- order 7, write->write 3
    ");
}

#[test]
fn stored_value_no_longer_offered_is_infeasible() {
    let chosen_on = |delivery, then| pipeline(delivery, then).0;
    let chosen = |then| chosen_on(Delivery::AtMostOnce, then);
    let failed = [
        DELIVERED,
        &["move port:run", "data FAILED", "move port:run"],
    ]
    .concat();
    let failing = schedule(&chosen(&["RUNNING", "FAILED"]), &failed);
    let raised = [
        DELIVERED,
        &["move port:run"; 3],
        &["raise ClientError", "move port:run"],
    ]
    .concat();
    let raising = schedule(&upload(), &raised);
    let redelivered = [DELIVERED, &["redeliver n:send", "move port:run"]].concat();
    let redelivering = schedule(
        &chosen_on(Delivery::AtLeastOnce, &["RUNNING"]),
        &redelivered,
    );
    let mut timeout = upload();
    let flow = timeout.flows.get_mut(&id(RUN)).unwrap();
    let call = flow.nodes.get_mut(&at(RUN, "upload")).unwrap();
    call.raises.retain(|exception| exception.name == "Timeout");

    let values = replay(
        &chosen(&["RUNNING", "PENDING"]),
        &failing,
        &Bounds::acceptance(),
    );
    let answers = replay(&timeout, &raising, &Bounds::acceptance());
    let redeliveries = replay(&chosen(&["RUNNING"]), &redelivering, &Bounds::acceptance());
    let ending = &failing[..failing.len() - 1];
    let ended = replay(
        &chosen(&["RUNNING", "PENDING"]),
        ending,
        &Bounds::acceptance(),
    );

    insta::assert_snapshot!(verdicts(&failing, &values), @"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Matched
    move port:run: Matched
    data FAILED: Infeasible
    move port:run: Diverged
    outcome: None
    ");
    insta::assert_snapshot!(verdicts(&raising, &answers), @"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Matched
    move port:run: Matched
    move port:run: Matched
    move port:run: Matched
    raise ClientError: Infeasible
    move port:run: Diverged
    outcome: None
    ");
    insta::assert_snapshot!(verdicts(&redelivering, &redeliveries), @"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Matched
    redeliver n:send: Infeasible
    move port:run: Diverged
    outcome: None
    ");
    assert_eq!(
        (ended.verdicts.last(), ended.outcome),
        (Some(&Verdict::Infeasible), None),
        "the run goes on past a last choice that is infeasible"
    );
}

#[test]
fn choice_out_of_line_diverges() {
    let set = |then| pipeline(Delivery::AtMostOnce, then).0;
    let piped = schedule(&set(&["RUNNING"]), PIPED);

    let kind = replay(&set(&["RUNNING", "FAILED"]), &piped, &Bounds::acceptance());
    let position = replay(&set(&["RUNNING"]), &piped[1..], &Bounds::acceptance());
    let at_least_once = pipeline(Delivery::AtLeastOnce, &["RUNNING"]).0;
    let redelivered = schedule(&at_least_once, &[DELIVERED, &["redeliver n:send"]].concat());
    let undelivered = [&redelivered[..4], &redelivered[5..]].concat();
    let early = replay(&at_least_once, &undelivered, &Bounds::acceptance());

    insta::assert_snapshot!(verdicts(&piped, &kind), @"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Matched
    move port:run: Matched
    move port:run: Diverged
    move port:run: Diverged
    outcome: None
    ");
    insta::assert_snapshot!(verdicts(&piped[1..], &position), @"
    move port:create: Diverged
    move port:create: Diverged
    move port:create: Diverged
    deliver n:send: Diverged
    move port:run: Diverged
    move port:run: Diverged
    move port:run: Diverged
    outcome: None
    ");
    assert_eq!(
        early.verdicts.last(),
        Some(&Verdict::Diverged),
        "a redelivery stored before its delivery"
    );
}

#[test]
fn run_that_ends_early_diverges_after_its_end() {
    let mut model = pipeline(Delivery::AtMostOnce, &["RUNNING"]);
    let piped = schedule(&model.0, PIPED);
    model.0.wires.clear();

    let replayed = replay(&model.0, &piped, &Bounds::acceptance());

    insta::assert_snapshot!(verdicts(&piped, &replayed), @r#"
    send port:create: Matched
    move port:create: Matched
    move port:create: Matched
    move port:create: Matched
    deliver n:send: Diverged
    move port:run: Diverged
    move port:run: Diverged
    move port:run: Diverged
    outcome: Some(ModelGap(Unwired { message: MessageId { from: Activation(ActivationId { port: Id("t/api/port:create"), message: MessageId { from: Actor(Id("t/actor:client")), node: Id("t/api/port:create"), occurrence: 0, copy: 0 } }), node: Id("t/api/port:create/n:send"), occurrence: 0, copy: 0 }, port: Id("t/api/port:jobs") }))
    "#);
}

#[test]
fn run_that_goes_on_past_the_schedule_diverges_at_its_last_choice() {
    let (_, witness) = race();
    let short = &witness[..witness.len() - 1];

    let replayed = replay(&guarded(), short, &Bounds::acceptance());
    let unstarted = replay(&guarded(), &[], &Bounds::acceptance());

    assert_eq!((unstarted.verdicts, unstarted.outcome), (vec![], None));
    assert_eq!(replayed.outcome, None);
    assert_eq!(
        replayed.verdicts.split_last(),
        Some((
            &Verdict::Diverged,
            vec![Verdict::Matched; short.len() - 1].as_slice()
        ))
    );
}

#[test]
fn replay_with_nothing_enabled_ends_normally() {
    let stored = schedule(&pipeline(Delivery::AtMostOnce, &["RUNNING"]).0, PIPED);

    let empty = replay(&Model::new().0, &[], &Bounds::acceptance());
    let actorless = replay(&Model::new().0, &stored[..1], &Bounds::acceptance());

    assert_eq!(empty.outcome, Some(Outcome::Normal));
    assert_eq!(Violation::of(&Outcome::Normal), None);
    insta::assert_snapshot!(verdicts(&stored[..1], &actorless), @"
    send port:create: Diverged
    outcome: Some(Normal)
    ");
}

const MAKE: &str = "t/api/port:make";

/// `create` adds a PENDING job and `make` a RUNNING one; `sweep` scans the
/// jobs by `filters`.
fn scanning(filters: &[(&str, Decision)]) -> Program {
    let adding = |status| vec![("add", node(insert(status))), ("commit", node(Does::Flush))];
    let added = &[
        ("start", "add", None),
        ("add", "commit", None),
        ("commit", "end", None),
    ];
    Model::new()
        .actor(CREATE)
        .actor(MAKE)
        .actor(SWEEP)
        .flow(CREATE, adding("PENDING"), added)
        .flow(MAKE, adding("RUNNING"), added)
        .flow(
            SWEEP,
            vec![("stuck", node(scan(filters, false)))],
            &[("start", "stuck", None), ("stuck", "end", None)],
        )
        .0
}

#[test]
fn data_choice_for_another_row_or_filter_diverges() {
    let old = || ("t/worker/pred:old", Decision::Choose);
    let young = || ("t/worker/pred:young", Decision::Choose);
    let running = ("t/worker/pred:running", is(&["RUNNING"]));
    let sent = [
        "send port:create",
        "move port:create",
        "move port:create",
        "send port:make",
        "move port:make",
        "move port:make",
        "send port:sweep",
    ];
    let mut replays = Vec::new();
    for (from, to, decided) in [
        (
            vec![old()],
            vec![running, old()],
            &["data true", "data false", "move port:sweep"][..],
        ),
        (
            vec![old(), young()],
            vec![young(), old()],
            &["data true", "data true", "data false", "move port:sweep"],
        ),
    ] {
        let stored = schedule(&scanning(&from), &[&sent[..], decided].concat());

        let replayed = replay(&scanning(&to), &stored, &Bounds::acceptance());

        replays.push(verdicts(
            &stored[sent.len()..],
            &Replayed {
                verdicts: replayed.verdicts[sent.len()..].to_vec(),
                ..replayed
            },
        ));
    }

    insta::assert_snapshot!(replays.join("\n\n"), @"
    data true: Diverged
    data false: Matched
    move port:sweep: Matched
    outcome: Some(Normal)

    data true: Diverged
    data true: Matched
    data false: Diverged
    move port:sweep: Diverged
    outcome: None
    ");
}

#[test]
fn run_follows_its_schedule_then_the_first_offered_choice() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let delivered = schedule(&program, DELIVERED);

    let ran = run(&program, &delivered, &Bounds::acceptance());

    assert_eq!(ran.verdicts, vec![Verdict::Matched; DELIVERED.len()]);
    let labels: Vec<String> = (ran.steps.iter()).map(|step| label(&step.choice)).collect();
    assert_eq!(labels, PIPED);
    assert_eq!(ran.outcome, Some(Outcome::Normal));
}

#[test]
fn fill_skips_a_choice_not_offered_then_takes_first_offers_up_to_the_schedule_s_length() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let piped = schedule(&program, PIPED);
    let undelivered = [&piped[..4], &piped[5..6]].concat();

    let filled = fill(&program, &undelivered, &Bounds::acceptance());

    assert_eq!(filled, (piped[..5].to_vec(), None));
}

#[test]
fn run_depth_cap_at_below_and_above_its_value() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let full = run(&program, &[], &Bounds::acceptance());
    let depth = u32::try_from(full.steps.len()).unwrap();
    let exceeded = Outcome::BoundExceeded { cap: Cap::Depth };

    for (cap, outcome) in [
        (depth - 1, &exceeded),
        (depth, &Outcome::Normal),
        (depth + 1, &Outcome::Normal),
    ] {
        let bounds = Bounds {
            max_depth: cap,
            ..Bounds::acceptance()
        };

        let ran = run(&program, &[], &bounds);

        assert_eq!(ran.outcome.as_ref(), Some(outcome), "max depth {cap}");
        assert!(ran.steps.len() <= cap as usize);
    }
    let piped = schedule(&program, PIPED);
    let shallow = Bounds {
        max_depth: 5,
        ..Bounds::acceptance()
    };
    let stopped = [Verdict::Matched; 5]
        .into_iter()
        .chain([Verdict::Diverged; 3]);
    for followed in [
        run(&program, &piped, &shallow),
        replay(&program, &piped, &shallow),
    ] {
        assert_eq!(followed.verdicts, stopped.clone().collect::<Vec<_>>());
        assert_eq!(followed.outcome.as_ref(), Some(&exceeded));
        assert_eq!(followed.steps.len(), 5);
    }
    assert_eq!(Violation::of(&exceeded), None);
}

#[test]
fn run_configuration_cap_at_below_and_above_its_value() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let full = run(&program, &[], &Bounds::acceptance());
    let configurations = 1 + full.steps.len() as u64;
    let exceeded = Outcome::BoundExceeded {
        cap: Cap::Configurations,
    };

    for (cap, outcome) in [
        (configurations - 1, &exceeded),
        (configurations, &Outcome::Normal),
        (configurations + 1, &Outcome::Normal),
        (0, &exceeded),
    ] {
        let bounds = Bounds {
            max_configurations: cap,
            ..Bounds::acceptance()
        };

        let ran = run(&program, &[], &bounds);

        assert_eq!(
            ran.outcome.as_ref(),
            Some(outcome),
            "max configurations {cap}"
        );
        assert!(ran.steps.len() as u64 <= cap);
    }
    assert_eq!(Violation::of(&exceeded), None);
}

/// A run passes the initial configuration and one after each step, but
/// none after a step that ends it: at the configurations cap, the one the
/// cap refuses; in a zero-time cycle, the one it comes back to.
#[test]
fn run_passes_no_configuration_after_the_step_that_ends_it() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let full = run(&program, &[], &Bounds::acceptance());
    assert_eq!(full.outcome, Some(Outcome::Normal));
    assert_eq!(full.configs.len(), full.steps.len() + 1);
    assert_eq!(full.configs[0], initial(&program));
    let bounds = Bounds {
        max_configurations: full.steps.len() as u64,
        ..Bounds::acceptance()
    };

    let capped = run(&program, &[], &bounds);

    let exceeded = Outcome::BoundExceeded {
        cap: Cap::Configurations,
    };
    assert_eq!(capped.outcome, Some(exceeded));
    assert_eq!(capped.steps, full.steps);
    assert_eq!(capped.configs, full.configs[..full.steps.len()]);

    let (_, program, bounds) = (corpus().into_iter())
        .find(|(model, _, _)| model == "bug/zero-time-cycle")
        .expect("the corpus has the zero-time-cycle model");
    let [(_, witness)] = explore(&program, &bounds).violations.try_into().unwrap();

    let cycled = run(&program, &witness, &bounds);

    assert_eq!(cycled.outcome, Some(Outcome::ZeroTimeCycle));
    assert_eq!(cycled.configs.len(), cycled.steps.len());
    let (last, before) = (cycled.steps.last().unwrap(), cycled.configs.last().unwrap());
    let Fired::Next(back, _) = fire(&program, before, &last.choice) else {
        unreachable!("a zero-time cycle's last step goes on, into a configuration it passed");
    };
    assert!(cycled.configs.contains(&back));
}
