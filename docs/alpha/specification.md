# Mental: specification

## Value proposition

Mental compiles a repository into a model of the system that you can run: play a scenario and get a trace, zoom in and out between levels, search for races, and change something to see what changes. A coding agent shares the same view.

## Target users

Software developers first: people who change concurrent or distributed systems and need a runnable picture of them, and the coding agents working beside them. Later, managers and other roles who need the big picture of what the systems do, with the option to go down into technical detail.

## Requirements

| ID | Requirement | Acceptance check |
|---|---|---|
| R1 | mentalc reads a standard Python project's dependency files into a build model, parses every file and gives every reference site an outcome from a type checker, with no LLM. | Given examples/report-jobs with no environment, when mentalc build runs, then it writes one build unit with a pin for each package in uv.lock other than the project itself and reports the missing environment with its fix, uv sync; given the environment, then every site has the outcome the reference model gives it and the write receivers resolve to Report; and given a copy with one package removed from the environment, then the build fails and names the fix. |
| R3 | mentalc extracts facts with packs and static tools only. | Given report-jobs, when extraction runs, then the facts list 6 entry points (2 routes, 2 tasks, 1 schedule, 1 command) and 2 state variables, list every branch as an obligation, and report WEBHOOK_URL as an optional configuration read, with no LLM call. |
| R4 | The mechanical model predicts findings with no LLM and no interpreter. | Given report-jobs, when the mechanical model and its static checks are built, then the four known findings are predicted. |
| R5 | An LLM names and summarizes every port, and every answer is checked before it counts. | Given report-jobs and recorded answers, when mentalc build runs with the replay backend, then every port has a named summary that passes coverage, guard algebra and summary agreement; and given the k-th call fails, for every k, then the build either succeeds after a repair or exits with a clear error and writes no partial model. |
| R6 | mentalvm runs the model and searches all orderings within stated bounds. | Given the report-jobs model, when search runs, then it confirms the duplicate claim with a replayable witness; and given the claim fixed in the code, then a rebuild and a fresh search within the same bounds report no violation. |
| R7 | A run can be read at several levels. | Given the duplicate-claim witness, when levels are built, then the race shows at the goal level as delivered twice and its cause at the move level, and the pair check passes. |
| R8 | A person and an agent debug one run together. | Given the witness, when a person steps it in the terminal debugger and an agent through the MCP tools, then both see the same step at each point. |
| R9 | Everything runs locally with the user's own coding agent as the LLM, and output is deterministic. | Given report-jobs, when mentalc build runs twice with the agent backend and no API key, then both runs succeed and write byte-identical model files; and given the api backend with no key, then it fails with an error naming the variable. |

## Not settled yet

These parts of the specification stay open until you settle them. Until then their principles are off.

- UI: `/alpha:update UI`
- Accessibility: `/alpha:update accessibility`
- Performance: `/alpha:update performance`
- Auth: `/alpha:update auth`

## Responsibilities

| Component | Responsibility | Calls |
|---|---|---|
| model | Owns the record format: IDs, records, guards, the canonical JSONL text, the well-formedness checks and the diagnostic type that every other crate reads and writes. | - |
| extract | Turns build files and Python source into the build model and facts (sites and outcomes from ty, call graph, obligations, effects, state variables, entry points), with no I/O of its own (ty reads the roots and the environment) and no LLM. | model |
| mentalc | Owns the build: reads the repository at its one I/O edge, runs the six stages, asks LLM backends for judgment, checks every answer and writes .mental/ with its cache and ledger. | model, extract |
| mentaldbg | Shows a model: its core turns the files of .mental/ and the anchored source into a snapshot, natively and as WebAssembly, with no I/O; its serve command hands a project's files to the viewer on localhost. | model |
| viewer | Draws a snapshot in the browser: runs the core in a worker, indexes the snapshot, places it with a stage provider, draws it in a skin and shows the tree, details and code beside the picture. | mentaldbg |

## Contracts

Interfaces between components are defined once, as other, in `model/src/id.rs`, `model/src/record.rs`, `model/src/record/**`, `model/src/anchor.rs`, `model/src/guard.rs`, `model/src/diagnostic.rs`, `model/src/jsonl.rs`, `mentaldbg/src/snapshot.rs`, `viewer/src/contract/**`. Changes there are reviewed as risky.

## Errors

Every error a user sees says what went wrong and how to fix it.

| Component | Format | Meaning |
|---|---|---|
| model | exceptions | Typed exceptions whose message says how to fix the problem. |
| extract | exceptions | Typed exceptions whose message says how to fix the problem. |
| mentalc | message-and-exit-code | A message on stderr and a non-zero exit code. |
| mentaldbg | message-and-exit-code | A message on stderr and a non-zero exit code. |
| viewer | user-message | A message next to the problem, saying how to fix it. |

Categories:

- validation
- not-found
- unavailable
- check-failed
- internal

## Auth

Not settled yet: `/alpha:update auth` settles it.
