# Milestone 6: levels: plan

Status: approved by the user on 2026-12-12, built by autopilot, in a worktree
Spec: specification.md · Research: research.md

Goal: `mentalc build` writes a four-level ladder of step classes with names and charters, and `mentalvm` tags traces with it, folds a replay to a level, and checks the map. On report-jobs, the duplicate claim then shows at the goal level as the client's request delivered twice, with its cause at the move level.

The approach follows the data:

- **Task 1** gives the model format 7.
- **Tasks 2–3** write stage 6 and wire it into the build: activation classes first, then goals, outcomes and support.
- **Tasks 4–6** add stage 4's `step`, `charter` and `group` tasks, which name what stage 6 derived.
- **Tasks 7–9** teach `mentalvm` the ladder: load and tags, then the run check and `replay --level`, then `check`.
- **Task 10** is R7's acceptance; **Task 11** is experiment L7.

Each task depends on the one before it, except Task 7, which needs only Tasks 1–3. Tasks 4–6 and Tasks 7–9 could run in either order; this plan builds `mentalc` first so the reference names exist when `mentalvm` prints them.

## Global constraints

- **Model format:** version 7 (`FORMAT_VERSION = 7`). Every record kind round-trips through canonical JSONL. Pack store paths become `7-g`, so packs regenerate once.
- **Ladder:** fixed, from the top: outcome, goal, activation, move. The effect level is the trace step and has no records.
- **ID forms** (built from code names and the order of closing sites, never line numbers):
  - a level is `<system>/level:<kind>`, such as `reports/level:goal`;
  - a step class is `<level>/class:<slug>`:
    - outcome `<store slug>-<var slug>-<state slug>`, such as `reports/level:outcome/class:report-status-done`;
    - goal `<actor slug>-<entity slug>-<port slug>`, such as `reports/level:goal/class:client-api-create-report`;
    - activation `<entity slug>-<port slug>-<move own slugs in closing order, joined by ->`, or `…-none` for a path that closes no move;
  - a component is `<system>/component:<slug of its first module, sorted>`, such as `reports/component:app-models`, or of its build unit's slug before the module's name when that name has no ASCII letter; when two build units give one slug, each adds its unit's slug before it. Components of one unit that then take one ID merge; an ID two units' components take fails with `levels-class-id-taken`.
- **Changes:** a transition is (state variable, from, to); a move's changes are its machines' transitions whose `by` effect one of its nodes stands for; an upper class's are the union of its children's.
- **Cap:** 64 activation classes per port. 65 fails with `levels-too-many-classes`.
- **Diagnostic codes:** `levels-too-many-classes`, `step-unchecked`, `charter-unchecked` and `group-unchecked` are errors; `levels-no-subject` is a warning. `REPAIRS = 3` as today.
- **Exit codes** (as today): 0 clean or the map holds; 1 a violation, a run check or map check failure, or `bound exceeded`; 2 an input or usage error, a dangling ladder reference, a move a path reaches that no class or support list names, or a level the model lacks.
- **Errors:** every error names the file, line and field, and says how to proceed (`fail-fast`). `expect` only for an invariant, with a message naming it. Coverage (every move whose closing node a path from its behavior's start reaches is in an activation class or is support) is an asserted invariant, not a diagnostic.
- **Crate graph:** `mentalvm` depends on `model` only; file and stdio access stay in `mentalvm/src/cli.rs` and `main.rs`. Stage 6 is pure.
- **Test names:** a test that covers R7 starts with `r7_`; L7's starts with `l7_`. Unit tests sit in a `tests.rs` beside their module. Every changed line and branch is covered (CI needs 100% diff coverage).
- **Snapshots:** updated with `cargo insta test --accept` or `cargo insta accept` (verified: `cargo insta --version` prints `cargo-insta 1.49.0`, pinned in `mise.toml`), never edited by hand.
- **References first:** the report-jobs reference files (`examples/report-jobs/model/level.jsonl`, `step_class.jsonl`, `entity.jsonl`'s components, `answers.jsonl`'s new lines) and each corpus model's level files are written by hand before the code that must reproduce them (T6).
- **Slow tests:** `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`; for `mentalvm`, `cargo build --release --offline -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --test report_jobs`.
- **Dependencies:** no new crates.

## Review Focus

1. **A loop that closes a move many times.** `generate_report` retries inside a loop; a user expects one activation class per distinct move sequence, never one per iteration, and never a cap error from a loop alone. Test: Task 2, `a_loop_around_a_move_counts_it_once`.
2. **A witness that stops mid-activation.** Every witness ends at the illegal write, inside an open activation; a user expects its lines tagged with the classes it can still become, never `not shown` and never a crash. Test: Task 7, `an_open_activation_is_tagged_with_the_classes_it_can_still_become`.
3. **A goal over many rows.** `requeue-stuck` writes many reports in one activation; a user expects each row's transition checked on its own, so a legal reset of one row and a legal reset of another never read as `RUNNING→PENDING→PENDING`. Test: Task 8, `run_check_checks_each_row_s_transition`.
4. **A run file saved before the rebuild.** A witness from milestone 5's search, replayed after `mentalc build` writes format 7, still replays with the note that the model changed, and `--level goal` folds it. Test: Task 8, `replay_level_of_a_witness_from_before_the_rebuild_folds_it`.
5. **A module of the default split the LLM drops.** The group answer leaves out `app.cli`; a user expects a repair, never a component list that loses a module's behaviors. Test: Task 6, `group_answer_leaving_a_module_out_is_repaired`.

## Checkpoints

- After Task 3: format 7 and stage 6's ladder (classes, `changes`, support) are what stage 4 names and `mentalvm` loads.
- After Task 7: the `Ladder` and the trace projection are what the run check, `replay --level`, `check` and L7 build on.

## Run needs

None.

## Task 1: model format 7

`feat(model): Add levels, step classes and components`

- **Files:**
  - create `model/src/record/level.rs`, `model/src/record/level/tests.rs`;
  - change `model/src/record.rs`, `model/src/lib.rs`, `model/src/id.rs`, `model/src/jsonl.rs`, `model/src/diagnostic.rs`, `model/src/record/mechanical.rs`;
  - change `format.json` under each corpus model's `model/` folder in `mentalvm/tests/corpus/` (`bug/bound-exceeded`, `bug/claim`, `bug/deadlock`, `bug/model-gap`, `bug/zero-time-cycle`, `correct/claim-locked`);
  - change `docs/specification/07-model.md`, `docs/glossary.md`;
  - test `model/src/id/tests.rs`, `model/tests/records.rs`, `model/tests/format.rs`, `mentalc/src/store/tests.rs`, `mentalc/src/packs/tests.rs`.
- **Interfaces produced:**
  - `pub enum LevelKind { Outcome, Goal, Activation, Move }`, written `outcome`, `goal`, `activation`, `move`.
  - `pub struct Level { pub id: Id, pub kind: LevelKind, pub charter: Option<Charter>, pub support: BTreeSet<Id> }`; `support` holds move IDs, is left out when empty, and is non-empty only on the move level.
  - `pub struct Charter { pub readers: String, pub question: String, pub call: String }`.
  - `pub struct StepClass { pub id: Id, pub on: ClassOn, pub children: Vec<Id>, pub changes: BTreeSet<Change>, pub name: Option<StepName> }`; `children` is in closing order for an activation and sorted otherwise; `changes` is left out when empty.
  - `pub enum ClassOn { Outcome { var: Id, state: Written }, Goal { actor: Id, port: Id }, Activation { port: Id } }`.
  - `pub struct Change { pub var: Id, pub from: TransitionFrom, pub to: Option<Written> }`.
  - `pub struct StepName { pub text: String, pub so_that: String, pub call: String }`.
  - `EntityKind::Component { unit: Id, modules: BTreeSet<String> }` (non-empty), with the entity's existing `name`.
  - `Kind::Level` (prefix `level`), `Kind::StepClass` (prefix `class`), `Kind::Component` (prefix `component`).
  - `Code::LevelsTooManyClasses`, `Code::LevelsNoSubject`, `Code::StepUnchecked`, `Code::CharterUnchecked`, `Code::GroupUnchecked`, with the severities above.
  - `FORMAT_VERSION = 7`. All of these are re-exported from `mental_model`.
- **Steps:**
  1. **Write the tests:**
     - `level_round_trips`, `step_class_round_trips` (unit): each `ClassOn` variant, with and without `name`, `changes` and `support`, writes and reads back.
     - `component_needs_a_module` (unit): `{"component":{"unit":…,"modules":[]}}` is rejected with the non-empty message.
     - `kind_of_level_class_and_component_ids`: the three ID forms above parse to `Kind::Level`, `Kind::StepClass` and `Kind::Component`, and a class's `parent()` is its level.
     - Extend `model/tests/records.rs`'s property round trip to `Level`, `StepClass` and the component kind; extend `model/tests/format.rs`: the version is 7.
     - Change the `6-g` paths in `mentalc/src/store/tests.rs` and `mentalc/src/packs/tests.rs` to `7-g`.
     - Run `cargo test -p mental-model`. Expected: fails to compile on the missing `Level`, `StepClass` and `Kind::Level`.
  2. **Add the types and codes** above; `Change` and `StepName` sit in `level.rs` beside `Level`.
  3. **Bump the corpus:** set every corpus `format.json` to 7, so `mentalvm` keeps loading its corpus.
  4. **Update spec 7 and the glossary:** spec 7 lists `level.jsonl`, `step_class.jsonl` and the component entity with their fields; the glossary adds *step class*, *step map* (the `children`), *changes* and *support*, and changes *component* to "a box of a build unit's modules that services use" (D13) and *goal*'s example to the client's request with every activation it causes (D6).
  5. **Verify:** `cargo test -p mental-model && cargo clippy -p mental-model --all-targets --no-deps -- -D warnings`. Expected: all pass. Then `cargo test -p mental-mentalc -p mental-mentalvm`. Expected: pass; a snapshot that prints the format version is accepted with `cargo insta test --accept`.
  6. **Commit** by the commit skill.

## Task 2: stage 6, activation classes

`feat(mentalc): Derive activation classes in stage 6`

- **Files:**
  - create `mentalc/src/stage6.rs`, `mentalc/src/stage6/tests.rs`, `examples/report-jobs/model/level.jsonl`, `examples/report-jobs/model/step_class.jsonl`;
  - change `model/src/record/level.rs`, `mentalc/src/lib.rs`, `mentalc/src/build.rs`, `mentalc/src/cli.rs`, `model/tests/reference.rs`;
  - test `model/src/record/level/tests.rs`, `mentalc/tests/report_jobs.rs`, `mentalc/tests/cli.rs`.
- **Interfaces:**
  - consumes Task 1's `Level`, `LevelKind`, `StepClass`, `ClassOn`, `Change`, `Code::LevelsTooManyClasses`.
  - produces `pub fn move_changes(nodes: &BTreeSet<Id>, behavior: &Behavior, machines: &[Machine]) -> BTreeSet<Change>` in `model/src/record/level.rs`: the transitions whose `by` effect a node in `nodes` stands for (`StandsFor::Effect`).
  - produces `pub(crate) struct Ladder { pub levels: Vec<Level>, pub classes: Vec<StepClass> }` and `pub(crate) fn derive(system: &Id, derived: &Mechanical, linked: &Linked) -> Result<Ladder, Vec<Diagnostic>>`, one error per port over the cap in `mentalc/src/stage6.rs`.
  - produces `Built.ladder: Option<Ladder>`; `Built::finish` writes `model/level.jsonl` and `model/step_class.jsonl`.
- **Steps:**
  1. **Write the reference by hand:** from `examples/report-jobs/model/behavior.jsonl` and `move.jsonl`, list each port's paths and the moves they close, in closing order. Write `level.jsonl` with the activation and move levels (no charter yet; the move level's `support` empty, F7) and `step_class.jsonl` with one activation class per distinct move sequence, each with its `children` and `changes`, unnamed. Add both files to `model/tests/reference.rs`'s includes.
  2. **Write the tests** in `mentalc/src/stage6/tests.rs`, on small `Mechanical` fixtures:
     - `paths_closing_a_then_a_b_then_none_make_three_classes` (F3): IDs end `-a`, `-a-b` and `-none`.
     - `a_loop_around_a_move_counts_it_once` (F3, Review Focus 1): the loop's class is `-a`, not `-a-a`.
     - `generate_report_s_cases_make_one_class_per_move_sequence` (F3): on report-jobs' reference `Mechanical`, `worker/port:generate-report` gets fewer classes than its 12 summary cases, equal to the hand-written reference's.
     - `a_port_with_63_or_64_classes_builds` and `a_port_with_65_classes_fails` (F4): 65 gives one `levels-too-many-classes` error naming the port and the count 65 and saying "split the function or raise an issue".
     - `move_changes_takes_the_transitions_its_effects_make` (unit, in `level/tests.rs`).
     - Run `cargo test -p mental-mentalc stage6`. Expected: fails to compile on the missing `stage6::derive`.
  3. **Write `derive`:** walk each provided port's behavior paths, keeping the closing order of `Move.closes` and dropping a move already on the path; dedupe sequences; fail above 64. Assert every move a path from its behavior's start reaches is in some class (the coverage invariant). Write `move_changes`.
  4. **Wire it in:** `build::build` calls `stage6::derive` after `link_and_close` and before stage 4; an error joins the diagnostics and stops the build as stage 5's do. `Built::finish` writes both files. The summary's totals line adds `levels` and `step classes` (F12).
  5. **Verify:** `cargo test -p mental-model -p mental-mentalc && cargo clippy -p mental-mentalc --all-targets --no-deps -- -D warnings`. Expected: pass; `mentalc/tests/cli.rs` snapshots take the new totals through `cargo insta test --accept`. Then `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`. Expected: `r1_report_jobs_builds_to_its_reference` passes with the new files, its summary snapshot accepted.
  6. **Commit** by the commit skill.

## Task 3: stage 6, goals, outcomes and support

`feat(mentalc): Derive goals, outcomes and support in stage 6`

- **Files:**
  - change `mentalc/src/stage6.rs`, `examples/report-jobs/model/level.jsonl`, `examples/report-jobs/model/step_class.jsonl`, `docs/specification/11-levels.md`, `docs/glossary.md`;
  - test `mentalc/src/stage6/tests.rs`, `mentalc/tests/report_jobs.rs`, `mentalc/tests/cli.rs`.
- **Interfaces:** consumes Task 2's `derive`, `Ladder` and `move_changes`; Task 1's `Code::LevelsNoSubject`. Produces the goal and outcome levels and the move level's `support` in the same `Ladder`, and `Ladder.warnings: Vec<Diagnostic>`, which `build::build` adds to the build's diagnostics.
- **Steps:**
  1. **Extend the reference by hand:** add the goal and outcome levels and their classes to `level.jsonl` and `step_class.jsonl`: four goals (`client-api-create-report`, `client-api-get-report`, `operator-command-retry`, `clock-scheduler-requeue-stuck`) and two outcomes (`report-status-done`, `report-status-failed`).
  2. **Write the tests:**
     - `report_jobs_has_four_goals` (F5): `client-api-create-report` holds the `api/create-report` and every `worker/generate-report` activation class, and its changes are exactly `none→PENDING`, `PENDING→RUNNING`, `RUNNING→DONE`, `RUNNING→FAILED`, `RUNNING→PENDING`; `client-api-get-report` has no changes.
     - `report_jobs_has_the_outcomes_done_and_failed` (F6); `a_state_a_worker_leaves_is_no_rest_state` (F6); `none_is_no_rest_state` (F6); `two_machines_give_outcomes_for_each_and_a_goal_changing_both_sits_under_both` (F6).
     - `a_move_outside_every_subject_s_cone_is_support` (F7): the move level lists it and no activation class holds it; `report_jobs_has_no_support` (F7).
     - `a_project_with_no_subject_builds_activation_and_move_levels` (F8): no goal or outcome level, one `levels-no-subject` warning saying goals and outcomes need a status field with an enum; `a_build_with_no_subject_warns` in `mentalc/tests/cli.rs` (F8, integration).
     - `r7_report_jobs_builds_its_levels` (F2, slow): the built `level.jsonl` and `step_class.jsonl` equal the reference's, and every goal, outcome and activation class lists its `children`.
     - Run `cargo test -p mental-mentalc stage6`. Expected: fails on the missing goal and outcome classes.
  3. **Write it:** a goal per actor and driven port, holding the activation classes reachable through wires; an outcome per subject variable and rest state (a state other than `none` that only moves of a port an actor drives leave, D12: in report-jobs `FAILED`, left only by the operator's retry, and `DONE`, never left), holding the goals whose changes reach it; the subject is a state variable with a lifecycle machine (spec 11.5); support is every move whose `writes` lie outside the cone of influence (the least set of variables closed under read and write edges and wires that holds every subject, D11).
  4. **Update spec 11:** 11.2 says an activation is one handled message and a wait inside it does not split it (D8); 11.3 says the step map is the upper class's `children` (D10), the classes are keyed as in this plan's ID forms, and support is the cone's complement; 11.5 names the no-subject warning.
  5. **Verify:** `cargo test -p mental-mentalc && cargo clippy -p mental-mentalc --all-targets --no-deps -- -D warnings`, then `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`. Expected: all pass.
  6. **Commit** by the commit skill.

## Task 4: the step task

`feat(mentalc): Name step classes with the step task`

- **Files:**
  - create `mentalc/prompts/step.md`;
  - change `mentalc/prompts.lock`, `mentalc/src/stage4.rs`, `mentalc/src/stage4/task.rs`, `mentalc/src/stage4/answer.rs`, `mentalc/src/stage4/checks.rs`, `mentalc/src/build.rs`, `examples/report-jobs/answers.jsonl`, `examples/report-jobs/model/step_class.jsonl`, `docs/specification/09-llm.md`;
  - test `mentalc/src/stage4/tests.rs`, `mentalc/tests/stage4.rs`, `mentalc/tests/report_jobs.rs`.
- **Interfaces:**
  - consumes Task 2's `Ladder`; Task 1's `StepName`, `Code::StepUnchecked`.
  - produces `Role::Step` (word `step`), chosen by `Task::unit_role` for a `Kind::StepClass` subject; the `SMALL` model.
  - produces `pub(crate) struct StepAnswer { pub names: Vec<StepNameAnswer> }` and `StepNameAnswer { id: String, text: String, so_that: String }`.
  - produces `Item::Step(Vec<(Id, StepName)>)` and `Finished.steps: BTreeMap<Id, StepName>`, which `Built::finish` writes into `step_class.jsonl`.
  - produces `pub(crate) fn barrier_words(entities: &[Entity], packs: &[PackUse]) -> BTreeSet<String>` in `checks.rs`: every system entity's own slug and every pack-covered package name.
- **Steps:**
  1. **Write the reference by hand:** the step answers for report-jobs' goal, outcome and activation classes as new `answers.jsonl` lines, and their names in `step_class.jsonl`.
  2. **Write the tests:**
     - `step_task_lists_a_class_with_its_children_s_names` (unit): the slice holds each child's name; moves are never asked.
     - `step_units_open_after_their_children_are_named` (unit): activation units open after the moves are named, goals after activations, outcomes after goals.
     - `a_step_name_saying_a_guarded_phrase_outside_its_children_s_footprints_is_repaired` and its passing twin (F9).
     - `a_goal_name_saying_a_barrier_word_is_repaired`, `an_outcome_name_saying_celery_is_repaired`, `an_activation_name_may_say_a_barrier_word` (F9, D14).
     - `barrier_words_take_systems_and_pack_covered_packages` (unit).
     - `step_unchecked_after_three_repairs` (F9): the error `step-unchecked`, build exit 1.
     - Update `f11_report_jobs_answers_submitted_one_by_one_build_as_replay` for the new lines.
     - Run `cargo test -p mental-mentalc stage4`. Expected: fails to compile on the missing `Role::Step`.
  3. **Write it:** the template `step.md` (version 1, its `prompts.lock` line), the answer type, the key (the class IDs, as names'), packing like names, `accept` for `Kind::StepClass`, and the checks: name truth over the union of the children's footprints, and the barrier for goal and outcome classes. `build.rs` passes the barrier words to `Stage4`.
  4. **Update spec 9.1:** the step task, its checks and its order.
  5. **Verify:** `cargo test -p mental-mentalc && cargo clippy -p mental-mentalc --all-targets --no-deps -- -D warnings`, then `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`. Expected: all pass; stage 4's summary line, accepted through `cargo insta test --accept`, counts the step tasks.
  6. **Commit** by the commit skill.

## Task 5: the charter task

`feat(mentalc): Write each level's charter with the charter task`

- **Files:**
  - create `mentalc/prompts/charter.md`;
  - change `mentalc/prompts.lock`, `mentalc/src/stage4.rs`, `mentalc/src/stage4/task.rs`, `mentalc/src/stage4/answer.rs`, `examples/report-jobs/answers.jsonl`, `examples/report-jobs/model/level.jsonl`, `docs/specification/09-llm.md`;
  - test `mentalc/src/stage4/tests.rs`, `mentalc/tests/report_jobs.rs`.
- **Interfaces:** consumes Task 4's stage 4 roles and `Finished`; Task 1's `Charter`, `Code::CharterUnchecked`. Produces `Role::Charter` (word `charter`, `SMALL`) for a `Kind::Level` subject, `pub(crate) struct CharterAnswer { pub readers: String, pub question: String }`, `Item::Charter(Charter)`, `Finished.charters: BTreeMap<Id, Charter>`.
- **Steps:**
  1. **Write the reference by hand:** one charter answer per report-jobs level in `answers.jsonl`, and each in `level.jsonl`.
  2. **Write the tests:** `charter_task_renders_its_level_s_kind_and_classes` (unit); `charter_with_an_empty_question_is_repaired` (unit); `charter_unchecked_after_three_repairs` (F10). Run `cargo test -p mental-mentalc stage4`. Expected: fails to compile on the missing `Role::Charter`.
  3. **Write it:** the template (version 1, its lock line), the answer type, one unit per level, its key the level ID; a charter opens once its level's classes are named.
  4. **Update spec 9.1** with the charter task.
  5. **Verify:** as Task 4's step 5. Expected: all pass.
  6. **Commit** by the commit skill.

## Task 6: the group task and components

`feat(mentalc): Group modules into components with the group task`

- **Files:**
  - create `mentalc/prompts/group.md`;
  - change `mentalc/src/stage6.rs`, `mentalc/prompts.lock`, `mentalc/src/stage4.rs`, `mentalc/src/stage4/task.rs`, `mentalc/src/stage4/answer.rs`, `mentalc/src/stage4/checks.rs`, `mentalc/src/build.rs`, `examples/report-jobs/answers.jsonl`, `examples/report-jobs/model/entity.jsonl`, `docs/specification/09-llm.md`;
  - test `mentalc/src/stage6/tests.rs`, `mentalc/src/stage4/tests.rs`, `mentalc/tests/report_jobs.rs`.
- **Interfaces:** consumes Task 2's `derive` and `Ladder`, Task 5's stage 4 roles; Task 1's `EntityKind::Component`, `Code::GroupUnchecked`. `derive` gains `facts: &Facts`, and `Ladder` gains `components: Vec<Component>`, the default split: one component per module of a unit's flows (`Flow.within.module`) and stored classes. Produces `Role::Group` (word `group`, `STRONG`) for `Kind::Component` subjects, `pub(crate) struct GroupAnswer { pub components: Vec<BoxAnswer> }`, `BoxAnswer { name: String, modules: Vec<String> }`, `Finished.components: Vec<Entity>`.
- **Steps:**
  1. **Write the reference by hand:** the default split of report-jobs is `app.api`, `app.cli`, `app.models` and `app.tasks`, one box each; write the group answer in `answers.jsonl` and the named components in `entity.jsonl`.
  2. **Write the tests:**
     - `default_split_is_one_component_per_module` (stage 6 unit).
     - `group_answer_leaving_a_module_out_is_repaired` (F11, Review Focus 5), `group_answer_putting_a_module_in_two_boxes_is_repaired`, `group_answer_naming_an_unknown_module_is_repaired`, `group_box_name_failing_name_truth_is_repaired`, and a passing answer (F11).
     - `group_unchecked_after_three_repairs` (F11): the error `group-unchecked`, and `entity.jsonl` holds the default split, unnamed.
     - Extend `r7_report_jobs_builds_its_levels` (F11): `entity.jsonl` holds the reference's components; the totals line counts components (F12).
     - Run `cargo test -p mental-mentalc stage4 stage6`. Expected: fails to compile on the missing `Role::Group`.
  3. **Write it:** the template (version 1, its lock line) given the default split and the call edges between modules (`call.jsonl`); one unit per build unit, its key the default components' IDs; the checks; a merged box takes the ID of its first module, sorted.
  4. **Update spec 9.1** with the group task.
  5. **Verify:** as Task 4's step 5. Expected: all pass.
  6. **Commit** by the commit skill.

## Task 7: `mentalvm` loads the ladder and tags traces

`feat(mentalvm): Load the levels and tag each trace line`

- **Files:**
  - create `mentalvm/src/levels.rs`, `mentalvm/src/levels/tests.rs`, and `level.jsonl` and `step_class.jsonl` under each corpus model's `model/` folder in `mentalvm/tests/corpus/`;
  - change `mentalvm/src/lib.rs`, `mentalvm/src/load.rs`, `mentalvm/src/trace.rs`, `mentalvm/src/cli.rs`, `mentalvm/tests/corpus/bug/claim/search.snap` and every other corpus model's `search.snap`;
  - test `mentalvm/src/load/tests.rs`, `mentalvm/src/trace/tests.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`.
- **Interfaces:**
  - consumes Task 1's records and `move_changes`; Tasks 2–3's file forms.
  - produces `pub(crate) struct Ladder` in `levels.rs`, built by `load` into `Program.ladder`: the levels present, each class by ID, each port's activation classes, each move's nodes, closing node and changes, the support list.
  - produces `pub(crate) enum Tag { Class(Id), Open(BTreeSet<Id>), NotShown }` and `pub(crate) struct Tags { pub outcome: Option<Tag>, pub goal: Option<Tag>, pub activation: Option<Tag>, pub moves: BTreeSet<Id> }`, `None` for a level the model lacks.
  - produces `pub(crate) fn project(program: &Program, steps: &[Step]) -> Vec<Tags>`, one per step.
  - changes `trace::render(steps)` to `render(program: &Program, steps: &[Step]) -> String`; every caller migrated. Each line ends with two spaces and `[outcome …; goal …; activation …; move …]`, a class by its own slug, an open set joined by `|`, `not shown` when none fits, a level the model lacks left out.
- **Steps:**
  1. **Write the corpus level files by hand,** by stage 6's rules, for every corpus model.
  2. **Write the tests:**
     - `load/tests.rs` (F13), one case each: a class child that dangles; an upper reference (port, actor, var) that dangles; a move a path reaches that no class or support list names, each a `LoadError` naming `model/step_class.jsonl` or `model/level.jsonl`, the line, the field, and "run `mentalc build`"; and a move no path from its behavior's start reaches, in no class or support list, loads. `cli.rs`: `search_on_a_dangling_ladder_exits_2_naming_the_file_and_the_fix`.
     - `levels/tests.rs` (F14): `an_open_activation_is_tagged_with_the_classes_it_can_still_become` (Review Focus 2: closed only the claim, so its tag lists the classes that hold the claim and whose other moves close ahead of it); `a_step_on_shared_nodes_joins_the_move_that_closes_next`; `a_step_on_shared_nodes_is_tagged_with_both_when_the_trace_ends_first`; `an_activation_whose_moves_fit_no_class_is_not_shown`; `an_open_activation_in_a_loop_is_tagged_with_the_classes_holding_its_moves`; `an_activation_joins_the_goal_at_the_root_of_its_sender_chain`; `a_model_with_no_goal_level_tags_only_activations_and_moves`; `a_model_with_no_activation_level_tags_no_activation`; `a_goal_instance_reaches_its_outcome_at_the_commit_of_its_rest_state`; `a_goal_instance_takes_its_own_actor_s_goal_and_the_outcome_its_commit_writes`.
     - Run `cargo test -p mental-mentalvm levels load`. Expected: fails to compile on the missing `levels` module.
  3. **Write it:** `load` reads `model/level.jsonl` and `model/step_class.jsonl` (added to `FILES`), checks their references, builds `Ladder`; its check that each move is named uses the same reachability as stage 6: a move whose closing node a path from its behavior's start reaches must be in a class or the support list, and any other move loads; `project` as the spec's Design says (D21).
  4. **Update the snapshots:** `cargo insta test --accept -p mental-mentalvm`, then read the corpus diff: every line gained its tags, and nothing else changed.
  5. **Verify:** `cargo test -p mental-mentalvm && cargo clippy -p mental-mentalvm --all-targets --no-deps -- -D warnings`. Expected: all pass.
  6. **Commit** by the commit skill.

## Task 8: the run check and `replay --level`

`feat(mentalvm): Fold a replay to a level and check each step`

- **Files:**
  - change `mentalvm/src/levels.rs`, `mentalvm/src/cli.rs`, `mentalvm/src/replay.rs`, `docs/specification/12-mentalvm.md`;
  - test `mentalvm/src/levels/tests.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`.
- **Interfaces:**
  - consumes Task 7's `Ladder`, `project`, `Tags`.
  - produces `pub struct Breach { pub level: LevelKind, pub class: Id, pub change: Change }` and `pub(crate) fn run_check(program: &Program, step: &Step) -> Option<Breach>`: each of the step's commit changes, per row, must be in the changes of its move, of the port's activation classes holding that move, of its goal class (actor and port at the root of its `Sender` chain) and of the outcomes above that goal; the breach is the highest level that fails.
  - produces `pub(crate) fn fold(program: &Program, steps: &[Step], level: LevelKind) -> Result<String, LoadError>`: one line per instance at `level`, with its class name, instance, `deliveries: <n>` (the most activations one message started within it, copies counted, D2) and the transitions it made; under a breach, its lower instances down to the move with their trace causes.
  - produces `Command::Replay { run, level: Option<LevelKind> }`.
- **Steps:**
  1. **Write the tests:**
     - `run_check_checks_each_row_s_transition` (Review Focus 3).
     - `run_check_reports_the_highest_failing_level` and `run_check_passes_a_transition_its_classes_hold`.
     - `fold_counts_a_redelivered_message_twice` (F15).
     - `replay_level_prints_one_line_per_instance_with_its_name_and_counts` (F15, `cli.rs`), and `replay_level_the_model_lacks_exits_2_saying_to_rebuild` (F15).
     - `replay_level_of_a_witness_from_before_the_rebuild_folds_it` (Review Focus 4).
     - In `corpus.rs`, `the_claim_witness_fails_the_run_check_at_the_goal_level` (F16, fast): the claim witness with `--level goal` shows the client's goal, `deliveries: 2`, `DONE->RUNNING` (or `RUNNING->RUNNING`, `FAILED->RUNNING`), the two claim moves with the `read->overwrite` cause, exit 1.
     - Run `cargo test -p mental-mentalvm`. Expected: fails to compile on the missing `fold`.
  2. **Write it** with the signatures above; `replay` with `--level` exits 1 when a choice is not `matched` or the run check fails.
  3. **Update spec 12.6–12.7:** the tags, `replay --level` and its output.
  4. **Verify:** `cargo test -p mental-mentalvm && cargo clippy -p mental-mentalvm --all-targets --no-deps -- -D warnings`. Expected: all pass.
  5. **Commit** by the commit skill.

## Task 9: `mentalvm check`

`feat(mentalvm): Check the step map under sequential bounds`

- **Files:**
  - change `mentalvm/src/search.rs`, `mentalvm/src/levels.rs`, `mentalvm/src/cli.rs`, `mentalvm/src/lib.rs`, `docs/specification/12-mentalvm.md`;
  - test `mentalvm/src/search/tests.rs`, `mentalvm/src/levels/tests.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`.
- **Interfaces:**
  - consumes Task 8's `run_check`, `Breach` and `fold`.
  - produces `pub(crate) enum Mode { Search, Check }` and `pub(crate) fn walk(program: &Program, bounds: &Bounds, mode: Mode) -> Walk` in `search.rs`, with `Walk { report: Report, breach: Option<(Breach, Vec<Choice>)>, reached: BTreeSet<Id> }`; `explore` becomes `walk(…, Mode::Search).report`, unchanged for its callers. In `Mode::Check`, `offered` drops an `Env::Send` unless every goal is at rest (no live activation, no queued message, D22), and each fired step runs `run_check`; the first breach ends the walk.
  - produces `Bounds::sequential(max_depth: u32, max_configurations: u32) -> Bounds`: one send per actor kind (`requests 1`, `schedule_firings 1`, `commands 1`), `activations_per_port 1`, `duplicates 0`, `preemptions 0`, and the acceptance bounds' `turns` and `retries`.
  - produces `pub fn check(program: &Program, max_depth: u32, max_configurations: u32) -> CheckReport` in `levels.rs`, `pub struct CheckReport { pub bounds: Bounds, pub breach: Option<(Breach, Vec<Choice>)>, pub unreached: Vec<Id>, pub exceeded: Option<Cap> }`, exported from `mentalvm`.
  - produces `Command::Check { max_depth, max_configurations }`, with `search`'s defaults.
- **Steps:**
  1. **Write the tests:**
     - `search/tests.rs`: `check_mode_offers_no_send_while_a_goal_is_live` and `check_mode_offers_a_send_when_every_goal_is_at_rest`, and `search_mode_offers_the_send_while_a_goal_is_live` (F17, the rule both ways).
     - `levels/tests.rs`: `check_lists_the_classes_no_run_reached`.
     - `cli.rs`: `check_on_a_correct_model_exits_0_with_its_bounds_and_unreached_classes`; `check_on_a_class_missing_a_transition_exits_1_with_the_run_at_that_level` (a corpus copy with one change removed from a class); `check_reaching_a_hard_cap_says_bound_exceeded_and_exits_1`; `help_names_the_four_commands_and_search_s_bounds` replaces the three-command test.
     - `corpus.rs`: `each_correct_model_s_check_exits_0` (F17).
     - Run `cargo test -p mental-mentalvm`. Expected: fails to compile on the missing `Mode`.
  2. **Write it** with the signatures above. A class is reached when a step makes its outcome's transition, sends to its goal's port, or closes its move; activation classes need a whole path and are not listed (L7 covers them).
  3. **Update spec 12.7:** the `check` command, its bounds and its output.
  4. **Verify:** `cargo test -p mental-mentalvm && cargo clippy -p mental-mentalvm --all-targets --no-deps -- -D warnings`. Expected: all pass, the corpus search snapshots unchanged.
  5. **Commit** by the commit skill.

## Task 10: R7's acceptance

`test(mentalvm): Show the claim race at the goal level`

- **Files:**
  - change `docs/alpha/specification.md`, `docs/specification/14-version-one.md`, `CHANGELOG.md`;
  - test `mentalvm/tests/report_jobs.rs`.
- **Interfaces:** consumes Task 8's `replay --level` and Task 9's `check`, through the CLI.
- **Steps:**
  1. **Write the test** `r7_claim_race_shows_at_the_goal_level` (F16, slow): build report-jobs as `r6_search_finds_both_races` does, search, replay the claim witness with `--level goal`: the client's create-report goal, by its reference name, shows `deliveries: 2` and one of `DONE->RUNNING`, `RUNNING->RUNNING`, `FAILED->RUNNING`, and below it the two claim moves with `read->overwrite`; exit 1. Then `mentalvm check` exits 0.
  2. **Run it:** `cargo build --release --offline -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --test report_jobs`. Expected: all pass, `r6_*` included.
  3. **Update the docs:** R7's acceptance check and spec 14's row take F16's wording (the map check passes, and the witness fails the run check at the goal level, with its cause at the move level); `CHANGELOG.md` gets milestone 6's entry.
  4. **Commit** by the commit skill.

## Task 11: experiment L7

`test(mentalvm): Compare cut runs with static classes`

- **Files:**
  - change `mentalvm/src/search.rs`, `docs/findings.md`;
  - test `mentalvm/src/search/tests.rs`, `mentalvm/src/levels/tests.rs`.
- **Interfaces:** consumes Task 7's `project` and Task 9's `Bounds::sequential`. `search` declares `#[cfg(test)] pub(crate) mod tests;`, and V23's `enumerate` becomes `pub(crate)`, taking a visitor called with each finished path's steps instead of collecting violations; `assert_as_the_oracle` collects them through it.
- **Ruling:** the test sits in `mentalvm/src/levels/tests.rs`, not `mentalvm/tests/report_jobs.rs` as F18 says, because the enumerator is test code inside the crate. It reads `examples/report-jobs/model/`, which `r1_report_jobs_builds_to_its_reference` holds equal to the build, with `format.json` at 7 and empty diagnostics supplied by the test.
- **Steps:**
  1. **Write the test** `l7_static_classes_match_cut_runs` (F18; the duplicate under `RUN_SLOW_TESTS`): under `Bounds::sequential` plus one duplicate, every path's activation and goal instances, cut by their closed move sequences and their actor and port, fall in a static class; the test prints the static classes no path reaches. Run `cargo test -p mental-mentalvm search`. Expected: V23's property tests still pass through the visitor.
  2. **Run it:** `RUN_SLOW_TESTS=1 cargo test --release -p mental-mentalvm l7_`. Expected: pass, printing the unreached classes.
  3. **Record** the result in `docs/findings.md`: the bounds, the counts of paths and instances, that every instance fell in a static class (or which did not), and the unreached classes.
  4. **Verify:** `cargo test -p mental-mentalvm && cargo clippy -p mental-mentalvm --all-targets --no-deps -- -D warnings`. Expected: all pass.
  5. **Commit** by the commit skill.

## Rulings

- **Run check in the explorer:** an open activation is checked against every class of its port holding the move that closes at the step, a superset of the classes it can still become. A class's changes are its moves' union, so this never fails a correct map, and it needs no per-path history (D20).
- **Unreached classes:** `check` lists outcome, goal and move classes no run reached; activation classes need whole paths, which L7 walks.
- **`check`'s flags:** only the two hard caps; the sequential bounds are fixed by F17.
- **Outcome tags:** a step's outcome tag is the set of outcome classes its goal class sits under, until a commit writes one's rest state.
- **Component sources:** a unit's modules are its flows' and stored classes' modules; `call.jsonl` gives the group task its edges and is empty in report-jobs.
