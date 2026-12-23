//! Facts through the public API, against the fixtures' environment, where
//! `frame` 1.0 is pinned and installed: an app with routes, tasks, commands
//! and a `conf`, an `environ` and two functions. A declaration of `frame`
//! gives the rules; the facts are rendered one per line.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use mental_extract::{
    Declaration, DistRecord, Environment, Facts, Gated, Generated, Guards, LeftOut, PythonFile,
    RootCause, UsedPack, analyse, reached_packs, read_declaration,
};
use mental_model::{
    BuildUnit, Code, Delivery, Diagnostic, External, Id, Lines, Location, Operator, Origin, Pack,
    PackClass, Package, Pin, Python, PythonFrom, Rows, Source, jsonl,
};
use tempfile::TempDir;

const SITE_PACKAGES: &str = ".venv/lib/python3.12/site-packages";

const FRAME: &str = r#"package = "frame"
versions = ">=1"
closed = true

[[slot]]
symbol = "frame:App.route"
entry = "route"
handler = "decorated"
method = "POST"
path = "arg:0"

[[slot]]
symbol = "frame:Router.get"
entry = "route"
handler = "decorated"
method = "GET"
path = "arg:0"
router = "receiver"

[[slot]]
symbol = "frame:App.task"
entry = "task"
handler = "decorated"
name = "decorated"
bound = "kw:bound"
max_retries = "kw:retries"
retry_delay = { from = "kw:delay", unit = "s" }
delivery = "at-most-once"

[[slot]]
symbol = "frame:App.job"
entry = "task"
handler = "decorated"
delivery = "at-least-once"

[[type]]
symbol = "frame:App.task"
gives = "frame:Task"
to = "decorated"

[[type]]
symbol = "frame:App.task"
gives = "frame:Task"
to = "param:0"
when = { from = "kw:bound", equals = "True" }

[[effect]]
symbol = "frame:Task.delay"
effect = "send"
on = "receiver"
raises = ["frame:Error"]

[[effect]]
symbol = "frame:Task.retry"
effect = "send"
on = "receiver"

[[type]]
symbol = "frame:client"
gives = "@bucket-client"
to = "result"
when = { from = "arg:0", equals = "files" }

[[effect]]
symbol = "@bucket-client"
member = "put"
effect = "write"
on = "kw:Bucket"

[[store]]
symbol = "frame:store"
field = "frame:Column"
abstract_by = "__abstract__"
written_by = "kw:onupdate"
default_by = "kw:default"
key_by = "kw:primary_key"
unique_by = ["kw:unique"]
unique_raises = "frame:Error"
version_by = { attribute = "__mapper_args__", key = "version_id_col" }
version_raises = "frame:Error"

[[effect]]
symbol = "frame:Session.get"
effect = "read"
on = "arg:0"
rows = "one"
lock = "kw:with_for_update"

[[effect]]
symbol = "frame:Session.add"
effect = "write"
pending = true
on = "arg:0"
inserts = "arg:0"

[[effect]]
symbol = "frame:Session.commit"
effect = "flush"

[[effect]]
symbol = "frame:Query.all"
effect = "read"
on = "origin:arg:0"
filters = ["chain:filter", "chain:filter_by"]
rows = "many"
lock = "chain:with_for_update"

[[effect]]
symbol = "frame:Query.update"
effect = "write"
on = "origin:arg:0"
filters = ["chain:filter", "chain:filter_by"]
sets = "arg:0"

[[effect]]
symbol = "frame:post"
effect = "request"
on = "arg:0"
timeout = { from = "kw:timeout", unit = "s" }

[[effect]]
symbol = "frame:now"
effect = "clock"

[[type]]
symbol = "frame:App.route"
gives = "frame:Task"
to = "result"

[[slot]]
symbol = "frame:App.command"
entry = "command"
handler = "decorated"
name = "decorated:name"
group = "receiver"

[[slot]]
symbol = "frame:App.conf"
member = "schedule"
entry = "schedule"
each = "assigned"
name = "key"
runs = "item:task"
every = { from = "item:every", unit = "s" }

[[slot]]
symbol = "frame:App.conf"
member = "timers"
entry = "schedule"
each = "assigned"
name = "item:label"
runs = "item:task"
every = { from = "item:every", unit = "ms" }

[[setting]]
symbol = "frame:App.conf"
member = "acks"
value = "assigned"

[[setting]]
symbol = "frame:make"
name = "level"
value = "kw:level"

[[setting]]
symbol = "frame:make"
name = "isolation_level"
value = "kw:isolation_level"
means = "isolation"
raises = "frame:Error"

[[setting]]
symbol = "frame:App"
name = "isolation_level"
value = "kw:isolation_level"
means = "isolation"
raises = "frame:Error"

[[config]]
symbol = "frame:read"
access = "call"
name = "arg:0"
required = false

[[config]]
symbol = "frame:environ"
access = "subscript"
name = "key"
required = true
"#;

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The facts of `files` and the gate's problems, with [`FRAME`]'s pack.
fn analysed(files: &[(&str, &str)]) -> (Facts, Vec<Diagnostic>) {
    let (facts, gated) = analysed_with(files, FRAME, true, false);
    (facts, gated.problems)
}

/// The pins of the unit `unit` and the groups `uv sync` leaves out of it:
/// `frame` and `greet` are pinned, or, when `greet_left_out`, `greet` is
/// only in the group `dev`, which `uv sync` leaves out.
fn packages(unit: &Id, greet_left_out: bool) -> (Vec<Pin>, Vec<LeftOut>) {
    let pin = |name: &str| Pin {
        id: Id::parse(&format!("{unit}/pin:{name}")).expect("a pin ID"),
        package: name.to_owned(),
        version: "1.0".to_owned(),
        origin: Origin::Registry("https://pypi.org/simple".to_owned()),
        source: Source::Extractor,
    };
    if !greet_left_out {
        return (vec![pin("frame"), pin("greet")], Vec::new());
    }
    let left_out = LeftOut {
        unit: unit.clone(),
        pyproject: "pyproject.toml".to_owned(),
        groups: BTreeMap::from([("dev".to_owned(), BTreeSet::from(["greet".to_owned()]))]),
    };
    (vec![pin("frame")], vec![left_out])
}

/// The facts of `files` and what the gate finds, with the pack of
/// `declaration`: generated, when `checked`, else its rules as written.
/// `greet` is installed with no declaration, and pinned unless
/// `greet_left_out` (see [`packages`]).
/// The files are written to a project whose `.venv` links to the fixtures'
/// environment: ty finds a module by listing its folder, so it must be on
/// disk.
fn analysed_with(
    files: &[(&str, &str)],
    declaration: &str,
    checked: bool,
    greet_left_out: bool,
) -> (Facts, Gated) {
    let project = TempDir::new().expect("a temporary directory can be made");
    for (path, text) in files {
        let path = project.path().join(path);
        let folder = path.parent().expect("a file is in a folder");
        fs::create_dir_all(folder).expect("the project is writable");
        fs::write(path, text).expect("the project is writable");
    }
    symlink(dir().join(".venv"), project.path().join(".venv")).expect("the project is writable");
    let unit = BuildUnit {
        id: Id::parse("fx/unit:fx").expect("a unit ID"),
        dir: ".".to_owned(),
        roots: BTreeSet::from([".".to_owned()]),
        python: Some(Python {
            version: "3.12".to_owned(),
            from: PythonFrom::PythonVersionFile,
        }),
        requires_python: None,
        lock: None,
        environment: Some(".venv".to_owned()),
        source: Source::Extractor,
    };
    let (pins, left_out) = packages(&unit.id, greet_left_out);
    let read = |dist: &str| {
        fs::read_to_string(dir().join(SITE_PACKAGES).join(dist).join("RECORD"))
            .expect("the package is installed")
    };
    let (frame, greet) = (read("frame-1.0.dist-info"), read("greet-1.0.dist-info"));
    let records = [
        DistRecord {
            dist_info: "frame-1.0.dist-info",
            text: &frame,
        },
        DistRecord {
            dist_info: "greet-1.0.dist-info",
            text: &greet,
        },
    ];
    let environment = Environment {
        project_dir: project
            .path()
            .to_str()
            .expect("the temporary path is UTF-8"),
        records: &records,
    };
    let declared = read_declaration("frame.toml", declaration).expect("the declaration reads");
    let declarations = [Declaration {
        declared: &declared,
        generator: "g",
    }];
    let files: Vec<PythonFile> = files
        .iter()
        .map(|(path, text)| PythonFile { path, text })
        .collect();
    let analysis =
        analyse(&unit, &pins, &environment, &files, &declarations).expect("ty opens the project");
    let reached = reached_packs(&unit, &pins, &analysis.sites().sites, &declarations)
        .expect("the unit has its Python version");
    let generated: Vec<_> = analysis
        .generate_packs(&reached)
        .into_iter()
        .map(|generated| match generated {
            Ok(generated) => generated,
            Err(problems) => {
                assert!(!checked, "the declaration checks: {problems:?}");
                Generated {
                    pack: Pack {
                        id: Id::parse("frame").expect("a pack's ID"),
                        ecosystem: "python".to_owned(),
                        package: "frame".to_owned(),
                        version: Some("1.0".to_owned()),
                        generator: "g".to_owned(),
                        class: PackClass::Modelled,
                        closed: false,
                        source: Source::Extractor,
                    },
                    rules: declared.rules.clone(),
                }
            }
        })
        .collect();
    let record = Id::parse("fx/unit:fx/pack:frame").expect("a pack ID");
    let used: Vec<UsedPack> = generated
        .iter()
        .map(|pack| UsedPack {
            record: &record,
            pack,
        })
        .collect();
    let facts = analysis.facts(&used);
    let gated = analysis.gate(&facts, &pins, &reached, &left_out);
    (facts, gated)
}

/// The facts of `files` and their diagnostics, one per line, each fact
/// with the first line of its anchor.
fn facts(files: &[(&str, &str)]) -> Vec<String> {
    let (facts, diagnostics) = analysed(files);
    let anchored = |id: &Id| {
        let anchor = facts
            .anchors
            .iter()
            .find(|anchor| anchor.id == *id)
            .expect("every fact has an anchor");
        let first = anchor.quote.lines().next().expect("a quote has a line");
        format!(
            "  @{}:{} {}",
            anchor.path,
            <[u32; 2]>::from(anchor.lines)[0],
            first.trim()
        )
    };
    let records = [
        (
            jsonl::write(&facts.entries),
            facts
                .entries
                .iter()
                .map(|entry| &entry.id)
                .collect::<Vec<_>>(),
        ),
        (
            jsonl::write(&facts.settings),
            facts.settings.iter().map(|setting| &setting.id).collect(),
        ),
        (
            jsonl::write(&facts.configs),
            facts.configs.iter().map(|config| &config.id).collect(),
        ),
        (
            jsonl::write(&facts.calls),
            facts.calls.iter().map(|call| &call.id).collect(),
        ),
        (
            jsonl::write(&facts.effects),
            facts.effects.iter().map(|effect| &effect.id).collect(),
        ),
        (
            jsonl::write(&facts.fields),
            facts.fields.iter().map(|field| &field.id).collect(),
        ),
        (
            jsonl::write(&facts.stored),
            facts.stored.iter().map(|stored| &stored.id).collect(),
        ),
    ];
    let mut lines = Vec::new();
    for (text, ids) in &records {
        for (line, id) in text.lines().zip(ids) {
            lines.push(
                line.replace("fx/unit:fx/", "")
                    .replace(",\"source\":{\"pack\":{\"id\":\"pack:frame\"}}", ""),
            );
            lines.push(anchored(id));
        }
    }
    let ids: usize = records.iter().map(|(_, ids)| ids.len()).sum::<usize>()
        + facts.obligations.len()
        + facts.flows.len();
    assert_eq!(facts.anchors.len(), ids, "one anchor per fact");
    for diagnostic in diagnostics {
        lines.push(format!("{:?} {}", diagnostic.code, diagnostic.message));
    }
    lines
}

#[test]
fn slots_register_routes_tasks_commands_and_timers() {
    let app = r#"from frame import App

app = App()
app.conf.schedule = {
    "tick": {"task": "app.work", "every": 1.5},
    "lost": {"task": "app.nowhere", "every": 1},
    "slow": {"task": "app.work", "every": "never"},
    7: {"task": "app.work", "every": 1},
    **extra,
}
app.conf.other = {"x": {"task": "app.work", "every": 1}}
app.conf.schedule = "not a table"
app.conf.acks = True
app.conf.timers = {"t": {"task": "app.work", "every": 5}, "n": {"task": "app.work", "every": 7, "label": "named"}}


@app.route("/items")
def create():
    pass


@app.task(bound=True, retries=2, delay=0.5)
def work():
    pass


@app.task
def plain():
    pass


@app.task(retries=limit)
def guessed():
    pass


@app.route(PATH)
def nameless():
    pass


@app.command
def run():
    pass


@app.job
def queued():
    pass


@app.task(delay=later)
def late():
    pass


@app.conf
def odd():
    pass


@staticmethod
def undecorated_by_frame():
    pass
"#;
    let found = facts(&[("app.py", app)]);
    let timers = "  @app.py:14 app.conf.timers = {\"t\": {\"task\": \"app.work\", \"every\": 5}, \"n\": {\"task\": \"app.work\", \"every\": 7, \"label\": \"named\"}}";
    let expected = [
        r#"{"id":"entry:command-app-run","kind":{"command":{"handler":{"module":"app","name":"run"},"name":"run","group":"app"}},"site":"site:app-run-decorator-app-command"}"#,
        "  @app.py:42 @app.command",
        r#"{"id":"entry:route-app-create","kind":{"route":{"handler":{"module":"app","name":"create"},"method":"POST","path":"/items"}},"site":"site:app-create-decorator-app-route"}"#,
        "  @app.py:17 @app.route(\"/items\")",
        r#"{"id":"entry:schedule-app-work","kind":{"schedule":{"runs":{"entry":"entry:task-app-work"},"every":5}},"site":"site:app-write-receiver-app-conf-timers"}"#,
        timers,
        r#"{"id":"entry:schedule-named","kind":{"schedule":{"runs":{"entry":"entry:task-app-work"},"name":"named","every":7}},"site":"site:app-write-receiver-app-conf-timers"}"#,
        timers,
        r#"{"id":"entry:schedule-tick","kind":{"schedule":{"runs":{"entry":"entry:task-app-work"},"name":"tick","every":1500}},"site":"site:app-write-receiver-app-conf-schedule-0"}"#,
        "  @app.py:4 app.conf.schedule = {",
        r#"{"id":"entry:task-app-plain","kind":{"task":{"handler":{"module":"app","name":"plain"},"name":"app.plain"}},"site":"site:app-plain-decorator-app-task"}"#,
        "  @app.py:27 @app.task",
        r#"{"id":"entry:task-app-queued","kind":{"task":{"handler":{"module":"app","name":"queued"}}},"site":"site:app-queued-decorator-app-job"}"#,
        "  @app.py:47 @app.job",
        r#"{"id":"entry:task-app-work","kind":{"task":{"handler":{"module":"app","name":"work"},"name":"app.work","bound":true,"max_retries":2,"retry_delay":500}},"site":"site:app-work-decorator-app-task"}"#,
        "  @app.py:22 @app.task(bound=True, retries=2, delay=0.5)",
        r#"{"id":"setting:frame-acks","name":"acks","value":"True","site":"site:app-write-receiver-app-conf-acks","rule":"frame/rule:setting-frame-app-conf-acks"}"#,
        "  @app.py:13 app.conf.acks = True",
    ];
    assert_eq!(found, expected);
}

#[test]
fn test_r3_router_slots_register_routes_with_their_router() {
    let app = r#"from frame import Router

r = Router()


@r.get("/x")
def show():
    pass


@Router().get("/y")
def unnamed():
    pass
"#;
    assert_eq!(
        facts(&[("app.py", app)]),
        [
            r#"{"id":"entry:route-app-show","kind":{"route":{"handler":{"module":"app","name":"show"},"method":"GET","path":"/x","router":{"module":"app","name":"r"}}},"site":"site:app-show-decorator-r-get"}"#,
            "  @app.py:6 @r.get(\"/x\")",
            r#"{"id":"entry:route-app-unnamed","kind":{"route":{"handler":{"module":"app","name":"unnamed"},"method":"GET","path":"/y"}},"site":"site:app-unnamed-decorator-router-get"}"#,
            "  @app.py:11 @Router().get(\"/y\")",
        ]
    );
}

#[test]
fn test_r3_a_route_on_an_imported_router_names_its_definition() {
    let routes = "from frame import Router\n\nr = Router()\n";
    let api = "from app.routes import r\n\n\n@r.get(\"/x\")\ndef show():\n    pass\n";
    assert_eq!(
        facts(&[("app/routes.py", routes), ("app/api.py", api)]),
        [
            r#"{"id":"entry:route-app-api-show","kind":{"route":{"handler":{"module":"app.api","name":"show"},"method":"GET","path":"/x","router":{"module":"app.routes","name":"r"}}},"site":"site:app-api-show-decorator-r-get"}"#,
            "  @app/api.py:4 @r.get(\"/x\")",
        ]
    );
}

/// A router is named only by a name assigned once in its scope, as the
/// pack lookup names one: a parameter or an attribute is no definition of
/// the object.
#[test]
fn test_r3_a_router_that_is_a_parameter_or_an_attribute_is_left_out() {
    let app = r#"from frame import Router


def register(r: Router):
    @r.get("/p")
    def by_parameter():
        pass


class Holder:
    def __init__(self):
        self.router = Router()

        @self.router.get("/q")
        def by_attribute():
            pass
"#;
    assert_eq!(
        facts(&[("app.py", app)]),
        [
            r#"{"id":"entry:route-app-holder-init-by-attribute","kind":{"route":{"handler":{"module":"app","name":"Holder.__init__.by_attribute"},"method":"GET","path":"/q"}},"site":"site:app-holder-init-by-attribute-decorator-self-router-get"}"#,
            "  @app.py:14 @self.router.get(\"/q\")",
            r#"{"id":"entry:route-app-register-by-parameter","kind":{"route":{"handler":{"module":"app","name":"register.by_parameter"},"method":"GET","path":"/p"}},"site":"site:app-register-by-parameter-decorator-r-get"}"#,
            "  @app.py:5 @r.get(\"/p\")",
        ]
    );
}

#[test]
fn test_r3_a_router_a_library_defines_is_left_out() {
    let app = "from frame import default\n\n\n@default.get(\"/z\")\ndef show():\n    pass\n";
    assert_eq!(
        facts(&[("app.py", app)]),
        [
            r#"{"id":"entry:route-app-show","kind":{"route":{"handler":{"module":"app","name":"show"},"method":"GET","path":"/z"}},"site":"site:app-show-decorator-default-get"}"#,
            "  @app.py:4 @default.get(\"/z\")",
        ]
    );
}

#[test]
fn settings_are_kept_as_written_from_writes_and_arguments() {
    let app = r"from frame import App, make

app = App()
app.conf.acks = True
app.conf.unruled = 1
app.conf()
LEVEL = make(level=3 + 1)
NONE = make(other=1)
";
    let found = facts(&[("app.py", app)]);
    let expected = [
        r#"{"id":"setting:frame-acks","name":"acks","value":"True","site":"site:app-write-receiver-app-conf-acks","rule":"frame/rule:setting-frame-app-conf-acks"}"#,
        "  @app.py:4 app.conf.acks = True",
        r#"{"id":"setting:frame-level","name":"level","value":"3 + 1","site":"site:app-callee-make-0","rule":"frame/rule:setting-frame-make-level"}"#,
        "  @app.py:7 LEVEL = make(level=3 + 1)",
    ];
    assert_eq!(found, expected);
}

/// Which of two values an option ends with is for the run to say, not
/// the extractor: an option set twice gives no setting, and its sites stay
/// open.
#[test]
fn an_option_set_twice_gives_no_setting() {
    let app = "from frame import App, make\n\napp = App()\napp.conf.acks = True\napp.conf.acks = False\nmake(level=1)\nmake(level=2)\n";
    assert_eq!(facts(&[("app.py", app)]), Vec::<String>::new());
}

/// Each task entry takes its slot's delivery, which a late-ack setting of
/// the slot's pack decides for every task of that pack. A route has none,
/// and neither has a task defined twice, which is no entry.
#[test]
fn a_task_entry_takes_its_delivery_from_its_pack() {
    let work = Id::parse("fx/unit:fx/entry:task-app-work").unwrap();
    let queued = Id::parse("fx/unit:fx/entry:task-app-queued").unwrap();
    let built = |text: &str| late_acked(text).0.deliveries;
    assert_eq!(
        built(TASKS),
        BTreeMap::from([
            (work.clone(), (Delivery::AtMostOnce, None)),
            (queued.clone(), (Delivery::AtLeastOnce, None)),
        ])
    );
    let acks = Some(Id::parse("fx/unit:fx/setting:frame-acks").unwrap());
    assert_eq!(
        built(&format!("{TASKS}app.conf.acks = True\n")),
        BTreeMap::from([
            (work, (Delivery::AtLeastOnce, acks.clone())),
            (queued.clone(), (Delivery::AtLeastOnce, acks)),
        ])
    );
    assert_eq!(
        built(&format!("{TASKS}\n\n@app.task\ndef work():\n    pass\n")),
        BTreeMap::from([(queued, (Delivery::AtLeastOnce, None))])
    );
}

/// A late-ack setting set in more than one place, or to anything but a
/// literal `True` or `False`, gives no task of its pack a delivery, as
/// none is guessed, and fails the build with an error that names where it
/// is set and asks for one literal.
#[test]
fn an_unclear_late_ack_is_an_error_and_gives_no_delivery() {
    assert_eq!(
        late_acked(&format!("{TASKS}app.conf.acks = True\n")).1,
        Vec::<String>::new()
    );
    let (facts, repeated) = late_acked(&format!(
        "{TASKS}app.conf.acks = True\napp.conf.acks = False\n"
    ));
    assert_eq!(facts.deliveries, BTreeMap::new());
    assert_eq!(
        repeated,
        [
            "None Some(\"app.py:19\") Error LateAckRepeated `acks` is set in more than one place, \
             at `app.py:19` and `app.py:20`, so the model keeps none of them and no task of its \
             library has a delivery; set `acks` once, to `True` or `False`"
        ]
    );
    let (facts, unknown) = late_acked(&format!("{TASKS}ACKS = True\napp.conf.acks = ACKS\n"));
    assert_eq!(facts.deliveries, BTreeMap::new());
    assert_eq!(
        unknown,
        [
            "Some(\"fx/unit:fx/setting:frame-acks\") None Error LateAckUnknown `acks` is set to \
             `ACKS`, which is no literal `True` or `False`, so no task of its library has a \
             delivery; set `acks` once, to `True` or `False`"
        ]
    );
}

/// An app with two tasks, by `@app.task` and `@app.job`, and a route.
const TASKS: &str = "from frame import App\n\napp = App()\n\n\n@app.task\ndef work():\n    pass\n\n\n@app.job\ndef queued():\n    pass\n\n\n@app.route(\"/x\")\ndef page():\n    pass\n";

/// The facts of `app.py`, with [`FRAME`]'s pack whose `acks` is the
/// late-ack setting, and its problems, one per line: the record, the
/// place, the severity, the code and the message.
fn late_acked(app: &str) -> (Facts, Vec<String>) {
    let late_ack = FRAME.replace(
        "member = \"acks\"\nvalue = \"assigned\"\n",
        "member = \"acks\"\nvalue = \"assigned\"\nmeans = \"late-ack\"\n",
    );
    assert_ne!(late_ack, FRAME, "the declaration of `frame` sets `acks`");
    let (facts, gated) = analysed_with(&[("app.py", app)], &late_ack, true, false);
    let problems = gated
        .problems
        .iter()
        .map(|problem| {
            let at = problem
                .at
                .as_ref()
                .map(|at| format!("{}:{}", at.path, <[u32; 2]>::from(at.lines)[0]));
            format!(
                "{:?} {at:?} {:?} {:?} {}",
                problem.id.as_ref().map(ToString::to_string),
                problem.code.severity(),
                problem.code,
                problem.message
            )
        })
        .collect();
    (facts, problems)
}

/// No entry point reaches the reads, so `URL`, read with a default, is a
/// record and no `config-optional`.
#[test]
fn configuration_reads_are_one_record_per_name() {
    let app = r#"import frame
from frame import App, environ, make, read

URL = read("URL", "http://localhost")
HOME = environ["HOME"]
AGAIN = read("HOME")
DYNAMIC = read(URL)
environ["SET"] = "x"
first = [1][0]
frame.environ["DEEP"]
make(level=1)
App().conf["x"]
read["X"]
environ[URL]
read("_1")
"#;
    let found = facts(&[("app.py", app)]);
    let expected = [
        r#"{"id":"setting:frame-level","name":"level","value":"1","site":"site:app-callee-make","rule":"frame/rule:setting-frame-make-level"}"#,
        "  @app.py:11 make(level=1)",
        r#"{"id":"config:deep","name":"DEEP","required":true}"#,
        "  @app.py:10 frame.environ[\"DEEP\"]",
        r#"{"id":"config:home","name":"HOME","required":true,"sites":["site:app-callee-read-1"]}"#,
        "  @app.py:5 HOME = environ[\"HOME\"]",
        r#"{"id":"config:url","name":"URL","required":false,"sites":["site:app-callee-read-0"]}"#,
        "  @app.py:4 URL = read(\"URL\", \"http://localhost\")",
    ];
    assert_eq!(found, expected);
}

#[test]
fn a_call_of_a_repository_function_is_an_edge_and_of_a_class_none() {
    let lib = "def helper():\n    pass\n\n\nclass Thing:\n    def run(self):\n        helper()\n        helper()\n";
    let app = r#"from lib import Thing, helper

helper()


def main():
    helper()
    thing = Thing()
    thing.run()
    print("done")


def later(value=helper()) -> helper():
    pass


class Made(helper()):
    pass
"#;
    let found = facts(&[("app.py", app), ("lib.py", lib)]);
    let expected = [
        r#"{"id":"call:app-main-to-lib-helper","from":{"module":"app","name":"main"},"to":{"module":"lib","name":"helper"},"sites":["site:app-main-callee-helper"],"source":"extractor"}"#,
        "  @app.py:7 helper()",
        r#"{"id":"call:app-main-to-lib-thing-run","from":{"module":"app","name":"main"},"to":{"module":"lib","name":"Thing.run"},"sites":["site:app-main-callee-thing-run"],"source":"extractor"}"#,
        "  @app.py:9 thing.run()",
        r#"{"id":"call:app-to-lib-helper","from":{"module":"app"},"to":{"module":"lib","name":"helper"},"sites":["site:app-callee-helper","site:app-later-callee-helper-0","site:app-later-callee-helper-1","site:app-made-callee-helper"],"source":"extractor"}"#,
        "  @app.py:3 helper()",
        r#"{"id":"call:lib-thing-run-to-lib-helper","from":{"module":"lib","name":"Thing.run"},"to":{"module":"lib","name":"helper"},"sites":["site:lib-thing-run-callee-helper-0","site:lib-thing-run-callee-helper-1"],"source":"extractor"}"#,
        "  @lib.py:7 helper()",
    ];
    assert_eq!(found, expected);
}

/// An app that stores items, sends tasks and calls out, for its effects
/// and fields.
const STORE_APP: &str = r#"import frame
from frame import App, Column, Session, client, environ, now, post, read, store

app = App()
files = client("files")
other = client("other")
BUCKET = environ["BUCKET"]
HOOK = read("HOOK")
Base = store()
Other = client("files")


class Plain:
    pass


class Status:
    NEW = "NEW"
    DONE = "DONE"


class Item(Base):
    state = Column(str)
    stamp = Column(str, onupdate=now)
    note = Column(str)
    key = Column(str)
    label: str = Column(str)
    NAME = "item"
    made = Plain()
    when = now()

    def __init__(self, state, other: "Item"):
        local = 1
        self.state = state
        other.state = "copied"


class Special(Item):
    flag = Column(str)


class Oops(Exception):
    pass


class Weird(Other):
    pass


@app.task(bound=True)
def work(self, item_id):
    s = Session()
    item: Item = s.get(Item, item_id)
    if item.state == Status.NEW:
        item.state = Status.DONE if now() else "late"
        item.note = f"{item_id}"
    s.add(item)
    s.commit()
    files.put(Bucket=BUCKET)
    other.put(Bucket=BUCKET)
    post(HOOK, timeout=2.5)
    post("http://x")
    work.delay(1)
    self.retry()
    stale = s.query(Item).filter(Item.stamp < now()).filter_by(key="k").all()
    s.get(Plain, 1)
    for _ in stale:
        pass
    missing()
    item.extra = 1
    files.put()
    post(frame.environ)
    item.note = frame.environ
    item.state.other()
    frame.missing()
    item.label = "x"


def export():
    files = client("files")
    files.put(Bucket=BUCKET)
    with backup() as files:
        files.put(Bucket=BUCKET)


def send(files):
    files.put(Bucket=BUCKET)


@app.task
def plain(self):
    self.retry()


@app.task
def again():
    pass


again = None
again.delay()
"#;

/// The lines of [`facts`] but those of entry points and configuration
/// reads, with their anchors.
fn effects_and_fields(files: &[(&str, &str)]) -> Vec<String> {
    let mut found = Vec::new();
    let mut anchor_of_skipped = false;
    for line in facts(files) {
        let skipped = line.starts_with("{\"id\":\"entry:") || line.starts_with("{\"id\":\"config:");
        let skip = skipped || (anchor_of_skipped && line.starts_with("  @"));
        anchor_of_skipped = skipped;
        if !skip {
            found.push(line);
        }
    }
    found
}

#[test]
fn effects_are_found_through_rules_and_the_types_rules_give() {
    let lib = "def check(value):\n    if value:\n        return 1\n";
    let found = effects_and_fields(&[("app.py", STORE_APP), ("lib.py", lib)]);
    let expected = [
        r#"{"id":"effect:app-item-callee-now","site":"site:app-item-callee-now","in":{"module":"app","name":"Item"},"kind":"clock"}"#,
        "  @app.py:30 when = now()",
        r#"{"id":"effect:app-item-init-write-receiver-other-state","site":"site:app-item-init-write-receiver-other-state","in":{"module":"app","name":"Item.__init__"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"},"field":"state"}},"values":[{"literal":"\"copied\""}]}"#,
        "  @app.py:35 other.state = \"copied\"",
        r#"{"id":"effect:app-work-callee-files-put-0","site":"site:app-work-callee-files-put-0","in":{"module":"app","name":"work"},"kind":"write","on":{"config":"config:bucket"},"source":{"pack":{"id":"pack:frame","unchecked":true}}}"#,
        "  @app.py:59 files.put(Bucket=BUCKET)",
        r#"{"id":"effect:app-work-callee-files-put-1","site":"site:app-work-callee-files-put-1","in":{"module":"app","name":"work"},"kind":"write","source":{"pack":{"id":"pack:frame","unchecked":true}}}"#,
        "  @app.py:71 files.put()",
        r#"{"id":"effect:app-work-callee-now-0","site":"site:app-work-callee-now-0","in":{"module":"app","name":"work"},"kind":"clock"}"#,
        "  @app.py:55 item.state = Status.DONE if now() else \"late\"",
        r#"{"id":"effect:app-work-callee-now-1","site":"site:app-work-callee-now-1","in":{"module":"app","name":"work"},"kind":"clock"}"#,
        "  @app.py:65 stale = s.query(Item).filter(Item.stamp < now()).filter_by(key=\"k\").all()",
        r#"{"id":"effect:app-work-callee-post-0","site":"site:app-work-callee-post-0","in":{"module":"app","name":"work"},"kind":"request","on":{"config":"config:hook"},"timeout":2500}"#,
        "  @app.py:61 post(HOOK, timeout=2.5)",
        r#"{"id":"effect:app-work-callee-post-1","site":"site:app-work-callee-post-1","in":{"module":"app","name":"work"},"kind":"request","on":{"named":"http://x"}}"#,
        "  @app.py:62 post(\"http://x\")",
        r#"{"id":"effect:app-work-callee-post-2","site":"site:app-work-callee-post-2","in":{"module":"app","name":"work"},"kind":"request"}"#,
        "  @app.py:72 post(frame.environ)",
        r#"{"id":"effect:app-work-callee-s-add","site":"site:app-work-callee-s-add","in":{"module":"app","name":"work"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"}}}}"#,
        "  @app.py:57 s.add(item)",
        r#"{"id":"effect:app-work-callee-s-commit","site":"site:app-work-callee-s-commit","in":{"module":"app","name":"work"},"kind":"flush"}"#,
        "  @app.py:58 s.commit()",
        r#"{"id":"effect:app-work-callee-s-get-0","site":"site:app-work-callee-s-get-0","in":{"module":"app","name":"work"},"kind":"read","on":{"store":{"class":{"module":"app","name":"Item"}}},"rows":"one"}"#,
        "  @app.py:53 item: Item = s.get(Item, item_id)",
        r#"{"id":"effect:app-work-callee-s-get-1","site":"site:app-work-callee-s-get-1","in":{"module":"app","name":"work"},"kind":"read","rows":"one"}"#,
        "  @app.py:66 s.get(Plain, 1)",
        r#"{"id":"effect:app-work-callee-s-query-filter-filter-by-all","site":"site:app-work-callee-s-query-filter-filter-by-all","in":{"module":"app","name":"work"},"kind":"read","on":{"store":{"class":{"module":"app","name":"Item"}}},"filters":[{"text":"Item.stamp < now()","compares":{"store":{"class":{"module":"app","name":"Item"},"field":"stamp"},"op":"lt"}},{"text":"key=\"k\"","compares":{"store":{"class":{"module":"app","name":"Item"},"field":"key"},"op":"eq","values":[{"literal":"\"k\""}]}}],"rows":"many"}"#,
        "  @app.py:65 stale = s.query(Item).filter(Item.stamp < now()).filter_by(key=\"k\").all()",
        r#"{"id":"effect:app-work-callee-self-retry","site":"site:app-work-callee-self-retry","in":{"module":"app","name":"work"},"kind":"send","on":{"entry":"entry:task-app-work"}}"#,
        "  @app.py:64 self.retry()",
        r#"{"id":"effect:app-work-callee-work-delay","site":"site:app-work-callee-work-delay","in":{"module":"app","name":"work"},"kind":"send","on":{"entry":"entry:task-app-work"},"raises":[{"package":{"pin":"pin:frame"},"module":"frame","name":"Error"}]}"#,
        "  @app.py:63 work.delay(1)",
        r#"{"id":"effect:app-work-write-receiver-item-label","site":"site:app-work-write-receiver-item-label","in":{"module":"app","name":"work"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"},"field":"label"}},"values":[{"literal":"\"x\""}]}"#,
        "  @app.py:76 item.label = \"x\"",
        r#"{"id":"effect:app-work-write-receiver-item-note-0","site":"site:app-work-write-receiver-item-note-0","in":{"module":"app","name":"work"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"},"field":"note"}}}"#,
        "  @app.py:56 item.note = f\"{item_id}\"",
        r#"{"id":"effect:app-work-write-receiver-item-note-1","site":"site:app-work-write-receiver-item-note-1","in":{"module":"app","name":"work"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"},"field":"note"}}}"#,
        "  @app.py:73 item.note = frame.environ",
        r#"{"id":"effect:app-work-write-receiver-item-state","site":"site:app-work-write-receiver-item-state","in":{"module":"app","name":"work"},"kind":"write","pending":true,"on":{"store":{"class":{"module":"app","name":"Item"},"field":"state"}},"values":[{"member":{"module":"app","name":"Status.DONE"}},{"literal":"\"late\""}]}"#,
        "  @app.py:55 item.state = Status.DONE if now() else \"late\"",
        r#"{"id":"field:app-item-stamp","owner":{"module":"app","name":"Item"},"name":"stamp","tests":["effect:app-work-callee-s-query-filter-filter-by-all"],"implicit":"frame/rule:store-frame-store"}"#,
        "  @app.py:24 stamp = Column(str, onupdate=now)",
        r#"{"id":"field:app-item-state","owner":{"module":"app","name":"Item"},"name":"state","tests":["ob:app-work-condition-item-state-status-new"],"writes":["effect:app-item-init-write-receiver-other-state","effect:app-work-write-receiver-item-state"]}"#,
        "  @app.py:23 state = Column(str)",
        r#"{"id":"stored:app-item","class":{"module":"app","name":"Item"},"rule":"frame/rule:store-frame-store"}"#,
        "  @app.py:22 class Item(Base):",
        r#"{"id":"stored:app-special","class":{"module":"app","name":"Special"},"rule":"frame/rule:store-frame-store"}"#,
        "  @app.py:38 class Special(Item):",
        "ConfigOptional every read of `HOOK` has a default, so the model carries both the case where it is set and the case where it is not; nothing needs fixing",
    ];
    assert_eq!(found, expected);
}

/// An exception a rule names that no package defines, as the check of a
/// declaration would refuse, is no exception of the effect's.
#[test]
fn an_exception_no_package_defines_is_left_out() {
    let declaration = "package = \"frame\"\nversions = \">=1\"\nclosed = true\n\
         [[effect]]\nsymbol = \"frame:now\"\neffect = \"clock\"\nraises = [\"app:Oops\"]\n";
    let app = "from frame import now\n\n\nclass Oops(Exception):\n    pass\n\n\nnow()\n";
    let (facts, _) = analysed_with(&[("app.py", app)], declaration, false, false);
    let effects: Vec<String> = jsonl::write(&facts.effects)
        .lines()
        .map(str::to_owned)
        .collect();
    assert_eq!(
        effects,
        [
            r#"{"id":"fx/unit:fx/effect:app-callee-now","site":"fx/unit:fx/site:app-callee-now","in":{"module":"app"},"kind":"clock","source":{"pack":{"id":"fx/unit:fx/pack:frame"}}}"#
        ]
    );
}

/// The gate reports what an entry point reaches, one diagnostic per root
/// cause, and leaves what follows a missing module to its own error.
#[test]
fn the_gate_reports_each_root_cause_an_entry_point_reaches() {
    let app = r#"import greet
import gone
from frame import App, nothing

app = App()


@app.route("/r")
def handle(thing):
    greet.hello()
    thing.go()
    thing.stop()
    gone.call()
    helper()


def helper():
    undefined()


def unused(other):
    other.never()
"#;
    let (_, mut gated) = analysed_with(&[("app.py", app)], FRAME, true, false);
    gated.causes.sort_by(RootCause::order);
    let line = |diagnostic: &Diagnostic| {
        let message = diagnostic.message.replace("fx/unit:fx/", "");
        format!("{:?} {message}", diagnostic.code)
    };
    let problems: Vec<String> = gated.problems.iter().map(line).collect();
    assert_eq!(
        problems,
        [
            "ModuleMissing the import `gone` names a module that is neither under a root nor in \
             the environment; run `uv sync`, or add the package that provides it with `uv add`"
        ]
    );
    let gaps: Vec<String> = gated
        .causes
        .iter()
        .map(|gap| line(&gap.diagnostic))
        .collect();
    let route = "it can affect the entry points `entry:route-app-handle`";
    assert_eq!(
        gaps,
        [
            format!(
                "PackMissing `greet` has no declaration in mentalc, so the 2 sites an entry point \
                 can reach in it are unknown (callee 1, import 1); {route}; add a declaration for \
                 `greet` to mentalc, or declare it inert"
            ),
            format!(
                "SiteUnresolved the type checker cannot follow `app:handle.thing` (no type) at \
                 `site:app-handle-callee-thing-go`, `site:app-handle-callee-thing-stop`; {route}; \
                 annotate it with its type, or give it one by a rule in the declaration of the \
                 library it comes from"
            ),
            format!(
                "SiteUnresolved the site has no target (not found) at \
                 `site:app-helper-callee-undefined`; {route}; check that it names something the \
                 code or the environment defines"
            ),
            format!(
                "SiteUnresolved the site has no target (not found) at \
                 `site:app-import-frame-nothing`; {route}; check that it names something the \
                 code or the environment defines"
            ),
        ]
    );
}

/// `greet` installed, as by `uv sync --group dev`, but not pinned, since
/// `dev` is no default group: ty finds its targets, which are `not_found`,
/// and their fix adds the group where both uv and mentalc read it.
#[test]
fn a_site_in_a_package_a_left_out_group_installed_names_the_group() {
    let app = r#"import greet
from frame import App

app = App()


@app.route("/r")
def handle():
    greet.hello()
"#;
    let (_, gated) = analysed_with(&[("app.py", app)], FRAME, true, true);
    let gaps: Vec<String> = gated
        .causes
        .iter()
        .map(|gap| format!("{:?} {}", gap.diagnostic.code, gap.diagnostic.message))
        .collect();
    assert_eq!(
        gaps,
        [
            "SiteUnresolved the target is in `greet`, installed but not pinned, as only a group \
             that `uv sync` leaves out has it (not found) at `fx/unit:fx/site:app-import-greet`, \
             `fx/unit:fx/site:app-handle-callee-greet-hello`; it can affect the entry points \
             `fx/unit:fx/entry:route-app-handle`; add `dev` to `[tool.uv] default-groups` in \
             `pyproject.toml`, which is `[\"dev\"]` when it is not set, then run `uv sync`, or \
             add the package to the project's dependencies with `uv add` if the code needs it \
             when it runs"
        ]
    );
}

/// Stored classes for inserts: `Item` with column defaults, unique fields
/// and the library's constructor, `Made` with its own, `Helped`, whose
/// own assigns through a helper, and `Logged` and `Child`, which inherit
/// one.
const INSERT_MODELS: &str = r#"from frame import Column, now, store

Base = store()


class Status:
    NEW = "NEW"
    DONE = "DONE"


class Item(Base):
    id = Column(str, primary_key=True)
    key = Column(str, unique=True)
    other = Column(str, unique=False)
    state = Column(str, default=Status.NEW)
    note = Column(str, default="none")
    stamp = Column(str, default=now)


class Made(Base):
    id = Column(str, primary_key=True)
    state = Column(str, default=Status.NEW)

    def __init__(self, ident, state, extra=None):
        self.id = ident
        self.state = state
        if extra:
            self.state = extra


class Helped(Base):
    state = Column(str)

    def __init__(self, state):
        self.put(state)

    def put(self, state):
        self.state = state


class Stamped:
    def __init__(self, **values):
        self.state = Status.DONE


class Logged(Stamped, Base):
    state = Column(str, default=Status.NEW)


class Child(Made):
    note = Column(str)
"#;

/// Each effect of `app`, beside `models`, that names a call of `s.add`,
/// with its `insert` as JSON, or `none`.
fn inserts(models: &str, app: &str) -> Vec<String> {
    inserts_by(FRAME, models, app)
}

/// As [`inserts`], with the pack of `declaration`.
fn inserts_by(declaration: &str, models: &str, app: &str) -> Vec<String> {
    let files = [("models.py", models), ("app.py", app)];
    let (facts, _) = analysed_with(&files, declaration, true, false);
    facts
        .effects
        .iter()
        .filter(|effect| effect.id.as_str().contains("-callee-s-add"))
        .map(|effect| {
            let insert = effect.insert.as_ref().map_or("none".to_owned(), |insert| {
                jsonl::write(std::slice::from_ref(insert))
                    .trim_end()
                    .replace("fx/unit:fx/", "")
            });
            format!("{} {insert}", effect.id.as_str().replace("fx/unit:fx/", ""))
        })
        .collect()
}

/// The head of an app that adds rows of [`INSERT_MODELS`].
const INSERT_APP: &str = "from frame import Session\nfrom models import Child, Helped, Item, Logged, Made, Status\n\ns = Session()\n";

#[test]
fn a_keyword_argument_gives_its_field_a_value() {
    let app = format!(
        "{INSERT_APP}\n\ndef create(ident):\n    item = Item(id=ident, state=Status.DONE, note=\"x\")\n    s.add(item)\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item","values":[{"field":"note","value":{"literal":"\"x\""}},{"field":"state","value":{"member":{"module":"models","name":"Status.DONE"}}}]}"#
        ]
    );
}

/// `Made`'s constructor assigns `ident` to `id` and `state` to `state` at
/// its top level; `state`, assigned again under `if`, maps to nothing.
#[test]
fn an_argument_by_position_follows_the_constructors_map() {
    let app = format!(
        "{INSERT_APP}\n\ndef create():\n    s.add(Made(\"a\", Status.DONE))\n\n\ndef named():\n    s.add(Made(\"b\", state=Status.DONE))\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-made","values":[{"field":"id","value":{"literal":"\"a\""}}]}"#,
            r#"effect:app-named-callee-s-add {"site":"site:app-named-callee-made","values":[{"field":"id","value":{"literal":"\"b\""}}]}"#,
        ]
    );
}

/// The library gives a field the call leaves out its column default; a
/// default that is no member or literal, as `now`, gives no value, and a
/// call that may pass any field, by position or by `**`, takes no default.
#[test]
fn a_field_the_call_leaves_out_takes_its_column_default() {
    let app = format!(
        "{INSERT_APP}\n\ndef create():\n    s.add(Item(id=\"a\"))\n\n\ndef spread(values):\n    s.add(Item(id=\"b\", **values))\n\n\ndef positional():\n    s.add(Item(\"c\", note=\"x\"))\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item","values":[{"field":"id","value":{"literal":"\"a\""}},{"field":"note","value":{"literal":"\"none\""},"default":true},{"field":"state","value":{"member":{"module":"models","name":"Status.NEW"}},"default":true}]}"#,
            r#"effect:app-positional-callee-s-add {"site":"site:app-positional-callee-item","values":[{"field":"note","value":{"literal":"\"x\""}}]}"#,
            r#"effect:app-spread-callee-s-add {"site":"site:app-spread-callee-item","values":[{"field":"id","value":{"literal":"\"b\""}}]}"#,
        ]
    );
}

/// The review's second focus: a variable leaves its field with no value,
/// and the insert is still the way into a row.
#[test]
fn a_variable_argument_gives_no_value() {
    let app = format!(
        "{INSERT_APP}\n\ndef create(initial, text):\n    s.add(Item(state=initial, note=text))\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item"}"#]
    );
}

#[test]
fn a_constructor_that_assigns_through_a_helper_gives_no_map() {
    let app = format!("{INSERT_APP}\n\ndef create():\n    s.add(Helped(Status.NEW))\n");
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-helped"}"#]
    );
}

/// `Stamped`'s constructor sets `state` whatever the call says, so a call
/// of a class that inherits a constructor of the repository's own gives
/// no value, by keyword or by default.
#[test]
fn an_inherited_constructor_gives_no_values() {
    let app = format!(
        "{INSERT_APP}\n\ndef create():\n    s.add(Logged(state=Status.NEW))\n\n\ndef child():\n    s.add(Child(\"a\", Status.DONE, note=\"x\"))\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-child-callee-s-add {"site":"site:app-child-callee-child"}"#,
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-logged"}"#,
        ]
    );
}

/// A base that is no class of the repository, a class with no
/// constructor, or one met twice, gives no constructor to inherit.
#[test]
fn bases_with_no_constructor_leave_the_library_constructor() {
    let models = r"from frame import Column, Session, store

Base = store()


class Mixin:
    pass


class Left(Mixin):
    pass


class Right(Mixin):
    pass


class Both(Left, Right, Base):
    note = Column(str)


class Outside(Session, Base):
    note = Column(str)


class Grand(Both):
    other = Column(str)
";
    let app = "from frame import Session\nfrom models import Both, Grand, Outside\n\ns = Session()\n\n\ndef create():\n    s.add(Both(note=\"a\"))\n    s.add(Outside(note=\"b\"))\n    s.add(Grand(other=\"c\"))\n";
    assert_eq!(
        inserts(models, app),
        [
            r#"effect:app-create-callee-s-add-0 {"site":"site:app-create-callee-both","values":[{"field":"note","value":{"literal":"\"a\""}}]}"#,
            r#"effect:app-create-callee-s-add-1 {"site":"site:app-create-callee-outside","values":[{"field":"note","value":{"literal":"\"b\""}}]}"#,
            r#"effect:app-create-callee-s-add-2 {"site":"site:app-create-callee-grand","values":[{"field":"other","value":{"literal":"\"c\""}}]}"#,
        ]
    );
}

/// No argument, a name bound to what is no call, and a call of a class
/// the repository does not define give no insert.
#[test]
fn an_argument_that_builds_no_stored_class_gives_no_insert() {
    let app = format!(
        "{INSERT_APP}\n\ndef create():\n    s.add()\n    status = Status.NEW\n    s.add(status)\n    s.add(Session())\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            "effect:app-create-callee-s-add-0 none",
            "effect:app-create-callee-s-add-1 none",
            "effect:app-create-callee-s-add-2 none",
        ]
    );
}

/// A keyword that names no stored field, and a value that may be either
/// of two, give no value.
#[test]
fn a_keyword_that_names_no_single_value_of_a_field_gives_none() {
    let app = format!(
        "{INSERT_APP}\n\ndef create(flag):\n    s.add(Item(id=\"a\", extra=\"x\", state=Status.NEW if flag else Status.DONE))\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item","values":[{"field":"id","value":{"literal":"\"a\""}},{"field":"note","value":{"literal":"\"none\""},"default":true}]}"#
        ]
    );
}

/// A constructor with no parameter for the object maps nothing; one maps
/// only a parameter its top level assigns as it is to a stored field, and
/// a variable or `**` argument gives nothing.
#[test]
fn a_constructor_maps_only_parameters_assigned_to_stored_fields() {
    let models = r"from frame import Column, store

Base = store()


class Loose(Base):
    id = Column(str, primary_key=True)

    def __init__(*values):
        pass


class Labelled(Base):
    id = Column(str, primary_key=True)
    state = Column(str)

    def __init__(self, ident, label, state):
        self.id = ident
        self.label = label
        self.state = state.upper()
";
    let app = "from frame import Session\nfrom models import Labelled, Loose\n\ns = Session()\n\n\ndef create(ident, more):\n    s.add(Loose(\"a\"))\n    s.add(Labelled(ident, \"x\", state=\"y\"))\n    s.add(Labelled(\"b\", \"x\", \"y\", **more))\n";
    assert_eq!(
        inserts(models, app),
        [
            r#"effect:app-create-callee-s-add-0 {"site":"site:app-create-callee-loose"}"#,
            r#"effect:app-create-callee-s-add-1 {"site":"site:app-create-callee-labelled-0"}"#,
            r#"effect:app-create-callee-s-add-2 {"site":"site:app-create-callee-labelled-1","values":[{"field":"id","value":{"literal":"\"b\""}}]}"#,
        ]
    );
}

/// A constructor maps only what it assigns to a field of the object itself
/// from a parameter: `other.state = state` writes another object, and
/// `self.id = made` assigns a local.
#[test]
fn a_constructor_maps_no_assignment_to_another_object_or_of_a_local() {
    let models = r"from frame import Column, store

Base = store()


class Copied(Base):
    id = Column(str, primary_key=True)
    state = Column(str)

    def __init__(self, ident, state, other):
        made = ident
        self.id = made
        other.state = state
";
    let app = "from frame import Session\nfrom models import Copied\n\ns = Session()\n\n\ndef create(other):\n    s.add(Copied(\"a\", \"b\", other))\n";
    assert_eq!(
        inserts(models, app),
        [r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-copied"}"#]
    );
}

/// A `default_by` that selects no expression of the field call, as
/// `receiver` gives `frame` in `frame.Column(…)`, gives no default.
#[test]
fn a_default_by_that_selects_no_expression_gives_no_default() {
    let models = "import frame\nfrom frame import Column, store\n\nBase = store()\n\n\nclass Item(Base):\n    id = Column(str, primary_key=True)\n    state = frame.Column(str, default=\"NEW\")\n";
    let app = "from frame import Session\nfrom models import Item\n\ns = Session()\n\n\ndef create():\n    s.add(Item(id=\"a\"))\n";
    let declaration = FRAME.replace("default_by = \"kw:default\"", "default_by = \"receiver\"");
    assert_eq!(
        inserts_by(&declaration, models, app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item","values":[{"field":"id","value":{"literal":"\"a\""}}]}"#
        ]
    );
}

#[test]
fn a_stored_class_built_in_the_argument_is_an_insert() {
    let app = format!(
        "{INSERT_APP}\n\ndef create():\n    s.add(Item(state=Status.DONE, note=\"x\"))\n\n\ndef other(item):\n    s.add(item)\n    s.add(Status())\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        [
            r#"effect:app-create-callee-s-add {"site":"site:app-create-callee-item","values":[{"field":"note","value":{"literal":"\"x\""}},{"field":"state","value":{"member":{"module":"models","name":"Status.DONE"}}}]}"#,
            "effect:app-other-callee-s-add-0 none",
            "effect:app-other-callee-s-add-1 none",
        ]
    );
}

#[test]
fn a_name_bound_twice_gives_no_insert() {
    let app = format!(
        "{INSERT_APP}\n\ndef create(flag):\n    item = Item(note=\"x\")\n    if flag:\n        item = Item(note=\"y\")\n    s.add(item)\n"
    );
    assert_eq!(
        inserts(INSERT_MODELS, &app),
        ["effect:app-create-callee-s-add none"]
    );
}

/// Each `stored` fact of `files`, with its anchor.
fn stored(files: &[(&str, &str)]) -> Vec<String> {
    facts(files)
        .chunks(2)
        .filter(|fact| fact[0].starts_with("{\"id\":\"stored:"))
        .flat_map(|fact| fact.iter().cloned())
        .collect()
}

#[test]
fn test_r3_a_primary_key_and_a_unique_column_are_unique_fields() {
    assert_eq!(
        stored(&[("models.py", INSERT_MODELS)]),
        [
            r#"{"id":"stored:models-child","class":{"module":"models","name":"Child"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:50 class Child(Made):",
            r#"{"id":"stored:models-helped","class":{"module":"models","name":"Helped"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:31 class Helped(Base):",
            r#"{"id":"stored:models-item","class":{"module":"models","name":"Item"},"unique":["id","key"],"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:11 class Item(Base):",
            r#"{"id":"stored:models-logged","class":{"module":"models","name":"Logged"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:46 class Logged(Stamped, Base):",
            r#"{"id":"stored:models-made","class":{"module":"models","name":"Made"},"unique":["id"],"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:20 class Made(Base):",
        ]
    );
}

/// A class that sets `__abstract__` to `True` maps no table, so it is no
/// stored class, and its subclasses are; one set otherwise, or twice, is
/// stored.
#[test]
fn test_r3_an_abstract_class_is_no_stored_class() {
    let models = r"from frame import Column, store

Base = store()


class Audited(Base):
    __abstract__ = True
    created = Column(str)


class Report(Audited):
    id = Column(str, primary_key=True)


class Plain(Base):
    __abstract__ = False


class Twice(Base):
    __abstract__ = True
    __abstract__ = True
";
    assert_eq!(
        stored(&[("models.py", models)]),
        [
            r#"{"id":"stored:models-plain","class":{"module":"models","name":"Plain"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:15 class Plain(Base):",
            r#"{"id":"stored:models-report","class":{"module":"models","name":"Report"},"unique":["id"],"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:11 class Report(Audited):",
            r#"{"id":"stored:models-twice","class":{"module":"models","name":"Twice"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:19 class Twice(Base):",
        ]
    );
}

/// A primary key of one column makes it unique; one over two columns
/// makes neither unique alone, as a user is in many groups.
#[test]
fn test_r3_a_primary_key_over_two_columns_makes_neither_unique() {
    let models = r"from frame import Column, store

Base = store()


class Membership(Base):
    user_id = Column(str, primary_key=True)
    group_id = Column(str, primary_key=True)
    role = Column(str, unique=True)


class User(Base):
    id = Column(str, primary_key=True)
    other = Column(str, primary_key=False)
";
    assert_eq!(
        stored(&[("models.py", models)]),
        [
            r#"{"id":"stored:models-membership","class":{"module":"models","name":"Membership"},"unique":["role"],"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:6 class Membership(Base):",
            r#"{"id":"stored:models-user","class":{"module":"models","name":"User"},"unique":["id"],"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:12 class User(Base):",
        ]
    );
}

/// `__mapper_args__` names its version column; one that names no stored
/// field, is assigned twice, is no dictionary, has no `version_id_col` or
/// gives it a string names none.
#[test]
fn test_r3_a_version_id_col_is_the_stored_version() {
    let models = r#"from frame import Column, store

Base = store()


class Order(Base):
    revision = Column(int)
    __mapper_args__ = {"version_id_col": revision, "other": 1}


class Note(Base):
    text = Column(str)
    plain = 1
    __mapper_args__ = {"version_id_col": plain}


class Twice(Base):
    revision = Column(int)
    __mapper_args__ = {"version_id_col": revision}
    __mapper_args__ = {"version_id_col": revision}


class Called(Base):
    revision = Column(int)
    __mapper_args__ = dict(version_id_col=revision)


class Keyless(Base):
    revision = Column(int)
    __mapper_args__ = {"other": revision}


class Named(Base):
    revision = Column(int)
    __mapper_args__ = {"version_id_col": "revision"}
"#;
    assert_eq!(
        stored(&[("models.py", models)]),
        [
            r#"{"id":"stored:models-called","class":{"module":"models","name":"Called"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:23 class Called(Base):",
            r#"{"id":"stored:models-keyless","class":{"module":"models","name":"Keyless"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:28 class Keyless(Base):",
            r#"{"id":"stored:models-named","class":{"module":"models","name":"Named"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:33 class Named(Base):",
            r#"{"id":"stored:models-note","class":{"module":"models","name":"Note"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:11 class Note(Base):",
            r#"{"id":"stored:models-order","class":{"module":"models","name":"Order"},"version":"revision","rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:6 class Order(Base):",
            r#"{"id":"stored:models-twice","class":{"module":"models","name":"Twice"},"rule":"frame/rule:store-frame-store"}"#,
            "  @models.py:17 class Twice(Base):",
        ]
    );
}

#[test]
fn test_r3_isolation_level_is_a_setting_from_either_call() {
    let made =
        "from frame import make\n\nENGINE = make(\"db\", isolation_level=\"SERIALIZABLE\")\n";
    assert_eq!(
        facts(&[("app.py", made)]),
        [
            r#"{"id":"setting:frame-isolation-level","name":"isolation_level","value":"\"SERIALIZABLE\"","site":"site:app-callee-make","rule":"frame/rule:setting-frame-make-isolation-level"}"#,
            "  @app.py:3 ENGINE = make(\"db\", isolation_level=\"SERIALIZABLE\")",
        ]
    );
    let app = "from frame import App\n\napp = App(isolation_level=\"repeatable_read\")\n";
    assert_eq!(
        facts(&[("app.py", app)]),
        [
            r#"{"id":"setting:frame-isolation-level","name":"isolation_level","value":"\"repeatable_read\"","site":"site:app-callee-app","rule":"frame/rule:setting-frame-app-isolation-level"}"#,
            "  @app.py:3 app = App(isolation_level=\"repeatable_read\")",
        ]
    );
}

/// A stored class takes what its store rule raises on a repeated unique
/// value and a stale version, and an isolation setting what its rule
/// raises, each as the checker finds it in the unit; a setting of another
/// meaning has no guard, a store rule that names nothing raised gives the
/// class none, and the database's default is the build's.
#[test]
fn test_r3_a_stored_class_and_an_isolation_level_carry_what_their_rules_raise() {
    let app = "from frame import make, store\n\nBase = store()\nENGINE = make(isolation_level=\"SERIALIZABLE\", level=3)\n\n\nclass Item(Base):\n    pass\n";
    let (facts, _) = analysed(&[("app.py", app)]);
    let error = External {
        package: Package::Pin(Id::parse("fx/unit:fx/pin:frame").unwrap()),
        module: "frame".to_owned(),
        name: "Error".to_owned(),
    };
    let item = Id::parse("fx/unit:fx/stored:app-item").unwrap();
    let isolation = BTreeMap::from([(
        Id::parse("fx/unit:fx/setting:frame-isolation-level").unwrap(),
        Some(error.clone()),
    )]);
    assert_eq!(
        facts.guards,
        Guards {
            unique_raises: BTreeMap::from([(item.clone(), error.clone())]),
            version_raises: BTreeMap::from([(item, error)]),
            isolation: isolation.clone(),
            database: None,
        }
    );
    let raising_nothing = FRAME
        .replace("unique_raises = \"frame:Error\"\n", "")
        .replace("version_raises = \"frame:Error\"\n", "");
    let (facts, _) = analysed_with(&[("app.py", app)], &raising_nothing, true, false);
    assert_eq!(
        facts.guards,
        Guards {
            unique_raises: BTreeMap::new(),
            version_raises: BTreeMap::new(),
            isolation,
            database: None,
        }
    );
}

/// A level set twice is no setting, so stage 3 takes the database's
/// default; `isolation-repeated` names each place and starts at the first.
#[test]
fn test_r3_an_isolation_level_set_twice_gives_no_setting() {
    let app = "from frame import App, make\n\nENGINE = make(isolation_level=\"SERIALIZABLE\")\napp = App(isolation_level=\"READ COMMITTED\")\n";
    let other = "from frame import make\n\nOTHER = make(isolation_level=\"SERIALIZABLE\")\n";
    assert_eq!(
        facts(&[("app.py", app), ("other.py", other)]),
        [
            "IsolationRepeated the isolation level is set in more than one place, at `app.py:3`, \
             `app.py:4` and `other.py:3`, so the model keeps none of them and stage 3 takes the \
             database's default level; set `isolation_level` in one place"
        ]
    );
    let (_, problems) = analysed(&[("app.py", app)]);
    assert_eq!(
        problems
            .iter()
            .map(|problem| (
                problem.id.clone(),
                problem.at.clone(),
                problem.code.severity()
            ))
            .collect::<Vec<_>>(),
        [(
            None,
            Some(Location {
                path: "app.py".to_owned(),
                lines: Lines::new(3, 3).expect("a line"),
            }),
            mental_model::Severity::Warning
        )]
    );
}

/// An app whose route reaches its module, which sets the isolation level
/// to `level` when it is given.
fn routed(level: Option<&str>) -> String {
    let engine = level.map_or(String::new(), |level| {
        format!("ENGINE = make(isolation_level={level})\n")
    });
    format!(
        "from frame import App, make\n\n{engine}app = App()\n\n\n@app.route(\"/x\")\ndef handle():\n    \
         pass\n"
    )
}

/// The text of `isolation-unknown`: the value as written, the levels
/// known, and the fix; an error where an entry point reaches the setting,
/// and the warning `isolation-unknown-unreached` elsewhere.
#[test]
fn test_r3_an_unknown_isolation_level_is_an_error_where_it_is_reached() {
    let reached = routed(Some("\"SNAPSHOT\""));
    let (_, problems) = analysed(&[("app.py", &reached)]);
    assert_eq!(
        problems
            .iter()
            .map(|problem| format!("{:?} {:?} {}", problem.id, problem.code, problem.message))
            .collect::<Vec<_>>(),
        [
            "Some(Id(\"fx/unit:fx/setting:frame-isolation-level\")) IsolationUnknown the isolation \
             level is set to `\"SNAPSHOT\"`, which names no level the model knows: READ \
             UNCOMMITTED, READ COMMITTED, REPEATABLE READ, SERIALIZABLE or AUTOCOMMIT; set \
             `isolation_level` to one of them as a literal"
        ]
    );
    let script = "from frame import make\n\nENGINE = make(isolation_level=\"SNAPSHOT\")\n";
    let (_, problems) = analysed(&[("app.py", &routed(None)), ("tool.py", script)]);
    assert_eq!(
        problems
            .iter()
            .map(|problem| format!("{:?} {}", problem.code, problem.message))
            .collect::<Vec<_>>(),
        [
            "IsolationUnknownUnreached the isolation level is set to `\"SNAPSHOT\"`, which names no \
             level the model knows: READ UNCOMMITTED, READ COMMITTED, REPEATABLE READ, \
             SERIALIZABLE or AUTOCOMMIT; no entry point reaches it; set `isolation_level` to one \
             of them as a literal"
        ]
    );
    assert_eq!(
        Code::IsolationUnknownUnreached.severity(),
        mental_model::Severity::Warning
    );
}

/// The obligations of `files` with [`FRAME`]'s pack, one per line, each ID's
/// unit left out.
fn obligations(files: &[(&str, &str)]) -> Vec<String> {
    let (facts, _) = analysed(files);
    jsonl::write(&facts.obligations)
        .lines()
        .map(|line| line.replace("fx/unit:fx/", ""))
        .collect()
}

/// The filters of the effects of `files` with [`FRAME`]'s pack, one per
/// line.
fn filters(files: &[(&str, &str)]) -> Vec<String> {
    let (facts, _) = analysed(files);
    facts
        .effects
        .iter()
        .flat_map(|effect| &effect.filters)
        .map(|filter| {
            jsonl::write(std::slice::from_ref(filter))
                .trim_end()
                .to_owned()
        })
        .collect()
}

#[test]
fn identical_obligations_in_one_function_are_counted_in_order() {
    let text =
        "def f(a):\n    if a:\n        return 1\n    if a:\n        return 2\n    return 3\n";
    let (facts, _) = analysed(&[("m.py", text)]);
    let ids: Vec<&str> = facts.obligations.iter().map(|ob| ob.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "fx/unit:fx/ob:m-f-condition-a-0",
            "fx/unit:fx/ob:m-f-condition-a-1",
            "fx/unit:fx/ob:m-f-exit-return-0",
            "fx/unit:fx/ob:m-f-exit-return-1",
        ]
    );
}

/// Slugs that end in digits count in the group without them, as sites do:
/// `a`, `a > 1` and `1 if a else 2` share the group of `a`, and `case _`
/// shares that of `case 1 | 2`.
#[test]
fn the_control_flow_fixture_lists_each_construct() {
    let path = "control_flow/branches.py";
    let text = fs::read_to_string(dir().join(path)).expect("the fixture reads");
    let (facts, _) = analysed(&[(path, &text)]);
    let ids: Vec<&str> = facts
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

/// A stored class with a field of each kind a test compares.
const COMPARED: &str = r#"from frame import Column, store

Base = store()


class Status:
    NEW = "NEW"
    DONE = "DONE"


class Item(Base):
    state = Column(str)
    count = Column(int)
"#;

/// The condition's text is as written, its whitespace collapsed; the
/// comparison names the field, the operator from the field's side, and the
/// values when each is a member or a literal: `not` negates the operator,
/// a field on the right mirrors it, and `in` takes each item.
#[test]
fn test_r3_a_condition_compares_a_stored_field() {
    let app = r#"from models import Item, Status


def work(item: Item, limit):
    if item.state != Status.NEW:
        return
    if not item.state in (Status.NEW, "x"):
        return
    if 3 <   item.count:
        return
    if item.count >= limit:
        return
    if limit:
        return
"#;
    let found = obligations(&[("models.py", COMPARED), ("app.py", app)]);
    let conditions: Vec<&String> = found
        .iter()
        .filter(|line| line.contains("\"kind\":\"condition\""))
        .collect();
    assert_eq!(
        conditions,
        [
            r#"{"id":"ob:app-work-condition-3-item-count","in":{"module":"app","name":"work"},"kind":"condition","text":"3 < item.count","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"count"},"op":"gt","values":[{"literal":"3"}]},"source":"extractor"}"#,
            r#"{"id":"ob:app-work-condition-item-count-limit","in":{"module":"app","name":"work"},"kind":"condition","text":"item.count >= limit","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"count"},"op":"ge"},"source":"extractor"}"#,
            r#"{"id":"ob:app-work-condition-item-state-status-new","in":{"module":"app","name":"work"},"kind":"condition","text":"item.state != Status.NEW","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"state"},"op":"ne","values":[{"member":{"module":"models","name":"Status.NEW"}}]},"source":"extractor"}"#,
            r#"{"id":"ob:app-work-condition-limit","in":{"module":"app","name":"work"},"kind":"condition","text":"limit","source":"extractor"}"#,
            r#"{"id":"ob:app-work-condition-not-item-state-in-status-new-x","in":{"module":"app","name":"work"},"kind":"condition","text":"not item.state in (Status.NEW, \"x\")","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"state"},"op":"not-in","values":[{"member":{"module":"models","name":"Status.NEW"}},{"literal":"\"x\""}]},"source":"extractor"}"#,
        ]
    );
}

/// Each operator compares from the field's side: on the left as written,
/// on the right `==` as it is and `<=`, `>` and `>=` mirrored. A field on
/// the right of `in`, a chain of comparisons, and a unary operator other
/// than `not`, as `-`, compare nothing.
#[test]
fn test_r3_each_operator_compares_from_the_fields_side() {
    let app = r#"from models import Item


def work(item: Item):
    if item.count <= 1:
        return
    if item.state not in ("a",):
        return
    if 1 == item.count:
        return
    if 1 <= item.count:
        return
    if 1 > item.count:
        return
    if 1 >= item.count:
        return
    if "a" in item.state:
        return
    if 1 < item.count < 5:
        return
    if -item.count:
        return
"#;
    let (facts, _) = analysed(&[("models.py", COMPARED), ("app.py", app)]);
    let compared: Vec<(&str, Option<Option<Operator>>)> = facts
        .obligations
        .iter()
        .filter_map(|ob| {
            let text = ob.text.as_deref()?;
            Some((text, ob.compares.as_ref().map(|compares| compares.op)))
        })
        .collect();
    assert_eq!(
        compared,
        [
            ("1 == item.count", Some(Some(Operator::Eq))),
            ("1 <= item.count", Some(Some(Operator::Ge))),
            ("1 > item.count", Some(Some(Operator::Lt))),
            ("1 >= item.count", Some(Some(Operator::Le))),
            ("1 < item.count < 5", None),
            ("\"a\" in item.state", None),
            ("-item.count", None),
            ("item.count <= 1", Some(Some(Operator::Le))),
            ("item.state not in (\"a\",)", Some(Some(Operator::NotIn))),
        ]
    );
}

/// A read has the rows its rule gives, and a lock when the rule's lock
/// keyword is given a value other than `False` or `None`.
#[test]
fn test_r3_a_read_has_its_rows_and_lock() {
    let app = r"from frame import Session
from models import Item

s = Session()


def work(item_id, flag):
    s.get(Item, item_id, with_for_update=True)
    s.get(Item, item_id, with_for_update=False)
    s.get(Item, item_id, with_for_update=None)
    s.get(Item, item_id, with_for_update=flag)
    s.get(Item, item_id)
";
    let (facts, _) = analysed(&[("models.py", COMPARED), ("app.py", app)]);
    let reads: Vec<(Option<Rows>, bool)> = facts
        .effects
        .iter()
        .map(|effect| (effect.rows, effect.lock))
        .collect();
    let one = Some(Rows::One);
    assert_eq!(
        reads,
        [
            (one, true),
            (one, false),
            (one, false),
            (one, true),
            (one, false)
        ]
    );
}

/// Each argument of a `filter` along the query's chain is a filter, and
/// each keyword of a `filter_by` tests that field of the class the query
/// reads for equality; a field called by a member compares by no operator.
#[test]
fn test_r3_a_reads_filters_are_comparisons() {
    let app = r"from frame import Session
from models import Item, Status

s = Session()


def work(limit):
    return (s.query(Item)
            .filter(Item.state == Status.NEW, Item.count < limit)
            .filter_by(state=Status.DONE)
            .filter(Item.count.between(1, limit))
            .all())
";
    assert_eq!(
        filters(&[("models.py", COMPARED), ("app.py", app)]),
        [
            r#"{"text":"Item.count < limit","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"count"},"op":"lt"}}"#,
            r#"{"text":"Item.count.between(1, limit)","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"count"}}}"#,
            r#"{"text":"Item.state == Status.NEW","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"state"},"op":"eq","values":[{"member":{"module":"models","name":"Status.NEW"}}]}}"#,
            r#"{"text":"state=Status.DONE","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"state"},"op":"eq","values":[{"member":{"module":"models","name":"Status.DONE"}}]}}"#,
        ]
    );
}

/// A filter that tests no stored field, and a keyword that names no field
/// of the class the query reads, are filters with nothing compared.
#[test]
fn test_r3_a_filter_on_no_stored_field_has_no_compares() {
    let app = r#"from frame import Session
from models import Item

s = Session()


def work(limit):
    return s.query(Item).filter(limit > 3).filter_by(color="red").all()
"#;
    assert_eq!(
        filters(&[("models.py", COMPARED), ("app.py", app)]),
        [r#"{"text":"color=\"red\""}"#, r#"{"text":"limit > 3"}"#]
    );
}

/// A query's update writes the field its one-item mapping names, with the
/// value it sets, under the query's filters; an update with no mapping, or
/// one of more items or of no dict, writes the class with no field.
#[test]
fn test_r3_an_update_writes_the_field_it_sets() {
    let app = r"from frame import Session
from models import Item, Status

s = Session()


def work(values):
    s.query(Item).filter(Item.state == Status.NEW).update({Item.state: Status.DONE})
    s.query(Item).update()
    s.query(Item).update({Item.state: Status.DONE, Item.count: 1})
    s.query(Item).update(values)
";
    let found = facts(&[("models.py", COMPARED), ("app.py", app)]);
    let effects: Vec<&String> = found
        .iter()
        .filter(|line| line.starts_with("{\"id\":\"effect:"))
        .collect();
    assert_eq!(
        effects,
        [
            r#"{"id":"effect:app-work-callee-s-query-filter-update","site":"site:app-work-callee-s-query-filter-update","in":{"module":"app","name":"work"},"kind":"write","on":{"store":{"class":{"module":"models","name":"Item"},"field":"state"}},"values":[{"member":{"module":"models","name":"Status.DONE"}}],"filters":[{"text":"Item.state == Status.NEW","compares":{"store":{"class":{"module":"models","name":"Item"},"field":"state"},"op":"eq","values":[{"member":{"module":"models","name":"Status.NEW"}}]}}]}"#,
            r#"{"id":"effect:app-work-callee-s-query-update-0","site":"site:app-work-callee-s-query-update-0","in":{"module":"app","name":"work"},"kind":"write","on":{"store":{"class":{"module":"models","name":"Item"}}}}"#,
            r#"{"id":"effect:app-work-callee-s-query-update-1","site":"site:app-work-callee-s-query-update-1","in":{"module":"app","name":"work"},"kind":"write","on":{"store":{"class":{"module":"models","name":"Item"}}}}"#,
            r#"{"id":"effect:app-work-callee-s-query-update-2","site":"site:app-work-callee-s-query-update-2","in":{"module":"app","name":"work"},"kind":"write","on":{"store":{"class":{"module":"models","name":"Item"}}}}"#,
        ]
    );
}
