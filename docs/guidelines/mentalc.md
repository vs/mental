# `mentalc`: guidelines

**Status: Accepted by the owner on 2026-11-14.** Distilled from [mentalc_architecture.md](../research/implementation-guidelines/notes/mentalc_architecture.md) and [mentalc_llm_loop_mcp.md](../research/implementation-guidelines/notes/mentalc_llm_loop_mcp.md), with parts of [testing_strategy.md](../research/implementation-guidelines/notes/testing_strategy.md). The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`mentalc` compiles one repository's working tree into a complete model. It owns:

- the six stages of the [specification](../specification.md#4-the-build-at-a-glance), in one function, and the gate between stages 2 and 3;
- tasks, prompts and answer types;
- the LLM backends and the task protocol (`task next`, `task submit`);
- running the static checks of `extract::checks` after stage 3, the checks of the LLM stages, and repairs; checks that need a run belong to `mentalvm check`;
- the answer cache and the call ledger;
- the CLI and the MCP stdio server;
- the packs and prompts, as data embedded in the binary.

**It never:** runs the model (it does not depend on `mentalvm`); writes a partial model; extracts facts itself (that is `extract`); lets an LLM drop an obligation, decide feasibility or invent an ID (spec 9.1); calls a live LLM in a test.

## Module layout

```text
mentalc/
  src/
    main.rs           thin: parse args, find the Mental folder, call run, report    [edge: stdio, env, exit]
    lib.rs            pub fn run(cli, dir, env, input: &mut dyn Read, out: &mut dyn Write) -> anyhow::Result<Status>
    cli.rs            clap derive; human and JSON rendering                         [edge: stdout]
    config.rs         mentalc.toml -> Config (role -> backend and LLM, repair cap)
    repo.rs           RepoSnapshot: reads files, writes `.mental/`                  [edge: fs]
    store.rs          the project store and the user store of packs                [edge: fs]
    packs.rs          the declarations compiled in; a pack's place, files and digest
    source.rs         the hash of the Rust source, compiled into build.rs           [edge: fs]
    build.rs          the pipeline: one function, phases in spec order
    stage/            gate.rs mechanical.rs group.rs
                      link.rs load.rs close.rs levels.rs  (each a pure function)
                      (stages 1 and 2 are extract::build_model and extract::extract; levels.rs is the closing-rules strategy)
    stage4.rs         stage 4: Stage4, its build state machine (ready_tasks, accept, fail, finish)
    stage4/           task.rs: Task and Role, each role's task and its repair rendered from the embedded templates
                      answer.rs: answer types (deny_unknown_fields), the source of their schemas
                      schema.rs: an answer type's schema, derived with schemars and restricted to structured outputs
                      checks.rs, checks/reach.rs, checks/words.rs: the checks of spec 9.2
                      snapshots/: the rendered tasks of report-jobs (C25)
    cache.rs          canonical answers by hash, and an entry per accepted item     [edge: fs]
    ledger.rs         calls.jsonl, a line per call                                  [edge: fs]
    rounds.rs         the round driver: each task from the cache, the rest from the backend or the agent
    backend.rs        trait Backend, Attempt, and Llm, the backend `--llm` picks: `agent`, or a Driven one
    backend/agent_cli.rs  the agent-cli backend: Claude Code headless, a process per call [edge: process]
    backend/api.rs    the api backend: a Message Batch per round over HTTP          [edge: network]
    backend/replay.rs the replay backend: a file's answers, by role and subject     [edge: fs]
    mcp.rs            serve(reader: impl BufRead, writer: impl Write)
  build.rs            the build script: hashes the source into a pack's generator     [edge: fs]
  prompts/            <name>.md templates (system, vocabulary, name, summarize, step, charter, repair), embedded with include_str!
  prompts.lock        template -> (version, blake3 hash)
  tests/              cli.rs  mcp.rs  report_jobs.rs  run.rs  stage4.rs
```

The static checks (structural, anchor, atomicity, composition and machine) come from `extract::checks` ([M12](model.md#m12-checking-is-one-pure-pass-that-never-stops-early)); phase 2 is `extract::extract`. `build.rs` returns the model files as bytes and writes nothing; `repo.rs` writes them to `.mental/model/`.

## Dependency allowlist

| Kind | Crates |
|---|---|
| workspace | `model`, `extract` |
| normal | `serde`, `serde_json`, `toml` (config, packs), `blake3` (cache keys, prompt hashes, a pack's generator hash and digest), `clap` (derive), `thiserror` (typed errors of cache, ledger, backends), `anyhow` (context at the binary layer), `biodivine-lib-bdd` (the reach conditions that stage 4's summary checks compare guards with, [M18](model.md#m18-reach-conditions-as-bdds)), `ureq` (blocking HTTP with rustls, `api` backend), `schemars` (answer schemas), `tempfile` (the `agent-cli` backend's empty folder and stdio files) |
| dev | `insta` (with `json`, `filters`, `redactions`), `insta-cmd`, `proptest`; `model` with the `testkit` feature |

Explicitly not: `tokio` or any async runtime, `rmcp`, `reqwest`, `jsonschema`, `salsa`, `comemo`, `mockall`, `assert_cmd`, `wiremock` ([G16](README.md#g16-banned-weight)).

## Rules

### Pipeline

#### C1. The pipeline is one function

- **Rule:** `build()` calls the phases of spec 4 in order as plain function calls over typed values; there is no `Phase` trait, registry or plugin system.
- **Why:** the data flow is visible in about 40 lines and matches the spec's Reads and Writes columns.
- **Source:** [typst `compile_impl`][typst-compile]; [jaq's explicit pipeline][jaq-lib]; [rust-analyzer "functions over objects"][ra-style-fn].
- **Enforced by:** reviewer; a test that asserts the phase order reported by `build --json`.

#### C2. Phases are pure and take only what they read

- **Rule:** every phase is a free function `fn phase(inputs: &...) -> (Output, Vec<Diagnostic>)` whose parameters are exactly its "Reads" column; the repository arrives as an in-memory `RepoSnapshot` loaded once by `repo.rs`. No phase receives a context object holding everything.
- **Why:** each phase can be tested alone from a fixture string, and its dependencies are visible in its signature.
- **Source:** [rust-analyzer ground state, architecture.md L25-L33][ra-arch-ground]; [typst `World`][typst-world].
- **Enforced by:** clippy `disallowed-methods` ([G4](README.md#g4-io-and-ambient-inputs-only-at-named-edges)); reviewer.

#### C4. One judge for every backend

- **Rule:** the LLM core is `Stage4`, a pure state machine with four operations (spec 9.3): `ready_tasks() -> Vec<Task>`, `accept(&Task, &Value) -> Accepted`, `fail(&Task, reason)` and `finish(Asker) -> Result<Finished, Vec<Diagnostic>>`, the `Asker` (the build, or the coding agent) telling how an unchecked unit's diagnostic says to ask it anew. `ready_tasks` returns one round: every task whose inputs are ready, and the repairs of the round before; it is empty when the build is done. `pack(Vec<Task>, size)` merges a round's first-asked names into tasks of `size` names, after the cache has settled what it can, and `units(&Task)` gives the unit keys a task asks about, which a packed call's ledger line lists. All checking and repair happen inside `accept`, which does no I/O: it returns each accepted item under its cache key with its own answer, and every failure. Only the driver around `Stage4` looks up and writes the cache, appends the ledger and asks the backend. Backends never call checks. Commands are stateless: `task next` returns one task of the current round, and `task next` and `task submit` rerun the pipeline from the repository plus `.mental/` until the first cache miss, so no session file exists.
- **Why:** the pull backend inverts control, every backend must be judged identically (spec 9.3), and nothing can drift between calls; a pure core keeps stage 4 testable with canned answers and needs no async code.
- **Source:** [rust-analyzer "stateless a-la HTTP", architecture.md L241-L245][ra-arch-stateless]; derived from [rust-analyzer's pure core][ra-arch-core], as no studied project has an LLM inside its pipeline; [SysMoBench in-memory attempt counter][smb-server] (counterexample).
- **Enforced by:** G4's lint keeps the cache, the ledger and backends out of `Stage4`; a test that every backend goes through `accept`; the pull-protocol property test ([C23](#c23-the-pull-protocol-is-tested-at-three-layers)).

### Backends

#### C5. The backend is synchronous

- **Rule:** `trait Backend { fn name(&self) -> &'static str; fn pack(&self) -> usize { 1 } fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>); }`, `pack` being how many names the backend asks in one call, and one attempt per task in the round's order, each an answer or the reason the call gave none, with its tokens and cost; a `BackendError` is a backend that cannot answer at all, returned with the attempts it gave before it stopped, so the driver logs and caches every call the round already paid for before the build stops. It is implemented by the push backends of version one, `agent-cli`, `api` and `replay`. The `agent` backend implements nothing: it is the CLI surface, `task next` and `task submit`, over `ready_tasks` and `accept` (the MCP tools follow in milestone 7). `agent-cli` packs up to 25 names to a call and runs its calls one after another, each a `claude` process, the first executable `claude` on the `PATH` `Env` carries, started by its absolute path with the flags of spec 9.3 in a fresh empty temporary directory, with a time limit of 10 min per process: on the limit the process is killed and the task gets a `BackendError` that says which limit was hit. A refusal, `max_tokens` or `error_max_structured_output_retries` is a failed attempt, repaired like a failed check. A missing `claude` binary, a `claude` that cannot be run, a result that says it is not signed in, any other error result, or output that is not its JSON result is a `BackendError` that names the fix (install Claude Code or pass `--llm api` with `ANTHROPIC_API_KEY`, run `claude` and `/login`, or rerun to reuse every answer already cached).
- **Why:** 15 calls per build need no concurrency, and an async runtime would add dozens of crates. A round, not a task, is the unit so that `api` can send it as one batch and `agent-cli` can pack small tasks. Accepted and written into spec 9.3.
- **Source:** [rmcp `Cargo.toml`, tokio mandatory][rmcp-cargo]; spec 9.1 cost estimate (F-S10).
- **Enforced by:** tidy tests `banned_crates` and `no_async`; `agent-cli` tests that put a stub `claude` on the `PATH` they pass in, which records its arguments, folder and stdin, answers, is not signed in, refuses, exits non-zero, prints malformed JSON, cannot be run or never exits (with the limit passed in short), and CLI tests with no `claude` on `PATH` and with a stub that answers a whole build.

#### C6. A small blocking API client

- **Rule:** the `api` backend sends each round as one Message Batch of raw Messages API requests through `ureq`, one request per task with the task's ID as its `custom_id`: it creates the batch, polls it with backoff until it has ended, then reads its results. It waits at most 25 h, an hour past the batch's own 24 h expiry, so it reads an expired batch's results once the batch has ended; past that, or on an `errored`, `expired` or `canceled` result, the task gets a `BackendError` (exit 2) that names the batch ID and says that a rerun reuses every answer already cached. Creating a batch is retried only on 429 and 529, which create nothing; polling and reading results are safe to repeat and are retried like any request below. Model IDs are fixed in code, one per task kind (spec 9.3); `temperature`, `top_p` and `top_k` are never sent; only 408, 409, 429, 5xx, 529 and transport errors are retried, at most twice, after the wait `retry-after` gives or else 1 s and then 2 s, never longer than a poll, and `x-should-retry` decides over the status but never makes a creation repeatable; there is no jitter, since one client sends at most three attempts. `stop_reason` `refusal` or `max_tokens` is a failed attempt, repaired like a failed check, not a `BackendError`, and so is an answer that is not JSON; the attempts of the tasks that succeeded are returned with a lost task's `BackendError`, so the driver logs and caches what the batch paid for. A missing key is an error that names the variable to set, and a 401 names it too. Results are read only from a URL under the API's base, and the agent has no proxy and follows no redirect, since `ureq` would send `x-api-key` along, so the key goes nowhere else. Prices are fixed in code per model, and a task for a model with none is a `BackendError` before any request. Every request has a connect timeout of 10 s and a total timeout of 10 min, set on the `ureq` agent. A timeout of a poll or a read is a transport error: it is retried like one, since neither changes anything on the server, and after the last attempt it is a `BackendError` (exit 2) that says which limit was hit and that a rerun reuses every answer already cached. A timeout while creating a batch is that `BackendError` at once, since the batch may exist.
- **Why:** a batch costs half as much as the same requests sent one by one, and a round is already a set of independent tasks; there is no official Rust SDK, and clust shows a typed wrapper's bloat and staleness; sampling parameters are rejected by the current API version. `ureq` has no timeout by default, so a stalled socket would hang the build instead of failing it.
- **Source:** [Codex retry policy][codex-retry]; [clust's hard-coded model enum][clust-model]; Anthropic claude-api reference (`shared/tool-use-concepts.md`, `shared/error-codes.md`).
- **Enforced by:** `mentalc/tests/api.rs`, against a local listener that records each request and answers from a script: the exact batch request asserted as JSON; results matched by `custom_id` out of order, with tokens and cost worked by hand; a batch in progress and ended; results that succeeded, errored, expired, were canceled, were missing, did not read or named an unknown task, with the succeeded ones kept beside the error; refusal, `max_tokens` and an answer that is not JSON; 401, 429 with `retry-after`, 503 with the backoff, 529 and 500 with `x-should-retry`; a results URL elsewhere, and one that redirects to a second listener, which receives nothing; the batch wait at, just below and just above its limit, passed in short; a listener that accepts and never answers or hangs up, with the timeout passed in short, asserting the retry count and the error text. Unit tests in `mentalc/src/backend/api/tests.rs` of the retry classification as a pure function, and of the cost at, just below and just above Haiku's long-prompt line.

### Answers and prompts

#### C7. Answer types are the schema and the validator

- **Rule:** answer types are Rust structs with `#[serde(deny_unknown_fields)]`, and deserialization is the structural validator. The JSON Schema sent to the LLM is derived from the same types with schemars (draft 07, subschemas inlined, doc comments as descriptions, no `$schema` or title), then passed through one transform that rejects `$ref` (so recursion), numeric and length keywords, integer types and objects without properties (maps), marks every property required, sets `additionalProperties: false` on every object, and rewrites `oneOf` to `anyOf`. Constraints a schema can't express are checks. No JSON Schema validator crate.
- **Why:** one source of truth for shape; the Anthropic structured-output subset rejects recursion and constraint keywords; a validator crate costs 64 crates for what serde already does.
- **Source:** [schemars `schema_exprs.rs`][schemars-exprs]; Anthropic claude-api reference, structured outputs.
- **Enforced by:** test over every role's schema (the subset check passes, and each schema is in its role's task snapshot); a test per rejected keyword kind; property test that random JSON never panics the deserializer and an unknown field is always rejected.

#### C8. Prompts are versioned data

- **Rule:** templates live in `prompts/<name>.md`, the system prompt and one per role, and are embedded with `include_str!`; `prompts.lock` pins `(version, blake3)` per template, one line each, and is the only place a version is written.
- **Why:** prompts are reviewable data, and the version in the ledger must mean something.
- **Source:** [Codex `prompts/src/compact.rs`][codex-prompts]; spec 9.4.
- **Enforced by:** unit test that fails when a template's hash differs from its lock line, with a message that says to raise the version and write the new hash; insta snapshot of each role's task rendered on report-jobs.

### Checks and repair

#### C9. Checks are pure and re-run on every cache hit

- **Rule:** each check of spec 9.2 is a pure function over the model returning diagnostics; checks run on fresh answers and again on every cache hit.
- **Why:** a stricter check then turns exactly the now-failing stored answers into repairs, so the check version needs no place in the cache key.
- **Source:** [ruff caches only clean results][ruff-diagnostics]; the LLM note, section 4.
- **Enforced by:** test that a cached answer that now fails a check yields a repair, not acceptance.

#### C10. A repair names every failure

- **Rule:** a repair task carries the original inputs, the previous raw answer and, per failure, the check, record ID, rule, evidence (for an anchor: the quote, the file and the closest actual lines) and what passed. It asks for the whole answer again under the same schema.
- **Why:** the model can fix only what it is shown; global checks (coverage, guard algebra) need a whole answer to re-check uniformly.
- **Source:** [Aider's failed-block message, `editblock_coder.py` L41-L123][aider-edit].
- **Enforced by:** insta snapshot of a repair task per check kind; unit test that every failure variant renders non-empty evidence.

#### C11. Repairs are capped and the build fails closed

- **Rule:** repairs are capped at 3 per unit (the vocabulary, one record's name, one behavior's summary), a constant in code, not config; a call that gives no answer counts as a failed one. On exhaustion the build fails with one `term-unchecked`, `name-unchecked` or `summary-unchecked` per unit, quoting its last failure. There is no fail-open path and no "model with gaps". The one exception is a vocabulary with kept terms (spec 9.3): those passed their checks, so once the answers adding to them are exhausted, the kept terms stand, with a `term-addition-unchecked` warning.
- **Why:** fail rather than degrade (spec 9.3); Specula's stop gate fails open and is the counterexample.
- **Source:** [Aider `max_reflections = 3`][aider-loop]; [SysMoBench correction loop][smb-method]; [Specula `stop_gate.py`][specula-gate].
- **Enforced by:** limit tests at 2, 3 and 4 failed answers of one unit ([T13](testing.md#t13-test-every-limit-at-its-edges)); a mutant that skips the cap must be caught.

### Cache and ledger

#### C12. The cache key is content, never the LLM

- **Rule:** the key is spec 9.4's. A summary's is the blake3 of its role, its task's prefix (the system prompt, the template, the glossary and the answer schema) and its slice, each part with its length before it: the exact bytes of the request, without the model and effort. A name's is the blake3 of `name` and its record's ID, and the vocabulary's of `vocabulary` and the system's ID. Code enters a summary's key by the exact slice placed in the prompt, anchors without their line numbers; the LLM identity never enters any key. An answer is hashed in canonical form, keys sorted and no whitespace, never as the bytes a backend sent.
- **Why:** unrelated edits and model changes invalidate nothing (spec 9.4), a forgotten version bump can't serve stale answers, and a name stays while its record does (spec 9.1). Once a summary's slice holds its callees' summaries, an unchanged callee summary stops recompilation above it (early cutoff, as Salsa's backdating and ninja's `restat` do, without revision counters).
- **Source:** [ruff `cache_key.rs`, `Hash` is not portable][ruff-cachekey]; [Salsa `backdate.rs`][salsa-backdate]; [ninja `graph.cc` L225-L262][ninja-graph].
- **Enforced by:** stage 4's tests that a summary's key ignores the model, the effort and its anchors' line numbers and changes with one byte of its slice, and that a name's key depends only on its record's ID; the cache's test and property test that answers differing only in whitespace and key order hash the same.

#### C13. The cache keeps paid answers safe

- **Rule:** the cache is a hand-written store. An answer is kept once, in canonical form, at `.mental/answers/<hash>.json`; an accepted item's entry, `.mental/cache/<key>.json`, holds `{"answer":"<hash>"}`. Each file is written by temp file, synced, and rename; a failed write or rename removes the temp file. An entry that does not read, or names an answer that is missing, unreadable or no longer hashing to its name, is a `CacheError` naming the entry and the fix (delete it and build again), which exits 2; it is never treated as a miss. Nothing is evicted by age; in `check` mode and with `--offline`, a miss exits 2.
- **Why:** an entry is a paid, non-deterministic judgment that defines the model; Salsa is 27.7k lines with persistence still a prototype and solves an in-memory problem.
- **Source:** [ruff atomic write, `cache.rs` L157-L199][ruff-cache-write]; [Salsa `Cargo.toml` and CHANGELOG][salsa-cargo]; ruff's silent reset and 30-day eviction ([`cache.rs` L100-L133][ruff-cache-evict]) are deliberately not copied.
- **Enforced by:** cache unit tests (round trip; a corrupt entry, a missing answer, an answer that no longer hashes to its name and an unreadable file are each an error naming the entry; a failed write, sync or rename leaves no entry and no partial file); the property test that any entry text is an error naming it; CLI test that an offline miss exits 2.

#### C14. Every recompile is explained

- **Rule:** `build --json` lists each cache miss with the input hash that changed.
- **Why:** spec 9.4's promise ("a one-line fix recompiles exactly these units") becomes observable and testable.
- **Source:** [ninja `-d explain`, `graph.cc`][ninja-graph].
- **Enforced by:** CLI snapshot of the explanation; the one-line-fix test ([C24](#c24-the-golden-report-jobs-build)).

#### C15. The ledger is append-only and crash-safe

- **Rule:** every call, failed and repair calls included, appends exactly one complete JSON line to `calls.jsonl` (one `write_all`, then `sync_data`) after its answer is kept and before its items are cached; answers are stored by their canonical hash in `.mental/answers/`, never inline; a line that does not read, as a torn last line, is a `LedgerError` naming the ledger and the line when the ledger is opened, which exits 2. A line names each accepted item's cache key and answer hash, so every record's `call` names a hash the ledger holds. A line names the key of the unit it asked for, and its checks list only the failures. Under the backends `build` drives itself, the ledger is never read back to count a unit's tries: `Stage4` counts them per build. The `agent` backend counts them across `mentalc task` processes from the ledger's `agent` lines since the unit was last accepted, each naming the task as it is asked now, so the count survives between processes and a code change starts it afresh (spec 9.4).
- **Why:** audit and LLM comparison (spec 9.4), and crash safety for the pull backend.
- **Source:** [Codex rollout recorder][codex-rollout]; Aider `--llm-history-file`.
- **Enforced by:** ledger unit tests (one whole line per append; a torn last line, a line that does not read and a failed append or sync each name the ledger); the property test that any ledger text opens or names the ledger; property test with crash and reopen ([C23](#c23-the-pull-protocol-is-tested-at-three-layers)); `tests/stage4.rs`'s test that the ledger line count equals the number of backend calls and that every record's `call` names an item of a line; each ledger line deserializes into a `deny_unknown_fields` struct.

### MCP and CLI

#### C16. A hand-written, synchronous, dual-era MCP server

- **Rule:** `mentalc mcp` is line-delimited JSON-RPC over `serve(impl BufRead, impl Write)`, sequential, returning on end of input. It answers both eras: 2025-11-25 (`initialize`, `notifications/initialized`, `ping`) and 2026-07-28 (`server/discover`, `_meta` protocol version, `resultType`, `ttlMs`, `cacheScope`); unknown methods get `-32601`, malformed lines `-32700`, bad parameters `-32602`. All MCP code and version constants live in `mcp.rs`.
- **Why:** zero added crates against rmcp's 61 and an async runtime, stable against three SDK majors in five months, testable in memory.
- **Source:** [rmcp `Cargo.toml`][rmcp-cargo] and [CHANGELOG][rmcp-changelog]; [MCP 2026-07-28 changelog][mcp-changelog]; [MCP stdio transport][mcp-stdio]; [MCP versioning][mcp-versioning].
- **Enforced by:** insta transcript tests per era built from the spec's own examples; a subprocess test of clean exit on end of input; a manual Claude Code and Codex smoke check at each release (reviewer checklist).

#### C17. A fixed tool list over shared core functions

- **Rule:** the tools are `mental_task_next` and `mental_task_submit(task_id, answer)`, in that order. The per-task answer schema travels inside the task, never as a dynamic `inputSchema`. Check failures, unknown or stale `task_id`s and exhausted repairs return a normal result with `isError: true` and the repair text; only protocol faults are JSON-RPC errors. The CLI and MCP call the same core function per operation.
- **Why:** MCP forbids `tools/list` varying as a side effect, recommends server-minted handles, and says clients feed `isError` results back to the model; sharing the core keeps both surfaces thin.
- **Source:** [MCP tools, `tools.mdx` L60-L66, L690-L785][mcp-tools]; [SysMoBench returned errors as plain text][smb-server] (counterexample).
- **Enforced by:** snapshot of `tools/list`; test that every check failure maps to `isError: true`.

#### C18. A typed CLI with two renderers

- **Rule:** the CLI is clap derive; every command has `--json`, which prints the model's own JSON (diagnostics as `model::Diagnostic` lines), and otherwise prints human text; only `cli.rs` and `main.rs` print. `mentalc.toml` is parsed once into a `deny_unknown_fields` `Config` that is passed explicitly and has no `Default`.
- **Why:** one schema for agents and scripts; ruff's 12 output formats are bloat here.
- **Source:** [ruff JSON view `render/json.rs`][ruff-json]; [rust-analyzer config rules, style.md L406-L445][ra-style-config].
- **Enforced by:** clippy `print_stdout`, `print_stderr` with `#[expect]` only in `cli.rs` and `main.rs`; CLI snapshots ([C22](#c22-cli-snapshots-are-few-and-filtered)).

### Tests (beyond [testing.md](testing.md))

#### C19. Phase tests go through one check helper with a fixture DSL

- **Rule:** each phase's `tests.rs` has one `#[track_caller] fn check(fixture: &str) -> String` that builds typed inputs from a fixture string (`//- path/to/file.py` headers for a miniature repository, `//- answers/<role>/<unit>.json` blocks for canned answers), runs only that phase and returns a stable text rendering, which each test compares with its own inline insta snapshot. Expected check diagnostics are written next to the code they anchor (`# mental: stranded-state`).
- **Why:** refactoring touches one helper, not a hundred tests.
- **Source:** [rust-analyzer fixture DSL][ra-fixture]; [rust-analyzer data-driven tests, architecture.md L416-L436][ra-arch-tests]; [typst inline annotations][typst-tests].
- **Enforced by:** reviewer.

#### C20. Tests never call a live model

- **Rule:** tests use the `replay` backend (`--llm replay=<file>`: answers looked up by role and subject in a file of `{"role","subject","answer"}` lines, such as `examples/report-jobs/answers.jsonl`, an error on any miss) or a scripted backend with hand-written answers, including invalid answers for every check kind (bad anchor, missing obligation, overlapping guards, unknown field, invented ID). Recording is an explicit step that needs an LLM key and fails without one.
- **Why:** sampling parameters are rejected, so recorded answers are the only source of determinism; every repair path must be covered without a model.
- **Source:** [Specula deterministic fixture adapter][specula-adapter]; [SysMoBench `ExistSpecAdapter`][smb-exist]; [Codex snapshot normalization][codex-normalize].
- **Enforced by:** CI has no API key and no network; 100% diff coverage on `check/`, `repair.rs`, `cache.rs`, `ledger.rs`.

#### C21. Backend failures are swept with a countdown

- **Rule:** a `Countdown<B: Backend>` wrapper fails call k (once, or every call from k on) for every k up to the dry-run call count, with each error kind (malformed answer, timeout, rate limit, refusal, missing key). After each run the build either failed with a clear error or succeeded after a repair, the cache and ledger are consistent, and a clean rerun gives a byte-identical model.
- **Why:** SQLite's fault-injection method, at the one external seam `mentalc` already has.
- **Source:** [SQLite testing][sqlite-testing]; [wasmtime `OomTest`][wt-oom].
- **Enforced by:** test helper `for_each_failure` ([T12](testing.md#t12-inject-faults-through-seams-that-already-exist)).

#### C22. CLI snapshots are few and filtered

- **Rule:** one `insta_cmd` snapshot per command and mode (`init`, `build`, `check`, `diff`, `task next`, `task submit`, each with and without `--json`) on a temp copy of a fixture tree, recording exit code, stdout and stderr, with filters for the temp path and the version.
- **Why:** typed messages rarely break at the protocol layer, so heavy tests stay few.
- **Source:** [ruff `CliTest`][ruff-cli]; [rust-analyzer test boundaries, architecture.md L390-L407][ra-arch-tests].
- **Enforced by:** `tests/cli.rs`.

#### C23. The pull protocol is tested at three layers

- **Rule:** (1) a property test drives `ready_tasks` and `accept` through generated operation sequences (`Next`, `Submit(valid or invalid)`, `SubmitStale`, `SubmitTwice`, `Reopen`, `CrashMidWrite`) and checks: the final model equals an uninterrupted run's, every ledger line is well formed, each accepted task appears once, repairs never exceed the cap, a stale or duplicate submit changes nothing; (2) a few subprocess tests run `env!("CARGO_BIN_EXE_mentalc")` for `task next` and `task submit`; (3) MCP transcripts run through `serve` in memory.
- **Why:** crash and resume are where pipelines break; every command being a fresh process gives "attach after kill" by construction.
- **Source:** [Specula fault-injection e2e suite][specula-faults].
- **Enforced by:** the tests; mutation testing on `task.rs` and `mcp.rs`.

#### C24. The golden report-jobs build

- **Rule:** `mentalc build --llm replay=answers.jsonl` on `examples/report-jobs` with the committed answers succeeds, and a second build with `--offline` writes the same model; the produced model matches the hand-written reference at `examples/report-jobs/model/`, for every kind written so far ([T6](testing.md#t6-the-golden-is-never-a-snapshot)), under a written comparison rule; the four findings of spec 8.2 are asserted by `Code` and anchor; a second test applies the one-line fix and asserts that exactly the expected units recompile. The test also runs on a release build.
- **Why:** the findings of spec 8.2 and the incremental rebuild of spec 9.4 become regression tests; the reference is a specification, so tooling never rewrites it ([T6](testing.md#t6-the-golden-is-never-a-snapshot)).
- **Source:** spec 8.2, 9.4, 14.2 and F-S10; [SQLite as-delivered testing][sqlite-testing].
- **Enforced by:** `tests/report_jobs.rs`, in debug and release CI jobs.

#### C25. Golden tasks show every key change

- **Rule:** the rendered tasks for report-jobs (prompt text, input anchors, cache key, answer schema) are insta snapshots in `mentalc/src/stage4/snapshots/`; a task holds no volatile value, so nothing is normalized.
- **Why:** a diff in a golden task is exactly the signal that cache keys changed.
- **Source:** [Codex context snapshots with normalization][codex-normalize].
- **Enforced by:** insta in CI.

## Open questions for the owner

- **Comparison rule for C24.** The reference model is hand-written; LLM-written prose (display names, case summaries) will differ. The comparison needs a written rule, for example "same records, IDs, references, obligations and findings; prose fields excluded".
- **Optional properties in answer schemas.** It is unverified whether Anthropic strict structured outputs accept properties missing from `required`, which decides whether answer structs may use `Option<T>`. Until then every property is required and no answer struct has an `Option<T>`: the otherwise case's guard is the empty string.
- **Recording answers.** Re-recording after a prompt change needs a real build with an LLM; decide who runs it and how the new answers are reviewed.

[ra-arch-ground]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/architecture.md#L25
[ra-arch-core]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/architecture.md#L451
[ra-arch-stateless]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/architecture.md#L241
[ra-arch-tests]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/architecture.md#L390
[ra-style-fn]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/style.md#L350
[ra-style-config]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/docs/book/src/contributing/style.md#L406
[ra-fixture]: https://github.com/rust-lang/rust-analyzer/blob/114dcb8d6f50aca1ef14d67b831a7560362f8f69/crates/test-utils/src/fixture.rs#L1
[typst-compile]: https://github.com/typst/typst/blob/84cca406aafe7f830ed3f37f1cc6f0c8b6b65a03/crates/typst/src/lib.rs#L100
[typst-world]: https://github.com/typst/typst/blob/84cca406aafe7f830ed3f37f1cc6f0c8b6b65a03/crates/typst-library/src/lib.rs#L63
[typst-tests]: https://github.com/typst/typst/blob/84cca406aafe7f830ed3f37f1cc6f0c8b6b65a03/tests/README.md#L128
[jaq-lib]: https://github.com/01mf02/jaq/blob/c6cc7d3721ccfb212f153006c4fc90c56567540c/jaq-core/src/lib.rs#L1
[ruff-cachekey]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff_cache/src/cache_key.rs#L1
[ruff-cache-write]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff/src/cache.rs#L157
[ruff-cache-evict]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff/src/cache.rs#L100
[ruff-diagnostics]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff/src/diagnostics.rs#L365
[ruff-json]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff_db/src/diagnostic/render/json.rs#L47
[ruff-cli]: https://github.com/astral-sh/ruff/blob/b140af2f48bddf33a1ae984174af3180236aaaaf/crates/ruff/tests/cli/main.rs
[salsa-cargo]: https://github.com/salsa-rs/salsa/blob/52b12a418909c9d982a842691c6eaacfc6d62936/Cargo.toml#L20
[salsa-backdate]: https://github.com/salsa-rs/salsa/blob/52b12a418909c9d982a842691c6eaacfc6d62936/src/function/backdate.rs#L15
[ninja-graph]: https://github.com/ninja-build/ninja/blob/1a8fee23135e57cda12d47aedb19f795353fa13c/src/graph.cc#L225
[aider-loop]: https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/coders/base_coder.py#L932-L944
[aider-edit]: https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/coders/editblock_coder.py#L41-L123
[specula-gate]: https://github.com/specula-org/Specula/blob/1a86e7e5ca7ff8567dbdadd39bbe2d953c63ed65/src/specula/stop_gate.py
[specula-adapter]: https://github.com/specula-org/Specula/blob/1a86e7e5ca7ff8567dbdadd39bbe2d953c63ed65/tests/e2e/fixtures/single_session_adapter.py
[specula-faults]: https://github.com/specula-org/Specula/blob/1a86e7e5ca7ff8567dbdadd39bbe2d953c63ed65/tests/e2e/test_single_session_faults.py
[smb-method]: https://github.com/specula-org/SysMoBench/blob/827899e489fb382b5a37c3c55a5ceb7bf38372c9/tla_eval/methods/direct_call/method.py
[smb-server]: https://github.com/specula-org/SysMoBench/blob/827899e489fb382b5a37c3c55a5ceb7bf38372c9/tools/submit_spec/src/submit_spec/server.py
[smb-exist]: https://github.com/specula-org/SysMoBench/blob/827899e489fb382b5a37c3c55a5ceb7bf38372c9/tla_eval/models/exist_spec_adapter.py
[codex-prompts]: https://github.com/openai/codex/blob/e9919f4b4ef9aa4b15af92589c7f44581d1ad26a/codex-rs/prompts/src/compact.rs
[codex-normalize]: https://github.com/openai/codex/blob/e9919f4b4ef9aa4b15af92589c7f44581d1ad26a/codex-rs/core/tests/common/context_snapshot/normalize.rs
[codex-retry]: https://github.com/openai/codex/blob/e9919f4b4ef9aa4b15af92589c7f44581d1ad26a/codex-rs/codex-client/src/retry.rs
[codex-rollout]: https://github.com/openai/codex/blob/e9919f4b4ef9aa4b15af92589c7f44581d1ad26a/codex-rs/rollout/src/recorder.rs
[clust-model]: https://github.com/mochi-neko/clust/blob/81fda7c644a6e01971c378e53f4d0afdb873a9b9/src/messages/claude_model.rs
[schemars-exprs]: https://github.com/GREsau/schemars/blob/4791bb7352555d339e45658ca09c092ed9fa1f5d/schemars_derive/src/schema_exprs.rs
[rmcp-cargo]: https://github.com/modelcontextprotocol/rust-sdk/blob/c644b75aafa0a437e5d814b5672d82ed6b4899ca/crates/rmcp/Cargo.toml
[rmcp-changelog]: https://github.com/modelcontextprotocol/rust-sdk/blob/c644b75aafa0a437e5d814b5672d82ed6b4899ca/crates/rmcp/CHANGELOG.md
[mcp-changelog]: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0175d20f8b2c49e0402c37c37ed39ae2be47277e/docs/specification/2026-07-28/changelog.mdx
[mcp-stdio]: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0175d20f8b2c49e0402c37c37ed39ae2be47277e/docs/specification/2026-07-28/basic/transports/stdio.mdx
[mcp-versioning]: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0175d20f8b2c49e0402c37c37ed39ae2be47277e/docs/specification/2026-07-28/basic/versioning.mdx
[mcp-tools]: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/0175d20f8b2c49e0402c37c37ed39ae2be47277e/docs/specification/2026-07-28/server/tools.mdx
[sqlite-testing]: https://www.sqlite.org/testing.html
[wt-oom]: https://github.com/bytecodealliance/wasmtime/blob/c52bc6d8fc7ebf2ba3f7e39ab3203a3c13c1d272/crates/fuzzing/src/oom.rs
