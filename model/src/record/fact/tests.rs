use super::*;

#[test]
fn an_obligation_kind_is_written_as_its_word_in_ids() {
    for kind in [
        ObligationKind::Condition,
        ObligationKind::Loop,
        ObligationKind::Handler,
        ObligationKind::Exit,
    ] {
        let json = serde_json::to_string(&kind).unwrap();
        assert_eq!(json, format!("\"{}\"", kind.as_str()));
        assert_eq!(serde_json::from_str::<ObligationKind>(&json).unwrap(), kind);
    }
}

#[test]
fn an_effect_kind_names_no_library() {
    let kinds = [
        EffectKind::Read,
        EffectKind::Write,
        EffectKind::Flush,
        EffectKind::Send,
        EffectKind::Request,
        EffectKind::Clock,
        EffectKind::Random,
    ];
    let json = serde_json::to_string(&kinds).unwrap();
    assert_eq!(
        json,
        r#"["read","write","flush","send","request","clock","random"]"#
    );
    assert_eq!(
        serde_json::from_str::<Vec<EffectKind>>(&json).unwrap(),
        kinds
    );
}
