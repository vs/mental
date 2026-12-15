//! The `api` backend (specification 9.3): each round one Message Batch of
//! Messages API requests, sent with `ANTHROPIC_API_KEY`, each answer held to
//! its task's schema by structured outputs.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: the network edge of the `api` backend"
)]

#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use ureq::Agent;

use super::{Attempt, Backend, BackendError, Outcome, RERUN};
use crate::ledger::Tokens;
use crate::stage4::Task;

/// The API version every request names.
const VERSION: &str = "2026-10-21";
/// The output tokens one answer may take, thinking included.
const MAX_TOKENS: u32 = 16_000;
const CONNECT: Duration = Duration::from_secs(10);
/// How long one request may take, its body read included.
const TIMEOUT: Duration = Duration::from_mins(10);
/// How many times a failed request is sent again.
const RETRIES: u32 = 2;
/// The wait before the first retry the API gives no `retry-after` for,
/// doubled for each one after.
const BACKOFF: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_mins(1);
/// The polls before a batch is given up on: 25 hours at one a minute, an
/// hour past the 24 h at which the batch expires, so the expired batch's
/// results are still read once it has ended.
const POLLS: u32 = 25 * 60;

const CREATING: &str = "creating the round's batch";

/// The Anthropic API at `base`, called with `key`.
pub struct Api {
    agent: Agent,
    key: String,
    base: String,
    poll: Duration,
    polls: u32,
}

/// A batch as the API describes it.
#[derive(Deserialize)]
struct Batch {
    id: String,
    processing_status: String,
    results_url: Option<String>,
}

/// The error the API answers a failed request or a lost task with.
#[derive(Deserialize)]
struct Refusal {
    error: Detail,
}

#[derive(Deserialize)]
struct Detail {
    #[serde(rename = "type")]
    kind: String,
    message: String,
}

/// One line of a batch's results.
#[derive(Deserialize)]
struct Line {
    custom_id: String,
    result: Ended,
}

/// How one request of a batch ended.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Ended {
    Succeeded { message: Message },
    Errored { error: Refusal },
    Canceled,
    Expired,
}

#[derive(Deserialize)]
struct Message {
    model: String,
    content: Vec<Block>,
    stop_reason: Option<String>,
    usage: Usage,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Block {
    Text {
        text: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct Usage {
    #[serde(rename = "input_tokens")]
    input: u64,
    #[serde(rename = "cache_creation_input_tokens")]
    cache_creation: Option<u64>,
    #[serde(rename = "cache_read_input_tokens")]
    cache_read: Option<u64>,
    #[serde(rename = "output_tokens")]
    output: u64,
}

/// An LLM's list prices, in dollars per million tokens.
#[derive(Clone, Copy)]
struct Rates {
    input: f64,
    output: f64,
    /// A cache read's price, as a share of the input price.
    read: f64,
    /// The prompt tokens above which the input and output prices are
    /// these instead.
    long: Option<(u64, f64, f64)>,
}

/// A five-minute cache write's price, as a share of the input price.
const WRITE: f64 = 1.25;
/// A batch's share of the list price.
const BATCH: f64 = 0.5;

/// The price of `model`, one of the models stage 4 asks for.
fn rates(model: &str) -> Option<Rates> {
    match model {
        "claude-haiku-5-5" => Some(Rates {
            input: 0.10,
            output: 0.50,
            read: 0.1,
            long: Some((100_000, 0.50, 2.50)),
        }),
        "claude-sonnet-5-5" => Some(Rates {
            input: 2.0,
            output: 10.0,
            read: 0.05,
            long: None,
        }),
        _ => None,
    }
}

impl Rates {
    /// The dollars a batch request that used `usage` costs.
    #[expect(
        clippy::cast_precision_loss,
        reason = "a call's token counts stay far below 2^52, where f64 is exact"
    )]
    fn cost(self, usage: &Usage) -> f64 {
        let write = usage.cache_creation.unwrap_or(0);
        let read = usage.cache_read.unwrap_or(0);
        let prompt = usage.input + write + read;
        let (input, output) = match self.long {
            Some((above, input, output)) if prompt > above => (input, output),
            _ => (self.input, self.output),
        };
        let list = usage.input as f64 * input
            + write as f64 * input * WRITE
            + read as f64 * input * self.read
            + usage.output as f64 * output;
        list * BATCH / 1e6
    }
}

/// Whether a request that got `status`, and `x-should-retry` as `says`,
/// is sent again: a `repeatable` one, which changes nothing, on any
/// status the API may clear; one that creates a batch only on 429 and
/// 529, which created nothing. `says` decides over the status, but never
/// makes a creation repeatable.
fn retried(status: u16, says: Option<bool>, repeatable: bool) -> bool {
    let shed = matches!(status, 429 | 529);
    match says {
        Some(false) => false,
        _ if !repeatable => shed,
        Some(true) => true,
        None => shed || matches!(status, 408 | 409 | 500..=599),
    }
}

/// How many attempts a message names after `retries`, if any.
fn after(retries: u32) -> String {
    if retries == 0 {
        String::new()
    } else {
        format!(", after {} attempts", retries + 1)
    }
}

/// The error of an answer of `status` with the body `text` to a request
/// to `url`, while `doing`, after `retries`.
fn refused(status: u16, text: &str, url: &str, doing: &str, retries: u32) -> BackendError {
    let said = match serde_json::from_str::<Refusal>(text) {
        Ok(Refusal { error }) => format!("{status} {}: {}", error.kind, error.message),
        Err(_) => format!("{status}: {}", text.trim()),
    };
    let after = after(retries);
    BackendError(match status {
        401 => format!(
            "the Anthropic API refused ANTHROPIC_API_KEY ({said}) while {doing}; set it to a \
             valid API key, or pass another `--llm`"
        ),
        300..=399 => format!(
            "the Anthropic API answered {url} with a redirect ({said}) while {doing}{after}; \
             mentalc follows none, so the key goes only to the API; {RERUN} once it answers \
             there"
        ),
        _ => format!(
            "the Anthropic API answered {said} while {doing}{after}; {RERUN} once the cause is \
             fixed"
        ),
    })
}

/// `text`, an answer of the API while `doing`, read as a `T`.
fn read<T: DeserializeOwned>(text: &str, doing: &str) -> Result<T, BackendError> {
    serde_json::from_str(text).map_err(|error| {
        BackendError(format!(
            "cannot read the Anthropic API's answer while {doing} ({error}): {text}; {RERUN} \
             once it answers as documented"
        ))
    })
}

/// The batch request that asks `task`.
fn request(task: &Task) -> Value {
    json!({
        "custom_id": task.key,
        "params": {
            "model": task.model,
            "max_tokens": MAX_TOKENS,
            "output_config": {
                "effort": task.effort,
                "format": {"type": "json_schema", "schema": task.schema},
            },
            "system": [{
                "type": "text",
                "text": task.prefix,
                "cache_control": {"type": "ephemeral"},
            }],
            "messages": [{"role": "user", "content": task.slice}],
        },
    })
}

/// The attempt at `task`, priced by `rates`, that `message` gave.
fn attempt(task: &Task, rates: Rates, message: Message) -> Attempt {
    let usage = &message.usage;
    let tokens = Tokens {
        input: usage.input + usage.cache_creation.unwrap_or(0),
        cached: usage.cache_read.unwrap_or(0),
        output: usage.output,
    };
    let failed = |reason: &str| Outcome::Failed(reason.to_owned());
    let outcome = match message.stop_reason.as_deref() {
        Some("refusal") => failed("the LLM refused to answer"),
        Some("max_tokens") => failed("the answer ran past the output token limit"),
        _ => {
            let text: String = (message.content.iter())
                .filter_map(|block| match block {
                    Block::Text { text } => Some(text.as_str()),
                    Block::Other => None,
                })
                .collect();
            match serde_json::from_str(&text) {
                Ok(answer) => Outcome::Answered(answer),
                Err(error) => Outcome::Failed(format!("the answer is not JSON ({error})")),
            }
        }
    };
    Attempt {
        task: task.key.clone(),
        outcome,
        tokens,
        cost_usd: rates.cost(usage),
        model: Some(message.model),
    }
}

/// The attempts `results`, batch `batch`'s results file, gives at `round`,
/// priced by `rates`, matched by `custom_id` and in the round's order;
/// with the error naming each task it gave none, and each line that does
/// not read, names no task of the round or repeats one, of which the first
/// is kept.
fn settle(
    round: &[Task],
    rates: &[Rates],
    batch: &str,
    results: &str,
) -> (Vec<Attempt>, Result<(), BackendError>) {
    let index: BTreeMap<&str, usize> = (round.iter().enumerate())
        .map(|(at, task)| (task.key.as_str(), at))
        .collect();
    let mut ended: Vec<Option<Ended>> = round.iter().map(|_| None).collect();
    let mut unread = Vec::new();
    for (number, text) in (1..).zip(results.lines()) {
        match serde_json::from_str::<Line>(text) {
            Ok(line) => match index.get(line.custom_id.as_str()) {
                Some(&at) if ended[at].is_some() => unread.push(format!(
                    "has a results line {number} naming `{}` again",
                    line.custom_id
                )),
                Some(&at) => ended[at] = Some(line.result),
                None => unread.push(format!(
                    "has a results line {number} naming `{}`, which it did not ask",
                    line.custom_id
                )),
            },
            Err(error) => unread.push(format!(
                "has a results line {number} that does not read ({error})"
            )),
        }
    }
    let mut attempts = Vec::new();
    let mut lost = Vec::new();
    for ((task, rates), ended) in round.iter().zip(rates).zip(ended) {
        let why = match ended {
            Some(Ended::Succeeded { message }) => {
                attempts.push(attempt(task, *rates, message));
                continue;
            }
            Some(Ended::Errored { error }) => {
                format!("{}: {}", error.error.kind, error.error.message)
            }
            Some(Ended::Canceled) => "canceled".to_owned(),
            Some(Ended::Expired) => "expired".to_owned(),
            None => "no result".to_owned(),
        };
        lost.push(format!("{} ({why})", task.about()));
    }
    let mut problems = Vec::new();
    if !lost.is_empty() {
        problems.push(format!("gave no answer to {}", lost.join("; ")));
    }
    problems.extend(unread);
    if problems.is_empty() {
        return (attempts, Ok(()));
    }
    let error = format!("batch {batch} {}; {RERUN}", problems.join("; "));
    (attempts, Err(BackendError(error)))
}

impl Api {
    /// The backend calling the API at `base`, such as
    /// `https://api.anthropic.com`, with `key`.
    ///
    /// # Errors
    ///
    /// When `key` is missing, or empty or holds a character an HTTP header
    /// cannot carry.
    pub fn new(key: Option<&str>, base: &str) -> Result<Api, BackendError> {
        let key = key.ok_or_else(|| {
            BackendError(
                "the `api` backend needs ANTHROPIC_API_KEY, which is not set; set it to an \
                 Anthropic API key, or pass another `--llm`"
                    .to_owned(),
            )
        })?;
        if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(BackendError(
                "ANTHROPIC_API_KEY is empty or holds a character an HTTP header cannot carry; \
                 set it to the API key as the Claude Console shows it"
                    .to_owned(),
            ));
        }
        Ok(Api {
            agent: agent(TIMEOUT),
            key: key.to_owned(),
            base: base.to_owned(),
            poll: POLL,
            polls: POLLS,
        })
    }

    /// The backend polling a batch `every` so long, in place of 1 min, at
    /// most `at_most` times, in place of 25 hours' worth; no retry waits
    /// longer than `every` either.
    #[must_use]
    pub fn with_polls(self, every: Duration, at_most: u32) -> Api {
        Api {
            poll: every,
            polls: at_most,
            ..self
        }
    }

    /// The backend with `timeout` in place of 10 min for one request.
    #[must_use]
    pub fn with_timeout(self, timeout: Duration) -> Api {
        Api {
            agent: agent(timeout),
            ..self
        }
    }

    /// The text of the answer to a POST of `body` to `url`, or a GET with
    /// none, sent again as [`retried`] says, while `doing`.
    fn send(&self, url: &str, body: Option<&str>, doing: &str) -> Result<String, BackendError> {
        let repeatable = body.is_none();
        let mut retries = 0;
        loop {
            let sent = match body {
                Some(body) => (self.agent.post(url))
                    .header("x-api-key", &self.key)
                    .header("anthropic-version", VERSION)
                    .header("content-type", "application/json")
                    .send(body),
                None => (self.agent.get(url))
                    .header("x-api-key", &self.key)
                    .header("anthropic-version", VERSION)
                    .call(),
            };
            let answered = sent.and_then(|mut response| {
                let text = (response.body_mut().with_config())
                    .limit(u64::MAX)
                    .read_to_string()?;
                Ok((response, text))
            });
            let given = match answered {
                Ok((response, text)) if response.status().is_success() => return Ok(text),
                Ok((response, text)) => {
                    let status = response.status().as_u16();
                    let header = |name| response.headers().get(name)?.to_str().ok();
                    let says = header("x-should-retry").and_then(|says| says.parse().ok());
                    if retries == RETRIES || !retried(status, says, repeatable) {
                        return Err(refused(status, &text, url, doing, retries));
                    }
                    header("retry-after").and_then(|seconds| seconds.parse().ok())
                }
                Err(_) if repeatable && retries < RETRIES => None,
                Err(error) => {
                    let again = if repeatable {
                        String::new()
                    } else {
                        "; it is not sent again, since the batch may exist".to_owned()
                    };
                    return Err(BackendError(format!(
                        "cannot reach the Anthropic API at {url} while {doing} ({error}){}{again}; \
                         check the connection, then {RERUN}",
                        after(retries)
                    )));
                }
            };
            let wait = given.map_or(BACKOFF * 2_u32.pow(retries), Duration::from_secs);
            thread::sleep(wait.min(self.poll));
            retries += 1;
        }
    }

    /// Sends `round` as one batch and waits for it to end: its ID and its
    /// results file.
    fn ask(&self, round: &[Task]) -> Result<(String, String), BackendError> {
        let requests: Vec<Value> = round.iter().map(request).collect();
        let body = json!({"requests": requests}).to_string();
        let url = format!("{}/v1/messages/batches", self.base);
        let mut batch: Batch = read(&self.send(&url, Some(&body), CREATING)?, CREATING)?;
        let mut polls = 0;
        while batch.processing_status != "ended" {
            if polls == self.polls {
                return Err(BackendError(format!(
                    "batch {} has not ended after {polls} polls, {:?} apart, so mentalc stops \
                     waiting for it; {RERUN}",
                    batch.id, self.poll
                )));
            }
            thread::sleep(self.poll);
            let checking = format!("checking batch {}", batch.id);
            let url = format!("{url}/{}", batch.id);
            batch = read(&self.send(&url, None, &checking)?, &checking)?;
            polls += 1;
        }
        let results = match batch.results_url {
            Some(results) if results.starts_with(&format!("{}/", self.base)) => results,
            other => {
                return Err(BackendError(format!(
                    "batch {} has ended, but its results URL, {other:?}, is not under {}; \
                     {RERUN}",
                    batch.id, self.base
                )));
            }
        };
        let reading = format!("reading the results of batch {}", batch.id);
        Ok((batch.id, self.send(&results, None, &reading)?))
    }
}

/// The HTTP client of every request, with no proxy, since `mentalc` reads
/// its environment only in `main.rs`, and following no redirect, since
/// `ureq` would send `x-api-key` on to wherever one points.
fn agent(timeout: Duration) -> Agent {
    Agent::config_builder()
        .timeout_connect(Some(CONNECT))
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .proxy(None)
        .max_redirects(0)
        .build()
        .new_agent()
}

impl Backend for Api {
    fn name(&self) -> &'static str {
        "api"
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let priced: Result<Vec<Rates>, BackendError> = (round.iter())
            .map(|task| {
                rates(task.model).ok_or_else(|| {
                    BackendError(format!(
                        "mentalc knows no price for `{}`, which {} asks for, so the `api` \
                         backend cannot count its cost; add its price to \
                         `mentalc/src/backend/api.rs`",
                        task.model,
                        task.about()
                    ))
                })
            })
            .collect();
        match priced.and_then(|rates| Ok((self.ask(round)?, rates))) {
            Ok(((batch, results), rates)) => settle(round, &rates, &batch, &results),
            Err(error) => (Vec::new(), Err(error)),
        }
    }
}
