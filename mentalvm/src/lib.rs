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
pub use load::{FILES, LoadError, ModelFiles, Program, load};
pub use minimize::{MinimizeError, reproduce};
pub use replay::Verdict;
pub use run::{
    RunFile, RunFileError, RunResult, from_json, model_hash, to_json, witness_file_name,
};
pub use search::{Bounds, Counts, OutcomeKind, Report, Violation, explore};
pub use step::{
    ActivationId, ActivationView, Answer, Cap, ChannelView, Choice, Config, Env, Fired, Gap,
    LockView, MessageId, Outcome, PendingWrite, Row, RowId, RowView, Sched, Sender, StepId, View,
    enabled, fire, initial, is_preemption, view,
};
pub use trace::{Event, Step, render};
