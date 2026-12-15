# Guideline gaps: G4, G6, G7, G12 and M6 enforced: plan

Status: approved by the user on 2026-12-15, built native, in a worktree
Spec: specification.md · Research: research.md

Make the code keep G4, G6, G7, G12 and M6, and make each rule's "Enforced by" name a real check. The work is four commits in the spec's order. Clippy's `disallowed-types` comes first (G6), then the IO lints and `#![expect]`s (G4/G12). blake3 replaces FNV-1a in mentalvm's run files (G7), and a `duplicate-id` check runs over the built model (M6). Each task stands alone. Task 2's `#![expect]`s reach every test file that does IO, so Task 4's new test file follows the same rule, and Task 3 and Task 4 both touch test files that Task 2 marks.

## Global constraints

- Cargo runs under the pinned toolchain: prefix each cargo command with `RUSTUP_TOOLCHAIN=1.99.1`, because the shell sets `RUSTUP_TOOLCHAIN=1.100.1` (verified: `echo $RUSTUP_TOOLCHAIN` and `rust-toolchain.toml`, research.md).
- Lint: `RUSTUP_TOOLCHAIN=1.99.1 cargo clippy --workspace --all-targets --no-deps -- -D warnings`. Tests: `RUSTUP_TOOLCHAIN=1.99.1 cargo test --workspace`.
- Hash lengths: the model hash is 64 lowercase hex digits. A witness's file-name suffix is `--`, then the first 16 hex digits of blake3 over the violation identity's compact JSON, then `.json`.
- Old run file problem text, verbatim: ``the model hash `<value>` is not 64 hex digits: the file was written by an older mentalvm``, followed by the existing `FIX`.
- The new diagnostic code is written `duplicate-id`, is an error, and reads "every ID names one record" in spec 8.2. `FORMAT_VERSION` stays 7, because commits feafb2f, 2d9486b, c22a92a and 78d0964 each added a code without a bump.
- Snapshots change only through `RUSTUP_TOOLCHAIN=1.99.1 cargo insta test -p mental-mentalvm --accept`, with each diff read before it is accepted (verified: `mise which cargo-insta` gives cargo-insta 1.49.0).
- Each task ends in one commit made by the commit skill, staged by path, that passes the checks on its own.

## Review Focus

1. A model hash that is almost right: 63 or 65 digits, 64 uppercase digits, an empty string. A user expects only mentalvm's own form to be read, and each of these to be refused with the old-format message at `model`'s position. Test: Task 3, `a_run_file_with_an_old_model_hash_is_refused`.
2. An old-format violation file that a user renamed, for example `keep--0123456789abcdef.json`, whose slugs aren't its violation's. A user expects search to keep it. Test: Task 3, `search_keeps_old_run_files_that_are_not_witnesses`.
3. An old witness whose slugs were cut at the 255-byte name limit. A user expects search to remove it like any other old witness. Test: Task 3, `an_old_witness_is_known_by_its_violation_and_name`.
4. A session journal that an older mentaldbg wrote. A user expects the error to say what to delete and how to go on, not "the model changed". Test: Task 3, `a_journal_with_an_old_model_hash_is_refused`.
5. A stage 4 component that takes an entity's ID. A user expects exactly one `duplicate-id` (never two, from the build pass and the finish pass), the files still written, and the build to fail. Test: Task 4, `a_duplicate_id_fails_the_build`.

## Checkpoints

None: 6 tasks or fewer.

## Run needs

None.

## Task 1: G6, ordered collections

`fix(mentaldbg): Walk rungs in a BTreeSet, ban hash maps`

- Files: change `clippy.toml`, `mentaldbg/src/session.rs`, `docs/guidelines/README.md`; test `mentaldbg/src/session/tests.rs`.
- Interfaces: consumes nothing; produces the `disallowed-types` list in `clippy.toml`, which Task 2 extends with `disallowed-methods`.
- Steps:
  1. In `clippy.toml`, add `disallowed-types` with `std::collections::HashMap` and `std::collections::HashSet` (reason: G6, ordered collections), plus `std::hash::DefaultHasher` and `std::hash::RandomState` (reason: G7, stable hashes are blake3). Run the lint. Expected: fails with `clippy::disallowed_types` in `mentaldbg/src/session.rs` only (verified: research.md spike).
  2. In `Rung::new` in `mentaldbg/src/session.rs`, `completed` becomes a `BTreeSet`, and the import drops `HashSet`.
  3. Run the lint. Expected: passes. Then run `git grep -nE 'HashMap|HashSet' -- '*.rs'`. Expected: no output.
  4. Add `let _ = std::collections::HashSet::<u8>::new();` to `model/src/lib.rs`'s first function and run the lint. Expected: fails with `disallowed_types`. Revert the line.
  5. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentaldbg`. Expected: passes with no test changed (the behavior pin).
  6. In `docs/guidelines/README.md`, G6's "Enforced by" becomes clippy `disallowed-types` (`clippy.toml`) and the determinism tests, and G7's gains clippy `disallowed-types` (`DefaultHasher`, `RandomState`).
  7. Commit by the commit skill.

## Task 2: G4 and G12, IO at the named edges

`fix(lint): Allow IO, prints and exit only at the named edges`

- Files: change `Cargo.toml`, `clippy.toml`, `CONTRIBUTING.md`, `docs/guidelines/README.md`. Production edges: `mentalc/src/main.rs`, `mentalc/src/repo.rs`, `mentalc/src/store.rs`, `mentalc/src/cache.rs`, `mentalc/src/ledger.rs`, `mentalc/src/source.rs`, `mentalc/src/backend/agent_cli.rs`, `mentalc/src/backend/api.rs`, `mentalc/src/backend/replay.rs`, `mentalvm/src/main.rs`, `mentalvm/src/cli.rs`, `mentaldbg/src/main.rs`, `mentaldbg/src/cli.rs`, `mentaldbg/src/fixture.rs`, `extract/src/python/resolve/system.rs`. Test crate roots: `extract/tests/build.rs`, `extract/tests/declarations.rs`, `extract/tests/facts.rs`, `extract/tests/java_reference.rs`, `extract/tests/mechanical.rs`, `extract/tests/packs.rs`, `extract/tests/sites.rs`, `mentalc/tests/agent.rs`, `mentalc/tests/agent_cli.rs`, `mentalc/tests/api.rs`, `mentalc/tests/cli.rs`, `mentalc/tests/report_jobs.rs`, `mentalc/tests/run.rs`, `mentalc/tests/stage4.rs`, `mentaldbg/tests/cli.rs`, `mentaldbg/tests/crate_graph.rs`, `mentaldbg/tests/mcp.rs`, `mentaldbg/tests/r8.rs`, `mentaldbg/tests/terminal.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`, `mentalvm/tests/debug_api.rs`, `mentalvm/tests/determinism.rs`, `mentalvm/tests/report_jobs.rs`. Unit test modules: `extract/src/python/resolve/system/tests.rs`, `extract/src/python/tests.rs`, `mentalc/src/backend/tests.rs`, `mentalc/src/build/tests.rs`, `mentalc/src/cache/tests.rs`, `mentalc/src/ledger/tests.rs`, `mentalc/src/packs/tests.rs`, `mentalc/src/source/tests.rs`, `mentalc/src/stage6/tests.rs`, `mentalc/src/store/tests.rs`, `mentaldbg/src/cli/tests.rs`, `mentaldbg/src/command/tests.rs`, `mentaldbg/src/session/tests.rs`, `mentalvm/src/cli/tests.rs`, `mentalvm/src/levels/tests.rs`, `mentalvm/src/search/tests.rs`.
- Interfaces: consumes Task 1's `clippy.toml`. Produces the `disallowed-methods` list in `clippy.toml`; a file that calls one of its methods carries its own expect attribute at its top, which Task 4's new test file follows.
- Steps:
  1. In `Cargo.toml` `[workspace.lints.clippy]`, set `print_stdout`, `print_stderr` and `exit` to `"warn"`, under a comment naming G12. In `clippy.toml`, add `allow-print-in-tests = true` and the spec's `disallowed-methods` list (Design, Commit 2): file system, environment, processes, stdio, threads and clocks, temporary files, network, and ty's file system. Each entry gets a `reason` naming G4, and the two clocks name G8 too.
  2. Spike the unresolved-path failure: add an entry that names no function (`std::fs::no_such_function`) and run the lint. Record the warning clippy prints for it (research.md: an unresolved path only warns). Remove that entry.
  3. Run the lint. Expected: fails, and its list of flagged files matches this task's Files (verified: the builder check's spike in research.md, section 1). Check the output for an unresolved-path warning like the one from step 2. Expected: none.
  4. At the top of each flagged file, add one inner `#![expect(clippy::<lint>, reason = "<the edge it is>")]` per lint it trips, with the reason the Exceptions row gives. An integration test's attribute goes at its crate root, which covers its `mod.rs` helpers. No unflagged file gets one.
  5. Run the lint. Expected: passes, with no `unfulfilled_lint_expectations`.
  6. Add `let _ = std::fs::read_to_string("x");` to a function in `model/src/jsonl.rs` and run the lint. Expected: fails with `disallowed_methods`. Revert the line.
  7. Bring CONTRIBUTING.md's Exceptions table in line, as the spec's Design lists. Drop the `mentalc/src/main.rs` `clippy::exit` row, both `mentalc/src/cli.rs` rows and the `mentaldbg/src/cli.rs` `clippy::print_stdout` row. Narrow `mentalc/build.rs`, `mentalc/src/source.rs` to `mentalc/src/source.rs`. Add `extract/src/python/resolve/system.rs` `clippy::disallowed_methods` (ty's read-only view of the project, G4). Then run `git grep -l '#!\[expect(clippy::\(disallowed_methods\|print_stdout\|print_stderr\|exit\)' -- '*.rs'` and check both directions. Each listed file must be in the table by path or by `**/tests/**` or `**/tests.rs`. Each literal-path row must be in the list. Each glob row must match at least one listed file.
  8. Update `docs/guidelines/README.md`. G4's "Enforced by" becomes clippy `disallowed-methods` in `clippy.toml`, with `#![expect]` only in the files the Exceptions table names. G12's gains clippy `print_stdout`, `print_stderr` and `exit`. G8's gains clippy `disallowed-methods` for `SystemTime::now` and `Instant::now`. The "I/O edges" paragraph names `extract/src/python/resolve/system.rs` as extract's one edge, in place of the `resolve/` folder.
  9. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test --workspace`. Expected: passes. Then run `python3 .claude/alpha/hooks/untested.py "Lint configuration and #![expect] attributes only: no behavior changes; clippy under -D warnings is the check, and unfulfilled_lint_expectations fails a stale expect" <each changed .rs file>`. Expected: `noted`.
  10. Commit by the commit skill.

## Task 3: G7, blake3 in mentalvm's run files

`fix(mentalvm): Hash run files with blake3, refuse old ones`

- Files: change `mentalvm/Cargo.toml`, `Cargo.toml`, `Cargo.lock`, `mentalvm/src/run.rs`, `mentalvm/src/cli.rs`, `mentaldbg/src/journal.rs`, `docs/specification/12-mentalvm.md`, `docs/guidelines/README.md`, `docs/guidelines/mentalvm.md`, `docs/alpha/dependencies.md`, `CHANGELOG.md`; test `mentalvm/src/run/tests.rs`, `mentalvm/src/cli/tests.rs`, `mentalvm/tests/cli.rs`, `mentalvm/tests/corpus.rs`, `mentalvm/tests/corpus/bug/claim/search.snap`, `mentalvm/tests/corpus/bug/deadlock/search.snap`, `mentalvm/tests/corpus/bug/model-gap/search.snap`, `mentalvm/tests/corpus/bug/zero-time-cycle/search.snap`, `mentaldbg/tests/cli.rs`, `mentaldbg/src/journal/tests.rs`.
- Interfaces: consumes nothing. Produces `pub fn mentalvm::is_model_hash(text: &str) -> bool`, which is true for exactly 64 lowercase hex digits, and `pub(crate) fn mentalvm::run::is_old_witness(text: &str, name: &str) -> bool`.
- Steps:
  1. Write these tests in `mentalvm/src/run/tests.rs`:
     - `the_model_hash_is_blake3_over_the_framed_files`: for a two-file model, `model_hash` equals `blake3::hash` over the bytes built by hand: `1`, the length as u64 LE, the text for each present file; `0` for each missing one; in `FILES` order.
     - `a_witness_name_ends_with_sixteen_digits_of_blake3`: the name ends `--`, then the first 16 hex digits of `blake3::hash` over the violation identity's compact JSON, then `.json`.
     - `a_run_file_with_an_old_model_hash_is_refused`: `from_json` refuses a model of 16 digits, 63 and 65 digits, 64 uppercase digits, and `""`. For the pretty file with `"0123456789abcdef"`, the error is at line 2, column 29, with the problem ``the model hash `0123456789abcdef` is not 64 hex digits: the file was written by an older mentalvm`` (position verified: the builder check's serde run in research.md).
     - `an_old_witness_is_known_by_its_violation_and_name`: `is_old_witness` is true for a violation run file with a 16-digit model named `witness_file_name(v)` with its last 16 digits changed, including a violation long enough that its slugs are cut at `NAME_MAX`. It is false for a 64-digit model, a normal result, other slugs, 15 or 17 digits, uppercase digits, a name without `.json`, and text that doesn't parse.

     Change `model_hash_of_a_known_model_stays_put` to assert `len() == 64`. Make its inline snapshot `@""`, so `cargo insta` fills it in.

     Make the placeholder hashes in `sample()` and in `a_run_file_reads_as_written` 64 digits. Make `from_json_keeps_a_model_hash_other_than_the_model_s_for_the_caller_to_report` use `"f".repeat(64)`.

     The `run_file()` generator draws `model` from `"[0-9a-f]{64}"`.

     Delete `fnv1a_gives_the_published_answers`.

     Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentalvm --lib run::`. Expected: fails to compile, since `is_old_witness` and the `blake3` crate are missing.

  2. Add `blake3.workspace = true` to `mentalvm/Cargo.toml`'s `[dependencies]` (already in `Cargo.lock` at 1.8.9, so no new crate). Update `mentalvm/src/run.rs`:
     - `model_hash` feeds the same framing to a `blake3::Hasher` and returns `finalize().to_hex().to_string()`.
     - `witness_file_name` takes its suffix from the first 16 digits of `blake3::hash(identity).to_hex()`.
     - Delete `fnv1a` and its shortcut comment.
     - Add `is_model_hash`.
     - `RunFile.model` gets `#[serde(deserialize_with = …)]` built on `is_model_hash`, with the Global constraints' problem text.
     - Add `is_old_witness`. It reads a private `OldRunFile` that has only `model` (accepted when it is exactly 16 lowercase hex digits; the value is not kept) and `result: RunResult`, without `deny_unknown_fields`. It is true when the result is a violation and `name` is `witness_file_name(&violation)` with its last 21 bytes (16 digits and `.json`) replaced by 16 lowercase hex digits and `.json`.

  3. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo insta test -p mental-mentalvm --accept --lib`. Read the snapshot diff: only hashes and name suffixes change, and the known model's hash is 64 digits. Expected: passes.

  4. Write these tests in `mentalvm/tests/cli.rs`, each from a witness `searched(dir)` writes, with its `model` rewritten to `0123456789abcdef` and, for the witness case, its 16-digit suffix replaced:
     - `replay_refuses_a_run_file_an_older_mentalvm_wrote`: `replay` and `run` exit 2, and stderr holds `line 2, column 29: the model hash` and `write the run file again with \`mentalvm search\` or \`mentalvm run\``.
     - `search_removes_witnesses_an_older_mentalvm_wrote`: the old witness is gone after `search`.
     - `search_keeps_old_run_files_that_are_not_witnesses`: `run.json`, an old run that ended normally under a witness-like name, and `keep--0123456789abcdef.json` all stay.

     Make the 16-digit placeholders at the `model:` literals and in `replay_level_of_a_witness_from_before_the_rebuild_folds_it` (with its note text) 64 digits. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentalvm --test cli`. Expected: the three new tests fail. Removal fails because `is_witness` doesn't know old witnesses yet.

  5. In `mentalvm/src/cli.rs`, `is_witness` becomes its current match `|| run::is_old_witness(&text, name)`.

  6. In `mentalvm/src/cli/tests.rs`, make each `"0000000000000000"` 64 digits. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo insta test -p mental-mentalvm --accept`. Read every diff. The inline snapshots in `mentalvm/src/cli/tests.rs` and `mentalvm/tests/cli.rs` (the changed-model test included) and the four `search.snap` files change only in hashes and suffixes. Set the witness names asserted in `mentalvm/tests/cli.rs` and the witness path in `mentalvm/tests/corpus.rs` to the new output. Expected: passes.

  7. Write `mentaldbg/src/journal/tests.rs::a_journal_with_an_old_model_hash_is_refused`. An `open` line whose `model` is 16 digits fails `parse` with the problem ``the model hash `0123456789abcdef` is not 64 hex digits: an older mentaldbg wrote this line; once it is deleted, open the run again with `mentaldbg open <run file>` ``. Its Display ends `delete line 1 of .mental/session.jsonl`.

     Write `mentaldbg/tests/cli.rs::open_refuses_a_run_file_an_older_mentalvm_wrote`, using `claim()`, the witness with its `model` rewritten to 16 digits and saved as `old.json`. `open old.json` exits 2, and stderr starts `error: old.json, line 2, column 29: the model hash` and holds `written by an older mentalvm`.

     Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentaldbg`. Expected: the journal test fails with today's parse; the CLI test passes already, because `open` reads through `from_json`.

  8. In `mentaldbg/src/journal.rs`, `Opened.model` gets a `deserialize_with` built on `mentalvm::is_model_hash`, with step 7's problem text. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentaldbg`. Expected: passes.

  9. Update the docs.
     - Spec 12's run-file paragraph names blake3, the 64-digit model hash, the 16-digit name suffix, and the refusal of an old-format file. Its search rules add the removal of old witnesses.
     - G7's "Enforced by" in `docs/guidelines/README.md` gains the run-file tests.
     - `docs/guidelines/mentalvm.md`'s allowlist adds `blake3` (G7) and drops "no hashing crate".
     - `docs/alpha/dependencies.md`'s blake3 row and its comment in the root `Cargo.toml` name mentalvm's two uses.
     - CHANGELOG's Unreleased mentalvm section notes the new run-file names, the refusal and the removal.

  10. Run the lint and `RUSTUP_TOOLCHAIN=1.99.1 cargo test --workspace`. Expected: both pass.

  11. Commit by the commit skill.

## Task 4: M6, duplicate IDs

`fix(mentalc): Report two records with one ID as duplicate-id`

- Files: create `mentalc/src/duplicates.rs`, `mentalc/src/duplicates/tests.rs`; change `model/src/diagnostic.rs`, `model/src/lib.rs`, `extract/src/checks/structure.rs`, `mentalc/src/lib.rs`, `mentalc/src/build.rs`, `docs/specification/08-mechanical-model.md`, `docs/specification/07-model.md`, `docs/guidelines/model.md`, `CHANGELOG.md`; test `model/src/diagnostic/tests.rs`, `mentalc/src/build/tests.rs`.
- Interfaces: consumes Task 2's `disallowed-methods` list in `clippy.toml`. Produces `Code::DuplicateId`, `pub const mental_model::FAULT: &str` (moved from `extract/src/checks/structure.rs`), and `pub(crate) fn duplicates::check<'a>(files: impl IntoIterator<Item = (&'a str, &'a str)>) -> Vec<Diagnostic>`.
- Steps:
  1. In `model/src/diagnostic/tests.rs`, add `Error {"code":"duplicate-id","message":"m"}` to `every_code_has_a_stable_name_and_a_severity`. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-model diagnostic`. Expected: fails to compile with no `DuplicateId`.

  2. In `model/src/diagnostic.rs`, add `Code::DuplicateId`, written `duplicate-id`, between `DeclarationVersion` and `EntryMissing`. `ALL` becomes `[Code; 40]`, and `severity()` gives `Error`. Move `FAULT` there as a `pub const`, export it from `model/src/lib.rs`, and use it in `extract/src/checks/structure.rs`. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-model`. Expected: passes, `ALL` still sorted included.

  3. Write `mentalc/src/duplicates/tests.rs` with `#![expect(clippy::disallowed_methods, reason = "unit tests read report-jobs' tracked model")]`, holding these tests:
     - `identical_records_are_one_duplicate`: two identical lines in `model/entity.jsonl` give one diagnostic.
     - `two_records_with_one_id_are_a_duplicate`: two different lines, adjacent.
     - `an_id_in_two_files_is_a_duplicate`: an `entity` ID repeated in `model/port.jsonl` gives one diagnostic at the port. It names both records by kind and ID and ends with `FAULT`.
     - `a_case_with_a_node_s_id_is_a_duplicate`: a summary case with a node's ID gives one diagnostic, naming `case` and `node`.
     - `a_node_reached_by_many_cases_is_no_duplicate`: none.
     - `the_report_jobs_model_has_no_duplicate`: none, over every `.jsonl` file of `examples/report-jobs/model/`, in `STAGE_TWO`, `STAGE_THREE` and `STAGES_FIVE_AND_SIX` order.

     Each expected diagnostic is `Code::DuplicateId` with `id: Some(<the ID>)` and `at: None`. Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentalc duplicates`. Expected: fails to compile with no `duplicates`.

  4. Write `duplicates::check` in `mentalc/src/duplicates.rs`. Each input is the `(path, text)` of a `.jsonl` file under `model/`, in the model's order; the kind is the file stem. For each line it reads `id`, plus `nodes[].id` and `summary.cases[].id` when present. It reads them through a private serde struct that ignores other fields, and the `.expect` message names the invariant: every model line mentalc writes has an `id`. A repeat gives one diagnostic at the later record, with the message ``the <kind> `<id>` has the ID of the <first kind> before it: every ID names one record; <FAULT>``. Register the module in `mentalc/src/lib.rs`. Run the step 3 command. Expected: passes.

  5. Write these tests in `mentalc/src/build/tests.rs`:
     - `a_duplicate_build_unit_fails_the_build_before_stage_four`: `build` with two equal units gives one `duplicate-id`, `stage_three` is `None`, the files are written, and the status is `Failure`.
     - `a_duplicate_id_fails_the_build`: the setup of `a_finished_stage_four_writes_the_reference_files`, with one component given an actor's ID. `finish` gives exactly one `duplicate-id`. `diagnostics.jsonl` holds it, sorted with the stage 4 warning, and the status is `Failure`.

     Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentalc build::`. Expected: both fail with no diagnostic.

  6. In `mentalc/src/build.rs`:
     - `build` runs `duplicates::check` over its `model/` texts before it sorts the diagnostics. A duplicate leaves `stage_three` `None`.
     - `Built::finish` sets stage 4's texts first, then runs the check over every `model/` text in `self.files`. It adds what it finds to stage 4's diagnostics before the splice and sort, and writes `diagnostics.jsonl` last.

     Run `RUSTUP_TOOLCHAIN=1.99.1 cargo test -p mental-mentalc`. Expected: passes, `a_finished_stage_four_writes_the_reference_files` included.

  7. Update the docs.
     - Spec 8.2's Structural row gains `duplicate-id`, "every ID names one record", an error.
     - Spec 7.2's "Every ID is unique across the model" links to that row.
     - M6's "Enforced by" in `docs/guidelines/model.md` names `mentalc/src/duplicates.rs` and its tests.
     - CHANGELOG's Unreleased mentalc section notes the new error.
     - The glossary is unchanged, as it lists no codes.

  8. Run the lint, `RUSTUP_TOOLCHAIN=1.99.1 cargo test --workspace`, `mise run check` and `python3 .claude/alpha/hooks/stop_checks.py tests`. Expected: each passes.

  9. Commit by the commit skill.
