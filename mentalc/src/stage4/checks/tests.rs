use std::collections::{BTreeMap, BTreeSet};

use biodivine_lib_bdd::BddValuation;
use mental_extract::Mechanical;
use mental_model::{
    Anchor, Behavior, Edge, EdgeWhen, External, Guard, Id, Lines, Node, NodeKind, Package, Port,
    PortKind, PortOn, Predicate, PredicateFrom, StandsFor, SummaryCase, Term, Transition,
    TransitionFrom, jsonl,
};
use proptest::prelude::*;

use super::reach::{Leaving, Reach};
use super::{Check, Failure, Phrases, check_name, check_summary, check_terms};
use crate::stage4::answer::{CaseAnswer, SummaryAnswer, TermAnswer, VocabularyAnswer};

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
    let retry = retry();
    let [missing, not_failed] = RETRY_REFUSED;
    let answer = retry.answer(&[
        missing,
        not_failed,
        (
            "queueing fails",
            "!$condition-report-is-none & !$condition-report-status-reportstatus-failed \
             & $callee-generate-report-delay-raises-operationalerror",
            REQUEUED,
        ),
        (
            "requeued",
            "!$condition-report-is-none & !$condition-report-status-reportstatus-failed \
             & !$callee-generate-report-delay-raises-operationalerror",
            REQUEUED,
        ),
    ]);
    (retry, answer)
}

fn retry() -> Subject {
    subject(
        "reports/command/beh:retry",
        "reports/command/pred:app-cli-retry-",
    )
}

const RETRY_REFUSED: [Written; 2] = [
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
];

const REQUEUED: &[&str] = &[
    "callee-s-get",
    "condition-report-is-none",
    "condition-report-status-reportstatus-failed",
    "write-receiver-report-status",
    "callee-s-commit",
    "callee-generate-report-delay",
];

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

/// report-jobs' six behaviors, each with its summary as a right answer
/// gives it.
fn reference_answers() -> [(Subject, SummaryAnswer); 6] {
    let get = get_report();
    let create = create_report();
    let (get_answer, create_answer) = (get_report_summary(&get), create_report_summary(&create));
    [
        (get, get_answer),
        (create, create_answer),
        retry_summary(),
        scheduler_summary(),
        generate_report_summary(),
        requeue_summary(),
    ]
}

/// report-jobs' summaries as right answers give them, by behavior.
pub(crate) fn reference_summaries() -> Vec<(Id, SummaryAnswer)> {
    (reference_answers().into_iter())
        .map(|(subject, answer)| (subject.behavior.id, answer))
        .collect()
}

#[test]
fn the_reference_summaries_pass_every_check() {
    for (subject, answer) in reference_answers() {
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
        "a case merging paths that leave by an exception and by returning",
        retry,
        &[
            RETRY_REFUSED[0],
            RETRY_REFUSED[1],
            (
                "requeued or not",
                "!$condition-report-is-none & !$condition-report-status-reportstatus-failed",
                REQUEUED,
            ),
        ],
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
            for assignment in &named {
                let keys: BTreeSet<&String> = assignment.keys().collect();
                let ids = subject.predicate_ids();
                assert_eq!(keys, ids.iter().collect(), "{label}: {failure:?}");
            }
            verify_claims(&subject, &subject.answer(cases), failure, &named);
        }
    }
}

/// What a failure of agreement or coverage says of the assignments it
/// names, in order: the text of the node or way of leaving it names, and
/// whether each assignment reaches it.
fn claim(failure: &Failure) -> Option<(&str, &'static [bool])> {
    let message = failure.message.as_str();
    let quoted = |after: &str| message.split_once(after)?.1.split('`').next();
    let between = |after: &str| message.split_once(after)?.1.split_once(" under `");
    if !matches!(failure.check, Check::Agreement | Check::Coverage) {
        None
    } else if let Some((leaving, _)) = between(" leaves by ") {
        Some((leaving, &[true, false]))
    } else if let Some(node) = quoted(" reaches `") {
        Some((node, &[true, false]))
    } else if let Some(node) = quoted(" leaves out `") {
        Some((node, &[true]))
    } else if message.starts_with("coverage: no case lists `") {
        Some((quoted(" lists `")?, &[true]))
    } else {
        Some((quoted(" lists `")?, &[false]))
    }
}

/// Checks that each assignment `failure` names falls among the paths of
/// the case it names, or of the whole behavior when it names none, and
/// reaches the node or takes the way of leaving its message names as the
/// message says.
fn verify_claims(
    subject: &Subject,
    answer: &SummaryAnswer,
    failure: &Failure,
    named: &[BTreeMap<String, bool>],
) {
    let Some((target, reaches)) = claim(failure) else {
        return;
    };
    let predicates: Vec<&Predicate> = subject.predicates.iter().collect();
    let reach = Reach::new(&subject.behavior, &predicates);
    let bdd = match reach
        .exits()
        .iter()
        .find(|(way, _)| way.to_string() == target)
    {
        Some((_, exit)) => exit,
        None => reach.reach(&id(target)),
    };
    let guards: Vec<(&str, Option<Guard>)> = answer
        .cases
        .iter()
        .map(|case| (case.name.as_str(), case.guard.parse().ok()))
        .collect();
    let blamed = failure
        .message
        .split_once("case `")
        .and_then(|(before, rest)| {
            let name = rest.split('`').next()?;
            (!before.ends_with("no ")).then_some(name)
        });
    let mut ids: Vec<&Id> = subject.predicates.iter().map(|p| &p.id).collect();
    ids.sort();
    assert_eq!(named.len(), reaches.len(), "{failure:?}");
    for (assignment, &reached) in named.iter().zip(reaches) {
        let valuation = BddValuation::new(ids.iter().map(|id| assignment[id.as_str()]).collect());
        let holds_for = |name: &str| match guards.iter().find(|(case, _)| *case == name) {
            Some((_, Some(guard))) => holds(guard, assignment),
            _ => !guards
                .iter()
                .any(|(_, guard)| guard.as_ref().is_some_and(|g| holds(g, assignment))),
        };
        assert!(reach.feasible().eval_in(&valuation), "{failure:?}");
        assert!(blamed.is_none_or(holds_for), "{failure:?}");
        assert_eq!(bdd.eval_in(&valuation), reached, "{failure:?}");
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
    let raised = "t/beh:b/n:call raises amqp.AmqpException=true, t/pred:timeout=false";
    let not_raised = "t/beh:b/n:call raises amqp.AmqpException=false, t/pred:timeout=false";
    let splits = [
        format!("leaves by returning under `{not_raised}` but not under `{raised}`"),
        format!(
            "leaves by raising `amqp.AmqpException` under `{raised}` but not under `{not_raised}`"
        ),
        format!("reaches `t/beh:b/n:write` under `{not_raised}` but not under `{raised}`"),
    ];
    assert_eq!(failures.len(), splits.len(), "{failures:#?}");
    for (failure, split) in failures.iter().zip(&splits) {
        assert_eq!(failure.check, Check::Agreement);
        assert!(failure.message.contains(split.as_str()), "{failure:?}");
    }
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

#[test]
fn nested_loops_no_path_reaches_are_unreached_in_any_node_order() {
    let behavior = jsonl::read::<Behavior>(concat!(
        r#"{"id":"t/beh:b","port":"t/port:p","nodes":["#,
        r#"{"id":"t/beh:b/n:write","kind":"write","effect":"t/effect:w"},"#,
        r#"{"id":"t/beh:b/n:inner","kind":"loop","obligation":"t/ob:i","decides":["t/pred:inner"]},"#,
        r#"{"id":"t/beh:b/n:outer","kind":"loop","obligation":"t/ob:o","decides":["t/pred:outer"]},"#,
        r#"{"id":"t/beh:b/n:body","kind":"write","effect":"t/effect:b"}],"#,
        r#""edges":[{"to":"t/beh:b/n:write"},"#,
        r#"{"from":"t/beh:b/n:body","to":"t/beh:b/n:inner"},"#,
        r#"{"from":"t/beh:b/n:inner","to":"t/beh:b/n:body","when":"iterate"},"#,
        r#"{"from":"t/beh:b/n:inner","to":"t/beh:b/n:outer","when":"done"},"#,
        r#"{"from":"t/beh:b/n:outer","when":"done"},"#,
        r#"{"from":"t/beh:b/n:outer","to":"t/beh:b/n:inner","when":"iterate"},"#,
        r#"{"from":"t/beh:b/n:write"}]}"#,
        "\n"
    ))
    .unwrap()
    .remove(0);
    let turns = |name: &str| Predicate {
        id: id(&format!("t/pred:{name}")),
        from: PredicateFrom::Turns(id(&format!("t/beh:b/n:{name}"))),
        name: None,
    };
    let (inner, outer) = (turns("inner"), turns("outer"));
    let reach = Reach::new(&behavior, &[&inner, &outer]);
    assert!(reach.feasible().is_true());
    assert!(reach.reach(&id("t/beh:b/n:write")).is_true());
    for node in ["inner", "outer", "body"] {
        assert!(reach.reach(&id(&format!("t/beh:b/n:{node}"))).is_false());
    }
}

/// What a step of a random behavior does. A target is a later step, or
/// out of the behavior when it is the count of steps.
enum Step {
    /// A condition on `predicate`; `yes` is `None` when its true edge is
    /// missing, a dead end no exit is reached from.
    Condition {
        predicate: usize,
        yes: Option<usize>,
        no: usize,
    },
    /// An effect, and for each exception it raises, in predicate order, the
    /// predicate it is raised under and its target.
    Effect {
        next: usize,
        raises: Vec<(usize, usize)>,
    },
    /// A loop that turns under `predicate` into its body, one effect whose
    /// edge goes back to the loop, and whose `done` edge goes to `done`.
    Loop { predicate: usize, done: usize },
}

pub(crate) fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

/// Predicate k's ID, padded so that ID order is the order of k.
fn predicate_id(index: usize) -> Id {
    id(&format!("t/pred:p{index:02}"))
}

/// The node of step k, or of a loop's body at its [`body_index`].
fn node_id(index: usize) -> Id {
    id(&format!("t/beh:b/n:n{index}"))
}

/// The index of loop step `at`'s body: past the steps and out, so that it
/// names no other node.
fn body_index(count: usize, at: usize) -> usize {
    count + 1 + at
}

fn node_index(node: &Id) -> usize {
    node.as_str().rsplit_once(":n").unwrap().1.parse().unwrap()
}

/// The exception raised under predicate k.
fn exception(predicate: usize) -> External {
    External {
        package: Package::Stdlib,
        module: "m".to_owned(),
        name: format!("E{predicate}"),
    }
}

/// The steps of a random behavior from `specs`: for each step, its kind (0
/// a condition, 1 an effect, 2 and 3 an effect that may raise one or two
/// exceptions, 4 a loop), where its edges go, as offsets past it, and
/// whether a condition's true edge is missing.
fn random_steps(specs: &[(u8, u8, u8, u8, bool)]) -> Vec<Step> {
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
        .map(|(at, &(kind, first, second, third, dead))| match kind {
            0 => Step::Condition {
                predicate: fresh(),
                yes: (!dead).then(|| target(at, first)),
                no: target(at, second),
            },
            1 => Step::Effect {
                next: target(at, first),
                raises: Vec::new(),
            },
            2 => Step::Effect {
                next: target(at, first),
                raises: vec![(fresh(), target(at, second))],
            },
            3 => Step::Effect {
                next: target(at, first),
                raises: vec![(fresh(), target(at, second)), (fresh(), target(at, third))],
            },
            _ => Step::Loop {
                predicate: fresh(),
                done: target(at, first),
            },
        })
        .collect()
}

fn random_behavior(steps: &[Step]) -> (Behavior, Vec<Predicate>) {
    let count = steps.len();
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
            to: (to != count).then(|| node_id(to)),
            when,
        });
    };
    let effect = |at: usize| StandsFor::Effect(id(&format!("t/effect:e{at}")));
    for (at, step) in steps.iter().enumerate() {
        let mut decides = BTreeSet::new();
        let (kind, stands_for) = match step {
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
                decides.insert(predicate_id(*predicate));
                (NodeKind::Condition, StandsFor::Obligation(obligation))
            }
            Step::Effect { next, raises } => {
                edge(at, *next, None);
                for &(predicate, to) in raises {
                    predicates.push(Predicate {
                        id: predicate_id(predicate),
                        from: PredicateFrom::Raises {
                            node: node_id(at),
                            exception: exception(predicate),
                        },
                        name: None,
                    });
                    edge(at, to, Some(EdgeWhen::Raises(exception(predicate))));
                    decides.insert(predicate_id(predicate));
                }
                (NodeKind::Write, effect(at))
            }
            Step::Loop { predicate, done } => {
                let body = body_index(count, at);
                predicates.push(Predicate {
                    id: predicate_id(*predicate),
                    from: PredicateFrom::Turns(node_id(at)),
                    name: None,
                });
                edge(at, body, Some(EdgeWhen::Iterate));
                edge(at, *done, Some(EdgeWhen::Done));
                edge(body, at, None);
                decides.insert(predicate_id(*predicate));
                nodes.push(Node {
                    id: node_id(body),
                    kind: NodeKind::Write,
                    stands_for: effect(body),
                    decides: BTreeSet::new(),
                });
                let obligation = id(&format!("t/ob:o{at}"));
                (NodeKind::Loop, StandsFor::Obligation(obligation))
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

/// The oracle (M23): under `bits`, bit k the value of predicate k, the
/// nodes the walk visits and how it leaves the behavior, `None` at a dead
/// end. A loop turns at most once: its body's edge back goes where `done`
/// goes.
fn walk(steps: &[Step], bits: u32) -> (BTreeSet<usize>, Option<Leaving>) {
    let holds = |predicate: usize| bits >> predicate & 1 == 1;
    let mut visited = BTreeSet::new();
    let mut at = 0;
    while at < steps.len() {
        visited.insert(at);
        at = match &steps[at] {
            Step::Condition { predicate, yes, no } if holds(*predicate) => match yes {
                Some(to) => *to,
                None => return (visited, None),
            },
            Step::Condition { no, .. } => *no,
            Step::Effect { next, raises } => match raises.iter().find(|(p, _)| holds(*p)) {
                Some(&(predicate, to)) if to == steps.len() => {
                    return (visited, Some(Leaving::Raises(exception(predicate))));
                }
                Some(&(_, to)) => to,
                None => *next,
            },
            Step::Loop { predicate, done } => {
                if holds(*predicate) {
                    visited.insert(body_index(steps.len(), at));
                }
                *done
            }
        };
    }
    (visited, Some(Leaving::Return))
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
        specs in prop::collection::vec(
            (0u8..5, any::<u8>(), any::<u8>(), any::<u8>(), any::<bool>()),
            1..=6,
        ),
        otherwise in any::<bool>(),
    ) {
        let steps = random_steps(&specs);
        let (behavior, predicates) = random_behavior(&steps);
        let count = predicates.len();
        let predicates: Vec<&Predicate> = predicates.iter().collect();
        let reach = Reach::new(&behavior, &predicates);
        let mut paths: BTreeMap<(BTreeSet<usize>, Leaving), Vec<u32>> = BTreeMap::new();
        for bits in 0..1u32 << count {
            let (visited, leaving) = walk(&steps, bits);
            let valuation = BddValuation::new((0..count).map(|p| bits >> p & 1 == 1).collect());
            prop_assert_eq!(reach.feasible().eval_in(&valuation), leaving.is_some());
            for node in &behavior.nodes {
                let visits = visited.contains(&node_index(&node.id));
                prop_assert_eq!(reach.reach(&node.id).eval_in(&valuation), visits);
            }
            for (way, exit) in reach.exits() {
                prop_assert_eq!(exit.eval_in(&valuation), leaving.as_ref() == Some(way));
            }
            if let Some(leaving) = leaving {
                paths.entry((visited, leaving)).or_default().push(bits);
            }
        }
        let last = paths.len() - 1;
        let cases = paths
            .iter()
            .enumerate()
            .map(|(k, ((visited, _), minterms))| CaseAnswer {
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

const ENTITIES: &str = include_str!("../../../../examples/report-jobs/model/entity.jsonl");
const STORES: &str = include_str!("../../../../examples/report-jobs/model/store.jsonl");
const PORTS: &str = include_str!("../../../../examples/report-jobs/model/port.jsonl");
const STATE_VARS: &str = include_str!("../../../../examples/report-jobs/model/state_var.jsonl");
const MACHINES: &str = include_str!("../../../../examples/report-jobs/model/machine.jsonl");
const MOVES: &str = include_str!("../../../../examples/report-jobs/model/move.jsonl");

/// report-jobs' sources the reference vocabulary quotes, by path.
pub(crate) const SOURCES: [(&str, &str); 4] = [
    (
        "src/app/api.py",
        include_str!("../../../../examples/report-jobs/src/app/api.py"),
    ),
    (
        "src/app/cli.py",
        include_str!("../../../../examples/report-jobs/src/app/cli.py"),
    ),
    (
        "src/app/models.py",
        include_str!("../../../../examples/report-jobs/src/app/models.py"),
    ),
    (
        "src/app/tasks.py",
        include_str!("../../../../examples/report-jobs/src/app/tasks.py"),
    ),
];

/// A term as the LLM answers it: the word, its sense, the path it is
/// anchored in, and the quote.
pub(crate) type WrittenTerm<'a> = (&'a str, &'a str, &'a str, &'a str);

/// report-jobs' vocabulary, as a right answer gives it.
pub(crate) const REFERENCE_VOCABULARY: [WrittenTerm; 18] = [
    (
        "report",
        "A request for a CSV of the orders between two dates, and the file built for it.",
        "src/app/models.py",
        "class Report(Base):",
    ),
    (
        "order",
        "A sale, with the date it was created and its total, that reports list.",
        "src/app/models.py",
        "class Order(Base):",
    ),
    (
        "report status",
        "Where a report is in its life: pending, running, done or failed.",
        "src/app/models.py",
        "class ReportStatus(enum.Enum):",
    ),
    (
        "pending",
        "Waiting for a worker to build it.",
        "src/app/models.py",
        "    PENDING = \"PENDING\"",
    ),
    (
        "running",
        "Claimed by a worker that is building it.",
        "src/app/models.py",
        "    RUNNING = \"RUNNING\"",
    ),
    (
        "done",
        "Built and uploaded, with the URL of its file.",
        "src/app/models.py",
        "    DONE = \"DONE\"",
    ),
    (
        "failed",
        "Given up on after the upload failed on every retry.",
        "src/app/models.py",
        "    FAILED = \"FAILED\"",
    ),
    (
        "idempotency key",
        "The key a client sends so that asking twice creates one report.",
        "src/app/models.py",
        "    idempotency_key = Column(String, unique=True, nullable=False)",
    ),
    (
        "date range",
        "The start and end dates a report covers, at most 366 days apart.",
        "src/app/api.py",
        "        raise HTTPException(400, \"date range longer than 366 days\")",
    ),
    (
        "queue",
        "Where report tasks wait for a worker.",
        "src/app/api.py",
        "        raise HTTPException(503, \"queue unavailable\")",
    ),
    (
        "retry",
        "Another try at building a report, by the worker or by an operator.",
        "src/app/cli.py",
        "def retry(report_id):",
    ),
    (
        "stuck",
        "Running for more than 15 minutes since its last update.",
        "src/app/tasks.py",
        "        stuck = s.query(Report).filter(Report.status == ReportStatus.RUNNING,\n                                       Report.updated_at < cutoff).all()",
    ),
    (
        "requeue",
        "To queue a report's task again.",
        "src/app/tasks.py",
        "def requeue_stuck():",
    ),
    (
        "bucket",
        "The S3 bucket report files are uploaded to.",
        "src/app/tasks.py",
        "BUCKET = os.environ[\"REPORTS_BUCKET\"]",
    ),
    (
        "webhook",
        "An address told when a report is done, if one is set.",
        "src/app/tasks.py",
        "WEBHOOK_URL = os.environ.get(\"WEBHOOK_URL\")",
    ),
    (
        "S3",
        "The object store report files are uploaded to.",
        "src/app/tasks.py",
        "s3 = boto3.client(\"s3\")",
    ),
    (
        "CSV",
        "The format of a report's file: one row per order.",
        "src/app/tasks.py",
        "        key = f\"reports/{report.id}.csv\"",
    ),
    (
        "cutoff",
        "The time before which a running report's last update makes it stuck.",
        "src/app/tasks.py",
        "    cutoff = datetime.utcnow() - timedelta(minutes=15)",
    ),
];

/// A name of each of report-jobs' records, as a right answer gives it.
pub(crate) const REFERENCE_NAMES: [(&str, &str); 53] = [
    ("reports/api", "Report API"),
    ("reports/command", "Operator command line"),
    ("reports/db", "Report and order database"),
    ("reports/scheduler", "Requeue schedule"),
    ("reports/worker", "Report worker"),
    ("reports/api/port:create-report", "Create a report"),
    (
        "reports/api/port:entry-task-app-tasks-generate-report",
        "Report generation task",
    ),
    ("reports/api/port:get-report", "Get a report"),
    ("reports/api/port:store-report", "Report table"),
    (
        "reports/command/port:entry-task-app-tasks-generate-report",
        "Report generation task",
    ),
    ("reports/command/port:retry", "Retry a failed report"),
    ("reports/command/port:store-report", "Report table"),
    ("reports/scheduler/port:requeue-stuck", "Requeue stuck jobs"),
    (
        "reports/worker/port:config-reports-bucket",
        "Reports bucket setting",
    ),
    (
        "reports/worker/port:config-webhook-url",
        "Webhook URL setting",
    ),
    (
        "reports/worker/port:entry-task-app-tasks-generate-report",
        "Report generation task",
    ),
    (
        "reports/worker/port:generate-report",
        "Generate a report and upload it to S3",
    ),
    ("reports/worker/port:requeue-stuck", "Requeue stuck jobs"),
    ("reports/worker/port:store-order", "Order table"),
    ("reports/worker/port:store-report", "Report table"),
    ("reports/db/store:report/var:status", "Report status"),
    (
        "reports/db/store:report/var:updated-at",
        "Last update of a report",
    ),
    (
        "reports/api/pred:app-api-create-report-callee-generate-report-delay-raises-operationalerror",
        "Task broker is down",
    ),
    (
        "reports/api/pred:app-api-create-report-callee-s-commit-raises-integrityerror",
        "Commit breaks a unique constraint",
    ),
    (
        "reports/api/pred:app-api-create-report-callee-s-query-filter-by-one-or-none-idempotency-key-idempotency-key",
        "Report with the same idempotency key",
    ),
    (
        "reports/api/pred:app-api-create-report-condition-existing",
        "An earlier report exists",
    ),
    (
        "reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366",
        "Span longer than 366 days",
    ),
    (
        "reports/api/pred:app-api-get-report-condition-report-is-none",
        "Report not found",
    ),
    (
        "reports/command/pred:app-cli-retry-callee-generate-report-delay-raises-operationalerror",
        "Task broker is down",
    ),
    (
        "reports/command/pred:app-cli-retry-condition-report-is-none",
        "No such report",
    ),
    (
        "reports/command/pred:app-cli-retry-condition-report-status-reportstatus-failed",
        "Report has failed",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all-order-created-between-report-start-report-end",
        "Order created in the report's dates",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror",
        "S3 upload fails",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-callee-self-retry-raises-retry",
        "Retry is raised",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-not-orders",
        "No orders on this page",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-report-is-none",
        "Report not found",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
        "Report status is not pending",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-report-status-reportstatus-pending-1",
        "Report is pending again",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-self-request-retries-self-max-retries",
        "Retries are used up",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-condition-webhook-url",
        "Webhook URL is set",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-loop-for-o-in-orders-turns",
        "More orders to write",
    ),
    (
        "reports/worker/pred:app-tasks-generate-report-loop-while-true-turns",
        "Another page to read",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-callee-generate-report-delay-raises-operationalerror",
        "Task broker is down",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-callee-s-query-filter-all-report-status-reportstatus-running",
        "Report is running",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-callee-s-query-filter-all-report-updated-at-cutoff",
        "Updated before the cutoff",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-loop-for-report-in-stuck-0-turns",
        "Another stuck report",
    ),
    (
        "reports/worker/pred:app-tasks-requeue-stuck-loop-for-report-in-stuck-1-turns",
        "Another stuck report to restart",
    ),
    (
        "reports/api/beh:create-report/move:callee-s-commit",
        "Store a new pending report",
    ),
    (
        "reports/command/beh:retry/move:callee-s-commit",
        "Reset a failed report to pending",
    ),
    (
        "reports/worker/beh:generate-report/move:callee-s-commit-0",
        "Claim a pending report as running",
    ),
    (
        "reports/worker/beh:generate-report/move:callee-s-commit-1",
        "Mark the report failed or pending",
    ),
    (
        "reports/worker/beh:generate-report/move:callee-s-commit-2",
        "Mark the report done",
    ),
    (
        "reports/worker/beh:requeue-stuck/move:callee-s-commit",
        "Reset each stuck report to pending",
    ),
];

/// report-jobs' stage 3 records, without their anchors.
pub(crate) fn derived() -> Mechanical {
    Mechanical {
        entities: jsonl::read(ENTITIES).unwrap(),
        stores: jsonl::read(STORES).unwrap(),
        ports: jsonl::read(PORTS).unwrap(),
        state_vars: jsonl::read(STATE_VARS).unwrap(),
        machines: jsonl::read(MACHINES).unwrap(),
        predicates: jsonl::read(PREDICATES).unwrap(),
        behaviors: jsonl::read(BEHAVIORS).unwrap(),
        moves: jsonl::read(MOVES).unwrap(),
        anchors: Vec::new(),
    }
}

/// Checks `terms` as the vocabulary of the system `reports` against
/// `files`, each a path and its text; the failure messages on failure.
fn check_vocabulary(
    terms: &[WrittenTerm],
    files: &[(&str, &str)],
) -> Result<Vec<(Term, Anchor)>, Vec<String>> {
    let answer = VocabularyAnswer {
        terms: terms
            .iter()
            .map(|&(term, sense, path, quote)| TermAnswer {
                term: term.to_owned(),
                sense: sense.to_owned(),
                path: path.to_owned(),
                quote: quote.to_owned(),
            })
            .collect(),
    };
    let files: Vec<(String, String)> = files
        .iter()
        .map(|&(path, text)| (path.to_owned(), text.to_owned()))
        .collect();
    check_terms(&answer, &id("reports"), "call", &files).map_err(|failures| {
        failures
            .into_iter()
            .map(|failure| {
                assert_eq!((failure.check, failure.case), (Check::Vocabulary, None));
                failure.message
            })
            .collect()
    })
}

pub(crate) fn reference_terms() -> Vec<Term> {
    let terms = check_vocabulary(&REFERENCE_VOCABULARY, &SOURCES).unwrap();
    terms.into_iter().map(|(term, _)| term).collect()
}

/// Checks `text` as the name of `record` in `derived`, with `terms`; the
/// failure message on failure.
fn check_name_of(
    record: &str,
    text: &str,
    terms: &[Term],
    derived: &Mechanical,
) -> Result<(), String> {
    check_name(&id(record), text, &Phrases::new(terms, derived), derived).map_err(|failure| {
        assert_eq!((failure.check, failure.case), (Check::Names, None));
        failure.message
    })
}

/// Checks `text` as the name of `record` in report-jobs, with its
/// reference vocabulary.
fn check_reference_name(record: &str, text: &str) -> Result<(), String> {
    check_name_of(record, text, &reference_terms(), &derived())
}

fn anchor(term: &str, path: &str, (first, last): (u32, u32), quote: &str) -> Anchor {
    Anchor {
        id: id(&format!("reports/term:{term}")),
        path: path.to_owned(),
        lines: Lines::new(first, last).unwrap(),
        quote: quote.to_owned(),
    }
}

#[test]
fn the_reference_names_and_terms_pass() {
    let terms = check_vocabulary(&REFERENCE_VOCABULARY, &SOURCES).unwrap();
    let (term, sense, path, quote) = REFERENCE_VOCABULARY[11];
    let stuck = Term {
        id: id("reports/term:stuck"),
        sense: sense.to_owned(),
        call: "call".to_owned(),
    };
    assert_eq!(terms[11], (stuck, anchor(term, path, (69, 70), quote)));
    let terms: Vec<Term> = terms.into_iter().map(|(term, _)| term).collect();
    let derived = derived();
    let named: BTreeSet<&str> = REFERENCE_NAMES.iter().map(|(record, _)| *record).collect();
    let records: BTreeSet<&str> = (derived.entities.iter().map(|e| &e.id))
        .chain(derived.ports.iter().map(|p| &p.id))
        .chain(derived.state_vars.iter().map(|v| &v.id))
        .chain(derived.predicates.iter().map(|p| &p.id))
        .chain(derived.moves.iter().map(|m| &m.id))
        .map(Id::as_str)
        .collect();
    assert_eq!(named, records);
    let failed: Vec<String> = REFERENCE_NAMES
        .iter()
        .filter_map(|(record, text)| check_name_of(record, text, &terms, &derived).err())
        .collect();
    assert_eq!(failed, Vec::<String>::new());
}

#[test]
fn a_term_quoting_text_not_in_its_file_fails_the_vocabulary_check() {
    let quote = "WEBHOOK = os.environ[\"WEBHOOK\"]";
    let term = ("webhook", "An address.", "src/app/tasks.py", quote);
    assert_eq!(
        check_vocabulary(&[term], &SOURCES),
        Err(vec![format!(
            "vocabulary: the term `webhook` quotes `{quote}`, which is not whole lines of \
             `src/app/tasks.py`, or there is no such file; quote the lines that use the term \
             as they stand"
        )])
    );
}

#[test]
fn a_term_quote_loses_one_trailing_newline() {
    let term = (
        "report",
        "A report.",
        "src/app/models.py",
        "class Report(Base):\n",
    );
    let anchors: Vec<Anchor> = check_vocabulary(&[term], &SOURCES)
        .unwrap()
        .into_iter()
        .map(|(_, anchor)| anchor)
        .collect();
    assert_eq!(
        anchors,
        [anchor(
            "report",
            "src/app/models.py",
            (16, 16),
            "class Report(Base):"
        )]
    );
}

#[test]
fn a_term_anchors_at_its_first_match() {
    let terms = [
        ("retry", "Another try.", "a.py", "retry"),
        ("requeue", "Queue again.", "b.py", "requeue"),
    ];
    let files = [
        ("a.py", "x\nretry\nretry\n"),
        ("b.py", "requeue\nrequeue\n"),
    ];
    let anchors: Vec<Anchor> = check_vocabulary(&terms, &files)
        .unwrap()
        .into_iter()
        .map(|(_, anchor)| anchor)
        .collect();
    assert_eq!(
        anchors,
        [
            anchor("retry", "a.py", (2, 2), "retry"),
            anchor("requeue", "b.py", (1, 1), "requeue"),
        ]
    );
}

#[test]
fn a_term_quoting_nothing_fails_the_vocabulary_check() {
    let term = ("retry", "Another try.", "src/app/cli.py", " \n");
    assert_eq!(
        check_vocabulary(&[term], &SOURCES),
        Err(vec![
            "vocabulary: the term `retry` quotes nothing; quote the lines that use the term as \
             they stand"
                .to_owned()
        ])
    );
}

#[test]
fn a_term_without_a_letter_fails_the_vocabulary_check() {
    let term = (
        "366",
        "The longest range.",
        "src/app/api.py",
        "app = FastAPI()",
    );
    assert_eq!(
        check_vocabulary(&[term], &SOURCES),
        Err(vec![
            "vocabulary: the term `366` has no ASCII letter to make its ID from; write the word \
             as the code spells it"
                .to_owned()
        ])
    );
}

#[test]
fn every_term_after_the_first_with_one_id_fails_the_vocabulary_check() {
    let term = |word| {
        (
            word,
            "A report.",
            "src/app/models.py",
            "class Report(Base):",
        )
    };
    assert_eq!(
        check_vocabulary(&[term("report"), term("Report"), term("REPORT")], &SOURCES),
        Err(["Report", "REPORT"]
            .map(|word| format!(
                "vocabulary: the term `{word}` has the ID `reports/term:report`, as the term \
                 `report` does; keep one of them"
            ))
            .to_vec())
    );
}

#[test]
fn a_name_mentioning_a_store_its_record_does_not_touch_fails_the_name_check() {
    assert_eq!(
        check_reference_name(
            "reports/api/port:get-report",
            "Fetch a report and its order from S3"
        ),
        Err("names: the name `Fetch a report and its order from S3` of \
             `reports/api/port:get-report` says `order`, `s3`, which the record does not read, \
             write or reach; name only what it touches"
            .to_owned())
    );
}

#[test]
fn a_name_using_a_word_of_its_own_footprint_passes() {
    assert_eq!(
        check_reference_name(
            "reports/worker/port:generate-report",
            "Upload an order report to S3"
        ),
        Ok(())
    );
}

#[test]
fn a_name_with_a_word_no_term_or_code_name_has_passes() {
    assert_eq!(
        check_reference_name("reports/api/port:get-report", "Look up a document"),
        Ok(())
    );
}

#[test]
fn a_code_name_or_term_matches_only_as_its_whole_phrase() {
    for (record, text) in [
        ("reports/api/port:get-report", "Look at a report"),
        (
            "reports/worker/port:generate-report",
            "Create the report file and upload it",
        ),
        (
            "reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror",
            "Upload fails at S3",
        ),
    ] {
        assert_eq!(check_reference_name(record, text), Ok(()), "{text}");
    }
}

#[test]
fn a_record_reading_a_store_may_name_its_state_variables() {
    for text in [
        "Get the report status",
        "Get when the report was updated at",
    ] {
        assert_eq!(
            check_reference_name("reports/api/port:get-report", text),
            Ok(()),
            "{text}"
        );
    }
}

#[test]
fn a_phrase_no_record_touches_passes() {
    for (record, text) in [
        ("reports/api/port:create-report", "Queue a new report"),
        (
            "reports/api/port:create-report",
            "Create a report for a date range",
        ),
        (
            "reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366",
            "Date range longer than 366 days",
        ),
        (
            "reports/worker/port:generate-report",
            "Build the CSV of orders and upload it to S3",
        ),
    ] {
        assert_eq!(check_reference_name(record, text), Ok(()), "{text}");
    }
}

#[test]
fn plural_forms_are_not_matched() {
    let record = "reports/api/port:get-report";
    assert_eq!(
        check_reference_name(record, "Get an order"),
        Err(format!(
            "names: the name `Get an order` of `{record}` says `order`, which the record does \
             not read, write or reach; name only what it touches"
        ))
    );
    assert_eq!(check_reference_name(record, "Get orders"), Ok(()));
}

#[test]
fn a_name_without_a_letter_fails_the_name_check() {
    assert_eq!(
        check_reference_name("reports/api/port:get-report", "404"),
        Err(
            "names: the name `404` of `reports/api/port:get-report` has no ASCII letter; name \
             the record in words"
                .to_owned()
        )
    );
}

#[test]
fn a_named_target_is_a_code_name_by_its_literal() {
    let mut derived = derived();
    derived.ports.push(Port {
        id: id("reports/worker/port:named-audit-log"),
        kind: PortKind::Required {
            on: PortOn::Named("audit-log".to_owned()),
            effects: BTreeSet::from([id(
                "reports/unit:reports/effect:app-tasks-generate-report-callee-requests-post",
            )]),
        },
        name: None,
    });
    let text = "Send to the audit log";
    assert_eq!(
        check_name_of("reports/worker/port:generate-report", text, &[], &derived),
        Ok(())
    );
    assert_eq!(
        check_name_of("reports/api/port:get-report", text, &[], &derived),
        Err(
            "names: the name `Send to the audit log` of `reports/api/port:get-report` says \
             `audit log`, which the record does not read, write or reach; name only what it \
             touches"
                .to_owned()
        )
    );
}

#[test]
fn a_name_may_say_the_value_its_record_writes() {
    let record = "reports/command/beh:retry/move:callee-s-commit";
    let text = "Mark the report archived";
    let archived = Term {
        id: id("reports/term:archived"),
        sense: "Kept but no longer served.".to_owned(),
        call: "call".to_owned(),
    };
    let mut derived = derived();
    let archive = |by: &str| Transition {
        from: TransitionFrom::Any,
        to: Some(mental_model::Written::Literal("archived".to_owned())),
        by: id(&format!("reports/unit:reports/effect:{by}")),
    };
    derived.machines[0].transitions.insert(archive(
        "app-tasks-requeue-stuck-write-receiver-report-status",
    ));
    assert_eq!(
        check_name_of(record, text, std::slice::from_ref(&archived), &derived),
        Err(format!(
            "names: the name `{text}` of `{record}` says `archived`, which the record does not \
             read, write or reach; name only what it touches"
        ))
    );
    derived.machines[0]
        .transitions
        .insert(archive("app-cli-retry-write-receiver-report-status"));
    assert_eq!(check_name_of(record, text, &[archived], &derived), Ok(()));
}
