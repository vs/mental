use std::fs;

use mental_model::Id;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::*;
use crate::stage4::Role;

/// A task of `role` about `subject`, keyed `key`.
fn task(role: Role, subject: &str, key: &str) -> Task {
    Task {
        role,
        subject: vec![Id::parse(subject).unwrap()],
        prefix: String::new(),
        slice: String::new(),
        schema: Value::Null,
        key: key.to_owned(),
        model: "claude-haiku-5-5",
        effort: "low",
    }
}

/// A base no test calls: nothing listens on the discard port.
const BASE: &str = "http://127.0.0.1:9";

fn env(api_key: Option<&str>) -> Env {
    Env {
        home: PathBuf::from(".home"),
        path: None,
        api_key: api_key.map(str::to_owned),
    }
}

/// The error of `result`, which must have failed.
#[track_caller]
fn error<T>(result: Result<T, BackendError>) -> String {
    match result {
        Ok(_) => panic!("expected an error"),
        Err(error) => error.to_string(),
    }
}

/// The replay file of `text`, in a folder that holds it.
fn replay(text: &str) -> (TempDir, PathBuf) {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("answers.jsonl");
    fs::write(&path, text).unwrap();
    (dir, path)
}

#[test]
fn llm_reads_each_backend_and_names_them_all_for_anything_else() {
    assert_eq!("agent-cli".parse(), Ok(Llm::AgentCli));
    assert_eq!("agent".parse(), Ok(Llm::Agent));
    assert_eq!("api".parse(), Ok(Llm::Api));
    let file = PathBuf::from("answers.jsonl");
    assert_eq!("replay=answers.jsonl".parse(), Ok(Llm::Replay(file)));
    for given in ["replay=", "replay", "claude", ""] {
        let message = given.parse::<Llm>().unwrap_err();
        assert!(
            message.starts_with(&format!("`{given}` is no backend")),
            "{message}"
        );
        assert!(message.contains("`replay=<file>`"), "{message}");
    }
}

#[test]
fn the_unbuilt_agent_backend_opens_and_fails_its_first_round_naming_its_task() {
    let summary = task(Role::Summarize, "reports/api/beh:get-report", "k");
    let mut backend = open(&Llm::Agent, Path::new("."), &env(None), BASE).unwrap();
    assert_eq!(backend.name(), "agent");
    let (attempts, stopped) = backend.answer(std::slice::from_ref(&summary));
    assert!(attempts.is_empty());
    let message = error(stopped);
    assert!(
        message.starts_with("the `agent` backend is not built yet (milestone 4, task 15)"),
        "{message}"
    );
    assert!(message.contains(&summary.about()), "{message}");
    assert!(message.contains("`--llm replay=<file>`"), "{message}");
}

/// `api` opens with the key, and the key is the first thing it checks.
#[test]
fn api_opens_only_with_its_key() {
    let backend = open(&Llm::Api, Path::new("."), &env(Some("sk-ant-key")), BASE).unwrap();
    assert_eq!(backend.name(), "api");
    let message = error(open(&Llm::Api, Path::new("."), &env(None), BASE));
    assert!(
        message.starts_with("the `api` backend needs ANTHROPIC_API_KEY, which is not set"),
        "{message}"
    );
}

#[test]
fn replay_answers_a_task_and_its_repair_from_its_units_line() {
    let line =
        json!({"role": "summarize", "subject": ["reports/api/beh:get-report"], "answer": {"a": 1}});
    let (dir, _) = replay(&format!("{line}\n"));
    let llm = Llm::Replay(PathBuf::from("answers.jsonl"));
    let mut backend = open(&llm, dir.path(), &env(None), BASE).unwrap();
    assert_eq!(backend.name(), "replay");
    let round = [
        task(Role::Summarize, "reports/api/beh:get-report", "first"),
        task(Role::Repair, "reports/api/beh:get-report", "repair"),
    ];
    let (attempts, answered) = backend.answer(&round);
    answered.unwrap();
    let keys: Vec<&str> = attempts.iter().map(|attempt| &*attempt.task).collect();
    assert_eq!(keys, ["first", "repair"]);
    for attempt in &attempts {
        assert!(
            matches!(&attempt.outcome, Outcome::Answered(answer) if *answer == json!({"a": 1}))
        );
        assert_eq!((attempt.tokens, attempt.cost_usd), (Tokens::default(), 0.0));
        assert_eq!(attempt.model, None);
    }
}

/// The tasks before the miss keep their attempts, so the driver keeps
/// what they answered.
#[test]
fn a_replay_miss_names_the_role_the_subject_the_file_and_the_line_to_add() {
    let line = json!({"role": "vocabulary", "subject": ["reports"], "answer": {}});
    let (_dir, path) = replay(&format!("{line}\n"));
    let mut backend = Replay::open(&path).unwrap();
    let round = [
        task(Role::Vocabulary, "reports", "vocabulary"),
        task(Role::Repair, "reports/api", "k"),
        task(Role::Vocabulary, "reports", "never asked"),
    ];
    let (attempts, stopped) = backend.answer(&round);
    let keys: Vec<&str> = attempts.iter().map(|attempt| &*attempt.task).collect();
    assert_eq!(keys, ["vocabulary"]);
    let message = error(stopped);
    let file = format!("the replay file `{}`", path.display());
    assert!(message.starts_with(&file), "{message}");
    assert!(
        message.contains("the name task about `reports/api`"),
        "{message}"
    );
    assert!(
        message.contains(r#"add the line {"role":"name","subject":["reports/api"],"answer":{…}}"#),
        "{message}"
    );
}

#[test]
fn a_replay_file_that_does_not_read_fails_naming_it_and_its_line() {
    let line = r#"{"role":"vocabulary","subject":["reports"],"answer":{}}"#;
    let repair = r#"{"role":"repair","subject":["reports"],"answer":{}}"#;
    for (text, says) in [
        (format!("{line}\nnot json\n"), "line 2 does not read"),
        (
            format!("{line}\n{{\"role\":\"name\"}}\n"),
            "line 2 does not read",
        ),
        (format!("{repair}\n"), "line 1 answers a repair"),
        (
            format!("{line}\n{line}\n"),
            r#"line 2 answers the vocabulary task about ["reports"] again"#,
        ),
    ] {
        let (_dir, path) = replay(&text);
        let message = error(Replay::open(&path));
        let file = format!("the replay file `{}`: ", path.display());
        assert!(message.starts_with(&format!("{file}{says}")), "{message}");
    }
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("missing.jsonl");
    let message = error(Replay::open(&missing));
    let file = format!("cannot read the replay file `{}`", missing.display());
    assert!(message.starts_with(&file), "{message}");
}
