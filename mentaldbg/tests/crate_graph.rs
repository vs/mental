//! G1: the workspace's crates depend on each other only along the fixed
//! edges, read from each member's `Cargo.toml`.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use toml::{Table, Value};

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/..");

/// The root's manifest, and each member its `[workspace] members` names
/// with the member's manifest.
struct Workspace {
    root: Table,
    members: BTreeMap<String, Table>,
}

fn workspace() -> Workspace {
    let read = |dir: &Path| -> Table {
        let text = fs::read_to_string(dir.join("Cargo.toml")).expect("the manifest reads");
        text.parse().expect("the manifest is TOML")
    };
    let root = read(Path::new(ROOT));
    let members = root["workspace"]["members"]
        .as_array()
        .expect("the workspace lists its members")
        .iter()
        .map(|member| {
            let member = member.as_str().expect("a member is a path");
            (member.to_owned(), read(&Path::new(ROOT).join(member)))
        })
        .collect();
    Workspace { root, members }
}

/// `<dependency> <- <member>` for each path dependency of each member, in
/// `[dependencies]`, `[dev-dependencies]` and `[build-dependencies]`, named
/// by its folder.
fn edges(members: &BTreeMap<String, Table>) -> BTreeSet<String> {
    let mut edges = BTreeSet::new();
    for (member, manifest) in members {
        for table in ["dependencies", "dev-dependencies", "build-dependencies"] {
            let Some(Value::Table(dependencies)) = manifest.get(table) else {
                continue;
            };
            for spec in dependencies.values() {
                if let Some(path) = spec.get("path").and_then(Value::as_str) {
                    let folder = Path::new(path)
                        .file_name()
                        .expect("a path ends in a folder");
                    edges.insert(format!("{} <- {member}", folder.display()));
                }
            }
        }
    }
    edges
}

fn g1() -> BTreeSet<String> {
    [
        "model <- extract",
        "model <- mentalc",
        "extract <- mentalc",
        "model <- mentalvm",
        "model <- mentaldbg",
        "mentalvm <- mentaldbg",
    ]
    .map(str::to_owned)
    .into()
}

/// `Ok` when the members' edges are G1's and the root's
/// `[workspace.dependencies]` has no path, which a member's
/// `.workspace = true` would hide; else each difference by name.
fn check(workspace: &Workspace) -> Result<(), String> {
    let (edges, g1) = (edges(&workspace.members), g1());
    let hidden = (workspace.root["workspace"].get("dependencies"))
        .and_then(Value::as_table)
        .into_iter()
        .flatten()
        .filter(|(_, spec)| spec.get("path").is_some())
        .map(|(name, _)| name.clone())
        .collect();
    let problems: Vec<String> = [
        ("extra edges", edges.difference(&g1).cloned().collect()),
        ("missing edges", g1.difference(&edges).cloned().collect()),
        (
            "path dependencies in the root's [workspace.dependencies]",
            hidden,
        ),
    ]
    .into_iter()
    .filter(|(_, names): &(_, Vec<String>)| !names.is_empty())
    .map(|(what, names)| format!("{what}: [{}]", names.join(", ")))
    .collect();
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems.join("; "))
    }
}

/// The table at `keys` in `manifest`, made when missing.
fn table<'a>(manifest: &'a mut Table, keys: &[&str]) -> &'a mut Table {
    keys.iter().fold(manifest, |table, key| {
        (table.entry(*key))
            .or_insert_with(|| Value::Table(Table::new()))
            .as_table_mut()
            .expect("the key names a table")
    })
}

fn path(path: &str) -> Value {
    Value::Table(Table::from_iter([("path".to_owned(), Value::from(path))]))
}

/// The workspace with `member`'s manifest changed by `change`.
fn with_member(member: &str, change: impl FnOnce(&mut Table)) -> Workspace {
    let mut workspace = workspace();
    change((workspace.members.get_mut(member)).expect("the member is in the workspace"));
    workspace
}

/// F20: the members' path dependencies are exactly G1's edges.
#[test]
fn the_crate_graph_is_g1_s() {
    assert_eq!(check(&workspace()), Ok(()));
}

/// F20: a path dependency off G1 is named as an extra edge.
#[test]
fn an_extra_edge_is_named() {
    let workspace = with_member("mentalvm", |manifest| {
        table(manifest, &["dependencies"]).insert("mental-mentalc".to_owned(), path("../mentalc"));
    });

    assert_eq!(
        check(&workspace),
        Err("extra edges: [mentalc <- mentalvm]".to_owned())
    );
}

/// F20: an edge of G1 no member has is named as missing.
#[test]
fn a_missing_edge_is_named() {
    let workspace = with_member("extract", |manifest| {
        table(manifest, &["dependencies"]).remove("mental-model");
    });

    assert_eq!(
        check(&workspace),
        Err("missing edges: [model <- extract]".to_owned())
    );
}

/// F20: a build script's path dependency is an edge too.
#[test]
fn a_build_dependency_is_an_edge() {
    let workspace = with_member("mentalvm", |manifest| {
        table(manifest, &["build-dependencies"])
            .insert("mental-mentalc".to_owned(), path("../mentalc"));
    });

    assert_eq!(
        check(&workspace),
        Err("extra edges: [mentalc <- mentalvm]".to_owned())
    );
}

/// F20: a path in the root's `[workspace.dependencies]` is refused, as a
/// member's `.workspace = true` would hide its edge.
#[test]
fn a_path_in_the_workspace_dependencies_is_refused() {
    let mut workspace = workspace();
    table(&mut workspace.root, &["workspace", "dependencies"])
        .insert("mental-mentalc".to_owned(), path("mentalc"));

    assert_eq!(
        check(&workspace),
        Err(
            "path dependencies in the root's [workspace.dependencies]: [mental-mentalc]".to_owned()
        )
    );
}

/// F20: a dependency from a registry is no edge.
#[test]
fn a_registry_dependency_is_not_an_edge() {
    let workspace = with_member("mentalvm", |manifest| {
        table(manifest, &["dependencies"]).insert("itoa".to_owned(), Value::from("1"));
    });

    assert_eq!(check(&workspace), Ok(()));
}
