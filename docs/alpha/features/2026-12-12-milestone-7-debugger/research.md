# Milestone 7: debugger, research

Date: 2026-12-12

Milestone 7 ([14.2](../../../specification/14-version-one.md#142-milestones)) is the debugger: sessions, the terminal debugger and MCP tools, `mentalc task next` and `task submit` among them. It serves R8: "Given the witness, when a person steps it in the terminal debugger and an agent through the MCP tools, then both see the same step at each point." What stays decided for it is in [13](../../../specification/13-mentaldbg.md): a session is one loaded model with its runs, breakpoints and focus, and the terminal, the agent and a later viewer attach to the same one; the terminal debugger navigates the model by ID like a file system, runs a scenario, breaks on a state condition, steps both ways, flips a choice and shows the run at another level; every command also works one at a time with `--json`, and every listing has a limit and a cursor.

## 1. The code today

### mentalvm's library

- **Public surface** (`mentalvm/src/lib.rs:15-27`): `load`, `ModelFiles`, `FILES`, `Program`; `initial`, `enabled`, `fire`, `is_preemption`; `Config`, `Choice`, `Fired`, `Outcome`; `Step`, `Event`, `render`; `RunFile`; `explore`, `Bounds`, `reproduce`, `Verdict`; `cli`.
- **Loading** does no I/O: `load(&ModelFiles)` (`load.rs:236`); the file reader is private (`cli.rs:143`). `Program`'s fields are `pub(crate)` (`load.rs:72-84`), and it keeps no names, summaries or anchors, so a `show` has nothing to print from it.
- **Configuration** is `Clone + Ord` (`step.rs:58-70`) with every field `pub(crate)` and no accessors. Activations sit behind `Arc` and are cloned on write (`step.rs:62`, `step.rs:685`), so a clone is cheap; a whole configuration is about 18 KB by the code's own note (`search.rs:285-291`).
- **Stepping** from outside works today: `initial`, then `enabled` and `fire` (`step.rs:275-379`), as `mentalvm/tests/report_jobs.rs:18` does. The bounds filter `offered` is `pub(crate)` (`search.rs:386`), and the walker that follows a run file and gives each choice its verdict is private (`replay.rs:96-220`).
- **State at a step** is visible outside only through `Step.events`: reads with values, inserts, writes, commits with from and to, sends, locks, waits (`trace.rs:27-99`).
- **Level tags** come from `levels::project` (`levels.rs:65`), which reads the whole step list: a step joins the move that closes next (`levels.rs:91`) and an activation's class depends on whether it ended (`levels.rs:115`). A step's tags can change as later steps arrive: step 10 of the claim corpus is tagged `…-commit-1|…-commit-2` in one witness and `…-commit-2` in another (`mentalvm/tests/corpus/bug/claim`, `search.snap`).
- **Folding** (`fold`, `levels.rs:432`) and the run check (`levels.rs:217`) are `pub(crate)`.
- **Determinism**: the same model and bounds give byte-identical run files (`mentalvm/tests/determinism.rs:1-15`).

### The model's IDs

IDs are paths, `<system>/<kind>:<slug>/…`, with an entity as a bare slug (`model/src/id.rs:1-4`), and the type has `parse`, `child`, `parent` and `kind` (`id.rs:195-239`). Nothing indexes children, so an `ls` scans the record files; nodes live inside `behavior.jsonl` records. Real IDs from the claim corpus: `reports/worker`, `reports/api/port:create-report`, `reports/db/store:report/var:status`, `reports/worker/beh:generate-report/move:callee-s-commit-0`, `reports/level:goal`.

### The task protocol

`mentalc task next` and `task submit` are `TaskAction` (`mentalc/src/cli.rs:48-65`), dispatched in the public `mentalc::run` (`mentalc/src/lib.rs:98-132`) to a private `task` (`lib.rs:161-218`) that reruns stages 1 to 3, ty included, then settles rounds over the cache and ledger. It is stateless: no session file. The `--json` form is `{task, role, subject, prompt, schema}`, or `{task: null, message}` (`cli.rs:70-124`). Each maps to one MCP tool.

### The witness

`mentalvm search` writes witnesses to `.mental/runs/` (`mentalvm/src/cli.rs:267`); none are committed. The claim corpus (`mentalvm/tests/corpus/bug/claim`) gives three claim witnesses, `DONE->RUNNING` (19 choices), `FAILED->RUNNING` (20) and `RUNNING->RUNNING` (16); spec 12.6 and `mentalvm/tests/corpus.rs:118-138` use the 19-step one, and it runs in normal CI. The real report-jobs claim race is 23 choices with one preemption (`mentalvm/tests/report_jobs.rs:288-317`) and needs `RUN_SLOW_TESTS`, `uv sync` and about 45 s and 10 GB a search.

### The crate graph and the deleted debugger

- Spec 3 says `mentalc` and `mentalvm` never depend on each other and `mentaldbg` depends on neither ([spec 3](../../../specification.md#3-three-tools)); G1 fixes the edges `model <- extract <- mentalc` and `model <- mentalvm` (`docs/guidelines/README.md:74-79`). Stepping exists only in `mentalvm`, so a separate `mentaldbg` that steps runs contradicts spec 3 as written.
- The first `mentaldbg` (PR #37, deleted in `be7fdee` and merged with PR #40, 2026-12-08) was a viewer of milestone 1 records, served to a browser over std `TcpListener`; it had no stepping, session or MCP, since `mentalvm` did not exist. The owner asked to drop it as useless.
- The workspace has no async runtime and no JSON-RPC crate: 309 packages, the only HTTP client blocking `ureq` (`cargo tree --offline --target all -i`).

## 2. Sharing one session

| Option | Seen in | Costs | Rules out |
|---|---|---|---|
| A process owns the session; clients connect over a socket | lldb `protocol-server start MCP` with the `lldb-mcp` stdio bridge ([lldb](https://lldb.llvm.org/use/mcp.html)); DAP multi-session ([DAP](https://microsoft.github.io/debug-adapter-protocol/overview.html)); Jupyter kernels ([messaging](https://jupyter-client.readthedocs.io/en/latest/messaging.html)); Chrome DevTools since 63 ([blog](https://developer.chrome.com/blog/new-in-devtools-63)) | a process lifecycle (start, discovery, shutdown); arbitration of two clients at once, which lldb leaves undefined; state lost when it crashes; sockets differ by platform (Rust's Windows `AF_UNIX` is unstable, [std](https://doc.rust-lang.org/src/std/os/windows/net/stream.rs.html)); live push is easy | a one-shot `--json` command with no server running |
| A session file; each one-shot command reads it, recomputes and writes it back | git's index and `index.lock`; `mentalvm`'s own `.mental/runs/.lock` (spec 12.7); rr's `-g N` and Spin's `-jN` as stateless step addresses ([rr](https://github.com/rr-debugger/rr/wiki/Usage), [spin](https://man.archlinux.org/man/spin.1.en)) | a lock and a whole-file write (temp file and rename, already the house pattern); an open terminal goes stale when the agent moves, so it re-reads before each prompt; each command recomputes; a crash leaves the file as the state | live push without polling; interrupting a long command |
| The agent types into the person's terminal | tmux MCP servers ([mcp-tmux](https://pypi.org/project/mcp-tmux/)) | the agent reads screen text, not JSON, and races the person's keys; what is on screen goes to the agent; needs tmux | `--json`, cursors, an agent with no person present |

MCP's 2026-07-28 revision makes the protocol itself stateless: a server "MUST NOT rely on prior requests over the same connection", and state that spans calls is referenced by an explicit identifier passed on each request, an unknown one answered as an `isError` result ([basic](https://modelcontextprotocol.io/specification/2026-07-28/basic/index), [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)). A stdio server is a subprocess of its client ([stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)), so the person's terminal and Claude Code's server are two processes in every design; what they share lives outside both. The session-file option fits this and the stateless protocol directly.

## 3. Stepping backwards

Debuggers of native code keep checkpoints because re-execution is costly: rr forks one in under 10 ms ([rr paper](https://ar5iv.labs.arxiv.org/html/1705.05937)), UndoDB keeps at most 35 ([Undo](https://docs.undo.io/Snapshots.html)). Interpreters with a pure step function replay from the start: Elm's debugger replays messages ([Elm](https://elm-lang.org/news/time-travel-made-easy)), P replays a `.schedule` file ([P](https://p-org.github.io/P/old/advanced/debuggingerror)), the TLC debugger steps back to any predecessor ([TLA+](https://docs.tlapl.us/using:debugger)). Here a run is (model, binding, schedule, edits) and the witness is about 20 choices, so a position is a number and stepping back is re-firing the schedule's prefix; no checkpoint is needed.

## 4. Tools for agents

- Tool granularity varies: lldb's MCP has one `command` tool and session tools ([lldb](https://lldb.llvm.org/use/mcp.html)); debug-gym one pdb tool taking a command string ([paper](https://arxiv.org/html/2503.21557v1)); mcp-debugger 28 tools, one per operation, keyed by a session id ([repo](https://github.com/debugmcpdev/mcp-debugger)). No study compares the two.
- A debugger helps a strong model: in debug-gym, pdb raised Claude 3.7 Sonnet on SWE-bench-Lite from 37.2% to 48.4% ([paper](https://arxiv.org/html/2503.21557v1)).
- Anthropic's guidance: consolidate tools, paginate and truncate with sensible defaults, write errors that say what to do ([writing tools](https://www.anthropic.com/engineering/writing-tools-for-agents)). Claude Code warns above 10k tokens a result and caps it at 25k (`MAX_MCP_OUTPUT_TOKENS`), saving a larger one to a file ([Claude Code MCP](https://code.claude.com/docs/en/mcp)).
- SWE-agent: a 100-line window beat 30 lines and the whole file; search stops at 50 results and asks for a narrower query ([SWE-agent](https://arxiv.org/html/2405.15793v3)). This is the spec's "every listing has a limit and a cursor".

## 5. Breaking on a state condition

Model checkers reuse their specification language for conditions: the TLC debugger breaks on a TLA+ expression, the Toolbox trace explorer evaluates expressions at each state ([TLA+ debugger](https://docs.tlapl.us/using:debugger), [Toolbox](https://dl.tlapl.us/tlatoolbox/doc/model/executing-tlc.html)); Spin's guided simulation filters only by step count ([spin](https://man.archlinux.org/man/spin.1.en)). None uses a separate small `field == value` language, so a condition costs them an expression evaluator. Here the model already has guards (`model/src/guard.rs`) and state variables with machines, so a condition can be a state variable and a state, or a transition, without a new language.

## 6. MCP in Rust

| Option | Costs | Rules out |
|---|---|---|
| `rmcp` 3.13.0, the official SDK (Apache-2.0, edition 2024, MSRV 1.88, [repo](https://github.com/modelcontextprotocol/rust-sdk)) | tokio is required; with `server`, `transport-io` and `macros`, 73 crates, 28 new to this workspace (resolved in a scratch crate, nothing downloaded); four major versions since March 2025 | the workspace's blocking, runtime-free stance |
| Other crates: `rust-mcp-sdk` 2.1.0, `pmcp`, `turbomcp`, `tower-mcp` | all async, `rust-mcp-sdk` with tokio `full` | the same, and following the reference SDK |
| Hand-rolled over stdio, on serde, serde_json and schemars, which the workspace has | JSON-RPC 2.0, one message a line; `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`; about 150 lines for the 2025-11-25 protocol, about 250 with 2026-07-28's `server/discover`, `_meta` and `resultType` (estimates; [par-term-mcp](https://docs.rs/crate/par-term-mcp/0.1.0/source/src/lib.rs) is 508 lines with its tools); we follow spec changes ourselves | nothing structural |

Claude Code 2.1.346 probes a stdio server for 2026-07-28 with `server/discover` and falls back to `initialize` on any error; a server that exits on the probe may not be probed again for 7 days, so an unknown method gets an error reply, never an exit ([Claude Code MCP](https://code.claude.com/docs/en/mcp)). A project registers a server in `.mcp.json` (`claude mcp add --scope project`); a plugin ships one in its own `.mcp.json`. Tool failures are `isError` results, not JSON-RPC errors; `structuredContent` with an `outputSchema` carries JSON and should repeat as text ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)).

## 7. What a debugger needs that does not exist

1. A place for stepping code that spec 3 and G1 allow: a `mentaldbg` that depends on `mentalvm`'s library, the session inside `mentalvm`, or a stepping protocol on the `mentalvm` binary. Each changes spec 3, G1 or both.
2. Read access to a configuration: rows by store, activations at their node, channels with queued and held messages, locks.
3. A public walker that follows a run file one choice at a time with its verdicts, and the bounds filter.
4. Level tags for a prefix of a run, since a step's tags read later steps.
5. Positions and history: a step number, stepping back by re-firing, flipping a choice.
6. A break condition and where it is read.
7. A model index for `ls` and `show`, joining the records `FILES` leaves out (names, terms, anchors).
8. The session's form and how two clients share it.
9. An MCP server over stdio, with `task next` and `task submit` among its tools; `task` reruns stages 1 to 3 on every call, so each MCP call takes a build's first half.
10. A fixed witness for R8's acceptance: the claim corpus's 19-step `DONE->RUNNING` witness runs in CI; report-jobs' own needs the slow environment.

## 8. What the design reuses

- The walker that follows a schedule and then the first offered choice, the non-preempting one first, is `replay::run` (`mentalvm/src/replay.rs:57`); the bounds filter is `search::offered` (`mentalvm/src/search.rs:386`).
- Each step's instance at a level is folding's `key` (`mentalvm/src/levels.rs:600`): the goal instance at the outcome and goal levels, the activation at the activation level, the activation and its run of moves (`a1.2`) at the move level; none for a redelivery below the goal level.
- The explorer starts only from `initial`: `explore` calls `walk(program, bounds, Mode::Search)` (`mentalvm/src/search.rs:209-241`), so search from a position needs an entry that takes a configuration and a schedule prefix. A `Config` carries its budgets (`mentalvm/src/step.rs:65`), so bounds hold across the cut.
- `.mental/runs/` is guarded by an OS lock, `File::try_lock` on a lock file never removed (`mentalvm/src/cli.rs:483-498`); the OS releases it when the process dies, so no lock goes stale.
- G1 names a tidy test `crate_graph` as its enforcement (`docs/guidelines/README.md:79`), and G2 one named `no_foreign_reexports`; neither exists (`grep -rn crate_graph --include=*.rs` finds nothing).
- The claim corpus's witness comes from searching `mentalvm/tests/corpus/bug/claim/model` with its `bounds.json`, as `mentalvm/tests/corpus.rs:91` does; nothing is committed under `.mental/runs/`.
