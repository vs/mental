# Desktop app: research

Date: 2026-12-24. The design that follows from this is in [specification.md](specification.md).

Measurements were made on an Apple M2 Max with 32 GB and macOS 27.2.1. The prototypes and probe scripts were throwaway and aren't kept. Paths starting `ty_` are in the ruff repository at commit `4228f4c`, the one `extract` pins. Claims marked "summary only" come from a search excerpt, not the page itself.

## The project today

- **No app exists.** The earlier viewer was a browser app for one project, served by `mentaldbg`, with a tree, search, highlighted code and a drawn map. It was deleted on 2026-12-08 (`git show be7fdee^:docs/specification/13-mentaldbg.md`).
- **A build covers one directory.** `mentalc build` compiles the current directory into `.mental/` and supports Python projects that use uv.
- **A build is silent until it ends.** It prints diagnostics after writing the model (`mentalc/src/lib.rs`, `build`). With `--json`, each diagnostic is one line on standard output. Exit code 0 means no errors, 1 means errors in the project, 2 means the tool failed.
- **A failed or stopped build mostly leaves the earlier model.** Files are written beside their places and then renamed one by one (`mentalc/src/repo.rs`, `write`). Exit code 2 normally leaves the earlier model, but a failure or a kill during the renames can leave a mixture. Exit code 1 does write: it replaces the earlier model with what the build could produce, which can be nothing. With a `pyproject.toml` that holds no project, it removed every model file.
- **A build may run `claude`** as a child process (`mentalc/src/backend/agent_cli.rs`), so stopping only `mentalc` could leave it running.
- **Diagnostics have two kinds of place.** Some carry a file and lines (`at`). Others name only a record, whose file and lines are in `.mental/anchors.jsonl` under the same ID.
- **The model never crosses builds.** Wires join ports known to one build (`mentalc/src/stage5.rs`). Local dependencies of every form become `Origin::Path` (`extract/src/build/lock.rs`). IDs start with the system's name, so two repositories can use the same ID.
- **An editable local dependency is not recognized.** In a two-project test, `mentalc` recognized none of five sites that use a sibling installed as editable, and all five when it was installed as a copy. uv workspace members are always editable ([uv](https://docs.astral.sh/uv/concepts/projects/dependencies/)) and may be affected too; that wasn't tested.

## Navigating code

### Options

| Option | Gains | Costs and what it rules out |
|---|---|---|
| Language servers as separate programs | One client for Python and Rust; a crash can't take the app down | A client to write; servers don't merge usages across repositories |
| ty inside our own process | Typed API, same commit as the model | Python only; we own threads, cancellation and crashes |
| Pyright | Mature | A second type checker that can disagree with the model |
| SCIP index files | Many languages, static | Rebuilt after each edit; no reason given for a missing answer |
| tree-sitter tags | Many languages | [Tags are per file](https://raw.githubusercontent.com/tree-sitter/tree-sitter/master/docs/src/4-code-navigation.md), so matches across files are guesses |

### What ty does, from its source

- `ty server` keeps one database per workspace folder and answers usages from only one of them (`ty_server/src/session.rs:80-90`, `ty_server/src/server/api/requests/references.rs:26-55`), so usages across repositories have to be merged by the app.
- Usages cover the starting file and the project's own files, not other installed packages (`ty_ide/src/references.rs:151,180-216`).
- Path lines in `.pth` files are followed to the real folder; installs that use import hooks are not (`ty_module_resolver/src/resolve.rs:1089-1113`).

### Measured: ty 0.0.105

| Check | Result |
|---|---|
| Jump into an editable sibling | Lands in the sibling's own file; 48 ms first, under 1 ms after |
| Jump into a sibling installed as a copy | Lands in the copy in `site-packages` |
| Usages of a sibling's class, asked at the sibling's own file in the dependent's server | All found when the sibling's file is installed as editable; none when it is installed as a copy |
| Same, asked from the copy's position | All of the dependent's usages found, plus the ones inside the copy |
| Symbol search for a sibling's class | Found by the sibling's server only, not by a dependent's |
| Folder given through a symbolic link (`/tmp`) | One usage silently missing; found with the real path |
| Jump into Celery from `examples/report-jobs` | 131 ms first, under 1 ms after |
| Usages of Celery's class, asked from the library file | 40 to 49 ms; includes the project's usages |
| Memory | 36 MB on the two-file project, 127 MB on `examples/report-jobs` |

### Measured: rust-analyzer 0.3.3162 on this repository

| | Build scripts and procedural macros off | On |
|---|---|---|
| Ready | 1.8 s | 37.6 s |
| First jump | 3.7 s | 5.4 s |
| Later jumps | under 1 ms | under 1 ms |
| Usages of `Code` (265) | 682 ms, then 43 ms | 851 ms, then 43 ms |
| Memory | 1,562 MB | 1,921 MB |
| Files written | none | 244 MB |

One run each, on a busy machine. Build scripts and procedural macros are the repository's own code, so turning them on means running it.

Three more checks used small test crates and rust-analyzer 0.3.3154:

- **Cargo configuration runs code too.** With `rustc` set to a script in the repository's `.cargo/config.toml`, both `cargo metadata --locked --offline` and rust-analyzer ran the script, even with build scripts off.
- **A missing lockfile is created.** Without a `Cargo.lock`, rust-analyzer wrote one, and `cargo metadata --locked` failed.
- **Usages across two crates** joined by a path were found from the dependent's server.

Git has a similar path: a repository's own `core.fsmonitor` setting made `git status` run a script.

The `rust-analyzer` command found on `PATH` was a version manager's shim that failed with an error, so finding a command doesn't mean that it works.

### Measured: size and load

ty 0.0.105 on Django (2,943 Python files, 533,906 lines), one run:

| Check | Result |
|---|---|
| Jump into the standard library | 186 ms first, to the interpreter's real source, not a stub |
| Later jump, hover | 1.1 ms each |
| Usages of `QuerySet` (39) | 236 ms, then 5 ms |
| Usages of `Model` (2,518) | 227 ms |
| Symbol search | 27 ms, then 4 ms |
| What symbol search returns | ty 0.0.105: any kind, no limit, no container, nothing for `Client.fetch` or a module. rust-analyzer: types only and 128 results by default; `all_symbols` adds functions, methods and constants |

Four servers at once used 2,132 MB: ty on Django 327 MB, ty on `examples/report-jobs` 54 MB, ty on a small project 12 MB, and rust-analyzer on this repository 1,739 MB. A 16 GB Mac can hold them, so the ten-minute stop stays as specified.

With `--locked` and no `Cargo.lock`, rust-analyzer created no lockfile, but a jump then found nothing. The app must therefore check the lockfile first and say what is missing.

### Measured: testing the interface

- One Vitest 5.1.2 run covered Node tests and tests in headless Chrome, and wrote one coverage report with lines and branches of both.
- Playwright 1.66.1 started Electron 45.8.2 on macOS, and the page had no Node access.

### Not tested

Electron under a virtual display on Linux.

## Workspaces in other products

| Product | Workspace | What to take from it |
|---|---|---|
| VS Code | [A file listing folders](https://code.visualstudio.com/docs/editing/workspaces/multi-root-workspaces) | Imports in every folder were resolved with the first folder's environment ([issue](https://github.com/microsoft/vscode-python/issues/23448)); keep one environment per repository |
| PyCharm | [A main project with attached ones](https://www.jetbrains.com/help/pycharm/opening-multiple-projects.html), each with its own interpreter | Users report libraries being indexed repeatedly ([thread](https://intellij-support.jetbrains.com/hc/en-us/community/posts/360002772379), summary only); open libraries on demand |
| Zed | [Projects side by side in one sidebar](https://zed.dev/docs/windows-and-projects.md) | [Preview tabs and folded single-child folders](https://raw.githubusercontent.com/zed-industries/zed/main/assets/settings/default.json) |
| Sourcegraph | On a server | [Navigation across repositories needs matching package names and versions](https://sourcegraph.com/docs/code-navigation/precise_code_navigation) |
| Sourcetrail | [A project file with source groups](https://raw.githubusercontent.com/CoatiSoftware/Sourcetrail/master/DOCUMENTATION.md) | One selection shared by the graph and the code, with back and forward |

## The app's base

### Measured prototypes

Each opened the same workspace and a 50,000-line Python file. Electron and Tauri ran the same web code. Two runs each. The Electron and Tauri columns were measured alternately in one session; GPUI was measured earlier, on a busier machine.

| | Electron 45.8.2 | Tauri 2 | GPUI 0.3 |
|---|---|---|---|
| First frame | 439, 526 ms | 466, 461 ms | 248, 334 ms |
| Open the large file | 29, 49 ms | 54, 51 ms | 17, 23 ms |
| Typical time between frames | 8.3 ms | 17 ms | 8.3 ms |
| Longest gap while scrolling fast | 75, 68 ms | 112, 112 ms | 17 ms |
| Memory at the end | 416, 391 MB | 275, 267 MB | about 190 MB |
| Size | about 260 MB | about 10 MB | 37.5 MB |

### What each rules out

- **GPUI** is the fastest, but its web build draws to one canvas, and its component kit describes the web mainly as a showcase, not validated for full applications ([docs](https://docs.rs/crate/gpui-pre-web/0.3.3)). Its plugin runtime calls itself a feasibility baseline. Sharing views between the desktop and a browser would rest on that.
- **Tauri** is small, but its web view drew at 60 frames per second here, half the display's rate. OpenCode moved from Tauri to Electron over web view rendering ([post](https://dev.to/brendonovich/moving-opencode-desktop-to-electron-4hip)).
- **Electron** costs the most disk and memory. The same web code runs in a browser unchanged.
- **Swift** can't share views with a browser.

Claude's desktop app, the reference for look and feel, is an Electron app (its installed copy, version 19.56994.1, contains Electron 45.8.2).

Electron stops drawing when its window is fully covered, but a window that was never shown does draw, about 61 frames in 500 ms, so tests and screenshots need no visible window.

## Views from other people

VS Code runs extension views in [isolated web views that exchange messages with the editor](https://code.visualstudio.com/api/extension-guides/webview). The same shape works in a desktop app and on a web page. This is the precedent for the later view interface.

## Focus, names as links and Markdown

Date: 2026-12-27. "The reference" is a desktop app whose calm look was the model here. Its logic and measures were read, and no code or stylesheet was taken over.

### Focus in the reference

- No element shows an outline for the focus. A ring is added back only for single controls, such as buttons, checkboxes and a row of settings, and only for the keyboard.
- The ring is a neutral gray, one step stronger than a normal border, 2 to 3 px wide, never the accent color. A text field gets a neutral border.
- The editor and the panes have no frame. The cursor shows the focus there, and the active pane's title is in the normal text color while others are muted.
- A hovered or active row has a faint neutral fill, about 7% of the text color. A button whose menu is open keeps its fill, and a menu closed after a mouse click shows no ring.
- Its gray has too little contrast for people who depend on the ring. The app takes a stronger one, at least 3:1.

### Names as links in Visual Studio Code 1.151.1

- The link shows when the pointer moves with Command held, and when Command is pressed while the pointer rests on a name.
- The declaration is asked for first, once for a name while the pointer stays on it; the next name cancels the request. Without an answer nothing changes. An answer after a change of the text, cursor or scroll position is dropped.
- The name is underlined, in the color of links, and the pointer is a hand. It ends with Command, with the pointer leaving, with the window's focus, and after the click.
- A click on the declaration itself lists its usages.

### Markdown in the reference

- Text 16 px with line height 1.5, in a centered column of at most 700 px with margins of 32 px; 1 rem between paragraphs, 2.5 times that above headings.
- Headings at 1.618, 1.462, 1.318, 1.188, 1.076 and 1 em, weight 700 for the first and 600 below.
- Quotes have a bar of 2 px at the left and no fill. Code has a faint fill and slightly smaller text, and long lines wrap. Tables have neutral borders of 1 px and a bold header. A finished task is a filled square. A callout is a tinted box with an icon and a title.
- `mdast-util-from-markdown`, with `mdast-util-gfm` and `micromark-extension-gfm`, gives a structure rather than HTML, so that the app draws it itself and nothing in a file runs.
