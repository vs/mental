//! Stage 5: link and close (spec 10). Link joins each required port on an
//! entry to that entry's provided port with a wire; close adds the actors
//! that start what nothing inside the system starts. Pure, like stage 3,
//! whose records it reads.

use std::collections::{BTreeMap, BTreeSet};

use mental_extract::{Facts, Mechanical};
use mental_model::{
    Delivery, Entity, EntityKind, EntryKind, Id, Kind, Match, PortKind, PortOn, Slug, Wire, slugify,
};

/// What stage 5 adds to stage 3's records, kept apart from those stage 4
/// names.
pub(crate) struct Linked {
    pub(crate) wires: Vec<Wire>,
    pub(crate) actors: Vec<Entity>,
}

/// The wires and actors of the system `system`, from stage 3's `derived`
/// and the entries and deliveries of stage 2's `facts`. A route's wire is
/// at most once and a task's takes the task's delivery. A task with no
/// delivery gets no wire, as link never guesses: that happens only when
/// its pack's late-ack setting is unclear, an error of stage 2's gate
/// that stops the build before stage 5. Each route's provided port no
/// wire reaches is driven by the actor `client`, each command's by
/// `operator`, and each schedule's by `clock`; a kind with no port left
/// to drive has no actor.
///
/// # Panics
///
/// When a required port's entry has no provided port, as stage 3 gives
/// every entry one; when it is a command or a schedule, as extract
/// resolves a send only to a task; or when an entry is not one of
/// `facts`'.
pub(crate) fn link_and_close(system: &Id, derived: &Mechanical, facts: &Facts) -> Linked {
    let kinds: BTreeMap<&Id, &EntryKind> = (facts.entries.iter())
        .map(|entry| (&entry.id, &entry.kind))
        .collect();
    let kind_of = |entry: &Id| {
        *kinds
            .get(entry)
            .expect("a port's entry is a fact of stage 2")
    };
    let provided: BTreeMap<&Id, &Id> = (derived.ports.iter())
        .filter_map(|port| match &port.kind {
            PortKind::Provided { entry } => Some((entry, &port.id)),
            PortKind::Required { .. } => None,
        })
        .collect();
    let wires: Vec<Wire> = (derived.ports.iter())
        .filter_map(|port| match &port.kind {
            PortKind::Required { on, .. } => Some((port, on)),
            PortKind::Provided { .. } => None,
        })
        .filter_map(|(port, on)| {
            let PortOn::Entry(entry) = on else {
                return None;
            };
            let to = *provided
                .get(entry)
                .expect("stage 3 gives every entry a provided port");
            let (delivery, setting) = match kind_of(entry) {
                EntryKind::Route { .. } => (Delivery::AtMostOnce, None),
                EntryKind::Task { .. } => facts.deliveries.get(entry)?.clone(),
                EntryKind::Command { .. } | EntryKind::Schedule { .. } => {
                    panic!("extract resolves a send only to a task entry")
                }
            };
            Some(Wire {
                id: port.id.child(Kind::Wire, &wire_slug(to)),
                from: port.id.clone(),
                to: to.clone(),
                matching: Match::Exact,
                delivery,
                setting,
            })
        })
        .collect();
    let reached: BTreeSet<&Id> = wires.iter().map(|wire| &wire.to).collect();
    let mut driven: BTreeMap<&str, BTreeSet<Id>> = BTreeMap::new();
    for (entry, port) in provided {
        let actor = match kind_of(entry) {
            EntryKind::Route { .. } => "client",
            EntryKind::Command { .. } => "operator",
            EntryKind::Schedule { .. } => "clock",
            EntryKind::Task { .. } => continue,
        };
        if !reached.contains(port) {
            driven.entry(actor).or_default().insert(port.clone());
        }
    }
    let actors = (driven.into_iter())
        .map(|(actor, drives)| Entity {
            id: system.child(
                Kind::Actor,
                &slugify(actor).expect("an actor's word is a slug"),
            ),
            kind: EntityKind::Actor { drives },
            name: None,
        })
        .collect();
    Linked { wires, actors }
}

/// `worker-generate-report` for the provided port
/// `reports/worker/port:generate-report`: its entity's slug, then its own.
fn wire_slug(to: &Id) -> Slug {
    let entity = to.parent().expect("a port lies under its entity");
    let joined = format!("{}-{}", own_slug(&entity), own_slug(to));
    slugify(&joined).expect("two slugs joined by a hyphen are a slug")
}

/// The slug of the last segment of `id`, which lies under a parent.
fn own_slug(id: &Id) -> &str {
    let text = id.as_str();
    let at = text.rfind(['/', ':']).expect("the ID lies under a parent");
    &text[at + 1..]
}

#[cfg(test)]
mod tests;
