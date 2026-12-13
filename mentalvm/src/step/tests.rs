use std::collections::{BTreeMap, BTreeSet};

use mental_model::{Definition, Delivery, EdgeWhen, External, Match, Package, Wire};
use proptest::prelude::*;

use super::*;
use crate::levels::Ladder;
use crate::load::tests::report_jobs;
use crate::load::{ActorKind, Decision, Does, Flow, Node, load};
use crate::trace::render;

pub(crate) fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

pub(crate) fn member(name: &str) -> Written {
    Written::Member(Definition {
        module: "app".to_owned(),
        name: format!("Status.{name}"),
    })
}

fn exception(name: &str) -> External {
    External {
        package: Package::Stdlib,
        module: "lib".to_owned(),
        name: name.to_owned(),
    }
}

const STORE: &str = "t/db/store:job";
pub(crate) const STATUS: &str = "t/db/store:job/var:status";

pub(crate) fn node(does: Does) -> Node {
    Node {
        does,
        raises: BTreeSet::new(),
    }
}

fn raising(does: Does, exceptions: &[&str]) -> Node {
    Node {
        does,
        raises: exceptions.iter().map(|name| exception(name)).collect(),
    }
}

pub(crate) fn read(lock: bool) -> Does {
    Does::Read {
        store: id(STORE),
        by_key: true,
        filters: Vec::new(),
        lock,
    }
}

pub(crate) fn scan(filters: &[(&str, Decision)], lock: bool) -> Does {
    Does::Read {
        store: id(STORE),
        by_key: false,
        filters: (filters.iter())
            .map(|(predicate, decision)| (id(predicate), decision.clone()))
            .collect(),
        lock,
    }
}

pub(crate) fn write(values: &[&str]) -> Does {
    Does::Write {
        store: id(STORE),
        var: Some(id(STATUS)),
        values: values.iter().map(|value| member(value)).collect(),
        insert: None,
        effect: id("t/unit:t/effect:set-status"),
    }
}

pub(crate) fn insert(status: &str) -> Does {
    Does::Write {
        store: id(STORE),
        var: None,
        values: Vec::new(),
        insert: Some(vec![(id(STATUS), member(status))]),
        effect: id("t/unit:t/effect:add-job"),
    }
}

pub(crate) fn send(port: &str) -> Does {
    Does::Send {
        port: Some(id(port)),
    }
}

pub(crate) fn is(values: &[&str]) -> Decision {
    Decision::Evaluate {
        var: id(STATUS),
        values: values.iter().map(|value| member(value)).collect(),
        inside: true,
    }
}

pub(crate) fn condition(predicate: &str, decision: Decision) -> Does {
    Does::Condition {
        predicate: id(predicate),
        decision,
    }
}

/// A behavior's edges: from a node, or `start`, to a node, or `end`.
pub(crate) type Edges<'a> = &'a [(&'a str, &'a str, Option<EdgeWhen>)];

/// A tiny program, built a part at a time.
pub(crate) struct Model(pub(crate) Program);

impl Model {
    pub(crate) fn new() -> Model {
        Model(Program {
            flows: BTreeMap::new(),
            wires: BTreeMap::new(),
            actors: BTreeMap::new(),
            legal: BTreeMap::new(),
            ladder: Ladder::default(),
        })
    }

    /// `t/actor:client` drives `port`.
    pub(crate) fn actor(self, port: &str) -> Model {
        self.driver(ActorKind::Client, port)
    }

    /// The actor of `kind` drives `port`.
    pub(crate) fn driver(mut self, kind: ActorKind, port: &str) -> Model {
        let name = match kind {
            ActorKind::Client => "client",
            ActorKind::Operator => "operator",
            ActorKind::Clock => "clock",
        };
        let actor = (self.0.actors.entry(id(&format!("t/actor:{name}"))))
            .or_insert_with(|| (kind, BTreeSet::new()));
        actor.1.insert(id(port));
        self
    }

    pub(crate) fn wire(mut self, from: &str, to: &str, delivery: Delivery) -> Model {
        let wire = Wire {
            id: id(&format!("{from}/wire:queue")),
            from: id(from),
            to: id(to),
            matching: Match::Exact,
            delivery,
            setting: None,
        };
        self.0.wires.insert(id(from), wire);
        self
    }

    /// The status machine allows each `(from, to)`.
    pub(crate) fn machine(mut self, pairs: &[(TransitionFrom, &str)]) -> Model {
        let legal = (pairs.iter()).map(|(from, to)| (from.clone(), Some(member(to))));
        self.0.legal.insert(id(STATUS), legal.collect());
        self
    }

    /// The behavior of `port`: its nodes by name, under `port`.
    pub(crate) fn flow(mut self, port: &str, nodes: Vec<(&str, Node)>, edges: Edges<'_>) -> Model {
        let named = |name: &str| (!matches!(name, "start" | "end")).then(|| at(port, name));
        let mut ways: BTreeMap<Option<Id>, Vec<_>> = BTreeMap::new();
        for (from, to, when) in edges {
            ways.entry(named(from))
                .or_default()
                .push((when.clone(), named(to)));
        }
        let flow = Flow {
            nodes: (nodes.into_iter())
                .map(|(name, node)| (at(port, name), node))
                .collect(),
            edges: ways,
        };
        self.0.flows.insert(id(port), flow);
        self
    }
}

pub(crate) fn at(port: &str, name: &str) -> Id {
    id(&format!("{port}/n:{name}"))
}

pub(crate) const CREATE: &str = "t/api/port:create";
pub(crate) const JOBS: &str = "t/api/port:jobs";
pub(crate) const RUN: &str = "t/worker/port:run";

/// `create` adds a PENDING job and sends it to `run`; `run` reads it and
/// sets it to `then`, or else chooses among `then`'s values.
pub(crate) fn pipeline(delivery: Delivery, then: &[&str]) -> Model {
    Model::new()
        .actor(CREATE)
        .wire(JOBS, RUN, delivery)
        .machine(&[
            (TransitionFrom::None, "PENDING"),
            (TransitionFrom::Value(member("PENDING")), "RUNNING"),
            (TransitionFrom::Value(member("PENDING")), "FAILED"),
        ])
        .flow(
            CREATE,
            vec![
                ("add", node(insert("PENDING"))),
                ("commit", node(Does::Flush)),
                ("send", node(send(JOBS))),
            ],
            &[
                ("start", "add", None),
                ("add", "commit", None),
                ("commit", "send", None),
                ("send", "end", None),
            ],
        )
        .flow(
            RUN,
            vec![
                ("get", node(read(false))),
                ("set", node(write(then))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "get", None),
                ("get", "set", None),
                ("set", "commit", None),
                ("commit", "end", None),
            ],
        )
}

/// The last segment of an ID.
pub(crate) fn last(id: &Id) -> &str {
    id.as_str().rsplit('/').next().unwrap()
}

pub(crate) fn short(value: &Written) -> &str {
    match value {
        Written::Member(member) => member.name.rsplit('.').next().unwrap(),
        Written::Literal(text) => text,
    }
}

/// How a test names a choice.
pub(crate) fn label(choice: &Choice) -> String {
    match choice {
        Choice::Sched(Sched::Move(activation)) => format!("move {}", last(&activation.port)),
        Choice::Sched(Sched::Deliver(message)) => format!("deliver {}", last(&message.node)),
        Choice::Env(Env::Send { port, .. }) => format!("send {}", last(port)),
        Choice::Env(Env::Redeliver(message)) => format!("redeliver {}", last(&message.node)),
        Choice::Env(Env::Answer {
            answer: Answer::Return,
            ..
        }) => "return".to_owned(),
        Choice::Env(Env::Answer {
            answer: Answer::Raise(exception),
            ..
        }) => format!("raise {}", exception.name),
        Choice::Data { value, .. } => format!("data {}", short(value)),
        Choice::Pick { activation, .. } => format!("pick {}", last(&activation.port)),
    }
}

/// A run that fires the choices a test names.
pub(crate) struct Run<'a> {
    program: &'a Program,
    pub(crate) config: Config,
    pub(crate) steps: Vec<Step>,
    outcome: Option<Outcome>,
}

impl Run<'_> {
    pub(crate) fn new(program: &Program) -> Run<'_> {
        Run {
            program,
            config: initial(program),
            steps: Vec::new(),
            outcome: None,
        }
    }

    /// The enabled choices' labels, sorted by label.
    fn labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = enabled(self.program, &self.config)
            .iter()
            .map(label)
            .collect();
        labels.sort();
        labels
    }

    /// Fires the first enabled choice labeled `want`.
    #[track_caller]
    pub(crate) fn choose(&mut self, want: &str) -> &mut Self {
        let choice = (enabled(self.program, &self.config).into_iter())
            .find(|choice| label(choice) == want)
            .ok_or_else(|| format!("`{want}` is not among {:?}", self.labels()))
            .unwrap();
        self.fire(&choice)
    }

    #[track_caller]
    pub(crate) fn choose_all(&mut self, wants: &[&str]) -> &mut Self {
        for want in wants {
            self.choose(want);
        }
        self
    }

    #[track_caller]
    fn fire(&mut self, choice: &Choice) -> &mut Self {
        assert_eq!(self.outcome, None, "the run ended");
        match fire(self.program, &self.config, choice) {
            Fired::Next(config, step) => {
                self.config = config;
                self.steps.push(step);
            }
            Fired::End(outcome, step) => {
                self.steps.push(step);
                self.outcome = Some(outcome);
            }
        }
        self
    }

    fn trace(&self) -> String {
        render(self.program, &self.steps)
    }

    /// The committed status of each row.
    fn statuses(&self) -> Vec<String> {
        let rows = self.config.stores.get(&id(STORE)).into_iter().flatten();
        (rows.map(|(_, row)| row.get(&id(STATUS)).map_or("none", short).to_owned())).collect()
    }
}

/// The steps that create a job and deliver it to `run`.
pub(crate) const DELIVERED: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
    "deliver n:send",
];

#[test]
fn read_by_key_holds_the_message_s_row() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED).choose("move port:run");

    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    ");
}

#[test]
fn write_is_pending_until_the_flush() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run"]);

    assert_eq!(run.statuses(), ["PENDING"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=RUNNING <- order 6
    ");
}

#[test]
fn read_sees_the_activation_s_own_pending_write() {
    let program = (pipeline(Delivery::AtMostOnce, &["RUNNING"]))
        .flow(
            RUN,
            vec![
                ("get", node(read(false))),
                ("set", node(write(&["RUNNING"]))),
                ("again", node(read(false))),
            ],
            &[
                ("start", "get", None),
                ("get", "set", None),
                ("set", "again", None),
                ("again", "end", None),
            ],
        )
        .0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(run.statuses(), ["PENDING"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=RUNNING <- order 6
    8 move a2 worker run again: read job r1 status=RUNNING; end rollback ack <- order 7, write->read 3
    ");
}

#[test]
fn write_of_a_value_the_model_cannot_name_clears_the_variable() {
    let mut program = pipeline(Delivery::AtMostOnce, &[]).0;
    program.legal.clear();
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(run.statuses(), ["none"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=? <- order 6
    8 move a2 worker run commit: commit r1 status PENDING->?; end ack <- order 7, write->write 3
    ");
}

#[test]
fn write_to_a_store_the_message_s_row_is_not_in_is_a_model_gap() {
    let log = id("t/db/store:log");
    let get = Does::Read {
        store: log.clone(),
        by_key: true,
        filters: Vec::new(),
        lock: false,
    };
    let set = Does::Write {
        store: log,
        var: Some(id("t/db/store:log/var:status")),
        values: vec![member("DONE")],
        insert: None,
        effect: id("t/unit:t/effect:set-status"),
    };
    let program = (pipeline(Delivery::AtMostOnce, &["DONE"]))
        .flow(
            RUN,
            vec![
                ("get", node(get)),
                ("set", node(set)),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "get", None),
                ("get", "set", None),
                ("set", "commit", None),
                ("commit", "end", None),
            ],
        )
        .0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run"]);

    assert_eq!(
        run.outcome,
        Some(Outcome::ModelGap(Gap::Rowless {
            var: id("t/db/store:log/var:status"),
            by: id("t/unit:t/effect:set-status"),
        }))
    );
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read log none <- order 5
    7 move a2 worker run set: model gap: set-status writes status on no row <- order 6
    ");
}

#[test]
fn write_after_an_insert_lands_on_the_inserted_row() {
    let program = (pipeline(Delivery::AtMostOnce, &["RUNNING"]))
        .flow(
            CREATE,
            vec![
                ("add", node(insert("PENDING"))),
                ("set", node(write(&["PENDING"]))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "add", None),
                ("add", "set", None),
                ("set", "commit", None),
                ("commit", "end", None),
            ],
        )
        .0;
    let mut run = Run::new(&program);

    run.choose_all(&[
        "send port:create",
        "move port:create",
        "move port:create",
        "move port:create",
    ]);

    assert_eq!(run.outcome, None);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create set: write r1 status=PENDING <- order 2
    4 move a1 api create commit: commit r1 status none->PENDING; end <- order 3
    ");
}

#[test]
fn untracked_write_and_send_out_of_the_model_change_no_row() {
    let untracked = Does::Write {
        store: id(STORE),
        var: None,
        values: Vec::new(),
        insert: None,
        effect: id("t/unit:t/effect:touch"),
    };
    let program = (pipeline(Delivery::AtMostOnce, &["RUNNING"]))
        .flow(
            RUN,
            vec![
                ("get", node(read(false))),
                ("touch", node(untracked)),
                ("notify", node(Does::Send { port: None })),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "get", None),
                ("get", "touch", None),
                ("touch", "notify", None),
                ("notify", "commit", None),
                ("commit", "end", None),
            ],
        )
        .0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED).choose_all(&[
        "move port:run",
        "move port:run",
        "move port:run",
        "move port:run",
    ]);

    assert_eq!(run.statuses(), ["PENDING"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run touch: write untracked <- order 6
    8 move a2 worker run notify: send out of the model <- order 7
    9 move a2 worker run commit: end ack <- order 8
    ");
}

#[test]
fn flush_commits_a_write_its_machine_allows() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(run.outcome, None);
    assert_eq!(run.statuses(), ["RUNNING"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=RUNNING <- order 6
    8 move a2 worker run commit: commit r1 status PENDING->RUNNING; end ack <- order 7, write->write 3
    ");
}

#[test]
fn flush_of_a_write_its_machine_lacks_is_an_illegal_write() {
    let program = pipeline(Delivery::AtMostOnce, &["DONE"]).0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(
        run.outcome,
        Some(Outcome::IllegalWrite {
            var: id(STATUS),
            from: TransitionFrom::Value(member("PENDING")),
            to: Some(member("DONE")),
            by: id("t/unit:t/effect:set-status"),
        })
    );
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=DONE <- order 6
    8 move a2 worker run commit: illegal write status PENDING->DONE by set-status <- order 7
    ");
}

#[test]
fn transition_from_any_state_allows_a_write_from_each_value() {
    let program = (pipeline(Delivery::AtMostOnce, &["FAILED"]))
        .machine(&[
            (TransitionFrom::None, "PENDING"),
            (TransitionFrom::Any, "FAILED"),
        ])
        .0;
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(run.outcome, None);
    assert_eq!(run.statuses(), ["FAILED"]);
}

#[test]
fn transition_from_any_state_does_not_allow_an_insert() {
    let any_to_pending = (TransitionFrom::Any, Some(member("PENDING")));
    let mut model = pipeline(Delivery::AtMostOnce, &["PENDING"]);
    let legal = model.0.legal.get_mut(&id(STATUS)).unwrap();
    legal.remove(&(TransitionFrom::None, Some(member("PENDING"))));
    legal.insert(any_to_pending);
    let program = model.0;
    let mut run = Run::new(&program);

    run.choose_all(&["send port:create", "move port:create", "move port:create"]);

    assert_eq!(
        run.outcome,
        Some(Outcome::IllegalWrite {
            var: id(STATUS),
            from: TransitionFrom::None,
            to: Some(member("PENDING")),
            by: id("t/unit:t/effect:add-job"),
        })
    );
}

#[test]
fn write_of_several_values_is_a_data_choice() {
    let program = pipeline(Delivery::AtMostOnce, &["FAILED", "RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED).choose("move port:run");

    assert_eq!(
        run.labels(),
        ["data FAILED", "data RUNNING", "send port:create"]
    );
    run.choose_all(&["data FAILED", "move port:run", "move port:run"]);

    assert_eq!(run.statuses(), ["FAILED"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 data FAILED a2 worker run set <- order 6
    8 move a2 worker run set: write r1 status=FAILED <- order 7
    9 move a2 worker run commit: commit r1 status PENDING->FAILED; end ack <- order 8, write->write 3
    ");
}

#[test]
fn send_is_queued_then_delivered() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(&DELIVERED[..4]);

    assert_eq!(run.labels(), ["deliver n:send", "send port:create"]);
    run.choose("deliver n:send");

    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    ");
}

#[test]
fn end_acknowledges_the_message_it_held() {
    let program = pipeline(Delivery::AtLeastOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"]);

    assert_eq!(run.labels(), ["send port:create"]);
    let stands_at: Vec<Option<Id>> = (run.steps[5..].iter())
        .map(|step| step.stands_at.clone())
        .collect();
    assert_eq!(
        stands_at,
        [Some(at(RUN, "set")), Some(at(RUN, "commit")), None]
    );
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=RUNNING <- order 6
    8 move a2 worker run commit: commit r1 status PENDING->RUNNING; end ack <- order 7, write->write 3
    ");
}

#[test]
fn held_message_on_an_at_least_once_wire_can_be_redelivered() {
    let program = pipeline(Delivery::AtLeastOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED);

    assert_eq!(
        run.labels(),
        ["move port:run", "redeliver n:send", "send port:create"]
    );
    run.choose_all(&["redeliver n:send", "deliver n:send", "move port:run"]);

    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 redeliver m2: redeliver m2 as m3
    7 deliver m3 a3 worker run: start m3 r1 <- send->receive 6
    8 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    ");
}

#[test]
fn commit_of_a_row_another_activation_read_is_traced_read_to_overwrite() {
    let program = pipeline(Delivery::AtLeastOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED)
        .choose_all(&["redeliver n:send", "deliver n:send"]);
    let (a2, a3) = (moved(&run.steps[4]), moved(&run.steps[6]));

    run.fire(&a3)
        .fire(&a2)
        .fire(&a2)
        .fire(&a2)
        .fire(&a3)
        .fire(&a3);

    assert!(matches!(run.outcome, Some(Outcome::IllegalWrite { .. })));
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 redeliver m2: redeliver m2 as m3
     7 deliver m3 a3 worker run: start m3 r1 <- send->receive 6
     8 move a3 worker run get: read job r1 status=PENDING <- order 7, write->read 3
     9 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    10 move a2 worker run set: write r1 status=RUNNING <- order 9
    11 move a2 worker run commit: commit r1 status PENDING->RUNNING; end ack <- order 10, read->overwrite 8, write->write 3
    12 move a3 worker run set: write r1 status=RUNNING <- order 8
    13 move a3 worker run commit: illegal write status RUNNING->RUNNING by set-status <- order 12
    ");
}

#[test]
fn held_message_on_an_at_most_once_wire_is_never_redelivered() {
    let program = pipeline(Delivery::AtMostOnce, &["RUNNING"]).0;
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED);

    assert_eq!(run.labels(), ["move port:run", "send port:create"]);
}

#[test]
fn send_through_a_port_with_no_wire_is_a_model_gap() {
    let mut model = pipeline(Delivery::AtMostOnce, &["RUNNING"]);
    model.0.wires.clear();
    let program = model.0;
    let mut run = Run::new(&program);

    run.choose_all(&DELIVERED[..4]);

    let Some(Outcome::ModelGap(Gap::Unwired { message, port })) = &run.outcome else {
        unreachable!("a model gap, not {:?}", run.outcome);
    };
    assert_eq!((last(&message.node), port), ("n:send", &id(JOBS)));
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: model gap: m2 to jobs has no wire <- order 3
    ");
}

/// `run` reads its job, sets it RUNNING, then uploads it outside the
/// model; an upload that raises `Timeout` ends the run.
pub(crate) fn upload() -> Program {
    let mut model = pipeline(Delivery::AtLeastOnce, &["RUNNING"]);
    model = model.flow(
        RUN,
        vec![
            ("get", node(read(false))),
            ("set", node(write(&["RUNNING"]))),
            ("upload", raising(Does::Call, &["ClientError", "Timeout"])),
            ("failed", node(write(&["FAILED"]))),
            ("commit", node(Does::Flush)),
        ],
        &[
            ("start", "get", None),
            ("get", "set", None),
            ("set", "upload", None),
            ("upload", "commit", None),
            (
                "upload",
                "failed",
                Some(EdgeWhen::Raises(exception("ClientError"))),
            ),
            (
                "upload",
                "end",
                Some(EdgeWhen::Raises(exception("Timeout"))),
            ),
            ("failed", "commit", None),
            ("commit", "end", None),
        ],
    );
    model.0
}

#[test]
fn outside_call_waits_for_its_answer() {
    let program = upload();
    let mut traces = Vec::new();
    for answer in ["return", "raise ClientError", "raise Timeout"] {
        let mut run = Run::new(&program);
        run.choose_all(DELIVERED)
            .choose_all(&["move port:run", "move port:run", "move port:run"]);
        assert_eq!(
            run.labels(),
            [
                "raise ClientError",
                "raise Timeout",
                "redeliver n:send",
                "return",
                "send port:create",
            ]
        );

        run.choose(answer);
        while run.outcome.is_none() && run.labels().contains(&"move port:run".to_owned()) {
            run.choose("move port:run");
        }

        traces.push(format!("{answer}: {:?}\n{}", run.statuses(), run.trace()));
    }

    insta::assert_snapshot!(traces.join("\n"), @r#"
    return: ["RUNNING"]
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
     7 move a2 worker run set: write r1 status=RUNNING <- order 6
     8 move a2 worker run upload: call, waits <- order 7
     9 return a2 worker run upload <- order 8
    10 move a2 worker run commit: commit r1 status PENDING->RUNNING; end ack <- order 9, write->write 3

    raise ClientError: ["FAILED"]
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
     7 move a2 worker run set: write r1 status=RUNNING <- order 6
     8 move a2 worker run upload: call, waits <- order 7
     9 raise ClientError a2 worker run upload <- order 8
    10 move a2 worker run failed: write r1 status=FAILED <- order 9
    11 move a2 worker run commit: commit r1 status PENDING->FAILED; end ack <- order 10, write->write 3

    raise Timeout: ["PENDING"]
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
     7 move a2 worker run set: write r1 status=RUNNING <- order 6
     8 move a2 worker run upload: call, waits <- order 7
     9 raise Timeout a2 worker run upload: end raised rollback ack <- order 8
    "#);
}

#[test]
fn exception_that_ends_the_activation_rolls_back_its_writes() {
    let program = upload();
    let mut run = Run::new(&program);

    run.choose_all(DELIVERED)
        .choose_all(&["move port:run", "move port:run", "move port:run"])
        .choose("raise Timeout");

    assert_eq!(run.statuses(), ["PENDING"]);
    assert_eq!(run.labels(), ["send port:create"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 move a1 api create commit: commit r1 status none->PENDING <- order 2
    4 move a1 api create send: send m2 to jobs r1; end <- order 3
    5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
    6 move a2 worker run get: read job r1 status=PENDING <- order 5, write->read 3
    7 move a2 worker run set: write r1 status=RUNNING <- order 6
    8 move a2 worker run upload: call, waits <- order 7
    9 raise Timeout a2 worker run upload: end raised rollback ack <- order 8
    ");
}

#[test]
fn raises_of_a_node_inside_the_model_are_answered_before_it_runs() {
    let mut model = pipeline(Delivery::AtMostOnce, &["RUNNING"]);
    let flow = model.0.flows.get_mut(&id(CREATE)).unwrap();
    flow.nodes.get_mut(&at(CREATE, "commit")).unwrap().raises =
        BTreeSet::from([exception("IntegrityError")]);
    let raised = Some(EdgeWhen::Raises(exception("IntegrityError")));
    (flow.edges.get_mut(&Some(at(CREATE, "commit"))).unwrap()).push((raised, None));
    let program = model.0;
    let mut run = Run::new(&program);
    run.choose_all(&["send port:create", "move port:create"]);

    assert_eq!(
        run.labels(),
        ["raise IntegrityError", "return", "send port:create"]
    );
    run.choose_all(&["raise IntegrityError", "move port:create"]);

    assert_eq!(run.statuses(), Vec::<String>::new());
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api create: start m1 no row
    2 move a1 api create add: insert r1 status=PENDING <- order 1
    3 raise IntegrityError a1 api create commit <- order 2
    4 move a1 api create commit: raise IntegrityError; end raised rollback <- order 3
    ");
}

/// `run` sets its job RUNNING only while it is PENDING.
pub(crate) fn guarded() -> Program {
    let mut model = pipeline(Delivery::AtLeastOnce, &["RUNNING"]);
    model = model.flow(
        RUN,
        vec![
            ("get", node(read(false))),
            (
                "pending",
                node(condition("t/worker/pred:pending", is(&["PENDING"]))),
            ),
            ("set", node(write(&["RUNNING"]))),
            ("commit", node(Does::Flush)),
        ],
        &[
            ("start", "get", None),
            ("get", "pending", None),
            ("pending", "set", Some(EdgeWhen::True)),
            ("pending", "end", Some(EdgeWhen::False)),
            ("set", "commit", None),
            ("commit", "end", None),
        ],
    );
    model.0
}

#[test]
fn compare_of_a_state_variable_is_evaluated_not_chosen() {
    let program = guarded();
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED)
        .choose_all(&["redeliver n:send", "move port:run"]);

    assert_eq!(
        run.labels(),
        [
            "deliver n:send",
            "move port:run",
            "redeliver n:send",
            "send port:create"
        ]
    );
    run.choose_all(&[
        "move port:run",
        "move port:run",
        "deliver n:send",
        "move port:run",
    ]);

    assert_eq!(run.labels(), ["send port:create"]);
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 redeliver m2: redeliver m2 as m3
     7 move a2 worker run get: read job r1 status=PENDING; pending true <- order 5, write->read 3
     8 move a2 worker run set: write r1 status=RUNNING <- order 7
     9 move a2 worker run commit: commit r1 status PENDING->RUNNING; end ack <- order 8, write->write 3
    10 deliver m3 a3 worker run: start m3 r1 <- send->receive 6
    11 move a3 worker run get: read job r1 status=RUNNING; pending false; end ack <- order 10, write->read 9
    ");
}

#[test]
fn compare_of_an_unread_row_holds_only_for_a_value_outside() {
    let mut program = guarded();
    let flow = program.flows.get_mut(&id(RUN)).unwrap();
    flow.edges
        .insert(None, vec![(None, Some(at(RUN, "pending")))]);
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED);
    assert_eq!(run.labels(), ["send port:create"]);

    let pending = flow_node(&mut program, "pending");
    *pending = condition(
        "t/worker/pred:pending",
        Decision::Evaluate {
            var: id(STATUS),
            values: BTreeSet::from([member("PENDING")]),
            inside: false,
        },
    );
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED);
    assert_eq!(
        run.labels(),
        ["move port:run", "redeliver n:send", "send port:create"]
    );
}

fn flow_node<'a>(program: &'a mut Program, name: &str) -> &'a mut Does {
    let flow = program.flows.get_mut(&id(RUN)).unwrap();
    &mut flow.nodes.get_mut(&at(RUN, name)).unwrap().does
}

pub(crate) const ASK: &str = "t/api/port:ask";

/// `ask` decides `p` at two conditions, then turns a loop whose body
/// decides `q`.
pub(crate) fn asking() -> Program {
    let choose = |predicate: &str| node(condition(predicate, Decision::Choose));
    Model::new()
        .actor(ASK)
        .flow(
            ASK,
            vec![
                ("first", choose("t/api/pred:p")),
                ("again", choose("t/api/pred:p")),
                (
                    "loop",
                    node(Does::Loop {
                        per_row: false,
                        turns: Some(id("t/api/pred:turns")),
                        forget: BTreeSet::from([id("t/api/pred:q")]),
                    }),
                ),
                ("inner", choose("t/api/pred:q")),
            ],
            &[
                ("start", "first", None),
                ("first", "again", Some(EdgeWhen::True)),
                ("first", "end", Some(EdgeWhen::False)),
                ("again", "loop", Some(EdgeWhen::True)),
                ("again", "end", Some(EdgeWhen::False)),
                ("loop", "inner", Some(EdgeWhen::Iterate)),
                ("loop", "end", Some(EdgeWhen::Done)),
                ("inner", "loop", Some(EdgeWhen::True)),
                ("inner", "loop", Some(EdgeWhen::False)),
            ],
        )
        .0
}

#[test]
fn data_predicate_is_kept_for_the_activation_and_per_turn() {
    let program = asking();
    let mut run = Run::new(&program);

    run.choose_all(&[
        "send port:ask",
        "data true",
        "data true",
        "data false",
        "data true",
        "data true",
        "data false",
    ]);

    assert_eq!(run.labels(), ["send port:ask"]);
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api ask: start m1 no row
    2 data true a1 api ask first: p true; p true <- order 1
    3 data true a1 api ask loop: turn no row <- order 2
    4 data false a1 api ask inner: q false <- order 3
    5 data true a1 api ask loop: turn no row <- order 4
    6 data true a1 api ask inner: q true <- order 5
    7 data false a1 api ask loop: end <- order 6
    ");
}

#[test]
fn loop_that_decides_nothing_turns_until_a_choice_stops_it() {
    let mut program = asking();
    let flow = program.flows.get_mut(&id(ASK)).unwrap();
    let Does::Loop { turns, .. } = &mut flow.nodes.get_mut(&at(ASK, "loop")).unwrap().does else {
        unreachable!("the loop node");
    };
    *turns = None;
    let mut run = Run::new(&program);

    run.choose_all(&[
        "send port:ask",
        "data true",
        "data true",
        "data false",
        "data true",
    ]);
    assert_eq!(run.labels(), ["data false", "data true", "send port:ask"]);

    let flow = program.flows.get_mut(&id(ASK)).unwrap();
    let Does::Loop { forget, .. } = &mut flow.nodes.get_mut(&at(ASK, "loop")).unwrap().does else {
        unreachable!("the loop node");
    };
    forget.clear();
    let mut run = Run::new(&program);

    run.choose_all(&["send port:ask", "data true", "data true"]);

    assert_eq!(run.outcome, Some(Outcome::ZeroTimeCycle));
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 api ask: start m1 no row
    2 data true a1 api ask first: p true; p true; turn no row <- order 1
    3 data true a1 api ask inner: q true; turn no row; zero-time cycle <- order 2
    ");
}

pub(crate) const SWEEP: &str = "t/worker/port:sweep";

/// `create` adds RUNNING jobs; `sweep` scans for RUNNING ones, sets each
/// PENDING and sends it on, then commits.
pub(crate) fn sweep(filters: &[(&str, Decision)]) -> Program {
    Model::new()
        .actor(CREATE)
        .actor(SWEEP)
        .wire(JOBS, RUN, Delivery::AtMostOnce)
        .flow(
            CREATE,
            vec![
                ("add", node(insert("RUNNING"))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "add", None),
                ("add", "commit", None),
                ("commit", "end", None),
            ],
        )
        .flow(
            SWEEP,
            vec![
                ("stuck", node(scan(filters, false))),
                (
                    "each",
                    node(Does::Loop {
                        per_row: true,
                        turns: Some(id("t/worker/pred:each")),
                        forget: BTreeSet::new(),
                    }),
                ),
                ("set", node(write(&["PENDING"]))),
                ("send", node(send(JOBS))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "stuck", None),
                ("stuck", "each", None),
                ("each", "set", Some(EdgeWhen::Iterate)),
                ("set", "send", None),
                ("send", "each", None),
                ("each", "commit", Some(EdgeWhen::Done)),
                ("commit", "end", None),
            ],
        )
        .flow(RUN, vec![], &[("start", "end", None)])
        .0
}

const TWO_JOBS: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "send port:create",
    "move port:create",
    "move port:create",
    "send port:sweep",
];

#[test]
fn loop_that_writes_turns_once_per_held_row() {
    let program = sweep(&[("t/worker/pred:running", is(&["RUNNING"]))]);
    let mut run = Run::new(&program);

    run.choose_all(TWO_JOBS);
    for _ in 0..6 {
        run.choose("move port:sweep");
    }

    assert_eq!(run.statuses(), ["PENDING", "PENDING"]);
    assert_eq!(
        run.labels(),
        [
            "deliver n:send",
            "deliver n:send",
            "send port:create",
            "send port:sweep"
        ]
    );
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING; end <- order 2
     4 send a2 api create: start m2 no row
     5 move a2 api create add: insert r2 status=RUNNING <- order 4
     6 move a2 api create commit: commit r2 status none->RUNNING; end <- order 5
     7 send a3 worker sweep: start m3 no row
     8 move a3 worker sweep stuck: read job r1 status=RUNNING, r2 status=RUNNING; turn r1 <- order 7, write->read 3, write->read 6
     9 move a3 worker sweep set: write r1 status=PENDING <- order 8
    10 move a3 worker sweep send: send m4 to jobs r1; turn r2 <- order 9
    11 move a3 worker sweep set: write r2 status=PENDING <- order 10
    12 move a3 worker sweep send: send m5 to jobs r2 <- order 11
    13 move a3 worker sweep commit: commit r1 status RUNNING->PENDING; commit r2 status RUNNING->PENDING; end <- order 12, write->write 3, write->write 6
    ");
}

#[test]
fn loop_that_writes_turns_over_the_rows_it_first_held() {
    let running = [("t/worker/pred:running", is(&["RUNNING"]))];
    let program = Model(locking())
        .flow(
            SWEEP,
            vec![
                ("stuck", node(scan(&running, false))),
                (
                    "each",
                    node(Does::Loop {
                        per_row: true,
                        turns: Some(id("t/worker/pred:each")),
                        forget: BTreeSet::new(),
                    }),
                ),
                ("get", node(read(true))),
                ("set", node(write(&["PENDING"]))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "stuck", None),
                ("stuck", "each", None),
                ("each", "get", Some(EdgeWhen::Iterate)),
                ("get", "set", None),
                ("set", "each", None),
                ("each", "commit", Some(EdgeWhen::Done)),
                ("commit", "end", None),
            ],
        )
        .0;
    let mut run = Run::new(&program);
    run.choose_all(JOB)
        .choose_all(JOB)
        .choose("send port:sweep");
    while run.labels().contains(&"move port:sweep".to_owned()) {
        run.choose("move port:sweep");
    }

    assert_eq!(run.statuses(), ["PENDING", "PENDING"]);
    assert!(run.config.locks.is_empty());
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 api create: start m3 no row
     6 move a2 api create add: insert r2 status=RUNNING <- order 5
     7 move a2 api create commit: commit r2 status none->RUNNING <- order 6
     8 move a2 api create send: send m4 to jobs r2; end <- order 7
     9 send a3 worker sweep: start m5 no row
    10 move a3 worker sweep stuck: read job r1 status=RUNNING, r2 status=RUNNING; turn r1 <- order 9, write->read 3, write->read 7
    11 move a3 worker sweep get: lock r1; read job r1 status=RUNNING <- order 10, write->read 3
    12 move a3 worker sweep set: write r1 status=PENDING; turn r2 <- order 11
    13 move a3 worker sweep get: lock r2; read job r2 status=RUNNING <- order 12, write->read 7
    14 move a3 worker sweep set: write r2 status=PENDING <- order 13
    15 move a3 worker sweep commit: commit r1 status RUNNING->PENDING; commit r2 status RUNNING->PENDING; release r1; release r2; end <- order 14, write->write 3, write->write 7
    ");
}

#[test]
fn scan_decides_its_data_filter_once_per_row() {
    let program = sweep(&[
        ("t/worker/pred:old", Decision::Choose),
        ("t/worker/pred:running", is(&["RUNNING"])),
    ]);
    let mut run = Run::new(&program);
    let deciding = [
        "data false",
        "data true",
        "send port:create",
        "send port:sweep",
    ];
    run.choose_all(TWO_JOBS);

    assert_eq!(run.labels(), deciding, "r1's filter");
    run.choose("data true");
    assert_eq!(run.labels(), deciding, "r2's filter");
    run.choose("data false");
    let rows: Vec<&RowId> = run.config.stores[&id(STORE)].keys().collect();
    let filter = |row: &RowId, holds| {
        vec![Event::Holds {
            predicate: id("t/worker/pred:old"),
            row: Some(row.clone()),
            holds,
        }]
    };
    let decided = (run.steps[7..].iter()).map(|step| step.events.clone());
    assert!(
        decided.eq([filter(rows[0], true), filter(rows[1], false)]),
        "each data step names its filter and row"
    );
    while run.labels().contains(&"move port:sweep".to_owned()) {
        run.choose("move port:sweep");
    }

    assert_eq!(run.statuses(), ["PENDING", "RUNNING"]);
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING; end <- order 2
     4 send a2 api create: start m2 no row
     5 move a2 api create add: insert r2 status=RUNNING <- order 4
     6 move a2 api create commit: commit r2 status none->RUNNING; end <- order 5
     7 send a3 worker sweep: start m3 no row
     8 data true a3 worker sweep stuck: old r1 true <- order 7
     9 data false a3 worker sweep stuck: old r2 false <- order 8
    10 move a3 worker sweep stuck: read job r1 status=RUNNING; turn r1 <- order 9, write->read 3
    11 move a3 worker sweep set: write r1 status=PENDING <- order 10
    12 move a3 worker sweep send: send m4 to jobs r1 <- order 11
    13 move a3 worker sweep commit: commit r1 status RUNNING->PENDING; end <- order 12, write->write 3
    ");
}

#[test]
fn preemption_is_counted_as_spec_says() {
    let program = upload();
    let mut run = Run::new(&program);
    let moved = |activation: &ActivationId| Choice::Sched(Sched::Move(activation.clone()));
    let delivery = |run: &Run<'_>| {
        (enabled(&program, &run.config).into_iter())
            .find(|choice| matches!(choice, Choice::Sched(Sched::Deliver(_))))
            .unwrap()
    };
    run.choose_all(&["send port:create", "move port:create", "send port:create"]);
    let a1 = run.steps[0].activation.clone().unwrap();
    let a2 = run.steps[2].activation.clone().unwrap();
    let send = Choice::Env(Env::Send {
        actor: id("t/actor:client"),
        port: id(CREATE),
    });

    assert!(is_preemption(&run.config, &moved(&a2)), "a1 can still step");
    assert!(!is_preemption(&run.config, &moved(&a1)), "a1 itself");
    assert!(!is_preemption(&run.config, &send), "an env choice");
    run.fire(&moved(&a2));
    assert_eq!(run.config.budgets.preemptions, 1);

    run.fire(&moved(&a2)).fire(&moved(&a2));
    assert!(!is_preemption(&run.config, &moved(&a1)), "a2 ended");
    run.fire(&moved(&a1));
    assert!(
        is_preemption(&run.config, &delivery(&run)),
        "a1 can still step"
    );
    run.fire(&moved(&a1));
    run.fire(&delivery(&run));
    let a3 = run.steps.last().unwrap().activation.clone().unwrap();
    run.fire(&moved(&a3)).fire(&moved(&a3)).fire(&moved(&a3));

    assert!(
        !is_preemption(&run.config, &delivery(&run)),
        "a3 waits on its call"
    );
    run.fire(&delivery(&run));
    assert_eq!(run.config.budgets.preemptions, 1);
}

/// `run` locks its job as it reads it, and sets it RUNNING only while it is
/// PENDING: the claim with its fix.
pub(crate) fn claim() -> Program {
    let mut program = guarded();
    *flow_node(&mut program, "get") = read(true);
    program
}

/// `create` adds a RUNNING job and sends it to `run`, which locks it as it
/// reads it and sets it DONE; `sweep` locks every RUNNING job and sets each
/// PENDING.
pub(crate) fn locking() -> Program {
    let running = [("t/worker/pred:running", is(&["RUNNING"]))];
    Model::new()
        .actor(CREATE)
        .actor(SWEEP)
        .wire(JOBS, RUN, Delivery::AtMostOnce)
        .machine(&[
            (TransitionFrom::None, "RUNNING"),
            (TransitionFrom::Value(member("RUNNING")), "DONE"),
            (TransitionFrom::Value(member("RUNNING")), "PENDING"),
        ])
        .flow(
            CREATE,
            vec![
                ("add", node(insert("RUNNING"))),
                ("commit", node(Does::Flush)),
                ("send", node(send(JOBS))),
            ],
            &[
                ("start", "add", None),
                ("add", "commit", None),
                ("commit", "send", None),
                ("send", "end", None),
            ],
        )
        .flow(
            RUN,
            vec![
                ("get", node(read(true))),
                ("set", node(write(&["DONE"]))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "get", None),
                ("get", "set", None),
                ("set", "commit", None),
                ("commit", "end", None),
            ],
        )
        .flow(
            SWEEP,
            vec![
                ("stuck", node(scan(&running, true))),
                (
                    "each",
                    node(Does::Loop {
                        per_row: true,
                        turns: Some(id("t/worker/pred:each")),
                        forget: BTreeSet::new(),
                    }),
                ),
                ("set", node(write(&["PENDING"]))),
                ("commit", node(Does::Flush)),
            ],
            &[
                ("start", "stuck", None),
                ("stuck", "each", None),
                ("each", "set", Some(EdgeWhen::Iterate)),
                ("set", "each", None),
                ("each", "commit", Some(EdgeWhen::Done)),
                ("commit", "end", None),
            ],
        )
        .0
}

/// `run` locks its own job, then every job.
pub(crate) fn crossing() -> Program {
    let mut model = Model(locking());
    model = model.flow(
        RUN,
        vec![
            ("get", node(read(true))),
            ("all", node(scan(&[], true))),
            ("commit", node(Does::Flush)),
        ],
        &[
            ("start", "get", None),
            ("get", "all", None),
            ("all", "commit", None),
            ("commit", "end", None),
        ],
    );
    model.0
}

/// The steps that create a RUNNING job and queue its message to `run`.
const JOB: &[&str] = &[
    "send port:create",
    "move port:create",
    "move port:create",
    "move port:create",
];

fn moved(step: &Step) -> Choice {
    Choice::Sched(Sched::Move(step.activation.clone().unwrap()))
}

#[test]
fn locked_read_waits_for_another_activation_s_lock() {
    let program = claim();
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED)
        .choose_all(&["redeliver n:send", "deliver n:send"]);
    let (a2, a3) = (moved(&run.steps[4]), moved(&run.steps[6]));

    run.fire(&a2).fire(&a3);
    assert_eq!(
        run.labels(),
        [
            "move port:run",
            "redeliver n:send",
            "redeliver n:send",
            "send port:create"
        ],
        "a3 waits for a2's lock"
    );
    run.fire(&a2).fire(&a2).choose("pick port:run");

    assert_eq!(run.statuses(), ["RUNNING"]);
    assert!(run.config.locks.is_empty());
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 redeliver m2: redeliver m2 as m3
     7 deliver m3 a3 worker run: start m3 r1 <- send->receive 6
     8 move a2 worker run get: lock r1; read job r1 status=PENDING; pending true <- order 5, write->read 3
     9 move a3 worker run get: waits for r1 locked by a2 <- order 7
    10 move a2 worker run set: write r1 status=RUNNING <- order 8
    11 move a2 worker run commit: commit r1 status PENDING->RUNNING; release r1; end ack <- order 10, write->write 3
    12 pick r1 a3 worker run get: lock r1; read job r1 status=RUNNING; pending false; release r1; end ack <- order 9, write->read 11
    ");
}

#[test]
fn flush_waits_for_a_row_another_activation_locked() {
    let mut program = locking();
    *flow_node(&mut program, "get") = read(false);
    let mut run = Run::new(&program);
    run.choose_all(JOB).choose_all(&[
        "send port:sweep",
        "move port:sweep",
        "deliver n:send",
        "move port:run",
        "move port:run",
        "move port:run",
    ]);

    assert_eq!(
        run.labels(),
        ["move port:sweep", "send port:create", "send port:sweep"],
        "run's flush waits for sweep's lock"
    );
    run.choose_all(&["move port:sweep", "move port:sweep", "pick port:run"]);

    assert_eq!(
        run.outcome,
        Some(Outcome::IllegalWrite {
            var: id(STATUS),
            from: TransitionFrom::Value(member("PENDING")),
            to: Some(member("DONE")),
            by: id("t/unit:t/effect:set-status"),
        })
    );
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 worker sweep: start m3 no row
     6 move a2 worker sweep stuck: lock r1; read job r1 status=RUNNING; turn r1 <- order 5, write->read 3
     7 deliver m2 a3 worker run: start m2 r1 <- send->receive 4
     8 move a3 worker run get: read job r1 status=RUNNING <- order 7, write->read 3
     9 move a3 worker run set: write r1 status=DONE <- order 8
    10 move a3 worker run commit: waits for r1 locked by a2 <- order 9
    11 move a2 worker sweep set: write r1 status=PENDING <- order 6
    12 move a2 worker sweep commit: commit r1 status RUNNING->PENDING; release r1; end <- order 11, read->overwrite 8, write->write 3
    13 pick r1 a3 worker run commit: illegal write status PENDING->DONE by set-status <- order 10
    ");
}

/// `run` locks its job, sets it RUNNING and commits, then uploads it
/// outside the model: a locked claim, without its status check.
pub(crate) fn claim_then_upload() -> Program {
    let mut model = pipeline(Delivery::AtLeastOnce, &["RUNNING"]);
    model = model.flow(
        RUN,
        vec![
            ("get", node(read(true))),
            ("set", node(write(&["RUNNING"]))),
            ("commit", node(Does::Flush)),
            ("upload", node(Does::Call)),
        ],
        &[
            ("start", "get", None),
            ("get", "set", None),
            ("set", "commit", None),
            ("commit", "upload", None),
            ("upload", "end", None),
        ],
    );
    model.0
}

#[test]
fn flush_releases_its_locks_while_the_activation_goes_on() {
    let program = claim_then_upload();
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED)
        .choose_all(&["redeliver n:send", "deliver n:send"]);
    let (a2, a3) = (moved(&run.steps[4]), moved(&run.steps[6]));
    run.fire(&a2).fire(&a3).fire(&a2).fire(&a2);

    assert!(run.config.locks.is_empty(), "a2 committed, at its upload");
    assert_eq!(
        run.labels(),
        [
            "move port:run",
            "pick port:run",
            "redeliver n:send",
            "redeliver n:send",
            "send port:create"
        ]
    );
    run.choose("pick port:run");

    assert_eq!(run.config.activations.len(), 2, "a2 and a3 live");
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 redeliver m2: redeliver m2 as m3
     7 deliver m3 a3 worker run: start m3 r1 <- send->receive 6
     8 move a2 worker run get: lock r1; read job r1 status=PENDING <- order 5, write->read 3
     9 move a3 worker run get: waits for r1 locked by a2 <- order 7
    10 move a2 worker run set: write r1 status=RUNNING <- order 8
    11 move a2 worker run commit: commit r1 status PENDING->RUNNING; release r1 <- order 10, write->write 3
    12 pick r1 a3 worker run get: lock r1; read job r1 status=RUNNING <- order 9, write->read 11
    ");
}

#[test]
fn flush_and_end_release_every_lock() {
    let mut program = locking();
    let sweep = program.flows.get_mut(&id(SWEEP)).unwrap();
    (sweep.nodes.get_mut(&at(SWEEP, "commit")).unwrap()).raises =
        BTreeSet::from([exception("IntegrityError")]);
    let raised = Some(EdgeWhen::Raises(exception("IntegrityError")));
    (sweep.edges.get_mut(&Some(at(SWEEP, "commit"))).unwrap()).push((raised, None));
    let mut traces = Vec::new();
    for answer in ["return", "raise IntegrityError"] {
        let mut run = Run::new(&program);
        run.choose_all(JOB).choose_all(JOB).choose_all(&[
            "send port:sweep",
            "move port:sweep",
            "move port:sweep",
            "move port:sweep",
        ]);
        assert_eq!(run.config.locks.len(), 2, "sweep locks both jobs");

        run.choose_all(&[answer, "move port:sweep"]);

        assert!(run.config.locks.is_empty(), "{answer}");
        traces.push(format!("{answer}: {:?}\n{}", run.statuses(), run.trace()));
    }

    insta::assert_snapshot!(traces.join("\n"), @r#"
    return: ["PENDING", "PENDING"]
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 api create: start m3 no row
     6 move a2 api create add: insert r2 status=RUNNING <- order 5
     7 move a2 api create commit: commit r2 status none->RUNNING <- order 6
     8 move a2 api create send: send m4 to jobs r2; end <- order 7
     9 send a3 worker sweep: start m5 no row
    10 move a3 worker sweep stuck: lock r1; lock r2; read job r1 status=RUNNING, r2 status=RUNNING; turn r1 <- order 9, write->read 3, write->read 7
    11 move a3 worker sweep set: write r1 status=PENDING; turn r2 <- order 10
    12 move a3 worker sweep set: write r2 status=PENDING <- order 11
    13 return a3 worker sweep commit <- order 12
    14 move a3 worker sweep commit: commit r1 status RUNNING->PENDING; commit r2 status RUNNING->PENDING; release r1; release r2; end <- order 13, write->write 3, write->write 7

    raise IntegrityError: ["RUNNING", "RUNNING"]
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 api create: start m3 no row
     6 move a2 api create add: insert r2 status=RUNNING <- order 5
     7 move a2 api create commit: commit r2 status none->RUNNING <- order 6
     8 move a2 api create send: send m4 to jobs r2; end <- order 7
     9 send a3 worker sweep: start m5 no row
    10 move a3 worker sweep stuck: lock r1; lock r2; read job r1 status=RUNNING, r2 status=RUNNING; turn r1 <- order 9, write->read 3, write->read 7
    11 move a3 worker sweep set: write r1 status=PENDING; turn r2 <- order 10
    12 move a3 worker sweep set: write r2 status=PENDING <- order 11
    13 raise IntegrityError a3 worker sweep commit <- order 12
    14 move a3 worker sweep commit: raise IntegrityError; release r1; release r2; end raised rollback <- order 13
    "#);
}

#[test]
fn locked_scan_checks_its_filter_again_when_it_gets_its_locks() {
    let program = locking();
    let mut run = Run::new(&program);
    run.choose_all(JOB).choose_all(JOB).choose_all(&[
        "deliver n:send",
        "move port:run",
        "move port:run",
        "send port:sweep",
        "move port:sweep",
    ]);
    assert_eq!(run.config.locks.len(), 1, "sweep waits, holding nothing");

    run.choose_all(JOB)
        .choose_all(&["move port:run", "pick port:sweep"]);
    while run.labels().contains(&"move port:sweep".to_owned()) {
        run.choose("move port:sweep");
    }

    assert_eq!(run.statuses(), ["DONE", "PENDING", "RUNNING"]);
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 api create: start m3 no row
     6 move a2 api create add: insert r2 status=RUNNING <- order 5
     7 move a2 api create commit: commit r2 status none->RUNNING <- order 6
     8 move a2 api create send: send m4 to jobs r2; end <- order 7
     9 deliver m2 a3 worker run: start m2 r1 <- send->receive 4
    10 move a3 worker run get: lock r1; read job r1 status=RUNNING <- order 9, write->read 3
    11 move a3 worker run set: write r1 status=DONE <- order 10
    12 send a4 worker sweep: start m5 no row
    13 move a4 worker sweep stuck: waits for r1 locked by a3 <- order 12
    14 send a5 api create: start m6 no row
    15 move a5 api create add: insert r3 status=RUNNING <- order 14
    16 move a5 api create commit: commit r3 status none->RUNNING <- order 15
    17 move a5 api create send: send m7 to jobs r3; end <- order 16
    18 move a3 worker run commit: commit r1 status RUNNING->DONE; release r1; end ack <- order 11, write->write 3
    19 pick r1 a4 worker sweep stuck: lock r1; lock r2; read job r2 status=RUNNING; turn r2 <- order 13, write->read 7
    20 move a4 worker sweep set: write r2 status=PENDING <- order 19
    21 move a4 worker sweep commit: commit r2 status RUNNING->PENDING; release r1; release r2; end <- order 20, write->write 7
    ");
}

#[test]
fn waiter_takes_no_data_choice_for_a_row_committed_while_it_waits() {
    let mut program = locking();
    let sweep = program.flows.get_mut(&id(SWEEP)).unwrap();
    sweep.nodes.get_mut(&at(SWEEP, "stuck")).unwrap().does =
        scan(&[("t/worker/pred:stale", Decision::Choose)], true);
    let mut run = Run::new(&program);
    run.choose_all(JOB).choose_all(&[
        "deliver n:send",
        "move port:run",
        "send port:sweep",
        "data true",
        "move port:sweep",
    ]);
    run.choose_all(JOB)
        .choose_all(&["move port:run", "move port:run", "pick port:sweep"]);

    assert_eq!(run.config.locks.len(), 1, "sweep got its lock");
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: lock r1; read job r1 status=RUNNING <- order 5, write->read 3
     7 send a3 worker sweep: start m3 no row
     8 data true a3 worker sweep stuck: stale r1 true <- order 7
     9 move a3 worker sweep stuck: waits for r1 locked by a2 <- order 8
    10 send a4 api create: start m4 no row
    11 move a4 api create add: insert r2 status=RUNNING <- order 10
    12 move a4 api create commit: commit r2 status none->RUNNING <- order 11
    13 move a4 api create send: send m5 to jobs r2; end <- order 12
    14 move a2 worker run set: write r1 status=DONE <- order 6
    15 move a2 worker run commit: commit r1 status RUNNING->DONE; release r1; end ack <- order 14, write->write 3
    16 pick r1 a3 worker sweep stuck: lock r1; read job r1 status=DONE; turn r1 <- order 9, write->read 15
    ");
}

#[test]
fn pick_says_which_waiter_gets_a_released_lock() {
    let mut program = upload();
    *flow_node(&mut program, "get") = read(true);
    let mut run = Run::new(&program);
    run.choose_all(DELIVERED).choose_all(&[
        "move port:run",
        "move port:run",
        "move port:run",
        "redeliver n:send",
        "redeliver n:send",
        "deliver n:send",
    ]);
    let delivery = |run: &Run<'_>| {
        (enabled(&program, &run.config).into_iter())
            .find(|choice| matches!(choice, Choice::Sched(Sched::Deliver(_))))
            .unwrap()
    };
    let started = |run: &Run<'_>| run.steps.last().unwrap().activation.clone().unwrap();
    let a3 = started(&run);
    run.fire(&Choice::Sched(Sched::Move(a3.clone())));
    assert!(
        !is_preemption(&run.config, &delivery(&run)),
        "a3 waits for a2's lock"
    );
    run.fire(&delivery(&run));
    let a4 = started(&run);
    run.fire(&Choice::Sched(Sched::Move(a4.clone())))
        .choose("raise Timeout");
    let row = run.config.stores[&id(STORE)].keys().next().unwrap().clone();
    let pick = |activation: &ActivationId| Choice::Pick {
        row: row.clone(),
        activation: activation.clone(),
    };

    assert_eq!(
        run.labels(),
        [
            "pick port:run",
            "pick port:run",
            "redeliver n:send",
            "redeliver n:send",
            "send port:create"
        ]
    );
    assert!(is_preemption(&run.config, &pick(&a3)), "a4 can step");
    assert!(!is_preemption(&run.config, &pick(&a4)), "a4 itself");
    assert_eq!(run.config.budgets.preemptions, 0);
    run.fire(&pick(&a3));

    assert_eq!(run.config.budgets.preemptions, 1);
    assert_eq!(
        run.labels(),
        [
            "move port:run",
            "redeliver n:send",
            "redeliver n:send",
            "send port:create"
        ],
        "a4 waits for a3"
    );
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=PENDING <- order 1
     3 move a1 api create commit: commit r1 status none->PENDING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 deliver m2 a2 worker run: start m2 r1 <- send->receive 4
     6 move a2 worker run get: lock r1; read job r1 status=PENDING <- order 5, write->read 3
     7 move a2 worker run set: write r1 status=RUNNING <- order 6
     8 move a2 worker run upload: call, waits <- order 7
     9 redeliver m2: redeliver m2 as m3
    10 redeliver m2: redeliver m2 as m4
    11 deliver m3 a3 worker run: start m3 r1 <- send->receive 9
    12 move a3 worker run get: waits for r1 locked by a2 <- order 11
    13 deliver m4 a4 worker run: start m4 r1 <- send->receive 10
    14 move a4 worker run get: waits for r1 locked by a2 <- order 13
    15 raise Timeout a2 worker run upload: release r1; end raised rollback ack <- order 8
    16 pick r1 a3 worker run get: lock r1; read job r1 status=PENDING <- order 12, write->read 3
    ");
}

/// F1: the view of `initial` holds nothing; along a run that inserts,
/// queues, delivers, locks, waits on a call and on a lock, and frees the
/// lock, each part of the view fills at some step, and an activation waits
/// only on a call's answer or a lock another holds.
#[test]
fn view_of_each_field_filled_and_empty() {
    let mut program = upload();
    *flow_node(&mut program, "get") = read(true);
    let mut run = Run::new(&program);
    let mut views = Vec::new();

    let start = view(&[], &initial(&program));
    for want in DELIVERED.iter().chain(&[
        "move port:run",
        "move port:run",
        "move port:run",
        "redeliver n:send",
        "deliver n:send",
        "move port:run",
        "raise Timeout",
    ]) {
        run.choose(want);
        views.push(view(&run.steps, &run.config));
    }

    let empty = View {
        stores: BTreeMap::new(),
        activations: Vec::new(),
        channels: BTreeMap::new(),
        locks: Vec::new(),
    };
    assert_eq!(start, empty, "a wire with no message is left out");
    let some = |filled: &dyn Fn(&View) -> bool| views.iter().any(filled);
    assert!(some(&|view| !view.stores.is_empty()));
    assert!(some(&|view| !view.activations.is_empty()));
    assert!(some(&|view| view
        .activations
        .iter()
        .any(|act| !act.pending.is_empty())));
    assert!(some(&|view| view
        .channels
        .values()
        .any(|ch| !ch.queued.is_empty())));
    assert!(some(&|view| view
        .channels
        .values()
        .any(|ch| !ch.held.is_empty())));
    let lock = LockView {
        row: "r1".to_owned(),
        holder: "a2".to_owned(),
    };
    assert_eq!(views[10].locks, [lock], "a2 holds r1 while a3 waits for it");
    let waits = |step: usize| -> Vec<(String, bool)> {
        (views[step - 1].activations.iter())
            .map(|act| (act.name.clone(), act.waiting))
            .collect()
    };
    assert_eq!(waits(6), [("a2".to_owned(), false)], "at its write");
    assert_eq!(waits(8), [("a2".to_owned(), true)], "at its call");
    assert_eq!(
        waits(11),
        [("a2".to_owned(), true), ("a3".to_owned(), true)],
        "a3 waits for the lock a2 holds"
    );
    assert_eq!(
        waits(12),
        [("a3".to_owned(), false)],
        "a2 raised and freed the lock: a3 can pick it"
    );
}

#[test]
fn lock_cycle_is_a_deadlock() {
    let program = crossing();
    let mut run = Run::new(&program);
    run.choose_all(JOB)
        .choose_all(JOB)
        .choose_all(&["deliver n:send", "deliver n:send"]);
    let (a3, a4) = (moved(&run.steps[8]), moved(&run.steps[9]));

    run.fire(&a3).fire(&a4).fire(&a3).fire(&a4);

    let waiting = [&run.steps[8], &run.steps[9]].map(|step| step.activation.clone().unwrap());
    assert_eq!(
        run.outcome,
        Some(Outcome::Deadlock {
            waiting: BTreeSet::from(waiting)
        })
    );
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create: start m1 no row
     2 move a1 api create add: insert r1 status=RUNNING <- order 1
     3 move a1 api create commit: commit r1 status none->RUNNING <- order 2
     4 move a1 api create send: send m2 to jobs r1; end <- order 3
     5 send a2 api create: start m3 no row
     6 move a2 api create add: insert r2 status=RUNNING <- order 5
     7 move a2 api create commit: commit r2 status none->RUNNING <- order 6
     8 move a2 api create send: send m4 to jobs r2; end <- order 7
     9 deliver m2 a3 worker run: start m2 r1 <- send->receive 4
    10 deliver m4 a4 worker run: start m4 r2 <- send->receive 8
    11 move a3 worker run get: lock r1; read job r1 status=RUNNING <- order 9, write->read 3
    12 move a4 worker run get: lock r2; read job r2 status=RUNNING <- order 10, write->read 7
    13 move a3 worker run all: waits for r2 locked by a4 <- order 11
    14 move a4 worker run all: waits for r1 locked by a3; deadlock: a3, a4 wait <- order 12
    ");
}

#[test]
fn tracked_write_with_no_row_is_a_model_gap() {
    let mut program = load(&report_jobs()).unwrap();
    let retry = (program.flows.get_mut(&id("reports/command/port:retry"))).unwrap();
    let node = |slug: &str| Some(id(&format!("reports/command/beh:retry/n:{slug}")));
    retry.edges.insert(
        node("callee-s-get"),
        vec![(None, node("write-receiver-report-status"))],
    );
    let mut run = Run::new(&program);

    run.choose_all(&["send port:retry", "move port:retry", "move port:retry"]);

    assert_eq!(
        run.outcome,
        Some(Outcome::ModelGap(Gap::Rowless {
            var: id("reports/db/store:report/var:status"),
            by: id("reports/unit:reports/effect:app-cli-retry-write-receiver-report-status"),
        }))
    );
    insta::assert_snapshot!(run.trace(), @"
    1 send a1 command retry: start m1 no row  [outcome report-status-done|report-status-failed; goal operator-command-retry; activation command-retry-callee-s-commit|command-retry-none; move not shown]
    2 move a1 command retry callee-s-get: read report none <- order 1  [outcome report-status-done|report-status-failed; goal operator-command-retry; activation command-retry-callee-s-commit|command-retry-none; move callee-s-commit]
    3 move a1 command retry write-receiver-report-status: model gap: app-cli-retry-write-receiver-report-status writes status on no row <- order 2  [outcome report-status-done|report-status-failed; goal operator-command-retry; activation command-retry-callee-s-commit|command-retry-none; move callee-s-commit]
    ");
}

#[test]
fn report_jobs_creates_a_report_and_the_worker_claims_it() {
    let program = load(&report_jobs()).unwrap();
    let mut run = Run::new(&program);

    run.choose_all(&[
        "send port:create-report",
        "data false",
        "move port:create-report",
        "data false",
        "move port:create-report",
        "return",
        "move port:create-report",
        "return",
        "move port:create-report",
        "deliver n:callee-generate-report-delay",
        "move port:generate-report",
        "data false",
        "move port:generate-report",
        "move port:generate-report",
    ]);

    assert_eq!(run.outcome, None);
    insta::assert_snapshot!(run.trace(), @"
     1 send a1 api create-report: start m1 no row  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     2 data false a1 api create-report condition-req-end-req-start-days-366: app-api-create-report-condition-req-end-req-start-days-366 false <- order 1  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     3 move a1 api create-report callee-s-query-filter-by-one-or-none: read report none <- order 2  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     4 data false a1 api create-report condition-existing: app-api-create-report-condition-existing false <- order 3  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     5 move a1 api create-report callee-s-add: insert r1 status=PENDING <- order 4  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     6 return a1 api create-report callee-s-commit <- order 5  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     7 move a1 api create-report callee-s-commit: commit r1 status none->PENDING <- order 6  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]
     8 return a1 api create-report callee-generate-report-delay <- order 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
     9 move a1 api create-report callee-generate-report-delay: send m2 to entry-task-app-tasks-generate-report r1; end <- order 8  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move not shown]
    10 deliver m2 a2 worker generate-report: start m2 r1 <- send->receive 9  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move not shown]
    11 move a2 worker generate-report callee-s-get: read report r1 status=PENDING <- order 10, write->read 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    12 data false a2 worker generate-report condition-report-is-none: app-tasks-generate-report-condition-report-is-none false; app-tasks-generate-report-condition-report-status-reportstatus-pending-0 false <- order 11  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    13 move a2 worker generate-report write-receiver-report-status-0: write r1 status=RUNNING <- order 12  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    14 move a2 worker generate-report callee-s-commit-0: commit r1 status PENDING->RUNNING; turn r1 <- order 13, write->write 7  [outcome report-status-done|report-status-failed; goal client-api-create-report; activation worker-generate-report-callee-s-commit-0-callee-s-commit-1|worker-generate-report-callee-s-commit-0-callee-s-commit-2; move callee-s-commit-0]
    ");
}

/// Walks `program` by `picks`, checking at each configuration that
/// `enabled` is sorted and deduplicated and that each of its choices fires.
fn walk(program: &Program, picks: &[usize]) -> Result<(), TestCaseError> {
    let mut config = initial(program);
    for pick in picks {
        let choices = enabled(program, &config);
        prop_assert!(
            choices.windows(2).all(|pair| pair[0] < pair[1]),
            "{choices:?}"
        );
        let mut next = None;
        for (index, choice) in choices.iter().enumerate() {
            let fired = fire(program, &config, choice);
            if index == pick % choices.len() {
                next = Some(fired);
            }
        }
        match next {
            Some(Fired::Next(after, _)) => config = after,
            Some(Fired::End(..)) | None => break,
        }
    }
    Ok(())
}

proptest! {
    #[test]
    fn every_enabled_choice_fires_on_report_jobs(
        picks in proptest::collection::vec(any::<usize>(), 0..40),
    ) {
        let program = load(&report_jobs()).unwrap();
        walk(&program, &picks)?;
    }

    #[test]
    fn every_enabled_choice_fires_on_the_tiny_models(
        model in 0..9_usize,
        picks in proptest::collection::vec(any::<usize>(), 0..30),
    ) {
        let program = match model {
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
            _ => pipeline(Delivery::AtLeastOnce, &["FAILED", "RUNNING"]).0,
        };
        walk(&program, &picks)?;
    }
}
