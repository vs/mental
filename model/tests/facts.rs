//! The JSONL format of the stage 2 facts, frozen: every fact kind and every
//! form of each field. A change here is a change of the format.

use std::collections::BTreeSet;

use mental_model::{
    Call, Case, Comparison, Config, Definition, Effect, EffectKind, Entry, EntryKind, External,
    Field, Filter, Flow, Given, Handler, Id, Insert, Obligation, ObligationKind, Operator,
    PackClass, PackUse, Package, Rows, Runs, Setting, Source, Step, Stored, StoredField, Test,
    Touched, Written, jsonl,
};

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test writes valid IDs")
}

fn in_unit(kind_and_slug: &str) -> Id {
    id(&format!("shop/unit:shop/{kind_and_slug}"))
}

fn definition(module: &str, name: &str) -> Definition {
    Definition {
        module: module.to_owned(),
        name: name.to_owned(),
    }
}

fn from_pack(package: &str) -> Source {
    Source::Pack {
        id: in_unit(&format!("pack:{package}")),
        unchecked: false,
    }
}

fn entries() -> Vec<Entry> {
    let entry = |slug: &str, kind, site: &str, source| Entry {
        id: in_unit(&format!("entry:{slug}")),
        kind,
        site: in_unit(&format!("site:{site}")),
        source,
    };
    vec![
        entry(
            "route-shop-api-create",
            EntryKind::Route {
                handler: definition("shop.api", "create"),
                method: "POST".to_owned(),
                path: "/orders".to_owned(),
                router: Some(definition("shop.api", "app")),
            },
            "shop-api-create-decorator-app-post",
            from_pack("fastapi"),
        ),
        entry(
            "task-shop-tasks-ship",
            EntryKind::Task {
                handler: definition("shop.tasks", "ship"),
                name: Some("shop.tasks.ship".to_owned()),
                queue: None,
                bound: true,
                max_retries: Some(3),
                retry_delay: Some(30_000),
            },
            "shop-tasks-ship-decorator-celery-task",
            from_pack("celery"),
        ),
        entry(
            "task-shop-listener-receive",
            EntryKind::Task {
                handler: definition("shop", "Listener.receive"),
                name: None,
                queue: Some("orders".to_owned()),
                bound: false,
                max_retries: None,
                retry_delay: None,
            },
            "shop-listener-receive-decorator-rabbitlistener",
            from_pack("spring-rabbit"),
        ),
        entry(
            "schedule-sweep",
            EntryKind::Schedule {
                runs: Runs::Entry(in_unit("entry:task-shop-tasks-ship")),
                name: Some("sweep".to_owned()),
                every: 300_000,
            },
            "shop-tasks-write-receiver-celery-conf-beat-schedule",
            from_pack("celery"),
        ),
        entry(
            "schedule-shop-beat-sweep",
            EntryKind::Schedule {
                runs: Runs::Handler(definition("shop", "Beat.sweep")),
                name: None,
                every: 60_000,
            },
            "shop-beat-sweep-decorator-scheduled",
            from_pack("spring-context"),
        ),
        entry(
            "command-shop-cli-retry",
            EntryKind::Command {
                handler: definition("shop.cli", "retry"),
                name: "retry".to_owned(),
                group: Some("shopctl".to_owned()),
            },
            "shop-cli-retry-decorator-shopctl-command",
            from_pack("click"),
        ),
        entry(
            "command-shop-main",
            EntryKind::Command {
                handler: definition("shop.__main__", "main"),
                name: "main".to_owned(),
                group: None,
            },
            "shop-main-main-decorator-click-command",
            from_pack("click"),
        ),
    ]
}

fn effect(slug: &str, kind: EffectKind) -> Effect {
    Effect {
        id: in_unit(&format!("effect:{slug}")),
        site: in_unit(&format!("site:{slug}")),
        within: definition("shop.tasks", "ship"),
        kind,
        pending: false,
        on: None,
        values: BTreeSet::new(),
        filters: BTreeSet::new(),
        through: None,
        raises: BTreeSet::new(),
        timeout: None,
        insert: None,
        rows: None,
        lock: false,
        source: from_pack("sqlalchemy"),
    }
}

/// What a test of `Order.<field>` by `op` against `values` compares.
fn compares(field: &str, op: Option<Operator>, values: &[Written]) -> Comparison {
    Comparison {
        store: StoredField {
            class: definition("shop.models", "Order"),
            field: field.to_owned(),
        },
        op,
        values: values.iter().cloned().collect(),
    }
}

fn order(field: Option<&str>) -> Touched {
    Touched::Store {
        class: definition("shop.models", "Order"),
        field: field.map(str::to_owned),
    }
}

fn effects() -> Vec<Effect> {
    vec![
        Effect {
            on: Some(order(None)),
            rows: Some(Rows::One),
            lock: true,
            ..effect("shop-tasks-ship-callee-s-get", EffectKind::Read)
        },
        Effect {
            on: Some(order(None)),
            filters: BTreeSet::from([
                Filter {
                    text: "Order.status == Status.PAID".to_owned(),
                    compares: Some(compares(
                        "status",
                        Some(Operator::Eq),
                        &[Written::Member(definition("shop.models", "Status.PAID"))],
                    )),
                },
                Filter {
                    text: "Order.created.between(start, end)".to_owned(),
                    compares: Some(compares("created", None, &[])),
                },
                Filter {
                    text: "shipped".to_owned(),
                    compares: None,
                },
            ]),
            rows: Some(Rows::Many),
            ..effect(
                "shop-tasks-sweep-callee-s-query-filter-all",
                EffectKind::Read,
            )
        },
        Effect {
            pending: true,
            on: Some(order(Some("status"))),
            values: BTreeSet::from([
                Written::Member(definition("shop.models", "Status.SHIPPED")),
                Written::Member(definition("shop.models", "Status.FAILED")),
                Written::Literal("None".to_owned()),
            ]),
            through: Some(definition("shop.models", "Order.set_status")),
            ..effect("shop-tasks-ship-callee-order-set-status", EffectKind::Write)
        },
        effect("shop-tasks-ship-callee-s-commit", EffectKind::Flush),
        Effect {
            within: definition("shop.tasks", ""),
            source: from_pack("stdlib"),
            ..effect("shop-tasks-callee-datetime-now", EffectKind::Clock)
        },
        Effect {
            on: Some(Touched::Entry(in_unit("entry:task-shop-tasks-ship"))),
            raises: BTreeSet::from([
                External {
                    package: Package::Pin(in_unit("pin:kombu")),
                    module: "kombu.exceptions".to_owned(),
                    name: "OperationalError".to_owned(),
                },
                External {
                    package: Package::Stdlib,
                    module: "builtins".to_owned(),
                    name: "TimeoutError".to_owned(),
                },
            ]),
            source: from_pack("celery"),
            ..effect("shop-tasks-ship-callee-self-retry", EffectKind::Send)
        },
        Effect {
            on: Some(Touched::Config(in_unit("config:webhook-url"))),
            timeout: Some(10_000),
            source: from_pack("requests"),
            ..effect("shop-tasks-ship-callee-requests-post", EffectKind::Request)
        },
        Effect {
            source: Source::Pack {
                id: in_unit("pack:boto3"),
                unchecked: true,
            },
            ..effect("shop-tasks-ship-callee-s3-put-object", EffectKind::Write)
        },
        Effect {
            source: from_pack("stdlib"),
            ..effect("shop-tasks-ship-callee-datetime-utcnow", EffectKind::Clock)
        },
        Effect {
            source: from_pack("stdlib"),
            ..effect("shop-tasks-ship-callee-uuid-uuid4", EffectKind::Random)
        },
        Effect {
            on: Some(Touched::Named("orders".to_owned())),
            source: from_pack("spring-rabbit"),
            ..effect(
                "shop-queue-send-callee-rabbit-convertandsend",
                EffectKind::Send,
            )
        },
    ]
}

fn fields() -> Vec<Field> {
    vec![
        Field {
            id: in_unit("field:shop-models-order-status"),
            owner: definition("shop.models", "Order"),
            name: "status".to_owned(),
            tests: BTreeSet::from([
                in_unit("ob:shop-tasks-ship-condition-order-status-status-paid"),
                in_unit("effect:shop-tasks-sweep-callee-s-query-filter-all"),
            ]),
            writes: BTreeSet::from([in_unit("effect:shop-tasks-ship-callee-order-set-status")]),
            implicit: None,
            source: from_pack("sqlalchemy"),
        },
        Field {
            id: in_unit("field:shop-models-order-updated-at"),
            owner: definition("shop.models", "Order"),
            name: "updated_at".to_owned(),
            tests: BTreeSet::new(),
            writes: BTreeSet::new(),
            implicit: Some(id(
                "sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base",
            )),
            source: from_pack("sqlalchemy"),
        },
    ]
}

fn obligations() -> Vec<Obligation> {
    [
        ("condition-order-is-none", ObligationKind::Condition),
        ("loop-for-line-in-order-lines", ObligationKind::Loop),
        ("handler-timeouterror", ObligationKind::Handler),
        ("exit-return-0", ObligationKind::Exit),
    ]
    .into_iter()
    .map(|(slug, kind)| Obligation {
        id: in_unit(&format!("ob:shop-tasks-ship-{slug}")),
        within: definition("shop.tasks", "ship"),
        kind,
        text: (kind == ObligationKind::Condition).then(|| "order is None".to_owned()),
        compares: None,
        source: Source::Extractor,
    })
    .chain([Obligation {
        id: in_unit("ob:shop-tasks-ship-condition-order-status-status-paid"),
        within: definition("shop.tasks", "ship"),
        kind: ObligationKind::Condition,
        text: Some("order.status not in (Status.PAID, \"x\")".to_owned()),
        compares: Some(compares(
            "status",
            Some(Operator::NotIn),
            &[
                Written::Member(definition("shop.models", "Status.PAID")),
                Written::Literal("\"x\"".to_owned()),
            ],
        )),
        source: Source::Extractor,
    }])
    .collect()
}

#[test]
fn entries_of_every_kind() {
    let text = jsonl::write(&entries());
    assert_eq!(jsonl::read::<Entry>(&text).unwrap().len(), 7);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/entry:command-shop-cli-retry","kind":{"command":{"handler":{"module":"shop.cli","name":"retry"},"name":"retry","group":"shopctl"}},"site":"shop/unit:shop/site:shop-cli-retry-decorator-shopctl-command","source":{"pack":{"id":"shop/unit:shop/pack:click"}}}
    {"id":"shop/unit:shop/entry:command-shop-main","kind":{"command":{"handler":{"module":"shop.__main__","name":"main"},"name":"main"}},"site":"shop/unit:shop/site:shop-main-main-decorator-click-command","source":{"pack":{"id":"shop/unit:shop/pack:click"}}}
    {"id":"shop/unit:shop/entry:route-shop-api-create","kind":{"route":{"handler":{"module":"shop.api","name":"create"},"method":"POST","path":"/orders","router":{"module":"shop.api","name":"app"}}},"site":"shop/unit:shop/site:shop-api-create-decorator-app-post","source":{"pack":{"id":"shop/unit:shop/pack:fastapi"}}}
    {"id":"shop/unit:shop/entry:schedule-shop-beat-sweep","kind":{"schedule":{"runs":{"handler":{"module":"shop","name":"Beat.sweep"}},"every":60000}},"site":"shop/unit:shop/site:shop-beat-sweep-decorator-scheduled","source":{"pack":{"id":"shop/unit:shop/pack:spring-context"}}}
    {"id":"shop/unit:shop/entry:schedule-sweep","kind":{"schedule":{"runs":{"entry":"shop/unit:shop/entry:task-shop-tasks-ship"},"name":"sweep","every":300000}},"site":"shop/unit:shop/site:shop-tasks-write-receiver-celery-conf-beat-schedule","source":{"pack":{"id":"shop/unit:shop/pack:celery"}}}
    {"id":"shop/unit:shop/entry:task-shop-listener-receive","kind":{"task":{"handler":{"module":"shop","name":"Listener.receive"},"queue":"orders"}},"site":"shop/unit:shop/site:shop-listener-receive-decorator-rabbitlistener","source":{"pack":{"id":"shop/unit:shop/pack:spring-rabbit"}}}
    {"id":"shop/unit:shop/entry:task-shop-tasks-ship","kind":{"task":{"handler":{"module":"shop.tasks","name":"ship"},"name":"shop.tasks.ship","bound":true,"max_retries":3,"retry_delay":30000}},"site":"shop/unit:shop/site:shop-tasks-ship-decorator-celery-task","source":{"pack":{"id":"shop/unit:shop/pack:celery"}}}
    "#);
}

#[test]
fn effects_of_every_kind() {
    let text = jsonl::write(&effects());
    assert_eq!(jsonl::read::<Effect>(&text).unwrap().len(), 11);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/effect:shop-queue-send-callee-rabbit-convertandsend","site":"shop/unit:shop/site:shop-queue-send-callee-rabbit-convertandsend","in":{"module":"shop.tasks","name":"ship"},"kind":"send","on":{"named":"orders"},"source":{"pack":{"id":"shop/unit:shop/pack:spring-rabbit"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-callee-datetime-now","site":"shop/unit:shop/site:shop-tasks-callee-datetime-now","in":{"module":"shop.tasks"},"kind":"clock","source":{"pack":{"id":"shop/unit:shop/pack:stdlib"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-datetime-utcnow","site":"shop/unit:shop/site:shop-tasks-ship-callee-datetime-utcnow","in":{"module":"shop.tasks","name":"ship"},"kind":"clock","source":{"pack":{"id":"shop/unit:shop/pack:stdlib"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-order-set-status","site":"shop/unit:shop/site:shop-tasks-ship-callee-order-set-status","in":{"module":"shop.tasks","name":"ship"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"shop.models","name":"Order"},"field":"status"}},"values":[{"member":{"module":"shop.models","name":"Status.FAILED"}},{"member":{"module":"shop.models","name":"Status.SHIPPED"}},{"literal":"None"}],"through":{"module":"shop.models","name":"Order.set_status"},"source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-requests-post","site":"shop/unit:shop/site:shop-tasks-ship-callee-requests-post","in":{"module":"shop.tasks","name":"ship"},"kind":"request","on":{"config":"shop/unit:shop/config:webhook-url"},"timeout":10000,"source":{"pack":{"id":"shop/unit:shop/pack:requests"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-s-commit","site":"shop/unit:shop/site:shop-tasks-ship-callee-s-commit","in":{"module":"shop.tasks","name":"ship"},"kind":"flush","source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-s-get","site":"shop/unit:shop/site:shop-tasks-ship-callee-s-get","in":{"module":"shop.tasks","name":"ship"},"kind":"read","on":{"store":{"class":{"module":"shop.models","name":"Order"}}},"rows":"one","lock":true,"source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-s3-put-object","site":"shop/unit:shop/site:shop-tasks-ship-callee-s3-put-object","in":{"module":"shop.tasks","name":"ship"},"kind":"write","source":{"pack":{"id":"shop/unit:shop/pack:boto3","unchecked":true}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-self-retry","site":"shop/unit:shop/site:shop-tasks-ship-callee-self-retry","in":{"module":"shop.tasks","name":"ship"},"kind":"send","on":{"entry":"shop/unit:shop/entry:task-shop-tasks-ship"},"raises":[{"package":{"pin":"shop/unit:shop/pin:kombu"},"module":"kombu.exceptions","name":"OperationalError"},{"package":"stdlib","module":"builtins","name":"TimeoutError"}],"source":{"pack":{"id":"shop/unit:shop/pack:celery"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-ship-callee-uuid-uuid4","site":"shop/unit:shop/site:shop-tasks-ship-callee-uuid-uuid4","in":{"module":"shop.tasks","name":"ship"},"kind":"random","source":{"pack":{"id":"shop/unit:shop/pack:stdlib"}}}
    {"id":"shop/unit:shop/effect:shop-tasks-sweep-callee-s-query-filter-all","site":"shop/unit:shop/site:shop-tasks-sweep-callee-s-query-filter-all","in":{"module":"shop.tasks","name":"ship"},"kind":"read","on":{"store":{"class":{"module":"shop.models","name":"Order"}}},"filters":[{"text":"Order.created.between(start, end)","compares":{"store":{"class":{"module":"shop.models","name":"Order"},"field":"created"}}},{"text":"Order.status == Status.PAID","compares":{"store":{"class":{"module":"shop.models","name":"Order"},"field":"status"},"op":"eq","values":[{"member":{"module":"shop.models","name":"Status.PAID"}}]}},{"text":"shipped"}],"rows":"many","source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    "#);
}

/// An insert with a value the call gives, one its column default gives,
/// and an insert with none.
#[test]
fn inserts() {
    let text = jsonl::write(&[
        Effect {
            pending: true,
            on: Some(order(None)),
            insert: Some(Insert {
                site: in_unit("site:shop-api-create-callee-order"),
                values: BTreeSet::from([
                    Given {
                        field: "status".to_owned(),
                        value: Written::Member(definition("shop.models", "Status.NEW")),
                        default: false,
                    },
                    Given {
                        field: "note".to_owned(),
                        value: Written::Literal("\"none\"".to_owned()),
                        default: true,
                    },
                ]),
            }),
            within: definition("shop.api", "create"),
            ..effect("shop-api-create-callee-s-add", EffectKind::Write)
        },
        Effect {
            insert: Some(Insert {
                site: in_unit("site:shop-api-create-callee-order-0"),
                values: BTreeSet::new(),
            }),
            within: definition("shop.api", "create"),
            ..effect("shop-api-create-callee-repo-save", EffectKind::Flush)
        },
    ]);
    assert_eq!(jsonl::read::<Effect>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/effect:shop-api-create-callee-repo-save","site":"shop/unit:shop/site:shop-api-create-callee-repo-save","in":{"module":"shop.api","name":"create"},"kind":"flush","insert":{"site":"shop/unit:shop/site:shop-api-create-callee-order-0"},"source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/effect:shop-api-create-callee-s-add","site":"shop/unit:shop/site:shop-api-create-callee-s-add","in":{"module":"shop.api","name":"create"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"shop.models","name":"Order"}}},"insert":{"site":"shop/unit:shop/site:shop-api-create-callee-order","values":[{"field":"note","value":{"literal":"\"none\""},"default":true},{"field":"status","value":{"member":{"module":"shop.models","name":"Status.NEW"}}}]},"source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    "#);
}

/// A stored class with unique fields and a version column, and one with
/// neither.
#[test]
fn stored_classes() {
    let stored = |class: &str, unique: &[&str], version: Option<&str>| Stored {
        id: in_unit(&format!("stored:shop-models-{}", class.to_lowercase())),
        class: definition("shop.models", class),
        unique: unique.iter().map(|field| (*field).to_owned()).collect(),
        version: version.map(str::to_owned),
        rule: id("sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base"),
        source: from_pack("sqlalchemy"),
    };
    let text = jsonl::write(&[
        stored("Note", &[], None),
        stored("Order", &["key", "id"], Some("revision")),
    ]);
    assert_eq!(jsonl::read::<Stored>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/stored:shop-models-note","class":{"module":"shop.models","name":"Note"},"rule":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base","source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/stored:shop-models-order","class":{"module":"shop.models","name":"Order"},"unique":["id","key"],"version":"revision","rule":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base","source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    "#);
}

#[test]
fn tracked_fields() {
    let text = jsonl::write(&fields());
    assert_eq!(jsonl::read::<Field>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/field:shop-models-order-status","owner":{"module":"shop.models","name":"Order"},"name":"status","tests":["shop/unit:shop/effect:shop-tasks-sweep-callee-s-query-filter-all","shop/unit:shop/ob:shop-tasks-ship-condition-order-status-status-paid"],"writes":["shop/unit:shop/effect:shop-tasks-ship-callee-order-set-status"],"source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    {"id":"shop/unit:shop/field:shop-models-order-updated-at","owner":{"module":"shop.models","name":"Order"},"name":"updated_at","implicit":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base","source":{"pack":{"id":"shop/unit:shop/pack:sqlalchemy"}}}
    "#);
}

#[test]
fn obligations_of_every_kind() {
    let text = jsonl::write(&obligations());
    assert_eq!(jsonl::read::<Obligation>(&text).unwrap().len(), 5);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/ob:shop-tasks-ship-condition-order-is-none","in":{"module":"shop.tasks","name":"ship"},"kind":"condition","text":"order is None","source":"extractor"}
    {"id":"shop/unit:shop/ob:shop-tasks-ship-condition-order-status-status-paid","in":{"module":"shop.tasks","name":"ship"},"kind":"condition","text":"order.status not in (Status.PAID, \"x\")","compares":{"store":{"class":{"module":"shop.models","name":"Order"},"field":"status"},"op":"not-in","values":[{"member":{"module":"shop.models","name":"Status.PAID"}},{"literal":"\"x\""}]},"source":"extractor"}
    {"id":"shop/unit:shop/ob:shop-tasks-ship-exit-return-0","in":{"module":"shop.tasks","name":"ship"},"kind":"exit","source":"extractor"}
    {"id":"shop/unit:shop/ob:shop-tasks-ship-handler-timeouterror","in":{"module":"shop.tasks","name":"ship"},"kind":"handler","source":"extractor"}
    {"id":"shop/unit:shop/ob:shop-tasks-ship-loop-for-line-in-order-lines","in":{"module":"shop.tasks","name":"ship"},"kind":"loop","source":"extractor"}
    "#);
}

/// A function's flow with every kind of step, and a module's with one.
#[test]
fn flows_of_every_step() {
    let ob = |slug: &str| in_unit(&format!("ob:shop-tasks-ship-{slug}"));
    let effect = |slug: &str| Step::Effect(in_unit(&format!("effect:shop-tasks-ship-{slug}")));
    let ship = Flow {
        id: in_unit("flow:shop-tasks-ship"),
        within: definition("shop.tasks", "ship"),
        steps: vec![
            effect("callee-s-get"),
            Step::If {
                test: Test::Or(vec![
                    Test::Ob(ob("condition-order-is-none")),
                    Test::Not(Box::new(Test::Ob(ob("condition-order-paid")))),
                ]),
                then: vec![Step::Return(ob("exit-return-0"))],
                otherwise: Vec::new(),
            },
            Step::Assert {
                test: Test::And(vec![
                    Test::Ob(ob("condition-a")),
                    Test::Ob(ob("condition-b")),
                ]),
            },
            Step::Loop {
                ob: ob("loop-while-true"),
                endless: false,
                head: vec![effect("callee-next")],
                body: vec![
                    Step::Break(ob("exit-break")),
                    Step::Continue(ob("exit-continue")),
                ],
                otherwise: vec![effect("callee-done")],
            },
            Step::Try {
                body: vec![Step::Call(in_unit("site:shop-tasks-ship-callee-pack"))],
                handlers: vec![Handler {
                    ob: ob("handler-timeouterror"),
                    types: vec![in_unit("site:shop-tasks-ship-handler-type-timeouterror")],
                    body: vec![Step::Raise(ob("exit-raise"))],
                }],
                otherwise: Vec::new(),
                finally: vec![effect("callee-s-close")],
            },
            Step::Match {
                cases: vec![
                    Case {
                        ob: ob("condition-1"),
                        guard: Some(Test::Ob(ob("condition-order-paid"))),
                        body: vec![effect("callee-s-commit")],
                    },
                    Case {
                        ob: ob("condition"),
                        guard: None,
                        body: Vec::new(),
                    },
                ],
            },
        ],
        source: Source::Extractor,
    };
    let module = Flow {
        id: in_unit("flow:shop-cli"),
        within: definition("shop.cli", ""),
        steps: vec![Step::If {
            test: Test::Ob(in_unit("ob:shop-cli-condition-name-main")),
            then: Vec::new(),
            otherwise: Vec::new(),
        }],
        source: Source::Extractor,
    };
    let text = jsonl::write(&[ship, module]);
    assert_eq!(jsonl::read::<Flow>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/flow:shop-cli","in":{"module":"shop.cli"},"steps":[{"if":{"test":{"ob":"shop/unit:shop/ob:shop-cli-condition-name-main"}}}],"source":"extractor"}
    {"id":"shop/unit:shop/flow:shop-tasks-ship","in":{"module":"shop.tasks","name":"ship"},"steps":[{"effect":"shop/unit:shop/effect:shop-tasks-ship-callee-s-get"},{"if":{"test":{"or":[{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-order-is-none"},{"not":{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-order-paid"}}]},"then":[{"return":"shop/unit:shop/ob:shop-tasks-ship-exit-return-0"}]}},{"assert":{"test":{"and":[{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-a"},{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-b"}]}}},{"loop":{"ob":"shop/unit:shop/ob:shop-tasks-ship-loop-while-true","head":[{"effect":"shop/unit:shop/effect:shop-tasks-ship-callee-next"}],"body":[{"break":"shop/unit:shop/ob:shop-tasks-ship-exit-break"},{"continue":"shop/unit:shop/ob:shop-tasks-ship-exit-continue"}],"else":[{"effect":"shop/unit:shop/effect:shop-tasks-ship-callee-done"}]}},{"try":{"body":[{"call":"shop/unit:shop/site:shop-tasks-ship-callee-pack"}],"handlers":[{"ob":"shop/unit:shop/ob:shop-tasks-ship-handler-timeouterror","types":["shop/unit:shop/site:shop-tasks-ship-handler-type-timeouterror"],"body":[{"raise":"shop/unit:shop/ob:shop-tasks-ship-exit-raise"}]}],"finally":[{"effect":"shop/unit:shop/effect:shop-tasks-ship-callee-s-close"}]}},{"match":{"cases":[{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-1","guard":{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition-order-paid"},"body":[{"effect":"shop/unit:shop/effect:shop-tasks-ship-callee-s-commit"}]},{"ob":"shop/unit:shop/ob:shop-tasks-ship-condition"}]}}],"source":"extractor"}
    "#);
}

#[test]
fn a_call_between_two_functions() {
    let text = jsonl::write(&[Call {
        id: in_unit("call:shop-api-create-to-shop-tasks-ship"),
        from: definition("shop.api", "create"),
        to: definition("shop.tasks", "ship"),
        sites: BTreeSet::from([in_unit("site:shop-api-create-callee-ship-delay")]),
        source: Source::Extractor,
    }]);
    assert_eq!(jsonl::read::<Call>(&text).unwrap().len(), 1);
    insta::assert_snapshot!(text, @r#"{"id":"shop/unit:shop/call:shop-api-create-to-shop-tasks-ship","from":{"module":"shop.api","name":"create"},"to":{"module":"shop.tasks","name":"ship"},"sites":["shop/unit:shop/site:shop-api-create-callee-ship-delay"],"source":"extractor"}"#);
}

#[test]
fn configuration_reads_required_and_optional() {
    let config = |slug: &str, name: &str, required, sites| Config {
        id: in_unit(&format!("config:{slug}")),
        name: name.to_owned(),
        required,
        sites,
        source: from_pack("stdlib"),
    };
    let text = jsonl::write(&[
        config("bucket", "BUCKET", true, BTreeSet::new()),
        config(
            "webhook-url",
            "WEBHOOK_URL",
            false,
            BTreeSet::from([in_unit("site:shop-tasks-callee-os-environ-get")]),
        ),
    ]);
    assert_eq!(jsonl::read::<Config>(&text).unwrap().len(), 2);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/config:bucket","name":"BUCKET","required":true,"source":{"pack":{"id":"shop/unit:shop/pack:stdlib"}}}
    {"id":"shop/unit:shop/config:webhook-url","name":"WEBHOOK_URL","required":false,"sites":["shop/unit:shop/site:shop-tasks-callee-os-environ-get"],"source":{"pack":{"id":"shop/unit:shop/pack:stdlib"}}}
    "#);
}

#[test]
fn a_setting_names_its_rule() {
    let text = jsonl::write(&[Setting {
        id: in_unit("setting:celery-task-acks-late"),
        name: "task_acks_late".to_owned(),
        value: "True".to_owned(),
        site: in_unit("site:shop-tasks-write-receiver-celery-conf-task-acks-late"),
        rule: id("celery/rule:setting-celery-app-base-celery-conf-task-acks-late"),
        source: from_pack("celery"),
    }]);
    assert_eq!(jsonl::read::<Setting>(&text).unwrap().len(), 1);
    insta::assert_snapshot!(text, @r#"{"id":"shop/unit:shop/setting:celery-task-acks-late","name":"task_acks_late","value":"True","site":"shop/unit:shop/site:shop-tasks-write-receiver-celery-conf-task-acks-late","rule":"celery/rule:setting-celery-app-base-celery-conf-task-acks-late","source":{"pack":{"id":"shop/unit:shop/pack:celery"}}}"#);
}

#[test]
fn packs_the_build_used() {
    let pack = |package: &str, pin: Option<&str>, class, closed| PackUse {
        id: in_unit(&format!("pack:{package}")),
        pin: pin.map(in_unit),
        ecosystem: "python".to_owned(),
        package: package.to_owned(),
        version: Some("5.4.0".to_owned()),
        format: 1,
        generator: "9f2c".to_owned(),
        digest: "a41b".to_owned(),
        class,
        closed,
        source: Source::Extractor,
    };
    let text = jsonl::write(&[
        pack("celery", Some("pin:celery"), PackClass::Modelled, false),
        pack("stdlib", None, PackClass::Inert, true),
        PackUse {
            version: None,
            ..pack("postgres", None, PackClass::Modelled, false)
        },
    ]);
    assert_eq!(jsonl::read::<PackUse>(&text).unwrap().len(), 3);
    insta::assert_snapshot!(text, @r#"
    {"id":"shop/unit:shop/pack:celery","pin":"shop/unit:shop/pin:celery","ecosystem":"python","package":"celery","version":"5.4.0","format":1,"generator":"9f2c","digest":"a41b","class":"modelled","source":"extractor"}
    {"id":"shop/unit:shop/pack:postgres","ecosystem":"python","package":"postgres","format":1,"generator":"9f2c","digest":"a41b","class":"modelled","source":"extractor"}
    {"id":"shop/unit:shop/pack:stdlib","ecosystem":"python","package":"stdlib","version":"5.4.0","format":1,"generator":"9f2c","digest":"a41b","class":"inert","closed":true,"source":"extractor"}
    "#);
}
