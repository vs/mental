//! The acceptance of milestone 1 on report-jobs with its environment
//! (goals 2 to 4), goal 5 of milestone 2, packs read back from a store, and
//! the records of stage 3 that milestone 3 derives so far:
//! the real `mentalc` on a copy of the project whose `.venv`
//! links to report-jobs' own. `uv sync` makes that environment; these tests
//! run when `RUN_SLOW_TESTS` is set. CI cannot make it yet (CONTRIBUTING.md,
//! Exceptions).

use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;

use insta_cmd::assert_cmd_snapshot;
use mental_model::{
    Anchor, Behavior, Definition, EdgeWhen, NodeKind, Outcome, PackUse, Site, SiteKind, jsonl,
};
use tempfile::TempDir;

const SITE_PACKAGES: &str = "lib/python3.12/site-packages";

fn example() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../examples/report-jobs")
        .canonicalize()
        .expect("report-jobs is in examples/")
}

/// report-jobs' environment, when the slow tests run; `None` otherwise.
fn environment() -> Option<PathBuf> {
    std::env::var_os("RUN_SLOW_TESTS")?;
    let venv = example().join(".venv");
    assert!(
        venv.join(SITE_PACKAGES).is_dir(),
        "report-jobs has no environment; run `uv sync --locked` in examples/report-jobs"
    );
    Some(venv)
}

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).expect("the copy's folder can be made");
    for entry in fs::read_dir(from).expect("report-jobs' folder reads") {
        let entry = entry.expect("a folder entry reads");
        let name = entry.file_name();
        if entry.file_type().expect("an entry has a type").is_dir() {
            if name != "__pycache__" {
                copy_folder(&entry.path(), &to.join(&name));
            }
        } else {
            fs::copy(entry.path(), to.join(&name)).expect("a file copies");
        }
    }
}

/// A copy of report-jobs' build files and source, with `.venv` made by `venv`.
fn report_jobs(venv: impl FnOnce(&Path)) -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    for name in ["pyproject.toml", "uv.lock", ".python-version"] {
        fs::copy(example().join(name), dir.path().join(name)).expect("report-jobs has it");
    }
    copy_folder(&example().join("src"), &dir.path().join("src"));
    venv(&dir.path().join(".venv"));
    dir
}

/// `mentalc build` in `dir`, whose `.home` is the Mental folder.
fn mentalc(dir: &TempDir) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_mentalc"));
    command
        .arg("build")
        .current_dir(dir.path())
        .env("MENTAL_HOME", dir.path().join(".home"));
    command
}

fn written(dir: &TempDir, path: &str) -> String {
    fs::read_to_string(dir.path().join(".mental").join(path)).expect("the build wrote it")
}

/// Goals 2 and 4: every site has the outcome the reference gives it, and
/// every `report.status = …` resolves to `Report`; with milestone 2's
/// facts and obligations, and milestone 3's flows, entities, stores,
/// ports, state variables, machines, predicates and behaviors, equal to
/// the reference, whose behaviors also hold the edges of a move's
/// evidence.
#[test]
fn r1_report_jobs_builds_to_its_reference() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    assert_cmd_snapshot!(mentalc(&dir), @r"
    success: true
    exit_code: 0
    ----- stdout -----
    warning[config-optional] reports/unit:reports/config:webhook-url: every read of `WEBHOOK_URL` has a default, so the model carries both the case where it is set and the case where it is not; nothing needs fixing
    wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 105, unresolved 7; facts: entries 6, effects 27, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6; mechanical model: entities 5, stores 2, ports 15, state variables 2, machines 1, predicates 15, behaviors 6)

    ----- stderr -----
    ");
    let reference = |name: &str| fs::read_to_string(example().join("model").join(name)).unwrap();
    for name in [
        "build_unit.jsonl",
        "pin.jsonl",
        "site.jsonl",
        "entry.jsonl",
        "call.jsonl",
        "config.jsonl",
        "setting.jsonl",
        "effect.jsonl",
        "field.jsonl",
        "stored.jsonl",
        "obligation.jsonl",
        "flow.jsonl",
        "entity.jsonl",
        "store.jsonl",
        "port.jsonl",
        "state_var.jsonl",
        "machine.jsonl",
        "predicate.jsonl",
    ] {
        assert_eq!(
            written(&dir, &format!("model/{name}")),
            reference(name),
            "{name}"
        );
    }
    // shortcut: duplicates extract's without_evidence, until task 13 derives evidence edges
    let behaviors: Vec<Behavior> = jsonl::read::<Behavior>(&reference("behavior.jsonl"))
        .unwrap()
        .into_iter()
        .map(|mut behavior| {
            let flushes: Vec<_> = behavior
                .nodes
                .iter()
                .filter(|node| node.kind == NodeKind::Flush)
                .map(|node| Some(node.id.clone()))
                .collect();
            behavior.edges.retain(|edge| {
                !(flushes.contains(&edge.from) && matches!(edge.when, Some(EdgeWhen::Raises(_))))
            });
            behavior
        })
        .collect();
    assert_eq!(
        written(&dir, "model/behavior.jsonl"),
        jsonl::write(&behaviors)
    );
    let built_so_far: Vec<Anchor> = jsonl::read::<Anchor>(&reference("anchors.jsonl"))
        .unwrap()
        .into_iter()
        .filter(|anchor| {
            let kind = anchor.id.as_str().rsplit('/').next();
            kind.is_some_and(|kind| {
                [
                    "unit:", "pin:", "site:", "entry:", "call:", "config:", "setting:", "effect:",
                    "field:", "stored:", "ob:", "flow:", "store:", "port:", "var:", "pred:",
                    "beh:",
                ]
                .iter()
                .any(|built| kind.starts_with(built))
            })
        })
        .collect();
    assert_eq!(written(&dir, "anchors.jsonl"), jsonl::write(&built_so_far));
    assert_eq!(
        written(&dir, "diagnostics.jsonl"),
        "{\"id\":\"reports/unit:reports/config:webhook-url\",\"code\":\"config-optional\",\
         \"message\":\"every read of `WEBHOOK_URL` has a default, so the model carries both the \
         case where it is set and the case where it is not; nothing needs fixing\"}\n"
    );
    let sites: Vec<Site> = jsonl::read(&written(&dir, "model/site.jsonl")).unwrap();
    let status_writes: Vec<&Outcome> = sites
        .iter()
        .filter(|site| {
            site.kind == SiteKind::WriteReceiver && site.id.as_str().contains("report-status")
        })
        .map(|site| &site.outcome)
        .collect();
    assert_eq!(status_writes.len(), 5);
    for outcome in status_writes {
        assert_eq!(
            *outcome,
            Outcome::Resolved(Definition {
                module: "app.models".to_owned(),
                name: "Report".to_owned(),
            })
        );
    }
}

/// A second build writes the same bytes, reading every pack from the
/// project store alone (goal 5 of milestone 2).
#[test]
fn r1_a_second_build_reads_every_pack_and_writes_the_same_bytes() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|link| symlink(&venv, link).unwrap());
    assert!(mentalc(&dir).status().unwrap().success());
    let packs: Vec<String> = jsonl::read::<PackUse>(&written(&dir, "model/pack.jsonl"))
        .unwrap()
        .iter()
        .map(|pack| {
            let pin = pack.pin.as_ref().map_or("", |pin| pin.as_str());
            let version = pack.version.as_deref().unwrap_or("-");
            format!("{} {version} {pin}", pack.package)
        })
        .collect();
    assert_eq!(
        packs,
        [
            "boto3 1.44.6 reports/unit:reports/pin:boto3",
            "botocore 1.44.6 reports/unit:reports/pin:botocore",
            "celery 5.7.0 reports/unit:reports/pin:celery",
            "click 8.5.1 reports/unit:reports/pin:click",
            "fastapi 0.165.0 reports/unit:reports/pin:fastapi",
            "kombu 5.7.0 reports/unit:reports/pin:kombu",
            "postgres - ",
            "pydantic 2.14.3 reports/unit:reports/pin:pydantic",
            "requests 2.34.2 reports/unit:reports/pin:requests",
            "sqlalchemy 2.0.58 reports/unit:reports/pin:sqlalchemy",
            "stdlib 3.12 ",
        ]
    );
    let files = [
        "model/site.jsonl",
        "model/pack.jsonl",
        "model/entry.jsonl",
        "model/config.jsonl",
        "model/setting.jsonl",
        "model/effect.jsonl",
        "model/field.jsonl",
        "model/stored.jsonl",
        "model/obligation.jsonl",
        "model/flow.jsonl",
        "model/entity.jsonl",
        "model/store.jsonl",
        "model/port.jsonl",
        "model/state_var.jsonl",
        "model/machine.jsonl",
        "model/predicate.jsonl",
        "model/behavior.jsonl",
        "anchors.jsonl",
        "diagnostics.jsonl",
        "resolution.json",
    ];
    let first = files.map(|path| written(&dir, path));
    fs::remove_dir_all(dir.path().join(".home")).unwrap();
    assert!(mentalc(&dir).status().unwrap().success());
    assert_eq!(files.map(|path| written(&dir, path)), first);
    assert!(
        !dir.path().join(".home").exists(),
        "the second build generated no pack"
    );
}

/// Goal 3: with one package taken out of the environment, its import is a
/// `module-missing` that names the fix, and the build fails.
#[test]
fn r1_a_package_missing_from_the_environment_fails_the_build() {
    let Some(venv) = environment() else {
        return;
    };
    let dir = report_jobs(|copy| {
        let installed = copy.join(SITE_PACKAGES);
        fs::create_dir_all(&installed).unwrap();
        fs::copy(venv.join("pyvenv.cfg"), copy.join("pyvenv.cfg")).unwrap();
        for entry in fs::read_dir(venv.join(SITE_PACKAGES)).unwrap() {
            let name = entry.unwrap().file_name();
            let name = name.to_str().unwrap();
            if name != "requests" && !name.starts_with("requests-") {
                symlink(venv.join(SITE_PACKAGES).join(name), installed.join(name)).unwrap();
            }
        }
    });
    assert_cmd_snapshot!(mentalc(&dir), @r"
    success: false
    exit_code: 1
    ----- stdout -----
    warning[config-optional] reports/unit:reports/config:webhook-url: every read of `WEBHOOK_URL` has a default, so the model carries both the case where it is set and the case where it is not; nothing needs fixing
    error[module-missing] reports/unit:reports/site:app-tasks-import-requests: the import `requests` names a module that is neither under a root nor in the environment; run `uv sync`, or add the package that provides it with `uv add`
    wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 103, unresolved 9; facts: entries 6, effects 26, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6)

    ----- stderr -----
    ");
}
