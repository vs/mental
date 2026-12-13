# Milestone 7: debugger: plan

Status: approved by the user on 2026-12-13, built by autopilot, in a worktree
Spec: specification.md · Research: research.md

Goal: a person in the terminal and an agent through MCP step one witness together (R8). Tasks 1 to 3 make `mentalvm`'s stepping, levels and search reachable from another crate. Tasks 4 to 12 build `mentaldbg` in vertical slices: each adds its actions' `Action` variants to the journal, their behavior to `session.rs`, their definitions to `command.rs` and their first reader in `cli.rs`, since G2 keeps every module `pub(crate)` and `dead_code` counts no test as a reader. Tasks 13 to 15 add the MCP server, the task tools and the terminal, the last with R8's acceptance. Every `mentaldbg` task builds on Task 4's crate and Task 5's session; Tasks 7 to 12 depend only on what their Interfaces name.

## Global constraints

- The journal is `.mental/session.jsonl`, one entry per line `{"seq", "by", "action"}`; the lock is `.mental/session.lock`, `File::try_lock`, retried for 5 s; a journal line is never truncated or rewritten.
- `by` is `person` for the terminal and the one-shot command, `agent` for an MCP call.
- Exit codes: 0 done; 1 when a `continue` holds no breakpoint ahead, or a moving action lands on the step that ends the run in a violation; 2 an error. The terminal exits 0 on `quit` or end of input.
- Every listing (`ls`, `history`, `notes`, `choices`, `state`'s rows and activations, `search`'s violations) takes `limit`, default 50, and gives a `cursor` when more remain.
- MCP: stdio, one JSON-RPC 2.0 message a line, protocol `2025-11-25`; -32700 for a line that is not JSON, -32601 for an unknown method; a tool failure is an `isError` result; the server never exits on bad input.
- `mentalc` runs with a timeout of 15 min from `main.rs`, shorter in tests, and is reaped.
- `mentaldbg` depends on `model`, `mentalvm`, `serde`, `serde_json`, `clap`, `anyhow` and `schemars`; its dev-dependencies are `tempfile`, `proptest` and `toml`; all are already in `[workspace.dependencies]`, so no crate enters `Cargo.lock`.
- G2: `mentaldbg`'s modules are `pub(crate)`; the library exports only what `main.rs` and `mentaldbg/tests/` use. Every new `pub` item of `mentalvm` is reviewed as an API change and listed in `docs/guidelines/mentalvm.md`'s public API.
- A test that runs a process, waits or loops has a time limit (an `Instant` deadline, or a child killed past it).
- Tests name their requirement in a doc comment (`/// F5: ...`), and R8's test carries `r8_` in its name (CONTRIBUTING, Testing).
- Each task that adds an action updates `docs/specification/13-mentaldbg.md` and adds a `CHANGELOG.md` line under Unreleased.

## Review Focus

1. Two sides acting at the same moment (the terminal's `next` while the agent's `step` runs): both entries land whole, with distinct increasing `seq`, and each side's state is the fold of both. Test: Task 5, `two_processes_appending_at_once_get_distinct_seqs`.
2. A process killed mid-append leaves a torn last line: the next action refuses it, naming the line and column and saying to delete that line, and the file's bytes are unchanged. Test: Task 5, `a_torn_last_line_is_refused_and_left_as_it_was`.
3. A long session: thousands of entries still fold within the 1 s test budget, so the terminal stays responsive. Test: Task 6, `ten_thousand_moves_fold_within_a_second`.
4. An MCP call whose `project` has no `.mental/model/`: an `isError` result with `mentalvm`'s load error and its fix, and the server answers the next line. Test: Task 13, `a_project_without_a_model_is_an_error_result`.
5. `goto` past the run's end: an error that gives the range, and no journal entry. Test: Task 6, `goto_past_the_end_is_refused_and_not_journaled`.

## Checkpoints

- After Task 3: every `mentaldbg` task builds on `mentalvm`'s new public items (`view`, `run`, `offered`, `levels`, `instances`, `instance_line`, `transitions`, `read_model`, `explore_from`).
- After Task 5: the journal format, the session fold and the locked read-compute-append edge are what every later action uses.
- After Task 11: every action is in `command.rs`; the MCP server, the task tools and the terminal build on those definitions.

## Run needs

- config: `/alpha:update add component mentaldbg (rust, mentaldbg/)` writes its commands into CLAUDE.md, `mise.toml` (`check:component:mentaldbg`, `coverage:diff:mentaldbg`), `.github/workflows/ci.yml` and CONTRIBUTING's Components, Testing and Documentation tables, all files alpha generates — Task 4 — one update run, no download — instead: none, since those files change only through their generator — approved by the user on 2026-12-13: "Allow (Recommended)"

## Task 1: A configuration's view

`feat(mentalvm): Expose a read-only view of a configuration`

- Files: change `mentalvm/src/step.rs`; change `mentalvm/src/trace.rs`; change `mentalvm/src/lib.rs`; test `mentalvm/src/step/tests.rs`; create `mentalvm/tests/debug_api.rs`; change `docs/guidelines/mentalvm.md`.
- Interfaces: produces `pub fn view(steps: &[Step], config: &Config) -> View` (nothing in the view reads the model) and `#[derive(Clone, Debug, PartialEq, Eq, Serialize)]` types `View { stores: BTreeMap<Id, Vec<RowView>>, activations: Vec<ActivationView>, channels: BTreeMap<Id, ChannelView>, locks: Vec<LockView> }`, `RowView { row: String, values: BTreeMap<Id, String> }`, `ActivationView { name: String, port: Id, node: Id, pending: Vec<PendingWrite>, waiting: bool }`, `PendingWrite { row: String, var: Id, to: String }`, `ChannelView { queued: Vec<String>, held: Vec<String> }`, `LockView { row: String, holder: String }`. Rows, activations and messages are named as `render` names them over `steps` (`r1`, `a2`, `m2`); a value is written as the trace writes it (`RUNNING`, `none`). In `debug_api.rs`: `fn claim() -> (Program, Bounds, Vec<Choice>)`, the claim model, its `bounds.json` and its `DONE->RUNNING` witness from `explore`, read through `mod models;` as `mentalvm/tests/corpus.rs` reads them.
- Steps:
  1. Write `/// F1` test `view_of_each_field_filled_and_empty` in `mentalvm/src/step/tests.rs`: `view(&[], &initial(program))` has every collection empty; firing the claim witness step by step, each of `stores`, `activations`, an activation's `pending`, an activation with `waiting` true, `channels`' `queued`, `channels`' `held` and `locks` is non-empty at some step. Run `cargo test -p mental-mentalvm --lib view_of_`. Expected: fails to compile, `view` is not defined.
  2. Write `/// F1` test `view_at_the_claim_witness_s_step_14` in `mentalvm/tests/debug_api.rs`: fire the witness's first 14 choices from `initial`; `view` lists store `reports/db/store:report` with one row whose `reports/db/store:report/var:status` is `RUNNING`, activations `a2` and `a3` with their port and node, `a2`'s pending write of `reports/db/store:report/var:status` `to: "RUNNING"`, and each channel's queued and held messages and the locks as the config holds them, written into the test as values once the first run prints them. Expected: fails to compile.
  3. Write `view` and its types in `mentalvm/src/step.rs`, naming rows, activations and messages with `trace.rs`'s names table (made `pub(crate)` if it is not) and values with the text the trace prints; export them from `lib.rs`.
  4. Run `cargo test -p mental-mentalvm`. Expected: `test result: ok`, 0 failed, in every target.
  5. Add `view` to `docs/guidelines/mentalvm.md`'s public API; run the component's lint and format checks from CLAUDE.md. Expected: clean.
  6. Commit by the commit skill.

## Task 2: The walker, the levels and the instances

`feat(mentalvm): Expose the walker, levels and instances`

- Files: change `mentalvm/src/replay.rs`; change `mentalvm/src/search.rs`; change `mentalvm/src/levels.rs`; change `mentalvm/src/cli.rs`; change `mentalvm/src/lib.rs`; test `mentalvm/src/levels/tests.rs`; test `mentalvm/tests/debug_api.rs`; change `docs/guidelines/mentalvm.md`.
- Interfaces: consumes Task 1's `claim` helper; produces `pub struct Replayed { pub verdicts: Vec<Verdict>, pub outcome: Option<Outcome>, pub steps: Vec<Step>, pub configs: Vec<Config> }` (`configs` the initial configuration, then the one after each step; none after a step that ends the run); `pub fn run(program: &Program, schedule: &[Choice], bounds: &Bounds) -> Replayed`; `pub fn offered(program: &Program, bounds: &Bounds, config: &Config) -> Vec<Choice>` (search mode); `pub fn levels(program: &Program) -> Vec<LevelKind>` (the levels the model has, top first; `LevelKind` is the type `fold` takes); `pub struct Instance { pub name: String, pub classes: BTreeSet<Id> }` and `pub fn instances(program: &Program, steps: &[Step], level: LevelKind) -> Result<Vec<Option<Instance>>, LoadError>` (folding's `key` as `name`, the step's tags at that level as `classes`: move IDs at the move level; `None` for a step no instance holds); `pub fn instance_line(program: &Program, steps: &[Step], level: LevelKind, index: usize) -> Result<Option<String>, LoadError>` (the line of the instance holding step `index` and its "fails the run check" lines, without the lines under it; `None` when no instance holds the step); `pub struct Transition { pub var: Id, pub from: String, pub to: String }` and `pub fn transitions(program: &Program, step: &Step) -> Vec<Transition>` (the run check's transitions); `pub fn read_model(dir: &Path) -> anyhow::Result<ModelFiles>` (moved out of `cli.rs`'s private reader, its errors unchanged). `instances` and `instance_line` refuse a level the model lacks with `fold`'s error.
- Steps:
  1. Spike: write `the_witness_offers_another_choice_at_step_13` in `debug_api.rs`: fire the witness's first 13 choices; `offered` there holds the witness's 14th choice and at least one other. Run it after step 4's code. Record the count as a Ruling in the ledger; if only one choice is offered, the Ruling picks the latest step before 13 that offers two, and F7's and F19's step change with it in the spec.
  2. Write `/// F2` tests in `debug_api.rs`: `run` of the witness's schedule gives 19 `Matched` verdicts and steps whose `render` equals the trace `mentalvm replay` prints; `offered` at `initial` holds the witness's first choice and equals what `explore` tries first there; `instances` at goal names `g1` for all 19 steps; at activation, step 7 is `None` and step 19 is `a2`; `instance_line` at goal over 19 steps, index 18, equals the first two lines of `the_claim_witness_fails_the_run_check_at_the_goal_level`'s snapshot in `mentalvm/tests/corpus.rs`; `levels` of the claim model is outcome, goal, activation, move; `transitions` of step 19 is one `{var: reports/db/store:report/var:status, from: DONE, to: RUNNING}`. Run `cargo test -p mental-mentalvm --test debug_api`. Expected: fails to compile.
  3. Write `/// F2` test `one_instance_s_line_matches_its_fold` in `levels/tests.rs`: for each corpus model's witnesses and each level the model has, every instance's `instance_line` over the whole run is the depth-0 line `fold` prints for it. Expected: fails to compile.
  4. Make the items public as Interfaces says, each a thin entry to the existing function; `cli.rs` calls the moved `read_model`.
  5. Run `cargo test -p mental-mentalvm`. Expected: `test result: ok`, 0 failed.
  6. Add the items to `docs/guidelines/mentalvm.md`'s public API.
  7. Commit by the commit skill.

## Task 3: Search from a position

`feat(mentalvm): Search from a schedule prefix`

- Files: change `mentalvm/src/search.rs`; change `mentalvm/src/lib.rs`; test `mentalvm/src/search/tests.rs`; test `mentalvm/tests/debug_api.rs`; change `docs/guidelines/mentalvm.md`.
- Interfaces: consumes Task 1's `claim` helper; produces `pub fn explore_from(program: &Program, bounds: &Bounds, prefix: &[Choice]) -> Report`: the explorer started after `prefix`, the prefix's configurations marked as passed, witnesses `prefix` plus the path found, not minimized; a prefix that ends the run reports that outcome and explores nothing.
- Steps:
  1. Spike, on the worst input CI holds: write `explore_from_each_corpus_prefix_within_a_second` in `search/tests.rs` against a first sketch: for each corpus model, `explore_from` with an empty prefix and with each witness's schedule one choice short, each call under 1 s by an `Instant` deadline, and each witness starting with its prefix. Record the slowest time and the prefix check as a Ruling.
  2. Write `/// F2` tests in `debug_api.rs`: with an empty prefix, `explore_from`'s violation kinds and counts equal `explore`'s on the claim model; from the witness's first 13 choices it reports the `DONE->RUNNING` violation with a schedule whose first 13 choices are the witness's; with `max_configurations` 1, `exceeded` is `Some(Cap::Configurations)`. Expected: fails to compile.
  3. Write `explore_from` in `search.rs`: fire the prefix from `initial`, insert each configuration on the path into `visited`, then run `Search` from the last one with the trail set to the prefix.
  4. Run `cargo test -p mental-mentalvm`. Expected: `test result: ok`, 0 failed.
  5. Add `explore_from` to `docs/guidelines/mentalvm.md`'s public API.
  6. Commit by the commit skill.

## Task 4: The crate, the journal and `history`

`feat(mentaldbg): Add the crate and the session journal`

- Files: change `Cargo.toml`; create `mentaldbg/Cargo.toml`; create `mentaldbg/src/lib.rs`; create `mentaldbg/src/main.rs`; create `mentaldbg/src/cli.rs`; create `mentaldbg/src/command.rs`; create `mentaldbg/src/command/tests.rs`; create `mentaldbg/src/journal.rs`; create `mentaldbg/src/journal/tests.rs`; create `mentaldbg/tests/setup.rs`; create `mentaldbg/tests/crate_graph.rs`; create `mentaldbg/tests/project/mod.rs`; create `mentaldbg/tests/cli.rs`; change `docs/specification.md`; change `docs/guidelines/README.md`; create `docs/guidelines/mentaldbg.md`; change `docs/alpha/specification.md`; change `docs/alpha/dependencies.md`; change `CONTRIBUTING.md`; change `CLAUDE.md`; change `mise.toml`; change `.github/workflows/ci.yml`; change `CHANGELOG.md`.
- Interfaces: produces, in `journal.rs`: `pub(crate) struct Entry { seq: u64, by: By, action: Action }`; `pub(crate) enum By { Person, Agent }`; `pub(crate) enum Action`, serde `rename_all = "kebab-case"`, externally tagged (`{"next": {}}`), here with `Open(Opened)` and `Level(Level)`; `pub(crate) struct Opened { name: String, model: String, bounds: Bounds, schedule: Vec<Choice> }`; `pub(crate) enum Level { Outcome, Goal, Activation, Move, Effect }`; `pub(crate) fn parse(text: &str) -> Result<Vec<Entry>, JournalError>` (`JournalError { line: usize, column: usize, problem: String }`, its message ending "delete line <n> of .mental/session.jsonl"); `pub(crate) fn line(entry: &Entry) -> String` (one JSON line with its `\n`). In `command.rs`: `pub(crate) enum Command` (clap `Subcommand`), here `History { since: Option<u64>, limit: Option<usize>, cursor: Option<String> }`; `pub(crate) struct Page<T> { items: Vec<T>, cursor: Option<String> }` and `pub(crate) fn page<T>(items: Vec<T>, limit: Option<usize>, cursor: Option<&str>) -> Result<Page<T>, CommandError>` (default limit 50; the cursor is the next item's index as decimal text; `limit` 0, a cursor past the end or not a number is an error that says to list again without it). In `cli.rs`: `pub struct Cli` (the action, a global `--json`), `pub enum Status { Success, Failure }` with `code()`, and `pub fn execute(cli: &Cli, dir: &Path, by: By, out: &mut dyn Write) -> anyhow::Result<Status>`, as `mentalvm`'s.
- Steps:
  1. Run `/alpha:update add component mentaldbg` with the owner's yes from Run needs; it writes CLAUDE.md's commands, `mise.toml`, CI and CONTRIBUTING's tables. Add `mentaldbg` to `[workspace] members`.
  2. Write `/// F3` property tests in `journal/tests.rs`: `every_action_round_trips` (a proptest strategy over every `Action` variant, `parse(&line(e)) == Ok(vec![e])`); `any_text_parses_or_fails_with_a_position` (any string gives entries or a `JournalError` with `line >= 1` and `column >= 1`, never a panic); `a_bad_line_names_its_line_and_column` (a valid line, then `{"seq": 2,`, gives line 2 and says to delete line 2); `a_torn_last_line_is_an_error` (a last line with no `\n` that does not parse). Write `/// F12` test `listings_page_at_below_and_above_the_limit` in `command/tests.rs`: 49 and 50 items list whole with no cursor; 51 list 50 and a cursor whose page is the 51st; `limit 0` and a cursor past the end are errors. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  3. Write `journal.rs` and `page`; write `cli.rs`'s `history [--since <seq>]`: reads `.mental/session.jsonl` (no file: no entries), prints one line per entry, `<seq> <by> <action as JSON>`, or the page as JSON with `--json`; `main.rs` as `mentalvm`'s, `by` `Person`, exit 2 with `error: <chain>`.
  4. Write `/// F3` test `history_refuses_a_bad_journal_and_leaves_it` in `tests/cli.rs`: a journal with a bad second line makes `mentaldbg history` exit 2 with "line 2" and "delete line 2", and the file's bytes are unchanged; `history --since 1` of a good journal lists only the entries after seq 1. `tests/project/mod.rs` copies `mentalvm/tests/corpus/<model>` into a temp project's `.mental/`, as `mentalvm/tests/project/mod.rs` does. `tests/setup.rs` is `mentalvm/tests/setup.rs` with `mentaldbg`'s paths.
  5. Write `/// F20` tests in `tests/crate_graph.rs`: `the_crate_graph_is_g1_s` reads each member's `Cargo.toml` named in the root's `[workspace] members` with `toml`; its path dependencies on other members, in `[dependencies]` and `[dev-dependencies]`, are exactly `model <- extract`, `model <- mentalc`, `extract <- mentalc`, `model <- mentalvm`, `model <- mentaldbg`, `mentalvm <- mentaldbg`; `an_extra_edge_is_named` runs the same check on the members' tables with `mentalc` added to `mentalvm`'s and asserts the failure names `mentalc <- mentalvm`; `a_registry_dependency_is_not_an_edge`. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  6. Docs: spec 3 (`docs/specification.md`) and G1 get the edges `model <- mentaldbg` and `mentalvm <- mentaldbg` in place of "`mentaldbg` depends on neither", and G1's "Enforced by" names `mentaldbg/tests/crate_graph.rs`; the alpha spec's Responsibilities gets the row `mentaldbg | Steps a run for a person in the terminal and an agent through MCP, on one journaled session per project; reads .mental/ and writes only .mental/session.jsonl, .mental/session.lock and the files save names | model, mentalvm`; `docs/guidelines/mentaldbg.md` holds its job, module layout and dependency allowlist (the seven crates and three dev-dependencies of Global constraints, and why each); `docs/alpha/dependencies.md` gets a row per direct dependency under `mentaldbg`; the root `Cargo.toml`'s comments name `mentaldbg` beside each dependency it uses; CONTRIBUTING's Exceptions get rows for `mentaldbg/src/main.rs` (`clippy::disallowed_methods`, `clippy::print_stderr`) and `mentaldbg/src/cli.rs` (`clippy::disallowed_methods`, `clippy::print_stdout`), with the reasons `mentalvm`'s rows give; a CHANGELOG line.
  7. Run `mise run check`. Expected: exit 0.
  8. Commit by the commit skill.

## Task 5: Open a run, `where` and `level`

`feat(mentaldbg): Open a run and show where it stands`

- Files: create `mentaldbg/src/session.rs`; create `mentaldbg/src/session/tests.rs`; create `mentaldbg/src/fixture.rs`; change `mentaldbg/src/lib.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; test `mentaldbg/tests/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `docs/glossary.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 2's `run`, `levels`, `instance_line`, `read_model` and Task 4's journal; produces `pub(crate) struct Session { run: Option<Run>, position: usize, level: Level, entries: Vec<Entry> }`, which Tasks 7, 8 and 12 extend with `focus`, `breaks` and `notes`; `pub(crate) struct Run { name: String, model: String, bounds: Bounds, steps: Vec<Step>, configs: Vec<Config>, outcome: Option<Outcome> }` (`configs[i]` after `i` steps; none after a step that ends the run); `pub(crate) fn fold(program: &Program, entries: Vec<Entry>) -> Result<Session, SessionError>`; `impl Session { pub(crate) fn apply(&mut self, program: &Program, entry: Entry) -> Result<(), SessionError> }`; in `cli.rs`, `fn locked(dir: &Path) -> anyhow::Result<File>` (5 s of `try_lock` retries on `.mental/session.lock`, then "another mentaldbg holds .mental/session.lock; wait for it, or end it") and `fn append(dir: &Path, entry: &Entry) -> anyhow::Result<()>` (one `write_all` of `line(entry)` in append mode); `fixture.rs` (`#[cfg(test)]`): `pub(crate) fn claim() -> (Program, Opened)`, the claim model and its `DONE->RUNNING` witness from `explore`. Actions added: `open <run file>`, `where`, `level <kind>`.
- Steps:
  1. Write `/// F4` tests in `session/tests.rs`: `open_of_the_witness_starts_at_0_at_the_top` (19 steps, position 0, level `Outcome`, the claim model's top); `a_later_open_starts_over_and_keeps_history` (entries `open`, `level move`, `open` give level `Outcome`, position 0 and all three `entries`). Write `/// F8` tests: `where_at_19_at_goal_shows_the_breach` (the line holds `deliveries: 2` and `step 19 fails the run check` with `DONE->RUNNING`); `where_at_10_tags_what_the_goal_can_still_become` (at the outcome level: the open outcome, no breach line; the classes as milestone 6 tags a trace that ends early); `where_at_0_says_nothing_has_fired` (and names the first choice offered); `level_the_model_lacks_names_the_levels_it_has` (`level goal` on the `bug/zero-time-cycle` model, which has no goal level, gives `fold`'s error text). `where` at 10 and 19 sets the position on the folded `Session` directly, since moving comes in Task 6. Run `cargo test -p mental-mentaldbg --lib session`. Expected: fails to compile.
  2. Write `session.rs`: `fold` applies each entry, an `open` starting the run, position and level over; `open` refuses a run whose `run` verdicts are not all `Matched`, listing each. Write the actions in `command.rs` and `cli.rs`: read the model with `read_model` and `load`, take the lock, read and fold the journal, refuse a run whose `model` differs from `model_hash` for every action but `open`, `run`, `history`, `notes`, `breaks`, `cd`, `ls`, `show` and `help` (those that exist yet), append the entry, release. `open <path>` reads a run file with `from_json`.
  3. Write `/// F18` tests in `tests/cli.rs`, one case each: no `.mental/model/` (exit 2, `mentalvm`'s load error with its fix); no session (`where` exit 2, "no session", `open` and each witness file in `.mental/runs/`, written there from `mentalvm::witnesses` of an `explore` report); a run file that does not replay `Matched` (`open` exit 2, each verdict); the model changed since `open` (a model file edited: `where` exit 2 saying to `open` again, `history` exit 0); the lock held by the test (`where` exit 2 within 7 s, "another mentaldbg"). Write the Review Focus tests: `two_processes_appending_at_once_get_distinct_seqs` (after one `open`, two threads each run 20 `mentaldbg level move` or `level goal` processes; 41 entries, `seq` 1 to 41 each once, every line parses; 60 s deadline); `a_torn_last_line_is_refused_and_left_as_it_was` (`{"seq": 9` appended with no newline; `where` exits 2 naming the line; bytes unchanged). Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's session section; the glossary gains session, journal and position; a CHANGELOG line.
  5. Commit by the commit skill.

## Task 6: Move by instance completion

`feat(mentaldbg): Step forward and back by instance`

- Files: change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; test `mentaldbg/tests/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `docs/glossary.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 5's `Session`, `fold`, `apply` and Task 2's `instances`; produces `Action` variants `Next`, `Step`, `Finish`, `BackNext`, `BackStep`, `BackFinish`, `Goto { step: usize }`, and `pub(crate) fn land(program: &Program, run: &Run, position: usize, level: Level, action: &Action) -> Result<(usize, Level), SessionError>`; a moving action prints the trace line at the new position and level. Actions added: `next`, `step`, `finish`, `back-next`, `back-step`, `back-finish`, `goto <n>`.
- Steps:
  1. Spike: write `ten_thousand_moves_fold_within_a_second` in `session/tests.rs` against a first sketch of `land`: an `open` then 10 000 entries alternating `next` and `back-next` fold in under 1 s by an `Instant` deadline. Record the time as a Ruling; past 1 s, `Run` holds `instances` per level, computed once per `open`.
  2. Write `/// F5` tests in `session/tests.rs`, a table of (level, position, verb) to (position, level) at levels goal, activation, move and effect and positions 0, 7, 13 and 19, every verb, by the spec's Design table; at 7 (the redelivery, in no activation or move instance) at move and effect, `finish` and `back-finish` take the "no holding instance" rows; `step` at effect stays at effect; `finish` at goal lands on 19 and `back-finish` at goal on 0; a level the model lacks is skipped going up and down; `next` at 19 and `back-next` at 0 return "already at step 19 of 19" and "already at step 0 of 19" and no entry; a verb that changes only the level gives one entry. Add `goto_past_the_end_is_refused_and_not_journaled` (`goto 20` says "0 to 19"). Extend `every_action_round_trips` with the new variants. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  3. Write `land` and the actions; a landing on the step that ends the run in a violation gives `Status::Failure`.
  4. Write `moving_onto_the_violation_exits_1` in `tests/cli.rs`: `goto 19` exits 1, `goto 18` exits 0. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  5. Docs: spec 13's stepping, the glossary's instance, a CHANGELOG line.
  6. Commit by the commit skill.

## Task 7: Navigate the model by ID

`feat(mentaldbg): Navigate the model by ID`

- Files: create `mentaldbg/src/index.rs`; create `mentaldbg/src/index/tests.rs`; change `mentaldbg/src/lib.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 5's `Session` and Task 4's `page`; produces `Action::Cd { id: Option<Id> }` (`None` the root), `Setup.focus: Option<Id>` (a fold over the whole journal that needs no model, so moving through the model works with no run open), and `pub(crate) struct Index` with `pub(crate) fn read(model: &BTreeMap<String, String>, anchors: Option<&str>) -> Result<Index, IndexError>` (every `.jsonl` file's text under `.mental/model/` read as `Indexed { id: Id, name: Option<Name>, summary: Option<Summary>, nodes: Vec<Indexed> }`, unknown fields ignored; anchors from `.mental/anchors.jsonl` as `Anchor`), `pub(crate) fn resolve(&self, focus: Option<&Id>, text: &str) -> Result<Option<Id>, IndexError>` (relative to the focus, `..` the parent, `/` the root; an unknown ID lists up to 10 IDs sharing the longest prefix with it and says to run `ls`), `pub(crate) fn children(&self, id: Option<&Id>) -> Vec<&Id>` and `pub(crate) fn record(&self, id: &Id) -> Option<&Indexed>`. Actions added: `cd <id>`, `ls [<id>]`, `show <id>`.
- Steps:
  1. Write `/// F10` tests in `index/tests.rs` on the claim corpus's model files: `ls_at_the_root_lists_the_systems` (the system `reports`, the only ID without a parent; `reports/api`, `reports/db` and `reports/worker` are its entities); `cd_then_ls_lists_children` (`reports/worker`'s children include `reports/worker/beh:generate-report`); `show_prints_kind_name_summary_anchor` (`reports/api`'s kind and name as its record holds them); `an_unknown_id_lists_the_nearest` (`reports/wrk` lists at most 10 IDs, each starting `reports/`, and says to run `ls`); `resolve_is_relative_to_the_focus` (focus `reports/db/store:report`: `var:status` gives `reports/db/store:report/var:status`, `..` gives `reports/db`). Write `/// F4` test `breaks_and_focus_carry_over_a_new_open` in `session/tests.rs`, here for the focus (`open`, `cd reports/db`, `open` keep the focus). Extend `every_action_round_trips` with `Cd`. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  2. Write `index.rs` and the actions; `cli.rs` reads every file under `.mental/model/` and `.mental/anchors.jsonl` when present; `cd` journals the resolved ID; `ls` lists through `page`.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's navigation, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 8: Breakpoints

`feat(mentaldbg): Break on a state condition`

- Files: change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; test `mentaldbg/tests/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 1's `view`, Task 2's `instances` and `transitions`, Task 6's `land` and Task 7's `Index::resolve`; produces `pub(crate) enum Condition { Var { var: Id, value: String }, Transition { var: Option<Id>, from: String, to: String }, Node { id: Id }, Violation }`, `Action` variants `Break(Condition)`, `Delete { number: usize }`, `Continue`, `BackContinue`, `Setup.breaks: Vec<Condition>`, and `pub(crate) fn holds(program: &Program, run: &Run, condition: &Condition, step: usize) -> bool`; the text forms parsed in `command.rs`: `var:<id> = <value>`, `<from>-><to>`, `var:<id> <from>-><to>`, `<node or move id>`, `violation`, IDs resolved against the focus when the breakpoint is set. Actions added: `break <condition>`, `breaks`, `delete <n>`, `continue`, `back-continue`.
- Steps:
  1. Write `/// F6` tests in `session/tests.rs` on the witness from 0: `break PENDING->RUNNING` stops `continue` at 14; `break DONE->RUNNING` at 19; `break var:status = DONE` with focus `reports/db/store:report` at 18; `break reports/worker/beh:generate-report/move:callee-s-commit-0` at the first step whose move classes hold it, written into the test once the first run prints it; `break violation` at 19; `back-continue` from 19 with `break PENDING->RUNNING` stops at 14; with no condition ahead, `continue` lands on 19 and gives `Failure`; `breaks` numbers them from 1; `delete 1` removes the first and `delete 9` is an error listing them; `break_on_an_unknown_id_is_refused` (the index's nearest IDs, no entry). Extend `breaks_and_focus_carry_over_a_new_open` with a breakpoint, and `every_action_round_trips` with the new variants. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  2. Write `holds`: a var condition holds at s when some committed row in `view` after s has the value and none had it after s - 1; a transition when `transitions` of step s holds it; a node when step s's node is it; a move when `instances` at the move level gives step s that class; `violation` when step s ends the run in one.
  3. Write `continue_with_no_break_ahead_exits_1` in `tests/cli.rs`. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's breakpoints, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 9: The state

`feat(mentaldbg): Show the state at the position`

- Files: change `mentaldbg/src/command.rs`; test `mentaldbg/src/command/tests.rs`; change `mentaldbg/src/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 1's `view`, Task 5's `Run` and Task 4's `page`; produces the action `state [--store <id>] [--activation <name>] [--limit <n>] [--rows-cursor <c>] [--activations-cursor <c>]`: the view at the position, its rows and activations paged, each by its own cursor; at a step that ended the run, the view after the step before it and the run's `Outcome`.
- Steps:
  1. Write `/// F9` tests in `command/tests.rs`: `state_at_14_shows_a2_a3_and_the_row`; `state_store_narrows_to_one_store` (`--store reports/db/store:report` lists no other store); `state_at_19_shows_the_view_after_18_and_the_illegal_write` (the view equals the one at 18, and the outcome is the illegal write `DONE->RUNNING`). Run `cargo test -p mental-mentaldbg --lib command`. Expected: fails to compile.
  2. Write `state`.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's state, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 10: Choices, choose and flip

`feat(mentaldbg): Fork the run at a choice`

- Files: change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 2's `offered` and `run`, Task 4's `page`; produces `Action` variants `Choose { k: usize, step: usize }` and `Flip { step: usize }` (the step they fork at), and a private `Run::fork(program, position, choice)` (the run's first `position` choices, then `choice`, then `run`'s walk). Actions added: `choices`, `choose <k>`, `flip`; each listed choice, numbered from 1, shows the trace line firing it would print (fired from the position's config, the last line of `render` over the steps so far plus it), the run's own marked.
- Steps:
  1. Write `/// F7` tests in `session/tests.rs` at the step Task 2's spike ruled, 11: `choices_marks_the_run_s_own` (a3's `condition-report-is-none` false); `choose_another_fires_it_and_lands_after_it` (position 12, step 12's choice the chosen one, the run complete as `mentalvm::run` completes it); `flip_takes_the_first_other_choice`; `choose_past_the_list_lists_them`; `flip_with_only_the_run_s_choice_says_so`; `choices_at_the_end_says_to_go_back` (at 19). Extend `every_action_round_trips` with the new variants. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  2. Write `fork` and the actions; the fold replays `Choose` and `Flip` through `fork`.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's flipping, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 11: Run, search and save

`feat(mentaldbg): Search from the position and save a run`

- Files: change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `mentaldbg/src/cli.rs`; test `mentaldbg/tests/cli.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 3's `explore_from`, Task 5's `locked` and `append`, Task 4's `page`; produces `Action::Run`, `pub(crate) fn opened_after_search(read: usize, now: &[Entry], witness: Opened) -> Result<Action, SessionError>` (the `Open` to append, or an error saying the journal changed during the search and to search again, when `now` holds more than `read` entries), and the actions `run`, `search [--open <k>] [--limit] [--cursor]` and `save <path>`. `run` opens `mentalvm::run` of an empty schedule under `Bounds::acceptance()`. `search` reads the session under the lock, releases it, searches from the position's prefix within the run's bounds, then takes the lock again, reads the journal and appends `opened_after_search`'s entry. `save` writes the run as a `RunFile` with `to_json` to a path that must not exist, opened with `create_new`.
- Steps:
  1. Write `/// F13` and `/// F4` tests in `session/tests.rs`: `run_opens_a_fresh_run_of_the_acceptance_bounds` (position 0, the top level, breakpoints and focus kept); `search_from_13_lists_the_violation`; `search_open_1_starts_with_the_run_s_13_choices` (then the position is 0 and the level the top); `a_search_whose_journal_grew_is_refused` (`opened_after_search` with `read` 3 and four entries now). In `tests/cli.rs`: `save_writes_a_run_file_mentalvm_replays` (read back with `from_json`, `mentalvm::run` of its schedule all `Matched`); `save_refuses_an_existing_path` (says to pick another). Extend `every_action_round_trips` with `Run`. Run `cargo test -p mental-mentaldbg`. Expected: fails to compile.
  2. Write the actions as Interfaces says.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's search, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 12: Notes

`feat(mentaldbg): Pin notes to steps`

- Files: change `mentaldbg/src/session.rs`; test `mentaldbg/src/session/tests.rs`; change `mentaldbg/src/journal.rs`; test `mentaldbg/src/journal/tests.rs`; change `mentaldbg/src/command.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 5's `Session` and Task 4's `page`; produces `Action::Note { step: usize, text: String }`, `pub(crate) struct Noted { step: usize, by: By, text: String }`, `pub(crate) fn notes(entries: &[Entry]) -> Option<Vec<Noted>>` (a pure fold of the journal, with no `Session.notes`, so `notes` works after a model change as F18 says), and the actions `note <text...>` (the words after `note`, joined by one space) and `notes`.
- Steps:
  1. Write `/// F11` tests: `notes_lists_each_with_its_step_and_by` (a note at 0 by person and at 14 by agent); `notes_belong_to_their_run` (after a new `open`, `notes` is empty and `history` holds both); `history_since_3_lists_the_entries_after_the_third`. Extend `every_action_round_trips` with `Note`. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  2. Write the actions; `open` starts the notes over.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's notes, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 13: The MCP server

`feat(mentaldbg): Serve the actions over MCP`

- Files: create `mentaldbg/src/mcp.rs`; create `mentaldbg/src/mcp/tests.rs`; change `mentaldbg/src/lib.rs`; change `mentaldbg/src/command.rs`; test `mentaldbg/src/command/tests.rs`; change `mentaldbg/src/cli.rs`; create `mentaldbg/tests/mcp.rs`; create `examples/report-jobs/.mcp.json`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes every action of Tasks 4 to 12 and Task 4's `execute`; produces `pub(crate) fn reply(line: &[u8], call: &mut dyn FnMut(Call) -> ToolResult) -> Option<String>` (a call's arguments become command-line words parsed by the same clap definition) (one JSON-RPC message in, its reply out, `None` for a notification) and `pub(crate) fn tools() -> Vec<Tool>` (one per `Command` variant, named as clap names it, with the input schema `schemars` derives for its arguments plus an optional `project` string); `mentaldbg mcp` reads stdin line by line and runs each call as `execute` does, in `project` or its working directory, `by` `Agent`; a result holds the JSON as `structuredContent` and the text as one `text` content item.
- Steps:
  1. Spike, after step 3's code: `claude mcp add --scope project mentaldbg -- <built mentaldbg> mcp` in a temporary copy of a corpus project, then `claude mcp list` there; record what it prints for the server as a Ruling (unverified: that Claude Code's `initialize` and `tools/list` match the 2025-11-25 shapes research.md's section 6 cites; verified: `command -v claude` gives `/Users/vs/.local/share/mise/installs/claude-code/latest/claude`, `claude --version` gives `2.1.346 (Claude Code)`). A mismatch changes `reply` before step 4's tests.
  2. Write `/// F16` tests in `mcp/tests.rs`: `initialize_answers_with_the_tools_capability` (protocol `2025-11-25`, `capabilities.tools`); `a_line_that_is_not_json_is_minus_32700`; `an_unknown_method_is_minus_32601` (`server/discover` among them); `ping_answers_empty`; `an_unknown_tool_or_bad_arguments_is_an_is_error_result_naming_the_schema`; `any_line_gives_a_reply_or_nothing` (proptest over strings, no panic). Write `/// F14` test `every_action_parses_runs_and_is_listed` in `command/tests.rs`: for each `Command` variant, its clap form parses, its `--json` form runs on the witness, and `tools()` lists it with the action's arguments and `project` as properties; no `Command` is named `task_next` or `task_submit`. Run `cargo test -p mental-mentaldbg --lib`. Expected: fails to compile.
  3. Write `mcp.rs` and `mentaldbg mcp`.
  4. Write `/// F16` tests in `tests/mcp.rs` on the built binary, each with a 10 s deadline: `initialize`, `tools/list`, `tools/call` of `where`, a bad line, then end of input exits 0; `a_project_without_a_model_is_an_error_result` (then the next line is answered). Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  5. Write `examples/report-jobs/.mcp.json` as `claude mcp add --scope project mentaldbg -- mentaldbg mcp` writes it there.
  6. Docs: spec 13's agent tools, a CHANGELOG line.
  7. Commit by the commit skill.

## Task 14: The task tools

`feat(mentaldbg): Hand mentalc's tasks to the agent`

- Files: change `mentaldbg/src/mcp.rs`; test `mentaldbg/src/mcp/tests.rs`; change `mentaldbg/src/cli.rs`; change `mentaldbg/src/main.rs`; test `mentaldbg/tests/mcp.rs`; change `docs/specification/13-mentaldbg.md`; change `CHANGELOG.md`.
- Interfaces: consumes Task 13's `reply` and `tools`; produces the tools `task_next` (only `project`) and `task_submit` (`task`, the hash, and `answer`, the answer's JSON text), run as `mentalc task next --json` and `mentalc task submit --json -- <task>` with `answer` on stdin (verified: `mentalc/src/cli.rs`'s task subcommands and `mentalc/src/lib.rs`, which reads the answer from stdin); in `cli.rs`, `fn mentalc(dir: &Path, args: &[&str], stdin: &str, limit: Duration) -> anyhow::Result<Output>` (spawned from `PATH`, stdout and stderr read on their own threads, `try_wait` until the limit, then `kill` and `wait`); `mentaldbg mcp`'s hidden flag `--task-timeout-ms <ms>`, which `main.rs` replaces with 15 min when absent.
- Steps:
  1. Write `/// F17` tests in `tests/mcp.rs` with a fake `mentalc`, a `#!/bin/sh` script on a `PATH` of its own (verified: `mentalc/tests/agent_cli.rs` fakes `claude` this way): `task_next_returns_mentalc_s_json`; `task_submit_writes_the_answer_to_stdin` (the fake records its stdin and arguments); `no_mentalc_on_the_path_says_to_install_it`; `a_failing_mentalc_carries_its_stderr`; `a_hanging_mentalc_is_killed_and_reaped` (`--task-timeout-ms 2000`, since 300 ms killed the fake before it wrote its files under load; the call returns within 10 s saying it was killed, and the fake's pid is gone). Write `task_tools_are_listed` in `mcp/tests.rs`. Run `cargo test -p mental-mentaldbg`. Expected: fails on the unknown tools.
  2. Write the tools and `mentalc`.
  3. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed.
  4. Docs: spec 13's task tools, a CHANGELOG line.
  5. Commit by the commit skill.

## Task 15: The terminal debugger and R8

`feat(mentaldbg): Add the terminal debugger`

- Files: change `mentaldbg/src/cli.rs`; change `mentaldbg/src/main.rs`; create `mentaldbg/tests/terminal.rs`; create `mentaldbg/tests/r8.rs`; change `docs/specification/13-mentaldbg.md`; change `docs/specification/14-version-one.md`; change `docs/alpha/specification.md`; change `CHANGELOG.md`.
- Interfaces: consumes every action and Task 13's server; produces `mentaldbg` with no arguments: a prompt `<run> <level> <position>/<length> <focus>> `, each line split on whitespace and parsed as the one-shot command's arguments, the result's text printed; a thread polls `.mental/session.jsonl` every 200 ms without the lock and prints each entry another process appended as `<by>: <action> -> step <n>`, leaving an unterminated last line to its next poll; `quit` or end of input exits 0.
- Steps:
  1. Write `/// F15` test `the_terminal_prints_the_agent_s_moves` in `tests/terminal.rs`, with a 20 s deadline: open the witness; start `mentaldbg` with piped stdin; an MCP server process calls `next`; the terminal's stdout shows `agent: next -> step <n>` within 2 s; `quit` exits 0; a second terminal ended by closing stdin exits 0. Run `cargo test -p mental-mentaldbg --test terminal`. Expected: fails, the terminal does not exist.
  2. Write `/// F19` test `r8_person_and_agent_step_one_witness` in `tests/r8.rs`, with a 60 s deadline: the claim model searched, its `DONE->RUNNING` witness opened; a terminal process and an MCP server process take turns at `level move`, `next`, `step`, `back-next`, `break DONE->RUNNING`, `continue` (landing on 19), `goto 11`, `flip`, `level goal` and `note`; after each turn, `where` through both gives the same position, level and line, and each side's `history` shows the other's entries with their `by`. Expected: fails.
  3. Write the terminal loop and the poller in `cli.rs`.
  4. Run `cargo test -p mental-mentaldbg`. Expected: `test result: ok`, 0 failed. Run `mise run check`. Expected: exit 0.
  5. Docs: spec 13 and 14.2 say milestone 7 is built; the alpha spec's R8 status, where it keeps one; a CHANGELOG line.
  6. Commit by the commit skill.
