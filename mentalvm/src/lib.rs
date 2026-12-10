//! Runs the model `mentalc build` wrote.

#![warn(clippy::panic)]

mod load;
mod step;
mod trace;

pub use load::{FILES, LoadError, ModelFiles, Program, load};
pub use step::{
    ActivationId, Answer, Cap, Choice, Config, Env, Fired, Gap, MessageId, Outcome, Row, RowId,
    Sched, Sender, StepId, enabled, fire, initial, is_preemption,
};
pub use trace::{Event, Step, render};
