//! The build: stage 1's model and, when stage 1 found no error, stage 2's
//! sites and the packs they reach, assembled into the model's files and the
//! diagnostics. It reads and writes nothing; `repo` and `store` do.

use mental_extract::{BuildModel, Sites};
use mental_model::{Diagnostic, PackUse, Resolution, Severity, Tally, jsonl};

use crate::Status;

/// What stage 2 found in every build unit.
pub(crate) struct StageTwo {
    pub(crate) sites: Sites,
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
    let (sites, packs, resolution) = match stage_two {
        Some(found) => {
            diagnostics.extend(found.diagnostics);
            anchors.extend(found.sites.anchors);
            let resolution = Resolution::of(&found.sites.sites);
            (Some(found.sites.sites), Some(found.packs), Some(resolution))
        }
        None => (None, None, None),
    };
    diagnostics.sort();
    let written = !model.units.is_empty();
    let file = |path, text: String| (path, written.then_some(text));
    Built {
        files: vec![
            file("model/format.json", jsonl::format_json()),
            file("model/build_unit.jsonl", jsonl::write(&model.units)),
            file("model/pin.jsonl", jsonl::write(&model.pins)),
            ("model/site.jsonl", sites.as_deref().map(jsonl::write)),
            ("model/pack.jsonl", packs.as_deref().map(jsonl::write)),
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
