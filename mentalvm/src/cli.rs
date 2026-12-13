//! The command line: `mentalvm run`, `search`, `replay` and `check`, each in a
//! project's root on the model `mentalc build` wrote to `.mental/`, with
//! the run files in `.mental/runs/`. The file-system and output edge.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::fs::{self, File, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, anyhow, bail};
use clap::builder::{PossibleValuesParser, TypedValueParser as _};
use clap::{Parser, Subcommand};
use mental_model::LevelKind;

use crate::levels::{CheckReport, LEVELS, check, fold, is_illegal_write, word};
use crate::load::{FILES, ModelFiles, Program, load};
use crate::replay::{Replayed, Verdict, replay, run};
use crate::run::{RunFile, RunResult, from_json, model_hash, to_json, witness_file_name};
use crate::search::{Bounds, Report, Violation, explore};
use crate::step::{Cap, Outcome};
use crate::trace::{ending, render};

/// Runs the model `mentalc build` wrote.
#[derive(Debug, Parser)]
#[command(name = "mentalvm", version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Clone, Debug, Subcommand)]
pub enum Command {
    /// Follow a stored run, then the first choice the bounds offer each time, until the run
    /// ends; writes it to `.mental/runs/run.json`
    Run {
        /// A run file `mentalvm search` or `mentalvm run` wrote; without one, the run starts
        /// from nothing within the acceptance bounds
        run: Option<PathBuf>,
    },
    /// Search every ordering within the bounds for a violation; writes each violation's
    /// witness to `.mental/runs/`
    Search(Bounds),
    /// Give each choice of a stored run its verdict on the current model
    Replay {
        /// A run file `mentalvm search` or `mentalvm run` wrote
        run: PathBuf,
        /// Fold the trace to one line per instance at this level, and fail when a step makes a
        /// transition no class it can belong to holds
        #[arg(long, value_parser = PossibleValuesParser::new(LEVELS.map(word)).map(|text| {
            (LEVELS.into_iter().find(|kind| word(*kind) == text))
                .expect("clap passes only a level's word")
        }))]
        level: Option<LevelKind>,
    },
    /// Check that each class holds every transition its steps make, in each run where an actor
    /// sends only when every goal is at rest; lists the classes no run reached
    Check {
        /// The choices on one path
        #[arg(long, default_value_t = Bounds::acceptance().max_depth)]
        max_depth: u32,
        /// The configurations explored
        #[arg(long, default_value_t = Bounds::acceptance().max_configurations)]
        max_configurations: u64,
    },
}

/// How a command that ran ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Clean, or every choice matched: exit code 0.
    Success,
    /// A violation, a bound exceeded, or a choice not matched: exit code 1.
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

const RUNS: &str = ".mental/runs";
/// The file in `.mental/runs/` whose lock one `mentalvm` holds while it
/// writes there; it is never removed, so every process locks the same file.
const LOCK: &str = ".lock";

/// Runs `cli`'s command in the project in `dir` and prints to `out`.
///
/// # Errors
///
/// No model in `dir`, a model `load` refuses, a run file that cannot be
/// read, a witness that does not read back, or a file of `.mental/runs/`
/// that cannot be written: each says what to do.
pub fn execute(cli: &Cli, dir: &Path, out: &mut dyn Write) -> anyhow::Result<Status> {
    let files = read_model(dir)?;
    let program = load(&files).map_err(|error| anyhow!(".mental/{error}"))?;
    let model = model_hash(&files);
    let mut text = String::new();
    let status = match &cli.command {
        Command::Run { run: None } => ran(&program, &model, dir, None, &mut text)?,
        Command::Run { run: Some(path) } => {
            let stored = read_run(dir, path)?;
            changed(&model, path, &stored, &mut text);
            ran(&program, &model, dir, Some(stored), &mut text)?
        }
        Command::Search(bounds) => search(&program, &model, bounds, dir, &mut text)?,
        Command::Replay { run: path, level } => {
            let stored = read_run(dir, path)?;
            changed(&model, path, &stored, &mut text);
            let replayed = replay(&program, &stored.schedule, &stored.bounds);
            let (shown, checked) = match level {
                None => (render(&program, &replayed.steps), true),
                Some(level) => fold(&program, &replayed.steps, *level)
                    .map_err(|error| anyhow!(".mental/{error}"))?,
            };
            followed(&shown, &replayed, &mut text);
            if all_matched(&replayed) && checked {
                Status::Success
            } else {
                Status::Failure
            }
        }
        Command::Check {
            max_depth,
            max_configurations,
        } => checked(&program, *max_depth, *max_configurations, &mut text),
    };
    match out.write_all(text.as_bytes()) {
        Err(error) if error.kind() != io::ErrorKind::BrokenPipe => {
            Err(error).context("cannot write the output")
        }
        Ok(()) | Err(_) => Ok(status),
    }
}

/// The files of [`FILES`] in `dir`'s `.mental/`, as `mentalvm` reads them;
/// a missing one is left for [`load`] to refuse.
///
/// # Errors
///
/// No `.mental/model/` in `dir`, or a file there that cannot be read: each
/// says to run `mentalc build`.
pub fn read_model(dir: &Path) -> anyhow::Result<ModelFiles> {
    let mental = dir.join(".mental");
    if !mental.join("model").is_dir() {
        bail!(
            "there is no model in .mental/model/; run `mentalc build` in the project's root, \
             then run mentalvm there"
        );
    }
    let mut files = ModelFiles(BTreeMap::new());
    for &file in FILES {
        match fs::read_to_string(mental.join(file)) {
            Ok(text) => {
                files.0.insert(file.to_owned(), text);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(error).with_context(|| {
                    format!("cannot read .mental/{file}; run `mentalc build` to write it again")
                });
            }
        }
    }
    Ok(files)
}

fn read_run(dir: &Path, path: &Path) -> anyhow::Result<RunFile> {
    let shown = path.display();
    let text = fs::read_to_string(dir.join(path)).with_context(|| {
        format!(
            "cannot read the run file {shown}; give the path of a run file `mentalvm search` or \
             `mentalvm run` wrote"
        )
    })?;
    from_json(&text).map_err(|error| anyhow!("{shown}, {error}"))
}

/// Says when `stored` ran on another model than `model`; its verdicts are
/// then on the current one.
fn changed(model: &str, path: &Path, stored: &RunFile, text: &mut String) {
    if stored.model != model {
        let _ = writeln!(
            text,
            "the model changed since {} was written: its hash was {}, it is {model} now; the \
             verdicts are on the current model",
            path.display(),
            stored.model
        );
    }
}

/// `shown`, the trace of `followed` or its fold, each stored choice that
/// did not match, and how the run ended.
fn followed(shown: &str, followed: &Replayed, text: &mut String) {
    text.push_str(shown);
    let mut matched = 0;
    for (index, verdict) in followed.verdicts.iter().enumerate() {
        match verdict {
            Verdict::Matched => matched += 1,
            Verdict::Infeasible => {
                let _ = writeln!(text, "choice {} infeasible", index + 1);
            }
            Verdict::Diverged => {
                let _ = writeln!(text, "choice {} diverged", index + 1);
            }
        }
    }
    if !followed.verdicts.is_empty() {
        let stored = followed.verdicts.len();
        let _ = writeln!(text, "{matched} of {stored} choices matched");
    }
    let _ = writeln!(text, "{}", ending(followed.outcome.as_ref()));
}

fn all_matched(replayed: &Replayed) -> bool {
    (replayed.verdicts.iter()).all(|verdict| *verdict == Verdict::Matched)
}

/// `mentalvm run`: `stored`'s schedule, then the first offered choice each
/// time, written to `.mental/runs/run.json`.
fn ran(
    program: &Program,
    model: &str,
    dir: &Path,
    stored: Option<RunFile>,
    text: &mut String,
) -> anyhow::Result<Status> {
    let (bounds, schedule) = stored.map_or_else(
        || (Bounds::acceptance(), Vec::new()),
        |stored| (stored.bounds, stored.schedule),
    );
    let ran = run(program, &schedule, &bounds);
    followed(&render(program, &ran.steps), &ran, text);
    let outcome =
        (ran.outcome.as_ref()).expect("a run goes on until it ends, so it has an outcome");
    let result = match outcome {
        Outcome::Normal => RunResult::Normal,
        Outcome::BoundExceeded { cap } => RunResult::BoundExceeded { cap: *cap },
        violated => RunResult::Violation(
            Violation::of(violated).expect("every other outcome is a violation"),
        ),
    };
    let clean = result == RunResult::Normal && all_matched(&ran);
    let written = RunFile {
        model: model.to_owned(),
        bounds,
        binding: BTreeMap::new(),
        schedule: (ran.steps.iter()).map(|step| step.choice.clone()).collect(),
        result,
    };
    let name = "run.json";
    let json = checked_json(name, &written)?;
    let runs = locked_runs(dir)?;
    write_file(&runs, name, &json)?;
    let _ = writeln!(text, "wrote {RUNS}/{name}");
    Ok(if clean {
        Status::Success
    } else {
        Status::Failure
    })
}

/// `mentalvm search`: the witnesses of the last search in `.mental/runs/`
/// replaced by this one's. A search killed while it writes leaves the last
/// witnesses and at most a temporary file, which the next one removes.
fn search(
    program: &Program,
    model: &str,
    bounds: &Bounds,
    dir: &Path,
    text: &mut String,
) -> anyhow::Result<Status> {
    let report = explore(program, bounds);
    let written = witnesses(model, &report)?;
    let runs = locked_runs(dir)?;
    remove_files(&runs, |_, name| is_temporary(name))?;
    for (name, json) in &written {
        write_file(&runs, name, json)?;
    }
    let names: BTreeSet<&str> = (written.iter()).map(|(name, _)| name.as_str()).collect();
    remove_files(&runs, |path, name| {
        !names.contains(name) && is_witness(path, name)
    })?;
    let Report {
        bounds,
        violations,
        counts,
        exceeded,
    } = &report;
    let _ = writeln!(text, "bounds: {}", flags(bounds));
    let _ = writeln!(
        text,
        "explored {} configurations and {} transitions, at most {} choices deep",
        counts.configurations, counts.transitions, counts.max_depth
    );
    for ((violation, witness), (name, _)) in violations.iter().zip(&written) {
        let _ = writeln!(
            text,
            "{violation}: {} choices, {RUNS}/{name}",
            witness.len()
        );
    }
    match exceeded {
        Some(Cap::Minimize) => {
            let flag = Cap::Minimize.flag();
            let _ = writeln!(
                text,
                "witness not minimal: minimizer round cap, raise {flag}"
            );
        }
        Some(cap) => text.push_str(&exceeded_line(*cap, bounds)),
        None if violations.is_empty() => {
            let _ = writeln!(text, "none within these bounds");
        }
        None => {}
    }
    Ok(if violations.is_empty() && exceeded.is_none() {
        Status::Success
    } else {
        Status::Failure
    })
}

/// The line that says search's hard cap `cap`, at its value in `bounds`,
/// ended the walk.
fn exceeded_line(cap: Cap, bounds: &Bounds) -> String {
    let (name, value) = if cap == Cap::Depth {
        ("depth", u64::from(bounds.max_depth))
    } else {
        ("configurations", bounds.max_configurations)
    };
    let flag = cap.flag();
    format!("bound exceeded: {name}, at {flag} {value}; raise it to search further\n")
}

/// `mentalvm check`: the map check's bounds, then the first run that breaks
/// it folded to the level it breaks at, the hard cap that ended it, or the
/// classes no run reached.
fn checked(
    program: &Program,
    max_depth: u32,
    max_configurations: u64,
    text: &mut String,
) -> Status {
    let CheckReport {
        bounds,
        breach,
        unreached,
        exceeded,
    } = check(program, max_depth, max_configurations);
    let _ = writeln!(
        text,
        "bounds: --max-depth {} --max-configurations {}; fixed: one send per actor kind, one \
         activation per port, no redelivery, no preemption, one turn and one retry, and an \
         actor sends only when every goal is at rest",
        bounds.max_depth, bounds.max_configurations
    );
    if let Some((breach, choices)) = breach {
        let replayed = replay(program, &choices, &bounds);
        let (folded, _) = fold(program, &replayed.steps, breach.level)
            .expect("a breach is at a level the model has");
        text.push_str(&folded);
        let last = (replayed.steps.last()).expect("a breach's run has the step that breaks it");
        let cause = if is_illegal_write(&breach, last) {
            "the run ends in an illegal write, a transition its machine allows nowhere; run \
             `mentalvm search` for its minimized witness, then fix the write or the machine"
        } else {
            "the classes `mentalc build` cut miss a transition this run makes; run `mentalc \
             build` again, and if the check still fails, report it as a mentalc bug with the model"
        };
        let _ = writeln!(
            text,
            "the map check fails at the {} level: {cause}",
            word(breach.level)
        );
        return Status::Failure;
    }
    if let Some(cap) = exceeded {
        text.push_str(&exceeded_line(cap, &bounds));
        return Status::Failure;
    }
    for class in &unreached {
        let _ = writeln!(text, "no run reached {class}");
    }
    let _ = writeln!(text, "the map check passes");
    Status::Success
}

/// `bounds` as the flags that give them.
fn flags(bounds: &Bounds) -> String {
    let Bounds {
        requests,
        schedule_firings,
        commands,
        activations_per_port,
        duplicates,
        preemptions,
        turns,
        retries,
        max_depth,
        max_configurations,
        max_rounds,
    } = bounds;
    format!(
        "--requests {requests} --schedule-firings {schedule_firings} --commands {commands} \
         --activations-per-port {activations_per_port} --duplicates {duplicates} \
         --preemptions {preemptions} --turns {turns} --retries {retries} \
         --max-depth {max_depth} --max-configurations {max_configurations} \
         --max-rounds {max_rounds}"
    )
}

/// The run file of each witness of `report`, by its file name, each read
/// back to the run it stores; pure.
///
/// # Errors
///
/// A witness whose messages chain deeper than a run file reads back, or two
/// witnesses of one file name, which is a bug of `mentalvm`.
///
/// # Panics
///
/// When a run file that reads back holds another run: a bug of `to_json`
/// or `from_json`.
pub fn witnesses(model: &str, report: &Report) -> anyhow::Result<Vec<(String, String)>> {
    let mut names = BTreeSet::new();
    let mut written = Vec::new();
    for (violation, witness) in &report.violations {
        let name = witness_file_name(violation);
        if !names.insert(name.clone()) {
            bail!(
                "internal error: two witnesses of this search are both named {name}; report it \
                 as a mentalvm bug, with the model and the flags of the search"
            );
        }
        let run = RunFile {
            model: model.to_owned(),
            bounds: report.bounds.clone(),
            binding: BTreeMap::new(),
            schedule: witness.clone(),
            result: RunResult::Violation(violation.clone()),
        };
        let json = checked_json(&name, &run)?;
        written.push((name, json));
    }
    Ok(written)
}

/// `run` as the run file `name` holds it, once it reads back.
///
/// # Panics
///
/// When a run file that reads back holds another run: a bug of `to_json`
/// or `from_json`.
fn checked_json(name: &str, run: &RunFile) -> anyhow::Result<String> {
    let json = to_json(run);
    let back = from_json(&json).map_err(|error| {
        anyhow!(
            "{RUNS}/{name} would hold a chain of messages deeper than a run file reads back, 39 \
             activations each sent by the one before ({}); search again with a lower --retries \
             or --max-depth",
            error.problem
        )
    })?;
    assert!(
        back == *run,
        "a run file reads back to the run it stores (V17)"
    );
    Ok(json)
}

/// `.mental/runs/` while this process holds the lock on its lock file,
/// which it releases when dropped. The folder is written only through it,
/// so no write outlives the lock.
struct LockedRuns {
    path: PathBuf,
    _lock: File,
}

/// `.mental/runs/` under `dir`, made if missing, and locked: one `mentalvm`
/// writes there at a time, and another is refused rather than kept waiting.
fn locked_runs(dir: &Path) -> anyhow::Result<LockedRuns> {
    let runs = dir.join(RUNS);
    fs::create_dir_all(&runs).with_context(|| cannot_write(RUNS))?;
    let lock = (File::options().create(true).write(true).truncate(false))
        .open(runs.join(LOCK))
        .with_context(|| cannot_write(&format!("{RUNS}/{LOCK}")))?;
    let locked = lock.try_lock();
    if matches!(locked, Err(TryLockError::WouldBlock)) {
        bail!(
            "another mentalvm is writing {RUNS}/; wait for it to finish, then run mentalvm again"
        );
    }
    locked.with_context(|| cannot_write(&format!("{RUNS}/{LOCK}")))?;
    Ok(LockedRuns {
        path: runs,
        _lock: lock,
    })
}

/// Removes each regular file of `runs` that `doomed` picks by its path and
/// name; a link, a folder or a FIFO is never opened or removed.
fn remove_files(runs: &LockedRuns, doomed: impl Fn(&Path, &str) -> bool) -> anyhow::Result<()> {
    for entry in fs::read_dir(&runs.path).with_context(|| cannot_write(RUNS))? {
        let entry = entry.with_context(|| cannot_write(RUNS))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let regular = (entry.file_type()).is_ok_and(|kind| kind.is_file());
        if regular && doomed(&entry.path(), &name) {
            fs::remove_file(entry.path())
                .with_context(|| cannot_write(&format!("{RUNS}/{name}")))?;
        }
    }
    Ok(())
}

/// Whether the regular file `name` at `path` is a witness a search wrote:
/// a run file of a violation, under that violation's file name. Nothing
/// else in `.mental/runs/` is a search's to remove.
fn is_witness(path: &Path, name: &str) -> bool {
    let read = fs::read_to_string(path)
        .ok()
        .and_then(|text| from_json(&text).ok());
    matches!(
        read,
        Some(RunFile { result: RunResult::Violation(violation), .. })
            if witness_file_name(&violation) == name
    )
}

/// Writes `text` to `runs/name` through a temporary file and a rename, so
/// that the file is whole or absent; the temporary file is removed when
/// either fails.
fn write_file(runs: &LockedRuns, name: &str, text: &str) -> anyhow::Result<()> {
    let temp = runs.path.join(temporary(std::process::id()));
    let written = fs::write(&temp, text).and_then(|()| fs::rename(&temp, runs.path.join(name)));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written.with_context(|| cannot_write(&format!("{RUNS}/{name}")))
}

/// The name of a run file while process `pid` writes it.
fn temporary(pid: u32) -> String {
    format!(".write-{pid}.tmp")
}

/// Whether `name` is the name [`temporary`] gives some process.
fn is_temporary(name: &str) -> bool {
    (name.strip_prefix(".write-"))
        .and_then(|rest| rest.strip_suffix(".tmp"))
        .is_some_and(|pid| pid.parse::<u32>().is_ok())
}

fn cannot_write(path: &str) -> String {
    format!("cannot write {path}; make {RUNS}/ writable, then run mentalvm again")
}

#[cfg(test)]
mod tests;
