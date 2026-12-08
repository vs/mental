# 12. `mentalvm`: running the model

**Status: Decided**, except the trace format.

## 12.1 Configuration and steps

```text
C = ⟨ E, S, L, Ch, A, T, φ, now ⟩
E instances · S state variables · L locks and transactions · Ch one channel per wire instance
A activations · T timers · φ predicate values assumed so far · now a logical time tag
```

Two functions define everything: `enabled(C)` lists every **choice**; `fire(C, choice)` returns the next configuration and one **step**. The semantics follows the P language (F-R5):

- sends are asynchronous; a delivered message starts an **activation**; an activation runs until it must wait;
- a message nothing handles is an error;
- every write is checked against the state variable's machine.

The interpreter runs the **full behaviors** of stage 3. Summaries are for reading.

## 12.2 The scheduler

All nondeterminism is resolved outside the step function and recorded as a **schedule**:

| Choice | Decides |
|---|---|
| `sched` | which activation moves next |
| `env` | what the outside does: a stub's answer, a duplicated or lost message, a timer |
| `data` | the value of an unbound predicate or input class |
| `pick` | one of several equal targets, such as which waiting activation receives a message |

A run is identified by **(model, binding, schedule, edits)**. Time conditions ("stuck for 15 minutes") are `env` choices; there is no clock (F-S5).

## 12.3 Strategies

| Strategy | Result |
|---|---|
| **Concrete** | one trace |
| **Bounded-exhaustive** | every outcome within stated **bounds**, a witness per violation, or an honest "none within these bounds" |
| **Replay** | a stored schedule on a changed model, with a verdict per choice: `matched`, `infeasible`, `diverged` |

Search is a depth-first search with an exact visited set and a preemption bound. There is no partial-order reduction in version one: an error in it would hide exactly what search exists to find. Witnesses are minimized. Symbolic and sampled runs are Later.

*On report-jobs,* with bounds of 1 request, 2 activations of a port at once, 1 duplicated delivery and 1 preemption, search must find the duplicate claim without being told where to look. After the fix, the stored schedule no longer reproduces it and a fresh search in the same bounds is clean. A replay alone does not verify a fix (F-S11).

## 12.4 How a run ends

A run ends normally when nothing is enabled and nothing waits. Otherwise it is stuck: a **model gap** (a message no case handles), a **deadlock**, an **illegal write**, a **zero-time cycle** or a **violated invariant**. Hitting any hard cap is reported as **bound exceeded**, never as "none within these bounds".

## 12.5 What a result may claim

Every result states its extent: the bounds it held within, and the assumptions it rests on (accepted gaps, pack rules). Mental never shows "holds" without its bounds. Proof for any size, proof mode and export to TLA+ are an experiment kept out of version one ([verification and proof](../research/verification-and-proof/report.md)).

## 12.6 Files

A **run file** is small JSON: the model's hash, the binding, the bounds, the schedule and the result, all by full ID. The trace is recomputed from it. A **trace** is one step per line: its kind, activation, instance, node, the state it reads and writes as classes, the steps that caused it, and per upper level the step class it belongs to. Causes make the trace a partial order (F-Z7).

Part of the [specification](../specification.md).
