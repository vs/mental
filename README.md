# Mental

![Mental](docs/images/logo-small.svg#gh-light-mode-only)
![Mental](docs/images/logo-small-dark.svg#gh-dark-mode-only)

Mental compiles a repository into a model of the system that you can run. You play a scenario and get a trace, zoom in and out between levels, search for races, and change something to see what changes. A coding agent shares the same view.

**Status:** version one (all seven milestones) is built for Python projects that use uv. Nothing is released yet, and the graphical viewer comes later.

```text
repository + packs ─► mentalc ─► model ─► mentalvm ─► runs and traces ─► mentaldbg ─► you and your coding agent
```

## The three tools

| Tool | Job | Reads | Writes |
|---|---|---|---|
| `mentalc` | the compiler | a repository, packs for its libraries, answers from an LLM | the model and its diagnostics in `.mental/` |
| `mentalvm` | the interpreter | a model, run files | run files and traces, with a witness for each race or illegal write it finds |
| `mentaldbg` | the debugger | a model and its runs | one shared session for the terminal and the coding agent (over MCP) |

`mentalc build --llm` picks who answers the compiler's questions: your Claude Code (the default), your coding agent through `mentalc task`, the Anthropic API, or a file of recorded answers. Every answer is checked against the code before it enters the model.

The products built on these tools make up the Mental family (Mental for Claude Code, Mental for Codex, Mental Desktop), published under the name `mentalvm`.

## Quick start

From the repository root, with Rust, [uv](https://docs.astral.sh/uv/) and [mise](https://mise.jdx.dev/) installed:

```sh
cargo fetch --target host-tuple   # set up
cargo test                        # test every crate
mise run check                    # every check CI runs

cd examples/report-jobs
uv sync --locked
cargo run -p mental-mentalc -- build --llm replay=answers.jsonl   # compile the model
cargo run -p mental-mentalvm -- search                            # find the races
cargo run -p mental-mentaldbg                                     # debug a run
```

The desktop app in `app/` is being built; it needs Node and [pnpm](https://pnpm.io/):

```sh
cd app
pnpm install      # set up
pnpm vitest run   # test
pnpm start        # build the app and open its window
pnpm package      # make dist/Mental.app, which runs without the checkout
```

`pnpm package` needs macOS with Apple silicon, and Rust to build `mentalc`; the first time takes some minutes. The app is signed for the machine that made it, and isn't notarized; it holds the licenses of what is in it, except those of the crates inside the `ty` it downloads, and no path of the machine. It keeps its workspaces where `pnpm start` does, so only one of the two runs at a time: the second start shows the window of the first.

On macOS, a first `pnpm install` gives this checkout's copy of Electron the app's name and icon. A checkout that was installed before the app had them, or whose `docs/images/icon.svg` changed, needs `pnpm run postinstall` once in `app/`: pnpm skips that step when nothing else is new.

On [report-jobs](examples/report-jobs/), `mentalvm search` finds the duplicate claim (`DONE -> RUNNING`) and the lost update (`DONE -> PENDING`), among other illegal writes, and writes a witness for each to `.mental/runs/`. `mentalvm replay <run file> --level goal` shows a witness as the client's requests. `mentalvm run` prints one run's trace, and `mentalvm check` checks the levels against every sequential run.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before your first commit.

## Documentation

| Document | What it is |
|---|---|
| [Specification](docs/alpha/specification.md) | What the product must do |
| [Glossary](docs/glossary.md) | Every term in one line |
| [Guidelines](docs/guidelines.md) | The implementation rules, one line each |
| [Contributing](CONTRIBUTING.md) | How the project is built, checked and released |
| [Changelog](CHANGELOG.md) | What has changed |
| [Principles](docs/alpha/principles.toml) and [dependencies](docs/alpha/dependencies.md) | The project's principles, and why each dependency is there |
| [`examples/report-jobs`](examples/report-jobs/) | The sample system in every example, with its reference model |
| [`examples/report-jobs-java`](examples/report-jobs-java/) | The same system in Java, with its own reference model |
