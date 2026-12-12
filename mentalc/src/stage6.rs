//! Stage 6: the ladder of levels (spec 11). An activation class is a
//! provided port and the moves one path of its behavior closes, in
//! [`activation_order`]; a goal class is an actor and a port it drives; an
//! outcome class is a subject and one of its rest states; the move level's
//! classes are stage 3's moves, and its support those outside the cone of
//! influence of every subject. Pure, like stage 5, whose records it reads.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};

use mental_extract::{Facts, Mechanical, handler};
use mental_model::{
    Behavior, ClassOn, Code, Diagnostic, Entity, EntityKind, Id, Kind, Level, LevelKind, Location,
    Move, PortKind, PortOn, StandsFor, StepClass, TransitionFrom, Written, activation_order,
    move_changes, slugify,
};
use serde::Serialize;

use crate::stage4::own_slug;
use crate::stage5::Linked;

/// The most activation classes one port may have.
const CAP: usize = 64;

/// The levels, the step classes above the move level, the default split
/// into components, and the warning `levels-no-subject` when there is no
/// subject.
pub struct Ladder {
    pub levels: Vec<Level>,
    pub classes: Vec<StepClass>,
    /// One component per module that holds a flow or a stored class,
    /// which stage 4's group task merges and names.
    pub components: Vec<Component>,
    pub warnings: Vec<Diagnostic>,
}

/// A component of the default split, unnamed.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Component {
    pub id: Id,
    pub unit: Id,
    pub modules: BTreeSet<String>,
}

impl Component {
    /// The component as `entity.jsonl` holds it, unnamed.
    #[must_use]
    pub fn entity(&self) -> Entity {
        Entity {
            id: self.id.clone(),
            kind: EntityKind::Component {
                unit: self.unit.clone(),
                modules: self.modules.clone(),
            },
            name: None,
        }
    }
}

/// The ladder of the system `system`: the activation classes of each
/// behavior of `derived` and, when a state variable has a machine, the
/// goal and outcome classes and the move level's support; or an error
/// `levels-too-many-classes` for each port with more than 64 activation
/// classes and `levels-class-id-taken` for each class or component
/// whose ID another took.
///
/// # Panics
///
/// When a move whose closing node a path reaches is neither support nor in
/// an activation class: every node of a behavior has a path to its way
/// out, as extract keeps one, so every node a path reaches lies on a whole
/// path.
pub(crate) fn derive(
    system: &Id,
    derived: &Mechanical,
    facts: &Facts,
    linked: &Linked,
) -> Result<Ladder, Vec<Diagnostic>> {
    let level = |kind: &str| {
        system.child(
            Kind::Level,
            &slugify(kind).expect("a level's kind is a slug"),
        )
    };
    let activation = level("activation");
    let subjects: BTreeSet<Id> = (derived.machines.iter())
        .map(|machine| (machine.id.parent()).expect("a machine lies under its variable"))
        .collect();
    let sends = sends(derived, linked);
    let support = if subjects.is_empty() {
        BTreeSet::new()
    } else {
        support(&subjects, derived, facts, &sends)
    };
    let closing: BTreeMap<&Id, &Move> = (derived.moves.iter())
        .filter(|step| !support.contains(&step.id))
        .map(|step| (&step.closes, step))
        .collect();
    let (made, mut errors, reached) = activations(&activation, derived, facts, &closing);
    let mut classes = Classes::default();
    for (class, origin, at) in made {
        errors.extend(classes.add(class, origin, &at).err());
    }
    let mut levels = vec![
        Level {
            id: activation,
            kind: LevelKind::Activation,
            charter: None,
            support: BTreeSet::new(),
        },
        Level {
            id: level("move"),
            kind: LevelKind::Move,
            charter: None,
            support: support.iter().map(|&step| step.clone()).collect(),
        },
    ];
    let mut warnings = Vec::new();
    if subjects.is_empty() {
        warnings.push(Diagnostic {
            id: None,
            code: Code::LevelsNoSubject,
            at: None,
            message: "no state variable has a lifecycle machine, so the model has no goal or \
                      outcome level: goals and outcomes need a status field with an enum, such \
                      as `status = Column(Enum(JobStatus))`, that the code tests and writes; add \
                      one, or go on with the activation and move levels"
                .to_owned(),
        });
    } else {
        let activations: Vec<&StepClass> =
            (classes.made.values()).map(|(class, _)| class).collect();
        let goals = goals(&level("goal"), derived, linked, &sends, &activations);
        let goal_classes: Vec<&StepClass> = goals.iter().map(|(class, ..)| class).collect();
        let outcomes = outcomes(&level("outcome"), derived, linked, &goal_classes);
        for (class, origin, at) in goals.into_iter().chain(outcomes) {
            errors.extend(classes.add(class, origin, &at).err());
        }
        levels.extend([
            Level {
                id: level("goal"),
                kind: LevelKind::Goal,
                charter: None,
                support: BTreeSet::new(),
            },
            Level {
                id: level("outcome"),
                kind: LevelKind::Outcome,
                charter: None,
                support: BTreeSet::new(),
            },
        ]);
    }
    let (components, taken) = default_split(system, facts);
    errors.extend(taken);
    if !errors.is_empty() {
        return Err(errors);
    }
    let classes: Vec<StepClass> = (classes.made.into_values())
        .map(|(class, _)| class)
        .collect();
    let held: BTreeSet<&Id> = (classes.iter()).flat_map(|class| &class.children).collect();
    assert!(
        (derived.moves.iter())
            .filter(|step| reached.contains(&step.closes))
            .all(|step| held.contains(&step.id) || support.contains(&step.id)),
        "coverage: every move whose closing node a path reaches is in an activation class or is \
         support"
    );
    Ok(Ladder {
        levels,
        classes,
        components,
        warnings,
    })
}

/// The default split of `system`: a component for each module of `facts`
/// that holds a flow or a stored class, under the build unit of its facts.
/// Its ID is the module's slug, or the slug of the unit's slug before the
/// module's name when that name has no ASCII letter; when another unit
/// gives that slug too, the unit's slug goes before it. Components of one
/// unit that take one ID merge, and an ID two units' components take is
/// the error `levels-class-id-taken`.
fn default_split(system: &Id, facts: &Facts) -> (Vec<Component>, Vec<Diagnostic>) {
    let held = (facts.flows.iter().map(|flow| (&flow.id, &flow.within))).chain(
        facts
            .stored
            .iter()
            .map(|stored| (&stored.id, &stored.class)),
    );
    let mut by_slug: BTreeMap<(Id, Id), BTreeSet<String>> = BTreeMap::new();
    for (fact, definition) in held {
        let unit = (fact.parent()).expect("a flow or stored fact lies under its build unit");
        let module = &definition.module;
        let slug = (slugify(module))
            .or_else(|| slugify(&format!("{}.{module}", own_slug(&unit))))
            .expect("a build unit's slug is a slug");
        let id = system.child(Kind::Component, &slug);
        by_slug
            .entry((id, unit))
            .or_default()
            .insert(module.clone());
    }
    let mut units: BTreeMap<&Id, usize> = BTreeMap::new();
    for (id, _) in by_slug.keys() {
        *units.entry(id).or_default() += 1;
    }
    let mut split: BTreeMap<Id, BTreeMap<&Id, BTreeSet<String>>> = BTreeMap::new();
    for ((id, unit), modules) in &by_slug {
        let id = if units[id] > 1 {
            let slug = format!("{}.{}", own_slug(unit), own_slug(id));
            let slug = slugify(&slug).expect("two slugs joined give a slug");
            system.child(Kind::Component, &slug)
        } else {
            id.clone()
        };
        let merged = split.entry(id).or_default().entry(unit).or_default();
        merged.extend(modules.iter().cloned());
    }
    let (mut components, mut taken) = (Vec::new(), Vec::new());
    for (id, units) in split {
        if units.len() > 1 {
            let each: Vec<String> = (units.iter())
                .map(|(unit, modules)| {
                    let modules: Vec<&str> = modules.iter().map(String::as_str).collect();
                    format!("{unit} ({})", modules.join(", "))
                })
                .collect();
            taken.push(Diagnostic {
                message: format!(
                    "the components of {} take one ID, {id}; rename a module or raise an issue",
                    each.join(" and ")
                ),
                id: Some(id),
                code: Code::LevelsClassIdTaken,
                at: None,
            });
        } else {
            let (unit, modules) = (units.into_iter().next()).expect("a split ID has a unit");
            components.push(Component {
                id,
                unit: unit.clone(),
                modules,
            });
        }
    }
    (components, taken)
}

/// A step class stage 6 makes, what a message calls it, and where its code
/// stands.
type Made = (StepClass, String, Location);

/// The activation classes under `activation` of each behavior of
/// `derived`, the error `levels-too-many-classes` for each port with more
/// than [`CAP`], and the nodes the paths of the behaviors reach. `closing`
/// gives the move each closing node closes.
fn activations<'a>(
    activation: &Id,
    derived: &'a Mechanical,
    facts: &Facts,
    closing: &BTreeMap<&Id, &Move>,
) -> (Vec<Made>, Vec<Diagnostic>, BTreeSet<&'a Id>) {
    let mut made = Vec::new();
    let mut errors = Vec::new();
    let mut reached = BTreeSet::new();
    for behavior in &derived.behaviors {
        let (sequences, nodes) = sequences(behavior, closing);
        reached.extend(nodes);
        let (at, runs) = runs(behavior, derived, facts);
        if sequences.len() > CAP {
            errors.push(Diagnostic {
                id: Some(behavior.port.clone()),
                code: Code::LevelsTooManyClasses,
                at: Some(at.clone()),
                message: format!(
                    "the port {} of {runs} has at least {} activation classes, more than the cap \
                     of {CAP}, as its paths close that many sequences of moves; split the \
                     function or raise an issue",
                    behavior.port,
                    sequences.len()
                ),
            });
            continue;
        }
        let entity = (behavior.port.parent()).expect("a port lies under its entity");
        let entity = own_slug(&entity);
        let port = own_slug(&behavior.port);
        for sequence in sequences {
            let moves: Vec<&str> = (sequence.iter()).map(|step| own_slug(&step.id)).collect();
            let (slug, closes) = if moves.is_empty() {
                ("none".to_owned(), "no move".to_owned())
            } else {
                (moves.join("-"), moves.join(", "))
            };
            let slug = slugify(&format!("{entity}-{port}-{slug}"))
                .expect("slugs joined by `-` make a slug");
            let class = StepClass {
                id: activation.child(Kind::StepClass, &slug),
                on: ClassOn::Activation {
                    port: behavior.port.clone(),
                },
                children: sequence.iter().map(|step| step.id.clone()).collect(),
                changes: (sequence.iter())
                    .flat_map(|step| move_changes(&step.nodes, behavior, &derived.machines))
                    .collect(),
                name: None,
            };
            let origin = format!(
                "the activation class of the port {} of {runs} closing {closes}",
                behavior.port
            );
            made.push((class, origin, at.clone()));
        }
    }
    (made, errors, reached)
}

/// The place of the record `id` of `derived`.
///
/// # Panics
///
/// If `id` has no anchor: stage 3 anchors each provided port and state
/// variable.
fn anchored(derived: &Mechanical, id: &Id) -> Location {
    let anchor = (derived.anchors.iter())
        .find(|anchor| &anchor.id == id)
        .expect("stage 3 anchors each provided port and state variable");
    Location {
        path: anchor.path.clone(),
        lines: anchor.lines,
    }
}

/// The provided ports each behavior of `derived` sends to, by the port it
/// runs on: the ends of the wires of `linked` from the required ports of
/// its entity that its nodes use, by an effect or by the entry point a
/// schedule starts.
fn sends<'a>(derived: &'a Mechanical, linked: &'a Linked) -> BTreeMap<&'a Id, BTreeSet<&'a Id>> {
    let mut sends: BTreeMap<&Id, BTreeSet<&Id>> = BTreeMap::new();
    for behavior in &derived.behaviors {
        let entity = behavior.port.parent();
        let sends_through = |kind: &PortKind| match kind {
            PortKind::Required { on, effects } => {
                (behavior.nodes.iter()).any(|node| match &node.stands_for {
                    StandsFor::Effect(effect) => effects.contains(effect),
                    StandsFor::Starts(entry) => matches!(on, PortOn::Entry(to) if to == entry),
                    StandsFor::Site(_) | StandsFor::Obligation(_) => false,
                })
            }
            PortKind::Provided { .. } => false,
        };
        let used: BTreeSet<&Id> = (derived.ports.iter())
            .filter(|port| port.id.parent() == entity && sends_through(&port.kind))
            .map(|port| &port.id)
            .collect();
        let to = (linked.wires.iter())
            .filter(|wire| used.contains(&wire.from))
            .map(|wire| &wire.to);
        sends.entry(&behavior.port).or_default().extend(to);
    }
    sends
}

/// The moves of `derived` that write nothing in the cone of influence of
/// `subjects`, by their writes or the transitions they make: the least set
/// of state variables that holds each subject and each variable a behavior
/// tests when it writes one of the set, or sends, through `sends`, to a
/// behavior that does.
fn support<'a>(
    subjects: &BTreeSet<Id>,
    derived: &'a Mechanical,
    facts: &Facts,
    sends: &BTreeMap<&Id, BTreeSet<&Id>>,
) -> BTreeSet<&'a Id> {
    let writes: BTreeMap<&Id, BTreeSet<Id>> = (derived.behaviors.iter())
        .flat_map(|behavior| {
            (derived.moves.iter())
                .filter(|step| step.id.parent().as_ref() == Some(&behavior.id))
                .map(|step| {
                    let changed = move_changes(&step.nodes, behavior, &derived.machines)
                        .into_iter()
                        .map(|change| change.var);
                    (
                        &step.id,
                        step.writes.iter().cloned().chain(changed).collect(),
                    )
                })
        })
        .collect();
    let mut cone: BTreeSet<&Id> = subjects.iter().collect();
    let mut influencing: BTreeSet<&Id> = BTreeSet::new();
    let mut grew = true;
    while grew {
        grew = false;
        for behavior in &derived.behaviors {
            let influences = (writes.iter())
                .filter(|(step, _)| step.parent().as_ref() == Some(&behavior.id))
                .flat_map(|(_, vars)| vars)
                .any(|var| cone.contains(var))
                || sends[&behavior.port]
                    .iter()
                    .any(|port| influencing.contains(port));
            if influences && influencing.insert(&behavior.port) {
                cone.extend(tested(behavior, derived, facts));
                grew = true;
            }
        }
    }
    (writes.into_iter())
        .filter(|(_, vars)| !vars.iter().any(|var| cone.contains(var)))
        .map(|(step, _)| step)
        .collect()
}

/// The state variables of `derived` whose fields `facts` says an effect or
/// a condition of `behavior` tests.
///
/// # Panics
///
/// If a state variable's field is not in `facts`: stage 3 derives each
/// from a field.
fn tested<'a>(behavior: &Behavior, derived: &'a Mechanical, facts: &Facts) -> Vec<&'a Id> {
    let stood: BTreeSet<&Id> = (behavior.nodes.iter())
        .filter_map(|node| match &node.stands_for {
            StandsFor::Effect(id) | StandsFor::Obligation(id) => Some(id),
            StandsFor::Site(_) | StandsFor::Starts(_) => None,
        })
        .collect();
    (derived.state_vars.iter())
        .filter(|var| {
            let field = (facts.fields.iter())
                .find(|field| field.id == var.field)
                .expect("stage 3 derives each state variable from a field");
            field.tests.iter().any(|test| stood.contains(test))
        })
        .map(|var| &var.id)
        .collect()
}

/// The goal classes under `goal`: one for each actor of `linked` and port
/// it drives, holding the classes of `activations` of the ports that port
/// reaches through `sends`, its own included, with the changes they may
/// make.
fn goals(
    goal: &Id,
    derived: &Mechanical,
    linked: &Linked,
    sends: &BTreeMap<&Id, BTreeSet<&Id>>,
    activations: &[&StepClass],
) -> Vec<Made> {
    let mut goals = Vec::new();
    for (actor, port) in drives(linked) {
        let mut reached = BTreeSet::from([port]);
        let mut todo = vec![port];
        while let Some(at) = todo.pop() {
            for &next in sends.get(at).into_iter().flatten() {
                if reached.insert(next) {
                    todo.push(next);
                }
            }
        }
        let held: Vec<&&StepClass> = (activations.iter())
            .filter(
                |class| matches!(&class.on, ClassOn::Activation { port } if reached.contains(port)),
            )
            .collect();
        let entity = (port.parent()).expect("a port lies under its entity");
        let slug = format!(
            "{}-{}-{}",
            own_slug(actor),
            own_slug(&entity),
            own_slug(port)
        );
        let class = StepClass {
            id: goal.child(
                Kind::StepClass,
                &slugify(&slug).expect("slugs joined by `-` make a slug"),
            ),
            on: ClassOn::Goal {
                actor: actor.clone(),
                port: port.clone(),
            },
            children: held.iter().map(|class| class.id.clone()).collect(),
            changes: (held.iter())
                .flat_map(|class| class.changes.iter().cloned())
                .collect(),
            name: None,
        };
        let origin = format!("the goal class of the actor {actor} driving the port {port}");
        goals.push((class, origin, anchored(derived, port)));
    }
    goals
}

/// The outcome classes under `outcome`: one for each subject of `derived`
/// and rest state, a state its machine enters that only behaviors of ports
/// an actor of `linked` drives leave, holding the classes of `goals` whose
/// changes enter it, with their changes.
fn outcomes(
    outcome: &Id,
    derived: &Mechanical,
    linked: &Linked,
    goals: &[&StepClass],
) -> Vec<Made> {
    let driven: BTreeSet<&Id> = drives(linked).map(|(_, port)| port).collect();
    let mut outcomes = Vec::new();
    for machine in &derived.machines {
        let var = (machine.id.parent()).expect("a machine lies under its variable");
        let states: BTreeSet<&Written> = (machine.transitions.iter())
            .filter_map(|transition| transition.to.as_ref())
            .collect();
        for state in states {
            let leaves = (machine.transitions.iter()).filter(|transition| {
                transition.to.as_ref() != Some(state)
                    && match &transition.from {
                        TransitionFrom::Value(from) => from == state,
                        TransitionFrom::Any => true,
                        TransitionFrom::None => false,
                    }
            });
            let rest = leaves
                .flat_map(|transition| makers(derived, &transition.by))
                .all(|port| driven.contains(port));
            if !rest {
                continue;
            }
            let held: Vec<&&StepClass> = (goals.iter())
                .filter(|class| {
                    (class.changes.iter())
                        .any(|change| change.var == var && change.to.as_ref() == Some(state))
                })
                .collect();
            let value = match state {
                Written::Member(member) => {
                    (member.name.rsplit('.').next()).expect("a split yields a part")
                }
                Written::Literal(literal) => literal,
            };
            let store = (var.parent()).expect("a variable lies under its store");
            let slug = format!("{}-{}-{value}", own_slug(&store), own_slug(&var));
            let class = StepClass {
                id: outcome.child(
                    Kind::StepClass,
                    &slugify(&slug).expect("a store's slug starts the slug"),
                ),
                on: ClassOn::Outcome {
                    var: var.clone(),
                    state: state.clone(),
                },
                children: held.iter().map(|class| class.id.clone()).collect(),
                changes: (held.iter())
                    .flat_map(|class| class.changes.iter().cloned())
                    .collect(),
                name: None,
            };
            let origin = format!("the outcome class of the variable {var} in the state {value}");
            outcomes.push((class, origin, anchored(derived, &var)));
        }
    }
    outcomes
}

/// Each actor of `linked` with each port it drives.
///
/// # Panics
///
/// If an entity of `linked.actors` is no actor: stage 5 makes only actors.
fn drives(linked: &Linked) -> impl Iterator<Item = (&Id, &Id)> {
    (linked.actors.iter()).flat_map(|actor| {
        let EntityKind::Actor { drives } = &actor.kind else {
            panic!("stage 5 makes only actors");
        };
        drives.iter().map(|port| (&actor.id, port))
    })
}

/// The ports whose behaviors in `derived` make the effect `effect`.
fn makers<'a>(derived: &'a Mechanical, effect: &'a Id) -> impl Iterator<Item = &'a Id> {
    (derived.behaviors.iter())
        .filter(move |behavior| {
            (behavior.nodes.iter())
                .any(|node| matches!(&node.stands_for, StandsFor::Effect(made) if made == effect))
        })
        .map(|behavior| &behavior.port)
}

/// The step classes stage 6 made, by ID, each with what a message calls
/// it.
#[derive(Default)]
struct Classes {
    made: BTreeMap<Id, (StepClass, String)>,
}

impl Classes {
    /// Adds `class`, which a message calls `origin`; or, when a class made
    /// before took its ID, gives the error `levels-class-id-taken` at `at`.
    fn add(&mut self, class: StepClass, origin: String, at: &Location) -> Result<(), Diagnostic> {
        match self.made.entry(class.id.clone()) {
            Entry::Vacant(free) => {
                free.insert((class, origin));
                Ok(())
            }
            Entry::Occupied(taken) => Err(Diagnostic {
                id: Some(class.id.clone()),
                code: Code::LevelsClassIdTaken,
                at: Some(at.clone()),
                message: format!(
                    "two step classes take the ID {}: {}, and {origin}; rename one of the \
                     functions or raise an issue",
                    class.id,
                    taken.get().1
                ),
            }),
        }
    }
}

/// Where the code of `behavior` stands, and what a message calls it: the
/// function it runs, "`generate_report` in src/app/tasks.py", or "a
/// schedule in src/app/tasks.py" when a schedule starts another entry
/// point.
///
/// # Panics
///
/// If `behavior` has no anchor, or no entry of `facts` provides its port:
/// stage 3 anchors each behavior, on the port of an entry point.
fn runs(behavior: &Behavior, derived: &Mechanical, facts: &Facts) -> (Location, String) {
    let anchor = (derived.anchors.iter())
        .find(|anchor| anchor.id == behavior.id)
        .expect("stage 3 anchors each behavior");
    let entry = (derived.ports.iter())
        .find_map(|port| match &port.kind {
            PortKind::Provided { entry } if port.id == behavior.port => Some(entry),
            PortKind::Provided { .. } | PortKind::Required { .. } => None,
        })
        .and_then(|entry| facts.entries.iter().find(|fact| &fact.id == entry))
        .expect("a behavior runs on the port of an entry point");
    let runs = match handler(&entry.kind) {
        Some(function) => {
            let name = (function.name.rsplit('.').next()).expect("a split yields a part");
            format!("`{name}` in {}", anchor.path)
        }
        None => format!("a schedule in {}", anchor.path),
    };
    let at = Location {
        path: anchor.path.clone(),
        lines: anchor.lines,
    };
    (at, runs)
}

/// The sequences of moves the paths of `behavior` close, each in the
/// [`activation_order`] of its first closes, and the nodes those paths
/// reach; or, once more than [`CAP`] sequences are found, the first
/// `CAP + 1` of them. `closing` gives the move each closing node closes.
fn sequences<'a, 'b>(
    behavior: &'b Behavior,
    closing: &BTreeMap<&Id, &'a Move>,
) -> (BTreeSet<Vec<&'a Move>>, BTreeSet<&'b Id>) {
    let mut next: BTreeMap<Option<&Id>, Vec<Option<&Id>>> = BTreeMap::new();
    for edge in &behavior.edges {
        next.entry(edge.from.as_ref())
            .or_default()
            .push(edge.to.as_ref());
    }
    let mut sequences = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut stack: Vec<(Option<&Id>, Vec<&Move>)> = vec![(None, Vec::new())];
    while let Some((at, closed)) = stack.pop() {
        for &to in next.get(&at).into_iter().flatten() {
            let Some(node) = to else {
                sequences.insert(closed.clone());
                if sequences.len() > CAP {
                    return (sequences, BTreeSet::new());
                }
                continue;
            };
            let mut closed = closed.clone();
            if let Some(&step) = closing.get(node)
                && !closed.contains(&step)
            {
                closed.push(step);
                closed = activation_order(behavior, closed);
            }
            if seen.insert((node, closed.clone())) {
                stack.push((Some(node), closed));
            }
        }
    }
    (sequences, seen.into_iter().map(|(node, _)| node).collect())
}

#[cfg(test)]
mod tests;
