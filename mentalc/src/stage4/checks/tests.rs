use std::collections::{BTreeMap, BTreeSet};

use biodivine_lib_bdd::BddValuation;
use mental_model::{
    Behavior, Edge, EdgeWhen, External, Guard, Id, Node, NodeKind, Package, Predicate,
    PredicateFrom, StandsFor, SummaryCase, jsonl,
};
use proptest::prelude::*;

use super::reach::Reach;
use super::{Check, Failure, check_summary};
use crate::stage4::answer::{CaseAnswer, SummaryAnswer};

const BEHAVIORS: &str = include_str!("../../../../examples/report-jobs/model/behavior.jsonl");
const PREDICATES: &str = include_str!("../../../../examples/report-jobs/model/predicate.jsonl");

/// A reference behavior with the predicates its nodes decide. The cases
/// below leave out what every ID of it shares: `$` in a guard stands for
/// `prefix`, the start of its predicates' IDs, and a node is written by the
/// part of its ID after `n:`.
struct Subject {
    behavior: Behavior,
    predicates: Vec<Predicate>,
    prefix: &'static str,
}

type Written<'a> = (&'a str, &'a str, &'a [&'a str]);

fn subject(behavior: &str, prefix: &'static str) -> Subject {
    let behavior = jsonl::read::<Behavior>(BEHAVIORS)
        .unwrap()
        .into_iter()
        .find(|found| found.id.as_str() == behavior)
        .unwrap();
    let decided: BTreeSet<&Id> = behavior.nodes.iter().flat_map(|n| &n.decides).collect();
    let predicates = jsonl::read::<Predicate>(PREDICATES)
        .unwrap()
        .into_iter()
        .filter(|predicate| decided.contains(&predicate.id))
        .collect();
    Subject {
        behavior,
        predicates,
        prefix,
    }
}

impl Subject {
    fn case(&self, name: &str, guard: &str, reaches: &[&str]) -> CaseAnswer {
        CaseAnswer {
            name: name.to_owned(),
            guard: guard.replace('$', self.prefix),
            reaches: reaches
                .iter()
                .map(|node| format!("{}/n:{node}", self.behavior.id))
                .collect(),
        }
    }

    fn answer(&self, cases: &[Written]) -> SummaryAnswer {
        SummaryAnswer {
            cases: cases
                .iter()
                .map(|(name, guard, reaches)| self.case(name, guard, reaches))
                .collect(),
        }
    }

    fn check(&self, answer: &SummaryAnswer) -> Result<Vec<SummaryCase>, Vec<Failure>> {
        let predicates: Vec<&Predicate> = self.predicates.iter().collect();
        check_summary(&self.behavior, &predicates, answer)
    }

    fn predicate_ids(&self) -> BTreeSet<String> {
        self.predicates.iter().map(|p| p.id.to_string()).collect()
    }
}

fn get_report() -> Subject {
    subject(
        "reports/api/beh:get-report",
        "reports/api/pred:app-api-get-report-",
    )
}

fn create_report() -> Subject {
    subject(
        "reports/api/beh:create-report",
        "reports/api/pred:app-api-create-report-",
    )
}

const FOUND: Written = (
    "report found",
    "!$condition-report-is-none",
    &["callee-s-get", "condition-report-is-none"],
);
const MISSING: Written = (
    "report missing",
    "$condition-report-is-none",
    &["callee-s-get", "condition-report-is-none", "exit-raise"],
);

/// `GET /reports/{id}`: the report is there, or it raises 404.
fn get_report_summary(get: &Subject) -> SummaryAnswer {
    get.answer(&[FOUND, MISSING])
}

const RANGE: &str = "$condition-req-end-req-start-days-366";
const EXISTING: &str = "$condition-existing";
const INTEGRITY: &str = "$callee-s-commit-raises-integrityerror";
const QUEUE: &str = "$callee-generate-report-delay-raises-operationalerror";

/// `POST /reports`: one case for each way out, from the range check that
/// raises 400 to the report created and queued.
fn create_report_summary(create: &Subject) -> SummaryAnswer {
    let checked = [
        "condition-req-end-req-start-days-366",
        "callee-s-query-filter-by-one-or-none",
        "condition-existing",
    ];
    let inserted = [
        checked.as_slice(),
        &["callee-uuid-uuid4", "callee-s-add", "callee-s-commit"],
    ]
    .concat();
    let queued = [inserted.as_slice(), &["callee-generate-report-delay"]].concat();
    let queue_fails = [
        queued.as_slice(),
        &["handler-operationalerror", "exit-raise-1"],
    ]
    .concat();
    let key_seen = [checked.as_slice(), &["exit-return"]].concat();
    SummaryAnswer {
        cases: vec![
            create.case(
                "range too large",
                RANGE,
                &["condition-req-end-req-start-days-366", "exit-raise-0"],
            ),
            create.case("key seen", &format!("!{RANGE} & {EXISTING}"), &key_seen),
            create.case(
                "duplicate insert",
                &format!("!{RANGE} & !{EXISTING} & {INTEGRITY}"),
                &inserted,
            ),
            create.case(
                "queueing fails",
                &format!("!{RANGE} & !{EXISTING} & !{INTEGRITY} & {QUEUE}"),
                &queue_fails,
            ),
            create.case(
                "created",
                &format!("!{RANGE} & !{EXISTING} & !{INTEGRITY} & !{QUEUE}"),
                &queued,
            ),
        ],
    }
}

/// `retry <id>`: a missing report or one not `FAILED` raises; else it is
/// set back to `PENDING` and queued, which may fail.
fn retry_summary() -> (Subject, SummaryAnswer) {
    let retry = subject(
        "reports/command/beh:retry",
        "reports/command/pred:app-cli-retry-",
    );
    let requeued = [
        "callee-s-get",
        "condition-report-is-none",
        "condition-report-status-reportstatus-failed",
        "write-receiver-report-status",
        "callee-s-commit",
        "callee-generate-report-delay",
    ];
    let answer = retry.answer(&[
        (
            "report missing",
            "$condition-report-is-none",
            &["callee-s-get", "condition-report-is-none", "exit-raise-0"],
        ),
        (
            "not failed",
            "!$condition-report-is-none & $condition-report-status-reportstatus-failed",
            &[
                "callee-s-get",
                "condition-report-is-none",
                "condition-report-status-reportstatus-failed",
                "exit-raise-1",
            ],
        ),
        (
            "queueing fails",
            "!$condition-report-is-none & !$condition-report-status-reportstatus-failed \
             & $callee-generate-report-delay-raises-operationalerror",
            &requeued,
        ),
        (
            "requeued",
            "!$condition-report-is-none & !$condition-report-status-reportstatus-failed \
             & !$callee-generate-report-delay-raises-operationalerror",
            &requeued,
        ),
    ]);
    (retry, answer)
}

/// The scheduler's `requeue-stuck`: one send, so one case, which has to be
/// the otherwise case, as no predicate is there to write a guard with.
fn scheduler_summary() -> (Subject, SummaryAnswer) {
    let scheduler = subject("reports/scheduler/beh:requeue-stuck", "");
    let answer = scheduler.answer(&[(
        "requeue stuck reports",
        "",
        &["task-app-tasks-requeue-stuck"],
    )]);
    (scheduler, answer)
}

/// Each way the worker's `generate_report` goes through its `while` loop,
/// as zero or one turn: the read in it is an effect, so whether the page
/// was empty splits the turn.
const LOOP_TURNS: [Written; 3] = [
    ("loop skipped", "!$loop-while-true-turns", &[]),
    (
        "no orders",
        "$loop-while-true-turns & $condition-not-orders",
        &[
            "callee-s-query-filter-order-by-offset-limit-all",
            "condition-not-orders",
            "exit-break",
        ],
    ),
    (
        "orders",
        "$loop-while-true-turns & !$condition-not-orders",
        &[
            "callee-s-query-filter-order-by-offset-limit-all",
            "condition-not-orders",
            "loop-for-o-in-orders",
        ],
    ),
];

/// Each way the worker's `generate_report` ends after its upload.
const UPLOAD_OUTCOMES: [Written; 5] = [
    (
        "uploaded with webhook",
        "!$callee-s3-put-object-raises-clienterror & $condition-webhook-url",
        &[
            "write-receiver-report-status-2",
            "write-receiver-report-url",
            "callee-s-commit-2",
            "condition-webhook-url",
            "callee-requests-post",
        ],
    ),
    (
        "uploaded",
        "!$callee-s3-put-object-raises-clienterror & !$condition-webhook-url",
        &[
            "write-receiver-report-status-2",
            "write-receiver-report-url",
            "callee-s-commit-2",
            "condition-webhook-url",
        ],
    ),
    (
        "upload retried",
        "$callee-s3-put-object-raises-clienterror \
         & $condition-report-status-reportstatus-pending-1 \
         & $callee-self-retry-raises-retry",
        &[
            "handler-clienterror",
            "condition-self-request-retries-self-max-retries",
            "write-receiver-report-status-1",
            "callee-s-commit-1",
            "condition-report-status-reportstatus-pending-1",
            "callee-self-retry",
        ],
    ),
    (
        "retry returned",
        "$callee-s3-put-object-raises-clienterror \
         & $condition-report-status-reportstatus-pending-1 \
         & !$callee-self-retry-raises-retry",
        &[
            "handler-clienterror",
            "condition-self-request-retries-self-max-retries",
            "write-receiver-report-status-1",
            "callee-s-commit-1",
            "condition-report-status-reportstatus-pending-1",
            "callee-self-retry",
            "exit-raise",
        ],
    ),
    (
        "upload failed",
        "$callee-s3-put-object-raises-clienterror \
         & !$condition-report-status-reportstatus-pending-1",
        &[
            "handler-clienterror",
            "condition-self-request-retries-self-max-retries",
            "write-receiver-report-status-1",
            "callee-s-commit-1",
            "condition-report-status-reportstatus-pending-1",
            "exit-return-1",
        ],
    ),
];

/// The worker's `generate_report`: two early returns, then each way the
/// upload ends after each way the loop goes.
fn generate_report_summary() -> (Subject, SummaryAnswer) {
    let worker = subject(
        "reports/worker/beh:generate-report",
        "reports/worker/pred:app-tasks-generate-report-",
    );
    let started = "!$condition-report-is-none & !$condition-report-status-reportstatus-pending-0";
    let before_loop = [
        "callee-s-get",
        "condition-report-is-none",
        "condition-report-status-reportstatus-pending-0",
        "write-receiver-report-status-0",
        "callee-s-commit-0",
        "loop-while-true",
        "callee-s3-put-object",
    ];
    let mut cases = vec![
        worker.case(
            "report missing",
            "$condition-report-is-none",
            &["callee-s-get", "condition-report-is-none", "exit-return-0"],
        ),
        worker.case(
            "not pending",
            "!$condition-report-is-none & $condition-report-status-reportstatus-pending-0",
            &[
                "callee-s-get",
                "condition-report-is-none",
                "condition-report-status-reportstatus-pending-0",
                "exit-return-0",
            ],
        ),
    ];
    for (turn, turn_guard, turn_nodes) in LOOP_TURNS {
        for (outcome, outcome_guard, outcome_nodes) in UPLOAD_OUTCOMES {
            let reaches = [before_loop.as_slice(), turn_nodes, outcome_nodes].concat();
            cases.push(worker.case(
                &format!("{outcome}, {turn}"),
                &format!("{started} & {turn_guard} & {outcome_guard}"),
                &reaches,
            ));
        }
    }
    (worker, SummaryAnswer { cases })
}

/// The worker's `requeue_stuck`: the two loops over the stuck reports, each
/// as zero or one turn, and the send in the second, which may fail.
fn requeue_summary() -> (Subject, SummaryAnswer) {
    let worker = subject(
        "reports/worker/beh:requeue-stuck",
        "reports/worker/pred:app-tasks-requeue-stuck-",
    );
    let found = [
        "callee-datetime-utcnow",
        "callee-s-query-filter-all",
        "loop-for-report-in-stuck-0",
        "callee-s-commit",
        "loop-for-report-in-stuck-1",
    ];
    let reset = [found.as_slice(), &["write-receiver-report-status"]].concat();
    let sent = [found.as_slice(), &["callee-generate-report-delay"]].concat();
    let reset_and_sent = [reset.as_slice(), &["callee-generate-report-delay"]].concat();
    let answer = worker.answer(&[
        (
            "nothing stuck",
            "!$loop-for-report-in-stuck-0-turns & !$loop-for-report-in-stuck-1-turns",
            &found,
        ),
        (
            "reset only",
            "$loop-for-report-in-stuck-0-turns & !$loop-for-report-in-stuck-1-turns",
            &reset,
        ),
        (
            "requeued",
            "$loop-for-report-in-stuck-0-turns & $loop-for-report-in-stuck-1-turns \
             & !$callee-generate-report-delay-raises-operationalerror",
            &reset_and_sent,
        ),
        (
            "queueing fails",
            "$loop-for-report-in-stuck-0-turns & $loop-for-report-in-stuck-1-turns \
             & $callee-generate-report-delay-raises-operationalerror",
            &reset_and_sent,
        ),
        (
            "requeued without reset",
            "!$loop-for-report-in-stuck-0-turns & $loop-for-report-in-stuck-1-turns \
             & !$callee-generate-report-delay-raises-operationalerror",
            &sent,
        ),
        (
            "queueing fails without reset",
            "!$loop-for-report-in-stuck-0-turns & $loop-for-report-in-stuck-1-turns \
             & $callee-generate-report-delay-raises-operationalerror",
            &sent,
        ),
    ]);
    (worker, answer)
}

/// The assignments a failure's message names, each written under `…`.
fn assignments(message: &str) -> Vec<BTreeMap<String, bool>> {
    message
        .split("under `")
        .skip(1)
        .map(|rest| {
            let text = rest.split('`').next().unwrap();
            text.split(", ")
                .map(|pair| {
                    let (name, value) = pair.split_once('=').unwrap();
                    (name.to_owned(), value.parse().unwrap())
                })
                .collect()
        })
        .collect()
}

/// Whether `guard` holds under `assignment`: the oracle a witness is
/// verified with.
fn holds(guard: &Guard, assignment: &BTreeMap<String, bool>) -> bool {
    match guard {
        Guard::Pred(id) => assignment[id.as_str()],
        Guard::Not(operand) => !holds(operand, assignment),
        Guard::And(operands) => operands.iter().all(|g| holds(g, assignment)),
        Guard::Or(operands) => operands.iter().any(|g| holds(g, assignment)),
    }
}

fn failed(result: Result<Vec<SummaryCase>, Vec<Failure>>) -> Vec<Failure> {
    match result {
        Ok(cases) => panic!("the summary passed every check: {cases:?}"),
        Err(failures) => failures,
    }
}

#[test]
fn the_reference_summaries_pass_every_check() {
    let get = get_report();
    let create = create_report();
    let answers = [
        (get_report_summary(&get), get),
        (create_report_summary(&create), create),
    ];
    let others = [
        retry_summary(),
        scheduler_summary(),
        generate_report_summary(),
        requeue_summary(),
    ];
    for (subject, answer) in others.into_iter().chain(
        answers
            .into_iter()
            .map(|(answer, subject)| (subject, answer)),
    ) {
        let cases = subject
            .check(&answer)
            .unwrap_or_else(|failures| panic!("{} fails: {failures:#?}", subject.behavior.id));
        assert_eq!(cases.len(), answer.cases.len());
        for (case, written) in cases.iter().zip(&answer.cases) {
            assert_eq!(case.name, written.name);
            assert_eq!(case.id.parent().as_ref(), Some(&subject.behavior.id));
            assert_eq!(
                case.guard.as_ref().map(ToString::to_string),
                Some(written.guard.clone()).filter(|guard| !guard.is_empty()),
            );
            let reaches: BTreeSet<String> = case.reaches.iter().map(ToString::to_string).collect();
            assert_eq!(reaches, written.reaches.iter().cloned().collect());
        }
    }
}

#[test]
fn a_summary_case_is_named_by_its_slug_under_its_behavior() {
    let get = get_report();
    let cases = get.check(&get_report_summary(&get)).unwrap();
    assert_eq!(
        cases[0].id.as_str(),
        "reports/api/beh:get-report/case:report-found"
    );
}

/// A wrong summary: what is wrong with it, its behavior, its cases and the
/// check it fails.
type Wrong = (
    &'static str,
    fn() -> Subject,
    &'static [Written<'static>],
    Check,
);

/// One wrong summary for each way a check can fail.
const WRONG_SUMMARIES: &[Wrong] = &[
    ("a gap", get_report, &[MISSING], Check::GuardAlgebra),
    (
        "an overlap",
        get_report,
        &[FOUND, MISSING, ("missing again", MISSING.1, MISSING.2)],
        Check::GuardAlgebra,
    ),
    (
        "two otherwise cases",
        get_report,
        &[
            ("report found", "", FOUND.2),
            ("report missing", "", MISSING.2),
        ],
        Check::GuardAlgebra,
    ),
    (
        "a case that cannot happen",
        get_report,
        &[
            FOUND,
            MISSING,
            (
                "never",
                "$condition-report-is-none & !$condition-report-is-none",
                &["callee-s-get", "condition-report-is-none"],
            ),
        ],
        Check::Witness,
    ),
    (
        "an otherwise case no path is left for",
        get_report,
        &[FOUND, MISSING, ("anything else", "", &["callee-s-get"])],
        Check::Witness,
    ),
    (
        "a case merging paths that end at different exits",
        get_report,
        &[("any request", "", MISSING.2)],
        Check::Agreement,
    ),
    (
        "a case leaving out an exit all its paths reach",
        get_report,
        &[FOUND, ("report missing", MISSING.1, FOUND.2)],
        Check::Agreement,
    ),
    (
        "a case listing an exit none of its paths reach",
        get_report,
        &[("report found", FOUND.1, MISSING.2), MISSING],
        Check::Agreement,
    ),
    (
        "a case leaving out exits some of its paths reach",
        create_report,
        &[(
            "rejected",
            "$condition-req-end-req-start-days-366 \
             | !$condition-req-end-req-start-days-366 & $condition-existing",
            &["condition-req-end-req-start-days-366"],
        )],
        Check::Agreement,
    ),
    (
        "a node left out",
        get_report,
        &[
            ("report found", FOUND.1, &["callee-s-get"]),
            ("report missing", MISSING.1, &["callee-s-get", "exit-raise"]),
        ],
        Check::Coverage,
    ),
    (
        "an unknown predicate",
        get_report,
        &[
            FOUND,
            (
                "report missing",
                "reports/api/pred:app-api-create-report-condition-existing",
                MISSING.2,
            ),
        ],
        Check::Ids,
    ),
    (
        "an unknown node",
        get_report,
        &[
            FOUND,
            (
                "report missing",
                MISSING.1,
                &[
                    "callee-s-get",
                    "condition-report-is-none",
                    "exit-raise",
                    "callee-s-add",
                ],
            ),
        ],
        Check::Ids,
    ),
    (
        "a node that is not an ID",
        get_report,
        &[FOUND, ("report missing", MISSING.1, &["Exit Raise"])],
        Check::Ids,
    ),
    (
        "two names that slugify the same",
        get_report,
        &[
            ("Report found", FOUND.1, FOUND.2),
            ("report-found", MISSING.1, MISSING.2),
        ],
        Check::Ids,
    ),
    (
        "a name with no letter",
        get_report,
        &[FOUND, ("404", MISSING.1, MISSING.2)],
        Check::Ids,
    ),
    (
        "a non-canonical guard",
        get_report,
        &[
            ("report found", "!($condition-report-is-none)", FOUND.2),
            MISSING,
        ],
        Check::Ids,
    ),
    (
        "a guard that does not parse",
        get_report,
        &[
            FOUND,
            ("report missing", "$condition-report-is-none &", MISSING.2),
        ],
        Check::Ids,
    ),
];

#[test]
fn each_wrong_summary_fails_its_check_with_an_assignment() {
    for &(label, subject, cases, check) in WRONG_SUMMARIES {
        let subject = subject();
        let failures = failed(subject.check(&subject.answer(cases)));
        assert!(
            failures.iter().any(|failure| failure.check == check),
            "{label}: no {check:?} failure in {failures:#?}"
        );
        for failure in &failures {
            assert!(
                failure.message.starts_with(&failure.check.to_string()),
                "{label}: the message does not name its check: {failure:?}"
            );
            let named = assignments(&failure.message);
            assert!(!named.is_empty(), "{label}: no assignment in {failure:?}");
            for assignment in named {
                let keys: BTreeSet<String> = assignment.into_keys().collect();
                assert_eq!(keys, subject.predicate_ids(), "{label}: {failure:?}");
            }
        }
    }
}

#[test]
fn a_non_canonical_guard_fails_naming_its_canonical_text() {
    let get = get_report();
    let failures = failed(get.check(&get.answer(&[
        ("report found", "!($condition-report-is-none)", FOUND.2),
        MISSING,
    ])));
    let [failure] = failures.as_slice() else {
        panic!("not one failure: {failures:#?}")
    };
    assert_eq!(failure.check, Check::Ids);
    assert_eq!(
        failure.case.as_ref().map(Id::as_str),
        Some("reports/api/beh:get-report/case:report-found")
    );
    assert!(
        failure.message.contains(
            "write it as `!reports/api/pred:app-api-get-report-condition-report-is-none`"
        ),
        "{failure:?}"
    );
}

#[test]
fn a_gap_names_an_assignment_no_guard_allows_and_an_overlap_one_both_allow() {
    let create = create_report();
    let mut gap = create_report_summary(&create);
    gap.cases.pop();
    let failures = failed(create.check(&gap));
    let failure = failures
        .iter()
        .find(|failure| failure.check == Check::GuardAlgebra)
        .unwrap();
    let [assignment] = assignments(&failure.message).try_into().unwrap();
    for case in &gap.cases {
        assert!(
            !holds(&case.guard.parse().unwrap(), &assignment),
            "{failure:?}"
        );
    }

    let mut overlap = create_report_summary(&create);
    overlap.cases[1].guard = EXISTING.replace('$', create.prefix);
    let failures = failed(create.check(&overlap));
    let failure = failures
        .iter()
        .find(|failure| failure.check == Check::GuardAlgebra)
        .unwrap();
    let [assignment] = assignments(&failure.message).try_into().unwrap();
    for case in &overlap.cases[..2] {
        assert!(
            holds(&case.guard.parse().unwrap(), &assignment),
            "{failure:?}"
        );
    }
}

#[test]
fn a_condition_node_in_reaches_where_it_cannot_be_reached_fails_coverage() {
    let create = create_report();
    let mut answer = create_report_summary(&create);
    answer.cases[0]
        .reaches
        .push(format!("{}/n:condition-existing", create.behavior.id));
    let failures = failed(create.check(&answer));
    let [failure] = failures.as_slice() else {
        panic!("not one failure: {failures:#?}")
    };
    assert_eq!(failure.check, Check::Coverage);
    assert_eq!(
        failure.case.as_ref().map(Id::as_str),
        Some("reports/api/beh:create-report/case:range-too-large")
    );
}

#[test]
fn a_raises_edge_with_no_predicate_is_a_variable_no_guard_can_name() {
    let behavior = jsonl::read::<Behavior>(concat!(
        r#"{"id":"t/beh:b","port":"t/port:p","nodes":["#,
        r#"{"id":"t/beh:b/n:call","kind":"call","site":"t/site:s","decides":["t/pred:timeout"]},"#,
        r#"{"id":"t/beh:b/n:write","kind":"write","effect":"t/effect:w"}],"#,
        r#""edges":[{"to":"t/beh:b/n:call"},"#,
        r#"{"from":"t/beh:b/n:call","when":{"raises":{"package":"stdlib","module":"amqp","#,
        r#""name":"AmqpException"}}},"#,
        r#"{"from":"t/beh:b/n:call","when":{"raises":{"package":"stdlib","module":"amqp","#,
        r#""name":"Timeout"}}},"#,
        r#"{"from":"t/beh:b/n:call","to":"t/beh:b/n:write"},{"from":"t/beh:b/n:write"}]}"#,
        "\n"
    ))
    .unwrap()
    .remove(0);
    let timeout = Predicate {
        id: id("t/pred:timeout"),
        from: PredicateFrom::Raises {
            node: id("t/beh:b/n:call"),
            exception: External {
                package: Package::Stdlib,
                module: "amqp".to_owned(),
                name: "Timeout".to_owned(),
            },
        },
        name: None,
    };
    let answer = SummaryAnswer {
        cases: vec![
            CaseAnswer {
                name: "timed out".to_owned(),
                guard: "t/pred:timeout".to_owned(),
                reaches: vec!["t/beh:b/n:call".to_owned()],
            },
            CaseAnswer {
                name: "call and write".to_owned(),
                guard: String::new(),
                reaches: vec!["t/beh:b/n:call".to_owned(), "t/beh:b/n:write".to_owned()],
            },
        ],
    };
    let failures = failed(check_summary(&behavior, &[&timeout], &answer));
    let [failure] = failures.as_slice() else {
        panic!("not one failure: {failures:#?}")
    };
    assert_eq!(failure.check, Check::Agreement);
    assert!(
        failure.message.contains(
            "under `t/beh:b/n:call raises amqp.AmqpException=true, t/pred:timeout=false`"
        ),
        "{failure:?}"
    );
}

#[test]
fn a_behavior_with_no_predicates_has_one_path_its_messages_name_as_such() {
    let (scheduler, _) = scheduler_summary();
    let failures = failed(scheduler.check(&scheduler.answer(&[("requeue", "", &[])])));
    let checks: Vec<Check> = failures.iter().map(|failure| failure.check).collect();
    assert_eq!(checks, [Check::Agreement, Check::Coverage]);
    for failure in &failures {
        assert!(
            failure.message.contains("under `no predicates`"),
            "{failure:?}"
        );
    }
}

/// What a node of a random behavior does. A target is a later node, or
/// out of the behavior when it is the count of nodes; a condition's `yes`
/// is `None` when its true edge is missing, a dead end no exit is reached
/// from.
enum Step {
    Condition {
        predicate: usize,
        yes: Option<usize>,
        no: usize,
    },
    Effect {
        next: usize,
        raises: Option<(usize, usize)>,
    },
}

fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

fn predicate_id(index: usize) -> Id {
    id(&format!("t/pred:p{index}"))
}

fn node_id(index: usize) -> Id {
    id(&format!("t/beh:b/n:n{index}"))
}

/// The steps of a random behavior from `specs`: for each node, its kind (0
/// a condition, 1 an effect, 2 an effect that may raise), where its two
/// edges go, as offsets past it, and whether its true edge is missing.
fn random_steps(specs: &[(u8, u8, u8, bool)]) -> Vec<Step> {
    let count = specs.len();
    let target = |at: usize, offset: u8| at + 1 + usize::from(offset) % (count - at);
    let mut predicates = 0;
    let mut fresh = || {
        predicates += 1;
        predicates - 1
    };
    specs
        .iter()
        .enumerate()
        .map(|(at, &(kind, first, second, dead))| match kind {
            0 => Step::Condition {
                predicate: fresh(),
                yes: (!dead).then(|| target(at, first)),
                no: target(at, second),
            },
            1 => Step::Effect {
                next: target(at, first),
                raises: None,
            },
            _ => Step::Effect {
                next: target(at, first),
                raises: Some((fresh(), target(at, second))),
            },
        })
        .collect()
}

fn random_behavior(steps: &[Step]) -> (Behavior, Vec<Predicate>) {
    let mut nodes = Vec::new();
    let mut predicates = Vec::new();
    let mut edges = BTreeSet::from([Edge {
        from: None,
        to: Some(node_id(0)),
        when: None,
    }]);
    let mut edge = |from: usize, to: usize, when: Option<EdgeWhen>| {
        edges.insert(Edge {
            from: Some(node_id(from)),
            to: (to < steps.len()).then(|| node_id(to)),
            when,
        });
    };
    for (at, step) in steps.iter().enumerate() {
        let (kind, stands_for, decides) = match step {
            Step::Condition { predicate, yes, no } => {
                let obligation = id(&format!("t/ob:o{at}"));
                predicates.push(Predicate {
                    id: predicate_id(*predicate),
                    from: PredicateFrom::Obligation(obligation.clone()),
                    name: None,
                });
                if let Some(yes) = yes {
                    edge(at, *yes, Some(EdgeWhen::True));
                }
                edge(at, *no, Some(EdgeWhen::False));
                let decides = BTreeSet::from([predicate_id(*predicate)]);
                (
                    NodeKind::Condition,
                    StandsFor::Obligation(obligation),
                    decides,
                )
            }
            Step::Effect { next, raises } => {
                edge(at, *next, None);
                let mut decides = BTreeSet::new();
                if let Some((predicate, to)) = raises {
                    let exception = External {
                        package: Package::Stdlib,
                        module: "m".to_owned(),
                        name: format!("E{predicate}"),
                    };
                    predicates.push(Predicate {
                        id: predicate_id(*predicate),
                        from: PredicateFrom::Raises {
                            node: node_id(at),
                            exception: exception.clone(),
                        },
                        name: None,
                    });
                    edge(at, *to, Some(EdgeWhen::Raises(exception)));
                    decides.insert(predicate_id(*predicate));
                }
                let effect = StandsFor::Effect(id(&format!("t/effect:e{at}")));
                (NodeKind::Write, effect, decides)
            }
        };
        nodes.push(Node {
            id: node_id(at),
            kind,
            stands_for,
            decides,
        });
    }
    let behavior = Behavior {
        id: id("t/beh:b"),
        port: id("t/port:p"),
        nodes,
        edges,
        summary: None,
    };
    (behavior, predicates)
}

/// The oracle (M23): the nodes the walk under `bits`, bit k the value of
/// predicate k, visits, and whether it leaves the behavior.
fn walk(steps: &[Step], bits: u32) -> (BTreeSet<usize>, bool) {
    let holds = |predicate: &usize| bits >> predicate & 1 == 1;
    let mut visited = BTreeSet::new();
    let mut at = 0;
    while at < steps.len() {
        visited.insert(at);
        at = match &steps[at] {
            Step::Condition { predicate, yes, no } if holds(predicate) => match yes {
                Some(to) => *to,
                None => return (visited, false),
            },
            Step::Condition { no, .. } => *no,
            Step::Effect {
                raises: Some((predicate, to)),
                ..
            } if holds(predicate) => *to,
            Step::Effect { next, .. } => *next,
        };
    }
    (visited, true)
}

fn one_or(mut operands: Vec<Guard>, join: fn(Vec<Guard>) -> Guard) -> Guard {
    if operands.len() == 1 {
        operands.remove(0)
    } else {
        join(operands)
    }
}

/// The guard that holds under `bits` alone, over `count` predicates.
fn minterm(bits: u32, count: usize) -> Guard {
    let literals = (0..count)
        .map(|predicate| {
            let literal = Guard::Pred(predicate_id(predicate));
            if bits >> predicate & 1 == 1 {
                literal
            } else {
                Guard::Not(Box::new(literal))
            }
        })
        .collect();
    one_or(literals, Guard::And)
}

proptest! {
    #[test]
    fn a_summary_from_the_full_partition_of_paths_always_passes(
        specs in prop::collection::vec((0u8..3, any::<u8>(), any::<u8>(), any::<bool>()), 1..=6),
        otherwise in any::<bool>(),
    ) {
        let steps = random_steps(&specs);
        let (behavior, predicates) = random_behavior(&steps);
        let count = predicates.len();
        let predicates: Vec<&Predicate> = predicates.iter().collect();
        let reach = Reach::new(&behavior, &predicates);
        let mut paths: BTreeMap<BTreeSet<usize>, Vec<u32>> = BTreeMap::new();
        for bits in 0..1u32 << count {
            let (visited, ends) = walk(&steps, bits);
            let valuation = BddValuation::new((0..count).map(|p| bits >> p & 1 == 1).collect());
            prop_assert_eq!(reach.feasible().eval_in(&valuation), ends);
            for (at, node) in behavior.nodes.iter().enumerate() {
                prop_assert_eq!(reach.reach(&node.id).eval_in(&valuation), visited.contains(&at));
            }
            if ends {
                paths.entry(visited).or_default().push(bits);
            }
        }
        let last = paths.len() - 1;
        let cases = paths
            .iter()
            .enumerate()
            .map(|(k, (visited, minterms))| CaseAnswer {
                name: format!("path {k}"),
                guard: if (otherwise || count == 0) && k == last {
                    String::new()
                } else {
                    let minterms = minterms.iter().map(|&bits| minterm(bits, count)).collect();
                    one_or(minterms, Guard::Or).to_string()
                },
                reaches: visited.iter().map(|&at| node_id(at).to_string()).collect(),
            })
            .collect();
        let checked = check_summary(&behavior, &predicates, &SummaryAnswer { cases });
        prop_assert!(checked.is_ok(), "{:#?}", checked.err());
    }
}
