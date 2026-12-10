# 10. Stage 5: link, load, close

**Status: Decided.** Milestone 5 builds link and close as below; `mentalc build` runs stage 5 right after stage 3, and it writes `wire.jsonl` and the actors in `entity.jsonl` (decided for milestone 5).

## 10.1 Link

Link joins each required port on an entry to the provided port of the same entry with a **wire**: `<required port>/wire:<entity>-<provided port slug>`, as `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report`. Every wire is an `exact` match; a `heuristic` match has no producer yet and is not built.

A wire's delivery comes from the packs, never a guess. A route's wire is `at-most-once`, since a client's retry is its own new request. A task's wire takes the task's delivery: the pack's task slot states one (Celery's is `at-most-once`), and a setting whose meaning is `late-ack`, as `task_acks_late = True`, makes it `at-least-once` and is named as the wire's `setting`. A task has no delivery only when its pack's late-ack setting is unclear: set to something other than `True` or `False`, or set in more than one place. That setting is the error `late-ack-unknown` or `late-ack-repeated` of stage 2 ([6.6](06-packs.md)), which stops the build before stage 3, so link always finds a task's delivery and never guesses one.

Stage 3 gives every entry a provided port, and a required port on an entry exists only for a send that resolved to an extracted entry, so link always finds the provided port. Extract resolves a send only to a task, so a wire never leads to a command or a schedule. A missing provided port, a command or schedule at a wire's end, or a task with no delivery is an internal error that `mentalc` asserts, not a diagnostic.

Link binds no pack predicate yet: binding `max_retries=3` to when "retries exhausted" is true needs a stage 2 fact nothing records, so retries stay a choice of the run.

## 10.2 Load and close

- **Load** runs each entity as one **instance**, which takes the entity's ID; no instance records are written. How many activations of a port run at once is a bound of the search, not a fact about a deployment. A configuration read stays a branch in the model (F-S6): no fact ties a condition such as `if WEBHOOK_URL:` to its configuration read, so each such condition is a `data` choice of the activation that reaches it, and a run's binding stays empty.
- **Close** makes the model runnable alone. Each kind of outside starter becomes an **actor** under the system that drives the provided ports no wire reaches: `client` each route's, `operator` each command's and `clock` each schedule's. A kind with no port left to drive gets no actor, never one that drives nothing. Report-jobs gets `reports/actor:client`, `reports/actor:operator` and `reports/actor:clock`. An actor is never named by stage 4. Drivers with input classes, **stubs** for required ports leading outside, and `assumption` records come later: report-jobs has no required port that leads outside, since its outside call's outcomes are already `raises` predicates.

Part of the [specification](../specification.md).
