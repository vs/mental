# Desktop app, workspace and source code: plan

Status: approved by the user on 2026-12-24, built by autopilot, in a worktree
Spec: specification.md · Research: research.md

Build version one of the macOS app: link repositories, read their source, follow declarations and usages across them, and build each one's model. The contract, the store and the window come first. Every later task adds one capability through all three parts, so the app runs after each task.

Tasks 1 to 4 make a source reader. Tasks 5 to 7 add libraries and links. Tasks 8 to 12 add navigation and need all of the earlier ones. Tasks 13 and 14 add builds and need only tasks 1 to 5. Tasks 15 and 16 finish the keyboard and the package. Tasks 17 and 18, added on 2026-12-24, give the app its approved look and are built after Task 6 and before Task 7.

## Global constraints

- Code is under `app/`: `app/host/` imports nothing else in `app/`; `app/ui/` and `app/desktop/` import only `app/host/`. The interface never imports Electron or Node.
- Nothing is written to a linked repository, except by `mentalc` when the user presses Build model.
- No repository code runs: Git always gets `-c core.fsmonitor=false`; Cargo and `rust-analyzer` run only in a trusted repository, with `--locked`, build scripts and procedural macros off. Cargo also gets `--offline`.
- Every path is canonical (`fs.realpath`) when it enters the app.
- A place is `{ repository, path, line, column }`. Line and column count from 0, columns in UTF-16 units, as in the language servers and CodeMirror's text. The interface shows lines from 1.
- Time limits: 10 s for a jump, hover or search once its server is ready; 60 s for usages per repository; 120 s for a server to become ready; 5 s for the login shell's `PATH`. A server stops after 10 idle minutes.
- Size limits: above 2 MB no highlighting; above 20 MB a message. MB is 1,000,000 bytes.
- Messages from the page, servers, `mentalc` and stored files enter as `unknown` and are parsed by a zod schema.
- An error is `{ category, message }`, the category one of `validation`, `not-found`, `unavailable`, `check-failed`, `internal`; the message says what failed and how to fix it.
- `ty` is 0.0.105, the version `extract` is built with. The two change together.
- Colors, type, corners and icons come from `docs/alpha/design-language.md`, in light and dark.
- A tab holds a view, and only the source view knows about places. A control ships with the task that makes it work.
- Tests use no network. A wait has a time limit of at least 2 s, or waits on an event. Time limits in the code are parameters, so tests pass short ones.
- `mentalc`'s editable-install bug is fixed in its own pull request, which reaches `main` before this branch does.

## Review Focus

1. A linked repository's path has a space or an accented letter: jumps and usages work as anywhere else. Test: Task 9 (declaration-jumps), `jumps in a folder whose name needs escaping`.
2. A line has an emoji before the symbol: the jump starts and lands at the right column. Test: Task 9 (declaration-jumps), `counts columns after an emoji`.
3. A file changes on disk while its server has it open: the next jump lands at the new line. Test: Task 9 (declaration-jumps), `jumps to the new line after a change on disk`.
4. A repository and a folder inside it are both linked: each usage appears once, under the closest one. Test: Task 11 (usage-search), `lists a usage in overlapping folders once`.
5. The app is quit during a build or with servers running: no process is left, and the model is marked "may be incomplete" at the next start. Test: Task 14 (build-marks), `leaves no process and a mark after quitting`.

## Checkpoints

- After Task 2 (electron-shell): every later task adds to this contract and this security boundary.
- After Task 8 (language-servers): tasks 9 to 12 build on the server interface and the trust rule.
- After Task 12 (name-search): navigation is complete, before builds and packaging.

## Run needs

- config: the component `app` (path `app`, TypeScript, kind `frontend`, has an interface, stores data, run `pnpm start`; test levels unit, integration, end-to-end, contract; it calls `mentalc`), written through alpha's answers, which also adds its CI job and tools — all tasks — changes generated project files — instead: none — approved by the user on 2026-12-24
- config: the product requirement R10 (source-navigation): "A developer links repositories into a workspace and follows declarations and usages across them and into their libraries, without running their code or writing to them." Acceptance: "Given a repository that uses a linked one, when the user jumps from a use and goes back, then the linked repository's own file opens at the declaration, and back returns to the use." In `.claude/alpha/project.json` and `docs/alpha/specification.md` — Task 16 (packaged-app) — one requirement — instead: leave the app outside the product's requirements — approved by the user on 2026-12-24
- config: rows in the Exceptions table of `CONTRIBUTING.md` for tests over 1 s: those that start `ty`, `rust-analyzer` or Electron run always, and the one that builds `examples/report-jobs` with the real `mentalc` runs only under `RUN_SLOW_TESTS` — tasks 2, 6, 8, 9, 13, 14 — slower test runs — instead: run all of them only under `RUN_SLOW_TESTS`, so CI wouldn't check navigation — approved by the user on 2026-12-24
- dependency: `zod` 4.6.7 (contract schemas), `react` and `react-dom` 19.3.1 with their types, `@codemirror/state`, `view`, `language`, `search`, `lang-python`, `lang-rust` and `@lezer/highlight` (source view), `smol-toml` 1.9.1 (reads `uv.lock`), `vscode-jsonrpc` 10.0.2 (language server messages) — tasks 1 to 8 — shipped in the app — instead: none — approved by the user on 2026-12-24
- dependency: `lucide-react` 1.96.0 (the design language's icons in the app), in place of `@remixicon/react` and the two font packages, which go — Task 17 (app-look) — shipped in the app, with its ISC and MIT notices — instead: keep the packages it replaces — approved by the user on 2026-12-24
- dependency: for development, `electron` 45.8.2, `vite` 8.4.5, `@vitejs/plugin-react` 6.4.0, `playwright` 1.66.1, `@vitest/browser-playwright` 5.1.2, `fast-check` 5.0.1, `@electron/packager` 20.3.1 — tasks 1, 2, 4, 16 — not shipped, except Electron itself — instead: none — approved by the user on 2026-12-24
- install: an install script of our own that downloads pinned programs with their checksums into `app/node_modules/.cache/`: `ty` 0.0.105 (14 MB) and `rust-analyzer` 2026-12-21 (15 MB, for tests only) from their GitHub releases, Electron (121 MB) and Playwright's headless Chrome (108 MB) with their own installers — tasks 2, 4, 8 — about 260 MB once per machine, and per CI run — instead: none — approved by the user on 2026-12-24
- install: the Docker image `ubuntu:24.04` with Node, Electron for Linux and `xvfb` inside it, to try Electron under a virtual display before CI does — Task 2 (electron-shell) — about 300 MB, removed afterwards — instead: find out from the pull request's first CI run — approved by the user on 2026-12-24

## Task 1 (workspace-store): Remember linked folders

`feat(app): Remember workspaces and linked folders`

- Files: create `app/host/contract.ts`, `app/desktop/dispatch.ts`, `app/desktop/workspaces.ts`, `app/desktop/files/atomic.ts`, `app/tests/workspace.test.ts`, `app/tests/dispatch.test.ts`, `app/tests/support/fixture.ts`, and `app/package.json`, `app/tsconfig.json`, `app/knip.jsonc`, `app/.dependency-cruiser.cjs`, which the `app` run need makes first and this task then edits; change `docs/glossary.md`, `docs/alpha/dependencies.md`, `CHANGELOG.md`.
- Interfaces: produces `Handlers` (one function per request name), `requests` (request name to `{ params, result }` schemas), `events`, `Params<N>`, `Result<N>`, `Reply<T>` = `{ ok: true, value: T } | { ok: false, error: HostError }`, `Host` = `{ request<N>(name: N, params: Params<N>): Promise<Reply<Result<N>>>; on<E>(event: E, listener: (payload: Payload<E>) => void): () => void }`, `Repository` = `{ id, name, path, languages: ("python" | "rust")[], state: "present" | "missing", trusted: boolean }`, `dispatch(handlers: Handlers, name: string, params: unknown): Promise<Reply<unknown>>`, `WorkspaceStore`, whose `list()` gives `{ found, problems }`, `workspaceHandlers(store, pickFolder)`, `Failure`, `writeAtomically(path: string, text: string): Promise<void>`, `makeFixture(): Promise<Fixture>`.
- Steps:
  1. Set `jsx: "react-jsx"`, `allowImportingTsExtensions: true` and `lib: ["ES2024", "DOM", "DOM.Iterable"]` in `app/tsconfig.json` (verified: `tsc --noEmit` on the trial project). Add the import rules of Global constraints to `app/.dependency-cruiser.cjs`, one forbidden rule each. Prove each rule once by adding a breaking import, running the structure command, and removing it. Expected: the command names the rule and exits non-zero.
  2. Write `makeFixture` in `app/tests/support/fixture.ts`. It writes the spec's five repositories to a new temporary folder and returns their canonical paths. `svc-live`'s `.venv` holds a `.pth` file naming `shared/src`; `svc-copy`'s holds a copy of the package; both have `pyvenv.cfg`, `.dist-info` folders and a `uv.lock`, written as text, with no `uv` (verified: ty 0.0.105 resolved both forms of such a handmade environment). `svc-live` also has a library `alib` that depends on `blib`.
  3. Write `F1 remembers linked folders`: link two folders, open a second `WorkspaceStore` on the same data folder, and expect the same two in the same order and an unchanged listing (path, size, time) of both; rename one folder, expect `missing`; locate it, expect `present` with the same `id`. Run `pnpm vitest run tests/workspace.test.ts`. Expected: fails, no `WorkspaceStore`.
  4. Write tests for the failure paths: a workspace file that isn't JSON, has format 2 or misses a field gives a `validation` error naming its path, and its bytes stay the same after another workspace is saved; a failed rename leaves the old file; a folder reached through a symbolic link is stored canonical; the same folder linked twice is refused. Property: any workspace written is read back equal, and any JSON value read gives a workspace or a `validation` error, never an exception.
  5. Write `WorkspaceStore` in `app/desktop/workspaces.ts`: `list()`, `create(name)`, `link(workspace, folder)`, `unlink(repository)`, `locate(repository, folder)`. One file per workspace, `<data folder>/workspaces/<id>.json`: `{ format: 1, id, name, folders: [{ id, path, trusted }] }`. IDs are random UUIDs, so a moved folder keeps its own.
  6. Write tests for `dispatch`: an unknown name and parameters that don't fit give `validation` naming the request; a handler that throws gives `internal`; a result that doesn't fit its schema gives `internal`. Then write it, with the requests `workspace.list`, `workspace.create`, `workspace.link`, `workspace.unlink` and `workspace.locate`. `workspace.link` and `workspace.locate` take no path: the desktop part shows the folder picker, so the page can't name a folder.
  7. Add the spec's six words to `docs/glossary.md` and each new package to the dependency log.
  8. Run `pnpm vitest run`, `pnpm tsc --noEmit`, `pnpm biome lint --error-on-warnings .` and the structure command. Expected: all exit 0. Commit by the commit skill.

## Task 2 (electron-shell): Open the workspace in a window

`feat(app): Open workspaces in an Electron window`

- Files: create `app/desktop/main.ts`, `app/desktop/shell.ts`, `app/desktop/preload.ts`, `app/ui/index.html`, `app/ui/main.tsx`, `app/ui/app.tsx`, `app/ui/theme.css`, `app/ui/sidebar.tsx`, `app/vite.config.ts`, `app/vite.desktop.config.ts`, `app/vitest.config.ts`, `app/scripts/postinstall.ts`, `app/tests/shell.test.ts`, `app/tests/contract.test.ts`, `app/tests/electron.test.ts`, `app/tests/support/recorded-host.ts`, `app/tests/ui/sidebar.spec.tsx`; change `README.md`, `CONTRIBUTING.md`, `docs/alpha/dependencies.md`.
- Interfaces: consumes `Host`, `Reply`, `requests`, `dispatch`, `WorkspaceStore`, `makeFixture` from Task 1 (workspace-store); produces `startShell(electron: ElectronParts, handlers: Handlers): Promise<void>`, `App` (React component with a `host: Host` property), `recordedHost(answers): Host`, `launchApp(dataFolder: string): Promise<ElectronApplication>`, which ends the app when its test finishes.
- Steps:
  1. Spike, if its run need was approved: in the container, as a normal user, start Electron 45.8.2 with `xvfb-run`, first with the sandbox and then with `--no-sandbox`. Record which one opens a window (unverified). `xvfb` is on GitHub's Ubuntu 24.04 image (verified: runner-images' `Ubuntu2404-Readme.md`). Without the run need, write `launchApp` for `--no-sandbox` on Linux only, and let the first CI run settle it.
  2. Write `app/scripts/postinstall.ts`, which runs `install-electron` and `playwright install --only-shell chromium`, and make it the package's `postinstall` (verified: a root `postinstall` runs on a fresh `pnpm install --frozen-lockfile`, which is CI's setup command). It names the failed download and exits 1 when one fails.
  3. Write `app/vitest.config.ts` with two projects: `desktop` (`tests/*.test.ts`, Node) and `ui` (`tests/ui/**/*.spec.{ts,tsx}`, headless Chromium through Playwright), as in the trial (verified: both ran in one `vitest run --coverage`, and the one report held lines and branches of both).
  4. Write `F14 shows the workspace in a plain browser` in `app/tests/ui/sidebar.spec.tsx`: with a recorded host holding `shared` and a missing `svc-live`, expect both names in order, and Locate and Unlink on the missing one. Write `both hosts keep the contract` in `app/tests/contract.test.ts`: every request name is answered by both the desktop handlers and the recorded host, and each answer fits its schema.
  5. Write tests for `startShell` with stand-in Electron objects: the window has `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; a request to any address other than the app's own files is canceled; opening a window and leaving the page are refused; closing the last window quits.
  6. Write `startShell`, a `main.ts` that calls it with the store and the folder picker, and shows a start that failed in an error box, and a `preload.ts` that exposes `request` and `on` and nothing else. Import both files in `app/tests/shell.test.ts` with the `electron` module replaced, so they are covered. Build them with Vite: the page to `dist/ui`, the program to `dist/desktop/main.js`, and the preload script to `dist/desktop/preload.cjs`.
  7. Write the page: title bar, sidebar with the workspace's repositories, an empty center with "Link a folder", and `theme.css` with the design language's colors as variables for both schemes. `index.html` has a content security policy of `default-src 'self'`, plus `style-src 'self' 'unsafe-inline'`, which CodeMirror's styles need, and `img-src blob:`, for the images of a Markdown page.
  8. Write `starts and shows the linked folders` in `app/tests/electron.test.ts` with `launchApp`: expect the fixture's names in the window and `typeof process` to be `undefined` in the page (verified: Playwright 1.66.1 started Electron 45.8.2 on macOS and reported that).
  9. Add `start` (`vite build`, `vite build --config vite.desktop.config.ts`, `electron .`) to the package, the app to `README.md`, and the exception row for `app/tests/electron.test.ts`. Run the whole suite and `pnpm start`. Expected: tests pass and the window opens. Commit by the commit skill.

## Task 3 (file-access): List, read and follow files

`feat(app): List, read and follow repository files`

- Files: create `app/desktop/handlers.ts`, `app/tests/support/stand-in.ts`, `app/tests/support/until-told.ts`, `app/desktop/programs.ts`, `app/desktop/files/tree.ts`, `app/desktop/files/read.ts`, `app/desktop/files/watch.ts`, `app/desktop/access.ts`, `app/tests/programs.test.ts`, `app/tests/files.test.ts`; change `app/host/contract.ts`, `app/desktop/main.ts`.
- Interfaces: consumes `WorkspaceStore`, `dispatch`, `makeFixture` from Task 1 (workspace-store); produces `run(program: string, args: string[], options: { cwd: string, timeoutMs: number, env?: NodeJS.ProcessEnv }): Promise<RunResult>` with `RunResult` = `{ code: number, stdout: string, stderr: string }`, `userPath(): Promise<string>`, `listFiles(repository: Repository, limitMs?: number): Promise<string[]>`, `readSource(path: string): Promise<FileContent>`, `FileContent` = `{ kind: "text", text: string, highlight: boolean } | { kind: "too-large", bytes: number } | { kind: "not-text" } | { kind: "deleted" }`, `watchRepository(path: string, onChange: (paths: string[]) => void, onEnd: (failure: Failure) => void, checkMs?: number): () => void`, `Access` with `allow(root: string)` and `check(path: string): Promise<string>`.
- Steps:
  1. Write tests for `run`: output and exit code; a program that hangs is ended at its limit with every process it started, and gives `unavailable`; a missing program gives `unavailable` with its name. `run` starts each program in its own process group and ends the group.
  2. Write tests for `userPath` with stand-in shells: one that prints a `PATH`, one that prints other text around it, one that hangs (short limit) and one that fails. The last two give the inherited `PATH` plus `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin` and `~/.cargo/bin`. It asks the shell once per app run.
  3. Write tests for `listFiles`: ignored files and `.git` are left out, untracked files are in; a repository whose `core.fsmonitor` names a script doesn't run it (verified: `git -c core.fsmonitor=false ls-files --cached --others --exclude-standard -z` didn't, and the plain command did); a file deleted but still in Git's index is left out; outside Git, `.venv`, `target` and `node_modules` are left out.
  4. Write `F13 follows and limits files`: files of 1,999,999, 2,000,000 and 2,000,001 bytes, where only the last has `highlight: false`; 20,000,000 opens and 20,000,001 is `too-large`; a file with a zero byte or invalid UTF-8 is `not-text`; a missing one is `deleted`; lines added to an open file arrive as a `files.changed` event and the next read holds them. Its scroll position is tested in Task 4 (source-tabs).
  5. Write `watchRepository` on Node's recursive `fs.watch` (verified on macOS: new nested folders and a replaced file were all reported), gathering changes for 100 ms. Test that it reports a new nested file, a replaced file and a deletion, and nothing after it is closed. CI's run covers Linux (unverified).
  6. Write tests for `Access`: a path in a linked repository passes; `..`, a symbolic link that leaves the repository, a sibling folder whose name starts the same, and an unlinked repository give `validation`. Every request that names a file goes through it.
  7. Add the requests `files.list` and `files.read` and the events `files.changed`, where a folder stands for everything below it and \"\" for the whole repository, and `files.unwatched`. Run the suite. Expected: passes. Commit by the commit skill.

## Task 4 (source-tabs): Show source in tabs

`feat(app): Show source files in tabs`

- Files: create `app/ui/answers.ts`, `app/ui/open-files.ts`, `app/ui/lost-focus.ts`, `app/ui/state/one-at-a-time.ts`, `app/ui/state/text-change.ts`, `app/ui/state/tree.ts`, `app/ui/state/tabs.ts`, `app/ui/tree.tsx`, `app/ui/tabs.tsx`, `app/ui/source.tsx`, `app/ui/highlight.ts`, `app/tests/tabs.test.ts`, `app/tests/ui/tabs.spec.tsx`, `app/tests/ui/source.spec.tsx`; change `app/ui/app.tsx`, `app/ui/sidebar.tsx`, `docs/alpha/dependencies.md`.
- Interfaces: consumes `recordedHost`, `App` from Task 2 (electron-shell), `FileContent` from Task 3 (file-access); produces `Tab`, `TabsState`, `openTemporary(state: TabsState, file: OpenFile): TabsState`, `openLasting(state: TabsState, file: OpenFile): TabsState`, `closeTab(state: TabsState, id: string): TabsState`, `SourceView` (properties `content`, `place`, `onCursor`, `onScroll`).
- Steps:
  1. Write `F4 opens tabs`: click the first file, then the second, and expect one tab showing the second; double-click the first and click the second, and expect two. Run it. Expected: fails, no tree.
  2. Write unit tests for the three functions: a temporary tab is replaced by the next; opening a file that has a tab selects it; a lasting open of a temporary tab keeps it; closing the selected tab selects its neighbor, and closing the last leaves none.
  3. Write `F13 keeps the scroll position` in `app/tests/ui/source.spec.tsx`: scroll to line 200, add lines below the visible part, send `files.changed`, and expect the new text with line 200 still first; add lines above it, and expect the same text still in place. Add one test for each message: too large, not text, and deleted (the tab stays, marked).
  4. Write `SourceView` with CodeMirror 6, read-only, with line numbers, Python and Rust highlighting from the design language's colors, and find in file. A change is sent as the smallest replaced range, so the view keeps its place. A folder in the tree with one folder inside is shown joined.
  5. Run the suite. Expected: passes. Open this repository in the built app through Playwright, on a temporary data folder, and compare the window with the design language in light and dark. Commit by the commit skill.

## Task 5 (python-libraries): List Python libraries

`feat(app): List a Python repository's libraries`

- Files: create `app/desktop/libraries/python.ts`, `app/desktop/libraries/python-environment.ts`, `app/desktop/libraries/python-project.ts`, `app/desktop/libraries/reading.ts`, `app/ui/state/libraries.ts`, `app/desktop/libraries/index.ts`, `app/ui/libraries.tsx`, `app/tests/libraries.test.ts`, `app/tests/ui/libraries.spec.tsx`; change `app/host/contract.ts`, `app/desktop/main.ts`, `app/ui/sidebar.tsx`, `docs/alpha/dependencies.md`.
- Interfaces: consumes `Access`, `listFiles` from Task 3 (file-access), `makeFixture` from Task 1 (workspace-store); produces `Library` = `{ name, version, direct: boolean, standard: boolean, root: string, files: string[], localPath: string | null }`, `Libraries` = `{ found: Library[], problem: { message: string, command: string | null } | null }`, `librariesOf(repository: Repository): Promise<Libraries>`, `pythonProject(folder: string, reader: Reader): Promise<PythonProject>`, `pythonLibraryFile(repository: Repository, path: string): Promise<string | undefined>`.
- Steps:
  1. Write `F2 lists libraries`: for `svc-live`, `alib` is direct with its version and `blib` is under "Indirect"; without `.venv`, the files are still listed and the problem's command is `uv sync`.
  2. Write tests for the other rules: no `uv.lock` takes the direct ones from `pyproject.toml`, names compared as PyPI does (`A_b.c` equals `a-b-c`); a member of a uv workspace uses the root's `uv.lock` and `.venv`; an unreadable `uv.lock` is a problem naming it; an installed package that `uv.lock` doesn't have is indirect; the repository itself isn't listed. Property: any text as `uv.lock`, `METADATA` or `RECORD` gives libraries or a problem, never an exception.
  3. Write `pythonProject`, which finds the root and environment, and the Python half of `librariesOf`. A library's files are the ones its `RECORD` lists inside `site-packages` (verified: `celery-5.7.0.dist-info/RECORD` lists its scripts outside as `../../../bin/celery`). The standard library's root is the interpreter's `lib/python3.x`, from `home` in `pyvenv.cfg`.
  4. Let `files.read` open a library's files for a repository that has it, and no longer once the repository is unlinked, with a test of both. Library files open marked "read-only library code".
  5. Add the request `libraries.list` and the sidebar's sections: direct, "Indirect" (closed at first) and the standard library. Run the suite. Expected: passes. Commit by the commit skill.

## Task 6 (rust-trust): Trust Rust repositories

`feat(app): Ask before running Cargo in a repository`

- Files: create `app/desktop/libraries/rust.ts`, `app/desktop/trust.ts`, `app/ui/problem.tsx`, `app/tests/servers.test.ts`, `app/tests/ui/trust.spec.tsx`; change `app/host/contract.ts`, `app/desktop/workspaces.ts`, `app/desktop/libraries/index.ts`, `app/ui/sidebar.tsx`, `app/tests/libraries.test.ts`, `CONTRIBUTING.md`.
- Interfaces: consumes `run`, `userPath` from Task 3 (file-access), `WorkspaceStore` from Task 1 (workspace-store), `Libraries`, `librariesOf` from Task 5 (python-libraries); produces `runTrusted(repository: Repository, program: string, args: string[], timeoutMs: number): Promise<RunResult>`, `cargoMetadata(repository: Repository): Promise<CargoMetadata>`, `Problem` (React component: a message, its command to copy, and an optional button).
- Steps:
  1. Write the first part of `F15 runs no repository code`: a Rust repository whose `.cargo/config.toml` names its own script as `rustc` is linked and its files are listed and read; the script hasn't run (it would write a marker file outside the repository), and the libraries' problem offers trust. After trust, the same script does run, which proves that the test can fail (verified: Cargo ran such a script).
  2. Write the lockfile part: a trusted repository without `Cargo.lock` gets a problem with the command `cargo generate-lockfile`, and no file is created (verified: `cargo metadata --locked --offline` exits 101 there). A lockfile whose packages aren't downloaded gives `cargo fetch`; make it with a registry package and an empty `CARGO_HOME`, and record Cargo's message (unverified).
  3. Write `runTrusted`, the only function that starts a program that reads a Rust repository's configuration. It gives `check-failed` when the repository isn't trusted. Add the request `workspace.trust`, stored in the workspace file. Locating a repository at another folder clears its trust.
  4. Write `cargoMetadata` with a schema of `packages` (`id`, `name`, `version`, `source`, `manifest_path`), `workspace_members`, `workspace_root` and `resolve.nodes` (`id`, `deps`) (verified: `cargo metadata --format-version 1` on this repository). Direct libraries are the dependencies of the workspace's members; `source: null` is a local path. The standard library is under `lib/rustlib/src/rust/library` of `rustc --print sysroot`; without it, say `rustup component add rust-src`.
  5. Add `F2 lists Rust libraries` for `tool` and a property test that any JSON as Cargo's output gives metadata or an error. Add the exception row for tests that start Cargo. Run the suite. Expected: passes. Commit by the commit skill.

## Task 17 (app-look): Give the app its look

`feat(app): Give the window its approved look`

Built after Task 6 (rust-trust) and before Task 7 (repository-links).

- Files: create `app/tests/ui/look.spec.tsx`; change `app/ui/app.tsx`, `app/ui/sidebar.tsx`, `app/ui/tabs.tsx`, `app/ui/tree.tsx`, `app/ui/libraries.tsx`, `app/ui/source.tsx`, `app/ui/problem.tsx`, `app/ui/highlight.ts`, `app/ui/theme.css`, `app/desktop/shell.ts`, `app/scripts/electron-bundle.ts`, `app/package.json`, `app/knip.jsonc`, `CONTRIBUTING.md`, `docs/alpha/dependencies.md`; test `app/tests/electron-bundle.test.ts`, `app/tests/shell.test.ts`, `app/tests/electron.test.ts`.
- Interfaces: consumes `App` from Task 2 (electron-shell), `SourceView`, `openTemporary` from Task 4 (source-tabs); produces the window's regions (top row, sidebar, tabs, page) and a tab whose content is a view: only the source view knows about places.
- Steps:
  1. Write `app/tests/ui/look.spec.tsx`: the top row is 40 px high and drags the window except on its controls; the sidebar collapses and comes back, by pointer and keyboard; tree rows are 25 px high and 27 px apart; the open tab has the page's color; interface and code use the system's fonts at 13 px; both themes pass the contrast checks; nothing moves under reduced motion. Run it. Expected: fails.
  2. Replace `@remixicon/react` by `lucide-react` 1.96.0, imported by name, and remove both font packages everywhere they are named. Test that the built page holds only the icons used.
  3. Build the layout with the design language's values in `theme.css`. The window has no title bar; its own buttons sit in the top row, on macOS only. A tab's header shows the file's path. Creating, linking, locating and unlinking keep their place until Task 18 (manage-workspaces) moves them.
  4. Leave out each control that does nothing yet. The task that makes it work adds it: the strip and its search in Task 12 (name-search), back and forward in Task 10 (jump-history), the status piece in Task 8 (language-servers).
  5. Draw the app icon from `docs/images/icon.svg` with its own margin, so the script adds none. Expected: clean at 32 and 16 px.
  6. Run the suite. Expected: passes. Commit by the commit skill.

## Task 18 (manage-workspaces): Manage workspaces in their own window

`feat(app): Manage workspaces in a window of their own`

Built after Task 17 (app-look) and before Task 7 (repository-links).

- Files: create `app/ui/manage.html`, `app/ui/manage-main.tsx`, `app/ui/manage.tsx`, `app/ui/switcher.tsx`, `app/desktop/last-workspace.ts`, `app/desktop/windows.ts`, `app/desktop/files/json.ts`, `app/ui/workspaces.tsx`, `app/ui/icon-button.tsx`, `app/ui/page.tsx`, `app/tests/ui/manage.spec.tsx`, `app/tests/launch.test.ts`; change `app/desktop/failure.ts`, `app/ui/answers.ts`, `app/ui/lost-focus.ts`, `app/ui/open-files.ts`, `app/ui/main.tsx`, `app/host/contract.ts`, `app/desktop/workspaces.ts`, `app/desktop/handlers.ts`, `app/desktop/main.ts`, `app/desktop/shell.ts`, `app/ui/app.tsx`, `app/ui/sidebar.tsx`, `app/ui/theme.css`, `app/vite.config.ts`; test `app/tests/workspace.test.ts`, `app/tests/shell.test.ts`, `app/tests/contract.test.ts`, `app/tests/electron.test.ts`, `app/tests/ui/sidebar.spec.tsx`.
- Interfaces: consumes `WorkspaceStore`, `writeAtomically` from Task 1 (workspace-store), the window's regions from Task 17 (app-look); produces `rename(workspace, name)` and `remove(workspace)` on `WorkspaceStore`, the requests `workspace.rename`, `workspace.remove`, `workspace.open`, `workspace.switch` and `workspace.manage`, and the event `workspace.changed`, sent to every open window.
- Steps:
  1. Write `F16 manages workspaces` and `F17 opens the last workspace`. Run them. Expected: both fail.
  2. Write tests for the failures: a rename or remove whose write fails changes nothing and says so; a record of the last workspace that is unreadable, or names one that is gone, opens Manage Workspaces, the first with its message; a workspace removed while it is open closes its tabs and opens Manage Workspaces; Manage Workspaces asked for twice gives one window; a request from any page but the app's two is refused.
  3. Write `rename` and `remove` in the store. Removing deletes only the app's record, after a confirmation in the window.
  4. Write the second window with the first one's isolation, and the event to all windows. With `--windowless`, as in the tests on macOS, it is never shown, as the first isn't.
  5. Write the page, the switcher and the mark on a missing folder, which opens Manage Workspaces at that folder. Remove creating, linking, locating and unlinking from the main window.
  6. Run the suite. Expected: passes. Commit by the commit skill.

## Task 7 (repository-links): Link repositories

`feat(app): Show links between repositories`

- Files: create `app/desktop/links.ts`, `app/tests/links.test.ts`, `app/tests/ui/links.spec.tsx`; change `app/host/contract.ts`, `app/desktop/main.ts`, `app/ui/sidebar.tsx`.
- Interfaces: consumes `Library`, `librariesOf` from Task 5 (python-libraries), `cargoMetadata` from Task 6 (rust-trust); produces `Link` = `{ from: string, to: string, by: "path" | "name" }`, `findLinks(repositories: RepositoryFacts[]): Link[]`, `dependentsOf(links: Link[], repository: string): string[]`, `closestRepository(path: string, repositories: Repository[]): Repository | null`.
- Steps:
  1. Write `F3 derives links`: `svc-live` to `shared` and `tool` to `base` by path, `svc-copy` to `shared` by name; with `shared` unlinked, only `tool` to `base` is left.
  2. Write unit tests: a path inside a linked repository links to the closest one; a path wins over a name; a Python and a Rust package with the same name don't link; a repository never links to itself; a cycle of links ends, and `dependentsOf` gives each repository once, the nearest first.
  3. Write the three functions, pure, over facts gathered in `main.ts`. Links are derived again when a repository is linked, unlinked or trusted, or when its `pyproject.toml`, `uv.lock`, `Cargo.toml`, `Cargo.lock` or `.venv` changes; test one of those.
  4. Show a repository's links under it in the sidebar's tree, with "linked by name" on the second kind. Run the suite. Expected: passes. Commit by the commit skill.

## Task 8 (language-servers): Run language servers

`feat(app): Run ty and rust-analyzer when needed`

- Files: create `app/desktop/servers/connection.ts`, `app/desktop/servers/server.ts`, `app/desktop/servers/pool.ts`, `app/desktop/servers/messages.ts`, `app/desktop/settings.ts`, `app/scripts/tools.json`, `app/tests/messages.test.ts`, `app/tests/support/stand-in-server.ts`, `app/tests/ui/servers.spec.tsx`; change `app/scripts/postinstall.ts`, `app/host/contract.ts`, `app/desktop/main.ts`, `app/ui/problem.tsx`, `CONTRIBUTING.md`, `docs/alpha/dependencies.md`; test `app/tests/servers.test.ts`.
- Interfaces: consumes `runTrusted`, `cargoMetadata`, `Problem` from Task 6 (rust-trust), `userPath` from Task 3 (file-access); produces `ServerPool` with `ask<T>(repository: Repository, language: Language, question: Question<T>): Promise<Reply<T>>`, `restart(repository: Repository, language: Language): Promise<void>`, `stopAll(): Promise<void>`, the event `servers.changed` with `ServerState` = `"stopped" | "loading" | "ready" | "failed"`.
- Steps:
  1. Add `ty` and `rust-analyzer` to `app/scripts/postinstall.ts`, with their addresses, sizes and SHA-256 sums for macOS arm64 and Linux x86-64 in `app/scripts/tools.json` (verified: the digests in both GitHub releases). Test that a file with another sum is refused and leaves nothing behind.
  2. Spike: in this repository's TypeScript setup, start `ty server` through `vscode-jsonrpc/node` 10.0.2 and print the `initialize` answer. Record the import form that type-checks (unverified; the package exports `./node`).
  3. Write `F12 survives servers` with a stand-in server: exits once, then the next question is answered by a new process; exits twice, then the state is `failed` with its last error lines and `restart` works; files still open in between. A `rust-analyzer` that exits 1 on `--version` gives `unavailable` with `rustup component add rust-analyzer` and a button to pick another program; the pick is stored in `settings.json` in the data folder.
  4. Write tests for time, with short limits: not ready in time, a question with no answer, and an idle stop that a new question undoes. A question that arrives while the server loads waits for it. An open tab keeps a server running.
  5. Write the rest of `F15 runs no repository code` with the real `rust-analyzer`: a trusted repository with a build script that writes a marker is opened and asked for a symbol; there is no marker, and every file's path, size and time are the same. Without `Cargo.lock`, `rust-analyzer` isn't started.
  6. Write `ServerPool`. Each server runs in its own process group, in the repository's root, or the uv workspace's root for a member. `rust-analyzer` starts by the trust rule of `requireTrust` and `whileTrusted`, after `cargoMetadata` succeeds, with `CARGO_NET_OFFLINE=true` in its environment and `checkOnSave: false`, `cargo.buildScripts.enable: false`, `cargo.extraArgs: ["--locked"]`, `procMacro.enable: false` and `cachePriming.enable: true`, so that ready means the libraries are read, and is ready at `experimental/serverStatus` with `quiescent: true` (verified: all of these on 0.3.3162). `ty` is ready after `initialize`.
  7. Write schemas in `messages.ts` for the answers used so far, with a property test: any JSON gives a value or an error naming the method. Show the state in the status piece at the bottom right, which this task adds, and failures with `Problem`. Add the exception row for tests that start servers.
  8. Run the suite. Expected: passes, and `pgrep -f node_modules/.cache` prints nothing afterwards. Commit by the commit skill.

## Task 9 (declaration-jumps): Jump to declarations

`feat(app): Jump to declarations across repositories`

- Files: create `app/desktop/navigation/declaration.ts`, `app/desktop/navigation/symbols.ts`, `app/desktop/navigation/copies.ts`, `app/desktop/navigation/places.ts`, `app/desktop/servers/documents.ts`, `app/desktop/servers/changes.ts`, `app/desktop/readable.ts`, `app/tests/navigation.test.ts`, `app/tests/symbols.test.ts`; change `app/host/contract.ts`, `app/desktop/servers/messages.ts`, `app/desktop/servers/pool.ts`, `app/desktop/main.ts`, `CONTRIBUTING.md`.
- Interfaces: consumes `ServerPool` from Task 8 (language-servers), `Link`, `closestRepository` from Task 7 (repository-links), `Library` from Task 5 (python-libraries); produces `Place`, `Found` = `{ place: Place, matchedByName: boolean, installedCopy: Place | null, problem: string | null }`, `declarationsAt(app, place: Place): Promise<Found[]>`, `namePath(symbols: DocumentSymbol[], position: Position): string[] | null`, `findByNamePath(symbols: DocumentSymbol[], path: string[]): Position | null`, `originalsOf(file: OpenedFile, surroundings: Surroundings)`, `ServerPool.converse(repository, language, talk)` in place of `ask`, `Documents` with `open(document)`, which returns its close.
- Steps:
  1. Write `F5 jumps to declarations` with the real servers: from `Client()` in `svc-live`, to `shared/src/shared/client.py` at the class with `matchedByName: false`; from `svc-copy`, to the same place with `matchedByName: true` and the copy as `installedCopy`; from a use of `alib`'s class, to the library's file; from `tool`, to `base`; a name with no answer gives an empty list.
  2. Write the three Review Focus tests: `jumps in a folder whose name needs escaping` (a fixture under `Mes dépôts`), `counts columns after an emoji`, and `jumps to the new line after a change on disk`.
  3. Write tests for matching by name: a method inside a class; a class that is missing in the linked repository opens the copy; a module in `src/` and one at the root. Property: for any tree of symbols, `findByNamePath(tree, namePath(tree, p))` gives the first symbol with the same path as the one at `p`.
  4. Write `symbols.ts`, pure, and `sameModule`: the copy's path inside `site-packages`, looked for under the linked repository's `src/` and then its root. Then `declarationsAt`, which sends `textDocument/definition` to the server of `place.repository`, so a library file is answered by the repository it was opened from. Several answers stay in the server's order.
  5. Write `Documents`: it opens a file in a server at the first question and sends its new text after a change on disk.
  6. Add the request `navigation.declaration` and the exception row for `app/tests/navigation.test.ts`. Run the suite. Expected: passes. Commit by the commit skill.

## Task 10 (jump-history): Move back and forward

`feat(app): Jump from the source and go back`

- Files: create `app/ui/state/history.ts`, `app/ui/choices.tsx`, `app/ui/hover.ts`, `app/desktop/navigation/hover.ts`, `app/tests/history.test.ts`, `app/tests/ui/history.spec.tsx`, `app/tests/ui/hover.spec.tsx`; change `app/ui/app.tsx`, `app/ui/source.tsx`, `app/ui/tabs.tsx`, `app/host/contract.ts`, `app/desktop/servers/messages.ts`, `app/desktop/main.ts`; test `app/tests/navigation.test.ts`.
- Interfaces: consumes `Found`, `Place`, `Documents` from Task 9 (declaration-jumps), `SourceView`, `openTemporary` from Task 4 (source-tabs); produces `History`, `visit(history: History, from: Spot, to: Spot): History`, `back(history: History): History`, `forward(history: History): History`, `Spot` = `{ place: Place, scrollTop: number }`, `jumps.goTo(found)`, `goBack` and `goForward` in `app/ui/jumps.ts`.
- Steps:
  1. Write `F7 goes back and forward`: jump A to B to C, go back twice and forward once, and expect B at the same line and scroll position; jump to D, and expect Forward to be disabled. Run it. Expected: fails, no history.
  2. Write unit tests for the three functions: back at the start and forward at the end change nothing; a jump to the current place adds nothing; the history keeps the last 200 places, tested at 199, 200 and 201.
  3. Write the jump: ⌘-click and F12 on a name. One answer opens it; several show a list; none shows "No declaration found for `<name>`" and stays in place. A place matched by name says so in the tab, with a button that opens the installed copy. The tab's header gets the back and forward buttons. While a server loads, the status piece says so, and a second jump replaces the first.
  4. Write `F8 shows the signature on hover` in `app/tests/navigation.test.ts` for `Client`, and a page test that the hover appears after 300 ms and closes on Escape. The answer is shown as text, never as HTML (verified: ty answers `plaintext` when the client doesn't ask for Markdown).
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task 11 (usage-search): Find usages

`feat(app): Find usages across repositories`

- Files: create `app/desktop/navigation/usages.ts`, `app/ui/usages.tsx`, `app/ui/state/usages.ts`, `app/tests/usages.test.ts`, `app/tests/ui/usages.spec.tsx`; change `app/host/contract.ts`, `app/desktop/servers/messages.ts`, `app/desktop/main.ts`, `app/ui/app.tsx`; test `app/tests/navigation.test.ts`.
- Interfaces: consumes the functions of `declared.ts`, `copies.ts` and `places.ts` from Task 9 (declaration-jumps), `dependentsOf`, `closestRepository` from Task 7 (repository-links), `ServerPool` from Task 8 (language-servers); produces `planUsages(declared: Place, facts: WorkspaceFacts): UsageQuestion[]`, `mergeUsages(found: Usage[]): UsageGroup[]`, `Usage` = `{ place: Place, line: string, matchedByName: boolean }`, the events `usages.found` and `usages.finished`.
- Steps:
  1. Write `F6 finds usages` with no server running: the exact places in `shared`, `svc-live` and `svc-copy`, grouped by repository and file, each once, `svc-copy`'s marked, and none under its `.venv` (verified: asked at the copy, ty returned the copy's own places too, which must be dropped). With `svc-live`'s server replaced by one that exits, the others are listed and `usages.finished` names `svc-live`.
  2. Write unit tests for `planUsages`: the declaring repository first, then its dependents, direct and indirect; a dependent whose `site-packages` holds the module is asked at the copy, any other at the declaring file; a library's symbol is asked of every repository that has the library, matched by name where the version differs. Write `lists a usage in overlapping folders once` for `mergeUsages`. When one place is found both directly and by name, the direct one is kept.
  3. Write a test with a short limit in which one repository never answers: the others' results arrive before it ends, and it is named as unfinished. A new search cancels the last one and drops its late results.
  4. Write the functions and the right panel, opened by ⇧F12: groups by repository and file, the line's text with the name marked, "matched by name", the repositories still searching, and the note "Usages inside libraries aren't searched". 2,518 results stay smooth, since only the visible rows are drawn; test that fewer than 200 rows are in the page.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task 12 (name-search): Search files and symbols

`feat(app): Search files and symbols by name`

- Files: create `app/desktop/navigation/search.ts`, `app/ui/picker.tsx`, `app/tests/search.test.ts`, `app/tests/ui/search.spec.tsx`; and `app/desktop/navigation/{searching,file-names,symbol-names,name-searches}.ts`, `app/ui/name-search.tsx`; change `app/host/contract.ts`, `app/desktop/servers/{messages,launch,pool}.ts`, `app/desktop/{handlers,windows}.ts`, `app/ui/app.tsx`; test `app/tests/navigation.test.ts`.
- Interfaces: consumes `ServerPool` from Task 8 (language-servers), `listFiles` from Task 3 (file-access), `closestRepository` from Task 7 (repository-links), `goTo` from Task 10 (jump-history); produces `rankFiles(query: string, files: FileName[]): { best: FileName[]; count: number }`, `Picker` (React component: a query field over a list, properties `label`, `placeholder`, `query`, `onQuery`, `found` (`{query, items}`), `isBusy`, `status`, `onChoose`, `onClose`, `focusAfterwards`, `children`).
- Steps:
  1. Write `F8 searches by name` with no file open: `Client` in symbol search lists `shared`'s class with its repository, once; `client.py` in file search lists the file.
  2. Write unit tests for `rankFiles`: letters in order, ignoring case; a match in the file's name before one in its folders; then the shorter path; then by path. Test it on 100,000 names within 200 ms, on a worst case where every name matches.
  3. Write symbol search: each repository's own server gets `workspace/symbol`; results outside that repository are dropped; results show as they arrive, with the repositories still loading named. An empty query asks nothing. An untrusted Rust repository is named with its trust button.
  4. Write `Picker`, with ⌘P for files and ⌘T for symbols, and the strip of icons at the left, with a button for each. Run the suite. Expected: passes. Commit by the commit skill.

## Task 13 (model-builds): Build a model

`feat(app): Build a repository's model`

- Files: create `app/desktop/builds/build.ts`, `app/desktop/builds/diagnostics.ts`, `app/ui/build.tsx`, `app/ui/problems.tsx`, `app/tests/build.test.ts`, `app/tests/diagnostics.test.ts`, `app/tests/support/stand-in-mentalc.ts`, `app/tests/ui/build.spec.tsx`, `app/tests/data/report-jobs.jsonl`; and `app/ui/{side-panel,row-list}.tsx`, `app/ui/state/after-key.ts`; change `app/host/contract.ts`, `app/desktop/{handlers,windows,programs,tools,workspaces}.ts`, `app/desktop/files/{tree,watch}.ts`, `app/ui/{app,sidebar,usages}.tsx`, `app/ui/jumps.ts`, `CONTRIBUTING.md`.
- Interfaces: consumes `run`, `userPath` from Task 3 (file-access), `pythonProject` from Task 5 (python-libraries), `goTo` from Task 10 (jump-history); produces `Builds` with `start(repository: Repository): Promise<Reply<void>>`, `BuildEnd` = `{ kind: "finished", code: 0 | 1, problems: BuildProblem[], hasModel: boolean, whyUnplaced: string | null } | { kind: "failed", message: string, command: string | null }`, to which Task 14 (build-marks) adds `{ kind: "canceled" }`, `BuildProblem` = `{ code: string, message: string, place: Place | null }`, the event `build.changed`.
- Steps:
  1. Record `mentalc build --json` on `examples/report-jobs` into `app/tests/data/report-jobs.jsonl` with its real output (verified: exit 0 and five lines, of which `state-stranded` has neither a place nor an anchor).
  2. Write `F10 builds a model` with a stand-in `mentalc` that prints that recording: five problems in the same order, four with a place and one without; the state is running until it ends; exit 2 gives its message from stderr; exit 1 with no records in `.mental/model/` gives `hasModel: false` and "no model"; a Rust repository has no button. A second start while one runs is refused. A missing `mentalc` or `claude` is named with how to install it.
  3. Write `F10 builds report-jobs with the real mentalc`, under `RUN_SLOW_TESTS`: a copy of the example, built once with `--llm replay=answers.jsonl` and then by the app with no `claude` on `PATH`; expect the same five problems (verified: the second build succeeds from the cache). Add its exception row.
  4. Write tests for `diagnostics.ts`: the diagnostic's own `at` wins over its record's anchor in `.mental/anchors.jsonl`; `mentalc`'s lines count from 1 and a place's from 0; a path that leaves the repository gives no place. Property: any output gives problems or an error naming the line.
  5. Write `Builds`, which runs `mentalc build --json` in the repository's folder, a Build model button in the strip and on the repository, and the right panel: the running time, then the problems, headed "Errors in the project" for exit 1. During development `mentalc` is the workspace's own `target/debug/mentalc`; the message for a missing one names `cargo build -p mental-mentalc`.
  6. Run the suite, then once with `RUN_SLOW_TESTS=1`. Expected: both pass. Commit by the commit skill.

## Task 14 (build-marks): Cancel builds and mark models

`feat(app): Cancel builds and mark old models`

- Files: create `app/desktop/builds/inputs.ts`, `app/desktop/builds/record.ts`, `app/desktop/builds/marks.ts`, `app/desktop/builds/model.ts`, `app/desktop/builds/model-files.ts`, `app/desktop/libraries/home.ts`, `app/ui/models.tsx`, `app/ui/refusal.ts`, `app/tests/inputs.test.ts`, `app/tests/model-marks.test.ts`, `app/tests/located-model.test.ts`, `app/tests/notices/model-marks.test.ts`, `app/tests/ui/models.spec.tsx`; change `app/desktop/builds/build.ts`, `app/host/contract.ts`, `app/desktop/shell.ts`, `app/desktop/main.ts`, `app/ui/build.tsx`, `CONTRIBUTING.md`; test `app/tests/build.test.ts`, `app/tests/ui/build.spec.tsx`.
- Interfaces: consumes `Builds`, `BuildEnd` from Task 13 (model-builds), `watchRepository` from Task 3 (file-access), `writeAtomically` from Task 1 (workspace-store), `ServerPool` from Task 8 (language-servers); produces `cancel({ path }): Promise<void>` and `carryRecord(repository, from, to)` on `Builds`, `carry(from, to, ready)` on `BuildRecords`, `inputsOf(folder: string, signal: AbortSignal): Promise<{ inputs: Inputs | null; folders: string[] }>`, `canChangeInputs(path: string, folders: string[]): boolean`, `modelState(record: BuildRecord | null, inputs: Inputs, model: ModelFiles): ModelState`, `ModelState` = `"none" | "current" | "out-of-date" | "may-be-incomplete" | "built-outside"`, to which the contract's `Model` adds `"unreadable"`.
- Steps:
  1. Write `F11 cancels and marks`: a stand-in `mentalc` that starts a child which ignores the first signal; after cancel, both have ended within the limit and the end is `canceled`. After a finished build, each of these alone gives `out-of-date` and starts nothing: a Python file changed, added or deleted; `uv.lock` changed; a package installed.
  2. Write unit tests for `modelState`, one for each row: no records in `.mental/model/`; the inputs equal; the inputs differ; the record says canceled, failed or still running; model files newer than the record's end, or no record at all, which give `built-outside` with the model's date. "May be incomplete" wins over "out of date".
  3. Write `leaves no process and a mark after quitting`: quit during a build with a server running; no process of either group is left, and a new start gives `may-be-incomplete`.
  4. Write the record, `<data folder>/builds/<sha256 of the path>.json`: `{ format: 1, startedAt, endedAt, outcome, inputs }`, written as `running` when the build starts, so a crash of the app leaves a mark too. Inputs are those the specification lists, with the workspace root's files for a member. An unreadable record counts as none.
  5. Make quitting wait, in `will-quit` through `app/desktop/quit.ts`, for `stopAll` and the builds' cancel, with a 5 s limit and then a kill: the process ends in the `quit` listener, so nothing can wait there. Show the mark beside the Build button and the model's state in the status piece. Add the exception row for the test that starts a server. Run the suite. Expected: passes. Commit by the commit skill.

## Task 15 (command-palette): Work by keyboard

`feat(app): Run every action from the keyboard`

- Files: create `app/ui/commands.ts`, `app/ui/palette.tsx`, `app/tests/commands.test.ts`, `app/tests/ui/keyboard.spec.tsx`; change `app/ui/app.tsx`, `app/ui/sidebar.tsx`, `app/ui/tree.tsx`, `app/ui/tabs.tsx`, `app/ui/usages.tsx`, `app/ui/problems.tsx`, `app/ui/build.tsx`, `app/ui/manage.tsx`, `app/ui/switcher.tsx`, `app/desktop/windows.ts`, `app/desktop/handlers.ts`, `app/host/contract.ts`; also create `app/desktop/menu.ts`, `app/ui/use-commands.ts`, `app/ui/command-button.tsx`.
- Interfaces: consumes `Picker` from Task 12 (name-search), `goTo` from Task 10 (jump-history), `App` from Task 2 (electron-shell); produces `Command` = `{ id: string, title: string, keys: string | null, isEnabled: boolean, run(): void }`, `mainCommands(state: MainState): Command[]`, `manageCommands(state: ManageState): Command[]`.
- Steps:
  1. Write `F9 works by keyboard`: with key presses only, open Manage Workspaces, link a folder there, switch the workspace, open a file, jump, ask for usages, go back and build a model; each succeeds. The palette (⇧⌘P) lists each with its shortcut, and has a button in the strip.
  2. Write unit tests: no two commands share a shortcut, and every button's action is a command's `run`, so none is missing from the palette.
  3. Move every action into `commands`; buttons, shortcuts and the application menu all use it. Back is ⌃- and Forward ⌃⇧-.
  4. Make the tree, tabs, lists and panels follow the WAI-ARIA patterns for their roles: arrow keys move, Enter opens, Escape closes and returns the focus. Test that the focus is always visible and that each control has a name.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task 16 (packaged-app): Package the app

`feat(app): Package the macOS app`

- Files: create `app/scripts/package.ts`, `app/scripts/mac-package.ts`, `app/scripts/notices.ts`, `app/tests/mac-package.test.ts`, `app/tests/notices.test.ts`, `app/tests/package.test.ts`; move `app/scripts/tools.json` to `app/desktop/tools.json`; change `app/package.json`, `app/desktop/tools.ts`, `app/desktop/handlers.ts`, `app/desktop/trust.ts`, `app/desktop/programs.ts`, `app/desktop/files/watch.ts`, `app/desktop/quit.ts`, `app/tests/tools.test.ts`, `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `docs/alpha/dependencies.md`, `docs/alpha/specification.md`, `.claude/alpha/project.json`; test `app/tests/electron.test.ts`.
- Interfaces: consumes `launchApp` from Task 2 (electron-shell), `declarationsAt` from Task 9 (declaration-jumps); produces `toolPath(name: "ty" | "mentalc"): string`.
- Steps:
  1. Write `R10 follows source across repositories` in `app/tests/electron.test.ts`: start Electron on the fixture, open `svc-live`'s file, jump from `Client`, and expect `shared`'s own file at the class; go back, and expect the use. Fill in R10's Test cell through alpha's answers, as step 7 of the Feature playbook says.
  2. Write a test that `ty`'s version in `app/desktop/tools.json` is the one the comment above the ruff packages in `Cargo.toml` names, so the two can't drift.
  3. Write `toolPath`: inside the package, the app's resources; in development, the downloaded `ty` and `target/debug/mentalc`. Test both.
  4. Write `app/scripts/package.ts` with `@electron/packager`: build `mentalc` in release mode, bundle it, `ty`, the page and `docs/images/icon.svg` as the icon, and sign for this machine only. Name it Mental, with the identifier `dev.mentalvm.mental`, and ship the notices of `lucide-react`. Make the `.icns` as `app/scripts/electron-bundle.ts` does, with macOS's own `sips` and `iconutil` (verified: `sips -s format png -z 1024 1024` read the SVG and wrote a 1024-pixel PNG; both tools are in `/usr/bin`).
  5. Run `pnpm package` and open the app from the Dock. By hand, in light and dark: link this repository and `examples/report-jobs` in Manage Workspaces, trust the first, jump, find usages, build, cancel, quit. Expected: each works, and `ps` shows no process left. If macOS puts its own tile behind the icon, record it as a question with a picture. Record what happened, with the time to the first window, in the build's ledger.
  6. Update the README's quick start, the changelog and CONTRIBUTING.md's artifacts. Run `mise run check`. Expected: exit 0. Commit by the commit skill.

## Rework 1

From the user's answers of 2026-12-27 to Q188 (watches in a process of their own) and Q36 (the app starts where it was left). Later answers of that day are built by R5 (Q143, a menu on a name) R6 (Q186 and Q187, licenses and paths in the package), R7 (Q17 and Q189, adding folders), R8 (Q94, short paths), R9 (Q157, builds without a time limit), R10 (Q100, Q101, Q130, Q132 and Q195, connections by path only), R11 (Q24, names that aren't UTF-8), R12 (Q112, a stuck save), R13 (Q56, members only), R14 (Q191, problems that stay closed), R15 (Q54, large environments), R16 (Q71, tokens), R17 (Q98, links to click), R18 (Q190, short names), R19 (Q176, initials), R20 (Q137, every file in the history), R21 (Q170, a late Cancel), R22 (Q93, used names), R23 (Q50, adding a library's folder) and R24 (Q180, keys on every layout); Q124 changed only the design language. Three requests of that day are built by R25 (Q196, quiet focus), R26 (Q197, names as links) and R27 to R29 (Q198 and Q199, Markdown), and two more by R30 (Q200, closing a tab) and R31 (Q201, sideways scroll). They are built in the order R1, R7, R25, R8, R9, R21, R22, R13, R14, R19, R24, R10, R11, R15, R16, R17, R18, R30, R31, R23, R20, R5, R26, R12, R2, R3, R4, R27, R28, R29, R6, so that later code uses the new words and R2 finds the quit path finished. Task R1 stands alone; R3 uses R2's file format and quit path, and R4 fills in the rest of R3's state. The Global constraints hold. No new dependency but the three of R27, which the user approved on 2026-12-27.

## Task R1 (watch-process): Follow folders in a process of their own

`feat(app): Watch folders in a process of their own`

- Files: create `app/desktop/files/watch-messages.ts`, `app/tests/late-watches.test.ts`, `app/tests/support/end-following.ts`, `app/tests/support/watch-programs.ts`, `app/tests/watch-process.test.ts`, `app/desktop/files/watch-process.ts`, `app/desktop/files/follow.ts`, `app/tests/notices/watch-process.test.ts`, `app/tests/follow.test.ts`; change `app/desktop/files/watch.ts`, `app/desktop/handlers.ts`, `app/desktop/main.ts`, `app/desktop/quit.ts`, `app/vite.desktop.config.ts`, `app/scripts/mac-package.ts`, `app/knip.jsonc`, `app/tests/support/work-folder.ts`, `app/tests/support/told-changes.ts`, `CHANGELOG.md`, `CONTRIBUTING.md`; test `app/tests/files.test.ts`, `app/tests/quit.test.ts`, `app/tests/electron.test.ts`, `app/tests/mac-package.test.ts`, `app/tests/built-page.test.ts`.
- Interfaces: consumes `watchRepository` and `awaitWatches` as they are, which now run only in the new process; produces `follow(path: string, onChange: (paths: string[]) => void, onEnd: (failure: Failure) => void): { started: Promise<void>; stop(): void }`, `reportAllAsChanged(): void` and `endFollowing(): void` in `app/desktop/files/follow.ts`.
- Steps:
  1. Spike: start a bundled script with `child_process.fork` from the development Electron and from a windowless packaged copy, and the TypeScript source from Node in a test. Record: whether `fork` runs Electron as Node (unverified), whether a Dock icon or a window shows (the poller), and whether the child gets `disconnect` when the app is killed (unverified). If `fork` can't serve all three, use Electron's `utilityProcess` with the same messages, and record why.
  2. Write `F19 follows changes apart` in `app/tests/notices/watch-process.test.ts`: with the process held by SIGSTOP, linking and opening a repository lists its files and another request is answered, each within its usual limit; once it goes on, a change made meanwhile is told. With the process killed, another starts and a change made meanwhile is told. Killed again within a minute, `files.unwatched` names the repository; listing it again follows it again. Run `pnpm vitest run --project notices watch-process`. Expected: fails, since no such process exists.
  3. Write `follow`: messages to and from the process are parsed with zod on both sides. `started` settles when the watch is at work, and rejects with what `watchRepository` threw. A process that doesn't answer a message for two minutes is ended and counts as ended unexpectedly. Both times are parameters.
  4. Let a list wait at most one second for `started`; a later start reports `""` for that repository. `links.list` does the same for all its repositories together. Test at, below and above the second.
  5. Quit, a failed start and a crash of the app each end the process, also while macOS holds it. Test that nothing is left after a quit and after a SIGKILL of the app. Remove what `quit.ts` and `watch.ts` no longer need, `closeNoWatches` included if nothing reads it.
  6. Test the limits and failures: a message that doesn't fit, a process that can't be started, a stop before `started`, a stop for a process that is gone, many repositories at once.
  7. Bundle the process, make the package and its check hold it, and update the changelog and CONTRIBUTING.md where they describe the app's processes. Run the suite. Expected: passes. Commit by the commit skill.

## Task R2 (window-restore): Restore the window and the zoom

`feat(app): Restore the main window and the zoom`

- Files: create `app/desktop/saved-file.ts`, `app/tests/atomic.test.ts`, `app/tests/saved-file.test.ts`, `app/desktop/window-state.ts`, `app/tests/window-state.test.ts`; change `app/desktop/windows.ts`, `app/desktop/main.ts`, `app/desktop/menu.ts`, `app/desktop/quit.ts`, `app/desktop/last-workspace.ts`, `CHANGELOG.md`; test `app/tests/shell.test.ts`, `app/tests/quit.test.ts`, `app/tests/electron.test.ts`, `app/tests/support/launch.ts`.
- Interfaces: consumes `writeAtomically`, `jsonFile`; produces `class SavedFile<T>` with `read(): Promise<Reply<T | null>>`, `save(value: T): void` and `flush(): Promise<void>`, in `app/desktop/saved-file.ts` if `LastWorkspace` can share it, else in `app/desktop/window-state.ts`; and `placeOn(displays: Rectangle[], saved: Rectangle): Rectangle`.
- Steps:
  1. Spike: with the windowless app, set the zoom through the menu, end the process by a quit and by SIGKILL, and record which survives. Read in Electron's installed types how a zoom change by menu, wheel and keys is told (unverified).
  2. Write unit and property tests of `placeOn`: a window on a connected display stays; one whose display is gone moves whole onto the nearest or the primary one; one larger than every display is made to fit; one partly outside keeps its top row reachable.
  3. Write tests with stand-in Electron parts: the main window opens at its saved size, position and maximized or full-screen state; the normal size is kept while maximized; a damaged, unreadable or missing file opens it at 1280 by 800 with a message for the first two; a start with `--windowless` shows nothing, whatever was saved. Run them. Expected: fail, since nothing is saved.
  4. Write `main-window.json`: `{format: 1, bounds, mode: "normal" | "maximized" | "full-screen", zoomLevel}`, saved at most once a second after a change and once before the window closes. A quit waits for the last write. A failed write is told once and tried again at the next change.
  5. Restore the zoom for both windows. Test the lowest and highest level Electron keeps, and just beyond each.
  6. Write a test in `electron.test.ts` that quits, starts again and finds the size and zoom, and one that kills the app two seconds after a change. Run the suite. Expected: passes. Commit by the commit skill.

## Task R3 (tabs-restore): Restore the tabs, cursors and history

`feat(app): Restore the open tabs at the start`

- Files: create `app/tests/gone-files.test.ts`, `app/tests/support/view-state.ts`, `app/desktop/view-states.ts`, `app/desktop/gone-files.ts`, `app/ui/view-state.ts`, `app/ui/state/view-state.ts`, `app/tests/view-states.test.ts`, `app/tests/view-state.test.ts`, `app/tests/ui/restore.spec.tsx`, `app/tests/restore.test.ts`; change `app/host/contract.ts`, `app/desktop/handlers.ts`, `app/desktop/windows.ts`, `app/desktop/workspaces.ts`, `app/desktop/quit.ts`, `app/ui/open-files.ts`, `app/ui/visits.ts`, `app/ui/app.tsx`, `app/ui/source.tsx`, `app/ui/source-tabs.tsx`, `app/ui/servers.tsx`, `app/ui/state/history.ts`, `app/ui/state/tabs.ts`, `app/tests/support/recorded-host.ts`, `CHANGELOG.md`; test `app/tests/contract.test.ts`, `app/tests/shell.test.ts`.
- Interfaces: consumes `SavedFile<T>` from Task R2 (window-restore); produces the schema `viewState` in `app/host/contract.ts`, the requests `view.read({workspace}): ViewState | null`, refused as "unavailable" while the disk refuses the file; the problem of a damaged one comes with `workspace.list`, `view.save({workspace, state}): void` and `files.gone({files}): OpenFile[]`, and `ViewStates.forget(workspace: string)`.
- Steps:
  1. Spike: record whether a request that the page sends while its window closes (`pagehide`) reaches the handlers and passes `mayAsk` (unverified). If not, the main process asks the page for its last state before it closes the window, with a limit of one second.
  2. Write `restores the tabs of a workspace` in `app/tests/ui/restore.spec.tsx`: order, temporary and lasting, active tab, cursor, selection, scroll, Back and Forward with their position, each after a start and after the first switch to a workspace. Only the active tab is read and only its server asked for; another one is read when it is first shown. Run it. Expected: fails, since `view.read` doesn't exist.
  3. Write `viewState` with the specification's limits (200 tabs, 200 places, 5,000 folders); the page cuts to them, and the desktop refuses more. It holds no source text. Property test: any state cut to the limits is accepted and reads back equal; test each limit at, below and above.
  4. Save within a second of a change and before the window closes; a state the user changed before `view.read` answered wins over the saved one. A save for a workspace that was removed writes nothing. Force each failure: a write that fails, a read that never answers, a damaged file, a crash between two writes.
  5. Leave out what `files.gone` names, in tabs and history, with one message. Keep the tabs of a missing repository and show them once it is located, without its library files, whose paths start at the old folder. Drop what belongs to an unlinked repository and a removed workspace.
  6. Write `F18 starts where the user left` in `app/tests/restore.test.ts` with the real app, windowless: quit and start; kill two seconds after a change and start; a file shortened and one deleted in between; a damaged file; an untrusted Rust repository whose program doesn't run. Task R4 adds its parts to it.
  7. Run the suite. Expected: passes. Commit by the commit skill.

## Task R4 (sidebar-restore): Restore the sidebar and the focus

`feat(app): Restore the sidebar and the keyboard focus`

- Files: create `app/ui/sidebar-state.ts`, `app/ui/source-focus.ts`; change `app/host/contract.ts`, `app/ui/view-state.ts`, `app/ui/state/view-state.ts`, `app/ui/app.tsx`, `app/ui/open-files.ts`, `app/ui/sidebar.tsx`, `app/ui/source.tsx`, `CHANGELOG.md`; test `app/tests/ui/restore.spec.tsx`, `app/tests/restore.test.ts`, `app/tests/view-state.test.ts`.
- Interfaces: consumes `viewState` from Task R3 (tabs-restore); produces its members for the sidebar and the focus.
- Steps:
  1. Write tests in `restore.spec.tsx`: the sidebar hidden or shown; its scroll position once its lists are there, unless the user scrolled first; open repositories, folders and library sections; an open folder that is gone is dropped; a missing repository's folders come back with it. The source has the focus at the start only if it had it, and never takes it from something the user went to since. Run them. Expected: fail on each.
  2. Restore them. The lists of open repositories are asked for after the active tab was read. Libraries of an untrusted Rust repository run nothing.
  3. Extend `F18 starts where the user left` by the hidden sidebar and an open folder.
  4. By hand, windowless with the packaged app: quit and start with this repository linked, and record the time to the first window and to the active tab's text, each with and without a saved state. Expected: the window isn't later than without one.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task R5 (name-menu): Offer a name's actions in a menu

`feat(app): Offer a name's actions on right-click`

- Files: create `app/ui/name-menu.tsx`, `app/tests/ui/name-menu.spec.tsx`; change `app/ui/source.tsx`, `app/ui/app.tsx`, `app/ui/theme.css`, `docs/alpha/design-language.md`, `CHANGELOG.md`; test `app/tests/ui/usages.spec.tsx`.
- Interfaces: consumes the actions behind F12, Shift-F12 and the signature shortcut, and the palette's shortcut labels; produces `NameMenu`.
- Steps:
  1. Read how the page decides that a name is under the pointer for a jump, and which popups and lists it has. Reuse them. Record which part of the page can hold the menu.
  2. Write `F20 offers a name's actions` in `app/tests/ui/name-menu.spec.tsx`: a right-click on a name, and a click with Control, show the three actions with their shortcuts; each acts on the name under the pointer, not on the one at the cursor; no menu in a comment, a string or empty space. Run `pnpm vitest run --project ui name-menu`. Expected: fails, since no menu opens.
  3. Build the menu. Tests: arrow keys, Enter, Escape, a click elsewhere and a scroll; the focus goes back to the source; it stays inside a small window; a language without a server, or a repository that isn't trusted, says why, as the shortcut does; a tab that closes meanwhile closes it.
  4. Check it for accessibility and in light and dark, in the ways the other popups are checked.
  5. Update the documents, run the suite. Expected: passes. Commit by the commit skill.

## Task R6 (package-for-others): Make the package fit to give away

`feat(app): Package every license and no local path`

- Files: create `app/scripts/crate-notices.ts`, `app/scripts/local-paths.ts`, `app/tests/crate-notices.test.ts`, `app/tests/local-paths.test.ts`, `app/tests/support/rust-crates.ts`, `app/tests/support/written-files.ts`; change `app/scripts/mac-package.ts`, `CHANGELOG.md`, `CONTRIBUTING.md`, `README.md`; test `app/tests/mac-package.test.ts`.
- Interfaces: consumes `cargo metadata --locked --offline` and `cargo build --release`; produces `cratesOf(printed, program): Crate[]` and `crateNotices(crates, rustDocs): string`, one text as for the npm packages.
- Steps:
  1. Spike: list the crates that are in the release build of `mentalc` (normal dependencies for the host's platform, no build or test ones), and which have no license file in their package. Record how rustc's `--remap-path-prefix` is passed without changing any other build's flags or cache, and which paths are left in the binary after it (unverified).
  2. Write tests of `crateNotices`: a crate with several license files, one with none, one whose text is in its repository's root only, one with a license expression and no text, and the workspace's own crates. A crate without a text fails with its name and what to do. Run them. Expected: fail, since the module doesn't exist.
  3. Collect the texts, without a new tool or a download. For a crate that ships no text, use the standard text of a license its expression names, if another crate in the package has it, and say so beside it.
  4. Replace the builder's paths with neutral ones, for the home folder, Cargo's folder, the toolchain and the checkout. Packaging fails when any file of the finished app holds the home folder's path, and names the file. Test with a file that holds it, in UTF-8 and UTF-16.
  5. Write `F21 packages for others` in `app/tests/mac-package.test.ts` against stand-in parts, and check a real `pnpm package` by hand: the count of crates, no path of this Mac, and a `mentalc` that starts.
  6. Update the documents, run the suite. Expected: passes. Commit by the commit skill.

## Task R7 (add-folders): Add folders, and link only dependencies

`refactor(app): Say that folders are added, not linked`

- Files: change `app/host/contract.ts`, `app/desktop/workspaces.ts`, `app/desktop/handlers.ts`, `app/desktop/windows.ts`, `app/desktop/access.ts`, `app/ui/manage.tsx`, `app/ui/commands.ts`, `app/ui/sidebar.tsx`, `app/ui/name-search.tsx`, `app/ui/jumps.ts`, `docs/alpha/glossary.md`, `CHANGELOG.md`, `CONTRIBUTING.md`; test `app/tests/contract.test.ts`, `app/tests/workspace.test.ts`, `app/tests/ui/manage.spec.tsx`, and every other file under `app/` that uses the word in the old sense.
- Interfaces: consumes nothing new; produces the requests `workspace.add` and `workspace.drop` in place of `workspace.link` and `workspace.unlink`, and `Repository` in place of the names that start with `linked`.
- Steps:
  1. List every use of link, linked and unlink under `app/`, and sort them: a dependency between repositories stays a link, as does a symbolic link; a folder of a workspace is added, and removed from the workspace. Record the counts, and every text a user reads, before and after.
  2. Change the tests' texts for the buttons, commands and messages first: "Add a folder", "Choose a folder to add", "Remove <name> from the workspace", "Locate or remove". Run the suite. Expected: fails on each old text.
  3. Change the texts, the contract, the names and the comments. A removed folder's message says that its files stay where they are. Workspace files on disk keep their format, or a file written before still opens: test it with one.
  4. Update the glossary: Workspace, Repository, Library, Trusted, Link and Place as the specification's Words has them. Search the documents for the old sense.
  5. Run the suite. Expected: passes, with as many tests as before. Commit by the commit skill.

## Task R8 (short-paths): Shorten the home folder in Manage Workspaces

`feat(app): Show the home folder as a tilde`

- Files: change `app/ui/manage.tsx`, `app/host/contract.ts`, `app/desktop/workspaces.ts`, `app/desktop/handlers.ts`, `CHANGELOG.md`; test `app/tests/ui/manage.spec.tsx`, `app/tests/workspace.test.ts`.
- Interfaces: consumes `Repository.path`; produces the path as it is shown.
- Steps:
  1. Write tests: a folder below the home folder is shown with `~`; the home folder itself is `~`; a folder whose name only starts like the home folder's, such as `/Users/ab` beside `/Users/a`, is shown in full; the full path can still be read, as a tooltip and by a screen reader. Run them. Expected: fail on the first two.
  2. Shorten it where the path is shown, once. The page has no access to the home folder, so the desktop part tells it, for a home folder reached through a symbolic link too. Messages and everything that is copied keep full paths.
  3. Run the suite. Expected: passes. Commit by the commit skill.

## Task R9 (unlimited-builds): Let a build run as long as it takes

`feat(app): Let a model build run without a time limit`

- Files: change `app/desktop/builds/build.ts`, `app/desktop/programs.ts`, `CHANGELOG.md`, `CONTRIBUTING.md`; test `app/tests/build.test.ts`, `app/tests/programs.test.ts`.
- Interfaces: consumes the runner of programs; produces a run without a limit for builds only.
- Steps:
  1. Write a test with a fake clock: a build still runs after 7 hours, and Cancel, removing its repository and quitting each end it. Every other program still has its limit. Run it. Expected: fails at 6 hours.
  2. Take the limit from builds, with the message and the text for hours that only it used. Add a row to CONTRIBUTING.md's Exceptions table that names the file, the principle Every external call has a timeout and a failure path, and the reason.
  3. Run the suite. Expected: passes. Commit by the commit skill.

## Task R10 (path-links): Connect repositories only by path

`feat(app): Link repositories only by path`

- Files: create `app/desktop/disk-names.ts`, `app/host/raw-name.ts`, `app/tests/raw-name.test.ts`, `app/tests/support/git.ts`; change `app/host/contract.ts`, `app/desktop/links.ts`, `app/desktop/repository-links.ts`, `app/desktop/navigation/copies.ts`, `app/desktop/navigation/declaration.ts`, `app/desktop/navigation/usage-facts.ts`, `app/desktop/libraries/python.ts`, `app/desktop/libraries/rust.ts`, `app/desktop/navigation/plan-usages.ts`, `app/desktop/navigation/usages.ts`, `app/ui/links.tsx`, `app/ui/usages.tsx`, `app/ui/source-tabs.tsx`, `app/tests/support/fixture.ts`, `CHANGELOG.md`; test `app/tests/links.test.ts`, `app/tests/navigation.test.ts`, `app/tests/declaration.test.ts`, `app/tests/usages.test.ts`, `app/tests/ui/links.spec.tsx`, `app/tests/ui/usages.spec.tsx`.
- Interfaces: consumes `LocalPackage.needs` and `InstalledCopy.localPath`; produces `Link` without `by`, and the repositories that weren't searched in the answer to a search for usages.
- Steps:
  1. Change the fixture: `svc-copy` depends on `shared` by path without `editable`, as uv locks and installs it (check both against a real `uv sync`), and a new `svc-index` depends on a published `shared`. Extend `F3 derives links`, `F5 jumps to declarations` and `F6 finds usages` by it: no link, the installed copy, and no usage but a note that it wasn't searched. Run them. Expected: fail, since the name connects them.
  2. Remove links by name, and the search for a package's folder by its name. A path to a folder outside the workspace gives no link. Remove what nothing reads any more: `by`, "linked by name", the copies of Rust crates if no path leads to one, and the problems that only told of names.
  3. Between repositories, "matched by name" becomes "through an installed copy", for a copy installed from a repository's path. It stays for a library that several repositories have in different versions.
  4. Name the repositories that weren't searched because they depend on a package of the same name without a path to this repository. Test it for Python and Rust, for a direct and an indirect dependency, and for a repository whose dependencies can't be read.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task R11 (raw-names): List files whose names aren't UTF-8

`feat(app): List files whose names aren't UTF-8`

- Files: change `app/host/raw-name.ts`, `app/tests/raw-name.test.ts`, `app/desktop/programs.ts`, `app/desktop/files/tree.ts`, `app/desktop/files/read.ts`, `app/desktop/access.ts`, `app/desktop/navigation/search.ts`, `app/ui/sidebar.tsx`, `app/ui/source-tabs.tsx`, `app/ui/source.tsx`, `CHANGELOG.md`; test `app/tests/tree.test.ts`, `app/tests/ui/sidebar.spec.tsx`.
- Interfaces: consumes the bytes that `git ls-files -z` prints; produces, for a path, the string that stands for its bytes, the bytes for the disk, and the text shown for it.
- Steps:
  1. Spike: a Mac's own disk refuses such a name ("Illegal byte sequence", verified on 2026-12-27), so put one into an index with `git update-index --index-info`. Record whether a string with single surrogates passes the app's messages unchanged (unverified), and which other code turns a path into bytes.
  2. Write `F22 lists every name` in `app/tests/tree.test.ts`: the tracked file is listed though the disk can't hold it; opening it says why it has no text. Write a property test: any bytes without `/` and NUL come back from the string that stands for them, and two different names never show the same text. Run them. Expected: fail, since the name is dropped.
  3. Build it: one form for the path inside the app, turned into bytes only where the disk is read, and into shown text only on the page. Names that are valid UTF-8 stay as they are, in the app and on the page, unless they'd show like an escaped one.
  4. The file search finds it by the text shown. A server isn't asked about such a file if its address can't name it; the file then says so.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task R12 (stuck-save): Ask when a save holds the quit

`feat(app): Ask when a stuck save holds the quit`

- Files: change `app/desktop/quit.ts`, `app/desktop/files/atomic.ts`, `app/desktop/main.ts`, `CHANGELOG.md`; test `app/tests/quit.test.ts`, `app/tests/electron.test.ts`.
- Interfaces: consumes `isWriting` of `app/desktop/files/atomic.ts`; produces the paths being written, and `askWhenStuck` as a parameter of `quitWithoutDisk`.
- Steps:
  1. Spike, windowless: record in Electron's documents and types whether `dialog.showMessageBox` works without a window while the app quits, and whether its `signal` closes it (unverified). Showing it for real is owed.
  2. Write `F23 asks about a stuck save` in `app/tests/quit.test.ts` with a write that waits: nothing is asked at just under 10 seconds, it is asked at 10; keep waiting asks again after another 10; quitting leaves the old file whole; a write that finishes takes the question away and the app quits. Run it. Expected: fails, since the app waits without a word.
  3. Build it. The other rules of the quit stay: disk requests that aren't writes still end the process after two seconds, and its programs are ended either way.
  4. A windowless run never shows the question: it logs it and goes on waiting, as today.
  5. Run the suite. Expected: passes. Commit by the commit skill.

## Task R13 (members-only): Use an outer lockfile only for its members

`fix(app): Read libraries only of a workspace's members`

- Files: change `app/desktop/libraries/python.ts`, `app/desktop/libraries/python-project.ts`, `CHANGELOG.md`; test `app/tests/libraries.test.ts`.
- Interfaces: consumes `rootOf` of `app/desktop/libraries/python-project.ts`; removes `lockedAround`.
- Steps:
  1. Write `an unrelated project further up lends no library` in `app/tests/libraries.test.ts`: a repository without a `uv.lock` in a folder of another project that has one, both for the list and for opening a library's file; a member still has the root's; a member that the lockfile doesn't name yet has none, and is told `uv lock` with its folder. Run it. Expected: fails where a file is opened, and where the command is missing.
  2. Decide by one rule in both places. Keep an open library file open while `uv.lock` is being written.
  3. Run the suite. Expected: passes. Commit by the commit skill.

## Task R14 (quiet-problems): Leave closed problems closed

`fix(app): Leave the problems closed after a refusal`

- Files: change `app/ui/servers.tsx`, `CHANGELOG.md`; test `app/tests/ui/servers.spec.tsx`.
- Interfaces: none new.
- Steps:
  1. Change `each restart from the palette that is refused opens the problems again` in `app/tests/ui/servers.spec.tsx`: once closed, the list stays closed at each new refusal, and the mark in the top row tells of it, to a screen reader too. The first problem still opens it, and so does the first one after all were solved. Run it. Expected: fails, since it opens again.
  2. Remove what opened it again. Run the suite. Expected: passes. Commit by the commit skill.

## Task R15 (large-environments): List environments of up to 200 MB

`fix(app): List Python environments up to 200 MB`

- Files: change `app/desktop/libraries/reading.ts`, `CHANGELOG.md`; test `app/tests/libraries.test.ts`.
- Interfaces: none new.
- Steps:
  1. Measure an environment with 3,000 packages, about 200 MB of descriptions: the time to list it, and the longest time in which the app's main process answers nothing. Record both.
  2. Change the tests at, just below and just above the limit to 200 MB. Run them. Expected: fail.
  3. Raise the limit. If the main process stands still for more than 100 ms at a time, let it breathe between files, with a test. Run the suite. Expected: passes. Commit by the commit skill.

## Task R16 (mask-tokens): Hide tokens that Cargo quotes

`fix(app): Hide the tokens in Cargo's messages`

- Files: change `app/desktop/libraries/cargo-message.ts`, `CHANGELOG.md`; test `app/tests/cargo-message.test.ts`.
- Interfaces: none new.
- Steps:
  1. Write tests in `app/tests/cargo-message.test.ts`, one of them property-based: a value after a name with token, password, passwd, secret, credential, or key as in `api-key`, in any case, with `=` or `:`, quoted or not, also over several lines or cut off, is masked; `cargo:token`, `Authorization: Bearer x`, and the names alone in a sentence such as "no token found, please run cargo login" stay readable. Run them. Expected: fail.
  2. Mask them. Run the suite. Expected: passes. Commit by the commit skill.

## Task R17 (link-clicks): Lead from a link to its repository

`feat(app): Go to a linked repository from the sidebar`

- Files: change `app/ui/links.tsx`, `app/ui/sidebar.tsx`, `app/ui/open-files.ts`, `CHANGELOG.md`; test `app/tests/ui/links.spec.tsx`.
- Interfaces: consumes the links of Task R10 (path-links); none new.
- Steps:
  1. Write `a link leads to its repository` in `app/tests/ui/links.spec.tsx`: a click, or Enter, opens the linked repository in the sidebar if it is closed, scrolls it into sight and gives its row the focus; one that is open stays open; one whose folder is missing is scrolled to. Run it. Expected: fails, since a link is plain text.
  2. Make each link a button. Run the suite. Expected: passes. Commit by the commit skill.

## Task R18 (short-names): Tell equal names apart by the end of their paths

`fix(app): Shorten the names of repositories named alike`

- Files: change the module under `app/` that names repositories and those that read a whole path as a name, `CHANGELOG.md`; test the matching files under `app/tests/`.
- Interfaces: none new.
- Steps:
  1. Write a property-based test: names are the folder's name when it is unique, else the shortest ends of the paths, whole folders only, that differ from each other; the whole path if one is the end of the other; no two are ever equal. Run it. Expected: fails.
  2. Use one rule wherever a repository's name shows. Its whole path stays in the tooltip. Run the suite. Expected: passes. Commit by the commit skill.

## Task R19 (palette-initials): Find commands by their initials

`feat(app): Find commands by their initials`

- Files: change `app/ui/palette.tsx`, `CHANGELOG.md`; test `app/tests/ui/keyboard.spec.tsx`.
- Interfaces: none new.
- Steps:
  1. Write `initials find a command after whole words` in `app/tests/ui/keyboard.spec.tsx`: `bm` finds Build model; commands found by parts of words come first; upper case, a space in the query and a title with digits or signs. Run it. Expected: fails.
  2. Build it. Run the suite. Expected: passes. Commit by the commit skill.

## Task R20 (every-file): Remember every file in Back and Forward

`feat(app): Go back to every file shown`

- Files: change `app/ui/state/history.ts`, `app/ui/visits.ts`, `app/ui/open-files.ts`, `app/ui/app.tsx`, `CHANGELOG.md`; test `app/tests/history.test.ts`, `app/tests/ui/history.spec.tsx`.
- Interfaces: `History` keeps its form, which Task R3 (tabs-restore) saves.
- Steps:
  1. Write tests: a file opened from the sidebar, by its name, from the usages, by a click on its tab or by reopening it is a step of its own, returned to as it was left; opening the file already shown is none; a new one drops what was forward; files opened in the one temporary tab are each a step, and come back after their tab is gone. `F7 goes back and forward` gains a file opened from the sidebar. Run them. Expected: fail.
  2. Build it, and remove what only served the old rule. Run the suite. Expected: passes. Commit by the commit skill.

## Task R21 (late-cancel): Cancel a build only after its first second

`fix(app): Keep a double click from canceling a build`

- Files: change `app/ui/build.tsx`, `CHANGELOG.md`; test `app/tests/ui/build.spec.tsx`.
- Interfaces: none new.
- Steps:
  1. Write `a double click starts a build and leaves it running` in `app/tests/ui/build.spec.tsx`, for both places with the button and for Enter pressed twice; a press just before, at and after one second from the start; the focus stays on the button. Run it. Expected: fails, since the second press cancels.
  2. Build it. Run the suite. Expected: passes. Commit by the commit skill.

## Task R22 (used-names): Refuse the name of another workspace

`feat(app): Refuse a workspace name that is taken`

- Files: change `app/desktop/workspaces.ts`, `app/ui/manage.tsx`, `CHANGELOG.md`; test `app/tests/workspace.test.ts`, `app/tests/ui/manage.spec.tsx`.
- Interfaces: none new; the refusal is a `HostError` of category `conflict` or the one that names in use have already.
- Steps:
  1. Write tests in `app/tests/workspace.test.ts`: creating or renaming to a name in use is refused, also when it differs only in upper and lower case, spaces around it or Unicode form; renaming to its own name in another case works; two that share a name already both open, and either can be renamed. `F16 manages workspaces` gains the message. Run them. Expected: fail.
  2. Build it, decided where names are saved. Run the suite. Expected: passes. Commit by the commit skill.

## Task R23 (add-editable): Offer to add a library's folder

`feat(app): Add the folder of a library in one click`

- Files: create `app/desktop/add-library.ts`, `app/host/visible-text.ts`, `app/tests/add-library.test.ts`, `app/tests/ui/add-library.spec.tsx`, `app/tests/visible-text.test.ts`, `app/ui/first-click.ts`, `app/ui/outside-libraries.tsx`; change `app/host/contract.ts`, `app/desktop/handlers.ts`, `app/desktop/workspaces.ts`, `app/ui/libraries.tsx`, `CHANGELOG.md`; test `app/tests/contract.test.ts`, `app/tests/libraries.test.ts`, `app/tests/ui/libraries.spec.tsx`.
- Interfaces: consumes `localPath` of a library; produces one request that names the repository, the library and the folder as shown.
- Steps:
  1. Write tests: the entry of a library used from a folder outside the workspace shows the folder's whole path and a button that adds it; one press adds it and its source opens; a path that changed since, that isn't a folder in a Git repository, is the home folder or is gone is refused with a message, and nothing is added; a request for a folder that isn't that library's is refused. Run them. Expected: fail.
  2. Build it. The added repository isn't trusted. Run the suite. Expected: passes. Commit by the commit skill.

## Task R24 (layout-keys): Give Back and Forward keys on every layout

`feat(app): Go back and forward by key on every layout`

- Files: change `app/ui/shortcuts.ts`, `app/ui/commands.ts`, `CHANGELOG.md`; test `app/tests/commands.test.ts`, `app/tests/ui/keyboard.spec.tsx`.
- Interfaces: a command may have a second shortcut.
- Steps:
  1. Read the key events that macOS gives on U.S., French, German and Russian layouts for the pairs in question, from the system's own layout data. Choose a pair that exists on all of them and that neither macOS nor the source view uses. Record the table.
  2. Write tests with those events in `app/tests/ui/keyboard.spec.tsx`: Back and Forward by the new pair on each layout, and by the old one where it works today. Run them. Expected: fail for the new pair.
  3. Build it, and tell of it wherever shortcuts show. Run the suite. Expected: passes. Commit by the commit skill.

## Task R25 (quiet-focus): Show the focus quietly

`feat(app): Show the focus quietly`

- Files: create `app/ui/last-input.ts`; change `app/ui/theme.css`, `app/ui/source.tsx`, `app/ui/lost-focus.ts`, `docs/alpha/design-language.md`, `.claude/alpha/project.json`, `CHANGELOG.md`; test `app/tests/ui/focus.spec.tsx`, `app/tests/ui/look.spec.tsx`.
- Interfaces: produces the color `--focus` and the one rule for rings that every later control uses.
- Steps:
  1. List every element of both windows that can have the focus, how it shows now by mouse and by keyboard, and what moves the focus by itself. Record the table.
  2. Write `F24 shows the focus quietly` in `app/tests/ui/focus.spec.tsx`, in light and dark, with the contrast computed from the colors as drawn. Run it. Expected: fails at the source, the fields and the color.
  3. Build it: one rule in `theme.css`, the frame around the source gone, the neutral color in both themes.
  4. Write the rule and the color into the design language through its source. Run the suite. Expected: passes. Commit by the commit skill.

## Task R26 (name-links): Show names as links while Command is held

`feat(app): Show a name as a link while Command is held`

- Files: create `app/ui/name-links.ts`, `app/tests/ui/name-links.spec.tsx`; change `app/ui/source.tsx`, `app/ui/names.ts`, `app/ui/jumps.ts`, `app/ui/hover.ts`, `app/ui/menu.tsx`, `app/ui/source-tabs.tsx`, `app/ui/app.tsx`, `docs/alpha/design-language.md`, `CHANGELOG.md`; test `app/tests/navigation.test.ts`, `app/tests/ui/history.spec.tsx`.
- Interfaces: consumes the jump of Task R10 (path-links), the usages and the menu of Task R5 (name-menu); produces the declaration already found for a name, which the click uses.
- Steps:
  1. Write `F25 shows names as links` in `app/tests/ui/name-links.spec.tsx`, and tests for: Command pressed or released while the pointer rests, the window losing the focus, a scroll, a change of the text, an answer that comes late, the pointer passing over many names, a failure, several declarations, a library's file. Run them. Expected: fail.
  2. Build it. A name is asked for once while the pointer stays on it, and a new one cancels the last request.
  3. Let a Command-click on a declaration list its usages. Change the tests that expect otherwise.
  4. Run the suite. Expected: passes. Commit by the commit skill.

## Task R27 (markdown-page): Show Markdown as a page

`feat(app): Show Markdown files as formatted pages`

- Files: create `app/tests/markdown-worker.test.ts`, `app/tests/page-text.test.ts`, `app/ui/file-view.tsx`, `app/ui/markdown-page.ts`, `app/ui/markdown-worker.ts`, `app/ui/state/page-text.ts`, `app/ui/markdown.tsx`, `app/ui/state/markdown.ts`, `app/tests/markdown.test.ts`, `app/tests/ui/markdown.spec.tsx`; change `app/package.json`, `app/pnpm-lock.yaml`, `docs/alpha/dependencies.md`, `app/ui/source-tabs.tsx`, `app/ui/state/tabs.ts`, `app/ui/theme.css`, `docs/alpha/design-language.md`, `CHANGELOG.md`.
- Interfaces: consumes the tab's content; produces the view that Task R28 (markdown-source) and Task R29 (markdown-links) extend, and one place where a tab chooses its view.
- Steps:
  1. Add `mdast-util-from-markdown`, `mdast-util-gfm` and `micromark-extension-gfm` at pinned versions, with what they bring in, their licenses and the reason in `docs/alpha/dependencies.md`. Measure the page's size and start before and after.
  2. Write tests: one for each kind of block and inline, HTML shown as text, front matter, callouts, footnotes, tables wider than the page; a property-based test that any text gives a page without an error, whose text is all from the file, in a bounded time and depth; the limit of 2 MB at, below and above. Run them. Expected: fail, since the file opens as source.
  3. Draw the parsed structure with React elements, code with the highlighter that the app has. Add the measures to the design language.
  4. Check light and dark, the keyboard, and headings and tables for a screen reader. Run the suite. Expected: passes. Commit by the commit skill.

## Task R28 (markdown-source): Switch between a page and its source

`feat(app): Switch between a page and its source`

- Files: create `app/tests/ui/page-and-source.spec.tsx`, `app/tests/ui/page-lines.spec.tsx`, `app/ui/page-lines.ts`; change `app/ui/markdown.tsx`, `app/ui/commands.ts`, `app/ui/state/tabs.ts`, `app/ui/state/history.ts`, `app/ui/view-state.ts`, `app/host/contract.ts`, `CHANGELOG.md`; test `app/tests/ui/markdown.spec.tsx`, `app/tests/ui/restore.spec.tsx`, `app/tests/view-state.test.ts`.
- Interfaces: consumes `viewState` of Task R3 (tabs-restore) and Task R4 (sidebar-restore); a tab's state gains its view.
- Steps:
  1. Write tests: Command-E and the button switch and keep the place, by the line at the top; the choice belongs to the tab, survives a restart, and an older state file still opens; Back and Forward return to the view and place that were left; a jump or a search result with a line in the file shows that line; search in the page, copying and a change on disk work in both. Run them. Expected: fail.
  2. Build it. Run the suite. Expected: passes. Commit by the commit skill.

## Task R29 (markdown-links): Follow links and show images in Markdown

`feat(app): Follow links and show images in Markdown`

- Files: create `app/desktop/files/image.ts`, `app/host/web-address.ts`, `app/tests/address.test.ts`, `app/tests/anchors.test.ts`, `app/tests/images.test.ts`, `app/tests/ui/markdown-images.spec.tsx`, `app/tests/ui/markdown-links.spec.tsx`, `app/ui/markdown-images.tsx`, `app/ui/markdown-links.tsx`, `app/ui/pictures.ts`, `app/ui/repeated.ts`, `app/ui/state/address.ts`, `app/ui/state/anchors.ts`; change `app/host/contract.ts`, `app/desktop/handlers.ts`, `app/desktop/access.ts`, `app/desktop/files/read.ts`, `app/desktop/windows.ts`, `app/ui/markdown.tsx`, `app/ui/state/markdown.ts`, `CHANGELOG.md`; test `app/tests/contract.test.ts`, `app/tests/files.test.ts`, `app/tests/electron.test.ts`, `app/tests/ui/markdown.spec.tsx`.
- Interfaces: produces a request that reads an image of a repository and one that opens an `https:` address in the browser.
- Steps:
  1. Write `F26 shows Markdown` in `app/tests/ui/markdown.spec.tsx` and tests for hostile input: `javascript:`, `file:`, `data:`, `http:` and custom schemes, in any case and with control characters; a path that leads out of the repository, by `..`, a symbolic link or an encoded slash; an image too large, of another type than its name says, or an SVG with a script; an address with a user's name in it. The desktop part checks each by itself. Run them. Expected: fail.
  2. Build it. The page's rules for what it may load are widened by no more than images that the app itself hands over. Run the suite. Expected: passes. Commit by the commit skill.

## Task R30 (close-tab): Close a tab by key, never the window

`fix(app): Close the open tab with Command-W, not the window`

- Files: change `app/desktop/menu.ts`, `app/desktop/shell.ts` if the windows need it, `app/ui/commands.ts`, `app/ui/use-commands.ts`, `app/ui/app.tsx`, `CHANGELOG.md`; test `app/tests/electron.test.ts`, `app/tests/shell.test.ts`, `app/tests/commands.test.ts`, `app/tests/ui/tabs.spec.tsx`.
- Interfaces: produces the command Close tab, with its shortcut, in the palette and the menu.
- Steps:
  1. Write `F27 closes a tab, not the window` in `app/tests/electron.test.ts`, with real key events in a window that isn't shown, and through the menu that the app really sets. The last step, no tab after a new start, is added by R3. Run it. Expected: fails, the window closes at the first press.
  2. Write tests for the menu's items in both windows on macOS and Linux: no item but the intended one has the key. Run them. Expected: fail.
  3. Build it. Run the suite. Expected: passes. Commit by the commit skill.

## Task R31 (sideways-scroll): Scroll sideways only to what is cut off

`fix(app): Scroll sideways only to a line that is cut off`

- Files: create `app/tests/ui/overflow.spec.tsx`; change `app/ui/source.tsx`, `app/ui/theme.css`, `CHANGELOG.md`; test `app/tests/ui/overflow.spec.tsx`.
- Interfaces: none.
- Steps:
  1. Find the cause by reproducing it: measure every element of both windows that can scroll sideways, at several widths and zoom levels, with every panel, list and pop-up filled, and swipe with real wheel events. Record the table. The space after the end of a line in the source, and the page's stretch at its edges, are the first two to try.
  2. Write `F28 stays in place sideways` in `app/tests/ui/overflow.spec.tsx`, with a longest line that ends just before, at and just after the edge. Run it. Expected: fails for each cause found.
  3. Fix each cause that is real. Run the suite. Expected: passes. Commit by the commit skill.

## Task R32 (written-looks): Write down four looks of the app

`docs: Write down four looks that the app has`

- Files: change `.claude/alpha/project.json`, `docs/alpha/design-language.md`, `CONTRIBUTING.md`.
- Interfaces: none. The app doesn't change.
- Steps:
  1. From the answer to Q203, add to the answers' design language the color of the line numbers, the ground behind the question that removes something, the size of the text in a picker's search field and the size of the check in a done task, each as the app has it, in both themes.
  2. From the answer to Q202, say in CONTRIBUTING.md's release text that the licenses of the crates inside `ty` have to be in the package before the app is given to anyone else.
  3. Render the design language with alpha's update. Compare the four values with `app/ui/theme.css` and `app/ui/markdown.tsx`. Commit by the commit skill.

## Task R33 (guarding-tests): Make two tests guard what they name

`test(app): Go straight to a line, and count copies near the limit`

- Files: change `app/tests/ui/page-and-source.spec.tsx`, `app/tests/ui/repeated.spec.ts`.
- Interfaces: consumes `ABOVE_FIRST_LINE` and `LINE_HEIGHT` of `app/tests/support/source.ts`.
- Steps:
  1. From the answer to Q204, "the page goes to the line at the top of the source" sets the scroll position of its line at once instead of searching for it. Break the way a page finds its place, run it. Expected: fails. Restore the code.
  2. The property over the copies in a drawing makes finite drawings on both sides of `MOST_COPIES`, and checks that both came up. Leave the copied part out of the count in `app/ui/repeated.ts`, run it. Expected: the old property passes, the new one fails. Restore the code.
  3. Run both files several times, then the suite. Expected: passes. Commit by the commit skill.
