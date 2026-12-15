# Guideline gaps: G4, G6, G7, G12 and M6 enforced

Date: 2026-12-15
Status: approved by the user on 2026-12-15
Serves: R6 and R9 in docs/alpha/specification.md (replayable witnesses, deterministic output), through the guidelines in docs/guidelines/
Research: research.md · Plan: plan.md

## Why

PR #64's docs pass found four places where the code breaks its own guidelines or spec, and the docs now say so ("not yet", "reviewer"). The user wants the code to keep the rules, each rule's "Enforced by" to name a real check, and the docs to match.

## Requirements

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| F1 | No hash collection in the workspace (G6), and none can come back unnoticed. | Given the workspace, when `cargo clippy --workspace --all-targets --no-deps -- -D warnings` runs, then it passes, `git grep -nE 'HashMap\|HashSet' -- '*.rs' ':!docs'` finds nothing, and a `HashSet` added to any crate fails clippy with `disallowed_types`. | `cargo clippy` run (CI); the behavior pin: `mentaldbg/src/session/tests.rs` and `mentaldbg/tests/*` pass unchanged |
| F2 | IO, ambient inputs, clocks, threads, prints and `exit` occur only at the named edges (G4, G12). | Given the workspace, when clippy runs as in F1, then it passes; every `#![expect(clippy::…)]` sits in a file the Exceptions table names (by path or by its `**/tests/**` or `**/tests.rs` glob) for that lint; every literal-path row for `clippy::disallowed_methods`, `print_stdout`, `print_stderr` or `exit` names a file that carries that expectation (`unfulfilled_lint_expectations` fails a stale one), and each glob row matches at least one such file. A `std::fs::read_to_string` added to `model/src/jsonl.rs` fails clippy. | `cargo clippy` run (CI); reason recorded with `untested.py` |
| F3 | Stored and compared hashes in mentalvm are blake3 (G7). | Given a model, when `model_hash` runs, then it returns 64 lowercase hex digits equal to blake3 over the framed files (the known-model test asserts the length); a witness's file name ends `--` and the first 16 hex digits of blake3 over its violation identity's JSON, then `.json`; `fnv1a` no longer exists. | `mentalvm/src/run/tests.rs::model_hash_of_a_known_model_stays_put`, `…::the_model_hash_is_blake3_over_the_framed_files`, `…::a_witness_name_ends_with_sixteen_digits_of_blake3` (unit) |
| F4 | A run file from an older mentalvm fails clearly; a changed model still replays. | Given a run file whose `model` is 16 hex digits, when `mentalvm replay` or `mentalvm run` reads it, then it exits 2 with the line and column of `model`, "written by an older mentalvm" and the fix to write it again with `mentalvm search` or `mentalvm run`; when `mentaldbg open` reads it, then it fails the same way; given a session journal whose opened run holds a 16-digit hash, when mentaldbg reads it, then it fails naming an older mentaldbg and the fix to open the run again; given a 64-digit hash of another model, then replay prints today's "the model changed" note and gives verdicts. | `mentalvm/src/run/tests.rs::a_run_file_with_an_old_model_hash_is_refused` (unit); `mentalvm/tests/cli.rs::replay_refuses_a_run_file_an_older_mentalvm_wrote` and the existing changed-model test (CLI); `mentaldbg/tests/cli.rs::open_refuses_a_run_file_an_older_mentalvm_wrote`, `mentaldbg/src/journal/tests.rs::a_journal_with_an_old_model_hash_is_refused` (CLI, unit) |
| F5 | Search removes the witnesses an older mentalvm wrote, and nothing else of theirs. | Given `.mental/runs/` holding an old-format violation run file named by its violation's slugs, `--`, 16 hex digits and `.json`, an old-format `run.json`, and an old-format run that ended normally under a witness-like name, when `mentalvm search` runs, then the first is removed and the other two are kept; current-format witnesses are kept or removed exactly as before. | `mentalvm/tests/cli.rs::search_removes_witnesses_an_older_mentalvm_wrote`, `…::search_keeps_old_run_files_that_are_not_witnesses` (CLI) |
| F6 | Two records with one ID in a built model are a `duplicate-id` error naming both (M6, spec 7.2). | Given a model whose records hold one ID twice, whether byte-identical, different records, adjacent in one file, in two files, or a summary case equal to a node, when the duplicate check runs, then it gives one `duplicate-id` error per repeat naming both records by kind; given one node named by several cases, then none; given the tracked `examples/report-jobs/model/`, when the check runs over it, then no `duplicate-id`; given report-jobs, when `mentalc build` runs with the replay backend, then no `duplicate-id`. | `mentalc/src/duplicates/tests.rs::identical_records_are_one_duplicate`, `…::two_records_with_one_id_are_a_duplicate`, `…::an_id_in_two_files_is_a_duplicate`, `…::a_case_with_a_node_s_id_is_a_duplicate`, `…::a_node_reached_by_many_cases_is_no_duplicate`, `…::the_report_jobs_model_has_no_duplicate` (unit, in CI); `mentalc/tests/report_jobs.rs` diagnostics (integration, `RUN_SLOW_TESTS` only) |
| F7 | A duplicate fails the build and the model is refused. | Given a build that finds a `duplicate-id`, when it ends, then `diagnostics.jsonl` holds the error, the files are still written, `mentalc build` exits 1, and `mentalvm` refuses the model with exit 2 as it does any build error. | `mentalc/src/build/tests.rs::a_duplicate_id_fails_the_build` (unit); `mentalvm/src/load/tests.rs` `refuse_build_errors` tests (existing) |
| F8 | The docs match the code. | Given the change, then G4's, G6's, G7's, G8's, G12's and M6's "Enforced by" name the checks above; CONTRIBUTING.md's Exceptions table holds exactly the rows F2 needs; spec 12 names blake3, both lengths, the old-format refusal and the old-witness removal; spec 8.2 lists `duplicate-id`; `docs/guidelines/mentalvm.md`'s allowlist and `docs/alpha/dependencies.md`'s blake3 row name mentalvm. | `mise run check` (links, spelling, Markdown); review |

## Design

Four commits on one branch, in this order so each passes the checks alone: G6, G4/G12, G7, M6. The branch sits on main `7ebc311`, which holds PR #64's docs, and every doc edit below is against that text.

### Commit 1: G6, ordered collections

- `mentaldbg/src/session.rs`: `Rung::new`'s `completed` becomes a `BTreeSet`, and the import drops `HashSet`. The set only answers "seen before?" during a backwards walk, so no output changes.
- `clippy.toml`: `disallowed-types` lists `std::collections::HashMap`, `std::collections::HashSet`, `std::hash::DefaultHasher` and `std::hash::RandomState`, each with a `reason` naming G6 or G7.
- Docs: G6's "Enforced by" becomes clippy `disallowed-types` and the determinism tests; G7's gains clippy `disallowed-types` (`DefaultHasher`, `RandomState`).

### Commit 2: G4 and G12, IO at the edges

- `Cargo.toml` `[workspace.lints.clippy]`: `print_stdout`, `print_stderr` and `exit` at `warn` (CI's `-D warnings` makes them errors), beside a comment naming G12.
- `clippy.toml`: `allow-print-in-tests = true`, and a `disallowed-methods` list, one group per kind of edge, each entry with a `reason` that names G4:
  - file system: every public function of `std::fs` (`read`, `read_to_string`, `write`, `remove_file`, `metadata`, `symlink_metadata`, `rename`, `copy`, `hard_link`, `read_link`, `canonicalize`, `create_dir`, `create_dir_all`, `remove_dir`, `remove_dir_all`, `read_dir`, `set_permissions`, `exists`), `File::open`, `File::create`, `File::create_new`, `File::options`, `OpenOptions::new`, and `Path`'s `exists`, `try_exists`, `is_file`, `is_dir`, `metadata`, `symlink_metadata`, `read_dir`, `canonicalize`, `read_link`;
  - environment: `std::env::{var, var_os, vars, vars_os, current_dir, set_current_dir, home_dir, temp_dir, current_exe, args, args_os, set_var, remove_var}`;
  - processes: `std::process::Command::new`;
  - stdio: `std::io::{stdin, stdout, stderr}`;
  - threads and clocks: `std::thread::{spawn, scope, sleep}`, `std::thread::Builder::new`, `std::time::SystemTime::now`, `std::time::Instant::now`;
  - temporary files: `tempfile::{tempdir, tempdir_in, tempfile}`, `tempfile::TempDir::{new, new_in}`, `tempfile::NamedTempFile::{new, new_in}`, `tempfile::Builder::new`;
  - network: `ureq::Agent::{config_builder, new_with_config, new_with_defaults}`, `ureq::{get, post}`;
  - ty's file system: `ruff_db::system::OsSystem::new`.
- Each file clippy then flags gets one inner attribute at its top, `#![expect(clippy::<lint>, reason = "<the edge it is>")]`, per lint it trips, and no other file gets one. The spike (research.md, section 1) found these production files: `mentalc/src/{main,repo,store,cache,ledger,source}.rs`, `mentalc/src/backend/{agent_cli,api,replay}.rs`, `mentalvm/src/{main,cli}.rs`, `mentaldbg/src/{main,cli,fixture}.rs`, `extract/src/python/resolve/system.rs`, and `print_stderr` in the three `main.rs`. Test files that do IO each carry `#![expect(clippy::disallowed_methods, …)]`: an integration test at its crate root (covering its `mod.rs` helpers), a unit test module at the top of its `tests.rs`.
- CONTRIBUTING.md's Exceptions table: drop `mentalc/src/main.rs` `clippy::exit` (no `exit` is called), `mentalc/src/cli.rs` `clippy::disallowed_methods` and `clippy::print_stdout` (it writes to the `out` it is given), `mentaldbg/src/cli.rs` `clippy::print_stdout` (it prints nothing); narrow `mentalc/build.rs`, `mentalc/src/source.rs` to `mentalc/src/source.rs`; add `extract/src/python/resolve/system.rs` `clippy::disallowed_methods` (ty's read-only view of the project, G4's edge list). The `**/tests/**` and `**/tests.rs` rows stay.
- Docs: G4's "Enforced by" becomes clippy `disallowed-methods` in `clippy.toml`, with `#![expect]` only in the files the Exceptions table names; G12's gains clippy `print_stdout`, `print_stderr` and `exit`; G8's (clocks are parameters) gains clippy `disallowed-methods` for `SystemTime::now` and `Instant::now`. the "I/O edges" paragraph of `docs/guidelines/README.md` names `extract/src/python/resolve/system.rs` as extract's one edge, ty's read-only view of the project, in place of the whole `resolve/` folder.
- No behavior changes. The proof is clippy passing; no test can show a lint, so the reason is recorded with `python3 .claude/alpha/hooks/untested.py`.

### Commit 3: G7, blake3 in mentalvm

- `mentalvm/Cargo.toml`: `blake3.workspace = true` (already in `Cargo.lock`, no new crate).
- `mentalvm/src/run.rs`:
  - `model_hash` keeps its framing (for each file of `FILES`: `1`, the length as u64 little-endian, the text; `0` for a missing file), feeds it to a `blake3::Hasher`, and returns `finalize().to_hex()`: 64 lowercase hex digits, the form mentalc keeps.
  - `witness_file_name` ends `--`, the first 16 hex digits of blake3 over the violation identity's compact JSON, and `.json`; the slug room is unchanged.
  - `fnv1a`, `fnv1a_gives_the_published_answers` and the shortcut comment are deleted.
  - `RunFile.model` gets a `deserialize_with` that accepts exactly 64 lowercase hex digits. Anything else is a serde error that `from_json` turns into a `RunFileError` at `model`'s line and column: "the model hash `<value>` is not 64 hex digits: the file was written by an older mentalvm", followed by the existing `FIX` ("write the run file again with `mentalvm search` or `mentalvm run`, …"). `mentalvm run`, `replay` and `mentaldbg open` all read through `from_json`, so each exits 2 with it. A well-formed hash of another model keeps today's "model changed" note.
- `mentaldbg/src/journal.rs`: `Opened.model` gets the same check (one test, `is_model_hash`, exported at mentalvm's crate root with the other run-file items; each file's deserializer uses it with its own message), so a journal a session wrote before the upgrade fails naming an older mentaldbg and the fix to open the run again, instead of today's "the model changed" error quoting a 16-digit hash.
- `mentalvm/src/cli.rs`, old witnesses: `is_witness` keeps its exact match for current files. A file that `from_json` refuses only for its model hash is read again, ignoring `model`, as an old-format run file; it is an old witness when its result is a violation and its name is that violation's slugs as `witness_file_name` joins and cuts them, `--`, 16 hex digits and `.json`. Search removes it with the last search's witnesses, under the same lock and regular-file rule. A `run.json`, a non-violation run, or any other file is kept.
- Regenerated from their source, never by hand: the inline snapshots of `mentalvm/src/run/tests.rs`, `mentalvm/src/cli/tests.rs`, `mentalvm/tests/cli.rs`, and `mentalvm/tests/corpus/bug/*/search.snap`, with `cargo insta test -p mental-mentalvm --accept`, each diff read before it is accepted. One literal follows the new output: the witness path in `mentalvm/tests/corpus.rs`. The `len() == 16` in `witness_file_name_at_below_and_above_its_length_limit` stays, as the name suffix stays 16 digits; the 64-digit length is asserted in the model-hash test. Placeholder hashes in tests that go through `from_json` become 64-digit strings, and the `run_file()` property generator in `run/tests.rs` draws `model` as 64 lowercase hex digits instead of any string, or `a_run_file_round_trips_byte_for_byte` fails and `from_json_refuses_a_cut_off_file` passes for the wrong reason. mentaldbg computes its hashes (`fixture.rs`), so it changes only where a test writes a run file by hand.
- Docs: spec 12's run-file paragraph names blake3, the 64-digit model hash, the 16-digit name suffix, the old-format refusal and the removal of old witnesses (its search rules list too); G7's "Enforced by" gains the run-file tests; `docs/guidelines/mentalvm.md`'s allowlist adds `blake3`, for G7, and drops "no hashing crate"; the blake3 row of `docs/alpha/dependencies.md` and its comment in the root `Cargo.toml` name mentalvm's two uses; CHANGELOG notes the changed run-file names and the refusal.

### Commit 4: M6, duplicate IDs

- `model/src/diagnostic.rs`: `Code::DuplicateId`, written `duplicate-id`, an error, added to `Code::ALL` and the renderer's exhaustive `match`. Whether the model format version moves follows the rule the code already keeps for a new code (the plan checks `FORMAT_VERSION`'s doc and the last commit that added a code).
- `mentalc/src/duplicates.rs` (new, pure): given the text of every `.jsonl` file under `model/` in the model's order (each line's `id`, its kind the file's name, and a behavior's nodes and its summary's cases), it returns one `duplicate-id` diagnostic per repeat, at the later record (by the model's order), whose message names both records by kind and ID and ends with the `FAULT` wording `reference-missing` uses (a fault of mentalc, to be reported). A node ID that several cases `reaches` is a reference, not a record, and is not counted. Anchors and diagnostics name IDs but define none, and are not counted.
- `mentalc/src/build.rs`: `build` runs the check over the texts it writes under `model/` (stages 1, 2, 3, 5 and 6), before it sorts its diagnostics, and a duplicate keeps stage 4 from running. `Built::finish` runs only after a clean build, so it can find only repeats that stage 4 brings in: it sets stage 4's texts first, runs the check again over every `model/` text, and writes `diagnostics.jsonl` last. Reading the texts, not the typed records, lets one check serve the build, `finish` and the tracked report-jobs model, with no list of record kinds to keep in step. A build therefore gets one report per repeat, never two. The files are still written, `status` turns `Failure` (exit 1), and mentalvm's `refuse_build_errors` refuses the model (exit 2) with no new path.
- `jsonl::read` is unchanged; `identical_lines_are_read_for_the_checker_to_report` now has its checker.
- Docs: spec 8.2's table gains a Structural row, `duplicate-id`, "every ID names one record" (an error, as `reference-missing`); spec 7.2's "Every ID is unique across the model" points to it; M6's "Enforced by" names `mentalc/src/duplicates.rs` and its tests; the glossary gains `duplicate-id` if it lists the other codes.

### Failure paths

- An unresolved `disallowed-methods` path only warns, and `-D warnings` doesn't make it an error (research.md). The plan checks the list once with a deliberate typo to see the warning, then checks that clippy prints no such warning on the final list.
- The shell may set `RUSTUP_TOOLCHAIN`, overriding the pinned 1.99.1; checks run under the pinned toolchain.
- A hand-edited duplicate in a model file still loads in mentalvm, as other structural faults do.

## Decisions

- **Where duplicate IDs are caught: a diagnostic, not a read error** (my call, the user's brief left it to me; confirmed in the design playback). `jsonl::read` can see only adjacent repeats in one file and would need a key trait with `Diagnostic` left out; only a check over the assembled model sees spec 7.2's whole rule (across files, nested cases and nodes), and spec 8.2 reports every other structural fault as an error diagnostic.
- **Old run files: only old-format files fail** (the user's choice, 2026-12-15). A 64-digit hash of another model keeps Replay's note, since replaying a witness on a changed model is the product's Replay (spec 12); only a hash that isn't 64 hex digits is refused.
- **Search also removes old witnesses** (the user's choice, 2026-12-15), recognized by format, violation and name pattern, since their FNV suffix can't be checked once FNV is gone (rule proposed by me, confirmed by the user).
- **Hash lengths** (my call, confirmed): the stored model hash keeps all 64 hex digits, as mentalc does; the file-name suffix keeps 16, enough to keep two names apart and short for file names.
- **mentalvm may depend on blake3** (follows from the user's brief): G7 requires blake3 for stored hashes, so mentalvm's "no hashing crate" allowlist rule gives way.
- **`DefaultHasher` and `RandomState` in `disallowed-types`** (my call, confirmed): G7 names them, and it is one line.
- **One `#![expect]` per test file, not one per crate** (my call, confirmed): it sits exactly at the paths the table names, and a crate-wide `cfg_attr(test, expect(…))` would also cover production edges under `cfg(test)` and risk an unfulfilled expectation.
- **Old session journals are refused like old run files** (my call): a journal's stored hash is the same value, and quoting a 16-digit hash as "the model changed" is the misleading note the user's choice above rejects.
- **report-jobs is checked in CI from its tracked model** (my call): the full build test runs only under `RUN_SLOW_TESTS`, so a fast unit test runs the check over `examples/report-jobs/model/`.
- **G8 names the new lint** (my call): the same `disallowed-methods` list now catches the two clocks G8 is about.
- **Branch base** (the user's call): a worktree from main, rebased on 2026-12-15 onto main `7ebc311` once PR #64 had merged.

## Out of scope

- The `provenance` and `checks` fields that principle P7 promises (spec 7.1 marks them Proposed).
- Re-checking duplicate IDs, or any other structural rule, in mentalvm's `load`.
- Enforcing V16 (mentalvm's library builds for wasm32); blake3 was checked not to block it.
- Migrating old run files: they are refused, or removed by search when they are witnesses, never rewritten.
