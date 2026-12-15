# Mental: reference resolution and dependencies

**Status: Built** for one uv project: sites, outcomes, pins from `uv.lock`, package classes, the gate and `resolution.json`. Acceptances, `mentalc resolve`, the readers of other lockfiles and other ecosystems are Proposed or Later, as each section says.

This document gives the detail under [section 6 of the specification](specification/06-sites.md#6-stage-2-from-code-to-facts): what `mentalc` does when it cannot tell what a name in the code refers to. That can be an import that leads nowhere, a call on a value of unknown type, a library with no declaration, or a dependency with no exact version. A type checker resolves each site; this document covers the inputs it needs, what counts as a gap, when a build fails and how an accepted gap would enter the model.

Evidence is cited as **F-U numbers** ([findings, section U](findings.md#u-unresolved-references-and-dependencies)); the research behind them is summarised in [findings, section R](findings.md#r-research).

## 1. The problem

Almost every structural record of the model sits downstream of name resolution:

| Record | Exists only if |
|---|---|
| a provided port (entry point) | a decorator or registration call resolves to a pack slot |
| an effect | a call's receiver resolves to a type that a pack rule describes |
| a state variable's write site | an attribute write's receiver resolves to a stored class |
| a call edge | the callee resolves to a function in the repository |
| a store | a class's base resolves to a pack type |

When a lookup fails, nothing fails loudly: the port, effect or write site is absent, the model looks cleaner than the code, and a search reports "none within these bounds" about a system that is missing a writer. A missing write site hides exactly the races Mental exists to find.

What the evidence says:

- **Projects do not reliably build unattended.** Of 7,264 GitHub Java projects, 38% failed their default build in 2016 and 59% in a 2020 replication, dependency resolution the largest cause (F-U1). An extractor must not need a build.
- **A full build does not close the gap.** Static call graphs built with everything available recover 70% of real call edges in Python and miss about 12% of reachable methods in Java (F-U3).
- **The tools that need precision run the build tool,** behind a trust prompt (F-U18), and so execute code the repository controls (F-U14).
- **The tools that avoid the build mark the hole and carry on** (F-U6). Only CodeQL measures how much it failed to resolve, and it only warns (F-U5). No surveyed tool fails a build on it.
- **Library source is not needed to name a library reference.** CodeQL's Python analysis refers to library code by import path with declarative models, with minimal effect on results (F-U4).

So the question is not how to resolve everything, but how to make sure nothing unresolved is silent, the remedy is named, and the build executes nothing to get there.

## 2. Principles

- **Every reference site has exactly one outcome:** `Resolved`, `External` or `Unresolved` with a reason. Nothing is dropped.
- **No gap is silent.** Every unresolved site that could hide a port, an effect, a write site or a call edge is reported as a gap, or lies in code no entry point reaches unless a reported gap intervenes. A model is complete when every reference is accounted for, not when every reference resolved.
- **`mentalc` executes nothing the repository controls** ([section 9](#9-execution-and-trust)).
- **Evidence has a rank.** A committed file outranks what is installed, which outranks a default. `mentalc` never fills a hole with the most likely answer.
- **Report root causes, not sites.** Three hundred unresolved calls into one package are one problem with one fix.
- **A gap is an input problem first.** The first answer is a missing input someone can supply: a lockfile, an environment, a declaration, an annotation.
- **The LLM never dismisses a gap.** It never declares a reference unimportant or a package inert. When an LLM filters static findings it loses 6 to 46% of true ones (F-U24, F-R3).

## 3. Sites and outcomes

**Status: Built.** The record is in [specification 6.3](specification/06-sites.md#63-outcomes).

| Site kind | Example | Unresolved, it can hide |
|---|---|---|
| `import` | `from app.db import Session` | everything reached through the name |
| `decorator` | `@app.post("/reports")` | a provided port |
| `callee` | `s.commit()` | an effect, a call edge, a raised exception |
| `base-class` | `class Report(Base)` | a store, inherited members, a framework slot |
| `write-receiver` | `report.status = …` | a state variable's write site |
| `escape` | `s.query(Report)`: a repository function or class handed to a call outside the repository | an entry point called from outside |
| `handler-type` | `except ClientError:` | which exception paths a handler takes |

**Escapes** are easy to overlook: a library can reach repository code only through what the repository passes to it, so escapes list every place an outside call into the repository can start (F-U7). A **key** site (a route path, task name or environment variable name that is not a literal) is Later.

`External` is a full answer about identity; whether Mental knows what the external thing does is the package class ([section 5](#5-packages-pins-and-declarations)). The reasons of `Unresolved` are the six of specification 6.3: `missing_module`, `no_type`, `not_found`, `ambiguous`, `dynamic`, `unreachable`. A site in a file that does not parse is resolved on the recovered tree, with the warning `syntax-error`.

**External identity.** An external symbol is its package (a pin, or the standard library) plus the module and qualified name where the type checker found the definition, such as `sqlalchemy.orm.session` and `Session.commit`; packs name symbols the same way ([specification 6.6](specification/06-packs.md#66-packs)). The version lives on the pin, so a symbol's identity does not change when the version does; a library that moves a definition between modules changes it. Writing the package as a [package URL](https://github.com/package-url/purl-spec) (`pkg:pypi/sqlalchemy`), the one identifier SBOM and lockfile tools share (F-U20), is Later, for linking the models of several repositories.

**From import name to package.** `import yaml` names a module; the package is `PyYAML`. The type checker finds the file that defines the name, and the pin whose installed distribution's `RECORD` lists that file is its package. A file no pin installed leaves the site unresolved. Equality of names is never evidence.

## 4. Where resolution evidence comes from

**Status: Built** for rungs 0 to 3 as below; the rest is Later.

Evidence is gathered in rungs, each of which only reads files. A higher rung fills what lower ones left open and never overrules them.

| Rung | Source | Yields | Built |
|---|---|---|---|
| 0 | the repository | import roots, modules, Python version | `src/` when the project has one, else the project directory; `.python-version`, else the environment's `pyvenv.cfg` ([specification 5](specification/05-build-model.md#5-stage-1-the-build-model)) |
| 1 | committed lockfiles | pins | `uv.lock` only |
| 2 | an environment already on the machine | which pin installed a file | `.venv` in the project, read through each distribution's `RECORD` |
| 3 | packs | package classes; slot, effect, store and type rules | [specification 6.6](specification/06-packs.md#66-packs) |

Anything that runs a build tool or package manager is not a rung: `mentalc` names the command and fails (`uv sync` for `environment-missing`).

Rules in force: `requires-python` is a range and is never taken as the version; an unknown lockfile schema version is an error, never a best-effort read; a file whose path under its root is no module name is named by its path ([specification 6.2](specification/06-sites.md#62-resolve-with-a-type-checker)). The environment is never created or changed, `.pth` files are not interpreted and no interpreter is started.

**Later:**

- **Other lockfiles.** `pylock.toml` (PEP 751, the only specified format), `poetry.lock`, `pdm.lock`, `Pipfile.lock` and pinning lines of `requirements*.txt`. Whether to read each tool's unspecified format or only `pylock.toml`, naming the export command for the others, is to be measured by how often the formats change. uv states its own format is not stable (F-U10). 84 to 86% of popular Poetry and Pipenv projects commit their lockfile, under 1% of Gradle projects (F-U2).
- **Observed pins.** A pin read from an environment when no lockfile states it, ranked below a declared pin, with a warning when the two differ; environments Poetry and pipenv keep outside the project (F-U11).
- **Submodules.** Reading `.gitmodules` as text, so an import into an empty submodule directory names `git submodule update --init` as its fix. `mentalc` does not run git, which is unsafe inside an untrusted repository (F-U15, F-U19).

## 5. Packages, pins and declarations

**Status: Built** ([specification 6.6](specification/06-packs.md#66-packs), owner choice 2026-11-29).

| Class | Means | A site into it becomes |
|---|---|---|
| **modelled** | a declaration describes it, and its pack is generated | the fact a rule gives it; in a **closed** pack with no matching rule, nothing |
| **inert** | the declaration says `inert = true`: no effect on anything the model tracks, and it calls nothing back | nothing |
| **unknown** | no declaration | a gap: `pack-missing`, one per package, when an entry point reaches the site |

**Closed** is the declaration author's claim that its rules list every effect and slot of the package; the facts that rest on "no rule matched" name the pack as their source. A declaration must say it is closed or inert; an open declaration, where a call no rule matches would be a gap, comes with the first package that needs one.

A **pin** is a package of the build unit from its `uv.lock`, at one exact version, or the standard library at the unit's Python version; the model's `pin` records hold it. A declaration states the `versions` it was written for: a pin in range gets the pack generated for its exact version, with each named symbol checked against the installed code; a pin outside is `declaration-version`, a symbol the version lacks `declaration-symbol-missing`. A package from git, a URL or a path gets the pack of its version like any other; whether a fork behaves like the release is not checked. Packs for a range of versions are Later ([specification 15](specification/15-later.md#151-later)).

| Declaration field | Meaning |
|---|---|
| `package` | the normalized package name, or `stdlib` |
| `versions` | the range it was written for |
| `closed` or `inert` | whether its rules list every effect and slot, or the package does nothing the model tracks |
| one table per rule | `slot`, `effect`, `store`, `type`, `config` or `setting`, each about a symbol the type checker names |

The standard library's declaration is closed: rules for what reaches outside (the environment, the clock, randomness), and nothing else. A database's declaration has two fields alone, `database` and `isolation` (the level it takes when the code sets none, as `packs/python/postgres.toml` names `read-committed`); any other field or a rule table, and it does not read. No pin reaches it, it names no symbol to check, and its pack, which has no version, is generated in every build whose unit has a stored class and kept in no store.

## 6. Gaps and the gate

**Status: Built**, as [specification 6.4](specification/06-sites.md#64-gaps-and-the-gate) says; whether the policy is too strict for real repositories is experiment R3.

A gap is a site no fact closes that is unresolved, or that goes into an `unknown` package. A missing input (no lockfile, an unreadable one, no environment) fails the build in stage 1 before any site is listed. Each gap is reported by what it puts at risk, grouped under its root cause:

| Root cause | Diagnostic | Fix |
|---|---|---|
| a package with no declaration | `pack-missing`, error | a declaration |
| the binding an unresolved site goes through (a parameter, an attribute) | `site-unresolved`, error | an annotation, or what the reason names |
| a module nothing provides, reached by an entry point | `module-missing`, error | an import root, `uv sync`, the generated file |
| the same, unreached | `module-missing-unreached`, warning | the same |
| a guarded import (a `try` whose handler names `ImportError` or `ModuleNotFoundError`) | `module-optional`, warning | none: the handler runs (F-B4) |
| a pin outside its declaration's versions | `declaration-version`, error | a declaration for that version |
| a unit with code and no entry point | `entry-missing`, error | a slot rule, as for `APIRouter` |

The gate runs after stage 2 and before any LLM call, so a build that will fail spends no paid answers. The resolution rate is reported in `.mental/resolution.json` and never gates: a rate hides where the holes are, and CodeQL had to change its denominators and lower its threshold after false alarms (F-U5).

**Why counting only reachable gaps is sound.** Suppose a function matters to the model and holds a gap that does not count. Then no entry point reaches it along resolved edges. If an entry point reaches it at all, the path passes through a call that did not resolve, and that call lies in reachable code, so it counts. If the function is itself an unrecognised entry point, its decorator or registration did not resolve, and those count in every module the system imports. A module a framework loads by path, without an import the repository writes, must be declared by that framework's pack ([section 10](#10-open-questions)). So every gap that could matter is reported or stands behind a reported one.

## 7. Acceptances and assumptions

**Status: Proposed**, with experiment R3. There is no `mentalc.toml`, so no gap can be accepted yet.

An acceptance would be written in `mentalc.toml`, authored and committed, naming a root cause by code names, never by line numbers:

```toml
[[assume]]
package = "stripe"
as = "opaque"                      # each call reaches an outside system we do not model
reason = "payment provider; no declaration yet"

[[assume]]
in = "app.billing.settle"          # the function that holds the site
callee = "handler(event)"          # the call as written
as = "opaque"
reason = "handler comes from a registry filled at import time"
```

| `as` | Allowed for | Produces |
|---|---|---|
| `inert` | a package; a decorator | an assumption that it has no effect on modelled state and starts nothing |
| `opaque` | a package; a single call | opaque calls (below) |
| `target` | an ambiguous or dynamic site | the named repository definition as the target |

Rules: an acceptance's records have source `user`; an LLM answer can never create one; an unresolved write receiver is accepted per binding, by naming its type, never as inert in bulk, because a wrong guess removes a write site; an acceptance that matches nothing fails the build, so it cannot outlive the code it excused.

**The opaque call.** A call node on a required port of an external entity for the package, wired to a stub that may return or raise. An `assumption` record states what the build takes for granted, with its alternative. Whether the default touches no modelled state (small state spaces, the assumption named in every result) or may write any state variable its arguments reach (finds races through the unknown code, at the price of false alarms) is an experiment: remove a pack on purpose from corpus repositories and see which known findings survive.

**Results name what they rest on.** A witness lists the assumptions on its path; a clean search reads "none within these bounds, under assumptions A1 to An"; a port with no opaque call and no accepted gap is **closed**, derived and not stored. Flipping an assumption is an edit like any other.

## 8. The resolution report

**Status: Built** as `.mental/resolution.json`: site counts by outcome, unresolved ones by reason, for all sites and per site kind ([specification 7.5](specification/07-model.md#75-storage)). On report-jobs: 28 resolved, 105 external, 7 unresolved, all `no_type`. Root causes are in `diagnostics.jsonl`.

**Proposed:** `mentalc resolve`, which runs the deterministic stages up to the gate, prints the report with counts for counting sites beside all sites and per module, calls no LLM and writes no model, as the first command to run on a new repository. No other tool for coding agents reports this number (F-U6); CodeQL's share of calls with a known target is the nearest precedent (F-U5).

## 9. Execution and trust

**Status: Built.**

`mentalc` never starts a build tool, a package manager, an interpreter or a script from the repository, and makes no network request to resolve dependencies. The type checker runs in process. The one process it starts is the user's own `claude`, under the `agent-cli` backend, with no tools, in an empty folder outside the repository ([specification 9.3](specification/09-llm.md#93-llm-backends)); `mentalc/src/backend/agent_cli.rs` is the only file of `mentalc` that starts a process.

Why the agent's permission prompt is not enough:

- A permission rule in Claude Code matches the command the agent writes; a process `mentalc` starts gets no prompt of its own, and headless sessions show no trust dialog (F-U17).
- The tools execute repository code even for read-only questions: Gradle evaluates its build scripts, Maven loads `.mvn/extensions.xml`, Yarn runs the binary `.yarnrc.yml` names, Python resolvers build source distributions to read their metadata (F-U12, F-U14).
- An allow-list in the repository is the repository's choice, not the user's (F-U14).

So `mentalc` names the command in the fix and stops. The agent or the user runs it through the agent's own prompt, which sees the real command, and `mentalc` reads the result as files on the next build.

## 10. Open questions

- **How many packages would need a declaration?** The class scheme works if the answer is tens.
- **Who may declare a package inert?** A declaration author's statement and a user's acceptance are both claims.
- **Closedness.** A closed declaration that misses an effect is a silent gap. Checking its rules against the package's real surface would narrow this; nothing removes it.
- **Entry points with no site.** A framework that finds handlers by naming convention alone creates entry points with no site; it needs a slot rule keyed on names and paths, which declarations do not have yet.
- **Conditional imports.** `try: import ujson as json` / `except ImportError: import json`: whether that is a variation point is open.
- **Acceptances at scale.** If a first build asks for fifty acceptances, the strict policy fails in practice. Experiment R3 measures this on real repositories.
- **Observed pins in automated runs.** Two developers with different environments and no lockfile would get different models, each labelled `observed`; whether CI should refuse them is undecided.

## 11. Other ecosystems

**Status: Later.** The principles and the gate do not depend on the language; the rungs do. What the research verified (F-U2, F-U14, F-U19):

| Ecosystem | Declared pin (rung 1) | Observed (rung 2) | What only execution gives | Sliding forms |
|---|---|---|---|---|
| **Go** | `go.mod` gives the exact build list; pseudo-versions carry the commit | the module cache | nothing; a `go.mod` can make `go` download and run another toolchain | branch names, written once as pseudo-versions |
| **Rust, Cargo** | `Cargo.lock`, git commits included | the registry source cache | code from build scripts and procedural macros | caret ranges, frozen by the lock |
| **npm, pnpm, Yarn, Bun** | each lockfile, git commits included | `node_modules` | nothing | ranges and tags, frozen by the lock |
| **Maven** | none: no lockfile | `~/.m2` | the resolved graph: parents, imported BOMs, nearest-wins | `SNAPSHOT`, ranges, `LATEST` |
| **Gradle** | opt-in lockfile with versions but no edges; under 1% commit it | the modules cache | the graph: every call evaluates the build scripts | dynamic versions, changing modules |
| **Container images** | a digest (`@sha256:…`) | — | — | every tag |
| **Git submodules** | the commit in the superproject's tree | the checked-out directory | — | none |

Three things carry over: a declaration that covers a whole major version makes most missing JVM pins irrelevant; class files and reference assemblies in local caches describe the public API of JVM and .NET libraries without a build; generated code stays out of reach without execution (CodeQL's no-build mode loses it too, F-U5) and is a missing-module gap with the generating command in its fix.
