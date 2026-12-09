//! The JSON Schema an answer is constrained to, derived from its type and
//! kept within what structured outputs accept.

use schemars::generate::SchemaSettings;
use schemars::transform::transform_subschemas;
use schemars::{JsonSchema, Schema};
use serde_json::Value;

/// Keywords structured outputs reject: numeric and length bounds, and
/// `$ref`, which an inlined schema holds only for a recursive type.
const REJECTED: [&str; 12] = [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "minProperties",
    "maxProperties",
    "$ref",
];

/// The draft-07 schema of `T`, inlined, with every property required, no
/// other property allowed, and `anyOf` for `oneOf`. It names no meta-schema
/// and no title, as the API's own SDKs send none.
///
/// # Panics
///
/// When `T`'s schema holds a keyword of [`REJECTED`] or an integer type;
/// an answer type uses neither.
pub(crate) fn schema<T: JsonSchema>() -> Value {
    let mut settings = SchemaSettings::draft07();
    settings.inline_subschemas = true;
    settings.meta_schema = None;
    let mut root = settings.into_generator().into_root_schema_for::<T>();
    root.remove("title");
    restrict(&mut root);
    root.to_value()
}

fn restrict(schema: &mut Schema) {
    if let Some(object) = schema.as_object_mut() {
        let rejected = REJECTED
            .iter()
            .find(|keyword| object.contains_key(**keyword));
        assert!(rejected.is_none(), "an answer schema holds {rejected:?}");
        let types = object.get("type");
        let integer = Value::from("integer");
        let typed_integer = types == Some(&integer)
            || types
                .and_then(Value::as_array)
                .is_some_and(|all| all.contains(&integer));
        assert!(!typed_integer, "an answer schema holds an integer type");
        if let Some(one_of) = object.remove("oneOf") {
            object.insert("anyOf".to_owned(), one_of);
        }
        if let Some(Value::Object(properties)) = object.get("properties") {
            let required = properties.keys().cloned().map(Value::String).collect();
            object.insert("required".to_owned(), Value::Array(required));
            object.insert("additionalProperties".to_owned(), Value::Bool(false));
        }
    }
    transform_subschemas(&mut restrict, schema);
}
