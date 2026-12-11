# Milestone 5: running the model

Date: 2026-12-10
Status: approved by the user on 2026-12-10
Serves: R6 in docs/alpha/specification.md, with its acceptance check changed as F13 says (owner's call, 2026-12-10); keeps R1, R3 to R5 and R9
Research: research.md · Plan: plan.md

## Why

After milestone 4, `mentalc build` says what report-jobs is and predicts two races, but a prediction is only a static guess: nothing shows the run that makes it happen. Milestone 5 makes the model runnable. Stage 5 links the services' ports and closes the model with actors. A new tool, `mentalvm`, runs it: one concrete run, a search of every ordering within stated bounds, a replay of a stored run on a changed model, and a minimizer that cuts a witness down to the choices it needs. On report-jobs, search must find both races without being told where to look, and must come back clean once the code fixes both.

## Requirements

Stage 5 and the model format:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | Stage 5 writes one wire per required port on an entry, joined to the provided port of that entry, with its delivery | Given report-jobs, when `mentalc build` runs, then `wire.jsonl` holds 4 wires: `reports/api`'s, `reports/command`'s and `reports/worker`'s entry port to `reports/worker/port:generate-report`, and `reports/scheduler`'s entry port to `reports/worker/port:requeue-stuck`; each is `exact` and `at-least-once`, naming `reports/unit:reports/setting:celery-task-acks-late` | `mentalc/tests/report_jobs.rs::r6_report_jobs_links_and_closes` (acceptance, slow); `mentalc/src/stage5/tests.rs` (unit) |
| F2 | A schedule's send leaves through a required port, like every other send | Given report-jobs, then `reports/scheduler` has the required port `reports/scheduler/port:entry-task-app-tasks-requeue-stuck` on the entry its send node starts, with no effects | `mentalc/tests/report_jobs.rs::r1_report_jobs_builds_to_its_reference` (updated reference); `extract/src/mechanical/entities/tests.rs::schedule_send_gets_a_required_port` (unit) |
| F3 | Delivery comes from the packs, never a guess | Given a pack whose task slot states no `delivery`, then reading the pack fails naming its path and the key; given Celery's slot (`at-most-once`) and `task_acks_late = True` with `means = "late-ack"`, then the wire is `at-least-once`; given `task_acks_late = False` or no setting, then `at-most-once`; a route's wire, when one exists, is `at-most-once` | `extract/src/pack/tests.rs`, `mentalc/src/stage5/tests.rs` (unit, each branch) |
| F4 | Close writes the actors and the ports each drives | Given report-jobs, then `entity.jsonl` holds `reports/actor:client` driving the two routes, `reports/actor:operator` driving `retry`, and `reports/actor:clock` driving `reports/scheduler/port:requeue-stuck`; a provided port reached by a wire has no actor | `mentalc/tests/report_jobs.rs::r6_report_jobs_links_and_closes` (acceptance, slow); `mentalc/src/stage5/tests.rs` (unit) |
| F5 | The model format is version 6; the build summary counts wires and actors | Given a build, then `model/format.json` says 6 and the summary line adds wires and actors; given every record kind, then it round-trips through JSONL | `model/tests/records.rs` (property-based round trip); `mentalc/tests/cli.rs` (integration snapshot) |

`mentalvm`:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F6 | `mentalvm` loads `.mental/model/` once, at the boundary, and refuses what it cannot run | Given a missing file, a truncated JSONL line, format 5, a dangling reference, a node kind it cannot run, an isolation level other than READ COMMITTED, or a `diagnostics.jsonl` with an error, then exit 2 naming the file, line and field and saying `run mentalc build` (or, for build errors, to fix them first) | `mentalvm/tests/cli.rs` (integration, one case each); `mentalvm/src/load/tests.rs` (property-based: random bytes never panic) |
| F7 | The step function runs the full behaviors by the rules in Design, one scenario per rule | Given a tiny fixture model per rule (a read, a write, a flush that checks against the machine and commits, a rollback on an exception, a locked read waiting, a lock re-check on grant, a flushed write waiting for a lock, an acknowledgement at the end, a redelivery, a send through a wire, a message no case handles, a lock cycle, a zero-time cycle), then its trace, one step per line, matches its inline snapshot | `mentalvm/src/step/tests.rs` (unit, V19); property-based: `fire` never panics and every enabled choice fires (V3, V24) |
| F8 | Search is a DFS within stated bounds with an exact visited set, and finds every violation | Given each corpus model, then search reports its outcome, its minimized witness and its counts (configurations, transitions, maximum depth) as snapshotted; every outcome kind has a bug model, and every correct model reports "none within these bounds" with its bounds; given a model where pruning without budgets in the key would miss a violation, then search finds it; given tiny generated models, then a naive enumerator over `enabled` and `fire` reaches the same set of violations | `mentalvm/tests/corpus.rs` (V20, V24); `mentalvm/src/search/tests.rs` (property-based differential, V23) |
| F9 | A hard cap is never reported as clean | Given the depth cap and the configuration cap, each at, just below and just above its value, then at or below the search finishes, and above it exits 1 with `bound exceeded`, the cap, and the flag that raises it | `mentalvm/src/search/tests.rs` (unit, limits) |
| F10 | A witness is minimized, and checked by replay before it is written | Given any violation, then the minimized schedule still ends in the same violation (its whole identity), is no longer than the input, and is a fixpoint; a minimized schedule that does not reproduce is an internal error, never written | `mentalvm/src/minimize/tests.rs` (property-based, V14, V21) |
| F11 | Replay gives each choice a verdict | Given a stored run on its own model, then every choice is `matched`; given a model where a stored choice is no longer enabled, then `infeasible` at that choice; given one where the run's kind or position no longer lines up, then `diverged`; a changed model hash is reported | `mentalvm/src/replay/tests.rs` (unit, one per verdict); `mentalvm/tests/corpus.rs` (every corpus witness round-trips through its run file to all `matched`, V22) |
| F12 | Run files are JSON, written whole or not at all, and runs are deterministic | Given a run file, then it round-trips byte for byte; given random bytes, then the reader fails cleanly; given a failed write or a crash between the write and the rename, then no run file is left half-written; given the same model and bounds twice, then the witnesses are byte-identical | `mentalvm/src/run/tests.rs` (property-based round trip and reader); `mentalvm/tests/cli.rs` (injected write failure, task 12); `mentalvm/tests/determinism.rs` (V23) |

Acceptance and docs:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F13 | On report-jobs, search finds both races; after fixing the claim only the lost update remains; after fixing both it is clean | Given report-jobs built with `--llm replay=…` and the acceptance bounds, when `mentalvm search` runs, then it reports the claim race (illegal writes of `reports/db/store:report/var:status` by the claim's effect `…/effect:app-tasks-generate-report-write-receiver-report-status-0`, among them RUNNING→RUNNING, whose witness shows exactly one preemption) and the lost update (illegal writes by the final effects `…-status-1` or `…-status-2`, or by `requeue_stuck`'s write, from any state: 8 violations, provisional until the owner agrees to this scope), each violation with a minimized witness; given the claim fix, then every claim-race witness replays to `infeasible` at the choice right after the second activation's read, where it waits for the claim's lock, and a fresh search reports only the 8 lost-update violations; the test pins each search's exact violation set (11, then 8) and the claim race's minimized witness in snapshots; given both fixes, then a fresh search exits 0 and reports "none within these bounds" with the bounds | `mentalvm/tests/report_jobs.rs` (acceptance, slow, R6) |
| F14 | The claim race runs in CI without report-jobs' environment | Given a hand-written corpus model cut from report-jobs' claim and its fixed twin, then search finds the race in the first and nothing in the second | `mentalvm/tests/corpus.rs` (corpus `bug/claim` and `correct/claim-locked`) |
| F15 | `mentalvm` is a component with its own commands, and the docs move with it | Given the repository, then CLAUDE.md, `mise.toml` and CI list `mentalvm`'s setup, test, lint, format, typecheck, structure and run commands; `fixed-crate-graph` names `mentalvm`; `semantics-stay-in-the-step` is active; specs 7, 10, 12 and 14, R6, guidelines V9, V10, V16, V22 and V25, the glossary, the README and the changelog say what Design and Decisions say | `/alpha:update` checks; `mise run check` (links, spelling, Markdown); reason recorded with `untested.py --docs` for the prose |

## Design

### Stage 5 in `mentalc`

`mentalc/src/stage5.rs` runs in `build::build` right after stage 3, pure like it. It reads stage 3's records and each entry's delivery, which extract finds from the packs as it finds a move's guards (`Facts.guards`), and returns the wires and the actors. They are kept apart from the records stage 4 names, so stage 4 asks nothing about them.

- **Link.** Each required port whose `on` is an `entry` is joined to the provided port of the same entry. The wire is `<required port>/wire:<entity>-<provided port slug>` (for example `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`; spec 7's example is updated), with `from`, `to`, `match: exact` and `delivery`, plus the `setting` that decided it when one did. A missing provided port is an internal error (see Failure paths). A `heuristic` match has no producer yet and is not built.
- **Delivery.** A pack's task slot must state `delivery`; Celery's is `at-most-once`, since a message is acknowledged on receipt by default. A new `Means::LateAck` on `task_acks_late` makes a wire from that library `at-least-once` when the value is `True`. Routes are `at-most-once`; a client's retry is its own new request.
- **Stage 3 change.** A schedule's send node gives its service a required port on the entry it starts, with no effects, so every wire runs from a required port (F2). A required port's `effects` may then be empty, and is left out when it is.
- **Close.** One actor per kind of outside starter: `client` drives each route's provided port, `operator` each command's, `clock` each schedule's. An actor is an `Entity` with `kind: {"actor": {"drives": [<port>…]}}`. Load writes nothing (spec 10.2).
- **Format 6:** `Kind::Wire`, the actor kind, the `wire.jsonl` file, the new pack field and meaning.

### `mentalvm`

A new crate and binary, `mentalvm/`, depending on `model` only.

| Module | Job |
|---|---|
| `load.rs` | The boundary: reads `.mental/model/` into a typed program and fails on anything it cannot run (F6) |
| `step.rs` | `enabled(C)` and `fire(C, choice)`: pure, nothing pruned (V3) |
| `search.rs` | `explore`: DFS, the visited set, the budgets, the hard caps |
| `replay.rs` | the verdict per choice |
| `minimize.rs` | V14's one-deletion loop |
| `run.rs` | run files: JSON, the model hash and witness file names; the CLI writes them |
| `trace.rs` | one step per line with typed causes |
| `cli.rs`, `main.rs` | the edge: arguments, stdout, the exit code |

**Configuration** (spec 12.1):

- **Stores** hold rows, each with its state variables' committed values. An insert makes a row, named by its creating step. A message carries the row its sender last touched; a read by key takes the message's row; a read with filters holds the rows whose state-variable filters match.
- **Activations:** the port, the current node, the rows held, the view of each (what was read plus its own pending writes), the pending writes, the locks held, the predicates decided, and the step that caused it. An activation is named causally: (port, the message that started it).
- **Locks:** row → the activation holding it. A read with `lock` takes the row's lock; an activation whose locked read or flush touches a row another activation has locked waits. A flush and the activation's end release every lock it holds. When a locked query gets its lock, it re-checks its filter on the committed row, as Postgres READ COMMITTED does; a row the re-check drops stays locked until the flush or the end. A waiter gets a free row's lock by a `pick` choice, even when it waits alone, so the grant is its own step; when several activations wait for it, the `pick` says which gets it. A flush takes no lock: it waits for a row it writes that another activation has locked, then commits and releases in its one step.
- **Transactions:** a `flush` node is one step that writes the activation's pending writes, checks each against its machine (from the row's committed value, to the written one), commits them and releases its locks. The SQLAlchemy pack maps both `Session.commit` and `Session.flush` to this one effect (`packs/python/sqlalchemy.toml:77-82`), and spec 6 says a flush ends the transaction. An exception that ends the activation drops its pending writes and releases its locks.
- **Isolation:** the step models READ COMMITTED only. Load refuses a model whose isolation setting says another level (F6).
- **Outside calls:** a `request` node, and any effect on a `named` target, sends to the outside and waits. The answer is an `env` choice: a return, or one of the call's `raises`. A send to a `named` target leaves the model and expects no answer. Because an activation waiting on an answer cannot step, a switch away from it is free.
- **Machine checks:** a write is legal when its machine has the transition (from, to). The transition's `by` records who makes the change, for readers; it is not part of the check. A write that can store several values (`FAILED if … else PENDING`) chooses one as a `data` choice.
- **Channels:** one per wire. A message is queued, then held by the activation it started, then acknowledged when that activation ends. A message is named causally: (sending activation, send node, occurrence).

**Predicates** are decided in one of three ways:

1. A predicate that compares a state variable (an obligation's or a filter's `compares` on a tracked field) is evaluated on the activation's view of its row, never chosen.
2. A `raises` predicate is an `env` choice: what an outside system or the database answers.
3. Every other predicate is a `data` choice, decided the first time a node reads it (a read's filter once for each committed row it could hold), and kept for the activation (and for the turn, inside a loop).

A loop whose body writes or sends turns once per row the activation held as the loop first turned (a read in its body does not change them), and a message sent in a turn carries that turn's row; any other loop's turns are `data` choices.

**Choices** (V5):

| Choice | Decides |
|---|---|
| `sched` | which activation moves, or which queued message is delivered |
| `env` | a redelivery while a message is held on an at-least-once wire, an outside call's answer, an actor's send to a port it drives |
| `data` | every other undecided predicate, and the value of a write that can store several |
| `pick` | which waiting activation gets a released lock |

**Schedule points** sit at every store read, write and flush, every send and outside call, and every lock request.

**Preemption** (V10, made precise): a `sched` or `pick` choice that moves another activation, or delivers a queued message, while the current activation can still step. A switch at a wait (an outside call, a lock) or at an end is free. The first choice tried is always the non-preempting one.

Worked through on the claim (my trace, not yet search output):

1. a1 reads PENDING.
2. Delivering the duplicate starts a2 while a1 can still step. That is the one preemption.
3. a2 reads PENDING, commits RUNNING, then waits on the S3 call.
4. a1 resumes for free and commits RUNNING over RUNNING.

The lost update needs no preemption:

1. a1 claims and waits on S3.
2. The clock fires, and `requeue_stuck` commits PENDING.
3. S3 answers, and a1 commits DONE over PENDING.

**Bounds**, each stated in every result:

- requests (route sends), commands and schedule firings, per actor: a client's sends, an operator's and a clock's, each actor's kind read from its ID;
- activations of one port at once, checked at the send or delivery that would start one;
- duplicate deliveries, of all messages together;
- preemptions;
- turns per loop, for a loop that does not turn once per row: a per-row loop is bound by the rows it holds;
- retries per message: the sends back to its own port along a message's line of senders, checked at its delivery.

A search bound removes the choices that would exceed it: at the turn bound, only a loop's way out is offered. That is not a violation. A preempting choice is tried after every non-preempting one. The hard caps, depth (the choices on one path) and configurations (those explored), end the whole search with `bound exceeded`, keeping the violations found so far. The acceptance bounds are 1 request, 1 schedule firing, 0 commands, 2 activations of a port at once, 1 duplicate, 1 preemption, 1 turn and 1 retry. These are spec 12.3's bounds plus the schedule firing that the lost update needs.

**The visited set** (V9) keys on the whole configuration, the budgets used, and the activation that ran last.

**Outcomes** (spec 12.4, V4):

| Outcome | When |
|---|---|
| model gap | a message that no case handles, or a write to a tracked variable while the activation holds no row of the write's store |
| deadlock | activations waiting on each other's locks: the wait that closes the cycle ends the run |
| illegal write | a write whose transition its machine does not have |
| zero-time cycle | an activation that comes back to a node within one step, with no choice between, or a configuration search reaches again on its current path (V11) |
| bound exceeded | a hard cap hit |

A violation is identified by (outcome, state variable, from, to, the writing effect). Search writes one minimized witness per violation under `.mental/runs/`. The minimizer keeps a deletion only while the run still ends in the same violation, the whole identity and not only the outcome kind and node; V14 is updated to say so.

**Commands** (exit codes as `mentalc`'s, G12):

- `mentalvm run [<run.json>]` follows a stored schedule, or else the first offered choice each time.
- `mentalvm search [bound flags]` runs with the acceptance bounds by default.
  - Exit 0 when nothing is found within the bounds.
  - Exit 1 with one witness per violation, or on `bound exceeded`.
- `mentalvm replay <run.json>` exits 0 when every choice is `matched`, 1 otherwise.
- Any input or usage error exits 2.

A run file holds the model's hash, the bounds, the schedule and the result, all by full ID (spec 12.6). The binding stays empty until some fact ties a condition to its configuration read.

**The trace** has one step per line: its kind, activation, entity, node, the state it reads and writes, and its causes. The causes are typed: program order, send→receive, write→read, write→write, and read→overwriting write.

### The fixed copies of report-jobs

`mentalvm/tests/report_jobs.rs` copies report-jobs, applies the fixes with `change(...)`, builds each copy with the `mentalc` binary and runs `mentalvm search`. It runs under `RUN_SLOW_TESTS`, like the existing heavy tests.

| Fix | The code after it |
|---|---|
| Claim | `report = s.get(Report, report_id, with_for_update=True)` |
| Requeue | `.with_for_update()` on `requeue_stuck`'s query |
| Worker | After the page loop, `current = s.get(Report, report_id, with_for_update=True, populate_existing=True)`, then `if current is None or current.status != ReportStatus.RUNNING: return` |

The worker's re-check holds the lock through the upload and the final commit, so `requeue_stuck` waits for it. Once the lock is granted, `requeue_stuck`'s filter no longer matches a DONE row.

Checked on 2026-12-10 by building copies with `mentalc build --llm replay=answers.jsonl`:

- **The claim fix alone** builds with `answers.jsonl` as it is.
- **Reassigning `report`** in the worker fix makes the checker find it ambiguous (`site-unresolved`), so the re-read takes a new name, `current`.
- **Reading `current.status` unguarded** leaves `current` a `Report | None` to the checker, so the test names no stored field and search takes the re-check as a free `data` choice: the both-fixed search then found 7 lost-update violations (checked 2026-12-11). `current is None or` narrows `current`, as the claim's own test does for `report`.
- **With both fixes**, stage 4 asks things `answers.jsonl` lacks: the names of the two new predicates and of the requeue query's renamed ones, a vocabulary whose quote of `requeue_stuck`'s query still stands, and summaries of `generate_report` and `requeue_stuck` over their new nodes.

The test therefore merges a hand-written fixture, `mentalvm/tests/data/report-jobs-fixed-answers.jsonl`, into that copy's `answers.jsonl`: it drops each line whose role and subject a fixture line answers, then appends the fixture, since the replay backend refuses two answers to one task. A replay file may hold hand-written answers (spec 9.3), each checked like any other, so no LLM is called.

### Failure paths

- **Stage 5:** F3's pack error, and link's invariant below.
- **`mentalvm`:**
  - **Load:** F6.
  - **Hard caps:** F9.
  - **The minimizer** never writes a witness it has not replayed (F10).
  - **Writes** never leave a half-written run file (F12).
  - **Step invariants** are asserted: a message is acknowledged once, every flushed write is checked against its machine, and each cycle of waits ends the run as it closes. A lock is released only by its holder by construction: a release frees only the releasing activation's rows.
- **Link's invariant:** stage 3 gives every entry a provided port (`extract/src/mechanical/entities.rs:191-226`), and a required port on an entry exists only for a send that resolved to an extracted entry. So link never misses, and stage 5 asserts that with an `expect` naming the invariant, not a diagnostic that no input could reach.

## Decisions

| Decision | Reason | Whose call |
|---|---|---|
| What "clean" means: search reports every violation, finds both races before any fix, only the lost update after the claim fix, nothing after both | Search should find what is there, not one named race; both races are real | owner, 2026-12-10 |
| Characteristics and input classes are deferred to the milestone whose views first show them; drivers send one message per port and lazy `data` choices cover every input class | Naming classes needs a stage 2 fact nothing records; nothing in milestone 5 reads the names | owner, 2026-12-10 |
| The fixes use row locks, not conditional updates | No stage 2 or 3 change, milestone 3 already tests the claim lock, and the interpreter needs locks anyway (`L` in spec 12.1) | owner, 2026-12-10 |
| Stage 5 goes in `mentalc`, `mentalvm` reads files only | Link needs the packs; `fixed-crate-graph` forbids `mentalvm` reading them | mine: the only way the crate graph allows |
| One spec for the whole milestone, with plan checkpoints | Stage 5 and `mentalvm` meet only at the acceptance test; splitting them would leave stage 5 with no consumer | mine |
| A deadlock is found when a wait closes a cycle of waits, not when nothing else is enabled | Actors can always send in the step (bounds are search's), so "nothing else enabled" never holds; the activations of a cycle can never step again, so ending the run there loses nothing | mine, from task 7 |
| A flush takes no lock of the rows it writes | It commits in its one step, so a lock it took would be released in the same step; the cost is that a deadlock between a flush of several rows and a locked read is not found, which report-jobs cannot show: its one multi-row flush, `requeue_stuck`'s, meets workers that each lock one row, so no cycle forms | mine, from task 7 |
| A waiter gets a free row's lock by a `pick`, even alone; a row the re-check drops stays locked | The grant is the waiter's own step, so the trace and the preemption count see it; Postgres keeps the lock of a row its re-check skips until the transaction ends | mine, from task 7 |
| A flush is one step that writes, commits and releases, and waits for a row another activation has locked | The pack maps `commit` and `flush` to one effect and spec 6 says it ends the transaction; waiting is what an `UPDATE` does in Postgres, and without it the requeue lock would not stop the worker's write | mine, after the builder check |
| An outside call waits for its answer, an `env` choice | P's rule that an activation runs until it must wait; it makes the claim race need one preemption, as spec 12.3's bounds say | mine, after the builder check |
| A write is checked against its machine by (from, to) only; `by` is for readers | The machine is the variable's lifecycle; who made a change does not make it legal or illegal | mine, after the builder check |
| A violation is (outcome, state variable, from, to, writing effect), and the minimizer keeps that whole identity | So one race's several violations stay apart and a witness cannot shrink into another violation's | mine, after the builder check |
| The worker fix tests `current is None` before `current.status` | Unguarded, the checker types `current` as `Report \| None`, so stage 2 ties the test to no field and search finds 7 lost updates after both fixes; the guard is what a strict type checker asks of the code anyway | mine, from task 13; queued for the owner |
| The report-jobs searches take turns: a static mutex is held through each of the three tests | One search takes about 10 GB, and the three tests keep the plan's names and fail apart; the cost is that the claim-fix test searches the unfixed copy again for its witnesses (about a minute in release) | mine, from task 13 |
| The test finds `mentalc` beside `CARGO_BIN_EXE_mentalvm` | The test binary itself lives under `target/<profile>/build/`, not `deps/`, with this Cargo; `mentalvm`'s binary is always in `target/<profile>/`, where `cargo build -p mental-mentalc` puts `mentalc` | mine, from task 13 |
| The lost update is every illegal status write by `…-status-1`, `…-status-2` or `requeue_stuck`'s write, from any state: 8 violations after the claim fix, not only the final effects' writes from PENDING | Search found these 8 once the claim was locked, and each witness is a real lost update: a worker or requeue overwrites a status another activation set; F13 and the test pin all 8 | mine, from task 8; queued for the owner |
| `mentalvm`'s `run` row searches `.mental/model/`, which mentalc's `run` row writes first; on a fresh clone it exits 2, saying to run `mentalc build` | Making the row build first changes CLAUDE.md, `principles.toml` and the alpha answers, which the owner settles | mine, from the review after task 12; queued for the owner |
| Stage 5 runs right after stage 3, and its records are kept apart from stage 4's | Stage 4 would otherwise name the actors, and report-jobs' recorded answers have no such task | mine, while planning |
| Only task slots state `delivery` | Nothing sends to a schedule, so a schedule's delivery would be read by nothing | mine, while planning |
| The worker fix reads the row again into `current` | Reassigning `report` makes it ambiguous to the checker (`site-unresolved`, run 2026-12-10) | mine, while planning |
| The run-file reader is fuzzed by property tests, not cargo-fuzz | The project has no cargo-fuzz or nightly toolchain; `exhaustive-testing` accepts a property-based test | mine, while planning |
| A missing provided port in link is an `expect`, not a diagnostic | No input can reach it (Failure paths); `exhaustive-testing` turns an unreachable branch into an assertion | mine, after the builder check |
| Load refuses an isolation level other than READ COMMITTED | The step models only that level; running another as READ COMMITTED would give wrong outcomes silently | mine, after the builder check |
| Load refuses a behavior the step cannot follow: `raises` on a node that is not a schedule point, out-edges other than one `true` and one `false` (a condition), one `iterate` and one `done` (a loop; a loop that is not per-row and has no predicate has only `iterate`), one plain or `raise` edge (an exit), or one plain edge and one `raises` edge per exception (any other node), or a loop that decides two predicates | An answer to a condition's `raises` would be spent at the next schedule point and raise there, and a missing edge would end the activation silently; report-jobs has none of these | mine, from task 6's review |
| Load refuses a write to a tracked variable that no read by key, no insert into its store and no loop over held rows before it binds to a row | Such a write has no row to check its machine on, so an illegal write would pass unseen; report-jobs writes only after a read by key or inside a loop over held rows | mine, from task 6's review |
| A write to a tracked variable while the activation holds no row of the write's store ends the run as a `model gap` that names the write; spec 12.4 and the glossary's model gap widen to say so in Task 12 | Load's check is path-blind: a read by key on a message with no row (an actor's request, such as retry's) or with a row of another store holds nothing, and a write after it has no row to check its machine on; going on would put a phantom row in the write's store and let an illegal write pass unseen; a new outcome kind would name the same thing, a model that does not give the step what it needs | mine, from task 6's re-review; queued for the owner |
| An effect on a `named` target is an outside call; a send to one leaves the model | Report-jobs has none; this keeps one rule for every outside call | mine, after the builder check |
| An effect on a `config` target is an outside call: the worker's S3 upload on `config:reports-bucket` waits for its answer as an `env` choice | The bucket is configuration, not a model entity, so nothing inside the model answers the call | mine, from task 6's review; queued for the owner as Q6 |
| No stub entities | Report-jobs has no required port that leads outside: an outside call sits on its config port, and its outcomes are already `raises` predicates, decided as `env` choices | mine, from the built model (research §3) |
| No `assumption` records | Nothing produces one yet; the kind arrives with its first producer | mine |
| A schedule's send gets a required port in stage 3 | So every wire runs from a required port, as spec 7's wire ID expects | mine |
| `acks_late` means at-least-once whatever the broker | No Redis pack exists, and an unacknowledged message is redelivered on Redis after the visibility timeout and on RabbitMQ when the worker's connection drops | mine |
| Store-decided exceptions (`IntegrityError`) are free `env` choices | An over-approximation that only adds runs that roll back; checked by the exact violation set of F13 | mine |
| Configuration conditions are `data` choices per activation; the run's binding stays empty | No fact ties `if WEBHOOK_URL:` to its configuration read; spec 10.2 is updated to say so | mine |
| Retries stay a `data` choice | Binding `max_retries` to "retries exhausted" needs a stage 2 fact nothing records | mine |
| Turns and retries are bounds, not free data | Free choices would repeat a configuration on the search path and read as a zero-time cycle | mine |
| A filter on an untracked field (`updated_at < cutoff`) is a `data` choice per row | Nothing marks it as time; F-S5's "time conditions are env choices" becomes this in spec 12.2 | mine |
| The visited key adds the last-run activation to V9's budgets | Whether the next switch is a preemption depends on it (research §4) | mine |
| A configuration search reaches again on its current path is a zero-time cycle, its witness the path and the choice that came back | A loop whose predicate is chosen false and whose `done` edge leads back to it with no schedule point between asks for the same choice again: the step stops at that choice before its own check, and load accepts the graph | mine, from task 8's review |
| Depth stays out of the visited key | A hard cap ends the whole search instead of pruning one path, so a configuration first reached deeper hides nothing | mine, from task 8 |
| An actor's kind comes from the end of its ID; load refuses another | The send bounds are per kind, and close writes only `actor:client`, `actor:operator` and `actor:clock` | mine, from task 8 |
| The turn bound drops a firing that passes it, and a firing that ends the run is always reported | Turns are known only once the choice is fired; the loop's way out then remains | mine, from task 8 |
| A loop's turns add up over its activation's whole life, so a loop that does not turn once per row, inside one that does, gets `turns` in all and not per row | Counting per row would need the outer loop's row in the count; this way search explores less and never reports a violation that cannot happen | mine, from task 8's review |
| A `data` choice names the predicate it decides and, for a read's filter, the row | Without them a choice stored for one filter or row equals another's after a model change (a reordered filter, a row a new filter skips), and replay would call it `matched` | mine, from task 9 |
| Replay skips a stored choice that is not enabled and goes on with the next; it is `infeasible` when the configuration offers the same decision with other values, its activation waits for a lock, or it redelivers a message a channel still holds, and `diverged` otherwise | The claim witness on the locked claim then reads `infeasible` while the second activation waits at its read (F13), and a deleted or reordered choice reads `diverged` | mine, from task 9 |
| When replay's run goes on past the schedule, its last choice, if `matched`, becomes `diverged` and its outcome is `None` (`Replayed.outcome` is an `Option`, not the plan's `Outcome`) | A run that has not ended has no outcome, and a replay must not read as all `matched` when it no longer reproduces the run's end (spec 12.3) | mine, from task 9 |
| `replay(program, schedule, bounds)` takes the search bounds and ends a run as `run` does: the hard caps apply, a choice a cap stopped is `diverged`, and nothing offered is a normal end; the run file stores the bounds (task 11) | Actors can always send, so with *nothing enabled* as its end a run that ended normally never replayed to all `matched` (F11) | orchestrator ruling, task 9 review |
| `run` goes on with the first choice the search bounds offer, the non-preempting one first, and stops at the hard caps; search's turn bound is left to the depth cap | Actors can always send, so the first *enabled* choice would send until the depth cap and no run would end normally; the turn bound is known only after a firing | mine, from task 9 |
| `assert_witness` sits in `replay/tests.rs`, as the step's test helpers sit in `step/tests.rs`; search's own helper calls it and also checks that the bounds offer each witness choice | One replay check for every witness, without dropping search's check of its bounds | mine, from task 9 |
| `minimize(program, schedule, violation, bounds)` takes the search bounds, and its round cap `max_rounds` is one of them: 100 at the acceptance bounds, flag `--max-rounds`, ending in `Cap::Minimize` | A minimized witness keeps search's violation and stays within the bounds' budgets, though, as with replay and `run`, its run is not held to search's turn bound; one set of bounds holds every cap the CLI sets | mine, from task 10 |
| A shortened schedule runs on the shared run loop: a stored choice the bounds offer fires and one they do not is skipped, then the first choice they offer, the non-preempting one first, until the run is as long as the shortened schedule; a deletion is kept when that run ends in the violation, and the run's choices become the witness | Filling a skipped choice in its own slot mostly refires the deleted choice and leaves every later one a slot late, so no report-jobs witness shrank; skipping lets the rest line up again, and the length limit keeps each kept witness shorter and stops the first offers, which ignore the turn bound, from running on to the depth cap. On report-jobs at the acceptance bounds 6 of 11 witnesses shrink, the claim race from 58 to 23 choices with its one preemption | orchestrator ruling, task 10 review |
| A round is one pass, left to right, and the cap counts the last round, which deletes nothing; at the cap the minimizer gives the shortest witness it found, and `explore` keeps it and reports `Cap::Minimize` unless a search cap ended the search first | A minimizer that ran out still holds a witness that reproduces; dropping it would hide a violation search found | mine, from task 10 |
| Candidates are not ranked: the first deletion that reproduces is kept, and V14 no longer ranks by unforced choices, preemptions and `env` faults | A greedy loop that keeps the first deletion that reproduces never holds two candidates at once, so a ranking would have nothing to choose between | mine, from task 10 |
| The minimizer replays its input and its result and refuses one that does not reproduce (`NotReproduced`); `explore` treats that as an invariant of its own witnesses (`expect`) | Search and replay step the same `initial`, `enabled` and `fire`, so a witness of search's that does not reproduce is a `mentalvm` bug, not an input to report | mine, from task 10 |
| A run file holds only a run that ended: `RunResult` is a violation by its identity, a bound exceeded with its cap, or a normal end | Search's witnesses end in their violation and `run` always ends; a replay that has not ended has no result to store | mine, from task 11 |
| Run files are indented JSON (`serde_json`'s pretty form) with a final newline; choices are written as the model's records are: kebab-case, externally tagged, absent options left out. The reader takes any layout, and a file it reads writes back byte for byte in the writer's layout | A witness of 20 to 60 choices is read and diffed by people, and a refusal's line then points at one part of it | mine, from task 11 |
| `from_json`'s refusal gives the line, the column and serde's message, then says to write the run again with `mentalvm search` or `mentalvm run` or correct it there; the CLI adds the path | `LoadError`'s form: where, what and how to proceed; the reader does not know the path | mine, from task 11 |
| The model hash is FNV-1a 64 over each file of `FILES` in order, each as a present mark, its length and its text, or an absent mark; a file outside `FILES` does not count. Not blake3 ([G7](../../../guidelines/README.md#g7-stable-hashes)), as the plan set: `mentalvm` depends on no hashing crate; with a `shortcut:` note in `run.rs` | The hash covers exactly what `load` reads, and the lengths keep text moved between files apart | mine, from task 11 |
| `from_json` keeps the model hash it reads; the caller (the CLI, task 12) compares it with `model_hash` of the model and reports a change | The reader does not see the model, and F11 asks that a changed hash be reported, not refused | mine, from task 11 |
| A witness's file name is the slugs of its identity's parts (the kind, the variable's last segment, from, to, the effect's last segment) joined by `--`, cut to fit 255 bytes, then `--`, an FNV-1a hash of the identity's JSON in hex, and `.json`: before the extension only `a-z`, `0-9` and `-`, starting with a letter | A value is text from the analyzed code and may hold `/`, `..` or NUL; slugs alone collide (`A b` and `a-b`) and a cut drops the difference, so the hash keeps names apart up to a 64-bit collision, which the CLI should treat as an internal error | mine, from task 11 |
| A run file holds a message chain up to 39 activations deep: serde_json's reader stops at 128 nested levels and each activation in a sender chain adds three, while its writer has no limit; an `answer`'s activation and a row (a `data` or `pick` choice's) sit one level deeper than a move's, so 40 fits in a move and not in every choice. The CLI (task 12) reads each run file back before the rename and reports a deeper chain as an error that names the bound; serde_json's `unbounded_depth` stays off and the format stays as it is | The acceptance bounds stay far below 39, though a raised `--retries` could reach it; an unbounded reader overflows the stack on hostile input, and refusing at write time keeps the reader's advice to write the file again true | mine, from task 11 |
| The reader refuses a run file whose binding is not empty | No fact ties a condition to its configuration read yet, so a binding could only be ignored | mine, from task 11 |
| The write to a temporary file and the rename, and the test of an injected write failure (F12), are the CLI's (task 12); `run.rs` touches no file | The library keeps file access to `cli.rs` and `main.rs` | mine, from task 11 |
| `Outcome` and `Gap` no longer derive `Serialize` and `Deserialize`, and `Counts` does not | No file holds them: a run file stores a violation's identity; the CLI adds them if its JSON output needs them ([G14](../../../guidelines/README.md#g14-serializable-types-are-contracts)) | mine, from task 11 |
| No identity map: a re-read returns the committed value | The smallest sufficient model; the real fix uses `populate_existing=True` to match | mine |
| The WebAssembly job and tests (V16, V25) wait for a viewer; the library keeps no file, clock, thread or environment access outside `cli.rs` and `main.rs`, which the reviewer checks: `clippy.toml` lists no disallowed methods today | The viewer was deleted (spec 13, Later); the tests would have no consumer | mine |
| `mentalvm` keeps its results in `.mental/runs/` and never writes `diagnostics.jsonl` | Each tool writes only its own files | mine |
| `mentalvm`'s commands have no `--json` form in milestone 5, against [G13](../../../guidelines/README.md#g13-json-out-toml-in-no-yaml); the human output and the run files are the interface, and `--json` comes with the MCP tools of the debugger (milestone 7, spec 14.2) | No consumer reads `mentalvm`'s output as data before an agent drives it, and the run files already hold every result as JSON; a JSON view now would be a contract nobody uses | mine, from task 12 |
| `run` and `search` hold an exclusive lock on `.mental/runs/.lock` (std's `File::try_lock`) for their whole write; a second `mentalvm` exits 2 at once instead of waiting | Without it, one search removed another's live temporary file, so both failed with the wrong advice; refusing keeps a scripted loop from hanging, and the lock file is never removed, so every process locks the same file | mine, from task 12 |
| The fixes are not checked against a real Postgres | That needs a database service; milestone 1 ruled that out (research §5) | mine |

## Out of scope

- Characteristic and input-class records; stub entities; `assumption` records; heuristic links.
- The conditional-update fix and a rows-affected fact.
- A worker crash followed by a redelivery: the original activation always keeps running.
- Binding `max_retries`, configuration reads, and store-decided exceptions to the facts that decide them.
- Linking a witness to the static prediction it confirms. The static checks keep saying "prediction:".
- Levels on a trace (milestone 6), the debugger, MCP tools.
- Partial-order reduction, symmetry reduction, sampling, fingerprints (V15, V18).
- The WebAssembly CI job and tests (V16, V25).
- A real-database check of the fixes.
- Index::escaping's walk of an endless loop's dead else branch, and machines.rs's Cover, both left from milestone 4.
