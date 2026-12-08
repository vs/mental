//! Settings: a library option the code fixes to a value, where a setting
//! rule names it, as an argument of a call (`expire_on_commit=False`) or a
//! write to a member (`celery.conf.task_acks_late = True`). The value is
//! kept as written.

use mental_model::{Kind, RuleKind, Setting, SettingValue, SiteKind, slugify};
use ruff_text_size::{Ranged, TextRange};

use super::entries::source;
use super::facts::{Context, Place, Syntax, select};

/// The settings of one file, each with the range of its site.
pub(super) fn settings(context: &Context, syntax: &Syntax) -> Vec<(Setting, TextRange)> {
    let mut found = Vec::new();
    for (call, _) in &syntax.calls {
        let Some((site, rules)) = context.rules_at(call.range(), SiteKind::Callee) else {
            continue;
        };
        for (rule, used) in rules {
            if rule.member.is_none() {
                found.extend(setting(
                    context,
                    rule,
                    *used,
                    site,
                    &Place::Call(call),
                    call.range(),
                ));
            }
        }
    }
    for (target, assigned, _) in &syntax.writes {
        let (site, _) = context
            .site(target.range(), SiteKind::WriteReceiver)
            .expect("every attribute assigned to is a site");
        let place = Place::Write {
            receiver: &target.value,
            assigned,
        };
        for (rule, used) in context.rules_of(&target.value) {
            if rule.member.as_deref() == Some(target.attr.as_str()) {
                found.extend(setting(context, rule, *used, site, &place, target.range()));
            }
        }
    }
    found
}

/// The setting `rule` makes at `place`, when it is a setting rule whose
/// value the code gives there.
fn setting(
    context: &Context,
    rule: &mental_model::Rule,
    used: super::facts::UsedPack,
    site: &mental_model::Id,
    place: &Place,
    range: TextRange,
) -> Option<(Setting, TextRange)> {
    if let RuleKind::Setting {
        name,
        value: SettingValue::From(value),
        ..
    } = &rule.kind
    {
        let value = select(value, place, context.text)?.written(context.text);
        let words = format!("{} {name}", used.pack.pack.package);
        let slug = slugify(&words).expect("a setting's words hold its package's name");
        let id = context.unit.child(Kind::Setting, &slug);
        Some((
            Setting {
                id,
                name: name.clone(),
                value,
                site: site.clone(),
                rule: rule.id.clone(),
                source: source(used.record),
            },
            range,
        ))
    } else {
        None
    }
}

#[cfg(test)]
mod tests;
