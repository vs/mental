# `mentalvm`: guidelines

**Status: Accepted by the owner on 2026-11-14.** Distilled from [mentalvm_model_checking.md](../research/implementation-guidelines/notes/mentalvm_model_checking.md), with parts of [testing_strategy.md](../research/implementation-guidelines/notes/testing_strategy.md). The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`mentalvm` interprets the model (spec 12): `initial`, `enabled` and `fire` define every step, and five functions use them: a concrete `run`, bounded-exhaustive `explore`, the map `check` on the same explorer, `replay` with verdicts, and the witness minimizer. Its outcomes are model gaps, deadlocks, illegal writes, zero-time cycles, bound exceeded and normal ends.

**It never:** reads source code; depends on `mentalc` (models arrive as files); does I/O, reads the clock or entropy, or spawns threads in its core; hides a reduction inside the step function.

The core is a library with no file, clock, thread or environment access; its WebAssembly build waits for a viewer (spec 13, Later). The binary is a thin CLI that owns the files, the arguments, stdout and the exit code.

## Module layout

```text
mentalvm/
  src/
    lib.rs          the public API below
    load.rs         the boundary: reads `.mental/model/` into a typed program, refusing what it cannot run
    step.rs         initial, enabled, fire: pure, nothing pruned
    step/           one file per step-kind group (deliver.rs, write.rs, lock.rs, ...) as size requires
    search.rs       explore: bounded DFS, the visited set, the budgets, the hard caps
    replay.rs       replay with per-choice verdicts
    minimize.rs     the witness minimizer
    run.rs          run files (JSON), the model hash and witness file names; the CLI writes them
    trace.rs        one step per line with typed causes
    cli.rs          arguments, `.mental/` and run files, stdout              [edge: fs, stdio]
    main.rs         thin CLI: the current directory, the error, the exit code [edge: stdio]
  tests/            corpus/{bug,correct}/<name>/, cli.rs, corpus.rs, determinism.rs, report_jobs.rs
```

The layout follows milestone 5's design ([specification](../alpha/features/2026-12-10-milestone-5-run/specification.md#mentalvm)). `load.rs` is the one boundary that turns the files into typed data, so the step trusts what it reads. `search.rs` is named for the job `mentalvm search` does. The configuration, choices and outcomes live beside the step that makes them until their size asks for their own files. `trace.rs` keeps the trace's rendering apart from the run files.

Proposed public API (all pure):

```rust
pub fn initial(m: &Model, b: &Binding) -> Config;
pub fn enabled(m: &Model, c: &Config) -> Vec<Choice>;          // sorted, deduplicated
pub fn fire(m: &Model, c: &Config, ch: &Choice) -> Fired;      // never panics on model input
pub enum Fired { Next(Config, Step), End(Outcome, Step) }
pub fn view(steps: &[Step], c: &Config) -> View;               // rows, activations, messages named as the trace names them
pub struct View { stores: BTreeMap<Id, Vec<RowView>>, activations: Vec<ActivationView>,
    channels: BTreeMap<Id, ChannelView>, locks: Vec<LockView> } // a channel with no message left out
pub struct RowView { row: String, values: BTreeMap<Id, String> }
pub struct ActivationView { name: String, port: Id, node: Id, pending: Vec<PendingWrite>, waiting: bool }
pub struct PendingWrite { row: String, var: Id, to: String }  // `?` for a value the model cannot name
pub struct ChannelView { queued: Vec<String>, held: Vec<String> }
pub struct LockView { row: String, holder: String }
pub fn run(m: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed; // then the first offered choice
pub struct Replayed { verdicts: Vec<Verdict>, outcome: Option<Outcome>, steps: Vec<Step>,
    configs: Vec<Config> }           // the initial configuration, then one a step; none after a step that ends the run
pub fn ending(o: Option<&Outcome>) -> String;                 // how a run ended, as a sentence; a cap's names its flag
impl RunResult { pub fn of(o: &Outcome) -> RunResult; }      // how a run that ended in o is stored in its run file
pub fn offered(m: &Program, bounds: &Bounds, c: &Config) -> Vec<Choice>; // what search tries at c, in its order
pub fn levels(m: &Program) -> Vec<LevelKind>;                  // the levels the model has, from the top
pub fn instances(m: &Program, steps: &[Step], level: LevelKind)
    -> Result<Vec<Option<Instance>>, LoadError>; // each step's instance as fold names it; a level the model lacks refused
pub struct Instance { name: String, classes: BTreeSet<Id> }
pub fn instance_line(m: &Program, steps: &[Step], level: LevelKind, index: usize)
    -> Result<Option<String>, LoadError>; // fold's top line of the instance holding step index, and its run check failures
pub fn transitions(m: &Program, step: &Step) -> Vec<Transition>; // as the run check reads them
pub struct Transition { var: Id, from: String, to: String }
pub fn read_model(dir: &Path) -> anyhow::Result<ModelFiles>;  // the CLI's reader of .mental/  [edge: fs]
pub fn explore(m: &Model, b: &Binding, bounds: &Bounds) -> Report;
pub fn explore_from(m: &Program, bounds: &Bounds, prefix: &[Choice])
    -> Report; // explore after prefix, its configurations on the path; witnesses prefix + path, not minimized
pub(crate) fn check(m: &Program, max_depth: u32, max_configurations: u64)
    -> CheckReport; // crate-internal: explore's walk, sequential bounds
pub fn replay(m: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed; // a verdict per choice
pub fn minimize(m: &Program, schedule: &[Choice], violation: &Violation, bounds: &Bounds)
    -> Result<Vec<Choice>, MinimizeError>; // a replayed fixpoint, or the best within the round cap
```

## Dependency allowlist

| Kind | Crates |
|---|---|
| workspace | `model` |
| normal | `serde`, `serde_json` (the model's records, a diagnostic's code, run files, reports) |
| normal, used by the binary | `clap` (derive), `anyhow` |
| dev | `insta`, `insta-cmd`, `proptest`, `tempfile`; `model` with the `testkit` feature |

There is no `cli` feature yet. The WebAssembly build waits for a viewer (the viewer was deleted, spec 13, Later), so nothing builds the core without the CLI. The library keeps no file, clock, thread or environment access outside `cli.rs` and `main.rs`, which the reviewer checks; the feature comes back with the WebAssembly job (V16). No `rand`, no hashing crate, no persistent-collection crate (`im`, `rpds`).

## Rules

### State and step

#### V1. Configurations are values

- **Rule:** the core exposes `initial`, `enabled` and `fire` as pure functions over `&Model` and `&Config`; `fire` returns a new `Config` and one `Step`, or an `Outcome`. No public signature takes `&mut Config`. The trace is output, never part of the configuration.
- **Why:** snapshots, stepping backwards, DFS backtracking and "equal however reached" (spec 12.1) come free; undo logs would roughly double the step code and its tests.
- **Source:** [Stateright `Model` trait, `lib.rs` L158-L179][sr-model]; PEx's copy-and-restore cost ([`StepState.java`][pex-stepstate]).
- **Enforced by:** reviewer; insta snapshot of the public API (rustdoc JSON or a hand-kept list).

#### V2. Cheap, ordered clones

- **Rule:** `Config` derives `Clone, Eq, Ord`, not `Hash`, since the visited set is a `BTreeSet` ([G6](README.md#g6-ordered-collections-only)), and holds only `Vec`, `BTreeMap`, `BTreeSet`, `Arc<T>` and plain values; per-instance and per-activation parts sit behind `Arc` and change through `Arc::make_mut`. No `RefCell` or `Cell`. `Config` is not serialized: run files hold choices and outcomes, not configurations.
- **Why:** clone-on-step stays cheap and iteration order deterministic; `Arc` works on wasm32.
- **Source:** [Stateright `Vec<Arc<A::State>>`, `model_state.rs` L15-L23][sr-state] and [copy-on-write delivery, `model.rs` L402-L450][sr-cow].
- **Enforced by:** clippy `disallowed-types` ([G6](README.md#g6-ordered-collections-only)); tidy test `mentalvm_no_interior_mutability`.

#### V3. The step function prunes nothing

- **Rule:** every legal choice appears in `enabled`, and every enabled choice fires. Reductions (visited set, preemption bound, partial-order reduction, symmetry) live only in strategies, and each can be switched off.
- **Why:** hidden pruning changes semantics silently; Stateright's no-op pruning carries its own caveat.
- **Source:** [Stateright `model.rs` L418-L440][sr-noop]; [PEx create-first rule][pex-create].
- **Enforced by:** property test: for every generated configuration, every element of `enabled` yields `Fired::Next` or `Fired::End`; reviewer.

#### V4. Outcomes are data

- **Rule:** every way a run ends is a value of `enum Outcome` returned by `fire` and `run`; `panic!`, `unwrap` and `expect` are reserved for internal invariants, each `expect` naming its invariant.
- **Why:** outcomes are reported, minimized and replayed; unlike Shuttle and P, Mental runs a model, not real code that throws.
- **Source:** [P unhandled-event assert, `StateMachine.cs` L1043-L1070][p-unhandled]; [Shuttle panic-based replay failures][sh-replay].
- **Enforced by:** clippy `panic` warned at the crate root (`#![warn(clippy::panic)]`), `unwrap_used` workspace-wide; one corpus model per outcome kind ([V20](#v20-a-corpus-of-bug-and-correct-models)).

### Choices, schedules and replay

#### V5. Choices are named by semantic IDs and carry values

- **Rule:** all nondeterminism is one `Choice` enum (`Sched`, `Env`, `Data`, `Pick`) named by semantic IDs and carrying its value; a schedule is `Vec<Choice>`, never action indices and never "regenerate from a seed". Bool and integer choices are `Data` choices. A `Data` choice names the predicate it decides and, for a read's filter, the row, so a stored choice for one filter or row never matches another's.
- **Why:** replay on a changed model must match choices by name, stored values survive model edits, and one enum means one DFS stack (P keeps three parallel ones).
- **Source:** [Stateright index paths, `path.rs` L21-L90][sr-path]; [Shuttle seed-derived random steps][sh-sched]; [P value-carrying `ScheduleStep`][p-step].
- **Enforced by:** the changed-model replay test ([V22](#v22-replay-round-trips-gate-ci)); reviewer.

#### V6. enabled is sorted

- **Rule:** `enabled` returns choices sorted by `Choice: Ord` and deduplicated.
- **Why:** bit-for-bit reproducibility; Stateright had to add sorting after unordered sets broke path rebuilding.
- **Source:** [Stateright `model.rs` L342-L386][sr-sort].
- **Enforced by:** `debug_assert!` that the result is sorted; determinism test ([V23](#v23-determinism-and-differential-checks)).

#### V7. One chooser, one run loop

- **Rule:** strategies that make choices one at a time share one run loop: `replay`, `run` and the minimizer's runs all follow it in `replay.rs`, `run` going on with the first choice the search bounds offer; the explorer is a separate function, `walk`, that owns its DFS stack, and `explore` and `check` both run it. A `Chooser` trait with one method comes with the first strategy that picks differently, such as sampling (V13).
- **Why:** one choice point and one stack; P's split into operation, bool and integer choices forced three coordinated stacks.
- **Source:** [Shuttle `Scheduler`, `scheduler/mod.rs` L75-L100][sh-sched]; [P `DFSStrategy.cs`][p-dfs].
- **Enforced by:** reviewer.

#### V8. Replay gives a verdict per choice

- **Rule:** `replay` gives each stored choice a verdict on the configuration it reaches: `matched` (`enabled` offers it, and it fires), `infeasible` (it is not offered, but the configuration offers the same decision with other values, its activation waits for a lock another activation holds, or it redelivers a message a channel still holds) or `diverged` (its kind or position no longer lines up, the run ended before it, a hard cap included, or, for a last choice that matched, the run goes on after it; replay's outcome is then `None`). A choice that is not matched is skipped and replay goes on with the next. `replay` and `run` take the search bounds and end a run the same way: a hard cap ends it as `bound exceeded`, and nothing offered by the bounds is a normal end, so a run that ended normally replays to all `matched`. `run` follows a schedule as replay does, then the first choice the bounds offer, the non-preempting one first.
- **Why:** spec 12.3; P's three named "not reproducible" cases map onto these verdicts, and its suffix strategy is "replay, then search on". Actors can always send, so going on with the first *enabled* choice would send until the depth cap and no run would end normally.
- **Source:** [P `ReplayStrategy.cs` L93-L107][p-replay].
- **Enforced by:** one unit test per verdict in `replay/tests.rs`, and one where a changed filter or row set must not read as `matched`; snapshot of the report-jobs post-fix replay.

### Search

#### V9. Bounded DFS with an exact visited set

- **Rule:** bounded-exhaustive search is a single-threaded, stateful DFS over cloned configurations with an exact visited set (a `BTreeMap` of full keys, each marked while on the current path). The visited key includes the budgets used (sends, duplicates, preemptions) and the activation that ran last, which decides whether a choice preempts; depth stays out, as the depth cap ends the whole search instead of pruning a path. No fingerprints in version one; if they ever come, they hash a canonical serialization with blake3 and the exact mode stays as a test oracle.
- **Why:** sound by construction, deterministic, no collision analysis; budgets in the key avoid pruning a state first reached with less budget left.
- **Source:** [PEx `StateCachingMode` Exact][pex-caching]; [Stateright `dfs.rs`][sr-dfs] (depth outside the key); [TLC collision reporting][tlc-fp].
- **Enforced by:** pinned state counts ([V24](#v24-properties-and-pinned-counts)); a test model where pruning without budgets would miss a violation.

#### V10. Preemptions are counted as loom counts them

- **Rule:** a preemption is a `Sched` or `Pick` choice that moves another activation than the one that ran last, or a `Sched` choice that delivers a queued message, while the one that ran last can still step: it neither waits for an outside call's answer nor for a lock another activation holds. A switch at a wait or at an activation's end is free, and `Env` and `Data` choices never preempt. The first choice tried is always the non-preempting one.
- **Why:** matches the spec's bounds language ("1 preemption") and finds witnesses with the fewest preemptions first.
- **Source:** [loom `execution.rs` L163-L200][loom-exec].
- **Enforced by:** unit tests on the counter; the report-jobs witness shows exactly one preemption.

#### V11. Zero-time cycles come from the current path

- **Rule:** a configuration, budgets and last-run activation included, revisited on the current DFS path is a zero-time cycle; one revisited off the current path is pruned. The step also ends a firing in which an activation comes back to a node with no choice between.
- **Why:** one mechanism gives both pruning and cycle detection; a cycle through a `data` choice (a loop that is chosen not to turn and leads back to itself) shows only across firings.
- **Source:** [PEx `ExplicitSearchScheduler.java` L249-L290][pex-cycle].
- **Enforced by:** corpus model `zero-time-cycle`; `search/tests.rs::zero_time_cycle_on_the_current_path`.

#### V12. Every loop has a hard cap

- **Rule:** search, minimization and replay loops each enforce a bound in code and return a `bound-exceeded` outcome when it is hit, never loop on.
- **Why:** a mutated loop bound then fails fast instead of hanging the mutation run ("put a limit on everything").
- **Source:** [TigerBeetle style][tb-style]; [loom branch cap][loom-path].
- **Enforced by:** limit tests ([T13](testing.md#t13-test-every-limit-at-its-edges)); cargo-mutants timeouts.

#### V13. Sampling is seeded and optional

- **Rule:** sampled search, if built, is a `Chooser` of under ~50 lines over a hand-written SplitMix64 or PCG seeded from the run file; the core never reads entropy, and the CLI prints any seed it picks.
- **Why:** reproducibility; Stateright carries a FIXME about `StdRng` changing between versions.
- **Source:** [Stateright `simulation.rs` L46-L48][sr-rng]; [Shuttle `Pcg64Mcg`][sh-pct].
- **Enforced by:** clippy `disallowed-methods` (G4); test that the same seed gives a byte-identical report.

#### V14. The minimizer deletes one choice at a time

- **Rule:** a round of the minimizer tries deleting each choice in turn, left to right. It runs the rest on the shared run loop within the search bounds: a stored choice the bounds offer fires and one they do not is skipped, then the first choice they offer, the non-preempting one first, until the run is as long as the rest. It keeps the deletion while the run still ends in the same violation, its whole identity (outcome, state variable, from, to, writing effect), so a witness cannot shrink into another violation's; the run's choices become the witness, always shorter. Rounds repeat until one deletes nothing, within the round cap `max_rounds`; at the cap it gives the shortest witness found as `Exceeded`, and `explore` reports the cap as `bound exceeded` unless a search cap ended it first. The input and the result are both replayed to all `matched` and the violation. The first deletion that reproduces is kept: candidates are not ranked.
- **Why:** no studied checker ships a shrinker; proptest's delete-element phase is the simplest proven loop.
- **Source:** [proptest `VecValueTree::simplify`, `collection.rs` L591-L650][pt-vec]; [proptest shrink loop, `runner.rs` L769-L880][pt-runner].
- **Enforced by:** property tests in `minimize/tests.rs` on the tiny and generated models over search's witnesses as found and random runs (output still ends in its violation, is no longer than input, and is a fixpoint); `unrelated_run_before_the_claim_race_is_deleted` on report-jobs; `witness_cannot_shrink_into_another_violation`; the round cap tested at, below and above what a witness needs; snapshot of the report-jobs minimal witness.

#### V15. No partial-order reduction in version one

- **Rule:** search has no partial-order reduction unless report-jobs bounds prove too slow. If it is added, it is sleep sets over static footprints and ships with a differential test: the same set of `(outcome kind, node)` with it on and off, on every corpus model and on generated tiny models, with both state counts pinned.
- **Why:** "activations run until they wait" plus the visited set already merge most reorderings; loom's DPOR is coupled to its runtime, and no studied project tests a reduction against full search. Accepted and written into spec 12.3.
- **Source:** [loom DPOR, `execution.rs` L134-L160][loom-dpor]; [Stateright 2pc counts with and without symmetry][sr-2pc].
- **Enforced by:** reviewer; the differential test, if a reduction is added.

### Scope and build

#### V16. The core builds for WebAssembly

- **Rule:** the library builds for `wasm32-unknown-unknown` with no file system, clock, thread or environment access; bounds replace time limits; the CLI's dependencies are behind the `cli` feature.
- **Why:** spec 3 and 8: the viewer runs models in the browser. Stateright, Shuttle and loom all read environment variables or wall clocks in their checkers.
- **Source:** [Shuttle `seed_from_env`][sh-pct]; [loom `LOOM_MAX_*`][loom-lib].
- **Enforced by:** waits for a viewer (spec 13, Later): until then there is no `cli` feature and no WebAssembly job, and the reviewer checks that the library keeps no file, clock, thread or environment access outside `cli.rs` and `main.rs`; clippy `disallowed-methods` (G4). With a viewer comes the CI job `cargo build -p mentalvm --lib --no-default-features --target wasm32-unknown-unknown`.

#### V17. Run files are JSON

- **Rule:** run files and reports are JSON through `deny_unknown_fields` types; a run file is written as indented JSON with a final newline, read in any layout, and round-trips byte for byte. A run file holds a message chain up to 39 activations deep, the most serde_json's reader nests (128 levels) in every choice: an `answer`'s activation and a row sit one level deeper than a move's; the CLI reads each run file back before it renames it into place and reports a deeper chain as an error naming that bound. A witness's file name is one path component: the slugs of its violation's identity, cut to fit 255 bytes, and a hash of the whole identity.
- **Why:** the no-YAML decision ([G13](README.md#g13-json-out-toml-in-no-yaml)); spec 12.6 now shows a JSON run file. A violation's values are text from the analyzed code, so a name made of them alone could leave `.mental/runs/` or collide.
- **Source:** owner decision; spec 12.6.
- **Enforced by:** property tests in `run/tests.rs` of the round trip, of the reader on random, cut-off and changed text and on the compact layout ([T11](testing.md#t11-fuzz-only-readers-of-outside-input), in place of a cargo-fuzz target), and of witness file names; a unit test of the 39-activation chain in every choice that holds a message.

#### V18. Version one scope

- **Rule:** version one has concrete `run`, bounded-exhaustive `explore`, `replay` and the minimizer. No threads, no PCT, no symmetry reduction, no fingerprint modes, no web explorer, no checkpoint files.
- **Why:** these are exactly where the studied checkers grew (P's strategies alone are about 3,770 lines).
- **Source:** [Stateright `checker.rs`][sr-checker]; [Shuttle schedulers][sh-schedulers]; [P strategies][p-strategies].
- **Enforced by:** reviewer; dependency allowlist (tidy test `dependencies_justified`).

### Tests (beyond [testing.md](testing.md))

#### V19. One scenario test per step rule

- **Rule:** each rule of spec 12.1 (an unhandled message is a model gap, every write is checked against the lifecycle, an activation runs until it waits, run-time IDs are derived from the creating step) has a tiny fixture model and an inline snapshot of its trace, one step per line.
- **Why:** hand-written scenarios cover what random search reaches slowly.
- **Source:** [TigerBeetle VOPR scenario tests][tb-vopr].
- **Enforced by:** unit tests in `step/tests.rs`.

#### V20. A corpus of bug and correct models

- **Rule:** `tests/corpus/{bug,correct}/<name>/` holds a model, its bounds and an insta snapshot of outcome, minimal witness and counts (configurations, transitions, maximum depth). Every outcome kind has at least one bug model, correct models must report "none within bounds", and every bug fixed in `mentalvm` adds a corpus case.
- **Why:** known-bug corpora with golden counts are how P, TLC and Stateright test themselves.
- **Source:** [P regression tests][p-regression]; [TLC `TLC_STATS` assertions][tlc-stats].
- **Enforced by:** CI; reviewer checklist item "bug fix adds a corpus case".

#### V21. Witnesses are checked by replay

- **Rule:** `reproduce(program, schedule, bounds, violation)` in `minimize.rs` replays a witness and accepts it if every choice is `matched` and the run ends in that violation, the check the minimizer makes of its input and result; tests use it alongside snapshots, the corpus test on every witness search writes, and search's tests also check that the bounds offer each choice of a witness.
- **Why:** a legitimate change in search order shows up as a reviewed snapshot diff, not as a false correctness failure.
- **Source:** [Stateright `assert_discovery`, `checker.rs` L534-L560][sr-discovery].
- **Enforced by:** `reproduce`, in the minimizer and the corpus test.

#### V22. Replay round trips gate CI

- **Rule:** for every corpus witness, explore, serialize the run file, parse it, replay it: all choices `matched`, same outcome. report-jobs after the row-lock fix (`with_for_update=True` on the claim's read) replays each stored claim-race schedule to `infeasible` at the second activation's read, and a fresh `explore` with the same bounds finds no claim race; a deletion test yields `infeasible`.
- **Why:** spec 12.3 and F-S11; Shuttle's round-trip tests are `#[ignore]`d today because replay broke unnoticed.
- **Source:** [Shuttle `tests/basic/replay.rs` L32-L51][sh-replay-tests].
- **Enforced by:** CI; tidy test `no_should_panic_or_ignore`.

#### V23. Determinism and differential checks

- **Rule:** every strategy runs twice in-process on the corpus with byte-identical serialized output; a naive recursive enumerator over `enabled` and `fire` (no visited set, no minimization), kept in a `tests.rs`, reaches the same set of `(outcome kind, node)` as `explore` on tiny generated models; every sampled run's outcome lies in the exhaustive outcome set.
- **Why:** every runtime checker studied ships a nondeterminism detector because it bites; clever search needs a dumb oracle.
- **Source:** [Shuttle nondeterminism checker][sh-nondet]; [wasmtime differential oracles][wt-oracles].
- **Enforced by:** `tests/determinism.rs`, CI-gating; property tests.

#### V24. Properties and pinned counts

- **Rule:** property tests over generated small models check that `fire` never panics, every element of `enabled` fires, and `run` with a replay chooser reproduces any schedule `explore` produced. Exact explored-state counts are pinned in inline snapshots for 3 to 5 named tiny models.
- **Why:** pinned counts make speed-only changes visible to tests and to mutants.
- **Source:** [Stateright pinned `unique_state_count`][sr-bfs]; [Shuttle DFS iteration counts][sh-dfs-tests].
- **Enforced by:** property tests; inline snapshots.

#### V25. The core is tested on the target that ships

- **Rule:** the replay and determinism tests also run on the WebAssembly target.
- **Why:** release and wasm builds differ (overflow checks, `debug_assert!`, target); fingerprints or ordering that differ between native and wasm would break the viewer.
- **Source:** [SQLite as-delivered testing][sqlite-testing].
- **Enforced by:** waits for a viewer, with V16's WebAssembly job (wasmtime or wasm-bindgen-test runner; choose in the first spike).

[sr-model]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/lib.rs#L158-L179
[sr-state]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/actor/model_state.rs#L15-L23
[sr-cow]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/actor/model.rs#L402-L450
[sr-noop]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/actor/model.rs#L418-L440
[sr-sort]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/actor/model.rs#L342-L386
[sr-path]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker/path.rs#L21-L90
[sr-dfs]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker/dfs.rs#L31
[sr-rng]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker/simulation.rs#L46-L48
[sr-discovery]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker.rs#L534-L560
[sr-checker]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker.rs
[sr-2pc]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/examples/2pc.rs#L183-L198
[sr-bfs]: https://github.com/stateright/stateright/blob/ab8c8be9341505e0f71edbe5dd88ed275bd976a4/src/checker/bfs.rs#L450
[sh-sched]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle-engine/src/scheduler/mod.rs#L75-L100
[sh-replay]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle-schedulers/src/replay.rs
[sh-replay-tests]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle/tests/basic/replay.rs#L32-L51
[sh-pct]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle-schedulers/src/pct.rs#L50
[sh-nondet]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle-schedulers/src/uncontrolled_nondeterminism.rs
[sh-schedulers]: https://github.com/awslabs/shuttle/tree/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle-schedulers/src
[sh-dfs-tests]: https://github.com/awslabs/shuttle/blob/72bdbdb612c2311905c84bbc73d59f12a5b17e43/shuttle/tests/basic/dfs.rs#L30-L279
[p-unhandled]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PChecker/CheckerCore/Runtime/StateMachines/StateMachine.cs#L1043-L1070
[p-step]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PChecker/CheckerCore/SystematicTesting/Traces/ScheduleStep.cs
[p-dfs]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PChecker/CheckerCore/SystematicTesting/Strategies/Exhaustive/DFSStrategy.cs
[p-replay]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PChecker/CheckerCore/SystematicTesting/Strategies/Special/ReplayStrategy.cs#L93-L107
[p-strategies]: https://github.com/p-org/P/tree/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PChecker/CheckerCore/SystematicTesting/Strategies
[p-regression]: https://github.com/p-org/P/tree/260da928f67569ca7a8c0039a02d0bad7cde6096/Tst/RegressionTests
[pex-stepstate]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PEx/src/main/java/pex/runtime/scheduler/explicit/StepState.java
[pex-create]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PEx/src/main/java/pex/runtime/scheduler/explicit/ExplicitSearchScheduler.java#L552-L568
[pex-cycle]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PEx/src/main/java/pex/runtime/scheduler/explicit/ExplicitSearchScheduler.java#L249-L290
[pex-caching]: https://github.com/p-org/P/blob/260da928f67569ca7a8c0039a02d0bad7cde6096/Src/PEx/src/main/java/pex/runtime/scheduler/explicit/StateCachingMode.java
[loom-exec]: https://github.com/tokio-rs/loom/blob/9d549cd5357a5485900f4c53951fc1726319659f/src/rt/execution.rs#L163-L200
[loom-dpor]: https://github.com/tokio-rs/loom/blob/9d549cd5357a5485900f4c53951fc1726319659f/src/rt/execution.rs#L134-L160
[loom-path]: https://github.com/tokio-rs/loom/blob/9d549cd5357a5485900f4c53951fc1726319659f/src/rt/path.rs
[loom-lib]: https://github.com/tokio-rs/loom/blob/9d549cd5357a5485900f4c53951fc1726319659f/src/lib.rs#L271-L291
[tlc-fp]: https://github.com/tlaplus/tlaplus/blob/d8fb231de4e4b5d02c1b2ed1ac759c086f694021/tlatools/org.lamport.tlatools/src/tlc2/tool/ModelChecker.java#L962-L972
[tlc-stats]: https://github.com/tlaplus/tlaplus/blob/d8fb231de4e4b5d02c1b2ed1ac759c086f694021/tlatools/org.lamport.tlatools/test/tlc2/tool/EvalExceptionLivenessTest.java#L50-L51
[pt-vec]: https://github.com/proptest-rs/proptest/blob/70cf37d46b7d83393b6ed94c611f8c52209f585d/proptest/src/collection.rs#L591-L650
[pt-runner]: https://github.com/proptest-rs/proptest/blob/70cf37d46b7d83393b6ed94c611f8c52209f585d/proptest/src/test_runner/runner.rs#L769-L880
[tb-style]: https://github.com/tigerbeetle/tigerbeetle/blob/a2a3c7064519e08233abe26c54a43fca2f9ad9bc/docs/TIGER_STYLE.md
[tb-vopr]: https://github.com/tigerbeetle/tigerbeetle/blob/a2a3c7064519e08233abe26c54a43fca2f9ad9bc/docs/internals/vopr.md
[wt-oracles]: https://github.com/bytecodealliance/wasmtime/blob/c52bc6d8fc7ebf2ba3f7e39ab3203a3c13c1d272/crates/fuzzing/src/oracles.rs#L460-L604
[sqlite-testing]: https://www.sqlite.org/testing.html
