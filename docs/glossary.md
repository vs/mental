# Glossary

The words Mental uses, with one precise meaning each. The [specification](specification.md) uses them exactly as defined here.

Most examples come from the sample repository in [`examples/report-jobs`](../examples/report-jobs/). In it, an API accepts report requests, stores a `PENDING` row in Postgres and queues a Celery task through Redis. Workers take tasks, build a CSV, upload it to S3 and mark the row `DONE`.

**Contents:** [the whole idea](#the-whole-idea) · [structure](#structure) · [ports in depth](#ports-in-depth) · [state](#state) · [behavior](#behavior) · [levels](#levels) · [how a record is known](#how-a-record-is-known) · [building](#building) · [running](#running) · [showing](#showing) · [tools and products](#tools-and-products) · [words with several meanings](#words-with-several-meanings)

## The whole idea

| Term | Definition |
|---|---|
| **System** | The software being studied, together with the people and outside services it talks to. |
| **Model** | A description of the system that a program can run. It is a set of records, compiled from a repository. It says what exists (entities, ports, wires), what can be remembered (stores, state variables) and what can happen (behaviors). The model is *not* the code and holds no real values: it holds named conditions and classes of input. |
| **Record** | One item of the model, one line in a file: an entity, a port, a predicate and so on. Every record has an ID, an anchor and a provenance. |
| **Run** | One execution of the model by the interpreter. Four things identify it: the model version, the binding, the schedule and the edits. Given those four, a run always produces the same trace. |
| **Trace** | The output of a run: the ordered list of steps that happened, with what caused each one. It is what you watch and step through. |
| **Scenario** | A situation in plain language that someone wants to see, such as "the first upload fails, the retry succeeds". A scenario is turned into a binding; it is not a record of the model. |
| **Finding** | Something the tools report as wrong or unknown: a race, a write the lifecycle forbids, input nothing handles, a gap in the model. A finding of a static check is a **prediction**, and says so, until a run confirms it with a witness. |

## Structure

**Entity.** Anything that has a boundary and can take part in an interaction. An entity has ports on its boundary and, optionally, an interior made of smaller entities.

- *Examples:* the `api` service, a worker process, the Postgres server, the `reports` table, the user, the function `create_report`, a lock.
- *Test:* if you can ask "what goes in and out of it?", it is an entity.

**Service.** *Decided by the owner, 2026-12-08.* An entity that runs the code. In stage 3 a service holds the entry points of one kind in one build unit, each as a provided port: `api` (routes), `worker` (tasks), `scheduler` (schedules) or `command` (commands), with the unit's slug added when two units have entry points of that kind (`api-web`). Its required ports are what its handlers' own effects touch (a store, a configuration read, an entry point it starts, or a literal it names) and each entry point its schedules start.

**Boundary and interior.** The boundary is the set of an entity's ports. The interior is what is inside: child entities and the wires between them. A *closed* entity shows only its boundary. An *open* entity shows its interior too. Opening an entity must explain every one of its ports: each port is connected to something inside, or the gap is reported.

**Type and instance.** A type is a kind of entity described once, such as "Celery worker". An instance is one concrete copy that exists in a run. Version one runs each entity as one instance, with the entity's ID. Runs act on instances.

**Port.** A named point on an entity's boundary through which one kind of interaction passes. See [Ports in depth](#ports-in-depth).

**Wire.** A connection between two ports. Two kinds:

- An **assembly wire** joins a required port of one entity to a provided port of another entity beside it. *Example:* the API's `db` port to Postgres's `sql` port.
- A **delegation wire** joins a port on an entity's boundary to a port of something inside it. *Example:* host port 8000 to the container's port 8000, and that to the route `POST /reports`.

A wire also carries a **channel**: how messages travel on it. A channel is ordered or unordered, may lose messages, may deliver one twice, and may have a size limit. *Example:* the wire from Redis to the workers is at-least-once (it may deliver a task twice) because the code sets `task_acks_late = True`.

*Decided for milestone 5:* stage 5 writes one assembly wire per required port on an entry point, from that port to the entry point's provided port, as `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`. Its match is `exact`, and its channel is its delivery.

**Delivery.** *Decided for milestone 5.* How often a wire hands over each message: **at-most-once** (a message may be lost, never repeated) or **at-least-once** (a message may arrive twice, never lost). It comes from the packs, never a guess. *Example:* a Celery task is at-most-once, since a worker acknowledges it on receipt; `task_acks_late = True` makes it at-least-once. A route is at-most-once: a client's retry is a new request.

**Message.** One unit of interaction passing through a port and along a wire: an HTTP request, a SQL statement, a task, a function call. A message has a schema (its fields) and may be nested in layers (HTTP inside TLS inside TCP).

**Adapter.** A change of a message's form on a wire that keeps no state and maps one message to one message, such as Docker's port mapping. Anything that keeps state, such as TLS termination, is an entity.

**Boundary entity.** An entity that sits on another entity's edge and stands in front of what is inside: a load balancer, gateway or proxy. It sits on the smallest entity that contains everything it fronts.

**Facet.** One of two containment trees over the same instances. The *logical* facet says what a thing is part of (system → service, and the components a service uses). The *physical* facet says where it runs (host → container → process). **Allocation** links them: "the `api` service runs as the process in container `api`".

**Actor.** An entity outside the code that starts interactions: a user, an operator, a clock. An actor's behavior is not compiled from code; it is a list of what the actor *may* do. *Decided for milestone 5:* an actor is an entity under the system that drives at least one provided port: `reports/actor:client` drives the routes, `reports/actor:operator` the commands and `reports/actor:clock` the schedules.

**Component.** *Decided for milestone 6.* A box of a build unit's modules that services use, stored as an entity `{"component": {"unit": …, "modules": […]}}` under the system, as `reports/component:app-models`. A module shared by two services sits in one component that both use, so a component is not inside a service. Stage 6 splits a unit into one component per module that holds a flow or a stored class, and stage 4's group task merges them and names each.

**External.** An entity outside the repository that the code calls: S3, a payment API. It is modeled by a pack when one exists, otherwise by a stub.

## Ports in depth

**Definition.** A port is a named point on an entity's boundary through which exactly one kind of interaction passes. A port has:

- an **owner**: the entity it belongs to;
- a **direction**: *provided* (others start interactions here; the entity answers) or *required* (the entity starts interactions here; someone else answers);
- a **protocol**: the rules of the interaction, such as an HTTP route, SQL, a Celery task, a function call;
- a **message schema**: what the messages contain.

Everything that enters or leaves an entity passes through one of its ports. There is no other way in or out.

**Why the model needs ports.** Without ports, "the worker talks to the database" is a line between two boxes, and nothing says where that line attaches, what flows through it or what replaces the database when it is missing. Ports give each interaction a fixed attachment point with a name. That makes four things possible:

1. **Behavior has a home.** What an entity does is described per provided port: "when a message arrives *here*, this happens".
2. **Wiring can be checked.** A required port must be wired to a provided port with a matching protocol, or it is reported as open.
3. **Parts can be swapped.** Replace Postgres with a stub, or put a load balancer in front of a service: the ports stay, only the wires change.
4. **Zoom keeps its bearings.** A port keeps its identity when its owner is opened or closed, so a message can be followed from outside to inside.

**Why this word.** The term comes from component models in software and systems engineering: UML 2 and SysML call the interaction points of a component *ports*, hardware modules have ports, and "ports and adapters" (hexagonal architecture) uses the word the same way. It is *not* a network port number. A TCP port such as 5432 is one detail of one protocol; in Mental it would be an attribute of a port, not the port.

**Rules of thumb for what counts as a port.**

- A **provided port** per entry point: one per HTTP route, per task a worker consumes, per CLI command, per scheduled job, per public function of a library.
- A **required port** per distinct thing the code calls outside itself: one per database, per queue-and-task, per bucket, per external API.

**Examples.**

![Ports on a service. A client reaches the service through its provided port POST /reports. The service reaches the outside only through four required ports: a database port wired to the SQL port of Postgres, a storage port wired to the object API of an S3 bucket, a queue port wired to a Redis queue, and a repository port wired to the files of a Git repository.](images/ports.svg)

| What the code does | Required port (on the caller) | Provided port (on the other side) | Wire | Message |
|---|---|---|---|---|
| **Database access.** `s.query(Report)…`, `s.commit()` | `reports/api/port:db`, protocol SQL | `postgres/port:sql` on the Postgres entity. Inside Postgres, the tables `reports` and `orders` are stores | found from the SQLAlchemy pack rows; carries a transaction | one SQL statement: a read or a write of named columns |
| **Object store access.** `s3.put_object(Bucket, Key, Body)` | `reports/worker/port:storage`, protocol S3 API | `s3/port:objects` on the external S3 entity; the bucket is a store | found from the bucket name; HTTPS underneath | one `PutObject` with a key and a body; the answer is success or `ClientError` |
| **Queue access.** `generate_report.delay(id)` | `reports/api/port:enqueue-generate-report` | on the worker: the provided port `task:generate_report`. Redis sits between them as an entity with a queue | matched by task name; the channel may duplicate | one task message with the report ID |
| **Git repository access.** A tool runs `update-ref` or reads `.git/objects` | `tool/port:repo`, protocol "Git repository files" | on the repository entity: `repo/port:refs` and `repo/port:objects`. Refs and objects are stores | file system calls on a directory | "read ref `main`", "write object", "lock, then rename `main.lock`" |
| **An incoming HTTP request** | on the client: a required port for the call | `reports/api/port:post-reports`, protocol HTTP route | a delegation chain: host port → container port → server → route | `POST /reports` with a JSON body and an `Idempotency-Key` header |
| **A function call** | the call site | the function's parameters and return value form its provided port | the call | arguments in, a return value or an exception out |

In the Git example the repository is an entity even though it is "just a directory". It has a boundary (the files tools agree to touch), state (refs, objects) and rules (a ref changes through a lock file). Modeling access as a port is what lets two tools writing the same ref show up as a race.

**Related terms.**

- **Open port:** a required port that nothing in the model is wired to. Closing the model gives it a stub.
- **Exposure:** whether a provided port can be reached from outside the system (`external`) or only from inside (`internal`). It is decided from infrastructure files and framework rules, never guessed.
- **Trigger:** (decided by the owner, 2026-12-08) what starts a provided port's behavior, from its entry point's kind: a `request` (a route), a `message` (a task), a `schedule` or a `command`. A person or a client can always make a request or run a command, and a schedule always comes again; a message exists only if the system sends it.
- **Slot:** a place in a framework's model where the framework calls your code. FastAPI owns the socket and the router; your handler fills the slot for `POST /reports`. Slots are how provided ports are found.
- **Route:** an entry point an HTTP request reaches: its handler, its method, its path as the decorator writes it, and its **router**, the object it is registered on, such as a `FastAPI` app or an `APIRouter`. *Example:* `POST /reports` on the router `app` of `app.api`. The full path, with the router's prefix, is composed only when a client is linked to the route.

## State

**Store.** An entity that holds data which outlives a single interaction: a table, a queue, a bucket, a file, a cache. In stage 3 the stores are the stored classes, as `reports/db/store:report` in the outside system `db`; buckets and queues become stores in stage 5, once the configuration and the broker that name them are bound.

**Stored class, stored field.** *Decided by the owner, 2026-12-08.* A class whose instances an ORM keeps in a store, as `Report` is by SQLAlchemy's declarative base, and the class attributes it keeps. Its `stored` fact names its *unique* fields, which no two rows may share (`id`, `idempotency_key`), and its version column, if it has one.

**State variable.** A stored field that code tests, in a condition or a query filter, and that changes after its row is created. *Example:* `reports.status`, one value per row, read to decide whether to work and written in four handlers. A field that is only tested is a key, and one that is only written is output; neither is a state variable.

**Lifecycle machine.** The legal changes of one state variable: its values, the allowed changes between them, and the write that makes each. It is derived from the write sites and the tests the code makes before them, so it states what the code relies on. *Example:* `PENDING → RUNNING → DONE`, `RUNNING → FAILED`, `RUNNING → PENDING` on retry. A write that is not a legal change is an **illegal write**.

**Transition, way in, exit.** *Decided by the owner, 2026-12-08.* One legal change of a machine: *from* a value, from *any* value when no test before the write established one, or from *no row* for an insert; *to* the value written, or to an unknown value; *by* the write that makes it. The transitions to a state are its *ways in*; those from it, its *exits*; a transition from any value is an exit of every state, and one from a value to that same value is neither an exit nor a way in, though the atomicity check still counts it. *Example:* `create_report`'s insert is the way into `PENDING`; the claim is its only exit.

**Stranded state.** *Decided by the owner, 2026-12-08.* A state that a row can enter and never leave: it has exits, and after some way in none of them is sure to happen, because each needs a message the system may never send. *Example:* `create_report` commits a `PENDING` row and then fails to queue its task; only that task's message moves the row on. `FAILED`, whose exit is a command a person runs, is not stranded.

**Mechanism.** A recurring arrangement that keeps a promise for other code: a lock, a connection pool, a retry policy. A *known* mechanism comes from a pack (Celery's retry policy). An *improvised* one is built by hand in the code and shows up as a move. *Example:* the worker reads `status`, checks for `PENDING` and writes `RUNNING`; the column is being used as a lock, called a **claim**, and the move's verdict says whether the claim is safe.

**Invariant.** A statement about state that must hold in every reachable state, written in the words of one level. *Example:* "a report is delivered at most once".

## Behavior

**Behavior.** What one provided port does when a message arrives. Every provided port has exactly one behavior. It exists at two levels of detail:

- **Summary:** a list of cases.
- **Full:** a graph of nodes joined by guarded edges, close to the statements of the code.

The summary must agree with the full graph; a check enforces it.

**Node.** One action inside a behavior, standing for one fact: an effect (`read`, `write`, `flush`, `send`, `request`, `clock`, `random`), a `call` of a function of the repository, or an obligation (`condition`, `loop`, `handler`, `exit`). A reply is a route's `exit`, and a lock is a `read` that locks. *Example:* `reports/worker/beh:generate-report/n:callee-s-get`, the read on line 28.

**Case.** One named part of a behavior's summary: a name, a *guard* that picks the paths it stands for, and the nodes those paths **reach**. An effect or exit node is in a case's *reaches* when every feasible path the guard allows reaches it, and out of it when none does; a condition, loop or handler node may be in it only when some feasible path the guard allows reaches it. Every node of the behavior is in some case's *reaches*. A case with no guard is the *otherwise* case: it stands for every feasible path that none of the other guards allows, and a summary has at most one. Its ID is `<behavior>/case:<slug>`, the slug made from its name. *Example:* `reports/worker/beh:generate-report/case:upload-fails`, "the report is pending and the upload raises `ClientError`", reaches the upload and the write of `FAILED`, among other nodes.

**Predicate.** A named yes-or-no fact about one specific thing, tied to a test in the code: an operand of a condition, or a comparison in a query's filter; or to a fork the code takes without a test: whether an effect raises one exception, or whether a loop takes another turn. *Example:* `reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366` is `(req.end - req.start).days > 366` at `api.py:22`; its ID comes from the code's symbols, and a readable name such as `range-too-large` is added later. A predicate is *about* a message field, a stored value, a config value or the answer of a port. Guards, input classes and assumptions are all formulas over predicates. A predicate whose test compares a state variable with values (`report.status != ReportStatus.PENDING`) names the variable, and its fact's comparison says how, so the tools know which values it leaves.

**Guard.** The condition on a case or an edge, written as a formula over predicates with `!`, `&`, `|` and parentheses. People read `!range-too-large & key-seen`; the stored form uses full IDs: `!reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366 & reports/api/pred:app-api-create-report-condition-existing`. A case with no guard is the *otherwise* case.

**Decides.** The predicates whose value becomes known at a node. *Example:* `reports/worker/pred:app-tasks-generate-report-callee-s3-put-object-raises-clienterror`, whether the upload raises `ClientError`, is decided at the upload node, not before; a condition decides its own predicate, a read those of its filters, and a loop whether it turns again. The interpreter never uses a predicate's value before the node that decides it.

**Characteristic and input class.** A characteristic is one way the input of a port can vary, such as "the date range". Its input classes are the groups of values that behave differently: "at most 366 days", "longer than 366 days", "malformed". The model reasons about classes, never about individual values.

**Obligation.** Something the extractors found in a function's code that a summary must mention: each operand of a condition, each loop, each `except` handler, each exit (`return` before the end, `raise`, `break`, `continue`) and each outside effect. A compiled behavior must mention every obligation; otherwise the coverage check fails. Obligations are how the tools know an LLM-written summary left nothing out.

**Effect.** An action that reaches outside the function: a database read or write, a send, an HTTP call, a file access, a clock read.

**Tracked field.** The stage 2 fact a state variable is derived from: the field, every test of it and every write to it.

**Accessor.** A method whose whole body is one assignment of a parameter to a field, or one return of a field. A write or test through an accessor is recorded in the caller.

**Setting.** A library option that the code fixes to a value and that a pack rule gives meaning. *Example:* `celery.conf.task_acks_late = True` makes delivery at-least-once.

**Flow.** *Decided by the owner, 2026-12-08.* The stage 2 fact that says where each effect and obligation of one function sits: its statements reduced to those facts, nested as the code nests them (`if`, `loop`, `try`, `match`) and in the order they run. A full behavior is built from its handler's flow.

**Comparison.** *Decided by the owner, 2026-12-08.* What a test compares, as a fact records it: a stored field, an operator (`eq`, `ne`, `lt` and so on) and the members or literals it compares with. *Example:* `report.status != ReportStatus.PENDING` compares `Report.status` `ne` `PENDING`. A condition obligation has one; a query's *filters* have one each.

**Insert.** *Decided by the owner, 2026-12-08.* An effect that adds a new row: its argument is a call of the stored class, as in `session.add(Report(…))` or Spring Data's `save(new Report(…))`, or a name bound once to one, as in `session.add(report)`. It carries the value the call gives each stored field, by keyword, by position through the constructor, or by the column default. An insert is the machine's way in from no row.

**Pending write, flush.** The two parts of a write through an ORM. A *pending write* changes an object in memory: an assignment to a mapped attribute, or `session.add`. An assignment in a constructor to the object's own fields builds the object and is none. A *flush* sends the session's pending writes to the store and ends the transaction: `session.commit()`.

**Evidence.** *Decided by the owner, 2026-12-08.* What the code does to make a group of nodes atomic, from a closed list: the *isolation* level of its transaction, with where it came from (a setting, or the database's default); a *lock* (`with_for_update()`) on a read of a store the group writes; a *conditional* update (`UPDATE … WHERE status = 'PENDING'`); a *version* column; a *unique* field that a read in the group filters by, which refuses a second insert. Atomicity is computed from evidence, never declared.

**Isolation level.** *Decided by the owner, 2026-12-08.* How much one transaction sees of others running at once, from a closed list: `read-uncommitted`, `read-committed`, `repeatable-read`, `serializable`, `autocommit`. Under the first, the second and the last a transaction guards nothing; under the other two it guards a move on one row, and the second writer gets a serialization error. With no setting, the level is the database's default: READ COMMITTED for Postgres.

## Levels

**Level.** One reader's way of describing the system, with its own steps and its own words. One step at a level stands for several steps at the level below. Going up answers *why*; going down answers *how*. The kinds of level, from the top: *outcome*, *goal*, *activation*, *move*, *effect* (one read, write or send); *stage* and *exchange* are admitted only where they add something. Opening a service to see its components is not a change of level: it is space zoom.

**Closing rule.** The rule that says when one step of a level ends, stated over things the model already has. *Example:* a goal closes when the actor's request is answered and the subject is at rest; an activation closes when its message is handled, and a wait inside it does not split it.

**Move.** A group of nodes that makes one change to shared state; it closes at its *closing node*, the node that sends the write to the store: the flush for a pending write. *Example:* in `generate_report`, "read the row, test `PENDING`, write `RUNNING`, commit" is one move, the claim, `reports/worker/beh:generate-report/move:callee-s-commit-0`. A move is identified by its function and the order of its closing site in it.

**Verdict of a move.** *Atomic:* its reads and write can be reordered into one block nothing else can enter. *Guarded:* the write is conditional on what was read, inside the store: a conditional update (`UPDATE … WHERE status = 'PENDING'`), a lock, a version column, a unique field, or a transaction at a level that suffices. *Non-atomic:* it reads, decides in the program, then writes unconditionally. Non-atomic moves are where races live.

**Subject.** A thing with identity and a lifecycle that the system works on: a report, a job. Outcomes and goals are stated about subjects. *Decided for milestone 6:* a subject is a state variable with a lifecycle machine, `reports/db/store:report/var:status`; a project with none builds no goal or outcome level and warns `levels-no-subject`.

**Step class.** A kind of step at one level, identified by code names, so that any run can be shown at any level. A goal class is an actor and the provided port it drives, and holds the request with every activation it causes, down the wires; an outcome class is a subject's state variable and one of its rest states, the states other than `none` that only an actor's request leaves, such as `DONE`, which nothing leaves, and `FAILED`, which only the operator's retry leaves; an activation class is a provided port whose behavior runs. *Example:* the goal "request a report" is the actor *client* and the port `POST /reports`, holding the `create-report` and `generate-report` activations, and so both deliveries of one task. Stored as `step_class` under its level: `reports/level:goal/class:client-api-create-report`.

**Step map.** The record of which lower step classes make up each upper step class: each class's `children`, kept on the upper class because one move class can sit in several activation classes. *Example:* the activation "generate the report" is made of the moves "claim", "upload" and "mark done", in closing order.

**Changes.** The upper-state transitions (state variable, from, to) a step class's lower steps may make: a move's come from its machine's transitions, and an upper class's are the union of its children's. *Example:* the goal "request a report" may make `none→PENDING`, `PENDING→RUNNING`, `RUNNING→DONE`, `RUNNING→FAILED` and `RUNNING→PENDING`; `DONE→RUNNING` is in no class's changes, so a run that makes it fails the run check.

**Support step.** A lower step that nothing on the way to the outcome reads, such as a worker's heartbeat. *Decided for milestone 6:* the support steps are the moves outside the cone of influence of every outcome's subject, listed as `support` on the move level. Support steps are folded behind a count, never deleted.

**Charter.** What a level is for: its readers, its question, what one step is, what it hides, and its neighbours above (*why*) and below (*how*). *Decided for milestone 6:* a level stores only its readers and question, which stage 4 writes; the rest follows from the level's kind.

**Cut.** What a view shows of one run: a set of steps that covers the run once, high everywhere and opened where something is wrong. "The goal level" is the cut that takes every goal.

**Ladder and ladder strategy.** The ladder is the levels of one model with their charters, step classes and step map. A ladder strategy is a way of building it. Version one builds one strategy, `closing-rules`; the others were measured and not chosen ([ladder strategies](research/multi-level-models/ladder-strategies.md)).

**Vocabulary.** The words that may be used at one level. *Example:* at the goal level, "report", "requested", "delivered"; never "Redis".

**Abstraction barrier.** The rule that a name or a step at one level uses only that level's vocabulary. A violation is a finding.

**Abstraction function.** The rule that computes upper-level state from lower-level state. In version one a subject's upper state is its lifecycle state variable.

**Term.** A word of the project's own language, with a definition and links to the code and docs that use it. All terms together are the project's glossary, from which every level takes its names. A term is stored as `{id, sense, call}`: its ID `<system>/term:<slug>`, the slug made from the word, its sense, and the LLM answer it came from; its anchors say where the code uses it. *Example:* `reports/term:report` is "a CSV of orders for a date range", anchored to the `Report` class and the route `POST /reports`.

**Assumed level.** A level beneath the effect that the repository does not contain: the inside of a library, a runtime, the operating system. The model does not discover it. A pack stands for it and states where it leaks. *Example:* "read a file" stands for system calls and page-cache lookups; a cache miss changes only the timing, so the step holds.

## How a record is known

**Anchor.** The link from a record to the code that justifies it: file, line range and the quoted text. A record without an anchor cannot be shown as fact. Checked against the file as it is, an anchor is *exact* (its lines hold the quote), *moved* (the quote stands at other lines) or *broken* (the quote is gone).

**Provenance.** How a record is known. Five values:

| Value | Meaning | Example |
|---|---|---|
| `inferred` | derived from the source at this commit | the route `POST /reports` |
| `attested` | supported by declarative evidence other than source | an image digest pinned in a manifest |
| `assumed` | a default standing in for something unknown | "S3 answers within the timeout" |
| `observed` | seen in a real execution | a log line matched to a step |
| `hypothetical` | a design idea that is in no code | "add a load balancer in front of the API" |

**Grounded.** A record is grounded when it is anchored to evidence about the real system: source, build files, lockfiles. The model is a simulation of the running system, and these are the observations that keep it close to it. Where evidence is missing, the model has a gap and says so.

**Source.** Who produced the record: an extractor, a pack, a person, or an LLM (with a link to the exact call in the call ledger).

**Checks.** The list of checks a record has passed.

**Semantic ID.** A record's identity, written as a path of what the thing is: `reports/worker/beh:generate-report`. Each segment names its kind by a prefix (`beh:`), except an entity directly under the system, which is its name alone (`reports/worker`). IDs are built from names in the code (symbols, routes, task names, tables), never from positions and never by the LLM, so they stay the same across rebuilds. Each ID has exactly one text form, and stored records always use the full ID; short forms such as `beh:generate-report` appear only on screen.

**Assumption.** A record stating that a predicate was given a value by default, with the reason and the alternatives. Flipping an assumption re-runs with the other value.

## Building

**Stage.** One of the six parts of a build, in order: build model, facts, mechanical model, LLM, link-load-close, levels.

**Extractor.** A deterministic program that reads build files, code or infrastructure files and produces facts: the build model, reference sites, the call graph, branch points, effects, entry points. Extractors never guess.

**Reference site.** A place where the code names something: an import, a call, a decorator, a base class, the receiver of an attribute write, a function handed to outside code (an *escape*), the type an `except` clause catches. Every site gets exactly one outcome. *Example:* the three `s.commit()` calls of `generate_report` are the sites `reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0` to `-2`.

**Outcome of a site.** *Resolved:* the target is a definition in the repository. *External:* the target is outside the repository and has an identity: its package and where the type checker found it, such as `Session.commit` in `sqlalchemy.orm.session` of the pin `sqlalchemy`. *Unresolved:* the type checker cannot say, with a reason from a short closed list.

**Resolution report.** The count of a build's reference sites by outcome, for all sites and for each kind, with the unresolved ones by reason; written to `.mental/resolution.json`. *Example:* report-jobs' 140 sites: 28 resolved, 105 external, 7 unresolved.

**Gap.** Something unknown that could change the model: an unresolved site, a call into a library with no pack, a missing input such as an environment. A gap *counts* when it lies in code an entry point can reach, or is a decorator, base class or escape. An import of a module that is nowhere follows the same line: an error where an entry point reaches it, a warning elsewhere.

**Gate.** The point after the facts and before the first LLM call where a build with counting gaps fails, one diagnostic per root cause, each with its fix. An *acceptance* in `mentalc.toml` turns a gap into a visible assumption.

**Mechanical model.** The model as it stands after stage 3, from facts alone: entities, ports, full behaviors, predicates with the code's own expressions, machines, moves with verdicts. It is complete and hard to read. The interpreter runs it; the LLM only names and summarizes over it.

**Pack.** A model of a library, framework, runtime or outside system, in the same format as the model of your code. Only `mentalc` writes a pack. A pack says what `session.commit()` does, how Celery retries, how Postgres behaves. Packs are data and never execute.

**Declaration.** The short hand-written file a pack is generated from in version one: a library's symbols, each with what it is (a slot, an effect, a store, a type, a configuration read), or the statement that the package is inert. `mentalc` checks each symbol against the installed library. *Decided by the owner, 2026-12-08:* a database's declaration names only the isolation level the database takes when the code sets none, as Postgres' names `read-committed`; it has no symbol to check and no version.

**Pack type.** A type that a pack defines because the library builds it at run time and its code holds no definition. *Example:* what `boto3.client("s3")` returns, with the member `put_object`.

**Selector.** Where a pack rule takes a value from the code at a site it matches, written as text from a closed list. *Example:* `arg:0` (the first argument), `kw:timeout` (a keyword argument), `receiver` (the object the symbol is a member of).

**Pack store.** A directory of packs laid out by their *coordinates*: ecosystem, package, exact version, format version and a hash of what generated the pack. The *project store* is `.mental/packs/`; the *user store*, `packs/` in the *Mental folder* (`$MENTAL_HOME`, else `~/.mental`), is shared by all projects on the machine. A stored pack never changes. A pack's *generator* is the hash of the source `mentalc` was built from and of the declaration; its *digest* is the hash of its files.

**Compile unit.** The piece of work given to the LLM for a summary: one provided port, with its full behavior, its obligations, pack summaries of what it calls and the relevant glossary terms.

**Task and answer.** A task is one request to the LLM written by `mentalc`: its role, its prompt, its inputs and the exact shape of the expected answer. An answer is the records that come back. An answer becomes part of the model only after it passes the checks.

**LLM backend.** Whatever turns a task into an answer: the user's coding agent run headless by `mentalc` (*agent-cli*, the default) or pulling tasks itself (*agent*), an API, or *replay*, which answers only from stored answers and is what tests use. The backend is a setting of `mentalc`.

**Round.** The tasks of a build that are ready at once: the units whose callees are summarized, and the repairs of the round before. The `api` backend sends a round as one batch.

**Call ledger.** The log of every LLM call made during builds: role, model, prompt template with its version and hash, the task and answer hashes, checks passed. Each LLM-written record points to its call.

**Repair.** A follow-up task sent when an answer fails a check, naming exactly what failed.

**Link, load, close.** *Link* connects required ports to provided ports and fills slots. *Load* creates one instance per entity. *Close* adds actors, drivers and stubs so the model can run on its own.

**Build model.** A small model of how a project is built, made before anything else (like Maven's `pom.xml`): its build units, each with its source roots, Python version, pins and environment. *Example:* report-jobs has one build unit, named after its project, with a pin for each package in `uv.lock` other than the project itself. It is stage 1 of every build and is made by plain readers of build files.

**Build unit.** One part of a project that is built on its own: a directory with a `pyproject.toml`. Each of its packages at an exact version is a **pin**: its pins are what `uv sync` installs for it, its dependencies and its **default groups** (`[tool.uv] default-groups`, else `dev`), with none of its own extras. Not to be confused with a *component*, which is a box of one build unit's modules.

**Build-tool model.** *Later.* A pack for the build layer: a model of one build tool at one version (uv, pip), with its concepts and the rules that turn build files into a build model. Written by an LLM from the tool's documentation, and accepted only after it agrees with the real tool's own output on a corpus.

**Deployment space.** *Later.* The ways the same build can be deployed: which services run, how many instances of each, which configuration values are set. A *deployment configuration* picks one of each, and `mentalvm` can run any configuration.

**Driver and stub.** A driver is a generated actor that can send any input class to a port open to the outside. A stub is a generated stand-in that answers a required port leading outside the model with any of its declared outcomes.

**Diagnostic.** One reported item from a build: a failed check, a gap, an assumption made, a finding. Each has a stable code, such as `environment-missing`, and the code fixes whether it is an error or a warning.

**Reference model.** The hand-written records of an example system, in `examples/<system>/model/`, that a build is compared against. It is a specification, never rewritten by a tool, and it grows by milestone: each milestone writes, before its code, the records of the kinds it is the first to produce. *Example:* milestone 1 writes report-jobs' build unit, pins and sites.

## Running

**Interpreter.** The program that runs the model one step at a time (`mentalvm`). It never reads source code.

**Configuration.** The complete state of a run at one moment: which instances exist, the value of every state variable, held locks, the contents of every channel, every activation and where it stands, timers, and the conditions assumed so far.

**Step.** One thing happening in a run: one rule of the interpreter fires once. A step has a kind (deliver, receive, branch, read, write, send, reply, timeout and so on) and becomes one entry in the trace. A *node* is part of a behavior; a *step* is an event in a run.

**Activation.** One execution of one behavior, started by one message. It runs until its message is handled; a wait inside it does not split it. Several activations exist at once; in a picture each is a **lane**.

**Choice.** A point where more than one thing could happen next: which activation moves, whether a message is duplicated or lost, what an outside service answers, which class an unbound input belongs to.

**Outside call.** A send that leaves the model and waits for its answer: a `request` node, or an effect on a `named` or `config` target, such as the worker's S3 upload. The answer, a return or one of the call's raises, is a choice of the outside.

**Schedule point.** A place where a run may switch to another activation: every store read, write and flush, every send and outside call, and every lock request.

**Preemption.** A switch away from the activation that ran last while it could still step: another activation moves, or a queued message is delivered. A switch while it waits (for an outside call's answer or for a lock) or after it ends is free. Search bounds the number of preemptions in a run. *Example:* the duplicate delivery that starts a second `generate_report` while the first has read `PENDING` and has not yet committed its pending write of `RUNNING` is the claim race's one preemption.

**Turn.** One pass through a loop's body. A loop whose body writes or sends turns once for each row its activation holds; any other loop's turns are choices, and search bounds them.

**Scheduler and schedule.** The scheduler makes every choice. The schedule is the recorded list of the choices made. Replaying a schedule reproduces the run.

**Binding.** What a run fixes before it starts: the input classes, the values of predicates the scenario pins down, and the selected variants.

**Edit.** A change made to the model or the state for one run only, such as flipping an assumption, setting a state variable or adding a hypothetical entity. Edits are how "what if" questions are asked.

**Strategy.** How the choices of a run are made. *Concrete:* everything is bound, one trace. *Bounded-exhaustive:* every schedule within stated bounds is tried. *Replay:* a stored schedule decides. Symbolic and sampled runs are Later.

**Bounds.** The limits of an exhaustive search: number of requests, activations of a port at once, duplicated messages, preemptions, turns, depth. Results always state their bounds.

**Fork.** A choice shown as a branching point in a trace; the side not taken can be taken later by flipping it.

**Witness.** A shortest run found by search that reaches a bad state, with its schedule, so it can be replayed. *Example:* the run in which two activations of `generate_report` both read `PENDING` before either writes `RUNNING`.

**Stuck outcome.** Why a run cannot continue: a **model gap** (a message nothing handles, or a write to a state variable while the activation holds no row of the write's store), a **deadlock**, an **illegal write**, or a **zero-time cycle**.

**Bound exceeded.** The result when one of the tool's own hard caps is hit (search depth, minimizer rounds, a fixpoint). It says nothing about the model and is never reported as "none within these bounds".

**Footprint.** What a node or step reads and writes. For the name check, a record's footprint is the slug words of its own ID and of what it touches: the stores, with all their fields, and the ports its nodes read, write or send to, and the values they write. A name may say a term or code name only if the record's footprint holds every word of it, or no record's footprint does ([spec 9.2](specification/09-llm.md#92-checks-and-repair)). *Example:* "s3" is in the footprint of `reports/worker/port:generate-report` but not in that of `reports/api/port:get-report`, so while "S3" is a term, the name "Fetch a report from S3" fails for get-report.

**Atomicity.** Whether a group of steps can be treated as one. Computed from footprints and evidence, never declared. For a move it is the move's verdict, *atomic*, *guarded* or *non-atomic* (see *Verdict of a move* above and [spec 8.1](specification/08-mechanical-model.md#81-moves-and-verdicts)); in a non-atomic one, another activation can get in between.

**Race.** Two activations touch the same state, at least one writes, and no evidence orders them. A non-atomic check-then-act is the commonest form.

**Macro step.** One step that stands for several smaller ones: a whole activation, a summary case, a collapsed segment. A macro step must agree with its expansion.

**Replay verdict.** The result of replaying a stored schedule on a changed model, per choice: *matched*, *infeasible* or *diverged* (the choice no longer lines up with the run: its kind or place is gone, the run ended before it, or it was the last and the run goes on after it).

**Infeasible.** The replay verdict of a stored choice whose place the run still reaches, but which the changed model does not allow there: it decides with other values, its activation waits for a lock another one holds, or it redelivers a message still held. *Example:* after the claim takes a row lock, the second activation's read in the stored race schedule is infeasible: it now waits for the lock.

**Property.** *Later.* A statement about every run that a search or a prover checks, written in one level's words. *Safety* says nothing bad happens ("at most one worker holds a report"); *liveness* says something good eventually happens ("every requested report ends `DONE` or `FAILED`"). Some properties follow from the model's form and need nobody to write them: no deadlock, no illegal write, no message nothing handles. The others are `property` records, proposed by the LLM or written by a person, and accepted by a person. An *invariant* is a safety property about state.

**Fairness.** *Later.* An assumption that the scheduler does not starve a step forever, needed to check liveness. *Weak:* a step that stays enabled eventually happens. *Strong:* a step that is enabled again and again eventually happens. *Example:* without weak fairness on the workers, "every report ends" fails because a worker may simply never run.

**Over- and under-approximation.** *Later.* The direction in which a record may differ from the code. A record that *over-approximates* allows everything the code can do, and possibly more: a predicate left as a free choice where the code links it to another. One that *under-approximates* may allow less: two code steps fused into one, so that nothing can run between them. A "holds" result carries over to the code only if every record it rests on over-approximates or is exact; a violation carries over only if its steps are possible in the code.

**Verdict of a property.** *Later.* *Violation*, with a witness that is *model-only* or *reproduced* in the code; or *holds*, with an *extent* (*bounded*, with the bounds, or *unbounded*, with the prover) and a *basis* (*sound* if every record it rests on over-approximates or is exact, otherwise *unsound*, naming the records). Only *holds, unbounded, sound* is called a **proof**, and always with its assumptions.

**Inductive invariant.** *Later.* A property that holds in the initial state and that every step preserves. It is how a property is proved for runs of any length and any number of instances, which no bounded search can do. *Example:* "for each report, at most one activation is between claim and mark", once the claim is a compare-and-set.

**Cutoff.** *Later.* A theorem that checking a small instance of a system settles every size ("two processes suffice"). It holds only for the class of systems the theorem covers.

## Showing

**Session.** A project's one shared debugging state in `mentaldbg`: the open run, the position on it and the level, computed from the journal on each action and never stored. The person in the terminal and the coding agent act on the same session and read each other's actions in its history.

**Journal.** The session's history, `.mental/session.jsonl`: one entry a line, each with its `seq`, who acted (`person` or `agent`) and the action that changed the session, such as `open` or `level`. Actions that only show, such as `where` or `history`, are not journaled.

**Position.** The step of the open run a session stands at, from 0, before anything has fired, to the run's length. *Example:* "step 19 of 19" on the duplicate-claim witness is the illegal write `DONE->RUNNING`.

**Instance (at a level).** The one step at a level that a run's lower steps make up: a goal instance, an activation or a move instance, named as folding keys it (`g1`, `a3`, `a3.2`); at the effect level each step is its own. It completes at its last step in the run, and `mentaldbg`'s moves go from completion to completion. *Example:* on the duplicate-claim witness, activation `a3` holds steps 10 to 18 and completes at 18; step 7, a redelivery, is in no activation. Not to be confused with an entity's instance under *Type and instance*.

**Focus.** What is currently selected in a session: an entity, a step, a field. The focus is what the agent receives as context.

**View state.** Everything about how a run is shown and nothing about what it computes: zoom, collapsed parts, pins, the active lens. View state never changes a model or a run.

**Zoom axes.** Four independent ways to see more detail. *Space:* open an entity. *Time:* expand a macro step. *Layers:* open a message's nesting. *Data:* go deeper into one message's content.

**Collapse.** Hiding a group of steps or entities behind one item. Collapse never deletes anything and may never hide an error, an assumption or a non-atomic group.

**Lens.** A rule that ranks what matters in a view, such as "fields that decide a branch first".

**Skin.** How entities and events look. Layout does not belong to the skin, so changing skins moves nothing.

**Breakpoint and watchpoint.** A breakpoint stops a run when a condition over state becomes true. A watchpoint stops it when a state variable changes.

## Tools and products

| Term | Definition |
|---|---|
| **`mentalc`** | The compiler. Reads a repository and packs, writes a complete model. Asks an LLM backend for judgment and checks every answer. Pronounced "mental-see". |
| **`mentalvm`** | The interpreter. Reads a model, produces runs: traces and findings. Also the product's primary name, used for its website (`mentalvm.dev`, `mentalvm.app` or `mentalvm.ai`) and wherever it is published. |
| **`mentaldbg`** | The debugger. Holds sessions and serves the viewer, coding agents (MCP), IDEs (DAP) and the terminal. |
| **Viewer** | The graphical front end of `mentaldbg`: a web application that draws the model and plays traces. |
| **Mental** | The product family built on the three tools: *Mental for Claude Code*, *Mental for Codex*, *Mental Desktop*; also the project's name in these docs. It is published under the name `mentalvm`. |

## Words with several meanings

| Word | Meaning in Mental | Not this |
|---|---|---|
| **Port** | an interaction point on an entity's boundary | a TCP port number |
| **Level** | one reader's way of describing the system: outcome, goal, move | a message layer; a box opened inside another (that is space zoom) |
| **Layer** | one nesting of a message: HTTP in TLS in TCP | a level |
| **Step** | one event in a run | a node (a part of a behavior) |
| **Model** | the compiled description of the system | an LLM (always called "LLM" or "LLM model ID") |
| **Trace** | the output of a run in the interpreter | a distributed-tracing span; a real execution is called an *observed trace* |
| **`mentalvm`** | the interpreter, in a command or a tool's job; the product, in its website and published name | `mentalc`, the compiler, which is not the product's name |
| **Task** | a request from `mentalc` to an LLM | a Celery task (always "Celery task") |
| **Check** | a rule that an answer or the model must pass | a test in the repository |
| **Stage** | one of the six parts of a build | the *stage* kind of level (a subject moving to its next stage) |
