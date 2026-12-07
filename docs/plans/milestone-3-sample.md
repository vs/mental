# Milestone 3: a sample of the stage 3 records

**Status:** proposed, 2026-12-07, pending the owner's yes (milestone 3 step 1). A sample written by hand to settle the fields of the stage 3 records, and the stage 2 fields they need, before the whole reference is written, as [milestone 2's sample](milestone-2-sample.md) did for the facts. It covers [report-jobs](../../examples/report-jobs/src/app/): `generate_report` as one behavior with every node and edge, its claim and `requeue_stuck`'s write as moves, `Report.status` with its machine, the predicates `generate_report` decides, the port `POST /reports`, the entities and the store `reports`, the insert of `s.add(report)`, and the four findings the checks predict; then [report-jobs-java](../../examples/report-jobs-java/src/main/java/app/)'s worker. The whole reference, written from it by the specification's rules, is in each example's `model/` folder (milestone 3 step 3); where the two differ, the reference is what the rules give. The fields it settles are in [specification 6.5, 6.6, 7.2, 8.1 to 8.3](../specification/08-mechanical-model.md#83-records).

**How it is written.** A stored record is one line with full IDs; the lines below are wrapped, and they shorten IDs by two prefixes: `U/` stands for `reports/unit:reports/`, and inside a behavior's or a move's record `B/` stands for that behavior's own ID. Line numbers are those of the files linked above.

## 1. Stage 2 fields that stage 3 needs

Stage 3 reads facts and packs only. Four things it needs were in no fact: where each effect and obligation sits in its function, what a condition or a query filter compares, which fields of a stored class are unique, and the first value of a row. They are stage 2 fields, so Java's facts can feed the same stage 3.

### 1.1 The flow of a function

A new fact kind, `flow`, one per function or module with an effect, an obligation or a call of the repository. It is the function's statements reduced to the facts in them, nested as the code nests them. `generate_report`, lines 26 to 62:

```json
{"id":"U/flow:app-tasks-generate-report","in":{"module":"app.tasks","name":"generate_report"},"steps":[
  {"effect":"U/effect:app-tasks-generate-report-callee-s-get"},
  {"if":{"test":{"or":[{"ob":"U/ob:app-tasks-generate-report-condition-report-is-none"},
                       {"ob":"U/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0"}]},
         "then":[{"return":"U/ob:app-tasks-generate-report-exit-return-0"}]}},
  {"effect":"U/effect:app-tasks-generate-report-write-receiver-report-status-0"},
  {"effect":"U/effect:app-tasks-generate-report-callee-s-commit-0"},
  {"loop":{"ob":"U/ob:app-tasks-generate-report-loop-while-true","body":[
    {"effect":"U/effect:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all"},
    {"if":{"test":{"ob":"U/ob:app-tasks-generate-report-condition-not-orders"},
           "then":[{"break":"U/ob:app-tasks-generate-report-exit-break"}]}},
    {"loop":{"ob":"U/ob:app-tasks-generate-report-loop-for-o-in-orders"}}]}},
  {"try":{"body":[{"effect":"U/effect:app-tasks-generate-report-callee-s3-put-object"}],
          "handlers":[{"ob":"U/ob:app-tasks-generate-report-handler-clienterror",
                       "types":["U/site:app-tasks-generate-report-handler-type-clienterror"],"body":[
    {"if":{"test":{"ob":"U/ob:app-tasks-generate-report-condition-self-request-retries-self-max-retries"}}},
    {"effect":"U/effect:app-tasks-generate-report-write-receiver-report-status-1"},
    {"effect":"U/effect:app-tasks-generate-report-callee-s-commit-1"},
    {"if":{"test":{"ob":"U/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-1"},
           "then":[{"effect":"U/effect:app-tasks-generate-report-callee-self-retry"},
                   {"raise":"U/ob:app-tasks-generate-report-exit-raise"}]}},
    {"return":"U/ob:app-tasks-generate-report-exit-return-1"}]}]}},
  {"effect":"U/effect:app-tasks-generate-report-write-receiver-report-status-2"},
  {"effect":"U/effect:app-tasks-generate-report-write-receiver-report-url"},
  {"effect":"U/effect:app-tasks-generate-report-callee-s-commit-2"},
  {"if":{"test":{"ob":"U/ob:app-tasks-generate-report-condition-webhook-url"},
         "then":[{"effect":"U/effect:app-tasks-generate-report-callee-requests-post"}]}}],
 "source":"extractor"}
```

What the sample shows about the form:

- The conditional expression of line 50 is an `if` with no arms before the write, since its branches hold no effect; the write's `values` hold both members.
- The comprehension on line 43 is a `loop` with no body: `writer.writerows` is in the standard library's inert part.
- `with Session() as s:` adds nothing: opening a session is no effect, and the body is listed in order.
- An exit says which one it is (`return`, `raise`, `break`, `continue`), because the obligation's kind is only `exit`, and the graph needs to know where each goes. Java's `throw` is `raise`.
- A handler names its type sites, so a check can tell which exceptions it takes from the sites' outcomes.

Report-jobs has six flows: the five handlers and the module `app.cli`, whose `if __name__ == "__main__":` is an obligation.

### 1.2 What a test compares

A condition obligation gets `text`, its operand as written, and `compares` when the operand compares a stored field with something. A read, or a write with a `WHERE`, gets `filters`, one per comparison its query makes, in the same form. A read gets `rows`, `one` or `many`, from its rule.

```json
{"id":"U/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
 "in":{"module":"app.tasks","name":"generate_report"},"kind":"condition",
 "text":"report.status != ReportStatus.PENDING",
 "compares":{"store":{"class":{"module":"app.models","name":"Report"},"field":"status"},"op":"ne",
             "values":[{"member":{"module":"app.models","name":"ReportStatus.PENDING"}}]},
 "source":"extractor"}
{"id":"U/ob:app-tasks-generate-report-condition-report-is-none",
 "in":{"module":"app.tasks","name":"generate_report"},"kind":"condition","text":"report is None","source":"extractor"}
{"id":"U/effect:app-tasks-requeue-stuck-callee-s-query-filter-all",
 "site":"U/site:app-tasks-requeue-stuck-callee-s-query-filter-all","in":{"module":"app.tasks","name":"requeue_stuck"},
 "kind":"read","on":{"store":{"class":{"module":"app.models","name":"Report"}}},
 "filters":[{"text":"Report.status == ReportStatus.RUNNING",
             "compares":{"store":{"class":{"module":"app.models","name":"Report"},"field":"status"},"op":"eq",
                         "values":[{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}}]}},
            {"text":"Report.updated_at < cutoff",
             "compares":{"store":{"class":{"module":"app.models","name":"Report"},"field":"updated_at"},"op":"lt"}}],
 "rows":"many","source":{"pack":{"id":"U/pack:sqlalchemy"}}}
```

| Effect | `filters` | `rows` |
|---|---|---|
| `create_report`, line 25: `s.query(Report).filter_by(idempotency_key=…).one_or_none()` | `idempotency_key=idempotency_key`: `idempotency_key` `eq` | `one` |
| `generate_report`, line 28: `s.get(Report, report_id)` | | `one` |
| `generate_report`, lines 38–40: `s.query(Order).filter(…)….all()` | `Order.created.between(report.start, report.end)`: `created`, no `op` (`between` is not in the closed list) | `many` |
| `requeue_stuck`, lines 69–70 | above | `many` |
| `get_report`, line 42, and `retry`, line 17: `s.get(Report, …)` | | `one` |

Of the other conditions in report-jobs, three compare a stored field: `report.status == ReportStatus.PENDING` (line 53, `eq`) and `report.status != ReportStatus.FAILED` (`cli.py` line 20, `ne`), besides the one above; the rest (`report is None`, `not orders`, `WEBHOOK_URL`, `existing`, `(req.end - req.start).days > 366`, `self.request.retries >= self.max_retries`) have `text` alone.

### 1.3 The stored classes

A new fact kind, `stored`, one per stored class: its unique fields and its version column, which the composition check and the guards need and no fact held. `id = Column(String, primary_key=True)` and `idempotency_key = Column(String, unique=True, …)` are unique by the store rule's `key_by`, as the whole primary key, and `unique_by`.

```json
{"id":"U/stored:app-models-order","class":{"module":"app.models","name":"Order"},"unique":["id"],
 "rule":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base","source":{"pack":{"id":"U/pack:sqlalchemy"}}}
{"id":"U/stored:app-models-report","class":{"module":"app.models","name":"Report"},"unique":["id","idempotency_key"],
 "rule":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base","source":{"pack":{"id":"U/pack:sqlalchemy"}}}
```

### 1.4 The insert's values

`s.add(report)` on line 30 adds an object that line 28 built by a call of the stored class: the effect is an insert, by the rule's `inserts = "arg:0"`; `s.add(Report(…))`, with the call in the argument, would be one too. Its values are one per stored field the call gives a member or literal, by keyword (D1), through a constructor's parameter-to-field map (D2) or by the column default (D3). `id=str(uuid.uuid4())`, `idempotency_key=idempotency_key`, `start=req.start` and `end=req.end` give no member or literal; `url` and `updated_at` are left out and have no `default=`. `status` is given by keyword, so its `default=ReportStatus.PENDING` on `models.py` line 23 is not used.

```json
{"id":"U/effect:app-api-create-report-callee-s-add","site":"U/site:app-api-create-report-callee-s-add",
 "in":{"module":"app.api","name":"create_report"},"kind":"write","pending":true,
 "on":{"store":{"class":{"module":"app.models","name":"Report"}}},
 "insert":{"site":"U/site:app-api-create-report-callee-report",
           "values":[{"field":"status","value":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}}}]},
 "source":{"pack":{"id":"U/pack:sqlalchemy"}}}
```

A pending write's `values` are the values one field can take; an insert's are one per field, so they sit under `insert`, which also names the constructor call, and an insert with no known value is still an insert (`"insert":{"site":…}`), as the machine needs (Review Focus 2). Had `Report(…)` left `status` out, the entry would read `{"field":"status","value":{…PENDING},"default":true}`.

Report-jobs sets no isolation level, so it has no new `setting`; with `create_engine(url, isolation_level="SERIALIZABLE")` it would have `setting:sqlalchemy-isolation-level`, whose rule says it `means` the isolation level.

## 2. Entities, the store and the ports

| Record | Fields |
|---|---|
| `reports/api` | `kind`: `service`; `unit`: `U` without its slash, `reports/unit:reports` |
| `reports/worker`, `reports/scheduler`, `reports/command` | the same |
| `reports/db` | `kind`: `system`: the outside system the stored classes live in |
| `reports/db/store:report` | `stored`: `U/stored:app-models-report` |
| `reports/db/store:order` | `stored`: `U/stored:app-models-order` |

A service is named by the kind of its entry points: routes make `api`, tasks `worker`, schedules `scheduler`, commands `command`. `requeue_stuck` gives two ports: the schedule `requeue-stuck` in `scheduler`, which sends the task's message, and the task in `worker`.

**Provided ports**, one per entry point, named by the handler, or a schedule by its own name:

| Port | `entry` | trigger, read from the entry's kind |
|---|---|---|
| `reports/api/port:create-report` | `U/entry:route-app-api-create-report` | `request` |
| `reports/api/port:get-report` | `U/entry:route-app-api-get-report` | `request` |
| `reports/command/port:retry` | `U/entry:command-app-cli-retry` | `command` |
| `reports/scheduler/port:requeue-stuck` | `U/entry:schedule-requeue-stuck` | `schedule` |
| `reports/worker/port:generate-report` | `U/entry:task-app-tasks-generate-report` | `message` |
| `reports/worker/port:requeue-stuck` | `U/entry:task-app-tasks-requeue-stuck` | `message` |

**Required ports**, one per service and per thing its effects touch (`on`), named by that thing's kind and slug:

| Port | `on` | `effects` (in `U/effect:app-…`) |
|---|---|---|
| `reports/api/port:entry-task-app-tasks-generate-report` | `entry`: `U/entry:task-app-tasks-generate-report` | `api-create-report-callee-generate-report-delay` |
| `reports/api/port:store-report` | `store`: `reports/db/store:report` | `api-create-report-callee-s-add`, `…-s-query-filter-by-one-or-none`, `api-get-report-callee-s-get` |
| `reports/command/port:entry-task-app-tasks-generate-report`, `…/port:store-report` | as in `api` | `cli-retry-…` |
| `reports/worker/port:config-reports-bucket` | `config`: `U/config:reports-bucket` | `tasks-generate-report-callee-s3-put-object` |
| `reports/worker/port:config-webhook-url` | `config`: `U/config:webhook-url` | `tasks-generate-report-callee-requests-post` |
| `reports/worker/port:entry-task-app-tasks-generate-report` | `entry` | `…-callee-self-retry`, `tasks-requeue-stuck-callee-generate-report-delay` |
| `reports/worker/port:store-order`, `…/port:store-report` | `store` | the reads and writes of each |

```json
{"id":"reports/api/port:create-report","kind":{"provided":{"entry":"U/entry:route-app-api-create-report"}}}
{"id":"reports/api/port:store-report","kind":{"required":{"on":{"store":"reports/db/store:report"},
 "effects":["U/effect:app-api-create-report-callee-s-add","U/effect:app-api-create-report-callee-s-query-filter-by-one-or-none",
            "U/effect:app-api-get-report-callee-s-get"]}}}
```

The scheduler's send has no effect fact, since the schedule entry is itself the registration, so `scheduler` has no required port; stage 5 wires the schedule to the task.

## 3. State variables and the machine

```json
{"id":"reports/db/store:report/var:status","field":"U/field:app-models-report-status",
 "domain":[{"member":{"module":"app.models","name":"ReportStatus.DONE"}},{"member":{"module":"app.models","name":"ReportStatus.FAILED"}},
           {"member":{"module":"app.models","name":"ReportStatus.PENDING"}},{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}}]}
{"id":"reports/db/store:report/var:updated-at","field":"U/field:app-models-report-updated-at"}
```

The domain is every value a write, an insert or a comparison names; the enum's own members are in no fact, and here all four are written. `updated_at` has no known value, so it has no machine.

The machine of `status` has the transition from no row and one per value each of the five writes can write. Each starts from the value its path last established: a test (a condition or a filter) that leaves one value, or the activation's own earlier write.

| `from` | `to` | `by` (in `U/effect:app-…`) | Why `from` |
|---|---|---|---|
| no row | `PENDING` | `api-create-report-callee-s-add` | an insert |
| `FAILED` | `PENDING` | `cli-retry-write-receiver-report-status` | `report.status != FAILED` was false |
| `PENDING` | `RUNNING` | `tasks-generate-report-write-receiver-report-status-0` | `report.status != PENDING` was false |
| `RUNNING` | `DONE` | `tasks-generate-report-write-receiver-report-status-2` | its own write of `RUNNING` on every path to it |
| `RUNNING` | `FAILED` | `tasks-generate-report-write-receiver-report-status-1` | the same |
| `RUNNING` | `PENDING` | `tasks-generate-report-write-receiver-report-status-1` | the same |
| `RUNNING` | `PENDING` | `tasks-requeue-stuck-write-receiver-report-status` | the read's filter `Report.status == RUNNING` |
| `PENDING` | `PENDING` | `tasks-requeue-stuck-write-receiver-report-status` | its own write of `PENDING`, on a path through a second turn of the loop |

```json
{"id":"reports/db/store:report/var:status/machine:status","transitions":[
  {"from":"none","to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},"by":"U/effect:app-api-create-report-callee-s-add"},
  {"from":{"member":{"module":"app.models","name":"ReportStatus.FAILED"}},"to":{"member":{"module":"app.models","name":"ReportStatus.PENDING"}},
   "by":"U/effect:app-cli-retry-write-receiver-report-status"},
  … five more, in the order of the table]}
```

Without the second rule, the writes of lines 50 and 57 would start from any value, and a `DONE` row would seem a legal place for them; the code relies on having written `RUNNING` itself. The same rule gives `requeue_stuck`'s write, which is in a loop, a transition from `PENDING`: the rule does not tell one turn's row from the next. A transition to its own value is then no exit of its state, or it would make `PENDING`'s exit sure and the stranded row would not be predicted (proposed, pending the owner's yes).

## 4. Predicates

One per condition operand and one per comparison of a query filter, under the service of the handler. `generate_report` decides seven:

| Predicate (`reports/worker/pred:app-tasks-generate-report-…`) | `from` | compares, from its fact's `compares` |
|---|---|---|
| `condition-report-is-none` | its obligation | |
| `condition-report-status-reportstatus-pending-0` | its obligation | `status` |
| `condition-not-orders` | its obligation | |
| `condition-self-request-retries-self-max-retries` | its obligation | |
| `condition-report-status-reportstatus-pending-1` | its obligation | `status` |
| `condition-webhook-url` | its obligation | |
| `callee-s-query-filter-order-by-offset-limit-all-order-created-between-report-start-report-end` | the filter `Order.created.between(report.start, report.end)` of the read on lines 38–40 | |

```json
{"id":"reports/worker/pred:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
 "from":{"obligation":"U/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0"}}
{"id":"reports/worker/pred:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all-order-created-between-report-start-report-end",
 "from":{"filter":{"effect":"U/effect:app-tasks-generate-report-callee-s-query-filter-order-by-offset-limit-all",
                   "text":"Order.created.between(report.start, report.end)"}}}
```

A predicate's slug is its obligation's, or its read's followed by the filter's text: both are made from the code's symbols, and the text and comparison stay in the fact. `requeue_stuck`'s read decides `…-report-status-reportstatus-running` and `…-report-updated-at-cutoff`, both about a state variable.

## 5. The behavior of `generate_report`

`reports/worker/beh:generate-report`, from the flow of section 1.1: 25 nodes, one per effect (12) and per obligation (13), in the order of the code, and 36 edges. A node's slug is its effect's or obligation's without the handler's slug `app-tasks-generate-report-`.

| # | Node (`B/n:…`) | `kind` | Line | `decides` |
|---|---|---|---|---|
| 1 | `callee-s-get` | `read` | 28 | |
| 2 | `condition-report-is-none` | `condition` | 29 | its predicate |
| 3 | `condition-report-status-reportstatus-pending-0` | `condition` | 29 | its predicate |
| 4 | `exit-return-0` | `exit` | 30 | |
| 5 | `write-receiver-report-status-0` | `write` | 31 | |
| 6 | `callee-s-commit-0` | `flush` | 32 | |
| 7 | `loop-while-true` | `loop` | 37 | |
| 8 | `callee-s-query-filter-order-by-offset-limit-all` | `read` | 38–40 | the filter's predicate |
| 9 | `condition-not-orders` | `condition` | 41 | its predicate |
| 10 | `exit-break` | `exit` | 42 | |
| 11 | `loop-for-o-in-orders` | `loop` | 43 | |
| 12 | `callee-s3-put-object` | `write` | 48 | |
| 13 | `handler-clienterror` | `handler` | 49 | |
| 14 | `condition-self-request-retries-self-max-retries` | `condition` | 50 | its predicate |
| 15 | `write-receiver-report-status-1` | `write` | 50–51 | |
| 16 | `callee-s-commit-1` | `flush` | 52 | |
| 17 | `condition-report-status-reportstatus-pending-1` | `condition` | 53 | its predicate |
| 18 | `callee-self-retry` | `send` | 54 | |
| 19 | `exit-raise` | `exit` | 54 | |
| 20 | `exit-return-1` | `exit` | 55 | |
| 21 | `write-receiver-report-status-2` | `write` | 57 | |
| 22 | `write-receiver-report-url` | `write` | 58 | |
| 23 | `callee-s-commit-2` | `flush` | 59 | |
| 24 | `condition-webhook-url` | `condition` | 61 | its predicate |
| 25 | `callee-requests-post` | `request` | 62 | |

The edges, sorted as stored: an edge with no `from` enters the behavior, one with no `to` leaves it.

| From | To | `when` |
|---|---|---|
| | `callee-s-get` | |
| `callee-requests-post` | | |
| `callee-s-commit-0` | `loop-while-true` | |
| `callee-s-commit-1` | `condition-report-status-reportstatus-pending-1` | |
| `callee-s-commit-2` | `condition-webhook-url` | |
| `callee-s-get` | `condition-report-is-none` | |
| `callee-s-query-filter-order-by-offset-limit-all` | `condition-not-orders` | |
| `callee-s3-put-object` | `handler-clienterror` | raises `botocore.exceptions.ClientError` |
| `callee-s3-put-object` | `write-receiver-report-status-2` | |
| `callee-self-retry` | | raises `celery.exceptions.Retry` |
| `callee-self-retry` | `exit-raise` | |
| `condition-not-orders` | `exit-break` | `true` |
| `condition-not-orders` | `loop-for-o-in-orders` | `false` |
| `condition-report-is-none` | `condition-report-status-reportstatus-pending-0` | `false` |
| `condition-report-is-none` | `exit-return-0` | `true` |
| `condition-report-status-reportstatus-pending-0` | `exit-return-0` | `true` |
| `condition-report-status-reportstatus-pending-0` | `write-receiver-report-status-0` | `false` |
| `condition-report-status-reportstatus-pending-1` | `callee-self-retry` | `true` |
| `condition-report-status-reportstatus-pending-1` | `exit-return-1` | `false` |
| `condition-self-request-retries-self-max-retries` | `write-receiver-report-status-1` | `true` |
| `condition-self-request-retries-self-max-retries` | `write-receiver-report-status-1` | `false` |
| `condition-webhook-url` | | `false` |
| `condition-webhook-url` | `callee-requests-post` | `true` |
| `exit-break` | `callee-s3-put-object` | |
| `exit-raise` | | `raise` |
| `exit-return-0` | | |
| `exit-return-1` | | |
| `handler-clienterror` | `condition-self-request-retries-self-max-retries` | |
| `loop-for-o-in-orders` | `loop-for-o-in-orders` | `iterate` |
| `loop-for-o-in-orders` | `loop-while-true` | `done` |
| `loop-while-true` | `callee-s-query-filter-order-by-offset-limit-all` | `iterate` |
| `loop-while-true` | `callee-s3-put-object` | `done` |
| `write-receiver-report-status-0` | `callee-s-commit-0` | |
| `write-receiver-report-status-1` | `callee-s-commit-1` | |
| `write-receiver-report-status-2` | `write-receiver-report-url` | |
| `write-receiver-report-url` | `callee-s-commit-2` | |

The record, with the first nodes and edges:

```json
{"id":"reports/worker/beh:generate-report","port":"reports/worker/port:generate-report",
 "nodes":[{"id":"B/n:callee-s-get","kind":"read","effect":"U/effect:app-tasks-generate-report-callee-s-get"},
          {"id":"B/n:condition-report-is-none","kind":"condition","obligation":"U/ob:app-tasks-generate-report-condition-report-is-none",
           "decides":["reports/worker/pred:app-tasks-generate-report-condition-report-is-none"]},
          …],
 "edges":[{"to":"B/n:callee-s-get"},{"from":"B/n:callee-requests-post"},
          {"from":"B/n:callee-s3-put-object","to":"B/n:handler-clienterror",
           "when":{"raises":{"package":{"pin":"U/pin:botocore"},"module":"botocore.exceptions","name":"ClientError"}}},
          {"from":"B/n:condition-not-orders","to":"B/n:exit-break","when":"true"},
          …]}
```

What the graph does not know, by design: `while True` has a `done` edge though it never ends by its test; the comprehension's loop has a body of nothing; `self.retry` always raises, so its normal edge to `exit-raise` is never taken. A behavior over-approximates the code: it allows every path the code has, and some it has not.

The other behaviors, in short:

- `reports/scheduler/beh:requeue-stuck`: one node, `B/n:task-app-tasks-requeue-stuck`, of kind `send`, with `starts` the task's entry in place of an effect; edges in and out.
- `reports/api/beh:create-report`: 11 nodes; its flush `B/n:callee-s-commit` has an edge that leaves on `sqlalchemy.exc.IntegrityError`, which no fact names: it comes from the move's evidence (section 6), and no handler encloses line 31.
- `get-report` (3 nodes), `retry` (8), `requeue-stuck` in `worker` (7).

## 6. Moves and verdicts

A move closes at a node that sends a write to a store: a flush with pending writes before it, or a write that is not pending. Its nodes are the closing node and every node on a path to it that starts after the previous closing node, or at the start. No two closing nodes merge by the `write-run` rule: a read of `orders` lies between the claim and each later flush, and the flushes on lines 52 and 59 lie on different paths. A move is named by its closing node, so by its function and the order of its closing site (F-L9). Report-jobs has six:

| Move (`…/beh:`) | Nodes | Reads what it writes | Verdict | Evidence |
|---|---|---|---|---|
| `generate-report/move:callee-s-commit-0` (the claim) | 5: lines 28–32 | `s.get`, two conditions on `status` | `non-atomic` | READ COMMITTED, from Postgres' default |
| `generate-report/move:callee-s-commit-1` | 10: the loop, the upload, lines 49–52 | none: `orders` is not written by anyone | `atomic` | the same |
| `generate-report/move:callee-s-commit-2` | 9: the loop, the upload, lines 57–59 | none | `atomic` | the same |
| `requeue-stuck/move:callee-s-commit` (in `worker`) | 5: lines 67–73 | the read and its filter on `status` | `non-atomic` | the same |
| `retry/move:callee-s-commit` (in `command`) | 5: `cli.py` lines 17–23 | `s.get`, two conditions | `non-atomic` | the same |
| `create-report/move:callee-s-commit` (in `api`) | 6: lines 22–31 | the lookup by `idempotency_key` | `guarded` | the same, and the unique field `idempotency_key`, which the lookup filters by `eq`; `id` is unique too, but no read filters by it |

```json
{"id":"reports/worker/beh:generate-report/move:callee-s-commit-0","closes":"B/n:callee-s-commit-0",
 "nodes":["B/n:callee-s-commit-0","B/n:callee-s-get","B/n:condition-report-is-none",
          "B/n:condition-report-status-reportstatus-pending-0","B/n:write-receiver-report-status-0"],
 "writes":["reports/db/store:report/var:status"],"verdict":"non-atomic",
 "evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}]}
{"id":"reports/worker/beh:requeue-stuck/move:callee-s-commit","closes":"B/n:callee-s-commit",
 "nodes":["B/n:callee-datetime-utcnow","B/n:callee-s-commit","B/n:callee-s-query-filter-all",
          "B/n:loop-for-report-in-stuck-0","B/n:write-receiver-report-status"],
 "writes":["reports/db/store:report/var:status"],"verdict":"non-atomic",
 "evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}]}
{"id":"reports/api/beh:create-report/move:callee-s-commit","closes":"B/n:callee-s-commit",
 "nodes":["B/n:callee-s-add","B/n:callee-s-commit","B/n:callee-s-query-filter-by-one-or-none","B/n:callee-uuid-uuid4",
          "B/n:condition-existing","B/n:condition-req-end-req-start-days-366"],
 "writes":["reports/db/store:report/var:status"],"verdict":"guarded",
 "evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}},
             {"unique":{"fields":["idempotency_key"],
                        "raises":{"package":{"pin":"U/pin:sqlalchemy"},"module":"sqlalchemy.exc","name":"IntegrityError"}}}]}
```

In a copy with `s.get(Report, report_id, with_for_update=True)`, the read has `lock`, and the claim gets `{"lock":{"node":"B/n:callee-s-get"}}` and the verdict `guarded`. With `isolation_level="SERIALIZABLE"`, every move gets `{"isolation":{"level":"serializable","from":{"setting":"U/setting:sqlalchemy-isolation-level"},"raises":{…"sqlalchemy.exc","name":"OperationalError"}}}`; the claim and `retry`, whose reads are one row, become `guarded`; `requeue_stuck`'s, which reads many, stays `non-atomic`.

## 7. The four findings

What the checks of [specification 8.2](../specification/08-mechanical-model.md#82-static-checks) write to `diagnostics.jsonl`, each a warning, in the order stored. A line has `id` (the subject), `code` and `message`.

| `id` | `code` | `message` |
|---|---|---|
| `reports/api/beh:create-report/move:callee-s-commit` | `outcome-unhandled` | prediction: the flush on app/api.py:31 raises sqlalchemy.exc.IntegrityError when another activation has inserted a row with the same idempotency_key first, and create_report does not handle it, so the request ends in the framework's error answer; catch it and answer with the existing report |
| `reports/db/store:report/var:status/machine:status` | `state-stranded` | prediction: a Report left PENDING may never leave it: its only exit, PENDING to RUNNING in generate_report, needs a message, and after the insert of create_report (app/api.py:31), the write of retry, the write of requeue_stuck and the write of generate_report on line 50 that message may not be sent; send it in the same transaction as the write, or let a schedule pick such rows up |
| `reports/worker/beh:generate-report/move:callee-s-commit-0` | `move-race` | prediction: the move closing at app/tasks.py:32 reads Report.status as PENDING and writes RUNNING with nothing in the store to stop another activation, and a second activation of generate_report can make the same change in between; lock the row with with_for_update(), or make the write conditional |
| `reports/worker/beh:requeue-stuck/move:callee-s-commit` | `move-race` | prediction: the move closing at app/tasks.py:73 reads Report.status as RUNNING or PENDING and writes PENDING with nothing in the store to stop another activation, and generate_report can write DONE, FAILED, PENDING or RUNNING in between; lock the rows, or make the write conditional |

Why each, from the records alone:

- **Atomicity.** The claim is `non-atomic`, writes `status`, and its path established `PENDING`; the machine has a transition from `PENDING` made by a port whose trigger is `message`, its own, so a second activation can make it. `requeue_stuck`'s move established `RUNNING`, and `PENDING` on a path through a second turn of its loop: three transitions leave `RUNNING` in `generate_report`, and one leaves `PENDING`; its own `PENDING` to `PENDING` counts here too, though it is no exit. `retry`'s move established `FAILED`, and the only transition from `FAILED` is its own, in a port whose trigger is `command`: not a finding, as a person runs a command once at a time.
- **Composition.** The guarded move of `create_report` has evidence that `raises` `IntegrityError`, and its closing node's edge for it leaves the behavior.
- **Machine.** `PENDING`'s only exit is made in a port triggered by a message. After the insert, every path from the flush's normal edge either passes `generate_report.delay` and leaves it by its edge for `OperationalError`, or does not pass it: no path is sure to send the message. `FAILED`'s exit is a command, `RUNNING`'s include `requeue_stuck`, whose message a schedule sends, and `DONE` has no exit, so none of them is stranded.

## 8. report-jobs-java's worker

The same kinds, with Java's differences. `generateReport`, `ReportTasks.java` lines 47 to 89.

**The insert.** `reports.save(report)` on `ReportController.java` line 49 is a flush that inserts what line 47 built: `inserts = "arg:0"` on Spring Data's `save`. `new Report(…, ReportStatus.PENDING)` passes `status` by position, the fifth argument, which the constructor's map (`this.status = status`, `Report.java` line 46) takes to the field.

```json
{"id":"U/effect:app-reportcontroller-createreport-callee-reports-save","site":"U/site:app-reportcontroller-createreport-callee-reports-save",
 "in":{"module":"app","name":"ReportController.createReport"},"kind":"flush",
 "insert":{"site":"U/site:app-reportcontroller-createreport-callee-report",
           "values":[{"field":"status","value":{"member":{"module":"app","name":"ReportStatus.PENDING"}}}]},
 "source":{"pack":{"id":"U/pack:org-springframework-data-spring-data-jpa"}}}
{"id":"U/stored:app-report","class":{"module":"app","name":"Report"},"unique":["id","idempotencyKey"],
 "rule":"jakarta-persistence-jakarta-persistence-api/rule:store-jakarta-persistence-entity",
 "source":{"pack":{"id":"U/pack:jakarta-persistence-jakarta-persistence-api"}}}
```

**Filters from a method's name.** `reports.findByStatusAndUpdatedAtBefore(ReportStatus.RUNNING, cutoff)` filters by its name, which Spring Data's rule reads: `filters` `[{"text":"ReportStatus.RUNNING", … "status" "eq" RUNNING}, {"text":"cutoff", … "updatedAt" "lt"}]`, each text the argument as written.

**The records.** Entities `reports/api`, `reports/worker`, `reports/scheduler`, `reports/command` and `reports/db`; stores `reports/db/store:report` and `…:order`; provided ports `reports/api/port:createreport` and `…:getreport` (`request`), `reports/worker/port:generatereport` (`message`), `reports/scheduler/port:requeuestuck` (`schedule`, whose behavior is `ReportBeat.requeueStuck`'s, as the schedule calls it with no message) and `reports/command/port:retry` (`command`); the state variables `…/var:status` and `…/var:updatedat`; the machine `…/var:status/machine:status` with the same eight transitions, `by` the effects `app-reportcontroller-createreport-callee-reports-save`, `app-reportctl-retry-callee-report-setstatus`, `app-reporttasks-generatereport-callee-report-setstatus-0` to `-2` and `app-reportbeat-requeuestuck-callee-report-setstatus`.

**The behavior** `reports/worker/beh:generatereport`: 24 nodes, the 11 effects, 12 obligations and one `call` node for `queue.delay(reportId, retries + 1)` on line 76, a call of the repository's own `ReportQueue.delay`. Calls of accessors (`report.getStatus()`, `order.getId()`) are no nodes: their tests and writes are already the caller's.

| # | Node (`B/n:…`) | `kind` | Line |
|---|---|---|---|
| 1 | `callee-reports-findbyid` | `read` | 48 |
| 2–4 | `condition-report-null`, `condition-report-getstatus-reportstatus-pending-0`, `exit-return-0` | | 49–50 |
| 5–6 | `callee-report-setstatus-0` (`write`), `callee-reports-save-0` (`flush`) | | 52–53 |
| 7–11 | `loop-for-int-page-0-page`, `callee-orders-findbycreatedbetweenorderbyid` (`read`), `condition-batch-isempty`, `exit-break`, `loop-for-var-order-batch` | | 56–62 |
| 12–13 | `callee-s3-putobject` (`write`), `handler-s3exception` | | 70–72 |
| 14–17 | `condition-retries-max-retries`, `callee-report-setstatus-1`, `callee-reports-save-1`, `condition-report-getstatus-reportstatus-pending-1` | | 73–75 |
| 18 | `callee-queue-delay` | `call` | 76 |
| 19 | `exit-return-1` | `exit` | 78 |
| 20–22 | `callee-report-setstatus-2`, `callee-report-seturl`, `callee-reports-save-2` | | 81–83 |
| 23–24 | `condition-webhookurl-isempty`, `callee-http-post-uri-body-retrieve-tobodilessentity` (`request`) | | 85–86 |

The call node has an edge that leaves on `org.springframework.amqp.AmqpException`, which `ReportQueue.delay`'s send raises and nothing there handles. The send itself is in no behavior, by the shortcut of [specification 8.3](../specification/08-mechanical-model.md#83-records): stage 3 sees none of `ReportQueue.delay`'s four callers send.

```json
{"id":"reports/worker/beh:generatereport/move:callee-reports-save-0","closes":"B/n:callee-reports-save-0",
 "nodes":["B/n:callee-report-setstatus-0","B/n:callee-reports-findbyid","B/n:callee-reports-save-0",
          "B/n:condition-report-getstatus-reportstatus-pending-0","B/n:condition-report-null"],
 "writes":["reports/db/store:report/var:status"],"verdict":"non-atomic",
 "evidence":[{"isolation":{"level":"read-committed","from":{"default":"postgres/rule:setting-isolation-level"}}}]}
```

The Java reference is checked for form and anchors only. Two of the checks could not run on it in stage 3 anyway: `ReportQueue.delay` sends to the queue named `reports`, and only stage 5 wires that name to the listener of `generateReport`; and Spring Data runs each repository call in a transaction of its own, so the claim's read and write are two transactions, which no level can guard.

## 9. Anchors

| Record | Anchored at |
|---|---|
| `flow` | the `def` line of its function, or the first line of its module |
| `stored`, `store` | the `class` line: `models.py` line 16 for `Report` |
| `state_var` | the field's assignment in the class: line 23 for `status` |
| provided `port` | its entry's site: the decorator, or the schedule's write |
| `behavior` | its handler's `def` line, or a schedule's write |
| `predicate` | its obligation's line, or its read's lines |
| `move` | its closing node's line: `tasks.py` line 32 for the claim |
| `entity`, required `port`, `machine` | none: they stand for no one place in the code |

## 10. What the sample showed

Points where the plan's proposal did not fit, each with what the sample does; the owner's yes is pending on all of them.

1. **Order and nesting are a fact of their own.** A field on each effect and obligation cannot say how `report is None or report.status != PENDING` combines its two operands, where a `try` with no obligation begins, or that a conditional expression decides before its write. A `flow` per function says all three.
2. **Tests need their comparison.** Machines start a transition from the value a test established, and the obligation's slug has lost the operator. A condition has `text` and `compares`; a query filter is the same test inside the store and gets the same form.
3. **Uniqueness needs a fact.** The unhandled conflict comes from `unique=True`, which no fact held. A `stored` fact per stored class holds the unique fields and the version column.
4. **An insert is marked whatever its values.** `insert` names the constructor call, so a call that passes only variables is still a way in, to an unknown value.
5. **A unique field guards an insert.** Without it, `create_report`'s lookup-then-insert is `non-atomic` and the atomicity check predicts a fifth finding; with it, the move is `guarded`, and the `IntegrityError` the second insert gets is what the composition check asks to be handled, as a serialization error is under SERIALIZABLE.
6. **The composition check covers what a store answers from its state.** By the specification's first wording, `generate_report.delay` in `retry` and in `requeue_stuck` raises `OperationalError` with no handler, two more findings. A broker that is down is a fault of an outside system, which the interpreter injects in milestone 5; what two correct activations cause by themselves (a unique conflict, a serialization failure, a stale version) is the check's.
7. **A command is not run twice at once.** "Any port can be activated again" makes `retry`'s move a finding: two `reportctl retry` runs both read `FAILED`. The check takes a command as run once at a time, since a person runs it; the other triggers can be activated again.
8. **Moves need the machine.** "Another activation can write the variable" holds for every writer of `status`, and would make `retry`'s move a finding through `generate_report`. Another activation must be able to change the value the move read: a transition from that value.
9. **Stranded needs the triggers and the senders.** A message from a schedule always comes again; a request or a command can always be made by someone outside. An exit is sure when its port has such a trigger, when a schedule's behavior sends its message, when the way in's own behavior makes it later on every path, or when it sends its message on every path and the send cannot fail. The check is over-approximate: it lists `generate_report`'s write of line 50 among the ways in, since `self.retry` raises `Retry` and the graph cannot tell that the message was sent.
10. **Node kinds are the facts' own words.** `commit` is `flush`, as in the glossary; `reply` is an `exit` of a route's behavior; a lock is a `read` with `lock`. The kinds are the seven effect kinds, `call`, and the four obligation kinds.
11. **Evidence sits on the move only.** A verdict is a move's, so its evidence is listed there, each piece naming its node where it has one.
12. **Buckets and queues wait for stage 5.** A bucket here is named only by a configuration read and a queue only by the task it starts; stores are the stored classes until stage 5 binds the configuration and the broker.
