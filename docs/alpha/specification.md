# Mental: specification

## Value proposition

Mental compiles a repository into a model of the system that you can run: play a scenario and get a trace, zoom in and out between levels, search for races, and change something to see what changes. A coding agent shares the same view.

## Target users

Software developers first: people who change concurrent or distributed systems and need a runnable picture of them, and the coding agents working beside them. Later, managers and other roles who need the big picture of what the systems do, with the option to go down into technical detail.

## Requirements

| ID | Requirement | Acceptance check | Test |
|---|---|---|---|
| R4 (predicted-findings) | Mental compiles a Python repository into a runnable model and predicts its concurrency bugs, without running the code. Its facts and predictions never depend on an LLM; the first build needs one for names and summaries (R5, checked-answers), and fails with a clear error without it. | Given report-jobs, when it is built, then the model matches the reference and its four known bugs are predicted; given a missing dependency, then the build fails and names the fix. | `extract/tests/sites.rs`, `mentalc/tests/report_jobs.rs` |
| R5 (checked-answers) | An LLM only names and summarizes, and every answer is checked against the code. | Given a wrong or failed answer, when the build runs, then it is repaired or the build fails with a clear error and writes no partial model. | `mentalc/tests/stage4.rs`, `mentalc/tests/report_jobs.rs` |
| R6 (bounded-search) | Mental searches the orderings of concurrent steps within stated bounds and gives a replayable witness for each bug. | Given report-jobs, when search runs, then it finds the duplicate claim and the lost update; given both fixed, then it finds neither. | `mentalvm/tests/report_jobs.rs` |
| R7 (run-levels) | A run can be read at several levels, from the user's goal down to single steps. | Given the duplicate-claim witness, when it is replayed at the goal level, then it shows the request delivered twice. | `mentalvm/tests/report_jobs.rs`, `mentalc/tests/report_jobs.rs` |
| R8 (shared-debugging) | A person and a coding agent debug one run together. | Given a witness, when either one steps it, then both see the same step. | `mentaldbg/tests/r8.rs` |
| R9 (local-deterministic-builds) | Everything runs locally with the user's own coding agent, and the same input gives the same model. | Given report-jobs, when it is built twice, then the model files are byte-identical; given no agent or API key, then the error names the fix. | `mentalc/tests/cli.rs`, `mentalc/tests/report_jobs.rs` |
| R10 (source-navigation) | A developer adds repositories to a workspace and follows declarations and usages across them and into their libraries, without running their code or writing to them. | Given a repository that uses another one of the workspace, when the user jumps from a use and goes back, then the other repository's own file opens at the declaration, and back returns to the use. | `app/tests/electron.test.ts` |

## Not settled yet

These parts of the specification stay open until you settle them. Until then their principles are off.

- Data: `/alpha:update data`
- Accessibility: `/alpha:update accessibility`
- Performance: `/alpha:update performance`
- Auth: `/alpha:update auth`

## Responsibilities

| Component | Responsibility | Calls |
|---|---|---|
| model | Owns the record format that every other crate reads and writes. | - |
| extract | Turns build files and source into facts, with no LLM and no writes. | model |
| mentalc | The compiler: runs the build, asks the LLM, checks its answers and writes the model. | model, extract |
| mentalvm | The interpreter: runs, searches and replays a model. | model |
| mentaldbg | The debugger: one session shared by the terminal and the coding agent. | model, mentalvm, mentalc |
| app | The desktop app: adds repositories to a workspace, navigates their source and runs mentalc on them. | mentalc |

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
| app | user-message | A message next to the problem, saying how to fix it. |

Categories:

- validation
- not-found
- unavailable
- check-failed
- internal

## Auth

Not settled yet: `/alpha:update auth` settles it.

## UI

### Visual system

| Component | Library | Tokens | Icons | Typography | Theming |
|---|---|---|---|---|---|
| app | none | `app/ui/theme.css` | Lucide | The system font for the interface, the system's monospace font for code | light-dark |

Build the UI from these; no ad-hoc colors, spacing or fonts outside the tokens.

The tokens carry the [design language](design-language.md): its colors, typography and shape, and nothing it doesn't declare.

### Visual regression

- app: none

### Accessibility

Not settled yet: `/alpha:update accessibility` settles it.
