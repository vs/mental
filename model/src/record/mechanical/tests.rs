use super::*;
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
