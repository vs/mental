//! G1: the workspace's crates depend on each other only along the fixed
//! edges, read from each member's `Cargo.toml`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use toml::{Table, Value};

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/..");

/// Each member the root's `[workspace] members` names, with its manifest.
fn members() -> BTreeMap<String, Table> {
    let read = |dir: &Path| -> Table {
        let text = fs::read_to_string(dir.join("Cargo.toml")).expect("the manifest reads");
        text.parse().expect("the manifest is TOML")
    };
    let root = read(Path::new(ROOT));
    let members = root["workspace"]["members"]
        .as_array()
        .expect("the workspace lists its members");
    (members.iter())
        .map(|member| {
            let member = member.as_str().expect("a member is a path");
            (member.to_owned(), read(&Path::new(ROOT).join(member)))
        })
        .collect()
}

/// `<dependency> <- <member>` for each path dependency of each member, in
/// `[dependencies]` and `[dev-dependencies]`, named by its folder.
fn edges(members: &BTreeMap<String, Table>) -> BTreeSet<String> {
    let mut edges = BTreeSet::new();
    for (member, manifest) in members {
        for table in ["dependencies", "dev-dependencies"] {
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

/// `members` with `name = spec` added to `member`'s `[dependencies]`.
fn with_dependency(member: &str, name: &str, spec: Value) -> BTreeMap<String, Table> {
    let mut members = members();
    let dependencies = (members.get_mut(member))
        .and_then(|manifest| manifest.get_mut("dependencies"))
        .and_then(Value::as_table_mut)
        .expect("the member is in the workspace and has dependencies");
    dependencies.insert(name.to_owned(), spec);
    members
}

/// F20
#[test]
fn the_crate_graph_is_g1_s() {
    assert_eq!(edges(&members()), g1());
}

/// F20
#[test]
fn an_extra_edge_is_named() {
    let mut mentalc = Table::new();
    mentalc.insert("path".to_owned(), Value::from("../mentalc"));
    let members = with_dependency("mentalvm", "mental-mentalc", Value::Table(mentalc));

    let extra: Vec<String> = edges(&members).difference(&g1()).cloned().collect();

    assert_eq!(extra, ["mentalc <- mentalvm"]);
}

/// F20
#[test]
fn a_registry_dependency_is_not_an_edge() {
    let members = with_dependency("mentalvm", "itoa", Value::from("1"));

    assert_eq!(edges(&members), g1());
}
