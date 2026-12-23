//! The hand-written references, `examples/report-jobs/model/` and
//! `examples/report-jobs-java/model/`, checked against their examples' own
//! files. They are only ever read here.

use std::collections::BTreeSet;

use mental_model::{
    Anchor, Behavior, BuildUnit, Call, ClassOn, Config, EdgeWhen, Effect, Entity, EntityKind,
    Entry, EntryKind, Evidence, External, Field, Flow, Guard, Id, IsolationFrom, IsolationLevel,
    Level, Machine, Move, Obligation, Package, Pin, Port, PortKind, PortOn, Predicate,
    PredicateFrom, Runs, Setting, Site, StandsFor, StateVar, Step, StepClass, Store, Stored, Term,
    Test, Touched, TransitionFrom, Verdict, Wire, Written, jsonl,
};

/// One example: its reference records and every file its anchors quote.
struct Reference {
    units: &'static str,
    pins: &'static str,
    sites: &'static str,
    entries: &'static str,
    effects: &'static str,
    fields: &'static str,
    obligations: &'static str,
    flows: &'static str,
    calls: &'static str,
    configs: &'static str,
    settings: &'static str,
    stored: &'static str,
    entities: &'static str,
    stores: &'static str,
    ports: &'static str,
    state_vars: &'static str,
    machines: &'static str,
    predicates: &'static str,
    behaviors: &'static str,
    moves: &'static str,
    terms: &'static str,
    wires: &'static str,
    levels: &'static str,
    classes: &'static str,
    anchors: &'static str,
    files: &'static [(&'static str, &'static str)],
}

macro_rules! example_files {
    ($example:literal: $($path:literal),+ $(,)?) => {
        &[$(($path, include_str!(concat!("../../examples/", $example, "/", $path)))),+]
    };
}

macro_rules! reference {
    ($example:literal: $($path:literal),+ $(,)?) => {
        Reference {
            units: include_str!(concat!("../../examples/", $example, "/model/build_unit.jsonl")),
            pins: include_str!(concat!("../../examples/", $example, "/model/pin.jsonl")),
            sites: include_str!(concat!("../../examples/", $example, "/model/site.jsonl")),
            entries: include_str!(concat!("../../examples/", $example, "/model/entry.jsonl")),
            effects: include_str!(concat!("../../examples/", $example, "/model/effect.jsonl")),
            fields: include_str!(concat!("../../examples/", $example, "/model/field.jsonl")),
            obligations: include_str!(concat!(
                "../../examples/",
                $example,
                "/model/obligation.jsonl"
            )),
            flows: include_str!(concat!("../../examples/", $example, "/model/flow.jsonl")),
            calls: include_str!(concat!("../../examples/", $example, "/model/call.jsonl")),
            configs: include_str!(concat!("../../examples/", $example, "/model/config.jsonl")),
            settings: include_str!(concat!("../../examples/", $example, "/model/setting.jsonl")),
            stored: include_str!(concat!("../../examples/", $example, "/model/stored.jsonl")),
            entities: include_str!(concat!("../../examples/", $example, "/model/entity.jsonl")),
            stores: include_str!(concat!("../../examples/", $example, "/model/store.jsonl")),
            ports: include_str!(concat!("../../examples/", $example, "/model/port.jsonl")),
            state_vars: include_str!(concat!(
                "../../examples/",
                $example,
                "/model/state_var.jsonl"
            )),
            machines: include_str!(concat!("../../examples/", $example, "/model/machine.jsonl")),
            predicates: include_str!(concat!(
                "../../examples/",
                $example,
                "/model/predicate.jsonl"
            )),
            behaviors: include_str!(concat!("../../examples/", $example, "/model/behavior.jsonl")),
            moves: include_str!(concat!("../../examples/", $example, "/model/move.jsonl")),
            terms: "",
            wires: "",
            levels: "",
            classes: "",
            anchors: include_str!(concat!("../../examples/", $example, "/model/anchors.jsonl")),
            files: example_files!($example: $($path),+),
        }
    };
}

/// The one reference stages 4, 5 and 6 are written for by hand.
const REPORT_JOBS: Reference = Reference {
    terms: include_str!("../../examples/report-jobs/model/term.jsonl"),
    wires: include_str!("../../examples/report-jobs/model/wire.jsonl"),
    levels: include_str!("../../examples/report-jobs/model/level.jsonl"),
    classes: include_str!("../../examples/report-jobs/model/step_class.jsonl"),
    ..reference!("report-jobs":
        "pyproject.toml",
        "uv.lock",
        "src/app/api.py",
        "src/app/cli.py",
        "src/app/db.py",
        "src/app/models.py",
        "src/app/tasks.py",
    )
};

const REPORT_JOBS_JAVA: Reference = reference!("report-jobs-java":
    "pom.xml",
    "src/main/java/app/Application.java",
    "src/main/java/app/Order.java",
    "src/main/java/app/OrderRepository.java",
    "src/main/java/app/Report.java",
    "src/main/java/app/ReportBeat.java",
    "src/main/java/app/ReportController.java",
    "src/main/java/app/ReportCtl.java",
    "src/main/java/app/ReportQueue.java",
    "src/main/java/app/ReportRepository.java",
    "src/main/java/app/ReportStatus.java",
    "src/main/java/app/ReportTasks.java",
);

const REFERENCES: [Reference; 2] = [REPORT_JOBS, REPORT_JOBS_JAVA];

/// The records of one reference past stage 1, read strictly: the facts of
/// stage 2 and the records of stages 3, 4, 5 and 6.
struct Facts {
    entries: Vec<Entry>,
    effects: Vec<Effect>,
    fields: Vec<Field>,
    obligations: Vec<Obligation>,
    flows: Vec<Flow>,
    calls: Vec<Call>,
    configs: Vec<Config>,
    settings: Vec<Setting>,
    stored: Vec<Stored>,
    entities: Vec<Entity>,
    stores: Vec<Store>,
    ports: Vec<Port>,
    state_vars: Vec<StateVar>,
    machines: Vec<Machine>,
    predicates: Vec<Predicate>,
    behaviors: Vec<Behavior>,
    moves: Vec<Move>,
    terms: Vec<Term>,
    wires: Vec<Wire>,
    levels: Vec<Level>,
    classes: Vec<StepClass>,
}

impl Facts {
    fn read(reference: &Reference) -> Facts {
        Facts {
            entries: jsonl::read(reference.entries)
                .expect("the reference\'s entries are canonical"),
            effects: jsonl::read(reference.effects)
                .expect("the reference\'s effects are canonical"),
            fields: jsonl::read(reference.fields).expect("the reference\'s fields are canonical"),
            obligations: jsonl::read(reference.obligations)
                .expect("the reference\'s obligations are canonical"),
            flows: jsonl::read(reference.flows).expect("the reference\'s flows are canonical"),
            calls: jsonl::read(reference.calls).expect("the reference\'s calls are canonical"),
            configs: jsonl::read(reference.configs)
                .expect("the reference\'s configs are canonical"),
            settings: jsonl::read(reference.settings)
                .expect("the reference\'s settings are canonical"),
            stored: jsonl::read(reference.stored)
                .expect("the reference\'s stored classes are canonical"),
            entities: jsonl::read(reference.entities)
                .expect("the reference\'s entities are canonical"),
            stores: jsonl::read(reference.stores).expect("the reference\'s stores are canonical"),
            ports: jsonl::read(reference.ports).expect("the reference\'s ports are canonical"),
            state_vars: jsonl::read(reference.state_vars)
                .expect("the reference\'s state variables are canonical"),
            machines: jsonl::read(reference.machines)
                .expect("the reference\'s machines are canonical"),
            predicates: jsonl::read(reference.predicates)
                .expect("the reference\'s predicates are canonical"),
            behaviors: jsonl::read(reference.behaviors)
                .expect("the reference\'s behaviors are canonical"),
            moves: jsonl::read(reference.moves).expect("the reference\'s moves are canonical"),
            terms: jsonl::read(reference.terms).expect("the reference\'s terms are canonical"),
            wires: jsonl::read(reference.wires).expect("the reference\'s wires are canonical"),
            levels: jsonl::read(reference.levels).expect("the reference\'s levels are canonical"),
            classes: jsonl::read(reference.classes)
                .expect("the reference\'s step classes are canonical"),
        }
    }

    fn ids(&self) -> Vec<Id> {
        let entries = self.entries.iter().map(|record| &record.id);
        let effects = self.effects.iter().map(|record| &record.id);
        let fields = self.fields.iter().map(|record| &record.id);
        let obligations = self.obligations.iter().map(|record| &record.id);
        let flows = self.flows.iter().map(|record| &record.id);
        let calls = self.calls.iter().map(|record| &record.id);
        let configs = self.configs.iter().map(|record| &record.id);
        let settings = self.settings.iter().map(|record| &record.id);
        let stored_classes = self.stored.iter().map(|record| &record.id);
        let entities = self.entities.iter().map(|record| &record.id);
        let stores = self.stores.iter().map(|record| &record.id);
        let ports = self.ports.iter().map(|record| &record.id);
        let state_vars = self.state_vars.iter().map(|record| &record.id);
        let machines = self.machines.iter().map(|record| &record.id);
        let predicates = self.predicates.iter().map(|record| &record.id);
        let behaviors = self.behaviors.iter().map(|record| &record.id);
        let moves = self.moves.iter().map(|record| &record.id);
        let terms = self.terms.iter().map(|record| &record.id);
        entries
            .chain(effects)
            .chain(fields)
            .chain(obligations)
            .chain(flows)
            .chain(calls)
            .chain(configs)
            .chain(settings)
            .chain(stored_classes)
            .chain(entities)
            .chain(stores)
            .chain(ports)
            .chain(state_vars)
            .chain(machines)
            .chain(predicates)
            .chain(behaviors)
            .chain(moves)
            .chain(terms)
            .cloned()
            .collect()
    }

    /// The records that stand for no one place in the code (spec 8.3): an
    /// entity, a required port and a machine.
    fn unanchored(&self) -> BTreeSet<&Id> {
        let entities = self.entities.iter().map(|entity| &entity.id);
        let required = self
            .ports
            .iter()
            .filter(|port| matches!(port.kind, PortKind::Required { .. }))
            .map(|port| &port.id);
        let machines = self.machines.iter().map(|machine| &machine.id);
        entities.chain(required).chain(machines).collect()
    }

    fn nodes(&self) -> impl Iterator<Item = &Id> {
        self.behaviors
            .iter()
            .flat_map(|behavior| behavior.nodes.iter().map(|node| &node.id))
    }

    /// Every ID a record holds that names a record of the build unit or of
    /// its stage 3. A pack and its rules are named too, but no pack is
    /// written by hand.
    fn references(&self) -> Vec<&Id> {
        let mut named: Vec<&Id> = Vec::new();
        for entry in &self.entries {
            named.push(&entry.site);
            if let EntryKind::Schedule {
                runs: Runs::Entry(started),
                ..
            } = &entry.kind
            {
                named.push(started);
            }
        }
        for effect in &self.effects {
            named.push(&effect.site);
            if let Some(Touched::Config(id) | Touched::Entry(id)) = &effect.on {
                named.push(id);
            }
            named.extend(effect.insert.iter().map(|insert| &insert.site));
        }
        for field in &self.fields {
            named.extend(&field.tests);
            named.extend(&field.writes);
        }
        for flow in &self.flows {
            steps_references(&flow.steps, &mut named);
        }
        for call in &self.calls {
            named.extend(&call.sites);
        }
        for config in &self.configs {
            named.extend(&config.sites);
        }
        for setting in &self.settings {
            named.push(&setting.site);
        }
        named.extend(self.stage_3_references());
        named.extend(self.stage_6_references());
        named
    }

    /// Every ID a stage 3 record holds that names a record of the build
    /// unit or of its stage 3, with what stage 5's wires join, the ports
    /// its actors drive and the unit of each component.
    fn stage_3_references(&self) -> Vec<&Id> {
        let mut named: Vec<&Id> = Vec::new();
        for entity in &self.entities {
            match &entity.kind {
                EntityKind::Service { unit } | EntityKind::Component { unit, .. } => {
                    named.push(unit);
                }
                EntityKind::Actor { drives } => named.extend(drives),
                EntityKind::System => {}
            }
        }
        named.extend(self.stores.iter().map(|store| &store.stored));
        for port in &self.ports {
            match &port.kind {
                PortKind::Provided { entry } => named.push(entry),
                PortKind::Required { on, effects } => {
                    if let PortOn::Store(id) | PortOn::Config(id) | PortOn::Entry(id) = on {
                        named.push(id);
                    }
                    named.extend(effects);
                }
            }
        }
        for wire in &self.wires {
            named.extend([&wire.from, &wire.to].into_iter().chain(&wire.setting));
        }
        for state_var in &self.state_vars {
            named.push(&state_var.field);
        }
        for machine in &self.machines {
            named.extend(machine.transitions.iter().map(|transition| &transition.by));
        }
        for predicate in &self.predicates {
            match &predicate.from {
                PredicateFrom::Obligation(id) | PredicateFrom::Turns(id) => named.push(id),
                PredicateFrom::Filter { effect, .. } => named.push(effect),
                PredicateFrom::Raises { node, exception } => {
                    named.push(node);
                    if let Package::Pin(pin) = &exception.package {
                        named.push(pin);
                    }
                }
            }
        }
        for behavior in &self.behaviors {
            named.push(&behavior.port);
            for node in &behavior.nodes {
                named.push(match &node.stands_for {
                    StandsFor::Effect(id)
                    | StandsFor::Site(id)
                    | StandsFor::Obligation(id)
                    | StandsFor::Starts(id) => id,
                });
                named.extend(&node.decides);
            }
            for edge in &behavior.edges {
                named.extend(edge.from.iter().chain(&edge.to));
                if let Some(EdgeWhen::Raises(External {
                    package: Package::Pin(pin),
                    ..
                })) = &edge.when
                {
                    named.push(pin);
                }
            }
        }
        for record in &self.moves {
            named.push(&record.closes);
            named.extend(&record.nodes);
            named.extend(&record.writes);
            for evidence in &record.evidence {
                match evidence {
                    Evidence::Isolation {
                        from: IsolationFrom::Setting(id),
                        ..
                    }
                    | Evidence::Lock { node: id }
                    | Evidence::Conditional { node: id } => named.push(id),
                    Evidence::Unique {
                        raises:
                            External {
                                package: Package::Pin(pin),
                                ..
                            },
                        ..
                    } => named.push(pin),
                    Evidence::Isolation {
                        from: IsolationFrom::Default(_),
                        ..
                    }
                    | Evidence::Version { .. }
                    | Evidence::Unique { .. } => {}
                }
            }
        }
        named
    }

    /// Every ID a stage 6 record holds: what its step classes stand for,
    /// hold and change, and the moves its move level sets apart.
    fn stage_6_references(&self) -> Vec<&Id> {
        let mut named: Vec<&Id> = Vec::new();
        for class in &self.classes {
            match &class.on {
                ClassOn::Outcome { var, .. } => named.push(var),
                ClassOn::Goal { actor, port } => named.extend([actor, port]),
                ClassOn::Activation { port } => named.push(port),
            }
            named.extend(&class.children);
            named.extend(class.changes.iter().map(|change| &change.var));
        }
        for level in &self.levels {
            named.extend(&level.support);
        }
        named
    }
}

/// Every ID `steps` hold, the steps nested in them included.
fn steps_references<'a>(steps: &'a [Step], named: &mut Vec<&'a Id>) {
    for step in steps {
        match step {
            Step::Effect(id)
            | Step::Call(id)
            | Step::Return(id)
            | Step::Raise(id)
            | Step::Break(id)
            | Step::Continue(id) => named.push(id),
            Step::If {
                test,
                then,
                otherwise,
            } => {
                test_references(test, named);
                steps_references(then, named);
                steps_references(otherwise, named);
            }
            Step::Assert { test } => test_references(test, named),
            Step::Loop {
                ob,
                head,
                body,
                otherwise,
                ..
            } => {
                named.push(ob);
                for steps in [head, body, otherwise] {
                    steps_references(steps, named);
                }
            }
            Step::Try {
                body,
                handlers,
                otherwise,
                finally,
            } => {
                for handler in handlers {
                    named.push(&handler.ob);
                    named.extend(&handler.types);
                    steps_references(&handler.body, named);
                }
                for steps in [body, otherwise, finally] {
                    steps_references(steps, named);
                }
            }
            Step::Match { cases } => {
                for case in cases {
                    named.push(&case.ob);
                    if let Some(guard) = &case.guard {
                        test_references(guard, named);
                    }
                    steps_references(&case.body, named);
                }
            }
        }
    }
}

fn test_references<'a>(test: &'a Test, named: &mut Vec<&'a Id>) {
    match test {
        Test::Ob(id) => named.push(id),
        Test::Not(inner) => test_references(inner, named),
        Test::And(tests) | Test::Or(tests) => {
            for test in tests {
                test_references(test, named);
            }
        }
    }
}

#[test]
fn every_file_is_canonical() {
    for reference in REFERENCES {
        jsonl::read::<BuildUnit>(reference.units).unwrap();
        jsonl::read::<Pin>(reference.pins).unwrap();
        jsonl::read::<Site>(reference.sites).unwrap();
        jsonl::read::<Anchor>(reference.anchors).unwrap();
        Facts::read(&reference);
    }
}

#[test]
fn a_fact_names_only_records_of_its_reference() {
    for reference in REFERENCES {
        let facts = Facts::read(&reference);
        let mut known: BTreeSet<Id> = facts.ids().into_iter().collect();
        known.extend(
            jsonl::read::<Site>(reference.sites)
                .unwrap()
                .into_iter()
                .map(|site| site.id),
        );
        known.extend(
            jsonl::read::<BuildUnit>(reference.units)
                .unwrap()
                .into_iter()
                .map(|unit| unit.id),
        );
        known.extend(
            jsonl::read::<Pin>(reference.pins)
                .unwrap()
                .into_iter()
                .map(|pin| pin.id),
        );
        known.extend(facts.nodes().cloned());
        known.extend(facts.classes.iter().map(|class| class.id.clone()));
        for named in facts.references() {
            assert!(known.contains(named), "{named} is no record");
        }
    }
}

#[test]
fn a_behavior_names_only_its_own_nodes() {
    for reference in REFERENCES {
        let facts = Facts::read(&reference);
        for behavior in &facts.behaviors {
            let nodes = behavior.nodes.iter().map(|node| &node.id);
            let ends = behavior
                .edges
                .iter()
                .flat_map(|edge| edge.from.iter().chain(&edge.to));
            for node in nodes.chain(ends) {
                assert_eq!(node.parent().as_ref(), Some(&behavior.id), "{node}");
            }
        }
        for record in &facts.moves {
            let behavior = record.id.parent();
            assert!(record.nodes.contains(&record.closes), "{}", record.id);
            for node in &record.nodes {
                assert_eq!(node.parent(), behavior, "{node} in {}", record.id);
            }
        }
    }
}

/// Every predicate ID `guard` holds.
fn guard_predicates<'a>(guard: &'a Guard, named: &mut Vec<&'a Id>) {
    match guard {
        Guard::Pred(id) => named.push(id),
        Guard::Not(inner) => guard_predicates(inner, named),
        Guard::And(guards) | Guard::Or(guards) => {
            for guard in guards {
                guard_predicates(guard, named);
            }
        }
    }
}

#[test]
fn a_summary_names_only_its_behaviors_nodes_and_predicates() {
    let facts = Facts::read(&REPORT_JOBS);
    for behavior in &facts.behaviors {
        let summary = behavior
            .summary
            .as_ref()
            .unwrap_or_else(|| panic!("{} has a summary", behavior.id));
        let nodes: BTreeSet<&Id> = behavior.nodes.iter().map(|node| &node.id).collect();
        let decided: BTreeSet<&Id> = behavior
            .nodes
            .iter()
            .flat_map(|node| &node.decides)
            .collect();
        for case in &summary.cases {
            assert_eq!(case.id.parent().as_ref(), Some(&behavior.id), "{}", case.id);
            for node in &case.reaches {
                assert!(nodes.contains(node), "{node} in {}", case.id);
            }
            let mut guarded = Vec::new();
            if let Some(guard) = &case.guard {
                guard_predicates(guard, &mut guarded);
            }
            for predicate in guarded {
                assert!(decided.contains(predicate), "{predicate} in {}", case.id);
            }
        }
    }
}

#[test]
fn an_effect_is_named_after_its_site() {
    for reference in REFERENCES {
        for effect in Facts::read(&reference).effects {
            assert_eq!(
                effect.id.as_str().replace("/effect:", "/site:"),
                effect.site.as_str()
            );
        }
    }
}

#[test]
fn test_r3_report_jobs_has_the_facts_its_milestone_names() {
    let facts = Facts::read(&REPORT_JOBS);
    let kinds: Vec<&str> = facts
        .entries
        .iter()
        .map(|entry| match entry.kind {
            EntryKind::Route { .. } => "route",
            EntryKind::Task { .. } => "task",
            EntryKind::Schedule { .. } => "schedule",
            EntryKind::Command { .. } => "command",
        })
        .collect();
    assert_eq!(
        kinds,
        ["command", "route", "route", "schedule", "task", "task"]
    );
    let tracked: Vec<&str> = facts.fields.iter().map(|field| &*field.name).collect();
    assert_eq!(tracked, ["status", "updated_at"]);
    let optional: Vec<&str> = facts
        .configs
        .iter()
        .filter(|config| !config.required)
        .map(|config| &*config.name)
        .collect();
    assert_eq!((facts.configs.len(), optional), (4, vec!["WEBHOOK_URL"]));
    assert_eq!(facts.settings.len(), 2, "no isolation level is set");
    let stored: Vec<(&str, Vec<&str>)> = facts
        .stored
        .iter()
        .map(|stored| {
            let unique = stored.unique.iter().map(String::as_str).collect();
            (&*stored.class.name, unique)
        })
        .collect();
    assert_eq!(
        stored,
        [
            ("Order", vec!["id"]),
            ("Report", vec!["id", "idempotency_key"])
        ]
    );
    let inserts: Vec<(&str, Vec<(&str, &str)>)> = facts
        .effects
        .iter()
        .filter_map(|effect| {
            let insert = effect.insert.as_ref()?;
            let values = insert
                .values
                .iter()
                .map(|given| (&*given.field, value(&given.value)))
                .collect();
            Some((effect.id.as_str(), values))
        })
        .collect();
    assert_eq!(
        inserts,
        [(
            "reports/unit:reports/effect:app-api-create-report-callee-s-add",
            vec![("status", "ReportStatus.PENDING")]
        )]
    );
}

fn provided_entries(facts: &Facts) -> Vec<&Id> {
    facts
        .ports
        .iter()
        .filter_map(|port| match &port.kind {
            PortKind::Provided { entry } => Some(entry),
            PortKind::Required { .. } => None,
        })
        .collect()
}

fn value(written: &Written) -> &str {
    match written {
        Written::Member(member) => &member.name,
        Written::Literal(literal) => literal,
    }
}

fn read_committed_by_default() -> Evidence {
    Evidence::Isolation {
        level: IsolationLevel::ReadCommitted,
        from: IsolationFrom::Default(
            Id::parse("postgres/rule:setting-isolation-level")
                .expect("the rule ID of Postgres' declaration is canonical"),
        ),
        raises: None,
    }
}

fn the_move<'a>(facts: &'a Facts, id: &str) -> &'a Move {
    facts
        .moves
        .iter()
        .find(|record| record.id.as_str() == id)
        .unwrap_or_else(|| panic!("{id} is no move of the reference"))
}

/// The unique fields of a move's evidence, each with the exception's name.
fn unique(record: &Move) -> Vec<(Vec<&str>, &str)> {
    record
        .evidence
        .iter()
        .filter_map(|evidence| match evidence {
            Evidence::Unique { fields, raises } => Some((
                fields.iter().map(String::as_str).collect(),
                raises.name.as_str(),
            )),
            Evidence::Isolation { .. }
            | Evidence::Lock { .. }
            | Evidence::Conditional { .. }
            | Evidence::Version { .. } => None,
        })
        .collect()
}

#[test]
fn test_r4_report_jobs_has_the_records_its_milestone_names() {
    let facts = Facts::read(&REPORT_JOBS);
    let entries: Vec<&Id> = facts.entries.iter().map(|entry| &entry.id).collect();
    let mut provided = provided_entries(&facts);
    provided.sort();
    assert_eq!(provided, entries);

    let vars: Vec<&str> = facts.state_vars.iter().map(|var| var.id.as_str()).collect();
    assert_eq!(
        vars,
        [
            "reports/db/store:report/var:status",
            "reports/db/store:report/var:updated-at"
        ]
    );

    let provided_ports: Vec<&Id> = facts
        .ports
        .iter()
        .filter(|port| matches!(port.kind, PortKind::Provided { .. }))
        .map(|port| &port.id)
        .collect();
    let behaviors: Vec<&Id> = facts
        .behaviors
        .iter()
        .map(|behavior| &behavior.port)
        .collect();
    assert_eq!(behaviors, provided_ports);
    let generate_report = facts
        .behaviors
        .iter()
        .find(|behavior| behavior.id.as_str() == "reports/worker/beh:generate-report")
        .expect("generate_report has a behavior");
    assert_eq!(
        (generate_report.nodes.len(), generate_report.edges.len()),
        (25, 35)
    );

    assert_eq!(facts.moves.len(), 6);
    for id in [
        "reports/worker/beh:generate-report/move:callee-s-commit-0",
        "reports/worker/beh:requeue-stuck/move:callee-s-commit",
    ] {
        let record = the_move(&facts, id);
        assert_eq!(record.verdict, Verdict::NonAtomic, "{id}");
        assert_eq!(
            record.evidence,
            BTreeSet::from([read_committed_by_default()]),
            "{id}"
        );
    }
    let create_report = the_move(&facts, "reports/api/beh:create-report/move:callee-s-commit");
    assert_eq!(create_report.verdict, Verdict::Guarded);
    assert_eq!(
        unique(create_report),
        [(vec!["idempotency_key"], "IntegrityError")]
    );
}

/// Each value each write can write, from the value its paths established: a
/// write in a loop also from its own value, which an earlier turn wrote.
#[test]
fn test_r4_report_jobs_status_has_the_transitions_the_rules_give() {
    let facts = Facts::read(&REPORT_JOBS);
    let [machine] = &facts.machines[..] else {
        panic!("report-jobs has one machine, of `status`");
    };
    assert_eq!(
        machine.id.as_str(),
        "reports/db/store:report/var:status/machine:status"
    );
    let transitions: Vec<(&str, &str, &str)> = machine
        .transitions
        .iter()
        .map(|transition| {
            let from = match &transition.from {
                TransitionFrom::None => "none",
                TransitionFrom::Any => "any",
                TransitionFrom::Value(written) => value(written),
            };
            let to = transition.to.as_ref().map_or("unknown", value);
            let by = transition.by.as_str();
            (
                from,
                to,
                by.trim_start_matches("reports/unit:reports/effect:"),
            )
        })
        .collect();
    assert_eq!(
        transitions,
        [
            (
                "none",
                "ReportStatus.PENDING",
                "app-api-create-report-callee-s-add"
            ),
            (
                "ReportStatus.FAILED",
                "ReportStatus.PENDING",
                "app-cli-retry-write-receiver-report-status"
            ),
            (
                "ReportStatus.PENDING",
                "ReportStatus.PENDING",
                "app-tasks-requeue-stuck-write-receiver-report-status"
            ),
            (
                "ReportStatus.PENDING",
                "ReportStatus.RUNNING",
                "app-tasks-generate-report-write-receiver-report-status-0"
            ),
            (
                "ReportStatus.RUNNING",
                "ReportStatus.DONE",
                "app-tasks-generate-report-write-receiver-report-status-2"
            ),
            (
                "ReportStatus.RUNNING",
                "ReportStatus.FAILED",
                "app-tasks-generate-report-write-receiver-report-status-1"
            ),
            (
                "ReportStatus.RUNNING",
                "ReportStatus.PENDING",
                "app-tasks-generate-report-write-receiver-report-status-1"
            ),
            (
                "ReportStatus.RUNNING",
                "ReportStatus.PENDING",
                "app-tasks-requeue-stuck-write-receiver-report-status"
            ),
        ]
    );
}

#[test]
fn test_r4_report_jobs_java_has_every_stage_3_kind() {
    let facts = Facts::read(&REPORT_JOBS_JAVA);
    let counts = [
        facts.entities.len(),
        facts.stores.len(),
        facts.ports.len(),
        facts.state_vars.len(),
        facts.machines.len(),
        facts.predicates.len(),
        facts.behaviors.len(),
        facts.moves.len(),
    ];
    assert!(counts.iter().all(|count| *count > 0), "{counts:?}");
    let entries: Vec<&Id> = facts.entries.iter().map(|entry| &entry.id).collect();
    let mut provided = provided_entries(&facts);
    provided.sort();
    assert_eq!(provided, entries);
    assert_eq!(facts.behaviors.len(), entries.len());
    let claim = the_move(
        &facts,
        "reports/worker/beh:generatereport/move:callee-reports-save-0",
    );
    assert_eq!(claim.verdict, Verdict::NonAtomic);
    let create_report = the_move(
        &facts,
        "reports/api/beh:createreport/move:callee-reports-save",
    );
    assert_eq!(create_report.verdict, Verdict::Guarded);
    assert_eq!(
        unique(create_report),
        [(vec!["idempotencyKey"], "DataIntegrityViolationException")]
    );
}

#[test]
fn there_is_a_pin_for_each_locked_package_but_the_project() {
    let (_, lock) = REPORT_JOBS
        .files
        .iter()
        .find(|(name, _)| *name == "uv.lock")
        .expect("report-jobs' reference test reads its lock");
    let locked = lock.lines().filter(|line| *line == "[[package]]").count();
    assert_eq!(
        jsonl::read::<Pin>(REPORT_JOBS.pins).unwrap().len(),
        locked - 1
    );
}

#[test]
fn every_record_has_one_anchor() {
    for reference in REFERENCES {
        let units = jsonl::read::<BuildUnit>(reference.units)
            .unwrap()
            .into_iter()
            .map(|unit| unit.id);
        let pins = jsonl::read::<Pin>(reference.pins)
            .unwrap()
            .into_iter()
            .map(|pin| pin.id);
        let sites = jsonl::read::<Site>(reference.sites)
            .unwrap()
            .into_iter()
            .map(|site| site.id);
        let facts = Facts::read(&reference);
        let unanchored = facts.unanchored();
        let mut records: Vec<Id> = units
            .chain(pins)
            .chain(sites)
            .chain(facts.ids())
            .filter(|id| !unanchored.contains(id))
            .collect();
        records.sort();
        let anchored: Vec<Id> = jsonl::read::<Anchor>(reference.anchors)
            .unwrap()
            .into_iter()
            .map(|anchor| anchor.id)
            .collect();
        assert_eq!(anchored, records);
    }
}

#[test]
fn every_quote_stands_at_its_lines() {
    for reference in REFERENCES {
        for anchor in jsonl::read::<Anchor>(reference.anchors).unwrap() {
            let file = reference
                .files
                .iter()
                .find(|(name, _)| *name == anchor.path)
                .map_or_else(
                    || {
                        panic!(
                            "{} is not a file of the example this test knows",
                            anchor.path
                        )
                    },
                    |(_, text)| *text,
                );
            let [first, last]: [u32; 2] = anchor.lines.into();
            let lines: Vec<&str> = file
                .lines()
                .skip(first as usize - 1)
                .take((last - first + 1) as usize)
                .collect();
            assert_eq!(lines.join("\n"), anchor.quote, "{}", anchor.id);
        }
    }
}
