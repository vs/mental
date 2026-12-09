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
/// When `T`'s schema holds a keyword of [`REJECTED`], an integer type or
/// an object without properties, such as a map; an answer type has none.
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
        let has_type = |name: &str| match types {
            Some(Value::String(single)) => single == name,
            Some(Value::Array(all)) => all.iter().any(|one| one == name),
            _ => false,
        };
        assert!(
            !has_type("integer"),
            "an answer schema holds an integer type"
        );
        let typed_object = has_type("object");
        if let Some(one_of) = object.remove("oneOf") {
            object.insert("anyOf".to_owned(), one_of);
        }
        let required: Option<Vec<Value>> = (object.get("properties"))
            .and_then(Value::as_object)
            .map(|properties| properties.keys().cloned().map(Value::String).collect());
        match required {
            Some(required) => {
                object.insert("required".to_owned(), Value::Array(required));
                object.insert("additionalProperties".to_owned(), Value::Bool(false));
            }
            None => assert!(
                !typed_object,
                "an answer schema holds an object without properties"
            ),
        }
    }
    transform_subschemas(&mut restrict, schema);
}
