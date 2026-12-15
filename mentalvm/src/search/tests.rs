#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use mental_model::{Delivery, EdgeWhen, TransitionFrom};
use proptest::prelude::*;

use super::*;
use crate::levels::tests::corpus;
use crate::load::{ActorKind, Decision, Does};
use crate::minimize::reproduce;
use crate::step::tests::{
    ASK, CREATE, JOBS, Model, RUN, Run, STATUS, asking, at, claim, claim_then_upload, condition,
    crossing, guarded, id, insert, is, label, last, locking, member, node, pipeline, read, scan,
    send, short, sweep, upload, write,
};
use crate::step::{
    ActivationId, Fired, Gap, MessageId, Outcome, Sched, Sender, fire, initial, is_preemption,
};
use crate::trace::{Event, Step};

/// A violation as a test reads it: its kind, then the last segment of
/// each field it has.
fn named(violation: &Violation) -> String {
    let Violation {
        kind,
        var,
        from,
        to,
        by,
    } = violation;
    let from = from.as_ref().map(|from| match from {
        TransitionFrom::None => "none",
        TransitionFrom::Any => "any",
        TransitionFrom::Value(value) => short(value),
    });
    let words = [
        Some(format!("{kind:?}")),
        var.as_ref().map(|var| last(var).to_owned()),
        from.map(str::to_owned),
        to.as_ref().map(|to| short(to).to_owned()),
        by.as_ref().map(|by| last(by).to_owned()),
    ];
    words.into_iter().flatten().collect::<Vec<_>>().join(" ")
}

fn found(report: &Report) -> Vec<String> {
    (report.violations.iter())
        .map(|(violation, _)| named(violation))
        .collect()
}

/// The labels of the witness of the report's only violation.
fn witness(report: &Report) -> Vec<String> {
    let [(_, witness)] = report.violations.as_slice() else {
        unreachable!("one violation, not {:?}", found(report));
    };
    witness.iter().map(label).collect()
}

/// Checks each witness by replay (V21), and that the bounds offer each of
/// its choices.
fn assert_witnesses(program: &Program, report: &Report) {
    for (violation, witness) in &report.violations {
        assert_eq!(
            reproduce(program, witness, &report.bounds, violation),
            Ok(())
        );
        let mut config = initial(program);
        for choice in witness {
            assert!(offered(program, &report.bounds, &config).contains(choice));
            if let Fired::Next(next, _) = fire(program, &config, choice) {
                config = next;
            }
        }
    }
}

/// The bound of `bounds` a test names.
fn bound<'a>(bounds: &'a mut Bounds, name: &str) -> &'a mut u32 {
    match name {
        "requests" => &mut bounds.requests,
        "commands" => &mut bounds.commands,
        "schedule firings" => &mut bounds.schedule_firings,
        "activations per port" => &mut bounds.activations_per_port,
        "duplicates" => &mut bounds.duplicates,
        "preemptions" => &mut bounds.preemptions,
        "turns" => &mut bounds.turns,
        "retries" => &mut bounds.retries,
        _ => unreachable!("no bound `{name}`"),
    }
}

/// The acceptance bounds but for the one `name`s, set to `value`.
fn with(name: &str, value: u32) -> Bounds {
    let mut bounds = Bounds::acceptance();
    *bound(&mut bounds, name) = value;
    bounds
}

const ADD: &str = "t/cli/port:add";
const MARK: &str = "t/api/port:mark";

/// `add` inserts a PENDING job.
fn adding(model: Model, kind: ActorKind) -> Model {
    model.driver(kind, ADD).flow(
        ADD,
        vec![
            ("add", node(insert("PENDING"))),
            ("commit", node(Does::Flush)),
        ],
        &[
            ("start", "add", None),
            ("add", "commit", None),
            ("commit", "end", None),
        ],
    )
}

/// `mark` scans for jobs by `filters` and sets each it holds RUNNING, then,
/// when it `adds`, inserts a PENDING job, and commits.
fn marking(model: Model, kind: ActorKind, filters: &[(&str, Decision)], adds: bool) -> Model {
    let each = Does::Loop {
        per_row: true,
        turns: None,
        forget: BTreeSet::new(),
    };
    let mut nodes = vec![
        ("get", node(scan(filters, false))),
        ("each", node(each)),
        ("set", node(write(&["RUNNING"]))),
        ("commit", node(Does::Flush)),
    ];
    let mut edges = vec![
        ("start", "get", None),
        ("get", "each", None),
        ("each", "set", Some(EdgeWhen::Iterate)),
        ("set", "each", None),
        ("commit", "end", None),
    ];
    if adds {
        nodes.push(("add", node(insert("PENDING"))));
        edges.extend([
            ("each", "add", Some(EdgeWhen::Done)),
            ("add", "commit", None),
        ]);
    } else {
        edges.push(("each", "commit", Some(EdgeWhen::Done)));
    }
    model.driver(kind, MARK).flow(MARK, nodes, &edges)
}

const INSERT_ONLY: &[(TransitionFrom, &str)] = &[(TransitionFrom::None, "PENDING")];

/// The status machine of a job that is claimed once.
fn claimed_once() -> [(TransitionFrom, &'static str); 2] {
    [
        (TransitionFrom::None, "PENDING"),
        (TransitionFrom::Value(member("PENDING")), "RUNNING"),
    ]
}

const LOST: &str = "IllegalWrite var:status RUNNING RUNNING effect:set-status";

#[test]
fn budgets_in_the_key_keep_a_violation() {
    // DFS first reaches `add`'s run after `mark` ran on no job, with the one
    // request used; only the same run reached with it unused can send
    // `mark` again to find the job.
    let model = adding(Model::new(), ActorKind::Operator);
    let program = marking(model, ActorKind::Client, &[], false)
        .machine(INSERT_ONLY)
        .0;
    let bounds = Bounds {
        commands: 1,
        ..Bounds::acceptance()
    };

    let report = explore(&program, &bounds);

    assert_eq!(
        found(&report),
        ["IllegalWrite var:status PENDING RUNNING effect:set-status"]
    );
    insta::assert_debug_snapshot!(witness(&report), @r#"
    [
        "send port:mark",
        "send port:add",
        "move port:add",
        "move port:add",
        "move port:mark",
        "move port:mark",
        "move port:mark",
    ]
    "#);
    assert_witnesses(&program, &report);
}

#[test]
fn zero_time_cycle_on_the_current_path() {
    // A loop whose predicate is chosen false leaves by `done` back to
    // itself, where it asks for the predicate again: the step stops at
    // that choice, so only search sees the configuration come back.
    let mut program = asking();
    let flow = program.flows.get_mut(&id(ASK)).unwrap();
    let out = flow.edges.get_mut(&Some(at(ASK, "loop"))).unwrap();
    let done = out
        .iter_mut()
        .find(|(when, _)| *when == Some(EdgeWhen::Done));
    done.unwrap().1 = Some(at(ASK, "loop"));

    let report = explore(&program, &Bounds::acceptance());

    assert_eq!(found(&report), ["ZeroTimeCycle"]);
    insta::assert_debug_snapshot!(witness(&report), @r#"
    [
        "send port:ask",
        "data true",
        "data false",
    ]
    "#);
    assert_witnesses(&program, &report);
    assert_eq!(report.exceeded, None);
}

/// F2: a prefix whose last choice comes back to a configuration it passed
/// ends the run in a zero-time cycle, as replay ends it: `explore_from`
/// reports the prefix as its witness and explores nothing.
#[test]
fn explore_from_a_prefix_that_closes_a_zero_time_cycle_explores_nothing() {
    let (_, program, bounds) = (corpus().into_iter())
        .find(|(model, _, _)| model == "bug/zero-time-cycle")
        .expect("the corpus has the zero-time-cycle model");
    let [(cycle, witness)] = explore(&program, &bounds).violations.try_into().unwrap();
    assert_eq!(cycle.kind, OutcomeKind::ZeroTimeCycle);

    let report = explore_from(&program, &bounds, &witness);

    assert_eq!(report.violations, [(cycle, witness)]);
    assert_eq!(report.counts, Counts::default());
}

/// `asking`, with the loop's `done` edge into `inner`, now a loop of its
/// own whose `done` edge goes back: each loop's turns predicate, chosen
/// false, leaves for the other, so the configuration comes back two
/// choices later.
fn two_loops() -> Program {
    let mut program = asking();
    let flow = program.flows.get_mut(&id(ASK)).unwrap();
    flow.nodes.get_mut(&at(ASK, "inner")).unwrap().does = Does::Loop {
        per_row: false,
        turns: Some(id("t/api/pred:turns2")),
        forget: BTreeSet::new(),
    };
    let out = flow.edges.get_mut(&Some(at(ASK, "loop"))).unwrap();
    let done = out
        .iter_mut()
        .find(|(when, _)| *when == Some(EdgeWhen::Done));
    done.unwrap().1 = Some(at(ASK, "inner"));
    flow.edges.insert(
        Some(at(ASK, "inner")),
        vec![
            (Some(EdgeWhen::Iterate), None),
            (Some(EdgeWhen::Done), Some(at(ASK, "loop"))),
        ],
    );
    program
}

/// F2: the prefix's configurations are on the path: from a prefix one
/// choice short of a two-choice zero-time cycle, the choice back into a
/// configuration the prefix passed closes the cycle.
#[test]
fn explore_from_finds_a_cycle_back_into_the_prefix() {
    let program = two_loops();
    let bounds = Bounds::acceptance();
    let report = explore(&program, &bounds);
    assert_eq!(found(&report), ["ZeroTimeCycle"]);
    let cycle = witness(&report);
    assert_eq!(
        cycle,
        ["send port:ask", "data true", "data false", "data false"]
    );
    let [(_, schedule)] = report.violations.as_slice() else {
        unreachable!("one violation");
    };

    let from = explore_from(&program, &bounds, &schedule[..3]);

    assert_eq!(found(&from), ["ZeroTimeCycle"]);
    assert_eq!(witness(&from), cycle);
}

const REPORT: &str = "t/api/port:report";

/// `create` adds a PENDING job, then turns `while True`: it reads the job
/// and, while there is `more`, sets it RUNNING and commits; else it breaks
/// and sends the report through a port no wire leaves.
fn paging() -> Program {
    let pages = Does::Loop {
        per_row: false,
        turns: None,
        forget: BTreeSet::from([id("t/api/pred:more")]),
    };
    Model::new()
        .actor(CREATE)
        .machine(&claimed_once())
        .flow(
            CREATE,
            vec![
                ("add", node(insert("PENDING"))),
                ("commit", node(Does::Flush)),
                ("pages", node(pages)),
                ("get", node(read(false))),
                ("more", node(condition("t/api/pred:more", Decision::Choose))),
                ("set", node(write(&["RUNNING"]))),
                ("save", node(Does::Flush)),
                ("stop", node(Does::Exit)),
                ("report", node(send(REPORT))),
            ],
            &[
                ("start", "add", None),
                ("add", "commit", None),
                ("commit", "pages", None),
                ("pages", "get", Some(EdgeWhen::Iterate)),
                ("get", "more", None),
                ("more", "set", Some(EdgeWhen::True)),
                ("more", "stop", Some(EdgeWhen::False)),
                ("set", "save", None),
                ("save", "pages", None),
                ("stop", "report", None),
                ("report", "end", None),
            ],
        )
        .0
}

#[test]
fn search_bound_offers_only_the_loops_exit_at_the_turn_bound() {
    let program = paging();
    let unwired = "ModelGap port:report";

    for (turns, want) in [(0, vec![]), (1, vec![unwired]), (2, vec![unwired, LOST])] {
        let report = explore(&program, &with("turns", turns));

        assert_eq!(found(&report), want, "{turns} turns");
        assert_eq!(report.exceeded, None);
        assert_witnesses(&program, &report);
    }
}

#[test]
fn depth_cap_at_below_and_above_its_value() {
    let program = guarded();
    let full = explore(&program, &Bounds::acceptance());
    let depth = full.counts.max_depth;
    assert_eq!(full.exceeded, None);

    for (cap, exceeded) in [
        (depth - 1, Some(Cap::Depth)),
        (depth, None),
        (depth + 1, None),
    ] {
        let bounds = Bounds {
            max_depth: cap,
            ..Bounds::acceptance()
        };
        let report = explore(&program, &bounds);

        assert_eq!(report.exceeded, exceeded, "max depth {cap}");
        assert!(report.counts.max_depth <= cap);
        assert_witnesses(&program, &report);
    }
    assert_eq!(Cap::Depth.flag(), "--max-depth");
}

#[test]
fn configuration_cap_at_below_and_above_its_value() {
    let program = guarded();
    let full = explore(&program, &Bounds::acceptance());
    let configurations = full.counts.configurations;

    for (cap, exceeded) in [
        (configurations - 1, Some(Cap::Configurations)),
        (configurations, None),
        (configurations + 1, None),
        (0, Some(Cap::Configurations)),
    ] {
        let bounds = Bounds {
            max_configurations: cap,
            ..Bounds::acceptance()
        };
        let report = explore(&program, &bounds);

        assert_eq!(report.exceeded, exceeded, "max configurations {cap}");
        assert!(report.counts.configurations <= cap);
        assert_witnesses(&program, &report);
    }
    assert_eq!(Cap::Configurations.flag(), "--max-configurations");
}

#[test]
fn minimizer_round_cap_marks_the_report_exceeded_after_search_s_caps() {
    let program = guarded();
    let full = explore(&program, &Bounds::acceptance());
    let unminimized = Bounds {
        max_rounds: 0,
        ..Bounds::acceptance()
    };
    let cut = Bounds {
        max_configurations: full.counts.configurations - 1,
        ..unminimized.clone()
    };

    let capped = explore(&program, &unminimized);
    let both = explore(&program, &cut);

    assert_eq!(capped.exceeded, Some(Cap::Minimize));
    assert_eq!((capped.counts, found(&capped)), (full.counts, found(&full)));
    assert_witnesses(&program, &capped);
    assert_eq!(found(&both), [LOST]);
    assert_eq!(both.exceeded, Some(Cap::Configurations));
}

#[test]
fn non_preempting_choice_is_tried_first() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let bounds = with("requests", 2);
    let create = |occurrence| ActivationId {
        port: id(CREATE),
        message: MessageId {
            from: Sender::Actor(id("t/actor:client")),
            node: id(CREATE),
            occurrence,
            copy: 0,
        },
    };
    let mut config = initial(&program);
    let send = enabled(&program, &config)[0].clone();
    for choice in [send.clone(), send, Choice::Sched(Sched::Move(create(1)))] {
        let Fired::Next(next, _) = fire(&program, &config, &choice) else {
            unreachable!("the run ended");
        };
        config = next;
    }
    let marked = |choices: Vec<Choice>| -> Vec<String> {
        (choices.iter())
            .map(|choice| match choice {
                Choice::Sched(Sched::Move(activation)) => {
                    format!("move {}", activation.message.occurrence)
                }
                _ => label(choice),
            } + if is_preemption(&config, choice) { " preempts" } else { "" })
            .collect()
    };

    assert_eq!(
        marked(enabled(&program, &config)),
        ["move 0 preempts", "move 1", "send port:create"]
    );
    assert_eq!(
        marked(offered(&program, &bounds, &config)),
        ["move 1", "move 0 preempts"]
    );
    assert_eq!(
        marked(offered(&program, &with("preemptions", 0), &config)),
        ["move 1"]
    );
}

/// The labels of what `offered_in` gives in `mode`, with two requests, once
/// [`pipeline`]'s run has made the choices `chosen`.
fn offered_after(chosen: &[&str], mode: Mode) -> Vec<String> {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(chosen);
    let offers = offered_in(&program, &with("requests", 2), &run.config, mode);
    offers.iter().map(label).collect()
}

/// The client has sent; its request's activation runs.
const CREATING: &[&str] = &["send port:create"];
/// The request's activation has ended, its job's message queued.
const QUEUED: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
];
/// The job's message is delivered; its activation runs.
const RUNNING: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
    "deliver n:send",
];
/// The job's activation has ended: the client's goal is at rest.
const AT_REST: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
    "deliver n:send",
    "move port:run",
    "move port:run",
    "move port:run",
];

/// F17: in check mode, no actor sends while an activation runs or a
/// message waits.
#[test]
fn check_mode_offers_no_send_while_a_goal_is_live() {
    let creating = offered_after(CREATING, Mode::Check);
    let queued = offered_after(QUEUED, Mode::Check);
    let running = offered_after(RUNNING, Mode::Check);

    assert_eq!(creating, ["move port:create"]);
    assert_eq!(queued, ["deliver n:send"]);
    assert_eq!(running, ["move port:run"]);
}

/// F17: in check mode, an actor sends at the start and once every goal is
/// at rest.
#[test]
fn check_mode_offers_a_send_when_every_goal_is_at_rest() {
    let first = offered_after(&[], Mode::Check);
    let second = offered_after(AT_REST, Mode::Check);

    assert_eq!(first, ["send port:create"]);
    assert_eq!(second, ["send port:create"]);
}

/// F17: the map check drops a turn past the bound before it checks the
/// step: paging commits its job RUNNING only on the step that turns its
/// loop again, so under one turn no run reaches the RUNNING outcome, and
/// under two one does. The ladder gets that outcome's class and a behavior
/// for paging's port, where the run check looks up a write's moves.
#[test]
fn check_mode_drops_a_turn_past_the_bound_before_it_checks_the_step() {
    let mut program = paging();
    let running: mental_model::StepClass = serde_json::from_value(serde_json::json!({
        "id": "t/level:outcome/class:status-running",
        "on": {"outcome": {"var": STATUS, "state": {"member": {"module": "app", "name": "Status.RUNNING"}}}},
        "children": ["t/level:goal/class:client-create"],
    }))
    .unwrap();
    let behavior = serde_json::from_value(serde_json::json!({
        "id": "t/api/beh:create",
        "port": CREATE,
        "nodes": [{"id": at(CREATE, "add"), "kind": "flush", "effect": "t/unit:t/effect:add-job"}],
        "edges": [{"from": null, "to": at(CREATE, "add")}, {"from": at(CREATE, "add"), "to": null}],
    }))
    .unwrap();
    let class = running.id.clone();
    program.ladder.classes.push(running);
    (program.ladder.flows).insert(id(CREATE), (behavior, Vec::new()));

    let reached = |turns| walk(&program, &with("turns", turns), Mode::Check).reached;

    assert!(!reached(1).contains(&class));
    assert!(reached(2).contains(&class));
}

/// F17: the sequential bounds let the client send once: at rest after its
/// first request, it is offered nothing more.
#[test]
fn sequential_bounds_offer_one_request() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(AT_REST);

    let offers = offered_in(
        &program,
        &Bounds::sequential(10, 10),
        &run.config,
        Mode::Check,
    );

    assert_eq!(offers, []);
}

/// Search sends whenever its bounds allow, a goal live or not.
#[test]
fn search_mode_offers_the_send_while_a_goal_is_live() {
    let creating = offered_after(CREATING, Mode::Search);
    let queued = offered_after(QUEUED, Mode::Search);

    assert_eq!(creating, ["move port:create", "send port:create"]);
    assert_eq!(queued, ["deliver n:send", "send port:create"]);
}

/// F17: the map check leaves violations to search: paging's model gap is
/// search's, and a check-mode walk reports none. Paging's machine is taken
/// out, as a test model has no ladder to run-check a transition against.
#[test]
fn check_mode_reports_no_violation() {
    let mut program = paging();
    program.legal.clear();
    let bounds = with("turns", 1);

    let searched = walk(&program, &bounds, Mode::Search).report;
    let checked = walk(&program, &bounds, Mode::Check).report;

    assert_eq!(found(&searched), ["ModelGap port:report"]);
    assert_eq!(found(&checked), Vec::<String>::new());
}

/// `mark` inserts a job after setting every job RUNNING, so its second run
/// finds the first's job and makes an illegal write.
fn twice(kind: ActorKind) -> Program {
    marking(Model::new(), kind, &[], true)
        .machine(INSERT_ONLY)
        .0
}

#[test]
fn each_actor_kind_s_sends_count_against_its_own_bound() {
    let illegal = "IllegalWrite var:status PENDING RUNNING effect:set-status";
    for (kind, name) in [
        (ActorKind::Client, "requests"),
        (ActorKind::Operator, "commands"),
        (ActorKind::Clock, "schedule firings"),
    ] {
        let program = twice(kind);
        for sends in 1..=3 {
            let mut bounds = Bounds {
                requests: 0,
                commands: 0,
                schedule_firings: 0,
                ..Bounds::acceptance()
            };
            *bound(&mut bounds, name) = sends;
            let report = explore(&program, &bounds);

            let want: &[&str] = if sends >= 2 { &[illegal] } else { &[] };
            assert_eq!(found(&report), want, "{name} {sends}");
            assert_witnesses(&program, &report);
        }
    }
}

/// `mark` sets every PENDING job RUNNING; two runs at once both find the
/// job `add` inserted.
fn sweeping() -> Program {
    let model = adding(Model::new(), ActorKind::Operator);
    let pending = [("t/api/pred:pending", is(&["PENDING"]))];
    marking(model, ActorKind::Client, &pending, false)
        .machine(&claimed_once())
        .0
}

#[test]
fn race_bounds_at_below_and_above_what_the_race_needs() {
    let sweep_bounds = |name: &str, value| Bounds {
        commands: 1,
        requests: 2,
        ..with(name, value)
    };
    for (program, name, need, bounds) in [
        (guarded(), "duplicates", 1, with as fn(&str, u32) -> Bounds),
        (guarded(), "preemptions", 1, with),
        (guarded(), "activations per port", 2, with),
        (sweeping(), "activations per port", 2, sweep_bounds),
        (sweeping(), "preemptions", 1, sweep_bounds),
    ] {
        for value in [need - 1, need, need + 1] {
            let report = explore(&program, &bounds(name, value));

            let want: &[&str] = if value >= need { &[LOST] } else { &[] };
            assert_eq!(found(&report), want, "{name} {value}");
            assert_witnesses(&program, &report);
        }
    }
}

const AGAIN: &str = "t/worker/port:again";

/// `run` sets its job RUNNING, commits and sends it to itself again.
fn retrying() -> Program {
    let mut model = pipeline(Delivery::AtMostOnce, &["RUNNING"]);
    model = model.wire(AGAIN, RUN, Delivery::AtMostOnce).flow(
        RUN,
        vec![
            ("get", node(read(false))),
            ("set", node(write(&["RUNNING"]))),
            ("commit", node(Does::Flush)),
            ("again", node(send(AGAIN))),
        ],
        &[
            ("start", "get", None),
            ("get", "set", None),
            ("set", "commit", None),
            ("commit", "again", None),
            ("again", "end", None),
        ],
    );
    model.machine(&claimed_once()).0
}

#[test]
fn retry_bound_at_below_and_above_what_the_retry_needs() {
    let program = retrying();

    for retries in 0..=2 {
        let report = explore(&program, &with("retries", retries));

        let want: &[&str] = if retries >= 1 { &[LOST] } else { &[] };
        assert_eq!(found(&report), want, "{retries} retries");
        assert_witnesses(&program, &report);
    }
}

#[test]
fn violation_is_the_outcome_s_kind_and_identity() {
    let message = MessageId {
        from: Sender::Actor(id("t/actor:client")),
        node: id(CREATE),
        occurrence: 0,
        copy: 0,
    };
    let outcomes = [
        Outcome::ModelGap(Gap::Unwired {
            message,
            port: id(JOBS),
        }),
        Outcome::ModelGap(Gap::Rowless {
            var: id(STATUS),
            by: id("t/unit:t/effect:set-status"),
        }),
        Outcome::Deadlock {
            waiting: BTreeSet::new(),
        },
        Outcome::IllegalWrite {
            var: id(STATUS),
            from: TransitionFrom::None,
            to: None,
            by: id("t/unit:t/effect:set-status"),
        },
        Outcome::ZeroTimeCycle,
        Outcome::BoundExceeded { cap: Cap::Depth },
        Outcome::Normal,
    ];

    let named: Vec<_> = (outcomes.iter())
        .map(|outcome| Violation::of(outcome).as_ref().map(named))
        .collect();

    insta::assert_debug_snapshot!(named, @r#"
    [
        Some(
            "ModelGap port:jobs",
        ),
        Some(
            "ModelGap var:status effect:set-status",
        ),
        Some(
            "Deadlock",
        ),
        Some(
            "IllegalWrite var:status none effect:set-status",
        ),
        Some(
            "ZeroTimeCycle",
        ),
        None,
        None,
    ]
    "#);
}

#[test]
fn bounds_read_back_as_written_and_refuse_an_unknown_field() {
    let bounds = Bounds::acceptance();
    let text = serde_json::to_string(&bounds).unwrap();

    assert_eq!(serde_json::from_str::<Bounds>(&text).unwrap(), bounds);
    let unknown = text.replace("\"turns\"", "\"turn\"");
    let error = serde_json::from_str::<Bounds>(&unknown).unwrap_err();
    assert!(
        error.to_string().contains("unknown field `turn`"),
        "{error}"
    );
}

#[test]
fn explored_counts_of_three_tiny_models() {
    let counts: Vec<_> = [
        ("guarded", guarded()),
        ("claim", claim()),
        ("paging", paging()),
    ]
    .into_iter()
    .map(|(name, program)| {
        let report = explore(&program, &Bounds::acceptance());
        (name, report.counts, found(&report))
    })
    .collect();

    insta::assert_debug_snapshot!(counts, @r#"
    [
        (
            "guarded",
            Counts {
                configurations: 29,
                transitions: 32,
                max_depth: 13,
            },
            [
                "IllegalWrite var:status RUNNING RUNNING effect:set-status",
            ],
        ),
        (
            "claim",
            Counts {
                configurations: 26,
                transitions: 29,
                max_depth: 12,
            },
            [],
        ),
        (
            "paging",
            Counts {
                configurations: 8,
                transitions: 9,
                max_depth: 7,
            },
            [
                "ModelGap port:report",
            ],
        ),
    ]
    "#);
}

/// F2: on each corpus model, from no prefix and from each witness one
/// choice short, `explore_from` ends within T19's second, and its
/// witnesses start with the prefix and replay to their violations; from a
/// witness one choice short, it finds that witness's violation.
#[test]
fn explore_from_each_corpus_prefix_within_a_second() {
    for (model, program, bounds) in corpus() {
        let mut starts = vec![(Vec::new(), None)];
        starts.extend((explore(&program, &bounds).violations.into_iter()).map(
            |(violation, mut witness)| {
                witness.pop();
                (witness, Some(violation))
            },
        ));
        for (prefix, violation) in starts {
            let deadline = Instant::now() + Duration::from_secs(1);

            let report = explore_from(&program, &bounds, &prefix);

            let at = format!("{model} from {} choices", prefix.len());
            assert!(Instant::now() < deadline, "{at}");
            for (_, witness) in &report.violations {
                assert!(witness.starts_with(&prefix), "{at}");
            }
            assert_witnesses(&program, &report);
            if let Some(violation) = violation {
                let mut found = report.violations.iter().map(|(found, _)| found);
                assert!(found.any(|found| *found == violation), "{at}");
            }
        }
    }
}

/// What a path has spent of the bounds, counted from its choices alone.
#[derive(Clone, Default)]
struct Spent {
    sends: BTreeMap<Id, u32>,
    duplicates: u32,
    preemptions: u32,
    /// Each activation a delivery started, with the sends back to its own
    /// port in its line of senders.
    retries: BTreeMap<ActivationId, u32>,
}

/// The port a queued message goes to: the wire from its send's port.
fn receiver<'a>(program: &'a Program, message: &MessageId) -> &'a Id {
    let Sender::Activation(sender) = &message.from else {
        unreachable!("an actor's message starts its activation at once");
    };
    let Does::Send { port: Some(port) } = &program.flows[&sender.port].nodes[&message.node].does
    else {
        unreachable!("a queued message left by a wired send");
    };
    &program.wires[port].to
}

/// The fires the oracle may spend on one case: its paths multiply, and a
/// case past them is dropped to keep each property test within T19's 1 s.
const FUEL: u32 = 5_000;

/// Walks every path a search with no visited set walks, trying every
/// enabled choice the bounds allow in `mode` on every path: V23's oracle.
/// It keeps its own count of the bounds, apart from the configuration's
/// budgets, and calls `visit` with the steps of each finished path: one
/// whose last step ends the run, or one no choice within the bounds goes
/// on from.
/// `None` when it runs out of `fuel` fires.
pub(crate) fn enumerate(
    program: &Program,
    bounds: &Bounds,
    mode: Mode,
    fuel: u32,
    visit: &mut dyn FnMut(&[Step]),
) -> Option<()> {
    let mut paths = Paths {
        program,
        bounds,
        mode,
        fuel,
        path: Vec::new(),
        visit,
    };
    paths.branch(&initial(program), &Spent::default())
}

/// What [`enumerate`] walks with: the steps of the current path, and the
/// fires it may still spend.
struct Paths<'a> {
    program: &'a Program,
    bounds: &'a Bounds,
    mode: Mode,
    fuel: u32,
    path: Vec<Step>,
    visit: &'a mut dyn FnMut(&[Step]),
}

impl Paths<'_> {
    /// Walks every path on from `config`, where the path so far has spent
    /// `before`.
    fn branch(&mut self, config: &Config, before: &Spent) -> Option<()> {
        let (program, bounds) = (self.program, self.bounds);
        let live = |port: &Id| {
            (config.activations.keys())
                .filter(|id| id.port == *port)
                .count()
        };
        let mut went_on = false;
        for choice in enabled(program, config) {
            let mut spent = before.clone();
            if is_preemption(config, &choice) {
                spent.preemptions += 1;
            }
            let within = match &choice {
                Choice::Env(Env::Send { actor, port }) => {
                    let sends = spent.sends.entry(actor.clone()).or_default();
                    *sends += 1;
                    let bound = match program.actors[actor].0 {
                        ActorKind::Client => bounds.requests,
                        ActorKind::Operator => bounds.commands,
                        ActorKind::Clock => bounds.schedule_firings,
                    };
                    *sends <= bound
                        && live(port) < bounds.activations_per_port as usize
                        && may_send(config, self.mode)
                }
                Choice::Env(Env::Redeliver(_)) => {
                    spent.duplicates += 1;
                    spent.duplicates <= bounds.duplicates
                }
                Choice::Sched(Sched::Deliver(message)) => {
                    let port = receiver(program, message);
                    let retries = match &message.from {
                        Sender::Activation(sender) if sender.port == *port => {
                            spent.retries.get(sender).copied().unwrap_or(0) + 1
                        }
                        _ => 0,
                    };
                    let started = ActivationId {
                        port: port.clone(),
                        message: message.clone(),
                    };
                    spent.retries.insert(started, retries);
                    retries <= bounds.retries && live(port) < bounds.activations_per_port as usize
                }
                _ => true,
            };
            if !within || spent.preemptions > bounds.preemptions {
                continue;
            }
            self.fuel = self.fuel.checked_sub(1)?;
            let (next, step) = match fire(program, config, &choice) {
                Fired::End(_, step) => (None, step),
                Fired::Next(next, step) => {
                    if next.most_turns(program) > bounds.turns {
                        continue;
                    }
                    (Some(next), step)
                }
            };
            went_on = true;
            self.path.push(step);
            match next {
                Some(next) => self.branch(&next, &spent)?,
                None => (self.visit)(&self.path),
            }
            self.path.pop();
        }
        if !went_on {
            (self.visit)(&self.path);
        }
        Some(())
    }
}

fn assert_as_the_oracle(program: &Program, bounds: &Bounds) -> Result<(), TestCaseError> {
    let mut oracle = BTreeSet::new();
    let done = enumerate(program, bounds, Mode::Search, FUEL, &mut |steps| {
        let end = steps.last().and_then(|step| step.events.last());
        if let Some(Event::Outcome(outcome)) = end {
            let violation = Violation::of(outcome).expect("search ends a run only in a violation");
            oracle.insert(violation);
        }
    });
    prop_assume!(done.is_some(), "the oracle ran out of fuel");
    let report = explore(program, bounds);

    prop_assert_eq!(report.exceeded, None);
    let searched: BTreeSet<_> = (report.violations.iter())
        .map(|(violation, _)| violation.clone())
        .collect();
    prop_assert_eq!(searched, oracle);
    assert_witnesses(program, &report);
    Ok(())
}

/// Small bounds with `requests`; a duplicate only with one request, as
/// the oracle's paths multiply past a test's time budget otherwise.
pub(crate) fn small_bounds(requests: u32) -> impl Strategy<Value = Bounds> {
    let duplicates = 0..=u32::from(requests == 1);
    (duplicates, 1..=2_u32, 0..=1_u32, 0..=1_u32, 0..=1_u32).prop_map(
        move |(duplicates, activations_per_port, preemptions, turns, retries)| Bounds {
            requests,
            activations_per_port,
            duplicates,
            preemptions,
            turns,
            retries,
            ..Bounds::acceptance()
        },
    )
}

/// A node of a generated `run`.
#[derive(Clone, Debug)]
pub(crate) enum Part {
    Read(bool),
    Write(Vec<&'static str>),
    Flush,
    Evaluate,
    Choose,
    Retry,
    /// A loop over the rows held, or else while its predicate is chosen
    /// true.
    Loop {
        per_row: bool,
    },
}

pub(crate) fn part() -> impl Strategy<Value = Part> {
    prop_oneof![
        any::<bool>().prop_map(Part::Read),
        proptest::sample::subsequence(vec!["PENDING", "RUNNING", "DONE"], 1..=2)
            .prop_map(Part::Write),
        Just(Part::Flush),
        Just(Part::Evaluate),
        Just(Part::Choose),
        Just(Part::Retry),
        any::<bool>().prop_map(|per_row| Part::Loop { per_row }),
    ]
}

/// `create` adds a PENDING job and sends it to `run`, whose nodes are
/// `parts` in a row; a condition that does not hold ends it. The last
/// loop's body runs to the end and back to it; it leaves to the end.
pub(crate) fn generated(
    parts: &[Part],
    machine: &[(TransitionFrom, &str)],
    delivery: Delivery,
) -> Program {
    let names: Vec<String> = (0..parts.len()).map(|index| format!("n{index}")).collect();
    let nodes = (parts.iter().zip(&names))
        .map(|(part, name)| {
            let does = match part {
                Part::Read(lock) => read(*lock),
                Part::Write(values) => write(values),
                Part::Flush => Does::Flush,
                Part::Evaluate => condition(&format!("t/worker/pred:{name}"), is(&["PENDING"])),
                Part::Choose => condition(&format!("t/worker/pred:{name}"), Decision::Choose),
                Part::Retry => send(JOBS),
                Part::Loop { per_row } => Does::Loop {
                    per_row: *per_row,
                    turns: (!per_row).then(|| id(&format!("t/worker/pred:{name}"))),
                    forget: BTreeSet::new(),
                },
            };
            (name.as_str(), node(does))
        })
        .collect();
    let last_loop = (parts.iter().zip(&names))
        .rfind(|(part, _)| matches!(part, Part::Loop { .. }))
        .map(|(_, name)| name.as_str());
    let mut edges = vec![("start", names.first().map_or("end", String::as_str), None)];
    for (index, (part, name)) in parts.iter().zip(&names).enumerate() {
        let next = (names.get(index + 1).map(String::as_str))
            .or(last_loop)
            .unwrap_or("end");
        match part {
            Part::Evaluate | Part::Choose => edges.extend([
                (name.as_str(), next, Some(EdgeWhen::True)),
                (name.as_str(), "end", Some(EdgeWhen::False)),
            ]),
            Part::Loop { .. } => edges.extend([
                (name.as_str(), next, Some(EdgeWhen::Iterate)),
                (name.as_str(), "end", Some(EdgeWhen::Done)),
            ]),
            _ => edges.push((name.as_str(), next, None)),
        }
    }
    let mut model = pipeline(delivery, &["RUNNING"]).machine(machine);
    model = model.flow(RUN, nodes, &edges);
    model.0
}

pub(crate) fn transitions() -> impl Strategy<Value = Vec<(TransitionFrom, &'static str)>> {
    let optional = vec![
        (TransitionFrom::Value(member("PENDING")), "RUNNING"),
        (TransitionFrom::Value(member("RUNNING")), "DONE"),
        (TransitionFrom::Value(member("PENDING")), "DONE"),
        (TransitionFrom::Any, "PENDING"),
    ];
    proptest::sample::subsequence(optional, 0..=4).prop_map(|mut pairs| {
        pairs.push((TransitionFrom::None, "PENDING"));
        pairs
    })
}

/// The index of a tiny model, with small bounds for it: two requests where
/// the client drives two ports.
pub(crate) fn tiny_models() -> impl Strategy<Value = (usize, Bounds)> {
    (0..9_usize).prop_flat_map(|model| {
        let requests = if matches!(model, 3 | 5 | 6) { 2 } else { 1 };
        (Just(model), small_bounds(requests))
    })
}

/// The tiny model `tiny_models` names.
pub(crate) fn tiny(model: usize) -> Program {
    match model {
        0 => upload(),
        1 => guarded(),
        2 => asking(),
        3 => sweep(&[
            ("t/worker/pred:old", Decision::Choose),
            ("t/worker/pred:running", is(&["RUNNING"])),
        ]),
        4 => claim(),
        5 => locking(),
        6 => crossing(),
        7 => claim_then_upload(),
        _ => paging(),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn explore_finds_what_the_oracle_finds_on_the_tiny_models(
        (model, bounds) in tiny_models(),
    ) {
        assert_as_the_oracle(&tiny(model), &bounds)?;
    }

    #[test]
    fn explore_finds_what_the_oracle_finds_on_generated_models(
        parts in proptest::collection::vec(part(), 1..=4),
        machine in transitions(),
        delivery in prop_oneof![Just(Delivery::AtMostOnce), Just(Delivery::AtLeastOnce)],
        bounds in small_bounds(1),
    ) {
        let program = generated(&parts, &machine, delivery);
        assert_as_the_oracle(&program, &bounds)?;
    }
}
