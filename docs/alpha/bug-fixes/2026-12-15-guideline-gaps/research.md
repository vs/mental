# Guideline gaps: research

Date: 2026-12-15. Code read at main `25b267c`; docs read at PR #64's head (`docs/housekeeping`, `82beb57`), which rewrote the guidelines to say honestly what is and isn't enforced. Rechecked after the rebase onto main `7ebc311` (#64 merged): the code changed only in comments, and the guideline, Exceptions-table and spec text this change edits reads as described here, except that G4's edge table is now the "I/O edges" paragraph of `docs/guidelines/README.md`.

Four places where the code breaks its own guidelines or spec. Each section gives how it works today, what a fix must reach, and the options.

## 1. G4 and G12: clippy enforcement

**Today.** `Cargo.toml` `[workspace.lints.clippy]` sets `all`, `pedantic`, `unwrap_used`, `dbg_macro`, `todo`, `allow_attributes` and `allow_attributes_without_reason`; not `print_stdout`, `print_stderr` or `exit`. `clippy.toml` holds only `allow-unwrap-in-tests` and `allow-dbg-in-tests`. CONTRIBUTING.md's Exceptions table nevertheless lists 23 rows for `clippy::disallowed_methods`, `print_stdout`, `print_stderr` and `exit`, and no file carries an `#[expect]` for them. G4's edge-file list is in `docs/guidelines/README.md` ("I/O edges").

**Clippy semantics** (clippy 0.1.99, the pinned toolchain 1.99.1; probed in a scratch crate):

- `disallowed-methods` takes exact paths only: `std::fs::*` warns "does not refer to a reachable function", and a module is rejected. Each function is listed. Entries take `path`, `reason`, `replacement`, `allow-invalid`. An unresolved path is a warning that `-D warnings` does not turn into an error; a path whose crate isn't loaded in the linted crate is skipped silently (clippy `clippy_config/src/types.rs`, `create_disallowed_map`).
- It matches associated functions (`File::open`, `Command::new`), trait methods, imported names, function pointers and third-party paths (`tempfile::tempdir`). It skips desugared calls (`?`, `for`).
- `exit` skips every function named `main` (clippy `exit.rs`). `print_stdout` covers `print!`/`println!`, `print_stderr` covers `eprint!`/`eprintln!`; neither fires on `writeln!(stdout(), …)`, which only `disallowed_methods` on `std::io::stdout` catches. `print_stdout` is skipped in build scripts.
- `allow-print-in-tests = true` exists. Nothing similar exists for `disallowed_methods` ([rust-clippy#13790](https://github.com/rust-lang/rust-clippy/issues/13790), open).
- An inner `#![expect(lint, reason = …)]` at the top of a module file covers the whole file. An unfulfilled expectation fails under `-D warnings`, including when a file compiles differently under `cfg(test)` with `--all-targets`.
- The shell here sets `RUSTUP_TOOLCHAIN=1.100.1`, which overrides `rust-toolchain.toml`; the probe gave the same results on both.

**Spike.** With `print_stdout`, `print_stderr`, `exit` turned on, `allow-print-in-tests = true`, `disallowed-types` for `HashMap`/`HashSet`, and a `disallowed-methods` list over std::fs (functions, `File`, `OpenOptions`, the IO methods of `Path`), std::env's ambient reads and writes, `Command::new`, `stdin`/`stdout`/`stderr`, `thread::spawn`/`scope`/`sleep`/`Builder::new`, `SystemTime::now`, `Instant::now`, tempfile's constructors, ureq's `Agent` constructors and `ruff_db::system::OsSystem::new`, `cargo clippy --workspace --all-targets --no-deps` flagged these non-test files (then reverted):

| File | Flagged | In the Exceptions table |
|---|---|---|
| `mentalc/src/main.rs` | `current_dir`, `var_os`, `stdin`, `stdout`, `eprintln!` | yes, plus an `exit` row that nothing triggers: `exit` is not called |
| `mentalc/src/cli.rs` | nothing | yes, two rows (`disallowed_methods`, `print_stdout`), both stale: it writes to the `out` it is given |
| `mentalc/src/repo.rs`, `store.rs`, `cache.rs`, `ledger.rs` | fs | yes |
| `mentalc/src/backend/agent_cli.rs`, `api.rs`, `replay.rs` | process, tempfile, clock, sleep, ureq, fs | yes |
| `mentalc/src/source.rs` | fs | yes, in a row with `mentalc/build.rs`, which triggers nothing itself |
| `mentalvm/src/main.rs` | `current_dir`, `stdout`, `eprintln!` | yes |
| `mentalvm/src/cli.rs` | fs | yes |
| `mentaldbg/src/main.rs` | `current_dir`, `stdin`, `stdout`, `eprintln!` | yes |
| `mentaldbg/src/cli.rs` | fs, process, threads, clock | yes, plus a `print_stdout` row that nothing triggers |
| `mentaldbg/src/fixture.rs` | fs, tempfile | yes |
| `mentaldbg/src/session.rs` | `HashSet` (G6) | no: a real violation, section 2 |
| `extract/src/python/resolve/system.rs` | `OsSystem::new` | no, though the "I/O edges" paragraph names `extract/src/python/resolve/` as ty's read-only edge |

`mentaldbg/src/mcp.rs` calls `clap::Command::new`, not `std::process::Command::new`, and is not flagged. Test code: the builder check, with the final lists, counted 43 files under `tests/` and `tests.rs` (4 of them helper `mod.rs` files) flagged for `disallowed_methods` only (prints are allowed in tests by the switch); the full list is the spike's output.

**What the fix must reach.** `Cargo.toml`, `clippy.toml`, each flagged file (an inner `#![expect]`), CONTRIBUTING.md's Exceptions table (stale rows out, `extract/src/python/resolve/system.rs` in), G4's and G12's "Enforced by", G6's and G7's when their types are listed. No behavior changes.

## 2. G6: ordered collections

`git grep -nE 'HashMap|HashSet|hash_map|hash_set|DefaultHasher|RandomState' -- '*.rs'` finds one use outside `docs/research`: `mentaldbg/src/session.rs`, the import and `Rung::new`'s `completed` set, which only answers "seen before?" while walking holders backwards. Its iteration order never reaches output, so `BTreeSet` changes no behavior; `Instance::name` must be `Ord` (it is a `String` or `Id`). `disallowed-types` catches `use`, annotations and `HashMap::new()`, but not `hashbrown::HashMap` or `hash_map::Entry` unless each is listed, nor a `HashMap` returned from a dependency without the type being written.

## 3. G7: blake3 for stable hashes

**Today** (`mentalvm/src/run.rs`):

- `model_hash` writes, for each file of `FILES` in order, `1`, the text's length as u64 little-endian, then the text (`0` for a missing file), and formats 64-bit FNV-1a as `{:016x}`. It is stored as `model` in every run file.
- The witness file name ends `--{:016x}.json`, FNV-1a over the violation identity's compact JSON; slugs are cut to 255 bytes minus the suffix.
- `fnv1a` has two callers; `fnv1a_gives_the_published_answers` (`run/tests.rs`) pins FNV's test vectors.

**Reading a run file back.**

- `mentalvm run` and `replay` compare `model` with the current hash and, on a mismatch, print "the model changed since X was written: its hash was …, it is … now; the verdicts are on the current model" and go on; the exit code comes from the verdicts (`mentalvm/src/cli.rs`, `changed`). This is the product's Replay: "a stored schedule on a changed model, with a verdict per choice" (spec 12, glossary).
- `mentaldbg open` drops the file's `model` and records the current hash in the journal; later session commands fail with exit 2 and "open a run again" when the model changed since (`mentaldbg/src/cli.rs`, `read_run` and `current`).
- `RunFile` has no format version; `model` is any string.

**After the switch, unless the fix adds a check:** an old run file still parses; `replay` prints a misleading "model changed" note (only the hash function changed) and can exit 0; `mentaldbg open` takes it silently; old witnesses keep their FNV names, and search, which removes a witness only when its name equals the new name (`is_witness`), never cleans them up.

**Hashes in tests.** No tracked file under `examples/` holds a run file (`examples/report-jobs/.mental` is untracked and absent). mentaldbg computes hashes in `fixture.rs` rather than storing them. To regenerate with `cargo insta test -p mental-mentalvm --accept`:

- inline snapshots in `run/tests.rs`, `cli/tests.rs` and `tests/cli.rs`;
- `tests/corpus/bug/*/search.snap`, written by `tests/corpus.rs`.

Two plain literals follow the output: a witness path in `tests/corpus.rs`, and `hash.len() == 16` in `run/tests.rs`. Placeholder hashes in other tests, and the `run_file()` property generator, must become 64 lowercase hex digits once `model` is validated (builder check).

**blake3 in the workspace.** mentalc keeps the full 64 hex digits everywhere (`blake3::hash(..).to_hex()` in `cache.rs`, `Hasher::finalize().to_hex()` in `packs.rs`, `source.rs`, `stage4/task.rs`); `stage4/task.rs` already length-prefixes each part as `model_hash` does. blake3 and its dependencies are already in `Cargo.lock`, so mentalvm adds no new crate.

**A guideline in the way.** `docs/guidelines/mentalvm.md`'s dependency allowlist says "No `rand`, no hashing crate", and G15 holds each crate to its allowlist; G7 says every stored hash is blake3. The two contradict for mentalvm; G7 wins, and the allowlist gains blake3 with this reason. V16 asks that mentalvm's library build for wasm32 (not yet enforced); `cargo check --offline -p blake3 --target wasm32-unknown-unknown` on toolchain 1.99.1 finishes clean, so blake3 doesn't stand in its way.

**Docs that name FNV.** Spec 12's run-file paragraph and the shortcut comment in `run.rs`. The milestone 5 feature records name it too, but they are history and stay.

## 4. M6: duplicate IDs

**Today.** `jsonl::read` rejects a record that sorts before the one above it (`previous > record`), so equal neighbours pass. A unit test, `identical_lines_are_read_for_the_checker_to_report` (`model/src/jsonl/tests.rs`), keeps them on purpose for a checker, but no checker exists: `Code` has no `duplicate-id` (39 codes, `model/src/diagnostic.rs`), and the structural pass reports only `reference-missing` and `anchor-broken` (`extract/src/checks/structure.rs`).

**Where duplicates can be.**

- Every model record kind but `Diagnostic` leads its derived `Ord` with `id: Id`, so in a file that passes the sort check, records with one ID are adjacent. Within one file, a check of the line above against the current one would find them all.
- `Diagnostic` starts with `id: Option<Id>`, and many diagnostics legitimately share an ID or have none.
- Spec 7.2: "Every ID is unique across the model" — across files too, which a per-file read can't see. `entity.jsonl` alone concatenates entities, actors and components.
- Summary cases are nested in `Behavior.summary.cases` (a `Vec` in the answer's order) and nodes in `Behavior.nodes`, which `read` can't see either. Cases come from stage 4, classes (`step_class.jsonl`) from stage 6.
- Writers don't deduplicate: `jsonl::write` only sorts, and mentalc's `build` merges diagnostics from several stages and sorts them.

**How structural errors are reported.**

- Spec 8.2: `reference-missing` and `anchor-broken` are error diagnostics; the stage 3 files are still written, with the errors, and the build fails.
- Spec 7.2 has a precedent for an ID collision as a diagnostic, `levels-class-id-taken`.
- mentalvm's `load` refuses a model whose `diagnostics.jsonl` holds an error (`refuse_build_errors`), exit 2.
- A malformed file (bad JSON, not canonical, out of order) is refused by `load` as a `ReadError` with "run `mentalc build` to write the model again"; spec 12 lists what `load` refuses.

**Options.**

| Option | Catches | Costs |
|---|---|---|
| A. `ReadReason::DuplicateId` in `jsonl::read` | adjacent duplicates in one file, including hand edits | a new key trait for `T` with `Diagnostic` left out; misses cross-file duplicates, nested cases and nodes; rewrites the property tests whose generators can make colliding IDs; contradicts the test that leaves duplicates to a checker |
| B. A `duplicate-id` error diagnostic from mentalc's checks over the assembled model | every ID across all files, cases and nodes; the writer bug M6 names | one new `Code`, a check after stage 6; a hand-edited duplicate still loads in mentalvm |
| A and B | both | both costs, two places for one rule |

B matches how every other structural fault is reported (spec 8.2, 7.2's `levels-class-id-taken`) and is the only one that can see spec 7.2's whole rule.
