//! The snapshot: one tree of nodes for the records of a model and for what
//! they point at, the edges between them, and the text of the anchored files.

use std::collections::BTreeMap;
use std::fmt;

use mental_model::jsonl::{self, FormatError, ReadError};
use mental_model::{
    Anchor, AnchorStatus, BuildUnit, Diagnostic, Id, Kind, Origin, Outcome, Package, Pin, Site,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// One file handed to the core: its path relative to the project directory,
/// with `/` between folders, and its text.
#[derive(Clone, Copy, Debug)]
pub struct File<'a> {
    pub path: &'a str,
    pub text: &'a str,
}

/// Everything a viewer knows about one model.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub struct Snapshot {
    /// The key of the system's node, the root of the tree.
    pub root: String,
    /// Sorted by key.
    pub nodes: Vec<Node>,
    /// Sorted by `from`, then `to`.
    pub edges: Vec<Edge>,
    /// The text of each file a node is anchored in, sorted by path.
    pub sources: Vec<Source>,
}

/// One node of the tree. A record's node has the record's ID as its key; a
/// derived node's key holds a `#`, which no ID can.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(rename_all = "kebab-case", deny_unknown_fields)]
pub struct Node {
    pub key: String,
    /// `None` for the system alone.
    pub parent: Option<String>,
    pub kind: NodeKind,
    pub label: String,
    /// The node stands for no record of the model.
    pub derived: bool,
    /// The record's fields, for a details panel.
    pub fields: Vec<Field>,
    pub anchor: Option<NodeAnchor>,
    pub diagnostics: Vec<NodeDiagnostic>,
    /// Why a site is unresolved, as the model writes the reason.
    pub unresolved: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(rename_all = "kebab-case")]
pub enum NodeKind {
    System,
    Unit,
    Pin,
    Site,
    /// A source file that anchors or diagnostics name.
    File,
    /// A module of the repository that a site resolves into.
    Module,
    /// The standard library, as a build unit's sites reach it.
    Stdlib,
    /// A definition a site names: a module and a qualified name.
    Target,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NodeAnchor {
    pub path: String,
    pub lines: [u32; 2],
    pub quote: String,
    pub status: Status,
}

/// Whether an anchor's quote stands where the anchor says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(tag = "state", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Status {
    Exact,
    Moved { lines: [u32; 2] },
    Broken,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NodeDiagnostic {
    /// The code's name, as the model writes it.
    pub code: String,
    pub severity: Severity,
    pub message: String,
    /// The lines of the file it is about, when it names a place.
    pub lines: Option<[u32; 2]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(rename_all = "kebab-case")]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Edge {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "cli", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub path: String,
    pub text: String,
}

/// Why a model's files give no snapshot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SnapshotError {
    /// A file every model has is not among the files.
    Missing {
        path: &'static str,
    },
    Format(FormatError),
    Read {
        path: &'static str,
        error: ReadError,
    },
    /// The model has no build unit.
    Empty,
    /// A record lies under, or names, a record the model does not have.
    Dangling {
        id: String,
        missing: String,
    },
}

impl fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SnapshotError::Format(error) => return error.fmt(f),
            SnapshotError::Missing { path } => write!(f, "the model has no `{path}`")?,
            SnapshotError::Read { path, error } => write!(f, "`{path}` does not read: {error}")?,
            SnapshotError::Empty => f.write_str("the model has no build unit")?,
            SnapshotError::Dangling { id, missing } => {
                write!(f, "`{id}` needs `{missing}`, which the model does not have")?;
            }
        }
        f.write_str("; run `mentalc build` to write the model again")
    }
}

impl std::error::Error for SnapshotError {}

const FORMAT: &str = ".mental/model/format.json";
const UNITS: &str = ".mental/model/build_unit.jsonl";
const PINS: &str = ".mental/model/pin.jsonl";
const SITES: &str = ".mental/model/site.jsonl";
const ANCHORS: &str = ".mental/anchors.jsonl";
const DIAGNOSTICS: &str = ".mental/diagnostics.jsonl";

/// The snapshot of the model in `files`: those of `.mental/` and the source
/// files its anchors name. A source file that is absent breaks its anchors
/// and nothing else.
///
/// # Errors
///
/// When a file every model has is absent or does not read, the model is in
/// another format or has no build unit, or a record needs one that is absent.
pub fn snapshot(files: &[File<'_>]) -> Result<Snapshot, SnapshotError> {
    let texts: BTreeMap<&str, &str> = files.iter().map(|file| (file.path, file.text)).collect();
    let required = |path: &'static str| {
        texts
            .get(path)
            .copied()
            .ok_or(SnapshotError::Missing { path })
    };
    jsonl::read_format(required(FORMAT)?).map_err(SnapshotError::Format)?;
    let units: Vec<BuildUnit> = read(UNITS, required(UNITS)?)?;
    let pins: Vec<Pin> = read(PINS, required(PINS)?)?;
    let anchors: Vec<Anchor> = read(ANCHORS, required(ANCHORS)?)?;
    let diagnostics: Vec<Diagnostic> = read(DIAGNOSTICS, required(DIAGNOSTICS)?)?;
    let sites: Vec<Site> = match texts.get(SITES) {
        Some(text) => read(SITES, text)?,
        None => Vec::new(),
    };

    let first = units.first().ok_or(SnapshotError::Empty)?;
    let root = root_of(&first.id);
    let mut tree = Tree {
        texts: &texts,
        anchors: anchors
            .iter()
            .map(|anchor| (anchor.id.as_str(), anchor))
            .collect(),
        nodes: BTreeMap::new(),
        edges: Vec::new(),
    };
    tree.nodes
        .insert(root.clone(), derived(&root, NodeKind::System, None, &root));
    for unit in &units {
        tree.record(
            &unit.id,
            NodeKind::Unit,
            last_slug(&unit.id),
            unit_fields(unit),
        )?;
    }
    for pin in &pins {
        let label = format!("{} {}", pin.package, pin.version);
        tree.record(&pin.id, NodeKind::Pin, label, pin_fields(pin))?;
    }
    for site in &sites {
        tree.site(site)?;
    }
    for diagnostic in &diagnostics {
        tree.diagnostic(diagnostic, &root, &units, first);
    }

    let nodes: Vec<Node> = tree.nodes.into_values().collect();
    let mut edges = tree.edges;
    edges.sort();
    let sources = nodes
        .iter()
        .filter(|node| node.kind == NodeKind::File)
        .filter_map(|node| {
            let text = texts.get(node.label.as_str())?;
            Some((node.label.clone(), (*text).to_owned()))
        })
        .collect::<BTreeMap<String, String>>()
        .into_iter()
        .map(|(path, text)| Source { path, text })
        .collect();
    Ok(Snapshot {
        root,
        nodes,
        edges,
        sources,
    })
}

fn read<T: DeserializeOwned + Serialize + Ord>(
    path: &'static str,
    text: &str,
) -> Result<Vec<T>, SnapshotError> {
    jsonl::read(text).map_err(|error| SnapshotError::Read { path, error })
}

/// The nodes and edges as they are gathered, with what they are read from.
struct Tree<'a> {
    texts: &'a BTreeMap<&'a str, &'a str>,
    anchors: BTreeMap<&'a str, &'a Anchor>,
    nodes: BTreeMap<String, Node>,
    edges: Vec<Edge>,
}

impl Tree<'_> {
    /// Adds the node of a record under the node of its ID's parent.
    fn record(
        &mut self,
        id: &Id,
        kind: NodeKind,
        label: String,
        fields: Vec<Field>,
    ) -> Result<(), SnapshotError> {
        let parent = self.parent_of(id)?;
        let anchor = self.anchor(id);
        if let Some(anchor) = &anchor {
            self.file(&unit_key(id), &anchor.path);
        }
        self.nodes.insert(
            id.to_string(),
            Node {
                key: id.to_string(),
                parent: Some(parent),
                kind,
                label,
                derived: false,
                fields,
                anchor,
                diagnostics: Vec::new(),
                unresolved: None,
            },
        );
        Ok(())
    }

    /// The key of the node `id` lies under, which must be there already.
    fn parent_of(&self, id: &Id) -> Result<String, SnapshotError> {
        let parent = id.parent().map(|parent| parent.to_string());
        match parent {
            Some(parent) if self.nodes.contains_key(&parent) => Ok(parent),
            Some(missing) => Err(dangling(id, missing)),
            None => Err(dangling(id, "a build unit".to_owned())),
        }
    }

    fn anchor(&self, id: &Id) -> Option<NodeAnchor> {
        let anchor = self.anchors.get(id.as_str())?;
        let status = match anchor.status(self.texts.get(anchor.path.as_str()).copied()) {
            AnchorStatus::Exact => Status::Exact,
            AnchorStatus::Moved(lines) => Status::Moved {
                lines: lines.into(),
            },
            AnchorStatus::Broken => Status::Broken,
        };
        Some(NodeAnchor {
            path: anchor.path.clone(),
            lines: anchor.lines.into(),
            quote: anchor.quote.clone(),
            status,
        })
    }

    /// The key of the node of the file at `path` under `unit`, made if absent.
    fn file(&mut self, unit: &str, path: &str) -> String {
        let key = format!("{unit}#file:{path}");
        self.derive(&key, NodeKind::File, unit, path);
        key
    }

    /// The derived node at `key`, made if absent.
    fn derive(&mut self, key: &str, kind: NodeKind, parent: &str, label: &str) -> &mut Node {
        self.nodes
            .entry(key.to_owned())
            .or_insert_with(|| derived(key, kind, Some(parent), label))
    }

    /// Adds a site under its file, with the target it names and the edge to it.
    fn site(&mut self, site: &Site) -> Result<(), SnapshotError> {
        let unit = self.parent_of(&site.id)?;
        let anchor = self.anchor(&site.id);
        let (parent, label) = match &anchor {
            Some(anchor) => {
                let code = anchor.quote.lines().last().unwrap_or_default().trim();
                let label = format!("{} {code}", site.kind.as_str());
                (self.file(&unit, &anchor.path), label)
            }
            None => (unit.clone(), last_slug(&site.id)),
        };
        let mut fields = vec![field("kind", site.kind.as_str())];
        let mut unresolved = None;
        let target = match &site.outcome {
            Outcome::Resolved(definition) => {
                fields.push(field("outcome", "resolved"));
                let module = format!("{unit}#module:{}", definition.module);
                self.derive(&module, NodeKind::Module, &unit, &definition.module);
                Some((module, &definition.module, &definition.name))
            }
            Outcome::External(external) => {
                fields.push(field("outcome", "external"));
                let under = match &external.package {
                    Package::Pin(pin) => {
                        fields.push(field("package", pin.as_str()));
                        if !self.nodes.contains_key(pin.as_str()) {
                            return Err(dangling(&site.id, pin.to_string()));
                        }
                        pin.to_string()
                    }
                    Package::Stdlib => {
                        fields.push(field("package", "stdlib"));
                        let stdlib = format!("{unit}#stdlib");
                        self.derive(&stdlib, NodeKind::Stdlib, &unit, "standard library");
                        stdlib
                    }
                };
                Some((under, &external.module, &external.name))
            }
            Outcome::Unresolved { reason } => {
                let reason = written(reason);
                fields.push(field("outcome", "unresolved"));
                fields.push(field("reason", &reason));
                unresolved = Some(reason);
                None
            }
        };
        if let Some((under, module, name)) = target {
            fields.push(field("module", module));
            let names_the_module = name.is_empty() && matches!(site.outcome, Outcome::Resolved(_));
            let to = if names_the_module {
                under
            } else {
                fields.push(field("name", name));
                let key = format!("{under}#target:{module}:{name}");
                let label = if name.is_empty() { module } else { name };
                self.derive(&key, NodeKind::Target, &under, label).fields =
                    vec![field("module", module), field("name", name)];
                key
            };
            self.edges.push(Edge {
                from: site.id.to_string(),
                to,
            });
        }
        let checker = format!("{} {}", site.checker.name, site.checker.version);
        fields.push(field("checker", &checker));
        self.nodes.insert(
            site.id.to_string(),
            Node {
                key: site.id.to_string(),
                parent: Some(parent),
                kind: NodeKind::Site,
                label,
                derived: false,
                fields,
                anchor,
                diagnostics: Vec::new(),
                unresolved,
            },
        );
        Ok(())
    }

    /// Puts a diagnostic on the node of the record it names, else on the
    /// node of the file it names, under the unit whose folder holds it (the
    /// first unit when none does), else on the system.
    fn diagnostic(
        &mut self,
        diagnostic: &Diagnostic,
        root: &str,
        units: &[BuildUnit],
        first: &BuildUnit,
    ) {
        let named = diagnostic
            .id
            .as_ref()
            .map(Id::as_str)
            .filter(|id| self.nodes.contains_key(*id));
        let key = match (named, &diagnostic.at) {
            (Some(id), _) => id.to_owned(),
            (None, Some(at)) => self.file(holder(units, first, &at.path).id.as_str(), &at.path),
            (None, None) => root.to_owned(),
        };
        let severity = match diagnostic.code.severity() {
            mental_model::Severity::Error => Severity::Error,
            mental_model::Severity::Warning => Severity::Warning,
        };
        self.nodes
            .get_mut(&key)
            .expect("the key is of the record's node, a file's node just made, or the system's")
            .diagnostics
            .push(NodeDiagnostic {
                code: written(&diagnostic.code),
                severity,
                message: diagnostic.message.clone(),
                lines: diagnostic.at.as_ref().map(|at| at.lines.into()),
            });
    }
}

/// The unit whose folder holds `path`, the deepest when folders nest; the
/// first unit when none does.
fn holder<'a>(units: &'a [BuildUnit], first: &'a BuildUnit, path: &str) -> &'a BuildUnit {
    let holds = |dir: &str| {
        dir == "."
            || path
                .strip_prefix(dir)
                .is_some_and(|rest| rest.starts_with('/'))
    };
    units
        .iter()
        .filter(|unit| holds(&unit.dir))
        .max_by_key(|unit| if unit.dir == "." { 0 } else { unit.dir.len() })
        .unwrap_or(first)
}

/// A node that stands for no record.
fn derived(key: &str, kind: NodeKind, parent: Option<&str>, label: &str) -> Node {
    Node {
        key: key.to_owned(),
        parent: parent.map(str::to_owned),
        kind,
        label: label.to_owned(),
        derived: true,
        fields: Vec::new(),
        anchor: None,
        diagnostics: Vec::new(),
        unresolved: None,
    }
}

fn dangling(id: &Id, missing: String) -> SnapshotError {
    SnapshotError::Dangling {
        id: id.to_string(),
        missing,
    }
}

fn field(name: &str, value: &str) -> Field {
    Field {
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

/// The root segment of an ID: the system's name.
fn root_of(id: &Id) -> String {
    let text = id.as_str();
    text.split_once('/')
        .map_or(text, |(root, _)| root)
        .to_owned()
}

/// The key of the build unit `id` is, or lies under; its own key when it
/// lies under none.
fn unit_key(id: &Id) -> String {
    let mut at = id.clone();
    while at.kind() != Some(Kind::Unit) {
        match at.parent() {
            Some(parent) => at = parent,
            None => return id.to_string(),
        }
    }
    at.to_string()
}

/// The slug of an ID's last segment.
fn last_slug(id: &Id) -> String {
    let text = id.as_str();
    text.rsplit_once(':')
        .map_or(text, |(_, slug)| slug)
        .to_owned()
}

/// A value the model writes as one word, such as a code or a reason.
fn written<T: Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|written| written.as_str().map(str::to_owned))
        .expect("codes and reasons are written as one string")
}

fn unit_fields(unit: &BuildUnit) -> Vec<Field> {
    let roots: Vec<&str> = unit.roots.iter().map(String::as_str).collect();
    let mut fields = vec![field("dir", &unit.dir), field("roots", &roots.join(", "))];
    if let Some(python) = &unit.python {
        let from = written(&python.from);
        fields.push(field(
            "python",
            &format!("{} (from {from})", python.version),
        ));
    }
    if let Some(requires) = &unit.requires_python {
        fields.push(field("requires-python", requires));
    }
    if let Some(lock) = &unit.lock {
        fields.push(field(
            "lock",
            &format!("{} (version {})", lock.path, lock.version),
        ));
    }
    if let Some(environment) = &unit.environment {
        fields.push(field("environment", environment));
    }
    fields
}

fn pin_fields(pin: &Pin) -> Vec<Field> {
    let origin = match &pin.origin {
        Origin::Registry(url) => format!("registry {url}"),
        Origin::Git { url, commit } => format!("git {url} at {commit}"),
        Origin::Url(url) => format!("url {url}"),
        Origin::Path(path) => format!("path {path}"),
    };
    vec![
        field("package", &pin.package),
        field("version", &pin.version),
        field("origin", &origin),
    ]
}

#[cfg(test)]
mod tests;
