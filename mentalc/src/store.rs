//! The two stores of packs, the file-system edge of packs: the project
//! store, `.mental/packs/`, and the user store, `packs/` in the user's
//! Mental folder. A pack is found in the project store, else in the user
//! store, from which it is copied to the project store; a generated pack is
//! kept in both. A pack is written whole beside its place and moved in, and
//! a pack in place is never rewritten.
#![expect(
    clippy::disallowed_methods,
    reason = "G4 edge: reads and writes the project store and the user store of packs"
)]

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use anyhow::Context;
use mental_extract::{Generated, Reached};
use mental_model::{Code, Diagnostic};

use crate::packs::{self, FILES};

/// The text of `origin.json` in a pack this build generated.
const GENERATED: &str = "{\"from\":\"generated\"}\n";

/// The text of `origin.json` in a pack copied from the user store.
const FROM_USER: &str = "{\"from\":\"user\"}\n";

pub(crate) struct Stores {
    project: Store,
    user: Store,
}

struct Store {
    root: PathBuf,
    /// How a message names the store.
    shown: String,
}

/// What a store holds at the place of a pack.
pub(crate) enum Found {
    Pack(Generated),
    /// A `pack-invalid`: a pack is there that does not read.
    Invalid(Diagnostic),
    Missing,
}

impl Stores {
    /// The stores of the project in `project_dir` and of the user whose
    /// Mental folder is `home`.
    pub(crate) fn new(project_dir: &Path, home: &Path) -> Stores {
        let user = home.join("packs");
        Stores {
            project: Store {
                root: project_dir.join(".mental/packs"),
                shown: ".mental/packs".to_owned(),
            },
            user: Store {
                shown: user.display().to_string(),
                root: user,
            },
        }
    }

    /// The pack of `reached` from the project store, else from the user
    /// store, which copies it to the project store. A pack that does not
    /// read is not looked for further.
    ///
    /// # Errors
    ///
    /// When the pack has no place, or its copy cannot be written.
    pub(crate) fn find(&self, reached: &Reached) -> anyhow::Result<Found> {
        let place = packs::place(reached)?;
        match self.project.read(reached, &place) {
            Found::Missing => {}
            found @ (Found::Pack(_) | Found::Invalid(_)) => return Ok(found),
        }
        let found = self.user.read(reached, &place);
        if let Found::Pack(pack) = &found {
            self.project.write(&place, pack, FROM_USER)?;
        }
        Ok(found)
    }

    /// Keeps `pack`, generated for `reached`, in the user store and in the
    /// project store.
    ///
    /// # Errors
    ///
    /// When the pack has no place, or cannot be written.
    pub(crate) fn keep(&self, reached: &Reached, pack: &Generated) -> anyhow::Result<()> {
        let place = packs::place(reached)?;
        self.user.write(&place, pack, GENERATED)?;
        self.project.write(&place, pack, GENERATED)
    }
}

impl Store {
    fn read(&self, reached: &Reached, place: &str) -> Found {
        let dir = self.root.join(place);
        if !dir.exists() {
            return Found::Missing;
        }
        let text = |name: &str| match fs::read_to_string(dir.join(name)) {
            Ok(text) => Ok(text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Err(format!("`{name}` is missing"))
            }
            Err(error) => Err(format!("`{name}` cannot be read ({error})")),
        };
        let [format, pack, rules] = FILES.map(text);
        let read = format.and_then(|format| {
            let texts = [format, pack?, rules?];
            packs::read(reached, &texts)
        });
        match read {
            Ok(pack) => Found::Pack(pack),
            Err(reason) => Found::Invalid(Diagnostic {
                id: Some(reached.installed.record.clone()),
                code: Code::PackInvalid,
                at: None,
                message: format!(
                    "the stored pack `{}/{place}` does not read: {reason}; delete that folder \
                     and build again",
                    self.shown
                ),
            }),
        }
    }

    /// Writes `pack` at `place` with `origin`, unless another build moved a
    /// pack there first: that one is the same pack, as a place is named by
    /// what the pack holds.
    fn write(&self, place: &str, pack: &Generated, origin: &str) -> anyhow::Result<()> {
        let fail = || {
            format!(
                "cannot write the pack `{}/{place}`; check that `{}` is a folder mentalc may \
                 write to",
                self.shown, self.shown
            )
        };
        let target = self.root.join(place);
        let name = target
            .file_name()
            .and_then(|name| name.to_str())
            .expect("a place ends in a folder named by the format and the generator");
        let partial = target.with_file_name(format!(".{name}.{}.partial", std::process::id()));
        match fs::remove_dir_all(&partial) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                return Err(error).with_context(fail);
            }
            Ok(()) | Err(_) => {}
        }
        fs::create_dir_all(&partial).with_context(fail)?;
        for (file, text) in FILES.into_iter().zip(packs::texts(pack)) {
            fs::write(partial.join(file), text).with_context(fail)?;
        }
        fs::write(partial.join("origin.json"), origin).with_context(fail)?;
        if let Err(error) = fs::rename(&partial, &target) {
            if !target.is_dir() {
                return Err(error).with_context(fail);
            }
            fs::remove_dir_all(&partial).with_context(fail)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
