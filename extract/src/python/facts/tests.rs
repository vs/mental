use mental_model::{External, Pack, PackClass, Package, Reason, RuleKind, SiteKind, Source};
use ruff_python_ast::{ModModule, Stmt};
use ruff_python_parser::parse_expression;

use super::*;
use crate::pack::{generate_database, read_declaration};

fn expr(text: &str) -> Expr {
    parse_expression(text).unwrap().into_expr()
}

fn module(text: &str) -> ModModule {
    super::super::parse::parse("m.py", text).0
}

fn at(module: &str, name: &str) -> Definition {
    Definition {
        module: module.to_owned(),
        name: name.to_owned(),
    }
}

/// What `selector` gives as a string at `place` in `text`.
fn string_at(selector: &str, place: &Place, text: &str) -> Option<String> {
    select(&selector.parse().unwrap(), place, text).and_then(|value| value.string())
}

#[test]
fn a_decorator_gives_its_arguments_receiver_and_function() {
    let text = "app.post(\"/r\", code=202, *rest)";
    let call = expr(text);
    let place = Place::Decorator {
        expression: &call,
        decorated: at("m", "C.handle"),
        name: "handle",
    };
    assert_eq!(string_at("arg:0", &place, text).as_deref(), Some("/r"));
    assert_eq!(string_at("arg:1", &place, text), None);
    let code = select(&"kw:code".parse().unwrap(), &place, text).unwrap();
    assert_eq!(code.written(text), "202");
    assert_eq!(string_at("kw:missing", &place, text), None);
    assert_eq!(string_at("receiver", &place, text).as_deref(), Some("app"));
    assert_eq!(
        string_at("decorated", &place, text).as_deref(),
        Some("m.C.handle")
    );
    assert_eq!(
        string_at("decorated:name", &place, text).as_deref(),
        Some("handle")
    );
    for unsupported in [
        "assigned",
        "key",
        "item:x",
        "param:0",
        "result",
        "origin:arg:0",
    ] {
        assert_eq!(string_at(unsupported, &place, text), None, "{unsupported}");
    }
    let bare_text = "group.command";
    let bare = expr(bare_text);
    let place = Place::Decorator {
        expression: &bare,
        decorated: at("m", "f"),
        name: "f",
    };
    assert_eq!(
        string_at("receiver", &place, bare_text).as_deref(),
        Some("group")
    );
    assert_eq!(string_at("arg:0", &place, bare_text), None);
    assert_eq!(string_at("kw:x", &place, bare_text), None);
    let plain_text = "task";
    let plain = expr(plain_text);
    let place = Place::Decorator {
        expression: &plain,
        decorated: at("m", "f"),
        name: "f",
    };
    assert_eq!(string_at("receiver", &place, plain_text), None);
}

#[test]
fn a_call_gives_its_arguments_and_a_named_receiver() {
    for (text, receiver) in [
        ("s.conf.make(\"x\")", Some("s.conf")),
        ("make(\"x\")", None),
        ("f().make(\"x\")", None),
    ] {
        let Expr::Call(call) = expr(text) else {
            panic!("a call");
        };
        let place = Place::Call(&call);
        assert_eq!(string_at("arg:0", &place, text).as_deref(), Some("x"));
        assert_eq!(
            string_at("receiver", &place, text).as_deref(),
            receiver,
            "{text}"
        );
        assert_eq!(string_at("decorated", &place, text), None);
    }
}

#[test]
fn the_origin_of_a_chain_is_its_first_call() {
    for (text, origin) in [
        ("s.query(Item).filter(x).all()", "Item"),
        ("Query(Item, s).all()", "Item"),
        ("s.all(Item)", "Item"),
    ] {
        let Expr::Call(call) = expr(text) else {
            panic!("a call");
        };
        let found = select(&"origin:arg:0".parse().unwrap(), &Place::Call(&call), text);
        assert_eq!(
            found.map(|value| value.written(text)).as_deref(),
            Some(origin),
            "{text}"
        );
    }
}

#[test]
fn a_write_gives_what_it_assigns_and_its_receiver() {
    let text = "app.conf.acks = True";
    let tree = module(text);
    let Stmt::Assign(assign) = &tree.body[0] else {
        panic!("an assignment");
    };
    let Expr::Attribute(target) = &assign.targets[0] else {
        panic!("an attribute");
    };
    let place = Place::Write {
        receiver: &target.value,
        assigned: &assign.value,
    };
    let assigned = select(&Selector::Assigned, &place, text).unwrap();
    assert_eq!(assigned.written(text), "True");
    assert_eq!(assigned.boolean(), Some(true));
    assert_eq!(
        string_at("receiver", &place, text).as_deref(),
        Some("app.conf")
    );
    assert_eq!(string_at("arg:0", &place, text), None);
    assert_eq!(string_at("key", &place, text), None);
}

#[test]
fn a_subscript_gives_its_key() {
    let text = "env[\"HOME\"]";
    let Expr::Subscript(subscript) = expr(text) else {
        panic!("a subscript");
    };
    let place = Place::Subscript(&subscript);
    assert_eq!(string_at("key", &place, text).as_deref(), Some("HOME"));
    assert_eq!(string_at("receiver", &place, text), None);
}

#[test]
fn an_item_gives_its_key_and_its_values_by_key() {
    let text = "{\"a\": {\"task\": \"t\", 1: 2, **more}, \"b\": 5}";
    let Expr::Dict(table) = expr(text) else {
        panic!("a dict");
    };
    let first = &table.items[0];
    let place = Place::Item {
        key: first.key.as_ref().unwrap(),
        value: &first.value,
    };
    assert_eq!(string_at("key", &place, text).as_deref(), Some("a"));
    assert_eq!(string_at("item:task", &place, text).as_deref(), Some("t"));
    assert_eq!(string_at("item:missing", &place, text), None);
    let second = &table.items[1];
    let place = Place::Item {
        key: second.key.as_ref().unwrap(),
        value: &second.value,
    };
    assert_eq!(string_at("item:task", &place, text), None, "5 is no table");
}

#[test]
fn values_are_read_only_from_literals() {
    let text = "\"a\" \"b\"";
    assert_eq!(Value::Expr(&expr(text)).string().as_deref(), Some("ab"));
    assert_eq!(Value::Expr(&expr("name")).string(), None);
    assert_eq!(
        Value::Definition(at("m", "")).string().as_deref(),
        Some("m")
    );
    assert_eq!(Value::Text("n".to_owned()).string().as_deref(), Some("n"));
    assert_eq!(Value::Text("n".to_owned()).written(""), "n");
    assert_eq!(Value::Definition(at("m", "f")).written(""), "m.f");
    assert_eq!(
        Value::Definition(at("m", "f")).definition(),
        Some(at("m", "f"))
    );
    assert_eq!(Value::Text("n".to_owned()).definition(), None);
    assert_eq!(Value::Expr(&expr("f")).definition(), None);
    assert_eq!(Value::Expr(&expr("False")).boolean(), Some(false));
    assert_eq!(Value::Expr(&expr("flag")).boolean(), None);
    assert_eq!(Value::Text("True".to_owned()).boolean(), None);
    assert_eq!(Value::Expr(&expr("3")).count(), Some(3));
    for not_a_count in ["3.0", "1j", "-1", "4294967296", "99999999999999999999999"] {
        assert_eq!(
            Value::Expr(&expr(not_a_count)).count(),
            None,
            "{not_a_count}"
        );
    }
    assert_eq!(Value::Text("3".to_owned()).count(), None);
}

#[test]
fn a_duration_is_read_in_whole_milliseconds() {
    let millis = |text: &str, unit| Value::Expr(&expr(text)).millis(unit, text);
    assert_eq!(millis("30", Unit::S), Some(30_000));
    assert_eq!(millis("300.0", Unit::S), Some(300_000));
    assert_eq!(millis("1_000.25", Unit::S), Some(1_000_250));
    assert_eq!(millis("0.001", Unit::S), Some(1));
    assert_eq!(millis("0.0001", Unit::S), None, "finer than a millisecond");
    assert_eq!(millis(".5", Unit::S), Some(500));
    assert_eq!(millis("5.", Unit::S), Some(5_000));
    assert_eq!(millis("250", Unit::Ms), Some(250));
    assert_eq!(millis("2.0", Unit::Ms), Some(2));
    assert_eq!(millis("1.5", Unit::Ms), None);
    assert_eq!(millis("3e2", Unit::S), None);
    assert_eq!(millis("1j", Unit::S), None);
    assert_eq!(millis("18446744073709551615", Unit::S), None, "too long");
    assert_eq!(millis("99999999999999999999999", Unit::S), None);
    assert_eq!(millis("99999999999999999999999.0", Unit::S), None);
    assert_eq!(millis("x", Unit::S), None);
    assert_eq!(Value::Text("30".to_owned()).millis(Unit::S, ""), None);
    assert_eq!(decimal("1.2.3", 3), None);
    assert_eq!(decimal("x.5", 3), None);
}

const LIB: &str = "package = \"lib\"\nversions = \">=1\"\nclosed = true\n\
     [[config]]\nsymbol = \"lib:read\"\naccess = \"call\"\nname = \"arg:0\"\nrequired = false\n\
     [[setting]]\nsymbol = \"lib:App.conf\"\nmember = \"acks\"\nvalue = \"assigned\"\n\
     [[effect]]\nsymbol = \"@made\"\nmember = \"put\"\neffect = \"write\"\n";

fn generated() -> Generated {
    let declared = read_declaration("lib.toml", LIB).unwrap();
    Generated {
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
        rules: declared.rules,
    }
}

fn external(module: &str, name: &str) -> Outcome {
    Outcome::External(External {
        package: Package::Stdlib,
        module: module.to_owned(),
        name: name.to_owned(),
    })
}

/// A database's rule is about no definition, so no lookup finds it.
#[test]
fn rules_are_found_by_what_a_library_defines() {
    let pack = generated();
    let record = Id::parse("app/unit:app/pack:lib").unwrap();
    let postgres = "database = \"postgres\"\nisolation = \"read-committed\"\n";
    let database = generate_database(&read_declaration("postgres.toml", postgres).unwrap(), "g");
    let database_record = Id::parse("app/unit:app/pack:postgres").unwrap();
    let rules = Rules::new(&[
        UsedPack {
            record: &record,
            pack: &pack,
        },
        UsedPack {
            record: &database_record,
            pack: &database,
        },
    ]);
    let about: Vec<&str> = rules
        .by_symbol
        .values()
        .flatten()
        .map(|(rule, _)| rule.id.as_str())
        .collect();
    assert_eq!(
        about,
        [
            "lib/rule:setting-lib-app-conf-acks",
            "lib/rule:config-lib-read",
            "lib/rule:effect-made-put",
        ]
    );
    let found: Vec<&str> = rules
        .of(&external("lib", "read"))
        .iter()
        .map(|(rule, used)| {
            assert_eq!(used.record, &record);
            rule.id.as_str()
        })
        .collect();
    assert_eq!(found, ["lib/rule:config-lib-read"]);
    assert!(rules.of(&external("lib", "other")).is_empty());
    assert!(rules.of(&Outcome::Resolved(at("lib", "read"))).is_empty());
    assert!(
        rules
            .of(&Outcome::Unresolved {
                reason: Reason::NoType
            })
            .is_empty()
    );
}

#[test]
fn the_lookup_goes_one_step_from_a_name_to_its_one_definition() {
    let pack = generated();
    let record = Id::parse("app/unit:app/pack:lib").unwrap();
    let rules = Rules::new(&[UsedPack {
        record: &record,
        pack: &pack,
    }]);
    let unit = Id::parse("app/unit:app").unwrap();
    let text = "app.conf\nalone\nf().conf\n";
    let tree = module(text);
    let exprs: Vec<&Expr> = tree
        .body
        .iter()
        .map(|stmt| &*stmt.as_expr_stmt().expect("an expression statement").value)
        .collect();
    let declared = |ask: TextSize| -> BTreeSet<Outcome> {
        match u32::from(ask) {
            4 => BTreeSet::from([external("lib", "App.conf")]),
            9 => BTreeSet::from([external("lib", "App.conf"), external("lib", "read")]),
            _ => BTreeSet::new(),
        }
    };
    let context = Context {
        unit: &unit,
        text,
        rules: &rules,
        sites: BTreeMap::new(),
        declared: &declared,
        typed: &declared,
    };
    let ids = |found: &[(&Rule, UsedPack)]| -> Vec<String> {
        found
            .iter()
            .map(|(rule, _)| rule.id.as_str().to_owned())
            .collect()
    };
    assert_eq!(
        ids(context.rules_of(exprs[0])),
        ["lib/rule:setting-lib-app-conf-acks"]
    );
    assert!(context.rules_of(exprs[1]).is_empty(), "two definitions");
    assert!(context.rules_of(exprs[2]).is_empty(), "ty finds none");
    let call = expr("f()");
    assert!(context.rules_of(&call).is_empty(), "no name to start from");
    assert_eq!(context.site(TextRange::default(), SiteKind::Callee), None);
    assert!(
        context
            .rules_at(TextRange::default(), SiteKind::Callee)
            .is_none()
    );
    assert!(matches!(
        &rules.of(&external("lib", "read"))[0].0.kind,
        RuleKind::Config { .. }
    ));
}

#[test]
fn the_walk_finds_decorated_functions_writes_calls_and_reads() {
    let text = "\
import os
x = os.environ[\"A\"]
os.environ[\"B\"] = 1
a.b = c.d = f()
a.e: int = 1
a.g: int
y = 2

class K:
    z = g()

    @dec
    def m(self):
        def inner():
            h()
        return inner


def generic[T: bound()](x: T = default()) -> T:
    pass


@shape(size())
class Box[U: limit()]:
    pass
";
    let tree = module(text);
    let syntax = Syntax::of("m", &tree.body);
    let decorated: Vec<String> = syntax
        .decorated
        .iter()
        .map(|(def, at)| format!("{} {}", def.name, at.name))
        .collect();
    assert_eq!(decorated, ["m K.m"]);
    let writes: Vec<&str> = syntax
        .writes
        .iter()
        .map(|(target, _, _)| target.attr.as_str())
        .collect();
    assert_eq!(writes, ["b", "d", "e"]);
    let calls: Vec<String> = syntax
        .calls
        .iter()
        .map(|(call, within)| format!("{} in {}", &text[call.func.range()], within.name))
        .collect();
    assert_eq!(
        calls,
        [
            "f in ",
            "g in K",
            "h in K.m.inner",
            "bound in ",
            "default in ",
            "shape in ",
            "size in ",
            "limit in ",
        ],
        "a call in a header runs in the scope around it"
    );
    let reads: Vec<&str> = syntax
        .reads
        .iter()
        .map(|read| &text[read.range()])
        .collect();
    assert_eq!(reads, ["os.environ[\"A\"]"]);
    let functions: Vec<&str> = syntax.functions.keys().map(|at| at.name.as_str()).collect();
    let bindings = "\
import a.b
import c as d
from e import f as g

def h(i, /, j, *k, l, **m):
    for n in []:
        pass
    with o() as p:
        pass
    try:
        pass
    except E as q:
        pass
    except F:
        pass
    match r:
        case [s, *t]:
            pass
        case {**u}:
            pass
    (v := 1)
    w, x = 1, 2
    y += 1

class Z:
    pass
";
    let tree = module(bindings);
    let walked = Syntax::of("m", &tree.body);
    let bound: Vec<&str> = walked.bound.iter().map(|at| at.name.as_str()).collect();
    assert_eq!(
        bound,
        [
            "a", "d", "g", "h", "h.i", "h.j", "h.l", "h.k", "h.m", "h.n", "h.p", "h.q", "h.s",
            "h.t", "h.u", "h.v", "h.w", "h.x", "h.y", "Z",
        ]
    );
    assert_eq!(functions, ["K.m", "K.m.inner", "generic"]);
}

#[test]
fn of_two_facts_with_one_id_neither_is_kept() {
    let file = PythonFile {
        path: "m.py",
        text: "a\nb\n",
    };
    let id = |slug: &str| Id::parse(&format!("app/unit:app/config:{slug}")).unwrap();
    let mut kept = Kept::new();
    kept.add(&id("one"), 1, &file, TextRange::default());
    kept.add(&id("two"), 2, &file, TextRange::default());
    kept.add(&id("two"), 3, &file, TextRange::default());
    kept.add(&id("two"), 4, &file, TextRange::default());
    assert!(kept.holds(&id("one")));
    assert!(
        !kept.holds(&id("two")),
        "a third record does not bring it back"
    );
    assert!(!kept.holds(&id("three")));
    assert_eq!(kept.records().copied().collect::<Vec<_>>(), [1]);
    let (mut records, mut anchors) = (Vec::new(), Vec::new());
    kept.finish(&mut records, &mut anchors);
    assert_eq!(records, [1]);
    assert_eq!(anchors.len(), 1);
}
