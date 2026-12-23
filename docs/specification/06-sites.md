# 6. Stage 2: from code to facts

**Status: Built**, with ty, except acceptances (6.4). **Experiment:** how right the checker is, and Pyrefly as a second source (RS1, RS2 in [15.2](15-later.md#152-experiments)).

Stage 2 runs once per build unit, with the roots, Python version and environment that stage 1 gave it.

## 6.1 Parse and list sites

`mentalc` parses every `.py` file under the build unit's roots itself, with ruff's parser pinned to an exact version. It skips `__pycache__` and every file or folder whose name starts with `.`, such as `.venv`, which Python does not import either. A symbolic link to a folder, or one whose name ends in `.py`, is a tool failure that names the link, since following it could read files outside the project or read them twice. Any other link, broken ones included, is ignored. A type checker answers only "what does this point to"; control flow, obligations and effects come from Mental's own walk of the syntax tree.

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

- **import**: one site per name an import binds, so `from fastapi import FastAPI, Header` is two.
- **decorator**: one site per decorator. A decorator that is a call, such as `@app.post("/reports")`, is this one site and not also a callee.
- **callee**: every other call.
- **base class**: each positional base of a class. A keyword such as `metaclass=` is not a base.
- **write receiver**: every attribute assigned to, by `=`, an augmented or annotated assignment, a `for` or `with … as` target, or unpacking. An item assignment (`d[k] = v`) and `del` are not write sites.
- **handler type**: each type an `except` or `except*` clause names, one per element of a tuple. A bare `except:` names none.

Resolution finds the seventh kind, escapes. A name or attribute handed to a call, as a positional or keyword argument, is an escape when the callee does not resolve into the repository and the checker either declares the value as a repository `def` or `class`, or gives it no declaration and an unknown or callable type. A value with no declaration whose type is known and not callable is no escape: `logging.getLogger(__name__)` hands over a `str` (F-B5, owner choice 2026-11-23). In report-jobs, `s.query(Report)` and `Enum(ReportStatus)` are escapes. A lambda handed to a call is not found yet.

A site is identified by three names: the qualified name of its enclosing scope, its kind, and the name it refers to, as written.

- The scope is a function, a class body, or the module for code at the top of a file. A site in the header of a `def` or `class` (a decorator, a base, a default, an annotation) belongs to that def or class. A lambda or comprehension is not a scope of its own.
- The name keeps names and attributes as written, writes a call as `()` and a subscript as `[]` after what they apply to, and writes nothing for any other expression: `s.query(Order).filter(…)` names `s.query().filter`, and `", ".join(rows)` names `.join`.

The site's slug is made from the three together. To count repeats, sites are grouped across the whole build unit by their slug with any trailing all-digit segments removed. So `s.commit()` and `s.commit_0()` fall in one group, as do two sites whose scope, kind and name happen to run together into one slug. Each site in a group of two or more gets its order in the group, by file and then by position, counted from 0, appended to its slug. `generate_report` in report-jobs calls `s.commit()` three times, and those sites end in `-0`, `-1` and `-2`. Removing the digits before grouping keeps a counter from ever matching a name that already ends in digits.

A line number is never part of the ID. A change outside the scope changes no ID, unless it adds or removes a site whose slug, without its trailing digit segments, equals that of a site in the scope. Moving a line inside the scope changes no ID, unless the line holds a site in a group of two or more.

## 6.2 Resolve with a type checker

Mental has no resolver of its own. Measured on five projects, two existing checkers resolve about nine in ten sites and agree on 99.7% of the sites both answer ([research](../findings.md#r-research)):

| | ty 0.0.105, as a Rust library | Pyrefly 1.4.1, through its Pysa export |
|---|---|---|
| calls resolved | 88.5% | 91.6% |
| read receivers resolved | 85.8% | 90.9% |
| write receivers resolved | 94.6% | 95.6% |
| how it runs | in process, on ruff's own syntax tree | a separate program and an undocumented file format |
| known danger | no return-type inference; an unstable 0.0.x API | types a receiver `Never` after a legacy SQLAlchemy `Column` test and drops the writes that follow (every `report.status = …` in report-jobs) |

**ty, in process.** `mentalc build` reproduces the ty column on rq, full-stack-fastapi-template, Mealie and Redash, with ty set up from the build model alone (F-B1, F-B7). ty needs nothing installed, shares the site walk's syntax tree so no positions need matching, reads the environment as files, and gets report-jobs' write sites right. Its crates are pinned to one commit and confined to one crate, as ruff's are. What they pull in (salsa, rayon, rand; 242 crates at ty 0.0.105) is accepted there and nowhere else. Pyrefly's export is the second source under test (RS2); its extra three points come from return-type inference.

What ty is asked depends on the site's kind:

| Kind | Asked | `generate_report` in report-jobs |
|---|---|---|
| callee, and a decorator that is a call | what runs: the definition of each signature ty matches the call with. A call through a variable names the `__call__` it runs, and a call of a class names the class, not its `__init__`. With no matched definition, the declaration. A callee ty declares but gives no type is `no_type`, and one it types `Never` is `unreachable`. A subscripted callee is asked at what is subscripted: `HttpRepo[A, B](…)` is a call of that class, and any other subscript, as `handlers[0]()`, is `dynamic` (F-B9) | `Session()` → `sqlalchemy.orm.session.sessionmaker.__call__`; `s.commit()` → `sqlalchemy.orm.session.Session.commit` |
| import, base class, handler type, escape, a decorator that is not a call | the declaration of the last name written | `except ClientError` → `botocore.exceptions.ClientError` |
| write receiver | the class of the object written to; an object with no type is `no_type`. `self` and `cls` stand for the class of the method that holds the site, and so does a call of `cls` (F-B2) | `report.status = …` → `app.models.Report` |

A definition is named by its module and its qualified name there, as ty finds them (a file that is no module is named as below). ty also says whether the module lies in a root, the standard library or `site-packages`.

The package of a definition in `site-packages` is the pin whose installed `RECORD` lists its file. Stubs are the exception. ty prefers a `.pyi` file, and `types-redis` or `redis-stubs` installs stubs of another package's modules, so a `.pyi` file belongs to the pin that installs the module it describes. For `redis/client.pyi` that is the pin whose `RECORD` lists `redis/client.py`, a compiled `redis/client.<tag>.so` or `.pyd`, or else the `__init__.py` of the nearest package above it. A `-stubs` folder names its package without the suffix. With no such pin, the stub pin stays (F-B6, owner choice 2026-11-23). A path dependency installed editable lies in none of the three places, and is not mapped to its pin yet, so its targets are `not_found`.

Targets with the same module and name are one target, such as the overloads of one function, or a name one module defines on both sides of `if TYPE_CHECKING:`, as pydantic defines `EmailStr` (F-G5). It is a `def` or `class` when any of its definitions is. Different targets make the site `ambiguous`, with one exception, decided and to be built when a project meets it (owner choice, 2026-12-07): when the definitions lie in different modules and one stands under `if TYPE_CHECKING:`, the target is the `else` side, the one that runs. A type checker takes the checked side because types are its job; a pack describes what the installed code does when it runs.

The repository's own files reach ty as `mentalc` read them, so the walk and the checker see the same text.

**A file that is no module** (F-B9, owner choice 2026-12-07). A file under a root has no module name when a folder or the file's stem is not an identifier or is a keyword, as with a folder `code-generation` or an alembic migration `2022-02-21-19.56.24_initial_tables.py`. It is named by its path under the root, with `/` between folders, its `.py` kept and no leading `./` (owner choice, 2026-12-08): `mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py`. A module name cannot hold a `/`, so the name is never taken for one, and no import can use it. The one exception is a file directly under its root whose stem is identifiers joined by dots: the name of `gen.code.py` has no `/` and is the module name of `gen/code/py.py`. Pyright keeps such a file's dotted path, which cannot be told from a module's; PyCharm and ty give it no name.

The file's sites' scope and the targets in it take that name, and their slugs keep the `.py`: `code-generation/gen.py` gives `code-generation-gen-py-…`, unlike the module `code_generation.gen`. A slug that still runs into another's, as the module `code_generation.gen.py`'s does, is counted in its group ([6.1](#61-parse-and-list-sites)). Three related cases:

- An absolute import ty finds in the folders above the importing file, as `from utils import log` in a script whose folder holds `utils`, also names the file by its path.
- A file whose path is a module name but which ty gives none, as `shadow.py` beside a package `shadow/` (Python never imports it), keeps its targets `not_found`.
- A relative import in such a file stays `missing_module`, since ty needs the importing file's module name. That is ty's gap, open upstream as [astral-sh/ty#839](https://github.com/astral-sh/ty/issues/839), where Mental has posted nothing (owner choice, 2026-12-09).

## 6.3 Outcomes

Every site gets exactly one outcome, and the record says which tool and version answered.

| Outcome | Means |
|---|---|
| `Resolved(id)` | the target is a definition in the repository |
| `External(symbol)` | the target is outside the repository and has an identity: the package (a pin or the standard library), and the module and qualified name where the checker found the definition, such as `sqlalchemy.orm.session` and `Session.commit` in the pin `sqlalchemy` (owner choice, 2026-11-20). Packs answer the separate question of whether Mental knows what it *does* |
| `Unresolved(reason)` | the tool cannot say. `Unknown`, `Any` and `Never` from the checker are unresolved, never dropped |

Reasons form a short closed list:

- `missing_module`: an import's module is neither under a root nor in the environment.
- `no_type`: an unannotated parameter or an untyped container element, ty's `Unknown` or `Any`.
- `not_found`: nothing defines the name, or its definition lies in no root, the standard library or a pinned package.
- `ambiguous`: the site has different targets (6.2).
- `dynamic`: a wildcard import, or a callee with no name such as `handlers[0]()`.
- `unreachable`: the checker answered `Never`.

A site record names no cause. Diagnostics count root causes instead of sites: the gate groups unresolved sites by the binding they go through (6.4).

A `site` record has an `id`, a `kind` (`import`, `decorator`, `callee`, `base-class`, `write-receiver`, `escape` or `handler-type`), an `outcome`, the `checker` (name and version) that answered, and `source`. The outcome is `resolved` with a definition (module and qualified name, the name left out for a whole module), `external` with a package (`{"pin": <pin ID>}` or `"stdlib"`), module and qualified name, or `unresolved` with a reason. The checker is `{"name": "ty", "version": "0.0.105"}`.

Candidates found by name are never edges: name matching links unrelated definitions (F-U6).

## 6.4 Gaps and the gate

A **gap** is something unknown that could change the model: an unresolved site, an external call into a package with no pack, or a missing input from stage 1.

A gap **counts** when it can reach the model (F-B5, owner choice 2026-11-23):

- it lies in code reachable from an entry point along resolved calls, or
- it is a decorator, base class or escape in a module that holds such code or is imported by one, directly or indirectly, whether or not a call reaches the site. These kinds create entry points and stores themselves.

A gap in code no entry point reaches, such as tests and scripts, stays in `site.jsonl` and raises nothing.

**The gate** runs after stage 2 and before any LLM call:

1. A missing input fails the build.
2. A counting gap fails the build.
3. The resolution rate is reported, in `resolution.json` and the last line `mentalc build` prints ([7.5](07-model.md#75-storage)), and never gates: one unresolved decorator matters more than a hundred unresolved calls in a script (F-U5).

No gap can be accepted yet: there is no `mentalc.toml`. Acceptances come with experiment RS3, which measures what real projects need (owner choice, 2026-11-29). An acceptance would let a counting gap enter the model as a visible **assumption** that every result resting on it names, and an acceptance that matches nothing would fail the build.

**A guarded import** of a missing module sits in a `try` whose handler names `ImportError` or `ModuleNotFoundError`, alone or in a tuple. The lock leaves the module out, so the handler's fallback runs. The import keeps `unresolved: missing_module` but gives the warning `module-optional` in place of an error. The guard covers the `try` body and the class bodies in it. It does not cover a `def` there, which runs later, nor the handlers, `else` or `finally`. A bare `except:` or `except Exception:` is no guard (F-B4, owner choice 2026-11-23).

**A unit with no entry point fails** (F-G2, owner choice 2026-12-07). A build unit with sites and no entry point reaches nothing, so none of its gaps count and a passing build would have checked nothing. It gets the error `entry-missing`, which replaces every other root cause of the unit. The error names the packages the unit reaches whose declarations have slots that matched no site, since a missing slot is the usual cause, as `APIRouter` was for full-stack-fastapi-template. A unit with no site has no code to enter and gets no error. A library with no entry point of its own fails too, until acceptances (RS3) can name its entry points.

**An `unreachable` site counts** (F-G4, owner choice 2026-12-07). The type checker's `Never` rests on its narrowing, which assumes nothing changes a value out of the checker's sight. mypy and TypeScript assume the same and say so ([mypy 11969](https://github.com/python/mypy/issues/11969)), and Pyright reports code unreachable by types only on request ([reachability](https://github.com/microsoft/pyright/blob/main/docs/type-concepts-advanced.md)). In concurrent code the assumption is false where it matters: another activation, a thread or a signal handler changes the value. So the site is a gap. Its fix says the checker narrowed a type and may be wrong, and never says to remove the code. The branch and its obligation stay in the model. An annotation closes such a gap, or later an acceptance.

**A missing module fails where it is reached** (F-B9, owner choice 2026-12-07). `module-missing` is an error only for an import an entry point reaches, the same rule that makes a gap count. Elsewhere, as in a development script, it is the warning `module-missing-unreached`, which says no entry point reaches the import and gives the same fix. A guarded import stays `module-optional` wherever it is. PyCharm, Pyright and ty fail on none of these files; Mental follows its rule for every other gap (F-B5).

**Warnings keep to reached code** (F-G6, owner choice 2026-12-07). Facts are written for the whole unit, tests included, just as CodeQL extracts tests and scopes only what it shows. A warning about a fact, such as `config-optional`, is given only where an entry point reaches the code: for a configuration value, one of its reads. Only those `config` records are to become configuration inputs of the model. Inputs are not built, and `config.jsonl` holds every read of the unit.

**What the gate counts.** A gap is a site no fact closes that is unresolved, or that goes into a package with no declaration. An import of a missing module is no gap; it gives the diagnostic above once the gate finds what reaches it. A site that goes through the name such an import binds follows the import and is no gap of its own.

An entry point reaches:

- its handler, or for a schedule, the task it starts;
- the functions along call edges from it, with a call of a class reaching the class's `__init__`;
- their modules and every module those import;
- in turn, what the module-level and class-level code of those modules calls when it is loaded.

A gap counts when it lies in a reached function, at module or class level of a reached module, or is a decorator, base class or escape in one.

Each root cause gives one diagnostic:

- A gap into a package with no declaration: the package is the root cause, one `pack-missing` each.
- An unresolved site: the root cause is the binding it goes through, as the type checker finds its definition (the parameter in `thing.go()`), with the reason, one `site-unresolved` for all its sites. A site with no binding is its own root cause.

Each diagnostic names its sites, the entry points it can affect (they stand for ports until stage 3 builds them) and the fix. A failed gate prints them largest effect first, by most sites and then most entry points, while `diagnostics.jsonl` keeps every diagnostic sorted. On report-jobs the gate finds no counting gap. With Celery's declaration left out, it finds one `pack-missing` for `celery`, which three entry points can reach. Under the agent backend the agent sees the same text, can supply the input with its own tools, and builds again.

[Resolution](../resolution.md) holds the package classes, the trust rule and the proposed acceptances. Whether this policy is too strict for real repositories is experiment RS3. Neither checker resolves Celery's `.delay` or boto3 clients, so on the first stack packs close those sites.

Part of the [specification](../specification.md).
