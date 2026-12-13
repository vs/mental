use super::*;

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
