# 13. `mentaldbg` and the viewer

**Status: Later** (owner choice, 2026-12-08). The first model viewer and its `mentaldbg` core were deleted; what follows is what stays decided for when this part is built again: the session and the terminal debugger. The viewer's form is open.

- **The session** is one loaded model with its runs, breakpoints and focus. The terminal, the coding agent (through MCP tools) and the viewer attach to the same session.
- **The terminal debugger** navigates the model by ID like a file system (`cd reports/worker`, `ls`, `show`), runs a scenario, breaks on a state condition, steps forwards and backwards, flips a choice, and shows the same run at another level. Every command also works one at a time with `--json`; every listing has a limit and a cursor.
- **A view shows a cut, not a level:** high everywhere, opened where something is wrong, with support steps folded behind a count. Nothing ever hides an error, an assumption or a non-atomic move.
- **The viewer** is designed after the terminal debugger works, in its own study ([trace visualization](../research/trace-visualization/report.md), [script rendering](../research/script-rendering/report.md)). Its fixed requirements: zoom in space, time, message layers and data; values shown as classes; an example value always labelled as an example; a hypothetical record never shown as fact.

Products (Mental for Claude Code, Mental for Codex, Mental Desktop) are thin shells over the three tools and never contain their own compiler, interpreter or format.

Part of the [specification](../specification.md).
