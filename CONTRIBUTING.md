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
- `app`: `cd app && pnpm install`

## Components

Layout: monorepo.

| Name | Path | Kind | Stack | Traits |
|---|---|---|---|---|
| model | model | library | rust | nontrivial_logic |
| extract | extract | library | rust | nontrivial_logic |
| mentalc | mentalc | cli | rust | network_calls, nontrivial_logic |
| mentalvm | mentalvm | cli | rust | nontrivial_logic |
| mentaldbg | mentaldbg | cli | rust | nontrivial_logic |
| app | app | frontend | typescript | has_ui, network_calls, persisted_data, nontrivial_logic |

Components communicate with each other; keep their contract explicit.

Not code: `examples/`, `extract/tests/fixtures/`, `extract/tests/data/`: examples, fixtures and reference data. No format, lint, duplication, dead-code, test or docs rule and no principles review applies there; the secrets scan and the repository's text checks (spelling, Markdown, links) still do.

### Tool choices

- rust: rustfmt, clippy, cargo-llvm-cov, cargo-machete, cargo-insta. Commands: `cargo fetch --target host-tuple`, `cargo test`, `cargo clippy --all-targets --no-deps -- -D warnings`, `cargo fmt`, `cargo fmt --check`, `cargo clippy --all-targets --no-deps -- -D warnings`, `python3 ../.claude/alpha/checks/crate_edges.py model extract mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py extract mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentalc mentaldbg mentalvm && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentalvm extract mentalc mentaldbg && cargo machete`, `python3 ../.claude/alpha/checks/crate_edges.py mentaldbg extract mentalc && cargo machete`. Its components form one workspace at the repository root (`Cargo.toml`, `clippy.toml`, `rust-toolchain.toml`, one lockfile); each command covers the component it runs in
- typescript: typescript, vitest, @vitest/coverage-v8, @biomejs/biome, @types/node, knip, dependency-cruiser, @swc/core. Commands: `pnpm install`, `pnpm vitest run`, `pnpm biome lint --error-on-warnings .`, `pnpm biome format --write .`, `pnpm biome format .`, `pnpm tsc --noEmit`, `pnpm knip && pnpm depcruise --config .dependency-cruiser.cjs .`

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

`mise run coverage:diff` checks locally what `ci:diff-coverage` checks, against origin/main: it runs the coverage of each component the gate covers (`model`, `extract`, `mentalc`, `mentalvm`, `mentaldbg`, `app`), then diff-cover on the changed lines. diff-cover is pinned in `mise.toml`, with the uv that mise installs it with.

## Commit convention

Conventional commits: `type(scope): description`.

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `build`, `chore`, `perf`, `ci`, `revert`
- Scopes: `model`, `extract`, `mentalc`, `mentalvm`, `mentaldbg`, `spec`, `guidelines`, `examples`, `glossary`, `report-jobs`, `app`, or another area the commit touches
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
| app | unit, integration, end-to-end, contract |

Unit tests sit in a `tests.rs` beside the module they test (`#[cfg(test)] mod tests;`), and behavior through the public API in `<crate>/tests/*.rs`, one file per level or area; Cargo finds no test in a deeper folder of `tests/`.

A test that covers an acceptance check is named for its requirement: `test_R1_<words>` in Python, `test_r1_<words>` in Rust, a title that starts with `R1` and a space in TypeScript, so each check in docs/alpha/specification.md traces to a test. An `F<n>` or `D<n>` at the start of a test's doc comment cites an acceptance check or decision of the feature spec of the milestone that added the test (`git blame` names it); those specs are read at commit 25b267c under `docs/alpha/features/`.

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
| `mentalc/src/cli.rs`, `mentalvm/src/cli.rs`, `mentaldbg/src/cli.rs` | `README.md` |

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
| app | `pnpm install`, `pnpm biome format .`, `pnpm biome lint --error-on-warnings .`, `pnpm tsc --noEmit`, `pnpm knip && pnpm depcruise --config .dependency-cruiser.cjs .`, `pnpm vitest run` |

### Artifacts and hosting

| Component | Artifact | Hosting |
|---|---|---|
| model | none | - |
| extract | none | - |
| mentalc | binary | - |
| mentalvm | binary | - |
| mentaldbg | binary | - |
| app | binary | - |

### Environments

None: nothing is deployed.

Hosting is decided and documented here; alpha creates no cloud resources and no deploy jobs.

## Releases

Semantic versioning (MAJOR.MINOR.PATCH): a breaking change bumps MAJOR, a new feature MINOR, a fix PATCH.

One version for the whole repository.

Changes are recorded in [CHANGELOG.md](CHANGELOG.md) under Unreleased as they land, and moved under the version at release.

### Cutting a release

Tag vX.Y.Z on main after updating CHANGELOG.md; the mentalc binary is built with cargo build --release. The desktop app is made with pnpm package in app/, on macOS with Apple silicon: it builds mentalc for release from the checkout and leaves app/dist/Mental.app, signed for this machine only. The build uses the Rust of rust-toolchain.toml, whatever RUSTUP_TOOLCHAIN names. It adds flags that give the home folder, Cargo's folder, Rust and the checkout neutral names, after the flags of the user's own settings; Cargo keeps it in target/aarch64-apple-darwin beside builds without them, about 0.6 GB more. A crate that ships no license text gets the standard text that Rust brings of a license it names, with a note beside it. The license is shipped of ty itself, but not of the crates built into its downloaded program, which would have to be downloaded to be read: before the app is given to anyone else, the package has to hold their licenses too. That program is left out of the search for paths of this machine as long as it is byte for byte the one downloaded: those in it are of the machine that its makers built on. A run that is killed leaves a folder app/dist/packaging-*, which can be removed by hand once app/dist/Mental.app is there again, since it may hold the only package. Before a release, open that app from the Finder and check by hand that it adds a folder with the system's picker, jumps to a declaration, finds usages and builds a model, in light and in dark, and that no process of it is left after quitting. Publishing binaries is set up when distribution is decided.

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
- `app/pnpm-lock.yaml`

## Exceptions

A check skipped or loosened in one place, or a baseline loosened, needs a row here naming the path and the check, with the reason; the checks look for it.

| Path | Check | Reason |
|---|---|---|
| `mentalc/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: stdio, the current directory and the environment (`MENTAL_HOME`, `HOME`, `PATH`, `ANTHROPIC_API_KEY`) ([G4](docs/guidelines.md)) |
| `mentalc/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines.md)) |
| `mentalvm/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: locks stdout and reads the current directory ([G4](docs/guidelines.md)) |
| `mentalvm/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines.md)) |
| `mentalvm/src/cli.rs` | `clippy::disallowed_methods` | reads the model and the run file it is given, and writes `.mental/runs/` ([G4](docs/guidelines.md)) |
| `mentaldbg/src/main.rs` | `clippy::disallowed_methods` | the CLI edge: stdin, stdout and the current directory ([G4](docs/guidelines.md)) |
| `mentaldbg/src/main.rs` | `clippy::print_stderr` | prints the error chain ([G12](docs/guidelines.md)) |
| `mentaldbg/src/cli.rs` | `clippy::disallowed_methods` | reads `.mental/`, the run file it is given and the names in `.mental/runs/`; holds the session lock and appends to the journal; runs `mentalc` for the task tools ([G4](docs/guidelines.md)) |
| `mentaldbg/src/fixture.rs` | `clippy::disallowed_methods` | compiled only for the unit tests: reads `mentalvm`'s corpus models, as the rows for tests below allow ([G4](docs/guidelines.md)) |
| `mentalc/src/repo.rs` | `clippy::disallowed_methods` | the file-system edge ([G4](docs/guidelines.md)) |
| `mentalc/src/store.rs` | `clippy::disallowed_methods` | reads and writes the project store and the user store of packs ([G4](docs/guidelines.md)) |
| `mentalc/src/source.rs` | `clippy::disallowed_methods` | the build script reads the workspace's Rust source, through `source.rs`, to hash it into a pack's generator ([G4](docs/guidelines.md)) |
| `mentalc/src/cache.rs` | `clippy::disallowed_methods` | writes the answer cache under `.mental/` ([G4](docs/guidelines.md)) |
| `mentalc/src/ledger.rs` | `clippy::disallowed_methods` | appends the call ledger under `.mental/` ([G4](docs/guidelines.md)) |
| `mentalc/src/backend/api.rs` | `clippy::disallowed_methods` | the network edge of the `api` backend ([G4](docs/guidelines.md)) |
| `mentalc/src/backend/replay.rs` | `clippy::disallowed_methods` | reads the replay file ([G4](docs/guidelines.md)) |
| `mentalc/src/backend/agent_cli.rs` | `clippy::disallowed_methods` | spawns `claude` and makes its temp directory ([G4](docs/guidelines.md)) |
| `extract/src/python/resolve/system.rs` | `clippy::disallowed_methods` | ty's read-only view of the project's files ([G4](docs/guidelines.md)) |
| `**/tests/**` | `clippy::disallowed_methods` | tests make temp directories and read fixture files ([G4](docs/guidelines.md)) |
| `**/tests.rs` | `clippy::disallowed_methods` | unit tests make temp directories and read fixture files ([G4](docs/guidelines.md)) |
| `mentalc/src/backend/api.rs` | `clippy::cast_precision_loss` | `Rates::cost` turns token counts into dollars as `f64`; a call's token counts stay far below 2^52, where `f64` is exact |
| `mentalc/src/stage4/tests.rs` | `dead_code` | the test types that derive `JsonSchema` are never built: only their schemas are read |
| `mentalc/tests/stage4.rs` | `clippy::permissions_set_readonly_false` | the test makes its own temp cache folder read-only to force a failed write, then writable again to show the next build recovers |
| `model/src/record/fact.rs` | `clippy::trivially_copy_pass_by_ref` | serde calls `skip_serializing_if` with a reference, so `is_false` takes `&bool` |
| `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs` | heavy tests always in CI ([T19](docs/guidelines.md)) | the tests that need report-jobs' real environment run only under `RUN_SLOW_TESTS`: alpha generates CI from each stack's commands and cannot add `uv sync` to a Cargo workspace member's job without breaking the workspace. CI still checks report-jobs' IDs, kinds and anchors against the fixtures' environment, and every fixture outcome. Lifted when alpha can (owner choice, 2026-11-20) |
| `extract/tests/java_reference.rs` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check of report-jobs-java's reference against javac and Maven runs only under `RUN_SLOW_TESTS`: it needs a JDK 25 and Maven's cache, which alpha's generated Cargo jobs cannot install either. CI still checks the reference's canonical form and anchors (`model/tests/reference.rs`). Lifted with the row above (owner choice 2026-11-27) |
| `mentalvm/tests/report_jobs.rs` | heavy tests always in CI ([T19](docs/guidelines.md)) | R6's acceptance builds fixed copies of report-jobs with `mentalc` and searches each, so it needs report-jobs' environment, like `mentalc/tests/report_jobs.rs`, and one search takes about 45 s and 10 GB in release; it runs only under `RUN_SLOW_TESTS`, its searches one at a time, on a release build: `cargo build --release --offline -p mental-mentalc`, then `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --test report_jobs`. A debug build runs it too, several times slower. Lifted with that test's row |
| `mentalvm/src/levels/tests.rs::l7_static_classes_match_cut_runs` | heavy tests always in CI ([T19](docs/guidelines.md)) | experiment L7, the check that every instance cut from an explored run falls in a static class, walks every path of report-jobs under the sequential bounds plus one duplicated delivery, which takes about 19 s on a release build, past T19's 1 s a test; that form runs only under `RUN_SLOW_TESTS`: `RUN_SLOW_TESTS=1 cargo test --release --offline -p mental-mentalvm --lib l7_`. CI runs the fast form, without the duplicate (380 paths, under 0.2 s in debug), which makes the same checks: every instance in a static class, the counts, and the unreached classes |
| `mentalc/tests/report_jobs.rs::test_r9_agent_cli_builds_are_deterministic` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check that two builds of report-jobs by the user's `claude` write the same `.mental/` runs only under `RUN_LLM_TESTS`, with `RUN_SLOW_TESTS`: it spends tokens on a real LLM, so it runs by hand with the owner's yes. CI still checks the `agent-cli` backend against a fake `claude` (`mentalc/tests/agent_cli.rs`) |
| `mentaldbg/tests/cli.rs::the_lock_held_past_its_wait_is_an_error` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check of the 5 s wait for the session lock through the built `mentaldbg`, with the lock held by the test, so the test lasts the wait, about 5.5 s with its four actions waiting at once, past T19's 1 s a test. It runs in CI every time, not under `RUN_SLOW_TESTS`, and the wait has no seam to shorten it in tests |
| `mentaldbg/src/cli/tests.rs::a_search_s_open_takes_the_lock_again` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check that `search --open` takes the session lock again after its search, with the lock held by the test between the search and the open, so the test lasts the spec's 5 s wait, about 5.1 s, past T19's 1 s a test. It is the only check that the open re-takes the lock; it runs in CI every time, not under `RUN_SLOW_TESTS`, and the wait has no seam to shorten it in tests |
| `mentaldbg/tests/mcp.rs::a_hanging_mentalc_is_killed_and_reaped`, `mentaldbg/tests/mcp.rs::a_process_holding_mentalc_s_output_is_an_error_result` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks that a `mentalc` past the task tools' limit is killed and reaped, and that one whose output a process it started still holds is refused at the limit, so each test lasts the `--task-timeout-ms` it passes, about 2 s, past T19's 1 s a test. 300 ms killed the fake shell before it wrote its pid files under the parallel load of `mise run check`, so 2 s. They run in CI every time, not under `RUN_SLOW_TESTS` |
| `mentaldbg/tests/r8.rs::test_r8_person_and_agent_step_one_witness` | heavy tests always in CI ([T19](docs/guidelines.md)) | R8's acceptance drives the built `mentaldbg` as a terminal and as an MCP server through ten turns on the claim witness, after a search for it, and each of the agent's five turns waits for the terminal's poll, every 200 ms, to print the move; it takes about 1.8 s, past T19's 1 s a test. It runs in CI every time, not under `RUN_SLOW_TESTS`, and the poll has no seam to shorten it in tests |
| `app/tests/electron.test.ts`, `app/tests/electron-bundle.test.ts::the bundle gets the app's name and icon, however often` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check that the built app starts and shows its workspace starts the real Electron, which takes about 1 s, and on macOS some 2 s more for the first start of a new copy, and the check that a hanging app is ended waits out the 2 s it gets to close, and the check that the app ends though a disk never answers waits out the 2 s it gives the disk, as does the check that it ends while its page never loads, and the checks that a second copy ends, that an app that quits leaves no lock on its data, that a start that fails says why, that the page lists, reads and shows files and hears of changes through the real bridge, that Manage Workspaces and the main window open and close each other, that the app is named Mental, that it runs its own `ty` for an open file and ends it, and that a jump leads into another added repository's own file and back take about 1 s each, and the checks that the process that watches folders ends with the app, by a quit and by a crash, take about 1 s for each start of the app, and one that macOS holds at a crash is waited for up to 60 s, and the check that an app that quits leaves neither `ty` nor a build, and marks the model once it is started again, takes about 3 s, since it starts the app twice, as do the checks that the size, place and zoom come back and that Cmd-W closes a tab, 1 s to 3 s; the one of these whose app crashes waits 2 s first, for the save, and takes about 3.3 s; and the check that a stuck save is said waits out the 10 s after which the app says it, about 11 s. While other programs keep the machine busy, a start takes up to 3 s, and the check that quitting ends the process that watches folders also while that is held up to 9 s. They run always, since no other test starts what ships. The check of the bundle's name and icon takes about 1 s, since it starts some twenty stand-ins for the programs of macOS that draw the icon and sign the bundle. On macOS they put nothing on the screen, so they can run while someone uses it: they start that copy of Electron, which has no place in the Dock (`app/tests/support/build.ts`), with `--windowless`, which keeps every window hidden, and with `app/tests/support/without-dialogs.ts`, which prints what a dialog would say on stderr and keeps crashes from macOS. A test whose app ends in another way than expected names the code or signal, its stderr and the crash report, and on macOS one that doesn't quit in time what its threads did then. Both are kept in `mental-crash-reports` in the temporary folder, which holds the five newest files; the check that a hanging app is ended keeps its own in a folder that goes with it. On Linux the app gets a virtual display of its own, starts as it does for a user, and has to show its windows there |
| `app/tests/servers.test.ts`, `app/tests/server-pool.test.ts`, `app/tests/navigation.test.ts`, `app/tests/declaration.test.ts`, `app/tests/usage-search.test.ts`, `app/tests/name-search.test.ts`, `app/tests/libraries.test.ts::any text in an environment's files gives libraries or a problem`, `app/tests/rust-libraries.test.ts::any answer of Cargo's gives metadata or an error`, `app/tests/launch.test.ts` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks that need Cargo start the real `cargo` and `rustc` of the machine, offline and with an empty `CARGO_HOME`, since a stand-in can't show what Cargo does with a repository's own configuration, lockfile and `rust-toolchain.toml`. The checks that neither `ty` nor `rust-analyzer` runs a repository's code start the real programs, up to about 8 s a test, since only they show what they do with a hostile repository. The checks of when a server starts, ends, starts again or is given up start stand-ins for it, each a Node process, and wait out short limits, up to about 4 s a test. The checks of where a name is declared ask the real `ty` and `rust-analyzer`, since only they show which files they name, how they count columns and what they notice on disk; each starts them anew, up to about 13 s a test in a run of the whole suite, and up to 28 s while other programs keep the machine busy too. Those of what the app makes of an answer start stand-ins, up to about 1 s a test. Those of the usages and of the search by name start one for each repository, about 1 s a test, and two of the usages also wait out a short limit and an answer that comes too late, up to about 2 s, and up to 5 s on a busy machine. The check that a search by name pauses before it starts one server more waits out a pause of 1 s, since a shorter one is lost in the time that the servers take to start. The two properties list an environment's libraries 300 times and start a stand-in for `cargo` 50 times, about 1 s each and up to 3 s while other programs keep the machine busy; fewer rounds would find less. The checks of an app that doesn't quit in time wait for `/usr/bin/sample`, which watches it for 1 s |
| `app/tests/notices/changes.test.ts`, `app/tests/notices/model-marks.test.ts`, `app/tests/notices/watch-process.test.ts`, `app/tests/follow.test.ts`, `app/tests/files.test.ts`, `app/tests/links.test.ts` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks of the files that a change in a folder is told of follow real folders and wait until the system tells of each change, which takes from 0.1 s to 3 s a wait, more while other programs keep the machine busy, and up to 30 s a test. The check that changes are followed apart holds and kills the process that watches folders, its own one; the check that several slow folders don't end that process takes about 6 s, since each blocks it for 1.8 s. Those of that process and of what starts it start real processes, up to about 4 s a test. They run always, since a stand-in can't show what the system tells, and by themselves: `app/vitest.config.ts` starts them, one after the other, once all other tests have ended, since macOS tells of changes late or never while those write. The tests of links tell the app of a change themselves; `F3 derives links` follows real folders. Those of files and links that have the app follow a real folder wait for macOS to begin or end that, up to about 5 s a test. The check that a list has its whole time although the app was blocked blocks it for 2 s. The checks that any file name is listed and that Git's files are listed take 1 s to 2 s, and up to 4.5 s while other programs keep the machine busy, since they start Git, the first one for each of its 20 names, and only Git can tell which files it lists. The check that a slow repository holds back no other's links waits out the 2 s it gives that repository. The files whose tests use the disk, start programs or follow folders give each test `REAL_SYSTEM_MS`, and most waits for the disk or a program `SYSTEM_WAIT` (both in `app/tests/support/limits.ts`). A test of the UI has 30 s, and its waits for the page `PAGE_WAIT` (10 s, in the same file), both set in `app/vitest.config.ts`; the others keep Vitest's 5 s. A property whose rounds use the disk is checked with `assertOnDisk` (`app/tests/support/on-disk.ts`), so that none of its rounds outlives its test, and its folder goes in an `onTestFinished` of a `beforeEach`, which runs once the rounds are over |
| `app/tests/ui/hover.spec.tsx` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks of a signature under the pointer wait out the 300 ms that the pointer has to rest, and only the real browser shows when a name is asked about; some rest two or three times, or wait a little longer to see that nothing is asked, up to about 2 s a test. They run always |
| `app/tests/ui/history.spec.tsx`, `app/tests/ui/look.spec.tsx`, `app/tests/ui/overflow.spec.tsx`, `app/tests/ui/page-and-source.spec.tsx::the view and the place in it are saved`, `app/tests/ui/search.spec.tsx` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks that go through several files, tabs and searches one after the other, open twenty folders in turn, or measure a window with everything in it at two sizes, wait for the real browser to show each step. They take 0.7 s to 1.3 s, and up to 1.7 s while other programs keep the machine busy. Two also wait for the app: `with a signature` twice for the 300 ms that the pointer has to rest, about 2.2 s, and the check that the view of a tab is saved twice for the 750 ms after which a change is saved, about 1.6 s. They run always |
| `app/tests/ui/name-links.spec.tsx` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks of the link under the pointer wait 200 ms wherever nothing may be asked or shown, twice the 100 ms that the pointer has to rest, since only the time shows that nothing comes; some do so up to six times, with the real pointer in between, up to about 2 s a test. They run always |
| `app/tests/ui/markdown-images.spec.tsx` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check that a page shows 1,000 images and no more reads and draws all of them, about 3 s, and those of an image without room read images of 60 MB, since the limit is 100 MB in all, up to about 1.6 s a test. The checks of a still picture wait until the browser draws it, which it does once it is idle or a second later. They run always |
| `app/tests/restore.test.ts` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks that the app starts where the user left it start the real Electron again after each end, a second or more a start: `F18 starts where the user left` five times, with 2 s before a crash for the save, about 9 s; the one of tabs that can't be read about 5 s, and those of a tab clicked right before the end about 1.5 s. They run always, since only a new start shows what an end left on disk |
| `app/tests/ui/restore.spec.tsx` | heavy tests always in CI ([T19](docs/guidelines.md)) | the checks of what is saved and restored wait out the app's own times in the real browser: 750 ms before a change is saved, 2 s before a refused save or state is tried again or said, and the 5 s that the place in the sidebar waits for its lists; up to about 8 s a test. They run always |
| `app/tests/cargo-message.test.ts::a message that a repository fills takes no longer for its length` | heavy tests always in CI ([T19](docs/guidelines.md)) | the property reads 200 messages of 200,000 characters, about 1.4 s, since only a long one shows a pattern whose time grows with its square; fewer would find less. It runs always |
| `app/tests/ui/focus.spec.tsx::each ring stands out from its ground` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check goes through every control of a window with the keyboard and takes a picture of the page at each, since only the picture shows the ring on what is really around it. The main window has 23 of them and takes about 2 s in each theme, without a fixed wait. They run always |
| `app/tests/build.test.ts`, `app/tests/programs.test.ts`, `app/tests/located-model.test.ts::a build that locating ends may have left a part of a model`, `app/tests/model-marks.test.ts::a change during a read starts one more, a second after it`, `app/tests/mac-package.test.ts`, `app/tests/local-paths.test.ts::a build keeps the user's own flags and holds neutral paths`, `app/tests/ui/build.spec.tsx::the time goes on without a word to a screen reader` | heavy tests always in CI ([T19](docs/guidelines.md)) | the property over what `mentalc` can print starts one stand-in a run, 1 s to 2 s; the check that a canceled program isn't waited for while a process out of its reach holds its output waits out the 1 s it gives that output; the check that a program gets its whole time although the app was blocked blocks it for 2 s; the check of the running time waits for the clock's next second; the check that a change is read a second after the last read waits out that second, which the other checks of the marks shorten; the check that locating a repository ends its build starts one and waits for its end, about 1.3 s; and those of the package start stand-ins for the eight programs that make it, each new to macOS, up to about 2 s a test, and up to 6 s while other programs keep the machine busy; the check that a build keeps the user's flags runs the real Cargo five times, 2.5 s to 4 s. They run always. `F10 builds report-jobs with the real mentalc` runs only under `RUN_SLOW_TESTS`, since it needs `mentalc` built and report-jobs' packages in uv's cache, which the app's CI job doesn't have: `cargo build -p mental-mentalc`, `uv sync --locked` in `examples/report-jobs`, then `RUN_SLOW_TESTS=1 pnpm vitest run tests/build.test.ts` in `app/`. CI still checks the app's side against the recorded output of that build (`app/tests/data/report-jobs.jsonl`) |
| `app/tests/libraries.test.ts::thousands of packages are listed, and the app is free between them` | heavy tests always in CI ([T19](docs/guidelines.md)) | the check that an environment of 3,000 packages is listed writes some 190 MB and takes about 3 s, so it runs only under `RUN_SLOW_TESTS`: `RUN_SLOW_TESTS=1 pnpm vitest run tests/libraries.test.ts` in `app/`. The check of the limit itself always runs, on a few large files that take no room |
| `app/desktop/**` | dependency-cruiser `not-to-dev-dep`, for `electron` only | Electron is the runtime the packaged app ships in, so the app imports it while it stays a development dependency; `desktop-not-to-dev-dep` still refuses every other one |
| `app/desktop/builds/build.ts` | "Every external call has a timeout and a failure path", for the time limit of `mentalc build` only | a big repository's build can take longer than any limit we could pick, so the build runs until it ends: the user sees for how long it has run and can cancel it, and removing its repository or quitting the app ends it too; its output keeps a limit, and a build that fails says why |
| `app/scripts/mac-package.ts` | dependency-cruiser `not-to-dev-dep` | makes the package on a developer's machine and isn't in it, so `@electron/packager` and Electron's own version and checksums stay development dependencies |
| `app/tests/shell.test.ts`, `app/tests/postinstall.test.ts`, `app/tests/package.test.ts`, `app/tests/without-dialogs.test.ts`, `app/tests/markdown-worker.test.ts`, `app/tests/watch-process.test.ts`, `app/tests/support/watch-programs.ts`, `app/tests/ui/main.spec.ts`, `app/tests/ui/manage-main.spec.ts` | `typescript:top-level-imports` | the file under test acts when it is imported, so each case, or the program it starts, imports it afresh with `await import()` after setting its stand-ins |
| `app/tests/support/end-following.ts` | `typescript:top-level-imports` | this setup file runs before the test file, so an import at its top would load the app's module before the test file's mocks |
| `app/tests/launch-servers.test.ts` | `typescript:top-level-imports` | the app keeps the user's `PATH` in the module that asked for it, and each test has its own `PATH`, so each imports the app afresh with `await import()` |
| `app/knip.jsonc` | knip's unused and unlisted dependencies, for three names only | knip can't see their use. `ignoreDependencies` holds `@swc/core`, which dependency-cruiser loads for its `parser: "swc"` to read TypeScript 7 sources; `ignoreBinaries` holds `Xvfb`, a system program, the virtual display of the Electron test on Linux, and `uv`, which `mise.toml` pins and with which the slow test of `app/tests/build.test.ts` makes the environment of its project |
| `**/*.md` | `markdown` (MD013) | headings are not length-checked, so their anchors and the links to them stay stable, and code blocks may run to 120 columns for layouts, JSON examples and formulas (owner choice, 2026-11-18) |
| `**` | `links-online` (403, 429) | a link answering 403 Forbidden or 429 Too Many Requests counts as live, as `lychee.toml`'s `accept` sets: about 55 publishers, indexes and forums (dl.acm.org and the doi.org links that lead there, npmjs.com, ResearchGate, Medium and others, a different set each week) refuse CI's requests with them, which made about 250 of each run's failures from 2026-11-23 to 2026-12-07, while their pages load in a browser. A dead page still fails with 404, 410 or a connection error. The scheduled job passes its `GITHUB_TOKEN` to lychee so github.com does not rate-limit it with 503s (owner choice, 2026-12-14) |
