# 5. Stage 1: the build model

**Status: Built.**

Before it reads a line of code, `mentalc` builds a small model of how the project is built: the **build model**, as Maven's `pom.xml` describes a Maven project. Python type checkers guess the roots and use one environment per config ([research](../findings.md#r-research)); the build model is the export they lack.

A project is what Python already calls one: a directory with a `pyproject.toml`, as `uv init` makes it, a `uv.lock`, a `.python-version` and, after `uv sync`, a `.venv`. Mental needs no file of its own to read a project.

**A uv workspace is read as uv reads it** (F-B3, owner choice 2026-11-23). The directory whose `pyproject.toml` has `[tool.uv.workspace]` is the root; it holds the one `uv.lock`, `.python-version` and `.venv` its members share, and its own `[project]` is optional. Each member is a build unit, and the root is one too when it has a `[project]`. Members are named by `members` and `exclude`, folders under the root in which `*` stands for any name not starting with `.`; other glob forms, a `.` or empty segment, and a root with no `[project]` whose members name no folder are `project-invalid`. `mentalc build` at the root builds every unit, and the root's unit reads no file in a member's folder. In a member it builds that member: its root is the nearest workspace above that lists it, `.mental/` is written in the member, and every path is relative to it. On the way up only `[tool.uv.workspace]` is read, so a `pyproject.toml` of tool settings is passed by, and one that is not TOML stops the search and is reported. A member another member depends on is a pin with origin `path`. The system takes the root's project name, or the root directory's name when the root has none.

**Pins follow `uv sync`** (F-B9, owner choice 2026-12-07). A unit's pins are the packages of the lock that `uv sync` installs for it: its dependencies and default groups, none of its own extras (the extras it asks of others stay, and so does one of its own that its dependencies or default groups ask for). Its default groups are its own `[tool.uv] default-groups`, a list of names or `"all"`, else `dev`; a member's are never the root's. A `default-groups` of another form, or one naming a group the same file does not define (in `[dependency-groups]`, or `dev` by `[tool.uv] dev-dependencies`), is `project-invalid`, as uv refuses to sync it; names compare as PEP 735 normalizes them. A package the lock cannot pin is a gap only for the units that reach it, reported once; a lock that does not lock the unit's project is `lock-invalid`.

A missing module that a left-out group would provide names that group in the fix of its `module-missing` or `module-missing-unreached`: "add `dev` to `[tool.uv] default-groups` in `pyproject.toml`, which is `["dev"]` when it is not set, then run `uv sync`" (`uv sync --group dev` alone would leave the group unpinned). The group is the one with a package whose slug is that of the module's top-level name; where none has one, the fix lists the groups left out, and a relative import names none. A site whose target ty finds in an installed distribution the unit does not pin but a left-out group has stays `not_found`, and its `site-unresolved` names the group the same way, one root cause per package; the distribution is told by the `RECORD` that lists the target's file. A group that would add no package beyond the unit's pins is not named.

## 5.1 Records

| Record | Says | Fields |
|---|---|---|
| **build unit** | one project. It has source roots, a Python version, a lockfile and the environment its references resolve against | `id`; `dir`; `roots` (a sorted set); `python`: `version` and `from`, the file it came from (`.python-version` or `pyvenv.cfg`); `requires_python`; `lock`: `path` and schema `version`; `environment`: its directory; `source` |
| **pin** | one package of a build unit at an exact version, from its lockfile | `id`; `package` (normalized name); `version`; `origin`: `registry` with the index URL, `git` with `url` and `commit`, `url` with an archive's URL, or `path`; `source` |

A field whose input is missing is left out, and the missing input is a gap (5.3): with no `.venv`, the build unit has no `environment`. Both records have `source: extractor`.

"Component" stays the word for a box of one build unit's modules that services use; a part built on its own is a **build unit**. The system and its build unit take the project's name.

*In full-stack-fastapi-template:* the root lists one member, `backend/`, and has no `[project]`, so the system has one build unit, named after `backend/`'s project, with the root's lock and environment.

*In report-jobs:* one build unit, `reports`, with a pin for each package in `uv.lock` other than the project itself.

## 5.2 Readers

Small readers, one per file. There is no model of the build tool, and `mentalc` starts no process.

| Input | Yields |
|---|---|
| `pyproject.toml` | the build unit, its name, `requires-python`, its default groups |
| `uv.lock` | pins |
| `.python-version` | the Python version |
| `.venv` | the environment, read as files (`pyvenv.cfg`, site-packages) |

- **Source roots** are those of the two standard layouts: `src/` when the project has one, else the project directory.
- **The Python version** comes from `.python-version`, else from `pyvenv.cfg`, and the record says which. `requires-python` is recorded and never used as the version: a range is not a version.

## 5.3 Rules

- **Every record is anchored** to the file and line it comes from.
- **Gaps are reported here, before anything else runs, and fail the build,** because nothing after them can be trusted. Each is a diagnostic with its fix:

| Code | When | Fix |
|---|---|---|
| `project-missing` | no `pyproject.toml` | run in a project's directory, or `uv init` |
| `project-invalid` | `pyproject.toml` does not read, has no `[project]` name, or a workspace or default-groups setting above is wrong | the named setting |
| `lock-missing` | no `uv.lock` | `uv lock` |
| `lock-invalid` | `uv.lock` does not read or does not lock the project, or a package has no fixed version or an unknown source form | `uv lock` |
| `lock-ambiguous` | a package locked more than once, as one version per platform | lock one version |
| `lock-version-unknown` | a lock schema version other than 1 (F-U10) | lock with a uv that writes version 1 |
| `python-version-unknown` | no `.python-version` and no `pyvenv.cfg`, or a version that is not two or three numbers (`3.12`, `3.12.1`) | `uv python pin 3.12` |
| `environment-missing` | no `.venv/pyvenv.cfg` | `uv sync`, which `mentalc` prints and does not run |

- **A pin has one version.** A package that is `lock-ambiguous` or `lock-invalid` gets no pin.
- A file that exists and cannot be read is a tool failure (exit 2), not a gap.

*In report-jobs before `uv sync` is run:* one gap, `environment-missing`.

Part of the [specification](../specification.md).
