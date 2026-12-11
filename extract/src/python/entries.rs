//! Entry points, through the slot rules of packs: a decorator whose symbol
//! a slot rule is about registers a route, a task or a command, and a write
//! of a table to the member a schedule rule names registers one timer per
//! item. A slot whose required field the code gives no literal for
//! registers nothing: the extractor does not guess it.

use mental_model::{
    Definition, Entry, EntryKind, Id, Kind, Measure, RouterSelector, RuleKind, Runs, Selector,
    SiteKind, Slot, Source, slugify,
};
use ruff_python_ast::Expr;
use ruff_text_size::{Ranged, TextRange};

use super::PythonFile;
use super::facts::{Context, Kept, Place, Syntax, Value, receiver, select};
use super::lookup::Lookup;

/// A timer, before the task it starts is known by its entry.
pub(super) struct Scheduled {
    pub(super) name: Option<String>,
    /// The name of the task it starts, as the code writes it.
    pub(super) runs: String,
    pub(super) every: u64,
    pub(super) site: Id,
    pub(super) source: Source,
    pub(super) range: TextRange,
}

/// The routes, tasks and commands of one file, each with the ID of the
/// slot rule that registers it and the range of its decorator, and its
/// timers.
pub(super) fn entries(
    context: &Context,
    syntax: &Syntax,
    lookup: &Lookup,
) -> (Vec<(Entry, Id, TextRange)>, Vec<Scheduled>) {
    let mut found = Vec::new();
    for (def, at) in &syntax.decorated {
        for decorator in &def.decorator_list {
            let expression = &decorator.expression;
            let (site, rules) = context
                .rules_at(expression.range(), SiteKind::Decorator)
                .expect("every decorator is a site");
            let place = Place::Decorator {
                expression,
                decorated: at.clone(),
                name: def.name.as_str(),
            };
            for (rule, used) in rules {
                let RuleKind::Slot(slot) = &rule.kind else {
                    continue;
                };
                let Some((kind, handler)) = registered(slot, &place, context, lookup) else {
                    continue;
                };
                let words = format!("{} {}.{}", kind_word(&kind), handler.module, handler.name);
                found.push((
                    Entry {
                        id: entry_id(context.unit, &words),
                        kind,
                        site: site.clone(),
                        source: source(used.record),
                    },
                    rule.id.clone(),
                    expression.range(),
                ));
            }
        }
    }
    let mut scheduled = Vec::new();
    for (target, assigned, _) in &syntax.writes {
        let (site, _) = context
            .site(target.range(), SiteKind::WriteReceiver)
            .expect("every attribute assigned to is a site");
        for (rule, used) in context.rules_of(&target.value) {
            if rule.member.as_deref() != Some(target.attr.as_str()) {
                continue;
            }
            if let RuleKind::Slot(Slot::Schedule {
                each,
                name,
                runs,
                every,
            }) = &rule.kind
            {
                let write = Place::Write {
                    receiver: &target.value,
                    assigned,
                };
                let Some(Value::Expr(Expr::Dict(table))) = select(each, &write, context.text)
                else {
                    continue;
                };
                for item in table {
                    let Some(key) = &item.key else {
                        continue;
                    };
                    let place = Place::Item {
                        key,
                        value: &item.value,
                    };
                    let take = |selector: &Selector| select(selector, &place, context.text);
                    let timer = (|| {
                        Some(Scheduled {
                            name: match take(name) {
                                Some(value) => Some(value.string()?),
                                None => None,
                            },
                            runs: take(runs)?.string()?,
                            every: duration(every, &place, context.text)?,
                            site: site.clone(),
                            source: source(used.record),
                            range: target.range(),
                        })
                    })();
                    scheduled.extend(timer);
                }
            }
        }
    }
    (found, scheduled)
}

/// Each timer whose task is an entry of `kept`, as an entry that starts
/// it, added to `kept`; a timer that names no task's entry registers
/// nothing.
pub(super) fn schedules(
    scheduled: Vec<(&PythonFile, Scheduled)>,
    unit: &Id,
    kept: &mut Kept<Entry>,
) {
    for (file, timer) in scheduled {
        let task = kept.records().find(|entry| {
            matches!(&entry.kind, EntryKind::Task { name: Some(name), .. } if *name == timer.runs)
        });
        let Some(task) = task else {
            continue;
        };
        let kind = EntryKind::Schedule {
            runs: Runs::Entry(task.id.clone()),
            name: timer.name.clone(),
            every: timer.every,
        };
        let named = timer.name.as_deref().unwrap_or(&timer.runs);
        let id = entry_id(unit, &format!("{} {named}", kind_word(&kind)));
        let entry = Entry {
            id: id.clone(),
            kind,
            site: timer.site,
            source: timer.source,
        };
        kept.add(&id, entry, file, timer.range);
    }
}

/// What `slot` registers at `place`, with the handler that names it.
fn registered(
    slot: &Slot,
    place: &Place<'_>,
    context: &Context,
    lookup: &Lookup,
) -> Option<(EntryKind, Definition)> {
    let text = context.text;
    let take = |selector: &Selector| select(selector, place, text);
    let string = |selector: &Selector| take(selector)?.string();
    match slot {
        Slot::Route {
            handler,
            method,
            path,
            router,
        } => {
            let handler = take(handler)?.definition()?;
            let kind = EntryKind::Route {
                handler: handler.clone(),
                method: method.clone(),
                path: string(path)?,
                router: router.and_then(|RouterSelector::Receiver| {
                    lookup.assigned_name(context, receiver(place)?)
                }),
            };
            Some((kind, handler))
        }
        Slot::Task {
            handler,
            name,
            queue,
            bound,
            max_retries,
            retry_delay,
            delivery: _,
        } => {
            let handler = take(handler)?.definition()?;
            let kind = EntryKind::Task {
                handler: handler.clone(),
                name: optional(name.as_ref(), place, text, Value::string).ok()?,
                queue: optional(queue.as_ref(), place, text, Value::string).ok()?,
                bound: optional(bound.as_ref(), place, text, Value::boolean)
                    .ok()?
                    .unwrap_or(false),
                max_retries: optional(max_retries.as_ref(), place, text, Value::count).ok()?,
                retry_delay: match retry_delay {
                    Some(measure) => optional(Some(&measure.from), place, text, |value| {
                        value.millis(measure.unit, text)
                    })
                    .ok()?,
                    None => None,
                },
            };
            Some((kind, handler))
        }
        Slot::Command {
            handler,
            name,
            group,
        } => {
            let handler = take(handler)?.definition()?;
            let kind = EntryKind::Command {
                handler: handler.clone(),
                name: string(name)?,
                group: optional(group.as_ref(), place, text, Value::string).ok()?,
            };
            Some((kind, handler))
        }
        Slot::Schedule { .. } => None,
    }
}

/// The code gives a field a value that is no literal.
struct NotLiteral;

/// An optional field: none when the code gives `selector` no value at
/// `place`, and an error when it gives one that `convert` cannot read.
fn optional<'a, T>(
    selector: Option<&Selector>,
    place: &Place<'a>,
    text: &str,
    convert: impl Fn(&Value<'a>) -> Option<T>,
) -> Result<Option<T>, NotLiteral> {
    match selector.and_then(|selector| select(selector, place, text)) {
        Some(value) => convert(&value).map(Some).ok_or(NotLiteral),
        None => Ok(None),
    }
}

/// The duration `measure` gives at `place`, in milliseconds.
fn duration(measure: &Measure, place: &Place, text: &str) -> Option<u64> {
    select(&measure.from, place, text)?.millis(measure.unit, text)
}

/// The ID of the entry `words` name, which start with its kind's word.
fn entry_id(unit: &Id, words: &str) -> Id {
    let slug = slugify(words).expect("an entry's words start with its kind's word");
    unit.child(Kind::Entry, &slug)
}

/// The word of an entry's kind, which starts its ID.
pub(super) fn kind_word(kind: &EntryKind) -> &'static str {
    match kind {
        EntryKind::Route { .. } => "route",
        EntryKind::Task { .. } => "task",
        EntryKind::Schedule { .. } => "schedule",
        EntryKind::Command { .. } => "command",
    }
}

/// The source of a fact that rests on the pack whose record is `record`.
pub(super) fn source(record: &Id) -> Source {
    Source::Pack {
        id: record.clone(),
        unchecked: false,
    }
}

#[cfg(test)]
mod tests;
