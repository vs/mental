# `mentaldbg`: guidelines

**Status: Built with milestone 7** ([feature spec](../alpha/features/2026-12-12-milestone-7-debugger/specification.md)). The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`mentaldbg` steps a run of the model for a person in the terminal and for an agent through MCP, on one journaled session per project (spec 13). The session is the journal `.mental/session.jsonl`; its state is computed from the journal, never stored.

**It never:** changes the model; depends on `mentalc` (it spawns `mentalc` for the agent's tasks, as a process); steps or searches a run itself, since `mentalvm` does both as a library; writes outside `.mental/session.jsonl`, `.mental/session.lock` and the run files `save` names.

## Module layout

```text
mentaldbg/
  src/
    lib.rs          the public API: `Cli`, `execute` and `By`, for main.rs and the tests
    journal.rs      Entry, By, Action: the journal's text, parsed and written; pure
    session.rs      the state, folded from the entries; the verbs, breakpoints, choose and flip; pure
    command.rs      each action defined once, its result and its text; the listings' paging; pure
    index.rs        `.mental/model/`'s records by ID, for `ls`, `show` and resolving IDs; pure
    mcp.rs          JSON-RPC 2.0, a line in, a reply out; pure
    cli.rs          the journal, the session lock, the terminal, `mentalc` spawned, stdout   [edge: fs, process, stdio]
    main.rs         thin CLI: the current directory, the error, the exit code                [edge: stdio]
    fixture.rs      the unit tests' corpus models and the claim witness; compiled only for tests
  tests/            cli.rs, mcp.rs, terminal.rs, r8.rs, crate_graph.rs, setup.rs,
                    project/ (a temporary project of `mentalvm`'s corpus),
                    console/ (a terminal and an MCP server the tests drive)
```

The layout follows the feature spec's "Where the code goes", milestone 7 built it all: `journal.rs`, `session.rs`, `index.rs`, `command.rs`, `mcp.rs`, `cli.rs` and `main.rs`, with the actions `history`, `open`, `where`, `level`, the moves (`next`, `step`, `finish`, their `back-` forms and `goto`), navigation (`cd`, `ls`, `show`), breakpoints (`break`, `breaks`, `delete`, `continue`, `back-continue`), `state`, flipping (`choices`, `choose`, `flip`), running, searching and saving (`run`, `search`, `save`), and notes (`note`, `notes`), served over MCP by `mentaldbg mcp` with `mentalc`'s task tools (`task_next`, `task_submit`) and at the terminal, `mentaldbg` alone, whose poller reads the journal without the lock; and `fixture.rs`, the unit tests' corpus models.

## Dependency allowlist

| Kind | Crates |
|---|---|
| workspace | `mentalvm` (load, replay, step, levels and search, as a library); `model` (its IDs and level kinds) |
| normal | `serde`, `serde_json` (the journal's entries, the results as JSON, MCP's messages); `schemars` (each action's input schema for MCP, added with the MCP server) |
| normal, used by the binary | `clap` (derive: each action's arguments), `anyhow` (what failed and how to fix it) |
| dev | `proptest` (the journal reader on any bytes, every entry's round trip), `tempfile` (temporary projects), `toml` (the crate graph test reads each member's `Cargo.toml`) |

No async runtime and no MCP crate ([G16](README.md#g16-banned-weight)): MCP is one JSON message a line over stdio. No `mentalc` dependency, by [G1](README.md#g1-fixed-crate-graph), which `tests/crate_graph.rs` holds.
