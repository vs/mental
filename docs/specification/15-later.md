# 15. Later, experiments and open questions

## 15.1 Later

| Topic | Outline |
|---|---|
| **Stage 4** | input classes (characteristics), with the drivers that consume them; summaries bottom-up along calls, each task showing its callees' summaries ([9.1](09-llm.md#91-tasks)); `raises` predicates for call nodes, so a summary may depend on an exception a callee lets out (report-jobs-java's `AmqpException` behind `ReportQueue.delay` needs it); parallel `agent-cli` calls; stemming in name truth; other agent CLIs and providers, a `local` backend; `api` behind a proxy |
| **Stage 5** | heuristic links; drivers, stubs for required ports leading outside, `assumption` records; binding pack predicates such as `max_retries=3` and configuration reads, which need stage 2 facts nothing records yet ([10](10-link-load-close.md#10-stage-5-link-load-close)) |
| **Levels** | stage and exchange levels with the `single-child` merge test (F-L6, F-L11); other ladder strategies (`llm-ladder`, `documented`), project-specific levels, a pack's own levels below the effect ([11.6](11-levels.md#116-below-the-code)); select-and-guard upper state ([11.5](11-levels.md#115-upper-state)); levels for report-jobs-java |
| **`mentalvm`** | edits to a run; symbolic and sampled runs; partial-order and symmetry reduction; a worker crash with redelivery; checking a fix against a real database; triage of intent invariants a run refutes (F-A6); labels for near-miss patterns |
| **Properties and proof** | property records, sound and unbounded verdicts, export to TLA+ (F-R9 to F-R11); liveness, which needs a fairness assumption a recorded scheduler lacks (F-R22) |
| **What-if beyond edits** | variation points and experiment files that add hypothetical records ("put a load balancer in front of the API") |
| **`mentaldbg`** | a long-lived server that pushes changes; several sessions; a session replayed on a rebuilt model; MCP's newer `server/discover` and transports other than stdio |
| **The viewer; the desktop product** | the first viewer was deleted (2026-12-08) and is to be designed again ([13](13-mentaldbg.md#13-mentaldbg-and-the-viewer)); ideas to test with people (experiment L8): show intent two levels up, a way back out after zooming, a status map, a run-set view, a mixed cut (F-R29, F-R30) |
| **Java** | the checker is decided (a thin tool on javac, [6.7](06-packs.md#67-java-sites)) but not built; how `mentalc` reads a Maven build; stage 3 to 6 records for [`examples/report-jobs-java`](../../examples/report-jobs-java); on-demand and static imports, anonymous and local classes |
| **Full packs** | packs built by `mentalc` from a library's source code and documentation, replacing the hand-written declarations library by library; remote pack stores, signatures and packs for a range of versions ([6.6](06-packs.md#66-packs)) |
| **Build-tool models** | a model of each build tool written from its documentation and checked against the tool's own output |
| **Several repositories** | reading commits without a checkout; several repositories; sharing models; a pack registry |
| **Deployment** | artifacts, launches, configuration inputs and replica counts, read from Dockerfiles and compose files; the chain from source to running process, checked against a deployed artifact's digest; a space of alternative deployments |
| **The running system** | aligning logs and tracing data with model steps; handing a port over to the real runtime (F-R21) |
| **Upstream reports** | ty's relative-import asymmetry; rq's lost execution cleanup on a retried WATCH transaction (F-A8) |

## 15.2 Experiments

| # | Question | State |
|---|---|---|
| **RS1** | Are the checkers' answers right? | open: compare resolved call sites with call edges recorded while the five projects' tests run, and count wrong targets and missed edges per tool. Needs a recording harness, no Mental code |
| **RS2** | Is a second checker worth it? | open: add Pyrefly's answers to ty's on the five projects and count sites gained, disagreements and what `Never` costs. Coverage is measured (F-R14, F-I1) |
| **RS3** | Is the gate too strict? | measured on rq (62 root causes), the template (7), Mealie (477, 444 of them bindings) and report-jobs builds ([findings, section G](../findings.md#g-the-gate-on-outside-projects), F-G7, F-G8). Still open on Mealie, where 444 bindings question what one acceptance covers, and on Redash, which stops at `entry-missing` until Flask has a declaration (F-G9) |
| **M1** | Does a move's verdict point search to the races? | done on report-jobs ([F-N1 to F-N4](../findings.md#n-move-verdicts-against-search-experiment-m1)): 4 of 11 violations lie in a non-atomic move, and 7 lie between two moves of one activation, where no verdict points. Open: what marks such a span; rq waits until it has a stage 3 model |
| **L1** | Do the base ladder strategies hold on new subjects? | open: `closing-rules` against `fixed`, `llm-ladder` and `documented` on more subjects; needs an extended corpus |
| **L6** | Which words belong at the top levels? | open: process-framework terms at outcome level and the `documented` strategy; needs a project with documents |
| **L7** | Do statically derived step classes match cutting explored runs? | done on report-jobs ([F-V1, F-V2](../findings.md#v-cut-runs-against-static-classes-experiment-l7)); rq waits until it is an example |
| **A1** | Is lifecycle state enough as upper state? | open: pair-check recall on report-jobs and rq against select-and-guard; needs select-and-guard in `mentalvm` |

Done: RS4 (2026-11-26; decided 2026-12-07: a thin tool on javac for Java, ty kept for Python; F-I1 to F-I8) and B1 (2026-11-23: the build model sets the checker up as the hand setup did; F-B7).

## 15.3 Open questions

- What the build model should say about build steps that are code (`setup.py`, build scripts).
- Whether the default component split, and the LLM's grouping of it, matches how developers see their project.
- How precisely a field can be followed through serialization, and what is shown when the trail is lost.
- Database isolation below the verdicts of [8.1](08-mechanical-model.md#81-moves-and-verdicts). `mentalvm` models READ COMMITTED, re-checking a locked row on grant, and refuses other levels ([12.1](12-mentalvm.md#121-configuration-and-steps)). Open: what a snapshot sees under stricter levels, and whether that belongs to the Postgres pack's own lower level (F-Z4).
- Resolution: Django's positional arguments; `TYPE_CHECKING` imports across modules.
- Packs: FastAPI's `patch` slot; SQLAlchemy 2.1 (Mealie pins 2.1.8, F-G8) and `DeclarativeBase`.
- Whether the result is easier for a person. Every reader measured so far was an LLM.

Part of the [specification](../specification.md).
