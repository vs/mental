use super::*;

#[track_caller]
fn range(text: &str) -> Versions {
    text.parse().unwrap()
}

#[test]
fn each_operator_holds_at_below_and_above_its_bound() {
    let cases = [
        (">=2.0", [false, true, true]),
        ("<=2.0", [true, true, false]),
        (">2.0", [false, false, true]),
        ("<2.0", [true, false, false]),
        ("==2.0", [false, true, false]),
        ("!=2.0", [true, false, true]),
    ];
    for (text, expected) in cases {
        let got = ["1.9.9", "2.0", "2.0.1"].map(|version| range(text).contains(version));
        assert_eq!(got, expected, "{text}");
    }
}

#[test]
fn every_clause_must_hold() {
    let celery = range(">=5.3, <6");
    assert!(celery.contains("5.7.0"));
    assert!(!celery.contains("5.2.9"));
    assert!(!celery.contains("6"));
}

#[test]
fn missing_parts_count_as_zero_and_tags_are_ignored() {
    assert!(range("==2").contains("2.0.0"));
    assert!(range(">=2.9").contains("2.9.0.post0"));
    assert!(range("<1.1").contains("1.0rc1"));
    assert!(range(">=2026.6").contains("2026.10.23"));
}

#[test]
fn a_range_that_is_not_canonical_is_rejected() {
    for text in [
        "", ">= 5", "5", ">=5,<6", ">=5;<6", ">=", ">=5.", ">=05", ">=5.x", "~=5",
    ] {
        assert_eq!(
            text.parse::<Versions>(),
            Err(VersionsError(text.to_owned())),
            "{text}"
        );
    }
    assert_eq!(
        VersionsError(">=".to_owned()).to_string(),
        "`>=` is no version range; write clauses such as `>=5.3, <6`, each one of >=, <=, >, <, \
         == or != and a release of dotted numbers"
    );
}

#[test]
fn a_range_is_written_as_it_reads() {
    let text = ">=5.3, <=6, >1, <2.0.1, ==0, !=10.2";
    assert_eq!(range(text).to_string(), text);
}
