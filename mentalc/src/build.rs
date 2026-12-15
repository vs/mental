//! The build: stage 1's model; when stage 1 found no error, stage 2's
//! sites, the packs they reach and the facts; when stage 2 found none
//! either, stage 3's records derived from them, what the checks predict
//! from those, and stage 5's wires and actors; and when stage 3 found
//! none, stage 4's names, summaries, step names, charters, components and
//! terms, all assembled into the model's files and the diagnostics. It
//! reads and writes nothing and calls no LLM; `repo`, `store` and `rounds`
//! do.

use std::collections::BTreeSet;
use std::path::Path;

use mental_extract::{
    BuildModel, Facts, Mechanical, PythonFile, RootCause, Sites, check, mechanical,
};
use mental_model::{
    Anchor, Diagnostic, Entity, Id, PackUse, Resolution, Severity, Tally, Term, jsonl,
};

use crate::Status;
use crate::duplicates;
use crate::stage4::{Finished, barrier_words};
use crate::stage5::{Linked, link_and_close};
use crate::stage6::{Component, Ladder, derive};

/// Stage 2's files, in the order `.mental/` lists them.
const STAGE_TWO: [&str; 11] = [
    "model/site.jsonl",
    "model/pack.jsonl",
    "model/entry.jsonl",
    "model/call.jsonl",
    "model/config.jsonl",
    "model/setting.jsonl",
    "model/effect.jsonl",
    "model/field.jsonl",
    "model/stored.jsonl",
    "model/obligation.jsonl",
    "model/flow.jsonl",
];

/// Stage 3's files, in the order `.mental/` lists them.
const STAGE_THREE: [&str; 8] = [
    "model/entity.jsonl",
    "model/store.jsonl",
    "model/port.jsonl",
    "model/state_var.jsonl",
    "model/machine.jsonl",
    "model/predicate.jsonl",
    "model/behavior.jsonl",
    "model/move.jsonl",
];

/// The files of stages 5 and 6, in the order `.mental/` lists them.
const STAGES_FIVE_AND_SIX: [&str; 3] = [
    "model/wire.jsonl",
    "model/level.jsonl",
    "model/step_class.jsonl",
];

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
    /// Stage 5's, which runs with stage 3.
    pub(crate) wires: usize,
    pub(crate) actors: usize,
    /// Stage 6's, which runs with stage 5; none when it failed.
    pub(crate) levels: usize,
    pub(crate) step_classes: usize,
    pub(crate) components: usize,
}

/// Stage 3 of a build that found no error: what stage 4 names and
/// summarizes, with stage 2's facts and stage 6's ladder, whose levels'
/// charters it writes, whose step classes it names, and whose default
/// split it groups.
pub(crate) struct StageThree {
    pub(crate) system: Id,
    pub(crate) facts: Facts,
    pub(crate) derived: Mechanical,
    pub(crate) ladder: Ladder,
    /// The words a goal's or an outcome's name never says: the names of
    /// the systems and packages the build uses.
    pub(crate) barrier: BTreeSet<String>,
    /// Each Python file the build read, by its path, with its text.
    pub(crate) files: Vec<(String, String)>,
}

pub(crate) struct Built {
    /// Each file of `.mental/`, by its path in it, with its text. A file
    /// with no text is removed: with no build unit that is every file, and
    /// a directory that is no project gets no `.mental/`; when stage 2, 3
    /// or 4 did not run, or stage 6 failed, its files. The packs in
    /// `.mental/packs/` are `store`'s.
    pub(crate) files: Vec<(&'static str, Option<String>)>,
    pub(crate) units: usize,
    pub(crate) pins: usize,
    /// How the sites resolved, when stage 2 ran.
    pub(crate) sites: Option<Tally>,
    /// How many facts of each kind stage 2 found, when it ran.
    pub(crate) facts: Option<Totals>,
    /// How many records of each kind stages 3, 5 and 6 derived, when they
    /// ran.
    pub(crate) derived: Option<Derived>,
    /// Every diagnostic, in the order they are printed: sorted, then the
    /// gate's, largest effect first; `diagnostics.jsonl` holds them sorted.
    pub(crate) diagnostics: Vec<Diagnostic>,
    /// Set when stage 3 ran and the build found no error, for
    /// [`Built::finish`].
    pub(crate) stage_three: Option<StageThree>,
    /// Stage 5's records, when stage 3 ran: `entity.jsonl` holds the actors
    /// beside stage 3's entities.
    linked: Option<Linked>,
    /// How many of the last `diagnostics` are the gate's.
    gaps: usize,
    anchors: Vec<Anchor>,
}

impl Built {
    pub(crate) fn status(&self) -> Status {
        if failed(&self.diagnostics) {
            Status::Failure
        } else {
            Status::Success
        }
    }

    /// Writes stage 4's records into stage 3's and stage 6's, its components
    /// in place of stage 6's default split, with `term.jsonl` and the terms'
    /// anchors, and adds its warnings; or else adds the diagnostic of each
    /// unit no answer passed and leaves stage 3's and stage 6's records
    /// unnamed. Then adds a `duplicate-id` for each ID stage 4 repeats.
    ///
    /// # Panics
    ///
    /// When stage 3 did not run clean, as stage 4 then does not run.
    pub(crate) fn finish(&mut self, stage_four: Result<Finished, Vec<Diagnostic>>) {
        let mut added = match stage_four {
            Ok(mut named) => {
                let warnings = std::mem::take(&mut named.warnings);
                self.name(named);
                warnings
            }
            Err(unchecked) => unchecked,
        };
        added.extend(duplicates::check(model_texts(&self.files)));
        let sorted = self.diagnostics.len() - self.gaps;
        let count = added.len();
        self.diagnostics.splice(sorted..sorted, added);
        self.diagnostics[..sorted + count].sort();
        let text = jsonl::write(&self.diagnostics);
        self.set("diagnostics.jsonl", text);
    }

    /// Writes stage 4's records into stage 3's and stage 6's.
    fn name(&mut self, mut named: Finished) {
        let three = (self.stage_three.as_mut()).expect("stage 4 follows a clean stage 3");
        for level in &mut three.ladder.levels {
            level.charter = named.charters.remove(&level.id);
        }
        for class in &mut three.ladder.classes {
            class.name = named.steps.remove(&class.id);
        }
        let levels = jsonl::write(&three.ladder.levels);
        let classes = jsonl::write(&three.ladder.classes);
        let derived = &mut three.derived;
        let mut name = |id: &Id| named.names.remove(id);
        for record in &mut derived.entities {
            record.name = name(&record.id);
        }
        for record in &mut derived.ports {
            record.name = name(&record.id);
        }
        for record in &mut derived.state_vars {
            record.name = name(&record.id);
        }
        for record in &mut derived.predicates {
            record.name = name(&record.id);
        }
        for record in &mut derived.moves {
            record.name = name(&record.id);
        }
        for behavior in &mut derived.behaviors {
            behavior.summary = named.summaries.remove(&behavior.id);
        }
        let linked = self.linked.as_ref().expect("stage 5 runs with stage 3");
        let texts = stage_three_files(derived, &linked.actors, &named.components);
        for (path, text) in STAGE_THREE.into_iter().zip(texts) {
            self.set(path, text);
        }
        self.set("model/level.jsonl", levels);
        self.set("model/step_class.jsonl", classes);
        let (terms, anchors): (Vec<Term>, Vec<Anchor>) = named.terms.into_iter().unzip();
        self.set("model/term.jsonl", jsonl::write(&terms));
        self.anchors.extend(anchors);
        let text = jsonl::write(&self.anchors);
        self.set("anchors.jsonl", text);
    }

    fn set(&mut self, path: &str, text: String) {
        let file = (self.files.iter_mut()).find(|(at, _)| *at == path);
        file.expect("each file set is one of the build's").1 = Some(text);
    }
}

/// The path and text of each `.jsonl` file of `files` under `model/`, in
/// their order.
fn model_texts<'a>(
    files: &'a [(&'static str, Option<String>)],
) -> impl Iterator<Item = (&'a str, &'a str)> {
    (files.iter()).filter_map(|(path, text)| {
        let model = path.starts_with("model/")
            && Path::new(path)
                .extension()
                .is_some_and(|extension| extension == "jsonl");
        model.then_some((*path, text.as_deref()?))
    })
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
            let system = (model.units[0].id.parent()).expect("a build unit is under its system");
            let (derived, linked, ladder, predicted) =
                stages_three_five_six(&system, &found.files, &found.facts, &found.sites);
            anchors.extend(derived.anchors.iter().cloned());
            diagnostics.extend(predicted);
            let barrier = barrier_words(&derived.entities, &found.packs);
            let facts = found.facts.clone();
            (system, facts, derived, linked, ladder, barrier, found.files)
        });
        let (files, totals) = stage_two_files(&found.sites, &found.packs, &found.facts);
        let resolution = Resolution::of(&found.sites.sites);
        anchors.extend(found.sites.anchors);
        anchors.extend(found.facts.anchors);
        (files, resolution, totals, derived)
    });
    let written = !model.units.is_empty();
    let file = |path, text: String| (path, written.then_some(text));
    let (stage_two_files, resolution, facts, derived) = match found {
        Some((files, resolution, totals, derived)) => {
            (files.map(Some), Some(resolution), Some(totals), derived)
        }
        None => (Default::default(), None, None, None),
    };
    let (stage_three_texts, linked_texts, totals, stage_three, linked) = match derived {
        Some((system, facts, derived, linked, ladder, barrier, files)) => (
            stage_three_files(&derived, &linked.actors, &split(ladder.as_ref())).map(Some),
            stages_five_and_six_files(&linked, ladder.as_ref()),
            Some(totals_of(&derived, &linked, ladder.as_ref())),
            ladder.map(|ladder| StageThree {
                system,
                facts,
                derived,
                ladder,
                barrier,
                files,
            }),
            Some(linked),
        ),
        None => (Default::default(), Default::default(), None, None, None),
    };
    let mut files = vec![
        file("model/format.json", jsonl::format_json()),
        file("model/build_unit.jsonl", jsonl::write(&model.units)),
        file("model/pin.jsonl", jsonl::write(&model.pins)),
    ];
    files.extend(STAGE_TWO.into_iter().zip(stage_two_files));
    files.extend(STAGE_THREE.into_iter().zip(stage_three_texts));
    files.extend(STAGES_FIVE_AND_SIX.into_iter().zip(linked_texts));
    diagnostics.extend(duplicates::check(model_texts(&files)));
    diagnostics.sort();
    causes.sort_by(RootCause::order);
    let gaps = causes.len();
    diagnostics.extend(causes.into_iter().map(|cause| cause.diagnostic));
    let stage_three = stage_three.filter(|_| !failed(&diagnostics));
    files.extend([
        ("model/term.jsonl", None),
        file("anchors.jsonl", jsonl::write(&anchors)),
        file("diagnostics.jsonl", jsonl::write(&diagnostics)),
        (
            "resolution.json",
            resolution.as_ref().map(Resolution::to_json),
        ),
    ]);
    Built {
        files,
        units: model.units.len(),
        pins: model.pins.len(),
        sites: resolution.map(|resolution| resolution.all),
        facts,
        derived: totals,
        diagnostics,
        stage_three,
        linked,
        gaps,
        anchors,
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

/// Stages 3, 5 and 6 of the build of the system `system` that found
/// `facts`, `sites` and `files`, each a path and its text: their records,
/// with what the checks predict from stage 3's, stage 6's warnings, and
/// the errors of stage 6, which then has no ladder.
fn stages_three_five_six(
    system: &Id,
    files: &[(String, String)],
    facts: &Facts,
    sites: &Sites,
) -> (Mechanical, Linked, Option<Ladder>, Vec<Diagnostic>) {
    let derived = mechanical(facts, &sites.sites);
    let read: Vec<PythonFile> = files
        .iter()
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let mut diagnostics = check(&derived, facts, sites, &read);
    let linked = link_and_close(system, &derived, facts);
    let ladder = match derive(system, &derived, facts, &linked) {
        Ok(mut ladder) => {
            diagnostics.append(&mut ladder.warnings);
            Some(ladder)
        }
        Err(errors) => {
            diagnostics.extend(errors);
            None
        }
    };
    (derived, linked, ladder, diagnostics)
}

/// How many records of each kind `derived`, `linked` and `ladder` hold.
fn totals_of(derived: &Mechanical, linked: &Linked, ladder: Option<&Ladder>) -> Derived {
    Derived {
        entities: derived.entities.len(),
        stores: derived.stores.len(),
        ports: derived.ports.len(),
        state_vars: derived.state_vars.len(),
        machines: derived.machines.len(),
        predicates: derived.predicates.len(),
        behaviors: derived.behaviors.len(),
        moves: derived.moves.len(),
        wires: linked.wires.len(),
        actors: linked.actors.len(),
        levels: ladder.map_or(0, |ladder| ladder.levels.len()),
        step_classes: ladder.map_or(0, |ladder| ladder.classes.len()),
        components: ladder.map_or(0, |ladder| ladder.components.len()),
    }
}

/// Stage 6's default split, unnamed; none when it failed.
fn split(ladder: Option<&Ladder>) -> Vec<Entity> {
    ladder.map_or(Vec::new(), |ladder| {
        ladder.components.iter().map(Component::entity).collect()
    })
}

/// The text of each of [`STAGES_FIVE_AND_SIX`] for `linked` and `ladder`;
/// none of stage 6's when it failed.
fn stages_five_and_six_files(linked: &Linked, ladder: Option<&Ladder>) -> [Option<String>; 3] {
    let [levels, classes] = ladder.map_or([None, None], |ladder| {
        [
            Some(jsonl::write(&ladder.levels)),
            Some(jsonl::write(&ladder.classes)),
        ]
    });
    [Some(jsonl::write(&linked.wires)), levels, classes]
}

/// The text of each of [`STAGE_THREE`] for `derived`, with stage 5's
/// `actors` and the `components` of stage 6 or 4 among its entities.
fn stage_three_files(
    derived: &Mechanical,
    actors: &[Entity],
    components: &[Entity],
) -> [String; 8] {
    [
        jsonl::write(&[&derived.entities[..], actors, components].concat()),
        jsonl::write(&derived.stores),
        jsonl::write(&derived.ports),
        jsonl::write(&derived.state_vars),
        jsonl::write(&derived.machines),
        jsonl::write(&derived.predicates),
        jsonl::write(&derived.behaviors),
        jsonl::write(&derived.moves),
    ]
}

#[cfg(test)]
mod tests;
