use super::*;

/// Parses `text` directly and through serde, which must agree, and returns
/// `ok` or the error message.
#[track_caller]
fn check(text: &str) -> String {
    let json = serde_json::to_string(text).unwrap();
    match (
        text.parse::<Selector>(),
        serde_json::from_str::<Selector>(&json),
    ) {
        (Ok(selector), Ok(through_serde)) => {
            assert_eq!(selector, through_serde);
            assert_eq!(selector.to_string(), text);
            assert_eq!(serde_json::to_string(&selector).unwrap(), json);
            "ok".to_owned()
        }
        (Err(error), Err(through_serde)) => {
            assert_eq!(through_serde.to_string(), error.to_string());
            error.to_string()
        }
        (direct, through_serde) => panic!("parse gave {direct:?}, serde gave {through_serde:?}"),
    }
}

#[test]
fn every_selector_reads_back_as_written() {
    for text in [
        "arg:0",
        "arg:12",
        "kw:default_retry_delay",
        "kw:Bucket",
        "receiver",
        "origin:arg:0",
        "decorated",
        "decorated:name",
        "param:0",
        "result",
        "assigned",
        "key",
        "item:task",
        "chain:filter_by",
        "kw:_x1",
        "arg:4294967295",
    ] {
        assert_eq!(check(text), "ok", "{text}");
    }
}

#[test]
fn a_text_that_is_no_selector_is_rejected_whole() {
    for text in [
        "",
        "arg",
        "arg:",
        "arg:01",
        "arg:-1",
        "arg:+1",
        "arg:x",
        "arg:99999999999",
        "kw:",
        "kw:1x",
        "kw:a-b",
        "kw:a b",
        "item:",
        "origin:arg:",
        "origin:0",
        "param:",
        "Receiver",
        "decorated:path",
        "arg:0 ",
        "arg:4294967296",
        "param:01",
        "origin:arg:01",
        "chain:",
        "chain:a.b",
    ] {
        assert_eq!(
            check(text),
            format!(
                "`{text}` is not a selector; the selectors are arg:<i>, kw:<name>, receiver, \
                 origin:arg:<i>, chain:<member>, decorated, decorated:name, param:<i>, result, \
                 assigned, key and item:<key>"
            ),
            "{text}"
        );
    }
}

#[test]
fn a_route_slot_takes_a_router_selector() {
    let slot = |router: &str| {
        format!(
            r#"{{"route":{{"handler":"decorated","method":"GET","path":"arg:0","router":"{router}"}}}}"#
        )
    };
    let read: Slot = serde_json::from_str(&slot("receiver")).unwrap();
    assert_eq!(serde_json::to_string(&read).unwrap(), slot("receiver"));
    assert_eq!(
        serde_json::from_str::<Slot>(&slot("kw:x"))
            .unwrap_err()
            .to_string(),
        "unknown variant `kw:x`, expected `receiver` at line 1 column 77"
    );
}

/// A setting's value is a selector where the code gives it, or on a
/// database's rule its default level; the two lists share no word.
#[test]
fn a_setting_value_is_a_selector_or_a_level() {
    for (text, value) in [
        (
            "\"kw:isolation_level\"",
            SettingValue::From(Selector::Kw("isolation_level".to_owned())),
        ),
        ("\"assigned\"", SettingValue::From(Selector::Assigned)),
        (
            "\"read-committed\"",
            SettingValue::Level(IsolationLevel::ReadCommitted),
        ),
        (
            "\"autocommit\"",
            SettingValue::Level(IsolationLevel::Autocommit),
        ),
    ] {
        let read: SettingValue = serde_json::from_str(text).unwrap();
        assert_eq!(read, value, "{text}");
        assert_eq!(serde_json::to_string(&read).unwrap(), text);
    }
    assert_eq!(
        serde_json::from_str::<SettingValue>("\"READ COMMITTED\"")
            .unwrap_err()
            .to_string(),
        "`READ COMMITTED` is neither a selector nor an isolation level; the selectors are \
         arg:<i>, kw:<name>, receiver, origin:arg:<i>, chain:<member>, decorated, \
         decorated:name, param:<i>, result, assigned, key and item:<key>, and the levels read-uncommitted, read-committed, \
         repeatable-read, serializable and autocommit"
    );
}
