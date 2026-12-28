# Desktop app: workspace and source code

Date: 2026-12-24
Status: approved by the user on 2026-12-24
Serves: R10 (source-navigation) in [the specification](../../specification.md)
Research: [research.md](research.md) · Plan: plan.md

## Why

A compiled model is hard to understand without the code it describes. This macOS app starts from the code: it adds repositories to a workspace, shows them with their libraries, and lets a developer follow declarations and usages across all of them. It also builds each repository's model, which later versions will show beside the code.

## Requirements

Paths are under `app/`, the new component. "Fixture" means the small repositories that the tests add: `shared`, a Python library; `svc-live`, which depends on `shared` as editable; `svc-copy`, which depends on it by path as an installed copy; `svc-index`, which depends on a published package named `shared`; and two Rust crates, `base` and `tool`, where `tool` depends on `base` by path and both have a `Cargo.lock`. The Rust crates are trusted unless a check says otherwise.

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | A user adds folders to named workspaces, and the app remembers them without writing to the folders. | Given two added folders, when the app restarts, then both are listed in the same order and no file in either has changed; given a folder that was moved, then it stays listed as missing, and locating it in Manage Workspaces restores it. | `tests/workspace.test.ts::F1 remembers added folders` (integration) |
| F2 | The sidebar shows each repository's files and its libraries at their exact versions. | Given `svc-live` with an installed library that brings in another, when its libraries are opened, then the direct one is listed with its version and the other is under "Indirect"; given no environment, then the files are listed and the message names `uv sync`. | `tests/libraries.test.ts::F2 lists libraries` (integration) |
| F3 | Links between repositories come from their dependency files. | Given the fixture, when it is added, then `svc-live` and `svc-copy` show a link to `shared`, `tool` to `base`, and `svc-index` shows none; given `shared` is removed from the workspace, then those links are gone. | `tests/links.test.ts::F3 derives links` (integration) |
| F4 | A source file opens read-only with highlighting, in a temporary tab on one click and a lasting tab on two. | Given two files, when each is clicked once, then one tab is open, showing the second; when the first is double-clicked and the second clicked, then two are open. | `tests/ui/tabs.spec.tsx::F4 opens tabs` (browser) |
| F5 | A jump goes to the declaration, in the same repository, another one of the workspace or a library. | Given a use of `shared`'s `Client` in `svc-live` or in `svc-copy`, when the user jumps, then `shared`'s own file opens at the class; given the same use in `svc-index`, then the installed copy opens; given a use of a library's class, then the library's file opens there, marked read-only library code; given a name the server can't answer for, then the app says so and stays in place. | `tests/navigation.test.ts::F5 jumps to declarations` (integration) |
| F6 | Usages are found across all repositories of the workspace. | Given no server is running and the cursor is on `Client`'s declaration in `shared`, when usages are asked for, then those in `shared`, `svc-live` and `svc-copy` are listed by repository and file, each once, with `svc-copy`'s marked "through an installed copy" and none from inside that copy, and the list says that `svc-index` wasn't searched and why; given one repository's server fails, then the others' usages are listed and the failed one is named. | `tests/navigation.test.ts::F6 finds usages` (integration) |
| F7 | Back and forward follow every jump and every file shown, however it was opened, the last 200 places, and return to each place as it was last left; a closed tab opens again. | Given jumps from A to B to C, when the user goes back twice and forward once, then B is shown at the same line and scroll position; when they then jump to D, forward is unavailable. | `tests/ui/history.spec.tsx::F7 goes back and forward` (browser) |
| F8 | A user finds a file or a symbol by name across the workspace, and sees a symbol's type and documentation on hover, or with Command-I at the cursor. | Given the fixture with no file open, when `Client` is typed in symbol search, then `shared`'s class is listed with its repository; when a file name is typed in file search, then the file is listed; when the pointer rests on `Client`, then its signature is shown. | `tests/navigation.test.ts::F8 searches by name`, `tests/navigation.test.ts::F8 shows the signature on hover` (integration) |
| F9 | Every action works from the keyboard and is listed in the command palette. | Given no pointer, when a user opens Manage Workspaces, adds a folder there, switches the workspace, opens a file, jumps, asks for usages, goes back and builds a model, then each succeeds; and each is in the palette, with its shortcut if it has one. | `tests/ui/keyboard.spec.tsx::F9 works by keyboard` (browser) |
| F10 | A user builds a Python repository's model and sees what `mentalc` reported. | Given a copy of `examples/report-jobs` whose `.mental/` cache already holds every answer, when Build model is pressed, then its model is written, the button is Cancel while it runs, and each of the five diagnostics that has a place opens it; given a Rust repository, then there is no such button; given `mentalc` exits with 2, then its own message is shown; given a `pyproject.toml` with no project in it, then the app says there is no model. | `tests/build.test.ts::F10 builds a model` (integration) |
| F11 | A build never starts by itself, can be canceled, and its model is marked when it is out of date. | Given a build in progress, when it is canceled, then `mentalc` and every process it started have ended and the app says the build was canceled; given a finished build, when a source file is changed, added or deleted, or a package is installed, then the model is marked out of date and no build starts. | `tests/build.test.ts::F11 cancels and marks` (integration) |
| F12 | A missing or crashed tool is named with its fix, and the rest keeps working. | Given a language server that exits once, then it is restarted; given it exits again, then its error and a Restart button are shown while files still open; given no working `rust-analyzer`, then the message says how to install it. | `tests/servers.test.ts::F12 survives servers` (integration) |
| F13 | An open file follows changes on disk, and an unusual file never blocks the app. | Given an open file, when lines are added below the visible part, then the new text is shown at the same scroll position; given a file above 2 MB, then it opens without highlighting; given one above 20 MB or one that isn't text, then a message replaces it. | `tests/notices/changes.test.ts::F13 follows and limits files` (integration) |
| F14 | The interface runs in a plain browser, with no desktop code. | Given the interface served as a web page with a host that answers from recorded data, when the browser tests run, then they pass; and an import of Electron or Node from the interface fails the structure check. | `tests/ui/*.spec.tsx` (browser), dependency-cruiser rule |
| F15 | Adding and reading a repository runs none of its code and writes nothing to it. | Given an untrusted Rust repository whose Cargo configuration names its own script as the compiler, when it is added and its files are opened, then the script hasn't run and the app offers to trust it; given a trusted one with a build script, when it is navigated, then the build script hasn't run and no file in the repository has changed; given a trusted one with no `Cargo.lock`, then none is created and the message names `cargo generate-lockfile`. | `tests/servers.test.ts::F15 runs no repository code` (integration) |
| F16 | Workspaces are managed in a window of their own: create, rename, remove, and add, locate or remove folders. | Given a workspace with two folders, when it is renamed and one folder is removed in Manage Workspaces, then the main window shows both changes without a restart; when the workspace is removed and the removal confirmed, then it is gone from the list and no file in its folders has changed; when a new or renamed workspace gets the name of another one, then the app says that it is taken and asks for another. | `tests/ui/manage.spec.tsx::F16 manages workspaces` (browser) |
| F17 | The app opens the workspace used last, and another one is a switch away in the same window. | Given two workspaces, when the second is chosen in the switcher and the app restarts, then the second opens; given the last one was removed, or there is none, then Manage Workspaces opens. | `tests/workspace.test.ts::F17 opens the last workspace` (integration) |
| F18 | The app starts where the user left it: the window, the tabs, the active tab with its cursor, the history and the sidebar. | Given two workspaces with open tabs, a selection and a scrolled view in the active one, and a hidden sidebar, when the app is quit, or its process killed two seconds after the last change, and started again, then all of it is as it was and no search, build or untrusted repository's program has run; given one file was shortened and another deleted meanwhile, then the cursor is at the nearest place left and the deleted file is left out with a message; given a state file that is damaged, then the app starts without that state, says why, and the workspaces are all there. | `tests/restore.test.ts::F18 starts where the user left` (integration) |
| F19 | Following changes on disk never freezes the app, and never stops without a word. | Given the process that follows the folders is held still, when a repository is added and opened, then its files are listed and every other request is answered; given that process is killed, then it is started again and what changed meanwhile is shown; given it can't be kept running, then the app says that changes aren't followed. | `tests/notices/watch-process.test.ts::F19 follows changes apart` (integration) |
| F20 | A name's actions are found without knowing their shortcuts. | Given a source file, when the user right-clicks a name, then a menu offers Go to declaration, Find usages and Show signature, each with its shortcut, and each does what the shortcut does at that name; given a click where no name is, then the menu isn't shown. | `tests/ui/name-menu.spec.tsx::F20 offers a name's actions` (browser) |
| F21 | The packaged app can be given to someone else. | Given the packaged app, then its notices hold the license texts of every Rust crate built into `mentalc`, and none of its files holds a path of the home folder of the user who packaged it; given a crate whose license text can't be found, then packaging fails and names it. | `tests/mac-package.test.ts::F21 packages for others` (integration), by hand on a Mac |
| F22 | A file whose name isn't valid UTF-8 isn't left out without a word. | Given a repository that tracks a file whose name has the byte E9 in place of a character, then the tree and the file search show it with `\xE9` there, and it can't be taken for another file; when it is opened, then its text is shown, or, where the disk can't hold such a name, a message that says so. | `tests/tree.test.ts::F22 lists every name` (integration) |
| F23 | A save that never finishes doesn't hold a quit without a word. | Given a write that doesn't finish, when the app is quit, then after 10 seconds a message says what is stuck and offers to keep waiting or to quit without the last change; given the write finishes meanwhile, then the message goes and the app quits. | `tests/quit.test.ts::F23 asks about a stuck save` (integration) |
| F24 | What has the focus stands out only for a user of the keyboard, and quietly. | Given light or dark, when the source, a tab, a row, a button or a field is clicked, then no ring shows; when a button is reached with Tab, then it has a neutral ring with a contrast of at least 3:1 to what is around it; when the arrow keys move through a list, then the row they are on can be told from the open file's row; when a menu opened with the mouse closes, then no ring shows. | `tests/ui/focus.spec.tsx::F24 shows the focus quietly` (browser) |
| F25 | While Command is held, a name under the pointer that can be followed looks like a link. | Given a name with a declaration, when the pointer moves onto it with Command held, or Command is pressed while it rests there, then the name turns into a link and a click opens the declaration without asking again; when Command is released or the pointer leaves, then the link is gone; given a name without a declaration, then nothing changes; given the declaration itself, then a click lists its usages. | `tests/ui/name-links.spec.tsx::F25 shows names as links` (browser) |
| F26 | A Markdown file opens as a formatted page, with its source one press away. | Given a file with headings, lists, a table, a task list, a footnote, a callout and code, when it is opened, then each shows as such; when the source is asked for and left again, then the same place is in sight; given HTML, a script or a link with another scheme than `https:` in it, then nothing runs or opens; given a relative link, then that file opens and Back returns; given an image from the internet, then no server is contacted. | `tests/ui/markdown.spec.tsx::F26 shows Markdown` (browser) |
| F27 | Closing the last tab leaves the app open, and the shortcut for closing closes a tab, not the window. | Given two open tabs, when Command-W, on Linux Ctrl-W, is pressed twice, then both are closed and the window shows the page it has with no tab; when it is pressed once more, then nothing closes; when the app is quit and started again, then no tab is open; given Manage Workspaces is in front, when it is pressed, then that window closes. | `tests/electron.test.ts::F27 closes a tab, not the window` (integration) |
| F28 | Nothing scrolls sideways unless something is cut off there. | Given both windows at their smallest and a usual size, with every panel and list filled, when the user swipes sideways, then nothing moves but what has cut-off content to show; given a source file whose longest line fits, then its text doesn't move, and given one that is longer, then its end can be reached. | `tests/ui/overflow.spec.tsx::F28 stays in place sideways` (browser) |

## Design

### Words

| Word | Meaning |
|---|---|
| Workspace | A name and an ordered list of added folders. |
| Repository | An added folder. It is Python if its root has `pyproject.toml`, Rust if it has `Cargo.toml`, both if it has both, and plain files otherwise. |
| Library | A package a repository depends on, at the exact version installed for it. The language's standard library counts as one. |
| Trusted | The user has allowed the app to run Cargo and `rust-analyzer` in this Rust repository. |
| Link | A dependency of one repository on another in the same workspace. A link of a Markdown page is something else: an address in its text, to follow by a click. |
| Place | A file in a repository or a library, with a line and column. Source tabs, jumps, usages, history, search results and problems all hold places. |

The plan adds these to the glossary. Two added folders may overlap; a file belongs to the closest one.

### Where the code goes

One new TypeScript component, `app/`, with three parts:

| Part | Job | May import |
|---|---|---|
| `app/host/` | The contract: the requests the interface can make, the events it receives, and the schemas both sides check messages against. The types are derived from the schemas. | nothing else in `app/` |
| `app/ui/` | The interface: sidebar, tabs, source view, usages panel, palette, and Manage Workspaces. Two web pages, one for each window. | `app/host/` |
| `app/desktop/` | The Electron program: windows, files, workspaces, language servers and builds. It answers the contract. | `app/host/` |

- The interface uses CodeMirror 6 for source and React for the rest.
- Electron runs the page isolated and sandboxed, with no Node access and no network. The page reaches the desktop part only through the contract, and a file request is refused unless its place is in a repository of an open workspace or one of its libraries.
- Manage Workspaces is a second window with the same isolation. It loads the app's own second page, and the check of which pages may send requests admits exactly these two. A change to a workspace is sent to every open window as an event.
- The three parts are one component because they are built, tested and released together. A structure check keeps their imports as in the table.
- No Rust crate changes. The app runs `mentalc` as a program, so the crate graph (G1) and the ban on async runtimes (G16) are untouched.

### Workspaces, libraries and links

- Each workspace is one JSON file with a format version, in the app's own data folder. It is written beside its place and then renamed. A file that can't be read is reported by path and never overwritten. The app says at start when that folder can't be written, and stops. A second copy of the app on the same data folder quits and shows the first one's window.
- The data folder also holds which workspace was open last, in `last-workspace.json`, written when a workspace is opened. A failure to read it opens Manage Workspaces, with the message.
- The data folder also holds what F18 restores; see [State kept between starts](#state-kept-between-starts).
- Removing a workspace deletes only the app's own record of it, after a confirmation.
- Every path is made canonical, with symbolic links resolved, when it enters the app. ty was seen to miss usages otherwise.
- The tree leaves out `.git`, `.mental` and what Git ignores. The app calls Git with `core.fsmonitor` off, since a repository can set it to its own script. Outside Git, it leaves out `.venv`, `target` and `node_modules`. A byte of a name that isn't valid UTF-8 is shown as an escape such as `\xE9`. A Mac's own disk can't hold such a name, so a tracked file with one is listed also when it isn't on the disk. Backslashes that would make another name look the same are doubled. No language server is asked about such a file, and the app says so. On Linux, a change inside a folder with such a name shows once the window gets the focus.
- **Python libraries** are the packages installed in the repository's `.venv`; `uv.lock` says which are direct and which come from a local path. Without a `uv.lock`, `pyproject.toml` says which are direct. A member of a uv workspace uses the workspace root's `uv.lock` and `.venv`, as `mentalc` does. A `uv.lock` further up that doesn't name the repository as a member isn't used, neither for the list nor to open a file.
- **Rust libraries** come from `cargo metadata --locked --offline`, which neither downloads nor changes the lockfile. rustup and mise, where they stand in for Git, Cargo or rust-analyzer, are told to install nothing. If it fails, its message is shown, shortened and with passwords in URLs and values named like a secret, such as `token = "…"`, masked, with the command that fixes it: `cargo generate-lockfile`, `cargo fetch`, or rustup's for a missing toolchain or missing sources of the standard library.
- **Standard libraries** are the type stubs that ship with ty, or the real source where ty finds it, and the source in the Rust toolchain.
- **A library used from its folder** outside the workspace, such as an editable install, is read only once that folder is in the workspace. Its entry shows the folder's whole path with a button that adds it; the app takes the path from the environment at that moment, and adds nothing if it isn't the one shown, or if the folder is gone, takes in the home folder, isn't in a Git repository or is in the workspace already.
- **Links** come only from a local path in a repository's project files or environment that is a repository of the workspace or inside one. A package that only has the same name isn't a link, since nothing proves that it is the same project.

### State kept between starts

| Kept | What |
|---|---|
| For the app, in `main-window.json` | The main window's size and position, whether it was maximized or full screen, and the zoom level, which both windows share |
| For each workspace, in `view-states/<workspace>.json` | The tabs in order, each temporary or lasting, and the active one; for each tab its view, the cursor, the selection, the scroll position and the line at the top; Back and Forward with the position in them; whether the sidebar is shown, its scroll position, and the open repositories, folders and library sections in it; whether the source had the keyboard focus |

- **Not restored:** running builds, usages and name searches, dialogs, menus, the palette, half-typed text, and Manage Workspaces. They would start work nobody asked for, or show something out of its context.
- **When it is saved:** within a second of each change, and before the app quits, which waits for the last write as it does for every other. After 10 seconds it asks whether to keep waiting or to quit without the last change. A crash costs about the last second. Files are written like the workspaces, with a format version, and never into a repository. No source text is stored.
- **When it is read:** the last workspace's at the start, and another one's when it is first shown. The window doesn't wait for it: it waits only for its own size and place, for at most two seconds. The active tab is read first, then the open repositories are listed, after a second also if the tab isn't there yet; any other tab is read when it is first shown, and only a tab that was shown needs a language server. The sidebar is scrolled to its place once they are listed, at most five seconds after they were asked for, unless the user has used it by then. If the place isn't there, because a repository is missing or can't be listed, the sidebar is scrolled as far as it goes and the place is kept until the user uses the sidebar. The source gets the keyboard focus only at the start, if nothing else has it.
- **A state that can't be read** never stops the start. One that is damaged or has a newer format number starts empty, a message says why, and the next change writes the file again. So does the main window's position if the disk refuses it or doesn't give it within two seconds. The tabs of a workspace that the disk refuses, or doesn't give within two seconds, could be sound: a message says so, the app asks for them every two seconds after a refusal, and once they are there they join what was opened since. Until then the app saves nothing opened in that workspace and never writes over the file. If it can't be read for good, the user deletes it, as the message says, and what is open is saved. The message about the main window's stays at each start until the window is moved, resized or zoomed, which writes the file again. A write that fails is told once and tried again at the next change and when a window closes. A save of the tabs that the app refuses is sent again every two seconds, unless the workspace was removed.
- **What changed meanwhile:** a file that is gone is left out of the tabs and the history; a message names those that had a tab. The cursor goes to the nearest place that still exists, and a selection that no longer fits is dropped. A folder that is gone is closed in the sidebar. The tabs and open folders of a repository whose folder is missing or empty are kept, and come back once it is located or filled again. What belongs to a removed repository or workspace is dropped. A window whose display is gone opens on the nearest connected one, and is back in its place once the display is, unless it was moved, resized or zoomed since.
- **Limits:** a workspace's state keeps 200 tabs, 200 places in the history and 5,000 open folders in the files and as many in the libraries of each repository. The oldest beyond that aren't kept; the active tab always is.

### Following changes

- One separate process watches the folders of all open repositories, because starting or ending a watch can block a process for many seconds while macOS is busy. The app itself never waits for the system there, so a change can be shown late but the app stays usable.
- A list waits at most a second for its watch. If the watch starts later, the repository is read again then, so that no change in between is missed.
- If that process ends unexpectedly, or gives no sign for two minutes while it has something to do, the app starts it again and reads the followed repositories anew. Each time a window gets the focus, the app asks it for a sign, so that one that is stuck with nothing to do is found too. If the new one ends or gets stuck too before it has worked for a minute, the app says for each open repository that its changes aren't followed; listing it again tries once more.
- It ends with the app, also when the app crashes. If macOS holds it at a crash, it ends as soon as macOS lets it go on.

### Navigation

- Each Python repository gets its own `ty server`, and each Rust repository its own `rust-analyzer`. A server starts when an open file, a symbol search or a usages request first needs it, and stops after ten minutes with no tab open and no request, or sooner while more than 8 `ty` or 3 `rust-analyzer` servers run. Until all the servers a search needs are ready, it shows the results so far and names the repositories still loading. A symbol search that needs more servers than the app keeps asks the others in turn, once the typing has paused for a second. File search finds the files the sidebar lists, without the libraries. Both list the best 100 and count the rest.
- The app ships the `ty` version `extract` is built with, so the app and the model agree; the two change together. `rust-analyzer` comes from the user's machine, since it belongs with their Rust toolchain. The app uses the one on `PATH`, or a program the user picks. It counts as working only if `--version` succeeds in the repository's folder.
- **Trust.** Cargo and `rust-analyzer` obey configuration inside the repository, which can name any program to run. So for each Rust repository the app asks once before starting either. Until then its files open with highlighting, but it has no libraries, links or navigation. Python needs no such yes, because ty only reads files.
- `rust-analyzer` starts only after `cargo metadata --locked --offline` succeeds, and gets `--locked` and `CARGO_NET_OFFLINE=true` too, so it neither writes a lockfile nor downloads. Build scripts and procedural macros stay off.
- A library file is answered by the server of the repository it was opened from.
- **Jump:** the server's answer is a file and a position. If that file is a copy installed from the path of a repository of the workspace, the app looks for the same module and qualified name in that repository and opens it there, marked "through an installed copy", with that copy one click away. If it isn't there, the installed copy opens. What the installer recorded decides which repository a copy is from: a folder, or none for a clone or an archive. Only without a record do the lock file and the project's sources decide. If the folder of that repository is gone or known not to answer, the installed copy opens at once and the page says why.
- **Usages:** the app asks the repository that declares the symbol, then each repository that depends on it, directly or through others, or that overlaps it. If the first server can't find the declaration, up to two other repositories that use the file look for it. The declaration itself isn't listed. The panel lists 10,000 usages and counts the rest. If the dependent uses the declaring file itself, the app opens that file in the dependent's server and asks there. If it uses a copy, the app asks at the matching name in the copy. Results found through a copy are marked "through an installed copy", since the copy can be older than the source. A repository that depends on a package with the name of the declaring repository's package, but without a path to it, isn't searched, and the panel names it and says why. If its files have a path to a folder around the declaring file but its installed copy is from elsewhere, the panel says that and gives `uv sync`. One whose path leads to another added repository uses other code and isn't named. One case has no word: if the declaring repository's own project files don't have the package, as with a folder that is in no uv workspace, the app doesn't know its name, so a repository that shares only that name isn't named. Results inside the copy itself are dropped, because the declaring repository already gave them. Results appear as they arrive and are merged by place.
- **Usages of a library's symbol** are asked of every repository of the workspace that has the library, at the same file inside the package. Where the version differs, the symbol is found by name and the results are marked "matched by name".
- **Menu of a name:** a right-click on a name in the source, or on macOS a click with Control held, opens a menu with the three actions on it. The click moves the cursor to the name. Comments, strings, numbers and keywords have no menu; in a file without highlighting, and in the body of a Rust macro, every word has one, also a keyword. It works by keyboard once it is open, and closes on Escape, on a click elsewhere, when the source scrolls or its text changes, and when the window changes its size or loses the focus. While it or a list of declarations is open, a hover shows no signature.
- **Names as links:** with Command held, on Linux Control, the app asks for the declaration of the name under the pointer, once for as long as the pointer stays on it, and shows the name as a link when there is one. Only a language server that is ready is asked. An answer is dropped once the text, the cursor, the scroll position, a file, a server or the workspace changes. After a change of a file, a server or the workspace the name is asked for again while the key is held, at most every 100 ms, and the link stays until the new answer; a click before it asks for itself. A failure shows nothing, and the click explains it. No link shows while a mouse button is down, and a click follows a name only if the press began on it. The same click or F12 on a declaration lists its usages, since the user already is where a jump would lead. A name that is assigned again has several declarations, so its list shows.
- Usages inside libraries aren't searched, and the panel says so. A whole module and a file of Python's own library can't be searched from, and the message says what to do instead. A name declared in a function is searched only in its own repository and the one searched from, and for a Python parameter the panel says when uses elsewhere can be missing.
- Several declarations for one name are shown as a list. No answer is shown as no answer.
- A jump, hover or search has 10 seconds after its server is ready, and usages have 60 seconds per repository. A server has 120 seconds to become ready. While it loads, the app says so.

### Markdown

- `.md` and `.markdown` files open as a formatted page: a view beside the code reader, chosen in the one place where further views will join. A button in the page's header and Command-E switch to the source and back at the same place. The choice belongs to the tab and is restored with it. A jump to a line shows the source. Command-F on a page opens its source at the same place, with the search.
- It shows GitHub's Markdown: headings, emphasis, lists, task lists, quotes, callouts, tables, footnotes, rules, links and code, with Python and Rust colored. HTML in a file shows as text. The front matter, which starts with a key and its colon, shows as plain text above the page. A table is as wide as its longest line, so no text is left out. Select All selects the page alone while the page has the focus.
- **Links** to a heading scroll there. A relative path opens that file if it is in the workspace, or for a library's file in that library, by the checks for every other file, and is a step of Back and Forward. `#L10` leads to that line of the source. `https:` opens in the user's browser, by a click or a key only, and not with a user's name or password in it or above 8,000 characters. Where a link leads shows before the click. Nothing else opens, and what doesn't open says why.
- **Images** are files of the workspace or the library, up to 20 MB, in PNG, JPEG, GIF, WebP or SVG, told by their first bytes, and an SVG only as an image, so that nothing in it runs. A page shows up to 1,000 images, 100 MB together and 100 million pixels each. An SVG shows if it copies its own parts up to 100,000 times. Under reduced motion all of them stand still, also when the setting changes while the page is open, and one that can't be drawn still says so. One from the internet isn't loaded, since a file could then make the app contact a server: its text and a link show instead.
- A file above 2 MB opens as source, with a message. So does one of more than about 100,000 parts (words in bold, cells, list items and the like, and also changes between scripts, symbols, and long text beyond ASCII, which take long to lay out), one whose repeated addresses are too long together, and one that takes longer than 10 seconds to read. What is nested more than 16 deep shows as its source inside the page.

### Building a model

- Build model runs `mentalc build --json` in the repository's folder, with `mentalc`'s own default for who answers its questions. The app ships the `mentalc` built from the same commit.
- One build runs at a time per repository. `mentalc` prints nothing until it ends, so the app shows that it is running and for how long.
- When it ends, the app reads one diagnostic per line and lists them all, in `mentalc`'s order. `mentalc` doesn't print how serious each is, so the list doesn't either. A diagnostic's place is its own file and lines, or else the anchor of the record it names. One with neither is listed without a place.
- Exit code 0 or 1 shows the list; 1 is headed as errors in the project. Any other exit shows `mentalc`'s message.
- A build runs until it ends, however long that takes.
- Cancel takes effect only from one second after the build was started, so that a double click doesn't stop it. It ends `mentalc` and every process it started that is still in its process group. The earlier model normally stays. A stop during the final renames can leave a mixture, so after a cancel, or an exit code other than 0 or 1, the model is marked "may be incomplete" until the next build that ends with 0 or 1.
- The app shows "no model" when `.mental/model/` holds no records, which is also how some builds with exit code 1 end.
- When a build starts, the app records its inputs in its own data folder: the size and time of each Python file and `.pyi`, `pyproject.toml`, `uv.lock`, `.python-version`, the README and `.venv/pyvenv.cfg`, and of each installed package the name, the version, and the size and time of its `RECORD`. The Python files of a package that is installed in place count too, as far as they can be read, unless its folder holds the home folder, which the app never goes through on its own, or holds the repository and isn't in its workspace. A build whose inputs can't be recorded doesn't start. The app looks at most about once a second while files change. A repository that is located in another folder takes its record along. The model is out of date once any of them differs, appears or is gone. For a workspace member, that includes the root's files.
- A model built outside the app is shown with its date and "built outside the app", with no claim that it is current. So is one written in a terminal after a build in the app ended. A model that can't be read says so, and why.

### Failures

| Failure | What the user sees |
|---|---|
| Folder missing | It stays listed and marked; the mark opens Manage Workspaces, which has Locate and Remove |
| Folder can't be read | It stays listed with its trust; a problem names it and says to make it one you can open |
| No `uv.lock` of its own or of a workspace it is a member of | The libraries as far as `pyproject.toml` and `.venv` tell, and, when `.venv` or a library is missing, the command `uv lock` |
| No Python environment | Files as usual, and the command `uv sync`; the app never installs anything |
| `uv`, `claude` or `rust-analyzer` missing or not working | Which one, how to install it, and for `rust-analyzer` a button to pick another program; everything that doesn't need it works |
| Rust repository not trusted | Its files, and a button to trust it |
| Server crash | One automatic restart, then its error and a Restart button |
| Crates that Rust's standard library needs aren't downloaded | The server stays ready; a problem names the command that fetches them, and has Restart |
| Server slow, or one repository fails during usages | The other results, with the unfinished repository named |
| Build fails or is canceled | `mentalc`'s message or "canceled", and the "may be incomplete" mark |
| Open file deleted | The tab stays, marked as deleted |
| The process that follows changes ends | It is started again and the repositories are read anew; if the new one ends or gets stuck too before it has worked for a minute, a problem on each open repository says that its changes aren't followed |
| Saved state damaged, or can't be written | The app starts without that state and says why; when it can't be written, one message, and another try at the next change |
| A save doesn't finish while the app quits | After 10 seconds a message names the file, and offers to keep waiting or to quit without the last change; it goes when the save finishes |
| Message that doesn't fit the contract | An error naming the request; the app keeps running |

An app started from the Dock doesn't get the terminal's `PATH`, so the app asks the user's login shell for it once, with a 5-second limit, and falls back to the usual install folders.

### Look

The [design language](../../design-language.md), with the values it gives for the app.

- The window belongs to the open workspace. There is no title bar: the top row, 40 px high, holds the window's own buttons, the sidebar's buttons and the tabs, and drags the window.
- Left to right: a narrow strip of icons for actions, the sidebar with the repositories' trees, and the tabs. The sidebar can be collapsed. The open tab joins the page under it.
- Each tab has a header with back, forward and the file's path. A small status piece sits at the bottom right.
- Repositories whose folders have the same name are told apart by as much of the end of their paths as differs, such as `work/api` and `personal/api`. A link in the sidebar leads to its repository there.
- The palette finds a command by parts of its words in any order, and after those by the initials of its words, so that `bm` finds Build model.
- Shortcuts follow the letter printed on the key, or its position on layouts without Latin letters. Back and Forward also have a pair that works on every layout.
- The switcher at the bottom of the sidebar names the open workspace, lists the others and opens Manage Workspaces. Creating a workspace, and adding, locating and removing a folder live only there, but for the button at a library used from its folder; in the main window a missing folder is marked, and the mark opens Manage Workspaces at that folder. Open workspace in Manage Workspaces closes that window; switching in the main window leaves it open. Removing the open workspace closes the main window, and removes the trust given in it. Closing the last window quits the app.
- Closing a tab never closes the window. Back then leads to the file that was closed, also when no tab is left, and opens it in the temporary tab; what was forward stays. Command-W, on Linux Ctrl-W, closes the open tab and does nothing when there is none, so that pressing it again and again can't end the app. In Manage Workspaces, which has no tabs, it closes the window. Shift-Command-W, on Linux Ctrl-Shift-W, closes either window, as its close button does.
- Only content that is cut off scrolls. A source file scrolls sideways when a line is longer than the view, and nothing gives way under a swipe.
- Manage Workspaces shows each folder's path with the home folder as `~`.
- The panel on the right, for usages and problems, stays closed until something needs it. The list of server problems opens with the first one. Once the user has closed it, a server that keeps failing only changes the mark at the bottom right.
- **Focus is quiet.** The cursor alone shows that the source has it. Only a single control reached by the keyboard gets a ring, in a neutral color; a text field gets a neutral border, a list marks the row that the keyboard is on, and nothing larger is framed. After a use of the mouse no ring shows.
- Light and dark follow the system.
- The code reader is the first of several views. Later ones open in the same tabs, so no other part of the window assumes that a tab holds source code.

### Tests

- Tests of the desktop part run the real `ty`, `rust-analyzer`, `cargo` and `mentalc` on the fixture; failures are forced with small stand-in programs that exit, hang or print broken output.
- Interface tests run in a browser, with a host that answers from recorded data. A contract test checks both hosts against the same schemas.
- One end-to-end test starts Electron on the fixture, jumps from `svc-live` to `shared` and goes back.
- Messages from servers and `mentalc`, and workspace files, are outside input and get property-based tests.
- CI stays on Ubuntu, with a virtual display for Electron. The packaged macOS app is checked by hand on a Mac before a release.

### First step of the plan

Measure before building: ty on a large Python repository, four servers at once, and jumps into Python's standard library. If four servers use more memory than a 16 GB Mac can spare, the plan changes when servers stop, not what the user sees.

## Decisions

Chosen by the user:

- **Source code before the model.** The earlier viewer started from the model, which was too complex to follow.
- **Electron.** Tauri and GPUI were built and measured too. GPUI was fastest, but its web support isn't ready to carry shared views; Tauri drew at half the display's rate.
- **Python and Rust** in version one.
- **Views come right after version one:** first the view interface with two very different model views, then the browser bundle, then comparisons for pull requests. A view is a web package that says what it can show, gets its data, the selection and the theme from the app, and has no file or network access. No kind of view, such as a diagram, is built into the design.
- **Workspaces are managed apart from the main window,** which belongs to the open workspace.
- **The code reader is one view of several.**
- **The look:** the layout above, system fonts, Lucide icons, and as app icon a square with rounded corners, filled edge to edge with yarn, its M darker.
- **Builds start only on request,** because they use the user's Claude Code allowance.
- **The app starts where it was left.** Everything that can sensibly be restored is, and it is saved safely before the app exits (approved by the user on 2026-12-27).
- **Folders are watched by a process of their own,** so that a slow macOS delays changes but never freezes the app (approved by the user on 2026-12-27).
- **The tree and the searches leave out `.mental`,** because a build writes files there by the thousand (approved by the user on 2026-12-27).
- **More inputs make a model out of date:** stub files, a remade environment, a package installed again, and a package installed in place from another folder (approved by the user on 2026-12-27).
- **mise is told to install nothing** where it stands in for Git, Cargo or `rust-analyzer`, so that listing or trusting a repository downloads nothing (approved by the user on 2026-12-27).
- **A menu on a name** offers its actions, since a shortcut alone isn't found (approved by the user on 2026-12-27).
- **Line numbers darker than in the mockup,** muted text at 86%, so that they stay readable (approved by the user on 2026-12-27).
- **The palette lists only what can be done at the moment,** and shows a shortcut only for the actions that have one (approved by the user on 2026-12-27).
- **A folder is added, and only a dependency is a link,** so that the word has one meaning (approved by the user on 2026-12-27).
- **Only a path connects two repositories,** in links, jumps and usages, never a name alone, so that a connection is never wrong (approved by the user on 2026-12-27).
- **Back and Forward follow every file shown,** not only jumps, so that Back leads to where the user just was (approved by the user on 2026-12-27).
- **Focus is quiet, a name under the pointer shows as a link while Command is held, and Markdown shows formatted** (asked for by the user on 2026-12-27).
- **Closing the last tab keeps the app open,** with no tabs, as at a first start (asked for by the user on 2026-12-27).
- **Nothing scrolls sideways without need** (asked for by the user on 2026-12-27).
- **Three packages read Markdown:** `mdast-util-from-markdown`, `mdast-util-gfm` and `micromark-extension-gfm`. They give a structure that the app draws itself, so that HTML in a file never runs (approved by the user on 2026-12-27).
- **A build has no time limit,** because a big repository can take long; the user cancels one that hangs (approved by the user on 2026-12-27).
- **The package holds every license and none of the builder's paths,** so that it can be given to others (approved by the user on 2026-12-27).

Settled while writing, as proposals the user can change:

- **Language servers as separate programs,** not ty inside our own process. Rust needs a client anyway, and a crash can't take the app down.
- **One yes per Rust repository** before Cargo or `rust-analyzer` runs in it, because the repository's configuration can make them run its code.
- **Build scripts and procedural macros stay off,** even in a trusted repository. On this repository the same 265 usages were found either way, and it was ready in 2 seconds instead of 38. Code that macros generate can't be navigated.
- **One component with three parts,** not three components.
- **React** for the interface around the source view: it is widely known, and later views can still use anything.
- **Servers start when first needed and stop after ten idle minutes.** rust-analyzer used 1.6 to 1.9 GB on this repository.
- **The size limits and time limits** in F13 and Navigation.
- **The app is built locally** and signed for that machine only. Publishing it is a later decision.

## Depends on

- **The editable-install bug in `mentalc`.** A repository that uses another one of the workspace through an editable install builds, but its calls into the other aren't recognized. It is fixed as its own bug fix before F10 ships.
- **The user's yes to these project changes,** made with `/alpha:update` when the plan starts: the `app` component on the TypeScript stack, the app's product requirement, and an exception to T19 for tests that start servers or Electron and take over a second.
- **Product areas still open:** accessibility, data, observability and performance. Accessibility and performance bear on version one the most.

## Out of scope

- Showing the model, the view interface, and any model view.
- A verifier in the interface, planned for later.
- Split tabs, a settings page, and a light and dark switch.
- The browser bundle and pull request comparisons.
- In Markdown: editing, math, diagrams written as text, and links in double brackets.
- Editing code, and sharing workspaces between people.
- Languages other than Python and Rust.
- Usages inside libraries, and code generated by Rust macros or build scripts.
- Progress inside a build and how serious each diagnostic is, which need a change to `mentalc`.
- Publishing, notarizing and updating the app.
