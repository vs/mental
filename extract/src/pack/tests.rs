use super::*;

/// The reason `text` does not read, or `ok` with each rule's ID and kind.
#[track_caller]
fn check(text: &str) -> String {
    match read_declaration("lib.toml", text) {
        Ok(declared) => declared
            .rules
            .iter()
            .map(|rule| rule.id.as_str().to_owned())
            .collect::<Vec<_>>()
            .join("\n"),
        Err(error) => {
            assert_eq!(error.file, "lib.toml");
            error.reason
        }
    }
}

/// A closed declaration's head, before its rules.
const HEAD: &str = "package = \"lib\"\nversions = \">=1\"\nclosed = true\n";

/// A declaration's head that says neither closed nor inert.
const OPEN: &str = "package = \"lib\"\nversions = \">=1\"\n";

#[test]
fn a_declaration_with_one_rule_of_each_kind_reads() {
    let text = format!(
        "{HEAD}\
         [[slot]]\nsymbol = \"lib.app:App.route\"\nentry = \"route\"\nhandler = \"decorated\"\nmethod = \"GET\"\npath = \"arg:0\"\nrouter = \"receiver\"\n\
         [[slot]]\nsymbol = \"lib.app:App.task\"\nentry = \"task\"\nhandler = \"decorated\"\nretry_delay = {{ from = \"kw:delay\", unit = \"s\" }}\n\
         [[slot]]\nsymbol = \"lib.app:App.conf\"\nmember = \"beat\"\nentry = \"schedule\"\neach = \"assigned\"\nname = \"key\"\nruns = \"item:task\"\nevery = {{ from = \"item:every\", unit = \"ms\" }}\n\
         [[slot]]\nsymbol = \"lib.cli:Group.command\"\nentry = \"command\"\nhandler = \"decorated\"\nname = \"decorated:name\"\n\
         [[effect]]\nsymbol = \"@client\"\nmember = \"put\"\neffect = \"write\"\npending = true\non = \"kw:Bucket\"\nraises = [\"lib.errors:Failed\"]\n\
         [[store]]\nsymbol = \"lib.orm:base\"\nfield = \"lib.orm:Column\"\nwritten_by = \"kw:onupdate\"\n\
         [[type]]\nsymbol = \"lib:client\"\ngives = \"@client\"\nto = \"result\"\nwhen = {{ from = \"arg:0\", equals = \"s3\" }}\n\
         [[config]]\nsymbol = \"lib.env:read\"\naccess = \"call\"\nname = \"arg:0\"\nrequired = false\n\
         [[setting]]\nsymbol = \"lib.orm:maker\"\nname = \"expire\"\nvalue = \"kw:expire\"\n\
         [[setting]]\nsymbol = \"lib.app:App.conf\"\nmember = \"acks\"\nvalue = \"assigned\"\n"
    );
    assert_eq!(
        check(&text),
        "lib/rule:config-lib-env-read\n\
         lib/rule:effect-client-put\n\
         lib/rule:setting-lib-app-app-conf-acks\n\
         lib/rule:setting-lib-orm-maker-expire\n\
         lib/rule:slot-lib-app-app-conf-beat\n\
         lib/rule:slot-lib-app-app-route\n\
         lib/rule:slot-lib-app-app-task\n\
         lib/rule:slot-lib-cli-group-command\n\
         lib/rule:store-lib-orm-base\n\
         lib/rule:type-lib-client-result-client"
    );
}

#[test]
fn an_inert_package_reads_and_takes_no_rules() {
    let declared = read_declaration("lib.toml", &format!("{OPEN}inert = true\n")).unwrap();
    assert!(declared.inert && !declared.closed && declared.rules.is_empty());
    assert_eq!(
        check(&format!(
            "{OPEN}inert = true\n[[effect]]\nsymbol = \"lib:f\"\neffect = \"clock\"\n"
        )),
        "an inert package has no rules; drop `inert` or the rules"
    );
}

#[test]
fn two_rules_on_one_symbol_are_told_apart_by_their_target_and_type_or_they_collide() {
    let client = |gives: &str, equals: &str| {
        format!(
            "[[type]]\nsymbol = \"lib:client\"\ngives = \"{gives}\"\nto = \"result\"\nwhen = {{ from = \"arg:0\", equals = \"{equals}\" }}\n"
        )
    };
    assert_eq!(
        check(&format!(
            "{HEAD}{}{}",
            client("@s3-client", "s3"),
            client("@sqs-client", "sqs")
        )),
        "lib/rule:type-lib-client-result-s3-client\nlib/rule:type-lib-client-result-sqs-client"
    );
    let typed = |to: &str| {
        format!("[[type]]\nsymbol = \"lib:task\"\ngives = \"lib:Task\"\nto = \"{to}\"\n")
    };
    assert_eq!(
        check(&format!("{HEAD}{}{}", typed("decorated"), typed("param:0"))),
        "lib/rule:type-lib-task-decorated-lib-task\nlib/rule:type-lib-task-param-0-lib-task"
    );
    assert_eq!(
        check(&format!("{HEAD}{}{}", typed("result"), typed("result"))),
        "two rules have the ID `lib/rule:type-lib-task-result-lib-task`; give one of them another \
         symbol, member, target or type"
    );
}

#[test]
fn a_malformed_symbol_or_pack_type_is_rejected() {
    let effect =
        |symbol: &str| format!("{HEAD}[[effect]]\nsymbol = \"{symbol}\"\neffect = \"clock\"\n");
    for bad in [
        "lib", "lib:", ":f", "lib:f.", "lib:1f", "lib-x:f", "lib:f g",
    ] {
        assert_eq!(
            check(&effect(bad)),
            format!(
                "`{bad}` is no symbol; write it as the checker names it, `module:qualified.name`"
            ),
            "{bad}"
        );
    }
    for bad in ["@", "@S3", "@s3_client"] {
        assert_eq!(
            check(&effect(bad)),
            format!("`{bad}` is no pack type; write it as `@` and a slug, as `@s3-client`"),
            "{bad}"
        );
    }
    assert_eq!(
        check(&format!(
            "{HEAD}[[effect]]\nsymbol = \"lib:f\"\neffect = \"read\"\nraises = [\"Oops\"]\n"
        )),
        "`Oops` is no symbol; write it as the checker names it, `module:qualified.name`"
    );
    assert_eq!(
        check(&format!(
            "{HEAD}[[store]]\nsymbol = \"lib:base\"\nfield = \"Column\"\n"
        )),
        "`Column` is no symbol; write it as the checker names it, `module:qualified.name`"
    );
    assert_eq!(
        check(&format!(
            "{HEAD}[[type]]\nsymbol = \"lib:f\"\ngives = \"T\"\nto = \"result\"\n"
        )),
        "`T` is no symbol; write it as the checker names it, `module:qualified.name`"
    );
}

#[test]
fn a_slot_takes_exactly_the_fields_of_its_entry() {
    let slot = |entry: &str, fields: &str| {
        format!("{HEAD}[[slot]]\nsymbol = \"lib:s\"\nentry = \"{entry}\"\n{fields}")
    };
    assert_eq!(
        check(&slot(
            "route",
            "handler = \"decorated\"\nmethod = \"GET\"\npath = \"arg:0\"\nqueue = \"arg:1\"\n"
        )),
        "a route slot on `lib:s` takes no `queue`"
    );
    assert_eq!(
        check(&slot(
            "route",
            "handler = \"decorated\"\npath = \"arg:0\"\n"
        )),
        "a route slot on `lib:s` needs `method`"
    );
    assert_eq!(
        check(&slot("route", "method = \"GET\"\npath = \"arg:0\"\n")),
        "a route slot on `lib:s` needs `handler`"
    );
    assert_eq!(
        check(&slot(
            "task",
            "handler = \"decorated\"\nrouter = \"receiver\"\n"
        )),
        "a task slot on `lib:s` takes no `router`"
    );
    assert_eq!(
        check(&slot("task", "name = \"decorated\"\n")),
        "a task slot on `lib:s` needs `handler`"
    );
    assert_eq!(
        check(&slot(
            "schedule",
            "each = \"assigned\"\nname = \"key\"\nruns = \"item:task\"\n"
        )),
        "a schedule slot on `lib:s` needs `every`"
    );
    assert_eq!(
        check(&slot(
            "schedule",
            "name = \"key\"\nruns = \"item:task\"\nevery = { from = \"item:e\", unit = \"s\" }\n"
        )),
        "a schedule slot on `lib:s` needs `each`"
    );
    assert_eq!(
        check(&slot("command", "handler = \"decorated\"\n")),
        "a command slot on `lib:s` needs `name`"
    );
}

#[test]
fn a_setting_needs_a_name_or_a_member() {
    assert_eq!(
        check(&format!(
            "{HEAD}[[setting]]\nsymbol = \"lib:maker\"\nvalue = \"kw:x\"\n"
        )),
        "the setting on `lib:maker` has no name; give it a `name` or a `member`"
    );
}

#[test]
fn the_package_is_a_normalized_name() {
    assert_eq!(
        check("package = \"SQLAlchemy\"\nversions = \">=1\"\nclosed = true\n"),
        "`SQLAlchemy` is no normalized package name"
    );
    assert_eq!(
        check("package = \"stdlib\"\nversions = \">=3.12\"\ninert = true\n"),
        ""
    );
}

#[test]
fn a_toml_error_names_its_line() {
    assert_eq!(
        check(&format!(
            "{HEAD}[[effect]]\nsymbol = \"lib:f\"\neffect = \"read\"\n[[effect]]\nsymbol = \"lib:g\"\n"
        )),
        "line 7: missing field `effect`"
    );
}

#[test]
fn what_toml_or_its_fields_reject_is_reported() {
    assert_eq!(
        check("package = \"lib\"\nversions = \"5\"\n"),
        "`5` is no version range; write clauses such as `>=5.3, <6`, each one of >=, <=, >, <, == \
         or != and a release of dotted numbers"
    );
    assert_eq!(
        check(&format!("{HEAD}color = 1\n")),
        "line 4: unknown field `color`, expected one of `package`, `versions`, `closed`, `inert`, \
         `slot`, `effect`, `store`, `type`, `config`, `setting`"
    );
    assert_eq!(
        check(&format!(
            "{HEAD}[[effect]]\nsymbol = \"lib:f\"\neffect = \"db.write\"\n"
        )),
        "line 6: unknown variant `db.write`, expected one of `read`, `write`, `flush`, `send`, \
         `request`, `clock`, `random`"
    );
    assert_eq!(
        check(&format!(
            "{HEAD}[[config]]\nsymbol = \"lib:f\"\naccess = \"call\"\nname = \"args:0\"\nrequired = true\n"
        )),
        "line 7: `args:0` is not a selector; the selectors are arg:<i>, kw:<name>, receiver, \
         origin:arg:<i>, decorated, decorated:name, param:<i>, result, assigned, key and \
         item:<key>"
    );
}

#[test]
fn a_declaration_error_names_its_file_and_the_fix() {
    let error = read_declaration("lib.toml", "package = 1").unwrap_err();
    assert_eq!(
        error.to_string(),
        format!(
            "the declaration `lib.toml` does not read: {}; correct it, as the declarations of \
             `packs/` are part of mentalc",
            error.reason
        )
    );
}

#[test]
fn a_declaration_says_whether_it_is_closed_or_inert() {
    assert_eq!(
        check(&format!(
            "{OPEN}[[effect]]\nsymbol = \"lib:f\"\neffect = \"clock\"\n"
        )),
        "say `closed = true` when the rules list every effect and slot of the package, or \
         `inert = true` when it has none: a declaration that is neither is not read yet"
    );
}
