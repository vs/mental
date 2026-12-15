# Glossary

Each word Mental uses has one meaning, defined here, and the [specification](specification.md) uses it in that sense. A term marked *Later* is planned in the specification but not yet in the code.

Most examples come from [`examples/report-jobs`](../examples/report-jobs/): an API accepts report requests, stores a `PENDING` row in Postgres and queues a Celery task through Redis. Workers take tasks, build a CSV, upload it to S3 and mark the row `DONE`.

**Contents:** [the whole idea](#the-whole-idea) · [structure](#structure) · [state](#state) · [facts](#facts) · [behavior](#behavior) · [levels](#levels) · [how a record is known](#how-a-record-is-known) · [building](#building) · [running](#running) · [debugging](#debugging) · [tools and products](#tools-and-products) · [words with several meanings](#words-with-several-meanings)

## The whole idea

| Term | Definition |
|---|---|
| **System** | The software being studied, with the people and outside services it talks to. |
| **Model** | A description of the system that a program can run: a set of records compiled from a repository into `.mental/model/`. It says what exists (entities, ports, wires), what is remembered (stores, state variables) and what can happen (behaviors). It holds named conditions and classes of input, never real values. |
| **Record** | One item of the model, one line of a JSONL file such as `port.jsonl`. Every record has an ID; most have an anchor. |
| **Run** | One execution of the model by `mentalvm`. Given the model, the bounds, the binding and the schedule, a run always produces the same trace. |
| **Trace** | The output of a run: the ordered steps that happened, with what caused each. |
| **Scenario** | A situation in plain words that someone wants to see, such as "the first upload fails, the retry succeeds". It is not a record; a run file plays it. |
| **Finding** | Something the tools report as wrong, such as a race, an illegal write or a stranded state. A finding of `mentalc`'s static checks is a **prediction** and says so; a run that reaches it is its witness. |

## Structure

**Entity.** Anything with a boundary that takes part in an interaction, one line of `entity.jsonl`. Four kinds: a *service*, an outside *system*, an *actor* and a *component*. *Test:* if you can ask "what goes in and out of it?", it is an entity.

**Service.** An entity that runs the code. It holds one build unit's entry points of one kind, each as a provided port: `api` (routes), `worker` (tasks), `scheduler` (schedules) or `command` (commands). When two units have entry points of that kind, the name adds the unit's slug (`api-web`).

**Outside system.** An entity of kind `system` that holds stores the code reaches, such as `reports/db`, which holds the `report` and `order` stores. An outside service that no store stands for, such as S3, is reached by an outside call.

**Actor.** An entity under the system that starts interactions from outside, on the provided ports no wire reaches: `reports/actor:client` drives the routes, `reports/actor:operator` the commands and `reports/actor:clock` the schedules. A kind with no port left to drive gets no actor.

**Component.** A box of a build unit's modules that services use: `{"component": {"unit": …, "modules": […]}}`, as `reports/component:app-models`. A module two services share sits in one component both use, so components sit outside services. Stage 6 splits a unit into one component per module that holds a flow or a stored class; stage 4's group task merges and names them.

**Instance.** One running copy of an entity. Version one runs each entity as one instance with the entity's ID; how many activations of a port run at once is a search bound. An instance at a level is something else (see [Debugging](#debugging)).

**Port.** A named point on an entity's boundary that one kind of interaction passes through. Nothing enters or leaves an entity any other way. Others start interactions at a *provided* port and the entity answers; there is one per entry point. The entity starts interactions at a *required* port; there is one per store, configuration read, entry point or named target its handlers' own effects touch, recorded as the port's `on`. The word means what it means in UML and "ports and adapters", not a TCP port number.

| Port | Kind | What it stands for |
|---|---|---|
| `reports/api/port:create-report` | provided | the route `POST /reports` |
| `reports/api/port:store-report` | required, on the store `reports/db/store:report` | `create_report`'s reads and writes of `Report` |
| `reports/api/port:entry-task-app-tasks-generate-report` | required, on the task's entry point | `generate_report.delay(report.id)` |
| `reports/worker/port:config-reports-bucket` | required, on a configuration read | the bucket the upload names |

**Wire.** A connection from a required port to a provided port, one line of `wire.jsonl`. Stage 5 writes one per required port on an entry point, to that entry point's provided port: `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`. Its match is `exact`.

**Delivery.** How often a wire hands over each message: `at-most-once` (may be lost, never repeated) or `at-least-once` (may arrive twice, never lost). The packs give it. A Celery task is at-most-once unless the setting `task_acks_late = True` makes it at-least-once. A route is at-most-once, since a client's retry is a new request.

**Message.** One unit of interaction along a wire: a request to a route, a task, a schedule's firing, a command.

**Channel.** A wire's messages in a run: *queued* until delivered, then *held* until the activation it started ends. Under at-least-once delivery a held message can be redelivered.

**Slot.** A place where a framework calls your code, matched by a pack rule. FastAPI owns the router; your handler fills the slot for `POST /reports`. Entry points are found through slots.

**Trigger.** What starts a provided port's behavior, from its entry point's kind: a `request` (a route), a `message` (a task), a `schedule` or a `command`. A person can always make a request or run a command, and a schedule always comes again; a message exists only if the system sends it.

## State

**Store.** Data that outlives one interaction, one line of `store.jsonl`. In version one the stores are the stored classes, as `reports/db/store:report` in the outside system `db`.

**Stored class, stored field.** A class whose instances an ORM keeps in a store, as SQLAlchemy keeps `Report`, and the attributes it keeps (`stored.jsonl`). Its fact names its *unique* fields, which no two rows may share (`id`, `idempotency_key`), and its version column, if any.

**State variable.** A stored field that code tests, in a condition or a query filter, and that changes after its row is created (`state_var.jsonl`). *Example:* `reports/db/store:report/var:status`. A field only tested is a key; one only written is output.

**Lifecycle machine.** The legal changes of one state variable (`machine.jsonl`): its values, the transitions between them and the write that makes each. It is derived from the write sites and the tests before them. *Example:* `PENDING → RUNNING → DONE`, `RUNNING → FAILED`, `RUNNING → PENDING` on retry. A write that is no transition is an **illegal write**.

**Transition, way in, exit.** One legal change of a machine: *from* a value, from *any* value when no test before the write established one, or from *none* for an insert; *to* the value written, or to an unknown value; *by* the write effect. The transitions to a state are its *ways in*, those from it its *exits*. *Example:* `create_report`'s insert is the way into `PENDING`; the claim is its only exit.

**Stranded state.** A state a row can enter and never leave: after some way in, no exit is sure to happen, because each needs a message the system may never send. The check reports it as `state-stranded`. *Example:* `create_report` commits a `PENDING` row and then fails to queue its task. `FAILED` is not stranded, because its exit is a command a person runs.

## Facts

What stage 2 extracts from the code, each a record with an anchor.

**Reference site.** A place where the code names something (`site.jsonl`): an import, a call, a decorator, a base class, the receiver of an attribute write, a function handed to outside code (an *escape*), or the type an `except` clause catches. *Example:* the three `s.commit()` calls of `generate_report` are `reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0` to `-2`.

**Outcome of a site.** *Resolved:* a definition in the repository. *External:* outside the repository, with its package and where the type checker found it, such as `Session.commit` in `sqlalchemy.orm.session`. *Unresolved:* the type checker cannot say, with a reason from a closed list.

**Resolution report.** A build's sites counted by outcome and kind, with the unresolved ones by reason, in `.mental/resolution.json`. *Example:* report-jobs' 140 sites: 28 resolved, 105 external, 7 unresolved.

**Entry point.** Where outside code calls the repository, found through slots (`entry.jsonl`): a `route`, a `task`, a `schedule` or a `command`.

**Route.** An entry point an HTTP request reaches: its handler, method, path as the decorator writes it, and **router** (the app or `APIRouter` it is registered on). *Example:* `POST /reports` on the router `app` of `app.api`.

**Effect.** An action that reaches outside the function (`effect.jsonl`): `read`, `write`, `flush`, `send`, `request`, `clock` or `random`, with what it touches, its values, timeout and exceptions.

**Insert.** A write that adds a row: its argument is a call of a stored class, as `session.add(Report(…))`, or a name bound once to one. It carries each stored field's starting value, given by keyword, by position through the repository's own constructor, or by the column default.

**Pending write, flush.** The two parts of a write through an ORM. A *pending write* changes an object in memory: an assignment to a mapped attribute, or `session.add`. A *flush* sends the session's pending writes to the store and ends the transaction: `session.commit()`.

**Obligation.** Something in a function's code that a summary must cover (`obligation.jsonl`): each operand of a condition, each loop, each `except` handler, each exit (`return` before the end, `raise`, `break`, `continue`). With the effects, they let the checks tell whether an LLM-written summary left something out.

**Comparison.** What a test compares: a stored field, an operator (`eq`, `ne`, `lt` and so on) and the members or literals it compares with. *Example:* `report.status != ReportStatus.PENDING` compares `Report.status` `ne` `PENDING`. A condition has one; each filter of a query has one.

**Flow.** Where each effect, obligation and call of one function sits (`flow.jsonl`): its statements reduced to those facts, nested and ordered as in the code. A behavior is built from its handler's flow.

**Call.** A call from one of the repository's functions to another (`call.jsonl`).

**Configuration read.** A read of an environment variable or setting the code depends on (`config.jsonl`), as `WEBHOOK_URL`. A read with a default everywhere gets the warning `config-optional`.

**Setting.** A library option the code fixes to a value and a pack rule gives meaning (`setting.jsonl`). *Example:* `task_acks_late = True` makes delivery at-least-once.

**Tracked field.** The fact a state variable is derived from: the field, every test of it and every write to it (`field.jsonl`).

**Accessor.** A method whose whole body assigns a parameter to a field or returns a field. A write or test through an accessor is recorded at the caller.

## Behavior

**Behavior.** What one provided port does when a message arrives (`behavior.jsonl`): a graph of nodes, joined by edges that a condition's outcome, a loop's turn or an exception guards. It may carry a **summary** of named cases, which stage 4 writes and checks against the graph.

**Node.** One action inside a behavior, for one fact: an effect node (`read`, `write`, `flush`, `send`, `request`, `clock`, `random`), a `call` of a repository function, or an obligation node (`condition`, `loop`, `handler`, `exit`). *Example:* `reports/worker/beh:generate-report/n:callee-s-get`. A node is part of a behavior; a step is an event in a run.

**Predicate.** A named yes-or-no fact tied to a fork in the code (`predicate.jsonl`): an operand of a condition, a comparison in a query's filter, whether an effect raises one exception, or whether a loop takes another turn. *Example:* `reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366` is `(req.end - req.start).days > 366`. Its ID comes from the code's symbols; stage 4 adds a readable name.

**Decides.** The predicates whose value becomes known at a node: a condition decides its own, a read those of its filters, an effect whether it raises, a loop whether it turns again. The interpreter never uses a predicate before the node that decides it.

**Guard.** The condition on a case, a formula over predicates with `!`, `&`, `|` and parentheses. People read `!range-too-large & key-seen`; the stored form uses full IDs: `!reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366 & reports/api/pred:app-api-create-report-condition-existing`.

**Case.** One named part of a behavior's summary: a name, a guard that picks its paths, and the nodes those paths **reach**. An effect or exit node is in a case's *reaches* when every feasible path the guard allows reaches it; a condition, loop or handler node is when some path does. Every node is in some case's *reaches*. The case with no guard is the *otherwise* case, covering every path no other guard allows. *Example:* `reports/worker/beh:generate-report/case:upload-failed-orders`.

**Input class.** A group of input values that behave alike, such as "a range longer than 366 days". The model reasons about classes, not values. In version one a class is a predicate's value, chosen in a run.

**Move.** The nodes that make one change to shared state (`move.jsonl`), up to its *closing node*, which sends the write to the store: the flush, for a pending write. *Example:* in `generate_report`, "read the row, test `PENDING`, write `RUNNING`, commit" is the **claim**, `reports/worker/beh:generate-report/move:callee-s-commit-0`.

**Verdict.** A move's atomicity, computed from evidence; nothing declares it. *Atomic:* nothing else can enter between its reads and write. *Guarded:* the store refuses a write that would break what was read. *Non-atomic:* it reads, decides in the program, then writes unconditionally, and another activation can get in between.

**Evidence.** What the code does to make a move atomic, from a closed list: the transaction's *isolation* level, with where it came from (a setting, or the database's default); a *lock* (`with_for_update()`) on a read; a *conditional* update (`UPDATE … WHERE status = 'PENDING'`); a *version* column; a *unique* field a read filters by.

**Isolation level.** How much one transaction sees of others: `read-uncommitted`, `read-committed`, `repeatable-read`, `serializable` or `autocommit`. Under `repeatable-read` and `serializable` a transaction guards a move on one row: the second writer gets a serialization error. Under the others it guards nothing. With no setting, the level is the database's default: `read-committed` for Postgres.

**Race.** Two activations touch the same state, at least one writes, and no evidence orders them. A non-atomic move whose state another activation can change in between is the prediction `move-race`.

## Levels

**Level.** One reader's way of describing a run, with its own steps and words (`level.jsonl`). The levels, from the top: *outcome*, *goal*, *activation*, *move*; `mentaldbg` adds the *effect* level, where each step stands for itself. One step at a level stands for several below it. Opening an entity to see its parts is not a change of level.

**Closing rule.** When one step of a level ends, stated in terms of what the model has. *Example:* an activation closes when its message is handled; a move closes at its closing node.

**Subject.** A state variable with a lifecycle machine, such as `reports/db/store:report/var:status`. Outcomes and goals are stated about subjects; a project with none builds only the activation and move levels and warns `levels-no-subject`.

**Rest state.** A state of a subject, other than none, that only an actor's request leaves: `DONE`, which nothing leaves, and `FAILED`, which only the operator's retry leaves.

**Step class.** A kind of step at one level, identified by code names (`step_class.jsonl`). Stage 4 gives each a verb-first name and a "so that" sentence.

- An *outcome* class is a subject and one of its rest states (`reports/level:outcome/class:report-status-done`).
- A *goal* class is an actor and the port it drives, and holds every activation the request causes down the wires (`reports/level:goal/class:client-api-create-report`).
- An *activation* class is a port and a sequence of moves that one path of its behavior closes.

**Step map.** Which lower classes make up each upper class: each class's `children`. *Example:* the goal "Request a report" holds the activation classes of `create-report` and `generate-report`.

**Changes.** The state transitions a class's lower steps may make. A move's come from its machine; an upper class's are the union of its children's. *Example:* `DONE→RUNNING` is in no class's changes, so a run that makes it fails the run check.

**Support step.** A move outside the cone of influence of every subject, such as a heartbeat, listed as `support` on the move level. A view folds it behind a count.

**Charter.** What a level is for: its readers and its question. Stage 4 writes it. *Example:* the move level's readers are "Developers chasing a concurrency problem".

**Ladder.** The levels of one model with their charters, step classes and step map. A *ladder strategy* is a way of building it. Version one builds with `closing-rules`; the others were measured and not chosen ([findings, section L](findings.md#l-ladder-strategies-on-rq)).

**Cut.** What a view shows of one run: steps that cover the run once, high everywhere and opened where something is wrong.

**Abstraction function.** The rule that computes upper state from lower state. In version one a subject's upper state is its state variable's value.

**Assumed level.** A level below the effect that the repository does not contain: a library's inside, the runtime, the operating system. A pack stands for it.

**Term.** A word of the project's own language (`term.jsonl`): `{id, sense, call}`, anchored where the code uses it. All the terms make up the project's **vocabulary**, which stage 4's vocabulary task writes and every later name draws on. *Example:* `reports/term:report`, "A request for a CSV of the orders between two dates, and the file built for it."

## How a record is known

**Anchor.** The link from a record to the code that justifies it (`anchors.jsonl`): file, line range and the quoted text. Checked against the file, an anchor is *exact*, *moved* (the quote stands at other lines) or *broken* (`anchor-broken`).

**Grounded.** Anchored to evidence about the real system: source, build files, lockfiles. Where evidence is missing, the model has a gap and says so.

**Source.** What made a record. A fact's `source` is the `extractor` or a `pack` rule. An LLM-written name, summary, term or charter carries `call`: the hash of its accepted answer in the call ledger. *Later:* a **provenance** for every record: `inferred`, `attested`, `assumed`, `observed` or `hypothetical`.

**Semantic ID.** A record's identity, as a path of what the thing is: `reports/worker/beh:generate-report`. Each segment names its kind by a prefix (`beh:`), except an entity directly under the system (`reports/worker`). IDs come from names in the code, never from positions or the LLM, so a rebuild keeps them. Stored records always use the full ID.

**Assumption.** *Later.* A record that a predicate got a value by default, with the reason and the alternatives. Flipping it re-runs with the other value.

## Building

**Stage.** One of the six parts of `mentalc build`: build model, facts, mechanical model, LLM, link-load-close, levels. Stages 5 and 6 run right after stage 3, so stage 4 can name what they derive.

**Build model.** How a project is built, read before anything else: its build units with their source roots, Python version, pins and environment (`build_unit.jsonl`, `pin.jsonl`).

**Build unit, pin.** A build unit is one part of a project built on its own: a directory with a `pyproject.toml`, or each member of a uv workspace. A **pin** is a package at an exact version that `uv sync` installs for the unit. That covers its dependencies and its default groups (`[tool.uv] default-groups`, else `dev`), and none of its own extras.

**Extractor.** A deterministic program that reads build files and code and writes facts. Extractors never guess.

**Gap.** Something unknown that could change the model: an unresolved site, a call into a package with no pack, a missing module. A gap *counts* when an entry point can reach it.

**Gate.** The check after the facts and before the first LLM call: a build with a counting gap fails, one diagnostic per root cause (`pack-missing`, `site-unresolved`), each with its fix. *Later:* an acceptance in `mentalc.toml` that turns a gap into a visible assumption.

**Mechanical model.** The model after stage 3, built from facts alone: entities, ports, behaviors, predicates, machines, and moves with verdicts. The interpreter runs it; the LLM only names and summarizes what is in it.

**Pack.** A model of a library, framework or database in the model's own format: what `session.commit()` does, how Celery delivers a task, Postgres' default isolation level. Only `mentalc` writes packs; they are data and never execute. The model lists the packs it used in `pack.jsonl`.

**Declaration.** In version one, the hand-written file a pack is generated from, one per package in `packs/python/`. It lists the package's symbols, each with what it is (a slot, an effect, a store, a type, a configuration read), and is checked against the installed library. A database's declaration, as `postgres.toml`, names only its default isolation level.

**Pack type.** A type a pack defines because the library builds it at run time, such as what `boto3.client("s3")` returns, with its member `put_object`.

**Selector.** Where a pack rule takes a value from the code at a site: `arg:0` (the first argument), `kw:timeout` (a keyword argument), `receiver`.

**Pack store.** A directory of packs laid out by package, exact version, format version and generator hash. The *project store* is `.mental/packs/`; the *user store* is `packs/` in the **Mental folder** (`$MENTAL_HOME`, else `~/.mental`). A stored pack never changes.

**Task, answer, role.** A task is one request to the LLM that `mentalc` writes: its role, prompt, inputs and answer schema. The **role** is one of `vocabulary`, `name`, `summarize`, `step`, `charter`, `group` or `repair`. An answer becomes part of the model only after it passes the checks.

**Unit.** What one stage 4 answer settles: the vocabulary, one record's name, one behavior's summary, one step class's name, one level's charter or one build unit's group. A unit with no passing answer after 3 repairs is **unchecked**, an error such as `summary-unchecked`.

**Repair.** The task sent again when an answer fails a check, naming exactly what failed.

**Round.** The tasks of a build that are ready at once. The `api` backend sends a round as one batch.

**LLM backend.** What turns a task into an answer, picked with `mentalc build --llm`: `agent-cli` (the default: the user's Claude Code, one headless `claude -p` per call), `agent` (the coding agent pulls tasks with `mentalc task next` and `mentalc task submit`), `api` (Anthropic Message Batches) or `replay=<file>` (answers from a file, as tests use). `--offline` answers from the cache only.

**Call ledger.** `.mental/calls.jsonl`: one line per LLM call, with role, model, template hash, task and answer hashes, tokens and cost. Accepted answers are kept in `.mental/answers/` and cached in `.mental/cache/`.

**Footprint.** The slug words of a record's own ID and of what it touches: its stores with their fields, the ports its nodes use, the values they write. A name may use a term or code name only if the record's footprint holds every word of it, or if no record's footprint does. *Example:* while "S3" is a term, the name "Fetch a report from S3" fails for `reports/api/port:get-report`.

**Link, load, close.** Stage 5. *Link* writes the wires. *Load* runs each entity as one instance. *Close* adds the actors, so the model runs on its own. *Later:* drivers with input classes, and **stubs** that answer the required ports leading outside.

**Diagnostic.** One reported item from a build, in `.mental/diagnostics.jsonl`: a gap, a failed check, a prediction. Its stable code, such as `module-missing`, decides whether it is an error or a warning.

**Reference model.** The records an example system must build to, in `examples/<system>/model/`. Tests compare a build with it and never write it.

## Running

**Interpreter.** `mentalvm`: runs the model one step at a time. It never reads source code.

**Configuration.** The whole state of a run at one moment: each store's rows, the live activations and where each stands, each wire's channel, the held locks, and the budgets the bounds count.

**Step.** One thing happening in a run: one choice fired, one line of the trace.

**Activation.** One execution of one behavior, started by one message. It runs until its message is handled, and a wait inside it does not split it.

**Choice.** A point where more than one thing could happen next. There are four kinds:

- `sched`: which activation moves or which message is delivered;
- `env`: an actor's send, a redelivery or an outside call's answer;
- `data`: a predicate's value or a written value;
- `pick`: which waiting activation gets a free row's lock.

**Outside call.** A send that leaves the model and waits: a `request` node, or an effect on a named or configured target, such as the worker's S3 upload. Its answer (a return or one of its raises) is a choice.

**Schedule point.** Where a run may switch to another activation: every store read, write and flush, every send and outside call, every lock request.

**Preemption.** A switch away from the activation that ran last while it could still step. A switch while it waits, or after it ends, is free. Search bounds how many preemptions a run has. *Example:* the duplicate claim needs one: the second `generate_report` reads `PENDING` before the first commits `RUNNING`.

**Turn.** One pass through a loop's body. A loop whose body writes or sends turns once per row its activation holds. Any other loop's turns are choices, and search bounds them.

**Schedule.** The list of choices a run made. Replaying a schedule reproduces the run.

**Run file.** A run as JSON, in `.mental/runs/`: the model's hash, the bounds, the binding, the schedule and how it ended. `mentalvm search` writes one per witness, `mentalvm run` writes `run.json`, and `mentaldbg save` writes one where it is told.

**Binding.** What a run fixes before it starts: values of predicates a scenario pins down. It is empty in version one, because no fact yet ties a condition to its configuration read.

**Bounds.** The limits of a search: requests, schedule firings, commands, activations of a port at once, duplicates, preemptions, turns and retries, with the caps `--max-depth` and `--max-configurations`. Results always state them. The defaults are the *acceptance bounds*.

**Violation.** How a run can end badly: a **model gap** (a message no wire takes, or a write while the activation holds no row of the store), a **deadlock**, an **illegal write** or a **zero-time cycle**.

**Bound exceeded.** The result when a hard cap is hit (depth, configurations, minimizer rounds). It says nothing about the model and is never reported as "none within these bounds".

**Witness.** A run found by search that ends in a violation, minimized and written to `.mental/runs/` for replay. *Example:* two activations of `generate_report` both read `PENDING` before either writes `RUNNING`.

**Replay verdict.** The result of replaying a run file on a changed model, per choice. *Matched:* the model still enables the choice there, and it fires. *Infeasible:* the run still reaches the choice's place, but the model no longer allows it there (after the claim takes a row lock, the second read waits for it). *Diverged:* the choice no longer lines up with the run.

**Run check.** At each level, every transition a step makes must be in the changes of a class the step can belong to. `mentalvm replay --level` names the highest level that fails. The **map check**, `mentalvm check`, runs the run check over every sequential run: one send per actor kind, one activation per port, no redelivery, no preemption, and an actor sends only when every goal is at rest.

**Edit.** *Later.* A change to the model or state for one run only, such as flipping an assumption: how "what if" is asked.

**Property.** *Later.* A statement about every run, written in one level's words, that search or a prover checks. It is *safety* ("at most one worker holds a report") or *liveness* ("every requested report ends `DONE` or `FAILED`"); an **invariant** is a safety property about state. Only an unbounded result resting on records that over-approximate the code is called a **proof**.

## Debugging

**Session.** A project's one shared debugging state in `mentaldbg`: the open run, the position, the level, the breakpoints, the notes and the focus. It is computed from the journal on each action and never stored. The person at the terminal and the coding agent act on the same session.

**Journal.** `.mental/session.jsonl`: one entry per line, each with its `seq`, who acted (`person` or `agent`) and the action that changed the session, such as `open` or `level`. Actions that only show something, such as `where`, are not journaled.

**Position.** The step of the open run the session stands at, from 0, before anything has fired, to the run's length.

**Instance (at a level).** The one step at a level that a run's lower steps make up: a goal instance `g1`, an activation `a3` or a move instance `a3.2`. It completes at its last step, and `mentaldbg` navigates from one completion to the next.

**Focus.** The ID the last `cd` went to, which `ls`, `show` and breakpoints read IDs from.

**Breakpoint.** A condition `continue` stops at: a variable's value, a transition, a node or move, or `violation`.

**Fork.** A run made by `choose` or `flip`: the open run's choices up to a step, then another choice, then the first choice offered each time.

**View state, skin, zoom.** *Later*, for the viewer. View state is how a run is shown and never what it computes. The skin is how entities and events look, apart from layout. Zoom opens an entity (space), a step (time), a message's nesting (layers) or its content (data).

## Tools and products

| Term | Definition |
|---|---|
| **`mentalc`** | The compiler. Reads a repository and packs, writes the model, asks an LLM backend for names and summaries and checks every answer. |
| **`mentalvm`** | The interpreter. Reads a model and run files, writes run files and traces. Also the product's published name. |
| **`mentaldbg`** | The debugger. Holds the session for the terminal and, over MCP, the coding agent. |
| **Mental** | The product family built on the three tools: *Mental for Claude Code*, *Mental for Codex*, *Mental Desktop*; also the project's name in these docs. |
| **Viewer** | *Later.* A graphical front end of `mentaldbg`. |

## Words with several meanings

| Word | Meaning in Mental | Not this |
|---|---|---|
| **Port** | an interaction point on an entity's boundary | a TCP port number |
| **Level** | one reader's way of describing a run: outcome, goal, activation, move | an isolation level; a message's nesting (a layer) |
| **Instance** | a running copy of an entity | an instance at a level (`g1`, `a3`) |
| **Unit** | a build unit | a stage 4 unit, which one answer settles |
| **Configuration** | the whole state of a run at one moment | a configuration read in the code |
| **Step** | one event in a run | a node (part of a behavior); a step class |
| **Model** | the compiled description of the system | an LLM (always "LLM" or "LLM model ID") |
| **Trace** | the output of a run | a distributed-tracing span; "script", the visual script of a view |
| **Task** | a request from `mentalc` to an LLM | a Celery task (always "Celery task") |
| **Check** | a rule an answer, the model or a run must pass | a test in the repository |
| **`mentalvm`** | the interpreter, in a command; the product, in its published name | `mentalc`, the compiler |
