//! The answers the LLM gives to stage 4's tasks.

/// A behavior's summary as the LLM writes it, before the checks parse it.
pub(crate) struct SummaryAnswer {
    pub cases: Vec<CaseAnswer>,
}

/// One case of a summary answer. `guard` is a guard's canonical text, or
/// empty on the otherwise case; `reaches` holds node IDs.
pub(crate) struct CaseAnswer {
    pub name: String,
    pub guard: String,
    pub reaches: Vec<String>,
}

/// The project's vocabulary as the LLM writes it, before the checks anchor it.
pub(crate) struct VocabularyAnswer {
    pub terms: Vec<TermAnswer>,
}

/// One term of a vocabulary answer: the word, what it means in the
/// project, and the whole lines of the file at `path` that use it.
pub(crate) struct TermAnswer {
    pub term: String,
    pub sense: String,
    pub path: String,
    pub quote: String,
}
