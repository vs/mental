# Milestone 4, the LLM: plan

Status: approved by the user on 2026-12-09, built by autopilot, in a worktree
Spec: specification.md · Research: research.md

Goal: `mentalc build` runs stage 4 on report-jobs. The LLM writes the vocabulary, the names and six summaries, every answer is checked against the mechanical records, and no LLM is needed in CI.

Approach: first the stage 3 and model groundwork: the `raises` and `turns` predicates, `Guard`, the record fields. Then the pure core in `mentalc/src/stage4/`: reach conditions, checks, tasks and prompts, the state machine. Then the edges: the cache and ledger, the round driver with `replay`, and the three live backends. The hand-written reference and answers make the acceptance test.

Dependencies:

- Tasks 2, 3 and 4 are independent.
- Task 5 needs 2 to 4. Task 6 needs 4 and 5. Task 7 needs 4. Task 8 needs 5 to 7. Task 9 needs 7.
- Task 10 needs 8 and 9. Task 11 needs 9 and 10. Tasks 12 to 15 each need 11. Task 16 needs 13.
- Task 1 stands alone.

## Global constraints

- Exit codes: 0 success, 1 error diagnostics, 2 tool failure (`main.rs` maps `Err` to 2). On exit 2 no model file is written.
- Environment variables are read only in `main.rs`. `PATH` and `ANTHROPIC_API_KEY` are read there and passed in through `Env`, as `MENTAL_HOME` and `HOME` already are.
- `FORMAT_VERSION` is 4.
- Repairs: 3 per unit. After that the unit gets `summary-unchecked`, `name-unchecked` or `term-unchecked`, quoting the last failure.
- The models are fixed in code:
  - names and the vocabulary: `claude-haiku-5-5` at effort `low`;
  - summaries and their repairs: `claude-sonnet-5-5` at effort `medium`.
  - No `mentalc.toml`, and no `temperature` or `top_p`.
- Answer schemas come from `schemars`: draft-07, every field required, no integer fields, `additionalProperties: false`, no numeric or length keywords.
- An LLM-written record points to its answer by `call`: the blake3 hash of the answer's canonical JSON. A pointer never holds a time.
- Answers are hashed and stored in canonical form: serde_json's sorted keys, no whitespace. The bytes `claude` or the API happened to send are never hashed.
- `agent-cli` runs one fresh process per call, in a fresh empty temp directory outside the repository, with a 10-minute limit. Its flags are those of 9.3 plus `--model <id>`. Calls in a round run one at a time; the code carries a `shortcut:` note.
- `api`:
  - `ureq` with a 10 s connect timeout and a 10 min total timeout;
  - `anthropic-version: 2026-10-21`;
  - retries only 408, 409, 429, 5xx and 529, and transport errors, per `x-should-retry` and `retry-after`, at most 2 times;
  - polls a batch every 60 s.
- New dependencies are `biodivine-lib-bdd` 0.6.3, `schemars` and `ureq`, each pinned in `[workspace.dependencies]` with its reason in `docs/alpha/dependencies.md`. Banned: tokio, reqwest, jsonschema, mockall, assert_cmd, wiremock.
- I/O lives only in the edges CONTRIBUTING.md's Exceptions names:
  - already there: `cache.rs`, `ledger.rs`, `backend/api.rs`;
  - added in their tasks: `backend/agent_cli.rs` and `backend/replay.rs`.
- Every test name carries its requirement when it proves one (`r5_`, `r9_`, `r1_`, `r4_`). CI needs 100% diff coverage.

## Review Focus

1. **An answer that differs only in whitespace or key order.** `claude` and the API format JSON differently from run to run. A user expects the same answer to give the same `call`, the same cache entry and byte-identical model files. Test: Task 9, `answers_differing_only_in_whitespace_and_key_order_hash_the_same`.
2. **A guard the LLM writes non-canonically,** such as `a&b` or `(a)`. The user expects one repair whose message gives the canonical text, then success, not three blind repairs. Test: Task 5, `a_non_canonical_guard_fails_naming_its_canonical_text`.
3. **A packed name answer that leaves out one name, or adds an ID it was not asked.** The user expects only the missing name to be repaired: its neighbors are accepted and cached, and an extra ID fails the IDs check. Test: Task 8, `a_packed_answer_missing_a_name_repairs_only_that_name`.
4. **A failure between the ledger line and the cache entry,** such as a disk full or a kill. The user expects exit 2 naming the path, and a rerun that asks that item once more and then builds. Never a cache entry with no ledger line, and never a half-written entry. Test: Task 11, `a_failed_cache_write_exits_2_and_a_rerun_asks_once_more`.
5. **`task submit` for a task that is no longer open,** because the code changed or it was already answered. The user expects exit 2 naming the task and telling them to run `mentalc task next`, with nothing cached. Test: Task 15, `a_submit_for_a_task_no_longer_open_names_task_next`.

## Task 1: Close milestone 3 in the docs

`docs(plans): Close milestone 3`

- Files: change `docs/specification/14-version-one.md` (14.2) and `docs/alpha/features/2026-12-07-milestone-3-mechanical-model/plan.md` (Status line).
- Interfaces: none.
- Steps:
  1. In 14.2, mark milestone 3 done (2026-12-08).
  2. In milestone 3's plan, set the status line: the step 1 fields were decided on 2026-12-08, and step 0f was closed as not filed (owner choice, 2026-12-09). The draft stays as a record.
  3. Run `python3 .claude/alpha/hooks/untested.py --docs` and record the reason: docs only. Run `mise run check`. Expected: passes.
  4. Commit by the commit skill.

## Task 2: Predicates for exception edges and loops

`feat(extract): Give each exception edge and each loop a predicate`

- Files:
  - change `model/src/record/mechanical.rs` (`PredicateFrom`), `extract/src/mechanical/behaviors.rs`, and `extract/src/mechanical/tests.rs` (or `behaviors/tests.rs` if one exists);
  - change the reference `examples/report-jobs/model/predicate.jsonl` and `behavior.jsonl`;
  - change `docs/specification/08-mechanical-model.md` (8.3), `docs/glossary.md` (Predicate, Decides) and `CHANGELOG.md`.
- Interfaces: produces two new variants:
  - `PredicateFrom::Raises { node: Id, exception: External }`, serialized `{"raises":{"node":…,"exception":{…}}}`;
  - `PredicateFrom::Turns(Id)`, serialized `{"turns":"<loop node id>"}`.

  Each predicate is in its node's `decides`. IDs:
  - `<service>/pred:<effect node slug>-raises-<slugify(exception name)>`;
  - `<service>/pred:<loop obligation slug>-turns`.
- Steps:
  1. Write the unit tests in `extract/src/mechanical/tests.rs`, with the `derived(lines)` fixture:
     - `an_exception_edge_out_of_an_effect_gets_a_raises_predicate_its_node_decides`, both when a handler catches it and when it leaves the behavior;
     - `two_exceptions_out_of_one_effect_get_two_predicates`;
     - `a_loop_gets_a_turns_predicate_its_node_decides`;
     - `a_raise_statement_is_no_raises_predicate`: `EdgeWhen::Raise` is an exit, not a fork.

     Run `cargo test -p mental-extract`. Expected: fails, no such variants.
  2. Add the variants in `model/src/record/mechanical.rs`. Create the predicates in `raises(node, raised)` (behaviors.rs:601) and where loops get their `iterate`/`done` edges (behaviors.rs:~556), through `predicate(id, from, fact)`.
  3. Update the hand-written reference by hand, from the code, not from a run. Add 6 `raises` predicates:
     - `OperationalError` out of each of the three `.delay` calls;
     - `IntegrityError` out of `create_report`'s commit;
     - `ClientError` out of `callee-s3-put-object`;
     - `Retry` out of `self.retry`.

     Add 4 `turns` predicates:
     - `loop-while-true` and `loop-for-o-in-orders` in `generate_report`;
     - `loop-for-report-in-stuck-0` and `-1` in the worker's `requeue_stuck`.

     That makes 25 predicates in all. Add the new IDs to the deciding nodes' `decides`.
  4. Run `cargo test -p mental-extract && RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs r1_report_jobs_builds_to_its_reference`. Expected: passes.
  5. Update 8.3 (the two new `from` forms), the glossary and a CHANGELOG line. Commit by the commit skill.

## Task 3: `Guard`

`feat(model): Parse and print guards in one canonical form`

- Files: create `model/src/guard.rs` and `model/src/guard/tests.rs`; change `model/src/lib.rs` (export) and `docs/guidelines/model.md` (M17 names the type `Guard`).
- Interfaces: produces the following, with `Display` as the canonical text:
  - `pub enum Guard { Pred(Id), Not(Box<Guard>), And(Vec<Guard>), Or(Vec<Guard>) }`;
  - `impl FromStr for Guard { type Err = GuardError; }`;
  - `pub enum GuardError { Syntax { position: usize, expected: &'static str }, NotCanonical { canonical: String }, Id { position: usize, source: IdError } }`.
- Canonical form:
  - `&` binds tighter than `|`;
  - `And` and `Or` hold two or more operands, flattened, in the order written;
  - one space on each side of `&` and `|`, none after `!`;
  - parentheses only where precedence needs them;
  - no leading or trailing space.

  An operand is a maximal run of characters other than `!&|()` and whitespace, parsed with `Id::parse`. Whether the ID is a predicate of the behavior is the checks' job (Task 5). The empty string is not a guard: the otherwise case has none.
- Steps:
  1. Write the tests in `model/src/guard/tests.rs`:
     - `the_glossary_example_round_trips`: the guard text in docs/glossary.md:136;
     - `precedence_needs_no_parentheses_for_and_inside_or`: `a | b & c` prints as given, and `(a | b) & c` keeps its parentheses;
     - `each_non_canonical_text_fails_naming_its_canonical_text`: for `a&b`, `(a)`, `a  &  b`, `a & (b & c)` and a leading space before `a`, the error is `NotCanonical { canonical }`;
     - `syntax_errors_name_the_position`: for `a &`, `& a`, `(a`, `a)` and `a b`, the error is `Syntax` with the byte position;
     - property `random_guards_round_trip`: proptest builds a random `Guard`, prints it, parses it back and gets the same value;
     - property `random_bytes_never_panic`.

     Run `cargo test -p mental-model guard`. Expected: fails, no module.
  2. Write the module: a recursive-descent parser, `Display`, and the canonical check by comparing `to_string()` with the input.
  3. Run `cargo test -p mental-model`. Expected: passes.
  4. Update M17 in `docs/guidelines/model.md`. Commit by the commit skill.

## Task 4: Names, summaries and terms in the records

`feat(model): Add names, summaries and terms to the model`

- Files:
  - change `model/src/record/mechanical.rs`, `model/src/id.rs` and `model/src/jsonl.rs` (`FORMAT_VERSION = 4`); create `model/src/record/llm.rs`; change `model/src/record.rs`;
  - test `model/src/record/mechanical/tests.rs` and `model/src/id/tests.rs`;
  - change the reference `examples/report-jobs/model/format.json` and any `format.json` snapshot in `mentalc/tests/`;
  - change `docs/specification/07-model.md` (7.2, 7.4) and `docs/glossary.md` (Term, Case, case's reaches).
- Interfaces: produces:
  - `pub struct Name { pub text: String, pub call: String }`;
  - `name: Option<Name>` (`skip_serializing_if = "Option::is_none"`) on `Entity`, `Port`, `StateVar`, `Predicate` and `Move`;
  - `pub struct Summary { pub call: String, pub cases: Vec<SummaryCase> }`, and `summary: Option<Summary>` on `Behavior`;
  - `pub struct SummaryCase { pub id: Id, pub name: String, pub guard: Option<Guard>, pub reaches: BTreeSet<Id> }`, with `guard` serialized as its canonical text (named `SummaryCase` because `fact::Case` exists);
  - `pub struct Term { pub id: Id, pub sense: String, pub call: String }` in `record/llm.rs`;
  - `Kind::Case` (prefix `case`, child of a behavior) and `Kind::Term` (prefix `term`, child of the system); `Kind::ALL` grows to 25.
- Steps:
  1. Write the tests:
     - `a_record_without_a_name_writes_no_name_field`: stage 3's bytes are unchanged apart from `format.json`;
     - `a_summary_case_round_trips_with_and_without_a_guard`;
     - `an_unknown_field_in_a_summary_fails_to_read`;
     - `case_and_term_ids_parse_and_name_their_parent` in `id/tests.rs`.

     Run `cargo test -p mental-model`. Expected: fails.
  2. Add the types and fields, and bump `FORMAT_VERSION`.
  3. Run `cargo test --workspace`, then update the reference `format.json` and the snapshots it names. Expected: passes.
  4. Update 7.2 (the new kinds), 7.4 (the fields; `characteristic` moves to stage 5) and the glossary. Commit by the commit skill.

## Task 5: Reach conditions and the summary checks

`feat(mentalc): Check summaries against reach conditions`

- Files:
  - create `mentalc/src/stage4.rs` (module root, `#[cfg(test)] mod tests;` where needed), `mentalc/src/stage4/checks.rs`, `mentalc/src/stage4/checks/reach.rs` and `mentalc/src/stage4/checks/tests.rs`;
  - change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md`, `docs/guidelines/model.md` (M18 replaced by BDD reach conditions; M23's brute-force oracle stays as the property test's oracle), `docs/guidelines/mentalc.md` (the dependency allowlist), and `docs/specification/09-llm.md` (9.2 gets the checks table and the witness rule).
- Interfaces: produces:
  - `pub(crate) struct Reach` with `pub(crate) fn new(behavior: &Behavior, predicates: &[&Predicate]) -> Reach`, giving `reach(node) -> &Bdd`, `feasible() -> &Bdd` and `witness(&Bdd) -> Assignment`;
  - `pub(crate) struct Assignment(pub BTreeMap<Id, bool>)` with a `Display` of `id=true, id=false`;
  - `pub(crate) struct Failure { pub check: Check, pub case: Option<Id>, pub message: String }` with `pub(crate) enum Check { GuardAlgebra, Witness, Agreement, Coverage, Ids, Vocabulary, Names }`;
  - `pub(crate) fn check_summary(behavior: &Behavior, predicates: &[&Predicate], answer: &SummaryAnswer) -> Result<Summary, Vec<Failure>>`, where `SummaryAnswer` comes from Task 7. Task 5 defines it in `stage4/answer.rs` with only the fields this check reads: `cases: Vec<CaseAnswer { name: String, guard: String, reaches: Vec<String> }>`.
- The walk, done once per behavior:
  - one BDD variable per predicate of the behavior, in ID order;
  - a condition's true edge is taken under p and its false edge under ¬p;
  - the k-th `raises` edge from a node is taken under r_k ∧ ¬r_1 … ¬r_{k−1}, and the normal successor under all of them negated;
  - `iterate` is taken under t and `done` under ¬t;
  - an edge back into a loop node goes to that loop's `done` target, so a loop counts as zero or one turn;
  - `reach(n)` is the OR over incoming edges of `reach(from) ∧ edge condition`;
  - `feasible` is the OR of `reach` over the exit nodes, `to: None` included.
- Steps:
  1. Write the table test `each_wrong_summary_fails_its_check_with_an_assignment` over the reference behaviors loaded with `jsonl::read` from `examples/report-jobs/model/` (after Task 2). One row each:
     - a gap (GuardAlgebra);
     - an overlap (GuardAlgebra);
     - a case that cannot happen (Witness);
     - a case merging paths that end at different exits (Agreement);
     - a node left out (Coverage);
     - an unknown predicate or node ID (Ids);
     - two names that slugify the same (Ids);
     - two otherwise cases (GuardAlgebra);
     - a non-canonical guard (Ids, as Review Focus 2: `a_non_canonical_guard_fails_naming_its_canonical_text`, whose message contains the canonical text).

     Each failing message contains an `Assignment` whose predicates belong to the behavior.

     Also write:
     - `the_reference_summaries_pass_every_check`, with hand-written summary answers in the test file;
     - `a_condition_node_in_reaches_where_it_cannot_be_reached_fails_coverage`;
     - property `a_summary_from_the_full_partition_of_paths_always_passes`: proptest builds random small behaviors of at most 6 predicates, makes one case per distinct path signature, and the brute-force 2^n oracle (M23) agrees with the BDD on `feasible`.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails, no module.
  2. Write `Reach::new` (biodivine-lib-bdd's `BddVariableSet` and `Bdd`) and `check_summary`, applying the checks table of the spec's Design. The otherwise case stands for `feasible ∧ ¬(g₁ ∨ … ∨ gₖ)`.
  3. Run `cargo test -p mental-mentalc && cargo machete`. Expected: passes.
  4. Update the docs listed above. Commit by the commit skill.

## Task 6: The term and name checks

`feat(mentalc): Check terms by their anchors and names by their footprints`

- Files: change `mentalc/src/stage4/checks.rs` (or create `checks/words.rs`) and `mentalc/src/stage4/checks/tests.rs`; change `docs/glossary.md` (Footprint) and 9.2.
- Interfaces: consumes `Check`, `Failure` (Task 5), `Name` and `Term` (Task 4), and `Anchor::status` (`model/src/anchor.rs`). Defines `VocabularyAnswer { terms: Vec<TermAnswer { term, sense, path, quote }> }` in `stage4/answer.rs` as Task 5 did `SummaryAnswer`; Task 7 adds its schema. Produces:
  - `pub(crate) fn check_terms(answer: &VocabularyAnswer, system: &Id, files: &[(String, String)]) -> Result<Vec<(Term, Anchor)>, Vec<Failure>>`. The anchor's `lines` are computed from the quote's first match in `path`; a quote found nowhere fails with `Vocabulary`.
  - `pub(crate) fn footprint(record: &Id, derived: &Mechanical) -> BTreeSet<String>`, giving slug words per the spec's footprint list.
  - `pub(crate) fn check_name(record: &Id, text: &str, terms: &[Term], derived: &Mechanical) -> Result<(), Failure>`.
- Steps:
  1. Write the tests:
     - `a_term_quoting_text_not_in_its_file_fails_the_vocabulary_check`;
     - `a_term_anchors_at_its_first_match`;
     - `a_name_mentioning_a_store_its_record_does_not_touch_fails_the_name_check`, e.g. the `get-report` port's name saying "S3";
     - `a_name_using_a_word_of_its_own_footprint_passes`;
     - `a_name_with_a_word_no_term_or_code_name_has_passes`;
     - `plural_forms_are_not_matched`: pins the `shortcut:`;
     - `the_reference_names_and_terms_pass`.

     Run `cargo test -p mental-mentalc stage4::checks`. Expected: fails.
  2. Write the three functions. Words are the `-`-separated parts of `slugify` output. A name's word is checked only when it is a term's word or a code name's word (of a store, field or port), and then it must be in the record's footprint.
  3. Run `cargo test -p mental-mentalc`. Expected: passes.
  4. Commit by the commit skill.

## Task 7: Tasks, prompts and answer schemas

`feat(mentalc): Render stage 4 tasks with their prompts and schemas`

- Files:
  - create `mentalc/src/stage4/task.rs`, `mentalc/src/stage4/answer.rs` (completing Task 5's), `mentalc/src/stage4/schema.rs`, `mentalc/prompts/system.md`, `mentalc/prompts/vocabulary.md`, `mentalc/prompts/name.md`, `mentalc/prompts/summarize.md`, `mentalc/prompts/repair.md`, `mentalc/prompts.lock`, and `mentalc/src/stage4/tests.rs` with insta snapshots;
  - change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md` and `docs/guidelines/mentalc.md` (C7 and C8 kept; C25's snapshots; the layout block says `mentalc/src/stage4/`).
- Interfaces: produces:
  - `pub enum Role { Vocabulary, Name, Summarize, Repair }`;
  - `pub struct Task { pub role: Role, pub subject: Vec<Id>, pub prefix: String, pub slice: String, pub schema: serde_json::Value, pub key: String, pub model: &'static str, pub effort: &'static str }`. `subject` is the system for the vocabulary, the record IDs for names, and the behavior for a summary.
  - `prefix` is the stable part: the system prompt, the template, the glossary slice and the schema text. `slice` is the unit.
  - `key`, per the spec's cache section:
    - a summary: blake3 of `role ‖ prefix ‖ slice`, model and effort excluded;
    - a name: blake3 of `"name" ‖ record id`;
    - the vocabulary: blake3 of `"vocabulary" ‖ system id`.
  - The answer types, with `#[derive(Deserialize, JsonSchema)]` and `deny_unknown_fields`:
    - `VocabularyAnswer { terms: Vec<TermAnswer { term, sense, path, quote }> }`;
    - `NamesAnswer { names: Vec<NameAnswer { id, text }> }`;
    - `SummaryAnswer { cases: Vec<CaseAnswer { name, guard, reaches }> }`.

    A repair uses its role's schema.
  - `pub(crate) fn schema<T: JsonSchema>() -> serde_json::Value`, a draft-07 transform that:
    - rejects numeric and length keywords and integer types;
    - marks every property required;
    - sets `additionalProperties: false`;
    - turns `oneOf` into `anyOf`.
  - `pub(crate) fn render(role: Role, unit: …) -> Task` per role. The vocabulary's slice is the README, the entry points, the stored classes with their fields, and the routes.
- Steps:
  1. Write the tests:
     - `every_schema_requires_every_field_and_has_no_integer`, over the three answer types;
     - `prompts_lock_matches_every_template`: `prompts.lock` holds each template's version and blake3;
     - `a_summary_key_ignores_model_and_effort_and_changes_with_one_byte_of_slice`;
     - `a_name_key_depends_only_on_the_record_id`;
     - snapshots `rendered_vocabulary_task`, `rendered_name_task` and `rendered_summary_task_for_generate_report`, over the reference records.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails.
  2. Write the types, the transform, the templates (`include_str!`) and `render`. Templates state the guard grammar, the otherwise case's empty guard, and that every ID must come from the slice.
  3. Run `cargo test -p mental-mentalc` and review the snapshots with `cargo insta review`. Expected: passes.
  4. Update 9.1 (three tasks, summaries without input classes, group to milestone 6) and 14.2's rows (milestone 4's tasks; characteristics in milestone 5; group in milestone 6). Commit by the commit skill.

## Task 8: The stage 4 state machine

`feat(mentalc): Run stage 4 as rounds of tasks with repairs`

- Files: change `mentalc/src/stage4.rs` and `mentalc/src/stage4/tests.rs`; change `model/src/diagnostic.rs` (three codes); change `docs/specification/09-llm.md` (9.2 and 9.3's state machine) and `docs/guidelines/mentalc.md` (C4: `accept` is pure and the driver writes the cache and ledger; C11: the cap is 3, fixed).
- Interfaces: consumes Tasks 4 to 7. Produces:
  - `pub struct Stage4`, with `pub fn new(derived: &Mechanical, files: &[(String, String)], readme: Option<&str>) -> Stage4`;
  - `pub fn ready_tasks(&self) -> Vec<Task>`: the vocabulary first; then names and summaries, the summaries bottom-up along calls; repairs in the round after their failure;
  - `pub fn accept(&mut self, task: &Task, answer: &serde_json::Value) -> Accepted`, with `pub enum Accepted { Ok { items: Vec<(String, serde_json::Value)> }, Failed { failures: Vec<Failure> } }`. `items` maps each item's cache key to its own answer: a packed names answer is split per ID here.
  - `pub fn fail(&mut self, task: &Task, reason: String)` for a refusal, `max_tokens` or `error_max_structured_output_retries`. It counts against the unit's 3.
  - `pub fn finish(self) -> Result<Finished, Vec<Diagnostic>>`, with `pub struct Finished { pub names: BTreeMap<Id, Name>, pub summaries: BTreeMap<Id, Summary>, pub terms: Vec<(Term, Anchor)> }`. `Err` carries one `summary-unchecked`, `name-unchecked` or `term-unchecked` per unit that failed 3 repairs.
  - `Code::NameUnchecked`, `Code::SummaryUnchecked` and `Code::TermUnchecked`, placed in byte order.
- Steps:
  1. Write the tests, with answers hand-written in the test file:
     - `the_first_round_is_the_vocabulary_alone`;
     - `the_second_round_holds_every_name_and_every_summary`;
     - `a_failed_answer_becomes_a_repair_naming_the_check_and_assignment`: the repair's slice holds the failed answer and the failure;
     - `two_failed_repairs_then_a_right_answer_succeeds`, `three_failed_repairs_then_a_right_answer_succeeds` and `four_failures_give_summary_unchecked`: at, just below and just above the cap;
     - Review Focus 3: `a_packed_answer_missing_a_name_repairs_only_that_name`, and `an_extra_id_in_a_packed_answer_fails_the_ids_check`;
     - `a_refusal_counts_against_the_cap`.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails.
  2. Write `Stage4`. The state is the set of open units with their attempt counts and the accepted items. A name's unit is its record. `finish` orders the maps by ID.
  3. Run `cargo test -p mental-mentalc`. Expected: passes.
  4. Update the docs listed above, and add the three codes to 9.2. Commit by the commit skill.

## Task 9: The cache and the ledger

`feat(mentalc): Cache accepted answers and log every call`

- Files: create `mentalc/src/cache.rs`, `mentalc/src/cache/tests.rs`, `mentalc/src/ledger.rs` and `mentalc/src/ledger/tests.rs`; change `docs/specification/09-llm.md` (9.4: summaries keyed by content minus model and effort; names and terms by record ID) and `docs/guidelines/mentalc.md` (C12: the spec's key; C13: a corrupt entry is exit 2, not a miss; C15 kept).
- Interfaces: produces:
  - `pub fn canonical(answer: &serde_json::Value) -> (String, String)`, returning `(canonical JSON, blake3 hex)`.
  - `pub struct Cache`, with `pub fn open(mental: &Path) -> Cache` and:
    - `get(&self, key: &str) -> Result<Option<serde_json::Value>, CacheError>`;
    - `put(&self, key: &str, answer: &serde_json::Value) -> Result<String, CacheError>`, which returns the answer hash.

    An answer is stored once at `.mental/answers/<hash>.json`. The entry `.mental/cache/<key>.json` holds `{"answer":"<hash>"}`. Each write goes to a temp file in the same directory, then a rename.
  - `pub struct Ledger`, with `pub fn open(mental: &Path) -> Result<Ledger, LedgerError>`, which reads the lines and fails on a torn last line, and `pub fn append(&mut self, line: &Line) -> Result<(), LedgerError>`, one `write_all` per line.
  - `pub struct Line { role, backend, model, model_known_by: "reported" | "requested", template: {name, version, hash}, task: String, answer: Option<String>, records: Vec<Id>, checks: Vec<{check, passed, failure}>, tokens: {input, cached, output}, cost_usd: f64 }`.
  - `pub fn attempts(&self, unit_key: &str) -> usize`: repair counts come from the ledger.
  - `CacheError` and `LedgerError` name the path and the fix: "delete `<path>` and build again".
- Steps:
  1. Write the tests:
     - Review Focus 1: `answers_differing_only_in_whitespace_and_key_order_hash_the_same`;
     - `a_put_then_get_returns_the_answer`;
     - `a_corrupt_entry_is_an_error_naming_its_path`;
     - `a_missing_answer_file_is_an_error_naming_its_path`;
     - `a_failed_write_leaves_no_entry`: the temp file is made unwritable;
     - `a_torn_last_line_is_an_error_naming_the_ledger`;
     - `append_writes_one_whole_line`;
     - `attempts_counts_the_failed_lines_of_a_unit`.

     Run `cargo test -p mental-mentalc cache ledger`. Expected: fails.
  2. Write both modules (their Exceptions rows exist).
  3. Run `cargo test -p mental-mentalc && cargo clippy --all-targets --no-deps -- -D warnings`. Expected: passes.
  4. Update the docs listed above. Commit by the commit skill.

## Task 10: Report-jobs' stage 4 reference and answers

`feat(examples): Write report-jobs' stage 4 by hand`

- Files: create `examples/report-jobs/answers.jsonl` and `examples/report-jobs/model/term.jsonl`; change the reference `entity.jsonl`, `port.jsonl`, `state_var.jsonl`, `predicate.jsonl`, `move.jsonl`, `behavior.jsonl` and `anchors.jsonl`; change `model/tests/reference.rs` (the new kinds' canonical form and anchors) and `mentalc/src/stage4/tests.rs`.
- Interfaces: consumes `Stage4` (Task 8), the answer types (Task 7) and `canonical` (Task 9). Produces the replay line format: one JSON object per line, `{"role":"vocabulary|name|summarize","subject":[<ids>],"answer":{…}}`. A names line holds one name.
- Steps:
  1. Write the answers:
     - the vocabulary;
     - 53 names: 5 entities, 15 ports, 2 state variables, 25 predicates and 6 moves;
     - 6 summaries, each case's `reaches` written from the behavior graph.

     Then write the expected records, separately from the answers. A record's `call` is the canonical hash of its answer.
  2. Write `r5_the_reference_answers_pass_and_give_the_reference_records` in `mentalc/src/stage4/tests.rs`. It loads the reference stage 3 JSONL and `answers.jsonl`, answers each round of `Stage4` from the file, and asserts that `finish` returns names, summaries and terms equal to the reference records. Run `cargo test -p mental-mentalc stage4`. Expected: passes. A mismatch is fixed by reading the code again, or, for a bug, at its root with a test.
  3. Run `cargo test -p mental-model --test reference`. Expected: passes.
  4. Commit by the commit skill.

## Task 11: The round driver, `replay`, and the CLI

`feat(mentalc): Run stage 4 in mentalc build with --llm and --offline`

- Files:
  - create `mentalc/src/rounds.rs`, `mentalc/src/backend.rs`, `mentalc/src/backend/replay.rs` and `mentalc/tests/stage4.rs`;
  - change `mentalc/src/lib.rs`, `mentalc/src/build.rs` (and `build/tests.rs`), `mentalc/src/cli.rs`, `mentalc/src/main.rs`, `mentalc/src/repo.rs` (reads the root `README.md` when present), `mentalc/tests/run.rs`, `mentalc/tests/cli.rs` (`FILES` gains `model/term.jsonl`) and `mentalc/tests/report_jobs.rs` (every build passes `--llm replay=answers.jsonl`);
  - change `CONTRIBUTING.md` (Exceptions: `mentalc/src/backend/replay.rs`, `clippy::disallowed_methods`, reads the replay file), `docs/specification.md` (4.1: `--llm` and `--offline`), `docs/specification/09-llm.md` (9.3: `replay` split from `--offline`; packing is transport), `docs/guidelines/mentalc.md` (C20 and C24: a replay file keyed by role and subject; the layout block) and `CHANGELOG.md`.
- Interfaces: consumes `Stage4` (Task 8), `Cache` and `Ledger` (Task 9), and the replay line format and `answers.jsonl` (Task 10). Produces:
  - `pub trait Backend { fn name(&self) -> &'static str; fn answer(&mut self, round: &[Task]) -> Result<Vec<Attempt>, BackendError>; }`;
  - `pub struct Attempt { pub task: String, pub outcome: Outcome, pub tokens: Tokens, pub cost_usd: f64, pub model: String }`, with `pub enum Outcome { Answered(serde_json::Value), Failed(String) }`;
  - `pub struct BackendError`, whose message names the fix;
  - `pub fn rounds::run(stage: Stage4, backend: &mut dyn Backend, cache: &Cache, ledger: &mut Ledger, offline: bool) -> anyhow::Result<Result<Finished, Vec<Diagnostic>>>`. It is public so `tests/stage4.rs` drives it from the reference JSONL with a scripted backend.

    Per round, per task:
    - a cache hit is re-checked through `accept`; a hit that fails is an explained miss;
    - misses go to the backend, or are exit 2 under `offline`;
    - each attempt appends a ledger line, then `put`s each accepted item.
  - `pub struct Replay`, with `Replay::open(path) -> Result<Replay, BackendError>`. It reads Task 10's line format, and a miss is a `BackendError` naming the role, the subject and the file.
  - `pub enum Llm { AgentCli, Agent, Api, Replay(PathBuf) }`, parsed from `--llm`, default `agent-cli`. `Build { json: bool, llm: Llm, offline: bool }`.
  - `pub struct Env { pub home: <the existing home parameter's type>, pub path: Option<OsString>, pub api_key: Option<String> }`, and `run(cli: &Cli, dir: &Path, env: &Env, out: &mut dyn Write)`. Every caller is migrated, and the `home` parameter is removed.
  - `build::build` returns `Built` with `mechanical: Option<Mechanical>`. `pub(crate) fn Built::finish(&mut self, named: Option<Finished>)` renders the 8 stage 3 files with names and summaries, and writes `model/term.jsonl` and the terms' anchors. With `None`, it writes the stage 3 files bare and removes `term.jsonl`.
  - The stage 4 line printed after the stage 3 line: `stage 4: tasks N, from the cache N, calls N, repairs N, tokens N, cost $X.XX`.
  - Until Tasks 13 to 15, `Llm::AgentCli`, `Llm::Agent` and `Llm::Api` return a `BackendError` naming the task that builds them. That is wiring, and Tasks 13 to 15 replace it.
- Steps:
  1. Write `mentalc/tests/stage4.rs` with a scripted `Backend` that serves answers per (role, subject) from a list, and can fail chosen attempts:
     - `r5_the_reference_answers_build_the_reference_stage_4`, through `Replay` over `answers.jsonl`;
     - `two_failures_then_a_right_answer_build`, `three_failures_then_a_right_answer_build` and `four_failures_exit_1_with_summary_unchecked_and_no_term_file` (F7);
     - `a_second_build_offline_calls_nothing_and_writes_the_same_bytes`;
     - `a_changed_handler_asks_only_its_summary_again_and_keeps_every_passing_name`;
     - `a_change_that_fails_a_name_asks_only_that_name`;
     - `a_cached_answer_failing_its_checks_is_an_explained_miss`;
     - `a_miss_under_offline_exits_2_naming_role_and_subject`;
     - `a_corrupt_entry_exits_2_naming_it` (F12);
     - `the_ledger_has_a_line_per_call_and_every_call_field_names_an_answer_in_it` and `a_torn_ledger_exits_2_naming_it` (F13);
     - Review Focus 4: `a_failed_cache_write_exits_2_and_a_rerun_asks_once_more`.

     Run `cargo test -p mental-mentalc --test stage4`. Expected: fails.
  2. Write `Backend`, `Replay`, `rounds::run`, the `build.rs` split, `Env` in `main.rs` (reads `PATH` and `ANTHROPIC_API_KEY`), and the CLI flags. In `lib.rs::run`, stage 4 runs only when stage 3 found no error. Exit 2 writes nothing. Exit 1 from `finish` writes the stage 3 files bare.
  3. Write `r5_report_jobs_summaries_pass_their_checks` in `mentalc/tests/report_jobs.rs`: `build --llm replay=answers.jsonl` gives model files equal to the reference, with exit 0. Update `r4_report_jobs_builds_with_no_llm_and_nothing_run` to pass `--llm replay=…` under an empty environment and `PATH=""`; it still predicts the four findings. Make every other report-jobs build pass `--llm replay=…`.
  4. Run `cargo test -p mental-mentalc && cargo clippy --all-targets --no-deps -- -D warnings && RUN_SLOW_TESTS=1 cargo test -p mental-mentalc --test report_jobs`. Expected: passes.
  5. Update the docs listed above. Commit by the commit skill.

## Task 12: The k-th call fails

`test(mentalc): Fail each call of a build in turn`

- Files: change `mentalc/tests/stage4.rs`.
- Interfaces: consumes `rounds::run` and `Backend` (Task 11).
- Steps:
  1. Write `r5_every_failed_call_is_repaired_or_reported`. Count the calls of a clean build. Then, for every k from 1 to that count, wrap the scripted backend in a `Countdown` that fails call k: once as `Outcome::Failed`, once as a `BackendError`. Assert that the build either succeeds, or ends in F7's exit 1 with the bare stage 3 files, or ends in exit 2 with the model files byte-identical to before.
  2. Run `cargo test -p mental-mentalc --test stage4 r5_every`. Expected: passes. If it fails, fix the root cause in `rounds.rs` in this commit, with a test of its own.
  3. Commit by the commit skill.

## Task 13: The `agent-cli` backend

`feat(mentalc): Answer tasks with headless Claude Code`

- Files: create `mentalc/src/backend/agent_cli.rs` and `mentalc/tests/agent_cli.rs` (with a fake `claude` script written into a temp dir); change `mentalc/src/backend.rs`, `CONTRIBUTING.md` (Exceptions: `mentalc/src/backend/agent_cli.rs`, `clippy::disallowed_methods`, spawns `claude` and makes its temp directory), `docs/specification/09-llm.md` (9.3: `--model`, packing), `docs/guidelines/mentalc.md` (C5 kept; C6's "model IDs from config" now fixed in code, and refusals are a failed attempt) and `CHANGELOG.md`.
- Interfaces: consumes `Backend`, `Attempt` and `Env::path` (Task 11). Produces `pub struct AgentCli`, with `AgentCli::new(path: Option<&OsStr>) -> Result<AgentCli, BackendError>`. It finds `claude` in the given `PATH` and spawns it by absolute path.
  - Names in a round are packed up to 25 per call, as one `NamesAnswer`. That is a constant in code.
  - Each call:
    - `claude -p --tools "" --no-session-persistence --setting-sources "" --strict-mcp-config --disable-slash-commands --model <id> --output-format json --system-prompt <prefix> --json-schema <schema>`, with the slice on stdin;
    - the working directory is a fresh `tempfile::TempDir`.
  - The result is parsed as `{is_error, subtype, structured_output, usage, total_cost_usd}`:
    - `is_error` with `no_credential` is a `BackendError` saying "run `claude` and `/login`, or pass `--llm api`";
    - `error_max_structured_output_retries`, a refusal or `max_tokens` is `Outcome::Failed`;
    - past 10 min, the process is killed and the `BackendError` names the task and the limit.
- Steps:
  1. Write the tests, with fake scripts that answer, exit non-zero, print malformed output, or hang:
     - `the_flags_the_empty_directory_and_the_schema_are_as_specified`: the fake records argv and cwd; the cwd is empty and outside the repository;
     - `a_recorded_result_is_parsed_into_an_answer_with_tokens_and_cost`;
     - `no_credential_exits_2_naming_login`;
     - `a_run_past_the_limit_is_killed_and_names_the_task`, with the limit injectable in the test through `AgentCli::with_limit`;
     - `malformed_output_is_a_backend_error`;
     - `structured_output_retries_are_a_failed_attempt`;
     - `r9_no_claude_on_the_path_exits_2_naming_the_install`;
     - `r9_api_without_a_key_exits_2_naming_anthropic_api_key`: lands here as a CLI test, and Task 14 keeps it.

     Run `cargo test -p mental-mentalc --test agent_cli`. Expected: fails.
  2. Write `AgentCli`, and replace Task 11's wiring error for `agent-cli`.
  3. Run `cargo test -p mental-mentalc`. Expected: passes.
  4. Update the docs listed above. Commit by the commit skill.

## Task 14: The `api` backend

`feat(mentalc): Answer a round as one Message Batch`

- Files: change `mentalc/src/backend/api.rs` (create if absent) and `mentalc/src/backend.rs`; create `mentalc/tests/api.rs` (a local `std::net::TcpListener` server that records requests); change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md` (`ureq`), `docs/specification/09-llm.md` (9.3), `docs/guidelines/mentalc.md` (C6: refusals and `max_tokens` are failed attempts, not a `BackendError`) and `CHANGELOG.md`.
- Interfaces: consumes `Backend` and `Env::api_key`. Produces `pub struct Api`, with `Api::new(key: Option<&str>, base: &str) -> Result<Api, BackendError>`. `base` is `https://api.anthropic.com` from `lib.rs`, and the server's address in the tests.
  - Each round is one `POST /v1/messages/batches`, with one request per item. Each request has:
    - `model` and `output_config: {effort, format: {type: "json_schema", schema}}`;
    - `system: [{type: "text", text: prefix, cache_control: {type: "ephemeral"}}]`;
    - `messages: [{role: "user", content: slice}]`;
    - `max_tokens: 16000`;
    - `custom_id` = the task key.
  - Then `GET /v1/messages/batches/{id}` every 60 s until `processing_status` is `ended`. The poll interval is injectable for tests.
  - Then the `results_url` JSONL, keyed by `custom_id`, never by position:
    - `errored` or `expired` is a `BackendError` naming the batch and the tasks;
    - `stop_reason` `refusal` or `max_tokens` is `Outcome::Failed`.
  - Cost comes from fixed prices at the batch rate:
    - Haiku 5.5: $0.10 in and $0.50 out per MTok;
    - Sonnet 5.5: $2 in and $10 out per MTok;
    - both halved for the batch, with cache reads at a tenth of input.
- Steps:
  1. Write the tests:
     - `each_request_has_the_schema_cache_control_on_the_prefix_and_its_task_kinds_model`;
     - `results_are_matched_by_custom_id`;
     - `a_429_with_retry_after_is_retried_at_most_twice_then_exits_2_naming_the_status`;
     - `a_401_exits_2_naming_the_key`;
     - `an_errored_result_exits_2_naming_the_batch`;
     - `a_refusal_is_a_failed_attempt`;
     - `a_create_timeout_is_a_backend_error_at_once`.

     Run `cargo test -p mental-mentalc --test api`. Expected: fails.
  2. Write `Api`, and replace Task 11's wiring error for `api`.
  3. Run `cargo test -p mental-mentalc && cargo machete`. Expected: passes.
  4. Update the docs listed above. Commit by the commit skill.

## Task 15: The `agent` backend: `task next` and `task submit`

`feat(mentalc): Hand out stage 4 tasks to a coding agent`

- Files: change `mentalc/src/cli.rs`, `mentalc/src/lib.rs` and `mentalc/src/rounds.rs`; create `mentalc/tests/agent.rs`; change `docs/specification.md` (4.1), `docs/specification/09-llm.md` (9.3: the MCP form moves to milestone 7) and `CHANGELOG.md`.
- Interfaces: consumes `Stage4`, `Cache`, `Ledger` and `rounds` (Tasks 8, 9 and 11). Produces:
  - `Command::Task { action: TaskAction }` with `TaskAction::{Next, Submit { key: String }}`.
  - `task next` runs stages 1 to 3, replays the cache into `Stage4`, rebuilds pending repairs from the ledger's failed lines, and prints the first open task as JSON `{key, role, subject, prompt, schema}`. With none open, it prints that every task is answered and to run `mentalc build --llm agent`.
  - `task submit <key>` reads the answer from stdin, checks it, and appends a ledger line with `backend: "agent"`. On success it caches and prints the next task. On failure it prints the repair task.
  - `build --llm agent` reads only the cache. A miss is exit 2 naming the open task count and `mentalc task next`.
- Steps:
  1. Write the tests over the report-jobs fixture setup from `mentalc/tests/cli.rs`, or the slow env if stage 3 needs it; check which first:
     - `next_returns_the_first_unanswered_task`;
     - `a_wrong_answer_returns_its_repair`;
     - `submitting_the_reference_answers_one_by_one_then_building_matches_replay`;
     - Review Focus 5: `a_submit_for_a_task_no_longer_open_names_task_next`.

     Run `cargo test -p mental-mentalc --test agent`. Expected: fails.
  2. Write the two commands and the `agent` build path. The state lives only in the cache and the ledger.
  3. Run `cargo test -p mental-mentalc`. Expected: passes.
  4. Update the docs listed above. Commit by the commit skill.

## Task 16: The live determinism test

`test(mentalc): Build report-jobs twice with headless Claude Code`

- Files: change `mentalc/tests/report_jobs.rs`, `CONTRIBUTING.md` (Exceptions: `mentalc/tests/report_jobs.rs::r9_*`, heavy tests always in CI, runs only under `RUN_LLM_TESTS` since it spends tokens) and `docs/findings.md` (the measured build: calls, repairs, tokens, cost, wall time).
- Interfaces: consumes `AgentCli` (Task 13).
- Steps:
  1. Write `r9_agent_cli_builds_are_deterministic`, which runs only when `RUN_LLM_TESTS` and `RUN_SLOW_TESTS` are set. It builds report-jobs with the default backend into a fresh `.mental/`, then builds again. The model files are byte-identical, and the second build's stage 4 line shows `calls 0`.
  2. Run `cargo test -p mental-mentalc --test report_jobs`. Expected: passes, and the test is skipped without the variables.
  3. With the user's yes, since it spends tokens on a subscription, run `RUN_SLOW_TESTS=1 RUN_LLM_TESTS=1 cargo test -p mental-mentalc --test report_jobs r9_`. Record the stage 4 line and the wall time in `docs/findings.md`. If it fails a check that the hand-written answers pass, record that as a finding, not a fix to the check.
  4. Commit by the commit skill.
