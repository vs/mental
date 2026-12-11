use mental_model::{
    Anchor, Behavior, EdgeWhen, Id, Lines, Predicate, PredicateFrom, StandsFor, jsonl,
};

use super::super::Mechanical;
use super::{Predicates, keep};
use crate::mechanical::tests::derived;

const TASK_BUILD: &str = r#"{"id":"app/unit:app/entry:task-app-jobs-build","kind":{"task":{"handler":{"module":"app.jobs","name":"build"}}},"site":"app/unit:app/site:app-jobs-build-decorator-app-task","source":"extractor"}"#;
const TIMEOUT: &str =
    r#"{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame.errors","name":"Timeout"}"#;
const LOST: &str =
    r#"{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame.errors","name":"Lost"}"#;

/// An obligation of `kind` in `app.jobs.build`, whose slug, after the
/// function's, is `slug`.
fn ob(slug: &str, kind: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/ob:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"{kind}","source":"extractor"}}"#
    )
}

/// An effect of `kind` in `app.jobs.build`, with `fields` written between
/// its kind and its source.
fn effect(slug: &str, kind: &str, fields: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/effect:app-jobs-build-{slug}","site":"app/unit:app/site:app-jobs-build-{slug}","in":{{"module":"app.jobs","name":"build"}},"kind":"{kind}"{fields},"source":"extractor"}}"#
    )
}

/// A handler-type site of `app.jobs.build` that finds `outcome`.
fn handler_type(slug: &str, outcome: &str) -> String {
    format!(
        r#"{{"id":"app/unit:app/site:app-jobs-build-{slug}","kind":"handler-type","outcome":{outcome},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}"#
    )
}

/// The flow of `name` in `app.jobs`, with `steps` written as JSON over any
/// lines, in which `ob:`, `effect:` and `site:` stand for those of
/// `app.jobs.build`.
fn flow(name: &str, steps: &str) -> String {
    let steps = steps
        .lines()
        .map(str::trim)
        .collect::<String>()
        .replace("\"ob:", "\"app/unit:app/ob:app-jobs-build-")
        .replace("\"effect:", "\"app/unit:app/effect:app-jobs-build-")
        .replace("\"site:", "\"app/unit:app/site:app-jobs-build-");
    let slug = name.replace('_', "-");
    format!(
        r#"{{"id":"app/unit:app/flow:app-jobs-{slug}","in":{{"module":"app.jobs","name":"{name}"}},"steps":{steps},"source":"extractor"}}"#
    )
}

/// The one behavior derived.
fn behavior(mechanical: &Mechanical) -> &Behavior {
    let [behavior] = mechanical.behaviors.as_slice() else {
        panic!("one behavior, not {:?}", mechanical.behaviors);
    };
    behavior
}

/// The last segment of a node ID, or `-` for out of the behavior.
fn short(node: Option<&Id>) -> String {
    node.map_or_else(
        || "-".to_owned(),
        |node| node.as_str().rsplit("/n:").next().unwrap().to_owned(),
    )
}

/// Each node as its slug and kind, and the predicates it decides by their
/// slug after the handler's.
fn nodes(behavior: &Behavior) -> Vec<String> {
    behavior
        .nodes
        .iter()
        .map(|node| {
            let decides = node.decides.iter().map(|predicate| {
                predicate
                    .as_str()
                    .rsplit("pred:app-jobs-build-")
                    .next()
                    .unwrap()
            });
            let mut line = format!("{} {:?}", short(Some(&node.id)), node.kind);
            for predicate in decides {
                line.push(' ');
                line.push_str(predicate);
            }

            line
        })
        .collect()
}

/// Each edge as `from -> to` and when it is taken.
fn edges(behavior: &Behavior) -> Vec<String> {
    behavior
        .edges
        .iter()
        .map(|edge| {
            let when = match &edge.when {
                None => String::new(),
                Some(EdgeWhen::Raises(raised)) => format!(" raises {}", raised.name),
                Some(when) => format!(" {when:?}"),
            };
            format!(
                "{} -> {}{when}",
                short(edge.from.as_ref()),
                short(edge.to.as_ref())
            )
        })
        .collect()
}

#[test]
fn every_obligation_of_a_handler_is_on_a_branch() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        ob("condition-ready", "condition"),
        ob("exit-return", "exit"),
        ob("loop-while-true", "loop"),
        ob("condition-done", "condition"),
        ob("exit-break", "exit"),
        ob("exit-continue", "exit"),
        ob("handler-timeout", "handler"),
        ob("exit-raise-0", "exit"),
        ob("exit-raise-1", "exit"),
        effect("callee-get", "read", ""),
        effect("callee-put", "write", ""),
        handler_type("handler-type-timeout", &format!(r#"{{"external":{TIMEOUT}}}"#)),
        flow("build", r#"[
            {"if":{"test":{"ob":"ob:condition-ready"},"then":[{"return":"ob:exit-return"}],"else":[{"effect":"effect:callee-get"}]}},
            {"loop":{"ob":"ob:loop-while-true","body":[
                {"if":{"test":{"ob":"ob:condition-done"},"then":[{"break":"ob:exit-break"}]}},
                {"continue":"ob:exit-continue"}
            ]}},
            {"try":{"body":[{"raise":"ob:exit-raise-0"}],"handlers":[
                {"ob":"ob:handler-timeout","types":["site:handler-type-timeout"],"body":[{"raise":"ob:exit-raise-1"}]}
            ]}},
            {"effect":"effect:callee-put"}
        ]"#),
    ].join("\n"));
    let behavior = behavior(&mechanical);
    assert_eq!(behavior.id.as_str(), "app/worker/beh:build");
    assert_eq!(behavior.port.as_str(), "app/worker/port:build");
    let on_a_node: Vec<&Id> = behavior
        .nodes
        .iter()
        .filter_map(|node| match &node.stands_for {
            StandsFor::Obligation(ob) => Some(ob),
            StandsFor::Effect(_) | StandsFor::Site(_) | StandsFor::Starts(_) => None,
        })
        .collect();
    let mut obligations: Vec<String> = on_a_node.iter().map(ToString::to_string).collect();
    obligations.sort();
    assert_eq!(obligations.len(), 9, "{obligations:?}");
    assert_eq!(
        edges(behavior),
        [
            "- -> condition-ready",
            "callee-get -> loop-while-true",
            "callee-put -> -",
            "condition-done -> exit-break True",
            "condition-done -> exit-continue False",
            "condition-ready -> callee-get False",
            "condition-ready -> exit-return True",
            "exit-break -> exit-raise-0",
            "exit-continue -> loop-while-true",
            "exit-raise-0 -> - Raise",
            "exit-raise-0 -> handler-timeout Raise",
            "exit-raise-1 -> - Raise",
            "exit-return -> -",
            "handler-timeout -> exit-raise-1",
            "loop-while-true -> condition-done Iterate",
            "loop-while-true -> exit-raise-0 Done",
        ]
    );
    assert_eq!(
        mechanical
            .anchors
            .iter()
            .find(|anchor| anchor.id == behavior.id)
            .map(|anchor| anchor.quote.as_str()),
        Some("app/unit:app/flow:app-jobs-build")
    );
}

#[test]
fn a_condition_with_two_operands_is_two_predicates() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        ob("condition-ready", "condition"),
        ob("condition-late", "condition"),
        ob("condition-lost", "condition"),
        ob("exit-return", "exit"),
        flow("build", r#"[
            {"if":{"test":{"or":[{"ob":"ob:condition-ready"},{"and":[{"not":{"ob":"ob:condition-late"}},{"ob":"ob:condition-lost"}]}]},"then":[{"return":"ob:exit-return"}]}}
        ]"#),
    ].join("\n"));
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "condition-ready Condition condition-ready",
            "condition-late Condition condition-late",
            "condition-lost Condition condition-lost",
            "exit-return Exit",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> condition-ready",
            "condition-late -> - True",
            "condition-late -> condition-lost False",
            "condition-lost -> - False",
            "condition-lost -> exit-return True",
            "condition-ready -> condition-late False",
            "condition-ready -> exit-return True",
            "exit-return -> -",
        ]
    );
    assert_eq!(
        jsonl::write(&mechanical.predicates),
        r#"{"id":"app/worker/pred:app-jobs-build-condition-late","from":{"obligation":"app/unit:app/ob:app-jobs-build-condition-late"}}
{"id":"app/worker/pred:app-jobs-build-condition-lost","from":{"obligation":"app/unit:app/ob:app-jobs-build-condition-lost"}}
{"id":"app/worker/pred:app-jobs-build-condition-ready","from":{"obligation":"app/unit:app/ob:app-jobs-build-condition-ready"}}
"#
    );
}

#[test]
fn a_node_lists_the_predicates_it_decides() {
    let filter = r#""filters":[{"text":"Item.count > 1"},{"text":"Item.state == State.OPEN"}]"#;
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            effect("callee-query-filter-all", "read", &format!(",{filter}")),
            effect("callee-query-filter-update", "write", &format!(",{filter}")),
            effect("callee-get", "read", ""),
            ob("condition-ready", "condition"),
            flow(
                "build",
                r#"[
            {"effect":"effect:callee-query-filter-all"},
            {"effect":"effect:callee-query-filter-update"},
            {"effect":"effect:callee-get"},
            {"assert":{"test":{"ob":"ob:condition-ready"}}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "callee-query-filter-all Read callee-query-filter-all-item-count-1 callee-query-filter-all-item-state-state-open",
            "callee-query-filter-update Write callee-query-filter-update-item-count-1 callee-query-filter-update-item-state-state-open",
            "callee-get Read",
            "condition-ready Condition condition-ready",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> callee-query-filter-all",
            "callee-get -> condition-ready",
            "callee-query-filter-all -> callee-query-filter-update",
            "callee-query-filter-update -> callee-get",
            "condition-ready -> - True",
            "condition-ready -> - False",
        ]
    );
}

#[test]
fn an_effect_is_one_node() {
    let raises = format!(r#","raises":[{LOST},{TIMEOUT}]"#);
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        effect("callee-send-0", "send", &raises),
        effect("callee-send-1", "send", &raises),
        effect("callee-send-2", "send", &raises),
        effect("callee-close", "flush", ""),
        ob("handler-timeout", "handler"),
        ob("handler-exception", "handler"),
        ob("handler", "handler"),
        ob("handler-oserror", "handler"),
        handler_type("handler-type-timeout", &format!(r#"{{"external":{TIMEOUT}}}"#)),
        handler_type(
            "handler-type-exception",
            r#"{"external":{"package":"stdlib","module":"builtins","name":"Exception"}}"#,
        ),
        handler_type(
            "handler-type-oserror",
            r#"{"external":{"package":"stdlib","module":"builtins","name":"OSError"}}"#,
        ),
        handler_type("handler-type-app-error", r#"{"resolved":{"module":"app.errors","name":"AppError"}}"#),
        flow("build", r#"[
            {"try":{"body":[{"effect":"effect:callee-send-0"}],"handlers":[
                {"ob":"ob:handler-oserror","types":["site:handler-type-oserror","site:handler-type-app-error"]},
                {"ob":"ob:handler-timeout","types":["site:handler-type-timeout"]}
            ]}},
            {"try":{"body":[{"try":{"body":[{"effect":"effect:callee-send-1"}],"finally":[{"effect":"effect:callee-close"}]}}],"handlers":[
                {"ob":"ob:handler-exception","types":["site:handler-type-exception"]}
            ]}},
            {"try":{"body":[{"effect":"effect:callee-send-2"}],"handlers":[{"ob":"ob:handler"}]}}
        ]"#),
    ].join("\n"));
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "callee-send-0 Send callee-send-0-raises-lost callee-send-0-raises-timeout",
            "handler-oserror Handler",
            "handler-timeout Handler",
            "callee-send-1 Send callee-send-1-raises-lost callee-send-1-raises-timeout",
            "callee-close Flush",
            "handler-exception Handler",
            "callee-send-2 Send callee-send-2-raises-lost callee-send-2-raises-timeout",
            "handler Handler",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> callee-send-0",
            "callee-close -> callee-send-2",
            "callee-send-0 -> - raises Lost",
            "callee-send-0 -> callee-send-1",
            "callee-send-0 -> handler-timeout raises Timeout",
            "callee-send-1 -> callee-close",
            "callee-send-1 -> handler-exception raises Lost",
            "callee-send-1 -> handler-exception raises Timeout",
            "callee-send-2 -> -",
            "callee-send-2 -> handler raises Lost",
            "callee-send-2 -> handler raises Timeout",
            "handler -> -",
            "handler-exception -> callee-send-2",
            "handler-oserror -> callee-send-1",
            "handler-timeout -> callee-send-1",
        ]
    );
}

/// The predicates derived, one canonical line each.
fn predicates(mechanical: &Mechanical) -> String {
    jsonl::write(&mechanical.predicates)
}

/// The quote of the anchor of each predicate, in the order of their IDs.
fn predicate_anchors(mechanical: &Mechanical) -> Vec<&str> {
    let mut anchored: Vec<(&Id, &str)> = mechanical
        .anchors
        .iter()
        .filter(|anchor| anchor.id.as_str().contains("/pred:"))
        .map(|anchor| (&anchor.id, anchor.quote.as_str()))
        .collect();
    anchored.sort_unstable();
    anchored.into_iter().map(|(_, quote)| quote).collect()
}

#[test]
fn an_exception_edge_out_of_an_effect_gets_a_raises_predicate_its_node_decides() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            effect("callee-send", "send", &format!(r#","raises":[{TIMEOUT}]"#)),
            effect("callee-put", "write", &format!(r#","raises":[{LOST}]"#)),
            ob("handler-timeout", "handler"),
            handler_type(
                "handler-type-timeout",
                &format!(r#"{{"external":{TIMEOUT}}}"#),
            ),
            flow(
                "build",
                r#"[
            {"try":{"body":[{"effect":"effect:callee-send"}],"handlers":[
                {"ob":"ob:handler-timeout","types":["site:handler-type-timeout"]}
            ]}},
            {"effect":"effect:callee-put"}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "callee-send Send callee-send-raises-timeout",
            "handler-timeout Handler",
            "callee-put Write callee-put-raises-lost",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> callee-send",
            "callee-put -> -",
            "callee-put -> - raises Lost",
            "callee-send -> callee-put",
            "callee-send -> handler-timeout raises Timeout",
            "handler-timeout -> callee-put",
        ]
    );
    assert_eq!(
        predicates(&mechanical),
        format!(
            r#"{{"id":"app/worker/pred:app-jobs-build-callee-put-raises-lost","from":{{"raises":{{"node":"app/worker/beh:build/n:callee-put","exception":{LOST}}}}}}}
{{"id":"app/worker/pred:app-jobs-build-callee-send-raises-timeout","from":{{"raises":{{"node":"app/worker/beh:build/n:callee-send","exception":{TIMEOUT}}}}}}}
"#
        )
    );
    assert_eq!(
        predicate_anchors(&mechanical),
        [
            "app/unit:app/effect:app-jobs-build-callee-put",
            "app/unit:app/effect:app-jobs-build-callee-send",
        ]
    );
}

#[test]
fn two_exceptions_out_of_one_effect_get_two_predicates() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            effect(
                "callee-send",
                "send",
                &format!(r#","raises":[{LOST},{TIMEOUT}]"#),
            ),
            flow("build", r#"[{"effect":"effect:callee-send"}]"#),
        ]
        .join("\n"),
    );
    assert_eq!(
        nodes(behavior(&mechanical)),
        ["callee-send Send callee-send-raises-lost callee-send-raises-timeout"]
    );
    assert_eq!(mechanical.predicates.len(), 2);
}

/// Two exceptions of one name from two modules, each its own fork, get two
/// predicates: one ID would hold only the last.
#[test]
fn two_exceptions_of_one_name_out_of_one_effect_are_counted() {
    let other =
        r#"{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame.other","name":"Lost"}"#;
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            effect(
                "callee-send",
                "send",
                &format!(r#","raises":[{LOST},{other}]"#),
            ),
            flow("build", r#"[{"effect":"effect:callee-send"}]"#),
        ]
        .join("\n"),
    );
    assert_eq!(
        predicates(&mechanical),
        format!(
            r#"{{"id":"app/worker/pred:app-jobs-build-callee-send-raises-lost-0","from":{{"raises":{{"node":"app/worker/beh:build/n:callee-send","exception":{LOST}}}}}}}
{{"id":"app/worker/pred:app-jobs-build-callee-send-raises-lost-1","from":{{"raises":{{"node":"app/worker/beh:build/n:callee-send","exception":{other}}}}}}}
"#
        )
    );
}

#[test]
fn a_loop_gets_a_turns_predicate_its_node_decides() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            ob("loop-while-more", "loop"),
            ob("loop-for-item-in-items", "loop"),
            effect("callee-put", "write", ""),
            flow(
                "build",
                r#"[
            {"loop":{"ob":"ob:loop-while-more","body":[
                {"loop":{"ob":"ob:loop-for-item-in-items","body":[{"effect":"effect:callee-put"}]}}
            ]}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    assert_eq!(
        nodes(behavior(&mechanical)),
        [
            "loop-while-more Loop loop-while-more-turns",
            "loop-for-item-in-items Loop loop-for-item-in-items-turns",
            "callee-put Write",
        ]
    );
    assert_eq!(
        predicates(&mechanical),
        r#"{"id":"app/worker/pred:app-jobs-build-loop-for-item-in-items-turns","from":{"turns":"app/worker/beh:build/n:loop-for-item-in-items"}}
{"id":"app/worker/pred:app-jobs-build-loop-while-more-turns","from":{"turns":"app/worker/beh:build/n:loop-while-more"}}
"#
    );
    assert_eq!(
        predicate_anchors(&mechanical),
        [
            "app/unit:app/ob:app-jobs-build-loop-for-item-in-items",
            "app/unit:app/ob:app-jobs-build-loop-while-more",
        ]
    );
}

/// One handler behind two routes gives one service two behaviors with the
/// same predicates. Each predicate is one record, whose node is in the
/// behavior with the lowest ID, and both behaviors' nodes decide it.
#[test]
fn a_handler_behind_two_entries_gives_each_predicate_once() {
    let route = |n: usize, method: &str| {
        format!(
            r#"{{"id":"app/unit:app/entry:route-app-jobs-build-{n}","kind":{{"route":{{"handler":{{"module":"app.jobs","name":"build"}},"method":"{method}","path":"/"}}}},"site":"app/unit:app/site:app-jobs-build-decorator-app-{n}","source":"extractor"}}"#
        )
    };
    let mechanical = derived(
        &[
            route(0, "GET"),
            route(1, "POST"),
            ob("condition-ready", "condition"),
            ob("loop-while-more", "loop"),
            effect("callee-send", "send", &format!(r#","raises":[{LOST}]"#)),
            flow(
                "build",
                r#"[
            {"if":{"test":{"ob":"ob:condition-ready"}}},
            {"loop":{"ob":"ob:loop-while-more","body":[{"effect":"effect:callee-send"}]}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let mut ids: Vec<&str> = mechanical
        .predicates
        .iter()
        .map(|predicate| predicate.id.as_str())
        .collect();
    ids.sort_unstable();
    assert_eq!(
        ids,
        [
            "app/api/pred:app-jobs-build-callee-send-raises-lost",
            "app/api/pred:app-jobs-build-condition-ready",
            "app/api/pred:app-jobs-build-loop-while-more-turns",
        ]
    );
    let lowest = mechanical
        .behaviors
        .iter()
        .map(|behavior| &behavior.id)
        .min()
        .expect("two behaviors");
    assert_eq!(mechanical.behaviors.len(), 2);
    for predicate in &mechanical.predicates {
        if let PredicateFrom::Raises { node, .. } | PredicateFrom::Turns(node) = &predicate.from {
            assert_eq!(node.parent().as_ref(), Some(lowest), "{}", predicate.id);
        }
        for behavior in &mechanical.behaviors {
            assert!(
                behavior
                    .nodes
                    .iter()
                    .any(|node| node.decides.contains(&predicate.id)),
                "{} decides {}",
                behavior.id,
                predicate.id
            );
        }
    }
}

/// The record kept for a predicate is the one of the lowest behavior,
/// whichever behavior comes first.
#[test]
fn the_record_kept_for_a_predicate_is_the_lowest_behaviors() {
    let record = |behavior: &str| {
        let id = Id::parse("app/api/pred:app-jobs-build-loop-turns").unwrap();
        let node = Id::parse(&format!("{behavior}/n:loop")).unwrap();
        let anchor = Anchor {
            id: id.clone(),
            path: "app/jobs.py".to_owned(),
            lines: Lines::new(1, 1).unwrap(),
            quote: behavior.to_owned(),
        };
        let predicate = Predicate {
            id,
            from: PredicateFrom::Turns(node),
            name: None,
        };
        (Id::parse(behavior).unwrap(), predicate, anchor)
    };
    let (low, high) = ("app/api/beh:a", "app/api/beh:b");
    for order in [[low, high], [high, low]] {
        let mut predicates = Predicates::new();
        for behavior in order {
            let (behavior, predicate, anchor) = record(behavior);
            keep(&mut predicates, &behavior, predicate, anchor);
        }
        let kept: Vec<_> = predicates.into_values().collect();
        assert_eq!(kept, [record(low)], "{order:?}");
    }
}

/// A `raise` is an exit: where it goes is not decided at it.
#[test]
fn a_raise_statement_is_no_raises_predicate() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            ob("exit-raise", "exit"),
            ob("handler", "handler"),
            flow(
                "build",
                r#"[
            {"try":{"body":[{"raise":"ob:exit-raise"}],"handlers":[{"ob":"ob:handler"}]}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let behavior = behavior(&mechanical);
    assert_eq!(nodes(behavior), ["exit-raise Exit", "handler Handler"]);
    assert_eq!(
        edges(behavior),
        [
            "- -> exit-raise",
            "exit-raise -> - Raise",
            "exit-raise -> handler Raise",
            "handler -> -",
        ]
    );
    assert_eq!(mechanical.predicates, []);
}

/// A call of a function with no steps, which has no flow, is no node, and
/// in a callee lets out nothing.
#[test]
fn a_call_to_a_repository_function_is_one_call_node_with_its_callees_exceptions() {
    let callee = |name: &str| {
        format!(
            r#"{{"id":"app/unit:app/site:app-jobs-build-callee-{name}","kind":"callee","outcome":{{"resolved":{{"module":"app.jobs","name":"{name}"}}}},"checker":{{"name":"ty","version":"0"}},"source":"extractor"}}"#
        )
    };
    let raising = |slug: &str, within: &str, raised: &str| {
        format!(
            r#"{{"id":"app/unit:app/effect:app-jobs-{slug}","site":"app/unit:app/site:app-jobs-{slug}","in":{{"module":"app.jobs","name":"{within}"}},"kind":"send","raises":[{raised}],"source":"extractor"}}"#
        )
    };
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        callee("send"),
        callee("name"),
        r#"{"id":"app/unit:app/site:app-jobs-send-callee-send","kind":"callee","outcome":{"resolved":{"module":"app.jobs","name":"send"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        r#"{"id":"app/unit:app/site:app-jobs-send-callee-retry","kind":"callee","outcome":{"resolved":{"module":"app.jobs","name":"retry"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        r#"{"id":"app/unit:app/site:app-jobs-send-callee-name","kind":"callee","outcome":{"resolved":{"module":"app.jobs","name":"name"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        r#"{"id":"app/unit:app/site:app-jobs-send-handler-type-lost","kind":"handler-type","outcome":{"external":{"package":{"pin":"app/unit:app/pin:frame"},"module":"frame.errors","name":"Lost"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        raising("send-callee-flush", "send", LOST),
        raising("retry-callee-publish", "retry", TIMEOUT),
        r#"{"id":"app/unit:app/ob:app-jobs-send-handler-lost","in":{"module":"app.jobs","name":"send"},"kind":"handler","source":"extractor"}"#.to_owned(),
        flow("send", r#"[
            {"call":"app/unit:app/site:app-jobs-send-callee-send"},
            {"call":"app/unit:app/site:app-jobs-send-callee-name"},
            {"try":{"body":[{"effect":"app/unit:app/effect:app-jobs-send-callee-flush"}],"handlers":[
                {"ob":"app/unit:app/ob:app-jobs-send-handler-lost","types":["app/unit:app/site:app-jobs-send-handler-type-lost"],"body":[{"call":"app/unit:app/site:app-jobs-send-callee-retry"}]}
            ]}}
        ]"#),
        flow("retry", r#"[{"effect":"app/unit:app/effect:app-jobs-retry-callee-publish"}]"#),
        flow("build", r#"[{"call":"site:callee-name"},{"call":"site:callee-send"}]"#),
    ].join("\n"));
    let behavior = behavior(&mechanical);
    assert_eq!(nodes(behavior), ["callee-send Call"]);
    assert_eq!(
        behavior.nodes[0].stands_for,
        StandsFor::Site(Id::parse("app/unit:app/site:app-jobs-build-callee-send").unwrap())
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> callee-send",
            "callee-send -> -",
            "callee-send -> - raises Timeout",
        ]
    );
}

/// A handler whose flow makes no node, as one that only calls a function
/// with no flow, has no behavior.
#[test]
fn a_handler_whose_flow_makes_no_node_has_no_behavior() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        r#"{"id":"app/unit:app/site:app-jobs-build-callee-name","kind":"callee","outcome":{"resolved":{"module":"app.jobs","name":"name"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        flow("build", r#"[{"call":"site:callee-name"}]"#),
    ].join("\n"));
    assert_eq!(mechanical.behaviors, []);
    assert_eq!(mechanical.predicates, []);
}

#[test]
fn a_test_in_a_called_function_is_no_predicate() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        r#"{"id":"app/unit:app/site:app-jobs-build-callee-check","kind":"callee","outcome":{"resolved":{"module":"app.jobs","name":"check"}},"checker":{"name":"ty","version":"0"},"source":"extractor"}"#.to_owned(),
        r#"{"id":"app/unit:app/ob:app-jobs-check-condition-ready","in":{"module":"app.jobs","name":"check"},"kind":"condition","source":"extractor"}"#.to_owned(),
        flow("check", r#"[{"if":{"test":{"ob":"app/unit:app/ob:app-jobs-check-condition-ready"}}}]"#),
        flow("build", r#"[{"call":"site:callee-check"}]"#),
    ].join("\n"));
    assert_eq!(nodes(behavior(&mechanical)), ["callee-check Call"]);
    assert_eq!(mechanical.predicates, []);
}

#[test]
fn two_filters_of_one_read_with_one_slug_are_counted() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        effect(
            "callee-query-filter-all",
            "read",
            r#","filters":[{"text":"Item.count"},{"text":"Item.state == open"},{"text":"Item.state(open)"}]"#,
        ),
        flow("build", r#"[{"effect":"effect:callee-query-filter-all"}]"#),
    ].join("\n"));
    assert_eq!(
        jsonl::write(&mechanical.predicates),
        r#"{"id":"app/worker/pred:app-jobs-build-callee-query-filter-all-item-count","from":{"filter":{"effect":"app/unit:app/effect:app-jobs-build-callee-query-filter-all","text":"Item.count"}}}
{"id":"app/worker/pred:app-jobs-build-callee-query-filter-all-item-state-open-0","from":{"filter":{"effect":"app/unit:app/effect:app-jobs-build-callee-query-filter-all","text":"Item.state == open"}}}
{"id":"app/worker/pred:app-jobs-build-callee-query-filter-all-item-state-open-1","from":{"filter":{"effect":"app/unit:app/effect:app-jobs-build-callee-query-filter-all","text":"Item.state(open)"}}}
"#
    );
}

#[test]
fn a_predicate_slug_comes_from_its_symbols() {
    let route = r#"{"id":"app/unit:app/entry:route-app-jobs-build","kind":{"route":{"handler":{"module":"app.jobs","name":"build"},"method":"GET","path":"/"}},"site":"app/unit:app/site:app-jobs-build-decorator-app-get","source":"extractor"}"#;
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            route.to_owned(),
            effect(
                "callee-query-filter-all",
                "read",
                r#","filters":[{"text":"Item.state == State.OPEN"}]"#,
            ),
            ob("condition-item-count-1", "condition"),
            flow(
                "build",
                r#"[
            {"effect":"effect:callee-query-filter-all"},
            {"if":{"test":{"ob":"ob:condition-item-count-1"}}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let predicates: Vec<&str> = mechanical
        .predicates
        .iter()
        .map(|predicate| predicate.id.as_str())
        .collect();
    assert_eq!(
        predicates,
        [
            "app/api/pred:app-jobs-build-callee-query-filter-all-item-state-state-open",
            "app/api/pred:app-jobs-build-condition-item-count-1",
            "app/worker/pred:app-jobs-build-callee-query-filter-all-item-state-state-open",
            "app/worker/pred:app-jobs-build-condition-item-count-1",
        ]
    );
    assert_eq!(
        predicate_anchors(&mechanical),
        [
            "app/unit:app/effect:app-jobs-build-callee-query-filter-all",
            "app/unit:app/ob:app-jobs-build-condition-item-count-1",
            "app/unit:app/effect:app-jobs-build-callee-query-filter-all",
            "app/unit:app/ob:app-jobs-build-condition-item-count-1",
        ]
    );
}

#[test]
fn a_loop_iterates_into_its_head_and_is_done_into_its_else() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            ob("loop-while-more", "loop"),
            ob("loop-for-item-in-items", "loop"),
            effect("callee-more", "read", ""),
            effect("callee-put", "write", ""),
            effect("callee-done", "flush", ""),
            flow(
                "build",
                r#"[
            {"loop":{"ob":"ob:loop-while-more","head":[{"effect":"effect:callee-more"}],"body":[
                {"loop":{"ob":"ob:loop-for-item-in-items"}},
                {"effect":"effect:callee-put"}
            ],"else":[{"effect":"effect:callee-done"}]}}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    assert_eq!(
        edges(behavior(&mechanical)),
        [
            "- -> loop-while-more",
            "callee-done -> -",
            "callee-more -> loop-for-item-in-items",
            "callee-put -> loop-while-more",
            "loop-for-item-in-items -> callee-put Done",
            "loop-for-item-in-items -> loop-for-item-in-items Iterate",
            "loop-while-more -> callee-done Done",
            "loop-while-more -> callee-more Iterate",
        ]
    );
}

/// `while True:` always takes its first turn and leaves only by a `break`,
/// so its node decides nothing, has no `done` edge, and its `else` is no
/// node.
#[test]
fn an_endless_loop_only_iterates_and_its_else_is_dropped() {
    let mechanical = derived(
        &[
            TASK_BUILD.to_owned(),
            ob("loop-while-true", "loop"),
            ob("condition-done", "condition"),
            ob("exit-break", "exit"),
            effect("callee-put", "write", ""),
            effect("callee-done", "flush", ""),
            effect("callee-close", "flush", ""),
            flow(
                "build",
                r#"[
            {"loop":{"ob":"ob:loop-while-true","endless":true,"body":[
                {"effect":"effect:callee-put"},
                {"if":{"test":{"ob":"ob:condition-done"},"then":[{"break":"ob:exit-break"}]}}
            ],"else":[{"effect":"effect:callee-done"}]}},
            {"effect":"effect:callee-close"}
        ]"#,
            ),
        ]
        .join("\n"),
    );
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "loop-while-true Loop",
            "callee-put Write",
            "condition-done Condition condition-done",
            "exit-break Exit",
            "callee-close Flush",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> loop-while-true",
            "callee-close -> -",
            "callee-put -> condition-done",
            "condition-done -> exit-break True",
            "condition-done -> loop-while-true False",
            "exit-break -> callee-close",
            "loop-while-true -> callee-put Iterate",
        ]
    );
    assert_eq!(
        predicates(&mechanical),
        r#"{"id":"app/worker/pred:app-jobs-build-condition-done","from":{"obligation":"app/unit:app/ob:app-jobs-build-condition-done"}}
"#
    );
}

/// A `while True:` only a raise leaves keeps its zero-turn path, so its
/// behavior keeps a path to an exit: the loop drops it only for a `return`
/// anywhere in its body, or a `break` of its own, which one in a nested
/// loop's body is not, nor one in the `else` of a nested loop that always
/// turns.
#[test]
fn an_endless_loop_drops_its_zero_turn_path_only_when_a_break_or_return_leaves_it() {
    let cases = [
        (r#"{"break":"ob:exit-break"}"#, true),
        (r#"{"effect":"effect:callee-put"}"#, false),
        (
            r#"{"assert":{"test":{"ob":"ob:condition-a"}}},{"raise":"ob:exit-raise"},{"continue":"ob:exit-continue"}"#,
            false,
        ),
        (
            r#"{"if":{"test":{"ob":"ob:condition-a"},"else":[{"return":"ob:exit-return"}]}}"#,
            true,
        ),
        (
            r#"{"loop":{"ob":"ob:loop-for-x","body":[{"break":"ob:exit-break"}]}}"#,
            false,
        ),
        (
            r#"{"loop":{"ob":"ob:loop-for-x","body":[{"return":"ob:exit-return"}]}}"#,
            true,
        ),
        (
            r#"{"loop":{"ob":"ob:loop-for-x","else":[{"break":"ob:exit-break"}]}}"#,
            true,
        ),
        (
            r#"{"loop":{"ob":"ob:loop-for-x","endless":true,"body":[{"break":"ob:exit-break"}],"else":[{"break":"ob:exit-break-1"}]}}"#,
            false,
        ),
        (
            r#"{"try":{"body":[{"effect":"effect:callee-put"}],"handlers":[{"ob":"ob:handler-any","body":[{"break":"ob:exit-break"}]}]}}"#,
            true,
        ),
        (
            r#"{"try":{"body":[{"effect":"effect:callee-put"}],"finally":[{"return":"ob:exit-return"}]}}"#,
            true,
        ),
        (r#"{"try":{"body":[{"break":"ob:exit-break"}]}}"#, true),
        (
            r#"{"try":{"body":[{"effect":"effect:callee-put"}],"else":[{"break":"ob:exit-break"}]}}"#,
            true,
        ),
        (
            r#"{"match":{"cases":[{"ob":"ob:condition-1","body":[{"break":"ob:exit-break"}]}]}}"#,
            true,
        ),
    ];
    for (body, drops) in cases {
        let mechanical = derived(
            &[
                TASK_BUILD.to_owned(),
                ob("loop-while-true", "loop"),
                ob("loop-for-x", "loop"),
                ob("condition-a", "condition"),
                ob("condition-1", "condition"),
                ob("handler-any", "handler"),
                ob("exit-break", "exit"),
                ob("exit-break-1", "exit"),
                ob("exit-continue", "exit"),
                ob("exit-raise", "exit"),
                ob("exit-return", "exit"),
                effect("callee-put", "write", ""),
                flow(
                    "build",
                    &format!(
                        r#"[{{"loop":{{"ob":"ob:loop-while-true","endless":true,"body":[{body}]}}}}]"#
                    ),
                ),
            ]
            .join("\n"),
        );
        let behavior = behavior(&mechanical);
        let done = edges(behavior)
            .iter()
            .any(|edge| edge.starts_with("loop-while-true ") && edge.ends_with(" Done"));
        let turns =
            nodes(behavior).contains(&"loop-while-true Loop loop-while-true-turns".to_owned());
        assert_eq!((done, turns), (!drops, !drops), "{body}");
    }
}

#[test]
fn the_cases_of_a_match_are_tested_in_turn() {
    let mechanical = derived(&[
        TASK_BUILD.to_owned(),
        ob("condition-0", "condition"),
        ob("condition-1", "condition"),
        ob("condition-ready", "condition"),
        effect("callee-put", "write", ""),
        flow("build", r#"[
            {"match":{"cases":[
                {"ob":"ob:condition-0","guard":{"ob":"ob:condition-ready"},"body":[{"effect":"effect:callee-put"}]},
                {"ob":"ob:condition-1"}
            ]}}
        ]"#),
    ].join("\n"));
    let behavior = behavior(&mechanical);
    assert_eq!(
        nodes(behavior),
        [
            "condition-0 Condition condition-0",
            "condition-ready Condition condition-ready",
            "callee-put Write",
            "condition-1 Condition condition-1",
        ]
    );
    assert_eq!(
        edges(behavior),
        [
            "- -> condition-0",
            "callee-put -> -",
            "condition-0 -> condition-1 False",
            "condition-0 -> condition-ready True",
            "condition-1 -> - True",
            "condition-1 -> - False",
            "condition-ready -> callee-put True",
            "condition-ready -> condition-1 False",
        ]
    );
}

#[test]
fn a_schedule_that_starts_an_entry_is_one_send() {
    let schedule = r#"{"id":"app/unit:app/entry:schedule-nightly","kind":{"schedule":{"runs":{"entry":"app/unit:app/entry:task-app-jobs-build"},"name":"nightly","every":60000}},"site":"app/unit:app/site:app-jobs-decorator-app-schedule","source":"extractor"}"#;
    let mechanical = derived(&[TASK_BUILD, schedule].join("\n"));
    let [scheduled] = mechanical.behaviors.as_slice() else {
        panic!(
            "one behavior, as `build` has no flow: {:?}",
            mechanical.behaviors
        );
    };
    assert_eq!(scheduled.id.as_str(), "app/scheduler/beh:nightly");
    assert_eq!(nodes(scheduled), ["task-app-jobs-build Send"]);
    assert_eq!(
        scheduled.nodes[0].stands_for,
        StandsFor::Starts(Id::parse("app/unit:app/entry:task-app-jobs-build").unwrap())
    );
    assert_eq!(
        edges(scheduled),
        ["- -> task-app-jobs-build", "task-app-jobs-build -> -"]
    );
    assert_eq!(
        mechanical
            .anchors
            .iter()
            .find(|anchor| anchor.id == scheduled.id)
            .map(|anchor| anchor.quote.as_str()),
        Some("app/unit:app/entry:schedule-nightly")
    );
}

#[test]
fn of_eleven_defs_of_a_handler_the_behavior_follows_the_last() {
    let mut lines = vec![
        TASK_BUILD.to_owned(),
        effect("callee-send", "send", ""),
        effect("callee-close", "flush", ""),
    ];
    for order in 0..=10 {
        let step = if order == 10 {
            "callee-close"
        } else {
            "callee-send"
        };
        lines.push(format!(
            r#"{{"id":"app/unit:app/flow:app-jobs-build-{order}","in":{{"module":"app.jobs","name":"build"}},"steps":[{{"effect":"app/unit:app/effect:app-jobs-build-{step}"}}],"source":"extractor"}}"#
        ));
    }
    let mechanical = derived(&lines.join("\n"));
    assert_eq!(nodes(behavior(&mechanical)), ["callee-close Flush"]);
}
