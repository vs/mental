# Milestone 5: running the model: plan

Status: approved by the user on 2026-12-10, built by autopilot, in a worktree
Spec: specification.md · Research: research.md

Goal: `mentalc build` links and closes the model (stage 5), and a new tool, `mentalvm`, runs it. Search finds both of report-jobs' races, then only the lost update after the claim fix, then nothing after both fixes.

The approach follows the data:

- **Tasks 1–4** give the model format 6. Packs state delivery, a schedule's send gets a port, and stage 5 writes wires and actors.
- **Task 5** adds the `mentalvm` component and its load boundary.
- **Tasks 6–7** write the step function.
- **Tasks 8–11** build the strategies on top of it: search, replay, minimize, run files.
- **Task 12** adds the CLI and the corpus.
- **Task 13** is the report-jobs acceptance.

Each task depends on the one before it, except Tasks 2 and 3: both depend on Task 1, and not on each other.

## Global constraints

- **Model format:** version 6 (`FORMAT_VERSION = 6`). Every record kind round-trips through JSONL.
- **ID forms:**
  - a wire is `<required port>/wire:<entity>-<provided port slug>`, for example `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`;
  - an actor is `<system>/actor:client`, `:operator` or `:clock`.
- **Delivery:** `at-most-once` or `at-least-once`, and never guessed. Celery's task slot is `at-most-once`. `task_acks_late = True` with `means = "late-ack"` makes it `at-least-once`. A route's wire is `at-most-once`.
- **Crate graph:** `mentalvm` depends on `model` only and reads only files in the model format (`fixed-crate-graph`). File, clock, environment and stdio access stay in `mentalvm/src/cli.rs` and `mentalvm/src/main.rs`.
- **Exit codes** (as `mentalc`'s, G12):
  - 0: clean, or every replayed choice `matched`;
  - 1: a violation, `bound exceeded`, or a replay that is not all `matched`;
  - 2: an input or usage error.
- **Outcomes:** `model gap`, `deadlock`, `illegal write`, `zero-time cycle` and `bound exceeded`. A hard cap is never reported as clean.
- **Violations:** a violation is identified by (outcome, state variable, from, to, writing effect). Search writes one minimized witness per violation under `.mental/runs/` and never writes `diagnostics.jsonl`.
- **Acceptance bounds:** 1 request, 1 schedule firing, 0 commands, 2 activations of a port at once, 1 duplicate, 1 preemption, 1 turn, 1 retry. Every result states its bounds.
- **Choices:** `sched`, `env`, `data` and `pick`, named by full IDs. `enabled` returns them sorted and deduplicated, and the step prunes nothing (V3, V6).
- **Errors:** every error names the file, line and field, and says how to proceed (`fail-fast`). `expect` is used only for an invariant, with a message naming it.
- **Test names:** a test that covers R6 starts with `r6_`. Unit tests sit in a `tests.rs` beside their module. Every changed line and branch is covered (CI needs 100% diff coverage).
- **Dependencies:** no new crates. `mentalvm` uses `model`, `serde`, `serde_json`, `clap` and `anyhow`, plus `insta`, `insta-cmd`, `proptest` and `tempfile` for its tests. Each gets a line in `docs/alpha/dependencies.md` naming its use in `mentalvm`.

## Review Focus

1. **Stale witnesses.** A fresh search after a fix leaves no witness from the earlier search under `.mental/runs/`: users expect the files there to match the last search. Test: Task 12, `search_replaces_the_witnesses_of_the_last_search`.
2. **No built model.** Running `mentalvm` in a project with no `.mental/model/`, or in one of its subfolders, exits 2 and says `run mentalc build` in the project's root. Test: Task 12, `cli_without_a_model_says_to_build_first`.
3. **Witness file names.** A violation's identity holds `/` and `:`, but each witness must be one file directly under `.mental/runs/`, named the same way on every run. Test: Task 11, `witness_file_name_is_one_path_component`.
4. **Bounds too small to find anything.** `mentalvm search --preemptions 0` on report-jobs' claim corpus reports "none within these bounds" and prints the bounds it held, never a bare "clean". Test: Task 12, `search_with_no_preemption_prints_its_bounds`.
5. **Warnings in the build.** A model whose `diagnostics.jsonl` holds only warnings, as report-jobs' predictions are, loads. Only an error is refused. Test: Task 5, `load_accepts_a_model_whose_diagnostics_are_warnings`.

## Checkpoints

- After Task 4: format 6 (wire and actor records) and stage 5's output are what `mentalvm`'s load and every later task read.
- After Task 7: the step semantics (`initial`, `enabled`, `fire`, `Choice`, `Outcome`) are what search, replay, minimize and the CLI all build on.
- After Task 12: the CLI's file edge and the corpus are in place before the acceptance test drives them on report-jobs.

## Task 1: model format 6

`feat(model): Add wires and actors in format 6`

- **Files:**
  - change `model/src/record/mechanical.rs`, `model/src/record/pack.rs`, `model/src/record.rs`, `model/src/id.rs`, `model/src/jsonl.rs`;
  - change `docs/specification/07-model.md`, `docs/glossary.md`;
  - test `model/src/record/mechanical/tests.rs`, `model/src/id/tests.rs`, `model/tests/records.rs`, `model/tests/format.rs`.
- **Interfaces produced:**
  - `pub struct Wire { pub id: Id, pub from: Id, pub to: Id, #[serde(rename = "match")] pub matching: Match, pub delivery: Delivery, pub setting: Option<Id> }`. `setting` is left out when `None`.
  - `pub enum Match { Exact }`, written `exact`.
  - `pub enum Delivery { AtMostOnce, AtLeastOnce }`, written `at-most-once` and `at-least-once`.
  - `EntityKind::Actor { drives: BTreeSet<Id> }` (non-empty).
  - `Kind::Wire`, `Kind::Actor`.
  - `PortKind::Required.effects` may be empty, and is left out when it is.
  - `FORMAT_VERSION = 6`.
  - All of these are re-exported from `mental_model`.
- **Steps:**
  1. **Write the tests:**
     - `wire_round_trips` (unit): a wire with and without `setting` writes `{"id":…,"from":…,"to":…,"match":"exact","delivery":"at-least-once","setting":…}` and reads back.
     - `actor_drives_at_least_one_port` (unit): `{"actor":{"drives":[]}}` is rejected with the non-empty message.
     - `required_port_without_effects_round_trips` (unit).
     - `kind_of_wire_and_actor_ids`: `Id` parsing of the two wire and actor examples above gives `Kind::Wire` and `Kind::Actor`.
     - Extend `model/tests/records.rs`'s property round trip to `Wire` and the actor kind.
     - Extend `model/tests/format.rs`: the version is 6.
     - Run `cargo test -p mental-model`. Expected: fails to compile on the missing `Wire`, `Delivery` and `Kind::Wire`.
  2. **Add the types:** the types and variants above in `mechanical.rs`, `pack.rs` and `id.rs`. Drop `non_empty` from `PortKind::Required.effects`.
  3. **Update spec 7 and the glossary:**
     - spec 7: format 6, the wire and actor rows, `wire.jsonl` in the storage list, and the wire ID example (`…/wire:worker-generate-report`);
     - the glossary: *wire*, *actor*, *delivery*.
  4. **Verify:** run `cargo test -p mental-model && cargo clippy -p mental-model --all-targets --no-deps -- -D warnings`. Expected: all pass. Then `cargo check --workspace --all-targets`. Expected: pass, since extract builds `Slot` in code (`extract/src/pack.rs:507`) and nothing it builds changes here; `Slot::Task.delivery` comes with its reader in Task 2. Then `cargo test -p mental-mentalc`. Expected: pass; a snapshot that prints the format version is updated through `cargo insta review`.
  5. **Commit** by the commit skill.

## Task 2: packs state delivery, and extract finds each entry's

`feat(extract): Read each task's delivery from its pack`

- **Files:**
  - change `model/src/record/pack.rs`, `extract/src/pack.rs`, `extract/src/python.rs`, `extract/src/python/entries.rs`, `packs/python/celery.toml`;
  - change `docs/specification/06-packs.md`, `docs/resolution.md`;
  - test `extract/src/pack/tests.rs`, `extract/src/python/tests.rs`.
- **Interfaces:**
  - consumes Task 1's `Delivery`;
  - produces `Means::LateAck`, written `late-ack`, and `Slot::Task { …, delivery: Delivery }` (required), in `model/src/record/pack.rs`;
  - produces `Facts.deliveries: BTreeMap<Id, (Delivery, Option<Id>)>`: per task entry ID, its wire's delivery and the `setting` fact that decided it.
- **Steps:**
  1. **Write the tests:**
     - `task_slot_without_delivery_fails` (pack unit): a declaration whose `[[slot]] entry = "task"` lacks `delivery` fails, naming the declaration's path and the key `delivery`.
     - `late_ack_means_is_read` (pack unit): `means = "late-ack"` on a setting reads to `Means::LateAck`. An unknown `means` still fails as today.
     - `delivery_of_a_task_entry` (python unit), one case per branch:
       - slot `at-most-once` and no late-ack setting → `(AtMostOnce, None)`;
       - a late-ack setting whose value is `True` → `(AtLeastOnce, Some(setting))`;
       - value `False` → `(AtMostOnce, Some(setting))`;
       - a late-ack setting of another package → `(AtMostOnce, None)`.
     - Run `cargo test -p mental-extract pack python`. Expected: fails on the missing field and map.
  2. **Read the declaration:** add the two model variants above. In `extract/src/pack.rs`, `delivery` is required on a task slot, and `"late-ack"` is a `means`.
  3. **Update the Celery pack:** in `packs/python/celery.toml`, the task slot gets `delivery = "at-most-once"`, and `task_acks_late` gets `means = "late-ack"`.
  4. **Fill `Facts.deliveries`:** in `extract/src/python.rs`, where `Guards` is filled from `rules`, add an entry for each task entry. A setting decides an entry when its rule is in the same pack as the entry's slot. Its value, as the code writes it, is `True` or `False`.
  5. **Update the docs:** spec 6 (packs) documents `delivery` and `late-ack`. `docs/resolution.md` changes only if it lists slot keys.
  6. **Verify:** run `cargo test -p mental-extract && cargo clippy -p mental-extract --all-targets --no-deps -- -D warnings`. Expected: pass. Then `cargo test -p mental-mentalc`. Expected: pass; the pack digests in snapshots may change, and are updated by regenerating, never by hand.
  7. **Commit.**

## Task 3: a schedule's send leaves through a required port

`feat(extract): Give a schedule's send a required port`

- **Files:**
  - change `extract/src/mechanical/entities.rs`, `examples/report-jobs/model/port.jsonl`;
  - change `docs/specification/08-mechanical-model.md`;
  - test `extract/src/mechanical/entities/tests.rs`, `mentalc/tests/report_jobs.rs`.
- **Interfaces:**
  - consumes Task 1's empty `effects`;
  - produces, for each schedule entry whose behavior has a `send` node standing for `Starts(entry)`, a required port `<service>/port:<slug of the started entry>` with `on: entry(<entry>)` and no effects.
- **Steps:**
  1. **Write `schedule_send_gets_a_required_port`** (unit): a schedule entry starting a task entry gives its service exactly that port, with `effects` empty. Run `cargo test -p mental-extract entities`. Expected: fails, no such port.
  2. **Add the port:** in `ports()`, after the effects loop, add the ports of the schedules' `Starts` nodes (`extract/src/mechanical/entities.rs:191-247`).
  3. **Update the reference:**
     - Add `reports/scheduler/port:entry-task-app-tasks-requeue-stuck` to `examples/report-jobs/model/port.jsonl`, written by a build with `RUN_SLOW_TESTS=1`, then checked by eye against F2.
     - Update the ports count in `r1_report_jobs_builds_to_its_reference`'s snapshot: 15 → 16.
  4. **Update spec 8:** a schedule's send has a required port.
  5. **Verify:** run `cargo test -p mental-extract` and `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs r1_`. Expected: pass.
  6. **Commit.**

## Task 4: stage 5 links and closes

`feat(mentalc): Link ports and close the model in stage 5`

- **Files:**
  - create `mentalc/src/stage5.rs`, `mentalc/src/stage5/tests.rs`, `examples/report-jobs/model/wire.jsonl`;
  - change `mentalc/src/lib.rs`, `mentalc/src/build.rs`, `mentalc/src/cli.rs`, `examples/report-jobs/model/entity.jsonl`;
  - change `docs/specification/10-link-load-close.md`, `docs/specification/07-model.md`;
  - test `mentalc/src/build/tests.rs`, `mentalc/tests/cli.rs`, `mentalc/tests/report_jobs.rs`.
- **Interfaces:**
  - consumes Task 1's `Wire`, `EntityKind::Actor` and `Kind::Actor`; Task 2's `Facts.deliveries`; Task 3's schedule ports.
  - produces `pub(crate) struct Linked { pub(crate) wires: Vec<Wire>, pub(crate) actors: Vec<Entity> }` and `pub(crate) fn link_and_close(system: &Id, derived: &Mechanical, deliveries: &BTreeMap<Id, (Delivery, Option<Id>)>) -> Linked`.
  - `Built` gains `linked: Option<Linked>`. `model/wire.jsonl` is written, and `entity.jsonl` holds the stage 3 entities and the actors, sorted.
  - Stage 4 still receives `StageThree.derived` without the actors.
  - The summary line adds `, wires N, actors N` after `moves N`.
- **Steps:**
  1. **Write the unit tests** in `stage5/tests.rs`:
     - `links_each_entry_port_to_its_provided_port`: ID, `from`, `to`, `exact`.
     - `wire_takes_the_delivery_and_setting_of_its_entry`.
     - `route_wire_is_at_most_once`.
     - `actors_drive_routes_commands_and_schedules`: client → routes, operator → commands, clock → schedules.
     - `port_reached_by_a_wire_has_no_actor`.
     - `missing_provided_port_panics_naming_the_invariant`: `#[should_panic(expected = "stage 3 gives every entry a provided port")]`.
  2. **Write `r6_report_jobs_links_and_closes`** (slow, in `mentalc/tests/report_jobs.rs`):
     - `wire.jsonl` equals the reference: 4 wires, all `exact`, `at-least-once` and naming `reports/unit:reports/setting:celery-task-acks-late`, `to` as F1 lists;
     - `entity.jsonl` holds `reports/actor:client` driving the two routes, `reports/actor:operator` driving `retry`, and `reports/actor:clock` driving `reports/scheduler/port:requeue-stuck`.
     - Add `wire.jsonl` and `entity.jsonl` to the reference list of `r1_report_jobs_builds_to_its_reference`.
     - Run `cargo test -p mental-mentalc stage5`. Expected: fails, no module.
  3. **Write `link_and_close`** in `mentalc/src/stage5.rs`, and call it in `build::build` right after `stage_three` when stage 3 ran. Write its records with stage 3's files, and again in `Built::finish`, so the named entities and the actors land in one `entity.jsonl`.
  4. **Write the reference files** `examples/report-jobs/model/wire.jsonl` and the actors' lines in `entity.jsonl`, from a slow build, checked by eye against F1 and F4.
  5. **Update the snapshots:** `mentalc/tests/cli.rs` snapshots take the new summary words, through `cargo insta` review, never edited by hand.
  6. **Update the docs:**
     - spec 10: link as built, no stubs, no assumptions; close's actors; a missing provided port is an invariant;
     - spec 10.2: the run's binding stays empty, and config conditions are `data` choices;
     - spec 7: the stage table row.
  7. **Verify:** run `cargo test -p mental-mentalc && cargo clippy -p mental-mentalc --all-targets --no-deps -- -D warnings`, then `RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`. Expected: pass. Then run CLAUDE.md's mentalc `run` command. Expected: the summary line ends with `wires 4, actors 3`.
  8. **Commit.**

## Task 5: the `mentalvm` component and its load boundary

`feat(mentalvm): Add mentalvm and load the model`

- **Files:**
  - create `mentalvm/Cargo.toml`, `mentalvm/src/lib.rs`, `mentalvm/src/load.rs`, `mentalvm/src/load/tests.rs`, `mentalvm/src/main.rs`;
  - change `Cargo.toml`, `CLAUDE.md`, `CONTRIBUTING.md`, `mise.toml`, `.github/workflows/ci.yml`, `docs/alpha/principles.toml`, `docs/alpha/dependencies.md`, `docs/guidelines/mentalvm.md`.
- **Interfaces:**
  - `pub struct ModelFiles(pub BTreeMap<String, String>)`: path under `model/` → text, plus `diagnostics.jsonl`.
  - `pub fn load(files: &ModelFiles) -> Result<Program, LoadError>`.
  - `pub const FILES: &[&str]`: every file load reads, which includes `format.json`, `wire.jsonl`, `behavior.jsonl`, `effect.jsonl`, `machine.jsonl` and `setting.jsonl`.
  - `pub struct LoadError { pub file: String, pub line: Option<usize>, pub field: Option<String>, pub problem: String, pub fix: String }` with `Display`.
  - `Program`: the typed, checked model the step reads. It holds each provided port's behavior (nodes and edges with effects resolved), the wires by required port, the actors, each state variable's legal `(from, to)` set, the stores and their tracked fields, and each predicate's decision rule (evaluate, `env` or `data`). Its fields are `pub(crate)`.
- **Steps:**
  1. **Spike** (unverified: what `/alpha:update add component mentalvm` writes). Run it, with the component `mentalvm`, path `mentalvm`, kind `cli`, stack `rust`, traits `nontrivial_logic`. Record which files it changes. It is expected to add the CLAUDE.md commands, the `mise.toml` task, CI, CONTRIBUTING's Components and Testing rows, and the principles' components. Then set `fixed-crate-graph` and `semantics-stay-in-the-step` to name `mentalvm`, and make `semantics-stay-in-the-step` active. Where it differs, write a Ruling and follow what it wrote.
  2. **Write the load tests** in `load/tests.rs`, one per refusal:
     - a missing file of `FILES`;
     - a truncated JSONL line (line number named);
     - format 5;
     - a dangling reference (a wire `to` a missing port);
     - a node kind it cannot run, if any remains after Tasks 6–7 (`Clock` and `Random` become `data` choices, so none is expected; the test then covers a node whose effect is missing);
     - an isolation setting of `serializable`;
     - a `diagnostics.jsonl` with an error.

     Each test checks `file`, `line`, `field`, and a `fix` saying `run mentalc build`, or for build errors to fix them first.

     Also write:
     - `load_accepts_a_model_whose_diagnostics_are_warnings` (Review Focus 5);
     - a proptest: random bytes in any file never panic and give `Err`.

     Run `cargo test -p mental-mentalvm`. Expected: fails, no `load`.
  3. **Write `load`:** read each file with `mental_model::jsonl::read`, then resolve references into `Program`. No I/O.
  4. **Write `main.rs` as a stub:** clap with the three subcommands' names and `--help` only. Its commands come in Task 12. The `[[bin]]` is named `mentalvm`, and the lib is `mentalvm`.
  5. **Update the guideline:** `docs/guidelines/mentalvm.md`'s module layout becomes the one in the spec's Design (`load`, `step`, `search`, `replay`, `minimize`, `run`, `trace`, `cli`, `main`), with the reason.
  6. **Verify:** run `mise run check:component:mentalvm`. Expected: pass.
  7. **Commit.** The `/alpha:update` changes go in their own `chore` commit, before this one.

## Task 6: the step function without locks

`feat(mentalvm): Step activations, messages and writes`

- **Files:**
  - create `mentalvm/src/step.rs`, `mentalvm/src/step/tests.rs`, `mentalvm/src/trace.rs`;
  - change `mentalvm/src/lib.rs`.
- **Interfaces:**
  - consumes Task 5's `Program`;
  - produces:
    - `pub struct Config` (V2 derives; stores, activations, channels, actors' sends left, budgets used, last-run activation);
    - `pub enum Choice { Sched(Sched), Env(Env), Data { node: Id, activation: ActivationId, turn: u32, value: Written } }`, named by IDs (V5); Task 7 adds `Pick`;
    - `pub fn initial(program: &Program) -> Config`;
    - `pub fn enabled(program: &Program, config: &Config) -> Vec<Choice>`, sorted and deduplicated;
    - `pub fn fire(program: &Program, config: &Config, choice: &Choice) -> Fired`;
    - `pub enum Fired { Next(Config, Step), End(Outcome, Step) }`;
    - `pub enum Outcome { ModelGap { .. }, Deadlock { .. }, IllegalWrite { var: Id, from: TransitionFrom, to: Option<Written>, by: Id }, ZeroTimeCycle, BoundExceeded { cap: Cap }, Normal }`;
    - `pub fn is_preemption(config: &Config, choice: &Choice) -> bool`;
    - `pub fn render(steps: &[Step]) -> String`, one step per line.
  - `ActivationId` is (port, message), a message is (sending activation, send node, occurrence), and a row is its creating step. All are serializable and `Ord`.
- **Steps:**
  1. **Write a test builder** in `step/tests.rs` that makes a tiny `Program` per scenario. Write one test per rule, each with an inline trace snapshot:
     - a read;
     - a write;
     - a flush that checks against the machine and commits (legal, and illegal → `IllegalWrite` with its identity);
     - a rollback on an exception that ends the activation;
     - an acknowledgement at the end;
     - a redelivery `env` choice while held on an at-least-once wire, and none on at-most-once;
     - a send through a wire, queued then delivered;
     - a message no case handles → `ModelGap`;
     - an outside call waiting for its `env` answer (return and each `raises`);
     - a state-variable compare evaluated, not chosen;
     - a `data` predicate kept for the activation and per turn;
     - a write of several values as a `data` choice;
     - a loop that writes turning once per held row.
  2. **Write `preemption_is_counted_as_spec_says`**: a switch while the current activation can step counts; a switch at a wait or an end does not.
  3. **Write the properties:**
     - `fire` never panics;
     - every element of `enabled` fires (V3, V24);
     - `enabled` is sorted (V6).

     Run `cargo test -p mental-mentalvm step`. Expected: fails, no `step`.
  4. **Write `step.rs` and `trace.rs`** by the spec's Design (Configuration, Predicates, Choices, Schedule points, Preemption).
  5. **Verify:** run `cargo test -p mental-mentalvm && cargo clippy -p mental-mentalvm --all-targets --no-deps -- -D warnings`. Expected: pass.
  6. **Commit.**

## Task 7: locks

`feat(mentalvm): Step row locks and their waits`

- **Files:** change `mentalvm/src/step.rs`; test `mentalvm/src/step/tests.rs`.
- **Interfaces:** consumes Task 6's types; adds the lock table to `Config`, and `Choice::Pick { row: RowId, activation: ActivationId }`.
- **Steps:**
  1. **Write the tests**, each with a trace snapshot:
     - a locked read waiting for another activation's lock;
     - a flush waiting for a row another activation has locked;
     - a flush and an activation's end releasing every lock;
     - a locked query re-checking its filter on grant and dropping a row that no longer matches;
     - a `pick` among two waiters;
     - a lock cycle → `Deadlock`;
     - the invariants asserted: a release by a non-holder panics with its invariant's message.

     Run the tests. Expected: they fail.
  2. **Write the lock rules** by the spec's Locks and Transactions.
  3. **Verify:** as Task 6.
  4. **Commit.**

## Task 8: search

`feat(mentalvm): Search every ordering within bounds`

- **Files:** create `mentalvm/src/search.rs`, `mentalvm/src/search/tests.rs`; change `mentalvm/src/lib.rs`.
- **Interfaces:**
  - consumes Tasks 6–7;
  - produces:
    - `pub struct Bounds { requests: u32, schedule_firings: u32, commands: u32, activations_per_port: u32, duplicates: u32, preemptions: u32, turns: u32, retries: u32, max_depth: u32, max_configurations: u64 }`, with `Bounds::acceptance()` holding the acceptance bounds, a depth cap of 10 000 and a configuration cap of 1 000 000;
    - `pub fn explore(program: &Program, bounds: &Bounds) -> Report`;
    - `pub struct Report { pub bounds: Bounds, pub violations: Vec<(Violation, Vec<Choice>)>, pub counts: Counts, pub exceeded: Option<Cap> }`;
    - `pub struct Violation { outcome kind, var, from, to, by }`, `Ord`;
    - `pub struct Counts { configurations: u64, transitions: u64, max_depth: u32 }`.
- **Steps:**
  1. **Write the tests:**
     - `budgets_in_the_key_keep_a_violation`: a model where pruning without budgets would miss a violation.
     - `zero_time_cycle_on_the_current_path`.
     - `search_bound_offers_only_the_loops_exit_at_the_turn_bound`.
     - The caps at, just below and just above their values: at or below, the search finishes; above, `exceeded` is set, the cap is named and the flag `--max-depth` or `--max-configurations` is given.
     - `non_preempting_choice_is_tried_first`.
     - The differential proptest: a naive recursive enumerator over `enabled` and `fire` (no visited set) reaches the same violation set on tiny generated programs (V23).
     - Pinned counts for 3 named tiny programs (V24).

     Run the tests. Expected: they fail.
  2. **Write `explore`:** DFS over cloned configurations. The visited key is a `BTreeSet` of (configuration, budgets used, last-run activation). A revisit on the current path is a zero-time cycle.
  3. **Verify, commit.**

## Task 9: replay and the concrete run

`feat(mentalvm): Replay a schedule with a verdict per choice`

- **Files:** create `mentalvm/src/replay.rs`, `mentalvm/src/replay/tests.rs`; change `mentalvm/src/lib.rs`.
- **Interfaces:**
  - `pub enum Verdict { Matched, Infeasible, Diverged }`;
  - `pub(crate) struct Replayed { verdicts: Vec<Verdict>, outcome: Option<Outcome>, steps: Vec<Step> }`, crate-private as no other crate uses it (`fixed-crate-graph`);
  - `pub(crate) fn replay(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed`: it fires each stored choice the configuration enables and skips the others, within the hard caps of `bounds`;
  - `pub(crate) fn run(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed`: it follows `schedule` as `replay` does, then the first choice `bounds` offer each time, the non-preempting one first, within the caps;
  - V21's check is `pub fn reproduce(program, schedule, bounds, violation) -> Result<(), MinimizeError>` in `minimize.rs` (Task 10), used by the minimizer and the corpus test, in place of a test-only `assert_witness`.
- **Steps:**
  1. **Write one test per verdict:**
     - `matched`, on the model the schedule came from;
     - `infeasible`, where a stored choice is not enabled (the claim witness against a locked claim);
     - `diverged`, where the kind or position no longer lines up, or the run ends early or late.

     Run them. Expected: they fail.
  2. **Write `replay` and `run`.**
  3. **Verify, commit.**

## Task 10: the minimizer

`feat(mentalvm): Minimize a witness to the choices it needs`

- **Files:** create `mentalvm/src/minimize.rs`, `mentalvm/src/minimize/tests.rs`; change `mentalvm/src/lib.rs`, `mentalvm/src/search.rs`.
- **Interfaces:**
  - `pub(crate) fn minimize(program: &Program, schedule: &[Choice], violation: &Violation, bounds: &Bounds) -> Result<Vec<Choice>, MinimizeError>`. It deletes one choice at a time, skips a stored choice the bounds do not offer and fills the run with the first offered choice, the non-preempting one first, and keeps a deletion while the run ends in the same whole `Violation`.
  - Its cap on rounds is `bounds.max_rounds` (100 at the acceptance bounds, flag `--max-rounds`), which ends in `Cap::Minimize`.
  - `MinimizeError::NotReproduced` is an internal error.
  - `explore` minimizes each witness and replays it before adding it to `Report`.
- **Steps:**
  1. **Write the properties:** for every violation `explore` finds on generated programs, the minimized schedule:
     - ends in the same violation;
     - is no longer than the input;
     - is a fixpoint.

     Write `witness_cannot_shrink_into_another_violation`, and the round cap at, just below and just above its value. Run them. Expected: they fail.
  2. **Write `minimize`**, and update V14 in `docs/guidelines/mentalvm.md`: the whole identity is kept.
  3. **Verify, commit.**

## Task 11: run files

`feat(mentalvm): Write and read run files`

- **Files:** create `mentalvm/src/run.rs`, `mentalvm/src/run/tests.rs`, `mentalvm/tests/determinism.rs`; change `mentalvm/src/lib.rs`.
- **Interfaces:**
  - `pub struct RunFile { model: String /* hash of the model's files */, bounds: Bounds, binding: BTreeMap<Id, Written> /* empty */, schedule: Vec<Choice>, result: RunResult }`, with `deny_unknown_fields`;
  - `pub fn model_hash(files: &ModelFiles) -> String`, a stable hash over `FILES` in order. No new crate: an FNV-1a 64-bit in hex, a few lines. shortcut: not cryptographic; switch to blake3 if run files are shared between machines;
  - `pub fn to_json(run: &RunFile) -> String` and `pub fn from_json(text: &str) -> Result<RunFile, RunFileError>`;
  - `pub fn witness_file_name(violation: &Violation) -> String`: one path component, made of slugs of the identity's parts, joined by `--`, plus `.json`.
- **Steps:**
  1. **Write the tests:**
     - the property round trip, byte for byte;
     - random bytes and mutated valid files → `Err` and never a panic;
     - `witness_file_name_is_one_path_component` (Review Focus 3);
     - `determinism.rs`: `explore` twice on each corpus model gives byte-identical run files. This test runs once Task 12's corpus exists, so write it with a tiny in-test model now.

     Run them. Expected: they fail.
  2. **Write `run.rs`.** No file writes here: the CLI writes, in Task 12.
  3. **Verify, commit.**

## Task 12: the CLI and the corpus

`feat(mentalvm): Run, search and replay from the command line`

- **Files:**
  - create `mentalvm/src/cli.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`, and `mentalvm/tests/corpus/bug/{claim,deadlock,model-gap,zero-time-cycle,bound-exceeded}/` and `mentalvm/tests/corpus/correct/claim-locked/`, each holding `model/` (the files of `FILES`), `bounds.json` and the snapshot;
  - change `mentalvm/src/main.rs`, `CLAUDE.md` (mentalvm's `run` row), `CONTRIBUTING.md` (Exceptions rows for `mentalvm/src/main.rs`: `clippy::print_stderr` and `clippy::exit`; for `mentalvm/src/cli.rs`: `clippy::print_stdout`, as `mentalc`'s), `docs/specification/12-mentalvm.md`, `docs/guidelines/mentalvm.md`, `README.md`.
- **Interfaces:**
  - consumes Tasks 5–11;
  - produces `mentalvm run [<run.json>]`, `mentalvm search [--requests N --schedule-firings N --commands N --activations-per-port N --duplicates N --preemptions N --turns N --retries N --max-depth N --max-configurations N --max-rounds N]` and `mentalvm replay <run.json>`;
  - each is run in the project's root and reads `.mental/model/`;
  - search writes witnesses to `.mental/runs/<witness_file_name>`, through a temporary file and a rename: it removes a temporary file a killed search left, writes its own witnesses, then removes the last search's witnesses it did not write again, regular files only.
- **Steps:**
  1. **Write the CLI tests** in `mentalvm/tests/cli.rs` (insta-cmd snapshots of exit code, stdout and stderr), one per F6 refusal, run through the binary:
     - `cli_without_a_model_says_to_build_first` (Review Focus 2);
     - `search_replaces_the_witnesses_of_the_last_search` (Review Focus 1);
     - `search_with_no_preemption_prints_its_bounds` (Review Focus 4);
     - a failed write of a witness (a read-only `.mental/runs/`): exit 2, no half-written file;
     - `replay` exits 0 when all choices are `matched` and 1 otherwise;
     - a bad flag value exits 2.
  2. **Write the corpus**, by hand, cut from report-jobs' built model for `claim`. `corpus.rs` checks:
     - each bug model reports its outcome, minimized witness and counts as snapshotted;
     - each correct model reports "none within these bounds" with its bounds;
     - every witness round-trips through its run file to all `matched` (V22);
     - `reproduce` holds for each (V21).
     - `bug/claim` finds the race, and `correct/claim-locked` finds nothing (F14).

     Then extend `determinism.rs` to the corpus. Run them. Expected: they fail.
  3. **Write `cli.rs`**: argument parsing with clap, reading `.mental/model/` into `ModelFiles`, writing `.mental/runs/`, rendering and exit codes. `main.rs` stays thin (G12).
  4. **Update the docs:**
     - spec 12: the commands, the choice table with `pick` for locks, the outside-call rule, the outcome list, the trace's causes;
     - guidelines V9 (the last-run activation in the key), V10 (preemption made precise), V16 and V25 (they wait for a viewer), V22 (row-lock fix, `infeasible`);
     - the README: a `mentalvm` section;
     - CLAUDE.md's `run` row for mentalvm: `cd ../examples/report-jobs && cargo run -p mental-mentalvm -- search`. It needs `.mental/model/`, which mentalc's `run` row writes first; whether the row should build too waits for the owner.
  5. **Verify:** run `mise run check:component:mentalvm`. Expected: pass. Then the `run` row on report-jobs, after building it with Task 4's command. Expected: exit 1 with the claim race and the lost update listed.
  6. **Commit.**

## Task 13: report-jobs acceptance

`test(mentalvm): R6 search finds both races, then none after the fixes`

- **Files:**
  - create `mentalvm/tests/report_jobs.rs`, `mentalvm/tests/data/report-jobs-fixed-answers.jsonl`;
  - change `docs/specification/14-version-one.md`, `docs/alpha/specification.md` (R6's check, as F13 says), `CHANGELOG.md`, `docs/specification/07-model.md` (format 6 note, if not done in Task 1).
- **Interfaces:**
  - consumes the `mentalc` binary by path, never as a dependency, so the crate graph keeps `mentalvm` apart from `mentalc` (`fixed-crate-graph`): the test runs the `mentalc` beside `CARGO_BIN_EXE_mentalvm` in `target/<profile>/`, and fails with "run `cargo build -p mental-mentalc` first" (with `--release` in a release build) if it is missing. This is my call: a dev-dependency would add an edge the principle forbids;
  - consumes `mentalvm`'s CLI from Task 12.
- **Steps:**
  1. **Write the hand-written answers.**
     - Facts: the claim-only copy builds with `answers.jsonl` as it is; with both fixes, stage 4 misses the name of `…/pred:app-tasks-generate-report-condition-current-status-reportstatus-running` and a vocabulary whose quote of the requeue query stands (verified: spike builds of `/tmp/m5spike.*` on 2026-12-10).
     - Build the both-fixed copy with `--llm replay=answers.jsonl` merged with the fixture: a fixture line replaces the copy's line of the same role and subject, as replay refuses two answers to one task. Add each line the miss names, or that a failed check names, written as the answer it asks for. Repeat until the build exits 0.
  2. **Write the tests,** under `RUN_SLOW_TESTS`, in release, taking turns on one lock (one search holds about 10 GB), with the helpers copied from `mentalc/tests/report_jobs.rs` (`report_jobs`, `change`):
     - `r6_search_finds_both_races`: the exact violation set snapshotted. It holds the claim effect `…-status-0`'s writes, among them RUNNING→RUNNING with exactly one preemption in its witness, and the lost update: illegal writes by `…-status-1`, `…-status-2` or requeue's write, from any state (8 violations; provisional until the owner agrees to that scope).
     - `r6_claim_fix_leaves_only_the_lost_update`: every claim witness replays to `infeasible` at the second activation's read, and a fresh search reports only lost-update violations.
     - `r6_both_fixes_are_clean`: "none within these bounds", the bounds printed, exit 0.
     - The fixes, applied with `change`:
       - claim: `s.get(Report, report_id)` → `s.get(Report, report_id, with_for_update=True)`;
       - requeue: `Report.updated_at < cutoff).all()` → `Report.updated_at < cutoff).with_for_update().all()`;
       - worker: after `page += 1\n\n`, insert `current = s.get(Report, report_id, with_for_update=True, populate_existing=True)` and `if current is None or current.status != ReportStatus.RUNNING: return`. Without `current is None`, the checker types `current` as `Report | None`, the status test is a free choice, and search still finds 7 lost updates (provisional until the owner agrees).
  3. **Run** `cargo build --release -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test --release -p mental-mentalvm --test report_jobs`. Each search also must not print `bound exceeded` or `witness not minimal`. Expected: pass. If the violation set differs from F13's, stop and record what search found, with each witness's trace: it is either a bug in the step or a spec gap, and a Ruling says which.
  4. **Update the docs:**
     - spec 14: milestone 5 done as built;
     - R6's acceptance check: fix one race, then both;
     - the changelog: stage 5, format 6, `mentalvm`.
  5. **Verify:** run `mise run check`. Expected: pass. Then `python3 .claude/alpha/hooks/stop_checks.py tests`. Expected: pass.
  6. **Commit.**

## Rework 1

The owner's answer to Q1 (2026-12-10): install cargo-insta once, pin it in `mise.toml`, record its reason in `docs/alpha/dependencies.md`, and update every snapshot with `cargo insta accept` or `cargo insta test --accept` from here on; an inline snapshot's literal is never edited by hand. It runs before Task 1, which then resumes from its saved work.

## Task R1: pin cargo-insta

`chore: Pin cargo-insta for snapshot reviews`

- **Files:** change `mise.toml`, `docs/alpha/dependencies.md`.
- **Interfaces:** produces the `cargo insta` command every later task uses to accept snapshots.
- **Steps:**
  1. **Install** (done by the orchestrator on 2026-12-10): `cargo install cargo-insta@1.49.0 --locked`, the version of the workspace's `insta` in `Cargo.lock`.
  2. **Pin** it in `mise.toml`'s `[tools]`, as the other tools are pinned, at `1.49.0`.
  3. **Log** it in `docs/alpha/dependencies.md`: cargo-insta, for model and mentalc (dev), accepts insta's pending snapshots, inline ones included, after review; the version follows `insta`.
  4. **Verify:** `cargo insta --version` prints `cargo-insta 1.49.0`; `mise run check:typos`, `mise run check:markdown`. Expected: pass.
  5. **Commit.**
