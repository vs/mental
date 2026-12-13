//! The session: the run, the position and the level, the notes taken on
//! the run, and the setup that carries over an `open`, the breakpoints and
//! the focus, folds of the journal's entries, never stored. Pure.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt;

use clap::ValueEnum;
use mental_model::{Id, LevelKind};
use mentalvm::{
    Bounds, Cap, Choice, Config, Event, Fired, Instance, LoadError, Outcome, Program, RunFile,
    RunResult, Step, Verdict, Violation, ending, explore_from, fire, instance_line, instances,
    levels, offered, render, run, transitions, view,
};
use serde::Serialize;

use crate::journal::{Action, By, Condition, Entry, JournalError, Level, Opened};

#[derive(Debug)]
pub(crate) struct Session {
    /// `None` before the first `open`.
    pub(crate) run: Option<Run>,
    /// The steps fired, from 0 to the run's length.
    pub(crate) position: usize,
    pub(crate) level: Level,
    pub(crate) setup: Setup,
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
    /// How the run ends: at its last step, or after it for a normal end or
    /// the depth cap.
    pub(crate) outcome: Outcome,
    /// The levels the model has, from the top, then the effect level. Found
    /// once per `open` or fork, as each move and breakpoint reads them.
    ladder: Vec<Rung>,
}

impl Run {
    /// Whether `step`, from 0, is the one that ends the run in a violation:
    /// a model gap, a deadlock, an illegal write or a zero-time cycle, as
    /// `mentalvm` counts them; not a normal end or a cap.
    fn ends_in_violation(&self, step: usize) -> bool {
        step == self.steps.len()
            && !matches!(
                self.outcome,
                Outcome::Normal | Outcome::BoundExceeded { .. }
            )
    }

    /// The choices the bounds offer for the step after `position`, as
    /// `choices` lists them, each with the trace line firing it prints: one
    /// that comes back to a configuration the run passed closes a zero-time
    /// cycle, as `mentalvm run` marks it, the run's configurations to
    /// `position` being all it passed.
    ///
    /// # Errors
    ///
    /// `position` at the run's end, where nothing is offered: after a
    /// violation no configuration follows, after a normal end nothing is
    /// enabled, and the depth cap allows no further step.
    fn offers(&self, program: &Program, position: usize) -> Result<Vec<Offer>, SessionError> {
        if position == self.steps.len() {
            return Err(SessionError::Ended {
                position,
                ending: ending(Some(&self.outcome)),
            });
        }
        let config = &self.configs[position];
        let own = &self.steps[position].choice;
        let offers = (1..).zip(offered(program, &self.bounds, config));
        Ok(offers
            .map(|(number, choice)| {
                let step = match fire(program, config, &choice) {
                    Fired::Next(next, mut step) => {
                        if self.configs[..=position].contains(&next) {
                            step.events.push(Event::Outcome(Outcome::ZeroTimeCycle));
                        }
                        step
                    }
                    Fired::End(_, step) => step,
                };
                let fired = [&self.steps[..position], &[step]].concat();
                let trace = render(program, &fired);
                Offer {
                    number,
                    own: choice == *own,
                    line: (trace.lines().last())
                        .expect("the trace has a line a step")
                        .to_owned(),
                    choice,
                }
            })
            .collect())
    }

    /// The offer of number `k`, from 1, for the step after `position`.
    ///
    /// # Errors
    ///
    /// The run's end, or a number no offer has, with the offers.
    fn chosen(&self, program: &Program, position: usize, k: usize) -> Result<Offer, SessionError> {
        let mut offers = self.offers(program, position)?;
        if k == 0 || k > offers.len() {
            return Err(SessionError::NoChoice {
                k,
                step: position + 1,
                offers,
            });
        }
        Ok(offers.swap_remove(k - 1))
    }

    /// The first offer for the step after `position` other than the run's
    /// own.
    ///
    /// # Errors
    ///
    /// The run's end, or only the run's own choice offered.
    fn flipped(&self, program: &Program, position: usize) -> Result<Offer, SessionError> {
        (self.offers(program, position)?.into_iter())
            .find(|offer| !offer.own)
            .ok_or(SessionError::OnlyOwn { step: position + 1 })
    }

    /// The run that fires `choice` after the run's first `position` steps,
    /// then goes on as `mentalvm run` goes on, with the run's bounds; named
    /// for the fork.
    fn fork(&self, program: &Program, position: usize, choice: Choice) -> Run {
        let schedule = [self.schedule(position), vec![choice]].concat();
        let name = format!("{} forked at {position}", self.name);
        replayed(program, name, &self.bounds, &schedule).expect(
            "the run's own choices, then one the bounds offer after them, replay as matched",
        )
    }

    /// The run as `save` writes it, a run file of the model of hash
    /// `model`: every step's choice, and how the run ended.
    pub(crate) fn saved(&self, model: String) -> RunFile {
        RunFile {
            model,
            bounds: self.bounds.clone(),
            binding: BTreeMap::new(),
            schedule: self.schedule(self.steps.len()),
            result: RunResult::of(&self.outcome),
        }
    }

    /// The choices of the run's first `position` steps.
    fn schedule(&self, position: usize) -> Vec<Choice> {
        (self.steps[..position].iter())
            .map(|step| step.choice.clone())
            .collect()
    }
}

/// What `search` found from the position: how much it explored within the
/// run's bounds, whether a cap stopped it, and the violations.
#[derive(Debug, Serialize)]
pub(crate) struct Found {
    #[serde(skip)]
    run: String,
    #[serde(skip)]
    bounds: Bounds,
    pub(crate) position: usize,
    /// The run's steps.
    pub(crate) length: usize,
    pub(crate) configurations: u64,
    /// The choices fired.
    pub(crate) transitions: u64,
    /// The most choices on one path the search explored, the prefix's
    /// included; 0 when the prefix itself ends the run, as nothing is
    /// explored then.
    pub(crate) max_depth: u32,
    /// The cap that stopped the search before it explored everything.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) exceeded: Option<Cap>,
    #[serde(skip)]
    pub(crate) witnesses: Vec<Witness>,
}

impl Found {
    /// The run of violation `k`, from 1, as `search --open` opens it, on
    /// the model of hash `model`: the witness's schedule within the run's
    /// bounds, named for the search.
    ///
    /// # Errors
    ///
    /// A number no violation has, with how many the search found.
    pub(crate) fn opened(&self, k: usize, model: String) -> Result<Opened, SessionError> {
        let witness = (k.checked_sub(1))
            .and_then(|index| self.witnesses.get(index))
            .ok_or(SessionError::NoViolation {
                k,
                position: self.position,
                found: self.witnesses.len(),
            })?;
        Ok(Opened {
            name: format!(
                "{} searched from {}: violation {k}",
                self.run, self.position
            ),
            model,
            bounds: self.bounds.clone(),
            schedule: witness.schedule.clone(),
        })
    }
}

/// The first line `search` prints: from where it searched and how much it
/// explored.
impl fmt::Display for Found {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(
            f,
            "searched from step {} of {} within the run's bounds: explored {} configurations \
             and {} transitions, at most {} choices deep",
            self.position, self.length, self.configurations, self.transitions, self.max_depth
        )
    }
}

/// A violation `search` found, as it lists them.
#[derive(Debug, Serialize)]
pub(crate) struct Witness {
    /// From 1, in the search's order.
    pub(crate) number: usize,
    pub(crate) violation: Violation,
    /// The violation and the witness's choices, as `search` prints them.
    line: String,
    /// The witness's choices, the position's prefix included.
    pub(crate) choices: usize,
    /// The prefix, then the path the search found.
    #[serde(skip)]
    pub(crate) schedule: Vec<Choice>,
}

impl fmt::Display for Witness {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.number, self.line)
    }
}

/// The `open` that a `search --open` read the journal's first `read`
/// entries for appends, the journal holding `now` once the search is done:
/// the run of `witness`.
///
/// # Errors
///
/// The journal changed during the search, which held no lock: the session
/// it searched may have moved.
pub(crate) fn opened_after_search(
    read: usize,
    now: &[Entry],
    witness: Opened,
) -> Result<Action, SessionError> {
    if now.len() != read {
        return Err(SessionError::Changed {
            read,
            now: now.len(),
        });
    }
    Ok(Action::Open(witness))
}

/// The action `run` journals on the model of hash `model`: a fresh run,
/// `mentalvm run` of no schedule within the acceptance bounds.
pub(crate) fn fresh(model: String) -> Action {
    Action::Run(Opened {
        name: "run".to_owned(),
        model,
        bounds: Bounds::acceptance(),
        schedule: Vec::new(),
    })
}

/// A choice for the step after the position, as `choices` lists it.
#[derive(Debug, Serialize)]
pub(crate) struct Offer {
    /// From 1, in the order the bounds offer them.
    number: usize,
    choice: Choice,
    /// The trace line firing it prints.
    line: String,
    /// Whether the run fires it.
    own: bool,
}

impl fmt::Display for Offer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let own = if self.own { " (the run's)" } else { "" };
        write!(f, "{}{own}: {}", self.number, self.line)
    }
}

/// One level of a run, as moving reads it.
#[derive(Debug)]
struct Rung {
    level: Level,
    /// The instance holding each step; `None` for a step none holds. At the
    /// effect level each step is one of its own, of no class.
    holders: Vec<Option<Instance>>,
    /// The steps, from 1, where an instance completes, in order: the last
    /// step each holds.
    completions: Vec<usize>,
}

impl Rung {
    fn new(level: Level, holders: Vec<Option<Instance>>) -> Rung {
        let mut completed = HashSet::new();
        let mut completions: Vec<usize> = (0..holders.len())
            .rev()
            .filter(|&index| {
                holders[index]
                    .as_ref()
                    .is_some_and(|instance| completed.insert(&instance.name))
            })
            .map(|index| index + 1)
            .collect();
        completions.reverse();
        Rung {
            level,
            holders,
            completions,
        }
    }

    /// The first completion after `position`; the run's end, `end`, when
    /// none.
    fn after(&self, position: usize, end: usize) -> usize {
        (self.completions.iter().copied())
            .find(|&step| step > position)
            .unwrap_or(end)
    }

    /// The last completion before `position`; 0 when none.
    fn before(&self, position: usize) -> usize {
        (self.completions.iter().copied().rev())
            .find(|&step| step < position)
            .unwrap_or(0)
    }

    /// The steps, from 1, of the instance holding the position's step:
    /// its first and its last; none at 0 or at a step no instance holds.
    fn holding(&self, position: usize) -> Option<(usize, usize)> {
        let holder = position
            .checked_sub(1)
            .and_then(|index| self.holders[index].as_ref())?;
        let held = |index: &usize| {
            self.holders[*index]
                .as_ref()
                .is_some_and(|instance| instance.name == holder.name)
        };
        let mut steps = (0..self.holders.len()).filter(held);
        let first = steps
            .next()
            .expect("the instance holds the position's step");
        Some((first + 1, steps.next_back().unwrap_or(first) + 1))
    }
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
    /// A `goto` past the run's end.
    Past { step: usize, length: usize },
    /// A `delete` of a number no breakpoint has.
    NoBreak { number: usize, breaks: Breaks },
    /// `choices`, `choose` or `flip` at the run's end, `position`, which
    /// ends as `ending` says.
    Ended { position: usize, ending: String },
    /// A `choose` of a number no choice for `step` has.
    NoChoice {
        k: usize,
        step: usize,
        offers: Vec<Offer>,
    },
    /// A `flip` where the bounds offer only the run's own choice for `step`.
    OnlyOwn { step: usize },
    /// A `search --open` of a number no violation the search from
    /// `position` found has.
    NoViolation {
        k: usize,
        position: usize,
        found: usize,
    },
    /// A `search --open` whose journal held `read` entries when the search
    /// began and `now` when it was done.
    Changed { read: usize, now: usize },
    /// A journal line the session cannot take, as a `choose` or `flip`
    /// journaled at a step other than the position.
    Journal(JournalError),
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
            SessionError::Past { step, length } => write!(
                f,
                "the run has no step {step}: go to a step from 0 to {length}"
            ),
            SessionError::NoBreak { number, breaks } if breaks.breaks.is_empty() => write!(
                f,
                "there is no breakpoint {number}: none is set; set one with `mentaldbg break \
                 <condition>`"
            ),
            SessionError::NoBreak { number, breaks } => {
                write!(f, "there is no breakpoint {number}: ")?;
                for (index, numbered) in breaks.breaks.iter().enumerate() {
                    let comma = if index == 0 { "" } else { ", " };
                    write!(f, "{comma}{} {}", numbered.number, numbered.condition)?;
                }
                f.write_str("; delete one by its number")
            }
            SessionError::Ended { position, ending } => write!(
                f,
                "nothing is offered after step {position}, where the run ends: {ending}; go back \
                 first, as with `mentaldbg back-next` or `mentaldbg goto <step>`"
            ),
            SessionError::NoChoice { k, step, offers } => {
                write!(f, "there is no choice {k} for step {step}: ")?;
                f.write_str("choose one by its number, as `mentaldbg choices` lists them:")?;
                for offer in offers {
                    write!(f, "\n{offer}")?;
                }
                Ok(())
            }
            SessionError::OnlyOwn { step } => write!(
                f,
                "no choice but the run's own is offered for step {step}: go to another step to \
                 flip at; `mentaldbg choices` lists a step's choices"
            ),
            SessionError::NoViolation { k, position, found } => write!(
                f,
                "there is no violation {k} in the search from step {position}, which found \
                 {found}: open one by its number, as `mentaldbg search` lists them"
            ),
            SessionError::Changed { read, now } => write!(
                f,
                "the journal changed during the search: it held {read} entries when the search \
                 began and holds {now} now, so the session may have moved; search again"
            ),
            SessionError::Journal(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for SessionError {}

/// What carries over an `open`: a fold of the whole journal, which needs
/// no model, so it holds when the model changed since the last `open`.
#[derive(Clone, Debug, Default)]
pub(crate) struct Setup {
    /// Where the last `cd` went; `None`, the model's root.
    pub(crate) focus: Option<Id>,
    /// In the order `break` set them, numbered from 1.
    pub(crate) breaks: Vec<Condition>,
}

impl Setup {
    /// Takes the part of `action` that carries over an `open`. A `delete` of
    /// a number no breakpoint has, which only a hand-edited journal holds,
    /// removes nothing.
    fn take(&mut self, action: &Action) {
        match action {
            Action::Cd { id } => self.focus.clone_from(id),
            Action::Break(condition) => self.breaks.push(condition.clone()),
            Action::Delete { number } if self.numbered(*number).is_ok() => {
                self.breaks.remove(number - 1);
            }
            _ => {}
        }
    }

    /// The breakpoint of `number`, from 1.
    ///
    /// # Errors
    ///
    /// A number no breakpoint has, with the breakpoints there are.
    pub(crate) fn numbered(&self, number: usize) -> Result<&Condition, SessionError> {
        (number.checked_sub(1))
            .and_then(|index| self.breaks.get(index))
            .ok_or_else(|| SessionError::NoBreak {
                number,
                breaks: self.listed(),
            })
    }

    /// What `delete` of `number` shows: the breakpoint it removes, and
    /// those left.
    ///
    /// # Errors
    ///
    /// A number no breakpoint has, with the breakpoints there are.
    pub(crate) fn deleting(&self, number: usize) -> Result<Deleted, SessionError> {
        let condition = self.numbered(number)?.clone();
        let mut left = self.clone();
        left.take(&Action::Delete { number });
        Ok(Deleted {
            deleted: Numbered { number, condition },
            left: left.listed(),
        })
    }

    /// The breakpoints, as `breaks` lists them.
    pub(crate) fn listed(&self) -> Breaks {
        Breaks {
            breaks: (1..)
                .zip(&self.breaks)
                .map(|(number, condition)| Numbered {
                    number,
                    condition: condition.clone(),
                })
                .collect(),
        }
    }
}

/// The setup `entries`, the whole journal, give.
pub(crate) fn set_up(entries: &[Entry]) -> Setup {
    let mut setup = Setup::default();
    for entry in entries {
        setup.take(&entry.action);
    }
    setup
}

/// The breakpoints, numbered from 1, as `breaks` lists them.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Breaks {
    breaks: Vec<Numbered>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct Numbered {
    number: usize,
    condition: Condition,
}

/// What `delete` shows: the breakpoint it removed, by the number it had,
/// and those left.
#[derive(Debug, Serialize)]
pub(crate) struct Deleted {
    deleted: Numbered,
    #[serde(flatten)]
    left: Breaks,
}

impl fmt::Display for Deleted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Numbered { number, condition } = &self.deleted;
        writeln!(f, "deleted {number} {condition}")?;
        self.left.fmt(f)
    }
}

impl fmt::Display for Breaks {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.breaks.is_empty() {
            return writeln!(f, "no breakpoints");
        }
        for Numbered { number, condition } in &self.breaks {
            writeln!(f, "{number} {condition}")?;
        }
        Ok(())
    }
}

/// A note, pinned to a step of the run it was taken on, and who took it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Noted {
    step: usize,
    by: By,
    text: String,
}

impl Noted {
    /// The action that journals the note.
    pub(crate) fn action(&self) -> Action {
        Action::Note {
            step: self.step,
            text: self.text.clone(),
        }
    }
}

impl fmt::Display for Noted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Noted { step, by, text } = self;
        writeln!(f, "step {step}, by {by}: {text}")
    }
}

/// The index of the last `open` or `run` in `entries`, and the run it
/// opened.
pub(crate) fn last_opened(entries: &[Entry]) -> Option<(usize, &Opened)> {
    (entries.iter().enumerate().rev())
        .find_map(|(index, entry)| entry.action.opened().map(|opened| (index, opened)))
}

/// The notes of the run `entries` last open, in the order they were taken.
/// They belong to their run: a later `open` or `run` starts them over, and
/// a fork keeps only those at steps up to the one it forks at, which both
/// runs share. A fold of the journal alone, which needs no model, so it
/// holds when the model changed since the last `open`. `None` when no run
/// was opened.
pub(crate) fn notes(entries: &[Entry]) -> Option<Vec<Noted>> {
    let (last_open, _) = last_opened(entries)?;
    let mut noted = Vec::new();
    for entry in &entries[last_open..] {
        match &entry.action {
            Action::Note { step, text } => noted.push(Noted {
                step: *step,
                by: entry.by,
                text: text.clone(),
            }),
            Action::Choose { step, .. } | Action::Flip { step } => {
                noted.retain(|note| note.step <= *step);
            }
            _ => {}
        }
    }
    Some(noted)
}

/// The session `entries` give on `program`. An `open` or a `run` starts
/// the run, the position and the level over, so only the entries from the
/// last one count for them; the setup carries over it.
///
/// # Errors
///
/// An entry from the last `open` on that `apply` refuses, or a `choose`
/// or `flip` on a run, journaled at a step other than the position, which
/// only a journal edited by hand holds, as a journal error naming its
/// line: `entries` are the journal's lines, in order.
pub(crate) fn fold(program: &Program, entries: Vec<Entry>) -> Result<Session, SessionError> {
    let last_open = last_opened(&entries).map_or(0, |(index, _)| index);
    let mut session = Session {
        run: None,
        position: 0,
        level: top(program),
        setup: set_up(&entries[..last_open]),
    };
    for (line, entry) in (1..).zip(entries).skip(last_open) {
        let fork = match entry.action {
            Action::Choose { step, .. } => Some(("choose", step)),
            Action::Flip { step } => Some(("flip", step)),
            _ => None,
        };
        if let Some((name, step)) = fork
            && session.run.is_some()
            && step != session.position
        {
            return Err(SessionError::Journal(JournalError {
                line,
                column: 1,
                problem: format!(
                    "the {name} forks the run at step {step}, where the session is at step {}",
                    session.position
                ),
            }));
        }
        session.apply(program, &entry)?;
    }
    Ok(session)
}

impl Session {
    /// Takes the action of `entry`. An action before the first `open`,
    /// which only a hand-edited journal holds, changes nothing. A `choose`
    /// or `flip` forks the run: the run it starts replaces it.
    ///
    /// # Errors
    ///
    /// An `open` of a run whose choices do not all replay as matched, a
    /// level the model lacks, a `goto` past the run's end, or a `choose` or
    /// `flip` the choices offered refuse.
    pub(crate) fn apply(&mut self, program: &Program, entry: &Entry) -> Result<(), SessionError> {
        let position = self.position;
        let started = match (&entry.action, &self.run) {
            (Action::Open(opened) | Action::Run(opened), _) => Some(replayed(
                program,
                opened.name.clone(),
                &opened.bounds,
                &opened.schedule,
            )?),
            (Action::Choose { k, .. }, Some(run)) => {
                let offer = run.chosen(program, position, *k)?;
                Some(run.fork(program, position, offer.choice))
            }
            (Action::Flip { .. }, Some(run)) => {
                let offer = run.flipped(program, position)?;
                Some(run.fork(program, position, offer.choice))
            }
            _ => None,
        };
        if let Some(run) = started {
            self.run = Some(run);
        }
        if let Some(run) = &self.run {
            (self.position, self.level) = land(
                program,
                run,
                self.position,
                self.level,
                &self.setup.breaks,
                &entry.action,
            )?;
        }
        self.setup.take(&entry.action);
        Ok(())
    }

    /// Takes the move, `choose` or `flip` of `entry` on a session with a run
    /// open, as `apply` does, and says where it landed; a move that changes
    /// neither the position nor the level is `Moved::Already`, which is not
    /// journaled.
    ///
    /// # Errors
    ///
    /// A `goto` past the run's end, or a `choose` or `flip` the choices
    /// offered refuse.
    ///
    /// # Panics
    ///
    /// When no run is open: the edge checks that one is before a move.
    pub(crate) fn moved(
        &mut self,
        program: &Program,
        entry: &Entry,
    ) -> Result<Moved, SessionError> {
        let before = (self.position, self.level);
        self.apply(program, entry)?;
        let place = (self.whereabouts(program)).expect("a move is taken on an open run");
        Ok(if (self.position, self.level) == before {
            Moved::Already {
                position: place.position,
                length: place.length,
            }
        } else {
            Moved::To(place)
        })
    }

    /// The choices the bounds offer for the step after the position.
    ///
    /// # Errors
    ///
    /// The position at the run's end.
    ///
    /// # Panics
    ///
    /// When no run is open: the edge checks that one is first.
    pub(crate) fn offers(&self, program: &Program) -> Result<Vec<Offer>, SessionError> {
        (self.run.as_ref())
            .expect("choices are listed on an open run")
            .offers(program, self.position)
    }

    /// What a search from the position finds within the run's bounds: the
    /// run's choices up to the position, then every ordering the bounds
    /// allow.
    ///
    /// # Panics
    ///
    /// When no run is open: the edge checks that one is first.
    pub(crate) fn searched(&self, program: &Program) -> Found {
        let run = (self.run.as_ref()).expect("a search starts from an open run");
        let report = explore_from(program, &run.bounds, &run.schedule(self.position));
        Found {
            run: run.name.clone(),
            bounds: run.bounds.clone(),
            position: self.position,
            length: run.steps.len(),
            configurations: report.counts.configurations,
            transitions: report.counts.transitions,
            max_depth: report.counts.max_depth,
            exceeded: report.exceeded,
            witnesses: (1..)
                .zip(report.violations)
                .map(|(number, (violation, schedule))| Witness {
                    number,
                    line: format!("{violation}: {} choices", schedule.len()),
                    violation,
                    choices: schedule.len(),
                    schedule,
                })
                .collect(),
        }
    }

    /// `text` by `by`, pinned to the position.
    pub(crate) fn note(&self, by: By, text: String) -> Noted {
        Noted {
            step: self.position,
            by,
            text,
        }
    }

    /// Whether the position is the step that ends the run in a violation.
    pub(crate) fn at_violation(&self) -> bool {
        (self.run.as_ref()).is_some_and(|run| run.ends_in_violation(self.position))
    }

    /// Whether a breakpoint holds at the position; none does at 0.
    pub(crate) fn at_break(&self, program: &Program) -> bool {
        self.position > 0
            && (self.run.as_ref())
                .is_some_and(|run| breaks_at(program, run, &self.setup.breaks, self.position))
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

/// What a move shows.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Moved {
    /// The move changed neither the position nor the level, such as `next`
    /// at the run's end.
    Already { position: usize, length: usize },
    /// Where it landed, as `where` shows it.
    #[serde(untagged)]
    To(Place),
}

impl fmt::Display for Moved {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Moved::Already { position, length } => {
                writeln!(f, "already at step {position} of {length}")
            }
            Moved::To(place) => place.fmt(f),
        }
    }
}

/// Where `action` takes a session at `position` and `level` on `run`, a
/// run of `program`, with the breakpoints `breaks`. A move goes by where the
/// instances at a level complete, over the whole run, as the feature spec's
/// table says; a step no instance at the level holds, a redelivery, is
/// passed over. Moving up or down skips the levels the model lacks; up from
/// the top stays there, down from the effect level too. `continue` goes to
/// the nearest step after the position where a breakpoint holds, the run's
/// end when none; `back-continue` to the nearest before it, 0 when none.
///
/// # Errors
///
/// A level the model lacks, or a `goto` past the run's end.
pub(crate) fn land(
    program: &Program,
    run: &Run,
    position: usize,
    level: Level,
    breaks: &[Condition],
    action: &Action,
) -> Result<(usize, Level), SessionError> {
    let end = run.steps.len();
    let at = (run.ladder.iter())
        .position(|rung| rung.level == level)
        .expect("the session's level is one the model has, as `has` checks a level change");
    let here = &run.ladder[at];
    let below = run.ladder.get(at + 1).unwrap_or(here);
    let above = at.checked_sub(1).map(|up| &run.ladder[up]);
    Ok(match action {
        Action::Open(_) | Action::Run(_) => (0, run.ladder[0].level),
        Action::Level(to) => {
            has(program, *to).map_err(SessionError::Level)?;
            (position, *to)
        }
        Action::Next {} => (here.after(position, end), level),
        Action::Step {} => (below.after(position, end), below.level),
        Action::Finish {} => match above {
            None => (end, level),
            Some(above) => {
                let completes = (above.holding(position))
                    .map(|(_, last)| last)
                    .filter(|&last| last > position);
                let landing = completes.unwrap_or_else(|| above.after(position, end));
                (landing, above.level)
            }
        },
        Action::BackNext {} => (here.before(position), level),
        Action::BackStep {} => (below.before(position), below.level),
        Action::BackFinish {} => match above {
            None => (0, level),
            Some(above) => {
                let starts = (above.holding(position)).map(|(first, _)| first - 1);
                let landing = starts.unwrap_or_else(|| above.before(position));
                (landing, above.level)
            }
        },
        Action::Goto { step } if *step > end => {
            return Err(SessionError::Past {
                step: *step,
                length: end,
            });
        }
        Action::Goto { step } => (*step, level),
        Action::Continue {} => {
            let stop = (position + 1..=end).find(|&step| breaks_at(program, run, breaks, step));
            (stop.unwrap_or(end), level)
        }
        Action::BackContinue {} => {
            let stop = (1..position).rfind(|&step| breaks_at(program, run, breaks, step));
            (stop.unwrap_or(0), level)
        }
        Action::Choose { .. } | Action::Flip { .. } => (position + 1, level),
        Action::Cd { .. } | Action::Break(_) | Action::Delete { .. } | Action::Note { .. } => {
            (position, level)
        }
    })
}

/// Whether one of `breaks` holds at `step` of `run`, a run of `program`.
fn breaks_at(program: &Program, run: &Run, breaks: &[Condition], step: usize) -> bool {
    (breaks.iter()).any(|condition| holds(program, run, condition, step))
}

/// Whether `condition` holds at `step`, from 1, of `run`, a run of
/// `program`, as the feature spec's table of break conditions says.
fn holds(program: &Program, run: &Run, condition: &Condition, step: usize) -> bool {
    let fired = &run.steps[step - 1];
    match condition {
        Condition::Var { var, value } => {
            let has = |after: usize| {
                (run.configs.get(after)).is_some_and(|config| {
                    (view(&run.steps[..after], config).stores.values().flatten())
                        .any(|row| row.values.get(var) == Some(value))
                })
            };
            has(step) && !has(step - 1)
        }
        Condition::Transition { var, from, to } => {
            (transitions(program, fired).into_iter()).any(|transition| {
                var.as_ref().is_none_or(|var| transition.var == *var)
                    && transition.from == *from
                    && transition.to == *to
            })
        }
        Condition::Node { id } => {
            let in_move = (run.ladder.iter())
                .find(|rung| rung.level == Level::Move)
                .and_then(|rung| rung.holders[step - 1].as_ref())
                .is_some_and(|instance| instance.classes.contains(id));
            fired.node.as_ref() == Some(id) || in_move
        }
        Condition::Violation => run.ends_in_violation(step),
    }
}

/// The run `name` of `schedule` replayed on `program` within `bounds`, as
/// `mentalvm run` follows it.
fn replayed(
    program: &Program,
    name: String,
    bounds: &Bounds,
    schedule: &[Choice],
) -> Result<Run, SessionError> {
    let replayed = run(program, schedule, bounds);
    if (replayed.verdicts.iter()).any(|verdict| *verdict != Verdict::Matched) {
        return Err(SessionError::Unmatched {
            name,
            verdicts: replayed.verdicts,
        });
    }
    let steps = replayed.steps;
    let ladder = (ladder(program).into_iter())
        .map(|level| {
            let holders = match kind(level) {
                None => (0..steps.len())
                    .map(|index| {
                        Some(Instance {
                            name: index.to_string(),
                            classes: BTreeSet::new(),
                        })
                    })
                    .collect(),
                Some(kind) => (instances(program, &steps, kind))
                    .expect("a level of the model's ladder is one it has"),
            };
            Rung::new(level, holders)
        })
        .collect();
    Ok(Run {
        name,
        bounds: bounds.clone(),
        steps,
        configs: replayed.configs,
        outcome: (replayed.outcome)
            .expect("`mentalvm`'s run goes on until it ends, so it has an outcome"),
        ladder,
    })
}

/// The levels `program` has, from the top, then the effect level, which
/// every model has.
fn ladder(program: &Program) -> Vec<Level> {
    let kinds = levels(program);
    (Level::value_variants().iter().copied())
        .filter(|&level| kind(level).is_none_or(|kind| kinds.contains(&kind)))
        .collect()
}

/// The highest level `program` has: the effect level for a model `mentalc
/// build` found no level in.
fn top(program: &Program) -> Level {
    ladder(program)[0]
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
