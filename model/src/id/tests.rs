use proptest::prelude::*;

use super::*;

/// Parses `text` both directly and through serde, which must agree, and
/// returns `ok` or the error message.
#[track_caller]
fn check(text: &str) -> String {
    let json = serde_json::to_string(text).unwrap();
    match (Id::parse(text), serde_json::from_str::<Id>(&json)) {
        (Ok(id), Ok(through_serde)) => {
            assert_eq!(id, through_serde);
            assert_eq!(id.to_string(), text);
            assert_eq!(serde_json::to_string(&id).unwrap(), json);
            "ok".to_owned()
        }
        (Err(error), Err(through_serde)) => {
            assert_eq!(through_serde.to_string(), error.to_string());
            error.to_string()
        }
        (direct, through_serde) => panic!("parse gave {direct:?}, serde gave {through_serde:?}"),
    }
}

/// The slug of `code_name`, or `none`.
#[track_caller]
fn slug(code_name: &str) -> String {
    slugify(code_name).map_or("none".to_owned(), |slug| slug.as_str().to_owned())
}

#[test]
fn a_system_name_alone_is_an_id() {
    assert_eq!(check("reports"), "ok");
}

#[test]
fn every_kind_follows_a_parent() {
    assert_eq!(check("reports/unit:reports"), "ok");
    assert_eq!(check("reports/unit:reports/pin:sqlalchemy"), "ok");
    assert_eq!(
        check("reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0"),
        "ok"
    );
}

#[test]
fn a_slug_may_start_with_a_digit() {
    assert_eq!(check("reports/pin:2fa"), "ok");
}

#[test]
fn an_empty_text_is_not_an_id() {
    assert_eq!(
        check(""),
        "invalid ID `` at byte 0: a segment is empty; look for a doubled or trailing `/`"
    );
}

#[test]
fn a_doubled_slash_leaves_an_empty_segment() {
    assert_eq!(
        check("reports//unit:reports"),
        "invalid ID `reports//unit:reports` at byte 8: a segment is empty; look for a doubled or trailing `/`"
    );
}

#[test]
fn a_trailing_slash_leaves_an_empty_segment() {
    assert_eq!(
        check("reports/"),
        "invalid ID `reports/` at byte 8: a segment is empty; look for a doubled or trailing `/`"
    );
}

#[test]
fn the_root_takes_no_kind() {
    assert_eq!(
        check("unit:reports"),
        "invalid ID `unit:reports` at byte 4: the first segment is the system's name and takes no kind"
    );
}

#[test]
fn an_entity_directly_under_the_system_takes_no_kind() {
    assert_eq!(check("reports/worker"), "ok");
    assert_eq!(check("reports/worker/port:generate-report"), "ok");
}

#[test]
fn a_segment_below_an_entity_needs_a_kind() {
    assert_eq!(
        check("reports/unit:reports/worker"),
        "invalid ID `reports/unit:reports/worker` at byte 21: `worker` has no kind; write it as `<kind>:<slug>`; only an entity, directly under the system, has none"
    );
}

#[test]
fn an_unknown_kind_is_rejected_with_the_known_ones() {
    assert_eq!(
        check("reports/table:report"),
        "invalid ID `reports/table:report` at byte 8: `table` is not a kind; the kinds are unit, pin, site, entry, effect, field, ob, call, config, setting, stored, flow, pack, rule, store, actor, port, wire, var, machine, pred, beh, n, move, case, term, level, class, component"
    );
}

#[test]
fn a_kind_needs_a_slug() {
    assert_eq!(
        check("reports/unit:"),
        "invalid ID `reports/unit:` at byte 13: the slug after the kind is empty"
    );
}

#[test]
fn uppercase_is_rejected_not_lowered() {
    assert_eq!(
        check("Reports"),
        "invalid ID `Reports` at byte 0: `R` is not allowed in a slug, which has only a-z, 0-9 and single hyphens"
    );
}

#[test]
fn an_underscore_is_rejected() {
    assert_eq!(
        check("reports/unit:my_reports"),
        "invalid ID `reports/unit:my_reports` at byte 15: `_` is not allowed in a slug, which has only a-z, 0-9 and single hyphens"
    );
}

#[test]
fn a_second_colon_is_rejected() {
    assert_eq!(
        check("reports/unit:a:b"),
        "invalid ID `reports/unit:a:b` at byte 14: `:` is not allowed in a slug, which has only a-z, 0-9 and single hyphens"
    );
}

#[test]
fn a_character_outside_ascii_is_shown_whole() {
    assert_eq!(
        check("reports/unit:café"),
        "invalid ID `reports/unit:café` at byte 16: `é` is not allowed in a slug, which has only a-z, 0-9 and single hyphens"
    );
}

#[test]
fn a_slug_cannot_start_with_a_hyphen() {
    assert_eq!(
        check("reports/unit:-a"),
        "invalid ID `reports/unit:-a` at byte 13: a hyphen in a slug must stand between two letters or digits"
    );
}

#[test]
fn a_slug_cannot_end_with_a_hyphen() {
    assert_eq!(
        check("reports/unit:a-"),
        "invalid ID `reports/unit:a-` at byte 14: a hyphen in a slug must stand between two letters or digits"
    );
}

#[test]
fn a_slug_cannot_double_a_hyphen() {
    assert_eq!(
        check("reports/unit:a--b"),
        "invalid ID `reports/unit:a--b` at byte 15: a hyphen in a slug must stand between two letters or digits"
    );
}

#[test]
fn a_slug_of_digits_is_rejected() {
    assert_eq!(
        check("reports/unit:123"),
        "invalid ID `reports/unit:123` at byte 13: the slug `123` has no letter"
    );
}

#[test]
fn a_slug_of_digit_groups_is_rejected() {
    assert_eq!(
        check("reports/unit:1-2"),
        "invalid ID `reports/unit:1-2` at byte 13: the slug `1-2` has no letter"
    );
}

#[test]
fn a_non_string_is_not_an_id() {
    let error = serde_json::from_str::<Id>("5").unwrap_err();
    assert_eq!(
        error.to_string(),
        "invalid type: integer `5`, expected a string at line 1 column 1"
    );
}

#[test]
fn ids_are_built_from_slugs() {
    let root = Id::root(&slugify("reports").unwrap());
    let built: Vec<String> = Kind::ALL
        .into_iter()
        .map(|kind| {
            root.child(kind, &slugify("SQLAlchemy").unwrap())
                .to_string()
        })
        .collect();
    assert_eq!(
        built,
        [
            "reports/unit:sqlalchemy",
            "reports/pin:sqlalchemy",
            "reports/site:sqlalchemy",
            "reports/entry:sqlalchemy",
            "reports/effect:sqlalchemy",
            "reports/field:sqlalchemy",
            "reports/ob:sqlalchemy",
            "reports/call:sqlalchemy",
            "reports/config:sqlalchemy",
            "reports/setting:sqlalchemy",
            "reports/stored:sqlalchemy",
            "reports/flow:sqlalchemy",
            "reports/pack:sqlalchemy",
            "reports/rule:sqlalchemy",
            "reports/sqlalchemy",
            "reports/store:sqlalchemy",
            "reports/actor:sqlalchemy",
            "reports/port:sqlalchemy",
            "reports/wire:sqlalchemy",
            "reports/var:sqlalchemy",
            "reports/machine:sqlalchemy",
            "reports/pred:sqlalchemy",
            "reports/beh:sqlalchemy",
            "reports/n:sqlalchemy",
            "reports/move:sqlalchemy",
            "reports/case:sqlalchemy",
            "reports/term:sqlalchemy",
            "reports/level:sqlalchemy",
            "reports/class:sqlalchemy",
            "reports/component:sqlalchemy"
        ]
    );
}

#[test]
fn slugify_joins_words_with_single_hyphens() {
    assert_eq!(
        slug("app.tasks.generate_report"),
        "app-tasks-generate-report"
    );
    assert_eq!(slug("x__y"), "x-y");
}

#[test]
fn slugify_lowers_ascii_letters() {
    assert_eq!(slug("SQLAlchemy"), "sqlalchemy");
}

#[test]
fn slugify_keeps_digits() {
    assert_eq!(slug("s.commit_0"), "s-commit-0");
}

#[test]
fn slugify_trims_both_ends() {
    assert_eq!(slug("__init__"), "init");
}

#[test]
fn slugify_treats_other_characters_as_separators() {
    assert_eq!(slug("naïve"), "na-ve");
}

#[test]
fn slugify_needs_an_ascii_letter() {
    assert_eq!(slug(""), "none");
    assert_eq!(slug("_1"), "none");
    assert_eq!(slug("データ"), "none");
}

/// A valid ID: a root, maybe an entity, and up to three kinded segments,
/// each slug with a letter.
fn valid_id() -> impl Strategy<Value = Id> {
    let name = "[a-z][a-z0-9]{0,3}(-[a-z0-9]{1,3}){0,2}";
    let kinded: Vec<Kind> = Kind::ALL
        .into_iter()
        .filter(|&kind| kind != Kind::Entity)
        .collect();
    let kind = prop::sample::select(kinded);
    (
        name,
        prop::option::of(name),
        prop::collection::vec((kind, name), 0..4),
    )
        .prop_map(|(root, entity, children)| {
            let system = Id::root(&slugify(&root).unwrap());
            let top = match entity {
                Some(entity) => system.child(Kind::Entity, &slugify(&entity).unwrap()),
                None => system,
            };
            children.into_iter().fold(top, |id, (kind, name)| {
                id.child(kind, &slugify(&name).unwrap())
            })
        })
}

/// The slug of an ID's last segment, after its kind if it has one.
fn last_slug(id: &Id) -> &str {
    let segment = id.as_str().rsplit('/').next().unwrap();
    segment.rsplit(':').next().unwrap()
}

proptest! {
    #[test]
    fn an_accepted_id_displays_as_its_input(text in "[a-zA-Z0-9:/_é-]{0,24}") {
        if let Ok(id) = Id::parse(&text) {
            prop_assert_eq!(id.to_string(), text);
        }
    }

    #[test]
    fn a_built_id_parses_back(id in valid_id()) {
        prop_assert_eq!(Id::parse(id.as_str()), Ok(id));
    }

    #[test]
    fn id_order_is_text_order(a in valid_id(), b in valid_id()) {
        prop_assert_eq!(a.cmp(&b), a.as_str().cmp(b.as_str()));
    }

    #[test]
    fn a_slug_is_an_id(code_name in any::<String>()) {
        match slugify(&code_name) {
            Some(slug) => prop_assert!(Id::parse(slug.as_str()).is_ok()),
            None => prop_assert!(!code_name.bytes().any(|b| b.is_ascii_alphabetic())),
        }
    }

    #[test]
    fn parent_then_child_round_trips(id in valid_id()) {
        match (id.parent(), id.kind()) {
            (Some(parent), Some(kind)) => {
                prop_assert_eq!(parent.child(kind, &slugify(last_slug(&id)).unwrap()), id);
            }
            (None, None) => prop_assert!(!id.as_str().contains('/')),
            (parent, kind) => prop_assert!(false, "parent {:?}, kind {:?}", parent, kind),
        }
    }
}

#[test]
fn parent_of_site_is_its_unit() {
    let site = Id::parse("reports/unit:reports/site:app-api-callee-fastapi").unwrap();
    let unit = site.parent().unwrap();
    assert_eq!(unit.as_str(), "reports/unit:reports");
    assert_eq!(unit.parent().unwrap().as_str(), "reports");
}

#[test]
fn parent_of_system_is_none() {
    assert_eq!(Id::parse("reports").unwrap().parent(), None);
}

#[test]
fn kind_is_the_last_prefix() {
    let kind = |text: &str| Id::parse(text).unwrap().kind();
    assert_eq!(kind("reports"), None);
    assert_eq!(kind("reports/unit:reports"), Some(Kind::Unit));
    assert_eq!(kind("reports/unit:reports/pin:sqlalchemy"), Some(Kind::Pin));
    assert_eq!(
        kind("celery/rule:celery-app-task-task-delay"),
        Some(Kind::Rule)
    );
}

#[test]
fn kind_of_wire_and_actor_ids() {
    let kind = |text: &str| Id::parse(text).unwrap().kind();
    assert_eq!(
        kind("reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report"),
        Some(Kind::Wire)
    );
    assert_eq!(kind("reports/actor:client"), Some(Kind::Actor));
}

/// Stage 6's kinds: a level and a component lie under the system, a step
/// class under its level.
#[test]
fn kind_of_level_class_and_component_ids() {
    let cases = [
        ("reports/level:goal", "reports", Kind::Level),
        (
            "reports/level:goal/class:client-api-create-report",
            "reports/level:goal",
            Kind::StepClass,
        ),
        (
            "reports/level:outcome/class:report-status-done",
            "reports/level:outcome",
            Kind::StepClass,
        ),
        ("reports/component:app-models", "reports", Kind::Component),
    ];
    for (text, parent, kind) in cases {
        assert_eq!(check(text), "ok", "{text}");
        let id = Id::parse(text).unwrap();
        let parent = Id::parse(parent).unwrap();
        assert_eq!(id.kind(), Some(kind), "{text}");
        assert_eq!(id.parent().as_ref(), Some(&parent), "{text}");
        assert_eq!(parent.child(kind, &slugify(last_slug(&id)).unwrap()), id);
    }
}

#[test]
fn parent_and_kind_of_every_stage_3_id() {
    let cases = [
        ("reports/worker", "reports", Kind::Entity),
        ("reports/db", "reports", Kind::Entity),
        ("reports/db/store:report", "reports/db", Kind::Store),
        (
            "reports/unit:reports/stored:app-models-report",
            "reports/unit:reports",
            Kind::Stored,
        ),
        (
            "reports/unit:reports/flow:app-tasks-generate-report",
            "reports/unit:reports",
            Kind::Flow,
        ),
        ("reports/api/port:create-report", "reports/api", Kind::Port),
        (
            "reports/db/store:report/var:status",
            "reports/db/store:report",
            Kind::StateVar,
        ),
        (
            "reports/db/store:report/var:status/machine:status",
            "reports/db/store:report/var:status",
            Kind::Machine,
        ),
        (
            "reports/worker/pred:app-tasks-generate-report-condition-report-is-none",
            "reports/worker",
            Kind::Predicate,
        ),
        (
            "reports/worker/beh:generate-report",
            "reports/worker",
            Kind::Behavior,
        ),
        (
            "reports/worker/beh:generate-report/n:callee-s-get",
            "reports/worker/beh:generate-report",
            Kind::Node,
        ),
        (
            "reports/worker/beh:generate-report/move:callee-s-commit-0",
            "reports/worker/beh:generate-report",
            Kind::Move,
        ),
    ];
    for (text, parent, kind) in cases {
        assert_eq!(check(text), "ok", "{text}");
        let id = Id::parse(text).unwrap();
        let parent = Id::parse(parent).unwrap();
        assert_eq!(id.kind(), Some(kind), "{text}");
        assert_eq!(id.parent().as_ref(), Some(&parent), "{text}");
        assert_eq!(parent.child(kind, &slugify(last_slug(&id)).unwrap()), id);
    }
}

/// Stage 4's kinds: a case lies under its behavior, a term under the
/// system.
#[test]
fn case_and_term_ids_parse_and_name_their_parent() {
    let cases = [
        (
            "reports/worker/beh:generate-report/case:upload-fails",
            "reports/worker/beh:generate-report",
            Kind::Case,
        ),
        ("reports/term:report", "reports", Kind::Term),
    ];
    for (text, parent, kind) in cases {
        assert_eq!(check(text), "ok", "{text}");
        let id = Id::parse(text).unwrap();
        let parent = Id::parse(parent).unwrap();
        assert_eq!(id.kind(), Some(kind), "{text}");
        assert_eq!(id.parent().as_ref(), Some(&parent), "{text}");
        assert_eq!(parent.child(kind, &slugify(last_slug(&id)).unwrap()), id);
    }
}

#[test]
#[should_panic(expected = "an entity lies directly under its system")]
fn an_entity_is_built_only_under_a_system() {
    let unit = Id::parse("reports/unit:reports").unwrap();
    let _ = unit.child(Kind::Entity, &slugify("worker").unwrap());
}

#[test]
fn every_kind_has_its_own_name() {
    let mut names: Vec<&str> = Kind::ALL.into_iter().filter_map(Kind::prefix).collect();
    assert_eq!(names[..3], ["unit", "pin", "site"]);
    names.sort_unstable();
    names.dedup();
    assert_eq!(
        names.len(),
        Kind::ALL.len() - 1,
        "only an entity has no prefix"
    );
    assert_eq!(Kind::Entity.prefix(), None);
}
