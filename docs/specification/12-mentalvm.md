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
| `sched` | which activation moves next, or which queued message is delivered |
| `env` | what the outside does: an outside call's answer, a redelivery while a message is held on an at-least-once wire, an actor's send to a port it drives (a request, a command, a schedule firing) |
| `data` | the value of an unbound predicate or input class, and of a write that can store several |
| `pick` | which waiting activation gets a free row's lock, even when it waits alone, so the grant is its own step |

A run is identified by **(model, binding, schedule, edits)**. There is no clock (F-S5): a filter on an untracked field, such as "stuck for 15 minutes", is a `data` choice for each row it could hold, and a timer is a clock actor's schedule firing.

**Outside calls.** A `request` node, and any effect on a `named` or `config` target, sends to the outside and waits. Its answer, a return or one of the call's `raises`, is an `env` choice. A send to a `named` target leaves the model and expects no answer.

**Schedule points** sit at every store read, write and flush, every send and outside call, and every lock request. A **preemption** is a `sched` or `pick` choice that moves another activation, or delivers a queued message, while the activation that ran last can still step. A switch at a wait (an outside call, a lock) or at an activation's end is free.

## 12.3 Strategies

| Strategy | Result |
|---|---|
| **Concrete** | one trace |
| **Bounded-exhaustive** | every outcome within stated **bounds**, a witness per violation, or an honest "none within these bounds" |
| **Replay** | a stored schedule on a changed model, with a verdict per choice: `matched`, `infeasible`, `diverged` |

Search is a depth-first search with an exact visited set and a preemption bound; the first choice it tries is always the non-preempting one. There is no partial-order reduction in version one: an error in it would hide exactly what search exists to find. Witnesses are minimized. Symbolic and sampled runs are Later.

*On report-jobs,* with bounds of 1 request, 2 activations of a port at once, 1 duplicated delivery and 1 preemption, search must find the duplicate claim without being told where to look. After the claim fix, the stored schedules no longer reproduce it and a fresh search in the same bounds reports only the lost update; after both fixes it is clean. A replay alone does not verify a fix (F-S11).

## 12.4 How a run ends

A run goes on with the first choice the bounds offer, the non-preempting one first. It ends **normally** when no choice is offered. Otherwise it ends in a violation:

| Outcome | When |
|---|---|
| **model gap** | a message no case handles, or a write to a tracked variable while the activation holds no row of the write's store |
| **deadlock** | activations waiting on each other's locks: the wait that closes the cycle ends the run |
| **illegal write** | a write whose transition its state variable's machine does not have |
| **zero-time cycle** | an activation that comes back to a node within one step with no choice between, or a configuration search reaches again on its current path |

A violation is identified by its outcome, state variable, from, to and the writing effect. Hitting any hard cap is reported as **bound exceeded**, never as "none within these bounds".

## 12.5 What a result may claim

Every result states its extent: the bounds it held within, and the assumptions it rests on (accepted gaps, pack rules). Mental never shows "holds" without its bounds. Proof for any size, proof mode and export to TLA+ are an experiment kept out of version one ([verification and proof](../research/verification-and-proof/report.md)).

## 12.6 Files

A **run file** is small JSON: the model's hash, the binding, the bounds, the schedule and the result, all by full ID. The trace is recomputed from it. A **trace** is one step per line: its kind, activation, instance, node, the state it reads and writes as classes, the steps that caused it, and per upper level the step class it belongs to. The causes are typed: program order (`order`), `send->receive`, `write->read`, `write->write` and a read to the write that overwrites it (`read->overwrite`). Causes make the trace a partial order (F-Z7).

A line's tags close it, after two spaces, from the top level down: `[outcome …; goal …; activation …; move …]`. A class shows as its slug, several classes are joined by `|`, `not shown` stands where no class fits, and a level the model lacks is left out. In report-jobs, the first commit of a report ends with `[outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]`; a model with no goal or outcome level ends its start step with `[activation api-poll-none; move not shown]`.

- **Move:** a step joins the move of its activation that closes next among the moves whose nodes hold it, or all of them when the trace ends first. A step at a node no move holds, as an activation's start, is `not shown`.
- **Activation:** an ended activation takes the class whose moves are the ones it closed, support left out, in the class's order. One still open when the trace ends takes every class of its port that holds each move it closed and whose other moves close at nodes a path from its current node reaches. Holding is the test, not a class whose moves start with the ones closed: in a loop, a class lists its moves in the order their nodes stand, which need not be the order this activation closed them. A redelivery belongs to no activation and is `not shown`.
- **Goal:** an activation joins the goal of the actor's request at the root of the messages that led to it, classed by the actor and the port.
- **Outcome:** a goal instance takes the outcome classes over its goal class until a commit writes the rest state of one, and that one from then on.

The **run check** reads one step. Each transition the step makes of a state variable with a machine must be in the changes of a class the step can belong to, at each level the model has. Each row's transition runs from that row's own state, and the write an illegal write stopped counts. The classes are:

- **Move:** the moves holding the node of the write that made the transition, as a move's changes are those of the writes its nodes stand for. A transaction commits at a flush, which may lie in a later move than an `UPDATE` it commits.
- **Activation:** the activation classes of its port that hold one of those moves.
- **Goal:** the goal at the root of its messages.
- **Outcome:** the outcome classes over that goal.

A transition no class at a level fits is not checked there. A failure names the highest level that fails, since every level below it fails too.

`mentalvm replay <run.json> --level <kind>` prints the trace folded to that level, in place of the trace: one line per instance, in the order of its first step. A redelivery is a step of no activation, so it appears only from the goal level up. Each line holds:

- the level and the instance, named `g1`, `g2` by first appearance for a goal instance, by the activation's name in the trace for an activation, and by that name and the run's number for a move, as `a1.2` for the second run of `a1` (a move instance is one run of the activation's steps with the same move tag, which ends at the step that runs the move's closing node: a step that answers or decides for the node, or waits for a row's lock, leaves the activation standing there and does not end the run);
- its classes, as the tags show them, each with the name the model gives it in quotes;
- `deliveries:`, the most activations one message started in it, a redelivered copy counted again;
- the transitions it made;
- after `<-`, the causes of its steps from outside it.

Under an instance with a step that fails the run check comes a line per failing step: `step N fails the run check:`, then the transition, its level and one of the classes it can belong to. Every lower instance of the instance's steps follows, indented, down to the move. The test corpus's model `mentalvm/tests/corpus/bug/claim` names its moves but not its goals or activations. Its duplicate-claim witness, folded to the goal level, starts with the client's request: `goal g1 client-api-create-report: deliveries: 2;` and its four transitions, the last `status DONE->RUNNING`. The lines under it start:

```text
  step 19 fails the run check: status DONE->RUNNING is in no outcome class it can belong to, such as report-status-done
  activation a1 api-create-report-callee-s-commit: deliveries: 1; status none->PENDING
    move a1.1 not shown: deliveries: 1
    move a1.2 callee-s-commit "Store a new pending report": deliveries: 1; status none->PENDING <- order 1
```

`mentalvm` refuses a model whose levels do not hold together, with exit 2, naming the file, line and field: a class under no level of its kind, a class's subject or child that does not resolve, a level whose ID names another kind, support off the move level or naming no move, a goal's or outcome's children out of order, and a move a path from its behavior's start reaches that neither an activation class nor the support list names.

## 12.7 Commands

Each command runs in the project's root and reads the model `mentalc build` wrote to `.mental/model/`.

| Command | Does | Exit 0 | Exit 1 |
|---|---|---|---|
| `mentalvm run [<run.json>]` | follows the run file's schedule, or none, then the first choice its bounds offer; prints the trace and writes the run to `.mental/runs/run.json` | the run ends normally and every stored choice is `matched` | a violation, a bound exceeded, or a stored choice not `matched` |
| `mentalvm search [bound flags]` | searches within the bounds, each flag defaulting to the acceptance bounds; prints the bounds it held and one line per violation, and writes each minimized witness to `.mental/runs/`, then removes the last search's witnesses that this one did not write again | none within these bounds | a violation or a bound exceeded |
| `mentalvm replay <run.json> [--level <kind>]` | replays the run file's schedule on the current model. Prints the trace, or with `--level` (`outcome`, `goal`, `activation` or `move`) the trace folded to that level with the run check (12.6), then each choice that is `infeasible` or `diverged` | every choice `matched`, and with `--level` no step fails the run check | any other verdict, or a step that fails the run check |
| `mentalvm check [--max-depth <n>] [--max-configurations <n>]` | runs the map check: searches every run under the sequential bounds and gives each step the run check (12.6). The sequential bounds are one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest: no activation is alive and no message is queued. Prints the hard caps as flags and the fixed bounds in words, then the first run with a step that fails the run check, folded to that step's level, or else each outcome class and goal class no run reached, and, when the model has a move level, each move no run reached. A run that ends in a deadlock, a model gap or a zero-time cycle is dropped, as `search` reports those. An illegal write's transition is run-checked like any other and fails it, as no class holds a transition its machine lacks; the message then points at `mentalvm search` for the write's witness. `check` writes no run file | no step fails the run check | a step that fails the run check, or a bound exceeded |

The bound flags are `--requests`, `--schedule-firings`, `--commands`, `--activations-per-port`, `--duplicates`, `--preemptions`, `--turns`, `--retries`, the hard caps `--max-depth` and `--max-configurations`, and the minimizer's `--max-rounds`; `mentalvm search --help` gives each one's default; `mentalvm check` takes only the hard caps, with search's defaults. A usage, model or file error exits 2 with what failed and how to proceed, as does a `--level` the model lacks. Each run file is written whole, through a temporary file and a rename, and is read back first: a chain of messages deeper than a run file reads back (39 activations, each sent by the one before) is refused. One `mentalvm` writes `.mental/runs/` at a time, holding the lock on `.mental/runs/.lock` while it does; a second exits 2 with "another mentalvm is writing .mental/runs/; wait for it to finish, then run mentalvm again", and never waits. A search removes only regular files: a temporary file a killed search left, at its start, and the last search's witnesses, after it wrote its own, so a search killed partway leaves every witness of the last search or every witness of its own. A run file written for another model is still followed, with a note that the model changed and that the verdicts are on the current one. A witness that the minimizer's round cap stopped is reported as not minimal, with the flag to raise.

Part of the [specification](../specification.md).
