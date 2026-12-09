# Research: milestone 4, the LLM, and milestone 3's loose ends

Date: 2026-12-09. Labels: **[V]** read on the page, run locally or read in local source; **[I]** inferred; **[K]** already in this repository's docs.

## 1. Milestone 3's loose ends

| Item | State today | Evidence |
|---|---|---|
| Stage 3 record fields (step 1) | Settled: the owner decided them on 2026-12-08. The plan's status line still says they await a yes, so it is stale | `docs/specification/08-mechanical-model.md:3`, `:68`; `docs/plans/milestone-3-mechanical-model.md:3` |
| The ty issue on relative imports (step 0f) | Drafted, not posted. The draft recommends a comment on astral-sh/ty#839 (open, 2 comments, last updated 2026-11-18) over a new issue. Posting is a message to people outside the project, so it is the owner's call | `docs/alpha/features/2026-12-07-milestone-3-mechanical-model/ty-issue.md:1-10`; `gh api repos/astral-sh/ty/issues/839` → `{"comments":2,"state":"open"}` |
| Milestone 3 in the milestone table | Not marked done, though PR #40 merged it | `docs/specification/14-version-one.md:25` |
| Owner questions F-G2, F-G4, F-G5, F-G6 | Settled as D6 to D10 of milestone 3 | `docs/plans/milestone-3-mechanical-model.md:39-43` |
| Stage 3 on outside projects | Runs on none of rq, the template, Mealie, Redash: each stops at the gate (F-C1). Report-jobs is the only project with stage 3 records, so it is the only project stage 4 can run on | `docs/findings.md`, F-C1 to F-C4 |

## 2. The code today

- **Pipeline.** `mentalc/src/lib.rs:67-90` runs `repo::read`, stage 1, `stage_two` (I/O per unit, `:94-189`), then the pure `build::build` (`mentalc/src/build.rs:94-199`), which runs stage 3 and the static checks only when nothing before has an error (`:105-110`), then `repo::write`, which writes every file to `*.partial` and renames them all (`mentalc/src/repo.rs:333-361`). There is no stage enum; stages are function calls gated by `ready()`/`failed()`.
- **Where stage 4 fits.** `build.rs` "reads and writes nothing" (`:5`), so backend I/O runs from `lib.rs` between stage 3 and `repo::write`, as `stage_two` does for stage 2. The pure part (tasks out, answers in, checks) can sit beside `build::build`. CONTRIBUTING.md already names `mentalc/src/cache.rs`, `ledger.rs` and `backend/api.rs` as I/O edges; none exists.
- **Records.** `Source` is `Extractor | Pack`, and a test rejects `"source":"llm"` (`model/src/record.rs:33-47`, `model/tests/records.rs:208-210`). Stage 3 records store no source (`model/src/record/mechanical.rs:1-3`). Every struct is `deny_unknown_fields`. No field holds a name, a summary or a call pointer. `Kind` (`model/src/id.rs:13-61`) has no `characteristic`, input class, case or `term`. Spec 7.2 says a name is added without changing an ID (`docs/specification/07-model.md:38`); spec 7.1 says every record has `provenance`, `source` and `checks` (`07-model.md:7`), which the code does not implement.
- **Behavior shape.** `Behavior{id, port, nodes, edges}`, `Node{id, kind, stands_for: effect|site|obligation|starts, decides}`, `Edge{from?, to?, when?}` (`mechanical.rs:168-190`, `:351-361`). Predicates come from an obligation or a query filter (`:150-163`).
- **Report-jobs reference.** 6 provided ports and 6 behaviors (one per port), 15 predicates, 28 obligations, 6 moves, 1 machine (`wc -l examples/report-jobs/model/*.jsonl`).
- **Tests.** `mentalc/tests/report_jobs.rs` byte-compares 20 model files with the reference under `RUN_SLOW_TESTS` (`:142-242`); `r4_report_jobs_builds_with_no_llm_and_nothing_run` runs with `env_clear` and `PATH=""` (`:423-436`) and must still hold for stages 1 to 3. `mentalc/tests/cli.rs:15-80` lists every written file.
- **Dependencies.** blake3 is the one hash (G7, `Cargo.toml:44-46`); `MENTALC_SOURCE` hashes the generator (`mentalc/build.rs:13-32`). No HTTP client, no JSON Schema crate, no process spawning outside tests.

## 3. Checking LLM answers: prior art

### 3.1 Repair loops and pass rates

| Tool | Check | Repair feedback | Rounds | Result |
|---|---|---|---|---|
| ClassInvGen | invariants run against generated tests | failed invariant, error, failing tests | cap 3, results use 1 | 77.0% → 100% after one refinement [V](https://arxiv.org/html/2502.18917v2) |
| LLMDFA | path-feasibility scripts run with Z3 | the script's error | 3 | 75.2–96.4% need no fix; 0.6–4.9% still fail and fall back to the LLM's own judgment, the degrade this project rejects [V](https://arxiv.org/html/2402.10754v2) |
| LLMSAN | data-flow paths split into checkable properties | — | — | precision 91.03%, recall 74.00% [V, abstract](https://aclanthology.org/2024.findings-emnlp.217) |
| AutoSpec | specs validated each round | verifier output | — | 79% verified [V](https://arxiv.org/abs/2404.00762) |
| SpecGen, Lemur, Loopy, Clover, nl2postcond | — | — | up to 10 (SpecGen) | [K] `docs/research/abstraction-levels/notes/compilers_and_computed_abstractions.md`, `docs/research/unresolved-references/notes/verified_llm_resolution_evidence.md` |

Every tool feeds back the checker's raw error; none gives a structured list of what failed and where, as 9.2's repair task does [I]. Caps cluster at 3 [V above]; this repository's guidelines already propose 3 [K] (`docs/research/implementation-guidelines/report.md`).

### 3.2 Guard algebra: cases complete and disjoint

Size in practice: report-jobs' largest handler, `generate_report`, has about 5 condition atoms, a loop and an `except` [I, grep]; Infer's Pulse caps a summary at 20 disjuncts [V](https://raw.githubusercontent.com/facebook/infer/main/infer/src/base/Config.ml); median cyclomatic complexity is 1 to 2 per function [V, abstract](https://arxiv.org/pdf/2507.19721).

| Option | Cost | Rules out |
|---|---|---|
| **A. Enumerate 2^n assignments** | ~15 lines, no dependency; proposed up to n = 16 with an error above [K] | treats every assignment as possible: predicates over one enum, short-circuit operands that never run and loop predicates give false gaps and overlaps unless constraints are written |
| **B. Per path of the full behavior** | walk the behavior's acyclic paths (a loop as zero or one turn); each path is a set of literals; exactly one case guard must hold on it | exponential in sequential independent `if`s, needs a loop bound; in exchange no hand-written constraints, the counterexample is a concrete path the repair can name, and the walk is shared with summary agreement [I, synthesis; no tool found that does exactly this] |
| **C. SAT** | ~80 lines of encoding plus a crate: `batsat` 0.6.0, `splr` 0.19 (pure Rust); `varisat` unmaintained since 2020; `z3` needs a system build [V, crates.io] | still needs the domain constraints written by hand |
| **D. BDD** | `biodivine-lib-bdd` 0.6.3 or `oxidd` 0.13 [V, crates.io]; canonical, so "case guard ≡ OR of its paths" is exact | 2.4k–10.6k lines of dependency [K] |
| **E. Decision-table checks** (DMN) | fit interval-valued columns [V](https://arxiv.org/pdf/1603.07466) | not boolean atoms |

### 3.3 Summary agreement

| Option | Meaning | Cost |
|---|---|---|
| **A. Exact projection** | every path of the full behavior falls in exactly one case, and its observable effects equal the case's | cheap with 3.2-B; an optional send forces two cases. Already proposed in `docs/research/static-analysis-llm-system-models/report.md:216` [K]. Session types call this plain merging [V, abstract](https://arxiv.org/pdf/2411.07452) |
| **B. Guarded effects** | a case's effect may carry a `when`; a path must equal the case's effects filtered by its literals | coarser cases; branching can hide inside effects, so coverage must count effect guards |
| **C. Weak simulation** | the summary as an automaton simulates the full graph with internal nodes silent | handles loops natively, polynomial; needs an automaton semantics for summaries and failures are harder to name than a path |
| **D. Witness per case** (add to any) | each case has at least one path | catches invented or empty cases at almost no cost; the "must" side of SMASH [V, abstract](https://www.microsoft.com/en-us/research/?p=158295) |

### 3.4 Name truth

Høst and Østvold derive rules per name phrase from a corpus and flag naming bugs, the closest precedent [V, abstract](https://www.cs.tufts.edu/~nr/cs257/archive/edvard-karlsen/debugging-names.pdf). Linguistic-antipattern rules are precise when structural ("get" returns void: 100%) and weak when semantic (31–43%) [V](https://ar5iv.labs.arxiv.org/html/2107.08344). Learned detectors of inconsistent names drop sharply on a realistic benchmark [V, abstract](https://arxiv.org/abs/2501.12617v1). This repository measured a noun-and-footprint check at 15 of 20 flags right (F-L4) [K]. Lesson: keep name truth a structural map from nouns to the footprint (store, field, port, predicate) [I].

## 4. Backends: what the platforms do

### 4.1 Claude Code headless (`claude` 2.1.337, run locally)

- Every flag 9.3 names exists, `--max-turns` is documented but missing from `--help`, `--setting-sources ""` is accepted [V](https://code.claude.com/docs/en/cli-reference). `--tools ""` does not remove MCP tools; `--disallowedTools "mcp__*"` does [V, same page].
- `--output-format json` returns `is_error`, `subtype`, `result`, `structured_output`, `total_cost_usd`, `api_error_status`, `usage` with `cache_creation_input_tokens`/`cache_read_input_tokens`, and `modelUsage` keyed by model id [V, local run]. The answering model is the keys of `modelUsage`; with fallback there can be several [I].
- **`--json-schema` is validation, not constrained decoding:** Claude Code adds a `StructuredOutput` tool, validates its input against draft-07 and re-asks on a mismatch; when no attempt passes, `subtype` is `error_max_structured_output_retries` [V](https://code.claude.com/docs/en/agent-sdk/structured-outputs). Schemas declaring a newer draft than 07 are rejected (stated for the SDK) [V]. A schema answer took 2 turns [V, local run].
- Not signed in: exit 1, `is_error:true` with `subtype:"success"`, `result:"Not logged in · Please run /login"` [V, local run]. So the outcome is read from `is_error`, never `subtype`. `claude auth status` exits 1 when signed out, a preflight [V]. A missing binary is a spawn `NotFound` [I].
- No temperature control, and the API rejects `temperature` on current models [V, claude-api reference]. **No backend gives repeatable answers; R9's byte-identical second build holds only because every task hits the cache** [I].

### 4.2 Messages API

- Structured outputs: `output_config.format = {type: "json_schema", schema}`, all current models, works in batches [V](https://platform.claude.com/docs/en/build-with-claude/structured-outputs). Every object needs `additionalProperties: false`; no recursion, `oneOf`, `not`, numeric or string-length limits; at most 24 optional and 16 union-typed parameters per request; changing the schema invalidates the prompt cache.
- Prompt caching: `cache_control` 5 min or 1 h, up to 4 breakpoints, minimum prefix 512 tokens on current models, writes 1.25×/2×, reads 0.1× (0.05× on Opus and Sonnet 5.5) [V](https://platform.claude.com/docs/en/build-with-claude/prompt-caching). Caches are per model [V], so a prefix is shared within one task kind, model and schema [I].
- Message Batches: up to 100,000 requests, most finish within an hour, expire at 24 h, 50% off, stacks with caching (hits best-effort, 30–98%) [V](https://platform.claude.com/docs/en/build-with-claude/batch-processing). **A build of several rounds, one batch each, may take hours** [I].
- Retries: honor `x-should-retry` and `retry-after`; retry connection errors, 408, 409, 429, 5xx; a spend-cap 429 keeps failing; 401 is a bad key [V](https://platform.claude.com/docs/en/api/errors). Model ids: `claude-haiku-5-5` (small), `claude-sonnet-5-5`, `claude-opus-5-5` [V]. A `refusal` stop is a failed task, never cached [I].

### 4.3 Caches and replay elsewhere

| Tool | Key | Model in key | Lesson |
|---|---|---|---|
| DSPy | SHA-256 of the whole request minus credentials [V](https://github.com/stanfordnlp/dspy/blob/main/dspy/clients/cache.py) | yes | the key covers every byte that changes the answer |
| promptfoo | provider + prompt digest + config + variables; errors and empty answers not cached [V](https://www.promptfoo.dev/docs/configuration/caching) | yes | never cache failures |
| vcrpy | method, host, path, query, **not the body** [V](https://vcrpy.readthedocs.io/en/latest/configuration.html) | — | the classic cassette failure: every POST replays the first one |
| Bazel | digest of the whole action, tools included [V](https://bazel.build/remote/caching) | tools are inputs | hashing "template + inputs" misses a change in the code that assembles the prompt; hash the bytes sent |

9.4 leaves the model out of the key on purpose. That makes the cache a lockfile of accepted answers rather than a memo [I]: an answer is re-asked only when its inputs change, so the build needs a way to ask again on purpose, and the ledger is the only record of which model answered.

### 4.4 Rust crates

`ureq` 3.6.0, synchronous, no async runtime; every timeout defaults to none, so each must be set; turn off `http_status_as_error` to read the error body and `retry-after` [V](https://docs.rs/ureq/latest/ureq/config/struct.ConfigBuilder.html). `reqwest`'s blocking client runs a tokio runtime inside [I]. `schemars` 1.2.3 writes `minimum`/`maximum` on integers, which the API rejects, and defaults to draft 2020-12, which Claude Code rejects; `SchemaSettings::draft07()` exists [V, local source]. `jsonschema` 0.65.0 validates drafts 4 to 2020-12 [V], which `agent` and `replay` answers would need. None is a dependency today.

## 5. What this means for the design

1. **The cache is the determinism.** R9 holds only through cache hits; a cold build is never repeatable. The cache must be a committed or shared artifact for CI (`replay`), and its key must cover the exact bytes sent minus the model.
2. **Guard algebra and summary agreement can share one walk** over the full behavior's paths (3.2-B with 3.3-A and D), with no dependency, and every failure names a concrete path a repair can quote. Report-jobs' behaviors are small enough; a path cap is a limit to test.
3. **The schema must be written for the lowest common denominator**: draft-07, every field required, no numeric limits, no `oneOf`, `additionalProperties: false`, so that one schema serves `agent-cli`, `api` and the validator.
4. **Batches trade hours for half the price.** Per round, a small round is faster synchronously.
5. **Stage 4 can be tested only on report-jobs**, the one project whose stage 3 runs (F-C1).
