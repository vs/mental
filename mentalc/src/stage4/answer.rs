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

/// The names of the step classes a task lists.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct StepAnswer {
    pub names: Vec<StepNameAnswer>,
}

/// One step class's name and what the step is for.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct StepNameAnswer {
    /// The class's ID, exactly as listed.
    pub id: String,
    /// The step's name, verb first, in a few words.
    pub text: String,
    /// One sentence beginning "So that" that says what the step is for.
    pub so_that: String,
}

/// What a level is for: who reads it, and the question it answers them.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct CharterAnswer {
    /// Who reads the level, in a few words.
    pub readers: String,
    /// The one question the level answers its readers, in one sentence.
    pub question: String,
}

/// A build unit's modules grouped into named components.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GroupAnswer {
    pub components: Vec<BoxAnswer>,
}

/// One component: the modules it holds, and its name.
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct BoxAnswer {
    /// The component's display name, in a few words.
    pub name: String,
    /// The dotted names of the modules it holds, exactly as listed.
    pub modules: Vec<String>,
}

/// One subject's entry in an answer that names each subject its task
/// lists.
pub(crate) trait Given: Serialize {
    /// The ID the entry names, as the answer wrote it.
    fn id(&self) -> &str;
}

impl Given for NameAnswer {
    fn id(&self) -> &str {
        &self.id
    }
}

impl Given for StepNameAnswer {
    fn id(&self) -> &str {
        &self.id
    }
}
