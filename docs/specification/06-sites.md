# 6. Stage 2: from code to facts

**Status: Proposed.** **Experiment:** which checker, and how right it is (R1, R2 in [15.2](15-later.md#152-experiments)).

Stage 2 runs once per build unit, with the roots, Python version and environment that stage 1 gave it.

## 6.1 Parse and list sites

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

## 6.2 Resolve with a type checker

Mental does not write its own resolver. Measured on five projects, two existing checkers resolve about nine in ten sites and agree on 99.7% of the sites both answer ([type checkers as libraries](../research/type-checkers-as-libraries/report.md)):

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
| callee, and a decorator that is a call | what runs: the definition of each signature ty matches the call with, so a call through a variable names the `__call__` it runs; when the callee is a class, the class itself, not its `__init__`; when ty declares the callee but gives it no type, or `Never`, the site is `no_type` or `unreachable`. A call with no matched definition falls back to the declaration. A subscripted callee is asked at what is subscripted: a subscripted class, as `HttpRepo[A, B](../…)`, is a call of that class, and any other subscript, as `handlers[0]()`, is `dynamic` (F-B9) | `Session()` → `sqlalchemy.orm.session.sessionmaker.__call__`; `s.commit()` → `sqlalchemy.orm.session.Session.commit` |
| import, base class, handler type, escape, a decorator that is not a call | the declaration of the last name written | `except ClientError` → `botocore.exceptions.ClientError` |
| write receiver | the class of the object written to; an object with no type is `no_type`. `self` and `cls` stand for the class of the method that holds the site, and so does a call of `cls` (F-B2) | `report.status = …` → `app.models.Report` |

A definition is named by its module and its qualified name in the module, both as ty finds them, but for a file that is no module, below; ty also says whether the module lies in a root, the standard library or `site-packages`. The package of a definition in `site-packages` is the pin whose installed `RECORD` lists its file, except for a stub: ty prefers a `.pyi` file, and `types-redis` or `redis-stubs` installs stubs of another package's modules, so a `.pyi` file belongs to the pin that installs the module it describes. For `redis/client.pyi` that is the pin whose `RECORD` lists `redis/client.py`, a compiled `redis/client.<tag>.so` or `.pyd`, or else the `__init__.py` of the nearest package above it; a `-stubs` folder names its package without the suffix. With no such pin, the stub pin stays (F-B6, owner choice 2026-11-23). A path dependency installed editable lies on none of the three, so its targets are `not_found` until a later milestone maps it to its pin. Targets with the same module and name are one target, as the overloads of one function are, or a name one module defines on both sides of `if TYPE_CHECKING:`, as pydantic defines `EmailStr` (F-G5); it is a `def` or `class` when any of its definitions is. Different targets make the site `ambiguous`, with one exception that is decided and built when a project meets it (owner choice, 2026-12-07): when the definitions lie in different modules and one stands under `if TYPE_CHECKING:`, the target is the one that runs, the `else` side. A type checker takes the checked side, since types are its job; a pack describes what the installed code does when it runs. The repository's own files reach ty as `mentalc` read them, so the walk and the checker see the same text.

**A file that is no module** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](../plans/milestone-3-mechanical-model.md#8-steps)). A file under a root whose path gives no module name, because a folder or the file's stem is no identifier or is a keyword, as with a folder `code-generation` or an alembic migration `2022-02-21-19.56.24_initial_tables.py`, is named by its path under the root with `/` between folders and its `.py` kept, such as `mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py`. A `/` cannot stand in a module name, so the name is never taken for one, and no import can use it; the one exception is a file directly under its root whose stem is identifiers joined by dots, as `gen.code.py`, whose name has no `/` and is the module name of `gen/code/py.py`. Whether such a name starts with `./` is the owner's open question. Pyright keeps such a file's dotted path, which cannot be told from a module's; PyCharm and ty give it no name ([survey](../research/build-gaps-prior-art/report.md#1-files-that-are-no-module)). Its sites' scope and the targets in it take that name, and their slugs are made from it with the `.py` kept: `code-generation/gen.py` gives `code-generation-gen-py-…`, unlike the module `code_generation.gen`; a slug that still runs into another's, as the module `code_generation.gen.py`'s does, is counted in its group ([6.1](#61-parse-and-list-sites)). An absolute import ty finds in the folders above the importing file, as `from utils import log` in a script whose folder holds `utils`, names the file by that path too. A file whose path is a module name but which ty gives none, as `shadow.py` beside a package `shadow/`, which Python never imports, keeps its targets `not_found`. A relative import in such a file stays `missing_module`, as ty needs the importing file's module name; that is ty's gap, reported upstream.

## 6.3 Outcomes

Every site gets exactly one outcome, whichever tool produced it, and the record says which tool and version answered.

| Outcome | Means |
|---|---|
| `Resolved(id)` | the target is a definition in the repository |
| `External(symbol)` | the target is outside the repository and has an identity: the package, a pin or the standard library, and the module and qualified name where the checker found the definition, such as `sqlalchemy.orm.session` and `Session.commit` in the pin `sqlalchemy` (owner choice, 2026-11-20). Whether Mental knows what it *does* is a separate question, answered by packs |
| `Unresolved(reason)` | the tool cannot say. `Unknown`, `Any` and `Never` from the checker are unresolved, never dropped |

Reasons form a short closed list: `missing_module` (an import's module is neither under a root nor in the environment), `no_type` (an unannotated parameter, an untyped container element: ty's `Unknown` or `Any`), `not_found` (nothing defines the name, or its definition lies in no root, the standard library or a pinned package), `ambiguous`, `dynamic` (a wildcard import, a callee with no name such as `handlers[0]()`), `unreachable` (the checker answered `Never`). An unresolved site whose only problem is an earlier one will name it as its cause, and reports count root causes, not sites; milestone 1 does not fill the cause in yet, since finding it means tracing values.

A `site` record has an `id`, a `kind` (`import`, `decorator`, `callee`, `base-class`, `write-receiver`, `escape` or `handler-type`), an `outcome` and the `checker` (name and version) that answered. The outcome is `resolved` with a definition (module and qualified name, the name left out for a whole module), `external` with a package (`{"pin": <pin ID>}` or `"stdlib"`), module and qualified name, or `unresolved` with a reason. The checker is `{"name": "ty", "version": "0.0.105"}`.

Candidates found by name are never edges: name matching links unrelated definitions (F-U6).

## 6.4 Gaps and the gate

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

**A missing module fails where it is reached** (F-B9, owner choice 2026-12-07; built in [milestone 3's step 0](../plans/milestone-3-mechanical-model.md#8-steps)). `module-missing` is an error only for an import that counts as a gap counts: one an entry point reaches. Elsewhere, as in a development script, it is the warning `module-missing-unreached`, which says that no entry point reaches the import and gives the same fix; the name is provisional. A guarded import stays `module-optional` wherever it is. PyCharm, Pyright and ty fail on none of these files; failing the build was Mental's own choice, and it follows the rule of every other gap (F-B5).

**Warnings keep to reached code** (F-G6, owner choice 2026-12-07; built in [milestone 3's step 0](../plans/milestone-3-mechanical-model.md#8-steps)). Facts are written for the whole unit, tests included, as CodeQL extracts tests too and scopes only what it shows; a warning about a fact, such as `config-optional`, is given only where an entry point reaches the code: for a configuration value, where it reaches one of its reads. Only those `config` records become configuration inputs of the model, once milestone 5 builds the inputs; until then `config.jsonl` holds every read of the unit.

**The gate of milestone 2.** A gap is a site no fact closes that is unresolved, or that goes into a package with no declaration; an import of a missing module is no gap but gives the diagnostic above, as the gate finds what reaches it, and a site that goes through the name such an import binds follows it and is no gap of its own. What an entry point reaches is its handler (a schedule's, the task it starts), the functions along call edges from it, a call of a class reaching the class's `__init__`, their modules and every module those import, and in turn what the code at module or class level of those modules calls when it is loaded. A gap counts when it lies in a reached function, at module or class level of a reached module, or is a decorator, base class or escape in one. The root cause of a gap into a package with no declaration is the package, one `pack-missing` each; that of an unresolved site is the binding it goes through, as the type checker finds its definition (the parameter in `thing.go()`), with the reason, one `site-unresolved` for all its sites, or the site alone when it has none. Each names its sites, the entry points it can affect, which stand for ports until stage 3 builds them, and the fix. They are printed largest effect first, most sites and then most entry points, while `diagnostics.jsonl` keeps every diagnostic sorted. On report-jobs the gate finds no counting gap; with Celery's declaration left out it finds one `pack-missing` for `celery`, which three entry points can reach. Under the agent backend the agent sees the same text, can supply the input with its own tools, and builds again.

The detail is in [resolution](../resolution.md): package classes and pins, how gaps are grouped under root causes, the form of an acceptance, the resolution report and the trust rule. Whether this policy is too strict for real repositories is experiment R3. Neither checker resolves Celery's `.delay` or boto3 clients, so on the first stack those sites are closed by packs.

Part of the [specification](../specification.md).
