//! The build: stage 1's model and, when stage 1 found no error, stage 2's
//! sites, the packs they reach, the facts and the obligations, assembled
//! into the model's files and the diagnostics. It reads and writes
//! nothing; `repo` and `store` do.

use mental_extract::{BuildModel, Facts, Obligations, Sites};
use mental_model::{Diagnostic, PackUse, Resolution, Severity, Tally, jsonl};

use crate::Status;

/// What stage 2 found in every build unit.
pub(crate) struct StageTwo {
    pub(crate) sites: Sites,
    pub(crate) obligations: Obligations,
    pub(crate) facts: Facts,
    /// The model's record of each pack the build used.
    pub(crate) packs: Vec<PackUse>,
    pub(crate) diagnostics: Vec<Diagnostic>,
}

pub(crate) struct Built {
    /// Each file of `.mental/`, by its path in it, with its text. A file
    /// with no text is removed: with no build unit that is every file, and
    /// a directory that is no project gets no `.mental/`; when stage 2 did
    /// not run, its files. The packs in `.mental/packs/` are `store`'s.
    pub(crate) files: Vec<(&'static str, Option<String>)>,
    pub(crate) units: usize,
    pub(crate) pins: usize,
    /// How the sites resolved, when stage 2 ran.
    pub(crate) sites: Option<Tally>,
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

fn failed(diagnostics: &[Diagnostic]) -> bool {
    diagnostics
        .iter()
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
    let found = stage_two.map(|found| {
        diagnostics.extend(found.diagnostics);
        anchors.extend(found.sites.anchors);
        anchors.extend(found.obligations.anchors);
        anchors.extend(found.facts.anchors);
        let resolution = Resolution::of(&found.sites.sites);
        let files = [
            jsonl::write(&found.sites.sites),
            jsonl::write(&found.packs),
            jsonl::write(&found.facts.entries),
            jsonl::write(&found.facts.calls),
            jsonl::write(&found.facts.configs),
            jsonl::write(&found.facts.settings),
            jsonl::write(&found.facts.effects),
            jsonl::write(&found.facts.fields),
            jsonl::write(&found.obligations.obligations),
        ];
        (files, resolution)
    });
    diagnostics.sort();
    let written = !model.units.is_empty();
    let file = |path, text: String| (path, written.then_some(text));
    let (stage_two_files, resolution) = match found {
        Some((files, resolution)) => (files.map(Some), Some(resolution)),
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
        obligations,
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
            ("model/obligation.jsonl", obligations),
            file("anchors.jsonl", jsonl::write(&anchors)),
            file("diagnostics.jsonl", jsonl::write(&diagnostics)),
            (
                "resolution.json",
                resolution.as_ref().map(Resolution::to_json),
            ),
        ],
        units: model.units.len(),
        pins: model.pins.len(),
        sites: resolution.map(|resolution| resolution.all),
        diagnostics,
    }
}
