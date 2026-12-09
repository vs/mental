//! The answers the LLM gives to stage 4's tasks. Each type is both the
//! schema the answer is constrained to and its reader: deserializing an
//! answer checks its shape, and the doc comments become the schema's
//! descriptions.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// A behavior's summary: a few named cases that split its paths.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct SummaryAnswer {
    pub cases: Vec<CaseAnswer>,
}

/// One case of a summary: the paths its guard picks out.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct CaseAnswer {
    /// What happens on the case's paths, in a few words.
    pub name: String,
    /// The guard over predicate IDs, in canonical form; empty on the otherwise case.
    pub guard: String,
    /// The IDs of the nodes the case's paths reach.
    pub reaches: Vec<String>,
}

/// The project's vocabulary: the words its people use for what it does.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct VocabularyAnswer {
    pub terms: Vec<TermAnswer>,
}

/// One term of the vocabulary, with whole lines of code that use it.
#[derive(Clone, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TermAnswer {
    /// The word or short phrase, as the project writes it.
    pub term: String,
    /// What the word means in the project, in one sentence.
    pub sense: String,
    /// The path of a given file that uses the word, exactly as given.
    pub path: String,
    /// Whole lines copied exactly from that file that use the word.
    pub quote: String,
}

/// The display names of the records a task lists.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct NamesAnswer {
    pub names: Vec<NameAnswer>,
}

/// One record's display name.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct NameAnswer {
    /// The record's ID, exactly as listed.
    pub id: String,
    /// The name, in a few words.
    pub text: String,
}
