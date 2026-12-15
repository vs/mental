# Dependencies

## Policy

- Adding: every new dependency gets a row in the log below, with the reason. The Stop hook blocks a lockfile change that adds a direct dependency without one (it reads uv.lock and Cargo.lock; in any other lockfile every change counts); upgrades, removals and the packages they pull in need none.
- Pinning: lockfiles pin every version. Only the package manager changes them; Claude can't edit them by hand.
- Upgrading: Upgrades are manual: check for updates weekly.

## Log

Log every dependency added, with the reason.

| Dependency | Component | Why | Added |
|---|---|---|---|
| rustfmt | model | Formatting (a toolchain component) | 2026-11-18 |
| clippy | model | Linting, with the pedantic group (a toolchain component) | 2026-11-18 |
| cargo-llvm-cov | model | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-18 |
| cargo-machete | model | Unused dependencies | 2026-11-18 |
| cargo-insta | model | Runs and reviews the snapshot tests of the insta crate (`cargo insta test`, `cargo insta review`), at the version the lock holds | 2026-12-10 |
| rustfmt | extract | Formatting (a toolchain component) | 2026-11-18 |
| clippy | extract | Linting, with the pedantic group (a toolchain component) | 2026-11-18 |
| cargo-llvm-cov | extract | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-18 |
| cargo-machete | extract | Unused dependencies | 2026-11-18 |
| cargo-insta | extract | Runs and reviews the snapshot tests of the insta crate (`cargo insta test`, `cargo insta review`), at the version the lock holds | 2026-12-10 |
| rustfmt | mentalc | Formatting (a toolchain component) | 2026-11-18 |
| clippy | mentalc | Linting, with the pedantic group (a toolchain component) | 2026-11-18 |
| cargo-llvm-cov | mentalc | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-18 |
| cargo-machete | mentalc | Unused dependencies | 2026-11-18 |
| cargo-insta | mentalc | Runs and reviews the snapshot tests of the insta crate (`cargo insta test`, `cargo insta review`), at the version the lock holds | 2026-12-10 |
| rustfmt | mentalvm | Formatting (a toolchain component) | 2026-12-10 |
| clippy | mentalvm | Linting, with the pedantic group (a toolchain component) | 2026-12-10 |
| cargo-llvm-cov | mentalvm | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-12-10 |
| cargo-machete | mentalvm | Unused dependencies | 2026-12-10 |
| cargo-insta | mentalvm | Runs and reviews the snapshot tests of the insta crate (`cargo insta test`, `cargo insta review`), at the version the lock holds | 2026-12-10 |
| rustfmt | mentaldbg | Formatting (a toolchain component) | 2026-12-13 |
| clippy | mentaldbg | Linting, with the pedantic group (a toolchain component) | 2026-12-13 |
| cargo-llvm-cov | mentaldbg | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-12-13 |
| cargo-machete | mentaldbg | Unused dependencies | 2026-12-13 |
| cargo-insta | mentaldbg | Runs and reviews the snapshot tests of the insta crate (`cargo insta test`, `cargo insta review`), at the version the lock holds | 2026-12-13 |
| serde | model | Derives the JSON form of the model's records and diagnostics ([model allowlist](../guidelines/model.md#dependency-allowlist)) | 2026-11-19 |
| serde_json | model | Reads and writes the model's canonical JSONL files | 2026-11-19 |
| proptest | model (dev) | Property tests of the ID parser, slugs and the JSONL round trip ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)); without default features, so no process is forked per case | 2026-11-19 |
| insta | model (dev) | Snapshots that freeze the JSONL format ([M22](../guidelines/model.md#m22-the-format-is-frozen-by-a-golden)); the owner chose insta for snapshots; without its default terminal colors | 2026-11-19 |
| serde | extract | Derives how `pyproject.toml` and `uv.lock` read into typed structs at the boundary ([extract allowlist](../guidelines/extract.md#dependency-allowlist)) | 2026-11-19 |
| toml | extract | Reads `pyproject.toml` and `uv.lock`, with the byte spans that anchor each record; without its default writer | 2026-11-19 |
| proptest | extract (dev) | Property tests that damaged build files never panic the build and that every record it writes is anchored ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)) | 2026-11-19 |
| clap | mentalc | The command line, derived from typed structs ([C18](../guidelines/mentalc.md#c18-a-typed-cli-with-two-renderers)); without its default terminal colors | 2026-11-19 |
| anyhow | mentalc, mentalvm | Adds what failed and how to fix it to each error the binary reports ([G9](../guidelines/README.md#g9-errors-by-layer)) | 2026-11-19 |
| serde_json | mentalc | Names a diagnostic's code in the text `mentalc` prints | 2026-11-19 |
| insta-cmd | mentalc, mentalvm (dev) | Runs the built `mentalc` or `mentalvm` and snapshots its exit code, stdout and stderr ([C22](../guidelines/mentalc.md#c22-cli-snapshots-are-few-and-filtered)) | 2026-11-19 |
| tempfile | mentalc, mentalvm (dev), extract (dev) | Temporary project directories for the CLI and file-system fault tests, and for extract's tests of facts, whose files ty must find on disk ([T12](../guidelines/testing.md#t12-inject-faults-through-seams-that-already-exist)); in mentalc itself, the fresh empty folder each `claude` call of the `agent-cli` backend runs in, removed after it, and the files that hold its stdin and output (2026-12-09) | 2026-11-19 |
| ruff_python_parser | extract | Parses each Python file into ruff's typed, CPython-shaped syntax tree, recovering from syntax errors ([X1](../guidelines/extract.md#x1-ruffs-parser-and-tys-crates-pinned-to-one-commit), [X4](../guidelines/extract.md#x4-always-parse_unchecked)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-19 |
| ruff_python_ast | extract | The syntax tree and its visitor, which the site walk runs on; same commit | 2026-11-19 |
| ruff_text_size | extract | The byte ranges of syntax nodes, which anchor each site; same commit | 2026-11-19 |
| ruff_db | extract | The file system, files and parsed modules ty's API works on, with the `os` feature; through it ty reads the environment read-only ([X5](../guidelines/extract.md#x5-pure-stages-one-module-each)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ruff_notebook | extract | Named by the `System` trait that the read-only wrapper implements; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ruff_ranged_value | extract | Wraps the options passed to ty (roots, environment, Python version) as ty's command line does; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_project | extract | ty's project database, set up with explicit options for one build unit ([X1](../guidelines/extract.md#x1-ruffs-parser-and-tys-crates-pinned-to-one-commit)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_ide | extract | "Go to definition", "go to declaration" and "go to type definition", which answer what a site names; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_python_semantic | extract | The semantic model: a receiver's type, which says why a site has no answer, and the signatures a call matches, which say what runs; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_python_core | extract | The program file a semantic model is built for; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_module_resolver | extract | Which module a definition's file is and whether it lies in a root, the standard library or `site-packages`; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| blake3 | mentalc, mentalvm | The generator hash of a pack, over its declaration and the source `mentalc` is built from (also a build dependency, for that source hash), and a pack's digest; in mentalvm, a run file's model hash and the suffix of a witness's file name ([G7](../guidelines/README.md#g7-stable-hashes), [mentalc allowlist](../guidelines/mentalc.md#dependency-allowlist), [mentalvm allowlist](../guidelines/mentalvm.md#dependency-allowlist)) | 2026-12-01 |
| biodivine-lib-bdd | mentalc | Reduced ordered BDDs over a behavior's predicates: the reach conditions that stage 4's summary checks compare guards with, and the assignment each failure names ([M18](../guidelines/model.md#m18-reach-conditions-as-bdds), [mentalc allowlist](../guidelines/mentalc.md#dependency-allowlist)); version 0.6.3, which pulls in `fxhash`, `byteorder`, `num-bigint`, `num-integer`, `num-rational` and `rand` 0.8 with `rand_core`, `rand_chacha`, `getrandom`, `ppv-lite86` and `zerocopy` ([G16](../guidelines/README.md#g16-banned-weight)'s exception); the owner kept it on 2026-12-10 although `fxhash` is unmaintained, until a release without it | 2026-12-09 |
| proptest | mentalc (dev) | The property test that the summary checks' reach conditions agree with a walk of every path of random behaviors ([M23](../guidelines/model.md#m23-the-guard-checker-has-a-brute-force-oracle), [T8](../guidelines/testing.md#t8-property-tests-are-reproducible)) | 2026-12-09 |
| schemars | mentalc | Derives the JSON Schema of stage 4's answer types, which constrains each LLM answer, from the same structs serde reads the answer with ([C7](../guidelines/mentalc.md#c7-answer-types-are-the-schema-and-the-validator), [mentalc allowlist](../guidelines/mentalc.md#dependency-allowlist)); version 1.2.3, which pulls in `dyn-clone`, `ref-cast` and `serde_derive_internals` | 2026-12-09 |
| serde | mentalc | Derives how stage 4's answers read, with unknown fields refused ([C7](../guidelines/mentalc.md#c7-answer-types-are-the-schema-and-the-validator)); already a dependency of model and extract | 2026-12-09 |
| insta | mentalc (dev) | Snapshots of stage 4's rendered tasks for report-jobs, whose diff shows every cache key change ([C25](../guidelines/mentalc.md#c25-golden-tasks-show-every-key-change)); already a dev dependency of model | 2026-12-09 |
| ureq | mentalc | Blocking HTTP with connect and total timeouts for the `api` backend's calls to the Anthropic API, with no async runtime ([C5](../guidelines/mentalc.md#c5-the-backend-is-synchronous), [C6](../guidelines/mentalc.md#c6-a-small-blocking-api-client), [mentalc allowlist](../guidelines/mentalc.md#dependency-allowlist)); version 3.5.2 with only the `rustls` feature (rustls on ring, the webpki roots), so no native TLS, gzip or JSON support; it pulls in `base64`, `http`, `httparse`, `ring`, `rustls`, `rustls-pki-types`, `rustls-webpki`, `ureq-proto`, `utf8-zero` and `webpki-roots` | 2026-12-09 |
| cargo-insta | model, mentalc, mentalvm (dev) | Accepts insta's pending snapshots, inline ones included, after review (`cargo insta review`, `cargo insta accept`), so no snapshot is edited by hand; pinned in `mise.toml` through mise's cargo backend, its version follows `insta` in `Cargo.lock` (owner choice, 2026-12-10) | 2026-12-10 |
| serde | mentalvm | The bound of the generic JSONL reader `load` reads each model file with ([mentalvm allowlist](../guidelines/mentalvm.md#dependency-allowlist)); already a dependency of model, extract and mentalc | 2026-12-10 |
| serde_json | mentalvm | Names a diagnostic's code when `load` refuses a build that reported an error, and writes and reads run files ([V17](../guidelines/mentalvm.md#v17-run-files-are-json)); already a dependency of model and mentalc | 2026-12-10 |
| clap | mentalvm | The command line, derived from typed structs; already a dependency of mentalc | 2026-12-10 |
| proptest | mentalvm (dev) | The property tests that random bytes in any model file give a refusal, never a panic, that every choice the step offers fires, and that a run file round-trips, its reader refuses or survives random, cut-off and changed text, and a witness's file name is one path component ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)); already a dev dependency of model, extract and mentalc | 2026-12-10 |
| insta | mentalvm (dev) | Inline snapshots of the trace of each step rule's scenario ([V19](../guidelines/mentalvm.md#v19-one-scenario-test-per-step-rule)); already a dev dependency of model and mentalc | 2026-12-10 |
| serde | mentaldbg | Derives the journal's entries, read with unknown fields refused, and the results printed as JSON ([mentaldbg allowlist](../guidelines/mentaldbg.md#dependency-allowlist)); already a dependency of model, extract, mentalc and mentalvm | 2026-12-13 |
| serde_json | mentaldbg | Reads and writes the session's journal, one JSON entry a line, and prints the results with `--json`; already a dependency of model, mentalc and mentalvm | 2026-12-13 |
| schemars | mentaldbg | Derives each action's input schema, which the MCP server's `tools/list` gives ([mentaldbg allowlist](../guidelines/mentaldbg.md#dependency-allowlist)); already a dependency of mentalc | 2026-12-13 |
| clap | mentaldbg | The command line, each action's arguments derived from a typed enum; already a dependency of mentalc and mentalvm | 2026-12-13 |
| anyhow | mentaldbg | Adds what failed and how to fix it to each error the binary reports ([G9](../guidelines/README.md#g9-errors-by-layer)); already a dependency of mentalc and mentalvm | 2026-12-13 |
| proptest | mentaldbg (dev) | The property tests that every journal entry round-trips and that any bytes parse or fail with a line and column, never a panic ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)); already a dev dependency of model, extract, mentalc and mentalvm | 2026-12-13 |
| tempfile | mentaldbg (dev) | Temporary projects for the CLI tests; already a dependency of mentalc and a dev dependency of mentalvm and extract | 2026-12-13 |
| toml | mentaldbg (dev) | The crate graph test reads each member's `Cargo.toml` ([G1](../guidelines/README.md#g1-fixed-crate-graph)); already a dependency of extract | 2026-12-13 |
