//! The backends that answer stage 4's tasks (specification 9.3): the one
//! `--llm` picks, behind one trait, so the round driver asks each the same
//! way.

mod agent_cli;
mod api;
mod replay;
#[cfg(test)]
mod tests;

use std::fmt;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use serde_json::Value;

use crate::Env;
use crate::ledger::Tokens;
use crate::stage4::Task;

pub use agent_cli::AgentCli;
pub use api::Api;
#[cfg(test)]
pub(crate) use replay::Line;
pub use replay::Replay;
#[cfg(test)]
pub(crate) use replay::lines;

/// What answers a round's tasks.
pub trait Backend {
    /// The backend's name, as the call ledger keeps it.
    fn name(&self) -> &'static str;

    /// How many names it asks in one call, at least 1: the driver packs a
    /// round's names into tasks of that many.
    fn pack(&self) -> usize {
        1
    }

    /// One attempt at each task of `round`, in its order, unless the backend
    /// cannot answer at all: then the attempts it has, still in the round's
    /// order, with the error, whose message says how to make it answer, so
    /// the driver keeps what the round already paid for; they may be every
    /// task's, when what failed came after them. A task it was asked but
    /// did not answer is a failed attempt instead.
    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>);
}

/// One call's attempt at a task.
pub struct Attempt {
    /// The key of the task it answers.
    pub task: String,
    pub outcome: Outcome,
    pub tokens: Tokens,
    pub cost_usd: f64,
    /// The LLM that answered, when the backend says; else the ledger keeps
    /// the one the task asks for.
    pub model: Option<String>,
}

pub enum Outcome {
    Answered(Value),
    /// The call gave no answer, such as a refusal or a timeout, for this.
    Failed(String),
}

/// A backend that cannot answer at all, with a message that says how to
/// make it answer.
#[derive(Debug)]
pub struct BackendError(pub String);

impl fmt::Display for BackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for BackendError {}

/// What a backend's error tells the user to do once its cause is fixed.
const RERUN: &str = "build again to reuse every answer already cached";

/// The backend `--llm` picks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Llm {
    /// The coding agent's CLI, `claude -p`.
    AgentCli,
    /// The coding agent running `mentalc`, task by task.
    Agent,
    /// The Anthropic API, with `ANTHROPIC_API_KEY`.
    Api,
    /// The answers of a file, one `{"role","subject","answer"}` line each.
    Replay(PathBuf),
}

impl FromStr for Llm {
    type Err = String;

    fn from_str(given: &str) -> Result<Llm, String> {
        match given {
            "agent-cli" => Ok(Llm::AgentCli),
            "agent" => Ok(Llm::Agent),
            "api" => Ok(Llm::Api),
            _ => match given.strip_prefix("replay=") {
                Some(path) if !path.is_empty() => Ok(Llm::Replay(PathBuf::from(path))),
                _ => Err(format!(
                    "`{given}` is no backend; pass `agent-cli`, `agent`, `api` or \
                     `replay=<file>`, a file of answers"
                )),
            },
        }
    }
}

/// The backend `llm` picks, for the project in `dir`, from which a relative
/// replay file is read; `api` calls the Anthropic API at `base`.
///
/// # Errors
///
/// When `llm` is `agent-cli` and `claude` is not on `PATH`, `api` and
/// `ANTHROPIC_API_KEY` is not set or cannot be sent, or its replay file does
/// not read.
pub(crate) fn open(
    llm: &Llm,
    dir: &Path,
    env: &Env,
    base: &str,
) -> Result<Box<dyn Backend>, BackendError> {
    match llm {
        Llm::AgentCli => Ok(Box::new(AgentCli::new(env.path.as_deref())?)),
        Llm::Agent => Ok(Box::new(Unbuilt {
            name: "agent",
            task: 15,
        })),
        Llm::Api => Ok(Box::new(Api::new(env.api_key.as_deref(), base)?)),
        Llm::Replay(path) => Ok(Box::new(Replay::open(&dir.join(path))?)),
    }
}

// shortcut: the agent backend answers nothing until milestone 4's task 15
// builds it; this goes then.
struct Unbuilt {
    name: &'static str,
    task: u8,
}

impl Backend for Unbuilt {
    fn name(&self) -> &'static str {
        self.name
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let error = BackendError(format!(
            "the `{}` backend is not built yet (milestone 4, task {}), so nothing can answer {}; \
             pass `--llm replay=<file>` with a file of answers, or `--offline` once the cache \
             holds them",
            self.name,
            self.task,
            round[0].about()
        ));
        (Vec::new(), Err(error))
    }
}
