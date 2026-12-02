//! Compiles a repository's working tree into a model of the system: the
//! build model of the project in one directory and, when it has no gap, its
//! reference sites with their outcomes and the pack of each package the
//! sites reach, found in a store or generated from its declaration, written
//! to `.mental/`.
#![deny(clippy::wildcard_enum_match_arm)]

mod build;
mod cli;
mod packs;
mod repo;
/// Compiled into the build script, which hashes the source with it; here
/// only for its tests.
#[cfg(test)]
mod source;
mod store;

use std::io::{self, Write};
use std::path::Path;

use anyhow::Context;
use mental_extract::{
    Declaration, DistRecord, Environment, PythonFile, Reached, Sites, build_model, extract_sites,
    generate_packs, reached_packs,
};
use mental_model::{BuildUnit, Diagnostic, PackUse, Pin};

use crate::build::StageTwo;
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

/// Runs `cli` on the project in `dir` and prints to `out`. `home` is the
/// user's Mental folder, which holds the user store of packs. A closed
/// `out`, as when a pipe's reader quits, is not an error.
///
/// # Errors
///
/// When the tool itself fails: a file it cannot read or write, a pack it
/// cannot store, a name that is not UTF-8 or a symbolic link to source it
/// does not follow, a project directory whose path is not UTF-8, or a type
/// checker that cannot open the project or its environment.
///
/// # Panics
///
/// When a declaration compiled into `mentalc` does not read, which its
/// tests rule out.
pub fn run(cli: &Cli, dir: &Path, home: &Path, out: &mut dyn Write) -> anyhow::Result<Status> {
    let Command::Build { json } = cli.command;
    let tree = repo::read(dir)?;
    let members = tree.members();
    let (model, diagnostics) = build_model(&tree.files(&members));
    let stage_two = if build::ready(&diagnostics) {
        let shipped = packs::shipped();
        let declarations: Vec<Declaration> = shipped
            .iter()
            .map(|shipped| Declaration {
                declared: &shipped.declared,
                generator: &shipped.generator,
            })
            .collect();
        let project_dir = tree.path.as_str();
        let stores = Stores::new(dir, home);
        let mut found = StageTwo {
            sites: Sites {
                sites: Vec::new(),
                anchors: Vec::new(),
            },
            packs: Vec::new(),
            diagnostics: Vec::new(),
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
            let failed = || format!("cannot run the type checker on `{}`", unit.id);
            let (sites, problems) =
                extract_sites(unit, &model.pins, &environment, &files).with_context(failed)?;
            let reached = reached_packs(unit, &model.pins, &sites.sites, &declarations)
                .expect("the sites were extracted, so the unit has its Python version");
            let (packs, pack_problems) =
                packs_of(&stores, unit, &model.pins, &environment, &reached, failed)?;
            found.sites.sites.extend(sites.sites);
            found.sites.anchors.extend(sites.anchors);
            found.packs.extend(packs);
            found.diagnostics.extend(problems);
            found.diagnostics.extend(pack_problems);
        }
        Some(found)
    } else {
        None
    };
    let built = build::build(model, diagnostics, stage_two);
    repo::write(dir, &built.files)?;
    let printed = if json {
        cli::print_json(out, &built.diagnostics)
    } else {
        cli::print_text(out, &built)
    };
    match printed {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(built.status()),
    }
}

/// The pack of each of `reached`, from a store or else generated and kept
/// in both stores, as the model's record of it; and the problems of the
/// packs that could not be had. `failed` says that the checker failed.
fn packs_of(
    stores: &Stores,
    unit: &BuildUnit,
    pins: &[Pin],
    environment: &Environment,
    reached: &[Reached],
    failed: impl Fn() -> String,
) -> anyhow::Result<(Vec<PackUse>, Vec<Diagnostic>)> {
    let mut used = Vec::new();
    let mut problems = Vec::new();
    let mut missing = Vec::new();
    for reached in reached {
        match stores.find(reached)? {
            Found::Pack(pack) => used.push(packs::used(&unit.id, reached, &pack)),
            Found::Invalid(problem) => problems.push(problem),
            Found::Missing => missing.push(*reached),
        }
    }
    if !missing.is_empty() {
        let generated = generate_packs(unit, pins, environment, &missing).with_context(failed)?;
        for (reached, generated) in missing.iter().zip(generated) {
            match generated {
                Ok(pack) => {
                    stores.keep(reached, &pack)?;
                    used.push(packs::used(&unit.id, reached, &pack));
                }
                Err(found) => problems.extend(found),
            }
        }
    }
    Ok((used, problems))
}
