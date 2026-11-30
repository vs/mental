//! The obligations of Python files: report-jobs against its hand-written
//! reference. It needs no environment, since obligations come from the
//! syntax tree alone.

use std::fs;
use std::path::Path;

use mental_extract::{PythonFile, extract_obligations};
use mental_model::{Anchor, BuildUnit, Obligation, jsonl};

#[test]
fn report_jobs_has_the_obligations_of_its_reference() {
    let example = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/report-jobs");
    let reference = |name: &str| {
        fs::read_to_string(example.join("model").join(name)).expect("the reference reads")
    };
    let unit = jsonl::read::<BuildUnit>(&reference("build_unit.jsonl"))
        .expect("the reference's build unit reads")
        .remove(0);
    let paths = ["api.py", "cli.py", "db.py", "models.py", "tasks.py"]
        .map(|name| format!("src/app/{name}"));
    let texts = paths
        .clone()
        .map(|path| fs::read_to_string(example.join(&path)).expect("an example file reads"));
    let files: Vec<PythonFile> = paths
        .iter()
        .zip(&texts)
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let found = extract_obligations(&unit, &files);
    assert_eq!(
        jsonl::write(&found.obligations),
        jsonl::write(&jsonl::read::<Obligation>(&reference("obligation.jsonl")).unwrap())
    );
    let anchors: Vec<Anchor> = jsonl::read::<Anchor>(&reference("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(|anchor| anchor.id.as_str().contains("/ob:"))
        .collect();
    assert_eq!(jsonl::write(&found.anchors), jsonl::write(&anchors));
}

#[test]
fn identical_obligations_in_one_function_are_counted_in_order() {
    let unit = jsonl::read::<BuildUnit>(
        "{\"id\":\"shop/unit:shop\",\"dir\":\".\",\"roots\":[\".\"],\"source\":\"extractor\"}\n",
    )
    .unwrap()
    .remove(0);
    let text =
        "def f(a):\n    if a:\n        return 1\n    if a:\n        return 2\n    return 3\n";
    let found = extract_obligations(&unit, &[PythonFile { path: "m.py", text }]);
    let ids: Vec<&str> = found.obligations.iter().map(|ob| ob.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "shop/unit:shop/ob:m-f-condition-a-0",
            "shop/unit:shop/ob:m-f-condition-a-1",
            "shop/unit:shop/ob:m-f-exit-return-0",
            "shop/unit:shop/ob:m-f-exit-return-1",
        ]
    );
}

/// Slugs that end in digits count in the group without them, as sites do:
/// `a`, `a > 1` and `1 if a else 2` share the group of `a`, and `case _`
/// shares that of `case 1 | 2`.
#[test]
fn the_control_flow_fixture_lists_each_construct() {
    let unit = jsonl::read::<BuildUnit>(
        "{\"id\":\"fx/unit:fx\",\"dir\":\".\",\"roots\":[\".\"],\"source\":\"extractor\"}\n",
    )
    .unwrap()
    .remove(0);
    let path = "control_flow/branches.py";
    let text = fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(path),
    )
    .expect("the fixture reads");
    let found = extract_obligations(&unit, &[PythonFile { path, text: &text }]);
    let ids: Vec<&str> = found
        .obligations
        .iter()
        .map(|ob| {
            ob.id
                .as_str()
                .strip_prefix("fx/unit:fx/ob:control-flow-branches-branches-")
                .expect("every obligation is in the function")
        })
        .collect();
    assert_eq!(
        ids,
        [
            "condition-1",
            "condition-1-2-0",
            "condition-a-0",
            "condition-a-1-1",
            "condition-a-2",
            "condition-b-0",
            "condition-b-1",
            "condition-b-2",
            "condition-item",
            "condition-not-a",
            "condition-y",
            "exit-break",
            "exit-continue",
            "exit-return-0",
            "exit-return-1",
            "exit-return-2",
            "handler",
            "loop-for-item-in-items",
            "loop-for-y-in-items",
            "loop-while-a",
        ]
    );
}
