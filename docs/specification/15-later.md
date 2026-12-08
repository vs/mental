# 15. Later, experiments and open questions

## 15.1 Later

| Topic | Outline |
|---|---|
| **Select-and-guard upper state** | observables chosen by a computed criterion and a mined representation invariant ([11.5](11-levels.md#115-upper-state)) |
| **Properties and proof** | property records, sound and unbounded verdicts, export to TLA+ |
| **What-if beyond edits** | variation points and experiment files that add hypothetical records ("put a load balancer in front of the API") |
| **Other ladder strategies** | `fixed`, `llm-ladder`, `documented`; project-specific levels; a pack's own levels below effect ([11.6](11-levels.md#116-below-the-code)) |
| **Full packs** | packs built by `mentalc` from a library's source code and documentation, replacing the hand-written declarations library by library; remote pack stores, signatures and packs for a range of versions ([6.6](06-packs.md#66-packs)) |
| **Build-tool models** | a model of each build tool written from its documentation and checked against the tool's own output |
| **Reading commits without a checkout; several repositories; sharing models; a pack registry** | — |
| **Deployment** | artifacts, launches, configuration inputs and replica counts, read from Dockerfiles and compose files; the chain from source to running process, checked against a deployed artifact's digest; a space of alternative deployments |
| **Observed traces** | aligning logs and tracing data with model steps |
| **The viewer's trace half; the desktop product; more languages** | The model half is built ([13](13-mentaldbg.md#13-mentaldbg-and-the-viewer)). On a generated model of 5,000 sites its first picture takes 0.7 s, but the whole picture waits 3.8 s on a first visit for a 546-box container's layout; a reload uses the kept layout ([measured](../alpha/features/2026-11-29-model-viewer/research.md#6-measured)). Java's sites are decided ([6.7](06-packs.md#67-java-sites)) and [`examples/report-jobs-java`](../../examples/report-jobs-java) has its reference and its checker is chosen, a thin tool on javac; its build model is open |

## 15.2 Experiments

| # | Question | Done when | Needs |
|---|---|---|---|
| **R1** | Are the checkers' answers right? | on the five projects of the type-checker experiment, resolved call sites are compared with call edges recorded while the projects' tests run; counted: wrong targets and missed edges per tool | a recording harness; no Mental code |
| **R2** | Is a second checker worth it? | Pyrefly's export added to ty's answers on the same projects: sites gained, disagreements, and what `Never` costs | milestone 1 |
| **R3** | Is the gate too strict? | on the five projects: root causes per repository, and how many acceptances a first successful build needs. Measured on four, 2026-12-08 ([findings, section G](../findings.md#g-the-gate-on-outside-projects)): rq has 62 root causes, the template 7 and Mealie 477, 444 of them bindings (F-G7, F-G8); report-jobs builds. Open: Redash, which stops at `entry-missing` until Flask has a declaration (F-G9); then `mentalc.toml` and acceptances, where Mealie's 444 bindings put in question what one acceptance covers | milestone 2 |
| **R4** | Can a SCIP index be the checker for a language after Python? | scip-python's and Pyrefly's indexes paired with ty's answers on the five projects, and scip-java's index with a walker's sites on three Java projects; counted per site kind: sites answered, disagreements, what seeded gaps leave, and the escapes that need a type; then index only, a thin tool on the compiler, or both, is chosen ([plan](../research/scip-indexers/plan.md)). Done, 2026-11-26 ([report](../research/scip-indexers/report.md)). Python keeps ty, and Pyrefly's index is evidence for R2 (F-I1). For Java, an index alone leaves no reasons and no argument types, and no answers at all once the build fails (F-I2, F-I5, F-I6). A thin tool on javac answers those and agrees with the index elsewhere, so the measures point to that tool alone (F-I7, F-I8). Decided 2026-12-07: the thin tool on javac | milestone 1; a JDK, Maven, Gradle |
| **B1** | Does the build model set the checker up correctly? | checkers set up from the build model give the same results as the hand setup of the type-checker experiment. Done, 2026-11-23: yes, on all five projects; no difference comes from the setup (F-B7) | milestone 1 |
| **M1** | Does a move's verdict point search to the races? | on report-jobs and rq, every confirmed race lies in a non-atomic move; counted: non-atomic moves that are not races | milestone 5 |
| **L7** | Do statically derived step classes match cutting explored runs? | both give the same classes on report-jobs and rq | milestone 6 |
| **A1** | Is lifecycle state enough as upper state? | pair-check recall on report-jobs and rq against select-and-guard | milestone 6 |

## 15.3 Open questions

- What the build model should say about build steps that are code (`setup.py`, build scripts).
- Whether the default component split matches how developers see their project.
- How precisely a field can be followed through serialization, and what is shown when the trail is lost.
- Database isolation below the verdicts of [8.1](08-mechanical-model.md#81-moves-and-verdicts): how READ COMMITTED re-checks a row and what a snapshot sees belong to the Postgres pack's own lower level, with milestone 5 (F-Z4). Which level makes a transaction sufficient is decided (2026-12-07).
- The viewer's UI, accessibility, performance and auth are not settled; each is a session of its own ([alpha specification](../alpha/specification.md#not-settled-yet)).
- What the viewer looks like.
- Whether the result is easier for a person. Every reader measured so far was an LLM.

Part of the [specification](../specification.md).
