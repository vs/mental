//! Stage 4 (specification 9): what the LLM writes into the model, the
//! tasks that ask for it, and the checks each answer passes before it is
//! accepted.

mod answer;
mod checks;
mod schema;
mod task;
#[cfg(test)]
mod tests;
