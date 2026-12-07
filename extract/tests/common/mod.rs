//! What the tests of stage 3 share.

use mental_model::{Behavior, EdgeWhen, NodeKind};

/// `behaviors` without the edges a move's evidence gives its closing node:
/// a flush's exceptions, which its effect does not name. No code derives
/// them until moves are derived.
pub fn without_evidence(behaviors: Vec<Behavior>) -> Vec<Behavior> {
    behaviors
        .into_iter()
        .map(|mut behavior| {
            let flushes: Vec<_> = behavior
                .nodes
                .iter()
                .filter(|node| node.kind == NodeKind::Flush)
                .map(|node| Some(node.id.clone()))
                .collect();
            behavior.edges.retain(|edge| {
                !(flushes.contains(&edge.from) && matches!(edge.when, Some(EdgeWhen::Raises(_))))
            });
            behavior
        })
        .collect()
}
