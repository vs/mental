//! The same model and bounds give byte-identical run files (V23), as the
//! witnesses `mentalvm search` writes.
#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]

mod models;

use mentalvm::{explore, load, model_hash, witnesses};

#[test]
fn explore_twice_writes_byte_identical_run_files_for_each_corpus_model() {
    for model in models::models() {
        let files = models::files(&model);
        let program = load(&files).unwrap();
        let bounds = models::bounds(&model);
        let written = || witnesses(&model_hash(&files), &explore(&program, &bounds)).unwrap();

        let first = written();

        assert_eq!(first, written(), "{model}");
    }
}
