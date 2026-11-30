//! The contract the viewer's TypeScript types are generated from.

use std::fs;
use std::path::PathBuf;

use clap::Parser;
use mentaldbg::Cli;

/// What `mentaldbg schema <which>` prints.
fn printed(which: &str) -> String {
    let mut out = Vec::new();
    mentaldbg::run(&Cli::parse_from(["mentaldbg", "schema", which]), &mut out)
        .expect("a schema is written to a Vec");
    String::from_utf8(out).expect("a schema is JSON text")
}

fn committed(which: &str) -> serde_json::Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../viewer/src/contract")
        .join(format!("{which}.schema.json"));
    serde_json::from_str(&fs::read_to_string(path).unwrap_or_default()).unwrap_or_default()
}

#[test]
fn f7_schema_is_current() {
    for which in ["snapshot", "project", "revision"] {
        let printed: serde_json::Value = serde_json::from_str(&printed(which)).unwrap();
        assert!(
            printed == committed(which),
            "viewer/src/contract/{which}.schema.json is not what `mentaldbg schema {which}` \
             prints; run `mise run generate`"
        );
    }
}

#[test]
fn f7_schema_names_the_snapshot_fields() {
    let schema = printed("snapshot");
    assert!(schema.ends_with("}\n"));
    for name in [
        "\"root\"",
        "\"nodes\"",
        "\"edges\"",
        "\"sources\"",
        "\"unresolved\"",
    ] {
        assert!(schema.contains(name), "{name} is not in the schema");
    }
    let project = printed("project");
    for name in ["\"revision\"", "\"dir\"", "\"files\""] {
        assert!(project.contains(name), "{name} is not in the schema");
    }
}

#[test]
fn f7_the_binary_prints_the_schema_and_exits_0() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_mentaldbg"))
        .args(["schema", "project"])
        .output()
        .expect("the binary runs");
    assert_eq!(output.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        printed("project")
    );
}

#[test]
fn f7_an_unknown_schema_is_bad_usage() {
    let error = Cli::try_parse_from(["mentaldbg", "schema", "other"]).unwrap_err();
    assert!(
        error
            .to_string()
            .contains("possible values: snapshot, project, revision")
    );
}
