//! Stage 6: the ladder of levels (spec 11). An activation class is a
//! provided port and the moves one path of its behavior closes, in
//! [`activation_order`]; the move level's classes are stage 3's moves.
//! Pure, like stage 5, whose records it reads.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};

use mental_extract::{Facts, Mechanical, handler};
use mental_model::{
    Behavior, ClassOn, Code, Diagnostic, Id, Kind, Level, LevelKind, Location, Move, PortKind,
    StepClass, activation_order, move_changes, slugify,
};

use crate::stage4::own_slug;
use crate::stage5::Linked;

/// The most activation classes one port may have.
const CAP: usize = 64;

/// The levels and the step classes above the move level.
pub(crate) struct Ladder {
    pub(crate) levels: Vec<Level>,
    pub(crate) classes: Vec<StepClass>,
}

/// The activation and move levels of the system `system` and the
/// activation classes of each behavior of `derived`, or an error
/// `levels-too-many-classes` for each port with more than 64 and
/// `levels-class-id-taken` for each class whose ID another took.
///
/// # Panics
///
/// When a move whose closing node a path reaches is in no activation
/// class: every node of a behavior has a path to its way out, as extract
/// keeps one, so every node a path reaches lies on a whole path.
pub(crate) fn derive(
    system: &Id,
    derived: &Mechanical,
    facts: &Facts,
    _linked: &Linked,
) -> Result<Ladder, Vec<Diagnostic>> {
    let level = |kind: &str| {
        system.child(
            Kind::Level,
            &slugify(kind).expect("a level's kind is a slug"),
        )
    };
    let activation = level("activation");
    let closing: BTreeMap<&Id, &Move> = (derived.moves.iter())
        .map(|step| (&step.closes, step))
        .collect();
    let mut classes = Classes::default();
    let mut errors = Vec::new();
    let mut reached = BTreeSet::new();
    for behavior in &derived.behaviors {
        let (sequences, nodes) = sequences(behavior, &closing);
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
            errors.extend(classes.add(class, origin, &at).err());
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let classes: Vec<StepClass> = (classes.made.into_values())
        .map(|(class, _)| class)
        .collect();
    let held: BTreeSet<&Id> = classes.iter().flat_map(|class| &class.children).collect();
    assert!(
        (derived.moves.iter())
            .filter(|step| reached.contains(&step.closes))
            .all(|step| held.contains(&step.id)),
        "coverage: every move whose closing node a path reaches is in an activation class"
    );
    let levels = vec![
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
            support: BTreeSet::new(),
        },
    ];
    Ok(Ladder { levels, classes })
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
