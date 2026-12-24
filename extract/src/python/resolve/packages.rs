//! Which pin an installed file belongs to, or which distribution the unit
//! does not pin, from the `RECORD` file that each installed distribution's
//! `.dist-info` folder holds.

use std::collections::BTreeMap;

use mental_model::{Id, Kind, Pin, Slug, slugify};
use ruff_db::system::SystemPath;

use crate::python::DistRecord;

/// The pin of each installed file, by its path in `site-packages`, and the
/// distribution of each installed file the unit does not pin.
pub(super) struct Packages {
    pinned: BTreeMap<String, Id>,
    /// By the slug of the distribution's name, as `uv.lock`'s reader makes
    /// a package's.
    unpinned: BTreeMap<String, Slug>,
}

impl Packages {
    /// Only distributions the build unit pins count: a file of anything
    /// else installed belongs to no package of the unit, and is known only
    /// by its distribution.
    pub(super) fn new(unit: &Id, pins: &[Pin], records: &[DistRecord]) -> Packages {
        let mut packages = Packages {
            pinned: BTreeMap::new(),
            unpinned: BTreeMap::new(),
        };
        for record in records {
            let Some(name) = name_of(record.dist_info) else {
                continue;
            };
            let id = unit.child(Kind::Pin, &name);
            let pin = pins.iter().map(|pin| &pin.id).find(|pin| **pin == id);
            for path in record.text.lines().filter_map(first_field) {
                if path.starts_with("../") {
                    continue;
                }
                if let Some(pin) = pin {
                    packages.pinned.insert(path, pin.clone());
                } else {
                    packages.unpinned.insert(path, name.clone());
                }
            }
        }
        packages
    }

    /// The `.pth` files installed at the top of `site-packages`, those of
    /// pins last.
    pub(super) fn path_files(&self) -> impl Iterator<Item = &str> {
        self.unpinned
            .keys()
            .chain(self.pinned.keys())
            .map(String::as_str)
            .filter(|path| !path.contains('/') && SystemPath::new(path).extension() == Some("pth"))
    }

    /// The slug of the installed distribution the unit does not pin that
    /// holds the file at `path`.
    pub(super) fn unpinned(&self, path: &str) -> Option<&str> {
        self.unpinned.get(path).map(Slug::as_str)
    }

    /// The pin of the installed file at `path`. A stub describes a module,
    /// and `types-redis` or `redis-stubs` installs stubs of another
    /// package's, so a `.pyi` file belongs to the pin that installs the
    /// module it describes, when one does.
    pub(super) fn pin(&self, path: &str) -> Option<&Id> {
        let pin = self.pinned.get(path)?;
        let Some(stub) = path.strip_suffix(".pyi") else {
            return Some(pin);
        };
        Some(self.module_pin(stub).unwrap_or(pin))
    }

    /// The pin that installs the module of the stub `stub`, written without
    /// `.pyi`, nearest file first: for `redis-stubs/commands/core`, the
    /// module `redis/commands/core.py`, or one compiled as
    /// `redis/commands/core.<tag>.so` or `.pyd`, then the `__init__.py` of
    /// `redis/commands/core`, `redis/commands` and `redis`.
    fn module_pin(&self, stub: &str) -> Option<&Id> {
        let module = stub.strip_suffix("/__init__").unwrap_or(stub);
        let mut parts: Vec<&str> = module.split('/').collect();
        parts[0] = parts[0].strip_suffix("-stubs").unwrap_or(parts[0]);
        let module = parts.join("/");
        let compiled = format!("{module}.");
        let own = self.pinned.get(&format!("{module}.py")).or_else(|| {
            self.pinned
                .range(compiled.clone()..)
                .take_while(|(path, _)| path.starts_with(&compiled))
                .find(|(path, _)| {
                    std::path::Path::new(path.as_str())
                        .extension()
                        .is_some_and(|tag| {
                            tag.eq_ignore_ascii_case("so") || tag.eq_ignore_ascii_case("pyd")
                        })
                })
                .map(|(_, pin)| pin)
        });
        own.or_else(|| {
            (1..=parts.len()).rev().find_map(|depth| {
                self.pinned
                    .get(&format!("{}/__init__.py", parts[..depth].join("/")))
            })
        })
    }
}

/// The slug of `<name>` in `<name>-<version>.dist-info`, as `uv.lock`'s
/// reader makes a package's, which a pin's ID holds.
fn name_of(dist_info: &str) -> Option<Slug> {
    let (name, _version) = dist_info.strip_suffix(".dist-info")?.rsplit_once('-')?;
    slugify(name)
}

/// The first field of a line of `RECORD`, a CSV file whose fields may be
/// quoted, with `""` for a quote inside a quoted field.
fn first_field(line: &str) -> Option<String> {
    let Some(quoted) = line.strip_prefix('"') else {
        let field = line.split_once(',').map_or(line, |(field, _)| field);
        return (!field.is_empty()).then(|| field.to_owned());
    };
    let mut field = String::new();
    let mut chars = quoted.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            field.push(c);
        } else if chars.as_str().starts_with('"') {
            field.push('"');
            chars.next();
        } else {
            return Some(field);
        }
    }
    None
}

#[cfg(test)]
mod tests;
