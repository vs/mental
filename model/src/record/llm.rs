//! Stage 4's own records, which an LLM wrote and the checks accepted. Each
//! points to its answer by `call`.

use serde::{Deserialize, Serialize};

use crate::Id;

/// A word of the project's own language: one line of `term.jsonl`, anchored
/// in `anchors.jsonl` to the code that uses it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Term {
    /// A term ID, under the system, its slug made from the word.
    pub id: Id,
    /// What the word means in the project.
    pub sense: String,
    /// The hash of the accepted answer, which the call ledger names.
    pub call: String,
}
