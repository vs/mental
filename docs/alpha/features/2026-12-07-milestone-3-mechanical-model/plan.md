# Milestone 3, the mechanical model: plan

Status: converted from docs/plans/milestone-3-mechanical-model.md by autopilot on 2026-12-07, in a worktree
Spec: source.md (copied from docs/plans/milestone-3-mechanical-model.md)

From the facts of milestone 2 alone, `mentalc build` writes stage 3 of the model (entities, stores, ports, state variables, machines, predicates, full behaviors and moves with verdicts) and the four static checks predict report-jobs' four findings with no LLM and no interpreter. First the build fixes the decisions of 2026-12-07 ask for (D7, D10 to D12), then the record fields go into the specification from a hand-written sample, then the reference is written by hand, and each derivation is built against it.

Order: tasks 1 to 5 are independent of each other and of the rest. Task 6 comes before task 7, and task 7 before tasks 8 to 14. Task 9 comes before tasks 10 to 13, since it sets the format version 3 that the stage 3 files are written in. Task 11 comes before tasks 12 and 13, which read its behavior graph for "a test before the write" and for a move's nodes. Task 13 comes before task 14. Task 15 is last and needs tasks 2 to 4 for Mealie and Redash. Each task is one or more commits on the run's branch, each passing the checks on its own; the source's one pull request per step is the owner's to cut from the ledger's commit ranges.

## Global constraints

- No `HashMap` or `HashSet` anywhere (G6): `BTreeMap`, `BTreeSet` or a sorted `Vec`; every list sorted before it reaches output. Set-like record fields (`decides`, `evidence`, `transitions`) are `BTreeSet`s; `Vec` only where order has meaning (`steps`, a behavior's `nodes`) (M8).
- Output is deterministic: building twice gives the same bytes. Stage 3 runs no LLM and no interpreter, starts no process and reads facts and packs only (R4).
- No new dependency is expected. One that turns out to be needed gets a row in `docs/alpha/dependencies.md` and the crate's guideline allowlist in the task that adds it.
- IDs follow docs/specification.md 7.2: slugs from code names by `slugify`, no counters and no positions, except reference sites, obligations, the predicates of two filters of one read whose texts give one slug, and a move, which is identified by its function and the order of its closing site in that function, never by a line number (F-L9).
- A field goes into the specification before it goes into a struct (7.4). A new diagnostic code goes into `model::Code`, a closed and sorted list (M13), with a test of its text.
- Every error message says what is wrong and how to fix it. A finding is labelled a prediction.
- The model's format version is 3 from task 9 on: `model/format.json` is exactly `{"version":3}` and a newline.
- `extract` names no library in Rust (X10): what SQLAlchemy, FastAPI or Postgres do is in their declarations under `packs/python/`.
- Tests: unit tests in a `tests.rs` beside the module, public-API tests in `<crate>/tests/*.rs`; a test that covers an alpha requirement names it (`r3_` for facts, `r4_` for the mechanical model and its findings). Tests that need report-jobs' real environment live only in `extract/tests/sites.rs` and `mentalc/tests/report_jobs.rs` and run under `RUN_SLOW_TESTS=1` after `uv sync --locked` in `examples/report-jobs` (CONTRIBUTING.md, Exceptions).
- Docs that move with paths (CONTRIBUTING.md, Documentation): `model/src/record/**`, `model/src/id.rs`, `model/src/diagnostic.rs` move `docs/specification.md` and `docs/glossary.md`; `extract/src/build/**` moves `docs/specification.md` and `docs/glossary.md`; `extract/src/python/resolve.rs` and `extract/src/pack/**` move `docs/resolution.md` and `docs/specification.md`; `mentalc/src/build.rs` and `extract/src/python/sites.rs` move `docs/specification.md` and `docs/glossary.md`.
- Commit scopes: `model`, `extract`, `mentalc`, `spec`, `examples`, `plans`, `findings`, `glossary`; a pack change rides with the code that reads it.
- Stage 3 and the checks live in `extract` as the source's layout says (`extract/src/mechanical/`, `extract/src/checks/`), beside `python/`, and read facts and packs only, so Java's facts can feed the same code; tasks 10 and 14 update `docs/guidelines/extract.md` and the workspace table in `docs/guidelines/README.md` to say so.
- A channel's delivery rule is not read from a pack in this milestone: the atomicity check takes "any port can be activated again" from the specification (source, Scope).
- "R3" names two things: the alpha requirement R3 (facts), used in `r3_` test names, and experiment R3 of docs/specification.md 15.2 (Mealie and Redash, task 15).

## Review Focus

1. Report-jobs' `FAILED` state, whose only exit is the `reportctl retry` command a person runs: it is not stranded, and the machine check predicts exactly one stranded state, the `PENDING` row of `create_report`. Test: task 14, `a_state_a_command_leaves_is_not_stranded`.
2. A constructor call that passes a variable for a stored field, as `Report(status=initial)`: the insert has no value for that field, and the machine still has a way in from no row, to an unknown value, which the machine check does not count as a state. Test: task 12, `an_insert_with_no_value_is_a_way_in_to_an_unknown_value`.
3. Writes to two fields of one row with nothing read between them, as `report.status = DONE` then `report.url = …`: one move under the `write-run` rule, not two. Test: task 13, `writes_to_two_fields_of_one_row_with_no_read_between_are_one_move`.
4. An unguarded import of a missing module at module level of a module that a reached module imports: the import is reached (the gate's by-module reach), so `module-missing` is an error, not a warning. Test: task 2, `an_import_at_module_level_of_an_imported_module_is_reached`.
5. A route on an `APIRouter` defined in one module and imported into the module of its handler: `router` is the definition where the router is assigned, not the import, and `path` is the decorator's argument alone. Test: task 1, `r3_a_route_on_an_imported_router_names_its_definition`.

## Task 1: A route records its router

`feat(extract): Record the router a route is on`

- Files: change `docs/specification.md` (6.5 `entry` row: `router` becomes a field of `route`, the "once milestone 3's step 0 adds it" clause goes; 6.6 slot fields: a route slot's `router` selector), `docs/glossary.md` (Route), `model/src/record/fact.rs`, `model/src/record/pack.rs`, `extract/src/python/entries.rs`, `packs/python/fastapi.toml`, `examples/report-jobs/model/entry.jsonl`; test `model/tests/records.rs`, `model/src/record/pack/tests.rs`, `extract/tests/facts.rs`, `extract/tests/sites.rs`.
- Interfaces: produces `EntryKind::Route { handler: Definition, method: String, path: String, router: Option<Definition> }`, `router` left out when the receiver has no definition; a route slot's `router = "receiver"`, read by `registered` in `entries.rs` with the one step from a name to its definition. report-jobs' two routes get `"router":{"module":"app.api","name":"app"}`; report-jobs-java's routes leave it out.
- Steps:
  1. Write the spec rows first.
  2. Write `a_route_may_name_its_router` (a line with `router` reads and writes back the same bytes; one without it too) and `a_route_slot_takes_a_router_selector` (a slot with `router = "receiver"` reads; `router = "kw:x"` is rejected with the selectors allowed). Run `cargo test -p mental-model`. Expected: fails, no field `router`.
  3. Write `r3_router_slots_register_routes_with_their_router` in `extract/tests/facts.rs`: the `frame` package the test installs gets `class Router` with `get`, the declaration a slot `frame:Router.get` with `router = "receiver"`; `r = Router()` then `@r.get("/x")` gives a route with `path` `"/x"` and `router` `{"module":"app","name":"r"}`. Write `r3_a_route_on_an_imported_router_names_its_definition` (Review Focus 5): `r` assigned in `app.routes`, imported into `app.api`, gives `router` `{"module":"app.routes","name":"r"}`. Run `cargo test -p mental-extract r3_`. Expected: fails, no router.
  4. Add the field, the selector and `APIRouter`'s slots: `fastapi.routing:APIRouter.get`, `.post`, `.put`, `.delete`, as `FastAPI`'s four, each with `router = "receiver"`, and `router = "receiver"` on `FastAPI`'s four.
  5. Add `router` to report-jobs' two routes in the reference. Run `cargo test -p mental-model -p mental-extract`, then `RUN_SLOW_TESTS=1 cargo test -p mental-extract report_jobs_facts_equal_the_reference` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass.
  6. Commit by the commit skill.

## Task 2: Diagnostics keep to what an entry point reaches

`feat(extract): Warn of what no entry point reaches`

- Files: change `model/src/diagnostic.rs`, `extract/src/python.rs`, `extract/src/python/gate.rs`, `extract/src/python/config.rs`, `mentalc/src/lib.rs`, `docs/specification.md` (6.4: the "Until it is built" sentences of "A missing module fails where it is reached" and "Warnings keep to reached code" go; the new code), `docs/glossary.md`; test `model/src/diagnostic/tests.rs`, `extract/src/python/gate/tests.rs`, `extract/tests/sites.rs`, `extract/tests/facts.rs`, `mentalc/tests/cli.rs`.
- Interfaces: produces `Code::ModuleMissingUnreached`, serialized `module-missing-unreached`, severity warning (the name is provisional, a queued question for the owner). `analyse` no longer gives `module-missing` or `module-optional`, and `Analysis::facts` no longer gives `config-optional`. `Analysis::gate(&self, facts: &Facts, pins: &[Pin], reached: &[Reached]) -> Gated` with `pub struct Gated { pub causes: Vec<RootCause>, pub problems: Vec<Diagnostic> }`: `problems` holds `module-missing` for a reached import, `module-missing-unreached` elsewhere, `module-optional` for a guarded one, and `config-optional` only for a read in reached code. The `config` records still cover the whole unit (D10); which of them become configuration inputs is decided where inputs are first built (milestone 5).
- Steps:
  1. Write in `gate/tests.rs`: `a_missing_module_an_entry_point_reaches_is_an_error`, `a_missing_module_no_entry_point_reaches_is_a_warning` (message holds the import, "no entry point reaches it" and the fix "run `uv sync`, or add the package that provides it with `uv add`"), `a_guarded_missing_module_stays_optional`, `an_import_at_module_level_of_an_imported_module_is_reached` (Review Focus 4: the handler's module imports `app.util`, whose top line imports a missing module: error), `an_optional_read_only_a_test_reaches_gives_no_warning`, `an_optional_read_an_entry_point_reaches_warns`. Run `cargo test -p mental-extract gate`. Expected: fails to compile, no `Gated`.
  2. Rename `each_import_of_a_module_nowhere_is_a_module_missing_error_unless_guarded` in `extract/tests/sites.rs` to `each_import_of_a_module_nowhere_is_an_error_where_reached_a_warning_elsewhere` and take the diagnostics from `gate`. Update `every_code_has_a_stable_name_and_a_severity`.
  3. Move `missing_module` from `python.rs` into the gate, with the reach it already computes per entry point; move the `config-optional` warning from `config::records` there.
  4. Take `Gated` in `mentalc/src/lib.rs` `stage_two`. Write `a_missing_module_in_a_script_warns_and_builds` in `mentalc/tests/cli.rs`: exit 0, `diagnostics.jsonl` holds one `module-missing-unreached`.
  5. Run `cargo test -p mental-model -p mental-extract -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test -p mental-extract report_jobs` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass; report-jobs still warns `config-optional` for `WEBHOOK_URL`, read at module level of reached `app.tasks` (`r3_` unchanged).
  6. Commit by the commit skill.

## Task 3: Pins follow `uv sync`

`feat(extract): Pin what uv sync installs`

- Files: change `extract/src/build/pyproject.rs`, `extract/src/build/lock.rs`, `extract/src/build.rs`, `extract/src/lib.rs`, `extract/src/python/gate.rs`, `mentalc/src/lib.rs`, `docs/specification.md` (5: the "Until it is built" sentence goes, and the workspace paragraph's "with every extra and development group of its own"), `docs/glossary.md`; test `extract/src/build/pyproject/tests.rs`, `extract/src/build/lock/tests.rs`, `extract/src/python/gate/tests.rs`, `extract/tests/build.rs`.
- Interfaces: consumes task 2's `Gated`. Produces `Project::default_groups: DefaultGroups` with `enum DefaultGroups { Dev, Named(BTreeSet<String>), All }` (uv's `default-groups` is a list or `"all"`); `Lockfile::pins(&self, unit: &Id, project: &Slug, groups: &DefaultGroups) -> Reached`; `pub struct LeftOut { pub unit: Id, pub group: String, pub packages: BTreeSet<String> }` and `BuildModel::left_out: Vec<LeftOut>`; `Analysis::gate(&self, facts, pins, reached, left_out: &[LeftOut]) -> Gated`.
- Steps:
  1. Write in `pyproject/tests.rs`: `default_groups_are_read_from_tool_uv`, `default_groups_all_names_every_group`, `default_groups_that_are_no_list_of_names_are_invalid` (`project-invalid`, the fix names `[tool.uv] default-groups`). In `lock/tests.rs`: `a_unit_pins_its_dependencies_and_default_groups_but_not_its_extras`, `with_no_default_groups_dev_is_pinned`, `named_default_groups_replace_dev`, `the_extras_a_unit_asks_of_others_stay`, `a_group_left_out_is_listed_with_its_packages`. In `gate/tests.rs`: `a_missing_module_a_left_out_group_provides_names_the_group` (fix holds `uv sync --group lint`), `a_missing_module_no_group_names_lists_the_groups_left_out`. Run `cargo test -p mental-extract`. Expected: fails to compile.
  2. Write the reader, `pins` and the fix; the group is found by comparing the import's first segment and each left-out package by `slugify`.
  3. Run `cargo test -p mental-extract -p mental-mentalc`. Expected: pass; `report_jobs_equals_its_reference` still gives 40 pins.
  4. Commit by the commit skill.

## Task 4: A file that is no module is named by its path

`feat(extract): Name a file that is no module by path`

- Files: change `extract/src/python.rs` (`module_name`), `extract/src/python/resolve.rs` (a target in such a file), `docs/specification.md` (6.2: the "Until it is built, a target in such a file is `not_found`" sentence goes), `docs/resolution.md`; create `extract/tests/fixtures/no-module/gen-code.py`; test `extract/src/python/tests.rs`, `extract/tests/sites.rs`.
- Interfaces: produces `module_name(path: &str, roots: &BTreeSet<String>) -> String` returning the path under the root with `/` and `.py` when any folder or the stem is not a Python identifier or is a keyword; a site's `within.module` and a target's `module` take that name.
- Steps:
  1. Write `a_path_that_is_no_module_is_named_by_its_path`: `code-generation/gen.py` under `.` gives `code-generation/gen.py`; `mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py` gives itself; `app/class/x.py` gives itself; `app/tasks.py` still gives `app.tasks`. Run `cargo test -p mental-extract module`. Expected: fails.
  2. Add the fixture: a function and a call to it in `gen-code.py`, whose expectation comment names target `no-module/gen-code.py:helper`, and a relative import whose expectation is `missing_module`. Run `cargo test -p mental-extract every_fixture_lists_the_sites_and_outcomes_its_lines_expect`. Expected: fails, the target is `not_found`.
  3. Change `module_name` and the target naming in `resolve.rs`.
  4. Run `cargo test -p mental-extract`. Expected: pass.
  5. Commit by the commit skill.

## Task 5: The ty issue, drafted and held

`docs(plans): Draft the ty issue on relative imports`

- Files: create `docs/alpha/features/2026-12-07-milestone-3-mechanical-model/ty-issue.md`.
- Interfaces: none. The issue is never filed or posted: a message to people outside the project waits for the owner, queued as a question.
- Steps:
  1. In the scratchpad, make the smallest project that shows it: a root with `pkg/helper.py` and `pkg/scripts/run.py`, `scripts` holding no `__init__.py`, where `run.py` does `from pkg import helper` (resolves, by the fallback to the folders above) and `from .. import helper` (unresolved). Run ty 0.0.105, the release built from the ruff commit `4228f4c2168d50dc60df1aec705a1438c75a4888` that `Cargo.toml` pins (`uvx ty@0.0.105 check`), and keep its output verbatim.
  2. Write the issue: title, the layout, the two imports, the output, the expected behavior (both resolve, or neither), and the versions. Say how Pyright and PyCharm answer, from the research report on F-B9.
  3. Run `mise exec -- rumdl check <file>` and `mise exec -- typos <file>`. Expected: clean. No test: a document, with no code.
  4. Commit by the commit skill.

## Task 6: The fields of stage 3, in the specification

`docs(spec): Fix the fields of the stage 3 records`

- Files: change `docs/specification.md` (6.5 `effect` row: an insert's `values`; 6.6: the rule fields for a column default, the isolation setting, a database's default level and the explicit guards; 7.2: the ID of each stage 3 kind, with mechanical slugs in place of names an LLM gives, such as `n:claim` and `machine:lifecycle`, and the move's ID; 7.4; a new 8.3 "Records" with the fields of `entity`, `store`, `port`, `state_var`, `machine`, `predicate`, `behavior` with its nodes and edges, and `move` with `verdict` and `evidence`; 8.2: the diagnostic code and severity of each check's finding), `docs/glossary.md` (Store, Machine, Transition, Move, Verdict, Evidence, Predicate).
- Interfaces: produces the field tables tasks 7 to 14 build, and the closed lists of docs/specification.md 8.1 to 8.3: node kinds (`read`, `write`, `flush`, `send`, `request`, `clock`, `random`, `call`, `condition`, `loop`, `handler`, `exit`), verdicts (`atomic`, `guarded`, `non-atomic`), evidence (`isolation`, a level with where it came from, `setting` or `default`; `lock`; `conditional`; `version`; `unique`), and the codes of the five checks (`move-race`, `outcome-unhandled`, `state-stranded`, `reference-missing`, `anchor-broken`), each a warning.
- Steps:
  1. Write by hand, from both references, a sample: report-jobs' `generate_report` as one behavior (nodes for its 12 effects and branches for its 13 obligations), its claim as a move, `Report.status` as a state variable with its machine, the `POST /reports` port, the `reports` store; then the same for report-jobs-java's worker.
  2. Read the fields off the sample, one line each with its type and whether it may be left out; check each ID against 7.2's rules (slug alphabet, full IDs, unique). A behavior needs the order and nesting of effects and obligations in its handler: say which fact gives it, adding a stage 2 field to 6.5 if none does.
  3. Settle, and write into the spec, these choices the source leaves to this step (each provisional under the owner's pending yes):
     - **Order and nesting.** No stage 2 fact records where an effect or obligation sits in its handler, yet behaviors, the test before a write and moves need it. A stage 2 field gives it (stage 3 reads facts and packs only, so it stays not Python's); task 11 extracts it, for both references.
     - **Mechanical slugs.** 7.2's `n:claim`, `machine:lifecycle` and `pred:range-too-large` are names an LLM gives later; stage 3's slugs come from code names only (a node from its effect or obligation, a machine from its variable, a predicate from its expression's symbols), and a move's ID follows F-L9.
     - **An insert's values.** A pending write's `values` holds one field's values; an insert's gives one value per stored field, so it gets its own field name or shape where the two would differ.
     - **The rule fields** of 6.6 for a column default, a unique column (`unique=True`) and the `IntegrityError` a commit raises on it (the unhandled conflict needs both), the isolation setting, a database's default level, and the explicit guards.
     - **Severity of a finding.** Each finding is a `warning`: a prediction, so `mentalc build` still succeeds on report-jobs and its reference tests keep passing.
  4. Run `mise exec -- rumdl check docs/specification.md docs/glossary.md` and `mise exec -- typos docs/specification.md docs/glossary.md`. Expected: clean. No test: specification text; tasks 7 and 8 test it.
  5. Queue the owner's yes as a question; tasks 7 to 14 build on the fields provisionally.
  6. Commit by the commit skill.

## Task 7: The stage 3 kinds in `model`

`feat(model): Add the stage 3 record kinds`

- Files: create `model/src/record/mechanical.rs`, `model/src/record/mechanical/tests.rs`; change `model/src/record.rs`, `model/src/lib.rs`, `model/src/id.rs`, `docs/guidelines/model.md` (module layout), `docs/specification.md` (only if a field had to change), `docs/glossary.md`; test `model/tests/format.rs`, `model/tests/props.rs`, `model/tests/records.rs`, `model/src/id/tests.rs`.
- Interfaces: consumes the fields task 6 writes into docs/specification.md 8.3 and 6.5. Produces the structs `Entity`, `Store`, `Port`, `StateVar`, `Machine`, `Predicate`, `Behavior`, `Move`, each `Serialize`, `Deserialize`, `Ord`, `deny_unknown_fields`, with the fields of 8.3; and `Kind` variants for each stage 3 ID kind of 7.2 (an entity's bare segment `reports/worker` included), each with its prefix in `Kind::as_str`. A port has no `trigger`, a predicate no `var` and a behavior no `flow` (8.3). The stage 2 facts stage 3 reads (`stored`, `flow`, an effect's `insert`, `filters`, `rows` and `lock`, a condition's `compares`) are added with the task that extracts them: tasks 9, 11 and 13.
- Steps:
  1. Write `parent_and_kind_of_every_stage_3_id` in `id/tests.rs`, and a round-trip property per kind in `props.rs` (`stage_3_records_round_trip`: write, read, same bytes). Write snapshots in `format.rs`, one per kind, from the sample of task 6. Write one rejection per closed list in `records.rs`: `an_unknown_node_kind_is_rejected` (`"kind":"branch"`), `an_unknown_verdict_is_rejected` (`"verdict":"racy"`), `an_unknown_evidence_is_rejected` (`{"timeout":…}`), `an_unknown_level_is_rejected` (`"level":"snapshot"`), `a_port_with_a_trigger_is_rejected`, `an_unsorted_decides_is_not_canonical`. Run `cargo test -p mental-model`. Expected: fails to compile.
  2. Write the structs and kinds.
  3. Run `cargo test -p mental-model` and `cargo insta test --check -p mental-model` after reviewing the new snapshots. Expected: pass.
  4. Commit by the commit skill.

## Task 8: The reference, by hand

`test(examples): Write the stage 3 reference by hand`

- Files: create in `examples/report-jobs/model/` and `examples/report-jobs-java/model/`: `entity.jsonl`, `store.jsonl`, `port.jsonl`, `state_var.jsonl`, `machine.jsonl`, `predicate.jsonl`, `behavior.jsonl`, `move.jsonl`; change both `anchors.jsonl`; test `model/tests/reference.rs`. The facts stage 3 reads are added to the reference by the tasks that extract them (9, 11, 13).
- Interfaces: consumes task 7's structs. Produces the reference tasks 9 to 14 compare against.
- Steps:
  1. Extend `Reference` and `Facts::read` in `reference.rs` with the eight files. Write `r4_report_jobs_has_the_records_its_milestone_names`: one provided port per entry point (6); state variables `Report.status` and `Report.updated_at`; the machine of `status` with eight transitions: from `none` to `PENDING` by `app-api-create-report-callee-s-add`, `FAILED` to `PENDING` by `app-cli-retry-write-receiver-report-status`, `PENDING` to `RUNNING` by `app-tasks-generate-report-write-receiver-report-status-0`, `RUNNING` to `FAILED` and to `PENDING` by `-1`, `RUNNING` to `DONE` by `-2`, and `RUNNING` to `PENDING` and `PENDING` to `PENDING` (its own earlier turn of the loop) by `app-tasks-requeue-stuck-write-receiver-report-status`; a full behavior per provided port, `generate_report`'s with 25 nodes and 36 edges; six moves, the claim `reports/worker/beh:generate-report/move:callee-s-commit-0` and `requeue_stuck`'s `non-atomic`, `create_report`'s `guarded` with `{"unique":{"fields":["idempotency_key"],…}}`. Write `r4_report_jobs_java_has_every_stage_3_kind`. Run `cargo test -p mental-model --test reference`. Expected: fails, the files are missing.
  2. Write the records and their anchors by hand, both examples.
  3. Run `cargo test -p mental-model --test reference`. Expected: pass, with `every_file_is_canonical`, `a_fact_names_only_records_of_its_reference` and `every_quote_stands_at_its_lines` covering the new files.
  4. Commit by the commit skill.

## Task 9: The first value and the isolation setting

`feat(extract): Give an insert its values`

- Files: create `extract/src/python/inserts.rs`, `extract/src/python/inserts/tests.rs`, `examples/report-jobs/model/stored.jsonl`, `examples/report-jobs-java/model/stored.jsonl`, `packs/python/postgres.toml`; change `extract/src/python.rs`, `extract/src/python/effects.rs`, `extract/src/pack.rs`, `model/src/record/fact.rs` (`Stored`; an effect's `insert`), `model/src/record/pack.rs`, `model/src/id.rs` (`Kind::Stored`), `model/src/diagnostic.rs` (`isolation-unknown`), `model/src/jsonl.rs` (`FORMAT_VERSION = 3`), `packs/python/sqlalchemy.toml`, both references' `effect.jsonl` (the insert in `create_report`, Java's in `createReport`) and `anchors.jsonl`, `model/tests/reference.rs`, `docs/specification.md` (7.5: `{"version":3}`); test `model/tests/format.rs`, `model/src/record/pack/tests.rs`, `model/src/diagnostic/tests.rs`, `extract/tests/facts.rs`, `extract/tests/sites.rs`.
- Interfaces: consumes the rule fields of docs/specification.md 6.6 and the facts of 6.5. The stage 2 facts of this task: the `stored` fact (`class`, `unique`, `version`, `rule`), an effect's `insert` (`site`, `values`), column defaults and the isolation `setting`. Produces `fn values(...)` in `inserts.rs` that gives each stored field its value from the constructor call's keywords (D1), a repository constructor's parameter-to-field map (D2) and the column default by the store rule's `default_by` (D3), for a call of the stored class in the argument or a name bound once to one; `sqlalchemy.toml` rules with `inserts` on `Session.add`, the store rule's `default_by`, `unique_by`, `unique_raises` (`IntegrityError`), `version_by` (`version_id_col`) and `version_raises` (`StaleDataError`), and settings with `means` `isolation` and `raises` `OperationalError` on `sqlalchemy.engine.create:create_engine` and `execution_options` (D4); `postgres.toml` with `database` and `isolation` `read-committed` and the rule `postgres/rule:setting-isolation-level`. Every unit with a stored class takes Postgres' default until a second database has a declaration, whatever it pins. `Code::IsolationUnknown`, serialized `isolation-unknown`, an error.
- Steps:
  1. Write `format_version` as `{"version":3}`. Write in `inserts/tests.rs`: `a_keyword_argument_gives_its_field_a_value` (`Report(status=ReportStatus.PENDING)` gives `status` `ReportStatus.PENDING`), `an_argument_by_position_follows_the_constructors_map`, `a_field_the_call_leaves_out_takes_its_column_default` (`"default": true`), `a_variable_argument_gives_no_value` (`Report(status=initial)`: `insert` with its `site` and no `values`), `a_constructor_that_assigns_through_a_helper_gives_no_map`, `a_stored_class_built_in_the_argument_is_an_insert` (`s.add(Report(status=ReportStatus.PENDING))`), `a_name_bound_twice_gives_no_insert`. Write in `extract/tests/facts.rs`: `r3_a_primary_key_and_a_unique_column_are_unique_fields` (`U/stored:app-models-report` has `unique` `["id","idempotency_key"]`), `r3_a_version_id_col_is_the_stored_version`, `r3_isolation_level_is_a_setting_from_either_call` (`create_engine(url, isolation_level="SERIALIZABLE")` gives `name` `isolation_level`, `value` `"SERIALIZABLE"`), `r3_an_isolation_level_set_twice_gives_no_setting`, `r3_an_unknown_isolation_level_is_an_error` (`isolation_level="SNAPSHOT"`). Write the text test of `isolation-unknown` in `model/src/diagnostic/tests.rs`: the message names `SNAPSHOT` and the five levels and asks for a literal one. Run `cargo test -p mental-model -p mental-extract`. Expected: fails.
  2. Write the rules, the declarations and `inserts.rs`. Add both references' `stored.jsonl` to `Facts` in `model/tests/reference.rs`, and remove its shortcut that checks a store's `stored` for its kind and unit alone: the `stored` IDs join the records a reference names.
  3. Run `cargo test -p mental-model -p mental-extract`, then `RUN_SLOW_TESTS=1 cargo test -p mental-extract report_jobs_facts_equal_the_reference`. Expected: pass; `s.add(report)` in `create_report` carries `insert` with `status` `ReportStatus.PENDING`, report-jobs has the `stored` facts of `Report` and `Order`, and no isolation setting.
  4. Commit by the commit skill.

## Task 10: Entities, stores, ports and state variables

`feat(extract): Derive entities, stores, ports and vars`

- Files: create `extract/src/mechanical.rs`, `extract/src/mechanical/entities.rs`, `extract/src/mechanical/entities/tests.rs`; change `extract/src/lib.rs`, `mentalc/src/lib.rs`, `mentalc/src/build.rs`, `mentalc/src/build/tests.rs`, `docs/specification.md` (7.5: stage 3 runs only after stage 2 has no error, and the last line's stage 3 counts), `docs/guidelines/extract.md` (One job, Module layout), `docs/guidelines/README.md` (the workspace table's `extract` row), `docs/glossary.md`; test `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`.
- Interfaces: consumes task 7's structs and task 9's facts. Produces `pub fn mechanical(unit: &BuildUnit, facts: &Facts, obligations: &[Obligation], packs: &[UsedPack]) -> Mechanical` with `pub struct Mechanical { pub entities: Vec<Entity>, pub stores: Vec<Store>, pub ports: Vec<Port>, pub state_vars: Vec<StateVar>, pub machines: Vec<Machine>, pub predicates: Vec<Predicate>, pub behaviors: Vec<Behavior>, pub moves: Vec<Move>, pub anchors: Vec<Anchor> }`, whose later fields tasks 11 to 13 fill; `entities::derive(...)` for entities, stores, ports and state variables. Stores come from `stored` facts only, under the system `db`; a bucket stays a configuration read and a queue the task it starts until stage 5. Required ports come from the effects in a handler's own function (the shortcut of 8.3), read from each effect's `in`. `mentalc build` writes their files.
- Steps:
  1. Write in `entities/tests.rs`, on facts as the `frame` fixture gives them, written as JSONL: `entry_points_are_provided_ports_grouped_by_slot_kind` (routes in `api`, tasks in `worker`, schedules in `scheduler`, commands in `command`), `two_units_with_routes_give_services_with_their_unit_slug` (`api-<unit>`), `two_ports_whose_handlers_share_a_name_take_their_modules`, `a_handlers_own_effects_are_required_ports_and_a_callees_are_not`, `stores_come_from_stored_classes_only` (`reports/db/store:report`; a bucket and a queue give none), `a_tracked_field_is_a_state_variable_with_its_domain` (`reports/db/store:report/var:status`: `PENDING`, `RUNNING`, `DONE`, `FAILED`). Write `r4_report_jobs_entities_stores_ports_and_vars_equal_the_reference` in `extract/tests/sites.rs`, comparing the four files byte for byte. Run `cargo test -p mental-extract entities`. Expected: fails to compile.
  2. Write `mechanical` and `entities::derive`; wire stage 3 into `stage_two`'s caller.
  3. Extend `r1_report_jobs_builds_to_its_reference` to compare the four new files, and `r1_a_second_build_reads_every_pack_and_writes_the_same_bytes` to cover them.
  4. Run `cargo test -p mental-extract -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test -p mental-extract r4_` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass.
  5. Commit by the commit skill.

## Task 11: Predicates and full behaviors

`feat(extract): Derive predicates and full behaviors`

- Files: create `extract/src/python/flow.rs`, `extract/src/python/flow/tests.rs`, `extract/src/mechanical/behaviors.rs`, `extract/src/mechanical/behaviors/tests.rs`, both references' `flow.jsonl`; change `extract/src/python.rs`, `extract/src/python/effects.rs`, `extract/src/python/obligations.rs`, `extract/src/pack.rs`, `model/src/record/fact.rs` (`Flow`, `Comparison`; a condition's `text` and `compares`; an effect's `filters`), `model/src/record/pack.rs` (`filters`, `sets`), `model/src/id.rs` (`Kind::Flow`), `packs/python/sqlalchemy.toml` (`filters` on `Query`'s reads and on `Query.update`, `sets` on `Query.update`), both references' `effect.jsonl`, `obligation.jsonl` and `anchors.jsonl`, `extract/src/mechanical.rs`, `mentalc/src/build.rs`; test `model/tests/records.rs`, `extract/tests/facts.rs`, `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`.
- Interfaces: consumes task 10's `Mechanical` and docs/specification.md 6.5 and 8.3. The stage 2 facts of this task: the `flow` fact, a condition's `compares`, and the `filters` of a read and of a conditional update, with the `Query.update` write whose `sets` gives its values; filters come here, not in task 13, since a filter's comparison is first needed as a predicate. Java's reference lines are written by hand. Produces `behaviors::derive(...)` filling `predicates` and `behaviors`: per provided port a graph of nodes and guarded edges from its handler's own flow, a node listing the predicates it decides. Evidence is a move's, in task 13.
- Steps:
  1. Write in `flow/tests.rs`: `a_flow_nests_steps_as_the_code_does` (`if`, `loop` with `head`, `body` and `else`, `try` with `handlers` and `finally`), `an_and_of_two_tests_keeps_its_operands_in_order`, `a_function_with_no_effect_obligation_or_call_has_no_flow`. Write in `extract/tests/facts.rs`: `r3_a_condition_compares_a_stored_field` (`report.status != ReportStatus.PENDING` compares `Report.status` `ne` `ReportStatus.PENDING`), `r3_a_reads_filters_are_comparisons` (`filter_by(idempotency_key=idempotency_key)` is one `eq` filter), `r3_a_filter_on_no_stored_field_has_no_compares`. Write in `behaviors/tests.rs`: `every_obligation_of_a_handler_is_on_a_branch`, `a_condition_with_two_operands_is_two_predicates` (`report is None` and `report.status != ReportStatus.PENDING`), `a_node_lists_the_predicates_it_decides`, `an_effect_is_one_node`, `a_call_to_a_repository_function_is_one_call_node_with_its_callees_exceptions`, `a_test_in_a_called_function_is_no_predicate`, `two_filters_of_one_read_with_one_slug_are_counted`, `a_predicate_slug_comes_from_its_symbols` (`reports/worker/pred:app-tasks-generate-report-condition-report-is-none`). Write `r4_every_obligation_of_report_jobs_is_on_a_branch` in `extract/tests/sites.rs`: `generate_report`'s behavior has 25 nodes, one for each of its 12 effects and 13 obligations, 36 edges and seven predicates; flows, predicates and behaviors equal the reference. Run `cargo test -p mental-extract behaviors`. Expected: fails.
  2. Write `behaviors::derive`.
  3. Extend `r1_report_jobs_builds_to_its_reference` to the two files. Run `cargo test -p mental-extract`, `RUN_SLOW_TESTS=1 cargo test -p mental-extract r4_` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass.
  4. Commit by the commit skill.

## Task 12: Machines

`feat(extract): Derive the machine of each state variable`

- Files: create `extract/src/mechanical/machines.rs`, `extract/src/mechanical/machines/tests.rs`; change `extract/src/mechanical.rs`; test `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`.
- Interfaces: consumes task 11's behaviors (the test before a write is read off the graph) and task 9's `insert`. Produces `machines::derive(...)` filling `machines`, by docs/specification.md 8: a transition from each value the paths to a write establish, from `any` when some path establishes none, and to an unknown value for a write with no `values`.
- Steps:
  1. Write: `a_write_after_a_test_is_a_transition_from_the_tested_value` (`!= PENDING` false, then `RUNNING`: from `PENDING`), `an_in_test_that_is_true_gives_a_transition_from_each_value`, `an_own_earlier_write_establishes_its_value` (`status-1` from `RUNNING`), `paths_that_establish_different_values_give_a_transition_from_each`, `a_path_that_establishes_none_makes_it_from_any_value`, `a_write_with_no_values_is_one_transition_to_an_unknown_value`, `an_insert_is_a_transition_from_no_row`, `an_insert_with_no_value_is_a_way_in_to_an_unknown_value` (Review Focus 2), `a_write_of_two_values_is_two_transitions` (`FAILED` or `PENDING`). Write `r4_status_has_a_transition_per_write_and_its_way_in` in `extract/tests/sites.rs`: the machine of `reports/db/store:report/var:status` has the eight transitions named in task 8; it equals the reference. Run `cargo test -p mental-extract machines`. Expected: fails.
  2. Write `machines::derive`.
  3. Run `cargo test -p mental-extract`, `RUN_SLOW_TESTS=1 cargo test -p mental-extract r4_` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass.
  4. Commit by the commit skill.

## Task 13: Moves and verdicts

`feat(extract): Give each move its verdict`

- Files: create `extract/src/mechanical/moves.rs`, `extract/src/mechanical/moves/tests.rs`; change `extract/src/mechanical.rs`, `extract/src/python/effects.rs`, `model/src/record/fact.rs` (a read's `rows` and `lock`), `model/src/record/pack.rs` (`rows`, `lock`), `packs/python/sqlalchemy.toml` (`rows` on `Session.get`, `Query.one_or_none` and `Query.all`; `lock` as `kw:with_for_update` on `Session.get` and `chain:with_for_update` on `Query`'s reads), both references' `effect.jsonl`; test `extract/tests/facts.rs`, `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`.
- Interfaces: consumes task 11's nodes, task 9's isolation `setting` and `postgres.toml`'s default, and the verdict and evidence fields task 6 writes into docs/specification.md 8.3. The stage 2 facts of this task: a read's `rows` and `lock`, first needed for a verdict. Produces `moves::derive(...)` filling `moves`, each with its verdict and evidence by D4 and D5: a move closes at a closing node and starts after the previous one; two consecutive closing nodes are one move only when every path between them holds only writes to the same store (`write-run`). `lock` is evidence only for a locked read of a store the move writes; `unique` only for the unique fields a read in the move filters by `eq`, and lists those.
- Steps:
  1. Write, one fixture per verdict: `with_no_level_a_read_then_write_is_non_atomic_under_the_default` (evidence: `READ COMMITTED`, from `default`), `read_committed_set_is_non_atomic_from_the_setting`, `repeatable_read_guards_a_move_on_one_row`, `serializable_guards_a_move_on_one_row`, `serializable_does_not_guard_a_move_on_many_rows`, `with_for_update_guards_at_every_level`, `a_lock_on_a_store_the_move_does_not_write_is_no_evidence`, `a_conditional_update_guards_at_every_level`, `a_version_column_guards_at_every_level`, `a_unique_field_a_read_filters_by_eq_guards_the_insert` (`create_report`: `fields` `["idempotency_key"]`, not `id`), `a_unique_field_no_read_filters_by_is_no_evidence`, `a_write_with_no_read_is_atomic`, `two_flushes_with_only_writes_to_one_store_between_are_one_move`, `a_read_between_two_flushes_makes_two_moves` (the claim and the flush on line 52), `flushes_on_different_paths_are_two_moves` (lines 52 and 59), `writes_to_two_fields_of_one_row_with_no_read_between_are_one_move` (Review Focus 3), `a_move_is_named_by_its_function_and_closing_order` (`move:callee-s-commit-0`), `a_move_carries_its_evidence`. Write in `extract/tests/facts.rs`: `r3_a_read_has_its_rows_and_lock` (`s.get(Report, report_id, with_for_update=True)`: `rows` `one`, `lock` `true`; `with_for_update=False`: no `lock`). Write `r4_the_claim_and_requeue_stuck_are_non_atomic_moves` in `extract/tests/sites.rs` (goal 2): report-jobs has six moves; the claim in `generate_report` (read, test `PENDING`, write `RUNNING`) is `reports/worker/beh:generate-report/move:callee-s-commit-0` and `requeue_stuck`'s write another, both `non-atomic` with evidence `read-committed` from `postgres/rule:setting-isolation-level`; `create_report`'s is `guarded` by `unique` `idempotency_key`; moves equal the reference. Run `cargo test -p mental-extract moves`. Expected: fails.
  2. Write the guard rules and `moves::derive`. The claim reads with `Session.get`, so the lock rule covers both `Query.with_for_update()` and `Session.get(..., with_for_update=True)`.
  3. Run `cargo test -p mental-extract`, `RUN_SLOW_TESTS=1 cargo test -p mental-extract r4_` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r1_`. Expected: pass; every stage 3 file of report-jobs equals the reference.
  4. Commit by the commit skill.

## Task 14: The static checks

`feat(extract): Predict the four findings by checks`

- Files: create `extract/src/checks.rs`, `extract/src/checks/atomicity.rs`, `extract/src/checks/composition.rs`, `extract/src/checks/machine.rs`, `extract/src/checks/structure.rs` (structural and anchor), each with a `tests.rs` beside it; change `model/src/diagnostic.rs` (the five codes of 8.2: `move-race`, `outcome-unhandled`, `state-stranded`, `reference-missing`, `anchor-broken`, each a warning), `extract/src/lib.rs`, `mentalc/src/lib.rs`, `mentalc/src/build.rs`, `docs/specification.md` (8.2: status), `docs/guidelines/extract.md`; test `model/src/diagnostic/tests.rs`, `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`.
- Interfaces: consumes task 13's complete `Mechanical`. Produces `pub fn check(mechanical: &Mechanical, facts: &Facts, anchors: &[Anchor], files: &[PythonFile]) -> Vec<Diagnostic>`, each finding a diagnostic about its record, with the code and severity of 8.2, written to `diagnostics.jsonl`.
- Steps:
  1. Write, both ways per check: `a_non_atomic_move_another_activation_can_change_is_a_move_race`, `a_guarded_move_is_none`, `a_command_racing_only_itself_is_none` (`retry` from `FAILED`); `an_outcome_the_caller_does_not_handle_is_outcome_unhandled`, `a_handled_outcome_is_none`, `a_serialization_error_under_serializable_must_be_handled`; `a_state_whose_only_exit_needs_a_message_is_stranded`, `a_state_a_command_leaves_is_not_stranded` (Review Focus 1), `a_transition_from_any_value_is_an_exit_of_every_state`, `a_send_on_every_path_makes_the_exit_sure`; `a_reference_to_no_record_is_reference_missing`, `a_broken_anchor_is_anchor_broken`. Write the text test of each of the five codes: the three findings' messages begin `prediction:`. Run `cargo test -p mental-extract checks`. Expected: fails.
  2. Write `r4_report_jobs_predicts_its_four_findings` in `extract/tests/sites.rs` (goal 3): exactly four findings, the duplicate claim (atomicity, the claim in `generate_report`), the lost update (atomicity, `requeue_stuck` overwriting `DONE`), the unhandled conflict (composition, the unique-constraint violation of the insert in `create_report`, answered with a 500) and the stranded row (machine, the `PENDING` row left when `generate_report.delay` fails); with codes `move-race` (two), `outcome-unhandled` and `state-stranded`, each a warning that says it is a prediction.
  3. Write in `mentalc/tests/report_jobs.rs` (goal 4, CLI tests on a copy): `r4_with_for_update_guards_the_claim` (the claim's read becomes `s.get(Report, report_id, with_for_update=True)`: the claim's move is `guarded`, the duplicate claim is not predicted) and `r4_serializable_guards_the_claim_and_asks_each_move_for_the_error` (`create_engine(…, isolation_level="SERIALIZABLE")`: the claim's move and `retry`'s are `guarded`, the duplicate claim is not predicted, `requeue_stuck`'s stays `non-atomic`, and each of the six moves gets an `outcome-unhandled` for `sqlalchemy.exc.OperationalError`, besides `create_report`'s for `IntegrityError`). Write `r4_report_jobs_builds_with_no_llm_and_nothing_run`: the build succeeds with an empty `PATH` and no API key in the environment.
  4. Write the checks and wire them after stage 3.
  5. Run `cargo test -p mental-model -p mental-extract -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test -p mental-extract r4_` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc r4_`. Expected: pass.
  6. Commit by the commit skill.

## Task 15: Measured on outside projects

`docs(findings): Measure stage 3 on rq and the template`

- Files: change `docs/findings.md` (a new section on stage 3 on outside projects, and rows in section G for R3 on Mealie and Redash), `docs/specification.md` (15.2: R3's status), `docs/plans/milestone-3-mechanical-model.md` (status and step 10, as milestone 2's plan recorded its step 9).
- Interfaces: consumes every task above.
- Steps:
  1. At the commits section G names (rq `5351724`; the template's), after `uv sync --locked` in each, run `cargo run -p mental-mentalc -- build --json`. Count records per stage 3 kind, non-atomic moves and findings, and the build's time.
  2. Run the same on Mealie and Redash, at the commits of the type-checker experiment: root causes per repository, and how many acceptances a first successful build would need (experiment R3).
  3. Write each result as a finding with its consequence for the design, as F-G1 to F-G6 are. Run `mise exec -- rumdl check docs/findings.md` and `mise exec -- typos docs/findings.md`. Expected: clean. No test: a measurement.
  4. Commit by the commit skill.
