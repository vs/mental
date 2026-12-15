# Mental implementation guidelines

Rules for the code of each Rust crate in Mental. Each rule has a **Rule** (what to check), a **Why** and an **Enforced by** (a named lint, a test, a CI step, or "reviewer"). The ID prefix names the file: `G` this README, `T` [testing](testing.md), `M` [model](model.md), `X` [extract](extract.md), `C` [mentalc](mentalc.md), `V` [mentalvm](mentalvm.md). IDs are stable; a dropped rule leaves a gap in the numbering. The evidence behind the rules is in [findings](../findings.md#r-research).

## Files

| File | Covers |
|---|---|
| [README.md](README.md) | the workspace, cross-cutting rules G1-G21, project principles |
| [testing.md](testing.md) | layers, check helpers, fixtures, snapshots, properties, faults, coverage, determinism, speed (T1-T21) |
| [model.md](model.md) | record types, IDs, canonical JSONL, guards, diagnostics (M1-M24) |
| [extract.md](extract.md) | build files and Python to facts, packs, control flow, fixtures (X1-X22) |
| [mentalc.md](mentalc.md) | the compiler: pipeline, LLM tasks, backends, cache, ledger, CLI (C1-C25) |
| [mentalvm.md](mentalvm.md) | the interpreter: step, choices, replay, search, minimizer (V1-V25) |
| [mentaldbg.md](mentaldbg.md) | the debugger: its job, module layout and dependency allowlist |

## The workspace at a glance

One Cargo workspace at the repository root, one top-level folder per crate:

```text
model/      library               record format, IDs, guards, JSONL, Diagnostic        deps: serde, serde_json
extract/    library               build model, facts, mechanical model, static checks   deps: model, ruff, ty, ...
mentalc/    library + binary      pipeline, LLM tasks and backends, cache, ledger; packs/ and prompts/ embedded
mentalvm/   library + thin binary step, run, search, replay, minimize, levels
mentaldbg/  library + thin binary the session journal, stepping a run, the terminal and the MCP server

model <- extract <- mentalc
model <- mentalc
model <- mentalvm <- mentaldbg    mentalc and mentalvm never depend on each other, only on files
model <- mentaldbg
```

**I/O edges.** Only these files touch the file system, processes, network, environment, clock or stdio ([G4](#g4-io-and-ambient-inputs-only-at-named-edges)):

| Crate | Edge files |
|---|---|
| `model` | none |
| `extract` | none of its own; ty reads the project roots and the environment, read-only, inside `extract/src/python/resolve/` |
| `mentalc` | `main.rs`, `repo.rs`, `store.rs`, `cache.rs`, `ledger.rs`, `backend/api.rs`, `backend/agent_cli.rs`, `backend/replay.rs`, and the build script `build.rs` with the `source.rs` it compiles; `cli.rs` writes only to the `out` it is given |
| `mentalvm` | `main.rs`, `cli.rs` |
| `mentaldbg` | `main.rs`, `cli.rs` |

Test code (`tests/`, `tests.rs`, `mentaldbg/src/fixture.rs`) may also do I/O for temporary directories and fixture files.

**Exceptions.** A check that is wrong in one place gets a row in the Exceptions table of [CONTRIBUTING.md](../../CONTRIBUTING.md#exceptions) naming the path, the rule and why. The code suppresses it with `#[expect(lint, reason = "...")]`.

## Cross-cutting rules

### Architecture

#### G1. Fixed crate graph

- **Rule:** the workspace has exactly the edges drawn above, in `[dependencies]`, `[dev-dependencies]` and `[build-dependencies]`, and the root's `[workspace.dependencies]` names no `path`. `model` depends on no workspace crate. `mentalc` and `mentalvm` exchange only files in the model format. `mentaldbg` runs `mentalc` as a process, never as a dependency.
- **Why:** each tool can be built, tested and replaced alone.
- **Enforced by:** `mentaldbg/tests/crate_graph.rs`, which parses each member's `Cargo.toml`.

#### G2. Small public surface

- **Rule:** items are private or `pub(crate)` unless another crate or the crate's tests use them. No crate re-exports another crate's items with `pub use`. A new `pub` item or workspace edge is reviewed as an API change.
- **Why:** a `pub use` breaks encapsulation where no one sees it (rust-analyzer's style guide).
- **Enforced by:** reviewer.

#### G3. Functions over frameworks

- **Rule:** write the flow as plain function calls over typed data. No doer objects (`ThingDoer::new(..).do()`), no pass managers, registries or plugin systems, and no trait with a single implementation.
- **Why:** one person can follow the data flow in one place.
- **Enforced by:** reviewer. The one trait, `mentalc`'s `Backend`, has three implementations (`AgentCli`, `Api`, `Replay`).

### Side effects

#### G4. I/O and ambient inputs only at named edges

- **Rule:** only the edge files listed above call the file system, processes, network, environment, clock, threads or stdio. A new edge is a new row in that list.
- **Why:** pure code is reproducible and testable from a string fixture.
- **Enforced by:** reviewer. No `disallowed-methods` list is configured in `clippy.toml`.

#### G5. Input problems are data

- **Rule:** an analysis returns its result with a `Vec<Diagnostic>` and keeps going after a problem in its input. `Result` is for failures of the tool itself (I/O, a backend, a cache miss offline).
- **Why:** the user sees every problem at once, and the core cannot fail.
- **Enforced by:** reviewer; G4 keeps I/O errors out of the core.

### Determinism

#### G6. Ordered collections only

- **Rule:** no `HashMap` or `HashSet`. Use `BTreeMap`, `BTreeSet` or a sorted `Vec`, and sort every list before it reaches output.
- **Why:** hash iteration order leaks into files, IDs and schedules.
- **Enforced by:** reviewer; determinism tests ([T18](testing.md#t18-deterministic-and-hermetic)).

#### G7. Stable hashes

- **Rule:** every hash that is stored, printed or compared across processes is blake3 over canonical bytes, never `std::hash::Hash`, `DefaultHasher` or ahash.
- **Why:** `Hash` output is not portable across platforms and Rust versions.
- **Enforced by:** reviewer; the cache key property tests ([C12](mentalc.md#c12-the-cache-key-is-content-never-the-llm)).

#### G8. Seeds and clocks are parameters

- **Rule:** code that needs time or randomness takes `now` or a `seed` as a parameter. Only an edge reads the clock or entropy, and a command that picks a seed prints it.
- **Why:** runs and tests reproduce bit for bit.
- **Enforced by:** reviewer.

### Errors, diagnostics and exit codes

#### G9. Errors by layer

- **Rule:** a library returns its own hand-written error enum. A binary adds `anyhow` context to each error saying what failed and how to fix it. Messages start lowercase and end without a period. `unwrap` appears only in tests, and `expect` only for an invariant it names.
- **Why:** an error reads as a chain of causes and tells the user what to do next.
- **Enforced by:** clippy `unwrap_used`; reviewer.

#### G10. One diagnostic type, two renderers

- **Rule:** every problem a tool reports about the model is a `model::Diagnostic` with a stable `Code`, rendered only as human text or as `diagnostics.jsonl`.
- **Why:** `mentalvm` and `mentaldbg` read `diagnostics.jsonl`, and one format per direction is enough.
- **Enforced by:** the exhaustive `match` on `Code` under `#![deny(clippy::wildcard_enum_match_arm)]`; reviewer.

#### G11. Fail rather than degrade

- **Rule:** a missing input or key, an unknown field or format version, a cache miss offline and exhausted repairs each end the command with an error that says how to fix it. No code path writes a partial model or falls back silently.
- **Why:** a degraded model is later read as complete.
- **Enforced by:** one test per failure path ([T12](testing.md#t12-inject-faults-through-seams-that-already-exist)); reviewer.

#### G12. Exit codes and a thin main

- **Rule:** `main.rs` only reads its ambient inputs, calls the library, and writes the error chain to stderr. A broken pipe exits quietly. Otherwise a binary exits with:
  - 0 on success;
  - 1 when the command ran and found error-level problems (failed checks, repairs exhausted, a violation found by search);
  - 2 when the tool itself failed (I/O, a backend, an offline cache miss, bad usage).
- **Why:** scripts and agents branch on exit codes, and the library stays testable without a subprocess.
- **Enforced by:** `insta_cmd` snapshots record every exit code; the broken-pipe tests in `mentalc/tests/run.rs` and `mentalvm/tests/cli.rs`; reviewer.

### Formats

#### G13. JSON out, TOML in, no YAML

- **Rule:** machine output is JSON or JSONL, human-written input (packs) is TOML, and no YAML crate is used. `mentalc`'s commands and `mentaldbg`'s actions have a `--json` form, and `mentaldbg mcp` serves the same results to an agent. `mentalvm`'s interface is its human text and its JSON run files.
- **Why:** one format per direction, and the model is JSONL.
- **Enforced by:** reviewer; `Cargo.lock` holds no YAML crate.

#### G14. Serializable types are contracts

- **Rule:** only file formats and boundary types derive `Serialize` and `Deserialize`: model records, run files, the journal, the ledger, cache entries, packs, answer types, and CLI and MCP view structs. Phase-internal types never do.
- **Why:** a serializable type is a compatibility promise; keep it small.
- **Enforced by:** reviewer.

### Dependencies and size

#### G15. Every dependency justified once

- **Rule:** each dependency appears once in `[workspace.dependencies]`, with a comment above it saying why. Members name it as `foo.workspace = true`. Each crate uses only its allowlist (in its guideline file). A new crate, transitive ones included, is a reviewed change.
- **Why:** shorter compile times, fewer things to break, and a codebase one person can own.
- **Enforced by:** `cargo machete`; reviewer.

#### G16. Banned weight

- **Rule:** no `async fn` and none of: `tokio` or any async runtime, `salsa`, `comemo`, `rmcp`, `tree-sitter*`, `ruff_python_semantic`, `jsonschema`, `reqwest`, `mockall`, `expect-test`, `serde_yaml`, `rand`, `ahash`. What `model` and `mentalvm` ship holds none of them; elsewhere there are three exceptions:
  - whatever the pinned ruff and ty crates pull into `extract` ([X1](extract.md#x1-ruffs-parser-and-tys-crates-pinned-to-one-commit)), salsa, rayon and rand among them;
  - `rand` through `proptest`, a dev-dependency [T8](testing.md#t8-property-tests-are-reproducible) requires;
  - `rand` 0.8 through `biodivine-lib-bdd` in `mentalc`, which never calls the random functions of `biodivine-lib-bdd` that use it.
- **Why:** each listed crate solves a problem Mental doesn't have, at a cost it can't afford (rmcp: 61 crates and mandatory tokio for a few tools; jsonschema: 64 crates). ty's tree is the price of resolving references with a real type checker, paid in one crate.
- **Enforced by:** reviewer.

#### G17. Size limits

- **Rule:** keep functions short and parameter lists small; split a function by job rather than pass a literal `bool` or `Option` to select behavior.
- **Why:** one person can hold a small unit in their head.
- **Enforced by:** clippy pedantic `too_many_lines` (100 lines), `too_many_arguments` (7) and `fn_params_excessive_bools`; reviewer for literal arguments.

#### G18. One lint configuration

- **Rule:** lints are set once, in the workspace `Cargo.toml` and `clippy.toml`. Crate-specific lints are inner attributes at a crate root. A suppression is `#[expect(lint, reason = "...")]`, never `#[allow]`, and has a row in the Exceptions table.
- **Why:** one command checks everything, and a stale suppression fails.
- **Enforced by:** CI `cargo clippy --all-targets --no-deps -- -D warnings` with `allow_attributes` and `allow_attributes_without_reason`; each crate's `tests/setup.rs`.

#### G19. No non_exhaustive inside the workspace

- **Rule:** no `#[non_exhaustive]` on any type.
- **Why:** it exists for published crates with outside users. Inside one workspace it forces `_` arms and hides missing cases.
- **Enforced by:** reviewer.

### Style

#### G20. Plain data and concrete signatures

- **Rule:** a field is public unless an invariant protects it. There are no setters, and getters return borrows. Settings travel as explicit parameters, never in long-lived state. Functions across crate boundaries take concrete types, never generic parameters or `AsRef` polymorphism.
- **Why:** less code, local reasoning, and no monomorphization cost at crate edges.
- **Enforced by:** reviewer.

#### G21. Preconditions in types

- **Rule:** express preconditions as types (`Id`, `Slug`, `Guard`) and parse outside input into them once, at the boundary. Push branching up to the caller. Inner code does not re-validate.
- **Why:** the compiler carries the proof, and each check exists once.
- **Enforced by:** reviewer.

## Project principles

[`docs/alpha/principles.toml`](../alpha/principles.toml) registers eight project principles taken from these rules, for alpha's reviewer; two more are alpha's own.

| Principle id | Title | Carries |
|---|---|---|
| `fixed-crate-graph` | Five crates, one direction | G1, G2 |
| `pure-core` (alpha) | Logic in the middle, side effects at the edges | G4, G5, C2, C4, X5, V1, V16 |
| `deterministic-output` | Same inputs, same bytes | G6, G7, G8, M7, X16, V6, T18 |
| `fail-rather-than-degrade` | A partial result is an error | G11, M9, M10, C11, C13 |
| `no-bloat` | Every line and crate earns its place | G3, G15, G16, G17, M20, X17, V18 |
| `one-canonical-form` | One text form per identity | M1, M2, M3, M7 |
| `extractors-never-guess` | Unknown is recorded, never guessed or dropped | X7, X8, X9 |
| `one-judge-for-every-backend` | Every LLM answer passes the same checks | C4, C9, C11 |
| `semantics-stay-in-the-step` | Reductions live in strategies, never in the step | V3, V5 |
| `exhaustive-testing` (alpha) | Exhaustive testing | T1-T21 |
