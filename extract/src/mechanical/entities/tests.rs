use std::collections::BTreeSet;

use mental_model::jsonl;

use super::*;
use crate::mechanical::tests::derived;

fn anchored(mechanical: &Mechanical) -> Vec<String> {
    mechanical
        .anchors
        .iter()
        .map(|anchor| format!("{} {}", anchor.id, anchor.quote))
        .collect::<BTreeSet<String>>()
        .into_iter()
        .collect()
}

const ROUTE_SHOW: &str = r#"{"id":"app/unit:app/entry:route-app-api-show","kind":{"route":{"handler":{"module":"app.api","name":"show"},"method":"GET","path":"/items/{id}"}},"site":"app/unit:app/site:app-api-show-decorator-app-get","source":"extractor"}"#;
const TASK_BUILD: &str = r#"{"id":"app/unit:app/entry:task-app-jobs-build","kind":{"task":{"handler":{"module":"app.jobs","name":"build"}}},"site":"app/unit:app/site:app-jobs-build-decorator-app-task","source":"extractor"}"#;
const STORED_ITEM: &str = r#"{"id":"app/unit:app/stored:app-models-item","class":{"module":"app.models","name":"Item"},"unique":["id"],"rule":"frame/rule:store-frame-store","source":"extractor"}"#;

#[test]
fn entry_points_are_provided_ports_grouped_by_slot_kind() {
    let mechanical = derived(&format!(
        r#"
        {ROUTE_SHOW}
        {TASK_BUILD}
        {{"id":"app/unit:app/entry:schedule-nightly","kind":{{"schedule":{{"runs":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"name":"nightly","every":86400000}}}},"site":"app/unit:app/site:app-jobs-write-receiver-app-conf-beat","source":"extractor"}}
        {{"id":"app/unit:app/entry:schedule-app-beat-tick","kind":{{"schedule":{{"runs":{{"handler":{{"module":"app","name":"Beat.tick"}}}},"every":1000}}}},"site":"app/unit:app/site:app-beat-tick-decorator-every","source":"extractor"}}
        {{"id":"app/unit:app/entry:command-app-cli-redo","kind":{{"command":{{"handler":{{"module":"app.cli","name":"redo"}},"name":"redo"}}}},"site":"app/unit:app/site:app-cli-redo-decorator-app-command","source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.entities),
        r#"{"id":"app/api","kind":{"service":{"unit":"app/unit:app"}}}
{"id":"app/command","kind":{"service":{"unit":"app/unit:app"}}}
{"id":"app/scheduler","kind":{"service":{"unit":"app/unit:app"}}}
{"id":"app/worker","kind":{"service":{"unit":"app/unit:app"}}}
"#
    );
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/api/port:show","kind":{"provided":{"entry":"app/unit:app/entry:route-app-api-show"}}}
{"id":"app/command/port:redo","kind":{"provided":{"entry":"app/unit:app/entry:command-app-cli-redo"}}}
{"id":"app/scheduler/port:entry-task-app-jobs-build","kind":{"required":{"on":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}}
{"id":"app/scheduler/port:nightly","kind":{"provided":{"entry":"app/unit:app/entry:schedule-nightly"}}}
{"id":"app/scheduler/port:tick","kind":{"provided":{"entry":"app/unit:app/entry:schedule-app-beat-tick"}}}
{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}
"#
    );
    assert_eq!(
        anchored(&mechanical),
        [
            "app/api/port:show app/unit:app/entry:route-app-api-show",
            "app/command/port:redo app/unit:app/entry:command-app-cli-redo",
            "app/scheduler/beh:nightly app/unit:app/entry:schedule-nightly",
            "app/scheduler/port:nightly app/unit:app/entry:schedule-nightly",
            "app/scheduler/port:tick app/unit:app/entry:schedule-app-beat-tick",
            "app/worker/port:build app/unit:app/entry:task-app-jobs-build",
        ]
    );
    assert_eq!(mechanical.stores, []);
    assert_eq!(mechanical.state_vars, []);
}

#[test]
fn two_units_with_routes_give_services_with_their_unit_slug() {
    let mechanical = derived(
        r#"
        {"id":"app/unit:web/entry:route-app-index","kind":{"route":{"handler":{"module":"app","name":"index"},"method":"GET","path":"/"}},"site":"app/unit:web/site:app-index-decorator-app-get","source":"extractor"}
        {"id":"app/unit:web/entry:task-app-build","kind":{"task":{"handler":{"module":"app","name":"build"}}},"site":"app/unit:web/site:app-build-decorator-app-task","source":"extractor"}
        {"id":"app/unit:admin/entry:route-app-index","kind":{"route":{"handler":{"module":"app","name":"index"},"method":"GET","path":"/"}},"site":"app/unit:admin/site:app-index-decorator-app-get","source":"extractor"}
        "#,
    );
    assert_eq!(
        jsonl::write(&mechanical.entities),
        r#"{"id":"app/api-admin","kind":{"service":{"unit":"app/unit:admin"}}}
{"id":"app/api-web","kind":{"service":{"unit":"app/unit:web"}}}
{"id":"app/worker","kind":{"service":{"unit":"app/unit:web"}}}
"#
    );
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/api-admin/port:index","kind":{"provided":{"entry":"app/unit:admin/entry:route-app-index"}}}
{"id":"app/api-web/port:index","kind":{"provided":{"entry":"app/unit:web/entry:route-app-index"}}}
{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:web/entry:task-app-build"}}}
"#
    );
}

/// Two provided ports of one entity with one slug both add their handler's
/// module, and a provided port whose slug a required one has adds it too;
/// one still taken, or with no handler, takes its entry's slug.
#[test]
fn two_ports_whose_handlers_share_a_name_take_their_modules() {
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {{"id":"app/unit:app/entry:route-app-a-show","kind":{{"route":{{"handler":{{"module":"app.a","name":"show"}},"method":"GET","path":"/a"}}}},"site":"app/unit:app/site:app-a-show-decorator-app-get","source":"extractor"}}
        {{"id":"app/unit:app/entry:route-app-b-show","kind":{{"route":{{"handler":{{"module":"app.b","name":"show"}},"method":"GET","path":"/b"}}}},"site":"app/unit:app/site:app-b-show-decorator-app-get","source":"extractor"}}
        {{"id":"app/unit:app/entry:route-app-c-store-item","kind":{{"route":{{"handler":{{"module":"app.c","name":"store_item"}},"method":"POST","path":"/c"}}}},"site":"app/unit:app/site:app-c-store-item-decorator-app-post","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-c-store-item-callee-s-get","site":"app/unit:app/site:app-c-store-item-callee-s-get","in":{{"module":"app.c","name":"store_item"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"source":"extractor"}}
        {{"id":"app/unit:app/entry:schedule-app-beat-tick","kind":{{"schedule":{{"runs":{{"handler":{{"module":"app","name":"Beat.tick"}}}},"every":1000}}}},"site":"app/unit:app/site:app-beat-tick-decorator-every","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-beat-tick-callee-s-get","site":"app/unit:app/site:app-beat-tick-callee-s-get","in":{{"module":"app","name":"Beat.tick"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"source":"extractor"}}
        {{"id":"app/unit:app/entry:schedule-store-item","kind":{{"schedule":{{"runs":{{"entry":"app/unit:app/entry:route-app-a-show"}},"name":"store-item","every":1000}}}},"site":"app/unit:app/site:app-write-receiver-app-conf-beat","source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/api/port:app-a-show","kind":{"provided":{"entry":"app/unit:app/entry:route-app-a-show"}}}
{"id":"app/api/port:app-b-show","kind":{"provided":{"entry":"app/unit:app/entry:route-app-b-show"}}}
{"id":"app/api/port:app-c-store-item","kind":{"provided":{"entry":"app/unit:app/entry:route-app-c-store-item"}}}
{"id":"app/api/port:store-item","kind":{"required":{"on":{"store":"app/db/store:item"},"effects":["app/unit:app/effect:app-c-store-item-callee-s-get"]}}}
{"id":"app/scheduler/port:entry-route-app-a-show","kind":{"required":{"on":{"entry":"app/unit:app/entry:route-app-a-show"}}}}
{"id":"app/scheduler/port:schedule-store-item","kind":{"provided":{"entry":"app/unit:app/entry:schedule-store-item"}}}
{"id":"app/scheduler/port:store-item","kind":{"required":{"on":{"store":"app/db/store:item"},"effects":["app/unit:app/effect:app-beat-tick-callee-s-get"]}}}
{"id":"app/scheduler/port:tick","kind":{"provided":{"entry":"app/unit:app/entry:schedule-app-beat-tick"}}}
"#
    );
}

#[test]
fn a_handlers_own_effects_are_required_ports_and_a_callees_are_not() {
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {TASK_BUILD}
        {{"id":"app/unit:app/entry:route-app-api-create","kind":{{"route":{{"handler":{{"module":"app.api","name":"create"}},"method":"POST","path":"/items"}}}},"site":"app/unit:app/site:app-api-create-decorator-app-post","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-get","site":"app/unit:app/site:app-api-create-callee-s-get","in":{{"module":"app.api","name":"create"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-add","site":"app/unit:app/site:app-api-create-callee-s-add","in":{{"module":"app.api","name":"create"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"insert":{{"site":"app/unit:app/site:app-api-create-callee-item"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-commit","site":"app/unit:app/site:app-api-create-callee-s-commit","in":{{"module":"app.api","name":"create"}},"kind":"flush","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-build-delay","site":"app/unit:app/site:app-api-create-callee-build-delay","in":{{"module":"app.api","name":"create"}},"kind":"send","on":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-post","site":"app/unit:app/site:app-api-create-callee-post","in":{{"module":"app.api","name":"create"}},"kind":"request","on":{{"config":"app/unit:app/config:webhook-url"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-publish","site":"app/unit:app/site:app-api-create-callee-publish","in":{{"module":"app.api","name":"create"}},"kind":"send","on":{{"named":"outbox"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-ghosts-get","site":"app/unit:app/site:app-api-create-callee-ghosts-get","in":{{"module":"app.api","name":"create"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Ghost"}}}}}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-audit-callee-s-add","site":"app/unit:app/site:app-api-audit-callee-s-add","in":{{"module":"app.api","name":"audit"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-s-get","site":"app/unit:app/site:app-jobs-build-callee-s-get","in":{{"module":"app.jobs","name":"build"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/api/port:config-webhook-url","kind":{"required":{"on":{"config":"app/unit:app/config:webhook-url"},"effects":["app/unit:app/effect:app-api-create-callee-post"]}}}
{"id":"app/api/port:create","kind":{"provided":{"entry":"app/unit:app/entry:route-app-api-create"}}}
{"id":"app/api/port:entry-task-app-jobs-build","kind":{"required":{"on":{"entry":"app/unit:app/entry:task-app-jobs-build"},"effects":["app/unit:app/effect:app-api-create-callee-build-delay"]}}}
{"id":"app/api/port:named-outbox","kind":{"required":{"on":{"named":"outbox"},"effects":["app/unit:app/effect:app-api-create-callee-publish"]}}}
{"id":"app/api/port:store-item","kind":{"required":{"on":{"store":"app/db/store:item"},"effects":["app/unit:app/effect:app-api-create-callee-s-add","app/unit:app/effect:app-api-create-callee-s-get"]}}}
{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}
{"id":"app/worker/port:store-item","kind":{"required":{"on":{"store":"app/db/store:item"},"effects":["app/unit:app/effect:app-jobs-build-callee-s-get"]}}}
"#
    );
}

#[test]
fn schedule_send_gets_a_required_port() {
    let mechanical = derived(&format!(
        r#"
        {TASK_BUILD}
        {{"id":"app/unit:app/entry:schedule-nightly","kind":{{"schedule":{{"runs":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"name":"nightly","every":86400000}}}},"site":"app/unit:app/site:app-jobs-write-receiver-app-conf-beat","source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/scheduler/port:entry-task-app-jobs-build","kind":{"required":{"on":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}}
{"id":"app/scheduler/port:nightly","kind":{"provided":{"entry":"app/unit:app/entry:schedule-nightly"}}}
{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}
"#
    );
}

/// A schedule's send and a handler's send on one entry share one port,
/// which keeps the handler's effect.
#[test]
fn a_schedule_send_keeps_the_effects_on_its_port() {
    let mechanical = derived(&format!(
        r#"
        {TASK_BUILD}
        {{"id":"app/unit:app/entry:schedule-nightly","kind":{{"schedule":{{"runs":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"name":"nightly","every":86400000}}}},"site":"app/unit:app/site:app-jobs-write-receiver-app-conf-beat","source":"extractor"}}
        {{"id":"app/unit:app/entry:schedule-app-beat-tick","kind":{{"schedule":{{"runs":{{"handler":{{"module":"app","name":"Beat.tick"}}}},"every":1000}}}},"site":"app/unit:app/site:app-beat-tick-decorator-every","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-beat-tick-callee-build-delay","site":"app/unit:app/site:app-beat-tick-callee-build-delay","in":{{"module":"app","name":"Beat.tick"}},"kind":"send","on":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/scheduler/port:entry-task-app-jobs-build","kind":{"required":{"on":{"entry":"app/unit:app/entry:task-app-jobs-build"},"effects":["app/unit:app/effect:app-beat-tick-callee-build-delay"]}}}
{"id":"app/scheduler/port:nightly","kind":{"provided":{"entry":"app/unit:app/entry:schedule-nightly"}}}
{"id":"app/scheduler/port:tick","kind":{"provided":{"entry":"app/unit:app/entry:schedule-app-beat-tick"}}}
{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}
"#
    );
}

/// A literal that gives no slug, or one another literal gives, names its
/// required port by its first effect, which touches no other target.
#[test]
fn a_named_target_with_no_slug_of_its_own_takes_its_first_effect() {
    let mechanical = derived(&format!(
        r#"
        {TASK_BUILD}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-send-0","site":"app/unit:app/site:app-jobs-build-callee-send-0","in":{{"module":"app.jobs","name":"build"}},"kind":"send","on":{{"named":"jobs"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-send-1","site":"app/unit:app/site:app-jobs-build-callee-send-1","in":{{"module":"app.jobs","name":"build"}},"kind":"send","on":{{"named":"Jobs"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-send-2","site":"app/unit:app/site:app-jobs-build-callee-send-2","in":{{"module":"app.jobs","name":"build"}},"kind":"send","on":{{"named":"42"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-send-3","site":"app/unit:app/site:app-jobs-build-callee-send-3","in":{{"module":"app.jobs","name":"build"}},"kind":"send","on":{{"named":"done"}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.ports),
        r#"{"id":"app/worker/port:build","kind":{"provided":{"entry":"app/unit:app/entry:task-app-jobs-build"}}}
{"id":"app/worker/port:named-app-jobs-build-callee-send-0","kind":{"required":{"on":{"named":"jobs"},"effects":["app/unit:app/effect:app-jobs-build-callee-send-0"]}}}
{"id":"app/worker/port:named-app-jobs-build-callee-send-1","kind":{"required":{"on":{"named":"Jobs"},"effects":["app/unit:app/effect:app-jobs-build-callee-send-1"]}}}
{"id":"app/worker/port:named-app-jobs-build-callee-send-2","kind":{"required":{"on":{"named":"42"},"effects":["app/unit:app/effect:app-jobs-build-callee-send-2"]}}}
{"id":"app/worker/port:named-done","kind":{"required":{"on":{"named":"done"},"effects":["app/unit:app/effect:app-jobs-build-callee-send-3"]}}}
"#
    );
}

/// A field whose name gives no slug, or the slug another field of its store
/// gives, is named by its field fact's slug; an insert in another unit
/// gives it nothing, though it builds a class of the same name.
#[test]
fn a_state_variable_with_no_slug_of_its_own_takes_its_fields() {
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {{"id":"app/unit:app/field:app-models-item-1","owner":{{"module":"app.models","name":"Item"}},"name":"_1","source":"extractor"}}
        {{"id":"app/unit:app/field:app-models-item-updated-at","owner":{{"module":"app.models","name":"Item"}},"name":"updated_at","source":"extractor"}}
        {{"id":"app/unit:app/field:app-models-item-upper-updated-at","owner":{{"module":"app.models","name":"Item"}},"name":"UPDATED_AT","source":"extractor"}}
        {{"id":"app/unit:other/effect:app-api-create-callee-s-add","site":"app/unit:other/site:app-api-create-callee-s-add","in":{{"module":"app.api","name":"create"}},"kind":"write","pending":true,"insert":{{"site":"app/unit:other/site:app-api-create-callee-item","values":[{{"field":"_1","value":{{"literal":"1"}}}}]}},"source":"extractor"}}
        {{"id":"app/unit:other/site:app-api-create-callee-item","kind":"callee","outcome":{{"resolved":{{"module":"app.models","name":"Item"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.state_vars),
        r#"{"id":"app/db/store:item/var:app-models-item-1","field":"app/unit:app/field:app-models-item-1"}
{"id":"app/db/store:item/var:app-models-item-updated-at","field":"app/unit:app/field:app-models-item-updated-at"}
{"id":"app/db/store:item/var:app-models-item-upper-updated-at","field":"app/unit:app/field:app-models-item-upper-updated-at"}
"#
    );
}

#[test]
fn stores_come_from_stored_classes_only() {
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {TASK_BUILD}
        {{"id":"app/unit:app/stored:app-models-order","class":{{"module":"app.models","name":"Order"}},"unique":["id"],"rule":"frame/rule:store-frame-store","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-s3-put","site":"app/unit:app/site:app-jobs-build-callee-s3-put","in":{{"module":"app.jobs","name":"build"}},"kind":"write","on":{{"config":"app/unit:app/config:bucket"}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-build-delay","site":"app/unit:app/site:app-jobs-build-callee-build-delay","in":{{"module":"app.jobs","name":"build"}},"kind":"send","on":{{"entry":"app/unit:app/entry:task-app-jobs-build"}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.stores),
        r#"{"id":"app/db/store:item","stored":"app/unit:app/stored:app-models-item"}
{"id":"app/db/store:order","stored":"app/unit:app/stored:app-models-order"}
"#
    );
    assert_eq!(
        jsonl::write(&mechanical.entities),
        r#"{"id":"app/db","kind":"system"}
{"id":"app/worker","kind":{"service":{"unit":"app/unit:app"}}}
"#
    );
    assert_eq!(
        anchored(&mechanical),
        [
            "app/db/store:item app/unit:app/stored:app-models-item",
            "app/db/store:order app/unit:app/stored:app-models-order",
            "app/worker/port:build app/unit:app/entry:task-app-jobs-build",
        ]
    );
}

#[test]
fn stored_classes_with_one_name_take_their_modules_then_their_units() {
    let mechanical = derived(
        r#"
        {"id":"app/unit:web/stored:app-a-item","class":{"module":"app.a","name":"Item"},"rule":"frame/rule:store-frame-store","source":"extractor"}
        {"id":"app/unit:web/stored:app-b-item","class":{"module":"app.b","name":"Item"},"rule":"frame/rule:store-frame-store","source":"extractor"}
        {"id":"app/unit:web/stored:app-models-order","class":{"module":"app.models","name":"Order"},"rule":"frame/rule:store-frame-store","source":"extractor"}
        {"id":"app/unit:admin/stored:app-models-order","class":{"module":"app.models","name":"Order"},"rule":"frame/rule:store-frame-store","source":"extractor"}
        "#,
    );
    assert_eq!(
        jsonl::write(&mechanical.stores),
        r#"{"id":"app/db/store:admin-app-models-order","stored":"app/unit:admin/stored:app-models-order"}
{"id":"app/db/store:app-a-item","stored":"app/unit:web/stored:app-a-item"}
{"id":"app/db/store:app-b-item","stored":"app/unit:web/stored:app-b-item"}
{"id":"app/db/store:web-app-models-order","stored":"app/unit:web/stored:app-models-order"}
"#
    );
}

#[test]
fn a_tracked_field_is_a_state_variable_with_its_domain() {
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {{"id":"app/unit:app/stored:app-models-order","class":{{"module":"app.models","name":"Order"}},"rule":"frame/rule:store-frame-store","source":"extractor"}}
        {{"id":"app/unit:app/field:app-models-item-status","owner":{{"module":"app.models","name":"Item"}},"name":"status","writes":["app/unit:app/effect:app-jobs-build-write-receiver-item-status-0","app/unit:app/effect:app-jobs-build-write-receiver-item-status-1","app/unit:app/effect:app-jobs-build-write-receiver-item-status-2"],"source":"extractor"}}
        {{"id":"app/unit:app/field:app-models-item-updated-at","owner":{{"module":"app.models","name":"Item"}},"name":"updated_at","implicit":"frame/rule:store-frame-store","source":"extractor"}}
        {{"id":"app/unit:app/field:app-models-loose-status","owner":{{"module":"app.models","name":"Loose"}},"name":"status","source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-write-receiver-item-status-0","site":"app/unit:app/site:app-jobs-build-write-receiver-item-status-0","in":{{"module":"app.jobs","name":"build"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}},"values":[{{"member":{{"module":"app.models","name":"Status.RUNNING"}}}}],"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-write-receiver-item-status-1","site":"app/unit:app/site:app-jobs-build-write-receiver-item-status-1","in":{{"module":"app.jobs","name":"build"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}},"values":[{{"member":{{"module":"app.models","name":"Status.DONE"}}}},{{"literal":"\"lost\""}}],"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-write-receiver-item-status-2","site":"app/unit:app/site:app-jobs-build-write-receiver-item-status-2","in":{{"module":"app.jobs","name":"build"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-add-0","site":"app/unit:app/site:app-api-create-callee-s-add-0","in":{{"module":"app.api","name":"create"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"insert":{{"site":"app/unit:app/site:app-api-create-callee-item","values":[{{"field":"name","value":{{"literal":"\"new\""}}}},{{"field":"status","value":{{"member":{{"module":"app.models","name":"Status.PENDING"}}}},"default":true}}]}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-add-1","site":"app/unit:app/site:app-api-create-callee-s-add-1","in":{{"module":"app.api","name":"create"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Order"}}}}}},"insert":{{"site":"app/unit:app/site:app-api-create-callee-order","values":[{{"field":"status","value":{{"literal":"\"open\""}}}}]}},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-api-create-callee-s-add-2","site":"app/unit:app/site:app-api-create-callee-s-add-2","in":{{"module":"app.api","name":"create"}},"kind":"write","pending":true,"insert":{{"site":"app/unit:app/site:app-api-create-callee-make","values":[{{"field":"status","value":{{"literal":"\"unknown\""}}}}]}},"source":"extractor"}}
        {{"id":"app/unit:app/site:app-api-create-callee-item","kind":"callee","outcome":{{"resolved":{{"module":"app.models","name":"Item"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}
        {{"id":"app/unit:app/site:app-api-create-callee-order","kind":"callee","outcome":{{"resolved":{{"module":"app.models","name":"Order"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}
        {{"id":"app/unit:app/site:app-api-create-callee-make","kind":"callee","outcome":{{"unresolved":{{"reason":"dynamic"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}
        "#
    ));
    assert_eq!(
        jsonl::write(&mechanical.state_vars),
        r#"{"id":"app/db/store:item/var:status","field":"app/unit:app/field:app-models-item-status","domain":[{"member":{"module":"app.models","name":"Status.DONE"}},{"member":{"module":"app.models","name":"Status.PENDING"}},{"member":{"module":"app.models","name":"Status.RUNNING"}},{"literal":"\"lost\""}]}
{"id":"app/db/store:item/var:updated-at","field":"app/unit:app/field:app-models-item-updated-at"}
"#
    );
    assert_eq!(
        anchored(&mechanical),
        [
            "app/db/store:item app/unit:app/stored:app-models-item",
            "app/db/store:item/var:status app/unit:app/field:app-models-item-status",
            "app/db/store:item/var:updated-at app/unit:app/field:app-models-item-updated-at",
            "app/db/store:order app/unit:app/stored:app-models-order",
        ]
    );
}

#[test]
fn a_comparison_with_a_tracked_field_adds_its_values_to_the_domain() {
    let compares = |class: &str, field: &str, value: &str| {
        format!(
            r#""compares":{{"store":{{"class":{{"module":"app.models","name":"{class}"}},"field":"{field}"}},"op":"eq","values":[{value}]}}"#
        )
    };
    let failed = r#"{"member":{"module":"app.models","name":"Status.FAILED"}}"#;
    let mechanical = derived(&format!(
        r#"
        {STORED_ITEM}
        {{"id":"app/unit:app/field:app-models-item-status","owner":{{"module":"app.models","name":"Item"}},"name":"status","source":"extractor"}}
        {{"id":"app/unit:app/ob:app-jobs-build-condition-item-status-status-failed","in":{{"module":"app.jobs","name":"build"}},"kind":"condition","text":"item.status == Status.FAILED",{},"source":"extractor"}}
        {{"id":"app/unit:app/ob:app-jobs-build-condition-item-name-x","in":{{"module":"app.jobs","name":"build"}},"kind":"condition","text":"item.name == \"x\"",{},"source":"extractor"}}
        {{"id":"app/unit:app/ob:app-jobs-build-condition-order-status-x","in":{{"module":"app.jobs","name":"build"}},"kind":"condition","text":"order.status == \"x\"",{},"source":"extractor"}}
        {{"id":"app/unit:app/effect:app-jobs-build-callee-query-filter-all","site":"app/unit:app/site:app-jobs-build-callee-query-filter-all","in":{{"module":"app.jobs","name":"build"}},"kind":"read","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"filters":[{{"text":"Item.status == \"lost\"",{}}},{{"text":"ready"}}],"source":"extractor"}}
        "#,
        compares("Item", "status", failed),
        compares("Item", "name", r#"{"literal":"\"x\""}"#),
        compares("Order", "status", r#"{"literal":"\"x\""}"#),
        compares("Item", "status", r#"{"literal":"\"lost\""}"#),
    ));
    assert_eq!(
        jsonl::write(&mechanical.state_vars),
        r#"{"id":"app/db/store:item/var:status","field":"app/unit:app/field:app-models-item-status","domain":[{"member":{"module":"app.models","name":"Status.FAILED"}},{"literal":"\"lost\""}]}
"#
    );
}
