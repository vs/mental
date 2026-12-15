//! The `replay` backend (specification 9.3): the answers of a file, for
//! tests and CI, so a build runs with no LLM.
#![expect(clippy::disallowed_methods, reason = "G4 edge: reads the replay file")]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use mental_model::Id;
use serde::Deserialize;
use serde_json::Value;

use super::{Attempt, Backend, BackendError, Outcome};
use crate::ledger::Tokens;
use crate::stage4::{Role, Task};

/// The answers of a replay file, each under the role and the subject of
/// the task it answers. A repair is answered from its unit's line.
pub struct Replay {
    path: PathBuf,
    answers: BTreeMap<(Role, Vec<Id>), Value>,
}

/// One line of a replay file: the answer to the task of `role` about
/// `subject`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Line {
    pub(crate) role: Role,
    pub(crate) subject: Vec<Id>,
    pub(crate) answer: Value,
}

/// The lines of `text`, a replay file, or why it does not read: a line
/// that is no answer, answers a repair, or answers a task an earlier line
/// answers.
pub(crate) fn lines(text: &str) -> Result<Vec<Line>, String> {
    let mut answered = BTreeSet::new();
    let mut read = Vec::new();
    for (index, text) in text.lines().enumerate() {
        let number = index + 1;
        let line: Line = serde_json::from_str(text).map_err(|error| {
            format!(
                "line {number} does not read ({error}); write each line as \
                 {{\"role\":\"<vocabulary|name|summarize|step|charter|group>\",\"subject\":[<IDs>],\"answer\":{{…}}}}"
            )
        })?;
        if line.role == Role::Repair {
            return Err(format!(
                "line {number} answers a repair; give the answer under its unit's role, which a \
                 repair is answered from"
            ));
        }
        if !answered.insert((line.role, line.subject.clone())) {
            let subject = serde_json::to_string(&line.subject).expect("IDs are strings");
            return Err(format!(
                "line {number} answers the {} task about {subject} again; keep one answer to \
                 each task",
                line.role.word()
            ));
        }
        read.push(line);
    }
    Ok(read)
}

impl Replay {
    /// The answers of the replay file at `path`.
    ///
    /// # Errors
    ///
    /// When the file cannot be read or a line does not read.
    pub fn open(path: &Path) -> Result<Replay, BackendError> {
        let shown = path.display();
        let text = fs::read_to_string(path).map_err(|error| {
            BackendError(format!(
                "cannot read the replay file `{shown}` ({error}); pass `--llm replay=<file>` with \
                 a file of answers, its path from the project's folder"
            ))
        })?;
        let lines = lines(&text)
            .map_err(|reason| BackendError(format!("the replay file `{shown}`: {reason}")))?;
        let answers = (lines.into_iter())
            .map(|line| ((line.role, line.subject), line.answer))
            .collect();
        Ok(Replay {
            path: path.to_owned(),
            answers,
        })
    }
}

impl Backend for Replay {
    fn name(&self) -> &'static str {
        "replay"
    }

    fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>) {
        let mut attempts = Vec::new();
        for task in round {
            let role = task.unit_role();
            let Some(answer) = self.answers.get(&(role, task.subject.clone())) else {
                let subject = serde_json::to_string(&task.subject).expect("IDs are strings");
                let error = BackendError(format!(
                    "the replay file `{}` has no answer to {}; add the line \
                     {{\"role\":\"{}\",\"subject\":{subject},\"answer\":{{…}}}} to it",
                    self.path.display(),
                    task.about(),
                    role.word()
                ));
                return (attempts, Err(error));
            };
            attempts.push(Attempt {
                task: task.key.clone(),
                outcome: Outcome::Answered(answer.clone()),
                tokens: Tokens::default(),
                cost_usd: 0.0,
                model: None,
            });
        }
        (attempts, Ok(()))
    }
}
