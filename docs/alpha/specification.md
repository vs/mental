# Mental: specification

## Value proposition

Mental compiles a repository into a model of the system that you can run: play a scenario and get a trace, zoom in and out between levels, search for races, and change something to see what changes. A coding agent shares the same view.

## Target users

Software developers first: people who change concurrent or distributed systems and need a runnable picture of them, and the coding agents working beside them. Later, managers and other roles who need the big picture of what the systems do, with the option to go down into technical detail.

## Requirements

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| R1 (site-outcomes) | mentalc reads a standard Python project's dependency files into a build model, parses every file and gives every reference site an outcome from a type checker, with no LLM. | Given examples/report-jobs with no environment, when mentalc build runs, then it writes one build unit with a pin for each package in uv.lock other than the project itself and reports the missing environment with its fix, uv sync; given the environment, then every site has the outcome the reference model gives it and the write receivers resolve to Report; and given a copy with one package removed from the environment, then the build fails and names the fix. | `mentalc/tests/cli.rs`, `mentalc/tests/report_jobs.rs` |
| R3 (fact-extraction) | mentalc extracts facts with packs and static tools only. | Given report-jobs, when extraction runs, then the facts list 6 entry points (2 routes, 2 tasks, 1 schedule, 1 command) and 2 state variables, list every branch as an obligation, and report WEBHOOK_URL as an optional configuration read, with no LLM call. | `extract/tests/sites.rs`, `model/tests/reference.rs` |
| R4 (predicted-findings) | The mechanical model predicts findings with no LLM and no interpreter. | Given report-jobs, when the mechanical model and its static checks are built, then the four known findings are predicted. | `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs` |
| R5 (checked-answers) | An LLM names and summarizes every port, and every answer is checked before it counts. | Given report-jobs and recorded answers, when mentalc build runs with the replay backend, then every port has a named summary that passes coverage, guard algebra and summary agreement; and given the k-th call fails, for every k, then the build either succeeds after a repair or exits with a clear error and writes no partial model. | `mentalc/tests/report_jobs.rs`, `mentalc/tests/stage4.rs` |
| R6 (bounded-search) | mentalvm runs the model and searches all orderings within stated bounds. | Given the report-jobs model, when search runs, then it finds the duplicate claim and the lost update, each with a replayable witness; given the claim fixed in the code, then a rebuild and a fresh search within the same bounds report only the lost update; and given both fixed, they report no violation (owner's call, 2026-12-10). | `mentalvm/tests/report_jobs.rs` |
| R7 (run-levels) | A run can be read at several levels. | Given report-jobs built and searched, when levels are built, then the map check passes; and when the duplicate-claim witness is replayed at the goal level, then it shows the client's request delivered twice and fails the run check (at the outcome level, the highest that breaks), with its cause at the move level (approved by the user on 2026-12-12). | `mentalvm/tests/report_jobs.rs`, `mentalc/tests/report_jobs.rs` |
| R8 (shared-debugging) | A person and an agent debug one run together. | Given the witness, when a person steps it in the terminal debugger and an agent through the MCP tools, then both see the same step at each point. | `mentaldbg/tests/r8.rs` |
| R9 (local-deterministic-builds) | Everything runs locally with the user's own coding agent as the LLM, and output is deterministic. | Given report-jobs, when mentalc build runs twice with the agent-cli backend and no API key, then both runs succeed and write byte-identical model files; given agent-cli with claude not on the PATH, then it fails with an error naming the fix; and given the api backend with no key, then it fails with an error naming the variable. | `mentalc/tests/cli.rs`, `mentalc/tests/report_jobs.rs` |

## Not settled yet

These parts of the specification stay open until you settle them. Until then their principles are off.

- Performance: `/alpha:update performance`
- Auth: `/alpha:update auth`

## Responsibilities

| Component | Responsibility | Calls |
|---|---|---|
| model | Owns the record format: IDs, records, guards, the canonical JSONL text, the well-formedness checks and the diagnostic type that every other crate reads and writes. | - |
| extract | Turns build files and Python source into the build model and facts (sites and outcomes from ty, call graph, obligations, effects, state variables, entry points), with no I/O of its own (ty reads the roots and the environment) and no LLM. | model |
| mentalc | Owns the build: reads the repository at its one I/O edge, runs the six stages, asks LLM backends for judgment, checks every answer and writes .mental/ with its cache and ledger. | model, extract |
| mentalvm | Runs the built model: loads .mental/model/ once at its boundary, steps it with a pure step function, and runs it concretely, searches every ordering within stated bounds, replays a stored run and minimizes a witness; reads only files in the model format and writes only .mental/runs/. | model |
| mentaldbg | Steps a run for a person in the terminal and an agent through MCP, on one journaled session per project: reads .mental/ and writes only .mental/session.jsonl, .mental/session.lock and the run files save names. | model, mentalvm |

## Contracts

Interfaces between components are defined once, as other, in `model/src/id.rs`, `model/src/record.rs`, `model/src/record/**`, `model/src/anchor.rs`, `model/src/guard.rs`, `model/src/diagnostic.rs`, `model/src/jsonl.rs`. Changes there are reviewed as risky.

## Errors

Every error a user sees says what went wrong and how to fix it.

| Component | Format | Meaning |
|---|---|---|
| model | exceptions | Typed exceptions whose message says how to fix the problem. |
| extract | exceptions | Typed exceptions whose message says how to fix the problem. |
| mentalc | message-and-exit-code | A message on stderr and a non-zero exit code. |
| mentalvm | message-and-exit-code | A message on stderr and a non-zero exit code. |
| mentaldbg | message-and-exit-code | A message on stderr and a non-zero exit code. |

Categories:

- validation
- not-found
- unavailable
- check-failed
- internal

## Auth

Not settled yet: `/alpha:update auth` settles it.
