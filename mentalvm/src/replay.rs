//! Replay and the concrete run: a stored schedule followed one choice at a
//! time, each choice given a verdict on the model it runs on.

use std::collections::BTreeSet;

use mental_model::Written;

use crate::load::Program;
use crate::search::{Bounds, offered};
use crate::step::{
    ActivationId, Answer, Cap, Choice, Config, Env, Fired, Outcome, Sched, enabled, fire, initial,
};
use crate::trace::{Event, Step};

/// What became of a stored choice on the model it is replayed on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// The configuration enables it, and it fired.
    Matched,
    /// The configuration offers what it decides, but with other values, or
    /// its activation waits for a lock another activation holds.
    Infeasible,
    /// Its kind or position no longer lines up, the run ended before it, or,
    /// for the last choice, the run goes on after it.
    Diverged,
}

/// A schedule followed: a verdict per stored choice, the steps fired, and
/// how the run ended; `None` when replay's run goes on past the schedule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replayed {
    pub verdicts: Vec<Verdict>,
    pub outcome: Option<Outcome>,
    pub steps: Vec<Step>,
}

/// Follows `schedule` on `program`, firing each stored choice it enables
/// and skipping the others.
#[must_use]
pub fn replay(program: &Program, schedule: &[Choice]) -> Replayed {
    let mut walk = Walk::new(program, None);
    walk.follow(schedule);
    if walk.outcome.is_none() {
        if enabled(program, &walk.config).is_empty() {
            walk.outcome = Some(Outcome::Normal);
        } else if let Some(last) = walk.verdicts.last_mut() {
            *last = Verdict::Diverged;
        }
    }
    walk.into()
}

/// Follows `schedule` on `program` as `replay` does, then the first choice
/// `bounds` offer each time, the non-preempting one first, until the run
/// ends, nothing is offered (a normal end) or a hard cap is hit.
#[must_use]
pub fn run(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed {
    let mut walk = Walk::new(program, Some(bounds));
    walk.follow(schedule);
    while walk.outcome.is_none() {
        match offered(program, bounds, &walk.config).first() {
            Some(choice) => walk.fire(&choice.clone()),
            None => walk.outcome = Some(Outcome::Normal),
        }
    }
    walk.into()
}

/// One run, followed a choice at a time.
struct Walk<'a> {
    program: &'a Program,
    /// The hard caps `run` keeps; replay's run is as long as its schedule.
    caps: Option<&'a Bounds>,
    config: Config,
    /// Every configuration the run passed: one it comes back to is a
    /// zero-time cycle.
    passed: BTreeSet<Config>,
    verdicts: Vec<Verdict>,
    outcome: Option<Outcome>,
    steps: Vec<Step>,
}

impl<'a> Walk<'a> {
    fn new(program: &'a Program, caps: Option<&'a Bounds>) -> Walk<'a> {
        let config = initial(program);
        let mut walk = Walk {
            program,
            caps,
            config: config.clone(),
            passed: BTreeSet::new(),
            verdicts: Vec::new(),
            outcome: None,
            steps: Vec::new(),
        };
        walk.enter(config);
        walk
    }

    fn follow(&mut self, schedule: &[Choice]) {
        for choice in schedule {
            let verdict = self.verdict(choice);
            if verdict == Verdict::Matched {
                self.fire(choice);
            }
            self.verdicts.push(verdict);
        }
    }

    fn verdict(&self, choice: &Choice) -> Verdict {
        if self.outcome.is_some() {
            return Verdict::Diverged;
        }
        let offers = enabled(self.program, &self.config);
        if offers.contains(choice) {
            return Verdict::Matched;
        }
        let decision = decision_of(choice);
        let decided_otherwise =
            decision.is_some() && (offers.iter()).any(|offer| decision_of(offer) == decision);
        let waits_for_a_lock = activation_of(choice).is_some_and(|activation| {
            self.config.activations.contains_key(activation)
                && !(offers.iter()).any(|offer| activation_of(offer) == Some(activation))
        });
        if decided_otherwise || waits_for_a_lock {
            Verdict::Infeasible
        } else {
            Verdict::Diverged
        }
    }

    fn fire(&mut self, choice: &Choice) {
        if (self.caps).is_some_and(|bounds| self.steps.len() == bounds.max_depth as usize) {
            self.outcome = Some(Outcome::BoundExceeded { cap: Cap::Depth });
            return;
        }
        match fire(self.program, &self.config, choice) {
            Fired::End(outcome, step) => {
                self.steps.push(step);
                self.outcome = Some(outcome);
            }
            Fired::Next(config, mut step) => {
                if self.passed.contains(&config) {
                    step.events.push(Event::Outcome(Outcome::ZeroTimeCycle));
                    self.outcome = Some(Outcome::ZeroTimeCycle);
                } else {
                    self.enter(config);
                }
                self.steps.push(step);
            }
        }
    }

    fn enter(&mut self, config: Config) {
        let full = |bounds: &Bounds| self.passed.len() as u64 == bounds.max_configurations;
        if self.caps.is_some_and(full) {
            self.outcome = Some(Outcome::BoundExceeded {
                cap: Cap::Configurations,
            });
        } else {
            self.passed.insert(config.clone());
            self.config = config;
        }
    }
}

impl From<Walk<'_>> for Replayed {
    fn from(walk: Walk<'_>) -> Replayed {
        Replayed {
            verdicts: walk.verdicts,
            outcome: walk.outcome,
            steps: walk.steps,
        }
    }
}

/// The activation a choice moves, answers, decides for or grants a lock to.
fn activation_of(choice: &Choice) -> Option<&ActivationId> {
    match choice {
        Choice::Sched(Sched::Move(activation))
        | Choice::Env(Env::Answer { activation, .. })
        | Choice::Data { activation, .. }
        | Choice::Pick { activation, .. } => Some(activation),
        Choice::Sched(Sched::Deliver(_)) | Choice::Env(Env::Send { .. } | Env::Redeliver(_)) => {
            None
        }
    }
}

/// What a `data` choice or an answer decides, with its value left out.
fn decision_of(choice: &Choice) -> Option<Choice> {
    let mut decision = choice.clone();
    match &mut decision {
        Choice::Data { value, .. } => *value = Written::Literal(String::new()),
        Choice::Env(Env::Answer { answer, .. }) => *answer = Answer::Return,
        Choice::Sched(_)
        | Choice::Env(Env::Send { .. } | Env::Redeliver(_))
        | Choice::Pick { .. } => {
            return None;
        }
    }
    Some(decision)
}

#[cfg(test)]
pub(crate) mod tests;
