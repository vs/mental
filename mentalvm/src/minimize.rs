//! The minimizer: a witness cut down to the choices it needs, one deletion
//! at a time (V14).

use std::fmt;

use crate::load::Program;
use crate::replay::{Verdict, fill, replay};
use crate::search::{Bounds, Violation};
use crate::step::{Cap, Choice, Outcome};
use crate::trace::ending;

/// Why `minimize` gives no fixpoint.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MinimizeError {
    /// The schedule does not replay to its violation: a choice did not
    /// match, or the run ended otherwise or not at all.
    NotReproduced {
        violation: Box<Violation>,
        verdicts: Vec<Verdict>,
        outcome: Option<Box<Outcome>>,
    },
    /// The round cap ended the minimizer before a round deleted nothing;
    /// `best`, the shortest schedule it found, replays to the violation.
    Exceeded { best: Vec<Choice> },
}

impl fmt::Display for MinimizeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MinimizeError::NotReproduced {
                violation,
                verdicts,
                outcome,
            } => write!(
                f,
                "the witness does not replay to {violation}: {} of {} choices matched and {}; \
                 the minimizer takes only a schedule that replays to its violation: replay it to \
                 see where it diverges, and report a witness search found as a mentalvm bug",
                (verdicts.iter())
                    .filter(|verdict| **verdict == Verdict::Matched)
                    .count(),
                verdicts.len(),
                ending(outcome.as_deref())
            ),
            MinimizeError::Exceeded { best } => write!(
                f,
                "the minimizer reached its round cap before the witness stopped shrinking; it \
                 kept the shortest witness found, of {} choices: raise the cap with {}",
                best.len(),
                Cap::Minimize.flag()
            ),
        }
    }
}

impl std::error::Error for MinimizeError {}

/// Cuts `schedule` down to the choices that `violation` needs. A round
/// tries deleting each choice, left to right, and keeps a deletion while
/// the run `fill` gives for the rest still ends in `violation`, its whole
/// identity; rounds repeat until one deletes nothing. The input and the
/// result are both replayed.
///
/// # Errors
///
/// `NotReproduced` when `schedule` does not replay to `violation`, and
/// `Exceeded` when `bounds.max_rounds` rounds all deleted something.
pub(crate) fn minimize(
    program: &Program,
    schedule: &[Choice],
    violation: &Violation,
    bounds: &Bounds,
) -> Result<Vec<Choice>, MinimizeError> {
    reproduce(program, schedule, bounds, violation)?;
    let mut best = schedule.to_vec();
    let mut rounds = 0;
    let fixpoint = loop {
        if rounds == bounds.max_rounds {
            break false;
        }
        rounds += 1;
        let before = best.len();
        let mut index = 0;
        while index < best.len() {
            let mut candidate = best.clone();
            candidate.remove(index);
            let (choices, outcome) = fill(program, &candidate, bounds);
            if outcome.as_ref().and_then(Violation::of).as_ref() == Some(violation) {
                best = choices;
            } else {
                index += 1;
            }
        }
        if best.len() == before {
            break true;
        }
    };
    reproduce(program, &best, bounds, violation)?;
    if fixpoint {
        Ok(best)
    } else {
        Err(MinimizeError::Exceeded { best })
    }
}

/// Replays `schedule`: every choice must match and the run end in
/// `violation` (V21).
///
/// # Errors
///
/// `NotReproduced` with the verdicts and the outcome when it does not.
pub fn reproduce(
    program: &Program,
    schedule: &[Choice],
    bounds: &Bounds,
    violation: &Violation,
) -> Result<(), MinimizeError> {
    let replayed = replay(program, schedule, bounds);
    let matched = (replayed.verdicts.iter()).all(|verdict| *verdict == Verdict::Matched);
    if matched && replayed.outcome.as_ref().and_then(Violation::of).as_ref() == Some(violation) {
        Ok(())
    } else {
        Err(MinimizeError::NotReproduced {
            violation: Box::new(violation.clone()),
            verdicts: replayed.verdicts,
            outcome: replayed.outcome.map(Box::new),
        })
    }
}

#[cfg(test)]
mod tests;
