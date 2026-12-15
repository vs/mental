use std::path::{Component, Path};

use mental_model::{Definition, External, Package, TransitionFrom};
use proptest::prelude::*;
use proptest::sample::{Index, select};

use super::*;
use crate::step::tests::{id, member};
use crate::step::{ActivationId, Answer, Env, MessageId, RowId, Sched, Sender, StepId};

/// Text a model's write may hold: anything, and what a file name must not.
fn text() -> impl Strategy<Value = String> {
    prop_oneof![
        select(vec![
            "",
            ".",
            "..",
            "/",
            "\\",
            "\0",
            "a/../b",
            ".hidden",
            "Ünïcødé ✓",
            "???"
        ])
        .prop_map(str::to_owned),
        "[a-z]{200,300}",
        any::<String>(),
    ]
}

fn ids() -> impl Strategy<Value = Id> {
    let kind = select(vec!["port", "pred", "effect", "n"]);
    ("[a-z][a-z0-9]{0,3}", kind, "[a-z][a-z0-9]{0,5}")
        .prop_map(|(entity, kind, slug)| id(&format!("t/{entity}/{kind}:{slug}")))
}

fn written() -> impl Strategy<Value = Written> {
    prop_oneof![
        ("[a-z.]{1,8}", text())
            .prop_map(|(module, name)| Written::Member(Definition { module, name })),
        text().prop_map(Written::Literal),
    ]
}

fn message(from: impl Strategy<Value = Sender>) -> impl Strategy<Value = MessageId> {
    (from, ids(), any::<u32>(), any::<u32>()).prop_map(|(from, node, occurrence, copy)| MessageId {
        from,
        node,
        occurrence,
        copy,
    })
}

fn activation_from(from: impl Strategy<Value = Sender>) -> impl Strategy<Value = ActivationId> {
    (ids(), message(from)).prop_map(|(port, message)| ActivationId { port, message })
}

fn sender() -> BoxedStrategy<Sender> {
    (ids().prop_map(Sender::Actor))
        .prop_recursive(2, 4, 1, |inner| {
            activation_from(inner).prop_map(|activation| Sender::Activation(Box::new(activation)))
        })
        .boxed()
}

fn activation() -> impl Strategy<Value = ActivationId> {
    activation_from(sender())
}

fn row() -> impl Strategy<Value = RowId> {
    (activation(), any::<u32>()).prop_map(|(activation, index)| RowId(StepId { activation, index }))
}

fn external() -> impl Strategy<Value = External> {
    let package = prop_oneof![ids().prop_map(Package::Pin), Just(Package::Stdlib)];
    (package, "[a-z.]{1,8}", "[A-Za-z]{0,6}").prop_map(|(package, module, name)| External {
        package,
        module,
        name,
    })
}

fn choice() -> impl Strategy<Value = Choice> {
    let data = (
        ids(),
        activation(),
        any::<u32>(),
        proptest::option::of(ids()),
        proptest::option::of(row()),
        written(),
    );
    prop_oneof![
        activation().prop_map(|activation| Choice::Sched(Sched::Move(activation))),
        message(sender()).prop_map(|message| Choice::Sched(Sched::Deliver(message))),
        (ids(), ids()).prop_map(|(actor, port)| Choice::Env(Env::Send { actor, port })),
        message(sender()).prop_map(|message| Choice::Env(Env::Redeliver(message))),
        (activation(), ids(), proptest::option::of(external())).prop_map(
            |(activation, node, raise)| Choice::Env(Env::Answer {
                activation,
                node,
                answer: raise.map_or(Answer::Return, Answer::Raise),
            })
        ),
        data.prop_map(
            |(node, activation, turn, predicate, row, value)| Choice::Data {
                node,
                activation,
                turn,
                predicate,
                row,
                value,
            }
        ),
        (row(), activation()).prop_map(|(row, activation)| Choice::Pick { row, activation }),
    ]
}

fn bounds() -> impl Strategy<Value = Bounds> {
    (any::<[u32; 10]>(), any::<u64>()).prop_map(|(caps, max_configurations)| {
        let [
            requests,
            schedule_firings,
            commands,
            activations_per_port,
            duplicates,
        ] = [caps[0], caps[1], caps[2], caps[3], caps[4]];
        let [preemptions, turns, retries, max_depth, max_rounds] =
            [caps[5], caps[6], caps[7], caps[8], caps[9]];
        Bounds {
            requests,
            schedule_firings,
            commands,
            activations_per_port,
            duplicates,
            preemptions,
            turns,
            retries,
            max_depth,
            max_configurations,
            max_rounds,
        }
    })
}

const KINDS: [OutcomeKind; 4] = [
    OutcomeKind::ModelGap,
    OutcomeKind::Deadlock,
    OutcomeKind::IllegalWrite,
    OutcomeKind::ZeroTimeCycle,
];

fn violation() -> impl Strategy<Value = Violation> {
    let from = prop_oneof![
        Just(TransitionFrom::None),
        Just(TransitionFrom::Any),
        written().prop_map(TransitionFrom::Value),
    ];
    (
        select(KINDS.to_vec()),
        proptest::option::of(ids()),
        proptest::option::of(from),
        proptest::option::of(written()),
        proptest::option::of(ids()),
    )
        .prop_map(|(kind, var, from, to, by)| Violation {
            kind,
            var,
            from,
            to,
            by,
        })
}

fn run_file() -> impl Strategy<Value = RunFile> {
    let result = prop_oneof![
        violation().prop_map(RunResult::Violation),
        select(vec![Cap::Depth, Cap::Configurations, Cap::Minimize])
            .prop_map(|cap| RunResult::BoundExceeded { cap }),
        Just(RunResult::Normal),
    ];
    let schedule = proptest::collection::vec(choice(), 0..4);
    ("[0-9a-f]{64}", bounds(), schedule, result).prop_map(|(model, bounds, schedule, result)| {
        RunFile {
            model,
            bounds,
            binding: BTreeMap::new(),
            schedule,
            result,
        }
    })
}

/// A model hash in the form [`model_hash`] gives.
const MODEL: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/// A model hash an older mentalvm wrote: 16 digits of FNV-1a.
const OLD_MODEL: &str = "0123456789abcdef";

const CLIENT: &str = "t/actor:client";
const ADD: &str = "t/api/port:add";

/// The lost write of `add`: an insert of PENDING its machine lacks.
fn lost() -> Violation {
    Violation {
        kind: OutcomeKind::IllegalWrite,
        var: Some(id("t/db/store:job/var:status")),
        from: Some(TransitionFrom::None),
        to: Some(member("PENDING")),
        by: Some(id("t/unit:t/effect:add")),
    }
}

/// A client's request to `add` and the write it makes.
fn sample() -> RunFile {
    let activation = ActivationId {
        port: id(ADD),
        message: MessageId {
            from: Sender::Actor(id(CLIENT)),
            node: id(ADD),
            occurrence: 0,
            copy: 0,
        },
    };
    RunFile {
        model: MODEL.to_owned(),
        bounds: Bounds::acceptance(),
        binding: BTreeMap::new(),
        schedule: vec![
            Choice::Env(Env::Send {
                actor: id(CLIENT),
                port: id(ADD),
            }),
            Choice::Data {
                node: id("t/api/beh:add/n:add"),
                activation: activation.clone(),
                turn: 0,
                predicate: None,
                row: None,
                value: member("PENDING"),
            },
            Choice::Sched(Sched::Move(activation)),
        ],
        result: RunResult::Violation(lost()),
    }
}

/// Each file of [`FILES`], empty.
fn empty_model() -> ModelFiles {
    ModelFiles(
        (FILES.iter())
            .map(|&file| (file.to_owned(), String::new()))
            .collect(),
    )
}

#[test]
fn model_hash_of_a_known_model_stays_put() {
    let hash = model_hash(&empty_model());

    assert_eq!(hash.len(), 64);
    insta::assert_snapshot!(hash, @"30fe823da7666c6ed628902f6db30dffc3aaf011d603648df3458332316b886e");
}

#[test]
fn the_model_hash_is_blake3_over_the_framed_files() {
    let files = ModelFiles(
        [(FILES[0], "ab"), (FILES[2], "c")]
            .map(|(file, text)| (file.to_owned(), text.to_owned()))
            .into(),
    );
    let mut framed = Vec::new();
    for &file in FILES {
        match files.0.get(file) {
            Some(text) => {
                framed.push(1);
                framed.extend_from_slice(&(text.len() as u64).to_le_bytes());
                framed.extend_from_slice(text.as_bytes());
            }
            None => framed.push(0),
        }
    }

    assert_eq!(model_hash(&files), blake3::hash(&framed).to_hex().as_str());
}

#[test]
fn model_hash_changes_with_each_file_of_the_model_only() {
    let base = model_hash(&empty_model());
    for &file in FILES {
        let mut changed = empty_model();
        changed.0.insert(file.to_owned(), "x".to_owned());
        assert_ne!(model_hash(&changed), base, "{file} changed");

        let mut missing = empty_model();
        missing.0.remove(file);
        assert_ne!(model_hash(&missing), base, "{file} missing");
    }
    let mut moved = empty_model();
    moved.0.insert(FILES[0].to_owned(), "ab".to_owned());
    let mut split = empty_model();
    split.0.insert(FILES[0].to_owned(), "a".to_owned());
    split.0.insert(FILES[1].to_owned(), "b".to_owned());
    assert_ne!(model_hash(&moved), model_hash(&split));

    let mut other = empty_model();
    other
        .0
        .insert("model/anchors.jsonl".to_owned(), "x".to_owned());
    assert_eq!(model_hash(&other), base);
}

#[test]
fn a_run_file_reads_as_written() {
    insta::assert_snapshot!(to_json(&sample()), @r#"
    {
      "model": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "bounds": {
        "requests": 1,
        "schedule_firings": 1,
        "commands": 0,
        "activations_per_port": 2,
        "duplicates": 1,
        "preemptions": 1,
        "turns": 1,
        "retries": 1,
        "max_depth": 10000,
        "max_configurations": 1000000,
        "max_rounds": 100
      },
      "binding": {},
      "schedule": [
        {
          "env": {
            "send": {
              "actor": "t/actor:client",
              "port": "t/api/port:add"
            }
          }
        },
        {
          "data": {
            "node": "t/api/beh:add/n:add",
            "activation": {
              "port": "t/api/port:add",
              "message": {
                "from": {
                  "actor": "t/actor:client"
                },
                "node": "t/api/port:add",
                "occurrence": 0,
                "copy": 0
              }
            },
            "turn": 0,
            "value": {
              "member": {
                "module": "app",
                "name": "Status.PENDING"
              }
            }
          }
        },
        {
          "sched": {
            "move": {
              "port": "t/api/port:add",
              "message": {
                "from": {
                  "actor": "t/actor:client"
                },
                "node": "t/api/port:add",
                "occurrence": 0,
                "copy": 0
              }
            }
          }
        }
      ],
      "result": {
        "violation": {
          "kind": "illegal-write",
          "var": "t/db/store:job/var:status",
          "from": "none",
          "to": {
            "member": {
              "module": "app",
              "name": "Status.PENDING"
            }
          },
          "by": "t/unit:t/effect:add"
        }
      }
    }
    "#);
}

#[test]
fn from_json_keeps_a_model_hash_other_than_the_model_s_for_the_caller_to_report() {
    let mut run = sample();
    run.model = "f".repeat(64);

    let read = from_json(&to_json(&run)).unwrap();

    assert_eq!(read, run);
    assert_ne!(read.model, model_hash(&empty_model()));
}

/// The line `needle` is on in `text`, counted from 1.
fn line_of(text: &str, needle: &str) -> usize {
    text.lines().position(|line| line.contains(needle)).unwrap() + 1
}

#[test]
fn from_json_refuses_a_bad_file_saying_where_and_what() {
    let valid = to_json(&sample());
    let half = &valid[..valid.len() / 2];
    let extra = valid.replacen("\"model\"", "\"extra\": 1,\n  \"model\"", 1);
    let bad_id = valid.replacen(CLIENT, "t/Client", 1);
    let bound = valid.replacen(
        "\"binding\": {}",
        "\"binding\": {\n    \"t/api/pred:old\": {\n      \"literal\": \"true\"\n    }\n  }",
        1,
    );
    let no_result = valid.replacen(",\n  \"result\"", ",\n  \"outcome\"", 1);
    let cases = [
        ("garbage", 1, "expected value"),
        (half, half.lines().count(), "EOF while parsing"),
        (&extra, line_of(&extra, "extra"), "unknown field `extra`"),
        (&bad_id, line_of(&bad_id, "t/Client"), "t/Client"),
        (
            &bound,
            line_of(&bound, "\"binding\"") + 4,
            "the binding names 1 condition(s), and this mentalvm runs only with an empty binding",
        ),
        (
            &no_result,
            line_of(&no_result, "outcome"),
            "unknown field `outcome`",
        ),
    ];
    for (text, line, problem) in cases {
        let error = from_json(text).unwrap_err();

        assert_eq!(error.line, line, "{error}");
        assert!(error.problem.contains(problem), "{error}");
        assert!(!error.problem.contains(" at line "), "{error}");
        let place = format!("line {line}, column {}: ", error.column);
        assert!(error.to_string().starts_with(&place), "{error}");
        assert!(error.to_string().ends_with(FIX), "{error}");
    }
}

/// A run of each choice that holds a message, each message passed on from
/// the client through a chain of `hops` activations of `add`. An
/// `answer`'s activation and a row sit deepest in the file.
pub(crate) fn chained(hops: usize) -> RunFile {
    let of_add = |from| ActivationId {
        port: id(ADD),
        message: MessageId {
            from,
            node: id(ADD),
            occurrence: 0,
            copy: 0,
        },
    };
    let mut from = Sender::Actor(id(CLIENT));
    for _ in 0..hops {
        from = Sender::Activation(Box::new(of_add(from)));
    }
    let activation = of_add(from);
    let row = RowId(StepId {
        activation: activation.clone(),
        index: 0,
    });
    RunFile {
        schedule: vec![
            Choice::Sched(Sched::Move(activation.clone())),
            Choice::Sched(Sched::Deliver(activation.message.clone())),
            Choice::Env(Env::Redeliver(activation.message.clone())),
            Choice::Env(Env::Answer {
                activation: activation.clone(),
                node: id(ADD),
                answer: Answer::Return,
            }),
            Choice::Data {
                node: id(ADD),
                activation: activation.clone(),
                turn: 0,
                predicate: None,
                row: Some(row.clone()),
                value: member("PENDING"),
            },
            Choice::Pick { row, activation },
        ],
        result: RunResult::Normal,
        ..sample()
    }
}

#[test]
fn a_run_file_holds_a_message_chain_up_to_39_activations_deep_in_every_choice() {
    let deepest = chained(39);
    assert_eq!(from_json(&to_json(&deepest)).unwrap(), deepest);

    let error = from_json(&to_json(&chained(40))).unwrap_err();

    assert!(
        error.problem.contains("recursion limit exceeded"),
        "{error}"
    );
}

#[test]
fn from_json_refuses_a_file_missing_a_field() {
    let valid = to_json(&sample());
    let (head, _) = valid.split_once(",\n  \"result\"").unwrap();

    let error = from_json(&format!("{head}\n}}\n")).unwrap_err();

    assert!(error.problem.contains("missing field `result`"), "{error}");
}

#[test]
fn witness_file_name_reads_as_the_identity() {
    let mut names = vec![witness_file_name(&lost())];
    names.extend(KINDS.map(|kind| {
        witness_file_name(&Violation {
            kind,
            var: None,
            from: None,
            to: None,
            by: None,
        })
    }));
    names.push(witness_file_name(&Violation {
        from: Some(TransitionFrom::Any),
        to: Some(Written::Literal("???".to_owned())),
        ..lost()
    }));

    insta::assert_snapshot!(names.join("\n"), @"
    illegal-write--status--none--pending--add--0b173e5885dad987.json
    model-gap--acd5a1d27b2956c6.json
    deadlock--ddff6699b83009c4.json
    illegal-write--0f75f912e76b8dcc.json
    zero-time-cycle--b754976d541d7803.json
    illegal-write--status--any--add--708e85398fbb39d0.json
    ");
}

#[test]
fn a_run_file_with_an_old_model_hash_is_refused() {
    let valid = to_json(&sample());
    let upper = MODEL.to_ascii_uppercase();
    let (short, long) = (&MODEL[..63], format!("{MODEL}0"));
    for model in [OLD_MODEL, short, &long, &upper, ""] {
        let old = valid.replacen(MODEL, model, 1);

        let error = from_json(&old).unwrap_err();

        assert_eq!(error.line, 2, "{error}");
        assert_eq!(
            error.problem,
            format!(
                "the model hash `{model}` is not 64 hex digits: the file was written by an older \
                 mentalvm"
            )
        );
        assert!(error.to_string().ends_with(FIX), "{error}");
    }
    let error = from_json(&valid.replacen(MODEL, OLD_MODEL, 1)).unwrap_err();
    assert_eq!(error.column, 29, "{error}");
}

#[test]
fn a_witness_name_ends_with_sixteen_digits_of_blake3() {
    let identity = serde_json::to_string(&lost()).unwrap();
    let digits = &blake3::hash(identity.as_bytes()).to_hex()[..16];

    assert!(
        witness_file_name(&lost()).ends_with(&format!("--{digits}.json")),
        "{}",
        witness_file_name(&lost())
    );
}

/// `violation`'s witness as an older mentalvm wrote it: its text, and its
/// name with `digits` for the hash.
fn old_witness(violation: Violation, digits: &str) -> (String, String) {
    let name = witness_file_name(&violation);
    let text = to_json(&RunFile {
        model: OLD_MODEL.to_owned(),
        result: RunResult::Violation(violation),
        ..sample()
    });
    (text, format!("{}{digits}.json", &name[..name.len() - 21]))
}

#[test]
fn an_old_witness_is_known_by_its_violation_and_name() {
    let fnv = "8155ca35efc14b05";
    for violation in [lost(), writing(&"a".repeat(300))] {
        let (text, name) = old_witness(violation, fnv);
        assert!(is_old_witness(&text, &name), "{name}");
    }

    let (text, name) = old_witness(lost(), fnv);
    let current = text.replacen(OLD_MODEL, MODEL, 1);
    let normal = to_json(&RunFile {
        model: OLD_MODEL.to_owned(),
        result: RunResult::Normal,
        ..sample()
    });
    let short_model = text.replacen(OLD_MODEL, &OLD_MODEL[..15], 1);
    let (_, other_slugs) = old_witness(writing("b"), fnv);
    let not_witnesses = [
        (current.as_str(), name.clone()),
        (&normal, name.clone()),
        (&short_model, name.clone()),
        ("garbage", name.clone()),
        (&text, other_slugs),
        (&text, name.replacen(fnv, &fnv[..15], 1)),
        (&text, name.replacen(fnv, &format!("{fnv}0"), 1)),
        (&text, name.replacen(fnv, &fnv.to_ascii_uppercase(), 1)),
        (&text, name.replacen(".json", "", 1)),
    ];
    for (text, name) in not_witnesses {
        assert!(!is_old_witness(text, &name), "{name}: {text}");
    }
}

/// A name without its hash and extension.
fn slugs(name: &str) -> &str {
    let (slugs, _) = name.rsplit_once("--").unwrap();
    slugs
}

fn writing(to: &str) -> Violation {
    Violation {
        to: Some(Written::Literal(to.to_owned())),
        ..lost()
    }
}

#[test]
fn witness_file_names_of_violations_alike_in_their_slugs_differ() {
    let (spaced, dashed) = (
        witness_file_name(&writing("A b")),
        witness_file_name(&writing("a-b")),
    );
    assert_eq!(slugs(&spaced), slugs(&dashed));
    assert_ne!(spaced, dashed);

    let long = "a".repeat(300);
    let (x, y) = (
        witness_file_name(&writing(&format!("{long}x"))),
        witness_file_name(&writing(&format!("{long}y"))),
    );
    assert_eq!(slugs(&x), slugs(&y));
    assert_ne!(x, y);
}

#[test]
fn witness_file_name_at_below_and_above_its_length_limit() {
    let base = witness_file_name(&writing("a")).len();
    for (length, kept) in [(254, 254), (255, 255), (256, 255)] {
        let name = witness_file_name(&writing(&"a".repeat(length - base + 1)));

        assert_eq!(name.len(), kept, "{name}");
        assert!(
            name.starts_with("illegal-write--status--none--aaa"),
            "{name}"
        );
        let (_, hash) = name.rsplit_once("--").unwrap();
        let hash = hash.strip_suffix(".json").unwrap();
        assert!(hash.len() == 16 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }
}

proptest! {
    #[test]
    fn a_run_file_round_trips_byte_for_byte(run in run_file()) {
        let text = to_json(&run);

        let read = from_json(&text).unwrap();

        prop_assert_eq!(&read, &run);
        prop_assert_eq!(to_json(&read), text);
        prop_assert_eq!(from_json(&serde_json::to_string(&run).unwrap()).unwrap(), run);
    }

    #[test]
    fn from_json_refuses_random_bytes(bytes in any::<Vec<u8>>()) {
        prop_assert!(from_json(&String::from_utf8_lossy(&bytes)).is_err());
    }

    #[test]
    fn from_json_refuses_a_cut_off_file(run in run_file(), cut in any::<Index>()) {
        let text = to_json(&run);
        let end = text.trim_end().len() - 1;
        let cuts: Vec<usize> = (0..=end).filter(|&at| text.is_char_boundary(at)).collect();

        prop_assert!(from_json(&text[..cuts[cut.index(cuts.len())]]).is_err());
    }

    #[test]
    fn from_json_does_not_panic_on_a_changed_file(
        run in run_file(),
        at in any::<Index>(),
        new in any::<char>(),
    ) {
        let text = to_json(&run);
        let (at, old) = text.char_indices().nth(at.index(text.chars().count())).unwrap();
        let changed = format!("{}{new}{}", &text[..at], &text[at + old.len_utf8()..]);

        let _ = from_json(&changed);
    }

    #[test]
    fn witness_file_name_is_one_path_component(violation in violation()) {
        let name = witness_file_name(&violation);

        prop_assert!(name.len() <= 255, "{}", name);
        let stem = name.strip_suffix(".json").unwrap();
        prop_assert!(stem.starts_with(|c: char| c.is_ascii_lowercase()), "{}", name);
        prop_assert!(
            stem.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'),
            "{}",
            name
        );
        let components: Vec<Component> = Path::new(&name).components().collect();
        prop_assert_eq!(components, vec![Component::Normal(name.as_ref())]);
    }

    #[test]
    fn witness_file_names_of_different_violations_differ(a in violation(), b in violation()) {
        prop_assume!(a != b);

        prop_assert_ne!(witness_file_name(&a), witness_file_name(&b));
    }
}
