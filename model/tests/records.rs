//! What the record types accept when read.

use mental_model::{
    Behavior, BuildUnit, Call, Effect, Entity, Entry, Machine, Move, Obligation, PackUse, Pin,
    Port, Predicate, Site, Wire, jsonl,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

/// Reads one line as a record of `T`: `ok`, or the error.
#[track_caller]
fn check<T: DeserializeOwned + Serialize + Ord>(line: &str) -> String {
    match jsonl::read::<T>(&format!("{line}\n")) {
        Ok(_) => "ok".to_owned(),
        Err(error) => error.to_string(),
    }
}

#[test]
fn a_unit_needs_only_its_directory_and_roots() {
    assert_eq!(
        check::<BuildUnit>(
            r#"{"id":"shop/unit:shop","dir":".","roots":["."],"source":"extractor"}"#
        ),
        "ok"
    );
}

#[test]
fn roots_are_a_sorted_set() {
    assert_eq!(
        check::<BuildUnit>(
            r#"{"id":"shop/unit:shop","dir":".","roots":["src","lib"],"source":"extractor"}"#
        ),
        "line 1, column 44: the line differs here from how the record is written"
    );
}

#[test]
fn a_root_is_listed_once() {
    assert_eq!(
        check::<BuildUnit>(
            r#"{"id":"shop/unit:shop","dir":".","roots":["src","src"],"source":"extractor"}"#
        ),
        "line 1, column 48: the line differs here from how the record is written"
    );
}

#[test]
fn the_python_version_names_its_file() {
    assert_eq!(
        check::<BuildUnit>(
            r#"{"id":"shop/unit:shop","dir":".","roots":["."],"python":{"version":"3.12","from":"pyproject.toml"},"source":"extractor"}"#
        ),
        "line 1, column 97: unknown variant `pyproject.toml`, expected `.python-version` or `pyvenv.cfg`"
    );
}

#[test]
fn a_record_names_its_source() {
    assert_eq!(
        check::<BuildUnit>(r#"{"id":"shop/unit:shop","dir":".","roots":["."]}"#),
        "line 1, column 47: missing field `source`"
    );
}

#[test]
fn an_unknown_origin_is_rejected() {
    assert_eq!(
        check::<Pin>(
            r#"{"id":"shop/unit:shop/pin:a","package":"a","version":"1","origin":{"svn":"https://x/a"},"source":"extractor"}"#
        ),
        "line 1, column 72: unknown variant `svn`, expected one of `registry`, `git`, `url`, `path`"
    );
}

#[test]
fn a_git_origin_names_its_commit() {
    assert_eq!(
        check::<Pin>(
            r#"{"id":"shop/unit:shop/pin:a","package":"a","version":"1","origin":{"git":{"url":"https://x/a"}},"source":"extractor"}"#
        ),
        "line 1, column 94: missing field `commit`"
    );
}

#[test]
fn an_unknown_site_kind_is_rejected() {
    assert_eq!(
        check::<Site>(
            r#"{"id":"shop/unit:shop/site:shop-callee-f","kind":"call","outcome":{"unresolved":{"reason":"not_found"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}"#
        ),
        "line 1, column 55: unknown variant `call`, expected one of `import`, `decorator`, `callee`, `base-class`, `write-receiver`, `escape`, `handler-type`"
    );
}

#[test]
fn an_unknown_reason_is_rejected() {
    assert_eq!(
        check::<Site>(
            r#"{"id":"shop/unit:shop/site:shop-callee-f","kind":"callee","outcome":{"unresolved":{"reason":"unknown"}},"checker":{"name":"ty","version":"0.0.105"},"source":"extractor"}"#
        ),
        "line 1, column 101: unknown variant `unknown`, expected one of `missing_module`, `no_type`, `not_found`, `ambiguous`, `dynamic`, `unreachable`"
    );
}

#[test]
fn a_site_names_its_checker() {
    assert_eq!(
        check::<Site>(
            r#"{"id":"shop/unit:shop/site:shop-callee-f","kind":"callee","outcome":{"unresolved":{"reason":"not_found"}},"source":"extractor"}"#
        ),
        "line 1, column 127: missing field `checker`"
    );
}

#[test]
fn an_unknown_entry_kind_is_rejected() {
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:job-shop-run","kind":{"job":{}},"site":"shop/unit:shop/site:shop-run-decorator-job","source":"extractor"}"#
        ),
        "line 1, column 55: unknown variant `job`, expected one of `route`, `task`, `schedule`, `command`"
    );
}

#[test]
fn a_route_names_its_path() {
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:route-shop-api-create","kind":{"route":{"handler":{"module":"shop.api","name":"create"},"method":"POST"}},"site":"shop/unit:shop/site:shop-api-create-decorator-app-post","source":"extractor"}"#
        ),
        "line 1, column 132: missing field `path`"
    );
}

/// A line reads only when it is written back to the same bytes.
#[test]
fn a_route_may_name_its_router() {
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:route-shop-api-create","kind":{"route":{"handler":{"module":"shop.api","name":"create"},"method":"POST","path":"/orders","router":{"module":"shop.routes","name":"router"}}},"site":"shop/unit:shop/site:shop-api-create-decorator-router-post","source":"extractor"}"#
        ),
        "ok"
    );
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:route-shop-api-create","kind":{"route":{"handler":{"module":"shop.api","name":"create"},"method":"POST","path":"/orders"}},"site":"shop/unit:shop/site:shop-api-create-decorator-router-post","source":"extractor"}"#
        ),
        "ok"
    );
}

#[test]
fn a_task_takes_no_field_of_a_route() {
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:task-shop-tasks-ship","kind":{"task":{"handler":{"module":"shop.tasks","name":"ship"},"path":"/ship"}},"site":"shop/unit:shop/site:shop-tasks-ship-decorator-celery-task","source":"extractor"}"#
        ),
        "line 1, column 120: unknown field `path`, expected one of `handler`, `name`, `queue`, `bound`, `max_retries`, `retry_delay`"
    );
}

#[test]
fn an_unknown_effect_kind_is_rejected() {
    assert_eq!(
        check::<Effect>(
            r#"{"id":"shop/unit:shop/effect:shop-run-callee-s-commit","site":"shop/unit:shop/site:shop-run-callee-s-commit","in":{"module":"shop","name":"run"},"kind":"db.write","source":"extractor"}"#
        ),
        "line 1, column 162: unknown variant `db.write`, expected one of `read`, `write`, `flush`, `send`, `request`, `clock`, `random`"
    );
}

#[test]
fn a_flag_that_is_off_is_left_out() {
    assert_eq!(
        check::<Effect>(
            r#"{"id":"shop/unit:shop/effect:shop-run-callee-s-commit","site":"shop/unit:shop/site:shop-run-callee-s-commit","in":{"module":"shop","name":"run"},"kind":"flush","pending":false,"source":"extractor"}"#
        ),
        "line 1, column 162: the line differs here from how the record is written"
    );
}

#[test]
fn an_effect_touches_one_known_thing() {
    assert_eq!(
        check::<Effect>(
            r#"{"id":"shop/unit:shop/effect:shop-run-callee-s-get","site":"shop/unit:shop/site:shop-run-callee-s-get","in":{"module":"shop","name":"run"},"kind":"read","on":{"table":"orders"},"source":"extractor"}"#
        ),
        "line 1, column 166: unknown variant `table`, expected one of `store`, `config`, `entry`, `named`"
    );
}

#[test]
fn a_pack_source_names_its_pack() {
    assert_eq!(
        check::<Effect>(
            r#"{"id":"shop/unit:shop/effect:shop-run-callee-s-commit","site":"shop/unit:shop/site:shop-run-callee-s-commit","in":{"module":"shop","name":"run"},"kind":"flush","source":{"pack":{}}}"#
        ),
        "line 1, column 179: missing field `id`"
    );
}

#[test]
fn a_source_is_the_extractor_or_a_pack() {
    assert_eq!(
        check::<Effect>(
            r#"{"id":"shop/unit:shop/effect:shop-run-callee-s-commit","site":"shop/unit:shop/site:shop-run-callee-s-commit","in":{"module":"shop","name":"run"},"kind":"flush","source":"llm"}"#
        ),
        "line 1, column 174: unknown variant `llm`, expected `extractor` or `pack`"
    );
}

#[test]
fn an_unknown_obligation_kind_is_rejected() {
    assert_eq!(
        check::<Obligation>(
            r#"{"id":"shop/unit:shop/ob:shop-run-branch-x","in":{"module":"shop","name":"run"},"kind":"branch","source":"extractor"}"#
        ),
        "line 1, column 95: unknown variant `branch`, expected one of `condition`, `loop`, `handler`, `exit`"
    );
}

#[test]
fn the_sites_of_a_call_are_a_sorted_set() {
    assert_eq!(
        check::<Call>(
            r#"{"id":"shop/unit:shop/call:shop-a-to-shop-b","from":{"module":"shop","name":"a"},"to":{"module":"shop","name":"b"},"sites":["shop/unit:shop/site:shop-a-callee-b-1","shop/unit:shop/site:shop-a-callee-b-0"],"source":"extractor"}"#
        ),
        "line 1, column 162: the line differs here from how the record is written"
    );
}

#[test]
fn a_fact_takes_no_unknown_field() {
    assert_eq!(
        check::<Call>(
            r#"{"id":"shop/unit:shop/call:shop-a-to-shop-b","from":{"module":"shop","name":"a"},"to":{"module":"shop","name":"b"},"sites":["shop/unit:shop/site:shop-a-callee-b"],"weight":2,"source":"extractor"}"#
        ),
        "line 1, column 171: unknown field `weight`, expected one of `id`, `from`, `to`, `sites`, `source`"
    );
}

#[test]
fn an_unknown_pack_class_is_rejected() {
    assert_eq!(
        check::<PackUse>(
            r#"{"id":"shop/unit:shop/pack:celery","ecosystem":"python","package":"celery","version":"5.4.0","format":1,"generator":"9f2c","digest":"a41b","class":"unknown","source":"extractor"}"#
        ),
        "line 1, column 156: unknown variant `unknown`, expected `modelled` or `inert`"
    );
}

#[test]
fn a_schedule_runs_an_entry_or_a_handler() {
    assert_eq!(
        check::<Entry>(
            r#"{"id":"shop/unit:shop/entry:schedule-sweep","kind":{"schedule":{"runs":{"function":"sweep"},"every":60000}},"site":"shop/unit:shop/site:shop-sweep-decorator-scheduled","source":"extractor"}"#
        ),
        "line 1, column 82: unknown variant `function`, expected `entry` or `handler`"
    );
}

/// A behavior of one node, `node`, with its edge in.
fn behavior(node: &str) -> String {
    format!(
        r#"{{"id":"shop/worker/beh:run","port":"shop/worker/port:run","nodes":[{node}],"edges":[{{"to":"shop/worker/beh:run/n:x"}}]}}"#
    )
}

#[test]
fn a_node_reads_as_written() {
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"condition","obligation":"shop/unit:shop/ob:shop-run-condition-x","decides":["shop/worker/pred:shop-run-condition-x"]}"#
        )),
        "ok"
    );
}

#[test]
fn an_unknown_node_kind_is_rejected() {
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"branch","obligation":"shop/unit:shop/ob:shop-run-condition-x"}"#
        )),
        "line 1, column 114: unknown variant `branch`, expected one of `read`, `write`, `flush`, `send`, `request`, `clock`, `random`, `call`, `condition`, `loop`, `handler`, `exit`"
    );
}

#[test]
fn a_node_stands_for_one_fact() {
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"read"}"#
        )),
        "line 1, column 114: the node `shop/worker/beh:run/n:x` names none of `effect`, `site`, `obligation` and `starts`; give it the one fact it stands for"
    );
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"read","effect":"shop/unit:shop/effect:shop-run-callee-s-get","site":"shop/unit:shop/site:shop-run-callee-s-get"}"#
        )),
        "line 1, column 220: the node `shop/worker/beh:run/n:x` names more than one of `effect`, `site`, `obligation` and `starts`; keep the one fact it stands for"
    );
}

#[test]
fn a_node_kind_fits_its_fact() {
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"condition","effect":"shop/unit:shop/effect:shop-run-callee-s-get"}"#
        )),
        "line 1, column 174: the node `shop/worker/beh:run/n:x` of kind `condition` names `effect`; an effect's node takes its kind, `starts` is a `send`'s, `site` a `call`'s and `obligation` a `condition`'s, `loop`'s, `handler`'s or `exit`'s"
    );
    for (kind, field, fact, column) in [
        (
            "read",
            "site",
            "shop/unit:shop/site:shop-run-callee-s-get",
            165,
        ),
        (
            "call",
            "obligation",
            "shop/unit:shop/ob:shop-run-condition-x",
            168,
        ),
        ("read", "starts", "shop/unit:shop/entry:shop-run", 155),
    ] {
        assert_eq!(
            check::<Behavior>(&behavior(&format!(
                r#"{{"id":"shop/worker/beh:run/n:x","kind":"{kind}","{field}":"{fact}"}}"#
            ))),
            format!(
                "line 1, column {column}: the node `shop/worker/beh:run/n:x` of kind `{kind}` names `{field}`; an effect's node takes its kind, `starts` is a `send`'s, `site` a `call`'s and `obligation` a `condition`'s, `loop`'s, `handler`'s or `exit`'s"
            )
        );
    }
}

#[test]
fn an_unsorted_decides_is_not_canonical() {
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"condition","obligation":"shop/unit:shop/ob:shop-run-condition-x","decides":["shop/worker/pred:y","shop/worker/pred:x"]}"#
        )),
        "line 1, column 202: the line differs here from how the record is written"
    );
}

#[test]
fn a_behavior_names_no_flow() {
    assert_eq!(
        check::<Behavior>(
            r#"{"id":"shop/worker/beh:run","port":"shop/worker/port:run","flow":"shop/unit:shop/flow:shop-run","nodes":[],"edges":[]}"#
        ),
        "line 1, column 64: unknown field `flow`, expected one of `id`, `port`, `nodes`, `edges`, `summary`"
    );
}

#[test]
fn a_port_with_a_trigger_is_rejected() {
    assert_eq!(
        check::<Port>(
            r#"{"id":"shop/worker/port:run","kind":{"provided":{"entry":"shop/unit:shop/entry:task-shop-run","trigger":"message"}}}"#
        ),
        "line 1, column 103: unknown field `trigger`, expected `entry`"
    );
}

#[test]
fn a_predicate_names_no_variable() {
    assert_eq!(
        check::<Predicate>(
            r#"{"id":"shop/worker/pred:shop-run-condition-x","from":{"obligation":"shop/unit:shop/ob:shop-run-condition-x"},"var":"shop/db/store:order/var:status"}"#
        ),
        "line 1, column 114: unknown field `var`, expected one of `id`, `from`, `name`"
    );
}

#[test]
fn a_transition_starts_from_no_row_any_value_or_a_value() {
    assert_eq!(
        check::<Machine>(
            r#"{"id":"shop/db/store:order/var:status/machine:status","transitions":[{"from":"some","to":{"literal":"'paid'"},"by":"shop/unit:shop/effect:shop-run-write-receiver-order-status"}]}"#
        ),
        r#"line 1, column 83: a transition starts from `none`, `any` or a value, `{"member":…}` or `{"literal":…}`"#
    );
}

/// A move with one piece of `evidence` and `verdict`.
fn moved(evidence: &str, verdict: &str) -> String {
    format!(
        r#"{{"id":"shop/worker/beh:run/move:callee-s-commit","closes":"shop/worker/beh:run/n:callee-s-commit","nodes":["shop/worker/beh:run/n:callee-s-commit"],"verdict":"{verdict}","evidence":[{evidence}]}}"#
    )
}

const READ_COMMITTED: &str = r#"{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}"#;

#[test]
fn a_move_reads_as_written() {
    assert_eq!(check::<Move>(&moved(READ_COMMITTED, "atomic")), "ok");
}

#[test]
fn an_unknown_verdict_is_rejected() {
    assert_eq!(
        check::<Move>(&moved(READ_COMMITTED, "racy")),
        "line 1, column 164: unknown variant `racy`, expected one of `atomic`, `guarded`, `non-atomic`"
    );
}

#[test]
fn an_unknown_evidence_is_rejected() {
    assert_eq!(
        check::<Move>(&moved(
            r#"{"timeout":{"node":"shop/worker/beh:run/n:callee-s-commit"}}"#,
            "guarded"
        )),
        "line 1, column 190: unknown variant `timeout`, expected one of `isolation`, `lock`, `conditional`, `version`, `unique`"
    );
}

#[test]
fn an_unknown_level_is_rejected() {
    assert_eq!(
        check::<Move>(&moved(
            r#"{"isolation":{"level":"snapshot","from":{"default":"postgres/rule:setting-isolation-level"}}}"#,
            "atomic"
        )),
        "line 1, column 211: unknown variant `snapshot`, expected one of `read-uncommitted`, `read-committed`, `repeatable-read`, `serializable`, `autocommit`"
    );
}

const EMPTY: &str = "the list is empty, and this field always has a member: write its members, or leave out the record, which then stands for nothing";

#[test]
fn a_machine_has_a_transition() {
    assert_eq!(
        check::<Machine>(
            r#"{"id":"shop/db/store:order/var:status/machine:status","transitions":[]}"#
        ),
        format!("line 1, column 71: {EMPTY}")
    );
}

#[test]
fn a_behavior_has_nodes_and_edges() {
    assert_eq!(
        check::<Behavior>(
            r#"{"id":"shop/worker/beh:run","port":"shop/worker/port:run","nodes":[],"edges":[{"to":"shop/worker/beh:run/n:x"}]}"#
        ),
        format!("line 1, column 68: {EMPTY}")
    );
    assert_eq!(
        check::<Behavior>(&behavior(
            r#"{"id":"shop/worker/beh:run/n:x","kind":"read","effect":"shop/unit:shop/effect:shop-run-callee-s-get"}"#
        ).replace(r#"[{"to":"shop/worker/beh:run/n:x"}]"#, "[]")),
        format!("line 1, column 181: {EMPTY}")
    );
}

#[test]
fn a_move_has_nodes_and_evidence() {
    assert_eq!(
        check::<Move>(&moved(READ_COMMITTED, "atomic").replace(
            r#""nodes":["shop/worker/beh:run/n:callee-s-commit"]"#,
            r#""nodes":[]"#
        )),
        format!("line 1, column 108: {EMPTY}")
    );
    assert_eq!(
        check::<Move>(&moved("", "atomic")),
        format!("line 1, column 181: {EMPTY}")
    );
}

#[test]
fn component_needs_a_module() {
    assert_eq!(
        check::<Entity>(
            r#"{"id":"reports/component:app-models","kind":{"component":{"unit":"reports/unit:reports","modules":[]}}}"#
        ),
        format!("line 1, column 101: {EMPTY}")
    );
    assert_eq!(
        check::<Entity>(
            r#"{"id":"reports/component:app-models","kind":{"component":{"unit":"reports/unit:reports","modules":["app.db","app.models"]}}}"#
        ),
        "ok"
    );
}

#[test]
fn a_required_port_without_effects_writes_none() {
    assert_eq!(
        check::<Port>(
            r#"{"id":"shop/worker/port:store-order","kind":{"required":{"on":{"store":"shop/db/store:order"},"effects":[]}}}"#
        ),
        "line 1, column 94: the line differs here from how the record is written"
    );
}

#[test]
fn a_wire_delivers_at_most_or_at_least_once() {
    assert_eq!(
        check::<Wire>(
            r#"{"id":"shop/api/port:entry-task-shop-ship/wire:worker-ship","from":"shop/api/port:entry-task-shop-ship","to":"shop/worker/port:ship","match":"exact","delivery":"exactly-once"}"#
        ),
        "line 1, column 174: unknown variant `exactly-once`, expected `at-most-once` or `at-least-once`"
    );
}

#[test]
fn a_wire_matches_exactly() {
    assert_eq!(
        check::<Wire>(
            r#"{"id":"shop/api/port:entry-task-shop-ship/wire:worker-ship","from":"shop/api/port:entry-task-shop-ship","to":"shop/worker/port:ship","match":"heuristic","delivery":"at-most-once"}"#
        ),
        "line 1, column 152: unknown variant `heuristic`, expected `exact`"
    );
}

#[test]
fn unique_evidence_names_its_fields() {
    assert_eq!(
        check::<Move>(&moved(
            r#"{"unique":{"fields":[],"raises":{"package":"stdlib","module":"sqlite3","name":"IntegrityError"}}}"#,
            "guarded"
        )),
        format!("line 1, column 202: {EMPTY}")
    );
}
