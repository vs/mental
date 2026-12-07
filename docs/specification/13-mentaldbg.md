# 13. `mentaldbg` and the viewer

**Status: Decided** for the session and the terminal debugger; the viewer's form is open.

- **The session** is one loaded model with its runs, breakpoints and focus. The terminal, the coding agent (through MCP tools) and the viewer attach to the same session.
- **The terminal debugger** navigates the model by ID like a file system (`cd reports/worker`, `ls`, `show`), runs a scenario, breaks on a state condition, steps forwards and backwards, flips a choice, and shows the same run at another level. Every command also works one at a time with `--json`; every listing has a limit and a cursor.
- **A view shows a cut, not a level:** high everywhere, opened where something is wrong, with support steps folded behind a count. Nothing ever hides an error, an assumption or a non-atomic move.
- **The snapshot** is everything a viewer knows about one model, made by `mentaldbg`'s core ([specification](../alpha/features/2026-11-29-model-viewer/specification.md)):
  - **One tree of nodes.** A record's node has the record's ID as its key. A derived node stands for what no record describes and says so; its key holds a `#`, which no ID can. Derived nodes are the system, a source file, a module of the repository, the standard library, and a target that a site names.
  - **Where nodes lie.** A build unit lies under the system; a pin and a file under their build unit; a site under the file its anchor names. An external target lies under its pin or under the standard library, and a repository target under its module.
  - **Edges** run from a site to the target it resolves to. An unresolved site has no edge and carries its reason.
  - **Each node carries** its fields, its anchor with a status ([7.3](07-model.md#73-anchors)) and its diagnostics. A diagnostic that names no record goes to the file it names, else to the system.
  - **The text** of every anchored file is in the snapshot, so code shows with no further read.
  - **A model that does not read gives no snapshot:** a missing file, another format version, a line that is not canonical, or a record that needs one the model lacks stops it, with the file and the fix.
- **`mentaldbg serve`** hands one project's files to the viewer and builds no snapshot itself: the core does that in the browser, as it does for a folder dropped on the page.
  - It listens on 127.0.0.1 only, answers only requests whose `Host` is `127.0.0.1:<port>` or `localhost:<port>` and whose `Origin`, when there is one, is a page of its own, and answers only `GET`.
  - `/api/project` gives the files of `.mental/` the core reads and every file an anchor names, by path, with the project's absolute directory and a **revision**.
  - An anchored file is read only when its path is relative, holds only plain names and, links followed, lies inside the project; one that is absent, outside or not text is left out, so its anchors are broken.
  - `/api/revision` gives the revision alone: one line per served file with its length and modification time, so a rebuild and an edit of an anchored file both change it.
  - Every other path is a file of the built viewer, `/` being its `index.html`; a name that starts with a dot is never served.
  - With no `.mental/`, no viewer folder, or a port that is taken, it exits 2 and says what to run.
- **The viewer's trace half** is designed after the terminal debugger works, in its own study ([trace visualization](../research/trace-visualization/report.md), [script rendering](../research/script-rendering/report.md)). Its fixed requirements: zoom in space, time, message layers and data; values shown as classes; an example value always labelled as an example; a hypothetical record never shown as fact.

Products (Mental for Claude Code, Mental for Codex, Mental Desktop) are thin shells over the three tools and never contain their own compiler, interpreter or format.

Part of the [specification](../specification.md).
