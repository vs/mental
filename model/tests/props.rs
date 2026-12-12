//! Round trips of canonical JSONL through the public API.

use std::collections::BTreeSet;

use mental_model::{
    Access, Anchor, Behavior, Call, Case, Change, Charter, ClassOn, Code, Comparison, Config,
    Definition, Delivery, Diagnostic, Edge, EdgeWhen, Effect, EffectKind, Entity, EntityKind,
    Entry, EntryKind, Evidence, External, Field, Filter, Flow, Given, Guard, Handler, Id, Insert,
    IsolationFrom, IsolationLevel, Level, LevelKind, Lines, Location, Machine, Match, Means,
    Measure, Move, Name, Node, NodeKind, Obligation, ObligationKind, Operator, Pack, PackClass,
    PackUse, Package, Port, PortKind, PortOn, Predicate, PredicateFrom, RouterSelector, Rows, Rule,
    RuleKind, Runs, Selector, Setting, SettingValue, Slot, Source, StandsFor, StateVar, Step,
    StepClass, StepName, Store, Stored, StoredField, Summary, SummaryCase, Symbol, Term, Test,
    Touched, Transition, TransitionFrom, Unit, Verdict, VersionBy, When, Wire, Written, jsonl,
};
use proptest::prelude::*;

/// An ID: a system, maybe an entity, then up to two kinded segments.
fn id() -> impl Strategy<Value = Id> {
    "[a-z]{1,3}(/[a-z]{1,3})?(/(unit|pin|site|entry|effect|field|ob|call|config|setting|stored|pack|rule|store|actor|port|wire|var|machine|pred|beh|n|move|case|term|level|class|component):[a-z][a-z0-9]{0,2}(-[a-z0-9]{1,2})?){0,2}"
        .prop_map(|text| Id::parse(&text).expect("the pattern makes only IDs"))
}

/// A definition, the module itself included: its name is then empty and left out.
fn definition() -> impl Strategy<Value = Definition> {
    ("[a-z.]{1,8}", "[A-Za-z_.]{0,8}").prop_map(|(module, name)| Definition { module, name })
}

fn external() -> impl Strategy<Value = External> {
    (prop::option::of(id()), definition()).prop_map(|(pin, at)| External {
        package: pin.map_or(Package::Stdlib, Package::Pin),
        module: at.module,
        name: at.name,
    })
}

fn source() -> impl Strategy<Value = Source> {
    prop::option::of((id(), any::<bool>())).prop_map(|pack| match pack {
        Some((id, unchecked)) => Source::Pack { id, unchecked },
        None => Source::Extractor,
    })
}

fn ids() -> impl Strategy<Value = BTreeSet<Id>> {
    prop::collection::btree_set(id(), 0..3)
}

/// IDs for a set that always has a member.
fn some_ids() -> impl Strategy<Value = BTreeSet<Id>> {
    prop::collection::btree_set(id(), 1..3)
}

fn text() -> impl Strategy<Value = String> {
    any::<String>()
}

fn runs() -> impl Strategy<Value = Runs> {
    prop_oneof![
        id().prop_map(Runs::Entry),
        definition().prop_map(Runs::Handler),
    ]
}

fn entry_kind() -> impl Strategy<Value = EntryKind> {
    let optional = || prop::option::of(text());
    prop_oneof![
        (definition(), text(), text(), prop::option::of(definition())).prop_map(
            |(handler, method, path, router)| EntryKind::Route {
                handler,
                method,
                path,
                router,
            }
        ),
        (
            definition(),
            optional(),
            optional(),
            any::<bool>(),
            any::<Option<u32>>(),
            any::<Option<u64>>()
        )
            .prop_map(|(handler, name, queue, bound, max_retries, retry_delay)| {
                EntryKind::Task {
                    handler,
                    name,
                    queue,
                    bound,
                    max_retries,
                    retry_delay,
                }
            }),
        (runs(), optional(), any::<u64>()).prop_map(|(runs, name, every)| EntryKind::Schedule {
            runs,
            name,
            every
        }),
        (definition(), text(), optional()).prop_map(|(handler, name, group)| {
            EntryKind::Command {
                handler,
                name,
                group,
            }
        }),
    ]
}

fn entry() -> impl Strategy<Value = Entry> {
    (id(), entry_kind(), id(), source()).prop_map(|(id, kind, site, source)| Entry {
        id,
        kind,
        site,
        source,
    })
}

fn touched() -> impl Strategy<Value = Touched> {
    prop_oneof![
        (definition(), prop::option::of(text()))
            .prop_map(|(class, field)| Touched::Store { class, field }),
        id().prop_map(Touched::Config),
        id().prop_map(Touched::Entry),
        text().prop_map(Touched::Named),
    ]
}

fn written() -> impl Strategy<Value = Written> {
    prop_oneof![
        definition().prop_map(Written::Member),
        text().prop_map(Written::Literal),
    ]
}

fn insert() -> impl Strategy<Value = Insert> {
    let given = (text(), written(), any::<bool>()).prop_map(|(field, value, default)| Given {
        field,
        value,
        default,
    });
    (id(), prop::collection::btree_set(given, 0..3))
        .prop_map(|(site, values)| Insert { site, values })
}

fn comparison() -> impl Strategy<Value = Comparison> {
    let op = prop::sample::select(vec![
        Operator::Eq,
        Operator::Ne,
        Operator::Lt,
        Operator::Le,
        Operator::Gt,
        Operator::Ge,
        Operator::In,
        Operator::NotIn,
    ]);
    (
        definition(),
        text(),
        prop::option::of(op),
        prop::collection::btree_set(written(), 0..3),
    )
        .prop_map(|(class, field, op, values)| Comparison {
            store: StoredField { class, field },
            op,
            values,
        })
}

fn filter() -> impl Strategy<Value = Filter> {
    (text(), prop::option::of(comparison())).prop_map(|(text, compares)| Filter { text, compares })
}

fn effect() -> impl Strategy<Value = Effect> {
    let kind = prop::sample::select(vec![
        EffectKind::Read,
        EffectKind::Write,
        EffectKind::Flush,
        EffectKind::Send,
        EffectKind::Request,
        EffectKind::Clock,
        EffectKind::Random,
    ]);
    (
        (id(), id(), definition(), kind, any::<bool>()),
        prop::option::of(touched()),
        (
            prop::collection::btree_set(written(), 0..3),
            prop::collection::btree_set(filter(), 0..3),
        ),
        prop::option::of(definition()),
        prop::collection::btree_set(external(), 0..3),
        (
            any::<Option<u64>>(),
            prop::option::of(insert()),
            prop::option::of(rows()),
            any::<bool>(),
        ),
        source(),
    )
        .prop_map(
            |(
                (id, site, within, kind, pending),
                on,
                (values, filters),
                through,
                raises,
                (timeout, insert, rows, lock),
                source,
            )| {
                Effect {
                    id,
                    site,
                    within,
                    kind,
                    pending,
                    on,
                    values,
                    filters,
                    through,
                    raises,
                    timeout,
                    insert,
                    rows,
                    lock,
                    source,
                }
            },
        )
}

fn rows() -> impl Strategy<Value = Rows> {
    prop::sample::select(vec![Rows::One, Rows::Many])
}

fn stored() -> impl Strategy<Value = Stored> {
    (
        id(),
        definition(),
        prop::collection::btree_set(text(), 0..3),
        prop::option::of(text()),
        id(),
        source(),
    )
        .prop_map(|(id, class, unique, version, rule, source)| Stored {
            id,
            class,
            unique,
            version,
            rule,
            source,
        })
}

fn field() -> impl Strategy<Value = Field> {
    (
        id(),
        definition(),
        text(),
        ids(),
        ids(),
        prop::option::of(id()),
        source(),
    )
        .prop_map(|(id, owner, name, tests, writes, implicit, source)| Field {
            id,
            owner,
            name,
            tests,
            writes,
            implicit,
            source,
        })
}

fn obligation() -> impl Strategy<Value = Obligation> {
    let kind = prop::sample::select(vec![
        ObligationKind::Condition,
        ObligationKind::Loop,
        ObligationKind::Handler,
        ObligationKind::Exit,
    ]);
    (
        id(),
        definition(),
        kind,
        prop::option::of(text()),
        prop::option::of(comparison()),
        source(),
    )
        .prop_map(|(id, within, kind, text, compares, source)| Obligation {
            id,
            within,
            kind,
            text,
            compares,
            source,
        })
}

fn test() -> impl Strategy<Value = Test> {
    id().prop_map(Test::Ob).prop_recursive(3, 8, 3, |inner| {
        prop_oneof![
            inner.clone().prop_map(|test| Test::Not(Box::new(test))),
            prop::collection::vec(inner.clone(), 1..3).prop_map(Test::And),
            prop::collection::vec(inner, 1..3).prop_map(Test::Or),
        ]
    })
}

fn step() -> impl Strategy<Value = Step> {
    let leaf = prop_oneof![
        id().prop_map(Step::Effect),
        id().prop_map(Step::Call),
        id().prop_map(Step::Return),
        id().prop_map(Step::Raise),
        id().prop_map(Step::Break),
        id().prop_map(Step::Continue),
        test().prop_map(|test| Step::Assert { test }),
    ];
    leaf.prop_recursive(3, 12, 3, |inner| {
        let steps = prop::collection::vec(inner, 0..3);
        let handler = (id(), prop::collection::vec(id(), 0..2), steps.clone())
            .prop_map(|(ob, types, body)| Handler { ob, types, body });
        let case = (id(), prop::option::of(test()), steps.clone())
            .prop_map(|(ob, guard, body)| Case { ob, guard, body });
        prop_oneof![
            (test(), steps.clone(), steps.clone()).prop_map(|(test, then, otherwise)| Step::If {
                test,
                then,
                otherwise
            }),
            (
                id(),
                any::<bool>(),
                steps.clone(),
                steps.clone(),
                steps.clone()
            )
                .prop_map(|(ob, endless, head, body, otherwise)| Step::Loop {
                    ob,
                    endless,
                    head,
                    body,
                    otherwise
                }),
            (
                steps.clone(),
                prop::collection::vec(handler, 0..2),
                steps.clone(),
                steps
            )
                .prop_map(|(body, handlers, otherwise, finally)| Step::Try {
                    body,
                    handlers,
                    otherwise,
                    finally
                }),
            prop::collection::vec(case, 1..3).prop_map(|cases| Step::Match { cases }),
        ]
    })
}

fn flow() -> impl Strategy<Value = Flow> {
    (
        id(),
        definition(),
        prop::collection::vec(step(), 1..4),
        source(),
    )
        .prop_map(|(id, within, steps, source)| Flow {
            id,
            within,
            steps,
            source,
        })
}

fn call() -> impl Strategy<Value = Call> {
    (id(), definition(), definition(), ids(), source()).prop_map(|(id, from, to, sites, source)| {
        Call {
            id,
            from,
            to,
            sites,
            source,
        }
    })
}

fn config() -> impl Strategy<Value = Config> {
    (id(), text(), any::<bool>(), ids(), source()).prop_map(
        |(id, name, required, sites, source)| Config {
            id,
            name,
            required,
            sites,
            source,
        },
    )
}

fn setting() -> impl Strategy<Value = Setting> {
    (id(), text(), text(), id(), id(), source()).prop_map(
        |(id, name, value, site, rule, source)| Setting {
            id,
            name,
            value,
            site,
            rule,
            source,
        },
    )
}

fn pack_use() -> impl Strategy<Value = PackUse> {
    let class = prop::sample::select(vec![PackClass::Modelled, PackClass::Inert]);
    (
        (
            id(),
            prop::option::of(id()),
            text(),
            text(),
            prop::option::of(text()),
        ),
        (any::<u32>(), text(), text(), class, any::<bool>()),
        source(),
    )
        .prop_map(
            |(
                (id, pin, ecosystem, package, version),
                (format, generator, digest, class, closed),
                source,
            )| PackUse {
                id,
                pin,
                ecosystem,
                package,
                version,
                format,
                generator,
                digest,
                class,
                closed,
                source,
            },
        )
}

fn selector() -> impl Strategy<Value = Selector> {
    let name = "[A-Za-z_][A-Za-z0-9_]{0,6}";
    prop_oneof![
        any::<u32>().prop_map(Selector::Arg),
        name.prop_map(Selector::Kw),
        Just(Selector::Receiver),
        any::<u32>().prop_map(Selector::Origin),
        Just(Selector::Decorated),
        Just(Selector::DecoratedName),
        any::<u32>().prop_map(Selector::Param),
        Just(Selector::Result),
        Just(Selector::Assigned),
        Just(Selector::Key),
        name.prop_map(Selector::Item),
        name.prop_map(Selector::Chain),
    ]
}

fn measure() -> impl Strategy<Value = Measure> {
    (selector(), prop::sample::select(vec![Unit::S, Unit::Ms]))
        .prop_map(|(from, unit)| Measure { from, unit })
}

fn symbol() -> impl Strategy<Value = Symbol> {
    prop_oneof![
        definition().prop_map(Symbol::Definition),
        "[a-z][a-z0-9]{0,4}".prop_map(Symbol::PackType),
    ]
}

fn slot() -> impl Strategy<Value = Slot> {
    let maybe = || prop::option::of(selector());
    prop_oneof![
        (
            selector(),
            text(),
            selector(),
            prop::option::of(Just(RouterSelector::Receiver))
        )
            .prop_map(|(handler, method, path, router)| Slot::Route {
                handler,
                method,
                path,
                router,
            }),
        (
            selector(),
            maybe(),
            maybe(),
            maybe(),
            maybe(),
            prop::option::of(measure()),
            prop::sample::select(vec![Delivery::AtMostOnce, Delivery::AtLeastOnce])
        )
            .prop_map(
                |(handler, name, queue, bound, max_retries, retry_delay, delivery)| Slot::Task {
                    handler,
                    name,
                    queue,
                    bound,
                    max_retries,
                    retry_delay,
                    delivery,
                }
            ),
        (selector(), selector(), selector(), measure()).prop_map(|(each, name, runs, every)| {
            Slot::Schedule {
                each,
                name,
                runs,
                every,
            }
        }),
        (selector(), selector(), maybe()).prop_map(|(handler, name, group)| Slot::Command {
            handler,
            name,
            group
        }),
    ]
}

fn level() -> impl Strategy<Value = IsolationLevel> {
    prop::sample::select(vec![
        IsolationLevel::ReadUncommitted,
        IsolationLevel::ReadCommitted,
        IsolationLevel::RepeatableRead,
        IsolationLevel::Serializable,
        IsolationLevel::Autocommit,
    ])
}

fn store_rule() -> impl Strategy<Value = RuleKind> {
    let version_by =
        ("[a-z_]{1,6}", "[a-z_]{1,6}").prop_map(|(attribute, key)| VersionBy { attribute, key });
    (
        (
            definition(),
            prop::option::of(selector()),
            prop::option::of(selector()),
            prop::option::of(selector()),
            prop::option::of("[a-z_]{1,6}"),
        ),
        (
            prop::collection::btree_set(selector(), 0..3),
            prop::option::of(definition()),
            prop::option::of(version_by),
            prop::option::of(definition()),
        ),
    )
        .prop_map(
            |(
                (field, written_by, default_by, key_by, abstract_by),
                (unique_by, unique_raises, version_by, version_raises),
            )| RuleKind::Store {
                field,
                abstract_by,
                written_by,
                default_by,
                key_by,
                unique_by,
                unique_raises,
                version_by,
                version_raises,
            },
        )
}

fn rule_kind() -> impl Strategy<Value = RuleKind> {
    let effect = prop::sample::select(vec![
        EffectKind::Read,
        EffectKind::Write,
        EffectKind::Flush,
        EffectKind::Send,
        EffectKind::Request,
        EffectKind::Clock,
        EffectKind::Random,
    ]);
    let when =
        (selector(), prop::option::of(text())).prop_map(|(from, equals)| When { from, equals });
    let access = prop::sample::select(vec![Access::Call, Access::Subscript]);
    prop_oneof![
        slot().prop_map(RuleKind::Slot),
        (
            effect,
            any::<bool>(),
            prop::option::of(selector()),
            prop::collection::btree_set(definition(), 0..3),
            prop::option::of(measure()),
            prop::option::of(selector()),
            prop::collection::btree_set(selector(), 0..3),
            prop::option::of(rows()),
            prop::option::of(selector()),
            prop::option::of(selector())
        )
            .prop_map(
                |(effect, pending, on, raises, timeout, inserts, filters, rows, lock, sets)| {
                    RuleKind::Effect {
                        effect,
                        pending,
                        on,
                        raises,
                        timeout,
                        inserts,
                        filters,
                        rows,
                        lock,
                        sets,
                    }
                }
            ),
        store_rule(),
        (symbol(), selector(), prop::option::of(when))
            .prop_map(|(gives, to, when)| RuleKind::Type { gives, to, when }),
        (access, selector(), any::<bool>()).prop_map(|(access, name, required)| {
            RuleKind::Config {
                access,
                name,
                required,
            }
        }),
        (
            text(),
            prop_oneof![
                selector().prop_map(SettingValue::From),
                level().prop_map(SettingValue::Level),
            ],
            prop::option::of(prop::sample::select(vec![Means::Isolation, Means::LateAck])),
            prop::option::of(definition())
        )
            .prop_map(|(name, value, means, raises)| RuleKind::Setting {
                name,
                value,
                means,
                raises,
            }),
    ]
}

fn rule() -> impl Strategy<Value = Rule> {
    (
        id(),
        prop::option::of(symbol()),
        prop::option::of(text()),
        rule_kind(),
        source(),
    )
        .prop_map(|(id, symbol, member, kind, source)| Rule {
            id,
            symbol,
            member,
            kind,
            source,
        })
}

fn pack() -> impl Strategy<Value = Pack> {
    let class = prop::sample::select(vec![PackClass::Modelled, PackClass::Inert]);
    (
        (id(), text(), text(), prop::option::of(text()), text()),
        (class, any::<bool>(), source()),
    )
        .prop_map(
            |((id, ecosystem, package, version, generator), (class, closed, source))| Pack {
                id,
                ecosystem,
                package,
                version,
                generator,
                class,
                closed,
                source,
            },
        )
}

/// A stage 4 name, or none, as a record of stage 3 has.
fn name() -> impl Strategy<Value = Option<Name>> {
    prop::option::of((text(), text()).prop_map(|(text, call)| Name { text, call }))
}

/// A guard in a shape the parser builds: another shape is printed and read
/// back as the guard it stands for, and dropped if it has none.
fn guard() -> impl Strategy<Value = Guard> {
    id().prop_map(Guard::Pred)
        .prop_recursive(3, 12, 3, |inner| {
            prop_oneof![
                inner.clone().prop_map(|guard| Guard::Not(Box::new(guard))),
                prop::collection::vec(inner.clone(), 2..4).prop_map(Guard::And),
                prop::collection::vec(inner, 2..4).prop_map(Guard::Or),
            ]
        })
        .prop_filter_map("the text does not read back as a guard", |guard| {
            guard.to_string().parse().ok()
        })
}

fn summary() -> impl Strategy<Value = Summary> {
    let case =
        (id(), text(), prop::option::of(guard()), ids()).prop_map(|(id, name, guard, reaches)| {
            SummaryCase {
                id,
                name,
                guard,
                reaches,
            }
        });
    (text(), prop::collection::vec(case, 1..3)).prop_map(|(call, cases)| Summary { call, cases })
}

fn term() -> impl Strategy<Value = Term> {
    (id(), text(), text()).prop_map(|(id, sense, call)| Term { id, sense, call })
}

fn entity() -> impl Strategy<Value = Entity> {
    let kind = prop_oneof![
        id().prop_map(|unit| EntityKind::Service { unit }),
        Just(EntityKind::System),
        some_ids().prop_map(|drives| EntityKind::Actor { drives }),
        (id(), prop::collection::btree_set(text(), 1..3))
            .prop_map(|(unit, modules)| EntityKind::Component { unit, modules }),
    ];
    (id(), kind, name()).prop_map(|(id, kind, name)| Entity { id, kind, name })
}

fn store() -> impl Strategy<Value = Store> {
    (id(), id()).prop_map(|(id, stored)| Store { id, stored })
}

fn wire() -> impl Strategy<Value = Wire> {
    let delivery = prop::sample::select(vec![Delivery::AtMostOnce, Delivery::AtLeastOnce]);
    (id(), id(), id(), delivery, prop::option::of(id())).prop_map(
        |(id, from, to, delivery, setting)| Wire {
            id,
            from,
            to,
            matching: Match::Exact,
            delivery,
            setting,
        },
    )
}

fn port() -> impl Strategy<Value = Port> {
    let on = prop_oneof![
        id().prop_map(PortOn::Store),
        id().prop_map(PortOn::Config),
        id().prop_map(PortOn::Entry),
        text().prop_map(PortOn::Named),
    ];
    let kind = prop_oneof![
        id().prop_map(|entry| PortKind::Provided { entry }),
        (on, ids()).prop_map(|(on, effects)| PortKind::Required { on, effects }),
    ];
    (id(), kind, name()).prop_map(|(id, kind, name)| Port { id, kind, name })
}

fn state_var() -> impl Strategy<Value = StateVar> {
    (
        id(),
        id(),
        prop::collection::btree_set(written(), 0..3),
        name(),
    )
        .prop_map(|(id, field, domain, name)| StateVar {
            id,
            field,
            domain,
            name,
        })
}

fn transition_from() -> impl Strategy<Value = TransitionFrom> {
    prop_oneof![
        Just(TransitionFrom::None),
        Just(TransitionFrom::Any),
        written().prop_map(TransitionFrom::Value),
    ]
}

fn machine() -> impl Strategy<Value = Machine> {
    let transition = (transition_from(), prop::option::of(written()), id())
        .prop_map(|(from, to, by)| Transition { from, to, by });
    (id(), prop::collection::btree_set(transition, 1..4))
        .prop_map(|(id, transitions)| Machine { id, transitions })
}

fn predicate() -> impl Strategy<Value = Predicate> {
    let from = prop_oneof![
        id().prop_map(PredicateFrom::Obligation),
        (id(), text()).prop_map(|(effect, text)| PredicateFrom::Filter { effect, text }),
        (id(), external()).prop_map(|(node, exception)| PredicateFrom::Raises { node, exception }),
        id().prop_map(PredicateFrom::Turns),
    ];
    (id(), from, name()).prop_map(|(id, from, name)| Predicate { id, from, name })
}

/// A node whose kind fits the fact it stands for.
fn node() -> impl Strategy<Value = Node> {
    let effect_kind = prop::sample::select(vec![
        NodeKind::Read,
        NodeKind::Write,
        NodeKind::Flush,
        NodeKind::Send,
        NodeKind::Request,
        NodeKind::Clock,
        NodeKind::Random,
    ]);
    let obligation_kind = prop::sample::select(vec![
        NodeKind::Condition,
        NodeKind::Loop,
        NodeKind::Handler,
        NodeKind::Exit,
    ]);
    let fact = prop_oneof![
        (effect_kind, id()).prop_map(|(kind, effect)| (kind, StandsFor::Effect(effect))),
        id().prop_map(|site| (NodeKind::Call, StandsFor::Site(site))),
        (obligation_kind, id()).prop_map(|(kind, ob)| (kind, StandsFor::Obligation(ob))),
        id().prop_map(|entry| (NodeKind::Send, StandsFor::Starts(entry))),
    ];
    (id(), fact, ids()).prop_map(|(id, (kind, stands_for), decides)| Node {
        id,
        kind,
        stands_for,
        decides,
    })
}

fn edge() -> impl Strategy<Value = Edge> {
    let when = prop_oneof![
        Just(EdgeWhen::True),
        Just(EdgeWhen::False),
        Just(EdgeWhen::Iterate),
        Just(EdgeWhen::Done),
        Just(EdgeWhen::Raise),
        external().prop_map(EdgeWhen::Raises),
    ];
    (
        prop::option::of(id()),
        prop::option::of(id()),
        prop::option::of(when),
    )
        .prop_map(|(from, to, when)| Edge { from, to, when })
}

fn behavior() -> impl Strategy<Value = Behavior> {
    (
        id(),
        id(),
        prop::collection::vec(node(), 1..4),
        prop::collection::btree_set(edge(), 1..4),
        prop::option::of(summary()),
    )
        .prop_map(|(id, port, nodes, edges, summary)| Behavior {
            id,
            port,
            nodes,
            edges,
            summary,
        })
}

fn evidence() -> impl Strategy<Value = Evidence> {
    let from = prop_oneof![
        id().prop_map(IsolationFrom::Setting),
        id().prop_map(IsolationFrom::Default),
    ];
    prop_oneof![
        (level(), from, prop::option::of(external())).prop_map(|(level, from, raises)| {
            Evidence::Isolation {
                level,
                from,
                raises,
            }
        }),
        id().prop_map(|node| Evidence::Lock { node }),
        id().prop_map(|node| Evidence::Conditional { node }),
        (text(), external()).prop_map(|(field, raises)| Evidence::Version { field, raises }),
        (prop::collection::btree_set(text(), 1..3), external())
            .prop_map(|(fields, raises)| Evidence::Unique { fields, raises }),
    ]
}

fn moved() -> impl Strategy<Value = Move> {
    let verdict = prop::sample::select(vec![Verdict::Atomic, Verdict::Guarded, Verdict::NonAtomic]);
    (
        (id(), id(), some_ids(), ids()),
        verdict,
        prop::collection::btree_set(evidence(), 1..3),
        name(),
    )
        .prop_map(
            |((id, closes, nodes, writes), verdict, evidence, name)| Move {
                id,
                closes,
                nodes,
                writes,
                verdict,
                evidence,
                name,
            },
        )
}

fn ladder_level() -> impl Strategy<Value = Level> {
    let kind = prop::sample::select(vec![
        LevelKind::Outcome,
        LevelKind::Goal,
        LevelKind::Activation,
        LevelKind::Move,
    ]);
    let charter = (text(), text(), text()).prop_map(|(readers, question, call)| Charter {
        readers,
        question,
        call,
    });
    (id(), kind, prop::option::of(charter), ids()).prop_map(|(id, kind, charter, support)| Level {
        id,
        kind,
        charter,
        support,
    })
}

fn step_class() -> impl Strategy<Value = StepClass> {
    let on = prop_oneof![
        (id(), written()).prop_map(|(var, state)| ClassOn::Outcome { var, state }),
        (id(), id()).prop_map(|(actor, port)| ClassOn::Goal { actor, port }),
        id().prop_map(|port| ClassOn::Activation { port }),
    ];
    let change = (id(), transition_from(), prop::option::of(written()))
        .prop_map(|(var, from, to)| Change { var, from, to });
    let name = (text(), text(), text()).prop_map(|(text, so_that, call)| StepName {
        text,
        so_that,
        call,
    });
    (
        id(),
        on,
        prop::collection::vec(id(), 0..3),
        prop::collection::btree_set(change, 0..3),
        prop::option::of(name),
    )
        .prop_map(|(id, on, children, changes, name)| StepClass {
            id,
            on,
            children,
            changes,
            name,
        })
}

proptest! {
    #[test]
    fn an_accepted_selector_displays_back_to_its_text(
        text in "(arg:|origin:arg:|param:|kw:|item:|decorated:?|receiver|result|assigned|key)(0|[1-9]|[a-z_]|[A-Z+:-]){0,4}"
    ) {
        if let Ok(selector) = text.parse::<Selector>() {
            prop_assert_eq!(selector.to_string(), text);
        }
    }

    #[test]
    fn a_selector_reads_back_from_its_text(selector in selector()) {
        prop_assert_eq!(selector.to_string().parse::<Selector>(), Ok(selector));
    }
}

/// Records written and read back are the same records, sorted.
macro_rules! reads_back_sorted {
    ($($test:ident: $strategy:ident => $record:ty;)*) => {
        proptest! {
            $(
                #[test]
                fn $test(records in prop::collection::vec($strategy(), 0..5)) {
                    let mut sorted = records.clone();
                    sorted.sort();
                    prop_assert_eq!(jsonl::read::<$record>(&jsonl::write(&records)), Ok(sorted));
                }
            )*
        }
    };
}

reads_back_sorted! {
    entities_read_back_sorted: entity => Entity;
    stores_read_back_sorted: store => Store;
    ports_read_back_sorted: port => Port;
    wires_read_back_sorted: wire => Wire;
    state_vars_read_back_sorted: state_var => StateVar;
    machines_read_back_sorted: machine => Machine;
    predicates_read_back_sorted: predicate => Predicate;
    behaviors_read_back_sorted: behavior => Behavior;
    moves_read_back_sorted: moved => Move;
    terms_read_back_sorted: term => Term;
    levels_read_back_sorted: ladder_level => Level;
    step_classes_read_back_sorted: step_class => StepClass;
    entries_read_back_sorted: entry => Entry;
    effects_read_back_sorted: effect => Effect;
    stored_read_back_sorted: stored => Stored;
    fields_read_back_sorted: field => Field;
    obligations_read_back_sorted: obligation => Obligation;
    flows_read_back_sorted: flow => Flow;
    calls_read_back_sorted: call => Call;
    configs_read_back_sorted: config => Config;
    settings_read_back_sorted: setting => Setting;
    pack_uses_read_back_sorted: pack_use => PackUse;
    packs_read_back_sorted: pack => Pack;
    rules_read_back_sorted: rule => Rule;
}

/// A file the reader accepts, after one edit of a written file, writes
/// back to its bytes.
macro_rules! writes_back_its_bytes {
    ($($test:ident: $strategy:ident => $record:ty;)*) => {
        proptest! {
            $(
                #[test]
                fn $test(
                    records in prop::collection::vec($strategy(), 0..4),
                    at in any::<prop::sample::Index>(),
                    edit in edit(),
                ) {
                    let text = edited(&jsonl::write(&records), at, edit);
                    if let Ok(read) = jsonl::read::<$record>(&text) {
                        prop_assert_eq!(jsonl::write(&read), text);
                    }
                }
            )*
        }
    };
}

writes_back_its_bytes! {
    an_accepted_entity_file_writes_back_to_its_bytes: entity => Entity;
    an_accepted_store_file_writes_back_to_its_bytes: store => Store;
    an_accepted_port_file_writes_back_to_its_bytes: port => Port;
    an_accepted_wire_file_writes_back_to_its_bytes: wire => Wire;
    an_accepted_state_var_file_writes_back_to_its_bytes: state_var => StateVar;
    an_accepted_machine_file_writes_back_to_its_bytes: machine => Machine;
    an_accepted_predicate_file_writes_back_to_its_bytes: predicate => Predicate;
    an_accepted_behavior_file_writes_back_to_its_bytes: behavior => Behavior;
    an_accepted_move_file_writes_back_to_its_bytes: moved => Move;
    an_accepted_term_file_writes_back_to_its_bytes: term => Term;
    an_accepted_level_file_writes_back_to_its_bytes: ladder_level => Level;
    an_accepted_step_class_file_writes_back_to_its_bytes: step_class => StepClass;
}

fn lines() -> impl Strategy<Value = Lines> {
    (1_u32..60, 0_u32..4).prop_map(|(first, more)| {
        Lines::new(first, first + more).expect("first is at least 1 and last no less")
    })
}

fn anchor() -> impl Strategy<Value = Anchor> {
    (id(), "[a-z_./]{1,12}", lines(), any::<String>()).prop_map(|(id, path, lines, quote)| Anchor {
        id,
        path,
        lines,
        quote,
    })
}

fn diagnostic() -> impl Strategy<Value = Diagnostic> {
    let at = ("[a-z_./]{1,12}", lines()).prop_map(|(path, lines)| Location { path, lines });
    (
        prop::option::of(id()),
        prop::sample::select(Code::ALL.to_vec()),
        prop::option::of(at),
        any::<String>(),
    )
        .prop_map(|(id, code, at, message)| Diagnostic {
            id,
            code,
            at,
            message,
        })
}

/// The bytes of `text` with `edit` applied at the character boundary nearest
/// `at`: a character inserted, or the character there removed.
fn edited(text: &str, at: prop::sample::Index, edit: Option<char>) -> String {
    let boundaries: Vec<usize> = text
        .char_indices()
        .map(|(i, _)| i)
        .chain([text.len()])
        .collect();
    let at = boundaries[at.index(boundaries.len())];
    let mut text = text.to_owned();
    match edit {
        Some(c) => text.insert(at, c),
        None if at < text.len() => drop(text.remove(at)),
        None => {}
    }
    text
}

fn edit() -> impl Strategy<Value = Option<char>> {
    prop::option::of(prop::sample::select(vec![
        ' ', '\n', '\r', ',', '"', '{', '}', '[', ']', '0', 'a', '/',
    ]))
}

proptest! {
    #[test]
    fn anchors_read_back_sorted(anchors in prop::collection::vec(anchor(), 0..6)) {
        let mut sorted = anchors.clone();
        sorted.sort();
        prop_assert_eq!(jsonl::read::<Anchor>(&jsonl::write(&anchors)), Ok(sorted));
    }

    #[test]
    fn diagnostics_read_back_sorted(diagnostics in prop::collection::vec(diagnostic(), 0..6)) {
        let mut sorted = diagnostics.clone();
        sorted.sort();
        prop_assert_eq!(jsonl::read::<Diagnostic>(&jsonl::write(&diagnostics)), Ok(sorted));
    }

    #[test]
    fn an_accepted_anchor_file_writes_back_to_its_bytes(
        anchors in prop::collection::vec(anchor(), 0..4),
        at in any::<prop::sample::Index>(),
        edit in edit(),
    ) {
        let text = edited(&jsonl::write(&anchors), at, edit);
        if let Ok(records) = jsonl::read::<Anchor>(&text) {
            prop_assert_eq!(jsonl::write(&records), text);
        }
    }

    #[test]
    fn an_accepted_diagnostic_file_writes_back_to_its_bytes(
        diagnostics in prop::collection::vec(diagnostic(), 0..4),
        at in any::<prop::sample::Index>(),
        edit in edit(),
    ) {
        let text = edited(&jsonl::write(&diagnostics), at, edit);
        if let Ok(records) = jsonl::read::<Diagnostic>(&text) {
            prop_assert_eq!(jsonl::write(&records), text);
        }
    }
}
