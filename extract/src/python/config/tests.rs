use ruff_text_size::{TextRange, TextSize};

use super::*;

fn read(name: &str, required: bool, site: Option<&str>, at: u32) -> Read {
    Read {
        name: name.to_owned(),
        required,
        site: site.map(|slug| Id::parse(&format!("app/unit:app/site:{slug}")).unwrap()),
        source: Source::Extractor,
        range: TextRange::at(TextSize::new(at), TextSize::new(1)),
    }
}

#[test]
fn the_reads_of_a_name_are_one_record_required_when_any_read_is() {
    let file = PythonFile {
        path: "app.py",
        text: "a\nb\nc\nd\ne\n",
    };
    let unit = Id::parse("app/unit:app").unwrap();
    let mut found = Facts::default();
    let problems = records(
        vec![
            (&file, read("HOME", false, Some("app-callee-get-0"), 0)),
            (&file, read("HOME", true, None, 2)),
            (&file, read("HOME", false, Some("app-callee-get-1"), 4)),
            (&file, read("URL", false, Some("app-callee-get-2"), 6)),
            (&file, read("_1", true, None, 8)),
        ],
        &unit,
        &mut found,
    );
    let configs: Vec<String> = found
        .configs
        .iter()
        .map(|config| format!("{} {} {}", config.name, config.required, config.sites.len()))
        .collect();
    assert_eq!(configs, ["HOME true 2", "URL false 1"]);
    let lines: Vec<[u32; 2]> = found
        .anchors
        .iter()
        .map(|anchor| anchor.lines.into())
        .collect();
    assert_eq!(lines, [[1, 1], [4, 4]], "each record at its first read");
    let warned: Vec<(Code, &str)> = problems
        .iter()
        .map(|problem| (problem.code, problem.id.as_ref().unwrap().as_str()))
        .collect();
    assert_eq!(warned, [(Code::ConfigOptional, "app/unit:app/config:url")]);
}
