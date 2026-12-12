//! Entities, stores, ports and state variables (spec 8, 8.3): a service per
//! kind of entry point with a provided port per entry, the system `db` with
//! a store per stored class, the required ports a service's handlers' own
//! effects and its schedules' sends reach, and a state variable per tracked
//! field.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Anchor, Definition, Entity, EntityKind, Entry, EntryKind, Id, Kind, Outcome, Port, PortKind,
    PortOn, Runs, Site, Slug, StateVar, Store, Touched, Written, slugify,
};

use super::Mechanical;
use crate::python::Facts;

/// The names a record may take, in the order it tries them; one that gives
/// no slug is passed over.
type Names = Vec<Option<Slug>>;

/// The store of each stored class, with its `stored` ID, by its unit and
/// class.
type Stores<'a> = BTreeMap<(Id, &'a Definition), (Id, Id)>;

pub(super) fn derive(facts: &Facts, sites: &[Site]) -> Mechanical {
    let fact_anchors: BTreeMap<&Id, &Anchor> = facts
        .anchors
        .iter()
        .map(|anchor| (&anchor.id, anchor))
        .collect();
    let mut anchors = Vec::new();
    let mut anchor = |record: &Id, fact: &Id| {
        let at = fact_anchors
            .get(fact)
            .expect("every entry, field and stored fact has its anchor");
        anchors.push(Anchor {
            id: record.clone(),
            ..(*at).clone()
        });
    };

    let services = services(&facts.entries);
    let mut entities: BTreeMap<Id, EntityKind> = services
        .values()
        .map(|(service, unit)| {
            let kind = EntityKind::Service { unit: unit.clone() };
            (service.clone(), kind)
        })
        .collect();

    let stores = stores(facts);
    for (store, stored) in stores.values() {
        anchor(store, stored);
        let db = store.parent().expect("a store lies under its system");
        entities.insert(db, EntityKind::System);
    }

    let ports = ports(facts, &services, &stores);
    for port in &ports {
        if let PortKind::Provided { entry } = &port.kind {
            anchor(&port.id, entry);
        }
    }

    let state_vars = state_vars(facts, sites, &stores);
    for state_var in &state_vars {
        anchor(&state_var.id, &state_var.field);
    }

    Mechanical {
        entities: entities
            .into_iter()
            .map(|(id, kind)| Entity {
                id,
                kind,
                name: None,
            })
            .collect(),
        stores: stores
            .into_values()
            .map(|(id, stored)| Store { id, stored })
            .collect(),
        ports,
        state_vars,
        machines: Vec::new(),
        predicates: Vec::new(),
        behaviors: Vec::new(),
        moves: Vec::new(),
        anchors,
    }
}

/// The build unit a fact lies under.
pub(super) fn unit_of(fact: &Id) -> Id {
    fact.parent().expect("a fact lies under its build unit")
}

/// The system a build unit lies under.
fn system_of(unit: &Id) -> Id {
    unit.parent().expect("a build unit lies under its system")
}

/// The slug of an ID's last segment.
pub(super) fn slug_of(id: &Id) -> Slug {
    let last = id.as_str().rsplit(['/', ':']).next();
    last.and_then(slugify)
        .expect("an ID below its system ends in a slug")
}

/// The service an entry point's kind makes.
fn service_word(kind: &EntryKind) -> &'static str {
    match kind {
        EntryKind::Route { .. } => "api",
        EntryKind::Task { .. } => "worker",
        EntryKind::Schedule { .. } => "scheduler",
        EntryKind::Command { .. } => "command",
    }
}

/// The function an entry point runs, which a schedule that starts another
/// entry point with a message has none of.
#[must_use]
pub fn handler(kind: &EntryKind) -> Option<&Definition> {
    match kind {
        EntryKind::Route { handler, .. }
        | EntryKind::Task { handler, .. }
        | EntryKind::Command { handler, .. }
        | EntryKind::Schedule {
            runs: Runs::Handler(handler),
            ..
        } => Some(handler),
        EntryKind::Schedule {
            runs: Runs::Entry(_),
            ..
        } => None,
    }
}

/// The service of each entry point, by the entry's ID, with the build unit
/// it runs from: one per kind, which adds its unit's slug when two units
/// have entry points of that kind.
fn services(entries: &[Entry]) -> BTreeMap<&Id, (Id, Id)> {
    let mut units: BTreeMap<&str, BTreeSet<Id>> = BTreeMap::new();
    for entry in entries {
        let word = service_word(&entry.kind);
        units.entry(word).or_default().insert(unit_of(&entry.id));
    }
    entries
        .iter()
        .map(|entry| {
            let word = service_word(&entry.kind);
            let unit = unit_of(&entry.id);
            let name = if units[word].len() > 1 {
                format!("{word}-{}", slug_of(&unit).as_str())
            } else {
                word.to_owned()
            };
            let slug = slugify(&name).expect("a service's word is a slug");
            let service = system_of(&unit).child(Kind::Entity, &slug);
            (&entry.id, (service, unit))
        })
        .collect()
}

/// The store of each stored class, under the system `db`: named by its
/// class, then with its module, then with its unit's slug before them,
/// while two give one slug.
fn stores(facts: &Facts) -> Stores<'_> {
    let candidates = facts.stored.iter().map(|stored| {
        let class = &stored.class;
        let unit = unit_of(&stored.id);
        let qualified = format!("{}.{}", class.module, class.name);
        let names = vec![
            slugify(&class.name),
            slugify(&qualified),
            slugify(&format!("{}.{qualified}", slug_of(&unit).as_str())),
        ];
        (names, stored)
    });
    settle(candidates.collect())
        .into_iter()
        .map(|(slug, stored)| {
            let unit = unit_of(&stored.id);
            let db = slugify("db").expect("`db` is a slug");
            let store = system_of(&unit)
                .child(Kind::Entity, &db)
                .child(Kind::Store, &slug);
            ((unit, &stored.class), (store, stored.id.clone()))
        })
        .collect()
}

/// Every port: a provided port per entry point, and per service a required
/// port per thing its handlers' own effects touch and per entry point its
/// schedules start, which no effect stands for. Shortcut (spec 8.3): a
/// behavior is its handler's own flow, so a callee's effects reach no port.
fn ports(facts: &Facts, services: &BTreeMap<&Id, (Id, Id)>, stores: &Stores<'_>) -> Vec<Port> {
    let mut ports_of: BTreeMap<&Id, Vec<(Names, PortKind)>> = BTreeMap::new();
    let mut serving: BTreeMap<(Id, &Definition), BTreeSet<&Id>> = BTreeMap::new();
    for entry in &facts.entries {
        let (service, unit) = &services[&entry.id];
        let runs = handler(&entry.kind);
        if let Some(handler) = runs {
            serving
                .entry((unit.clone(), handler))
                .or_default()
                .insert(service);
        }
        let short = runs.and_then(|handler| handler.name.rsplit('.').next());
        let own = match &entry.kind {
            EntryKind::Schedule {
                name: Some(name), ..
            } => Some(name.as_str()),
            EntryKind::Route { .. }
            | EntryKind::Task { .. }
            | EntryKind::Schedule { name: None, .. }
            | EntryKind::Command { .. } => short,
        };
        let names = vec![
            own.and_then(slugify),
            runs.and_then(|handler| slugify(&format!("{}.{}", handler.module, handler.name))),
            Some(slug_of(&entry.id)),
        ];
        let kind = PortKind::Provided {
            entry: entry.id.clone(),
        };
        ports_of.entry(service).or_default().push((names, kind));
    }

    let mut required: BTreeMap<(&Id, PortOn), BTreeSet<Id>> = BTreeMap::new();
    for effect in &facts.effects {
        let unit = unit_of(&effect.id);
        let Some(services) = serving.get(&(unit.clone(), &effect.within)) else {
            continue;
        };
        let on = match &effect.on {
            Some(Touched::Store { class, .. }) => stores
                .get(&(unit, class))
                .map(|(store, _)| PortOn::Store(store.clone())),
            Some(Touched::Config(config)) => Some(PortOn::Config(config.clone())),
            Some(Touched::Entry(entry)) => Some(PortOn::Entry(entry.clone())),
            Some(Touched::Named(literal)) => Some(PortOn::Named(literal.clone())),
            None => None,
        };
        let Some(on) = on else {
            continue;
        };
        for service in services {
            let effects = required.entry((service, on.clone())).or_default();
            effects.insert(effect.id.clone());
        }
    }
    for entry in &facts.entries {
        if let EntryKind::Schedule {
            runs: Runs::Entry(started),
            ..
        } = &entry.kind
        {
            let (service, _) = &services[&entry.id];
            let on = PortOn::Entry(started.clone());
            required.entry((service, on)).or_default();
        }
    }
    for ((service, on), effects) in required {
        let mut names = vec![required_slug(&on)];
        if let PortOn::Named(_) = on {
            let first = effects
                .first()
                .expect("a named target's port has its effect");
            names.push(slugify(&format!("named-{}", slug_of(first).as_str())));
        }
        let kind = PortKind::Required { on, effects };
        ports_of.entry(service).or_default().push((names, kind));
    }

    ports_of
        .into_iter()
        .flat_map(|(service, ports)| {
            settle(ports).into_iter().map(|(slug, kind)| Port {
                id: service.child(Kind::Port, &slug),
                kind,
                name: None,
            })
        })
        .collect()
}

/// A required port's slug: the kind and slug of what it touches.
fn required_slug(on: &PortOn) -> Option<Slug> {
    let (kind, slug) = match on {
        PortOn::Store(store) => ("store", slug_of(store)),
        PortOn::Config(config) => ("config", slug_of(config)),
        PortOn::Entry(entry) => ("entry", slug_of(entry)),
        PortOn::Named(literal) => ("named", slugify(literal)?),
    };
    slugify(&format!("{kind}-{}", slug.as_str()))
}

/// A state variable per tracked field of a stored class, under its store,
/// named by its field, else by its field fact's slug. Its domain is what
/// its writes write, what the inserts into its class give it and what the
/// tests of its unit compare it with.
fn state_vars(facts: &Facts, sites: &[Site], stores: &Stores<'_>) -> Vec<StateVar> {
    let effects: BTreeMap<&Id, _> = facts
        .effects
        .iter()
        .map(|effect| (&effect.id, effect))
        .collect();
    let classes: BTreeMap<&Id, &Definition> = sites
        .iter()
        .filter_map(|site| match &site.outcome {
            Outcome::Resolved(class) => Some((&site.id, class)),
            Outcome::External(_) | Outcome::Unresolved { .. } => None,
        })
        .collect();
    let mut vars_of: BTreeMap<&Id, Vec<(Names, StateVar)>> = BTreeMap::new();
    for field in &facts.fields {
        let unit = unit_of(&field.id);
        let Some((store, _)) = stores.get(&(unit.clone(), &field.owner)) else {
            continue;
        };
        let written = field
            .writes
            .iter()
            .filter_map(|write| effects.get(write))
            .flat_map(|write| &write.values);
        let inserted = facts
            .effects
            .iter()
            .filter(|effect| unit_of(&effect.id) == unit)
            .filter_map(|effect| effect.insert.as_ref())
            .filter(|insert| classes.get(&insert.site) == Some(&&field.owner))
            .flat_map(|insert| &insert.values)
            .filter(|given| given.field == field.name)
            .map(|given| &given.value);
        let tests = facts.obligations.iter().map(|ob| (&ob.id, &ob.compares));
        let filters = facts.effects.iter().flat_map(|effect| {
            let filters = effect.filters.iter();
            filters.map(|filter| (&effect.id, &filter.compares))
        });
        let compared = tests
            .chain(filters)
            .filter(|(fact, _)| unit_of(fact) == unit)
            .filter_map(|(_, compares)| compares.as_ref())
            .filter(|compares| {
                compares.store.class == field.owner && compares.store.field == field.name
            })
            .flat_map(|compares| &compares.values);
        let domain: BTreeSet<Written> = written.chain(inserted).chain(compared).cloned().collect();
        let state_var = StateVar {
            id: store.clone(),
            field: field.id.clone(),
            domain,
            name: None,
        };
        let names = vec![slugify(&field.name), Some(slug_of(&field.id))];
        vars_of.entry(store).or_default().push((names, state_var));
    }
    vars_of
        .into_iter()
        .flat_map(|(store, state_vars)| {
            settle(state_vars)
                .into_iter()
                .map(|(slug, state_var)| StateVar {
                    id: store.child(Kind::StateVar, &slug),
                    ..state_var
                })
        })
        .collect()
}

/// Gives each record of one parent the first of its names whose slug no
/// other record takes: while two take one slug, each of them that has a
/// later name moves on to it. A record left with a slug another takes, or
/// with no name that gives a slug, is not written, as no two facts with one
/// ID are (spec 6.5).
fn settle<T>(records: Vec<(Names, T)>) -> Vec<(Slug, T)> {
    let mut trying: Vec<(Vec<Slug>, usize, T)> = records
        .into_iter()
        .map(|(names, record)| (names.into_iter().flatten().collect::<Vec<_>>(), 0, record))
        .filter(|(slugs, _, _)| !slugs.is_empty())
        .collect();
    let taken = |trying: &[(Vec<Slug>, usize, T)]| {
        let mut count: BTreeMap<String, usize> = BTreeMap::new();
        for (slugs, at, _) in trying {
            *count.entry(slugs[*at].as_str().to_owned()).or_default() += 1;
        }
        trying
            .iter()
            .map(|(slugs, at, _)| count[slugs[*at].as_str()] > 1)
            .collect::<Vec<bool>>()
    };
    loop {
        let shared = taken(&trying);
        let mut moved = false;
        for ((slugs, at, _), shared) in trying.iter_mut().zip(shared) {
            if shared && *at + 1 < slugs.len() {
                *at += 1;
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }
    let shared = taken(&trying);
    trying
        .into_iter()
        .zip(shared)
        .filter(|(_, shared)| !shared)
        .map(|((mut slugs, at, record), _)| (slugs.swap_remove(at), record))
        .collect()
}

#[cfg(test)]
mod tests;
