# Changelog

All notable changes, newest first. Versions follow semantic versioning.

## Unreleased

- `model`: semantic IDs and slugs, anchors, diagnostics with their codes, and canonical JSONL that reads only what it writes.
- `model`: the `build_unit` and `pin` records, and the hand-written reference of report-jobs' build unit and 40 pins.
- `extract`: the build readers of `pyproject.toml`, `uv.lock`, `.python-version` and `pyvenv.cfg`, with the gaps `project-invalid`, `lock-invalid` and `lock-ambiguous`, and the pin origin `url`.
- `mentalc build`: writes the build model of the project in the current directory to `.mental/`, prints its diagnostics as text or, with `--json`, as JSON lines, and exits 0, 1 or 2.
- `mentalc build`: when the build model has no error, resolves every reference site of the project's Python files with ty and writes `site.jsonl`, their anchors and diagnostics, and `resolution.json`; its last line gives the totals.
- `model`: the `site` record, and the hand-written reference of report-jobs' 133 reference sites.
- `extract`: `extract_sites` parses each Python file with ruff's parser, lists its imports, decorators, callees, base classes, write receivers, handler types and escapes, and resolves each with ty to `resolved`, `external` or `unresolved` with a reason, with an ID and an anchor each; a file that does not parse gives a `syntax-error` per error, and an import of a module that is nowhere a `module-missing`.
- `model`: the outcome and checker of each site, and report-jobs' 140 sites with their outcomes.
- `mentalc build`: reads a uv workspace as uv does: at the root, one build unit per member (and the root, when it is a project), each with the pins its own dependencies reach in the shared lock; in a member, that member, with the root's lock, Python version and environment. A unit's pins are now what its dependencies reach, and a lock that does not lock the project is `lock-invalid`.
- `extract`: a target in a stub file, such as one of `types-redis` or `redis-stubs`, belongs to the pin that installs the module it describes, `redis`, when one does; a compiled module counts.
- `extract`: a name or attribute with no declaration handed to an outside call is no escape when ty types it with a type that cannot be called, as `logging.getLogger(__name__)` hands over a `str`.
- `mentalc build`: a missing module whose import a handler of `ImportError` or `ModuleNotFoundError` guards is the warning `module-optional`, not the error `module-missing`, so the build goes on.
- `extract`: `self` and `cls` in a method resolve to the method's class, at write receivers and calls of `cls`; they were `not_found`.
- `mentalc build`: checks the declaration of each package the sites reach against the installed code with ty: a symbol the installed version does not define where the declaration says is the error `declaration-symbol-missing`, and a pinned version outside the declaration's range the error `declaration-version`; each names the symbol or range and the version. The declarations of `packs/python/` are compiled into `mentalc`; the standard library's `Random.random` is declared where typeshed defines it, `_random`.
- `mentalc build`: keeps each pack it generates in the project store, `.mental/packs/`, and the user store, `$MENTAL_HOME/packs/` or `~/.mental/packs/`, and reads it back from there instead of generating it again; a stored pack that does not read is the error `pack-invalid`. The model lists each pack it used, with its digest, in `model/pack.jsonl`. A pack's generator hash now covers the source `mentalc` was built from, not only its version.
- `mentalc build`: writes the first facts and the obligations to the model, now format 2: entry points (`entry.jsonl`: routes, tasks, schedules and commands, through the slot rules of packs), calls between the repository's functions (`call.jsonl`), configuration reads (`config.jsonl`) and library settings (`setting.jsonl`), each with its anchor; a configuration read with a default everywhere is the warning `config-optional`. A pack now closes a write that ty cannot type, such as `celery.conf.task_acks_late = True`, by what the receiver is defined as. Each build unit is opened in ty once.
- `extract`: `generate_packs` checks declarations into packs, each with its generator hash; a held file no longer on disk is checked as `mentalc` read it, so the error for a file ty cannot find is gone.
