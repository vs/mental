# 9. Stage 4: what the LLM adds

**Status: Decided** for the task protocol, ledger and cache; **Proposed** for the narrowed list of tasks.

## 9.1 Tasks

| Task | The LLM is given | It answers | Checked by |
|---|---|---|---|
| **vocabulary** | docs, identifiers, the schema, routes | **terms** with a sense, each anchored to code | the anchored symbol exists |
| **name** | a predicate, a state, an entity or a move, with its code and the glossary slice | a display name | the glossary term is used; the name's nouns match what the thing reads, writes or decides (**name truth**, F-L4) |
| **summarize** | one provided port: its full behavior, its obligations, pack summaries of what it calls | **input classes** and **summary cases**, each case a guarded path over existing predicates and nodes | coverage (every obligation appears), guard algebra (cases cover everything and do not overlap), **summary agreement** with the full graph |
| **group** | packages and call-graph clusters | names for components | every function stays in exactly one box |

What the LLM may not do: drop an obligation, declare a branch impossible, invent an ID or a predicate, write a lifecycle. A name is generated once and stored with its record, never regenerated on rebuild (F-L3).

A **compile unit** is one provided port. Units are compiled bottom-up along the call graph, so each summary builds on those beneath it.

## 9.2 Checks and repair

A failed check produces a **repair** task naming exactly what failed. After a fixed number of failed repairs the build fails. It never writes a model with the LLM parts missing.

## 9.3 LLM backends

Every LLM step is a **task** that `mentalc` writes and a backend answers. Prompts, answer shapes, checks, repairs and the cache stay in `mentalc`, so an answer is judged the same way whichever backend gave it. The build is a state machine with two operations, `next_task()` and `accept(task, answer)`; backends are synchronous.

| Backend | How it works | Use |
|---|---|---|
| **`agent`** (default) | the user's coding agent pulls work: `mentalc task next` returns a task, `mentalc task submit` returns the answer and gets a repair or the next task. Also offered as two fixed MCP tools. No session file: the state is the cache and the ledger | everyday local builds; needs no API key |
| **`api`** | `mentalc` calls an LLM API itself | automated builds |
| **`replay`** | answers come only from stored answers; a miss is an error | tests, CI, `--offline` |

`local` and `agent-cli` backends are Later. A missing or failing backend fails the build (P9).

## 9.4 Ledger and cache

- **The call ledger.** Every LLM call, repairs and failures included, appends one line to `calls.jsonl`: role, backend, the LLM and how its identity is known, the prompt template with version and hash, task and answer hashes, the records produced, checks, cost. Each LLM-written record points to its call.
- **The cache key is content:** the role, the template's hash, the answer schema's hash and the hashes of the exact input slices. The LLM's identity is never in the key. Only accepted answers are cached, checks re-run on every hit, and every miss is explained.
- After a code change only units whose inputs changed are recompiled.

Part of the [specification](../specification.md).
