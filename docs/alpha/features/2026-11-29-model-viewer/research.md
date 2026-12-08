# Model viewer: research

Date: 2026-11-29. The design that follows from it is `specification.md`, beside this file.

**Question.** What should a viewer for Mental's models be built from, so that a person can overview a model, follow its edges and read the code behind each record, and so that the same application later plays traces?

## 1. What the project already has

### 1.1 The model today

`mentalc build` writes `.mental/` from one function, `build` in `mentalc/src/build.rs:45`:

| File | Holds | Type |
|---|---|---|
| `model/format.json` | the format version, 1 | `model/src/jsonl.rs:12` |
| `model/build_unit.jsonl` | one project each | `BuildUnit`, `model/src/record/build.rs` |
| `model/pin.jsonl` | one locked package each | `Pin`, `model/src/record/build.rs` |
| `model/site.jsonl` | one reference site each, with its outcome | `Site`, `model/src/record/site.rs:11` |
| `anchors.jsonl` | record ID to path, lines and quote | `Anchor`, `model/src/anchor.rs:42` |
| `diagnostics.jsonl` | gaps and warnings | `Diagnostic`, `model/src/diagnostic.rs` |
| `resolution.json` | counts of outcomes per site kind | `Resolution`, `model/src/report.rs` |

There are no entities, ports, wires, behaviors or state variables yet. The main specification gives them to milestones 3 (entities, ports, behaviors, machines, moves) and 5 (wires, actors), and says a kind's fields are fixed in the plan of the milestone that first writes it ([7.4](../../../specification/07-model.md#74-record-kinds)). Milestone 2 adds facts: the call graph, effects, state variables and entry points.

What can be drawn as an edge today:

- **containment**, from the ID: `reports/unit:reports/site:app-tasks-…` lies in `reports/unit:reports`, which lies in `reports` (`model/src/id.rs`);
- **site to target**: a `resolved` outcome names a module and a qualified name in the repository; an `external` outcome names a pin (by full ID) or the standard library, with a module and name; an `unresolved` outcome has a reason (`model/src/record/site.rs:60`);
- **record to code**: its anchor.

Two hand-written reference models are in the repository and read as canonical JSONL: `examples/report-jobs/model/` (1 build unit, 40 pins, 140 sites, 181 anchors) and `examples/report-jobs-java/model/` (1 build unit, 130 pins, 251 sites, 382 anchors). Larger projects built in milestone 1 have thousands of sites: rq has 2,774 calls and 537 write receivers alone (F-B1 in [findings](../../../findings.md)).

### 1.2 What the format guarantees a reader

- Files are sorted by ID, one record per line, and reading is strict: an unknown field or a line that differs in a byte from the written form is an error (`model/src/jsonl.rs:39`).
- One format version, no migrations: a model in another version is rebuilt ([7.5](../../../specification/07-model.md#75-storage)).
- The record kind is not stored. It is the last prefix of the ID and the file the record sits in ([7.1](../../../specification/07-model.md#71-shape)).
- An anchor's status (`exact`, `moved`, `broken`) is not stored; a check computes it against the files as they are ([7.3](../../../specification/07-model.md#73-anchors)).
- The `model` crate touches no file, clock or network (`model/src/lib.rs:1`), so it can be compiled to WebAssembly as it is.

### 1.3 What is already decided about the viewer

| Decision | Where |
|---|---|
| The viewer is "the graphical front end of `mentaldbg`: a web application that draws the model and plays traces" | [glossary](../../../glossary.md), Tools and products |
| The model and the picture are separate: model, run, view state, skin; stage and script were added between view state and skin | P11 in the [specification](../../../specification.md#2-principles); [trace visualization](../../../research/trace-visualization/report.md) |
| The viewer, the terminal and the coding agent attach to one session, and the focus is the agent's context | P12; [13](../../../specification/13-mentaldbg.md#13-mentaldbg-and-the-viewer) |
| Fixed requirements: zoom in space, time, message layers and data; values shown as classes; an example value labelled as one; a hypothetical record never shown as fact; nothing hides an error, an assumption or a non-atomic move | [13](../../../specification/13-mentaldbg.md#13-mentaldbg-and-the-viewer) |
| `mentalvm`'s core compiles to `wasm32-unknown-unknown` for the viewer | [V16](../../../guidelines/mentalvm.md#v16-the-core-builds-for-webassembly) |
| Products (Mental for Claude Code, Mental for Codex, Mental Desktop) are thin shells and hold no format of their own | [13](../../../specification/13-mentaldbg.md#13-mentaldbg-and-the-viewer) |
| Everything runs locally; no hosted service | R9 in [docs/alpha/specification.md](../../specification.md) |
| Colors, type, shape and icons | [design language](../../design-language.md) |

Still open in those documents: "the viewer's form is open", and the viewer was to be "designed after the terminal debugger works" and to follow milestone 7. This feature moves the model half of the viewer forward, so those two sentences change with it.

### 1.4 Earlier research on the trace player

Two reports cover how a trace is played, and neither covers a still model view:

- [Trace visualization](../../../research/trace-visualization/report.md): a view is a stage (where things are), a script (what to look at, when) and a skin (how things look). The model view is the **map** stage with no script. The core runs in WebAssembly in a worker.
- [Script rendering](../../../research/script-rendering/report.md): compile trace, stage and script into a timeline of interval instances; a thin TypeScript player on WebGPU with a WebGL2 fallback draws it with the playhead as the only per-frame input. The compiler lives in the Rust core, natively behind a WebSocket or as WebAssembly in a worker. Nothing there is measured yet.

Both assume a TypeScript application around a canvas, and a Rust core. Neither chose a UI framework, a layout engine, a code view, a build tool or how Rust types reach TypeScript.

### 1.5 What a new component must meet

- The kit has a TypeScript recipe: pnpm, TypeScript, Vitest with v8 coverage, Biome, knip and dependency-cruiser, with one CI job per component (`recipes/typescript.toml` of alpha 2.3.2). A component is added with `/alpha:update`.
- The product areas `ui` and `accessibility` are open in `.claude/alpha/project.json`. Their principles are off until `/alpha:update ui` and `/alpha:update accessibility` settle them.
- The principles that bear hardest on a UI: exhaustive testing (every branch both ways, outside input fuzzed, tests on the build that ships), contracts defined once with clients generated, every dependency with a recorded reason, and the one design language (`docs/alpha/principles.toml`).
- The crate graph is fixed as `model <- extract <- mentalc` and `model <- mentalvm` ([G1](../../../guidelines/README.md#g1-fixed-crate-graph)), and only named files may do I/O ([G4](../../../guidelines/README.md#g4-io-and-ambient-inputs-only-at-named-edges)). A crate that serves the viewer adds an edge and I/O files to both lists.

## 2. How others show a model of software with the code beside it

Researched by a subagent on 2026-11-29. Each claim links to its source; "unverified" marks what was read only as a search snippet.

### 2.1 In brief

| Product | Navigation | Code link | Stack | Status | Take for Mental |
|---|---|---|---|---|---|
| [Sourcetrail](https://raw.githubusercontent.com/CoatiSoftware/Sourcetrail/master/DOCUMENTATION.md) | one active symbol with its incoming and outgoing edges; bundled edges with a count; trails with a depth; history | a snippet panel synchronized both ways; editor plugins over local TCP | C++, Qt | [archived 2021](https://github.com/CoatiSoftware/Sourcetrail); a fork lives | copy the triad of search, graph and code |
| [LikeC4](https://likec4.dev/tooling/cli/) | drill-down between declared views; detail panels | through its language server | React 19, xyflow 12, Graphviz as WebAssembly ([package](https://cdn.jsdelivr.net/npm/@likec4/diagram@1.59.3/package.json)) | alive, MIT | one CLI gives a local server, a static build and an MCP server |
| [Ilograph](https://www.ilograph.com/docs/getting-started/browsing-diagrams/) | selecting a resource hides what is unrelated; perspectives over the same resources; a detail slider | none | commercial | alive | selection is a filter |
| [Netron](https://github.com/lutzroeder/netron) | one graph, a properties sidebar, search | none | plain JavaScript, its own dagre and renderer, no UI framework ([package](https://raw.githubusercontent.com/lutzroeder/netron/main/package.json)) | alive, MIT | a single-purpose viewer needs no framework; large graphs are its weak spot |
| [Google Model Explorer](https://research.google/blog/model-explorer/) | top layers first; a layer is laid out when it is opened; animated transitions | none | WebGL with instancing, 60 frames per second at 50,000 nodes | alive | lay out a container only when it opens |
| [Elastic service map](https://www.elastic.co/observability-labs/blog/apm-service-map-react-flow-migration) | pan, zoom, keyboard, a flyout | none | moved from Cytoscape (canvas) to React Flow (DOM) with dagre | alive | DOM nodes rendered 500 services in 64 ms against 393 ms, and made keyboard and screen-reader use possible |
| [Nx graph](https://nx.dev/docs/features/explore-graph) | focus on one project, a proximity control, folders expanded in place | none | web | alive (unverified) | composite nodes expanded in place |
| [Stateright Explorer](https://docs.rs/crate/stateright/latest/source/src/checker/explorer.rs) | step along a path | none | a Rust server with the UI embedded in the binary | alive (unverified) | the binary serves its own UI on a local port |
| [Perfetto](https://perfetto.dev/docs/contributing/ui-getting-started) | timeline | none | TypeScript and Mithril, the engine as WebAssembly | alive (unverified) | a small framework around a canvas core |
| [Rerun](https://github.com/rerun-io/rerun/blob/main/ARCHITECTURE.md) | blueprint and time panels | none | egui on wgpu, native and WebAssembly | alive (unverified) | one Rust code base for both, at the cost of a DOM |

### 2.2 What the studies say

- **Start from one element, not from the whole graph.** With Reacher, which searches along control flow upstream or downstream, 12 participants "were over 5 times more successful in significantly less time" than with Eclipse ([LaToza and Myers, 2011](https://people.cs.gmu.edu/~tlatoza/papers/vlhcc2011.pdf)). Stacksplorer, callers and callees beside the editor, made three of four maintenance tasks significantly faster ([RWTH Aachen](https://hci.rwth-aachen.de/stacksplorer)).
- **A whole-system map is not used.** A team's code map "contained too few or too many details" and had a fixed layout; only two new hires used it ([Cherubini, Venolia and DeLine, 2007](https://microsoft.com/en-us/research/wp-content/uploads/2016/02/codemap_vlhcc07.pdf)). dependency-cruiser says of its own graphs that at scale "dependency graphs on module level will become impractical" ([FAQ](https://raw.githubusercontent.com/sverweij/dependency-cruiser/HEAD/doc/faq.md), unverified).
- **Code belongs beside the picture, not inside the nodes.** Debugger Canvas found that code on a canvas "is best implemented as a mode in the existing user experience rather than a replacement" ([DeLine et al., 2012](https://www.microsoft.com/en-us/research/publication/debugger-canvas-industrial-experience-with-the-code-bubbles-paradigm/)). Sourcetrail and Reacher both keep a synchronized code panel.
- **Layout cost decides the scale.** Dagster cut the layout of 2,000 nodes "from minutes ... to around 5 seconds" by changing dagre's ranker, and draws edges only for nodes on screen ([Dagster](https://www.dagster.io/blog/scaling-dag-visualization)).
- **Ports want ELK.** ELK's layered algorithm respects port constraints, "enabling the layout of block diagrams such as actor-oriented models or circuits" ([ELK](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html), unverified); netlistsvg and OSATE use it for wires between ports.
- No controlled study was found that compares expanding in place with drilling down, or that measures edge aggregation at a collapsed boundary.

### 2.3 Delivery

- A local server opened in the browser is what LikeC4, Stateright and Netron's Python package do, and it is the only delivery that works in every agent host today.
- MCP Apps is a final standard: a tool points to a `ui://` HTML resource, the host draws it in a sandboxed iframe, and the page talks JSON-RPC over `postMessage` ([SEP-1865](https://modelcontextprotocol.io/seps/1865-mcp-apps-interactive-user-interfaces-for-mcp)). The [official overview](https://modelcontextprotocol.io/extensions/apps/overview) names Claude on the web, Claude Desktop and VS Code Copilot as hosts; Claude Code and Codex are not named there.
- An editor link works one way: `vscode://file/<path>:<line>:<column>` ([VS Code](https://code.visualstudio.com/docs/configure/command-line.md), unverified). Two-way sync needs a channel back from the editor.

### 2.4 Why such products ended

Sourcetrail could not fund itself and spent its time supporting indexers ([toroid.org](https://toroid.org/sourcetrail-future)); CodeSee was [acquired in 2024](https://www.gitkraken.com/blog/gitkraken-launches-devex-platform-acquires-codesee); GitHub archived [stack graphs](https://github.com/github/stack-graphs) in 2025. Mental already owns its model, so the viewer carries no indexer of its own.

## 3. Laying out and drawing a nested diagram with ports

Researched by a subagent on 2026-11-29. Versions, dates and licences were read from the npm and crates.io registries that day; sizes are minified, with gzip after the slash.

### 3.1 Layout engines

| Engine | State | Ports | Nesting | Cost and what it rules out |
|---|---|---|---|---|
| [elkjs](https://github.com/kieler/elkjs) | 0.12.2 (2026-11-25), EPL-2.0 or GPL-3.0-or-later, 1.47 MB / 448 kB, no dependencies | yes, with port constraints and orthogonal routing ([ELK Layered](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html)) | yes; edges across containers need `hierarchyHandling: INCLUDE_CHILDREN` | generated from Java by GWT; runs in a worker; no way to cancel a layout; one user reports 406 nodes and 2,301 edges in about 4 s ([#372](https://github.com/kieler/elkjs/issues/372)); no published figure for 1,000 to 5,000 nodes |
| [elk-rs](https://github.com/openedges/elk-rs) (`elk-layout`) | 0.12.2 (2026-11-03), same licence; a Rust port that reads and writes elkjs's JSON | parity with Java ELK claimed on 1,988 of 1,989 models ([its own tests](https://raw.githubusercontent.com/openedges/elk-rs/main/tests/layout_improvements.md)) | yes | natively 188 ms on its own 4,096-node input, by its own figures; 5.48 MB as WebAssembly; the repository is nine months old with one author and 656 downloads |
| [dagre](https://www.npmjs.com/package/@dagrejs/dagre) | 3.1.4, MIT, 47 kB / 16 kB | no | an open bug when nested nodes connect outside their parent ([React Flow](https://reactflow.dev/learn/layouting/layouting)) | no edge routing |
| Graphviz as WebAssembly ([@hpcc-js/wasm-graphviz](https://www.npmjs.com/package/@hpcc-js/wasm-graphviz)) | 1.30.0, Apache-2.0, 820 kB | only as fields of record shapes ([portPos](https://graphviz.org/docs/attr-types/portPos/)) | clusters | DOT text in and out; no control over stability |
| [libavoid-js](https://github.com/Aksem/libavoid-js) | 0.5.0, LGPL-2.1-or-later, 476 kB | pins | not stated | routes edges only; a second engine |
| d3-force, WebCola | ISC, MIT | no | no, groups | no flow direction, so "what leads where" is lost |
| yFiles, GoJS, tldraw SDK, JointJS+ | commercial | yes | yes | from $3,490 per developer ([JointJS](https://www.jointjs.com/pricing)) to €9,200 a year ([yFiles](https://www.yfiles.com/pricing)); tldraw needs a licence key in production ([licence](https://tldraw.dev/community/license)). Ruled out by the budget |

Other Rust crates (`layout-rs`, `rust-sugiyama`, the dagre ports) have no ports, no compound graphs or no routing.

ELK's JSON is plain geometry: nodes with `children` and `ports`, edges whose `sources` and `targets` name port IDs, and after layout `sections` with a start point, an end point and bend points ([format](https://eclipse.dev/elk/documentation/tooldevelopers/graphdatastructure/jsonformat.html)). Both elkjs and elk-rs speak it, so it can be the contract between layout and drawing.

ELK has no incremental layout. Opening a node lays everything out again; previous positions and model order can be given as constraints, and ELK "only specifies the constraints" ([ELK blog](https://eclipse.dev/elk/blog/posts/2023/23-01-09-constraining-the-model.html)). Its top-down layout fixes a parent's size first and scales the children into it ([option](https://eclipse.dev/elk/reference/options/org-eclipse-elk-topdownLayout.html)).

### 3.2 Drawing

| Library | State | Draws with | Ports | Nesting | UI framework | With a later GPU player |
|---|---|---|---|---|---|---|
| [React Flow](https://www.npmjs.com/package/@xyflow/react), [Svelte Flow](https://www.npmjs.com/package/@xyflow/svelte) | 13.0.3 and 2.0.3, MIT, 262 kB / 88 kB | HTML nodes, SVG edges | [handles](https://reactflow.dev/learn/customization/handles) | a flat list with `parentId`; the expand and collapse example is [paid](https://reactflow.dev/examples/layout/expand-collapse) | React or Svelte | replaced whole; no layout or routing of its own |
| [JointJS core](https://www.npmjs.com/package/@joint/core) with [`@joint/layout-elk`](https://www.npmjs.com/package/@joint/layout-elk) | 4.3.4, MPL-2.0, 467 kB / 139 kB | SVG | yes | yes | none | replaced whole; the ELK bridge was first published on 2026-10-27 |
| [Sprotty](https://github.com/eclipse-sprotty/sprotty) with `sprotty-elk` | 1.4.0 (2024-12), EPL-2.0 | SVG | yes | yes, opened in place | none, but inversify and snabbdom | model apart from views; a breaking 2.0 is pending |
| [AntV X6](https://x6.antv.antgroup.com/en/tutorial/basic/port), [G6](https://g6.antv.antgroup.com/en/manual/element/combo/overview) | 3.1.8 and 5.1.1, MIT | SVG; canvas or WebGL | yes; partly | yes | none | G6 swaps renderers, none of them ours |
| [Cytoscape.js](https://js.cytoscape.org/), [Sigma.js](https://www.sigmajs.org/) | 3.35.0 and 4.0.6, MIT | canvas and WebGL | no | compound nodes; none | none | no ports |
| [PixiJS](https://www.npmjs.com/package/pixi.js) | 8.23.0, MIT, 995 kB / 282 kB | WebGL and WebGPU | our code | our code | none | a second renderer to retire |
| Own SVG | none, or [d3-zoom](https://www.npmjs.com/package/d3-zoom) at 53 kB / 18 kB | SVG | our code | our code | none | the same scene data feeds the player |

### 3.3 How many elements each way of drawing holds

- With 15 graphical elements per node, the frame rate fell above 400 nodes for SVG, canvas and WebGL alike; SVG and canvas were on par, and text was WebGL's bottleneck ([Horak et al., IEEE VIS 2018](https://mt.inf.tu-dresden.de/cnt/uploads/Horak-2018-Graph-Performance-Poster.pdf)).
- Cytoscape.js on 1,200 nodes and 16,000 edges: canvas about 20 frames per second, WebGL over 100 ([Cytoscape](https://blog.js.cytoscape.org/2025/01/13/webgl-preview/)).
- React Flow gives no limit; a thread puts it near 1,000 nodes (secondary source).
- What the libraries do about it: draw only what is on screen, drop labels and bends when zoomed out, hide collapsed subtrees ([React Flow](https://reactflow.dev/learn/advanced-use/performance)), and filter first.

For Mental: a model of a few thousand records fully opened is beyond SVG, but with collapse the visible set is hundreds, which SVG holds. Layout time is the likelier limit than drawing, and nobody has published it for a nested graph with ports at this size, so it must be measured on a real model.

### 3.4 Known ways to fail

- **A hairball:** everything shown at once fails in any renderer. The remedies are filtering, folding, and merging edges at a collapsed container.
- **The picture jumps when a node opens,** because a layered layout starts from scratch.
- **A long layout blocks the page** unless it runs in a worker, and elkjs cannot be cancelled ([issues](https://github.com/kieler/elkjs/issues?q=is%3Aissue+performance+OR+slow+OR+freeze)).
- **`INCLUDE_CHILDREN` has reported bugs** with nested options ([#159](https://github.com/kieler/elkjs/issues/159)).

## 4. The application stack

Researched by a subagent on 2026-11-29. Versions and dates were read from the npm and crates.io registries that day.

### 4.1 Facts that decide the most

- **WebAssembly does not load inside MCP Apps hosts.** The default content security policy there is `script-src 'self' 'unsafe-inline'` with `connect-src 'none'`, with no `wasm-unsafe-eval` ([specification](https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/specification/2026-01-26/apps.mdx)); the request to allow it is open ([#605](https://github.com/modelcontextprotocol/ext-apps/issues/605)). An all-Rust UI, or the `model` crate as WebAssembly, cannot run in those shells today.
- **Claude Code and Codex do not draw MCP Apps.** The [client matrix](https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/docs/extensions/client-matrix.mdx) checks Claude on the web, Claude Desktop, VS Code Copilot, ChatGPT and Cursor. For the two products named first in the specification, the way in is a local URL opened in a browser tab.
- **TypeScript 7.0, the compiler rewritten in Go, is the default `typescript` package and has no programmatic API yet** ([announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7.0/)). Svelte's and Vue's template checking and typescript-eslint stay on TypeScript 6; TSX is checked by plain `tsc` 7.
- **WebGPU is not everywhere:** Firefox on Linux has it only in Nightly, Safari from version 26, and WebKitGTK shows no sign of it ([implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status)). The WebGL2 fallback of the script-rendering report stays.

### 4.2 UI layer

| Option | State | For | Against |
|---|---|---|---|
| React | 19.3.1, MIT, about 55 to 60 kB gzip (from memory) | the largest ecosystem; TSX is plain TypeScript, so `tsc` 7 and branch coverage read it directly; used by Jaeger, Grafana, LikeC4, tldraw | the largest of the small ones |
| Preact | 11.2.0, MIT, 5 kB | TSX; tiny | React libraries only through a compatibility layer |
| Solid | 2.0.4, MIT | fine-grained updates | 2.0 was released on 2026-11-17; its ecosystem is mid-migration |
| Svelte | 5.59.2, MIT | compiled, small | `.svelte` checking needs TypeScript 6; coverage is measured on compiled output |
| Mithril | 2.3.8, MIT, 9.5 kB | what [Perfetto](https://raw.githubusercontent.com/google/perfetto/main/ui/package.json) uses | low activity |
| No framework, or Lit | Lit 3.3.3, BSD-3-Clause, 6 kB | what [Chrome DevTools](https://raw.githubusercontent.com/ChromeDevTools/devtools-frontend/main/package.json), [VS Code](https://raw.githubusercontent.com/microsoft/vscode/main/package.json), [Netron](https://raw.githubusercontent.com/lutzroeder/netron/main/package.json) and Stateright Explorer do | tree, virtual list, split panes and command palette are written and made accessible in-house |
| egui | 0.37.0, MIT or Apache-2.0 | one language; serde types shared with no generation; what Rerun does | drawn on a canvas; on the web its accessibility is "an experimental screen reader" and "getting pixel-perfect rendering right on the web is very difficult" ([eframe](https://raw.githubusercontent.com/emilk/egui/main/crates/eframe/README.md)); Rerun's web viewer package is 75.9 MB unpacked ([registry](https://registry.npmjs.org/@rerun-io%2Fweb-viewer/latest)); WebAssembly, so not in MCP Apps hosts |
| Leptos, Dioxus | 0.8.23 and 0.7.10 | real DOM from Rust | WebAssembly, as above |

Hosting an imperative canvas is the same in every DOM option: one element and a mount hook. The framework matters only for the panels around the picture.

### 4.3 Build, types and lint

- **Vite 8.4.0** with Rolldown as its one bundler; the alternatives are esbuild (0.28, no dev server) and Bun (one vendor for runtime, bundler and installer).
- **The kit's TypeScript recipe** (alpha 2.3.2) already fixes pnpm, `tsc`, Vitest with v8 coverage, Biome, knip and dependency-cruiser, and generates the CI job. oxlint 1.95 has type-aware rules on TypeScript 7 ([oxc](https://oxc.rs/blog/2026-07-22-type-aware-linting-stable)), but the kit does not use it.

### 4.4 Rust types in TypeScript

| Tool | State | Follows serde | Checks at run time in the browser |
|---|---|---|---|
| [schemars](https://graham.cool/schemars/) to JSON Schema, then json-schema-to-typescript and a validator | 1.2.3, MIT | its goal is to "match how serde_json would serialize/deserialize"; `skip_serializing_if` leaves the field out of `required` | yes, with any JSON Schema validator; ajv needs its validators compiled ahead where `eval` is forbidden |
| [ts-rs](https://raw.githubusercontent.com/Aleph-Alpha/ts-rs/main/README.md) | 12.0.1, MIT | most attributes; `u64` becomes `bigint` by default; exports through `cargo test` | no |
| [specta](https://raw.githubusercontent.com/specta-rs/specta/main/README.md) | 2.0.0-rc.28, MIT | through a separate crate | experimental exporters only |

A validator written by hand (zod, valibot) states the contract a second time.

### 4.5 Where the Rust code runs

- **A local server in a Rust binary:** axum 0.8.9 with the built UI embedded by rust-embed 8.14.0. Stateright Explorer is the precedent. A localhost server must bind 127.0.0.1 and check the `Origin` and `Host` headers against DNS rebinding, as the MCP transport specification requires of its servers ([specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md)).
- **WebAssembly in the browser:** wasm-bindgen 0.2.130 and wasm-pack 0.15.1 are maintained again under the `wasm-bindgen` organisation. Reading a folder needs `showDirectoryPicker`, which only Chromium has ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker)); elsewhere it is drag and drop.
- **Both behind one interface,** as [Perfetto](https://perfetto.dev/docs/visualization/large-traces) does: it looks for a native engine on a local port and falls back to the engine as WebAssembly.

### 4.6 Shells

- **A browser tab on the local server** costs nothing and works beside every agent.
- **Tauri 2.13** uses the system's web view, so three engines with different WebGPU support; **Electron 45** bundles Chromium.
- **A VS Code webview** allows no inline script under the recommended policy, and workers only from `blob:` or `data:` URLs ([guide](https://code.visualstudio.com/api/extension-guides/webview)).
- **An MCP App** is one HTML document in a sandboxed iframe; it has no network unless the server declares origins, and can fetch data through tool calls instead. So a bundle that is to run there is a single file with no `eval`, no WebAssembly and workers inlined as blobs.

### 4.7 Showing code

| Option | State | Size, gzip | Notes |
|---|---|---|---|
| CodeMirror 6, read-only | `@codemirror/view` 6.44.2, MIT | about 100 kB with state, plus languages | line numbers, decorations for the quoted lines, screen-reader support; used by Perfetto, Grafana and Sourcegraph, which left Monaco for its size |
| Lezer alone, in our own `<pre>` | `@lezer/python` 1.1.20, `@lezer/java` 1.2.1, MIT | 33 kB and 36 kB, plus 9 kB | pure JavaScript, loaded per language |
| Shiki | 4.6.0, MIT | 695 kB for the web bundle | its default engine is WebAssembly |
| Monaco | 0.58.0, MIT | several MB | an editor, for a snippet nobody edits |
| Tokens from Rust | syntect 5.3.0, tree-sitter-highlight 0.27.2, MIT | nothing in the bundle | one highlighter for every client; the workspace's ruff parser covers Python only |

### 4.8 Testing a browser UI

Vitest 5 has a stable browser mode with screenshot comparison; Playwright 1.65 drives the built UI served by the real binary, which is what "tests run on the build that ships" asks for; fast-check 4.11 gives property tests; axe-core 4.14 checks accessibility. Headless Chromium runs WebGPU on a software adapter ([Chrome](https://developer.chrome.com/blog/supercharge-web-ai-testing)).

## 5. The options

| | A. Rust answers, TypeScript draws | B. Everything in the browser | C. All Rust, egui |
|---|---|---|---|
| Shape | a Rust binary reads `.mental/` and the source, answers queries over HTTP on localhost and serves the built UI; a TypeScript application draws | a static TypeScript application reads a `.mental/` folder the user picks, and builds the graph itself with a diagram library | one Rust application drawn on a canvas, native and as WebAssembly |
| Precedent | Stateright Explorer, LikeC4, Perfetto with its native engine | Netron, Nx graph | Rerun |
| Model logic lives in | Rust, once: the same queries serve the terminal debugger and the MCP tools later | TypeScript, a second time: IDs, strict reading and the graph are written again | Rust, once |
| Contract | the query API, as JSON Schema generated from the Rust types | the record types, generated | none needed |
| Code snippets | the server reads the files and reports each anchor as exact, moved or broken | only what the user's folder pick exposes; Chromium only | read natively; in the browser as B |
| With the trace player | the player's canvas joins the same application, fed by the same server; WebAssembly can answer the same queries later | the diagram library is the scene, so the player replaces it; a server arrives anyway with sessions | contradicts the thin TypeScript player of the script-rendering report |
| In the product shells | a browser tab everywhere; a single-file build can run as an MCP App with data through tool calls | a static page; no shared session | not in MCP Apps hosts while WebAssembly is blocked there |
| Costs | a new crate with I/O and an HTTP server; a second toolchain; a generated contract to keep in step | least to build first; most to redo | canvas text, weak accessibility on the web, a large download, the design language rebuilt in egui |

Inside A, two further choices:

- **Drawing.** Our own SVG renderer over ELK's geometry keeps the scene (boxes, ports, polylines) as data, which is what a GPU player later draws; pan, zoom, hit testing and folding are ours to write and test. React Flow or JointJS give those on day one, and are replaced whole when the player comes.
- **Layout.** elkjs in a worker is mature and slow, with no way to cancel. elk-rs is fast by its own figures, could lay out natively in the server, and is nine months old with one author. Both speak ELK JSON, so the choice can be measured on a real model and changed later. Either way ELK's licence, EPL-2.0, is a weak copyleft that this repository, "All rights reserved", has to carry a notice for.

## 6. Measured

`mise run viewer:bench` on 2026-11-30: an Apple M2 Max, macOS 27.2.1, Chrome 158.0.8127.37 drawing through ANGLE on Metal (WebGPU present), Node 26.13.1. The model is generated from report-jobs' sites under new names: 5,000 sites in 500 files, one unit, 40 pins, every anchor `exact` (`viewer/bench/generate.ts`). Three runs:

| Measure | Target | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| `snapshot` natively, median of 5 | 500 ms | 22.4 ms | 21.9 ms | 23.2 ms |
| The core as WebAssembly in Node's V8, median of 5 | 1,500 ms | 60.8 ms | 61.4 ms | 63.1 ms |
| Navigation to the first picture | 1,000 ms | 3,803 ms | 3,874 ms | 3,838 ms |
| A click in the tree to the new focus drawn, median of 5 | 100 ms | 15.4 ms | 14.9 ms | 15.5 ms |
| Frame time while panning, 99th percentile of 300 | 16.7 ms | 16.8 ms | 16.8 ms | 16.8 ms |

How each is taken:

- The core is timed in Node's V8, the engine Chrome runs, because the page loads it inside a worker in a bundled chunk it does not expose.
- The page's numbers come from the `picture-drawn` mark the picture leaves after each draw. That is the time the draw is handed to PixiJS, which renders on its next frame, at most 16.7 ms later.
- The frame time is the gap between animation frames while synthetic pointer moves pan the picture. 16.8 ms is the display's 60 Hz interval plus timestamp jitter: no frame took two intervals.

**The first picture misses its target, and ELK is the reason.** For 3.7 of the 4.4 s the page takes to load, the main thread is idle, waiting on a worker. The core takes 60 ms of that. The rest is ELK laying out the unit's container, 546 boxes and 1,891 bundles, in one pass: 5.3 s in Node, about 3.5 s in Chrome's worker. The first picture waits for every shown container, so the system's own one-box container waits behind the unit. Ways to bring it under 1 s, for the owner to choose:

- Draw each container as its layout arrives.
- Lay out a large container with a cheaper ELK algorithm, or route its bundles afterwards.
- Keep layouts across reloads, keyed by the container's contents.
- Measure elk-rs, from section 3.

**After the owner's choice (2026-12-03): each container is drawn as its layout arrives, and layouts are kept in local storage.** The same machine and model, Chrome 158.0.8127.108, three runs with the machine's load average under 5 (runs with the load above 20 were thrown away: they doubled the first visit and the frame time):

| Measure | Target | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| Navigation to the first picture | 1,000 ms | 690 ms | 681 ms | 680 ms |
| Navigation to the whole picture, first visit | none | 3,835 ms | 3,794 ms | 3,822 ms |
| Reload to the whole picture | 1,000 ms | 778 ms | 777 ms | 1,275 ms |
| A click in the tree to the new focus drawn, median of 5 | 100 ms | 13.2 ms | 13.9 ms | 13.5 ms |
| Frame time while panning, 99th percentile of 300 | 16.7 ms | 16.8 ms | 16.8 ms | 16.8 ms |

- The first picture is the system's container with the unit's open box saying "laying out…"; on this model that is all there is to show until the unit's layout arrives.
- The first visit still waits 3.8 s for the unit's layout, as before.
- A reload reads the unit's kept layout, 1.26 MB of JSON, instead of laying it out. Two runs of three met the target; the third took 1.3 s, and its profile was not taken.
- The whole picture is the first picture drawn after the app's `scene-placed` mark, which it leaves when the stage has placed every container.

The bench also found a bug, which was fixed: the picture redrew every second with nothing changed. The revision poll re-rendered the app, and the picture's draw depended on the pick handler, a new function on each render. Each redraw rebuilt every label's texture on the GPU, a frame of about 400 ms. Before the fix, panning's 99th percentile was 417 ms.
