use std::collections::{BTreeMap, BTreeSet};

use mental_extract::{Facts, Mechanical};
use mental_model::{Delivery, Entity, EntityKind, Entry, Id, Match, Port, PortKind, PortOn, Wire};
use serde_json::{Value, json};

use super::{Linked, link_and_close};

fn id(text: &str) -> Id {
    Id::parse(text).expect("the test's IDs are valid")
}

const ROUTE: &str = "app/unit:app/entry:route-app-create";
const OTHER_ROUTE: &str = "app/unit:app/entry:route-app-show";
const TASK: &str = "app/unit:app/entry:task-app-work";
const COMMAND: &str = "app/unit:app/entry:command-app-retry";
const SCHEDULE: &str = "app/unit:app/entry:schedule-tick";
const ACKS_LATE: &str = "app/unit:app/setting:celery-task-acks-late";

/// The entry `entry` of `kind`, as stage 2 gives it.
fn entry(entry: &str, kind: &Value) -> Entry {
    serde_json::from_value(json!({
        "id": entry,
        "kind": kind,
        "site": "app/unit:app/site:app-decorator",
        "source": "extractor",
    }))
    .expect("the test's entries read")
}

/// One entry of each kind, the routes two.
fn entries() -> Vec<Entry> {
    let handler = |name: &str| json!({"module": "app", "name": name});
    vec![
        entry(
            ROUTE,
            &json!({"route": {"handler": handler("create"), "method": "POST", "path": "/"}}),
        ),
        entry(
            OTHER_ROUTE,
            &json!({"route": {"handler": handler("show"), "method": "GET", "path": "/{id}"}}),
        ),
        entry(TASK, &json!({"task": {"handler": handler("work")}})),
        entry(
            COMMAND,
            &json!({"command": {"handler": handler("retry"), "name": "retry"}}),
        ),
        entry(
            SCHEDULE,
            &json!({"schedule": {"runs": {"entry": TASK}, "every": 60000}}),
        ),
    ]
}

fn provided(port: &str, entry: &str) -> Port {
    Port {
        id: id(port),
        kind: PortKind::Provided { entry: id(entry) },
        name: None,
    }
}

fn required(port: &str, entry: &str) -> Port {
    Port {
        id: id(port),
        kind: PortKind::Required {
            on: PortOn::Entry(id(entry)),
            effects: BTreeSet::new(),
        },
        name: None,
    }
}

/// The provided port of each of [`entries`].
fn provided_ports() -> Vec<Port> {
    vec![
        provided("app/api/port:create", ROUTE),
        provided("app/api/port:show", OTHER_ROUTE),
        provided("app/worker/port:work", TASK),
        provided("app/command/port:retry", COMMAND),
        provided("app/scheduler/port:tick", SCHEDULE),
    ]
}

/// Stage 3's records of a system with only `ports`.
fn derived(ports: Vec<Port>) -> Mechanical {
    Mechanical {
        entities: Vec::new(),
        stores: Vec::new(),
        ports,
        state_vars: Vec::new(),
        machines: Vec::new(),
        predicates: Vec::new(),
        behaviors: Vec::new(),
        moves: Vec::new(),
        anchors: Vec::new(),
    }
}

/// Stage 5 of [`provided_ports`] and `required`, with each delivery of
/// `deliveries`.
fn linked(required: Vec<Port>, deliveries: BTreeMap<Id, (Delivery, Option<Id>)>) -> Linked {
    let facts = Facts {
        entries: entries(),
        deliveries,
        ..Facts::default()
    };
    let ports = provided_ports().into_iter().chain(required).collect();
    link_and_close(&id("app"), &derived(ports), &facts)
}

fn task_delivers(delivery: Delivery, setting: Option<Id>) -> BTreeMap<Id, (Delivery, Option<Id>)> {
    BTreeMap::from([(id(TASK), (delivery, setting))])
}

#[test]
fn links_each_entry_port_to_its_provided_port() {
    let found = linked(
        vec![required("app/api/port:entry-task-app-work", TASK)],
        task_delivers(Delivery::AtMostOnce, None),
    );
    assert_eq!(
        found.wires,
        [Wire {
            id: id("app/api/port:entry-task-app-work/wire:worker-work"),
            from: id("app/api/port:entry-task-app-work"),
            to: id("app/worker/port:work"),
            matching: Match::Exact,
            delivery: Delivery::AtMostOnce,
            setting: None,
        }]
    );
}

#[test]
fn wire_takes_the_delivery_and_setting_of_its_entry() {
    let found = linked(
        vec![required("app/scheduler/port:entry-task-app-work", TASK)],
        task_delivers(Delivery::AtLeastOnce, Some(id(ACKS_LATE))),
    );
    let [wire] = found.wires.as_slice() else {
        panic!("one wire, not {:?}", found.wires);
    };
    assert_eq!(
        (wire.delivery, wire.setting.as_ref()),
        (Delivery::AtLeastOnce, Some(&id(ACKS_LATE)))
    );
}

#[test]
fn route_wire_is_at_most_once() {
    let found = linked(
        vec![required("app/worker/port:entry-route-app-create", ROUTE)],
        task_delivers(Delivery::AtLeastOnce, Some(id(ACKS_LATE))),
    );
    let [wire] = found.wires.as_slice() else {
        panic!("one wire, not {:?}", found.wires);
    };
    assert_eq!(wire.to, id("app/api/port:create"));
    assert_eq!(
        (wire.delivery, wire.setting.as_ref()),
        (Delivery::AtMostOnce, None)
    );
}

/// A late-ack setting the code leaves unclear gives its tasks no delivery,
/// and stage 2's gate an error that stops the build before stage 5, so a
/// task always has one here.
#[test]
#[should_panic(expected = "stage 2's gate stops the build when a task has no delivery")]
fn task_with_no_delivery_panics_naming_the_invariant() {
    let _ = linked(
        vec![required("app/api/port:entry-task-app-work", TASK)],
        BTreeMap::new(),
    );
}

fn actor(slug: &str, drives: &[&str]) -> Entity {
    Entity {
        id: id(&format!("app/actor:{slug}")),
        kind: EntityKind::Actor {
            drives: drives.iter().map(|port| id(port)).collect(),
        },
        name: None,
    }
}

#[test]
fn actors_drive_routes_commands_and_schedules() {
    let found = linked(Vec::new(), BTreeMap::new());
    assert_eq!(
        found.actors,
        [
            actor("client", &["app/api/port:create", "app/api/port:show"]),
            actor("clock", &["app/scheduler/port:tick"]),
            actor("operator", &["app/command/port:retry"]),
        ]
    );
}

/// With both routes reached by wires, `client` has nothing left to drive
/// and is no actor, rather than one that drives nothing.
#[test]
fn port_reached_by_a_wire_has_no_actor() {
    let found = linked(
        vec![
            required("app/worker/port:entry-route-app-create", ROUTE),
            required("app/worker/port:entry-route-app-show", OTHER_ROUTE),
        ],
        BTreeMap::new(),
    );
    assert_eq!(found.wires.len(), 2);
    assert_eq!(
        found.actors,
        [
            actor("clock", &["app/scheduler/port:tick"]),
            actor("operator", &["app/command/port:retry"]),
        ]
    );
}

/// Extract resolves a send only to a task entry, so no wire leads to a
/// command or a schedule.
#[test]
#[should_panic(expected = "extract resolves a send only to a task entry")]
fn send_to_a_command_panics_naming_the_invariant() {
    let _ = linked(
        vec![required("app/api/port:entry-command-app-retry", COMMAND)],
        BTreeMap::new(),
    );
}

/// Stage 3 gives every entry a provided port, so a required port on an
/// entry always reaches one.
#[test]
#[should_panic(expected = "stage 3 gives every entry a provided port")]
fn missing_provided_port_panics_naming_the_invariant() {
    let facts = Facts {
        entries: entries(),
        deliveries: task_delivers(Delivery::AtMostOnce, None),
        ..Facts::default()
    };
    let ports = vec![required("app/api/port:entry-task-app-work", TASK)];
    let _ = link_and_close(&id("app"), &derived(ports), &facts);
}
