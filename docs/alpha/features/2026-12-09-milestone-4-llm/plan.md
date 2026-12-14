# Milestone 4, the LLM: plan

Status: approved by the user on 2026-12-09; built by autopilot in a worktree, all 16 tasks done; waits for review and the owner's answers to the choices the spec's Decisions mark as waiting. The tasks below say what was built where it differs from the plan as approved.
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
  - a batch create is retried only on 429 and 529, never after a timeout or a dropped connection, since the batch may exist; polls and result reads are retried on 408, 409, 429, 5xx, 529 and transport errors; `x-should-retry` decides (it cannot make a create repeatable), `retry-after` sets the wait, else 1 s then 2 s, never longer than a poll; at most 2 retries;
  - polls a batch every 60 s, at most 25 h, then a `BackendError`; a batch is never canceled;
  - no proxy (`proxy(None)`), no redirect (`max_redirects(0)`), and results read only from a URL under `{base}/`.
- New dependencies are `biodivine-lib-bdd` 0.6.3, `schemars` and `ureq` (and `tempfile`, a dev-dependency until now, made a normal one in Task 13), each pinned in `[workspace.dependencies]` with its reason in `docs/alpha/dependencies.md`. Banned: tokio, reqwest, jsonschema, mockall, assert_cmd, wiremock.
- I/O lives only in the edges CONTRIBUTING.md's Exceptions names:
  - already there: `cache.rs`, `ledger.rs`, `backend/api.rs`;
  - added in their tasks: `backend/agent_cli.rs` and `backend/replay.rs`.
- Every test name carries its requirement when it proves one (`r5_`, `r9_`, `r1_`, `r4_`). CI needs 100% diff coverage.

## Review Focus

1. **An answer that differs only in whitespace or key order.** `claude` and the API format JSON differently from run to run. A user expects the same answer to give the same `call`, the same cache entry and byte-identical model files. Test: Task 9, `answers_differing_only_in_whitespace_and_key_order_hash_the_same`.
2. **A guard the LLM writes non-canonically,** such as `a&b` or `(a)`. The user expects one repair whose message gives the canonical text, then success, not three blind repairs. Test: Task 5, `a_non_canonical_guard_fails_naming_its_canonical_text`.
3. **A packed name answer that leaves out one name, or adds an ID it was not asked.** The user expects only the missing name to be repaired: its neighbors are accepted and cached, and an extra ID fails the IDs check. Test: Task 8, `a_packed_answer_missing_a_name_repairs_only_that_name`.
4. **A failure between the ledger line and the cache entry,** such as a disk full or a kill. The user expects exit 2 naming the path, and a rerun that asks that item once more and then builds. Never a cache entry with no ledger line, and never a half-written entry. Test: Task 11, `a_failed_cache_write_exits_2_and_a_rerun_asks_once_more`.
5. **`task submit` for a task that is no longer open,** because the code changed, it was already answered, or the answer was sent again. The submit names the task by its hash, so the user expects exit 2 naming the task and telling them to run `mentalc task next`, with nothing cached. Test: Task 15, `a_submit_for_a_task_no_longer_open_names_task_next`.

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
  - change `model/src/record/mechanical.rs` (`PredicateFrom`), `extract/src/mechanical.rs` (the `raises` pass after moves; predicate IDs asserted unique), `extract/src/mechanical/behaviors.rs`, `extract/src/mechanical/behaviors/tests.rs` and `extract/src/checks/structure.rs` (a `raises` or `turns` predicate's `node` is checked too);
  - change the reference `examples/report-jobs/model/predicate.jsonl`, `behavior.jsonl` and `anchors.jsonl`, and report-jobs-java's three, which the same stage 3 tests read;
  - change `docs/specification/08-mechanical-model.md` (8.3), `docs/glossary.md` (Predicate, Decides) and `CHANGELOG.md`.

- Interfaces: produces two new variants:
  - `PredicateFrom::Raises { node: Id, exception: External }`, serialized `{"raises":{"node":…,"exception":{…}}}`;
  - `PredicateFrom::Turns(Id)`, serialized `{"turns":"<loop node id>"}`.

  Each predicate is in its node's `decides`. IDs:
  - `<service>/pred:<effect fact slug>-raises-<slugify(exception name)>` (a node slug alone collides across handlers); two same-named exceptions out of one node are counted `-0`, `-1`;
  - `<service>/pred:<loop obligation slug>-turns`.

  Only effect nodes get `raises` predicates, not call nodes (8.3's `shortcut:`). When one handler sits behind two entries, each predicate is one record: `from.node` names the node of the lowest-ID behavior, and every twin's node decides it.

- Steps:
  1. Write the unit tests in `extract/src/mechanical/behaviors/tests.rs`, with the `derived(lines)` fixture:
     - `an_exception_edge_out_of_an_effect_gets_a_raises_predicate_its_node_decides`, both when a handler catches it and when it leaves the behavior;
     - `two_exceptions_out_of_one_effect_get_two_predicates` and `two_exceptions_of_one_name_out_of_one_effect_are_counted`;
     - `a_loop_gets_a_turns_predicate_its_node_decides`;
     - `a_handler_behind_two_entries_gives_each_predicate_once` and `the_record_kept_for_a_predicate_is_the_lowest_behaviors`;
     - `a_raise_statement_is_no_raises_predicate`: `EdgeWhen::Raise` is an exit, not a fork.

     Run `cargo test -p mental-extract`. Expected: fails, no such variants.

  2. Add the variants in `model/src/record/mechanical.rs`. Create the `turns` predicates where loops get their `iterate`/`done` edges (behaviors.rs:~556), and the `raises` predicates in a pass after moves in `mechanical.rs`, not in `raises(node, raised)`: `create_report`'s `IntegrityError` edge exists only once moves have run. Both go through `predicate(id, from, fact)`.

  3. Update the hand-written reference by hand, from the code, not from a run (a script read the reference's own hand-written edges and loop nodes; no `mentalc` run fed it). Add 6 `raises` predicates:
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

- Files: create `model/src/guard.rs` and `model/src/guard/tests.rs`; change `model/src/lib.rs` (export) and `docs/guidelines/model.md` (M17 names the type `Guard`; M16: a guard error holds a position and what was expected, not the input text).

- Interfaces: produces the following, with `Display` as the canonical text:
  - `pub enum Guard { Pred(Id), Not(Box<Guard>), And(Vec<Guard>), Or(Vec<Guard>) }`;
  - `impl FromStr for Guard { type Err = GuardError; }`;
  - `pub enum GuardError { Syntax { position: usize, expected: &'static str }, NotCanonical { canonical: String }, Id { position: usize, source: IdError } }`.

- Canonical form:
  - `&` binds tighter than `|`;
  - `And` and `Or` hold two or more operands, flattened, in the order written;
  - one space on each side of `&` and `|`, none after `!`;
  - parentheses only where precedence needs them;
  - `!` takes one operand or a parenthesized group: `!!a` is canonical, `!(a)` must be written `!a`, `!(a & b)` keeps its parentheses;
  - guards nest at most 64 levels of `!` and `(`; deeper is a `Syntax` error, so a run of `(` cannot overflow the stack;
  - whitespace between tokens other than the one space is `NotCanonical`, naming the canonical text;
  - no leading or trailing space.

  An operand is a maximal run of characters other than `!&|()` and whitespace, parsed with `Id::parse`. Whether the ID is a predicate of the behavior is the checks' job (Task 5). The empty string is not a guard: the otherwise case has none.

- Steps:
  1. Write the tests in `model/src/guard/tests.rs`, each named with its requirement `f3_`:
     - `f3_the_glossary_example_round_trips`: the guard text in docs/glossary.md:136;
     - `f3_precedence_needs_no_parentheses_for_and_inside_or`: `a | b & c` prints as given, and `(a | b) & c` keeps its parentheses;
     - `f3_negation_takes_one_operand_or_a_group`;
     - `f3_each_non_canonical_text_fails_naming_its_canonical_text`: for `a&b`, `(a)`, `a  &  b`, `a & (b & c)` and a leading space before `a`, the error is `NotCanonical { canonical }`;
     - `f3_syntax_errors_name_the_position`: for `a &`, `& a`, `(a`, `a)` and `a b`, the error is `Syntax` with the byte position;
     - `f3_an_operand_that_is_no_id_names_its_position` and `f3_nesting_stops_at_64_levels_of_negation_and_groups`;
     - property `f3_random_guards_round_trip`: proptest builds a random `Guard`, prints it, parses it back and gets the same value;
     - properties `f3_random_bytes_never_panic` and `f3_a_token_text_is_accepted_only_when_it_prints_back_the_same`.

     Run `cargo test -p mental-model guard`. Expected: fails, no module.

  2. Write the module: a recursive-descent parser, `Display`, and the canonical check by comparing `to_string()` with the input.

  3. Run `cargo test -p mental-model`. Expected: passes.

  4. Update M17 in `docs/guidelines/model.md`. Commit by the commit skill.

## Task 4: Names, summaries and terms in the records

`feat(model): Add names, summaries and terms to the model`

- Files:
  - change `model/src/record/mechanical.rs`, `model/src/id.rs` and `model/src/jsonl.rs` (`FORMAT_VERSION = 4`); create `model/src/record/llm.rs`; change `model/src/record.rs`;
  - test `model/src/record/mechanical/tests.rs` and `model/src/id/tests.rs`;
  - no `format.json` exists in the reference or the snapshots; the version is pinned by `model/tests/format.rs` and `mentalc/tests/cli.rs`, and the format snapshots gain names, a summary with a guarded and an otherwise case, and terms;
  - change `docs/specification/07-model.md` (7.2, 7.4) and `docs/glossary.md` (Term, Case, case's reaches).
- Interfaces: produces:
  - `pub struct Name { pub text: String, pub call: String }`;
  - `name: Option<Name>` (`skip_serializing_if = "Option::is_none"`) on `Entity`, `Port`, `StateVar`, `Predicate` and `Move`, the last field, so stage 3's bytes stay unchanged;
  - `pub struct Summary { pub call: String, pub cases: Vec<SummaryCase> }`, and `summary: Option<Summary>` on `Behavior`;
  - `pub struct SummaryCase { pub id: Id, pub name: String, pub guard: Option<Guard>, pub reaches: BTreeSet<Id> }`, with `guard` serialized as its canonical text through `Display` and `FromStr` (named `SummaryCase` because `fact::Case` exists); `reaches` is left out when empty, and `Summary.cases` must not be empty;
  - `pub struct Term { pub id: Id, pub sense: String, pub call: String }` in `record/llm.rs`;
  - `Kind::Case` (prefix `case`, child of a behavior) and `Kind::Term` (prefix `term`, child of the system); `Kind::ALL` grows to 25.
- Steps:
  1. Write the tests:
     - `a_record_without_a_name_writes_no_name_field`: stage 3's bytes are unchanged;
     - `a_summary_case_round_trips_with_and_without_a_guard` and `a_summary_case_guard_reads_only_its_canonical_text`;
     - `an_unknown_field_in_a_summary_fails_to_read`;
     - `case_and_term_ids_parse_and_name_their_parent` in `id/tests.rs`.

     Run `cargo test -p mental-model`. Expected: fails.

  2. Add the types and fields, and bump `FORMAT_VERSION`.

  3. Run `cargo test --workspace`, then update the format snapshots. Stored packs move from `3-g` to `4-g`, since the pack path carries `FORMAT_VERSION`. Expected: passes.

  4. Update 7.2 (the new kinds), 7.4 (the fields; `characteristic` moves to stage 5) and the glossary. Commit by the commit skill.

## Task 5: Reach conditions and the summary checks

`feat(mentalc): Check summaries against reach conditions`

- Files:
  - create `mentalc/src/stage4.rs` (module root, `#[cfg(test)] mod tests;` where needed), `mentalc/src/stage4/checks.rs`, `mentalc/src/stage4/checks/reach.rs` and `mentalc/src/stage4/checks/tests.rs`;
  - change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md`, `docs/guidelines/model.md` (M18 replaced by BDD reach conditions; M23's brute-force oracle stays as the property test's oracle), `docs/guidelines/mentalc.md` (the dependency allowlist), `docs/guidelines/README.md` (an exception in G16 for the `rand` 0.8 that `biodivine-lib-bdd` pulls in), and `docs/specification/09-llm.md` (9.2 gets the checks table, the witness rule and the order of `raises` edges).

- Interfaces: produces:
  - `pub(crate) struct Reach` with `pub(crate) fn new(behavior: &Behavior, predicates: &[&Predicate]) -> Reach`, giving `reach(node) -> &Bdd`, `feasible() -> &Bdd`, `exits() -> &BTreeMap<Leaving, Bdd>` (each way of leaving), `guard(&Guard) -> Result<Bdd, &Id>` and `witness(&Bdd) -> Assignment`;
  - `pub(crate) struct Assignment(pub BTreeMap<String, bool>)` with a `Display` of `id=true, id=false`; the keys are strings, since a `raises` edge with no predicate gets a hidden variable with no ID;
  - `pub struct Failure { pub check: Check, pub case: Option<Id>, pub message: String }` with `pub enum Check { GuardAlgebra, Witness, Agreement, Coverage, Ids }`; Task 6 adds `Vocabulary` and `Names`, Task 8 `Schema`;
  - `pub(crate) fn check_summary(behavior: &Behavior, predicates: &[&Predicate], answer: &SummaryAnswer) -> Result<Vec<SummaryCase>, Vec<Failure>>`, returning the checked cases (the caller computes `Summary.call`), where `SummaryAnswer` comes from Task 7. Task 5 defines it in `stage4/answer.rs` with only the fields this check reads: `cases: Vec<CaseAnswer { name: String, guard: String, reaches: Vec<String> }>`.

- The walk, done once per behavior:
  - one BDD variable per predicate of the behavior, in ID order;
  - a condition's true edge is taken under p and its false edge under ¬p;
  - the k-th `raises` edge from a node, in predicate-ID order with predicate-less edges last, is taken under r_k ∧ ¬r_1 … ¬r_{k−1}, and the normal successor under all of them negated; a predicate-less edge (a call node's) gets a hidden variable no guard can name;
  - `iterate` is taken under t and `done` under ¬t;
  - an edge back into a loop node goes to that loop's `done` target, so a loop counts as zero or one turn; back edges are found by one DFS from the behavior's entry, and nodes it cannot reach stay unreached;
  - `reach(n)` is the OR over incoming edges of `reach(from) ∧ edge condition`;
  - `feasible` is the OR of `reach` over the exit nodes, `to: None` included; each way of leaving through `to: None` (a return, a raise, each `raises` exception) is an exit of its own, so Agreement never lets one case merge paths that leave differently.

  Two rules differ from the spec's table as approved: Agreement covers call nodes as well as effects and exits, since a call carries its callee's effects; and Coverage exempts a node no feasible path reaches, since listing it would fail Agreement (9.2; the spec's Decisions).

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
     - `the_reference_summaries_pass_every_check`, over `examples/report-jobs/answers.jsonl` since Task 10 (`generate_report` takes 17 cases);
     - `a_condition_node_in_reaches_where_it_cannot_be_reached_fails_coverage`;
     - `a_gap_names_an_assignment_no_guard_allows_and_an_overlap_one_both_allow`, `a_raises_edge_with_no_predicate_is_a_variable_no_guard_can_name`, `a_behavior_with_no_predicates_has_one_path_its_messages_name_as_such` and `nested_loops_no_path_reaches_are_unreached_in_any_node_order`;
     - property `a_summary_from_the_full_partition_of_paths_always_passes`: proptest builds random small behaviors of at most 6 predicates, loops and effects with two `raises` edges included, makes one case per distinct path signature, and the brute-force 2^n oracle (M23) agrees with the BDD on `feasible`.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails, no module.

  2. Write `Reach::new` (biodivine-lib-bdd's `BddVariableSet` and `Bdd`) and `check_summary`, applying the checks table of the spec's Design. The otherwise case stands for `feasible ∧ ¬(g₁ ∨ … ∨ gₖ)`.

  3. Run `cargo test -p mental-mentalc && cargo machete`. Expected: passes.

  4. Update the docs listed above. Commit by the commit skill.

## Task 6: The term and name checks

`feat(mentalc): Check terms by anchor and names by footprint` (shortened to the commit hook's 50 characters)

- Files: change `mentalc/src/stage4/checks.rs`, create `mentalc/src/stage4/checks/words.rs`, change `mentalc/src/stage4/checks/tests.rs`; change `docs/glossary.md` (Footprint) and 9.2.
- Interfaces: consumes `Check`, `Failure` (Task 5), `Name` and `Term` (Task 4), and `Anchor::status` (`model/src/anchor.rs`). Defines `VocabularyAnswer { terms: Vec<TermAnswer { term, sense, path, quote }> }` in `stage4/answer.rs` as Task 5 did `SummaryAnswer`; Task 7 adds its schema. Produces:
  - `pub(crate) fn check_terms(answer: &VocabularyAnswer, kept: usize, system: &Id, call: &str, files: &[(String, String)]) -> Result<Vec<(Term, Anchor)>, Vec<Failure>>`. `call` is the answer's hash, which a `Term` records and the checker cannot compute; `kept` (added at the checkpoint review after Task 11) is how many leading terms are kept terms, so a kept term repeated word for word is that term. The anchor's `lines` are computed from the quote's first match in `path`, less one trailing newline; a quote found nowhere fails with `Vocabulary`. Term failures carry `case: None`.
  - `pub(crate) fn footprint(record: &Id, derived: &Mechanical) -> BTreeSet<String>`, giving slug words per 9.2's footprint list, which is broader than the spec's as approved: the values a transition writes, an entity's ports' footprints, what a required port's effects reach, a store's state variables for a port on that store, and the words of every record's own ID.
  - `pub(crate) struct Phrases`, with `Phrases::new(terms: &[Term], derived: &Mechanical)`: the phrases (slugs of terms and code names) some record's footprint holds, computed once per build.
  - `pub(crate) fn check_name(record: &Id, text: &str, phrases: &Phrases, derived: &Mechanical) -> Result<(), Failure>`.
- Steps:
  1. Write the tests:
     - `a_term_quoting_text_not_in_its_file_fails_the_vocabulary_check`;
     - `a_term_anchors_at_its_first_match`;
     - `a_name_mentioning_a_store_its_record_does_not_touch_fails_the_name_check`, e.g. the `get-report` port's name saying "S3";
     - `a_name_using_a_word_of_its_own_footprint_passes`;
     - `a_name_with_a_word_no_term_or_code_name_has_passes`;
     - `a_code_name_or_term_matches_only_as_its_whole_phrase`, `a_phrase_no_record_touches_passes`, `a_record_reading_a_store_may_name_its_state_variables`, `a_name_may_say_the_value_its_record_writes` and `a_named_target_is_a_code_name_by_its_literal`;
     - `plural_forms_are_not_matched`: pins the `shortcut:`;
     - `the_reference_names_and_terms_pass`.

     Run `cargo test -p mental-mentalc stage4::checks`. Expected: fails.

  2. Write the functions. Words are the `-`-separated parts of `slugify` output, and a phrase is a term's or a code name's slug (of a store, a field by its state variable's slug, or a port). A name says a phrase when the phrase's words stand in a row in the name's slug; a phrase is checked only when some record's footprint holds it, and then the record's footprint must hold it. Checking each word on its own, as first planned, failed good names ("Look at a report" on `at`).

  3. Run `cargo test -p mental-mentalc`. Expected: passes.

  4. Commit by the commit skill.

## Task 7: Tasks, prompts and answer schemas

`feat(mentalc): Render stage 4 tasks with their prompts and schemas`

- Files:
  - create `mentalc/src/stage4/task.rs`, `mentalc/src/stage4/answer.rs` (completing Task 5's), `mentalc/src/stage4/schema.rs`, `mentalc/prompts/system.md`, `mentalc/prompts/vocabulary.md`, `mentalc/prompts/name.md`, `mentalc/prompts/summarize.md`, `mentalc/prompts/repair.md`, `mentalc/prompts.lock`, and `mentalc/src/stage4/tests.rs` with insta snapshots;
  - change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md` and `docs/guidelines/mentalc.md` (C7 and C8 kept; C25's snapshots; the layout block says `mentalc/src/stage4/`).
- Interfaces: produces:
  - `pub enum Role { Vocabulary, Name, Summarize, Repair }`;

  - `pub struct Task { pub role: Role, pub subject: Vec<Id>, pub prefix: String, pub slice: String, pub schema: serde_json::Value, pub key: String, pub model: &'static str, pub effort: &'static str, pub tries: usize }`. `subject` is the system for the vocabulary, the record IDs for names, and the behavior for a summary. `tries` (added in Task 15) counts the unit's failed tries before the task, and `hash()` covers role, prefix, slice and `tries`, so each try is a task of its own; `unit_role()` and `about()` name the unit a repair is about.

  - `prefix` is the stable part: the system prompt, the template, the glossary slice and the schema text. `slice` is the unit.

  - `key`, per the spec's cache section, blake3 over length-prefixed parts:
    - a summary: `role ‖ prefix ‖ slice`, model and effort excluded; the anchors a task shows drop their `lines`, so a one-line edit elsewhere in a file does not re-key a summary;
    - a name: `"name" ‖ record id`; a task packing several records hashes `"name"` and each ID, which for one record is the per-name key;
    - the vocabulary: `"vocabulary" ‖ system id`.

  - A repair is its unit's `Task` with role `Repair` and a new slice (the unit's slice, `repair.md`, the failed answer and its failures); its key, prefix, schema, model and effort stay the unit's, so its accepted items go under the unit's key.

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

  - one render function per role: `render_vocabulary(system, derived, files, readme, kept)`, `render_names(records, derived, terms)`, `render_summary(behavior, derived, terms)` and `render_repair(unit, answer, failures)`, and `template(role) -> Template` for the ledger. The vocabulary's slice is the README, the entry points (routes among them), the stored classes with their fields and anchors, and each source file one of those anchors stands in, whole, so a term can quote any of its lines; `kept` (Task 11) lists the kept terms. A summary's slice has no callee summaries until a fixture calls between handlers. The glossary lines in a prefix are `word: sense`, so a moved anchor does not re-key summaries. `schema` also refuses maps and optional maps.
- Steps:
  1. Write the tests:
     - `every_schema_requires_every_field_and_has_no_integer`, over the three answer types;
     - `prompts_lock_matches_every_template`: `prompts.lock` holds each template's version and blake3;
     - `a_summary_key_ignores_model_and_effort_and_changes_with_one_byte_of_slice`;
     - `a_summary_key_ignores_the_line_numbers_of_its_anchors`;
     - `a_name_key_depends_only_on_the_record_id`;
     - snapshots `rendered_vocabulary_task`, `rendered_name_task`, `rendered_summary_task_for_generate_report` and `a_repair_appends_the_answer_and_its_failures_to_its_unit`, over the reference records;
     - the schema transform's refusals, one test each: a length bound, a numeric bound, a recursive type, a map, an optional map, an integer, an optional integer.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails.

  2. Write the types, the transform, the templates (`include_str!`) and `render`. Templates state the guard grammar, the otherwise case's empty guard, and that every ID must come from the slice.

  3. Run `cargo test -p mental-mentalc` and review the snapshots with `cargo insta review`. Expected: passes.

  4. Update 9.1 (three tasks, summaries without input classes, group to milestone 6) and 14.2's rows (milestone 4's tasks; characteristics in milestone 5; group in milestone 6). Commit by the commit skill.

## Task 8: The stage 4 state machine

`feat(mentalc): Run stage 4 as rounds of tasks with repairs`

- Files: change `mentalc/src/stage4.rs` and `mentalc/src/stage4/tests.rs`; change `model/src/diagnostic.rs` (three codes); change `docs/specification/09-llm.md` (9.2 and 9.3's state machine) and `docs/guidelines/mentalc.md` (C4: `accept` is pure and the driver writes the cache and ledger, with C3 folded in; C11: the cap is 3, fixed) and `docs/guidelines/README.md` (the index).
- Interfaces: consumes Tasks 4 to 7. Produces:
  - `pub struct Stage4`, with `pub fn new(system: &Id, derived: &Mechanical, files: &[(String, String)], readme: Option<&str>) -> Stage4` (`Mechanical` holds no system ID); a stage 3 with nothing to name or summarize asks nothing;
  - `pub fn ready_tasks(&self) -> Vec<Task>`: the vocabulary first; then one name task per record and the summaries, not yet ordered along calls (`shortcut:`); repairs in the round after their failure;
  - `pub fn pack(&self, open: Vec<Task>, size: usize) -> Vec<Task>` and `pub fn units(&self, task: &Task) -> Vec<String>` (added in Task 13): packing names `size` to a task is the driver's call, since a backend says how many names it asks at once;
  - `pub fn accept(&mut self, task: &Task, answer: &serde_json::Value) -> Accepted`, with `pub struct Accepted { pub items: Vec<(String, serde_json::Value)>, pub failures: Vec<Failure> }`, a struct and not the planned enum, since a packed names answer can pass some items and fail others. `items` maps each item's cache key to its own answer: a packed names answer is split per ID here. An extra ID costs no unit a repair; an answer off its schema fails `Check::Schema` and costs each listed unit one.
  - `pub fn recheck(&mut self, task: &Task, answer: &serde_json::Value) -> Vec<Failure>` (added in Task 11): a cached answer is checked like an answer, but one that fails counts no try.
  - `pub fn fail(&mut self, task: &Task, reason: &str) -> Accepted` for a refusal, `max_tokens` or `error_max_structured_output_retries`. It counts against the unit's tries and re-asks the same task.
  - `pub fn finish(self, asker: Asker) -> Result<Finished, Vec<Diagnostic>>`, with `pub struct Finished { pub names: BTreeMap<Id, Name>, pub summaries: BTreeMap<Id, Summary>, pub terms: Vec<(Term, Anchor)>, pub warnings: Vec<Diagnostic> }`, terms sorted by ID. `Err` carries one `summary-unchecked`, `name-unchecked` or `term-unchecked` per unit that failed 3 repairs; `asker` (`Build` or `Agent`, added in Task 15) picks the way out the message names. `warnings` holds `term-addition-unchecked` (Task 11).
  - `Code::NameUnchecked`, `Code::SummaryUnchecked` and `Code::TermUnchecked`, placed in byte order; Task 11 adds the warning `Code::TermAdditionUnchecked`.
  - `REPAIRS = 3`, so a unit gets 4 answers at most. A unit's kind is read from its ID (the system is the vocabulary, a behavior a summary, any other record a name). The held phrases (Task 6's `Phrases`) are computed once per `Stage4`.
- Steps:
  1. Write the tests, with answers hand-written in the test file:
     - `the_first_round_is_the_vocabulary_alone`;
     - `the_second_round_holds_every_name_and_every_summary`;
     - `a_failed_answer_becomes_a_repair_naming_the_check_and_assignment`: the repair's slice holds the failed answer and the failure;
     - `two_failures_then_a_right_answer_succeeds`, `three_failures_then_a_right_answer_succeeds` and `four_failures_give_summary_unchecked`: at, just below and just above the cap, counted in failed answers as F7 counts them;
     - Review Focus 3: `a_packed_answer_missing_a_name_repairs_only_that_name`, and `an_extra_id_in_a_packed_answer_fails_the_ids_check`;
     - `a_refusal_counts_against_the_cap`;
     - `a_record_named_twice_fails_the_ids_check`, `a_wrong_name_is_repaired_and_after_its_last_repair_gives_name_unchecked`, `an_answer_off_its_schema_fails_the_schema_check_and_is_repaired`, `a_vocabulary_failing_its_last_repair_gives_term_unchecked_and_asks_nothing_more` and `a_stage_with_nothing_to_name_or_summarize_asks_nothing`;
     - the bugs a driver could make, each a panic: `finishing_before_the_last_round_is_a_bug`, `an_answer_to_a_unit_already_accepted_is_a_bug`, `a_name_task_before_the_vocabulary_is_a_bug`.

     Run `cargo test -p mental-mentalc stage4`. Expected: fails.

  2. Write `Stage4`. The state is the set of open units with their attempt counts and the accepted items. A name's unit is its record. `finish` orders the maps by ID. A first draft that kept the terms of a failed vocabulary within one build was deleted in review (it burned tries for no checked gain); the kept terms of an earlier build came in Task 11. Guideline C3 (plan and apply) was folded into C4, which this design contradicted.

  3. Run `cargo test -p mental-mentalc`. Expected: passes.

  4. Update the docs listed above, and add the three codes to 9.2. Commit by the commit skill.

## Task 9: The cache and the ledger

`feat(mentalc): Cache accepted answers and log every call`

- Files: create `mentalc/src/cache.rs`, `mentalc/src/cache/tests.rs`, `mentalc/src/ledger.rs` and `mentalc/src/ledger/tests.rs`; change `docs/specification/09-llm.md` (9.4: summaries keyed by content minus model and effort; names and terms by record ID) and `docs/guidelines/mentalc.md` (C12: the spec's key; C13: a corrupt entry is exit 2, not a miss; C15 kept).
- Interfaces: produces:
  - `pub fn canonical(answer: &serde_json::Value) -> (String, String)`, returning `(canonical JSON, blake3 hex)`.

  - `pub struct Cache`, with `pub fn open(mental: &Path) -> Cache` and:
    - `get(&self, key: &str) -> Result<Option<serde_json::Value>, CacheError>`;
    - `put(&self, key: &str, answer: &serde_json::Value) -> Result<String, CacheError>`, which returns the answer hash;
    - `keep(&self, answer: &serde_json::Value) -> Result<String, CacheError>`, which stores a raw answer by its hash with no entry, so every answer, a failed one included, is kept; the driver's order is keep, append the ledger line, put;
    - `answer(&self, hash: &str) -> Result<serde_json::Value, CacheError>` (added in Task 15), which reads a kept answer a ledger line names.

    An answer is stored once at `.mental/answers/<hash>.json`. The entry `.mental/cache/<key>.json` holds `{"answer":"<hash>"}`. Each write goes to a temp file in the same directory, synced to the disk, then a rename; a failed write removes its temp file. `CacheError` is `Unusable` (an entry that does not read, or names an answer missing or no longer hashing to its name), `Lost` (an answer a ledger line names that does not read, Task 15) or `Unwritable`.

  - `pub struct Ledger`, with `pub fn open(mental: &Path) -> Result<Ledger, LedgerError>`, which reads the lines and fails on a torn last line, `pub fn lines(&self) -> &[Line]`, and `pub fn append(&mut self, line: &Line) -> Result<(), LedgerError>`, one `write_all` per line, then `sync_data`; it asserts a finite `cost_usd`, since NaN would write `null` and read back as a torn line.

  - `pub struct Line { role, backend, model, model_known_by: "reported" | "requested", template: {name, version, hash}, task: String, units: Vec<String>, answer: Option<String>, items: Vec<{key, answer}>, records: Vec<Id>, checks: Vec<{check, failure}>, tokens: {input, cached, output}, cost_usd: f64 }`. `units` lists the key of each unit the call asked, so a packed call counts a try for each; `items` gives each accepted item's key and the hash of its own part, so a split name's `call` names a hash the ledger holds (F13); `checks` lists failures only (`passed` was dropped in Task 11, as `accept` returns only failures); `task` is the hash of the task as asked (Task 15; the field held the unit key until then).

  - No `attempts` method: Task 9 wrote one, and Task 11 deleted it for one try counter per build in `Stage4`; under `agent` (Task 15) tries are read from `lines()`.

  - `CacheError` and `LedgerError` name the path and the fix: "delete `<path>` and build again" for a cache entry; for the ledger, "remove that line", since deleting the ledger loses the audit and the try counts.
- Steps:
  1. Write the tests:
     - Review Focus 1: `answers_differing_only_in_whitespace_and_key_order_hash_the_same`;
     - `a_put_then_get_returns_the_answer`;
     - `a_corrupt_entry_is_an_error_naming_its_path`;
     - `a_missing_answer_file_is_an_error_naming_its_path`;
     - `a_failed_write_leaves_no_entry_and_no_partial`, `a_failed_answer_write_leaves_no_entry_and_no_answer` and `a_failed_rename_leaves_the_place_as_it_was`;
     - `a_kept_answer_is_stored_by_its_hash_with_no_entry`, `a_lost_answer_is_an_error_naming_it` and `an_answer_that_no_longer_hashes_to_its_name_is_an_error_naming_it`;
     - `a_torn_last_line_is_an_error_naming_the_ledger` and `a_line_that_does_not_read_is_an_error_naming_its_number`;
     - `append_writes_one_whole_line`, `a_failed_append_is_an_error_naming_the_ledger`, `a_failed_sync_is_an_error_naming_the_ledger` (a symlink to `/dev/null`, unix only) and `a_cost_that_is_not_a_number_is_a_bug`.

     Run `cargo test -p mental-mentalc cache ledger`. Expected: fails.

  2. Write both modules (their Exceptions rows exist).

  3. Run `cargo test -p mental-mentalc && cargo clippy --all-targets --no-deps -- -D warnings`. Expected: passes.

  4. Update the docs listed above. Commit by the commit skill.

## Task 10: Report-jobs' stage 4 reference and answers

`feat(examples): Write report-jobs' stage 4 by hand`

- Files: create `examples/report-jobs/answers.jsonl` and `examples/report-jobs/model/term.jsonl`; change the reference `entity.jsonl`, `port.jsonl`, `state_var.jsonl`, `predicate.jsonl`, `move.jsonl`, `behavior.jsonl` and `anchors.jsonl`; change `model/tests/reference.rs` (the new kinds' canonical form and anchors), `mentalc/src/stage4/tests.rs` and `mentalc/src/stage4/checks/tests.rs` (both read `answers.jsonl` through one loader, which refuses a repeated role and subject; the answers written in Rust before are deleted), and `extract/tests/mechanical.rs` and `extract/tests/sites.rs` (stage 3 comparisons clear names and summaries on the reference side only, since stage 3 never writes them).
- Interfaces: consumes `Stage4` (Task 8), the answer types (Task 7) and `canonical` (Task 9). Produces the replay line format: one JSON object per line, `{"role":"vocabulary|name|summarize","subject":[<ids>],"answer":{…}}`. A names line holds one name.
- Steps:
  1. Write the answers:
     - the vocabulary;
     - 53 names: 5 entities, 15 ports, 2 state variables, 25 predicates and 6 moves;
     - 6 summaries, each case's `reaches` written from the behavior graph.

     Then write the expected records, in the reference model, apart from `answers.jsonl`. A record's `call` is the canonical hash of its answer. The names and summaries are the same text as the answers, so the test proves that the pipeline reproduces the files, not that the names are good.

  2. Write `r5_the_reference_answers_pass_and_give_the_reference_records` in `mentalc/src/stage4/tests.rs`. It loads the reference stage 3 JSONL and `answers.jsonl`, answers each round of `Stage4` from the file, and asserts that `finish` returns names, summaries and terms equal to the reference records. Run `cargo test -p mental-mentalc stage4`. Expected: passes. A mismatch is fixed by reading the code again, or, for a bug, at its root with a test.

  3. Run `cargo test -p mental-model --test reference`. Expected: passes.

  4. Commit by the commit skill.

## Task 11: The round driver, `replay`, and the CLI

`feat(mentalc): Run stage 4 in build with --llm and --offline`

- Files:
  - create `mentalc/src/rounds.rs`, `mentalc/src/backend.rs`, `mentalc/src/backend/replay.rs` and `mentalc/tests/stage4.rs`;
  - change `mentalc/src/lib.rs`, `mentalc/src/build.rs` (and `build/tests.rs`), `mentalc/src/cli.rs`, `mentalc/src/main.rs`, `mentalc/src/repo.rs` (reads the root `README.md` when present, and only when stage 4 runs, so a README that is not UTF-8 leaves stages 1 to 3 their own diagnostics), `mentalc/tests/run.rs`, `mentalc/tests/cli.rs` (`FILES` gains `model/term.jsonl`) and `mentalc/tests/report_jobs.rs` (every build passes `--llm replay=answers.jsonl`);
  - change `model/src/diagnostic.rs` (`term-addition-unchecked`), `mentalc/prompts/vocabulary.md` and `mentalc/prompts.lock` (the kept terms);
  - change `CONTRIBUTING.md` (Exceptions: `mentalc/src/backend/replay.rs`, `clippy::disallowed_methods`, reads the replay file), `docs/specification.md` (4.1: `--llm` and `--offline`), `docs/specification/09-llm.md` (9.3: `replay` split from `--offline`; packing is transport), `docs/guidelines/mentalc.md` (C20 and C24: a replay file keyed by role and subject; the layout block) and `CHANGELOG.md`.
- Interfaces: consumes `Stage4` (Task 8), `Cache` and `Ledger` (Task 9), and the replay line format and `answers.jsonl` (Task 10). Produces:
  - `pub trait Backend { fn name(&self) -> &'static str; fn pack(&self) -> usize { 1 } fn answer(&mut self, round: &[Task]) -> (Vec<Attempt>, Result<(), BackendError>); }`, in the form Task 13 gave it: Task 11 wrote `answer` as `Result<Vec<Attempt>, BackendError>`, which threw away the calls a round made before an error; `pack` is how many names the backend asks in one call;

  - `pub struct Attempt { pub task: String, pub outcome: Outcome, pub tokens: Tokens, pub cost_usd: f64, pub model: Option<String> }`, `task` being the task's key and `model` `None` when the backend did not report one (the ledger then says `requested`), with `pub enum Outcome { Answered(serde_json::Value), Failed(String) }`;

  - `pub struct BackendError(pub String)`, whose message names the fix;

  - `pub fn rounds::run<'b, B: DerefMut<Target = dyn Backend + 'b>>(stage: Stage4, open_backend: Option<impl FnOnce() -> Result<B, BackendError>>, cache: &Cache, ledger: &mut Ledger) -> anyhow::Result<Ran>`, with `pub struct Ran { pub outcome: Result<Finished, Vec<Diagnostic>>, pub asked: Asked }`, `Asked` holding the counts of the stage 4 line. `open_backend` is `None` under `--offline`, and is called at the first task the cache cannot settle (the lazy open came in Task 13; Task 11 took `backend: &mut dyn Backend, offline: bool`). It is public so `tests/stage4.rs` drives it from the reference JSONL with a scripted backend.

    Per round, per task:
    - a cache hit is re-checked through `Stage4::recheck`; a hit that fails is an explained miss, restores its unit and counts no try;
    - misses go to the backend, or are exit 2 under `offline`;
    - attempts are matched to the round's tasks in order; each answered attempt is kept (`Cache::keep`), appends a ledger line, then `put`s each accepted item; the attempts before a `BackendError` are recorded before exit 2.
    - One try counter, `Stage4`'s, counts per build; `Ledger::attempts` is deleted.

  - `pub struct Replay`, with `Replay::open(path) -> Result<Replay, BackendError>`. It reads Task 10's line format, and a miss is a `BackendError` naming the role, the subject and the file.

  - `pub enum Llm { Agent, Driven(Driven) }` with `pub enum Driven { AgentCli, Api, Replay(PathBuf) }`, parsed from `--llm`, default `agent-cli` (Task 11 wrote one flat enum; Task 15 split out the backends `build` drives). `Build { json: bool, llm: Llm, offline: bool }`.

  - `pub struct Env { pub home: PathBuf, pub path: Option<OsString>, pub api_key: Option<String> }`, and `run(cli: &Cli, dir: &Path, env: &Env, input: &mut dyn Read, out: &mut dyn Write)`, `input` being stdin for `task submit` (added in Task 15). Every caller is migrated, and the `home` parameter is removed.

  - `build::build` returns `Built` with `stage_three: Option<StageThree>` (the system, stage 3 and the files). `pub(crate) fn Built::finish(&mut self, stage_four: Result<Finished, Vec<Diagnostic>>)` renders the 8 stage 3 files with names and summaries, and writes `model/term.jsonl`, the terms' anchors and the warnings. With `Err`, it writes the stage 3 files bare, removes `term.jsonl` and adds the diagnostics. A stage 3 with nothing to name asks nothing and writes an empty `term.jsonl`.

  - The stage 4 line printed after the stage 3 line: `stage 4: tasks N, from the cache N, calls N, repairs N, tokens N, cost $X.XX`; `repairs` counts every call after a unit's first, a retry after a refusal included.

  - Kept terms (the spec's Design): a cached vocabulary that fails its recheck keeps the terms whose anchors hold, shown to the vocabulary task in a `<kept-terms>` block (`prompts.lock` bumped), which asks only for additions. When the additions fail their last try, the kept terms alone are accepted and cached, with the new warning `Code::TermAdditionUnchecked` (`term-addition-unchecked`, exit 0) naming the cache entry to delete to ask for more (the spec's Decisions).

  - Until Tasks 13 to 15, `agent-cli`, `agent` and `api` return a `BackendError` naming the task that builds them, under `shortcut:` notes; `api` checks `ANTHROPIC_API_KEY` first. That is wiring, and Tasks 13 to 15 replace it.
- Steps:
  1. Write `mentalc/tests/stage4.rs` with a scripted `Backend` that serves answers per (role, subject) from a list, and can fail chosen attempts:
     - `r5_the_reference_answers_build_the_reference_stage_4`, through `Replay` over `answers.jsonl` (a names task is answered from one-name lines, a repair from its unit's line, and a repeated line is refused);
     - `a_build_counts_the_tokens_and_cost_of_every_call`;
     - `two_failures_then_a_right_answer_build`, `three_failures_then_a_right_answer_build` and `four_failures_exit_1_with_summary_unchecked_and_no_term_file` (F7);
     - `a_second_build_offline_calls_nothing_and_writes_the_same_bytes`;
     - `a_changed_handler_asks_only_its_summary_again_and_keeps_every_passing_name`;
     - `a_change_that_fails_a_name_asks_only_that_name`;
     - `a_cached_answer_failing_its_checks_is_an_explained_miss`;
     - `a_miss_under_offline_exits_2_naming_role_and_subject` and `a_failing_cached_answer_under_offline_exits_2_naming_it`;
     - `a_corrupt_entry_exits_2_naming_it` (F12);
     - `the_ledger_has_a_line_per_call_and_every_call_field_names_an_answer_in_it` and `a_torn_ledger_exits_2_naming_it` (F13);
     - Review Focus 4: `a_failed_cache_write_exits_2_and_a_rerun_asks_once_more`.

     In `mentalc/tests/cli.rs`: `a_cached_answer_failing_on_changed_code_is_noted_and_asked_again`, `a_summary_failing_four_times_writes_stage_three_bare_and_no_terms`, `a_readme_that_is_not_utf8_fails_the_tool_at_stage_4` and `a_readme_that_is_not_utf8_leaves_stage_1_its_diagnostics`. In `mentalc/src/stage4/tests.rs`, for kept terms: `four_failing_additions_settle_the_vocabulary_on_its_kept_terms`, `a_refused_last_try_settles_the_vocabulary_on_its_kept_terms`, `a_cached_answer_that_fails_counts_no_try`, and from the checkpoint review `a_whole_vocabulary_that_fixes_a_kept_vocabulary_is_accepted_whole` and `a_term_with_a_kept_terms_id_and_other_words_fails_the_vocabulary_check`.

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
  1. Write `r5_every_failed_call_is_repaired_or_reported`, over a cut-down stage 3 (`get_report` alone, 3 calls) so the loop stays fast. Count the calls of a clean build. Then, for every k from 1 to that count, wrap the scripted backend in a `Countdown` that fails call k four ways, and assert the exact outcome of each, not one of three:
     - as `Outcome::Failed`: the build succeeds with one repair more, one ledger line per call;
     - as a `BackendError` at the call: exit 2 after k - 1 recorded calls, and a rerun asks only the calls from k on;
     - lost from a round the backend otherwise answers, then a `BackendError` (Task 14's batch with an errored request): the other answers are recorded, and a rerun asks the lost call and what follows;
     - answered with its round, then a `BackendError` (a results line that does not read): every answer is recorded, and a rerun asks only what follows.

     Each case checks that every cache entry has its ledger line. The plan asked only that each build succeed, end in exit 1 with the bare files, or end in exit 2 with the files untouched; review found that let a refused call skip its ledger line, so each case now asserts its own outcome. The last two cases came with Task 14.

  2. Run `cargo test -p mental-mentalc --test stage4 r5_every`. Expected: passes. If it fails, fix the root cause in `rounds.rs` in this commit, with a test of its own.

  3. Commit by the commit skill.

## Task 13: The `agent-cli` backend

`feat(mentalc): Answer tasks with headless Claude Code`

- Files: create `mentalc/src/backend/agent_cli.rs` and `mentalc/tests/agent_cli.rs` (with a fake `claude` script written into a temp dir); change `mentalc/src/backend.rs`, `mentalc/src/rounds.rs` and `mentalc/src/stage4.rs` (the lazy open, the `answer` contract, `pack` and `units`), `mentalc/src/lib.rs`, `mentalc/tests/stage4.rs` and `mentalc/tests/cli.rs`, `Cargo.toml`, `mentalc/Cargo.toml` and `docs/alpha/dependencies.md` (`tempfile` becomes a normal dependency of mentalc), `CONTRIBUTING.md` (Exceptions: `mentalc/src/backend/agent_cli.rs`, `clippy::disallowed_methods`, spawns `claude` and makes its temp directory), `docs/specification/09-llm.md` (9.3: `--model`, packing), `docs/guidelines/mentalc.md` (C5 kept; C6's "model IDs from config" now fixed in code, and refusals are a failed attempt) and `CHANGELOG.md`.
- Interfaces: consumes `Backend`, `Attempt` and `Env::path` (Task 11). Produces `pub struct AgentCli`, with `AgentCli::new(path: Option<&OsStr>) -> Result<AgentCli, BackendError>` and `with_limit(Duration)`. It takes the first executable `claude` on the given `PATH`, made absolute, and spawns it by that path with the same `PATH`; `HOME` and the rest of the environment pass through, as `claude` reads its sign-in from them.
  - Changes to Task 11's interfaces, made here:
    - the backend opens lazily: `rounds::run` takes `open_backend: Option<impl FnOnce() -> …>` and calls it at the first task the cache cannot settle, so a cached build needs no `claude`;
    - `Backend::answer` returns `(Vec<Attempt>, Result<(), BackendError>)`, so the calls made before a backend stops are recorded;
    - `Backend::pack()` (default 1) says how many names a call asks; `AgentCli` packs 25, a constant in code, and the driver packs through `Stage4::pack(open, size)` and counts each packed unit's try through `Stage4::units`.
  - Each call:
    - `claude -p --tools "" --no-session-persistence --setting-sources "" --strict-mcp-config --disable-slash-commands --model <id> --output-format json --system-prompt <prefix> --json-schema <schema>`, with the slice on stdin; no `--bare`, which would skip the sign-in a subscription needs, and no effort flag, which `claude -p` does not take (the requested effort is recorded but not sent);
    - stdin, stdout and stderr are temp files, so a large answer cannot block on a pipe; the working directory is a fresh `tempfile::TempDir`.
  - The result is parsed as `{is_error, subtype, result, stop_reason, structured_output, usage, total_cost_usd, modelUsage}`, other fields allowed; the model is the single key of `modelUsage`, else `None`:
    - a `stop_reason` of `refusal` or `max_tokens`, `error_max_structured_output_retries`, or no structured output is `Outcome::Failed`;
    - an error result whose `result` text asks for `/login` is a `BackendError` quoting it and saying "run `claude` and `/login`, or pass `--llm api`"; the planned `no_credential` subtype does not exist in `claude`'s output;
    - any other error result is a `BackendError` quoting its subtype and text;
    - past 10 min, the process is killed and the `BackendError` names the task and the limit.
- Steps:
  1. Write the tests, with fake scripts that answer, exit non-zero, print malformed output, or hang:
     - `the_flags_the_empty_directory_and_the_schema_are_as_specified`: the fake records argv and cwd; the cwd is empty and outside the repository;
     - `a_recorded_result_is_parsed_into_an_answer_with_tokens_and_cost`;
     - `no_credential_is_a_backend_error_naming_login`, `an_answer_mentioning_login_is_an_answer` and `another_error_result_is_a_backend_error_quoting_it`;
     - `a_result_naming_no_single_model_reports_none`;
     - `a_run_past_the_limit_is_killed_and_names_the_task`, with the limit injectable in the test through `AgentCli::with_limit`;
     - `malformed_output_is_a_backend_error`;
     - `structured_output_retries_are_a_failed_attempt`, `a_refusal_or_the_token_limit_is_a_failed_attempt` and `a_result_with_no_structured_output_is_a_failed_attempt`;
     - `a_claude_found_on_a_relative_path_runs_from_any_folder`, `a_claude_that_is_not_executable_is_skipped`, `a_claude_that_cannot_be_run_is_a_backend_error_naming_it` and `no_claude_on_the_path_is_a_backend_error_naming_the_install`;
     - `a_stop_partway_keeps_the_attempts_before`;
     - in `mentalc/tests/cli.rs`: `r9_no_claude_on_the_path_exits_2_naming_the_install`, `r9_api_without_a_key_exits_2_naming_anthropic_api_key` (Task 14 keeps it), `a_claude_not_signed_in_exits_2_naming_login`, `a_build_answers_through_claude_packing_the_names`, `an_offline_build_opens_no_backend`, `a_cached_build_needs_no_claude` and `a_build_with_nothing_to_ask_needs_no_claude`;
     - in `mentalc/tests/stage4.rs`: `a_packed_call_missing_a_name_repairs_only_that_name` and `an_extra_id_in_a_packed_call_fails_visibly_and_repairs_nothing`.

     Run `cargo test -p mental-mentalc --test agent_cli`. Expected: fails.

  2. Write `AgentCli`, and replace Task 11's wiring error for `agent-cli`.

  3. Run `cargo test -p mental-mentalc`. Expected: passes.

  4. Update the docs listed above. Commit by the commit skill.

## Task 14: The `api` backend

`feat(mentalc): Answer a round as one Message Batch`

- Files: create `mentalc/src/backend/api.rs` and its unit tests `mentalc/src/backend/api/tests.rs`, and change `mentalc/src/backend.rs` and `mentalc/src/lib.rs`; create `mentalc/tests/api.rs` (a local `std::net::TcpListener` server that records requests); change `Cargo.toml`, `mentalc/Cargo.toml`, `docs/alpha/dependencies.md` (`ureq`), `docs/specification/09-llm.md` (9.3), `docs/guidelines/mentalc.md` (C6: refusals and `max_tokens` are failed attempts, not a `BackendError`) and `CHANGELOG.md`.
- Interfaces: consumes `Backend` and `Env::api_key`. Produces `pub struct Api`, with `Api::new(key: Option<&str>, base: &str) -> Result<Api, BackendError>`, `with_polls(every: Duration, at_most: u32)` and `with_timeout(Duration)` for the tests. `base` is `https://api.anthropic.com` from `lib.rs`, passed through `backend::open(driven, dir, env, base)`, and the server's address in the tests. A key that is missing or cannot be sent as a header is the error before any call. The client uses no proxy (`mentalc` reads its environment only in `main.rs`) and follows no redirect, so the key never leaves for another host. `Api` keeps `pack()` at 1: a batch already sends every task of a round at once.
  - Each round is one `POST /v1/messages/batches`, with one request per item. Each request has:
    - `model` and `output_config: {effort, format: {type: "json_schema", schema}}`;
    - `system: [{type: "text", text: prefix, cache_control: {type: "ephemeral"}}]`;
    - `messages: [{role: "user", content: slice}]`;
    - `max_tokens: 16000`;
    - `custom_id` = the task key.
  - Then `GET /v1/messages/batches/{id}` every 60 s until `processing_status` is `ended`, at most 25 h (an hour past the batch's 24 h expiry, so an expired batch's results are read), then a `BackendError`. The interval and the count are injectable for tests.
  - Then the `results_url` JSONL, fetched only when it starts with `{base}/`, keyed by `custom_id`, never by position:
    - every task that is `errored`, `canceled`, `expired` or has no line, and every line that does not read, names an unknown task or repeats one, goes into one `BackendError` naming the batch, returned with the attempts of the tasks that succeeded, so their answers are recorded;
    - `stop_reason` `refusal` or `max_tokens` is `Outcome::Failed`;
    - an answer that does not parse as JSON is a `BackendError` naming what was asked.
  - Retries: a create only on 429 and 529, since after a timeout or a dropped connection the batch may exist; a poll or a results read also on 408, 409, 5xx and transport errors; `x-should-retry` decides over the status, but cannot make a create repeatable; the wait is `retry-after`, else 1 s then 2 s, never longer than a poll; at most 2 retries.
  - Cost comes from fixed list prices per MTok at the batch rate (half):
    - Haiku 5.5: $0.10 in and $0.50 out, and $0.50 in and $2.50 out above 100K prompt tokens; cache reads at 0.1 of input;
    - Sonnet 5.5: $2 in and $10 out; cache reads at 0.05 of input;
    - a cache write at 1.25 of input, on both. A task for a model with no price is the error before any call.
- Steps:
  1. Write the tests:
     - `each_request_has_the_schema_cache_control_on_the_prefix_and_its_task_kinds_model`;
     - `results_are_matched_by_custom_id`;
     - `a_429_with_retry_after_is_retried_at_most_twice_then_exits_2_naming_the_status`;
     - `a_401_exits_2_naming_the_key`;
     - `an_errored_result_exits_2_naming_the_batch`;
     - `a_refusal_is_a_failed_attempt`;
     - `a_create_timeout_is_a_backend_error_at_once` and `a_dropped_create_is_not_sent_again`;
     - `a_transport_error_on_a_poll_or_a_read_is_retried_twice`, `x_should_retry_decides_over_the_status`, `a_retry_with_no_retry_after_backs_off_a_second_then_two` and `a_retry_waits_no_longer_than_a_poll`;
     - `a_batch_is_polled_until_it_ends_at_most_the_polls_given` and `polls_wait_the_interval_between_them`;
     - `a_batch_that_loses_a_task_gives_the_others_with_its_error` and `a_results_line_that_does_not_read_is_named_and_the_others_kept`;
     - `a_body_cut_short_is_a_transport_error` and `a_malformed_answer_exits_2_naming_what_was_asked`;
     - `results_elsewhere_are_never_fetched` and `a_redirect_is_never_followed`;
     - `a_task_for_an_llm_with_no_price_is_the_error_before_any_call` and `a_key_that_is_missing_or_cannot_be_sent_is_the_error`;
     - in `api/tests.rs`: `a_request_is_retried_only_where_the_status_or_the_api_allows` and `a_call_costs_its_tokens_at_the_batch_rate`.

     No CLI test drives `--llm api` against the local server, as `lib.rs` fixes `base`; the CLI keeps `r9_api_without_a_key_exits_2_naming_anthropic_api_key` and `an_api_key_that_is_not_utf8_exits_2_naming_it`.

     Run `cargo test -p mental-mentalc --test api`. Expected: fails.

  2. Write `Api`, and replace Task 11's wiring error for `api`.

  3. Run `cargo test -p mental-mentalc && cargo machete`. Expected: passes.

  4. Update the docs listed above. Commit by the commit skill.

## Task 15: The `agent` backend: `task next` and `task submit`

`feat(mentalc): Hand out stage 4 tasks to a coding agent`

- Files: change `mentalc/src/cli.rs`, `mentalc/src/lib.rs`, `mentalc/src/main.rs` (stdin), `mentalc/src/rounds.rs`, `mentalc/src/backend.rs`, `mentalc/src/cache.rs`, `mentalc/src/ledger.rs` and `mentalc/src/stage4/task.rs`, with their tests, and `mentalc/tests/run.rs`; create `mentalc/tests/agent.rs`; change `docs/specification.md` (4.1), `docs/specification/09-llm.md` (9.3: the MCP form moves to milestone 7), `docs/specification/14-version-one.md`, `docs/guidelines/mentalc.md` and `CHANGELOG.md`.
- Interfaces: consumes `Stage4`, `Cache`, `Ledger` and `rounds` (Tasks 8, 9 and 11). Produces:
  - `Command::Task { action: TaskAction }` with `TaskAction::{Next { json: bool }, Submit { task: String, json: bool }}`; `--json` came in a later commit of this task.
  - A task is named by its hash (`Task::hash()`, over role, prefix, slice and the unit's failed tries), not by its cache key: the key is the unit's, the same for each try, so a resent answer could not be told from a new try (Review Focus 5). `Task` gains `tries`, and the ledger's `task` field holds this hash in place of the unit key.
  - `rounds::settle(stage, cache, lines) -> Settled { stage, open, asked }` replays the cache into `Stage4` and counts each unit's tries from the `agent` lines since its last acceptance that name a task the unit is asked now. A line to an older task (its code changed) counts none; a line whose answer passes the checks now is stale and counts none; a line with no answer counts a try. `rounds::from_cache` and `rounds::record` (keep, append, put) are split out of `run` and shared with it. `Cache::answer` reads a kept answer a line names, and a missing one is `CacheError::Lost`.
  - `task next` runs stages 1 to 3, settles, and prints the first open task: as text (`task <hash>`, `role:`, `subject:`, how to submit, then the prompt), or with `--json` as one line `{task, role, subject, prompt, schema}`. With none open, it prints that no task is open and to run `mentalc build --llm agent`; with `--json`, `{"task": null, "message": …}`.
  - `task submit <task>` reads the answer from stdin (stdin that is not JSON is exit 2 and counts no try), records it as the round driver does with `backend: "agent"`, and prints the task open next, the submitted unit's repair first. A hash that is not open (answered, already tried, out of tries, or asked anew since its code changed) is exit 2 naming `mentalc task next`, and writes nothing.
  - `build --llm agent` reads only the cache and the ledger. A task left open is exit 2 naming the open task count and `mentalc task next`; a unit out of tries is exit 1, and `finish(Asker::Agent)` names the way out: remove the unit's ledger lines to ask it anew. No reset command (the spec's Decisions).
- Steps:
  1. Write the tests over the report-jobs fixture setup from `mentalc/tests/cli.rs`, or the slow env if stage 3 needs it; check which first:
     - `next_returns_the_first_unanswered_task`;
     - `a_wrong_answer_returns_its_repair`;
     - `submitting_the_reference_answers_one_by_one_then_building_matches_replay`;
     - Review Focus 5: `a_submit_for_a_task_no_longer_open_names_task_next` and `an_answer_sent_again_to_an_answered_repair_counts_nothing`;
     - tries: `tries_are_counted_across_processes`, `a_task_answered_twice_at_once_counts_one_try`, `a_line_with_no_answer_counts_a_try`, `a_changed_input_resets_the_count`, `tries_before_an_acceptance_count_none`, `another_backends_tries_count_none`, `a_failed_line_that_passes_now_is_asked_again` and `removing_a_units_lines_asks_it_anew`;
     - `a_task_that_is_a_path_or_a_cache_key_writes_nothing`, `an_answer_for_the_wrong_schema_is_a_failed_try` and `stdin_that_is_not_json_counts_no_try`;
     - `building_with_a_task_open_names_task_next`, `a_lost_failed_answer_names_the_fix`, `with_nothing_to_ask_no_task_is_open` and `a_build_that_stops_before_stage_four_has_no_task`;
     - in `mentalc/tests/cli.rs`: `task_next_prints_the_open_task` and `task_submit_prints_the_next_task`;
     - in `mentalc/tests/report_jobs.rs`, under `RUN_SLOW_TESTS`: `f11_report_jobs_answers_submitted_one_by_one_build_as_replay`, which compares the whole `.mental/` cache too.

     Run `cargo test -p mental-mentalc --test agent`. Expected: fails.

  2. Write the two commands and the `agent` build path. The state lives only in the cache and the ledger.

  3. Run `cargo test -p mental-mentalc`. Expected: passes.

  4. Update the docs listed above. Commit by the commit skill.

## Task 16: The live determinism test

`test(mentalc): Build report-jobs twice with headless Claude Code`

- Files: change `mentalc/tests/report_jobs.rs`, `CONTRIBUTING.md` (Exceptions: `mentalc/tests/report_jobs.rs::r9_*`, heavy tests always in CI, runs only under `RUN_LLM_TESTS` since it spends tokens) and, once the live run is done, `docs/findings.md` (the measured build: calls, repairs, tokens, cost, wall time).
- Interfaces: consumes `AgentCli` (Task 13).
- Steps:
  1. Write `r9_agent_cli_builds_are_deterministic`, which runs only when `RUN_LLM_TESTS` and `RUN_SLOW_TESTS` are set. It builds report-jobs with the default backend into a fresh `.mental/`, with `ANTHROPIC_API_KEY` removed so only `claude` can answer, then builds again. Both builds exit with the same code, the second build's stage 4 line shows `calls 0`, and every file under `.mental/` but `calls.jsonl` (the model, the cache and the kept answers) is byte-identical. It prints what each build printed, its exit code and its wall time.
  2. Run `cargo test -p mental-mentalc --test report_jobs`. Expected: passes, and the test is skipped without the variables.
  3. With the user's yes, since it spends tokens on a subscription, run `RUN_SLOW_TESTS=1 RUN_LLM_TESTS=1 cargo test -p mental-mentalc --test report_jobs r9_`. Record the stage 4 line and the wall time in `docs/findings.md`. If it fails a check that the hand-written answers pass, record that as a finding, not a fix to the check. Done 2026-12-09 with the owner's yes, once: it passed, and [findings, section M](../../../findings.md#m-stage-4-by-agent-cli-on-report-jobs) records both builds.
  4. Commit by the commit skill.
