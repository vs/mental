use mental_model::{Definition, Id};
use ruff_text_size::TextRange;

use super::*;

fn file() -> PythonFile<'static> {
    PythonFile {
        path: "app.py",
        text: "x = 1\n",
    }
}

fn timer(name: Option<&str>, runs: &str) -> Scheduled {
    Scheduled {
        name: name.map(str::to_owned),
        runs: runs.to_owned(),
        every: 1000,
        site: Id::parse("app/unit:app/site:app-write-receiver-conf-beat").unwrap(),
        source: Source::Extractor,
        range: TextRange::default(),
    }
}

fn task(name: &str) -> Entry {
    Entry {
        id: Id::parse(&format!(
            "app/unit:app/entry:task-{}",
            name.replace('.', "-")
        ))
        .unwrap(),
        kind: EntryKind::Task {
            handler: Definition {
                module: "app".to_owned(),
                name: name.to_owned(),
            },
            name: Some(name.to_owned()),
            queue: None,
            bound: false,
            max_retries: None,
            retry_delay: None,
        },
        site: Id::parse("app/unit:app/site:app-decorator").unwrap(),
        source: Source::Extractor,
    }
}

#[test]
fn a_timer_starts_the_task_its_name_names_and_is_named_by_it_without_one() {
    let file = file();
    let unit = Id::parse("app/unit:app").unwrap();
    let mut found = Facts {
        entries: vec![task("app.work")],
        ..Facts::default()
    };
    schedules(
        vec![
            (&file, timer(Some("tick"), "app.work")),
            (&file, timer(None, "app.work")),
            (&file, timer(Some("lost"), "app.gone")),
            (&file, timer(Some("tick"), "app.work")),
        ],
        &unit,
        &mut found,
    );
    let ids: Vec<&str> = found
        .entries
        .iter()
        .map(|entry| entry.id.as_str())
        .collect();
    assert_eq!(
        ids,
        [
            "app/unit:app/entry:task-app-work",
            "app/unit:app/entry:schedule-tick",
            "app/unit:app/entry:schedule-app-work",
        ]
    );
    assert_eq!(found.anchors.len(), 2, "one anchor per timer kept");
    assert_eq!(
        found.entries[1].kind,
        EntryKind::Schedule {
            runs: Runs::Entry(found.entries[0].id.clone()),
            name: Some("tick".to_owned()),
            every: 1000,
        }
    );
}
