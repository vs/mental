//! Search: every ordering of the choices the bounds allow, depth first over
//! cloned configurations, each configuration explored once; in check mode,
//! the map check of every step.

use std::collections::{BTreeMap, BTreeSet};

use clap::Args;
use mental_model::{Id, TransitionFrom, Written};
use serde::{Deserialize, Serialize};

use crate::levels::{Breach, reached, run_check};
use crate::load::{ActorKind, Program};
use crate::minimize::{MinimizeError, minimize};
use crate::step::{
    Cap, Choice, Config, Env, Fired, Gap, MessageId, Outcome, Sched, Sender, enabled, fire,
    initial, is_preemption,
};

/// How far search goes: the search bounds remove the choices that would
/// pass them, and the hard caps end the search. Each is a flag of
/// `mentalvm search`, which defaults to its [`Bounds::acceptance`] value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Args)]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    /// A client's sends.
    #[arg(long, default_value_t = Bounds::acceptance().requests)]
    pub requests: u32,
    /// A clock's sends.
    #[arg(long, default_value_t = Bounds::acceptance().schedule_firings)]
    pub schedule_firings: u32,
    /// An operator's sends.
    #[arg(long, default_value_t = Bounds::acceptance().commands)]
    pub commands: u32,
    /// The activations of one port alive at once.
    #[arg(long, default_value_t = Bounds::acceptance().activations_per_port)]
    pub activations_per_port: u32,
    /// Redeliveries, of all messages together.
    #[arg(long, default_value_t = Bounds::acceptance().duplicates)]
    pub duplicates: u32,
    /// Choices that switch away from an activation that could step on.
    #[arg(long, default_value_t = Bounds::acceptance().preemptions)]
    pub preemptions: u32,
    /// An activation's turns of one loop that does not turn once per row.
    #[arg(long, default_value_t = Bounds::acceptance().turns)]
    pub turns: u32,
    /// The sends back to its own port in a message's line of senders.
    #[arg(long, default_value_t = Bounds::acceptance().retries)]
    pub retries: u32,
    /// The choices on one path.
    #[arg(long, default_value_t = Bounds::acceptance().max_depth)]
    pub max_depth: u32,
    /// The configurations explored.
    #[arg(long, default_value_t = Bounds::acceptance().max_configurations)]
    pub max_configurations: u64,
    /// The minimizer's rounds over one witness.
    #[arg(long, default_value_t = Bounds::acceptance().max_rounds)]
    pub max_rounds: u32,
}

impl Bounds {
    /// Spec 12.3's bounds plus the schedule firing the lost update needs.
    #[must_use]
    pub fn acceptance() -> Bounds {
        Bounds {
            requests: 1,
            schedule_firings: 1,
            commands: 0,
            activations_per_port: 2,
            duplicates: 1,
            preemptions: 1,
            turns: 1,
            retries: 1,
            max_depth: 10_000,
            max_configurations: 1_000_000,
            max_rounds: 100,
        }
    }

    /// The map check's bounds: one send per actor kind, one activation per
    /// port, no duplicate and no preemption, with the acceptance turns and
    /// retries. With [`Mode::Check`], an actor sends only when every goal
    /// is at rest.
    #[must_use]
    pub(crate) fn sequential(max_depth: u32, max_configurations: u64) -> Bounds {
        Bounds {
            requests: 1,
            schedule_firings: 1,
            commands: 1,
            activations_per_port: 1,
            duplicates: 0,
            preemptions: 0,
            max_depth,
            max_configurations,
            ..Bounds::acceptance()
        }
    }

    fn sends(&self, kind: ActorKind) -> u32 {
        match kind {
            ActorKind::Client => self.requests,
            ActorKind::Operator => self.commands,
            ActorKind::Clock => self.schedule_firings,
        }
    }
}

/// How much a search explored.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub configurations: u64,
    /// The choices fired.
    pub transitions: u64,
    /// The most choices on one path.
    pub max_depth: u32,
}

/// The outcomes that are violations.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OutcomeKind {
    ModelGap,
    Deadlock,
    IllegalWrite,
    ZeroTimeCycle,
}

/// What a violation is, whatever the run that shows it: the outcome's kind,
/// and the state variable, the transition and the writing effect where it
/// has them; `by` names the port of an unwired send.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Violation {
    pub kind: OutcomeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub var: Option<Id>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<TransitionFrom>,
    /// `None` also for a write of a value the model cannot name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Written>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<Id>,
}

impl Violation {
    /// The violation a run that ends in `outcome` shows; `None` for an
    /// outcome that is not one.
    pub(crate) fn of(outcome: &Outcome) -> Option<Violation> {
        let kind = |kind| Violation {
            kind,
            var: None,
            from: None,
            to: None,
            by: None,
        };
        Some(match outcome {
            Outcome::ModelGap(Gap::Unwired { port, .. }) => Violation {
                by: Some(port.clone()),
                ..kind(OutcomeKind::ModelGap)
            },
            Outcome::ModelGap(Gap::Rowless { var, by }) => Violation {
                var: Some(var.clone()),
                by: Some(by.clone()),
                ..kind(OutcomeKind::ModelGap)
            },
            Outcome::Deadlock { .. } => kind(OutcomeKind::Deadlock),
            Outcome::IllegalWrite { var, from, to, by } => Violation {
                kind: OutcomeKind::IllegalWrite,
                var: Some(var.clone()),
                from: Some(from.clone()),
                to: to.clone(),
                by: Some(by.clone()),
            },
            Outcome::ZeroTimeCycle => kind(OutcomeKind::ZeroTimeCycle),
            Outcome::BoundExceeded { .. } | Outcome::Normal => return None,
        })
    }
}

impl Cap {
    /// The `mentalvm search` flag that raises the cap.
    #[must_use]
    pub fn flag(self) -> &'static str {
        match self {
            Cap::Depth => "--max-depth",
            Cap::Configurations => "--max-configurations",
            Cap::Minimize => "--max-rounds",
        }
    }
}

/// What a search found: each violation with the first run that showed it,
/// in violation order; [`explore`] minimizes and replays each run, and
/// [`explore_from`] keeps it as found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub bounds: Bounds,
    pub violations: Vec<(Violation, Vec<Choice>)>,
    pub counts: Counts,
    /// The hard cap that ended the search before it explored everything
    /// or, when none did, the minimizer's round cap, which left a witness
    /// it had not finished shrinking.
    pub exceeded: Option<Cap>,
}

/// Searches every ordering of the choices `bounds` allow, until done or a
/// hard cap, then minimizes each witness. A configuration that comes back
/// on its own path is a zero-time cycle.
#[must_use]
pub fn explore(program: &Program, bounds: &Bounds) -> Report {
    walk(program, bounds, Mode::Search).report
}

/// Searches as [`explore`] does from the configuration `prefix` leads to,
/// fired from `initial`: the prefix's configurations count as on the
/// path, so a choice back into one is a zero-time cycle, and its choices
/// count against `max_depth`. Each witness is `prefix` and the path found,
/// not minimized, since the minimizer may drop the prefix's choices. A
/// prefix that ends the run, a choice back into a configuration it passed
/// included, reports its violation, with the prefix as the witness, and
/// explores nothing.
///
/// # Panics
///
/// When a choice of `prefix` is not one `enabled` offers where it fires,
/// as [`fire`] does.
#[must_use]
pub fn explore_from(program: &Program, bounds: &Bounds, prefix: &[Choice]) -> Report {
    let mut search = Search::new(program, bounds, Mode::Search);
    let exceeded = 'search: {
        let mut config = initial(program);
        for (index, choice) in prefix.iter().enumerate() {
            let fired = fire(program, &config, choice);
            search.visited.insert(config, true);
            let end = match fired {
                Fired::Next(next, _) if !search.visited.contains_key(&next) => {
                    config = next;
                    continue;
                }
                Fired::Next(..) => Outcome::ZeroTimeCycle,
                Fired::End(outcome, _) => outcome,
            };
            search.report(&end, &prefix[..index], choice.clone());
            break 'search None;
        }
        search.run(config, prefix.to_vec()).err()
    };
    Report {
        bounds: bounds.clone(),
        violations: search.found.into_iter().collect(),
        counts: search.counts,
        exceeded,
    }
}

/// What the explorer does at each step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Mode {
    /// Look for violations.
    Search,
    /// Run the map check: an actor sends only when every goal is at rest,
    /// and each step fired must pass the run check.
    Check,
}

/// What a walk of the explorer found: the search's report, its violations
/// left out in check mode; the first step that failed the run check, with
/// the choices that led to it; and the outcome, goal and move classes the
/// steps reached, in check mode.
pub(crate) struct Walk {
    pub(crate) report: Report,
    pub(crate) breach: Option<(Breach, Vec<Choice>)>,
    pub(crate) reached: BTreeSet<Id>,
}

/// Explores every ordering of the choices `bounds` allow in `mode`, until
/// done, a hard cap or, in check mode, the first breach; in search mode,
/// then minimizes each witness.
///
/// # Panics
///
/// When a witness does not replay to its violation, which no search does:
/// replay steps the same `initial`, `enabled` and `fire`.
pub(crate) fn walk(program: &Program, bounds: &Bounds, mode: Mode) -> Walk {
    let mut search = Search::new(program, bounds, mode);
    let mut exceeded = search.run(initial(program), Vec::new()).err();
    if mode == Mode::Check {
        search.found.clear();
    }
    let violations = (search.found.into_iter())
        .map(|(violation, witness)| {
            let minimized = match minimize(program, &witness, &violation, bounds) {
                Err(MinimizeError::Exceeded { best }) => {
                    exceeded.get_or_insert(Cap::Minimize);
                    best
                }
                minimized => minimized.expect("a witness search found replays to its violation"),
            };
            (violation, minimized)
        })
        .collect();
    Walk {
        report: Report {
            bounds: bounds.clone(),
            violations,
            counts: search.counts,
            exceeded,
        },
        breach: search.breach,
        reached: search.reached,
    }
}

struct Search<'a> {
    program: &'a Program,
    bounds: &'a Bounds,
    mode: Mode,
    /// Each configuration explored or passed by the prefix the search
    /// starts after, and whether it is on the current path.
    // shortcut: each configuration is kept whole, about 18 KB, so
    // report-jobs at the acceptance bounds peaks near 11 GB in release; its
    // causal IDs nest, and every `RowId` and `MessageId` copies the chain of
    // `Id` strings under it. Share that chain behind `Arc` (serde's `rc`
    // feature), or keep a fingerprint of each configuration, when a model
    // larger than report-jobs is searched.
    visited: BTreeMap<Config, bool>,
    found: BTreeMap<Violation, Vec<Choice>>,
    counts: Counts,
    breach: Option<(Breach, Vec<Choice>)>,
    reached: BTreeSet<Id>,
}

/// A configuration on the current path, with the choices still to try.
struct Frame {
    config: Config,
    choices: std::vec::IntoIter<Choice>,
}

impl<'a> Search<'a> {
    fn new(program: &'a Program, bounds: &'a Bounds, mode: Mode) -> Search<'a> {
        Search {
            program,
            bounds,
            mode,
            visited: BTreeMap::new(),
            found: BTreeMap::new(),
            counts: Counts::default(),
            breach: None,
            reached: BTreeSet::new(),
        }
    }

    /// Explores from `start`, which the choices `trail` lead to.
    fn run(&mut self, start: Config, mut trail: Vec<Choice>) -> Result<(), Cap> {
        let mut path = vec![self.enter(start)?];
        while let Some(frame) = path.last_mut() {
            let Some(choice) = frame.choices.next() else {
                let frame = path
                    .pop()
                    .expect("the loop runs while the path has a frame");
                self.visited.insert(frame.config, false);
                trail.pop();
                continue;
            };
            let depth = u32::try_from(trail.len())
                .expect("a path is no longer than `max_depth` or its prefix");
            if depth >= self.bounds.max_depth {
                return Err(Cap::Depth);
            }
            self.counts.transitions += 1;
            self.counts.max_depth = self.counts.max_depth.max(depth + 1);
            let fired = fire(self.program, &frame.config, &choice);
            if let Fired::Next(config, _) = &fired
                && config.most_turns(self.program) > self.bounds.turns
            {
                continue;
            }
            if self.mode == Mode::Check {
                let (Fired::End(_, step) | Fired::Next(_, step)) = &fired;
                if let Some(breach) = run_check(self.program, step) {
                    self.breach = Some((breach, [trail.as_slice(), &[choice]].concat()));
                    return Ok(());
                }
                self.reached
                    .extend(reached(self.program, step).into_iter().cloned());
            }
            match fired {
                Fired::End(outcome, _) => self.report(&outcome, &trail, choice),
                Fired::Next(config, _) => {
                    if let Some(on_path) = self.visited.get(&config) {
                        if *on_path {
                            self.report(&Outcome::ZeroTimeCycle, &trail, choice);
                        }
                        continue;
                    }
                    path.push(self.enter(config)?);
                    trail.push(choice);
                }
            }
        }
        Ok(())
    }

    /// Keeps the first witness of the violation `outcome` shows: the path to
    /// it and the choice that ends the run or, for a zero-time cycle, comes
    /// back.
    fn report(&mut self, outcome: &Outcome, trail: &[Choice], choice: Choice) {
        let violation = Violation::of(outcome).expect("search ends a run only in a violation");
        self.found.entry(violation).or_insert_with(|| {
            let mut witness = trail.to_vec();
            witness.push(choice);
            witness
        });
    }

    /// Marks a new configuration explored and on the path.
    fn enter(&mut self, config: Config) -> Result<Frame, Cap> {
        if self.counts.configurations == self.bounds.max_configurations {
            return Err(Cap::Configurations);
        }
        self.counts.configurations += 1;
        self.visited.insert(config.clone(), true);
        let choices = offered_in(self.program, self.bounds, &config, self.mode).into_iter();
        Ok(Frame { config, choices })
    }
}

/// The choices search tries at `config`, in its order: those `config`
/// enables that keep within `bounds`, those that preempt last, as
/// [`offered_in`] gives them in search mode.
#[must_use]
pub fn offered(program: &Program, bounds: &Bounds, config: &Config) -> Vec<Choice> {
    offered_in(program, bounds, config, Mode::Search)
}

/// The choices `config` enables that keep within the search bounds, those
/// that preempt last: a send past its actor's bound or into a port at its
/// bound of activations, a redelivery past the duplicates, a delivery into
/// such a port or past the retries, and a preemption past the preemptions;
/// in check mode, also a send while a goal is live: an activation runs or
/// a message waits in a channel. The turn bound needs the choice fired:
/// search drops what passes it.
pub(crate) fn offered_in(
    program: &Program,
    bounds: &Bounds,
    config: &Config,
    mode: Mode,
) -> Vec<Choice> {
    let has_room = |port: &Id| {
        let live = config.activations.keys().filter(|id| id.port == *port);
        live.count() < bounds.activations_per_port as usize
    };
    let within = |choice: &Choice| match choice {
        Choice::Env(Env::Send { actor, port }) => {
            let sent = config.budgets.sends.get(actor).copied().unwrap_or(0);
            may_send(config, mode) && sent < bounds.sends(program.actors[actor].0) && has_room(port)
        }
        Choice::Env(Env::Redeliver(_)) => {
            config.budgets.copies.values().sum::<u32>() < bounds.duplicates
        }
        Choice::Sched(Sched::Deliver(message)) => {
            let (wire, _) = (config.channels.iter())
                .find(|(_, channel)| channel.queued.contains_key(message))
                .expect("an enabled delivery names a queued message");
            let to = &program.wires[wire].to;
            has_room(to) && retries(message, to) <= bounds.retries
        }
        Choice::Sched(Sched::Move(_))
        | Choice::Env(Env::Answer { .. })
        | Choice::Data { .. }
        | Choice::Pick { .. } => true,
    };
    let preempting = config.budgets.preemptions < bounds.preemptions;
    let (mut free, preempts): (Vec<Choice>, Vec<Choice>) = (enabled(program, config).into_iter())
        .filter(within)
        .partition(|choice| !is_preemption(config, choice));
    if preempting {
        free.extend(preempts);
    }
    free
}

/// Whether an actor may send in `config`: always in search mode; in check
/// mode, only while every goal is at rest: no activation runs and no
/// message waits in a channel.
pub(crate) fn may_send(config: &Config, mode: Mode) -> bool {
    match mode {
        Mode::Search => true,
        Mode::Check => {
            config.activations.is_empty()
                && (config.channels.values()).all(|channel| channel.queued.is_empty())
        }
    }
}

/// How many times the line of senders of `message`, sent to `to`, sent
/// back to `to` from an activation of `to`.
fn retries(message: &MessageId, to: &Id) -> u32 {
    match &message.from {
        Sender::Activation(sender) if sender.port == *to => 1 + retries(&sender.message, to),
        Sender::Actor(_) | Sender::Activation(_) => 0,
    }
}

#[cfg(test)]
pub(crate) mod tests;
