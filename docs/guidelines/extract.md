# `extract`: guidelines

The cross-cutting rules in [README.md](README.md) and [testing.md](testing.md) apply too.

## One job

`extract` turns build files and Python source files into facts, in `model` types: the build model (stage 1), then reference sites with their outcomes, the call graph, obligations, effects, flows, state variables and their write sites, and entry points through pack slots (stage 2); then, from those facts and sites alone, the mechanical model (stage 3): entities, stores, ports, state variables, machines, predicates, behaviors and moves, and the static checks that predict findings in it. It lists every reference site itself and asks a type checker, ty, what each one points to. It also generates packs from declarations and what the checker finds in the installed libraries.

**It never:** calls an LLM; names an abstraction; guesses dynamic behavior; touches the file system in its own code or runs a process; lets a ruff or ty type escape its API; names a library in Rust code; resolves a reference by rules of its own.

`mentalc` reads the repository at its I/O edge and hands `extract` the file contents as strings. ty is the one exception: it reads the roots and the environment from disk itself, read-only, inside `python/resolve/` ([X5](#x5-pure-stages-one-module-each)).

## Module layout

```text
extract/
  src/
    lib.rs          build_model, analyse (an Analysis opens a unit in ty once), mechanical, check, pack generation
    anchor.rs       byte ranges to lines
    build.rs        build files as strings -> the build model (build/{lock, pyproject, python}.rs)
    pack.rs         a declaration -> its rules; pack/generate.rs: + what the checker found -> a pack; pack/versions.rs
    python.rs       the per-language entry point
    python/
      parse.rs      ruff parse_unchecked -> parsed file + syntax diagnostics      (per file)
      sites.rs      parsed file -> reference sites                                 (per file)
      resolve.rs    sites + the unit's roots, version and environment -> outcomes, by ty   (the only cross-file stage)
      resolve/      system.rs (the System ty reads through), packages.rs (installed distributions)
      obligations.rs  flow.rs   one file -> obligations and flows                (per file)
      facts.rs      what the fact stages share: rules by symbol, selector values, one walk
      lookup.rs     the pack lookup across a unit (X9)
      gate.rs       sites + facts -> counting gaps by root cause, from what each entry point reaches
      calls.rs  config.rs  effects.rs  entries.rs  fields.rs  inserts.rs  settings.rs  stored.rs   sites + packs -> facts
    mechanical.rs   facts + sites -> stage 3 of every build unit at once
    mechanical/     entities.rs  machines.rs  behaviors.rs  moves.rs
    checks.rs       check(mechanical, facts, sites, files) -> diagnostics
    checks/         structure.rs (a broken model stops here)  atomicity.rs  composition.rs  machine.rs
  tests/            build, declarations, facts, java_reference, mechanical, packs, sites, setup;
                    fixtures/<category>/, data/{ok,err,decoy,editable}/, javac/
```

A second language is a sibling of `python/` that emits the same `model` facts. Stage 3 is the one language-neutral layer: `mechanical/` reads facts and sites only, with no ruff or ty type and nothing of Python's, so Java's facts feed the same code (`tests/mechanical.rs` derives both references' records from their facts).

## Dependency allowlist

| Kind | Crates |
|---|---|
| workspace | `model` |
| normal | `ruff_python_parser`, `ruff_python_ast`, `ruff_text_size`, ty's crates (`ty_project`, `ty_ide`, `ty_module_resolver`, `ty_python_core`, `ty_python_semantic`) and the ruff crates ty's API takes (`ruff_db`, `ruff_ranged_value`, `ruff_notebook`), all from one pinned commit of the ruff repository and bumped together; `serde` (pack rows); `toml` (`pyproject.toml`, `uv.lock`, pack files) |
| dev | `proptest`, `tempfile` |

The ruff crates set the minimum Rust version (1.98 at commit `4228f4c`, ty 0.0.105), so the workspace toolchain follows ruff's.

## Rules

### Parser and boundary

#### X1. ruff's parser and ty's crates, pinned to one commit

- **Rule:** parse with ruff's parser and resolve references with ty's crates, all from one pinned commit of the ruff repository. Do not use tree-sitter, stack-graphs, SCIP indexers or a language server, and do not write resolution rules of our own, except the pack lookup of [X9](#x9-extract-never-guesses).
- **Why:** a typed, CPython-shaped AST makes a missing case a compile error, and ty works on the same tree, in process, resolving most calls ([findings](../findings.md#r-research)). What these crates pull in (salsa, rayon, rand) is accepted in this crate only ([G16](README.md#g16-banned-weight)).
- **Enforced by:** the comment above the ruff and ty entries in the root `Cargo.toml`, which name one `rev`; reviewer.

#### X2. No ruff or ty type escapes

- **Rule:** public functions take strings and return `model` types or `extract`'s own; no ruff or ty type appears in a public signature, and no other crate depends on a ruff or ty crate.
- **Why:** ruff's AST changes shape within months, and the churn must stay inside one crate.
- **Enforced by:** `mentaldbg/tests/crate_graph.rs` (the crate graph); reviewer.

#### X3. Bump ruff on purpose

- **Rule:** a ruff bump is one change that touches only `extract`, the root `Cargo.toml` and `Cargo.lock`, with every test's expected output unchanged or each change reviewed.
- **Why:** the test suite is the safety net that makes an unstable dependency affordable.
- **Enforced by:** reviewer.

#### X4. Always parse_unchecked

- **Rule:** use `parse_unchecked_source` only; every syntax error becomes an anchored diagnostic, and extraction continues on the recovered tree.
- **Why:** one broken file must not hide the facts of the others; a missing input still fails the build.
- **Enforced by:** reviewer; the prefix property test of [X21](#x21-broken-input-never-panics).

### Pipeline

#### X5. Pure stages, one module each

- **Rule:** each stage in the layout is one module with a pure function and its own `tests.rs`; `extract` has no I/O edge of its own. The only reads are ty's, of the environment, read-only, inside `python/resolve/`; the repository's own files reach ty as the strings `mentalc` passed. ty gets them through a `System` of ours (`resolve/system.rs`) that wraps ruff's `OsSystem`: it serves the repository's files from those strings, passes other file reads through and answers "none" to environment variables, `which`, commands, the user configuration directory, the cache directory and writes. Every setting ty needs (roots, environment, Python version) is passed explicitly in ty's `Options`. Two variables bypass the wrapper because ty reads them from the process: `RAYON_NUM_THREADS` and `TY_CONSTRAINT_SET_ORDER`.
- **Why:** each stage can be tested on its own. ty's `OsSystem` reads `PYTHONPATH`, `VIRTUAL_ENV` and `CONDA_PREFIX`, finds and runs `uv`, and reads a user `ty.toml`; a package on `PYTHONPATH` changed where a call resolved even with the environment given explicitly, and behind the wrapper it changes nothing.
- **Enforced by:** `ambient_variables_change_no_outcome` in `extract/tests/sites.rs`, which resolves in a child process with `PYTHONPATH`, `VIRTUAL_ENV`, `CONDA_PREFIX` and `XDG_CONFIG_HOME` pointing at decoys, `TY_CONSTRAINT_SET_ORDER=reverse` and `RAYON_NUM_THREADS=1`, and requires the same outcomes; reviewer.

#### X6. Per-file stages see one file

- **Rule:** `parse`, `sites`, `obligations` and `flow` take one file; only `resolve` reads across files, and it is one type-checker database per build unit.
- **Why:** testable alone, cacheable per file later, and no silent fixpoint iteration.
- **Enforced by:** function signatures; reviewer.

#### X7. Lookups return outcomes, never Option

- **Rule:** every lookup returns an `Outcome`: `Resolved(Definition)`, `External(External)` or `Unresolved { reason }`, where `Reason` is a closed enum (`MissingModule`, `NoType`, `NotFound`, `Ambiguous`, `Dynamic`, `Unreachable`), and each `Unresolved` becomes a fact. The checker's `Unknown`, `Any` and `Never` are `Unresolved`.
- **Why:** what the extractor can't see is recorded, never dropped.
- **Enforced by:** the types; the conservation tests ([X8](#x8-conservation)); reviewer.

#### X8. Conservation

- **Rule:** every reference site in the AST appears in the output exactly once, resolved or not.
- **Why:** this makes "complete" checkable.
- **Enforced by:** `every_site_of_every_fixture_is_listed_once` and `every_site_of_report_jobs_is_listed_once` in `extract/tests/sites.rs`, an independent count against the emitted sites.

#### X9. Extract never guesses

- **Rule:** no heuristic edges, no name-similarity matching, no "most likely" type. A site's target is what the type checker answers; anything it does not answer is `unresolved`. One exception, the **pack lookup** (`python/lookup.rs`): where the checker has no type for a receiver, `extract` may go one step, from the name to the definition the checker finds for it, and take the type a pack rule gives that definition (the function a slot decorates, a parameter a slot binds, a name assigned from a call a rule describes, an attribute a rule describes), then ask the checker for the member on that type. Where the rule gives a **pack type**, one the pack defines because the library builds it at run time (a boto3 client), the member is matched against the pack's rules by name. One step only: no flow through calls, branches or reassignment, and a name with two definitions stays `unresolved`.
- **Why:** guesses belong to a later, LLM-checked stage and are marked there.
- **Enforced by:** the fact types in `model` have no `heuristic` field; the `resolve` and `shadowing` fixtures; reviewer.

### Packs and effects

#### X10. No library names in Rust

- **Rule:** framework and library knowledge lives only in pack data files; the code in `extract/src` names no library (a doc comment may use one as an example).
- **Why:** packs are declarative data, and a library written into Rust can't be updated by generating a pack.
- **Enforced by:** reviewer.

#### X11. One small, closed set of rule kinds

- **Rule:** a declaration names symbols as the type checker names them, by module and qualified name, and each row is one of the kinds `slot`, `effect`, `store`, `type`, `config`, `setting`. How a row points at an argument, a receiver or a parameter is a closed list of selectors. A member of a pack type is the one symbol not in the code. An unknown kind or selector is a load error.
- **Why:** a symbol in the checker's own form can be checked against the installed library; an access path would need value tracking of our own.
- **Enforced by:** parser unit tests; the symbol check of pack generation.

#### X12. Effect kinds are generic

- **Rule:** effect kinds are a closed enum in `model` (`read`, `write`, `flush`, `send`, `request`, `clock`, `random`), never library names. What an effect touches is in its `on`, not in its kind.
- **Why:** `mentalc` reasons about a database write, not about one library.
- **Enforced by:** serde rejects unknown values ([M9](model.md#m9-unknown-data-is-an-error)).

### Control flow

#### X13. Obligation kinds come from an exhaustive match

- **Rule:** `obligations` and `flow` classify every `Stmt` and `Expr` variant explicitly, with no wildcard arm.
- **Why:** a new ruff node kind must fail the build, not vanish.
- **Enforced by:** `#![deny(clippy::wildcard_enum_match_arm)]` at the top of `extract/src/lib.rs`.

#### X14. Exceptions only where the code or a pack says so

- **Rule:** a flow is a tree of steps (`Effect`, `Call`, `Return`, `Raise`, `Break`, `Continue`, `If`, `Assert`, `Loop`, `Try`, `Match`), nested as the code nests them. Exceptions enter it only through an explicit `raise`, a `try`'s handlers, and what a pack row says an effect raises (`raises`, `unique_raises`, `version_raises`); no exception edge is invented per call.
- **Why:** keeps flows small and still finds every handler the code wrote.
- **Enforced by:** the `control_flow` and `exceptions` fixtures; the flow tests in `python/flow/tests.rs`.

### Output

#### X15. Every fact carries an anchor

- **Rule:** every fact has a non-optional anchor: file and the lines it covers, and the quote at those lines is non-empty source text.
- **Why:** every claim in the model points back at the code.
- **Enforced by:** the non-optional field in `model`; `every_record_has_one_anchor` and `every_quote_stands_at_its_lines` in `model/tests/reference.rs`.

#### X16. Output is deterministic

- **Rule:** facts and sites are sorted by ID; extracting report-jobs twice, or with its files in reverse order, gives byte-identical output.
- **Why:** facts feed cache keys, so any jitter would cause spurious recompiles.
- **Enforced by:** `report_jobs_resolves_to_its_reference_twice_alike` and `the_order_of_files_changes_nothing` in `extract/tests/sites.rs` ([G6](README.md#g6-ordered-collections-only)).

#### X17. Out of scope for version one

- **Rule:** none of our own: no concrete syntax tree or trivia, no incremental reparsing, no language server, no query engine, no language-neutral abstraction layer below stage 3, no taint tracking. ty's query engine is used through its crates ([X1](#x1-ruffs-parser-and-tys-crates-pinned-to-one-commit)), never rebuilt or extended.
- **Why:** each is a project of its own.
- **Enforced by:** reviewer.

### Tests (beyond [testing.md](testing.md))

#### X18. Fixtures carry inline expectations

- **Rule:** one `.py` file per case, or a folder for a multi-file case; expectations are `# $ kind=slug@outcome` comments on the line a reference site starts. The harness in `extract/tests/sites.rs` finds the fixtures by walking `tests/fixtures/` and fails on any unmatched expectation or unexpected site.
- **Why:** expectations sit next to the code they describe.
- **Enforced by:** the harness; reviewer requires a fixture for each new fact kind.

#### X19. Fixtures by category

- **Rule:** micro fixtures live in `tests/fixtures/<category>/`, one concern each: `broken`, `calls`, `classes`, `collisions` ([M5](model.md#m5-names-say-what-never-when-or-where)), `control_flow`, `decorators`, `exceptions`, `imports`, `nested-tool`, `no_module`, `no-module`, `resolve` (with report-jobs and report-jobs-java), `scopes`, `shadowing`, `spans`, `writes`.
- **Why:** categories cover the ground a call-graph extractor gets wrong, and a new case has an obvious home.
- **Enforced by:** reviewer.

#### X20. Obligations render as text

- **Rule:** obligations and flows are tested as compact text, one per line (`condition m.f a @2`), not as JSON.
- **Why:** reads well in review.
- **Enforced by:** the `check` helpers in `python/obligations/tests.rs` and `python/flow/tests.rs`.

#### X21. Broken input never panics

- **Rule:** every prefix of every fixture file extracts without a panic and yields a diagnostic whenever the parser reports a syntax error; fixtures with broken Python (`broken/`) exist on purpose.
- **Why:** real repositories contain broken files.
- **Enforced by:** the property test `no_prefix_of_a_fixture_panics_and_each_syntax_error_is_reported` in `extract/src/python/tests.rs` ([T11](testing.md#t11-property-test-every-reader-of-outside-input)).

#### X22. report-jobs is the acceptance test

- **Rule:** report-jobs resolves to its hand-written reference: every site listed once with the outcome the reference gives, its facts as `model/tests/reference.rs` names them, and its stage 3 records derived from its facts (`extract/tests/mechanical.rs`, for report-jobs and report-jobs-java); `mentalc`'s r1 test builds it end to end ([C24](mentalc.md#c24-the-golden-report-jobs-build)).
- **Why:** one real project keeps every stage honest.
- **Enforced by:** those tests; the ones that need report-jobs' environment run under `RUN_SLOW_TESTS`.
