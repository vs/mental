//! The `agent-cli` backend (specification 9.3): each call a fresh,
//! headless `claude -p`, with no tools and no saved session, in an empty
//! folder outside the repository, its answer held to the task's schema.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: spawns `claude` and makes its temp directory"
)]

use std::collections::BTreeMap;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, Read, Seek, Write};
use std::path::{self, Path, PathBuf};
use std::process::{Command, Output};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;

use super::{Attempt, Backend, BackendError, Outcome, RERUN};
use crate::ledger::Tokens;
use crate::stage4::Task;

/// The names, or step names, one call asks for (specification 9.3).
const PACK: usize = 25;
/// How long one `claude` process may run before it is killed.
const LIMIT: Duration = Duration::from_mins(10);
/// How often a running `claude` is checked on.
const POLL: Duration = Duration::from_millis(20);

/// The user's Claude Code, found on `PATH`, run once per call.
// shortcut: calls run one after another; run a round's calls in parallel
// when a measured build is too slow.
pub struct AgentCli {
    claude: PathBuf,
    /// The `PATH` `claude` was found on, which it runs with.
    path: OsString,
    limit: Duration,
}

/// The JSON `claude -p --output-format json` prints: its result message.
/// Claude Code adds fields from version to version, so the others are
/// not refused.
#[derive(Deserialize)]
struct Reply {
    subtype: String,
    is_error: bool,
    /// The answer as text, or what went wrong.
    #[serde(default)]
    result: String,
    stop_reason: Option<String>,
    #[serde(default)]
    total_cost_usd: f64,
    #[serde(default)]
    usage: Usage,
    #[serde(default, rename = "modelUsage")]
    model_usage: BTreeMap<String, Value>,
    structured_output: Option<Value>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Usage {
    #[serde(rename = "input_tokens")]
    input: u64,
    #[serde(rename = "cache_creation_input_tokens")]
    cache_creation: u64,
    #[serde(rename = "cache_read_input_tokens")]
    cache_read: u64,
    #[serde(rename = "output_tokens")]
    output: u64,
}

impl AgentCli {
    /// The backend running the first executable `claude` on `path`, as a
    /// shell finds it, made absolute so the call's own folder does not
    /// change which one runs.
    ///
    /// # Errors
    ///
    /// When `path` holds no executable `claude`.
    pub fn new(path: Option<&OsStr>) -> Result<AgentCli, BackendError> {
        let found = path.and_then(|path| {
            let mut candidates =
                env::split_paths(path).filter_map(|dir| path::absolute(dir.join("claude")).ok());
            let claude = candidates.find(|candidate| executable(candidate))?;
            Some((claude, path.to_owned()))
        });
        let (claude, path) = found.ok_or_else(|| {
            BackendError(
                "the `agent-cli` backend runs `claude`, and no executable `claude` is on PATH; \
                 install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`"
                    .to_owned(),
            )
        })?;
        Ok(AgentCli {
            claude,
            path,
            limit: LIMIT,
        })
    }

    /// The backend with `limit` in place of 10 min for one `claude`.
    #[must_use]
    pub fn with_limit(self, limit: Duration) -> AgentCli {
        AgentCli { limit, ..self }
    }

    /// One call to `task`: its attempt, or why `claude` cannot answer.
    fn call(&self, task: &Task) -> Result<Attempt, BackendError> {
        let about = task.about();
        let ran = self.run(task).map_err(|error| {
            BackendError(format!(
                "cannot run `{}` for {about} ({error}); check that it runs, then {RERUN}",
                self.claude.display()
            ))
        })?;
        let output = ran.ok_or_else(|| {
            BackendError(format!(
                "`claude` ran past its limit of {:?} on {about} and was killed; {RERUN}",
                self.limit
            ))
        })?;
        let reply: Reply = serde_json::from_slice(&output.stdout).map_err(|error| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            BackendError(format!(
                "`claude` printed no result for {about} ({error}); it exited with {} and wrote \
                 to stderr: {}; check that `claude -p` runs, then {RERUN}",
                output.status,
                stderr.trim()
            ))
        })?;
        let model = match reply.model_usage.keys().collect::<Vec<_>>()[..] {
            [one] => Some(one.clone()),
            _ => None,
        };
        let usage = &reply.usage;
        let tokens = Tokens {
            input: usage.input + usage.cache_creation,
            cached: usage.cache_read,
            output: usage.output,
        };
        let cost_usd = reply.total_cost_usd;
        Ok(Attempt {
            task: task.key.clone(),
            outcome: reply.outcome(&about)?,
            tokens,
            cost_usd,
            model,
        })
    }

    /// Runs `claude` on `task` in a fresh empty folder, the slice on its
    /// stdin and its output in files, so no pipe fills: what it printed,
    /// or `None` when it ran past the limit and was killed.
    fn run(&self, task: &Task) -> io::Result<Option<Output>> {
        let folder = TempDir::new()?;
        let mut stdin = tempfile::tempfile()?;
        stdin.write_all(task.slice.as_bytes())?;
        stdin.rewind()?;
        let (mut stdout, mut stderr) = (tempfile::tempfile()?, tempfile::tempfile()?);
        let schema = serde_json::to_string(&task.schema).expect("a JSON value serializes");
        let mut child = Command::new(&self.claude)
            .args(["-p", "--tools", "", "--no-session-persistence"])
            .args(["--setting-sources", "", "--strict-mcp-config"])
            .args(["--disable-slash-commands", "--model", task.model])
            .args(["--output-format", "json", "--system-prompt", &task.prefix])
            .args(["--json-schema", &schema])
            .current_dir(folder.path())
            .env("PATH", &self.path)
            .stdin(stdin)
            .stdout(stdout.try_clone()?)
            .stderr(stderr.try_clone()?)
            .spawn()?;
        let deadline = Instant::now() + self.limit;
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if Instant::now() >= deadline {
                child.kill()?;
                child.wait()?;
                return Ok(None);
            }
            thread::sleep(POLL);
        };
        let read = |file: &mut File| -> io::Result<Vec<u8>> {
            file.rewind()?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(bytes)
        };
        Ok(Some(Output {
            status,
            stdout: read(&mut stdout)?,
            stderr: read(&mut stderr)?,
        }))
    }
}

/// Whether `file` is a file a shell would run: one with an execute bit.
#[cfg(unix)]
fn executable(file: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

/// Whether `file` is a file, where no execute bit marks what runs.
#[cfg(not(unix))]
fn executable(file: &Path) -> bool {
    file.is_file()
}

impl Reply {
    /// The answer, or why the call gave none; an error when `claude` is
    /// not signed in or failed, which a repair cannot mend.
    fn outcome(self, about: &str) -> Result<Outcome, BackendError> {
        let failed = |reason: &str| Ok(Outcome::Failed(reason.to_owned()));
        match self.stop_reason.as_deref() {
            Some("refusal") => return failed("the LLM refused to answer"),
            Some("max_tokens") => return failed("the answer ran past the output token limit"),
            _ => {}
        }
        if self.subtype == "error_max_structured_output_retries" {
            return failed("`claude` gave no answer that matches the answer schema in its retries");
        }
        if self.is_error && self.result.contains("/login") {
            return Err(BackendError(format!(
                "`claude` is not signed in, so it cannot answer {about}; run `claude` and \
                 `/login`, or pass `--llm api` ({})",
                self.result
            )));
        }
        if self.is_error {
            return Err(BackendError(format!(
                "`claude` failed on {about} ({}: {}); {RERUN} once it runs",
                self.subtype, self.result
            )));
        }
        match self.structured_output {
            Some(answer) => Ok(Outcome::Answered(answer)),
            None => failed("`claude` gave no structured output"),
        }
    }
}

impl Backend for AgentCli {
    fn name(&self) -> &'static str {
        "agent-cli"
    }

    fn pack(&self) -> usize {
        PACK
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let mut attempts = Vec::new();
        for task in round {
            match self.call(task) {
                Ok(attempt) => attempts.push(attempt),
                Err(error) => return (attempts, Err(error)),
            }
        }
        (attempts, Ok(()))
    }
}
