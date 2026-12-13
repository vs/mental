//! A run's steps, and the trace that prints them one per line with their
//! causes.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::{self, Write as _};

use mental_model::{External, Id, LevelKind, TransitionFrom, Written};

use crate::levels::{LEVELS, Tag, Tags, project, word};
use crate::load::Program;
use crate::search::{OutcomeKind, Violation};
use crate::step::{ActivationId, Answer, Cap, Choice, Env, Gap, MessageId, Outcome, RowId, Sched};

/// One fired choice: the activation it stepped, the node that activation
/// was at (`None` when it started), what happened, and the node the
/// activation stands at after it: the one it runs next, or the one the
/// run halted at; `None` once it ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub choice: Choice,
    pub activation: Option<ActivationId>,
    pub node: Option<Id>,
    pub events: Vec<Event>,
    pub stands_at: Option<Id>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Start {
        message: MessageId,
        row: Option<RowId>,
    },
    /// The rows a read held, as the activation sees them.
    Read {
        store: Id,
        rows: Vec<(RowId, BTreeMap<Id, Written>)>,
    },
    Insert {
        row: RowId,
        values: Vec<(Id, Written)>,
    },
    /// A pending write; one with no variable is one the model does not
    /// track, and the row is missing only then.
    Write {
        row: Option<RowId>,
        var: Option<Id>,
        to: Option<Written>,
    },
    /// Each change of the row as its variable, from, to, and the write
    /// effect that made it.
    Commit {
        row: RowId,
        changes: Vec<(Id, TransitionFrom, Option<Written>, Id)>,
    },
    /// The node raised instead of running.
    Raise(External),
    Send {
        message: MessageId,
        port: Id,
        row: Option<RowId>,
    },
    /// A send out of the model.
    Leave,
    /// An outside call, waiting for its answer.
    Call,
    /// A predicate decided, with the row a read's filter was decided for.
    Holds {
        predicate: Id,
        row: Option<RowId>,
        holds: bool,
    },
    /// A loop's turn, with the row it holds.
    Turn {
        row: Option<RowId>,
    },
    Redeliver {
        message: MessageId,
        copy: MessageId,
    },
    /// A row's lock taken.
    Lock {
        row: RowId,
    },
    /// The activation waits for a row another holds the lock of.
    Wait {
        row: RowId,
        holder: ActivationId,
    },
    /// A row's lock released.
    Release {
        row: RowId,
    },
    End {
        raised: bool,
        rollback: bool,
        acked: bool,
    },
    Outcome(Outcome),
}

/// The trace of `steps`, a run of `program`: one numbered line per step,
/// with its kind, activation, entity, port and node, what it did, its
/// causes by step number (program order, send→receive, write→read,
/// write→write and read→overwriting write), and the class it belongs to
/// at each level the model has.
pub fn render(program: &Program, steps: &[Step]) -> String {
    let mut names = Names::default();
    let mut out = String::new();
    let tags = project(program, steps);
    let causes = causes(steps);
    for (((index, step), tags), because) in steps.iter().enumerate().zip(&tags).zip(&causes) {
        let number = index + 1;
        let (choice, activation, did) = names.step(step);
        let mut line = format!("{number:>2} {choice}");
        if let Some((activation, name)) = activation {
            let entity = activation
                .port
                .parent()
                .map_or_else(String::new, |entity| slug(&entity).to_owned());
            let _ = write!(line, " {name} {entity} {}", slug(&activation.port));
        }
        if let Some(node) = &step.node {
            let _ = write!(line, " {}", slug(node));
        }
        if !did.is_empty() {
            let _ = write!(line, ": {}", did.join("; "));
        }
        if !because.is_empty() {
            let _ = write!(line, " <- {}", cited(because));
        }
        let shown = shown(tags, program.ladder.kinds.contains(&LevelKind::Move));
        if !shown.is_empty() {
            let _ = write!(line, "  [{}]", shown.join("; "));
        }
        out.push_str(&line);
        out.push('\n');
    }
    out
}

/// Each level's part of a step's tags, from the top, leaving out the levels
/// the model lacks: the move level when `moves` is false.
fn shown(tags: &Tags, moves: bool) -> Vec<String> {
    (LEVELS.into_iter())
        .filter(|level| moves || *level != LevelKind::Move)
        .filter_map(|level| {
            Some(format!(
                "{} {}",
                word(level),
                tagged(tags, level, &|_| None)?
            ))
        })
        .collect()
}

/// The classes at `level` of a step with `tags`, as its tags show them: a
/// class, or each move that holds the step, by its slug, with the name
/// `name_of` gives it in quotes; the classes an open instance can still
/// become by their slugs; several joined by `|`; and `not shown` where no
/// class fits. `None` at an upper level the model lacks.
pub(crate) fn tagged<'a>(
    tags: &Tags,
    level: LevelKind,
    name_of: &dyn Fn(&Id) -> Option<&'a str>,
) -> Option<String> {
    let named = |id: &Id| match name_of(id) {
        Some(name) => format!("{} \"{name}\"", slug(id)),
        None => slug(id).to_owned(),
    };
    let tag = match level {
        LevelKind::Outcome => &tags.outcome,
        LevelKind::Goal => &tags.goal,
        LevelKind::Activation => &tags.activation,
        LevelKind::Move if tags.moves.is_empty() => return Some("not shown".to_owned()),
        LevelKind::Move => return Some(tags.moves.iter().map(named).collect::<Vec<_>>().join("|")),
    };
    Some(match tag.as_ref()? {
        Tag::Class(id) => named(id),
        Tag::Open(ids) => ids.iter().map(slug).collect::<Vec<_>>().join("|"),
        Tag::NotShown => "not shown".to_owned(),
    })
}

/// The last segment of an ID, without its kind.
pub(crate) fn slug(id: &Id) -> &str {
    let last = id.as_str().rsplit('/').next().unwrap_or_default();
    last.split_once(':').map_or(last, |(_, slug)| slug)
}

pub(crate) fn value(value: Option<&Written>) -> &str {
    match value {
        Some(Written::Member(member)) => member.name.rsplit('.').next().unwrap_or_default(),
        Some(Written::Literal(text)) => text,
        None => "?",
    }
}

pub(crate) fn from(from: &TransitionFrom) -> &str {
    match from {
        TransitionFrom::None => "none",
        TransitionFrom::Any => "any",
        TransitionFrom::Value(written) => value(Some(written)),
    }
}

/// Short names, `a1`, `m1`, `r1`, by first appearance.
pub(crate) struct Short<T> {
    prefix: &'static str,
    names: BTreeMap<T, usize>,
}

impl<T: Ord + Clone> Short<T> {
    pub(crate) fn new(prefix: &'static str) -> Short<T> {
        Short {
            prefix,
            names: BTreeMap::new(),
        }
    }

    pub(crate) fn name(&mut self, key: &T) -> String {
        let next = self.names.len() + 1;
        let number = *self.names.entry(key.clone()).or_insert(next);
        format!("{}{number}", self.prefix)
    }
}

/// The short names of a run's activations, messages and rows.
pub(crate) struct Names {
    pub(crate) activations: Short<ActivationId>,
    pub(crate) messages: Short<MessageId>,
    pub(crate) rows: Short<RowId>,
}

/// The names `render` gives over `steps`.
pub(crate) fn names(steps: &[Step]) -> Names {
    let mut names = Names::default();
    for step in steps {
        names.step(step);
    }
    names
}

impl Default for Names {
    fn default() -> Names {
        Names {
            activations: Short::new("a"),
            messages: Short::new("m"),
            rows: Short::new("r"),
        }
    }
}

impl Names {
    /// What a step's line shows, naming as it goes, in the line's order:
    /// the choice, the activation with its name, and each event.
    fn step<'s>(
        &mut self,
        step: &'s Step,
    ) -> (String, Option<(&'s ActivationId, String)>, Vec<String>) {
        let choice = self.choice(&step.choice);
        let activation = (step.activation.as_ref())
            .map(|activation| (activation, self.activations.name(activation)));
        let events = step.events.iter().map(|event| self.event(event)).collect();
        (choice, activation, events)
    }

    fn choice(&mut self, choice: &Choice) -> String {
        match choice {
            Choice::Sched(Sched::Move(_)) => "move".to_owned(),
            Choice::Sched(Sched::Deliver(message)) => {
                format!("deliver {}", self.messages.name(message))
            }
            Choice::Env(Env::Send { .. }) => "send".to_owned(),
            Choice::Env(Env::Redeliver(message)) => {
                format!("redeliver {}", self.messages.name(message))
            }
            Choice::Env(Env::Answer { answer, .. }) => match answer {
                Answer::Return => "return".to_owned(),
                Answer::Raise(exception) => format!("raise {}", exception.name),
            },
            Choice::Data { value: written, .. } => format!("data {}", value(Some(written))),
            Choice::Pick { row, .. } => format!("pick {}", self.rows.name(row)),
        }
    }

    fn row(&mut self, row: Option<&RowId>) -> String {
        row.map_or_else(|| "no row".to_owned(), |row| self.rows.name(row))
    }

    fn event(&mut self, event: &Event) -> String {
        let values = |values: &mut dyn Iterator<Item = (&Id, &Written)>| {
            values.fold(String::new(), |mut out, (var, written)| {
                let _ = write!(out, " {}={}", slug(var), value(Some(written)));
                out
            })
        };
        match event {
            Event::Start { message, row } => {
                format!(
                    "start {} {}",
                    self.messages.name(message),
                    self.row(row.as_ref())
                )
            }
            Event::Read { store, rows } if rows.is_empty() => format!("read {} none", slug(store)),
            Event::Read { store, rows } => {
                let rows: Vec<String> = (rows.iter())
                    .map(|(row, seen)| {
                        format!("{}{}", self.rows.name(row), values(&mut seen.iter()))
                    })
                    .collect();
                format!("read {} {}", slug(store), rows.join(", "))
            }
            Event::Insert { row, values: given } => {
                let given = values(&mut given.iter().map(|(var, written)| (var, written)));
                format!("insert {}{given}", self.rows.name(row))
            }
            Event::Write {
                row: Some(row),
                var: Some(var),
                to,
            } => format!(
                "write {} {}={}",
                self.rows.name(row),
                slug(var),
                value(to.as_ref())
            ),
            Event::Write { .. } => "write untracked".to_owned(),
            Event::Commit { row, changes } => {
                let changes = (changes.iter()).fold(String::new(), |mut out, (var, was, to, _)| {
                    let _ = write!(out, " {} {}->{}", slug(var), from(was), value(to.as_ref()));
                    out
                });
                format!("commit {}{changes}", self.rows.name(row))
            }
            Event::Raise(exception) => format!("raise {}", exception.name),
            Event::Send { message, port, row } => format!(
                "send {} to {} {}",
                self.messages.name(message),
                slug(port),
                self.row(row.as_ref())
            ),
            Event::Leave => "send out of the model".to_owned(),
            Event::Call => "call, waits".to_owned(),
            Event::Holds {
                predicate,
                row: None,
                holds,
            } => format!("{} {holds}", slug(predicate)),
            Event::Holds {
                predicate,
                row: Some(row),
                holds,
            } => format!("{} {} {holds}", slug(predicate), self.rows.name(row)),
            Event::Turn { row } => format!("turn {}", self.row(row.as_ref())),
            Event::Redeliver { message, copy } => {
                format!(
                    "redeliver {} as {}",
                    self.messages.name(message),
                    self.messages.name(copy)
                )
            }
            Event::Lock { row } => format!("lock {}", self.rows.name(row)),
            Event::Wait { row, holder } => format!(
                "waits for {} locked by {}",
                self.rows.name(row),
                self.activations.name(holder)
            ),
            Event::Release { row } => format!("release {}", self.rows.name(row)),
            Event::End {
                raised,
                rollback,
                acked,
            } => {
                let mut end = "end".to_owned();
                for (said, word) in [
                    (*raised, " raised"),
                    (*rollback, " rollback"),
                    (*acked, " ack"),
                ] {
                    if said {
                        end.push_str(word);
                    }
                }
                end
            }
            Event::Outcome(outcome) => self.outcome(outcome),
        }
    }

    fn outcome(&mut self, outcome: &Outcome) -> String {
        match outcome {
            Outcome::ModelGap(Gap::Unwired { message, port }) => format!(
                "model gap: {} to {} has no wire",
                self.messages.name(message),
                slug(port)
            ),
            Outcome::Deadlock { waiting } => {
                let waiting: Vec<String> = (waiting.iter())
                    .map(|activation| self.activations.name(activation))
                    .collect();
                format!("deadlock: {} wait", waiting.join(", "))
            }
            Outcome::BoundExceeded { cap } => format!(
                "bound exceeded: {}",
                match cap {
                    Cap::Depth => "depth",
                    Cap::Configurations => "configurations",
                    Cap::Minimize => "minimizer rounds",
                }
            ),
            Outcome::Normal => "normal".to_owned(),
            Outcome::IllegalWrite { .. }
            | Outcome::ModelGap(Gap::Rowless { .. })
            | Outcome::ZeroTimeCycle => Violation::of(outcome)
                .expect("an illegal write, a rowless write and a zero-time cycle are violations")
                .to_string(),
        }
    }
}

/// A violation in the trace's words, with `?` for a part it lacks.
impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fn id(id: Option<&Id>) -> &str {
            id.map_or("?", slug)
        }
        let Violation {
            kind,
            var,
            from: was,
            to,
            by,
        } = self;
        match (kind, var) {
            (OutcomeKind::IllegalWrite, _) => write!(
                f,
                "illegal write {} {}->{} by {}",
                id(var.as_ref()),
                was.as_ref().map_or("?", from),
                value(to.as_ref()),
                id(by.as_ref())
            ),
            (OutcomeKind::ModelGap, Some(var)) => write!(
                f,
                "model gap: {} writes {} on no row",
                id(by.as_ref()),
                slug(var)
            ),
            (OutcomeKind::ModelGap, None) => {
                write!(
                    f,
                    "model gap: a send through {} has no wire",
                    id(by.as_ref())
                )
            }
            (OutcomeKind::Deadlock, _) => f.write_str("deadlock"),
            (OutcomeKind::ZeroTimeCycle, _) => f.write_str("zero-time cycle"),
        }
    }
}

/// How a run ended, as a sentence: its outcome, and the flag that lets it
/// go further when a hard cap ended it.
///
/// # Panics
///
/// When an outcome other than a normal end or a cap is no violation: a bug
/// of `Violation::of`.
#[must_use]
pub fn ending(outcome: Option<&Outcome>) -> String {
    match outcome {
        None => "the run goes on past its schedule".to_owned(),
        Some(Outcome::Normal) => "the run ends normally: no choice is offered".to_owned(),
        Some(capped @ Outcome::BoundExceeded { cap }) => format!(
            "the run ends in {}; raise {}",
            Names::default().outcome(capped),
            cap.flag()
        ),
        Some(violated) => format!(
            "the run ends in {}",
            Violation::of(violated).expect("every other outcome is a violation")
        ),
    }
}

/// A step's causes: each kind of cause with the number of the step that
/// caused it.
pub(crate) type Because = BTreeSet<(&'static str, usize)>;

/// The causes of each of `steps`, in order.
pub(crate) fn causes(steps: &[Step]) -> Vec<Because> {
    let mut causes = Causes::default();
    (steps.iter().enumerate())
        .map(|(index, step)| causes.of(index + 1, step))
        .collect()
}

/// `because` as the trace cites it: `write->read 3, order 5`.
pub(crate) fn cited(because: &Because) -> String {
    (because.iter())
        .map(|(kind, step)| format!("{kind} {step}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// What each step's causes are found from: the steps before it.
#[derive(Default)]
struct Causes {
    /// Each activation's last step.
    last: BTreeMap<ActivationId, usize>,
    /// The step that queued each message.
    sent: BTreeMap<MessageId, usize>,
    /// Each row's last commit.
    committed: BTreeMap<RowId, usize>,
    /// The reads of each row since its last commit, with their activations.
    reads: BTreeMap<RowId, BTreeSet<(usize, Option<ActivationId>)>>,
}

impl Causes {
    fn of(&mut self, number: usize, step: &Step) -> Because {
        let mut causes = BTreeSet::new();
        if let Some(activation) = &step.activation
            && let Some(last) = self.last.insert(activation.clone(), number)
        {
            causes.insert(("order", last));
        }
        if let Choice::Sched(Sched::Deliver(message)) = &step.choice {
            causes.extend(self.sent.get(message).map(|sent| ("send->receive", *sent)));
        }
        for event in &step.events {
            match event {
                Event::Send { message, .. } | Event::Redeliver { copy: message, .. } => {
                    self.sent.insert(message.clone(), number);
                }
                Event::Read { rows, .. } => {
                    for (row, _) in rows {
                        causes.extend(
                            self.committed
                                .get(row)
                                .map(|commit| ("write->read", *commit)),
                        );
                        let reads = self.reads.entry(row.clone()).or_default();
                        reads.insert((number, step.activation.clone()));
                    }
                }
                Event::Commit { row, .. } => {
                    causes.extend(
                        self.committed
                            .insert(row.clone(), number)
                            .map(|commit| ("write->write", commit)),
                    );
                    let reads = self.reads.remove(row).unwrap_or_default();
                    causes.extend(
                        (reads.into_iter())
                            .filter(|(_, reader)| *reader != step.activation)
                            .map(|(read, _)| ("read->overwrite", read)),
                    );
                }
                _ => {}
            }
        }
        causes
    }
}

#[cfg(test)]
mod tests;
