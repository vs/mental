use mental_model::{Edge, Verdict};

use crate::checks::tests::{Built, Fixture, id};

const FAULT: &str = "this is a fault of mentalc, not of the project: report it with the \
                     project's files";

fn sound() -> Built {
    let mut fixture = Fixture::new();
    fixture
        .behavior(
            "task",
            "work",
            &["read get", "write claim", "flush commit"],
            &["->get", "get>claim", "claim>commit", "commit>-"],
        )
        .transition("PENDING", "RUNNING", "claim")
        .r#move("work", "commit", &["get", "claim"], Verdict::Atomic, &[]);
    fixture.build()
}

#[test]
fn a_reference_to_no_record_is_reference_missing() {
    let mut built = sound();
    built
        .facts
        .effects
        .retain(|effect| !effect.id.as_str().ends_with(":claim"));
    let behavior = &mut built.mechanical.behaviors[0];
    behavior.edges.insert(Edge {
        from: Some(id("s/worker/beh:work/n:commit")),
        to: Some(id("s/worker/beh:work/n:gone")),
        when: None,
    });
    built.mechanical.moves[0].id = id("s/worker/beh:rest/move:commit");
    let effect = "s/unit:s/effect:claim";
    let machine = "s/db/store:job/var:status/machine:status";
    assert_eq!(
        built.checked(),
        [
            format!(
                "reference-missing {machine}: `{machine}` names `{effect}` as its transition's \
                 write, and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:rest/move:commit: \
                 `s/worker/beh:rest/move:commit` names `s/worker/beh:rest` as its behavior, \
                 and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:work: `s/worker/beh:work` names `{effect}` as \
                 its node's effect, and the model holds no such record; {FAULT}"
            ),
            format!(
                "reference-missing s/worker/beh:work: `s/worker/beh:work` names \
                 `s/worker/beh:work/n:gone` as its edge's end, and the model holds no such \
                 record; {FAULT}"
            ),
        ]
    );
}

#[test]
fn a_missing_node_two_edges_name_is_reported_once() {
    let mut built = sound();
    let gone = id("s/worker/beh:work/n:gone");
    built.mechanical.behaviors[0].edges.extend([
        Edge {
            from: Some(id("s/worker/beh:work/n:commit")),
            to: Some(gone.clone()),
            when: None,
        },
        Edge {
            from: Some(gone),
            to: None,
            when: None,
        },
    ]);
    assert_eq!(
        built.checked(),
        [format!(
            "reference-missing s/worker/beh:work: `s/worker/beh:work` names \
             `s/worker/beh:work/n:gone` as its edge's end, and the model holds no such \
             record; {FAULT}"
        )]
    );
}

#[test]
fn a_moved_anchor_is_not_broken() {
    let mut built = sound();
    built
        .files
        .insert("src/get.py".to_owned(), "\nget\n".to_owned());
    assert_eq!(built.checked(), Vec::<String>::new());
}

#[test]
fn a_broken_anchor_is_anchor_broken() {
    let mut built = sound();
    built
        .files
        .insert("src/claim.py".to_owned(), "claimed\n".to_owned());
    built.files.remove("src/commit.py");
    assert_eq!(
        built.checked(),
        [
            format!(
                "anchor-broken s/unit:s/effect:claim: the anchor of `s/unit:s/effect:claim` \
                 quotes text that is not in src/claim.py as the build read it; {FAULT}"
            ),
            format!(
                "anchor-broken s/unit:s/effect:commit: the anchor of `s/unit:s/effect:commit` \
                 names src/commit.py, which the build did not read; {FAULT}"
            ),
        ]
    );
}
