//! MCP for a coding agent: JSON-RPC 2.0, one message a line, protocol
//! 2025-11-25; a line in, its reply out. Each tool is an action, its
//! arguments parsed as the command line parses them, or one of `mentalc`'s
//! task commands. Pure.

use std::iter;
use std::path::PathBuf;

use clap::{FromArgMatches, Subcommand};
use schemars::JsonSchema;
use schemars::generate::SchemaSettings;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::command::Command;

const PROTOCOL: &str = "2025-11-25";
const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

/// A tool call: what it runs, and the project it runs in, a path from the
/// server's working directory; with none, there.
#[derive(Debug)]
pub(crate) struct Call {
    pub(crate) called: Called,
    pub(crate) project: Option<PathBuf>,
}

/// What a tool call runs.
#[derive(Debug)]
pub(crate) enum Called {
    Action(Command),
    Task(Task),
}

/// `mentalc`'s task commands, which hand the tasks of `mentalc build --llm
/// agent` to the agent: MCP tools only, as a person runs `mentalc task`
/// itself. Named as the feature spec names them, with `_`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(tag = "tool", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Task {
    /// Give the first open task of `mentalc build --llm agent`, as
    /// `mentalc task next --json` prints it: its hash, role, subject,
    /// prompt and answer schema, or, with none open, what to run.
    // serde refuses unknown fields in a struct variant of an internally
    // tagged enum, never in a unit variant.
    TaskNext {},
    /// Check the answer to the open task `task` and give its repair, or the
    /// next task, as `mentalc task submit <task> --json` prints it.
    TaskSubmit {
        /// The task's hash, as `task_next` gave it.
        task: String,
        /// The answer: JSON text that matches the task's answer schema.
        answer: String,
    },
}

/// What a `tools/call` returns, in MCP's shape.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToolResult {
    content: [Content; 1],
    #[serde(skip_serializing_if = "Option::is_none")]
    structured_content: Option<Map<String, Value>>,
    is_error: bool,
}

/// A text content item, MCP's `{"type": "text", "text": ...}`.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum Content {
    Text { text: String },
}

impl ToolResult {
    /// An action that ran, printing `text`, or `json` with `--json`, and
    /// that would exit with `exit_code` on the command line.
    pub(crate) fn ran(text: String, json: &str, exit_code: u8) -> ToolResult {
        let mut structured: Map<String, Value> =
            serde_json::from_str(json).expect("an action prints one JSON object with `--json`");
        structured.insert("exit_code".to_owned(), exit_code.into());
        ToolResult::returned(text, structured)
    }

    /// A call that returned `structured`, and `text` for a reader.
    pub(crate) fn returned(text: String, structured: Map<String, Value>) -> ToolResult {
        ToolResult {
            content: [Content::Text { text }],
            structured_content: Some(structured),
            is_error: false,
        }
    }

    /// An action that failed, or a call that does not parse, with `message`
    /// saying why and what to do.
    pub(crate) fn failed(message: String) -> ToolResult {
        ToolResult {
            content: [Content::Text { text: message }],
            structured_content: None,
            is_error: true,
        }
    }
}

/// A tool, as `tools/list` lists it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tool {
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) input_schema: Map<String, Value>,
}

/// One tool per action, named as the command line names it, then the task
/// tools; the input schema of each its arguments and an optional
/// `project`.
pub(crate) fn tools() -> Vec<Tool> {
    let mut tools = listed::<Command>();
    tools.extend(listed::<Task>());
    tools
}

/// A tool for each variant of `T`, an enum tagged `tool` with its name.
fn listed<T: JsonSchema>() -> Vec<Tool> {
    let schema = SchemaSettings::draft2020_12()
        .with(|settings| settings.inline_subschemas = true)
        .into_generator()
        .into_root_schema_for::<T>();
    let actions = (schema.get("oneOf").and_then(Value::as_array))
        .expect("an internally tagged enum's schema is one of its variants'");
    (actions.iter())
        .map(|action| {
            let mut input = (action.as_object().cloned())
                .expect("a variant's schema is an object, its tag a property");
            let description = (input.remove("description").as_ref())
                .and_then(Value::as_str)
                .map(str::to_owned)
                .expect("each action has a doc comment");
            let properties = (input.get_mut("properties").and_then(Value::as_object_mut))
                .expect("a variant's schema has its tag among its properties");
            let name = (properties.remove("tool").as_ref())
                .and_then(|tag| tag["const"].as_str())
                .map(str::to_owned)
                .expect("a variant's tag is the constant of its name");
            properties.insert(
                "project".to_owned(),
                json!({
                    "type": "string",
                    "description": "The project's root, where `mentalc build` wrote .mental/, \
                                    from the server's working directory; with none, that \
                                    directory."
                }),
            );
            (input.get_mut("required").and_then(Value::as_array_mut))
                .expect("a variant's tag is required")
                .retain(|property| property != "tool");
            Tool {
                name,
                description,
                input_schema: input,
            }
        })
        .collect()
}

/// A JSON-RPC request or notification, as far as the server reads it; its
/// ID is read apart, since a notification has none and a request's must not
/// be `null`.
#[derive(Deserialize)]
struct Request {
    method: String,
    #[serde(default)]
    params: Option<Value>,
}

/// The params of `tools/call`.
#[derive(Deserialize)]
struct CallParams {
    name: String,
    #[serde(default)]
    arguments: Option<Value>,
}

/// The reply to the message `line`, one line of JSON, running a
/// `tools/call` through `call`; none for a notification. A line that is no
/// request, a method the server does not answer and a call that does not
/// parse are each answered, so the server goes on.
pub(crate) fn reply(line: &[u8], call: &mut dyn FnMut(Call) -> ToolResult) -> Option<String> {
    let Ok(message) = serde_json::from_slice::<Value>(line) else {
        return Some(answer(
            &Value::Null,
            Err((
                PARSE_ERROR,
                "the line is not JSON: send one JSON-RPC 2.0 message a line".to_owned(),
            )),
        ));
    };
    let answerable = (message.get("id"))
        .filter(|id| id.is_string() || id.is_number())
        .cloned()
        .unwrap_or(Value::Null);
    let request = match Request::deserialize(&message) {
        Ok(_) if message.get("id").is_none() => return None,
        Ok(request) if answerable != Value::Null => request,
        Ok(_) | Err(_) => {
            return Some(answer(
                &answerable,
                Err((
                    INVALID_REQUEST,
                    "the message is no JSON-RPC 2.0 request: send an object with a string \
                     `method` and a string or number `id`"
                        .to_owned(),
                )),
            ));
        }
    };
    let result = match request.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "mentaldbg", "version": env!("CARGO_PKG_VERSION")},
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => {
            match (request.params).and_then(|params| CallParams::deserialize(params).ok()) {
                Some(params) => {
                    let result = parsed(params).map_or_else(ToolResult::failed, call);
                    Ok(serde_json::to_value(result).expect("a tool result serializes"))
                }
                None => Err((
                    INVALID_PARAMS,
                    "tools/call takes params {\"name\": <a tool tools/list lists>, \
                     \"arguments\": {...}}"
                        .to_owned(),
                )),
            }
        }
        method => Err((
            METHOD_NOT_FOUND,
            format!(
                "method not found: {method}; this server answers initialize, ping, tools/list \
                 and tools/call"
            ),
        )),
    };
    Some(answer(&answerable, result))
}

/// The response to the request of ID `id`: its result, or its error's code
/// and message.
fn answer(id: &Value, result: Result<Value, (i64, String)>) -> String {
    match result {
        Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": code, "message": message},
        }),
    }
    .to_string()
}

/// The call `params` asks for, or why it does not parse, naming the tools
/// or the tool's input schema.
fn parsed(params: CallParams) -> Result<Call, String> {
    let tools = tools();
    let Some(tool) = tools.iter().find(|tool| tool.name == params.name) else {
        let names: Vec<&str> = tools.iter().map(|tool| tool.name.as_str()).collect();
        return Err(format!(
            "no tool is named `{}`; the tools are {}; tools/list gives each one's input schema",
            params.name,
            names.join(", ")
        ));
    };
    call(&tool.name, params.arguments).map_err(|problem| {
        let schema = Value::Object(tool.input_schema.clone());
        format!(
            "the arguments of `{}` do not parse: {problem}; give them as its input schema says: \
             {schema}",
            tool.name
        )
    })
}

/// The call of the tool `name` with `arguments`: an action's parsed by the
/// command line's own parser from the arguments it would take there, so a
/// tool takes what the command takes and refuses what it refuses; a task
/// tool's as its schema says.
fn call(name: &str, arguments: Option<Value>) -> Result<Call, String> {
    let mut arguments = match arguments {
        None => Map::new(),
        Some(Value::Object(arguments)) => arguments,
        Some(_) => return Err("the arguments are no object".to_owned()),
    };
    let project = match arguments.remove("project") {
        None | Some(Value::Null) => None,
        Some(Value::String(project)) => Some(PathBuf::from(project)),
        Some(other) => return Err(format!("`project` is {other}, not a string")),
    };
    let line = Command::augment_subcommands(clap::Command::new("mentaldbg"));
    let Some(action) = line.find_subcommand(name) else {
        if arguments.insert("tool".to_owned(), name.into()).is_some() {
            return Err(format!("`tool` is not an argument of `{name}`"));
        }
        let task =
            Task::deserialize(Value::Object(arguments)).map_err(|error| error.to_string())?;
        return Ok(Call {
            called: Called::Task(task),
            project,
        });
    };
    let mut flags = Vec::new();
    let mut positionals = Vec::new();
    for argument in action.get_arguments() {
        let Some(value) = arguments.remove(argument.get_id().as_str()) else {
            continue;
        };
        let values = words(argument.get_id().as_str(), value)?;
        match argument.get_long() {
            Some(long) => flags.extend(values.into_iter().map(|value| format!("--{long}={value}"))),
            None => positionals.extend(values),
        }
    }
    if let Some(property) = arguments.keys().next() {
        return Err(format!("`{property}` is not an argument of `{name}`"));
    }
    let words = (["mentaldbg", name].into_iter().map(str::to_owned))
        .chain(flags)
        .chain(iter::once("--".to_owned()))
        .chain(positionals);
    let command = line
        .try_get_matches_from(words)
        .and_then(|matches| Command::from_arg_matches(&matches))
        .map_err(|error| {
            let rendered = error.render().to_string();
            let problem = rendered.split("\n\n").next().unwrap_or_default();
            problem
                .trim_start_matches("error: ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })?;
    Ok(Call {
        called: Called::Action(command),
        project,
    })
}

/// The command-line words of the argument `property`'s `value`: a string
/// or a number as one, an array of them as one each, `null` as none.
fn words(property: &str, value: Value) -> Result<Vec<String>, String> {
    let word = |value: Value| match value {
        Value::String(text) => Ok(text),
        Value::Number(number) => Ok(number.to_string()),
        other => Err(format!(
            "`{property}` holds {other}, not a string or a number"
        )),
    };
    match value {
        Value::Null => Ok(Vec::new()),
        Value::Array(values) => values.into_iter().map(word).collect(),
        Value::Bool(_) | Value::Object(_) => Err(format!(
            "`{property}` is {value}, not a string, a number or an array of them"
        )),
        scalar => word(scalar).map(|word| vec![word]),
    }
}

#[cfg(test)]
mod tests;
