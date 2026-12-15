# Mental: specification

**Status:** all seven milestones of version one are built ([14.2](specification/14-version-one.md#142-milestones)); what is not built is marked Later or Open. **Date:** 2026-12-15.

Every term in **bold** on first use is defined in the [glossary](glossary.md). Facts from trials and research are in [findings](findings.md) and cited as F-numbers.

Each section carries a status:

- **Decided:** confirmed by the owner.
- **Built:** decided and implemented as described.
- **Proposed:** the working answer, not yet confirmed.
- **Experiment:** under test; the experiment that settles it is named.
- **Later:** not part of version one.

Nothing here is final. A measured result overrules any sentence in this document.

Sections 1 to 4 are below; sections 5 to 15 are one file each in [specification/](specification/), section 6 in three. Read the file a change bears on, not the whole specification.

## Contents

1. [What Mental is](#1-what-mental-is)
2. [Principles](#2-principles)
3. [Three tools](#3-three-tools)
4. [The build at a glance](#4-the-build-at-a-glance)
5. [Stage 1: the build model](specification/05-build-model.md#5-stage-1-the-build-model)
6. [Stage 2: from code to facts](specification/06-sites.md#6-stage-2-from-code-to-facts): sites, resolution, outcomes and the gate; [facts](specification/06-facts.md#65-facts); [packs](specification/06-packs.md#66-packs) and [Java sites](specification/06-packs.md#67-java-sites)
7. [The model](specification/07-model.md#7-the-model)
8. [Stage 3: the mechanical model](specification/08-mechanical-model.md#8-stage-3-the-mechanical-model)
9. [Stage 4: what the LLM adds](specification/09-llm.md#9-stage-4-what-the-llm-adds)
10. [Stage 5: link, load, close](specification/10-link-load-close.md#10-stage-5-link-load-close)
11. [Stage 6: levels](specification/11-levels.md#11-stage-6-levels)
12. [`mentalvm`: running the model](specification/12-mentalvm.md#12-mentalvm-running-the-model)
13. [`mentaldbg` and the viewer](specification/13-mentaldbg.md#13-mentaldbg-and-the-viewer)
14. [Version one: scope and milestones](specification/14-version-one.md#14-version-one-scope-and-milestones)
15. [Later, experiments and open questions](specification/15-later.md#15-later-experiments-and-open-questions)

---

## 1. What Mental is

**The problem.** To change a system safely, a person needs a picture of it in their head: what the parts are, how a request moves through them, what can go wrong when two things happen at once. Today that picture is rebuilt by reading code, and a coding agent rebuilds its own in every session. Neither picture can be run, checked or shared.

**The answer.** Mental compiles a repository into a **model**: a description of the system that a program can run. On the model you can:

1. **Run a scenario** and get a **trace** of what happens, step by step.
2. **Zoom** into any step to see what it is made of, or out to see what it belongs to.
3. **Search** all orderings of concurrent steps within stated bounds and get a replayable **witness** for each race or dead end.
4. **Change something** (a bound, an assumption) and see what changes.
5. **Share the view** with a coding agent: what you have selected is the agent's context.

**What the model describes.** The model is a simulation of the running system: processes on machines, exchanging messages and changing stored state. Source code is not the thing modelled. It is the main evidence: source, build files and lockfiles are observations of the real system, and the model is **grounded** as far as its records are anchored to them. A place where evidence is missing is a gap ([6.4](specification/06-sites.md#64-gaps-and-the-gate)), and the model says so there. Below the code the model stops at stated assumptions about the interpreter, the libraries and the operating system ([11.6](specification/11-levels.md#116-below-the-code)).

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
| **P12** | What you look at is the agent's context | The person and the coding agent share one `mentaldbg` **session**. |

![The claim code of generate_report has four steps. Two activations of it at once give a four-by-four grid of states. The highlighted path reads twice before either writes and ends in a double claim.](images/state-grid.svg)

## 3. Three tools

**Status: Built.**

| Tool | One job | Reads | Writes | Never |
|---|---|---|---|---|
| **`mentalc`** | compile | a repository, packs, answers from an LLM backend | the model, diagnostics, the call ledger | runs the model |
| **`mentalvm`** | interpret | a model and a run file (bounds, binding, schedule) | run files, among them witnesses, in `.mental/runs/` | reads source code |
| **`mentaldbg`** | debug | a model and run files | the session journal `.mental/session.jsonl` and saved run files | changes the model |

- The tools talk through files in a specified format ([7.5](specification/07-model.md#75-storage)), so each can be built and tested alone.
- All three are written in Rust in one workspace. `mentalc` and `mentalvm` never depend on each other. `mentaldbg` steps runs through `mentalvm` as a library (`model <- mentaldbg`, `mentalvm <- mentaldbg`) and never depends on `mentalc`.
- **Checks that need a run belong to `mentalvm`.** `mentalc` runs only static checks and writes them to `diagnostics.jsonl`. `mentalvm check` runs the ones that need the interpreter, prints what it finds and exits 1 on an error; it writes no diagnostics file.
- The LLM is a setting of the compiler: by default the user's own coding agent, run headless by `mentalc` with a fresh context for each call, answers `mentalc`'s tasks ([9.3](specification/09-llm.md#93-llm-backends)).
- **The product is published as `mentalvm`** (owner choice, 2026-11-26), at `mentalvm.dev`, `mentalvm.app` or `mentalvm.ai`; which domain is not settled. "Mental" names the product family (Mental for Claude Code, Mental for Codex, Mental Desktop) and the project in these docs; `mentalc` and `mentaldbg` are its tools.

## 4. The build at a glance

**Status: Built.** `mentalc build` runs six stages. Stages 1 to 3, 5 and 6 use no LLM. Stages 5 and 6 run right after stage 3, so that stage 4 can name the wires, actors, step classes and levels they derive; the numbering follows the order a reader needs, not the order of execution.

| Stage | Question | Produces | LLM | Milestone |
|---|---|---|---|---|
| 1. **Build model** | What parts does the project have, and how does each become something that runs? | build units, pins | no | 1 |
| 2. **Facts** | What does the code refer to, and what does it do? | reference sites with outcomes; the call graph; obligations; effects; state variables; entry points | no | 1, 2 |
| — **The gate** | Is anything missing that could change the model? | a failed build with fixes, or a go | no | 1, 2 |
| 3. **Mechanical model** | What is the system, stated only from facts? | entities, ports, full behaviors, predicates, machines, moves with verdicts; the first findings | no | 3 |
| 4. **LLM** | What should things be called, and how do the paths group? | terms, names, summary cases, step class names, level charters, components | yes | 4, 6 |
| 5. **Link, load, close** | What is connected to what, and what runs? | wires, actors | no | 5 |
| 6. **Levels** | What does a reader at each level see? | step classes, the step map, levels | no | 6 |

Three properties of this order:

- **Each stage ends with something checkable on report-jobs**, and the first findings arrive at stage 3, before any LLM call. Three of the four report-jobs bugs follow from mechanical facts alone (F-S12).
- **The gate sits before the first paid call.** A build that will fail does not spend LLM answers.
- **An LLM answer can change how the model reads, never what it allows.** The interpreter runs the mechanical records; summaries are checked against them.

### 4.1 Commands and exit codes

**Status: Built.**

| Command | Does |
|---|---|
| `mentalc build [--llm <backend>] [--offline] [--json]` | runs the stages; stops at the first stage that fails; `--llm` picks stage 4's backend: `agent-cli` (the default), `agent`, `api` or `replay=<file>` ([9.3](specification/09-llm.md#93-llm-backends)) |
| `mentalc task next`, `mentalc task submit` | the task protocol of the `agent` backend ([9.3](specification/09-llm.md#93-llm-backends)); also the MCP tools `task_next` and `task_submit` of `mentaldbg mcp` |
| `mentalvm run`, `search`, `replay`, `check` | one run; a bounded search; a stored run replayed at a level; the checks that need the interpreter ([12.7](specification/12-mentalvm.md#127-commands)) |
| `mentaldbg [<action>]`, `mentaldbg mcp` | the debugger's terminal and its MCP server ([13](specification/13-mentaldbg.md#13-mentaldbg-and-the-viewer)) |

`mentalc` and `mentaldbg` take `--json`; `mentalvm` prints text only. `--offline` forbids every LLM call, whichever backend `--llm` picks: answers come from the cache only, and a miss, or a cached answer that fails its checks, is an error (exit 2). Human-written input is TOML, tool output is JSON or JSONL.

| Exit code | Means |
|---|---|
| 0 | success |
| 1 | the command ran and found error-level problems: gaps, failed checks, a violation found by search, a debugger move that lands on a violation |
| 2 | the tool itself failed: I/O, configuration, the LLM backend, a cache miss when offline, bad usage |
