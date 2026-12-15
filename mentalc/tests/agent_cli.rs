//! The `agent-cli` backend against a fake `claude`: a shell script on a
//! `PATH` of its own that records how it was run and prints what a real
//! `claude -p --output-format json` would, so no test spends a token.
#![cfg(unix)]
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::{PoisonError, RwLock};
use std::time::{Duration, Instant};

use mental_model::Id;
use mentalc::backend::{AgentCli, Attempt, Backend, BackendError, Outcome};
use mentalc::ledger::Tokens;
use mentalc::stage4::{Role, Task};
use serde_json::{Value, json};
use tempfile::TempDir;

/// A names task about two records, as a packed call asks it.
fn task() -> Task {
    Task {
        role: Role::Name,
        subject: vec![
            Id::parse("reports/db").expect("a service ID"),
            Id::parse("reports/db/store:report").expect("a store ID"),
        ],
        prefix: "You name records.\n\n<glossary>\n- report: a job's output\n</glossary>\n".into(),
        slice: "<records>\n{\"id\":\"reports/db\"}\n</records>\n".into(),
        schema: json!({"type": "object", "properties": {"names": {"type": "array"}}}),
        key: "the-key".into(),
        model: "claude-haiku-5-5",
        effort: "low",
        tries: 0,
    }
}

/// Taken alone to write a script, and shared to start a process. On Linux
/// a process forked while a script is open for writing keeps it open until
/// it runs its own program, and running the script meanwhile fails with
/// "Text file busy" (<https://github.com/rust-lang/rust/issues/114554>).
static SCRIPTS: RwLock<()> = RwLock::new(());

/// Writes `script` as an executable `claude` in `dir` while no process
/// starts, and returns its path.
fn write_claude(dir: &Path, script: &str) -> PathBuf {
    let claude = dir.join("claude");
    let _alone = SCRIPTS.write().unwrap_or_else(PoisonError::into_inner);
    fs::write(&claude, script).expect("the folder is writable");
    let executable = fs::Permissions::from_mode(0o755);
    fs::set_permissions(&claude, executable).expect("the fake is ours to change");
    claude
}

/// What `start` returns; it starts processes while no script is written.
fn spawning<T>(start: impl FnOnce() -> T) -> T {
    let _shared = SCRIPTS.read().unwrap_or_else(PoisonError::into_inner);
    start()
}

/// The folder of a fake `claude` that runs `body`, and the `PATH` that
/// finds it, then the system's tools.
fn fake(body: &str) -> (TempDir, OsString) {
    let dir = TempDir::new().expect("a temporary directory can be made");
    write_claude(dir.path(), &format!("#!/bin/sh\n{body}\n"));
    let mut path = dir.path().as_os_str().to_owned();
    path.push(":/usr/bin:/bin");
    (dir, path)
}

/// A fake `claude` that prints `reply` and exits with `code`.
fn replying(reply: &Value, code: u8) -> (TempDir, OsString) {
    fake(&format!(
        "cat >/dev/null\nprintf '%s' '{reply}'\nexit {code}"
    ))
}

/// The result `claude` prints for a call that answered `answer`.
fn result(answer: &Value) -> Value {
    json!({
        "type": "result",
        "subtype": "success",
        "is_error": false,
        "result": answer.to_string(),
        "stop_reason": "end_turn",
        "total_cost_usd": 0.0125,
        "usage": {
            "input_tokens": 12,
            "cache_creation_input_tokens": 300,
            "cache_read_input_tokens": 2000,
            "output_tokens": 40
        },
        "modelUsage": {"claude-haiku-5-5-20261101": {"inputTokens": 312}},
        "structured_output": answer,
        "session_id": "a field this backend does not read"
    })
}

/// The one attempt `path`'s `claude` gives at `task`, or its error.
fn ask(path: &OsString) -> Result<Attempt, BackendError> {
    let mut backend = AgentCli::new(Some(path)).expect("the fake is on the PATH");
    let (mut attempts, stopped) = spawning(|| backend.answer(&[task()]));
    stopped?;
    assert_eq!(attempts.len(), 1);
    Ok(attempts.remove(0))
}

/// The error `path`'s `claude` stops on.
fn error(path: &OsString) -> String {
    match ask(path) {
        Ok(_) => panic!("expected the backend to stop"),
        Err(error) => error.to_string(),
    }
}

/// Why the call `path`'s `claude` makes gives no answer.
fn failed(path: &OsString) -> String {
    match ask(path).expect("the backend does not stop").outcome {
        Outcome::Failed(reason) => reason,
        Outcome::Answered(answer) => panic!("expected no answer, got {answer}"),
    }
}

#[test]
fn the_flags_the_empty_directory_and_the_schema_are_as_specified() {
    let (dir, path) = fake("");
    let record = dir.path().display();
    let reply = result(&json!({"names": []}));
    write_claude(
        dir.path(),
        &format!(
            "#!/bin/sh\nfor arg in \"$@\"; do printf '%s\\0' \"$arg\"; done >'{record}/argv'\n\
             pwd >'{record}/cwd'\nls -A >'{record}/listing'\ncat >'{record}/stdin'\n\
             printf '%s' \"$PATH\" >'{record}/path'\nprintf '%s' '{reply}'\n"
        ),
    );
    ask(&path).unwrap();
    let task = task();
    let schema = task.schema.to_string();
    let recorded = fs::read_to_string(dir.path().join("argv")).unwrap();
    let args: Vec<&str> = recorded.strip_suffix('\0').unwrap().split('\0').collect();
    assert_eq!(
        args,
        [
            "-p",
            "--tools",
            "",
            "--no-session-persistence",
            "--setting-sources",
            "",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--model",
            "claude-haiku-5-5",
            "--output-format",
            "json",
            "--system-prompt",
            &task.prefix,
            "--json-schema",
            &schema,
        ]
    );
    assert_eq!(
        fs::read_to_string(dir.path().join("stdin")).unwrap(),
        task.slice
    );
    assert_eq!(fs::read_to_string(dir.path().join("listing")).unwrap(), "");
    let cwd = fs::read_to_string(dir.path().join("cwd")).unwrap();
    let cwd = Path::new(cwd.trim_end());
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    assert!(!cwd.starts_with(repository), "{}", cwd.display());
    assert!(!cwd.exists(), "the call's folder is removed after it");
    let given = fs::read_to_string(dir.path().join("path")).unwrap();
    assert_eq!(
        OsString::from(given),
        path,
        "`claude` runs on the PATH it was found on"
    );
}

#[test]
fn a_recorded_result_is_parsed_into_an_answer_with_tokens_and_cost() {
    let answer = json!({"names": [{"id": "reports/db", "text": "Database"}]});
    let (_dir, path) = replying(&result(&answer), 0);
    let mut backend = AgentCli::new(Some(&path)).unwrap();
    assert_eq!((backend.name(), backend.pack()), ("agent-cli", 25));
    let (attempts, stopped) = spawning(|| backend.answer(&[task(), task()]));
    stopped.unwrap();
    assert_eq!(attempts.len(), 2, "one attempt per task, one call each");
    let attempt = &attempts[0];
    assert_eq!(attempt.task, "the-key");
    assert!(matches!(&attempt.outcome, Outcome::Answered(given) if *given == answer));
    let tokens = Tokens {
        input: 312,
        cached: 2000,
        output: 40,
    };
    assert_eq!(attempt.tokens, tokens);
    assert!((attempt.cost_usd - 0.0125).abs() < f64::EPSILON);
    let model = attempt.model.as_deref();
    assert_eq!(model, Some("claude-haiku-5-5-20261101"));
}

/// A result that names no model, or several, leaves the ledger the one
/// the task asked for.
#[test]
fn a_result_naming_no_single_model_reports_none() {
    for usage in [
        json!({}),
        json!({"claude-haiku-5-5": {}, "claude-sonnet-5-5": {}}),
    ] {
        let mut reply = result(&json!({"names": []}));
        reply["modelUsage"] = usage;
        let (_dir, path) = replying(&reply, 0);
        assert_eq!(ask(&path).unwrap().model, None);
    }
}

/// Claude Code's reply when it is not signed in, as recorded from it.
#[test]
fn no_credential_is_a_backend_error_naming_login() {
    let reply = json!({
        "type": "result",
        "subtype": "success",
        "is_error": true,
        "result": "Not logged in · Please run /login",
        "stop_reason": null,
        "total_cost_usd": 0,
        "usage": {"input_tokens": 0, "output_tokens": 0},
        "modelUsage": {}
    });
    let (_dir, path) = replying(&reply, 1);
    assert_eq!(
        error(&path),
        format!(
            "`claude` is not signed in, so it cannot answer {}; run `claude` and `/login`, or \
             pass `--llm api` (Not logged in · Please run /login)",
            task().about()
        )
    );
}

#[test]
fn another_error_result_is_a_backend_error_quoting_it() {
    let reply = json!({
        "type": "result",
        "subtype": "error_during_execution",
        "is_error": true,
        "result": "API Error: 529 Overloaded",
        "stop_reason": null
    });
    let (_dir, path) = replying(&reply, 1);
    let message = error(&path);
    assert!(
        message.contains("(error_during_execution: API Error: 529 Overloaded)"),
        "{message}"
    );
    assert!(
        message.contains("build again to reuse every answer"),
        "{message}"
    );
}

/// The fake runs as `/bin/sh <dir>/claude`, then as `<dir>/sleep 30`, so
/// its folder is in its arguments from its start, however early the kill
/// comes, and no other process has it. The link keeps the name `sleep`
/// because a multicall coreutils, such as uutils on Ubuntu, picks the
/// utility by the name it runs under.
#[test]
fn a_run_past_the_limit_is_killed_and_names_the_task() {
    let (dir, path) = fake("");
    let sleep = dir.path().join("sleep");
    std::os::unix::fs::symlink("/bin/sleep", &sleep).unwrap();
    let script = format!("#!/bin/sh\nexec '{}' 30\n", sleep.display());
    write_claude(dir.path(), &script);
    let limit = Duration::from_millis(300);
    let mut backend = AgentCli::new(Some(&path)).unwrap().with_limit(limit);
    let started = Instant::now();
    let (attempts, stopped) = spawning(|| backend.answer(&[task()]));
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "killed at the limit"
    );
    assert!(attempts.is_empty());
    let message = stopped.unwrap_err().to_string();
    assert_eq!(
        message,
        format!(
            "`claude` ran past its limit of 300ms on {} and was killed; build again to reuse \
             every answer already cached",
            task().about()
        )
    );
    let fake = dir.path().to_str().unwrap();
    let alive = spawning(|| Command::new("pgrep").args(["-f", fake]).output()).unwrap();
    let pids = String::from_utf8_lossy(&alive.stdout);
    assert_eq!(alive.status.code(), Some(1), "`claude` is gone: {pids}");
}

/// A relative `PATH` entry finds `claude` from where `mentalc` runs, not
/// from the empty folder each call runs in.
#[test]
fn a_claude_found_on_a_relative_path_runs_from_any_folder() {
    let answer = json!({"names": []});
    let dir = TempDir::new_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let reply = result(&answer);
    write_claude(
        dir.path(),
        &format!("#!/bin/sh\ncat >/dev/null\nprintf '%s' '{reply}'\n"),
    );
    let here = std::env::current_dir().unwrap();
    let shared = here
        .components()
        .zip(dir.path().components())
        .take_while(|(a, b)| a == b)
        .count();
    let up = here.components().skip(shared).map(|_| Component::ParentDir);
    let relative: PathBuf = up.chain(dir.path().components().skip(shared)).collect();
    assert!(
        relative.is_relative() && relative.starts_with(".."),
        "{}",
        relative.display()
    );
    let mut path = relative.into_os_string();
    path.push(":/usr/bin:/bin");
    let attempt = ask(&path).unwrap();
    assert!(matches!(attempt.outcome, Outcome::Answered(given) if given == answer));
}

/// Only an error result asks to sign in: an answer that mentions
/// `/login` is an answer.
#[test]
fn an_answer_mentioning_login_is_an_answer() {
    let answer = json!({"names": [{"id": "reports/db", "text": "Run /login"}]});
    let mut reply = result(&answer);
    reply["result"] = json!("Run /login");
    let (_dir, path) = replying(&reply, 0);
    let attempt = ask(&path).unwrap();
    assert!(matches!(attempt.outcome, Outcome::Answered(given) if given == answer));
}

#[test]
fn malformed_output_is_a_backend_error() {
    let (_dir, path) = fake("echo 'something went wrong' >&2\nprintf 'not json'\nexit 3");
    let message = error(&path);
    assert!(
        message.starts_with("`claude` printed no result for the name task"),
        "{message}"
    );
    assert!(message.contains("exit status: 3"), "{message}");
    assert!(
        message.contains("stderr: something went wrong;"),
        "{message}"
    );
}

/// As in a shell, a `claude` that is not executable, or not a file, is
/// passed over for the next one on `PATH`.
#[test]
fn a_claude_that_is_not_executable_is_skipped() {
    let (unrunnable, _) = fake("exit 1");
    let claude = unrunnable.path().join("claude");
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o644)).unwrap();
    let folder = TempDir::new().unwrap();
    fs::create_dir(folder.path().join("claude")).unwrap();
    let answer = json!({"names": []});
    let (_runnable, good) = replying(&result(&answer), 0);
    let mut path = unrunnable.path().as_os_str().to_owned();
    for entry in [folder.path().as_os_str(), &good] {
        path.push(":");
        path.push(entry);
    }
    let attempt = ask(&path).unwrap();
    assert!(matches!(attempt.outcome, Outcome::Answered(given) if given == answer));
}

#[test]
fn a_claude_that_cannot_be_run_is_a_backend_error_naming_it() {
    let (dir, path) = fake("");
    let claude = write_claude(dir.path(), "#!/no/such/interpreter\n");
    let message = error(&path);
    let expected = format!("cannot run `{}` for the name task", claude.display());
    assert!(message.starts_with(&expected), "{message}");
}

#[test]
fn no_claude_on_the_path_is_a_backend_error_naming_the_install() {
    let empty = TempDir::new().unwrap();
    let (unrunnable, _) = fake("exit 1");
    let claude = unrunnable.path().join("claude");
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o644)).unwrap();
    let paths = [empty.path(), unrunnable.path()].map(|dir| Some(dir.as_os_str()));
    for path in [None].into_iter().chain(paths) {
        let message = match AgentCli::new(path) {
            Ok(_) => panic!("no `claude` is found"),
            Err(error) => error.to_string(),
        };
        assert_eq!(
            message,
            "the `agent-cli` backend runs `claude`, and no executable `claude` is on PATH; \
             install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`"
        );
    }
}

#[test]
fn structured_output_retries_are_a_failed_attempt() {
    let mut reply = result(&json!({}));
    reply["subtype"] = json!("error_max_structured_output_retries");
    reply["is_error"] = json!(true);
    reply.as_object_mut().unwrap().remove("structured_output");
    let (_dir, path) = replying(&reply, 1);
    assert!(failed(&path).contains("matches the answer schema"));
}

#[test]
fn a_refusal_or_the_token_limit_is_a_failed_attempt() {
    for (stop, reason) in [
        ("refusal", "the LLM refused to answer"),
        ("max_tokens", "the answer ran past the output token limit"),
    ] {
        let mut reply = result(&json!({"names": []}));
        reply["stop_reason"] = json!(stop);
        let (_dir, path) = replying(&reply, 0);
        assert_eq!(failed(&path), reason);
    }
}

#[test]
fn a_result_with_no_structured_output_is_a_failed_attempt() {
    let mut reply = result(&json!({}));
    reply.as_object_mut().unwrap().remove("structured_output");
    let (_dir, path) = replying(&reply, 0);
    assert_eq!(failed(&path), "`claude` gave no structured output");
}

/// A call that stops the backend hands back the calls before it.
#[test]
fn a_stop_partway_keeps_the_attempts_before() {
    let (dir, path) = fake("");
    let reply = result(&json!({"names": []}));
    let calls = dir.path().join("calls");
    write_claude(
        dir.path(),
        &format!(
            "#!/bin/sh\ncat >/dev/null\necho >>'{}'\n\
             [ \"$(wc -l <'{}')\" -gt 1 ] && exit 1\nprintf '%s' '{reply}'\n",
            calls.display(),
            calls.display()
        ),
    );
    let mut backend = AgentCli::new(Some(&path)).unwrap();
    let (attempts, stopped) = spawning(|| backend.answer(&[task(), task(), task()]));
    assert_eq!(attempts.len(), 1);
    assert!(stopped.is_err());
}
