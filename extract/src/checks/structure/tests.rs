use mental_model::{
    Edge, Evidence, External, Id, IsolationFrom, IsolationLevel, Package, Port, PortKind, PortOn,
    Predicate, PredicateFrom, StandsFor, Transition, TransitionFrom, Verdict,
};

use crate::checks::tests::{Built, Fixture, MACHINE, fact, id};

const FAULT: &str = "this is a fault of mentalc, not of the project: report it with the \
                     project's files";

fn sound() -> Built {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush commit"],
            &["->get", "get>claim", "claim>commit", "commit>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["get", "claim"], Verdict::Atomic, &[]);
    fixture.build()
}

#[test]
fn a_reference_to_no_record_is_reference_missing() {
    let mut built = sound();
    built
        .facts
        .effects
        .retain(|effect| !effect.id.as_str().ends_with(":claim"));
    let behavior = &mut built.mechanical.behaviors[0];
    behavior.edges.insert(Edge {
        from: Some(id("s/worker/beh:work/n:commit")),
        to: Some(id("s/worker/beh:work/n:gone")),
        when: None,
    });
    built.mechanical.moves[0].id = id("s/worker/beh:rest/move:commit");
    let effect = "s/unit:s/effect:claim";
    let machine = "s/db/store:job/var:status/machine:status";
    assert_eq!(
        built.checked(),
        [
            format!(
                "reference-missing {machine}: `{machine}` names `{effect}` as its transition's \
                 write, and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:rest/move:commit: \
                 `s/worker/beh:rest/move:commit` names `s/worker/beh:rest` as its behavior, \
                 and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:work: `s/worker/beh:work` names `{effect}` as \
                 its node's effect, and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:work: `s/worker/beh:work` names \
                 `s/worker/beh:work/n:gone` as its edge's end, and the model holds no such \
                 record; {FAULT}"
            ),
        ]
    );
}

#[test]
fn a_missing_node_two_edges_name_is_reported_once() {
    let mut built = sound();
    let gone = id("s/worker/beh:work/n:gone");
    built.mechanical.behaviors[0].edges.extend([
        Edge {
            from: Some(id("s/worker/beh:work/n:commit")),
            to: Some(gone.clone()),
            when: None,
        },
        Edge {
            from: Some(gone),
            to: None,
            when: None,
        },
    ]);
    assert_eq!(
        built.checked(),
        [format!(
            "reference-missing s/worker/beh:work: `s/worker/beh:work` names \
             `s/worker/beh:work/n:gone` as its edge's end, and the model holds no such \
             record; {FAULT}"
        )]
    );
}

fn required(on: PortOn, effects: &[Id]) -> Port {
    Port {
        id: id(PORT),
        kind: PortKind::Required {
            on,
            effects: effects.iter().cloned().collect(),
        },
        name: None,
    }
}

fn evidence(built: &mut Built, evidence: Evidence) {
    built.mechanical.moves[0].evidence.insert(evidence);
}

fn stands_for(built: &mut Built, stands_for: StandsFor) {
    built.mechanical.behaviors[0].nodes[0].stands_for = stands_for;
}

/// The holder, what it names the reference as, the ID it names, and how
/// the sound model is broken to name it.
type Row = (&'static str, &'static str, &'static str, fn(&mut Built));

const PORT: &str = "s/worker/port:more";
const BEHAVIOR: &str = "s/worker/beh:work";
const MOVE: &str = "s/worker/beh:work/move:commit";
const GONE_NODE: &str = "s/worker/beh:work/n:gone";
const GONE_VAR: &str = "s/db/store:job/var:gone";

const ROWS: [Row; 27] = [
    (
        "s/db/store:job",
        "stored class",
        "s/unit:s/stored:gone",
        |b| {
            b.mechanical.stores[0].stored = fact("stored", "gone");
        },
    ),
    (
        "s/worker/port:work",
        "entry point",
        "s/unit:s/entry:gone",
        |b| {
            b.mechanical.ports[0].kind = PortKind::Provided {
                entry: fact("entry", "gone"),
            };
        },
    ),
    (PORT, "store", "s/db/store:gone", |b| {
        let on = PortOn::Store(id("s/db/store:gone"));
        b.mechanical.ports.push(required(on, &[]));
    }),
    (PORT, "config", "s/unit:s/config:gone", |b| {
        let on = PortOn::Config(fact("config", "gone"));
        b.mechanical.ports.push(required(on, &[]));
    }),
    (PORT, "entry point", "s/unit:s/entry:gone", |b| {
        let on = PortOn::Entry(fact("entry", "gone"));
        b.mechanical.ports.push(required(on, &[]));
    }),
    (PORT, "effect", "s/unit:s/effect:gone", |b| {
        let on = PortOn::Named("smtp".to_owned());
        let port = required(on, &[fact("effect", "gone")]);
        b.mechanical.ports.push(port);
    }),
    (
        "s/db/store:job/var:status",
        "field",
        "s/unit:s/field:gone",
        |b| {
            b.mechanical.state_vars[0].field = fact("field", "gone");
        },
    ),
    (
        "s/db/store:job/var:gone/machine:gone",
        "variable",
        GONE_VAR,
        |b| {
            b.mechanical.machines[0].id = id("s/db/store:job/var:gone/machine:gone");
        },
    ),
    (MACHINE, "transition's write", "s/unit:s/effect:gone", |b| {
        b.mechanical.machines[0].transitions.insert(Transition {
            from: TransitionFrom::Any,
            to: None,
            by: fact("effect", "gone"),
        });
    }),
    ("s/worker/pred:p", "obligation", "s/unit:s/ob:gone", |b| {
        b.mechanical.predicates.push(Predicate {
            id: id("s/worker/pred:p"),
            from: PredicateFrom::Obligation(fact("ob", "gone")),
            name: None,
        });
    }),
    ("s/worker/pred:p", "effect", "s/unit:s/effect:gone", |b| {
        b.mechanical.predicates.push(Predicate {
            id: id("s/worker/pred:p"),
            from: PredicateFrom::Filter {
                effect: fact("effect", "gone"),
                text: "x".to_owned(),
            },
            name: None,
        });
    }),
    ("s/worker/pred:p", "node", GONE_NODE, |b| {
        b.mechanical.predicates.push(Predicate {
            id: id("s/worker/pred:p"),
            from: PredicateFrom::Raises {
                node: id(GONE_NODE),
                exception: External {
                    package: Package::Stdlib,
                    module: "builtins".to_owned(),
                    name: "OSError".to_owned(),
                },
            },
            name: None,
        });
    }),
    ("s/worker/pred:p", "node", "s/worker/beh:gone/n:loop", |b| {
        b.mechanical.predicates.push(Predicate {
            id: id("s/worker/pred:p"),
            from: PredicateFrom::Turns(id("s/worker/beh:gone/n:loop")),
            name: None,
        });
    }),
    (BEHAVIOR, "port", "s/worker/port:gone", |b| {
        b.mechanical.behaviors[0].port = id("s/worker/port:gone");
    }),
    (BEHAVIOR, "node's effect", "s/unit:s/effect:gone", |b| {
        stands_for(b, StandsFor::Effect(fact("effect", "gone")));
    }),
    (BEHAVIOR, "node's call", "s/unit:s/site:gone", |b| {
        stands_for(b, StandsFor::Site(fact("site", "gone")));
    }),
    (BEHAVIOR, "node's obligation", "s/unit:s/ob:gone", |b| {
        stands_for(b, StandsFor::Obligation(fact("ob", "gone")));
    }),
    (BEHAVIOR, "node's entry point", "s/unit:s/entry:gone", |b| {
        stands_for(b, StandsFor::Starts(fact("entry", "gone")));
    }),
    (BEHAVIOR, "node's predicate", "s/worker/pred:gone", |b| {
        let node = &mut b.mechanical.behaviors[0].nodes[0];
        node.decides.insert(id("s/worker/pred:gone"));
    }),
    (BEHAVIOR, "edge's end", GONE_NODE, |b| {
        b.mechanical.behaviors[0].edges.insert(Edge {
            from: None,
            to: Some(id(GONE_NODE)),
            when: None,
        });
    }),
    (
        "s/worker/beh:gone/move:commit",
        "behavior",
        "s/worker/beh:gone",
        |b| b.mechanical.moves[0].id = id("s/worker/beh:gone/move:commit"),
    ),
    (MOVE, "closing node", GONE_NODE, |b| {
        b.mechanical.moves[0].closes = id(GONE_NODE);
    }),
    (MOVE, "node", GONE_NODE, |b| {
        b.mechanical.moves[0].nodes.insert(id(GONE_NODE));
    }),
    (MOVE, "evidence's node", GONE_NODE, |b| {
        evidence(
            b,
            Evidence::Lock {
                node: id(GONE_NODE),
            },
        );
    }),
    (MOVE, "evidence's node", GONE_NODE, |b| {
        evidence(
            b,
            Evidence::Conditional {
                node: id(GONE_NODE),
            },
        );
    }),
    (MOVE, "isolation's setting", "s/unit:s/setting:gone", |b| {
        let from = IsolationFrom::Setting(fact("setting", "gone"));
        let level = IsolationLevel::Serializable;
        let isolation = Evidence::Isolation {
            level,
            from,
            raises: None,
        };
        evidence(b, isolation);
    }),
    (MOVE, "variable", GONE_VAR, |b| {
        b.mechanical.moves[0].writes.insert(id(GONE_VAR));
    }),
];

#[test]
fn each_kind_of_reference_to_no_record_is_reference_missing() {
    for (holder, what, named, broken) in ROWS {
        let mut built = sound();
        broken(&mut built);
        assert_eq!(
            built.checked(),
            [format!(
                "reference-missing {holder}: `{holder}` names `{named}` as its {what}, and the \
                 model holds no such record; {FAULT}"
            )],
            "{holder}'s {what}"
        );
    }
}

#[test]
fn a_moved_anchor_is_not_broken() {
    let mut built = sound();
    built
        .files
        .insert("src/get.py".to_owned(), "\nget\n".to_owned());
    assert_eq!(built.checked(), Vec::<String>::new());
}

#[test]
fn a_broken_anchor_is_anchor_broken() {
    let mut built = sound();
    built
        .files
        .insert("src/claim.py".to_owned(), "claimed\n".to_owned());
    built.files.remove("src/commit.py");
    assert_eq!(
        built.checked(),
        [
            format!(
                "anchor-broken s/unit:s/effect:claim: the anchor of `s/unit:s/effect:claim` \
                 quotes text that is not in src/claim.py as the build read it; {FAULT}"
            ),
            format!(
                "anchor-broken s/unit:s/effect:commit: the anchor of `s/unit:s/effect:commit` \
                 names src/commit.py, which the build did not read; {FAULT}"
            ),
        ]
    );
}
