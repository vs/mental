//! Runs the model `mentalc build` wrote.

#![warn(clippy::panic)]

mod cli;
mod levels;
mod load;
mod minimize;
mod replay;
mod run;
mod search;
mod step;
mod trace;

pub use cli::{Cli, Command, Status, execute, witnesses};
pub use levels::{Breach, CheckReport, check};
pub use load::{FILES, LoadError, ModelFiles, Program, load};
pub use minimize::{MinimizeError, reproduce};
pub use replay::Verdict;
pub use run::{
    RunFile, RunFileError, RunResult, from_json, model_hash, to_json, witness_file_name,
};
pub use search::{Bounds, Counts, OutcomeKind, Report, Violation, explore};
pub use step::{
    ActivationId, Answer, Cap, Choice, Config, Env, Fired, Gap, MessageId, Outcome, Row, RowId,
    Sched, Sender, StepId, enabled, fire, initial, is_preemption,
};
pub use trace::{Event, Step, render};
