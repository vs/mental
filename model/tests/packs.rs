//! The JSONL format of a pack's own records, frozen: the pack record and a
//! rule of every kind, with every form of each field. A change here is a
//! change of the format.

use mental_model::{Pack, Rule, jsonl};

const PACKS: &str = r#"{"id":"celery","ecosystem":"python","package":"celery","version":"5.7.0","generator":"9f2c","class":"modelled","closed":true,"source":"extractor"}
{"id":"kombu","ecosystem":"python","package":"kombu","version":"5.7.0","generator":"9f2c","class":"inert","source":"extractor"}
{"id":"postgres","ecosystem":"python","package":"postgres","generator":"9f2c","class":"modelled","source":"extractor"}
"#;

const RULES: &str = r#"{"id":"lib/rule:config-os-environ","symbol":{"definition":{"module":"os","name":"environ"}},"kind":{"config":{"access":"subscript","name":"key","required":true}},"source":"extractor"}
{"id":"lib/rule:config-os-getenv","symbol":{"definition":{"module":"os","name":"getenv"}},"kind":{"config":{"access":"call","name":"arg:0","required":false}},"source":"extractor"}
{"id":"lib/rule:effect-lib-api-post","symbol":{"definition":{"module":"lib.api","name":"post"}},"kind":{"effect":{"effect":"request","on":"arg:0","timeout":{"from":"kw:timeout","unit":"s"}}},"source":"extractor"}
{"id":"lib/rule:effect-lib-query-query-all","symbol":{"definition":{"module":"lib.query","name":"Query.all"}},"kind":{"effect":{"effect":"read","on":"origin:arg:0","rows":"many","lock":"chain:with_for_update"}},"source":"extractor"}
{"id":"lib/rule:effect-lib-session-session-add","symbol":{"definition":{"module":"lib.session","name":"Session.add"}},"kind":{"effect":{"effect":"write","pending":true,"on":"arg:0","inserts":"arg:0"}},"source":"extractor"}
{"id":"lib/rule:effect-lib-session-session-commit","symbol":{"definition":{"module":"lib.session","name":"Session.commit"}},"kind":{"effect":{"effect":"flush"}},"source":"extractor"}
{"id":"lib/rule:effect-lib-session-session-get","symbol":{"definition":{"module":"lib.session","name":"Session.get"}},"kind":{"effect":{"effect":"read","on":"arg:0","rows":"one","lock":"kw:with_for_update"}},"source":"extractor"}
{"id":"lib/rule:effect-lib-task-task-delay","symbol":{"definition":{"module":"lib.task","name":"Task.delay"}},"kind":{"effect":{"effect":"send","on":"receiver","raises":[{"module":"lib.errors","name":"Down"},{"module":"lib.errors","name":"Refused"}]}},"source":"extractor"}
{"id":"lib/rule:effect-s3-client-put-object","symbol":{"pack-type":"s3-client"},"member":"put_object","kind":{"effect":{"effect":"write","on":"kw:Bucket","timeout":{"from":"kw:wait","unit":"ms"}}},"source":"extractor"}
{"id":"lib/rule:setting-lib-app-app-conf-acks","symbol":{"definition":{"module":"lib.app","name":"App.conf"}},"member":"acks","kind":{"setting":{"name":"acks","value":"assigned","means":"late-ack"}},"source":"extractor"}
{"id":"lib/rule:setting-lib-engine-create-isolation-level","symbol":{"definition":{"module":"lib.engine","name":"create"}},"kind":{"setting":{"name":"isolation_level","value":"kw:isolation_level","means":"isolation","raises":{"module":"lib.errors","name":"Operational"}}},"source":"extractor"}
{"id":"lib/rule:slot-lib-app-app-conf-beat","symbol":{"definition":{"module":"lib.app","name":"App.conf"}},"member":"beat","kind":{"slot":{"schedule":{"each":"assigned","name":"key","runs":"item:task","every":{"from":"item:schedule","unit":"s"}}}},"source":"extractor"}
{"id":"lib/rule:slot-lib-app-app-get","symbol":{"definition":{"module":"lib.app","name":"App.get"}},"kind":{"slot":{"route":{"handler":"decorated","method":"GET","path":"arg:0","router":"receiver"}}},"source":"extractor"}
{"id":"lib/rule:slot-lib-app-app-task","symbol":{"definition":{"module":"lib.app","name":"App.task"}},"kind":{"slot":{"task":{"handler":"decorated","name":"decorated","queue":"kw:queue","bound":"kw:bind","max_retries":"kw:max_retries","retry_delay":{"from":"kw:delay","unit":"s"},"delivery":"at-most-once"}}},"source":"extractor"}
{"id":"lib/rule:slot-lib-cli-group-command","symbol":{"definition":{"module":"lib.cli","name":"Group.command"}},"kind":{"slot":{"command":{"handler":"decorated","name":"decorated:name","group":"receiver"}}},"source":"extractor"}
{"id":"lib/rule:slot-lib-cli-group-run","symbol":{"definition":{"module":"lib.cli","name":"Group.run"}},"kind":{"slot":{"command":{"handler":"decorated","name":"arg:0"}}},"source":"extractor"}
{"id":"lib/rule:store-lib-orm-base","symbol":{"definition":{"module":"lib.orm","name":"base"}},"kind":{"store":{"field":{"module":"lib.orm","name":"Column"},"abstract_by":"__abstract__","written_by":"kw:onupdate","default_by":"kw:default","key_by":"kw:primary_key","unique_by":["kw:unique"],"unique_raises":{"module":"lib.errors","name":"Integrity"},"version_by":{"attribute":"__mapper_args__","key":"version_id_col"},"version_raises":{"module":"lib.errors","name":"Stale"}}},"source":"extractor"}
{"id":"lib/rule:type-lib-client-result-s3-client","symbol":{"definition":{"module":"lib","name":"client"}},"kind":{"type":{"gives":{"pack-type":"s3-client"},"to":"result","when":{"from":"arg:0","equals":"s3"}}},"source":"extractor"}
{"id":"lib/rule:type-lib-task-param-0-lib-task-task","symbol":{"definition":{"module":"lib","name":"task"}},"kind":{"type":{"gives":{"definition":{"module":"lib.task","name":"Task"}},"to":"param:0","when":{"from":"kw:bind"}}},"source":"extractor"}
{"id":"postgres/rule:setting-isolation-level","kind":{"setting":{"name":"isolation_level","value":"read-committed","means":"isolation"}},"source":"extractor"}
"#;

#[test]
fn packs_read_and_write_back_to_the_same_bytes() {
    let packs = jsonl::read::<Pack>(PACKS).unwrap();
    assert_eq!(packs.len(), 3);
    assert_eq!(jsonl::write(&packs), PACKS);
}

#[test]
fn rules_of_every_kind_read_and_write_back_to_the_same_bytes() {
    let rules = jsonl::read::<Rule>(RULES).unwrap();
    assert_eq!(rules.len(), 20);
    assert_eq!(jsonl::write(&rules), RULES);
}

#[track_caller]
fn check(line: &str) -> String {
    match jsonl::read::<Rule>(&format!("{line}\n")) {
        Ok(_) => "ok".to_owned(),
        Err(error) => error.to_string(),
    }
}

#[test]
fn a_closed_list_of_a_rule_rejects_what_it_does_not_hold() {
    let rule = |kind: &str| {
        format!(
            r#"{{"id":"lib/rule:x","symbol":{{"definition":{{"module":"lib","name":"f"}}}},"kind":{kind},"source":"extractor"}}"#
        )
    };
    assert_eq!(
        check(&rule(r#"{"inert":{}}"#)),
        "line 1, column 86: unknown variant `inert`, expected one of `slot`, `effect`, `store`, `type`, `config`, `setting`"
    );
    assert_eq!(
        check(&rule(r#"{"slot":{"timer":{}}}"#)),
        "line 1, column 94: unknown variant `timer`, expected one of `route`, `task`, `schedule`, `command`"
    );
    assert_eq!(
        check(&rule(
            r#"{"config":{"access":"read","name":"key","required":true}}"#
        )),
        "line 1, column 104: unknown variant `read`, expected `call` or `subscript`"
    );
    assert_eq!(
        check(&rule(
            r#"{"effect":{"effect":"read","timeout":{"from":"kw:t","unit":"min"}}}"#
        )),
        "line 1, column 142: unknown variant `min`, expected `s` or `ms`"
    );
    assert_eq!(
        check(
            r#"{"id":"lib/rule:x","symbol":{"stub":"f"},"kind":{"effect":{"effect":"read"}},"source":"extractor"}"#
        ),
        "line 1, column 35: unknown variant `stub`, expected `definition` or `pack-type`"
    );
    assert_eq!(
        check(&rule(
            r#"{"setting":{"name":"x","value":"kw:x","means":"timeout"}}"#
        )),
        "line 1, column 133: unknown variant `timeout`, expected `isolation` or `late-ack`"
    );
    assert_eq!(
        check(&rule(r#"{"slot":{"task":{"handler":"decorated"}}}"#)),
        "line 1, column 117: missing field `delivery`"
    );
    assert_eq!(
        check(&rule(
            r#"{"slot":{"task":{"handler":"decorated","delivery":"exactly-once"}}}"#
        )),
        "line 1, column 142: unknown variant `exactly-once`, expected `at-most-once` or `at-least-once`"
    );
    assert_eq!(
        check(&rule(r#"{"setting":{"name":"x","value":"snapshot"}}"#)),
        "line 1, column 120: `snapshot` is neither a selector nor an isolation level; the \
         selectors are arg:<i>, kw:<name>, receiver, origin:arg:<i>, chain:<member>, decorated, \
         decorated:name, param:<i>, result, assigned, key and item:<key>, and the levels \
         read-uncommitted, read-committed, repeatable-read, serializable and autocommit"
    );
}
