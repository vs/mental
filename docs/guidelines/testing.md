# Testing playbook

How Mental is tested, at a cost a one-person project can carry: every branch taken both ways, every failure path forced, every reader property-tested, every limit tested at its edges. Crate-specific tests are in each crate's file: [model](model.md), [extract](extract.md), [mentalc](mentalc.md), [mentalvm](mentalvm.md), [mentaldbg](mentaldbg.md). Snapshots use **insta** (inline snapshots, `insta_cmd` for the CLI); expect-test is never added beside it.

## Test layers

| Layer | Where | What | Budget |
|---|---|---|---|
| Unit | `src/<module>/tests.rs`, declared as `#[cfg(test)] mod tests;` | one behavior per test, through the module's `check` helper | < 10 ms each |
| Crate API | `<crate>/tests/*.rs` | public behavior, fixtures under `tests/data/` and `tests/fixtures/` | < 100 ms each |
| Property and differential | `tests.rs`, or `tests/props.rs` for public properties | round trips, canonical forms, oracle agreement | 256 cases by default |
| CLI and MCP | `mentalc/tests/cli.rs`, `mentalvm/tests/cli.rs`, `mentaldbg/tests/cli.rs`, `mentaldbg/tests/mcp.rs` | the real binary on a temporary copy of a fixture project | < 1 s each |
| Acceptance | `extract/tests/`, `mentalc/tests/report_jobs.rs`, `mentalvm/tests/report_jobs.rs`, `mentaldbg/tests/r8.rs` | report-jobs end to end against the hand-written reference | heavy parts only under `RUN_SLOW_TESTS` |

## The `check` helper

Each module with tests has one `#[track_caller] fn check` (or a few, one per output it renders); every test is one call to it plus one expected output, usually an inline snapshot in the test. The helper is the only place that knows the API under test, so an API change touches one function, not a hundred tests. The inline snapshot sits in the test, because insta ties each inline snapshot to where its macro is written.

## Rules

### T1. Where tests live

- **Rule:** unit tests live in a `tests.rs` beside their module (`#[cfg(test)] mod tests;`), never in an inline `mod tests { ... }` block; public behavior is tested in `<crate>/tests/`.
- **Why:** one obvious place to look, and production files stay short.
- **Enforced by:** reviewer.

### T2. One check helper per module

- **Rule:** a test is one call to the module's `check` helper and one expected output; tests do not call internals, and each test checks one behavior and is named after it.
- **Why:** readable, data-driven and cheap to add; refactoring the API touches one function.
- **Enforced by:** reviewer.

### T3. Minimal fixtures with meaningful folders

- **Rule:** fixtures are minimal: inline raw strings up to about 30 lines, otherwise files in a folder that states the expectation (`extract/tests/data/{ok,err,decoy,editable}/`, `extract/tests/fixtures/<category>/`, `mentalvm/tests/corpus/{bug,correct}/`). Every fixture file is used by some test.
- **Why:** less to read and faster to run; the folder states the expectation.
- **Enforced by:** reviewer.

### T4. No ignore, should_panic only for an invariant

- **Rule:** no `#[ignore]`; assert the `Err` or `None` a failure returns. `#[should_panic(expected = "...")]` appears only to show that an invariant's `expect` or `assert!` fires, with `expected` naming the invariant. For a known wrong behavior, assert the current behavior and add a `FIXME` comment.
- **Why:** a panic on input is a bug, and an ignored test rots.
- **Enforced by:** reviewer.

### T5. Snapshots with insta, reviewed and never orphaned

- **Rule:** snapshot only human-readable renderings (sorted JSONL, rendered diagnostics, traces one step per line), never the `Debug` output of internal types. Prefer inline snapshots (`@"..."`); use `.snap` files only for large outputs; CLI tests use `insta_cmd` with filters for temporary paths and versions.
- **Why:** snapshots stay stable under refactors, and changes are reviewed in the diff.
- **Enforced by:** `cargo test` fails on a changed snapshot; CI's "Checks left the tree unchanged" step fails on a pending `.snap.new`; reviewer.

### T6. The golden is never a snapshot

- **Rule:** the hand-written reference models at `examples/report-jobs/model/` and `examples/report-jobs-java/model/` are specifications: tests compare against them with a plain helper that prints the first differing lines, and no snapshot tool, `--update` flag or test writes into `examples/`.
- **Why:** a golden that tooling can rewrite stops being a specification and becomes an observation.
- **Enforced by:** CI's "Checks left the tree unchanged" step; reviewer.

### T8. Property tests are reproducible

- **Rule:** randomized tests use proptest only; `proptest-regressions/` files are committed; no other source of randomness appears in tests. Every reader and writer has a round-trip property (`read(write(x)) == x`, and `write(read(b)) == b` on canonical bytes).
- **Why:** a failure seen once can be replayed forever.
- **Enforced by:** CI's "Checks left the tree unchanged" step catches an uncommitted regression file; reviewer.

### T9. Enumerate small domains

- **Rule:** where the input space is small, enumerate it instead of sampling it: every guard set over a few predicates, every schedule of a small model within its bounds.
- **Why:** exhaustive in the literal sense, at low cost, with no flakiness.
- **Enforced by:** reviewer.

### T10. Clever code has a dumb oracle

- **Rule:** each non-trivial algorithm has a short reference implementation inside its module's `tests.rs` and a differential test against it: `enumerate` for the search (`mentalvm/src/search/tests.rs`), `walk` for the guard checks (`mentalc/src/stage4/checks/tests.rs`). Tests verify witnesses, not only verdicts: a reported gap satisfies no guard, and a reported violation replays into the violation.
- **Why:** an independent oracle catches what hand-picked cases miss, and keeping it in `tests.rs` keeps it out of the shipped code and the coverage report.
- **Enforced by:** reviewer.

### T11. Property-test every reader of outside input

- **Rule:** each reader of outside input (the JSONL model reader and the guard parser, Python source to facts, the LLM answer parser, the run-file reader, the journal reader, the MCP line parser) has a property test on random, cut-off and changed input whose oracle is "no panic, plus a round trip or idempotence check". There is no cargo-fuzz setup; a fuzz target is added when a reader needs more than property tests find.
- **Why:** outside input is where crashes live.
- **Enforced by:** reviewer.

### T12. Inject faults through seams that already exist

- **Rule:** inject LLM failures through the `Backend` trait: the replay backend, and `Countdown` in `mentalc/tests/stage4.rs`, which fails call k (a failed attempt, a backend error, a lost answer or a stray one), swept over every k up to a dry run's call count, with a consistency check after each run. File I/O faults use real temporary directories (missing file, read-only directory, truncated cache entry). No `Fs` trait, no `cfg(test)` branch in production logic, no mocking crate.
- **Why:** SQLite's countdown method without adding production complexity; `mentalvm` needs none of this, because its faults (drop, duplicate, timeout) are choices the search enumerates.
- **Enforced by:** the sweep; diff coverage shows unforced error paths.

### T13. Test every limit at its edges

- **Rule:** every limit (search bounds, depth, repair cap, guard-check cap, retry count) is tested just below, at and just above its value, and every loop has a hard cap that ends with an error or a `bound-exceeded` outcome.
- **Why:** off-by-one bugs live at limits, and caps turn a hang into a fast failure.
- **Enforced by:** reviewer.

### T14. A fix starts with a failing test

- **Rule:** a bug fix adds, in the same change, a test that fails without the fix.
- **Why:** a bug is not fixed until a test shows it.
- **Enforced by:** reviewer.

### T15. Invariants are asserted in the code

- **Rule:** internal invariants are `assert!` or `.expect("<the invariant>")`, placed where data crosses a boundary (before writing and after reading); there are no soft assertions, no `catch_unwind` and no panic hook. A branch no test can reach is deleted or replaced by an assertion.
- **Why:** assertions multiply what tests find; soft assertions exist for long-running servers, not batch tools.
- **Enforced by:** reviewer; tests run on a debug build.

### T16. Mutation testing on the diff

- **Rule:** cargo-mutants is not run yet. When it is, it runs `--in-diff` on the pull request's diff, and a mutant skipped on purpose has a reason and a row in the Exceptions table of [CONTRIBUTING.md](../../CONTRIBUTING.md#exceptions).
- **Why:** coverage shows code ran; mutants show behavior was checked.
- **Enforced by:** reviewer.

### T17. Full coverage of every change

- **Rule:** every changed line and branch is covered, measured by `cargo llvm-cov --branch` on the pinned nightly; test code (`tests/`, `tests.rs`) is outside the report.
- **Why:** a branch no test takes is a branch nobody knows works.
- **Enforced by:** CI's coverage step and `diff-cover` at 100%. What the report counts is [measured below](#branch-coverage-of-assertions-settled).

### T18. Deterministic and hermetic

- **Rule:** tests never read the clock, the network or a real LLM; time-dependent code takes `now` as a parameter; each crate has a test that runs its main output twice and requires byte-identical bytes. CI has no API key and no network beyond fetching crates; the tests that need the report-jobs environment made with `uv` run only under `RUN_SLOW_TESTS`, and the one that calls a real LLM only under `RUN_LLM_TESTS`.
- **Why:** a flaky test breaks trust in every other.
- **Enforced by:** determinism tests; reviewer.

### T19. A speed budget

- **Rule:** the workspace `cargo test` on a debug build stays under about 15 s, no single test takes over 1 s, and heavy tests (the report-jobs acceptance runs, the extract site sweeps, the level-check sweep) run only when `RUN_SLOW_TESTS` is set, which CI does not set. Every dependency builds with `opt-level = 3` in the dev profile (`[profile.dev.package."*"]`); the workspace's own crates stay unoptimized, with their assertions on.
- **Why:** a slow suite stops being run. ty answered every call of report-jobs in 9.6 s on a plain debug build and in 0.9 s with optimized dependencies, for a clean build of `extract` in 138 s instead of 45 s.
- **Enforced by:** reviewer; the `opt-level` setting in the root `Cargo.toml`.

### T21. Test what ships

- **Rule:** the report-jobs acceptance tests also run on a `--release` build, and `mentalvm`'s replay and determinism tests also run on the WebAssembly target once it exists ([V25](mentalvm.md#v25-the-core-is-tested-on-the-target-that-ships)).
- **Why:** release builds differ (overflow checks, `debug_assert!`, the target).
- **Enforced by:** run by hand before a release, under `RUN_SLOW_TESTS`; there is no release or wasm CI job.

## Branch coverage of assertions (settled)

Measured on 2026-11-19 with `cargo llvm-cov --branch` 0.9.1 on nightly-2026-11-10, the setup CI uses:

- `assert!`, `debug_assert!`, `assert_eq!` and `.expect()` add no line and no branch to the report, on one line or several. T15 and T17 do not conflict: assert freely, with no `debug_assertions` switch or `#[coverage(off)]` helper.
- The error side of `?` counts only when it starts the first code region of its line, as on the last line of a method chain rustfmt split (`.sum::<Result<u16, _>>()?;`). That line shows 0 hits and fails diff coverage until a test forces the error, which is the rule working. Anywhere else, as in `let n: u32 = s.parse()?;`, coverage cannot see the error side, so the reviewer checks that a test forces it.
- A `?` whose error cannot happen is not a failure path. It is an invariant, written as `.expect("<the invariant>")`.
