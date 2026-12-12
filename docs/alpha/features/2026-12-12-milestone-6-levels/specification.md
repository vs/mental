# Milestone 6: levels

Date: 2026-12-12
Status: approved by the user on 2026-12-12
Serves: R7 in docs/alpha/specification.md, with its acceptance check reworded as F16 says (owner's call, 2026-12-12); keeps R1, R3 to R6 and R9
Research: research.md · Plan: plan.md

## Why

After milestone 5, `mentalvm search` finds the duplicate claim and prints a 19-step witness. Every step is a node of one function, so the witness shows what the code did, but not what went wrong for the person who asked for the report. Milestone 6 builds levels: step classes cut from the model at the outcome, goal, activation and move levels, a step map between them, and LLM names and charters. With them, `mentalvm replay --level goal` shows the race as the client's request whose task was delivered twice, and its cause at the move level as two claims of the same report, one overwriting the other's read. The group task also names the code's components, which milestone 7's debugger will show.

## Requirements

The model and `mentalc`:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | The model format is version 7, with the record kinds `level` and `step_class` and the entity kind `component` | Given every record kind, then it round-trips through canonical JSONL; given a build, then `model/format.json` says 7 | `model/tests/props.rs` (property-based round trip); `model/tests/format.rs` (snapshot) |
| F2 | Stage 6 derives a fixed ladder of four levels from the model: outcome, goal, activation, move | Given report-jobs, when `mentalc build` runs, then `level.jsonl` and `step_class.jsonl` equal the reference's, and every goal, outcome and activation class lists its `children` | `mentalc/tests/report_jobs.rs::r7_report_jobs_builds_its_levels` (acceptance, slow); `mentalc/src/stage6/tests.rs` (unit) |
| F3 | An activation class is a port and the sequence of move classes along one path of its behavior; a move repeated by a loop counts once | Given a behavior whose paths close the moves `a`, `a b` and none, then three classes; given a loop around `a`, then `a` once; given `generate_report`'s 12 summary cases, then fewer classes, one per move sequence | `mentalc/src/stage6/tests.rs` (unit, each branch) |
| F4 | A port with more than 64 activation classes fails the build | Given a port with 63, 64 and 65 classes, then the first two build and the third reports the error `levels-too-many-classes` naming the port and that it has at least 65, found without walking every path, and says to split the function or raise the issue | `mentalc/src/stage6/tests.rs` (unit, at, below and above the cap) |
| F5 | A goal class is an actor and a port it drives; it holds every activation class reachable from that port through wires, and its `changes` are the upper-state transitions those activations may make | Given report-jobs, then four goal classes: the client's `create-report` and `get-report`, the operator's `retry` and the clock's `requeue-stuck`; `create-report` holds the `create-report` and `generate-report` activation classes and its changes are `none→PENDING`, `PENDING→RUNNING`, `RUNNING→DONE`, `RUNNING→FAILED`, `RUNNING→PENDING`; `get-report` has no changes | `mentalc/src/stage6/tests.rs` (unit); `mentalc/tests/report_jobs.rs::r7_report_jobs_builds_its_levels` |
| F6 | An outcome class is a subject state variable and one of its rest states: a state other than `none` that it leaves only through an actor's request; its children are the goal classes whose changes reach it | Given report-jobs, then two outcome classes, `DONE` and `FAILED`; given a machine where a worker leaves a state, then that state is not a rest state; given two machines, then outcome classes for each, and a goal that changes both sits under both | `mentalc/src/stage6/tests.rs` (unit, each branch) |
| F7 | A move outside the cone of influence of every outcome's subject is support, listed on its level | Given a fixture whose move writes a variable no outcome's subject depends on, then the move level lists it as support and no activation class holds it; given report-jobs, then none | `mentalc/src/stage6/tests.rs` (unit) |
| F8 | A project with no subject builds only the activation and move levels, and says why | Given a project with no store that has a lifecycle machine, then the build succeeds with the warning `levels-no-subject`, which says goals and outcomes need a status field with an enum | `mentalc/src/stage6/tests.rs` (unit); `mentalc/tests/cli.rs` (integration) |
| F9 | The `step` task names each goal, outcome and activation class with a verb-first name and a "so that" sentence; moves keep their names | Given report-jobs with the replay backend, then every such class has a name and a "so that" sentence; a name that says a guarded phrase outside its children's footprints, or a barrier word at the goal or outcome level, goes back as a repair; after 3 repairs, the error `step-unchecked` | `mentalc/src/stage4/tests.rs` (unit, each check both ways); `mentalc/tests/report_jobs.rs::f11_*` (updated) |
| F10 | The `charter` task writes each level's readers and question | Given report-jobs, then each level record holds both; after 3 failed repairs, the error `charter-unchecked` | `mentalc/src/stage4/tests.rs` (unit) |
| F11 | The `group` task merges the default one-module-per-box split into named components; every module holding a behavior's node is in exactly one component | Given report-jobs, then `entity.jsonl` holds the reference's components; an answer that leaves a module out, puts it in two boxes or names a module that does not exist goes back as a repair; after 3 repairs, the error `group-unchecked` and the default split, unnamed | `mentalc/src/stage4/tests.rs` (unit, each branch); `mentalc/tests/report_jobs.rs::r7_report_jobs_builds_its_levels` |
| F12 | The build summary counts levels, step classes and components | Given report-jobs, then the totals line adds them and stage 4's line counts the new tasks | `mentalc/tests/report_jobs.rs::r1_report_jobs_builds_to_its_reference` (updated snapshot); `mentalc/tests/cli.rs` |

`mentalvm`:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F13 | `mentalvm` loads `level`, `step_class` and `move`, and refuses a ladder it cannot use | Given a step class whose child or upper reference dangles, or a move a path from its behavior's start reaches that no class or support list names, then exit 2 naming the file, line and field and saying to run `mentalc build` (approved by the user on 2026-12-12) | `mentalvm/tests/cli.rs` (integration, one case each); `mentalvm/src/load/tests.rs` |
| F14 | Every trace line names, per upper level, the step class its step belongs to; an instance still open when the trace ends is tagged with the classes it can still become | Given each corpus model, then its search snapshot shows the tags; given an activation that has closed only the claim, then its tag lists the classes of its port that hold the claim and whose other moves close at nodes a path from its current node reaches; given such an activation in a loop that closed a move its class lists second, then that class is among them; given a step on nodes several moves share, then it joins the move that closes next in its activation, or is tagged with both when the trace ends first; given an activation whose closed moves fit no class, then its tag is `not shown` (approved by the user on 2026-12-12) | `mentalvm/tests/corpus.rs` (updated snapshots); `mentalvm/src/levels/tests.rs` (unit, each branch) |
| F15 | `mentalvm replay <run> --level <kind>` folds the trace to that level with the classes' names, computes counts such as deliveries, and runs the run check | Given a run file, then one line per step at that level, each with its name, instance and its counts; given a level the model does not have, then exit 2 saying what it needs and to rebuild | `mentalvm/tests/cli.rs` (integration); `mentalvm/src/levels/tests.rs` (unit) |
| F16 | R7's acceptance, reworded: the map check passes, and the duplicate-claim witness, replayed at the goal level, shows the client's request delivered twice and fails the run check at the outcome level, the highest that breaks, with its cause at the move level (approved by the user on 2026-12-12) | Given report-jobs built and searched, when the claim witness is replayed with `--level goal`, then the client's "create a report" goal shows deliveries: 2 and the transition `DONE→RUNNING` (or `RUNNING→RUNNING`, `FAILED→RUNNING`), which its changes do not hold, and below it the two claim moves with the `read->overwrite` cause; the breach names the outcome level, as no outcome class holds that transition either; exit 1; `mentalvm check` on report-jobs exits 0 | `mentalvm/tests/report_jobs.rs::r7_claim_race_shows_at_the_goal_level` (acceptance, slow); `mentalvm/tests/corpus.rs` (the claim corpus, fast) |
| F17 | `mentalvm check` runs the map check: search's explorer under sequential bounds, where every upper-state transition must be in the changes of the classes its step belongs to | The sequential bounds are one send per actor kind, one activation per port, no duplicated delivery, no preemption, and an actor sends only when every goal is at rest. Given report-jobs and every correct corpus model, then exit 0 with the bounds and the classes no run reached; given a fixture whose class lacks a transition its moves make, then exit 1 with the first run that breaks it, shown at that level; given the hard caps reached, then the existing bound-exceeded outcome | `mentalvm/tests/cli.rs` (integration); `mentalvm/src/levels/tests.rs`; `mentalvm/src/search/tests.rs` (the at-rest rule, both ways) |
| F18 | Experiment L7 on report-jobs: classes cut from explored runs equal the statically derived classes | Given report-jobs, when V23's path enumerator (`mentalvm/src/search/tests.rs::enumerate`) walks every path under the sequential bounds plus one duplicated delivery, then every activation and goal instance cut from a path falls in a static class, and the static classes no path reaches are listed; the result is recorded in `docs/findings.md` | `mentalvm/src/levels/tests.rs::l7_static_classes_match_cut_runs` (the duplicate under `RUN_SLOW_TESTS`; without it, fast) and `cut_runs_name_each_instance_no_static_class_holds` |

Docs:

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F19 | The docs say what milestone 6 built | R7 and spec 14's row carry F16's wording; spec 7, 9.1, 11, 12.6 and the glossary match the Design; `CHANGELOG.md` and `docs/findings.md` are updated | Review; `mise run check` (links, Markdown, typos) |

## Design

### Data shape

A fixed ladder, from the top: outcome, goal, activation, move. The effect level is the trace step itself and has no records. The upper state is the subject's lifecycle state variable (spec 11.5); in report-jobs, `report.status`.

`level`: one record per level, `reports/level:<kind>`, holding the kind, the charter's `readers` and `question` from the LLM, its call, and the move level's list of support moves. The charter's other parts (what one step is, what it hides, the levels above and below) follow from the kind and are rendered when read, not stored.

`step_class`: one record per goal, outcome and activation class. Moves are the existing `move` records.

| Level | Identity (code names) | `children` (the step map) |
|---|---|---|
| outcome | subject state variable and rest state | goal classes whose changes reach that state |
| goal | actor and port | activation classes reachable from the port through wires |
| activation | port and its sequence of move classes | move classes, in order |

Each class also holds its `changes`: the set of upper-state transitions (state variable, from, to) its lower steps may make, a move's from its machine transitions and an upper class's as the union of its children's. A transition is checked per row of the subject, so a goal that touches many reports, as `requeue-stuck` does, checks each. Each class also holds an LLM `name` and `so_that`, and the call that wrote them. The step map lives on the upper class because one move class (the claim) appears in several activation classes; at the instance level each step still has exactly one upper step. IDs follow F-L9: built from code names and the order of closing sites, never line numbers, so a change that only moves lines keeps them.

`component`: a new entity kind holding a set of Python modules of one build unit, with a name. Components are boxes of the build unit's code that services use, not boxes inside one service: in report-jobs every service uses `models.py` and `db.py`.

### Where the code goes

`mentalc`: a new pure module `mentalc/src/stage6.rs` takes stage 3's `Derived` and stage 5's `Linked` and returns the levels, step classes, support list and default component split. It runs inside `build::build` right after stage 5 and before stage 4, so stage 4 names its classes in the same round, as stage 5 already runs ahead of stage 4. Support is the complement of the cone of influence: the least set of variables closed under read and write edges and wires that contains every outcome's subject. Stage 4 gains three task kinds, each with a template, a `prompts.lock` line, an answer type, a cache key and replay lines:

- `step`: packed like names; goals and activations are named from their children's names, moves are not asked again. Checks: name truth over the union of the children's footprints, and a new barrier check: a goal or outcome name may not say a system's code name or the name of a package a pack covers (such as celery, boto3 or sqlalchemy). The list comes from the build's pins and packs, so the pack format does not change.
- `charter`: one per level.
- `group`: one per build unit, given the default split and the call edges between modules. Check: exactly one box per module, every named module exists, and each box's name passes name truth over its modules' words.

`Built::finish` writes `level.jsonl`, `step_class.jsonl` and the components into `entity.jsonl`.

`mentalvm`: `load` reads the three files and keeps moves. A new `levels` module projects a trace: a step joins the move instance of its activation that closes next among the moves whose nodes hold it; an activation is classed by its move sequence, and while open by the classes of its port that hold every move it closed and whose other moves close at nodes a path from its current node reaches (`can_become` in `model`; a class's sequence need not start with the closed moves, as a loop's class lists its moves in node order (approved by the user on 2026-12-12)); an activation joins the goal instance of the actor request at the root of its `Sender` chain; a goal is classed by its actor and port, so it is named from its first step.

The run check is local to a step: every upper-state transition a step makes must be in the `changes` of a class at each level the model has: the moves holding the node of the write that made it, since a flush may commit a write of an earlier move; the activation classes of its port holding one of those moves, whether the activation is open or ended; its goal class; and the outcome classes over that goal. A failure is reported at the highest level that fails, with the lower instances down to the move and their typed causes below it, in the style of Elle's reports. Because the check needs only the step, its activation and the root of its `Sender` chain, it runs inside search's explorer without adding history to a configuration.

`render` adds the tags; `replay` gains `--level`; a new `check` command runs the map check: search's explorer under the sequential bounds of F17, applying the run check at each step and listing the classes no step reached. The rule that an actor sends only when every goal is at rest is the one change to search, used only by `check`; `search` itself behaves as before.

### What changes for callers

- Format 6 models are refused with the existing "run `mentalc build`" error; pack store paths move to `7-g`, so packs regenerate once.
- A run file saved before the rebuild still replays, with the existing note that the model changed.
- Trace lines gain their tags, so every corpus snapshot and CLI snapshot changes.
- Stage 4 grows from 60 tasks to 81 on report-jobs; with agent-cli, about three more calls and their repairs.
- The report-jobs reference gains, written by hand before the code (T6): `level.jsonl`, `step_class.jsonl`, the components in `entity.jsonl`, the new `answers.jsonl` lines and `model/tests/reference.rs`'s includes. The corpus models gain their level files from the same build.
- The Java twin has stage 3 only and gets no levels.

### Failure paths

- No subject: the warning `levels-no-subject`; the build succeeds with activation and move levels (F8).
- Over 64 activation classes on a port: the error `levels-too-many-classes` (F4).
- Two step classes whose code names make one ID, as the moves `a`, `b` and `a-b` do: the error `levels-class-id-taken`, naming both classes, rather than one record for both. It says to rename one of the functions or raise an issue (approved by the user on 2026-12-12).
- Two build units' components that take one ID, as when units `a` and `b` each have `app.models`, so `a`'s becomes `a-app-models`, and unit `c` has `a.app.models`: the same error, naming the ID, both units and their modules, rather than one ID for two units' boxes. It says to rename a module or raise an issue (approved by the user on 2026-12-12).
- Coverage (every move whose closing node a path from its behavior's start reaches is in a class or is support) holds by construction and is asserted as an invariant, not reported. A move no path reaches, as in a handler nothing in its `try` raises into, is in no class: no run reaches it either (approved by the user on 2026-12-12).
- `step-unchecked`, `charter-unchecked` and `group-unchecked` are errors, as `name-unchecked` and `summary-unchecked` are today: the build exits 1.
- `mentalvm`: a dangling ladder reference, or a move a path reaches that no class or support list names, exits 2 (F13), while a move no path reaches loads, as stage 6 leaves it out (approved by the user on 2026-12-12); a missing level exits 2 (F15); a step no class covers is `not shown`, never a violation (F14); a run check failure exits 1 (F16); a map check failure exits 1 (F17).

## Decisions

| # | Decision | Reason | Whose call |
|---|---|---|---|
| D1 | Approach A: `mentalc` derives the ladder statically and the LLM names it; `mentalvm` projects traces and checks them. Cutting classes from runs (B) and deriving them in `mentalvm` at load (C) were rejected | Spec 11.3's design; only `mentalc` writes the model; class IDs stay stable across searches; C cannot carry names | Owner, 2026-12-12 |
| D2 | "Delivered twice" is the task message delivered twice within one goal, a count computed from the trace | Every witness ends at the illegal write, before a second upload; the count needs no LLM | Owner, 2026-12-12 |
| D3 | The pair check has two parts: the map check passes, and the witness fails the run check; R7 is reworded | R7 said the pair check passes while spec 11.4 says a race fails it | Owner, 2026-12-12 |
| D4 | Levels are shown by per-line trace tags, `replay --level` and `mentalvm check` | Nothing shows a level before milestone 7; R7 needs an output a test can read | Owner, 2026-12-12 |
| D5 | L7 runs on report-jobs only; A1 waits for select-and-guard; rq waits until it is an example | Select-and-guard is Later; rq is not in this repository | Owner, 2026-12-12 |
| D6 | A goal holds every activation descended from the actor's request and closes at rest; the glossary's goal example changes | Spec 11.2's rule; puts both deliveries in the client's goal | Proposed, confirmed with D1 |
| D6a | A goal class is keyed by actor and port only, with the transitions it may make as its `changes`; end states belong to the outcome level | The builder check showed an end-state key fails on witnesses that stop mid-goal, on `requeue-stuck`'s many rows and on `create-report`'s early return; gives the four goals the research harness found | Owner, 2026-12-12, after the builder check |
| D7 | A fixed four-level ladder; the merge test moves to Later with the ladder strategies | The merge test needs run counts | Proposed, confirmed by the owner |
| D8 | An activation is one handled message; a wait inside it does not split it; spec 11.2 is reworded | Matches `mentalvm`'s activation; the race does not need the split | Proposed, confirmed by the owner |
| D9 | An activation's case is its sequence of move classes, loops counted once | Code names, stable; summary cases are LLM text and differ by things that change no state | Proposed, confirmed by the owner |
| D10 | The step map is stored as `children` on the upper class; spec 11.3 is reworded | A move class can sit under several activation classes | Proposed, confirmed by the owner |
| D11 | Support is the complement of the cone of influence of the outcomes' subjects | Sound: it never drops a write that matters | Proposed, confirmed by the owner |
| D12 | Outcomes are rest states: states other than `none` left only through an actor's request; with several machines, outcomes per state variable | FAILED is left only by the operator's retry, so it is an outcome with DONE; `none` is where a subject starts, not where it ends | Proposed, confirmed by the owner; `none` and several machines my call after the builder check |
| D13 | Components are boxes of modules across the build unit; the glossary's facet changes | Shared modules break "exactly one box" inside a service | Proposed, confirmed by the owner |
| D14 | The barrier forbids systems' code names and the names of packages a pack covers at the goal and outcome levels | Spec 11.4's "a goal never says Redis", checkable from the pins and packs without changing the pack format; a list of rule symbols would ban everyday verbs like "get" | Proposed, confirmed by the owner; the word source my call after the builder check |
| D15 | The charter stores only readers and question | The rest follows from the kind | Proposed, confirmed by the owner |
| D16 | The Java twin gets no levels | It has no wires, actors or answers | Proposed, confirmed by the owner |
| D17 | A project with no subject builds with a warning | R1 must hold for any uv project | Proposed, confirmed by the owner |
| D18 | The cap is 64 activation classes per port | Bounds the step task and the trace tags; report-jobs needs about 4 | Proposed, confirmed by the owner |
| D19 | The new `*-unchecked` codes are errors | `name-unchecked` and `summary-unchecked` are errors today (`model/src/diagnostic.rs:168-177`); fail rather than degrade | My call while writing, correcting the playback, which said warnings |
| D20 | The run check is local: each upper-state transition must be in the `changes` of its step's classes; a failure is shown at the highest failing level with its causes below | Needs no per-path history, so it runs inside search's explorer with configurations deduplicated as today; in the witness, `DONE→RUNNING` is in no class's changes from the claim move up to the client's goal | My call after the builder check |
| D21 | Open and shared-node instances: a step joins the move that closes next; an open activation is tagged with the classes it can still become; `not shown` only when none fits | Every witness stops mid-activation; only a step no class can explain is a model gap | My call after the builder check |
| D22 | The map check's sequential bounds add one explorer rule, used only by `check`: an actor sends only when every goal is at rest | With `--preemptions 0` alone, the clock's requeue still interleaves with the worker's S3 wait, which is the known lost update, and the map check would fail on a correct map; classes no run reaches, such as requeue's reset, are listed rather than failed | My call after the builder check |
| D23 | L7 uses V23's path enumerator (`mentalvm/src/search/tests.rs::enumerate`), which walks every path with no visited set, under the sequential bounds plus one duplicated delivery | Cutting instances needs whole paths, which the deduplicating explorer does not keep, and the acceptance bounds' search is too large to walk path by path | My call after the builder check |
| D24 | A move no path from its behavior's start reaches, as a handler entered only by a raise nothing raises, is in no activation class; coverage is asserted only for reachable moves | No trace reaches such a move, and asserting it panicked on a common try/except pattern | Approved by the user on 2026-12-12 (Q1) |
| D25 | The moves first closed inside one loop are ordered by their closing nodes' place in the behavior, so a loop gives at most one class per subset of its moves | Ordering by turn gave a class per turn order: a loop branching to 4 moves made 65 classes and the cap error | Approved by the user on 2026-12-12 (Q2) |
| D26 | Two step classes whose code names make one ID fail the build with `levels-class-id-taken`, naming both and saying to rename one function or raise an issue; goals, outcomes and components use the same error | Slugs joined by `-` can collide across entities, and one record for two classes would lose one. A separator no slug holds would change every class ID's form; a panic would give the user no fix | Approved by the user on 2026-12-12 (Q3) |
| D27 | An open activation is tagged with every class of its port that holds every move it closed and whose other moves close at nodes it can still reach | With D25's loop order, a loop's closed moves need not be a prefix of its class; the tag is a little wider on loops, never wrong | Approved by the user on 2026-12-12 (Q4) |
| D28 | `mentalvm` refuses only a move a path from its behavior's start reaches that no class or support list names; a move no path reaches loads | The loader uses stage 6's own reachability, so every model `mentalc` writes loads | Approved by the user on 2026-12-12 (Q5) |
| D29 | Every package name a pack covers is a barrier word, everyday English words included; the LLM rewords around it | Strict, with no extra rule. Counting such names only when written as code, an exemption list, or a known limit in spec 9.2 were the alternatives | Approved by the user on 2026-12-12 (Q6) |
| D30 | A component's ID adds its unit's slug in front when two build units give one slug, as stores do; a module whose name gives no slug takes the slug of `<unit slug>.<module>`; a clash left within one unit merges, across units fails with `levels-class-id-taken` | A one-pass ID merged two units' modules and broke F11's "exactly one component"; a panic on a Unicode module name broke builds that worked | Approved by the user on 2026-12-12 (Q7) |
| D31 | The claim witness, replayed at the goal level, shows the client's request delivered twice and fails the run check at the outcome level, the highest that breaks; R7, spec 14's row 6, F16 and spec 11.4 say so | A breach names the highest failing level, and an undone DONE is an outcome-level fact: no outcome class holds `DONE→RUNNING` | Approved by the user on 2026-12-12 (Q8) |

## Out of scope

- The merge test, ladder strategies, and the stage and exchange levels.
- Select-and-guard and experiment A1; rq.
- Levels for the Java twin.
- Showing components (space zoom), the debugger, the viewer and MCP tools (milestone 7).
- A check for the report uploaded twice; search using the pair check as a property.
- Assumed levels below the code (spec 11.6).
