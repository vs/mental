//! The duplicate check (spec 8.2, M6): every ID of the model names one
//! record, so two records with one ID are a fault of the build.

use std::collections::BTreeMap;
use std::path::Path;

use mental_model::{Code, Diagnostic, FAULT, Id};
use serde::Deserialize;

/// A model line, by the one field every record has.
#[derive(Deserialize)]
struct Record {
    id: Id,
}

/// A behavior's line, whose nodes and summary cases are records too.
#[derive(Deserialize)]
struct BehaviorRecord {
    id: Id,
    nodes: Vec<Record>,
    #[serde(default)]
    summary: Option<Summary>,
}

#[derive(Deserialize)]
struct Summary {
    cases: Vec<Record>,
}

/// One `duplicate-id` error for each record of `files` whose ID an earlier
/// record has, at the later one. Each file is the path of a `.jsonl` file
/// under `model/`, its kind its name, with its text, in the model's order.
pub(crate) fn check<'a>(files: impl IntoIterator<Item = (&'a str, &'a str)>) -> Vec<Diagnostic> {
    let mut first: BTreeMap<Id, &'a str> = BTreeMap::new();
    let mut diagnostics = Vec::new();
    for (path, text) in files {
        let kind = (Path::new(path).file_stem())
            .and_then(|stem| stem.to_str())
            .expect("a model file's path is UTF-8 and names a file");
        for line in text.lines() {
            for (kind, id) in records(kind, line) {
                match first.get(&id) {
                    Some(earlier) => diagnostics.push(Diagnostic {
                        message: format!(
                            "the {kind} `{id}` has the ID of the {earlier} before it: every ID \
                             names one record; {FAULT}"
                        ),
                        id: Some(id),
                        code: Code::DuplicateId,
                        at: None,
                    }),
                    None => {
                        first.insert(id, kind);
                    }
                }
            }
        }
    }
    diagnostics
}

/// The records of `line`, a line of a `kind` file, each with its kind.
fn records<'a>(kind: &'a str, line: &str) -> Vec<(&'a str, Id)> {
    let invariant = "every model line mentalc writes is a record with an `id`";
    if kind != "behavior" {
        let record: Record = serde_json::from_str(line).expect(invariant);
        return vec![(kind, record.id)];
    }
    let behavior: BehaviorRecord = serde_json::from_str(line).expect(invariant);
    let nodes = (behavior.nodes.into_iter()).map(|node| ("node", node.id));
    let cases = (behavior.summary.into_iter())
        .flat_map(|summary| summary.cases)
        .map(|case| ("case", case.id));
    std::iter::once((kind, behavior.id))
        .chain(nodes)
        .chain(cases)
        .collect()
}

#[cfg(test)]
mod tests;
