# 9. Stage 4: what the LLM adds

**Status: Decided** for the task protocol, the backends, ledger and cache, and for the three tasks of milestone 4 (owner choice, 2026-12-09).

## 9.1 Tasks

| Task | The LLM is given | It answers | Checked by |
|---|---|---|---|
| **vocabulary** | the README; the provided ports, the stores and their state variables, with their anchors; and, whole, each source file one of those anchors stands in | **terms** with a sense, each anchored to a quote of whole lines | the quote is whole lines of the file it names; no two terms share a slug |
| **name** | entities, ports, state variables, predicates or moves, with their anchors and the glossary | a display name for each | the phrases of terms and code names it says are in what the record reads, writes or decides (**name truth**, F-L4) |
| **summarize** | one provided port's full behavior: its nodes and edges, the predicates its nodes decide, and the anchors of the behavior and those predicates, with the glossary | **summary cases**, each case a guarded path over existing predicates and nodes | coverage (every reached node appears), guard algebra (cases cover everything and do not overlap), **summary agreement** with the full graph |

A task shows an anchor without its line numbers, so code added above a behavior doesn't change its summary's key. A summary task doesn't yet get the summaries of the handlers it calls: report-jobs has no calls between handlers, and they come with the first fixture that has some.

The **group** task, which names components from packages and call-graph clusters and is checked by every function staying in exactly one box, comes with levels in milestone 6: nothing reads component boxes before then. **Input classes** (characteristics) come with milestone 5's drivers, their one consumer: no record says yet which predicates a port's input decides.

What the LLM may not do: drop an obligation, declare a branch impossible, invent an ID or a predicate, write a lifecycle. A name is generated once and stored with its record, never regenerated on rebuild (F-L3).

A **compile unit** is one provided port. Units are compiled bottom-up along the call graph, so that once callee summaries are sent, each summary builds on those beneath it.

## 9.2 Checks and repair

`mentalc` walks each behavior once and builds, as a reduced ordered BDD, the condition `reach(n)` under which each node n is reached and the condition `leave(w)` under which the behavior is left each way w; `feasible`, their disjunction, is the condition that some exit is reached. Each way of leaving is a distinct exit: returning, on an edge out with no exception; raising the exception of a `raise` no fact names, on a `raise` edge out; and raising each exception of a `raises` edge out, one exit per exception. The BDD's variables are the behavior's predicates in ID order. A condition's true edge is taken under its predicate and its false edge under its negation; a loop's `iterate` edge under its `turns` predicate and its `done` edge under the negation; the k-th `raises` edge of a node, counted in the ID order of their predicates with edges that have no predicate last, under its predicate and none of the earlier ones, and the edge always taken under none of them. A loop counts as zero or one turn: an edge back into a loop goes where the loop's `done` edge goes. A `raises` edge whose node decides no predicate for it, as a call node's, gets a variable of its own that no guard can name, written `<node ID> raises <module>.<name>` in an assignment.

| Check | Rule (g is a case's guard) |
|---|---|
| Guard algebra | `feasible ⇒ g₁ ∨ … ∨ gₖ` and `feasible ∧ gᵢ ∧ gⱼ = false` for i ≠ j. The otherwise case, whose guard is empty, stands for `feasible` and none of the others; a summary has at most one |
| Witness | `feasible ∧ g ≠ false` |
| Agreement | for each effect, call or exit node n: in `reaches` iff `feasible ∧ g ⇒ reach(n)`, absent iff `feasible ∧ g ∧ reach(n) = false`; anything between fails. For each way of leaving w, `feasible ∧ g ⇒ leave(w)` or `feasible ∧ g ∧ leave(w) = false`: paths that leave differently never share a case |
| Coverage | every node some path to an exit reaches is in some case's `reaches`; a condition, loop or handler node only where `feasible ∧ g ∧ reach(n) ≠ false` |
| IDs | a case's name has an ASCII letter, and no two names give the same slug; a guard is in canonical form (the failure gives the canonical text) and names only the behavior's predicates; `reaches` holds only the behavior's node IDs |

A case's ID is its behavior's ID with `case:` and the slug of its name. Every failure names the check, the case when one is to blame, and a concrete assignment of every variable from the BDD (for a split, one assignment on each side), and says how to fix the answer.

A term and a name are checked on their own:

| Check | Rule |
|---|---|
| Vocabulary | a term has an ASCII letter, and no two terms give the same slug; its quote, less one trailing newline, is whole lines of the file it names, and its anchor is the quote's first match there |
| Names | a name has an ASCII letter; each phrase of a term or of a code name that the name says, and that some record's footprint holds, is held by the record's footprint |

A word is a `-`-separated part of a slug, and a phrase is the slug of a term or a code name. A name says a phrase when the phrase's words stand in a row in the name's slug, so the code name `updated-at` makes neither "at" nor "updated" a checked word on its own. A footprint holds a phrase when it has every word of it. A phrase no record's footprint holds can't be checked, so it passes: the term "queue" in "Queue a new report". Words match whole: there is no stemming, so "orders" does not match "order". The code names are those of the stores, the fields (by their state variables' slugs) and the ports. A provided port's code name is its own slug; a required port's is the store or configuration it reaches, the provided ports of the entry it starts, or the literal it names. A record's **footprint** is the words of its own ID and of what it touches:

- an entity: its stores, and its ports' footprints;
- a port: its code names, with the state variables of the store it reads or writes, since stage 3 records the row a port touches but not which of its fields; and what its behavior's nodes reach, or for a required port what its effects reach;
- a state variable: its field and store;
- a predicate: what the nodes that decide it reach;
- a move: what its nodes reach.

A node reaches what it stands for, the predicates it decides, the ports it goes through or starts (their code names and state variables, as for a port), and the state variables its transitions write, with the values they write. A failure names the term or the record and the phrases at fault, and says how to fix the answer.

Every answer is also checked as a whole:

| Check | Rule |
|---|---|
| Schema | the answer reads as its task's answer schema |
| IDs | a names answer names each record its task lists once, and no record it doesn't list |

A failed check produces a **repair** task naming exactly what failed. A call that gives no answer (a refusal, an answer cut off at `max_tokens`, a schema the backend gave up on) counts as a failed answer, and its task is asked again. Every call after a unit's first is a repair, the retry of a call that gave no answer included, and the build's last line counts them. A unit gets 3 repairs, a number fixed in the code: once its fourth answer fails too, it is **unchecked**, and the build fails (exit 1) with one diagnostic per unchecked unit that quotes its last failure:

| Code | On |
|---|---|
| `term-unchecked` | the system, for the vocabulary; no name or summary is asked |
| `name-unchecked` | the record |
| `summary-unchecked` | the behavior |

A stage 4 is written whole or not at all: the build never writes a model with the LLM parts missing. Nothing is lost, since accepted answers stay in the cache.

## 9.3 LLM backends

Every LLM step is a **task** that `mentalc` writes and a backend answers. Prompts, answer shapes, checks, repairs and the cache stay in `mentalc`, so an answer is judged the same way whichever backend gave it. The build is a state machine with four operations. `ready_tasks()` returns every task whose inputs are ready, which is one **round**, and none once every unit is accepted or unchecked. `accept(task, answer)` checks one answer and returns each item that passed, under its cache key with its own part of the answer, and every failure; each unit that failed is asked its repair in the next round. `fail(task, reason)` counts a call that gave no answer against each unit of its task. `finish()`, after the last round, returns the names, summaries and terms, or the unchecked units' diagnostics. `accept` does no I/O: the driver writes the cache and the ledger from what it returns. A unit is the vocabulary, one record's name or one behavior's summary, and each unit is its own task, except that names can be packed: a backend says how many names it asks in one call, one unless it says more, and the driver packs each round's first-asked names into tasks of that many. A packed answer is split per name, and each name is checked, accepted, repaired and cached on its own: a name the answer leaves out is repaired alone while its neighbors are accepted, and an ID the task does not list fails the IDs check and costs no name a repair. The packed call is one attempt with one ledger line, which lists every unit it asked, its tokens and cost counted once. A repair is always asked alone. A stage 3 with no record to name and no behavior to summarize asks nothing, not even the vocabulary, and its `term.jsonl` is empty. A round holds every unit whose callees are all summarized, and the repairs of the round before; backends are synchronous and answer a whole round before the next one is asked for. A backend that stops partway through a round (exit 2) hands over the calls it made before, which are logged and cached first, so a rerun asks only from the call that failed on.

Every task is first looked up in the cache, and a cached answer is checked again as a fresh one would be. One that passes settles its unit without a call. One that fails is a miss, explained in the build's output, that counts no try: its unit is asked its task again. When the cached vocabulary fails, the terms whose anchors still hold are kept: the vocabulary task shows them in a `<kept-terms>` section, the answer gives only terms to add, and the accepted vocabulary is the kept terms followed by the answer's. A kept term stands as it is: a term the answer repeats word for word is the kept one, as when a replayed answer gives the whole vocabulary, and a term with a kept term's ID but other words fails the vocabulary check. A term is dropped only when its anchor breaks: when the answers adding to the kept terms fail their last repair, the vocabulary is the kept terms alone, its names and summaries are asked with them, and the build warns `term-addition-unchecked` on the system, quoting the last failure and naming the vocabulary's cache entry to delete to ask for more terms. That accepted vocabulary is cached like any other, so the next build reuses it while its anchors hold.

A task carries only its input slice: the LLM needs no access to the repository, so tasks need no agent loop and no tools. Under `agent-cli` and `api` each call starts from a fresh context and puts what is stable first (the system prompt, the template, the glossary slice and the answer schema) and the unit last, so that prompt caching serves the shared prefix. A repair repeats its unit's call with the failed answer and what failed appended, so the cached prefix serves it too.

| Backend | How it works | Use |
|---|---|---|
| **`agent-cli`** (default) | `mentalc` runs the user's coding agent headless, one fresh process per call, with no tools, no saved session and the answer schema enforced (Claude Code in version one: `claude -p --tools "" --no-session-persistence --setting-sources "" --strict-mcp-config --disable-slash-commands --model <id> --output-format json --system-prompt … --json-schema …`, the unit's slice on stdin; the effort level is not passed). The first executable `claude` on `PATH`, as a shell finds it, is run by its absolute path, with that `PATH`; none there, once a task needs a call, is exit 2 naming the fix: install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`. It runs in a fresh empty working directory outside the repository, removed after the call, so the repository's CLAUDE.md, settings, hooks and MCP servers never load, and the flags skip the user's own settings, MCP servers and skills (P10). It signs in the way the user's Claude Code does, so a subscription works; `--bare` is not used, since under it Claude Code accepts only an API key. Names are packed up to 25 to a call; the vocabulary and each summary are one call each. Calls run one at a time. The JSON result gives the answer (`structured_output`), the tokens (input with cache writes, cache reads, output), the cost (`total_cost_usd`) and the LLM: reported when the result names exactly one, otherwise the one requested. A refusal, an answer cut off at the output token limit, or no answer matching the schema after Claude Code's own retries is a failed attempt, repaired like a failed check. Not being signed in is detected from the result, an error whose text asks for `/login`, and is exit 2 quoting that text, which may also name a bad `ANTHROPIC_API_KEY` Claude Code picked up: run `claude` and `/login`, or pass `--llm api`. Any other error result, output that is not a result, a `claude` that cannot be run, and a call still running after 10 minutes, which is killed, are exit 2 naming the task | everyday local builds; needs no API key; headless calls may be metered apart from interactive use (F-X2) |
| **`agent`** | the user's coding agent pulls work: `mentalc task next` returns a task, `mentalc task submit` returns the answer and gets a repair or the next task. Also offered as two fixed MCP tools. No session file: the state is the cache and the ledger. Every task the agent pulls stays in its context, so the agent should run the loop in a subagent with no file tools | agents with no headless mode; needs no API key |
| **`api`** | `mentalc` calls the Anthropic Messages API itself over HTTP: answers constrained by structured outputs, the stable prefix marked for prompt caching, a model and an effort level per task kind (a small model at low effort for names, a stronger one for summaries). Each round is sent as one Message Batch | automated builds; needs an API key |
| **`replay=<file>`** | answers come from a file with one `{"role","subject","answer"}` line per unit, found by its role and subject; a repair is answered from its unit's line. A miss stops the build with exit 2 naming the role, the subject and the file, and the line to add | tests, CI, an example's hand-written answers |

Version one supports Anthropic's models and Claude Code only (owner choice, 2026-12-09); other agent CLIs and other providers' APIs are added when someone needs them, each as a thin adapter, since the task protocol names no provider. Agent frameworks and hosted agents are not used: a task is a bounded slice that needs no exploration. A `local` backend is Later. A missing or failing backend fails the build with the fix named, and never falls back to another backend (P9).

`--offline` is not a backend: under any backend it forbids every call, so every task must be settled from the cache, and a missing or failing cached answer stops the build with exit 2 naming it. A build opens its backend only at the first task the cache cannot settle, and an offline build never does: a stage 4 that asks nothing, a build the cache answers whole and an offline build need neither `claude` nor an API key.

## 9.4 Ledger and cache

- **Answers are hashed in canonical form:** JSON with keys sorted and no whitespace. The bytes a backend happened to send are never hashed, so two answers that differ only in whitespace or key order are one answer, with one hash. Every answer is kept once by that hash, in `answers/`, failed answers included.
- **The call ledger.** Every LLM call, repairs and failures included, appends one line to `calls.jsonl`: role, backend, the LLM and how its identity is known, the prompt template with version and hash, the key of each unit the call asked for (one per name of a packed call), the answer's hash (none for a call that gave no answer), each item the answer passed with its cache key and the hash of its own part of the answer (and, on a vocabulary's last failed try, its kept terms), the records the task asks about, checks, tokens (input, cached and output) and cost. Each LLM-written record's `call` is the hash of one of those items. The checks list only the failures, each with its check and its message. A call's answer is kept first, then its line is written whole, in one write, and on the disk before its items are cached, so no cache entry exists without its line, even after a power loss. A torn line, which a crash leaves at the end, stops the build with exit 2 naming the ledger, and is never skipped. Under the backends `build` drives itself (`agent-cli`, `api` and `replay`), a unit's tries are counted per build, by the state machine, and never read back from the ledger: a build that stops with exit 2 and is run again gives each unit its tries afresh, and only its accepted answers are reused. The `agent` backend, where each answer comes in its own `mentalc task submit` process, counts a unit's tries from the ledger's failed lines instead, so the count survives between processes.
- **The cache key.** The LLM's identity is never in the key:
  - a summary is keyed by content: the role and the exact bytes of its request (the system prompt, the template, the glossary, the answer schema and the unit's slice), without the model and effort;
  - a name is kept by its record's ID, and the vocabulary by the system's ID. A name is reused while its record's ID exists and its check passes on the new code, and asked again only for a new ID or a failed check (9.1's "never regenerated").
- **The cache.** One entry per accepted item, `cache/<key>.json`, holds the hash of its answer. Each file is written beside its place, on the disk before it is renamed in, so a reader never sees half of one; a failed write leaves nothing beside it. Only accepted answers have entries, checks re-run on every hit, and every miss is explained. An entry that does not read, or names an answer that is missing or no longer hashes to its name, stops the build with exit 2 naming the entry and saying to delete it; it is never taken for a miss.
- After a code change only units whose inputs changed are recompiled.

Part of the [specification](../specification.md).
