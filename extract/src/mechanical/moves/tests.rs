use std::collections::BTreeSet;

use mental_model::{
    Edge, EdgeWhen, Evidence, Id, IsolationFrom, IsolationLevel, Move, Predicate, PredicateFrom,
    Verdict,
};

use super::super::Mechanical;
use crate::mechanical::machines::tests::{
    TASK_BUILD, compares, condition, constructor, effect, flow, insert, member, members, ob,
    status, write,
};
use crate::mechanical::tests::{POSTGRES_DEFAULT, derived, frame_error};

const ITEM: &str = r#"{"module":"app.models","name":"Item"}"#;
const SETTING: &str = "app/unit:app/setting:frame-isolation-level";

/// The stored class `Item`, with `fields` written after its class.
fn stored(fields: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/stored:app-models-item","class":{ITEM}{fields},"rule":"frame/rule:store-frame-store","source":"extractor"}}"#
    )
}

/// A read of `app.models.<class>` in `app.jobs.build`, with `fields`
/// written after what it reads.
fn read(slug: &str, class: &str, fields: &str) -> String {
    effect(
        slug,
        "read",
        &format!(
            r#","on":{{"store":{{"class":{{"module":"app.models","name":"{class}"}}}}}}{fields}"#
        ),
    )
}

/// A write of `app.models.<class>`'s `field` in `app.jobs.build` that is
/// not pending, as an `UPDATE` is, with `fields` written after its values.
fn update(slug: &str, class: &str, field: &str, fields: &str) -> String {
    effect(
        slug,
        "write",
        &format!(
            r#","on":{{"store":{{"class":{{"module":"app.models","name":"{class}"}},"field":"{field}"}}}},"values":{}{fields}"#,
            members(&["RUNNING"])
        ),
    )
}

/// A query filter that compares `app.models.<class>`'s `field` by `op`
/// with a variable, as a lookup by a key does.
fn filter(class: &str, field: &str, op: &str) -> String {
    format!(
        r#","filters":[{{"text":"{field}=key","compares":{{"store":{{"class":{{"module":"app.models","name":"{class}"}},"field":"{field}"}},"op":"{op}"}}}}]"#
    )
}

fn flush(slug: &str) -> String {
    effect(slug, "flush", "")
}

/// The flow of `app.jobs.build` that runs the effects `slugs` in turn.
fn effects(slugs: &[&str]) -> String {
    let steps: Vec<String> = slugs
        .iter()
        .map(|slug| format!(r#"{{"effect":"effect:{slug}"}}"#))
        .collect();
    flow(&format!("[{}]", steps.join(",")))
}

/// The isolation level set to `level`, as the code writes it.
fn setting(level: &str) -> String {
    format!(
        r#"{{"id":"{SETTING}","name":"isolation_level","value":"\"{level}\"","site":"app/unit:app/site:app-db-callee-make","rule":"frame/rule:setting-frame-make-isolation-level","source":"extractor"}}"#
    )
}

/// `generate_report`'s claim: a read of one row, then a pending write of
/// its `status` and a flush.
fn claim(rows: &str) -> Vec<String> {
    vec![
        status(&["write-0"]),
        read("callee-s-get", "Item", &format!(r#","rows":"{rows}""#)),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit"),
        effects(&["callee-s-get", "write-0", "callee-s-commit"]),
    ]
}

/// What stage 3 derives from `lines`, with the task `build` and `stored`.
fn derived_with(stored: &str, lines: &[String]) -> Mechanical {
    let mut all = vec![TASK_BUILD.to_owned(), stored.to_owned()];
    all.extend_from_slice(lines);
    derived(&all.join("\n"))
}

/// The moves derived from `lines` with the task `build` and a plain `Item`.
fn moves(lines: &[String]) -> Vec<Move> {
    derived_with(&stored(""), lines).moves
}

fn only(moves: &[Move]) -> &Move {
    let [only] = moves else {
        panic!("one move, not {moves:?}");
    };
    only
}

fn node(slug: &str) -> Id {
    Id::parse(&format!("app/worker/beh:build/n:{slug}")).unwrap()
}

fn nodes(slugs: &[&str]) -> BTreeSet<Id> {
    slugs.iter().map(|slug| node(slug)).collect()
}

/// The level the database takes when the code sets none.
fn default() -> Evidence {
    Evidence::Isolation {
        level: IsolationLevel::ReadCommitted,
        from: IsolationFrom::Default(Id::parse(POSTGRES_DEFAULT).unwrap()),
        raises: None,
    }
}

/// The level the setting sets, with what its rule raises when the level
/// makes a second writer fail.
fn set(level: IsolationLevel) -> Evidence {
    let fails = matches!(
        level,
        IsolationLevel::RepeatableRead | IsolationLevel::Serializable
    );
    Evidence::Isolation {
        level,
        from: IsolationFrom::Setting(Id::parse(SETTING).unwrap()),
        raises: fails.then(frame_error),
    }
}

fn verdict_and_evidence(found: &Move) -> (Verdict, Vec<Evidence>) {
    (found.verdict, found.evidence.iter().cloned().collect())
}

#[test]
fn with_no_level_a_read_then_write_is_non_atomic_under_the_default() {
    let moves = moves(&claim("one"));
    assert_eq!(
        verdict_and_evidence(only(&moves)),
        (Verdict::NonAtomic, vec![default()])
    );
}

#[test]
fn read_committed_set_is_non_atomic_from_the_setting() {
    let mut lines = claim("one");
    lines.push(setting("READ COMMITTED"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::NonAtomic, vec![set(IsolationLevel::ReadCommitted)])
    );
}

#[test]
fn repeatable_read_guards_a_move_on_one_row() {
    let mut lines = claim("one");
    lines.push(setting("repeatable_read"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::Guarded, vec![set(IsolationLevel::RepeatableRead)])
    );
}

#[test]
fn serializable_guards_a_move_on_one_row() {
    let mut lines = claim("one");
    lines.push(setting("SERIALIZABLE"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::Guarded, vec![set(IsolationLevel::Serializable)])
    );
}

#[test]
fn serializable_does_not_guard_a_move_on_many_rows() {
    let mut lines = claim("many");
    lines.push(setting("SERIALIZABLE"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::NonAtomic, vec![set(IsolationLevel::Serializable)])
    );
}

/// A setting whose value names no level is the gate's to report; the move
/// takes the database's default.
#[test]
fn a_level_no_level_names_takes_the_default() {
    let mut lines = claim("one");
    lines.push(setting("SNAPSHOT"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::NonAtomic, vec![default()])
    );
}

#[test]
fn with_for_update_guards_at_every_level() {
    let mut lines = claim("one");
    lines[1] = read("callee-s-get", "Item", r#","rows":"one","lock":true"#);
    let lock = Evidence::Lock {
        node: node("callee-s-get"),
    };
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::Guarded, vec![default(), lock])
    );
}

#[test]
fn a_lock_on_a_store_the_move_does_not_write_is_no_evidence() {
    let moves = moves(&[
        status(&["write-0"]),
        read("callee-order-get", "Order", r#","rows":"one","lock":true"#),
        read("callee-s-get", "Item", r#","rows":"one""#),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit"),
        effects(&[
            "callee-order-get",
            "callee-s-get",
            "write-0",
            "callee-s-commit",
        ]),
    ]);
    assert_eq!(
        verdict_and_evidence(only(&moves)),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// `UPDATE … WHERE status = 'PENDING'` after the program tested `PENDING`:
/// the update closes the move, and the flush after it has nothing pending.
#[test]
fn a_conditional_update_guards_at_every_level() {
    let pending = compares("Item", "eq", &members(&["PENDING"]));
    let moves = moves(&[
        status(&["update"]),
        read("callee-s-get", "Item", r#","rows":"one""#),
        condition("condition-pending", &pending),
        update(
            "update",
            "Item",
            "status",
            &format!(r#","filters":[{{"text":"status == PENDING",{pending}}}]"#),
        ),
        flush("callee-s-commit"),
        flow(
            r#"[
            {"effect":"effect:callee-s-get"},
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:update"}]}},
            {"effect":"effect:callee-s-commit"}
        ]"#,
        ),
    ]);
    let found = only(&moves);
    assert_eq!(found.closes, node("update"));
    let conditional = Evidence::Conditional {
        node: node("update"),
    };
    assert_eq!(
        verdict_and_evidence(found),
        (Verdict::Guarded, vec![default(), conditional])
    );
}

/// `filter_by(id=x)` on the read and on the update compares the key with
/// a variable, as every lookup does: the update repeats no test of a value
/// the move made, so it guards nothing.
#[test]
fn an_update_by_key_after_a_read_by_key_is_not_conditional() {
    let by_key = filter("Item", "id", "eq");
    let moves = moves(&[
        status(&["update"]),
        read(
            "callee-s-query-one-or-none",
            "Item",
            &format!(r#"{by_key},"rows":"one""#),
        ),
        condition(
            "condition-pending",
            &compares("Item", "eq", &members(&["PENDING"])),
        ),
        update("update", "Item", "status", &by_key),
        flow(
            r#"[
            {"effect":"effect:callee-s-query-one-or-none"},
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:update"}]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        verdict_and_evidence(only(&moves)),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// A move that tests the status it writes without a read of the store:
/// the test reads, so the move is not atomic.
fn tested_then_written() -> Vec<String> {
    vec![
        status(&["write-0"]),
        condition(
            "condition-pending",
            &compares("Item", "eq", &members(&["PENDING"])),
        ),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit"),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:write-0"}]}},
            {"effect":"effect:callee-s-commit"}
        ]"#,
        ),
    ]
}

#[test]
fn a_condition_on_a_store_the_move_writes_makes_it_read() {
    assert_eq!(
        verdict_and_evidence(only(&moves(&tested_then_written()))),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// A test says nothing of how many rows the move read, so serializable,
/// which guards a move on one row, does not guard it.
#[test]
fn serializable_does_not_guard_a_move_that_reads_only_through_a_condition() {
    let mut lines = tested_then_written();
    lines.push(setting("SERIALIZABLE"));
    assert_eq!(
        verdict_and_evidence(only(&moves(&lines))),
        (Verdict::NonAtomic, vec![set(IsolationLevel::Serializable)])
    );
}

#[test]
fn a_version_column_guards_at_every_level() {
    let found = derived_with(&stored(r#","version":"revision""#), &claim("one")).moves;
    let version = Evidence::Version {
        field: "revision".to_owned(),
        raises: frame_error(),
    };
    assert_eq!(
        verdict_and_evidence(only(&found)),
        (Verdict::Guarded, vec![default(), version])
    );
}

/// `create_report`: a lookup by `filter`, then an insert.
fn create(filter: &str) -> Vec<String> {
    let given = format!(r#"[{{"field":"status","value":{}}}]"#, member("PENDING"));
    vec![
        format!(
            r#"{{"id":"app/unit:app/field:app-models-item-status","owner":{ITEM},"name":"status","source":"extractor"}}"#
        ),
        read(
            "callee-s-query-one-or-none",
            "Item",
            &format!(r#"{filter},"rows":"one""#),
        ),
        constructor("app", "callee-item", "Item"),
        insert("app", "callee-s-add", "callee-item", &given),
        flush("callee-s-commit"),
    ]
}

const UNIQUE: &str = r#","unique":["id","idempotency_key"]"#;

/// An insert of a row of another class, or of another unit's `Item`, gives
/// no state variable of this unit's `Item` a value: of three inserts, only
/// the one of this unit's `Item` writes.
#[test]
fn an_insert_of_another_class_or_unit_writes_no_state_variable() {
    let given = |field: &str| format!(r#"[{{"field":"{field}","value":{}}}]"#, member("PENDING"));
    let field = |name: &str| {
        format!(
            r#"{{"id":"app/unit:app/field:app-models-item-{name}","owner":{ITEM},"name":"{name}","source":"extractor"}}"#
        )
    };
    let lines = [
        field("status"),
        field("kind"),
        constructor("app", "callee-item", "Item"),
        insert("app", "callee-s-add", "callee-item", &given("status")),
        constructor("other", "callee-item", "Item"),
        constructor("app", "callee-order", "Order"),
        insert("app", "callee-s-add-order", "callee-order", &given("kind")),
        insert("other", "callee-s-add-other", "callee-item", &given("kind")),
        flush("callee-s-commit"),
        flow(
            r#"[
            {"effect":"effect:callee-s-add"},
            {"effect":"effect:callee-s-add-order"},
            {"effect":"app/unit:other/effect:app-jobs-build-callee-s-add-other"},
            {"effect":"effect:callee-s-commit"}
        ]"#,
        ),
    ];
    let found = moves(&lines);
    assert_eq!(
        only(&found).writes,
        BTreeSet::from([Id::parse("app/db/store:item/var:status").unwrap()])
    );
}

#[test]
fn a_unique_field_a_read_filters_by_eq_guards_the_insert() {
    let mut lines = create(&filter("Item", "idempotency_key", "eq"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let mechanical = derived_with(&stored(UNIQUE), &lines);
    let found = only(&mechanical.moves);
    let unique = Evidence::Unique {
        fields: BTreeSet::from(["idempotency_key".to_owned()]),
        raises: frame_error(),
    };
    assert_eq!(
        verdict_and_evidence(found),
        (Verdict::Guarded, vec![default(), unique])
    );
    assert_eq!(
        found.writes,
        BTreeSet::from([Id::parse("app/db/store:item/var:status").unwrap()])
    );
    let raised: Vec<&Edge> = mechanical.behaviors[0]
        .edges
        .iter()
        .filter(|edge| matches!(edge.when, Some(EdgeWhen::Raises(_))))
        .collect();
    assert_eq!(
        raised,
        [&Edge {
            from: Some(node("callee-s-commit")),
            to: None,
            when: Some(EdgeWhen::Raises(frame_error())),
        }]
    );
}

#[test]
fn a_unique_field_no_read_filters_by_is_no_evidence() {
    let mut lines = create(&filter("Item", "name", "eq"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let found = derived_with(&stored(UNIQUE), &lines).moves;
    assert_eq!(
        verdict_and_evidence(only(&found)),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// A version column checks a write of a row the move loaded, never a
/// second insert.
#[test]
fn a_version_column_does_not_guard_an_insert() {
    let mut lines = create(&filter("Item", "idempotency_key", "eq"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let found = derived_with(&stored(r#","version":"revision""#), &lines).moves;
    assert_eq!(
        verdict_and_evidence(only(&found)),
        (Verdict::NonAtomic, vec![default()])
    );
}

#[test]
fn a_unique_field_a_read_filters_by_another_operator_is_no_evidence() {
    let mut lines = create(&filter("Item", "idempotency_key", "ne"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let found = derived_with(&stored(UNIQUE), &lines).moves;
    assert_eq!(
        verdict_and_evidence(only(&found)),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// A read of `Item` joined to `Order` that filters by `Order`'s own
/// `idempotency_key`: `Item`'s unique field of that name is not what it
/// looked up.
#[test]
fn a_unique_field_of_another_class_is_no_evidence() {
    let mut lines = create(&filter("Order", "idempotency_key", "eq"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let found = derived_with(&stored(UNIQUE), &lines).moves;
    assert_eq!(
        verdict_and_evidence(only(&found)),
        (Verdict::NonAtomic, vec![default()])
    );
}

/// The exception a closing node's evidence raises goes to the first
/// handler around it that takes it, once however many pieces raise it.
#[test]
fn a_closing_node_raises_what_its_evidence_raises_to_the_handler_that_takes_it() {
    let mut lines = create(&filter("Item", "idempotency_key", "eq"));
    lines.extend([
        setting("SERIALIZABLE"),
        ob("handler-error", "handler"),
        r#"{"id":"app/unit:app/site:app-jobs-build-handler-type-error","kind":"handler-type","outcome":{"external":{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame","name":"Error"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        flow(
            r#"[
            {"effect":"effect:callee-s-query-one-or-none"},
            {"try":{"body":[{"effect":"effect:callee-s-add"},{"effect":"effect:callee-s-commit"}],"handlers":[
                {"ob":"ob:handler-error","types":["app/unit:app/site:app-jobs-build-handler-type-error"]}
            ]}}
        ]"#,
        ),
    ]);
    let mechanical = derived_with(&stored(UNIQUE), &lines);
    let raised: Vec<&Edge> = mechanical.behaviors[0]
        .edges
        .iter()
        .filter(|edge| matches!(edge.when, Some(EdgeWhen::Raises(_))))
        .collect();
    assert_eq!(
        raised,
        [&Edge {
            from: Some(node("callee-s-commit")),
            to: Some(node("handler-error")),
            when: Some(EdgeWhen::Raises(frame_error())),
        }]
    );
    let commit = mechanical.behaviors[0]
        .nodes
        .iter()
        .find(|found| found.id == node("callee-s-commit"))
        .expect("the commit is a node");
    let predicate =
        Id::parse("app/worker/pred:app-jobs-build-callee-s-commit-raises-error").unwrap();
    assert_eq!(commit.decides, BTreeSet::from([predicate.clone()]));
    assert_eq!(
        mechanical
            .predicates
            .iter()
            .find(|found| found.id == predicate),
        Some(&Predicate {
            id: predicate,
            from: PredicateFrom::Raises {
                node: node("callee-s-commit"),
                exception: frame_error(),
            },
            name: None,
        })
    );
}

#[test]
fn a_write_with_no_read_is_atomic() {
    let moves = moves(&[
        status(&["write-0"]),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit"),
        effects(&["write-0", "callee-s-commit"]),
    ]);
    assert_eq!(
        verdict_and_evidence(only(&moves)),
        (Verdict::Atomic, vec![default()])
    );
}

#[test]
fn two_flushes_with_only_writes_to_one_store_between_are_one_move() {
    let moves = moves(&[
        status(&["write-0", "write-1"]),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit-0"),
        write("write-1", &["DONE"]),
        flush("callee-s-commit-1"),
        effects(&[
            "write-0",
            "callee-s-commit-0",
            "write-1",
            "callee-s-commit-1",
        ]),
    ]);
    let found = only(&moves);
    assert_eq!(found.closes, node("callee-s-commit-1"));
    assert_eq!(
        found.nodes,
        nodes(&[
            "write-0",
            "callee-s-commit-0",
            "write-1",
            "callee-s-commit-1"
        ])
    );
}

/// The second flush sends nothing: the first sent the pending write.
#[test]
fn a_flush_after_a_flush_closes_nothing() {
    let moves = moves(&[
        status(&["write-0"]),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit-0"),
        flush("callee-s-commit-1"),
        effects(&["write-0", "callee-s-commit-0", "callee-s-commit-1"]),
    ]);
    let found = only(&moves);
    assert_eq!(
        (&found.closes, &found.nodes),
        (
            &node("callee-s-commit-0"),
            &nodes(&["write-0", "callee-s-commit-0"])
        )
    );
}

#[test]
fn a_read_between_two_flushes_makes_two_moves() {
    let moves = moves(&[
        status(&["write-0", "write-1"]),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit-0"),
        read("callee-s-get", "Item", r#","rows":"one""#),
        write("write-1", &["DONE"]),
        flush("callee-s-commit-1"),
        effects(&[
            "write-0",
            "callee-s-commit-0",
            "callee-s-get",
            "write-1",
            "callee-s-commit-1",
        ]),
    ]);
    let found: Vec<(Id, BTreeSet<Id>, Verdict)> = moves
        .into_iter()
        .map(|found| (found.closes, found.nodes, found.verdict))
        .collect();
    assert_eq!(
        found,
        [
            (
                node("callee-s-commit-0"),
                nodes(&["write-0", "callee-s-commit-0"]),
                Verdict::Atomic
            ),
            (
                node("callee-s-commit-1"),
                nodes(&["callee-s-get", "write-1", "callee-s-commit-1"]),
                Verdict::NonAtomic
            ),
        ]
    );
}

#[test]
fn flushes_on_different_paths_are_two_moves() {
    let moves = moves(&[
        status(&["write-0", "write-1"]),
        ob("condition-go", "condition"),
        write("write-0", &["RUNNING"]),
        flush("callee-s-commit-0"),
        write("write-1", &["DONE"]),
        flush("callee-s-commit-1"),
        flow(
            r#"[{"if":{"test":{"ob":"ob:condition-go"},
                "then":[{"effect":"effect:write-0"},{"effect":"effect:callee-s-commit-0"}],
                "else":[{"effect":"effect:write-1"},{"effect":"effect:callee-s-commit-1"}]}}]"#,
        ),
    ]);
    let found: Vec<BTreeSet<Id>> = moves.into_iter().map(|found| found.nodes).collect();
    assert_eq!(
        found,
        [
            nodes(&["condition-go", "write-0", "callee-s-commit-0"]),
            nodes(&["condition-go", "write-1", "callee-s-commit-1"]),
        ]
    );
}

#[test]
fn writes_to_two_fields_of_one_row_with_no_read_between_are_one_move() {
    let moves = moves(&[
        status(&["update-status"]),
        update("update-status", "Item", "status", ""),
        update("update-name", "Item", "name", ""),
        effects(&["update-status", "update-name"]),
    ]);
    let found = only(&moves);
    assert_eq!(found.closes, node("update-name"));
    assert_eq!(found.nodes, nodes(&["update-status", "update-name"]));
}

#[test]
fn writes_to_two_stores_with_no_read_between_are_two_moves() {
    let moves = moves(&[
        r#"{"id":"app/unit:app/stored:app-models-order","class":{"module":"app.models","name":"Order"},"rule":"frame/rule:store-frame-store","source":"extractor"}"#.to_owned(),
        status(&["update-status"]),
        update("update-status", "Item", "status", ""),
        update("update-order", "Order", "status", ""),
        effects(&["update-status", "update-order"]),
    ]);
    let closes: Vec<Id> = moves.into_iter().map(|found| found.closes).collect();
    assert_eq!(closes, [node("update-order"), node("update-status")]);
}

#[test]
fn a_move_is_named_by_its_function_and_closing_order() {
    let mechanical = derived_with(
        &stored(""),
        &[
            status(&["write-0", "write-1"]),
            read("callee-s-get", "Item", r#","rows":"one""#),
            write("write-0", &["RUNNING"]),
            flush("callee-s-commit-0"),
            read("callee-s-query-all", "Item", r#","rows":"many""#),
            write("write-1", &["DONE"]),
            flush("callee-s-commit-1"),
            effects(&[
                "callee-s-get",
                "write-0",
                "callee-s-commit-0",
                "callee-s-query-all",
                "write-1",
                "callee-s-commit-1",
            ]),
        ],
    );
    let named: Vec<(&str, &str)> = mechanical
        .moves
        .iter()
        .map(|found| (found.id.as_str(), found.closes.as_str()))
        .collect();
    assert_eq!(
        named,
        [
            (
                "app/worker/beh:build/move:callee-s-commit-0",
                "app/worker/beh:build/n:callee-s-commit-0"
            ),
            (
                "app/worker/beh:build/move:callee-s-commit-1",
                "app/worker/beh:build/n:callee-s-commit-1"
            ),
        ]
    );
    let anchored = mechanical
        .anchors
        .iter()
        .find(|anchor| anchor.id == mechanical.moves[0].id)
        .expect("a move stands at its closing node");
    assert_eq!(
        anchored.quote,
        "app/unit:app/effect:app-jobs-build-callee-s-commit-0"
    );
}

#[test]
fn a_move_carries_its_evidence() {
    let mut lines = create(&filter("Item", "idempotency_key", "eq"));
    lines[1] = read(
        "callee-s-query-one-or-none",
        "Item",
        &format!(
            r#"{},"rows":"one","lock":true"#,
            filter("Item", "idempotency_key", "eq")
        ),
    );
    lines.push(setting("SERIALIZABLE"));
    lines.push(effects(&[
        "callee-s-query-one-or-none",
        "callee-s-add",
        "callee-s-commit",
    ]));
    let found = derived_with(&stored(UNIQUE), &lines).moves;
    let found = only(&found);
    assert_eq!(
        verdict_and_evidence(found),
        (
            Verdict::Guarded,
            vec![
                set(IsolationLevel::Serializable),
                Evidence::Lock {
                    node: node("callee-s-query-one-or-none")
                },
                Evidence::Unique {
                    fields: BTreeSet::from(["idempotency_key".to_owned()]),
                    raises: frame_error(),
                },
            ]
        )
    );
}
