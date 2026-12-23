# Contributing

## Working with alpha

- `/alpha:install` adopted this repo on `alpha/adopt`; run again, it carries out the next step of `docs/alpha/adoption.md` while one is left.
- `/alpha:update [request]` keeps it current: with no request it brings alpha's files to the installed kit; with one it adds or changes a component or a setup answer, or settles a product area (`/alpha:update performance`).
- `/alpha:do <task>` works a task on the light track: by a playbook, straight into the work, with no spec files.
- `/alpha:brainstorm <task>` starts the full track: research and a design spec the user approves, then `/alpha:plan` writes the plan and `/alpha:execute` builds it and runs the principles review, or `/alpha:autopilot` builds it in the background and asks its questions at the end.
- `/alpha:hooks-off` switches alpha's hooks off and `/alpha:install` switches them back on; `/alpha:purge` removes alpha in one commit.

## One-time setup

```sh
git config core.hooksPath .claude/alpha/githooks
```

Then set up each component:

- `model`: `cd model && cargo fetch --target host-tuple`
- `extract`: `cd extract && cargo fetch --target host-tuple`
- `mentalc`: `cd mentalc && cargo fetch --target host-tuple`
- `mentalvm`: `cd mentalvm && cargo fetch --target host-tuple`
- `mentaldbg`: `cd mentaldbg && cargo fetch --target host-tuple`

## Components

Layout: monorepo.

| Name | Path | Kind | Stack | Traits |
|---|---|---|---|---|
| model | model | library | rust | nontrivial_logic |
| extract | extract | library | rust | nontrivial_logic |
| mentalc | mentalc | cli | rust | network_calls, nontrivial_logic |
| mentalvm | mentalvm | cli | rust | nontrivial_logic |
| mentaldbg | mentaldbg | cli | rust | nontrivial_logic |

Components communicate with each other; keep their contract explicit.

Not code: `examples/`, `extract/tests/fixtures/`, `extract/tests/data/`: examples, fixtures and reference data. No format, lint, duplication, dead-code, test or docs rule and no principles review applies there; the secrets scan and the repository's text checks (spelling, Markdown, links) still do.

### Tool choices

- rust: rustfmt, clippy, cargo-llvm-cov, cargo-machete, cargo-insta. Commands: `cargo fetch --target host-tuple`, `cargo test`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo fmt`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py model extract mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py extract mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentalvm extract mentalc mentaldbg && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentaldbg extract mentalc && cargo machete`. Its components form one workspace at the repository root (`Cargo.toml`, `clippy.toml`, `rust-toolchain.toml`, one lockfile); each command covers the component it runs in

## Checks

```sh
mise install
mise run check
```

`mise install` installs the pinned tools; `mise run check` runs every component's checks and the repository checks below, the same as CI.

The principles in `docs/alpha/principles.toml` name them in `checked_by` as `ci:<name>`: a name in the table is that check, and `ci:tree` is when every CI job ends by checking that the checks left the tree unchanged; `ci:diff-coverage` is when a pull request's job fails when its tests cover less of the changed lines than `testing.diff_coverage`.

| Check | What it checks | Runs |
|---|---|---|
| actions | GitHub Actions workflows (jactionlint) | pull request, at Stop |
| secrets | Secrets in the working tree (betterleaks) | pull request |
| vulns | Known vulnerabilities in locked dependencies (osv-scanner) | pull request, weekly |
| typos | Spelling in code and docs (typos) | pull request, at Stop |
| markdown | Markdown style (rumdl) | pull request, at Stop |
| links | Relative links in docs resolve (lychee) | pull request, at Stop |
| links-online | Links to other sites still work (lychee) | weekly |
| agent-config | CLAUDE.md and .claude/ configuration (agnix) | pull request, at Stop |
| consistency | Exceptions rows, opt-outs, claimed enforcement, the docs map, citations, the glossary's words and requirement ids match the code | pull request, at Stop |
| duplication | A pull request adds no copy of a block of code (jscpd) | pull request |
| review-dates | Scanner ignores past their review date | pull request, weekly |
| toolchain | Pinned tools that have a newer release | weekly |

`mise run coverage:diff` checks locally what `ci:diff-coverage` checks, against origin/main: it runs the coverage of each component the gate covers (`model`, `extract`, `mentalc`, `mentalvm`, `mentaldbg`), then diff-cover on the changed lines. diff-cover is pinned in `mise.toml`, with the uv that mise installs it with.

## Commit convention

Conventional commits: `type(scope): description`.

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `build`, `chore`, `perf`, `ci`, `revert`
- Scopes: `model`, `extract`, `mentalc`, `mentalvm`, `mentaldbg`, `spec`, `guidelines`, `examples`, `resolution`, `glossary`, `findings`, `report-jobs`, or another area the commit touches
- The description is at most 50 characters, imperative, with no trailing period; it may start lowercase, e.g. with the symbol it changes.
- Body lines wrap at 72 characters.

## Testing

| Component | Levels |
|---|---|
| model | unit, contract |
| extract | unit, contract |
| mentalc | unit, integration, end-to-end, contract |
| mentalvm | unit, integration, end-to-end, contract |
| mentaldbg | unit, integration, end-to-end, contract |

Unit tests sit in a `tests.rs` beside the module they test (`#[cfg(test)] mod tests;`), and behavior through the public API in `<crate>/tests/*.rs`, one file per level or area; Cargo finds no test in a deeper folder of `tests/`.

A test that covers an acceptance check is named for its requirement: `test_R1_<words>` in Python, `test_r1_<words>` in Rust, a title that starts with `R1` and a space in TypeScript, so each check in docs/alpha/specification.md traces to a test. An `F<n>` or `D<n>` at the start of a test's doc comment cites an acceptance check or decision of the feature spec of the milestone that added the test (`git blame` names it); those specs were folded into the specification, and they are read at commit 25b267c under `docs/alpha/features/`.

### Exhaustive testing

This project is tested exhaustively, on the model of [SQLite's testing](https://www.sqlite.org/testing.html). The reviewer holds every change to it, and a pull request must cover every line and branch it changes.

- **Every branch, both ways.** Delete a branch no test can reach, or replace it with an assertion.
- **Every failure, forced.** Inject the failure in a test: a failed allocation, read or write, a timeout, a crash between two writes.
- **Outside input is fuzzed.** Whatever parses input from outside gets a fuzz or property-based test.
- **Limits on both sides.** Test each limit at, just below and just above its value.
- **A bug fix starts with its test.** Write the test that fails without the fix first.
- **Invariants are asserted** in the code, not only in tests.
- **Test what ships.** Run the tests on the build users get.

## Documentation

alpha's docs (the specification, the principles, the dependency log) live in `docs/alpha/`. There is no user-facing documentation.

| When these change | Update |
|---|---|
| `model/src/lib.rs`, `model/src/id.rs`, `model/src/record.rs`, `model/src/record/**`, `model/src/anchor.rs`, `model/src/guard.rs`, `model/src/diagnostic.rs` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |
| `extract/src/lib.rs`, `extract/src/build.rs`, `extract/src/build/**` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |
| `extract/src/python/resolve.rs`, `extract/src/pack.rs`, `extract/src/pack/**` | `docs/resolution.md`, `docs/specification.md`, `docs/specification/**` |
| `mentalc/src/cli.rs` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |
| `model/Cargo.toml` | `docs/guidelines/model.md` |
| `extract/Cargo.toml` | `docs/guidelines/extract.md` |
| `mentalc/Cargo.toml` | `docs/guidelines/mentalc.md` |
| `mentalc/src/build.rs`, `mentalc/src/repo.rs`, `extract/src/python/sites.rs` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |
| `mentaldbg/Cargo.toml` | `docs/guidelines/mentaldbg.md` |
| `mentaldbg/src/cli.rs`, `mentaldbg/src/command.rs`, `mentaldbg/src/mcp.rs` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |
| `mentalvm/Cargo.toml` | `docs/guidelines/mentalvm.md` |
| `mentalvm/src/cli.rs`, `mentalvm/src/run.rs` | `docs/specification.md`, `docs/specification/**`, `docs/glossary.md` |

The Stop hook blocks a change to these paths that leaves the docs untouched.

## Branching

Feature branches: short-lived branches merged into main through pull requests, each leaving the checks green. Before opening a pull request, rebase the branch on main into small, ordered commits and push it with --force-with-lease; the hooks block a plain --force and any rewrite of main.

Claude runs the principles reviewer and each changed component's full test suite before its work reaches main: a push to main, or merging a pull request. People can push by hand.

## Build, CI and hosting

### CI

GitHub Actions runs `.github/workflows/ci.yml` on every push to main and every pull request: one job per component, running its checks in order.

| Component | Checks |
|---|---|
| model | `cargo fetch --target host-tuple`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py model extract mentalc mentaldbg mentalvm && cargo machete`, `cargo test` |
| extract | `cargo fetch --target host-tuple`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py extract mentalc mentaldbg mentalvm && cargo machete`, `cargo test` |
| mentalc | `cargo fetch --target host-tuple`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py mentalc mentaldbg mentalvm && cargo machete`, `cargo test` |
| mentalvm | `cargo fetch --target host-tuple`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py mentalvm extract mentalc mentaldbg && cargo machete`, `cargo test` |
| mentaldbg | `cargo fetch --target host-tuple`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py mentaldbg extract mentalc && cargo machete`, `cargo test` |

### Artifacts and hosting

| Component | Artifact | Hosting |
|---|---|---|
| model | none | - |
| extract | none | - |
| mentalc | binary | - |
| mentalvm | binary | - |
| mentaldbg | binary | - |

### Environments

None: nothing is deployed.

Hosting is decided and documented here; alpha creates no cloud resources and no deploy jobs.

## Releases

Semantic versioning (MAJOR.MINOR.PATCH): a breaking change bumps MAJOR, a new feature MINOR, a fix PATCH.

One version for the whole repository.

Changes are recorded in [CHANGELOG.md](CHANGELOG.md) under Unreleased as they land, and moved under the version at release.

### Cutting a release

Tag vX.Y.Z on main after updating CHANGELOG.md; the mentalc binary is built with cargo build --release. Publishing binaries is set up when distribution is decided.

## Security

### Secrets

Nothing is deployed.

Locally, secrets live in `.env` files, which git ignores; never commit them. Claude can't edit them, and the Stop hook blocks a change that adds a secret to the repository.

### Protected paths

Claude can't edit these. Lockfiles change only through the package manager; change the others by hand.

- `**/.env`
- `**/.env.*`
- `**/*.pem`
- `**/*.key`
- `Cargo.lock`

## Exceptions

A check skipped or loosened in one place, or a baseline loosened, needs a row here naming the path and the check, with the reason; the checks look for it.

| Path | Check | Reason |
|---|---|---|
| `mentalc/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: stdio, the current directory and the environment (`MENTAL_HOME`, `HOME`, `PATH`, `ANTHROPIC_API_KEY`) ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines/README.md#g12-exit-codes-and-a-thin-main)) |
| `mentalvm/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: locks stdout and reads the current directory ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalvm/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines/README.md#g12-exit-codes-and-a-thin-main)) |
| `mentalvm/src/cli.rs` | `clippy::disallowed_methods` | reads the model and the run file it is given, and writes `.mental/runs/` ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentaldbg/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: stdin, stdout and the current directory ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentaldbg/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines/README.md#g12-exit-codes-and-a-thin-main)) |
| `mentaldbg/src/cli.rs` | `clippy::disallowed_methods` | reads `.mental/`, the run file it is given and the names in `.mental/runs/`; holds the session lock and appends to the journal; runs `mentalc` for the task tools ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentaldbg/src/fixture.rs` | `clippy::disallowed_methods` | compiled only for the unit tests: reads `mentalvm`'s corpus models, as the rows for tests below allow ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/repo.rs` | `clippy::disallowed_methods` | the file-system edge ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/store.rs` | `clippy::disallowed_methods` | reads and writes the project store and the user store of packs ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/source.rs` | `clippy::disallowed_methods` | the build script reads the workspace's Rust source, through `source.rs`, to hash it into a pack's generator ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/cache.rs` | `clippy::disallowed_methods` | writes the answer cache under `.mental/` ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/ledger.rs` | `clippy::disallowed_methods` | appends the call ledger under `.mental/` ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/backend/api.rs` | `clippy::disallowed_methods` | the network edge of the `api` backend ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/backend/replay.rs` | `clippy::disallowed_methods` | reads the replay file ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/backend/agent_cli.rs` | `clippy::disallowed_methods` | spawns `claude` and makes its temp directory ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `extract/src/python/resolve/system.rs` | `clippy::disallowed_methods` | ty's read-only view of the project's files ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `**/tests/**` | `clippy::disallowed_methods` | tests make temp directories and read fixture files ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `**/tests.rs` | `clippy::disallowed_methods` | unit tests make temp directories and read fixture files ([G4](docs/guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)) |
| `mentalc/src/backend/api.rs` | `clippy::cast_precision_loss` | `Rates::cost` turns token counts into dollars as `f64`; a call's token counts stay far below 2^52, where `f64` is exact |
| `mentalc/src/stage4/tests.rs` | `dead_code` | the test types that derive `JsonSchema` are never built: only their schemas are read |
| `mentalc/tests/stage4.rs` | `clippy::permissions_set_readonly_false` | the test makes its own temp cache folder read-only to force a failed write, then writable again to show the next build recovers |
| `model/src/record/fact.rs` | `clippy::trivially_copy_pass_by_ref` | serde calls `skip_serializing_if` with a reference, so `is_false` takes `&bool` |
| `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the tests that need report-jobs' real environment run only under `RUN_SLOW_TESTS`: alpha generates CI from each stack's commands and cannot add `uv sync` to a Cargo workspace member's job without breaking the workspace. CI still checks report-jobs' IDs, kinds and anchors against the fixtures' environment, and every fixture outcome. Lifted when alpha can (owner choice, 2026-11-20) |
| `extract/tests/java_reference.rs` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the check of report-jobs-java's reference against javac and Maven runs only under `RUN_SLOW_TESTS`: it needs a JDK 25 and Maven's cache, which alpha's generated Cargo jobs cannot install either. CI still checks the reference's canonical form and anchors (`model/tests/reference.rs`). Lifted with the row above ([6.7](docs/specification/06-packs.md#67-java-sites), owner choice 2026-11-27) |
| `mentalvm/tests/report_jobs.rs` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | R6's acceptance builds fixed copies of report-jobs with `mentalc` and searches each, so it needs report-jobs' environment, like `mentalc/tests/report_jobs.rs`, and one search takes about 45 s and 10 GB in release; it runs only under `RUN_SLOW_TESTS`, its searches one at a time, on a release build as [T21](docs/guidelines/testing.md#t21-test-what-ships) asks: `cargo build --release --offline -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --test report_jobs`. A debug build runs it too, several times slower. Lifted with that test's row |
| `mentalvm/src/levels/tests.rs::l7_static_classes_match_cut_runs` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | experiment L7, the check that every instance cut from an explored run falls in a static class, walks every path of report-jobs under the sequential bounds plus one duplicated delivery, which takes about 19 s on a release build, past T19's 1 s a test; that form runs only under `RUN_SLOW_TESTS`: `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --lib l7_`. CI runs the fast form, without the duplicate (380 paths, under 0.2 s in debug), which makes the same checks: every instance in a static class, the counts, and the unreached classes ([findings, section V](docs/findings.md#v-cut-runs-against-static-classes-experiment-l7)) |
| `mentalc/tests/report_jobs.rs::test_r9_*` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the check that two builds of report-jobs by the user's `claude` write the same `.mental/` runs only under `RUN_LLM_TESTS`, with `RUN_SLOW_TESTS`: it spends tokens on a real LLM, so it runs by hand with the owner's yes. CI still checks the `agent-cli` backend against a fake `claude` (`mentalc/tests/agent_cli.rs`) |
| `mentaldbg/tests/cli.rs::the_lock_held_past_its_wait_is_an_error` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the check of the 5 s wait for the session lock ([13.1](docs/specification/13-mentaldbg.md#131-the-journal-and-the-session)) through the built `mentaldbg`, with the lock held by the test, so the test lasts the wait, about 5.5 s with its four actions waiting at once, past T19's 1 s a test. It runs in CI every time, not under `RUN_SLOW_TESTS`, and the wait has no seam to shorten it in tests |
| `mentaldbg/src/cli/tests.rs::a_search_s_open_takes_the_lock_again` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the check that `search --open` takes the session lock again after its search, with the lock held by the test between the search and the open, so the test lasts the spec's 5 s wait, about 5.1 s, past T19's 1 s a test. It is the only check that the open re-takes the lock; it runs in CI every time, not under `RUN_SLOW_TESTS`, and the wait has no seam to shorten it in tests ([13.2](docs/specification/13-mentaldbg.md#132-actions)) |
| `mentaldbg/tests/mcp.rs::a_hanging_mentalc_is_killed_and_reaped`, `mentaldbg/tests/mcp.rs::a_process_holding_mentalc_s_output_is_an_error_result` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | the checks that a `mentalc` past the task tools' limit is killed and reaped, and that one whose output a process it started still holds is refused at the limit, so each test lasts the `--task-timeout-ms` it passes, about 2 s, past T19's 1 s a test. 300 ms killed the fake shell before it wrote its pid files under the parallel load of `mise run check`, so 2 s. They run in CI every time, not under `RUN_SLOW_TESTS` ([13.3](docs/specification/13-mentaldbg.md#133-the-mcp-server)) |
| `mentaldbg/tests/r8.rs::test_r8_person_and_agent_step_one_witness` | heavy tests always in CI ([T19](docs/guidelines/testing.md#t19-a-speed-budget)) | R8's acceptance drives the built `mentaldbg` as a terminal and as an MCP server through ten turns on the claim witness, after a search for it, and each of the agent's five turns waits for the terminal's poll, every 200 ms, to print the move; it takes about 1.8 s, past T19's 1 s a test and under its 5 s for an acceptance test. It runs in CI every time, not under `RUN_SLOW_TESTS`, and the poll has no seam to shorten it in tests ([13.4](docs/specification/13-mentaldbg.md#134-the-terminal)) |
| `**/*.md` | `markdown` (MD013) | headings are not length-checked, so their anchors and the links to them stay stable, and code blocks may run to 120 columns for layouts, JSON examples and formulas (owner choice, 2026-11-18) |
| `**` | `links-online` (403, 429) | a link answering 403 Forbidden or 429 Too Many Requests counts as live, as `lychee.toml`'s `accept` sets: about 55 publishers, indexes and forums (dl.acm.org and the doi.org links that lead there, npmjs.com, ResearchGate, Medium and others, a different set each week) refuse CI's requests with them, which made about 250 of each run's failures from 2026-11-23 to 2026-12-07, while their pages load in a browser. A dead page still fails with 404, 410 or a connection error. The scheduled job passes its `GITHUB_TOKEN` to lychee so github.com does not rate-limit it with 503s (owner choice, 2026-12-14) |
