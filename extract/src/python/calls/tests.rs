use ruff_text_size::{TextRange, TextSize};

use super::*;

fn at(module: &str, name: &str) -> Definition {
    Definition {
        module: module.to_owned(),
        name: name.to_owned(),
    }
}

fn made(from: Definition, to: Definition, site: &str, offset: u32) -> Made {
    Made {
        from,
        to,
        site: Id::parse(&format!("app/unit:app/site:{site}")).unwrap(),
        range: TextRange::at(TextSize::new(offset), TextSize::new(1)),
    }
}

#[test]
fn the_calls_of_one_pair_are_one_edge_anchored_at_the_first() {
    let file = PythonFile {
        path: "app.py",
        text: "a\nb\nc\n",
    };
    let unit = Id::parse("app/unit:app").unwrap();
    let mut found = Facts::default();
    edges(
        vec![
            (&file, made(at("app", "main"), at("lib", "f"), "a-0", 2)),
            (&file, made(at("app", "main"), at("lib", "f"), "a-1", 4)),
            (&file, made(at("app", ""), at("lib", "f"), "b", 0)),
        ],
        &unit,
        &mut found,
    );
    let edges: Vec<String> = found
        .calls
        .iter()
        .map(|edge| format!("{} {}", edge.id.as_str(), edge.sites.len()))
        .collect();
    assert_eq!(
        edges,
        [
            "app/unit:app/call:app-main-to-lib-f 2",
            "app/unit:app/call:app-to-lib-f 1"
        ]
    );
    let lines: Vec<[u32; 2]> = found
        .anchors
        .iter()
        .map(|anchor| anchor.lines.into())
        .collect();
    assert_eq!(lines, [[2, 2], [1, 1]]);
}
