# Model viewer

Date: 2026-11-29
Status: approved by the user on 2026-11-29
Serves: none yet in docs/alpha/specification.md; the owner adds a requirement for the viewer with `/alpha:update requirements`
Research: [research.md](research.md) · Plan: plan.md

## Why

The owner wants to see a model: get an overview, move through it, follow what leads where, and read the code behind each element in the same window. The model viewer is the first part of the viewer that will later play traces, so its stack is the product's UI stack and is fixed here. Two requirements shape it: the picture must be open to very different visuals (plain diagrams, a town), later from other authors, and it must be fast because everything it shows is already in the browser.

## Requirements

`mentaldbg` tests are Rust; `viewer` tests are TypeScript. "The reference models" are `examples/report-jobs/model/` and `examples/report-jobs-java/model/` with their sources. They are not laid out as `mentalc` writes `.mental/`, so one test helper per language puts them in that layout: each `<kind>.jsonl` under `model/`, `anchors.jsonl` beside it, the format file from `model`'s own writer, and an empty `diagnostics.jsonl`. Tests that need a project on disk copy an example's sources and that layout into a temporary folder. No test needs `uv sync` or a JDK. The end-to-end tests need Chrome and the built `mentaldbg`, which CI's generated viewer job lacks, so they run under `mise run viewer:e2e` (CONTRIBUTING's Exceptions table); every other test runs in CI.

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | The core turns a model's files and its anchored source files into a snapshot: a tree of nodes, edges, and the source text. | Given the report-jobs reference model and sources, when the snapshot is built, then it has one node for each of the 1 build unit, 40 pins and 140 sites, a derived node for the system, for each of the 7 anchored files and for each target a site names, and 133 edges, one for each resolved or external site; building it twice gives the same bytes. The same holds for report-jobs-java (1, 130 and 251 records, 11 files, 251 edges). Given a model with no `site.jsonl`, as a build that stopped at stage 1 leaves, then the snapshot has the build units, the pins and the diagnostics. | `mentaldbg/tests/snapshot.rs::f1_report_jobs_snapshot`, `::f1_report_jobs_java_snapshot`, `::f1_same_bytes_twice`, `::f1_stage_one_only` (contract, against a golden file the viewer's F4 test reads too) |
| F2 | Every anchor in the snapshot says whether its quote stands where the anchor says. | Given a source file unchanged, then its anchors are `exact`; given two lines added above a quote, then `moved` with the new lines; given a quote that stands in three places and none of them at the anchor's lines, then `moved` to the nearest, the earlier one on a tie; given the quote edited, or the file absent, then `broken`. | `model/src/anchor/tests.rs::f2_status_*`, `::f2_a_quoted_range_is_exact_and_follows_inserted_lines` (unit, and a property test over generated files) |
| F3 | A model that does not read stops the snapshot with a message that names the file, the line and the fix. | Given a `site.jsonl` with one non-canonical line, a `format.json` that is missing or of another version, or a missing `build_unit.jsonl`, `pin.jsonl`, `anchors.jsonl` or `diagnostics.jsonl`, when the snapshot is built, then it fails with the file, the line and "run `mentalc build`"; given any bytes at all, then the core returns a snapshot or an error and never panics. | `mentaldbg/tests/snapshot.rs::f3_rejects_*` (contract); `mentaldbg/src/snapshot/tests.rs::f3_any_input_never_panics` (property) |
| F4 | The same core runs as WebAssembly in a browser worker. | Given the report-jobs files, when the WebAssembly build makes the snapshot, then its bytes equal the native one's. | `viewer/tests/core.test.ts::f4_wasm_snapshot_equals_native` (contract) |
| F5 | `mentaldbg serve` hands a project's files to the viewer on localhost and nothing else to anyone else. | Given report-jobs with a `.mental/`, when `mentaldbg serve` runs, then it prints one `http://127.0.0.1:<port>/` URL, serves the UI there and the project's files (those of `.mental/` and the files anchors name) at `/api/project`; a request with a foreign `Host` or `Origin`, or for any other path, is refused; an anchor whose path is absolute, holds `..` or leads through a link out of the project is not read, and its anchor is `broken`; with no `.mental/`, it exits 2 and names `mentalc build`. | `mentaldbg/tests/serve.rs::f5_serves_project`, `::f5_refuses_foreign_host`, `::f5_refuses_foreign_origin`, `::f5_refuses_other_paths`, `::f5_never_reads_outside_project`, `::f5_no_model_exits_2`, `::f5_a_client_that_does_not_read_delays_no_other` (integration) |
| F6 | The viewer opens a project folder with no server. | Given the viewer's page in Chromium, when the report-jobs folder is dropped on it, then the same picture appears as through `serve`. | `viewer/src/app/App.test.tsx::f6: a folder dropped on the page is shown instead`, `viewer/src/core/source.test.ts::folder_source_reads_entries`, `viewer/src/app/useModel.test.ts::a folder, which cannot tell a change, is read once` (unit, under jsdom). Not driven end to end: Playwright cannot hand a page a dropped directory with its handles |
| F7 | The snapshot's type is defined once, in Rust, and the TypeScript types are generated from it. | Given a field added to the Rust snapshot type, when `mise run generate` runs, then `viewer/src/contract/` changes; CI fails when the committed files differ from the generated ones. | `mentaldbg/tests/schema.rs::f7_schema_is_current` (contract); CI's tree check |
| F8 | The map stage turns a snapshot and a view state into a placed scene: boxes, ports and routed edges with positions. | Given the report-jobs snapshot with everything closed, then the scene shows, inside the build unit, its files, its pins, the standard library and the repository's modules, with one edge per pair, each carrying the count of site edges under it; given one file opened, then its sites appear inside it and no other box changes position; given a hand-made scene with ports, then each port lies on its box's boundary and each edge ends on a port. | `viewer/src/stage/map.test.ts::f8_*` (unit) |
| F9 | Folding never hides a problem. | Given any snapshot and any set of open nodes, then every visible edge joins two visible boxes, the counts on visible edges add up to the snapshot's edges, and every closed box that holds an unresolved site, a broken anchor or a diagnostic shows a marker with their count. | `viewer/src/stage/map.test.ts::f9_folding_keeps_*` (property, fast-check, over generated snapshots that hold diagnostics of all three forms) |
| F10 | The renderer draws any placed scene in any skin, and a skin changes looks only. | Given one scene drawn in the default skin and in a test skin, then every box, port and edge has the same position in both, and the colors and fonts are the skin's; the default skin uses only the design language's palette and typefaces. | `viewer/src/render/drawlist.test.ts::f10_*` (unit, on the draw list); `viewer/tests/e2e/panels.spec.ts::f10_default_skin` (end-to-end, screenshot) |
| F11 | A person finds an element by search and sees it with its neighbours. | Given report-jobs, when `commit` is typed in search and `…callee-s-commit-0` chosen, then the picture opens its file, focuses the site, shows its edge to `Session.commit` in `sqlalchemy` and dims what is unrelated; the URL holds the focus, and opening that URL shows the same; back and forward walk the focus history; the breadcrumb shows the node's ancestors in the snapshot's tree and each focuses its node. | `viewer/src/state/*.test.ts` (unit); `viewer/tests/e2e/navigate.spec.ts::f11_search_to_focus`, `::f11_back_and_forward` (end-to-end) |
| F12 | From any element, a person follows what leads to it and what it leads to. | Given the pin `sqlalchemy` focused, when "what leads here" is chosen, then every file with a site that resolves into it is shown with its edges, and the rest is dimmed; "what this leads to" does the same downstream from a file. | `viewer/src/state/trace.test.ts::*` (unit); `viewer/tests/e2e/navigate.spec.ts::f12_upstream`, `::f12_downstream` |
| F13 | The code behind the focused element shows beside the picture. | Given a site focused, then the code panel shows its file with the anchored lines highlighted and in view, the anchor's status, and, through `serve`, a `vscode://file/…` link that opens the file at that line (a dropped folder gives the browser no absolute path, so there the path and line are shown as text to copy); a `moved` anchor is marked as a warning and a `broken` one as a violation, with the stored quote shown. Clicking a line that an anchor covers focuses that record. | `viewer/src/panels/Code.test.tsx::f13_*` (unit, under jsdom, since the generated CI job has no browser); `viewer/tests/e2e/navigate.spec.ts::f13_code_beside_the_picture` |
| F14 | The viewer follows the model as it is rebuilt. | Given the viewer open through `serve`, when `.mental/` is replaced by a build, or an anchored source file is edited, then the picture shows the new state within 2 s; the focus stays when its ID still exists and moves to the nearest ancestor in the snapshot's tree that does when it does not. | `viewer/src/state/reload.test.ts::f14_*` (unit); `viewer/tests/e2e/reload.spec.ts::f14_rebuild`, `::f14_source_edit_marks_moved` |
| F15 | Everything in the picture is also reachable without it. | Given the viewer, then every node can be reached, opened and focused in the tree panel by keyboard alone, and axe finds no violation in the panels. | `viewer/tests/e2e/panels.spec.ts::f15_keyboard_only`, `::f15_axe_finds_nothing` (end-to-end, axe) |
| F16 | Speed is measured, on a model the size of a real project. | Given a generated model of 5,000 sites in 500 files, when `mise run viewer:bench` runs, then it reports the time to build the snapshot (native and WebAssembly), to the first picture, to the whole picture on a first visit and after a reload, to change focus, and the 99th-percentile frame time while panning. Targets: 0.5 s and 1.5 s, 1 s, none and 1 s, 100 ms, 16.7 ms. | `viewer/bench/bench.spec.ts`, `mentaldbg/examples/bench.rs` (measurement; not a CI gate, see Decisions). Measured in [research](research.md#6-measured): the first picture 0.68 s; the whole picture 3.8 s on a first visit, and after a reload 0.78 s in two runs of three and 1.3 s in the third |

## Design

### The data shape

Three kinds of data, each made from the one before:

| Data | Made by | Holds |
|---|---|---|
| **Snapshot** | the Rust core | everything the viewer knows about one model |
| **Placed scene** | a stage provider, from a snapshot and a view state | boxes, ports and edges with positions, per container |
| **Skin** | a data file | a style table (colors, borders, radii, fonts) and, optionally, a sprite atlas |

The renderer draws a placed scene in a skin and never sees a snapshot.

**Snapshot.**

- **Nodes** form one tree, the one the picture, the tree panel and the breadcrumb all show. A record's node has the record's ID as its key and carries its kind, its fields as a list of names and values for the details panel, its anchor with a status, and its diagnostics.
- **Derived nodes** stand for what no record describes. Their keys are not model IDs and cannot be mistaken for one, and each says it is derived:
  - the **system**, the root, named by the root of the IDs;
  - a **source file**, from anchor paths, under its build unit;
  - a **target**, a module and a qualified name that a site names: under its pin when external, under a **standard library** node of the build unit, or under a **module** node of the build unit when it is in the repository. The model does not say which file a module is, so a module is not joined to a file.
- **The tree.** A build unit lies under the system; a pin and a file under their build unit; a site under the file its anchor names, since a site's scope is not a stored field (a site with no anchor lies under its build unit).
- **Edges** are site to target, one for each resolved or external site. A target lying under its pin is containment, not an edge.
- **Diagnostics** go to the node of the record they name; one with only a place goes to that file's node, which is made if no anchor names the file; one with neither goes to the system.
- **Source text** of every anchored file.
- Each record kind has one small mapping in the core: its fields for the details panel and its edges. A kind added by a later milestone adds its mapping there.
- **Files of a model.** Required: `model/format.json` at the core's version, `model/build_unit.jsonl`, `model/pin.jsonl`, `anchors.jsonl`, `diagnostics.jsonl`. Optional: `model/site.jsonl`, which a build that stops at stage 1 does not write. `resolution.json` is not read.

**Placed scene.** A tree of containers. Each container's interior has its own layout in its own coordinates: boxes with a size and a position, ports on box boundaries, and edges as routed polylines between ports or boxes. An edge between two closed containers is one aggregated edge with a count. This is ELK's JSON graph with a few fields added, so the layout engine's output needs no translation.

**View state.** The focus (one node key), the set of open nodes, the trace direction if any, the camera. The focus and the open set are in the URL.

**Providers.** A stage provider is a function from snapshot and view state to placed scene, which it also hands over part by part as each container is placed; a skin is data. Both are modules of the viewer today. They take and return only plain data, so the same two contracts can later be given to other authors; nothing is built for loading them.

### Where the code goes

```text
mentaldbg/              a new Rust crate: a library and a thin binary
  src/lib.rs            the core: files in, snapshot out; no I/O; builds for wasm32
  src/snapshot.rs       nodes, derived nodes, edges, anchor status
  src/wasm.rs           the WebAssembly entry point (feature `wasm`)
  src/main.rs, serve.rs the `serve` command (feature `cli`)        [edge: fs, network, stdio]
viewer/                 a new TypeScript component
  src/contract/         generated from the snapshot's JSON Schema
  src/core/             the worker that runs the core; the two sources of files (server, folder)
  src/state/            the snapshot's indexes, view state, search, tracing, history, reload
  src/stage/            the stage contract and the map stage (ELK in a worker)
  src/skin/             the skin contract and the default skin
  src/render/           the draw list and its PixiJS backend
  src/panels/           React: tree, search, breadcrumb, details, code
```

- **The core is the only place a snapshot is built.** `serve` does not build one: it hands over the files, and the core in the browser's worker does the rest, as it does for a dropped folder. One path, tested once.
- **`serve` has two routes beside the UI.** `/api/project` answers with the revision, the project's absolute directory and every file as a path and its text: those of `.mental/` and those the anchors name. `/api/revision` answers with the revision alone: a text made from the path, length and modification time of each of those files, so a rebuild and an edit of an anchored file both change it. An anchor's path is read only when it is relative, holds no `..` and resolves inside the project directory.
- **The anchor check lives in `model`,** as a function from an anchor and its file's text to a status, since the main specification makes it a check of the model and `mentalc` will need the same one. The lines an anchor names are `exact` when they hold the quote; a quote that repeats in a file and whose anchored lines still hold a copy reads as `exact`, which no check on text can tell apart.
- **Stack.** TypeScript 7 in strict mode, React 19, Vite 8, on the kit's TypeScript recipe (pnpm, Vitest, Biome, knip, dependency-cruiser), with Playwright and fast-check added. PixiJS 8 draws; elkjs lays out; Lezer highlights Python and Java in a read-only code view of our own. In Rust: `schemars` for the schema, `wasm-bindgen` for the worker's entry point, `httparse` for the requests `serve` reads, with one std thread per connection.
- **Layout** runs in a worker, one container at a time, when the container is first shown, and is kept for as long as the snapshot is.
- **The renderer** has one interface, a draw list of shapes, lines, text and sprites in a container's coordinates plus a camera. PixiJS is its one backend. Picking what is under the pointer is done on the placed scene, not by PixiJS, so it does not change with the backend.
- **Contract.** `mise run generate` writes the snapshot's JSON Schema from the Rust type and the TypeScript types from the schema; both are committed and CI checks they are current.
- **Run.** `mise run viewer` builds the core for WebAssembly and the UI, then starts `mentaldbg serve` on `examples/report-jobs`.

### What changes for callers

- `mentalc` does not change, and the model's format does not change. `model` gains read-only API that `mentaldbg` needs and does not copy: an ID's parent and kind, a reader of `format.json` beside its writer, and the anchor check. `mentaldbg` reads the model's files with `model`'s own types, and `model` gets no new dependency: the snapshot carries a record's fields as names and values, not the record's type.
- The crate graph gains `model <- mentaldbg`, and the I/O edge list gains `mentaldbg/src/main.rs` and `mentaldbg/src/serve.rs`.
- Two components are added to the project, `mentaldbg` (rust, cli) and `viewer` (typescript), with their CI jobs. The viewer's job also needs the Rust toolchain with the `wasm32-unknown-unknown` target.
- These documents change with the code: the main specification (sections 3, 13, 14.2 and 15.1: the viewer's model half no longer waits for milestone 7, and `mentaldbg` begins as the viewer's core and `serve`), the glossary (Snapshot, Placed scene, Stage provider, and the two meanings of "stage"), the guidelines' crate graph and edge table, the dependency log, and the design language if the fonts' files bring anything new.

### The failure paths

| Failure | What happens |
|---|---|
| A model file does not read, or is of another format version | the core returns an error with the file, the line and the fix; the viewer shows it in place of the picture and keeps the last good picture's URL state |
| An anchored source file is missing or changed | its anchors are `broken` or `moved`, shown as such; the model still loads |
| No `.mental/` in the project | `serve` exits 2 and names `mentalc build`; a dropped folder shows the same message |
| The server stops answering | each request has a 5 s timeout; the viewer keeps the picture, shows "not connected" and retries the revision check every second |
| `.mental/` is read in the middle of a build | `mentalc` moves finished files into place, so a read sees old or new files; when the files read do not agree (a record with no anchor file, a version mismatch), the viewer keeps the last good snapshot and reads again at the next revision |
| A layout does not finish in 10 s | the worker is stopped and started again; the container shows that it could not be laid out and how many boxes it holds, and stays closed |
| A container is still being laid out | the rest of the picture is drawn; its open box says "laying out…" until its layout arrives |
| The page's local storage is full when a layout is to be kept | the kept layouts are dropped and the new one is kept; one too big for the storage is used and not kept. A kept layout that does not read is dropped and laid out again |
| The browser blocks the site's data, so local storage cannot be read | the viewer starts as usual and keeps no layouts: each container is laid out on every visit |
| The browser has neither WebGL2 nor WebGPU | the picture's place says so; the tree, details and code panels work |
| A request to `serve` from another origin or host, or for another path | refused with 403 or 404; nothing outside the project's listed files is ever read |

## Decisions

**The approach.** Three were considered ([research](research.md), section 5): Rust answers and TypeScript draws; everything in the browser in TypeScript; all Rust with egui. The owner chose the first, with the core also in the browser as WebAssembly from the start.

| Decision | Whose | Reason |
|---|---|---|
| The first version shows what the model holds today (build units, pins, sites, anchors), built generic; entities, ports and wires show as their milestones add them | owner | the model has no such records yet, and their fields are fixed by their own milestones |
| The Rust core runs as WebAssembly in a worker from the start, and the page can open a folder with no server | owner | local-first: the browser holds everything and renders at once; `mentalvm` needs the same shape later |
| PixiJS 8 behind our renderer interface | owner | sprites, text, WebGL and WebGPU on the first day; a town skin needs a canvas |
| React 19 for the panels | owner | TSX is read directly by `tsc` 7 and by branch coverage |
| Visual providers are ours for now, and open to others later | owner | a marketplace of visualizations is intended; so providers take and return data only |
| The core is the only snapshot builder; `serve` only hands over files | Claude | follows from the core being in the browser: one path, not two |
| One crate, `mentaldbg`, as a library with a thin binary | Claude | the shape the guidelines give `mentalvm`; the glossary already makes the viewer `mentaldbg`'s front end |
| A std thread per connection, one request per connection, `httparse` for the head; the viewer asks for the revision once a second | Claude | keeps the owner's "no async runtime in version one"; a push channel can replace polling without changing the viewer's state code. tiny_http, the first choice, left a browser's keep-alive connection unserved about one start in sixteen under the end-to-end tests: its pool hands each connection one thread for the connection's whole life |
| JSON Schema from `schemars`, TypeScript types generated, no validator in the browser | Claude | the contract principle names JSON Schema; the snapshot comes from our own core, built from the same commit, so it is inside the boundary. The outside input is the model's files, which the core reads strictly |
| elkjs in a worker, one container at a time | Claude | the only free engine with ports, nesting and routing; per-container layout keeps a layout small and stops the picture jumping when a node opens. Shipped unmodified as its own file with its EPL-2.0 notice |
| Lezer in a read-only view of our own | Claude | 33 to 36 kB per language against an editor nobody edits in |
| Ports are in the placed scene and the renderer now, tested on hand-made scenes | Claude | the owner asked for ports; the layout contract needs them; no model record fills them until milestone 3 |
| Sites are grouped by source file | Claude | the only grouping today's records support |
| `serve` reads the UI from a folder; it is not embedded in the binary | Claude | distribution is not decided, and embedding would make the Rust build depend on the TypeScript build |
| Sites lie under their file in the one tree, and repository targets under module nodes that are not joined to files | Claude | one tree keeps the breadcrumb, the tree panel and "nearest ancestor" simple; the model has no module-to-file mapping, and milestone 2's call graph brings definitions |
| The anchor check goes into `model`; a repeated quote moves to its nearest copy | Claude | one check for the viewer and, later, `mentalc` |
| The snapshot carries each record's fields as names and values | Claude | keeps `schemars` out of `model`, whose dependencies are fixed, and keeps the TypeScript side typed |
| The editor link is VS Code's, and only through `serve` | Claude | a dropped folder has no absolute path; other editors when asked for |
| `mise run viewer` runs `mentalc build` on report-jobs first | Claude | the reference model is not a `.mental/`; tests build theirs from the reference and need no environment |
| The speed targets are measured and reported, not a CI gate | Claude | the performance area is open (`/alpha:update performance`), and timings on shared CI machines fail at random |
| No second skin and no second stage ship; a test skin proves the boundary | Claude | nobody asked for one yet |
| Back and forward are the browser's own history: a new focus is a history entry, an opened box or a trace replaces the current one | Claude, while building | the browser's buttons and keys work with no history of our own |
| The picture brings a new focus into view, zooming out only when it does not fit, and the system's whole scene on opening | Claude, while building | on the real model a focus could lie off screen, and the system has no box to centre |
| The end-to-end tests run under `mise run viewer:e2e`, outside CI | Claude, while building; the owner's yes, 2026-12-03 | CI's generated viewer job has neither a browser nor Rust; recorded in CONTRIBUTING's Exceptions table |
| F6's drop is tested under jsdom, not in a browser | Claude, while building | Playwright cannot hand a page a dropped directory with its handles |
| The picture leaves a `picture-drawn` mark after each draw | Claude, while building | the bench reads the page's times from it, and DevTools profiles show it |
| Each container is drawn as its layout arrives, and each layout is kept in the page's local storage under its graph's SHA-256 digest; the first picture is the first draw, and a reload's whole picture has the 1 s target | the owner's choice, 2026-12-03, of the ways out in [research](research.md#6-measured) | ELK lays out a 546-box container in one pass in about 3.5 s, and the first picture waited for it. The first visit to such a container still waits for its layout; a reload, or a rebuild that leaves the container as it was, does not. Storage is per origin, so a `serve` on a new port starts empty |
| The app leaves a `scene-placed` mark when the stage has placed every container | Claude, while building | the bench times the whole picture from it |

**Open product areas this feature touches**, each the owner's to settle: `/alpha:update ui`, `/alpha:update accessibility`, `/alpha:update performance`. Until then this specification's own requirements (F10, F15, F16) stand in for them. The two new components are added with `/alpha:update add the components mentaldbg (rust, cli) and viewer (typescript)`.

**For the plan to place first.** The owner's steps come before any code: the two components through `/alpha:update`, and, if wanted, the requirement. Then one check: the workspace forbids `unsafe` code, and whether `wasm-bindgen`'s generated code passes that is not verified. If it does not, `mentaldbg/src/wasm.rs` needs a row in CONTRIBUTING's Exceptions table, which is the owner's to accept.

**To measure after the first version** (not part of it): elkjs against the Rust port of ELK on a model of rq's size, since both speak the same JSON; and PixiJS against a thin renderer of our own once the trace player's timeline exists.

## Out of scope

- Playing traces, runs, sessions, breakpoints, the terminal debugger and the MCP tools.
- Drawing entities, ports and wires from model records: there are none yet. The scene and the renderer hold ports; the mapping comes with milestone 3.
- A second stage (lanes, town), a second shipped skin, sprites in the default skin.
- Loading providers from outside, versioning their contracts, a marketplace.
- A desktop shell, an MCP App build, a VS Code extension, embedding the UI in the binary.
- Sync from the editor back to the viewer; the link goes one way.
- Layout in Rust, layout stored in `.mental/`, and any change to the model's format.
