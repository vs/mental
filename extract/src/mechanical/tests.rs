use mental_model::{Anchor, External, Id, IsolationLevel, Kind, Lines, Package, jsonl};

use super::{Mechanical, mechanical};
use crate::python::{Facts, Guards};

/// The kinds of record stage 3 reads, in the order `derived` files them.
const READ: [Kind; 8] = [
    Kind::Entry,
    Kind::Effect,
    Kind::Field,
    Kind::Stored,
    Kind::Obligation,
    Kind::Flow,
    Kind::Setting,
    Kind::Site,
];

/// What the `frame` fixture's store and setting rules raise.
pub(super) fn frame_error() -> External {
    External {
        package: Package::Pin(Id::parse("app/unit:app/pin:frame").unwrap()),
        module: "frame".to_owned(),
        name: "Error".to_owned(),
    }
}

/// The rule of Postgres' default level, which `derived` gives every build.
pub(super) const POSTGRES_DEFAULT: &str = "postgres/rule:setting-isolation-level";

/// What stage 3 derives from `lines`: facts and sites in the shape the
/// `frame` fixture gives them, one canonical record per line in any order,
/// each read as the kind its ID names. Each fact but a site gets an anchor
/// whose quote is its ID, so a derived anchor shows the fact it stands at.
/// Each stored class and each setting raises `frame_error`, as the
/// `frame` rules do, every setting is of an isolation level, and the
/// database's default is Postgres' `read-committed`.
pub(super) fn derived(lines: &str) -> Mechanical {
    let mut by_kind: [Vec<&str>; 8] = Default::default();
    let mut anchors = Vec::new();
    for line in lines.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let id = line
            .strip_prefix(r#"{"id":""#)
            .and_then(|rest| rest.split('"').next())
            .unwrap_or_else(|| panic!("{line}: a record starts with its ID"));
        let id = Id::parse(id).unwrap();
        let kind = id.kind().unwrap();
        let index = READ
            .iter()
            .position(|known| *known == kind)
            .unwrap_or_else(|| panic!("{line}: stage 3 reads no such fact"));
        by_kind[index].push(line);
        if kind != Kind::Site {
            anchors.push(Anchor {
                quote: id.to_string(),
                id,
                path: "src/app.py".to_owned(),
                lines: Lines::new(1, 1).unwrap(),
            });
        }
    }
    let file = |index: usize| {
        let mut lines = by_kind[index].clone();
        lines.sort_unstable();
        lines
            .iter()
            .flat_map(|line| [*line, "\n"])
            .collect::<String>()
    };
    let mut facts = Facts {
        entries: jsonl::read(&file(0)).unwrap(),
        effects: jsonl::read(&file(1)).unwrap(),
        fields: jsonl::read(&file(2)).unwrap(),
        stored: jsonl::read(&file(3)).unwrap(),
        obligations: jsonl::read(&file(4)).unwrap(),
        flows: jsonl::read(&file(5)).unwrap(),
        settings: jsonl::read(&file(6)).unwrap(),
        anchors,
        ..Facts::default()
    };
    facts.guards = Guards {
        unique_raises: facts
            .stored
            .iter()
            .map(|stored| (stored.id.clone(), frame_error()))
            .collect(),
        version_raises: facts
            .stored
            .iter()
            .map(|stored| (stored.id.clone(), frame_error()))
            .collect(),
        isolation: facts
            .settings
            .iter()
            .map(|setting| (setting.id.clone(), Some(frame_error())))
            .collect(),
        database: Some((
            Id::parse(POSTGRES_DEFAULT).unwrap(),
            IsolationLevel::ReadCommitted,
        )),
    };
    mechanical(&facts, &jsonl::read(&file(7)).unwrap())
}
