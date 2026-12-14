# Milestone 7: debugger

Date: 2026-12-13
Status: approved by the user on 2026-12-13; the changes the build made to F7, F8, F12, F16, F17, F19 and the Design (fork step 11, `where` at 10 at the outcome level, `state`'s two cursors, `exit_code` and null `id`s in MCP results, `task submit --json -- <task>`, steps journaled with `choose`, `flip` and `note`, notes kept up to a fork, step 7's levels, the added mentalvm items) approved by the user on 2026-12-14
Serves: R8 in docs/alpha/specification.md; keeps R1, R3 to R7 and R9
Research: research.md · Plan: plan.md

## Why

After milestone 6, `mentalvm replay --level goal` prints the duplicate-claim witness folded to the goal level, but only all at once: nobody can stand at a step, look at the state there, go back, or try the other branch. The owner wants the usual debugger actions, the same for a person in the terminal and for a coding agent through MCP tools, on one shared session whose history each side can read, so that a person and an agent can take turns or swap places on the same run.

## Requirements

`mentalvm`'s library:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | `mentalvm` exposes a read-only, serializable view of a configuration | Given the claim corpus's `DONE->RUNNING` witness fired to step 14 (a3's commit of `PENDING->RUNNING`, the second claim), when `view` is called, then it lists the report row with status `RUNNING` committed, the live activations a2 and a3 with their port, node, pending writes (a2's `status=RUNNING`) and whether each waits, each channel's queued and held messages, and the locks; given `initial`, then every list is empty | `mentalvm/tests/debug_api.rs` (integration); `mentalvm/src/step/tests.rs` (unit, each field filled and empty) |
| F2 | `mentalvm` exposes the walker, the bounds filter, each step's instance at a level, the line of one instance, the model's levels, a step's transitions, and search from a position | Given the witness's schedule, when `run` follows it, then every verdict is `matched` and its steps equal `replay`'s; `offered` at step 0 equals what search offers there; `instances` at the goal level names the same instances `replay --level goal` prints; `instance_line` over all 19 steps gives the goal line `replay --level goal` prints, without the lines under it; `levels` lists the levels the model has, top first; `transitions` of step 19 is `status DONE->RUNNING`; `explore_from` with an empty prefix reports the violations and counts `explore` reports, and from step 13 reports the `DONE->RUNNING` violation with a schedule whose first 13 choices are the witness's | `mentalvm/tests/debug_api.rs` (integration) |

`mentaldbg`, the session:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F3 | The session is the journal `.mental/session.jsonl`, one entry per line: `seq`, `by` (`person` or `agent`) and an action; only actions that change the session are journaled | Given every action, then its entry round-trips through the journal text; given any byte string, then parsing gives entries or an error with a line and column, never a panic; given a line that does not parse, a torn last line included, then the error names its line and column and says to delete that line, and the file is left as it was | `mentaldbg/src/journal/tests.rs` (unit, property-based) |
| F4 | The session's state is computed from the journal, never stored: the run, the position, the level, the breakpoints, the focus and the notes | Given `open` of the witness in a new session, then the run is the witness's 19 steps, the position 0, the level the model's top, no breakpoints, the focus empty; given a later `open`, `run` or `search --open`, then the run, position, level and notes start over, the breakpoints and the focus carry over, and `history` still lists the entries before it | `mentaldbg/src/session/tests.rs` (unit) |
| F5 | `next`, `step`, `finish`, their `back-` forms and `goto` move by instance completion, as the Design's table says | Given the witness at each level and position 0, 7 (the redelivery, in no activation or move instance), 13 and 19, then each verb lands where the table says, both ways; a level the model lacks is skipped; a verb that changes the level but not the position journals the level change; one that changes neither (`next` at 19, `back-next` at 0) appends no entry and says "already at step 19 of 19" or "already at step 0 of 19" | `mentaldbg/src/session/tests.rs` (unit, each branch) |
| F6 | `break` takes four conditions; `continue` and `back-continue` stop at the nearest step where one holds | Given the witness at 0: `break PENDING->RUNNING` stops `continue` at 14; `break DONE->RUNNING` at 19, the illegal write; `break var:status = DONE` (focus `reports/db/store:report`) at 18; a move ID at its steps; `violation` at 19; `back-continue` from 19 with `break PENDING->RUNNING` stops at 14; given no condition that holds ahead, then `continue` goes to the run's end and exits 1; `breaks` lists them and `delete <n>` removes one | `mentaldbg/src/session/tests.rs` (unit, each form both ways) |
| F7 | `choices` lists what the bounds offer for the next step; `choose <k>` and `flip` replace the next step's choice and fork the run there | Given the witness at 11, the last step before 13 where the bounds offer two choices, then `choices` lists the offered choices, a3's `condition-report-is-none` false marked as the run's; `choose` of another fires it as step 12, the run continues with the first choice offered, as `mentalvm run` does, and the position is 12; `flip` does the same with the first offered choice other than the run's; given `k` past the list, `flip` where only the run's choice is offered, or the position at the run's end, then the error lists the choices or says to go back first | `mentaldbg/src/session/tests.rs` (unit) |
| F8 | `level <kind>` changes the level; `where` prints the position and the line, at the level, of the instance holding the position's step, folded over the steps so far | Given the witness at the goal level, then `where` at 19 shows the client's "create a report" goal with deliveries: 2 and the transition `DONE->RUNNING` failing the run check, and `where` at 10, at the outcome level, shows the outcome still open, tagged with the classes it can still become, and no breach; at 0, "nothing has fired" and the first choice offered; given a level the model lacks, then the error names the levels it has and why, as `mentalvm replay --level` does | `mentaldbg/src/session/tests.rs` (unit) |
| F9 | `state` shows F1's view at the position, narrowed by `store` or `activation`; at a step that ended the run, the view before that step and how the run ended | Given the witness at 14, then `state` shows a2 and a3 and the row; `state --store <id>` shows only that store; at 19, the configuration after step 18 and the illegal write `DONE->RUNNING` | `mentaldbg/src/command/tests.rs` (unit) |
| F10 | `cd`, `ls` and `show` navigate the model by ID, relative to the focus | Given the claim corpus model, then `ls` at the root lists its systems, `cd reports/worker` then `ls` lists its children, and `show` prints a record's kind, name, summary and source anchor when the model has them; given an unknown ID, then the error lists up to 10 IDs with the nearest prefix and says to run `ls` | `mentaldbg/src/index/tests.rs` (unit) |
| F11 | `note <text>` pins a note to the position; `notes` lists them; `history [--since <seq>]` lists the journal | Given notes at two steps, then `notes` lists both with their step and `by`; `history --since 3` lists the entries after the third | `mentaldbg/src/session/tests.rs` (unit) |
| F12 | Every listing (`ls`, `history`, `notes`, `choices`, `state`'s rows and activations, `search`'s violations) takes `limit`, default 50, and gives a `cursor` when more remain; `state`'s two lists share the limit and page by a cursor each, `rows-cursor` and `activations-cursor` | Given 49, 50 and 51 items, then the default lists all, all, and 50 with a cursor that lists the 51st | `mentaldbg/src/command/tests.rs` (unit, at, below and above the limit) |
| F13 | `run` opens a fresh run of the acceptance bounds; `search [--open <k>]` searches from the position within the run's bounds and lists each violation, or opens the k-th; `save <path>` writes the run as a run file | Given the witness at 13, then `search` lists the `DONE->RUNNING` violation and `search --open 1` journals an `open` holding its schedule, so later commands do not search again; the session lock is not held while it searches; `save` writes a file `mentalvm replay` accepts; given an existing path, then `save` refuses and says to pick another | `mentaldbg/src/session/tests.rs` (unit); `mentaldbg/tests/cli.rs` (integration) |

`mentaldbg`, the two front ends:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F14 | One definition of each action feeds the terminal, the one-shot command and the MCP tool: the same name, arguments and result | Given every action, then the terminal parses it, `mentaldbg <action> --json` runs it, and `tools/list` lists it with an input schema whose properties are the action's arguments and the optional `project`; `task_next` and `task_submit` are MCP tools only | `mentaldbg/src/command/tests.rs` (unit, every action) |
| F15 | `mentaldbg` with no arguments opens the terminal debugger: a prompt with the run, level, position and focus; each moving action prints the new trace line; entries the other side appends print as they land, prefixed with their `by` | Given a terminal fed through stdin and an MCP client that calls `next` while the terminal waits, then the terminal prints `agent: next -> step n`; `quit` or end of input exits 0 | `mentaldbg/tests/terminal.rs` (integration) |
| F16 | `mentaldbg mcp` serves the actions over stdio, MCP protocol 2025-11-25: `initialize`, `ping`, `tools/list`, `tools/call`; a result holds the JSON, with the action's `exit_code`, as `structuredContent` and the terminal's text as `content`; a request with a null `id` is -32600, one with no `id` a notification | Given `initialize`, then it answers with the tools capability; given a line that is not JSON, then the error -32700; an unknown method, -32601; an unknown tool or bad arguments, an `isError` result naming the schema; the server goes on after each and exits 0 at end of input; given any line, then a reply or nothing, never a panic | `mentaldbg/src/mcp/tests.rs` (unit, property-based); `mentaldbg/tests/mcp.rs` (integration) |
| F17 | The MCP tools `task_next` and `task_submit` (arguments `task`, the hash, and `answer`, the answer's JSON text, written to its stdin) run `mentalc task next --json` and `mentalc task submit --json -- <task>` and return what it prints | Given a fake `mentalc` on the PATH, then the tool returns its JSON; given none on the PATH, a non-zero exit, or one past the timeout, then an `isError` result saying to install `mentalc`, carrying its stderr, or saying it was killed, and the child is reaped | `mentaldbg/tests/mcp.rs` (integration, a fake `mentalc`, the timeout passed shorter) |
| F18 | Each error says what failed and how to fix it, exit 2 or an `isError` result | Given no `.mental/model/`, then `mentalvm`'s load error with its fix; given no session, then "no session" with `open` and the witnesses in `.mental/runs/`; given a run that does not replay `matched`, then `open` refuses with each verdict; given the model rebuilt since `open`, then each action that reads or moves the run refuses and says to `open` again, while `open`, `run`, `history`, `notes`, `breaks`, `cd`, `ls`, `show` and `help` work; given the session lock held past its wait, then an error saying another `mentaldbg` holds it | `mentaldbg/tests/cli.rs` (integration, one case each, the lock held by the test) |
| F19 | R8's acceptance: a person and an agent step one witness and see the same step at each point | Given the claim corpus model searched and its `DONE->RUNNING` witness opened, when a terminal fed through stdin and an MCP client take turns at `level move`, `next`, `step`, `back-next`, `break DONE->RUNNING`, `continue` (to 19), `goto 11`, `flip`, `level goal` and `note`, then after each turn both sides' `where` give the same position, level and trace line, and each side's `history` shows the other's actions with their `by` | `mentaldbg/tests/r8.rs::r8_person_and_agent_step_one_witness` (acceptance) |

The workspace and the docs:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F20 | The crate graph's direct edges are `model <- extract`, `model <- mentalc`, `extract <- mentalc`, `model <- mentalvm`, `model <- mentaldbg` and `mentalvm <- mentaldbg`, and a test holds it | Given each member's `Cargo.toml`, then its path dependencies on other members, in `[dependencies]` and `[dev-dependencies]`, are exactly those edges; given a member with another such edge, then the test fails naming it; registry dependencies do not count | `mentaldbg/tests/crate_graph.rs` (integration) |
| F21 | The docs say what milestone 7 built | Spec 3, 13 and 14.2, G1, the alpha spec's Responsibilities, the glossary (session, journal, position, instance), CONTRIBUTING's Exceptions, `docs/guidelines/mentaldbg.md`, `CHANGELOG.md` and `examples/report-jobs/.mcp.json` match the Design | Review; `mise run check` (links, Markdown, typos) |

## Design

### Data shape

**The journal.** `.mental/session.jsonl`, one JSON entry per line:

```json
{"seq": 7, "by": "agent", "action": {"next": {}}}
{"seq": 8, "by": "person", "action": {"break": {"transition": {"from": "DONE", "to": "RUNNING"}}}}
```

`by` is `person` for the terminal and the one-shot command, `agent` for an MCP call. Journaled actions: `open` (holding the run's name, model hash, bounds and schedule inline, so the session does not depend on the run file), `run`, `search --open`, `next`, `step`, `finish`, the `back-` forms, `goto`, `continue`, `back-continue`, `break`, `delete`, `choose`, `flip`, `level`, `cd`, `note`; `choose`, `flip` and `note` hold the step they were taken at (`{"flip": {"step": 11}}`), and a fork whose step is not the position is refused as a journal error naming its line. Not journaled, as they change nothing: `where`, `state`, `ls`, `show`, `choices`, `breaks`, `notes`, `history`, `search` without `--open`, `save`, `help`.

**The state**, a pure fold of the entries since the last `open`:

- the run: the opened schedule; each `choose` or `flip` replaces the choice of the step after the position, fires it, and continues with the first choice offered, the non-preempting one first, as `mentalvm run` does. The session always holds a complete run, replayed with F2's `run`;
- the position: a step number from 0 (nothing fired) to the run's length; the configuration there is the steps' choices re-fired from `initial`. A step that ends the run (a violation, a deadlock, a cap) leaves no configuration, so at it `state` shows the one before it with how the run ended, and nothing is offered;
- the level: outcome, goal, activation, move (those the model has), then effect, one trace step; after `open`, the highest the model has;
- the breakpoints, numbered from 1; the focus, an ID or empty for the root: both carry over to a new `open`, `run` or `search --open`. The notes, each with its step and `by`, belong to the run they were made on, and a fork by `choose` or `flip` keeps only those at steps up to the one it forks at; `notes` lists the current run's, `history` shows all.

`run` and `search --open` are `open`s: each starts the run, position, level and notes over.

**Instances and moving.** At a level, a step belongs to an instance: a goal instance, an activation, or a move instance, as F2's `instances` names them (folding's key) over the whole run; at the effect level each step is its own instance. An instance completes at its last step in the run. Instances interleave, so moving follows completion order, which shows the race as it ran. "The holding instance" below is the instance one level up that holds the position's step; there is none at position 0 or at a step no instance at that level holds (step 7, a redelivery in no activation or move instance, at the move and effect levels).

| Verb | Lands on | Level after |
|---|---|---|
| `next` | the first completion at the level after the position; the run's end when none | same |
| `step` | as `next`, one level down | one down; at effect, same |
| `finish` | the holding instance's completion, when after the position; else, or with no holding instance, the next completion one level up; the run's end when none | one up; at the top, same, and it lands on the run's end |
| `back-next` | the last completion at the level before the position; 0 when none | same |
| `back-step` | as `back-next`, one level down | one down; at effect, same |
| `back-finish` | the step before the holding instance's first step; with no holding instance, the last completion one level up before the position; 0 when none | one up; at the top, same, and it lands on 0 |
| `goto <n>` | step n, 0 to the run's length | same |

A step that belongs to no instance at the level (a redelivery below the goal level) is passed over. A verb that changes the level but not the position journals the change; one that changes neither appends nothing.

**What `where` shows.** Moving reads instances over the whole run, but `where` shows only what has happened: the line, at the level, of the instance holding the position's step, from F2's `instance_line` over the steps up to the position. An instance still open there is tagged with the classes it can still become, as milestone 6 tags a trace that ends early; the lines under it are left to `step`.

**Break conditions**, IDs relative to the focus as `cd` reads them:

| Form | Example | Holds at step s when |
|---|---|---|
| variable and value | `break var:status = RUNNING` after `cd reports/db/store:report` | some committed row's variable has the value after s and no row had it before s |
| transition | `break DONE->RUNNING`, or `break var:status DONE->RUNNING` | s commits that change, or ends the run in an illegal write of it, to any tracked variable or the one named, as the run check reads transitions |
| node or move | `break reports/worker/beh:generate-report/move:callee-s-commit-0` | s runs that node, or s's move tags hold that move |
| violation | `break violation` | s ends the run in a violation |

### Where the code goes

A new workspace member `mentaldbg/`, library `mentaldbg` and binary `mentaldbg`, depending on `model`, `mentalvm`, `serde`, `serde_json`, `clap`, `anyhow` and `schemars`, all pinned in the workspace already.

| Module | Job |
|---|---|
| `journal.rs` | `Entry`, `By`, `Action`; parse and write the journal text. Pure |
| `session.rs` | fold the entries into the state; the verbs, breakpoints, choose and flip. Pure |
| `command.rs` | each action defined once (clap `Args`, serde, `schemars::JsonSchema` on one struct), its typed result and its text. Pure |
| `index.rs` | every record of `.mental/model/` by ID, children by parent, with names, summaries and anchors, for `ls`, `show` and resolving IDs. Pure, from the files' text |
| `mcp.rs` | JSON-RPC 2.0, one message a line: a line in, a reply out. Pure |
| `cli.rs` | the edge: reads `.mental/model/` and the journal; holds an OS lock on `.mental/session.lock` (`File::try_lock`, retried for 5 s) while it reads, computes and appends one line in one write, but not while `search` searches; runs the terminal loop, with a thread that polls the journal without the lock and prints new entries, leaving an unterminated last line for its next poll; spawns `mentalc` with a timeout (15 min from `main.rs`, shorter in tests) and reaps it; writes `save`'s file |
| `main.rs` | the exit code and the error chain |

`mentalvm` gains public items, reviewed as an API change: `view` and its types (F1); `run`, `offered`, `instances`, `instance_line` and `explore_from` (F2), each the existing crate-private function made public or a thin public entry to it (`instance_line` is folding's `line` for one instance); and, for `mentaldbg` to find the model's levels, read transitions as the run check does and give `mentalvm`'s load error unchanged, `levels`, `transitions` and `read_model`, with the types they return (`Replayed`, which also holds each step's configuration, `Instance`, `Transition`); and, for `state` and `save` to say how a run ended as `mentalvm` says it, `ending` and `RunResult::of`. `explore_from` is the explorer started after a schedule prefix: the prefix's configurations count as passed, so a cycle back into them is a zero-time cycle as in a search from `initial`, and its witnesses are the prefix and the path found, not minimized, since the minimizer may drop prefix choices. Its CLI and behavior do not change. `mentalc` does not change.

### What changes for callers

- Exit codes: 0 done; 1 when a `continue` holds no breakpoint ahead, or a moving action lands on the step that ends the run in a violation; 2 an error. The terminal exits 0 on `quit` or end of input.
- MCP registration: `claude mcp add --scope project mentaldbg -- mentaldbg mcp`; `examples/report-jobs/.mcp.json` holds it. The protocol is stateless, so tools take no session ID: the session is the project's, and each tool takes an optional `project` path, defaulting to the server's working directory.
- New files: `.mental/session.jsonl` and `.mental/session.lock`, git-ignored with the rest of `.mental/`. Nothing existing changes: `mentalc` and `mentalvm` keep their commands, run files and `.mental/` layout.

### Failure paths

F18's errors, plus: a journal line that does not parse is refused and never truncated (F3); nowhere to move is not an error (F5); bad MCP input never ends the server (F16); a `mentalc` that fails or hangs gives an `isError` result and is reaped (F17).

## Decisions

- **Approach A: a `mentaldbg` crate that uses `mentalvm`'s library** (owner's call, 2026-12-13). Spec 3's "`mentaldbg` depends on neither" was written for the deleted record viewer, which never stepped a run; stepping lives only in `mentalvm`. B, everything inside `mentalvm`, would drop `mentaldbg` as a tool and widen `mentalvm`'s job; C, a `mentaldbg` driving `mentalvm` through a protocol, keeps spec 3 literally but adds a second wire format and either a model reload per action or a server's lifecycle.
- **Same actions for both sides, one shared session whose history each reads, so a person and an agent can swap** (owner's call, 2026-12-13); the action list, notes, `search` from here and `task next`/`task submit` among them (proposed, confirmed by the owner).
- **The session is a journal of actions, the state computed from it** (my call, confirmed). A run is about 20 choices and stepping is pure, so recomputing is cheap, and the history the owner asked for is the file itself. MCP's 2026-07-28 revision is stateless and a stdio server is its client's subprocess, so the terminal and the agent are two processes in any design (research section 2).
- **Moving follows instance completion order across the whole run** (my call, confirmed), not gdb's "stay in my thread", because the race is the interleaving.
- **One process per action, no server; the terminal polls the journal to print the other side's entries** (my call, confirmed): live enough for watching, with every action also one-shot.
- **A hand-rolled MCP server on serde, serde_json and schemars** (my call, confirmed): about 250 lines against `rmcp`, which needs tokio and 28 new crates in a workspace that has no async runtime (research section 6). Protocol 2025-11-25; Claude Code falls back to it from its 2026-07-28 probe, which gets the -32601 error reply.
- **`by` is `person` for the terminal and one-shot, `agent` for MCP** (my call): the one-shot command is for scripts and CI as much as for agents, and no flag is added for it.
- **The model rebuilt since `open` refuses every action** rather than replaying on the new model (my call): fail fast; replaying a run on a changed model is `mentalvm replay`'s job.
- **`search` journals only `--open`, with the found schedule inline** (my call): a search is too slow to rerun each time the state is computed, and it holds no lock while it runs, since on report-jobs it takes about 45 s.
- **`search` from a position does not minimize its witnesses** (my call): the minimizer may drop choices of the prefix, which the person is standing on.
- **`choose` and `flip` replace the next step's choice and land on it** (my call): `choices` lists what is offered for the step after the position, so the fork is where you stand.
- **Breakpoints and focus carry over a new `open`; notes stay with their run** (my call): breakpoints and focus are the person's setup, a note is about a step of one run. A fork keeps the notes up to its step, which the old and new paths share (owner's call, 2026-12-14).
- **`where` folds the steps so far; moving reads the whole run** (my call): `where` must not show what has not happened yet, and moving needs to know where an instance completes.
- **`task_next` and `task_submit` are MCP tools only** (my call): a person runs `mentalc task` directly.
- **Break conditions use IDs relative to the focus**, one rule for `cd`, `ls`, `show` and `break` (my call); a variable condition holds where it becomes true, so `continue` does not stop on every step after.
- **An MCP result says its exit code** (owner's call, 2026-12-14): `structuredContent` holds the action's `--json` object and `exit_code`, so an agent sees a violation's exit 1 without `isError`, which is kept for errors (exit 2); a null `id` is refused as -32600, since MCP forbids it and a client would wait forever for an answer.
- **G1's `crate_graph` test is added** (my call): G1 names it as its enforcement, but it does not exist (no match for `crate_graph` in the repository), and this change is the one that edits G1.
- **`mentaldbg` keeps the principles its sibling crates keep** (owner's call, 2026-12-14): `docs/alpha/principles.toml` names it in `fixed-crate-graph`, whose statement holds the edges `model <- mentalvm <- mentaldbg` and `model <- mentaldbg`, and in `deterministic-output`, `fail-rather-than-degrade` and `no-bloat`, as 4b43a4f placed it.
- **`mentaldbg`'s commands in CLAUDE.md come from `/alpha:update`**, adding the component, as the plan's first task, with the owner's yes then.

## Out of scope

- The viewer (spec 13, Later).
- A long-lived session server, live push without polling, and interrupting a running action.
- Several sessions per project, and a session ID on MCP tools.
- Replaying a session on a rebuilt model, and edits to the model from the debugger (spec 3: `mentaldbg` never changes the model).
- MCP protocol 2026-07-28's `server/discover`, and MCP transports other than stdio.
- Line editing and history in the terminal beyond what the terminal gives; a full-screen interface.
- report-jobs' own 23-choice witness in R8's acceptance: it needs the slow environment; the claim corpus's witness runs in normal CI.
