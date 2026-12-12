//! The ladder of levels `mentalc build` cut the model into, and the class
//! at each level each step of a trace belongs to.

use std::collections::{BTreeMap, BTreeSet};

use mental_model::{
    Behavior, ClassOn, Id, LevelKind, Move, StepClass, activation_order, can_become,
};

use crate::load::Program;
use crate::step::{Choice, Env, MessageId, Sender};
use crate::trace::{Event, Step};

/// The levels of a model, as [`project`] reads them.
#[derive(Debug, Default)]
pub(crate) struct Ladder {
    /// The kinds of the levels the model has.
    pub(crate) kinds: BTreeSet<LevelKind>,
    /// The step classes of the outcome, goal and activation levels.
    pub(crate) classes: Vec<StepClass>,
    /// Each provided port's behavior and its moves, by the port.
    pub(crate) flows: BTreeMap<Id, (Behavior, Vec<Move>)>,
    /// The moves of the move level's support list, which no activation
    /// class holds.
    pub(crate) support: BTreeSet<Id>,
}

/// The class a step belongs to at one level.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Tag {
    Class(Id),
    /// An instance still open when the trace ends: the classes it can
    /// still become.
    Open(BTreeSet<Id>),
    /// No class fits.
    NotShown,
}

/// A step's tags: `None` at a level the model lacks; at the move level,
/// the moves it can belong to, none when no move holds it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Tags {
    pub(crate) outcome: Option<Tag>,
    pub(crate) goal: Option<Tag>,
    pub(crate) activation: Option<Tag>,
    pub(crate) moves: BTreeSet<Id>,
}

/// The tags of each of `steps`, a run of `program`, in order.
///
/// A step joins the move instance of its activation that closes next
/// among the moves whose nodes hold it, or all of them when the trace
/// ends first. An activation is classed by the moves it closed, in their
/// [`activation_order`], and while open by the classes it can still
/// become. An activation joins the goal instance of the actor's request
/// at the root of its `Sender` chain, classed by the actor and its port;
/// a goal instance is tagged with the outcome classes over its goal class
/// until a commit writes the rest state of one.
pub(crate) fn project(program: &Program, steps: &[Step]) -> Vec<Tags> {
    let ladder = &program.ladder;
    let mut tags = vec![Tags::default(); steps.len()];
    if ladder.kinds.is_empty() {
        return tags;
    }
    let mut activations: BTreeMap<_, Vec<usize>> = BTreeMap::new();
    for (index, step) in steps.iter().enumerate() {
        if let Some(activation) = &step.activation {
            activations.entry(activation).or_default().push(index);
        }
    }
    for (activation, indices) in activations {
        let (behavior, moves) = (ladder.flows.get(&activation.port))
            .expect("load gives the ladder the behavior of each port an activation runs");
        let at = |index: usize| steps[index].node.as_ref();
        let mut closed: Vec<&Move> = Vec::new();
        for (turn, &index) in indices.iter().enumerate() {
            let Some(node) = at(index) else {
                continue;
            };
            let holding: Vec<&Move> = (moves.iter())
                .filter(|step| step.nodes.contains(node))
                .collect();
            let closes_next = (holding.iter())
                .filter_map(|&step| {
                    let mut ahead = indices[turn..].iter();
                    let turns = ahead.position(|&later| at(later) == Some(&step.closes))?;
                    Some((turns, step))
                })
                .min_by_key(|(turns, _)| *turns);
            tags[index].moves = match closes_next {
                Some((_, step)) => BTreeSet::from([step.id.clone()]),
                None => holding.iter().map(|step| step.id.clone()).collect(),
            };
            let closing = (moves.iter())
                .find(|step| step.closes == *node && !ladder.support.contains(&step.id));
            if let Some(step) = closing
                && !closed.contains(&step)
            {
                closed.push(step);
            }
        }
        if !ladder.kinds.contains(&LevelKind::Activation) {
            continue;
        }
        let closed = activation_order(behavior, closed);
        let classes = (ladder.classes.iter()).filter(
            |class| matches!(&class.on, ClassOn::Activation { port } if *port == activation.port),
        );
        let ended = (indices.iter()).any(|&index| {
            (steps[index].events.iter()).any(|event| matches!(event, Event::End { .. }))
        });
        let tag = if ended {
            let ids = closed.iter().map(|step| &step.id);
            (classes
                .clone()
                .find(|class| class.children.iter().eq(ids.clone())))
            .map_or(Tag::NotShown, |class| Tag::Class(class.id.clone()))
        } else {
            let last = *indices.last().expect("an activation has a step");
            let stands_at = steps[last].stands_at.as_ref();
            let moves_of = |class: &StepClass| -> Vec<&Move> {
                (class.children.iter())
                    .map(|child| {
                        (moves.iter().find(|step| step.id == *child)).expect(
                            "load checked each child of an activation class is a move of its port",
                        )
                    })
                    .collect()
            };
            let open: BTreeSet<Id> = classes
                .filter(|class| can_become(behavior, stands_at, &closed, &moves_of(class)))
                .map(|class| class.id.clone())
                .collect();
            if open.is_empty() {
                Tag::NotShown
            } else {
                Tag::Open(open)
            }
        };
        for index in indices {
            tags[index].activation = Some(tag.clone());
        }
    }
    for (index, step) in steps.iter().enumerate() {
        if step.activation.is_none() && ladder.kinds.contains(&LevelKind::Activation) {
            tags[index].activation = Some(Tag::NotShown);
        }
    }
    goals(ladder, steps, &mut tags);
    tags
}

/// Tags each of `steps` with its goal instance's goal and outcome classes.
fn goals(ladder: &Ladder, steps: &[Step], tags: &mut [Tags]) {
    let mut reached: BTreeMap<(&Id, &Id, u32), Id> = BTreeMap::new();
    for (index, step) in steps.iter().enumerate() {
        let message = match &step.choice {
            Choice::Env(Env::Redeliver(message)) => message,
            _ => {
                &(step.activation.as_ref())
                    .expect("a step other than a redelivery steps an activation")
                    .message
            }
        };
        let (actor, port, occurrence) = root(message);
        let goal = (ladder.classes.iter()).find(|class| {
            matches!(&class.on, ClassOn::Goal { actor: of, port: on } if of == actor && on == port)
        });
        if ladder.kinds.contains(&LevelKind::Goal) {
            tags[index].goal = Some(goal.map_or(Tag::NotShown, |goal| Tag::Class(goal.id.clone())));
        }
        if !ladder.kinds.contains(&LevelKind::Outcome) {
            continue;
        }
        let outcomes: Vec<&StepClass> = (ladder.classes.iter())
            .filter(|class| goal.is_some_and(|goal| class.children.contains(&goal.id)))
            .collect();
        let instance = (actor, port, occurrence);
        let rest = (step.events.iter())
            .filter_map(|event| match event {
                Event::Commit { changes, .. } => Some(changes),
                _ => None,
            })
            .flatten()
            .find_map(|(var, _, to)| {
                (outcomes.iter()).find(|class| {
                    matches!(&class.on, ClassOn::Outcome { var: of, state } if of == var && Some(state) == to.as_ref())
                })
            });
        if let Some(outcome) = rest {
            reached
                .entry(instance)
                .or_insert_with(|| outcome.id.clone());
        }
        tags[index].outcome = Some(match reached.get(&instance) {
            Some(outcome) => Tag::Class(outcome.clone()),
            None if outcomes.is_empty() => Tag::NotShown,
            None => Tag::Open(outcomes.iter().map(|class| class.id.clone()).collect()),
        });
    }
}

/// The actor, the port it drives and the how-manyth such request it is, at
/// the root of the `Sender` chain of `message`.
fn root(message: &MessageId) -> (&Id, &Id, u32) {
    match &message.from {
        Sender::Actor(actor) => (actor, &message.node, message.occurrence),
        Sender::Activation(activation) => root(&activation.message),
    }
}

#[cfg(test)]
mod tests;
