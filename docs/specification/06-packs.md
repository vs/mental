# 6.6 Packs

**Status: Decided** (owner choice, 2026-11-29).

A **pack** is a model of a library, framework, runtime or outside system. The repository says `session.commit()`; the pack says that this sends the session's pending writes and ends a transaction.

- **A pack is a model.** It is in the model's own format and only `mentalc` writes it; a public pack comes from running `mentalc`. Packs are read and written through the `model` crate alone, so the encoding can change, to a binary one for instance. A pack states the version of the format it is in, as a model does, and `mentalc` refuses a format it does not know and names the fix.
- **The goal: a pack for every library, built by `mentalc` alone.** Packs are generated from each library's own source and documentation, for any library, with no hand-written part; human effort does not scale to every library in the world (owner choice, 2026-11-30). Until `mentalc` can do that, declarations are the stopgap below, for the libraries with no full pack.
- **Generated from a declaration, for now.** In version one a pack is generated from a short hand-written **declaration** per library: symbols named as the type checker names them, each with what it is (a slot, an effect, a store, a type, a configuration read), or the statement that the package is inert. `mentalc` checks every symbol against the installed code, and one the pinned version does not have fails the build. Where a library builds a type at run time, as boto3 builds a client, a rule gives a **pack type** that the pack defines, chosen by a literal argument, and names its members; those members are not in the code and so are not checked (owner choice, 2026-11-30). A declaration is a claim about meaning; the check proves only that the symbol exists.
- **Kept in stores.** A pack's **coordinates** are its ecosystem, package, exact version, format version and a hash of what generated it. Stores share one layout of plain files and are read in order: the project store (`.mental/packs/`, never committed), the user store, then generation. Remote stores come later, as the same layout over HTTP ([research](../research/pack-repositories/report.md)). Each stored pack records where it came from, and a stored pack never changes: other content has other coordinates.
- **The model names its packs.** A model holds one record per pack it used, with coordinates and content hash, so every result can say what it rests on.
- What the interpreter needs (behaviors, channel rules, known mechanisms) are records of the same format, added by the milestone that runs the model.
- Packs are data and never execute.
- Framework behavior stays in the pack: request validation (a 422) and unhandled exceptions (a 500) belong to FastAPI's pack, not to the handler (F-S1, F-S8).
- The SQLAlchemy pack must model session configuration: with expiry on commit, a later attribute read is a read of the store (F-S14).

**In a pack** there are two kinds of record, with IDs that start at the package. A pack is shared by every project, so it names no project's records: an exception a rule raises is named by its module and name, and the extractor names the project's pin when it writes a fact.

| Kind | ID | Fields |
|---|---|---|
| `pack` | `celery` | `ecosystem`; `package`; `version`, left out for a database; `generator`; `class`; `closed`. The format's version is in the pack's `format.json` |
| `rule` | `celery/rule:effect-celery-app-task-task-delay`: the rule's kind, its symbol, its member, and for a `type` rule its target and the type it gives, or a setting with no member its name | `symbol`: a `definition`, or a `pack-type`, left out on a database's rule; `member`, a member the library makes at run time, which no installed code defines; `kind`, below |

| Rule kind | Says | Fields |
|---|---|---|
| `slot` | the symbol registers an entry point | one of `route` (`handler`, `method`, `path`, `router`: `receiver` alone, whose definition is the one step of the pack lookup from a name), `task` (`handler`, `name`, `queue`, `bound`, `max_retries`, `retry_delay`, `delivery`: required, below), `schedule` (`each`, `name`, `runs`, `every`: one entry per item of `each`), `command` (`handler`, `name`, `group`) |
| `effect` | a call of the symbol reaches outside | `effect`: the effect's kind; `pending`; `on`; `raises`; `timeout`. For stage 3 (decided, below): `inserts`; `filters`; `rows`; `lock`; `sets` |
| `store` | the subclasses of what the symbol returns are stored | `field`: a class attribute assigned a call of this definition is a stored field; `written_by`: its keyword by which the library writes the field on every update. For stage 3 (decided, below): `abstract_by`; `default_by`; `key_by`; `unique_by`; `unique_raises`; `version_by`; `version_raises` |
| `type` | what the checker cannot tell | `gives`: a definition or a pack type; `to`: what takes it; `when`: a selector it needs, with `equals` a literal |
| `config` | the symbol reads the environment | `access`: `call` or `subscript`; `name`; `required` |
| `setting` | the symbol fixes an option that changes behavior | `name`; `value`. For stage 3 (decided, below): `means`; `raises` |

A field that comes from the code holds a **selector**, a closed list: `arg:<i>` and `kw:<name>` (an argument of the call), `receiver` (the object the symbol is a member of), `origin:arg:<i>` (an argument of the first call of the receiver's chain, as `Report` in `s.query(Report).filter().all()`), `decorated` and `decorated:name` (the function decorated, by its path or its own name), `param:<i>` (a parameter of that function), `result`, `assigned` (the value assigned to the member), `key` and `item:<key>` (in an item of `each`, or a subscript). A duration is a selector with its `unit`, `s` or `ms`, and is written to a fact in milliseconds.

**The rule fields stage 3 needs** (Decided by the owner, 2026-12-08; [sample](../plans/milestone-3-sample.md)). One selector is added to the closed list: `chain:<member>`, the arguments of a call of that member in the receiver's chain, as `filter` in `s.query(Report).filter(…).all()`.

| Rule kind | Field | Says | SQLAlchemy's |
|---|---|---|---|
| `effect` | `inserts` | the selector of the argument that makes the effect an insert when it is a call of a stored class, or a name bound once in its scope to one ([6.5](06-facts.md#65-facts)) | `arg:0` on `Session.add`; Spring Data's `save` too |
| `effect` | `filters` | the selectors whose arguments are the query's comparisons: each positional argument a comparison, each keyword an equality on the field it names. Each is a `chain:<member>`; a declaration with any other does not read, and its error asks for one | `chain:filter`, `chain:filter_by` on `Query`'s reads and on `Query.update` |
| `effect` | `rows` | `one` or `many`: how many rows a read returns | `one` on `Session.get` and `Query.one_or_none`, `many` on `Query.all` |
| `effect` | `lock` | the selector that asks for a row lock held until the transaction ends: a `kw:` selector, a keyword of the call, or a `chain:` selector, a member of the query's chain | `kw:with_for_update` on `Session.get`, `chain:with_for_update` on `Query`'s reads |
| `effect` | `sets` | the selector of a mapping from fields to values that a write sets; with one item, the effect's `on` names its field and `values` its value | `arg:0` on `Query.update` |
| `store` | `abstract_by` | the class attribute that makes a subclass no stored class when the class assigns it `True`: it maps no table, and its subclasses are stored | `__abstract__` |
| `store` | `default_by` | the keyword of the field call whose value the library gives a field the constructor call leaves out | `default` (`server_default` is the database's, and gives no value) |
| `store` | `key_by` | the keyword of the field call that makes the field part of the primary key when `True`; a key of one field makes it unique | `primary_key` |
| `store` | `unique_by` | the keywords of the field call that make the field unique when `True` | `unique` |
| `store` | `unique_raises` | what a flush raises when an insert or write gives a unique field a value another row holds | `sqlalchemy.exc:IntegrityError` |
| `store` | `version_by` | the class attribute and key that name a version column | `__mapper_args__.version_id_col` |
| `store` | `version_raises` | what a flush raises when the row's version changed since it was read | `sqlalchemy.orm.exc:StaleDataError` |
| `setting` | `means` | what the option is, from a closed list: `isolation`, the isolation level of the transactions, or `late-ack`, below | `isolation` on `create_engine` and on `execution_options`, both with `name` `isolation_level` |
| `setting` | `raises` | what a flush raises when the level makes a second writer fail | `sqlalchemy.exc:OperationalError` |

**A task's delivery** (milestone 5) comes from its pack and is never guessed. A `task` slot names `delivery`, how often a message reaches the task when the code sets nothing, from the closed list of a wire's `delivery` ([7.4](07-model.md#74-record-kinds)): `at-most-once` when the library acknowledges a message on receipt, `at-least-once` when it acknowledges once the handler ends; a task slot without one does not read, and its error names both. A `setting` whose `means` is `late-ack` says whether a task's message is acknowledged once its handler ends: written `True`, it makes every task of its pack at-least-once; `False`, at-most-once; and the fact names the setting that decided. The late-ack settings of a declaration share one `name`, as one option decides, or the declaration does not read. A late-ack setting written to anything but a literal `True` or `False` gives the pack's tasks no delivery and is the error `late-ack-unknown`, which names the value; one written in more than one place is no `setting` fact, gives them none either, and is the error `late-ack-repeated`, which names each place. Both ask to set the option once, to `True` or `False`, and both count wherever the setting is, reached or not, since the delivery applies to every task of the pack. Celery's task slot is `at-most-once`, and its `task_acks_late` is `late-ack`. shortcut: only `task_acks_late` assigned on an app's `conf` is read, so Celery's per-task `@app.task(acks_late=True)`, `conf.update(task_acks_late=True)` and `config_from_object` are not, and their tasks take the slot's `at-most-once`; one setting applies to every Celery app of a unit, so two apps with different settings share one delivery; upgrade when a project sets acknowledgement in one of those forms or runs two Celery apps in one unit.

**A database's declaration** (Decided by the owner, 2026-12-08) names what the database decides when the code says nothing: `database`, its name, and `isolation`, its default level from the closed list of [8.1](08-mechanical-model.md#81-moves-and-verdicts). Its pack holds one `rule` of kind `setting` with no symbol, `name` `isolation_level`, `means` `isolation` and `value` the level, whose ID is `postgres/rule:setting-isolation-level`; the pack's `pin` is left out, as the standard library's is, and so is its `version`, which the code does not give. The declaration names no symbol, so nothing is checked against installed code; its pack is generated in every build that uses it and kept in no store, as there is no version to keep it under. `packs/python/postgres.toml` names `read-committed`. Until a second database has a declaration, every unit with a `stored` fact uses Postgres', and the model holds its `pack` record: deployment files, which say what runs, are read only later.

**The stopgap's declarations** are TOML files in `packs/python/`, one per package and compiled into `mentalc`: the package, the `versions` they were written for, `closed` or `inert`, and one table per rule, or for a database `database` and `isolation` alone, `[[slot]]`, `[[effect]]` and so on, with the fields above (owner choice, 2026-11-30). The user store is `~/.mental/packs/`, or `$MENTAL_HOME/packs/` when that is set (owner choice, 2026-11-30).

**The stores.** A pack is kept at `<store>/<ecosystem>/<package>/<version>/<format>-<generator>/`, as `format.json`, `pack.jsonl` (its one `pack` record) and `rule.jsonl`, with `origin.json` saying whether this build generated it or copied it from the user store. The project store is `.mental/packs/`; the user store is `packs/` in the user's Mental folder, `$MENTAL_HOME` when that is set and not empty, else `~/.mental`, and with neither `MENTAL_HOME` nor `HOME` set `mentalc` fails and says to set `MENTAL_HOME`. A build looks for each pack in the project store, then in the user store, which it copies to the project store, and generates only the packs neither holds, keeping each in both. A pack is written whole beside its place and moved in; when another build moved the same pack in first, that one stays. A pack in a store is read strictly: a file missing or not canonical, a format other than this build's, or a `pack` record of other coordinates than its place is the error `pack-invalid`, which names the folder to delete, and that package gets no pack. A pack's **digest** is the blake3 hash of `format.json`, `pack.jsonl` and `rule.jsonl` in that order; the model's `pack` records, in `model/pack.jsonl`, hold it with the coordinates, so two builds of one commit write the same model whichever store each pack came from. The project store is a cache and is never pruned.

**The check of a declaration.** A build checks the declaration of each package its sites reach, at the version installed: the pin's version, or for the standard library the unit's Python version. A version outside the declaration's `versions` is the error `declaration-version`. Each definition the declaration names (a rule's symbol, the exceptions it raises, a store's `field`, the definition a `type` rule gives) is asked of the type checker, which must find it at exactly that module and qualified name; a rule's own symbol must also lie in the declared package. Anything else is the error `declaration-symbol-missing`, which names the definition, the version and what the checker found instead. A declaration names a definition where it is defined, as a site's outcome names it: `random.Random.random` is inherited, and typeshed defines it as `_random:Random.random`. A pack's **generator** is the blake3 hash of the source `mentalc` was built from (its crates and `Cargo.lock`) and of the declaration's text, so a build of other source, though of the same version, never reads back a pack that another build generated.

Version one: FastAPI, Celery, SQLAlchemy, boto3 (S3), requests, click, Redis, Postgres.

## 6.7 Java sites

**Status: Decided** for which sites a Java file has, how they are named and what each is asked (owner choice, 2026-11-27). Java is not in version one ([14.1](14-version-one.md#141-scope)). The checker behind it is decided (R4, owner choice 2026-12-07): a thin tool on javac's own API, which answers on code that does not compile, gives a reason per site and agrees with scip-java's index wherever both answer (F-I7, F-I8). What a Java build reads and a Maven project's build model are open. Until then, the hand-written reference of [`examples/report-jobs-java`](../../examples/report-jobs-java), the Java twin of report-jobs, follows these rules, and javac's own trees and elements check it ([plan](../plans/java-reference.md)).

The site kinds are those of [6.1](06-sites.md#61-parse-and-list-sites), found in each file under `src/main/java`:

| Kind | Java |
|---|---|
| import | each `import`, one site per declaration |
| decorator | each annotation, wherever it stands: on a class, a field, a method or a parameter |
| callee | each method call; each `new`, except the constructor call javac makes for an enum constant; `this(…)` and `super(…)` as written |
| base class | each type after `extends` or `implements`. An enum's or a record's implicit base is not written, so it is not a site |
| write receiver | each field assigned to: by `=`, a compound assignment, `++` or `--`. A field's initializer in its declaration is not a write |
| escape | an argument handed to a call that does not resolve into the repository, when it is a lambda, a method reference, a repository class literal (`Application.class`), or a name or field whose static type is a repository class (`reports.save(report)`). Also a method that overrides one outside the repository (`run` of `CommandLineRunner`) |
| handler type | each type a `catch` names, one per alternative of `A \| B` |

**Scope** is the qualified name of the innermost method or constructor (`app.ReportTasks.generateReport`; a constructor is `<init>`), else of the innermost class (`app.ReportController.ReportView`). For an import, the scope is the file: its package and the file's name (`app.ReportController`). As in Python, a site in a method's header, such as an annotation or a parameter's annotation, belongs to the method. An annotation on a field belongs to the class. A lambda is not a scope.

**The name as written** follows the Python rule:

- names and field accesses as they are, and a call as `()` after what it applies to: `reports.findById(id).orElse(null)` names `reports.findById().orElse`;
- `new CommandLine(this).execute(args)` names `CommandLine().execute`;
- type arguments are dropped;
- an import names its qualified name, and an annotation its type as written;
- a lambda has no name, so its slug is its scope and kind (`app-reportqueue-delay-escape`);
- a method that overrides is named by its own name.

IDs and the counters of a group are made as in [6.1](06-sites.md#61-parse-and-list-sites).

**What each kind is asked**, from the checker's elements:

| Kind | Target |
|---|---|
| callee | the method the call is bound to, as declared: `reports.save(report)` names `CrudRepository.save`, the interface that declares it. Overloads are one target. `new` and `this(…)` or `super(…)` name the class |
| import, decorator, base class, handler type | the type named |
| write receiver | the class of the object written to: the receiver's static type, or the enclosing class for a bare field |
| escape | the repository class of the name, or of the class literal; the method a method reference names; the method of the interface a lambda implements; the outside method a method overrides |

A target is named by its top-level class's package as `module`, and its qualified name in that package as `name`, such as `RestClient.Builder.build`.

- It is `resolved` when the class is in the repository's sources.
- It is `external` with a pin when its class file is in a resolved dependency.
- It is `external` with `stdlib` when it is in a module of the JDK.

On-demand imports, static imports, and anonymous and local classes are not covered yet: report-jobs-java has none, and the rules for them come with the first project that does.

Part of the [specification](../specification.md).
