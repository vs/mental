use mental_model::Id;

use super::*;
use crate::fixture::records;
use crate::index::Index;
use crate::journal::Condition;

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
    let index = Index::read(&records("bug/claim"), None).unwrap();
    let focus = focus.map(|focus| Id::parse(focus).unwrap());
    condition(text, &index, focus.as_ref()).map_err(|error| error.to_string())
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
        "`..` names the model's root, which a condition cannot name: name a variable, node or \
         move under it, as `mentaldbg ls` lists them"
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
