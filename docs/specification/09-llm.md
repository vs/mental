# 9. Stage 4: what the LLM adds

**Status: Built** (milestones 4 and 6; owner's yes 2026-12-09, 2026-12-10 and 2026-12-12). Not built: input classes, callee summaries in a summary task, parallel `agent-cli` calls, other providers ([15.1](15-later.md#151-later)).

## 9.1 Tasks

| Task | The LLM is given | It answers | Checked by |
|---|---|---|---|
| **vocabulary** | the README; the provided ports, the stores and their state variables, with their anchors; and each source file one of those anchors stands in, whole | **terms** with a sense, each anchored to a quote of whole lines | the quote is whole lines of the file it names; no two terms share a slug |
| **name** | entities, ports, state variables, predicates or moves, with their anchors and the glossary | a display name for each | each term or code-name phrase it says is in what the record reads, writes or decides (**name truth**, F-L4) |
| **summarize** | one provided port's full behavior: its nodes and edges, the predicates its nodes decide, and the anchors of the behavior and those predicates, with the glossary | **summary cases**, each a guarded path over existing predicates and nodes | coverage (every reached node appears), guard algebra (cases cover everything and do not overlap), **summary agreement** with the full graph |
| **step** | goal, outcome or activation step classes ([11.3](11-levels.md#113-step-classes-and-the-step-map)), each with its children's IDs and the changes it may make; the name each child already has, with its "so that" sentence when the child is a class; and the glossary | a verb-first **name** and a **so that** sentence for each class | name truth over the class's footprint; the **barrier**: a goal's or an outcome's name and sentence name no system or package the project uses ([9.2](#92-checks-and-repair)) |
| **charter** | one level's record ([11.2](11-levels.md#112-kinds-of-level-and-their-closing-rules)); its classes (the moves of the move level, the step classes of every other level), each with its name and, for a step class, its "so that" sentence; and the glossary | the level's **readers** and the one **question** it answers for them | each has an ASCII letter |
| **group** | one build unit's default split from stage 6 (a component for each module that holds a flow or a stored class, shared by the modules whose names give one slug, [7.4](07-model.md#74-record-kinds)); each call of the unit between two of those modules, once; and the glossary | the **components**: boxes of modules, each with a **name** | the IDs check and name truth over the box's modules ([9.2](#92-checks-and-repair)) |

A **unit** is the vocabulary, one record's name, one behavior's summary, one step class's name, one level's charter or one build unit's group. A task shows an anchor without its line numbers, so code added above a behavior leaves its summary's key unchanged. Moves keep the names the name task gives them and are not asked again.

All summaries are asked in one round, so a summary task shows no summary of a handler the behavior calls (shortcut: report-jobs has no calls between handlers; summaries go bottom-up along calls once a fixture has some).

Each box of the group's answer becomes a component with the box's modules and name. It takes the ID of the default component of its first module in sorted order. Two boxes that would take one ID, because their modules share a slug, fail the IDs check.

The LLM may not drop an obligation, declare a branch impossible, invent an ID or a predicate, or write a lifecycle. A name is generated once and stored with its record, never regenerated on rebuild (F-L3).

## 9.2 Checks and repair

`mentalc` walks each behavior once and builds two conditions as reduced ordered BDDs (binary decision diagrams, a canonical form of a boolean formula): `reach(n)`, under which node n is reached, and `leave(w)`, under which the behavior is left by way w. `feasible`, the disjunction of the `leave(w)`, is the condition that some exit is reached. The BDD's variables are the behavior's predicates in ID order.

Each way of leaving is a distinct exit:

- returning, on an edge out with no exception;
- raising the exception of a `raise` no fact names, on a `raise` edge out;
- raising each exception of a `raises` edge out, one exit per exception.

An edge is taken under a condition:

- a condition's `true` edge under its predicate, its `false` edge under the negation;
- a loop's `iterate` edge under its `turns` predicate, its `done` edge under the negation;
- the k-th `raises` edge of a node under its predicate and none of the earlier ones, counting in the ID order of their predicates with edges that have no predicate last; the node's edge that is always taken, under none of them.

A loop counts as zero or one turn: an edge back into a loop goes where the loop's `done` edge goes. An endless loop has no `done` edge and counts as one turn: an edge back into it goes where its `break` goes or, with none, where its `return` goes; when several do, the lowest edge wins.

A `raises` edge whose node decides no predicate for it, as a call node's, gets a variable of its own that no guard can name, written `<node ID> raises <module>.<name>` in an assignment. A summary that depends on it ends `summary-unchecked` (owner's yes, 2026-12-10; revisit with the first project that has calls between handlers).

| Check | Rule (g is a case's guard) |
|---|---|
| Guard algebra | `feasible ⇒ g₁ ∨ … ∨ gₖ` and `feasible ∧ gᵢ ∧ gⱼ = false` for i ≠ j. The otherwise case, whose guard is empty, stands for `feasible` and none of the others; a summary has at most one |
| Witness | `feasible ∧ g ≠ false` |
| Agreement | for each effect, call or exit node n: in `reaches` iff `feasible ∧ g ⇒ reach(n)`, absent iff `feasible ∧ g ∧ reach(n) = false`; anything between fails. For each way of leaving w, `feasible ∧ g ⇒ leave(w)` or `feasible ∧ g ∧ leave(w) = false`, so paths that leave differently never share a case |
| Coverage | every node some path to an exit reaches is in some case's `reaches`; a condition, loop or handler node only where `feasible ∧ g ∧ reach(n) ≠ false` |
| IDs | a case's name has an ASCII letter, and no two names give the same slug; a guard is in canonical form (the failure gives the canonical text) and names only the behavior's predicates; `reaches` holds only the behavior's node IDs |

A case's ID is its behavior's ID with `case:` and the slug of its name. Every failure names the check, the case when one is to blame, and a concrete assignment of every variable from the BDD (for a split, one on each side), and says how to fix the answer.

A term and a name are checked on their own:

| Check | Rule |
|---|---|
| Vocabulary | a term has an ASCII letter, and no two terms give the same slug; its quote, less one trailing newline, is whole lines of the file it names, and its anchor is the quote's first match there |
| Names | a name has an ASCII letter, as do a charter's readers and question; each term or code-name phrase the name says that some record's footprint holds is held by this record's footprint; for a step class, only the name is checked, not its "so that" sentence |
| Barrier | a goal's or an outcome's name and "so that" sentence say no barrier word: the code name of a system entity, such as `db`, or the name of a package a pack of the build covers, such as `celery` or `sqlalchemy`. An activation's may |

Name truth matches words:

- A word is a `-`-separated part of a slug, and a phrase is the slug of a term or a code name.
- A name says a phrase when the phrase's words stand in a row in the name's slug, so the code name `updated-at` makes neither "at" nor "updated" a checked word on its own.
- A footprint holds a phrase when it has every word of it. A phrase no record's footprint holds can't be checked, so it passes, as the term "queue" does in "Queue a new report".
- Words match whole (shortcut: no stemming, so "orders" does not match "order").
- The code names are those of the stores, the fields (by their state variables' slugs) and the ports. A provided port's code name is its own slug. A required port's is the store or configuration it reaches, the provided ports of the entry it starts, or the literal it names.

A record's **footprint** is the words of its own ID and of what it touches:

- an entity: its stores, and its ports' footprints;
- a port: its code names, with the state variables of the store it reads or writes (stage 3 records the row a port touches, not which of its fields); and what its behavior's nodes reach, or for a required port what its effects reach;
- a state variable: its field and store;
- a predicate: what the nodes that decide it reach;
- a move: what its nodes reach;
- a step class: the words of its own ID and its children's footprints, so a goal's is what its activation classes' moves reach;
- a component, for a box of the group's answer: the words of the ID it takes, and what the effects, obligations and entry points of its build unit in its modules reach, with each class the unit stores in them, its store and that store's state variables.

A node reaches what it stands for, the predicates it decides, the ports it goes through or starts (their code names and state variables, as for a port), and the state variables its transitions write, with the values they write. A failure names the term or the record and the phrases at fault, and says how to fix the answer.

Every answer is also checked as a whole:

| Check | Rule |
|---|---|
| Schema | the answer reads as its task's answer schema (JSON Schema draft-07, generated from the answer types, every field required) |
| IDs | a names answer names each record its task lists once and no other record; a group answer puts each module its task lists in exactly one box and no other module, gives each box a module, and gives no two boxes one ID |

A failed check produces a **repair** task that names exactly what failed. A call that gives no answer (a refusal, an answer cut off at `max_tokens`, a schema the backend gave up on) counts as a failed answer, and its task is asked again. Every call after a unit's first is a repair, and the build's last line counts them.

A unit gets 3 repairs, a number fixed in the code. When its fourth answer fails too, the unit is **unchecked**, and the build fails (exit 1) with one diagnostic per unchecked unit that quotes its last failure:

| Code | On |
|---|---|
| `term-unchecked` | the system, for the vocabulary; no name, summary, step name, charter or group is asked |
| `name-unchecked` | the record |
| `summary-unchecked` | the behavior |
| `step-unchecked` | the step class |
| `charter-unchecked` | the level |
| `group-unchecked` | the first component of the build unit's default split |

Stage 4 is written whole or not at all, so the build never writes a model with LLM parts missing; a failed one leaves stage 6's default split in `entity.jsonl`, unnamed. Accepted answers stay in the cache, so nothing is lost.

## 9.3 LLM backends

Every LLM step is a **task** that `mentalc` writes and a backend answers. Prompts (`mentalc/prompts/`), answer shapes, checks, repairs and the cache stay in `mentalc`, so an answer is judged the same way whichever backend gave it.

**Rounds.** The build is a state machine with four operations:

- `ready_tasks()` returns every task whose inputs are ready, which is one **round**, and none once every unit is accepted or unchecked.
- `accept(task, answer)` checks one answer and returns every failure and each item that passed, under its cache key with its own part of the answer. Each unit that failed is asked its repair in the next round. `accept` does no I/O: the driver writes the cache and the ledger from what it returns.
- `fail(task, reason)` counts a call that gave no answer against each unit of its task.
- `finish()` returns the names, summaries, step names, charters, components and terms, or the unchecked units' diagnostics.

The vocabulary is asked alone, first. The next round asks the names, the summaries, the groups, the step classes with no children and the charters of levels with no class. After that, a step class is asked once each of its children has a name (an activation class after its moves, a goal after its activation classes, an outcome after its goals), and a level's charter once each of its classes has a name. Repairs follow in the round after a failure.

Backends answer a whole round before the next is asked for. A backend that stops partway through a round (exit 2) first hands over the calls it made, which are logged and cached, so a rerun asks only from the failed call on. A stage 3 with no record to name and no behavior to summarize asks nothing, not even the vocabulary: its `term.jsonl` is empty, its levels have no charter, and `entity.jsonl` holds stage 6's default split, unnamed.

**Packing.** Each unit is its own task, except names and step names, which can be packed. A backend says how many names it asks in one call (one unless it says more). The driver packs each round's first-asked names into tasks of that size, and separately its first-asked step names. Each name of a packed answer is checked, accepted, repaired and cached on its own: a name the answer leaves out is repaired alone while its neighbors are accepted, and an ID the task does not list fails the IDs check and costs no name a repair. The packed call is one attempt with one ledger line, which lists every unit it asked and counts its tokens and cost once. A repair is always asked alone.

**The cache first.** Every task is first looked up in the cache, and a cached answer is checked again as a fresh one would be. One that passes settles its unit without a call. One that fails is a miss, explained in the build's output, and counts no try.

When the cached vocabulary fails, the terms whose anchors still hold are kept. The vocabulary task shows them in a `<kept-terms>` section, the answer gives only terms to add, and the accepted vocabulary is the kept terms followed by the answer's. A term the answer repeats word for word is the kept one; a term with a kept term's ID but other words fails the vocabulary check. When the additions fail their last repair, the vocabulary is the kept terms alone. The build then warns `term-addition-unchecked` (exit 0) on the system, quoting the last failure and naming the vocabulary's cache entry to delete to ask for more terms. That vocabulary is cached like any other.

A task carries only its input slice, so the LLM needs no access to the repository, no agent loop and no tools. Under `agent-cli` and `api` each call starts from a fresh context. It puts what is stable first (the system prompt, the template, the glossary slice and the answer schema) and the unit last, so prompt caching serves the shared prefix. A repair repeats its unit's call with the failed answer and what failed appended.

| Backend | How it works | Use |
|---|---|---|
| **`agent-cli`** (default) | Claude Code, headless, one process per call | everyday local builds; needs no API key; headless calls may be metered apart from interactive use (F-X2) |
| **`agent`** | the user's coding agent pulls tasks and submits answers | agents with no headless mode; needs no API key |
| **`api`** | the Anthropic Messages API, one batch per round | automated builds; needs an API key |
| **`replay=<file>`** | answers come from a file with one `{"role","subject","answer"}` line per unit, found by its role and subject; a repair is answered from its unit's line. A miss stops the build with exit 2 naming the role, the subject, the file and the line to add | tests, CI, an example's hand-written answers |

`agent-cli` runs `claude -p --tools "" --no-session-persistence --setting-sources "" --strict-mcp-config --disable-slash-commands --model <id> --output-format json --system-prompt … --json-schema …` with the unit's slice on stdin. The effort level is not passed.

- It runs the first executable `claude` on `PATH` by its absolute path. With none there, a task that needs a call is exit 2 naming the fix: install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`.
- Each call runs in a fresh empty working directory outside the repository, removed after the call, so the repository's CLAUDE.md, settings, hooks and MCP servers never load (P10).
- It signs in the way the user's Claude Code does, so a subscription works. `--bare` is not used, since under it Claude Code accepts only an API key.
- Names and step names are packed up to 25 to a call. Calls run one at a time (shortcut).
- The JSON result gives the answer (`structured_output`), the tokens (input with cache writes, cache reads, output), the cost (`total_cost_usd`) and the LLM: the one the result names when it names exactly one, otherwise the one requested.
- A refusal, an answer cut off at the output token limit, or no answer matching the schema after Claude Code's own retries is a failed attempt, repaired like a failed check.
- An error result asking for `/login` is exit 2 quoting it: run `claude` and `/login`, or pass `--llm api`. Any other error result, output that is not a result, a `claude` that cannot be run, and a call still running after 10 minutes (it is killed) are exit 2 naming the task.

`agent` lets the user's coding agent pull the work:

- `mentalc task next` prints the first open task, or that none is open. `mentalc task submit <task>` takes the answer on stdin, checks it, keeps and logs it, caches what passed, and prints the task's repair or the next task.
- Both print text for a person: a line `task <hash>`, then `role:`, `subject:` and how to submit, a blank line, and the prompt, which holds the answer schema. With `--json` they print one JSON line, `{"task","role","subject","prompt","schema"}`, where `task` is the hash of the task as asked (role, prefix, slice, try number), or `{"task":null,"message"}` when none is open. An error is exit 2 with its message on stderr.
- A submit names the exact open task, a repair included. A submit for a task that is not open (answered, out of tries, already tried, sent again after a lost reply, or asked anew since its code changed) is exit 2 naming the task and `mentalc task next`, and writes nothing. Stdin that is not JSON is exit 2 and counts no try.
- An answer that failed its checks when submitted but passes them now is stale: it counts no try and settles nothing, and its unit is asked again.
- `mentalc build --llm agent` asks nothing itself. It builds from the cache and the agent's answers, and with a task open it is exit 2 naming how many and `mentalc task next`. `--offline` changes nothing under it.
- `mentaldbg mcp` serves the same two commands as the MCP tools `task_next` and `task_submit` ([13](13-mentaldbg.md#13-mentaldbg-and-the-viewer)).
- There is no session file: the state is the cache and the ledger. Every task the agent pulls stays in its context, so the agent should run the loop in a subagent with no file tools.

`api` calls the Anthropic Messages API over HTTP, with answers constrained by structured outputs and the stable prefix marked for prompt caching.

- Claude Haiku 5.5 at low effort answers the vocabulary, names, step names and charters; Claude Sonnet 5.5 at medium effort, the summaries and groups.
- Each round is sent as one Message Batch: one request per task, with the task's key as its `custom_id` and at most 16,000 output tokens. The batch is polled once a minute until it has ended, then its results are matched to the tasks by `custom_id`. A batch is never canceled.
- Every request has a connect timeout of 10 s and a total timeout of 10 min, and goes to the API directly, never through a proxy. Results are read only from the API's own host, and a redirect is exit 2 naming the URL, so the key goes nowhere else.
- Creating a batch is retried only on 429 and 529. A timeout or dropped connection while creating it is exit 2 at once, since the batch may exist. A poll or a read is retried on 408, 409, 429, 5xx, 529 and transport errors. `x-should-retry` decides over the status, `retry-after` sets the wait (else 1 s, then 2 s, never longer than a poll), and a request is sent at most three times.
- Cost uses list prices fixed in code, at the batch's half rate. Haiku 5.5 is $0.10 in and $0.50 out per million tokens up to a 100,000-token prompt, and $0.50 and $2.50 above; Sonnet 5.5 is $2 and $10. Cache writes cost 1.25 times the input price, and cache reads a tenth (Haiku) or a twentieth (Sonnet). A task for an LLM with no price is exit 2 before anything is sent.
- A refusal, an answer cut off at the output token limit, or one that is not JSON is a failed attempt.
- These are exit 2 naming the cause, after the answers the batch did give are logged and cached: a missing or unsendable `ANTHROPIC_API_KEY`; a 401; a request still failing after its retries; a malformed answer; a task the batch lost (errored, expired, canceled or missing); a results line that does not read, names no task of the round or repeats one (the first is kept); a batch not ended after 25 hours of polls (an hour past its 24 h expiry).

Version one supports Anthropic's models and Claude Code only (owner choice, 2026-12-09). The task protocol names no provider, so others are thin adapters added when needed. A missing or failing backend fails the build with the fix named, and never falls back to another backend (P9).

`--offline` is not a backend. Under any backend it forbids every call, so every task must be settled from the cache, and a missing or failing cached answer stops the build with exit 2 naming it. A build opens its backend only at the first task the cache cannot settle, so a stage 4 that asks nothing, a build the cache answers whole and an offline build need neither `claude` nor an API key.

## 9.4 Ledger and cache

- Answers are hashed in canonical form: JSON with keys sorted and no whitespace, so two answers that differ only in whitespace or key order share a hash. Every answer is kept once under that hash in `answers/`, failed answers included.
- Every LLM call, repairs and failures included, appends a line to the **call ledger**, `calls.jsonl`, with:
  - role, backend, the LLM and how its identity is known, and the prompt template with version and hash;
  - the key of each unit the call asked for, the hash of the task as asked, and the records the task asks about;
  - the answer's hash (none for a call that gave no answer), and each item the answer passed, with its cache key and the hash of its own part of the answer (and, on a vocabulary's last failed try, its kept terms);
  - the failed checks with their messages, tokens (input, cached and output) and cost.
- Each LLM-written record's `call` is the hash of one item a ledger line lists. A call's answer is kept first; then its line is written whole, in one write, and synced before its items are cached, so no cache entry exists without its line. A torn line at the end stops the build with exit 2 naming the ledger; it is never skipped.
- Under `agent-cli`, `api` and `replay`, a unit's tries are counted per build and never read back from the ledger: a rerun after exit 2 gives each unit its tries afresh and reuses only accepted answers.
- Under `agent`, each answer comes in its own `mentalc task submit` process. A unit's tries are the `agent` lines since the last line that accepted it that asked the task as it is asked now. Two lines to one try count once, and a line with no answer counts as a call that gave none. A code change that alters the task starts the count afresh; building again does not.
- No command asks an unchecked unit anew (owner's yes, 2026-12-10). Its diagnostic names the ways out: remove the ledger lines whose `units` hold its key, or build with another `--llm`.
- The LLM's identity is never in a cache key:
  - a summary is keyed by content: the role and the exact bytes of its request (the system prompt, the template, the glossary, the answer schema and the unit's slice), without the model and effort;
  - a name is keyed by its record's ID, a step name by its class's ID, a charter by its level's ID, a group by the IDs of its build unit's default split, and the vocabulary by the system's ID. Each is reused while those IDs exist and its checks pass on the new code, and asked again only for a new ID or a failed check.
- The cache holds one entry per accepted item, `cache/<key>.json`, with the hash of its answer. Each file is written beside its place and synced before it is renamed in, so a reader never sees half of one. An entry that does not read, or names an answer that is missing or no longer hashes to its name, stops the build with exit 2 naming the entry and saying to delete it; it is never taken for a miss.
- After a code change only units whose inputs changed are asked again.

Part of the [specification](../specification.md).
