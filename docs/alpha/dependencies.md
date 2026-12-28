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
| serde | model | Derives the JSON form of the model's records and diagnostics | 2026-11-19 |
| serde_json | model | Reads and writes the model's canonical JSONL files | 2026-11-19 |
| proptest | model (dev) | Property tests of the ID parser, slugs and the JSONL round trip; without default features, so no process is forked per case | 2026-11-19 |
| insta | model (dev) | Snapshots that freeze the JSONL format; the owner chose insta for snapshots; without its default terminal colors | 2026-11-19 |
| serde | extract | Derives how `pyproject.toml` and `uv.lock` read into typed structs at the boundary | 2026-11-19 |
| toml | extract | Reads `pyproject.toml` and `uv.lock`, with the byte spans that anchor each record; without its default writer | 2026-11-19 |
| proptest | extract (dev) | Property tests that damaged build files never panic the build and that every record it writes is anchored | 2026-11-19 |
| clap | mentalc | The command line, derived from typed structs; without its default terminal colors | 2026-11-19 |
| anyhow | mentalc, mentalvm | Adds what failed and how to fix it to each error the binary reports | 2026-11-19 |
| serde_json | mentalc | Names a diagnostic's code in the text `mentalc` prints | 2026-11-19 |
| insta-cmd | mentalc, mentalvm (dev) | Runs the built `mentalc` or `mentalvm` and snapshots its exit code, stdout and stderr | 2026-11-19 |
| tempfile | mentalc, mentalvm (dev), extract (dev) | Temporary project directories for the CLI and file-system fault tests, and for extract's tests of facts, whose files ty must find on disk; in mentalc itself, the fresh empty folder each `claude` call of the `agent-cli` backend runs in, removed after it, and the files that hold its stdin and output (2026-12-09) | 2026-11-19 |
| ruff_python_parser | extract | Parses each Python file into ruff's typed, CPython-shaped syntax tree, recovering from syntax errors ([X1](../guidelines.md)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-19 |
| ruff_python_ast | extract | The syntax tree and its visitor, which the site walk runs on; same commit | 2026-11-19 |
| ruff_text_size | extract | The byte ranges of syntax nodes, which anchor each site; same commit | 2026-11-19 |
| ruff_db | extract | The file system, files and parsed modules ty's API works on, with the `os` feature; through it ty reads the environment read-only ([X5](../guidelines.md)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ruff_notebook | extract | Named by the `System` trait that the read-only wrapper implements; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ruff_ranged_value | extract | Wraps the options passed to ty (roots, environment, Python version) as ty's command line does; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_project | extract | ty's project database, set up with explicit options for one build unit ([X1](../guidelines.md)); from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_ide | extract | "Go to definition", "go to declaration" and "go to type definition", which answer what a site names; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_python_semantic | extract | The semantic model: a receiver's type, which says why a site has no answer, and the signatures a call matches, which say what runs; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_python_core | extract | The program file a semantic model is built for; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| ty_module_resolver | extract | Which module a definition's file is and whether it lies in a root, the standard library, `site-packages` or the folder of an editable install; from git at ruff commit `4228f4c`, the commit of ty 0.0.105 | 2026-11-20 |
| blake3 | mentalc, mentalvm | The generator hash of a pack, over its declaration and the source `mentalc` is built from (also a build dependency, for that source hash), and a pack's digest; in mentalvm, a run file's model hash and the suffix of a witness's file name ([G7](../guidelines.md)) | 2026-12-01 |
| biodivine-lib-bdd | mentalc | Reduced ordered BDDs over a behavior's predicates: the reach conditions that stage 4's summary checks compare guards with, and the assignment each failure names; version 0.6.3, which pulls in `fxhash`, `byteorder`, `num-bigint`, `num-integer`, `num-rational` and `rand` 0.8 with `rand_core`, `rand_chacha`, `getrandom`, `ppv-lite86` and `zerocopy` (an exception to [G16](../guidelines.md): `mentalc` never calls the functions that use `rand`); the owner kept it on 2026-12-10 although `fxhash` is unmaintained, until a release without it | 2026-12-09 |
| proptest | mentalc (dev) | The property test that the summary checks' reach conditions agree with a walk of every path of random behaviors ([M23](../guidelines.md)) | 2026-12-09 |
| schemars | mentalc | Derives the JSON Schema of stage 4's answer types, which constrains each LLM answer, from the same structs serde reads the answer with; version 1.2.3, which pulls in `dyn-clone`, `ref-cast` and `serde_derive_internals` | 2026-12-09 |
| serde | mentalc | Derives how stage 4's answers read, with unknown fields refused; already a dependency of model and extract | 2026-12-09 |
| insta | mentalc (dev) | Snapshots of stage 4's rendered tasks for report-jobs, whose diff shows every cache key change; already a dev dependency of model | 2026-12-09 |
| ureq | mentalc | Blocking HTTP with connect and total timeouts for the `api` backend's calls to the Anthropic API, with no async runtime; version 3.5.2 with only the `rustls` feature (rustls on ring, the webpki roots), so no native TLS, gzip or JSON support; it pulls in `base64`, `http`, `httparse`, `ring`, `rustls`, `rustls-pki-types`, `rustls-webpki`, `ureq-proto`, `utf8-zero` and `webpki-roots` | 2026-12-09 |
| cargo-insta | model, mentalc, mentalvm (dev) | Accepts insta's pending snapshots, inline ones included, after review (`cargo insta review`, `cargo insta accept`), so no snapshot is edited by hand; pinned in `mise.toml` through mise's cargo backend, its version follows `insta` in `Cargo.lock` (owner choice, 2026-12-10) | 2026-12-10 |
| serde | mentalvm | The bound of the generic JSONL reader `load` reads each model file with; already a dependency of model, extract and mentalc | 2026-12-10 |
| serde_json | mentalvm | Names a diagnostic's code when `load` refuses a build that reported an error, and writes and reads run files ([V17](../guidelines.md)); already a dependency of model and mentalc | 2026-12-10 |
| clap | mentalvm | The command line, derived from typed structs; already a dependency of mentalc | 2026-12-10 |
| proptest | mentalvm (dev) | The property tests that random bytes in any model file give a refusal, never a panic, that every choice the step offers fires, and that a run file round-trips, its reader refuses or survives random, cut-off and changed text, and a witness's file name is one path component; already a dev dependency of model, extract and mentalc | 2026-12-10 |
| insta | mentalvm (dev) | Inline snapshots of the trace of each step rule's scenario; already a dev dependency of model and mentalc | 2026-12-10 |
| serde | mentaldbg | Derives the journal's entries, read with unknown fields refused, and the results printed as JSON; already a dependency of model, extract, mentalc and mentalvm | 2026-12-13 |
| serde_json | mentaldbg | Reads and writes the session's journal, one JSON entry a line, and prints the results with `--json`; already a dependency of model, mentalc and mentalvm | 2026-12-13 |
| schemars | mentaldbg | Derives each action's input schema, which the MCP server's `tools/list` gives; already a dependency of mentalc | 2026-12-13 |
| clap | mentaldbg | The command line, each action's arguments derived from a typed enum; already a dependency of mentalc and mentalvm | 2026-12-13 |
| anyhow | mentaldbg | Adds what failed and how to fix it to each error the binary reports; already a dependency of mentalc and mentalvm | 2026-12-13 |
| proptest | mentaldbg (dev) | The property tests that every journal entry round-trips and that any bytes parse or fail with a line and column, never a panic; already a dev dependency of model, extract, mentalc and mentalvm | 2026-12-13 |
| tempfile | mentaldbg (dev) | Temporary projects for the CLI tests; already a dependency of mentalc and a dev dependency of mentalvm and extract | 2026-12-13 |
| toml | mentaldbg (dev) | The crate graph test reads each member's `Cargo.toml` ([G1](../guidelines.md)); already a dependency of extract | 2026-12-13 |
| typescript | app | Type checking and compilation | 2026-12-24 |
| vitest | app | Test runner | 2026-12-24 |
| @vitest/coverage-v8 | app | Coverage of the lines a pull request changes | 2026-12-24 |
| @biomejs/biome | app | Linting and formatting | 2026-12-24 |
| @types/node | app | Node.js type definitions | 2026-12-24 |
| knip | app | Unused files, exports and dependencies | 2026-12-24 |
| dependency-cruiser | app | Circular and undeclared imports | 2026-12-24 |
| @swc/core | app | Parses TypeScript sources for dependency-cruiser | 2026-12-24 |
| zod | app | The schemas both sides of the app's contract check messages against, and the ones stored files are read with; the types are derived from them; version 4.6.7, which has no dependencies | 2026-12-24 |
| fast-check | app (dev) | The property tests that any workspace is read back equal and that any JSON as a stored file gives a workspace or an error naming the file; version 5.0.1, which pulls in `pure-rand` | 2026-12-24 |
| react | app | The app's interface; version 19.3.1, without dependencies | 2026-12-24 |
| react-dom | app | Renders the interface into the page; version 19.3.1, which pulls in `scheduler` | 2026-12-24 |
| lucide-react | app | The app's line icons as components, each imported by name, so the page holds only those it uses; version 1.96.0, without dependencies or an install script, under the ISC license, with some icons from Feather under MIT | 2026-12-24 |
| @types/react | app (dev) | React's types; version 19.3.4 | 2026-12-24 |
| @types/react-dom | app (dev) | React DOM's types; version 19.3.0 | 2026-12-24 |
| @electron/packager | app (dev) | Makes the macOS app that `pnpm package` leaves: puts the build into the pinned Electron, whose download it checks by its SHA-256 sum, and names the app and its helpers; the Electron project's own tool for this; version 20.3.1 | 2026-12-26 |
| electron | app (dev) | Runs the app: its window, and the program that answers the page; a development dependency because the packaged app holds Electron itself; version 45.8.2 | 2026-12-24 |
| vite | app (dev) | Bundles the page, the program and its preload script; version 8.4.5 | 2026-12-24 |
| @vitejs/plugin-react | app (dev) | React in the interface's tests and the page's build; version 6.4.0 | 2026-12-24 |
| playwright | app (dev) | Drives the app's window and the interface's headless browser in tests; version 1.66.1 | 2026-12-24 |
| @vitest/browser-playwright | app (dev) | Runs the interface's tests in that browser; version 5.1.2 | 2026-12-24 |
| @codemirror/state | app | The text, selection and changes of the source view; version 6.7.6, which pulls in `@marijn/find-cluster-break` | 2026-12-24 |
| @codemirror/view | app | Shows a file's source with line numbers, drawing only the lines in sight; version 6.44.4, which pulls in `crelt`, `style-mod` and `w3c-keyname` | 2026-12-24 |
| @codemirror/language | app | Colors the source from its syntax tree; version 6.13.1, which pulls in `@codemirror/streamparser`, `@lezer/common`, `@lezer/lr` and `style-mod` | 2026-12-24 |
| @codemirror/search | app | Find in the file shown; version 6.7.3, which pulls in `crelt` | 2026-12-24 |
| @codemirror/lang-python | app | Python's grammar for the source view; version 6.2.1, which pulls in `@codemirror/autocomplete`, `@lezer/common` and `@lezer/python` | 2026-12-24 |
| @codemirror/lang-rust | app | Rust's grammar for the source view; version 6.0.2, which pulls in `@lezer/rust` | 2026-12-24 |
| @lezer/highlight | app | Names the parts of a syntax tree that the design language's colors go to; version 1.2.5, which pulls in `@lezer/common` | 2026-12-24 |
| mdast-util-from-markdown | app | Reads a Markdown file into a tree, which the app draws itself, so that nothing in a file becomes HTML; version 2.1.0, which pulls in `micromark`, `decode-named-character-reference`, `@types/mdast` and other small packages, all under the MIT license | 2026-12-28 |
| mdast-util-gfm | app | Tables, task lists, footnotes, deleted text and plain addresses in that tree; version 3.1.0, with a package for each | 2026-12-28 |
| micromark-extension-gfm | app | The syntax of the same, for the parser; version 3.0.0, with a package for each | 2026-12-28 |
| smol-toml | app | Reads `uv.lock` and `pyproject.toml`, to list a repository's libraries; version 1.9.1, which has no dependencies | 2026-12-24 |
| vscode-jsonrpc | app | Speaks the language servers' protocol over their input and output: message framing, requests, answers and cancellation; version 10.0.2, under the MIT license, which has no dependencies | 2026-12-25 |
| ty | app | Python's language server, which the app runs for the files it shows and the package holds; version 0.0.105, the one whose crates `extract` uses, under the MIT license; `app/desktop/tools.json` pins the release's files by size and SHA-256 sum | 2026-12-25 |
| rust-analyzer | app (dev) | Rust's language server for the tests alone, since a user's own is used in the app; release 2026-12-21, under MIT or Apache-2.0; pinned as `ty` is | 2026-12-25 |
