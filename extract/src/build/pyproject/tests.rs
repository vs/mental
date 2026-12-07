use mental_model::jsonl;

use super::*;

/// Reads `text` as a `pyproject.toml`: the project's slug, where its name
/// stands and its `requires-python`, and the workspace it declares, or the
/// diagnostic.
#[track_caller]
fn check(text: &str) -> String {
    match read(text, PATH) {
        Ok(declared) => {
            let project = declared.project.map(|project| {
                format!(
                    "{} at {:?}, requires {:?}",
                    project.slug.as_str(),
                    &text[project.name],
                    project.requires_python
                )
            });
            let workspace = declared.workspace.map(|workspace| {
                format!(
                    "workspace {:?} but {:?}",
                    workspace.members, workspace.exclude
                )
            });
            [project, workspace]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("; ")
        }
        Err(problem) => jsonl::write(&[problem]),
    }
}

#[test]
fn the_project_is_named_and_may_require_a_python() {
    assert_eq!(
        check("[project]\nname = \"reports\"\nrequires-python = \">=3.12\"\n"),
        r#"reports at "\"reports\"", requires Some(">=3.12")"#
    );
    assert_eq!(
        check("[project]\nname = \"reports\"\n"),
        r#"reports at "\"reports\"", requires None"#
    );
}

#[test]
fn other_tables_and_fields_are_not_read() {
    assert_eq!(
        check(
            "[build-system]\nrequires = []\n\n[project]\nversion = \"1\"\nname = \"a\"\n\n[tool.uv]\n"
        ),
        r#"a at "\"a\"", requires None"#
    );
}

#[test]
fn the_system_is_named_by_the_slug_of_the_project_name() {
    assert_eq!(
        check("[project]\nname = \"Report_Jobs.Core\"\n"),
        r#"report-jobs-core at "\"Report_Jobs.Core\"", requires None"#
    );
}

#[test]
fn a_name_with_no_letter_names_no_system() {
    assert_eq!(
        check("[project]\nname = \"2048\"\n"),
        r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[2,2]},"message":"the project name `2048` has no ASCII letter, and the system is named after the project; give the project a name with one"}
"#
    );
}

#[test]
fn a_file_that_is_not_toml_is_invalid() {
    assert_eq!(
        check("[project\nname = \"a\"\n"),
        r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[1,1]},"message":"`pyproject.toml` does not read: unclosed table, expected `]`; a project's `pyproject.toml` has a `[project]` table with a `name`, as `uv init` writes it"}
"#
    );
}

#[test]
fn a_project_needs_its_table_and_a_name() {
    assert_eq!(
        check("[tool.ruff]\nline-length = 100\n"),
        r#"{"code":"project-invalid","message":"`pyproject.toml` has no `[project]` table and no `[tool.uv.workspace]`, so it is neither a project nor a workspace; a project's `pyproject.toml` has a `[project]` table with a `name`, as `uv init` writes it"}
"#
    );
    assert_eq!(
        check("[project]\nversion = \"1\"\n"),
        r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[1,1]},"message":"`pyproject.toml` does not read: missing field `name`; a project's `pyproject.toml` has a `[project]` table with a `name`, as `uv init` writes it"}
"#
    );
    assert_eq!(
        check("[project]\nname = 7\n"),
        r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[2,2]},"message":"`pyproject.toml` does not read: invalid type: integer `7`, expected a string; a project's `pyproject.toml` has a `[project]` table with a `name`, as `uv init` writes it"}
"#
    );
}

#[test]
fn a_workspace_root_needs_no_project() {
    assert_eq!(
        check(
            "[tool.uv.workspace]\nmembers = [\"backend\", \"packages/*\"]\nexclude = [\"packages/old\"]\n"
        ),
        r#"workspace ["backend", "packages/*"] but ["packages/old"]"#
    );
    assert_eq!(
        check("[project]\nname = \"shop\"\n\n[tool.uv.workspace]\n"),
        r#"shop at "\"shop\"", requires None; workspace [] but []"#
    );
    assert_eq!(workspace("[project]\nname = \"shop\"\n"), Ok(None));
    assert!(workspace("[tool.uv.workspace]\nmembers = 1\n").is_err());
    assert!(workspace("[tool.uv.workspace]\nmembers = [\"a/**\"]\n").is_err());
    assert!(workspace("[tool\n").is_err());
    assert_eq!(workspace("[tool.ruff]\nline-length = 100\n"), Ok(None));
    assert_eq!(workspace("[project]\nname = 7\n\n[tool.uv]\n"), Ok(None));
}

#[test]
fn a_member_pattern_reads_only_star_wildcards() {
    let unread = [
        "pkg?", "[ab]", "a/**", "../a", "/a", "{a,b}", "a\\\\b", "./a", "a//b", "",
    ]
    .map(|pattern| {
        check(&format!("[tool.uv.workspace]\nmembers = [\"{pattern}\"]\n"))
            .contains("is not one this build reads")
            .to_string()
    });
    assert_eq!(
        unread.join(" "),
        "true true true true true true true true true true"
    );
    assert_eq!(
        check("[tool.uv.workspace]\nmembers = [\"a\"]\nexclude = [\"b?\"]\n"),
        r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[3,3]},"message":"the workspace pattern `b?` is not one this build reads: it reads a folder under the root in which `*` stands for any name; list the members that way"}
"#
    );
}

/// The default groups of the project `shop` whose `[tool.uv]` holds
/// `tool_uv`, and which defines the groups `dev`, `Lint_Tools` and `a_b_c`,
/// or the diagnostic.
#[track_caller]
fn default_groups(tool_uv: &str) -> Result<DefaultGroups, String> {
    default_groups_of(&format!(
        "[project]\nname = \"shop\"\n\n[tool.uv]\n{tool_uv}\n\
         [dependency-groups]\ndev = []\nLint_Tools = [\"ruff\"]\na_b_c = []\n"
    ))
}

/// The default groups of the project `text` declares, or the diagnostic.
#[track_caller]
fn default_groups_of(text: &str) -> Result<DefaultGroups, String> {
    read(text, PATH)
        .map(|declared| declared.project.unwrap().default_groups)
        .map_err(|problem| jsonl::write(&[problem]))
}

/// As uv refuses to sync with one: "Default group `nope` (from
/// `tool.uv.default-groups`) is not defined in the project's
/// `dependency-groups` table".
#[test]
fn a_default_group_the_project_does_not_define_is_invalid() {
    let project =
        |tables: &str| default_groups_of(&format!("[project]\nname = \"shop\"\n\n{tables}"));
    assert_eq!(
        project("[tool.uv]\ndefault-groups = [\"lint\", \"nope\"]\n\n[dependency-groups]\nlint = []\n"),
        Err(
            r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[5,5]},"message":"the default group `nope` in `[tool.uv] default-groups` of `pyproject.toml` is not defined in its `[dependency-groups]`, so `uv sync` refuses to run; define the group there, or take it out of `default-groups`"}
"#
            .to_owned()
        ),
        "an empty group, `lint = []`, is defined"
    );
    assert!(
        project("[tool.uv]\ndefault-groups = [\"dev\"]\n").is_err(),
        "`dev`, named, must be defined too"
    );
    assert_eq!(
        project("[tool.uv]\ndefault-groups = [\"dev\"]\ndev-dependencies = [\"pytest\"]\n"),
        Ok(named(&["dev"])),
        "`tool.uv.dev-dependencies` defines `dev`"
    );
    assert_eq!(
        project("[dependency-groups]\nlint = []\n"),
        Ok(named(&["dev"])),
        "uv's default `dev` needs no definition"
    );
}

fn named(groups: &[&str]) -> DefaultGroups {
    DefaultGroups::Named(groups.iter().map(|&group| group.to_owned()).collect())
}

#[test]
fn default_groups_are_read_from_tool_uv() {
    let bare = read("[project]\nname = \"shop\"\n", PATH).unwrap().project;
    assert_eq!(
        bare.unwrap().default_groups,
        named(&["dev"]),
        "uv's default"
    );
    assert_eq!(default_groups(""), Ok(named(&["dev"])));
    assert_eq!(default_groups("default-groups = []\n"), Ok(named(&[])));
    assert_eq!(
        default_groups("default-groups = [\"Lint__Tools\", \"dev\", \"a.b-c\"]\n"),
        Ok(named(&["a-b-c", "dev", "lint-tools"])),
        "as uv normalizes a group's name"
    );
}

#[test]
fn default_groups_all_names_every_group() {
    assert_eq!(
        default_groups("default-groups = \"all\"\n"),
        Ok(DefaultGroups::All)
    );
}

#[test]
fn default_groups_that_are_no_list_of_names_are_invalid() {
    assert_eq!(
        default_groups("default-groups = \"dev\"\n"),
        Err(
            r#"{"code":"project-invalid","at":{"path":"pyproject.toml","lines":[5,5]},"message":"`[tool.uv] default-groups` in `pyproject.toml` is neither `\"all\"` nor a list of group names, which is all uv reads there; write it as a list of the groups `uv sync` installs, such as `default-groups = [\"dev\"]`, or as `default-groups = \"all\"`"}
"#
            .to_owned()
        )
    );
    let invalid = ["7", "[1]", "[\"dev\", 2]", "{ dev = true }"].map(|value| {
        default_groups(&format!("default-groups = {value}\n"))
            .is_err_and(|problem| problem.contains("`[tool.uv] default-groups`"))
            .to_string()
    });
    assert_eq!(invalid.join(" "), "true true true true");
}

#[test]
fn a_member_is_a_folder_a_pattern_names_and_no_exclude_does() {
    let workspace = Workspace {
        members: vec![
            "backend".to_owned(),
            "packages/*".to_owned(),
            "lib-*-py/".to_owned(),
        ],
        exclude: vec!["packages/old*".to_owned()],
    };
    let included = [
        "backend",
        "packages/a",
        "packages/oldest",
        "packages/a/b",
        "lib-x-py",
        "lib--py",
        "lib-x-pz",
        "lib-é-py",
        "front",
    ]
    .map(|dir| workspace.includes(dir).to_string());
    assert_eq!(
        included.join(" "),
        "true true false false true true false true false"
    );
}

/// PEP 735's normalization, `re.sub(r"[-_.]+", "-", name).lower()`, as
/// written: each run of separators one `-`, then all in lowercase.
fn pep_735(name: &str) -> String {
    let separator = |c: &char| matches!(c, '-' | '_' | '.');
    let chars: Vec<char> = name.chars().collect();
    chars
        .chunk_by(|a, b| separator(a) == separator(b))
        .map(|run| {
            if separator(&run[0]) {
                "-".to_owned()
            } else {
                run.iter().collect()
            }
        })
        .collect::<String>()
        .to_lowercase()
}

proptest::proptest! {
    /// Over ASCII, the alphabet of the names uv accepts, where Python's
    /// `lower()` and an ASCII one agree.
    #[test]
    fn normalized_is_pep_735s_and_idempotent(name in "[\\x00-\\x7f]{0,24}|[-_.aA1]{0,12}") {
        let normal = normalized(&name);
        proptest::prop_assert_eq!(&normal, &pep_735(&name));
        proptest::prop_assert_eq!(normalized(&normal), normal);
    }
}
