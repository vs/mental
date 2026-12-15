//! Compiles a repository's working tree into a model of the system: the
//! build model of the project in one directory and, when it has no gap, its
//! reference sites with their outcomes, the pack of each package the sites
//! reach, found in a store or generated from its declaration, the facts of
//! its code, the records derived from them and what an LLM writes into
//! those, written to `.mental/`.
#![deny(clippy::wildcard_enum_match_arm)]

pub mod backend;
mod build;
pub mod cache;
mod cli;
mod duplicates;
pub mod ledger;
mod packs;
mod repo;
pub mod rounds;
/// Compiled into the build script, which hashes the source with it; here
/// only for its tests.
#[cfg(test)]
mod source;
pub mod stage4;
mod stage5;
mod stage6;
mod store;

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use mental_extract::{
    Analysis, BuildModel, Declaration, DistRecord, Environment, Facts, Generated, PythonFile,
    Reached, Sites, UsedPack, analyse, build_model, reached_packs,
};
use mental_model::{BuildUnit, Diagnostic, PackUse};
use serde_json::Value;

use crate::backend::{AGENT, Attempt, Llm, Outcome};
use crate::build::{Built, StageThree, StageTwo};
use crate::cache::Cache;
use crate::ledger::{Ledger, Tokens};
use crate::rounds::{Ran, Settled};
use crate::stage4::{Asker, Stage4};
use crate::store::{Found, Stores};

pub use cli::{Cli, Command, TaskAction};
pub use stage6::{Component, Ladder};

/// How a command that ran ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// No error-level diagnostic: exit code 0.
    Success,
    /// At least one error-level diagnostic: exit code 1.
    Failure,
}

impl Status {
    #[must_use]
    pub fn code(self) -> u8 {
        match self {
            Status::Success => 0,
            Status::Failure => 1,
        }
    }
}

/// What `mentalc` reads from its environment.
pub struct Env {
    /// The user's Mental folder, which holds the user store of packs.
    pub home: PathBuf,
    /// `PATH`, where the `agent-cli` backend finds the agent's CLI.
    pub path: Option<OsString>,
    /// `ANTHROPIC_API_KEY`, which the `api` backend calls with.
    pub api_key: Option<String>,
}

/// Runs `cli` on the project in `dir`, with `env`, reads a submitted answer
/// from `input`, and prints to `out`. A closed `out`, as when a pipe's
/// reader quits, is not an error.
///
/// # Errors
///
/// When the tool itself fails: a file it cannot read or write, a pack it
/// cannot store, a name that is not UTF-8 or a symbolic link to source it
/// does not follow, a project directory whose path is not UTF-8, a type
/// checker that cannot open the project or its environment, or stage 4's
/// cache, call ledger or backend, or a task `--offline` finds no answer to
/// in the cache. No model file is then written. Under `--llm agent`, also a
/// build with a task still open, a task command on a build that stops
/// before stage 4, an answer on `input` that is not JSON, and a submit for
/// a task that is not open; such a submit writes nothing.
///
/// # Panics
///
/// When a declaration compiled into `mentalc` does not read, which its
/// tests rule out.
pub fn run(
    cli: &Cli,
    dir: &Path,
    env: &Env,
    input: &mut dyn Read,
    out: &mut dyn Write,
) -> anyhow::Result<Status> {
    match &cli.command {
        Command::Build { json, llm, offline } => build(dir, env, llm, *offline, *json, out),
        Command::Task {
            action: TaskAction::Next { json },
        } => task(dir, env, None, *json, out),
        Command::Task {
            action: TaskAction::Submit { task: hash, json },
        } => {
            let mut text = String::new();
            input.read_to_string(&mut text).context(
                "cannot read the answer from stdin; pipe the answer, as UTF-8 JSON, into \
                 `mentalc task submit <task>`",
            )?;
            let answer = serde_json::from_str(&text).context(
                "the answer on stdin is not JSON; pipe the answer, as JSON that matches the \
                 task's schema, into `mentalc task submit <task>`",
            )?;
            task(dir, env, Some((hash, answer)), *json, out)
        }
    }
}

/// `mentalc build`: the model of the project in `dir`, written to
/// `.mental/`, with stage 4's answers from `llm`, which `offline` keeps to
/// the cache, and its diagnostics printed as `json` or text.
fn build(
    dir: &Path,
    env: &Env,
    llm: &Llm,
    offline: bool,
    json: bool,
    out: &mut dyn Write,
) -> anyhow::Result<Status> {
    let mut built = stages(dir, env)?;
    let asked = match &built.stage_three {
        Some(stage_three) => {
            let Ran { outcome, asked } = stage_four(dir, env, llm, offline, stage_three)?;
            built.finish(outcome);
            Some(asked)
        }
        None => None,
    };
    repo::write(dir, &built.files)?;
    let printed = if json {
        cli::print_json(out, &built.diagnostics)
    } else {
        cli::print_text(out, &built, asked.as_ref())
    };
    ended(printed, built.status())
}

/// `mentalc task next`, or with `submitted`, a task's hash and its answer,
/// `mentalc task submit`: the answer checked, kept and logged, and its
/// items cached, as the round driver records a call; then the task open
/// next printed, the submitted unit's repair first, as one JSON line when
/// `json` is set.
fn task(
    dir: &Path,
    env: &Env,
    submitted: Option<(&String, Value)>,
    json: bool,
    out: &mut dyn Write,
) -> anyhow::Result<Status> {
    let built = stages(dir, env)?;
    let Some(three) = &built.stage_three else {
        bail!(
            "the build stops before stage 4, so there is no task to hand out; run `mentalc build` \
             to see why"
        );
    };
    let readme = repo::readme(dir)?;
    let stage = || {
        Stage4::new(
            &three.system,
            &three.derived,
            &three.facts,
            &three.ladder,
            &three.barrier,
            &three.files,
            readme.as_deref(),
        )
    };
    let mental = dir.join(".mental");
    let cache = Cache::open(&mental);
    let mut ledger = Ledger::open(&mental)?;
    let Settled {
        stage: mut settled,
        open,
        ..
    } = rounds::settle(stage(), &cache, ledger.lines())?;
    let next = match submitted {
        None => open.into_iter().next(),
        Some((hash, answer)) => {
            let asked =
                (open.into_iter().find(|task| task.hash() == *hash)).with_context(|| {
                    format!(
                        "`{hash}` is no open task: it is answered, already tried, out of tries, or \
                     asked anew since its code changed; run `mentalc task next` for the task open \
                     now"
                    )
                })?;
            let attempt = Attempt {
                task: asked.key.clone(),
                outcome: Outcome::Answered(answer),
                tokens: Tokens::default(),
                cost_usd: 0.0,
                model: None,
            };
            rounds::record(&mut settled, &asked, &attempt, AGENT, &cache, &mut ledger)?;
            let Settled { open, .. } = rounds::settle(stage(), &cache, ledger.lines())?;
            let repair = open.iter().position(|task| task.key == asked.key);
            open.into_iter().nth(repair.unwrap_or(0))
        }
    };
    ended(cli::print_task(out, next.as_ref(), json), Status::Success)
}

/// Stages 1 to 3 of the project in `dir`: its build model and, when it has
/// no gap, its sites, packs, facts and mechanical model.
fn stages(dir: &Path, env: &Env) -> anyhow::Result<Built> {
    let tree = repo::read(dir)?;
    let members = tree.members();
    let (model, diagnostics) = build_model(&tree.files(&members));
    let stage_two = if build::ready(&diagnostics) {
        Some(stage_two(dir, &env.home, &tree.path, &model)?)
    } else {
        None
    };
    Ok(build::build(model, diagnostics, stage_two))
}

/// `status`, once `printed` is out; a closed output, as when a pipe's
/// reader quits, is not an error.
fn ended(printed: io::Result<()>, status: Status) -> anyhow::Result<Status> {
    match printed {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(status),
    }
}

/// Where the `api` backend calls the Anthropic API.
const API: &str = "https://api.anthropic.com";

/// Stage 4 of `three`, the project in `dir`: its answers from the cache in
/// `.mental/`, else from the backend `llm` picks. A backend `build` drives
/// is opened at the first task the cache cannot settle, which `offline`
/// forbids, so a build that calls nothing needs no `claude` and no key.
/// Under `agent`, the agent's answers are read back from the cache and the
/// call ledger, and a task they leave open is an error.
fn stage_four(
    dir: &Path,
    env: &Env,
    llm: &Llm,
    offline: bool,
    three: &StageThree,
) -> anyhow::Result<Ran> {
    let readme = repo::readme(dir)?;
    let stage = Stage4::new(
        &three.system,
        &three.derived,
        &three.facts,
        &three.ladder,
        &three.barrier,
        &three.files,
        readme.as_deref(),
    );
    let mental = dir.join(".mental");
    let cache = Cache::open(&mental);
    let mut ledger = Ledger::open(&mental)?;
    let driven = match llm {
        Llm::Driven(driven) => driven,
        Llm::Agent => {
            let Settled { stage, open, asked } = rounds::settle(stage, &cache, ledger.lines())?;
            let open = match open.len() {
                0 => {
                    let outcome = stage.finish(Asker::Agent);
                    return Ok(Ran { outcome, asked });
                }
                1 => "1 task of stage 4 is open".to_owned(),
                many => format!("{many} tasks of stage 4 are open"),
            };
            bail!(
                "{open}, and `--llm agent` asks none itself; run `mentalc task next` and answer \
                 each task it gives with `mentalc task submit`, then build again"
            );
        }
    };
    let open = (!offline).then_some(|| backend::open(driven, dir, env, API));
    rounds::run(stage, open, &cache, &mut ledger)
}

/// Stage 2 of every build unit of `model`, in the project in `dir`, whose
/// path is `project_dir`: its sites, packs and facts.
fn stage_two(
    dir: &Path,
    home: &Path,
    project_dir: &str,
    model: &BuildModel,
) -> anyhow::Result<StageTwo> {
    let shipped = packs::shipped();
    let declarations: Vec<Declaration> = shipped
        .iter()
        .map(|shipped| Declaration {
            declared: &shipped.declared,
            generator: &shipped.generator,
        })
        .collect();
    let stores = Stores::new(dir, home);
    let mut found = StageTwo {
        files: Vec::new(),
        sites: Sites {
            sites: Vec::new(),
            anchors: Vec::new(),
        },
        facts: Facts::default(),
        packs: Vec::new(),
        diagnostics: Vec::new(),
        causes: Vec::new(),
    };
    for unit in &model.units {
        let others: Vec<&str> = model
            .units
            .iter()
            .filter(|other| other.id != unit.id)
            .map(|other| other.dir.as_str())
            .collect();
        let sources = repo::read_sources(dir, unit, &others)?;
        let files: Vec<PythonFile> = sources
            .files
            .iter()
            .map(|(path, text)| PythonFile { path, text })
            .collect();
        let records: Vec<DistRecord> = sources
            .records
            .iter()
            .map(|(dist_info, text)| DistRecord { dist_info, text })
            .collect();
        let environment = Environment {
            project_dir,
            records: &records,
        };
        let analysis = analyse(unit, &model.pins, &environment, &files, &declarations)
            .with_context(|| format!("cannot run the type checker on `{}`", unit.id))?;
        let sites = analysis.sites();
        let reached = reached_packs(unit, &model.pins, &sites.sites, &declarations)
            .expect("the sites were extracted, so the unit has its Python version");
        found
            .diagnostics
            .extend(analysis.problems().iter().cloned());
        let packs = packs_of(&stores, unit, &analysis, &reached, &mut found.diagnostics)?;
        let used: Vec<UsedPack> = packs
            .iter()
            .map(|(record, pack)| UsedPack {
                record: &record.id,
                pack,
            })
            .collect();
        let facts = analysis.facts(&used);
        let gated = analysis.gate(&facts, &model.pins, &reached, &model.left_out);
        found.causes.extend(gated.causes);
        found.diagnostics.extend(gated.problems);
        found.sites.sites.extend(sites.sites.iter().cloned());
        found.sites.anchors.extend(sites.anchors.iter().cloned());
        found.facts.entries.extend(facts.entries);
        found.facts.calls.extend(facts.calls);
        found.facts.configs.extend(facts.configs);
        found.facts.settings.extend(facts.settings);
        found.facts.effects.extend(facts.effects);
        found.facts.fields.extend(facts.fields);
        found.facts.obligations.extend(facts.obligations);
        found.facts.flows.extend(facts.flows);
        found.facts.anchors.extend(facts.anchors);
        let guards = &mut found.facts.guards;
        guards.unique_raises.extend(facts.guards.unique_raises);
        guards.version_raises.extend(facts.guards.version_raises);
        guards.isolation.extend(facts.guards.isolation);
        found.facts.deliveries.extend(facts.deliveries);
        found
            .packs
            .extend(packs.into_iter().map(|(record, _)| record));
        if !facts.stored.is_empty() {
            let (pack, default) = packs::database(&unit.id, &shipped);
            found.packs.push(pack);
            found.facts.guards.database = Some(default);
        }
        found.facts.stored.extend(facts.stored);
        found.files.extend(sources.files);
    }
    Ok(found)
}

/// The pack of each of `reached`, from a store or else generated and kept
/// in both stores, with the model's record of it; the problems of the
/// packs that could not be had go to `problems`.
fn packs_of(
    stores: &Stores,
    unit: &BuildUnit,
    analysis: &Analysis,
    reached: &[Reached],
    problems: &mut Vec<Diagnostic>,
) -> anyhow::Result<Vec<(PackUse, Generated)>> {
    let mut used = Vec::new();
    let mut missing = Vec::new();
    for reached in reached {
        match stores.find(reached)? {
            Found::Pack(pack) => used.push((packs::used(&unit.id, reached, &pack), pack)),
            Found::Invalid(problem) => problems.push(problem),
            Found::Missing => missing.push(*reached),
        }
    }
    for (reached, generated) in missing.iter().zip(analysis.generate_packs(&missing)) {
        match generated {
            Ok(pack) => {
                stores.keep(reached, &pack)?;
                used.push((packs::used(&unit.id, reached, &pack), pack));
            }
            Err(found) => problems.extend(found),
        }
    }
    Ok(used)
}
