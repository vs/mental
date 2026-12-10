//! The JSONL format, frozen: a small model with every record kind and every
//! form of each field. A change here is a change of the format.

use std::collections::BTreeSet;

use mental_model::{
    Anchor, Behavior, BuildUnit, Checker, Definition, Edge, EdgeWhen, Entity, EntityKind, Evidence,
    External, Guard, Id, IsolationFrom, IsolationLevel, Lines, Lock, Machine, Move, Name, Node,
    NodeKind, Origin, Outcome, Package, Pin, Port, PortKind, PortOn, Predicate, PredicateFrom,
    Python, PythonFrom, Reason, Site, SiteKind, Source, StandsFor, StateVar, Store, Summary,
    SummaryCase, Term, Transition, TransitionFrom, Verdict, Written, jsonl,
};

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test writes valid IDs")
}

/// A fact of report-jobs' build unit, as the sample's `U/` shortens it.
fn fact(rest: &str) -> Id {
    id(&format!("reports/unit:reports/{rest}"))
}

fn units() -> Vec<BuildUnit> {
    vec![
        BuildUnit {
            id: id("shop/unit:shop"),
            dir: ".".to_owned(),
            roots: BTreeSet::from(["src".to_owned()]),
            python: Some(Python {
                version: "3.12".to_owned(),
                from: PythonFrom::PythonVersionFile,
            }),
            requires_python: Some(">=3.12".to_owned()),
            lock: Some(Lock {
                path: "uv.lock".to_owned(),
                version: 1,
            }),
            environment: Some(".venv".to_owned()),
            source: Source::Extractor,
        },
        BuildUnit {
            id: id("shop/unit:admin"),
            dir: "admin".to_owned(),
            roots: BTreeSet::from([".".to_owned()]),
            python: Some(Python {
                version: "3.13.1".to_owned(),
                from: PythonFrom::Pyvenv,
            }),
            requires_python: None,
            lock: None,
            environment: None,
            source: Source::Extractor,
        },
    ]
}

fn pins() -> Vec<Pin> {
    let pin = |name: &str, origin| Pin {
        id: id(&format!("shop/unit:shop/pin:{name}")),
        package: name.to_owned(),
        version: "1.0.0".to_owned(),
        origin,
        source: Source::Extractor,
    };
    vec![
        pin(
            "requests",
            Origin::Registry("https://pypi.org/simple".to_owned()),
        ),
        pin(
            "flask",
            Origin::Git {
                url: "https://github.com/pallets/flask".to_owned(),
                commit: "2f0c62f5e6e290843f03c1fa70817c7a3c7fd661".to_owned(),
            },
        ),
        pin("tools", Origin::Path("../tools".to_owned())),
        pin(
            "wheel",
            Origin::Url("https://example.com/wheel-1.0.0-py3-none-any.whl".to_owned()),
        ),
    ]
}

fn sites() -> Vec<Site> {
    let site = |slug: &str, kind, outcome| Site {
        id: id(&format!("shop/unit:shop/site:{slug}")),
        kind,
        outcome,
        checker: Checker {
            name: "ty".to_owned(),
            version: "0.0.105".to_owned(),
        },
        source: Source::Extractor,
    };
    let resolved = |module: &str, name: &str| {
        Outcome::Resolved(Definition {
            module: module.to_owned(),
            name: name.to_owned(),
        })
    };
    let unresolved = |reason| Outcome::Unresolved { reason };
    vec![
        site(
            "shop-import-shop-db",
            SiteKind::Import,
            resolved("shop.db", ""),
        ),
        site(
            "shop-api-create-decorator-app-post",
            SiteKind::Decorator,
            Outcome::External(External {
                package: Package::Pin(id("shop/unit:shop/pin:fastapi")),
                module: "fastapi.applications".to_owned(),
                name: "FastAPI.post".to_owned(),
            }),
        ),
        site(
            "shop-api-create-callee-s-commit-0",
            SiteKind::Callee,
            unresolved(Reason::NoType),
        ),
        site(
            "shop-models-order-base-class-base",
            SiteKind::BaseClass,
            resolved("shop.models", "Base"),
        ),
        site(
            "shop-api-create-write-receiver-order-status",
            SiteKind::WriteReceiver,
            resolved("shop.models", "Order"),
        ),
        site(
            "shop-api-create-escape-order",
            SiteKind::Escape,
            resolved("shop.models", "Order"),
        ),
        site(
            "shop-api-create-handler-type-timeout",
            SiteKind::HandlerType,
            Outcome::External(External {
                package: Package::Stdlib,
                module: "builtins".to_owned(),
                name: "TimeoutError".to_owned(),
            }),
        ),
    ]
}

fn anchors() -> Vec<Anchor> {
    vec![Anchor {
        id: id("shop/unit:shop/pin:requests"),
        path: "uv.lock".to_owned(),
        lines: Lines::new(12, 13).expect("12 to 13 is a range of lines"),
        quote: "name = \"requests\"\nversion = \"1.0.0\"".to_owned(),
    }]
}

#[test]
fn format_version() {
    insta::assert_snapshot!(jsonl::format_json(), @r#"{"version":5}"#);
}

#[test]
fn build_units() {
    let text = jsonl::write(&units());
    assert_eq!(jsonl::read::<BuildUnit>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:admin","dir":"admin","roots":["."],"python":{"version":"3.13.1","from":"pyvenv.cfg"},"source":"extractor"}
    {"id":"shop/unit:shop","dir":".","roots":["src"],"python":{"version":"3.12","from":".python-version"},"requires_python":">=3.12","lock":{"path":"uv.lock","version":1},"environment":".venv","source":"extractor"}
    "#);
}

#[test]
fn pins_with_every_origin() {
    let text = jsonl::write(&pins());
    assert_eq!(jsonl::read::<Pin>(&text).unwrap().len(), 4);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/pin:flask","package":"flask","version":"1.0.0","origin":{"git":{"url":"https://github.com/pallets/flask","commit":"2f0c62f5e6e290843f03c1fa70817c7a3c7fd661"}},"source":"extractor"}
    {"id":"shop/unit:shop/pin:requests","package":"requests","version":"1.0.0","origin":{"registry":"https://pypi.org/simple"},"source":"extractor"}
    {"id":"shop/unit:shop/pin:tools","package":"tools","version":"1.0.0","origin":{"path":"../tools"},"source":"extractor"}
    {"id":"shop/unit:shop/pin:wheel","package":"wheel","version":"1.0.0","origin":{"url":"https://example.com/wheel-1.0.0-py3-none-any.whl"},"source":"extractor"}
    "#);
}

#[test]
fn sites_of_every_kind() {
    let text = jsonl::write(&sites());
    assert_eq!(jsonl::read::<Site>(&text).unwrap().len(), 7);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/site:shop-api-create-callee-s-commit-0","kind":"callee","outcome":{"unresolved":{"reason":"no_type"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-api-create-decorator-app-post","kind":"decorator","outcome":{"external":{"package":{"pin":"shop/unit:shop/pin:fastapi"},"module":"fastapi.applications","name":"FastAPI.post"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-api-create-escape-order","kind":"escape","outcome":{"resolved":{"module":"shop.models","name":"Order"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-api-create-handler-type-timeout","kind":"handler-type","outcome":{"external":{"package":"stdlib","module":"builtins","name":"TimeoutError"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-api-create-write-receiver-order-status","kind":"write-receiver","outcome":{"resolved":{"module":"shop.models","name":"Order"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-import-shop-db","kind":"import","outcome":{"resolved":{"module":"shop.db"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    {"id":"shop/unit:shop/site:shop-models-order-base-class-base","kind":"base-class","outcome":{"resolved":{"module":"shop.models","name":"Base"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}
    "#);
}

#[test]
fn anchors_of_records() {
    let text = jsonl::write(&anchors());
    assert_eq!(jsonl::read::<Anchor>(&text).unwrap().len(), 1);
    insta::assert_snapshot!(text, @r#"{"id":"shop/unit:shop/pin:requests","path":"uv.lock","lines":[12,13],"quote":"name = \"requests\"\nversion = \"1.0.0\""}"#);
}

/// The file of `records`, which reads back to the same records, sorted.
fn written<T>(records: &[T]) -> String
where
    T: serde::Serialize + serde::de::DeserializeOwned + Ord + Clone + std::fmt::Debug,
{
    let text = jsonl::write(records);
    let mut sorted = records.to_vec();
    sorted.sort();
    assert_eq!(jsonl::read::<T>(&text), Ok(sorted));
    text
}

fn member(name: &str) -> Written {
    Written::Member(Definition {
        module: "app.models".to_owned(),
        name: name.to_owned(),
    })
}

/// The stage 3 records below are those of the milestone 3 sample
/// (`docs/plans/milestone-3-sample.md`), with its shortened IDs written out.
#[test]
fn entities_of_report_jobs() {
    let service = |name: &str| Entity {
        id: id(&format!("reports/{name}")),
        kind: EntityKind::Service {
            unit: id("reports/unit:reports"),
        },
        name: None,
    };
    let records = [
        service("api"),
        service("worker"),
        service("scheduler"),
        service("command"),
        Entity {
            id: id("reports/db"),
            kind: EntityKind::System,
            name: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/api","kind":{"service":{"unit":"reports/unit:reports"}}}
    {"id":"reports/command","kind":{"service":{"unit":"reports/unit:reports"}}}
    {"id":"reports/db","kind":"system"}
    {"id":"reports/scheduler","kind":{"service":{"unit":"reports/unit:reports"}}}
    {"id":"reports/worker","kind":{"service":{"unit":"reports/unit:reports"}}}
    "#);
}

#[test]
fn stores_of_report_jobs() {
    let records = [
        Store {
            id: id("reports/db/store:report"),
            stored: fact("stored:app-models-report"),
        },
        Store {
            id: id("reports/db/store:order"),
            stored: fact("stored:app-models-order"),
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/db/store:order","stored":"reports/unit:reports/stored:app-models-order"}
    {"id":"reports/db/store:report","stored":"reports/unit:reports/stored:app-models-report"}
    "#);
}

#[test]
fn ports_provided_and_required() {
    let required = |port: &str, on, effects: &[&str]| Port {
        id: id(port),
        kind: PortKind::Required {
            on,
            effects: effects
                .iter()
                .map(|slug| fact(&format!("effect:{slug}")))
                .collect(),
        },
        name: None,
    };
    let records = [
        Port {
            id: id("reports/api/port:create-report"),
            kind: PortKind::Provided {
                entry: fact("entry:route-app-api-create-report"),
            },
            name: None,
        },
        required(
            "reports/api/port:store-report",
            PortOn::Store(id("reports/db/store:report")),
            &[
                "app-api-create-report-callee-s-add",
                "app-api-create-report-callee-s-query-filter-by-one-or-none",
                "app-api-get-report-callee-s-get",
            ],
        ),
        required(
            "reports/api/port:entry-task-app-tasks-generate-report",
            PortOn::Entry(fact("entry:task-app-tasks-generate-report")),
            &["app-api-create-report-callee-generate-report-delay"],
        ),
        required(
            "reports/worker/port:config-webhook-url",
            PortOn::Config(fact("config:webhook-url")),
            &["app-tasks-generate-report-callee-requests-post"],
        ),
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/api/port:create-report","kind":{"provided":{"entry":"reports/unit:reports/entry:route-app-api-create-report"}}}
    {"id":"reports/api/port:entry-task-app-tasks-generate-report","kind":{"required":{"on":{"entry":"reports/unit:reports/entry:task-app-tasks-generate-report"},"effects":["reports/unit:reports/effect:app-api-create-report-callee-generate-report-delay"]}}}
    {"id":"reports/api/port:store-report","kind":{"required":{"on":{"store":"reports/db/store:report"},"effects":["reports/unit:reports/effect:app-api-create-report-callee-s-add","reports/unit:reports/effect:app-api-create-report-callee-s-query-filter-by-one-or-none","reports/unit:reports/effect:app-api-get-report-callee-s-get"]}}}
    {"id":"reports/worker/port:config-webhook-url","kind":{"required":{"on":{"config":"reports/unit:reports/config:webhook-url"},"effects":["reports/unit:reports/effect:app-tasks-generate-report-callee-requests-post"]}}}
    "#);
}

#[test]
fn state_vars_with_and_without_a_domain() {
    let records = [
        StateVar {
            id: id("reports/db/store:report/var:status"),
            field: fact("field:app-models-report-status"),
            domain: ["PENDING", "RUNNING", "DONE", "FAILED"]
                .map(|name| member(&format!("ReportStatus.{name}")))
                .into(),
            name: None,
        },
        StateVar {
            id: id("reports/db/store:report/var:updated-at"),
            field: fact("field:app-models-report-updated-at"),
            domain: BTreeSet::new(),
            name: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/db/store:report/var:status","field":"reports/unit:reports/field:app-models-report-status","domain":[{"member":{"module":"app.models","name":"ReportStatus.DONE"}},{"member":{"module":"app.models","name":"ReportStatus.FAILED"}},{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}}]}
    {"id":"reports/db/store:report/var:updated-at","field":"reports/unit:reports/field:app-models-report-updated-at"}
    "#);
}

#[test]
fn the_machine_of_status() {
    let status = |name: &str| member(&format!("ReportStatus.{name}"));
    let transition = |from, to: &str, by: &str| Transition {
        from,
        to: Some(status(to)),
        by: fact(&format!("effect:app-{by}")),
    };
    let from = |name: &str| TransitionFrom::Value(status(name));
    let records = [Machine {
        id: id("reports/db/store:report/var:status/machine:status"),
        transitions: [
            transition(
                TransitionFrom::None,
                "PENDING",
                "api-create-report-callee-s-add",
            ),
            transition(
                from("FAILED"),
                "PENDING",
                "cli-retry-write-receiver-report-status",
            ),
            transition(
                from("PENDING"),
                "RUNNING",
                "tasks-generate-report-write-receiver-report-status-0",
            ),
            transition(
                from("RUNNING"),
                "DONE",
                "tasks-generate-report-write-receiver-report-status-2",
            ),
            transition(
                from("RUNNING"),
                "FAILED",
                "tasks-generate-report-write-receiver-report-status-1",
            ),
            transition(
                from("RUNNING"),
                "PENDING",
                "tasks-generate-report-write-receiver-report-status-1",
            ),
            transition(
                from("RUNNING"),
                "PENDING",
                "tasks-requeue-stuck-write-receiver-report-status",
            ),
        ]
        .into(),
    }];
    insta::assert_snapshot!(written(&records), @r#"{"id":"reports/db/store:report/var:status/machine:status","transitions":[{"from":"none","to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"by":"reports/unit:reports/effect:app-api-create-report-callee-s-add"},{"from":{"member":{"module":"app.models","name":"ReportStatus.FAILED"}},"to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"by":"reports/unit:reports/effect:app-cli-retry-write-receiver-report-status"},{"from":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"by":"reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-0"},{"from":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.DONE"}},"by":"reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-2"},{"from":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.FAILED"}},"by":"reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-1"},{"from":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"by":"reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-1"},{"from":{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}},"to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"by":"reports/unit:reports/effect:app-tasks-requeue-stuck-write-receiver-report-status"}]}"#);
}

/// A transition from any value, to a value no fact names.
#[test]
fn a_transition_from_any_value_to_an_unknown_one() {
    let records = [Machine {
        id: id("reports/db/store:report/var:status/machine:status"),
        transitions: [Transition {
            from: TransitionFrom::Any,
            to: None,
            by: fact("effect:app-tasks-reset-write-receiver-report-status"),
        }]
        .into(),
    }];
    insta::assert_snapshot!(written(&records), @r#"{"id":"reports/db/store:report/var:status/machine:status","transitions":[{"from":"any","by":"reports/unit:reports/effect:app-tasks-reset-write-receiver-report-status"}]}"#);
}

#[test]
fn predicates_of_a_condition_and_a_filter() {
    let records = [
        Predicate {
            id: id(
                "reports/worker/pred:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
            ),
            from: PredicateFrom::Obligation(fact(
                "ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
            )),
            name: None,
        },
        Predicate {
            id: id(
                "reports/worker/pred:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all-order-created-between-report-start-report-end",
            ),
            from: PredicateFrom::Filter {
                effect: fact(
                    "effect:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all",
                ),
                text: "Order.created.between(report.start, report.end)".to_owned(),
            },
            name: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/worker/pred:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all-order-created-between-report-start-report-end","from":{"filter":{"effect":"reports/unit:reports/effect:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all","text":"Order.created.between(report.start, report.end)"}}}
    {"id":"reports/worker/pred:app-tasks-generate-report-condition-report-status-reportstatus-pending-0","from":{"obligation":"reports/unit:reports/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0"}}
    "#);
}

#[test]
fn predicates_of_an_exception_and_a_loop_turn() {
    let behavior = "reports/worker/beh:generate-report";
    let records = [
        Predicate {
            id: id(
                "reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror",
            ),
            from: PredicateFrom::Raises {
                node: id(&format!("{behavior}/n:callee-s3-put-object")),
                exception: External {
                    package: Package::Pin(fact("pin:botocore")),
                    module: "botocore.exceptions".to_owned(),
                    name: "ClientError".to_owned(),
                },
            },
            name: None,
        },
        Predicate {
            id: id("reports/worker/pred:app-tasks-generate-report-loop-while-true-turns"),
            from: PredicateFrom::Turns(id(&format!("{behavior}/n:loop-while-true"))),
            name: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror","from":{"raises":{"node":"reports/worker/beh:generate-report/n:callee-s3-put-object","exception":{"package":{"pin":"reports/unit:reports/pin:botocore"},"module":"botocore.exceptions","name":"ClientError"}}}}
    {"id":"reports/worker/pred:app-tasks-generate-report-loop-while-true-turns","from":{"turns":"reports/worker/beh:generate-report/n:loop-while-true"}}
    "#);
}

fn node(behavior: &str, slug: &str, kind: NodeKind, stands_for: StandsFor) -> Node {
    Node {
        id: id(&format!("{behavior}/n:{slug}")),
        kind,
        stands_for,
        decides: BTreeSet::new(),
    }
}

fn edge(behavior: &str, from: Option<&str>, to: Option<&str>, when: Option<EdgeWhen>) -> Edge {
    Edge {
        from: from.map(|slug| id(&format!("{behavior}/n:{slug}"))),
        to: to.map(|slug| id(&format!("{behavior}/n:{slug}"))),
        when,
    }
}

/// The scheduler's behavior whole, and the first nodes and edges the sample
/// shows of `generate_report`'s.
#[test]
fn behaviors_with_their_nodes_and_edges() {
    let scheduler = "reports/scheduler/beh:requeue-stuck";
    let worker = "reports/worker/beh:generate-report";
    let records = [
        Behavior {
            id: id(scheduler),
            port: id("reports/scheduler/port:requeue-stuck"),
            nodes: vec![node(
                scheduler,
                "task-app-tasks-requeue-stuck",
                NodeKind::Send,
                StandsFor::Starts(fact("entry:task-app-tasks-requeue-stuck")),
            )],
            edges: [
                edge(scheduler, None, Some("task-app-tasks-requeue-stuck"), None),
                edge(scheduler, Some("task-app-tasks-requeue-stuck"), None, None),
            ]
            .into(),
            summary: None,
        },
        Behavior {
            id: id(worker),
            port: id("reports/worker/port:generate-report"),
            nodes: vec![
                node(
                    worker,
                    "callee-s-get",
                    NodeKind::Read,
                    StandsFor::Effect(fact("effect:app-tasks-generate-report-callee-s-get")),
                ),
                Node {
                    decides: BTreeSet::from([id(
                        "reports/worker/pred:app-tasks-generate-report-condition-report-is-none",
                    )]),
                    ..node(
                        worker,
                        "condition-report-is-none",
                        NodeKind::Condition,
                        StandsFor::Obligation(fact(
                            "ob:app-tasks-generate-report-condition-report-is-none",
                        )),
                    )
                },
            ],
            edges: [
                edge(worker, None, Some("callee-s-get"), None),
                edge(worker, Some("callee-requests-post"), None, None),
                edge(
                    worker,
                    Some("callee-s3-put-object"),
                    Some("handler-clienterror"),
                    Some(EdgeWhen::Raises(External {
                        package: Package::Pin(fact("pin:botocore")),
                        module: "botocore.exceptions".to_owned(),
                        name: "ClientError".to_owned(),
                    })),
                ),
                edge(
                    worker,
                    Some("condition-not-orders"),
                    Some("exit-break"),
                    Some(EdgeWhen::True),
                ),
            ]
            .into(),
            summary: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/scheduler/beh:requeue-stuck","port":"reports/scheduler/port:requeue-stuck","nodes":[{"id":"reports/scheduler/beh:requeue-stuck/n:task-app-tasks-requeue-stuck","kind":"send","starts":"reports/unit:reports/entry:task-app-tasks-requeue-stuck"}],"edges":[{"to":"reports/scheduler/beh:requeue-stuck/n:task-app-tasks-requeue-stuck"},{"from":"reports/scheduler/beh:requeue-stuck/n:task-app-tasks-requeue-stuck"}]}
    {"id":"reports/worker/beh:generate-report","port":"reports/worker/port:generate-report","nodes":[{"id":"reports/worker/beh:generate-report/n:callee-s-get","kind":"read","effect":"reports/unit:reports/effect:app-tasks-generate-report-callee-s-get"},{"id":"reports/worker/beh:generate-report/n:condition-report-is-none","kind":"condition","obligation":"reports/unit:reports/ob:app-tasks-generate-report-condition-report-is-none","decides":["reports/worker/pred:app-tasks-generate-report-condition-report-is-none"]}],"edges":[{"to":"reports/worker/beh:generate-report/n:callee-s-get"},{"from":"reports/worker/beh:generate-report/n:callee-requests-post"},{"from":"reports/worker/beh:generate-report/n:callee-s3-put-object","to":"reports/worker/beh:generate-report/n:handler-clienterror","when":{"raises":{"package":{"pin":"reports/unit:reports/pin:botocore"},"module":"botocore.exceptions","name":"ClientError"}}},{"from":"reports/worker/beh:generate-report/n:condition-not-orders","to":"reports/worker/beh:generate-report/n:exit-break","when":"true"}]}
    "#);
}

/// The other edges of `generate_report`'s table in the sample, and the call
/// node of report-jobs-java's worker with the condition before it.
#[test]
fn a_call_node_and_the_other_edges() {
    let worker = "reports/worker/beh:generate-report";
    let java = "reports/worker/beh:generatereport";
    let records = [
        Behavior {
            id: id(worker),
            port: id("reports/worker/port:generate-report"),
            nodes: vec![
                node(
                    worker,
                    "loop-for-o-in-orders",
                    NodeKind::Loop,
                    StandsFor::Obligation(fact(
                        "ob:app-tasks-generate-report-loop-for-o-in-orders",
                    )),
                ),
                node(
                    worker,
                    "exit-raise",
                    NodeKind::Exit,
                    StandsFor::Obligation(fact("ob:app-tasks-generate-report-exit-raise")),
                ),
            ],
            edges: [
                edge(
                    worker,
                    Some("condition-not-orders"),
                    Some("loop-for-o-in-orders"),
                    Some(EdgeWhen::False),
                ),
                edge(worker, Some("exit-raise"), None, Some(EdgeWhen::Raise)),
                edge(
                    worker,
                    Some("loop-for-o-in-orders"),
                    Some("loop-for-o-in-orders"),
                    Some(EdgeWhen::Iterate),
                ),
                edge(
                    worker,
                    Some("loop-for-o-in-orders"),
                    Some("loop-while-true"),
                    Some(EdgeWhen::Done),
                ),
            ]
            .into(),
            summary: None,
        },
        Behavior {
            id: id(java),
            port: id("reports/worker/port:generatereport"),
            nodes: vec![node(
                java,
                "callee-queue-delay",
                NodeKind::Call,
                StandsFor::Site(fact(
                    "site:app-reporttasks-generatereport-callee-queue-delay",
                )),
            )],
            edges: [edge(
                java,
                Some("condition-report-getstatus-reportstatus-pending-1"),
                Some("callee-queue-delay"),
                Some(EdgeWhen::True),
            )]
            .into(),
            summary: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/worker/beh:generate-report","port":"reports/worker/port:generate-report","nodes":[{"id":"reports/worker/beh:generate-report/n:loop-for-o-in-orders","kind":"loop","obligation":"reports/unit:reports/ob:app-tasks-generate-report-loop-for-o-in-orders"},{"id":"reports/worker/beh:generate-report/n:exit-raise","kind":"exit","obligation":"reports/unit:reports/ob:app-tasks-generate-report-exit-raise"}],"edges":[{"from":"reports/worker/beh:generate-report/n:condition-not-orders","to":"reports/worker/beh:generate-report/n:loop-for-o-in-orders","when":"false"},{"from":"reports/worker/beh:generate-report/n:exit-raise","when":"raise"},{"from":"reports/worker/beh:generate-report/n:loop-for-o-in-orders","to":"reports/worker/beh:generate-report/n:loop-for-o-in-orders","when":"iterate"},{"from":"reports/worker/beh:generate-report/n:loop-for-o-in-orders","to":"reports/worker/beh:generate-report/n:loop-while-true","when":"done"}]}
    {"id":"reports/worker/beh:generatereport","port":"reports/worker/port:generatereport","nodes":[{"id":"reports/worker/beh:generatereport/n:callee-queue-delay","kind":"call","site":"reports/unit:reports/site:app-reporttasks-generatereport-callee-queue-delay"}],"edges":[{"from":"reports/worker/beh:generatereport/n:condition-report-getstatus-reportstatus-pending-1","to":"reports/worker/beh:generatereport/n:callee-queue-delay","when":"true"}]}
    "#);
}

#[test]
fn moves_with_their_verdicts_and_evidence() {
    let read_committed = Evidence::Isolation {
        level: IsolationLevel::ReadCommitted,
        from: IsolationFrom::Default(id("postgres/rule:setting-isolation-level")),
        raises: None,
    };
    let status = id("reports/db/store:report/var:status");
    let nodes = |behavior: &str, slugs: &[&str]| -> BTreeSet<Id> {
        slugs
            .iter()
            .map(|slug| id(&format!("{behavior}/n:{slug}")))
            .collect()
    };
    let claim = "reports/worker/beh:generate-report";
    let requeue = "reports/worker/beh:requeue-stuck";
    let create = "reports/api/beh:create-report";
    let records = [
        Move {
            id: id(&format!("{claim}/move:callee-s-commit-0")),
            closes: id(&format!("{claim}/n:callee-s-commit-0")),
            nodes: nodes(
                claim,
                &[
                    "callee-s-commit-0",
                    "callee-s-get",
                    "condition-report-is-none",
                    "condition-report-status-reportstatus-pending-0",
                    "write-receiver-report-status-0",
                ],
            ),
            writes: BTreeSet::from([status.clone()]),
            verdict: Verdict::NonAtomic,
            evidence: BTreeSet::from([read_committed.clone()]),
            name: None,
        },
        Move {
            id: id(&format!("{requeue}/move:callee-s-commit")),
            closes: id(&format!("{requeue}/n:callee-s-commit")),
            nodes: nodes(
                requeue,
                &[
                    "callee-datetime-utcnow",
                    "callee-s-commit",
                    "callee-s-query-filter-all",
                    "loop-for-report-in-stuck-0",
                    "write-receiver-report-status",
                ],
            ),
            writes: BTreeSet::from([status.clone()]),
            verdict: Verdict::NonAtomic,
            evidence: BTreeSet::from([read_committed.clone()]),
            name: None,
        },
        Move {
            id: id(&format!("{create}/move:callee-s-commit")),
            closes: id(&format!("{create}/n:callee-s-commit")),
            nodes: nodes(
                create,
                &[
                    "callee-s-add",
                    "callee-s-commit",
                    "callee-s-query-filter-by-one-or-none",
                    "callee-uuid-uuid4",
                    "condition-existing",
                    "condition-req-end-req-start-days-366",
                ],
            ),
            writes: BTreeSet::from([status]),
            verdict: Verdict::Guarded,
            evidence: BTreeSet::from([
                read_committed,
                Evidence::Unique {
                    fields: BTreeSet::from(["idempotency_key".to_owned()]),
                    raises: External {
                        package: Package::Pin(fact("pin:sqlalchemy")),
                        module: "sqlalchemy.exc".to_owned(),
                        name: "IntegrityError".to_owned(),
                    },
                },
            ]),
            name: None,
        },
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/api/beh:create-report/move:callee-s-commit","closes":"reports/api/beh:create-report/n:callee-s-commit","nodes":["reports/api/beh:create-report/n:callee-s-add","reports/api/beh:create-report/n:callee-s-commit","reports/api/beh:create-report/n:callee-s-query-filter-by-one-or-none","reports/api/beh:create-report/n:callee-uuid-uuid4","reports/api/beh:create-report/n:condition-existing","reports/api/beh:create-report/n:condition-req-end-req-start-days-366"],"writes":["reports/db/store:report/var:status"],"verdict":"guarded","evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}},{"unique":{"fields":["idempotency_key"],"raises":{"package":{"pin":"reports/unit:reports/pin:sqlalchemy"},"module":"sqlalchemy.exc","name":"IntegrityError"}}}]}
    {"id":"reports/worker/beh:generate-report/move:callee-s-commit-0","closes":"reports/worker/beh:generate-report/n:callee-s-commit-0","nodes":["reports/worker/beh:generate-report/n:callee-s-commit-0","reports/worker/beh:generate-report/n:callee-s-get","reports/worker/beh:generate-report/n:condition-report-is-none","reports/worker/beh:generate-report/n:condition-report-status-reportstatus-pending-0","reports/worker/beh:generate-report/n:write-receiver-report-status-0"],"writes":["reports/db/store:report/var:status"],"verdict":"non-atomic","evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}]}
    {"id":"reports/worker/beh:requeue-stuck/move:callee-s-commit","closes":"reports/worker/beh:requeue-stuck/n:callee-s-commit","nodes":["reports/worker/beh:requeue-stuck/n:callee-datetime-utcnow","reports/worker/beh:requeue-stuck/n:callee-s-commit","reports/worker/beh:requeue-stuck/n:callee-s-query-filter-all","reports/worker/beh:requeue-stuck/n:loop-for-report-in-stuck-0","reports/worker/beh:requeue-stuck/n:write-receiver-report-status"],"writes":["reports/db/store:report/var:status"],"verdict":"non-atomic","evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}]}
    "#);
}

/// The rest of the evidence: the sample's serializable level and locked
/// read, a conditional update and a version column; and a move that gives
/// no state variable a value.
#[test]
fn evidence_of_every_kind() {
    let raises = |module: &str, name: &str| External {
        package: Package::Pin(fact("pin:sqlalchemy")),
        module: module.to_owned(),
        name: name.to_owned(),
    };
    let claim = "reports/worker/beh:generate-report";
    let records = [Move {
        id: id(&format!("{claim}/move:callee-s-commit-0")),
        closes: id(&format!("{claim}/n:callee-s-commit-0")),
        nodes: BTreeSet::from([id(&format!("{claim}/n:callee-s-commit-0"))]),
        writes: BTreeSet::new(),
        verdict: Verdict::Guarded,
        evidence: BTreeSet::from([
            Evidence::Isolation {
                level: IsolationLevel::Serializable,
                from: IsolationFrom::Setting(fact("setting:sqlalchemy-isolation-level")),
                raises: Some(raises("sqlalchemy.exc", "OperationalError")),
            },
            Evidence::Lock {
                node: id(&format!("{claim}/n:callee-s-get")),
            },
            Evidence::Conditional {
                node: id(&format!("{claim}/n:callee-s-query-update")),
            },
            Evidence::Version {
                field: "version".to_owned(),
                raises: raises("sqlalchemy.orm.exc", "StaleDataError"),
            },
        ]),
        name: None,
    }];
    insta::assert_snapshot!(written(&records), @r#"{"id":"reports/worker/beh:generate-report/move:callee-s-commit-0","closes":"reports/worker/beh:generate-report/n:callee-s-commit-0","nodes":["reports/worker/beh:generate-report/n:callee-s-commit-0"],"verdict":"guarded","evidence":[{"isolation":{"level":"serializable","from":{"setting":"reports/unit:reports/setting:sqlalchemy-isolation-level"},"raises":{"package":{"pin":"reports/unit:reports/pin:sqlalchemy"},"module":"sqlalchemy.exc","name":"OperationalError"}}},{"lock":{"node":"reports/worker/beh:generate-report/n:callee-s-get"}},{"conditional":{"node":"reports/worker/beh:generate-report/n:callee-s-query-update"}},{"version":{"field":"version","raises":{"package":{"pin":"reports/unit:reports/pin:sqlalchemy"},"module":"sqlalchemy.orm.exc","name":"StaleDataError"}}}]}"#);
}

/// The hash stage 4 records as the `call` of an accepted answer.
const CALL: &str = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

fn name(text: &str) -> Name {
    Name {
        text: text.to_owned(),
        call: CALL.to_owned(),
    }
}

/// Stage 4's names: the field comes last, after the record's own.
#[test]
fn names_on_an_entity_and_a_predicate() {
    let entities = [Entity {
        id: id("reports/worker"),
        kind: EntityKind::Service {
            unit: id("reports/unit:reports"),
        },
        name: Some(name("Report worker")),
    }];
    insta::assert_snapshot!(written(&entities), @r#"{"id":"reports/worker","kind":{"service":{"unit":"reports/unit:reports"}},"name":{"text":"Report worker","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}}"#);
    let predicates = [Predicate {
        id: id("reports/worker/pred:app-tasks-generate-report-condition-report-is-none"),
        from: PredicateFrom::Obligation(fact(
            "ob:app-tasks-generate-report-condition-report-is-none",
        )),
        name: Some(name("report-missing")),
    }];
    insta::assert_snapshot!(written(&predicates), @r#"{"id":"reports/worker/pred:app-tasks-generate-report-condition-report-is-none","from":{"obligation":"reports/unit:reports/ob:app-tasks-generate-report-condition-report-is-none"},"name":{"text":"report-missing","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}}"#);
}

/// A summary with a guarded case and the otherwise case, which has no guard.
#[test]
fn a_behavior_with_a_summary() {
    let worker = "reports/worker/beh:generate-report";
    let pred = |slug: &str| Guard::Pred(id(&format!("reports/worker/pred:{slug}")));
    let reaches = |slugs: &[&str]| -> BTreeSet<Id> {
        slugs
            .iter()
            .map(|slug| id(&format!("{worker}/n:{slug}")))
            .collect()
    };
    let records = [Behavior {
        id: id(worker),
        port: id("reports/worker/port:generate-report"),
        nodes: vec![node(
            worker,
            "callee-s-get",
            NodeKind::Read,
            StandsFor::Effect(fact("effect:app-tasks-generate-report-callee-s-get")),
        )],
        edges: [edge(worker, None, Some("callee-s-get"), None)].into(),
        summary: Some(Summary {
            call: CALL.to_owned(),
            cases: vec![
                SummaryCase {
                    id: id(&format!("{worker}/case:upload-fails")),
                    name: "upload fails".to_owned(),
                    guard: Some(Guard::And(vec![
                        Guard::Not(Box::new(pred(
                            "app-tasks-generate-report-condition-report-is-none",
                        ))),
                        pred("app-tasks-generate-report-callee-s3-put-object-raises-clienterror"),
                    ])),
                    reaches: reaches(&["callee-s-get", "callee-s3-put-object"]),
                },
                SummaryCase {
                    id: id(&format!("{worker}/case:otherwise")),
                    name: "otherwise".to_owned(),
                    guard: None,
                    reaches: reaches(&["callee-s-get"]),
                },
            ],
        }),
    }];
    insta::assert_snapshot!(written(&records), @r#"{"id":"reports/worker/beh:generate-report","port":"reports/worker/port:generate-report","nodes":[{"id":"reports/worker/beh:generate-report/n:callee-s-get","kind":"read","effect":"reports/unit:reports/effect:app-tasks-generate-report-callee-s-get"}],"edges":[{"to":"reports/worker/beh:generate-report/n:callee-s-get"}],"summary":{"call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08","cases":[{"id":"reports/worker/beh:generate-report/case:upload-fails","name":"upload fails","guard":"!reports/worker/pred:app-tasks-generate-report-condition-report-is-none & reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror","reaches":["reports/worker/beh:generate-report/n:callee-s-get","reports/worker/beh:generate-report/n:callee-s3-put-object"]},{"id":"reports/worker/beh:generate-report/case:otherwise","name":"otherwise","reaches":["reports/worker/beh:generate-report/n:callee-s-get"]}]}}"#);
}

#[test]
fn terms() {
    let term = |slug: &str, sense: &str| Term {
        id: id(&format!("reports/term:{slug}")),
        sense: sense.to_owned(),
        call: CALL.to_owned(),
    };
    let records = [
        term("stuck", "a report left running past its deadline"),
        term("report", "a CSV of orders for a date range"),
    ];
    insta::assert_snapshot!(written(&records), @r#"
    {"id":"reports/term:report","sense":"a CSV of orders for a date range","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}
    {"id":"reports/term:stuck","sense":"a report left running past its deadline","call":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}
    "#);
}
