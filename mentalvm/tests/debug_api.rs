//! The library a debugger steps a run with (F1, F2): what it shows of a
//! configuration, the walker, the choices offered, the levels and their
//! instances, and search from a position, on the claim corpus's
//! `DONE->RUNNING` witness.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod models;
mod project;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use mental_model::{Definition, Id, LevelKind, TransitionFrom, Written};
use mentalvm::{
    ActivationView, Bounds, Cap, ChannelView, Choice, Config, Counts, Fired, Instance,
    PendingWrite, Program, Report, RowView, Step, Transition, Verdict, View, Violation, explore,
    explore_from, fire, from_json, initial, instance_line, instances, levels, load, offered,
    read_model, render, reproduce, run, transitions, view,
};

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test's IDs are well formed")
}

fn status(name: &str) -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: format!("ReportStatus.{name}"),
    })
}

/// The claim model, its bounds, and the witness `explore` finds of its
/// write `DONE->RUNNING`.
fn claim() -> (Program, Bounds, Vec<Choice>) {
    let program = load(&models::files("bug/claim")).expect("the claim corpus model loads");
    let bounds = models::bounds("bug/claim");
    let report = explore(&program, &bounds);
    let (_, witness) = (report.violations.into_iter())
        .find(|(violation, _)| is_done_to_running(violation))
        .expect("the claim's search finds the write DONE->RUNNING");
    (program, bounds, witness)
}

fn is_done_to_running(violation: &Violation) -> bool {
    violation.from == Some(TransitionFrom::Value(status("DONE")))
        && violation.to == Some(status("RUNNING"))
}

/// The configuration after `choices`, fired from `initial`, and the steps
/// that led to it.
fn fired(program: &Program, choices: &[Choice]) -> (Config, Vec<Step>) {
    let mut config = initial(program);
    let mut steps = Vec::new();
    for choice in choices {
        let Fired::Next(next, step) = fire(program, &config, choice) else {
            unreachable!("the witness ends only at its step 19");
        };
        config = next;
        steps.push(step);
    }
    (config, steps)
}

/// F1: given `initial`, every list of the view is empty, on each corpus
/// model, though each wire has its channel.
#[test]
fn view_of_initial_is_empty_on_each_corpus_model() {
    for model in models::models() {
        let program = load(&models::files(&model)).unwrap();

        let seen = view(&[], &initial(&program));

        let empty = View {
            stores: BTreeMap::new(),
            activations: Vec::new(),
            channels: BTreeMap::new(),
            locks: Vec::new(),
        };
        assert_eq!(seen, empty, "{model}");
    }
}

/// F1: at the witness's step 14, a3's commit of `PENDING->RUNNING`, the
/// view holds the report row RUNNING, a2 with its pending `status=RUNNING`
/// and a3 past its commit, both their messages held, and no lock.
#[test]
fn view_at_the_claim_witness_s_step_14() {
    let (program, _, witness) = claim();
    let (config, steps) = fired(&program, &witness[..14]);

    let seen = view(&steps, &config);

    let store = "reports/db/store:report";
    let var = id("reports/db/store:report/var:status");
    let port = id("reports/worker/port:generate-report");
    let node = |slug: &str| id(&format!("reports/worker/beh:generate-report/n:{slug}"));
    assert_eq!(
        seen,
        View {
            stores: BTreeMap::from([(
                id(store),
                vec![RowView {
                    row: "r1".to_owned(),
                    values: BTreeMap::from([(var.clone(), "RUNNING".to_owned())]),
                }],
            )]),
            activations: vec![
                ActivationView {
                    name: "a2".to_owned(),
                    port: port.clone(),
                    node: node("callee-s-commit-0"),
                    pending: vec![PendingWrite {
                        row: "r1".to_owned(),
                        var,
                        to: "RUNNING".to_owned(),
                    }],
                    waiting: false,
                },
                ActivationView {
                    name: "a3".to_owned(),
                    port,
                    node: node("callee-s3-put-object"),
                    pending: Vec::new(),
                    waiting: false,
                },
            ],
            channels: BTreeMap::from([(
                id("reports/api/port:entry-task-app-tasks-generate-report"),
                ChannelView {
                    queued: Vec::new(),
                    held: vec!["m2".to_owned(), "m3".to_owned()],
                },
            )]),
            locks: Vec::new(),
        }
    );
}

/// The spike F7 and F19 stand on: after the witness's first 13 choices,
/// the bounds offer only its 14th, a3's commit of `PENDING->RUNNING`; the
/// latest step before that offers two is 11, a3's test whether the report
/// is none, false as the witness chose it or true, so `choices`, `choose`
/// and `flip` fork there.
#[test]
fn the_witness_offers_another_choice_last_at_step_11() {
    let (program, bounds, witness) = claim();
    let offers =
        |fired_to: usize| offered(&program, &bounds, &fired(&program, &witness[..fired_to]).0);

    assert_eq!(offers(13), [witness[13].clone()]);
    assert_eq!(offers(12), [witness[12].clone()]);
    let at_11 = offers(11);
    assert_eq!(at_11.len(), 2, "{at_11:?}");
    assert!(at_11.contains(&witness[11]), "{at_11:?}");
}

/// F2: `run` of the witness's schedule matches every choice, and its steps
/// are the trace `mentalvm replay` prints of the witness file `mentalvm
/// search` wrote.
#[test]
fn run_of_the_witness_matches_each_choice_and_replays_its_trace() {
    let (program, bounds, witness) = claim();
    let project = project::project("bug/claim");
    assert_eq!(
        project::ran(project.path(), &["search"]).status.code(),
        Some(1)
    );
    let runs = project.path().join(".mental/runs");
    let file = (fs::read_dir(&runs).unwrap())
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            (fs::read_to_string(path).ok())
                .and_then(|text| from_json(&text).ok())
                .is_some_and(|run| run.schedule == witness)
        })
        .expect("search wrote the witness");

    let ran = run(&program, &witness, &bounds);

    assert_eq!(ran.verdicts, vec![Verdict::Matched; 19]);
    let replayed = project::ran(project.path(), &["replay", file.to_str().unwrap()]);
    let stdout = String::from_utf8(replayed.stdout).unwrap();
    let rest = stdout.strip_prefix(&render(&program, &ran.steps));
    assert!(
        rest.is_some_and(|rest| rest.starts_with("19 of 19 choices matched\n")),
        "{stdout}"
    );
}

/// F2: `offered` at `initial` holds the witness's first choice, and its
/// first is the choice the walker search and `run` share takes first.
#[test]
fn offered_at_initial_holds_the_witness_s_first_choice() {
    let (program, bounds, witness) = claim();

    let offers = offered(&program, &bounds, &initial(&program));

    assert!(offers.contains(&witness[0]), "{offers:?}");
    assert_eq!(offers[0], run(&program, &[], &bounds).steps[0].choice);
}

/// F2: the claim model has every level, top first.
#[test]
fn levels_of_the_claim_model_run_from_the_top() {
    let (program, _, _) = claim();

    assert_eq!(
        levels(&program),
        [
            LevelKind::Outcome,
            LevelKind::Goal,
            LevelKind::Activation,
            LevelKind::Move
        ]
    );
}

/// F2: each of the witness's steps is in the client's goal instance `g1`;
/// below the goal level, the redelivery at step 7 is in no instance, and
/// step 19, a2's claim, is in a2 and its second move.
#[test]
fn instances_name_each_step_s_instance_at_a_level() {
    let (program, bounds, witness) = claim();
    let steps = run(&program, &witness, &bounds).steps;
    let goal = Instance {
        name: "g1".to_owned(),
        classes: BTreeSet::from([id("reports/level:goal/class:client-api-create-report")]),
    };

    let at = |level| instances(&program, &steps, level).unwrap();

    assert_eq!(at(LevelKind::Goal), vec![Some(goal); 19]);
    let activations = at(LevelKind::Activation);
    assert_eq!(activations[6], None);
    let a2 = activations[18].as_ref().expect("a2 holds step 19");
    assert_eq!(a2.name, "a2");
    let moves = at(LevelKind::Move);
    assert_eq!(moves[6], None);
    assert_eq!(
        moves[18],
        Some(Instance {
            name: "a2.2".to_owned(),
            classes: BTreeSet::from([id(
                "reports/worker/beh:generate-report/move:callee-s-commit-0"
            )]),
        })
    );
}

/// F2: an outcome instance is open until its commit to a rest state, then
/// in that state's class.
#[test]
fn instances_at_the_outcome_level_are_open_until_the_rest_state() {
    let (program, bounds, witness) = claim();
    let steps = run(&program, &witness, &bounds).steps;

    let outcomes = instances(&program, &steps, LevelKind::Outcome).unwrap();

    let classes = |index: usize| {
        let instance = outcomes[index].as_ref().expect("g1 holds every step");
        (instance.classes.iter())
            .map(Id::as_str)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        classes(0),
        [
            "reports/level:outcome/class:report-status-done",
            "reports/level:outcome/class:report-status-failed"
        ]
    );
    assert_eq!(
        classes(18),
        ["reports/level:outcome/class:report-status-done"]
    );
}

/// F2: the line of the goal instance holding step 19 is the goal line
/// `mentalvm replay --level goal` prints, with the step that fails the run
/// check and without the lines under it.
#[test]
fn instance_line_at_goal_is_replay_s_goal_line() {
    let (program, bounds, witness) = claim();
    let steps = run(&program, &witness, &bounds).steps;

    let line = instance_line(&program, &steps, LevelKind::Goal, 18).unwrap();

    assert_eq!(
        line.as_deref(),
        Some(
            "goal g1 client-api-create-report: deliveries: 2; status none->PENDING, status \
             PENDING->RUNNING, status RUNNING->DONE, status DONE->RUNNING\n  step 19 fails the \
             run check: status DONE->RUNNING is in no outcome class it can belong to, such as \
             report-status-done\n"
        )
    );
    assert_eq!(
        instance_line(&program, &steps, LevelKind::Activation, 6).unwrap(),
        None
    );
}

/// F2: the step that ends the witness makes the transition `DONE->RUNNING`,
/// as the run check reads it.
#[test]
fn transitions_of_step_19_are_done_to_running() {
    let (program, bounds, witness) = claim();
    let steps = run(&program, &witness, &bounds).steps;

    assert_eq!(
        transitions(&program, &steps[18]),
        [Transition {
            var: id("reports/db/store:report/var:status"),
            from: "DONE".to_owned(),
            to: "RUNNING".to_owned(),
        }]
    );
    assert_eq!(transitions(&program, &steps[6]), []);
}

/// F2: `read_model` reads a project's model as `mentalvm` does, and
/// refuses a project with none, saying to build it.
#[test]
fn read_model_reads_the_project_s_model() {
    let project = project::project("bug/claim");
    let empty = tempfile::TempDir::new().unwrap();

    let files = read_model(project.path()).unwrap();
    let Err(none) = read_model(empty.path()) else {
        unreachable!("a project with no `.mental/` has no model");
    };

    assert_eq!(files.0, models::files("bug/claim").0);
    assert!(none.to_string().contains("run `mentalc build`"), "{none}");
}

/// F2: from no prefix, `explore_from` finds the violations `explore` finds
/// and explores as much.
#[test]
fn explore_from_no_prefix_finds_what_explore_finds() {
    let (program, bounds, _) = claim();
    let explored = explore(&program, &bounds);

    let report = explore_from(&program, &bounds, &[]);

    let violations = |report: &Report| {
        (report.violations.iter())
            .map(|(violation, _)| violation.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(violations(&report), violations(&explored));
    assert_eq!(report.counts, explored.counts);
    assert_eq!(report.exceeded, explored.exceeded);
}

/// F2: from the witness's first 13 choices, `explore_from` finds the write
/// `DONE->RUNNING` by a schedule that starts with them and replays to it.
#[test]
fn explore_from_step_13_finds_done_to_running() {
    let (program, bounds, witness) = claim();

    let report = explore_from(&program, &bounds, &witness[..13]);

    let (violation, schedule) = (report.violations.iter())
        .find(|(violation, _)| is_done_to_running(violation))
        .expect("the search from step 13 finds the write DONE->RUNNING");
    assert_eq!(schedule[..13], witness[..13]);
    assert_eq!(reproduce(&program, schedule, &bounds, violation), Ok(()));
}

/// F2: the configuration cap counts the configurations the search from a
/// position explores, the prefix's left out.
#[test]
fn explore_from_stops_at_the_configuration_cap() {
    let (program, mut bounds, witness) = claim();
    bounds.max_configurations = 1;

    let report = explore_from(&program, &bounds, &witness[..13]);

    assert_eq!(report.exceeded, Some(Cap::Configurations));
    assert_eq!(report.counts.configurations, 1);
}

/// F2: the depth cap counts the prefix's choices: a prefix as long as the
/// cap, or longer, ends the search before it fires a choice, and a cap one
/// past the prefix lets it fire one.
#[test]
fn explore_from_a_prefix_at_and_past_the_depth_cap() {
    let (program, mut bounds, witness) = claim();

    for max_depth in [12, 13] {
        bounds.max_depth = max_depth;

        let report = explore_from(&program, &bounds, &witness[..13]);

        assert_eq!(report.exceeded, Some(Cap::Depth), "{max_depth}");
        assert_eq!(report.counts.transitions, 0, "{max_depth}");
    }
    bounds.max_depth = 14;
    let report = explore_from(&program, &bounds, &witness[..13]);
    assert_eq!(report.exceeded, Some(Cap::Depth));
    assert_eq!(report.counts.transitions, 1);
}

/// F2: a prefix that ends the run reports its violation, the prefix as
/// its witness, and explores nothing.
#[test]
fn explore_from_a_prefix_that_ends_the_run_explores_nothing() {
    let (program, bounds, witness) = claim();

    let report = explore_from(&program, &bounds, &witness);

    let [(violation, schedule)] = report.violations.as_slice() else {
        unreachable!("one violation, not {:?}", report.violations);
    };
    assert!(is_done_to_running(violation), "{violation:?}");
    assert_eq!(*schedule, witness);
    assert_eq!(report.counts, Counts::default());
    assert_eq!(report.exceeded, None);
}
