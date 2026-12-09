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
pub mod ledger;
mod packs;
mod repo;
pub mod rounds;
/// Compiled into the build script, which hashes the source with it; here
/// only for its tests.
#[cfg(test)]
mod source;
pub mod stage4;
mod store;

use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use anyhow::Context;
use mental_extract::{
    Analysis, BuildModel, Declaration, DistRecord, Environment, Facts, Generated, PythonFile,
    Reached, Sites, UsedPack, analyse, build_model, reached_packs,
};
use mental_model::{BuildUnit, Diagnostic, PackUse};

use crate::backend::Llm;
use crate::build::{StageThree, StageTwo};
use crate::cache::Cache;
use crate::ledger::Ledger;
use crate::rounds::Ran;
use crate::stage4::Stage4;
use crate::store::{Found, Stores};

pub use cli::{Cli, Command};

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

/// Runs `cli` on the project in `dir`, with `env`, and prints to `out`. A
/// closed `out`, as when a pipe's reader quits, is not an error.
///
/// # Errors
///
/// When the tool itself fails: a file it cannot read or write, a pack it
/// cannot store, a name that is not UTF-8 or a symbolic link to source it
/// does not follow, a project directory whose path is not UTF-8, a type
/// checker that cannot open the project or its environment, or stage 4's
/// cache, call ledger or backend, or a task `--offline` finds no answer to
/// in the cache. No model file is then written.
///
/// # Panics
///
/// When a declaration compiled into `mentalc` does not read, which its
/// tests rule out.
pub fn run(cli: &Cli, dir: &Path, env: &Env, out: &mut dyn Write) -> anyhow::Result<Status> {
    let Command::Build { json, llm, offline } = &cli.command;
    let tree = repo::read(dir)?;
    let members = tree.members();
    let (model, diagnostics) = build_model(&tree.files(&members));
    let stage_two = if build::ready(&diagnostics) {
        Some(stage_two(dir, &env.home, &tree.path, &model)?)
    } else {
        None
    };
    let mut built = build::build(model, diagnostics, stage_two);
    let asked = match &built.stage_three {
        Some(stage_three) => {
            let Ran { outcome, asked } = stage_four(dir, env, llm, *offline, stage_three)?;
            built.finish(outcome);
            Some(asked)
        }
        None => None,
    };
    repo::write(dir, &built.files)?;
    let printed = if *json {
        cli::print_json(out, &built.diagnostics)
    } else {
        cli::print_text(out, &built, asked.as_ref())
    };
    match printed {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(built.status()),
    }
}

/// Where the `api` backend calls the Anthropic API.
const API: &str = "https://api.anthropic.com";

/// Stage 4 of `three`, the project in `dir`: its answers from the cache in
/// `.mental/`, else from the backend `llm` picks, opened at the first task
/// the cache cannot settle, which `offline` forbids: a build that calls
/// nothing needs no `claude` and no key.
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
        &three.files,
        readme.as_deref(),
    );
    let mental = dir.join(".mental");
    let mut ledger = Ledger::open(&mental)?;
    let open = (!offline).then_some(|| backend::open(llm, dir, env, API));
    rounds::run(stage, open, &Cache::open(&mental), &mut ledger)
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
