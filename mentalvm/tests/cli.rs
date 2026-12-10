//! The `mentalvm` binary: its help and its commands' exit codes.

use std::process::{Command, Output};

fn mentalvm(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mentalvm"))
        .args(args)
        .output()
        .expect("the built mentalvm runs")
}

#[test]
fn help_names_the_three_commands() {
    let output = mentalvm(&["--help"]);

    assert!(output.status.success());
    let help = String::from_utf8(output.stdout).unwrap();
    for command in ["run", "search", "replay"] {
        assert!(help.contains(&format!("  {command} ")), "{help}");
    }
}

#[test]
fn each_command_exits_2_saying_it_is_not_built() {
    for command in ["run", "search", "replay"] {
        let output = mentalvm(&[command]);

        assert_eq!(output.status.code(), Some(2));
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(
            stderr.contains(&format!("`mentalvm {command}` is not built yet")),
            "{stderr}"
        );
    }
}
