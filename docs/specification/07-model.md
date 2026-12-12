# 7. The model

**Status: Decided** for IDs, anchors and storage (2026-11-14). The record kinds are grouped by the stage that writes them.

## 7.1 Shape

The model is a flat set of **records** that refer to each other by ID. Every record has an `id`, a `provenance` (`inferred`, `attested`, `assumed`, `observed`, `hypothetical`), a `source` (an extractor, a pack with its version, a checker with its version, the user, or an LLM call in the ledger) and the `checks` it passed. The record's kind is not stored: it is the last prefix of the ID and the file the record sits in.

## 7.2 Semantic IDs

`<parent-id>/<kind-prefix>:<slug>`, with the slug taken from a name in the code.

| Kind | Example |
|---|---|
| entity | `reports/worker`, `reports/db` |
| store, actor | `reports/db/store:report`, `reports/actor:operator` |
| port | `reports/api/port:create-report`, `reports/api/port:store-report` |
| wire | `reports/api/port:entry-task-app-tasks-generate-report/wire:worker-generate-report` |
| state variable, machine | `reports/db/store:report/var:status`, `…/var:status/machine:status` |
| predicate | `reports/api/pred:app-api-create-report-condition-req-end-req-start-days-366` |
| characteristic, input class | `reports/api/port:create-report/in:range`; an input class's prefix is chosen when it comes, since `class` names a step class |
| behavior, node, move | `reports/worker/beh:generate-report`, `…/n:callee-s-get`, `…/move:callee-s-commit-0` |
| case | `reports/worker/beh:generate-report/case:skip` |
| term | `reports/term:report` |
| level, step class | `reports/level:goal`, `reports/level:goal/class:client-api-create-report`, `reports/level:outcome/class:report-status-done` |
| component | `reports/component:app-models` |
| build unit, pin | `reports/unit:reports`, `reports/unit:reports/pin:sqlalchemy` |
| site | `reports/unit:reports/site:app-tasks-generate-report-callee-s-commit-0` |
| fact | `reports/unit:reports/entry:task-app-tasks-generate-report`, `…/effect:…`, `…/field:…`, `…/ob:…`, `…/call:…`, `…/config:…`, `…/setting:…`, `…/stored:…`, `…/flow:…`, `…/pack:celery` ([6.5](06-facts.md#65-facts)) |
| pack, rule (in a pack) | `celery`, `celery/rule:effect-celery-app-task-task-delay` |

Rules:

- The root slug is the system's name: the project's name in `pyproject.toml`.
- Slugs are ASCII `[a-z0-9]+(-[a-z0-9]+)*` with at least one letter, made from a code name by one function: ASCII letters lowercased, digits kept, and each run of other characters made one hyphen, with none at either end, so `app.tasks.generate_report` becomes `app-tasks-generate-report` and `SQLAlchemy` becomes `sqlalchemy`. A name with no ASCII letter has no slug. No counters and no positions; a collision is resolved by adding another code name. The exceptions are reference sites and obligations, which are counted within a group ([6.1](06-sites.md#61-parse-and-list-sites), [6.5](06-facts.md#65-facts)), and, decided for milestone 3, the predicates of two filters of one read whose texts give one slug, counted as obligations are, and the slugs stage 3 takes from sites and obligations, which keep their counters ([8.3](08-mechanical-model.md#83-records)).
- An ID has one canonical text form; a non-canonical ID is rejected, never normalized. Stored references are always full IDs.
- An ID gives its parent, the ID without its last segment, and its kind, the prefix of that segment. A system has neither. An entity directly under the system is its slug alone, with no prefix, as `reports/worker`; every segment below the second has a prefix.
- Every ID is unique across the model.
- **A move is identified** by its function and the order of its closing site in that function, never by a line number (F-L9).

**Stage 3's slugs come from code names alone** (Decided by the owner, 2026-12-08). Names an LLM gives, such as the claim's `n:claim` or a `machine:lifecycle`, are display names, added in stage 4 without changing an ID. Each stage 3 slug is taken from a name the code or a fact already has ([8.3](08-mechanical-model.md#83-records)): a service from its entry points' kind and the outside system of stored classes as `db`; a store from its class; a provided port from its handler, or a schedule from its own name; a required port from the kind and slug of what it touches; a state variable from its field; a machine from its variable; a behavior from its port; a node from its effect's, call site's or obligation's slug without its handler's slug; a predicate from its obligation's slug, or from its read's slug and its filter's text; a move from its closing node's slug, which keeps its site's order in its group and so its function and the order of its closing site. The only counters are those the slugs carry from sites and obligations, and a predicate of a filter, counted as obligations are when two filters of one read give one slug.

## 7.3 Anchors

Anchors live apart from the records, in `anchors.jsonl`, so moving code without changing it touches only that file (F-S9). An anchor has the record's `id`, a `path` relative to the project directory, the `lines` as `[first, last]` counted from 1, and the `quote` the record rests on. Its status, `exact`, `moved` or `broken`, is not stored: the anchor check works it out against the files as they are. A record with a broken anchor fails the anchor check.

The check compares whole lines, without a `\r` at their end:

- **exact:** the anchored lines hold the quote;
- **moved:** they do not, and the quote stands elsewhere in the file. With several copies, it has moved to the one whose first line is nearest the anchor's, the earlier on a tie;
- **broken:** the quote is nowhere in the file, or the file is gone.

A quote that repeats in a file and whose anchored lines still hold a copy reads as exact; no check on text can tell the copies apart.

## 7.4 Record kinds

| Written by | Kinds |
|---|---|
| Stage 1 | `build_unit`, `pin` ([5.1](05-build-model.md#51-records)) |
| Stage 2 | `site` (a reference site with its outcome); the facts `entry`, `effect`, `field`, `obligation`, `call`, `config`, `setting`, and, decided for milestone 3, `stored` and `flow`, from which stage 3 derives its records; `pack` (a pack the build used) ([milestone 2 plan](../plans/milestone-2-facts.md)) |
| Stage 3 | `entity`, `store`, `port`, `state_var`, `machine`, `predicate`, `behavior` at full detail, `move`; their fields are decided in [8.3](08-mechanical-model.md#83-records) (by the owner, 2026-12-08) |
| Stage 4 | an optional `name: {text, call}` on `entity`, `port`, `state_var`, `predicate` and `move`, a component's included; an optional `charter: {readers, question, call}` on `level` and `name: {text, so_that, call}` on `step_class` (decided for milestone 6); an optional `summary: {call, cases: [{id, name, guard, reaches}]}` on `behavior`, its cases in the answer's order, each case ID under its behavior, `guard` in its canonical text and left out on the otherwise case, of which a summary has at most one, and `reaches` the node IDs its paths reach; `term {id, sense, call}`, each term ID under the system and anchored in `anchors.jsonl`. `call` is the hash of the accepted answer, which the call ledger names. Stage 4 changes no ID and no other field (decided for milestone 4, [9](09-llm.md#9-stage-4-what-the-llm-adds)), but for components: its group task replaces stage 6's default split of a build unit with the components it names, each merging one or more of the split's ([9.1](09-llm.md#91-tasks)) |
| Stage 5 | `wire {id, from, to, match, delivery, setting}`: `from` a required port, `to` the provided port it reaches, `match` `exact`, `delivery` `at-most-once` or `at-least-once`, and `setting` the setting fact that decided the delivery, left out when none did; actors, each an `entity` whose `kind` is `{"actor": {"drives": [<port>…]}}`, the provided ports it sends to, always at least one (decided for milestone 5). Stub entities, `assumption`, and `characteristic` with its input classes come later ([10](10-link-load-close.md#10-stage-5-link-load-close)) |
| Stage 6 | `level {id, kind, charter, support}`: one per level, `<system>/level:<kind>`, `kind` `outcome`, `goal`, `activation` or `move`, and `support` the move IDs outside the cone of influence of every outcome's subject, held only by the move level and left out when empty; `step_class {id, on, children, changes, name}`, under its level: `on` is `{"outcome": {"var", "state"}}`, `{"goal": {"actor", "port"}}` or `{"activation": {"port"}}`, `children` the step map, the `move` IDs in closing order for an activation, those first closed inside one loop in the order of their closing nodes (approved by the user on 2026-12-12) ([11.3](11-levels.md#113-step-classes-and-the-step-map)) and the sorted `step_class` IDs of the level below otherwise, left out when empty, and `changes` the set of `{var, from, to}` its lower steps may make, `from` and `to` as in a machine's transitions; a move class is the stage 3 `move` itself; components, each an `entity` whose `kind` is `{"component": {"unit": <build unit>, "modules": [<module>…]}}`, always at least one module (decided for milestone 6, [11](11-levels.md#11-stage-6-levels)): stage 6's default split has `<system>/component:<slug>` for each module holding a flow or a stored class, the slug its dotted name's, or the slug of its build unit's slug before the name when the name has no ASCII letter, as `reports/component:reports` for a module `模块` and `reports/component:reports-2` for `模块2`; modules of one unit whose names give one slug share it, and when two units give one slug, each adds its unit's slug before it. Components of one unit that then take one ID merge, and an ID two units' components take is the error `levels-class-id-taken`, naming both units and their modules (approved by the user on 2026-12-12) |

The fields of each kind are fixed in the implementation plan of the milestone that first writes it, and written back here. A field is added to the specification before it is added to a struct.

## 7.5 Storage

```text
.mental/                       not committed
  model/                       one sorted JSONL file per record kind, plus format.json;
                               wire.jsonl holds the wires, entity.jsonl the actors
                               and components too, level.jsonl and step_class.jsonl
                               the ladder
  packs/                       the project store: every pack a build used, kept as a cache
  anchors.jsonl                record ID → file, lines, quote
  diagnostics.jsonl            gaps, findings, assumptions, failed checks
  resolution.json              the resolution report: outcomes per site kind, root causes
  calls.jsonl                  the LLM call ledger
  answers/                     every raw LLM answer, by the hash of its canonical form
  cache/                       an entry per accepted item, naming its answer's hash (9.4)
  runs/                        saved runs
```

- **Text is the stored form.** One record per line, sorted by ID in byte order, fields in a fixed order, absent and empty fields omitted, sets sorted. Two models can be compared with ordinary text tools.
- **Strict reading.** An unknown field, an unknown kind or a missing required field is an error, and so is a line that differs in any byte from how the record would be written, so a file that reads is written back to the same bytes.
- **Diagnostics** are written one per line too, sorted by the record they are about, those about no record first, then by code name: an `id` when one record is the subject, a `code` such as `environment-missing`, `at` (a path and lines) for a place no record stands for, such as a syntax error, and a `message` that says what is wrong and how to fix it. The code fixes the severity: an `error` fails the command, a `warning` does not.
- **One format version, no migrations.** A model in another format says "rebuild": a reader checks `model/format.json` first, and a file that is not exactly `{"version":7}` and a newline stops it with that fix.
- **The resolution report** counts the sites of a build, as one line of JSON: for all sites and for each kind, how many are `resolved`, `external`, and `unresolved` by reason. Milestone 1 has no root causes to add, since it fills in no `cause`. `mentalc build` prints the totals in its last line, with the facts once stage 2 has run and the records of stage 3 with stage 5's wires and actors and stage 6's levels, step classes and components once they have run: `wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 105, unresolved 7; facts: entries 6, effects 27, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6; mechanical model: entities 5, stores 2, ports 16, state variables 2, machines 1, predicates 24, behaviors 6, moves 6, wires 4, actors 3, levels 4, step classes 16, components 4)`. A build whose stage 6 fails counts 0 levels, 0 step classes and 0 components.
- **Stage 2 only after stage 1.** `mentalc build` resolves sites only when the build model has no error, as the build stops at the first stage that fails; a build that stops there removes the `site.jsonl` and `resolution.json` of an earlier build.
- **Stage 3 only after stage 2** (Decided by the owner, 2026-12-08). `mentalc build` derives the records of stage 3 only when stage 2, the gate's gaps included, has no error; a build that stops before stage 3 removes the stage 3 files of an earlier build (`entity.jsonl`, `store.jsonl`, `port.jsonl`, `state_var.jsonl`, `machine.jsonl`, `predicate.jsonl`, `behavior.jsonl` and `move.jsonl`), and `wire.jsonl`, `level.jsonl` and `step_class.jsonl`, since stages 5 and 6 run with stage 3, and keeps stage 2's. A build whose stage 6 fails, as a port with more than 64 activation classes makes it, writes no `level.jsonl` or `step_class.jsonl`. Stage 3 reads the facts and sites of every build unit at once, since a service and a store are named apart from those of other units.
- **Written whole or not at all.** `mentalc build` writes every file of `.mental/` beside its place before it moves any into place, so a build that fails to write keeps the earlier model. A build that finds no build unit (no `pyproject.toml`, or one that does not read) writes no `.mental/`, and removes a model an earlier build left there.
- **The model is derived.** It is never edited by hand and never merged; after a merge the merged code is compiled again.
- **`mentalc` reads the working tree,** the files as they are on disk. Reading a commit's objects without a checkout is Later ([source access](../research/source-access/report.md)).

Part of the [specification](../specification.md).
