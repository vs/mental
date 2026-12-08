//! The composition check (spec 8.2): what a store raises from its own
//! state, because of another activation, is handled where the move that
//! causes it closes.

use mental_model::{Code, Diagnostic, Edge, EdgeWhen, Evidence, External};

use super::{Model, external, joined};

pub(super) fn check(model: &Model) -> Vec<Diagnostic> {
    let mut found = Vec::new();
    for r#move in &model.mechanical.moves {
        let behavior = model.behavior(r#move);
        let leaves = |raised: &External| {
            behavior.edges.contains(&Edge {
                from: Some(r#move.closes.clone()),
                to: None,
                when: Some(EdgeWhen::Raises(raised.clone())),
            })
        };
        let unhandled: Vec<(String, String)> = r#move
            .evidence
            .iter()
            .filter_map(outcome)
            .filter(|(raised, _, _)| leaves(raised))
            .map(|(raised, cause, fix)| {
                let raised = external(raised);
                (
                    format!("{raised} when {cause}"),
                    format!("catch {raised}{fix}"),
                )
            })
            .collect();
        if unhandled.is_empty() {
            continue;
        }
        let name = model.name(behavior);
        let (raises, fixes): (Vec<&str>, Vec<&str>) = unhandled
            .iter()
            .map(|(raise, fix)| (raise.as_str(), fix.as_str()))
            .unzip();
        let them = if unhandled.len() == 1 { "it" } else { "them" };
        found.push(Diagnostic {
            id: Some(r#move.id.clone()),
            code: Code::OutcomeUnhandled,
            at: None,
            message: format!(
                "prediction: the move closing at {} in {name} raises {}, and {name} does not \
                 catch {them}, so it ends with the error; {}",
                model.at(model.closes(r#move)),
                raises.join(", and "),
                fixes.join(", and "),
            ),
        });
    }
    found
}

/// What a piece of evidence makes the store raise, why, and how to
/// handle it.
fn outcome(evidence: &Evidence) -> Option<(&External, String, &'static str)> {
    match evidence {
        Evidence::Isolation {
            level,
            raises: Some(raised),
            ..
        } => Some((
            raised,
            format!(
                "another activation's transaction conflicts with its own at the {} level",
                level.word()
            ),
            " and run the transaction again",
        )),
        Evidence::Version { raises, .. } => Some((
            raises,
            "another activation has changed the row since it read it".to_owned(),
            ", read the row again and redo the change",
        )),
        Evidence::Unique { fields, raises } => Some((
            raises,
            format!(
                "another activation has inserted a row with the same {} first",
                joined(fields.iter().map(String::as_str), "and")
            ),
            " and use the row the other activation inserted",
        )),
        Evidence::Isolation { raises: None, .. }
        | Evidence::Lock { .. }
        | Evidence::Conditional { .. } => None,
    }
}

#[cfg(test)]
mod tests;
