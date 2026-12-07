# The ty issue on relative imports: draft

**Draft, held for the owner's approval. Not filed, posted or commented anywhere.** A message to people outside the project waits for the owner (decision D11 and step 0f of [source.md](source.md)).

## For the owner

- **A duplicate exists:** [astral-sh/ty#839](https://github.com/astral-sh/ty/issues/839), open since 2025-07-17 with the label `imports`, "ty fails to lookup relative imports if the relative path from the nearest import root includes an invalid module name" (a `standard-tests` folder in langchain). A maintainer proposed there that `file_to_module` walk up the folders until one has no `__init__.py`, which would fix Mealie's case. Recommended: post the text below as a comment on #839, not as a new issue. Its new parts are the asymmetry with the fallback for absolute imports, a reproduction of four files, and the measured answers of ty 0.0.105, ty 1.2.0 and Pyright.
- **Related issues, not duplicates:** [#1529](https://github.com/astral-sh/ty/issues/1529), closed, a relative import in a file named `def.py`, where a maintainer links it to #839; [#2966](https://github.com/astral-sh/ty/issues/2966), open, where maintainers describe the fallback for absolute imports ("desperate module resolution") as "all ancestor directories that don't contain an `__init__.py`"; [#1734](https://github.com/astral-sh/ty/issues/1734), open, better diagnostics when a file gets no module name.
- **Versions:** ty 0.0.105 is the release built from the ruff commit `4228f4c2168d50dc60df1aec705a1438c75a4888` that `Cargo.toml` pins: the `ruff` submodule of ty's tag `0.0.105` is that commit (0.0.104 and 0.0.106 point elsewhere). The newest release, ty 1.2.0 of 2026-12-04, gives the same error. Pyright 1.1.407 resolves both imports. PyCharm was not run; its answer below is read from its source, in the [survey](../../../research/build-gaps-prior-art/report.md#1-files-that-are-no-module).
- **The plan's layout does not show it:** with `pkg/helper.py` and `pkg/scripts/run.py`, every folder is an identifier, so ty names `run.py` `pkg.scripts.run` as a namespace package, `from .. import helper` resolves, and ty prints "All checks passed!". The asymmetry needs a folder whose name is no identifier, as Mealie's `dev/code-generation`; the reproduction below has that form.
- **Paths in the output:** the scratch folder and the uv cache of the machine it ran on are shortened to `<repro>` and `<uv-cache>`; nothing else in the output is changed.

## Text to post

Title, if filed as a new issue: Relative imports fail under a folder that is no identifier, though absolute imports reach the same package

### Summary

In a package whose path from the first-party root holds a folder that is no Python identifier, such as `code-generation`, ty resolves an absolute import of the package from a script beside it, but not a relative import inside the package. The fallback for absolute imports ("desperate" search paths: the ancestor folders of the importing file that have no `__init__.py`) finds `utils` under `code-generation/`, while `file_to_module`, which a relative import needs to name the importing file, tries only the configured search paths and the nearest folder with a `pyproject.toml`. So `main.py` reaches `utils`, but `utils/__init__.py` cannot reach `.route`, and every name `utils` re-exports is `Unknown`.

Python runs it: `python main.py` in `code-generation/` puts that folder first on `sys.path`, `utils` is a package there, and `.route` is `utils.route`. A real case is [Mealie](https://github.com/mealie-recipes/mealie)'s `dev/code-generation/`, run as `uv run python dev/code-generation/main.py`: its `utils/__init__.py` and `utils/open_api_parser.py` hold 19 relative imports, such as `from .route import HTTPRequest`, all unresolved.

This looks like the same root cause as #839.

### Reproduction

```text
.
├── pyproject.toml
└── code-generation
    ├── main.py
    └── utils
        ├── __init__.py
        └── route.py
```

```sh
mkdir -p repro/code-generation/utils && cd repro
printf '[project]\nname = "repro"\nversion = "0.1.0"\nrequires-python = ">=3.12"\n' > pyproject.toml
printf 'from utils import log\n\nlog("hi")\n' > code-generation/main.py
printf 'from .route import log\n\n__all__ = ["log"]\n' > code-generation/utils/__init__.py
printf 'def log(message: str) -> None:\n    print(message)\n' > code-generation/utils/route.py
uvx ty@0.0.105 check
(cd code-generation && python3 main.py)   # prints: hi
```

`uvx ty@0.0.105 check` (ty 0.0.105, b9004d5f6 2026-11-17), exit 1:

```text
error[import-not-found]: Cannot resolve imported module `.route`
 --> code-generation/utils/__init__.py:1:7
  |
1 | from .route import log
  |       ^^^^^
info: Searched in the following paths during module resolution:
info:   1. <repro> (first-party code)
info:   2. vendored://stdlib (stdlib typeshed stubs vendored by ty)
info:   3. <uv-cache>/archive-v0/<hash>/lib/python3.14/site-packages (site-packages)
info: make sure your Python environment is properly configured: https://docs.astral.sh/ty/modules/#python-environment

Found 1 diagnostic
```

ty 1.2.0 (540d14e83 2026-12-04) gives the same error. `from utils import log` in `main.py` gets no diagnostic, so the absolute import finds `utils`; with `reveal_type(log)` in `main.py`, ty 0.0.105 reveals `Unknown`, since `log` comes through the unresolved `.route`. Renaming `code-generation` to `code_generation` makes both resolve: ty then reveals `def log(message: str) -> None`.

### Expected

Both imports resolve, or neither. The relative import is the one Python is sure of: whatever folder the script is started from, `.route` in `utils/__init__.py` is `route.py` beside it. One way, as suggested in #839: when no search path names the file, name it from the folders the absolute fallback already uses, the nearest ancestor without an `__init__.py`, so `utils/__init__.py` is `utils` under `code-generation/` and `.route` is `utils.route`.

### How other tools answer

- **Pyright** 1.1.407 reports 0 errors on the reproduction and reveals `(message: str) -> None` for `log` in `main.py`. It resolves a relative import from the importing file's folder, one folder up per leading dot, so the file needs no module name ([`_resolveRelativeImport`](https://github.com/microsoft/pyright/blob/2981f9f1ce41be5c15667da1f7a3cfda4f245089/packages/pyright-internal/src/analyzer/importResolver.ts#L2167)), and falls back for an absolute import to the importing file's folder and each folder above it ([`resolveImportInternal`](https://github.com/microsoft/pyright/blob/2981f9f1ce41be5c15667da1f7a3cfda4f245089/packages/pyright-internal/src/analyzer/importResolver.ts#L518)).
- **PyCharm** resolves a relative import in the importing file's folder too ([`resolveWithRelativeLevel`](https://github.com/JetBrains/intellij-community/blob/2f38595b1d1f40c92a281cfa8285ae1d88b5e4b0/python/python-psi-impl/src/com/jetbrains/python/psi/resolve/PyResolveImportUtil.kt#L253)), and tries an absolute import in a project file in the importing file's folder before the roots ([`ResolveImportUtil`](https://github.com/JetBrains/intellij-community/blob/2f38595b1d1f40c92a281cfa8285ae1d88b5e4b0/python/python-psi-impl/src/com/jetbrains/python/psi/resolve/ResolveImportUtil.java#L63)).

### Where in ty

At ruff `4228f4c2168d50dc60df1aec705a1438c75a4888`: [`file_to_module`](https://github.com/astral-sh/ruff/blob/4228f4c2168d50dc60df1aec705a1438c75a4888/crates/ty_module_resolver/src/resolve.rs#L394) keeps a search path only if [every part is an identifier](https://github.com/astral-sh/ruff/blob/4228f4c2168d50dc60df1aec705a1438c75a4888/crates/ty_module_resolver/src/path.rs#L169), then tries the [nearest folder with a `pyproject.toml` or `ty.toml`](https://github.com/astral-sh/ruff/blob/4228f4c2168d50dc60df1aec705a1438c75a4888/crates/ty_module_resolver/src/resolve.rs#L695); [`relative_module_name`](https://github.com/astral-sh/ruff/blob/4228f4c2168d50dc60df1aec705a1438c75a4888/crates/ty_module_resolver/src/module_name.rs#L549) needs that name and fails without it. The fallback for absolute imports is [the ancestor folders without an `__init__.py`](https://github.com/astral-sh/ruff/blob/4228f4c2168d50dc60df1aec705a1438c75a4888/crates/ty_module_resolver/src/resolve.rs#L626), which `file_to_module` does not try.
