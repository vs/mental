# Changelog

All notable changes, newest first. Versions follow semantic versioning.

## Unreleased

Nothing is released yet. The first release will hold the following.

### `model`

- The model's records and their canonical JSONL in format 7, whose reader accepts only what its writer writes.
- Records cover semantic IDs with their slugs, anchors, diagnostics with stable codes, the build model, the facts, the mechanical model with its names, summaries and terms, the wires and actors, and the levels and step classes.
- The reference models of `examples/report-jobs` and `examples/report-jobs-java`, which tests compare builds against.

### `extract`

- The build readers of `pyproject.toml`, `uv.lock`, `.python-version` and `pyvenv.cfg`, for one project or a uv workspace. A unit's pins are what `uv sync` installs for it.
- Reference sites from ruff's parser, each resolved with ty to `resolved`, `external` or `unresolved` with a reason. A package installed as editable, as uv installs a workspace's members, is `external` like one installed as a copy, unless its files are the unit's own, which are `resolved`.
- The facts: entry points, effects, obligations, flows, calls, configuration reads, settings, stored classes and tracked fields, each anchored.
- The mechanical model, from the facts alone: entities, stores, ports, state variables, predicates, behaviors, lifecycle machines and moves with their evidence and verdict.
- Packs generated from the declarations in `packs/python/`, each checked against the installed library.

### `mentalc`

- `mentalc build` compiles the project in the current directory to `.mental/` in six stages: the build model, the facts, the mechanical model, the LLM's names and summaries, link-load-close, and the levels.
- `mentalc build` prints its diagnostics as text, or as JSON lines with `--json`, and exits 0, 1 or 2.
- Before the first LLM call, the gate fails a build with a gap an entry point can reach (`pack-missing`, `site-unresolved`, `module-missing` and others) and names each fix.
- The static checks report `move-race`, `outcome-unhandled` and `state-stranded` as predictions.
- Two records with one ID fail the build with `duplicate-id`, naming both.
- Stage 4 names records, summarizes behaviors, writes the vocabulary, names step classes, writes the level charters and groups modules into components.
- Each stage 4 answer is checked and repaired up to 3 times. Answers are kept in `.mental/answers/` and `.mental/cache/`, and each call is logged in `.mental/calls.jsonl`.
- `--llm` picks the stage 4 backend: `agent-cli` (the default, the user's Claude Code), `agent` (the coding agent answers through `mentalc task next` and `mentalc task submit`), `api` (Anthropic Message Batches) or `replay=<file>`. `--offline` answers from the cache only.
- Packs are kept in the project store `.mental/packs/` and the user store `$MENTAL_HOME/packs/` (else `~/.mental/packs/`).

### `mentalvm`

- `mentalvm search` tries every ordering within stated bounds. It reports each violation (a model gap, a deadlock, an illegal write, a zero-time cycle) with a minimized witness in `.mental/runs/`, or "none within these bounds". Hitting a hard cap gives `bound exceeded`.
- `mentalvm replay <run file>` replays a run on the current model with a verdict per choice: `matched`, `infeasible` or `diverged`. With `--level`, it folds the trace to that level and applies the run check.
- `mentalvm run [<run file>]` prints one run's trace, each step tagged with its step class at each level.
- `mentalvm check` runs the map check over every sequential run.
- A run file holds the model's blake3 hash (64 hex digits), and a witness's file name ends with 16 hex digits of blake3. `run`, `replay` and `mentaldbg open` refuse a run file an older mentalvm wrote, and `search` removes the witnesses it wrote.

### `mentaldbg`

- One debugging session per project, kept in the journal `.mental/session.jsonl` and shared by the person at the terminal and the coding agent.
- Actions:
  - open, make and save runs: `open`, `run`, `search`, `save`;
  - move forward and back by instance at a level: `next`, `step`, `finish`, their `back-` forms, `goto`, `level`, `where`;
  - walk the model: `cd`, `ls`, `show`;
  - set breakpoints: `break`, `breaks`, `delete`, `continue`, `back-continue`;
  - inspect state and fork the run: `state`, `choices`, `choose`, `flip`;
  - keep notes and history: `note`, `notes`, `history`.
- `mentaldbg mcp` serves every action, plus `task_next` and `task_submit` for `mentalc build --llm agent`, to a coding agent over MCP.
- `mentaldbg` alone is the terminal debugger, which shows the agent's actions as they land.

### `app`

- The desktop app, in progress. It opens the workspace that was open last, and its main window switches between workspaces at the foot of the sidebar.
- Manage Workspaces is a window of its own that creates, renames and removes workspaces, links folders into them, and locates or unlinks a folder. The app opens it when there is no workspace to open, and the switcher and the mark on a missing folder open it, the mark at that folder. The main window shows each change at once. Open workspace, a button there, shows the main window and closes Manage Workspaces, which stays open when the workspace is switched in the main window. A removal is confirmed first and deletes only the app's own record of the workspace, with the trust given in it. A record of the last workspace that can't be read is reported with what to do.
- Workspaces are kept in the app's own data folder, and nothing is written to the folders. A workspace file that can't be read is reported by its path and left as it is, and a workspaces folder that can't be read or written, or whose disk is full, is reported by its path with what to do about it. A linked folder that doesn't answer within 5 s, such as one on a network volume whose server is gone, is marked as missing and says why, and holds up no other folder or change. An app that quits while such a volume leaves a read open closes its windows, waits 2 s for the answer, and then ends its own process; one that is still writing a file waits for the write. It ends the same way when it quits while a page can't finish loading. When the first window isn't there within 30 s, because the disk of the data folder or of the app doesn't answer, the app says so in a "Mental can't start" box, with what to do, and ends once the box is closed. A change that isn't made within 35 s, not counting the time in the folder picker, is reported so that the window can be used again; it can still be made later, and is shown then. Starting the app again on the same data folder shows the window that is already open.
- The window shows the files of a linked repository as a tree and opens them in tabs, read-only, with line numbers, highlighting for Python and Rust, and find in file (Cmd-F in the source). One click opens a file in a temporary tab, which the next one replaces; a double click keeps it. Tabs of the same name say where their files are. Folders that hold only one folder are shown joined. The tree and the tabs work from the keyboard. A file that changes on disk is shown anew without losing its place; a deleted one keeps its tab, marked, until it is back. A repository that can't be listed or followed, or a file that can't be read, says why and can be tried again.
- A Python repository's libraries are listed below its files at their installed versions: those it asks for, then the indirect ones and Python's standard library, each folded. They come from `uv.lock`, or `pyproject.toml` without one, and `.venv`; a member of a uv workspace uses the root's. The list follows changes of these. Only CPython environments are read. A missing or broken environment, a library that `pyproject.toml` asks for and that isn't installed, or a file that can't be read, is reported with what mends it, such as `uv sync`; the app never runs it. The files that describe the libraries are read up to 50 MB in all. A library's file opens marked "read-only library code". Only the files a library's `RECORD` lists inside `site-packages`, and the standard library's own, are opened, from the repository's `.venv` or, for a Python repository, that of the nearest folder around it with a `uv.lock`; another path says that it isn't in the lists now. An open one stays while `pyproject.toml` or `uv.lock` is edited; locating the repository's folder closes it.
- A Rust repository's libraries are listed in the same way, once the user trusts the repository: its crates, those used from a local folder, and Rust's standard library. Until then the app runs neither Cargo nor `rustc` there and shows a button that trusts it, since a repository's Cargo configuration can name any program; its files open without it. Trust is kept with the workspace, holds for the path of that folder, whatever is there later, and ends when the folder is located anew or unlinked. What runs there then ends too. The list comes from `cargo metadata --locked --offline`, which downloads nothing and changes nothing in the repository, and follows its `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and `.cargo/config.toml`; the toolchain is the one the repository names, whatever `RUSTUP_TOOLCHAIN` says where the app was started. A missing or outdated `Cargo.lock`, crates or a toolchain that aren't there, or missing sources of the standard library are reported with the command that mends it, such as `cargo fetch`; the app never runs it. When Cargo fails, its own message is shown below as well: plain text from its first error on, of at most 20 lines and 2,000 characters, with the user and password in a URL replaced by `***`, and with them the text up to the line's last `@`, since a password can hold any character; a line that Cargo quotes from a file shows only its number if it holds a URL, an `@` or the mark of a part left out. A repository in both languages shows the libraries and the problems of each. A library of either language that can't be read, or that has more than 100,000 files and folders, is named in a problem, and the others are listed; so is a crate whose folder is the home folder or holds it, by whatever path, or whose path is one below macOS's `/.vol`, and none of its files open.
- An open repository shows its links below its files: the other repositories of the workspace that it depends on directly. A link comes from a local path that is a linked repository or lies inside one, the closest one if they overlap, or else from a package with the name of one of a linked repository's own, compared as the language compares names; that one is marked "linked by name". They come from `pyproject.toml`, with the paths of its `tool.uv.sources` until `uv.lock` has the project, `uv.lock` and `.venv`, and in a trusted Rust repository from `cargo metadata`; an untrusted one says that its links wait for trust. A repository without a name for its package is linked only by path. The links are found again when a repository is linked, unlinked, located, trusted or opened, or when one of these files changes in any repository of the workspace shown. A repository that can't be read within 25 s, or at all, says why, and the links of the others still show; so does one whose changes the system no longer reports, until it is opened or located, or another workspace is shown.
- The list of files leaves out what Git ignores, or outside Git `.git`, `.venv`, `target` and `node_modules`; it holds the files of submodules, and symbolic links without following them. Git's file monitor, which a repository can set to its own script, is off. A file above 2 MB is marked to be shown without highlighting, and one above 20 MB or one that isn't UTF-8 text isn't opened. Paths outside the linked repositories and their libraries are refused, also through a symbolic link. Changes are followed by path; where macOS can have dropped some, after a burst of more than 100, and each time the window gets the focus, the whole repository counts as changed. One limit of 30 s covers a list, and a list or a read that a network volume or a disk never answers is given up after 35 s.
- The window has no title bar of its own on macOS: the tabs are in its top row, beside the window's buttons, and the row moves the window. The sidebar can be hidden and shown again with the button at its top or with Cmd-B, on Linux Ctrl-B. The page shows the path of the open file above its text, and says what to do when no file is open. The app follows the system's light or dark appearance and its setting for less motion.
- The app is called Mental. On macOS, the Dock, the menu bar and the app's menu show that name, and the Dock shows its icon, the yarn ball, and its data folder is `~/Library/Application Support/Mental/`.
