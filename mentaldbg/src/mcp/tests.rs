use std::path::Path;

use proptest::prelude::*;
use proptest::sample::select;
use serde_json::{Value, json};

use super::*;
use crate::command::Command;

/// The action `call` runs, when it runs one.
#[track_caller]
fn action(call: &Call) -> &Command {
    match &call.called {
        Called::Action(command) => command,
        Called::Task(task) => unreachable!("an action, not {task:?}"),
    }
}

/// The reply to `line`, with each call answered `ran` and recorded in
/// `calls`.
fn replied_recording(line: &str, calls: &mut Vec<Call>) -> Option<Value> {
    let mut call = |called: Call| {
        calls.push(called);
        ToolResult::ran("at step 3 of 19\n".to_owned(), r#"{"position":3}"#, 0)
    };
    reply(line.as_bytes(), &mut call).map(|text| {
        assert!(!text.contains('\n'), "a reply is one line: {text}");
        serde_json::from_str(&text).unwrap()
    })
}

#[track_caller]
fn replied(line: &str) -> Value {
    replied_recording(line, &mut Vec::new()).expect("a request gets a reply")
}

fn called(name: &str, arguments: &Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": "tools/call",
        "params": {"name": name, "arguments": arguments},
    })
    .to_string()
}

/// The text of the `isError` result `line` gets, after checking that it
/// ran nothing.
#[track_caller]
fn refused(line: &str) -> String {
    let mut calls = Vec::new();
    let reply = replied_recording(line, &mut calls).unwrap();
    assert!(calls.is_empty(), "a refused call runs nothing: {calls:?}");
    assert_eq!(reply["result"]["isError"], true, "{reply}");
    assert_eq!(reply["result"].get("structuredContent"), None);
    reply["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// F16: `initialize` answers protocol 2025-11-25 with the tools
/// capability and the server's name.
#[test]
fn initialize_answers_with_the_tools_capability() {
    let reply = replied(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"claude-code","version":"2.1.346"}}}"#,
    );

    assert_eq!(reply["jsonrpc"], "2.0");
    assert_eq!(reply["id"], 1);
    assert_eq!(reply["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(reply["result"]["capabilities"], json!({"tools": {}}));
    assert_eq!(reply["result"]["serverInfo"]["name"], "mentaldbg");
    assert_eq!(
        reply["result"]["serverInfo"]["version"],
        env!("CARGO_PKG_VERSION")
    );
}

/// F16: a line that is not JSON, or not UTF-8, is the parse error -32700,
/// with no ID to answer.
#[test]
fn a_line_that_is_not_json_is_minus_32700() {
    for line in [b"{".as_slice(), b"", b"tools/list", b"\xff\xfe"] {
        let reply: Value =
            serde_json::from_str(&reply(line, &mut |_| unreachable!()).unwrap()).unwrap();

        assert_eq!(reply["id"], Value::Null);
        assert_eq!(reply["error"]["code"], -32700, "{reply}");
        assert!(
            (reply["error"]["message"].as_str().unwrap())
                .contains("send one JSON-RPC 2.0 message a line"),
            "{reply}"
        );
    }
}

/// F16: JSON that is no request, a batch or an object with no method or
/// an ID of another type, is the error -32600.
#[test]
fn json_that_is_no_request_is_minus_32600() {
    for (line, id) in [
        ("[1, 2]", Value::Null),
        (r#"{"jsonrpc":"2.0","id":4}"#, json!(4)),
        (r#"{"jsonrpc":"2.0","id":4,"method":5}"#, json!(4)),
        (r#"{"jsonrpc":"2.0","id":[4],"method":"ping"}"#, Value::Null),
        (
            r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#,
            Value::Null,
        ),
    ] {
        let reply = replied(line);

        assert_eq!(reply["id"], id, "{line}");
        assert_eq!(reply["error"]["code"], -32600, "{line}");
    }
}

/// F16: a method the server does not answer, such as protocol
/// 2026-07-28's `server/discover`, which Claude Code probes with first, is
/// the error -32601, naming the methods it answers.
#[test]
fn an_unknown_method_is_minus_32601() {
    for method in [
        "server/discover",
        "resources/list",
        "prompts/list",
        "tools/run",
    ] {
        let reply = replied(&json!({"jsonrpc": "2.0", "id": "a", "method": method}).to_string());

        assert_eq!(reply["id"], "a");
        assert_eq!(reply["error"]["code"], -32601);
        assert_eq!(
            reply["error"]["message"],
            format!(
                "method not found: {method}; this server answers initialize, ping, tools/list \
                 and tools/call"
            )
        );
    }
}

/// F16: a notification, a message with no ID, gets no reply, whatever its
/// method.
#[test]
fn a_notification_gets_no_reply() {
    for method in [
        "notifications/initialized",
        "notifications/cancelled",
        "ping",
    ] {
        let line = json!({"jsonrpc": "2.0", "method": method}).to_string();

        assert_eq!(replied_recording(&line, &mut Vec::new()), None);
    }
}

/// F16: `ping` answers an empty result.
#[test]
fn ping_answers_empty() {
    let reply = replied(r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#);

    assert_eq!(reply, json!({"jsonrpc": "2.0", "id": 2, "result": {}}));
}

/// F14, F16: `tools/list` lists every tool, with its description and input
/// schema.
#[test]
fn tools_list_lists_every_tool() {
    let reply = replied(r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#);

    let listed = reply["result"]["tools"].as_array().unwrap();
    assert_eq!(listed.len(), tools().len());
    let goto = (listed.iter()).find(|tool| tool["name"] == "goto").unwrap();
    assert_eq!(goto["description"], "Go to a step.");
    assert_eq!(goto["inputSchema"]["type"], "object");
    assert_eq!(goto["inputSchema"]["required"], json!(["step"]));
    assert_eq!(
        goto["inputSchema"]["properties"]["project"]["type"],
        "string"
    );
}

/// F14: a tool's two-word arguments keep the action's own names, so
/// `state`'s are its fields, top-level, beside `project`; its tools are
/// named as the command line names them, as `back-next`.
#[test]
fn a_tool_s_properties_are_the_action_s_arguments() {
    let listed = tools();
    let state = (listed.iter()).find(|tool| tool.name == "state").unwrap();
    let properties: Vec<&String> = state.input_schema["properties"]
        .as_object()
        .unwrap()
        .keys()
        .collect();

    assert_eq!(
        properties,
        [
            "activation",
            "activations_cursor",
            "limit",
            "project",
            "rows_cursor",
            "store"
        ]
    );
    assert!(listed.iter().any(|tool| tool.name == "back-next"));
}

/// F14, F16: a call parses its arguments as the command line does and
/// runs with its `project`; its result holds the JSON as
/// `structuredContent`, with the exit code the command line would give,
/// and the text as one `text` item.
#[test]
fn a_call_runs_the_action_in_its_project() {
    let mut calls = Vec::new();
    let reply = replied_recording(
        &called("goto", &json!({"step": 3, "project": "sub/project"})),
        &mut calls,
    )
    .unwrap();

    assert_eq!(
        reply,
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "result": {
                "content": [{"type": "text", "text": "at step 3 of 19\n"}],
                "structuredContent": {"position": 3, "exit_code": 0},
                "isError": false,
            },
        })
    );
    let [call] = calls.as_slice() else {
        unreachable!("one call: {calls:?}");
    };
    assert!(
        matches!(action(call), Command::Goto { step: 3 }),
        "{call:?}"
    );
    assert_eq!(call.project.as_deref(), Some(Path::new("sub/project")));
}

/// F14: each kind of argument goes to the action as its command-line form:
/// a flag, a positional of several words as an array or one string, a
/// positional that reads as a flag as a positional still, a property given
/// `null` as not given, and no arguments as none.
#[test]
fn arguments_take_the_command_line_s_forms() {
    let mut calls = Vec::new();
    for (name, arguments) in [
        (
            "state",
            json!({"rows_cursor": "2", "limit": 1, "store": null}),
        ),
        ("break", json!({"condition": ["status", "DONE->RUNNING"]})),
        ("note", json!({"text": "the claim is read twice"})),
        ("search", json!({"cursor": "-1"})),
        ("cd", json!({"project": null})),
        ("ls", json!({"id": "--limit=3"})),
        ("note", json!({"text": ["--by", "person"]})),
    ] {
        replied_recording(&called(name, &arguments), &mut calls).unwrap();
    }
    let without_arguments =
        json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "where"}});
    replied_recording(&without_arguments.to_string(), &mut calls).unwrap();

    let [state, condition, note, search, cd, ls, flag_note, at] = calls.as_slice() else {
        unreachable!("eight calls: {calls:?}");
    };
    let Command::State(state) = action(state) else {
        unreachable!("{state:?}");
    };
    assert_eq!(
        format!("{state:?}"),
        "StateArgs { store: None, activation: None, limit: Some(1), rows_cursor: Some(\"2\"), \
         activations_cursor: None }"
    );
    assert!(
        matches!(action(condition), Command::Break { condition } if condition == &["status", "DONE->RUNNING"])
    );
    assert!(matches!(action(note), Command::Note { text } if text == &["the claim is read twice"]));
    assert!(
        matches!(action(search), Command::Search { open: None, limit: None, cursor: Some(cursor) } if cursor == "-1")
    );
    assert!(matches!(action(cd), Command::Cd { id: None }));
    assert!(
        matches!(action(ls), Command::Ls { id: Some(id), limit: None, cursor: None } if id == "--limit=3"),
        "{ls:?}"
    );
    assert!(
        matches!(action(flag_note), Command::Note { text } if text == &["--by", "person"]),
        "{flag_note:?}"
    );
    assert!(matches!(action(at), Command::Where));
    assert!(calls.iter().all(|call| call.project.is_none()));
}

/// F16: an unknown tool is an `isError` result naming the tools; arguments
/// that are no object, a property the action lacks, a value of the wrong
/// kind or one the action refuses are `isError` results naming the tool's
/// input schema; none runs the action, and a refused `note` journals
/// nothing.
#[test]
fn an_unknown_tool_or_bad_arguments_is_an_is_error_result_naming_the_schema() {
    let unknown = refused(&called("task-next", &json!({})));
    assert!(
        unknown.starts_with("no tool is named `task-next`; the tools are open, where, level,"),
        "{unknown}"
    );
    assert!(
        unknown.contains(", history, task_next, task_submit;"),
        "{unknown}"
    );
    assert!(
        unknown.ends_with("; tools/list gives each one's input schema"),
        "{unknown}"
    );

    let goto_schema = tools()
        .into_iter()
        .find(|tool| tool.name == "goto")
        .map(|tool| Value::Object(tool.input_schema).to_string())
        .unwrap();
    for (arguments, problem) in [
        (json!([3]), "the arguments are no object"),
        (json!({"steps": 3}), "`steps` is not an argument of `goto`"),
        (
            json!({"step": true}),
            "`step` is true, not a string, a number or an array of them",
        ),
        (
            json!({"step": {"n": 3}}),
            "`step` is {\"n\":3}, not a string, a number or an array of them",
        ),
        (
            json!({"step": [[3]]}),
            "`step` holds [3], not a string or a number",
        ),
        (
            json!({"step": "three"}),
            "invalid value 'three' for '<STEP>'",
        ),
        (
            json!({}),
            "the following required arguments were not provided",
        ),
        (
            json!({"step": 3, "project": 4}),
            "`project` is 4, not a string",
        ),
    ] {
        let text = refused(&called("goto", &arguments));
        assert!(
            text.starts_with(&format!("the arguments of `goto` do not parse: {problem}")),
            "{text}"
        );
        assert!(
            text.ends_with(&format!(
                "; give them as its input schema says: {goto_schema}"
            )),
            "{text}"
        );
    }

    let note = refused(&called("note", &json!({"text": "two\nlines"})));
    assert!(
        note.contains("a note's words hold no control character, such as a newline"),
        "{note}"
    );
    let search = refused(&called("search", &json!({"open": 1, "limit": 2})));
    assert!(search.contains("cannot be used with"), "{search}");
}

/// F14, F17: the task tools come after the actions, named as the feature
/// spec names them: `task_next` takes only `project`, `task_submit` the
/// task's hash and the answer's JSON text as well.
#[test]
fn task_tools_are_listed() {
    let listed = tools();
    let [.., next, submit] = listed.as_slice() else {
        unreachable!("the actions, then the task tools: {listed:?}");
    };
    let properties = |tool: &Tool| -> Vec<String> {
        tool.input_schema["properties"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect()
    };

    assert_eq!(next.name, "task_next");
    assert_eq!(properties(next), ["project"]);
    let described = next.description.split_whitespace().collect::<Vec<_>>();
    assert!(
        described
            .join(" ")
            .contains("as `mentalc task next --json` prints it"),
        "{described:?}"
    );
    assert_eq!(submit.name, "task_submit");
    assert_eq!(properties(submit), ["answer", "project", "task"]);
    assert_eq!(submit.input_schema["required"], json!(["task", "answer"]));
    assert_eq!(
        submit.input_schema["properties"]["answer"]["type"],
        "string"
    );
    for tool in [next, submit] {
        assert_eq!(
            tool.input_schema["additionalProperties"], false,
            "{}",
            tool.name
        );
    }
}

/// F17: a task tool's call holds its arguments and its project.
#[test]
fn a_task_call_holds_its_arguments() {
    let mut calls = Vec::new();
    for (name, arguments) in [
        ("task_next", json!({"project": "sub/project"})),
        (
            "task_submit",
            json!({"task": "3f2a", "answer": "{\"names\": []}"}),
        ),
    ] {
        replied_recording(&called(name, &arguments), &mut calls).unwrap();
    }

    let [next, submit] = calls.as_slice() else {
        unreachable!("two calls: {calls:?}");
    };
    assert!(
        matches!(next.called, Called::Task(Task::TaskNext {})),
        "{next:?}"
    );
    assert_eq!(next.project.as_deref(), Some(Path::new("sub/project")));
    assert!(
        matches!(&submit.called, Called::Task(Task::TaskSubmit { task, answer })
            if task == "3f2a" && answer == "{\"names\": []}"),
        "{submit:?}"
    );
    assert_eq!(submit.project, None);
}

/// F17: a task tool's arguments its schema refuses, a missing answer, an
/// answer that is no string, a property it lacks, or a `tool` naming
/// another tool, are `isError` results naming its input schema.
#[test]
fn bad_task_arguments_are_an_is_error_result_naming_the_schema() {
    for (name, arguments, problem) in [
        (
            "task_submit",
            json!({"task": "3f2a"}),
            "missing field `answer`",
        ),
        (
            "task_submit",
            json!({"task": "3f2a", "answer": {"names": []}}),
            "invalid type: map, expected a string",
        ),
        ("task_next", json!({"task": "3f2a"}), "unknown field `task`"),
        (
            "task_next",
            json!({"tool": "task_submit", "task": "3f2a", "answer": "{}"}),
            "`tool` is not an argument of `task_next`",
        ),
    ] {
        let schema = tools()
            .into_iter()
            .find(|tool| tool.name == name)
            .map(|tool| Value::Object(tool.input_schema).to_string())
            .unwrap();

        let text = refused(&called(name, &arguments));

        assert!(
            text.starts_with(&format!(
                "the arguments of `{name}` do not parse: {problem}"
            )),
            "{text}"
        );
        assert!(
            text.ends_with(&format!("; give them as its input schema says: {schema}")),
            "{text}"
        );
    }
}

/// F16: a `tools/call` with no params, or with no tool name, is the error
/// -32602.
#[test]
fn a_call_without_a_name_is_minus_32602() {
    for params in [
        None,
        Some(json!({})),
        Some(json!({"name": 3})),
        Some(json!([1])),
    ] {
        let mut request = json!({"jsonrpc": "2.0", "id": 9, "method": "tools/call"});
        if let Some(params) = params {
            request["params"] = params;
        }

        let reply = replied(&request.to_string());

        assert_eq!(reply["id"], 9);
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
        assert_eq!(
            reply["error"]["message"],
            "tools/call takes params {\"name\": <a tool tools/list lists>, \"arguments\": \
             {...}}"
        );
    }
}

/// F16: an action that fails is an `isError` result holding its error.
#[test]
fn a_failed_action_is_an_is_error_result() {
    let line = called("where", &json!({}));
    let reply = reply(line.as_bytes(), &mut |_| {
        ToolResult::failed("no session: no run is open".to_owned())
    })
    .unwrap();

    assert_eq!(
        serde_json::from_str::<Value>(&reply).unwrap(),
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "result": {
                "content": [{"type": "text", "text": "no session: no run is open"}],
                "isError": true,
            },
        })
    );
}

/// A line of the kinds a client sends, with any ID, method, tool and
/// arguments.
fn message() -> impl Strategy<Value = String> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i64>().prop_map(Value::from),
        "[a-z/_ -]{0,8}".prop_map(Value::String),
    ];
    let value = leaf.prop_recursive(3, 16, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..3).prop_map(Value::Array),
            prop::collection::btree_map(
                select(vec!["step", "project", "text", "id", "limit", "x"]).prop_map(str::to_owned),
                inner,
                0..3
            )
            .prop_map(|map| Value::Object(map.into_iter().collect())),
        ]
    });
    let names: Vec<String> = tools().into_iter().map(|tool| tool.name).collect();
    (
        prop::option::of(value.clone()),
        select(vec![
            "initialize",
            "ping",
            "tools/list",
            "tools/call",
            "server/discover",
        ]),
        select(names),
        value,
    )
        .prop_map(|(id, method, name, arguments)| {
            let mut request = json!({"jsonrpc": "2.0", "method": method,
                "params": {"name": name, "arguments": arguments}});
            if let Some(id) = id {
                request["id"] = id;
            }
            request.to_string()
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    /// F16: any line, text or a message of any shape, gets one line of
    /// reply or nothing, never a panic.
    #[test]
    fn any_line_gives_a_reply_or_nothing(
        line in prop_oneof![any::<String>(), message()]
    ) {
        let mut call = |_: Call| ToolResult::ran(String::new(), "{}", 0);
        if let Some(reply) = reply(line.as_bytes(), &mut call) {
            let reply: Value = serde_json::from_str(&reply).unwrap();
            prop_assert_eq!(&reply["jsonrpc"], "2.0");
            prop_assert!(reply.get("result").is_some() != reply.get("error").is_some());
        }
    }
}
