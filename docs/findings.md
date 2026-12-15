# Findings

Facts established so far: two trials of the design done by hand (S, Z), surveys of published work (R, U), runs of Mental and of research harnesses on outside projects (L, B, G, C, I, M, V), and outside facts checked (X). The [specification](specification.md), the [resolution design](resolution.md) and the [guidelines](guidelines/README.md) cite them by number.

Only B, G, C, I, M and V come from running Mental. S and Z were written by hand, and their working files are gone. The surveys behind R and U, the research harnesses of L, I, F-R14, F-R23 to F-R25 and F-A1 to F-A9, and the milestone plans that hold decisions D6 to D14 were removed on 2026-12-15; their reports, notes, code and plans are at commit 25b267c.

**Contents:** [S: the hand-compiled model](#s-the-hand-compiled-model-of-report-jobs) · [Z: one run at seven levels](#z-one-run-at-seven-levels) · [R: research](#r-research) · [L: ladder strategies on rq](#l-ladder-strategies-on-rq) · [B: `mentalc build` on outside projects](#b-mentalc-build-on-outside-projects) · [G: the gate on outside projects](#g-the-gate-on-outside-projects) · [C: stage 3 on outside projects](#c-stage-3-and-the-checks-on-outside-projects) · [I: SCIP indexes](#i-scip-indexes-experiment-r4) · [M: stage 4 by `agent-cli`](#m-stage-4-by-agent-cli-on-report-jobs) · [V: cut runs against static classes](#v-cut-runs-against-static-classes-experiment-l7) · [U: unresolved references](#u-unresolved-references-and-dependencies) · [X: outside facts](#x-outside-facts-checked)

## S. The hand-compiled model of report-jobs

**What was done.** The whole pipeline was simulated by hand on [`examples/report-jobs`](../examples/report-jobs/), about 150 lines of Python: a FastAPI service, two Celery worker replicas, a scheduled job, a command-line tool, Postgres, Redis and S3. Every record was written in the planned format, two runs as traces, and a fix was applied and replayed.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-S1** | Frameworks own cases outside the handler: request validation (422) and unhandled exceptions (500) happen in FastAPI. | These cases belong to the framework's pack; a handler's behavior covers only the handler. |
| **F-S2** | Replicas and per-instance config did not fit in the entity records. | Instances have their own records. |
| **F-S3** | Listing, per node, the predicates it *decides* was easy and made "not known yet" concrete. | Ordered reads are part of every behavior. |
| **F-S4** | The "insert conflict" case cannot happen with one activation; only search reaches it. | A case that looks dead in single runs is never removed. |
| **F-S5** | Time conditions ("stuck for 15 minutes") work as choices of the environment; no clock is needed. | Time predicates are choices. |
| **F-S6** | `WEBHOOK_URL` is unset, so the webhook is never called in this deployment, yet the branch is real. | Unreachable-by-config is a binding, recorded as such. |
| **F-S7** | A new check found a real bug: a state whose only exits need a message that may never exist (a *stranded* state). | The machine check includes stranded states. |
| **F-S8** | One path answers 202 because of the route decorator, not the handler body; without the pack's summary the LLM would get it wrong. | Compile units include pack summaries. |
| **F-S9** | Anchors kept outside the records left the model unchanged when lines moved. | Anchors live in their own file. |
| **F-S10** | Extraction gave 5 files, 41 call edges, 6 entry points and 2 state variables. The model had 23 entities, 26 ports, 18 wires (16 matched exactly, 1 by heuristic, 1 depending on an environment value), 13 instances, 15 predicates and 6 behaviors. The estimate was 15 LLM calls for the first build and 3 after a fix. | Cost per port is the number to measure first (F-M1 measured it). |
| **F-S11** | Four bugs were found (table below). The race was predicted by a static check, then found by search with bounds of 1 request, 2 replicas, 1 duplicated delivery and 1 preemption; the minimized witness had 23 steps. After the fix the stored schedule no longer reproduced it, and a fresh search in the same bounds was clean. | A replay alone does not verify a fix; a fresh search does. Built: the acceptance facts of spec 12.3. |
| **F-S12** | Three of the four bugs follow from mechanical facts alone (read and write sites, a pack rule, the replica count, a unique constraint). Only the stranded state used an LLM-written lifecycle, and most of it follows from the enum and the write sites. The mechanical facts are hard to read: control-flow graphs where the model gives a few named cases. | Mechanical facts and LLM judgments stay apart. |
| **F-S13** | One link-time fact makes the race possible: with `task_acks_late = True` on Redis, the Celery pack makes delivery at-least-once. | Channel properties on wires come from packs bound by config. |
| **F-S14** | The hand model missed a crash on every request. With SQLAlchemy's default `expire_on_commit=True`, `api.py:33` and `tasks.py:75` read `report.id` after their session closed, raising `DetachedInstanceError`: every `POST /reports` stored a `PENDING` row and answered 500, and `requeue_stuck` crashed before re-queueing. The same default turns each attribute read after a commit into a hidden `SELECT`. Checked in a stand-alone script on SQLite with SQLAlchemy 2.0.36. The example now sets `expire_on_commit=False`, which keeps every line number and the four bugs. | The SQLAlchemy pack models session configuration: expiry on commit makes later attribute reads into reads of the store. |

| Bug | What happens |
|---|---|
| Duplicate claim | Both workers read `PENDING` before either writes `RUNNING`; both build and upload the report. |
| Lost update | `requeue_stuck` loads a `RUNNING` row and writes `PENDING` without re-checking; a `DONE` written in between is overwritten. |
| Unhandled conflict | Two requests with the same idempotency key both pass the lookup; the second insert violates the unique constraint and gets a 500. |
| Stranded row | The API commits a `PENDING` row, then fails to queue the task; nothing ever picks the row up. |

## Z. One run at seven levels

**What was done.** The duplicate-claim race was written by hand at seven levels, each step linked to the step it refines one level up, with a small checker for the links and a throwaway viewer.

| Level | Steps | New at this level | Passed through unchanged |
|---|---|---|---|
| Business | 4 | 4 | 0 |
| System | 6 | 6 | 0 |
| Services | 21 | 21 | 0 |
| Components | 26 | 26 | 0 |
| Mechanisms | 26 | 14 | 12 |
| Statements | 30 | 25 | 5 |
| Postgres internals (from the database's own model) | 34 | 9 | 25 |

| # | Finding | Consequence for the design |
|---|---|---|
| **F-Z1** | Zoom maps by step identity, not position: at services the two deliveries interleave, while the level above shows them in sequence. | Moving between levels follows the links between steps. |
| **F-Z2** | A level adds detail only where its vocabulary applies: mechanisms change 14 of 26 steps, the Postgres level 9 of 34. Every step was refined or passed through. | "Unchanged at this level" is a first-class notion; coverage of the step map is a check. |
| **F-Z3** | Entities split as well as steps: Postgres into the `reports` row and `orders`; the row gives up a status lock, implemented by row versions. One parent link per entity was enough. | An entity has a parent per level. |
| **F-Z4** | Each problem has a level where it can be named: symptoms at business and system, the duplicate delivery at services, the illegal write at components, "two holders" at mechanisms. Whether the fix (`… AND status = 'PENDING'`) works is decided only inside Postgres, by how READ COMMITTED re-checks a row. | Upper levels carry "cause further down" markers; isolation belongs to the database pack's own lower level (spec 15.3). |
| **F-Z5** | The database level has meaning only for database steps; everything else passes through. | A pack's own levels attach as a branch, not as a rung for the whole system. |
| **F-Z6** | The business step carries "deliveries: 2", a count of lower steps and a field of no single message. | A level's vocabulary needs derived attributes. |
| **F-Z7** | Concurrent steps in two workers have no real order. | Traces are partial orders; a view lets independent steps be flipped. |
| **F-Z8** | The links between levels were written per run; they belong in the model. | Any run can be shown at any level with no extra data. Built: spec 11. |
| **F-Z9** | The throwaway viewer (a sequence diagram, one level at a time, one zoom axis, one total order) is no design for the product. | The viewer is a separate, open study (spec 13). |

**Not tested here:** zooming in space and time at once; the fixed code; a project whose own domain has several levels. Levels produced automatically were tested later (sections L and V).

## R. Research

Surveys of published work, cut down to the conclusions still in force; "fed" names the part of Mental each shaped. Figures are from published studies, mostly on LLMs of 2023 to 2025. The survey of unresolved references is in section U, the SCIP experiment (R4) in section I. The implementation-guidelines survey (2026-11-14, about 35 Rust and analysis projects) became the rules of the [guidelines](guidelines/README.md) and has no findings of its own.

### Static analysis and LLM system models

What static analysis and LLMs each recover of a system's structure and behavior. Fed: the split between extractors and the LLM (stages 1 to 4).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R1** | Static call graphs are more complete than LLM-made ones: about 85% against 60% on Python ([Venkatesh et al.](https://arxiv.org/html/2410.00603v2), F-U22). | Structure comes from extractors. |
| **F-R2** | Specifications written by an LLM for a static engine double what it finds, 27 to 55 known vulnerabilities ([IRIS](https://arxiv.org/abs/2405.17238)). | The LLM writes summaries and names that mechanical tools use. |
| **F-R3** | When an LLM decides which reports or branches to drop, 27.5 to 45% of confirmed bugs are lost; when it only adds context to a sound analyzer, none are. | The LLM never removes a branch or decides feasibility. |
| **F-R6** | No production tool for Python, TypeScript or Go produces function summaries split by path condition, infers state machines from undeclared status fields, or links services across repositories. | These parts are built, not bought. |
| **F-R12** | Deployment and configuration files are the strongest signal for a system's architecture: Code2DFD recovers components at F1 0.98, connections 0.87 and endpoints 0.66 from them ([paper](https://arxiv.org/html/2412.08352)). | Deployment is read from Dockerfiles and compose files (spec 15.1, Later). |

### Type checkers and builds

How type checkers learn a project's layout (2026-11-17). Fed: the build model (spec 5).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R13** | Checkers get a project's units in one of three ways: guess from the files, run the build tool, or take a model the build exports. An exported model is small (units, files, dependencies, settings), as in Pyrefly's custom source database, rust-analyzer's `rust-project.json` ([docs](https://rust-analyzer.github.io/book/non_cargo_based_projects.html)) or a BSP target. Python checkers have the weakest notion of a unit, and running the build is common and unguarded. | Mental's build model is such an exported model, read without asking an interpreter. Built: stage 1. |

### Type checkers as libraries (the type-checker experiment)

Which Python checker to embed, with an experiment on 2026-11-17: Pyrefly 1.4.1 against ty 0.0.105 on report-jobs, full-stack-fastapi-template, Mealie, Redash and rq (about 88,000 lines), each set up by hand. Fed: ty in process (stage 1, sections B and I).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R14** | Resolved by ty / Pyrefly / either, and agreement where both resolve: calls (25,260) 88.5% / 91.6% / 92.2%, agree 99.7%; read receivers (31,312) 85.8% / 90.9% / 91.0%, agree 99.8%; write receivers (1,424) 94.6% / 95.6%; decorators (928) 99.6% / 98.3%; bases (966) 99.7% / 99.2%. Calls per project, ty / Pyrefly: report-jobs 93.5 / 90.9, the template 100 / 99.3, Mealie 95.7 / 98.1, Redash 72.5 / 77.9, rq 93.7 / 95.1. Pyrefly resolves more through return-type inference, but its `Never` drops writes on legacy SQLAlchemy `Column` models (5 of 8 writes in report-jobs). Neither resolves Celery task methods or boto3 clients; 34% of receivers both leave unresolved (987 of 2,880) are unannotated parameters. Time: Pyrefly 0.7 to 7.1 s, ty 0.4 to 3.1 s ([ty](https://github.com/astral-sh/ty)). Not measured: whether answers are right, Pyright's type server, mypy plugins. | ty, embedded (built). Correctness against runtime call edges is experiment R1 and a second checker R2 (spec 15.2). |

### Build gaps prior art

How PyCharm, Pyright and ty handle the three gaps of F-B9 (2026-11-25). Fed: decisions D11 to D13.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R15** | None of the three fails on a file that is no module; uv is the authority on installed groups for PyCharm and ty alike; all three call a subscripted generic class by the callee's type ([Pyright import resolution](https://github.com/microsoft/pyright/blob/main/docs/import-resolution.md)). ty resolves relative imports differently in and out of packages. | Built as F-B9 says. The ty asymmetry is for upstream; roots taken from how code runs (a script's folder) and naming migrations loaded by path are open. |

### Pack repositories

How Maven, Gradle, npm, Cargo, Go, Nix, CodeQL packs, typeshed and OCI registries store and share generated artifacts (2026-11-29). Fed: pack stores (spec 6.6).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R16** | Durable repositories separate published content from a cached result, key the result by the library's version, the format's and the generator's, look up stores in a fixed order, and record where each entry came from; Maven's local repository mixed origins until its resolver began to track them ([Maven Resolver](https://maven.apache.org/resolver/local-repository.html)). Integrity is layered: hashes, then immutable keys, then signatures. A consumer records what it used by coordinates and hash, as a lockfile. | Built: coordinates with format and generator, project then user store, `origin.json`, and the model's `pack` records with digests. Later: remote stores, signatures, version ranges, a publish command. |

### Source access

How about 40 compilers, indexers and file-system libraries read files from git, archives and dependencies (2026-11-16). Fed: `mentalc`'s source layer.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R17** | Tools that stay small turn every origin into one immutable tree at the edge and give the core only bytes by identity: content interfaces of 1 to 5 methods (typst 1, gopls 1, Buck2 5) against 25 to 83 in long-running hosts (Pyright 25, ty 26, fsspec 83) ([Go io/fs design](https://go.googlesource.com/proposal/+/master/design/draft-iofs.md)). A distribution's files are listed by its `RECORD`, never by walking; uv's cache keeps unpacked wheels with no archive hash, so it cannot be checked against `uv.lock`. | Built: the worktree and environment are read once at the edge, the stages are pure, and distributions are read by `RECORD`. |
| **F-R18** | No studied compiler or language server reads git; scalable indexers read git objects directly and never run git, which honours the repository's config (F-U15). OpenGrok's 13 drivers for other version control systems cost about 9,300 lines against 940 for git. A git reader in Rust: gix opened isolated, 58 to 88 crates, against git2's C library of about 124,000 lines ([git(1), security](https://git-scm.com/docs/git#_security)). | Reading commits without a checkout (spec 15.1, Later) reads git objects as data; other systems are converted to git outside Mental. |

### Model interpreter semantics

Operational semantics, DEVS, co-simulation, model debuggers and exploration tools, for how `mentalvm` runs a model. Fed: `mentalvm` (spec 12) and `mentaldbg` (spec 13).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R5** | The precedents agree on a small design: one step relation over configurations (as in [P](https://p-org.github.io/P/)), all nondeterminism in a recorded scheduler outside the rules, and concrete, symbolic and exhaustive runs as strategies over the same functions. Atomicity must be computed from what steps read and write; a wrong grain of atomicity is the best-documented failure of hand-written and LLM-written models. | Built: the interpreter, its scheduler and strategies (spec 12.1 to 12.3), move verdicts from footprints (spec 8.1). |
| **F-R19** | A run that cannot go on is one of several things (a model gap, a deadlock, an illegal write, a zero-time cycle), and replaying a stored schedule on a changed model has three outcomes per choice (matched, infeasible, diverged), for which no precedent was found. Debuggers of this kind are query engines over a recomputable trace (Pernosco, Whyline). | Built: run endings (spec 12.4), replay verdicts (spec 12.3), the debugger (spec 13). |
| **F-R20** | Code-to-model pipelines gain most of their repairs in 3 to 4 iterations; Specula spends $19 to $168 per project (median $57, 3.69 h) ([Specula](https://arxiv.org/html/2607.25333v1)). | Built: 3 repairs per unit, then the build fails (spec 9.2). |
| **F-R21** | Two bridges to the running system have precedent: conformance of observed logs and spans to the model (lockstep, constrained search, bounded alignment), where atomicity mismatch is the main source of false divergence; and handing a port to the real system under a unit contract ([FMI 3.0](https://fmi-standard.org/docs/3.0/)) with per-port policies (model, real, spy, capture, diff, as in Hoverfly). Lifting concrete state back into the model automatically has none. | Not built: observed traces are Later (spec 15.1); the hand-off to the real runtime is unplanned and would come last. |

### Verification and proof

What proof tools establish and what a result may claim (2026-11-17). Fed: what a result may claim (spec 12.5).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R9** | No tool proves that code has no bugs; each proves a stated property of a model under stated conditions, and says which. TLC holds for its chosen constants; unbounded results (TLAPS, Ivy) need an inductive invariant, usually written by a person. Kani: "Verification results are sound only if all unwinding assertions pass", it checks sequential code only, and its library models are assumptions ([Kani](https://model-checking.github.io/kani/soundness.html)). | Built: every result states its bounds and assumptions; pack rules are assumptions. |
| **F-R10** | LLM-written TLA+ of 11 real systems (SysMoBench, May 2026) parses almost always but conforms to traces of the code about 46% of the time and satisfies the invariants about 41% ([paper](https://arxiv.org/html/2509.23130v3)). It errs both ways: extra states (a set union where the code overwrites an old vote) and missing ones (two code steps fused into one guard). | An LLM-written record cannot be the basis of a proof; atomicity comes from evidence in the code. |
| **F-R11** | Bridges from a spec to code give evidence only. TLA+ trace validation found six bugs in CCF, and its authors say high-level specs alone "would not provide any guarantees about the production code itself". Specula reproduces every violation in the code (68 of 89 reported bugs confirmed) and claims no soundness. | Conformance with the code is evidence of faithfulness, never proof. |
| **F-R22** | Liveness ("every report is eventually delivered") needs a fairness assumption, which a recorded scheduler does not have ([fairness](https://hillelwayne.com/post/fairness/)); and no cutoff theorem carries a bounded result on report-jobs-shaped systems to any size. | Verdicts are safety within bounds. Properties, proof for any size and export to TLA+ are Later (spec 15.1). |

### Abstraction levels

How refinement, architecture conformance, hardware simulation and compilers relate several levels of description. Fed: levels (spec 11).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R4** | Every field that relates levels does three things: gives each level its own vocabulary and steps, records how lower state maps to upper state, and records which lower steps realize each upper step. Agreement is established per *pair* of adjacent levels, never end to end, and model checkers establish it by exploring states. | Built: the step map and the pair check (spec 11.3, 11.4). |
| **F-R7** | LLMs asked to write an upper level pass checks by making it permissive. Countermeasures: every case witnessed by a lower run, lower runs mutated so that some mutants fail, levels that restate the level below rejected. | Built: the pair check (spec 11.4); the merge test is stated in spec 11.2. Mutants are not built. |
| **F-R8** | Other projects have an LLM propose an abstraction that a tool checks. None has an LLM propose a named ladder of several levels, each with vocabulary, state mapping and behavior, derived from source and checked by an interpreter. | Where Mental is new. |

### Abstraction function (experiment on rq)

How 22 projects represent, obtain and trust an abstraction function, with an experiment on 2026-11-15 that scored 8 ways of building one on rq 2.12 (fakeredis 2.40, two actors, at most two preemptions: 2,097 runs, 554 anomalies, 20 seeded changes, 3 other versions). Eight LLM samples (Opus and Sonnet) cost $5.30. Fed: upper state (spec 11.5) and experiment A1. The numbers F-A1 to F-A9 are the survey's own.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-A1** | Lifecycle state alone is blind to most races: the status-only rule has recall 0.16, cone of influence 0.17. | Version one's upper state, known to be blind (spec 11.5). |
| **F-A2** | Select-and-guard, 4 named variables out of 113 plus 39 mined representation-invariant clauses, gives precision 0.94, recall 0.76, F1 0.84, determinism 1.00: all 10 harmful seeded changes shown, all 10 benign hidden. Selection without the invariant has recall 0.16 ([abstraction functions](https://6826.csail.mit.edu/2020/lec/l17.pdf)). | Select-and-guard is Later; A1 compares it with lifecycle state (spec 15). |
| **F-A3** | Observables must come from intent: operation outputs alone give recall 0.35; LLM-proposed observables made selection fail (conflicts 902 to 413 but no stable set); 46 of 113 candidates are observers the documentation names. | Observables are chosen by a computed criterion, not by the LLM. |
| **F-A4** | Whether an observer is pure is best checked by running it: a semantic purity check gives F1 0.75, a syntactic one 0.62. | Purity is checked by running. |
| **F-A5** | LLM-written abstraction functions are too fine (F1 0.45 to 0.47, 212 to 502 states against the reference's 98; names overlap between samples at a median Jaccard of 0.54). LLM-written invariants added to the mined ones give F1 0.91 to 0.97. | The LLM proposes invariants, never the function (specification P6). |
| **F-A6** | Some anomalies occur in sequential runs, so an intent invariant a run refutes may be a bug: filtering intent clauses against all sequential runs (Houdini-style) brought F1 back to 0.84. | A refuted intent invariant is triaged, not dropped (not built). |
| **F-A7** | The result, stored as data, holds across versions: F1 0.83, 0.85 and 0.82 on rq 3.0, 2.0 and 1.16.2, against 0.22 to 0.32 for status-only. | An upper state stored with the model survives versions. |
| **F-A8** | It found a real rq bug: `handle_job_success` loses its execution cleanup when its WATCH transaction is retried, in 2.0 and 2.12. Not reported upstream. | None. |
| **F-A9** | Without splitting the worker's operation into take and complete, 96 anomalies were false. | The step map comes before the abstraction function. |

### Multi-level models (experiment L1 on rq)

How to cut one run into levels by purpose (outcome, goal, activation, move, effect), measured on rq 2.12 (2,097 runs, 554 anomalous) on 2026-11-16, against an architecture ladder (design A: business, system, services, components, statements) and LLM-proposed ladders (design C). Section L continues it. Cost: $3.93 for naming and ladder samples, $1.34 for the stand-in reader. Fed: levels and the closing rules (spec 11).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R23** | LLM-proposed ladders are unstable: six free-form samples gave 3 to 4 levels each, only 3 of 6 nested, mean adjusted Rand index 0.75 between them (minimum 0.28), 0.01 of names shared, $0.30 to $0.65 per sample for one run. People segment events at changes of goal and cause ([Zacks et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC2263140)). | The LLM names, it does not cut (spec 11.4). `llm-ladder` is Later. |
| **F-R24** | Purpose levels show bugs an architecture ladder hides: under design A, 147 of 554 anomalies (27%), including all 20 runs of the real bug, show only at services; under closing rules every explaining cut is at most 6 lines (medians 6, 3 and 2). A stand-in reader answered developer questions at move from 9 to 15 lines (18 of 18); design A needed services (24 to 43 lines), and its statements level gave 6 wrong answers. | Built: closing rules (spec 11.2). |
| **F-R25** | Grain under closing rules, steps per run: outcome 1.2, goal 2.2, activation 3.3, move 7.3, on-chain effects 14.7, all effects 25.7; single-child shares 52%, 49%, 30%, 57%. Design A: 3.0, 5.5, 25.7, 38.0, 53.9. Causes sit at outcome 64, activation 205, move 285. Names identical across 6 samples: goal 37%, activation 21%, move 22%; one wrong name (*record worker heartbeat*). 43% of effects are support, and 84% of activations hold exactly one status change. Move classes by write set are stable at 0.50 and 0.46 (rq 3.0, 2.0), by call and closing function at 0.86 and 0.52; goals and activations at 1.00. | The baseline of section L; support steps and move identity (F-L9). |

### Decompilers

Decompiler lifting, control-flow structuring, idiom recognition and protocol state-machine recovery, to ask whether levels should be cut by per-level pattern libraries (2026-11-25). Nothing was measured on Mental. Fed: closing rules over patterns.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R26** | LLMs must not lift or structure: on real functions Hex-Rays reaches 0.418 coverage equivalence against 0.346 for the best LLM, and an LLM rewriting Hex-Rays output cut correctness by 17.2 to 52.2% while scoring as easier to read ([paper](https://arxiv.org/abs/2505.11340)). | The LLM never places a boundary (spec 11.4). |
| **F-R27** | Forcing every step into a vocabulary costs faithfulness: control-flow edit distance to the source is about 22.5 for structurers that keep gotos, 45.99 and 71.29 for two that force full structure ([SAILR](https://www.usenix.org/system/files/usenixsecurity24-basque.pdf)). Pattern libraries fail silently: synthesis found 31,612 instruction-selection rules missing in GCC and 36,365 in Clang. Small named automata of a broken shape, each hit tested for a witness, reproduced all known bugs in SSH and DTLS implementations. | Leftovers stay visible ("unchanged at this level", the coverage check). Patterns that label near-misses beside the closing rules are an untried option. |

### Levels in other domains

How business processes, mathematics, hardware, science, the military, safety, teaching, music and maps build multi-level explanations (2026-11-17; from abstracts and summaries). Fed: the two axes (spec 11.1) and object-centric outcomes (F-L5).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R28** | Levels follow purpose, not size (military doctrine defines strategic, operational and tactical by objective), and behavior and structure are separate axes (the Gajski-Kuhn Y-chart). Forcing one case notion on events causes convergence and divergence ([object-centric process mining](https://www.vdaalst.com/publications/p1450.pdf)). Subprocesses help by abstraction and hurt by fragmentation; results are mixed. | Built: zoom in time and in space as two axes; outcomes object-centric. For the viewer: open a step in place instead of switching the view, show the goal one and two levels up, and keep a way back to the opening level. |

### Trace visualization and script rendering

How one trace becomes views to watch, and how a browser would draw them without dropped frames (both 2026-11-15; rendering is inference only). Fed: the order of spec 13, a debugger without a picture first.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-R29** | Animation explains complex systems no better than good still pictures; for analysis, small multiples beat it in speed and accuracy; what a person does (step, predict, change inputs) matters more than what they watch ([Tversky et al.](https://hci.stanford.edu/courses/cs448b/papers/Tversky_AnimationFacilitate_IJHCS02.pdf)). People track about 4 moving objects, up to 8 when slow. Software cities are the one measured benefit: against a trace tool, users took 28% less time and were 39% and 61% more correct, in cities where nothing moves. | Stepping comes before watching; every moving view needs a still companion; a view follows one subject. |
| **F-R30** | LLMs that write animations tell the story well and get layout wrong ([paper](https://arxiv.org/abs/2502.19400)). A picture that depends only on a playhead over intervals makes seeking and stepping back free; zooming from a service to a statement changes scale by about 10^6, beyond a 32-bit float's 7 digits, so positions stay local to their container. | For the viewer (spec 15.1): a script is data over IDs and intents, never coordinates; the LLM chooses what to show, never where. |

## L. Ladder strategies on rq

**What was done.** Experiments L2 to L5 of the ladder strategies ran on 2026-11-17, first on rq (F-L1 to F-L6), then on report-jobs (F-L7 to F-L11), in a Python research harness whose code was at commit 25b267c. On rq: 2.12, with 2.0 and 3.0 for stability; 2,097 explored runs, 554 anomalous. On report-jobs: its real code (115 runs, 24 anomalous) and a copy that only moves lines. Each experiment changes one option of the strategy `closing-rules` and keeps the rest as in experiment L1, whose numbers the harness reproduced exactly. LLM calls: on rq, six naming samples and 18 stand-in reader calls ($1.65); on report-jobs, twelve naming samples ($0.69).

Terms:

- A move rule decides where a move closes: at every write (`every-write`), at the end of an optimistic transaction (`atomic-group`), or after a run of consecutive writes to the same key (`write-run`). A measured variant, `prefer`, changed nothing.
- The namer is given either a step's lower steps (`children`) or its main effect (`head`).
- A merge test decides when two adjacent levels are one: `single-child` (about four in five upper steps have one lower step), `band` (steps per run outside a range) or `span-overlap` (lower and upper steps of similar length).
- The name-truth check compares a name's nouns with the step's footprint.
- The stand-in reader is an LLM that answers developer questions from a cut of the run, counted in lines.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-L1** | Closing a move at the end of an optimistic transaction gives the same moves as closing at every write: no on-chain write falls inside an open transaction except its commit. | `atomic-group` is untested until a subject writes inside a transaction. |
| **F-L2** | `write-run` cut moves per run from 7.3 to 5.0, kept every cause at its level and every explaining cut at most 6 lines, and raised stability against rq 2.0 from 0.52 to 0.61. The stand-in reader answered all 18 developer questions from 7 to 11 lines, against 14 of 18 from 9 to 15. It is coarser than the hand grouping. | `write-run` is the default (F-L8). |
| **F-L3** | Giving the namer each move's head effect cut name-truth failures from 20 to 6 of 174 move names and removed *record worker heartbeat*, but did not raise agreement (22% identical either way). Activation names agreed less (21% to 6%), following the head move instead of the call. | The head is a truth aid for move names, not a stability aid; names are generated once and stored. |
| **F-L4** | A name-truth check by nouns and written key families flagged 20 of 174 earlier move names, 15 of them right: words naming the step's own call, and lists that hold what the name mentions. | The check needs the glossary's knowledge of what a thing contains and exempts the call's own words. |
| **F-L5** | Filing each goal under one outcome hides, in 8% of outcomes, a change made to that outcome's own job. Listing a goal under every job it changes costs nothing. | Outcomes are object-centric. |
| **F-L6** | Of three merge tests, only `single-child` merges the levels that restate a neighbour (stage and exchange into goal) and keeps every level that names causes. The band and step-length overlap tests would merge move into effect, losing the level that names 285 of 554 causes, as most moves are one effect long. | Merge test `single-child`; step length alone does not separate levels. |
| **F-L7** | Report-jobs' real code, one database read, commit, upload and message at a time, gives 115 runs at two preemptions. The 24 anomalous ones are three of its four known bugs; the fourth (the stranded row) needs no concurrency, so the sequential-run oracle cannot see it. | Sequential bugs need another oracle: the machine check. |
| **F-L8** | On report-jobs all three move rules give identical moves: the only write inside an open transaction is the upload, which ends the activation, and no two consecutive writes go to the same key. | `write-run` is the default; `atomic-group` and `prefer` changed nothing on two subjects. Built: spec 11.2. |
| **F-L9** | Moves identified by their closing call site (`generate_report:32`) survive a change that only moves lines 5% of the time. Identified by function and order of the closing site in it, all 11 classes survive and none collide. Without the write set, the same identity scores 0.875 and 0.50 on rq's versions, as the function-only identity does. | Move identity: call, closing function, order of the closing site. Built: spec 11.3. |
| **F-L10** | On report-jobs, `head` raised exact agreement on move names from 9% to 21% without loss of truth. Activations did not gain, and two Opus samples let the SQL word "insert" into 5 names. | `head` for move names, with the barrier check; `children` for activations and goals. |
| **F-L11** | On report-jobs, as on rq, only `single-child` merges exactly stage and exchange into goal and keeps every level that names an anomaly; the other two tests would merge activation into move. A stage signature that kept subject ids made 8 runs look named at stage, as report-jobs' ids depend on creation order. | `single-child` decided on two subjects; level signatures never include ids. |

## B. `mentalc build` on outside projects

**What was done.** Step 9 of milestone 1, on 2026-11-23: `mentalc build` on rq and full-stack-fastapi-template at the commits of the type-checker experiment (F-R14), each with the setup its diagnostics asked for. Its sites were paired one by one with the ty answers that experiment recorded (same file, line, kind and name). Experiment B1 then did the same on Mealie and Redash as committed (F-B7 to F-B9). Rates are over `rq/`, `backend/app/`, `mealie/` and `redash/` without tests. The pairing script was in the experiment's harness (commit 25b267c).

| # | Finding | Consequence for the design |
|---|---|---|
| **F-B1** | Resolution matches the experiment. rq: 93.7% of 2,774 calls and 99.1% of 537 write receivers resolved, and every decorator; the template: every call, decorator, base class and write receiver. Of calls both resolve, 2,542 in rq and 413 in the template name the same target; the rest differ by the rule that a call to a class names the class, not its `__init__`. Of 5 rq calls only the experiment resolved, 2 are `unreachable` (ty narrows `if not isinstance(entry, str)` on `entry: str` to `Never`), 2 `ambiguous` (a union with `Unknown`), 1 a call of a call's result. Whole trees: rq 17,123 sites in 1.9 s, the template 1,168 in 0.5 s (release build). | ty in process holds on outside code; speed is no concern at this size. |
| **F-B2** | `self` and `cls` did not resolve: 483 of rq's 537 write receivers and every `cls()` were `not_found`, as ty types `self` as `Self@method`, whose class is crate-private. report-jobs writes through no `self`, so its reference missed it. | Fixed: `mentalc` names the class of the method that holds the site (wrong only for an outer method's `self` inside a nested class). Fixtures hold `self`, `cls`, `self.__class__` and `self` in a nested function. |
| **F-B3** | Neither project builds as committed. rq has no `uv.lock`; once locked, its lock holds 8 dev tools twice (Python 3.10 and later), which `mentalc` refuses (`lock-ambiguous`); the fix its message names, `environments` under `[tool.uv]`, worked. The template is a uv workspace whose root has no `[project]`, and `backend/` has its lock and environment at the root. | Decided and built 2026-11-23: a workspace is read as uv reads it, one build unit per member (spec 5). The template builds at the root and in `backend/` to the same unit, 76 pins and 1,164 sites. |
| **F-B4** | rq's `try: from setproctitle import setproctitle` / `except ImportError:` gave `module-missing` and exit 1. | Decided and built 2026-11-23: an import guarded by a handler naming `ImportError` or `ModuleNotFoundError` stays `missing_module` with the warning `module-optional`. rq builds, exit 0. |
| **F-B5** | Escapes hold most unresolved sites that would count. Unresolved decorators, bases and escapes: rq 153 in the whole tree (149 escapes, 124 `no_type`) and 35 under `rq/`; the template 4, all `__name__` or `__file__` handed to a library call, which ty does not declare. | Decided and built 2026-11-23: with no declaration, a known type that cannot be called is no escape (template 4 → 0, rq 149 → 133); gaps count only in modules code reachable from an entry point imports (built in milestone 2). |
| **F-B6** | All 504 rq targets in redis are in the pin `types-redis`, a dev-only stub package, as ty prefers stubs. | Decided and built 2026-11-23: a target's pin is found by the runtime module, not by name. All 504 targets are in `redis`. |
| **F-B7** | Experiment B1: the build model sets ty up as the hand setup did. On Mealie and Redash after `uv sync --frozen` alone: Mealie 94.4% of calls (experiment 95.7%), every decorator, 93.7% of write receivers (96.8%); Redash 73.4% of calls (72.5%), 99.4% of decorators (98.3%), 77.2% of write receivers (78.1%). Paired site by site, 12,582 calls in Mealie and 5,087 in Redash name the same target. No difference comes from the setup; each comes from a rule (a call to a class names the class; an unmatched signature names the declaration; a call of a call's result is `dynamic`; a declared callee with no type is `no_type`), the pairing script, or F-B9. Whole trees: Mealie 42,210 sites in 6.4 s, Redash 21,804 in 1.8 s. | B1 is answered yes on all five projects: the checker needs no setup beyond the build model. |
| **F-B8** | A write to a module (`grouping.MAX_GROUPING_TOKENS = …` in Redash) was named after the file's opening comment: ty's "go to type definition" of a module focuses the whole file. 16 sites. | Fixed, with a fixture: both are the module. |
| **F-B9** | Three gaps new to this section. Files under a root that are no module: Mealie's `dev/code-generation/utils/` imports siblings relatively under a folder that is no package name (19 `module-missing`), and its alembic migrations are loaded by path (111 sites `not_found`). Dependency groups `uv sync` leaves out: Redash sets `default-groups = []`, so 71 test imports and 9 driver imports are `module-missing`, with a fix that changes nothing, while the build pins all 245. A call of a subscripted generic class, `HttpRepo[A, B, C](…)`, is `dynamic` (19 in Mealie). | Decided 2026-12-07 as PyCharm, Pyright and ty do (milestone 3's decisions D11 to D13; F-R15), and built on fixtures in milestone 3's step 0 (Mealie and Redash not rebuilt). `module-missing` is an error only where an entry point reaches the import, else the warning `module-missing-unreached`. A file that is no module is named by its path under the root, and targets in it resolve. Pins follow what `uv sync` installs, and the fix names the group left out. A subscripted class is a call of the class. |

## G. The gate on outside projects

**What was done.** Step 9 of milestone 2, on 2026-12-04: `mentalc build` with facts and the gate on rq and the template, at the commits and setup of section B. Release build; root causes counted from `diagnostics.jsonl`. A counterfactual run added `APIRouter` slots to the FastAPI declaration in a local build only. This is where experiment R3 starts.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-G1** | rq: 17,107 sites, 9 entry points, 87 effects (61 clock, 26 random), 3,148 call edges, 1,852 obligations, 4 configuration reads, in 2.5 s. The template: 1,164 sites, 50 effects (40 through SQLAlchemy's pack via `sqlmodel`'s `Session`), 157 call edges, 272 obligations, in 0.5 s. Neither has a tracked field: rq stores in Redis and the template in `sqlmodel` classes, and neither has a declaration. | Speed is no concern. Facts are only as wide as the declarations. |
| **F-G2** | The template passed the gate with nothing checked: its routes are on `APIRouter`, which had no slots, so no entry point, no gap, exit 0. With slots (counterfactual) it finds 23 routes and exits 1. | Decided and built 2026-12-07 (milestone 3's decisions D6 and D7): no entry point is the error `entry-missing`, naming the packages whose slots matched nothing; `APIRouter` has slots, and a route records its `router` beside its `path`, composed with prefix and mounting in stage 5. |
| **F-G3** | rq: 62 root causes over 283 counting sites. `redis` has no declaration and holds 188 sites, `croniter` 3. The other 60 are bindings the checker cannot follow: 50 `no_type` (unannotated parameters such as `cli_config`, 19 sites in 4 commands; names from unannotated calls), 6 `unreachable`, 2 `not_found`, 1 `ambiguous`, 1 `dynamic`. | Grouping by package and binding turns 283 sites into 62 things to fix; two declarations close two thirds of the sites. |
| **F-G4** | `unreachable` is sometimes narrowing, not dead code: in rq's `WorkerPool.start`, ty calls a loop branch dead that a signal handler makes live, and 4 sites got the fix "remove the code". | Decided and built 2026-12-07 (D8): an `unreachable` site counts, its fix says the checker narrowed a type and may be wrong, and the branch stays in the model. Narrowing assumes nothing changes a value out of sight, which mypy keeps on purpose ([mypy 11969](https://github.com/python/mypy/issues/11969)). |
| **F-G5** | With routes (counterfactual), the template has 10 root causes over 116 sites: 7 packages with no declaration (`sqlmodel` 83 sites, `pyjwt` 9, `pwdlib` 8, `pydantic-settings` 4, `starlette` 3, `emails` 3, `jinja2` 3) and 3 imports of pydantic's `EmailStr`, `ambiguous` as pydantic defines it under `if TYPE_CHECKING:` and in its `else`. | Decided and built 2026-12-07 (D9): the `EmailStr` split is one target (a resolver bug, fixed). Where the two sides lie in different modules, the target is the side that runs, the `else` (in the specification, built when a project meets it). |
| **F-G6** | Facts cover tests too: 3 of rq's 4 configuration reads and 2 of its 3 `config-optional` warnings are about test switches. | Decided and built (D10, milestone 3 step 0c and milestone 5): facts cover the whole unit; warnings and configuration inputs keep to what an entry point reaches. |
| **F-G7** | Again on 2026-12-08, after milestone 3's step 0: rq unchanged (F-G3). The template finds its routes and fails: 7 root causes over 111 sites, all packages with no declaration, no `site-unresolved`. Of 23 route decorators, 20 are entry points: FastAPI's declaration has no `patch` slot, so three `@router.patch` routes, and what only they reach, are not counted, with no diagnostic. Mealie loses 3 `patch` routes the same way. | A declaration that covers part of a framework silently hides the rest; `entry-missing` catches only the case where no slot matched. The `patch` slot is still missing (owner's question). |
| **F-G8** | Mealie fails the gate with 477 errors over 1,047 counting sites (41,753 sites, 146 pins, 289 entry points, 4.7 s): 1 `declaration-version` (it pins SQLAlchemy 2.1.8; the declaration covers `>=2.0, <2.1`); 32 packages with no declaration over 439 sites, led by `fpdf2` 120, `starlette` 119, `httpx` 25; 444 bindings over 608 sites (`no_type` 290 over 440, `ambiguous` 62, `not_found` 43, `dynamic` 37, `unreachable` 12), largest the application's own (`RecipeModel`, 22 sites). The 19 `dev/code-generation/` imports are now warnings. | A first successful build needs SQLAlchemy widened to 2.1, 32 declarations and at least 444 annotations or acceptances. Declarations hold 42% of the sites, bindings 93% of the root causes; what one acceptance covers is the first question of `mentalc.toml` (owner's). |
| **F-G9** | Redash cannot be measured yet. `uv sync --locked` fails on a stale lock (`26.10.0.dev0` against `26.11.0-dev`); with `--frozen` the build stops at `entry-missing` (21,767 sites, 1.8 s). Flask has no declaration: 34 commands are `@manager.command` on Flask's `AppGroup`, whose `command` overrides click's; 31 routes resolve to `Scaffold.route`; 66 Flask-RESTful resources are registered through the repository's own wrapper `ApiExt.add_org_resource`. 11 functions are rq's `@job`. The F-B9 fixes hold: 104 pins, not 245; 80 `module-missing-unreached` and 100 `module-optional` warnings. | R3 on Redash waits for a Flask declaration with `AppGroup.command`, `Scaffold.route` and resources registered by a call, a form no slot has: a selector must follow a call through the repository's own function. |

**R3 on four of the five projects.** A first successful build needs, for rq, 2 declarations and about 60 annotations or acceptances; for the template, 7 declarations and a `patch` slot; for Mealie, SQLAlchemy widened, 32 declarations and at least 444 annotations or acceptances. Redash stops before the gate. Report-jobs builds. By sites, missing declarations dominate rq (191 of 283) and the template (all 111) and hold 42% of Mealie's; by count, untyped bindings dominate everywhere but the template.

## C. Stage 3 and the checks on outside projects

**What was done.** Step 10 of milestone 3, on 2026-12-08: `mentalc build` with stage 3 and the static checks on rq, the template, Mealie and Redash at section B's commits, each in a fresh clone where only `uv sync` ran (rq with `environments` and `--exclude-newer 2026-11-18T00:00:00Z`; the template `--locked`; Mealie `--locked --python 3.14`; Redash `--frozen --python 3.13`). uv 0.13.13, release build, median of three runs. Stage 3 runs only after a clean stage 2, so a counterfactual build in a copy ran it anyway, and again with SQLAlchemy's declaration widened to `<2.2`; none of it is committed.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-C1** | Stage 3 runs on none of the four: each stops at stage 2 (F-G7 to F-G9) and exits 1 (rq 1.35 s, template 0.41 s, Mealie 4.7 s, Redash 1.76 s). | As designed: a model on an incomplete gate would claim what it has not seen. Report-jobs is still the only project with a mechanical model. |
| **F-C2** | Counterfactual: entities, stores, ports, state variables, machines, predicates, behaviors, moves are rq 1, 0, 9, 0, 0, 30, 8, 0; the template 1, 0, 20, 0, 0, 27, 17, 0; Mealie 1, 0, 289, 0, 0, 196, 211, 0 (the same widened); Redash nothing. No move, so no `move-race`, `outcome-unhandled` or `state-stranded`. No store: Redis and `sqlmodel` have no declaration, and Mealie's `DeclarativeBase` with `mapped_column` is a form the store rule lacks (widened, it gains 152 effects but no stored class). | Moves and machines are only as wide as the store rules. Mealie needs SQLAlchemy 2.1 with `DeclarativeBase` and `mapped_column`; the template a `sqlmodel` declaration; experiment M1 on rq a Redis declaration whose keys are stores (owner's questions). |
| **F-C3** | Counterfactual: a behavior is its handler's own flow, so it sees little of a layered application. In Mealie (widened) no read of 57, no write of 21 and 1 flush of 74 are in a handler's own flow; the queries live in repositories behind `self.repos`. In the template 5 of 9 reads, 6 of 15 writes and 6 of 16 flushes are. 78 of Mealie's 289 ports have no behavior (unresolved or unreachable calls), 3 of the template's 20, 1 of rq's 9. | Mealie meets the condition for lifting that shortcut in substance: a call node should open into its callee's flow before stage 3 is measured on such applications (owner's question). |
| **F-C4** | Stage 3 and the checks cost 0.0 to 1.2 s (rq +0.9 s, template +0.0 s, Mealie +1.2 s, Redash +0.4 s with nothing derived). | Speed is no concern; a stage that derives nothing yet takes 0.4 s is worth a look when next timed. |

## I. SCIP indexes (experiment R4)

**What was done.** On 2026-11-26, two SCIP indexes of the five Python projects (scip-python 0.6.8; Pyrefly 1.5.0's `--report-scip`) were paired site by site with `mentalc build`'s sites and ty answers, and scip-java 0.14.2's index of three Java projects (spring-petclinic, mockito, spring-boot-realworld-example-app) with a tree-sitter site walk. Each also ran on copies broken on purpose. A second run the same day measured a thin tool on javac's API (JDK 17 `JavacTask`, one 370-line file) on the same sites. The harness, corpus pins and raw counts were at commit 25b267c.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-I1** | Of 39,462 Python sites (tests left out), ty answers 90.5%, Pyrefly's index 93.4% and scip-python's 90.4%; where both answer, Pyrefly names ty's target on 99.0% and scip-python on 96.9%. Of 50 disagreements read per index, Pyrefly was wrong once (in 34 it named the declaration where ty names what runs, such as the function under `@lru_cache`); scip-python 7 times. Both answer about a third of ty's `no_type` sites (867 and 916 of 2,743). | Python keeps ty; Pyrefly's SCIP output is a candidate second source for R2; scip-python is not. |
| **F-I2** | A SCIP index carries no reason. With `boto3` uninstalled both Python indexes give `import boto3` a file-local symbol and scip-python exits 0; a missing method gets no occurrence; `getattr(s, "commit")()` gets nothing for the outer call. No index of the eight projects fills `diagnostics`; the Python indexes set no symbol kinds, and scip-python marks writes as reads. | Every unresolved reason needs another source: the checker or the compiler. |
| **F-I3** | A symbol's package does not reliably say own code or dependency: scip-python credits a dependency's submodules to the project (`fastapi.applications.FastAPI` right on 70.2% of sites); scip-java names a multi-module build's own classes by Maven coordinates (mockito: 11 own by package, 8,669 by a definition in the index). Pyrefly's packages are right on 99.7%. | `Resolved` against `External` comes from a definition in the index or the module's file, not the package. |
| **F-I4** | On 21,965 Java sites, 99.8 to 100% of imports, calls, constructors, `this(…)`, `super(…)`, annotations, base types and `catch` types get a global symbol naming what the source names (63 of 63 read by hand right). No member of a static import is named (264 of 264); Lombok's generated getters give 5 calls two symbols. | For targets, an index is as good as the compiler it runs in. |
| **F-I5** | The index decides overrides (188 of 2,552 method declarations override outside code, once its habit of relating implementations with the same flags is allowed for) but not arguments: all 3,607 names handed to a call need a type to decide whether they escape, and the index has types only as hover text. Lambdas have no name (106). | Escapes need a type source beside an index. |
| **F-I6** | A Java index is all or nothing and runs the build. A removed dependency, a missing method or Lombok off each fail the build, and no index is written; javac's errors are only in the build log. A reflective call indexes as `Method#invoke()`. The Maven route fails on macOS (bash 3.2 rejects an empty array under `set -u`). mockito's build published a Gradle Build Scan to an outside service while being indexed. | One missing dependency removes a whole project's answers; whoever runs an indexer runs the build, with what it sends. |
| **F-I7** | javac's API answers on code that does not compile: `JavacTask.analyze()` attributes every class whatever the error count, each diagnostic with file and line. A removed dependency gives 4 errors and leaves all 771 other sites answered; a missing method `cannot find symbol` and 785 others answered; Lombok off 213 errors, with 2,165 of 2,562 sites answered in the files that have one. | A Java tool on javac gives a reason per site and keeps the rest, as ty does for Python. |
| **F-I8** | The thin javac tool answers 98.0% of the 21,965 sites (the index 82.3%), including static-import members, every argument's callee and type (116 of 3,607 are a repository type handed to outside code) and every lambda's interface. It names the same target on 17,535 of 17,537 sites both name (the 2: `toString()` on an interface that redeclares it); overrides agree on 2,552 of 2,552. It needs the build's module and processor paths, one internal API, and 0.6 to 1.6 s and 204 to 542 MB per module on a warm Gradle cache. | Decided 2026-12-07: the Java checker is a thin tool on javac's API (milestone 3's decision D14); not built. |

## M. Stage 4 by `agent-cli` on report-jobs

**What was done.** On 2026-12-09, `r9_agent_cli_builds_are_deterministic` (`mentalc/tests/report_jobs.rs`) built a fresh copy of `examples/report-jobs` twice with the default `--llm agent-cli` (the `mentalc` of commit `0428d6f`, the test as committed in `d9a34b3`), with Claude Code 2.1.337 on a subscription and `ANTHROPIC_API_KEY` removed. It ran once, with the owner's yes; its call ledger was not kept.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-M1** | The first build asked 60 tasks in 19 calls (names packed up to 25 a call); 9 calls were repairs, and every unit ended checked: exit 0, no `*-unchecked` warning, the same five warnings as the replay build. `stage 4: tasks 60, from the cache 0, calls 19, repairs 9, tokens 128358, cost $0.33`, 197.6 s for the whole build. The cost is `claude`'s figure at list prices. | The default backend builds report-jobs end to end with no key, in about 3 minutes for a third of a dollar. Repairs nearly doubled the calls; the next live run should keep its ledger. |
| **F-M2** | The second build took every answer from the cache: calls 0, cost $0.00, exit 0, 0.5 s. Every file under `.mental/` but `calls.jsonl` was byte-identical to the first build's. The names were not compared with `answers.jsonl`. | Once the cache holds the answers, a rebuild is reproducible and free; variation enters only on a cache miss. |

## V. Cut runs against static classes (experiment L7)

**What was done.** On 2026-12-12, `l7_static_classes_match_cut_runs` (`mentalvm/src/levels/tests.rs`, under `RUN_SLOW_TESTS`, release build) walked every path of report-jobs' committed model with no visited set, within the map check's sequential bounds plus one duplicated delivery (one request, schedule firing and command; one activation per port; no preemption; one turn and one retry). On each path the levels' projection cut activation instances by the closed moves they ran and goal instances by actor and port, and looked each up among `step_class.jsonl`'s classes. Instances are counted per path.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-V1** | 144,234 paths in 18.6 s at 9 MB peak cut 398,678 goal and 1,029,832 activation instances, none outside the classes `mentalc` derived; no path ended in a violation. 11,726 activations were still open where the turn bound cut their path, counted apart. Without the duplicate: 380 paths, 1,105 goal and 1,964 activation instances, 24 open, same result. | F18 holds on report-jobs under these bounds: the map's static classes miss no behavior a run shows. |
| **F-V2** | One class is reached by no path: `command-retry-callee-s-commit`, the operator's retry that commits. The operator reads the report by an argument no run binds to a row, so the retry refuses on both branches. | A limit of the model, not the bounds. |

## U. Unresolved references and dependencies

A survey of 2026-11-14 in two rounds: a broad survey, then a re-read of the primary source of every claim the design leans on. It fed the [resolution design](resolution.md). The resolution design replaced its recommendation (a ladder that executes nothing, a gate that fails only where a gap changes the model, counts per unit) and is built as stages 1 and 2. LLM figures come from models of 2024 and 2025.

| # | Finding | Consequence for the design |
|---|---|---|
| **F-U1** | Of 7,264 GitHub Java projects, 38% failed their default build in 2016, dependency problems 39% of failures ([Sulír and Porubän](https://arxiv.org/abs/1712.01024)); a 2020 replication found 59% ([registered report](https://arxiv.org/abs/2408.11544)), its 2026 results 30 to 44% success per JDK. Only 38% of a project's history still compiles (Tufano et al.). No comparable study exists for Python, JavaScript, Go or Rust. | The extractor must not need a build. |
| **F-U2** | Lockfiles are committed unevenly among 4,859 popular projects: Go 99.7%, Pipenv 86.2%, Poetry 83.8%, Cargo 70.9%, npm 53%, pnpm 36%, Gradle 0.9% ([Gamage et al.](https://arxiv.org/html/2505.04834v3)). From a lockfile, dependency tools are exact on name and version ([2,414 repositories](https://arxiv.org/html/2511.20313v2)); without one, Java recall was 37 to 55% against 98% for a tool using the build tool's resolution, Python version accuracy 22 to 31% ([10,000 repositories](https://arxiv.org/html/2607.04614)). | Committed pins first. |
| **F-U3** | Static call graphs miss real calls with everything available: Java median recall 0.884 ([Sui et al.](https://ecs.wgtn.ac.nz/foswiki/pub/Main/JensDietrich/recall.pdf)); PyCG 99.2% precision, 69.9% recall ([Salis et al.](https://arxiv.org/pdf/2103.00587)); JavaScript 75.9%, 88.1% with approximate interpretation ([Jelly](https://cs.au.dk/~amoeller/papers/approx/paper.pdf)). | "Everything resolved" is not "everything found". |
| **F-U4** | CodeQL's Python analysis extracts no dependencies since CLI 2.16.0 and not even the standard library since 2.19.2, "relying instead on models of the standard library" ([changelog](https://github.com/github/codeql-cli-binaries/blob/main/CHANGELOG.md)); library code is named by import path through [API graphs](https://codeql.github.com/docs/codeql-language-guides/using-api-graphs-in-python/). | An external reference needs no library source. |
| **F-U5** | CodeQL alone measures what it failed to resolve: it warns below 85% of calls with a known target or expressions with a known type for Java and C# (50% and 20% for Rust), and the scan still succeeds ([query](https://github.com/github/codeql/blob/main/java/ql/src/Telemetry/DatabaseQualityDiagnostics.ql)). The threshold started at 95% and was lowered after false alarms. Without a build, CodeQL for Java guesses dependencies from package names ([docs](https://docs.github.com/en/code-security/reference/code-scanning/codeql/build-options-for-compiled-languages)). No tool fails on such a rate. | A rate is worth reporting and is a poor gate; guessing dependencies is the degraded path not to copy. |
| **F-U6** | Build-free tools mark the hole and carry on: Joern's `<unresolvedNamespace>` names ([source](https://github.com/joernio/joern/blob/master/joern-cli/frontends/x2cpg/src/main/scala/io/joern/x2cpg/Defines.scala)), scip-python's file-local "unable to resolve module" symbol, Kythe's `lookup` node ([schema](https://kythe.io/docs/schema/)), go/packages' per-package errors and `IllTyped`. Tools for coding agents match by name and publish no resolution rate. | `Unresolved(reason)` is in line with practice; reporting the rate and failing where it matters is new. |
| **F-U7** | Under the separate compilation assumption, library code reaches application code only through what the application passes to it; with one summary node for the library, call graphs were sound against dynamic ones but for one edge, with a median of 41 extra edges ([Ali and Lhoták 2012](https://plg.uwaterloo.ca/~olhotak/pubs/ecoop12.pdf), [2013](https://plg.uwaterloo.ca/~olhotak/pubs/ecoop13.pdf)). | Escapes are the complete list of ways outside code calls in. |
| **F-U8** | Framework-aware analysis reached 58% of Java enterprise application code against 14% for the plain one (JackEE, PLDI 2020). | Packs and slots are the largest lever for framework code. |
| **F-U9** | Partial-program type inference: 91.2% correct and 2.7% wrong types with one class visible (PPA, 2008). | Inferred types are candidates, not facts. |
| **F-U10** | Only `pylock.toml` is a specified Python lock format (PEP 751, March 2025); `uv.lock`, `poetry.lock` and `pdm.lock` have no published schema, and uv says its format "is not guaranteed to be stable" ([uv](https://github.com/astral-sh/uv/blob/main/docs/reference/internals/metadata.md)). All four record a git dependency's commit. | Read each lock by schema version, failing on an unknown one. |
| **F-U11** | An installed environment is readable as data: `METADATA` is guaranteed, `RECORD` and `direct_url.json` optional, `top_level.txt` in no standard. uv and PDM keep `.venv` in the project ([uv](https://github.com/astral-sh/uv/blob/main/docs/concepts/projects/layout.md)). Import-hook editable installs "are not usable by Pyright and other static analysis tools". typeshed lists standard-library modules by Python version in [`stdlib/VERSIONS`](https://github.com/python/typeshed/blob/main/stdlib/VERSIONS). | Rung 2 of resolution, and the standard-library table. |
| **F-U12** | pip and uv run a build backend when metadata is otherwise unavailable, and `--only-binary`/`--no-build` do not cover local, git or editable sources ([pip](https://github.com/pypa/pip/blob/main/docs/html/cli/pip_install.rst)). Automatic lockfile generation succeeded for 19% of Python repositories against 96% for Rust ([study](https://arxiv.org/html/2511.20313v2)). | `mentalc` generates no lockfiles or environments. |
| **F-U13** | In 2024, 114 of the 2,000 most downloaded PyPI packages had typeshed stubs ([forum](https://discuss.python.org/t/prevalence-staleness-of-stubs-packages-in-pypi/70457)); of 11,021 libraries 83% have an annotation, with coverage "limited and uneven" ([Asare and Nadi](https://www.ericasare.org/papers/MSR26.pdf)). | Library surface helps some packages only; it cannot be required. |
| **F-U14** | Build tools run repository code even for read-only questions: Gradle init scripts and settings ([lifecycle](https://docs.gradle.org/current/userguide/build_lifecycle.html)), Maven's `.mvn/extensions.xml`, Yarn's `yarnPath`, a `go.mod` toolchain. npm 12 blocks dependency install scripts by default but runs the root project's ([changelog](https://github.blog/changelog/2026-07-08-npm-install-time-security-and-gat-bypass2fa-deprecation/)); allow-lists live in the repository. | Asking a build tool is executing the repository. |
| **F-U15** | Git: "it is not safe to run Git commands in a `.git` directory … from an untrusted source" ([git(1)](https://git-scm.com/docs/git)). | `mentalc` reads `.gitmodules` as text and runs no git. |
| **F-U16** | `docker compose config` substitutes variables from the calling shell unless `--no-interpolate` ([docs](https://docs.docker.com/reference/cli/docker/compose/config/)). | Left as is, the model would depend on the shell and absorb its secrets. |
| **F-U17** | A coding agent's permission prompt does not cover what a tool starts: a Claude Code Bash rule "matches the command text Claude writes" ([permissions](https://code.claude.com/docs/en/permissions)); local MCP servers "run with your full access" ([sandboxing](https://code.claude.com/docs/en/sandboxing)). | `mentalc` executes nothing the repository controls; when a command must run, the agent runs it. |
| **F-U18** | IDEs gate import behind trust because import runs the build ([IntelliJ Safe Mode](https://www.jetbrains.com/help/idea/project-security.html)). Until Gradle 9.7 with IntelliJ IDEA 2026.2, one failing build script left no model at all ([Gradle](https://blog.gradle.org/resilient-sync)). | A partial result with named holes is recent even for IDEs. |
| **F-U19** | Maven has no lockfile ([history](https://maven.apache.org/docs/history.html)); Gradle's has versions without edges or hashes. The lockfiles of npm, pnpm, Yarn, Bun, Cargo and Python, and Go's pseudo-versions, record a git dependency's commit; a submodule's commit is in the superproject's tree. Image tags are mutable; a digest is the only pin. GitHub Actions lockfiles are generally available since 2026-10-28 ([changelog](https://github.blog/changelog/2026-10-28-github-actions-workflow-lockfiles-are-generally-available/)); 6% of 382 workflows pinned an action by commit ([study](https://arxiv.org/abs/2507.18062)). | A dependency from GitHub is as exact as one from a registry wherever a lockfile exists. |
| **F-U20** | The package URL is a standard (ECMA-427) with types for registries and `git` ([spec](https://github.com/package-url/purl-spec)); SCIP names an external symbol by manager, package, version and descriptor path. | External symbols use package URLs. |
| **F-U21** | gpt-4o matched 93.7% of 860 local annotations against 65.5% for the best static tool ([Venkatesh et al.](https://arxiv.org/html/2410.00603v2)); on unseen user-defined types the best reach 64 to 68% ([TIGER](https://arxiv.org/abs/2407.02095)); on whole repositories gpt-4o's annotations give 366 type errors per repository against 142 for human ones ([TypyBench](https://arxiv.org/abs/2507.22086)). | Good enough to propose a type, not to assert one. |
| **F-U22** | The best LLM is complete on 76 of 126 call-graph cases against 107 for PyCG; on flow-sensitive sites it matches 28.5% against 91.3% ([same study](https://arxiv.org/html/2410.00603v2)). Source of F-R1. | Structure stays with the extractor. |
| **F-U23** | SemTaint sent only 5,195 of 94,909 unresolved calls to an LLM and found 106 of 162 vulnerabilities the static tool missed ([paper](https://arxiv.org/abs/2601.10865)); Facet restricts the LLM to symbolic candidates, cutting spurious edges from 6,872 to 1,156 at unchanged recall. No design publishes how often its checker accepts a wrong answer. | A pattern for sites the checker leaves unresolved; false acceptances must be measured. |
| **F-U24** | An LLM filtering static findings discards 6 to 46% of real bugs (433 alarms, [paper](https://arxiv.org/abs/2601.18844)); one writing specifications for a static engine doubles detections, 27 to 55 of 120, while 85% of reports stay false ([IRIS](https://arxiv.org/abs/2405.17238)). Confirms F-R2 and F-R3. | The LLM never dismisses a gap. |
| **F-U25** | Agents set up environments unreliably and slowly: 6.7% of hard Python repositories ([EnvBench](https://arxiv.org/abs/2503.14443)); 86% of 420 at 29 minutes each ([Repo2Run](https://arxiv.org/abs/2502.13681)); 33 of 50 at 74 minutes ([ExecutionAgent](https://arxiv.org/abs/2412.10133)). | Building an environment is no default step of a build. |

## X. Outside facts checked

| # | Fact | Checked | Consequence |
|---|---|---|---|
| **F-X1** | The MCP specification deprecated *sampling* (a server borrowing the client's LLM) as of protocol version 2026-07-28 ([specification](https://modelcontextprotocol.io/specification/2026-07-28/client/sampling.md)). Claude Code never implemented it ([issue 1785](https://github.com/anthropics/claude-code/issues/1785)). | 2026-11-13 | The `agent` backend works by the agent pulling tasks with ordinary commands or MCP tools. |
| **F-X2** | Headless and programmatic use of Claude Code (`claude -p`, the Agent SDK, third-party tools) is reported to be metered separately from interactive use since June 2026 ([The Register](https://www.theregister.com/ai-ml/2026/05/14/anthropic-tosses-agents-into-the-api-billing-pool/5240748)). Other providers' terms were not checked. | 2026-11-13, one secondary source | `agent-cli` is the default all the same (owner choice, 2026-12-09): a fresh, small context per call costs less than every task piling up in one interactive session, and spec 9.3 names the metering. |
