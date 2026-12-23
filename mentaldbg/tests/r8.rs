//! R8's acceptance: a person at the terminal and a coding agent over MCP
//! step one witness, a turn each, and see the same step at each point.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod console;
mod project;

use std::time::{Duration, Instant};

use console::{Server, Terminal, claim};
use project::{binary, ran_within};
use serde_json::{Value, json};

/// How long R8's test may take.
const LIMIT: Duration = Duration::from_mins(1);

/// A turn: the person's line at the terminal, or the agent's tool, its
/// arguments and how the terminal prints it.
enum Turn {
    Person(&'static str),
    Agent(&'static str, Value, &'static str),
}

/// The text before the prompt, the last line, that `printed` ends with.
fn before_prompt(printed: &str) -> &str {
    &printed[..printed.rfind('\n').map_or(0, |end| end + 1)]
}

/// Who took the last entry a `history` lists.
fn last_by(history: &str) -> &str {
    let last = history.lines().last().expect("the history lists entries");
    last.split(' ')
        .nth(1)
        .expect("an entry line is `<seq> <by> <action>`")
}

/// F19: with the claim model searched and its `DONE->RUNNING` witness
/// opened, the person and the agent take turns at `level move`, `next`,
/// `step`, `back-next`, `break DONE->RUNNING`, `continue` (to 19),
/// `goto 11`, `flip`, `level goal` and `note`; after each turn both sides'
/// `where` give the same position, level and trace line, each side's
/// `history` shows the other's actions with their `by`, and the terminal
/// printed each of the agent's as it landed.
#[test]
fn test_r8_person_and_agent_step_one_witness() {
    let deadline = Instant::now() + LIMIT;
    let (dir, witness) = claim();
    let (mut person, _) = Terminal::start(dir.path(), &witness, deadline);
    let mut agent = Server::start(dir.path(), deadline);
    let turns = [
        (Turn::Person("level move"), 0),
        (Turn::Agent("next", json!({}), "next"), 1),
        (Turn::Person("step"), 2),
        (Turn::Agent("back-next", json!({}), "back-next"), 1),
        (Turn::Person("break DONE->RUNNING"), 1),
        (Turn::Agent("continue", json!({}), "continue"), 19),
        (Turn::Person("goto 11"), 11),
        (Turn::Agent("flip", json!({}), "flip"), 12),
        (Turn::Person("level goal"), 12),
        (
            Turn::Agent(
                "note",
                json!({"text": ["the", "fork", "skips", "the", "write"]}),
                "note the fork skips the write",
            ),
            12,
        ),
    ];

    let mut prompt = String::new();
    for (turn, (taken, position)) in (2..).zip(turns) {
        let by = match taken {
            Turn::Person(line) => {
                person.typed(line);
                "person"
            }
            Turn::Agent(tool, arguments, printed) => {
                agent.call(tool, &arguments);
                let shown = person.prompted();
                let landed = format!("\nagent: {printed} -> step {position}\n");
                assert!(shown.starts_with(&landed), "turn {turn}: {shown}");
                "agent"
            }
        };

        let (agent_at, place) = agent.call("where", &json!({}));
        let person_at = person.typed("where");
        assert_eq!(before_prompt(&person_at), agent_at, "turn {turn}");
        assert_eq!(place["position"], position, "turn {turn}: {agent_at}");
        prompt = person_at[agent_at.len()..].to_owned();
        let (agent_history, _) = agent.call("history", &json!({}));
        let person_history = person.typed("history");
        assert_eq!(before_prompt(&person_history), agent_history, "turn {turn}");
        assert_eq!(agent_history.lines().count(), turn, "{agent_history}");
        assert_eq!(last_by(&agent_history), by, "turn {turn}");
    }

    assert!(person.ended("quit").success());
    let left = deadline.saturating_duration_since(Instant::now());
    let resumed = ran_within(binary(dir.path(), &[]), "", left);
    assert!(resumed.status.success(), "{resumed:?}");
    assert_eq!(String::from_utf8_lossy(&resumed.stdout), prompt);
}
