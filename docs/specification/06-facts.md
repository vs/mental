# 6.5 Facts

**Status: Built**, except what an accessor is recorded at (below).

From the resolved sites and its own walk of each function, the extractor writes:

| Fact | How |
|---|---|
| **call graph** | one edge per distinct pair of repository functions. Calls into packs become effects or slots; unresolved calls are counted separately |
| **obligations** | what an LLM summary must later mention: each operand of a condition, each loop, each `except` handler and each exit (below) |
| **effects** | each call that reaches outside (a database read or write, a send, an HTTP call, a file, a clock), with what it does taken from the pack. An ORM write is two facts: assigning a mapped attribute, or `session.add`, is a **pending write**, and `session.commit()` is a **flush** that sends the session's pending writes and ends the transaction (owner choice, 2026-11-29). A constructor's assignment to the object's own fields builds the object and is no effect |
| **state variables** | found as **tracked fields**: each stored field that code tests, in a condition or a query filter, and that changes after its row is created, with every test and write. A field only tested is a key; one only written is output. In report-jobs: `Report.status`, and `Report.updated_at`, which the library writes on every update (owner choice, 2026-11-29). The other stored copies of the same fact are experiment A1 |
| **entry points** | routes, tasks, schedules, commands, through pack **slots** |
| **settings** | each library option the code fixes to a value that a pack rule names, such as `task_acks_late = True` or `expire_on_commit=False` (owner choice, 2026-11-29) |
| **configuration reads** | each environment variable the code reads, and whether the read has a default |

What counts as an obligation:

- Conditions are the tests of `if`, `elif`, a conditional expression, an `assert` and a comprehension's `if`, and each `case` of a `match` with the operands of its guard. Each operand is one obligation: `report is None` and `report.status != PENDING` are two. A `case _:` is a condition too, though it always matches (owner choice, 2026-11-30).
- A `while` loop's test is its header, not a condition. A comprehension's `for` is a loop.
- Exits are a `return` before the end, `raise`, `break` and `continue`. A `return` is at the end when it is the last statement the function runs: the last of the body, or the last of an `if` branch, a `with`, a `case`, an `except` clause, a `finally`, a loop's `else` or a `try` body with no `else` that is itself at the end. A loop body never is.
- An exception a call may raise with no handler in the function belongs to the library's pack (owner choice, 2026-11-29).

An **accessor** is a method whose whole body is one assignment of a parameter to a field, or one return of a field. A write or test through an accessor is recorded at the call, in the caller, with the accessor in `through`, and the call is both an edge and an effect (owner choice, 2026-11-29). Only report-jobs-java's hand-written reference does so yet; Python's extractor records the access where it is written (shortcut, until a project with an accessor is measured).

Extractors never guess. Every fact carries an anchor, and the output is deterministic.

**Fact records.** Each fact is a record under its build unit. A definition is written as in a site's outcome, by `module` and `name`. A field the code gives no value for is left out.

| Kind | ID | Fields |
|---|---|---|
| `entry` | `…/entry:task-app-tasks-generate-report`: the kind and the handler's name; a schedule takes its own name, or its handler's when it has none | `kind`, one of four with its own fields: `route` (`handler`; `method`; `path` as the decorator writes it; `router`, the definition of the object it is registered on, left out on a Java route or when that object has no definition in the repository), `task` (`handler`, `name`, `queue`, `bound`, `max_retries`, `retry_delay`), `schedule` (`runs`, the `entry` it starts with a message or the `handler` it calls; `name`; `every`) or `command` (`handler`, `name`, `group`). Then `site`: the decorator or write that registers it |
| `effect` | `…/effect:app-tasks-generate-report-callee-s-commit-0`: the slug of its site | `site`; `in`: the function's definition; `kind`: `read`, `write`, `flush`, `send`, `request`, `clock` or `random`; `pending`, on a write held until a flush; `on`: what it touches, one of `store` (the mapped `class`, with `field` when one attribute is touched), `config` (the configuration read that names a bucket or a URL), `entry` (the entry point a send starts) or `named` (a queue, bucket or address the code names by a literal); `values`: what a write can write, each a `member` of an enum or a `literal` as written; `through`: the accessor's definition; `raises`: the exceptions the rule names, as external targets; `timeout`; `filters`, `rows` and `lock` on a read, `filters` on a conditional update and `insert` on an insert (below) |
| `field` | `…/field:app-models-report-status`: the owner and the attribute | `owner`: the class's definition; `name`; `tests`: the obligations and effects that test it; `writes`: the effects that write it; `implicit`: the pack rule by which the library writes it |
| `obligation` | `…/ob:app-tasks-generate-report-condition-report-is-none`: the function, the kind and the text as written: a condition's operand, a loop's header, a handler's types, and for an exit its keyword alone (`exit-return`, `exit-raise`). An obligation outside any function belongs to its module. One in a `def`'s or `class`'s decorators, parameters, annotations or bases belongs to the scope around it, where Python runs it, as a call there does | `in`; `kind`: `condition`, `loop`, `handler` or `exit`; a condition's `text` and `compares` (below) |
| `call` | `…/call:app-api-create-report-to-app-tasks-generate-report` | `from`; `to`; `sites`. The target is a function or method of the repository. A call that names a class is no edge. Nor is a call to a method that the repository only declares and a pack rule gives its meaning, such as a Spring Data query method. |
| `config` | `…/config:webhook-url`: the name read | `name`; `required`; `sites`, left out when the read is no site, as a subscript `os.environ["X"]` is not |
| `setting` | `…/setting:celery-task-acks-late`: the package and the option | `name`; `value`, as written; `site`; `rule`: the pack rule that gives it meaning |
| `stored` | `…/stored:app-models-report`: the stored class (below) | `class`; `unique`; `version`; `rule` |
| `flow` | `…/flow:app-tasks-generate-report`: the function or module (below) | `in`; `steps` |
| `pack` | `…/pack:celery`: the package | `pin`, left out for the standard library and a database; `ecosystem`; `package`; `version`, left out for a database ([6.6](06-packs.md#66-packs)); `format`; `generator`; `digest`; `class`: `modelled` or `inert`; `closed` |

Every fact has a `source`: `extractor`, or `pack` with the `id` of the model's `pack` record, plus `unchecked` when it rests on a member of a pack type ([6.6](06-packs.md#66-packs)). Durations (`every`, `retry_delay`, `timeout`) are whole milliseconds. Sets are sorted. Obligations are counted as sites are: two in one function with one slug get their order, from 0.

**Entry points, settings, configuration reads and calls.** The first three come from the rules of the packs the build uses. A rule matches at a site by the symbol it names: a decorator's site for a slot, a call's site for a setting or a configuration read by call.

- A rule that names a member (`Celery.conf` with `task_acks_late`) matches a write to that member. Finding what the receiver is defined as is the one step of the pack lookup, so the rule matches even when ty has no type for the receiver; the fact then closes the write's site.
- A subscript, such as `os.environ["X"]`, is no site. The same one step finds what it reads.
- A rule takes a value from the code as written: a string, number or boolean literal, a name as written, or the function a decorator decorates. Where the code gives anything else for a field the fact needs, there is no fact. A field the code leaves out is left out of the fact.
- A schedule's item that names no task's entry registers nothing.
- A route's `router` is what the decorator's receiver is defined as, by the same one step, so a router imported from another module is named where it is assigned. It is kept only when that is a name bound once in its scope by an assignment, as for an effect's receiver (below). A parameter, an attribute such as `self.router`, a loop target, a name assigned twice or one a library defines gives no `router`.
- The reads of one configuration name are one record, anchored at the first read and required when any read is. When no read is required and an entry point reaches one, the warning `config-optional` says that the model carries both cases.
- A call is an edge when its site resolves to a function of the repository. The edge starts at the function, class or module whose body makes the call, so a call in a default value, a return annotation, a decorator or a class's bases belongs to the enclosing scope. Calling a class makes no edge, and a decorator is applied, not called.
- When two facts share one ID, such as an option set twice, neither is written. Which one holds is for the run to say, and the sites stay open.

**Effects and tracked fields.**

- An effect is a call whose site an effect rule is about. Where ty has no type for the receiver, it is a call whose member a rule is about, on the type a rule gives the receiver: the function a slot decorates (`generate_report` is a `Task`), a decorated function's first parameter when its rule holds (`self` with `bind=True`), or a name assigned from a call a rule describes (`s3 = boto3.client("s3")` is the pack type `s3-client`).
- That name, or the decorated function, must be bound once in its scope. A second assignment, a loop, `with`, `except` or pattern target, a parameter, an import, or a `def` or `class` of that name leaves it with no type. An effect on a pack type's member says `unchecked` in its source.
- What an effect touches comes from its rule's `on`. A literal is `named`. A receiver or argument that stands for a task's handler is that task's `entry`. One that is an instance of a stored class, or names it, is `store`. A name assigned a configuration read is `config`.
- A class is **stored** when a base is a name assigned from a call a store rule is about, or another stored class. Its **stored fields** are the class attributes assigned a call of the rule's `field`, with or without an annotation. When that call gives the rule's `written_by`, the library writes the field on every update.
- A write to a stored field of an instance is a **pending write**. It has `values` when every value it can write is a literal as written or a **member**: a class attribute the repository assigns a literal (`ReportStatus.PENDING`). Both branches of a conditional expression count. A write in `__init__` to the object's own field builds it and is no effect.
- A stored field is **tracked** when a condition reads it, or a read of its class filters on it by argument or keyword, and a pending write or the library writes it.

**The facts stage 3 reads** (owner choices, 2026-12-07 and 2026-12-08). Stage 3 reads only facts and packs, so anything it needs from the code must be a stage 2 field. Java's facts feed the same stage 3. The isolation level is a setting, from `create_engine(isolation_level=…)` and `execution_options(isolation_level=…)` by rules of SQLAlchemy's pack ([8.1](08-mechanical-model.md#81-moves-and-verdicts)). A route's `path` is the decorator's argument alone: it is not composed with the router's `prefix` or the `include_router` that mounts it (F-G2).

- **An insert** is the way into a row and the first value of its tracked fields. An effect has `insert` when its rule's `inserts` selector finds a call of a stored class, as in `s.add(Report(…))` or Spring Data's `save(new Report(…))`, or a name bound once in its scope to such a call, as `s.add(report)` after `report = Report(…)`. `insert` holds `site`, the constructor call's site, and `values`: one `{"field", "value"}` per stored field the call gives a member or a literal, sorted by field. A call gives a value in one of three ways: by keyword; by position, through the parameter-to-field map of the repository's own constructor whose body assigns the parameter to the field at its top level (`self.status = status`, `this.status = status`); or, for a field the call leaves out, by the column default that the store rule's `default_by` names, since the library decides when a default applies. That last entry has `"default": true`.
- When the stored class has no constructor of its own but a repository class among its bases has one, an insert's call gives no entry, since that constructor may set any field. A field given anything else has no entry. An insert with no entry still has `insert` with its `site`, since it is still the way into a row. A pending write's `values` stay the values one field can take.
- **A comparison** says what a test compares: `store`, the stored class and field as in an effect's `on`; `op`, one of `eq`, `ne`, `lt`, `le`, `gt`, `ge`, `in` and `not-in`, left out when the test is no such operator (`Order.created.between(…)`); and `values`, written as a pending write's, left out unless every value compared is a member or a literal. `is` is `eq`, `is not` is `ne`, and a `not` on the operand negates the operator. A condition obligation has `text`, its operand as written with each run of whitespace made one space, and `compares` when the operand compares a stored field of an instance or of its class.
- **A query's tests.** A read, and a write with a `WHERE` (a conditional update), has `filters`: one `{"text", "compares"}` per comparison its rule's `filters` selectors find, sorted, with `text` as written and `compares` as above when it applies. A read has `rows`, `one` or `many`, from its rule. It has `lock`, `true`, when its rule's `lock` selector finds a value other than `False` or `None`: the rows it returns stay locked until its transaction ends (`with_for_update`).
- **A stored class** is a `stored` fact. It has its `class`; `unique`: the stored fields the store rule's `unique_by` makes unique, and the field its `key_by` makes the whole primary key, sorted (a primary key over two or more fields makes none of them unique alone); `version`, the field its `version_by` names as a version column; and `rule`, the store rule.
- **The flow of a function** is a `flow` fact, one per function or module that holds an effect, an obligation or a call step. It is the function's statements reduced to those facts, nested as the code nests them and in the order they run; an effect inside an expression comes before the statement that holds it. Its ID is its scope's slug as sites make it ([6.1](06-sites.md#61-parse-and-list-sites)), counted as sites are when two scopes give one slug. `steps` is a list of steps, each one of:

| Step | Holds |
|---|---|
| `effect` | an effect's ID |
| `call` | the site of a call of a repository function that is no accessor and makes no effect |
| `return`, `raise`, `break`, `continue` | the exit obligation; Java's `throw` is `raise`. A `return` at the end is no obligation, so no step, though the steps of its value stand |
| `if` | `test`; `then` and `else`, lists of steps. An `elif` is an `if` in `else`, and a conditional expression is an `if` whose arms hold the effects of its branches |
| `assert` | `test`; its false outcome raises `AssertionError` |
| `loop` | `ob`, the loop obligation; `endless`, present and true for a `while True:`, which always takes its first turn; `head`, the steps of a `while` test, run before each turn; `body`; `else`. A comprehension's `for` is a loop whose body holds its element and its `if`s |
| `try` | `body`; `handlers`, each with `ob`, `types` (its handler-type sites, none for a bare `except:`) and `body`; `else`; `finally` |
| `match` | `cases`, each with `ob` (the `case` obligation), `guard` and `body`; Java's `switch` is a `match` |

A `test` is `{"ob": <condition obligation>}`, or `not`, `and` or `or` over tests, as the code combines the operands. Empty lists are left out. A `with` adds no step: its body stands in its place. A `def` or `class` inside the function has a flow of its own; a lambda's steps stand where the lambda is written.

Part of the [specification](../specification.md).
