# Milestone 4: the LLM, and milestone 3's loose ends

Date: 2026-12-09
Status: approved by the user on 2026-12-09; built by autopilot, with the choices made while building in Decisions; the owner settled those on 2026-12-10
Serves: R5 and R9 in docs/alpha/specification.md; keeps R1 and R4
Research: research.md · Plan: plan.md

## Why

After milestone 3, `mentalc build` says what report-jobs is, but only in code names and control-flow graphs: nothing a reader can take in at a glance. Milestone 4 adds stage 4. An LLM extracts the project's vocabulary, names things, and summarizes every provided port as a few named cases. Every answer is checked against the mechanical records before it counts, so an answer can change how the model reads and never what it allows. The same milestone closes what milestone 3 left open in the docs.

## Requirements

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | Milestone 3 is closed in the docs | Given the docs, then 14.2 marks milestone 3 done (2026-12-08); its plan's status line says the step 1 fields were decided on 2026-12-08 and step 0f was closed as not filed (owner choice, 2026-12-09); the draft stays as a record | none: a docs-only change, reason recorded with `untested.py --docs` |
| F2 | Stage 3 gives each exception edge out of an effect, caught or not, and each loop a predicate | Given report-jobs, when `mentalc build` runs, then `predicate.jsonl` has 6 `raises` predicates (`OperationalError` out of each of the three `.delay` calls, `IntegrityError` out of `create_report`'s commit, `ClientError` out of `callee-s3-put-object`, `Retry` out of `self.retry`) and 3 `turns` predicates (the `for` loop in `generate_report` and two in the worker's `requeue_stuck`; `generate_report`'s `while True` has none, since a `break` leaves it and it always turns), each decided at its node, equal to the hand-written reference | `mentalc/tests/report_jobs.rs::r1_report_jobs_builds_to_its_reference` (acceptance); unit tests beside `extract/src/mechanical/behaviors.rs` (unit) |
| F3 | `Guard` parses and prints the glossary's grammar in one canonical form | Given any guard text, when parsed and printed, then the result is canonical or the parse fails naming the position; a non-canonical text is rejected, never normalized | `model/src/guard/tests.rs` (property-based: random guards round-trip; random bytes never panic) |
| F4 | The build runs stage 4 as rounds of tasks | Given report-jobs and the hand-written answers, when `mentalc build --llm replay=answers.jsonl` runs, then a vocabulary round comes first, then names and the six summaries, then repairs; the stage 4 records and fields equal the reference | `mentalc/tests/report_jobs.rs::r5_report_jobs_summaries_pass_their_checks` (acceptance, R5) |
| F5 | Every summary passes coverage, guard algebra, a witness per case and agreement, over BDD reach conditions | Given each wrong answer in a table (a gap, an overlap, a case that cannot happen, a case merging paths that end differently, a node left out, an unknown ID, a slug collision, two otherwise cases), when it is checked, then the named check fails and its message names a concrete assignment of predicates; given the reference answers, then every check passes | `mentalc/src/stage4/checks/tests.rs` (unit, a case per check and branch; property-based: for random small behaviors, a summary built from the full partition of paths always passes) |
| F6 | Terms pass the anchor check; names pass the footprint check | Given a term quoting a symbol not in its file, and a name mentioning a store the record does not touch, then each fails with its check named; given a name using a word of its own record's footprint, or a word no term or code name has, then it passes; given the reference, all pass | `mentalc/src/stage4/checks/tests.rs` (unit) |
| F7 | A failed check becomes a repair; after 3 failed repairs of one unit the build fails | Given a backend that fails a unit's answer 2 times then answers right, then the build succeeds; 3 times, then it succeeds on the last try; 4 times, then it exits 1 with `summary-unchecked` on the unit, the stage 3 files written without names or summaries, and no `term.jsonl` | `mentalc/tests/stage4.rs` (integration, a scripted backend; at, just below and just above the limit) |
| F8 | The k-th call failing, for every k, never leaves a partial model | Given a fault-injecting backend that fails call k, for every k up to the build's call count, then the build either succeeds after a repair, or exits 1 as F7 says, or exits 2 with the error named and no model file changed | `mentalc/tests/stage4.rs::r5_every_failed_call_is_repaired_or_reported` (integration, R5) |
| F9 | `agent-cli` runs `claude` headless, one fresh process per call, in an empty directory outside the repository, with 9.3's flags | Given a fake `claude` on the PATH that records its arguments and working directory and prints a recorded result, then the flags, the empty directory, the schema and the parsed answer are as specified; given an error result whose text asks for `/login`, then exit 2 quoting that text and naming `/login`; given a run past the time limit, then the process is killed and exit 2 names the task | `mentalc/tests/agent_cli.rs` (integration, a fake executable) |
| F10 | `api` calls the Messages API, a round as one Message Batch, with structured outputs and the stable prefix cached | Given a local HTTP server that records requests and serves a batch, then each request has the schema, `cache_control` on the prefix and the model of its task kind; given 429 with `retry-after`, then it retries at most 2 times; given a connection dropped while creating the batch, then exit 2 at once with no second batch; given 401, then exit 2 naming the key | `mentalc/tests/api.rs` (integration, a local server) |
| F11 | `agent` hands out tasks through `mentalc task next` and `mentalc task submit` | Given report-jobs, when the hand-written answers are submitted one by one, each under the task hash `next` printed, then each `next` returns the first unanswered task, a wrong answer returns its repair, a submit for a task no longer open is exit 2 naming `mentalc task next`, and a final `mentalc build --llm agent` writes the same model as replay | `mentalc/tests/agent.rs` (integration), `mentalc/tests/report_jobs.rs` (slow, on the real report-jobs) |
| F12 | Accepted summaries are cached by content, names and terms by record ID; checks re-run on every hit; `--offline` reads only the cache | Given a built report-jobs, when it is built again with `--offline`, then no backend is called and the model files are byte-identical; given a change to one handler, then only that unit's summary is asked again and every name whose check still passes is kept; given a change that makes a name fail its check, then only that name is asked again; given a cached answer that fails its checks, then the miss is explained; given a corrupt entry, then exit 2 names it | `mentalc/tests/stage4.rs` (integration) |
| F13 | Every call, failed ones included, appends one line to `calls.jsonl`; every LLM-written record points to its answer | Given a build with a repair, then the ledger has a line per call with role, backend, model, template hash, task and answer hashes, checks, tokens and cost, and each record's `call` names an answer hash in it; given a torn last line, then exit 2 names it | `mentalc/tests/stage4.rs` (integration) |
| F14 | Two builds with `agent-cli` and no API key write byte-identical model files; a missing `claude` or key fails with the fix named | Given report-jobs and a signed-in `claude`, when built twice, then the model files are byte-identical and the second build makes no call; given no `claude` on the PATH, then exit 2 naming the install; given `--llm api` and no key, then exit 2 naming `ANTHROPIC_API_KEY` | `mentalc/tests/report_jobs.rs::r9_agent_cli_builds_are_deterministic` (acceptance, R9; runs under `RUN_LLM_TESTS`, by hand, as it spends tokens); the two error cases run in CI with a fake PATH and an empty environment |
| F15 | Stages 1 to 3 still use no LLM and run nothing | Given report-jobs, when built with `--llm replay=…` under an empty environment and `PATH=""`, then the four findings are predicted | `mentalc/tests/report_jobs.rs::r4_report_jobs_builds_with_no_llm_and_nothing_run` (acceptance, R4, updated) |

## Design

### Data shape

- **Names** (owner's yes, 2026-12-09): `entity`, `port`, `state_var`, `predicate` and `move` gain an optional `name: {text, call}`. Stage 3 leaves it out and stage 4 fills it; IDs never change (7.2). `call` is the hash of the accepted answer, which the ledger names, so rebuilds stay byte-identical.
- **Summaries**: `behavior` gains an optional `summary: {call, cases: [{id: <behavior>/case:<slug>, name, guard?, reaches: [node IDs]}]}`. A case's slug comes from its name through `slugify`; a collision fails the answer. A case with no guard is the *otherwise* case (glossary): it stands for `feasible` and none of the other guards; a summary has at most one. A guard may use any predicate of its behavior, filter predicates included. In the answer schema, where every field is required, the otherwise case's guard is the empty string.
- **`term`** (new kind): `{id: <system>/term:<slug>, sense, call}`, anchored in `anchors.jsonl`.
- **Predicates for forks** (owner's yes, 2026-12-09; a change to 8.3): `Predicate.from` gains `raises: {node, exception}` for each exception edge out of an effect, whether a handler catches it or it leaves the behavior, since leaving with an exception is a different exit; and `turns: node` for each loop; each is decided at its node. The glossary already names one (`upload-ok`, decided at the upload node).
- **`Guard`** in `model/src/guard.rs`: `!`, `&`, `|`, parentheses and full predicate IDs, one canonical text form.
- **`Kind`** gains `case` and `term`. `FORMAT_VERSION` goes from 3 to 4.
- **Tasks** (pure): `Task {role: vocabulary | name | summarize | repair, subject, prefix, slice, schema, key, model, effort, tries}`; a task's hash covers its role, prefix, slice and try number, so each try is a task of its own. `Stage4::new(system, derived, files, readme)`, `ready_tasks()` (one round), `pack(open, size)` (names packed as a backend asks), `accept(task, answer)`, `recheck(task, answer)` (a cached answer), `fail(task, reason)` and `finish(asker)` (9.3).
- **Cache**: one entry per item: a summary, a name, or the vocabulary. Packing several names into one `agent-cli` call is transport only: the answer is split per item before it is checked and cached, so every backend shares the entries. `api` sends one request per item (the batch and the cached prefix already make that cheap); `agent` hands out one item per task.
  - **Summaries are keyed by content**: the role and the hash of the exact bytes of the item's request, schema included, minus the model and effort (owner's yes, 2026-12-09; tightens 9.4's "template hash").
  - **Names and terms are kept by record ID** (owner choice, 2026-12-09; changes 9.4 for them, and is how 9.1's "never regenerated" holds): a name is reused while its record's ID exists and its check passes on the new code, and asked again only for a new ID or a failed check. A cached vocabulary that fails its checks keeps the terms whose anchors still hold: the vocabulary task shows them as kept terms and may add terms, a kept term repeated word for word is that term, and a term is dropped only when its anchor breaks. When the additions fail their last try, the kept terms alone are the vocabulary, with `term-addition-unchecked` (Failure paths).
  - **The vocabulary's slice** is the README, the entry points (routes among them), the stored classes and their fields with their anchors, and each source file one of those anchors stands in, whole, so a term can quote any of its lines (Task 7's ruling: whole files cost tokens on a large repository). Its key is the system's ID, so edits to those files don't ask it again.
- **Answers for tests**: `replay=<file>` reads a JSONL file keyed by role and subject; `--offline` reads only the cache (owner's yes, 2026-12-09; splits what 9.3 folds together). Report-jobs' hand-written answers are `examples/report-jobs/answers.jsonl`; the expected stage 4 records are written apart, in the reference model, so the test's oracle does not come from its input.

### Rounds

Round 1 asks for the vocabulary. Then names and summaries; summaries are not yet ordered along calls between handlers, and a summary task gets no callee summaries (`shortcut:` note in the code: report-jobs has no calls between handlers, so its six summaries share one round). Then repair rounds. Names are packed up to 25 to an `agent-cli` call; the vocabulary and each summary are one call. Within a round, `agent-cli` calls run one at a time (`shortcut:` note in the code: upgrade to parallel calls when a measured build is too slow). A backend that stops partway through a round hands back the calls it made, which are logged and cached before exit 2.

The backend is opened at the first task the cache cannot settle: a stage 4 that asks nothing, a build the cache answers whole and an `--offline` build need no `claude` and no key. Under `agent-cli`, `api` and `replay` a unit's tries are counted per build; under `agent`, from the ledger's `agent` lines since the unit was last accepted that asked the task as it is asked now (9.4).

### Checks

`mentalc` walks each behavior once, a loop as zero or one turn, and builds with `biodivine-lib-bdd` the condition `reach(n)` under which each node is reached; `feasible` is the condition that some exit is reached. The BDD's variables are the behavior's predicates.

| Check | Rule (g is a case's guard) |
|---|---|
| Guard algebra | `feasible ⇒ g₁ ∨ … ∨ gₖ` and `feasible ∧ gᵢ ∧ gⱼ = false` for i ≠ j, the otherwise case standing for `feasible` and none of the others |
| Witness | `feasible ∧ gᵢ ≠ false` |
| Agreement | for each effect, call or exit node n: in `reaches` iff `feasible ∧ g ⇒ reach(n)`, absent iff `feasible ∧ g ∧ reach(n) = false`; anything between fails. For each way of leaving the behavior (a return, a raise, each exception a `raises` edge carries out): the case's paths all leave that way, or none does |
| Coverage | every node some path to an exit reaches is in some case's `reaches` (a node on no feasible path is exempt); a condition, loop or handler node only where `feasible ∧ g ∧ reach(n) ≠ false` |
| IDs | every ID in an answer is in the task's slice; no two case slugs collide; a guard is in canonical form; a names answer names each record its task lists once, and no other |
| Schema | the answer reads as its task's answer schema |
| Vocabulary | a term's anchor passes the anchor check |
| Names | each phrase of a term or of a code name of a store, field or port that the name says, and that some record's footprint holds, must be held by the record's footprint (below) |

**Footprints for the name check** (9.2 has the full list). Every record: the words of its own ID. An entity: its stores, and its ports' footprints. A port: its code names, the state variables of a store it reads or writes, and what its behavior's nodes reach (for a required port, what its effects reach). A state variable: its field and store. A predicate: what the nodes that decide it reach. A move: what its nodes reach. A node reaches what it stands for, the predicates it decides, the ports it goes through or starts, and the state variables its transitions write, with the values they write. A phrase is a term's or a code name's slug; a name says it when its words stand in a row in the name's slug, and a phrase no record's footprint holds passes unchecked. No stemming (`shortcut:` plural forms are not matched; add stemming when a measured build flags a right name for it).

A failure becomes a repair task that names the check, the case and a concrete assignment from the BDD. The repair repeats the unit's call with the failed answer and the failure appended, so the cached prefix serves it.

### Where the code goes

- `model`: `guard.rs`; new fields in `record/mechanical.rs`; `record/llm.rs` for `term`; `id.rs`'s new kinds.
- `extract/src/mechanical/behaviors.rs`: the `raises` and `turns` predicates.
- `mentalc/src/stage4/` (pure): the state machine, prompts, answer types and schemas (`schemars`, draft-07, every field required, no integer fields), checks.
- `mentalc/src/backend/`: `agent_cli.rs` (spawns `claude` with a time limit), `api.rs` (`ureq`, a timeout on every phase), `replay.rs`; `mentalc/src/cache.rs` (atomic writes under `.mental/cache/`); `mentalc/src/ledger.rs` (appends `.mental/calls.jsonl`).
- `mentalc/src/lib.rs::run`: the round loop between `build::build` and `repo::write`: cache lookup, the backend for the misses, a ledger line, `accept`.
- `mentalc/src/cli.rs`: `build --llm agent-cli|agent|api|replay=<file>` (default `agent-cli`), `--offline`; `task next [--json]`, `task submit <task> [--json]` (text for a person, or one JSON line `{task, role, subject, prompt, schema}`, or `{"task": null, message}` when none is open); a stage 4 summary line (tasks, from the cache, calls, repairs, tokens, cost).
- Models per task kind are fixed in code: a small model for names and terms, a stronger one for summaries. No `mentalc.toml`.

### What changes for callers

`mentalc build` on a project that reaches stage 4 needs a signed-in `claude`, or `--llm`, once a task misses the cache; a build the cache answers whole, or with `--offline`, needs neither. The report-jobs acceptance tests pass `--llm replay=…`; `mentalc/tests/cli.rs`'s `FILES` and `mentalc/tests/run.rs`'s calls gain the new files and the backend setting. Projects that stop at the gate (F-C1) see no change.

### Failure paths

| Failure | Result | Exit |
|---|---|---|
| No executable `claude` on the PATH, once a task needs a call | "install Claude Code, or pass `--llm api` with `ANTHROPIC_API_KEY`" | 2 |
| `claude` not signed in (an error result whose text asks for `/login`) | claude's text quoted; "run `claude` and `/login`, or pass `--llm api`" | 2 |
| `api` without a key, or a key that cannot be sent; 401 | names `ANTHROPIC_API_KEY`; the key was refused | 2 |
| Creating a batch: 429 or 529 | retried per `x-should-retry` and `retry-after`, at most 2 times, then the status named; a timeout or dropped connection is exit 2 at once, since the batch may exist | 2 |
| A poll or a results read: 408, 409, 429, 5xx, 529, a lost connection | retried per `x-should-retry` and `retry-after` (else 1 s, then 2 s), at most 2 times, then the status named | 2 |
| A redirect, or a results URL off the API's host | never followed; the URL named, so the key goes nowhere else | 2 |
| A batch result `errored`, `expired`, `canceled` or missing; a results line that does not read | the batch id and the tasks named; the answers the batch did give are logged and cached first | 2 |
| A batch not ended after 25 h of polls (one a minute, an hour past the API's 24 h expiry) | the batch named; it is never canceled | 2 |
| An `agent-cli` call past its limit | killed; the task and the limit named | 2 |
| Refusal, `max_tokens`, `error_max_structured_output_retries` | a failed attempt: in the ledger, never cached, counted against the unit's 3 | 1 when all fail |
| 3 failed repairs of a unit | `summary-unchecked`, `name-unchecked` or `term-unchecked` on the unit, quoting the last failure and the way out (under `agent`: change the unit's code, remove its `agent` lines from `calls.jsonl`, or build with another `--llm`); the stage 1 to 3 files written as stage 3 made them, with no name or summary, and `term.jsonl` removed, as the gate does for stage 3. A stage 4 is written whole or not at all; nothing is lost, since accepted answers stay in the cache | 1 |
| 3 failed repairs of the terms added to a vocabulary's kept terms | the kept terms alone are the vocabulary, its names and summaries are asked, and `term-addition-unchecked` warns on the system, quoting the last failure and naming the cache entry to delete to ask for more; a term is dropped only when its anchor breaks | 0 |
| A miss under `--offline` or in the replay file | the role, the subject and how to fill it | 2 |
| `task submit` for a task not open (answered, already tried, out of tries, or asked anew since its code changed), or stdin that is not JSON | the task and `mentalc task next` named; nothing written, no try counted | 2 |
| `build --llm agent` with a task open | how many are open and `mentalc task next` | 2 |
| A corrupt cache entry; a torn last ledger line | the path and the fix; never treated as a miss | 2 |
| A cached answer that fails its checks | an explained miss: asked again, or exit 2 offline | — |

On exit 2 no model file is written. Accepted answers are in the cache, so a rerun does not pay for them again.

### Docs that move with it

9.1 (three tasks; summaries without input classes; group moves to milestone 6), 9.2 (a stage 4 is written whole or not at all), 9.3 (`--llm`, replay split from `--offline`, packing as transport), 9.4 (the keys), 7.2 and 7.4 (the new kinds and fields; `characteristic` moves to stage 5), 8.3 (`raises` and `turns`), 4.1 (`--llm`), 14.2 (milestone 3 done; milestone 4's tasks; characteristics in milestone 5's row; group in milestone 6's row), the glossary (term, case's `reaches`, footprint), the error codes, CONTRIBUTING.md's Exceptions (process spawning in `backend/agent_cli.rs`, the file read in `backend/replay.rs`, and F14's live test under `RUN_LLM_TESTS`, which CI cannot run without spending tokens), the dependency log (`biodivine-lib-bdd`, `ureq`, `schemars`), the CHANGELOG.

## Decisions

| Decision | Choice | Whose call | Reason |
|---|---|---|---|
| Tasks in milestone 4 | vocabulary, name, summarize; group moves to milestone 6 | owner, 2026-12-09 | R5 needs named summaries; the name check needs the glossary; nothing reads component boxes before levels |
| Input classes (characteristics) | move to milestone 5 | owner, 2026-12-09 | no record says which predicates a port's input decides, and their one consumer is milestone 5's drivers |
| When a name is asked again | kept by record ID while its check passes; summaries by content | owner, 2026-12-09 | 9.1's "never regenerated" (F-L3); a content key would rename things on every edit |
| How guard algebra and agreement are checked | BDD reach conditions with `biodivine-lib-bdd` | owner, 2026-12-09 (over walking paths, the recommendation, and 2^n enumeration) | exact and canonical; with reach conditions, no path limit and no false gaps from dependent predicates. The implementation guidelines' earlier "enumeration up to 16" gives way |
| Which BDD crate | `biodivine-lib-bdd` 0.6.3, with an exception in the dependency guideline (G16) for the `rand` 0.8 it pulls in and `mentalc` never calls | mine; the `rand` exception: owner's yes, 2026-12-10 | one MIT crate with deterministic hashing; `oxidd`, the alternative, is about eight crates |
| Predicates for exception edges and loops | added to stage 3 | owner, 2026-12-09 | without them no guard can tell an upload that failed from one that worked, so agreement could never pass |
| Name check | negative and structural | owner, 2026-12-09, on my proposal | F-L4's positive form flagged 5 right names of 20; each false flag would fail a good build after 3 repairs |
| Repairs | 3 per unit | owner, 2026-12-09, on my proposal | prior art clusters at 3; the implementation guidelines proposed 3 |
| Case merging | exact: paths that end differently never share a case | mine | effects with their own guards would let branching hide inside effects |
| Test answers | hand-written answers replayed in CI; fake `claude` and a local server for the backends; a real `agent-cli` build run by hand and measured in findings | mine | CI spends no tokens; earlier milestones wrote the reference by hand first |
| Backend choice | `--llm` flag, default `agent-cli`; models per task kind fixed in code | mine | no `mentalc.toml` yet (build model first) |
| MCP form of `agent` | moved to milestone 7 | mine | milestone 7 brings the first MCP server |
| `agent-cli` calls in a round | one at a time, as a `shortcut:` | mine | report-jobs has about a dozen calls; parallel calls when a measured build is too slow |
| Answer schemas | `schemars`, draft-07, every field required, no integers | mine | one schema for `claude --json-schema` and the API, generated from the types serde reads |
| Ledger and cache pointers | the answer's hash, never a time | mine | keeps rebuilds byte-identical |
| What exit 1 after failed repairs writes | stage 3 files without names or summaries; no `term.jsonl` | owner's yes in the design review, wording mine | mirrors the gate; accepted answers stay cached |
| Cache entries when names are packed | one per item, split before checking | mine | shares entries across backends; one changed record re-asks one name |
| A guard that is always true | the otherwise case, an empty guard, at most one per summary | mine | the glossary already defines it; the grammar needs no constant |
| `raises` on uncaught exceptions | yes, every exception edge out of an effect | mine | an uncaught exception is a different exit, so agreement needs it |
| Footprints and word matching | per record kind as listed, broader than first written: written values, an entity takes its ports' footprints, a required port what its effects reach, a store's state variables, every record its own ID's words; a term or code name matched as its whole slug phrase, and checked only when some record's footprint holds it; no stemming | mine, built so; owner's yes, 2026-12-10 | checking each word on its own failed good names ("Look at a report" on `at`, "Queue a new report" on `queue`); the check stays negative and structural, so a miss lets a name through instead of failing a good one |
| Coverage of nodes no path reaches | a node on no feasible path is exempt | mine; owner's yes, 2026-12-10 | listing such a node fails agreement, so "every node" could never pass |
| `generate_report`'s summary | 12 cases: stage 3 drops the zero-turn path of a loop whose test is the literal `True` when a `break` of its own or a `return` leaves it (no `done` edge, no `turns` predicate), and the walk goes on from its turn where that `break` or `return` goes | owner, 2026-12-10 (over 17 cases, built first, and cases per phase) | the zero-turn path of `while True` never runs; exact agreement multiplied it by the upload's 5 outcomes, 10 cases for paths that never run |
| Exceptions out of a call node | no `raises` predicate (effects only, as F2 says); such an edge is a BDD variable no guard can name, so a summary that depends on it ends `summary-unchecked` | mine; owner's yes, 2026-12-10: revisit when stage 4 first runs on a project with calls between handlers | latent: report-jobs has no calls between handlers. Alternative: `raises` predicates for call nodes (a change to F2), which report-jobs-java's `AmqpException` behind `ReportQueue.delay` would need |
| A `raises` or `turns` predicate behind two entries | one record per ID; `from.node` names the lowest-ID behavior's node, and every twin's node decides it | mine; owner's yes, 2026-12-10 | keeps the approved `{node, exception}` shape. Alternative: `from` names the fact (`raises: {effect, exception}`), as obligation and filter predicates do |
| What a task shows | the vocabulary slice sends each source file an entry point or store stands in, whole; a summary gets no callee summaries yet | mine; owner's yes, 2026-12-10 | a term must quote whole lines; whole files cost tokens on a large repository. No fixture calls between handlers yet |
| A vocabulary whose additions fail | the kept terms alone, with `term-addition-unchecked` (exit 0); that vocabulary is cached, so it grows only once its entry is deleted, which the warning names | mine; owner's yes, 2026-12-10 | nothing accepted is lost and the build goes on. Alternative: cache nothing, and ask for additions on every build |
| Where tries are counted | per build under `agent-cli`, `api` and `replay`; from the ledger's `agent` lines under `agent` | mine; owner's yes, 2026-12-10 | each `task submit` is its own process. Per build, an unchecked unit is asked 4 more times on every build |
| How `task submit` names a task | by the task's hash (role, prefix, slice, try number), not its cache key | mine; owner's yes, 2026-12-10 | a key cannot tell a first try from its repairs, and it is a file name; the hash is only compared with open tasks |
| Unchecked units under `agent` | no reset command; the diagnostic names the ways out | mine; owner's yes, 2026-12-10 | nobody asked for one. Alternative: `mentalc task retry <unit>` |
| How sign-in failure is seen | an error result whose text asks for `/login`, quoted in the exit 2 | mine; owner's yes, 2026-12-10 | Claude Code emits no `no_credential`; a changed message still exits 2, as an error result naming the task |
| When the backend opens | at the first task the cache cannot settle | mine; owner's yes, 2026-12-10 | a cached, offline or empty stage 4 needs no `claude` and no key |
| `api` retries and give-up | a batch create retried only on 429 and 529, never after a timeout or dropped connection; polls and reads on 408, 409, 429, 5xx, 529 and transport errors; at most 25 h of polls | mine; owner's yes, 2026-12-10 | a dropped create may already have made a paid batch; 25 h is an hour past the API's 24 h expiry |
| F14's live build | run once, 2026-12-09: passed; 19 calls, 9 repairs, 128,358 tokens, $0.33, 197.6 s, and the second build from the cache alone with the same files ([findings, section M](../../../findings.md#m-stage-4-by-agent-cli-on-report-jobs)) | the owner's yes, once | it spends subscription tokens |
| `api` and the network | no proxy, no redirect, results only from the API's host | mine; owner's yes, 2026-12-10 | environment variables are read only in `main.rs`, and the key must go nowhere else. Users behind a proxy cannot use `api` |
| ty comment (milestone 3, step 0f) | not posted | owner, 2026-12-09 | — |

## Out of scope

- The group task and component boxes (milestone 6).
- Characteristics and input classes (milestone 5, with the drivers).
- The MCP form of `agent`; `mentalc mcp` (milestone 7).
- Other agent CLIs and providers; a `local` backend (Later, 9.3).
- Parallel `agent-cli` calls; `mentalc.toml`; per-user model choice.
- Stage 4 on outside projects: none passes the gate today (F-C1).
- `provenance` and `checks` fields on records (7.1), which no milestone has implemented yet.
