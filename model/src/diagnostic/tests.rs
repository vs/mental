use super::*;

/// Writes `diagnostic` and reads it back, and gives its severity and line.
#[track_caller]
fn check(diagnostic: &Diagnostic) -> String {
    let json = serde_json::to_string(diagnostic).unwrap();
    assert_eq!(
        &serde_json::from_str::<Diagnostic>(&json).unwrap(),
        diagnostic
    );
    format!("{:?} {json}", diagnostic.code.severity())
}

fn about(code: Code) -> Diagnostic {
    Diagnostic {
        id: None,
        code,
        at: None,
        message: "m".to_owned(),
    }
}

#[test]
fn every_code_has_a_stable_name_and_a_severity() {
    let lines: Vec<String> = Code::ALL
        .into_iter()
        .map(|code| check(&about(code)))
        .collect();
    assert_eq!(
        lines.join("\n"),
        r#"Error {"code":"anchor-broken","message":"m"}
Error {"code":"charter-unchecked","message":"m"}
Warning {"code":"config-optional","message":"m"}
Error {"code":"declaration-symbol-missing","message":"m"}
Error {"code":"declaration-version","message":"m"}
Error {"code":"duplicate-id","message":"m"}
Error {"code":"entry-missing","message":"m"}
Error {"code":"environment-missing","message":"m"}
Error {"code":"group-unchecked","message":"m"}
Warning {"code":"isolation-repeated","message":"m"}
Error {"code":"isolation-unknown","message":"m"}
Warning {"code":"isolation-unknown-unreached","message":"m"}
Error {"code":"late-ack-repeated","message":"m"}
Error {"code":"late-ack-unknown","message":"m"}
Error {"code":"levels-class-id-taken","message":"m"}
Warning {"code":"levels-no-subject","message":"m"}
Error {"code":"levels-too-many-classes","message":"m"}
Error {"code":"lock-ambiguous","message":"m"}
Error {"code":"lock-invalid","message":"m"}
Error {"code":"lock-missing","message":"m"}
Error {"code":"lock-version-unknown","message":"m"}
Error {"code":"module-missing","message":"m"}
Warning {"code":"module-missing-unreached","message":"m"}
Warning {"code":"module-optional","message":"m"}
Warning {"code":"move-race","message":"m"}
Error {"code":"name-unchecked","message":"m"}
Warning {"code":"outcome-unhandled","message":"m"}
Error {"code":"pack-invalid","message":"m"}
Error {"code":"pack-missing","message":"m"}
Error {"code":"project-invalid","message":"m"}
Error {"code":"project-missing","message":"m"}
Error {"code":"python-version-unknown","message":"m"}
Error {"code":"reference-missing","message":"m"}
Error {"code":"site-unresolved","message":"m"}
Warning {"code":"state-stranded","message":"m"}
Error {"code":"step-unchecked","message":"m"}
Error {"code":"summary-unchecked","message":"m"}
Warning {"code":"syntax-error","message":"m"}
Warning {"code":"term-addition-unchecked","message":"m"}
Error {"code":"term-unchecked","message":"m"}"#
    );
}

#[test]
fn a_diagnostic_names_its_record_and_place() {
    let diagnostic = Diagnostic {
        id: Some(Id::parse("reports/unit:reports").unwrap()),
        at: Some(Location {
            path: "uv.lock".to_owned(),
            lines: Lines::new(1, 1).unwrap(),
        }),
        ..about(Code::LockVersionUnknown)
    };
    assert_eq!(
        check(&diagnostic),
        r#"Error {"id":"reports/unit:reports","code":"lock-version-unknown","at":{"path":"uv.lock","lines":[1,1]},"message":"m"}"#
    );
}

#[test]
fn codes_sort_by_name() {
    let names = Code::ALL.map(|code| serde_json::to_string(&code).unwrap());
    assert!(
        Code::ALL.is_sorted_by(|a, b| a < b),
        "ALL lists every code in declared order"
    );
    assert!(
        names.is_sorted_by(|a, b| a < b),
        "codes are declared in name order: {names:?}"
    );
}
