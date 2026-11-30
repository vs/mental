# Milestone 2: a sample of the reference

**Status:** agreed with the owner, 2026-11-29: the seven points of [section 7](#7-what-the-sample-showed) stand as written. A sample written by hand to settle the record fields of the [milestone 2 plan](milestone-2-facts.md#5-records) before the whole reference is written. It covers one function in each example: `generate_report` in [`tasks.py`](../../examples/report-jobs/src/app/tasks.py) and `generateReport` in [`ReportTasks.java`](../../examples/report-jobs-java/src/main/java/app/ReportTasks.java). Nothing here is in the reference yet, and no test reads it.

IDs are shown without their prefix `reports/unit:reports/`. A stored record is one line; the examples below are wrapped to fit the page, and they are in the form the `model` crate writes since step 2. Every record also gets an anchor (file, lines, quote); the tables give the line instead.

## 1. Entry points

| Example | Line | Code | Record |
|---|---|---|---|
| Python | 25 | `@celery.task(bind=True, max_retries=3, default_retry_delay=30)` | `entry:task-app-tasks-generate-report` |
| Java | 46 | `@RabbitListener(queues = ReportQueue.NAME)` | `entry:task-app-reporttasks-generatereport` |

```json
{"id":"reports/unit:reports/entry:task-app-reporttasks-generatereport",
 "kind":{"task":{"handler":{"module":"app","name":"ReportTasks.generateReport"},"queue":"reports"}},
 "site":"reports/unit:reports/site:app-reporttasks-generatereport-decorator-rabbitlistener",
 "source":{"pack":{"id":"reports/unit:reports/pack:org-springframework-amqp-spring-rabbit"}}}
{"id":"reports/unit:reports/entry:task-app-tasks-generate-report",
 "kind":{"task":{"handler":{"module":"app.tasks","name":"generate_report"},
                 "name":"app.tasks.generate_report","bound":true,"max_retries":3,"retry_delay":30000}},
 "site":"reports/unit:reports/site:app-tasks-generate-report-decorator-celery-task",
 "source":{"pack":{"id":"reports/unit:reports/pack:celery"}}}
```

## 2. Effects

An effect's slug is the slug of its site.

**Python, 12 effects:**

| Line | Code | Effect | `kind` | `on` | Other fields |
|---|---|---|---|---|---|
| 28 | `s.get(Report, report_id)` | `…callee-s-get` | `read` | class `Report` | |
| 31 | `report.status = ReportStatus.RUNNING` | `…write-receiver-report-status-0` | `write` | `Report.status` | `pending`; `values`: `RUNNING` |
| 32 | `s.commit()` | `…callee-s-commit-0` | `flush` | | |
| 38–40 | `s.query(Order)….all()` | `…callee-s-query-filter-order-by-offset-limit-all` | `read` | class `Order` | |
| 48 | `s3.put_object(Bucket=BUCKET, …)` | `…callee-s3-put-object` | `write` | bucket from `config:reports-bucket` | `raises`: `ClientError` |
| 50–51 | `report.status = (FAILED if … else PENDING)` | `…write-receiver-report-status-1` | `write` | `Report.status` | `pending`; `values`: `FAILED`, `PENDING` |
| 52 | `s.commit()` | `…callee-s-commit-1` | `flush` | | |
| 54 | `self.retry(exc=exc)` | `…callee-self-retry` | `send` | `entry:task-app-tasks-generate-report` | `raises`: `Retry` |
| 57 | `report.status = ReportStatus.DONE` | `…write-receiver-report-status-2` | `write` | `Report.status` | `pending`; `values`: `DONE` |
| 58 | `report.url = f"s3://…"` | `…write-receiver-report-url` | `write` | `Report.url` | `pending` |
| 59 | `s.commit()` | `…callee-s-commit-2` | `flush` | | |
| 62 | `requests.post(WEBHOOK_URL, …, timeout=10)` | `…callee-requests-post` | `request` | URL from `config:webhook-url` | `timeout`: 10000 |

`io.StringIO`, `csv.writer` and `buf.getvalue` are in the standard library's inert part and give no effect. `Session()` on line 27 gives none either: the transaction starts at the first read.

**Java, 11 effects:**

| Line | Code | Effect | `kind` | `on` | Other fields |
|---|---|---|---|---|---|
| 48 | `reports.findById(reportId)` | `…callee-reports-findbyid` | `read` | class `Report` | |
| 52 | `report.setStatus(ReportStatus.RUNNING)` | `…callee-report-setstatus-0` | `write` | `Report.status` | `pending`; `values`: `RUNNING`; `through`: `Report.setStatus` |
| 53 | `reports.save(report)` | `…callee-reports-save-0` | `flush` | | |
| 57 | `orders.findByCreatedBetweenOrderById(…)` | `…callee-orders-findbycreatedbetweenorderbyid` | `read` | class `Order` | |
| 70 | `s3.putObject(…)` | `…callee-s3-putobject` | `write` | bucket from `config:reports-bucket` | `raises`: `S3Exception` |
| 73 | `report.setStatus(retries >= MAX_RETRIES ? FAILED : PENDING)` | `…callee-report-setstatus-1` | `write` | `Report.status` | `pending`; `values`: `FAILED`, `PENDING`; `through` |
| 74 | `reports.save(report)` | `…callee-reports-save-1` | `flush` | | |
| 81 | `report.setStatus(ReportStatus.DONE)` | `…callee-report-setstatus-2` | `write` | `Report.status` | `pending`; `values`: `DONE`; `through` |
| 82 | `report.setUrl("s3://…")` | `…callee-report-seturl` | `write` | `Report.url` | `pending`; `through`: `Report.setUrl` |
| 83 | `reports.save(report)` | `…callee-reports-save-2` | `flush` | | |
| 86–87 | `http.post().uri(webhookUrl)….toBodilessEntity()` | `…callee-http-post-uri-body-retrieve-tobodilessentity` | `request` | URL from `config:reports-webhook-url` | |

`queue.delay(reportId, retries + 1)` on line 76 is no effect of `generateReport`: it calls the repository's own `ReportQueue.delay`, and the send is an effect there.

```json
{"id":"reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-0",
 "site":"reports/unit:reports/site:app-tasks-generate-report-write-receiver-report-status-0",
 "in":{"module":"app.tasks","name":"generate_report"},"kind":"write","pending":true,
 "on":{"store":{"class":{"module":"app.models","name":"Report"},"field":"status"}},
 "values":[{"member":{"module":"app.models","name":"ReportStatus.RUNNING"}}],
 "source":{"pack":{"id":"reports/unit:reports/pack:sqlalchemy"}}}
{"id":"reports/unit:reports/effect:app-reporttasks-generatereport-callee-report-setstatus-0",
 "site":"reports/unit:reports/site:app-reporttasks-generatereport-callee-report-setstatus-0",
 "in":{"module":"app","name":"ReportTasks.generateReport"},"kind":"write","pending":true,
 "on":{"store":{"class":{"module":"app","name":"Report"},"field":"status"}},
 "values":[{"member":{"module":"app","name":"ReportStatus.RUNNING"}}],
 "through":{"module":"app","name":"Report.setStatus"},
 "source":{"pack":{"id":"reports/unit:reports/pack:jakarta-persistence-jakarta-persistence-api"}}}
```

## 3. Obligations

An obligation's slug is its function, its kind and its text as written; two that give one slug are counted.

| Kind | Python (13) | Java (12) |
|---|---|---|
| `condition` | 29 `report is None` → `…condition-report-is-none` | 49 `report == null` → `…condition-report-null` |
| `condition` | 29 `report.status != ReportStatus.PENDING` → `…condition-report-status-reportstatus-pending-0` | 49 `report.getStatus() != ReportStatus.PENDING` → `…condition-report-getstatus-reportstatus-pending-0` |
| `exit` | 30 `return` → `…exit-return-0` | 50 `return` → `…exit-return-0` |
| `loop` | 37 `while True` → `…loop-while-true` | 56 `for (int page = 0; ; page++)` → `…loop-for-int-page-0-page` |
| `condition` | 41 `not orders` → `…condition-not-orders` | 59 `batch.isEmpty()` → `…condition-batch-isempty` |
| `exit` | 42 `break` → `…exit-break` | 60 `break` → `…exit-break` |
| `loop` | 43 `for o in orders` → `…loop-for-o-in-orders` | 62 `for (var order : batch)` → `…loop-for-var-order-batch` |
| `handler` | 49 `except ClientError` → `…handler-clienterror` | 72 `catch (S3Exception e)` → `…handler-s3exception` |
| `condition` | 50 `self.request.retries >= self.max_retries` → `…condition-self-request-retries-self-max-retries` | 73 `retries >= MAX_RETRIES` → `…condition-retries-max-retries` |
| `condition` | 53 `report.status == ReportStatus.PENDING` → `…condition-report-status-reportstatus-pending-1` | 75 `report.getStatus() == ReportStatus.PENDING` → `…condition-report-getstatus-reportstatus-pending-1` |
| `exit` | 54 `raise` → `…exit-raise` | (the retry is the call on line 76) |
| `exit` | 55 `return` → `…exit-return-1` | 78 `return` → `…exit-return-1` |
| `condition` | 61 `WEBHOOK_URL` → `…condition-webhook-url` | 85 `!webhookUrl.isEmpty()` → `…condition-webhookurl-isempty` |

```json
{"id":"reports/unit:reports/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
 "in":{"module":"app.tasks","name":"generate_report"},"kind":"condition","source":"extractor"}
```

## 4. Tracked fields

Only the tests and writes inside the sampled function are listed; the whole reference lists every function's.

```json
{"id":"reports/unit:reports/field:app-models-report-status",
 "owner":{"module":"app.models","name":"Report"},"name":"status",
 "tests":["reports/unit:reports/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-0",
          "reports/unit:reports/ob:app-tasks-generate-report-condition-report-status-reportstatus-pending-1"],
 "writes":["reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-0",
           "reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-1",
           "reports/unit:reports/effect:app-tasks-generate-report-write-receiver-report-status-2"],
 "source":{"pack":{"id":"reports/unit:reports/pack:sqlalchemy"}}}
{"id":"reports/unit:reports/field:app-models-report-updated-at",
 "owner":{"module":"app.models","name":"Report"},"name":"updated_at",
 "implicit":"sqlalchemy/rule:store-sqlalchemy-orm-decl-api-declarative-base",
 "source":{"pack":{"id":"reports/unit:reports/pack:sqlalchemy"}}}
```

The Java twins are `field:app-report-status`, tested through `getStatus()` and written through `setStatus()`, and `field:app-report-updatedat`, written by Hibernate's `@UpdateTimestamp`. The tests of `updated_at` are in `requeue_stuck`, outside the sample.

## 5. Calls

`generate_report` calls no function of the repository: 0 records. `generateReport` calls 10:

| To | Sites |
|---|---|
| `Report.getStatus`, `Report.setStatus`, `Report.getStart`, `Report.getEnd`, `Report.getId`, `Report.setUrl` | 2, 3, 1, 1, 1, 1 |
| `Order.getId`, `Order.getCreated`, `Order.getTotalCents` | 1 each |
| `ReportQueue.delay` | 1 |

```json
{"id":"reports/unit:reports/call:app-reporttasks-generatereport-to-app-reportqueue-delay",
 "from":{"module":"app","name":"ReportTasks.generateReport"},"to":{"module":"app","name":"ReportQueue.delay"},
 "sites":["reports/unit:reports/site:app-reporttasks-generatereport-callee-queue-delay"],"source":"extractor"}
```

## 6. Configuration reads

| Example | Line | Code | Record | `required` |
|---|---|---|---|---|
| Python | 21 | `BUCKET = os.environ["REPORTS_BUCKET"]` | `config:reports-bucket` | yes |
| Python | 22 | `WEBHOOK_URL = os.environ.get("WEBHOOK_URL")` | `config:webhook-url` | no |
| Java | 33 | `@Value("${reports.bucket}") String bucket` | `config:reports-bucket` | yes |
| Java | 34 | `@Value("${reports.webhook-url:}") String webhookUrl` | `config:reports-webhook-url` | no |

```json
{"id":"reports/unit:reports/config:webhook-url","name":"WEBHOOK_URL","required":false,
 "sites":["reports/unit:reports/site:app-tasks-callee-os-environ-get"],"source":{"pack":{"id":"reports/unit:reports/pack:stdlib"}}}
{"id":"reports/unit:reports/config:reports-webhook-url","name":"reports.webhook-url","required":false,
 "sites":["reports/unit:reports/site:app-reporttasks-init-decorator-value-1"],
 "source":{"pack":{"id":"reports/unit:reports/pack:org-springframework-spring-beans"}}}
```

## 7. What the sample showed

Seven points where the proposed fields did not fit, each with what the sample does about it. The owner agreed to all seven on 2026-11-29; points 1 and 5 are decisions D13 and D14 of the plan.

1. **A Java write goes through a setter.** `report.setStatus(RUNNING)` is a call to the repository's own method, and the assignment is in `Report.setStatus`, where the value is a parameter. The sample puts the write at the call, where the value is known, and names the setter in `through`. Decided, 2026-11-29 (plan D13): a method whose whole body is one assignment of a parameter to a field, or one return of a field, is an **accessor**, and an effect or test through it belongs to the caller. The call record stays.
2. **Written values.** Stage 3 builds the lifecycle machine from the values written, so a write carries `values`: the enum members or literals it can write, both for a conditional expression. A value that is neither (`report.url = f"…"`) has none.
3. **What a flush flushes.** `s.commit()` sends everything pending in the session; `reports.save(report)` sends the one object it is given. The sample leaves this to the pack rule that `flush` rests on; if stage 3 needs it on the record, it becomes a field `scope`: `session` or `argument`.
4. **A task and a queue listener are one kind.** Celery's task has a name, a retry policy and a `bind` option; Spring's listener has a queue. The sample keeps the kind `task` for both, with the fields each has.
5. **Settings are missing as a fact.** `celery.conf.task_acks_late = True` changes delivery to at-least-once, which is what makes the duplicate claim possible; `sessionmaker(expire_on_commit=False)` decides whether a later attribute read is a store read. Neither is an entry point, an effect or a configuration read. Decided, 2026-11-29 (plan D14), a seventh fact kind, `setting`: a library option the code fixes, with its value and the rule that gives it meaning. The schedule in `celery.conf.beat_schedule` stays an entry point.
6. **Java configuration has two steps.** The code reads the property `reports.bucket`; `application.properties` maps it to the environment variable `REPORTS_BUCKET`. The sample names the property. Following it to the variable needs a reader for properties files, which belongs with Java's build model, not here.
7. **A repository interface method is an effect.** `OrderRepository.findByCreatedBetweenOrderById` is declared in the repository with no body; Spring Data implements it from its name. The sample makes the call a `read`, by a pack rule on interfaces that extend `JpaRepository`, and writes no call record for it.

Smaller corrections to the plan's table: an effect's ID is the whole slug of its site (`effect:app-tasks-generate-report-callee-s-commit-0`); an entry's fields differ by library as well as by kind; a `request` effect carries its `timeout`.
