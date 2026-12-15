# report-jobs

A small sample system that every example in the [specification](../../docs/specification.md) and its acceptance tests uses. It is about 190 lines of Python with four real bugs, listed in the [findings](../../docs/findings.md#s-the-hand-compiled-model-of-report-jobs).

| Part | File | What it does |
|---|---|---|
| Project | [`pyproject.toml`](pyproject.toml), [`uv.lock`](uv.lock), [`.python-version`](.python-version) | A standard uv project named `reports`: 11 dependencies, 41 locked packages, Python 3.12. |
| API | [`src/app/api.py`](src/app/api.py) | `POST /reports` checks the date range, stores a `PENDING` row and queues a Celery task. `GET /reports/{id}` returns the status. |
| Workers (two replicas) | [`src/app/tasks.py`](src/app/tasks.py) | `generate_report` claims the row, builds a CSV from `orders`, uploads it to S3 and marks the row `DONE`, with up to three retries. `requeue_stuck` runs every five minutes and re-queues rows stuck in `RUNNING`. |
| Operator tool | [`src/app/cli.py`](src/app/cli.py) | `reportctl retry` re-queues a `FAILED` report. |
| Data | [`src/app/models.py`](src/app/models.py), [`src/app/db.py`](src/app/db.py) | Tables `reports` (with the `status` column) and `orders`, and the session. |
| Deployment | [`src/docker-compose.yml`](src/docker-compose.yml) | `api`, `worker` ×2, `beat`, Redis and Postgres. `mentalc` does not read it. |
| Reference model | [`model/`](model/) | The records a build must produce after `uv sync` (counts below). Tests only read it. |
| Recorded answers | [`answers.jsonl`](answers.jsonl) | One stage 4 answer per line. With `mentalc build --llm replay=answers.jsonl`, a build needs no LLM. |
| MCP | [`.mcp.json`](.mcp.json) | Registers `mentaldbg mcp` for Claude Code opened in this folder. |

The reference model holds:

- the build unit, 40 pins and 140 sites;
- the facts: 6 entry points, 27 effects, 28 obligations, 6 flows, 2 tracked fields, 2 stored classes, 4 configuration reads, 2 settings, and no call between its own functions;
- the mechanical model: 12 entities (5 services and systems, 3 actors, 4 components), 2 stores, 16 ports, 4 wires, 2 state variables, 1 machine, 24 predicates, 6 behaviors with their summaries and 6 moves;
- 4 levels, 16 step classes and 18 terms;
- 322 anchors.

Build, search and debug it from this folder:

```sh
uv sync --locked                                                  # the environment in .venv
cargo run -p mental-mentalc -- build --llm replay=answers.jsonl   # writes .mental/
cargo run -p mental-mentalvm -- search                            # writes a witness per violation to .mental/runs/
cargo run -p mental-mentaldbg                                     # the terminal debugger
```

`mentalc build` warns `move-race` for the claim in `generate_report` and the overwrite in `requeue_stuck`. `mentalvm search` finds both among its illegal writes: `DONE -> RUNNING` (the duplicate claim) and `DONE -> PENDING` (the lost update).
