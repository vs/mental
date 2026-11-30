//! The declarations that ship in `packs/`: each reads, is named after its
//! package, and holds every rule report-jobs' reference names.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use mental_extract::read_declaration;
use mental_model::{Field, Id, Setting, jsonl};

fn declarations() -> Vec<(String, String)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../packs/python");
    let mut found: Vec<(String, String)> = fs::read_dir(&dir)
        .expect("packs/python reads")
        .map(|entry| entry.expect("an entry of packs/python reads").path())
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .expect("a declaration's name is UTF-8")
                .to_owned();
            (
                name,
                fs::read_to_string(&path).expect("a declaration reads"),
            )
        })
        .collect();
    found.sort();
    found
}

#[test]
fn every_declaration_reads_and_is_named_after_its_package() {
    let names: Vec<String> = declarations()
        .into_iter()
        .map(|(file, text)| {
            let declared = read_declaration(&file, &text).unwrap_or_else(|error| panic!("{error}"));
            assert_eq!(file, format!("{}.toml", declared.package));
            declared.package
        })
        .collect();
    assert_eq!(
        names,
        [
            "boto3",
            "botocore",
            "celery",
            "click",
            "fastapi",
            "kombu",
            "pydantic",
            "requests",
            "sqlalchemy",
            "stdlib"
        ]
    );
}

#[test]
fn every_rule_report_jobs_names_is_declared() {
    let declared: BTreeSet<Id> = declarations()
        .into_iter()
        .flat_map(|(file, text)| read_declaration(&file, &text).unwrap().rules)
        .map(|rule| rule.id)
        .collect();
    let model = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs/model");
    let read = |name: &str| fs::read_to_string(model.join(name)).expect("the reference reads");
    let fields = jsonl::read::<Field>(&read("field.jsonl")).unwrap();
    let settings = jsonl::read::<Setting>(&read("setting.jsonl")).unwrap();
    let named: Vec<&Id> = fields
        .iter()
        .filter_map(|field| field.implicit.as_ref())
        .chain(settings.iter().map(|setting| &setting.rule))
        .collect();
    assert_eq!(named.len(), 3);
    for rule in named {
        assert!(declared.contains(rule), "{rule} is declared by no pack");
    }
}
