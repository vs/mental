# Guidelines

Rules that code, config and the [principles](alpha/principles.toml) cite by ID. IDs never change.

## Every crate

- **G1**: The crate graph is fixed; a new edge is a design decision.
- **G2**: Items are private unless another crate or a test needs them. No re-exports across crates.
- **G3**: Plain functions over typed data. No frameworks, and no trait with one implementation.
- **G4**: Only named edge files touch files, network, processes, environment, clock, threads or stdio. A new edge is an Exceptions row in CONTRIBUTING.md.
- **G5**: A problem in the input is a diagnostic, and the analysis goes on. `Result` is for the tool failing.
- **G6**: No `HashMap` or `HashSet`. Sort every list before output.
- **G7**: Stored, printed or compared hashes are blake3 over canonical bytes.
- **G8**: Time and randomness are parameters.
- **G12**: `main.rs` is thin. Exit 0 is success, 1 is problems found, 2 is the tool failed.
- **G15**: Each dependency is declared once, with its reason in the [dependency log](alpha/dependencies.md). A crate uses only the dependencies logged for it.
- **G16**: No `async fn` or async runtime, and no `salsa`, `comemo`, `rmcp`, `tree-sitter*`, `ruff_python_semantic`, `jsonschema`, `reqwest`, `mockall`, `expect-test`, `serde_yaml`, `rand` or `ahash`, except what the pinned ruff and ty crates, `proptest` and `biodivine-lib-bdd` pull in.
- **G17**: Keep functions short; split by job, not with a flag.

## model

- **M1**: IDs are built only by the parser.
- **M2**: Every ID and guard has one text form; other input is rejected, never normalized.
- **M3**: One function defines the slug alphabet.
- **M6**: Two records with one ID are an error, even when identical.
- **M7**: JSONL is canonical: one file per kind, sorted by ID, nothing else in it.
- **M9**: Unknown fields and kinds are errors.
- **M10**: The model has one format version. A mismatch means rebuild, never migrate.
- **M11**: An ID never depends on an anchor or a hash.
- **M20**: The public surface stays small.
- **M23**: The guard checker is tested against brute force.

## extract

- **X1**: Parse with ruff and resolve with ty, from one pinned commit.
- **X3**: A ruff bump is its own change, with every changed expected output reviewed.
- **X5**: Each stage is a pure function in its own module. The only I/O is ty's read-only view of the environment, in `python/resolve/`.
- **X7**: Every lookup returns resolved, external or unresolved with a reason.
- **X8**: Every reference site appears in the output exactly once.
- **X9**: Extract never guesses; what the type checker can't answer is unresolved. The one exception is the pack lookup: one step from a name to its definition, which takes the type a pack rule gives it.
- **X10**: No library names in Rust; what a library does lives in its pack.
- **X16**: Output doesn't depend on file order.
- **X17**: No incremental parsing, language server or query engine.

## mentalc

- **C4**: One pure core judges answers; backends only fetch them.
- **C9**: Checks are pure and run again on every cache hit.
- **C11**: At most 3 repairs per answer, then the build fails. Only a vocabulary's kept terms stand, with a warning, when the answers adding to them run out.
- **C13**: A paid answer is never lost or overwritten.

## mentalvm

- **V3**: The step function offers every legal choice; only search strategies prune.
- **V5**: Choices are named by semantic IDs, never by index.
- **V6**: Enabled choices are sorted and unique.
- **V14**: The minimizer deletes one choice at a time until none can go.
- **V15**: No partial-order reduction yet; one needs a test that it loses no bug.
- **V17**: Run files are JSON with no unknown fields.
- **V18**: No threads, random schedules or symmetry reduction yet.
- **V20**: A corpus holds buggy and correct models with their expected results.
- **V21**: A witness counts only if its replay ends in the same violation.
- **V22**: Every corpus witness survives write, read and replay.
- **V23**: Search is deterministic and agrees with a naive enumerator.

## Tests

- **T18**: The same input gives byte-identical output, and a test checks it.
- **T19**: No test takes over 1 s. A slower one has an Exceptions row in CONTRIBUTING.md, and a heavy one runs only under `RUN_SLOW_TESTS`.
