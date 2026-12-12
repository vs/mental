# Research: milestone 6, levels

Date: 2026-12-12. Labels: **[V]** read on the page, run locally or read in local source; **[I]** inferred; **[K]** already in this repository's docs.

## 1. What milestone 6 asks for

- The milestone table: "Step classes, the step map, names, charters, the group task and its component names, the pair check". Acceptance: "the race is shown at the goal level as 'delivered twice' and its cause at the move level". LLM: "names, group" (`docs/specification/14-version-one.md:28`) [K].
- R7: "Given the duplicate-claim witness, when levels are built, then the race shows at the goal level as delivered twice and its cause at the move level, and the pair check passes" (`docs/alpha/specification.md:20`) [K].
- Spec 11 is the design: two axes, purpose (levels) and part (space zoom, not a level) (`docs/specification/11-levels.md:5-10`); five level kinds with closing rules and the merge test (`:12-29`); step classes and the step map (`:31-35`); the LLM's part and the checks (`:37-48`); upper state (`:50-52`); below the code (`:54`) [K].
- Spec 12.6 already says a trace line carries "per upper level the step class it belongs to" (`docs/specification/12-mentalvm.md:69`) [K].
- Spec 9.1: the group task "names components from packages and call-graph clusters and is checked by every function staying in exactly one box", moved to milestone 6 because "nothing reads component boxes before then" (`docs/specification/09-llm.md:15`) [K].
- Two experiments are tied to this milestone: L7, "do statically derived step classes match cutting explored runs?", and A1, "is lifecycle state enough as upper state?", both on report-jobs and rq (`docs/specification/15-later.md:28-29`) [K].
- Spec 13: the debugger and viewer are Later; "a view shows a cut, not a level" [K]. Milestone 7 is the debugger with MCP tools, so nothing before it shows levels to a person unless this milestone adds a way [I].

## 2. The code today

### mentalc

- Stage order: stage 1 and 2, then `build::build` runs stage 3 and stage 5 right after it (`mentalc/src/build.rs:209-212`, `mentalc/src/stage5.rs:37-107`), then stage 4 (`mentalc/src/lib.rs:137-144`), then `repo::write` (`:145`) [V].
- Stage 5's output, `Linked {wires, actors}`, is kept apart from stage 3's `Mechanical` (`mentalc/src/build.rs:106-108`); stage 4 sees only `Derived`, so actors stay unnamed (`mentalc/src/stage5.rs:103`) [V].
- Output files are a fixed list of `(path, Option<text>)` (`mentalc/src/build.rs:262-288`); `set()` panics on a path not in it (`:180-183`); `repo::write` writes `.partial` files, then renames them all (`mentalc/src/repo.rs:339-367`) [V].
- Stage 4's names and summaries reach the model only through `Built::finish` (`mentalc/src/build.rs:130-178`) [V].

### Stage 4's task machinery

- `Role` is `{Vocabulary, Name, Summarize, Repair}` (`mentalc/src/stage4/task.rs:33-53`); the unit kind is read from the subject ID's kind in three places (`task.rs:84-90`, `stage4.rs:213-217`, `stage4.rs:302-306`) [V].
- Prompts are `include_str!` templates with a version and hash in `mentalc/prompts.lock` (`task.rs:18-25`); names use the small model, summaries the strong one (`task.rs:28-30`) [V].
- Answers are schema-checked serde types (`answer.rs:9-64`, `schema.rs:34-79`); 3 repairs per unit (`stage4.rs:31`); cache key is blake3 over the role and IDs for names (`task.rs:196`) [V].
- Name truth: `check_name` fails a guarded phrase (store, state variable, port, term) that the record's footprint does not hold (`mentalc/src/stage4/checks/words.rs:161-192`). There is no barrier-style check of forbidden words today [V].
- `render_names` and `Phrases` know only the five stage-3 kinds and panic on others (`task.rs:177-183`, `words.rs:148-152`). A new task kind touches about a dozen places: role, dispatch, template and lock line, answer type, render, key, `Item`/`Finished`, a `Code::*Unchecked`, the replay role list, `Built::finish` [V].
- Replay lines are `{"role","subject","answer"}`, one per unit (`mentalc/src/backend/replay.rs:26-63`) [V].

### model

- `Kind` has 27 variants (`model/src/id.rs:13-100`); a new kind needs a variant, an `ALL` entry and a prefix [V].
- `FORMAT_VERSION = 6` (`model/src/jsonl.rs:12`). The bump to 6 (commit `ef6cbce`) touched `jsonl.rs`, `model/tests/format.rs`, `mentalc` tests and pack-store paths, `mentalvm/tests/cli.rs:221-228` and six corpus `format.json` files [V].
- Canonical JSONL: sorted on write, unsorted or non-canonical lines rejected on read (`model/src/jsonl.rs:72-125`) [V].

### mentalvm

- `Step {choice, activation, node, events}` (`mentalvm/src/trace.rs:14-20`); `render` at `:97-127`; causes at `:403-463` [V].
- `ActivationId {port, message}`, and a message's `Sender` is an actor or another activation (`mentalvm/src/step.rs:13-39`), so every activation carries its causal chain back to the actor's request. A goal instance can be cut from a trace with no new data [V].
- `load.rs` reads 16 fixed files (`mentalvm/src/load.rs:18-53`); it reads moves only for the isolation check and drops them (`:483-512`); `Program` has no moves (`:65-75`). Names and summaries are parsed but unused [V].
- Commands are `run`, `search`, `replay` (`mentalvm/src/cli.rs:29-46`). Adding a file to `FILES` changes the model hash a run file records (`mentalvm/src/run.rs:67`) [V].
- The corpus `mentalvm/tests/corpus/bug/claim/` already holds a named move file and a 19-step witness ending in `illegal write status DONE->RUNNING` (`search.snap`) [V]. `mentalvm run` on a copy exits 0 with 17 steps [V].

### The report-jobs reference

- Six moves, all writing `report.status`: create (guarded), retry, claim, requeue (non-atomic), fail-or-pending and done (atomic) (`examples/report-jobs/model/move.jsonl`) [V].
- Three actors: client (`api/port:create-report`, `api/port:get-report`), clock (`scheduler/port:requeue-stuck`), operator (`command/port:retry`); four services and one system, all named (`examples/report-jobs/model/entity.jsonl`) [V].
- One machine, `report.status` (`examples/report-jobs/model/machine.jsonl`), so one subject [V].
- `answers.jsonl` has 60 lines: 1 vocabulary, 53 names, 6 summaries; F-M1 measured 60 tasks in 19 calls at $0.33 with agent-cli (`docs/findings.md:171`) [V].
- Each milestone writes its new reference records by hand before the code (T6, `docs/guidelines/testing.md:85`); precedents `acef176` and `b76139f` [V].
- The local built model is format 5 (`examples/report-jobs/.mental/model/format.json`), so `mentalvm` refuses it until a rebuild [V].

## 3. What the levels research already measured

- **Report-jobs' ladder exists in the harness.** Outcome, goal, activation, move, effect; 4 goal classes (create, requeue, retry, work), 5 activations, 11 moves (`docs/research/multi-level-models/ladder-strategies.md:352`, `:411-422`) [K].
- **The harness's goal is not spec 11's.** It cut a goal as "one operation of one actor", including "a worker handling one message"; the "subject at rest" condition was never implemented (`docs/research/multi-level-models/report.md:387`) [K].
- **Activations** were cut at outside calls: `generate_report` split at the S3 upload [K].
- **Move identity:** by call site, 5% of classes survive a change that only moves lines; by call, closing function and order of the closing site, 100% with no collisions (F-L9, `ladder-strategies.md:327-328`) [K].
- **Static moves differ from harness moves.** The harness's 11 move classes include S3 uploads, broker sends and a "rejected attempt"; the reference has 6 moves, all commits [V].
- **Names:** exact agreement between samples 9–25% (F-L10), so names are generated once and stored (`docs/specification/09-llm.md:17`). Head naming for moves, children for activations and goals (O2, `ladder-strategies.md:365`) [K]. One sample swapped the claim and release move names and name truth missed it, since both write the same keys (`docs/research/multi-level-models/experiments/results/report-jobs/llm-answers/name-sonnet-1.json`) [V].
- **Barrier:** head naming put "insert" in 5 report-jobs names (`ladder-strategies.md:360-363`) [K].
- **Pair check and upper state:** status-only upper state gave recall 0.16 on rq and missed the real rq bug (F-A1); select plus a mined invariant reached 0.76 at precision 0.94 (F-A2) [K].
- **"Delivered twice"** in the hand-written seven-level trial was a symptom at the business level; the duplicate delivery was named at the services level (F-Z4); "deliveries: 2" is a count of lower steps, computed, never written by the LLM (`report.md:355`) [K].
- **Not measured:** L7, A1, the goal's "subject at rest" rule, the group task, and any reader other than an LLM [K].

## 4. How others do it

### Deriving step classes statically

- **Activation = port + case.** The Branch-Reserving Call Graph keeps branch conditions because "branch statements are a primary mechanism to separate one use case from another" ([scitepress 2010](https://www.scitepress.org/Papers/2010/30386/)) [V]. Static use-case recovery stays "extremely limited" ([UCRBench](https://arxiv.org/html/2512.13360v1)) [V].
- **Goal = chain of activations across services.** Multiparty session types synthesise a global protocol from local machines exactly for "multiparty compatible" systems ([Deniélou and Yoshida](https://arxiv.org/abs/1304.1902); [Lange, Tuosto, Yoshida](https://mrg.cs.ox.ac.uk/publications/from-communicating-machines-to-graphical-choreographies/)). Duplicated delivery is outside the standard theory [I].
- **Outcome = milestone of a subject.** In GSM, "milestones correspond to business-relevant operational objectives" and a stage is the work toward one; models are written by hand, and log-based discovery finds choosing the artifacts "subjective" ([arXiv 1303.2554](https://ar5iv.labs.arxiv.org/html/1303.2554)) [V].
- **Support = outside the cone of influence.** A write is support when it is outside the backward closure of the outcome's subject state over read and write edges and wires; this is sound, never wrongly dropping a write ([Tip survey](https://faculty.cc.gatech.edu/~harrold/6340/cs6340_fall2009/Readings/tip94.pdf); [Biere et al.](https://link.springer.com/content/pdf/10.1007/3-540-48683-6_8.pdf)) [V].
- Static buys coverage of every path; it costs over-approximation and missed framework edges. Dynamic cutting is precise only for the runs explored [V].

### Checking a low-level trace against a higher level

- **TLA+ trace validation:** the mapping from events to actions is written by hand; the verdict is "the trace is accepted"; on failure, the longest matched prefix, no counterexample; a mismatch may be a bug, an over-strict spec or a different atomicity grain ([Cirstea et al., SEFM 2024](https://arxiv.org/html/2404.16075v2)) [V].
- **P and PObserve:** hand-written spec machines observe events; a violation prints the author's message at the spec's level ([P monitors](https://p-org.github.io/P/manual/monitors), [PObserve](https://p-org.github.io/P/advanced/pobserve/pobserve)) [V].
- **Knossos, Porcupine:** report the first operation that could not be linearized and the longest partial linearization ([Knossos](https://github.com/jepsen-io/knossos), [Porcupine](https://github.com/anishathalye/porcupine)) [V].
- **Elle** derives the mapping from data semantics and reports at the transaction level, citing the operations underneath: it names the anomaly and walks the cycle edge by edge ("T3 observed T2's append of 8 to key 255") ([paper](https://ar5iv.labs.arxiv.org/html/2003.10554)) [V]. This is the closest precedent for "the race at the goal level, its cause at the move level" [I].
- **Jepsen's queue checker** counts `:duplicated` deliveries, but they do not fail the check; at-most-once must be stated separately ([checker.clj](https://raw.githubusercontent.com/jepsen-io/jepsen/main/jepsen/src/jepsen/checker.clj)) [V].
- **MSC instance decomposition** (ITU Z.120) is the nearest static analogue of the pair check: a refined instance's border messages must map onto the decomposed instance's messages ([Hinkel 1997](https://wwwbroy.in.tum.de/publ/papers/msc_hinkel_1997_Publication.pdf)) [V].
- No tool found stores a step map and checks it level by level against a projected run [V].

### Components and their names

- Recovery tools give a flat, non-overlapping split from dependencies; accuracy against ground truth is low, and a directory split often beats them ([Lutellier et al. TSE 2017 §6.4](https://www.cs.purdue.edu/homes/lintan/publications/archrec-tse17.pdf); [SARIF](https://arxiv.org/html/2311.04643)) [V].
- LLM refinement helps when checked: SemRef accepts a move only when dependencies support it or repeated answers agree, MoJoFM 0.39 → 0.67 ([arXiv 2607.23774](https://arxiv.org/html/2607.23774)) [V]. GitDiagram validates every path against the repository and retries with feedback ([architecture.md](https://raw.githubusercontent.com/ahmedkhaleel2004/gitdiagram/main/docs/architecture.md)) [V].
- Name checks against code: ETF traces a summary's entities to code (73% F1 for hallucinations, [arXiv 2410.14748](https://arxiv.org/html/2410.14748v4)); TopicGPT attaches a checkable quote ([arXiv 2311.01449](https://arxiv.org/html/2311.01449v2)) [V].
- C4: each separately running process is a container; components live inside one; packages are not automatically components ([c4model](https://c4model.com/abstractions/component)) [V].
- No study covers systems as small as report-jobs (about 150 lines, four services). Inferred default: one box per service, packages inside it, shared code owned by one box [I].

## 5. Tensions the brainstorm must settle

1. **"Delivered twice".** Every search witness ends at the illegal status write (spec 12, the milestone 5 corpus), before any webhook or second upload. So "delivered twice" can name the task message being delivered twice (one goal, two deliveries, a computed count) or the report being produced twice, which the witness does not reach [V/I].
2. **R7 and 11.4 on the pair check.** R7 says the pair check passes; 11.4 says a race shows as a failed pair check. Both hold if "passes" means the step map is consistent (every sequential run projects to the mapped steps) and the race is the one run where it fails; the docs do not say so [I].
3. **Goal closing.** Spec 11 closes a goal when the request is answered and the subject is at rest; the harness closed it per actor operation. With the claim race, the client's request returns before the worker runs, so "at rest" decides whether the two deliveries belong to the client's goal [I].
4. **Static versus cut.** Spec 11.3 says step classes are derived statically; L7 asks whether that matches cutting runs. The static moves (6) and the harness's (11) already differ [V].
5. **Who reads levels before milestone 7.** Nothing displays a level today; R7's acceptance needs an output a test can read [I].

## 6. Options

| Option | What it builds | Costs | Rules out |
|---|---|---|---|
| A. Static ladder in `mentalc`, projection in `mentalvm` | Stage 6 derives step classes and the map from the model (cone of influence for support), stage-4-style tasks name them and the components; `mentalvm` loads them, tags each trace step per level and runs the pair check | New record kinds and format 7; new task kinds (~a dozen places each); `mentalvm` must load moves | L7's run side, unless run separately |
| B. Cut from runs | `mentalvm` cuts explored runs into step instances and classes; `mentalc` names what it is given | Breaks "only `mentalc` writes the model" or adds a feedback loop between the tools; classes depend on the bounds | The static guarantees; stable IDs across searches |
| C. Static classes, levels only on the trace | As A but with no pair check beyond the R7 witness | Smallest | 11.4's checks; A1 |

## 7. Open product areas

- Performance (`/alpha:update performance`): search already takes about 45 s and 10 GB on report-jobs; projecting every explored state per level would add to it [K].
- Data, observability, accessibility and auth stay open but nothing in this milestone needs them [I].
