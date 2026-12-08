//! The build: stage 1's model; when stage 1 found no error, stage 2's
//! sites, the packs they reach and the facts; and when stage 2 found none
//! either, stage 3's records derived from them and what the checks
//! predict from those, all assembled into the model's files and the
//! diagnostics. It reads and writes nothing; `repo` and `store` do.

use mental_extract::{BuildModel, Facts, PythonFile, RootCause, Sites, check, mechanical};
use mental_model::{Anchor, Diagnostic, PackUse, Resolution, Severity, Tally, jsonl};

use crate::Status;

/// What stage 2 found in every build unit.
pub(crate) struct StageTwo {
    /// Each Python file the build read, by its path in the project, with
    /// its text: the checks hold every anchor to it.
    pub(crate) files: Vec<(String, String)>,
    pub(crate) sites: Sites,
    pub(crate) facts: Facts,
    /// The model's record of each pack the build used.
    pub(crate) packs: Vec<PackUse>,
    pub(crate) diagnostics: Vec<Diagnostic>,
    /// The gate's root causes of every build unit.
    pub(crate) causes: Vec<RootCause>,
}

/// How many facts of each kind a build found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Totals {
    pub(crate) entries: usize,
    pub(crate) effects: usize,
    pub(crate) fields: usize,
    pub(crate) calls: usize,
    pub(crate) configs: usize,
    pub(crate) settings: usize,
    pub(crate) stored: usize,
    pub(crate) obligations: usize,
    pub(crate) flows: usize,
}

/// How many records of each kind stage 3 derived.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Derived {
    pub(crate) entities: usize,
    pub(crate) stores: usize,
    pub(crate) ports: usize,
    pub(crate) state_vars: usize,
    pub(crate) machines: usize,
    pub(crate) predicates: usize,
    pub(crate) behaviors: usize,
    pub(crate) moves: usize,
}

pub(crate) struct Built {
    /// Each file of `.mental/`, by its path in it, with its text. A file
    /// with no text is removed: with no build unit that is every file, and
    /// a directory that is no project gets no `.mental/`; when stage 2 or 3
    /// did not run, its files. The packs in `.mental/packs/` are `store`'s.
    pub(crate) files: Vec<(&'static str, Option<String>)>,
    pub(crate) units: usize,
    pub(crate) pins: usize,
    /// How the sites resolved, when stage 2 ran.
    pub(crate) sites: Option<Tally>,
    /// How many facts of each kind stage 2 found, when it ran.
    pub(crate) facts: Option<Totals>,
    /// How many records of each kind stage 3 derived, when it ran.
    pub(crate) derived: Option<Derived>,
    /// Every diagnostic, in the order they are printed: sorted, then the
    /// gate's, largest effect first; `diagnostics.jsonl` holds them sorted.
    pub(crate) diagnostics: Vec<Diagnostic>,
}

impl Built {
    pub(crate) fn status(&self) -> Status {
        if failed(&self.diagnostics) {
            Status::Failure
        } else {
            Status::Success
        }
    }
}

fn failed<'a>(diagnostics: impl IntoIterator<Item = &'a Diagnostic>) -> bool {
    diagnostics
        .into_iter()
        .any(|diagnostic| diagnostic.code.severity() == Severity::Error)
}

/// Whether stage 2 runs: when stage 1 found no error, as the build stops at
/// the first stage that fails.
pub(crate) fn ready(diagnostics: &[Diagnostic]) -> bool {
    !failed(diagnostics)
}

pub(crate) fn build(
    model: BuildModel,
    mut diagnostics: Vec<Diagnostic>,
    stage_two: Option<StageTwo>,
) -> Built {
    let mut anchors = model.anchors;
    let mut causes = Vec::new();
    let found = stage_two.map(|found| {
        diagnostics.extend(found.diagnostics);
        causes = found.causes;
        let gaps = causes.iter().map(|cause| &cause.diagnostic);
        let derived = (!failed(diagnostics.iter().chain(gaps))).then(|| {
            let (files, totals, predicted) =
                stage_three(&found.files, &found.facts, &found.sites, &mut anchors);
            diagnostics.extend(predicted);
            (files, totals)
        });
        let (files, totals) = stage_two_files(&found.sites, &found.packs, &found.facts);
        let resolution = Resolution::of(&found.sites.sites);
        anchors.extend(found.sites.anchors);
        anchors.extend(found.facts.anchors);
        (files, resolution, totals, derived)
    });
    diagnostics.sort();
    causes.sort_by(RootCause::order);
    let causes: Vec<Diagnostic> = causes.into_iter().map(|cause| cause.diagnostic).collect();
    let mut written_diagnostics: Vec<&Diagnostic> = diagnostics.iter().chain(&causes).collect();
    written_diagnostics.sort();
    let diagnostics_file = jsonl::write(&written_diagnostics);
    diagnostics.extend(causes);
    let written = !model.units.is_empty();
    let file = |path, text: String| (path, written.then_some(text));
    let (stage_two_files, resolution, facts, derived) = match found {
        Some((files, resolution, totals, derived)) => {
            (files.map(Some), Some(resolution), Some(totals), derived)
        }
        None => (Default::default(), None, None, None),
    };
    let (
        [
            entity,
            store,
            port,
            state_var,
            machine,
            predicate,
            behavior,
            moves,
        ],
        derived,
    ) = match derived {
        Some((files, totals)) => (files.map(Some), Some(totals)),
        None => (Default::default(), None),
    };
    let [
        sites,
        packs,
        entries,
        calls,
        configs,
        settings,
        effects,
        fields,
        stored,
        obligations,
        flows,
    ] = stage_two_files;
    Built {
        files: vec![
            file("model/format.json", jsonl::format_json()),
            file("model/build_unit.jsonl", jsonl::write(&model.units)),
            file("model/pin.jsonl", jsonl::write(&model.pins)),
            ("model/site.jsonl", sites),
            ("model/pack.jsonl", packs),
            ("model/entry.jsonl", entries),
            ("model/call.jsonl", calls),
            ("model/config.jsonl", configs),
            ("model/setting.jsonl", settings),
            ("model/effect.jsonl", effects),
            ("model/field.jsonl", fields),
            ("model/stored.jsonl", stored),
            ("model/obligation.jsonl", obligations),
            ("model/flow.jsonl", flows),
            ("model/entity.jsonl", entity),
            ("model/store.jsonl", store),
            ("model/port.jsonl", port),
            ("model/state_var.jsonl", state_var),
            ("model/machine.jsonl", machine),
            ("model/predicate.jsonl", predicate),
            ("model/behavior.jsonl", behavior),
            ("model/move.jsonl", moves),
            file("anchors.jsonl", jsonl::write(&anchors)),
            file("diagnostics.jsonl", diagnostics_file),
            (
                "resolution.json",
                resolution.as_ref().map(Resolution::to_json),
            ),
        ],
        units: model.units.len(),
        pins: model.pins.len(),
        sites: resolution.map(|resolution| resolution.all),
        facts,
        derived,
        diagnostics,
    }
}

/// Stage 2's files, from `site.jsonl` to `flow.jsonl`, with how many facts
/// of each kind it found.
fn stage_two_files(sites: &Sites, packs: &[PackUse], facts: &Facts) -> ([String; 11], Totals) {
    let files = [
        jsonl::write(&sites.sites),
        jsonl::write(packs),
        jsonl::write(&facts.entries),
        jsonl::write(&facts.calls),
        jsonl::write(&facts.configs),
        jsonl::write(&facts.settings),
        jsonl::write(&facts.effects),
        jsonl::write(&facts.fields),
        jsonl::write(&facts.stored),
        jsonl::write(&facts.obligations),
        jsonl::write(&facts.flows),
    ];
    let totals = Totals {
        entries: facts.entries.len(),
        effects: facts.effects.len(),
        fields: facts.fields.len(),
        calls: facts.calls.len(),
        configs: facts.configs.len(),
        settings: facts.settings.len(),
        stored: facts.stored.len(),
        obligations: facts.obligations.len(),
        flows: facts.flows.len(),
    };
    (files, totals)
}

/// Stage 3's files, `entity.jsonl`, `store.jsonl`, `port.jsonl`,
/// `state_var.jsonl`, `machine.jsonl`, `predicate.jsonl`,
/// `behavior.jsonl` and `move.jsonl`, with how many records each holds,
/// and what the checks found in them; the anchors of its records go to
/// `anchors`.
fn stage_three(
    files: &[(String, String)],
    facts: &Facts,
    sites: &Sites,
    anchors: &mut Vec<Anchor>,
) -> ([String; 8], Derived, Vec<Diagnostic>) {
    let derived = mechanical(facts, &sites.sites);
    let read: Vec<PythonFile> = files
        .iter()
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let predicted = check(&derived, facts, sites, &read);
    let totals = Derived {
        entities: derived.entities.len(),
        stores: derived.stores.len(),
        ports: derived.ports.len(),
        state_vars: derived.state_vars.len(),
        machines: derived.machines.len(),
        predicates: derived.predicates.len(),
        behaviors: derived.behaviors.len(),
        moves: derived.moves.len(),
    };
    anchors.extend(derived.anchors);
    let files = [
        jsonl::write(&derived.entities),
        jsonl::write(&derived.stores),
        jsonl::write(&derived.ports),
        jsonl::write(&derived.state_vars),
        jsonl::write(&derived.machines),
        jsonl::write(&derived.predicates),
        jsonl::write(&derived.behaviors),
        jsonl::write(&derived.moves),
    ];
    (files, totals, predicted)
}

#[cfg(test)]
mod tests;
