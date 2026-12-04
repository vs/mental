use proptest::prelude::*;

use super::*;

const UNIT: &str = r#"{"id":"shop/unit:shop","dir":".","roots":["src"],"source":"extractor"}"#;
const PIN: &str = r#"{"id":"shop/unit:shop/pin:lib","package":"lib","version":"1.0","origin":{"registry":"https://pypi.org/simple"},"source":"extractor"}"#;
const APP: &str = "import lib\n\nlib.run()\n";

/// A hand-written model: the lines of each file, already in order.
#[derive(Default)]
struct Model<'a> {
    units: &'a [&'a str],
    pins: &'a [&'a str],
    sites: &'a [&'a str],
    anchors: &'a [&'a str],
    diagnostics: &'a [&'a str],
    sources: &'a [(&'a str, &'a str)],
}

fn lines(lines: &[&str]) -> String {
    lines
        .iter()
        .map(|line| format!("{line}\n"))
        .collect::<Vec<_>>()
        .concat()
}

impl Model<'_> {
    fn snapshot(&self) -> Result<Snapshot, String> {
        let texts = [
            (FORMAT, jsonl::format_json()),
            (UNITS, lines(self.units)),
            (PINS, lines(self.pins)),
            (SITES, lines(self.sites)),
            (ANCHORS, lines(self.anchors)),
            (DIAGNOSTICS, lines(self.diagnostics)),
        ];
        let mut files: Vec<File<'_>> = texts
            .iter()
            .map(|(path, text)| File { path, text })
            .collect();
        files.extend(self.sources.iter().map(|(path, text)| File { path, text }));
        snapshot(&files).map_err(|error| error.to_string())
    }
}

fn site(slug: &str, outcome: &str) -> String {
    format!(
        r#"{{"id":"shop/unit:shop/site:{slug}","kind":"callee","outcome":{outcome},"checker":{{"name":"ty","version":"0.0.105"}},"source":"extractor"}}"#
    )
}

fn anchor(id: &str, path: &str, line: u32, quote: &str) -> String {
    format!(r#"{{"id":"{id}","path":"{path}","lines":[{line},{line}],"quote":"{quote}"}}"#)
}

fn node<'a>(snapshot: &'a Snapshot, key: &str) -> &'a Node {
    snapshot
        .nodes
        .iter()
        .find(|node| node.key == key)
        .unwrap_or_else(|| panic!("no node `{key}` among {:?}", keys(snapshot)))
}

fn keys(snapshot: &Snapshot) -> Vec<&str> {
    snapshot
        .nodes
        .iter()
        .map(|node| node.key.as_str())
        .collect()
}

fn edges(snapshot: &Snapshot) -> Vec<(&str, &str)> {
    snapshot
        .edges
        .iter()
        .map(|edge| (edge.from.as_str(), edge.to.as_str()))
        .collect()
}

const EXTERNAL: &str =
    r#"{"external":{"package":{"pin":"shop/unit:shop/pin:lib"},"module":"lib.core","name":"run"}}"#;

#[test]
fn f1_site_lies_under_its_file() {
    let run = site("app-callee-lib-run", EXTERNAL);
    let at = anchor(
        "shop/unit:shop/site:app-callee-lib-run",
        "src/app.py",
        3,
        "lib.run()",
    );
    let snapshot = Model {
        units: &[UNIT],
        pins: &[PIN],
        sites: &[&run],
        anchors: &[&at],
        sources: &[("src/app.py", APP)],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    assert_eq!(snapshot.root, "shop");
    let file = node(&snapshot, "shop/unit:shop#file:src/app.py");
    assert_eq!(file.parent.as_deref(), Some("shop/unit:shop"));
    assert_eq!((file.kind, file.derived), (NodeKind::File, true));
    assert_eq!(file.label, "src/app.py");
    let site = node(&snapshot, "shop/unit:shop/site:app-callee-lib-run");
    assert_eq!(site.parent.as_deref(), Some(file.key.as_str()));
    assert_eq!(site.label, "callee lib.run()");
    assert!(!site.derived);
    assert_eq!(node(&snapshot, "shop").parent, None);
    assert_eq!(
        node(&snapshot, "shop/unit:shop").parent.as_deref(),
        Some("shop")
    );
    assert_eq!(snapshot.sources.len(), 1);
    assert_eq!(snapshot.sources[0].text, APP);
}

#[test]
fn f1_site_without_anchor_lies_under_its_unit() {
    let run = site("app-callee-lib-run", EXTERNAL);
    let snapshot = Model {
        units: &[UNIT],
        pins: &[PIN],
        sites: &[&run],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let site = node(&snapshot, "shop/unit:shop/site:app-callee-lib-run");
    assert_eq!(site.parent.as_deref(), Some("shop/unit:shop"));
    assert_eq!(site.label, "app-callee-lib-run");
    assert_eq!(site.anchor, None);
    assert_eq!(snapshot.sources, []);
}

#[test]
fn f1_external_target_lies_under_its_pin() {
    let run = site("app-callee-lib-run", EXTERNAL);
    let again = site("app-callee-lib-run-again", EXTERNAL);
    let snapshot = Model {
        units: &[UNIT],
        pins: &[PIN],
        sites: &[&run, &again],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let target = node(&snapshot, "shop/unit:shop/pin:lib#target:lib.core:run");
    assert_eq!(target.parent.as_deref(), Some("shop/unit:shop/pin:lib"));
    assert_eq!((target.kind, target.derived), (NodeKind::Target, true));
    assert_eq!(target.label, "run");
    assert_eq!(
        target.fields,
        [field("module", "lib.core"), field("name", "run")]
    );
    assert_eq!(
        edges(&snapshot),
        [
            (
                "shop/unit:shop/site:app-callee-lib-run",
                target.key.as_str()
            ),
            (
                "shop/unit:shop/site:app-callee-lib-run-again",
                target.key.as_str()
            ),
        ]
    );
    let pin = node(&snapshot, "shop/unit:shop/pin:lib");
    assert_eq!(pin.label, "lib 1.0");
    assert_eq!(
        pin.fields[2],
        field("origin", "registry https://pypi.org/simple")
    );
    let fields = &node(&snapshot, "shop/unit:shop/site:app-callee-lib-run").fields;
    assert_eq!(
        fields[..],
        [
            field("kind", "callee"),
            field("outcome", "external"),
            field("package", "shop/unit:shop/pin:lib"),
            field("module", "lib.core"),
            field("name", "run"),
            field("checker", "ty 0.0.105"),
        ]
    );
}

#[test]
fn f1_stdlib_and_module_targets() {
    let sites = [
        site("a", r#"{"external":{"package":"stdlib","module":"os"}}"#),
        site(
            "b",
            r#"{"external":{"package":"stdlib","module":"os.path","name":"join"}}"#,
        ),
        site("c", r#"{"resolved":{"module":"app.models"}}"#),
        site(
            "d",
            r#"{"resolved":{"module":"app.models","name":"Report"}}"#,
        ),
    ];
    let sites: Vec<&str> = sites.iter().map(String::as_str).collect();
    let snapshot = Model {
        units: &[UNIT],
        sites: &sites,
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let stdlib = node(&snapshot, "shop/unit:shop#stdlib");
    assert_eq!(
        (stdlib.kind, stdlib.label.as_str()),
        (NodeKind::Stdlib, "standard library")
    );
    assert_eq!(
        node(&snapshot, "shop/unit:shop#stdlib#target:os:").label,
        "os"
    );
    assert_eq!(
        node(&snapshot, "shop/unit:shop#stdlib#target:os.path:join").label,
        "join"
    );
    let module = node(&snapshot, "shop/unit:shop#module:app.models");
    assert_eq!(
        (module.kind, module.label.as_str()),
        (NodeKind::Module, "app.models")
    );
    assert_eq!(module.parent.as_deref(), Some("shop/unit:shop"));
    assert_eq!(
        edges(&snapshot),
        [
            ("shop/unit:shop/site:a", "shop/unit:shop#stdlib#target:os:"),
            (
                "shop/unit:shop/site:b",
                "shop/unit:shop#stdlib#target:os.path:join"
            ),
            ("shop/unit:shop/site:c", "shop/unit:shop#module:app.models"),
            (
                "shop/unit:shop/site:d",
                "shop/unit:shop#module:app.models#target:app.models:Report"
            ),
        ]
    );
    let names_module = &node(&snapshot, "shop/unit:shop/site:c").fields;
    assert!(names_module.iter().all(|field| field.name != "name"));
}

#[test]
fn f1_shared_file_has_a_node_per_unit() {
    let units = [
        r#"{"id":"shop/unit:api","dir":"api","roots":["."],"source":"extractor"}"#,
        r#"{"id":"shop/unit:worker","dir":"worker","roots":["."],"source":"extractor"}"#,
    ];
    let pins = [
        PIN.replace("unit:shop", "unit:api"),
        PIN.replace("unit:shop", "unit:worker"),
    ];
    let pins: Vec<&str> = pins.iter().map(String::as_str).collect();
    let anchors = [
        anchor("shop/unit:api/pin:lib", "uv.lock", 1, "lib"),
        anchor("shop/unit:worker/pin:lib", "uv.lock", 1, "lib"),
    ];
    let anchors: Vec<&str> = anchors.iter().map(String::as_str).collect();
    let snapshot = Model {
        units: &units,
        pins: &pins,
        anchors: &anchors,
        sources: &[("uv.lock", "lib\n")],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    for unit in ["shop/unit:api", "shop/unit:worker"] {
        let file = node(&snapshot, &format!("{unit}#file:uv.lock"));
        assert_eq!(file.parent.as_deref(), Some(unit));
        assert_eq!(
            node(&snapshot, &format!("{unit}/pin:lib"))
                .parent
                .as_deref(),
            Some(unit)
        );
    }
    assert_eq!(snapshot.sources.len(), 1);
}

#[test]
fn f1_unresolved_site_has_no_edge_and_a_reason() {
    let unknown = site("app-callee-x", r#"{"unresolved":{"reason":"no_type"}}"#);
    let snapshot = Model {
        units: &[UNIT],
        sites: &[&unknown],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let site = node(&snapshot, "shop/unit:shop/site:app-callee-x");
    assert_eq!(site.unresolved.as_deref(), Some("no_type"));
    assert_eq!(
        site.fields[1..3],
        [field("outcome", "unresolved"), field("reason", "no_type")]
    );
    assert_eq!(snapshot.edges, []);
    assert!(
        snapshot
            .nodes
            .iter()
            .all(|node| node.kind != NodeKind::Target)
    );
}

#[test]
fn f1_diagnostic_goes_to_record_file_or_system() {
    let diagnostics = [
        r#"{"code":"project-missing","message":"about nothing"}"#,
        r#"{"code":"syntax-error","at":{"path":"src/bad.py","lines":[3,4]},"message":"about a place"}"#,
        r#"{"id":"shop/unit:shop","code":"environment-missing","message":"about a record"}"#,
        r#"{"id":"shop/unit:shop/site:gone","code":"module-optional","message":"about a record the model lacks"}"#,
    ];
    let snapshot = Model {
        units: &[UNIT],
        diagnostics: &diagnostics,
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let messages = |key: &str| -> Vec<&str> {
        node(&snapshot, key)
            .diagnostics
            .iter()
            .map(|diagnostic| diagnostic.message.as_str())
            .collect()
    };
    assert_eq!(
        messages("shop"),
        ["about nothing", "about a record the model lacks"]
    );
    assert_eq!(messages("shop/unit:shop"), ["about a record"]);
    assert_eq!(
        messages("shop/unit:shop#file:src/bad.py"),
        ["about a place"]
    );
    let placed = &node(&snapshot, "shop/unit:shop#file:src/bad.py").diagnostics[0];
    assert_eq!(placed.code, "syntax-error");
    assert_eq!(placed.severity, Severity::Warning);
    assert_eq!(placed.lines, Some([3, 4]));
    let about_record = &node(&snapshot, "shop/unit:shop").diagnostics[0];
    assert_eq!(
        (about_record.severity, about_record.lines),
        (Severity::Error, None)
    );
}

#[test]
fn f1_a_placed_diagnostic_goes_to_the_unit_whose_folder_holds_it() {
    // In ID order, as the model holds them: the first unit is `api`, and
    // the workspace root's `.` holds whatever no member does.
    let units = [
        r#"{"id":"shop/unit:api","dir":"api","roots":["."],"source":"extractor"}"#,
        r#"{"id":"shop/unit:shop","dir":".","roots":["."],"source":"extractor"}"#,
        r#"{"id":"shop/unit:worker","dir":"worker","roots":["."],"source":"extractor"}"#,
    ];
    let diagnostics = [
        r#"{"code":"syntax-error","at":{"path":"api/x.py","lines":[1,1]},"message":"in api"}"#,
        r#"{"code":"syntax-error","at":{"path":"worker/src/jobs.py","lines":[1,1]},"message":"in worker"}"#,
        r#"{"code":"syntax-error","at":{"path":"workers/y.py","lines":[1,1]},"message":"in the root"}"#,
    ];
    let snapshot = Model {
        units: &units,
        diagnostics: &diagnostics,
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    for (key, message) in [
        ("shop/unit:worker#file:worker/src/jobs.py", "in worker"),
        ("shop/unit:api#file:api/x.py", "in api"),
        ("shop/unit:shop#file:workers/y.py", "in the root"),
    ] {
        assert_eq!(
            node(&snapshot, key).diagnostics[0].message,
            message,
            "{key}"
        );
    }
    assert!(
        !snapshot
            .nodes
            .iter()
            .any(|node| node.key == "shop/unit:shop#file:worker/src/jobs.py"),
        "the root unit, first, took worker's file"
    );
}

#[test]
fn f1_a_placed_diagnostic_no_unit_holds_goes_to_the_first() {
    let units = [
        r#"{"id":"shop/unit:api","dir":"api","roots":["."],"source":"extractor"}"#,
        r#"{"id":"shop/unit:worker","dir":"worker","roots":["."],"source":"extractor"}"#,
    ];
    let diagnostics =
        [r#"{"code":"syntax-error","at":{"path":"tools/z.py","lines":[1,1]},"message":"outside"}"#];
    let snapshot = Model {
        units: &units,
        diagnostics: &diagnostics,
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    assert_eq!(
        node(&snapshot, "shop/unit:api#file:tools/z.py").diagnostics[0].message,
        "outside"
    );
}

#[test]
fn f2_anchor_status_is_carried() {
    let anchors = [
        anchor("shop/unit:shop", "pyproject.toml", 1, "[project]"),
        anchor("shop/unit:shop/pin:lib", "uv.lock", 1, "lib"),
    ];
    let anchors: Vec<&str> = anchors.iter().map(String::as_str).collect();
    let status = |sources: &[(&str, &str)]| -> Vec<Status> {
        let snapshot = Model {
            units: &[UNIT],
            pins: &[PIN],
            anchors: &anchors,
            sources,
            ..Model::default()
        }
        .snapshot()
        .unwrap();
        ["shop/unit:shop", "shop/unit:shop/pin:lib"]
            .map(|key| node(&snapshot, key).anchor.clone().unwrap().status)
            .into()
    };
    assert_eq!(
        status(&[("pyproject.toml", "[project]\n"), ("uv.lock", "lib\n")]),
        [Status::Exact, Status::Exact]
    );
    assert_eq!(
        status(&[
            ("pyproject.toml", "\n\n[project]\n"),
            ("uv.lock", "other\n")
        ]),
        [Status::Moved { lines: [3, 3] }, Status::Broken]
    );
    assert_eq!(status(&[]), [Status::Broken, Status::Broken]);
}

#[test]
fn a_model_with_no_build_unit_is_refused() {
    assert_eq!(
        Model::default().snapshot().unwrap_err(),
        "the model has no build unit; run `mentalc build` to write the model again"
    );
}

#[test]
fn a_record_under_no_build_unit_keeps_its_file_under_itself() {
    let loose = PIN.replace("shop/unit:shop/pin:lib", "shop/pin:lib");
    let at = anchor("shop/pin:lib", "uv.lock", 1, "lib");
    let snapshot = Model {
        units: &[UNIT],
        pins: &[&loose],
        anchors: &[&at],
        sources: &[("uv.lock", "lib\n")],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    assert_eq!(
        node(&snapshot, "shop/pin:lib").parent.as_deref(),
        Some("shop")
    );
    let file = node(&snapshot, "shop/pin:lib#file:uv.lock");
    assert_eq!(file.parent.as_deref(), Some("shop/pin:lib"));
}

#[test]
fn a_record_under_a_missing_record_is_refused() {
    let stray = PIN.replace("unit:shop", "unit:other");
    assert_eq!(
        Model {
            units: &[UNIT],
            pins: &[&stray],
            ..Model::default()
        }
        .snapshot()
        .unwrap_err(),
        "`shop/unit:other/pin:lib` needs `shop/unit:other`, which the model does not have; \
         run `mentalc build` to write the model again"
    );
    let rootless = r#"{"id":"shop","package":"lib","version":"1.0","origin":{"path":"x"},"source":"extractor"}"#;
    assert_eq!(
        Model {
            units: &[UNIT],
            pins: &[rootless],
            ..Model::default()
        }
        .snapshot()
        .unwrap_err(),
        "`shop` needs `a build unit`, which the model does not have; \
         run `mentalc build` to write the model again"
    );
    let orphan = site("x", EXTERNAL).replace("unit:shop/site", "unit:other/site");
    assert!(
        Model {
            units: &[UNIT],
            pins: &[PIN],
            sites: &[&orphan],
            ..Model::default()
        }
        .snapshot()
        .unwrap_err()
        .starts_with("`shop/unit:other/site:x` needs `shop/unit:other`")
    );
}

#[test]
fn a_site_that_names_a_missing_pin_is_refused() {
    let run = site("app-callee-lib-run", EXTERNAL);
    assert_eq!(
        Model {
            units: &[UNIT],
            sites: &[&run],
            ..Model::default()
        }
        .snapshot()
        .unwrap_err(),
        "`shop/unit:shop/site:app-callee-lib-run` needs `shop/unit:shop/pin:lib`, which the \
         model does not have; run `mentalc build` to write the model again"
    );
}

#[test]
fn every_field_of_a_unit_and_every_origin_is_shown() {
    let unit = r#"{"id":"shop/unit:shop","dir":".","roots":["lib","src"],"python":{"version":"3.12","from":".python-version"},"requires_python":">=3.12","lock":{"path":"uv.lock","version":1},"environment":".venv","source":"extractor"}"#;
    let pins = [
        r#"{"id":"shop/unit:shop/pin:a","package":"a","version":"1","origin":{"git":{"url":"https://g/a","commit":"abc"}},"source":"extractor"}"#,
        r#"{"id":"shop/unit:shop/pin:b","package":"b","version":"1","origin":{"url":"https://h/b.whl"},"source":"extractor"}"#,
        r#"{"id":"shop/unit:shop/pin:c","package":"c","version":"1","origin":{"path":"../c"},"source":"extractor"}"#,
    ];
    let snapshot = Model {
        units: &[unit],
        pins: &pins,
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    assert_eq!(
        node(&snapshot, "shop/unit:shop").fields,
        [
            field("dir", "."),
            field("roots", "lib, src"),
            field("python", "3.12 (from .python-version)"),
            field("requires-python", ">=3.12"),
            field("lock", "uv.lock (version 1)"),
            field("environment", ".venv"),
        ]
    );
    let origin = |key: &str| node(&snapshot, key).fields[2].value.clone();
    assert_eq!(origin("shop/unit:shop/pin:a"), "git https://g/a at abc");
    assert_eq!(origin("shop/unit:shop/pin:b"), "url https://h/b.whl");
    assert_eq!(origin("shop/unit:shop/pin:c"), "path ../c");
}

#[test]
fn a_snapshot_reads_back_from_its_json() {
    let run = site("app-callee-lib-run", EXTERNAL);
    let snapshot = Model {
        units: &[UNIT],
        pins: &[PIN],
        sites: &[&run],
        ..Model::default()
    }
    .snapshot()
    .unwrap();
    let json = serde_json::to_string(&snapshot).unwrap();
    assert_eq!(serde_json::from_str::<Snapshot>(&json).unwrap(), snapshot);
}

proptest! {
    #[test]
    fn f3_any_input_never_panics(
        files in prop::collection::vec(
            (
                prop::sample::select(vec![
                    FORMAT, UNITS, PINS, SITES, ANCHORS, DIAGNOSTICS, "src/app.py", "",
                ]),
                prop_oneof![
                    any::<String>(),
                    Just(jsonl::format_json()),
                    Just(format!("{UNIT}\n")),
                    Just(format!("{PIN}\n")),
                    Just(String::new()),
                ],
            ),
            0..8,
        )
    ) {
        let files: Vec<File<'_>> = files.iter().map(|(path, text)| File { path, text }).collect();
        let _ = snapshot(&files);
    }
}
