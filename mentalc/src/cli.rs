//! The command line and the two ways `mentalc` prints: text for people, and
//! the model's own JSON lines for agents and scripts.

use std::io::{self, Write};

use clap::{Parser, Subcommand};
use mental_model::{Diagnostic, Severity, jsonl};

use crate::backend::Llm;
use crate::build::Built;
use crate::rounds::Asked;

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
                     machines {}, predicates {}, behaviors {}, moves {}",
                    derived.entities,
                    derived.stores,
                    derived.ports,
                    derived.state_vars,
                    derived.machines,
                    derived.predicates,
                    derived.behaviors,
                    derived.moves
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
