#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::collections::{BTreeMap, BTreeSet};

use clap::Parser;
use mental_model::Id;
use mentalvm::{Program, RowView, view};
use proptest::prelude::*;
use proptest::sample::select;

use super::*;
use crate::fixture::{capped_at_7, claim, claim_ids, claim_index, witness};
use crate::journal::{Action, By, Condition, Entry, Opened};
use crate::session::{Run, fold};

#[track_caller]
fn check(count: usize, limit: Option<usize>, cursor: Option<&str>) -> Result<Page<usize>, String> {
    page((1..=count).collect(), limit, cursor).map_err(|error| error.to_string())
}

/// F12: a listing pages at, just below and just above its limit, with a
/// cursor only when more remain.
#[test]
fn listings_page_at_below_and_above_the_limit() {
    let whole = |count| Page {
        items: (1..=count).collect(),
        cursor: None,
    };
    assert_eq!(check(49, None, None), Ok(whole(49)));
    assert_eq!(check(50, None, None), Ok(whole(50)));

    let first = check(51, None, None).unwrap();
    assert_eq!(first.items, whole(50).items);
    assert_eq!(
        check(51, None, first.cursor.as_deref()),
        Ok(Page {
            items: vec![51],
            cursor: None
        })
    );

    assert_eq!(
        check(51, Some(0), None),
        Err("the limit is 0, which lists nothing: list again without it, or with a limit of 1 or more".to_owned())
    );
    assert_eq!(
        check(51, None, Some("51")),
        Err("the cursor `51` is not where a listing stopped: list again without it".to_owned())
    );
}

#[test]
fn a_page_starts_at_its_cursor_and_stops_at_its_limit() {
    assert_eq!(
        check(5, Some(2), Some("2")),
        Ok(Page {
            items: vec![3, 4],
            cursor: Some("4".to_owned())
        })
    );
}

#[test]
fn a_cursor_that_is_not_a_number_is_an_error() {
    assert_eq!(
        check(5, None, Some("x")),
        Err("the cursor `x` is not where a listing stopped: list again without it".to_owned())
    );
}

/// The condition `text` names from `focus` on the claim corpus model, or
/// its error's text.
fn parsed(text: &str, focus: Option<&str>) -> Result<Condition, String> {
    let index = claim_index();
    let focus = focus.map(|focus| Id::parse(focus).unwrap());
    condition(text, index, focus.as_ref()).map_err(|error| error.to_string())
}

fn id(text: &str) -> Id {
    Id::parse(text).unwrap()
}

/// F6: each of the four forms, IDs resolved from the focus as `cd` reads
/// them: a variable and its value, with or without spaces around `=`; a
/// transition, on any variable or on one; a node or a move; `violation`.
#[test]
fn each_form_parses_with_its_ids_resolved() {
    let report = Some("reports/db/store:report");
    let status = id("reports/db/store:report/var:status");
    let transition = |var| Condition::Transition {
        var,
        from: "DONE".to_owned(),
        to: "RUNNING".to_owned(),
    };
    let done = Condition::Var {
        var: status.clone(),
        value: "DONE".to_owned(),
    };
    let rows = [
        ("var:status = DONE", report, done.clone()),
        ("reports/db/store:report/var:status=DONE", None, done),
        ("DONE->RUNNING", report, transition(None)),
        ("var:status DONE->RUNNING", report, transition(Some(status))),
        (
            "../worker/beh:generate-report/move:callee-s-commit-0",
            Some("reports/db"),
            Condition::Node {
                id: id("reports/worker/beh:generate-report/move:callee-s-commit-0"),
            },
        ),
        ("violation", None, Condition::Violation),
    ];

    for (text, focus, expected) in rows {
        assert_eq!(parsed(text, focus), Ok(expected), "{text}");
    }
}

/// F6: text that is none of the forms is refused, listing them.
#[test]
fn text_of_no_form_lists_the_forms() {
    for text in [
        "",
        "= DONE",
        "var:status =",
        "a b = DONE",
        "->RUNNING",
        "DONE->",
        "var:status DONE",
        "var:status DONE ->RUNNING",
        "DONE-",
    ] {
        assert_eq!(
            parsed(text, Some("reports/db/store:report")),
            Err(format!(
                "`{text}` is no break condition: give `<variable> = <value>`, `<from>-><to>`, \
                 `<variable> <from>-><to>`, a node or move ID, or `violation`, IDs as `cd` \
                 takes them; in a shell, quote a transition, as `'DONE->RUNNING'`, as `>` \
                 redirects"
            )),
            "{text}"
        );
    }
}

/// F6: a transition takes one `->`: text of more, which no step could
/// commit, is refused with the forms of a transition.
#[test]
fn a_transition_of_more_than_one_arrow_is_refused() {
    for text in ["A->B->C", "var:status A->B->C", "A->->B", "->->"] {
        assert_eq!(
            parsed(text, Some("reports/db/store:report")),
            Err(format!(
                "`{text}` has more than one `->`, and a transition takes one: give \
                 `<from>-><to>` or `<variable> <from>-><to>`, quoted in a shell, as \
                 `'DONE->RUNNING'`"
            )),
            "{text}"
        );
    }
}

/// F6: an ID the model lacks is refused with the index's nearest IDs, and
/// the model's root, which no condition can name, says to name an ID under
/// it.
#[test]
fn an_id_the_model_lacks_or_the_root_is_refused() {
    let unknown = parsed("reports/wrk", None).unwrap_err();
    let root = parsed(".. = DONE", Some("reports")).unwrap_err();

    assert!(
        unknown.starts_with("the model has no ID reports/wrk; the nearest: reports/worker, "),
        "{unknown}"
    );
    assert_eq!(
        root,
        "`..` names the model's root, where the condition needs a variable: name one under it, \
         as `mentaldbg ls` lists them"
    );
}

/// F6: an ID of the wrong kind is refused with the kind it is and the one
/// the form needs: a variable for `=` and a named transition, a node or a
/// move for an ID alone.
#[test]
fn an_id_of_the_wrong_kind_is_refused() {
    let rows = [
        (
            "reports/db = DONE",
            "`reports/db` names reports/db, a system, where the condition needs a variable: \
             name one, as `mentaldbg ls` lists them",
        ),
        (
            "reports DONE->RUNNING",
            "`reports` names reports, an ID with no record of its own, where the condition \
             needs a variable: name one, as `mentaldbg ls` lists them",
        ),
        (
            "reports/worker/beh:generate-report",
            "`reports/worker/beh:generate-report` names reports/worker/beh:generate-report, a \
             behavior, where the condition needs a node or a move: name one, as `mentaldbg ls` \
             lists them",
        ),
        (
            "reports/db/store:report/var:status",
            "`reports/db/store:report/var:status` names reports/db/store:report/var:status, a \
             state_var, where the condition needs a node or a move: name one, as `mentaldbg ls` \
             lists them",
        ),
    ];

    for (text, refused) in rows {
        assert_eq!(parsed(text, None), Err(refused.to_owned()), "{text}");
    }
    assert_eq!(
        parsed(
            "reports/worker/beh:generate-report/n:callee-s-commit-0",
            None
        ),
        Ok(Condition::Node {
            id: id("reports/worker/beh:generate-report/n:callee-s-commit-0"),
        })
    );
}

/// The run `open` of `opened` gives on `program`.
fn replayed((program, opened): (Program, Opened)) -> Run {
    let open = Entry {
        seq: 1,
        by: By::Person,
        action: Action::Open(opened),
    };
    fold(&program, vec![open]).unwrap().run.unwrap()
}

/// `state` at `position` of `run`, a run of the claim corpus model, its
/// store resolved from `focus`, or its error's text.
fn state_at(
    run: &Run,
    position: usize,
    focus: Option<&str>,
    args: &StateArgs,
) -> Result<State, String> {
    let index = claim_index();
    let focus = focus.map(id);
    let store = (args.store.as_deref())
        .map(|text| resolve_store(index, focus.as_ref(), text))
        .transpose()
        .map_err(|error| error.to_string())?;
    state(run, position, store.as_ref(), args).map_err(|error| error.to_string())
}

fn names(listed: &Page<ActivationView>) -> Vec<&str> {
    (listed.items.iter())
        .map(|activation| activation.name.as_str())
        .collect()
}

fn stores(listed: &Page<StoreRow>) -> Vec<&str> {
    (listed.items.iter())
        .map(|row| row.store.as_str())
        .collect()
}

/// The claim witness's view after step 14, with a second store of one row
/// beside its one: its corpus models have one store each.
fn two_stores(run: &Run) -> View {
    let mut two = view(&run.steps[..14], &run.configs[14]);
    let row = RowView {
        row: "r9".to_owned(),
        values: BTreeMap::new(),
    };
    two.stores.insert(id("reports/db/store:other"), vec![row]);
    two
}

/// F9: at 14 of the witness, `state` shows the row r1, RUNNING, and the
/// live activations a2, its write of RUNNING pending, and a3; in text one
/// line each, and as JSON.
#[test]
fn state_at_14_shows_a2_a3_and_the_row() {
    let run = replayed(claim());

    let at_14 = state_at(&run, 14, None, &StateArgs::default()).unwrap();

    assert_eq!(
        at_14.to_string(),
        "state after step 14 of 19\n\
         row reports/db/store:report r1: var:status=RUNNING\n\
         activation a2 reports/worker/port:generate-report at \
         reports/worker/beh:generate-report/n:callee-s-commit-0; pending r1 var:status=RUNNING\n\
         activation a3 reports/worker/port:generate-report at \
         reports/worker/beh:generate-report/n:callee-s3-put-object\n\
         channel reports/api/port:entry-task-app-tasks-generate-report: held m2, m3\n"
    );
    let json = serde_json::to_value(&at_14).unwrap();
    assert_eq!(
        (&json["position"], &json["length"], &json["after"]),
        (&14.into(), &19.into(), &14.into())
    );
    assert_eq!(json.get("ended"), None);
    assert_eq!(
        json["rows"],
        serde_json::json!({"items": [{
            "store": "reports/db/store:report",
            "row": "r1",
            "values": {"reports/db/store:report/var:status": "RUNNING"},
        }]})
    );
    assert_eq!(json["activations"]["items"][1]["name"], "a3");
    assert_eq!(
        json["channels"]["reports/api/port:entry-task-app-tasks-generate-report"]["held"],
        serde_json::json!(["m2", "m3"])
    );
}

/// F9: `--store`, resolved from the focus as `cd` reads it, lists that
/// store's rows and no other's, and leaves the activations.
#[test]
fn state_store_narrows_to_one_store() {
    let run = replayed(claim());
    let report = id("reports/db/store:report");

    let all = shown(two_stores(&run), 14, None, &StateArgs::default()).unwrap();
    let narrowed = shown(two_stores(&run), 14, Some(&report), &StateArgs::default()).unwrap();
    let from_focus = StateArgs {
        store: Some("store:report".to_owned()),
        ..StateArgs::default()
    };
    let at_14 = state_at(&run, 14, Some("reports/db"), &from_focus).unwrap();

    assert_eq!(
        stores(&all.rows),
        ["reports/db/store:other", "reports/db/store:report"]
    );
    assert_eq!(stores(&narrowed.rows), ["reports/db/store:report"]);
    assert_eq!(names(&narrowed.activations), ["a2", "a3"]);
    assert_eq!(stores(&at_14.shown.rows), ["reports/db/store:report"]);
}

/// F9: at 19, the step that ended the run in the illegal write and left no
/// configuration after it, `state` shows the view after 18 and how the run
/// ended.
#[test]
fn state_at_19_shows_the_view_after_18_and_the_illegal_write() {
    let run = replayed(claim());
    let ending = "the run ends in illegal write status DONE->RUNNING by \
                  app-tasks-generate-report-write-receiver-report-status-0";

    let at_19 = state_at(&run, 19, None, &StateArgs::default()).unwrap();
    let at_18 = state_at(&run, 18, None, &StateArgs::default()).unwrap();

    assert_eq!(at_19.shown, at_18.shown);
    assert_eq!((at_19.after, at_18.after), (18, 18));
    assert_eq!((at_19.ended.as_deref(), at_18.ended), (Some(ending), None));
    assert_eq!(
        at_19.to_string().lines().next(),
        Some(
            format!(
                "state after step 18 of 19; step 19 ended the run, leaving no state after it: \
                 {ending}"
            )
            .as_str()
        )
    );
    assert_eq!(serde_json::to_value(&at_19).unwrap()["ended"], ending);
}

/// F9: at 21 of the deadlock witness, which ended the run, `state` shows
/// the locks, a5 waiting for a4's, and the deadlock; at 9, a wire's
/// message queued beside the one it holds.
#[test]
fn state_at_the_deadlock_shows_the_locks_and_who_waits() {
    let run = replayed(witness("bug/deadlock"));
    let at = |position| state(&run, position, None, &StateArgs::default()).unwrap();

    assert_eq!(
        at(21).to_string(),
        "state after step 20 of 21; step 21 ended the run, leaving no state after it: the run \
         ends in deadlock\n\
         row reports/db/store:report r1: var:status=RUNNING\n\
         row reports/db/store:report r2: var:status=PENDING\n\
         activation a4 reports/worker/port:generate-report at \
         reports/worker/beh:generate-report/n:callee-s-query-all\n\
         activation a5 reports/worker/port:generate-report at \
         reports/worker/beh:generate-report/n:callee-s-query-all, waiting\n\
         channel reports/api/port:entry-task-app-tasks-generate-report: held m4, m5\n\
         lock r1 held by a4\n\
         lock r2 held by a5\n"
    );
    assert!(
        at(9).to_string().contains(
            "channel reports/api/port:entry-task-app-tasks-generate-report: queued m4; held m2\n"
        ),
        "{}",
        at(9)
    );
}

/// F9: the depth cap ends a run after its last step, which leaves a
/// configuration, so there `state` shows it, as at 0, with no ending.
#[test]
fn state_at_a_capped_runs_end_shows_the_view_after_it() {
    let run = replayed(capped_at_7());

    let at_7 = state_at(&run, 7, None, &StateArgs::default()).unwrap();
    let at_0 = state_at(&run, 0, None, &StateArgs::default()).unwrap();

    assert_eq!((at_7.after, at_7.ended.as_deref()), (7, None));
    assert!(
        at_7.to_string().starts_with("state after step 7 of 7\n"),
        "{at_7}"
    );
    assert_eq!(at_0.to_string(), "state after step 0 of 7\n");
}

/// F9: `--activation` lists only the one the view names so, and leaves the
/// rows; a name no live activation has is refused with the names live
/// there, or, with none live, saying so.
#[test]
fn state_activation_narrows_to_one_and_refuses_a_name_not_live() {
    let run = replayed(claim());
    let named = |name: &str| StateArgs {
        activation: Some(name.to_owned()),
        ..StateArgs::default()
    };

    let a3 = state_at(&run, 14, None, &named("a3")).unwrap();

    assert_eq!(names(&a3.shown.activations), ["a3"]);
    assert_eq!(stores(&a3.shown.rows), ["reports/db/store:report"]);
    assert_eq!(
        state_at(&run, 14, None, &named("a9")).unwrap_err(),
        "no live activation is named a9 at step 14; name one that is: a2, a3"
    );
    assert_eq!(
        state_at(&run, 0, None, &named("a1")).unwrap_err(),
        "no live activation is named a1 at step 0, as none is live; show the state without \
         `--activation`"
    );
}

/// F9: a `--store` the model lacks is refused with the IDs nearest it; the
/// model's root, or an ID that is no store, with what it names.
#[test]
fn state_store_refuses_an_id_that_names_no_store() {
    let run = replayed(claim());
    let refused = |focus, store: &str| {
        let args = StateArgs {
            store: Some(store.to_owned()),
            ..StateArgs::default()
        };
        state_at(&run, 14, focus, &args).unwrap_err()
    };

    let unknown = refused(None, "reports/db/store:repot");

    assert!(
        unknown.starts_with("the model has no ID reports/db/store:repot; the nearest: "),
        "{unknown}"
    );
    assert_eq!(
        refused(Some("reports"), ".."),
        "`..` names the model's root, where `--store` needs a store: name one under it, as \
         `mentaldbg ls` lists them"
    );
    assert_eq!(
        refused(None, "reports/db/store:report/var:status"),
        "`reports/db/store:report/var:status` names reports/db/store:report/var:status, a \
         state_var, where `--store` needs a store: name one, as `mentaldbg ls` lists them"
    );
}

/// F12: the rows and the activations page apart, each to the limit with a
/// cursor of its own; each hint repeats the narrowing, the limit and the
/// other list's cursor, so that following it lists the same state's next
/// page; a cursor past its list is refused, naming its flag, and a limit
/// of 0 too.
#[test]
fn state_pages_rows_and_activations_each_with_its_cursor() {
    let run = replayed(claim());
    let paged =
        |activation: Option<&str>, rows: Option<&str>, activations: Option<&str>| StateArgs {
            activation: activation.map(str::to_owned),
            limit: Some(1),
            rows_cursor: rows.map(str::to_owned),
            activations_cursor: activations.map(str::to_owned),
            ..StateArgs::default()
        };
    let store = StateArgs {
        store: Some("reports/db/store:report".to_owned()),
        ..paged(None, None, None)
    };

    let first = state_at(&run, 14, None, &store).unwrap();
    let next = state_at(&run, 14, None, &paged(None, None, Some("1"))).unwrap();
    let rows = shown(two_stores(&run), 14, None, &paged(Some("a3"), None, None)).unwrap();
    let both = shown(two_stores(&run), 14, None, &paged(None, None, Some("1"))).unwrap();

    assert_eq!(names(&first.shown.activations), ["a2"]);
    assert!(
        first.to_string().contains(
            "more activations remain: list them with state --store /reports/db/store:report \
             --limit 1 --activations-cursor 1\n"
        ),
        "{first}"
    );
    assert_eq!(names(&next.shown.activations), ["a3"]);
    assert_eq!(next.shown.activations.cursor, None);
    assert_eq!(stores(&rows.rows), ["reports/db/store:other"]);
    assert!(
        rows.to_string().contains(
            "more rows remain: list them with state --activation a3 --limit 1 --rows-cursor 1\n"
        ),
        "{rows}"
    );
    assert!(
        both.to_string().contains(
            "more rows remain: list them with state --limit 1 --activations-cursor 1 \
             --rows-cursor 1\n"
        ),
        "{both}"
    );
    assert_eq!(
        state_at(&run, 14, None, &paged(None, Some("1"), None)).unwrap_err(),
        "`--rows-cursor 1` is not where the rows' listing stopped: list again without it"
    );
    assert_eq!(
        state_at(&run, 14, None, &paged(None, None, Some("2"))).unwrap_err(),
        "`--activations-cursor 2` is not where the activations' listing stopped: list again \
         without it"
    );
    let nothing = StateArgs {
        limit: Some(0),
        ..StateArgs::default()
    };
    assert_eq!(
        state_at(&run, 14, None, &nothing).unwrap_err(),
        "the limit is 0, which lists nothing: list again without it, or with a limit of 1 or \
         more"
    );
}

/// An ID of the claim model as `break` may name it, a third of the time a
/// variable and a third a node, and the focus it is named from: as the
/// path from its parent or grandparent, the focus then, or whole from any
/// focus.
fn named() -> impl Strategy<Value = (String, Option<Id>)> {
    let ids = claim_ids();
    let kind = |id: &Id| claim_index().record(id).map(|record| record.kind.clone());
    let (vars, others): (Vec<Id>, Vec<Id>) =
        (ids.iter().cloned()).partition(|id| kind(id).as_deref() == Some("state_var"));
    let nodes: Vec<Id> = (others.iter())
        .filter(|id| id.parent().and_then(|up| kind(&up)).as_deref() == Some("behavior"))
        .cloned()
        .collect();
    let id = prop_oneof![select(vars), select(nodes), select(ids.clone())];
    (id, proptest::option::of(select(ids)), 0..3usize).prop_map(|(id, focus, up)| {
        let ancestors: Vec<Id> = std::iter::successors(id.parent(), Id::parent).collect();
        match ancestors.get(up) {
            Some(ancestor) if up < 2 => {
                let path = &id.as_str()[ancestor.as_str().len() + "/".len()..];
                (path.to_owned(), Some(ancestor.clone()))
            }
            _ => (id.to_string(), focus),
        }
    })
}

/// A break condition's text and the focus it is read from: text of each
/// form, its IDs the claim model's or not, and any text run together from
/// the forms' pieces, the claim model's IDs and their segments.
fn condition_text() -> impl Strategy<Value = (String, Option<Id>)> {
    let ids = claim_ids();
    let focus = proptest::option::of(select(ids.clone()));
    let segments: BTreeSet<String> = (ids.iter())
        .flat_map(|id| id.as_str().split('/'))
        .map(str::to_owned)
        .collect();
    let grammar = vec![
        "=",
        "->",
        "-",
        " ",
        "/",
        "..",
        ":",
        "violation",
        "DONE",
        "RUNNING",
    ];
    let piece = prop_oneof![
        select(grammar).prop_map(str::to_owned),
        select(ids).prop_map(|id| id.to_string()),
        select(segments.into_iter().collect::<Vec<_>>()),
        "\\PC{0,4}",
    ];
    let pieces = proptest::collection::vec(piece, 0..6).prop_map(|pieces| pieces.concat());
    let value = prop_oneof![
        select(vec!["DONE", "RUNNING", "-", ">", "->", "="]).prop_map(str::to_owned),
        "\\PC{0,4}",
    ];
    let equals = select(vec!["=", " = ", "= ", " ="]);
    prop_oneof![
        (named(), equals, value.clone())
            .prop_map(|((id, focus), equals, value)| (format!("{id}{equals}{value}"), focus)),
        (value.clone(), value.clone(), focus.clone())
            .prop_map(|(from, to, focus)| (format!("{from}->{to}"), focus)),
        (named(), value.clone(), value)
            .prop_map(|((id, focus), from, to)| (format!("{id} {from}->{to}"), focus)),
        named(),
        Just(("violation".to_owned(), None)),
        (pieces, focus),
    ]
}

proptest! {
    /// F6: any text either names a condition or is refused, and a condition
    /// prints as `break` takes it: what it prints names it again, from the
    /// root and from the focus it was set from.
    #[test]
    fn any_text_is_refused_or_a_condition_that_prints_as_break_takes_it(
        (text, focus) in condition_text(),
    ) {
        let index = claim_index();
        if let Ok(set) = condition(&text, index, focus.as_ref()) {
            let shown = set.to_string();
            for from in [None, focus.as_ref()] {
                let again = condition(&shown, index, from).map_err(|error| error.to_string());
                prop_assert_eq!(again, Ok(set.clone()), "{} from {:?}", shown, from);
            }
        }
    }
}

/// F14: each action is defined once: its command-line form parses and,
/// with `--json`, runs on the claim witness and prints one JSON object, and
/// `tools/list` lists it by the same name with its arguments and `project`
/// as the input schema's properties; `task_next` and `task_submit` are
/// listed too, as MCP tools only, no actions.
#[test]
fn every_action_parses_runs_and_is_listed() {
    let dir = crate::fixture::project("bug/claim");
    let (_, opened) = claim();
    let entry = Entry {
        seq: 1,
        by: By::Person,
        action: Action::Open(opened),
    };
    std::fs::write(
        dir.path().join(".mental/session.jsonl"),
        crate::journal::line(&entry),
    )
    .unwrap();
    let record = (claim_ids().into_iter())
        .find(|id| claim_index().record(id).is_some())
        .map(|id| format!("/{id}"))
        .unwrap();
    let actions: Vec<Vec<&str>> = vec![
        vec!["where"],
        vec!["level", "move"],
        vec!["next"],
        vec!["step"],
        vec!["finish"],
        vec!["back-next"],
        vec!["back-step"],
        vec!["back-finish"],
        vec!["goto", "13"],
        vec!["cd"],
        vec!["ls"],
        vec!["show", &record],
        vec!["break", "violation"],
        vec!["breaks"],
        vec!["continue"],
        vec!["back-continue"],
        vec!["delete", "1"],
        vec!["state"],
        vec!["goto", "11"],
        vec!["choices"],
        vec!["flip"],
        vec!["choose", "1"],
        vec!["note", "the", "claim"],
        vec!["notes"],
        vec!["save", "forked.json"],
        vec!["run"],
        vec!["search"],
        vec!["open", "forked.json"],
        vec!["history"],
    ];

    for action in &actions {
        let cli =
            crate::cli::Cli::try_parse_from(["mentaldbg"].iter().chain(action).chain(&["--json"]))
                .unwrap_or_else(|error| unreachable!("{action:?} parses: {error}"));
        let mut out = Vec::new();
        crate::cli::execute(
            &cli,
            dir.path(),
            By::Person,
            std::time::Duration::ZERO,
            &mut std::io::empty(),
            &mut out,
        )
        .unwrap_or_else(|error| unreachable!("{action:?} runs: {error:#}"));
        let printed: serde_json::Value = serde_json::from_slice(&out).unwrap();
        assert!(printed.is_object(), "{action:?} prints {printed}");
    }

    let line = Command::augment_subcommands(clap::Command::new("mentaldbg"));
    let names: BTreeSet<&str> = line
        .get_subcommands()
        .map(clap::Command::get_name)
        .collect();
    let ran: BTreeSet<&str> = actions.iter().map(|action| action[0]).collect();
    assert_eq!(ran, names, "the test runs every action");
    assert!(!names.contains("task_next") && !names.contains("task_submit"));
    let (tools, tasks): (Vec<_>, Vec<_>) = (crate::mcp::tools().into_iter())
        .partition(|tool| line.find_subcommand(&tool.name).is_some());
    let tasks: Vec<String> = tasks.into_iter().map(|tool| tool.name).collect();
    assert_eq!(tasks, ["task_next", "task_submit"]);
    assert_eq!(tools.len(), names.len());
    for tool in &tools {
        let action = (line.find_subcommand(&tool.name))
            .unwrap_or_else(|| unreachable!("{} is an action", tool.name));
        let mut arguments: BTreeSet<&str> = action
            .get_arguments()
            .map(|argument| argument.get_id().as_str())
            .collect();
        arguments.insert("project");
        let properties: BTreeSet<&str> = tool.input_schema["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(properties, arguments, "{}", tool.name);
        let described = tool.description.split_whitespace().collect::<Vec<_>>();
        assert_eq!(
            described.join(" "),
            format!("{}.", action.get_about().unwrap()),
            "{}",
            tool.name
        );
    }
}
