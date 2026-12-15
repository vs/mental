# 11. Stage 6: levels

**Status: Built** (milestone 6; owner's yes 2026-12-12) as a fixed ladder of four levels: outcome, goal, activation, move. The rules were measured against three other ways of building the ladder on rq and report-jobs (F-L1 to F-L11, [research](../findings.md#r-research)). Not built: the stage and exchange levels and the merge test, select-and-guard upper state ([15](15-later.md#15-later-experiments-and-open-questions)).

## 11.1 Two axes

- **Purpose:** why ↔ how. One step stands for several. This is what a **level** is.
- **Part:** whole ↔ part. One entity contains several. This is space zoom: system, service, component, function. It is not a level.

*System*, *services* and *components* describe the same kind of step with different boxes opened, so they are positions of space zoom. In a trial that used them as levels, only one of six adjacent pairs changed the grain by more than a factor of two.

## 11.2 Kinds of level and their closing rules

A **closing rule** says when one step of a level ends. It is stated over things the model already has, so steps are cut with no author.

| Kind | One step is | It closes when | Reader |
|---|---|---|---|
| **Outcome** | a subject's whole life | the subject reaches a rest state: a state other than `none` that only an actor's request leaves | manager |
| **Goal** | one actor gets one thing done | the actor's request is answered and the subject is at rest | product, support |
| **Activation** | one entity handles one message | the message is handled; a wait inside it does not split it | developer |
| **Move** | one change to shared state | [8.1](08-mechanical-model.md#81-moves-and-verdicts) | developer on a concurrency problem |
| **Effect** | one read, write or send | the node fires | developer, coding agent |

`level.jsonl` holds the four levels from outcome to move. The effect is a step of the trace and has no level record or classes.

- **Move** classes are stage 3's `move` records. **Activation** classes follow from behaviors. **Goal and outcome** need subjects, which are state variables with a lifecycle machine, and the actors of stage 5.
- **Outcomes are object-centric:** a goal that changes two subjects is listed under both (F-L5).
- **Each level has a charter:** its readers and the one question it answers them, which the LLM writes ([9.1](09-llm.md#91-tasks)). The rest of a charter, what one step is and its neighbours, follows from the level's kind and is not stored.

## 11.3 Step classes and the step map

Each cut is generalized to a **step class**, identified by code names and stored in `step_class.jsonl`:

- **Move:** its function and closing site, `reports/worker/beh:generate-report/move:callee-s-commit-0`.
- **Activation:** its port and the moves one path of its behavior closes, `<entity>-<port>-<moves>` (`-none` when the path closes no move): `reports/level:activation/class:worker-generate-report-callee-s-commit-0-callee-s-commit-1`. It lists its moves in the order a path first closes them, except that the moves first closed inside one loop are listed in the order their closing nodes stand in the behavior, so paths that close the same moves on different turns of the loop are one class. A port whose paths close more than 64 sequences of moves fails the build with `levels-too-many-classes`, which says to split the function or raise an issue.
- **Goal:** an actor and a port it drives, `<actor>-<entity>-<port>`: `reports/level:goal/class:client-api-create-report`. It holds every activation class of that port and of the ports it reaches through wires, so both deliveries of one task sit in the client's goal.
- **Outcome:** a subject's state variable and one of its rest states, `<store>-<variable>-<state>`: `reports/level:outcome/class:report-status-done`. It holds every goal class whose changes enter that state; a goal that changes two subjects sits under both.

Two step classes or components that would take one ID fail the build with `levels-class-id-taken`, which names both and says to rename one of the functions or raise an issue.

Each upper class lists the lower classes it is made of as its `children`, and its `changes` are the upper-state transitions (state variable, from, to) they may make: an activation's come from its moves' machine transitions, and a goal's or outcome's are the union of its children's. A lower class can be a child of several upper ones, as one move sits in several activation classes. That is the **step map**, stored in the model, so any run can be shown at any level with no extra data (F-Z8). An activation still open when a run ends can still become each class of its port that holds every move it closed and whose other moves close at nodes a path from where it stands reaches; a test of which classes start with the closed moves would miss a loop's class, which lists its moves in node order ([12.6](12-mentalvm.md#126-files)).

A move that writes nothing in the **cone of influence** of the subjects, by a write or by a transition it makes, is **support**: listed as `support` on the move level and in no activation class. A move that makes a subject's transition is in the cone, as an insert whose status comes from a column default is. The cone is the least set of state variables that holds every subject and each variable a behavior tests when it writes one of the set, or sends, through wires, to a behavior that does. Support never drops a write that matters, as the cone over-approximates. With no subject there is no cone, and no move is support.

Stage 6 also writes the **default split** into components that stage 4's group task merges and names ([9.1](09-llm.md#91-tasks)): one component per module that holds a flow or a stored class.

Step classes are derived statically from behaviors and machines; `mentalc` does not run the model. Experiment L7 checked that cutting explored runs gives the same classes: on report-jobs every cut instance falls in a static class, and only the operator's retry commit is unreached ([F-V1, F-V2](../findings.md#v-cut-runs-against-static-classes-experiment-l7)).

## 11.4 The LLM's part and the checks

The LLM names step classes ("claim the report") and writes one sentence beginning "so that". It never places a boundary.

| Check | Rule | Run by |
|---|---|---|
| **Coverage** | every move a path from its port reaches is in an activation class or is support; a move no path reaches is in no class | `mentalc`, as an assertion |
| **Barrier** | a goal's or outcome's name uses only its level's words: a goal never says "Redis" | `mentalc` ([9.2](09-llm.md#92-checks-and-repair)) |
| **Name truth** | a name's phrases are in the step's footprint | `mentalc` ([9.2](09-llm.md#92-checks-and-repair)) |
| **Map** | each step of every sequential run, projected upward, gives a step the map names; outcome, goal and move classes no run reaches are listed | `mentalvm check` ([12.7](12-mentalvm.md#127-commands)) |

A race is shown at the level where the reader thinks: replayed at the goal level, the report-jobs race shows a report delivered twice under the client's request, and the cause is found by zooming down.

## 11.5 Upper state

**Status: Experiment (A1).** Version one takes a subject's upper state from its lifecycle state variable. That is known to be blind to races between redundant copies of one fact (F-A1). The remedy measured on rq, **select-and-guard** (choose a few named observables, guard the rest with a mined representation invariant), needs runs of the lower level, so it belongs to `mentalvm` (F-A2).

A project where no state variable has a lifecycle machine has no subject. It builds the activation and move levels only, with the warning `levels-no-subject`, which says that goals and outcomes need a status field with an enum that the code tests and writes, such as `status = Column(Enum(JobStatus))`.

## 11.6 Below the code

**Status: Proposed.**

The levels of [11.2](#112-kinds-of-level-and-their-closing-rules) start at the effect and go up. Beneath an effect there are more levels, which the repository does not contain: `open(path).read()` is one effect in the model and, in the real system, a library call, system calls, page-cache lookups and disk reads that differ by operating system.

- **The bottom of the model is a choice.** The model stops where the evidence stops: at the API of a library, a runtime or an outside system. What lies beneath is an **assumed level**, described by a pack ([6.6](06-packs.md#66-packs)) and marked `assumed`. It is not discovered. The API already draws that line.
- **Discovery applies inside the project's own code,** where nobody drew the lines. That is what closing rules do.
- **One test says whether a level holds, at any height.** A step may stand for the steps beneath it when nothing those steps do can change what is seen at the step's own level. A page-cache miss changes how long a read takes, not the bytes it returns, so "read a file" holds. This is the same test that gives a move its verdict ([8.1](08-mechanical-model.md#81-moves-and-verdicts)).
- **Where the test fails, the level leaks, and the leak is a finding.** A crash between a write and its flush, a transaction under READ COMMITTED, a read of an attribute that expired on commit: each is a detail from beneath that changes what is seen above. A pack must state the leaks of the level it stands for, and the model must show them as steps.

Part of the [specification](../specification.md).
