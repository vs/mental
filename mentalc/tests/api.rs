//! The `api` backend against a stand-in for the Anthropic API: a local
//! listener that records each request and answers it from a script, so no
//! test spends a token or reaches the network.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use mental_model::Id;
use mentalc::backend::{Api, Attempt, Backend, BackendError, Outcome};
use mentalc::ledger::Tokens;
use mentalc::stage4::{Role, Task};
use serde_json::{Value, json};

const BATCH: &str = "msgbatch_01";
const KEY: &str = "sk-ant-test";
const RERUN: &str = "build again to reuse every answer already cached";

/// A request the stand-in received.
struct Request {
    /// Such as `GET /v1/messages/batches/msgbatch_01`.
    line: String,
    /// Each header, its name in lowercase.
    headers: BTreeMap<String, String>,
    body: String,
}

/// How the stand-in answers one request.
enum Reply {
    /// A response with this status, these headers and this body.
    Status(u16, Vec<(&'static str, &'static str)>, String),
    /// None: the connection is held open and never answered.
    Silence,
    /// None: the connection is closed at once.
    HangUp,
    /// A 200 whose `content-length` promises more than the body before the
    /// connection is closed.
    Cut,
}

/// The stand-in, at `base`.
struct Server {
    base: String,
    requests: Arc<Mutex<Vec<Request>>>,
}

impl Server {
    /// A stand-in that answers its requests in turn with `script`, given
    /// its own base URL, and any request past the script with a 500 that
    /// says not to retry.
    fn start(script: impl FnOnce(&str) -> Vec<Reply>) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a local port is free");
        let address = listener
            .local_addr()
            .expect("a bound listener has an address");
        let base = format!("http://{address}");
        let mut replies = script(&base).into_iter();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        thread::spawn(move || {
            let mut held = Vec::new();
            for stream in listener.incoming() {
                let mut stream = stream.expect("the backend connects");
                let request = read(&stream);
                recorded
                    .lock()
                    .expect("no test panics holding the requests")
                    .push(request);
                let unscripted = Reply::Status(
                    500,
                    vec![("x-should-retry", "false")],
                    "a request past the script".to_owned(),
                );
                match replies.next().unwrap_or(unscripted) {
                    Reply::Status(status, headers, body) => {
                        respond(&mut stream, status, &headers, &body);
                    }
                    Reply::Silence => held.push(stream),
                    Reply::HangUp => drop(stream),
                    Reply::Cut => {
                        let cut = "HTTP/1.1 200 Scripted\r\ncontent-length: 100\r\n\
                                   connection: close\r\n\r\n{\"id\":";
                        (stream.write_all(cut.as_bytes())).expect("the backend waits");
                    }
                }
            }
        });
        Server { base, requests }
    }

    /// The request line of each request received so far.
    fn lines(&self) -> Vec<String> {
        let requests = (self.requests.lock()).expect("no test panics holding the requests");
        requests
            .iter()
            .map(|request| request.line.clone())
            .collect()
    }

    /// The backend calling this stand-in with polls `every` apart, at
    /// most `at_most` of them.
    fn api(&self, every: Duration, at_most: u32) -> Api {
        Api::new(Some(KEY), &self.base)
            .expect("a key is given")
            .with_polls(every, at_most)
    }
}

fn read(stream: &TcpStream) -> Request {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("a request line reads");
    let mut headers = BTreeMap::new();
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).expect("a header reads");
        let Some((name, value)) = header.trim_end().split_once(':') else {
            break;
        };
        headers.insert(name.to_ascii_lowercase(), value.trim().to_owned());
    }
    let length = headers
        .get("content-length")
        .map_or(0, |n| n.parse().expect("content-length is a number"));
    let mut body = vec![0; length];
    reader.read_exact(&mut body).expect("the body reads whole");
    let line = line.trim_end().trim_end_matches(" HTTP/1.1").to_owned();
    let body = String::from_utf8(body).expect("a JSON body is UTF-8");
    Request {
        line,
        headers,
        body,
    }
}

fn respond(stream: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &str) {
    let length = body.len();
    let extra: String = (headers.iter())
        .map(|(name, value)| [name, ": ", value, "\r\n"].concat())
        .collect();
    let response = format!(
        "HTTP/1.1 {status} Scripted\r\ncontent-length: {length}\r\nconnection: close\r\n\
         {extra}\r\n{body}"
    );
    (stream.write_all(response.as_bytes())).expect("the backend waits for its answer");
}

/// A 200 with `body`.
fn ok(body: &Value) -> Reply {
    Reply::Status(200, Vec::new(), body.to_string())
}

/// A batch as the API describes it, `processing_status` `status`, with
/// its results under `base` once it has ended.
fn batch(status: &str, base: &str) -> Reply {
    let results = format!("{base}/v1/messages/batches/{BATCH}/results");
    ok(&json!({
        "id": BATCH,
        "type": "message_batch",
        "processing_status": status,
        "results_url": (status == "ended").then_some(results),
    }))
}

/// A batch's results file, one line each.
fn results(lines: &[Value]) -> Reply {
    let text = lines.iter().map(|line| line.to_string() + "\n").collect();
    Reply::Status(200, Vec::new(), text)
}

/// The error the API answers a failed request with.
fn refusal(status: u16, kind: &str, message: &str) -> Reply {
    let body = json!({"type": "error", "error": {"type": kind, "message": message}});
    Reply::Status(status, Vec::new(), body.to_string())
}

/// A result line of `key`'s request, which `model` answered with `text`,
/// stopping for `stop`, after a thinking block.
fn succeeded(key: &str, model: &str, stop: &str, text: &str, usage: &Value) -> Value {
    json!({"custom_id": key, "result": {"type": "succeeded", "message": {
        "id": "msg_01",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [
            {"type": "thinking", "thinking": "", "signature": "c2ln"},
            {"type": "text", "text": text}
        ],
        "stop_reason": stop,
        "stop_sequence": null,
        "usage": usage
    }}})
}

/// The result line of `key`'s request, answered `answer` by Haiku 5.5.
fn answered(key: &str, answer: &Value) -> Value {
    let usage = json!({"input_tokens": 10, "output_tokens": 2});
    succeeded(key, HAIKU, "end_turn", &answer.to_string(), &usage)
}

const HAIKU: &str = "claude-haiku-5-5-20261101";

fn id(text: &str) -> Id {
    Id::parse(text).expect("a valid ID")
}

/// A names task about two records, as Haiku 5.5 at low effort asks it.
fn name() -> Task {
    Task {
        role: Role::Name,
        subject: vec![id("reports/db"), id("reports/db/store:report")],
        prefix: "You name records.\n".into(),
        slice: "<records>\n{\"id\":\"reports/db\"}\n</records>\n".into(),
        schema: json!({"type": "object", "properties": {"names": {"type": "array"}}}),
        key: "name-key".into(),
        model: "claude-haiku-5-5",
        effort: "low",
        tries: 0,
    }
}

/// A summary task, as Sonnet 5.5 at medium effort asks it.
fn summary() -> Task {
    Task {
        role: Role::Summarize,
        subject: vec![id("reports/api/beh:get-report")],
        prefix: "You summarize behaviors.\n".into(),
        slice: "<behavior>get-report</behavior>\n".into(),
        schema: json!({"type": "object", "properties": {"summary": {"type": "string"}}}),
        key: "summary-key".into(),
        model: "claude-sonnet-5-5",
        effort: "medium",
        tries: 0,
    }
}

/// The error of `stopped`, which must have failed.
#[track_caller]
fn error(stopped: Result<(), BackendError>) -> String {
    stopped.expect_err("the backend stops").to_string()
}

/// The keys of `attempts`, in their order.
fn keys(attempts: &[Attempt]) -> Vec<&str> {
    attempts.iter().map(|attempt| &*attempt.task).collect()
}

/// The answer of `attempt`, which must have given one.
#[track_caller]
fn answer(attempt: &Attempt) -> &Value {
    match &attempt.outcome {
        Outcome::Answered(answer) => answer,
        Outcome::Failed(reason) => panic!("the call failed: {reason}"),
    }
}

/// The reason `attempt` gave no answer.
#[track_caller]
fn failed(attempt: &Attempt) -> &str {
    match &attempt.outcome {
        Outcome::Answered(answer) => panic!("the call answered {answer}"),
        Outcome::Failed(reason) => reason,
    }
}

#[track_caller]
fn assert_close(cost: f64, expected: f64) {
    assert!((cost - expected).abs() < 1e-12, "{cost} is not {expected}");
}

const CREATE: &str = "POST /v1/messages/batches";

fn poll() -> String {
    format!("GET /v1/messages/batches/{BATCH}")
}

fn fetch() -> String {
    format!("GET /v1/messages/batches/{BATCH}/results")
}

#[test]
fn each_request_has_the_schema_cache_control_on_the_prefix_and_its_task_kinds_model() {
    let server = Server::start(|base| {
        vec![
            batch("in_progress", base),
            batch("ended", base),
            results(&[
                answered("name-key", &json!({"names": []})),
                answered("summary-key", &json!({"summary": "s"})),
            ]),
        ]
    });
    let round = [name(), summary()];
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&round);
    stopped.unwrap();
    assert_eq!(keys(&attempts), ["name-key", "summary-key"]);
    assert_eq!(server.lines(), [CREATE.to_owned(), poll(), fetch()]);
    let requests = server.requests.lock().unwrap();
    for request in requests.iter() {
        assert_eq!(request.headers["x-api-key"], KEY, "{}", request.line);
        let version = &request.headers["anthropic-version"];
        assert_eq!(version, "2026-10-21", "{}", request.line);
    }
    assert_eq!(requests[0].headers["content-type"], "application/json");
    let sent: Value = serde_json::from_str(&requests[0].body).unwrap();
    let expected = json!({"requests": [
        {"custom_id": "name-key", "params": {
            "model": "claude-haiku-5-5",
            "max_tokens": 16000,
            "output_config": {"effort": "low", "format": {
                "type": "json_schema",
                "schema": {"type": "object", "properties": {"names": {"type": "array"}}}
            }},
            "system": [{
                "type": "text",
                "text": "You name records.\n",
                "cache_control": {"type": "ephemeral"}
            }],
            "messages": [{
                "role": "user",
                "content": "<records>\n{\"id\":\"reports/db\"}\n</records>\n"
            }]
        }},
        {"custom_id": "summary-key", "params": {
            "model": "claude-sonnet-5-5",
            "max_tokens": 16000,
            "output_config": {"effort": "medium", "format": {
                "type": "json_schema",
                "schema": {"type": "object", "properties": {"summary": {"type": "string"}}}
            }},
            "system": [{
                "type": "text",
                "text": "You summarize behaviors.\n",
                "cache_control": {"type": "ephemeral"}
            }],
            "messages": [{"role": "user", "content": "<behavior>get-report</behavior>\n"}]
        }}
    ]});
    assert_eq!(sent, expected);
}

/// The results come in any order; each attempt is its task's, with the
/// LLM the response names, the tokens it reports (cache writes counted as
/// input) and its cost at the batch rate.
#[test]
fn results_are_matched_by_custom_id() {
    let haiku = json!({
        "input_tokens": 12,
        "cache_creation_input_tokens": 300,
        "cache_read_input_tokens": 2000,
        "output_tokens": 40
    });
    let sonnet = json!({
        "input_tokens": 100,
        "cache_creation_input_tokens": 1000,
        "cache_read_input_tokens": 4000,
        "output_tokens": 500
    });
    let summary_text = r#"{ "summary" : "Reads a report." }"#;
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            results(&[
                succeeded(
                    "summary-key",
                    "claude-sonnet-5-5",
                    "end_turn",
                    summary_text,
                    &sonnet,
                ),
                succeeded("name-key", HAIKU, "end_turn", r#"{"names":[]}"#, &haiku),
            ]),
        ]
    });
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name(), summary()]);
    stopped.unwrap();
    assert_eq!(keys(&attempts), ["name-key", "summary-key"]);
    assert_eq!(*answer(&attempts[0]), json!({"names": []}));
    assert_eq!(*answer(&attempts[1]), json!({"summary": "Reads a report."}));
    assert_eq!(attempts[0].model.as_deref(), Some(HAIKU));
    assert_eq!(attempts[1].model.as_deref(), Some("claude-sonnet-5-5"));
    let tokens = [attempts[0].tokens, attempts[1].tokens];
    let expected = [
        Tokens {
            input: 312,
            cached: 2000,
            output: 40,
        },
        Tokens {
            input: 1100,
            cached: 4000,
            output: 500,
        },
    ];
    assert_eq!(tokens, expected);
    // Haiku 5.5: $0.10 in, $0.125 a cache write, $0.01 a cache read and
    // $0.50 out per MTok; Sonnet 5.5: $2, $2.50, $0.10 and $10; all halved.
    assert_close(
        attempts[0].cost_usd,
        (12.0 * 0.10 + 300.0 * 0.125 + 2000.0 * 0.01 + 40.0 * 0.50) / 2e6,
    );
    assert_close(
        attempts[1].cost_usd,
        (100.0 * 2.0 + 1000.0 * 2.5 + 4000.0 * 0.10 + 500.0 * 10.0) / 2e6,
    );
}

fn rate_limited() -> Reply {
    let body = json!({"type": "error", "error": {
        "type": "rate_limit_error",
        "message": "Number of requests has exceeded your rate limit"
    }});
    Reply::Status(429, vec![("retry-after", "0")], body.to_string())
}

/// Creating a batch is retried on a 429, after the wait its `retry-after`
/// gives, not the backoff of 1 s and 2 s: twice, and a third 429 is the
/// error.
#[test]
fn a_429_with_retry_after_is_retried_at_most_twice_then_exits_2_naming_the_status() {
    let server = Server::start(|base| {
        vec![
            rate_limited(),
            rate_limited(),
            batch("ended", base),
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let started = Instant::now();
    let (attempts, stopped) = server.api(Duration::from_secs(10), 3).answer(&[name()]);
    stopped.unwrap();
    let waited = started.elapsed();
    assert!(waited < Duration::from_secs(3), "backed off: {waited:?}");
    assert_eq!(keys(&attempts), ["name-key"]);
    let create = || CREATE.to_owned();
    assert_eq!(server.lines(), [create(), create(), create(), fetch()]);

    let server = Server::start(|_| vec![rate_limited(), rate_limited(), rate_limited()]);
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    assert_eq!(
        error(stopped),
        format!(
            "the Anthropic API answered 429 rate_limit_error: Number of requests has exceeded \
             your rate limit while creating the round's batch, after 3 attempts; {RERUN} once \
             the cause is fixed"
        )
    );
    assert_eq!(server.lines().len(), 3);
}

#[test]
fn a_401_exits_2_naming_the_key() {
    let server = Server::start(|_| vec![refusal(401, "authentication_error", "invalid x-api-key")]);
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    assert_eq!(
        error(stopped),
        "the Anthropic API refused ANTHROPIC_API_KEY (401 authentication_error: invalid \
         x-api-key) while creating the round's batch; set it to a valid API key, or pass \
         another `--llm`"
    );
    assert_eq!(server.lines(), [CREATE]);
}

#[test]
fn an_errored_result_exits_2_naming_the_batch() {
    let errored = json!({"custom_id": "name-key", "result": {"type": "errored", "error": {
        "type": "error",
        "error": {"type": "invalid_request_error", "message": "schema is too complex"}
    }}});
    let server = Server::start(|base| vec![batch("ended", base), results(&[errored])]);
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    assert_eq!(
        error(stopped),
        format!(
            "batch {BATCH} gave no answer to the name task about `reports/db`, \
             `reports/db/store:report` (invalid_request_error: schema is too complex); {RERUN}"
        )
    );
}

/// A refusal, an answer cut off at `max_tokens` and an answer that is not
/// JSON are each a failed attempt, repaired like a failed check, with the
/// tokens and cost they spent.
#[test]
fn a_refusal_is_a_failed_attempt() {
    let usage = json!({"input_tokens": 10, "output_tokens": 2});
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            results(&[
                succeeded("name-key", HAIKU, "refusal", "", &usage),
                succeeded(
                    "summary-key",
                    "claude-sonnet-5-5",
                    "max_tokens",
                    "{",
                    &usage,
                ),
                succeeded("third", HAIKU, "end_turn", "Here are the names", &usage),
            ]),
        ]
    });
    let third = Task {
        key: "third".into(),
        ..name()
    };
    let round = [name(), summary(), third];
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&round);
    stopped.unwrap();
    assert_eq!(failed(&attempts[0]), "the LLM refused to answer");
    assert_eq!(
        failed(&attempts[1]),
        "the answer ran past the output token limit"
    );
    assert_eq!(
        failed(&attempts[2]),
        "the answer is not JSON (expected value at line 1 column 1)"
    );
    let input = attempts.iter().map(|attempt| attempt.tokens.input);
    assert_eq!(input.collect::<Vec<_>>(), [10, 10, 10]);
    assert_close(attempts[0].cost_usd, (10.0 * 0.10 + 2.0 * 0.50) / 2e6);
}

/// The batch may exist once it is sent, so a timeout while creating it is
/// the error at once, never a second batch.
#[test]
fn a_create_timeout_is_a_backend_error_at_once() {
    let server = Server::start(|_| vec![Reply::Silence]);
    let mut api = (server.api(Duration::ZERO, 3)).with_timeout(Duration::from_millis(300));
    let started = Instant::now();
    let (attempts, stopped) = api.answer(&[name()]);
    assert!(attempts.is_empty());
    let message = error(stopped);
    let reach = format!(
        "cannot reach the Anthropic API at {}/v1/messages/batches while creating the round's \
         batch (timeout: ",
        server.base
    );
    assert!(message.starts_with(&reach), "{message}");
    assert!(
        message.ends_with(&format!(
            "); it is not sent again, since the batch may exist; check the connection, then \
             {RERUN}"
        )),
        "{message}"
    );
    let waited = started.elapsed();
    assert!(
        waited < Duration::from_secs(60),
        "not cut at the timeout: {waited:?}"
    );
    assert_eq!(server.lines(), [CREATE]);
}

/// A poll and a read change nothing, so a timeout or a dropped connection
/// on either is retried like any transport error: twice, then the error.
#[test]
fn a_transport_error_on_a_poll_or_a_read_is_retried_twice() {
    let server = Server::start(|base| {
        vec![
            batch("in_progress", base),
            Reply::Silence,
            Reply::HangUp,
            batch("ended", base),
            Reply::HangUp,
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let mut api = (server.api(Duration::ZERO, 3)).with_timeout(Duration::from_millis(300));
    let (attempts, stopped) = api.answer(&[name()]);
    stopped.unwrap();
    assert_eq!(keys(&attempts), ["name-key"]);
    let lines = [CREATE.to_owned(), poll(), poll(), poll(), fetch(), fetch()];
    assert_eq!(server.lines(), lines);

    let server = Server::start(|base| {
        let gone = || Reply::HangUp;
        vec![batch("ended", base), gone(), gone(), gone()]
    });
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    let message = error(stopped);
    let reach = format!(
        "cannot reach the Anthropic API at {}/v1/messages/batches/{BATCH}/results while \
         reading the results of batch {BATCH} (",
        server.base
    );
    assert!(message.starts_with(&reach), "{message}");
    let after = format!("), after 3 attempts; check the connection, then {RERUN}");
    assert!(message.ends_with(&after), "{message}");
    assert_eq!(server.lines().len(), 4);
}

/// A dropped connection while creating a batch is not retried either.
#[test]
fn a_dropped_create_is_not_sent_again() {
    let server = Server::start(|_| vec![Reply::HangUp]);
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    let message = error(stopped);
    assert!(message.contains("it is not sent again"), "{message}");
    assert_eq!(server.lines(), [CREATE]);
}

/// A response cut off before its body ends is a transport error too: not
/// sent again while creating a batch.
#[test]
fn a_body_cut_short_is_a_transport_error() {
    let server = Server::start(|_| vec![Reply::Cut]);
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    let message = error(stopped);
    let reach = format!(
        "cannot reach the Anthropic API at {}/v1/messages/batches while creating the round's \
         batch (",
        server.base
    );
    assert!(message.starts_with(&reach), "{message}");
    assert!(message.contains("it is not sent again"), "{message}");
    assert_eq!(server.lines(), [CREATE]);
}

/// A batch that loses some tasks, expired, canceled or with no result,
/// and answers another gives the answered one's attempt with the error
/// naming each lost one, so the driver logs and caches what was paid for.
#[test]
fn a_batch_that_loses_a_task_gives_the_others_with_its_error() {
    let expired = json!({"custom_id": "name-key", "result": {"type": "expired"}});
    let canceled = json!({"custom_id": "third", "result": {"type": "canceled"}});
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            results(&[
                expired,
                answered("summary-key", &json!({"summary": "s"})),
                canceled,
            ]),
        ]
    });
    let third = Task {
        key: "third".into(),
        ..summary()
    };
    let fourth = Task {
        key: "fourth".into(),
        subject: vec![Id::parse("reports/api/beh:list-reports").unwrap()],
        ..summary()
    };
    let round = [name(), summary(), third, fourth];
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&round);
    assert_eq!(keys(&attempts), ["summary-key"]);
    assert_eq!(
        error(stopped),
        format!(
            "batch {BATCH} gave no answer to the name task about `reports/db`, \
             `reports/db/store:report` (expired); the summarize task about \
             `reports/api/beh:get-report` (canceled); the summarize task about \
             `reports/api/beh:list-reports` (no result); {RERUN}"
        )
    );
}

/// The batch is polled until it has ended, at most the number of polls
/// given: below, at and above it.
#[test]
fn a_batch_is_polled_until_it_ends_at_most_the_polls_given() {
    for (polls, ends) in [(1, true), (2, true), (3, false)] {
        let server = Server::start(|base| {
            let mut replies = vec![batch("in_progress", base)];
            for _ in 1..polls {
                replies.push(batch("in_progress", base));
            }
            let last = if ends { "ended" } else { "in_progress" };
            replies.push(batch(last, base));
            replies.push(results(&[answered("name-key", &json!({"names": []}))]));
            replies
        });
        let (attempts, stopped) = server.api(Duration::ZERO, 2).answer(&[name()]);
        if ends {
            stopped.unwrap();
            assert_eq!(keys(&attempts), ["name-key"], "ended at poll {polls}");
            assert_eq!(server.lines().len(), 2 + polls, "ended at poll {polls}");
        } else {
            assert!(attempts.is_empty());
            assert_eq!(
                error(stopped),
                format!(
                    "batch {BATCH} has not ended after 2 polls, 0ns apart, so mentalc stops \
                     waiting for it; {RERUN}"
                )
            );
            assert_eq!(server.lines().len(), 3);
        }
    }
}

/// Polls wait the interval given between them.
#[test]
fn polls_wait_the_interval_between_them() {
    let server = Server::start(|base| {
        vec![
            batch("in_progress", base),
            batch("ended", base),
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let started = Instant::now();
    let (_, stopped) = server.api(Duration::from_millis(400), 3).answer(&[name()]);
    stopped.unwrap();
    assert!(started.elapsed() >= Duration::from_millis(400));
}

/// `x-should-retry` overrides the status: `false` stops the retry of a
/// 529, and `true` retries a 400, but never a batch's creation the status
/// does not allow, as on a 500, which may have created it.
#[test]
fn x_should_retry_decides_over_the_status() {
    let overloaded = || {
        let body = r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#;
        Reply::Status(529, vec![("x-should-retry", "false")], body.to_owned())
    };
    let server = Server::start(|base| vec![batch("in_progress", base), overloaded()]);
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert_eq!(
        error(stopped),
        format!(
            "the Anthropic API answered 529 overloaded_error: Overloaded while checking batch \
             {BATCH}; {RERUN} once the cause is fixed"
        )
    );
    assert_eq!(server.lines(), [CREATE.to_owned(), poll()]);

    let server = Server::start(|base| {
        vec![
            batch("in_progress", base),
            Reply::Status(400, vec![("x-should-retry", "true")], String::new()),
            batch("ended", base),
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    stopped.unwrap();
    assert_eq!(keys(&attempts), ["name-key"]);

    let server = Server::start(|_| {
        vec![Reply::Status(
            500,
            vec![("x-should-retry", "true")],
            "<html>upstream error</html>\n".to_owned(),
        )]
    });
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert_eq!(
        error(stopped),
        format!(
            "the Anthropic API answered 500: <html>upstream error</html> while creating the \
             round's batch; {RERUN} once the cause is fixed"
        )
    );
    assert_eq!(server.lines(), [CREATE]);
}

/// With no `retry-after`, a retry waits 1 s, then 2 s.
#[test]
fn a_retry_with_no_retry_after_backs_off_a_second_then_two() {
    let unavailable = || refusal(503, "api_error", "Service unavailable");
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            unavailable(),
            unavailable(),
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let started = Instant::now();
    let (_, stopped) = server.api(Duration::from_mins(1), 3).answer(&[name()]);
    stopped.unwrap();
    let waited = started.elapsed();
    assert!(waited >= Duration::from_secs(3), "{waited:?}");
    assert!(
        waited < Duration::from_secs(6),
        "backed off 2 s, then 4: {waited:?}"
    );
    assert_eq!(
        server.lines(),
        [CREATE.to_owned(), fetch(), fetch(), fetch()]
    );
}

/// No retry waits longer than a poll: a `retry-after` of an hour is cut
/// to the interval given.
#[test]
fn a_retry_waits_no_longer_than_a_poll() {
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            Reply::Status(429, vec![("retry-after", "3600")], String::new()),
            results(&[answered("name-key", &json!({"names": []}))]),
        ]
    });
    let started = Instant::now();
    let (_, stopped) = server.api(Duration::from_millis(100), 3).answer(&[name()]);
    stopped.unwrap();
    let waited = started.elapsed();
    assert!(waited >= Duration::from_millis(100), "{waited:?}");
    assert!(
        waited < Duration::from_secs(60),
        "waited the hour: {waited:?}"
    );
    assert_eq!(server.lines(), [CREATE.to_owned(), fetch(), fetch()]);
}

/// What the API answers is read once, at the edge: a body that is not
/// what it documents is the error, naming what was being done.
#[test]
fn a_malformed_answer_exits_2_naming_what_was_asked() {
    let server = Server::start(|_| vec![Reply::Status(200, Vec::new(), "not json".to_owned())]);
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert_eq!(
        error(stopped),
        format!(
            "cannot read the Anthropic API's answer while creating the round's batch (expected \
             ident at line 1 column 2): not json; {RERUN} once it answers as documented"
        )
    );

    let ended_without_results =
        || ok(&json!({"id": BATCH, "processing_status": "ended", "results_url": null}));
    let server = Server::start(|_| vec![ended_without_results()]);
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert_eq!(
        error(stopped),
        format!(
            "batch {BATCH} has ended, but its results URL, None, is not under {}; {RERUN}",
            server.base
        )
    );
}

/// The key goes only to the API it was given for: results elsewhere are
/// never fetched.
#[test]
fn results_elsewhere_are_never_fetched() {
    let elsewhere = "https://example.com/v1/messages/batches/msgbatch_01/results";
    let server = Server::start(|_| {
        vec![ok(&json!({
            "id": BATCH,
            "processing_status": "ended",
            "results_url": elsewhere
        }))]
    });
    let (_, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert_eq!(
        error(stopped),
        format!(
            "batch {BATCH} has ended, but its results URL, Some({elsewhere:?}), is not under \
             {}; {RERUN}",
            server.base
        )
    );
    assert_eq!(server.lines(), [CREATE]);
}

/// A redirect is never followed, since the key would go with it to
/// wherever it points: it is the error, naming the URL that answered it.
#[test]
fn a_redirect_is_never_followed() {
    let elsewhere = Server::start(|_| Vec::new());
    let location: &'static str = format!("{}/results", elsewhere.base).leak();
    let server = Server::start(|base| {
        vec![
            batch("ended", base),
            Reply::Status(302, vec![("location", location)], String::new()),
        ]
    });
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name()]);
    assert!(attempts.is_empty());
    let message = error(stopped);
    assert_eq!(
        message,
        format!(
            "the Anthropic API answered {}/v1/messages/batches/{BATCH}/results with a redirect \
             (302: ) while reading the results of batch {BATCH}; mentalc follows none, so the \
             key goes only to the API; {RERUN} once it answers there",
            server.base
        )
    );
    assert!(!message.contains(KEY), "{message}");
    assert_eq!(server.lines(), [CREATE.to_owned(), fetch()]);
    assert_eq!(elsewhere.lines(), Vec::<String>::new());
}

/// A results line that does not read, names a task the batch did not ask
/// or repeats one already answered is named in the error; every other line
/// still counts, the first for a task included, so a batch that answered
/// every task still gives every attempt with it.
#[test]
fn a_results_line_that_does_not_read_is_named_and_the_others_kept() {
    let lines = [
        answered("name-key", &json!({"names": []})).to_string(),
        "not json".to_owned(),
        answered("summary-key", &json!({"summary": "s"})).to_string(),
        answered("stranger", &json!({})).to_string(),
        answered("name-key", &json!({"names": [{"id": "again"}]})).to_string(),
    ];
    let server = Server::start(|base| {
        let text = lines.join("\n") + "\n";
        vec![batch("ended", base), Reply::Status(200, Vec::new(), text)]
    });
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name(), summary()]);
    assert_eq!(keys(&attempts), ["name-key", "summary-key"]);
    assert_eq!(answer(&attempts[0]), &json!({"names": []}));
    assert_eq!(
        error(stopped),
        format!(
            "batch {BATCH} has a results line 2 that does not read (expected ident at line 1 \
             column 2); has a results line 4 naming `stranger`, which it did not ask; has a \
             results line 5 naming `name-key` again; {RERUN}"
        )
    );
}

/// The cost of each call is counted from prices fixed in code, so a task
/// for an LLM with none is the error before anything is sent.
#[test]
fn a_task_for_an_llm_with_no_price_is_the_error_before_any_call() {
    let server = Server::start(|_| Vec::new());
    let opus = Task {
        model: "claude-opus-5-5",
        ..summary()
    };
    let (attempts, stopped) = server.api(Duration::ZERO, 3).answer(&[name(), opus]);
    assert!(attempts.is_empty());
    assert_eq!(
        error(stopped),
        "mentalc knows no price for `claude-opus-5-5`, which the summarize task about \
         `reports/api/beh:get-report` asks for, so the `api` backend cannot count its cost; \
         add its price to `mentalc/src/backend/api.rs`"
    );
    assert_eq!(server.lines(), Vec::<String>::new());
}

#[test]
fn a_key_that_is_missing_or_cannot_be_sent_is_the_error() {
    let message = |key| match Api::new(key, "http://127.0.0.1:9") {
        Ok(_) => panic!("{key:?} opens"),
        Err(error) => error.to_string(),
    };
    assert_eq!(
        message(None),
        "the `api` backend needs ANTHROPIC_API_KEY, which is not set; set it to an Anthropic \
         API key, or pass another `--llm`"
    );
    for key in ["", "sk-ant\nInjected: yes", "sk ant"] {
        assert_eq!(
            message(Some(key)),
            "ANTHROPIC_API_KEY is empty or holds a character an HTTP header cannot carry; set \
             it to the API key as the Claude Console shows it",
            "{key:?}"
        );
    }
    let api = Api::new(Some(KEY), "http://127.0.0.1:9").expect("a key that can be sent");
    assert_eq!(api.name(), "api");
    assert_eq!(api.pack(), 1);
}
