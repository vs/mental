# `model`: guidelines

The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`model` defines the record format:

- the record types, one struct per kind;
- semantic IDs (`Id`, `Kind`, `Slug`), anchors and guard expressions;
- reading and writing canonical sorted JSONL;
- the `Diagnostic` record every tool reports with, and its codes;
- the resolution report (`Resolution`, `Tally`).

The checks that read a model live in `extract::checks` ([M12](#m12-checking-is-one-pure-pass-that-never-stops-early)); the guard checks live in `mentalc` ([M18](#m18-reach-conditions-as-bdds)).

**It never:** touches the file system, the clock or the network (callers pass strings in and get strings out); knows about Python, any library, LLMs, tasks or repairs; runs a model. It depends on no workspace crate.

## Module layout

```text
model/
  src/
    lib.rs          the public surface
    id.rs           Id, Kind, Slug, slugify, IdError
    record.rs       record/{build, site, fact, pack, mechanical, llm, level}.rs: one struct per kind
    anchor.rs       Anchor, AnchorStatus, Lines
    guard.rs        Guard, its parser and canonical Display, GuardError
    jsonl.rs        FORMAT_VERSION, format_json, read_format, read, write, ReadError
    diagnostic.rs   Diagnostic, Code, Severity, Location
    report.rs       Resolution, Tally
  tests/            facts, format, packs, props, records, reference, setup
```

Unit tests sit beside each module (`id/tests.rs`, `guard/tests.rs`, ...).

## Dependency allowlist

Why each crate is there is in the [dependency log](../alpha/dependencies.md#log).

| Kind | Crates |
|---|---|
| normal | `serde` (with `derive`), `serde_json` |
| dev | `insta` (without its default terminal colors), `proptest` (without its default features) |

Its error types (`IdError`, `GuardError`, `ReadError`) implement `Display` and `std::error::Error` by hand ([G9](README.md#g9-errors-by-layer)).

## Rules

### Identity

#### M1. IDs enter only through the parser

- **Rule:** `Id` is a newtype with a private `String`. Only `Id::parse`, `Id::root` and `Id::child(&self, Kind, &Slug)` build one, and its `Deserialize` calls `Id::parse`. No crate formats an ID with `format!`.
- **Why:** an invalid ID can enter neither through serde nor through ad-hoc string building.
- **Enforced by:** unit test (a bad ID fails with the same message through `parse` and through `serde_json`); reviewer.

#### M2. One canonical text form

- **Rule:** every accepted ID and guard re-displays to the same bytes: `parse(s)?.to_string() == s`. Input that is not canonical is rejected, never normalized.
- **Why:** one text form per identity makes sorting, diffs and text tools reliable.
- **Enforced by:** property test over arbitrary strings: accepted implies identical re-display.

#### M3. One slug alphabet, no escaping

- **Rule:** slugs match `[a-z0-9]+(-[a-z0-9]+)*`, and one function defines that alphabet for `slugify`, the parser and the checker. `slugify(code_name)` is the only path from a code name to a slug.
- **Why:** Mental builds slugs itself, so escaping would be bloat. Two predicates for one alphabet drift apart.
- **Enforced by:** `good`/`bad` unit table; the property test `a_slug_is_an_id`, that every slug `slugify` returns parses.

#### M4. Kinds are closed and every reference declares one

- **Rule:** the kind prefix is a closed `Kind` enum. Every ID-valued field documents the `Kind` it must hold, and the checker enforces it.
- **Why:** a reference type check becomes a prefix check.
- **Enforced by:** the structural check's tests; `#![deny(clippy::wildcard_enum_match_arm)]` at the crate root, so every `match` on `Kind` or `Code` stays exhaustive.

#### M5. Names say what, never when or where

- **Rule:** IDs contain no positions, counters, line numbers, hashes, versions or timestamps, and a slug made only of digits is rejected. When two code names collide, add another code name (module, file stem or class) to the colliding IDs only, never an index. Reference sites are the one exception. They are grouped by scope, kind and the slug of the name with any trailing all-digit segments removed, so `s.commit()` and `s.commit_0()` share a group. In a group of two or more, each site's slug gets its order in the group appended, counted from 0.
- **Why:** IDs stay stable across rebuilds, and unrelated code changes don't rename things.
- **Enforced by:** parser unit test; the `collisions` fixtures in `extract/tests/fixtures/` ([X19](extract.md#x19-fixtures-by-category)).

#### M6. Identity is the key

- **Rule:** two records, cases or classes with the same ID are a `duplicate-id` diagnostic naming both, even when their lines are byte-identical. A node repeated across the cases of one behavior is not a duplicate; every appearance carries the same fields.
- **Why:** Mental has one writer, so any duplicate is a writer bug.
- **Enforced by:** the duplicate check in `mentalc/src/duplicates.rs`, which every build runs over its `model/` files, and its tests in `mentalc/src/duplicates/tests.rs` and `mentalc/src/build/tests.rs`. `jsonl::read` still reads a repeated line, for the check to report.

### Format

#### M7. Canonical JSONL

- **Rule:** one file per kind, one record per line, lines sorted by ID in byte order, fields in struct declaration order, `None` and empty sets omitted, a final `\n`, nothing else in the file. `write` is a pure function returning a `String`, and the caller rewrites a file only when its bytes changed. `Id`'s `Ord` equals the byte order of its string.
- **Why:** the model is byte-deterministic, and text tools and LLMs can diff it.
- **Enforced by:** the golden of [M22](#m22-the-format-is-frozen-by-a-golden); the property tests of `model/tests/props.rs`, that records written and read back are the same records, sorted (`reads_back_sorted`), and that an accepted file writes back to its bytes (`writes_back_its_bytes`); `ReadError::NotCanonical` and `Unsorted`.

#### M8. Sets are `BTreeSet`s

- **Rule:** set-like fields are `BTreeSet`s, which write sorted and without repeats. `Vec`s are used only where order has meaning (`steps`, a behavior's `nodes`). Reading rejects an unsorted or repeated element as not canonical.
- **Why:** an arbitrary order on an unordered set makes output non-deterministic and diffs spurious.
- **Enforced by:** the field's type; unit test that an unsorted or repeated element is rejected when read.

#### M9. Unknown data is an error

- **Rule:** every record struct carries `#[serde(deny_unknown_fields)]`, an unknown kind is an error, and no record has a catch-all field (`serde_json::Value`, an `extra` or `metadata` map).
- **Why:** the model has one writer, versioned with the compiler, so skipping unknown data would hide version skew.
- **Enforced by:** unit test that an extra field is rejected; reviewer.

#### M10. One format version, no migrations

- **Rule:** the whole model carries one format version, in `model/format.json` (`FORMAT_VERSION`). A mismatch is a hard error telling the user to rebuild. There is no per-record version and no migration code.
- **Why:** the model is derived and can always be rebuilt, so Mental doesn't need multi-version readers.
- **Enforced by:** unit test that reading another version fails with the "rebuild" message.

#### M11. Identity stays apart from anchors and hashes

- **Rule:** anchors live in `anchors.jsonl`. Content hashes are never part of an `Id`, and display names never feed IDs.
- **Why:** moving code must not change IDs, and a cache key must not pass for an identity.
- **Enforced by:** reviewer.

### Checks

#### M12. Checking is one pure pass that never stops early

- **Rule:** `extract::checks::check(mechanical, facts, sites, files) -> Vec<Diagnostic>` reports every problem, sorted and deduplicated. `files` is the source text the caller already read. The structural pass (references and anchors) reports all its errors. When it finds any, the checks that trust those references (atomicity, composition, machine) do not run.
- **Why:** the user sees every problem at once, and a check run over a dangling reference would only report noise.
- **Enforced by:** unit tests in `extract/src/checks/tests.rs` and `extract/src/checks/structure/tests.rs`.

#### M13. Diagnostic codes are closed and complete

- **Rule:** `Code` is a closed enum serialized as a stable kebab-case string and listed in `Code::ALL`. An exhaustive `match` fixes each code's severity (`error`, `warning`, `info`). A `Diagnostic` carries an optional record `id`, its `code`, an optional `at` (file and lines) and a `message` that says what is wrong and how to fix it. It holds no repair task; `mentalc` maps codes to repairs.
- **Why:** agents, tests and CI filter by code, and the record stays free of LLM concepts.
- **Enforced by:** the exhaustive `match` under the crate's wildcard deny; `model/src/diagnostic/tests.rs` and `model/tests/props.rs`, which round-trip every code.

#### M14. The reference check is complete

- **Rule:** every ID-valued field is checked against the records of the kind it names, and a missing one is a `reference-missing` diagnostic. An ID that does not parse fails when the file is read.
- **Why:** dangling and mistyped references are the main structural failure.
- **Enforced by:** tests of `extract/src/checks/structure.rs`.

#### M15. Only full IDs are stored

- **Rule:** stored records hold fully qualified IDs everywhere, guards and node references included. Short forms exist only in human-facing display.
- **Why:** the reference check stays textual, with no scope-resolution rule to get wrong.
- **Enforced by:** the guard parser accepts only full IDs (unit test).

#### M16. Parse errors carry input, span and reason

- **Rule:** `IdError` holds the original input, a byte span and an `IdReason`. `GuardError` holds a byte position and what was expected there ([M17](#m17-a-tiny-guard-grammar)). Tests compare whole messages.
- **Why:** short inputs need no source map to give a precise message.
- **Enforced by:** the parser tables of [M21](#m21-parser-tables-run-through-serde-too).

### Guards

#### M17. A tiny guard grammar

- **Rule:** guards use `!`, `&`, `|`, parentheses and full predicate IDs, parsed into `enum Guard { Pred(Id), Not(Box<Guard>), And(Vec<Guard>), Or(Vec<Guard>) }`. Nesting stops at 64 levels (`MAX_NESTING`). The empty string is not a guard. A predicate that does not exist is a diagnostic, never `false`. Text other than the canonical form fails: `GuardError::NotCanonical` names the canonical text, `Syntax` the byte position and what was expected there, `Id` the position of an operand that is not an ID. The canonical text is what `Display` writes:
  - `&` binds tighter than `|`;
  - `And` and `Or` hold two or more operands, flattened, in the order written;
  - one space on each side of `&` and `|`, none after `!`;
  - parentheses only where precedence needs them.
- **Why:** the guards need nothing more, and a silent `false` turns a typo into a dead case.
- **Enforced by:** unit tests per error; property tests that random guards round-trip and random strings never panic.

#### M18. Reach conditions as BDDs

- **Rule:** the summary checks (guard algebra, witness, agreement, coverage) live in `mentalc/src/stage4/checks/reach.rs`. They compare each guard with the condition under which each node of the behavior is reached. That condition is built once per behavior as a reduced ordered BDD (binary decision diagram) with `biodivine-lib-bdd`, one variable per predicate in ID order. Every failure names the BDD's first satisfying assignment of every variable, so its messages are deterministic.
- **Why:** one walk gives every reach condition; the BDD answers gap, overlap, emptiness and implication without enumerating 2^n assignments, and its first valuation is a witness.
- **Enforced by:** unit tests whose witnesses are checked against the guards; the property test of [M23](#m23-the-guard-checker-has-a-brute-force-oracle).

### API

#### M20. A small public surface without IDE machinery

- **Rule:** the public surface is `Id`, `Kind`, `Slug`, `slugify`, `IdError`, one struct per record kind, `jsonl`, `Guard`, `Anchor`, `Diagnostic`, `Code`, `Resolution` and `Tally`. Version one has no arenas, interners, `SmallVec`, `smol_str` or index maps.
- **Why:** a few thousand records need none of it, and each would add a dependency.
- **Enforced by:** the dependency allowlist; reviewer.

### Tests (beyond [testing.md](testing.md))

#### M21. Parser tables run through serde too

- **Rule:** every parser (`Id`, `Slug`, `Guard`) has a table of good and bad inputs with exact messages, and each case also runs through `serde_json`.
- **Why:** text parsing and deserialization must accept the same language with the same messages.
- **Enforced by:** the `check` helpers of `model/src/id/tests.rs` and `model/src/guard/tests.rs`; diff branch coverage.

#### M22. The format is frozen by a golden

- **Rule:** inline insta snapshots in `model/tests/format.rs` show the JSONL written for hand-built records; any byte change to the format is a reviewed snapshot diff. The hand-written report-jobs reference model is never rewritten ([T6](testing.md#t6-the-golden-is-never-a-snapshot)).
- **Why:** format changes become visible decisions.
- **Enforced by:** `cargo test`.

#### M23. The guard checker has a brute-force oracle

- **Rule:** a test-only `walk` of a behavior under each of its 2^n assignments (`mentalc/src/stage4/checks/tests.rs`) is the specification. A property test over random behaviors (conditions, loops, and effects that raise) checks that the BDD's feasibility, every node's reach condition and every way of leaving agree with the walk, and that a summary made from the walk's partition of paths passes every check. Every reported witness must be a real gap or overlap.
- **Why:** clever code needs an independent oracle, and a witness needs checking as much as a verdict.
- **Enforced by:** property test.

#### M24. The reference model is a fixture suite

- **Rule:** the hand-written report-jobs reference model is canonical. Every reference in it resolves to a record of the right kind, every record has one anchor, and every quote stands at its lines. A build of report-jobs reproduces it with exactly its predicted diagnostics.
- **Why:** a build is compared against the reference model ([C24](mentalc.md#c24-the-golden-report-jobs-build)), so the reference must itself be well formed.
- **Enforced by:** `model/tests/reference.rs`; `test_r1_report_jobs_builds_to_its_reference` in `mentalc/tests/report_jobs.rs`.

Property tests of the JSONL reader and the guard parser stand in for fuzz targets ([T11](testing.md#t11-property-test-every-reader-of-outside-input)).

## Open questions for the owner

- **Dependent predicates.** Predicates over one enum variable (`status-is-pending`, `status-is-done`) can't both be true, but the BDD of [M18](#m18-reach-conditions-as-bdds) treats them as independent variables, so the checks can report spurious overlaps and gaps. They need a rule, such as an "exactly one" group conjoined into feasibility.
- **Thresholds.** "A few thousand records" is an estimate; check it against the largest model built so far.
