# 11. Stage 6: levels

**Status: Proposed.** The rules below were measured against three other ways of building the ladder on rq and report-jobs ([ladder strategies](../research/multi-level-models/ladder-strategies.md), F-L1 to F-L11).

## 11.1 Two axes

- **Purpose:** why ↔ how. One step stands for several. This is what a **level** is.
- **Part:** whole ↔ part. One entity contains several. This is space zoom: system, service, component, function. It is not a level.

*System*, *services* and *components* describe the same kind of step with different boxes opened, so they are positions of space zoom. In a trial that used them as levels, only one of six adjacent pairs changed the grain by more than a factor of two.

## 11.2 Kinds of level and their closing rules

A **closing rule** says when one step of a level ends. It is stated over things the model already has, so steps are cut with no author.

| Kind | One step is | It closes when | Reader |
|---|---|---|---|
| **Outcome** | a subject's whole life | the subject reaches a terminal state | manager |
| **Goal** | one actor gets one thing done | the actor's request is answered and the subject is at rest | product, support |
| **Activation** | one entity handles one message | it must wait | developer |
| **Move** | one change to shared state | [8.1](08-mechanical-model.md#81-moves-and-verdicts) | developer on a concurrency problem |
| **Effect** | one read, write or send | the node fires | developer, coding agent |

Two more kinds, **stage** (a subject moves to its next stage) and **exchange** (one request between two parties with its answer), are candidates. They merged away on both measured subjects and are admitted only where the merge test keeps them.

- **Effect and move** are written in stage 3. **Activation** follows from behaviors. **Goal and outcome** need subjects, which are stores with a lifecycle machine, and the external ports that drivers call.
- **Merge test.** Two adjacent levels merge when about four in five upper steps have exactly one lower step (F-L6, F-L11).
- **Outcomes are object-centric:** a goal that changes two subjects is listed under both (F-L5).
- **Each level has a charter:** its readers, its question, what one step is, what it hides, and its why and how neighbours. The LLM writes the readers and the question; the rest is computed.

## 11.3 Step classes and the step map

Each cut is generalized to a **step class**, identified by code names: a move by its function and closing site, an activation by its port and the moves one path of its behavior closes, a goal by its actor, external port and the change it makes, an outcome by its subject and terminal state. An activation class lists its moves in the order a path first closes them, except that the moves first closed inside one loop are listed in the order their closing nodes stand in the behavior, so paths that close the same moves on different turns of the loop are one class. Each lower step class names the upper one it belongs to, or is marked **support** (nothing on the way to the outcome reads what it wrote). That is the **step map**, stored in the model, so any run can be shown at any level with no extra data (F-Z8).

Step classes are derived statically from behaviors and machines; `mentalc` does not run the model. Whether the static derivation matches cutting explored runs is experiment L7.

## 11.4 The LLM's part and the checks

The LLM names step classes ("claim the report") and writes one sentence beginning "so that". It never places a boundary.

| Check | Rule | Run by |
|---|---|---|
| **Coverage** | every lower step class a path from its port reaches is mapped or marked support | `mentalc` |
| **Barrier** | a name uses only its level's words: a goal never says "Redis" | `mentalc` |
| **Name truth** | a name's nouns match the step's footprint | `mentalc` |
| **Pair** | running the lower level and projecting upward gives exactly the upper steps the map names | `mentalvm check` |

A failed pair check where another activation got in between is a race reported at the level where the reader thinks: "a report is delivered at most once" fails at the goal level, and the cause is found by zooming down.

## 11.5 Upper state

**Status: Experiment (A1).** Version one takes a subject's upper state from its lifecycle state variable. That is known to be blind to races between redundant copies of one fact (F-A1, F-A2). The remedy measured on rq, **select-and-guard** (choose a few named observables, guard the rest with a mined representation invariant), needs runs of the lower level, so it belongs to `mentalvm` and is tried after milestone 5 ([abstraction function](../research/abstraction-function/report.md)).

## 11.6 Below the code

**Status: Proposed.**

The levels of [11.2](#112-kinds-of-level-and-their-closing-rules) start at the effect and go up. Beneath an effect there are more levels, which the repository does not contain: `open(path).read()` is one effect in the model and, in the real system, a library call, system calls, page-cache lookups and disk reads that differ by operating system.

- **The bottom of the model is a choice.** The model stops where the evidence stops: at the API of a library, a runtime or an outside system. What lies beneath is an **assumed level**, described by a pack ([6.6](06-packs.md#66-packs)) and marked `assumed`. It is not discovered. The API already draws that line.
- **Discovery applies inside the project's own code,** where nobody drew the lines. That is what closing rules do.
- **One test says whether a level holds, at any height.** A step may stand for the steps beneath it when nothing those steps do can change what is seen at the step's own level. A page-cache miss changes how long a read takes, not the bytes it returns, so "read a file" holds. This is the same test that gives a move its verdict ([8.1](08-mechanical-model.md#81-moves-and-verdicts)).
- **Where the test fails, the level leaks, and the leak is a finding.** A crash between a write and its flush, a transaction under READ COMMITTED, a read of an attribute that expired on commit: each is a detail from beneath that changes what is seen above. A pack must state the leaks of the level it stands for, and the model must show them as steps.

Part of the [specification](../specification.md).
