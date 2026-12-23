# `mentalvm`: guidelines

The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`mentalvm` interprets the model (spec 12). `initial`, `enabled` and `fire` define every step, and five functions use them: a concrete `run`, bounded-exhaustive `explore`, the map `check` on the same explorer, `replay` with verdicts, and the witness minimizer. A run ends in a model gap, a deadlock, an illegal write, a zero-time cycle, bound exceeded or a normal end.

**It never:** reads source code; depends on `mentalc` (models arrive as files); does I/O, reads the clock or entropy, or spawns threads in its core; hides a reduction inside the step function.

Outside `cli.rs` and `main.rs` the crate has no file, clock, thread or environment access. Those two make a thin CLI that owns the files, the arguments, stdout and the exit code: `mentalvm run`, `search`, `replay` and `check`.

## Module layout

```text
mentalvm/
  src/
    lib.rs          the public API below
    load.rs         the boundary: reads `.mental/model/` into a typed Program, refusing what it cannot run
    step.rs         initial, enabled, fire, view: pure, nothing pruned
    search.rs       explore and explore_from over walk (bounded DFS, the visited set, the budgets, the hard caps)
    levels.rs       levels, instances, the run check, and check (the map, on walk)
    replay.rs       replay with per-choice verdicts, and run
    minimize.rs     the witness minimizer and reproduce
    run.rs          run files (JSON), the model hash and witness file names
    trace.rs        one step per line with typed causes
    cli.rs          arguments, `.mental/` and run files, stdout              [edge: fs, stdio]
    main.rs         thin CLI: the current directory, the error, the exit code [edge: stdio]
  tests/            cli, corpus, debug_api, determinism, report_jobs, setup;
                    corpus/{bug,correct}/<name>/, data/, models/, project/
```

Past `load.rs`, the step trusts what it reads.

The public API, all pure except `cli`'s items:

- step: `initial`, `enabled`, `fire` (`Fired`), `view` (`View` and its parts), `is_preemption`, and `Config`, `Choice`, `Outcome` with their parts;
- search: `explore`, `explore_from`, `offered`, `Bounds`, `Counts`, `OutcomeKind`, `Report`, `Violation`;
- replay: `run`, `Replayed`, `Verdict`; minimizer: `reproduce`, `MinimizeError`;
- levels: `levels`, `instances`, `instance_line`, `transitions`, `Instance`, `Transition`;
- run files: `RunFile`, `RunFileError`, `RunResult`, `from_json`, `to_json`, `model_hash`, `is_model_hash`, `witness_file_name`;
- trace: `Event`, `Step`, `ending`, `render`; load: `load`, `FILES`, `LoadError`, `ModelFiles`, `Program`;
- cli: `Cli`, `Command`, `Status`, `execute`, `read_model`, `witnesses`.

`replay`, `minimize`, `walk` and `levels::check` are crate-internal; `mentaldbg` uses the rest.

## Dependency allowlist

Why each crate is there is in the [dependency log](../alpha/dependencies.md#log).

| Kind | Crates |
|---|---|
| workspace | `model` |
| normal | `serde`, `serde_json`, `clap` (derive), `anyhow`, `blake3` ([G7](README.md#g7-stable-hashes)) |
| dev | `insta`, `insta-cmd`, `proptest`, `tempfile` |

No `rand`, no persistent-collection crate (`im`, `rpds`).

## Rules

### State and step

#### V1. Configurations are values

- **Rule:** the core exposes `initial`, `enabled` and `fire` as pure functions over `&Program` and `&Config`. `fire` returns a new `Config` and one `Step`, or an `Outcome`. No public signature takes `&mut Config`. The trace is output and never part of the configuration.
- **Why:** snapshots, stepping backwards, DFS backtracking and "equal however reached" (spec 12.1) come free; undo logs would roughly double the step code and its tests.
- **Enforced by:** reviewer.

#### V2. Cheap, ordered clones

- **Rule:** `Config` derives `Clone, Eq, Ord` and not `Hash`, since the visited set is a `BTreeMap` ([G6](README.md#g6-ordered-collections-only)). It holds only `Vec`, `BTreeMap`, `BTreeSet`, `Arc<T>` and plain values, with each activation behind an `Arc`, and no `RefCell` or `Cell`. `Config` is not serialized: run files hold choices and outcomes.
- **Why:** cloning on each step stays cheap, and iteration order stays deterministic.
- **Enforced by:** reviewer.

#### V3. The step function prunes nothing

- **Rule:** every legal choice appears in `enabled`, and every enabled choice fires. Reductions (visited set, preemption bound, partial-order reduction, symmetry) live only in strategies, and each can be switched off.
- **Why:** hidden pruning changes semantics silently.
- **Enforced by:** the property tests `every_enabled_choice_fires_on_report_jobs` and `every_enabled_choice_fires_on_the_tiny_models` in `step/tests.rs`; reviewer.

#### V4. Outcomes are data

- **Rule:** every way a run ends is a value of `enum Outcome` returned by `fire` and `run`. `panic!`, `unwrap` and `expect` are reserved for internal invariants, and each `expect` names its invariant.
- **Why:** outcomes are reported, minimized and replayed, and a model has no real code that throws.
- **Enforced by:** `#![warn(clippy::panic)]` at the crate root, `unwrap_used` workspace-wide; one corpus model per outcome kind ([V20](#v20-a-corpus-of-bug-and-correct-models)).

### Choices, schedules and replay

#### V5. Choices are named by semantic IDs and carry values

- **Rule:** all nondeterminism is one `Choice` enum (`Sched`, `Env`, `Data`, `Pick`), named by semantic IDs and carrying its value. A schedule is `Vec<Choice>`, never action indices and never "regenerate from a seed". Bool and integer choices are `Data` choices. A `Data` choice names the predicate it decides and, for a read's filter, the row, so a stored choice for one filter or row never matches another's.
- **Why:** replay on a changed model must match choices by name, stored values survive model edits, and one enum means one DFS stack.
- **Enforced by:** `data_choice_for_another_row_or_filter_diverges` and the changed-model replay tests ([V22](#v22-replay-round-trips-gate-ci)); reviewer.

#### V6. enabled is sorted

- **Rule:** `enabled` returns choices sorted by `Choice: Ord` and deduplicated.
- **Why:** bit-for-bit reproducibility.
- **Enforced by:** the determinism test ([V23](#v23-determinism-and-differential-checks)); reviewer.

#### V7. One chooser, one run loop

- **Rule:** strategies that make choices one at a time share one run loop in `replay.rs`: `replay`, `run` and the minimizer's runs all follow it, and `run` goes on with the first choice the search bounds offer. The explorer is a separate function, `walk`, that owns its DFS stack; `explore` and `check` both run it. A one-method `Chooser` trait comes with the first strategy that picks differently, such as sampling (V13).
- **Why:** one choice point and one stack.
- **Enforced by:** reviewer.

#### V8. Replay gives a verdict per choice

- **Rule:** `replay` gives each stored choice a verdict on the configuration it reaches, skips a choice that is not matched and goes on with the next. `replay` and `run` take the search bounds and end a run the same way: a hard cap ends it as `bound exceeded`, and nothing offered by the bounds is a normal end, so a run that ended normally replays to all `matched`. `run` follows a schedule as replay does, then takes the first choice the bounds offer, the non-preempting one first. The verdicts:
  - `matched`: `enabled` offers it, and it fires;
  - `infeasible`: it is not offered, but the configuration offers the same decision with other values, its activation waits for a lock another activation holds, or it redelivers a message a channel still holds;
  - `diverged`: its kind or position no longer lines up, the run ended before it (a hard cap included), or, for a last choice that matched, the run goes on after it; replay's outcome is then `None`.
- **Why:** spec 12.3. Actors can always send, so going on with the first *enabled* choice would send until the depth cap, and no run would end normally.
- **Enforced by:** one unit test per verdict in `replay/tests.rs`, and one where a changed filter or row set must not read as `matched`.

### Search

#### V9. Bounded DFS with an exact visited set

- **Rule:** bounded-exhaustive search is a single-threaded, stateful DFS over cloned configurations with an exact visited set: a `BTreeMap` of full keys, each marked while on the current path.
  - The key includes the budgets used (sends, duplicates, preemptions) and the activation that ran last, which decides whether a choice preempts.
  - Depth stays out of the key, because the depth cap ends the whole search instead of pruning a path.
  - No fingerprints in version one. If they ever come, they hash a canonical serialization with blake3, and the exact mode stays as a test oracle.
- **Why:** sound by construction, deterministic, and no collision analysis. Budgets in the key avoid pruning a state first reached with less budget left.
- **Enforced by:** pinned state counts ([V24](#v24-properties-and-pinned-counts)); `budgets_in_the_key_keep_a_violation` in `search/tests.rs`.

#### V10. Preemptions are counted as loom counts them

- **Rule:** a preemption is a `Sched` or `Pick` choice that moves an activation other than the one that ran last, or a `Sched` choice that delivers a queued message, while the one that ran last can still step: it waits neither for an outside call's answer nor for a lock another activation holds. A switch at a wait or at an activation's end is free, and `Env` and `Data` choices never preempt. The non-preempting choice is always tried first.
- **Why:** it matches the spec's bounds language ("1 preemption") and finds witnesses with the fewest preemptions first.
- **Enforced by:** `preemption_is_counted_as_spec_says` in `step/tests.rs` and `non_preempting_choice_is_tried_first` in `search/tests.rs`; the report-jobs witness shows exactly one preemption (`mentalvm/tests/report_jobs.rs`).

#### V11. Zero-time cycles come from the current path

- **Rule:** a configuration (budgets and last-run activation included) revisited on the current DFS path is a zero-time cycle; one revisited off the current path is pruned. The step also ends a firing in which an activation comes back to a node with no choice in between.
- **Why:** one mechanism gives both pruning and cycle detection. A cycle through a `data` choice (a loop that is chosen not to turn and leads back to itself) shows only across firings.
- **Enforced by:** corpus model `zero-time-cycle`; `zero_time_cycle_on_the_current_path` in `search/tests.rs`.

#### V12. Every loop has a hard cap

- **Rule:** search, minimization and replay loops each enforce a bound in code and return a `bound-exceeded` outcome when they hit it.
- **Why:** a broken loop fails fast instead of hanging ("put a limit on everything").
- **Enforced by:** limit tests ([T13](testing.md#t13-test-every-limit-at-its-edges)), such as `run_depth_cap_at_below_and_above_its_value`.

#### V13. Sampling is seeded and optional

- **Rule:** sampled search, if built, is a `Chooser` of under ~50 lines over a hand-written SplitMix64 or PCG seeded from the run file. The core never reads entropy, and the CLI prints any seed it picks.
- **Why:** reproducibility across dependency versions.
- **Enforced by:** not built; when it is, a test that the same seed gives a byte-identical report.

#### V14. The minimizer deletes one choice at a time

- **Rule:** a round of the minimizer tries deleting each choice in turn, left to right. Rounds repeat until one deletes nothing, within the round cap `max_rounds`. At the cap the minimizer gives the shortest witness found as `Exceeded`, and `explore` reports the cap as `bound exceeded` unless a search cap ended it first. The input and the result are both replayed to all `matched` and the violation. For each deletion the minimizer:
  - runs the rest on the shared run loop within the search bounds: a stored choice the bounds offer fires, one they do not offer is skipped, and then the run takes the first choice they offer (the non-preempting one first) until it is as long as the rest;
  - keeps the deletion if the run still ends in the same violation, with its whole identity (outcome, state variable, from, to, writing effect), so a witness cannot shrink into another violation's. The run's choices become the witness, always shorter. The first deletion that reproduces is kept: candidates are not ranked.
- **Why:** proptest's delete-element phase is the simplest proven loop.
- **Enforced by:** property tests in `minimize/tests.rs` on the tiny and generated models over search's witnesses and random runs (output still ends in its violation, is no longer than input, and is a fixpoint); `unrelated_run_before_the_claim_race_is_deleted` on report-jobs; `witness_cannot_shrink_into_another_violation`; the round cap tested at, below and above what a witness needs.

#### V15. No partial-order reduction in version one

- **Rule:** search has no partial-order reduction unless report-jobs bounds prove too slow. A reduction, if added, is sleep sets over static footprints and ships with a differential test: the same set of `(outcome kind, node)` with it on and off, on every corpus model and on generated tiny models, with both state counts pinned.
- **Why:** "activations run until they wait" plus the visited set already merge most reorderings (spec 12.3).
- **Enforced by:** reviewer; the differential test, if a reduction is added.

### Scope and build

#### V16. The core builds for WebAssembly

- **Rule:** the library builds for `wasm32-unknown-unknown` with no file system, clock, thread or environment access. Bounds replace time limits, and the CLI's dependencies go behind a `cli` feature.
- **Why:** a viewer would run models in the browser (spec 13, Later).
- **Enforced by:** waits for a viewer: until then there is no `cli` feature and no WebAssembly job, and the reviewer checks that the library keeps no such access outside `cli.rs` and `main.rs`.

#### V17. Run files are JSON

- **Rule:** run files and reports are JSON through `deny_unknown_fields` types.
  - A run file is written as indented JSON with a final newline, read in any layout, and round-trips byte for byte.
  - A run file holds a message chain up to 39 activations deep in every choice, the most serde_json's reader nests (128 levels); an `answer`'s activation and a row sit one level deeper than a move's. The CLI reads each run file back before it renames it into place, and reports a deeper chain as an error naming that bound.
  - A witness's file name is one path component: the slugs of its violation's identity, cut to fit 255 bytes, and a hash of the whole identity.
- **Why:** no YAML ([G13](README.md#g13-json-out-toml-in-no-yaml)); spec 12.6. A violation's values are text from the analyzed code, so a name made of them alone could leave `.mental/runs/` or collide.
- **Enforced by:** property tests in `run/tests.rs` of the round trip, of the reader on random, cut-off and changed text and on the compact layout ([T11](testing.md#t11-property-test-every-reader-of-outside-input)), and of witness file names; `a_run_file_holds_a_message_chain_up_to_39_activations_deep_in_every_choice`, and the CLI's tests of the bound in `cli/tests.rs`.

#### V18. Version one scope

- **Rule:** version one has concrete `run`, bounded-exhaustive `explore`, `check`, `replay` and the minimizer. No threads, no PCT, no symmetry reduction, no fingerprint modes, no web explorer, no checkpoint files.
- **Why:** these are exactly where the studied checkers grew.
- **Enforced by:** reviewer; the dependency allowlist above.

### Tests (beyond [testing.md](testing.md))

#### V19. One scenario test per step rule

- **Rule:** each rule of spec 12.1 (an unhandled message is a model gap, every write is checked against the lifecycle, an activation runs until it waits, run-time IDs are derived from the creating step) has a tiny fixture model and an inline snapshot of its trace, one step per line.
- **Why:** hand-written scenarios cover what random search reaches slowly.
- **Enforced by:** unit tests in `step/tests.rs`.

#### V20. A corpus of bug and correct models

- **Rule:** `tests/corpus/{bug,correct}/<name>/` holds a model, its bounds and a snapshot of outcome, minimal witness and counts (configurations, transitions, maximum depth). Every outcome kind has at least one bug model (today `bound-exceeded`, `claim`, `deadlock`, `model-gap`, `zero-time-cycle`). Correct models (`claim-locked`) must report "none within bounds". Every bug fixed in `mentalvm` adds a corpus case.
- **Why:** P, TLC and Stateright test themselves with known-bug corpora and golden counts.
- **Enforced by:** `mentalvm/tests/corpus.rs`; reviewer for "a bug fix adds a corpus case".

#### V21. Witnesses are checked by replay

- **Rule:** `reproduce(program, schedule, bounds, violation)` in `minimize.rs` replays a witness and accepts it if every choice is `matched` and the run ends in that violation; the minimizer makes this check of its input and result. Tests use it alongside snapshots, the corpus test on every witness search writes, and search's tests also check that the bounds offer each choice of a witness.
- **Why:** a legitimate change in search order shows up as a reviewed snapshot diff instead of a false correctness failure.
- **Enforced by:** `reproduce`, in the minimizer and the corpus test.

#### V22. Replay round trips gate CI

- **Rule:** for every corpus witness, explore, write the run file, read it and replay it: all choices `matched`, same outcome. On report-jobs after the row-lock fix (`with_for_update=True` on the claim's read), each stored claim-race schedule replays to `infeasible` at the second activation's read, and a fresh `explore` with the same bounds finds no claim race.
- **Why:** spec 12.3; other checkers lost replay by letting it break unnoticed.
- **Enforced by:** `each_model_s_search_finds_its_outcome_and_each_witness_replays` in `tests/corpus.rs`; `race_witness_is_infeasible_against_a_locked_claim` in `replay/tests.rs`; `test_r6_claim_fix_leaves_only_the_lost_update` in `tests/report_jobs.rs` (under `RUN_SLOW_TESTS`, by hand).

#### V23. Determinism and differential checks

- **Rule:** explore runs twice in-process on every corpus model and writes byte-identical run files. A naive recursive enumerator over `enabled` and `fire` (no visited set, no minimization), `enumerate` in `search/tests.rs`, reaches the same set of `(outcome kind, node)` as `explore` on the tiny and generated models.
- **Why:** nondeterminism bites every checker, and clever search needs a dumb oracle.
- **Enforced by:** `explore_twice_writes_byte_identical_run_files_for_each_corpus_model` in `tests/determinism.rs`; the property tests `explore_finds_what_the_oracle_finds_on_the_tiny_models` and `explore_finds_what_the_oracle_finds_on_generated_models`.

#### V24. Properties and pinned counts

- **Rule:** property tests over generated small models check that every element of `enabled` fires without panicking and that each witness `explore` writes replays. Exact explored-state counts are pinned for a few named tiny models.
- **Why:** pinned counts make speed-only changes visible to tests.
- **Enforced by:** property tests; the pinned counts in `search/tests.rs`.

#### V25. The core is tested on the target that ships

- **Rule:** the replay and determinism tests also run on the WebAssembly target.
- **Why:** release and wasm builds differ (overflow checks, target), and ordering that differs between native and wasm would break a viewer.
- **Enforced by:** waits for a viewer, with V16's WebAssembly job.
