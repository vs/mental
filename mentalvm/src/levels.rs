//! The ladder of levels `mentalc build` cut the model into, and the class
//! at each level each step of a trace belongs to.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::ops::Bound;

use mental_model::{
    Behavior, Change, ClassOn, Id, LevelKind, Move, StandsFor, StepClass, TransitionFrom, Written,
    activation_order, can_become,
};

use crate::load::{LEVEL, LoadError, Program, REBUILD};
use crate::search::{Bounds, Mode, walk};
use crate::step::{ActivationId, Cap, Choice, Env, MessageId, Outcome, Sender, allows};
use crate::trace::{Because, Event, Short, Step, causes, cited, from, slug, tagged, value};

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
    /// Each move's changes, by its ID.
    pub(crate) move_changes: BTreeMap<Id, BTreeSet<Change>>,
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

impl Tags {
    /// The classes at `level` a step with these tags can belong to: its
    /// class, the classes its open instance can still become, or its moves;
    /// none where no class fits.
    fn classes(&self, level: LevelKind) -> BTreeSet<Id> {
        let tag = match level {
            LevelKind::Outcome => &self.outcome,
            LevelKind::Goal => &self.goal,
            LevelKind::Activation => &self.activation,
            LevelKind::Move => return self.moves.clone(),
        };
        match tag
            .as_ref()
            .expect("project tags each step at each level the model has")
        {
            Tag::Class(id) => BTreeSet::from([id.clone()]),
            Tag::Open(ids) => ids.clone(),
            Tag::NotShown => BTreeSet::new(),
        }
    }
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
    let mut reached: BTreeMap<GoalInstance, Id> = BTreeMap::new();
    for (index, step) in steps.iter().enumerate() {
        let instance = root(message_of(step));
        let goal = goal_of(ladder, instance);
        if ladder.kinds.contains(&LevelKind::Goal) {
            tags[index].goal = Some(goal.map_or(Tag::NotShown, |goal| Tag::Class(goal.id.clone())));
        }
        if !ladder.kinds.contains(&LevelKind::Outcome) {
            continue;
        }
        let outcomes = goal.map_or_else(Vec::new, |goal| outcomes_over(ladder, goal));
        let rest = (step.events.iter())
            .filter_map(|event| match event {
                Event::Commit { changes, .. } => Some(changes),
                _ => None,
            })
            .flatten()
            .find_map(|(var, _, to, _)| {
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

/// A step's breach of the run check: the highest level at which no class
/// the step can belong to holds a transition it made, the first such
/// class, and the transition. Every level below it fails as well, as a
/// class's changes are its children's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Breach {
    pub(crate) level: LevelKind,
    pub(crate) class: Id,
    pub(crate) change: Change,
}

/// The run check of `step`, of a run of `program`: each transition it
/// makes, each row's from that row's committed state and an illegal write
/// included, must be in the changes of some class it can belong to at each
/// level the model has: the moves holding the node of the write that made
/// it, as a move's changes are those of the writes its nodes stand for;
/// the activation classes of its port holding one of those moves; the goal
/// class of the actor and port at the root of its `Sender` chain; and the
/// outcome classes over that goal. A transition no class at a level fits
/// is not checked there. It reads only the step, so search can run it on
/// each one.
pub(crate) fn run_check(program: &Program, step: &Step) -> Option<Breach> {
    let made = changes(program, step);
    if made.is_empty() {
        return None;
    }
    let activation = (step.activation.as_ref()).expect("only an activation's step commits");
    let ladder = &program.ladder;
    let made: Vec<(Change, Vec<&Move>)> = (made.into_iter())
        .map(|(change, by)| (change, moves_of(ladder, &activation.port, by)))
        .collect();
    for &level in &ladder.kinds {
        for (change, moves) in &made {
            let holders = holders(ladder, level, activation, moves);
            let Some((class, _)) = holders.first() else {
                continue;
            };
            let held = (holders.iter()).any(|(_, changes)| {
                allows(&change.from, |from| {
                    changes.contains(&Change {
                        from: from.clone(),
                        ..change.clone()
                    })
                })
            });
            if !held {
                return Some(Breach {
                    level,
                    class: (*class).clone(),
                    change: change.clone(),
                });
            }
        }
    }
    None
}

/// Whether `breach` is the transition of the illegal write that ends
/// `step`: one no class holds, as its machine allows it nowhere.
pub(crate) fn is_illegal_write(breach: &Breach, step: &Step) -> bool {
    (step.events.iter()).any(|event| match event {
        Event::Outcome(Outcome::IllegalWrite { var, from, to, .. }) => {
            let change = Change {
                var: var.clone(),
                from: from.clone(),
                to: to.clone(),
            };
            change == breach.change
        }
        _ => false,
    })
}

/// The outcome, goal and move classes `step`, of a run of `program`,
/// reaches: an outcome class when it makes a transition to its rest state,
/// a goal class when its actor sends to its port, and a move when the step
/// is at the node the move closes at.
pub(crate) fn reached<'a>(program: &'a Program, step: &Step) -> Vec<&'a Id> {
    let ladder = &program.ladder;
    let made = changes(program, step);
    let mut reached: Vec<&Id> = (ladder.classes.iter())
        .filter(|class| match &class.on {
            ClassOn::Outcome { var, state } => (made.iter())
                .any(|(change, _)| change.var == *var && change.to.as_ref() == Some(state)),
            ClassOn::Goal { actor, port } => matches!(
                &step.choice,
                Choice::Env(Env::Send { actor: by, port: to }) if by == actor && to == port
            ),
            ClassOn::Activation { .. } => false,
        })
        .map(|class| &class.id)
        .collect();
    if let (Some(activation), Some(node)) = (&step.activation, &step.node)
        && ladder.kinds.contains(&LevelKind::Move)
    {
        let (_, moves) = &ladder.flows[&activation.port];
        reached.extend(
            (moves.iter())
                .filter(|held| held.closes == *node)
                .map(|held| &held.id),
        );
    }
    reached
}

/// What the map check found: the bounds it ran under; the first step that
/// failed the run check, with the choices that led to it; the outcome,
/// goal and move classes no run reached, from the top level down; and the
/// hard cap that ended it before it explored everything.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CheckReport {
    pub(crate) bounds: Bounds,
    pub(crate) breach: Option<(Breach, Vec<Choice>)>,
    pub(crate) unreached: Vec<Id>,
    pub(crate) exceeded: Option<Cap>,
}

/// The map check of `program`: search's explorer under
/// [`Bounds::sequential`], where an actor sends only when every goal is at
/// rest, running the run check at each step until the first that fails it.
/// Activation classes are never listed as unreached: whether a run reached
/// one depends on the whole activation, not one step.
#[must_use]
pub(crate) fn check(program: &Program, max_depth: u32, max_configurations: u64) -> CheckReport {
    let bounds = Bounds::sequential(max_depth, max_configurations);
    let walked = walk(program, &bounds, Mode::Check);
    let ladder = &program.ladder;
    let of = |level: fn(&ClassOn) -> bool| {
        (ladder.classes.iter())
            .filter(move |class| level(&class.on))
            .map(|class| &class.id)
    };
    let moves = (ladder.flows.values())
        .filter(|_| ladder.kinds.contains(&LevelKind::Move))
        .flat_map(|(_, moves)| moves)
        .map(|held| &held.id);
    let unreached = (of(|on| matches!(on, ClassOn::Outcome { .. })))
        .chain(of(|on| matches!(on, ClassOn::Goal { .. })))
        .chain(moves)
        .filter(|id| !walked.reached.contains(*id))
        .cloned()
        .collect();
    CheckReport {
        bounds,
        breach: walked.breach,
        unreached,
        exceeded: walked.report.exceeded,
    }
}

/// A transition of a state variable with a machine, as the trace writes
/// its values.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transition {
    pub var: Id,
    pub from: String,
    pub to: String,
}

/// The transitions `step`, of a run of `program`, makes, as the run check
/// reads them.
#[must_use]
pub fn transitions(program: &Program, step: &Step) -> Vec<Transition> {
    (changes(program, step).into_iter())
        .map(|(change, _)| Transition {
            from: from(&change.from).to_owned(),
            to: value(change.to.as_ref()).to_owned(),
            var: change.var,
        })
        .collect()
}

/// The transitions of the state variables with a machine that `step`
/// makes, each with the write effect that made it: its commits, and the
/// write that ended the run as illegal.
fn changes<'a>(program: &Program, step: &'a Step) -> Vec<(Change, &'a Id)> {
    let change = |var: &Id, from: &TransitionFrom, to: &Option<Written>| Change {
        var: var.clone(),
        from: from.clone(),
        to: to.clone(),
    };
    (step.events.iter())
        .flat_map(|event| match event {
            Event::Commit { changes, .. } => (changes.iter())
                .map(|(var, from, to, by)| (change(var, from, to), by))
                .collect(),
            Event::Outcome(Outcome::IllegalWrite { var, from, to, by }) => {
                vec![(change(var, from, to), by)]
            }
            _ => Vec::new(),
        })
        .filter(|(change, _)| program.legal.contains_key(&change.var))
        .collect()
}

/// The classes at `level` a transition of `activation` can belong to, with
/// their changes, where `moves` are the moves holding the write that made
/// it.
fn holders<'a>(
    ladder: &'a Ladder,
    level: LevelKind,
    activation: &'a ActivationId,
    moves: &[&'a Move],
) -> Vec<(&'a Id, &'a BTreeSet<Change>)> {
    let of = |class: &'a StepClass| (&class.id, &class.changes);
    match level {
        LevelKind::Move => (moves.iter())
            .map(|step| {
                let changes = (ladder.move_changes.get(&step.id))
                    .expect("load gives the ladder each move's changes");
                (&step.id, changes)
            })
            .collect(),
        LevelKind::Activation => (ladder.classes.iter())
            .filter(|class| {
                matches!(&class.on, ClassOn::Activation { port } if *port == activation.port)
                    && moves.iter().any(|step| class.children.contains(&step.id))
            })
            .map(of)
            .collect(),
        LevelKind::Goal => (goal_of(ladder, root(&activation.message)).into_iter())
            .map(of)
            .collect(),
        LevelKind::Outcome => (goal_of(ladder, root(&activation.message)).into_iter())
            .flat_map(|goal| outcomes_over(ladder, goal))
            .map(of)
            .collect(),
    }
}

/// The moves of `port` holding a node that stands for the effect `by`.
fn moves_of<'a>(ladder: &'a Ladder, port: &Id, by: &Id) -> Vec<&'a Move> {
    let (behavior, moves) = (ladder.flows.get(port))
        .expect("load gives the ladder the behavior of each port an activation runs");
    let effect = StandsFor::Effect(by.clone());
    let at: Vec<&Id> = (behavior.nodes.iter())
        .filter(|node| node.stands_for == effect)
        .map(|node| &node.id)
        .collect();
    (moves.iter())
        .filter(|step| at.iter().any(|node| step.nodes.contains(*node)))
        .collect()
}

/// `steps`, a run of `program`, folded to `level`: one line per instance
/// at that level, in the order of its first step, with its classes (named
/// where the model names them), its instance as the trace names it, its
/// deliveries (the most activations one message started in it, a
/// redelivered copy counted again), the transitions it made, and the
/// causes of its steps from outside it. Each step of it that fails the
/// run check adds a line saying where, and its lower instances follow,
/// indented, down to the move. With the lines, whether every step passes
/// the run check.
///
/// # Errors
///
/// A level the model lacks: another level it has, or for a model with no
/// level, `mentalc build` writing it again.
pub(crate) fn fold(
    program: &Program,
    steps: &[Step],
    level: LevelKind,
) -> Result<(String, bool), LoadError> {
    has(program, level)?;
    let mut out = String::new();
    let all: Vec<usize> = (0..steps.len()).collect();
    let folding = Folding::new(program, steps);
    folding.lines(level, &all, 0, &mut out);
    Ok((out, folding.breaches.iter().all(Option::is_none)))
}

/// The levels `program` has, from the top.
#[must_use]
pub fn levels(program: &Program) -> Vec<LevelKind> {
    program.ladder.kinds.iter().copied().collect()
}

/// An instance at one level: its name as [`fold`] gives it, such as `g1`,
/// `a2` or `a2.2`, and the classes a step of it can belong to there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Instance {
    pub name: String,
    pub classes: BTreeSet<Id>,
}

/// The instance at `level` each of `steps`, a run of `program`, is in, as
/// [`fold`] groups them; `None` for a step no instance there holds, a
/// redelivery below the goal level.
///
/// # Errors
///
/// A level the model lacks, as [`fold`] refuses it.
pub fn instances(
    program: &Program,
    steps: &[Step],
    level: LevelKind,
) -> Result<Vec<Option<Instance>>, LoadError> {
    has(program, level)?;
    let folding = Folding::new(program, steps);
    Ok((0..steps.len())
        .map(|index| {
            Some(Instance {
                name: folding.key(level, index)?,
                classes: folding.tags[index].classes(level),
            })
        })
        .collect())
}

/// The line [`fold`] prints at `level` for the instance holding the step
/// at `index` of `steps`, a run of `program`, with where each of its steps
/// fails the run check, but not the lines of the instances under it;
/// `None` when no instance at `level` holds that step.
///
/// # Errors
///
/// A level the model lacks, as [`fold`] refuses it.
pub fn instance_line(
    program: &Program,
    steps: &[Step],
    level: LevelKind,
    index: usize,
) -> Result<Option<String>, LoadError> {
    has(program, level)?;
    let all: Vec<usize> = (0..steps.len()).collect();
    let folding = Folding::new(program, steps);
    let instances = folding.instances(level, &all);
    Ok((instances.into_iter())
        .find(|(_, members)| members.contains(&index))
        .map(|(label, members)| {
            let mut out = String::new();
            folding.top(level, &label, &members, &mut out);
            out
        }))
}

/// Refuses a level `program` lacks: names the levels it has, or for a
/// model with no level, says to run `mentalc build` again.
fn has(program: &Program, level: LevelKind) -> Result<(), LoadError> {
    let kinds = &program.ladder.kinds;
    if !kinds.contains(&level) {
        let has: Vec<&str> = kinds.iter().map(|kind| word(*kind)).collect();
        let (others, fix) = if has.is_empty() {
            ("nor any other".to_owned(), REBUILD.to_owned())
        } else {
            (
                format!("only {}", has.join(", ")),
                "pass `--level` with one of those: goals and outcomes need a status field with \
                 an enum, such as `status = Column(Enum(JobStatus))`, that the code tests and \
                 writes, as the warning `levels-no-subject` of `mentalc build` says"
                    .to_owned(),
            )
        };
        return Err(LoadError {
            file: LEVEL.to_owned(),
            line: None,
            field: None,
            problem: format!(
                "the model has no {} level to fold to, {others}",
                word(level)
            ),
            fix,
        });
    }
    Ok(())
}

/// Every kind of level, from the top.
pub(crate) const LEVELS: [LevelKind; 4] = [
    LevelKind::Outcome,
    LevelKind::Goal,
    LevelKind::Activation,
    LevelKind::Move,
];

/// A level's kind as `--level` and the trace's tags name it.
pub(crate) fn word(kind: LevelKind) -> &'static str {
    match kind {
        LevelKind::Outcome => "outcome",
        LevelKind::Goal => "goal",
        LevelKind::Activation => "activation",
        LevelKind::Move => "move",
    }
}

/// What [`fold`] reads each step's instances and lines from.
struct Folding<'a> {
    program: &'a Program,
    steps: &'a [Step],
    tags: Vec<Tags>,
    causes: Vec<Because>,
    breaches: Vec<Option<Breach>>,
    /// Each step's goal instance, `g1` by first appearance.
    goals: Vec<String>,
    /// Each step's activation, named as the trace names it, and the
    /// how-manyth run of one move it is in that activation.
    activations: Vec<Option<(String, usize)>>,
}

impl<'a> Folding<'a> {
    fn new(program: &'a Program, steps: &'a [Step]) -> Folding<'a> {
        let tags = project(program, steps);
        let mut goals = Short::new("g");
        let mut names = Short::new("a");
        let mut runs: BTreeMap<&ActivationId, (usize, Option<&BTreeSet<Id>>)> = BTreeMap::new();
        let mut activations = Vec::new();
        for (step, tags) in steps.iter().zip(&tags) {
            let Some(activation) = &step.activation else {
                activations.push(None);
                continue;
            };
            let (run, open) = runs.entry(activation).or_default();
            if *open != Some(&tags.moves) {
                *run += 1;
            }
            let (_, moves) = &program.ladder.flows[&activation.port];
            let runs_its_node = step.choice.runs_its_node()
                && !(step.events.iter()).any(|event| matches!(event, Event::Wait { .. }));
            let closes = tags.moves.len() == 1
                && runs_its_node
                && (moves.iter()).any(|held| {
                    tags.moves.contains(&held.id) && step.node.as_ref() == Some(&held.closes)
                });
            *open = (!closes).then_some(&tags.moves);
            activations.push(Some((names.name(activation), *run)));
        }
        Folding {
            program,
            steps,
            causes: causes(steps),
            breaches: steps.iter().map(|step| run_check(program, step)).collect(),
            goals: (steps.iter())
                .map(|step| goals.name(&root(message_of(step))))
                .collect(),
            tags,
            activations,
        }
    }

    /// The lines of the instances at `level` of the steps at `indices`,
    /// indented by `depth`: under a top instance with steps that fail the
    /// run check, where each fails, then every lower instance of its steps
    /// down to the move.
    fn lines(&self, level: LevelKind, indices: &[usize], depth: usize, out: &mut String) {
        let lower = (self.program.ladder.kinds)
            .range((Bound::Excluded(level), Bound::Unbounded))
            .next();
        for (label, members) in self.instances(level, indices) {
            if depth == 0 {
                self.top(level, &label, &members, out);
            } else {
                let indent = "  ".repeat(depth);
                let _ = writeln!(out, "{indent}{}", self.line(level, &label, &members));
            }
            let fails = (members.iter()).any(|&index| self.breaches[index].is_some());
            if let Some(&lower) = lower
                && (depth > 0 || fails)
            {
                self.lines(lower, &members, depth + 1, out);
            }
        }
    }

    /// The instances at `level` of the steps at `indices`, each named with
    /// the indices of its steps, in the order of its first step.
    fn instances(&self, level: LevelKind, indices: &[usize]) -> Vec<(String, Vec<usize>)> {
        let mut instances: Vec<(String, Vec<usize>)> = Vec::new();
        for &index in indices {
            let Some(key) = self.key(level, index) else {
                continue;
            };
            match instances.iter_mut().find(|(of, _)| *of == key) {
                Some((_, members)) => members.push(index),
                None => instances.push((key, vec![index])),
            }
        }
        instances
    }

    /// The line of the top instance at `level` named `label`, of the steps
    /// at `members`, then where each of them fails the run check.
    fn top(&self, level: LevelKind, label: &str, members: &[usize], out: &mut String) {
        let _ = writeln!(out, "{}", self.line(level, label, members));
        let breaches =
            (members.iter()).filter_map(|&index| Some((index, self.breaches[index].as_ref()?)));
        for (
            index,
            Breach {
                level,
                class,
                change,
            },
        ) in breaches
        {
            let _ = writeln!(
                out,
                "  step {} fails the run check: {} {}->{} is in no {} class it can \
                 belong to, such as {}",
                index + 1,
                slug(&change.var),
                from(&change.from),
                value(change.to.as_ref()),
                word(*level),
                slug(class),
            );
        }
    }

    /// The name of the instance at `level` the step at `index` is in: its
    /// goal instance's, its activation's, or for a move its activation's
    /// and the run's, as `a1.2`; none for a redelivery below the goal
    /// level.
    fn key(&self, level: LevelKind, index: usize) -> Option<String> {
        match level {
            LevelKind::Outcome | LevelKind::Goal => Some(self.goals[index].clone()),
            LevelKind::Activation => Some(self.activations[index].as_ref()?.0.clone()),
            LevelKind::Move => {
                let (name, run) = self.activations[index].as_ref()?;
                Some(format!("{name}.{run}"))
            }
        }
    }

    /// The line of the instance at `level` named `label`, of the steps at
    /// `members`.
    fn line(&self, level: LevelKind, label: &str, members: &[usize]) -> String {
        let last = *members.last().expect("an instance has a step");
        let mut line = format!(
            "{} {label} {}: deliveries: {}",
            word(level),
            self.classes(level, last),
            self.deliveries(members)
        );
        let made: Vec<String> = (members.iter())
            .flat_map(|&index| changes(self.program, &self.steps[index]))
            .map(|(change, _)| {
                format!(
                    "{} {}->{}",
                    slug(&change.var),
                    from(&change.from),
                    value(change.to.as_ref())
                )
            })
            .collect();
        if !made.is_empty() {
            let _ = write!(line, "; {}", made.join(", "));
        }
        let outside: Because = (members.iter())
            .flat_map(|&index| &self.causes[index])
            .filter(|(_, number)| !members.contains(&(number - 1)))
            .copied()
            .collect();
        if !outside.is_empty() {
            let _ = write!(line, " <- {}", cited(&outside));
        }
        line
    }

    /// The classes at `level` of the instance whose last step is at
    /// `last`, each with its name where the model gives one.
    fn classes(&self, level: LevelKind, last: usize) -> String {
        let ladder = &self.program.ladder;
        let name_of = |id: &Id| {
            if level == LevelKind::Move {
                let activation = (self.steps[last].activation.as_ref())
                    .expect("a step a move holds is of an activation");
                let (_, moves) = &ladder.flows[&activation.port];
                let held = (moves.iter().find(|held| held.id == *id))
                    .expect("project tags a step with the moves of its port");
                held.name.as_ref().map(|name| name.text.as_str())
            } else {
                let class = (ladder.classes.iter().find(|class| class.id == *id))
                    .expect("project tags a step with a class of the ladder");
                class.name.as_ref().map(|name| name.text.as_str())
            }
        };
        tagged(&self.tags[last], level, &name_of)
            .expect("project tags each step at each level the model has")
    }

    /// The most activations one message, its copies counted, started among
    /// the steps at `members`.
    fn deliveries(&self, members: &[usize]) -> usize {
        let mut started: BTreeMap<(&Sender, &Id, u32), BTreeSet<&ActivationId>> = BTreeMap::new();
        for activation in members
            .iter()
            .filter_map(|&index| self.steps[index].activation.as_ref())
        {
            let message = &activation.message;
            (started
                .entry((&message.from, &message.node, message.occurrence))
                .or_default())
            .insert(activation);
        }
        started
            .values()
            .map(BTreeSet::len)
            .max()
            .unwrap_or_default()
    }
}

/// A goal instance: the actor, the port it drives and the how-manyth such
/// request it is.
type GoalInstance<'a> = (&'a Id, &'a Id, u32);

/// The goal instance at the root of the `Sender` chain of `message`.
fn root(message: &MessageId) -> GoalInstance<'_> {
    match &message.from {
        Sender::Actor(actor) => (actor, &message.node, message.occurrence),
        Sender::Activation(activation) => root(&activation.message),
    }
}

/// The message that led to `step`: the one it redelivers, or the one its
/// activation runs.
fn message_of(step: &Step) -> &MessageId {
    match &step.choice {
        Choice::Env(Env::Redeliver(message)) => message,
        _ => {
            &(step.activation.as_ref())
                .expect("a step other than a redelivery steps an activation")
                .message
        }
    }
}

/// The goal class of `instance`'s actor and port.
fn goal_of<'a>(ladder: &'a Ladder, (actor, port, _): GoalInstance) -> Option<&'a StepClass> {
    (ladder.classes.iter()).find(|class| {
        matches!(&class.on, ClassOn::Goal { actor: of, port: on } if of == actor && on == port)
    })
}

/// The outcome classes over `goal`.
fn outcomes_over<'a>(ladder: &'a Ladder, goal: &StepClass) -> Vec<&'a StepClass> {
    (ladder.classes.iter())
        .filter(|class| class.children.contains(&goal.id))
        .collect()
}

#[cfg(test)]
pub(crate) mod tests;
