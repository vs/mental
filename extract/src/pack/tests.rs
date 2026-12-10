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
         [[slot]]\nsymbol = \"lib.app:App.task\"\nentry = \"task\"\nhandler = \"decorated\"\ndelivery = \"at-most-once\"\nretry_delay = {{ from = \"kw:delay\", unit = \"s\" }}\n\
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
    for raises in ["unique_raises", "version_raises"] {
        assert_eq!(
            check(&format!(
                "{HEAD}[[store]]\nsymbol = \"lib:base\"\nfield = \"lib:Column\"\n{raises} = \"Oops\"\n"
            )),
            "`Oops` is no symbol; write it as the checker names it, `module:qualified.name`",
            "{raises}"
        );
    }
    assert_eq!(
        check(&format!(
            "{HEAD}[[setting]]\nsymbol = \"lib:f\"\nname = \"level\"\nvalue = \"kw:level\"\nraises = \"Oops\"\n"
        )),
        "`Oops` is no symbol; write it as the checker names it, `module:qualified.name`"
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

/// A task slot states how often a message reaches its handler: the
/// extractor never guesses a delivery (specification 6.6).
#[test]
fn task_slot_without_delivery_fails() {
    let text =
        format!("{HEAD}[[slot]]\nsymbol = \"lib:s\"\nentry = \"task\"\nhandler = \"decorated\"\n");
    let error = read_declaration("packs/python/lib.toml", &text).unwrap_err();
    assert_eq!(error.file, "packs/python/lib.toml");
    assert_eq!(
        error.reason,
        "a task slot on `lib:s` needs `delivery`: `at-most-once` when the library acknowledges \
         a message on receipt, `at-least-once` when it acknowledges once the handler ends"
    );
    assert!(error.to_string().contains("`packs/python/lib.toml`"));
    assert_eq!(
        check(&format!(
            "{HEAD}[[slot]]\nsymbol = \"lib:s\"\nentry = \"command\"\nhandler = \"decorated\"\nname = \"decorated:name\"\ndelivery = \"at-most-once\"\n"
        )),
        "a command slot on `lib:s` takes no `delivery`"
    );
    assert_eq!(
        check(&format!(
            "{HEAD}[[slot]]\nsymbol = \"lib:s\"\nentry = \"task\"\nhandler = \"decorated\"\ndelivery = \"exactly-once\"\n"
        )),
        "line 8: unknown variant `exactly-once`, expected `at-most-once` or `at-least-once`"
    );
}

/// `late-ack` names the option that acknowledges a task's message once its
/// handler ends; an unknown meaning does not read.
#[test]
fn late_ack_means_is_read() {
    let setting = |means: &str| {
        format!(
            "{HEAD}[[setting]]\nsymbol = \"lib.app:App.conf\"\nmember = \"acks_late\"\nvalue = \"assigned\"\nmeans = \"{means}\"\n"
        )
    };
    let declared = read_declaration("lib.toml", &setting("late-ack")).unwrap();
    assert_eq!(
        declared.rules[0].kind,
        RuleKind::Setting {
            name: "acks_late".to_owned(),
            value: SettingValue::From(Selector::Assigned),
            means: Some(Means::LateAck),
            raises: None,
        }
    );
    assert_eq!(
        check(&setting("acks")),
        "line 8: unknown variant `acks`, expected `isolation` or `late-ack`"
    );
}

/// One option says when a package acknowledges a task's message, so the
/// late-ack settings of a declaration share one name: two would leave the
/// tasks' delivery to whichever the code writes, and none is guessed.
#[test]
fn late_ack_settings_share_one_name() {
    let setting = |member: &str| {
        format!(
            "[[setting]]\nsymbol = \"lib.app:App.conf\"\nmember = \"{member}\"\nvalue = \"assigned\"\nmeans = \"late-ack\"\n"
        )
    };
    let update = "[[setting]]\nsymbol = \"lib.app:App.update\"\nname = \"acks_late\"\nvalue = \"kw:acks_late\"\nmeans = \"late-ack\"\n";
    let one_name = format!("{HEAD}{}{update}", setting("acks_late"));
    assert_eq!(
        read_declaration("lib.toml", &one_name).unwrap().rules.len(),
        2
    );
    assert_eq!(
        check(&format!(
            "{HEAD}{}{}",
            setting("acks_late"),
            setting("acks")
        )),
        "the `late-ack` settings name more than one option, `acks` and `acks_late`; give them one \
         `name`, as one option says when the package acknowledges a task's message"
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
        "line 4: unknown field `color`, expected one of `package`, `versions`, `database`, \
         `isolation`, `closed`, `inert`, `slot`, `effect`, `store`, `type`, `config`, `setting`"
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
         origin:arg:<i>, chain:<member>, decorated, decorated:name, param:<i>, result, \
         assigned, key and item:<key>"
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

/// The fields stage 3 reads reach the rules: an effect's `inserts`,
/// `filters`, `rows`, `lock` and `sets`, a store's defaults, unique fields and version, and what a setting means
/// and raises.
#[test]
fn the_fields_of_stage_3_reach_the_rules() {
    let text = format!(
        "{HEAD}\
         [[effect]]\nsymbol = \"lib.orm:Session.add\"\neffect = \"write\"\ninserts = \"arg:0\"\n\
         [[effect]]\nsymbol = \"lib.orm:Query.update\"\neffect = \"write\"\non = \"origin:arg:0\"\n\
         filters = [\"chain:filter_by\", \"chain:filter\"]\nsets = \"arg:0\"\n\
         [[effect]]\nsymbol = \"lib.orm:Session.get\"\neffect = \"read\"\non = \"arg:0\"\n\
         rows = \"one\"\nlock = \"kw:with_for_update\"\n\
         [[store]]\nsymbol = \"lib.orm:base\"\nfield = \"lib.orm:Column\"\ndefault_by = \"kw:default\"\n\
         abstract_by = \"__abstract__\"\nkey_by = \"kw:primary_key\"\nunique_by = [\"kw:unique\", \"kw:also\"]\nunique_raises = \"lib.errors:Duplicate\"\n\
         version_by = {{ attribute = \"__mapper_args__\", key = \"version_id_col\" }}\n\
         version_raises = \"lib.errors:Stale\"\n\
         [[setting]]\nsymbol = \"lib:engine\"\nname = \"isolation_level\"\nvalue = \"kw:isolation_level\"\n\
         means = \"isolation\"\nraises = \"lib.errors:Serialization\"\n"
    );
    let declared = read_declaration("lib.toml", &text).unwrap();
    let errors = |name: &str| Definition {
        module: "lib.errors".to_owned(),
        name: name.to_owned(),
    };
    let kinds: Vec<&RuleKind> = declared.rules.iter().map(|rule| &rule.kind).collect();
    assert_eq!(
        kinds,
        [
            &RuleKind::Effect {
                effect: EffectKind::Write,
                pending: false,
                on: Some(Selector::Origin(0)),
                raises: BTreeSet::new(),
                timeout: None,
                inserts: None,
                filters: BTreeSet::from([
                    Selector::Chain("filter".to_owned()),
                    Selector::Chain("filter_by".to_owned()),
                ]),
                rows: None,
                lock: None,
                sets: Some(Selector::Arg(0)),
            },
            &RuleKind::Effect {
                effect: EffectKind::Write,
                pending: false,
                on: None,
                raises: BTreeSet::new(),
                timeout: None,
                inserts: Some(Selector::Arg(0)),
                filters: BTreeSet::new(),
                rows: None,
                lock: None,
                sets: None,
            },
            &RuleKind::Effect {
                effect: EffectKind::Read,
                pending: false,
                on: Some(Selector::Arg(0)),
                raises: BTreeSet::new(),
                timeout: None,
                inserts: None,
                filters: BTreeSet::new(),
                rows: Some(Rows::One),
                lock: Some(Selector::Kw("with_for_update".to_owned())),
                sets: None,
            },
            &RuleKind::Setting {
                name: "isolation_level".to_owned(),
                value: SettingValue::From(Selector::Kw("isolation_level".to_owned())),
                means: Some(Means::Isolation),
                raises: Some(errors("Serialization")),
            },
            &RuleKind::Store {
                field: Definition {
                    module: "lib.orm".to_owned(),
                    name: "Column".to_owned(),
                },
                written_by: None,
                default_by: Some(Selector::Kw("default".to_owned())),
                abstract_by: Some("__abstract__".to_owned()),
                key_by: Some(Selector::Kw("primary_key".to_owned())),
                unique_by: BTreeSet::from([
                    Selector::Kw("also".to_owned()),
                    Selector::Kw("unique".to_owned()),
                ]),
                unique_raises: Some(errors("Duplicate")),
                version_by: Some(VersionBy {
                    attribute: "__mapper_args__".to_owned(),
                    key: "version_id_col".to_owned(),
                }),
                version_raises: Some(errors("Stale")),
            },
        ]
    );
}

/// A query's filters are the calls of members of its chain, so `filters`
/// takes only `chain:` selectors.
#[test]
fn a_filter_is_a_chain_selector() {
    assert_eq!(
        check(&format!(
            "{HEAD}[[effect]]\nsymbol = \"lib:Query.all\"\neffect = \"read\"\nfilters = [\"chain:filter\", \"arg:0\"]\n"
        )),
        "the effect on `lib:Query.all` filters by `arg:0`; a filter is the calls of a member of \
         the query's chain, so write it as `chain:<member>`, as `chain:filter`"
    );
}

/// A lock is a keyword of the call or a member of the query's chain, so
/// `lock` takes only `kw:` and `chain:` selectors.
#[test]
fn a_lock_is_a_keyword_or_a_chain_selector() {
    let lock = |selector: &str| {
        check(&format!(
            "{HEAD}[[effect]]\nsymbol = \"lib:Query.all\"\neffect = \"read\"\nlock = \"{selector}\"\n"
        ))
    };
    assert_eq!(lock("kw:with_for_update"), "lib/rule:effect-lib-query-all");
    assert_eq!(
        lock("chain:with_for_update"),
        "lib/rule:effect-lib-query-all"
    );
    assert_eq!(
        lock("arg:1"),
        "the effect on `lib:Query.all` locks by `arg:1`; a lock is a keyword of the call or a \
         member of the query's chain, so write it as `kw:<name>` or `chain:<member>`, as \
         `kw:with_for_update`"
    );
}

/// A database's declaration names its default isolation level alone, and
/// reads to one setting rule about no symbol, under no version range.
#[test]
fn a_database_declares_its_default_isolation_level() {
    let declared = read_declaration(
        "postgres.toml",
        "database = \"postgres\"\nisolation = \"read-committed\"\n",
    )
    .unwrap();
    assert_eq!(
        declared,
        Declared {
            package: "postgres".to_owned(),
            versions: None,
            closed: false,
            inert: false,
            rules: vec![Rule {
                id: Id::parse("postgres/rule:setting-isolation-level").unwrap(),
                symbol: None,
                member: None,
                kind: RuleKind::Setting {
                    name: "isolation_level".to_owned(),
                    value: SettingValue::Level(IsolationLevel::ReadCommitted),
                    means: Some(Means::Isolation),
                    raises: None,
                },
                source: Source::Extractor,
            }],
        }
    );
}

#[test]
fn a_database_declaration_names_its_level_and_nothing_else() {
    let database = "database = \"postgres\"\n";
    let level = "isolation = \"read-committed\"\n";
    let either = "a declaration names a package by `package` and `versions`, or a database by \
                  `database` and `isolation` alone";
    for text in [
        database.to_owned(),
        format!("{database}{level}versions = \">=1\"\n"),
        format!("{database}{level}closed = true\n"),
        format!("{database}{level}inert = true\n"),
        format!("{database}{level}[[effect]]\nsymbol = \"lib:f\"\neffect = \"clock\"\n"),
        format!("{OPEN}{level}closed = true\n"),
        "versions = \">=1\"\nclosed = true\n".to_owned(),
        "package = \"lib\"\nclosed = true\n".to_owned(),
    ] {
        assert_eq!(check(&text), either, "{text}");
    }
    assert_eq!(
        check(&format!("database = \"Postgres\"\n{level}")),
        "`Postgres` is no normalized package name"
    );
    assert_eq!(
        check(&format!("{database}isolation = \"snapshot\"\n")),
        "line 2: unknown variant `snapshot`, expected one of `read-uncommitted`, \
         `read-committed`, `repeatable-read`, `serializable`, `autocommit`"
    );
}
