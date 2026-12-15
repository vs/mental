# Build log: Guideline gaps: G4, G6, G7, G12 and M6 enforced

Plan: plan.md · built native · 2026-12-15 to 2026-12-15

- 2026-12-15T09:17Z Task 1: Ruling 1 [build none]: cargo fmt runs under the active 1.100.1 toolchain — the pinned 1.99.1 has no rustfmt component installed, and installing it is a download on a metered line — a formatting difference between the two would show in CI
- 2026-12-15T09:23Z Task 2: Ruling 1 [build low]: clippy flags only source.rs until it carries its expect, because the build script fails first; the files were listed with a warnings-only run — clippy stops at the first crate with errors — none, the -D warnings run then passed
- 2026-12-15T09:23Z Task 2: Ruling 2 [build low]: helper modules mentaldbg/tests/{console,project}/mod.rs and mentalvm/tests/{models,project}/mod.rs were covered by an expect in each test crate root that includes them, plus mentalvm/tests/determinism.rs which the plan did not list — an inner expect covers the included modules, and determinism.rs includes the flagged helpers — one file more than the plan lists
- 2026-12-15T09:23Z Task 2: Ruling 3 [build none]: allow-print-in-tests sits with the other allow-*-in-tests keys rather than under its own comment — one group of test allowances reads plainest — none
- 2026-12-15T09:23Z Task 2: Delta: plan Task 2: "mentalvm/tests/{cli,corpus,debug_api,report_jobs}.rs" -> "mentalvm/tests/{cli,corpus,debug_api,determinism,report_jobs}.rs"
- 2026-12-15T09:30Z Task 3: Ruling 1 [build low]: the refusal tests passed before step 5 — from_json's model check landed with step 2's code, so step 4's red run covered only the removal test — a test that never failed proves less
- 2026-12-15T09:30Z Task 3: Ruling 2 [build none]: is_model_hash is re-exported at the mentalvm crate root, not reached as mentalvm::run — the run module is private and every run item is exported from lib.rs — none
- 2026-12-15T09:30Z Task 3: Ruling 3 [build low]: the mentaldbg cli test of a too-deep run saved with a 64-zero hash instead of an empty string — an empty hash now fails from_json before the depth limit the test pins — the test pins the wrong error if the order changes
- 2026-12-15T09:30Z Task 3: Delta: plan Task 3: "mentalvm::run::is_model_hash" -> "mentalvm::is_model_hash"
- 2026-12-15T09:30Z Task 3: Delta: spec Commit 3: G7, blake3 in mentalvm: "exported by mentalvm's `run` module" -> "exported at mentalvm's crate root with the other run-file items"
- 2026-12-15T09:42Z Task 4: Ruling 1 [build none]: step 1's diagnostic test failed on its assertion, not to compile — the test lists names as text, so the missing variant shows as a wrong list — none, it was red on the missing behavior
- 2026-12-15T09:42Z Task 4: Ruling 2 [build low]: duplicates::check reads nodes and summary cases only on behavior lines — move.jsonl's nodes are ID strings that name behavior nodes, so reading them as records would fail or count references — a later kind with node records would need adding to the check
- 2026-12-15T09:42Z Task 4: Ruling 3 [build none]: the_report_jobs_model_has_no_duplicate reads the model's .jsonl files sorted by name, not in STAGE order — with no duplicate the order changes nothing, and the stage lists stay private to build.rs — none
- 2026-12-15T09:42Z Task 4: Ruling 4 [build none]: commit subject is "fix(mentalc): Report two records with one ID" — the plan's subject is over the hook's 50 characters — none
- 2026-12-15T09:42Z Task 4: Ruling 5 [build none]: step 8's stop_checks.py tests run is left to section 5 step 1, which runs it over the whole branch — the workspace tests and mise run check passed here — none
- 2026-12-15T09:57Z Final: principles review of tree 7fa45ff — none — recorded
