use mental_model::{Machine, TransitionFrom, Written};

use super::super::Mechanical;
use crate::mechanical::tests::derived;

pub(in crate::mechanical) const TASK_BUILD: &str = r#"{"id":"app/unit:app/entry:task-app-jobs-build","kind":{"task":{"handler":{"module":"app.jobs","name":"build"}}},"site":"app/unit:app/site:app-jobs-build-decorator-app-task","source":"extractor"}"#;
pub(in crate::mechanical) const STORED_ITEM: &str = r#"{"id":"app/unit:app/stored:app-models-item","class":{"module":"app.models","name":"Item"},"rule":"frame/rule:store-frame-store","source":"extractor"}"#;
const TIMEOUT: &str =
    r#"{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame.errors","name":"Timeout"}"#;

/// `Status.<name>`, a member of the enum `app.models.Status`, as JSON.
pub(in crate::mechanical) fn member(name: &str) -> String {
    format!(r#"{{"member":{{"module":"app.models","name":"Status.{name}"}}}}"#)
}

/// The members `names`, as a JSON list.
pub(in crate::mechanical) fn members(names: &[&str]) -> String {
    let members: Vec<String> = names.iter().map(|name| member(name)).collect();
    format!("[{}]", members.join(","))
}

/// The tracked field `Item.status`, written by the effects of
/// `app.jobs.build` whose slugs, after the function's, are `writes`.
pub(in crate::mechanical) fn status(writes: &[&str]) -> String {
    let writes: Vec<String> = writes
        .iter()
        .map(|write| format!(r#""app/unit:app/effect:app-jobs-build-{write}""#))
        .collect();
    format!(
        r#"{{"id":"app/unit:app/field:app-models-item-status","owner":{{"module":"app.models","name":"Item"}},"name":"status","writes":[{}],"source":"extractor"}}"#,
        writes.join(",")
    )
}

/// What a test compares: `class`'s `status` with `values` by `op`.
pub(in crate::mechanical) fn compares(class: &str, op: &str, values: &str) -> String {
    format!(
        r#""compares":{{"store":{{"class":{{"module":"app.models","name":"{class}"}},"field":"status"}},"op":"{op}","values":{values}}}"#
    )
}

/// A condition of `app.jobs.build` that compares `Item.status` with the
/// members `names` by `op`.
fn test(slug: &str, op: &str, names: &[&str]) -> String {
    condition(slug, &compares("Item", op, &members(names)))
}

/// A condition of `app.jobs.build`, with `compares` written after its kind.
pub(in crate::mechanical) fn condition(slug: &str, compares: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/ob:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"condition",{compares},"source":"extractor"}}"#
    )
}

/// An obligation of `kind` in `app.jobs.build`.
pub(in crate::mechanical) fn ob(slug: &str, kind: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/ob:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"{kind}","source":"extractor"}}"#
    )
}

/// A write of `Item.status` in `app.jobs.build` that writes the members
/// `names`.
pub(in crate::mechanical) fn write(slug: &str, names: &[&str]) -> String {
    let values = if names.is_empty() {
        String::new()
    } else {
        format!(r#","values":{}"#, members(names))
    };
    effect(
        slug,
        "write",
        &format!(
            r#","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}}{values}"#
        ),
    )
}

/// An effect of `kind` in `app.jobs.build`, with `fields` written between
/// its kind and its source.
pub(in crate::mechanical) fn effect(slug: &str, kind: &str, fields: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/effect:app-jobs-build-{slug}","site":"app/unit:app/site:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"{kind}"{fields},"source":"extractor"}}"#
    )
}

/// A callee site of `unit` whose outcome is the class `app.models.<class>`.
pub(in crate::mechanical) fn constructor(unit: &str, slug: &str, class: &str) -> String {
    format!(
        r#"{{"id":"app/unit:{unit}/site:app-jobs-build-{slug}","kind":"callee","outcome":{{"resolved":{{"module":"app.models","name":"{class}"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}"#
    )
}

/// An insert in `app.jobs.build` of `unit`, of the row the constructor at
/// `site` builds, with `given` its values.
pub(in crate::mechanical) fn insert(unit: &str, slug: &str, site: &str, given: &str) -> String {
    format!(
        r#"{{"id":"app/unit:{unit}/effect:app-jobs-build-{slug}","site":"app/unit:{unit}/site:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"write","pending":true,"insert":{{"site":"app/unit:{unit}/site:app-jobs-build-{site}","values":{given}}},"source":"extractor"}}"#
    )
}

/// The flow of `app.jobs.build`, with `steps` written as JSON over any
/// lines, in which `ob:` and `effect:` stand for those of `app.jobs.build`.
pub(in crate::mechanical) fn flow(steps: &str) -> String {
    let steps = steps
        .lines()
        .map(str::trim)
        .collect::<String>()
        .replace("\"ob:", "\"app/unit:app/ob:app-jobs-build-")
        .replace("\"effect:", "\"app/unit:app/effect:app-jobs-build-");
    format!(
        r#"{{"id":"app/unit:app/flow:app-jobs-build","in":{{"module":"app.jobs","name":"build"}},"steps":{steps},"source":"extractor"}}"#
    )
}

/// A write of `Item.status` in `app.jobs.<function>` that writes the
/// members `names`, with `raises` written after its values.
fn callee_write(function: &str, slug: &str, names: &[&str], raises: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/effect:app-jobs-{function}-{slug}","site":"app/unit:app/site:app-jobs-{function}-{slug}","in":{{"module":"app.jobs","name":"{function}"}},"kind":"write","pending":true,"on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}},"values":{}{raises},"source":"extractor"}}"#,
        members(names)
    )
}

/// The site of `app.jobs.build`'s call of `app.jobs.<function>`.
fn call_site(function: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/site:app-jobs-build-callee-{function}","kind":"callee","outcome":{{"resolved":{{"module":"app.jobs","name":"{function}"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}"#
    )
}

/// The flow of `app.jobs.<function>`, in whose `steps` `"ob:"` stands for
/// one obligation and `effect:` for the effects of the function.
fn callee_flow(function: &str, steps: &str) -> String {
    let steps = steps
        .replace(r#""ob:""#, r#""app/unit:app/ob:app-jobs-callee""#)
        .replace(
            r#""effect:"#,
            &format!(r#""app/unit:app/effect:app-jobs-{function}-"#),
        );
    format!(
        r#"{{"id":"app/unit:app/flow:app-jobs-{function}","in":{{"module":"app.jobs","name":"{function}"}},"steps":{steps},"source":"extractor"}}"#
    )
}

/// What stage 3 derives from `lines`, with the task `build` and the stored
/// class `Item`.
pub(in crate::mechanical) fn derived_with_build(lines: &[String]) -> Mechanical {
    let mut all = vec![TASK_BUILD.to_owned(), STORED_ITEM.to_owned()];
    all.extend_from_slice(lines);
    derived(&all.join("\n"))
}

/// A value as its member's name after `Status.`, or its literal.
fn short(value: &Written) -> &str {
    match value {
        Written::Member(member) => member.name.trim_start_matches("Status."),
        Written::Literal(literal) => literal,
    }
}

/// The one machine derived, its transitions each as `from -> to by`, `?`
/// for an unknown value and `by` the effect's slug after `app.jobs.build`'s,
/// or after `app.jobs`' for another function's.
fn transitions(mechanical: &Mechanical) -> Vec<String> {
    let [machine] = mechanical.machines.as_slice() else {
        panic!("one machine, not {:?}", mechanical.machines);
    };
    machine
        .transitions
        .iter()
        .map(|transition| {
            let from = match &transition.from {
                TransitionFrom::None => "none",
                TransitionFrom::Any => "any",
                TransitionFrom::Value(value) => short(value),
            };
            let to = transition.to.as_ref().map_or("?", short);
            let by = transition.by.as_str().rsplit("effect:app-jobs-").next();
            format!(
                "{from} -> {to} by {}",
                by.unwrap().trim_start_matches("build-")
            )
        })
        .collect()
}

/// `generate_report`'s claim: `if report.status != PENDING: return`, then
/// `report.status = RUNNING`.
#[test]
fn a_write_after_a_test_is_a_transition_from_the_tested_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        test("condition-pending", "ne", &["PENDING"]),
        ob("exit-return", "exit"),
        write("write-0", &["RUNNING"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"return":"ob:exit-return"}]}},
            {"effect":"effect:write-0"}
        ]"#,
        ),
    ]);
    let [machine]: &[Machine] = mechanical.machines.as_slice() else {
        panic!("one machine, not {:?}", mechanical.machines);
    };
    assert_eq!(
        machine.id.as_str(),
        "app/db/store:item/var:status/machine:status"
    );
    assert_eq!(transitions(&mechanical), ["PENDING -> RUNNING by write-0"]);
    assert!(
        mechanical
            .anchors
            .iter()
            .all(|anchor| anchor.id != machine.id),
        "a machine stands for no one place"
    );
}

/// `if item.status in (PENDING, FAILED)` leaves either; `not in (DONE,)`
/// that is false leaves `DONE`.
#[test]
fn an_in_test_that_is_true_gives_a_transition_from_each_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1"]),
        test("condition-waiting", "in", &["FAILED", "PENDING"]),
        test("condition-not-done", "not-in", &["DONE"]),
        ob("exit-return", "exit"),
        write("write-0", &["RUNNING"]),
        write("write-1", &["PENDING"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-waiting"},"then":[{"effect":"effect:write-0"},{"return":"ob:exit-return"}]}},
            {"if":{"test":{"ob":"ob:condition-not-done"},"else":[{"effect":"effect:write-1"}]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "DONE -> PENDING by write-1",
            "FAILED -> RUNNING by write-0",
            "PENDING -> RUNNING by write-0",
        ]
    );
}

/// `generate_report`'s `status-2` starts from `RUNNING`, which its own
/// claim wrote.
#[test]
fn an_own_earlier_write_establishes_its_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1"]),
        test("condition-pending", "ne", &["PENDING"]),
        ob("exit-return", "exit"),
        write("write-0", &["RUNNING"]),
        write("write-1", &["DONE"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"return":"ob:exit-return"}]}},
            {"effect":"effect:write-0"},
            {"effect":"effect:write-1"}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "PENDING -> RUNNING by write-0",
            "RUNNING -> DONE by write-1",
        ]
    );
}

#[test]
fn paths_that_establish_different_values_give_a_transition_from_each() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1"]),
        test("condition-pending", "eq", &["PENDING"]),
        test("condition-failed", "eq", &["FAILED"]),
        ob("exit-return", "exit"),
        write("write-0", &["RUNNING"]),
        write("write-1", &["DONE"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:write-0"}],"else":[
                {"if":{"test":{"ob":"ob:condition-failed"},"else":[{"return":"ob:exit-return"}]}}
            ]}},
            {"effect":"effect:write-1"}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "FAILED -> DONE by write-1",
            "PENDING -> RUNNING by write-0",
            "RUNNING -> DONE by write-1",
        ]
    );
}

/// The `false` path of `if item.status == PENDING` leaves no one value, so
/// the write after the `if` is from any value, and from no other.
#[test]
fn a_path_that_establishes_none_makes_it_from_any_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1"]),
        test("condition-pending", "eq", &["PENDING"]),
        write("write-0", &["RUNNING"]),
        write("write-1", &["DONE"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:write-0"}]}},
            {"effect":"effect:write-1"}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        ["any -> DONE by write-1", "PENDING -> RUNNING by write-0"]
    );
}

/// A test of another class's field, of a value that is no member or
/// literal, or by no operator, as `between`, leaves no value of
/// `Item.status`.
#[test]
fn a_test_of_another_field_or_of_no_known_value_establishes_none() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1", "write-2"]),
        condition(
            "condition-order-pending",
            &compares("Order", "eq", &members(&["PENDING"])),
        ),
        condition(
            "condition-wanted",
            r#""compares":{"store":{"class":{"module":"app.models","name":"Item"},"field":"status"},"op":"eq"}"#,
        ),
        condition(
            "condition-between",
            &format!(
                r#""compares":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}},"values":{}}}"#,
                members(&["PENDING"])
            ),
        ),
        write("write-0", &["RUNNING"]),
        write("write-1", &["DONE"]),
        write("write-2", &["FAILED"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-order-pending"},"then":[{"effect":"effect:write-0"}]}},
            {"if":{"test":{"ob":"ob:condition-wanted"},"then":[{"effect":"effect:write-1"}]}},
            {"if":{"test":{"ob":"ob:condition-between"},"then":[{"effect":"effect:write-2"}]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "any -> DONE by write-1",
            "any -> FAILED by write-2",
            "any -> RUNNING by write-0",
        ]
    );
}

/// `item.status = make()` writes a value stage 3 does not know: it is a
/// transition to an unknown value, and leaves the write after it none to
/// start from. A field nothing writes a known value of has no machine.
#[test]
fn a_write_with_no_values_is_one_transition_to_an_unknown_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0", "write-1"]),
        r#"{"id":"app/unit:app/field:app-models-item-note","owner":{"module":"app.models","name":"Item"},"name":"note","writes":["app/unit:app/effect:app-jobs-build-write-note"],"source":"extractor"}"#.to_owned(),
        test("condition-pending", "eq", &["PENDING"]),
        write("write-0", &[]),
        write("write-1", &["DONE"]),
        effect(
            "write-note",
            "write",
            r#","pending":true,"on":{"store":{"class":{"module":"app.models","name":"Item"},"field":"note"}}"#,
        ),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[
                {"effect":"effect:write-0"},
                {"effect":"effect:write-1"},
                {"effect":"effect:write-note"}
            ]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        ["any -> DONE by write-1", "PENDING -> ? by write-0"]
    );
}

/// `create_report`'s `s.add(Report(status=PENDING))`, a way in from no row,
/// is the activation's own write for a write after it. An insert of
/// another class, or in another unit, gives `Item.status` nothing.
#[test]
fn an_insert_is_a_transition_from_no_row() {
    let pending = format!(r#"[{{"field":"status","value":{}}}]"#, member("PENDING"));
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        insert("app", "callee-s-add-0", "callee-item", &pending),
        insert("app", "callee-s-add-1", "callee-order", &pending),
        insert("other", "callee-s-add-2", "callee-item", &pending),
        constructor("app", "callee-item", "Item"),
        constructor("app", "callee-order", "Order"),
        constructor("other", "callee-item", "Item"),
        write("write-0", &["RUNNING"]),
        flow(
            r#"[
            {"effect":"effect:callee-s-add-0"},
            {"effect":"effect:write-0"}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "none -> PENDING by callee-s-add-0",
            "PENDING -> RUNNING by write-0",
        ]
    );
}

/// `Item(status=wanted)` gives no value for `status`: a way in to an
/// unknown value, which is no state for the machine check.
#[test]
fn an_insert_with_no_value_is_a_way_in_to_an_unknown_value() {
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        insert(
            "app",
            "callee-s-add",
            "callee-item",
            r#"[{"field":"name","value":{"literal":"\"new\""}}]"#,
        ),
        constructor("app", "callee-item", "Item"),
        test("condition-pending", "eq", &["PENDING"]),
        write("write-0", &["RUNNING"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"effect":"effect:write-0"}]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        ["none -> ? by callee-s-add", "PENDING -> RUNNING by write-0"]
    );
}

/// `generate_report`'s `status-1`: `FAILED if … else PENDING`.
#[test]
fn a_write_of_two_values_is_two_transitions() {
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        test("condition-running", "ne", &["RUNNING"]),
        ob("exit-return", "exit"),
        write("write-0", &["FAILED", "PENDING"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-running"},"then":[{"return":"ob:exit-return"}]}},
            {"effect":"effect:write-0"}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "RUNNING -> FAILED by write-0",
            "RUNNING -> PENDING by write-0",
        ]
    );
}

/// A call leaves what its callee's writes of the variable can leave:
/// `mark()` writes `RUNNING` on every path, so only `RUNNING`; `maybe()`
/// writes `FAILED` on one path, so `FAILED` or what held before; and
/// `fail()`, which raises after it writes `DONE`, `DONE` or what held
/// before on its exception edge. The callees' own writes lie in no
/// behavior.
#[test]
fn a_call_whose_callee_writes_the_variable_establishes_what_it_writes() {
    let mechanical = derived_with_build(&[
        r#"{"id":"app/unit:app/field:app-models-item-status","owner":{"module":"app.models","name":"Item"},"name":"status","writes":["app/unit:app/effect:app-jobs-build-write-0","app/unit:app/effect:app-jobs-build-write-1","app/unit:app/effect:app-jobs-build-write-2","app/unit:app/effect:app-jobs-fail-write","app/unit:app/effect:app-jobs-mark-write","app/unit:app/effect:app-jobs-maybe-write"],"source":"extractor"}"#.to_owned(),
        test("condition-pending", "ne", &["PENDING"]),
        ob("exit-return", "exit"),
        ob("handler", "handler"),
        write("write-0", &["DONE"]),
        write("write-1", &["PENDING"]),
        write("write-2", &["RUNNING"]),
        callee_write("mark", "write", &["RUNNING"], ""),
        callee_write("maybe", "write", &["FAILED"], ""),
        callee_write("fail", "write", &["DONE"], &format!(r#","raises":[{TIMEOUT}]"#)),
        call_site("mark"),
        call_site("maybe"),
        call_site("fail"),
        callee_flow("mark", r#"[{"effect":"effect:write"}]"#),
        callee_flow(
            "maybe",
            r#"[{"if":{"test":{"ob":"ob:"},"then":[{"effect":"effect:write"}]}}]"#,
        ),
        callee_flow("fail", r#"[{"effect":"effect:write"}]"#),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"return":"ob:exit-return"}]}},
            {"call":"app/unit:app/site:app-jobs-build-callee-mark"},
            {"effect":"effect:write-0"},
            {"call":"app/unit:app/site:app-jobs-build-callee-maybe"},
            {"effect":"effect:write-1"},
            {"try":{"body":[{"call":"app/unit:app/site:app-jobs-build-callee-fail"}],"handlers":[
                {"ob":"ob:handler","body":[{"effect":"effect:write-2"}]}
            ]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "any -> DONE by fail-write",
            "any -> FAILED by maybe-write",
            "any -> RUNNING by mark-write",
            "DONE -> PENDING by write-1",
            "DONE -> RUNNING by write-2",
            "FAILED -> PENDING by write-1",
            "PENDING -> RUNNING by write-2",
            "RUNNING -> DONE by write-0",
        ]
    );
}

/// Each callee below writes `RUNNING`, and `build` writes `PENDING` after
/// each call: the write starts from `RUNNING` alone when the callee writes
/// on every path to its return, and from `PENDING` too when one path to
/// its end or to a `return` passes no write. A `raise` ends no such path,
/// an `assert` that holds goes on, a loop may not turn, a `try` writes on
/// every path when its body and every handler do or its `finally` does, a
/// `match` may match no case, and a call that recurses returns only
/// through a path that writes. Nothing follows a call that never returns,
/// so it comes last. Each callee line names whether the callee writes
/// on every path to its return (`always`), on some (`maybe`) or never
/// returns (`never`); in its steps, `W` and `V` are the callee's two
/// writes, `T` a test, `R` a `return`, `X` a `raise`, `A` an `assert`,
/// `Q` and `H` calls of `recurses` and `heads`, and `P` a call of a
/// function with no steps, which has no flow and so writes nothing.
#[test]
fn a_callee_writes_on_every_path_only_when_each_branch_does() {
    let notation = [
        ("T", r#"{"ob":"ob:"}"#),
        ("W", r#"{"effect":"effect:write"}"#),
        ("V", r#"{"effect":"effect:write-1"}"#),
        ("R", r#"{"return":"ob:"}"#),
        ("X", r#"{"raise":"ob:"}"#),
        ("A", r#"{"assert":{"test":{"ob":"ob:"}}}"#),
        (
            "Q",
            r#"{"call":"app/unit:app/site:app-jobs-build-callee-recurses"}"#,
        ),
        (
            "H",
            r#"{"call":"app/unit:app/site:app-jobs-build-callee-heads"}"#,
        ),
        (
            "P",
            r#"{"call":"app/unit:app/site:app-jobs-build-callee-passes"}"#,
        ),
    ];
    let callees = r#"
raises always [{"if":{"test":T,"then":[W],"else":[X]}}]
returns maybe [{"if":{"test":T,"then":[R]}},W]
both always [{"if":{"test":T,"then":[W],"else":[V]}}]
loops maybe [{"loop":{"ob":"ob:","body":[W]}}]
heads always [{"loop":{"ob":"ob:","head":[W]}}]
loop-returns maybe [{"loop":{"ob":"ob:","body":[R]}},W]
head-returns maybe [{"loop":{"ob":"ob:","head":[R],"body":[W]}},W]
handles maybe [{"try":{"body":[W],"handlers":[{"ob":"ob:"}]}}]
handles-too always [{"try":{"body":[W],"handlers":[{"ob":"ob:","body":[V]}]}}]
asserts maybe [{"if":{"test":T,"then":[W],"else":[A]}}]
try-else always [{"try":{"body":[A],"else":[W]}}]
finally always [{"try":{"body":[R],"finally":[W]}}]
finally-returns maybe [{"try":{"finally":[{"if":{"test":T,"then":[R]}}]}},W]
try-returns maybe [{"try":{"body":[R],"handlers":[{"ob":"ob:","body":[V]}]}},W]
matches maybe [{"match":{"cases":[{"ob":"ob:","body":[W]}]}}]
match-returns maybe [{"match":{"cases":[{"ob":"ob:","body":[R]}]}},W]
recurses always [{"if":{"test":T,"then":[Q],"else":[W]}}]
nested always [H]
skips maybe [{"if":{"test":T,"then":[W],"else":[P]}}]
never-returns never [X]"#;
    let mut writes = std::collections::BTreeSet::new();
    let mut lines = vec![
        test("condition-pending", "ne", &["PENDING"]),
        ob("exit-return", "exit"),
        call_site("passes"),
    ];
    let mut steps = vec![
        r#"{"if":{"test":{"ob":"ob:condition-pending"},"then":[{"return":"ob:exit-return"}]}}"#
            .to_owned(),
    ];
    let mut expected = Vec::new();
    for line in callees.lines().skip(1) {
        let [function, returns, steps_in_notation] = line.splitn(3, ' ').collect::<Vec<_>>()[..]
        else {
            panic!("a callee line is `<function> <always|maybe|never> <steps>`: {line}");
        };
        let sources: &[&str] = match returns {
            "always" => &["RUNNING"],
            "maybe" => &["PENDING", "RUNNING"],
            _ => &[],
        };
        let flow = notation
            .iter()
            .fold(steps_in_notation.to_owned(), |flow, (letter, step)| {
                flow.replace(letter, step)
            });
        lines.extend([call_site(function), callee_flow(function, &flow)]);
        for (letter, slug) in [("W", "write"), ("V", "write-1")] {
            if steps_in_notation.contains(letter) {
                lines.push(callee_write(function, slug, &["RUNNING"], ""));
                writes.insert(format!("app/unit:app/effect:app-jobs-{function}-{slug}"));
            }
        }
        lines.push(write(&format!("after-{function}"), &["PENDING"]));
        writes.insert(format!(
            "app/unit:app/effect:app-jobs-build-after-{function}"
        ));
        steps.extend([
            format!(r#"{{"call":"app/unit:app/site:app-jobs-build-callee-{function}"}}"#),
            format!(r#"{{"effect":"effect:after-{function}"}}"#),
        ]);
        for from in sources {
            expected.push(format!("{from} -> PENDING by after-{function}"));
        }
    }
    let writes: Vec<String> = writes.iter().map(|write| format!(r#""{write}""#)).collect();
    lines.push(format!(
        r#"{{"id":"app/unit:app/field:app-models-item-status","owner":{{"module":"app.models","name":"Item"}},"name":"status","writes":[{}],"source":"extractor"}}"#,
        writes.join(",")
    ));
    lines.push(flow(&format!("[{}]", steps.join(","))));
    let mechanical = derived_with_build(&lines);
    let mut derived = transitions(&mechanical);
    derived.retain(|transition| !transition.starts_with("any -> "));
    expected.sort();
    assert_eq!(derived, expected);
}

/// `requeue_stuck`: the rows a read returns pass its filters, so a write
/// in the loop over them starts from `RUNNING`, and from `PENDING`, which
/// the write left on an earlier turn. Of two filters on the variable, the
/// rows pass both.
#[test]
fn a_query_filter_establishes_its_value() {
    let filters = format!(
        r#","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"filters":[{{"text":"Item.age > 1"}},{{"text":"Item.status == Status.RUNNING",{}}},{{"text":"Item.status.in_(…)",{}}}]"#,
        compares("Item", "eq", &members(&["RUNNING"])),
        compares("Item", "in", &members(&["DONE", "RUNNING"])),
    );
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        effect("callee-query-filter-all", "read", &filters),
        ob("loop-for-item", "loop"),
        write("write-0", &["PENDING"]),
        flow(
            r#"[
            {"effect":"effect:callee-query-filter-all"},
            {"loop":{"ob":"ob:loop-for-item","body":[{"effect":"effect:write-0"}]}}
        ]"#,
        ),
    ]);
    assert_eq!(
        transitions(&mechanical),
        [
            "PENDING -> PENDING by write-0",
            "RUNNING -> PENDING by write-0",
        ]
    );
}

/// `UPDATE item SET status = 'RUNNING' WHERE status = 'PENDING'`.
#[test]
fn a_conditional_update_starts_from_its_filter() {
    let fields = format!(
        r#","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}},"field":"status"}}}},"values":{},"filters":[{{"text":"Item.status == Status.PENDING",{}}}]"#,
        members(&["RUNNING"]),
        compares("Item", "eq", &members(&["PENDING"])),
    );
    let mechanical = derived_with_build(&[
        status(&["callee-query-filter-update"]),
        effect("callee-query-filter-update", "write", &fields),
        flow(r#"[{"effect":"effect:callee-query-filter-update"}]"#),
    ]);
    assert_eq!(
        transitions(&mechanical),
        ["PENDING -> RUNNING by callee-query-filter-update"]
    );
}

/// A read that raises returns no rows, so its filters leave nothing: the
/// handler's write starts from what the test before the read left.
#[test]
fn an_effect_that_raises_establishes_nothing() {
    let filters = format!(
        r#","on":{{"store":{{"class":{{"module":"app.models","name":"Item"}}}}}},"raises":[{TIMEOUT}],"filters":[{{"text":"Item.status == Status.DONE",{}}}]"#,
        compares("Item", "eq", &members(&["DONE"])),
    );
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        test("condition-pending", "ne", &["PENDING"]),
        ob("exit-return", "exit"),
        ob("handler", "handler"),
        effect("callee-query-filter-all", "read", &filters),
        write("write-0", &["FAILED"]),
        flow(
            r#"[
            {"if":{"test":{"ob":"ob:condition-pending"},"then":[{"return":"ob:exit-return"}]}},
            {"try":{"body":[{"effect":"effect:callee-query-filter-all"}],"handlers":[
                {"ob":"ob:handler","body":[{"effect":"effect:write-0"}]}
            ]}}
        ]"#,
        ),
    ]);
    assert_eq!(transitions(&mechanical), ["PENDING -> FAILED by write-0"]);
}

/// A write in a function no handler is, as a repository's, lies in no
/// behavior, so no path to it is known: it is from any value.
#[test]
fn a_write_in_no_behavior_is_from_any_value() {
    let mechanical = derived(
        &[
            STORED_ITEM.to_owned(),
            status(&["write-0"]),
            write("write-0", &["DONE"]),
        ]
        .join("\n"),
    );
    assert_eq!(transitions(&mechanical), ["any -> DONE by write-0"]);
}

/// A write after a `return` runs on no path: it makes no transition, and a
/// variable with no other write has no machine.
#[test]
fn a_write_no_path_reaches_is_no_transition() {
    let mechanical = derived_with_build(&[
        status(&["write-0"]),
        ob("exit-return", "exit"),
        write("write-0", &["DONE"]),
        flow(r#"[{"return":"ob:exit-return"},{"effect":"effect:write-0"}]"#),
    ]);
    assert_eq!(mechanical.machines, []);
    assert_eq!(mechanical.state_vars.len(), 1);
}
