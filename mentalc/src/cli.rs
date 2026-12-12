//! The command line and the two ways `mentalc` prints: text for people, and
//! the model's own JSON lines for agents and scripts.

use std::io::{self, Write};

use clap::{Parser, Subcommand};
use mental_model::{Diagnostic, Id, Severity, jsonl};
use serde::Serialize;
use serde_json::Value;

use crate::backend::Llm;
use crate::build::Built;
use crate::rounds::Asked;
use crate::stage4::{Role, Task};

/// Compiles a repository into a model of the system that you can run.
#[derive(Debug, Parser)]
#[command(name = "mentalc", version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Clone, Debug, Subcommand)]
pub enum Command {
    /// Builds the model of the project in the current directory into `.mental/`.
    Build {
        /// Print the diagnostics as JSON lines, one `diagnostics.jsonl` line each.
        #[arg(long)]
        json: bool,
        /// What answers stage 4's tasks the cache cannot: `agent-cli`, `agent`, `api`, or
        /// `replay=<file>`, a file of answers.
        #[arg(long, default_value = "agent-cli")]
        llm: Llm,
        /// Call no LLM: every answer comes from the cache, and a task it cannot answer
        /// fails the build.
        #[arg(long)]
        offline: bool,
    },
    /// Hands stage 4's tasks to the coding agent running mentalc, for `--llm agent`.
    Task {
        #[command(subcommand)]
        action: TaskAction,
    },
}

#[derive(Clone, Debug, Subcommand)]
pub enum TaskAction {
    /// Prints the first open task: its hash, role, subject and prompt, which holds the answer
    /// schema.
    Next {
        /// Print the task as one JSON line, with the answer schema apart.
        #[arg(long)]
        json: bool,
    },
    /// Checks the answer on stdin to the open task `<task>` and prints its repair, or the next
    /// task.
    Submit {
        /// The hash of the task, as `mentalc task next` printed it.
        task: String,
        /// Print the task as one JSON line, with the answer schema apart.
        #[arg(long)]
        json: bool,
    },
}

/// A task as `mentalc task next --json` and `mentalc task submit --json`
/// print it.
#[derive(Serialize)]
struct Handed<'a> {
    /// The hash of the task as it is asked, which `task submit` names.
    task: String,
    role: Role,
    subject: &'a [Id],
    /// The system prompt, the template, the glossary and the answer schema,
    /// then the unit's slice.
    prompt: String,
    schema: &'a Value,
}

/// What `mentalc task next --json` and `mentalc task submit --json` print
/// once no task is open: `task` is null, and `message` says what to run.
#[derive(Serialize)]
struct NoneOpen {
    task: (),
    message: &'static str,
}

const NONE_OPEN: &str = "no task is open: every task is answered or out of tries; run \
                         `mentalc build --llm agent` to write the model";

/// `task`, or with none, that no task is open: as text, or as one JSON
/// line when `json` is set.
pub(crate) fn print_task(out: &mut dyn Write, task: Option<&Task>, json: bool) -> io::Result<()> {
    let Some(task) = task else {
        if json {
            let none = NoneOpen {
                task: (),
                message: NONE_OPEN,
            };
            let line = serde_json::to_string(&none).expect("a message is a string");
            return writeln!(out, "{line}");
        }
        return writeln!(out, "{NONE_OPEN}");
    };
    let hash = task.hash();
    let prompt = format!("{}{}", task.prefix, task.slice);
    if !json {
        let subject: Vec<&str> = task.subject.iter().map(Id::as_str).collect();
        return write!(
            out,
            "task {hash}\nrole: {}\nsubject: {}\nanswer: pipe JSON that matches the answer \
             schema into `mentalc task submit {hash}`\n\n{prompt}",
            task.role.word(),
            subject.join(", ")
        );
    }
    let handed = Handed {
        task: hash,
        role: task.role,
        subject: &task.subject,
        prompt,
        schema: &task.schema,
    };
    let line = serde_json::to_string(&handed).expect("a task is strings and JSON");
    writeln!(out, "{line}")
}

pub(crate) fn print_json(out: &mut dyn Write, diagnostics: &[Diagnostic]) -> io::Result<()> {
    out.write_all(jsonl::write(diagnostics).as_bytes())
}

/// One line per diagnostic and per cached answer asked again, then what was
/// written, and how stage 4 got its answers when it ran.
pub(crate) fn print_text(
    out: &mut dyn Write,
    built: &Built,
    asked: Option<&Asked>,
) -> io::Result<()> {
    for diagnostic in &built.diagnostics {
        writeln!(out, "{}", text(diagnostic))?;
    }
    for miss in asked.iter().flat_map(|asked| &asked.misses) {
        writeln!(out, "note: {miss}")?;
    }
    if built.units == 0 {
        return writeln!(out, "wrote nothing: there is no build unit");
    }
    let (units, pins) = (built.units, built.pins);
    match (&built.sites, &built.facts) {
        (Some(sites), Some(facts)) => {
            let (resolved, external, unresolved) =
                (sites.resolved, sites.external, sites.unresolved_total());
            let all = resolved + external + unresolved;
            let derived = built.derived.map_or(String::new(), |derived| {
                format!(
                    "; mechanical model: entities {}, stores {}, ports {}, state variables {}, \
                     machines {}, predicates {}, behaviors {}, moves {}, wires {}, actors {}, \
                     levels {}, step classes {}, components {}",
                    derived.entities,
                    derived.stores,
                    derived.ports,
                    derived.state_vars,
                    derived.machines,
                    derived.predicates,
                    derived.behaviors,
                    derived.moves,
                    derived.wires,
                    derived.actors,
                    derived.levels,
                    derived.step_classes,
                    derived.components,
                )
            });
            let stage_four = asked.map_or(String::new(), |asked| {
                format!(
                    "\nstage 4: tasks {}, from the cache {}, calls {}, repairs {}, tokens {}, \
                     cost ${:.2}",
                    asked.tasks,
                    asked.cached,
                    asked.calls,
                    asked.repairs,
                    asked.tokens,
                    asked.cost_usd
                )
            });
            writeln!(
                out,
                "wrote .mental/ (build units: {units}, pins: {pins}, sites: {all}: resolved \
                 {resolved}, external {external}, unresolved {unresolved}; facts: entries {}, \
                 effects {}, fields {}, calls {}, configs {}, settings {}, stored {}, obligations \
                 {}, flows {}{derived}){stage_four}",
                facts.entries,
                facts.effects,
                facts.fields,
                facts.calls,
                facts.configs,
                facts.settings,
                facts.stored,
                facts.obligations,
                facts.flows
            )
        }
        _ => writeln!(out, "wrote .mental/ (build units: {units}, pins: {pins})"),
    }
}

/// `error[lock-missing] reports/unit:reports: the project has no ...`: the
/// severity, the code, the place or else the record, and the message.
fn text(diagnostic: &Diagnostic) -> String {
    let severity = match diagnostic.code.severity() {
        Severity::Error => "error",
        Severity::Warning => "warning",
    };
    let code = serde_json::to_value(diagnostic.code).expect("a code is written as a string");
    let code = code.as_str().expect("a code is written as its name");
    let place = match (&diagnostic.at, &diagnostic.id) {
        (Some(at), _) => {
            let [first, last]: [u32; 2] = at.lines.into();
            let lines = if first == last {
                first.to_string()
            } else {
                format!("{first}-{last}")
            };
            format!(" {}:{lines}", at.path)
        }
        (None, Some(id)) => format!(" {id}"),
        (None, None) => String::new(),
    };
    format!("{severity}[{code}]{place}: {}", diagnostic.message)
}

#[cfg(test)]
mod tests;
