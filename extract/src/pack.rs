//! A library's declaration to the rules of its pack: the stopgap a pack is
//! generated from until `mentalc` builds packs from a library's own source
//! (specification 6.6). A declaration is TOML; it reads into typed rules,
//! each with its ID, before any symbol is checked; `generate` checks them.

mod generate;
mod versions;

use std::collections::BTreeSet;
use std::fmt;

use mental_model::{
    Access, Definition, Delivery, EffectKind, Id, IsolationLevel, Kind, Means, Measure,
    RouterSelector, Rows, Rule, RuleKind, Selector, SettingValue, Slot, Source, Symbol, VersionBy,
    When, slugify,
};
use serde::Deserialize;

pub use generate::{Generated, Installed, generate_database};
pub(crate) use generate::{generate, named};
pub use versions::Versions;

/// A declaration, read and given its rules.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Declared {
    /// The package's normalized name, `stdlib`, or a database's name.
    pub package: String,
    /// Absent for a database, which no build unit installs.
    pub versions: Option<Versions>,
    pub closed: bool,
    pub inert: bool,
    pub rules: Vec<Rule>,
}

/// Why a declaration does not read. Declarations ship inside `mentalc`, so
/// this is a defect of `mentalc`, found by its tests.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeclarationError {
    pub file: String,
    pub reason: String,
}

impl fmt::Display for DeclarationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the declaration `{}` does not read: {}; correct it, as the declarations of \
             `packs/` are part of mentalc",
            self.file, self.reason
        )
    }
}

impl std::error::Error for DeclarationError {}

/// Reads the declaration `text`, named `file` in messages.
///
/// # Errors
///
/// When the TOML does not read into a declaration, it names neither a
/// package with its versions nor a database alone, a symbol or version
/// range is malformed, an inert package has rules, the declaration is
/// neither closed nor inert, a setting has no name, or two rules get one ID.
///
/// # Panics
///
/// Never: a rule's words always hold its kind's name, so they have a slug.
pub fn read_declaration(file: &str, text: &str) -> Result<Declared, DeclarationError> {
    let fail = |reason: String| DeclarationError {
        file: file.to_owned(),
        reason,
    };
    let toml: Toml = toml::from_str(text).map_err(|error| {
        let line = error
            .span()
            .map_or(1, |span| text[..span.start].matches('\n').count() + 1);
        fail(format!("line {line}: {}", error.message()))
    })?;
    let rows = toml.rows().map_err(fail)?;
    let (name, versions, rows) = match (
        &toml.package,
        &toml.versions,
        &toml.database,
        toml.isolation,
    ) {
        (Some(package), Some(versions), None, None) => {
            let versions = versions
                .parse::<Versions>()
                .map_err(|error| fail(error.to_string()))?;
            if toml.inert && !rows.is_empty() {
                return Err(fail(
                    "an inert package has no rules; drop `inert` or the rules".to_owned(),
                ));
            }
            if !toml.closed && !toml.inert {
                return Err(fail(
                    "say `closed = true` when the rules list every effect and slot of the package, \
                     or `inert = true` when it has none: a declaration that is neither is not read \
                     yet"
                        .to_owned(),
                ));
            }
            (package, Some(versions), rows)
        }
        (None, None, Some(database), Some(isolation))
            if !toml.closed && !toml.inert && rows.is_empty() =>
        {
            (database, None, vec![Row::isolation(isolation)])
        }
        _ => {
            return Err(fail(
                "a declaration names a package by `package` and `versions`, or a database by \
                 `database` and `isolation` alone"
                    .to_owned(),
            ));
        }
    };
    let package = slugify(name)
        .filter(|slug| slug.as_str() == name)
        .ok_or_else(|| fail(format!("`{name}` is no normalized package name")))?;
    let root = Id::root(&package);
    let mut ids = BTreeSet::new();
    let mut rules = Vec::new();
    for row in rows {
        let words = format!(
            "{} {} {} {}",
            row.word,
            symbol_words(row.symbol.as_ref()),
            row.member.as_deref().unwrap_or(""),
            row.discriminator
        );
        let slug = slugify(&words).expect("a rule's words hold its kind's name");
        let id = root.child(Kind::Rule, &slug);
        if !ids.insert(id.clone()) {
            return Err(fail(format!(
                "two rules have the ID `{id}`; give one of them another symbol, member, target or type"
            )));
        }
        rules.push(Rule {
            id,
            symbol: row.symbol,
            member: row.member,
            kind: row.kind,
            source: Source::Extractor,
        });
    }
    one_late_ack(&rules).map_err(fail)?;
    rules.sort();
    Ok(Declared {
        package: name.clone(),
        versions,
        closed: toml.closed,
        inert: toml.inert,
        rules,
    })
}

/// Fails when the late-ack settings of `rules` name more than one option:
/// one option says when a package acknowledges a task's message.
fn one_late_ack(rules: &[Rule]) -> Result<(), String> {
    let late_acks: BTreeSet<&str> = rules
        .iter()
        .filter_map(|rule| {
            if let RuleKind::Setting {
                name,
                means: Some(Means::LateAck),
                ..
            } = &rule.kind
            {
                Some(name.as_str())
            } else {
                None
            }
        })
        .collect();
    let late_acks: Vec<String> = late_acks.iter().map(|name| format!("`{name}`")).collect();
    match late_acks.as_slice() {
        [rest @ .., last] if !rest.is_empty() => Err(format!(
            "the `late-ack` settings name more than one option, {} and {last}; give them one \
             `name`, as one option says when the package acknowledges a task's message",
            rest.join(", ")
        )),
        _ => Ok(()),
    }
}

fn symbol_words(symbol: Option<&Symbol>) -> String {
    match symbol {
        Some(Symbol::Definition(at)) => format!("{} {}", at.module, at.name),
        Some(Symbol::PackType(name)) => name.clone(),
        None => String::new(),
    }
}

/// `module:qualified.name`, or `@pack-type`.
fn symbol(text: &str) -> Result<Symbol, String> {
    if let Some(name) = text.strip_prefix('@') {
        return match slugify(name) {
            Some(slug) if slug.as_str() == name => Ok(Symbol::PackType(name.to_owned())),
            Some(_) | None => Err(format!(
                "`{text}` is no pack type; write it as `@` and a slug, as `@s3-client`"
            )),
        };
    }
    definition(text).map(Symbol::Definition)
}

/// `module:qualified.name`, each part a dotted run of identifiers.
fn definition(text: &str) -> Result<Definition, String> {
    let dotted = |part: &str| {
        !part.is_empty()
            && part.split('.').all(|word| {
                word.bytes().enumerate().all(|(i, b)| {
                    b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit())
                }) && !word.is_empty()
            })
    };
    match text.split_once(':') {
        Some((module, name)) if dotted(module) && dotted(name) => Ok(Definition {
            module: module.to_owned(),
            name: name.to_owned(),
        }),
        Some(_) | None => Err(format!(
            "`{text}` is no symbol; write it as the checker names it, `module:qualified.name`"
        )),
    }
}

/// One rule before it has an ID: the word of its kind, and the words that
/// tell it from a rule of the same kind on the same symbol.
struct Row {
    word: &'static str,
    /// Absent on a database's rule.
    symbol: Option<Symbol>,
    member: Option<String>,
    discriminator: String,
    kind: RuleKind,
}

impl Row {
    /// A database's rule: the level it takes when the code sets none.
    fn isolation(level: IsolationLevel) -> Row {
        let name = "isolation_level";
        Row {
            word: "setting",
            symbol: None,
            member: None,
            discriminator: name.to_owned(),
            kind: RuleKind::Setting {
                name: name.to_owned(),
                value: SettingValue::Level(level),
                means: Some(Means::Isolation),
                raises: None,
            },
        }
    }
}

/// A declaration as its TOML reads: a package, or a database alone.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Toml {
    package: Option<String>,
    versions: Option<String>,
    database: Option<String>,
    isolation: Option<IsolationLevel>,
    #[serde(default)]
    closed: bool,
    #[serde(default)]
    inert: bool,
    #[serde(default)]
    slot: Vec<SlotRow>,
    #[serde(default)]
    effect: Vec<EffectRow>,
    #[serde(default)]
    store: Vec<StoreRow>,
    #[serde(default, rename = "type")]
    type_: Vec<TypeRow>,
    #[serde(default)]
    config: Vec<ConfigRow>,
    #[serde(default)]
    setting: Vec<SettingRow>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SlotRow {
    symbol: String,
    member: Option<String>,
    entry: Entry,
    handler: Option<Selector>,
    method: Option<String>,
    path: Option<Selector>,
    router: Option<RouterSelector>,
    name: Option<Selector>,
    queue: Option<Selector>,
    bound: Option<Selector>,
    max_retries: Option<Selector>,
    retry_delay: Option<Measure>,
    delivery: Option<Delivery>,
    each: Option<Selector>,
    runs: Option<Selector>,
    every: Option<Measure>,
    group: Option<Selector>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Entry {
    Route,
    Task,
    Schedule,
    Command,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EffectRow {
    symbol: String,
    member: Option<String>,
    effect: EffectKind,
    #[serde(default)]
    pending: bool,
    on: Option<Selector>,
    #[serde(default)]
    raises: Vec<String>,
    timeout: Option<Measure>,
    inserts: Option<Selector>,
    #[serde(default)]
    filters: BTreeSet<Selector>,
    rows: Option<Rows>,
    lock: Option<Selector>,
    sets: Option<Selector>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoreRow {
    symbol: String,
    field: String,
    abstract_by: Option<String>,
    written_by: Option<Selector>,
    default_by: Option<Selector>,
    key_by: Option<Selector>,
    #[serde(default)]
    unique_by: BTreeSet<Selector>,
    unique_raises: Option<String>,
    version_by: Option<VersionBy>,
    version_raises: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TypeRow {
    symbol: String,
    member: Option<String>,
    gives: String,
    to: Selector,
    when: Option<When>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfigRow {
    symbol: String,
    access: Access,
    name: Selector,
    required: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SettingRow {
    symbol: String,
    member: Option<String>,
    name: Option<String>,
    value: Selector,
    means: Option<Means>,
    raises: Option<String>,
}

impl Toml {
    fn rows(&self) -> Result<Vec<Row>, String> {
        let mut rows = Vec::new();
        for slot in &self.slot {
            rows.push(Row {
                word: "slot",
                symbol: Some(symbol(&slot.symbol)?),
                member: slot.member.clone(),
                discriminator: String::new(),
                kind: RuleKind::Slot(slot.slot()?),
            });
        }
        for effect in &self.effect {
            rows.push(Row {
                word: "effect",
                symbol: Some(symbol(&effect.symbol)?),
                member: effect.member.clone(),
                discriminator: String::new(),
                kind: effect.kind()?,
            });
        }
        for store in &self.store {
            rows.push(Row {
                word: "store",
                symbol: Some(symbol(&store.symbol)?),
                member: None,
                discriminator: String::new(),
                kind: store.kind()?,
            });
        }
        for typed in &self.type_ {
            rows.push(Row {
                word: "type",
                symbol: Some(symbol(&typed.symbol)?),
                member: typed.member.clone(),
                discriminator: format!(
                    "{} {}",
                    typed.to,
                    symbol_words(Some(&symbol(&typed.gives)?))
                ),
                kind: RuleKind::Type {
                    gives: symbol(&typed.gives)?,
                    to: typed.to.clone(),
                    when: typed.when.clone(),
                },
            });
        }
        for config in &self.config {
            rows.push(Row {
                word: "config",
                symbol: Some(symbol(&config.symbol)?),
                member: None,
                discriminator: String::new(),
                kind: RuleKind::Config {
                    access: config.access,
                    name: config.name.clone(),
                    required: config.required,
                },
            });
        }
        for setting in &self.setting {
            let name = setting
                .name
                .clone()
                .or_else(|| setting.member.clone())
                .ok_or_else(|| {
                    format!(
                        "the setting on `{}` has no name; give it a `name` or a `member`",
                        setting.symbol
                    )
                })?;
            rows.push(Row {
                word: "setting",
                symbol: Some(symbol(&setting.symbol)?),
                member: setting.member.clone(),
                discriminator: if setting.member.is_some() {
                    String::new()
                } else {
                    name.clone()
                },
                kind: RuleKind::Setting {
                    name,
                    value: SettingValue::From(setting.value.clone()),
                    means: setting.means,
                    raises: setting.raises.as_deref().map(definition).transpose()?,
                },
            });
        }
        Ok(rows)
    }
}

impl EffectRow {
    fn kind(&self) -> Result<RuleKind, String> {
        let raises = self
            .raises
            .iter()
            .map(|raised| definition(raised))
            .collect::<Result<BTreeSet<Definition>, String>>()?;
        if let Some(filter) = self
            .filters
            .iter()
            .find(|filter| !matches!(filter, Selector::Chain(_)))
        {
            return Err(format!(
                "the effect on `{}` filters by `{filter}`; a filter is the calls of a member \
                 of the query's chain, so write it as `chain:<member>`, as `chain:filter`",
                self.symbol
            ));
        }
        if let Some(lock) = self
            .lock
            .as_ref()
            .filter(|lock| !matches!(lock, Selector::Kw(_) | Selector::Chain(_)))
        {
            return Err(format!(
                "the effect on `{}` locks by `{lock}`; a lock is a keyword of the call or a \
                 member of the query's chain, so write it as `kw:<name>` or `chain:<member>`, \
                 as `kw:with_for_update`",
                self.symbol
            ));
        }
        Ok(RuleKind::Effect {
            effect: self.effect,
            pending: self.pending,
            on: self.on.clone(),
            raises,
            timeout: self.timeout.clone(),
            inserts: self.inserts.clone(),
            filters: self.filters.clone(),
            rows: self.rows,
            lock: self.lock.clone(),
            sets: self.sets.clone(),
        })
    }
}

impl StoreRow {
    fn kind(&self) -> Result<RuleKind, String> {
        let raised = |text: &Option<String>| text.as_deref().map(definition).transpose();
        Ok(RuleKind::Store {
            field: definition(&self.field)?,
            abstract_by: self.abstract_by.clone(),
            written_by: self.written_by.clone(),
            default_by: self.default_by.clone(),
            key_by: self.key_by.clone(),
            unique_by: self.unique_by.clone(),
            unique_raises: raised(&self.unique_raises)?,
            version_by: self.version_by.clone(),
            version_raises: raised(&self.version_raises)?,
        })
    }
}

impl SlotRow {
    /// The slot of the row's entry, from the fields that entry takes; a
    /// field another entry takes is an error, so no field is dropped.
    fn slot(&self) -> Result<Slot, String> {
        let given = [
            ("handler", self.handler.is_some()),
            ("method", self.method.is_some()),
            ("path", self.path.is_some()),
            ("router", self.router.is_some()),
            ("name", self.name.is_some()),
            ("queue", self.queue.is_some()),
            ("bound", self.bound.is_some()),
            ("max_retries", self.max_retries.is_some()),
            ("retry_delay", self.retry_delay.is_some()),
            ("delivery", self.delivery.is_some()),
            ("each", self.each.is_some()),
            ("runs", self.runs.is_some()),
            ("every", self.every.is_some()),
            ("group", self.group.is_some()),
        ];
        let (entry, takes): (&str, &[&str]) = match self.entry {
            Entry::Route => ("route", &["handler", "method", "path", "router"]),
            Entry::Task => (
                "task",
                &[
                    "handler",
                    "name",
                    "queue",
                    "bound",
                    "max_retries",
                    "retry_delay",
                    "delivery",
                ],
            ),
            Entry::Schedule => ("schedule", &["each", "name", "runs", "every"]),
            Entry::Command => ("command", &["handler", "name", "group"]),
        };
        if let Some((field, _)) = given
            .iter()
            .find(|(field, set)| *set && !takes.contains(field))
        {
            return Err(format!(
                "a {entry} slot on `{}` takes no `{field}`",
                self.symbol
            ));
        }
        let need = |field: &str, value: Option<&Selector>| {
            value
                .cloned()
                .ok_or_else(|| format!("a {entry} slot on `{}` needs `{field}`", self.symbol))
        };
        Ok(match self.entry {
            Entry::Route => Slot::Route {
                handler: need("handler", self.handler.as_ref())?,
                method: self
                    .method
                    .clone()
                    .ok_or_else(|| format!("a route slot on `{}` needs `method`", self.symbol))?,
                path: need("path", self.path.as_ref())?,
                router: self.router,
            },
            Entry::Task => Slot::Task {
                handler: need("handler", self.handler.as_ref())?,
                name: self.name.clone(),
                queue: self.queue.clone(),
                bound: self.bound.clone(),
                max_retries: self.max_retries.clone(),
                retry_delay: self.retry_delay.clone(),
                delivery: self.delivery.ok_or_else(|| {
                    format!(
                        "a task slot on `{}` needs `delivery`: `at-most-once` when the library \
                         acknowledges a message on receipt, `at-least-once` when it acknowledges \
                         once the handler ends",
                        self.symbol
                    )
                })?,
            },
            Entry::Schedule => Slot::Schedule {
                each: need("each", self.each.as_ref())?,
                name: need("name", self.name.as_ref())?,
                runs: need("runs", self.runs.as_ref())?,
                every: self
                    .every
                    .clone()
                    .ok_or_else(|| format!("a schedule slot on `{}` needs `every`", self.symbol))?,
            },
            Entry::Command => Slot::Command {
                handler: need("handler", self.handler.as_ref())?,
                name: need("name", self.name.as_ref())?,
                group: self.group.clone(),
            },
        })
    }
}

#[cfg(test)]
mod tests;
