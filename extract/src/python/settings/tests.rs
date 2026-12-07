use std::collections::{BTreeMap, BTreeSet};

use mental_model::{External, Id, Outcome, Pack, PackClass, Package, Source};
use ruff_text_size::{TextRange, TextSize};

use super::*;
use crate::pack::{Generated, read_declaration};
use crate::python::facts::{Rules, UsedPack};

const LIB: &str = "package = \"lib\"\nversions = \">=1\"\nclosed = true\n\
     [[setting]]\nsymbol = \"lib:App.conf\"\nmember = \"acks\"\nvalue = \"assigned\"\n\
     [[setting]]\nsymbol = \"lib:make\"\nname = \"level\"\nvalue = \"kw:level\"\n";

fn external(name: &str) -> Outcome {
    Outcome::External(External {
        package: Package::Stdlib,
        module: "lib".to_owned(),
        name: name.to_owned(),
    })
}

#[test]
fn a_setting_is_the_value_written_to_a_member_or_passed_by_keyword() {
    let text = "app.conf.acks = True\nmake(level=2)\nmake()\n";
    let tree = crate::python::parse::parse("app.py", text).0;
    let syntax = Syntax::of("app", &tree.body);
    let pack = Generated {
        pack: Pack {
            id: Id::parse("lib").unwrap(),
            ecosystem: "python".to_owned(),
            package: "lib".to_owned(),
            version: Some("1.0".to_owned()),
            generator: "g".to_owned(),
            class: PackClass::Modelled,
            closed: false,
            source: Source::Extractor,
        },
        rules: read_declaration("lib.toml", LIB).unwrap().rules,
    };
    let record = Id::parse("app/unit:app/pack:lib").unwrap();
    let rules = Rules::new(&[UsedPack {
        record: &record,
        pack: &pack,
    }]);
    let unit = Id::parse("app/unit:app").unwrap();
    let ids: Vec<Id> = ["write", "make-0", "make-1"]
        .iter()
        .map(|slug| Id::parse(&format!("app/unit:app/site:{slug}")).unwrap())
        .collect();
    let make = external("make");
    let key = |range: TextRange, kind: SiteKind| (range.start(), range.end(), kind.as_str());
    let unknown = Outcome::Unresolved {
        reason: mental_model::Reason::NoType,
    };
    let mut sites = BTreeMap::new();
    sites.insert(
        key(syntax.writes[0].0.range(), SiteKind::WriteReceiver),
        (&ids[0], &unknown),
    );
    sites.insert(
        key(syntax.calls[0].0.range(), SiteKind::Callee),
        (&ids[1], &make),
    );
    sites.insert(
        key(syntax.calls[1].0.range(), SiteKind::Callee),
        (&ids[2], &make),
    );
    let declared = |ask: TextSize| -> BTreeSet<Outcome> {
        if u32::from(ask) == 4 {
            BTreeSet::from([external("App.conf")])
        } else {
            BTreeSet::new()
        }
    };
    let context = Context {
        unit: &unit,
        text,
        rules: &rules,
        sites,
        declared: &declared,
        typed: &declared,
    };
    let found: Vec<String> = settings(&context, &syntax)
        .iter()
        .map(|(setting, _)| {
            format!(
                "{} {} {} {}",
                setting.id.as_str(),
                setting.value,
                setting.site.as_str(),
                setting.rule.as_str()
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            "app/unit:app/setting:lib-level 2 app/unit:app/site:make-0 lib/rule:setting-lib-make-level",
            "app/unit:app/setting:lib-acks True app/unit:app/site:write lib/rule:setting-lib-app-conf-acks",
        ]
    );
}
