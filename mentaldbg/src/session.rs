//! The session: the run, the position and the level, a fold of the
//! journal's entries, never stored. Pure.

use std::fmt;

use clap::ValueEnum;
use mental_model::LevelKind;
use mentalvm::{
    Bounds, Config, Fired, LoadError, Program, Step, Verdict, fire, initial, instance_line,
    instances, levels, offered, render, run,
};
use serde::Serialize;

use crate::journal::{Action, Entry, Level, Opened};

#[derive(Debug)]
pub(crate) struct Session {
    /// `None` before the first `open`.
    pub(crate) run: Option<Run>,
    /// The steps fired, from 0 to the run's length.
    pub(crate) position: usize,
    pub(crate) level: Level,
}

/// A run opened: its schedule replayed on the model.
#[derive(Debug)]
pub(crate) struct Run {
    pub(crate) name: String,
    pub(crate) bounds: Bounds,
    pub(crate) steps: Vec<Step>,
    /// The configuration after each number of steps, from 0; none after a
    /// step that ends the run.
    pub(crate) configs: Vec<Config>,
}

#[derive(Debug)]
pub(crate) enum SessionError {
    /// A level the model lacks, as `mentalvm` refuses it.
    Level(LoadError),
    /// A run that does not replay on the model as it was made.
    Unmatched {
        name: String,
        verdicts: Vec<Verdict>,
    },
}

impl fmt::Display for SessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SessionError::Level(error) => write!(f, ".mental/{error}"),
            SessionError::Unmatched { name, verdicts } => {
                write!(f, "the run {name} does not replay on this model: ")?;
                let mut matched = 0;
                for (number, verdict) in (1..).zip(verdicts) {
                    match verdict {
                        Verdict::Matched => matched += 1,
                        Verdict::Infeasible => write!(f, "choice {number} infeasible, ")?,
                        Verdict::Diverged => write!(f, "choice {number} diverged, ")?,
                    }
                }
                write!(
                    f,
                    "{matched} of {} choices matched; open a run `mentalvm search` wrote on this \
                     model, or see where this one parts with `mentalvm run {name}`",
                    verdicts.len()
                )
            }
        }
    }
}

impl std::error::Error for SessionError {}

/// The session `entries` give on `program`. An `open` starts the run, the
/// position and the level over, so only the entries from the last one
/// count.
///
/// # Errors
///
/// An entry from the last `open` on that `apply` refuses.
pub(crate) fn fold(program: &Program, entries: Vec<Entry>) -> Result<Session, SessionError> {
    let last_open = (entries.iter()).rposition(|entry| matches!(entry.action, Action::Open(_)));
    let mut session = Session {
        run: None,
        position: 0,
        level: top(program),
    };
    for entry in entries.into_iter().skip(last_open.unwrap_or(0)) {
        session.apply(program, entry)?;
    }
    Ok(session)
}

impl Session {
    /// Takes the action of `entry`.
    ///
    /// # Errors
    ///
    /// An `open` of a run whose choices do not all replay as matched, or a
    /// level the model lacks.
    pub(crate) fn apply(&mut self, program: &Program, entry: Entry) -> Result<(), SessionError> {
        match entry.action {
            Action::Open(opened) => {
                self.run = Some(replayed(program, opened)?);
                self.position = 0;
                self.level = top(program);
            }
            Action::Level(level) => {
                has(program, level).map_err(SessionError::Level)?;
                self.level = level;
            }
        }
        Ok(())
    }

    /// Where the session stands: at 0, the first choice offered; else the
    /// line, at the level, of the instance holding the position's step,
    /// folded over the steps so far. `None` before the first `open`.
    pub(crate) fn whereabouts(&self, program: &Program) -> Option<Place> {
        let run = self.run.as_ref()?;
        let (position, level) = (self.position, self.level);
        let fired = &run.steps[..position];
        let shown = match (position.checked_sub(1), kind(level)) {
            (None, _) => match offered(program, &run.bounds, &run.configs[0]).first() {
                Some(choice) => format!(
                    "nothing has fired; the first choice offered is {}\n",
                    serde_json::to_string(choice)
                        .expect("a choice serializes: it holds IDs and numbers, and no map")
                ),
                None => "nothing has fired, and nothing is offered\n".to_owned(),
            },
            (Some(_), None) => {
                let trace = render(program, fired);
                let line = (trace.lines().last()).expect("the trace has a line a step");
                format!("{line}\n")
            }
            (Some(index), Some(kind)) => match instance_line(program, fired, kind, index)
                .expect("the session's level is one the model has, as `apply` checked")
            {
                Some(line) => line,
                None => format!("no {level} holds step {position}, a redelivery\n"),
            },
        };
        Some(Place {
            run: run.name.clone(),
            position,
            length: run.steps.len(),
            level,
            shown,
        })
    }
}

/// Where the session stands, as `where` prints it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Place {
    run: String,
    position: usize,
    /// The run's steps.
    length: usize,
    level: Level,
    /// What has happened at the level, one line or more, each with its
    /// newline.
    shown: String,
}

impl fmt::Display for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Place {
            run,
            position,
            length,
            level,
            shown,
        } = self;
        write!(
            f,
            "{run}: step {position} of {length} at the {level} level\n{shown}"
        )
    }
}

/// `opened`'s schedule replayed on `program`, as `mentalvm run` follows it.
fn replayed(program: &Program, opened: Opened) -> Result<Run, SessionError> {
    let replayed = run(program, &opened.schedule, &opened.bounds);
    if (replayed.verdicts.iter()).any(|verdict| *verdict != Verdict::Matched) {
        return Err(SessionError::Unmatched {
            name: opened.name,
            verdicts: replayed.verdicts,
        });
    }
    let mut configs = vec![initial(program)];
    for step in &replayed.steps {
        let at = configs
            .last()
            .expect("the configurations start with the initial one");
        match fire(program, at, &step.choice) {
            Fired::Next(next, _) => configs.push(next),
            Fired::End(..) => break,
        }
    }
    Ok(Run {
        name: opened.name,
        bounds: opened.bounds,
        steps: replayed.steps,
        configs,
    })
}

/// The highest level `program` has, the first `levels` gives: the effect
/// level, of no kind, when it gives none, for a model `mentalc build` found
/// no level in.
fn top(program: &Program) -> Level {
    let first = levels(program).first().copied();
    (Level::value_variants().iter().copied())
        .find(|&level| kind(level) == first)
        .expect("each level kind is the kind of a level, and the effect level's is none")
}

/// Refuses a level `program` lacks with `mentalvm`'s error, which names the
/// levels it has and why; every model has the effect level.
fn has(program: &Program, level: Level) -> Result<(), LoadError> {
    match kind(level) {
        Some(kind) => instances(program, &[], kind).map(drop),
        None => Ok(()),
    }
}

/// The level of the model's ladder; `None` for the effect level, one trace
/// step, which every model has.
fn kind(level: Level) -> Option<LevelKind> {
    match level {
        Level::Outcome => Some(LevelKind::Outcome),
        Level::Goal => Some(LevelKind::Goal),
        Level::Activation => Some(LevelKind::Activation),
        Level::Move => Some(LevelKind::Move),
        Level::Effect => None,
    }
}

#[cfg(test)]
mod tests;
