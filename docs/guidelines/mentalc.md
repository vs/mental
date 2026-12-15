# `mentalc`: guidelines

The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`mentalc` compiles one repository's working tree into a complete model. It owns:

- the six stages of the build in one pipeline, and the gate between stages 2 and 3;
- tasks, prompts and answer types, and the checks of the LLM stages and their repairs;
- the LLM backends and the task protocol (`task next`, `task submit`);
- the answer cache and the call ledger;
- the CLI;
- the packs and prompts, as data embedded in the binary.

**It never:** runs the model (it does not depend on `mentalvm`); writes a partial model; extracts facts itself (that is `extract`); lets an LLM drop an obligation, decide feasibility or invent an ID; calls a live LLM in a test.

Its task protocol reaches an agent over MCP through `mentaldbg mcp`, which runs `mentalc` as a process.

## Module layout

```text
mentalc/
  src/
    main.rs           thin: the arguments, the directory and the environment, the exit code   [edge: stdio, env]
    lib.rs            Cli, Command, Env, Status; pub fn run(cli, dir, env, input, out) -> anyhow::Result<Status>
    cli.rs            human and JSON rendering into the `out` it is given
    repo.rs           the repository's files read once; `.mental/` written                     [edge: fs]
    store.rs          the project store and the user store of packs                            [edge: fs]
    packs.rs          the declarations compiled in; a pack's place, files and digest
    source.rs         the hash of the Rust source, compiled into build.rs                      [edge: fs]
    build.rs          the pipeline: stages in order over typed values, pure
    stage4.rs         stage 4: Stage4, its state machine (ready_tasks, pack, units, accept, fail, finish)
    stage4/           task.rs (Task, Role, rendering), answer.rs (answer types), schema.rs,
                      checks.rs + checks/{reach, words}.rs, snapshots/ (C25)
    stage5.rs         link and close
    stage6.rs         levels
    rounds.rs         the round driver: each task from the cache, the rest from the backend or the agent
    cache.rs          canonical answers by hash, and an entry per accepted item              [edge: fs]
    ledger.rs         calls.jsonl, a line per call                                           [edge: fs]
    backend.rs        trait Backend, Attempt, and Llm, the backend `--llm` picks
    backend/          agent_cli.rs [edge: process]  api.rs [edge: network]  replay.rs [edge: fs]
  build.rs            the build script: hashes the source into a pack's generator            [edge: fs]
  prompts/            charter, group, name, repair, step, summarize, system, vocabulary (.md), embedded
  prompts.lock        template -> (version, blake3 hash)
  tests/              agent, agent_cli, api, cli, report_jobs, run, setup, stage4
```

Stages 1 to 3 and the static checks come from `extract` ([M12](model.md#m12-checking-is-one-pure-pass-that-never-stops-early)). `build.rs` returns the model files as bytes and writes nothing; `repo.rs` writes them to `.mental/model/`.

The CLI is `mentalc build [--json] [--llm agent-cli|agent|api|replay=<file>] [--offline]` (`agent-cli` by default), `mentalc task next [--json]` and `mentalc task submit <task> [--json]`.

## Dependency allowlist

| Kind | Crates |
|---|---|
| workspace | `model`, `extract` |
| normal | `serde`, `serde_json`, `blake3` (cache keys, prompt hashes, a pack's generator hash and digest), `clap` (derive), `anyhow` (errors with context), `biodivine-lib-bdd` (the reach conditions of [M18](model.md#m18-reach-conditions-as-bdds)), `ureq` (blocking HTTP with rustls, the `api` backend), `schemars` (answer schemas), `tempfile` (atomic writes; the `agent-cli` backend's empty folder and stdio files) |
| build | `blake3` |
| dev | `insta` (with `json`, `filters`), `insta-cmd`, `proptest` |

Explicitly not: `tokio` or any async runtime, `rmcp`, `reqwest`, `jsonschema`, `salsa`, `comemo`, `mockall`, `assert_cmd`, `wiremock` ([G16](README.md#g16-banned-weight)).

## Rules

### Pipeline

#### C1. The pipeline is one function

- **Rule:** `build()` calls the stages in order as plain function calls over typed values. There is no `Phase` trait, registry or plugin system.
- **Why:** the data flow is visible in one place and matches the specification's stages.
- **Enforced by:** reviewer.

#### C2. Phases are pure and take only what they read

- **Rule:** every stage is a free function that takes exactly what it reads and returns its output with its diagnostics; the repository arrives as strings `repo.rs` read once. No stage gets a context object holding everything.
- **Why:** each stage can be tested alone from a fixture string, and its signature shows its dependencies.
- **Enforced by:** reviewer ([G4](README.md#g4-io-and-ambient-inputs-only-at-named-edges)).

#### C4. One judge for every backend

- **Rule:** the LLM core is `Stage4`, a pure state machine. Only the driver (`rounds.rs`) reads and writes the cache, appends to the ledger and asks the backend; backends never call checks. Commands are stateless: `task next` and `task submit` rerun the pipeline from the repository plus `.mental/` until the first cache miss, so there is no session file. The methods:
  - `ready_tasks()` returns one round (every task whose inputs are ready, and the repairs of the round before), and is empty when stage 4 is done;
  - `pack(tasks, size)` merges a round's names into tasks of `size` names;
  - `units(&Task)` gives the unit keys a task asks about;
  - `accept(&Task, &Value)` checks an answer, with no I/O, and returns each accepted item under its cache key, and every failure;
  - `fail(&Task, reason)` records an attempt that gave no answer;
  - `finish(Asker)` gives the result or the diagnostics.
- **Why:** the pull backend inverts control, and every backend must be judged the same way. A pure core keeps stage 4 testable with canned answers and needs no async code.
- **Enforced by:** `mentalc/tests/stage4.rs` and `mentalc/tests/agent.rs`, which drive every backend through the same driver; reviewer.

### Backends

#### C5. The backend is synchronous

- **Rule:** `trait Backend { fn name(&self) -> &'static str; fn pack(&self) -> usize { 1 } fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>); }`.
  - `pack` is how many names the backend asks in one call. `answer` gives one attempt per task, in the round's order: an answer or the reason it gave none, with its tokens and cost.
  - A `BackendError` means the backend cannot answer at all. It comes with the attempts made before it, so the driver logs and caches every call already paid for before the build stops.
  - `agent-cli`, `api` and `replay` implement the trait. The `agent` backend is the CLI surface, `task next` and `task submit`, over `ready_tasks` and `accept`.
  - `agent-cli` packs up to 25 names into a call and runs one `claude` process per call, found on the `PATH` `Env` carries and started by its absolute path in a fresh, empty temporary directory. After 10 minutes it kills the process, and the call is a `BackendError` naming the limit.
  - A refusal, `max_tokens` or `error_max_structured_output_retries` is a failed attempt, repaired like a failed check. A missing or unrunnable `claude`, a result saying it is not signed in, any other error result, or output that is not its JSON result is a `BackendError` that names the fix.
- **Why:** a build makes few calls and needs no concurrency; an async runtime would add dozens of crates. The unit is a round so `api` can send it as one batch and `agent-cli` can pack small tasks.
- **Enforced by:** no async crate in `Cargo.lock` (reviewer); `mentalc/tests/agent_cli.rs`, with a stub `claude` that records its arguments, folder and stdin, answers, is not signed in, refuses, exits non-zero, prints malformed JSON, cannot be run or never exits.

#### C6. A small blocking API client

- **Rule:** the `api` backend sends each round as one Message Batch of raw Messages API requests through `ureq` (API version `2026-10-21`): one request per task, with the task's ID as its `custom_id`.
  - It creates the batch, polls it every minute for at most 25 h (an hour past the batch's own 24 h expiry), then reads its results. An `errored`, `expired` or `canceled` result, or a batch past the wait, is a `BackendError` (exit 2) that names the batch and says a rerun reuses every cached answer.
  - Creating a batch is retried only on 429 and 529, which create nothing. Polls and reads are retried on 408, 409, 429, 5xx, 529 and transport errors, at most twice, after `retry-after` or else 1 s then 2 s. `x-should-retry` overrides the status but never makes a creation repeatable.
  - Model IDs and prices are fixed in code per task kind. `temperature`, `top_p` and `top_k` are never sent.
  - `refusal`, `max_tokens` and an answer that is not JSON are failed attempts, not `BackendError`s. A missing key and a 401 both name the variable to set.
  - Results are read only from a URL under the API's base, with no proxy and no redirect, so the key goes nowhere else.
  - Every request has a 10 s connect timeout and a 10-minute total timeout. A timeout while creating a batch is a `BackendError` at once, since the batch may exist.
- **Why:** a batch costs half as much as the same requests sent one by one, and a round is already a set of independent tasks. The current API rejects sampling parameters, and `ureq` has no timeout by default.
- **Enforced by:** `mentalc/tests/api.rs`, against a local listener that records each request and answers from a script (every result kind, every retried status, a redirect, the wait and the timeouts at their limits, passed in short); `mentalc/src/backend/api/tests.rs` for the retry classification and the cost.

### Answers and prompts

#### C7. Answer types are the schema and the validator

- **Rule:** answer types are Rust structs with `#[serde(deny_unknown_fields)]`, and deserialization is the structural validator. The JSON Schema sent to the LLM is derived from the same types with schemars, then passed through one transform. It rejects `$ref` (so recursion), numeric and length keywords, integer types and maps; marks every property required; sets `additionalProperties: false` on every object; and rewrites `oneOf` to `anyOf`. Constraints a schema can't express are checks. No JSON Schema validator crate.
- **Why:** shape has one source of truth. The structured-output subset rejects recursion and constraint keywords, and a validator crate costs 64 crates for what serde already does.
- **Enforced by:** tests of `stage4/schema.rs` over every role's schema and each rejected keyword kind; the schema in each role's task snapshot; a property test that random JSON never panics the deserializer.

#### C8. Prompts are versioned data

- **Rule:** templates live in `prompts/<name>.md` and are embedded with `include_str!`. `prompts.lock` pins `(version, blake3)` per template, one line each, and is the only place a version is written.
- **Why:** prompts are reviewable data, and the version in the ledger must mean something.
- **Enforced by:** `prompts_lock_matches_every_template` in `stage4/tests.rs`, which fails when a template's hash differs from its lock line and says to raise the version and write the new hash; the task snapshots of [C25](#c25-golden-tasks-show-every-key-change).

### Checks and repair

#### C9. Checks are pure and re-run on every cache hit

- **Rule:** each check of the LLM stages is a pure function returning diagnostics. Checks run on fresh answers and again on every cache hit.
- **Why:** a stricter check turns exactly the stored answers that now fail into repairs, so the check version needs no place in the cache key.
- **Enforced by:** `a_cached_answer_failing_its_checks_is_an_explained_miss` in `mentalc/tests/stage4.rs`.

#### C10. A repair names every failure

- **Rule:** a repair task carries the original inputs, the previous raw answer and, per failure, the check, the record ID, the rule and its evidence (for an anchor: the quote, the file and the closest actual lines). It asks for the whole answer again under the same schema.
- **Why:** the model can fix only what it is shown, and global checks need a whole answer to re-check.
- **Enforced by:** repair task snapshots in `stage4/snapshots/`; reviewer.

#### C11. Repairs are capped and the build fails closed

- **Rule:** repairs are capped at 3 per unit (`REPAIRS`, a constant in code), and a call that gives no answer counts as failed. When they run out, the build fails with one `*-unchecked` diagnostic per unit (`charter-`, `group-`, `name-`, `step-`, `summary-`, `term-unchecked`) quoting its last failure. There is no fail-open path, with one exception: a vocabulary's kept terms passed their checks, so when the answers adding to them run out, they stand, with a `term-addition-unchecked` warning.
- **Why:** fail rather than degrade. A stop gate that fails open lets a broken model through.
- **Enforced by:** the limit tests at two, three and four failed answers of one unit in `mentalc/tests/stage4.rs` ([T13](testing.md#t13-test-every-limit-at-its-edges)).

### Cache and ledger

#### C12. The cache key is content, never the LLM

- **Rule:** a summary's key is the blake3 of its role, its task's prefix (system prompt, template, glossary, answer schema) and its slice, each part preceded by its length: the exact bytes of the request, minus the model and effort. A name's key is the blake3 of `name` and its record's ID; the vocabulary's is that of `vocabulary` and the system's ID. Code enters a summary's key as the exact slice placed in the prompt, anchors without their line numbers. The LLM's identity never enters any key. An answer is hashed in canonical form: keys sorted, no whitespace.
- **Why:** unrelated edits and model changes invalidate nothing, a forgotten version bump can't serve stale answers, and a name lasts as long as its record. An unchanged callee summary stops recompilation above it.
- **Enforced by:** stage 4's tests that a summary's key ignores the model, the effort and its anchors' line numbers and changes with one byte of its slice, and that a name's key depends only on its record's ID; the cache's property test that answers differing only in whitespace and key order hash the same.

#### C13. The cache keeps paid answers safe

- **Rule:** the cache is a hand-written store. An answer is kept once, in canonical form, at `.mental/answers/<hash>.json`. An accepted item's entry, `.mental/cache/<key>.json`, holds `{"answer":"<hash>"}`.
  - Each file is written by temporary file, sync and rename; a failed write or rename removes the temporary file.
  - An entry that does not read, or that names an answer that is missing, unreadable or no longer hashes to its name, is a `CacheError` that names the entry and the fix (delete it and build again) and exits 2. It is never treated as a miss.
  - Nothing is evicted by age. With `--offline`, a miss exits 2.
- **Why:** an entry is a paid, non-deterministic judgment that defines the model.
- **Enforced by:** `mentalc/src/cache/tests.rs` (round trip, each corrupt case, each failed write, sync or rename, and the property test that any entry text is an error naming it); the offline tests in `mentalc/tests/stage4.rs`.

#### C14. Every recompile is explained

- **Rule:** when a cached answer is asked again because it now fails its checks, `build` prints a `note:` line naming the unit and why.
- **Why:** a recompile nobody asked for shows in the output.
- **Enforced by:** `a_cached_answer_failing_its_checks_is_an_explained_miss` in `mentalc/tests/stage4.rs`.

#### C15. The ledger is append-only and crash-safe

- **Rule:** every call, failed and repair calls included, appends exactly one complete JSON line to `calls.jsonl` (one `write_all`, then `sync_data`), after its answers are kept and before its items are cached. Answers are stored by hash in `.mental/answers/`, never inline.
  - A line names each accepted item's cache key and answer hash, so every record's `call` names a hash the ledger holds.
  - A line that does not read, such as a torn last line, is a `LedgerError` naming the ledger and the line, which exits 2.
  - Under the backends `build` drives, `Stage4` counts a unit's tries per build. The `agent` backend counts them across `mentalc task` processes from the ledger's `agent` lines since the unit was last accepted, so the count survives between processes and a code change starts it afresh.
- **Why:** audit and LLM comparison, and crash safety for the pull backend.
- **Enforced by:** `mentalc/src/ledger/tests.rs` (whole-line appends, the torn and unreadable cases, failed appends, and the property test that any ledger text opens or names the ledger); `the_ledger_has_a_line_per_call_and_every_call_field_names_an_answer_in_it` and `a_torn_ledger_exits_2_naming_it` in `mentalc/tests/stage4.rs`.

### MCP and CLI

#### C16. A hand-written, synchronous, dual-era MCP server

- **Rule:** the MCP server is `mentaldbg mcp`, outside `mentalc`: line-delimited JSON-RPC 2.0 over stdio, one line in and its reply out, protocol `2025-11-25`. A malformed line gets `-32700`, an invalid request `-32600`, an unknown method `-32601`, bad parameters `-32602`. All MCP code lives in `mentaldbg/src/mcp.rs`. A second protocol era is added only when a client needs it.
- **Why:** zero added crates, against rmcp's 61 and an async runtime, and testable in memory.
- **Enforced by:** `mentaldbg/tests/mcp.rs` and the unit tests of `mentaldbg/src/mcp.rs`.

#### C17. A fixed tool list over shared core functions

- **Rule:** the tools are a fixed list: every `mentaldbg` action plus `mentalc`'s `task_next` and `task_submit`. The per-task answer schema travels inside the task, never as a dynamic `inputSchema`. An action's error, a failed check or a stale task returns a normal result with `isError: true`; only protocol faults are JSON-RPC errors. The CLI and MCP run the same action code.
- **Why:** MCP forbids `tools/list` varying as a side effect, and clients feed `isError` results back to the model. Sharing the code keeps both surfaces thin.
- **Enforced by:** `mentaldbg/tests/mcp.rs`.

#### C18. A typed CLI with two renderers

- **Rule:** the CLI is clap derive. `build`, `task next` and `task submit` print JSON with `--json` (diagnostics as `model::Diagnostic` lines) and human text otherwise. Only `cli.rs` renders, into the `out` it is given, and only `main.rs` prints the error chain. Settings arrive as arguments and `Env`, passed explicitly; there is no configuration file.
- **Why:** one schema for agents and scripts, and no hidden state.
- **Enforced by:** CLI snapshots ([C22](#c22-cli-snapshots-are-few-and-filtered)); reviewer.

### Tests (beyond [testing.md](testing.md))

#### C19. Phase tests go through one check helper

- **Rule:** each stage's `tests.rs` has a `#[track_caller] fn check` that builds typed inputs from fixture strings, runs only that stage and returns a stable text rendering, which each test compares with its own expected text (`mentalc/src/cli/tests.rs`, `mentalc/src/stage4/checks/tests.rs`).
- **Why:** a refactoring touches one helper instead of a hundred tests.
- **Enforced by:** reviewer.

#### C20. Tests never call a live model

- **Rule:** tests use the `replay` backend (`--llm replay=<file>`: answers looked up by role and subject in a file of `{"role","subject","answer"}` lines, such as `examples/report-jobs/answers.jsonl`, and an error on any miss), a stub `claude`, a local listener for `api`, or canned answers, including invalid ones for every check kind. The one test that calls a real LLM, r9, runs only under `RUN_LLM_TESTS`.
- **Why:** sampling parameters are rejected, so recorded answers are the only source of determinism, and every repair path must be covered without a model.
- **Enforced by:** CI has no API key; 100% diff coverage.

#### C21. Backend failures are swept with a countdown

- **Rule:** `Countdown` in `mentalc/tests/stage4.rs` fails call k (a failed attempt, a backend error, a lost answer or a stray one) for every k up to the dry run's call count. After each run, the build either failed with a clear error or succeeded after a repair, the cache and ledger are consistent, and a clean rerun gives a byte-identical model.
- **Why:** SQLite's fault-injection method, at the one external seam `mentalc` already has.
- **Enforced by:** the sweep ([T12](testing.md#t12-inject-faults-through-seams-that-already-exist)).

#### C22. CLI snapshots are few and filtered

- **Rule:** a few `insta_cmd` snapshots per command and mode (`build`, `task next`, `task submit`, with and without `--json`), on a temporary copy of a fixture project. They record exit code, stdout and stderr, with filters for the temporary path and the version.
- **Why:** typed messages rarely break at the protocol layer, so heavy tests stay few.
- **Enforced by:** `mentalc/tests/cli.rs`.

#### C23. The pull protocol is tested at three layers

- **Rule:** property tests cover the cache, the ledger, stage 4 and stage 6. The pull protocol is tested at three layers:
  1. `Stage4` is driven through `ready_tasks` and `accept` with canned, invalid, stale and repeated answers, checking that the final model equals an uninterrupted run's and that repairs never exceed the cap;
  2. subprocess tests run `mentalc task next` and `task submit` across processes, counting tries from the ledger (`mentalc/tests/agent.rs`);
  3. `mentaldbg/tests/mcp.rs` drives the same tasks over MCP.
- **Why:** pipelines break at crash and resume; with every command a fresh process, "attach after kill" holds by construction.
- **Enforced by:** those tests.

#### C24. The golden report-jobs build

- **Rule:** `mentalc build --llm replay=answers.jsonl` on `examples/report-jobs` succeeds and writes model files byte-identical to the hand-written reference at `examples/report-jobs/model/` ([T6](testing.md#t6-the-golden-is-never-a-snapshot)), with exactly its four predicted findings by `Code` and record. A second build under `--offline` reads every pack and writes the same bytes. The summaries pass their checks (r5), and the levels build (r7).
- **Why:** the predicted findings and the reproducible build become regression tests. The reference is a specification, so tooling never rewrites it.
- **Enforced by:** `mentalc/tests/report_jobs.rs`, under `RUN_SLOW_TESTS`, run by hand ([T21](testing.md#t21-test-what-ships)); a test that applies a one-line fix and asserts exactly which units recompile does not exist yet.

#### C25. Golden tasks show every key change

- **Rule:** the rendered tasks for report-jobs (prompt text, input anchors, cache key, answer schema) are insta snapshots in `mentalc/src/stage4/snapshots/`. A task holds no volatile value, so nothing is normalized.
- **Why:** a diff in a golden task is exactly the signal that cache keys changed.
- **Enforced by:** `cargo test`.

## Open questions for the owner

- **Optional properties in answer schemas.** Nobody has checked whether strict structured outputs accept properties missing from `required`, which decides whether answer structs may use `Option<T>`. Until then every property is required.
- **Recording answers.** Re-recording after a prompt change needs a real build with an LLM. Decide who runs it and how the new answers are reviewed.
