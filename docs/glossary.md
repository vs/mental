# Glossary

| Term | Meaning | Avoid |
|---|---|---|
| Model | A runnable description of a system: records compiled from its repository into `.mental/model/`. | |
| Record | One item of the model, one JSON line with a stable ID. | |
| Anchor | The link from a record to the code that justifies it: file, lines and quoted text. | |
| Entity | Anything with a boundary: a service, an outside system, an actor or a component. | |
| Port | A named point on an entity's boundary where one kind of interaction passes. | |
| Wire | A connection from a required port to a provided port. | |
| Store | Data that outlives one interaction, such as a database table. | |
| State variable | A stored field that the code tests and changes, such as a status. | |
| Machine | The legal changes of one state variable. | |
| Behavior | What a provided port does when a message arrives. | |
| Reference site | A place where the code names something. It is resolved, external or unresolved. | |
| Entry point | Where outside code calls the repository: a route, task, schedule or command. | |
| Effect | An action that reaches outside a function, such as a read, a write or a send. | |
| Obligation | A branch, loop, handler or exit that a summary must cover. | |
| Pack | A model of a library, which `mentalc` generates. | |
| Gap | Something unknown that could change the model. | |
| Diagnostic | One problem a build reports, with a stable code. The app's window calls it a problem. | |
| Task | One request from `mentalc` to an LLM. A Celery task is always called a Celery task. | |
| Backend | What answers tasks: Claude Code, your coding agent, the Anthropic API or a replay file. | |
| Reference model | The records an example must build to. Tests read it and never write it. | |
| Finding | Something reported as wrong. One found without a run is a prediction. | |
| Run | One execution of the model by `mentalvm`. | |
| Run file | A run stored as JSON in `.mental/runs/`. | |
| Trace | The ordered steps of a run. | |
| Activation | One execution of a behavior, started by one message. | |
| Choice | A point in a run where more than one thing could happen next. | |
| Schedule | The list of choices a run made; replaying it reproduces the run. | |
| Bounds | The limits of a search, always stated with its result. | |
| Violation | How a run ends badly, such as an illegal write or a deadlock. | |
| Witness | A run that ends in a violation, cut down until no single choice can be removed. | |
| Level | One way to read a run: outcome, goal, activation or move, and in `mentaldbg` also effect. | |
| Move | The actions that make one change to shared state, up to the write that stores it. | |
| Session | The debugging state a person and a coding agent share: the open run, the position in it, the level and the breakpoints. | |
| Workspace | In the app: a name and an ordered list of added folders. | |
| Repository | In the app: an added folder. It is Python if its root has `pyproject.toml`, Rust if it has `Cargo.toml`, both if it has both, and plain files otherwise. | |
| Library | A package a repository depends on, at the exact version installed for it. The language's standard library counts as one. | |
| Trusted | Said of a Rust repository in which the user has allowed the app to run Cargo and `rust-analyzer`. | |
| Language server | A program that answers questions about code, such as where a name is defined. The app runs `ty` for Python and `rust-analyzer` for Rust. | |
| Link | A dependency of one repository on another in the same workspace. A link of a Markdown page is something else: an address in its text, to follow by a click. | |
| Out of date | Said of a model whose inputs, such as a Python file or an installed package, aren't what they were when its build started. | |
| May be incomplete | Said of a model whose last build was canceled, failed or never ended, so that it can hold records of two builds. | |
| Command | In the app: one thing a window can do, with a title and, for some, a shortcut. The buttons, the palette and the menu bar all run the same commands. | |
| Palette | In the app: the list of the commands that can run now, opened with Show all commands. | |
| Place | A file in a repository or a library, with a line and column. Source tabs, jumps, usages, history, search results and problems all hold places. | |
