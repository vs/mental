//! The round driver (specification 9.3): asks stage 4's tasks round by
//! round, from the cache first and the backend for the rest, logs each call
//! in the ledger and keeps each accepted item in the cache. Under the `agent`
//! backend it settles stage 4 from the cache and the agent's logged answers.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::DerefMut;

use anyhow::bail;
use mental_model::Diagnostic;

use crate::backend::{AGENT, Attempt, Backend, BackendError, Outcome};
use crate::cache::{Cache, canonical};
use crate::ledger::{Item, KnownBy, Ledger, Line, Verdict};
use crate::stage4::{Accepted, Asker, Finished, Role, Stage4, Task, template};

/// What running stage 4 gave.
#[derive(Debug)]
pub struct Ran {
    /// Every name, summary and term, or a diagnostic per unit that no
    /// answer passed.
    pub outcome: Result<Finished, Vec<Diagnostic>>,
    pub asked: Asked,
}

/// How stage 4 got its answers.
#[derive(Debug, Default, PartialEq)]
pub struct Asked {
    /// The tasks asked, a repair not counted.
    pub tasks: usize,
    /// The tasks a cached answer settled.
    pub cached: usize,
    /// The calls to the backend, repairs included.
    pub calls: usize,
    /// The calls that ask a unit asked before, a refused call's retry
    /// included.
    pub repairs: usize,
    pub tokens: u64,
    pub cost_usd: f64,
    /// Why each cached answer that failed its checks was asked again.
    pub misses: Vec<String>,
}

/// Runs `stage` to its end: each round's tasks from `cache`, a cached
/// answer checked again, and the rest from the backend `open_backend`
/// gives, its names packed as many to a call as it asks. `open_backend`
/// is called at the first task the cache cannot settle, so a build the
/// cache answers whole opens no backend; with none, the build is offline,
/// and such a task is an error. Each call gets one line in `ledger`, after
/// its answer is kept and before its accepted items are, so a record's
/// `call` always names a line. When the backend stops partway through a
/// round, the calls it gave are logged and kept first.
///
/// # Errors
///
/// When the cache, the ledger, opening the backend or the backend fails,
/// or the build is offline and a task's cached answer is missing or fails
/// its checks.
///
/// # Panics
///
/// When the backend does not give one attempt per task of its round, in
/// its order, or at most that many, still in its order, with its error.
pub fn run<'b, B: DerefMut<Target = dyn Backend + 'b>>(
    mut stage: Stage4,
    mut open_backend: Option<impl FnOnce() -> Result<B, BackendError>>,
    cache: &Cache,
    ledger: &mut Ledger,
) -> anyhow::Result<Ran> {
    let offline = open_backend.is_none();
    let mut opened: Option<B> = None;
    let mut asked = Asked::default();
    let mut looked_up = BTreeSet::new();
    let mut called = BTreeSet::new();
    loop {
        let open = from_cache(&mut stage, cache, offline, &mut looked_up, &mut asked)?;
        if open.is_empty() {
            break;
        }
        if opened.is_none() {
            let open_backend = (open_backend.take())
                .expect("an offline build stops at the first task the cache cannot settle");
            opened = Some(open_backend()?);
        }
        let backend = (opened.as_deref_mut()).expect("the backend was opened above");
        let open = stage.pack(open, backend.pack());
        let (attempts, stopped) = backend.answer(&open);
        let given = match &stopped {
            Ok(()) => attempts.len() == open.len(),
            Err(_) => attempts.len() <= open.len(),
        };
        assert!(
            given,
            "a backend gives one attempt per task of its round, or at most that many and its error"
        );
        let mut rest = open.iter();
        for attempt in attempts {
            let task = (rest.by_ref())
                .find(|task| task.key == attempt.task)
                .expect("a backend answers its round in order");
            asked.calls += 1;
            let mut again = false;
            for unit in stage.units(task) {
                again |= !called.insert(unit);
            }
            asked.repairs += usize::from(again);
            let tokens = attempt.tokens;
            asked.tokens += tokens.input + tokens.cached + tokens.output;
            asked.cost_usd += attempt.cost_usd;
            record(&mut stage, task, &attempt, backend.name(), cache, ledger)?;
        }
        stopped?;
    }
    Ok(Ran {
        outcome: stage.finish(Asker::Build),
        asked,
    })
}

/// Stage 4 under the `agent` backend, as far as `cache` and the agent's
/// answers in the ledger's `lines` take it.
pub struct Settled {
    pub stage: Stage4,
    /// The tasks of the round where it stops, each waiting for the agent's
    /// answer; none once every unit is accepted or unchecked.
    pub open: Vec<Task>,
    pub asked: Asked,
}

/// Runs `stage` as far as it goes without asking anything: each round's
/// tasks from `cache`, then each task left open settled by the agent's
/// answer to it in `lines`, the call ledger's, as many rounds as these
/// settle. The agent answers each task in its own process, so a unit's
/// tries are counted from its failed lines (specification 9.4): those since
/// its last acceptance, each to the task the unit was asked then. A line
/// to a task the unit is no longer asked, as before its code changed,
/// counts none, so a fix asks a unit out of tries anew. A line whose
/// answer the checks pass now, as when they changed since it failed them,
/// is stale: it counts no try and settles nothing, so its unit stays open
/// until the agent answers it again. A line that keeps no answer, as a hand
/// may leave one, is a call that gave none.
///
/// # Errors
///
/// When the cache fails, or an answer a line names is no longer kept.
pub fn settle(mut stage: Stage4, cache: &Cache, lines: &[Line]) -> anyhow::Result<Settled> {
    let mut asked = Asked::default();
    let mut looked_up = BTreeSet::new();
    let mut read_to = BTreeMap::new();
    loop {
        let open = from_cache(&mut stage, cache, false, &mut looked_up, &mut asked)?;
        let mut answered = false;
        for task in &open {
            let units = stage.units(task);
            let since = (read_to.entry(units.clone())).or_insert_with(|| {
                let accepted =
                    |line: &Line| line.items.iter().any(|item| units.contains(&item.key));
                lines.iter().rposition(accepted).map_or(0, |at| at + 1)
            });
            let hash = task.hash();
            let to_task =
                |line: &Line| line.backend == AGENT && line.units == units && line.task == hash;
            while let Some(at) = (*since..lines.len()).find(|&at| to_task(&lines[at])) {
                *since = at + 1;
                let Some(answer) = lines[at].answer.as_deref() else {
                    stage.fail(task, "the `agent` line of this task keeps no answer");
                    answered = true;
                    break;
                };
                let mut judged = stage.clone();
                let passes_now = (judged.accept(task, &cache.answer(answer)?).failures).is_empty();
                if !passes_now {
                    stage = judged;
                    answered = true;
                    break;
                }
            }
        }
        if !answered {
            return Ok(Settled { stage, open, asked });
        }
    }
}

/// The open tasks of the next round of `stage` that has any, once each of
/// its first-asked tasks not in `looked_up` is counted in `asked` and
/// looked up in `cache`, and settled by a cached answer that passes its
/// checks again; none once no round is left. A cached answer that fails is
/// a miss in `asked`, and its unit is asked its task again.
///
/// # Errors
///
/// When the cache fails, or the build is `offline` and a task's cached
/// answer is missing or fails its checks.
fn from_cache(
    stage: &mut Stage4,
    cache: &Cache,
    offline: bool,
    looked_up: &mut BTreeSet<String>,
    asked: &mut Asked,
) -> anyhow::Result<Vec<Task>> {
    loop {
        let round = stage.ready_tasks();
        if round.is_empty() {
            return Ok(round);
        }
        let first_asked = (round.iter()).filter(|task| task.role != Role::Repair);
        for task in first_asked.filter(|task| looked_up.insert(task.key.clone())) {
            asked.tasks += 1;
            let Some(answer) = cache.get(&task.key)? else {
                if offline {
                    bail!(
                        "`--offline` forbids every LLM call, and the cache has no answer to {}; \
                         build without `--offline` to ask it",
                        task.about()
                    );
                }
                continue;
            };
            let failures = stage.recheck(task, &answer);
            if failures.is_empty() {
                asked.cached += 1;
                continue;
            }
            let failed: Vec<&str> = failures.iter().map(|failure| &*failure.message).collect();
            let miss = format!(
                "the cached answer to {} fails its checks now: {}",
                task.about(),
                failed.join("; ")
            );
            if offline {
                bail!("{miss}; build without `--offline` to ask it again");
            }
            asked.misses.push(format!("{miss}; asked again"));
        }
        let open: Vec<Task> = (stage.ready_tasks().into_iter())
            .filter(|task| round.iter().any(|asked| asked.key == task.key))
            .collect();
        if !open.is_empty() {
            return Ok(open);
        }
    }
}

/// Settles `task` of `stage` by `attempt`, `backend`'s call to it: its
/// answer kept in `cache` first, then its line appended to `ledger`, then
/// each item it passed cached, so a record's `call` always names a line.
///
/// # Errors
///
/// When the cache or the ledger fails.
pub(crate) fn record(
    stage: &mut Stage4,
    task: &Task,
    attempt: &Attempt,
    backend: &str,
    cache: &Cache,
    ledger: &mut Ledger,
) -> anyhow::Result<()> {
    let units = stage.units(task);
    let (answer, accepted) = match &attempt.outcome {
        Outcome::Answered(answer) => (Some(cache.keep(answer)?), stage.accept(task, answer)),
        Outcome::Failed(reason) => (None, stage.fail(task, reason)),
    };
    ledger.append(&line(task, units, attempt, backend, answer, &accepted))?;
    for (key, own) in &accepted.items {
        cache.put(key, own)?;
    }
    Ok(())
}

/// The ledger line of `attempt`, `backend`'s call to `task` about `units`,
/// whose answer is kept under the hash `answer`, when it gave one, and gave
/// `accepted`.
fn line(
    task: &Task,
    units: Vec<String>,
    attempt: &Attempt,
    backend: &str,
    answer: Option<String>,
    accepted: &Accepted,
) -> Line {
    let items = accepted.items.iter().map(|(key, own)| Item {
        key: key.clone(),
        answer: canonical(own).1,
    });
    let checks = accepted.failures.iter().map(|failure| Verdict {
        check: failure.check,
        failure: failure.message.clone(),
    });
    Line {
        role: task.role,
        backend: backend.to_owned(),
        model: (attempt.model.clone()).unwrap_or_else(|| task.model.to_owned()),
        model_known_by: match attempt.model {
            Some(_) => KnownBy::Reported,
            None => KnownBy::Requested,
        },
        template: template(task.role),
        task: task.hash(),
        units,
        answer,
        items: items.collect(),
        records: task.subject.clone(),
        checks: checks.collect(),
        tokens: attempt.tokens,
        cost_usd: attempt.cost_usd,
    }
}
