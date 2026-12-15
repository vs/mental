# 12. `mentalvm`: running the model

**Status: Built** (milestones 5 and 6). Not built: edits, symbolic and sampled runs, partial-order and symmetry reduction, proof mode ([15.1](15-later.md#151-later)).

## 12.1 Configuration and steps

```text
C = ⟨ E, S, L, Ch, A, T, φ, now ⟩
E instances · S state variables · L locks and transactions · Ch one channel per wire instance
A activations · T timers · φ predicate values assumed so far · now a logical time tag
```

Two functions define everything: `enabled(C)` lists every **choice**, and `fire(C, choice)` returns the next configuration and one **step**. The semantics follows the P language (F-R5):

- sends are asynchronous; a delivered message starts an **activation**, which runs until it must wait;
- a message nothing handles is an error;
- every write is checked against the state variable's machine.

The interpreter runs the **full behaviors** of stage 3. Summaries are for reading.

- **Stores** hold rows, each with its state variables' committed values. An insert makes a row, named by the step that created it. A message carries the row its sender last touched. A read by key takes the message's row; a read with filters holds the rows whose state-variable filters match.
- **Activations** hold the port, the current node, the rows held, the view of each row (what was read plus its own pending writes), the pending writes, the locks held and the predicates decided. An activation is named causally by (port, the message that started it). A message is named by (sending activation, send node, occurrence). It is queued, then held by the activation it started, then acknowledged when that activation ends.
- **Locks and transactions.** The step models READ COMMITTED only. A read with `lock` takes the row's lock. A locked read, or a flush that touches a row another activation has locked, waits. When a locked query gets its lock, it re-checks its filter on the committed row, as Postgres READ COMMITTED does. A `flush` node is one step: it writes the activation's pending writes, checks each against its machine (from the row's committed value), commits them and releases its locks. An exception that ends the activation drops its pending writes and releases its locks.
- **Predicates** are decided one of three ways. One that compares a tracked state variable is evaluated on the activation's view of its row. A `raises` predicate is an `env` choice. Any other is a `data` choice, decided the first time a node reads it and kept for the activation (and for the turn, inside a loop).
- **Loops.** A loop whose body writes or sends turns once per row the activation held when it first turned, and a message sent in a turn carries that turn's row. Any other loop's turns are `data` choices.

## 12.2 The scheduler

All nondeterminism is resolved outside the step function and recorded as a **schedule**:

| Choice | Decides |
|---|---|
| `sched` | which activation moves next, or which queued message is delivered |
| `env` | what the outside does: an outside call's answer, a redelivery while a message is held on an at-least-once wire, an actor's send to a port it drives (a request, a command, a schedule firing) |
| `data` | the value of an unbound predicate or input class, and of a write that can store several |
| `pick` | which waiting activation gets a free row's lock, even when it waits alone, so the grant is its own step |

A run is identified by **(model, bounds, binding, schedule)**. The binding is empty in version one (10.2), and edits are Later. There is no clock (F-S5). A filter on an untracked field, such as "stuck for 15 minutes", is a `data` choice for each row it could hold, and a timer is a clock actor's schedule firing.

**Outside calls.** A `request` node, and any effect on a `named` or `config` target, sends to the outside and waits. Its answer, a return or one of the call's `raises`, is an `env` choice. A send to a `named` target leaves the model and expects no answer.

**Schedule points** sit at every store read, write and flush, every send and outside call, and every lock request. A **preemption** is a `sched` or `pick` choice that moves another activation, or delivers a queued message, while the activation that ran last can still step. A switch at a wait (an outside call, a lock) or at an activation's end is free.

## 12.3 Strategies

| Strategy | Result |
|---|---|
| **Concrete** | one trace |
| **Bounded-exhaustive** | every outcome within stated **bounds**: a witness per violation, or "none within these bounds" |
| **Replay** | a stored schedule on a changed model, with a verdict per choice: `matched`, `infeasible`, `diverged` |

Search is depth-first, with an exact visited set and a preemption bound, and always tries the non-preempting choice first. The visited set keys on the whole configuration, the budgets used and the activation that ran last, since that decides whether the next switch is a preemption. Depth is not in the key, because a hard cap ends the whole search. Version one has no partial-order reduction: an error in it would hide exactly what search exists to find.

Witnesses are minimized. Each round makes one pass that deletes every choice whose removal still ends in the same violation (its whole identity). Rounds repeat until one deletes nothing or the round cap is hit. A minimized witness is replayed before it is written.

**Bounds**, each stated in every result: requests, commands and schedule firings per actor; activations of one port at once; duplicate deliveries; preemptions; turns per loop that does not turn once per row; retries per message. A bound removes the choices that would exceed it, and that is not a violation. The hard caps, depth and configurations, end the whole search with `bound exceeded` and keep the violations found so far. The acceptance bounds, the defaults of `mentalvm search`, are 1 request, 1 schedule firing, 0 commands, 2 activations of a port at once, 1 duplicate, 1 preemption, 1 turn and 1 retry.

*On report-jobs,* within the acceptance bounds, search must find the duplicate claim without being told where to look. After the claim fix, the stored schedules no longer reproduce it, and a fresh search in the same bounds reports only the lost update. After both fixes it is clean. A replay alone does not verify a fix (F-S11).

## 12.4 How a run ends

At each step a run takes the first choice the bounds offer, the non-preempting one first. It ends **normally** when no choice is offered, and otherwise in a violation:

| Outcome | When |
|---|---|
| **model gap** | a message no case handles, or a write to a tracked variable while the activation holds no row of the write's store |
| **deadlock** | activations waiting on each other's locks: the wait that closes the cycle ends the run |
| **illegal write** | a write whose transition its state variable's machine does not have |
| **zero-time cycle** | an activation that comes back to a node within one step with no choice between, or a configuration search reaches again on its current path |

A violation is identified by its outcome, state variable, from, to and the writing effect. Hitting any hard cap is reported as **bound exceeded**, never as "none within these bounds".

## 12.5 What a result may claim

Every result states its extent: the bounds it held within, and the assumptions it rests on (accepted gaps, pack rules). Mental never shows "holds" without its bounds. Proof for any size, proof mode and export to TLA+ are an experiment kept out of version one (F-R9 to F-R11, [research](../findings.md#r-research)).

## 12.6 Files

A **run file** is small indented JSON: the model's hash, the bounds, the binding, the schedule and the result, all by full ID. The trace is recomputed from it. The model's hash is blake3 over the model's files, its 64 lowercase hex digits. A witness's file name is the slugs of its violation's identity joined by `--` and cut to fit 255 bytes, then `--`, the first 16 hex digits of blake3 over the identity, and `.json`. A run file whose model hash is not 64 hex digits was written by an older mentalvm: `run`, `replay` and `mentaldbg open` refuse it at that hash's line and column, saying to write it again with `mentalvm search` or `mentalvm run`.

A **trace** is one step per line: its kind, activation, instance, node, the state it reads and writes as classes, the steps that caused it, and, per upper level, the step class it belongs to. Causes are typed: program order (`order`), `send->receive`, `write->read`, `write->write`, and `read->overwrite` from a read to the write that overwrites it. They make the trace a partial order (F-Z7).

Each line ends, after two spaces, with its tags from the top level down: `[outcome …; goal …; activation …; move …]`. A class shows as its slug, and several classes are joined by `|`. `not shown` stands where no class fits, and a level the model lacks is left out. In report-jobs, the first commit of a report ends with `[outcome report-status-done|report-status-failed; goal client-api-create-report; activation api-create-report-callee-s-commit; move callee-s-commit]`. A model with no goal or outcome level ends its start step with `[activation api-poll-none; move not shown]`.

- **Move:** a step joins the move of its activation that closes next among the moves whose nodes hold it, or all of them when the trace ends first. A step at a node no move holds, such as an activation's start, is `not shown`.
- **Activation:** an ended activation takes the class whose moves are the ones it closed, support left out, in the class's order. An activation still open when the trace ends takes every class of its port that holds each move it closed and whose other moves close at nodes reachable from its current node. The test is whether the class holds those moves, not whether its moves start with them: in a loop, a class lists its moves in the order their nodes stand, which need not be the order this activation closed them. A redelivery belongs to no activation and is `not shown`.
- **Goal:** an activation joins the goal of the actor's request at the root of the messages that led to it, classed by the actor and the port.
- **Outcome:** a goal instance takes the outcome classes over its goal class until a commit writes the rest state of one, and that one from then on.

The **run check** tests one step. Each transition the step makes on a state variable with a machine must be among the changes of a class the step can belong to, at each level the model has. Each row's transition runs from that row's own state, and the write an illegal write stopped counts too. The classes a step can belong to are:

- **Move:** the moves holding the node of the write that made the transition, since a move's changes are those of the writes its nodes stand for. A transaction commits at a flush, which may lie in a later move than the `UPDATE` it commits.
- **Activation:** the activation classes of its port that hold one of those moves.
- **Goal:** the goal at the root of its messages.
- **Outcome:** the outcome classes over that goal.

A transition no class at a level fits is not checked there. A failure names the highest level that fails, since every level below it fails too.

`mentalvm replay <run.json> --level <kind>` prints, in place of the trace, the trace folded to that level: one line per instance, in the order of its first step. A redelivery belongs to no activation, so it appears only from the goal level up. Each line holds:

- the level and the instance. A goal instance is named `g1`, `g2` in order of first appearance, an activation by its name in the trace, and a move by that name and the run's number, as `a1.2` for the second run of `a1`. A move instance is one run of the activation's steps with the same move tag, ending at the step that runs the move's closing node. A step that answers or decides for the node, or waits for a row's lock, leaves the activation standing there and does not end the run;
- its classes, as the tags show them, each with the name the model gives it in quotes;
- `deliveries:`, the most activations one message started in it, a redelivered copy counted again;
- the transitions it made;
- after `<-`, the causes of its steps from outside it.

Under an instance, each step that fails the run check gets a line, `step N fails the run check:`, with the transition, its level and one of the classes it can belong to. Every lower instance of the instance's steps follows, indented, down to the move.

The test corpus's model `mentalvm/tests/corpus/bug/claim` names its moves but not its goals or activations. Its duplicate-claim witness, folded to the goal level, starts with the client's request: `goal g1 client-api-create-report: deliveries: 2;` and its four transitions, the last `status DONE->RUNNING`. The lines under it start:

```text
  step 19 fails the run check: status DONE->RUNNING is in no outcome class it can belong to, such as report-status-done
  activation a1 api-create-report-callee-s-commit: deliveries: 1; status none->PENDING
    move a1.1 not shown: deliveries: 1
    move a1.2 callee-s-commit "Store a new pending report": deliveries: 1; status none->PENDING <- order 1
```

`mentalvm` loads `.mental/model/` once. It exits 2, naming the file, line and field and saying to run `mentalc build`, on a missing file, a line that does not read, another format, a dangling reference, a node kind it cannot run, an isolation level other than READ COMMITTED, or a `diagnostics.jsonl` with an error. It also exits 2, naming the file, line and field, when the model's levels do not hold together: a class under no level of its kind, a class's subject or child that does not resolve, a level whose ID names another kind, support off the move level or naming no move, a goal's or outcome's children out of order, or a move reachable from its behavior's start that neither an activation class nor the support list names.

## 12.7 Commands

Each command runs in the project's root and reads the model `mentalc build` wrote to `.mental/model/`.

| Command | Does | Exit 0 | Exit 1 |
|---|---|---|---|
| `mentalvm run [<run.json>]` | follows the run file's schedule, or none, then the first choice its bounds offer; prints the trace and writes the run to `.mental/runs/run.json` | the run ends normally and every stored choice is `matched` | a violation, a bound exceeded, or a stored choice not `matched` |
| `mentalvm search [bound flags]` | searches within the bounds, each flag defaulting to the acceptance bounds; prints the bounds it held and one line per violation; writes each minimized witness to `.mental/runs/`, then removes the last search's witnesses it did not write again | none within these bounds | a violation or a bound exceeded |
| `mentalvm replay <run.json> [--level <kind>]` | replays the run file's schedule on the current model. Prints the trace, or with `--level` (`outcome`, `goal`, `activation` or `move`) the trace folded to that level with the run check (12.6), then each choice that is `infeasible` or `diverged` | every choice `matched`, and with `--level` no step fails the run check | any other verdict, or a step that fails the run check |
| `mentalvm check [--max-depth <n>] [--max-configurations <n>]` | runs the map check (below) and writes no run file | no step fails the run check | a step that fails the run check, or a bound exceeded |

The map check searches every run under the sequential bounds and gives each step the run check (12.6). The sequential bounds are one send per actor kind, one activation per port, no redelivery, no preemption, one turn and one retry, and an actor sends only when every goal is at rest: no activation is alive and no message is queued. `check` prints the hard caps as flags and the fixed bounds in words. Then it prints the first run with a step that fails the run check, folded to that step's level. With none, it prints each outcome class and goal class no run reached and, when the model has a move level, each move no run reached. A run that ends in a deadlock, a model gap or a zero-time cycle is dropped, as `search` reports those. An illegal write's transition is run-checked like any other and fails, since no class holds a transition its machine lacks; the message then points at `mentalvm search` for the write's witness.

The bound flags are `--requests`, `--schedule-firings`, `--commands`, `--activations-per-port`, `--duplicates`, `--preemptions`, `--turns`, `--retries`, the hard caps `--max-depth` and `--max-configurations`, and the minimizer's `--max-rounds`. `mentalvm search --help` gives each one's default. `mentalvm check` takes only the hard caps, with search's defaults. A usage, model or file error exits 2 with what failed and how to proceed, and so does a `--level` the model lacks.

- Each run file is written whole, through a temporary file and a rename, and is read back first. A chain of messages deeper than a run file reads back (39 activations, each sent by the one before) is refused.
- One `mentalvm` writes `.mental/runs/` at a time, holding the lock on `.mental/runs/.lock`. A second exits 2 with "another mentalvm is writing .mental/runs/; wait for it to finish, then run mentalvm again" and never waits.
- A search removes only regular files: at its start, a temporary file a killed search left, and after writing its own witnesses, the last search's. A search killed partway therefore leaves every witness of the last search or every witness of its own.
- A search also removes the witnesses an older mentalvm wrote: a run file whose model hash has 16 hex digits, whose result is a violation, and whose name is that violation's slugs, `--`, 16 hex digits and `.json`. Every other old run file is kept.
- A run file written for another model is still followed, with a note that the model changed and that the verdicts are on the current one.
- A witness the minimizer's round cap stopped is reported as not minimal, with the flag to raise.

Part of the [specification](../specification.md).
