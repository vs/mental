# Research: milestone 5, running the model

Date: 2026-12-10. Labels: **[V]** read on the page, run locally or read in local source; **[I]** inferred; **[K]** already in this repository's docs.

## 1. What milestone 5 asks for

- The milestone table: "Link, load, close; characteristics, the input classes of each port; `mentalvm` with concrete runs, search, replay, the minimizer". Acceptance: "search confirms the duplicate claim with a witness; after the fix a fresh search is clean"; no LLM (`docs/specification/14-version-one.md:27`) [K].
- R6: "Given the report-jobs model, when search runs, then it confirms the duplicate claim with a replayable witness; and given the claim fixed in the code, then a rebuild and a fresh search within the same bounds report no violation" (`docs/alpha/specification.md:19`) [K].
- Spec 10 (link, load, close), spec 12 (`mentalvm`) and the accepted guidelines `docs/guidelines/mentalvm.md` (V1 to V25) are the design this milestone builds. Spec 12.3's acceptance bounds: "1 request, 2 activations of a port at once, 1 duplicated delivery and 1 preemption" (`docs/specification/12-mentalvm.md:44`) [K].
- The semantics study already worked through the report-jobs race in each mode, including a conditional-update fix that replays to `diverged` and a `with_for_update` fix that replays to `infeasible` (`docs/research/model-interpreter-semantics/report.md`) [K].

## 2. The code today

- **Crates.** The workspace has `model`, `extract`, `mentalc` (`Cargo.toml:6`) [V]. The principle `fixed-crate-graph` already names the edge `model <- mentalvm` and says `mentalc` and `mentalvm` share only files, but its `components` list is `[model, extract, mentalc]`, since `mentalvm` is not an alpha component yet (`docs/alpha/principles.toml:790-798`) [V]. `semantics-stay-in-the-step` is inactive until milestone 5 [V].
- **Format.** `model/src/jsonl.rs:12` holds `FORMAT_VERSION = 5` and the reader that checks `model/format.json` against it (`:24-41`), which `mentalvm` can reuse through its `model` dependency [V].
- **Entities.** `EntityKind` is `Service { unit }` or `System` (`model/src/record/mechanical.rs:54-59`); no actor or stub kind exists [V]. `Kind` has no `wire`, `actor`, `characteristic` or input class (`model/src/id.rs:13-61`), though spec 7 lists their IDs (`docs/specification/07-model.md:16-21`, `:61`) [V].
- **Pack meanings.** A setting's `means` is a closed enum with one value, `Isolation` (`model/src/record/pack.rs:172-175`), read from the declaration's `means` (`extract/src/pack.rs:346`) [V]. The Celery declaration matches `task_acks_late` (`packs/python/celery.toml:54-57`) with no `means`; its task and schedule slots (`:7-23`) state no delivery [V].
- **Locks.** The SQLAlchemy declaration already reads a lock from `s.get(..., with_for_update=True)` (`packs/python/sqlalchemy.toml:24`) and from `.with_for_update()` on a query (`:32-54`) [V]. Milestone 3 tests the claim fix statically: `mentalc/tests/report_jobs.rs:413-433` applies `change(...)` to `src/app/tasks.py` and expects the claim's move `Guarded` and `requeue_stuck`'s race still predicted [V].
- **Static checks.** `extract/src/checks/` predicts `move-race` and `state-stranded`; their messages start "prediction:" until `mentalvm` confirms them (`docs/specification/08-mechanical-model.md:64`) [V]. `mentalc/src/stage4/checks/reach.rs` is crate-private and BDD-based; `mentalvm` cannot reuse it under `fixed-crate-graph` [V].
- **Build output.** `mentalc/src/build.rs:19-26` lists stage 3's files; the build writes every file through `*.partial` and a rename (`mentalc/src/repo.rs`) [V].

## 3. The report-jobs model, as built

Built with `cargo run -p mental-mentalc -- build --llm replay=answers.jsonl` in `examples/report-jobs` on 2026-12-10: "mechanical model: entities 5, stores 2, ports 15, state variables 2, machines 1, predicates 24, behaviors 6, moves 6" [V].

- **Entities:** `reports/api`, `reports/command`, `reports/scheduler`, `reports/worker` (services) and `reports/db` (system) [V].
- **Required ports** are of three kinds: on an `entry` (each `.delay`, and `self.retry`), on a `store`, on a `config` [V]. An outside call (`s3.put_object`, `requests.post`) is no port of its own: its effect sits on the config port it reads (`reports/worker/port:config-reports-bucket`, `…/port:config-webhook-url`) [V]. So there is no required port that a stub entity could close, and the outside call's outcomes are already predicates.
- **The scheduler's send** is a node with `starts`, `reports/scheduler/beh:requeue-stuck/n:task-app-tasks-requeue-stuck`, and no required port, unlike every other send [V].
- **Predicates** come from four sources [V]:
  - `raises`: 6, an exception out of a call (each `.delay`'s `OperationalError`, the commit's `IntegrityError`, `ClientError`, `Retry`);
  - `obligation`: conditions such as `report.status != PENDING`, `report is None`, `WEBHOOK_URL`;
  - `filter`: a query's filter, such as `Report.status == RUNNING` and `Report.updated_at < cutoff` in `requeue_stuck`;
  - `turns`: a loop's turn, three of them; `while True` has none.
- **The two races** (`examples/report-jobs/src/app/tasks.py`) [V]:
  - the claim: `s.get` at `:28`, the test at `:29`, the write at `:31`, the commit at `:32`, with nothing in the store between read and commit;
  - the lost update: `requeue_stuck` reads RUNNING rows at `:69-70`, writes PENDING at `:72`, commits at `:73`, while `generate_report` writes DONE (`:57-59`) or FAILED/PENDING (`:50-52`) from what it read at `:28`.
- **Delivery:** `celery.conf.task_acks_late = True` (`tasks.py:15`); the broker is Redis (`pyproject.toml:14`, `tasks.py:14`) [V].

## 4. Prior art

### Search and preemptions

- **What a preemption is.** CHESS: "A context switch … is preempting if the running thread is enabled at the schedule point, otherwise it is nonpreempting"; a switch at a block or an end is free ([Musuvathi & Qadeer, PLDI 2007](https://www.cs.columbia.edu/~junfeng/08fa-e6998/sched/readings/context-bounding.pdf)) [V]. Mapped onto Mental [I]: starting another activation while the current one can step costs one, as creating a thread does in CHESS; `env` and `data` choices are not switches and get their own budgets. If starting an activation were free, the claim race would need 0 preemptions, so the definition changes what "1 preemption" means.
- **Where schedule points go.** Every store read and write is a shared access and needs a schedule point; scheduling only at sends, as P does, makes read-then-claim atomic and hides the race. Coyote also schedules at reads and writes ([TraceCycleReducer.cs](https://github.com/microsoft/coyote/blob/main/Source/Core/Runtime/Scheduling/Reducers/TraceCycleReducer.cs)) [V].
- **The visited set.** Plain bounded DFS with "stop if visited" is unsound: "the same state can be visited at different depths"; the sound fix stores the budget used with the state ([Udupa, Desai, Rajamani, MSR-TR-2011-5](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-11.pdf)) [V]. ICB stays sound by running every execution with i preemptions before any with i+1 (PLDI 2007, Algorithm 1) [V]. V9 already keys on the remaining budgets [K]; whether the next switch is a preemption also depends on which activation ran last, so that belongs in the key too [I].
- **Partial-order reduction** interacts "subtly" with context bounds ([MSR-TR-2007-12](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/tr-2007-12.pdf)) [V], which supports spec 12.3's choice of none.
- **Cost.** Executions grow polynomially in program length and exponentially in the preemption bound; most bugs need a bound of 1 or 2 ([Thomson, Donaldson, Betts, TOPC 2016](https://www.doc.ic.ac.uk/~afd/papers/2016/TOPC.pdf)) [V].

### Minimizing a witness

- DEMi runs ddmin over external events, then internal deliveries, then message contents, reaching 1 to 4.6 times the optimum ([NSDI 2016](https://cs.nyu.edu/~apanda/assets/papers/nsdi16.pdf)) [V].
- Tinertia coarsens interleavings to fewer preemptions; "the locations of preemptive context switches point to the cause of the bug" ([Jalbert & Sen, FSE 2010](https://doi.org/10.1145/1882291.1882302)) [V].
- QuickCheck/PULSE shrinking stalls when a smaller case passes by chance ([Claessen et al., ICFP 2009](https://www.cse.chalmers.se/~nicsma/papers/finding-race-conditions.pdf)) [V]; Mental's replay is deterministic, so V14's one-deletion-at-a-time loop does not stall [I].

### Replay on a changed model

- Coyote matches by operation number and aborts on any mismatch ([InterleavingStrategy.cs](https://github.com/microsoft/coyote/blob/main/Source/Core/Testing/Interleaving/InterleavingStrategy.cs)) [V]. DEMi matches a pending message by a fingerprint and skips a recorded one that is absent [V]. DORA replays a recording on a modified program and classifies each divergence ([ASPLOS 2013](https://www.cs.columbia.edu/~nieh/pubs/asplos2013_dora.pdf)) [V].
- For Mental [I]: name a choice by causal identity, not position. An activation is (port, the message that caused it); a message is (sending activation, send node, occurrence). A creation counter shifts when a fix changes creation order; a causal name does not, and two orders reaching the same state give the same names, so no renaming is needed for the visited set.

### Data choices

- P explores every value of `$`/`choose` ([P manual](https://p-org.github.io/P/manual/expressions/)) [V]; Alloy 6 keeps non-`var` relations constant within a trace ([Alloy 6](https://alloytools.org/alloy6.html)) [V]; generalized symbolic execution initializes inputs lazily, "as needed" ([Khurshid, Păsăreanu, Visser, TACAS 2003](https://doi.org/10.1007/3-540-36577-X_40)) [V].
- For Mental [I]: decide a predicate the first time a node reads it and keep the value within its scope (an activation, and a turn inside a loop). Lazy deciding gives category-partition's `[if]` cut for free: a split happens only on predicates reached ([Ostrand & Balcer, CACM 1988](https://faculty.cc.gatech.edu/~harrold/6340/cs6340_fall2009/Readings/ostrandCategoryPartition88.pdf)) [V].

### The database

- Postgres READ COMMITTED: an `UPDATE` that finds its row changed by a concurrent transaction waits for it, and if that one commits, "the WHERE clause is re-evaluated" on the new row version; `SELECT … FOR UPDATE` locks the rows until the transaction ends ([Postgres docs](https://www.postgresql.org/docs/current/transaction-iso.html)) [V]. An `UPDATE` takes the row's lock too, so a flushed write waits for a row another transaction has locked [V].
- The anomaly is the lost update, P4 = r1[x] w2[x] w1[x] c1, which READ COMMITTED allows ([Berenson et al.](https://arxiv.org/abs/cs/0701157); [Jepsen P4](https://jepsen.io/consistency/phenomena/p4)) [V].
- A trace that explains the race needs an anti-dependency edge (a read, then the write that overwrites what it read); happens-before alone lacks it ([Elle](https://arxiv.org/abs/2003.10554)) [V].
- The smallest sufficient model [I]: a row holds one committed value; a read returns it; an ORM write lands at flush or commit (the model already places it there); a locked read and a flushed write take the row's lock until commit or rollback; a locked query re-checks its filter when the lock is granted. There is no identity map: a re-read returns the committed value. In real code the worker's re-check needs `populate_existing=True` to get that.

### Delivery

- `task_acks_late`: the message is acknowledged "after the task has been executed" ([Celery configuration](https://docs.celeryq.dev/en/stable/userguide/configuration.html)) [V]. On Redis, a message not acknowledged within the visibility timeout goes back on the queue and can run "again, and again" ([Celery Redis guide](https://docs.celeryq.dev/en/stable/getting-started/backends-and-brokers/redis.html)) [V]; redelivery happens when the worker "loses the message before acknowledging" ([Celery FAQ](https://docs.celeryq.dev/en/stable/faq.html)) [V]. With early acks (the default) a message is acknowledged on receipt, so nothing is redelivered [V].
- For Mental [I]: a message is queued, then delivered and held by an activation, then acknowledged when that activation ends. On an at-least-once wire, redelivery is an `env` choice while the message is held. The original activation keeps running, which is how the visibility timeout makes the claim race. Duplicating at send time would also allow redelivery after the acknowledgement, which is wrong.

### Traces

- OpenTelemetry spans carry a parent plus links for causes that are not parent-child ([OTel traces](https://opentelemetry.io/docs/concepts/signals/traces/)) [V]; P's JSON trace puts a vector clock on every entry ([P JsonWriter.cs](https://github.com/p-org/P/blob/master/Src/PChecker/CheckerCore/Runtime/Logging/JsonWriter.cs)) [V]. A step with typed cause edges (program order, send→receive, write→read, write→write, read→overwriting write) is enough; vector clocks can be derived from them [I].

## 5. Options

### Which fix the acceptance test applies

| | Row locks | Conditional updates |
|---|---|---|
| Fixed code | `s.get(..., with_for_update=True)` on the claim; `.with_for_update()` on `requeue_stuck`'s query; the worker re-reads its row under a lock and returns unless it is still RUNNING | `UPDATE … WHERE status = 'PENDING'` with a rows-affected check, and the same on RUNNING for the final writes |
| `mentalvm` | a lock table, a re-check of the filter on grant, a flushed write taking the lock | an atomic compare-and-set |
| Stages 2 and 3 | no change: the pack reads both locks today (`sqlalchemy.toml:24`, `:32`) | a new fact tying the rows-affected count to the test of it, a pack rule for `Query.update`'s result, format 6 |
| Replay of the stored claim witness after the fix | `infeasible`: the second activation's read waits | `diverged` at the second claim |
| Docs | spec 12.3 and V22 name the conditional update and change | match |

The owner chose row locks (2026-12-10).

### Characteristics and input classes

Naming input classes mechanically needs a stage 2 fact recording which handler parameters each test reads; nothing records it today [V]. A driver needs no names: it sends one message per port, and each test that reads no stored state becomes a lazy `data` choice, which reaches every class. The owner deferred the records (2026-12-10).

### The visited set

Keying on the full configuration plus the budgets used and the last-run activation is V9's rule plus one field: sound, simple, and slower than ICB's level-by-level order [I]. ICB order would also make the first witness have the fewest preemptions, but the minimizer already gets there [I]. The key stays exact.

### Checking the fixes on real code

The F-L7 harness (`docs/research/abstraction-function/experiments/README.md`) runs rq against fakeredis; it has no Postgres and does not run report-jobs [V]. Checking the lock fixes against a real Postgres needs a database service, which milestone 1 ruled out of scope (no Docker) [K]. The fixes rest on the Postgres rules above.
