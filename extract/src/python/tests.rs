use std::fs;
use std::path::{Path, PathBuf};

use super::*;

#[track_caller]
fn module(path: &str, roots: &[&str]) -> String {
    module_name(path, &roots.iter().map(|root| (*root).to_owned()).collect())
}

#[test]
fn a_module_is_its_path_under_the_root() {
    assert_eq!(module("app/jobs/run.py", &["."]), "app.jobs.run");
    assert_eq!(module("src/app/run.py", &["src"]), "app.run");
}

#[test]
fn a_package_is_its_folder() {
    assert_eq!(module("app/__init__.py", &["."]), "app");
    assert_eq!(module("__init__.py", &["."]), "");
    assert_eq!(module("app/x__init__.py", &["."]), "app.x__init__");
}

#[test]
fn the_deepest_root_names_the_module() {
    assert_eq!(module("src/app/run.py", &[".", "src"]), "app.run");
    assert_eq!(module("tools/run.py", &[".", "src"]), "tools.run");
}

#[test]
fn a_path_that_is_no_module_is_named_by_its_path() {
    assert_eq!(
        module("code-generation/gen.py", &["."]),
        "code-generation/gen.py"
    );
    let migration = "mealie/alembic/versions/2022-02-21-19.56.24_initial_tables.py";
    assert_eq!(module(migration, &["."]), migration);
    assert_eq!(module("app/class/x.py", &["."]), "app/class/x.py");
    assert_eq!(module("app/tasks.py", &["."]), "app.tasks");
}

#[test]
fn a_package_that_is_no_module_keeps_its_init_file() {
    assert_eq!(
        module("dev/code-generation/utils/__init__.py", &["."]),
        "dev/code-generation/utils/__init__.py"
    );
    assert_eq!(module("src/my-app/run.py", &[".", "src"]), "my-app/run.py");
}

/// The one collision of a path name with a module name (specification
/// 6.2), kept until the owner says whether such a name starts with `./`.
#[test]
fn a_dotted_stem_under_the_root_is_named_as_a_module_can_be() {
    assert_eq!(module("gen.code.py", &["."]), "gen.code.py");
    assert_eq!(module("gen/code/py.py", &["."]), "gen.code.py");
}

proptest::proptest! {
    /// A file's name is its path, when a part of it is no identifier, or a
    /// dotted name ty accepts that gives the path back.
    #[test]
    fn a_name_is_the_path_or_a_module_that_gives_it_back(
        parts in proptest::collection::vec("[a-zA-Z0-9_. -]{1,6}|__init__|class", 1..4)
    ) {
        let path = format!("{}.py", parts.join("/"));
        let name = module(&path, &["."]);
        if name == path {
            proptest::prop_assert!(parts
                .iter()
                .any(|part| part.contains('.') || ModuleName::new(part).is_none()));
        } else {
            let back = name.replace('.', "/");
            proptest::prop_assert!(name.is_empty() || ModuleName::new(&name).is_some());
            proptest::prop_assert!(
                path == format!("{back}.py")
                    || path == format!("{back}/__init__.py")
                    || (name.is_empty() && path == "__init__.py"),
                "{path} named {name}"
            );
        }
    }
}

#[test]
fn a_group_drops_only_trailing_digit_segments() {
    assert_eq!(group("m-callee-s-commit-0-12"), "m-callee-s-commit");
    assert_eq!(group("m-callee-s3-put-object"), "m-callee-s3-put-object");
    assert_eq!(group("m-callee-2-x"), "m-callee-2-x");
}

fn fixtures(dir: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && !path.ends_with(".venv") {
            fixtures(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "py") {
            found.push(path);
        }
    }
}

/// Parsing and listing see one file and no checker, so every prefix of
/// every fixture is listed, sites and obligations, without a panic and
/// with each syntax error.
#[test]
fn no_prefix_of_a_fixture_panics_and_each_syntax_error_is_reported() {
    let mut found = Vec::new();
    fixtures(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures"),
        &mut found,
    );
    for path in found {
        let text = fs::read_to_string(&path).unwrap();
        for (end, _) in text.char_indices() {
            let prefix = &text[..end];
            let (module, diagnostics) = parse::parse("fixture.py", prefix);
            sites::sites("fixture", &module.body);
            obligations::obligations("fixture", prefix, &module.body);
            let errors = ruff_python_parser::parse_unchecked_source(
                prefix,
                ruff_python_ast::PySourceType::Python,
            )
            .errors()
            .len();
            assert_eq!(
                diagnostics.len(),
                errors,
                "{} up to byte {end}",
                path.display()
            );
        }
    }
}
