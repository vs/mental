# Mental: specification

**Status:** milestone 1 of seven is built ([14.2](#142-milestones)); the rest is design. **Date:** 2026-11-29.

Every term in **bold** on first use is defined in the [glossary](glossary.md). Facts from trials and research are in [findings](findings.md) and cited as F-numbers.

Each section carries a status:

- **Decided:** confirmed by the owner.
- **Proposed:** the working answer, not yet confirmed.
- **Experiment:** under test; the experiment that settles it is named.
- **Later:** not part of version one.

Nothing here is final. A measured result overrules any sentence in this document.

## Contents

1. [What Mental is](#1-what-mental-is)
2. [Principles](#2-principles)
3. [Three tools](#3-three-tools)
4. [The build at a glance](#4-the-build-at-a-glance)
5. [Stage 1: the build model](#5-stage-1-the-build-model)
6. [Stage 2: from code to facts](#6-stage-2-from-code-to-facts)
7. [The model](#7-the-model)
8. [Stage 3: the mechanical model](#8-stage-3-the-mechanical-model)
9. [Stage 4: what the LLM adds](#9-stage-4-what-the-llm-adds)
10. [Stage 5: link, load, close](#10-stage-5-link-load-close)
11. [Stage 6: levels](#11-stage-6-levels)
12. [`mentalvm`: running the model](#12-mentalvm-running-the-model)
13. [`mentaldbg` and the viewer](#13-mentaldbg-and-the-viewer)
14. [Version one: scope and milestones](#14-version-one-scope-and-milestones)
15. [Later, experiments and open questions](#15-later-experiments-and-open-questions)

---

## 1. What Mental is

**The problem.** To change a system safely, a person needs a picture of it in their head: what the parts are, how a request moves through them, what can go wrong when two things happen at once. Today that picture is rebuilt by reading code, and a coding agent rebuilds its own in every session. Neither picture can be run, checked or shared.

**The answer.** Mental compiles a repository into a **model**: a description of the system that a program can run. On the model you can:

1. **Run a scenario** and get a **trace** of what happens, step by step.
2. **Zoom** into any step to see what it is made of, or out to see what it belongs to.
3. **Search** all orderings of concurrent steps within stated bounds and get a replayable **witness** for each race or dead end.
4. **Change something** (a bound, an assumption) and see what changes.
5. **Share the view** with a coding agent: what you have selected is the agent's context.

**What the model describes.** The model is a simulation of the running system: processes on machines, exchanging messages and changing stored state. Source code is not the thing modelled. It is the main evidence: source, build files and lockfiles are observations of the real system, and the model is **grounded** as far as its records are anchored to them. A place where evidence is missing is a gap ([6.4](#64-gaps-and-the-gate)), and the model says so there. Below the code the model stops at stated assumptions about the interpreter, the libraries and the operating system ([11.6](#116-below-the-code)).

**What Mental is not.** It does not execute your code. It does not prove that code has no bugs: a result holds within the model and within stated bounds, and says so. It is not a diagram generator: every item in the picture is a record the interpreter uses.

**The running example.** [`examples/report-jobs`](../examples/report-jobs/) is the first target. An API (`POST /reports`) stores a `PENDING` row in Postgres and queues a Celery task through Redis. Workers take tasks, build a CSV, upload it to S3 and mark the row `DONE`. It is about 190 lines and contains four real bugs (F-S11), including a race in which the same report is processed twice.

## 2. Principles

**Status: Decided**, except where a principle is marked.

| # | Principle | In short |
|---|---|---|
| **P1** | A system is a transition system | A **state** is a snapshot, a **transition** is one thing happening, a **run** is a path. Safety asks whether some path reaches a bad state; liveness asks whether every path reaches a good one. |
| **P2** | The state graph is generated on demand | The model stores an initial state and a step function, never the states. |
| **P3** | The model abstracts values into conditions and classes | A **predicate** stands for a test in the code, an **input class** for all inputs that behave alike, a **case** for all paths that end alike. |
| **P4** | Many small machines that talk through ports | One **behavior** per **provided port**, one **lifecycle machine** per **state variable**, **packs** for libraries. A **race** is two steps that touch the same state, at least one writing, whose order matters. |
| **P5** | The model is a program | `mentalc` compiles it, `mentalvm` runs it, `mentaldbg` debugs it. A record the interpreter ignores does not belong in the model. |
| **P6** | Mechanical facts first; the LLM adds readability, never facts | Extractors own structure and completeness. The LLM names things and summarizes. It never removes a branch, decides what is feasible, places a step boundary or writes a trace (F-R1 to F-R3, F-S12, F-A5). *Proposed in this sharper form.* |
| **P7** | Every claim is anchored and says how it is known | Each record has an **anchor** (file, lines, quote), a provenance, a source and the checks it passed. |
| **P8** | Identity comes from the code | IDs are built from code names, never from positions or from the LLM. Rebuilds keep IDs stable. |
| **P9** | Fail rather than degrade | A missing input stops the build with the fix named. Nothing is guessed, and no weaker result is written in place of a full one. |
| **P10** | `mentalc` runs nothing the repository controls | No build tool, package manager, interpreter or script from the repository, and no network. When a command is needed, `mentalc` names it and the user or their agent runs it (F-U12, F-U14, F-U17). |
| **P11** | The model and the picture are separate | Model (facts), run (one execution), view state (what is shown), skin (how it looks). Information flows only downward. |
| **P12** | What you look at is the agent's context | The viewer and the coding agent share one **session**. |

![The claim code of generate_report has four steps. Two activations of it at once give a four-by-four grid of states. The highlighted path reads twice before either writes and ends in a double claim.](images/state-grid.svg)

## 3. Three tools

**Status: Decided.**

| Tool | One job | Reads | Writes | Never |
|---|---|---|---|---|
| **`mentalc`** | compile | a repository, packs, answers from an LLM backend | the model, diagnostics, the call ledger | runs the model |
| **`mentalvm`** | interpret | a model, a binding, a schedule, edits | runs, findings, witnesses | reads source code |
| **`mentaldbg`** | debug and show | a model and runs | saved runs and view state | changes the model |

- The tools talk through files in a specified format ([7.5](#75-storage)), so each can be built and tested alone.
- All three are written in Rust in one workspace. `mentalc` and `mentalvm` never depend on each other, and `mentaldbg` depends on neither.
- **`mentaldbg` begins as the viewer's core** (owner choice, 2026-11-29): a library with no I/O that turns a model's files and the source files its anchors name into a **snapshot**, natively and as WebAssembly ([13](#13-mentaldbg-and-the-viewer)). The debugger grows around it.
- **Checks that need a run belong to `mentalvm`.** `mentalc` runs only static checks. `mentalvm check` runs the ones that need the interpreter and adds its diagnostics to the same file.
- The LLM is a setting of the compiler: by default the user's own coding agent answers `mentalc`'s tasks ([9.3](#93-llm-backends)).
- **The product's primary name is `mentalvm`** (owner choice, 2026-11-26): it is the name of the website, at `mentalvm.dev`, `mentalvm.app` or `mentalvm.ai`, and the one the product is published under. "Mental" stays the name of the product family (Mental for Claude Code, Mental for Codex, Mental Desktop) and of the project in these docs; `mentalvm` is the name it is published under. `mentalc` and `mentaldbg` keep their jobs and names as tools of it. Which of the three is used is not settled; none was registered on 2026-11-26.

## 4. The build at a glance

**Status: Proposed.** `mentalc build` runs six stages in order. Stages 1 to 3 and 5 use no LLM.

| Stage | Question | Produces | LLM | Milestone |
|---|---|---|---|---|
| 1. **Build model** | What parts does the project have, and how does each become something that runs? | build units, pins | no | 1 |
| 2. **Facts** | What does the code refer to, and what does it do? | reference sites with outcomes; the call graph; obligations; effects; state variables; entry points | no | 1, 2 |
| — **The gate** | Is anything missing that could change the model? | a failed build with fixes, or a go | no | 1, 2 |
| 3. **Mechanical model** | What is the system, stated only from facts? | entities, ports, full behaviors, predicates, machines, moves with verdicts; the first findings | no | 3 |
| 4. **LLM** | What should things be called, and how do the paths group? | names, input classes, summary cases, terms | yes | 4 |
| 5. **Link, load, close** | What is connected to what, and what runs? | wires, actors, drivers, stubs | no | 5 |
| 6. **Levels** | What does a reader at each level see? | step classes, the step map, charters | names only | 6 |

Three properties of this order:

- **Each stage ends with something checkable on report-jobs**, and the first findings arrive at stage 3, before any LLM call and before the interpreter exists. Three of the four report-jobs bugs follow from mechanical facts alone (F-S12).
- **The gate sits before the first paid call.** A build that will fail does not spend LLM answers.
- **An LLM answer can change how the model reads, never what it allows.** The interpreter runs the mechanical records; summaries are checked against them.

### 4.1 Commands and exit codes

**Status: Decided.**

| Command | Does |
|---|---|
| `mentalc init` | writes `mentalc.toml` and adds `.mental/` to `.gitignore` |
| `mentalc build` | runs the stages; stops at the first stage that fails |
| `mentalc check` | re-runs the static checks on an existing model without calling an LLM |
| `mentalc task next`, `mentalc task submit` | the task protocol of the `agent` backend ([9.3](#93-llm-backends)); also offered as MCP tools by `mentalc mcp` |
| `mentalvm run`, `explore`, `replay`, `check` | one run; a bounded search; a stored schedule replayed; the checks that need the interpreter |
| `mentaldbg serve [DIR] [--port N] [--ui DIR]` | serves the viewer and the project's files on 127.0.0.1 and prints the URL to open; see [13](#13-mentaldbg-and-the-viewer) |
| `mentaldbg schema snapshot`, `mentaldbg schema project`, `mentaldbg schema revision` | prints the JSON Schema of the snapshot, of a project's files as `serve` hands them over, or of the revision it answers; `mise run generate` writes the viewer's TypeScript types from it |

Every command has a `--json` form. `--offline` forbids every LLM call: answers come from the cache only, and a miss is an error. Human-written input is TOML, tool output is JSON or JSONL.

| Exit code | Means |
|---|---|
| 0 | success |
| 1 | the command ran and found error-level problems: gaps, failed checks, a violation found by search |
| 2 | the tool itself failed: I/O, configuration, the LLM backend, a cache miss when offline, bad usage |

## 5. Stage 1: the build model

**Status: Decided (2026-11-18).**

Before it reads a line of code, `mentalc` builds a small model of how the project is built: the **build model**, the way Maven's `pom.xml` describes a Maven project. Type checkers do not do this for Python: they guess the roots and use one environment per config, and take a real project model only where a build system exports one ([type checkers and builds](research/type-checkers-and-builds/report.md)). The build model is that export.

A project is what Python already calls one: a directory with a `pyproject.toml`, as `uv init` makes it, with a `uv.lock`, a `.python-version` file and, after `uv sync`, a `.venv`. Mental needs no file of its own to read a project.

A **uv workspace** is read as uv reads it (F-B3, owner choice 2026-11-23). The directory whose `pyproject.toml` has `[tool.uv.workspace]` is the workspace root; it holds the one `uv.lock`, `.python-version` and `.venv` its members share, and its own `[project]` is optional. Each member is a build unit, and the root is one too when it has a `[project]`. Members are named by `members` and `exclude` in `[tool.uv.workspace]`, folders under the root in which `*` stands for any name not starting with `.`; uv's other glob forms, and a `.` or empty segment, are a `project-invalid` gap, and so is a root with no `[project]` whose members name no folder. `mentalc build` at the root builds every unit, and the root's unit reads no file in a member's folder; in a member, it builds that member, whose root is the nearest workspace above it that lists it, and writes `.mental/` there, with every path relative to the member; only `[tool.uv.workspace]` is read on the way up, so a `pyproject.toml` of tool settings is passed by, and one that is not TOML or whose workspace table does not read stops the search and is reported. A unit's pins are the packages of the shared lock that `uv sync` installs for it (below), from its own dependencies and default groups, so a root's development tools are no member's pins; a package the lock cannot pin is a gap only for the units that reach it, reported once, and a lock that does not lock the unit's project is `lock-invalid`; a member that another member depends on is a pin with origin `path`. The system takes the root's project name, or the root directory's name when the root has none.

**Pins follow `uv sync`** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](plans/milestone-3-mechanical-model.md#8-steps)). A unit's pins are what `uv sync` installs for it: its dependencies and its default groups, and none of its own extras; the extras it asks of others stay, and so does one of its own that its dependencies or default groups ask for. Its default groups are those of `[tool.uv] default-groups` in its own `pyproject.toml`, a list of names or `"all"` for every group, else `dev`; a member's are its own, never the root's. A `default-groups` that is neither is `project-invalid`, and so is one naming a group that the same file does not define, in `[dependency-groups]` or, for `dev`, by `[tool.uv] dev-dependencies`, since uv then refuses to sync ("Default group `nope` (from `tool.uv.default-groups`) is not defined in the project's `dependency-groups` table"); names compare as PEP 735 normalizes them, and an empty group, `x = []`, is defined. uv is the authority here, as it is for workspaces: PyCharm syncs with plain `uv sync` and requires no group, and ty reads uv's metadata ([survey](research/build-gaps-prior-art/report.md#2-dependency-groups-that-uv-sync-leaves-out)); these rules were checked against uv 0.13.13's documentation, `uv help sync`, and `uv sync --dry-run` at a workspace root and in a member. An import of a module that a group left out would provide names that group in the fix of its `module-missing` or `module-missing-unreached`: "add `dev` to `[tool.uv] default-groups` in `pyproject.toml`, which is `["dev"]` when it is not set, then run `uv sync`", the one change both uv and `mentalc` read; `uv sync --group dev` alone would install the group's packages unpinned, and the build would still fail (the wording is the owner's to confirm). The group is one with a package whose slug is that of the module's top-level name, as `uv.lock` lists no modules, and where none has one, the fix lists the groups left out. A relative import names a module of the project, which no group provides, so its fix names none. A site whose target ty finds in an installed distribution that the unit does not pin, and that a group left out has, as after `uv sync --group dev`, stays `not_found`, but its `site-unresolved` names that group in the same fix, one root cause per package; the distribution is told by the `RECORD` that lists the target's file. A group left out that would add no package the unit does not pin already is not named.

### 5.1 Records

| Record | Says | Fields |
|---|---|---|
| **build unit** | one project. It has source roots, a Python version, a lockfile and the environment its references resolve against | `id`; `dir`; `roots` (a sorted set); `python`: `version` and `from`, the file it came from (`.python-version` or `pyvenv.cfg`); `requires_python`; `lock`: `path` and schema `version`; `environment`: its directory; `source` |
| **pin** | one package of a build unit at an exact version, from its lockfile | `id`; `package` (normalized name); `version`; `origin`: `registry` with the index URL, `git` with `url` and `commit`, `url` with an archive's URL, or `path`; `source` |

A field whose input is missing is left out, and the missing input is a gap (5.3): with no `.venv`, the build unit has no `environment`. Both records have `source: extractor`; the provenance and checks of [7.1](#71-shape) come with the first stage whose records can differ in them.

"Component" stays the word for a box inside a service; a part built on its own is a **build unit**. The system and its build unit take the project's name.

*In full-stack-fastapi-template:* the root lists one member, `backend/`, and has no `[project]`, so the system has one build unit, named after `backend/`'s project, with the lock and environment of the root.

*In report-jobs:* one build unit, named `reports` after the project, with a pin for each package in `uv.lock` other than the project itself.

### 5.2 Readers

Small readers, one per file. There is no model of the build tool itself, and `mentalc` starts no process.

| Input | Yields |
|---|---|
| `pyproject.toml` | the build unit, its name, `requires-python` |
| `uv.lock` | pins; an unknown schema version is a gap (F-U10) |
| `.python-version` | the Python version |
| `.venv` | the environment of the unit, read as files (`pyvenv.cfg`, site-packages) |

- **Source roots** are those of the two standard layouts: `src/` when the project has one, else the project directory.
- **The Python version** is taken from `.python-version`, else from the environment's `pyvenv.cfg`. The record says which source won. `requires-python` is recorded and never used as the version: a range is not a version.

### 5.3 Rules

- **Every record is anchored** to the file and line it comes from.
- **Gaps are reported here, before anything else runs.** A directory with no `pyproject.toml`, and a project with no `uv.lock`, no Python version or no environment, are diagnostics with their fix. The fix for a missing environment is a command (`uv sync`) that `mentalc` prints and does not run (P10).
- **A missing input fails the build,** because nothing after it can be trusted. So does an input that does not read: a `pyproject.toml` with no `[project]` name, a `uv.lock` that is not uv's lockfile, a Python version that is not two or three numbers, as `3.12` and `3.12.1` are.
- **A pin has one version.** A package that `uv.lock` locks more than once, such as at one version per platform, is the gap `lock-ambiguous`; a package with no fixed version, as a local package with a dynamic version has, is `lock-invalid`. Neither gets a pin.

*In report-jobs before `uv sync` is run:* one gap: there is no environment.

## 6. Stage 2: from code to facts

**Status: Proposed.** **Experiment:** which checker, and how right it is (R1, R2 in [15.2](#152-experiments)).

Stage 2 runs once per build unit, with the roots, Python version and environment that stage 1 gave it.

### 6.1 Parse and list sites

`mentalc` parses every file itself, with ruff's parser pinned to an exact version: every `.py` file under the build unit's roots, leaving out files and folders whose name starts with `.` (such as `.venv`, which Python does not import either) and `__pycache__`. A symbolic link to a folder, or one whose name ends in `.py`, is a tool failure that names the link, since following it could read files outside the project or twice; any other link, a broken one included, is ignored. A type checker answers only "what does this point to"; control flow, obligations and effects come from Mental's own walk of the syntax tree.

The walk lists every **reference site**:

| Site kind | Example | Unresolved, it can hide |
|---|---|---|
| import | `from app.db import Session` | everything reached through the name |
| decorator | `@app.post("/reports")` | a provided port |
| callee | `s.commit()` | an effect, a call edge, a raised exception |
| base class | `class Report(Base)` | a store, inherited members, a framework slot |
| write receiver | `report.status = …` | a state variable's write site |
| escape | `register(handler)`: a repository function handed to outside code | an entry point called from outside |
| handler type | `except ClientError:` | which exception paths a handler takes |

Escapes are the complete list of ways outside code can call into the repository (F-U7).

The walk finds six kinds in each file's syntax tree:

- **import**: one site per name an import binds: `from fastapi import FastAPI, Header` is two.
- **decorator**: one site per decorator. A decorator that is a call, such as `@app.post("/reports")`, is this one site, not also a callee.
- **callee**: every other call.
- **base class**: each positional base of a class; a keyword such as `metaclass=` is not a base.
- **write receiver**: every attribute that is assigned to: by `=`, an augmented or annotated assignment, a `for` or `with … as` target, or unpacking. An item assignment (`d[k] = v`) and `del` are not write sites.
- **handler type**: each type an `except` or `except*` clause names, one per element of a tuple; a bare `except:` names none.

An escape needs resolution to be told apart, so resolution finds it: a name or attribute handed to a call, as a positional or keyword argument, is an escape when the checker's declaration of it is a repository `def` or `class`, or it has none and its type is unknown or callable, and the callee does not resolve into the repository. A value with no declaration whose type is known and cannot be called is no escape: `logging.getLogger(__name__)` hands over a `str` (F-B5, owner choice 2026-11-23). In report-jobs, `s.query(Report)` and `Enum(ReportStatus)` are escapes. A lambda handed to a call is not found yet.

A site is identified by names: the qualified name of its enclosing scope, its kind and the name it refers to, as written. The scope is a function, a class body, or the module for code at the top of a file; a site in the header of a `def` or `class` (a decorator, a base, a default, an annotation) belongs to that def or class, and a lambda or comprehension is not a scope of its own. The name is written with names and attributes as they are, a call as `()` and a subscript as `[]` after what they apply to, and nothing for any other expression: `s.query(Order).filter(…)` names `s.query().filter`, and `", ".join(rows)` names `.join`. The site's slug is made from the three together. Sites are grouped by that slug with any trailing segments made only of digits removed, across the whole build unit, so `s.commit()` and `s.commit_0()` fall in one group, and so do two sites whose scope, kind and name happen to run together into one slug; every site in a group of two or more gets its order in the group, by file and then by position, counted from 0, appended to its own slug. `generate_report` in report-jobs calls `s.commit()` three times, and those sites end in `-0`, `-1` and `-2`. Grouping this way keeps a counter from ever matching a name that already ends in digits. A line number is never part of the ID: a change outside the scope changes no ID, unless it adds or removes a site whose slug, without its trailing digit segments, equals that of a site in the scope; and moving a line inside the scope changes no ID, unless the line holds one of a group of two or more sites.

### 6.2 Resolve with a type checker

Mental does not write its own resolver. Measured on five projects, two existing checkers resolve about nine in ten sites and agree on 99.7% of the sites both answer ([type checkers as libraries](research/type-checkers-as-libraries/report.md)):

| | ty 0.0.105, as a Rust library | Pyrefly 1.4.1, through its Pysa export |
|---|---|---|
| calls resolved | 88.5% | 91.6% |
| read receivers resolved | 85.8% | 90.9% |
| write receivers resolved | 94.6% | 95.6% |
| how it runs | in process, on ruff's own syntax tree | a separate program and an undocumented file format |
| known danger | no return-type inference; an unstable 0.0.x API | types a receiver `Never` after a legacy SQLAlchemy `Column` test and drops the writes that follow (every `report.status = …` in report-jobs) |

**Proposed for version one: ty, in process.** `mentalc build` reproduces the ty column on rq, full-stack-fastapi-template, Mealie and Redash, with ty set up from the build model alone (F-B1, F-B7). It needs nothing installed, works on the same syntax tree as the site walk so no positions have to be matched, reads the environment as files, and gets the write sites of report-jobs right. Its crates are pinned to one commit and confined to one crate, as ruff's are. What they pull in (salsa, rayon, rand; 242 crates at ty 0.0.105) is accepted in that crate and nowhere else. Pyrefly's export is the second source under test (R2): its return-type inference is where the extra three points come from.

The checker is set up from the build model, never from its own guesses: explicit roots, Python version and environment per build unit. A repository with several build units gets one checker run per unit.

What ty is asked depends on the site's kind:

| Kind | Asked | `generate_report` in report-jobs |
|---|---|---|
| callee, and a decorator that is a call | what runs: the definition of each signature ty matches the call with, so a call through a variable names the `__call__` it runs; when the callee is a class, the class itself, not its `__init__`; when ty declares the callee but gives it no type, or `Never`, the site is `no_type` or `unreachable`. A call with no matched definition falls back to the declaration. A subscripted callee is asked at what is subscripted: a subscripted class, as `HttpRepo[A, B](…)`, is a call of that class, and any other subscript, as `handlers[0]()`, is `dynamic` (F-B9) | `Session()` → `sqlalchemy.orm.session.sessionmaker.__call__`; `s.commit()` → `sqlalchemy.orm.session.Session.commit` |
| import, base class, handler type, escape, a decorator that is not a call | the declaration of the last name written | `except ClientError` → `botocore.exceptions.ClientError` |
| write receiver | the class of the object written to; an object with no type is `no_type`. `self` and `cls` stand for the class of the method that holds the site, and so does a call of `cls` (F-B2) | `report.status = …` → `app.models.Report` |

A definition is named by its module and its qualified name in the module, both as ty finds them, but for a file that is no module, below; ty also says whether the module lies in a root, the standard library or `site-packages`. The package of a definition in `site-packages` is the pin whose installed `RECORD` lists its file, except for a stub: ty prefers a `.pyi` file, and `types-redis` or `redis-stubs` installs stubs of another package's modules, so a `.pyi` file belongs to the pin that installs the module it describes. For `redis/client.pyi` that is the pin whose `RECORD` lists `redis/client.py`, a compiled `redis/client.<tag>.so` or `.pyd`, or else the `__init__.py` of the nearest package above it; a `-stubs` folder names its package without the suffix. With no such pin, the stub pin stays (F-B6, owner choice 2026-11-23). A path dependency installed editable lies on none of the three, so its targets are `not_found` until a later milestone maps it to its pin. Targets with the same module and name are one target, as the overloads of one function are, or a name one module defines on both sides of `if TYPE_CHECKING:`, as pydantic defines `EmailStr` (F-G5); it is a `def` or `class` when any of its definitions is. Different targets make the site `ambiguous`, with one exception that is decided and built when a project meets it (owner choice, 2026-12-07): when the definitions lie in different modules and one stands under `if TYPE_CHECKING:`, the target is the one that runs, the `else` side. A type checker takes the checked side, since types are its job; a pack describes what the installed code does when it runs. The repository's own files reach ty as `mentalc` read them, so the walk and the checker see the same text.

**A file that is no module** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](plans/milestone-3-mechanical-model.md#8-steps)). A file under a root whose path gives no module name, because a folder or the file's stem is no identifier or is a keyword, as with a folder `code-generation` or an alembic migration `2022-02-21-19.56.24_initial_tables.py`, is named by its path under the root with `/` between folders and its `.py` kept, such as `mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py`. A `/` cannot stand in a module name, so the name is never taken for one, and no import can use it; the one exception is a file directly under its root whose stem is identifiers joined by dots, as `gen.code.py`, whose name has no `/` and is the module name of `gen/code/py.py`. Whether such a name starts with `./` is the owner's open question. Pyright keeps such a file's dotted path, which cannot be told from a module's; PyCharm and ty give it no name ([survey](research/build-gaps-prior-art/report.md#1-files-that-are-no-module)). Its sites' scope and the targets in it take that name, and their slugs are made from it with the `.py` kept: `code-generation/gen.py` gives `code-generation-gen-py-…`, unlike the module `code_generation.gen`; a slug that still runs into another's, as the module `code_generation.gen.py`'s does, is counted in its group ([6.1](#61-parse-and-list-sites)). An absolute import ty finds in the folders above the importing file, as `from utils import log` in a script whose folder holds `utils`, names the file by that path too. A file whose path is a module name but which ty gives none, as `shadow.py` beside a package `shadow/`, which Python never imports, keeps its targets `not_found`. A relative import in such a file stays `missing_module`, as ty needs the importing file's module name; that is ty's gap, reported upstream.

### 6.3 Outcomes

Every site gets exactly one outcome, whichever tool produced it, and the record says which tool and version answered.

| Outcome | Means |
|---|---|
| `Resolved(id)` | the target is a definition in the repository |
| `External(symbol)` | the target is outside the repository and has an identity: the package, a pin or the standard library, and the module and qualified name where the checker found the definition, such as `sqlalchemy.orm.session` and `Session.commit` in the pin `sqlalchemy` (owner choice, 2026-11-20). Whether Mental knows what it *does* is a separate question, answered by packs |
| `Unresolved(reason)` | the tool cannot say. `Unknown`, `Any` and `Never` from the checker are unresolved, never dropped |

Reasons form a short closed list: `missing_module` (an import's module is neither under a root nor in the environment), `no_type` (an unannotated parameter, an untyped container element: ty's `Unknown` or `Any`), `not_found` (nothing defines the name, or its definition lies in no root, the standard library or a pinned package), `ambiguous`, `dynamic` (a wildcard import, a callee with no name such as `handlers[0]()`), `unreachable` (the checker answered `Never`). An unresolved site whose only problem is an earlier one will name it as its cause, and reports count root causes, not sites; milestone 1 does not fill the cause in yet, since finding it means tracing values.

A `site` record has an `id`, a `kind` (`import`, `decorator`, `callee`, `base-class`, `write-receiver`, `escape` or `handler-type`), an `outcome` and the `checker` (name and version) that answered. The outcome is `resolved` with a definition (module and qualified name, the name left out for a whole module), `external` with a package (`{"pin": <pin ID>}` or `"stdlib"`), module and qualified name, or `unresolved` with a reason. The checker is `{"name": "ty", "version": "0.0.105"}`.

Candidates found by name are never edges: name matching links unrelated definitions (F-U6).

### 6.4 Gaps and the gate

A **gap** is something unknown that could change the model: an unresolved site, an external call into a package with no pack, a missing input from stage 1.

A gap **counts** when it can reach the model: it lies in code reachable from an entry point along resolved calls, or it is a decorator, base class or escape in a module that holds such code or is imported by one, directly or indirectly, whether or not a call reaches the site (those create entry points and stores themselves; F-B5, owner choice 2026-11-23). A gap in code that no entry point reaches, such as tests and scripts, is listed in the resolution report and raises nothing.

**The gate** runs after stage 2 and before any LLM call:

1. A missing input fails the build.
2. A counting gap fails the build unless `mentalc.toml` accepts its root cause. An accepted gap enters the model as a visible **assumption**, and every result that rests on it says so.
3. An acceptance that matches nothing fails the build.
4. The resolution rate is reported and never gates: one unresolved decorator matters more than a hundred unresolved calls in a script (F-U5).

Rule 2's failure needs entry points, which milestone 2 adds; that milestone accepts no gap yet, so there is no `mentalc.toml` in it and every counting gap fails the build. Acceptances and rule 3 come with experiment R3, which measures what real projects need (owner choice, 2026-11-29). In milestone 1 a missing input and a missing module (an import found neither under a root nor in the environment) fail the build, unless the import is **guarded**: it sits in a `try` with a handler that names `ImportError` or `ModuleNotFoundError`, alone or in a tuple. The lock leaves the module out, so the handler's fallback is what runs; a guarded import keeps `unresolved: missing_module` and gives the warning `module-optional` in place of the error. The guard covers the `try` body and the class bodies in it, not a `def` there, which runs later, nor the handlers, `else` or `finally`. A bare `except:` or `except Exception:` is no guard (F-B4, owner choice 2026-11-23); every other unresolved site keeps its outcome in `site.jsonl` and is counted in the resolution report.

A failed gate prints one diagnostic per root cause, largest effect first, each with the sites, the ports it can affect and the fix.

**A unit with no entry point fails** (F-G2, owner choice 2026-12-07). A build unit that has sites and no entry point reaches nothing, so no gap in it counts, and a build that passed would have checked nothing. That is the error `entry-missing`, on the unit, in place of every other root cause of the unit: it names the packages the unit reaches whose declarations have slots, none of which matched a site, since a missing slot is the usual reason, as `APIRouter` was for full-stack-fastapi-template. A unit with no site has no code to enter and gives none. pytest does the same with exit code 5 when it collects no test, and `coverage report` fails with "No data to report": having checked nothing is not success. A library with no entry point of its own fails too, until acceptances (R3) can name its entry points.

**An `unreachable` site counts** (F-G4, owner choice 2026-12-07). `Never` from the type checker rests on its narrowing, which assumes that nothing changes a value out of the checker's sight; mypy and TypeScript assume the same and say so ([mypy 11969](https://github.com/python/mypy/issues/11969)), and Pyright reports code unreachable by types only on request ([reachability](https://github.com/microsoft/pyright/blob/main/docs/type-concepts-advanced.md)). In a model of concurrent code the assumption is false where it matters: another activation, a thread or a signal handler changes the value. So the site is a gap, its fix says that the checker narrowed a type and may be wrong and never says to remove the code, and the branch with its obligation stays in the model whatever the checker says. Such a gap is closed by an annotation, or later by an acceptance.

**A missing module fails where it is reached** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](plans/milestone-3-mechanical-model.md#8-steps)). `module-missing` is an error only for an import that counts as a gap counts: one an entry point reaches. Elsewhere, as in a development script, it is the warning `module-missing-unreached`, which says that no entry point reaches the import and gives the same fix; the name is provisional. A guarded import stays `module-optional` wherever it is. PyCharm, Pyright and ty fail on none of these files; failing the build was Mental's own choice, and it follows the rule of every other gap (F-B5).

**Warnings keep to reached code** (F-G6, owner choice 2026-12-07; built in [milestone 3's step 0](plans/milestone-3-mechanical-model.md#8-steps)). Facts are written for the whole unit, tests included, as CodeQL extracts tests too and scopes only what it shows; a warning about a fact, such as `config-optional`, is given only where an entry point reaches the code: for a configuration value, where it reaches one of its reads. Only those `config` records become configuration inputs of the model, once milestone 5 builds the inputs; until then `config.jsonl` holds every read of the unit.

**The gate of milestone 2.** A gap is a site no fact closes that is unresolved, or that goes into a package with no declaration; an import of a missing module is no gap but gives the diagnostic above, as the gate finds what reaches it, and a site that goes through the name such an import binds follows it and is no gap of its own. What an entry point reaches is its handler (a schedule's, the task it starts), the functions along call edges from it, a call of a class reaching the class's `__init__`, their modules and every module those import, and in turn what the code at module or class level of those modules calls when it is loaded. A gap counts when it lies in a reached function, at module or class level of a reached module, or is a decorator, base class or escape in one. The root cause of a gap into a package with no declaration is the package, one `pack-missing` each; that of an unresolved site is the binding it goes through, as the type checker finds its definition (the parameter in `thing.go()`), with the reason, one `site-unresolved` for all its sites, or the site alone when it has none. Each names its sites, the entry points it can affect, which stand for ports until stage 3 builds them, and the fix. They are printed largest effect first, most sites and then most entry points, while `diagnostics.jsonl` keeps every diagnostic sorted. On report-jobs the gate finds no counting gap; with Celery's declaration left out it finds one `pack-missing` for `celery`, which three entry points can reach. Under the agent backend the agent sees the same text, can supply the input with its own tools, and builds again.

The detail is in [resolution](resolution.md): package classes and pins, how gaps are grouped under root causes, the form of an acceptance, the resolution report and the trust rule. Whether this policy is too strict for real repositories is experiment R3. Neither checker resolves Celery's `.delay` or boto3 clients, so on the first stack those sites are closed by packs.

### 6.5 Facts

From the resolved sites and its own walk of each function, the extractor writes:

| Fact | How |
|---|---|
| **call graph** | one edge per distinct pair of repository functions; calls into packs become effects or slots; unresolved calls are counted apart |
| **obligations** | what an LLM summary must later mention: each operand of a condition (`report is None` and `report.status != PENDING` are two), each loop, each `except` handler and each exit (`return` before the end, `raise`, `break`, `continue`). An exception a call may raise with no handler in the function belongs to the library's pack (owner choice, 2026-11-29). Conditions are the tests of `if`, `elif`, a conditional expression, an `assert` and a comprehension's `if`, and each `case` of a `match` with the operands of its guard; a `while` loop's test is its header, not a condition. A comprehension's `for` is a loop. A `return` is at the end when it is the last statement the function runs: the last of the body, or the last of an `if` branch, a `with`, a `case`, an `except` clause, a `finally`, a loop's `else` or a `try` body with no `else`, that is itself at the end; a loop body never is. A `case _:` is a condition too, though it always matches (owner choice, 2026-11-30) |
| **effects** | each call that reaches outside: a database read or write, a send, an HTTP call, a file, a clock. The pack says what each does. An ORM write is two facts: the assignment to a mapped attribute, or `session.add`, is a **pending write**, and `session.commit()` is a **flush** that sends the session's pending writes and ends the transaction (owner choice, 2026-11-29). An assignment in a constructor to the object's own fields builds the object and is no effect |
| **state variables** | found as **tracked fields**: each stored field that code tests, in a condition or a query filter, and that changes after its row is created, with every test and write. A field only tested is a key; one only written is output. In report-jobs: `Report.status` and `Report.updated_at`, which the library writes on every update (owner choice, 2026-11-29). The other stored copies of the same fact are experiment A1 |
| **entry points** | routes, tasks, schedules, commands, through pack **slots** |
| **settings** | each library option the code fixes to a value that a pack rule names, such as `task_acks_late = True` or `expire_on_commit=False` (owner choice, 2026-11-29) |
| **configuration reads** | each environment variable the code reads, and whether the read has a default |

A write or test through an **accessor**, a method whose whole body is one assignment of a parameter to a field or one return of a field, is recorded at the call, in the caller, and names the accessor (owner choice, 2026-11-29).

Extractors never guess. A fact carries an anchor, and output is deterministic.

**Fact records.** Each fact is a record under its build unit. A definition is written as in a site's outcome, by `module` and `name`. A field the code gives no value for is left out.

| Kind | ID | Fields |
|---|---|---|
| `entry` | `…/entry:task-app-tasks-generate-report`: the kind and the handler's name; a schedule takes its own name, or its handler's when it has none | `kind`, one of four, each holding its own fields: `route` with `handler`, `method`, `path` as the decorator writes it, and `router`, the definition of the object it is registered on, left out when that object has no definition in the repository, and on a Java route; `task` with `handler`, `name`, `queue`, `bound`, `max_retries` and `retry_delay`; `schedule` with `runs` (the `entry` it starts with a message, or the `handler` it calls), `name` and `every`; `command` with `handler`, `name` and `group`. Then `site`: the decorator or write that registers it |
| `effect` | `…/effect:app-tasks-generate-report-callee-s-commit-0`: the slug of its site | `site`; `in`: the function's definition; `kind`: `read`, `write`, `flush`, `send`, `request`, `clock` or `random`; `pending`, on a write held until a flush; `on`: what it touches, one of `store` (the mapped `class`, with `field` when one attribute is touched), `config` (the configuration read that names a bucket or a URL), `entry` (the entry point a send starts) or `named` (a queue, bucket or address the code names by a literal); `values`: what a write can write, each a `member` of an enum or a `literal` as written; `through`: the accessor's definition; `raises`: the exceptions the rule names, as external targets; `timeout`. For stage 3 (proposed, below): `filters`, `rows` and `lock` on a read; `filters` on a conditional update; `insert` on an insert |
| `field` | `…/field:app-models-report-status`: the owner and the attribute | `owner`: the class's definition; `name`; `tests`: the obligations and effects that test it; `writes`: the effects that write it; `implicit`: the pack rule by which the library writes it |
| `obligation` | `…/ob:app-tasks-generate-report-condition-report-is-none`: the function, the kind and the text as written: a condition's operand, a loop's header, a handler's types, and for an exit its keyword alone (`exit-return`, `exit-raise`). An obligation outside any function belongs to its module | `in`; `kind`: `condition`, `loop`, `handler` or `exit`. For stage 3 (proposed, below): a condition's `text` and `compares` |
| `call` | `…/call:app-api-create-report-to-app-tasks-generate-report` | `from`; `to`; `sites`. The target is a function or method of the repository. A call that names a class is no edge, and neither is a call to a method the repository only declares and a pack rule gives its meaning, as a Spring Data query method. A call through an accessor is an edge and an effect both |
| `config` | `…/config:webhook-url`: the name read | `name`; `required`; `sites`, left out when the read is no site, as a subscript `os.environ["X"]` is not |
| `setting` | `…/setting:celery-task-acks-late`: the package and the option | `name`; `value`, as written; `site`; `rule`: the pack rule that gives it meaning |
| `stored` | `…/stored:app-models-report`: the stored class (proposed, below) | `class`; `unique`; `version`; `rule` |
| `flow` | `…/flow:app-tasks-generate-report`: the function or module (proposed, below) | `in`; `steps` |
| `pack` | `…/pack:celery`: the package | `pin`, left out for the standard library and a database; `ecosystem`; `package`; `version`, left out for a database ([6.6](#66-packs)); `format`; `generator`; `digest`; `class`: `modelled` or `inert`; `closed` |

Every fact has a `source`: `extractor`, or `pack` with the `id` of the model's `pack` record, and with `unchecked` when it rests on a member of a pack type ([6.6](#66-packs)). Durations (`every`, `retry_delay`, `timeout`) are whole milliseconds. Sets are sorted. Obligations are counted as sites are: two in one function with one slug get their order, from 0.

**How the first facts are found** (milestone 2, step 6). Entry points, settings and configuration reads come from the rules of the packs the build uses, matched at sites by the symbol each rule names: a decorator's site for a slot, a call's site for a setting or a configuration read by call. A rule that names a member (`Celery.conf` with `task_acks_late`) matches a write to that member; what the receiver is defined as is the one step of the pack lookup, so it matches though ty has no type for the receiver, and the write's site is then closed by the fact. A subscript, such as `os.environ["X"]`, is no site: the same step finds what it reads. A value a rule takes from the code is taken as written: a string, number or boolean literal, a name as written, or the function a decorator decorates; where the code gives anything else for a field the fact needs, there is no fact, and a field it leaves out is left out. A schedule's item that names no task's entry registers nothing. A route's `router` is what the decorator's receiver is defined as, by the same one step, so a router imported from another module is named where it is assigned; it is left out unless that is a name bound once in its scope, by an assignment, as for the types of step 7 below: a parameter, an attribute such as `self.router`, a loop target, a name assigned twice or one a library defines gives no `router`. The reads of one configuration name are one record, required when any read is, anchored at the first read; when no read is required and an entry point reaches a read, the warning `config-optional` says that the model carries both cases. A call is an edge when its site resolves to a function of the repository, from the function, class or module whose body makes it, so a call in a default value, a return annotation, a decorator or a class's bases is the enclosing scope's; a call of a class is none, and a decorator is applied, not called. Of two facts with one ID, such as an option set twice, neither is written: which one holds is for the run to say, and the sites stay open. `mentalc build` writes these facts and the obligations to the model, which is format 2.

**How effects and tracked fields are found** (milestone 2, step 7). An effect is a call whose site an effect rule is about, or, where ty has no type for the receiver, whose member a rule is about on the type a rule gives the receiver: the function a slot decorates (`generate_report` is a `Task`), a decorated function's first parameter when its rule holds (`self` with `bind=True`), or a name assigned from a call a rule describes (`s3 = boto3.client("s3")` is the pack type `s3-client`). The name, or the decorated function, must be bound once in its scope: a second assignment, a loop, `with`, `except` or pattern target, a parameter, an import, a `def` or a `class` of that name leaves it with no type. An effect on a pack type's member says `unchecked` in its source. What an effect touches comes from its rule's `on`: a literal is `named`; a receiver or argument that stands for a task's handler is that task's `entry`; one that is an instance of a stored class, or names it, is `store`; a name assigned a configuration read is `config`. A class is **stored** when a base is a name assigned from a call a store rule is about, or another stored class; its **stored fields** are the class attributes assigned a call of the rule's `field`, with or without an annotation, and one whose call gives the rule's `written_by` is written by the library on every update. A write to a stored field of an instance is a **pending write**, with `values` when every value it can write is a literal as written or a **member**, a class attribute the repository assigns a literal (`ReportStatus.PENDING`), both branches of a conditional expression counted; a write in `__init__` to the object's own field builds it and is no effect. A stored field is **tracked** when a condition reads it, or a read of its class filters on it by argument or keyword, and a pending write or the library writes it. Accesses through an accessor are recorded where they are written, not at the call: shortcut, until a project with one is measured.

**Decided for milestone 3** (owner choice, 2026-12-07; the reasons and prior art are in the [plan](plans/milestone-3-mechanical-model.md#3-decisions)):

- **The first value of a tracked field.** An insert, `session.add(report)` or Java's `save(new Report(…))`, carries `insert`, whose `values` give each stored field the value the stored class's constructor call gives it by keyword, written as a pending write's `values` are ([below](#65-facts)). A constructor of the repository's own, and every Java constructor, maps a parameter to the field its body assigns it to (`self.status = status`), so an argument by position is followed through that map. A field the call leaves out takes its column default by a pack rule, since the library decides when a default applies: SQLAlchemy at the insert, Django when the object is built. Stage 3 reads the insert as the transition from no row to that value ([8](#8-stage-3-the-mechanical-model)).
- **A router's routes.** FastAPI's declaration gets slots for `APIRouter`'s methods, and a route records its `router`, the definition of the object it is registered on, beside its `path` as written, as a command records its `group`. The full path, with the router's `prefix` and the `include_router` that mounts it, is composed in stage 5, where a client is linked to a route; until then `path` is the decorator's argument alone (F-G2).
- **The isolation level is a setting.** `create_engine(isolation_level=…)` and `execution_options(isolation_level=…)` are settings by a rule of SQLAlchemy's pack, as `expire_on_commit` is; with none, the level is the default of the database the stack names, READ COMMITTED for Postgres ([8.1](#81-moves-and-verdicts)).

**The facts stage 3 reads** (Proposed, pending the owner's yes (milestone 3 step 1); worked out on a [sample](plans/milestone-3-sample.md#1-stage-2-fields-that-stage-3-needs)). Stage 3 reads facts and packs only, so what it needs from the code is a stage 2 field, and Java's facts feed the same stage 3:

- **An insert.** An effect whose rule's `inserts` selector finds a call of a stored class, as in `s.add(Report(…))` or Spring Data's `save(new Report(…))`, or a name bound once in its scope to such a call, as `s.add(report)` after `report = Report(…)`, has `insert`: `site`, the constructor call's site, and `values`, one `{"field", "value"}` per stored field the call gives a member or a literal, sorted by field. A value is given by keyword; by position, through the parameter-to-field map of a constructor of the repository's own, whose body assigns the parameter to the field (`self.status = status`, `this.status = status`) at its top level; or, for a field the call leaves out, by the column default the store rule's `default_by` names, and the entry then has `"default": true`. When the stored class has no constructor of its own but a class of the repository among its bases has one, the call gives no entry, since that constructor may set any field. A field given anything else has no entry, and an insert with no entry still has `insert` with its `site`, since it is still the way into a row. A pending write's `values` stay the values one field can take.
- **A comparison** says what a test compares: `store`, the stored class and field as in an effect's `on`; `op`, one of `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `in` and `not-in`, left out when the test is no such operator (`Order.created.between(…)`); and `values`, written as a pending write's, left out unless every value compared is a member or a literal. `is` is `eq`, `is not` is `ne`, and a `not` on the operand turns the operator round. A condition obligation has `text`, its operand as written with each run of whitespace made one space, and `compares` when the operand compares a stored field of an instance or of its class.
- **A query's tests.** A read, and a write with a `WHERE` (a conditional update), has `filters`: one `{"text", "compares"}` per comparison its rule's `filters` selectors find, sorted, `text` as written and `compares` as above when it applies. A read has `rows`, `one` or `many`, from its rule, and `lock`, `true`, when its rule's `lock` selector finds a value other than `False` or `None`: the rows it returns stay locked until its transaction ends (`with_for_update`).
- **A stored class** is a `stored` fact: its `class`; `unique`, the stored fields the store rule's `unique_by` makes unique, and the field its `key_by` makes the whole primary key, sorted: a primary key over two or more fields makes none of them unique alone; `version`, the field its `version_by` names as a version column; and `rule`, the store rule.
- **The flow of a function** is a `flow` fact, one per function or module that holds an effect, an obligation or a call step: its statements reduced to those facts, nested as the code nests them and in the order they run, with an effect inside an expression before the statement that holds it. Its ID is its scope's slug as sites make it ([6.1](#61-parse-and-list-sites)), counted as sites are when two give one. `steps` is a list of steps, each one of:

| Step | Holds |
|---|---|
| `effect` | an effect's ID |
| `call` | the site of a call of a repository function that is no accessor |
| `return`, `raise`, `break`, `continue` | the exit obligation; Java's `throw` is `raise` |
| `if` | `test`; `then` and `else`, lists of steps. An `elif` is an `if` in `else`, and a conditional expression is an `if` whose arms hold the effects of its branches |
| `assert` | `test`; its false outcome raises `AssertionError` |
| `loop` | `ob`, the loop obligation; `head`, the steps of a `while` test, run before each turn; `body`; `else`. A comprehension's `for` is a loop whose body holds its element and its `if`s |
| `try` | `body`; `handlers`, each with `ob`, `types` (its handler-type sites, none for a bare `except:`) and `body`; `else`; `finally` |
| `match` | `cases`, each with `ob` (the `case` obligation), `guard` and `body`; Java's `switch` is a `match` |

A `test` is `{"ob": <condition obligation>}`, or `not`, `and` or `or` over tests, as the code combines the operands. Empty lists are left out. A `with` adds no step: its body stands in its place. A `def` or `class` inside the function has a flow of its own; a lambda's steps stand where the lambda is written.

### 6.6 Packs

**Status: Decided** (owner choice, 2026-11-29).

A **pack** is a model of a library, framework, runtime or outside system. The repository says `session.commit()`; the pack says that this sends the session's pending writes and ends a transaction.

- **A pack is a model.** It is in the model's own format and only `mentalc` writes it; a public pack comes from running `mentalc`. Packs are read and written through the `model` crate alone, so the encoding can change, to a binary one for instance. A pack states the version of the format it is in, as a model does, and `mentalc` refuses a format it does not know and names the fix.
- **The goal: a pack for every library, built by `mentalc` alone.** Packs are generated from each library's own source and documentation, for any library, with no hand-written part; human effort does not scale to every library in the world (owner choice, 2026-11-30). Until `mentalc` can do that, declarations are the stopgap below, for the libraries with no full pack.
- **Generated from a declaration, for now.** In version one a pack is generated from a short hand-written **declaration** per library: symbols named as the type checker names them, each with what it is (a slot, an effect, a store, a type, a configuration read), or the statement that the package is inert. `mentalc` checks every symbol against the installed code, and one the pinned version does not have fails the build. Where a library builds a type at run time, as boto3 builds a client, a rule gives a **pack type** that the pack defines, chosen by a literal argument, and names its members; those members are not in the code and so are not checked (owner choice, 2026-11-30). A declaration is a claim about meaning; the check proves only that the symbol exists.
- **Kept in stores.** A pack's **coordinates** are its ecosystem, package, exact version, format version and a hash of what generated it. Stores share one layout of plain files and are read in order: the project store (`.mental/packs/`, never committed), the user store, then generation. Remote stores come later, as the same layout over HTTP ([research](research/pack-repositories/report.md)). Each stored pack records where it came from, and a stored pack never changes: other content has other coordinates.
- **The model names its packs.** A model holds one record per pack it used, with coordinates and content hash, so every result can say what it rests on.
- What the interpreter needs (behaviors, channel rules, known mechanisms) are records of the same format, added by the milestone that runs the model.
- Packs are data and never execute.
- Framework behavior stays in the pack: request validation (a 422) and unhandled exceptions (a 500) belong to FastAPI's pack, not to the handler (F-S1, F-S8).
- The SQLAlchemy pack must model session configuration: with expiry on commit, a later attribute read is a read of the store (F-S14).

**In a pack** there are two kinds of record, with IDs that start at the package. A pack is shared by every project, so it names no project's records: an exception a rule raises is named by its module and name, and the extractor names the project's pin when it writes a fact.

| Kind | ID | Fields |
|---|---|---|
| `pack` | `celery` | `ecosystem`; `package`; `version`, left out for a database; `generator`; `class`; `closed`. The format's version is in the pack's `format.json` |
| `rule` | `celery/rule:effect-celery-app-task-task-delay`: the rule's kind, its symbol, its member, and for a `type` rule its target and the type it gives, or a setting with no member its name | `symbol`: a `definition`, or a `pack-type`, left out on a database's rule; `member`, a member the library makes at run time, which no installed code defines; `kind`, below |

| Rule kind | Says | Fields |
|---|---|---|
| `slot` | the symbol registers an entry point | one of `route` (`handler`, `method`, `path`, `router`: `receiver` alone, whose definition is the one step of the pack lookup from a name), `task` (`handler`, `name`, `queue`, `bound`, `max_retries`, `retry_delay`), `schedule` (`each`, `name`, `runs`, `every`: one entry per item of `each`), `command` (`handler`, `name`, `group`) |
| `effect` | a call of the symbol reaches outside | `effect`: the effect's kind; `pending`; `on`; `raises`; `timeout`. For stage 3 (proposed, below): `inserts`; `filters`; `rows`; `lock`; `sets` |
| `store` | the subclasses of what the symbol returns are stored | `field`: a class attribute assigned a call of this definition is a stored field; `written_by`: its keyword by which the library writes the field on every update. For stage 3 (proposed, below): `abstract_by`; `default_by`; `key_by`; `unique_by`; `unique_raises`; `version_by`; `version_raises` |
| `type` | what the checker cannot tell | `gives`: a definition or a pack type; `to`: what takes it; `when`: a selector it needs, with `equals` a literal |
| `config` | the symbol reads the environment | `access`: `call` or `subscript`; `name`; `required` |
| `setting` | the symbol fixes an option that changes behavior | `name`; `value`. For stage 3 (proposed, below): `means`; `raises` |

A field that comes from the code holds a **selector**, a closed list: `arg:<i>` and `kw:<name>` (an argument of the call), `receiver` (the object the symbol is a member of), `origin:arg:<i>` (an argument of the first call of the receiver's chain, as `Report` in `s.query(Report).filter().all()`), `decorated` and `decorated:name` (the function decorated, by its path or its own name), `param:<i>` (a parameter of that function), `result`, `assigned` (the value assigned to the member), `key` and `item:<key>` (in an item of `each`, or a subscript). A duration is a selector with its `unit`, `s` or `ms`, and is written to a fact in milliseconds.

**The rule fields stage 3 needs** (Proposed, pending the owner's yes (milestone 3 step 1); [sample](plans/milestone-3-sample.md)). One selector is added to the closed list: `chain:<member>`, the arguments of a call of that member in the receiver's chain, as `filter` in `s.query(Report).filter(…).all()`.

| Rule kind | Field | Says | SQLAlchemy's |
|---|---|---|---|
| `effect` | `inserts` | the selector of the argument that makes the effect an insert when it is a call of a stored class, or a name bound once in its scope to one ([6.5](#65-facts)) | `arg:0` on `Session.add`; Spring Data's `save` too |
| `effect` | `filters` | the selectors whose arguments are the query's comparisons: each positional argument a comparison, each keyword an equality on the field it names | `chain:filter`, `chain:filter_by` on `Query`'s reads and on `Query.update` |
| `effect` | `rows` | `one` or `many`: how many rows a read returns | `one` on `Session.get` and `Query.one_or_none`, `many` on `Query.all` |
| `effect` | `lock` | the selector that asks for a row lock held until the transaction ends | `kw:with_for_update` on `Session.get`, `chain:with_for_update` on `Query`'s reads |
| `effect` | `sets` | the selector of a mapping from fields to values that a write sets; with one item, the effect's `on` names its field and `values` its value | `arg:0` on `Query.update` |
| `store` | `abstract_by` | the class attribute that makes a subclass no stored class when the class assigns it `True`: it maps no table, and its subclasses are stored | `__abstract__` |
| `store` | `default_by` | the keyword of the field call whose value the library gives a field the constructor call leaves out | `default` (`server_default` is the database's, and gives no value) |
| `store` | `key_by` | the keyword of the field call that makes the field part of the primary key when `True`; a key of one field makes it unique | `primary_key` |
| `store` | `unique_by` | the keywords of the field call that make the field unique when `True` | `unique` |
| `store` | `unique_raises` | what a flush raises when an insert or write gives a unique field a value another row holds | `sqlalchemy.exc:IntegrityError` |
| `store` | `version_by` | the class attribute and key that name a version column | `__mapper_args__.version_id_col` |
| `store` | `version_raises` | what a flush raises when the row's version changed since it was read | `sqlalchemy.orm.exc:StaleDataError` |
| `setting` | `means` | what the option is, from a closed list: `isolation`, the isolation level of the transactions | `isolation` on `create_engine` and on `execution_options`, both with `name` `isolation_level` |
| `setting` | `raises` | what a flush raises when the level makes a second writer fail | `sqlalchemy.exc:OperationalError` |

**A database's declaration** (Proposed, pending the owner's yes (milestone 3 step 1)) names what the database decides when the code says nothing: `database`, its name, and `isolation`, its default level from the closed list of [8.1](#81-moves-and-verdicts). Its pack holds one `rule` of kind `setting` with no symbol, `name` `isolation_level`, `means` `isolation` and `value` the level, whose ID is `postgres/rule:setting-isolation-level`; the pack's `pin` is left out, as the standard library's is, and so is its `version`, which the code does not give. The declaration names no symbol, so nothing is checked against installed code; its pack is generated in every build that uses it and kept in no store, as there is no version to keep it under. `packs/python/postgres.toml` names `read-committed`. Until a second database has a declaration, every unit with a `stored` fact uses Postgres', and the model holds its `pack` record: deployment files, which say what runs, are read only later.

**The stopgap's declarations** are TOML files in `packs/python/`, one per package and compiled into `mentalc`: the package, the `versions` they were written for, `closed` or `inert`, and one table per rule, or for a database `database` and `isolation` alone, `[[slot]]`, `[[effect]]` and so on, with the fields above (owner choice, 2026-11-30). The user store is `~/.mental/packs/`, or `$MENTAL_HOME/packs/` when that is set (owner choice, 2026-11-30).

**The stores.** A pack is kept at `<store>/<ecosystem>/<package>/<version>/<format>-<generator>/`, as `format.json`, `pack.jsonl` (its one `pack` record) and `rule.jsonl`, with `origin.json` saying whether this build generated it or copied it from the user store. The project store is `.mental/packs/`; the user store is `packs/` in the user's Mental folder, `$MENTAL_HOME` when that is set and not empty, else `~/.mental`, and with neither `MENTAL_HOME` nor `HOME` set `mentalc` fails and says to set `MENTAL_HOME`. A build looks for each pack in the project store, then in the user store, which it copies to the project store, and generates only the packs neither holds, keeping each in both. A pack is written whole beside its place and moved in; when another build moved the same pack in first, that one stays. A pack in a store is read strictly: a file missing or not canonical, a format other than this build's, or a `pack` record of other coordinates than its place is the error `pack-invalid`, which names the folder to delete, and that package gets no pack. A pack's **digest** is the blake3 hash of `format.json`, `pack.jsonl` and `rule.jsonl` in that order; the model's `pack` records, in `model/pack.jsonl`, hold it with the coordinates, so two builds of one commit write the same model whichever store each pack came from. The project store is a cache and is never pruned.

**The check of a declaration.** A build checks the declaration of each package its sites reach, at the version installed: the pin's version, or for the standard library the unit's Python version. A version outside the declaration's `versions` is the error `declaration-version`. Each definition the declaration names (a rule's symbol, the exceptions it raises, a store's `field`, the definition a `type` rule gives) is asked of the type checker, which must find it at exactly that module and qualified name; a rule's own symbol must also lie in the declared package. Anything else is the error `declaration-symbol-missing`, which names the definition, the version and what the checker found instead. A declaration names a definition where it is defined, as a site's outcome names it: `random.Random.random` is inherited, and typeshed defines it as `_random:Random.random`. A pack's **generator** is the blake3 hash of the source `mentalc` was built from (its crates and `Cargo.lock`) and of the declaration's text, so a build of other source, though of the same version, never reads back a pack that another build generated.

Version one: FastAPI, Celery, SQLAlchemy, boto3 (S3), requests, click, Redis, Postgres.

### 6.7 Java sites

**Status: Decided** for which sites a Java file has, how they are named and what each is asked (owner choice, 2026-11-27). Java is not in version one ([14.1](#141-scope)). The checker behind it is decided (R4, owner choice 2026-12-07): a thin tool on javac's own API, which answers on code that does not compile, gives a reason per site and agrees with scip-java's index wherever both answer (F-I7, F-I8). What a Java build reads and a Maven project's build model are open. Until then, the hand-written reference of [`examples/report-jobs-java`](../examples/report-jobs-java/), the Java twin of report-jobs, follows these rules, and javac's own trees and elements check it ([plan](plans/java-reference.md)).

The site kinds are those of [6.1](#61-parse-and-list-sites), found in each file under `src/main/java`:

| Kind | Java |
|---|---|
| import | each `import`, one site per declaration |
| decorator | each annotation, wherever it stands: on a class, a field, a method or a parameter |
| callee | each method call; each `new`, except the constructor call javac makes for an enum constant; `this(…)` and `super(…)` as written |
| base class | each type after `extends` or `implements`. An enum's or a record's implicit base is not written, so it is not a site |
| write receiver | each field assigned to: by `=`, a compound assignment, `++` or `--`. A field's initializer in its declaration is not a write |
| escape | an argument handed to a call that does not resolve into the repository, when it is a lambda, a method reference, a repository class literal (`Application.class`), or a name or field whose static type is a repository class (`reports.save(report)`). Also a method that overrides one outside the repository (`run` of `CommandLineRunner`) |
| handler type | each type a `catch` names, one per alternative of `A \| B` |

**Scope** is the qualified name of the innermost method or constructor (`app.ReportTasks.generateReport`; a constructor is `<init>`), else of the innermost class (`app.ReportController.ReportView`). For an import, the scope is the file: its package and the file's name (`app.ReportController`). As in Python, a site in a method's header, such as an annotation or a parameter's annotation, belongs to the method. An annotation on a field belongs to the class. A lambda is not a scope.

**The name as written** follows the Python rule:

- names and field accesses as they are, and a call as `()` after what it applies to: `reports.findById(id).orElse(null)` names `reports.findById().orElse`;
- `new CommandLine(this).execute(args)` names `CommandLine().execute`;
- type arguments are dropped;
- an import names its qualified name, and an annotation its type as written;
- a lambda has no name, so its slug is its scope and kind (`app-reportqueue-delay-escape`);
- a method that overrides is named by its own name.

IDs and the counters of a group are made as in [6.1](#61-parse-and-list-sites).

**What each kind is asked**, from the checker's elements:

| Kind | Target |
|---|---|
| callee | the method the call is bound to, as declared: `reports.save(report)` names `CrudRepository.save`, the interface that declares it. Overloads are one target. `new` and `this(…)` or `super(…)` name the class |
| import, decorator, base class, handler type | the type named |
| write receiver | the class of the object written to: the receiver's static type, or the enclosing class for a bare field |
| escape | the repository class of the name, or of the class literal; the method a method reference names; the method of the interface a lambda implements; the outside method a method overrides |

A target is named by its top-level class's package as `module`, and its qualified name in that package as `name`, such as `RestClient.Builder.build`.

- It is `resolved` when the class is in the repository's sources.
- It is `external` with a pin when its class file is in a resolved dependency.
- It is `external` with `stdlib` when it is in a module of the JDK.

On-demand imports, static imports, and anonymous and local classes are not covered yet: report-jobs-java has none, and the rules for them come with the first project that does.

## 7. The model

**Status: Decided** for IDs, anchors and storage (2026-11-14). The record kinds are grouped by the stage that writes them.

### 7.1 Shape

The model is a flat set of **records** that refer to each other by ID. Every record has an `id`, a `provenance` (`inferred`, `attested`, `assumed`, `observed`, `hypothetical`), a `source` (an extractor, a pack with its version, a checker with its version, the user, or an LLM call in the ledger) and the `checks` it passed. The record's kind is not stored: it is the last prefix of the ID and the file the record sits in.

### 7.2 Semantic IDs

`<parent-id>/<kind-prefix>:<slug>`, with the slug taken from a name in the code.

| Kind | Example |
|---|---|
| entity | `reports/worker`, `reports/db` |
| store, actor | `reports/db/store:report`, `reports/actor:operator` |
| port | `reports/api/port:create-report`, `reports/api/port:store-report` |
| wire | `reports/api/port:entry-task-app-tasks-generate-report/wire:broker-tasks` |
| state variable, machine | `reports/db/store:report/var:status`, `…/var:status/machine:status` |
| predicate | `reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366` |
| characteristic, input class | `reports/api/port:create-report/in:range`, `…/in:range/class:too-large` |
| behavior, node, move | `reports/worker/beh:generate-report`, `…/n:callee-s-get`, `…/move:callee-s-commit-0` |
| case | `reports/worker/beh:generate-report/case:skip` |
| build unit, pin | `reports/unit:reports`, `reports/unit:reports/pin:sqlalchemy` |
| site | `reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0` |
| fact | `reports/unit:reports/entry:task-app-tasks-generate-report`, `…/effect:…`, `…/field:…`, `…/ob:…`, `…/call:…`, `…/config:…`, `…/setting:…`, `…/stored:…`, `…/flow:…`, `…/pack:celery` ([6.5](#65-facts)) |
| pack, rule (in a pack) | `celery`, `celery/rule:effect-celery-app-task-task-delay` |

Rules:

- The root slug is the system's name: the project's name in `pyproject.toml`.
- Slugs are ASCII `[a-z0-9]+(-[a-z0-9]+)*` with at least one letter, made from a code name by one function: ASCII letters lowercased, digits kept, and each run of other characters made one hyphen, with none at either end, so `app.tasks.generate_report` becomes `app-tasks-generate-report` and `SQLAlchemy` becomes `sqlalchemy`. A name with no ASCII letter has no slug. No counters and no positions; a collision is resolved by adding another code name. The exceptions are reference sites and obligations, which are counted within a group ([6.1](#61-parse-and-list-sites), [6.5](#65-facts)), and, proposed for milestone 3, the predicates of two filters of one read whose texts give one slug, counted as obligations are, and the slugs stage 3 takes from sites and obligations, which keep their counters ([8.3](#83-records)).
- An ID has one canonical text form; a non-canonical ID is rejected, never normalized. Stored references are always full IDs.
- An ID gives its parent, the ID without its last segment, and its kind, the prefix of that segment. A system has neither. An entity directly under the system is its slug alone, with no prefix, as `reports/worker`; every segment below the second has a prefix.
- Every ID is unique across the model.
- **A move is identified** by its function and the order of its closing site in that function, never by a line number (F-L9).

**Stage 3's slugs come from code names alone** (Proposed, pending the owner's yes (milestone 3 step 1)). Names an LLM gives, such as the claim's `n:claim` or a `machine:lifecycle`, are display names, added in stage 4 without changing an ID. Each stage 3 slug is taken from a name the code or a fact already has ([8.3](#83-records)): a service from its entry points' kind and the outside system of stored classes as `db`; a store from its class; a provided port from its handler, or a schedule from its own name; a required port from the kind and slug of what it touches; a state variable from its field; a machine from its variable; a behavior from its port; a node from its effect's, call site's or obligation's slug without its handler's slug; a predicate from its obligation's slug, or from its read's slug and its filter's text; a move from its closing node's slug, which keeps its site's order in its group and so its function and the order of its closing site. The only counters are those the slugs carry from sites and obligations, and a predicate of a filter, counted as obligations are when two filters of one read give one slug.

### 7.3 Anchors

Anchors live apart from the records, in `anchors.jsonl`, so moving code without changing it touches only that file (F-S9). An anchor has the record's `id`, a `path` relative to the project directory, the `lines` as `[first, last]` counted from 1, and the `quote` the record rests on. Its status, `exact`, `moved` or `broken`, is not stored: the anchor check works it out against the files as they are. A record with a broken anchor fails the anchor check.

The check compares whole lines, without a `\r` at their end:

- **exact:** the anchored lines hold the quote;
- **moved:** they do not, and the quote stands elsewhere in the file. With several copies, it has moved to the one whose first line is nearest the anchor's, the earlier on a tie;
- **broken:** the quote is nowhere in the file, or the file is gone.

A quote that repeats in a file and whose anchored lines still hold a copy reads as exact; no check on text can tell the copies apart.

### 7.4 Record kinds

| Written by | Kinds |
|---|---|
| Stage 1 | `build_unit`, `pin` ([5.1](#51-records)) |
| Stage 2 | `site` (a reference site with its outcome); the facts `entry`, `effect`, `field`, `obligation`, `call`, `config`, `setting`, and, proposed for milestone 3, `stored` and `flow`, from which stage 3 derives its records; `pack` (a pack the build used) ([milestone 2 plan](plans/milestone-2-facts.md)) |
| Stage 3 | `entity`, `store`, `port`, `state_var`, `machine`, `predicate`, `behavior` at full detail, `move`; their fields are proposed in [8.3](#83-records), pending the owner's yes (milestone 3 step 1) |
| Stage 4 | names on the above; `characteristic` with its input classes; `behavior` summaries; `term` ([9](#9-stage-4-what-the-llm-adds)) |
| Stage 5 | `wire`, actor and stub entities, `assumption` ([10](#10-stage-5-link-load-close)) |
| Stage 6 | `level`, `step_class` ([11](#11-stage-6-levels)) |

The fields of each kind are fixed in the implementation plan of the milestone that first writes it, and written back here. A field is added to the specification before it is added to a struct.

### 7.5 Storage

```text
.mental/                       not committed
  model/                       one sorted JSONL file per record kind, plus format.json
  packs/                       the project store: every pack a build used, kept as a cache
  anchors.jsonl                record ID → file, lines, quote
  diagnostics.jsonl            gaps, findings, assumptions, failed checks
  resolution.json              the resolution report: outcomes per site kind, root causes
  calls.jsonl                  the LLM call ledger
  answers/                     every raw LLM answer, by content hash
  cache/                       accepted answers, keyed by task content
  runs/                        saved runs
```

- **Text is the stored form.** One record per line, sorted by ID in byte order, fields in a fixed order, absent and empty fields omitted, sets sorted. Two models can be compared with ordinary text tools.
- **Strict reading.** An unknown field, an unknown kind or a missing required field is an error, and so is a line that differs in any byte from how the record would be written, so a file that reads is written back to the same bytes.
- **Diagnostics** are written one per line too, sorted by the record they are about, those about no record first, then by code name: an `id` when one record is the subject, a `code` such as `environment-missing`, `at` (a path and lines) for a place no record stands for, such as a syntax error, and a `message` that says what is wrong and how to fix it. The code fixes the severity: an `error` fails the command, a `warning` does not.
- **One format version, no migrations.** A model in another format says "rebuild": a reader checks `model/format.json` first, and a file that is not exactly `{"version":3}` and a newline stops it with that fix.
- **The resolution report** counts the sites of a build, as one line of JSON: for all sites and for each kind, how many are `resolved`, `external`, and `unresolved` by reason. Milestone 1 has no root causes to add, since it fills in no `cause`. `mentalc build` prints the totals in its last line, with the facts once stage 2 has run and the records of stage 3 once it has: `wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 105, unresolved 7; facts: entries 6, effects 27, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28; mechanical model: entities 5, stores 2, ports 15, state variables 2)`.
- **Stage 2 only after stage 1.** `mentalc build` resolves sites only when the build model has no error, as the build stops at the first stage that fails; a build that stops there removes the `site.jsonl` and `resolution.json` of an earlier build.
- **Stage 3 only after stage 2** (Proposed, pending the owner's yes (milestone 3 step 1)). `mentalc build` derives the records of stage 3 only when stage 2, the gate's gaps included, has no error; a build that stops before stage 3 removes the stage 3 files of an earlier build (`entity.jsonl`, `store.jsonl`, `port.jsonl` and `state_var.jsonl` so far) and keeps stage 2's. Stage 3 reads the facts and sites of every build unit at once, since a service and a store are named apart from those of other units.
- **Written whole or not at all.** `mentalc build` writes every file of `.mental/` beside its place before it moves any into place, so a build that fails to write keeps the earlier model. A build that finds no build unit (no `pyproject.toml`, or one that does not read) writes no `.mental/`, and removes a model an earlier build left there.
- **The model is derived.** It is never edited by hand and never merged; after a merge the merged code is compiled again.
- **`mentalc` reads the working tree,** the files as they are on disk. Reading a commit's objects without a checkout is Later ([source access](research/source-access/report.md)).

## 8. Stage 3: the mechanical model

**Status: Proposed.** The rules of this section that name a record's field, the checks' codes and [8.3](#83-records) are proposed, pending the owner's yes (milestone 3 step 1), from a hand-written [sample](plans/milestone-3-sample.md) of both references.

From the facts alone, with no LLM, `mentalc` writes a model that is complete and unreadable: correct structure, raw conditions, no summaries.

| Record | Built from |
|---|---|
| **entity**, **port**, **store** | entry points become provided ports, one each, grouped into services by their kind: routes make `api`, tasks `worker`, schedules `scheduler` and commands `command`; when two build units both have entry points of one kind, each such service adds its unit's slug, `api-<unit>`. A provided port's **trigger** is its entry's kind, read as `request` (a route), `message` (a task), `schedule` or `command`; it is not stored, as the port names its entry. The effects in its handlers' own flows become a service's required ports, one per thing they touch. Stored classes become **stores** of the outside system `db`. Buckets and queues become stores in stage 5, which binds the configuration that names a bucket and the broker that holds a queue; until then a bucket is a configuration read, and a queue the task it starts |
| **predicate** | each test in a handler's own flow: each operand of a condition, and each comparison of a read's or a conditional update's filters. Its expression and comparison stay in its fact, and its slug is its fact's, made from the code's symbols; its display name comes later |
| **behavior**, full detail | per provided port, a graph built from its handler's own flow ([6.5](#65-facts)): a node per effect, call and obligation, and edges guarded by a condition's outcome, a loop's turn or an exception. A node lists the predicates it **decides**: a condition its own, a read those of its filters |
| **state variable** | a tracked field, with its domain: the values its writes, inserts and comparisons name |
| **machine** | the lifecycle of a state variable whose domain has a value, derived from its write sites: each value a write can write is a transition to it, from the value its path last established, by a test (a condition or a query filter) that leaves one value or by the activation's own earlier write of the variable. A test leaves a value when it compares the variable `eq` one value and is true, or `ne` one value and is false; `in` true and `not-in` false leave their values, one transition from each. When the paths to the write establish different values, there is one transition from each; when some path establishes none, the transition is from any value. A write with no `values` is one transition to an unknown value. A transition from any value is an exit of every state, and the atomicity and machine checks of [8.2](#82-static-checks) count it so. A transition from a value to that same value, as a write in a loop gets when an earlier turn wrote it (`requeue_stuck`'s `PENDING` to `PENDING`), is neither an exit nor a way in of its state, since the row stays where it is; the atomicity check still counts it, so a move that read that value can race with it (Proposed, pending the owner's yes (milestone 3 step 1)). An insert is the transition from no row to the value its `insert` gives the field, or to an unknown value when it gives none ([6.5](#65-facts)), as verifiers of database programs give each record an `alive` field that an insert sets |
| **move** | a group of nodes that makes one change to shared state, with a verdict and its evidence ([8.1](#81-moves-and-verdicts)) |

The derived machine states what the code *relies on*, not what it enforces. The worker tests for `PENDING` and then writes `RUNNING`: the transition is `PENDING → RUNNING`. When a second activation writes `RUNNING` over `RUNNING`, that write is illegal, and that is the race. An unknown value is no state: the machine check does not count it.

### 8.1 Moves and verdicts

A **move** closes at a write to shared state, at a **closing node**: a flush that inserts, or that has a pending write to a store on some path to it since the last flush, or a write to a store that is not pending. Its nodes are the closing node and every node on a path to it that starts after the previous closing node, or at the start, and passes no other closing node, so a node may lie in two moves. Two consecutive closing nodes are one move, closing at the later, when on every path between them lie only writes to the same store (the `write-run` rule, measured on rq and report-jobs, F-L2, F-L8). A move *reads* when it holds a read of a store it writes, or a condition that compares a field of one. Each move gets a verdict from its own reads and writes and the pack's rules, by Lipton's reduction:

| Verdict | Condition |
|---|---|
| **atomic** | it reads nothing it writes: its write can be placed in one block that nothing else can enter |
| **guarded** | it reads, and its evidence guards it: the write is conditional on what was read, inside the store: `UPDATE … WHERE status = 'PENDING'`, a lock, a sufficient transaction, a unique field |
| **non-atomic** | it reads, decides in the program, then writes with nothing in the store to stop another activation |

**When a transaction is sufficient** (owner choice, 2026-12-07). A move is never atomic or guarded only because it runs in a transaction: what a transaction prevents depends on the isolation level, which verifiers of database programs take as a parameter of the analysis ([plan, D4](plans/milestone-3-mechanical-model.md#3-decisions)). The level is a `setting` fact ([6.5](#65-facts)), else the default of the database the stack names.

| Evidence | Verdict |
|---|---|
| a transaction under READ COMMITTED | none of its own: both activations read, and the second write goes through once the first commits |
| a transaction under REPEATABLE READ or SERIALIZABLE | **guarded**, for a move on one row; the second writer gets a serialization error, an outcome the composition check then asks the caller to handle |
| an explicit guard: `with_for_update()`, a conditional update (`UPDATE … WHERE status = 'PENDING'`), a version column (`version_id_col`) | **guarded** at every level |

How READ COMMITTED re-checks a row a conditional update waited for is the database pack's own lower level, with the interpreter in milestone 5 (F-Z4).

**The evidence of a move** (Proposed, pending the owner's yes (milestone 3 step 1)) is a closed list, and a move lists every piece that applies:

| Evidence | Fields | Comes from | Guards |
|---|---|---|---|
| `isolation` | `level`; `from`, `{"setting": <setting>}` or `{"default": <the database's rule>}`; `raises`, at `repeatable-read` and `serializable` | the transaction the move runs in; every move has it | at `repeatable-read` or `serializable`, a move whose reads all have `rows` `one` |
| `lock` | `node` | a read in the move with `lock`, of a store the move writes | always |
| `conditional` | `node` | a write whose `filters` compare a field the move read | always |
| `version` | `field`; `raises` | the store's `version` | always |
| `unique` | `fields`: the store's unique fields that a read in the move filters by `eq`; `raises` | an insert into a store with `unique` fields, when a read in the move filters by one of them | always: the store refuses a second row with one value, and the second insert fails |

The level comes from the `setting` whose rule `means` `isolation`, else from the database's rule ([6.6](#66-packs)). Levels are a closed list: `read-uncommitted`, `read-committed`, `repeatable-read`, `serializable` and `autocommit`. A setting's value, without its quotes, in capitals and with `_` read as a space, must be one of `READ UNCOMMITTED`, `READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE` and `AUTOCOMMIT`; any other is the error `isolation-unknown` where an entry point reaches the setting's site, and elsewhere, as in a development script, the warning `isolation-unknown-unreached`, as a missing module is ([6.4](#64-gaps-and-the-gate)); each names the value and the levels known and asks for a literal one, and the name of the warning is provisional. A level set in more than one place is no `setting` fact, as no fact found twice is, and the unit takes the database's default level; that is the warning `isolation-repeated`, which names each place, says that stage 3 takes the database's default and asks for one place; its name is provisional too. A level set by `execution_options` on a connection or a session applies where that connection or session is used, not to the whole unit; until the moves are built, which decides how a move takes such a level, it counts as a setting of the unit, as `create_engine`'s does (Proposed). `read-uncommitted` and `autocommit` guard nothing, as `read-committed` does not. A level's `raises` is what its setting's rule `raises`: the serialization error the second writer gets. Java's repository calls each run in a transaction of their own, so the claim's read and write are two transactions; how such a move takes its level is settled with Java's packs, after version one.

Moves are the first rung of the level ladder ([11](#11-stage-6-levels)), and they are also where concurrency bugs live. In report-jobs the claim in `generate_report` (read the row, test `PENDING`, write `RUNNING`) is one non-atomic move: no isolation level is set, so its transaction runs under READ COMMITTED. `create_report`'s lookup and insert is guarded by the unique `idempotency_key`, and the `IntegrityError` the second insert gets is the composition check's. Whether the verdict is a good enough pointer for search has not been measured (experiment M1).

### 8.2 Static checks

**Codes and rules: Proposed, pending the owner's yes (milestone 3 step 1).**

| Check | Code | Rule | Finds in report-jobs |
|---|---|---|---|
| **Atomicity** | `move-race` | a `non-atomic` move that writes a state variable, when another activation can change the variable from a value the move's paths established, or from any value when some path established none: the variable's machine has a transition from such a value, or from any value, made in the behavior of a port whose trigger is not `command`, or of a command's port other than the move's own. Any port can be activated again while one of its activations runs, but a command, which a person runs once at a time; the channel's delivery rule from the pack (F-S13) refines this when stage 5 binds the channel | the duplicate claim (two activations of one task); `requeue_stuck` overwriting `DONE` |
| **Composition** | `outcome-unhandled` | every outcome a store gives from its state is handled where the move that causes it closes: for each `raises` in a move's evidence (a unique conflict, a serialization failure, a stale version), the closing node's edge for it does not leave the behavior. A failure of an outside system, such as a broker that is down, is a fault, which the interpreter injects in milestone 5; this check covers what two correct activations cause by themselves | the unique-constraint violation on a duplicate idempotency key, answered with a 500 |
| **Machine** | `state-stranded` | no state is **stranded**: a state with an exit, for which some **way in** (a transition to it) has no sure exit. A transition from a value to the same value is neither an exit nor a way in (Proposed). An exit is sure for a way in when its port's trigger is `request`, `command` or `schedule`; when a schedule's behavior starts its port's entry; when the way in's own behavior makes it later, on every path; or when the way in's behavior sends its port's message on every path, leaving the send by its normal edge. Paths start at the normal edges of the way in's closing node and end where the behavior is left | the `PENDING` row left when queueing fails (F-S7) |
| **Structural** | `reference-missing` | every reference names a record | — |
| **Anchor** | `anchor-broken` | every quote is found in its file | — |

A finding of the first three checks is a warning: a prediction, and its message says so ("prediction: …") until `mentalvm` confirms it with a witness, so a build that predicts findings succeeds. It is about the move, or for a stranded state the machine, one finding per move or per stranded state; its message names the variable, the values, what can come in between or the ways in with no sure exit, and a fix. `reference-missing` and `anchor-broken` are errors: a model that fails them is broken, not suspect. The first four findings are the acceptance facts of the compiler (F-S11): on report-jobs exactly two `move-race`, one `outcome-unhandled` and one `state-stranded`, as the [sample](plans/milestone-3-sample.md#7-the-four-findings) works through. Report-jobs' `FAILED` state, whose only exit is the `reportctl retry` command, is not stranded, and `retry`'s own move is no finding, since only a second run of the command could change `FAILED` under it.

### 8.3 Records

**Status: Proposed, pending the owner's yes (milestone 3 step 1).** Worked out on a hand-written [sample](plans/milestone-3-sample.md) of both references. IDs follow [7.2](#72-semantic-ids). A stage 3 record stores no `source`: each is derived by stage 3 from facts that carry theirs. Sets are sorted; a list whose order has meaning says so. A required port's `effects`, a machine's `transitions`, a behavior's `nodes` and `edges`, a move's `nodes` and `evidence`, and `unique`'s `fields` always have a member, and an empty one is rejected when read.

| Kind | ID | Fields |
|---|---|---|
| `entity` | `reports/worker`, `reports/db`: a service's kind, or `db` for the system of the stored classes | `kind`: `service`, with `unit`, the build unit it runs from; or `system`, an outside system that holds stores |
| `store` | `reports/db/store:report`: its class's name, with the module when two give one slug, and the unit's slug before them when two units give one | `stored`: the `stored` fact |
| `port` | `reports/worker/port:generate-report`: a provided port by its handler's name, the last part of it for a method (`createReport` of `ReportController.createReport`), a schedule's by its own; `reports/worker/port:store-report`: a required port by the kind and slug of what it touches (`store-`, `config-`, `entry-` or `named-`). Of two ports of one entity with one slug, a provided one adds its handler's module, as `app-api-create-report`; one that has no handler, as a schedule that starts another entry point, or whose slug is still taken, takes its entry's slug. A required port on a `named` literal that gives no slug, or the slug another literal of its entity gives, takes `named-` and the slug of its first effect, as `named-app-jobs-build-callee-send-0`: each effect touches one target, so no other port has it | `kind`: `provided`, with `entry`; or `required`, with `on` (`store`, a stage 3 store; `config`; `entry`; or `named`, as in an effect) and `effects` |
| `state_var` | `reports/db/store:report/var:status`: its field's name, or its field fact's slug when the name gives none | `field`: the `field` fact; `domain`: values, as a pending write writes them |
| `machine` | `…/var:status/machine:status`: its variable's name | `transitions`, each with `from`: `none` (no row), `any`, or a value; `to`: a value, left out when unknown; `by`: the write or insert effect. Sorted by `from` (`none`, then `any`, then values as a domain sorts them), then `to` (unknown first), then `by` |
| `predicate` | `reports/worker/pred:app-tasks-generate-report-condition-report-is-none`: its obligation's slug, or its read's slug and its filter's text; under the service of its handler | `from`: `{"obligation": …}`, or `{"filter": {"effect", "text"}}`. The state variable it compares is found from its fact's `compares`, and needs no field |
| `behavior` | `reports/worker/beh:generate-report`: its port's slug | `port`; `nodes`, a list in the order of the flow (its port's entry names the handler, and the handler its flow); `edges` |
| node, in a behavior | `…/beh:generate-report/n:callee-s-get`: its effect's, call site's or obligation's slug without its handler's slug; a schedule's send takes the slug of the entry it starts | `id`; `kind`: `read`, `write`, `flush`, `send`, `request`, `clock` or `random` (its effect's kind), `call`, or `condition`, `loop`, `handler` or `exit` (its obligation's kind); one of `effect`, `site`, `obligation` and `starts` (the entry a schedule's message starts); `decides`: predicates |
| edge, in a behavior | none | `from`, left out on the edge that enters; `to`, left out on an edge that leaves; `when`: `true` or `false` out of a condition, `iterate` or `done` out of a loop, `raise` for a `raise` whose exception no fact names, or `{"raises": <definition>}`, left out on an edge always taken. Sorted by `from`, `to`, then `when` in that order of its forms |
| `move` | `…/beh:generate-report/move:callee-s-commit-0`: its closing node's slug | `closes`: the closing node; `nodes`; `writes`: the state variables its writes and its insert give a value; `verdict`; `evidence` ([8.1](#81-moves-and-verdicts)) |

**A behavior from a flow.** Each step that is an effect, a call or an exit is a node, and so is each obligation of a test, a loop, a handler or a case. A node's edge goes to the next step that runs: after an arm of an `if`, the step after it; after a loop's body, back to the loop; from `break`, the step after its loop; from `continue`, its loop; from `return`, out. A condition has a `true` and a `false` edge, an `and` or an `or` goes on to its next operand only where the code does, and an `if` with no arms has both edges go to the next step. A loop has `iterate` into its `head` and `body`, and `done` to its `else` and on. An exception goes to the first handler of the innermost enclosing `try` body that takes it, else out of the behavior: an effect has an edge for each exception it `raises`; a call node, for each its callee lets out, found through the callee's flow and the calls in it; a `raise` exit an edge `raise` to each handler of each enclosing `try` body and one out; and a closing node, for each `raises` of its move's evidence. A handler takes an exception its `types` name, `Exception` or `BaseException`, or any when it has no types; shortcut: a handler of another base class takes nothing, until a project catches one. Shortcut: a `finally`'s steps stand once, after its `try`, until a project with an effect in one is measured. A behavior allows every path its handler has, and some it has not, such as the `done` edge of `while True`.

**Shortcut: a behavior is its handler's own flow.** A call of a repository function is one `call` node, with the exceptions its callee lets out; the callee's reads, writes and tests are in no behavior. So a read and a write in a called function give no move, the transition its write makes is made in no port's behavior and is counted by no check, and its effects give no required port. Report-jobs has no call of its own; in report-jobs-java the send of `ReportQueue.delay` is behind a call node in each of its four callers, so stage 3 sees none of them send. Upgrade when a project measured has a move, a transition or a send in a called function: then a call node opens into its callee's flow, once per call path.

**Anchors.** A `store` stands at its class's `class` line, a `state_var` at its field's assignment, a provided `port` at its entry's site, a `behavior` at its handler's `def` line or a schedule's write, a `predicate` at its obligation's or its read's lines, a `move` at its closing node's line, and the facts `stored` and `flow` at the `class` or `def` line, or a module's first line. An `entity`, a required `port` and a `machine` stand for no one place and have no anchor.

## 9. Stage 4: what the LLM adds

**Status: Decided** for the task protocol, ledger and cache; **Proposed** for the narrowed list of tasks.

### 9.1 Tasks

| Task | The LLM is given | It answers | Checked by |
|---|---|---|---|
| **vocabulary** | docs, identifiers, the schema, routes | **terms** with a sense, each anchored to code | the anchored symbol exists |
| **name** | a predicate, a state, an entity or a move, with its code and the glossary slice | a display name | the glossary term is used; the name's nouns match what the thing reads, writes or decides (**name truth**, F-L4) |
| **summarize** | one provided port: its full behavior, its obligations, pack summaries of what it calls | **input classes** and **summary cases**, each case a guarded path over existing predicates and nodes | coverage (every obligation appears), guard algebra (cases cover everything and do not overlap), **summary agreement** with the full graph |
| **group** | packages and call-graph clusters | names for components | every function stays in exactly one box |

What the LLM may not do: drop an obligation, declare a branch impossible, invent an ID or a predicate, write a lifecycle. A name is generated once and stored with its record, never regenerated on rebuild (F-L3).

A **compile unit** is one provided port. Units are compiled bottom-up along the call graph, so each summary builds on those beneath it.

### 9.2 Checks and repair

A failed check produces a **repair** task naming exactly what failed. After a fixed number of failed repairs the build fails. It never writes a model with the LLM parts missing.

### 9.3 LLM backends

Every LLM step is a **task** that `mentalc` writes and a backend answers. Prompts, answer shapes, checks, repairs and the cache stay in `mentalc`, so an answer is judged the same way whichever backend gave it. The build is a state machine with two operations, `next_task()` and `accept(task, answer)`; backends are synchronous.

| Backend | How it works | Use |
|---|---|---|
| **`agent`** (default) | the user's coding agent pulls work: `mentalc task next` returns a task, `mentalc task submit` returns the answer and gets a repair or the next task. Also offered as two fixed MCP tools. No session file: the state is the cache and the ledger | everyday local builds; needs no API key |
| **`api`** | `mentalc` calls an LLM API itself | automated builds |
| **`replay`** | answers come only from stored answers; a miss is an error | tests, CI, `--offline` |

`local` and `agent-cli` backends are Later. A missing or failing backend fails the build (P9).

### 9.4 Ledger and cache

- **The call ledger.** Every LLM call, repairs and failures included, appends one line to `calls.jsonl`: role, backend, the LLM and how its identity is known, the prompt template with version and hash, task and answer hashes, the records produced, checks, cost. Each LLM-written record points to its call.
- **The cache key is content:** the role, the template's hash, the answer schema's hash and the hashes of the exact input slices. The LLM's identity is never in the key. Only accepted answers are cached, checks re-run on every hit, and every miss is explained.
- After a code change only units whose inputs changed are recompiled.

## 10. Stage 5: link, load, close

**Status: Decided.**

### 10.1 Link

Link joins each required port to the provided port it reaches. Most links are exact key matches: a task name, a URL path against a route. A link that is a guess is marked `heuristic`. Link also binds pack predicates from call sites and configuration: `max_retries=3` fixes when "retries exhausted" is true; `task_acks_late = True` on Redis makes delivery at-least-once (F-S13).

### 10.2 Load and close

- **Load** runs each entity as one **instance**, which takes the entity's ID; no instance records are written. How many activations of a port run at once is a bound of the search, not a fact about a deployment. A configuration read is a binding that a run chooses (`WEBHOOK_URL` set or unset); the branch stays in the model (F-S6).
- **Close** makes the model runnable alone. Every provided port open to the outside gets a **driver** that can send any input class. Every required port leading outside gets a **stub** that answers with any declared outcome. Users, operators and the clock become **actors**.

## 11. Stage 6: levels

**Status: Proposed.** The rules below were measured against three other ways of building the ladder on rq and report-jobs ([ladder strategies](research/multi-level-models/ladder-strategies.md), F-L1 to F-L11).

### 11.1 Two axes

- **Purpose:** why ↔ how. One step stands for several. This is what a **level** is.
- **Part:** whole ↔ part. One entity contains several. This is space zoom: system, service, component, function. It is not a level.

*System*, *services* and *components* describe the same kind of step with different boxes opened, so they are positions of space zoom. In a trial that used them as levels, only one of six adjacent pairs changed the grain by more than a factor of two.

### 11.2 Kinds of level and their closing rules

A **closing rule** says when one step of a level ends. It is stated over things the model already has, so steps are cut with no author.

| Kind | One step is | It closes when | Reader |
|---|---|---|---|
| **Outcome** | a subject's whole life | the subject reaches a terminal state | manager |
| **Goal** | one actor gets one thing done | the actor's request is answered and the subject is at rest | product, support |
| **Activation** | one entity handles one message | it must wait | developer |
| **Move** | one change to shared state | [8.1](#81-moves-and-verdicts) | developer on a concurrency problem |
| **Effect** | one read, write or send | the node fires | developer, coding agent |

Two more kinds, **stage** (a subject moves to its next stage) and **exchange** (one request between two parties with its answer), are candidates. They merged away on both measured subjects and are admitted only where the merge test keeps them.

- **Effect and move** are written in stage 3. **Activation** follows from behaviors. **Goal and outcome** need subjects, which are stores with a lifecycle machine, and the external ports that drivers call.
- **Merge test.** Two adjacent levels merge when about four in five upper steps have exactly one lower step (F-L6, F-L11).
- **Outcomes are object-centric:** a goal that changes two subjects is listed under both (F-L5).
- **Each level has a charter:** its readers, its question, what one step is, what it hides, and its why and how neighbours. The LLM writes the readers and the question; the rest is computed.

### 11.3 Step classes and the step map

Each cut is generalized to a **step class**, identified by code names: a move by its function and closing site, an activation by its port and case, a goal by its actor, external port and the change it makes, an outcome by its subject and terminal state. Each lower step class names the upper one it belongs to, or is marked **support** (nothing on the way to the outcome reads what it wrote). That is the **step map**, stored in the model, so any run can be shown at any level with no extra data (F-Z8).

Step classes are derived statically from behaviors and machines; `mentalc` does not run the model. Whether the static derivation matches cutting explored runs is experiment L7.

### 11.4 The LLM's part and the checks

The LLM names step classes ("claim the report") and writes one sentence beginning "so that". It never places a boundary.

| Check | Rule | Run by |
|---|---|---|
| **Coverage** | every lower step class is mapped or marked support | `mentalc` |
| **Barrier** | a name uses only its level's words: a goal never says "Redis" | `mentalc` |
| **Name truth** | a name's nouns match the step's footprint | `mentalc` |
| **Pair** | running the lower level and projecting upward gives exactly the upper steps the map names | `mentalvm check` |

A failed pair check where another activation got in between is a race reported at the level where the reader thinks: "a report is delivered at most once" fails at the goal level, and the cause is found by zooming down.

### 11.5 Upper state

**Status: Experiment (A1).** Version one takes a subject's upper state from its lifecycle state variable. That is known to be blind to races between redundant copies of one fact (F-A1, F-A2). The remedy measured on rq, **select-and-guard** (choose a few named observables, guard the rest with a mined representation invariant), needs runs of the lower level, so it belongs to `mentalvm` and is tried after milestone 5 ([abstraction function](research/abstraction-function/report.md)).

### 11.6 Below the code

**Status: Proposed.**

The levels of [11.2](#112-kinds-of-level-and-their-closing-rules) start at the effect and go up. Beneath an effect there are more levels, which the repository does not contain: `open(path).read()` is one effect in the model and, in the real system, a library call, system calls, page-cache lookups and disk reads that differ by operating system.

- **The bottom of the model is a choice.** The model stops where the evidence stops: at the API of a library, a runtime or an outside system. What lies beneath is an **assumed level**, described by a pack ([6.6](#66-packs)) and marked `assumed`. It is not discovered. The API already draws that line.
- **Discovery applies inside the project's own code,** where nobody drew the lines. That is what closing rules do.
- **One test says whether a level holds, at any height.** A step may stand for the steps beneath it when nothing those steps do can change what is seen at the step's own level. A page-cache miss changes how long a read takes, not the bytes it returns, so "read a file" holds. This is the same test that gives a move its verdict ([8.1](#81-moves-and-verdicts)).
- **Where the test fails, the level leaks, and the leak is a finding.** A crash between a write and its flush, a transaction under READ COMMITTED, a read of an attribute that expired on commit: each is a detail from beneath that changes what is seen above. A pack must state the leaks of the level it stands for, and the model must show them as steps.

## 12. `mentalvm`: running the model

**Status: Decided**, except the trace format.

### 12.1 Configuration and steps

```text
C = ⟨ E, S, L, Ch, A, T, φ, now ⟩
E instances · S state variables · L locks and transactions · Ch one channel per wire instance
A activations · T timers · φ predicate values assumed so far · now a logical time tag
```

Two functions define everything: `enabled(C)` lists every **choice**; `fire(C, choice)` returns the next configuration and one **step**. The semantics follows the P language (F-R5):

- sends are asynchronous; a delivered message starts an **activation**; an activation runs until it must wait;
- a message nothing handles is an error;
- every write is checked against the state variable's machine.

The interpreter runs the **full behaviors** of stage 3. Summaries are for reading.

### 12.2 The scheduler

All nondeterminism is resolved outside the step function and recorded as a **schedule**:

| Choice | Decides |
|---|---|
| `sched` | which activation moves next |
| `env` | what the outside does: a stub's answer, a duplicated or lost message, a timer |
| `data` | the value of an unbound predicate or input class |
| `pick` | one of several equal targets, such as which waiting activation receives a message |

A run is identified by **(model, binding, schedule, edits)**. Time conditions ("stuck for 15 minutes") are `env` choices; there is no clock (F-S5).

### 12.3 Strategies

| Strategy | Result |
|---|---|
| **Concrete** | one trace |
| **Bounded-exhaustive** | every outcome within stated **bounds**, a witness per violation, or an honest "none within these bounds" |
| **Replay** | a stored schedule on a changed model, with a verdict per choice: `matched`, `infeasible`, `diverged` |

Search is a depth-first search with an exact visited set and a preemption bound. There is no partial-order reduction in version one: an error in it would hide exactly what search exists to find. Witnesses are minimized. Symbolic and sampled runs are Later.

*On report-jobs,* with bounds of 1 request, 2 activations of a port at once, 1 duplicated delivery and 1 preemption, search must find the duplicate claim without being told where to look. After the fix, the stored schedule no longer reproduces it and a fresh search in the same bounds is clean. A replay alone does not verify a fix (F-S11).

### 12.4 How a run ends

A run ends normally when nothing is enabled and nothing waits. Otherwise it is stuck: a **model gap** (a message no case handles), a **deadlock**, an **illegal write**, a **zero-time cycle** or a **violated invariant**. Hitting any hard cap is reported as **bound exceeded**, never as "none within these bounds".

### 12.5 What a result may claim

Every result states its extent: the bounds it held within, and the assumptions it rests on (accepted gaps, pack rules). Mental never shows "holds" without its bounds. Proof for any size, proof mode and export to TLA+ are an experiment kept out of version one ([verification and proof](research/verification-and-proof/report.md)).

### 12.6 Files

A **run file** is small JSON: the model's hash, the binding, the bounds, the schedule and the result, all by full ID. The trace is recomputed from it. A **trace** is one step per line: its kind, activation, instance, node, the state it reads and writes as classes, the steps that caused it, and per upper level the step class it belongs to. Causes make the trace a partial order (F-Z7).

## 13. `mentaldbg` and the viewer

**Status: Decided** for the session and the terminal debugger; the viewer's form is open.

- **The session** is one loaded model with its runs, breakpoints and focus. The terminal, the coding agent (through MCP tools) and the viewer attach to the same session.
- **The terminal debugger** navigates the model by ID like a file system (`cd reports/worker`, `ls`, `show`), runs a scenario, breaks on a state condition, steps forwards and backwards, flips a choice, and shows the same run at another level. Every command also works one at a time with `--json`; every listing has a limit and a cursor.
- **A view shows a cut, not a level:** high everywhere, opened where something is wrong, with support steps folded behind a count. Nothing ever hides an error, an assumption or a non-atomic move.
- **The snapshot** is everything a viewer knows about one model, made by `mentaldbg`'s core ([specification](alpha/features/2026-11-29-model-viewer/specification.md)):
  - **One tree of nodes.** A record's node has the record's ID as its key. A derived node stands for what no record describes and says so; its key holds a `#`, which no ID can. Derived nodes are the system, a source file, a module of the repository, the standard library, and a target that a site names.
  - **Where nodes lie.** A build unit lies under the system; a pin and a file under their build unit; a site under the file its anchor names. An external target lies under its pin or under the standard library, and a repository target under its module.
  - **Edges** run from a site to the target it resolves to. An unresolved site has no edge and carries its reason.
  - **Each node carries** its fields, its anchor with a status ([7.3](#73-anchors)) and its diagnostics. A diagnostic that names no record goes to the file it names, else to the system.
  - **The text** of every anchored file is in the snapshot, so code shows with no further read.
  - **A model that does not read gives no snapshot:** a missing file, another format version, a line that is not canonical, or a record that needs one the model lacks stops it, with the file and the fix.
- **`mentaldbg serve`** hands one project's files to the viewer and builds no snapshot itself: the core does that in the browser, as it does for a folder dropped on the page.
  - It listens on 127.0.0.1 only, answers only requests whose `Host` is `127.0.0.1:<port>` or `localhost:<port>` and whose `Origin`, when there is one, is a page of its own, and answers only `GET`.
  - `/api/project` gives the files of `.mental/` the core reads and every file an anchor names, by path, with the project's absolute directory and a **revision**.
  - An anchored file is read only when its path is relative, holds only plain names and, links followed, lies inside the project; one that is absent, outside or not text is left out, so its anchors are broken.
  - `/api/revision` gives the revision alone: one line per served file with its length and modification time, so a rebuild and an edit of an anchored file both change it.
  - Every other path is a file of the built viewer, `/` being its `index.html`; a name that starts with a dot is never served.
  - With no `.mental/`, no viewer folder, or a port that is taken, it exits 2 and says what to run.
- **The viewer's trace half** is designed after the terminal debugger works, in its own study ([trace visualization](research/trace-visualization/report.md), [script rendering](research/script-rendering/report.md)). Its fixed requirements: zoom in space, time, message layers and data; values shown as classes; an example value always labelled as an example; a hypothetical record never shown as fact.

Products (Mental for Claude Code, Mental for Codex, Mental Desktop) are thin shells over the three tools and never contain their own compiler, interpreter or format.

## 14. Version one: scope and milestones

### 14.1 Scope

**Status: Decided.** Build the model from one repository.

| Area | Version one |
|---|---|
| Input | one repository, its working tree |
| Stack | Python: FastAPI, Celery, SQLAlchemy, boto3, click; Redis, Postgres; uv |
| First target | `examples/report-jobs` |
| Packs | generated by `mentalc` from hand-written declarations for the stack above |
| LLM backends | `agent`, `api`, `replay` |
| Interpreter | concrete runs, bounded-exhaustive search, replay |
| Debugger | the terminal debugger and MCP tools |

### 14.2 Milestones

**Status: Proposed.** Each milestone ends with something checkable on report-jobs, and each gets its own implementation plan in [`docs/plans/`](plans/) before it starts. The hand-written **reference model** of report-jobs, in `examples/report-jobs/model/`, grows with the milestones: each one writes by hand, before its code, the records of the kinds it is the first to produce, and its acceptance test compares the build against everything written so far.

| # | Milestone | Done when | LLM |
|---|---|---|---|
| 1 | **Resolve a simple project.** The workspace, IDs, diagnostics, canonical JSONL, the stage 1 readers; parse, list sites, resolve with ty, the resolution report | `mentalc build` on report-jobs writes one build unit with a pin for each package in `uv.lock` other than the project itself and, with no environment, reports that gap with its fix; with the environment, every site has the outcome the reference gives it and its write receivers resolve to `Report`; a missing module fails the build and names the fix ([plan](plans/milestone-1-build-model.md)). Done, 2026-11-23 | no |
| 2 | **Facts.** Packs for the first stack; obligations, effects, state variables, entry points; the gate | 6 entry points (2 routes, 2 tasks, 1 schedule, 1 command), 2 state variables, every branch listed, `WEBHOOK_URL` reported as an optional configuration read; the same facts written by hand for report-jobs-java ([plan](plans/milestone-2-facts.md)). Done, 2026-12-04 | no |
| 3 | **Mechanical model.** Stage 3 records, moves with verdicts, the static checks | the four findings of report-jobs are predicted, with no LLM and no interpreter ([plan](plans/milestone-3-mechanical-model.md)) | no |
| 4 | **LLM.** The task protocol, `agent`, `api` and `replay` backends, ledger, cache, the four tasks and their checks | every port has a named summary that passes coverage, guard algebra and summary agreement | yes |
| 5 | **Run.** Link, load, close; `mentalvm` with concrete runs, search, replay, the minimizer | search confirms the duplicate claim with a witness; after the fix a fresh search is clean | no |
| 6 | **Levels.** Step classes, the step map, names, charters, the pair check | the race is shown at the goal level as "delivered twice" and its cause at the move level | names |
| 7 | **Debugger.** Sessions, the terminal debugger, MCP tools | a person and an agent step the witness together | no |

The viewer's model half does not wait for these milestones: it shows the model as far as the milestones have built it, and a kind a milestone adds gets its mapping in the snapshot then ([specification](alpha/features/2026-11-29-model-viewer/specification.md); `mise run viewer`). Its trace half follows milestone 7.

### 14.3 What to measure along the way

Resolution outcomes per site kind and root causes per repository; LLM calls and tokens per port; how much LLM-written text changes when the same commit is built again; check pass rates per task; states per second in search.

## 15. Later, experiments and open questions

### 15.1 Later

| Topic | Outline |
|---|---|
| **Select-and-guard upper state** | observables chosen by a computed criterion and a mined representation invariant ([11.5](#115-upper-state)) |
| **Properties and proof** | property records, sound and unbounded verdicts, export to TLA+ |
| **What-if beyond edits** | variation points and experiment files that add hypothetical records ("put a load balancer in front of the API") |
| **Other ladder strategies** | `fixed`, `llm-ladder`, `documented`; project-specific levels; a pack's own levels below effect ([11.6](#116-below-the-code)) |
| **Full packs** | packs built by `mentalc` from a library's source code and documentation, replacing the hand-written declarations library by library; remote pack stores, signatures and packs for a range of versions ([6.6](#66-packs)) |
| **Build-tool models** | a model of each build tool written from its documentation and checked against the tool's own output |
| **Reading commits without a checkout; several repositories; sharing models; a pack registry** | — |
| **Deployment** | artifacts, launches, configuration inputs and replica counts, read from Dockerfiles and compose files; the chain from source to running process, checked against a deployed artifact's digest; a space of alternative deployments |
| **Observed traces** | aligning logs and tracing data with model steps |
| **The viewer's trace half; the desktop product; more languages** | The model half is built ([13](#13-mentaldbg-and-the-viewer)). On a generated model of 5,000 sites its first picture takes 0.7 s, but the whole picture waits 3.8 s on a first visit for a 546-box container's layout; a reload uses the kept layout ([measured](alpha/features/2026-11-29-model-viewer/research.md#6-measured)). Java's sites are decided ([6.7](#67-java-sites)) and [`examples/report-jobs-java`](../examples/report-jobs-java/) has its reference and its checker is chosen, a thin tool on javac; its build model is open |

### 15.2 Experiments

| # | Question | Done when | Needs |
|---|---|---|---|
| **R1** | Are the checkers' answers right? | on the five projects of the type-checker experiment, resolved call sites are compared with call edges recorded while the projects' tests run; counted: wrong targets and missed edges per tool | a recording harness; no Mental code |
| **R2** | Is a second checker worth it? | Pyrefly's export added to ty's answers on the same projects: sites gained, disagreements, and what `Never` costs | milestone 1 |
| **R3** | Is the gate too strict? | on the five projects: root causes per repository, and how many acceptances a first successful build needs. Started on rq and full-stack-fastapi-template ([findings, section G](findings.md#g-the-gate-on-outside-projects)); open: Mealie and Redash, measured once the build fixes of F-B9 are in ([milestone 3's step 0](plans/milestone-3-mechanical-model.md#8-steps)), and only then `mentalc.toml` and acceptances | milestone 2 |
| **R4** | Can a SCIP index be the checker for a language after Python? | scip-python's and Pyrefly's indexes paired with ty's answers on the five projects, and scip-java's index with a walker's sites on three Java projects; counted per site kind: sites answered, disagreements, what seeded gaps leave, and the escapes that need a type; then index only, a thin tool on the compiler, or both, is chosen ([plan](research/scip-indexers/plan.md)). Done, 2026-11-26 ([report](research/scip-indexers/report.md)). Python keeps ty, and Pyrefly's index is evidence for R2 (F-I1). For Java, an index alone leaves no reasons and no argument types, and no answers at all once the build fails (F-I2, F-I5, F-I6). A thin tool on javac answers those and agrees with the index elsewhere, so the measures point to that tool alone (F-I7, F-I8). Decided 2026-12-07: the thin tool on javac | milestone 1; a JDK, Maven, Gradle |
| **B1** | Does the build model set the checker up correctly? | checkers set up from the build model give the same results as the hand setup of the type-checker experiment. Done, 2026-11-23: yes, on all five projects; no difference comes from the setup (F-B7) | milestone 1 |
| **M1** | Does a move's verdict point search to the races? | on report-jobs and rq, every confirmed race lies in a non-atomic move; counted: non-atomic moves that are not races | milestone 5 |
| **L7** | Do statically derived step classes match cutting explored runs? | both give the same classes on report-jobs and rq | milestone 6 |
| **A1** | Is lifecycle state enough as upper state? | pair-check recall on report-jobs and rq against select-and-guard | milestone 6 |

### 15.3 Open questions

- What the build model should say about build steps that are code (`setup.py`, build scripts).
- Whether the default component split matches how developers see their project.
- How precisely a field can be followed through serialization, and what is shown when the trail is lost.
- Database isolation below the verdicts of [8.1](#81-moves-and-verdicts): how READ COMMITTED re-checks a row and what a snapshot sees belong to the Postgres pack's own lower level, with milestone 5 (F-Z4). Which level makes a transaction sufficient is decided (2026-12-07).
- The viewer's UI, accessibility, performance and auth are not settled; each is a session of its own ([alpha specification](alpha/specification.md#not-settled-yet)).
- What the viewer looks like.
- Whether the result is easier for a person. Every reader measured so far was an LLM.
