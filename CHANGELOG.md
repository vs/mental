# Changelog

All notable changes, newest first. Versions follow semantic versioning.

## Unreleased

Nothing is released yet. This is what the first release holds.

### `model`

- The model's records and their canonical JSONL in format 7, which reads only what it writes: semantic IDs with their slugs, anchors, diagnostics with stable codes, the build model, the facts, the mechanical model with its names, summaries and terms, the wires and actors, and the levels and step classes.
- The reference models of `examples/report-jobs` and `examples/report-jobs-java`, which tests compare builds with.

### `extract`

- The build readers of `pyproject.toml`, `uv.lock`, `.python-version` and `pyvenv.cfg`, for one project or a uv workspace. A unit's pins are what `uv sync` installs for it.
- Reference sites from ruff's parser, each resolved with ty to `resolved`, `external` or `unresolved` with a reason.
- The facts: entry points, effects, obligations, flows, calls, configuration reads, settings, stored classes and tracked fields, each anchored.
- The mechanical model, from the facts alone: entities, stores, ports, state variables, predicates, behaviors, lifecycle machines and moves with their evidence and verdict.
- Packs generated from the declarations in `packs/python/`, each checked against the installed library.

### `mentalc`

- `mentalc build` compiles the project in the current directory to `.mental/` in six stages: the build model, the facts, the mechanical model, the LLM's names and summaries, link-load-close, and the levels. It prints its diagnostics as text or, with `--json`, as JSON lines, and exits 0, 1 or 2.
- The gate fails a build with a gap an entry point can reach (`pack-missing`, `site-unresolved`, `module-missing` and others), naming each fix, before the first LLM call.
- The static checks report `move-race`, `outcome-unhandled` and `state-stranded` as predictions.
- Stage 4 names records, summarizes behaviors, writes the vocabulary, names step classes, writes the level charters and groups modules into components. Each answer is checked and repaired up to 3 times. Answers are kept in `.mental/answers/` and `.mental/cache/`, and each call is logged in `.mental/calls.jsonl`.
- `--llm` picks the stage 4 backend: `agent-cli` (the default, the user's Claude Code), `agent` (the coding agent answers through `mentalc task next` and `mentalc task submit`), `api` (Anthropic Message Batches) or `replay=<file>`. `--offline` answers from the cache only.
- Packs are kept in the project store `.mental/packs/` and the user store `$MENTAL_HOME/packs/` (else `~/.mental/packs/`).

### `mentalvm`

- `mentalvm search` tries every ordering within stated bounds and reports each violation (a model gap, a deadlock, an illegal write, a zero-time cycle) with a minimized witness in `.mental/runs/`, or "none within these bounds". A hard cap it reaches is `bound exceeded`.
- `mentalvm replay <run file>` replays a run on the current model with a verdict per choice: `matched`, `infeasible` or `diverged`. With `--level`, it folds the trace to that level and applies the run check.
- `mentalvm run [<run file>]` prints one run's trace, each step tagged with its step class at each level.
- `mentalvm check` runs the map check over every sequential run.

### `mentaldbg`

- One debugging session per project, kept in the journal `.mental/session.jsonl`. The person at the terminal and the coding agent share it.
- Actions to open, make and save runs (`open`, `run`, `search`, `save`); to move forward and back by instance at a level (`next`, `step`, `finish`, their `back-` forms, `goto`, `level`, `where`); to walk the model (`cd`, `ls`, `show`); to set breakpoints (`break`, `breaks`, `delete`, `continue`, `back-continue`); to inspect state and fork the run (`state`, `choices`, `choose`, `flip`); and to keep notes and history (`note`, `notes`, `history`).
- `mentaldbg mcp` serves every action, plus `task_next` and `task_submit` for `mentalc build --llm agent`, to a coding agent over MCP.
- `mentaldbg` alone is the terminal debugger. It shows the agent's actions as they land.
