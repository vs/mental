use super::*;

/// Reads one anchor and writes it back, or gives the error.
#[track_caller]
fn check(json: &str) -> String {
    match serde_json::from_str::<Anchor>(json) {
        Ok(anchor) => serde_json::to_string(&anchor).unwrap(),
        Err(error) => error.to_string(),
    }
}

#[test]
fn an_anchor_writes_its_lines_as_a_pair() {
    let json = r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[1,3],"quote":"[project]"}"#;
    assert_eq!(check(json), json);
}

#[test]
fn one_line_is_a_range_whose_ends_meet() {
    let json = r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[4,4],"quote":"[project]"}"#;
    assert_eq!(check(json), json);
}

#[test]
fn lines_count_from_one() {
    assert_eq!(
        check(
            r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[0,3],"quote":"[project]"}"#
        ),
        "lines are `[first, last]`, counted from 1, with first <= last at line 1 column 66"
    );
}

#[test]
fn the_last_line_cannot_come_before_the_first() {
    assert_eq!(
        check(
            r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[3,2],"quote":"[project]"}"#
        ),
        "lines are `[first, last]`, counted from 1, with first <= last at line 1 column 66"
    );
}

#[test]
fn lines_are_a_pair() {
    assert_eq!(
        check(
            r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[3],"quote":"[project]"}"#
        ),
        "invalid length 1, expected an array of length 2 at line 1 column 64"
    );
}

#[test]
fn an_unknown_field_is_rejected() {
    assert_eq!(
        check(
            r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[1,1],"quote":"[project]","symbol":"x"}"#
        ),
        "unknown field `symbol`, expected one of `id`, `path`, `lines`, `quote` at line 1 column 95"
    );
}

#[test]
fn every_field_is_required() {
    assert_eq!(
        check(r#"{"id":"reports/unit:reports","path":"pyproject.toml","lines":[1,1]}"#),
        "missing field `quote` at line 1 column 67"
    );
}

fn anchor(first: u32, last: u32, quote: &str) -> Anchor {
    Anchor {
        id: crate::Id::parse("reports/unit:reports").unwrap(),
        path: "src/app/tasks.py".to_owned(),
        lines: Lines::new(first, last).unwrap(),
        quote: quote.to_owned(),
    }
}

/// The status of an anchor at `first..=last` quoting `quote`, against `text`.
#[track_caller]
fn status(first: u32, last: u32, quote: &str, text: &str) -> String {
    match anchor(first, last, quote).status(Some(text)) {
        AnchorStatus::Exact => "exact".to_owned(),
        AnchorStatus::Moved(lines) => format!("moved to {}-{}", lines.first(), lines.last()),
        AnchorStatus::Broken => "broken".to_owned(),
    }
}

/// `count` lines, `line 1` to `line <count>`, each ended by a newline.
fn numbered(count: u32) -> String {
    let lines: Vec<String> = (1..=count).map(|n| format!("line {n}")).collect();
    lines.join("\n") + "\n"
}

#[test]
fn f2_status_exact() {
    assert_eq!(status(2, 2, "line 2", &numbered(3)), "exact");
    assert_eq!(status(2, 3, "line 2\nline 3", &numbered(3)), "exact");
    assert_eq!(status(3, 3, "line 3", "line 1\nline 2\nline 3"), "exact");
}

#[test]
fn f2_status_moved_two_lines_down() {
    let text = format!("new\nnew\n{}", numbered(5));
    assert_eq!(status(2, 3, "line 2\nline 3", &text), "moved to 4-5");
}

#[test]
fn f2_status_repeated_quote_moves_to_nearest() {
    let mut lines: Vec<String> = (1..=30).map(|n| format!("line {n}")).collect();
    for at in [10, 20, 30] {
        lines[at - 1] = "    s.commit()".to_owned();
    }
    let text = lines.join("\n");
    assert_eq!(status(18, 18, "    s.commit()", &text), "moved to 20-20");
    assert_eq!(status(28, 28, "    s.commit()", &text), "moved to 30-30");
    assert_eq!(status(15, 15, "    s.commit()", &text), "moved to 10-10");
    assert_eq!(status(20, 20, "    s.commit()", &text), "exact");
}

#[test]
fn f2_status_broken_when_edited() {
    assert_eq!(status(2, 2, "line two", &numbered(3)), "broken");
    assert_eq!(status(2, 3, "line 2\nline 4", &numbered(5)), "broken");
    assert_eq!(status(2, 2, "line", &numbered(3)), "broken");
}

#[test]
fn f2_status_broken_when_file_absent() {
    assert_eq!(anchor(1, 1, "line 1").status(None), AnchorStatus::Broken);
}

#[test]
fn f2_status_lines_past_the_end() {
    assert_eq!(status(9, 9, "line 9", &numbered(3)), "broken");
    assert_eq!(status(9, 9, "line 3", &numbered(3)), "moved to 3-3");
    assert_eq!(status(3, 4, "line 3\nline 4", &numbered(3)), "broken");
    assert_eq!(status(1, 1, "", ""), "exact");
}

#[test]
fn f2_status_crlf_and_non_ascii() {
    let text = "a = 1\r\nnom = \"é\"\r\nb = 2\r\n";
    assert_eq!(status(2, 2, "nom = \"é\"", text), "exact");
    assert_eq!(status(2, 3, "nom = \"é\"\r\nb = 2", text), "exact");
    assert_eq!(status(1, 1, "nom = \"é\"", text), "moved to 2-2");
}

proptest::proptest! {
    #[test]
    fn f2_a_quoted_range_is_exact_and_follows_inserted_lines(
        lines in proptest::collection::vec("[a-c ]{0,3}", 1..12),
        from in 0usize..12,
        len in 1usize..4,
        added in 0u32..4,
    ) {
        let from = from % lines.len();
        let to = (from + len).min(lines.len());
        let quote = lines[from..to].join("\n");
        let (first, last) = (u32::try_from(from).unwrap() + 1, u32::try_from(to).unwrap());
        let text = lines.join("\n");
        proptest::prop_assert_eq!(status(first, last, &quote, &text), "exact");

        let shifted: Vec<&str> = std::iter::repeat_n("zzz", added as usize)
            .chain(lines.iter().map(String::as_str))
            .collect();
        let quoted: Vec<&str> = lines[from..to].iter().map(String::as_str).collect();
        let holds = |place: Lines| {
            shifted.get(place.first() as usize - 1..place.last() as usize) == Some(&quoted[..])
        };
        let copies = shifted.windows(quoted.len()).filter(|window| *window == quoted).count();
        let there = Lines::new(first + added, last + added).unwrap();
        match anchor(first, last, &quote).status(Some(&shifted.join("\n"))) {
            AnchorStatus::Exact => proptest::prop_assert!(holds(Lines::new(first, last).unwrap())),
            AnchorStatus::Moved(place) => {
                proptest::prop_assert!(holds(place));
                proptest::prop_assert!(copies > 1 || place == there);
            }
            AnchorStatus::Broken => proptest::prop_assert!(false, "the quote is in the file"),
        }
    }

    #[test]
    fn f2_status_never_panics(
        first in 1u32..40,
        len in 0u32..5,
        quote in "[a-b\r\n]{0,6}",
        text in proptest::option::of("[a-b\r\n]{0,30}"),
    ) {
        let _ = anchor(first, first + len, &quote).status(text.as_deref());
    }
}
