//! The hand-written references, `examples/report-jobs/model/` and
//! `examples/report-jobs-java/model/`, checked against their examples' own
//! files. They are only ever read here.

use std::collections::BTreeSet;

use mental_model::{
    Anchor, BuildUnit, Call, Config, Effect, Entry, EntryKind, Field, Id, Obligation, Pin, Runs,
    Setting, Site, Touched, jsonl,
};

/// One example: its reference records and every file its anchors quote.
struct Reference {
    units: &'static str,
    pins: &'static str,
    sites: &'static str,
    entries: &'static str,
    effects: &'static str,
    fields: &'static str,
    obligations: &'static str,
    calls: &'static str,
    configs: &'static str,
    settings: &'static str,
    anchors: &'static str,
    files: &'static [(&'static str, &'static str)],
}

macro_rules! example_files {
    ($example:literal: $($path:literal),+ $(,)?) => {
        &[$(($path, include_str!(concat!("../../examples/", $example, "/", $path)))),+]
    };
}

macro_rules! reference {
    ($example:literal: $($path:literal),+ $(,)?) => {
        Reference {
            units: include_str!(concat!("../../examples/", $example, "/model/build_unit.jsonl")),
            pins: include_str!(concat!("../../examples/", $example, "/model/pin.jsonl")),
            sites: include_str!(concat!("../../examples/", $example, "/model/site.jsonl")),
            entries: include_str!(concat!("../../examples/", $example, "/model/entry.jsonl")),
            effects: include_str!(concat!("../../examples/", $example, "/model/effect.jsonl")),
            fields: include_str!(concat!("../../examples/", $example, "/model/field.jsonl")),
            obligations: include_str!(concat!(
                "../../examples/",
                $example,
                "/model/obligation.jsonl"
            )),
            calls: include_str!(concat!("../../examples/", $example, "/model/call.jsonl")),
            configs: include_str!(concat!("../../examples/", $example, "/model/config.jsonl")),
            settings: include_str!(concat!("../../examples/", $example, "/model/setting.jsonl")),
            anchors: include_str!(concat!("../../examples/", $example, "/model/anchors.jsonl")),
            files: example_files!($example: $($path),+),
        }
    };
}

const REPORT_JOBS: Reference = reference!("report-jobs":
    "pyproject.toml",
    "uv.lock",
    "src/app/api.py",
    "src/app/cli.py",
    "src/app/db.py",
    "src/app/models.py",
    "src/app/tasks.py",
);

const REPORT_JOBS_JAVA: Reference = reference!("report-jobs-java":
    "pom.xml",
    "src/main/java/app/Application.java",
    "src/main/java/app/Order.java",
    "src/main/java/app/OrderRepository.java",
    "src/main/java/app/Report.java",
    "src/main/java/app/ReportBeat.java",
    "src/main/java/app/ReportController.java",
    "src/main/java/app/ReportCtl.java",
    "src/main/java/app/ReportQueue.java",
    "src/main/java/app/ReportRepository.java",
    "src/main/java/app/ReportStatus.java",
    "src/main/java/app/ReportTasks.java",
);

const REFERENCES: [Reference; 2] = [REPORT_JOBS, REPORT_JOBS_JAVA];

/// The facts of one reference, read strictly.
struct Facts {
    entries: Vec<Entry>,
    effects: Vec<Effect>,
    fields: Vec<Field>,
    obligations: Vec<Obligation>,
    calls: Vec<Call>,
    configs: Vec<Config>,
    settings: Vec<Setting>,
}

impl Facts {
    fn read(reference: &Reference) -> Facts {
        Facts {
            entries: jsonl::read(reference.entries)
                .expect("the reference\'s entries are canonical"),
            effects: jsonl::read(reference.effects)
                .expect("the reference\'s effects are canonical"),
            fields: jsonl::read(reference.fields).expect("the reference\'s fields are canonical"),
            obligations: jsonl::read(reference.obligations)
                .expect("the reference\'s obligations are canonical"),
            calls: jsonl::read(reference.calls).expect("the reference\'s calls are canonical"),
            configs: jsonl::read(reference.configs)
                .expect("the reference\'s configs are canonical"),
            settings: jsonl::read(reference.settings)
                .expect("the reference\'s settings are canonical"),
        }
    }

    fn ids(&self) -> Vec<Id> {
        let entries = self.entries.iter().map(|record| &record.id);
        let effects = self.effects.iter().map(|record| &record.id);
        let fields = self.fields.iter().map(|record| &record.id);
        let obligations = self.obligations.iter().map(|record| &record.id);
        let calls = self.calls.iter().map(|record| &record.id);
        let configs = self.configs.iter().map(|record| &record.id);
        let settings = self.settings.iter().map(|record| &record.id);
        entries
            .chain(effects)
            .chain(fields)
            .chain(obligations)
            .chain(calls)
            .chain(configs)
            .chain(settings)
            .cloned()
            .collect()
    }

    /// Every ID a fact holds that names a record of the build unit. A pack
    /// and its rules are named too, but no pack is written by hand.
    fn references(&self) -> Vec<&Id> {
        let mut named: Vec<&Id> = Vec::new();
        for entry in &self.entries {
            named.push(&entry.site);
            if let EntryKind::Schedule {
                runs: Runs::Entry(started),
                ..
            } = &entry.kind
            {
                named.push(started);
            }
        }
        for effect in &self.effects {
            named.push(&effect.site);
            if let Some(Touched::Config(id) | Touched::Entry(id)) = &effect.on {
                named.push(id);
            }
        }
        for field in &self.fields {
            named.extend(&field.tests);
            named.extend(&field.writes);
        }
        for call in &self.calls {
            named.extend(&call.sites);
        }
        for config in &self.configs {
            named.extend(&config.sites);
        }
        for setting in &self.settings {
            named.push(&setting.site);
        }
        named
    }
}

#[test]
fn every_file_is_canonical() {
    for reference in REFERENCES {
        jsonl::read::<BuildUnit>(reference.units).unwrap();
        jsonl::read::<Pin>(reference.pins).unwrap();
        jsonl::read::<Site>(reference.sites).unwrap();
        jsonl::read::<Anchor>(reference.anchors).unwrap();
        Facts::read(&reference);
    }
}

#[test]
fn a_fact_names_only_records_of_its_reference() {
    for reference in REFERENCES {
        let facts = Facts::read(&reference);
        let mut known: BTreeSet<Id> = facts.ids().into_iter().collect();
        known.extend(
            jsonl::read::<Site>(reference.sites)
                .unwrap()
                .into_iter()
                .map(|site| site.id),
        );
        for named in facts.references() {
            assert!(known.contains(named), "{named} is no record");
        }
    }
}

#[test]
fn an_effect_is_named_after_its_site() {
    for reference in REFERENCES {
        for effect in Facts::read(&reference).effects {
            assert_eq!(
                effect.id.as_str().replace("/effect:", "/site:"),
                effect.site.as_str()
            );
        }
    }
}

#[test]
fn report_jobs_has_the_facts_its_milestone_names() {
    let facts = Facts::read(&REPORT_JOBS);
    let kinds: Vec<&str> = facts
        .entries
        .iter()
        .map(|entry| match entry.kind {
            EntryKind::Route { .. } => "route",
            EntryKind::Task { .. } => "task",
            EntryKind::Schedule { .. } => "schedule",
            EntryKind::Command { .. } => "command",
        })
        .collect();
    assert_eq!(
        kinds,
        ["command", "route", "route", "schedule", "task", "task"]
    );
    let tracked: Vec<&str> = facts.fields.iter().map(|field| &*field.name).collect();
    assert_eq!(tracked, ["status", "updated_at"]);
    let optional: Vec<&str> = facts
        .configs
        .iter()
        .filter(|config| !config.required)
        .map(|config| &*config.name)
        .collect();
    assert_eq!((facts.configs.len(), optional), (4, vec!["WEBHOOK_URL"]));
    assert_eq!(facts.settings.len(), 2);
}

#[test]
fn there_is_a_pin_for_each_locked_package_but_the_project() {
    let (_, lock) = REPORT_JOBS
        .files
        .iter()
        .find(|(name, _)| *name == "uv.lock")
        .expect("report-jobs' reference test reads its lock");
    let locked = lock.lines().filter(|line| *line == "[[package]]").count();
    assert_eq!(
        jsonl::read::<Pin>(REPORT_JOBS.pins).unwrap().len(),
        locked - 1
    );
}

#[test]
fn every_record_has_one_anchor() {
    for reference in REFERENCES {
        let units = jsonl::read::<BuildUnit>(reference.units)
            .unwrap()
            .into_iter()
            .map(|unit| unit.id);
        let pins = jsonl::read::<Pin>(reference.pins)
            .unwrap()
            .into_iter()
            .map(|pin| pin.id);
        let sites = jsonl::read::<Site>(reference.sites)
            .unwrap()
            .into_iter()
            .map(|site| site.id);
        let mut records: Vec<Id> = units
            .chain(pins)
            .chain(sites)
            .chain(Facts::read(&reference).ids())
            .collect();
        records.sort();
        let anchored: Vec<Id> = jsonl::read::<Anchor>(reference.anchors)
            .unwrap()
            .into_iter()
            .map(|anchor| anchor.id)
            .collect();
        assert_eq!(anchored, records);
    }
}

#[test]
fn every_quote_stands_at_its_lines() {
    for reference in REFERENCES {
        for anchor in jsonl::read::<Anchor>(reference.anchors).unwrap() {
            let file = reference
                .files
                .iter()
                .find(|(name, _)| *name == anchor.path)
                .map_or_else(
                    || {
                        panic!(
                            "{} is not a file of the example this test knows",
                            anchor.path
                        )
                    },
                    |(_, text)| *text,
                );
            let [first, last]: [u32; 2] = anchor.lines.into();
            let lines: Vec<&str> = file
                .lines()
                .skip(first as usize - 1)
                .take((last - first + 1) as usize)
                .collect();
            assert_eq!(lines.join("\n"), anchor.quote, "{}", anchor.id);
        }
    }
}
