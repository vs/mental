//! `.mental/model/`'s records by ID, for `ls`, `show` and resolving an ID
//! from the focus. The IDs form a tree by their segments, as a file
//! system's paths do: a record's ID is under the IDs above it, which may
//! have no record of their own, as the system has none. Pure: the edge
//! reads the files.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use mental_model::{Anchor, Id, Summary};
use serde::de::{DeserializeOwned, Error as _, IgnoredAny, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

/// How many IDs an unknown ID's error lists.
const NEAREST: usize = 10;

#[derive(Debug)]
pub(crate) struct Index {
    /// Each record, a behavior's nodes among them, by its ID.
    records: BTreeMap<Id, Indexed>,
    /// The records' IDs and every ID above them.
    ids: BTreeSet<Id>,
}

/// A record as `show` prints it.
#[derive(Debug, Serialize)]
pub(crate) struct Indexed {
    id: Id,
    /// The record's own kind: a word, or the one key of an object; its
    /// file's name, as `behavior`, when it has none.
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<Named>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<Summary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    anchor: Option<Anchor>,
}

/// A line of a model file, as far as the index reads it; the other fields
/// are ignored.
#[derive(Deserialize)]
struct Record {
    id: Id,
    #[serde(default, deserialize_with = "word")]
    kind: Option<String>,
    #[serde(default)]
    name: Option<Named>,
    #[serde(default)]
    summary: Option<Summary>,
    #[serde(default)]
    nodes: Vec<Node>,
}

/// An entry of `nodes`: a behavior holds its node records, a move the IDs
/// of the nodes it spans.
#[derive(Deserialize)]
#[serde(untagged)]
enum Node {
    Record(Record),
    Reference(#[serde(deserialize_with = "checked")] ()),
}

/// An ID a record refers to, which the index does not keep.
fn checked<'de, D: Deserializer<'de>>(deserializer: D) -> Result<(), D::Error> {
    Id::deserialize(deserializer).map(drop)
}

/// A record's name: the display name stage 4 gives, or the name the code
/// gives, as a field's or a setting's.
#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum Named {
    Given(Given),
    Code(String),
}

/// A name stage 4 gives, as far as the index reads it: its text, and not
/// the rest a kind's name holds, as a step class's "so that".
#[derive(Debug, Serialize, Deserialize)]
struct Given {
    text: String,
}

impl fmt::Display for Named {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Named::Given(name) => &name.text,
            Named::Code(name) => name,
        })
    }
}

/// A `kind` as a word: the word, or the one key of an object that holds
/// the kind's facts, as `{"service": {...}}`.
fn word<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    deserializer.deserialize_any(Word).map(Some)
}

struct Word;

impl<'de> Visitor<'de> for Word {
    type Value = String;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a kind: a word, or an object of one key")
    }

    fn visit_str<E: serde::de::Error>(self, word: &str) -> Result<String, E> {
        Ok(word.to_owned())
    }

    fn visit_map<A: MapAccess<'de>>(self, mut object: A) -> Result<String, A::Error> {
        let first = object.next_entry::<String, IgnoredAny>()?;
        match (first, object.next_key::<IgnoredAny>()?) {
            (Some((word, _)), None) => Ok(word),
            _ => Err(A::Error::custom("a kind is a word or an object of one key")),
        }
    }
}

#[derive(Debug)]
pub(crate) enum IndexError {
    /// A line of a model file that is no record, or of `anchors.jsonl` no
    /// anchor; `file` is from `.mental/`.
    Line {
        file: String,
        /// From 1.
        line: usize,
        problem: String,
    },
    /// An ID the model lacks, as the path from the focus reaches it or as
    /// typed, and the IDs that share the longest prefix with it.
    Unknown { id: String, nearest: Vec<Id> },
    /// A focus the model no longer has, as after a build that renamed it,
    /// and the IDs that share the longest prefix with it.
    Gone { focus: Id, nearest: Vec<Id> },
}

/// The clause that names `nearest`, empty when there are none.
fn the_nearest(nearest: &[Id]) -> String {
    if nearest.is_empty() {
        return String::new();
    }
    let nearest: Vec<&str> = nearest.iter().map(Id::as_str).collect();
    format!("; the nearest: {}", nearest.join(", "))
}

impl fmt::Display for IndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            IndexError::Line {
                file,
                line,
                problem,
            } => write!(
                f,
                "line {line} of .mental/{file}: {problem}; run `mentalc build` to write it again"
            ),
            IndexError::Unknown { id, nearest } => write!(
                f,
                "the model has no ID {id}{}; run `mentaldbg ls` to list the IDs under the focus",
                the_nearest(nearest)
            ),
            IndexError::Gone { focus, nearest } => write!(
                f,
                "the focus /{focus} is no longer in the model, which was built again since `cd` \
                 went there{}; go to one of them with `mentaldbg cd <id>`, or to the root with \
                 `mentaldbg cd`",
                the_nearest(nearest)
            ),
        }
    }
}

impl std::error::Error for IndexError {}

/// Each line of `text`, the file `file` from `.mental/`, read as a `T`.
fn read_lines<T: DeserializeOwned>(file: &str, text: &str) -> Result<Vec<T>, IndexError> {
    (text.lines().zip(1..))
        .map(|(json, line)| {
            serde_json::from_str(json).map_err(|error| IndexError::Line {
                file: file.to_owned(),
                line,
                problem: error.to_string(),
            })
        })
        .collect()
}

impl Index {
    /// The index of `model`, the text of each file of `.mental/model/` that
    /// holds records, by its name there, with the anchors of
    /// `.mental/anchors.jsonl` when there is one.
    ///
    /// # Errors
    ///
    /// A line that is no record, or no anchor.
    pub(crate) fn read(
        model: &BTreeMap<String, String>,
        anchors: Option<&str>,
    ) -> Result<Index, IndexError> {
        let mut records = BTreeMap::new();
        for (file, text) in model {
            let stem = file.trim_end_matches(".jsonl");
            let mut lines: Vec<Record> = read_lines(&format!("model/{file}"), text)?;
            while let Some(record) = lines.pop() {
                lines.extend((record.nodes.into_iter()).filter_map(|node| match node {
                    Node::Record(node) => Some(node),
                    Node::Reference(()) => None,
                }));
                let indexed = Indexed {
                    id: record.id.clone(),
                    kind: record.kind.unwrap_or_else(|| stem.to_owned()),
                    name: record.name,
                    summary: record.summary,
                    anchor: None,
                };
                records.insert(record.id, indexed);
            }
        }
        for anchor in read_lines::<Anchor>("anchors.jsonl", anchors.unwrap_or_default())? {
            if let Some(record) = records.get_mut(&anchor.id) {
                record.anchor = Some(anchor);
            }
        }
        let ids = (records.keys())
            .flat_map(|id| std::iter::successors(Some(id.clone()), Id::parent))
            .collect();
        Ok(Index { records, ids })
    }

    /// The ID `text` names from `focus`, `None` for the model's root: a
    /// path of segments from the focus, `..` up one, and with a leading `/`
    /// from the root; an ID the path does not reach is taken whole.
    ///
    /// # Errors
    ///
    /// An ID the model lacks, with the IDs nearest it: of the path from the
    /// focus, or of the text as typed when that reads as an ID and the IDs
    /// nearest it share as much of it or more than the path's share of what
    /// was typed.
    pub(crate) fn resolve(&self, focus: Option<&Id>, text: &str) -> Result<Option<Id>, IndexError> {
        let (from, path) = match text.strip_prefix('/') {
            Some(path) => (None, path),
            None => (focus, text),
        };
        let mut segments: Vec<&str> =
            from.map_or_else(Vec::new, |from| from.as_str().split('/').collect());
        let mut from_focus = segments.len();
        for segment in path.split('/').filter(|segment| !segment.is_empty()) {
            if segment == ".." {
                segments.pop();
                from_focus = from_focus.min(segments.len());
            } else {
                segments.push(segment);
            }
        }
        if segments.is_empty() {
            return Ok(None);
        }
        let reached = segments.join("/");
        let known = |text: &str| Id::parse(text).ok().filter(|id| self.ids.contains(id));
        if let Some(id) = known(&reached).or_else(|| known(text)) {
            return Ok(Some(id));
        }
        let (shared, nearest) = self.nearest(&reached);
        let focus_part = match from_focus {
            0 => 0,
            kept => segments[..kept].join("/").len() + 1,
        };
        if Id::parse(text).is_ok() && text != reached {
            let (whole_shared, whole_nearest) = self.nearest(text);
            if whole_shared >= shared.saturating_sub(focus_part) {
                return Err(IndexError::Unknown {
                    id: text.to_owned(),
                    nearest: whole_nearest,
                });
            }
        }
        Err(IndexError::Unknown {
            id: reached,
            nearest,
        })
    }

    /// `focus` when the model has it, or is the root.
    ///
    /// # Errors
    ///
    /// A focus the model no longer has, with the IDs nearest it.
    pub(crate) fn focused(&self, focus: Option<&Id>) -> Result<Option<Id>, IndexError> {
        match focus {
            Some(focus) if !self.ids.contains(focus) => Err(IndexError::Gone {
                focus: focus.clone(),
                nearest: self.nearest(focus.as_str()).1,
            }),
            _ => Ok(focus.cloned()),
        }
    }

    /// At most [`NEAREST`] IDs that share the longest prefix with `id`, in
    /// order, and the length of that prefix.
    fn nearest(&self, id: &str) -> (usize, Vec<Id>) {
        let shared = |known: &Id| {
            (known.as_str().bytes().zip(id.bytes()))
                .take_while(|(known, unknown)| known == unknown)
                .count()
        };
        let longest = self.ids.iter().map(shared).max().unwrap_or(0);
        let nearest = (self.ids.iter())
            .filter(|known| shared(known) == longest)
            .take(NEAREST)
            .cloned()
            .collect();
        (longest, nearest)
    }

    /// The IDs directly under `id`, in order; under the root, `None`, the
    /// systems.
    pub(crate) fn children(&self, id: Option<&Id>) -> Vec<&Id> {
        (self.ids.iter())
            .filter(|child| child.parent().as_ref() == id)
            .collect()
    }

    /// The record of `id`; `None` for an ID above records, which has none of
    /// its own.
    pub(crate) fn record(&self, id: &Id) -> Option<&Indexed> {
        self.records.get(id)
    }
}

impl fmt::Display for Indexed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(f, "{}\nkind: {}", self.id, self.kind)?;
        if let Some(name) = &self.name {
            writeln!(f, "name: {name}")?;
        }
        if let Some(summary) = &self.summary {
            writeln!(f, "summary:")?;
            for case in &summary.cases {
                match &case.guard {
                    Some(guard) => writeln!(f, "  {}: when {guard}", case.name)?,
                    None => writeln!(f, "  {}: otherwise", case.name)?,
                }
            }
        }
        if let Some(anchor) = &self.anchor {
            let [first, last]: [u32; 2] = anchor.lines.into();
            writeln!(f, "anchor: {}:{first}-{last}", anchor.path)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
