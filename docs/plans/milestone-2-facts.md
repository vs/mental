# Implementation plan: milestone 2, facts

**Status:** done, 2026-12-04: steps 0 to 9, every goal met; step 9's measurements are [findings, section G](../findings.md#g-the-gate-on-outside-projects), where experiment R3 starts. The decisions of [section 3](#3-decisions) were settled with the owner on 2026-11-29; the record fields were agreed in outline the same day on a [sample](milestone-2-sample.md); the declaration format (minimal TOML) and the user store (`~/.mental/packs/`) were chosen by the owner on 2026-11-30; declarations are a stopgap until `mentalc` builds packs from a library's own source. **Specifies:** the second half of [stage 2](../specification/06-sites.md#6-stage-2-from-code-to-facts): packs, facts and the gate. **Rules it follows:** the [guidelines](../guidelines/README.md) and the [testing playbook](../guidelines/testing.md). Step 1 rewrote [X11](../guidelines/extract.md#x11-one-small-closed-set-of-rule-kinds), [X12](../guidelines/extract.md#x12-effect-kinds-are-generic) and the extractor's module layout to what sections 4, 5 and 7 say. **Research:** [where packs are kept](../research/pack-repositories/report.md).

## 1. Goal

After milestone 1, `mentalc build` says what every reference points to. Milestone 2 says what the code does: where the system is entered, what reaches outside, which stored values the code depends on, and every branch a summary will later have to mention. What a library call means comes from a **pack**, which `mentalc` generates and keeps in a store.

**Done when,** in `examples/report-jobs` after `uv sync`:

1. `mentalc build` writes fact records equal to the hand-written reference: 6 entry points (2 routes, 2 tasks, 1 schedule, 1 command), 2 tracked fields (`Report.status`, `Report.updated_at`), every obligation, every effect, the call graph, 2 settings (`task_acks_late`, `expire_on_commit`), and 4 configuration reads of which `WEBHOOK_URL` alone is optional. The gate finds no counting gap, and the build exits 0.
2. The 7 sites that milestone 1 left unresolved (three `generate_report.delay`, `s3.put_object`, `self.retry` and two `celery.conf` writes) are each closed by a pack.
3. With one declaration taken out of `mentalc` (Celery's), the gate fails with `pack-missing`, names the package, the entry points it can affect and the fix, and exits 1.
4. With a declaration that names a symbol the installed version does not have, the build fails with `declaration-symbol-missing`, names the symbol and the version, and exits 1.
5. A second build generates no pack: it reads each from a store. With the user store emptied, the project store alone is enough. Both builds write the same bytes.
6. `examples/report-jobs-java` has the same kinds of fact records, written by hand, and they pass the checks of form and anchors.
7. Every gate of the guidelines is green on the three crates.

## 2. Scope

| In | Out (and where it goes) |
|---|---|
| In `model`: the fact kinds `entry`, `effect`, `field`, `obligation`, `call`, `config`, `setting`, the `pack` record of a model, and the records a pack holds | `port`, `state_var`, `machine`, `move` and every other stage 3 kind (milestone 3) |
| In `extract`: reading a declaration, checking it against the installed library, generating a pack; the seven facts for Python | declarations and packs for Java (D1); packs built from a library's source and documentation ([Later](../specification/15-later.md#151-later)) |
| In `mentalc`: the project store and the user store; the gate: which gaps count, grouped by root cause | remote stores, signatures, packs for a range of versions, a `mentalc pack` command (with publishing) |
| Declarations for what report-jobs' code reaches: FastAPI, Celery, SQLAlchemy, boto3, botocore, requests, click, kombu, pydantic and the standard library | Redis and Postgres: they are outside systems the interpreter needs, not libraries the extractor reads (milestone 5) |
| | `mentalc.toml`, acceptances and assumption records (D10); the other stored copies of one fact (experiment A1) |

## 3. Decisions

Settled with the owner on 2026-11-29.

| # | Question | Decision | Why |
|---|---|---|---|
| D1 | Does the Java reference grow too? | Yes. The fact records of this milestone are written by hand for report-jobs and for report-jobs-java. `mentalc` builds only the Python one; the Java records are checked for form and anchors | the record kinds must fit Spring's annotations and JPA while they are cheap to change |
| D2 | Are facts their own records? | Yes. Stage 2 writes fact records that say what the code shows; stage 3 derives `port`, `state_var` and the rest from them | each milestone's reference stays as it is when the next one changes |
| D3 | What is a pack? | A model, in the model's own format, that only `mentalc` writes. Nothing depends on the encoding: packs are read and written through `model` alone, and the format may become binary | one format; a public pack comes from running `mentalc` |
| D4 | What is a pack generated from? | In this milestone, a short hand-written **declaration** per library, which `mentalc` checks symbol by symbol against the installed code. Building full packs from a library's source and documentation is Later | the smallest step that keeps D3; the hand-written part is only what a symbol means |
| D5 | Does a pack say which format it is in? | Yes, and so does a model. `mentalc` refuses a format it does not know and names the fix | the format will change |
| D6 | Where are packs kept? | In stores that share one layout, read in order: the project store, then the user store, then, later, remotes. This milestone builds the first two. Five things are fixed now: a pack's coordinates, the layout, a recorded origin, the model's record of each pack it used, and that a published pack never changes ([research](../research/pack-repositories/report.md)) | a remote later is the same tree over HTTP, with no change of format |
| D7 | What is the project store? | `.mental/packs/`, an ignored, per-project cache. No pack is committed to a repository. A build writes each pack it generates to the user store and to the project store | a project's `.mental/` is complete on its own |
| D8 | Which stored fields are tracked? | A field that code tests, in a condition or a query filter, and that changes after its row is created. In report-jobs: `Report.status` and `Report.updated_at` | only a field that changes and is tested can make a race; a field only tested is a key, one only written is output |
| D9 | How fine are obligations? | One for each operand of a condition, and one for each loop, `except` handler and exit (`return` before the end, `raise`, `break`, `continue`). An exception a call may raise with no handler in the function belongs to the library's pack | `report is None` and `report.status != PENDING` are different facts, and the second is the guard the duplicate claim gets past |
| D10 | Does the gate accept gaps? | Not yet. It works out which gaps count, groups them by root cause and fails the build. `mentalc.toml` and acceptances come with experiment R3 | R3 shows what real projects need before the file is designed; report-jobs needs none |
| D11 | Where does an ORM write happen? | In two places. An assignment to a mapped attribute, or `session.add`, is a **pending write**. `session.commit()` is a **flush**: it sends the session's pending writes and ends the transaction | the duplicate claim lies between the read, the test and the commit, so the model needs all three positions |
| D12 | How does a pack close a site the checker cannot type? | By a lookup of our own, limited to one step: from the receiver's name to its definition, where a `type` rule of a pack gives the type; the member is then asked of the checker. No stubs are handed to ty. The extractor's rule against inference of its own is relaxed to exactly this ([X9](../guidelines/extract.md#x9-extract-never-guesses)) | the spike: stubs close 6 of report-jobs' 7 sites and replace whole modules; the lookup, worked through by hand and not yet built, closes 6 as described and the seventh through a pack type (D15), and leaves ty's view of the libraries as it is ([section 10](#10-the-spike-of-step-0)) |
| D13 | Where does a write or test through an accessor belong? | In the caller. A method whose whole body is one assignment of a parameter to a field, or one return of a field, is an **accessor**; an effect or test through it is recorded at the call, with the accessor in `through`. The call record stays | stage 3 needs the written value and the write's position, and both are in the caller ([sample](milestone-2-sample.md)) |
| D14 | Where do library settings go? | Into a seventh fact, `setting`: a library option the code fixes to a value, with its name, value, site and the pack rule that gives it meaning. Only options a rule names become settings | `task_acks_late = True` makes delivery at-least-once and `expire_on_commit=False` decides what a later read is; neither is an entry point, an effect or a configuration read |
| D15 | How does a rule name a member that exists only at run time? | Through a **pack type**: a `type` rule may give a type the pack itself defines, chosen by a literal argument (`boto3:client` called with `"s3"` gives `s3-client`), and effect rules may name its members (`s3-client.put_object`). The symbol check covers the symbol the rule starts from; a member of a pack type rests on the declaration alone, and a record that rests on one says so in its `source` | boto3 builds a client's methods at run time from data files, so the installed code has no `put_object` to check; a check against those files would be code for one library in the extractor ([section 10](#10-the-spike-of-step-0)) |

## 4. Packs

### Declarations

The format as built is in [specification 6.6](../specification/06-packs.md#66-packs), which is the text to follow; this section is the proposal it came from. A declaration is a TOML file in the `mentalc` repository, `packs/<ecosystem>/<package>.toml`, compiled into the binary. It names symbols as the type checker names them (module and qualified name) and says what each is. It is the only hand-written part of a pack.

```toml
package = "celery"
versions = ">=5.3, <6"      # the versions this declaration was written for
closed = false              # true: the rows list every effect and slot of the package

[[slot]]                    # registers an entry point
symbol = "celery.app.base:Celery.task"
kind = "task"

[[effect]]                  # reaches outside
symbol = "celery.app.task:Task.delay"
kind = "send"
raises = ["kombu.exceptions:OperationalError"]
```

A declaration may instead say `inert = true`: the package has no effect on anything the model tracks and calls nothing back. The row kinds are a closed list: `slot`, `effect`, `store` (a base class or call whose instances are stored), `type` (what a decorator, call or attribute gives, where the checker cannot tell), `config` (a read of the environment) and `setting` (an option whose value changes behavior). Their fields are in [specification 6.6](../specification/06-packs.md#66-packs).

### Generation

For each package that the repository's sites refer to, `mentalc` finds its declaration, checks that the pinned version lies in `versions`, and asks the type checker for every symbol in it. A symbol the installed version does not have fails the build (`declaration-symbol-missing`). What comes out is the pack: a `pack` record and one `rule` record per row, each with the symbol as the checker resolved it. A package with no declaration is of class `unknown` ([resolution, section 7](../resolution.md#7-packages-pins-and-packs)).

### Coordinates and the store

A pack's **coordinates** are its ecosystem, package, exact version, the pack format's version, and the **generator**: a hash of the declaration and of the source `mentalc` was built from (step 5c; it was the `mentalc` version, which stays the same between releases). The standard library is the package `stdlib` of the ecosystem `python`, at the interpreter's version.

```text
<store>/<ecosystem>/<package>/<version>/<format>-<generator>/
  format.json      the pack format's version
  pack.jsonl       one record: coordinates, class, closed
  rule.jsonl       one record per row
  origin.json      generated here, or copied from which store; not part of the digest
```

- **Two stores.** The project store is `.mental/packs/`. The user store is `~/.mental/packs/`, or `$MENTAL_HOME/packs/` when that is set.
- **Lookup.** The project store, then the user store, then generation. A pack found only in the user store is copied to the project store; a generated pack is written to both.
- **Digest.** A pack's digest is the blake3 hash ([G7](../guidelines/README.md#g7-stable-hashes)) of `format.json`, `pack.jsonl` and `rule.jsonl` in that order. The model holds one `pack` record per pack it used, with coordinates and digest. Where the pack came from differs between two builds of one commit, so it stays in `origin.json` and out of the model.
- **Never changed.** A stored pack is written whole, beside its place, and moved in; it is never rewritten. Other content means another generator hash, so other coordinates. A stored pack whose files do not read is `pack-invalid`, with the fix of deleting that directory.

## 5. Records

Agreed in outline on 2026-11-29, on a [sample](milestone-2-sample.md) of both references written by hand: a write carries its `values`; a task and a queue listener are both the kind `task`; an entry's fields differ by library; a `request` carries its `timeout`. The fields are now in [specification 6.5](../specification/06-facts.md#65-facts), which is the text to follow; the table below is the proposal it came from. What writing the reference in step 3 still shows goes into the specification first.

| Kind | ID | Fields |
|---|---|---|
| `pack` | `reports/unit:reports/pack:celery` | `pin`; `version`; `format`; `generator`; `digest`; `class`: `modelled` or `inert`; `closed` |
| `entry` | `…/entry:task-app-tasks-generate-report` | `kind`: `route`, `task`, `schedule` or `command`; `handler`: the function's definition, or for a schedule the task entry it starts; `site`: the decorator or write that registers it; by kind: `method` and `path`, the task's `name`, the schedule's `every`, the command's `name` and group |
| `effect` | `…/effect:app-tasks-generate-report-callee-s-commit-0` (the slug of its site) | `site`; `through`: the accessor, when there is one; `in`: the function's definition; `kind`: `read`, `write`, `flush`, `send`, `request`, `clock` or `random`; `pending` on a write held until a flush; `on`: what it touches as the code names it (a mapped class, a bucket or URL from a configuration read, a task); `raises` |
| `field` | `…/field:app-models-report-status` | `owner`: the class's definition; `name`; `tests`: the obligations and effects that test it; `writes`: the effects that write it; `implicit`: the rule by which the library writes it, as `onupdate` does |
| `obligation` | `…/ob:app-tasks-generate-report-condition-report-is-none` | `in`; `kind`: `condition`, `loop`, `handler` or `exit` |
| `call` | `…/call:app-api-create-report-to-app-tasks-generate-report` | `from`; `to`; `sites` |
| `config` | `…/config:webhook-url` | `name`; `required`; `sites` |
| `setting` | `…/setting:celery-task-acks-late` | `name`; `value` as written; `site`; `rule` |

- **Sources.** A fact that rests on a pack names the model's `pack` record as its `source`, and that record holds the version; the others name the extractor.
- **IDs of obligations** follow the rule for sites: the function, the kind and the text as written, with a counter only where two of them give one slug. The specification's rule that only sites are counted is widened to obligations.
- **In a pack:** `pack` (coordinates, class, closed) and `rule` (`kind`, `symbol`, and the fields of the declaration's row). A pack's IDs start at the package: `celery/rule:effect-celery-app-task-task-delay`.
- **The Java reference** names in `source` the packs its facts assume. No such pack exists yet, and no check reads the name.

## 6. Diagnostics

| Code | Severity | Means | Fix text |
|---|---|---|---|
| `pack-missing` | error | a counting call or escape goes into a package with no declaration | add a declaration for the package, or say that it is inert |
| `site-unresolved` | error | a counting site has no target | by reason: add the annotation, the pack row or the missing input |
| `declaration-version` | error | the pinned version lies outside the declaration's `versions` | pin a version in the range, or extend the declaration after checking it |
| `declaration-symbol-missing` | error | the installed version has no such symbol | correct the declaration for this version |
| `pack-invalid` | error | a stored pack does not read, or is in an unknown format | delete the named directory and build again |
| `config-optional` | warning | a configuration read has a default | none needed; the model will carry both cases |

The gate prints one diagnostic per root cause, largest effect first, with its sites and the entry points it can reach.

## 7. Layout

```text
packs/python/  fastapi.toml  celery.toml  sqlalchemy.toml  …      declarations, compiled into mentalc
model/    src/  record/fact.rs  record/pack.rs
extract/  src/  pack.rs  pack/generate.rs                      a declaration + what the checker found -> a pack
                python/obligations.rs  python/entries.rs  python/effects.rs  python/fields.rs
                python/calls.rs  python/config.rs  python/settings.rs    sites + packs -> facts
                gate.rs                                           facts + sites -> counting gaps by root cause
mentalc/  src/  store.rs                                          the two stores: the file-system edge of packs
examples/report-jobs/model/  examples/report-jobs-java/model/     the fact records, by hand
```

No new dependency is expected: the digest and the generator hash use blake3, the workspace's one hash.

## 8. Steps

Each step is one pull request that leaves every gate green, with its tests in the same change.

| # | Step | Ends with |
|---|---|---|
| 0 | A spike, before any production code: how does a pack's knowledge close the 7 unresolved sites? ty cannot type `generate_report.delay`, `s3.put_object`, `self.retry` or `celery.conf`. Two candidates: give ty stubs generated from the declaration's `type` rows, or look a member up on the type a row names, in our own code. Measured on the 7 sites and on rq's unresolved sites | Done for report-jobs, 2026-11-29: the lookup of D12, written into the guidelines ([section 10](#10-the-spike-of-step-0)). Measured on rq the same day: at most 2% of its unresolved sites. The fields of the `type` row are fixed in step 1 |
| 1 | Done, 2026-11-30: the record fields and the rule kinds are in the specification ([6.5](../specification/06-facts.md#65-facts), [6.6](../specification/06-packs.md#66-packs)); [X11](../guidelines/extract.md#x11-one-small-closed-set-of-rule-kinds), [X12](../guidelines/extract.md#x12-effect-kinds-are-generic) and the extractor's module layout are rewritten to match. A sixth rule kind, `setting`, came with D14. The selectors of a rule are fixed with the first declarations, in step 5. The owner was shown the fields with the three changes step 2 made to the sample's form (an entry's fields inside its `kind`, durations in whole milliseconds, a source that names the pack's record) and asked for the merge | the owner's yes, 2026-11-30 |
| 2 | Done, 2026-11-30: `model` has the seven fact kinds and the model's `pack` record (`model/src/record/fact.rs`), their ID kinds and the kind `rule`, and a `source` that names a pack. A site's outcome and a fact share one `Definition` and one `External`, so the two cannot drift. An entry's `kind` holds the fields of its kind, and durations are whole milliseconds. Left for later steps: the records inside a pack come with the declarations in step 5, and the format version goes to 2 in the step where `mentalc build` first writes a fact | ID tables, round-trip properties for every fact kind (`model/tests/props.rs`), the format snapshot (`model/tests/facts.rs`), a rejection per closed list (`model/tests/records.rs`) |
| 3 | Done, 2026-11-30: every fact record of both examples written by hand, with anchors ([section 11](#11-the-reference-of-step-3)). A throwaway script only laid the hand-written tables out as JSON lines and copied the quoted lines. `model/tests/reference.rs` reads the new files strictly and checks that every fact names only records of its reference, that an effect carries its site's slug, and report-jobs' counts of goal 1. The `pack` records are not written yet: their two hashes cannot be written by hand, so they come with step 5 | both references pass form, anchors and the reference check |
| 4 | Done, 2026-11-30: `extract_obligations` (`extract/src/python/obligations.rs`) lists them from the syntax tree alone, and shares the counting of a group with the sites. Writing them took the rules of a condition, a loop and the end of a function into [specification 6.5](../specification/06-facts.md#65-facts): `assert`, a comprehension's `if` and `for`, and each `case` of a `match` are listed too. `mentalc build` does not write them yet; the format version goes to 2 with the first fact it writes | report-jobs' obligations and anchors equal the reference (`extract/tests/obligations.rs`); a unit test per construct, both ways |
| 5 | Packs, in three pull requests. **5a, done 2026-11-30:** the pack's own records in `model` (`model/src/record/pack.rs`: `pack`, `rule`, selectors), the declarations of section 2 in `packs/python/`, and `extract::read_declaration` with version ranges; the rule IDs the reference predicted are corrected. **5b, done 2026-12-01:** `extract::generate_packs` checks the declaration of each package the sites reach ([specification 6.6](../specification/06-packs.md#66-packs)): it writes every definition a declaration names into one file that `mentalc` owns (`.mental/symbols.py`, held in memory and never written), as `import <module> as _<i>` and `_<i>.<name>`, and asks ty's "go to declaration" at the name. `mentalc build` runs it after the sites with the declarations compiled in (`mentalc/src/packs.rs`), and drops the packs until 5c stores them. The check found one wrong symbol, `random:Random.random`. Goal 4 is a CLI test against a celery installed without `Task.retry`. **5c, done 2026-12-02:** `mentalc/src/store.rs` keeps the two stores, and `mentalc build` writes the model's `pack` records to `model/pack.jsonl`. `extract::reached_packs` lists the packages to find, so `generate_packs` runs ty only for the packs no store holds; a second build of report-jobs runs it for none. Chosen while building it ([specification 6.6](../specification/06-packs.md#66-packs)): the generator hashes the source `mentalc` was built from (a build script hashes `model`, `extract` and `mentalc` with the manifests and `Cargo.lock`), which closes the reuse of a development build's packs; `origin.json` is `{"from":"generated"}` or `{"from":"user"}`; a pack that does not read is `pack-invalid` and is not looked for in the next store or generated over; a version that could not name a folder fails the tool; the project store is not pruned; the model's format stays 1 until the first fact. `mentalc::run` takes the Mental folder, which `main` finds, so no test touches the real `~/.mental` | goals 4 and 5; every read and write failure forced in a test |
| 6 | Done, 2026-12-03: entry points, configuration reads, settings and the call graph (`extract/src/python/entries.rs`, `config.rs`, `settings.rs`, `calls.rs`, with what they share in `facts.rs`), and the pack lookup for a write to a member a rule names and for a subscript; the rules it settled are in [specification 6.5](../specification/06-facts.md#65-facts). `extract::analyse` opens a unit in ty once, for its sites, the check of its declarations and its facts, which removes 5b's second database. `mentalc build` writes the facts and the obligations, and the format version is 2. The warning `config-optional` came with the configuration reads. The two writes to `celery.conf` are closed. Two facts with one ID give neither (the review's finding: keeping the first recorded a value the code does not end with), so an option set twice, or a handler with two routes, leaves its sites open; another code name in the ID would resolve the routes, when a project needs it. Shortcuts: a field the code gives no literal for gives no fact; a decorator of a class registers nothing | report-jobs' entries, calls, configuration reads, settings and obligations equal the reference, with their anchors (`extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`); each kind tested on the fixtures' `frame` package (`extract/tests/facts.rs`) |
| 7 | Done, 2026-12-03: effects and tracked fields (`extract/src/python/effects.rs`, `fields.rs`), and the rest of the pack lookup of D12 (`lookup.rs`): the type a rule gives a decorated function, its bound first parameter and a name assigned from a call, a pack type's members, stored classes and their fields; the rules it settled are in [specification 6.5](../specification/06-facts.md#65-facts). The two facts the reference asks of a library's own writes hold: `Report.updated_at` is tracked by the store rule's `written_by`. Shortcut: accessors (D13) are not recognized yet, as report-jobs has none; report-jobs-java, which has them, is checked by hand | report-jobs' 27 effects and 2 tracked fields equal the reference, with their anchors, and every one of its unresolved sites rests on a fact (`extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs`); each rule tested on the fixtures' `frame` package (`extract/tests/facts.rs`) |
| 8 | Done, 2026-12-03: the gate (`extract/src/python/gate.rs`, `Analysis::gate`): reachability from each entry point's handler along call edges and imports, counting gaps, one `pack-missing` per package and one `site-unresolved` per binding the type checker cannot follow, each with its sites, the entry points it can affect and the fix ([specification 6.4](../specification/06-sites.md#64-gaps-and-the-gate)). A site that follows a missing module's import is that module's gap. `mentalc build` runs it and prints the fact totals. Section 7 and 5.3 of [resolution](../resolution.md) are rewritten to match. Decided while building it, from the review: the gate's diagnostics print largest effect first while `diagnostics.jsonl` stays sorted; a call of a class reaches its `__init__`, and a reached module's load-time calls are followed; the gaps of all units are ordered once; sites under one binding are grouped by reason too; a declaration that is neither closed nor inert does not read, as open packs are not built; entry points stand for the ports of stage 3 | goal 1: report-jobs' gate finds no counting gap; goal 3: without Celery's declaration, one `pack-missing` for `celery` naming its three entry points and the fix (`extract/tests/sites.rs`); each rule on the fixtures' `frame` (`extract/tests/facts.rs`) and in `gate/tests.rs` |
| 9 | Done, 2026-12-04: measured on rq and full-stack-fastapi-template, facts per kind and counting gaps per root cause ([findings, section G](../findings.md#g-the-gate-on-outside-projects)). rq: 62 root causes over 283 counting sites, `redis` 188 of them. The template passes with nothing checked, as its `APIRouter` routes match no slot; with router slots, 10 root causes over 116 sites. No production code changed; five questions are left for the owner (F-G2, F-G4, F-G5, F-G6) | findings |

## 9. Risks

- **Members of a pack type are unchecked.** `s3-client.put_object` is not in the installed code, so a misspelt or removed operation in a declaration gives no diagnostic; the site then matches no rule and is a gap, which the gate reports.
- **Declarations are claims.** The check proves that a symbol exists in the installed version, not that "this call writes" is true. A wrong row gives a wrong model with no diagnostic. Later, packs built from source replace the claim.
- **`closed = false` everywhere may gate too much.** A call into a modelled package that matches no row is a gap. report-jobs must pass; how many such gaps real projects have is what step 9 and R3 measure.
- **The reference is large again.** `generate_report` alone has 13 obligations and 12 effects, and the Java twin doubles the writing.
- **Counters shift,** now for obligations as for sites: a second identical condition earlier in a function renumbers the later one.
- **The user store is shared state.** Two builds may write one pack at once; writing beside the place and moving in must leave a whole pack whoever wins. The tests must never touch the real `~/.mental`.
- **`updated_at` rests on a pack rule.** D8's second field is written only by SQLAlchemy's `onupdate`. If the declaration cannot express that, the count of tracked fields is 1 and the rule goes back to the owner.

## 10. The spike of step 0

Run on 2026-11-29 with the ty 0.0.105 command line and `reveal_type`, on a copy of report-jobs' source against its environment. It measured the first candidate; the second was worked through by hand on the 7 sites and is not built. rq was measured afterwards from recorded answers, below.

**With no stubs,** ty gives `Unknown` for `generate_report`, `generate_report.delay`, `celery.conf`, `s3` and `s3.put_object`, and `Celery.task(...) -> Unknown`. It does know that `celery` is a `Celery`.

**Candidate 1, stubs handed to ty** (`--extra-search-path`, a `celery-stubs` package marked partial and a `boto3-stubs` package, about 20 lines):

| Site | With stubs |
|---|---|
| `generate_report.delay` (3 sites) | closed: `generate_report` is a `Task`, and `delay` is `Task.delay` in Celery's own source |
| `celery.conf.task_acks_late`, `celery.conf.beat_schedule` | closed: `conf` has the type the stub gives it |
| `s3.put_object` | closed: `boto3.client("s3")` gives a class that exists only in the stub, as in `boto3-stubs` |
| `self.retry` | open: a stub cannot type a parameter of the repository's own function, and ty does not take `self` from the decorator |

Two costs showed:

- **A stub replaces its whole module.** With `celery/app/base.pyi` holding only the rows' members, `Celery.autodiscover_tasks` became `missing-attribute`. A declaration would have to describe every member of every class it touches, or `mentalc` would have to generate a full stub of the module from its source and lay the rows over it.
- **6 of 7.** The seventh needs the second candidate anyway, or an annotation in the user's code.

**Candidate 2, a lookup of our own.** Where ty has no type for a receiver, `mentalc` goes from the name to its definition, which ty finds whatever the type, and takes the type from a `type` row there: the function a slot decorates (`generate_report` is a `Task`), the first parameter of a bound task (`self` is a `Task`), a name assigned from a call a row describes (`s3`), an attribute a row describes (`Celery.conf`). The member is then looked up on that type by its qualified name, the same question the declaration check asks. By hand, this closes 6 of the 7. It is one step from a name to its definition, with no flow through calls or branches, but it is value tracking of our own, which the extractor's rules excluded until D12.

**The seventh, `s3.put_object`, needs a pack type (D15, owner choice 2026-11-30).** The one step reaches `s3 = boto3.client("s3")`, but boto3 builds a client's methods at run time from data files: the installed code has no `put_object` for the checker to find, and a row that named it would fail the symbol check. A `type` rule may give a **pack type**, one the pack itself defines, chosen by a literal argument (`boto3:client` called with `"s3"`), and effect rules may name members of a pack type. The symbol check then covers `boto3:client` and not the members, which rest on the declaration alone and say so in their `source`.

**On rq** (commit `5351724`, tests left out), from the answers of ty recorded in the [type-checker experiment](../research/type-checkers-as-libraries/experiments/README.md): ty leaves 478 calls and attribute accesses without a target. A throwaway script sorted them by where the receiver's first name is defined.

| Where the name comes from | Sites | Can a pack rule type it in one step? |
|---|---|---|
| an unannotated parameter of a plain function | 142 | no: no library is involved |
| `self` or `cls`, then an attribute chain | 69 | no: more than one step |
| a loop, unpacking or `except` variable | 58 | no |
| an unannotated parameter of a decorated function | 57 | no: all 57 are click commands, but the parameter read is `cli_config`, which rq's own decorator `pass_cli_config` supplies |
| a name assigned once from a call | 54 | a few: most calls are rq's own functions or go through an untyped `self.connection`; about 6 are a library's call results |
| no receiver, an annotated parameter whose member is untyped, and the rest | 98 | no |

So on rq the lookup closes at most about 10 of 478 sites, some 2%. Stubs would do no better: the unresolved sites of a library like rq come from its own untyped code, not from a framework's idioms. The lookup is the right size for what it is for, the decorators, clients and settings objects of a framework, as in report-jobs. What it leaves is what the gate will meet on real projects, and what experiment R3 measures: for a counting site, the fix is an annotation in the project's code or, later, an acceptance.

## 11. The reference of step 3

| Kind | report-jobs | report-jobs-java |
|---|---|---|
| `entry` | 6: 2 routes, 2 tasks, 1 schedule, 1 command | 5: 2 routes, 1 task, 1 schedule, 1 command |
| `effect` | 27 | 23 |
| `field` | 2: `status`, `updated_at` | 2: `status`, `updatedAt` |
| `obligation` | 28 | 26 |
| `call` | 0 | 25 |
| `config` | 4, `WEBHOOK_URL` optional | 2, `reports.webhook-url` optional |
| `setting` | 2: `task_acks_late`, `expire_on_commit` | 0 |

What writing it changed, all now in the specification and the structs:

- **A schedule runs one of two things.** Celery's schedule starts a task with a message; Spring's `@Scheduled` calls its method. An entry of kind `schedule` has `runs`: an `entry` or a `handler`. So the Java twin has one entry fewer.
- **A send can name its target by a literal.** `rabbit.convertAndSend("reports", …)` names a queue, not an entry point; matching the queue to its listener is linking, a later stage. An effect's `on` gained `named`.
- **A configuration read need not be a site.** `os.environ["X"]` is a subscript, and a site is a call, a decorator or one of five other kinds. Three of report-jobs' four reads have no site, so `sites` may be empty and the anchor gives the place.
- **A call's target is a function.** report-jobs has no call from one of its functions to another: every call goes to a library, to a class, or is a send. A call that names a class (`Report(…)`, `new ReportView(…)`) is no edge, and neither is a call to a method the repository only declares (a Spring Data query method). A call through an accessor (`report.setStatus(…)`) is an edge and an effect both, as D13 says.
- **An exit's slug is its keyword.** `exit-return-0`, `exit-raise`, `exit-throw-1`; the text after the keyword adds nothing a counter does not.

Left open, for the step that meets it:

- **An insert has no write in Java.** The constructor's five assignments to its own fields (`this.status = status`) build the object and are no effects, in either language. `s.add(report)` is a pending write and `s.commit()` its flush; `reports.save(report)` on a new object is both at once, and the reference records it as a `flush` like every other `save`. Stage 3 needs the first value of `status` from somewhere: the constructor call, or a rule on `save`. Decided 2026-12-07: the insert carries the constructor call's values ([milestone 3, D1 and D2](milestone-3-mechanical-model.md#3-decisions)).
- **The first value of a tracked field.** `Report(…, status=ReportStatus.PENDING)` creates the row with a value, and no fact records it. Decided 2026-12-07: `s.add(report)` gets it as `values` ([milestone 3, D1](milestone-3-mechanical-model.md#3-decisions)).
- **Rule IDs are predictions.** `implicit` and a setting's `rule` name rules that step 5 writes; their slugs are corrected there.
- **Java has no settings and two configuration reads.** The listener's acknowledge mode is left at its default, and `DATABASE_URL` and `BROKER_URL` are read in `application.properties`, not in Java code.
