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
    /// The configuration offers what it decides, but with other values, its
    /// activation waits for a lock another activation holds, or it
    /// redelivers a message a channel still holds.
    Infeasible,
    /// Its kind or position no longer lines up, the run ended before it (a
    /// hard cap included), or it is a last choice that matched and the run
    /// goes on after it.
    Diverged,
}

/// A schedule followed: a verdict per stored choice, the steps fired, the
/// configurations the run passed, and how the run ended; `None` when
/// replay's run goes on past the schedule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replayed {
    pub verdicts: Vec<Verdict>,
    pub outcome: Option<Outcome>,
    pub steps: Vec<Step>,
    /// The initial configuration, then the one after each step; none
    /// after a step that ends the run (a violation, a zero-time cycle or
    /// the configurations cap).
    pub configs: Vec<Config>,
}

/// Follows `schedule` on `program` within the hard caps of `bounds`, firing
/// each stored choice it enables and skipping the others. The run ends as
/// `run` would end it: nothing offered is a normal end.
#[must_use]
pub(crate) fn replay(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed {
    let mut walk = Walk::new(program, bounds);
    walk.follow(schedule);
    if walk.next().is_some()
        && let Some(last) = (walk.verdicts.last_mut()).filter(|last| **last == Verdict::Matched)
    {
        *last = Verdict::Diverged;
    }
    walk.into()
}

/// Follows `schedule` on `program` as `replay` does, then the first choice
/// `bounds` offer each time, the non-preempting one first, until the run
/// ends, nothing is offered (a normal end) or a hard cap is hit.
#[must_use]
pub fn run(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed {
    let mut walk = Walk::new(program, bounds);
    walk.follow(schedule);
    while let Some(choice) = walk.next() {
        walk.fire(&choice);
    }
    walk.into()
}

/// The run the minimizer tries for a shortened schedule: each stored choice
/// `bounds` offer fires and the others are skipped, then the first choice
/// they offer, the non-preempting one first, until the run is as long as
/// the schedule. Gives the choices fired and how the run ended; `None`
/// when it goes on past that length.
pub(crate) fn fill(
    program: &Program,
    schedule: &[Choice],
    bounds: &Bounds,
) -> (Vec<Choice>, Option<Outcome>) {
    let mut walk = Walk::new(program, bounds);
    for stored in schedule {
        let Some(offers) = walk.offers() else {
            break;
        };
        if offers.contains(stored) {
            walk.fire(stored);
        }
    }
    while walk.steps.len() < schedule.len()
        && let Some(choice) = walk.next()
    {
        walk.fire(&choice);
    }
    let choices = (walk.steps.iter()).map(|step| step.choice.clone());
    (choices.collect(), walk.outcome)
}

/// One run, followed a choice at a time.
struct Walk<'a> {
    program: &'a Program,
    bounds: &'a Bounds,
    /// The configurations the run stood at, in order; it stands at the
    /// last.
    configs: Vec<Config>,
    /// Every configuration the run passed: one it comes back to is a
    /// zero-time cycle.
    passed: BTreeSet<Config>,
    verdicts: Vec<Verdict>,
    outcome: Option<Outcome>,
    steps: Vec<Step>,
}

impl<'a> Walk<'a> {
    fn new(program: &'a Program, bounds: &'a Bounds) -> Walk<'a> {
        let config = initial(program);
        let mut walk = Walk {
            program,
            bounds,
            configs: vec![config.clone()],
            passed: BTreeSet::new(),
            verdicts: Vec::new(),
            outcome: None,
            steps: Vec::new(),
        };
        walk.pass(config);
        walk
    }

    /// The configuration the run stands at.
    fn config(&self) -> &Config {
        (self.configs.last()).expect("a walk starts at the initial configuration")
    }

    fn follow(&mut self, schedule: &[Choice]) {
        for choice in schedule {
            let mut verdict = self.verdict(choice);
            if verdict == Verdict::Matched {
                if self.deep() {
                    verdict = Verdict::Diverged;
                } else {
                    self.fire(choice);
                }
            }
            self.verdicts.push(verdict);
        }
    }

    /// The choice the run goes on with past its schedule: the first offered.
    fn next(&mut self) -> Option<Choice> {
        self.offers().map(|mut offers| offers.swap_remove(0))
    }

    /// The choices the run may go on with, never empty, the non-preempting
    /// ones first; `None` once it has ended: nothing offered is a normal end,
    /// and the depth cap ends it as bound exceeded.
    fn offers(&mut self) -> Option<Vec<Choice>> {
        if self.outcome.is_some() {
            return None;
        }
        let offers = offered(self.program, self.bounds, self.config());
        if offers.is_empty() {
            self.outcome = Some(Outcome::Normal);
            return None;
        }
        (!self.deep()).then_some(offers)
    }

    /// Ends the run as bound exceeded when it is as deep as the bounds allow,
    /// as search checks before each firing.
    fn deep(&mut self) -> bool {
        let deep = self.steps.len() == self.bounds.max_depth as usize;
        if deep {
            self.outcome = Some(Outcome::BoundExceeded { cap: Cap::Depth });
        }
        deep
    }

    fn verdict(&self, choice: &Choice) -> Verdict {
        if self.outcome.is_some() {
            return Verdict::Diverged;
        }
        let offers = enabled(self.program, self.config());
        if offers.contains(choice) {
            return Verdict::Matched;
        }
        let decision = decision_of(choice);
        let decided_otherwise =
            decision.is_some() && (offers.iter()).any(|offer| decision_of(offer) == decision);
        let waits_for_a_lock = activation_of(choice).is_some_and(|activation| {
            self.config().activations.contains_key(activation)
                && !(offers.iter()).any(|offer| activation_of(offer) == Some(activation))
        });
        let redelivers_a_held_message = matches!(choice, Choice::Env(Env::Redeliver(message))
            if (self.config().channels.values()).any(|channel| channel.held.contains_key(message)));
        if decided_otherwise || waits_for_a_lock || redelivers_a_held_message {
            Verdict::Infeasible
        } else {
            Verdict::Diverged
        }
    }

    fn fire(&mut self, choice: &Choice) {
        match fire(self.program, self.config(), choice) {
            Fired::End(outcome, step) => {
                self.steps.push(step);
                self.outcome = Some(outcome);
            }
            Fired::Next(config, mut step) => {
                if self.passed.contains(&config) {
                    step.events.push(Event::Outcome(Outcome::ZeroTimeCycle));
                    self.outcome = Some(Outcome::ZeroTimeCycle);
                } else if self.pass(config.clone()) {
                    self.configs.push(config);
                }
                self.steps.push(step);
            }
        }
    }

    /// Counts `config` as passed, or ends the run as bound exceeded when
    /// the configurations cap is hit; whether it was counted.
    fn pass(&mut self, config: Config) -> bool {
        let room = (self.passed.len() as u64) < self.bounds.max_configurations;
        if room {
            self.passed.insert(config);
        } else {
            self.outcome = Some(Outcome::BoundExceeded {
                cap: Cap::Configurations,
            });
        }
        room
    }
}

impl From<Walk<'_>> for Replayed {
    fn from(walk: Walk<'_>) -> Replayed {
        Replayed {
            verdicts: walk.verdicts,
            outcome: walk.outcome,
            steps: walk.steps,
            configs: walk.configs,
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
mod tests;
