//! The small system `s` every check's tests build: hand-written stage 3
//! records of the store `job` and its variable `status`, with the facts
//! they name and a file for each anchor, so the structural and anchor
//! checks pass on it unless a test breaks it.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Anchor, Behavior, Edge, EdgeWhen, Effect, Entity, EntityKind, Entry, Evidence, External, Id,
    IsolationFrom, IsolationLevel, Lines, Machine, Move, Node, NodeKind, Obligation, Package, Port,
    PortKind, PortOn, StandsFor, StateVar, Store, Stored, Transition, TransitionFrom, Verdict,
    Written, jsonl,
};

use super::check;
use crate::mechanical::Mechanical;
use crate::python::{Facts, PythonFile, Sites};

pub(super) const UNIT: &str = "s/unit:s";
pub(super) const VAR: &str = "s/db/store:job/var:status";
pub(super) const MACHINE: &str = "s/db/store:job/var:status/machine:status";

pub(super) fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

/// A fact of the unit, by its kind's word and slug.
pub(super) fn fact(kind: &str, slug: &str) -> Id {
    id(&format!("{UNIT}/{kind}:{slug}"))
}

/// What the store and the database's level raise in `s`.
pub(super) fn store_error() -> External {
    External {
        package: Package::Pin(fact("pin", "frame")),
        module: "frame".to_owned(),
        name: "Error".to_owned(),
    }
}

/// The level of a transaction no setting gives a level.
pub(super) fn read_committed() -> Evidence {
    Evidence::Isolation {
        level: IsolationLevel::ReadCommitted,
        from: IsolationFrom::Default(id("postgres/rule:setting-isolation-level")),
        raises: None,
    }
}

/// The value `Status.<name>`, or the literal `name` when it is quoted.
fn value(name: &str) -> Written {
    if name.starts_with('\'') {
        return Written::Literal(name.to_owned());
    }
    Written::Member(mental_model::Definition {
        module: "app".to_owned(),
        name: format!("Status.{name}"),
    })
}

fn one<T: serde::de::DeserializeOwned + serde::Serialize + Ord>(line: &str) -> T {
    jsonl::read(&format!("{line}\n"))
        .unwrap_or_else(|error| panic!("{line}: {error}"))
        .remove(0)
}

#[derive(Default)]
pub(super) struct Fixture {
    entries: Vec<Entry>,
    effects: BTreeMap<Id, Effect>,
    obligations: BTreeMap<Id, Obligation>,
    ports: Vec<Port>,
    behaviors: Vec<Behavior>,
    transitions: BTreeSet<Transition>,
    moves: Vec<Move>,
}

/// The service an entry point's kind makes.
fn service(kind: &str) -> &'static str {
    match kind {
        "route" => "api",
        "task" => "worker",
        "command" => "command",
        "schedule" => "scheduler",
        _ => panic!("{kind}: a fixture's entry point is a route, task, command or schedule"),
    }
}

impl Fixture {
    pub(super) fn new() -> Fixture {
        Fixture::default()
    }

    fn entry(&mut self, slug: &str, kind: &str) -> Id {
        let entry = fact("entry", slug);
        self.entries.push(one(&format!(
            r#"{{"id":"{entry}","kind":{kind},"site":"{}","source":"extractor"}}"#,
            fact("site", slug)
        )));
        entry
    }

    /// Adds `handler`, an entry point of `kind` (`route`, `task` or
    /// `command`), with its provided port and behavior: each node is its
    /// kind and slug, a `send` with `>` and the handler whose entry point
    /// it starts, and stands for the effect or obligation of its slug;
    /// each edge is `from>to`, `-` for none, with `:` and its `when`
    /// (`true`, `false`, `iterate`, `done` or `raises`, of `store_error`).
    pub(super) fn behavior(
        &mut self,
        kind: &str,
        handler: &str,
        nodes: &[&str],
        edges: &[&str],
    ) -> &mut Fixture {
        let service = service(kind);
        let word = match kind {
            "route" => format!(
                r#"{{"route":{{"handler":{{"module":"app","name":"{handler}"}},"method":"POST","path":"/"}}}}"#
            ),
            "task" => format!(r#"{{"task":{{"handler":{{"module":"app","name":"{handler}"}}}}}}"#),
            _ => format!(
                r#"{{"command":{{"handler":{{"module":"app","name":"{handler}"}},"name":"{handler}"}}}}"#
            ),
        };
        let entry = self.entry(handler, &word);
        let port = id(&format!("s/{service}/port:{handler}"));
        self.ports.push(Port {
            id: port.clone(),
            kind: PortKind::Provided { entry },
            name: None,
        });
        let behavior = id(&format!("s/{service}/beh:{handler}"));
        let node = |slug: &str| id(&format!("{behavior}/n:{slug}"));
        let mut built = Vec::new();
        for spec in nodes {
            let (word, slug) = spec.split_once(' ').expect("a node is its kind and slug");
            let (slug, starts) = slug
                .split_once('>')
                .map_or((slug, None), |(s, t)| (s, Some(t)));
            let (kind, stands_for) = if let Some(kind) = effect_kind(word) {
                let effect = fact("effect", slug);
                self.effects.insert(
                    effect.clone(),
                    one(&format!(
                        r#"{{"id":"{effect}","site":"{}","in":{{"module":"app","name":"{handler}"}},"kind":"{word}","source":"extractor"}}"#,
                        fact("site", slug)
                    )),
                );
                if let Some(started) = starts {
                    self.ports.push(Port {
                        id: id(&format!("s/{service}/port:entry-{started}-{slug}")),
                        kind: PortKind::Required {
                            on: PortOn::Entry(fact("entry", started)),
                            effects: BTreeSet::from([effect.clone()]),
                        },
                        name: None,
                    });
                }
                (kind, StandsFor::Effect(effect))
            } else {
                let obligation = fact("ob", slug);
                self.obligations.insert(
                    obligation.clone(),
                    one(&format!(
                        r#"{{"id":"{obligation}","in":{{"module":"app","name":"{handler}"}},"kind":"{word}","source":"extractor"}}"#
                    )),
                );
                let kind = match word {
                    "condition" => NodeKind::Condition,
                    "loop" => NodeKind::Loop,
                    "handler" => NodeKind::Handler,
                    "exit" => NodeKind::Exit,
                    _ => panic!("{word}: no such node kind"),
                };
                (kind, StandsFor::Obligation(obligation))
            };
            built.push(Node {
                id: node(slug),
                kind,
                stands_for,
                decides: BTreeSet::new(),
            });
        }
        let edges = edges
            .iter()
            .map(|spec| {
                let (ends, when) = spec
                    .split_once(':')
                    .map_or((*spec, None), |(e, w)| (e, Some(w)));
                let (from, to) = ends.split_once('>').expect("an edge is `from>to`");
                let end = |slug: &str| (slug != "-").then(|| node(slug));
                Edge {
                    from: end(from),
                    to: end(to),
                    when: when.map(|when| match when {
                        "true" => EdgeWhen::True,
                        "false" => EdgeWhen::False,
                        "iterate" => EdgeWhen::Iterate,
                        "done" => EdgeWhen::Done,
                        "raises" => EdgeWhen::Raises(store_error()),
                        _ => panic!("{when}: no such edge"),
                    }),
                }
            })
            .collect();
        self.behaviors.push(Behavior {
            id: behavior,
            port,
            nodes: built,
            edges,
            summary: None,
        });
        self
    }

    /// Adds the schedule `name`, which starts `handler`'s entry point.
    pub(super) fn schedule(&mut self, name: &str, handler: &str) -> &mut Fixture {
        let started = fact("entry", handler);
        let entry = self.entry(
            name,
            &format!(
                r#"{{"schedule":{{"runs":{{"entry":"{started}"}},"name":"{name}","every":60000}}}}"#
            ),
        );
        let port = id(&format!("s/scheduler/port:{name}"));
        self.ports.push(Port {
            id: port.clone(),
            kind: PortKind::Provided { entry },
            name: None,
        });
        let behavior = id(&format!("s/scheduler/beh:{name}"));
        let node = id(&format!("{behavior}/n:{handler}"));
        self.behaviors.push(Behavior {
            id: behavior,
            port,
            nodes: vec![Node {
                id: node.clone(),
                kind: NodeKind::Send,
                stands_for: StandsFor::Starts(started),
                decides: BTreeSet::new(),
            }],
            edges: BTreeSet::from([
                Edge {
                    from: None,
                    to: Some(node.clone()),
                    when: None,
                },
                Edge {
                    from: Some(node),
                    to: None,
                    when: None,
                },
            ]),
            summary: None,
        });
        self
    }

    /// Adds a write of `status` that no behavior makes.
    pub(super) fn effect(&mut self, slug: &str) -> &mut Fixture {
        let effect = fact("effect", slug);
        self.effects.insert(
            effect.clone(),
            one(&format!(
                r#"{{"id":"{effect}","site":"{}","in":{{"module":"app","name":"{slug}"}},"kind":"write","source":"extractor"}}"#,
                fact("site", slug)
            )),
        );
        self
    }

    /// Adds a transition of `status` from `from` (`none`, `any` or a
    /// value, see [`value`]) to `to` (`?` for an unknown value) by the
    /// effect `by`.
    pub(super) fn transition(&mut self, from: &str, to: &str, by: &str) -> &mut Fixture {
        self.transitions.insert(Transition {
            from: match from {
                "none" => TransitionFrom::None,
                "any" => TransitionFrom::Any,
                name => TransitionFrom::Value(value(name)),
            },
            to: (to != "?").then(|| value(to)),
            by: fact("effect", by),
        });
        self
    }

    /// Adds the move of `handler`'s behavior that closes at the node
    /// `closes` and holds `nodes` besides, writing `status`, with
    /// `evidence`, and `read_committed` when that has no isolation.
    pub(super) fn r#move(
        &mut self,
        handler: &str,
        closes: &str,
        nodes: &[&str],
        verdict: Verdict,
        evidence: &[Evidence],
    ) -> &mut Fixture {
        let behavior = &self
            .behaviors
            .iter()
            .find(|behavior| behavior.id.as_str().ends_with(&format!("/beh:{handler}")))
            .expect("the move's handler has its behavior")
            .id;
        let node = |slug: &str| id(&format!("{behavior}/n:{slug}"));
        let mut held: BTreeSet<Id> = nodes.iter().map(|slug| node(slug)).collect();
        held.insert(node(closes));
        let mut all: BTreeSet<Evidence> = evidence.iter().cloned().collect();
        if !evidence
            .iter()
            .any(|evidence| matches!(evidence, Evidence::Isolation { .. }))
        {
            all.insert(read_committed());
        }
        self.moves.push(Move {
            id: id(&format!("{behavior}/move:{closes}")),
            closes: node(closes),
            nodes: held,
            writes: BTreeSet::from([id(VAR)]),
            verdict,
            evidence: all,
            name: None,
        });
        self
    }

    /// The model, the facts it names, and a file for each anchor.
    pub(super) fn build(&self) -> Built {
        let services: BTreeSet<&str> = self
            .ports
            .iter()
            .map(|port| port.id.as_str().split('/').nth(1).unwrap())
            .collect();
        let mut entities: Vec<Entity> = services
            .into_iter()
            .map(|service| Entity {
                id: id(&format!("s/{service}")),
                kind: EntityKind::Service { unit: id(UNIT) },
                name: None,
            })
            .collect();
        entities.push(Entity {
            id: id("s/db"),
            kind: EntityKind::System,
            name: None,
        });
        let stored = fact("stored", "app-job");
        let field = fact("field", "app-job-status");
        let domain = self
            .transitions
            .iter()
            .flat_map(|transition| {
                let from = match &transition.from {
                    TransitionFrom::Value(value) => Some(value.clone()),
                    TransitionFrom::None | TransitionFrom::Any => None,
                };
                from.into_iter().chain(transition.to.clone())
            })
            .collect();
        let mechanical = Mechanical {
            entities,
            stores: vec![Store {
                id: id("s/db/store:job"),
                stored: stored.clone(),
            }],
            ports: self.ports.clone(),
            state_vars: vec![StateVar {
                id: id(VAR),
                field: field.clone(),
                domain,
                name: None,
            }],
            machines: if self.transitions.is_empty() {
                Vec::new()
            } else {
                vec![Machine {
                    id: id(MACHINE),
                    transitions: self.transitions.clone(),
                }]
            },
            predicates: Vec::new(),
            behaviors: self.behaviors.clone(),
            moves: self.moves.clone(),
            anchors: Vec::new(),
        };
        let mut anchors = Vec::new();
        let mut files = BTreeMap::new();
        let ids = self.entries.iter().map(|entry| &entry.id);
        let ids = ids
            .chain(self.effects.keys())
            .chain(self.obligations.keys());
        for fact in ids {
            let slug = fact.as_str().rsplit(':').next().unwrap();
            let path = format!("src/{slug}.py");
            files.insert(path.clone(), format!("{slug}\n"));
            anchors.push(Anchor {
                id: fact.clone(),
                path,
                lines: Lines::new(1, 1).unwrap(),
                quote: slug.to_owned(),
            });
        }
        let facts = Facts {
            entries: self.entries.clone(),
            effects: self.effects.values().cloned().collect(),
            obligations: self.obligations.values().cloned().collect(),
            fields: vec![one(&format!(
                r#"{{"id":"{field}","owner":{{"module":"app","name":"Job"}},"name":"status","source":"extractor"}}"#
            ))],
            stored: vec![one::<Stored>(&format!(
                r#"{{"id":"{stored}","class":{{"module":"app","name":"Job"}},"rule":"frame/rule:store","source":"extractor"}}"#
            ))],
            anchors,
            ..Facts::default()
        };
        Built {
            mechanical,
            facts,
            sites: Sites {
                sites: Vec::new(),
                anchors: Vec::new(),
            },
            files,
        }
    }

    /// Each diagnostic the checks give, as `code id: message`.
    pub(super) fn checked(&self) -> Vec<String> {
        self.build().checked()
    }
}

fn effect_kind(word: &str) -> Option<NodeKind> {
    match word {
        "read" => Some(NodeKind::Read),
        "write" => Some(NodeKind::Write),
        "flush" => Some(NodeKind::Flush),
        "send" => Some(NodeKind::Send),
        _ => None,
    }
}

pub(super) struct Built {
    pub(super) mechanical: Mechanical,
    pub(super) facts: Facts,
    pub(super) sites: Sites,
    pub(super) files: BTreeMap<String, String>,
}

impl Built {
    pub(super) fn checked(&self) -> Vec<String> {
        let files: Vec<PythonFile> = self
            .files
            .iter()
            .map(|(path, text)| PythonFile { path, text })
            .collect();
        check(&self.mechanical, &self.facts, &self.sites, &files)
            .iter()
            .map(|diagnostic| {
                let code = jsonl::write(&[diagnostic.code]);
                let about = diagnostic.id.as_ref().map_or("-", Id::as_str);
                format!(
                    "{} {about}: {}",
                    code.trim().trim_matches('"'),
                    diagnostic.message
                )
            })
            .collect()
    }
}

#[test]
fn a_sound_model_gives_nothing() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush commit"],
            &["->get", "get>claim", "claim>commit", "commit>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["claim"], Verdict::Atomic, &[]);
    assert_eq!(fixture.checked(), Vec::<String>::new());
}

#[test]
fn a_broken_model_gives_only_its_structural_errors() {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush commit"],
            &["->get", "get>claim", "claim>commit", "commit>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["get", "claim"], Verdict::NonAtomic, &[]);
    let mut built = fixture.build();
    built.facts.fields.clear();
    assert_eq!(
        built.checked(),
        [format!(
            "reference-missing {VAR}: `{VAR}` names `s/unit:s/field:app-job-status` as its \
             field, and the model holds no such record; this is a fault of mentalc, not of \
             the project: report it with the project's files"
        )]
    );
}
