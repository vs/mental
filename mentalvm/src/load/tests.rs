use std::collections::BTreeMap;

use mental_model::{Code, Diagnostic, Id, jsonl};
use proptest::prelude::*;

use super::*;

/// report-jobs' hand-written reference, as `mentalc build` writes it under
/// `.mental/model/`.
const REPORT_JOBS: &[(&str, &str)] = &[
    (
        BEHAVIOR,
        include_str!("../../../examples/report-jobs/model/behavior.jsonl"),
    ),
    (
        EFFECT,
        include_str!("../../../examples/report-jobs/model/effect.jsonl"),
    ),
    (
        ENTITY,
        include_str!("../../../examples/report-jobs/model/entity.jsonl"),
    ),
    (
        FIELD,
        include_str!("../../../examples/report-jobs/model/field.jsonl"),
    ),
    (
        LEVEL,
        include_str!("../../../examples/report-jobs/model/level.jsonl"),
    ),
    (
        MACHINE,
        include_str!("../../../examples/report-jobs/model/machine.jsonl"),
    ),
    (
        MOVE,
        include_str!("../../../examples/report-jobs/model/move.jsonl"),
    ),
    (
        OBLIGATION,
        include_str!("../../../examples/report-jobs/model/obligation.jsonl"),
    ),
    (
        PORT,
        include_str!("../../../examples/report-jobs/model/port.jsonl"),
    ),
    (
        PREDICATE,
        include_str!("../../../examples/report-jobs/model/predicate.jsonl"),
    ),
    (
        SETTING,
        include_str!("../../../examples/report-jobs/model/setting.jsonl"),
    ),
    (
        STATE_VAR,
        include_str!("../../../examples/report-jobs/model/state_var.jsonl"),
    ),
    (
        STEP_CLASS,
        include_str!("../../../examples/report-jobs/model/step_class.jsonl"),
    ),
    (
        STORE,
        include_str!("../../../examples/report-jobs/model/store.jsonl"),
    ),
    (
        STORED,
        include_str!("../../../examples/report-jobs/model/stored.jsonl"),
    ),
    (
        WIRE,
        include_str!("../../../examples/report-jobs/model/wire.jsonl"),
    ),
];

fn diagnostic(id: &str, code: Code, message: &str) -> Diagnostic {
    Diagnostic {
        id: Some(Id::parse(id).unwrap()),
        code,
        at: None,
        message: message.to_owned(),
    }
}

/// The warnings a build of report-jobs reports: its predictions.
fn warnings() -> Vec<Diagnostic> {
    vec![
        diagnostic(
            "reports/db/store:report/var:status/machine:status",
            Code::StateStranded,
            "prediction: Report.status can stay PENDING for good",
        ),
        diagnostic(
            "reports/worker/beh:generate-report/move:callee-s-commit-0",
            Code::MoveRace,
            "prediction: two runs of generate_report can both read PENDING",
        ),
    ]
}

/// report-jobs as a build writes it: the model, its format and the build's
/// warnings.
pub(crate) fn report_jobs() -> ModelFiles {
    let mut files: BTreeMap<String, String> = REPORT_JOBS
        .iter()
        .map(|&(file, text)| (file.to_owned(), text.to_owned()))
        .collect();
    files.insert(FORMAT.to_owned(), jsonl::format_json());
    files.insert(DIAGNOSTICS.to_owned(), jsonl::write(&warnings()));
    ModelFiles(files)
}

/// Replaces the one occurrence of `from` in `file` with `to`, and gives the
/// line it is on.
#[track_caller]
fn replace(files: &mut ModelFiles, file: &str, from: &str, to: &str) -> usize {
    let text = files.0.get_mut(file).unwrap();
    assert_eq!(text.matches(from).count(), 1, "`{from}` once in {file}");
    let line = text.lines().position(|line| line.contains(from)).unwrap() + 1;
    *text = text.replacen(from, to, 1);
    line
}

#[track_caller]
fn refusal(files: &ModelFiles) -> LoadError {
    load(files).unwrap_err()
}

/// Checks that `error` names `file`, `line` and `field`, and says to rebuild.
#[track_caller]
fn assert_rebuild(error: &LoadError, file: &str, line: Option<usize>, field: Option<&str>) {
    assert_eq!(
        (error.file.as_str(), error.line, error.field.as_deref()),
        (file, line, field),
        "{error}"
    );
    assert!(error.fix.contains("run `mentalc build`"), "{error}");
}

#[test]
fn load_accepts_a_model_whose_diagnostics_are_warnings() {
    let files = report_jobs();
    assert!(files.0[DIAGNOSTICS].contains("\"code\""));

    load(&files).unwrap();
}

#[test]
fn load_accepts_a_build_with_no_diagnostics() {
    let mut files = report_jobs();
    files.0.insert(DIAGNOSTICS.to_owned(), String::new());

    load(&files).unwrap();
}

#[test]
fn load_refuses_each_missing_file() {
    for &file in FILES {
        let mut files = report_jobs();
        files.0.remove(file);

        let error = refusal(&files);

        assert_rebuild(&error, file, None, None);
        assert!(error.problem.contains("missing"), "{error}");
    }
}

#[test]
fn load_refuses_a_truncated_line_naming_it() {
    let mut files = report_jobs();
    let wires = &files.0[WIRE];
    let second = wires.find('\n').unwrap() + 1;
    let cut = wires[..second + 40].to_owned();
    files.0.insert(WIRE.to_owned(), cut);

    let error = refusal(&files);

    assert_rebuild(&error, WIRE, Some(2), None);
    assert!(error.problem.contains("cut off"), "{error}");
}

#[test]
fn load_refuses_a_line_that_does_not_read_as_its_record() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        WIRE,
        "\"to\":\"reports/worker/port:requeue-stuck\",\"match\":\"exact\",",
        "\"to\":\"reports/worker/port:requeue-stuck\",",
    );

    let error = refusal(&files);

    assert_rebuild(&error, WIRE, Some(line), None);
    assert!(error.problem.contains("missing field `match`"), "{error}");
}

#[test]
fn load_refuses_a_line_not_written_as_mentalc_writes_it() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        STORE,
        "{\"id\":\"reports/db/store:order\"",
        "{ \"id\":\"reports/db/store:order\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, STORE, Some(line), None);
    assert!(error.problem.contains("column 2"), "{error}");
}

#[test]
fn load_refuses_lines_out_of_order() {
    let mut files = report_jobs();
    let stores = &files.0[STORE];
    let (first, second) = stores.trim_end().split_once('\n').unwrap();
    let swapped = format!("{second}\n{first}\n");
    files.0.insert(STORE.to_owned(), swapped);

    let error = refusal(&files);

    assert_rebuild(&error, STORE, Some(2), None);
    assert!(error.problem.contains("sorts before"), "{error}");
}

#[test]
fn load_refuses_format_5() {
    let mut files = report_jobs();
    files
        .0
        .insert(FORMAT.to_owned(), "{\"version\":5}\n".to_owned());

    let error = refusal(&files);

    assert_rebuild(&error, FORMAT, Some(1), Some("version"));
    assert!(error.problem.contains("format version 5"), "{error}");
}

#[test]
fn load_refuses_a_newer_format_saying_to_build_mentalvm_from_mentalc_s_checkout() {
    let mut files = report_jobs();
    let newer = FORMAT_VERSION + 1;
    files
        .0
        .insert(FORMAT.to_owned(), format!("{{\"version\":{newer}}}\n"));

    let error = refusal(&files);

    assert_eq!(error.file, FORMAT);
    assert_eq!(error.line, Some(1));
    assert_eq!(error.field.as_deref(), Some("version"));
    assert!(
        error.problem.contains(&format!("format version {newer}")),
        "{error}"
    );
    assert!(error.fix.contains("same checkout as `mentalc`"), "{error}");
    assert!(!error.fix.contains("run `mentalc build`"), "{error}");
}

#[test]
fn load_refuses_a_format_file_with_no_version() {
    let mut files = report_jobs();
    files.0.insert(FORMAT.to_owned(), "{}\n".to_owned());

    let error = refusal(&files);

    assert_rebuild(&error, FORMAT, None, None);
}

#[test]
fn load_refuses_a_wire_to_a_missing_port() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        WIRE,
        "\"to\":\"reports/worker/port:requeue-stuck\"",
        "\"to\":\"reports/worker/port:gone\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, WIRE, Some(line), Some("to"));
    assert!(
        error.problem.contains("`reports/worker/port:gone`"),
        "{error}"
    );
}

#[test]
fn load_leaves_a_call_node_s_site_to_its_readers() {
    let mut files = report_jobs();
    replace(
        &mut files,
        BEHAVIOR,
        "\"kind\":\"read\",\"effect\":\"reports/unit:reports/effect:app-api-get-report-callee-s-get\"",
        "\"kind\":\"call\",\"site\":\"reports/unit:reports/site:gone\"",
    );

    load(&files).unwrap();
}

#[test]
fn load_refuses_a_node_whose_effect_is_missing() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "\"effect\":\"reports/unit:reports/effect:app-api-get-report-callee-s-get\"",
        "\"effect\":\"reports/unit:reports/effect:gone\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("nodes[0].effect"));
    assert!(
        error.problem.contains("`reports/unit:reports/effect:gone`"),
        "{error}"
    );
}

/// Each reference `load` follows, broken in turn: the file, the text and
/// its replacement, and the field the refusal names.
const DANGLING: &[(&str, &str, &str, &str)] = &[
    (
        ENTITY,
        "\"drives\":[\"reports/api/port:create-report\"",
        "\"drives\":[\"reports/api/port:create-report-gone\"",
        "kind.actor.drives",
    ),
    (
        PORT,
        "[\"reports/unit:reports/effect:app-api-create-report-callee-generate-report-delay\"]",
        "[\"reports/unit:reports/effect:gone\"]",
        "kind.required.effects",
    ),
    (
        PORT,
        "{\"store\":\"reports/db/store:order\"}",
        "{\"store\":\"reports/db/store:gone\"}",
        "kind.required.on.store",
    ),
    (
        WIRE,
        "\"from\":\"reports/api/port:entry-task-app-tasks-generate-report\"",
        "\"from\":\"reports/worker/port:generate-report\"",
        "from",
    ),
    (
        BEHAVIOR,
        "\"port\":\"reports/api/port:get-report\"",
        "\"port\":\"reports/api/port:store-report\"",
        "port",
    ),
    (
        BEHAVIOR,
        "\"obligation\":\"reports/unit:reports/ob:app-api-get-report-condition-report-is-none\"",
        "\"obligation\":\"reports/unit:reports/ob:gone\"",
        "nodes[1].obligation",
    ),
    (
        BEHAVIOR,
        "\"decides\":[\"reports/api/pred:app-api-get-report-condition-report-is-none\"]",
        "\"decides\":[\"reports/api/pred:gone\"]",
        "nodes[1].decides",
    ),
    (
        BEHAVIOR,
        "\"starts\":\"reports/unit:reports/entry:task-app-tasks-requeue-stuck\"",
        "\"starts\":\"reports/unit:reports/entry:task-app-tasks-generate-report\"",
        "nodes[0].starts",
    ),
    (
        BEHAVIOR,
        "{\"from\":\"reports/api/beh:get-report/n:callee-s-get\",",
        "{\"from\":\"reports/api/beh:get-report/n:callee-s-gone\",",
        "edges[1].from",
    ),
    (
        BEHAVIOR,
        "{\"to\":\"reports/api/beh:get-report/n:callee-s-get\"}",
        "{\"to\":\"reports/api/beh:get-report/n:callee-s-gone\"}",
        "edges[0].to",
    ),
    (
        PREDICATE,
        "{\"obligation\":\"reports/unit:reports/ob:app-api-get-report-condition-report-is-none\"}",
        "{\"obligation\":\"reports/unit:reports/ob:gone\"}",
        "from.obligation",
    ),
    (
        PREDICATE,
        "\"effect\":\"reports/unit:reports/effect:app-tasks-requeue-stuck-callee-s-query-filter-all\",\"text\":\"Report.updated_at < cutoff\"",
        "\"effect\":\"reports/unit:reports/effect:gone\",\"text\":\"Report.updated_at < cutoff\"",
        "from.filter.effect",
    ),
    (
        PREDICATE,
        "{\"node\":\"reports/worker/beh:generate-report/n:callee-s3-put-object\"",
        "{\"node\":\"reports/worker/beh:generate-report/n:gone\"",
        "from.raises.node",
    ),
    (
        PREDICATE,
        "{\"turns\":\"reports/worker/beh:generate-report/n:loop-for-o-in-orders\"}",
        "{\"turns\":\"reports/worker/beh:generate-report/n:gone\"}",
        "from.turns",
    ),
    (
        STORE,
        "\"stored\":\"reports/unit:reports/stored:app-models-order\"",
        "\"stored\":\"reports/unit:reports/stored:gone\"",
        "stored",
    ),
    (
        STATE_VAR,
        "\"field\":\"reports/unit:reports/field:app-models-report-updated-at\"",
        "\"field\":\"reports/unit:reports/field:gone\"",
        "field",
    ),
    (
        STATE_VAR,
        "{\"id\":\"reports/db/store:report/var:status\"",
        "{\"id\":\"reports/db/store:gone/var:status\"",
        "id",
    ),
    (
        MACHINE,
        "{\"id\":\"reports/db/store:report/var:status/machine:status\"",
        "{\"id\":\"reports/db/store:report/var:gone/machine:status\"",
        "id",
    ),
];

#[test]
fn load_refuses_each_dangling_reference() {
    for &(file, from, to, field) in DANGLING {
        let mut files = report_jobs();
        let line = replace(&mut files, file, from, to);

        let error = refusal(&files);

        assert_rebuild(&error, file, Some(line), Some(field));
        assert!(error.problem.contains("is not"), "{error}");
    }
}

fn line_of(files: &ModelFiles, file: &str, marker: &str) -> usize {
    files.0[file]
        .lines()
        .position(|line| line.contains(marker))
        .unwrap()
        + 1
}

/// Replaces `from` with `to` on the one line of `file` that holds `marker`,
/// and gives that line.
#[track_caller]
fn replace_on(files: &mut ModelFiles, file: &str, marker: &str, from: &str, to: &str) -> usize {
    let at = line_of(files, file, marker) - 1;
    let text = files.0.get_mut(file).unwrap();
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    assert!(
        lines[at].contains(from),
        "`{from}` on the line of `{marker}`"
    );
    lines[at] = lines[at].replacen(from, to, 1);
    *text = lines.join("\n") + "\n";
    at + 1
}

/// A reference of the ladder replaced to resolve to nothing: the file, the
/// text replaced, its replacement and the field the refusal names.
const DANGLING_RUNGS: &[(&str, &str, &str, &str)] = &[
    (
        STEP_CLASS,
        "\"children\":[\"reports/api/beh:create-report/move:callee-s-commit\"]",
        "\"children\":[\"reports/api/beh:create-report/move:gone\"]",
        "children",
    ),
    (
        STEP_CLASS,
        "\"children\":[\"reports/level:activation/class:api-get-report-none\"]",
        "\"children\":[\"reports/level:activation/class:gone\"]",
        "children",
    ),
    (
        STEP_CLASS,
        "\"activation\":{\"port\":\"reports/api/port:get-report\"}",
        "\"activation\":{\"port\":\"reports/api/port:gone\"}",
        "on.activation.port",
    ),
    (
        STEP_CLASS,
        "\"actor\":\"reports/actor:operator\"",
        "\"actor\":\"reports/actor:gone\"",
        "on.goal.actor",
    ),
    (
        STEP_CLASS,
        "\"actor\":\"reports/actor:operator\",\"port\":\"reports/command/port:retry\"",
        "\"actor\":\"reports/actor:operator\",\"port\":\"reports/api/port:get-report\"",
        "on.goal.port",
    ),
    (
        STEP_CLASS,
        "\"var\":\"reports/db/store:report/var:status\",\"state\":{\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.FAILED\"}}",
        "\"var\":\"reports/db/store:report/var:gone\",\"state\":{\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.FAILED\"}}",
        "on.outcome.var",
    ),
    (
        STEP_CLASS,
        "\"id\":\"reports/level:outcome/class:report-status-failed\"",
        "\"id\":\"reports/level:outcomes/class:report-status-failed\"",
        "id",
    ),
    (
        STEP_CLASS,
        "\"on\":{\"activation\":{\"port\":\"reports/scheduler/port:requeue-stuck\"}}",
        "\"on\":{\"goal\":{\"actor\":\"reports/actor:clock\",\
         \"port\":\"reports/scheduler/port:requeue-stuck\"}}",
        "id",
    ),
    (
        LEVEL,
        "3a7a95c8a757e01ecdfabff94f93422aaa76ac81adae4bfec8c7ab21d8bf356d\"}}",
        "3a7a95c8a757e01ecdfabff94f93422aaa76ac81adae4bfec8c7ab21d8bf356d\"},\
         \"support\":[\"reports/api/beh:create-report/move:gone\"]}",
        "support",
    ),
    (
        MOVE,
        "\"id\":\"reports/api/beh:create-report/move:callee-s-commit\"",
        "\"id\":\"reports/api/beh:gone/move:callee-s-commit\"",
        "id",
    ),
    (
        MOVE,
        "\"closes\":\"reports/api/beh:create-report/n:callee-s-commit\"",
        "\"closes\":\"reports/api/beh:create-report/n:gone\"",
        "closes",
    ),
];

#[test]
fn load_refuses_each_dangling_reference_of_the_ladder() {
    for &(file, from, to, field) in DANGLING_RUNGS {
        let mut files = report_jobs();
        let line = replace(&mut files, file, from, to);

        let error = refusal(&files);

        assert_rebuild(&error, file, Some(line), Some(field));
        assert!(error.problem.contains("is not"), "{error}");
    }
}

#[test]
fn load_refuses_a_reached_move_no_class_or_support_names() {
    let mut files = report_jobs();
    let child = ",\"children\":[\"reports/api/beh:create-report/move:callee-s-commit\"]";
    replace(&mut files, STEP_CLASS, child, "");

    let error = refusal(&files);

    let move_level = line_of(&files, LEVEL, "\"id\":\"reports/level:move\"");
    assert_rebuild(&error, LEVEL, Some(move_level), Some("support"));
    assert!(
        error
            .problem
            .contains("`reports/api/beh:create-report/move:callee-s-commit`"),
        "{error}"
    );
}

#[test]
fn load_accepts_a_reached_move_only_the_support_names() {
    let mut files = report_jobs();
    let child = ",\"children\":[\"reports/api/beh:create-report/move:callee-s-commit\"]";
    replace(&mut files, STEP_CLASS, child, "");
    let call = "3a7a95c8a757e01ecdfabff94f93422aaa76ac81adae4bfec8c7ab21d8bf356d\"}}";
    let support = "3a7a95c8a757e01ecdfabff94f93422aaa76ac81adae4bfec8c7ab21d8bf356d\"},\
                   \"support\":[\"reports/api/beh:create-report/move:callee-s-commit\"]}";
    replace(&mut files, LEVEL, call, support);

    load(&files).unwrap();
}

#[test]
fn load_accepts_a_move_no_path_reaches_that_nothing_names() {
    let mut files = report_jobs();
    let flush = "\"to\":\"reports/worker/beh:requeue-stuck/n:callee-s-commit\",\"when\":\"done\"";
    let past = "\"to\":\"reports/worker/beh:requeue-stuck/n:loop-for-report-in-stuck-1\",\"when\":\"done\"";
    replace(&mut files, BEHAVIOR, flush, past);
    let child = ",\"children\":[\"reports/worker/beh:requeue-stuck/move:callee-s-commit\"]";
    replace(&mut files, STEP_CLASS, child, "");

    load(&files).unwrap();
}

#[test]
fn load_refuses_support_off_the_move_level() {
    let mut files = report_jobs();
    let call = "1c6b188c772bcc85ea4852da24f7335d052254e12cdf91bc56c72e400b3d4cf8\"}}";
    let support = "1c6b188c772bcc85ea4852da24f7335d052254e12cdf91bc56c72e400b3d4cf8\"},\
                   \"support\":[\"reports/api/beh:create-report/move:callee-s-commit\"]}";
    let line = replace(&mut files, LEVEL, call, support);

    let error = refusal(&files);

    assert_rebuild(&error, LEVEL, Some(line), Some("support"));
    assert!(error.problem.contains("only the move level"), "{error}");
}

#[test]
fn load_refuses_a_level_whose_id_names_another_kind() {
    let mut files = report_jobs();
    let level = "\"id\":\"reports/level:activation\",\"kind\":\"activation\"";
    let other = "\"id\":\"reports/level:activation\",\"kind\":\"goal\"";
    let line = replace(&mut files, LEVEL, level, other);

    let error = refusal(&files);

    assert_rebuild(&error, LEVEL, Some(line), Some("kind"));
    assert!(error.problem.contains("has the kind `goal`"), "{error}");
}

/// An activation class lists its moves in the order its activation
/// closes them, which need not be the order of their names.
#[test]
fn load_accepts_activation_children_out_of_name_order() {
    let mut files = report_jobs();
    let worker = "reports/worker/beh:generate-report/move:callee-s-commit";
    let named = format!("[\"{worker}-0\",\"{worker}-1\"]");
    let swapped = format!("[\"{worker}-1\",\"{worker}-0\"]");
    replace(&mut files, STEP_CLASS, &named, &swapped);

    load(&files).unwrap();
}

#[test]
fn load_refuses_goal_or_outcome_children_out_of_order_or_twice() {
    let goal = "reports/level:goal/class:client-api-create-report";
    let clock = "reports/level:goal/class:clock-scheduler-requeue-stuck";
    let none = "reports/level:activation/class:api-get-report-none";
    let cases = [
        (
            "\"id\":\"reports/level:goal/class:client-api-get-report\"",
            format!("[\"{none}\"]"),
            format!("[\"{none}\",\"{none}\"]"),
        ),
        (
            "\"id\":\"reports/level:outcome/class:report-status-done\"",
            format!("[\"{goal}\",\"{clock}\""),
            format!("[\"{clock}\",\"{goal}\""),
        ),
    ];
    for (marker, from, to) in cases {
        let mut files = report_jobs();
        let line = replace_on(&mut files, STEP_CLASS, marker, &from, &to);

        let error = refusal(&files);

        assert_rebuild(&error, STEP_CLASS, Some(line), Some("children"));
        assert!(
            error
                .problem
                .contains("out of order or list one class twice"),
            "{error}"
        );
    }
}

/// Every node of every behavior `files` load to.
fn nodes(files: &ModelFiles) -> Vec<Does> {
    let program = load(files).unwrap();
    (program.flows.into_values())
        .flat_map(|flow| flow.nodes.into_values().map(|node| node.does))
        .collect()
}

#[test]
fn load_makes_a_send_to_a_named_target_leave_the_model() {
    let leaves = |files: &ModelFiles| {
        (nodes(files).iter())
            .filter(|does| matches!(does, Does::Send { port: None }))
            .count()
    };
    let mut files = report_jobs();
    assert_eq!(leaves(&files), 0);
    replace_on(
        &mut files,
        EFFECT,
        "effect:app-tasks-generate-report-callee-self-retry\"",
        "{\"entry\":\"reports/unit:reports/entry:task-app-tasks-generate-report\"}",
        "{\"named\":\"reports\"}",
    );

    assert_eq!(leaves(&files), 1);
}

#[test]
fn load_leaves_a_comparison_with_values_it_cannot_name_to_a_data_choice() {
    let pending = |files: &ModelFiles| {
        (nodes(files).into_iter())
            .find_map(|does| match does {
                Does::Condition {
                    predicate,
                    decision,
                } if predicate.as_str().ends_with("reportstatus-pending-0") => Some(decision),
                _ => None,
            })
            .unwrap()
    };
    let mut files = report_jobs();
    assert!(matches!(pending(&files), Decision::Evaluate { .. }));
    replace_on(
        &mut files,
        OBLIGATION,
        "ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0\"",
        ",\"values\":[{\"member\":{\"module\":\"app.models\",\"name\":\"ReportStatus.PENDING\"}}]",
        "",
    );

    assert!(matches!(pending(&files), Decision::Choose));
}

#[test]
fn load_carries_a_read_s_lock_to_its_node() {
    let locks = |files: &ModelFiles| {
        (nodes(files).iter())
            .filter(|does| matches!(does, Does::Read { lock: true, .. }))
            .count()
    };
    let mut files = report_jobs();
    assert_eq!(locks(&files), 0);
    replace_on(
        &mut files,
        EFFECT,
        "effect:app-tasks-generate-report-callee-s-get\"",
        "\"rows\":\"one\",",
        "\"rows\":\"one\",\"lock\":true,",
    );

    assert_eq!(locks(&files), 1);
}

/// Adds a provided port nothing has a behavior for.
fn idle_port(files: &mut ModelFiles) {
    replace(
        files,
        PORT,
        "{\"id\":\"reports/worker/port:requeue-stuck\"",
        "{\"id\":\"reports/worker/port:idle\",\"kind\":{\"provided\":{\"entry\":\"reports/unit:reports/entry:task-app-tasks-requeue-stuck\"}}}\n{\"id\":\"reports/worker/port:requeue-stuck\"",
    );
}

#[test]
fn load_refuses_a_second_behavior_for_a_port() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "\"port\":\"reports/command/port:retry\"",
        "\"port\":\"reports/api/port:get-report\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("port"));
    assert!(error.problem.contains("second behavior"), "{error}");
}

#[test]
fn load_refuses_a_wire_to_a_port_with_no_behavior() {
    let mut files = report_jobs();
    idle_port(&mut files);
    let line = replace(
        &mut files,
        WIRE,
        "\"to\":\"reports/worker/port:requeue-stuck\"",
        "\"to\":\"reports/worker/port:idle\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, WIRE, Some(line), Some("to"));
    assert!(error.problem.contains("with a behavior"), "{error}");
}

#[test]
fn load_refuses_an_actor_driving_a_port_with_no_behavior() {
    let mut files = report_jobs();
    idle_port(&mut files);
    let line = replace(
        &mut files,
        ENTITY,
        "\"drives\":[\"reports/scheduler/port:requeue-stuck\"]",
        "\"drives\":[\"reports/worker/port:idle\"]",
    );

    let error = refusal(&files);

    assert_rebuild(&error, ENTITY, Some(line), Some("kind.actor.drives"));
    assert!(
        error.problem.contains("`reports/worker/port:idle`"),
        "{error}"
    );
}

#[test]
fn load_knows_each_actor_s_kind_by_its_id() {
    let program = load(&report_jobs()).unwrap();

    let kinds: Vec<_> = (program.actors.iter())
        .map(|(actor, (kind, _))| (actor.as_str(), *kind))
        .collect();

    assert_eq!(
        kinds,
        [
            ("reports/actor:client", ActorKind::Client),
            ("reports/actor:clock", ActorKind::Clock),
            ("reports/actor:operator", ActorKind::Operator),
        ]
    );
}

#[test]
fn load_refuses_an_actor_of_a_kind_it_does_not_know() {
    // The second names a known kind, but not in its last segment.
    for actor in ["reports/actor:clocks", "reports/actor:client/port:clock"] {
        let mut files = report_jobs();
        let line = replace(
            &mut files,
            ENTITY,
            "\"id\":\"reports/actor:clock\"",
            &format!("\"id\":\"{actor}\""),
        );

        let error = refusal(&files);

        assert_rebuild(&error, ENTITY, Some(line), Some("id"));
        assert!(
            error
                .problem
                .contains(&format!("`{actor}` is not an actor")),
            "{error}"
        );
    }
}

#[test]
fn load_refuses_a_second_wire_from_a_required_port() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        WIRE,
        "\"from\":\"reports/command/port:entry-task-app-tasks-generate-report\"",
        "\"from\":\"reports/api/port:entry-task-app-tasks-generate-report\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, WIRE, Some(line), Some("from"));
    assert!(error.problem.contains("second wire"), "{error}");
}

#[test]
fn load_refuses_a_condition_that_decides_two_predicates() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "\"decides\":[\"reports/api/pred:app-api-get-report-condition-report-is-none\"]",
        "\"decides\":[\"reports/api/pred:app-api-create-report-condition-existing\",\"reports/api/pred:app-api-get-report-condition-report-is-none\"]",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("nodes[1].decides"));
    assert!(error.problem.contains("decides 2 predicates"), "{error}");
}

/// Out-edges the step does not follow, each made by one change to a
/// behavior: the text and its replacement, the node's field the refusal
/// names, and the node.
const UNFOLLOWED: &[(&str, &str, &str, &str)] = &[
    (
        "{\"from\":\"reports/api/beh:get-report/n:condition-report-is-none\",\"when\":\"false\"}",
        "{\"from\":\"reports/api/beh:get-report/n:condition-report-is-none\",\"when\":\"true\"}",
        "nodes[1].id",
        "reports/api/beh:get-report/n:condition-report-is-none",
    ),
    (
        "{\"from\":\"reports/api/beh:get-report/n:exit-raise\",\"when\":\"raise\"}",
        "{\"from\":\"reports/api/beh:get-report/n:exit-raise\",\"when\":\"true\"}",
        "nodes[2].id",
        "reports/api/beh:get-report/n:exit-raise",
    ),
    (
        "{\"from\":\"reports/api/beh:get-report/n:callee-s-get\",\"to\":\"reports/api/beh:get-report/n:condition-report-is-none\"}",
        "{\"from\":\"reports/api/beh:get-report/n:callee-s-get\",\"to\":\"reports/api/beh:get-report/n:condition-report-is-none\",\"when\":\"false\"}",
        "nodes[0].id",
        "reports/api/beh:get-report/n:callee-s-get",
    ),
    (
        "{\"from\":\"reports/api/beh:create-report/n:callee-s-commit\",\"when\":{\"raises\":{\"package\":{\"pin\":\"reports/unit:reports/pin:sqlalchemy\"},\"module\":\"sqlalchemy.exc\",\"name\":\"IntegrityError\"}}}",
        "{\"from\":\"reports/api/beh:create-report/n:callee-s-commit\",\"when\":\"raise\"}",
        "nodes[7].id",
        "reports/api/beh:create-report/n:callee-s-commit",
    ),
    (
        "{\"from\":\"reports/worker/beh:requeue-stuck/n:loop-for-report-in-stuck-1\",\"when\":\"done\"}",
        "{\"from\":\"reports/worker/beh:requeue-stuck/n:loop-for-report-in-stuck-1\",\"when\":\"iterate\"}",
        "nodes[5].id",
        "reports/worker/beh:requeue-stuck/n:loop-for-report-in-stuck-1",
    ),
    (
        "\"to\":\"reports/worker/beh:generate-report/n:callee-s-query-filter-order-by-offset-limit-all\",\"when\":\"iterate\"",
        "\"to\":\"reports/worker/beh:generate-report/n:callee-s-query-filter-order-by-offset-limit-all\",\"when\":\"done\"",
        "nodes[6].id",
        "reports/worker/beh:generate-report/n:loop-while-true",
    ),
];

#[test]
fn load_refuses_each_out_edge_the_step_does_not_follow() {
    for &(from, to, field, node) in UNFOLLOWED {
        let mut files = report_jobs();
        let line = replace(&mut files, BEHAVIOR, from, to);

        let error = refusal(&files);

        assert_rebuild(&error, BEHAVIOR, Some(line), Some(field));
        assert!(
            error.problem.contains(&format!(
                "`{node}` leaves by edges the step does not follow"
            )),
            "{error}"
        );
    }
}

#[test]
fn load_refuses_a_behavior_not_entered_by_one_plain_edge() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "{\"to\":\"reports/api/beh:get-report/n:callee-s-get\"}",
        "{\"to\":\"reports/api/beh:get-report/n:callee-s-get\",\"when\":\"true\"}",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("edges"));
    assert!(
        error
            .problem
            .contains("`reports/api/beh:get-report` is not entered by exactly one plain edge"),
        "{error}"
    );
}

#[test]
fn load_refuses_a_loop_that_decides_two_predicates() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "\"decides\":[\"reports/worker/pred:app-tasks-generate-report-loop-for-o-in-orders-turns\"]",
        "\"decides\":[\"reports/api/pred:app-api-create-report-condition-existing\",\"reports/worker/pred:app-tasks-generate-report-loop-for-o-in-orders-turns\"]",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("nodes[10].decides"));
    assert!(
        error
            .problem
            .contains("the loop `reports/worker/beh:generate-report/n:loop-for-o-in-orders` decides 2 predicates"),
        "{error}"
    );
}

#[test]
fn load_refuses_a_tracked_write_to_a_row_nothing_binds() {
    let unbound = [
        ("\"rows\":\"one\"", "\"rows\":\"many\""),
        ("\"name\":\"Report\"", "\"name\":\"Order\""),
    ];
    for (from, to) in unbound {
        let mut files = report_jobs();
        replace_on(
            &mut files,
            EFFECT,
            "\"id\":\"reports/unit:reports/effect:app-cli-retry-callee-s-get\"",
            from,
            to,
        );
        assert_unbound(&files);
    }
}

/// Checks that `files` are refused for retry's write of a status no read
/// by key gives the row of.
#[track_caller]
fn assert_unbound(files: &ModelFiles) {
    let line = line_of(files, BEHAVIOR, "\"id\":\"reports/command/beh:retry\"");

    let error = refusal(files);

    assert_eq!(
        (error.file.as_str(), error.line, error.field.as_deref()),
        (BEHAVIOR, Some(line), Some("nodes[5].id")),
        "{error}"
    );
    assert!(
        error.problem.contains(
            "the write `reports/command/beh:retry/n:write-receiver-report-status` changes \
             `reports/db/store:report/var:status`"
        ),
        "{error}"
    );
    assert!(error.fix.contains("read the row by key"), "{error}");
}

#[test]
fn load_refuses_raises_on_a_node_that_is_not_a_schedule_point() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        BEHAVIOR,
        "\"decides\":[\"reports/api/pred:app-api-get-report-condition-report-is-none\"]",
        "\"decides\":[\"reports/api/pred:app-api-create-report-callee-s-commit-raises-integrityerror\",\"reports/api/pred:app-api-get-report-condition-report-is-none\"]",
    );

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("nodes[1].decides"));
    assert!(
        error.problem.contains(
            "`reports/api/beh:get-report/n:condition-report-is-none` decides `raises` predicates"
        ),
        "{error}"
    );
}

#[test]
fn load_refuses_an_effect_on_a_class_no_store_holds() {
    let mut files = report_jobs();
    let line = replace_on(
        &mut files,
        EFFECT,
        "\"id\":\"reports/unit:reports/effect:app-api-get-report-callee-s-get\"",
        "\"name\":\"Report\"",
        "\"name\":\"Gone\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, EFFECT, Some(line), Some("on.store.class"));
    assert!(error.problem.contains("`app.models.Gone`"), "{error}");
}

#[test]
fn load_refuses_a_read_that_touches_nothing() {
    let mut files = report_jobs();
    let line = replace_on(
        &mut files,
        EFFECT,
        "\"id\":\"reports/unit:reports/effect:app-api-get-report-callee-s-get\"",
        "\"on\":{\"store\":{\"class\":{\"module\":\"app.models\",\"name\":\"Report\"}}},",
        "",
    );

    let error = refusal(&files);

    assert_rebuild(&error, EFFECT, Some(line), Some("on"));
    assert!(error.problem.contains("a read node"), "{error}");
}

#[test]
fn load_refuses_a_send_to_an_entry_no_port_of_its_entity_is_on() {
    let mut files = report_jobs();
    replace_on(
        &mut files,
        EFFECT,
        "\"id\":\"reports/unit:reports/effect:app-api-create-report-callee-generate-report-delay\"",
        "entry:task-app-tasks-generate-report",
        "entry:task-app-tasks-requeue-stuck",
    );
    let line = line_of(&files, BEHAVIOR, "\"id\":\"reports/api/beh:create-report\"");

    let error = refusal(&files);

    assert_rebuild(&error, BEHAVIOR, Some(line), Some("nodes[8].effect"));
    assert!(
        error
            .problem
            .contains("`reports/unit:reports/entry:task-app-tasks-requeue-stuck`"),
        "{error}"
    );
}

#[test]
fn load_refuses_a_filter_predicate_its_effect_does_not_have() {
    let mut files = report_jobs();
    let line = replace(
        &mut files,
        PREDICATE,
        "\"text\":\"Report.updated_at < cutoff\"",
        "\"text\":\"Report.updated_at < later\"",
    );

    let error = refusal(&files);

    assert_rebuild(&error, PREDICATE, Some(line), Some("from.filter.text"));
    assert!(
        error.problem.contains("`Report.updated_at < later`"),
        "{error}"
    );
}

const READ_COMMITTED_BY_DEFAULT: &str = "{\"isolation\":{\"level\":\"read-committed\",\"from\":{\"default\":\"postgres/rule:setting-isolation-level\"}}}";

/// Gives the first move of `generate_report` the isolation `evidence`, and
/// the line it is on.
fn isolation(files: &mut ModelFiles, evidence: &str) -> usize {
    let text = files.0.get_mut(MOVE).unwrap();
    let line = text
        .lines()
        .position(|line| line.starts_with("{\"id\":\"reports/worker/beh:generate-report/move:"))
        .unwrap();
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    lines[line] = lines[line].replacen(READ_COMMITTED_BY_DEFAULT, evidence, 1);
    *text = lines.join("\n") + "\n";
    line + 1
}

#[test]
fn load_refuses_an_isolation_setting_of_serializable() {
    let mut files = report_jobs();
    let line = isolation(
        &mut files,
        "{\"isolation\":{\"level\":\"serializable\",\"from\":{\"setting\":\"reports/unit:reports/setting:sqlalchemy-expire-on-commit\"}}}",
    );

    let error = refusal(&files);

    assert_rebuild(&error, MOVE, Some(line), Some("evidence"));
    assert!(error.problem.contains("serializable"), "{error}");
    assert!(
        error.problem.contains("`expire_on_commit = False`"),
        "{error}"
    );
    assert!(error.fix.contains("READ COMMITTED"), "{error}");
}

#[test]
fn load_refuses_a_default_isolation_other_than_read_committed() {
    let mut files = report_jobs();
    let line = isolation(
        &mut files,
        "{\"isolation\":{\"level\":\"repeatable-read\",\"from\":{\"default\":\"postgres/rule:setting-isolation-level\"}}}",
    );

    let error = refusal(&files);

    assert_rebuild(&error, MOVE, Some(line), Some("evidence"));
    assert!(error.problem.contains("repeatable-read"), "{error}");
    assert!(
        error
            .problem
            .contains("`postgres/rule:setting-isolation-level`"),
        "{error}"
    );
}

#[test]
fn load_refuses_an_isolation_setting_that_is_missing() {
    let mut files = report_jobs();
    let line = isolation(
        &mut files,
        "{\"isolation\":{\"level\":\"serializable\",\"from\":{\"setting\":\"reports/unit:reports/setting:gone\"}}}",
    );

    let error = refusal(&files);

    assert_rebuild(&error, MOVE, Some(line), Some("evidence"));
    assert!(error.problem.contains("is not"), "{error}");
}

#[test]
fn load_refuses_a_build_that_reported_an_error() {
    let mut files = report_jobs();
    let mut diagnostics = warnings();
    diagnostics.push(diagnostic(
        "reports/worker/beh:generate-report",
        Code::ReferenceMissing,
        "the behavior names a node it does not have",
    ));
    let text = jsonl::write(&diagnostics);
    let line = text
        .lines()
        .position(|line| line.contains("reference-missing"))
        .unwrap()
        + 1;
    files.0.insert(DIAGNOSTICS.to_owned(), text);
    files.0.remove(WIRE);

    let error = refusal(&files);

    assert_eq!(
        (error.file.as_str(), error.line, error.field.as_deref()),
        (DIAGNOSTICS, Some(line), Some("code")),
        "{error}"
    );
    assert!(error.problem.contains("reference-missing"), "{error}");
    assert!(error.fix.contains("first"), "{error}");
}

#[test]
fn a_refusal_reads_as_one_line_naming_where_and_what_to_do() {
    let error = LoadError {
        file: WIRE.to_owned(),
        line: Some(3),
        field: Some("to".to_owned()),
        problem: "`x` is not a provided port".to_owned(),
        fix: REBUILD.to_owned(),
    };
    let missing = LoadError {
        line: None,
        field: None,
        ..error.clone()
    };

    assert_eq!(
        error.to_string(),
        "model/wire.jsonl, line 3, field `to`: `x` is not a provided port; run `mentalc build` to write the model again"
    );
    assert_eq!(
        missing.to_string(),
        "model/wire.jsonl: `x` is not a provided port; run `mentalc build` to write the model again"
    );
}

proptest! {
    #[test]
    fn random_bytes_in_any_file_give_an_error(
        file in proptest::sample::select(FILES),
        bytes in proptest::collection::vec(any::<u8>(), 1..200),
    ) {
        let mut files = report_jobs();
        files.0.insert(file.to_owned(), String::from_utf8_lossy(&bytes).into_owned());

        let error = load(&files).unwrap_err();

        prop_assert_eq!(error.file, file);
    }
}

#[test]
fn an_insert_into_the_store_binds_a_later_write_to_its_row() {
    let id = |text: &str| Id::parse(text).unwrap();
    let write = |store: &str, insert| Node {
        does: Does::Write {
            store: id(store),
            var: Some(id("t/db/store:job/var:status")),
            values: Vec::new(),
            insert,
            effect: id("t/unit:t/effect:e"),
        },
        raises: BTreeSet::new(),
    };
    let flow = |inserted: &str| Flow {
        nodes: [
            (id("t/b/n:add"), write(inserted, Some(Vec::new()))),
            (id("t/b/n:set"), write("t/db/store:job", None)),
        ]
        .into(),
        edges: [
            (None, vec![(None, Some(id("t/b/n:add")))]),
            (Some(id("t/b/n:add")), vec![(None, Some(id("t/b/n:set")))]),
            (Some(id("t/b/n:set")), vec![(None, None)]),
        ]
        .into(),
    };
    let binds = |inserted| binds(&flow(inserted), &id("t/b/n:set"), &id("t/db/store:job"));

    assert!(binds("t/db/store:job"), "an insert into the store");
    assert!(!binds("t/db/store:log"), "an insert into another store");
}
