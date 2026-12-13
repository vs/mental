use proptest::prelude::*;
use proptest::sample::select;

use super::*;
use crate::fixture::{claim_ids, claim_index, report_jobs};

fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

/// A behavior with a summary and a node, its port, a field whose name is a
/// code name, a move that lists its nodes by ID, and anchors for the
/// behavior and for an ID with no record.
fn summarized() -> Index {
    let model = BTreeMap::from([
        (
            "behavior.jsonl".to_owned(),
            "{\"id\":\"t/api/beh:get\",\"port\":\"t/api/port:get\",\"nodes\":[{\"id\":\
             \"t/api/beh:get/n:exit\",\"kind\":\"exit\"}],\"summary\":{\"call\":\"c\",\
             \"cases\":[{\"id\":\"t/api/beh:get/case:found\",\"name\":\"found\",\"guard\":\
             \"t/api/pred:found\",\"reaches\":[\"t/api/beh:get/n:exit\"]},{\"id\":\
             \"t/api/beh:get/case:otherwise\",\"name\":\"otherwise\"}]}}\n"
                .to_owned(),
        ),
        (
            "port.jsonl".to_owned(),
            "{\"id\":\"t/api/port:get\",\"kind\":{\"provided\":{\"entry\":\"t/unit:t/entry:get\"}},\
             \"name\":{\"text\":\"Get a report\",\"call\":\"c\"}}\n"
                .to_owned(),
        ),
        (
            "field.jsonl".to_owned(),
            "{\"id\":\"t/unit:t/field:report-status\",\"name\":\"status\"}\n".to_owned(),
        ),
        (
            "move.jsonl".to_owned(),
            "{\"id\":\"t/api/beh:get/move:exit\",\"nodes\":[\"t/api/beh:get/n:exit\"]}\n"
                .to_owned(),
        ),
    ]);
    let anchors = "{\"id\":\"t/api/beh:get\",\"path\":\"src/app/api.py\",\"lines\":[21,23],\
                   \"quote\":\"def get():\"}\n{\"id\":\"t/unit:t/site:gone\",\"path\":\"a.py\",\
                   \"lines\":[1,1],\"quote\":\"x\"}\n";
    Index::read(&model, Some(anchors)).unwrap()
}

/// F10: at the root, `ls` lists the systems: the claim model has one.
#[test]
fn ls_at_the_root_lists_the_systems() {
    assert_eq!(claim_index().children(None), [&id("reports")]);
}

/// F10: `cd reports/worker`, then `ls` lists what is directly under it:
/// its behavior, ports and predicates, not their nodes.
#[test]
fn cd_then_ls_lists_children() {
    let index = claim_index();
    let worker = index.resolve(None, "reports/worker").unwrap();

    let children = index.children(worker.as_ref());

    assert_eq!(worker, Some(id("reports/worker")));
    assert!(children.contains(&&id("reports/worker/beh:generate-report")));
    assert!(children.contains(&&id("reports/worker/port:generate-report")));
    assert_eq!(children.len(), 7, "{children:?}");
    assert!(
        (children.iter()).all(|child| child.parent() == Some(id("reports/worker"))),
        "{children:?}"
    );
}

/// F10: `show` prints a record's kind and name as its record holds them:
/// the kind of an object is its one key.
#[test]
fn show_prints_kind_name_summary_anchor() {
    let api = claim_index()
        .record(&id("reports/api"))
        .unwrap()
        .to_string();

    assert_eq!(api, "reports/api\nkind: service\nname: Report API\n");
}

/// F10: a summary prints a line a case, and the anchor its file and lines;
/// a record with no kind takes its file's, a nested node is a record, and a
/// code name prints as itself.
#[test]
fn show_prints_a_summary_and_an_anchor() {
    let index = summarized();

    assert_eq!(
        index.record(&id("t/api/beh:get")).unwrap().to_string(),
        "t/api/beh:get\nkind: behavior\nsummary:\n  found: when t/api/pred:found\n  \
         otherwise: otherwise\nanchor: src/app/api.py:21-23\n"
    );
    assert_eq!(
        index
            .record(&id("t/api/beh:get/n:exit"))
            .unwrap()
            .to_string(),
        "t/api/beh:get/n:exit\nkind: exit\n"
    );
    assert_eq!(
        (index.record(&id("t/unit:t/field:report-status")).unwrap()).to_string(),
        "t/unit:t/field:report-status\nkind: field\nname: status\n"
    );
    assert_eq!(
        index.children(Some(&id("t/api/beh:get"))),
        [&id("t/api/beh:get/move:exit"), &id("t/api/beh:get/n:exit")]
    );
}

/// F10: an anchor of an ID with no record adds none; an ID above a record
/// has none of its own.
#[test]
fn only_a_record_has_a_record() {
    let index = summarized();

    assert!(index.record(&id("t/unit:t/site:gone")).is_none());
    assert!(index.record(&id("t/unit:t")).is_none());
    assert_eq!(index.children(None), [&id("t")]);
    assert_eq!(
        index
            .resolve(None, "t/unit:t/site:gone")
            .unwrap_err()
            .to_string(),
        "the model has no ID t/unit:t/site:gone; the nearest: t/unit:t/field:report-status; \
         run `mentaldbg ls` to list the IDs under the focus"
    );
}

/// F10: an unknown ID lists at most 10 IDs that share its longest prefix
/// in the model, and says to run `ls`.
#[test]
fn an_unknown_id_lists_the_nearest() {
    let error = claim_index().resolve(None, "reports/wrk").unwrap_err();

    let IndexError::Unknown {
        id: unknown,
        nearest,
    } = &error
    else {
        unreachable!("an unknown ID is no line of a file: {error:?}")
    };
    assert_eq!(unknown, "reports/wrk");
    assert_eq!(nearest.len(), 10, "{nearest:?}");
    assert!(
        (nearest.iter()).all(|near| near.as_str().starts_with("reports/w")),
        "{nearest:?}"
    );
    assert!(
        error
            .to_string()
            .ends_with("; run `mentaldbg ls` to list the IDs under the focus"),
        "{error}"
    );
}

/// F10: text that is no ID at all is unknown too; in a model with no
/// record, nothing is near, and the error says no nearest.
#[test]
fn text_that_is_no_id_is_unknown() {
    let error = claim_index().resolve(None, "Reports!").unwrap_err();
    let empty = Index::read(&BTreeMap::new(), None).unwrap();

    assert!(
        matches!(&error, IndexError::Unknown { nearest, .. } if nearest.len() == 10),
        "{error:?}"
    );
    assert_eq!(
        empty.resolve(None, "reports").unwrap_err().to_string(),
        "the model has no ID reports; run `mentaldbg ls` to list the IDs under the focus"
    );
}

/// F10: from a focus, an unknown ID that reads as a whole ID is named as
/// typed, with the IDs nearest it, when the whole reading matches further
/// than the path from the focus matches past the focus; else, a tie
/// included, the path from the focus is.
#[test]
fn an_unknown_id_from_a_focus_is_named_by_the_reading_nearer_it() {
    let index = claim_index();
    let worker = id("reports/worker");
    let unknown = |text| match index.resolve(Some(&worker), text) {
        Err(IndexError::Unknown { id, nearest }) => (id, nearest),
        other => unreachable!("{text} is no ID of the claim model: {other:?}"),
    };

    let (typo, near_typo) = unknown("reports/wrk");
    let (whole, near_whole) = unknown("reports/worker/beh:generate-reprt");
    let (relative, near_relative) = unknown("beh:generate-reprt");
    let (system, near_system) = unknown("beh");
    let (neither, near_neither) = unknown("zzz");
    let (one_letter, near_one_letter) = unknown("rx");

    assert_eq!(typo, "reports/wrk");
    assert!(near_typo.contains(&worker), "{near_typo:?}");
    assert_eq!(whole, "reports/worker/beh:generate-reprt");
    assert_eq!(relative, "reports/worker/beh:generate-reprt");
    assert_eq!(system, "reports/worker/beh");
    assert_eq!(neither, "reports/worker/zzz");
    assert!(
        (near_neither.iter()).all(|near| near.parent() == Some(worker.clone())
            || near.as_str().starts_with("reports/worker/beh:")),
        "{near_neither:?}"
    );
    assert_eq!(
        (one_letter, near_one_letter.first()),
        ("rx".to_owned(), Some(&id("reports"))),
        "`rx` shares `r` with `reports`, the path from the focus nothing past it"
    );
    assert_eq!(
        near_system.first(),
        Some(&id("reports/worker/beh:generate-report")),
        "`beh` is an ID too, a system's, but no ID starts with it"
    );
    for nearest in [near_whole, near_relative] {
        assert!(
            nearest.contains(&id("reports/worker/beh:generate-report")),
            "{nearest:?}"
        );
    }
}

/// F10: a path from the focus comes before the same text as a whole ID.
#[test]
fn a_path_from_the_focus_comes_before_a_whole_id() {
    let model = BTreeMap::from([(
        "entity.jsonl".to_owned(),
        "{\"id\":\"api\"}\n{\"id\":\"t/api\"}\n".to_owned(),
    )]);
    let index = Index::read(&model, None).unwrap();

    assert_eq!(
        index.resolve(Some(&id("t")), "api").unwrap(),
        Some(id("t/api"))
    );
    assert_eq!(index.resolve(None, "api").unwrap(), Some(id("api")));
}

/// F18: a focus the model no longer has, as after a build that renamed it,
/// is an error naming the IDs nearest it and saying to `cd` away; the root
/// and a focus the model has are kept.
#[test]
fn a_focus_the_model_lacks_says_to_cd_away() {
    let index = claim_index();

    let error = index.focused(Some(&id("reports/wrk"))).unwrap_err();

    assert!(
        matches!(&error, IndexError::Gone { focus, nearest } if *focus == id("reports/wrk") && nearest.contains(&id("reports/worker"))),
        "{error:?}"
    );
    assert!(
        error.to_string().starts_with(
            "the focus /reports/wrk is no longer in the model, which was built again since `cd` \
             went there; the nearest: reports/worker"
        ),
        "{error}"
    );
    assert!(
        error.to_string().ends_with(
            "; go to one of them with `mentaldbg cd <id>`, or to the root with `mentaldbg cd`"
        ),
        "{error}"
    );
    assert_eq!(index.focused(None).unwrap(), None);
    assert_eq!(
        index.focused(Some(&id("reports/worker"))).unwrap(),
        Some(id("reports/worker"))
    );
}

/// F10: the model `mentalc build` writes for report-jobs indexes whole,
/// each record shape it writes: a step class shows the text of its name,
/// which has a "so that" too, and a behavior its anchor.
#[test]
fn the_report_jobs_model_indexes_whole() {
    let (model, anchors) = report_jobs();

    let index = Index::read(&model, Some(&anchors)).unwrap();

    let class = id("reports/level:activation/class:api-create-report-callee-s-commit");
    assert_eq!(
        index.record(&class).unwrap().to_string(),
        format!("{class}\nkind: step_class\nname: Create a pending report\n")
    );
    assert!(
        (index.record(&id("reports/api/beh:create-report")).unwrap())
            .to_string()
            .ends_with("anchor: src/app/api.py:21-21\n")
    );
    assert_eq!(index.children(None), [&id("reports")]);
}

/// F10: a path goes from the focus, `..` up one, and a leading `/` from the
/// root; an ID the path does not reach is taken whole.
#[test]
fn resolve_is_relative_to_the_focus() {
    let index = claim_index();
    let store = id("reports/db/store:report");
    let from_store = |text| index.resolve(Some(&store), text).unwrap();

    assert_eq!(
        from_store("var:status"),
        Some(id("reports/db/store:report/var:status"))
    );
    assert_eq!(from_store(".."), Some(id("reports/db")));
    assert_eq!(from_store("../.."), Some(id("reports")));
    assert_eq!(from_store("../../../.."), None);
    assert_eq!(from_store("/"), None);
    assert_eq!(from_store("/reports/api"), Some(id("reports/api")));
    assert_eq!(from_store("../../api/"), Some(id("reports/api")));
    assert_eq!(from_store("reports/worker"), Some(id("reports/worker")));
    assert!(
        matches!(index.resolve(Some(&store), "../../zzz"), Err(IndexError::Unknown { id, .. }) if id == "reports/zzz")
    );
}

/// F10, F18: a line of a model file that is no record names its file and
/// line, and says to build again.
#[test]
fn a_line_that_is_no_record_names_its_file_and_line() {
    let model = BTreeMap::from([(
        "entity.jsonl".to_owned(),
        "{\"id\":\"t/api\"}\n{\"id\":\"t//api\"}\n".to_owned(),
    )]);

    let error = Index::read(&model, None).unwrap_err().to_string();

    assert!(
        error.starts_with("line 2 of .mental/model/entity.jsonl: "),
        "{error}"
    );
    assert!(
        error.ends_with("; run `mentalc build` to write it again"),
        "{error}"
    );
}

/// F10: a kind is a word or an object of one key: not of two, nor of
/// none, nor a number.
#[test]
fn a_kind_of_two_keys_is_refused() {
    for kind in ["{\"service\":{},\"actor\":{}}", "{}", "7"] {
        let model = BTreeMap::from([(
            "entity.jsonl".to_owned(),
            format!("{{\"id\":\"t/api\",\"kind\":{kind}}}\n"),
        )]);

        let error = Index::read(&model, None).unwrap_err().to_string();

        assert!(error.contains("a kind"), "{error}");
        assert!(error.contains("an object of one key"), "{error}");
    }
}

/// F10: an anchor that does not read names its line of `anchors.jsonl`.
#[test]
fn an_anchor_that_does_not_read_names_its_line() {
    let error = Index::read(&BTreeMap::new(), Some("{\"id\":\"t/api\"}\n"))
        .unwrap_err()
        .to_string();

    assert!(
        error.starts_with("line 1 of .mental/anchors.jsonl: "),
        "{error}"
    );
}

/// F10: the JSON of a record holds what its text shows.
#[test]
fn a_record_serializes_what_it_shows() {
    let index = summarized();
    let record = index.record(&id("t/api/port:get")).unwrap();

    assert_eq!(
        serde_json::to_string(record).unwrap(),
        "{\"id\":\"t/api/port:get\",\"kind\":\"provided\",\"name\":{\"text\":\"Get a report\",\
         \"call\":\"c\"}}"
    );
}

/// Lines a model file may hold: any text, and records of a few shapes.
fn lines() -> impl Strategy<Value = String> {
    let line = prop_oneof![
        "[{}\":, a-z/\\[\\]]{0,30}",
        "[a-z]{1,4}(/[a-z]{1,4}(:[a-z]{1,4})?){0,2}".prop_map(|id| format!("{{\"id\":\"{id}\"}}")),
    ];
    proptest::collection::vec(line.prop_map(|line| line + "\n"), 0..4)
        .prop_map(|lines| lines.concat())
}

proptest! {
    /// F10: any text in a model file either indexes or fails at a line of
    /// it, and every record indexed can be listed from its parent.
    #[test]
    fn any_model_file_indexes_or_fails_at_a_line(text in lines()) {
        let model = BTreeMap::from([("entity.jsonl".to_owned(), text.clone())]);
        match Index::read(&model, None) {
            Ok(index) => {
                for id in index.records.keys() {
                    prop_assert!(index.children(id.parent().as_ref()).contains(&id));
                }
            }
            Err(IndexError::Line { line, .. }) => {
                prop_assert!((1..=text.lines().count()).contains(&line));
            }
            Err(error) => prop_assert!(false, "{error:?}"),
        }
    }
}

/// Text a path may be: `/`, `..`, the claim model's IDs and their
/// segments, and any text, run together.
fn path_text() -> impl Strategy<Value = String> {
    let ids = claim_ids();
    let segments: BTreeSet<String> = (ids.iter())
        .flat_map(|id| id.as_str().split('/'))
        .map(str::to_owned)
        .collect();
    let piece = prop_oneof![
        select(vec!["/", "..", ":", "-"]).prop_map(str::to_owned),
        select(ids).prop_map(|id| id.to_string()),
        select(segments.into_iter().collect::<Vec<_>>()),
        "\\PC{0,4}",
    ];
    proptest::collection::vec(piece, 0..6).prop_map(|pieces| pieces.concat())
}

proptest! {
    /// F10: any path from any focus names the root, or an ID the model has,
    /// which its path from the root names again, or is refused with at most
    /// [`NEAREST`] IDs nearest it.
    #[test]
    fn any_path_names_an_id_the_model_has_or_its_nearest(
        text in path_text(),
        focus in proptest::option::of(select(claim_ids())),
    ) {
        let index = claim_index();
        match index.resolve(focus.as_ref(), &text) {
            Ok(None) => {}
            Ok(Some(id)) => {
                prop_assert!(index.ids.contains(&id), "{}", id);
                let whole = index.resolve(focus.as_ref(), &format!("/{id}")).ok();
                prop_assert_eq!(whole, Some(Some(id)));
            }
            Err(IndexError::Unknown { nearest, .. }) => {
                prop_assert!((1..=NEAREST).contains(&nearest.len()), "{:?}", nearest);
            }
            Err(error) => prop_assert!(false, "{error:?}"),
        }
    }
}
