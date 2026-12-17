# 8. Stage 3: the mechanical model

**Status: Built** (owner choice, 2026-12-08, for the record fields, the checks' codes and [8.3](#83-records)).

From the facts alone, with no LLM, `mentalc` writes a model that is complete and unreadable: correct structure, raw conditions, no summaries.

| Record | Built from |
|---|---|
| **entity**, **port**, **store** | entry points become provided ports, one each, grouped into services by kind: routes make `api`, tasks `worker`, schedules `scheduler` and commands `command`. When two build units both have entry points of one kind, each such service adds its unit's slug, `api-<unit>`. A provided port's **trigger** is its entry's kind, read as `request` (a route), `message` (a task), `schedule` or `command`; it is not stored, as the port names its entry. The effects in a service's handlers' own flows become its required ports, one per thing they touch. A schedule that starts another entry point gives its service a required port on that entry with no effects, so its send leaves through a port like every other send. Stored classes become **stores** of the outside system `db`. Buckets and queues are to become stores once the configuration that names a bucket and the broker that holds a queue are bound (Later); until then a bucket is a configuration read, and a queue is the task it starts |
| **predicate** | each test in a handler's own flow: each operand of a condition; each comparison of a read's or a conditional update's filters; each exception edge out of an effect's node, testing whether that node raises it; and each loop except an endless one ([8.3](#83-records)), testing whether it takes another turn. A test's expression and comparison stay in its fact. A predicate's slug comes from its fact's, made from the code's symbols; its display name comes later |
| **behavior**, full detail | per provided port, a graph built from its handler's own flow ([6.5](06-facts.md#65-facts)): a node per effect, call and obligation, and edges guarded by a condition's outcome, a loop's turn or an exception. A node lists the predicates it **decides**: a condition its own, a read those of its filters, an effect one per exception it raises, a loop its turn |
| **state variable** | a tracked field, with its domain: the values its writes, inserts and comparisons name |
| **machine** | the lifecycle of a state variable whose domain has a value, derived from its write sites (below) |
| **move** | a group of nodes that makes one change to shared state, with a verdict and its evidence ([8.1](#81-moves-and-verdicts)) |

A machine's transitions come from the writes of its variable (owner choice, 2026-12-08). Each value a write can write is a transition to that value, from the value its path last established. A path establishes a value by a test (a condition or a query filter) that leaves one value, or by the activation's own earlier write of the variable. What a step leaves:

- A test leaves a value when it compares the variable `eq` one value and is true, or `ne` one value and is false. `in` true and `not-in` false leave their values, one transition from each.
- A query's filters on the variable together leave only the values every one of them leaves, and `eq` with several values counts like `in`.
- An exception edge out of an effect keeps what held before it.
- A call leaves the values its callee's writes, through its own calls too, can leave, together with what held before. A callee that writes the variable on every path to its return leaves only its values when the call returns, and a callee that never returns leaves nothing. A call's exception edges always keep what held before.

When the paths to a write establish different values, there is one transition from each. When some path establishes none, the transition is from any value. A write in no behavior is from any value, and a write no path of its behavior reaches is no transition. A write with no `values` is one transition to an unknown value. An insert is the transition from no row to the value its `insert` gives the field, or to an unknown value when it gives none ([6.5](06-facts.md#65-facts)); verifiers of database programs likewise give each record an `alive` field that an insert sets.

A transition from any value is an exit of every state, and the atomicity and machine checks of [8.2](#82-static-checks) count it so. A transition from a value to that same value, as a write in a loop gets when an earlier turn wrote it (`requeue_stuck`'s `PENDING` to `PENDING`), is neither an exit nor a way in of its state, since the row stays where it is. The atomicity check still counts it, so a move that read that value can race with it (owner choice, 2026-12-08).

The derived machine states what the code *relies on*, not what it enforces. The worker tests for `PENDING` and then writes `RUNNING`, so the transition is `PENDING → RUNNING`. When a second activation writes `RUNNING` over `RUNNING`, that write is illegal, and that is the race. An unknown value is no state, and the machine check does not count it.

## 8.1 Moves and verdicts

A **move** closes at a write to shared state, at a **closing node**. A closing node is a flush that inserts, a flush that has a pending write to a store on some path to it since the last flush, or a write to a store that is not pending. A store here is a stored class ([6.5](06-facts.md#65-facts)) of the unit whose code writes it, so a write to any other object closes nothing.

A move's nodes are its closing node and every node on a path to it that starts after the previous closing node (or at the start) and passes no other closing node, so a node may lie in two moves. Two consecutive closing nodes make one move, closing at the later, when every path to the later starts after the earlier and every path between them holds only writes to a store the earlier's move writes (the `write-run` rule, measured on rq and report-jobs, F-L2, F-L8). A move *reads* when it holds a read of a store it writes, or a condition that compares a field of one.

Each move gets a verdict from its own reads and writes and the pack's rules, by Lipton's reduction:

| Verdict | Condition |
|---|---|
| **atomic** | it reads nothing it writes: its write can be placed in one block that nothing else can enter |
| **guarded** | it reads, and its evidence makes the write conditional, inside the store, on what was read: `UPDATE … WHERE status = 'PENDING'`, a lock, a sufficient transaction, a unique field |
| **non-atomic** | it reads, decides in the program, then writes with nothing in the store to stop another activation |

**When a transaction is sufficient** (owner choice, 2026-12-07). Running in a transaction does not by itself make a move atomic or guarded. What a transaction prevents depends on the isolation level, which verifiers of database programs take as a parameter of the analysis. The level is a `setting` fact ([6.5](06-facts.md#65-facts)), else the default of the database the stack names.

| Evidence | Verdict |
|---|---|
| a transaction under READ COMMITTED | none of its own: both activations read, and the second write goes through once the first commits |
| a transaction under REPEATABLE READ or SERIALIZABLE | **guarded**, for a move on one row; the second writer gets a serialization error, an outcome the composition check then asks the caller to handle |
| an explicit guard: `with_for_update()`, a conditional update (`UPDATE … WHERE status = 'PENDING'`), a version column (`version_id_col`) | **guarded** at every level |

How READ COMMITTED re-checks a row a conditional update waited for is the database pack's own lower level, Later (F-Z4).

**The evidence of a move** (owner choice, 2026-12-08) is a closed list, and a move lists every piece that applies:

| Evidence | Fields | Comes from | Guards |
|---|---|---|---|
| `isolation` | `level`; `from`, `{"setting": <setting>}` or `{"default": <the database's rule>}`; `raises`, at `repeatable-read` and `serializable` | the transaction the move runs in; every move has it | at `repeatable-read` or `serializable`, a move with a read of a store it writes, whose reads all have `rows` `one`. A move that reads only through a condition says nothing of how many rows it read, so the level does not guard it |
| `lock` | `node` | a read in the move with `lock`, of a store the move writes | always |
| `conditional` | `node` | a write whose `filters` repeat a comparison of a known value the move made: a field a condition or a read's filter compared with a member or a literal. A lookup by a variable key, as `filter_by(id=x)`, is no such comparison | always |
| `version` | `field`; `raises` | the store's `version`, when the move writes a row of the store other than by an insert. A version column checks a write of a row the move loaded, never a second insert | always |
| `unique` | `fields`: the store's unique fields that a read in the move filters by `eq`; `raises` | an insert into a store with `unique` fields, when a read in the move filters by one of them | always: the store refuses a second row with one value, so the second insert fails |

The level comes from the `setting` whose rule `means` `isolation`, else from the database's rule ([6.6](06-packs.md#66-packs)). Levels are a closed list: `read-uncommitted`, `read-committed`, `repeatable-read`, `serializable` and `autocommit`. Like `read-committed`, `read-uncommitted` and `autocommit` guard nothing.

A setting's value, without its quotes, in capitals and with `_` read as a space, must be one of `READ UNCOMMITTED`, `READ COMMITTED`, `REPEATABLE READ`, `SERIALIZABLE` and `AUTOCOMMIT`. Any other value is the error `isolation-unknown` where an entry point reaches the setting's site. Elsewhere, as in a development script, it is the warning `isolation-unknown-unreached`, as for a missing module ([6.4](06-sites.md#64-gaps-and-the-gate)). Each names the value and the known levels and asks for a literal one.

A level set in more than one place is no `setting` fact, as no fact found twice is, and the unit takes the database's default level. That gives the warning `isolation-repeated`, which names each place, says stage 3 takes the database's default, and asks for one place. A level set by `execution_options` on a connection or a session applies only where that connection or session is used, but counts as a setting of the unit, as `create_engine`'s does, so every move of the unit takes it (owner choice, 2026-12-08).

A level's `raises` is what its setting's rule `raises`: the serialization error the second writer gets. The `raises` of `unique` and `version` are what the store rule's `unique_raises` and `version_raises` name ([6.6](06-packs.md#66-packs)), and a store rule that names none gives no such evidence. Java's repository calls each run in a transaction of their own, so the claim's read and write are two transactions; how such a move takes its level is settled with Java's packs, after version one.

Moves are the first rung of the level ladder ([11](11-levels.md#11-stage-6-levels)), and also where concurrency bugs live. In report-jobs the claim in `generate_report` (read the row, test `PENDING`, write `RUNNING`) is one non-atomic move: no isolation level is set, so its transaction runs under READ COMMITTED. `create_report`'s lookup and insert is guarded by the unique `idempotency_key`, and the `IntegrityError` the second insert gets is left to the composition check. Experiment M1 measured the verdict as a pointer for search on report-jobs: both non-atomic moves with a `move-race` prediction hold a confirmed race, but 7 of search's 11 violations lie between two moves of one activation, where no verdict points ([F-N1, F-N2](../findings.md#n-move-verdicts-against-search-experiment-m1)).

## 8.2 Static checks

`mentalc build` runs the checks after stage 3 (owner choice, 2026-12-08, for the codes and rules).

| Check | Code | Rule | Finds in report-jobs |
|---|---|---|---|
| **Atomicity** | `move-race` | a `non-atomic` move that writes a state variable, when another activation can change the variable from a value the move's paths established, or from any value when some path established none. That is, the variable's machine has a transition from such a value, or from any value, made in the behavior of a port whose trigger is not `command`, or of a command's port other than the move's own. Any port can be activated again while one of its activations runs, except a command, which a person runs one at a time. The pack's delivery rule for the channel (F-S13) does not refine this yet, though stage 5 binds it to a wire | the duplicate claim (two activations of one task); `requeue_stuck` overwriting `DONE` |
| **Composition** | `outcome-unhandled` | every outcome a store gives from its state is handled where the move that causes it closes: for each `raises` in a move's evidence (a unique conflict, a serialization failure, a stale version), the closing node's edge for it does not leave the behavior. A failure of an outside system, such as a broker that is down, is a fault, for the interpreter; this check covers what two correct activations cause by themselves | the unique-constraint violation on a duplicate idempotency key, answered with a 500 |
| **Machine** | `state-stranded` | no state is **stranded**: a state with an exit, for which some **way in** (a transition to it) has no sure exit. An exit is sure for a way in when its port's trigger is `request`, `command` or `schedule`; when a schedule's behavior starts its port's entry; when the way in's own behavior makes it later, on every path; or when the way in's behavior sends its port's message on every path, leaving the send by its normal edge. Paths start at the normal edges of the way in's closing node (for a write no move holds, of the write's own node; owner choice, 2026-12-08) and end where the behavior is left | the `PENDING` row left when queueing fails (F-S7) |
| **Structural** | `reference-missing` | every reference names a record | none |
| **Structural** | `duplicate-id` | every ID names one record: a record, a behavior's node or a summary's case. The build runs it over every file under `model/`, and again over stage 4's | none |
| **Anchor** | `anchor-broken` | every quote is found in its file | none |

A finding of the first three checks is a warning, because it is a prediction: its message says so ("prediction: …") until `mentalvm` confirms it with a witness, so a build that predicts findings succeeds. A finding is about its move, or for a stranded state its machine, with one finding per move or per stranded state. Its message names the variable, the values, what can come in between or the ways in with no sure exit, and a fix.

`reference-missing`, `duplicate-id` and `anchor-broken` are errors: a model that fails them is broken, not suspect. Such a model gets no predictions, since the other checks look records up by their references. Its stage 3 files are still written, with the errors, and the build fails. The anchor check reads the anchors of stages 2 and 3, not stage 1's (owner choice, 2026-12-08).

The first four findings are the acceptance facts of the compiler (F-S11): on report-jobs, exactly two `move-race`, one `outcome-unhandled` and one `state-stranded`. Report-jobs' `FAILED` state, whose only exit is the `reportctl retry` command, is not stranded. `retry`'s own move is no finding, since only a second run of the command could change `FAILED` under it.

## 8.3 Records

Owner choice, 2026-12-08. IDs follow [7.2](07-model.md#72-semantic-ids). A stage 3 record stores no `source`, since stage 3 derives each from facts that carry theirs. Sets are sorted; a list whose order has meaning says so. A machine's `transitions`, a behavior's `nodes` and `edges`, a move's `nodes` and `evidence`, and `unique`'s `fields` always have a member, and an empty one is rejected when read. A required port's `effects` may be empty, and is then left out.

| Kind | ID | Fields |
|---|---|---|
| `entity` | `reports/worker`, `reports/db`: a service's kind, or `db` for the system of the stored classes | `kind`: `service`, with `unit`, the build unit it runs from; or `system`, an outside system that holds stores |
| `store` | `reports/db/store:report`: its class's name, with the module when two give one slug, and the unit's slug before them when two units give one | `stored`: the `stored` fact |
| `port` | `reports/worker/port:generate-report`: a provided port by its handler's name (the last part of it for a method, `createReport` of `ReportController.createReport`), a schedule's by its own name; `reports/worker/port:store-report`: a required port by the kind and slug of what it touches (`store-`, `config-`, `entry-` or `named-`). When two ports of one entity have one slug, a provided one adds its handler's module, as `app-api-create-report`. One with no handler, as a schedule that starts another entry point, or whose slug is still taken, takes its entry's slug. A required port on a `named` literal that gives no slug, or gives the slug another literal of its entity gives, takes `named-` and the slug of its first effect, as `named-app-jobs-build-callee-send-0`; each effect touches one target, so no other port has it | `kind`: `provided`, with `entry`; or `required`, with `on` (`store`, a stage 3 store; `config`; `entry`; or `named`, as in an effect) and `effects`, left out when none reaches it, as on a schedule's send's port |
| `state_var` | `reports/db/store:report/var:status`: its field's name, or its field fact's slug when the name gives none | `field`: the `field` fact; `domain`: values, as a pending write writes them |
| `machine` | `…/var:status/machine:status`: its variable's name | `transitions`, each with `from`: `none` (no row), `any`, or a value; `to`: a value, left out when unknown; `by`: the write or insert effect. Sorted by `from` (`none`, then `any`, then values as a domain sorts them), then `to` (unknown first), then `by` |
| `predicate` | `reports/worker/pred:app-tasks-generate-report-condition-report-is-none`: its obligation's slug, or its read's slug and its filter's text. An exception's: its effect's slug, `raises` and the exception's name (`…-callee-s3-put-object-raises-clienterror`), counted `-0`, `-1` when two names give one slug. A loop's: its obligation's slug and `turns` (`…-loop-for-o-in-orders-turns`). Under the service of its handler | `from`: `{"obligation": …}`, `{"filter": {"effect", "text"}}`, `{"raises": {"node", "exception"}}` (the effect's node and the exception, by where the checker finds it) or `{"turns": …}` (the loop's node). A handler behind two entry points gives one record, naming the node of the behavior with the lowest ID; each behavior's node decides it. The state variable it compares is found from its fact's `compares` and needs no field |
| `behavior` | `reports/worker/beh:generate-report`: its port's slug | `port`; `nodes`, a list in the order of the flow (its port's entry names the handler, and the handler its flow); `edges` |
| node, in a behavior | `…/beh:generate-report/n:callee-s-get`: its effect's, call site's or obligation's slug without its handler's slug; a schedule's send takes the slug of the entry it starts | `id`; `kind`: `read`, `write`, `flush`, `send`, `request`, `clock` or `random` (its effect's kind), `call`, or `condition`, `loop`, `handler` or `exit` (its obligation's kind); one of `effect`, `site`, `obligation` and `starts` (the entry a schedule's message starts); `decides`: predicates |
| edge, in a behavior | none | `from`, left out on the edge that enters; `to`, left out on an edge that leaves; `when`: `true` or `false` out of a condition, `iterate` or `done` out of a loop, `raise` for a `raise` whose exception no fact names, or `{"raises": <definition>}`, left out on an edge always taken. Sorted by `from`, `to`, then `when` in that order of its forms |
| `move` | `…/beh:generate-report/move:callee-s-commit-0`: its closing node's slug | `closes`: the closing node; `nodes`; `writes`: the state variables its writes and its insert give a value; `verdict`; `evidence` ([8.1](#81-moves-and-verdicts)) |

**A behavior from a flow.** Each step that is an effect, a call or an exit is a node, and so is each obligation of a test, a loop, a handler or a case. A node's edge goes to the next step that runs:

- After an arm of an `if`, it goes to the step after the `if`; after a loop's body, back to the loop; from `break`, the step after its loop; from `continue`, its loop; from `return`, out.
- A condition has a `true` and a `false` edge. An `and` or an `or` goes on to its next operand only where the code does. An `if` with no arms has both edges go to the next step.
- A loop has `iterate` into its `head` and `body`, and `done` to its `else` and on. An endless loop, a `while True:` that a `break` of its own or a `return` leaves, always takes its first turn: it has no `done` edge and no `turns` predicate, and its `else` never runs. One that only a raise leaves keeps both, so its behavior keeps a path to an exit.
- An `assert` is its test, whose `false` outcome leaves the behavior. Shortcut: no handler takes its `AssertionError`, until a project catches one.
- A `case` is a condition. Its `true` edge goes to its guard's test, when it has one, and then its body. Its `false` edge, like the guard's, goes to the next case, or after the last to the step after the `match`.

An exception goes to the first handler of the innermost enclosing `try` body that takes it, else out of the behavior. An effect has an edge for each exception it `raises`; a call node, for each exception its callee lets out, found through the callee's flow and the calls in it; a `raise` exit, an edge `raise` to each handler of each enclosing `try` body and one out; and a closing node, one for each `raises` of its move's evidence. A handler takes an exception its `types` name, `Exception` or `BaseException`, or any exception when it has no types. Shortcut: a handler of another base class takes nothing, until a project catches one. Shortcut: a `finally`'s steps stand once, after its `try`, until a project with an effect in one is measured.

A call whose callee has no flow, as a getter has none, is no node, and a handler with no flow has no behavior. When a function has more than one flow, as two `def`s of one name or Java's overloads of one method, a handler's behavior is built from the last written: the one its ID counts last, the `def` Python runs. A call node lets out what any of its callee's flows lets out. Shortcut: Java's overloads, until a project has a provided port on one. A behavior allows every path its handler has, and some it has not, such as the `done` edge of a `while True` that only a raise leaves.

**Shortcut: a behavior is its handler's own flow.** A call of a repository function is one `call` node, with the exceptions its callee lets out; the callee's reads, writes and tests are in no behavior. So a read and a write in a called function give no move, the transition its write makes is made in no port's behavior and counted by no check, and its effects give no required port. Report-jobs has no call of its own. In report-jobs-java the send of `ReportQueue.delay` is behind a call node in each of its four callers, so stage 3 sees none of them send. A call node decides no `raises` predicate either: the exceptions its callee lets out are edges with no predicate, and Java's `AmqpException` out of that send is one. Upgrade when a measured project has a move, a transition or a send in a called function: then a call node opens into its callee's flow, once per call path.

**Anchors.** A `store` stands at its class's `class` line, a `state_var` at its field's assignment, a provided `port` at its entry's site, a `behavior` at its handler's `def` line or a schedule's write, a `predicate` at its obligation's or its effect's lines, a `move` at its closing node's line, and the facts `stored` and `flow` at the `class` or `def` line, or a module's first line. An `entity`, a required `port` and a `machine` stand for no one place and have no anchor.

Part of the [specification](../specification.md).
