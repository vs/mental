# 5. Stage 1: the build model

**Status: Decided (2026-11-18).**

Before it reads a line of code, `mentalc` builds a small model of how the project is built: the **build model**, the way Maven's `pom.xml` describes a Maven project. Type checkers do not do this for Python: they guess the roots and use one environment per config, and take a real project model only where a build system exports one ([type checkers and builds](../research/type-checkers-and-builds/report.md)). The build model is that export.

A project is what Python already calls one: a directory with a `pyproject.toml`, as `uv init` makes it, with a `uv.lock`, a `.python-version` file and, after `uv sync`, a `.venv`. Mental needs no file of its own to read a project.

A **uv workspace** is read as uv reads it (F-B3, owner choice 2026-11-23). The directory whose `pyproject.toml` has `[tool.uv.workspace]` is the workspace root; it holds the one `uv.lock`, `.python-version` and `.venv` its members share, and its own `[project]` is optional. Each member is a build unit, and the root is one too when it has a `[project]`. Members are named by `members` and `exclude` in `[tool.uv.workspace]`, folders under the root in which `*` stands for any name not starting with `.`; uv's other glob forms, and a `.` or empty segment, are a `project-invalid` gap, and so is a root with no `[project]` whose members name no folder. `mentalc build` at the root builds every unit, and the root's unit reads no file in a member's folder; in a member, it builds that member, whose root is the nearest workspace above it that lists it, and writes `.mental/` there, with every path relative to the member; only `[tool.uv.workspace]` is read on the way up, so a `pyproject.toml` of tool settings is passed by, and one that is not TOML or whose workspace table does not read stops the search and is reported. A unit's pins are the packages of the shared lock that `uv sync` installs for it (below), from its own dependencies and default groups, so a root's development tools are no member's pins; a package the lock cannot pin is a gap only for the units that reach it, reported once, and a lock that does not lock the unit's project is `lock-invalid`; a member that another member depends on is a pin with origin `path`. The system takes the root's project name, or the root directory's name when the root has none.

**Pins follow `uv sync`** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](../plans/milestone-3-mechanical-model.md#8-steps)). A unit's pins are what `uv sync` installs for it: its dependencies and its default groups, and none of its own extras; the extras it asks of others stay, and so does one of its own that its dependencies or default groups ask for. Its default groups are those of `[tool.uv] default-groups` in its own `pyproject.toml`, a list of names or `"all"` for every group, else `dev`; a member's are its own, never the root's. A `default-groups` that is neither is `project-invalid`, and so is one naming a group that the same file does not define, in `[dependency-groups]` or, for `dev`, by `[tool.uv] dev-dependencies`, since uv then refuses to sync ("Default group `nope` (from `tool.uv.default-groups`) is not defined in the project's `dependency-groups` table"); names compare as PEP 735 normalizes them, and an empty group, `x = []`, is defined. uv is the authority here, as it is for workspaces: PyCharm syncs with plain `uv sync` and requires no group, and ty reads uv's metadata ([survey](../research/build-gaps-prior-art/report.md#2-dependency-groups-that-uv-sync-leaves-out)); these rules were checked against uv 0.13.13's documentation, `uv help sync`, and `uv sync --dry-run` at a workspace root and in a member. An import of a module that a group left out would provide names that group in the fix of its `module-missing` or `module-missing-unreached`: "add `dev` to `[tool.uv] default-groups` in `pyproject.toml`, which is `["dev"]` when it is not set, then run `uv sync`", the one change both uv and `mentalc` read; `uv sync --group dev` alone would install the group's packages unpinned, and the build would still fail (the wording is the owner's to confirm). The group is one with a package whose slug is that of the module's top-level name, as `uv.lock` lists no modules, and where none has one, the fix lists the groups left out. A relative import names a module of the project, which no group provides, so its fix names none. A site whose target ty finds in an installed distribution that the unit does not pin, and that a group left out has, as after `uv sync --group dev`, stays `not_found`, but its `site-unresolved` names that group in the same fix, one root cause per package; the distribution is told by the `RECORD` that lists the target's file. A group left out that would add no package the unit does not pin already is not named.

## 5.1 Records

| Record | Says | Fields |
|---|---|---|
| **build unit** | one project. It has source roots, a Python version, a lockfile and the environment its references resolve against | `id`; `dir`; `roots` (a sorted set); `python`: `version` and `from`, the file it came from (`.python-version` or `pyvenv.cfg`); `requires_python`; `lock`: `path` and schema `version`; `environment`: its directory; `source` |
| **pin** | one package of a build unit at an exact version, from its lockfile | `id`; `package` (normalized name); `version`; `origin`: `registry` with the index URL, `git` with `url` and `commit`, `url` with an archive's URL, or `path`; `source` |

A field whose input is missing is left out, and the missing input is a gap (5.3): with no `.venv`, the build unit has no `environment`. Both records have `source: extractor`; the provenance and checks of [7.1](07-model.md#71-shape) come with the first stage whose records can differ in them.

"Component" stays the word for a box of one build unit's modules that services use; a part built on its own is a **build unit**. The system and its build unit take the project's name.

*In full-stack-fastapi-template:* the root lists one member, `backend/`, and has no `[project]`, so the system has one build unit, named after `backend/`'s project, with the lock and environment of the root.

*In report-jobs:* one build unit, named `reports` after the project, with a pin for each package in `uv.lock` other than the project itself.

## 5.2 Readers

Small readers, one per file. There is no model of the build tool itself, and `mentalc` starts no process.

| Input | Yields |
|---|---|
| `pyproject.toml` | the build unit, its name, `requires-python` |
| `uv.lock` | pins; an unknown schema version is a gap (F-U10) |
| `.python-version` | the Python version |
| `.venv` | the environment of the unit, read as files (`pyvenv.cfg`, site-packages) |

- **Source roots** are those of the two standard layouts: `src/` when the project has one, else the project directory.
- **The Python version** is taken from `.python-version`, else from the environment's `pyvenv.cfg`. The record says which source won. `requires-python` is recorded and never used as the version: a range is not a version.

## 5.3 Rules

- **Every record is anchored** to the file and line it comes from.
- **Gaps are reported here, before anything else runs.** A directory with no `pyproject.toml`, and a project with no `uv.lock`, no Python version or no environment, are diagnostics with their fix. The fix for a missing environment is a command (`uv sync`) that `mentalc` prints and does not run (P10).
- **A missing input fails the build,** because nothing after it can be trusted. So does an input that does not read: a `pyproject.toml` with no `[project]` name, a `uv.lock` that is not uv's lockfile, a Python version that is not two or three numbers, as `3.12` and `3.12.1` are.
- **A pin has one version.** A package that `uv.lock` locks more than once, such as at one version per platform, is the gap `lock-ambiguous`; a package with no fixed version, as a local package with a dynamic version has, is `lock-invalid`. Neither gets a pin.

*In report-jobs before `uv sync` is run:* one gap: there is no environment.

Part of the [specification](../specification.md).
