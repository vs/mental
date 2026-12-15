# 13. `mentaldbg` and the viewer

**Status: Built** (milestone 7, 2026-12-13): the session, the terminal debugger and its MCP server. The viewer is Later (owner choice, 2026-12-08): the first one was deleted, and its form is open.

- **The session** is one loaded model with its run, breakpoints and focus. The terminal, the one-shot command and the coding agent (through MCP) act on the same session, so a person and an agent are interchangeable on it.
- **The terminal debugger** navigates the model by ID like a file system (`cd reports/worker`, `ls`, `show`). It runs a scenario, breaks on a state condition, steps forwards and backwards, flips a choice, and shows the same run at another level. Every action also runs alone as `mentaldbg <action>`, with `--json` for one JSON object. Every listing has a limit and a cursor.
- **A view shows a cut**, which mixes levels: high everywhere, opened where something is wrong, with support steps folded behind a count. Nothing ever hides an error, an assumption or a non-atomic move.
- **The viewer** is designed after the terminal debugger works ([research](../findings.md#r-research)). Its fixed requirements: zoom in space, time, message layers and data; values shown as classes; an example value always labelled as an example; a hypothetical record never shown as fact.

Products (Mental for Claude Code, Mental for Codex, Mental Desktop) are thin shells over the three tools and have no compiler, interpreter or format of their own.

## 13.1 The journal and the session

- **The journal.** A project's session is kept in `.mental/session.jsonl`, one JSON entry a line: its `seq`, `by` (`person` for the terminal and the one-shot command, `agent` for an MCP call) and the action that changed the session. A line that does not parse, including a last line cut short, is refused with its line and column and the advice to delete that line. So is a `choose` or `flip` journaled at a step other than the open run's position there, which only a hand-edited journal holds. `mentaldbg` never truncates the journal.
- **The session's state** (the open run, the position, the level, the run's notes, the breakpoints and the focus) is computed from the journal on each action and never stored. Each action is one process, with no server, and the terminal polls the journal to show the other side's entries. An action holds an OS lock on `.mental/session.lock` while it reads the journal, computes, and appends one line in one write, so a person and an agent acting at once each get their own `seq`. An action that cannot take the lock within 5 s says another `mentaldbg` holds it.
- **What carries over.** The breakpoints and the focus belong to the whole journal and carry over a new `open`, `run`, `search --open` and a fork. The position, the level and the notes belong to the run. A new run starts them over, and a fork by `choose` or `flip` keeps only the notes at steps up to the one it forks at. `history` still lists every entry.
- **Listings** give at most 50 items, or `--limit`, and a cursor when more remain. The hint after a page, such as `more entries remain: list them with --since <seq> --limit <n> --cursor <c>`, repeats the listing's own narrowing and limit. A limit of 0, or a cursor that is not where a listing stopped, is an error that says to list again without it. With `--json` a listing is a page `{"items": [...], "cursor": "..."}`.
- **Exit codes.** An action exits 0 when it succeeds and 2 after `error:` and what to do. It exits 1 when a move, `choose` or `flip` lands on the step that ends the run in a violation (a model gap, a deadlock, an illegal write or a zero-time cycle), or when a `continue` no breakpoint stopped reaches the run's end. A move that changes neither the position nor the level prints `already at step 19 of 19` (`{"already": {"position": 19, "length": 19}}`), exits 0 even on a violation's step and journals nothing. A refused action journals nothing either.
- **No run, or a stale one.** With no run open, `where`, `level`, the moves, `continue`, `back-continue`, `state`, `choices`, `choose`, `flip`, `search`, `save`, `note` and `notes` say "no session" and how to `open` one, naming the `.json` files in `.mental/runs/`. When the model was rebuilt since the run was opened, all of them except `notes` refuse and say to `open` a run again. `open`, `run`, `history`, `notes`, `cd`, `ls`, `show`, `break`, `breaks` and `delete` still work.

## 13.2 Actions

Each action takes `--json`. "J" says whether it is journaled.

| Action | Does | J |
|---|---|---|
| `open <run file>` | replays a run file, such as a witness in `.mental/runs/`, on the current model; starts at step 0 at the model's top level | yes, with the run's name, the model's hash, bounds and schedule, so the session does not depend on the file |
| `run` | opens a fresh run as `mentalvm run` makes one with no run file, within the acceptance bounds, named `run` | yes |
| `where` | the run, the position, the run's length and the level, then the line of the instance holding the position's step, folded over the steps so far as `mentalvm replay --level` prints it; at the effect level, the step's trace line | no |
| `level <kind>` | sets the level to `outcome`, `goal`, `activation`, `move` or `effect`, then prints as `where` | yes |
| `next`, `back-next`, `step`, `back-step`, `finish`, `back-finish`, `goto <n>` | move by instance completion (below) | yes |
| `cd [<id>]`, `ls [<id>] [--limit] [--cursor]`, `show [<id>]` | walk the model's IDs as a tree (below) | `cd` when the focus changes |
| `break <condition>`, `breaks`, `delete <n>` | set, list and remove breakpoints (below) | `break`, `delete` |
| `continue`, `back-continue` | go to the nearest step after, or before, the position where a breakpoint holds, keeping the level | yes |
| `state [--store <id>] [--activation <name>] [--limit] [--rows-cursor] [--activations-cursor]` | what the run holds after the steps to the position (below) | no |
| `choices [--limit] [--cursor]`, `choose <k>`, `flip` | list the step's alternatives and fork the run (below) | `choose`, `flip` |
| `search [--open <k>] [--limit] [--cursor]` | search from the position (below) | `--open` |
| `save <path>` | writes the run as a run file `mentalvm replay` reads | no |
| `note <text>`, `notes [--limit] [--cursor]` | pin a note to the position; list the run's notes | `note` |
| `history [--since <seq>] [--limit] [--cursor]` | lists the journal's entries after `--since`, one a line as `<seq> <by> <action as JSON>`; nothing with no journal yet | no |
| `mcp` | serves the actions over MCP (13.3) | no |

**Opening.** `open` refuses a run that does not replay as it was made, naming each choice that is `infeasible` or `diverged` and how many matched. It also refuses a run whose chain of messages (each sent by an activation of the one before) is deeper than the journal reads back, with the advice to step through the current session instead; `search --open` and `save` refuse such a run too. At step 0, `where` says nothing has fired and shows the first choice offered. At a step no instance holds (a redelivery), it says so. A level the model lacks is refused, naming the levels it has and why, as `mentalvm replay --level` does.

**Moving.** At a level, each step belongs to an instance (a goal, an activation or a move, as `where` names them); at the effect level each step is its own. An instance completes at its last step in the run. Moving follows completion order over the whole run, so it shows the race as it ran, and passes over a redelivery.

- `next` goes to the first completion at the level after the position, or the run's end when there is none; `back-next` to the last one before it, or 0.
- `step` and `back-step` do the same one level down and show the run there; at the effect level they stay.
- `finish` goes to the completion of the instance one level up that holds the position's step, when that is after the position, else to the next completion one level up. `back-finish` goes to the step before that instance's first step or, when no instance holds the step, to the last completion one level up before the position. At the top level, `finish` goes to the run's end and `back-finish` to 0. Moving up or down skips a level the model lacks.
- `goto <n>` goes to step n, from 0 to the run's length; past it, it is an error that gives the range.

**Navigating.** `cd`, `ls` and `show` read `.mental/model/` (once its `format.json` names this build's format) and `.mental/anchors.jsonl`. They need no run open. An ID is a path from the focus: `..` goes up and a leading `/` starts at the root. A whole ID such as `reports/unit:reports/fn:main` is taken as written when the path from the focus reaches no ID.

- `cd` goes to the ID, or to the root with none, and prints `at /<id>`.
- `ls` lists the IDs directly under an ID or the focus (at the root, the systems). Its hint is `more IDs remain: list them with ls /<id> --limit <n> --cursor <c>`.
- `show` prints an ID's kind, its name, the cases of its summary and its anchor. An ID with no record of its own is an error that says to `ls` it.

An ID the model lacks is an error naming it and up to 10 nearest IDs (by longest shared prefix), saying to `ls` the focus. It is named as typed when the text matches the model's IDs further than the path from the focus does, and otherwise as the path from the focus reaches it: from `/reports/worker`, `cd reports/wrk` names `reports/wrk`, and `cd zzz` names `reports/worker/zzz`. A focus a later build no longer has makes `ls` and `show` without an ID an error naming its nearest IDs. With no model, or one in an older format, they say to run `mentalc build`; with one in a newer format, to build `mentaldbg` from the same checkout as `mentalc`. A line of the model that is no record is refused with its file and line.

**Breakpoints.** `break` takes four conditions. It reads IDs from the focus as `cd` does and journals them whole. No condition holds at step 0.

| Condition | Holds at a step that |
|---|---|
| `<variable> = <value>`, as `break var:status = DONE` after `cd reports/db/store:report` | gives some committed row's variable the value, which no row had before. Missed on a last step that ends the run in a zero-time cycle or at the configurations cap, since `mentalvm` keeps no configuration for that step |
| `<from>-><to>` or `<variable> <from>-><to>`, as `break 'DONE->RUNNING'` (quoted, since `>` redirects in a shell) | commits that change, or ends the run in an illegal write of it, for any tracked variable or the one named |
| a node or move ID | runs that node, or whose move instance holds that move |
| `violation` | ends the run in one |

Text in none of the forms is refused with the forms. A word ending in `-`, which an unquoted `->` leaves, is refused with the advice to quote it; `A->B->C` with the forms of one transition; an ID the model lacks with its nearest IDs; an ID of the wrong kind with its kind and the one needed (a `state_var` for `=` and a named transition, an ID directly under a behavior for an ID alone).

`breaks` lists the breakpoints numbered from 1 as `<n> <condition>`, or `no breakpoints` (`{"breaks": [{"number": 1, "condition": {...}}]}`), unpaged. `delete <n>` prints `deleted <n> <condition>` (`{"deleted": {"number": n, "condition": {...}}, "breaks": [...]}`) and lists the rest, numbered again from 1; a number no breakpoint has is refused with the list. `break`, `breaks` and `delete` need no run open. `continue` with no breakpoint ahead goes to the run's end and exits 1 there, even when the run ends normally or at a cap. `back-continue` with none behind goes to 0 and exits 0.

**State.** The first line is `state after step <n> of <length>`, then one line for each:

- committed row: `row <store> <row>: <variable>=<value>, ...`;
- live activation: `activation <name> <port> at <node>`, with `, waiting` when it waits for a lock or an outside call, and `; pending <row> <variable>=<value>, ...` for its uncommitted writes;
- wire with messages: `channel <port>: queued <m>, ...; held <m>, ...`;
- lock: `lock <row> held by <activation>`.

A step can end the run with no configuration after it (a violation, a zero-time cycle or the configurations cap). At such a step, `state` shows the state after the step before and how the run ended, in `mentalvm`'s sentence: `state after step 18 of 19; step 19 ended the run, leaving no state after it: the run ends in illegal write status DONE->RUNNING by ...`. At the cap the sentence names `mentalvm search`'s `--max-configurations`, as `mentaldbg` has no such flag.

`--store` lists only that store's rows, and `--activation` (a name such as `a2`) only that activation; the other list, the wires and the locks stay whole. Only `--store` reads the model's index. A store the model lacks is refused with its nearest IDs, an ID that is no store with what it names, and a name no live activation has with the live ones: `no live activation is named a9 at step 14; name one that is: a2, a3`. Rows and activations page apart, each with its own cursor. The hint, such as `more rows remain: list them with state --store /<id> --limit <n> --rows-cursor <c>`, repeats the narrowing, the limit and the other cursor. A cursor not where its list stopped is refused, naming its flag. With `--json`: `position`, `length`, `after`, `ended` when a step ended the run, `rows` and `activations` as pages, `channels` and `locks`.

**Choices and forks.** `choices` lists the choices the run's bounds offer for the step after the position, as `mentalvm search` offers them. After a line `choices for step <n+1>, after step <n> of <length>:` comes one choice a line as `<k>: <trace line>`, the run's own as `<k> (the run's): ...`. A choice that returns to a configuration the run passed shows the zero-time cycle it ends in. With `--json`: `position`, `length`, `items` with `number`, `choice`, `line` and `own`, and `cursor`.

`choose <k>` fires that choice after the run's first n steps, then takes the first choice offered each time within the run's bounds, and lands on the step it fired, at the same level. The run is then named `<name> forked at <n>`, journaled as `{"choose": {"k": 2, "step": 11}}`. `flip` is `choose` of the first choice other than the run's own (`{"flip": {"step": 11}}`). A number no choice has is refused with the choices, and a `flip` where only the run's own choice is offered says so. At the run's end, all three say how the run ended and to go back first; at the depth cap they name `mentalvm search`'s `--max-depth`.

**Search.** `search` searches every ordering the run's bounds allow from the position, keeping the run's choices up to it. It prints `searched from step <n> of <length> within the run's bounds: explored <c> configurations and <t> transitions, at most <d> choices deep`, then one line a violation, `<k>: <violation>: <m> choices`. Each witness is the run's first n choices plus the path found. It is not minimized, as the minimizer could drop choices of the prefix the person stands on. With no violation, `search` prints `no violation within the run's bounds`. When a cap stopped it, it prints `the search stopped at the run's --max-depth bound before it explored everything`, naming that cap's flag. From step 13 of the claim witness it lists the write `DONE->RUNNING`. Its hint is `more violations remain: list them with search --limit <n> --cursor <c>`. With `--json`: `position`, `length`, `configurations`, `transitions`, `max_depth`, `exceeded` when a cap stopped it, `items` with `number`, `violation`, `line` and `choices`, and `cursor`.

`search --open <k>` opens violation k's run, named `<name> searched from <n>: violation <k>` and journaled as an `open` of its schedule. A number no violation has says how many there are. The search holds no lock, so when the journal changed meanwhile, `search --open` refuses and says to search again. `run` and `search --open` land on step 0, never a violation, and exit 0.

**Save and notes.** `save <path>` writes the run (every step's choice and how it ended) to a path from the project's root and prints `wrote <path>`. The path must not exist: `mentaldbg` never overwrites a file. `note` pins its words, joined by one space, to the position, prints `step <n>, by <by>: <text>` (`{"step": n, "by": "person", "text": "..."}`) and journals `{"note": {"step": 14, "text": "..."}}`. It refuses a note of no words with its usage, a word of only spaces with the advice to give its text, and a control character with the advice to give the note on one line. `notes` lists the open run's notes in the order taken, or `no notes`, with the hint `more notes remain: list them with notes --limit <n> --cursor <c>`.

## 13.3 The MCP server

`mentaldbg mcp` serves the actions to a coding agent over stdio, MCP protocol 2025-11-25: JSON-RPC 2.0, one message a line each way. It answers `initialize` (with the tools capability), `ping`, `tools/list` and `tools/call`.

| Input | Reply |
|---|---|
| any other method, `server/discover` included (Claude Code probes it before falling back to `initialize`) | error -32601 |
| a line that is not JSON | -32700 |
| a message that is no request, an `id` of `null` included | -32600 |
| a `tools/call` without a tool's name | -32602 |
| a notification (no `id`) | none |

Each action is a tool of the same name, such as `where` or `back-next`. Its input schema's properties are the action's arguments, named as its flags with `_` for `-` (`rows_cursor`): a value as a string or a number, a list of words (`note`'s `text`) as an array. An optional `project` names the project's root, relative to the server's working directory, which is the default. A call runs the action as `mentaldbg <action> --json` does, by the same rules, lock and journal, with `by` `agent`. Its result holds the terminal's text as `content` and the JSON object as `structuredContent`, with `exit_code` added (1 where the command line exits 1, else 0). An unknown tool, arguments the schema refuses (with that schema) and an action that fails each give an `isError` result with the message and what to do. The server answers the next line after each.

Two more tools hand the tasks of `mentalc build --llm agent` ([9.3](09-llm.md#93-llm-backends)) to the agent. `task_next` runs `mentalc task next --json`. `task_submit` takes `task`, the task's hash, and `answer`, the answer's JSON text, and runs `mentalc task submit --json -- <task>` with the answer written to stdin. Both run in the call's project with the `mentalc` on the server's `PATH`, return `mentalc`'s JSON object as `structuredContent` with no `exit_code`, and journal nothing. Each of these gives an `isError` result saying what to do: no `mentalc` on the `PATH`, one that cannot run in the project, a non-zero exit (carrying `mentalc`'s stderr), output that is no JSON object, and a `mentalc` still running after 15 minutes (which is killed) or whose child still holds its output then.

The server exits 0 at the end of its input or when its client stops reading, and 2 when its input cannot be read or a reply cannot be written. `mentaldbg mcp --json` is refused with exit 2. `examples/report-jobs/.mcp.json` registers it for Claude Code, as `claude mcp add --scope project mentaldbg -- mentaldbg mcp` writes it.

## 13.4 The terminal

`mentaldbg` with no action is the terminal debugger in the current directory. Its prompt shows the run, the level, the position, the run's length and the focus, as `.mental/runs/w.json outcome 0/19 />` and a space. While no run's place can be shown (no model, no run open, or the model rebuilt since the `open`), the prompt is `mentaldbg>` and a space. Each line, split on whitespace, is an action as the command line takes it, run by `person`; a blank line prompts again. `help` lists the actions and `quit`. An action's error prints as `error: <message>`, a line that is no action (or is `mcp` or `--json`) prints the parser's error, and the terminal goes on either way. `quit`, the end of input or a reader that stops reading end it with exit 0. Input that cannot be read or output that cannot be written end it with exit 2, as does `mentaldbg --json` before it prompts.

Every 200 ms, without the lock, the terminal reads the journal's complete lines and prints each entry another process appended as `<by>: <action> -> step <n>`, such as `agent: next -> step 19`. That is the action as typed, without a note's or fork's step, and the position after it; `-> step` is left out when no run's place can be shown. While it waits at the prompt, it ends the prompt's line first and prompts again after. An action in progress holds the output, so lines never mix. Its own entries, known by their `seq`, do not print again; another person's do. A journal it cannot read or parse prints its error once, until it reads again. On start it prints nothing the journal already holds. A journal cut short, as when a line is deleted to go on, is followed from its new end.

Part of the [specification](../specification.md).
