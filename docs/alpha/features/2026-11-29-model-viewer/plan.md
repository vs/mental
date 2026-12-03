# Model viewer: plan

Status: approved by the user on 2026-11-29, built native
Spec: specification.md · Research: research.md

Build a viewer that shows a model from `.mental/` with its code. A Rust core in a new `mentaldbg` crate turns a model's files into a snapshot, natively and as WebAssembly; `mentaldbg serve` hands a project's files to the browser; a TypeScript application (`viewer`) indexes the snapshot, lays it out with ELK, draws it with PixiJS and shows panels in React.

Order: task 1 adds the components. Tasks 2 and 3 extend `model`. Tasks 4 to 7 build `mentaldbg` on them. Tasks 8 to 12 build `viewer` on the generated contract of task 5 and the WebAssembly build of task 6. Task 13 drives the built UI through the real `serve` of task 7. Task 14 measures.

## Global constraints

- Rust: no `HashMap` or `HashSet`; every list sorted before it is output. No async runtime. No `unwrap` outside tests. A library returns its own error enum; the binary adds context that says how to fix it.
- Only `mentaldbg/src/main.rs` and `mentaldbg/src/serve.rs` touch the file system, the network or stdio.
- `serve` binds `127.0.0.1` only. Exit codes: 0 success, 2 the tool failed.
- TypeScript 7 in strict mode, React 19, Vite 8, PixiJS 8, elkjs 0.12; dependencies are added with `pnpm add` or `cargo add`, pinned, each with a row in `docs/alpha/dependencies.md` in the task that adds it. A dependency's install script is approved only by the owner.
- Outside data enters TypeScript as `unknown`. The snapshot and the project payload come from our own core and server and are typed by the generated contract.
- Timeouts: every request to `serve` 5 s; one layout 10 s; the revision is asked for every 1 s; a change shows within 2 s.
- The default skin uses only the colors and typefaces of `docs/alpha/design-language.md`: read it before tasks 11 and 12.
- Derived node keys hold a `#`, which no model ID can: `<unit>#file:<path>`, `<unit>#stdlib`, `<unit>#module:<module>`, `<parent>#target:<module>:<name>`. The system's key is the root of the IDs.
- A test that covers a requirement of the spec names it: `f1_report_jobs_snapshot`.
- Commit scopes: `model`, `mentaldbg`, `viewer`.

## Review Focus

1. A uv workspace whose members share one `uv.lock`: each build unit shows the lock as its own file node, with its own pins' anchors. Test: task 4, `f1_shared_file_has_a_node_per_unit`.
2. A source file with `\r\n` line ends or non-ASCII text: an unchanged file's anchors are `exact`. Test: task 3, `f2_status_crlf_and_non_ascii`.
3. A link whose focus no longer exists: the viewer opens on the nearest ancestor that does, or on the system, and says the element is gone. Test: task 9, `f11_stale_focus_falls_back`.
4. The port asked for is taken: `serve` exits 2 and names the port and `--port`. Test: task 7, `f5_port_in_use_exits_2`.
5. A large anchored file, such as a 150 kB `uv.lock`: the code panel draws at most 400 lines around the anchor and says so. Test: task 12, `f13_large_file_is_windowed`.

## Task 1: Add the two components

`chore(alpha): add the mentaldbg and viewer components`

- Files: whatever `/alpha:update` generates (`mentaldbg/`, `viewer/`, `Cargo.toml` members, `mise.toml`, `.github/workflows/ci.yml`, `CLAUDE.md`, `CONTRIBUTING.md`, `.claude/alpha/project.json`).
- Interfaces: produces the crate `mental-mentaldbg` (library name `mentaldbg`) and the pnpm package `viewer`, each with its commands in CLAUDE.md.
- Steps:
  1. Invoke the `alpha:update` skill with `add the components mentaldbg (rust, cli, depends on model) and viewer (typescript, a web application)`. Answer its questions from the spec; it commits.
  2. Run `mise run check`. Expected: every task passes, with `check:component:mentaldbg` and `check:component:viewer` among them.

## Task 2: IDs say their parent and kind; the format file is read

`feat(model): read an ID's parent and kind, and the format`

- Files: change `model/src/id.rs`, `model/src/jsonl.rs`, `model/src/lib.rs`, `docs/specification.md` (7.2, 7.5); test `model/src/id/tests.rs`, `model/src/jsonl/tests.rs`.
- Interfaces: produces `Id::parent(&self) -> Option<Id>` (`None` for a system), `Id::kind(&self) -> Option<Kind>` (`None` for a system), `Kind::as_str(self) -> &'static str` (the public name of today's private `prefix`), and `jsonl::read_format(text: &str) -> Result<(), FormatError>` with `pub enum FormatError { NotAFormatFile, Version { found: u32 } }`, whose `Display` ends with "run `mentalc build` to write the model again".
- Steps:
  1. Write `parent_of_site_is_its_unit`, `parent_of_system_is_none`, `kind_is_the_last_prefix`, and a property test `parent_then_child_round_trips` over generated IDs. Write `read_format_accepts_what_format_json_writes`, `read_format_rejects_another_version` (`{"version":1}` gives `Version { found: 1 }`, the model being format 2), `read_format_rejects_other_text`, and a property test that no input panics. Run `cargo test -p mental-model`. Expected: fails to compile, the functions are missing.
  2. Write the four functions. Replace `Kind::prefix` by `Kind::as_str` at every caller.
  3. Run `cargo test -p mental-model` and the component's lint. Expected: pass.
  4. Say in 7.2 that an ID yields its parent and kind, and in 7.5 what a reader does with `format.json`. Commit.

## Task 3: The anchor check

`feat(model): check an anchor against its file`

- Files: change `model/src/anchor.rs`, `model/src/lib.rs`, `docs/specification.md` (7.3), `docs/glossary.md` (Anchor); test `model/src/anchor/tests.rs`.
- Interfaces: produces `pub enum AnchorStatus { Exact, Moved(Lines), Broken }` and `Anchor::status(&self, text: Option<&str>) -> AnchorStatus`; `Lines::first(self) -> u32` and `Lines::last(self) -> u32`.
- Steps:
  1. Write `f2_status_exact`, `f2_status_moved_two_lines_down` (two lines added above: `Moved` with both ends plus 2), `f2_status_repeated_quote_moves_to_nearest` (the quote at lines 10, 20 and 30, the anchor at 18 to 18 holding other text: `Moved([20,20])`; at 15: `Moved([10,10])`, the earlier on a tie), `f2_status_broken_when_edited`, `f2_status_broken_when_file_absent` (`None`), `f2_status_lines_past_the_end`, `f2_status_crlf_and_non_ascii` (a file with `\r\n` and `é`, unchanged: `Exact`), and a property test: for any file and any line range in it, an anchor quoting that range is `Exact`, and after inserting `k` lines above it is `Exact` or `Moved` by `k`. Run. Expected: fails, `status` is missing.
  2. Write `status`. The quote and the file are compared line by line, split on `\n`, with a trailing `\r` kept as part of the line. Distance is between first lines.
  3. Run `cargo test -p mental-model`. Expected: pass.
  4. Write the rule into 7.3, including that a repeated quote whose anchored lines still hold a copy reads as exact. Commit.

## Task 4: The snapshot

`feat(mentaldbg): build a snapshot from a model's files`

- Files: create `mentaldbg/src/snapshot.rs`, `mentaldbg/src/snapshot/tests.rs`, `mentaldbg/tests/snapshot.rs`, `mentaldbg/tests/reference/mod.rs`, `mentaldbg/tests/golden/report-jobs.json`, `mentaldbg/tests/golden/report-jobs-java.json`; change `mentaldbg/src/lib.rs`, `mentaldbg/Cargo.toml`, `docs/guidelines/README.md` (crate graph, edge table), `docs/specification.md` (3, 13), `docs/glossary.md` (Snapshot).
- Interfaces: consumes task 2 and 3. Produces, all `Serialize`, `Deserialize`, with `deny_unknown_fields` and `kebab-case` names:

  ```rust
  pub struct File<'a> { pub path: &'a str, pub text: &'a str }
  pub fn snapshot(files: &[File<'_>]) -> Result<Snapshot, SnapshotError>;
  pub struct Snapshot { pub root: String, pub nodes: Vec<Node>, pub edges: Vec<Edge>, pub sources: Vec<Source> }
  pub struct Node { pub key: String, pub parent: Option<String>, pub kind: NodeKind, pub label: String,
      pub derived: bool, pub fields: Vec<Field>, pub anchor: Option<NodeAnchor>,
      pub diagnostics: Vec<NodeDiagnostic>, pub unresolved: Option<Reason> }
  pub enum NodeKind { System, Unit, Pin, Site, File, Module, Stdlib, Target }
  pub struct Field { pub name: String, pub value: String }
  pub struct NodeAnchor { pub path: String, pub lines: [u32; 2], pub quote: String, pub status: Status }
  pub enum Status { Exact, Moved { lines: [u32; 2] }, Broken }
  pub struct NodeDiagnostic { pub code: Code, pub severity: Severity, pub message: String,
      pub lines: Option<[u32; 2]> }
  pub struct Edge { pub from: String, pub to: String }
  pub struct Source { pub path: String, pub text: String }
  pub enum SnapshotError { Missing { path: &'static str }, Format(FormatError),
      Read { path: &'static str, error: ReadError } }
  ```

  `Severity` here is `mentaldbg`'s own two-value enum, since `model`'s does not serialize. Nodes are sorted by key, edges by `(from, to)`, sources by path. `files` paths are relative to the project directory: `.mental/model/format.json`, `.mental/anchors.jsonl`, `src/app/tasks.py`. `tests/reference/mod.rs` produces `pub fn project(example: &str) -> Vec<(String, String)>`: an example's sources and its reference model in the `.mental/` layout, as the spec's Requirements describe.
- Steps:
  1. Write in `tests/snapshot.rs`: `f1_report_jobs_snapshot` (1 unit, 40 pin and 140 site nodes; 1 system; 7 file nodes; 133 edges; equals `golden/report-jobs.json` byte for byte, and rewrites the golden when `UPDATE_GOLDEN=1`), `f1_report_jobs_java_snapshot` (1, 130, 251; 12 files; 251 edges), `f1_same_bytes_twice`, `f1_stage_one_only` (no `site.jsonl`: units, pins, diagnostics, no edges), `f3_rejects_non_canonical_line` (message holds `.mental/model/site.jsonl`, the line and "run `mentalc build`"), `f3_rejects_other_format`, and `f3_rejects_missing_file` once for each of the five required files. Run `cargo test -p mental-mentaldbg`. Expected: fails to compile.
  2. Write in `src/snapshot/tests.rs`: `f1_site_lies_under_its_file`, `f1_site_without_anchor_lies_under_its_unit`, `f1_external_target_lies_under_its_pin`, `f1_stdlib_and_module_targets`, `f1_shared_file_has_a_node_per_unit`, `f1_unresolved_site_has_no_edge_and_a_reason`, `f1_diagnostic_goes_to_record_file_or_system` (one diagnostic of each of the three forms; a place in a file no anchor names makes that file's node), `f2_anchor_status_is_carried`, and the property test `f3_any_input_never_panics` over arbitrary paths and bytes.
  3. Write `snapshot` and one mapping per record kind giving its label, fields and edge. Labels: a pin's package and version; a site's kind and the last line of its quote, trimmed; a file's path; a target's qualified name, or its module when the name is empty.
  4. Run the tests with `UPDATE_GOLDEN=1` once, read both goldens, then run without. Expected: pass.
  5. Update the guidelines' crate graph to add `model <- mentaldbg`, and sections 3 and 13 to say `mentaldbg` begins as the viewer's core. Commit.

## Task 5: The contract

`feat(mentaldbg): export the snapshot's JSON Schema`

- Files: create `mentaldbg/src/main.rs`, `mentaldbg/src/cli.rs`, `mentaldbg/tests/schema.rs`, `viewer/src/contract/snapshot.schema.json`, `viewer/src/contract/project.schema.json`, `viewer/src/contract/snapshot.ts`, `viewer/src/contract/project.ts`; change `mentaldbg/Cargo.toml` (feature `cli`, default; `schemars`, `clap`, `anyhow`), `mentaldbg/src/snapshot.rs` (derive `JsonSchema`), `mise.toml` (`generate`, in `ci`'s `depends`), `viewer/package.json` (`json-schema-to-typescript`), `CONTRIBUTING.md` (Exceptions rows for `mentaldbg/src/main.rs` and `cli.rs`, as `mentalc`'s have).
- Interfaces: produces the command `mentaldbg schema <snapshot|project>`, which prints a schema; `pub struct Project { pub revision: String, pub dir: String, pub files: Vec<Source> }`; `pub fn run(cli: &Cli, out: &mut dyn Write) -> anyhow::Result<()>`; the TypeScript types `Snapshot`, `Node`, `Edge`, `Project` in `viewer/src/contract/`. `mise run generate` writes all four files.
- Steps:
  1. Write `f7_schema_is_current`: the text `mentaldbg schema snapshot` prints equals `viewer/src/contract/snapshot.schema.json`, and likewise for `project`. Run. Expected: fails, no command.
  2. Write the CLI and the `generate` task. Run `mise run generate`, then the test. Expected: pass; `git status` shows the four contract files.
  3. Add the Exceptions rows through the `decision` skill. Commit.

## Task 6: The core as WebAssembly

`feat(mentaldbg): build the core for the browser`

- Files: create `mentaldbg/src/wasm.rs`; change `mentaldbg/Cargo.toml` (feature `wasm`, `wasm-bindgen`, `crate-type = ["cdylib", "rlib"]`), `rust-toolchain.toml` (`targets = ["wasm32-unknown-unknown"]`), `viewer/package.json` (`wasm-pack`; script `core`: `wasm-pack build ../mentaldbg --target web --out-dir ../viewer/src/core/pkg --no-default-features --features wasm`), `.gitignore` (`viewer/src/core/pkg/`).
- Interfaces: produces `snapshot_json(files_json: &str) -> Result<String, String>` exported to JavaScript: `files_json` is `[{"path": …, "text": …}]`, the answer is the snapshot's JSON, the error is `SnapshotError`'s message.
- Steps:
  1. Run `cargo build -p mental-mentaldbg --target wasm32-unknown-unknown --no-default-features --features wasm` with an empty `wasm.rs` that exports one function. Expected: it builds. If the workspace's `unsafe_code = "forbid"` rejects `wasm-bindgen`'s generated code, stop and ask the owner for an Exceptions row for `mentaldbg/src/wasm.rs`; do not change the workspace lint.
  2. Write `snapshot_json`. Ask the owner to approve `wasm-pack`'s install script, then run `pnpm core` in `viewer/`. Expected: `viewer/src/core/pkg/` holds a `.wasm` and its JavaScript.
  3. Run `mise run check:component:mentaldbg`. Expected: pass. Commit. The function's test is task 8's `f4_wasm_snapshot_equals_native`.

## Task 7: `mentaldbg serve`

`feat(mentaldbg): serve a project's files on localhost`

- Files: create `mentaldbg/src/serve.rs`, `mentaldbg/tests/serve.rs`; change `mentaldbg/src/cli.rs`, `mentaldbg/Cargo.toml` (`httparse`, which replaced `tiny_http` in task 13; dev `tempfile`), `CONTRIBUTING.md` (Exceptions row for `serve.rs`), `docs/specification.md` (4.1, 13), `docs/guidelines/README.md` (edge table), `CLAUDE.md` through alpha (`run` row).
- Interfaces: consumes `Project`, `Source`. Produces `mentaldbg serve [DIR] [--port <PORT>] [--ui <DIR>]`: `DIR` defaults to the current directory, `--port` to 0 (any free port), `--ui` to `viewer/dist` beside the workspace root when it exists. It prints `http://127.0.0.1:<port>/` as its first line. Routes: `GET /api/project` gives `Project`; `GET /api/revision` gives `{"revision": …}`; any other `GET` path is a file of the UI folder, `/` being `index.html`. `pub fn project(dir: &Path) -> anyhow::Result<Project>` and `pub fn revision(dir: &Path) -> anyhow::Result<String>` are what the routes call.
- Steps:
  1. Write, each on a temporary copy of report-jobs from `tests/reference`: `f5_serves_project` (the first line is the URL; `/api/project` holds the 5 model files and the 7 anchored files; `/` is the UI's `index.html`), `f5_revision_changes_on_rebuild_and_on_source_edit`, `f5_refuses_foreign_host` (`Host: evil.example` gives 403), `f5_refuses_foreign_origin` (`Origin: http://evil.example` gives 403; no `Origin`, or the server's own, passes), `f5_refuses_other_paths` (`/api/file?path=/etc/passwd` and `/../Cargo.toml` give 404), `f5_never_reads_outside_project` (anchors naming `../x`, `/etc/passwd` and a link that leaves the project: none is in the payload), `f5_no_model_exits_2` (stderr names `mentalc build`), `f5_port_in_use_exits_2`, `f5_unreadable_anchored_file_is_left_out`. Run. Expected: fails, no command.
  2. Write `serve.rs`. The revision is one line per served file, sorted by path: path, length, modification time in nanoseconds. A `Host` is accepted when it is `127.0.0.1:<port>` or `localhost:<port>`.
  3. Run `cargo test -p mental-mentaldbg`. Expected: pass.
  4. Add the Exceptions row, the command to 4.1 and the edge table. Commit.

## Task 8: The viewer's shell and the core in a worker

`feat(viewer): run the core in a worker`

- Files: create `viewer/index.html`, `viewer/vite.config.ts`, `viewer/vitest.setup.ts` (builds the core once with `pnpm core`, 120 s timeout), `viewer/src/core/worker.ts`, `viewer/src/core/client.ts`, `viewer/tests/core.test.ts`, `viewer/tests/reference.ts`; change `viewer/package.json` (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `fast-check`, `jsdom`, `@testing-library/react`), `mise.toml` (task `viewer`).
- Interfaces: consumes `snapshot_json` and the generated `Snapshot`. Produces `type ProjectFile = { path: string; text: string }`; `buildSnapshot(files: ProjectFile[]): Promise<Snapshot>`, which rejects with `CoreError` carrying the core's message; `tests/reference.ts` exports `project(example: 'report-jobs' | 'report-jobs-java'): ProjectFile[]`, the same layout rule as task 4's helper.
- Steps:
  1. Write `f4_wasm_snapshot_equals_native`: for both examples, `snapshot_json` on `project(example)` equals `mentaldbg/tests/golden/<example>.json` byte for byte. Write `f3_core_error_carries_the_message` (a `format.json` of version 2 rejects with the text of task 2). Run `pnpm vitest run tests/core.test.ts`. Expected: fails, no module.
  2. Write the worker, the client and the Vite configuration. `mise run viewer` runs `mentalc build` in `examples/report-jobs` (after `uv sync --locked`), `pnpm core`, `pnpm vite build`, then `mentaldbg serve examples/report-jobs`.
  3. Run the test, then `pnpm tsc --noEmit` and the lint. Expected: pass. Commit.

## Task 9: The snapshot's indexes and the view state

`feat(viewer): index a snapshot and keep the view state`

- Files: create `viewer/src/state/store.ts`, `view.ts`, `search.ts`, `trace.ts`, `history.ts`, `reload.ts`, each with its `.test.ts`.
- Interfaces: consumes `Snapshot`. Produces:

  ```ts
  type Key = string
  interface Store { root: Key; node(key: Key): Node | undefined; children(key: Key): readonly Key[];
    ancestors(key: Key): readonly Key[]; out(key: Key): readonly Key[]; into(key: Key): readonly Key[];
    source(path: string): string | undefined; problems(key: Key): number }
  function index(snapshot: Snapshot): Store
  type ViewState = { focus: Key; open: ReadonlySet<Key>; trace: 'up' | 'down' | null }
  function toUrl(view: ViewState): string
  function fromUrl(hash: string, store: Store): { view: ViewState; gone: Key | null }
  function focusOn(view: ViewState, store: Store, key: Key): ViewState   // opens every ancestor
  function toggle(view: ViewState, key: Key): ViewState
  function search(store: Store, query: string, limit: number): Key[]
  function related(store: Store, key: Key, direction: 'up' | 'down'): ReadonlySet<Key>
  function reconcile(view: ViewState, next: Store): { view: ViewState; gone: Key | null }
  ```

  `problems(key)` counts, in the node and everything under it, unresolved sites, anchors that are not `exact`, and diagnostics. `out` and `into` of a container include the edges of everything under it.
- Steps:
  1. Write the tests on the report-jobs snapshot: `f11_search_finds_commit` (`commit` returns `…callee-s-commit-0` among its first results; matches are case-insensitive on key and label, keys that end with the query first), `f11_focus_opens_ancestors`, `f11_url_round_trips` (a fast-check property over generated view states), `f11_stale_focus_falls_back` (an unknown key gives the nearest ancestor that exists, else the root, and `gone` is the key), `f11_history_back_and_forward`, `f12_upstream_of_sqlalchemy` (every file with a site that resolves into the pin, their sites, the targets and the pin), `f12_downstream_of_a_file`, `f14_reload_keeps_focus`, `f14_reload_moves_focus_to_ancestor`, `f14_bad_reload_keeps_last_snapshot` (a rejected build leaves store and view as they were), `f9_problems_counts_all_three_kinds`. Run. Expected: fails, no modules.
  2. Write the six modules as pure functions over plain data.
  3. Run `pnpm vitest run src/state`. Expected: pass. Commit.

## Task 10: The stage contract and the map stage

`feat(viewer): place a snapshot as a map`

- Files: create `viewer/src/stage/scene.ts`, `map.ts`, `layout.ts`, `layout.worker.ts`, `map.test.ts`, `layout.test.ts`; change `viewer/package.json` (`elkjs`), `viewer/THIRD-PARTY.md` (elkjs, EPL-2.0, with its notice).
- Interfaces: consumes `Store`, `ViewState`. Produces:

  ```ts
  type Box = { key: Key; x: number; y: number; width: number; height: number; open: boolean; problems: number }
  type Port = { id: string; box: Key; x: number; y: number; side: 'north' | 'east' | 'south' | 'west' }
  type Point = { x: number; y: number }
  type Wire = { id: string; from: Key; to: Key; fromPort?: string; toPort?: string; count: number; points: Point[] }
  type Container =
    | { key: Key; width: number; height: number; boxes: Box[]; ports: Port[]; wires: Wire[] }
    | { key: Key; failed: string; boxes: number }
  type PlacedScene = { root: Key; containers: ReadonlyMap<Key, Container> }
  type Layout = (graph: ElkNode) => Promise<ElkNode>
  type Stage = (store: Store, view: ViewState, layout: Layout, placed: PlacedScene | null) => Promise<PlacedScene>
  const mapStage: Stage
  function elkLayout(timeoutMs: number): Layout   // one worker; stopped and started again on a timeout
  ```

  A container's coordinates are its own. `mapStage` lays out only the open containers `placed` does not hold, and keeps the rest.
- Steps:
  1. Write, with a fake `Layout` that places boxes in a row, so the tests need no worker: `f8_closed_unit_shows_files_pins_stdlib_modules` with one wire per pair and its count; `f8_opening_a_file_moves_nothing_else` (every box outside the opened file has the same position before and after, and `layout` ran once); `f8_ports_lie_on_boundaries` (a hand-made graph with ports: each port on its box's edge, each wire's ends on its ports); `f8_failed_layout_marks_the_container` (a layout that rejects gives `failed` and the count of boxes); the fast-check properties `f9_folding_keeps_wires_between_visible_boxes`, `f9_folding_keeps_counts` (visible counts add up to the snapshot's edges) and `f9_folding_keeps_problems_visible` (a closed box's `problems` equals the store's), over generated snapshots holding diagnostics of all three forms and generated open sets. In `layout.test.ts`: `f8_elk_lays_out_report_jobs` with the real elkjs, and `layout_times_out` (a layout that never answers rejects after the timeout, and the next one works). Run. Expected: fails.
  2. Write the stage and the layout. ELK options: `elk.algorithm: layered`, `elk.direction: RIGHT`, `elk.edgeRouting: ORTHOGONAL`, `elk.portConstraints: FIXED_SIDE`.
  3. Run `pnpm vitest run src/stage`. Expected: pass. Add the dependency row and the notice. Commit.

## Task 11: The skin and the renderer

`feat(viewer): draw a placed scene in a skin`

- Files: create `viewer/src/skin/skin.ts`, `default.ts`, `viewer/src/render/drawlist.ts`, `hit.ts`, `pixi.ts`, `mount.ts`, with `drawlist.test.ts`, `hit.test.ts`, `pixi.test.ts`, `viewer/tests/skins/test-skin.ts`, `viewer/public/fonts/` (Fixel Display SemiBold, Fixel Text Regular, Cascadia Mono Medium, with their licences); change `viewer/package.json` (`pixi.js`).
- Interfaces: consumes `PlacedScene`, `Store`, `ViewState`. Produces:

  ```ts
  type Font = 'heading' | 'text' | 'mono'
  type Style = { fill: string; stroke: string; strokeWidth: number; radius: number; text: string;
    font: Font; fontSize: number }
  type Skin = { name: string; background: string; styles: Record<StyleName, Style>; fonts: Record<Font, string> }
  type StyleName = `${NodeKind}` | 'derived' | 'focus' | 'dimmed' | 'wire' | 'wire-focus' | 'port'
    | 'problem' | 'broken' | 'moved'
  type DrawItem =
    | { kind: 'rect'; container: Key; key: Key; x: number; y: number; width: number; height: number; style: StyleName }
    | { kind: 'line'; container: Key; id: string; points: Point[]; style: StyleName }
    | { kind: 'text'; container: Key; x: number; y: number; text: string; style: StyleName }
  function drawList(scene: PlacedScene, store: Store, view: ViewState, related: ReadonlySet<Key> | null): DrawItem[]
  function hit(scene: PlacedScene, point: Point): Key | null   // the innermost box
  function toPixi(items: DrawItem[], skin: Skin): Container
  type Mounted = { draw(items: DrawItem[]): void; onPick(f: (key: Key | null) => void): void; destroy(): void }
  function mount(canvas: HTMLCanvasElement, skin: Skin): Promise<Mounted | { unsupported: string }>
  ```

  `drawList` holds no color and no font: only style names. A sprite item is added with the first skin that has sprites.
- Steps:
  1. Write `f10_draw_list_names_styles_only`, `f10_focus_and_dimmed_styles` (the focus has `focus`; with `related` given, everything outside it has `dimmed`), `f10_problem_marker_on_closed_box` (a `problem` rect and its count as text), `f10_derived_nodes_use_derived_style`, `f10_skin_changes_looks_only` (the same items through the default and the test skin give Pixi trees with equal positions and sizes, and fills and fonts from each skin), `f10_default_skin_is_the_design_language` (every color of the default skin is in the palette of `docs/alpha/principles.toml`, read by the test; its fonts are Fixel Display, Fixel Text and Cascadia Mono), `hit_returns_innermost_box`, `hit_misses_outside`. Run. Expected: fails.
  2. Write the modules. `mount` picks WebGPU or WebGL through PixiJS, pans and zooms with the pointer and wheel, calls `hit` for picking, and answers `unsupported` when PixiJS finds neither. `mount.ts` cannot run under jsdom: record it with `python3 .claude/alpha/hooks/untested.py`, naming task 13's `f10_default_skin` as what exercises it.
  3. Run `pnpm vitest run src/render src/skin`. Expected: pass. Add the dependency rows for PixiJS and the fonts. Commit.

## Task 12: The panels and the application

`feat(viewer): show the tree, search, details and code`

- Files: create `viewer/src/core/source.ts`, `viewer/src/app/App.tsx`, `viewer/src/app/useModel.ts`, `viewer/src/main.tsx`, `viewer/src/panels/Tree.tsx`, `Search.tsx`, `Breadcrumb.tsx`, `Details.tsx`, `Code.tsx`, `Picture.tsx`, `Notice.tsx`, `viewer/src/panels/highlight.ts`, `viewer/src/app/app.css`, each component with its `.test.tsx`; change `viewer/package.json` (`@lezer/python`, `@lezer/java`, `@lezer/highlight`, `@lezer/common`).
- Interfaces: consumes everything of tasks 8 to 11. Produces:

  ```ts
  type Loaded = { files: ProjectFile[]; dir: string | null; revision: string | null }
  interface ProjectSource {
    load(signal: AbortSignal): Promise<Loaded>
    revision(signal: AbortSignal): Promise<string | null>
  }
  function serverSource(base: string): ProjectSource            // every fetch aborted after 5 s
  function folderSource(entries: FileSystemEntry[]): ProjectSource   // dir and revision are null
  function tokens(path: string, text: string): { from: number; to: number; tag: string }[]   // .py and .java; else none
  ```

  `useModel(source)` loads, builds the snapshot, asks for the revision every 1 s and reloads on a change with `reconcile`.
- Steps:
  1. Write, with Testing Library on the report-jobs snapshot: `f11_tree_lists_children_and_toggles`, `f15_tree_is_a_keyboard_tree` (`role="tree"`; arrows move, Right opens, Left closes, Enter focuses), `f11_search_picks_a_result`, `f11_breadcrumb_focuses_an_ancestor`, `details_shows_fields_and_says_derived`, `f13_code_highlights_anchored_lines` (lines 32 to 32 of `src/app/tasks.py` marked and scrolled into view; status `exact`), `f13_moved_and_broken_are_marked` (warning and danger styles, with the stored quote), `f13_editor_link_only_with_a_directory` (`vscode://file/<dir>/src/app/tasks.py:32` with `dir`; the text `src/app/tasks.py:32` without), `f13_clicking_a_line_focuses_its_record`, `f13_large_file_is_windowed` (a 5,000-line file shows 400 lines around the anchor and "lines 2301 to 2700 of 5000"), `tokens_for_python_and_java`, `tokens_none_for_other_files`, `server_source_times_out` (a fetch that never answers rejects after 5 s, with fake timers), `folder_source_reads_entries`, `folder_without_model_names_mentalc_build`, `notice_shows_core_error_and_keeps_the_picture`, `notice_not_connected_and_retries`, `picture_says_when_unsupported`. Run. Expected: fails.
  2. Write the components and the style sheet from the design language: the tree on the left, the picture in the middle, details and code on the right, search and breadcrumb on top. `Picture.tsx` holds the canvas and calls `mount`; dropping a folder anywhere on the page switches to `folderSource`.
  3. Run `pnpm vitest run src/panels src/app src/core`, `pnpm tsc --noEmit`, the lint and `pnpm knip`. Expected: pass.
  4. Run `mise run viewer`, open the printed URL and walk F11 to F13 by hand; paste what happened into the ledger. Commit.

## Task 13: The built UI through the real server

`test(viewer): drive the built viewer end to end`

- Files: create `viewer/playwright.config.ts`, `viewer/tests/e2e/fixture.ts`, `navigate.spec.ts` (F11, F12, F13), `reload.spec.ts` (F14), `panels.spec.ts` (F10, F15); change `viewer/package.json` (`@playwright/test`, `@axe-core/playwright`), `mise.toml` (task `viewer:e2e`), `CONTRIBUTING.md` (Exceptions row, see step 3).
- Interfaces: consumes `mentaldbg serve` and `viewer/dist`. `fixture.ts` produces a temporary report-jobs project from `tests/reference.ts`, starts the built `target/debug/mentaldbg serve <dir> --ui viewer/dist` (eleven parallel `cargo run`s contended for Cargo's lock) and reads the URL from its first line; `serve(dir)` is exported for the bench.
- As built: F6's drop is not driven in the browser (Playwright cannot hand a page a dropped directory), and stays tested under jsdom. The first runs found a start-up flake in `serve` (tiny_http's pool left a keep-alive connection unserved), replaced by a thread per connection with httparse; the picture opening on the system's corner, fixed by `bringIntoView`; and a missing h1.
- Steps:
  1. Write `f11_search_to_focus` (type `commit`, choose `…callee-s-commit-0`: its file is open, the wire to `Session.commit` is drawn, the URL holds the focus, and loading that URL shows the same), `f11_back_and_forward`, `f12_upstream`, `f12_downstream`, `f13_code_beside_the_picture`, `f14_rebuild` (rewrite `.mental/model/site.jsonl` without one site: the tree loses it within 2 s and the focus moves to its file), `f14_source_edit_marks_moved`, `f10_default_skin` (a screenshot of the closed picture at 1280 by 800 against a stored image), `f15_keyboard_only` and `f15_axe_finds_nothing` in the panels. Run `mise run viewer:e2e`. Expected: every test passes; a first run writes the stored image, which is read before it is committed.
  2. Fix what the tests find in the owning module, with a unit test there.
  3. The generated CI job cannot install a browser, as it cannot install report-jobs' environment. Ask the owner to accept an Exceptions row: `viewer/e2e/**` runs through `mise run viewer:e2e` before the work reaches main and not in CI, lifted with the rows above it. Record it with the `decision` skill. Commit.

## Task 14: Measure

`test(viewer): measure the viewer on a large model`

- Files: create `viewer/bench/generate.ts`, `viewer/bench/bench.spec.ts`, `viewer/bench/playwright.config.ts`, `mentaldbg/examples/bench.rs` (an example, since an ignored test is a skipped one); change `mise.toml` (task `viewer:bench`), `viewer/src/panels/Picture.tsx` (a `picture-drawn` mark per draw), `docs/alpha/features/2026-11-29-model-viewer/research.md` (a "Measured" section).
- Interfaces: `generate(sites: number, files: number): ProjectFile[]` makes a canonical model by repeating report-jobs' sites under new names.
- As built: the core's WebAssembly time is taken in Node's V8, since the page runs it inside a bundled worker. The bench found the picture redrawing every second (fixed in its own commit). After the owner chose how to speed up the first picture (2026-12-03), the bench also times the whole picture on a first visit and after a reload, from a `scene-placed` mark the app leaves.
- Steps:
  1. Write the bench: 5,000 sites in 500 files; the time of `snapshot` natively and of `buildSnapshot` in Chromium; from navigation to the first picture; from a click to the new focus drawn; the 99th-percentile frame time over 300 frames of panning. Each line prints the number and its target: 0.5 s, 1.5 s, 1 s, 100 ms, 16.7 ms.
  2. Run `mise run viewer:bench` three times. Expected: five numbers each run. Write them, the machine and the date into research.md. A missed target is reported to the owner with the profile of where the time goes, not fixed here.
  3. Update the main specification's 14.2 and 15.1 (the model half of the viewer no longer waits for milestone 7) and the changelog. Commit.
