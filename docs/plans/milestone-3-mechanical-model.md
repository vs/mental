# Implementation plan: milestone 3, the mechanical model

**Status:** done, 2026-12-08: steps 0 to 10. The record fields of step 1 were decided on 2026-12-08. Step 0f, the upstream issue on ty's relative imports, was closed as not filed (owner choice, 2026-12-09); its [draft](../alpha/features/2026-12-07-milestone-3-mechanical-model/ty-issue.md) stays as a record. The decisions of [section 3](#3-decisions) were settled with the owner on 2026-12-07 and are in the specification. Step 10's measurements are [findings, section C](../findings.md#c-stage-3-and-the-checks-on-outside-projects) and F-G7 to F-G9 in [section G](../findings.md#g-the-gate-on-outside-projects). **Specifies:** [stage 3](../specification/08-mechanical-model.md#8-stage-3-the-mechanical-model): entities, ports, state variables, machines, predicates, full behaviors, moves with verdicts, and the static checks. **Rules it follows:** the [guidelines](../guidelines/README.md) and the [testing playbook](../guidelines/testing.md). **Research:** [how PyCharm, Pyright and ty handle the gaps of F-B9](../research/build-gaps-prior-art/report.md); the prior art each decision follows is named beside it and listed in [section 12](#12-sources).

## 1. Goal

After milestone 2, `mentalc build` says what the code does, fact by fact. Milestone 3 says what the system is, from those facts alone: its services and stores, the port behind each entry point, the lifecycle of each tracked field, and each change to shared state as a move with a verdict. The static checks then predict findings, with no LLM and no interpreter.

**Done when,** in `examples/report-jobs` after `uv sync`:

1. `mentalc build` writes stage 3 records equal to the hand-written reference: the entities and stores, one provided port per entry point, the state variables `Report.status` and `Report.updated_at`, the machine of `status` with its first transition from no row to `PENDING`, every predicate, a full behavior per provided port, and every move with its verdict.
2. The claim in `generate_report` is one non-atomic move, and `requeue_stuck`'s write is another: no isolation level is set, so their transactions run under READ COMMITTED (D4).
3. The static checks predict the four findings of report-jobs (F-S11): the duplicate claim, the lost update, the unhandled conflict and the stranded row. No LLM is called and nothing is run (requirement R4 of the [alpha specification](../alpha/specification.md#requirements)).
4. With `with_for_update()` added to the claim's read in a copy, the move is guarded and the duplicate claim is not predicted; with `isolation_level="SERIALIZABLE"` set in a copy, the move is guarded and the composition check asks for the serialization error to be handled.
5. `examples/report-jobs-java` has the same kinds of records, written by hand, and they pass the checks of form and anchors.
6. Building twice gives the same bytes, and every gate of the guidelines is green.

## 2. Scope

| In | Out (and where it goes) |
|---|---|
| The build fixes the decisions of 2026-12-07 ask for (step 0) | acceptances and `mentalc.toml` (experiment R3, after Mealie and Redash are measured) |
| In `model`: the kinds `entity`, `port`, `state_var`, `machine`, `predicate`, `behavior` at full detail, `move`; an insert's `values`; a route's `router` | names, input classes, summaries (milestone 4) |
| In `extract`: the first value of a tracked field, the parameter-to-field map of a constructor, the isolation level as a setting; stage 3's derivation of each kind from the facts | wires, actors, drivers, stubs, replica counts from deployment files (milestone 5); the atomicity check takes "any port can be activated again" from the specification, and the channel's delivery rule from the pack |
| In `mentalc`: stage 3 in `mentalc build`, the four static checks, their findings in `diagnostics.jsonl` | `mentalvm` and witnesses (milestone 5); how READ COMMITTED re-checks a row (the Postgres pack's lower level, milestone 5) |
| Declarations: `APIRouter` slots; SQLAlchemy's isolation setting, column defaults and explicit guards; a first Postgres declaration that names the default level | a Django declaration, with the order of fields a positional argument needs; a Java checker (D14 chooses it; Java is not in version one) |

## 3. Decisions

Settled with the owner on 2026-12-07, each after a look at how existing analysis tools decide the same case. D1 to D5 shape stage 3; D6 to D13 close the questions that findings F-B9 and F-G2 to F-G6 left open; D14 closes experiment R4.

| # | Question | Decision | Prior art, and why |
|---|---|---|---|
| D1 | Where does the first value of a tracked field come from? `Report(…, status=ReportStatus.PENDING)` creates the row with a value, and no fact records it | The insert carries it. An insert effect, `s.add(report)` or Java's `reports.save(new Report(…))`, gets `values`: for each stored field, what the stored class's constructor call gives it by keyword, written as a pending write's values are. Stage 3 reads the insert as the transition from no row to that value. No new record kind | CodeQL's Django model does exactly this: `Model(status=x)` is a store of the keyword argument into that attribute of the new object, `obj.save()` moves the object into one synthetic node per model class that stands for its rows, and reads take from that node; it "currently only supports kwargs" ([Django.qll](https://github.com/github/codeql/blob/main/python/ql/lib/semmle/python/frameworks/Django.qll)). Verifiers of database programs give each record a hidden `alive` field that an insert sets, which is the transition from no row ([Clotho](https://arxiv.org/pdf/1908.05655); [Nagar and Jagannathan](https://arxiv.org/pdf/1806.08416)). The Rails data-model verifier drops the values of `Class.create(attrs)`, and its authors trace false alarms to not telling saved from unsaved objects ([Bocić and Bultan](https://sites.cs.ucsb.edu/~bultan/publications/icse17.pdf)): the example not to follow. Without the first value the machine of `status` has no way in, and the stranded row (F-S7) cannot be predicted |
| D2 | What of an argument by position, and of Java, which has no keyword arguments? | A constructor of the repository's own, and every Java constructor, gives a **parameter-to-field map** from its body: `self.status = status` and `this.status = status` map the parameter to the field. Milestone 2 already recognizes these assignments as building the object; they are now recorded. The type checker matches an argument to its parameter, and the map takes it to the field. SQLAlchemy's declarative constructor takes keywords only, so in Python's first stack the keywords are everything. Django matches positions to its fields in declaration order: that order is left to a Django declaration | CodeQL stops at keywords and notes that positional arguments should be looked into. A position can be matched to a field only through a signature, and each ORM has its own; the constructor's body is the one place that holds for any class |
| D3 | What when the constructor call leaves a field out? | The column default, by a pack rule, because the library decides when a default applies: SQLAlchemy's `default=` at the insert, Django's when the object is built. In report-jobs `status` has `default=ReportStatus.PENDING`, which the call repeats | None of the three tools models defaults; this is one step past them, and a small one, since a store rule already reads a field's declaration (`written_by`) |
| D4 | When does a transaction make a move guarded? | The isolation level decides, and it is a `setting`: `create_engine(isolation_level=…)` and `execution_options(isolation_level=…)` by a rule of SQLAlchemy's pack, as `expire_on_commit` is. With none, the level is the default of the database the stack names: READ COMMITTED for Postgres. A transaction under READ COMMITTED guards nothing. Under REPEATABLE READ or SERIALIZABLE it guards a move on one row, and the serialization error the second writer gets is an outcome the composition check asks the caller to handle | Verifiers of database programs take the isolation level as a parameter of the analysis: one program is checked for robustness against READ COMMITTED, snapshot isolation and serializable, and the answer differs by level ([Clotho](https://arxiv.org/pdf/1908.05655); [Nagar and Jagannathan](https://arxiv.org/pdf/1806.08416); Brutschy et al., PLDI 2018). None treats a group of steps as atomic because a transaction holds it. Never trusting a transaction would be simpler and would report false races for an application on SERIALIZABLE. On report-jobs nothing changes: no level is set, so the claim is non-atomic and the race is found |
| D5 | Which guards hold at every level? | The explicit ones: `with_for_update()` (`SELECT … FOR UPDATE`), a conditional update (`query.filter(…).update(…)`, `UPDATE … WHERE status = 'PENDING'`), and a version column (`version_id_col`, whose `StaleDataError` is an outcome to handle). Each makes its move guarded whatever the isolation level. How READ COMMITTED re-checks a row a conditional update waited for is the database pack's lower level, with milestone 5 (F-Z4) | the same verifiers recognize explicit locking and conditional writes apart from the isolation level |
| D6 | A unit with code and no entry point passes the gate with nothing checked (F-G2). What should the build say? | The error `entry-missing`, on the unit. It names the packages the unit reaches whose declarations have slots, none of which matched. A library with no entry point of its own fails too, until acceptances can name its entry points (R3). Built in step 0a | The gate claims that nothing was missed, as a test runner does: pytest exits with code 5 when it collects no test, and `coverage report` fails with "No data to report". Bug finders such as CodeQL and Pysa stay silent, because for them no finding is a normal answer; for a claim of completeness, having checked nothing is not success |
| D7 | How are an `APIRouter`'s routes found, and what is their path? | FastAPI's declaration gets slots for `APIRouter`'s methods. A route records its `router`, the definition of the object it is registered on, beside its `path` as written, as a command records its `group`. The full path, with the router's `prefix` and the `include_router` that mounts it, is composed in stage 5 by the one step from a name to its definition (milestone 2's D12), when the prefix is a literal; else the path is marked incomplete | CodeQL models `APIRouter` routes and takes only the decorator's argument as the path, as it does for Flask blueprints' `url_prefix`: a handler needs no full path. Neither does stage 3, and a route's ID comes from its handler. Only linking a client to a route needs it |
| D8 | Does an `unreachable` site count (F-G4)? | Yes, as a gap, with a fix that says the type checker narrowed a type and may be wrong, and never "remove the code". The branch and its obligation stay in the model whatever the checker says. The gap is closed by an annotation, or later by an acceptance. Built in step 0a | Unreachability by types rests on the assumption that nothing changes a value out of the checker's sight. mypy's maintainers decline to change that, since otherwise "most narrowing would be invalidated instantly", and TypeScript assumes the same ([mypy 11969](https://github.com/python/mypy/issues/11969)); mypy's `--warn-unreachable` is off by default, and Pyright reports code unreachable by types only on request ([type concepts](https://github.com/microsoft/pyright/blob/main/docs/type-concepts-advanced.md)). For Mental the assumption is false exactly where it matters: a second activation or a signal handler changes the state, as in rq's `WorkerPool.start` |
| D9 | A definition split by `if TYPE_CHECKING:`, as pydantic's `EmailStr` (F-G5): which side? | Within one module there is no question: both sides have one module and name, so they are one target by the specification, and `ambiguous` was a bug, fixed in step 0a. Across modules the target is the side that runs, the `else`; with no side under `TYPE_CHECKING` the site stays `ambiguous`. The cross-module rule is in the specification and is built when a project meets it | mypy, Pyright and ty take `TYPE_CHECKING` as true and follow the first branch, since types are their job. A pack is checked against the installed code and says what it does when it runs, and what runs is the `else` |
| D10 | Do facts keep to what an entry point reaches (F-G6)? | Facts cover the whole unit. Warnings about facts, such as `config-optional`, are given only for code an entry point reaches, and only those `config` records become the model's configuration inputs | CodeQL extracts test code too and scopes what it shows; GitHub code scanning marks alerts in test files, and SonarQube keeps test sources apart (`sonar.tests`). Taint analyses start at sources, so code no entry point reaches gives no finding. Reachability already plays that part in the gate (F-B5), and stage 3 builds behaviors only from handlers |
| D11 | Files under a root that are no module (F-B9) | Three parts. `module-missing` is an error only where an entry point reaches the import, and a warning elsewhere. A file whose path gives no module name is named by its path with `/` and its `.py`, which no module name can be taken for. The asymmetry in ty, where an absolute import falls back to the folders above the file and a relative one does not, is reported upstream | PyCharm, Pyright and ty fail on none of these files: Pyright and PyCharm resolve a relative import from the file's folder, and Pyright keeps a dotted path for a file no import can name, which is ambiguous ([survey](../research/build-gaps-prior-art/report.md#1-files-that-are-no-module)) |
| D12 | Dependency groups that `uv sync` leaves out (F-B9) | Pins follow what `uv sync` installs: the project's dependencies and its default groups (`default-groups`, else `dev`), no extras of its own. A missing module that a left-out group would provide names the group in its fix, found by the package's name, else the fix lists the groups left out | uv is the authority: PyCharm runs `uv sync` and requires no group, and ty reads uv's metadata and allows a group's packages only outside package code ([survey](../research/build-gaps-prior-art/report.md#2-dependency-groups-that-uv-sync-leaves-out)) |
| D13 | Is a subscripted class a callee with a name (F-B9)? | Yes: `HttpRepo[A, B](…)` is a call of `HttpRepo`. The walker asks ty at what is subscripted, and a subscript of what ty types as a class is that class; any other, as `handlers[0]()` or `aliases[0]()` where `aliases` holds `Repo[int]`, stays `dynamic`. Built in step 0a | Pyright and PyCharm go by the type of any callee expression, and a class type is a call of the class ([survey](../research/build-gaps-prior-art/report.md#3-a-subscripted-class-as-callee)); ty already answered, and the walker did not ask |
| D14 | Which checker for Java (experiment R4)? | A thin tool on javac's own API. Java stays out of version one | The measures of R4: it answers on code that does not compile and gives a reason per site (F-I7), answers 98.0% of sites against the index's 82.3%, and names the same target on 17,535 of 17,537 sites both name (F-I8); an index is all or nothing and runs the project's build (F-I6) |

## 4. Records

A proposal, to be worked out on a hand-written sample of both references and agreed with the owner in step 1, as milestone 2's were. The kinds and what each is built from are in [specification 8](../specification/08-mechanical-model.md#8-stage-3-the-mechanical-model); their IDs are in [specification 7.2](../specification/07-model.md#72-semantic-ids). What the decisions above already fix:

| Record | Change |
|---|---|
| `effect` (stage 2) | an insert has `values`, one per stored field the constructor call or the column default gives a value (D1 to D3). In report-jobs, `s.add(report)` in `create_report` carries `status: PENDING` |
| `entry` (stage 2) | a route has `router` (D7) |
| `setting` (stage 2) | the isolation level, when the code sets one (D4) |
| `machine` | has a transition from no row for each insert that gives the field a value (D1) |
| `move` | its verdict names its evidence: the guard, or the isolation level and where it came from, a setting or the database's default (D4, D5) |

The model's format version goes to 3 with the first of these that `mentalc build` writes.

## 5. Diagnostics

| Code | Severity | Means | Built |
|---|---|---|---|
| `entry-missing` | error | a unit has sites and no entry point | step 0a |
| `module-missing` | error | an import an entry point reaches names a module that is nowhere | narrowed in step 0c |
| a new warning for the same import where no entry point reaches it | warning | named in step 0c | step 0c |
| the four findings: atomicity, composition, machine (stranded), and the structural and anchor checks | named in step 1 with the checks | each a prediction until `mentalvm` confirms it | step 9 |

## 6. Layout

```text
packs/python/  fastapi.toml (APIRouter slots)  sqlalchemy.toml (isolation, defaults, guards)  postgres.toml
model/    src/  record/mechanical.rs                      the stage 3 kinds
extract/  src/  python/inserts.rs                         constructor calls and parameter-to-field maps -> an insert's values
                mechanical/  entities.rs  machines.rs  behaviors.rs  moves.rs    facts -> stage 3 records
                checks/      atomicity.rs  composition.rs  machine.rs            records -> findings
examples/report-jobs/model/  examples/report-jobs-java/model/                    the stage 3 records, by hand
```

No new dependency is expected. Stage 3 reads facts and packs only, so it is not Python's: it sits beside `python/`, and Java's facts feed the same code.

## 7. Tests

As the [testing playbook](../guidelines/testing.md) asks: the reference of each example is the acceptance test; each derivation rule has a unit test both ways on the fixtures' `frame` package; each verdict of D4 and D5 has a fixture (no level, each level set, each explicit guard); goal 4's two copies are CLI tests; every new diagnostic has a test of its text.

## 8. Steps

Each step is one pull request that leaves every gate green, with its tests in the same change.

| # | Step | Ends with |
|---|---|---|
| 0 | The build fixes of D6 to D13. **0a, done 2026-12-07:** one target for a name defined on both sides of `if TYPE_CHECKING:` (D9); a subscripted class as a callee (D13); the error `entry-missing` (D6); the fix text of an `unreachable` site (D8). **0b:** `APIRouter` slots and a route's `router` (D7). **0c:** `module-missing` only where reached, a warning elsewhere, and warnings about facts only for reached code (D10, D11); both need what each entry point reaches, which the gate computes, so the diagnostics of `analyse` and of the configuration reads move behind it. **0d:** pins follow `uv sync`, and the fix names the group left out (D12). **0e:** a file that is no module is named by its path (D11). **0f:** the upstream issue on ty's relative imports, which the owner files or approves, as it is a message to people outside the project | each with a test that fails without it; after 0c to 0e, Mealie and Redash build far enough to be measured for R3 |
| 1 | The fields of the stage 3 records, the insert's `values` and the route's `router`, written into the specification from a hand-written sample of both references | the owner's yes |
| 2 | The stage 3 kinds in `model`, with their ID kinds | round-trip properties, the format snapshot, a rejection per closed list |
| 3 | The reference: every stage 3 record of both examples written by hand, with anchors | both references pass form, anchors and the reference check |
| 4 | The first value: constructor calls of stored classes, parameter-to-field maps, column defaults, the isolation setting (D1 to D4). The format version goes to 3 | report-jobs' inserts and settings equal the reference |
| 5 | Entities, stores, ports and state variables from entries, effects and tracked fields | equal to the reference |
| 6 | Predicates and full behaviors: a node per effect and obligation, guarded edges, the predicates each node decides | every obligation of a handler is on a branch of its behavior |
| 7 | Machines: a transition per write, from the value a test before it established, and from no row for an insert | `status` has a transition for each of its five writes, and its way in |
| 8 | Moves and verdicts: `write-run` moves, each with its verdict and evidence by D4 and D5 | goal 2; the fixtures of each verdict |
| 9 | The static checks and their findings | goals 3 and 4 |
| 10 | Done, 2026-12-08: measured on rq, full-stack-fastapi-template, Mealie and Redash ([findings, section C](../findings.md#c-stage-3-and-the-checks-on-outside-projects), F-G7 to F-G9). Stage 3 runs on none: each stops at the gate (rq 62 root causes, the template 7, Mealie 477, Redash `entry-missing` with no Flask declaration). With the gate bypassed in a local build, no project has a store, so none has a move, a non-atomic move or a finding; with SQLAlchemy's declaration also widened to 2.1, Mealie's reads and writes all sit in called functions, behind the call nodes of the behavior shortcut. No production code changed; questions left for the owner: FastAPI's `patch` slot, SQLAlchemy 2.1 and `mapped_column`, what one acceptance covers, opening call nodes, a Flask declaration | findings |

## 9. Risks

- **`entry-missing` fails every library unit.** A workspace member that only other members import has no entry point of its own, and now fails the build. Acceptances that name a library's public functions as entry points are the answer, and they wait for R3; until then such a workspace does not build.
- **The first value rests on literals.** `values` holds members and literals as written, as a pending write's do. A constructor call that passes a variable gives no value, and the machine then has a way in with an unknown value; the reference shows whether that is enough.
- **The parameter-to-field map is one step of our own.** It reads a constructor's body, with no flow through calls or branches. A constructor that assigns through a helper or a setter gives no map.
- **The default database is not in the code.** That report-jobs runs on Postgres is in `docker-compose.yml`, and deployment files are read only later. Until then the stack of version one names the database, and a project on another one gets Postgres' default.
- **A verdict is a pointer, not a proof.** Whether non-atomic moves are where the races are is experiment M1, which needs the interpreter.
- **Behaviors are large.** `generate_report` alone has 13 obligations and 12 effects; the hand-written reference of full behaviors is the largest yet, twice with Java.

## 10. Left open

Not decided here, and not blocking the steps above:

- **Acceptances and Redash for R3.** Mealie was measured in step 10 (F-G8); Redash waits for a Flask declaration (F-G9). `mentalc.toml` and acceptances are designed from those counts.
- **The viewer's UI, accessibility, performance and auth.** Each is a session of its own on the [alpha specification](../alpha/specification.md#not-settled-yet); they are needed before the next large change to the viewer, not for stage 3.
- **How READ COMMITTED re-checks a row,** and what a snapshot sees: the Postgres pack's lower level, with the interpreter (milestone 5).
- **Django's positional arguments** and its defaults at construction: with a Django declaration.
- **The cross-module `TYPE_CHECKING` rule** (D9): built when a project meets it.
- **A Maven project's build model** and what a Java build reads: with Java, after version one.

## 11. What step 0a changed

Built on 2026-12-07, in `extract` and `model`:

- `resolve.rs` kept each definition ty found as a pair of its outcome and whether it is a `def` or `class`, so one name defined as an assignment and as a class was two targets. Definitions are now merged by outcome, a `def` or `class` when any of them is. The fixtures hold the split in the repository and in an installed package.
- `sites.rs` gave a subscripted callee no place to ask ty. It is now asked at what is subscripted, and only a subscript of a class is a class, not one that only yields a subscripted class, as `aliases[0]` where `aliases` holds `Repo[int]`; the binding of such a site is what is subscripted, so `handlers[0]()` is grouped under `handlers` in the gate.
- The gate returns `entry-missing` alone for a unit with sites and no entry point. The tests of `mentalc` that build a project with one line of code and no entry point now expect a failed build, or register a command.
- The fix of an `unreachable` site no longer says to remove the code.

## 12. Sources

- CodeQL's Django model, ORM steps: [Django.qll](https://github.com/github/codeql/blob/main/python/ql/lib/semmle/python/frameworks/Django.qll).
- Rahmani et al., *CLOTHO: Directed Test Generation for Weakly Consistent Database Systems*, OOPSLA 2019: [paper](https://arxiv.org/pdf/1908.05655).
- Nagar and Jagannathan, *Automated Detection of Serializability Violations under Weak Consistency*, CONCUR 2018: [paper](https://arxiv.org/pdf/1806.08416).
- Brutschy et al., *Static Serializability Analysis for Causal Consistency*, PLDI 2018.
- Bocić and Bultan, *Symbolic Model Extraction for Web Application Verification*, ICSE 2017: [paper](https://sites.cs.ucsb.edu/~bultan/publications/icse17.pdf).
- mypy, "warn-unreachable false-positive when method updates attribute after assert": [issue 11969](https://github.com/python/mypy/issues/11969).
- Pyright, reachability and narrowing: [type concepts, advanced](https://github.com/microsoft/pyright/blob/main/docs/type-concepts-advanced.md).
- pytest's exit code 5, "no tests were collected": [exit codes](https://docs.pytest.org/en/stable/reference/exit-codes.html).
- PyCharm, Pyright and ty on the gaps of F-B9: [survey](../research/build-gaps-prior-art/report.md).

Of these, the mypy issue and pytest's exit codes were read again while this plan was written. The others are cited as the discussion of 2026-12-07 with the owner read them; the papers' titles were not checked against their links here.
