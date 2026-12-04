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
| rustfmt | extract | Formatting (a toolchain component) | 2026-11-18 |
| clippy | extract | Linting, with the pedantic group (a toolchain component) | 2026-11-18 |
| cargo-llvm-cov | extract | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-18 |
| cargo-machete | extract | Unused dependencies | 2026-11-18 |
| rustfmt | mentalc | Formatting (a toolchain component) | 2026-11-18 |
| clippy | mentalc | Linting, with the pedantic group (a toolchain component) | 2026-11-18 |
| cargo-llvm-cov | mentalc | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-18 |
| cargo-machete | mentalc | Unused dependencies | 2026-11-18 |
| serde | model | Derives the JSON form of the model's records and diagnostics ([model allowlist](../guidelines/model.md#dependency-allowlist)) | 2026-11-19 |
| serde_json | model | Reads and writes the model's canonical JSONL files | 2026-11-19 |
| proptest | model (dev) | Property tests of the ID parser, slugs and the JSONL round trip ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)); without default features, so no process is forked per case | 2026-11-19 |
| insta | model (dev) | Snapshots that freeze the JSONL format ([M22](../guidelines/model.md#m22-the-format-is-frozen-by-a-golden)); the owner chose insta for snapshots; without its default terminal colors | 2026-11-19 |
| serde | extract | Derives how `pyproject.toml` and `uv.lock` read into typed structs at the boundary ([extract allowlist](../guidelines/extract.md#dependency-allowlist)) | 2026-11-19 |
| toml | extract | Reads `pyproject.toml` and `uv.lock`, with the byte spans that anchor each record; without its default writer | 2026-11-19 |
| proptest | extract (dev) | Property tests that damaged build files never panic the build and that every record it writes is anchored ([T8](../guidelines/testing.md#t8-property-tests-are-reproducible)) | 2026-11-19 |
| clap | mentalc | The command line, derived from typed structs ([C18](../guidelines/mentalc.md#c18-a-typed-cli-with-two-renderers)); without its default terminal colors | 2026-11-19 |
| anyhow | mentalc | Adds what failed and how to fix it to each error the binary reports ([G9](../guidelines/README.md#g9-errors-by-layer)) | 2026-11-19 |
| serde_json | mentalc | Names a diagnostic's code in the text `mentalc` prints | 2026-11-19 |
| insta-cmd | mentalc (dev) | Runs the built `mentalc` and snapshots its exit code, stdout and stderr ([C22](../guidelines/mentalc.md#c22-cli-snapshots-are-few-and-filtered)) | 2026-11-19 |
| tempfile | mentalc (dev), extract (dev) | Temporary project directories for the CLI and file-system fault tests, and for extract's tests of facts, whose files ty must find on disk ([T12](../guidelines/testing.md#t12-inject-faults-through-seams-that-already-exist)) | 2026-11-19 |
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
| blake3 | mentalc | The generator hash of a pack, over its declaration and the source `mentalc` is built from (also a build dependency, for that source hash), and a pack's digest ([G7](../guidelines/README.md#g7-stable-hashes), [mentalc allowlist](../guidelines/mentalc.md#dependency-allowlist)) | 2026-12-01 |
| rustfmt | mentaldbg | Formatting (a toolchain component) | 2026-11-30 |
| clippy | mentaldbg | Linting, with the pedantic group (a toolchain component) | 2026-11-30 |
| cargo-llvm-cov | mentaldbg | Coverage of the lines and branches a pull request changes, run on the dated nightly the kit pins (a kit release moves the date, and `alpha update` brings it in) | 2026-11-30 |
| cargo-machete | mentaldbg | Unused dependencies | 2026-11-30 |
| typescript | viewer | Type checking and compilation | 2026-11-30 |
| vitest | viewer | Test runner | 2026-11-30 |
| @vitest/coverage-v8 | viewer | Coverage of the lines a pull request changes | 2026-11-30 |
| @biomejs/biome | viewer | Linting and formatting | 2026-11-30 |
| @types/node | viewer | Node.js type definitions | 2026-11-30 |
| knip | viewer | Unused files, exports and dependencies | 2026-11-30 |
| dependency-cruiser | viewer | Circular and undeclared imports | 2026-11-30 |
| @swc/core | viewer | Parses TypeScript sources for dependency-cruiser | 2026-11-30 |
| serde | mentaldbg | Derives the JSON form of the snapshot, the contract the viewer reads | 2026-11-30 |
| serde_json | mentaldbg | Writes the snapshot and the schema as JSON, and names a code or a reason as the model writes it | 2026-11-30 |
| proptest | mentaldbg (dev) | The property test that no input makes the snapshot core panic | 2026-11-30 |
| schemars | mentaldbg (`cli` feature) | Writes the JSON Schema of the snapshot and the project payload from their Rust types, so the viewer's TypeScript types are generated and never copied | 2026-11-30 |
| clap | mentaldbg (`cli` feature) | The command line, derived from typed structs, as in mentalc | 2026-11-30 |
| anyhow | mentaldbg (`cli` feature) | Adds what failed and how to fix it to each error the binary reports | 2026-11-30 |
| httparse | mentaldbg (`cli` feature) | Parses the head of each request `mentaldbg serve` reads, the widely fuzzed parser rather than one of our own; the server around it is std threads with no async runtime. It replaced tiny_http, whose thread pool could leave a browser's keep-alive connection unserved | 2026-11-30 |
| tempfile | mentaldbg (dev) | Temporary project directories for the `serve` tests | 2026-11-30 |
| wasm-bindgen | mentaldbg (`wasm` feature) | Exports the snapshot core to JavaScript, so the viewer runs it in a browser worker | 2026-11-30 |
| wasm-bindgen CLI 0.2.130 | repository (mise) | Writes the JavaScript glue of the core's WebAssembly build in `mise run generate`; its version must equal the crate's | 2026-11-30 |
| node 26.13.1, pnpm 12.21.0 | repository (mise) | `mise run generate` writes the viewer's contract in CI's repository job, which has no Node of its own | 2026-11-30 |
| wasm32-unknown-unknown | rust toolchain target | The target the core is built for as WebAssembly | 2026-11-30 |
| rust:1.99.1 image, linux/amd64, pinned by digest | repository (`mise run generate`, Docker) | Builds the core on a host other than `x86_64-unknown-linux-gnu`: cargo mixes the host into the core's bytes, and CI checks the committed core against its own build there | 2026-12-04 |
| elkjs | viewer | Lays out each container's boxes and wires: the only free layout engine with ports, nesting and orthogonal routing ([research](features/2026-11-29-model-viewer/research.md)); EPL-2.0, shipped unmodified with its notice in `viewer/THIRD-PARTY.md` | 2026-11-30 |
| pixi.js | viewer | Draws the placed scene with WebGPU, else WebGL, behind the viewer's own draw list, so a later renderer replaces it without touching the stage or the skins (owner choice in the spec) | 2026-11-30 |
| react, react-dom | viewer | The panels around the picture: tree, search, breadcrumb, details and code (owner choice in the spec) | 2026-11-30 |
| @lezer/common, @lezer/highlight, @lezer/python, @lezer/java | viewer | Highlights the code panel's Python and Java with no editor in the page, about 35 kB per language | 2026-11-30 |
| @fontsource/cascadia-mono | viewer | Cascadia Mono Medium, the design language's face for code, IDs and labels, served with the viewer (OFL-1.1) | 2026-11-30 |
| Fixel Display SemiBold, Fixel Text Regular | viewer (files) | The design language's heading and prose faces, from MacPaw's repository at commit `514fd02`, with their OFL-1.1 licence in `viewer/src/app/fonts/`; no package publishes them | 2026-11-30 |
| @vitejs/plugin-react | viewer (dev) | Builds the React panels with Vite | 2026-11-30 |
| @types/react, @types/react-dom | viewer (dev) | React's types, for the strict type check | 2026-11-30 |
| @testing-library/react, @testing-library/dom | viewer (dev) | Tests the panels through what a person sees and does: roles, names, keys | 2026-11-30 |
| jsdom | viewer (dev) | A DOM for the tests of what runs in the page: the canvas mount's pointer and wheel handling | 2026-11-30 |
| vite | viewer (dev) | Builds the viewer and resolves its worker scripts by URL (`?url`); its client types type those imports | 2026-11-30 |
| fast-check | viewer (dev) | Property tests of the view state's URL round trip and, later, of folding | 2026-11-30 |
| json-schema-to-typescript | viewer (dev) | Generates the viewer's TypeScript types from the JSON Schema that mentaldbg prints | 2026-11-30 |
| @playwright/test | viewer (dev) | Drives the built viewer through the real `mentaldbg serve` in the machine's Chrome (`mise run viewer:e2e`), with no browser download | 2026-11-30 |
| @axe-core/playwright | viewer (dev) | Checks the running viewer for accessibility problems in the end-to-end tests (F15) | 2026-11-30 |
