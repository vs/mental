use super::*;
use crate::jsonl;
use crate::record::fact::{EffectKind, ObligationKind};

const NODE_KINDS: [NodeKind; 12] = [
    NodeKind::Read,
    NodeKind::Write,
    NodeKind::Flush,
    NodeKind::Send,
    NodeKind::Request,
    NodeKind::Clock,
    NodeKind::Random,
    NodeKind::Call,
    NodeKind::Condition,
    NodeKind::Loop,
    NodeKind::Handler,
    NodeKind::Exit,
];

fn word<T: Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap()
}

/// A node takes the kind of the fact it stands for, so the words must be
/// the facts' own.
#[test]
fn a_node_kind_is_its_facts_word() {
    let effects = [
        EffectKind::Read,
        EffectKind::Write,
        EffectKind::Flush,
        EffectKind::Send,
        EffectKind::Request,
        EffectKind::Clock,
        EffectKind::Random,
    ]
    .map(|kind| word(&kind));
    let obligations = [
        ObligationKind::Condition,
        ObligationKind::Loop,
        ObligationKind::Handler,
        ObligationKind::Exit,
    ]
    .map(|kind| word(&kind));
    let nodes = NODE_KINDS.map(|kind| word(&kind));
    assert_eq!(nodes[..7], effects);
    assert_eq!(nodes[7], r#""call""#);
    assert_eq!(nodes[8..], obligations);
}

#[test]
fn a_node_kind_fits_only_its_facts() {
    let id = Id::parse("shop/unit:shop/effect:x").unwrap();
    let fitting = |fact: StandsFor| -> Vec<String> {
        NODE_KINDS
            .into_iter()
            .filter(|kind| kind.fits(&fact))
            .map(|kind| word(&kind).trim_matches('"').to_owned())
            .collect()
    };
    assert_eq!(
        fitting(StandsFor::Effect(id.clone())),
        [
            "read", "write", "flush", "send", "request", "clock", "random"
        ]
    );
    assert_eq!(fitting(StandsFor::Site(id.clone())), ["call"]);
    assert_eq!(
        fitting(StandsFor::Obligation(id.clone())),
        ["condition", "loop", "handler", "exit"]
    );
    assert_eq!(fitting(StandsFor::Starts(id)), ["send"]);
}

/// A setting's value names a level without its quotes, in capitals, with
/// `_` read as a space; anything else names none.
#[test]
fn a_setting_names_a_level_as_its_library_writes_it() {
    for (value, level) in [
        (
            "\"READ UNCOMMITTED\"",
            Some(IsolationLevel::ReadUncommitted),
        ),
        ("'READ COMMITTED'", Some(IsolationLevel::ReadCommitted)),
        ("\"repeatable_read\"", Some(IsolationLevel::RepeatableRead)),
        ("SERIALIZABLE", Some(IsolationLevel::Serializable)),
        ("\"AUTOCOMMIT\"", Some(IsolationLevel::Autocommit)),
        ("\"SNAPSHOT\"", None),
        ("level", None),
        ("\"SERIALIZABLE'", None),
        ("\"READ  COMMITTED\"", None),
        ("\"\"", None),
        ("\"", None),
        ("", None),
    ] {
        assert_eq!(IsolationLevel::of_setting(value), level, "{value}");
    }
}

/// `word` and `ALL` are the levels serde writes, so a setting and a
/// database's rule name the same five.
#[test]
fn a_levels_word_is_the_one_it_is_written_as() {
    for level in IsolationLevel::ALL {
        assert_eq!(word(&level), format!("\"{}\"", level.word()));
    }
    let written: BTreeSet<String> = IsolationLevel::ALL.iter().map(word).collect();
    assert_eq!(written.len(), 5);
}

/// Reads a file of the report-jobs reference whose every record holds
/// `field`, which `take` takes out of a record, saying whether it held it;
/// returns what the records write back without it, beside the file's text
/// with `field` cut from the end of each line.
fn without<T: serde::de::DeserializeOwned + Serialize + Ord>(
    text: &str,
    field: &str,
    take: fn(&mut T) -> bool,
) -> (String, String) {
    let mut records = jsonl::read::<T>(text).unwrap();
    assert!(!records.is_empty());
    assert!(records.iter_mut().all(take));
    let cut = text
        .lines()
        .map(|line| {
            let at = line.rfind(&format!(",\"{field}\":")).unwrap();
            [&line[..at], "}\n"].concat()
        })
        .collect();
    (jsonl::write(&records), cut)
}

/// A record without a name or a summary writes no such field, so stage 3
/// writes its files as before stage 4's fields: only `format.json` tells
/// format 4 from format 3. Stage 5's actors are never named.
#[test]
fn a_record_without_a_name_writes_no_name_field() {
    macro_rules! reference {
        ($file:literal) => {
            include_str!(concat!("../../../../examples/report-jobs/model/", $file))
        };
    }
    let entities = jsonl::read::<Entity>(reference!("entity.jsonl")).unwrap();
    let (actors, named): (Vec<Entity>, Vec<Entity>) =
        (entities.into_iter()).partition(|r| matches!(r.kind, EntityKind::Actor { .. }));
    assert!(actors.iter().all(|r| r.name.is_none()));
    for (written, cut) in [
        without(&jsonl::write(&named), "name", |r: &mut Entity| {
            r.name.take().is_some()
        }),
        without(reference!("port.jsonl"), "name", |r: &mut Port| {
            r.name.take().is_some()
        }),
        without(reference!("state_var.jsonl"), "name", |r: &mut StateVar| {
            r.name.take().is_some()
        }),
        without(
            reference!("predicate.jsonl"),
            "name",
            |r: &mut Predicate| r.name.take().is_some(),
        ),
        without(reference!("move.jsonl"), "name", |r: &mut Move| {
            r.name.take().is_some()
        }),
        without(
            reference!("behavior.jsonl"),
            "summary",
            |r: &mut Behavior| r.summary.take().is_some(),
        ),
    ] {
        assert_eq!(written, cut);
    }
}

const BEHAVIOR: &str = "reports/worker/beh:generate-report";
const UPLOAD_RAISES: &str =
    "reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror";
const IS_NONE: &str = "reports/worker/pred:app-tasks-generate-report-condition-report-is-none";

/// A behavior line of one node and one edge, with `summary` as its last field.
fn summarized(summary: &str) -> String {
    format!(
        "{{\"id\":\"{BEHAVIOR}\",\"port\":\"reports/worker/port:generate-report\",\
         \"nodes\":[{{\"id\":\"{BEHAVIOR}/n:exit\",\"kind\":\"exit\",\
         \"obligation\":\"reports/unit:reports/ob:app-tasks-generate-report-exit\"}}],\
         \"edges\":[{{\"to\":\"{BEHAVIOR}/n:exit\"}}],\"summary\":{summary}}}\n"
    )
}

/// Reads `text` as a behavior file: `ok` when it writes back to its bytes,
/// else the error.
fn read_behavior(text: &str) -> String {
    match jsonl::read::<Behavior>(text) {
        Ok(records) => {
            assert_eq!(jsonl::write(&records), text);
            "ok".to_owned()
        }
        Err(error) => error.to_string(),
    }
}

#[test]
fn a_summary_case_round_trips_with_and_without_a_guard() {
    let text = summarized(&format!(
        "{{\"call\":\"c0ffee\",\"cases\":[\
         {{\"id\":\"{BEHAVIOR}/case:upload-fails\",\"name\":\"upload fails\",\
         \"guard\":\"!{IS_NONE} & {UPLOAD_RAISES}\",\"reaches\":[\"{BEHAVIOR}/n:exit\"]}},\
         {{\"id\":\"{BEHAVIOR}/case:otherwise\",\"name\":\"otherwise\",\
         \"reaches\":[\"{BEHAVIOR}/n:exit\"]}}]}}"
    ));
    assert_eq!(read_behavior(&text), "ok");
    let [behavior] = <[Behavior; 1]>::try_from(jsonl::read::<Behavior>(&text).unwrap()).unwrap();
    let id = |text: &str| Id::parse(text).unwrap();
    let exit: BTreeSet<Id> = [id(&format!("{BEHAVIOR}/n:exit"))].into();
    assert_eq!(
        behavior.summary,
        Some(Summary {
            call: "c0ffee".to_owned(),
            cases: vec![
                SummaryCase {
                    id: id(&format!("{BEHAVIOR}/case:upload-fails")),
                    name: "upload fails".to_owned(),
                    guard: Some(Guard::And(vec![
                        Guard::Not(Box::new(Guard::Pred(id(IS_NONE)))),
                        Guard::Pred(id(UPLOAD_RAISES)),
                    ])),
                    reaches: exit.clone(),
                },
                SummaryCase {
                    id: id(&format!("{BEHAVIOR}/case:otherwise")),
                    name: "otherwise".to_owned(),
                    guard: None,
                    reaches: exit,
                },
            ],
        })
    );
}

/// A guard is read through its parser, so a guard the parser would not
/// accept fails with the parser's own message and is never normalized.
#[test]
fn a_summary_case_guard_reads_only_its_canonical_text() {
    let case = |guard: &str| {
        summarized(&format!(
            "{{\"call\":\"c0ffee\",\"cases\":[{{\"id\":\"{BEHAVIOR}/case:skip\",\
             \"name\":\"skip\",\"guard\":\"{guard}\",\"reaches\":[\"{BEHAVIOR}/n:exit\"]}}]}}"
        ))
    };
    for guard in [
        format!("({IS_NONE})"),
        format!("{IS_NONE} &"),
        String::new(),
    ] {
        let message = guard.parse::<Guard>().unwrap_err().to_string();
        let read = read_behavior(&case(&guard));
        assert!(
            read.starts_with("line 1, column ") && read.ends_with(&format!(": {message}")),
            "{read}"
        );
    }
}

#[test]
fn an_unknown_field_in_a_summary_fails_to_read() {
    let case = format!(
        "{{\"id\":\"{BEHAVIOR}/case:skip\",\"name\":\"skip\",\"reaches\":[\"{BEHAVIOR}/n:exit\"]"
    );
    let cases = [
        (
            format!("{{\"call\":\"c0ffee\",\"cases\":[{case}}}],\"when\":\"x\"}}"),
            "unknown field `when`, expected `call` or `cases`",
        ),
        (
            format!("{{\"call\":\"c0ffee\",\"cases\":[{case},\"outcome\":\"done\"}}]}}"),
            "unknown field `outcome`, expected one of `id`, `name`, `guard`, `reaches`",
        ),
        (
            "{\"call\":\"c0ffee\",\"cases\":[]}".to_owned(),
            "the list is empty, and this field always has a member: write its members, or \
             leave out the record, which then stands for nothing",
        ),
    ];
    for (summary, expected) in cases {
        let read = read_behavior(&summarized(&summary));
        assert!(read.ends_with(&format!(": {expected}")), "{read}");
    }
    let named = "{\"id\":\"reports/worker\",\"kind\":\"system\",\
                 \"name\":{\"text\":\"Worker\",\"call\":\"c0ffee\",\"by\":\"llm\"}}\n";
    let read = jsonl::read::<Entity>(named).unwrap_err().to_string();
    assert!(
        read.ends_with(": unknown field `by`, expected `text` or `call`"),
        "{read}"
    );
}

const ENTRY_PORT: &str = "reports/api/port:entry-task-app-tasks-generate-report";
const ACKS_LATE: &str = "reports/unit:reports/setting:celery-task-acks-late";

/// A wire is written with `setting` last, and without it when no setting
/// decided its delivery.
#[test]
fn wire_round_trips() {
    let id = |text: &str| Id::parse(text).unwrap();
    let wire = |setting: Option<Id>| Wire {
        id: id(&format!("{ENTRY_PORT}/wire:worker-generate-report")),
        from: id(ENTRY_PORT),
        to: id("reports/worker/port:generate-report"),
        matching: Match::Exact,
        delivery: Delivery::AtLeastOnce,
        setting,
    };
    let line = format!(
        "{{\"id\":\"{ENTRY_PORT}/wire:worker-generate-report\",\"from\":\"{ENTRY_PORT}\",\
         \"to\":\"reports/worker/port:generate-report\",\"match\":\"exact\",\
         \"delivery\":\"at-least-once\""
    );
    for (record, text) in [
        (
            wire(Some(id(ACKS_LATE))),
            format!("{line},\"setting\":\"{ACKS_LATE}\"}}\n"),
        ),
        (wire(None), format!("{line}}}\n")),
    ] {
        assert_eq!(jsonl::write(std::slice::from_ref(&record)), text);
        assert_eq!(jsonl::read::<Wire>(&text), Ok(vec![record]));
    }
    assert_eq!(word(&Delivery::AtMostOnce), r#""at-most-once""#);
}

#[test]
fn actor_drives_at_least_one_port() {
    let read = |drives: &str| {
        jsonl::read::<Entity>(&format!(
            "{{\"id\":\"reports/actor:client\",\"kind\":{{\"actor\":{{\"drives\":[{drives}]}}}}}}\n"
        ))
    };
    let port = "reports/api/port:create-report";
    assert_eq!(
        read(&format!("\"{port}\"")).map(|entities| entities[0].kind.clone()),
        Ok(EntityKind::Actor {
            drives: [Id::parse(port).unwrap()].into(),
        })
    );
    let error = read("").unwrap_err().to_string();
    assert!(
        error.ends_with(
            ": the list is empty, and this field always has a member: write its members, or \
             leave out the record, which then stands for nothing"
        ),
        "{error}"
    );
}

/// A schedule's send leaves through a required port with no effects, which
/// writes no `effects` field.
#[test]
fn required_port_without_effects_round_trips() {
    let text = "{\"id\":\"reports/scheduler/port:entry-task-app-tasks-requeue-stuck\",\
                \"kind\":{\"required\":{\"on\":{\"entry\":\
                \"reports/unit:reports/entry:task-app-tasks-requeue-stuck\"}}}}\n";
    let ports = jsonl::read::<Port>(text).unwrap();
    assert!(
        matches!(&ports[0].kind, PortKind::Required { effects, .. } if effects.is_empty()),
        "{ports:?}"
    );
    assert_eq!(jsonl::write(&ports), text);
}
