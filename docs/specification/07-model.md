# 7. The model

**Status: Built** for IDs, anchors, storage and the record kinds of stages 1 to 6, except `provenance` and `checks` (7.1).

## 7.1 Shape

The model is a flat set of **records** that refer to each other by ID. Every record has an `id`. Records of stages 1 and 2 have a `source`, `extractor` or `pack` with the pack's ID ([6.5](06-facts.md#65-facts)); a site names its `checker`; what stage 4 adds names its LLM `call` in the ledger. A `provenance` (`inferred`, `attested`, `assumed`, `observed`, `hypothetical`) and the `checks` a record passed are Proposed: they come with the first stage whose records can differ in them. A record's kind is not stored, since the last prefix of its ID and the file it sits in give it.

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
- Slugs are ASCII `[a-z0-9]+(-[a-z0-9]+)*` with at least one letter. One function makes them from a code name: it lowercases ASCII letters, keeps digits, and turns each run of other characters into one hyphen, with none at either end. `app.tasks.generate_report` becomes `app-tasks-generate-report` and `SQLAlchemy` becomes `sqlalchemy`. A name with no ASCII letter has no slug.
- Slugs carry no counters and no positions; a collision is resolved by adding another code name. The exceptions are counted within a group: reference sites and obligations ([6.1](06-sites.md#61-parse-and-list-sites), [6.5](06-facts.md#65-facts)); the predicates of two filters of one read whose texts give one slug, counted as obligations are; and the slugs stage 3 takes from sites and obligations, which keep their counters ([8.3](08-mechanical-model.md#83-records)).
- An ID has one canonical text form. A non-canonical ID is rejected, never normalized. Stored references are always full IDs.
- An ID gives its parent (the ID without its last segment) and its kind (the prefix of that segment). A system has neither. An entity directly under the system is its slug alone, with no prefix, as `reports/worker`; every segment below the second has a prefix.
- Every ID is unique across the model; a repeat is the error `duplicate-id` ([8.2](08-mechanical-model.md#82-static-checks)).
- **A move is identified** by its function and the order of its closing site in that function, never by a line number (F-L9).

**Stage 3's slugs come from code names alone** (owner choice, 2026-12-08). Names an LLM gives, such as the claim's `n:claim` or a `machine:lifecycle`, are display names that stage 4 adds without changing an ID. Each stage 3 slug comes from a name the code or a fact already has ([8.3](08-mechanical-model.md#83-records)):

- a service: its entry points' kind; the outside system of stored classes is `db`;
- a store: its class;
- a provided port: its handler, or a schedule's own name;
- a required port: the kind and slug of what it touches;
- a state variable: its field; a machine: its variable;
- a behavior: its port;
- a node: its effect's, call site's or obligation's slug without its handler's slug;
- a predicate: its obligation's slug, or its read's slug and its filter's text;
- a move: its closing node's slug, which keeps its site's order in its group, and so its function and the order of its closing site.

## 7.3 Anchors

Anchors live apart from the records, in `anchors.jsonl`, so moving code without changing it touches only that file (F-S9). An anchor has the record's `id`, a `path` relative to the project directory, the `lines` as `[first, last]` counted from 1, and the `quote` the record rests on. Its status, `exact`, `moved` or `broken`, is not stored: the anchor check works it out against the files as they are. A record with a broken anchor fails the anchor check.

The check compares whole lines, without a `\r` at their end:

- **exact:** the anchored lines hold the quote;
- **moved:** they do not, and the quote stands elsewhere in the file. With several copies, it has moved to the one whose first line is nearest the anchor's, the earlier on a tie;
- **broken:** the quote is nowhere in the file, or the file is gone.

A quote that repeats in a file reads as exact while its anchored lines still hold a copy; no check on text can tell the copies apart.

## 7.4 Record kinds

| Written by | Kinds |
|---|---|
| Stage 1 | `build_unit`, `pin` ([5.1](05-build-model.md#51-records)) |
| Stage 2 | `site` (a reference site with its outcome); the facts `entry`, `effect`, `field`, `obligation`, `call`, `config`, `setting`, `stored` and `flow`, from which stage 3 derives its records; `pack` (a pack the build used) ([6.5](06-facts.md#65-facts)) |
| Stage 3 | `entity`, `store`, `port`, `state_var`, `machine`, `predicate`, `behavior` at full detail, `move` ([8.3](08-mechanical-model.md#83-records), owner choice 2026-12-08) |
| Stage 4 | optional fields on records of stages 3 and 6, and `term` (below) |
| Stage 5 | `wire {id, from, to, match, delivery, setting}`: `from` a required port, `to` the provided port it reaches, `match` `exact`, `delivery` `at-most-once` or `at-least-once`, and `setting` the setting fact that decided the delivery, left out when none did. Actors: each an `entity` whose `kind` is `{"actor": {"drives": [<port>…]}}`, listing the provided ports it sends to, always at least one. Stub entities, `assumption`, and `characteristic` with its input classes come later ([10](10-link-load-close.md#10-stage-5-link-load-close)) |
| Stage 6 | `level`, `step_class` and components (below; [11](11-levels.md#11-stage-6-levels)) |

Stage 4 adds these. In each, `call` is the hash of the accepted answer, which the call ledger names.

- `name: {text, call}` on `entity` (a component's included), `port`, `state_var`, `predicate` and `move`.
- `charter: {readers, question, call}` on `level`, and `name: {text, so_that, call}` on `step_class`.
- `summary: {call, cases: [{id, name, guard, reaches}]}` on `behavior`. Its cases keep the answer's order, and each case ID is under its behavior. `guard` is in its canonical text and left out on the otherwise case, of which a summary has at most one. `reaches` is the node IDs the case's paths reach.
- `term {id, sense, call}`, each term ID under the system and anchored in `anchors.jsonl`.

Stage 4 changes no ID and no other field ([9](09-llm.md#9-stage-4-what-the-llm-adds)), except for components: its group task replaces stage 6's default split of a build unit with the components it names, each merging one or more of the split's ([9.1](09-llm.md#91-tasks)).

Stage 6 writes:

- `level {id, kind, charter, support}`: one per level, `<system>/level:<kind>`, with `kind` `outcome`, `goal`, `activation` or `move`. `support` is the move IDs outside the cone of influence of every outcome's subject. Only the move level holds it, and it is left out when empty.
- `step_class {id, on, children, changes, name}`, under its level. `on` is `{"outcome": {"var", "state"}}`, `{"goal": {"actor", "port"}}` or `{"activation": {"port"}}`. `children` is the step map ([11.3](11-levels.md#113-step-classes-and-the-step-map)), left out when empty: for an activation, the `move` IDs in closing order, with those first closed inside one loop in the order of their closing nodes (approved by the user on 2026-12-12); otherwise, the sorted `step_class` IDs of the level below. `changes` is the set of `{var, from, to}` its lower steps may make, `from` and `to` as in a machine's transitions. A move class is the stage 3 `move` itself.
- Components, each an `entity` whose `kind` is `{"component": {"unit": <build unit>, "modules": [<module>…]}}`, always with at least one module.

Stage 6's default split has a `<system>/component:<slug>` for each module holding a flow or a stored class. The slug is that of the module's dotted name. When the name has no ASCII letter, the slug is made from the build unit's slug followed by the name, as `reports/component:reports` for a module `模块` and `reports/component:reports-2` for `模块2`. Modules of one unit whose names give one slug share it, and when two units give one slug, each adds its unit's slug in front. Components of one unit that then take one ID merge. An ID that components of two units take is the error `levels-class-id-taken`, naming both units and their modules (approved by the user on 2026-12-12).

A field is added to the specification before it is added to a struct.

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
  resolution.json              the resolution report: outcomes per site kind
  calls.jsonl                  the LLM call ledger
  answers/                     every raw LLM answer, by the hash of its canonical form
  cache/                       an entry per accepted item, naming its answer's hash (9.4)
  runs/                        saved runs
```

- **Text is the stored form.** One record per line, sorted by ID in byte order, fields in a fixed order, absent and empty fields omitted, sets sorted. Ordinary text tools can compare two models.
- **Strict reading.** An unknown field, an unknown kind or a missing required field is an error, and so is a line that differs in any byte from how the record would be written. A file that reads is written back to the same bytes.
- **Diagnostics** are written one per line too, sorted by the record they are about (those about no record first), then by code name. A diagnostic has an `id` when one record is its subject; a `code` such as `environment-missing`; `at` (a path and lines) for a place no record stands for, such as a syntax error; and a `message` that says what is wrong and how to fix it. The code fixes the severity: an `error` fails the command, a `warning` does not.
- **One format version, no migrations.** A model in another format says "rebuild". A reader checks `model/format.json` first, and anything but exactly `{"version":7}` and a newline stops it with that fix.
- **The resolution report** counts a build's sites in one line of JSON: for all sites and for each kind, how many are `resolved`, `external`, and `unresolved` by reason. Root causes are in `diagnostics.jsonl`. `mentalc build` prints the totals in its last line. It adds the facts once stage 2 has run, and stage 3's records, stage 5's wires and actors and stage 6's levels, step classes and components once those have run: `wrote .mental/ (build units: 1, pins: 40, sites: 140: resolved 28, external 105, unresolved 7; facts: entries 6, effects 27, fields 2, calls 0, configs 4, settings 2, stored 2, obligations 28, flows 6; mechanical model: entities 5, stores 2, ports 16, state variables 2, machines 1, predicates 24, behaviors 6, moves 6, wires 4, actors 3, levels 4, step classes 16, components 4)`. A build whose stage 6 fails counts 0 levels, 0 step classes and 0 components.
- **Stage 2 only after stage 1.** `mentalc build` resolves sites only when the build model has no error, as the build stops at the first stage that fails. A build that stops there removes the `site.jsonl` and `resolution.json` of an earlier build.
- **Stage 3 only after stage 2** (owner choice, 2026-12-08). `mentalc build` derives stage 3's records only when stage 2, the gate's gaps included, has no error. A build that stops before stage 3 keeps stage 2's files and removes an earlier build's stage 3 files (`entity.jsonl`, `store.jsonl`, `port.jsonl`, `state_var.jsonl`, `machine.jsonl`, `predicate.jsonl`, `behavior.jsonl` and `move.jsonl`), along with `wire.jsonl`, `level.jsonl` and `step_class.jsonl`, since stages 5 and 6 run with stage 3. A build whose stage 6 fails, as it does for a port with more than 64 activation classes, writes no `level.jsonl` or `step_class.jsonl`. Stage 3 reads the facts and sites of every build unit at once, since it names a service and a store apart from those of other units.
- **Written whole or not at all.** `mentalc build` writes every file of `.mental/` beside its place before it moves any into place, so a build that fails to write keeps the earlier model. A build that finds no build unit (no `pyproject.toml`, or one that does not read) writes no `.mental/`, and removes a model an earlier build left there.
- **The model is derived.** It is never edited by hand and never merged; after a merge the merged code is compiled again.
- **`mentalc` reads the working tree,** the files as they are on disk. Reading a commit's objects without a checkout is Later ([research](../findings.md#r-research)).

Part of the [specification](../specification.md).
